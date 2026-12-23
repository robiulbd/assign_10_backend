import mongoose from "mongoose";
import { MongoClient } from "mongodb";
import { MongoMemoryServer } from "mongodb-memory-server";
import { env } from "../config/env.js";

let memoryServer = null;
let mongoClient = null;

const INVALID_DB_NAME_CHARS = /[\/\\. "$*<>:|?\x00]/;

function sanitizeDbName(name, fallback = "ecoloop") {
  const candidate = String(name || "").trim();
  if (!candidate || candidate.length > 63 || INVALID_DB_NAME_CHARS.test(candidate)) return fallback;
  return candidate;
}

/**
 * Extracts the database name from a MongoDB connection string.
 * Supports URIs with or without a trailing slash or database path, e.g.
 *   mongodb+srv://user:pass@cluster0.example.net?retryWrites=true
 *   mongodb+srv://user:pass@cluster0.example.net/?retryWrites=true
 *   mongodb+srv://user:pass@cluster0.example.net/ecoloop?retryWrites=true
 * Falls back to MONGODB_DB_NAME (default "ecoloop") when no valid path exists.
 */
export function resolveDbName(uri) {
  try {
    const withoutScheme = String(uri).replace(/^mongodb(\+srv)?:\/\//i, "");
    // Use the last "@" so passwords containing "@" do not confuse host detection.
    const hostAndPath = withoutScheme.slice(withoutScheme.lastIndexOf("@") + 1);
    const slashIndex = hostAndPath.indexOf("/");
    const rawPath = slashIndex === -1 ? "" : hostAndPath.slice(slashIndex + 1).split("?")[0];
    const path = decodeURIComponent(rawPath).trim();
    if (path) return sanitizeDbName(path, sanitizeDbName(env.mongoDbName));
  } catch {
    // Fall through to the configured default database name.
  }
  return sanitizeDbName(env.mongoDbName);
}

export async function connectDatabase() {
  let uri = env.mongoUri;

  if (!uri) {
    if (!env.useMemoryDb) {
      throw new Error("MONGODB_URI is required when USE_MEMORY_DB is disabled.");
    }
    console.log("[db] No MONGODB_URI found - starting in-memory MongoDB for local development...");
    memoryServer = await MongoMemoryServer.create();
    uri = memoryServer.getUri();
    console.log(`[db] In-memory MongoDB ready at ${uri}`);
  }

  const dbName = resolveDbName(uri);
  mongoClient = new MongoClient(uri);
  await mongoClient.connect();
  const db = mongoClient.db(dbName);
  await mongoose.connect(uri, { dbName });

  console.log(`[db] Connected to MongoDB database "${dbName}"`);
  return { client: mongoClient, db, uri };
}

export function isMemoryDatabase() {
  return Boolean(memoryServer);
}

export async function disconnectDatabase() {
  await mongoose.disconnect().catch(() => {});
  if (mongoClient) await mongoClient.close().catch(() => {});
  if (memoryServer) await memoryServer.stop().catch(() => {});
}
