
import Earning from "../models/Earning.js";
import EarningSettings from "../models/EarningSettings.js";

/* =========================================================
   MONEY HELPER
========================================================= */

const money = (value) =>
  Math.round((Number(value) + Number.EPSILON) * 100) / 100;

/* =========================================================
   INDIA WEEKLY PAYOUT PERIOD
   Monday 00:00 to Sunday 23:59:59.999 (IST)
========================================================= */

const getIndiaWeekRange = (date = new Date()) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value])
  );

  const indiaDate = new Date(
    Date.UTC(
      Number(values.year),
      Number(values.month) - 1,
      Number(values.day)
    )
  );

  const day = indiaDate.getUTCDay();
  const daysSinceMonday = (day + 6) % 7;

  const monday = new Date(indiaDate);
  monday.setUTCDate(monday.getUTCDate() - daysSinceMonday);

  const sunday = new Date(monday);
  sunday.setUTCDate(sunday.getUTCDate() + 6);

  // Convert India midnight to UTC.
  const payoutWeekStart = new Date(
    monday.getTime() - 5.5 * 60 * 60 * 1000
  );

  const payoutWeekEnd = new Date(
    sunday.getTime() +
      18.5 * 60 * 60 * 1000 +
      59 * 60 * 1000 +
      59 * 1000 +
      999
  );

  return {
    payoutWeekStart,
    payoutWeekEnd,
  };
};

/* =========================================================
   CREATE COURIER EARNING
   Called only after successful delivery confirmation.

   distanceKm MUST come from a trusted backend source.
   Never pass a value directly from the courier app.
========================================================= */

export const createCourierEarning = async ({
  courierId,
  order,
  distanceKm,
  deliveredAt = new Date(),
}) => {
  if (!courierId) {
    throw new Error("Courier ID is required.");
  }

  if (!order?._id) {
    throw new Error("Valid order is required.");
  }

  if (order.status !== "Delivered") {
    throw new Error("Earning can only be created for delivered orders.");
  }

  if (
    !Number.isFinite(Number(distanceKm)) ||
    Number(distanceKm) < 0
  ) {
    throw new Error("A valid verified delivery distance is required.");
  }

  const deliveryDate = new Date(deliveredAt);

  if (Number.isNaN(deliveryDate.getTime())) {
    throw new Error("Invalid delivery date.");
  }

  // Check for an existing earning first.
  const existingEarning = await Earning.findOne({
    courier: courierId,
    order: order._id,
  });

  if (existingEarning) {
    return {
      created: false,
      earning: existingEarning,
    };
  }

  // Load current admin-configured earning rates.
  const settings = await EarningSettings.findOne({
    key: "default",
    isActive: true,
  }).lean();

  if (!settings) {
    throw new Error(
      "Courier earning settings are not configured or activated."
    );
  }

  const baseFee = money(settings.baseFee);
  const perKmRate = money(settings.perKmRate);
  const incentive = money(settings.defaultIncentive);

  const verifiedDistance = money(distanceKm);
  const distanceFee = money(verifiedDistance * perKmRate);

  const total = money(
    baseFee + distanceFee + incentive
  );

  const {
    payoutWeekStart,
    payoutWeekEnd,
  } = getIndiaWeekRange(deliveryDate);

  try {
    const earning = await Earning.create({
      courier: courierId,
      order: order._id,

      distanceKm: verifiedDistance,

      baseFee,
      perKmRate,
      distanceFee,
      incentive,
      total,

      currency: settings.currency || "INR",

      payoutWeekStart,
      payoutWeekEnd,

      payoutStatus: "pending",

      earnedAt: deliveryDate,
    });

    return {
      created: true,
      earning,
    };
  } catch (error) {
    // The unique courier/order index protects against
    // simultaneous duplicate earning creation.
    if (error.code === 11000) {
      const existing = await Earning.findOne({
        courier: courierId,
        order: order._id,
      });

      if (existing) {
        return {
          created: false,
          earning: existing,
        };
      }
    }

    throw error;
  }
};
