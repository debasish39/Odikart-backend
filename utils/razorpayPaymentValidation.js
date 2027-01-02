import razorpay from "./razorpay.js";

/**
 * Fetch a payment directly from Razorpay and validate it against the local
 * OdiKart order. Never trust request-body or webhook amount values alone.
 *
 * This helper only validates the gateway payment. It does not update an Order
 * or change/release/commit warehouse inventory.
 */
export const fetchAndValidateCapturedPayment = async ({
  paymentId,
  razorpayOrderId,
  expectedAmount,
}) => {
  if (!paymentId || !razorpayOrderId) {
    const error = new Error("Razorpay payment ID and order ID are required.");
    error.code = "PAYMENT_IDENTIFIERS_MISSING";
    throw error;
  }

  const amount = Number(expectedAmount);
  if (!Number.isFinite(amount) || amount <= 0) {
    const error = new Error("The local order has an invalid payable amount.");
    error.code = "LOCAL_ORDER_AMOUNT_INVALID";
    throw error;
  }

  const expectedAmountInPaise = Math.round(amount * 100);
  if (!Number.isSafeInteger(expectedAmountInPaise) || expectedAmountInPaise <= 0) {
    const error = new Error("The local order payable amount is outside the supported range.");
    error.code = "LOCAL_ORDER_AMOUNT_INVALID";
    throw error;
  }

  // This is an authenticated server-to-server request using the configured
  // Razorpay SDK credentials, not data supplied by the client.
  const payment = await razorpay.payments.fetch(paymentId);

  if (!payment || payment.id !== paymentId) {
    const error = new Error("Razorpay payment could not be verified.");
    error.code = "GATEWAY_PAYMENT_NOT_FOUND";
    throw error;
  }

  if (payment.order_id !== razorpayOrderId) {
    const error = new Error("Razorpay payment does not belong to this Razorpay order.");
    error.code = "GATEWAY_ORDER_MISMATCH";
    throw error;
  }

  if (String(payment.currency || "").toUpperCase() !== "INR") {
    const error = new Error("Razorpay payment currency does not match INR.");
    error.code = "GATEWAY_CURRENCY_MISMATCH";
    throw error;
  }

  if (Number(payment.amount) !== expectedAmountInPaise) {
    const error = new Error("Razorpay payment amount does not match the local order total.");
    error.code = "GATEWAY_AMOUNT_MISMATCH";
    throw error;
  }

  if (String(payment.status || "").toLowerCase() !== "captured") {
    const error = new Error(`Razorpay payment is not captured (current status: ${payment.status || "unknown"}).`);
    error.code = "GATEWAY_PAYMENT_NOT_CAPTURED";
    error.gatewayStatus = payment.status || "unknown";
    throw error;
  }

  return payment;
};

export default fetchAndValidateCapturedPayment;
