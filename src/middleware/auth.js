import { createRemoteJWKSet, jwtVerify } from "jose";
import { env } from "../config/env.js";
import { User } from "../models/index.js";
import { ApiError, asyncHandler } from "../utils/http.js";

let jwks = null;

function getJwks() {
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${env.betterAuthUrl}/api/auth/jwks`), {
      timeoutDuration: 8000,
      cooldownDuration: 5001,
    });
  }
  return jwks;
}

/**
 * Every protected Express route requires a Better Auth JWT in the
 * Authorization header. The token is verified against Better Auth's JWKS
 * (signature, issuer, audience and expiry) and the user is re-loaded from
 * MongoDB so deactivated accounts and role changes take effect immediately.
 */
export const requireAuth = asyncHandler(async (req, _res, next) => {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) {
    throw new ApiError(401, "Authentication required. Please sign in.");
  }
  const token = header.slice(7).trim();
  if (!token) throw new ApiError(401, "Authentication required. Please sign in.");

  let payload;
  try {
    const verified = await jwtVerify(token, getJwks(), {
      issuer: env.betterAuthUrl,
      audience: env.betterAuthUrl,
      algorithms: ["EdDSA", "ES256", "RS256"],
      requiredClaims: ["sub", "exp", "iat"],
    });
    payload = verified.payload;
  } catch (error) {
    console.warn("[auth] JWT verification failed:", error?.code || error?.message);
    throw new ApiError(401, "Your session has expired or is invalid. Please sign in again.");
  }

  const userId = payload.sub || payload.id;
  if (!userId || !/^[a-f0-9]{24}$/i.test(String(userId))) {
    throw new ApiError(401, "Invalid authentication token.");
  }

  const user = await User.findById(userId);
  if (!user) throw new ApiError(401, "Account no longer exists.");
  if (user.isActive === false) {
    throw new ApiError(403, "Your account has been deactivated. Please contact an administrator.");
  }

  req.user = {
    id: String(user._id),
    name: user.name,
    email: user.email,
    phone: user.phone || "",
    role: user.role || "customer",
    image: user.image || "",
    isActive: user.isActive !== false,
    raw: user,
  };
  req.auth = payload;
  next();
});

export function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(new ApiError(401, "Authentication required."));
    if (!roles.includes(req.user.role)) {
      return next(new ApiError(403, "You do not have permission to access this resource."));
    }
    return next();
  };
}

export const requireCustomer = [requireAuth, requireRole("customer")];
export const requireOperator = [requireAuth, requireRole("operator")];
export const requireAdmin = [requireAuth, requireRole("admin")];
