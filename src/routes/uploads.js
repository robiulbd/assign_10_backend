import { Router } from "express";
import multer from "multer";
import { requireAuth } from "../middleware/auth.js";
import { MAX_UPLOAD_BYTES, uploadImageBuffer, validateImageFile } from "../services/uploadService.js";
import { ApiError, asyncHandler } from "../utils/http.js";

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.mimetype)) {
      return cb(new ApiError(400, "Unsupported image type. Please upload a JPG, PNG, WEBP or GIF image."));
    }
    return cb(null, true);
  },
});

const ALLOWED_FOLDERS = ["categories", "profiles", "waste", "proof"];

router.post(
  "/uploads",
  requireAuth,
  (req, res, next) => {
    upload.single("image")(req, res, (error) => {
      if (error instanceof multer.MulterError) {
        if (error.code === "LIMIT_FILE_SIZE") return next(new ApiError(400, "Image is too large. Maximum allowed size is 5 MB."));
        return next(new ApiError(400, `Upload error: ${error.message}`));
      }
      return next(error);
    });
  },
  asyncHandler(async (req, res) => {
    validateImageFile(req.file);
    if (req.user.role !== "admin" && req.body.folder === "categories") {
      throw new ApiError(403, "Only administrators can upload category images.");
    }
    const folder = ALLOWED_FOLDERS.includes(req.body.folder) ? req.body.folder : "general";
    const result = await uploadImageBuffer(req.file.buffer, req.file.mimetype, folder);
    res.status(201).json({ url: result.url, provider: result.provider });
  })
);

export default router;
