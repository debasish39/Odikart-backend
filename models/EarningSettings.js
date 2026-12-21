
import mongoose from "mongoose";

const earningSettingsSchema = new mongoose.Schema(
  {
    // Only one active configuration document
    key: {
      type: String,
      default: "default",
      unique: true,
      immutable: true,
    },

    // Fixed amount paid for each completed delivery
    baseFee: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },

    // Additional amount for each verified kilometre
    perKmRate: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },

    // Default additional incentive per completed order
    defaultIncentive: {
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

    // Weekly payout configuration
    payoutFrequency: {
      type: String,
      enum: ["weekly"],
      default: "weekly",
    },

    payoutDay: {
      type: String,
      enum: [
        "Monday",
        "Tuesday",
        "Wednesday",
        "Thursday",
        "Friday",
        "Saturday",
        "Sunday",
      ],
      default: "Monday",
    },

    // Prevent new earning creation until admin configures rates
    isActive: {
      type: Boolean,
      default: false,
    },

    // Admin user who last updated the configuration
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

const EarningSettings =
  mongoose.models.EarningSettings ||
  mongoose.model("EarningSettings", earningSettingsSchema);

export default EarningSettings;
