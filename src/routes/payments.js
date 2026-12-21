import { Router } from "express";
import { requireAuth, requireCustomer } from "../middleware/auth.js";
import { CollectionRequest, Payment } from "../models/index.js";
import {
  createCheckoutSession,
  finalizePayment,
  handleSslCommerzCallback,
  markPaymentCancelledOrFailed,
  verifyPaymentSession,
} from "../services/paymentService.js";
import { env } from "../config/env.js";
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

function frontendRedirect(pathname, params = {}) {
  const url = new URL(pathname, env.frontendUrl);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  }
  return url.toString();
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
      message: gateway === "sslcommerz" ? "SSLCommerz payment session created." : "Demo payment session created.",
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

// Called when the customer returns from the gateway after cancelling checkout.
router.post(
  "/cancel/:sessionId",
  requireAuth,
  asyncHandler(async (req, res) => {
    const owned = await findOwnedPayment(req);
    if (owned.status === "PAID") throw new ApiError(409, "This payment has already been completed.");

    if (owned.gateway === "sslcommerz") {
      // Re-check with SSLCommerz first so a successful payment is never cancelled by a stale redirect.
      const verified = await verifyPaymentSession(req.params.sessionId);
      if (verified.status === "PAID") {
        return res.json({
          status: "PAID",
          message: "Payment was already verified successfully.",
          payment: toPlain(verified.payment),
        });
      }
    }

    const payment = await markPaymentCancelledOrFailed(req.params.sessionId, "Checkout cancelled by customer.", "CANCELLED");
    res.json({ status: payment.status, message: "Payment attempt cancelled. You can retry payment at any time." });
  })
);

// Local demo gateway only: simulates a successful verified payment when SSLCommerz keys are absent.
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

async function handleGatewayRedirect(req, res, kind) {
  const payload = { ...(req.query || {}), ...(req.body || {}) };
  const tranId = String(payload.tran_id || payload.tranID || "");
  let requestId = String(payload.value_a || "");

  try {
    if (tranId) {
      const result = await handleSslCommerzCallback(payload, kind);
      if (!requestId) {
        const payment = await Payment.findOne({ transactionId: tranId }).select("requestId").lean();
        if (payment?.requestId) requestId = String(payment.requestId);
      }
      // If gateway says success but verify found it not valid, we still send to payments page where verification will show status.
      void result;
    }
  } catch (error) {
    console.error(`[payments] SSLCommerz ${kind} callback error:`, error.message);
  }

  if (kind === "success") {
    return res.redirect(frontendRedirect("/dashboard/payments", { session_id: tranId }));
  }
  if (kind === "fail") {
    if (tranId) await markPaymentCancelledOrFailed(tranId, "SSLCommerz reported the payment failed.", "FAILED").catch(() => {});
    return res.redirect(frontendRedirect(requestId ? `/dashboard/requests/${requestId}` : "/dashboard/payments", { payment: "failed", session_id: tranId }));
  }
  // cancel
  if (tranId) {
    try {
      const verified = await verifyPaymentSession(tranId);
      if (verified.status !== "PAID") {
        await markPaymentCancelledOrFailed(tranId, "Checkout cancelled by customer.", "CANCELLED");
      }
    } catch {
      await markPaymentCancelledOrFailed(tranId, "Checkout cancelled by customer.", "CANCELLED").catch(() => {});
    }
  }
  return res.redirect(frontendRedirect(requestId ? `/dashboard/requests/${requestId}` : "/dashboard/payments", { payment: "cancelled", session_id: tranId }));
}

// SSLCommerz browser callbacks (no auth - SSLCommerz posts here). Verification is server-side.
router.post("/ssl/success", asyncHandler((req, res) => handleGatewayRedirect(req, res, "success")));
router.post("/ssl/fail", asyncHandler((req, res) => handleGatewayRedirect(req, res, "fail")));
router.post("/ssl/cancel", asyncHandler((req, res) => handleGatewayRedirect(req, res, "cancel")));
router.get("/ssl/success", asyncHandler((req, res) => handleGatewayRedirect(req, res, "success")));
router.get("/ssl/fail", asyncHandler((req, res) => handleGatewayRedirect(req, res, "fail")));
router.get("/ssl/cancel", asyncHandler((req, res) => handleGatewayRedirect(req, res, "cancel")));

// SSLCommerz IPN (server-to-server). Respond 200 quickly after verification attempt.
router.post(
  "/ssl/ipn",
  asyncHandler(async (req, res) => {
    const payload = { ...(req.query || {}), ...(req.body || {}) };
    const tranId = String(payload.tran_id || payload.tranID || "");
    if (!tranId) return res.status(400).json({ error: "Missing tran_id." });
    const result = await handleSslCommerzCallback(payload, "ipn").catch((error) => {
      console.error("[payments] SSLCommerz IPN error:", error.message);
      return { handled: false, error: error.message };
    });
    return res.json({ received: true, ...result });
  })
);

export default router;
