
import mongoose from "mongoose";
import crypto from "crypto";

/* =========================================================
   COURIER KYC DOCUMENT SCHEMA
========================================================= */

const courierDocumentSchema = new mongoose.Schema(
  {
    publicId: {
      type: String,
      default: "",
      select: false,
    },

    resourceType: {
      type: String,
      enum: ["image"],
      default: "image",
    },

    deliveryType: {
      type: String,
      enum: ["authenticated"],
      default: "authenticated",
    },

    format: {
      type: String,
      enum: ["jpg", "jpeg", "png", "webp", ""],
      default: "",
    },

    documentNumber: {
      type: String,
      default: "",
      trim: true,
      select: false,
    },

    maskedNumber: {
      type: String,
      default: "",
      trim: true,
    },

    uploadedAt: {
      type: Date,
      default: null,
    },

    verified: {
      type: Boolean,
      default: false,
    },

    verificationStatus: {
      type: String,
      enum: ["not_uploaded", "pending", "verified", "rejected"],
      default: "not_uploaded",
    },

    verifiedAt: {
      type: Date,
      default: null,
    },

    verifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    rejectionReason: {
      type: String,
      default: "",
      trim: true,
      maxlength: 500,
    },
  },
  {
    _id: false,
  }
);

/* =========================================================
   COURIER SCHEMA
========================================================= */

const courierSchema = new mongoose.Schema(
  {
    /* =====================================================
       USER ACCOUNT
    ===================================================== */

    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    /* =====================================================
       UNIQUE COURIER CODE
    ===================================================== */

    code: {
      type: String,
      immutable: true,
      trim: true,
    },

    /* =====================================================
       BASIC DETAILS
    ===================================================== */

    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },

    phone: {
      type: String,
      required: true,
      trim: true,
      maxlength: 20,
    },
/* =====================================================
   PUSH NOTIFICATIONS
===================================================== */

fcmTokens: {
  type: [
    {
      token: {
        type: String,
        required: true,
      },
      platform: {
        type: String,
        enum: ["android", "ios"],
        default: "android",
      },
      updatedAt: {
        type: Date,
        default: Date.now,
      },
    },
  ],
  default: [],
  select: false,
},
    photo: {
      type: String,
      default: "",
    },

    /* =====================================================
       VEHICLE
    ===================================================== */

    vehicleType: {
      type: String,
      enum: ["Bike", "Scooter", "Cycle", "Auto", "Car", "Van", "Other"],
      default: "Bike",
    },

    vehicleNumber: {
      type: String,
      trim: true,
      uppercase: true,
      default: "",
    },

    /* =====================================================
       SERVICE AREA
    ===================================================== */

    serviceAreas: [
      {
        type: String,
        trim: true,
      },
    ],

    estimatedDeliveryMinutes: {
      type: Number,
      default: 30,
      min: 1,
    },

    /* =====================================================
       PRIVATE KYC DOCUMENTS
    ===================================================== */

    documents: {
      aadhaar: {
        type: courierDocumentSchema,
        default: () => ({}),
      },

      drivingLicense: {
        type: courierDocumentSchema,
        default: () => ({}),
      },
    },

    /* =====================================================
       VERIFICATION STATUS
    ===================================================== */

    verificationStatus: {
      type: String,
      enum: ["pending", "under_review", "verified", "rejected"],
      default: "pending",
      index: true,
    },

    verifiedAt: {
      type: Date,
      default: null,
    },

    verifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    /* =====================================================
       REJECTION
    ===================================================== */

    rejectionReason: {
      type: String,
      default: "",
      trim: true,
      maxlength: 1000,
    },

    rejectedAt: {
      type: Date,
      default: null,
    },

    rejectedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    /* =====================================================
       VERIFICATION NOTES
    ===================================================== */

    verificationNote: {
      type: String,
      default: "",
      trim: true,
      maxlength: 1000,
    },

    /* =====================================================
       AVAILABILITY
    ===================================================== */

    status: {
      type: String,
      enum: ["available", "busy", "offline", "suspended"],
      default: "offline",
      index: true,
    },

    isActive: {
      type: Boolean,
      default: false,
    },

    /* =====================================================
       DELIVERY WORKLOAD
    ===================================================== */

    activeDelivery: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      default: null,
      index: true,
    },

    maxActiveDeliveries: {
      type: Number,
      default: 1,
      min: 1,
      max: 5,
    },

    /* =====================================================
       CUSTOMER PRIVACY
    ===================================================== */

    showPhoneToCustomer: {
      type: Boolean,
      default: false,
    },

    /* =====================================================
       LIVE LOCATION
    ===================================================== */

    currentLocation: {
      type: {
        type: String,
        enum: ["Point"],
        default: "Point",
      },

      coordinates: {
        type: [Number],
        default: [0, 0],
      },
    },

    locationUpdatedAt: {
      type: Date,
      default: null,
    },

    isLocationSharing: {
      type: Boolean,
      default: false,
    },

    /* =====================================================
       DELIVERY STATISTICS
    ===================================================== */

    totalDeliveries: {
      type: Number,
      default: 0,
      min: 0,
    },

    successfulDeliveries: {
      type: Number,
      default: 0,
      min: 0,
    },

    rating: {
      type: Number,
      default: 5,
      min: 0,
      max: 5,
    },

    /* =====================================================
       ADMIN
    ===================================================== */

    joinedAt: {
      type: Date,
      default: Date.now,
    },

    adminNote: {
      type: String,
      default: "",
      trim: true,
      maxlength: 1000,
    },
  },
  {
    timestamps: true,
  }
);

/* =========================================================
   COURIER CODE GENERATOR
========================================================= */

// Example: ODK-7A91B2C4D6E8
// Runs before document validation.
courierSchema.pre("validate", async function () {
  if (!this.code) {
    this.code = `ODK-${crypto
      .randomBytes(6)
      .toString("hex")
      .toUpperCase()}`;
  }
});

/* =========================================================
   INDEXES
========================================================= */

// Unique user account.
courierSchema.index(
  { userId: 1 },
  { unique: true }
);

// Unique courier code.
courierSchema.index(
  { code: 1 },
  { unique: true }
);

// Geospatial queries.
courierSchema.index({
  currentLocation: "2dsphere",
});

// Find active and verified couriers.
courierSchema.index({
  verificationStatus: 1,
  status: 1,
  isActive: 1,
});

// Find couriers by service area.
courierSchema.index({
  serviceAreas: 1,
});

/* =========================================================
   MODEL
========================================================= */

const Courier =
  mongoose.models.Courier ||
  mongoose.model("Courier", courierSchema);

export default Courier;