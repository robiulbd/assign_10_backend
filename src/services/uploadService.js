import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { v2 as cloudinary } from "cloudinary";
import { env } from "../config/env.js";
import { ApiError } from "../utils/http.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const uploadsDir = path.resolve(__dirname, "../../uploads");

if (env.cloudinaryEnabled) {
  cloudinary.config({
    cloud_name: env.cloudinaryCloudName,
    api_key: env.cloudinaryApiKey,
    api_secret: env.cloudinaryApiSecret,
    secure: true,
  });
}

const MIME_EXTENSIONS = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export function validateImageFile(file) {
  if (!file) throw new ApiError(400, "Please choose an image to upload.");
  if (!MIME_EXTENSIONS[file.mimetype]) {
    throw new ApiError(400, "Unsupported image type. Please upload a JPG, PNG, WEBP or GIF image.");
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new ApiError(400, "Image is too large. Maximum allowed size is 5 MB.");
  }
}

export async function uploadImageBuffer(buffer, mimetype, folder = "general") {
  const safeFolder = String(folder || "general").replace(/[^a-z0-9_-]/gi, "");
  if (env.cloudinaryEnabled) {
    return new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { folder: `ecoloop/${safeFolder}`, resource_type: "image", transformation: [{ quality: "auto", fetch_format: "auto" }] },
        (error, result) => {
          if (error) return reject(new ApiError(502, "Image upload failed. Please try again."));
          return resolve({ url: result.secure_url, provider: "cloudinary", publicId: result.public_id });
        }
      );
      stream.end(buffer);
    });
  }

  await fs.mkdir(uploadsDir, { recursive: true });
  const ext = MIME_EXTENSIONS[mimetype] || ".bin";
  const filename = `${safeFolder}-${Date.now()}-${crypto.randomBytes(6).toString("hex")}${ext}`;
  await fs.writeFile(path.join(uploadsDir, filename), buffer);
  // Relative URL: the frontend resolves /uploads/* against the API origin, so records stay portable across environments.
  return { url: `/uploads/${filename}`, provider: "local", filename };
}
