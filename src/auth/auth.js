import { betterAuth } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { jwt } from "better-auth/plugins";
import { env } from "../config/env.js";

export function createAuth(db) {
  return betterAuth({
    appName: "EcoLoop",
    baseURL: env.betterAuthUrl,
    basePath: "/api/auth",
    secret: env.betterAuthSecret,
    trustedOrigins: [...new Set([env.frontendUrl, env.betterAuthUrl, "http://localhost:3000", "http://127.0.0.1:3000"].filter(Boolean))],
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
    },
    plugins: [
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
      }),
    ],
  });
}
