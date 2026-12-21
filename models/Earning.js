
import mongoose from "mongoose";

const earningSchema = new mongoose.Schema(
  {
    // Courier who completed the delivery
    courier: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Courier",
      required: true,
      index: true,
    },

    // One earning record per order
    order: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      required: true,
    },

    // Distance verified/calculated by the backend
    distanceKm: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },

    // Rate snapshot used when this earning was created
    baseFee: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },

    perKmRate: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },

    distanceFee: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },

    incentive: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },

    // Final courier earning for this order
    total: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },

    currency: {
      type: String,
      default: "INR",
      uppercase: true,
      trim: true,
    },

    // Weekly payout period
    payoutWeekStart: {
      type: Date,
      required: true,
      index: true,
    },

    payoutWeekEnd: {
      type: Date,
      required: true,
    },

    payoutStatus: {
      type: String,
      enum: ["pending", "paid"],
      default: "pending",
      index: true,
    },

    paidAt: {
      type: Date,
      default: null,
    },

    paymentReference: {
      type: String,
      trim: true,
      default: "",
      maxlength: 150,
    },

    paymentNote: {
      type: String,
      trim: true,
      default: "",
      maxlength: 500,
    },

    // When the delivery earning was created
    earnedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  }
);

// Prevent duplicate earnings for the same courier and order.
earningSchema.index(
  { courier: 1, order: 1 },
  { unique: true }
);

// Useful for weekly courier earning and payout queries.
earningSchema.index({
  courier: 1,
  payoutStatus: 1,
  payoutWeekStart: -1,
});

earningSchema.index({
  payoutStatus: 1,
  payoutWeekStart: 1,
});

const Earning =
  mongoose.models.Earning ||
  mongoose.model("Earning", earningSchema);

export default Earning;
