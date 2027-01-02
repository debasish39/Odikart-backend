import mongoose from "mongoose";
import Order from "../models/Order.js";
import razorpay from "./razorpay.js";
import { releaseWarehouseReservation } from "./warehouseInventoryService.js";

const BATCH_SIZE = 100;

/**
 * Checks expired Razorpay reservations and releases stock only when Razorpay
 * confirms there is no captured/authorized payment for the gateway order.
 * Call this function from a scheduler (for example, every minute).
 *
 * Unknown gateway states are deliberately left reserved for manual/retry
 * reconciliation. This avoids releasing inventory after a payment succeeds.
 */
export const expireWarehouseReservations = async ({ now = new Date(), logger = console } = {}) => {
  const candidates = await Order.find({
    "payment.method": "Razorpay",
    "payment.status": { $ne: "Paid" },
    status: "Pending Payment",
    "stock.reservationStatus": "reserved",
    "stock.reservationExpiresAt": { $lte: now },
  })
    .sort({ "stock.reservationExpiresAt": 1 })
    .limit(BATCH_SIZE)
    .select("_id payment status stock warehouse items");

  const summary = { scanned: candidates.length, released: 0, paidOrAuthorized: 0, skippedUnknown: 0, failed: 0 };

  for (const candidate of candidates) {
    try {
      const gatewayOrderId = candidate.payment?.gateway?.orderId;
      if (!gatewayOrderId) {
        summary.skippedUnknown += 1;
        logger.warn?.(`[warehouse-expiry] Order ${candidate._id} has no Razorpay order ID; reservation retained.`);
        continue;
      }

      // Ask Razorpay for the current payment records; local webhook delivery
      // may be delayed. Never release when any payment is authorized/captured.
      const gatewayResult = await razorpay.orders.fetchPayments(gatewayOrderId);
      const payments = Array.isArray(gatewayResult?.items) ? gatewayResult.items : [];
      const protectedPayment = payments.some((payment) =>
        ["authorized", "captured", "refunded"].includes(String(payment.status || "").toLowerCase()),
      );

      if (protectedPayment) {
        summary.paidOrAuthorized += 1;
        logger.info?.(`[warehouse-expiry] Order ${candidate._id} retained because Razorpay reports an authorized/captured payment.`);
        continue;
      }

      // Re-read and re-check inside a transaction to avoid racing with the
      // payment webhook or a customer retry that has already confirmed payment.
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          const order = await Order.findById(candidate._id).session(session);
          if (!order) return;
          if (
            order.payment?.method !== "Razorpay" ||
            order.payment?.status === "Paid" ||
            order.status !== "Pending Payment" ||
            order.stock?.reservationStatus !== "reserved" ||
            !order.stock?.reservationExpiresAt ||
            new Date(order.stock.reservationExpiresAt).getTime() > now.getTime()
          ) return;

          await releaseWarehouseReservation({ order, session });
          order.stock.reservationStatus = "released";
          order.stock.releasedAt = now;
          order.stock.restored = true;
          order.stock.restoredAt = now;
          order.status = "Cancelled";
          order.cancellation.reason = "Payment reservation expired";
          order.cancellation.cancelled = true;
          order.cancellation.cancelledAt = now;
          order.timeline = order.timeline || {};
          order.timeline.cancelledAt = now;
          await order.save({ session });
        });
      } finally {
        await session.endSession();
      }

      // Count only if a post-transaction read confirms the reservation is released.
      const updated = await Order.findById(candidate._id).select("stock.reservationStatus");
      if (updated?.stock?.reservationStatus === "released") summary.released += 1;
    } catch (error) {
      summary.failed += 1;
      logger.error?.(`[warehouse-expiry] Failed for order ${candidate._id}:`, error);
    }
  }

  return summary;
};

export default expireWarehouseReservations;
