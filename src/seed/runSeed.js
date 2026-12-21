import mongoose from "mongoose";
import { createAuth } from "../auth/auth.js";
import { connectDatabase, disconnectDatabase } from "../db/connect.js";
import { seedDatabase } from "./seed.js";

async function run() {
  const { db } = await connectDatabase();
  const auth = createAuth(db);
  const force = process.argv.includes("--force");
  const result = await seedDatabase(auth, { force });
  console.log("[seed] Result:", JSON.stringify(result, null, 2));
  await disconnectDatabase();
  await mongoose.disconnect().catch(() => {});
}

run().catch((error) => {
  console.error("[seed] Failed:", error);
  process.exit(1);
});
