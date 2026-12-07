
import mongoose from "mongoose";

const courierCompanySchema = new mongoose.Schema(
  {
    /* =========================================
       BASIC COMPANY DETAILS
    ========================================= */

    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 150,
    },

    code: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
      maxlength: 30,
    },

    logo: {
      type: String,
      default: "",
    },

    description: {
      type: String,
      default: "",
      trim: true,
      maxlength: 2000,
    },

    /* =========================================
       CONTACT DETAILS
    ========================================= */

    website: {
      type: String,
      default: "",
      trim: true,
    },

    email: {
      type: String,
      default: "",
      trim: true,
      lowercase: true,
    },

    phone: {
      type: String,
      default: "",
      trim: true,
    },

    customerCareNumber: {
      type: String,
      default: "",
      trim: true,
    },

    /* =========================================
       TRACKING & API INTEGRATION
    ========================================= */

    trackingUrl: {
      type: String,
      default: "",
      trim: true,
    },

    apiBaseUrl: {
      type: String,
      default: "",
      trim: true,
    },

    apiKey: {
      type: String,
      default: "",
      select: false,
    },

    /* =========================================
       DELIVERY CONFIGURATION
    ========================================= */

    estimatedDeliveryDays: {
      type: Number,
      default: 3,
      min: 1,
    },

    supportsCOD: {
      type: Boolean,
      default: false,
    },

    supportsReturn: {
      type: Boolean,
      default: false,
    },

    supportsInternational: {
      type: Boolean,
      default: false,
    },

    serviceAreas: [
      {
        type: String,
        trim: true,
      },
    ],

    /* =========================================
       SHIPPING CHARGES
    ========================================= */

    baseCharge: {
      type: Number,
      default: 0,
      min: 0,
    },

    pricePerKg: {
      type: Number,
      default: 0,
      min: 0,
    },

    codCharge: {
      type: Number,
      default: 0,
      min: 0,
    },

    /* =========================================
       ADMIN SETTINGS
    ========================================= */

    featured: {
      type: Boolean,
      default: false,
      index: true,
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

/* =========================================
   INDEXES
========================================= */

courierCompanySchema.index({
  isActive: 1,
  featured: -1,
});

/* =========================================
   MODEL
========================================= */

const CourierCompany =
  mongoose.models.CourierCompany ||
  mongoose.model("CourierCompany", courierCompanySchema);

export default CourierCompany;
