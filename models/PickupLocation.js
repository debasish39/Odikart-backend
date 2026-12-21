
import mongoose from "mongoose";

const pickupLocationSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },

    type: {
      type: String,
      enum: ["warehouse", "seller", "store"],
      required: true,
    },

    // Your Order model uses User as the seller reference.
    // Optional for warehouse/store locations.
    sellerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },

    address: {
      addressLine1: {
        type: String,
        required: true,
        trim: true,
      },
      area: { type: String, default: "", trim: true },
      city: { type: String, required: true, trim: true },
      district: { type: String, default: "", trim: true },
      state: { type: String, default: "Odisha", trim: true },
      postalCode: {
        type: String,
        required: true,
        match: /^[1-9][0-9]{5}$/,
      },
      country: { type: String, default: "India", trim: true },
    },

    location: {
      latitude: {
        type: Number,
        required: true,
        min: -90,
        max: 90,
      },
      longitude: {
        type: Number,
        required: true,
        min: -180,
        max: 180,
      },
    },

    contactName: { type: String, default: "", trim: true },
    contactPhone: { type: String, default: "", trim: true },

    isDefault: {
      type: Boolean,
      default: false,
    },

    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
  },
  { timestamps: true }
);

pickupLocationSchema.index({
  type: 1,
  sellerId: 1,
  isActive: 1,
});

const PickupLocation = mongoose.model(
  "PickupLocation",
  pickupLocationSchema
);

export default PickupLocation;
