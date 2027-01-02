
import razorpay from "../utils/razorpay.js";
import Order from "../models/Order.js";
import Coupon from "../models/Coupon.js";
import crypto from "crypto";
import mongoose from "mongoose";
import { fetchAndValidateCapturedPayment } from "../utils/razorpayPaymentValidation.js";


/* =========================================================
   HELPERS
========================================================= */


/*
|--------------------------------------------------------------------------
| Safe HMAC comparison
|--------------------------------------------------------------------------
*/

const safeCompare = (
  expected,
  received
) => {

  if (
    !expected ||
    !received
  ) {
    return false;
  }


  if (
    expected.length !==
    received.length
  ) {
    return false;
  }


  return crypto.timingSafeEqual(
    Buffer.from(expected),
    Buffer.from(received)
  );

};


/*
|--------------------------------------------------------------------------
| Verify Razorpay Checkout signature
|--------------------------------------------------------------------------
*/

const verifyPaymentSignature = (
  razorpayOrderId,
  razorpayPaymentId,
  razorpaySignature
) => {

  if (
    !process.env.RAZORPAY_SECRET
  ) {

    throw new Error(
      "RAZORPAY_SECRET is not configured"
    );

  }


  const generatedSignature =
    crypto
      .createHmac(
        "sha256",
        process.env.RAZORPAY_SECRET
      )
      .update(
        `${razorpayOrderId}|${razorpayPaymentId}`
      )
      .digest("hex");


  return safeCompare(
    generatedSignature,
    razorpaySignature
  );

};


/*
|--------------------------------------------------------------------------
| Verify Razorpay webhook signature
|--------------------------------------------------------------------------
*/

const verifyWebhookSignature = (
  rawBody,
  razorpaySignature
) => {

  if (
    !process.env.RAZORPAY_WEBHOOK_SECRET
  ) {

    throw new Error(
      "RAZORPAY_WEBHOOK_SECRET is not configured"
    );

  }


  if (
    !rawBody ||
    !razorpaySignature
  ) {

    return false;

  }


  const generatedSignature =
    crypto
      .createHmac(
        "sha256",
        process.env.RAZORPAY_WEBHOOK_SECRET
      )
      .update(rawBody)
      .digest("hex");


  return safeCompare(
    generatedSignature,
    razorpaySignature
  );

};


/*
|--------------------------------------------------------------------------
| Update local order as Paid
|--------------------------------------------------------------------------
*/

const markOrderPaid = async ({
  razorpayOrderId,
  razorpayPaymentId,
  razorpaySignature = "",
  eventSource = "",
}) => {

  if (!razorpayOrderId) {

    console.warn(
      "⚠️ Cannot mark paid: Razorpay order ID missing"
    );

    return null;

  }


  const order =
    await Order.findOne({
      "payment.gateway.orderId":
        razorpayOrderId,
    });


  if (!order) {

    console.warn(
      "⚠️ Local order not found:",
      razorpayOrderId
    );

    return null;

  }


  order.payment =
    order.payment || {};


  order.payment.gateway =
    order.payment.gateway || {};


  order.payment.gateway.orderId =
    razorpayOrderId;


  if (
    razorpayPaymentId
  ) {

    order.payment.gateway.paymentId =
      razorpayPaymentId;

    order.payment.transactionId =
      razorpayPaymentId;

  }


  if (
    razorpaySignature
  ) {

    order.payment.gateway.signature =
      razorpaySignature;

  }


  order.payment.status = "Paid";

  // Clear stale failure text left by an earlier checkout attempt.
  order.payment.paymentFailureReason = "";

  order.payment.paymentDate =
    order.payment.paymentDate || new Date();

  // Payment success and order fulfillment status are separate fields.
  // Move only orders that are still waiting for payment to Confirmed.
  // Never overwrite Cancelled, Processing, Shipped, or Delivered orders.
  if (order.status === "Pending Payment") {
    order.status = "Confirmed";

    if (!Array.isArray(order.statusHistory)) {
      order.statusHistory = [];
    }

    order.statusHistory.push({
      status: "Confirmed",
      date: new Date(),
      remark: `Razorpay payment captured successfully (${eventSource || "payment verification"}).`,
    });
  }

  await order.save();


  console.log(
    "======================================"
  );

  console.log(
    "✅ LOCAL ORDER MARKED PAID"
  );

  console.log(
    "Order Mongo ID:",
    order._id
  );

  console.log(
    "Razorpay Order ID:",
    razorpayOrderId
  );

  console.log(
    "Razorpay Payment ID:",
    razorpayPaymentId
  );

  console.log(
    "Source:",
    eventSource
  );

  console.log(
    "======================================"
  );


  return order;

};


/*
|--------------------------------------------------------------------------
| Update local order as Failed
|--------------------------------------------------------------------------
*/

const markOrderFailed = async ({
  razorpayOrderId,
  razorpayPaymentId,
  reason = "",
}) => {

  if (!razorpayOrderId) {

    return null;

  }


  const order =
    await Order.findOne({
      "payment.gateway.orderId":
        razorpayOrderId,
    });


  if (!order) {

    console.warn(
      "⚠️ Local order not found for failed payment:",
      razorpayOrderId
    );

    return null;

  }


  order.payment =
    order.payment || {};


  order.payment.gateway =
    order.payment.gateway || {};


  order.payment.gateway.orderId =
    razorpayOrderId;


  if (
    razorpayPaymentId
  ) {

    order.payment.gateway.paymentId =
      razorpayPaymentId;

  }


  // A late payment.failed webhook must not overwrite a successful payment.
  if (order.payment.status === "Paid" || order.payment.status === "Refunded") {
    console.warn(
      "Ignoring payment.failed event because payment is already",
      order.payment.status,
      "for order:",
      order._id,
    );
    return order;
  }

  order.payment.status = "Failed";
  order.payment.paymentFailureReason = reason || "Payment failed";

  await order.save();


  console.log(
    "❌ LOCAL ORDER MARKED FAILED:",
    order._id
  );


  return order;

};


/* =========================================================
   CREATE RAZORPAY ORDER
========================================================= */

export const createOrder =
  async (
    req,
    res
  ) => {

    try {

      console.log(
        "======================================"
      );

      console.log(
        "💳 CREATE RAZORPAY ORDER"
      );

      console.log(
        "User:",
        req.user?._id
      );

      console.log(
        "Email:",
        req.user?.email
      );

      console.log(
        "======================================"
      );


      /* ===================================================
         AUTH USER
      =================================================== */

      const user =
        req.user;


      if (!user) {

        return res.status(401).json({

          success: false,

          message:
            "Authentication required",

        });

      }


      /* ===================================================
         AMOUNT
      =================================================== */

      const amount =
        Number(
          req.body?.amount
        );


      if (
        !Number.isFinite(amount) ||
        amount <= 0
      ) {

        return res.status(400).json({

          success: false,

          message:
            "Invalid amount value",

        });

      }


      /*
       * Razorpay uses paise.
       */

      const amountInPaise =
        Math.round(
          amount * 100
        );


      if (
        !Number.isSafeInteger(
          amountInPaise
        ) ||
        amountInPaise <= 0
      ) {

        return res.status(400).json({

          success: false,

          message:
            "Invalid payment amount",

        });

      }


      /* ===================================================
         RECEIPT
      =================================================== */

      const receipt =
        `odikart_${Date.now()}`;


      /* ===================================================
         CREATE RAZORPAY ORDER
      =================================================== */

      const order =
        await razorpay.orders.create({

          amount:
            amountInPaise,

          currency:
            "INR",

          receipt,

          notes: {

            userId:
              String(
                user._id
              ),

            email:
              user.email ||
              "",

            role:
              user.role ||
              "user",

          },

        });


      /* ===================================================
         LOG
      =================================================== */

      console.log(
        "======================================"
      );

      console.log(
        "✅ RAZORPAY ORDER CREATED"
      );

      console.log(
        "Razorpay Order ID:",
        order.id
      );

      console.log(
        "Amount:",
        order.amount
      );

      console.log(
        "Currency:",
        order.currency
      );

      console.log(
        "Receipt:",
        order.receipt
      );

      console.log(
        "======================================"
      );


      /* ===================================================
         RESPONSE
      =================================================== */

      return res.status(200).json({

        success: true,

        order,

      });


    } catch (error) {

      console.error(
        "======================================"
      );

      console.error(
        "❌ CREATE RAZORPAY ORDER ERROR"
      );

      console.error(
        error
      );

      console.error(
        "======================================"
      );


      return res.status(500).json({

        success: false,

        message:
          "Unable to create Razorpay order",

        error:
          error.message,

      });

    }

  };


/* =========================================================
   VERIFY PAYMENT
========================================================= */

export const verifyPayment = async (req, res) => {
  try {
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
    } = req.body || {};

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({
        success: false,
        message: "Missing payment fields",
      });
    }

    const isAuthentic = verifyPaymentSignature(
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
    );

    if (!isAuthentic) {
      return res.status(400).json({
        success: false,
        message: "Invalid payment signature",
      });
    }

    const order = await Order.findOne({
      "payment.gateway.orderId": razorpay_order_id,
    });

    if (!order) {
      return res.status(404).json({
        success: false,
        verified: false,
        orderFound: false,
        message: "Local order was not found. Payment requires reconciliation.",
      });
    }

    if (order.userId?.toString() !== req.user?._id?.toString()) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to verify this order.",
      });
    }

    // Verify the actual payment directly with Razorpay. Checkout signature
    // validation alone does not establish amount, currency, or captured state.
    const gatewayPayment = await fetchAndValidateCapturedPayment({
      paymentId: razorpay_payment_id,
      razorpayOrderId: razorpay_order_id,
      expectedAmount: order.pricing?.total,
    });

    // Re-read and settle inside a MongoDB transaction. This prevents the
    // checkout verification path from racing a local reservation release.
    const session = await mongoose.startSession();
    let outcome = "not_processed";
    let settledOrder = null;
    try {
      await session.withTransaction(async () => {
        const currentOrder = await Order.findById(order._id).session(session);
        if (!currentOrder) {
          outcome = "local_order_missing";
          return;
        }

        if (currentOrder.payment?.status === "Paid") {
          outcome = "already_paid";
          settledOrder = currentOrder;
          return;
        }

        const currentReservationStatus = currentOrder.stock?.reservationStatus || "not_reserved";
        if (
          currentOrder.status === "Cancelled" ||
          currentReservationStatus === "released" ||
          (currentOrder.status === "Pending Payment" && currentReservationStatus !== "reserved")
        ) {
          outcome = "reconciliation_required";
          return;
        }

        currentOrder.payment.gateway = currentOrder.payment.gateway || {};
        currentOrder.payment.gateway.orderId = razorpay_order_id;
        currentOrder.payment.gateway.paymentId = gatewayPayment.id;
        currentOrder.payment.gateway.signature = razorpay_signature;
        currentOrder.payment.status = "Paid";
        currentOrder.payment.paymentFailureReason = "";
        currentOrder.payment.transactionId = gatewayPayment.id;
        currentOrder.payment.paymentDate = gatewayPayment.created_at
          ? new Date(Number(gatewayPayment.created_at) * 1000)
          : new Date();

        if (currentOrder.status === "Pending Payment") {
          currentOrder.status = "Confirmed";
          if (!Array.isArray(currentOrder.statusHistory)) currentOrder.statusHistory = [];
          currentOrder.statusHistory.push({
            status: "Confirmed",
            date: new Date(),
            remark: "Razorpay payment captured and amount verified successfully.",
          });
        }

        // Claim one-time coupon usage in the same transaction as payment
        // settlement. $addToSet is idempotent, while the $ne condition prevents
        // two pending orders from consuming the same user-level coupon.
        const couponCode = String(currentOrder.couponCode || "").trim().toUpperCase();
        if (couponCode) {
          const couponClaim = await Coupon.updateOne(
            {
              code: couponCode,
              usedBy: { $ne: currentOrder.userId },
            },
            {
              $addToSet: { usedBy: currentOrder.userId },
            },
            { session }
          );

          if (couponClaim.modifiedCount !== 1) {
            outcome = "coupon_reconciliation_required";
            return;
          }
        }

        await currentOrder.save({ session });
        settledOrder = currentOrder;
        outcome = "marked_paid";
      });
    } finally {
      await session.endSession();
    }

    if (outcome === "reconciliation_required" || outcome === "local_order_missing" || outcome === "coupon_reconciliation_required") {
      console.error("[payment-reconciliation] Captured payment requires manual reconciliation", {
        orderId: String(order._id), razorpay_order_id, razorpay_payment_id, outcome,
      });
      return res.status(409).json({
        success: false,
        verified: true,
        reconciliationRequired: true,
        message: "Razorpay captured the payment, but this order no longer has an active stock reservation. The order has not been confirmed.",
        paymentId: gatewayPayment.id,
        orderId: razorpay_order_id,
      });
    }

    return res.status(200).json({
      success: true,
      verified: true,
      orderFound: true,
      message: "Payment verified successfully",
      paymentId: gatewayPayment.id,
      orderId: razorpay_order_id,
      order: {
        id: order._id,
        paymentStatus: settledOrder.payment.status,
        status: settledOrder.status,
      },
    });
  } catch (error) {
    console.error("[payment-verification] Failed:", error);
    const clientErrorCodes = new Set([
      "PAYMENT_IDENTIFIERS_MISSING",
      "LOCAL_ORDER_AMOUNT_INVALID",
      "GATEWAY_PAYMENT_NOT_FOUND",
      "GATEWAY_ORDER_MISMATCH",
      "GATEWAY_CURRENCY_MISMATCH",
      "GATEWAY_AMOUNT_MISMATCH",
      "GATEWAY_PAYMENT_NOT_CAPTURED",
    ]);

    return res.status(clientErrorCodes.has(error.code) ? 400 : 502).json({
      success: false,
      verified: false,
      message: clientErrorCodes.has(error.code)
        ? error.message
        : "Unable to verify payment with Razorpay. Please retry or contact support.",
      code: error.code || "GATEWAY_VERIFICATION_UNAVAILABLE",
    });
  }
};


/* =========================================================
   RAZORPAY WEBHOOK
========================================================= */

export const razorpayWebhook =
  async (
    req,
    res
  ) => {

    try {

      console.log(
        "\n======================================"
      );

      console.log(
        "🔔 RAZORPAY WEBHOOK RECEIVED"
      );

      console.log(
        "======================================"
      );


      /* ===================================================
         RAW BODY
      =================================================== */

      const rawBody =
        req.body;


      if (
        !Buffer.isBuffer(
          rawBody
        )
      ) {

        console.error(
          "❌ Webhook request body is not a Buffer"
        );

        return res.status(400).json({

          success: false,

          message:
            "Invalid webhook body",

        });

      }


      /* ===================================================
         SIGNATURE
      =================================================== */

      const signature =
        req.headers[
          "x-razorpay-signature"
        ];


      const eventId =
        req.headers[
          "x-razorpay-event-id"
        ];


      console.log(
        "Signature present:",
        Boolean(signature)
      );

      console.log(
        "Event ID:",
        eventId
      );


      /* ===================================================
         VERIFY SIGNATURE
      =================================================== */

      const valid =
        verifyWebhookSignature(
          rawBody,
          signature
        );


      if (!valid) {

        console.error(
          "❌ INVALID WEBHOOK SIGNATURE"
        );


        return res.status(400).json({

          success: false,

          message:
            "Invalid webhook signature",

        });

      }


      console.log(
        "✅ WEBHOOK SIGNATURE VERIFIED"
      );


      /* ===================================================
         PARSE BODY AFTER VERIFICATION
      =================================================== */

      let payload;


      try {

        payload =
          JSON.parse(
            rawBody.toString(
              "utf8"
            )
          );

      } catch (parseError) {

        console.error(
          "❌ WEBHOOK JSON PARSE ERROR:",
          parseError
        );

        return res.status(400).json({

          success: false,

          message:
            "Invalid webhook JSON",

        });

      }


      const event =
        payload?.event;


      console.log(
        "Razorpay Event:",
        event
      );


      /* ===================================================
         PAYMENT AUTHORIZED
      =================================================== */

      if (
        event ===
        "payment.authorized"
      ) {

        const payment =
          payload?.payload
            ?.payment
            ?.entity;


        console.log(
          "======================================"
        );

        console.log(
          "🔐 PAYMENT AUTHORIZED"
        );

        console.log(
          "Payment ID:",
          payment?.id
        );

        console.log(
          "Razorpay Order ID:",
          payment?.order_id
        );

        console.log(
          "Amount:",
          payment?.amount
        );

        console.log(
          "Status:",
          payment?.status
        );

        console.log(
          "======================================"
        );


        /*
         * Do not mark the local order as Paid yet.
         */

        return res.status(200).json({

          success: true,

          message:
            "payment.authorized received",

        });

      }


      /* ===================================================
         PAYMENT CAPTURED
      =================================================== */

      if (
        event ===
        "payment.captured"
      ) {

        const payment =
          payload?.payload
            ?.payment
            ?.entity;


        const razorpayOrderId =
          payment?.order_id;


        const razorpayPaymentId =
          payment?.id;


        console.log(
          "======================================"
        );

        console.log(
          "💰 PAYMENT CAPTURED"
        );

        console.log(
          "Payment ID:",
          razorpayPaymentId
        );

        console.log(
          "Order ID:",
          razorpayOrderId
        );

        console.log(
          "Amount:",
          payment?.amount
        );

        console.log(
          "======================================"
        );


        const order =
          await markOrderPaid({

            razorpayOrderId,

            razorpayPaymentId,

            eventSource:
              "payment.captured",

          });


        return res.status(200).json({

          success: true,

          processed:
            Boolean(order),

          message:
            order
              ? "payment.captured processed"
              : "payment.captured received",

        });

      }


      /* ===================================================
         ORDER PAID
      =================================================== */

      if (
        event ===
        "order.paid"
      ) {

        const razorpayOrder =
          payload?.payload
            ?.order
            ?.entity;


        const payment =
          payload?.payload
            ?.payment
            ?.entity;


        const razorpayOrderId =
          razorpayOrder?.id;


        const razorpayPaymentId =
          payment?.id;


        console.log(
          "======================================"
        );

        console.log(
          "✅ ORDER PAID"
        );

        console.log(
          "Order ID:",
          razorpayOrderId
        );

        console.log(
          "Payment ID:",
          razorpayPaymentId
        );

        console.log(
          "======================================"
        );


        const order =
          await markOrderPaid({

            razorpayOrderId,

            razorpayPaymentId,

            eventSource:
              "order.paid",

          });


        return res.status(200).json({

          success: true,

          processed:
            Boolean(order),

          message:
            order
              ? "order.paid processed"
              : "order.paid received",

        });

      }


      /* ===================================================
         PAYMENT FAILED
      =================================================== */

      if (
        event ===
        "payment.failed"
      ) {

        const payment =
          payload?.payload
            ?.payment
            ?.entity;


        const razorpayOrderId =
          payment?.order_id;


        const razorpayPaymentId =
          payment?.id;


        const reason =
          payment?.error_description ||
          payment?.error_reason ||
          "Payment failed";


        console.log(
          "======================================"
        );

        console.log(
          "❌ PAYMENT FAILED"
        );

        console.log(
          "Order ID:",
          razorpayOrderId
        );

        console.log(
          "Payment ID:",
          razorpayPaymentId
        );

        console.log(
          "Reason:",
          reason
        );

        console.log(
          "======================================"
        );


        const order =
          await markOrderFailed({

            razorpayOrderId,

            razorpayPaymentId,

            reason,

          });


        return res.status(200).json({

          success: true,

          processed:
            Boolean(order),

          message:
            order
              ? "payment.failed processed"
              : "payment.failed received",

        });

      }


      /* ===================================================
         UNKNOWN EVENT
      =================================================== */

      console.log(
        "ℹ️ UNHANDLED RAZORPAY EVENT:",
        event
      );


      return res.status(200).json({

        success: true,

        message:
          "Webhook received",

        event,

      });


    } catch (error) {

      console.error(
        "======================================"
      );

      console.error(
        "❌ RAZORPAY WEBHOOK ERROR"
      );

      console.error(
        error
      );

      console.error(
        "======================================"
      );


      return res.status(500).json({

        success: false,

        message:
          "Webhook processing failed",

      });

    }

  };