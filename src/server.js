import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import morgan from "morgan";
import { toNodeHandler } from "better-auth/node";
import { createAuth } from "./auth/auth.js";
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
import { ensureAdminAccount, seedDatabase } from "./seed/seed.js";
import { getStripe, handleStripeWebhookEvent } from "./services/paymentService.js";
import { uploadsDir } from "./services/uploadService.js";
import { ApiError } from "./utils/http.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function createApp(auth, db) {
  const app = express();
  app.set("trust proxy", 1);
  app.locals.auth = auth;
  app.locals.db = db;

  const allowedOrigins = new Set(
    [env.frontendUrl, env.betterAuthUrl, "http://localhost:3000", "http://127.0.0.1:3000"].filter(Boolean)
  );
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || allowedOrigins.has(origin)) return callback(null, true);
        return callback(null, false);
      },
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
      exposedHeaders: ["set-auth-jwt"],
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

  // Stripe needs the raw request body to verify the webhook signature, so it is
  // registered before express.json(). Other payment routes are mounted below.
  app.post("/api/payments/webhook", express.raw({ type: "application/json" }), async (req, res) => {
    try {
      const stripe = getStripe();
      if (!stripe || !env.stripeWebhookSecret) {
        return res.status(503).json({ error: "Stripe webhook is not configured." });
      }
      const signature = req.headers["stripe-signature"];
      let event;
      try {
        event = stripe.webhooks.constructEvent(req.body, signature, env.stripeWebhookSecret);
      } catch (error) {
        console.warn("[stripe] Invalid webhook signature:", error.message);
        return res.status(400).json({ error: "Invalid webhook signature." });
      }
      await handleStripeWebhookEvent(event);
      return res.json({ received: true });
    } catch (error) {
      console.error("[stripe] Webhook processing error:", error.message);
      return res.status(500).json({ error: "Webhook processing failed." });
    }
  });

  // Better Auth handles every /api/auth/* endpoint (email/password, Google OAuth,
  // sessions, JWT /token and JWKS /jwks). It must run before express.json().
  app.all("/api/auth/*splat", toNodeHandler(auth));

  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: true, limit: "2mb" }));

  // Serve uploaded images (local fallback for Cloudinary) and seeded category artwork.
  await fs.mkdir(uploadsDir, { recursive: true });
  app.use("/uploads", express.static(uploadsDir, { maxAge: "7d", fallthrough: true }));
  app.use("/static", express.static(path.resolve(__dirname, "../public"), { maxAge: "1d" }));

  app.get("/", (_req, res) => {
    res.json({
      name: "EcoLoop Smart Waste Collection & Recycling API",
      status: "running",
      docs: {
        health: "/api/health",
        config: "/api/config",
        auth: "/api/auth",
      },
    });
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

  // Central error handler: consistent JSON errors for validation, auth, uploads and server errors.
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
      console.error("[server] Unhandled error:", error);
      message = env.isProduction ? "Something went wrong on our side. Please try again later." : message;
    }
    res.status(status).json({ error: message, ...(details ? { details } : {}) });
  });

  return app;
}

async function start() {
  const { db } = await connectDatabase();
  const auth = createAuth(db);
  const app = await createApp(auth, db);

  if (env.autoSeed) {
    try {
      const result = await seedDatabase(auth);
      if (result.seeded) {
        console.log("[seed] Demo data ready:", JSON.stringify(result.accounts));
        console.log("[seed] Demo logins -> admin: admin@ecoloop.local / Admin@12345 | operator: operator@ecoloop.local / Operator@12345 | customer: customer@ecoloop.local / Customer@12345");
      } else {
        console.log(`[seed] Existing data found. Admin account: ${result.adminEmail}`);
      }
    } catch (error) {
      console.error("[seed] Auto-seed failed:", error.message);
      await ensureAdminAccount(auth).catch((e) => console.error("[seed] Admin setup failed:", e.message));
    }
  } else {
    const admin = await ensureAdminAccount(auth);
    console.log(`[setup] Admin account ensured: ${admin.email}`);
  }

  const server = app.listen(env.port, () => {
    console.log(`[server] EcoLoop API listening on ${env.betterAuthUrl}`);
    console.log(`[server] Frontend origin: ${env.frontendUrl}`);
    console.log(`[server] Payment gateway: ${env.stripeEnabled ? "Stripe" : "local demo gateway (set STRIPE_SECRET_KEY for Stripe)"}`);
    console.log(`[server] AI assistant: ${env.geminiApiKey ? `Gemini (${env.geminiModel})` : "offline demo responder (set GEMINI_API_KEY for Gemini)"}`);
    console.log(`[server] Image uploads: ${env.cloudinaryEnabled ? "Cloudinary" : "local /uploads storage"}`);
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

start().catch((error) => {
  console.error("[server] Fatal startup error:", error);
  process.exit(1);
});
