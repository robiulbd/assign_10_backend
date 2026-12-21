import { Payment, User } from "../models/index.js";
import { toPlain, toPublicUser } from "../utils/http.js";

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

  const recycling = obj.recycling || [];
  obj.recyclingSummary = {
    totalActualWeight: recycling.reduce((sum, item) => sum + (item.actualWeight || 0), 0),
    recyclableWeight: recycling.reduce((sum, item) => sum + (item.recyclableWeight || 0), 0),
    nonRecyclableWeight: recycling.reduce((sum, item) => sum + (item.nonRecyclableWeight || 0), 0),
    processedCategories: recycling.filter((item) => item.processingStatus === "PROCESSED").length,
    totalCategories: (obj.categories || []).length,
    processingStatus:
      recycling.length > 0 && recycling.length === (obj.categories || []).length && recycling.every((i) => i.processingStatus === "PROCESSED")
        ? "PROCESSED"
        : "PENDING",
  };

  return obj;
}
