import dotenv from "dotenv";

dotenv.config();

const bool = (value, fallback = false) => {
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
};

const port = Number(process.env.PORT || 5001);
const nodeEnv = process.env.NODE_ENV || "development";
const frontendUrl = (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/$/, "");
// Prefer an explicit BETTER_AUTH_URL, then Vercel's production domain, then the
// per-deployment URL, and finally localhost for local development.
const vercelHost = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
const betterAuthUrl = (
  process.env.BETTER_AUTH_URL || (vercelHost ? `https://${vercelHost}` : `http://localhost:${port}`)
).replace(/\/$/, "");
const mongoUri = process.env.MONGODB_URI || "";

const isProduction = nodeEnv === "production";

const parseOrigins = (value) =>
  String(value)
    .split(",")
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter(Boolean);

const allowedOrigins = [
  ...new Set([
    ...parseOrigins(frontendUrl),
    ...parseOrigins(process.env.CORS_ORIGINS || ""),
    betterAuthUrl,
    // Add the known production frontend origin to prevent CORS blocks if FRONTEND_URL is missing
    "https://assign-10-frontend.vercel.app",
    ...(!isProduction ? ["http://localhost:3000", "http://127.0.0.1:3000"] : []),
  ]),
];

if (isProduction && frontendUrl.includes("localhost")) {
  console.warn("[cors] WARNING: FRONTEND_URL is localhost in production. Set FRONTEND_URL to your production frontend origin (e.g. https://assign-10-frontend.vercel.app) or add it via CORS_ORIGINS, or cross-origin requests will be blocked.");
}

// Cross-site cookies (SameSite=None; Secure) are required whenever the browser
// calls the API from a different host than the frontend, e.g. two separate
// Vercel deployments. SameSite=Lax cookies are withheld on those cross-site
// fetches, which breaks cookie-authenticated calls like /api/auth/token, so a
// stale COOKIE_CROSS_SITE=false copied from local .env must not override this.
const sameHostOrigins = (() => {
  try {
    return new URL(frontendUrl).hostname === new URL(betterAuthUrl).hostname;
  } catch {
    return false;
  }
})();
const crossSiteByEnv = bool(process.env.COOKIE_CROSS_SITE, isProduction);
const crossSiteCookies = !sameHostOrigins || crossSiteByEnv;
if (!sameHostOrigins && process.env.COOKIE_CROSS_SITE !== undefined && !crossSiteByEnv) {
  console.warn("[auth] Ignoring COOKIE_CROSS_SITE=false: frontend and API use different hosts, so cross-site cookies (SameSite=None; Secure) are required.");
}

export const env = {
  nodeEnv,
  isProduction,
  port,
  frontendUrl,
  betterAuthUrl,
  allowedOrigins,
  betterAuthSecret: process.env.BETTER_AUTH_SECRET || "ecoloop-dev-secret-change-me-please-32chars",
  mongoUri,
  mongoDbName: process.env.MONGODB_DB_NAME || "ecoloop",
  useMemoryDb: bool(process.env.USE_MEMORY_DB, !mongoUri && nodeEnv !== "production"),
  autoSeed: bool(process.env.AUTO_SEED, true),
  crossSiteCookies,

  googleClientId: process.env.GOOGLE_CLIENT_ID || "",
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
  googleEnabled: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),

  adminName: process.env.ADMIN_NAME || "EcoLoop Admin",
  adminEmail: (process.env.ADMIN_EMAIL || "admin@ecoloop.local").toLowerCase(),
  adminPassword: process.env.ADMIN_PASSWORD || "Admin@12345",
  adminPhone: process.env.ADMIN_PHONE || "+1 555 0100",
  setupSecret: process.env.SETUP_SECRET || "",

  geminiApiKey: process.env.GEMINI_API_KEY || "",
  geminiModel: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
  sslcommerzStoreId: process.env.SSLCOMMERZ_STORE_ID || "",
  sslcommerzStorePassword: process.env.SSLCOMMERZ_STORE_PASSWORD || "",
  sslcommerzIsLive: bool(process.env.SSLCOMMERZ_IS_LIVE, false),
  sslcommerzEnabled: Boolean(process.env.SSLCOMMERZ_STORE_ID && process.env.SSLCOMMERZ_STORE_PASSWORD),

  cloudinaryCloudName: process.env.CLOUDINARY_CLOUD_NAME || "",
  cloudinaryApiKey: process.env.CLOUDINARY_API_KEY || "",
  cloudinaryApiSecret: process.env.CLOUDINARY_API_SECRET || "",
  cloudinaryEnabled: Boolean(
    process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET
  ),

  currency: process.env.CURRENCY || "usd",
  currencySymbol: process.env.CURRENCY_SYMBOL || "$",
};

export const demoCredentials = {
  admin: { email: env.adminEmail, password: env.adminPassword },
  operator: { email: "operator@ecoloop.local", password: "Operator@12345" },
  customer: { email: "customer@ecoloop.local", password: "Customer@12345" },
};
