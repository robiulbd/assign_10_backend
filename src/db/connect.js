import mongoose from "mongoose";
import { MongoClient } from "mongodb";
import { MongoMemoryServer } from "mongodb-memory-server";
import { env } from "../config/env.js";

let memoryServer = null;
let mongoClient = null;

function resolveDbName(uri) {
  try {
    const afterProtocol = uri.split("://")[1] || "";
    const hostAndPath = afterProtocol.split("?")[0];
    const path = hostAndPath.slice(hostAndPath.indexOf("/") + 1);
    return path || env.mongoDbName;
  } catch {
    return env.mongoDbName;
  }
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
