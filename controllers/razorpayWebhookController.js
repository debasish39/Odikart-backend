import crypto from "crypto";
import mongoose from "mongoose";

import Order from "../models/Order.js";
import Coupon from "../models/Coupon.js";
import { fetchAndValidateCapturedPayment } from "../utils/razorpayPaymentValidation.js";

/* =========================================================
   VERIFY RAZORPAY WEBHOOK SIGNATURE
========================================================= */

const verifyWebhookSignature = (
  rawBody,
  receivedSignature
) => {

  const secret =
    process.env.RAZORPAY_WEBHOOK_SECRET;


  if (!secret) {

    throw new Error(
      "RAZORPAY_WEBHOOK_SECRET is not configured"
    );

  }


  if (!receivedSignature) {
    return false;
  }


  const expectedSignature =
    crypto
      .createHmac(
        "sha256",
        secret
      )
      .update(rawBody)
      .digest("hex");


  if (
    expectedSignature.length !==
    receivedSignature.length
  ) {
    return false;
  }


  return crypto.timingSafeEqual(
    Buffer.from(
      expectedSignature
    ),
    Buffer.from(
      receivedSignature
    )
  );

};


/* =========================================================
   HANDLE RAZORPAY WEBHOOK
========================================================= */

export const razorpayWebhook = async (req, res) => {
  try {
    console.log("\n======================================");
    console.log("RAZORPAY WEBHOOK RECEIVED");
    console.log("======================================");

    const rawBody = req.body;
    if (!Buffer.isBuffer(rawBody)) {
      return res.status(400).json({ success: false, message: "Invalid webhook body" });
    }

    const signature = req.headers["x-razorpay-signature"];
    const isValid = verifyWebhookSignature(rawBody, signature);
    if (!isValid) {
      console.error("Invalid Razorpay webhook signature");
      return res.status(400).json({ success: false, message: "Invalid webhook signature" });
    }

    const payload = JSON.parse(rawBody.toString("utf8"));
    const event = payload?.event;
    const eventId = req.headers["x-razorpay-event-id"];
    console.log("Event:", event, "Event ID:", eventId);

    if (!event) {
      return res.status(400).json({ success: false, message: "Webhook event is missing" });
    }

    // Both capture-related events must pass the same authoritative Razorpay
    // payment validation and the same warehouse reservation state checks.
    if (event === "payment.captured" || event === "order.paid") {
      const payment = payload?.payload?.payment?.entity;
      const orderEntity = payload?.payload?.order?.entity;
      const razorpayOrderId = payment?.order_id || orderEntity?.id;
      let paymentId = payment?.id;

      if (!razorpayOrderId) {
        return res.status(400).json({ success: false, message: "Razorpay order ID missing" });
      }

      if (!paymentId) {
        console.error("Captured webhook has no payment ID; manual reconciliation required", { razorpayOrderId, eventId });
        return res.status(500).json({ success: false, message: "Payment ID missing; retry or reconcile webhook" });
      }

      const localOrder = await Order.findOne({ "payment.gateway.orderId": razorpayOrderId });
      if (!localOrder) {
        console.error("No local order for captured Razorpay payment; reconciliation required", { razorpayOrderId, paymentId, eventId });
        return res.status(200).json({ success: true, message: "Webhook received; local order not found" });
      }

      // Never trust amount/status in the webhook body alone. Fetch the payment
      // directly from Razorpay and compare it with this local order.
      await fetchAndValidateCapturedPayment({
        paymentId,
        razorpayOrderId,
        expectedAmount: localOrder.pricing?.total,
      });

      const session = await mongoose.startSession();
      let outcome = "not_processed";
      try {
        await session.withTransaction(async () => {
          const order = await Order.findById(localOrder._id).session(session);
          if (!order) {
            outcome = "local_order_missing";
            return;
          }

          if (order.payment?.status === "Paid") {
            // Idempotent replay: do not rewrite a settled payment.
            outcome = "already_paid";
            return;
          }

          const reservationStatus = order.stock?.reservationStatus || "not_reserved";
          if (order.status === "Cancelled" || reservationStatus === "released") {
            // Payment may have captured after the reservation was released.
            // Do not resurrect the order or confirm it without stock.
            outcome = "captured_after_reservation_release";
            return;
          }

          if (order.status === "Pending Payment" && reservationStatus !== "reserved") {
            outcome = "reservation_not_active";
            return;
          }

          order.payment = order.payment || {};
          order.payment.gateway = order.payment.gateway || {};
          order.payment.gateway.orderId = razorpayOrderId;
          order.payment.gateway.paymentId = paymentId;
          order.payment.status = "Paid";
          order.payment.paymentDate = new Date();
          order.payment.paymentFailureReason = "";
          order.payment.transactionId = paymentId;

          if (order.status === "Pending Payment") {
            order.status = "Confirmed";
            order.statusHistory = order.statusHistory || [];
            order.statusHistory.push({
              status: "Confirmed",
              date: new Date(),
              remark: "Payment verified by Razorpay webhook",
            });
          }

          // Claim one-time coupon usage atomically with payment settlement.
          // If another pending order already consumed this user's coupon,
          // leave this captured payment for reconciliation/refund handling.
          const couponCode = String(order.couponCode || "").trim().toUpperCase();
          if (couponCode) {
            const couponClaim = await Coupon.updateOne(
              {
                code: couponCode,
                usedBy: { $ne: order.userId },
              },
              {
                $addToSet: { usedBy: order.userId },
              },
              { session }
            );

            if (couponClaim.modifiedCount !== 1) {
              outcome = "coupon_reconciliation_required";
              return;
            }
          }

          await order.save({ session });
          outcome = "marked_paid";
        });
      } finally {
        await session.endSession();
      }

      if (outcome === "captured_after_reservation_release" || outcome === "reservation_not_active" || outcome === "coupon_reconciliation_required") {
        console.error("CRITICAL: Razorpay captured payment cannot be auto-confirmed because inventory reservation or coupon usage needs reconciliation/refund.", {
          localOrderId: String(localOrder._id), razorpayOrderId, paymentId, outcome, eventId,
        });
        // Acknowledge the event to avoid endless retries. The payment must be
        // handled by the reconciliation/refund process; stock is not recreated.
        return res.status(200).json({ success: true, reconciliationRequired: true, message: "Captured payment requires inventory reconciliation" });
      }

      console.log("Captured payment webhook outcome:", outcome, { localOrderId: String(localOrder._id), eventId });
      return res.status(200).json({ success: true, message: "Captured payment webhook processed", outcome });
    }

    if (event === "payment.authorized") {
      const payment = payload?.payload?.payment?.entity;
      console.log("Razorpay payment authorized; awaiting capture", {
        paymentId: payment?.id,
        razorpayOrderId: payment?.order_id,
        eventId,
      });
      return res.status(200).json({ success: true, message: "payment.authorized received" });
    }

    if (event === "payment.failed") {
      const payment = payload?.payload?.payment?.entity;
      const razorpayOrderId = payment?.order_id;
      const paymentId = payment?.id;
      const description = payment?.error_description || payment?.error_reason || "Payment failed";

      if (razorpayOrderId) {
        const session = await mongoose.startSession();
        try {
          await session.withTransaction(async () => {
            const order = await Order.findOne({ "payment.gateway.orderId": razorpayOrderId }).session(session);
            if (!order) return;

            // Delayed failure notifications must never downgrade a successful
            // payment or overwrite a refunded payment. Do not release stock here:
            // a customer may still retry within the reservation window.
            if (["Paid", "Refunded"].includes(order.payment?.status)) {
              console.log("Ignoring late payment.failed event for settled order", String(order._id));
              return;
            }

            order.payment = order.payment || {};
            order.payment.gateway = order.payment.gateway || {};
            order.payment.gateway.orderId = razorpayOrderId;
            if (paymentId) order.payment.gateway.paymentId = paymentId;
            order.payment.status = "Failed";
            order.payment.paymentFailureReason = description;
            await order.save({ session });
          });
        } finally {
          await session.endSession();
        }
      }

      console.log("payment.failed processed; warehouse reservation retained for retry/expiry", { razorpayOrderId, paymentId, eventId });
      return res.status(200).json({ success: true, message: "payment.failed processed" });
    }

    console.log("Webhook event received but not handled:", event);
    return res.status(200).json({ success: true, message: "Webhook received", event });
  } catch (error) {
    console.error("======================================");
    console.error("RAZORPAY WEBHOOK ERROR", error);
    console.error("======================================");
    return res.status(500).json({ success: false, message: "Webhook processing failed" });
  }
};
