import { betterAuth } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { bearer, jwt, oauthPopup } from "better-auth/plugins";
import { env } from "../config/env.js";

/**
 * The JWT plugin keeps its EdDSA signing key pair in the shared `jwks`
 * collection. Older builds encrypted the private key with BETTER_AUTH_SECRET,
 * so rotating the secret (or running local + production against the same
 * database with different secrets) made `/api/auth/token` fail with
 * "Failed to decrypt private key".
 *
 * The key is now stored unencrypted (`disablePrivateKeyEncryption: true`) so
 * every deployment sharing the database can sign with the same key pair.
 * This removes any legacy encrypted key; Better Auth creates a fresh key on
 * the next token/JWKS request. It is safe to run on every boot.
 */
export async function removeLegacyEncryptedJwks(db) {
  const keys = await db.collection("jwks").find({}, { projection: { privateKey: 1 } }).toArray();
  const legacyIds = keys
    .filter((key) => {
      try {
        const parsed = JSON.parse(key.privateKey);
        // Plaintext keys are stored as a JSON Web Key object ({ kty, crv, d, ... }).
        return !parsed || typeof parsed !== "object" || !parsed.kty;
      } catch {
        return true;
      }
    })
    .map((key) => key._id);
  if (!legacyIds.length) return 0;
  await db.collection("jwks").deleteMany({ _id: { $in: legacyIds } });
  console.log(`[auth] Removed ${legacyIds.length} legacy encrypted JWT signing key(s); a fresh key will be created automatically.`);
  return legacyIds.length;
}

export function createAuth(db) {
  return betterAuth({
    appName: "EcoLoop",
    baseURL: env.betterAuthUrl,
    basePath: "/api/auth",
    secret: env.betterAuthSecret,
    trustedOrigins: env.allowedOrigins,
    database: mongodbAdapter(db),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
    },
    socialProviders: env.googleEnabled
      ? {
          google: {
            clientId: env.googleClientId,
            clientSecret: env.googleClientSecret,
          },
        }
      : {},
    user: {
      additionalFields: {
        role: {
          type: "string",
          required: false,
          defaultValue: "customer",
          input: false,
        },
        phone: {
          type: "string",
          required: false,
          input: true,
        },
        isActive: {
          type: "boolean",
          required: false,
          defaultValue: true,
          input: false,
        },
      },
    },
    advanced: {
      defaultCookieAttributes: env.crossSiteCookies
        ? { sameSite: "none", secure: true, httpOnly: true, path: "/" }
        : { sameSite: "lax", secure: false, httpOnly: true, path: "/" },
      ipAddress: {
        // Vercel overwrites these headers with the real client IP. Listing
        // them in order lets Better Auth's rate limiter key on each client
        // instead of falling back to one shared bucket for every user.
        ipAddressHeaders: ["x-real-ip", "x-vercel-forwarded-for", "x-forwarded-for"],
      },
    },
    plugins: [
      // The frontend and API live on different hosts, where browsers with
      // third-party cookies disabled drop the session cookie. `bearer` lets
      // the client authenticate with `Authorization: Bearer <session token>`
      // instead; it also exposes the token as `set-auth-token` after sign-in.
      bearer(),
      jwt({
        jwt: {
          issuer: env.betterAuthUrl,
          audience: env.betterAuthUrl,
          expirationTime: "7d",
          definePayload: ({ user }) => ({
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role || "customer",
          }),
        },
        jwks: {
          // Keep the shared signing key readable by every deployment that uses
          // the same database, regardless of its own BETTER_AUTH_SECRET.
          disablePrivateKeyEncryption: true,
        },
      }),
      // Google sign-in in a popup finishes on the API origin and posts the
      // session token back to the frontend, so it also works when third-party
      // cookies are blocked. Regular redirect OAuth is unaffected.
      ...(env.googleEnabled ? [oauthPopup()] : []),
    ],
  });
}
