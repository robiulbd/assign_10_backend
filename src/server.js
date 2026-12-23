import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import morgan from "morgan";
import { toNodeHandler } from "better-auth/node";
import { createAuth, removeLegacyEncryptedJwks } from "./auth/auth.js";
import { env } from "./config/env.js";
import { connectDatabase } from "./db/connect.js";
import accountRoutes from "./routes/account.js";
import adminRoutes from "./routes/admin.js";
import aiRoutes from "./routes/ai.js";
import customerRoutes from "./routes/customer.js";
import operatorRoutes from "./routes/operator.js";
import paymentRoutes from "./routes/payments.js";
import publicRoutes from "./routes/public.js";
import uploadRoutes from "./routes/uploads.js";
import { ensureAdminAccount, repairLegacyData, seedDatabase } from "./seed/seed.js";
import { activeGateway } from "./services/paymentService.js";
import { uploadsDir } from "./services/uploadService.js";
import { ApiError } from "./utils/http.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function createApp(auth, db) {
  const app = express();
  app.set("trust proxy", 1);
  app.locals.auth = auth;
  app.locals.db = db;

  // The cors middleware also answers every preflight OPTIONS request.
  app.use(
    cors({
      origin: true,
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
      exposedHeaders: ["set-auth-jwt", "set-auth-token"],
    })
  );
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: "cross-origin" },
      crossOriginEmbedderPolicy: false,
    })
  );
  if (!env.isProduction) app.use(morgan("dev"));

  // Better Auth handles every /api/auth/* endpoint.
  // Express 5 requires a named wildcard (*splat) and app.all keeps the full
  // path in req.url, which Better Auth needs to match its basePath.
  if (auth) {
    app.all("/api/auth/*splat", toNodeHandler(auth));
  } else {
    app.all("/api/auth/*splat", (req, res) => {
      const message = "Authentication service is unavailable (database connection failed).";
      // `message` mirrors Better Auth's error shape so the frontend auth client
      // can surface the real cause instead of falling back to "invalid credentials".
      res.status(503).json({ error: message, message });
    });
  }

  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: true, limit: "2mb" }));

  // Serve uploaded images (local fallback for Cloudinary) and seeded category artwork.
  await fs.mkdir(uploadsDir, { recursive: true }).catch(() => {});
  app.use("/uploads", express.static(uploadsDir, { maxAge: "7d", fallthrough: true }));
  app.use("/static", express.static(path.resolve(__dirname, "../public"), { maxAge: "1d" }));

  app.get("/", (_req, res) => {
    const dbError = app.locals.dbError;
    let dbErrorDetail = "unknown";
    if (dbError) {
      const reason = typeof dbError.message === "string" ? dbError.message.split("\n")[0].slice(0, 220) : "";
      dbErrorDetail = `${[dbError.name, dbError.code].filter(Boolean).join(" ")}${reason ? `: ${reason}` : ""}`;
    }
    res.json({
      name: "EcoLoop Smart Waste Collection & Recycling API",
      status: db ? "running" : "degraded (no database)",
      ...(db ? {} : { dbError: dbErrorDetail }),
      docs: {
        health: "/api/health",
        config: "/api/config",
        auth: "/api/auth",
      },
    });
  });

  // Database-free endpoints that stay available even when the DB is down.
  const statelessApiPaths = new Set(["/health", "/config"]);
  app.use("/api", (req, _res, next) => {
    if (db || statelessApiPaths.has(req.path)) return next();
    return next(new ApiError(503, "The EcoLoop database is not connected yet. Please try again shortly."));
  });

  app.use("/api", publicRoutes);
  app.use("/api", uploadRoutes);
  app.use("/api", accountRoutes);
  app.use("/api/customer", customerRoutes);
  app.use("/api/operator", operatorRoutes);
  app.use("/api/admin", adminRoutes);
  app.use("/api/payments", paymentRoutes);
  app.use("/api/ai", aiRoutes);

  app.use("/api", (_req, _res, next) => next(new ApiError(404, "API endpoint not found.")));

  // Central error handler
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return;
    let status = error.status || error.statusCode || 500;
    let message = error.message || "Internal server error.";
    let details = error.details;

    if (error.name === "ValidationError") {
      status = 400;
      message = Object.values(error.errors || {})
        .map((e) => e.message)
        .join(" ");
    } else if (error.name === "CastError") {
      status = 400;
      message = `Invalid ${error.path}.`;
    } else if (error.code === 11000) {
      status = 409;
      const field = Object.keys(error.keyValue || error.keyPattern || {})[0] || "value";
      message = `A record with this ${field} already exists.`;
    } else if (error.type === "entity.too.large") {
      status = 413;
      message = "Request body is too large.";
    } else if (error instanceof SyntaxError && error.status === 400 && "body" in error) {
      status = 400;
      message = "Invalid JSON request body.";
    }

    if (status >= 500) {
      // Deliberate ApiErrors (e.g. 503 database unavailable) carry safe, useful
      // messages and are not crashes, so keep their message and skip the stack log.
      const expected = error instanceof ApiError;
      if (!expected) {
        console.error("[server] Unhandled error:", error);
        if (env.isProduction) message = "Something went wrong on our side. Please try again later.";
      }
    }
    res.status(status).json({ error: message, ...(details ? { details } : {}) });
  });

  return app;
}

// Global initialization using top-level await (supported in Node.js 14.8+ / ESM)
const { db: mainDb, error: startupError } = await connectDatabase().catch((err) => {
  console.error("[server] Database connection failed during startup:", err.message);
  return { db: null, error: err };
});

if (mainDb) {
  await removeLegacyEncryptedJwks(mainDb).catch((err) => {
    console.error("[auth] Could not clean up legacy JWT signing keys:", err.message);
  });
  await repairLegacyData().catch((err) => {
    console.error("[seed] Could not repair legacy data:", err.message);
  });
}
const mainAuth = mainDb ? createAuth(mainDb) : null;
const mainApp = await createApp(mainAuth, mainDb);
mainApp.locals.dbError = startupError || null;

if (env.autoSeed && mainAuth) {
  seedDatabase(mainAuth).catch((err) => console.error("[seed] Auto-seed failed:", err.message));
}

if (!process.env.VERCEL) {
  const server = mainApp.listen(env.port, () => {
    console.log(`[server] EcoLoop API listening on port ${env.port}`);
    console.log(`[server] Frontend origin: ${env.frontendUrl}`);
  });

  server.on("error", (error) => {
    console.error("[server] Listen error:", error.message);
    process.exit(1);
  });

  const shutdown = () => {
    console.log("\n[server] Shutting down...");
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

export default mainApp;
