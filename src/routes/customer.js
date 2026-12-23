import { Router } from "express";
import { requireCustomer } from "../middleware/auth.js";
import { Area, Category, CollectionRequest, TIME_SLOTS } from "../models/index.js";
import { getCustomerDashboardData } from "../services/analyticsService.js";
import { enrichRequest, withRecyclingSummary } from "../services/requestService.js";
import {
  ApiError,
  asyncHandler,
  buildSort,
  escapeRegex,
  generateRequestNumber,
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
router.use(requireCustomer);

router.get(
  "/dashboard",
  asyncHandler(async (req, res) => {
    const data = await getCustomerDashboardData(req.user.id);
    res.json(data);
  })
);

function validateItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ApiError(400, "Please select at least one waste category.");
  }
  if (items.length > 20) throw new ApiError(400, "You can select at most 20 categories per request.");
  const seen = new Set();
  return items.map((item) => {
    const categoryId = pickString(item?.categoryId);
    if (!categoryId || !isValidObjectId(categoryId) || seen.has(categoryId)) {
      throw new ApiError(400, "Each selected waste category must be unique and valid.");
    }
    seen.add(categoryId);
    const estimatedWeight = toNumber(item.estimatedWeight);
    if (!Number.isFinite(estimatedWeight) || estimatedWeight <= 0 || estimatedWeight > 100000) {
      throw new ApiError(400, "Estimated weight must be greater than 0 kg and no more than 100,000 kg.");
    }
    const wasteDescription = pickString(item.wasteDescription);
    if (wasteDescription.length > 500) throw new ApiError(400, "Waste description is too long (max 500 characters).");
    const wasteImage = pickString(item.wasteImage);
    if (wasteImage && !/^(https?:\/\/|\/)/i.test(wasteImage)) throw new ApiError(400, "Invalid waste image URL.");
    return { categoryId, estimatedWeight: roundWeight(estimatedWeight), wasteDescription, wasteImage };
  });
}

router.post(
  "/requests",
  asyncHandler(async (req, res) => {
    const items = validateItems(req.body.items);
    const pickup = req.body.pickup || {};
    const address = pickString(pickup.address);
    const areaId = pickString(pickup.areaId);
    const preferredTimeSlot = pickString(pickup.preferredTimeSlot);
    const instructions = pickString(pickup.instructions);

    if (address.length < 8) throw new ApiError(400, "Please enter a complete pickup address (at least 8 characters).");
    if (address.length > 400) throw new ApiError(400, "Pickup address is too long.");
    if (!isValidObjectId(areaId)) throw new ApiError(400, "Please select an active service area.");
    if (!TIME_SLOTS.includes(preferredTimeSlot)) throw new ApiError(400, "Please select a valid pickup time slot.");
    if (instructions.length > 600) throw new ApiError(400, "Additional instructions are too long (max 600 characters).");

    const preferredDate = parseDate(pickup.preferredDate, "preferred pickup date");
    if (preferredDate < startOfDay(new Date())) throw new ApiError(400, "Preferred pickup date cannot be in the past.");
    if (preferredDate > new Date(Date.now() + 1000 * 60 * 60 * 24 * 120)) {
      throw new ApiError(400, "Preferred pickup date must be within the next 120 days.");
    }

    const area = await Area.findOne({ _id: areaId, active: true }).lean();
    if (!area) throw new ApiError(400, "The selected service area is not active or does not exist.");

    const categoryIds = items.map((i) => i.categoryId);
    const categories = await Category.find({ _id: { $in: categoryIds }, active: true }).lean();
    if (categories.length !== items.length) {
      throw new ApiError(400, "One or more selected waste categories are inactive or no longer available.");
    }
    const categoryMap = new Map(categories.map((c) => [String(c._id), c]));

    const savedCategories = items.map((item) => {
      const category = categoryMap.get(item.categoryId);
      return {
        categoryId: item.categoryId,
        name: category.name,
        slug: category.slug,
        image: category.image,
        unitPrice: category.pricePerKg,
        estimatedWeight: item.estimatedWeight,
        actualWeight: null,
        wasteDescription: item.wasteDescription,
        wasteImage: item.wasteImage,
      };
    });

    const estimatedWeight = roundWeight(savedCategories.reduce((sum, c) => sum + c.estimatedWeight, 0));
    const estimatedFee = roundMoney(savedCategories.reduce((sum, c) => sum + c.estimatedWeight * c.unitPrice, 0));
    const requestNumber = await generateRequestNumber();
    const now = new Date();

    const request = await CollectionRequest.create({
      requestNumber,
      customerId: req.user.id,
      customer: { name: req.user.name, email: req.user.email, phone: req.user.phone || "" },
      categories: savedCategories,
      pickup: {
        address,
        areaId: String(area._id),
        areaName: area.name,
        city: area.city,
        preferredDate,
        preferredTimeSlot,
        instructions,
      },
      estimatedWeight,
      estimatedFee,
      status: "REQUESTED",
      paymentStatus: "UNPAID",
      statusHistory: [
        {
          status: "REQUESTED",
          at: now,
          byName: req.user.name,
          byRole: "customer",
          note: "Collection request submitted by customer.",
        },
      ],
    });

    await notifyAdmins({
      title: "New collection request",
      message: `${req.user.name} submitted ${requestNumber} for ${area.name}.`,
      type: "request_created",
      link: `/admin/requests/${request._id}`,
    });

    res.status(201).json({
      message: "Collection request submitted successfully. An admin will review it shortly.",
      request: await enrichRequest(request),
    });
  })
);

router.get(
  "/requests",
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query, 8);
    const filter = { customerId: req.user.id };
    const search = pickString(req.query.search);
    if (search) filter.requestNumber = { $regex: escapeRegex(search), $options: "i" };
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
      requests: requests.map((doc) => withRecyclingSummary(toPlain(doc))),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  })
);

router.get(
  "/requests/:id",
  asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) throw new ApiError(404, "Collection request not found.");
    const request = await CollectionRequest.findOne({ _id: req.params.id, customerId: req.user.id });
    if (!request) throw new ApiError(404, "Collection request not found.");
    res.json({ request: await enrichRequest(request) });
  })
);

router.patch(
  "/requests/:id/cancel",
  asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) throw new ApiError(404, "Collection request not found.");
    const request = await CollectionRequest.findOne({ _id: req.params.id, customerId: req.user.id });
    if (!request) throw new ApiError(404, "Collection request not found.");

    const cancellable = ["REQUESTED", "APPROVED", "SCHEDULED"];
    if (!cancellable.includes(request.status)) {
      throw new ApiError(409, `This request can no longer be cancelled because it is ${request.status.replaceAll("_", " ")}.`);
    }
    const reason = pickString(req.body?.reason) || "Cancelled by customer.";
    if (reason.length > 300) throw new ApiError(400, "Cancellation reason is too long.");

    request.status = "CANCELLED";
    request.cancellationReason = reason;
    request.cancelledAt = new Date();
    request.paymentStatus = "UNPAID";
    request.statusHistory.push({
      status: "CANCELLED",
      at: new Date(),
      byName: req.user.name,
      byRole: "customer",
      note: reason,
    });
    await request.save();

    await notifyAdmins({
      title: "Request cancelled",
      message: `${req.user.name} cancelled ${request.requestNumber}.`,
      type: "request_cancelled",
      link: `/admin/requests/${request._id}`,
    });
    if (request.assignedOperatorId) {
      await notify(request.assignedOperatorId, {
        title: "Assigned request cancelled",
        message: `${request.requestNumber} was cancelled by the customer.`,
        type: "request_cancelled",
        link: `/operator/requests/${request._id}`,
      });
    }

    res.json({ message: "Collection request cancelled.", request: await enrichRequest(request) });
  })
);

export default router;
