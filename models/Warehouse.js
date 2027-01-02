
import mongoose from "mongoose";

const warehouseSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },

    code: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
    },

    // Cloudinary warehouse image URL
    imageUrl: {
      type: String,
      default: "",
      trim: true,
    },

    contactPerson: {
      type: String,
      default: "",
      trim: true,
    },

    phone: {
      type: String,
      default: "",
      trim: true,
    },

    address: {
      type: String,
      required: true,
      trim: true,
    },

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

    mapUrl: {
      type: String,
      default: "",
      trim: true,
    },

    // PIN codes this warehouse can serve.
    serviceablePincodes: {
      type: [
        {
          type: String,
          trim: true,
          match: /^[1-9][0-9]{5}$/,
        },
      ],
      default: [],
    },

    // Only one warehouse can be the default.
    isDefault: {
      type: Boolean,
      default: false,
    },

    isActive: {
      type: Boolean,
      default: true,
    },

    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

warehouseSchema.index(
  { isDefault: 1 },
  {
    unique: true,
    partialFilterExpression: {
      isDefault: true,
    },
  }
);

warehouseSchema.index({
  isActive: 1,
  serviceablePincodes: 1,
});

const Warehouse =
  mongoose.models.Warehouse ||
  mongoose.model("Warehouse", warehouseSchema);

export default Warehouse;
