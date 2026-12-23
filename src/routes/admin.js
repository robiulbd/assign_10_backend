import { Router } from "express";
import { requireAdmin } from "../middleware/auth.js";
import { Area, Category, CollectionRequest, RecyclingCenter, User } from "../models/index.js";
import { getAdminDashboardData } from "../services/analyticsService.js";
import { enrichRequest, withRecyclingSummary } from "../services/requestService.js";
import {
  ApiError,
  asyncHandler,
  buildSort,
  escapeRegex,
  isEmail,
  isValidObjectId,
  notify,
  parsePagination,
  pickString,
  slugify,
  toNumber,
  toPlain,
  toPublicUser,
} from "../utils/http.js";

const router = Router();
router.use(requireAdmin);

const operatorStatsExpr = {
  $sum: {
    $map: {
      input: { $ifNull: ["$categories", []] },
      as: "c",
      in: { $ifNull: ["$$c.actualWeight", 0] },
    },
  },
};

function boolValue(value, fallback = true) {
  if (typeof value === "boolean") return value;
  if (["true", "1", "on", "yes"].includes(String(value).toLowerCase())) return true;
  if (["false", "0", "off", "no"].includes(String(value).toLowerCase())) return false;
  return fallback;
}

function parseAcceptedWaste(value) {
  let arr = value;
  if (typeof value === "string") arr = value.split(/[\n,]/);
  if (!Array.isArray(arr)) return [];
  const cleaned = arr.map((item) => String(item).trim()).filter(Boolean);
  return [...new Set(cleaned)].slice(0, 30);
}

function parseCategoryBody(body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.name !== undefined) {
    const name = pickString(body.name);
    if (name.length < 2 || name.length > 80) throw new ApiError(400, "Category name must be between 2 and 80 characters.");
    out.name = name;
  }
  if (!partial || body.description !== undefined) {
    const description = pickString(body.description);
    if (description.length < 10 || description.length > 2000) {
      throw new ApiError(400, "Description must be between 10 and 2000 characters.");
    }
    out.description = description;
  }
  if (!partial || body.image !== undefined) {
    const image = pickString(body.image);
    if (!image || !/^(https?:\/\/|\/)/i.test(image)) throw new ApiError(400, "A valid category image is required.");
    out.image = image;
  }
  if (!partial || body.pricePerKg !== undefined) {
    const price = toNumber(body.pricePerKg);
    if (!Number.isFinite(price) || price < 0 || price > 100000) {
      throw new ApiError(400, "Price per kg must be a valid non-negative number.");
    }
    out.pricePerKg = Math.round(price * 100) / 100;
  }
  if (!partial || body.active !== undefined) out.active = boolValue(body.active, true);
  if (!partial || body.acceptedWaste !== undefined) out.acceptedWaste = parseAcceptedWaste(body.acceptedWaste);
  return out;
}

async function uniqueCategorySlug(name, excludeId = null) {
  const base = slugify(name) || "category";
  let slug = base;
  let i = 1;
  while (await Category.exists({ slug, ...(excludeId ? { _id: { $ne: excludeId } } : {}) })) {
    i += 1;
    slug = `${base}-${i}`;
  }
  return slug;
}

function checkId(id, label = "Record") {
  if (!isValidObjectId(id)) throw new ApiError(404, `${label} not found.`);
}

/* ----------------------------- Dashboard ----------------------------- */

router.get(
  "/dashboard",
  asyncHandler(async (_req, res) => {
    res.json(await getAdminDashboardData());
  })
);

router.get(
  "/analytics",
  asyncHandler(async (_req, res) => {
    const data = await getAdminDashboardData();
    res.json({ areaStats: data.areaStats, centerPerformance: data.centerPerformance });
  })
);

/* ----------------------------- Categories ----------------------------- */

router.get(
  "/categories",
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query, 8);
    const filter = {};
    const search = pickString(req.query.search);
    if (search) {
      const regex = new RegExp(escapeRegex(search), "i");
      filter.$or = [{ name: regex }, { description: regex }];
    }
    const active = pickString(req.query.active).toLowerCase();
    if (active === "true" || active === "false") filter.active = active === "true";

    const sort = buildSort(req.query.sort, {
      newest: { field: "createdAt", order: -1 },
      oldest: { field: "createdAt", order: 1 },
      name: { field: "name", order: 1 },
      priceAsc: { field: "pricePerKg", order: 1 },
      priceDesc: { field: "pricePerKg", order: -1 },
    });

    const [categories, total] = await Promise.all([
      Category.find(filter).sort(sort).skip(skip).limit(limit).lean(),
      Category.countDocuments(filter),
    ]);
    res.json({
      categories: categories.map(toPlain),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  })
);

router.post(
  "/categories",
  asyncHandler(async (req, res) => {
    const data = parseCategoryBody(req.body);
    const duplicate = await Category.findOne({ name: { $regex: `^${escapeRegex(data.name)}$`, $options: "i" } }).lean();
    if (duplicate) throw new ApiError(409, "A category with this name already exists.");
    const category = await Category.create({ ...data, slug: await uniqueCategorySlug(data.name) });
    res.status(201).json({ message: "Waste category created.", category: toPlain(category) });
  })
);

router.get(
  "/categories/:id",
  asyncHandler(async (req, res) => {
    checkId(req.params.id, "Category");
    const category = await Category.findById(req.params.id).lean();
    if (!category) throw new ApiError(404, "Category not found.");
    res.json({ category: toPlain(category) });
  })
);

router.patch(
  "/categories/:id",
  asyncHandler(async (req, res) => {
    checkId(req.params.id, "Category");
    const category = await Category.findById(req.params.id);
    if (!category) throw new ApiError(404, "Category not found.");
    const data = parseCategoryBody(req.body, { partial: true });
    if (data.name && data.name.toLowerCase() !== category.name.toLowerCase()) {
      const duplicate = await Category.findOne({
        _id: { $ne: category._id },
        name: { $regex: `^${escapeRegex(data.name)}$`, $options: "i" },
      }).lean();
      if (duplicate) throw new ApiError(409, "A category with this name already exists.");
      category.slug = await uniqueCategorySlug(data.name, category._id);
    }
    Object.assign(category, data);
    await category.save();
    res.json({ message: "Waste category updated.", category: toPlain(category) });
  })
);

router.delete(
  "/categories/:id",
  asyncHandler(async (req, res) => {
    checkId(req.params.id, "Category");
    const category = await Category.findById(req.params.id);
    if (!category) throw new ApiError(404, "Category not found.");
    const used = await CollectionRequest.countDocuments({ "categories.categoryId": String(category._id) });
    if (used > 0) {
      category.active = false;
      await category.save();
      return res.json({
        deactivated: true,
        message: "This category is used in collection records, so it was deactivated instead of deleted. Existing requests keep their saved details.",
        category: toPlain(category),
      });
    }
    await category.deleteOne();
    return res.json({ deleted: true, message: "Waste category deleted." });
  })
);

/* ------------------------------ Operators ----------------------------- */

async function getOperatorStatsMap(ids) {
  if (!ids.length) return new Map();
  const rows = await CollectionRequest.aggregate([
    { $match: { assignedOperatorId: { $in: ids } } },
    {
      $group: {
        _id: "$assignedOperatorId",
        totalAssigned: { $sum: 1 },
        newAssigned: { $sum: { $cond: [{ $eq: ["$status", "APPROVED"] }, 1, 0] } },
        scheduled: { $sum: { $cond: [{ $eq: ["$status", "SCHEDULED"] }, 1, 0] } },
        completed: { $sum: { $cond: [{ $eq: ["$status", "COMPLETED"] }, 1, 0] } },
        collectedWeight: { $sum: operatorStatsExpr },
      },
    },
  ]);
  return new Map(
    rows.map((row) => [
      row._id,
      {
        totalAssigned: row.totalAssigned,
        newAssigned: row.newAssigned,
        scheduled: row.scheduled,
        completed: row.completed,
        collectedWeight: Math.round((row.collectedWeight || 0) * 1000) / 1000,
      },
    ])
  );
}

const EMPTY_OPERATOR_STATS = { totalAssigned: 0, newAssigned: 0, scheduled: 0, completed: 0, collectedWeight: 0 };

router.get(
  "/operators",
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query, 8);
    const filter = { role: "operator" };
    const search = pickString(req.query.search);
    if (search) {
      const regex = new RegExp(escapeRegex(search), "i");
      filter.$or = [{ name: regex }, { email: regex }, { phone: regex }];
    }
    const active = pickString(req.query.active).toLowerCase();
    if (active === "true" || active === "false") filter.isActive = active === "true";

    const sort = buildSort(req.query.sort, {
      newest: { field: "createdAt", order: -1 },
      name: { field: "name", order: 1 },
    });
    const [operators, total] = await Promise.all([
      User.find(filter).sort(sort).skip(skip).limit(limit).lean(),
      User.countDocuments(filter),
    ]);
    const stats = await getOperatorStatsMap(operators.map((o) => String(o._id)));
    res.json({
      operators: operators.map((o) => ({ ...toPublicUser(o), stats: stats.get(String(o._id)) || EMPTY_OPERATOR_STATS })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  })
);

function validateOperatorFields(body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.name !== undefined) {
    const name = pickString(body.name);
    if (name.length < 2 || name.length > 80) throw new ApiError(400, "Full name must be between 2 and 80 characters.");
    out.name = name;
  }
  if (body.phone !== undefined || !partial) {
    const phone = pickString(body.phone);
    if (!/^[+\d][\d\s\-()]{6,19}$/.test(phone)) throw new ApiError(400, "Please enter a valid phone number.");
    out.phone = phone;
  }
  if (body.isActive !== undefined) out.isActive = boolValue(body.isActive, true);
  return out;
}

router.post(
  "/operators",
  asyncHandler(async (req, res) => {
    const fields = validateOperatorFields(req.body);
    const email = pickString(req.body.email).toLowerCase();
    const password = typeof req.body.password === "string" ? req.body.password : "";
    if (!isEmail(email)) throw new ApiError(400, "Please enter a valid email address.");
    if (password.length < 8) throw new ApiError(400, "Temporary password must be at least 8 characters long.");
    const existing = await User.findOne({ email }).lean();
    if (existing) throw new ApiError(409, "An account with this email already exists.");

    const auth = req.app.locals.auth;
    let created;
    try {
      created = await auth.api.signUpEmail({ body: { name: fields.name, email, password, phone: fields.phone } });
    } catch (error) {
      console.error("[admin] Operator signup error:", error?.body?.message || error?.message);
      throw new ApiError(400, error?.body?.message || "Could not create the operator account. Check the email and password.");
    }
    const userId = created?.user?.id;
    if (!userId) throw new ApiError(500, "Operator account could not be created.");
    const user = await User.findByIdAndUpdate(
      userId,
      { $set: { role: "operator", phone: fields.phone, isActive: fields.isActive !== false, name: fields.name } },
      { returnDocument: "after" }
    );
    if (!user) throw new ApiError(500, "Operator account could not be saved.");
    res.status(201).json({
      message: "Operator account created successfully.",
      operator: { ...toPublicUser(user), stats: EMPTY_OPERATOR_STATS },
    });
  })
);

router.get(
  "/operators/:id",
  asyncHandler(async (req, res) => {
    checkId(req.params.id, "Operator");
    const operator = await User.findOne({ _id: req.params.id, role: "operator" }).lean();
    if (!operator) throw new ApiError(404, "Operator not found.");
    const stats = await getOperatorStatsMap([String(operator._id)]);
    const requests = await CollectionRequest.find({ assignedOperatorId: String(operator._id) })
      .sort({ createdAt: -1 })
      .limit(10)
      .select("requestNumber customer.name pickup.areaName status paymentStatus finalFee estimatedFee createdAt")
      .lean();
    res.json({
      operator: { ...toPublicUser(operator), stats: stats.get(String(operator._id)) || EMPTY_OPERATOR_STATS },
      requests: requests.map(toPlain),
    });
  })
);

router.patch(
  "/operators/:id",
  asyncHandler(async (req, res) => {
    checkId(req.params.id, "Operator");
    const operator = await User.findOne({ _id: req.params.id, role: "operator" });
    if (!operator) throw new ApiError(404, "Operator not found.");
    const updates = validateOperatorFields(req.body, { partial: true });
    if (!Object.keys(updates).length) throw new ApiError(400, "No operator fields to update.");
    Object.assign(operator, updates);
    await operator.save();
    const stats = await getOperatorStatsMap([String(operator._id)]);
    res.json({
      message: "Operator updated successfully.",
      operator: { ...toPublicUser(operator), stats: stats.get(String(operator._id)) || EMPTY_OPERATOR_STATS },
    });
  })
);

router.delete(
  "/operators/:id",
  asyncHandler(async (req, res) => {
    checkId(req.params.id, "Operator");
    const operator = await User.findOne({ _id: req.params.id, role: "operator" });
    if (!operator) throw new ApiError(404, "Operator not found.");
    const assigned = await CollectionRequest.countDocuments({ assignedOperatorId: String(operator._id) });
    if (assigned > 0) {
      operator.isActive = false;
      await operator.save();
      return res.json({
        deactivated: true,
        message: "This operator has assigned collection records and was deactivated instead of deleted.",
        operator: toPublicUser(operator),
      });
    }
    const id = String(operator._id);
    const db = req.app.locals.db;
    await Promise.all([
      db.collection("account").deleteMany({ userId: id }),
      db.collection("session").deleteMany({ userId: id }),
      operator.deleteOne(),
    ]);
    return res.json({ deleted: true, message: "Operator account deleted." });
  })
);

/* ------------------------------- Areas ------------------------------- */

function validateAreaFields(body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.name !== undefined) {
    const name = pickString(body.name);
    if (name.length < 2 || name.length > 80) throw new ApiError(400, "Area name must be between 2 and 80 characters.");
    out.name = name;
  }
  if (!partial || body.city !== undefined) {
    const city = pickString(body.city);
    if (city.length < 2 || city.length > 80) throw new ApiError(400, "City or district must be between 2 and 80 characters.");
    out.city = city;
  }
  if (body.description !== undefined || !partial) {
    const description = pickString(body.description);
    if (description.length > 500) throw new ApiError(400, "Description is too long (max 500 characters).");
    out.description = description || `${out.name || body.name || "Service"} collection area.`;
  }
  if (body.active !== undefined) out.active = boolValue(body.active, true);
  return out;
}

router.get(
  "/areas",
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query, 8);
    const filter = {};
    const search = pickString(req.query.search);
    if (search) {
      const regex = new RegExp(escapeRegex(search), "i");
      filter.$or = [{ name: regex }, { city: regex }, { description: regex }];
    }
    const active = pickString(req.query.active).toLowerCase();
    if (active === "true" || active === "false") filter.active = active === "true";
    const [areas, total] = await Promise.all([
      Area.find(filter).sort({ city: 1, name: 1 }).skip(skip).limit(limit).lean(),
      Area.countDocuments(filter),
    ]);
    const usage = await CollectionRequest.aggregate([
      { $group: { _id: "$pickup.areaId", requests: { $sum: 1 } } },
    ]);
    const usageMap = new Map(usage.map((u) => [u._id, u.requests]));
    res.json({
      areas: areas.map((a) => ({ ...toPlain(a), requestsCount: usageMap.get(String(a._id)) || 0 })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  })
);

router.post(
  "/areas",
  asyncHandler(async (req, res) => {
    const data = validateAreaFields(req.body);
    const duplicate = await Area.findOne({
      name: { $regex: `^${escapeRegex(data.name)}$`, $options: "i" },
      city: { $regex: `^${escapeRegex(data.city)}$`, $options: "i" },
    }).lean();
    if (duplicate) throw new ApiError(409, "A service area with this name already exists in that city.");
    const area = await Area.create(data);
    res.status(201).json({ message: "Service area created.", area: { ...toPlain(area), requestsCount: 0 } });
  })
);

router.patch(
  "/areas/:id",
  asyncHandler(async (req, res) => {
    checkId(req.params.id, "Area");
    const area = await Area.findById(req.params.id);
    if (!area) throw new ApiError(404, "Service area not found.");
    const data = validateAreaFields(req.body, { partial: true });
    if (!Object.keys(data).length) throw new ApiError(400, "No area fields to update.");
    const nextName = data.name || area.name;
    const nextCity = data.city || area.city;
    const duplicate = await Area.findOne({
      _id: { $ne: area._id },
      name: { $regex: `^${escapeRegex(nextName)}$`, $options: "i" },
      city: { $regex: `^${escapeRegex(nextCity)}$`, $options: "i" },
    }).lean();
    if (duplicate) throw new ApiError(409, "A service area with this name already exists in that city.");
    Object.assign(area, data);
    await area.save();
    res.json({ message: "Service area updated.", area: toPlain(area) });
  })
);

router.delete(
  "/areas/:id",
  asyncHandler(async (req, res) => {
    checkId(req.params.id, "Area");
    const area = await Area.findById(req.params.id);
    if (!area) throw new ApiError(404, "Service area not found.");
    const used = await CollectionRequest.countDocuments({ "pickup.areaId": String(area._id) });
    if (used > 0) {
      area.active = false;
      await area.save();
      return res.json({
        deactivated: true,
        message: "This area is used in collection records and was deactivated instead of deleted.",
        area: toPlain(area),
      });
    }
    await area.deleteOne();
    return res.json({ deleted: true, message: "Service area deleted." });
  })
);

/* -------------------------- Recycling Centers ------------------------- */

function validateCenterFields(body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.name !== undefined) {
    const name = pickString(body.name);
    if (name.length < 2 || name.length > 100) throw new ApiError(400, "Center name must be between 2 and 100 characters.");
    out.name = name;
  }
  for (const key of ["city", "address", "description"]) {
    if (body[key] !== undefined || !partial) {
      const value = pickString(body[key]);
      if (value.length > 500) throw new ApiError(400, `${key} is too long.`);
      out[key] = value;
    }
  }
  if (body.active !== undefined) out.active = boolValue(body.active, true);
  return out;
}

router.get(
  "/centers",
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query, 8);
    const filter = {};
    const search = pickString(req.query.search);
    if (search) {
      const regex = new RegExp(escapeRegex(search), "i");
      filter.$or = [{ name: regex }, { city: regex }, { address: regex }];
    }
    const active = pickString(req.query.active).toLowerCase();
    if (active === "true" || active === "false") filter.active = active === "true";
    const [centers, total] = await Promise.all([
      RecyclingCenter.find(filter).sort({ name: 1 }).skip(skip).limit(limit).lean(),
      RecyclingCenter.countDocuments(filter),
    ]);
    const usage = await CollectionRequest.aggregate([
      { $unwind: "$recycling" },
      { $group: { _id: "$recycling.recyclingCenterId", batches: { $sum: 1 } } },
    ]);
    const usageMap = new Map(usage.map((u) => [u._id, u.batches]));
    res.json({
      centers: centers.map((c) => ({ ...toPlain(c), batchesCount: usageMap.get(String(c._id)) || 0 })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  })
);

router.post(
  "/centers",
  asyncHandler(async (req, res) => {
    const data = validateCenterFields(req.body);
    const duplicate = await RecyclingCenter.findOne({ name: { $regex: `^${escapeRegex(data.name)}$`, $options: "i" } }).lean();
    if (duplicate) throw new ApiError(409, "A recycling center with this name already exists.");
    const center = await RecyclingCenter.create(data);
    res.status(201).json({ message: "Recycling center created.", center: { ...toPlain(center), batchesCount: 0 } });
  })
);

router.patch(
  "/centers/:id",
  asyncHandler(async (req, res) => {
    checkId(req.params.id, "Recycling center");
    const center = await RecyclingCenter.findById(req.params.id);
    if (!center) throw new ApiError(404, "Recycling center not found.");
    const data = validateCenterFields(req.body, { partial: true });
    if (!Object.keys(data).length) throw new ApiError(400, "No recycling center fields to update.");
    if (data.name && data.name.toLowerCase() !== center.name.toLowerCase()) {
      const duplicate = await RecyclingCenter.findOne({
        _id: { $ne: center._id },
        name: { $regex: `^${escapeRegex(data.name)}$`, $options: "i" },
      }).lean();
      if (duplicate) throw new ApiError(409, "A recycling center with this name already exists.");
    }
    Object.assign(center, data);
    await center.save();
    res.json({ message: "Recycling center updated.", center: toPlain(center) });
  })
);

router.delete(
  "/centers/:id",
  asyncHandler(async (req, res) => {
    checkId(req.params.id, "Recycling center");
    const center = await RecyclingCenter.findById(req.params.id);
    if (!center) throw new ApiError(404, "Recycling center not found.");
    const used = await CollectionRequest.countDocuments({ "recycling.recyclingCenterId": String(center._id) });
    if (used > 0) {
      center.active = false;
      await center.save();
      return res.json({
        deactivated: true,
        message: "This recycling center has processing records and was deactivated instead of deleted.",
        center: toPlain(center),
      });
    }
    await center.deleteOne();
    return res.json({ deleted: true, message: "Recycling center deleted." });
  })
);

/* --------------------------- Collection Requests ---------------------- */

router.get(
  "/requests",
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query, 10);
    const filter = {};
    const search = pickString(req.query.search);
    if (search) {
      const regex = new RegExp(escapeRegex(search), "i");
      filter.$or = [{ requestNumber: regex }, { "customer.name": regex }, { "customer.phone": regex }];
    }
    const status = pickString(req.query.status).toUpperCase();
    if (status && status !== "ALL") filter.status = status;
    const paymentStatus = pickString(req.query.paymentStatus).toUpperCase();
    if (paymentStatus && paymentStatus !== "ALL") filter.paymentStatus = paymentStatus;
    const areaId = pickString(req.query.areaId);
    if (areaId && isValidObjectId(areaId)) filter["pickup.areaId"] = areaId;
    const operatorId = pickString(req.query.operatorId);
    if (operatorId) filter.assignedOperatorId = operatorId;

    const sort = buildSort(req.query.sort, {
      newest: { field: "createdAt", order: -1 },
      oldest: { field: "createdAt", order: 1 },
      pickup: { field: "pickup.preferredDate", order: -1 },
      amount: { field: "estimatedFee", order: -1 },
      status: { field: "status", order: 1 },
    });

    const [requests, total] = await Promise.all([
      CollectionRequest.find(filter).sort(sort).skip(skip).limit(limit).lean(),
      CollectionRequest.countDocuments(filter),
    ]);

    const operatorIds = [...new Set(requests.map((r) => r.assignedOperatorId).filter(Boolean))];
    const operators = await User.find({ _id: { $in: operatorIds } })
      .select("name email phone role image isActive createdAt")
      .lean();
    const operatorMap = new Map(operators.map((o) => [String(o._id), toPublicUser(o)]));

    res.json({
      requests: requests.map((r) => {
        const plain = withRecyclingSummary(toPlain(r));
        plain.operator = plain.assignedOperatorId ? operatorMap.get(plain.assignedOperatorId) || null : null;
        return plain;
      }),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  })
);

router.get(
  "/requests/:id",
  asyncHandler(async (req, res) => {
    checkId(req.params.id, "Collection request");
    const request = await CollectionRequest.findById(req.params.id);
    if (!request) throw new ApiError(404, "Collection request not found.");
    res.json({ request: await enrichRequest(request) });
  })
);

router.patch(
  "/requests/:id/approve",
  asyncHandler(async (req, res) => {
    checkId(req.params.id, "Collection request");
    const request = await CollectionRequest.findById(req.params.id);
    if (!request) throw new ApiError(404, "Collection request not found.");
    if (!["REQUESTED", "APPROVED", "SCHEDULED"].includes(request.status)) {
      throw new ApiError(409, "Only requests that have not been collected can be approved or reassigned.");
    }
    const operatorId = pickString(req.body?.operatorId);
    if (!isValidObjectId(operatorId)) throw new ApiError(400, "Please select an active operator.");
    const operator = await User.findOne({ _id: operatorId, role: "operator", isActive: { $ne: false } }).lean();
    if (!operator) throw new ApiError(400, "Selected operator is not active or does not exist.");

    const now = new Date();
    const oldOperatorId = request.assignedOperatorId;
    const isReassign = Boolean(oldOperatorId) && oldOperatorId !== operatorId;
    const isFirstApproval = request.status === "REQUESTED";
    request.assignedOperatorId = operatorId;
    if (isFirstApproval) request.status = "APPROVED";
    request.rejectionReason = "";
    request.statusHistory.push({
      status: request.status,
      at: now,
      byName: req.user.name,
      byRole: "admin",
      note: isReassign
        ? `Reassigned to operator ${operator.name}.`
        : `Approved and assigned to operator ${operator.name}.`,
    });
    await request.save();

    await notify(operatorId, {
      title: isReassign ? "Request assigned to you" : "New request assigned",
      message: `${request.requestNumber} in ${request.pickup.areaName} has been assigned to you. Please confirm the pickup schedule.`,
      type: "request_assigned",
      link: `/operator/requests/${request._id}`,
    });
    await notify(request.customerId, {
      title: isReassign ? "Operator updated" : "Request approved",
      message: isReassign
        ? `Your request ${request.requestNumber} has been reassigned to ${operator.name}.`
        : `Your request ${request.requestNumber} was approved and assigned to ${operator.name}, who will confirm your pickup schedule.`,
      type: "request_approved",
      link: `/dashboard/requests/${request._id}`,
    });
    if (isReassign && oldOperatorId) {
      await notify(oldOperatorId, {
        title: "Request reassigned",
        message: `${request.requestNumber} is no longer assigned to you.`,
        type: "request_reassigned",
        link: `/operator/requests`,
      });
    }

    res.json({
      message: isReassign ? "Operator reassigned successfully." : "Request approved and operator assigned.",
      request: await enrichRequest(request),
    });
  })
);

router.patch(
  "/requests/:id/reject",
  asyncHandler(async (req, res) => {
    checkId(req.params.id, "Collection request");
    const request = await CollectionRequest.findById(req.params.id);
    if (!request) throw new ApiError(404, "Collection request not found.");
    if (!["REQUESTED", "APPROVED"].includes(request.status)) {
      throw new ApiError(409, "Only requests that have not been scheduled or collected can be rejected.");
    }
    const reason = pickString(req.body?.reason);
    if (reason.length < 3 || reason.length > 500) {
      throw new ApiError(400, "Please provide a rejection reason between 3 and 500 characters.");
    }
    const now = new Date();
    request.status = "REJECTED";
    request.rejectionReason = reason;
    request.paymentStatus = "UNPAID";
    request.statusHistory.push({
      status: "REJECTED",
      at: now,
      byName: req.user.name,
      byRole: "admin",
      note: reason,
    });
    await request.save();

    await notify(request.customerId, {
      title: "Request rejected",
      message: `Your request ${request.requestNumber} was rejected. Reason: ${reason}`,
      type: "request_rejected",
      link: `/dashboard/requests/${request._id}`,
    });
    if (request.assignedOperatorId) {
      await notify(request.assignedOperatorId, {
        title: "Assigned request rejected",
        message: `${request.requestNumber} was rejected by an administrator.`,
        type: "request_rejected",
        link: `/operator/requests`,
      });
    }

    res.json({ message: "Request rejected and customer notified.", request: await enrichRequest(request) });
  })
);

router.patch(
  "/requests/:id/cancel",
  asyncHandler(async (req, res) => {
    checkId(req.params.id, "Collection request");
    const request = await CollectionRequest.findById(req.params.id);
    if (!request) throw new ApiError(404, "Collection request not found.");
    if (!["REQUESTED", "APPROVED", "SCHEDULED"].includes(request.status)) {
      throw new ApiError(409, "Only requests that have not been collected can be cancelled.");
    }
    const reason = pickString(req.body?.reason) || "Cancelled by administrator.";
    if (reason.length > 500) throw new ApiError(400, "Cancellation reason is too long.");
    const now = new Date();
    request.status = "CANCELLED";
    request.cancellationReason = reason;
    request.cancelledAt = now;
    request.paymentStatus = "UNPAID";
    request.statusHistory.push({
      status: "CANCELLED",
      at: now,
      byName: req.user.name,
      byRole: "admin",
      note: reason,
    });
    await request.save();

    await notify(request.customerId, {
      title: "Request cancelled by admin",
      message: `Your request ${request.requestNumber} was cancelled. Reason: ${reason}`,
      type: "request_cancelled",
      link: `/dashboard/requests/${request._id}`,
    });
    if (request.assignedOperatorId) {
      await notify(request.assignedOperatorId, {
        title: "Assigned request cancelled",
        message: `${request.requestNumber} was cancelled by an administrator.`,
        type: "request_cancelled",
        link: `/operator/requests`,
      });
    }

    res.json({ message: "Request cancelled.", request: await enrichRequest(request) });
  })
);

export default router;
