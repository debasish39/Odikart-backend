import mongoose from "mongoose";

/*
 * Global courier assignment preferences.
 * One document is stored with key: "global".
 */

const courierAssignmentSettingsSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      enum: ["global"],
      default: "global",
      unique: true,
      required: true,
    },

    assignmentMode: {
      type: String,
      enum: ["manual", "automatic", "automatic_fallback"],
      default: "manual",
      required: true,
    },

    searchRadiusMeters: {
      type: Number,
      default: 10000,
      min: 100,
      max: 50000,
    },

    maxLocationAgeSeconds: {
      type: Number,
      default: 120,
      min: 30,
      max: 1800,
    },

    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

const CourierAssignmentSettings =
  mongoose.models.CourierAssignmentSettings ||
  mongoose.model(
    "CourierAssignmentSettings",
    courierAssignmentSettingsSchema,
  );

export default CourierAssignmentSettings;