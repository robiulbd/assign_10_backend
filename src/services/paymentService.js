import crypto from "node:crypto";
import { env } from "../config/env.js";
import { CollectionRequest, Payment } from "../models/index.js";
import { ApiError, notify } from "../utils/http.js";

const SSLCZ_SANDBOX_INIT = "https://sandbox.sslcommerz.com/gwprocess/v4/api.php";
const SSLCZ_LIVE_INIT = "https://securepay.sslcommerz.com/gwprocess/v4/api.php";
const SSLCZ_SANDBOX_VALIDATION = "https://sandbox.sslcommerz.com/validator/api/validationserverAPI.php";
const SSLCZ_LIVE_VALIDATION = "https://securepay.sslcommerz.com/validator/api/validationserverAPI.php";
const SSLCZ_SANDBOX_TRAN_QUERY = "https://sandbox.sslcommerz.com/validator/api/merchantTransIDvalidationAPI.php";
const SSLCZ_LIVE_TRAN_QUERY = "https://securepay.sslcommerz.com/validator/api/merchantTransIDvalidationAPI.php";

export const activeGateway = () => (env.sslcommerzEnabled ? "sslcommerz" : "demo");

function sslczUrls() {
  const live = env.sslcommerzIsLive;
  return {
    init: live ? SSLCZ_LIVE_INIT : SSLCZ_SANDBOX_INIT,
    validation: live ? SSLCZ_LIVE_VALIDATION : SSLCZ_SANDBOX_VALIDATION,
    tranQuery: live ? SSLCZ_LIVE_TRAN_QUERY : SSLCZ_SANDBOX_TRAN_QUERY,
  };
}

function requireSslCommerz() {
  if (!env.sslcommerzEnabled) throw new ApiError(503, "SSLCommerz is not configured.");
  return sslczUrls();
}

function asMoney(value) {
  return Math.round(Number(value) * 100) / 100;
}

function moneyString(value) {
  return asMoney(value).toFixed(2);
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
 * SSLCommerz is used when configured; otherwise a local demo gateway lets the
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
  const amount = asMoney(request.finalFee);
  let transactionId;
  let checkoutUrl;
  let gateway = "demo";
  let metadata = {};

  if (env.sslcommerzEnabled) {
    const { init } = requireSslCommerz();
    gateway = "sslcommerz";
    transactionId = `ECO${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const backendBase = env.betterAuthUrl;
    const payload = {
      store_id: env.sslcommerzStoreId,
      store_passwd: env.sslcommerzStorePassword,
      total_amount: moneyString(amount),
      currency: (env.currency || "BDT").toUpperCase(),
      tran_id: transactionId,
      success_url: `${backendBase}/api/payments/ssl/success`,
      fail_url: `${backendBase}/api/payments/ssl/fail`,
      cancel_url: `${backendBase}/api/payments/ssl/cancel`,
      ipn_url: `${backendBase}/api/payments/ssl/ipn`,
      emi_option: "0",
      cus_name: (customer.name || "EcoLoop Customer").slice(0, 60),
      cus_email: customer.email || "customer@ecoloop.local",
      cus_add1: (request.pickup?.address || "N/A").slice(0, 70),
      cus_city: (request.pickup?.city || "Dhaka").slice(0, 50),
      cus_postcode: "0000",
      cus_country: "Bangladesh",
      cus_phone: (customer.phone || "01700000000").slice(0, 20),
      shipping_method: "NO",
      num_of_item: "1",
      product_name: `Waste collection ${request.requestNumber}`.slice(0, 100),
      product_category: "Waste Collection Service",
      product_profile: "non-physical-goods",
      value_a: requestId,
      value_b: request.requestNumber,
      value_c: String(customer.id),
    };

    let data;
    try {
      const body = new URLSearchParams();
      for (const [key, value] of Object.entries(payload)) body.set(key, String(value));
      const response = await fetch(init, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      });
      const text = await response.text();
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error(`Unexpected gateway response: ${text.slice(0, 180)}`);
      }
      if (!response.ok || !data?.GatewayPageURL) {
        const reason = data?.failedreason || data?.error || data?.status || `HTTP ${response.status}`;
        throw new Error(String(reason));
      }
    } catch (error) {
      console.error("[payments] SSLCommerz session creation failed:", error.message);
      throw new ApiError(502, "Could not start the SSLCommerz payment session. Please try again.");
    }

    checkoutUrl = data.GatewayPageURL;
    metadata = {
      sslSessionKey: data.sessionkey || null,
      sslStatus: data.status || null,
      gatewayUrl: data.GatewayPageURL,
    };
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
    currency: (env.currency || "BDT").toUpperCase(),
    method: gateway === "sslcommerz" ? "sslcommerz" : "demo",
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
    { returnDocument: "after" }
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
      { returnDocument: "after" }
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

  const { User } = await import("../models/index.js");
  const admins = await User.find({ role: "admin", isActive: { $ne: false } }).select("_id").lean();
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

function pickSslRecord(payload) {
  if (!payload) return null;
  if (Array.isArray(payload)) {
    return payload.find((item) => ["VALID", "VALIDATED"].includes(String(item?.status || "").toUpperCase())) || payload[0] || null;
  }
  if (Array.isArray(payload?.element)) return pickSslRecord(payload.element);
  if (payload?.status || payload?.val_id || payload?.tran_id) return payload;
  return null;
}

async function fetchSslCommerzValidation(transactionId) {
  const { tranQuery } = requireSslCommerz();
  const url = `${tranQuery}?tran_id=${encodeURIComponent(transactionId)}&store_id=${encodeURIComponent(env.sslcommerzStoreId)}&store_passwd=${encodeURIComponent(env.sslcommerzStorePassword)}&format=json&v=1`;
  const response = await fetch(url);
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ApiError(502, "Could not verify the payment with SSLCommerz.");
  }
  if (!response.ok) {
    throw new ApiError(502, "Could not verify the payment with SSLCommerz.");
  }
  return pickSslRecord(data);
}

/**
 * Server-side verification for SSLCommerz. The browser redirect is never
 * trusted: the transaction is verified directly with SSLCommerz and amount,
 * request ownership and paid status are checked before finalizing.
 */
export async function verifyPaymentSession(sessionId) {
  const payment = await Payment.findOne({ transactionId: sessionId });
  if (!payment) throw new ApiError(404, "Payment transaction not found.");

  if (payment.gateway === "demo") {
    const request = await CollectionRequest.findById(payment.requestId);
    return { payment, request, status: payment.status, gateway: "demo" };
  }

  requireSslCommerz();

  let record;
  try {
    record = await fetchSslCommerzValidation(sessionId);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    console.error("[payments] SSLCommerz verification error:", error.message);
    throw new ApiError(502, "Could not verify the payment with SSLCommerz.");
  }

  if (!record) {
    const request = await CollectionRequest.findById(payment.requestId);
    return { payment, request, status: payment.status, gateway: "sslcommerz" };
  }

  const recordTranId = String(record.tran_id || record.tranID || "");
  if (recordTranId && recordTranId !== String(payment.transactionId)) {
    throw new ApiError(400, "Payment transaction does not match this collection request.");
  }

  const status = String(record.status || "").toUpperCase();
  if (["FAILED", "CANCELLED"].includes(status)) {
    await markPaymentCancelledOrFailed(sessionId, `SSLCommerz reported ${status.toLowerCase()}.`, status === "CANCELLED" ? "CANCELLED" : "FAILED");
    const request = await CollectionRequest.findById(payment.requestId);
    return { payment: await Payment.findOne({ transactionId: sessionId }), request, status, gateway: "sslcommerz" };
  }

  if (["VALID", "VALIDATED"].includes(status)) {
    const expectedAmount = asMoney(payment.amount);
    const expectedCurrency = String(payment.currency || env.currency || "BDT").toUpperCase();
    const recordCurrencyType = String(record.currency_type || "").toUpperCase();
    const recordCurrency = String(record.currency || "").toUpperCase();
    // For non-BDT payments (e.g. USD in sandbox/live), SSLCommerz converts `amount` to BDT
    // and keeps the original currency/amount in `currency_type` and `currency_amount`.
    const matchedCurrency = recordCurrencyType || recordCurrency || expectedCurrency;
    const paidAmount =
      recordCurrencyType && recordCurrencyType !== "BDT" && record.currency_amount !== undefined && record.currency_amount !== ""
        ? asMoney(record.currency_amount)
        : recordCurrency === expectedCurrency && record.amount !== undefined && record.amount !== ""
          ? asMoney(record.amount)
          : record.currency_amount !== undefined && record.currency_amount !== ""
            ? asMoney(record.currency_amount)
            : asMoney(record.amount ?? payment.amount);

    if (Math.abs(paidAmount - expectedAmount) > 0.01 || (matchedCurrency && matchedCurrency !== expectedCurrency)) {
      throw new ApiError(400, "Payment amount or currency mismatch. Verification aborted.");
    }

    return finalizePayment(sessionId, {
      method: record.card_type ? String(record.card_type).toLowerCase() : "sslcommerz",
      metadata: {
        sslcommerzStatus: status,
        sslcommerzValId: record.val_id || null,
        sslcommerzBankTranId: record.bank_tran_id || null,
        sslcommerzCardType: record.card_type || null,
        sslcommerzTranDate: record.tran_date || null,
        sslcommerzRiskLevel: record.risk_level || null,
        sslcommerzCurrencyType: recordCurrencyType || null,
        sslcommerzCurrencyAmount: record.currency_amount ?? null,
        sslcommerzCurrencyRate: record.currency_rate ?? null,
        sslcommerzSettledAmount: record.amount ?? null,
        sslcommerzSettledCurrency: recordCurrency || null,
      },
    });
  }

  const request = await CollectionRequest.findById(payment.requestId);
  return { payment: await Payment.findOne({ transactionId: sessionId }), request, status, gateway: "sslcommerz" };
}

export async function handleSslCommerzCallback(payload = {}, source = "callback") {
  const tranId = String(payload.tran_id || payload.tranID || "");
  if (!tranId) return { handled: false, reason: "missing_tran_id" };

  const payment = await Payment.findOne({ transactionId: tranId });
  if (!payment || payment.gateway !== "sslcommerz") return { handled: false, reason: "not_found" };

  const status = String(payload.status || "").toUpperCase();
  const meta = {
    sslcommerzCallbackStatus: status || null,
    sslcommerzValId: payload.val_id || null,
    sslcommerzBankTranId: payload.bank_tran_id || null,
    sslcommerzCallbackSource: source,
  };

  if (["VALID", "VALIDATED"].includes(status)) {
    const result = await verifyPaymentSession(tranId);
    return { handled: true, status: result.status, tranId, result };
  }

  if (["FAILED"].includes(status)) {
    await markPaymentCancelledOrFailed(tranId, `SSLCommerz reported failed payment (${source}).`, "FAILED");
    await Payment.updateOne({ transactionId: tranId, status: { $ne: "PAID" } }, { $set: { metadata: { ...(payment.metadata || {}), ...meta } } });
    return { handled: true, status: "FAILED", tranId };
  }

  if (["CANCELLED"].includes(status)) {
    await markPaymentCancelledOrFailed(tranId, `SSLCommerz payment cancelled (${source}).`, "CANCELLED");
    await Payment.updateOne({ transactionId: tranId, status: { $ne: "PAID" } }, { $set: { metadata: { ...(payment.metadata || {}), ...meta } } });
    return { handled: true, status: "CANCELLED", tranId };
  }

  // For pending/unattempted callbacks, just keep a record and let verify decide.
  await Payment.updateOne({ transactionId: tranId }, { $set: { metadata: { ...(payment.metadata || {}), ...meta } } });
  return { handled: true, status: status || "PENDING", tranId };
}
