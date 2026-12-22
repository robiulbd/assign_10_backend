import { Router } from "express";
import { requireOperator } from "../middleware/auth.js";
import { CollectionRequest, RecyclingCenter, TIME_SLOTS, User } from "../models/index.js";
import { getOperatorDashboardData } from "../services/analyticsService.js";
import { enrichRequest } from "../services/requestService.js";
import {
  ApiError,
  asyncHandler,
  buildSort,
  endOfDay,
  escapeRegex,
  isValidObjectId,
  notify,
  notifyAdmins,
  parseDate,
  parsePagination,
  pickString,
  roundMoney,
  roundWeight,
  startOfDay,
  toNumber,
  toPlain,
} from "../utils/http.js";

const router = Router();
router.use(requireOperator);

async function findOwnedRequest(req) {
  if (!isValidObjectId(req.params.id)) throw new ApiError(404, "Collection request not found.");
  const request = await CollectionRequest.findOne({ _id: req.params.id, assignedOperatorId: req.user.id });
  if (!request) throw new ApiError(404, "Collection request not found or not assigned to you.");
  return request;
}

router.get(
  "/dashboard",
  asyncHandler(async (req, res) => {
    res.json(await getOperatorDashboardData(req.user.id));
  })
);

router.get(
  "/requests",
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query, 8);
    const filter = { assignedOperatorId: req.user.id };
    const search = pickString(req.query.search);
    if (search) {
      const regex = new RegExp(escapeRegex(search), "i");
      filter.$or = [{ requestNumber: regex }, { "customer.name": regex }, { "pickup.areaName": regex }];
    }
    const status = pickString(req.query.status).toUpperCase();
    if (status && status !== "ALL") filter.status = status;

    const sort = buildSort(req.query.sort, {
      newest: { field: "createdAt", order: -1 },
      oldest: { field: "createdAt", order: 1 },
      pickup: { field: "pickup.preferredDate", order: -1 },
      amount: { field: "estimatedFee", order: -1 },
    });

    const [requests, total] = await Promise.all([
      CollectionRequest.find(filter).sort(sort).skip(skip).limit(limit).lean(),
      CollectionRequest.countDocuments(filter),
    ]);
    res.json({
      requests: requests.map(toPlain),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  })
);

router.get(
  "/requests/:id",
  asyncHandler(async (req, res) => {
    const request = await findOwnedRequest(req);
    res.json({ request: await enrichRequest(request) });
  })
);

router.patch(
  "/requests/:id/schedule",
  asyncHandler(async (req, res) => {
    const request = await findOwnedRequest(req);
    if (!["APPROVED", "SCHEDULED"].includes(request.status)) {
      throw new ApiError(409, "Pickup can only be scheduled for approved requests that have not been collected yet.");
    }
    const date = parseDate(req.body?.date, "pickup date");
    if (date < startOfDay(new Date())) throw new ApiError(400, "Pickup date cannot be in the past.");
    if (date > new Date(Date.now() + 1000 * 60 * 60 * 24 * 120)) throw new ApiError(400, "Pickup date must be within 120 days.");
    const timeSlot = pickString(req.body?.timeSlot);
    if (!TIME_SLOTS.includes(timeSlot)) throw new ApiError(400, "Please select a valid pickup time slot.");

    const wasScheduled = request.status === "SCHEDULED";
    const now = new Date();
    request.schedule = { date, timeSlot, confirmedAt: now };
    request.status = "SCHEDULED";
    request.statusHistory.push({
      status: "SCHEDULED",
      at: now,
      byName: req.user.name,
      byRole: "operator",
      note: `${wasScheduled ? "Pickup rescheduled" : "Pickup confirmed"} for ${date.toDateString()}, ${timeSlot}.`,
    });
    await request.save();

    await notify(request.customerId, {
      title: wasScheduled ? "Pickup rescheduled" : "Pickup scheduled",
      message: `Your pickup for ${request.requestNumber} is confirmed for ${date.toDateString()} (${timeSlot}).`,
      type: "pickup_scheduled",
      link: `/dashboard/requests/${request._id}`,
    });

    res.json({ message: "Pickup schedule saved.", request: await enrichRequest(request) });
  })
);

router.post(
  "/requests/:id/collect",
  asyncHandler(async (req, res) => {
    const request = await findOwnedRequest(req);
    if (request.status !== "SCHEDULED") {
      throw new ApiError(409, "Waste can only be recorded for a scheduled pickup.");
    }
    const items = req.body?.items;
    if (!Array.isArray(items) || items.length !== request.categories.length) {
      throw new ApiError(400, "Please record actual weight for every selected waste category.");
    }
    const weightMap = new Map();
    for (const item of items) {
      const categoryId = pickString(item?.categoryId);
      const weight = roundWeight(toNumber(item?.actualWeight));
      if (!categoryId || weightMap.has(categoryId)) throw new ApiError(400, "Duplicate or invalid category in collection record.");
      if (!Number.isFinite(weight) || weight <= 0 || weight > 100000) {
        throw new ApiError(400, "Actual collected weight must be greater than 0 kg and no more than 100,000 kg.");
      }
      weightMap.set(categoryId, weight);
    }

    let finalFee = 0;
    for (const category of request.categories) {
      if (!weightMap.has(category.categoryId)) throw new ApiError(400, `Actual weight is missing for ${category.name}.`);
      const actual = weightMap.get(category.categoryId);
      category.actualWeight = actual;
      finalFee += actual * category.unitPrice;
    }
    finalFee = roundMoney(finalFee);

    const collectionDate = req.body?.collectionDate ? parseDate(req.body.collectionDate, "collection date") : new Date();
    if (collectionDate > endOfDay(new Date())) throw new ApiError(400, "Collection date cannot be in the future.");
    if (collectionDate < startOfDay(new Date(Date.now() - 1000 * 60 * 60 * 24 * 60))) {
      throw new ApiError(400, "Collection date is too far in the past.");
    }
    const notes = pickString(req.body?.notes);
    if (notes.length > 1000) throw new ApiError(400, "Collection notes are too long (max 1000 characters).");
    const proofImage = pickString(req.body?.proofImage);
    if (proofImage && !/^(https?:\/\/|\/)/i.test(proofImage)) throw new ApiError(400, "Invalid collection proof image URL.");

    const now = new Date();
    request.collection = {
      date: collectionDate,
      notes,
      proofImage,
      recordedAt: now,
      recordedBy: req.user.name,
    };
    request.finalFee = finalFee;
    request.status = "COLLECTED";
    request.statusHistory.push({
      status: "COLLECTED",
      at: now,
      byName: req.user.name,
      byRole: "operator",
      note: `Actual weights recorded. Backend-calculated final fee: ${finalFee.toFixed(2)}.`,
    });
    await request.save();

    await notify(request.customerId, {
      title: "Waste collected",
      message: `Your waste for ${request.requestNumber} was collected. The operator will confirm the final fee shortly.`,
      type: "waste_collected",
      link: `/dashboard/requests/${request._id}`,
    });

    res.json({
      message: "Collection recorded and final fee calculated by the system.",
      request: await enrichRequest(request),
    });
  })
);

router.post(
  "/requests/:id/confirm-fee",
  asyncHandler(async (req, res) => {
    const request = await findOwnedRequest(req);
    if (request.status !== "COLLECTED") {
      throw new ApiError(409, "The final fee can only be confirmed after waste collection has been recorded.");
    }
    if (request.finalFee === null || request.finalFee === undefined) {
      throw new ApiError(400, "Final fee has not been calculated yet.");
    }
    if (request.finalFee <= 0) throw new ApiError(400, "Final fee must be greater than zero before requesting payment.");
    const now = new Date();
    request.finalFeeConfirmedAt = now;
    request.status = "AWAITING_PAYMENT";
    request.paymentStatus = "UNPAID";
    request.statusHistory.push({
      status: "AWAITING_PAYMENT",
      at: now,
      byName: req.user.name,
      byRole: "operator",
      note: `Final fee of ${request.finalFee.toFixed(2)} confirmed and sent to customer.`,
    });
    await request.save();

    await notify(request.customerId, {
      title: "Final fee ready",
      message: `Final fee for ${request.requestNumber} is ${request.finalFee.toFixed(2)}. You can now pay from your request page.`,
      type: "awaiting_payment",
      link: `/dashboard/requests/${request._id}`,
    });

    res.json({ message: "Final fee confirmed. The customer has been notified.", request: await enrichRequest(request) });
  })
);

router.get(
  "/recycling",
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query, 8);
    const filter = { assignedOperatorId: req.user.id, status: { $in: ["PAID", "COMPLETED"] } };
    const search = pickString(req.query.search);
    if (search) {
      const regex = new RegExp(escapeRegex(search), "i");
      filter.$or = [{ requestNumber: regex }, { "customer.name": regex }];
    }
    const processing = pickString(req.query.processingStatus).toUpperCase();
    if (processing === "PENDING") {
      filter.$and = [
        { $or: [{ recycling: { $size: 0 } }, { "recycling.processingStatus": "PENDING" }] },
      ];
      filter.status = "PAID";
    } else if (processing === "PROCESSED") {
      filter["recycling.0"] = { $exists: true };
      filter["recycling.processingStatus"] = { $ne: "PENDING" };
    }

    const [requests, total] = await Promise.all([
      CollectionRequest.find(filter).sort({ paidAt: -1, createdAt: -1 }).skip(skip).limit(limit).lean(),
      CollectionRequest.countDocuments(filter),
    ]);

    res.json({
      requests: requests.map((doc) => {
        const plain = toPlain(doc);
        return {
          ...plain,
          recyclingSummary: {
            totalActualWeight: (plain.recycling || []).reduce((s, i) => s + (i.actualWeight || 0), 0),
            recyclableWeight: (plain.recycling || []).reduce((s, i) => s + (i.recyclableWeight || 0), 0),
            nonRecyclableWeight: (plain.recycling || []).reduce((s, i) => s + (i.nonRecyclableWeight || 0), 0),
            processingStatus:
              (plain.recycling || []).length === (plain.categories || []).length && plain.recycling.every((i) => i.processingStatus === "PROCESSED")
                ? "PROCESSED"
                : "PENDING",
          },
        };
      }),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  })
);

router.put(
  "/requests/:id/recycling",
  asyncHandler(async (req, res) => {
    const request = await findOwnedRequest(req);
    if (request.status !== "PAID") {
      throw new ApiError(409, "Recycling can only be recorded after payment is verified (request status PAID).");
    }
    const items = req.body?.items;
    if (!Array.isArray(items) || items.length !== request.categories.length) {
      throw new ApiError(400, "Please provide recycling quantities for every collected waste category.");
    }
    const itemMap = new Map();
    for (const item of items) {
      const categoryId = pickString(item?.categoryId);
      if (!categoryId || itemMap.has(categoryId)) throw new ApiError(400, "Duplicate or invalid category in recycling record.");
      itemMap.set(categoryId, item);
    }

    const centerIds = [...new Set(items.map((i) => pickString(i?.recyclingCenterId)).filter(Boolean))];
    for (const id of centerIds) {
      if (!isValidObjectId(id)) throw new ApiError(400, "Invalid recycling center selected.");
    }
    const centers = await RecyclingCenter.find({ _id: { $in: centerIds }, active: true }).lean();
    if (centers.length !== centerIds.length) {
      throw new ApiError(400, "One or more selected recycling centers are inactive or do not exist.");
    }
    const centerMap = new Map(centers.map((c) => [String(c._id), c]));

    const now = new Date();
    const recycling = request.categories.map((category) => {
      const item = itemMap.get(category.categoryId);
      if (!item) throw new ApiError(400, `Recycling data missing for ${category.name}.`);
      if (category.actualWeight === null || category.actualWeight === undefined) {
        throw new ApiError(400, `${category.name} has no recorded actual collected weight.`);
      }
      const recyclable = roundWeight(toNumber(item.recyclableWeight));
      const nonRecyclable = roundWeight(toNumber(item.nonRecyclableWeight));
      if (!Number.isFinite(recyclable) || !Number.isFinite(nonRecyclable) || recyclable < 0 || nonRecyclable < 0) {
        throw new ApiError(400, "Recyclable and non-recyclable weights must be valid non-negative numbers.");
      }
      if (Math.abs(recyclable + nonRecyclable - category.actualWeight) > 0.001) {
        throw new ApiError(
          400,
          `For ${category.name}, recyclable (${recyclable} kg) + non-recyclable (${nonRecyclable} kg) must equal actual collected weight (${category.actualWeight} kg).`
        );
      }
      const notes = pickString(item.processingNotes);
      if (notes.length > 500) throw new ApiError(400, "Processing notes are too long (max 500 characters).");
      const centerId = pickString(item.recyclingCenterId);
      const center = centerId ? centerMap.get(centerId) : null;
      return {
        categoryId: category.categoryId,
        categoryName: category.name,
        actualWeight: category.actualWeight,
        recyclableWeight: recyclable,
        nonRecyclableWeight: nonRecyclable,
        recyclingCenterId: centerId,
        recyclingCenterName: center?.name || "",
        processingStatus: "PROCESSED",
        processingNotes: notes,
        processedAt: now,
        processedBy: req.user.name,
      };
    });

    request.recycling = recycling;
    await request.save();

    await notifyAdmins({
      title: "Recycling recorded",
      message: `${req.user.name} recorded recycling for ${request.requestNumber}.`,
      type: "recycling_recorded",
      link: `/admin/requests/${request._id}`,
    });

    res.json({ message: "Recycling information saved. You can now mark the request as completed.", request: await enrichRequest(request) });
  })
);

router.post(
  "/requests/:id/complete",
  asyncHandler(async (req, res) => {
    const request = await findOwnedRequest(req);
    if (request.status !== "PAID") {
      throw new ApiError(409, "Only a paid request with processed recycling can be marked as completed.");
    }
    const allProcessed =
      request.recycling.length === request.categories.length &&
      request.recycling.every((item) => item.processingStatus === "PROCESSED");
    if (!allProcessed) {
      throw new ApiError(400, "Record recyclable and non-recyclable quantities for every category before completing.");
    }
    const now = new Date();
    request.status = "COMPLETED";
    request.completedAt = now;
    request.statusHistory.push({
      status: "COMPLETED",
      at: now,
      byName: req.user.name,
      byRole: "operator",
      note: "All waste categories processed and recycling recorded.",
    });
    await request.save();

    await notify(request.customerId, {
      title: "Recycling completed",
      message: `Your request ${request.requestNumber} is complete. View the recycling summary in your request details.`,
      type: "recycling_completed",
      link: `/dashboard/requests/${request._id}`,
    });
    await notifyAdmins({
      title: "Request completed",
      message: `${request.requestNumber} was marked completed by ${req.user.name}.`,
      type: "request_completed",
      link: `/admin/requests/${request._id}`,
    });

    res.json({ message: "Collection request marked as completed.", request: await enrichRequest(request) });
  })
);

export default router;
