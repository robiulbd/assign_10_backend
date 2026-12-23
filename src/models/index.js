import mongoose from "mongoose";

const { Schema, model, models } = mongoose;

export const USER_ROLES = ["customer", "operator", "admin"];
export const REQUEST_STATUSES = [
  "REQUESTED",
  "APPROVED",
  "REJECTED",
  "SCHEDULED",
  "COLLECTED",
  "AWAITING_PAYMENT",
  "PAID",
  "COMPLETED",
  "CANCELLED",
];
export const PAYMENT_STATUSES = ["UNPAID", "PENDING", "PAID", "FAILED"];
export const TIME_SLOTS = ["08:00 - 11:00", "11:00 - 14:00", "14:00 - 17:00", "17:00 - 20:00"];
export const PROCESSING_STATUSES = ["PENDING", "PROCESSED"];

function baseOptions(collection) {
  return {
    timestamps: true,
    collection,
    toJSON: {
      virtuals: true,
      versionKey: false,
      transform(_doc, ret) {
        ret.id = String(ret._id);
        delete ret._id;
        return ret;
      },
    },
    toObject: { virtuals: true },
  };
}

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    phone: { type: String, default: "", trim: true },
    role: { type: String, enum: USER_ROLES, default: "customer", index: true },
    isActive: { type: Boolean, default: true, index: true },
    image: { type: String, default: "" },
    emailVerified: { type: Boolean, default: false },
  },
  { ...baseOptions("user"), strict: false }
);

const categorySchema = new Schema(
  {
    name: { type: String, required: true, trim: true, unique: true },
    slug: { type: String, required: true, trim: true, unique: true, index: true },
    description: { type: String, required: true, trim: true },
    image: { type: String, required: true },
    pricePerKg: { type: Number, required: true, min: 0 },
    acceptedWaste: { type: [String], default: [] },
    active: { type: Boolean, default: true, index: true },
  },
  baseOptions("categories")
);

const areaSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    city: { type: String, required: true, trim: true },
    description: { type: String, default: "", trim: true },
    active: { type: Boolean, default: true, index: true },
  },
  baseOptions("areas")
);
areaSchema.index({ name: 1, city: 1 }, { unique: true });

const recyclingCenterSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, unique: true },
    city: { type: String, default: "", trim: true },
    address: { type: String, default: "", trim: true },
    description: { type: String, default: "", trim: true },
    active: { type: Boolean, default: true, index: true },
  },
  baseOptions("recyclingCenters")
);

const requestCategorySchema = new Schema(
  {
    categoryId: { type: String, required: true },
    name: { type: String, required: true },
    image: { type: String, default: "" },
    slug: { type: String, default: "" },
    unitPrice: { type: Number, required: true, min: 0 },
    estimatedWeight: { type: Number, required: true, min: 0 },
    actualWeight: { type: Number, default: null, min: 0 },
    wasteDescription: { type: String, default: "" },
    wasteImage: { type: String, default: "" },
  },
  { _id: false }
);

const statusHistorySchema = new Schema(
  {
    status: { type: String, enum: REQUEST_STATUSES, required: true },
    at: { type: Date, default: Date.now },
    byName: { type: String, default: "System" },
    byRole: { type: String, default: "system" },
    note: { type: String, default: "" },
  },
  { _id: false }
);

const recyclingItemSchema = new Schema(
  {
    categoryId: { type: String, required: true },
    categoryName: { type: String, required: true },
    actualWeight: { type: Number, required: true, min: 0 },
    recyclableWeight: { type: Number, required: true, min: 0 },
    nonRecyclableWeight: { type: Number, required: true, min: 0 },
    recyclingCenterId: { type: String, default: "" },
    recyclingCenterName: { type: String, default: "" },
    processingStatus: { type: String, enum: PROCESSING_STATUSES, default: "PENDING" },
    processingNotes: { type: String, default: "" },
    processedAt: { type: Date, default: null },
    processedBy: { type: String, default: "" },
  },
  { _id: false }
);

const collectionRequestSchema = new Schema(
  {
    requestNumber: { type: String, required: true, unique: true, index: true },
    customerId: { type: String, required: true, index: true },
    customer: {
      name: { type: String, required: true },
      email: { type: String, default: "" },
      phone: { type: String, default: "" },
    },
    categories: { type: [requestCategorySchema], required: true },
    pickup: {
      address: { type: String, required: true },
      areaId: { type: String, required: true },
      areaName: { type: String, required: true },
      city: { type: String, required: true },
      preferredDate: { type: Date, required: true },
      preferredTimeSlot: { type: String, required: true },
      instructions: { type: String, default: "" },
    },
    estimatedWeight: { type: Number, default: 0 },
    estimatedFee: { type: Number, default: 0 },
    status: { type: String, enum: REQUEST_STATUSES, default: "REQUESTED", index: true },
    paymentStatus: { type: String, enum: PAYMENT_STATUSES, default: "UNPAID", index: true },
    assignedOperatorId: { type: String, default: null, index: true },
    rejectionReason: { type: String, default: "" },
    cancellationReason: { type: String, default: "" },
    schedule: {
      date: { type: Date, default: null },
      timeSlot: { type: String, default: "" },
      confirmedAt: { type: Date, default: null },
    },
    collection: {
      date: { type: Date, default: null },
      notes: { type: String, default: "" },
      proofImage: { type: String, default: "" },
      recordedAt: { type: Date, default: null },
      recordedBy: { type: String, default: "" },
    },
    finalFee: { type: Number, default: null },
    finalFeeConfirmedAt: { type: Date, default: null },
    paidPaymentId: { type: String, default: null },
    paidAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    recycling: { type: [recyclingItemSchema], default: [] },
    statusHistory: { type: [statusHistorySchema], default: [] },
  },
  {
    ...baseOptions("collectionRequests"),
    // `collection` is a business field on this schema (pickup proof details),
    // not Mongoose's internal Collection handle.
    suppressReservedKeysWarning: true,
  }
);

collectionRequestSchema.index({ createdAt: -1 });
collectionRequestSchema.index({ customerId: 1, status: 1 });

const paymentSchema = new Schema(
  {
    requestId: { type: Schema.Types.ObjectId, ref: "CollectionRequest", required: true, index: true },
    requestNumber: { type: String, required: true },
    customerId: { type: String, required: true, index: true },
    transactionId: { type: String, required: true, unique: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: "usd" },
    method: { type: String, default: "card" },
    gateway: { type: String, enum: ["sslcommerz", "demo"], default: "demo" },
    status: { type: String, enum: ["PENDING", "PAID", "FAILED", "CANCELLED"], default: "PENDING", index: true },
    paidAt: { type: Date, default: null },
    failureReason: { type: String, default: "" },
    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  baseOptions("payments")
);
// Database-level guarantee: at most one successful payment per collection request.
paymentSchema.index(
  { requestId: 1 },
  { unique: true, name: "one_paid_payment_per_request", partialFilterExpression: { status: "PAID" } }
);

const notificationSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    title: { type: String, required: true },
    message: { type: String, required: true },
    type: { type: String, default: "info" },
    link: { type: String, default: "" },
    read: { type: Boolean, default: false, index: true },
  },
  baseOptions("notifications")
);
notificationSchema.index({ userId: 1, createdAt: -1 });

export const User = models.User || model("User", userSchema);
export const Category = models.Category || model("Category", categorySchema);
export const Area = models.Area || model("Area", areaSchema);
export const RecyclingCenter = models.RecyclingCenter || model("RecyclingCenter", recyclingCenterSchema);
export const CollectionRequest = models.CollectionRequest || model("CollectionRequest", collectionRequestSchema);
export const Payment = models.Payment || model("Payment", paymentSchema);
export const Notification = models.Notification || model("Notification", notificationSchema);
