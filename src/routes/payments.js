import { Router } from "express";
import { requireAuth, requireCustomer } from "../middleware/auth.js";
import { CollectionRequest, Payment } from "../models/index.js";
import {
  createCheckoutSession,
  finalizePayment,
  getStripe,
  markPaymentCancelledOrFailed,
  verifyPaymentSession,
} from "../services/paymentService.js";
import { ApiError, asyncHandler, isValidObjectId, toPlain } from "../utils/http.js";

const router = Router();

async function findOwnedPayment(req) {
  const payment = await Payment.findOne({ transactionId: req.params.sessionId }).lean();
  if (!payment) throw new ApiError(404, "Payment transaction not found.");
  if (req.user.role !== "admin" && String(payment.customerId) !== String(req.user.id)) {
    throw new ApiError(403, "You do not have access to this payment transaction.");
  }
  return payment;
}

router.post(
  "/checkout/:requestId",
  requireCustomer,
  asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.requestId)) throw new ApiError(404, "Collection request not found.");
    const request = await CollectionRequest.findOne({ _id: req.params.requestId, customerId: req.user.id });
    if (!request) throw new ApiError(404, "Collection request not found.");
    const { payment, checkoutUrl, gateway } = await createCheckoutSession(request, req.user);
    res.status(201).json({
      message: gateway === "stripe" ? "Stripe Checkout session created." : "Demo payment session created.",
      payment: toPlain(payment),
      checkoutUrl,
      gateway,
    });
  })
);

// Server-side verification endpoint called on the payment success redirect.
router.get(
  "/verify/:sessionId",
  requireAuth,
  asyncHandler(async (req, res) => {
    await findOwnedPayment(req);
    const result = await verifyPaymentSession(req.params.sessionId);
    res.json({
      status: result.status,
      alreadyProcessed: Boolean(result.alreadyProcessed),
      duplicate: Boolean(result.duplicate),
      gateway: result.gateway || result.payment?.gateway,
      payment: toPlain(result.payment),
      requestId: result.request ? String(result.request._id) : null,
      requestNumber: result.request?.requestNumber || result.payment?.requestNumber || "",
      requestStatus: result.request?.status || "",
      paymentStatus: result.request?.paymentStatus || "",
    });
  })
);

// Called when Stripe redirects the customer back after cancelling checkout.
router.post(
  "/cancel/:sessionId",
  requireAuth,
  asyncHandler(async (req, res) => {
    const owned = await findOwnedPayment(req);
    if (owned.status === "PAID") throw new ApiError(409, "This payment has already been completed.");

    if (owned.gateway === "stripe") {
      // Re-check with Stripe first so a successful payment is never cancelled by a stale redirect.
      const verified = await verifyPaymentSession(req.params.sessionId);
      if (verified.status === "PAID") {
        return res.json({
          status: "PAID",
          message: "Payment was already verified successfully.",
          payment: toPlain(verified.payment),
        });
      }
      const stripe = getStripe();
      if (stripe && verified.payment?.status === "PENDING") {
        await stripe.checkout.sessions.expire(req.params.sessionId).catch(() => {});
      }
    }

    const payment = await markPaymentCancelledOrFailed(req.params.sessionId, "Checkout cancelled by customer.", "CANCELLED");
    res.json({ status: payment.status, message: "Payment attempt cancelled. You can retry payment at any time." });
  })
);

// Local demo gateway only: simulates a successful verified payment when Stripe keys are absent.
router.post(
  "/demo/complete/:sessionId",
  requireCustomer,
  asyncHandler(async (req, res) => {
    const owned = await findOwnedPayment(req);
    if (owned.gateway !== "demo") {
      throw new ApiError(400, "This endpoint is only available for the local demo payment gateway.");
    }
    if (owned.status === "PAID") {
      const request = await CollectionRequest.findById(owned.requestId);
      return res.json({
        status: "PAID",
        alreadyProcessed: true,
        payment: toPlain(owned),
        requestId: request ? String(request._id) : null,
        requestNumber: owned.requestNumber,
      });
    }
    if (owned.status !== "PENDING") {
      throw new ApiError(409, "This demo payment session is no longer active. Please start a new payment from your request.");
    }
    const result = await finalizePayment(req.params.sessionId, { method: "demo" });
    res.json({
      status: result.status,
      alreadyProcessed: Boolean(result.alreadyProcessed),
      duplicate: Boolean(result.duplicate),
      payment: toPlain(result.payment),
      requestId: result.request ? String(result.request._id) : null,
      requestNumber: result.request?.requestNumber || owned.requestNumber,
      requestStatus: result.request?.status || "",
      paymentStatus: result.request?.paymentStatus || "",
    });
  })
);

export default router;
