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

      // Do not interpret a malformed response as "no payment". Only a real
      // Razorpay response with an items array is safe to evaluate.
      if (!gatewayResult || !Array.isArray(gatewayResult.items)) {
        summary.skippedUnknown += 1;
        logger.warn?.(`[warehouse-expiry] Order ${candidate._id}: Razorpay returned an unrecognized payment response; reservation retained.`);
        continue;
      }

      const payments = gatewayResult.items;
      const paymentStatuses = payments.map((payment) =>
        String(payment?.status || "").trim().toLowerCase(),
      );
      const knownStatuses = new Set(["created", "authorized", "captured", "refunded", "failed"]);
      const hasUnknownStatus = paymentStatuses.some((status) => !knownStatuses.has(status));

      // A successful/authorized/refunded payment must never be expired here.
      if (paymentStatuses.some((status) =>
        ["authorized", "captured", "refunded"].includes(status),
      )) {
        summary.paidOrAuthorized += 1;
        logger.info?.(`[warehouse-expiry] Order ${candidate._id} retained because Razorpay reports an authorized, captured, or refunded payment.`);
        continue;
      }

      // "created" may still be in progress. Unknown/missing statuses are
      // ambiguous. Retain the reservation rather than risk overselling.
      if (hasUnknownStatus || paymentStatuses.some((status) => status === "created")) {
        summary.skippedUnknown += 1;
        logger.warn?.(`[warehouse-expiry] Order ${candidate._id}: payment status is pending or unknown; reservation retained.`);
        continue;
      }

      // At this point the API response is valid and either contains no payment
      // attempts, or every returned payment attempt is explicitly failed.
      // The order is re-read inside a transaction below before releasing stock.
      if (paymentStatuses.some((status) => status !== "failed")) {
        summary.skippedUnknown += 1;
        logger.warn?.(`[warehouse-expiry] Order ${candidate._id}: payment state is not safe to expire; reservation retained.`);
        continue;
      }

      // Re-read and re-check inside a transaction to avoid racing with the
      // payment webhook or a customer retry that has already confirmed payment.
      const session = await mongoose.startSession();
      let releasedInTransaction = false;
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

          const releaseResult = await releaseWarehouseReservation({ order, session });
          if (!releaseResult?.released) return;
          order.stock.reservationStatus = "released";
          order.stock.releasedAt = now;
          order.stock.restored = true;
          order.stock.restoredAt = now;
          order.status = "Cancelled";
          order.cancellation = order.cancellation || {};
          order.cancellation.reason = "Payment reservation expired";
          order.cancellation.cancelled = true;
          order.cancellation.cancelledAt = now;
          order.timeline = order.timeline || {};
          order.timeline.cancelledAt = now;
          await order.save({ session });
          releasedInTransaction = true;
        });
      } finally {
        await session.endSession();
      }

      // A transaction callback can be retried by the driver. Confirm the
      // committed database state before reporting a successful release.
      if (releasedInTransaction) {
        const confirmedOrder = await Order.findById(candidate._id)
          .select("status stock.reservationStatus");
        if (
          confirmedOrder?.status === "Cancelled" &&
          confirmedOrder?.stock?.reservationStatus === "released"
        ) {
          summary.released += 1;
        } else {
          summary.skippedUnknown += 1;
          logger.warn?.(`[warehouse-expiry] Order ${candidate._id}: transaction completed but release state could not be confirmed.`);
        }
      }
    } catch (error) {
      summary.failed += 1;
      logger.error?.(`[warehouse-expiry] Failed for order ${candidate._id}:`, error);
    }
  }

  return summary;
};

export default expireWarehouseReservations;
