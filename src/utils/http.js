import mongoose from "mongoose";
import { Notification, User } from "../models/index.js";

export class ApiError extends Error {
  constructor(status, message, details = undefined) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

export const roundMoney = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
export const roundWeight = (value) => Math.round((Number(value) + Number.EPSILON) * 1000) / 1000;

export function parsePagination(query, defaultLimit = 10, maxLimit = 100) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, parseInt(query.limit, 10) || defaultLimit));
  return { page, limit, skip: (page - 1) * limit };
}

export function escapeRegex(value = "") {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isValidObjectId(id) {
  return mongoose.Types.ObjectId.isValid(id);
}

export function toPlain(doc) {
  if (!doc) return doc;
  const obj = typeof doc.toObject === "function" ? doc.toObject({ virtuals: true }) : { ...doc };
  obj.id = String(obj._id || obj.id);
  delete obj._id;
  delete obj.__v;
  return obj;
}

export function toPublicUser(user) {
  if (!user) return null;
  const plain = toPlain(user);
  return {
    id: plain.id,
    name: plain.name,
    email: plain.email,
    phone: plain.phone || "",
    role: plain.role || "customer",
    image: plain.image || "",
    isActive: plain.isActive !== false,
    createdAt: plain.createdAt,
  };
}

export function pickString(value, fallback = "") {
  return typeof value === "string" ? value.trim() : fallback;
}

export function toNumber(value) {
  if (value === null || value === undefined || value === "") return NaN;
  return Number(value);
}

export function slugify(value) {
  return String(value)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function isEmail(value = "") {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value).trim());
}

export function parseDate(value, field = "date") {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new ApiError(400, `Invalid ${field}.`);
  return date;
}

export function startOfDay(date = new Date()) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function endOfDay(date = new Date()) {
  const d = new Date(date);
  d.setHours(23, 59, 59, 999);
  return d;
}

export async function generateRequestNumber() {
  const now = new Date();
  const y = String(now.getFullYear()).slice(-2);
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const { CollectionRequest } = await import("../models/index.js");
  for (let i = 0; i < 12; i += 1) {
    const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
    const candidate = `WR-${y}${m}${d}-${suffix}`;
    const exists = await CollectionRequest.exists({ requestNumber: candidate });
    if (!exists) return candidate;
  }
  throw new ApiError(500, "Could not generate a unique request number.");
}

export async function notify(userId, { title, message, type = "info", link = "" }) {
  if (!userId) return null;
  return Notification.create({ userId, title, message, type, link });
}

export async function notifyAdmins(payload) {
  const admins = await User.find({ role: "admin", isActive: { $ne: false } }).select("_id").lean();
  await Promise.all(admins.map((admin) => notify(String(admin._id), payload)));
}

export function buildSort(sort, allowed = {}) {
  if (!sort) return { createdAt: -1 };
  const [key, dir] = String(sort).split(":");
  const entry = allowed[key];
  if (!entry) return { createdAt: -1 };
  if (typeof entry === "string") {
    const order = dir === "asc" ? 1 : -1;
    return { [entry]: order };
  }
  const order = dir === "asc" ? 1 : dir === "desc" ? -1 : entry.order ?? -1;
  return { [entry.field]: order };
}
