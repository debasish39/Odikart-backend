
import mongoose from "mongoose";

const walletSchema = new mongoose.Schema(
  {
    sellerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
      immutable: true,
    },

    // Money available for seller withdrawal
    availableBalance: {
      type: Number,
      default: 0,
      min: 0,
    },

    // Earnings not yet released for withdrawal
    pendingBalance: {
      type: Number,
      default: 0,
      min: 0,
    },

    // Total seller earnings credited over time
    lifetimeEarnings: {
      type: Number,
      default: 0,
      min: 0,
    },

    // Total amount successfully withdrawn
    totalWithdrawn: {
      type: Number,
      default: 0,
      min: 0,
    },

    // Total platform commission deducted from seller earnings
    totalCommission: {
      type: Number,
      default: 0,
      min: 0,
    },

    // Total refunds charged against seller earnings
    totalRefunds: {
      type: Number,
      default: 0,
      min: 0,
    },

    currency: {
      type: String,
      default: "INR",
      enum: ["INR"],
      uppercase: true,
      trim: true,
    },

    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

// One wallet per seller
walletSchema.index(
  { sellerId: 1 },
  { unique: true }
);

// Useful for admin wallet reports
walletSchema.index({
  isActive: 1,
  updatedAt: -1,
});

export default mongoose.model("Wallet", walletSchema);
