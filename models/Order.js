import mongoose from "mongoose";

const orderSchema = new mongoose.Schema(
  {
    /* =====================================
       USER DETAILS
    ===================================== */

    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    fullname: {
      type: String,
      required: true,
      trim: true,
    },

    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },

    phone: {
      type: String,
      required: true,
      trim: true,
    },

    /* =====================================
       ORDER DETAILS
    ===================================== */

    orderNumber: {
      type: String,
      unique: true,
      required: true,
      index: true,
    },

    /*
      Keep this only if you intentionally use it
      for single-seller orders / backward compatibility.

      For marketplace orders, use items.sellerId.
    */

    sellerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      index: true,
    },

    sellerName: {
      type: String,
      default: "",
      trim: true,
    },

    /* =====================================
       DELIVERY ADDRESS
    ===================================== */

    deliveryAddress: {
      customer: {
        fullName: {
          type: String,
          required: true,
          trim: true,
        },

        phone: {
          type: String,
          required: true,
          trim: true,
        },

        alternatePhone: {
          type: String,
          default: "",
          trim: true,
        },

        email: {
          type: String,
          default: "",
          trim: true,
        },
      },

      address: {
  label: {
    type: String,
    default: "Home",
    trim: true,
  },

  houseNumber: {
    type: String,
    default: "",
    trim: true,
  },

  buildingName: {
    type: String,
    default: "",
    trim: true,
  },

  floor: {
    type: String,
    default: "",
    trim: true,
  },

  street: {
    type: String,
    default: "",
    trim: true,
  },

  addressLine1: {
    type: String,
    required: true,
    trim: true,
  },

  addressLine2: {
    type: String,
    default: "",
    trim: true,
  },

  landmark: {
    type: String,
    default: "",
    trim: true,
  },

  area: {
    type: String,
    required: true,
    trim: true,
  },

  village: {
    type: String,
    default: "",
    trim: true,
  },

  postOffice: {
    type: String,
    default: "",
    trim: true,
  },

  block: {
    type: String,
    default: "",
    trim: true,
  },

  city: {
    type: String,
    required: true,
    trim: true,
  },

  district: {
    type: String,
    required: true,
    trim: true,
  },

  state: {
    type: String,
    required: true,
    trim: true,
  },

  postalCode: {
    type: String,
    required: true,
    match: /^[1-9][0-9]{5}$/,
  },

  country: {
    type: String,
    default: "India",
    trim: true,
  },
},



      location: {
        latitude: {
          type: Number,
        },

        longitude: {
          type: Number,
        },

        formattedAddress: {
          type: String,
          default: "",
        },

        googlePlaceId: {
          type: String,
          default: "",
        },

        plusCode: {
          type: String,
          default: "",
        },

        mapUrl: {
          type: String,
          default: "",
        },
      },

      preference: {
        addressType: {
          type: String,
          enum: [
            "Home",
            "Office",
            "Other",
          ],
          default: "Home",
        },

        preferredDeliveryTime: {
          type: String,
          enum: [
            "",
            "Morning",
            "Afternoon",
            "Evening",
            "Anytime",
          ],
          default: "",
        },

        deliveryInstructions: {
          type: String,
          default: "",
        },

        isDefault: {
          type: Boolean,
          default: false,
        },
      },
    },

    /* =====================================
       DELIVERY OTP VERIFICATION
    ===================================== */

    deliveryOtp: {
      // One-way hash used to verify the OTP entered by the courier.
      hash: {
        type: String,
        default: "",
        select: false,
      },

      // AES-256-GCM encrypted OTP. Only the authenticated customer endpoint
      // should decrypt and return this value. Never expose these fields to couriers.
      encryptedValue: {
        type: String,
        default: "",
        select: false,
      },

      iv: {
        type: String,
        default: "",
        select: false,
      },

      authTag: {
        type: String,
        default: "",
        select: false,
      },

      expiresAt: {
        type: Date,
        default: null,
      },

      sentAt: {
        type: Date,
        default: null,
      },

      verifiedAt: {
        type: Date,
        default: null,
      },

      attempts: {
        type: Number,
        default: 0,
        min: 0,
      },

      // Incremented each time an expired OTP is replaced.
      generation: {
        type: Number,
        default: 0,
        min: 0,
      },

      isVerified: {
        type: Boolean,
        default: false,
      },
    },

    /* =====================================
       FULFILLMENT WAREHOUSE
    ===================================== */

    warehouse: {
      warehouseId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Warehouse",
        default: null,
        index: true,
      },

      name: {
        type: String,
        default: "",
        trim: true,
      },

      code: {
        type: String,
        default: "",
        trim: true,
      },

      address: {
        type: String,
        default: "",
        trim: true,
      },

      latitude: {
        type: Number,
        default: null,
      },

      longitude: {
        type: Number,
        default: null,
      },

      mapUrl: {
        type: String,
        default: "",
        trim: true,
      },
    },

    /* =====================================
       PRICE DETAILS
    ===================================== */

    pricing: {
      subtotal: {
        type: Number,
        required: true,
        default: 0,
      },

      shippingCharge: {
        type: Number,
        default: 0,
      },

      tax: {
        type: Number,
        default: 0,
      },

      couponCode: {
        type: String,
        default: "",
        trim: true,
      },

      couponDiscount: {
        type: Number,
        default: 0,
      },

      couponType: {
        type: String,
        enum: [
          "",
          "FIXED",
          "PERCENTAGE",
        ],
        default: "",
      },

      total: {
        type: Number,
        required: true,
        default: 0,
      },
    },

    /* =====================================
       MARKETPLACE REVENUE
    ===================================== */

  
marketplace: {
  commissionAmount: {
    type: Number,
    default: 0,
    min: 0,
  },

  sellerAmount: {
    type: Number,
    default: 0,
    min: 0,
  },

  platformProfit: {
    type: Number,
    default: 0,
    min: 0,
  },

  // Immutable per-seller financial snapshots created at checkout.
  sellerBreakdown: [
    {
      sellerId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true,
      },

      grossProductAmount: {
        type: Number,
        default: 0,
        min: 0,
      },

      couponDiscount: {
        type: Number,
        default: 0,
        min: 0,
      },

      commissionableAmount: {
        type: Number,
        default: 0,
        min: 0,
      },

      commissionRate: {
        type: Number,
        default: 0,
        min: 0,
        max: 100,
      },

      commissionAmount: {
        type: Number,
        default: 0,
        min: 0,
      },

      sellerEarnings: {
        type: Number,
        default: 0,
        min: 0,
      },
    },
  ],
},

    /* =====================================
       PAYMENT
    ===================================== */

    payment: {
      method: {
        type: String,

        enum: [
          "COD",
          "Razorpay",
        ],

        default: "COD",
      },

      status: {
        type: String,

        enum: [
          "Pending",
          "Paid",
          "Failed",
          "Refunded",
        ],

        default: "Pending",
      },

      transactionId: {
        type: String,
        default: "",
      },

      paymentFailureReason: {
        type: String,
        default: "",
      },

      paymentDate: {
        type: Date,
      },

      // COD cash collection details recorded by the assigned courier.
      cashCollection: {
        collected: {
          type: Boolean,
          default: false,
        },

        amount: {
          type: Number,
          default: 0,
          min: 0,
        },

        method: {
          type: String,
          enum: ["", "Cash"],
          default: "",
        },

        collectedBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
          default: null,
        },

        collectedAt: {
          type: Date,
          default: null,
        },
      },

      gateway: {
        orderId: {
          type: String,
          default: "",
        },

        paymentId: {
          type: String,
          default: "",
        },

        signature: {
          type: String,
          default: "",
        },
      },
    },

    /* =====================================
       REFUND
    ===================================== */

    refund: {
      status: {
        type: String,

        enum: [
          "NotRequested",
          "Processing",
          "Completed",
          "Failed",
        ],

        default: "NotRequested",
      },

      amount: {
        type: Number,
        default: 0,
      },

      refundId: {
        type: String,
        default: "",
      },

      refundMethod: {
        type: String,

        enum: [
          "",
          "Razorpay",
          "UPI",
          "Bank Transfer",
          "Cash",
        ],

        default: "",
      },

      refundTransactionId: {
        type: String,
        default: "",
      },

      refundedAt: {
        type: Date,
        default: null,
      },

      remark: {
        type: String,
        default: "",
      },
    },

    /* =====================================
       ORDER STATUS
    ===================================== */

    status: {
      type: String,

      enum: [
        "Pending Payment",

        "Confirmed",

        "Processing",

        "Packed",

        "Ready for Pickup",

        "Shipped",

        "In Transit",

        "Out for Delivery",

        "Delivered",

        /* Return */

        "Return Requested",

        "Return Approved",

        "Return Pickup Scheduled",

        "Return Picked Up",

        "Received by Admin",

        "Inspection",

        "Return Rejected",

        "Returned",

        "Refund Processing",

        "Refund Completed",

        /* Cancellation */

        "Cancelled",
      ],

      default: "Confirmed",

      index: true,
    },

    /*
     * Canonical delivery timestamp used by return-window eligibility.
     * Keep shipping.deliveredAt and timeline.deliveredAt for compatibility.
     * Update all three timestamps when an order is marked Delivered.
     */
    deliveredAt: {
      type: Date,
      default: null,
      index: true,
    },

    /* =====================================
       STATUS HISTORY
    ===================================== */

    statusHistory: [
      {
        status: {
          type: String,
        },

        date: {
          type: Date,
          default: Date.now,
        },

        updatedBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
        },

        remark: {
          type: String,
          default: "",
        },
      },
    ],

    /* =====================================
       RETURN
    ===================================== */

    returnDetails: {
      requested: {
        type: Boolean,
        default: false,
      },

      resolution: {
        type: String,

        enum: [
          "Refund",
          "Replacement",
          "Exchange",
        ],

        default: "Refund",
      },

      requestedAt: Date,

      approvedAt: Date,

      rejectedAt: Date,

      pickupScheduledAt: Date,

      pickedUpAt: Date,

      receivedByAdminAt: Date,

      inspectedAt: Date,

      refundStartedAt: Date,

      refundedAt: Date,

      reason: {
        type: String,
        default: "",
      },

      reasonType: {
        type: String,

        enum: [
          "Damaged",
          "Wrong Product",
          "Defective",
          "Missing Item",
          "Expired",
          "Quality Issue",
          "Changed Mind",
          "Other",
        ],

        default: "Other",
      },

      customerComment: {
        type: String,
        default: "",
      },

      sellerRemark: {
        type: String,
        default: "",
      },

      adminRemark: {
        type: String,
        default: "",
      },

      inspectionStatus: {
        type: String,

        enum: [
          "Pending",
          "Passed",
          "Failed",
        ],

        default: "Pending",
      },

      refundAmount: {
        type: Number,
        default: 0,
      },

      images: {
        type: [String],
        default: [],
      },

      videos: {
        type: [String],
        default: [],
      },
    },

    /* =====================================
       ORDER ITEMS
    ===================================== */

    items: [
      {
        productId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Product",
        },

        variantSku: {
          type: String,
          required: true,
          trim: true,
        },

        title: {
          type: String,
          default: "",
        },

        slug: {
          type: String,
          default: "",
        },

        image: {
          type: String,
          default: "",
        },

        brand: {
          type: String,
          default: "",
        },

        category: {
          type: String,
          default: "",
        },

        sellerId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
        },

        price: {
          type: Number,
          default: 0,
        },

        quantity: {
          type: Number,
          min: 1,
          default: 1,
        },

        tax: {
          type: Number,
          default: 0,
        },

        discount: {
          type: Number,
          default: 0,
        },

        total: {
          type: Number,
          default: 0,
        },
      },
    ],

    /* =====================================
       SHIPPING / COURIER
    ===================================== */

    shipping: {
      /*
       * LOGISTICS COMPANY
       * Example: JSK Express, Delhivery, Blue Dart.
       * This is separate from the individual delivery partner below.
       */
      courierCompany: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "CourierCompany",
        default: null,
        index: true,
      },

      // Snapshot keeps the company name available if its profile changes.
      courierCompanyName: {
        type: String,
        default: "",
        trim: true,
      },

      /* =====================================================
         ADMIN-ENTERED SELLER / SHOP PICKUP LOCATION
         Each order can have its own pickup location.
      ===================================================== */

      pickupLocation: {
        name: {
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
          default: "",
          trim: true,
        },

        latitude: {
          type: Number,
          default: null,
          min: -90,
          max: 90,
        },

        longitude: {
          type: Number,
          default: null,
          min: -180,
          max: 180,
        },

        mapUrl: {
          type: String,
          default: "",
          trim: true,
        },

        updatedBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
          default: null,
        },

        updatedAt: {
          type: Date,
          default: null,
        },
      },

      /*
       * INDIVIDUAL DELIVERY PARTNER
       * Keep this reference unchanged for existing courier assignment flows.
       */
      courier: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Courier",
        default: null,
        index: true,
      },

      // Snapshot of the assigned individual courier's name.
      courierName: {
        type: String,
        default: "",
        trim: true,
      },

      /*
       * TRACKING
       * Use these existing fields for the logistics company's shipment
       * tracking details. No duplicate tracking fields are needed.
       */
      trackingNumber: {
        type: String,
        default: "",
        trim: true,
        index: true,
      },

      trackingUrl: {
        type: String,
        default: "",
        trim: true,
      },

      // Timestamp recorded when an individual courier is assigned.
      assignedAt: {
        type: Date,
        default: null,
      },
      // Courier acceptance workflow
      assignmentStatus: {
        type: String,
        enum: ["pending", "accepted", "rejected", null],
        default: null,
        index: true,
      },

      acceptedAt: {
        type: Date,
        default: null,
      },

      rejectedAt: {
        type: Date,
        default: null,
      },

      rejectionReason: {
        type: String,
        default: "",
        trim: true,
      },

// Multiple courier offers for automatic broadcast.
// shipping.courier remains the single winning courier.
assignmentOffers: [
  {
    courier: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Courier",
      required: true,
    },

    status: {
      type: String,
      enum: ["pending", "rejected", "accepted", "expired"],
      default: "pending",
    },

    offeredAt: {
      type: Date,
      default: Date.now,
    },

    respondedAt: {
      type: Date,
      default: null,
    },

    rejectionReason: {
      type: String,
      default: "",
      trim: true,
    },
  },
],

      // Expected delivery date supplied by the company or admin.
      estimatedDelivery: {
        type: Date,
        default: null,
      },

      // Per-order assignment overrides. Null values inherit global settings.
      assignmentSettingsOverride: {
        assignmentMode: {
          type: String,
          enum: ["manual", "automatic", "automatic_fallback"],
          default: null,
        },

        searchRadiusMeters: {
          type: Number,
          min: 100,
          max: 50000,
          default: null,
        },

        maxLocationAgeSeconds: {
          type: Number,
          min: 30,
          max: 1800,
          default: null,
        },

        updatedBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
          default: null,
        },

        updatedAt: {
          type: Date,
          default: null,
        },
      },

      // Shipment lifecycle timestamps.
      shippedAt: {
        type: Date,
        default: null,
      },

      deliveredAt: {
        type: Date,
        default: null,
      },
    },

    /* =====================================
       CANCELLATION
    ===================================== */

    cancellation: {
      allowed: {
        type: Boolean,
        default: true,
      },

      cancelBefore: {
        type: Date,

        default: () =>
          new Date(
            Date.now() +
              24 * 60 * 60 * 1000,
          ),
      },

      cancelled: {
        type: Boolean,
        default: false,
      },

      cancelledAt: {
        type: Date,
        default: null,
      },

      cancelledBy: {
        type: String,

        enum: [
          "Customer",
          "Seller",
          "Admin",
          "",
        ],

        default: "",
      },

      reason: {
        type: String,
        default: "",
      },
    },

    /* =====================================
       INVENTORY
    ===================================== */

    stock: {
      deducted: {
        type: Boolean,
        default: false,
      },

      restored: {
        type: Boolean,
        default: false,
      },

      deductedAt: {
        type: Date,
        default: null,
      },

      restoredAt: {
        type: Date,
        default: null,
      },

      // Warehouse inventory reservation lifecycle.
      reservationStatus: {
        type: String,
        enum: ["not_reserved", "reserved", "committed", "released"],
        default: "not_reserved",
        index: true,
      },

      reservedAt: {
        type: Date,
        default: null,
      },

      reservationExpiresAt: {
        type: Date,
        default: null,
        index: true,
      },

      committedAt: {
        type: Date,
        default: null,
      },

      releasedAt: {
        type: Date,
        default: null,
      },
    },

    /* =====================================
       TIMELINE
    ===================================== */

    timeline: {
      confirmedAt: Date,

      packedAt: Date,

      shippedAt: Date,

      outForDeliveryAt: Date,

      deliveredAt: Date,

      cancelledAt: Date,

      refundedAt: Date,
    },
  },

  {
    timestamps: true,
  },
);

/* =========================================================
   INDEXES
========================================================= */

orderSchema.index({
  createdAt: -1,
});

orderSchema.index({
  userId: 1,
  createdAt: -1,
});

orderSchema.index({
  "items.sellerId": 1,
  createdAt: -1,
});

orderSchema.index({
  status: 1,
  createdAt: -1,
});

orderSchema.index({
  "payment.status": 1,
});


/* =========================================================
   MODEL
========================================================= */

const Order =
  mongoose.models.Order ||
  mongoose.model(
    "Order",
    orderSchema,
  );

export default Order;
