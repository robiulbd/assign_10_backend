import { Payment, User } from "../models/index.js";
import { roundWeight, toPlain, toPublicUser } from "../utils/http.js";

/**
 * Builds the recycling progress summary for a collection request.
 * Shared by every request endpoint (lists and detail) so the response shape
 * and the numbers always agree no matter where the request was loaded from.
 */
export function summarizeRecycling(request = {}) {
  const recycling = request.recycling || [];
  const categories = request.categories || [];
  const recycledActualWeight = recycling.reduce((sum, item) => sum + (item.actualWeight || 0), 0);
  const collectedActualWeight = categories.reduce((sum, item) => sum + (item.actualWeight || 0), 0);
  // Actual collected weight is known as soon as the operator records weights,
  // before recycling is documented. Both sources agree once recycling exists.
  const totalActualWeight = collectedActualWeight > 0 ? collectedActualWeight : recycledActualWeight;
  const recyclableWeight = recycling.reduce((sum, item) => sum + (item.recyclableWeight || 0), 0);
  const nonRecyclableWeight = recycling.reduce((sum, item) => sum + (item.nonRecyclableWeight || 0), 0);
  const processedCategories = recycling.filter((item) => item.processingStatus === "PROCESSED").length;
  const processingStatus =
    recycling.length > 0 &&
    recycling.length === categories.length &&
    recycling.every((item) => item.processingStatus === "PROCESSED")
      ? "PROCESSED"
      : "PENDING";

  return {
    totalActualWeight: roundWeight(totalActualWeight),
    recyclableWeight: roundWeight(recyclableWeight),
    nonRecyclableWeight: roundWeight(nonRecyclableWeight),
    processedCategories,
    totalCategories: categories.length,
    processingStatus,
  };
}

/** Attaches `recyclingSummary` to an already-serialized request object. */
export function withRecyclingSummary(plain) {
  return { ...plain, recyclingSummary: summarizeRecycling(plain) };
}

export async function enrichRequest(requestDoc, { includePayments = true } = {}) {
  const obj = toPlain(requestDoc);
  if (obj.assignedOperatorId) {
    const operator = await User.findById(obj.assignedOperatorId).lean();
    obj.operator = operator ? toPublicUser(operator) : null;
  } else {
    obj.operator = null;
  }

  if (includePayments) {
    const payments = await Payment.find({ requestId: obj.id }).sort({ createdAt: -1 }).lean();
    obj.payments = payments.map(toPlain);
  } else {
    obj.payments = [];
  }

  obj.recyclingSummary = summarizeRecycling(obj);

  return obj;
}
