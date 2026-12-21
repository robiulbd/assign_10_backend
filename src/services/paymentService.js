import crypto from "node:crypto";
import Stripe from "stripe";
import { env } from "../config/env.js";
import { CollectionRequest, Payment } from "../models/index.js";
import { ApiError, notify } from "../utils/http.js";

let stripeClient = null;
if (env.stripeEnabled) {
  stripeClient = new Stripe(env.stripeSecretKey);
}

export const activeGateway = () => (env.stripeEnabled ? "stripe" : "demo");

export function getStripe() {
  return stripeClient;
}

async function cancelOtherPendingPayments(requestId, exceptTransactionId) {
  const pending = await Payment.find({
    requestId,
    status: "PENDING",
    ...(exceptTransactionId ? { transactionId: { $ne: exceptTransactionId } } : {}),
  });
  for (const item of pending) {
    item.status = "CANCELLED";
    item.failureReason = "Replaced by a newer checkout attempt.";
    await item.save();
  }
}

/**
 * Creates a gateway checkout session for an AWAITING_PAYMENT request.
 * Stripe is used when configured; otherwise a local demo gateway lets the
 * full payment lifecycle run in development.
 */
export async function createCheckoutSession(request, customer) {
  if (String(request.customerId) !== String(customer.id)) {
    throw new ApiError(403, "You can only pay for your own collection requests.");
  }
  if (request.paymentStatus === "PAID" || request.status === "PAID" || request.status === "COMPLETED") {
    throw new ApiError(409, "This collection request has already been paid.");
  }
  if (request.status !== "AWAITING_PAYMENT") {
    throw new ApiError(400, "This request is not awaiting payment yet.");
  }
  if (request.finalFee === null || request.finalFee === undefined || request.finalFee <= 0) {
    throw new ApiError(400, "The final collection fee has not been finalized yet.");
  }

  await cancelOtherPendingPayments(request._id);

  const requestId = String(request._id);
  const amount = Math.round(Number(request.finalFee) * 100) / 100;
  let transactionId;
  let checkoutUrl;
  let gateway = "demo";
  let metadata = {};

  if (env.stripeEnabled) {
    gateway = "stripe";
    let session;
    try {
      session = await stripeClient.checkout.sessions.create({
        mode: "payment",
        client_reference_id: requestId,
        customer_email: customer.email || undefined,
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: env.currency,
              unit_amount: Math.round(amount * 100),
              product_data: {
                name: `Waste collection ${request.requestNumber}`,
                description: "Final verified collection fee calculated from actual collected weight.",
              },
            },
          },
        ],
        success_url: `${env.frontendUrl}/dashboard/payments?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${env.frontendUrl}/dashboard/requests/${requestId}?payment=cancelled&session_id={CHECKOUT_SESSION_ID}`,
        metadata: { requestId, requestNumber: request.requestNumber, customerId: customer.id },
      });
    } catch (error) {
      console.error("[payments] Stripe checkout creation failed:", error.message);
      throw new ApiError(502, "Could not start the Stripe checkout session. Please try again.");
    }
    transactionId = session.id;
    checkoutUrl = session.url;
    metadata = { stripeSessionStatus: session.status };
  } else {
    transactionId = `demo_${crypto.randomBytes(12).toString("hex")}`;
    checkoutUrl = `${env.frontendUrl}/payment/demo?session_id=${transactionId}`;
  }

  const payment = await Payment.create({
    requestId: request._id,
    requestNumber: request.requestNumber,
    customerId: request.customerId,
    transactionId,
    amount,
    currency: env.currency,
    method: gateway === "stripe" ? "card" : "demo",
    gateway,
    status: "PENDING",
    metadata,
  });

  await CollectionRequest.updateOne(
    { _id: request._id, paymentStatus: { $ne: "PAID" } },
    { $set: { paymentStatus: "PENDING" } }
  );

  return { payment, checkoutUrl, gateway };
}

/**
 * Idempotently finalizes a verified payment. The collection request is
 * atomically transitioned first, which prevents two attempts from both
 * becoming successful. A partial unique index is a second line of defence.
 */
export async function finalizePayment(transactionId, info = {}) {
  const payment = await Payment.findOne({ transactionId });
  if (!payment) throw new ApiError(404, "Payment transaction not found.");

  let request = await CollectionRequest.findById(payment.requestId);
  if (!request) throw new ApiError(404, "Collection request not found.");

  if (payment.status === "PAID") {
    return { payment, request, alreadyProcessed: true, status: "PAID" };
  }

  if (request.paymentStatus === "PAID") {
    if (request.paidPaymentId === transactionId) {
      payment.status = "PAID";
      payment.paidAt = payment.paidAt || new Date();
      await payment.save();
      return { payment, request, alreadyProcessed: true, status: "PAID" };
    }
    payment.status = "FAILED";
    payment.failureReason = "Duplicate payment attempt for an already-paid request.";
    await payment.save();
    return { payment, request, duplicate: true, status: "FAILED" };
  }

  if (request.status !== "AWAITING_PAYMENT") {
    payment.status = "FAILED";
    payment.failureReason = `Request is not awaiting payment (status: ${request.status}).`;
    await payment.save();
    return { payment, request, status: "FAILED" };
  }

  const now = new Date();
  const updated = await CollectionRequest.findOneAndUpdate(
    {
      _id: payment.requestId,
      status: "AWAITING_PAYMENT",
      paymentStatus: { $ne: "PAID" },
    },
    {
      $set: {
        status: "PAID",
        paymentStatus: "PAID",
        paidPaymentId: transactionId,
        paidAt: now,
        finalFeeConfirmedAt: request.finalFeeConfirmedAt || now,
      },
      $push: {
        statusHistory: {
          status: "PAID",
          at: now,
          byName: "Payment Gateway",
          byRole: "system",
          note: `Payment verified for transaction ${transactionId}.`,
        },
      },
    },
    { new: true }
  );

  if (!updated) {
    request = await CollectionRequest.findById(payment.requestId);
    if (request && request.paidPaymentId === transactionId) {
      payment.status = "PAID";
      payment.paidAt = payment.paidAt || now;
      await payment.save();
      return { payment, request, alreadyProcessed: true, status: "PAID" };
    }
    payment.status = "FAILED";
    payment.failureReason = "Another payment was already processed for this request.";
    await payment.save();
    return { payment, request, duplicate: true, status: "FAILED" };
  }

  try {
    const savedPayment = await Payment.findOneAndUpdate(
      { _id: payment._id, status: { $ne: "PAID" } },
      {
        $set: {
          status: "PAID",
          paidAt: now,
          method: info.method || payment.method,
          failureReason: "",
          metadata: { ...(payment.metadata || {}), ...(info.metadata || {}) },
        },
      },
      { new: true }
    );
    payment.set(savedPayment ? savedPayment.toObject() : { status: "PAID", paidAt: now });
  } catch (error) {
    console.error("[payments] Failed to mark payment PAID:", error.message);
    // Roll back the request transition so verification can be retried safely.
    await CollectionRequest.updateOne(
      { _id: updated._id, paidPaymentId: transactionId, status: "PAID" },
      {
        $set: { status: "AWAITING_PAYMENT", paymentStatus: "UNPAID", paidPaymentId: null, paidAt: null },
        $pull: { statusHistory: { status: "PAID", note: `Payment verified for transaction ${transactionId}.` } },
      }
    );
    throw new ApiError(500, "Payment could not be saved. Please retry verification.");
  }

  await notify(request.customerId, {
    title: "Payment completed",
    message: `We received your payment for ${request.requestNumber}. The operator will now record recycling for your waste.`,
    type: "payment",
    link: `/dashboard/requests/${request._id}`,
  });

  const admins = await import("../models/index.js").then((m) => m.User.find({ role: "admin", isActive: { $ne: false } }).select("_id").lean());
  for (const admin of admins) {
    await notify(String(admin._id), {
      title: "Payment received",
      message: `Payment for ${request.requestNumber} was verified successfully.`,
      type: "payment",
      link: `/admin/requests/${request._id}`,
    });
  }

  return { payment, request: updated, alreadyProcessed: false, status: "PAID" };
}

export async function markPaymentCancelledOrFailed(transactionId, reason = "Payment was cancelled.", nextStatus = "CANCELLED") {
  const payment = await Payment.findOne({ transactionId });
  if (!payment) throw new ApiError(404, "Payment transaction not found.");
  if (payment.status === "PAID") return payment;

  payment.status = nextStatus;
  payment.failureReason = reason;
  await payment.save();

  const request = await CollectionRequest.findById(payment.requestId);
  if (request && request.paymentStatus === "PENDING" && request.status === "AWAITING_PAYMENT") {
    const remainingPending = await Payment.countDocuments({
      requestId: request._id,
      status: "PENDING",
      transactionId: { $ne: transactionId },
    });
    if (remainingPending === 0) {
      request.paymentStatus = "UNPAID";
      await request.save();
    }
  }
  return payment;
}

/**
 * Server-side verification for Stripe Checkout. The browser redirect is never
 * trusted: the session is retrieved directly from Stripe and amount, request
 * ownership and paid status are checked before finalizing.
 */
export async function verifyPaymentSession(sessionId) {
  const payment = await Payment.findOne({ transactionId: sessionId });
  if (!payment) throw new ApiError(404, "Payment transaction not found.");

  if (payment.gateway === "demo") {
    const request = await CollectionRequest.findById(payment.requestId);
    return { payment, request, status: payment.status, gateway: "demo" };
  }

  classifyStripeFailure(sessionId);

  let session;
  try {
    session = await stripeClient.checkout.sessions.retrieve(sessionId);
  } catch (error) {
    console.error("[payments] Stripe verification error:", error.message);
    throw new ApiError(502, "Could not verify the payment with Stripe.");
  }

  if (session.metadata?.requestId !== String(payment.requestId)) {
    throw new ApiError(400, "Payment session does not match this collection request.");
  }
  const expectedAmount = Math.round(Number(payment.amount) * 100);
  if (session.amount_total !== expectedAmount || String(session.currency).toLowerCase() !== String(payment.currency).toLowerCase()) {
    throw new ApiError(400, "Payment amount mismatch. Verification aborted.");
  }

  if (session.payment_status === "paid") {
    return finalizePayment(sessionId, {
      method: session.payment_method_types?.[0] || "card",
      metadata: {
        stripePaymentStatus: session.payment_status,
        stripeSessionStatus: session.status,
        stripePaymentIntent: session.payment_intent || null,
      },
    });
  }

  if (session.status === "expired") {
    await markPaymentCancelledOrFailed(sessionId, "Stripe Checkout session expired.", "FAILED");
  }

  const request = await CollectionRequest.findById(payment.requestId);
  return { payment: await Payment.findOne({ transactionId: sessionId }), request, status: session.payment_status, gateway: "stripe" };
}

function classifyStripeFailure(sessionId) {
  if (!stripeClient) throw new ApiError(503, "Stripe is not configured.");
}

export async function handleStripeWebhookEvent(event) {
  const session = event.data?.object;
  if (!session?.id) return { handled: false };

  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    const payment = await Payment.findOne({ transactionId: session.id });
    if (!payment || payment.gateway !== "stripe") return { handled: false };
    if (session.payment_status === "paid") {
      if (session.metadata?.requestId !== String(payment.requestId)) return { handled: false };
      await finalizePayment(session.id, {
        method: session.payment_method_types?.[0] || "card",
        metadata: { stripeEvent: event.type, stripePaymentIntent: session.payment_intent || null },
      });
      return { handled: true };
    }
    return { handled: false };
  }

  if (event.type === "checkout.session.async_payment_failed" || event.type === "checkout.session.expired") {
    await markPaymentCancelledOrFailed(session.id, `Stripe reported ${event.type}.`, "FAILED").catch(() => {});
    return { handled: true };
  }

  return { handled: false };
}
