import { Router } from "express";
import { env } from "../config/env.js";
import { Area, Category, RecyclingCenter } from "../models/index.js";
import { getPublicImpact } from "../services/analyticsService.js";
import { ApiError, asyncHandler, toPlain } from "../utils/http.js";

const router = Router();

router.get("/health", (_req, res) => {
  res.json({ ok: true, service: "ecoloop-api", timestamp: new Date().toISOString() });
});

router.get("/config", (_req, res) => {
  res.json({
    googleEnabled: env.googleEnabled,
    paymentGateway: env.sslcommerzEnabled ? "sslcommerz" : "demo",
    aiEnabled: Boolean(env.geminiApiKey),
    cloudinaryEnabled: env.cloudinaryEnabled,
    currency: env.currency,
    currencySymbol: env.currencySymbol,
    demoMode: env.autoSeed || !env.sslcommerzEnabled,
  });
});

router.get(
  "/categories",
  asyncHandler(async (req, res) => {
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const categories = await Category.find({ active: true }).sort({ createdAt: 1 }).limit(limit).lean();
    res.json({ categories: categories.map(toPlain) });
  })
);

router.get(
  "/categories/:slug",
  asyncHandler(async (req, res) => {
    const category = await Category.findOne({ slug: req.params.slug, active: true }).lean();
    if (!category) throw new ApiError(404, "Waste category not found or no longer active.");
    res.json({ category: toPlain(category) });
  })
);

router.get(
  "/areas",
  asyncHandler(async (_req, res) => {
    const areas = await Area.find({ active: true }).sort({ city: 1, name: 1 }).lean();
    res.json({ areas: areas.map(toPlain) });
  })
);

router.get(
  "/centers",
  asyncHandler(async (_req, res) => {
    const centers = await RecyclingCenter.find({ active: true }).sort({ name: 1 }).lean();
    res.json({ centers: centers.map(toPlain) });
  })
);

router.get(
  "/public/impact",
  asyncHandler(async (_req, res) => {
    const impact = await getPublicImpact();
    res.json(impact);
  })
);

export default router;
