import mongoose from "mongoose";
import crypto from "crypto";

import Order from "../models/Order.js";
import Product from "../models/Product.js";
import Coupon from "../models/Coupon.js";
import Courier from "../models/Courier.js";
import CourierCompany from "../models/CourierCompany.js";
import User from "../models/User.js";

import razorpay from "../utils/razorpay.js";
import { sendEmail } from "../utils/sendEmail.js";
import { sendWhatsApp } from "../utils/sendWhatsApp.js";
import { generateOrderNumber } from "../utils/generateOrderNumber.js";
import { creditSellerWallet } from "../utils/walletService.js";
import { generateTrackingNumber } from "../utils/generateTrackingNumber.js";
import Referral from "../models/Referral.js";
import { processPendingReferralRewards } from "../utils/referralRewardService.js";
import { createOrderNotification } from "../utils/notificationService.js";
import { notifyAdminsSafely } from "../utils/adminNotificationService.js";
import { calculateOrderFinancials } from "../utils/financialCalculationService.js";
import { firebaseMessaging } from "../config/firebaseAdmin.js";
import { createCourierEarning } from "../utils/earningService.js";
import {
  reserveWarehouseInventory,
  releaseWarehouseReservation,
  commitWarehouseReservation,
} from "../utils/warehouseInventoryService.js";
/* =========================================================
   CUSTOM ORDER VALIDATION ERROR
========================================================= */

class OrderValidationError extends Error {
  constructor(message, code = "ORDER_VALIDATION_ERROR") {
    super(message);

    this.name = "OrderValidationError";
    this.code = code;
  }
}

/* =========================================================
   CONSTANTS
========================================================= */

const ORDER_FLOW = {
  "Pending Payment": ["Confirmed", "Cancelled"],

  Confirmed: ["Processing", "Cancelled"],

  Processing: ["Packed", "Cancelled"],

  Packed: ["Ready for Pickup", "Cancelled"],

  "Ready for Pickup": ["Shipped"],

  Shipped: ["In Transit"],

  "In Transit": ["Out for Delivery"],

  "Out for Delivery": ["Delivered"],

  Delivered: ["Return Requested"],

  "Return Requested": ["Return Approved", "Return Rejected"],

  "Return Approved": ["Return Pickup Scheduled"],

  "Return Pickup Scheduled": ["Return Picked Up"],

  "Return Picked Up": ["Received by Admin"],

  "Received by Admin": ["Inspection"],

  Inspection: ["Refund Processing", "Return Rejected"],

  "Refund Processing": ["Refund Completed"],

  "Refund Completed": [],

  "Return Rejected": [],

  Cancelled: [],
};

const CANCELLABLE_STATUSES = ["Pending Payment", "Confirmed", "Processing"];

/* =========================================================
   DELIVERY DISTANCE
   Haversine straight-line distance between the saved pickup
   warehouse and customer delivery coordinates (kilometres).
========================================================= */
const calculateDeliveryDistanceKm = (pickup, delivery) => {
  const pickupLatitude = Number(pickup?.latitude);
  const pickupLongitude = Number(pickup?.longitude);
  const deliveryLatitude = Number(delivery?.latitude);
  const deliveryLongitude = Number(delivery?.longitude);

  const coordinates = [
    pickupLatitude,
    pickupLongitude,
    deliveryLatitude,
    deliveryLongitude,
  ];

  if (
    !coordinates.every(Number.isFinite) ||
    pickupLatitude < -90 || pickupLatitude > 90 ||
    deliveryLatitude < -90 || deliveryLatitude > 90 ||
    pickupLongitude < -180 || pickupLongitude > 180 ||
    deliveryLongitude < -180 || deliveryLongitude > 180 ||
    (pickupLatitude === 0 && pickupLongitude === 0) ||
    (deliveryLatitude === 0 && deliveryLongitude === 0)
  ) {
    throw new Error("Valid pickup and delivery coordinates are required to calculate courier distance.");
  }

  const toRadians = (degrees) => (degrees * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const latitudeDifference = toRadians(deliveryLatitude - pickupLatitude);
  const longitudeDifference = toRadians(deliveryLongitude - pickupLongitude);

  const a =
    Math.sin(latitudeDifference / 2) ** 2 +
    Math.cos(toRadians(pickupLatitude)) *
      Math.cos(toRadians(deliveryLatitude)) *
      Math.sin(longitudeDifference / 2) ** 2;

  const safeA = Math.min(1, Math.max(0, a));
  const distance =
    2 * earthRadiusKm *
    Math.atan2(Math.sqrt(safeA), Math.sqrt(1 - safeA));

  return Math.round((distance + Number.EPSILON) * 100) / 100;
};

const COMMISSION_RATE = 10;

// Referral qualification settings
const REFERRAL_RETURN_WINDOW_DAYS = 7;
const REFERRAL_MIN_ORDER_AMOUNT = Number(
  process.env.REFERRAL_MIN_ORDER_AMOUNT || 499,
);

const TRACK_ORDER_URL = "https://odikart.in/track-order";

const ODiKART_LOGO =
  "https://res.cloudinary.com/dqyltwn9z/image/upload/v1785478585/logo_shi1c4.png";

/* =========================================================
   HELPER FUNCTIONS
========================================================= */

const getFullName = (user) => {
  const firstName = String(user?.firstName || "").trim();
  const lastName = String(user?.lastName || "").trim();

  return `${firstName} ${lastName}`.trim();
};

const money = (value) => {
  const number = Number(value || 0);

  if (!Number.isFinite(number)) {
    return 0;
  }

  return Math.round(number * 100) / 100;
};

const getSellerIdFromItem = (item) => {
  return item?.sellerId ? String(item.sellerId) : null;
};

const appendStatusHistory = (order, status, updatedBy, remark = "") => {
  if (!Array.isArray(order.statusHistory)) {
    order.statusHistory = [];
  }

  order.statusHistory.push({
    status,
    date: new Date(),
    updatedBy,
    remark,
  });
};

/**
 * Resolve the original delivery date for return-window checks.
 * Older orders may have the date in shipping/timeline/statusHistory
 * rather than the canonical top-level deliveredAt field.
 */
const getOrderDeliveryDate = (order) => {
  const candidates = [
    order?.deliveredAt,
    order?.shipping?.deliveredAt,
    order?.timeline?.deliveredAt,
    ...(Array.isArray(order?.statusHistory)
      ? order.statusHistory
          .filter((entry) => entry?.status === "Delivered")
          .map((entry) => entry?.date)
      : []),
  ];

  for (const candidate of candidates) {
    if (!candidate) continue;
    const date = new Date(candidate);
    if (!Number.isNaN(date.getTime())) return date;
  }

  return null;
};

/* =========================================================
   COURIER VERIFICATION HELPERS
========================================================= */

const isCourierVerified = (courier) => {
  return Boolean(
    courier &&
    courier.verificationStatus === "verified" &&
    courier.isActive === true &&
    courier.documents?.aadhaar?.documentUrl &&
    courier.documents?.drivingLicense?.documentUrl &&
    courier.documents?.aadhaar?.verified === true &&
    courier.documents?.drivingLicense?.verified === true,
  );
};

const ACTIVE_COURIER_STATUSES = [
  "Ready for Pickup",
  "Shipped",
  "In Transit",
  "Out for Delivery",
];

/* =========================================================
   DELIVERY OTP HELPERS
   DELIVERY_OTP_ENCRYPTION_KEY must be a 32-byte hex string.
========================================================= */

const DELIVERY_OTP_TTL_MS = 5 * 60 * 1000;
const DELIVERY_OTP_MAX_ATTEMPTS = 5;

const getDeliveryOtpEncryptionKey = () => {
  const rawKey = String(process.env.DELIVERY_OTP_ENCRYPTION_KEY || "").trim();

  if (!/^[a-fA-F0-9]{64}$/.test(rawKey)) {
    throw new Error(
      "DELIVERY_OTP_ENCRYPTION_KEY must be configured as exactly 64 hexadecimal characters."
    );
  }

  return Buffer.from(rawKey, "hex");
};

const encryptDeliveryOtp = (otp) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(
    "aes-256-gcm",
    getDeliveryOtpEncryptionKey(),
    iv
  );

  const encrypted = Buffer.concat([
    cipher.update(String(otp), "utf8"),
    cipher.final(),
  ]);

  return {
    encryptedValue: encrypted.toString("hex"),
    iv: iv.toString("hex"),
    authTag: cipher.getAuthTag().toString("hex"),
  };
};

const decryptDeliveryOtp = (otpData) => {
  if (
    !otpData?.encryptedValue ||
    !otpData?.iv ||
    !otpData?.authTag
  ) {
    return null;
  }

  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    getDeliveryOtpEncryptionKey(),
    Buffer.from(otpData.iv, "hex")
  );

  decipher.setAuthTag(Buffer.from(otpData.authTag, "hex"));

  return Buffer.concat([
    decipher.update(Buffer.from(otpData.encryptedValue, "hex")),
    decipher.final(),
  ]).toString("utf8");
};

const hashDeliveryOtp = (otp) =>
  crypto.createHash("sha256").update(String(otp)).digest("hex");

const createDeliveryOtpPayload = () => {
  const otp = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  const encrypted = encryptDeliveryOtp(otp);
  const now = new Date();

  return {
    otp,
    fields: {
      "deliveryOtp.hash": hashDeliveryOtp(otp),
      "deliveryOtp.encryptedValue": encrypted.encryptedValue,
      "deliveryOtp.iv": encrypted.iv,
      "deliveryOtp.authTag": encrypted.authTag,
      "deliveryOtp.expiresAt": new Date(now.getTime() + DELIVERY_OTP_TTL_MS),
      "deliveryOtp.sentAt": now,
      "deliveryOtp.verifiedAt": null,
      "deliveryOtp.attempts": 0,
      "deliveryOtp.isVerified": false,
      "deliveryOtp.generation": 1,
    },
  };
};

const regenerateDeliveryOtp = async (order) => {
  const nextGeneration = Number(order.deliveryOtp?.generation || 0) + 1;
  const generated = createDeliveryOtpPayload();
  generated.fields["deliveryOtp.generation"] = nextGeneration;

  const updated = await Order.findOneAndUpdate(
    {
      _id: order._id,
      status: "Out for Delivery",
      "deliveryOtp.isVerified": { $ne: true },
      $or: [
        { "deliveryOtp.expiresAt": { $lte: new Date() } },
        { "deliveryOtp.expiresAt": null },
        { "deliveryOtp.hash": { $exists: false } },
        { "deliveryOtp.hash": "" },
      ],
    },
    { $set: generated.fields },
    { new: true, runValidators: true }
  ).select(
    "+deliveryOtp.hash +deliveryOtp.encryptedValue +deliveryOtp.iv +deliveryOtp.authTag"
  );

  return updated;
};

const removePrivateDeliveryOtpFields = (orderObject) => {
  if (!orderObject?.deliveryOtp) return orderObject;

  delete orderObject.deliveryOtp.hash;
  delete orderObject.deliveryOtp.encryptedValue;
  delete orderObject.deliveryOtp.iv;
  delete orderObject.deliveryOtp.authTag;

  return orderObject;
};


/* =========================================================
   SAVE ORDER
========================================================= */

export const saveOrder = async (req, res) => {

  try {
    /* =====================================================
       1. AUTHENTICATION
    ===================================================== */

    if (!req.user?._id) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }

    /* =====================================================
       2. BASIC REQUEST VALIDATION
    ===================================================== */

    if (!Array.isArray(req.body?.items) || req.body.items.length === 0) {
      return res.status(400).json({
        success: false,
        message: "At least one product is required",
      });
    }

    if (!req.body?.deliveryAddress?.address) {
      return res.status(400).json({
        success: false,
        message: "Delivery address is required",
      });
    }

    /* =====================================================
       3. DELIVERY ADDRESS
    ===================================================== */

    const address = req.body.deliveryAddress.address;

    const postalCode = String(address.postalCode || "").trim();

    if (!/^[1-9][0-9]{5}$/.test(postalCode)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_PINCODE",
        message: "Please enter a valid 6-digit PIN code",
      });
    }

    /*
     * Customer map location is optional for backward compatibility
     * with older clients, but when supplied both coordinates must
     * be valid. Store numeric latitude/longitude, not raw strings.
     */
    const locationInput = req.body.deliveryAddress.location || {};

    if (
      typeof locationInput !== "object" ||
      Array.isArray(locationInput)
    ) {
      return res.status(400).json({
        success: false,
        code: "INVALID_DELIVERY_LOCATION",
        message: "Delivery location must be a valid object",
      });
    }

    const hasLatitude =
      locationInput.latitude !== undefined &&
      locationInput.latitude !== null &&
      String(locationInput.latitude).trim() !== "";

    const hasLongitude =
      locationInput.longitude !== undefined &&
      locationInput.longitude !== null &&
      String(locationInput.longitude).trim() !== "";

    if (hasLatitude !== hasLongitude) {
      return res.status(400).json({
        success: false,
        code: "INCOMPLETE_DELIVERY_COORDINATES",
        message: "Both latitude and longitude are required",
      });
    }

    const deliveryLocation = {
      formattedAddress: String(locationInput.formattedAddress || "").trim(),
      googlePlaceId: String(locationInput.googlePlaceId || "").trim(),
      plusCode: String(locationInput.plusCode || "").trim(),
      mapUrl: String(locationInput.mapUrl || "").trim(),
    };

    if (hasLatitude && hasLongitude) {
      const latitude = Number(locationInput.latitude);
      const longitude = Number(locationInput.longitude);

      if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180 ||
        (latitude === 0 && longitude === 0)
      ) {
        return res.status(400).json({
          success: false,
          code: "INVALID_DELIVERY_COORDINATES",
          message: "Please select a valid delivery location on the map",
        });
      }

      deliveryLocation.latitude = latitude;
      deliveryLocation.longitude = longitude;
    }

    /* =====================================================
       4. CUSTOMER
    ===================================================== */

    const customer = req.body.deliveryAddress.customer || {};

    const fullname =
      customer.fullName ||
      req.body.fullname ||
      `${req.user.firstName || ""} ${req.user.lastName || ""}`.trim();

    const email = customer.email || req.body.email || req.user.email;

    const phone = customer.phone || req.body.phone || req.user.phone;

    if (!fullname) {
      return res.status(400).json({
        success: false,
        message: "Customer name is required",
      });
    }

    if (!email) {
      return res.status(400).json({
        success: false,
        message: "Customer email is required",
      });
    }

    if (!phone) {
      return res.status(400).json({
        success: false,
        message: "Customer phone is required",
      });
    }

    /* =====================================================
       5. PAYMENT METHOD
    ===================================================== */

    const paymentMethod = req.body.paymentMethod || "COD";

    if (!["COD", "Razorpay"].includes(paymentMethod)) {
      return res.status(400).json({
        success: false,
        message: "Invalid payment method",
      });
    }

    /* =====================================================
       6. PREPARE ORDER ITEMS
    ===================================================== */

    const formattedItems = [];

    let subtotal = 0;
    let totalTax = 0;
    let totalShipping = 0;

    /* =====================================================
       7. PRODUCT VALIDATION
    ===================================================== */

    for (const item of req.body.items) {
      const productId = item.productId;

      const quantity = Number(item.quantity);

      const variantSku = String(item.variantSku || "").trim();

      /* -----------------------------------------------
         Product ID
      ------------------------------------------------ */

      if (!productId || !mongoose.Types.ObjectId.isValid(productId)) {
        return res.status(400).json({
          success: false,
          message: "Invalid product ID",
        });
      }

      /* -----------------------------------------------
         Quantity
      ------------------------------------------------ */

      if (!Number.isInteger(quantity) || quantity <= 0) {
        return res.status(400).json({
          success: false,
          message: `Invalid quantity for product ${productId}`,
        });
      }

      /* -----------------------------------------------
         Variant
      ------------------------------------------------ */

      if (!variantSku) {
        return res.status(400).json({
          success: false,
          message: "Variant SKU is required for every product",
        });
      }

      /* -----------------------------------------------
         Get Product
      ------------------------------------------------ */

      const product = await Product.findOne({
        _id: productId,
        isDeleted: false,
        isActive: true,
        status: "approved",
      });

      if (!product) {
        return res.status(404).json({
          success: false,
          message: `Product not found: ${productId}`,
        });
      }

      /* =================================================
         8. PRODUCT PIN SERVICEABILITY
      ================================================= */

      const allowedPincodes = product.shipping?.serviceablePincodes || [];

      /*
        EMPTY ARRAY
        = Product can be delivered everywhere
      */

      if (allowedPincodes.length > 0) {
        const serviceable = allowedPincodes.some(
          (pin) => String(pin).trim() === postalCode,
        );

        if (!serviceable) {
          return res.status(400).json({
            success: false,

            code: "PINCODE_NOT_SERVICEABLE",

            productId: product._id,

            productName: product.title,

            postalCode,

            message: `${product.title} cannot be delivered to PIN code ${postalCode}`,
          });
        }
      }

      /* =================================================
         9. FIND VARIANT
      ================================================= */

      const variant = product.variants?.find(
        (v) => String(v.sku).trim() === variantSku && v.isActive !== false,
      );

      if (!variant) {
        return res.status(400).json({
          success: false,
          message: `Variant ${variantSku} not found for ${product.title}`,
        });
      }

      /* =================================================
         10. WAREHOUSE STOCK
         Availability is checked against WarehouseInventory
         after all order items have been validated.
      ================================================= */

      /* =================================================
         11. QUANTITY LIMIT
      ================================================= */

      const minimumQuantity = Number(product.minimumOrderQuantity || 1);

      const maximumQuantity = Number(product.maximumOrderQuantity || 10);

      if (quantity < minimumQuantity) {
        return res.status(400).json({
          success: false,

          message: `Minimum quantity for ${product.title} is ${minimumQuantity}`,
        });
      }

      if (quantity > maximumQuantity) {
        return res.status(400).json({
          success: false,

          message: `Maximum quantity for ${product.title} is ${maximumQuantity}`,
        });
      }

/* =================================================
   12. FINAL SELLING PRICE FROM DATABASE
================================================= */

/*
 * IMPORTANT:
 *
 * variant.price is already the FINAL SELLING PRICE.
 *
 * Product/seller/variant offers are applied earlier
 * when the product is created/updated.
 *
 * Therefore saveOrder MUST NOT apply any product
 * discount again.
 *
 * Example:
 *
 * Original Price: ₹599
 * Offer: 30%
 * variant.price: ₹419
 *
 * Order price must remain ₹419.
 *
 * DO NOT calculate:
 *
 * ₹419 - 30%
 *
 * because that would double-discount the product.
 */

const price = Number(variant.price || 0);

if (!Number.isFinite(price) || price < 0) {
  return res.status(400).json({
    success: false,
    message: `Invalid price for ${product.title}`,
  });
}

const itemSubtotal = price * quantity;

/*
 * Product discount is already included in variant.price.
 *
 * Keep this field only for order/history information.
 * It must NEVER be subtracted from itemSubtotal again.
 */
const originalPrice = Number(
  variant.originalPrice || variant.price || 0
);

const productDiscount = Math.max(
  0,
  (originalPrice - price) * quantity
);

/*
 * FINAL ITEM SUBTOTAL
 *
 * This is the actual amount customer pays for the
 * product before tax/coupon/shipping.
 */
const finalItemSubtotal = itemSubtotal;
      /* =================================================
   TAX
================================================= */

      // IMPORTANT:
      // Tax is calculated AFTER product discount.
      //
      // Example:
      // ₹509 - 15% discount = ₹432.65
      // ₹432.65 × 18% tax = ₹77.88

      const taxRate = Number(variant.tax || 0);

      const itemTax = (finalItemSubtotal * taxRate) / 100;
      /* =================================================
         15. SHIPPING
      ================================================= */

      let shippingCharge = 0;

      if (product.shipping?.freeShipping !== true) {
        shippingCharge = Number(product.shipping?.shippingCharge || 0);
      }

      /* =================================================
         16. ORDER ITEM
      ================================================= */

      formattedItems.push({
        productId: product._id,

        sellerId: product.seller,

        title: product.title,

        image:
          variant.images?.[0] ||
          product.media?.thumbnail ||
          product.media?.images?.[0] ||
          "",

        price,

        quantity,

        variantSku: variant.sku,

        tax: itemTax,

        discount: productDiscount,

        total: finalItemSubtotal + itemTax,
      });

      subtotal += finalItemSubtotal;

      totalTax += itemTax;

      totalShipping += shippingCharge;
    }

    /* =====================================================
       17. ROUND VALUES
    ===================================================== */

    subtotal = Math.round(subtotal * 100) / 100;

    totalTax = Math.round(totalTax * 100) / 100;

    totalShipping = Math.round(totalShipping * 100) / 100;

    /* =====================================================
       18. COUPON
    ===================================================== */

    let couponCode = "";
    let couponDiscount = 0;
    let couponType = "";

    if (req.body.couponCode) {
      couponCode = String(req.body.couponCode).trim().toUpperCase();

      const coupon = await Coupon.findOne({
        code: couponCode,
        isActive: true,
      });

      if (!coupon) {
        return res.status(400).json({
          success: false,
          message: "Invalid coupon",
        });
      }

      /* -----------------------------------------------
         Expiry
      ------------------------------------------------ */

      if (coupon.expiryDate && new Date(coupon.expiryDate) < new Date()) {
        return res.status(400).json({
          success: false,
          message: "Coupon expired",
        });
      }

      /* -----------------------------------------------
         Minimum order
      ------------------------------------------------ */

      if (subtotal < Number(coupon.minOrderAmount || 0)) {
        return res.status(400).json({
          success: false,

          message: `Minimum order ₹${coupon.minOrderAmount} required`,
        });
      }

      /* -----------------------------------------------
         Already used
      ------------------------------------------------ */

      if (
        Array.isArray(coupon.usedBy) &&
        coupon.usedBy.some((id) => id.toString() === req.user._id.toString())
      ) {
        return res.status(400).json({
          success: false,
          message: "Coupon already used",
        });
      }

      /* -----------------------------------------------
         Discount
      ------------------------------------------------ */

      if (coupon.discountType === "PERCENTAGE") {
        couponDiscount = (subtotal * Number(coupon.discountValue || 0)) / 100;

        if (Number(coupon.maxDiscount || 0) > 0) {
          couponDiscount = Math.min(couponDiscount, Number(coupon.maxDiscount));
        }
      } else {
        couponDiscount = Number(coupon.discountValue || 0);
      }

      couponDiscount = Math.min(couponDiscount, subtotal);

      couponType = coupon.discountType;
    }

    /* =====================================================
       19. FINAL TOTAL
    ===================================================== */

    const finalAmount = Math.max(
      0,

      Math.round((subtotal + totalShipping + totalTax - couponDiscount) * 100) /
        100,
    );

    /* =====================================================
       MARKETPLACE FINANCIAL SNAPSHOT
       Calculate seller earnings and platform commission
       from server-validated order items and coupon discount.
    ===================================================== */

    const marketplaceFinancials = await calculateOrderFinancials({
      items: formattedItems,
      couponDiscount,
    });

    // The financial service must use the same product subtotal
    // that checkout calculated. Stop order creation if values differ.
    if (Math.abs(marketplaceFinancials.subtotal - subtotal) > 0.01) {
      throw new OrderValidationError(
        "Marketplace subtotal does not match checkout subtotal",
        "FINANCIAL_CALCULATION_MISMATCH"
      );
    }

    /* =====================================================
       20. ORDER NUMBER
    ===================================================== */

    const orderNumber = await generateOrderNumber();

    /* =====================================================
       21. CANCELLATION
    ===================================================== */

    const cancelBefore = new Date();

    cancelBefore.setHours(cancelBefore.getHours() + 24);

    /* =====================================================
       22. INITIAL STATUS
    ===================================================== */

    const initialStatus =
      paymentMethod === "Razorpay" ? "Pending Payment" : "Confirmed";

    /* =====================================================
       23. CREATE ORDER
    ===================================================== */

    const order = new Order({
      userId: req.user._id,

      orderNumber,

      fullname,

      email,

      phone,

      deliveryAddress: {
        customer: {
          fullName: customer.fullName || fullname,

          phone: customer.phone || phone,

          alternatePhone: customer.alternatePhone || "",

          email: customer.email || email,
        },

        address: {
          label: address.label || "Home",

          houseNumber: address.houseNumber || "",

          buildingName: address.buildingName || "",

          floor: address.floor || "",

          street: address.street || "",

          addressLine1: address.addressLine1,

          addressLine2: address.addressLine2 || "",

          landmark: address.landmark || "",

          area: address.area,

          village: address.village || "",

          postOffice: address.postOffice || "",

          block: address.block || "",

          city: address.city,

          district: address.district,

          state: address.state,

          postalCode,

          country: address.country || "India",
        },

        location: deliveryLocation,

        preference: req.body.deliveryAddress.preference || {},
      },

      pricing: {
        subtotal,

        shippingCharge: totalShipping,

        tax: totalTax,

        couponCode,

        couponDiscount,

        couponType,

        total: finalAmount,
      },

      marketplace: {
        commissionAmount: marketplaceFinancials.commissionAmount,

        sellerAmount: marketplaceFinancials.sellerAmount,

        platformProfit: marketplaceFinancials.platformProfit,

        sellerBreakdown: marketplaceFinancials.sellerBreakdown,
      },

      payment: {
        method: paymentMethod,

        status: paymentMethod === "Razorpay" ? "Pending" : "Pending",

        gateway: {
          orderId: req.body.razorpayOrderId || "",

          paymentId: req.body.razorpayPaymentId || "",

          signature: req.body.razorpaySignature || "",
        },
      },

      status: initialStatus,

      statusHistory: [
        {
          status: initialStatus,

          date: new Date(),

          updatedBy: req.user._id,

          remark:
            paymentMethod === "Razorpay"
              ? "Order created. Payment pending."
              : "COD order created.",
        },
      ],

      returnDetails: {
        requested: false,

        resolution: "Refund",

        reason: "",

        reasonType: "Other",

        customerComment: "",

        sellerRemark: "",

        adminRemark: "",

        inspectionStatus: "Pending",

        refundAmount: 0,

        images: [],

        videos: [],
      },

      cancellation: {
        allowed: true,

        cancelBefore,

        cancelled: false,

        cancelledAt: null,

        cancelledBy: "",

        reason: "",
      },

      items: formattedItems,
    });

    /* =====================================================
       24. RAZORPAY ORDER
    ===================================================== */

    if (paymentMethod === "Razorpay") {
      if (!razorpay) {
        return res.status(500).json({
          success: false,
          message: "Razorpay is not configured",
        });
      }

      const razorpayOrder = await razorpay.orders.create({
        amount: Math.round(finalAmount * 100),

        currency: "INR",

        receipt: orderNumber,

        notes: {
          orderNumber,

          userId: req.user._id.toString(),
        },
      });

      order.payment.gateway.orderId = razorpayOrder.id;
    }

    /* =====================================================
       25. WAREHOUSE RESERVATION + SAVE ORDER
       Reserve stock and save the order in one MongoDB
       transaction. Physical stock is not deducted here.
    ===================================================== */

    const session = await mongoose.startSession();
    let savedOrder;

    try {
      await session.withTransaction(async () => {
        const reservation = await reserveWarehouseInventory({
          items: formattedItems,
          postalCode,
          session,
        });

        const selectedWarehouse = reservation.warehouse;
        order.warehouse = {
          warehouseId: selectedWarehouse._id,
          name: selectedWarehouse.name || "",
          code: selectedWarehouse.code || "",
          address: selectedWarehouse.address || "",
          latitude: Number(selectedWarehouse.latitude),
          longitude: Number(selectedWarehouse.longitude),
          mapUrl: selectedWarehouse.mapUrl || "",
        };

        const reservedAt = reservation.reservedAt || new Date();
        order.stock.reservationStatus = "reserved";
        order.stock.reservedAt = reservedAt;
        order.stock.reservationExpiresAt =
          paymentMethod === "Razorpay"
            ? new Date(reservedAt.getTime() + 9 * 60 * 1000)
            : null;
        order.stock.deducted = false;
        order.stock.restored = false;
        order.stock.releasedAt = null;
        order.stock.committedAt = null;

        savedOrder = await order.save({ session });
      });
    } finally {
      await session.endSession();
    }

    /* =====================================================
       27. ADMIN IN-APP + ANDROID PUSH NOTIFICATION
       Notification errors must never undo a saved order.
    ===================================================== */
    await notifyAdminsSafely({
      type: "order",
      title: "New order received",
      message: `Order ${savedOrder.orderNumber} was created. Total: ₹${money(savedOrder.pricing?.total)}. Payment: ${savedOrder.payment?.method || "COD"} (${savedOrder.payment?.status || "Pending"}).`,
      orderId: savedOrder._id,
      link: `/admin/orders/${savedOrder._id}`,
    });

    //
    /* =====================================================
       27. EMAIL SELLERS + ADMINS
       Send a new-order email after the order is saved.
       Each seller receives only their own products.
    ===================================================== */
    try {
      const sellerIds = [
        ...new Set(
          formattedItems
            .map((item) => item.sellerId?.toString())
            .filter(Boolean),
        ),
      ];

      const sellerUsers = sellerIds.length
        ? await User.find({
            _id: { $in: sellerIds },
            role: "seller",
          })
            .select("_id firstName lastName email")
            .lean()
        : [];

      const admins = await User.find({ role: "admin" })
        .select("_id firstName lastName email")
        .lean();

      const customerName = fullname;
      const orderTotal = money(savedOrder.pricing?.total);
      const paymentText = savedOrder.payment?.method || "COD";

      /* -----------------------------------------------------
         SELLER EMAILS
      ----------------------------------------------------- */
      await Promise.all(
        sellerUsers
          .filter((seller) => seller.email)
          .map(async (seller) => {
            const sellerItems = formattedItems.filter(
              (item) => item.sellerId?.toString() === seller._id.toString(),
            );

            const sellerSubtotal = sellerItems.reduce(
              (total, item) => total + Number(item.total || 0),
              0,
            );

            const sellerItemsHtml = sellerItems
              .map(
                (item, index) => `
                  <tr>
                    <td style="padding:10px;border-bottom:1px solid #eee;">${index + 1}</td>
                    <td style="padding:10px;border-bottom:1px solid #eee;">${item.title}</td>
                    <td style="padding:10px;border-bottom:1px solid #eee;">${item.variantSku || "-"}</td>
                    <td style="padding:10px;border-bottom:1px solid #eee;text-align:center;">${item.quantity}</td>
                    <td style="padding:10px;border-bottom:1px solid #eee;text-align:right;">₹${money(item.total)}</td>
                  </tr>
                `,
              )
              .join("");

            await sendEmail(
              seller.email,
              `🛒 New Order Received – ${savedOrder.orderNumber}`,
              `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#f4f6fb;font-family:Arial,sans-serif;">
  <div style="max-width:680px;margin:30px auto;background:#fff;border-radius:16px;overflow:hidden;">
    <div style="background:#111827;color:#fff;padding:24px;">
      <h2 style="margin:0;">🛒 New Order Received</h2>
      <p style="margin:8px 0 0;">A customer has placed an order for your product.</p>
    </div>

    <div style="padding:24px;">
      <p>Hello ${getFullName(seller) || "Seller"},</p>
      <p>You have received a new order on Odikart.</p>

      <div style="background:#f9fafb;padding:16px;border-radius:10px;">
        <p><b>Order Number:</b> ${savedOrder.orderNumber}</p>
        <p><b>Customer:</b> ${customerName}</p>
        <p><b>Phone:</b> ${phone}</p>
        <p><b>Payment:</b> ${paymentText}</p>
        <p><b>Order Total:</b> ₹${orderTotal}</p>
        <p><b>Your Items Total:</b> ₹${money(sellerSubtotal)}</p>
      </div>

      <h3 style="margin-top:24px;">Ordered Products</h3>
      <table style="width:100%;border-collapse:collapse;font-size:14px;">
        <thead>
          <tr style="background:#f3f4f6;">
            <th style="padding:10px;text-align:left;">#</th>
            <th style="padding:10px;text-align:left;">Product</th>
            <th style="padding:10px;text-align:left;">SKU</th>
            <th style="padding:10px;text-align:center;">Qty</th>
            <th style="padding:10px;text-align:right;">Total</th>
          </tr>
        </thead>
        <tbody>${sellerItemsHtml}</tbody>
      </table>

      <h3 style="margin-top:24px;">Delivery Address</h3>
      <p>
        ${savedOrder.deliveryAddress?.address?.addressLine1 || ""}<br>
        ${savedOrder.deliveryAddress?.address?.addressLine2 || ""}<br>
        ${savedOrder.deliveryAddress?.address?.area || ""},
        ${savedOrder.deliveryAddress?.address?.city || ""}<br>
        ${savedOrder.deliveryAddress?.address?.district || ""},
        ${savedOrder.deliveryAddress?.address?.state || ""} -
        ${savedOrder.deliveryAddress?.address?.postalCode || ""}
      </p>

      <p style="margin-top:24px;">Please log in to your seller dashboard to process this order.</p>
    </div>
  </div>
</body>
</html>
              `,
            );
          }),
      );

      /* -----------------------------------------------------
         ADMIN EMAILS
      ----------------------------------------------------- */
      await Promise.all(
        admins
          .filter((admin) => admin.email)
          .map(async (admin) => {
            const itemsHtml = formattedItems
              .map(
                (item, index) => `
                  <tr>
                    <td style="padding:10px;border-bottom:1px solid #eee;">${index + 1}</td>
                    <td style="padding:10px;border-bottom:1px solid #eee;">${item.title}</td>
                    <td style="padding:10px;border-bottom:1px solid #eee;">${item.variantSku || "-"}</td>
                    <td style="padding:10px;border-bottom:1px solid #eee;text-align:center;">${item.quantity}</td>
                    <td style="padding:10px;border-bottom:1px solid #eee;text-align:right;">₹${money(item.total)}</td>
                  </tr>
                `,
              )
              .join("");

            await sendEmail(
              admin.email,
              `🛒 New Order Placed – ${savedOrder.orderNumber}`,
              `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#f4f6fb;font-family:Arial,sans-serif;">
  <div style="max-width:680px;margin:30px auto;background:#fff;border-radius:16px;overflow:hidden;">
    <div style="background:#111827;color:#fff;padding:24px;">
      <h2 style="margin:0;">🛒 New Order Placed</h2>
      <p style="margin:8px 0 0;">A new order has been placed on Odikart.</p>
    </div>

    <div style="padding:24px;">
      <p>Hello Admin,</p>
      <p>A customer has successfully created a new order.</p>

      <div style="background:#f9fafb;padding:16px;border-radius:10px;">
        <p><b>Order Number:</b> ${savedOrder.orderNumber}</p>
        <p><b>Customer:</b> ${customerName}</p>
        <p><b>Email:</b> ${email}</p>
        <p><b>Phone:</b> ${phone}</p>
        <p><b>Payment:</b> ${paymentText}</p>
        <p><b>Payment Status:</b> ${savedOrder.payment?.status || "Pending"}</p>
        <p><b>Total:</b> ₹${orderTotal}</p>
      </div>

      <h3 style="margin-top:24px;">Ordered Products</h3>
      <table style="width:100%;border-collapse:collapse;font-size:14px;">
        <thead>
          <tr style="background:#f3f4f6;">
            <th style="padding:10px;text-align:left;">#</th>
            <th style="padding:10px;text-align:left;">Product</th>
            <th style="padding:10px;text-align:left;">SKU</th>
            <th style="padding:10px;text-align:center;">Qty</th>
            <th style="padding:10px;text-align:right;">Total</th>
          </tr>
        </thead>
        <tbody>${itemsHtml}</tbody>
      </table>

      <h3 style="margin-top:24px;">Delivery Address</h3>
      <p>
        ${savedOrder.deliveryAddress?.address?.addressLine1 || ""}<br>
        ${savedOrder.deliveryAddress?.address?.addressLine2 || ""}<br>
        ${savedOrder.deliveryAddress?.address?.area || ""},
        ${savedOrder.deliveryAddress?.address?.city || ""}<br>
        ${savedOrder.deliveryAddress?.address?.district || ""},
        ${savedOrder.deliveryAddress?.address?.state || ""} -
        ${savedOrder.deliveryAddress?.address?.postalCode || ""}
      </p>

      <p style="margin-top:24px;">Please open the admin dashboard to review and process this order.</p>
    </div>
  </div>
</body>
</html>
              `,
            );
          }),
      );
    } catch (emailError) {
      /* Email failure must not undo a successfully saved order. */
    }

    /* =====================================================
       COUPON USAGE IS NOT RECORDED HERE.
       Razorpay orders may remain unpaid or fail and be retried.
       Coupon usage must be recorded idempotently only after the
       payment is authoritatively confirmed (or at the agreed COD
       completion point), in the payment-success workflow.
    ===================================================== */

    /* =====================================================
       29. RESPONSE
    ===================================================== */

    return res.status(201).json({
      success: true,

      message:
        paymentMethod === "Razorpay"
          ? "Order created. Complete payment."
          : "Order placed successfully.",

      order: savedOrder,

      razorpay:
        paymentMethod === "Razorpay"
          ? {
              orderId: savedOrder.payment.gateway.orderId,

              amount: Math.round(finalAmount * 100),

              currency: "INR",
            }
          : null,
    });
  } catch (error) {
    // Warehouse reservation and order save are transactional; an aborted
    // transaction automatically rolls back every reserved inventory row.

    const isWarehouseUnavailable = error.code === "WAREHOUSE_STOCK_UNAVAILABLE";
    return res.status(isWarehouseUnavailable ? 409 : 500).json({
      success: false,
      code: error.code || "ORDER_CREATION_FAILED",
      message: error.message || "Failed to save order",
    });
  }
};

/* =========================================================
   GET ALL ORDERS - ADMIN
========================================================= */

export const getOrders = async (req, res) => {
  try {
    if (req.user?.role !== "admin") {
      return res.status(403).json({
        success: false,
        message: "Admin access only",
      });
    }

    const orders = await Order.find()
      .sort({
        createdAt: -1,
      })
      .populate("userId", "firstName lastName email phone image")
      .populate({
        path: "shipping.courierCompany",
        select:
          "name code logo website trackingUrl customerCareNumber estimatedDeliveryDays supportsCOD supportsReturn supportsInternational",
      })
      .populate(
        "items.productId",
        "title slug images thumbnail brand category",
      );

    return res.status(200).json({
      success: true,

      count: orders.length,

      orders,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

/* =========================================================
   GET USER ORDERS
========================================================= */

export const getUserOrders = async (req, res) => {
  try {
    const userId = req.user._id;

    const orders = await Order.find({
      userId,
    })
      .sort({
        createdAt: -1,
      })
      .populate(
        "items.productId",
        "title slug images thumbnail brand category",
      );

    return res.status(200).json({
      success: true,

      count: orders.length,

      orders,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,

      message: "Failed to fetch user orders",
    });
  }
};

/* =========================================================
   GET SINGLE ORDER
   ========================================================= */

export const getSingleOrder = async (req, res) => {
  try {
    const { id } = req.params;

    console.log("\n========================================");
    console.log("🔎 GET SINGLE ORDER DEBUG");
    console.log("========================================");

    console.log("📌 Requested Order ID:", id);

    console.log("👤 req.user:", {
      id: req.user?._id?.toString(),
      role: req.user?.role,
      email: req.user?.email,
    });

    /* =========================================
       VALIDATE ORDER ID
    ========================================= */

    if (!mongoose.Types.ObjectId.isValid(id)) {
      console.log("❌ Invalid Order ID");

      return res.status(400).json({
        success: false,
        message: "Invalid order ID",
      });
    }

    /* =========================================
       FETCH ORDER
    ========================================= */

    const order = await Order.findById(id)
      .select(
        "+deliveryOtp.hash +deliveryOtp.encryptedValue +deliveryOtp.iv +deliveryOtp.authTag"
      )
      .populate({
        path: "userId",
        select: "firstName lastName email phone image",
      })
      .populate({
        path: "shipping.courier",
        select:
          "name phone photo vehicleType vehicleNumber serviceAreas estimatedDeliveryMinutes verificationStatus status isActive currentLocation locationUpdatedAt isLocationSharing rating totalDeliveries successfulDeliveries showPhoneToCustomer",
      })
      .populate({
        path: "shipping.courierCompany",
        select:
          "name code logo website trackingUrl customerCareNumber estimatedDeliveryDays supportsCOD supportsReturn supportsInternational",
      })
      .populate({
        path: "items.productId",
        select:
          "title slug images thumbnail brand category variants",
      });

    console.log("📦 Order found:", !!order);

    /* =========================================
       ORDER NOT FOUND
    ========================================= */

    if (!order) {
      console.log("❌ Order not found");

      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    /* =========================================
       USER INFORMATION
    ========================================= */

    const userId = req.user._id.toString();
    const role = req.user.role;

    /*
      Because userId is populated above, support both:

      order.userId._id
      OR
      order.userId
    */

    const orderOwnerId = order.userId?._id
      ? order.userId._id.toString()
      : order.userId?.toString();

    console.log("📦 ORDER DEBUG:");
    console.log({
      orderId: order._id?.toString(),
      orderUserId: orderOwnerId,
      loggedInUserId: userId,
      role,
      orderNumber: order.orderNumber,
    });

    console.log("🔐 AUTHORIZATION CHECK");
    console.log("Logged User ID:", userId);
    console.log("Logged User Role:", role);
    console.log("Order Owner ID:", orderOwnerId);

    /* =========================================
       FIND SELLER ITEMS
    ========================================= */

    const sellerItems = Array.isArray(order.items)
      ? order.items.filter(
          (item) =>
            item.sellerId?.toString() === userId
        )
      : [];

    console.log("🏪 SELLER ITEMS CHECK");
    console.log("Seller Items Found:", sellerItems.length);

    /* =========================================
       ADMIN
       Admin can see the complete order.
    ========================================= */

    if (role === "admin") {
      console.log("✅ ADMIN ACCESS GRANTED");

      const adminOrder = removePrivateDeliveryOtpFields(order.toObject());

      return res.status(200).json({
        success: true,
        order: adminOrder,
      });
    }

    /* =========================================
       CUSTOMER
       Anyone who actually placed this order
       can see the complete order.

       IMPORTANT:
       This check happens regardless of role.

       So a seller who buys something as a
       customer can still see their own order.
    ========================================= */

    const isOrderCustomer =
      orderOwnerId === userId;

    console.log("👤 CUSTOMER CHECK");
    console.log("Is Order Customer:", isOrderCustomer);

    if (isOrderCustomer) {
      console.log("✅ CUSTOMER ACCESS GRANTED");

      let customerOrder = order;
      let latestOtp = null;

      if (order.status === "Out for Delivery" && order.deliveryOtp?.isVerified !== true) {
        const expired =
          !order.deliveryOtp?.expiresAt ||
          new Date(order.deliveryOtp.expiresAt).getTime() <= Date.now();

        if (expired) {
          const regenerated = await regenerateDeliveryOtp(order);
          if (regenerated) customerOrder = regenerated;
          else {
            customerOrder = await Order.findById(id).select(
              "+deliveryOtp.hash +deliveryOtp.encryptedValue +deliveryOtp.iv +deliveryOtp.authTag"
            );
          }
        }

        if (customerOrder?.deliveryOtp?.expiresAt &&
            new Date(customerOrder.deliveryOtp.expiresAt).getTime() > Date.now()) {
          latestOtp = decryptDeliveryOtp(customerOrder.deliveryOtp);
        }
      }

      const customerOrderObject = customerOrder.toObject();
      removePrivateDeliveryOtpFields(customerOrderObject);

      if (customerOrderObject.deliveryOtp) {
        customerOrderObject.deliveryOtp.code = latestOtp;
        customerOrderObject.deliveryOtp.expiresInSeconds = latestOtp
          ? Math.max(
              0,
              Math.ceil(
                (new Date(customerOrder.deliveryOtp.expiresAt).getTime() - Date.now()) / 1000
              )
            )
          : 0;
      }

      return res.status(200).json({
        success: true,
        order: customerOrderObject,
      });
    }

    /* =========================================
       SELLER
       Seller can only see the items belonging
       to that seller.

       This prevents Seller A from seeing
       Seller B's products.
    ========================================= */

    const isOrderSeller =
      sellerItems.length > 0;

    console.log("🏪 SELLER CHECK");
    console.log("Is Order Seller:", isOrderSeller);

    if (isOrderSeller) {
      const sellerTotal = sellerItems.reduce(
        (total, item) =>
          total +
          Number(item.price || 0) *
            Number(item.quantity || 0),
        0
      );

      const sellerOrder = {
        ...removePrivateDeliveryOtpFields(order.toObject()),

        // Only this seller's products
        items: sellerItems,

        // Seller-specific total
        sellerTotal: money(sellerTotal),
      };

      console.log(
        "💰 Seller Total:",
        money(sellerTotal)
      );

      console.log(
        "✅ SELLER ACCESS GRANTED"
      );

      return res.status(200).json({
        success: true,
        order: sellerOrder,
      });
    }

    /* =========================================
       ACCESS DENIED
    ========================================= */

    console.log(
      "❌ FINAL ACCESS DENIED"
    );

    return res.status(403).json({
      success: false,
      message: "Access denied",
    });

  } catch (error) {
    console.error(
      "❌ GET SINGLE ORDER ERROR:",
      error
    );

    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};


/* =========================================================
   TRACK ORDER
========================================================= */

export const trackOrder = async (req, res) => {
  try {
    const orderNumber = String(req.params.orderNumber || "").trim();

    if (!orderNumber) {
      return res.status(400).json({
        success: false,

        message: "Odikart order number is required",
      });
    }

    const order = await Order.findOne({
      orderNumber,
    })
      .populate(
        "shipping.courier",
        "name phone photo vehicleType vehicleNumber serviceAreas estimatedDeliveryMinutes verificationStatus status isActive currentLocation locationUpdatedAt isLocationSharing rating totalDeliveries successfulDeliveries showPhoneToCustomer",
      )
      .populate({
        path: "shipping.courierCompany",
        select:
          "name code logo website trackingUrl customerCareNumber estimatedDeliveryDays supportsCOD supportsReturn supportsInternational",
      })
      .populate("items.productId", "title images thumbnail");

    if (!order) {
      return res.status(404).json({
        success: false,

        message: "Order not found",
      });
    }

    const publicOrder = removePrivateDeliveryOtpFields(order.toObject());

    return res.status(200).json({
      success: true,
      order: publicOrder,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,

      message: "Server error",
    });
  }
};

/* =========================================================
   CANCEL ORDER
========================================================= */

export const cancelOrder = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);

    if (!order) {
      return res.status(404).json({
        success: false,

        message: "Order not found",
      });
    }

    /* =====================================================
       AUTHORIZATION
    ===================================================== */

    if (
      order.userId.toString() !== req.user._id.toString() &&
      req.user.role !== "admin"
    ) {
      return res.status(403).json({
        success: false,

        message: "Not authorized",
      });
    }

    /* =====================================================
       ALREADY CANCELLED
    ===================================================== */

    if (
      order.cancelled ||
      order.cancellation?.cancelled ||
      order.status === "Cancelled"
    ) {
      return res.status(400).json({
        success: false,

        message: "Order already cancelled",
      });
    }

    /* =====================================================
       STATUS CHECK
    ===================================================== */

    if (!CANCELLABLE_STATUSES.includes(order.status)) {
      return res.status(400).json({
        success: false,

        message: `Order cannot be cancelled after "${order.status}".`,
      });
    }

    /* =====================================================
       CANCELLATION TIME
    ===================================================== */

    if (
      order.cancellation?.cancelBefore &&
      new Date() > order.cancellation.cancelBefore
    ) {
      return res.status(400).json({
        success: false,

        message: `Cancellation was allowed only until ${order.cancellation.cancelBefore.toLocaleString(
          "en-IN",
        )}`,
      });
    }

    /* =====================================================
       RAZORPAY REFUND
       - Check Razorpay before creating a refund.
       - Never create a duplicate for a payment already refunded.
       - Continue cancellation when an existing refund is found.
    ===================================================== */

    let refundCreated = false;
    let refundHandled = false;
    let refundStatus = "Not Required";
    let refundAmountRupees = 0;

    const paymentMethod = String(order.payment?.method || "")
      .trim()
      .toLowerCase();

    const razorpayPaymentId = String(
      order.payment?.gateway?.paymentId || "",
    ).trim();

    if (paymentMethod === "razorpay" && razorpayPaymentId) {
      if (
        !razorpay?.payments?.fetch ||
        !razorpay?.payments?.fetchMultipleRefund ||
        !razorpay?.payments?.refund
      ) {
        return res.status(500).json({
          success: false,
          message: "Razorpay is not configured correctly",
        });
      }

      try {
        console.log("\\n========== ODikart REFUND DEBUG ==========");
        console.log("Order ID:", order._id.toString());
        console.log("Order Number:", order.orderNumber);
        console.log("Razorpay Payment ID:", razorpayPaymentId);

        // Fetch the authoritative payment state from Razorpay.
        const payment = await razorpay.payments.fetch(razorpayPaymentId);
        const paymentAmountPaise = Number(payment?.amount || 0);
        const amountRefundedPaise = Number(payment?.amount_refunded || 0);
        const orderAmountPaise = Math.round(
          Number(order.pricing?.total || 0) * 100,
        );

        if (
          !Number.isFinite(paymentAmountPaise) ||
          paymentAmountPaise <= 0 ||
          !Number.isFinite(amountRefundedPaise) ||
          !Number.isFinite(orderAmountPaise) ||
          orderAmountPaise <= 0
        ) {
          throw new Error("Razorpay returned an invalid payment/refund amount");
        }

        console.log("Payment status:", payment.status);
        console.log("Payment amount (paise):", paymentAmountPaise);
        console.log("Amount refunded (paise):", amountRefundedPaise);
        console.log("Order amount (paise):", orderAmountPaise);

        if (payment.status !== "captured" && payment.status !== "refunded") {
          return res.status(400).json({
            success: false,
            refundFailed: true,
            message: `Payment is not captured. Current Razorpay status: ${payment.status}`,
          });
        }

        // List existing refunds to detect pending and processed refunds.
        const refundResponse =
          await razorpay.payments.fetchMultipleRefund(razorpayPaymentId, {
            count: 100,
          });

        const existingRefunds = Array.isArray(refundResponse?.items)
          ? refundResponse.items
          : [];

        const pendingRefunds = existingRefunds.filter(
          (item) => item?.status === "pending",
        );

        const processedRefunds = existingRefunds.filter(
          (item) => item?.status === "processed",
        );

        const latestProcessedRefund =
          processedRefunds.length > 0
            ? [...processedRefunds].sort(
                (a, b) =>
                  Number(b.created_at || 0) - Number(a.created_at || 0),
              )[0]
            : null;

        const latestPendingRefund =
          pendingRefunds.length > 0
            ? [...pendingRefunds].sort(
                (a, b) =>
                  Number(b.created_at || 0) - Number(a.created_at || 0),
              )[0]
            : null;

        if (!order.payment) order.payment = {};
        if (!order.refund) order.refund = {};

        // Razorpay's amount_refunded is in paise and reflects processed refunds.
        const remainingOrderAmountPaise = Math.max(
          0,
          orderAmountPaise - amountRefundedPaise,
        );

        if (latestPendingRefund) {
          refundHandled = true;
          refundStatus = "Processing";
          refundAmountRupees =
            Number(latestPendingRefund.amount || 0) / 100;

          order.refund.refundId =
            latestPendingRefund.id || order.refund.refundId || "";
          order.refund.status = "Processing";
          order.refund.amount =
            refundAmountRupees || Number(order.refund.amount || 0);

          console.log(
            "REFUND DEBUG: A pending refund already exists. No duplicate refund created.",
            latestPendingRefund.id,
          );
        } else if (
          amountRefundedPaise >= orderAmountPaise ||
          (payment.status === "refunded" &&
            amountRefundedPaise >= paymentAmountPaise)
        ) {
          refundHandled = true;
          refundStatus = "Completed";
          refundAmountRupees = orderAmountPaise / 100;

          order.payment.status = "Refunded";
          order.refund.refundId =
            latestProcessedRefund?.id || order.refund.refundId || "";
          order.refund.status = "Completed";
          order.refund.amount = refundAmountRupees;
          order.refund.refundedAt = latestProcessedRefund?.created_at
            ? new Date(Number(latestProcessedRefund.created_at) * 1000)
            : order.refund.refundedAt || new Date();

          console.log(
            "REFUND DEBUG: Already fully refunded. No new refund.",
          );
        } else {
          if (payment.status !== "captured") {
            return res.status(400).json({
              success: false,
              refundFailed: true,
              message: "Only a captured payment can be refunded.",
            });
          }

          if (remainingOrderAmountPaise <= 0) {
            refundHandled = true;
            refundStatus = "Completed";
            refundAmountRupees = orderAmountPaise / 100;
            order.payment.status = "Refunded";
            order.refund.status = "Completed";
            order.refund.amount = refundAmountRupees;
          } else {
            // Never refund more than the amount actually captured.
            const refundableAmountPaise = Math.min(
              remainingOrderAmountPaise,
              Math.max(0, paymentAmountPaise - amountRefundedPaise),
            );

            if (refundableAmountPaise <= 0) {
              throw new Error(
                "No refundable balance is available for this payment",
              );
            }

            const refund = await razorpay.payments.refund(
              razorpayPaymentId,
              {
                amount: refundableAmountPaise,
              },
            );

            refundCreated = true;
            refundHandled = true;
            refundAmountRupees = refundableAmountPaise / 100;

            const isProcessed = refund?.status === "processed";
            refundStatus = isProcessed ? "Completed" : "Processing";

            order.refund.refundId = refund?.id || "";
            order.refund.status = isProcessed ? "Completed" : "Processing";
            order.refund.amount = refundAmountRupees;

            if (isProcessed) {
              order.payment.status = "Refunded";
              order.refund.refundedAt = new Date();
            }

            console.log("REFUND DEBUG: Refund API response:", {
              id: refund?.id,
              status: refund?.status,
              amount: refund?.amount,
            });
          }
        }

        console.log("Refund handled:", refundHandled);
        console.log("Refund status:", refundStatus);
        console.log("Refund amount (INR):", refundAmountRupees);
        console.log("==========================================\\n");
      } catch (refundError) {
        console.error("ODikart RAZORPAY REFUND ERROR:", {
          message: refundError?.message,
          description:
            refundError?.error?.description ||
            refundError?.description ||
            null,
          paymentId: razorpayPaymentId,
          orderId: order._id.toString(),
        });

        const description =
          refundError?.error?.description ||
          refundError?.description ||
          refundError?.message ||
          "Razorpay refund status could not be verified";

        return res.status(400).json({
          success: false,
          refundFailed: true,
          message: `Refund could not be verified or processed: ${description}`,
        });
      }
    }

    /* =====================================================
       RELEASE INVENTORY
       New warehouse orders release reservedStock. Legacy orders
       without a warehouse reservation retain the old restoration
       behaviour so historical orders remain cancellable.
    ===================================================== */

    const now = new Date();
    const stockAlreadyRestored = order.stock?.restored === true;

    if (!stockAlreadyRestored) {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          if (order.stock?.reservationStatus === "reserved") {
            await releaseWarehouseReservation({ order, session });
            order.stock.reservationStatus = "released";
            order.stock.releasedAt = now;
            order.stock.deducted = false;
          } else if (
            !order.stock?.reservationStatus ||
            order.stock?.reservationStatus === "not_reserved"
          ) {
            // Backward compatibility: older orders deducted Product variant stock
            // at checkout and may not have persisted stock.deducted reliably.
            for (const item of order.items || []) {
              const quantity = Number(item.quantity || 0);
              if (!item.productId || quantity <= 0) continue;
              const result = await Product.updateOne(
                { _id: item.productId, "variants.sku": item.variantSku },
                { $inc: { "variants.$.stock": quantity, "variants.$.sold": -quantity } },
                { session },
              );
              if (result.matchedCount !== 1 || result.modifiedCount !== 1) {
                throw new Error(`Legacy stock restoration failed for ${item.title} (${item.variantSku})`);
              }
            }
            order.stock.restored = true;
            order.stock.restoredAt = now;
          } else if (order.stock?.reservationStatus === "committed") {
            throw new Error("Delivered/committed warehouse stock cannot be released by cancellation.");
          }

          order.cancelled = true;
          order.cancelledAt = now;
          order.cancelledBy = req.user.role;
          order.status = "Cancelled";
          if (!order.cancellation) order.cancellation = {};
          order.cancellation.allowed = true;
          order.cancellation.cancelled = true;
          order.cancellation.cancelledAt = now;

          if (order.stock?.reservationStatus === "released") {
            order.stock.restored = true;
            order.stock.restoredAt = now;
          }

          appendStatusHistory(order, "Cancelled", req.user._id, "Order cancelled by customer/admin");
          await order.save({ session, validateBeforeSave: false });
        });
      } catch (stockError) {
        console.error("ORDER INVENTORY RELEASE ERROR:", stockError);
        return res.status(500).json({
          success: false,
          stockRestorationFailed: true,
          message: stockError.message || "Inventory release failed. Please contact support.",
        });
      } finally {
        await session.endSession();
      }
    } else {
      return res.status(400).json({ success: false, message: "Order inventory was already restored." });
    }

    /* =====================================================
       WEBSITE / IN-APP CANCELLATION NOTIFICATION
    ===================================================== */

    try {
      // console.log("🚨🚨 ORDER NOTIFICATION BLOCK REACHED 🚨🚨");

      // console.log({
      //   orderId: order._id?.toString(),
      //   orderNumber: order.orderNumber,
      //   orderUserId: order.userId?.toString(),
      //   newStatus: status,
      // });
      await createOrderNotification({
        userId: order.userId,
        orderId: order._id,
        title: "Order Cancelled ❌",
        message: `Your order ${order.orderNumber} has been cancelled successfully.`,
        link: `/orders/${order._id}`,
      });
    } catch (notificationError) {
      console.error(
        "Website cancellation notification failed:",
        notificationError,
      );
    }

    /* =====================================================
       EMAIL
    ===================================================== */

    try {
      await sendEmail(
        order.email,
        "❌ Order Cancelled – Odikart",
        `
<!DOCTYPE html>
<html>
<body style="
margin:0;
padding:0;
background:#f4f6fb;
font-family:Arial,sans-serif;
">

<div style="
max-width:620px;
margin:30px auto;
background:white;
border-radius:16px;
overflow:hidden;
">

<div style="
background:linear-gradient(135deg,#ef4444,#dc2626);
padding:30px 20px;
text-align:center;
color:white;
">

<img
src="${ODiKART_LOGO}"
alt="Odikart Logo"
width="90"
style="
display:block;
margin:0 auto 15px;
border-radius:14px;
background:white;
padding:6px;
"
/>

<h1 style="color:white;">
❌ Order Cancelled
</h1>

<p>
Your order has been cancelled successfully.
</p>

</div>

<div style="padding:25px;">

<h2>
Hi ${order.fullname},
</h2>

<p>
Your order has been cancelled successfully.
</p>

<div style="
background:#f9fafb;
padding:18px;
border-radius:10px;
">

<p>
<b>Order Number:</b>
${order.orderNumber}
</p>

<p>
<b>Order ID:</b>
${order._id}
</p>

<p>
<b>Amount:</b>
₹${order.pricing.total}
</p>

<p>
<b>Payment:</b>
${order.payment.method}
(${order.payment.status})
</p>

</div>

${
  refundHandled
    ? `
<div style="
background:#ecfdf5;
padding:15px;
margin-top:20px;
border-radius:10px;
color:#065f46;
">

💰 Refund of ₹${money(refundAmountRupees || order.refund?.amount || order.pricing.total)}
has been ${refundStatus === "Completed" ? "processed" : "initiated"}.

<br>

⏳ Expected refund time:
5–7 business days.

</div>
`
    : `
<div style="
background:#f8fafc;
padding:15px;
margin-top:20px;
border-radius:10px;
">

ℹ️ No online payment refund
is required for this order.

</div>
`
}

<h3>
🛒 Cancelled Items
</h3>

${order.items
  .map(
    (item) => `
<div style="
padding:12px;
border-bottom:1px solid #eee;
">

<b>${item.title}</b>

<br>

SKU:
${item.variantSku}

<br>

Quantity:
${item.quantity}

<br>

Subtotal:
₹${item.total}

</div>
`,
  )
  .join("")}

<div style="
text-align:center;
margin:30px 0;
">

<a
href="${TRACK_ORDER_URL}"
style="
background:#6366f1;
color:white;
padding:12px 24px;
text-decoration:none;
border-radius:8px;
"
>
🔍 Track Orders
</a>

</div>

<p style="text-align:center;">
— <b>Odikart Team</b>
</p>

</div>

</div>

</body>
</html>
`,
      );
    } catch (emailError) {}

    /* =====================================================
       SELLER + ADMIN CANCELLATION EMAILS
       Customer cancellation notification
    ===================================================== */

    let sellerCancellationEmailsSent = 0;
    let adminCancellationEmailsSent = 0;

    try {
      const sellerIds = [
        ...new Set(
          order.items.map((item) => getSellerIdFromItem(item)).filter(Boolean),
        ),
      ];

      const sellerUsers = sellerIds.length
        ? await User.find({
            _id: { $in: sellerIds },
            role: "seller",
          })
            .select("_id firstName lastName email")
            .lean()
        : [];

      const admins = await User.find({
        role: "admin",
      })
        .select("_id firstName lastName email")
        .lean();

      const customerName = order.fullname || "Customer";

      const orderTotal = money(order.pricing?.total || 0);

      const paymentMethod = order.payment?.method || "COD";

      const paymentStatus = order.payment?.status || "Pending";

      /* -----------------------------------------------------
         SELLER CANCELLATION EMAILS
         Each seller receives only their own cancelled items.
      ----------------------------------------------------- */

      await Promise.all(
        sellerUsers
          .filter((seller) => seller.email)
          .map(async (seller) => {
            const sellerItems = order.items.filter(
              (item) => getSellerIdFromItem(item) === seller._id.toString(),
            );

            if (!sellerItems.length) {
              return;
            }

            const sellerTotal = money(
              sellerItems.reduce(
                (total, item) => total + Number(item.total || 0),
                0,
              ),
            );

            const sellerItemsHtml = sellerItems
              .map(
                (item, index) => `
                  <tr>
                    <td style="padding:10px;border-bottom:1px solid #eee;">
                      ${index + 1}
                    </td>
                    <td style="padding:10px;border-bottom:1px solid #eee;">
                      ${item.title || "Product"}
                    </td>
                    <td style="padding:10px;border-bottom:1px solid #eee;">
                      ${item.variantSku || "-"}
                    </td>
                    <td style="padding:10px;border-bottom:1px solid #eee;text-align:center;">
                      ${item.quantity || 0}
                    </td>
                    <td style="padding:10px;border-bottom:1px solid #eee;text-align:right;">
                      ₹${money(item.total || 0)}
                    </td>
                  </tr>
                `,
              )
              .join("");

            await sendEmail(
              seller.email,
              `❌ Order Cancelled – ${order.orderNumber}`,
              `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#f4f6fb;font-family:Arial,sans-serif;">
<div style="max-width:680px;margin:30px auto;background:#fff;border-radius:16px;overflow:hidden;">

<div style="background:linear-gradient(135deg,#ef4444,#dc2626);padding:28px 20px;text-align:center;color:#fff;">
<img
  src="${ODiKART_LOGO}"
  alt="Odikart Logo"
  width="90"
  style="display:block;margin:0 auto 15px;border-radius:14px;background:#fff;padding:6px;"
/>
<h1 style="margin:0;color:#fff;">❌ Order Cancelled</h1>
<p style="margin:8px 0 0;">A customer has cancelled an order containing your product.</p>
</div>

<div style="padding:25px;">
<h2>Hello ${getFullName(seller) || "Seller"},</h2>

<p style="color:#4b5563;line-height:1.6;">
A customer has cancelled an order on Odikart.
The affected products belonging to you are listed below.
</p>

<div style="background:#f9fafb;padding:18px;border-radius:10px;">
<p><b>Order Number:</b> ${order.orderNumber}</p>
<p><b>Customer:</b> ${customerName}</p>
<p><b>Phone:</b> ${order.phone || "-"}</p>
<p><b>Payment:</b> ${paymentMethod}</p>
<p><b>Payment Status:</b> ${paymentStatus}</p>
<p><b>Your Cancelled Items Total:</b> ₹${sellerTotal}</p>
</div>

<h3 style="margin-top:24px;">🛒 Cancelled Products</h3>

<table style="width:100%;border-collapse:collapse;font-size:14px;">
<thead>
<tr style="background:#f3f4f6;">
<th style="padding:10px;text-align:left;">#</th>
<th style="padding:10px;text-align:left;">Product</th>
<th style="padding:10px;text-align:left;">SKU</th>
<th style="padding:10px;text-align:center;">Qty</th>
<th style="padding:10px;text-align:right;">Total</th>
</tr>
</thead>
<tbody>
${sellerItemsHtml}
</tbody>
</table>

<div style="background:#ecfdf5;padding:15px;margin-top:20px;border-radius:10px;color:#065f46;">
<b>📦 Stock Restored</b>
<p style="margin-bottom:0;">
The cancelled quantity has been restored to your product inventory.
</p>
</div>

<div style="text-align:center;margin:30px 0;">
<a
  href="${TRACK_ORDER_URL}"
  style="background:#6366f1;color:white;padding:12px 24px;text-decoration:none;border-radius:8px;"
>
  🔍 View Order
</a>
</div>

<p style="text-align:center;color:#9ca3af;font-size:13px;">
This is an automated email from Odikart.
</p>

</div>
</div>
</body>
</html>
              `,
            );

            sellerCancellationEmailsSent += 1;
          }),
      );

      /* -----------------------------------------------------
         ADMIN CANCELLATION EMAILS
         Each admin receives the complete cancelled order.
      ----------------------------------------------------- */

      const itemsHtml = order.items
        .map(
          (item, index) => `
            <tr>
              <td style="padding:10px;border-bottom:1px solid #eee;">
                ${index + 1}
              </td>
              <td style="padding:10px;border-bottom:1px solid #eee;">
                ${item.title || "Product"}
              </td>
              <td style="padding:10px;border-bottom:1px solid #eee;">
                ${item.variantSku || "-"}
              </td>
              <td style="padding:10px;border-bottom:1px solid #eee;text-align:center;">
                ${item.quantity || 0}
              </td>
              <td style="padding:10px;border-bottom:1px solid #eee;text-align:right;">
                ₹${money(item.total || 0)}
              </td>
            </tr>
          `,
        )
        .join("");

      await Promise.all(
        admins
          .filter((admin) => admin.email)
          .map(async (admin) => {
            await sendEmail(
              admin.email,
              `❌ Order Cancelled – ${order.orderNumber}`,
              `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#f4f6fb;font-family:Arial,sans-serif;">
<div style="max-width:720px;margin:30px auto;background:#fff;border-radius:16px;overflow:hidden;">

<div style="background:linear-gradient(135deg,#ef4444,#dc2626);padding:28px 20px;text-align:center;color:#fff;">
<img
  src="${ODiKART_LOGO}"
  alt="Odikart Logo"
  width="90"
  style="display:block;margin:0 auto 15px;border-radius:14px;background:#fff;padding:6px;"
/>
<h1 style="margin:0;color:#fff;">❌ Order Cancelled</h1>
<p style="margin:8px 0 0;">A customer has cancelled an order on Odikart.</p>
</div>

<div style="padding:25px;">
<h2>Hello ${getFullName(admin) || "Admin"},</h2>

<p style="color:#4b5563;line-height:1.6;">
A customer has cancelled an order. Please review the cancellation in the admin dashboard.
</p>

<div style="background:#f9fafb;padding:18px;border-radius:10px;">
<p><b>Order Number:</b> ${order.orderNumber}</p>
<p><b>Order ID:</b> ${order._id}</p>
<p><b>Customer:</b> ${customerName}</p>
<p><b>Email:</b> ${order.email || "-"}</p>
<p><b>Phone:</b> ${order.phone || "-"}</p>
<p><b>Payment Method:</b> ${paymentMethod}</p>
<p><b>Payment Status:</b> ${paymentStatus}</p>
<p><b>Order Amount:</b> ₹${orderTotal}</p>
<p><b>Cancelled By:</b> ${order.cancelledBy || "user"}</p>
<p><b>Cancelled At:</b> ${new Date(order.cancelledAt || Date.now()).toLocaleString("en-IN")}</p>
</div>

<div style="background:#ecfdf5;padding:15px;margin-top:20px;border-radius:10px;color:#065f46;">
<b>💰 Refund Information</b>
<p style="margin-bottom:0;">
${
  refundHandled
    ? `Refund of ₹${money(refundAmountRupees || order.refund?.amount || orderTotal)} is ${refundStatus === "Completed" ? "processed" : "being processed"}. ${refundStatus === "Completed" ? "" : "Expected refund time: 5–7 business days."}`
    : `No online payment refund was required for this order.`
}
</p>
</div>

<h3 style="margin-top:24px;">🛒 Cancelled Products</h3>

<table style="width:100%;border-collapse:collapse;font-size:14px;">
<thead>
<tr style="background:#f3f4f6;">
<th style="padding:10px;text-align:left;">#</th>
<th style="padding:10px;text-align:left;">Product</th>
<th style="padding:10px;text-align:left;">SKU</th>
<th style="padding:10px;text-align:center;">Qty</th>
<th style="padding:10px;text-align:right;">Total</th>
</tr>
</thead>
<tbody>
${itemsHtml}
</tbody>
</table>

<div style="background:#ecfdf5;padding:15px;margin-top:20px;border-radius:10px;color:#065f46;">
<b>📦 Stock Restored</b>
<p style="margin-bottom:0;">
All cancelled product quantities have been restored to inventory.
</p>
</div>

<h3 style="margin-top:24px;">📍 Delivery Address</h3>

<p style="line-height:1.7;color:#4b5563;">
${order.deliveryAddress?.address?.addressLine1 || ""}<br>
${order.deliveryAddress?.address?.addressLine2 || ""}<br>
${order.deliveryAddress?.address?.area || ""},
${order.deliveryAddress?.address?.city || ""}<br>
${order.deliveryAddress?.address?.district || ""},
${order.deliveryAddress?.address?.state || ""} -
${order.deliveryAddress?.address?.postalCode || ""}
</p>

<div style="text-align:center;margin:30px 0;">
<a
  href="${TRACK_ORDER_URL}"
  style="background:#111827;color:white;padding:12px 24px;text-decoration:none;border-radius:8px;"
>
  🔍 View Order
</a>
</div>

<p style="text-align:center;color:#9ca3af;font-size:13px;">
This is an automated email from Odikart.
</p>

</div>
</div>
</body>
</html>
              `,
            );

            adminCancellationEmailsSent += 1;
          }),
      );
    } catch (notificationError) {
      /* Notification failure must not undo the cancellation. */
    }

    /* =====================================================
       WHATSAPP
    ===================================================== */

    try {
      await sendWhatsApp(
        order.phone,
        `
🛍️ *Odikart*

❌ *ORDER CANCELLED*

Hi *${order.fullname}* 👋

Your order has been cancelled successfully.

━━━━━━━━━━━━━━━━━━━
📦 *ORDER DETAILS*
━━━━━━━━━━━━━━━━━━━

🆔 Order Number:
${order.orderNumber}

🧾 Order ID:
${order._id}

📦 Status:
🔴 Cancelled

💳 Payment:
${order.payment.method}

💵 Payment Status:
${order.payment.status}

━━━━━━━━━━━━━━━━━━━
🛒 *CANCELLED ITEMS*
━━━━━━━━━━━━━━━━━━━

${order.items
  .map(
    (item, index) =>
      `🔹 *${index + 1}. ${item.title}*

SKU: ${item.variantSku}
Qty: ${item.quantity}
Price: ₹${item.price}
Subtotal: ₹${item.total}`,
  )
  .join("\n\n")}

━━━━━━━━━━━━━━━━━━━
💰 *REFUND*
━━━━━━━━━━━━━━━━━━━

${
  refundHandled
    ? `✅ Refund ${refundStatus === "Completed" ? "processed" : "initiated"}.

Refund Amount:
₹${money(refundAmountRupees || order.refund?.amount || order.pricing.total)}

${refundStatus === "Completed" ? "The refund has been processed by Razorpay." : "Expected: 5–7 business days."}`
    : `ℹ️ No online payment refund required.`
}

━━━━━━━━━━━━━━━━━━━
📦 *STOCK*
━━━━━━━━━━━━━━━━━━━

✅ Stock restored successfully.

━━━━━━━━━━━━━━━━━━━
🔍 *TRACK ORDER*
━━━━━━━━━━━━━━━━━━━

${TRACK_ORDER_URL}

━━━━━━━━━━━━━━━━━━━

❤️ Thank you for shopping with *Odikart*
`,
      );
    } catch (whatsappError) {}

    return res.status(200).json({
      success: true,

      message: "Order cancelled successfully",

      order,

      notifications: {
        customerEmail: true,
        customerWhatsApp: true,
        sellerEmailsSent: sellerCancellationEmailsSent,
        adminEmailsSent: adminCancellationEmailsSent,
      },

      refund: {
        created: refundCreated,
        handled: refundHandled,
        amount: refundHandled
          ? money(refundAmountRupees || order.refund?.amount || order.pricing?.total || 0)
          : 0,
        status: refundStatus,
        refundId: order.refund?.refundId || null,
      },

      stock: {
        restored: true,
        restoredItems: stockAlreadyRestored ? 0 : restoredItems.length,
      },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,

      message: error.message || "Order cancellation failed",
    });
  }
};

/* =========================================================
   UPDATE ORDER STATUS
========================================================= */

/* =====================================================
   ADMIN STATUS CORRECTION / ROLLBACK
   Records the correction but does not reverse payment,
   courier, inventory, refund, or delivery side effects.
===================================================== */
export const rollbackOrderStatus = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { status, reason } = req.body || {};
    if (!mongoose.Types.ObjectId.isValid(orderId)) return res.status(400).json({ success: false, message: "Invalid order ID" });
    if (!status || !String(reason || "").trim()) return res.status(400).json({ success: false, message: "Target status and correction reason are required" });
    const order = await Order.findById(orderId);
    if (!order) return res.status(404).json({ success: false, message: "Order not found" });
    if (status === order.status) return res.status(400).json({ success: false, message: "Order is already in that status" });
    const history = Array.isArray(order.statusHistory) ? order.statusHistory : [];
    if (!history.some((entry) => String(entry.status || "") === String(status))) {
      return res.status(400).json({ success: false, message: "You can only restore a status recorded earlier in this order's history" });
    }
    // A status rollback is only safe before inventory/payment side effects.
    // Never rewrite a completed/cancelled order or an order whose warehouse
    // reservation has already been committed/released without reconciliation.
    const reservationState = String(order.stock?.reservationStatus || "");
    const paymentState = String(order.payment?.status || "").toLowerCase();
    if (
      ["Delivered", "Cancelled"].includes(String(status)) ||
      ["Delivered", "Cancelled"].includes(String(order.status)) ||
      ["committed", "released"].includes(reservationState) ||
      ["paid", "refunded", "partially_refunded"].includes(paymentState)
    ) {
      return res.status(409).json({
        success: false,
        message: "This order has payment, delivery, or inventory side effects. Use the dedicated reconciliation workflow instead of status rollback.",
      });
    }

    const previousStatus = order.status;
    order.status = status;
    appendStatusHistory(order, status, req.user._id, `ADMIN CORRECTION: ${previousStatus} → ${status}. Reason: ${String(reason).trim()}`);
    await order.save();
    return res.status(200).json({
      success: true,
      message: `Order status corrected from ${previousStatus} to ${status}`,
      order,
      warning: "Status history was updated. Payment, courier, inventory, refund, and delivery side effects were not automatically reversed.",
    });
  } catch (error) {
    console.error("Admin order status rollback error:", error);
    return res.status(500).json({ success: false, message: "Unable to correct order status" });
  }
};

export const updateOrderStatus = async (req, res) => {
  try {
    const { orderId } = req.params;

    const { status, remark } = req.body;

    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).json({
        success: false,

        message: "Invalid order ID",
      });
    }

    if (!status) {
      return res.status(400).json({
        success: false,

        message: "Status is required",
      });
    }

    const order = await Order.findById(orderId);

    if (!order) {
      return res.status(404).json({
        success: false,

        message: "Order not found",
      });
    }

    // Delivery completion must go through the courier OTP verification
    // endpoint. This admin/general status endpoint must never consume stock
    // or mark an order delivered without the verified OTP transaction.
    if (status === "Delivered") {
      return res.status(403).json({
        success: false,
        message: "Orders can be marked Delivered only after successful courier OTP verification.",
      });
    }

    const allowedStatuses = ORDER_FLOW[order.status] || [];

    if (!allowedStatuses.includes(status)) {
      return res.status(400).json({
        success: false,

        message: `Cannot change status from ${order.status} to ${status}`,
      });
    }

    /* =====================================================
       PAYMENT CHECK
    ===================================================== */

    if (
      status === "Confirmed" &&
      order.payment?.method === "Razorpay" &&
      order.payment?.status !== "Paid"
    ) {
      return res.status(400).json({
        success: false,

        message: "Payment not completed",
      });
    }

    /* =====================================================
       SHIPPED CHECK
    ===================================================== */

    if (status === "Shipped") {
     if (
  !order.shipping?.courier &&
  !order.shipping?.courierCompany
) {
  return res.status(400).json({
    message: "Assign a courier or logistics company before shipping",
  });
}
      if (!order.shipping?.trackingNumber) {
        return res.status(400).json({
          success: false,

          message: "Tracking number missing",
        });
      }
    }

    /* =====================================================
       RETURN REQUEST CHECK
    ===================================================== */

    if (status === "Return Requested" && order.status !== "Delivered") {
      return res.status(400).json({
        success: false,

        message: "Only delivered orders can be returned",
      });
    }

    if (status === "Return Requested") {
      const deliveryDate = getOrderDeliveryDate(order);

      if (!deliveryDate) {
        return res.status(400).json({
          success: false,
          message:
            "Delivery date is missing. Please contact Odikart support to verify this order's delivery record.",
        });
      }

      const returnDeadline =
        deliveryDate.getTime() +
        REFERRAL_RETURN_WINDOW_DAYS * 24 * 60 * 60 * 1000;

      if (Date.now() > returnDeadline) {
        return res.status(400).json({
          success: false,
          message: `Return window has expired after ${REFERRAL_RETURN_WINDOW_DAYS} days`,
        });
      }
    }

    /* =====================================================
       UPDATE + WAREHOUSE INVENTORY COMMIT
       Commit reserved stock only on final delivery.
    ===================================================== */

    let deliveryInventorySession = null;
    if (
      ["Delivered", "Cancelled"].includes(status) &&
      order.stock?.reservationStatus === "reserved"
    ) {
      deliveryInventorySession = await mongoose.startSession();
      deliveryInventorySession.startTransaction();
      try {
        if (status === "Delivered") {
          const committed = await commitWarehouseReservation({ order, session: deliveryInventorySession });
          if (committed.committed) {
            order.stock.reservationStatus = "committed";
            order.stock.committedAt = committed.committedAt || new Date();
            order.stock.deducted = true;
            order.stock.restored = false;
            order.stock.releasedAt = null;
          }
        } else {
          const released = await releaseWarehouseReservation({ order, session: deliveryInventorySession });
          if (released.released) {
            order.stock.reservationStatus = "released";
            order.stock.releasedAt = released.releasedAt || new Date();
            order.stock.deducted = false;
            order.stock.restored = true;
            order.stock.restoredAt = order.stock.releasedAt;
          }
        }
      } catch (inventoryError) {
        await deliveryInventorySession.abortTransaction();
        await deliveryInventorySession.endSession();
        throw inventoryError;
      }
    }

    order.status = status;

    if (status === "Delivered") {
      const deliveryDate = new Date();

      /* =====================================================
         COD PAYMENT CONFIRMATION
         For Cash on Delivery, mark payment as Paid only when
         the order is marked Delivered. This records that cash
         was collected at the doorstep; earlier order stages
         must not mark COD as paid.
      ===================================================== */
      const paymentMethod = String(order.payment?.method || "")
        .trim()
        .toLowerCase();

      if (paymentMethod === "cod" || paymentMethod === "cash on delivery") {
        order.payment = order.payment || {};
        order.payment.status = "Paid";
        order.payment.paymentDate = order.payment.paymentDate || deliveryDate;
        order.payment.paymentFailureReason = "";

        // Preserve an existing transaction reference; COD has no gateway ID.
        if (!order.payment.transactionId) {
          order.payment.transactionId = `COD-${order.orderNumber || order._id}`;
        }
      }

      // Keep canonical and legacy delivery date fields synchronized.
      order.deliveredAt = deliveryDate;

      if (!order.shipping) order.shipping = {};
      order.shipping.deliveredAt = deliveryDate;

      if (!order.timeline) order.timeline = {};
      order.timeline.deliveredAt = deliveryDate;

      /*
        Delivery completed:
        release courier and stop live GPS.
      */
      if (order.shipping?.courier) {
        await Courier.findByIdAndUpdate(order.shipping.courier, {
          $set: {
            status: "available",
            isLocationSharing: false,
            locationUpdatedAt: new Date(),
          },
          $inc: {
            totalDeliveries: 1,
            successfulDeliveries: 1,
          },
        });
      }
    }

    if (status === "Cancelled") {
      order.cancelled = true;

      order.cancelledAt = new Date();

      order.cancelledBy = req.user.role;

      /*
        Cancelled delivery:
        release courier and stop GPS.
      */
      if (order.shipping?.courier) {
        await Courier.findByIdAndUpdate(order.shipping.courier, {
          $set: {
            status: "available",
            isLocationSharing: false,
          },
        });
      }
    }

    appendStatusHistory(order, status, req.user._id, remark || "");

    if (deliveryInventorySession) {
      try {
        await order.save({ session: deliveryInventorySession });
        await deliveryInventorySession.commitTransaction();
      } catch (saveError) {
        await deliveryInventorySession.abortTransaction();
        throw saveError;
      } finally {
        await deliveryInventorySession.endSession();
      }
    } else {
      await order.save();
    }

    /* =====================================================
       WEBSITE / IN-APP ORDER NOTIFICATION
       Notification failure must never fail the order update.
    ===================================================== */

   
/* =====================================================
   ORDER STATUS NOTIFICATIONS
   Save the status first; notification failures must
   never fail the order update.
===================================================== */

try {
  const orderNotificationMap = {
    Confirmed: {
      title: "Order Confirmed 🎉",
      message: `Your order ${order.orderNumber} has been confirmed.`,
    },

    Processing: {
      title: "Order Processing ⚙️",
      message: `Your order ${order.orderNumber} is now being processed.`,
    },

    Packed: {
      title: "Order Packed 📦",
      message: `Your order ${order.orderNumber} has been packed and is ready for dispatch.`,
    },

    "Ready for Pickup": {
      title: "Ready for Pickup 🚚",
      message: `Your order ${order.orderNumber} is ready for courier pickup.`,
    },

    Shipped: {
      title: "Order Shipped 🚚",
      message: `Your order ${order.orderNumber} has been shipped.`,
    },

    "In Transit": {
      title: "Order In Transit 📦",
      message: `Your order ${order.orderNumber} is currently in transit.`,
    },

    "Out for Delivery": {
      title: "Out for Delivery 🛵",
      message: `Your order ${order.orderNumber} is out for delivery.`,
    },

    Delivered: {
      title: "Order Delivered 🎉",
      message: `Your order ${order.orderNumber} has been delivered successfully.`,
    },

    Cancelled: {
      title: "Order Cancelled ❌",
      message: `Your order ${order.orderNumber} has been cancelled.`,
    },

    "Return Requested": {
      title: "Return Request Received ↩️",
      message: `Your return request for order ${order.orderNumber} has been received.`,
    },

    "Return Approved": {
      title: "Return Approved ✅",
      message: `Your return request for order ${order.orderNumber} has been approved.`,
    },

    "Return Rejected": {
      title: "Return Request Rejected",
      message: `Your return request for order ${order.orderNumber} has been rejected.`,
    },

    "Return Pickup Scheduled": {
      title: "Return Pickup Scheduled 🚚",
      message: `Pickup for your return ${order.orderNumber} has been scheduled.`,
    },

    "Return Picked Up": {
      title: "Return Picked Up 📦",
      message: `Your returned item for order ${order.orderNumber} has been picked up.`,
    },

    "Received by Admin": {
      title: "Return Received 📦",
      message: `Your returned item for order ${order.orderNumber} has been received.`,
    },

    Inspection: {
      title: "Return Under Inspection 🔍",
      message: `Your returned item for order ${order.orderNumber} is being inspected.`,
    },

    "Refund Processing": {
      title: "Refund Processing 💰",
      message: `Your refund for order ${order.orderNumber} is being processed.`,
    },

    "Refund Completed": {
      title: "Refund Completed 💰",
      message: `Your refund for order ${order.orderNumber} has been completed.`,
    },
  };

  const notification = orderNotificationMap[status];

  if (notification && order.userId) {
    await createOrderNotification({
      userId: order.userId,
      orderId: order._id,
      title: notification.title,
      message: notification.message,
      link: `/orders/${order._id}`,
    });

    console.log("Order status notification processed:", {
      orderId: String(order._id),
      orderNumber: order.orderNumber,
      status,
    });
  }
} catch (notificationError) {
  console.error(
    "Order status notification failed:",
    notificationError?.message || notificationError
  );
}


    /* =====================================================
       REFERRAL REWARD PROCESSOR

       Delivery only records deliveredAt. The actual referral
       reward is released by the scheduled processor after the
       return-protection window has expired. Running the processor
       here also allows already-qualified referrals to be picked
       up whenever an order status endpoint is called.
    ===================================================== */

    if (status === "Delivered") {
      try {
        await processPendingReferralRewards({
          limit: 20,
          minOrderAmount: REFERRAL_MIN_ORDER_AMOUNT,
          returnWindowDays: REFERRAL_RETURN_WINDOW_DAYS,
        });
      } catch (referralError) {
        // Referral processing must never fail the order status update.
      }
    }

    /* =====================================================
       SELLER WALLET
    ===================================================== */

    if (status === "Delivered") {
      try {
        await creditSellerWallet(order._id);
      } catch (walletError) {
        /*
          Do not fail the delivery status because
          wallet processing has its own operation.
        */
      }
    }

    return res.status(200).json({
      success: true,

      message: "Order status updated successfully",

      order,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,

      message: error.message || "Internal server error",
    });
  }
};

/* =========================================================
   ASSIGN COURIER
   ADMIN ONLY
========================================================= */


/* =========================================================
   ASSIGN COURIER
   ADMIN ONLY
   ANDROID PUSH NOTIFICATION
========================================================= */

// Add this named import with the other imports at the top of OrderController.js.
// This path assumes OrderController.js is inside your controllers/ directory.




/* =========================================================
   UPDATE ORDER PICKUP LOCATION - ADMIN
========================================================= */

export const updateOrderPickupLocation = async (req, res) => {
  try {
    const { orderId } = req.params;
    const {
      name,
      contactPerson,
      phone,
      address,
      latitude,
      longitude,
      mapUrl,
    } = req.body || {};

    // 1. Validate order ID
    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID",
      });
    }

    // 2. Validate required pickup details
    const pickupName = String(name || "").trim();
    const pickupAddress = String(address || "").trim();

    if (!pickupName || !pickupAddress) {
      return res.status(400).json({
        success: false,
        message: "Pickup location name and address are required",
      });
    }

    // 3. Validate optional coordinates
    const hasLatitude =
      latitude !== undefined &&
      latitude !== null &&
      String(latitude).trim() !== "";

    const hasLongitude =
      longitude !== undefined &&
      longitude !== null &&
      String(longitude).trim() !== "";

    if (hasLatitude !== hasLongitude) {
      return res.status(400).json({
        success: false,
        message: "Both latitude and longitude are required",
      });
    }

    let validLatitude = null;
    let validLongitude = null;

    if (hasLatitude && hasLongitude) {
      validLatitude = Number(latitude);
      validLongitude = Number(longitude);

      if (
        !Number.isFinite(validLatitude) ||
        !Number.isFinite(validLongitude) ||
        validLatitude < -90 ||
        validLatitude > 90 ||
        validLongitude < -180 ||
        validLongitude > 180 ||
        (validLatitude === 0 && validLongitude === 0)
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid pickup coordinates",
        });
      }
    }

    // 4. Update only orders that are ready for pickup and not assigned.
    const order = await Order.findOneAndUpdate(
      {
        _id: orderId,
        status: "Ready for Pickup",
        $or: [
          { "shipping.courier": null },
          { "shipping.courier": { $exists: false } },
        ],
      },
      {
        $set: {
          "shipping.pickupLocation.name": pickupName,
          "shipping.pickupLocation.contactPerson": String(
            contactPerson || ""
          ).trim(),
          "shipping.pickupLocation.phone": String(phone || "").trim(),
          "shipping.pickupLocation.address": pickupAddress,
          "shipping.pickupLocation.latitude": validLatitude,
          "shipping.pickupLocation.longitude": validLongitude,
          "shipping.pickupLocation.mapUrl": String(mapUrl || "").trim(),
          "shipping.pickupLocation.updatedBy": req.user._id,
          "shipping.pickupLocation.updatedAt": new Date(),
        },
      },
      {
        new: true,
        runValidators: true,
      }
    );

    if (!order) {
      const existingOrder = await Order.findById(orderId)
        .select("status shipping.courier")
        .lean();

      if (!existingOrder) {
        return res.status(404).json({
          success: false,
          message: "Order not found",
        });
      }

      if (existingOrder.status !== "Ready for Pickup") {
        return res.status(400).json({
          success: false,
          message: `Pickup location can only be updated when the order is Ready for Pickup. Current status: ${existingOrder.status}`,
        });
      }

      if (existingOrder.shipping?.courier) {
        return res.status(409).json({
          success: false,
          message: "Pickup location cannot be changed after a courier has been assigned",
        });
      }

      return res.status(409).json({
        success: false,
        message: "Pickup location could not be updated. Please refresh and try again.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Pickup location updated successfully",
      pickupLocation: order.shipping.pickupLocation,
    });
  } catch (error) {
    console.error("UPDATE ORDER PICKUP LOCATION ERROR:", error);

    return res.status(500).json({
      success: false,
      message: error.message || "Failed to update pickup location",
    });
  }
};

export const assignCourier = async (req, res) => {
  let reservedCourierId = null;
  let reservedOrderId = null;

  try {
    /* =====================================================
       1. ADMIN CHECK
    ===================================================== */

    if (!req.user || req.user.role !== "admin") {
      return res.status(403).json({
        success: false,
        message: "Admin access required",
      });
    }

    /* =====================================================
       2. REQUEST DATA
    ===================================================== */

    const { orderId } = req.params;
    const { courierId, estimatedDelivery, replacePending = false } = req.body || {};

    if (typeof replacePending !== "boolean") {
      return res.status(400).json({
        success: false,
        message: "replacePending must be true or false",
      });
    }

    /* =====================================================
       3. VALIDATE IDS
    ===================================================== */

    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID",
      });
    }

    if (!courierId) {
      return res.status(400).json({
        success: false,
        message: "Courier ID is required",
      });
    }

    if (!mongoose.Types.ObjectId.isValid(courierId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid courier ID",
      });
    }

    /* =====================================================
       4. FIND ORDER
    ===================================================== */

    const order = await Order.findById(orderId);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    console.log("========== COURIER ASSIGNMENT ==========");

    console.log("Request:", {
      orderId: String(orderId),
      courierId: String(courierId),
      adminId: req.user?._id?.toString(),
    });

    console.log("Order:", {
      orderNumber: order.orderNumber,
      status: order.status,
      assignmentStatus: order.shipping?.assignmentStatus,
    });

    /* =====================================================
       5. ORDER STATUS CHECK
    ===================================================== */

    if (order.status !== "Ready for Pickup") {
      return res.status(400).json({
        success: false,
        code: "ORDER_NOT_READY_FOR_PICKUP",
        message: `Courier can be assigned only when order status is "Ready for Pickup". Current status: ${order.status}`,
      });
    }

    const savedPickup = order.shipping?.pickupLocation || {};
    const pickupLatitude = Number(savedPickup.latitude);
    const pickupLongitude = Number(savedPickup.longitude);
    const pickupCoordinatesValid =
      savedPickup.latitude !== null && savedPickup.latitude !== undefined && String(savedPickup.latitude).trim() !== "" &&
      savedPickup.longitude !== null && savedPickup.longitude !== undefined && String(savedPickup.longitude).trim() !== "" &&
      Number.isFinite(pickupLatitude) && pickupLatitude >= -90 && pickupLatitude <= 90 &&
      Number.isFinite(pickupLongitude) && pickupLongitude >= -180 && pickupLongitude <= 180;

    if (
      !String(savedPickup.name || "").trim() ||
      !String(savedPickup.address || "").trim() ||
      !String(savedPickup.phone || "").trim() ||
      !pickupCoordinatesValid
    ) {
      return res.status(409).json({
        success: false,
        code: "PICKUP_LOCATION_INCOMPLETE",
        message: "Before assigning a courier, save the pickup name, complete address, contact phone, and valid latitude/longitude.",
      });
    }

    const deliveryAddress = order.deliveryAddress || {};
    const deliveryDetails = deliveryAddress.address || {};
    const deliveryLocation = deliveryAddress.location || {};
    const deliveryLatitude = Number(deliveryLocation.latitude);
    const deliveryLongitude = Number(deliveryLocation.longitude);
    // Support both the detailed address fields saved by current checkout
    // and the alternate/older field names used by some saved addresses.
    const deliveryAddressText = [
      deliveryDetails.houseNumber,
      deliveryDetails.buildingName,
      deliveryDetails.floor,
      deliveryDetails.street,
      deliveryDetails.addressLine1,
      deliveryDetails.addressLine2,
      deliveryDetails.area,
      deliveryDetails.village,
      deliveryDetails.postOffice,
      deliveryDetails.block,
      deliveryDetails.landmark,
      deliveryDetails.city,
      deliveryDetails.district,
      deliveryDetails.state,
      deliveryDetails.postalCode || deliveryDetails.pincode,
      deliveryDetails.country,
    ]
      .map((value) => String(value ?? "").trim())
      .filter(Boolean)
      .join(", ");

    const deliveryCoordinatesProvided =
      deliveryLocation.latitude !== null &&
      deliveryLocation.latitude !== undefined &&
      String(deliveryLocation.latitude).trim() !== "" &&
      deliveryLocation.longitude !== null &&
      deliveryLocation.longitude !== undefined &&
      String(deliveryLocation.longitude).trim() !== "";

    const deliveryCoordinatesValid =
      deliveryCoordinatesProvided &&
      Number.isFinite(deliveryLatitude) &&
      deliveryLatitude >= -90 &&
      deliveryLatitude <= 90 &&
      Number.isFinite(deliveryLongitude) &&
      deliveryLongitude >= -180 &&
      deliveryLongitude <= 180 &&
      !(deliveryLatitude === 0 && deliveryLongitude === 0);

    if (!deliveryAddressText || !deliveryCoordinatesValid) {
      return res.status(409).json({
        success: false,
        code: "DELIVERY_LOCATION_INCOMPLETE",
        message: "Customer delivery address and valid map coordinates are required before assigning a courier.",
      });
    }

    const currentAssignmentStatus = String(order.shipping?.assignmentStatus || "").toLowerCase();
    const previousCourierId = order.shipping?.courier || null;
    const isReplacingPending = replacePending === true;

    // Reassignment is permitted only for a genuinely pending assignment.
    // Accepted assignments must never be silently replaced.
    if (isReplacingPending) {
      if (currentAssignmentStatus !== "pending" || !previousCourierId) {
        return res.status(409).json({
          success: false,
          code: "NO_PENDING_ASSIGNMENT_TO_REPLACE",
          message: "Only a pending courier request can be reassigned.",
        });
      }
      if (String(previousCourierId) === String(courierId)) {
        return res.status(400).json({
          success: false,
          code: "SAME_COURIER_REASSIGNMENT",
          message: "Choose a different courier for reassignment.",
        });
      }
    } else if (previousCourierId && currentAssignmentStatus !== "rejected") {
      return res.status(409).json({
        success: false,
        code: "ORDER_ALREADY_ASSIGNED",
        message: "This order already has a pending or accepted courier assignment.",
      });
    }

    /* =====================================================
       6. FIND COURIER

       fcmTokens has select: false.
       Explicitly select it for push notifications.
    ===================================================== */

    const courier = await Courier.findById(courierId)
      .select("+fcmTokens");

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier not found",
      });
    }

    /* =====================================================
       7. COURIER VALIDATION
    ===================================================== */

    if (courier.isActive !== true) {
      return res.status(400).json({
        success: false,
        code: "COURIER_INACTIVE",
        message: "Courier is inactive",
      });
    }

    if (courier.verificationStatus !== "verified") {
      return res.status(400).json({
        success: false,
        code: "COURIER_NOT_VERIFIED",
        message: "Courier is not verified",
      });
    }

    if (courier.status === "suspended") {
      return res.status(400).json({
        success: false,
        code: "COURIER_SUSPENDED",
        message: "Courier is suspended",
      });
    }

    if (courier.status !== "available") {
      return res.status(400).json({
        success: false,
        code: "COURIER_NOT_AVAILABLE",
        message: `Courier is currently ${courier.status}. Only available couriers can be assigned.`,
      });
    }

    /*
     * Validate the activeDelivery reference against the actual order.
     * A completed/deleted/mismatched order must not permanently block
     * this courier from receiving another assignment.
     */
    if (courier.activeDelivery) {
      const reservedOrder = await Order.findOne({
        _id: courier.activeDelivery,
        "shipping.courier": courier._id,
      })
        .select("_id status shipping.assignmentStatus")
        .lean();

      const hasRealActiveAssignment = Boolean(
        reservedOrder &&
        (
          (
            reservedOrder.status === "Ready for Pickup" &&
            reservedOrder.shipping?.assignmentStatus === "pending"
          ) ||
          (
            ACTIVE_COURIER_STATUSES.includes(reservedOrder.status) &&
            reservedOrder.shipping?.assignmentStatus === "accepted"
          )
        )
      );

      if (hasRealActiveAssignment) {
        return res.status(409).json({
          success: false,
          code: "COURIER_HAS_ACTIVE_DELIVERY",
          message: "Courier already has an assigned delivery.",
          activeOrderId: reservedOrder._id,
          activeOrderStatus: reservedOrder.status,
          assignmentStatus: reservedOrder.shipping.assignmentStatus,
        });
      }

      // Clear only the exact stale reference we just checked.
      // The filter prevents clearing a newer reservation created concurrently.
      await Courier.updateOne(
        {
          _id: courier._id,
          status: "available",
          activeDelivery: courier.activeDelivery,
        },
        {
          $set: { activeDelivery: null },
        }
      );

      courier.activeDelivery = null;
    }

    /* =====================================================
       8. ESTIMATED DELIVERY
    ===================================================== */

    let estimatedDate = null;

    if (estimatedDelivery) {
      const rawDate = String(estimatedDelivery).trim();

      if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
        const [year, month, day] = rawDate
          .split("-")
          .map(Number);

        estimatedDate = new Date(
          year,
          month - 1,
          day,
          23,
          59,
          59
        );
      } else {
        estimatedDate = new Date(rawDate);
      }

      if (Number.isNaN(estimatedDate.getTime())) {
        return res.status(400).json({
          success: false,
          code: "INVALID_ESTIMATED_DELIVERY",
          message: "Invalid estimated delivery date",
        });
      }

      if (estimatedDate < new Date()) {
        return res.status(400).json({
          success: false,
          code: "ESTIMATED_DELIVERY_IN_PAST",
          message: "Estimated delivery cannot be in the past",
        });
      }
    }

    /* =====================================================
       9. GENERATE TRACKING NUMBER
    ===================================================== */

    const trackingNumber =
      String(order.shipping?.trackingNumber || "").trim() ||
      (order.orderNumber
        ? `ODK-TRK-${String(order.orderNumber).replace(/^ODK-/, "")}`
        : `ODK-TRK-${Date.now()}`);

    const trackingUrl =
      String(order.shipping?.trackingUrl || "").trim() ||
      `${TRACK_ORDER_URL}/${encodeURIComponent(
        order.orderNumber || ""
      )}`;

    /* =====================================================
       10. RESERVE COURIER DELIVERY SLOT

       Courier remains AVAILABLE until acceptance.

       activeDelivery prevents another pending assignment
       from being reserved for the same courier.
    ===================================================== */

    const now = new Date();

    const reservedCourier = await Courier.findOneAndUpdate(
      {
        _id: courier._id,
        status: "available",
        isActive: true,
        verificationStatus: "verified",
        activeDelivery: null,
      },
      {
        $set: {
          activeDelivery: order._id,
        },
      },
      {
        new: true,
      }
    ).select("+fcmTokens");

    if (!reservedCourier) {
      return res.status(409).json({
        success: false,
        code: "COURIER_NO_LONGER_AVAILABLE",
        message: "Courier already has another assigned delivery. Refresh and try again.",
      });
    }

    reservedCourierId = reservedCourier._id;
    reservedOrderId = order._id;

    /* =====================================================
       11. ATOMIC ORDER ASSIGNMENT

       Order remains Ready for Pickup.
       Assignment becomes PENDING.
    ===================================================== */

    let updatedOrder;

    try {
      updatedOrder = await Order.findOneAndUpdate(
        {
          _id: order._id,
          status: "Ready for Pickup",

          ...(isReplacingPending
            ? {
                "shipping.courier": previousCourierId,
                "shipping.assignmentStatus": "pending",
              }
            : {
                $and: [
                  {
                    $or: [
                      { "shipping.courier": null },
                      { "shipping.courier": { $exists: false } },
                    ],
                  },
                  {
                    $or: [
                      { "shipping.assignmentStatus": null },
                      { "shipping.assignmentStatus": { $exists: false } },
                      { "shipping.assignmentStatus": "rejected" },
                    ],
                  },
                ],
              }),
        },
        {
          $set: {
            "shipping.courier": reservedCourier._id,
            "shipping.courierName": reservedCourier.name,
            "shipping.trackingNumber": trackingNumber,
            "shipping.trackingUrl": trackingUrl,
            "shipping.assignedAt": now,

            "shipping.assignmentStatus": "pending",
            "shipping.acceptedAt": null,
            "shipping.rejectedAt": null,
            "shipping.rejectionReason": "",

            ...(estimatedDate
              ? {
                  "shipping.estimatedDelivery": estimatedDate,
                }
              : {}),
          },
        },
        {
          new: true,
          runValidators: true,
        }
      );
    } catch (orderUpdateError) {
      throw orderUpdateError;
    }

    if (!updatedOrder) {
      await Courier.updateOne(
        {
          _id: reservedCourier._id,
          activeDelivery: order._id,
        },
        {
          $set: {
            activeDelivery: null,
          },
        }
      );

      reservedCourierId = null;
      reservedOrderId = null;

      return res.status(409).json({
        success: false,
        code: "ORDER_STATUS_CHANGED",
        message: "This order was updated by another request. Refresh the order and try again.",
      });
    }

    // The order now atomically belongs to the new courier. Release the
    // previous pending courier reservation. Matching activeDelivery prevents
    // accidentally clearing a different delivery reservation.
    if (isReplacingPending && previousCourierId) {
      try {
        const releasedPreviousCourier = await Courier.updateOne(
          {
            _id: previousCourierId,
            activeDelivery: order._id,
            status: { $in: ["available", "busy"] },
          },
          {
            $set: {
              activeDelivery: null,
              status: "available",
            },
          }
        );

        if (releasedPreviousCourier.modifiedCount !== 1) {
          console.warn("Previous pending courier reservation was already released or changed:", {
            orderId: String(order._id),
            previousCourierId: String(previousCourierId),
          });
        }
      } catch (releaseError) {
        // The new assignment is already committed. Log cleanup failure without
        // rolling back the new courier reservation or returning a false failure.
        console.error("PREVIOUS COURIER RESERVATION CLEANUP FAILED:", releaseError);
      }
    }

    console.log("ORDER ASSIGNMENT CREATED:", {
      orderId: String(updatedOrder._id),
      orderNumber: updatedOrder.orderNumber,
      courierId: String(reservedCourier._id),
      orderStatus: updatedOrder.status,
      assignmentStatus: updatedOrder.shipping.assignmentStatus,
    });

    /* =====================================================
       12. SEND ANDROID PUSH NOTIFICATION

       Notification failure must never fail assignment.
    ===================================================== */

    try {
      const tokens = [
        ...new Set(
          (reservedCourier.fcmTokens || [])
            .filter(
              (item) =>
                item?.token &&
                item.platform === "android"
            )
            .map((item) => item.token)
        ),
      ];

      console.log("COURIER FCM TOKEN CHECK:", {
        courierId: String(reservedCourier._id),
        savedTokenCount: (reservedCourier.fcmTokens || []).length,
        androidTokenCount: tokens.length,
      });

      if (tokens.length > 0) {
        const response =
          await firebaseMessaging.sendEachForMulticast({
            tokens,

            notification: {
              title: "New Delivery Request! 🚚",
              body: `Order ${updatedOrder.orderNumber} is waiting for your acceptance.`,
            },

            data: {
              type: "ORDER_ASSIGNED",
              orderId: String(updatedOrder._id),
              orderNumber: String(updatedOrder.orderNumber || ""),
              assignmentStatus: "pending",
              screen: "order-details",
            },

            android: {
              priority: "high",

              notification: {
                channelId: "order_assignments_v3",
              },
            },
          });

        console.log("COURIER PUSH NOTIFICATION RESULT:", {
          courierId: String(reservedCourier._id),
          orderNumber: updatedOrder.orderNumber,
          successCount: response.successCount,
          failureCount: response.failureCount,
        });

        response.responses.forEach((result, index) => {
          if (!result.success) {
            console.error("COURIER FCM TOKEN SEND FAILED:", {
              courierId: String(reservedCourier._id),
              tokenIndex: index,
              code: result.error?.code || "unknown",
              message: result.error?.message || "Unknown error",
            });
          }
        });

        /* =============================================
           REMOVE INVALID / EXPIRED FCM TOKENS
        ============================================= */

        const invalidTokens = response.responses
          .map((result, index) => {
            if (
              !result.success &&
              [
                "messaging/registration-token-not-registered",
                "messaging/invalid-registration-token",
              ].includes(result.error?.code)
            ) {
              return tokens[index];
            }

            return null;
          })
          .filter(Boolean);

        if (invalidTokens.length > 0) {
          await Courier.updateOne(
            {
              _id: reservedCourier._id,
            },
            {
              $pull: {
                fcmTokens: {
                  token: {
                    $in: invalidTokens,
                  },
                },
              },
            }
          );

          console.log(
            "Removed invalid courier FCM tokens:",
            invalidTokens.length
          );
        }
      } else {
        console.log(
          "No Android FCM tokens registered for courier:",
          String(reservedCourier._id)
        );
      }
    } catch (pushError) {
      console.error(
        "COURIER PUSH NOTIFICATION FAILED:",
        pushError?.message || pushError
      );
    }

    /* =====================================================
       13. SUCCESS RESPONSE
    ===================================================== */

    return res.status(200).json({
      success: true,
      message: isReplacingPending
        ? "Pending delivery request reassigned to another courier. Waiting for acceptance."
        : "Delivery assignment sent to courier. Waiting for acceptance.",

      trackingNumber,
      trackingUrl,

      assignmentStatus: updatedOrder.shipping.assignmentStatus,

      courier: {
        _id: reservedCourier._id,
        name: reservedCourier.name,
        phone: reservedCourier.phone,
        photo: reservedCourier.photo,
        vehicleType: reservedCourier.vehicleType,
        vehicleNumber: reservedCourier.vehicleNumber,
        serviceAreas: reservedCourier.serviceAreas,
        estimatedDeliveryMinutes:
          reservedCourier.estimatedDeliveryMinutes,
        status: reservedCourier.status,
        verificationStatus: reservedCourier.verificationStatus,
        isActive: reservedCourier.isActive,
      },

      order: {
        _id: updatedOrder._id,
        orderNumber: updatedOrder.orderNumber,
        status: updatedOrder.status,
        shipping: updatedOrder.shipping,
      },
    });

  } catch (error) {
    console.error("ASSIGN COURIER ERROR:", error);

    /* =====================================================
       14. RELEASE COURIER RESERVATION ON FAILURE

       Only release if this request still owns the slot.
    ===================================================== */

    if (reservedCourierId && reservedOrderId) {
      try {
        await Courier.updateOne(
          {
            _id: reservedCourierId,
            activeDelivery: reservedOrderId,
          },
          {
            $set: {
              activeDelivery: null,
            },
          }
        );
      } catch (releaseError) {
        console.error(
          "COURIER RESERVATION RELEASE FAILED:",
          releaseError
        );
      }
    }

    return res.status(500).json({
      success: false,
      message:
        error.message || "Failed to assign courier",

      error:
        process.env.NODE_ENV === "development"
          ? error.message
          : undefined,
    });
  }
};

/* =========================================================
   ASSIGN COURIER COMPANY
   ADMIN ONLY

   Assigns the logistics company independently from the
   individual delivery partner. It intentionally does not
   change order.status or shipping.courier.
========================================================= */

export const assignCourierCompany = async (req, res) => {
  try {
    if (!req.user || req.user.role !== "admin") {
      return res.status(403).json({
        success: false,
        message: "Admin access required",
      });
    }

    const { orderId } = req.params;
    const {
      courierCompanyId,
      trackingNumber,
      trackingUrl,
      estimatedDelivery,
    } = req.body || {};

    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID",
      });
    }

    if (
      !courierCompanyId ||
      !mongoose.Types.ObjectId.isValid(courierCompanyId)
    ) {
      return res.status(400).json({
        success: false,
        message: "A valid courier company ID is required",
      });
    }

    const [order, company] = await Promise.all([
      Order.findById(orderId),
      CourierCompany.findById(courierCompanyId).select(
        "name code logo website trackingUrl customerCareNumber estimatedDeliveryDays supportsCOD supportsReturn supportsInternational isActive",
      ),
    ]);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    if (!company) {
      return res.status(404).json({
        success: false,
        message: "Courier company not found",
      });
    }

    if (company.isActive !== true) {
      return res.status(400).json({
        success: false,
        code: "COURIER_COMPANY_INACTIVE",
        message: "This courier company is inactive",
      });
    }

    let estimatedDate = null;

    if (estimatedDelivery) {
      const rawDate = String(estimatedDelivery).trim();

      if (/^\\d{4}-\\d{2}-\\d{2}$/.test(rawDate)) {
        const [year, month, day] = rawDate.split("-").map(Number);
        estimatedDate = new Date(year, month - 1, day, 23, 59, 59);
      } else {
        estimatedDate = new Date(rawDate);
      }

      if (Number.isNaN(estimatedDate.getTime())) {
        return res.status(400).json({
          success: false,
          code: "INVALID_ESTIMATED_DELIVERY",
          message: "Invalid estimated delivery date",
        });
      }

      if (estimatedDate < new Date()) {
        return res.status(400).json({
          success: false,
          code: "ESTIMATED_DELIVERY_IN_PAST",
          message: "Estimated delivery cannot be in the past",
        });
      }
    } else if (Number(company.estimatedDeliveryDays) > 0) {
      estimatedDate = new Date();
      estimatedDate.setDate(
        estimatedDate.getDate() + Number(company.estimatedDeliveryDays),
      );
    }

    const cleanTrackingNumber = String(trackingNumber || "").trim();
    const suppliedTrackingUrl = String(trackingUrl || "").trim();

    // Prefer the tracking URL supplied for this shipment.
    // The company's configured URL is a fallback only when a tracking
    // number exists; append the encoded number if it is a URL template/base.
    let resolvedTrackingUrl = suppliedTrackingUrl;

    if (!resolvedTrackingUrl && cleanTrackingNumber && company.trackingUrl) {
      const baseUrl = String(company.trackingUrl).trim();
      resolvedTrackingUrl = baseUrl.includes("{trackingNumber}")
        ? baseUrl.replace(
            "{trackingNumber}",
            encodeURIComponent(cleanTrackingNumber),
          )
        : baseUrl;
    }

    if (!order.shipping) {
      order.shipping = {};
    }

    const previousCompanyName =
      order.shipping.courierCompanyName || "";

    order.shipping.courierCompany = company._id;
    order.shipping.courierCompanyName = company.name;

    // Only replace tracking values when new company tracking data is supplied.
    if (cleanTrackingNumber) {
      order.shipping.trackingNumber = cleanTrackingNumber;
    }

    if (resolvedTrackingUrl) {
      order.shipping.trackingUrl = resolvedTrackingUrl;
    }

    if (estimatedDate) {
      order.shipping.estimatedDelivery = estimatedDate;
    }

    appendStatusHistory(
      order,
      order.status,
      req.user._id,
      previousCompanyName
        ? `Logistics company changed from ${previousCompanyName} to ${company.name}`
        : `Logistics company assigned: ${company.name}`,
    );

    await order.save();

    return res.status(200).json({
      success: true,
      message: previousCompanyName
        ? "Courier company updated successfully"
        : "Courier company assigned successfully",
      courierCompany: {
        _id: company._id,
        name: company.name,
        code: company.code,
        logo: company.logo,
        website: company.website,
        trackingUrl: company.trackingUrl,
        estimatedDeliveryDays: company.estimatedDeliveryDays,
      },
      order: {
        _id: order._id,
        orderNumber: order.orderNumber,
        status: order.status,
        shipping: order.shipping,
      },
    });
  } catch (error) {
    console.error("ASSIGN COURIER COMPANY ERROR:", error);

    return res.status(500).json({
      success: false,
      message: error.message || "Failed to assign courier company",
    });
  }
};

/* =========================================================
   UPDATE TRACKING
   ADMIN ONLY
========================================================= */

export const updateTracking = async (req, res) => {
  try {
    const { orderId } = req.params;

    const { trackingNumber, trackingUrl } = req.body;

    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID",
      });
    }

    const order = await Order.findById(orderId);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    if (!trackingNumber) {
      return res.status(400).json({
        success: false,
        message: "Tracking number is required",
      });
    }

    if (!order.shipping) {
      order.shipping = {};
    }

    order.shipping.trackingNumber = String(trackingNumber).trim();

    /*
      Optional custom tracking URL.
      If omitted, use Odikart tracking page.
    */
    order.shipping.trackingUrl =
      trackingUrl || `${TRACK_ORDER_URL}/${order.orderNumber}`;

    await order.save();

    return res.status(200).json({
      success: true,
      message: "Tracking updated successfully",
      order,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to update tracking",
    });
  }
};

/* =========================================================
   CHANGE COURIER
   ADMIN ONLY
========================================================= */

export const changeCourier = async (req, res) => {
  try {
    const { orderId } = req.params;

    const { courierId, trackingNumber } = req.body;

    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID",
      });
    }

    if (!mongoose.Types.ObjectId.isValid(courierId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid courier ID",
      });
    }

    const order = await Order.findById(orderId);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    const courier = await Courier.findById(courierId);

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier not found",
      });
    }

    if (!isCourierVerified(courier)) {
      return res.status(400).json({
        success: false,
        code: "COURIER_NOT_ELIGIBLE",
        message:
          "Selected courier must be active, available, and fully verified with Aadhaar and Driving Licence",
      });
    }

    if (!trackingNumber) {
      return res.status(400).json({
        success: false,
        message: "Tracking number is required",
      });
    }

    const previousCourierId = order.shipping?.courier;

    /*
      Release old courier.
    */
    if (
      previousCourierId &&
      previousCourierId.toString() !== courier._id.toString()
    ) {
      await Courier.findByIdAndUpdate(previousCourierId, {
        $set: {
          status: "available",
          isLocationSharing: false,
        },
      });
    }

    if (!order.shipping) {
      order.shipping = {};
    }

    order.shipping.courier = courier._id;

    order.shipping.courierName = courier.name;

    order.shipping.trackingNumber = String(trackingNumber).trim();

    order.shipping.trackingUrl = `${TRACK_ORDER_URL}/${order.orderNumber}`;

    order.shipping.estimatedDelivery =
      courier.estimatedDeliveryMinutes ||
      order.shipping.estimatedDelivery ||
      null;

    appendStatusHistory(
      order,
      order.status,
      req.user._id,
      `Courier changed to ${courier.name}`,
    );

    courier.status = "busy";

    await courier.save();
    await order.save();

    const io = req.app.get("io");

    if (io) {
      io.to(`courier:${courier._id}`).emit("order-assigned", {
        orderId: order._id,
        orderNumber: order.orderNumber,
        status: order.status,
      });
    }

    return res.status(200).json({
      success: true,
      message: "Courier changed successfully",
      order,
      courier: {
        _id: courier._id,
        name: courier.name,
        phone: courier.phone,
        vehicleType: courier.vehicleType,
        vehicleNumber: courier.vehicleNumber,
        status: courier.status,
      },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to change courier",
    });
  }
};

/* =========================================================
   GET COURIER DETAILS
========================================================= */

export const getCourierDetails = async (req, res) => {
  try {
    const order = await Order.findById(req.params.orderId).populate({
      path: "shipping.courier",
      select:
        "name phone photo vehicleType vehicleNumber serviceAreas estimatedDeliveryMinutes verificationStatus status isActive currentLocation locationUpdatedAt isLocationSharing rating totalDeliveries successfulDeliveries showPhoneToCustomer",
    });

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    const courier = order.shipping?.courier;

    let safeCourier = null;

    if (courier) {
      safeCourier = {
        _id: courier._id,
        name: courier.name,
        photo: courier.photo || "",
        vehicleType: courier.vehicleType || "",
        vehicleNumber: courier.vehicleNumber || "",
        rating: courier.rating ?? 5,
        totalDeliveries: courier.totalDeliveries || 0,
        successfulDeliveries: courier.successfulDeliveries || 0,

        /*
          Phone is shown only if
          courier/admin settings allow it.
        */
        phone: courier.showPhoneToCustomer === true ? courier.phone : undefined,

        currentLocation:
          courier.isLocationSharing === true ? courier.currentLocation : null,

        locationUpdatedAt:
          courier.isLocationSharing === true ? courier.locationUpdatedAt : null,

        isLocationSharing: courier.isLocationSharing === true,
      };
    }

    return res.status(200).json({
      success: true,

      courier: safeCourier,

      trackingNumber: order.shipping?.trackingNumber || "",

      trackingUrl:
        order.shipping?.trackingUrl ||
        `${TRACK_ORDER_URL}/${order.orderNumber}`,

      estimatedDelivery:
        order.shipping?.estimatedDelivery ||
        courier?.estimatedDeliveryMinutes ||
        null,

      orderStatus: order.status,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to get courier details",
    });
  }
};

/* =========================================================
   REQUEST RETURN
========================================================= */

export const requestReturn = async (req, res) => {
  try {
    const { orderId } = req.params;

    const { reason, comment, images, videos } = req.body;

    const order = await Order.findById(orderId);

    if (!order) {
      return res.status(404).json({
        success: false,

        message: "Order not found",
      });
    }

    if (order.userId.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,

        message: "Unauthorized",
      });
    }

    if (order.status !== "Delivered") {
      return res.status(400).json({
        success: false,

        message: "Only delivered orders can be returned",
      });
    }

    /* =====================================================
       RETURN WINDOW
       Customers can request a return only within the
       configured return window from delivery.
    ===================================================== */

    const deliveryDate = getOrderDeliveryDate(order);

    if (!deliveryDate) {
      return res.status(400).json({
        success: false,
        message:
          "Delivery date is missing. Please contact Odikart support to verify this order's delivery record.",
      });
    }

    // Backfill the canonical field when an older order only has a
    // delivery timestamp in shipping, timeline, or statusHistory.
    if (!order.deliveredAt) {
      order.deliveredAt = deliveryDate;
    }
    if (!order.shipping) order.shipping = {};
    if (!order.shipping.deliveredAt) {
      order.shipping.deliveredAt = deliveryDate;
    }
    if (!order.timeline) order.timeline = {};
    if (!order.timeline.deliveredAt) {
      order.timeline.deliveredAt = deliveryDate;
    }

    const returnDeadline =
      deliveryDate.getTime() +
      REFERRAL_RETURN_WINDOW_DAYS * 24 * 60 * 60 * 1000;

    if (Date.now() > returnDeadline) {
      return res.status(400).json({
        success: false,
        message: `Return window has expired after ${REFERRAL_RETURN_WINDOW_DAYS} days`,
      });
    }

    if (!reason) {
      return res.status(400).json({
        success: false,

        message: "Return reason is required",
      });
    }

    if (!order.returnDetails) {
      order.returnDetails = {};
    }

    order.status = "Return Requested";

    order.returnDetails.requested = true;

    order.returnDetails.requestedAt = new Date();

    order.returnDetails.reason = reason;

    order.returnDetails.customerComment = comment || "";

    order.returnDetails.images = Array.isArray(images) ? images : [];

    order.returnDetails.videos = Array.isArray(videos) ? videos : [];

    appendStatusHistory(
      order,
      "Return Requested",
      req.user._id,
      comment || reason,
    );

    await order.save();

    return res.status(200).json({
      success: true,

      message: "Return request submitted",

      order,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,

      message: error.message,
    });
  }
};

/* =========================================================
   APPROVE RETURN
========================================================= */

export const approveReturn = async (req, res) => {
  try {
    const order = await Order.findById(req.params.orderId);

    if (!order) {
      return res.status(404).json({
        success: false,

        message: "Order not found",
      });
    }

    if (order.status !== "Return Requested") {
      return res.status(400).json({
        success: false,

        message: "Order is not awaiting return approval",
      });
    }

    if (!order.returnDetails) {
      order.returnDetails = {};
    }

    order.status = "Return Approved";

    order.returnDetails.approvedAt = new Date();

    order.returnDetails.sellerRemark = req.body.remark || "";

    appendStatusHistory(
      order,
      "Return Approved",
      req.user._id,
      req.body.remark || "Return Approved",
    );

    await order.save();

    return res.status(200).json({
      success: true,

      message: "Return approved",

      order,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,

      message: error.message,
    });
  }
};

/* =========================================================
   REJECT RETURN
========================================================= */

export const rejectReturn = async (req, res) => {
  try {
    const order = await Order.findById(req.params.orderId);

    if (!order) {
      return res.status(404).json({
        success: false,

        message: "Order not found",
      });
    }

    if (order.status !== "Return Requested") {
      return res.status(400).json({
        success: false,

        message: "Order is not awaiting return approval",
      });
    }

    if (!order.returnDetails) {
      order.returnDetails = {};
    }

    /*
      IMPORTANT FIX:
      Previously you set:
      order.status = "Delivered"

      while history said:
      "Return Rejected"

      That creates inconsistent order state.

      Now actual status is Return Rejected.
    */

    order.status = "Return Rejected";

    order.returnDetails.rejectedAt = new Date();

    order.returnDetails.sellerRemark = req.body.remark || "";

    appendStatusHistory(
      order,
      "Return Rejected",
      req.user._id,
      req.body.remark || "Return Rejected",
    );

    await order.save();

    return res.status(200).json({
      success: true,

      message: "Return rejected",

      order,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,

      message: error.message,
    });
  }
};

/* =========================================================
   ASSIGN RETURN COURIER
========================================================= */

export const assignReturnCourier = async (req, res) => {
  try {
    const { courierId, trackingNumber, estimatedDelivery } = req.body;

    const order = await Order.findById(req.params.orderId);

    if (!order) {
      return res.status(404).json({
        success: false,

        message: "Order not found",
      });
    }

    if (order.status !== "Return Approved") {
      return res.status(400).json({
        success: false,

        message: "Return must be approved before scheduling pickup",
      });
    }

    const courier = await Courier.findById(courierId);

    if (!courier) {
      return res.status(404).json({
        success: false,

        message: "Courier not found",
      });
    }

    if (!trackingNumber) {
      return res.status(400).json({
        success: false,

        message: "Tracking number is required",
      });
    }

    if (!order.shipping) {
      order.shipping = {};
    }

    if (!order.returnDetails) {
      order.returnDetails = {};
    }

    order.shipping.courier = courier._id;

    order.shipping.courierName = courier.name;

    order.shipping.trackingNumber = trackingNumber;

    order.shipping.trackingUrl = `${courier.trackingUrl || ""}${trackingNumber}`;

    order.shipping.estimatedDelivery = estimatedDelivery;

    order.status = "Return Pickup Scheduled";

    order.returnDetails.pickupScheduledAt = new Date();

    appendStatusHistory(
      order,
      "Return Pickup Scheduled",
      req.user._id,
      "Courier Assigned",
    );

    await order.save();

    return res.status(200).json({
      success: true,

      message: "Return courier assigned",

      order,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,

      message: error.message,
    });
  }
};

/* =========================================================
   RETURN PICKED UP
========================================================= */

export const returnPickedUp = async (req, res) => {
  try {
    const order = await Order.findById(req.params.orderId);

    if (!order) {
      return res.status(404).json({
        success: false,

        message: "Order not found",
      });
    }

    if (order.status !== "Return Pickup Scheduled") {
      return res.status(400).json({
        success: false,

        message: "Return pickup has not been scheduled",
      });
    }

    if (!order.returnDetails) {
      order.returnDetails = {};
    }

    order.status = "Return Picked Up";

    order.returnDetails.pickedUpAt = new Date();

    appendStatusHistory(
      order,
      "Return Picked Up",
      req.user._id,
      "Courier picked the product",
    );

    await order.save();

    return res.status(200).json({
      success: true,

      message: "Return pickup completed",

      order,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,

      message: error.message,
    });
  }
};

/* =========================================================
   RECEIVE RETURNED PRODUCT
========================================================= */

export const receiveReturnedProduct = async (req, res) => {
  try {
    const order = await Order.findById(req.params.orderId);

    if (!order) {
      return res.status(404).json({
        success: false,

        message: "Order not found",
      });
    }

    if (order.status !== "Return Picked Up") {
      return res.status(400).json({
        success: false,

        message: "Return has not been picked up",
      });
    }

    if (!order.returnDetails) {
      order.returnDetails = {};
    }

    order.status = "Received by Admin";

    order.returnDetails.receivedByAdminAt = new Date();

    appendStatusHistory(
      order,
      "Received by Admin",
      req.user._id,
      "Product received",
    );

    await order.save();

    return res.status(200).json({
      success: true,

      message: "Product received",

      order,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,

      message: error.message,
    });
  }
};

/* =========================================================
   INSPECT RETURNED PRODUCT
========================================================= */

export const inspectReturnedProduct = async (req, res) => {
  try {
    const { inspectionStatus, remark } = req.body;

    const order = await Order.findById(req.params.orderId);

    if (!order) {
      return res.status(404).json({
        success: false,

        message: "Order not found",
      });
    }

    if (order.status !== "Received by Admin") {
      return res.status(400).json({
        success: false,

        message: "Returned product must be received before inspection",
      });
    }

    if (!["Passed", "Failed"].includes(inspectionStatus)) {
      return res.status(400).json({
        success: false,

        message: "Inspection status must be Passed or Failed",
      });
    }

    if (!order.returnDetails) {
      order.returnDetails = {};
    }

    if (inspectionStatus === "Passed") {
      order.status = "Refund Processing";

      order.returnDetails.refundStartedAt = new Date();
    } else {
      order.status = "Return Rejected";
    }

    appendStatusHistory(order, order.status, req.user._id, remark || "");

    await order.save();

    return res.status(200).json({
      success: true,

      message: "Inspection completed",

      order,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,

      message: error.message,
    });
  }
};

/* =========================================================
   COMPLETE REFUND
========================================================= */

export const completeRefund = async (req, res) => {
  try {
    const order = await Order.findById(req.params.orderId);

    if (!order) {
      return res.status(404).json({
        success: false,

        message: "Order not found",
      });
    }

    if (order.status !== "Refund Processing") {
      return res.status(400).json({
        success: false,

        message: "Refund not started",
      });
    }

    if (!order.refund) {
      order.refund = {};
    }

    /* ===================================================
         RAZORPAY REFUND
      =================================================== */

    if (order.payment?.method === "Razorpay") {
      if (!order.payment?.gateway?.paymentId) {
        return res.status(400).json({
          success: false,

          message: "Razorpay payment ID missing",
        });
      }

      /*
          Prevent duplicate refund.
        */

      if (order.payment.status === "Refunded") {
        return res.status(400).json({
          success: false,

          message: "Payment has already been refunded",
        });
      }

      const refund = await razorpay.payments.refund(
        order.payment.gateway.paymentId,
        {
          amount: Math.round(Number(order.pricing.total || 0) * 100),
        },
      );

      order.refund.refundId = refund.id;
    }

    /* ===================================================
         MARK REFUND COMPLETED
      =================================================== */

    order.payment.status = "Refunded";

    order.refund.status = "Completed";

    order.refund.amount = Number(order.pricing?.total || 0);

    order.refund.refundedAt = new Date();

    order.status = "Refund Completed";

    appendStatusHistory(
      order,
      "Refund Completed",
      req.user._id,
      "Refund transferred",
    );

    await order.save();

    return res.status(200).json({
      success: true,

      message: "Refund completed",

      order,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,

      message: error.message || "Refund failed",
    });
  }
};

/* =========================================================
   SELLER ANALYTICS
========================================================= */

export const getSellerAnalytics = async (req, res) => {
  try {
    const sellerId = req.user._id;

    if (!mongoose.Types.ObjectId.isValid(sellerId)) {
      return res.status(400).json({
        success: false,

        message: "Invalid seller ID",
      });
    }

    /* ===================================================
         FIND SELLER ORDERS
      =================================================== */

    const orders = await Order.find({
      "items.sellerId": sellerId,
    }).lean();

    /* ===================================================
         SELLER ITEMS
      =================================================== */

    const sellerItems = [];

    orders.forEach((order) => {
      const items = order.items.filter(
        (item) => item.sellerId?.toString() === sellerId.toString(),
      );

      items.forEach((item) => {
        sellerItems.push({
          ...item,

          orderId: order._id,

          orderNumber: order.orderNumber,

          orderStatus: order.status,

          createdAt: order.createdAt,
        });
      });
    });

    /* ===================================================
         BASIC COUNTS
      =================================================== */

    const totalOrders = new Set(
      sellerItems.map((item) => item.orderId.toString()),
    ).size;

    const totalProducts = await Product.countDocuments({
      seller: sellerId,

      isDeleted: false,
    });

    /* ===================================================
         STATUS COUNTS
      =================================================== */

    const statusCounts = {
      pending: 0,

      confirmed: 0,

      processing: 0,

      packed: 0,

      shipped: 0,

      delivered: 0,

      cancelled: 0,

      returned: 0,
    };

    sellerItems.forEach((item) => {
      switch (item.orderStatus) {
        case "Pending Payment":
          statusCounts.pending++;
          break;

        case "Confirmed":
          statusCounts.confirmed++;
          break;

        case "Processing":
          statusCounts.processing++;
          break;

        case "Packed":
          statusCounts.packed++;
          break;

        case "Ready for Pickup":
        case "Shipped":
        case "In Transit":
        case "Out for Delivery":
          statusCounts.shipped++;
          break;

        case "Delivered":
          statusCounts.delivered++;
          break;

        case "Cancelled":
          statusCounts.cancelled++;
          break;

        case "Return Requested":
        case "Return Approved":
        case "Return Pickup Scheduled":
        case "Return Picked Up":
        case "Received by Admin":
        case "Inspection":
        case "Refund Processing":
        case "Refund Completed":
        case "Return Rejected":
          statusCounts.returned++;
          break;
      }
    });

    /* ===================================================
         SALES
      =================================================== */

    let totalSales = 0;

    sellerItems.forEach((item) => {
      const excludedStatuses = [
        "Cancelled",
        "Return Rejected",
        "Refund Completed",
      ];

      if (!excludedStatuses.includes(item.orderStatus)) {
        totalSales += Number(item.price || 0) * Number(item.quantity || 0);
      }
    });

    totalSales = money(totalSales);

    /* ===================================================
         COMMISSION
      =================================================== */

    const commission = money((totalSales * COMMISSION_RATE) / 100);

    const sellerRevenue = money(totalSales - commission);

    /* ===================================================
         LOW STOCK
      =================================================== */

    const lowStockProducts = await Product.find({
      seller: sellerId,

      isDeleted: false,

      "variants.stock": {
        $lte: 5,
      },
    })
      .select("title variants")
      .lean();

    /* ===================================================
         OUT OF STOCK
      =================================================== */

    const outOfStockProducts = await Product.find({
      seller: sellerId,

      isDeleted: false,

      variants: {
        $elemMatch: {
          stock: 0,
        },
      },
    })
      .select("title variants")
      .lean();

    return res.status(200).json({
      success: true,

      analytics: {
        overview: {
          totalProducts,

          totalOrders,

          totalSales,

          totalRevenue: sellerRevenue,

          commission,

          commissionRate: COMMISSION_RATE,
        },

        orders: {
          pending: statusCounts.pending,

          confirmed: statusCounts.confirmed,

          processing: statusCounts.processing,

          packed: statusCounts.packed,

          shipped: statusCounts.shipped,

          delivered: statusCounts.delivered,

          cancelled: statusCounts.cancelled,

          returned: statusCounts.returned,
        },

        inventory: {
          lowStock: lowStockProducts.length,

          outOfStock: outOfStockProducts.length,
        },
      },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,

      message: error.message,
    });
  }
};

/* =========================================================
   GET SELLER ORDERS
========================================================= */

export const getSellerOrders = async (req, res) => {
  try {
    const sellerId = req.user._id;

    const orders = await Order.find({
      "items.sellerId": sellerId,
    })
      .populate("userId", "firstName lastName email phone")
      .populate("items.productId", "title slug images thumbnail seller")
      .sort({
        createdAt: -1,
      });

    const sellerOrders = orders.map((order) => {
      const sellerItems = order.items.filter(
        (item) => item.sellerId?.toString() === sellerId.toString(),
      );

      const sellerTotal = sellerItems.reduce(
        (total, item) =>
          total + Number(item.price || 0) * Number(item.quantity || 0),
        0,
      );

      return {
        _id: order._id,

        orderNumber: order.orderNumber,

        userId: order.userId,

        items: sellerItems,

        status: order.status,

        paymentStatus: order.payment?.status || "Unknown",

        paymentMethod: order.payment?.method || "Unknown",

        totalAmount: money(sellerTotal),

        shippingAddress: order.deliveryAddress?.address || null,

        deliveryCustomer: order.deliveryAddress?.customer || null,

        shipping: order.shipping || null,

        createdAt: order.createdAt,

        updatedAt: order.updatedAt,
      };
    });

    return res.status(200).json({
      success: true,

      count: sellerOrders.length,

      orders: sellerOrders,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,

      message: error.message,
    });
  }
};

/* =========================================================
   GET MY ASSIGNED DELIVERIES
   GET /api/order/courier/my-deliveries
========================================================= */

export const getMyCourierDeliveries = async (req, res) => {
  try {
    const userId = req.user?._id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

    const courier = await Courier.findOne({ userId });

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier profile not found.",
      });
    }

    if (
      courier.verificationStatus !== "verified" ||
      courier.isActive !== true ||
      courier.status === "suspended"
    ) {
      return res.status(403).json({
        success: false,
        message: "Your courier account is not eligible for deliveries.",
      });
    }

    const orders = await Order.find({
      "shipping.courier": courier._id,
      status: {
        $in: [
          "Ready for Pickup",
          "Shipped",
          "In Transit",
          "Out for Delivery",
          "Delivered",
        ],
      },
      "shipping.assignmentStatus": {
        $in: ["pending", "accepted", null],
      },
    })
      .sort({ createdAt: -1 })
      .lean();

    return res.status(200).json({
      success: true,
      count: orders.length,
      orders,
    });
  } catch (error) {
    console.error("Get courier deliveries error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch your deliveries.",
    });
  }
};
export const acceptCourierDelivery = async (req, res) => {
  try {
    const userId = req.user?._id;
    const { orderId } = req.params;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

    const courier = await Courier.findOne({ userId });

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier profile not found.",
      });
    }

    if (
      courier.verificationStatus !== "verified" ||
      courier.isActive !== true ||
      courier.status === "suspended"
    ) {
      return res.status(403).json({
        success: false,
        message: "Your courier account is not eligible.",
      });
    }

    if (String(courier.activeDelivery) !== String(orderId)) {
      return res.status(409).json({
        success: false,
        message: "This delivery is no longer reserved for you.",
      });
    }

    // Change courier from available to busy.
    const reservedCourier = await Courier.findOneAndUpdate(
      {
        _id: courier._id,
        status: "available",
        activeDelivery: orderId,
        isActive: true,
        verificationStatus: "verified",
      },
      {
        $set: { status: "busy" },
      },
      { new: true }
    );

    if (!reservedCourier) {
      return res.status(409).json({
        success: false,
        message: "Courier is not available to accept this delivery.",
      });
    }

    // Accept only a pending assignment belonging to this courier.
    const order = await Order.findOneAndUpdate(
      {
        _id: orderId,
        status: "Ready for Pickup",
        "shipping.courier": courier._id,
        "shipping.assignmentStatus": "pending",
      },
      {
        $set: {
          "shipping.assignmentStatus": "accepted",
          "shipping.acceptedAt": new Date(),
          "shipping.rejectedAt": null,
          "shipping.rejectionReason": "",
        },
      },
      { new: true }
    );

    if (!order) {
      // Restore courier availability if the assignment was not accepted.
      await Courier.updateOne(
        {
          _id: courier._id,
          activeDelivery: orderId,
          status: "busy",
        },
        {
          $set: { status: "available" },
        }
      );

      return res.status(409).json({
        success: false,
        message: "This delivery request is no longer pending.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Delivery accepted successfully.",
      order,
    });
  } catch (error) {
    console.error("Accept courier delivery error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to accept delivery.",
    });
  }
};
export const rejectCourierDelivery = async (req, res) => {
  try {
    const userId = req.user?._id;
    const { orderId } = req.params;
    const reason = String(req.body?.reason || "").trim();

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

    const courier = await Courier.findOne({ userId });

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier profile not found.",
      });
    }

    if (
      courier.verificationStatus !== "verified" ||
      courier.isActive !== true ||
      courier.status === "suspended"
    ) {
      return res.status(403).json({
        success: false,
        message: "Your courier account is not eligible.",
      });
    }

    if (String(courier.activeDelivery) !== String(orderId)) {
      return res.status(409).json({
        success: false,
        message: "This delivery is no longer reserved for you.",
      });
    }

    // Release the courier's reservation first.
    const releasedCourier = await Courier.findOneAndUpdate(
      {
        _id: courier._id,
        activeDelivery: orderId,
        status: "available",
      },
      {
        $set: {
          activeDelivery: null,
          status: "available",
        },
      },
      { new: true }
    );

    if (!releasedCourier) {
      return res.status(409).json({
        success: false,
        message: "Unable to release this delivery reservation.",
      });
    }

    // Reject the pending assignment and detach the courier.
    const order = await Order.findOneAndUpdate(
      {
        _id: orderId,
        status: "Ready for Pickup",
        "shipping.courier": courier._id,
        "shipping.assignmentStatus": "pending",
      },
      {
        $set: {
          "shipping.assignmentStatus": "rejected",
          "shipping.rejectedAt": new Date(),
          "shipping.rejectionReason": reason,
          "shipping.courier": null,
          "shipping.courierName": "",
        },
      },
      { new: true }
    );

    if (!order) {
      // Restore the reservation if rejection did not complete.
      await Courier.updateOne(
        {
          _id: courier._id,
          activeDelivery: null,
          status: "available",
        },
        {
          $set: {
            activeDelivery: orderId,
            status: "available",
          },
        }
      );

      return res.status(409).json({
        success: false,
        message: "This delivery request is no longer pending.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Delivery request rejected successfully.",
      order,
    });
  } catch (error) {
    console.error("Reject courier delivery error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to reject delivery.",
    });
  }
};
/* =========================================================
   UPDATE MY DELIVERY STATUS
   PUT /api/order/courier/my-deliveries/:orderId/status
========================================================= */




/* =========================================================
   CONFIRM COURIER COD CASH COLLECTION
   PUT /api/order/courier/my-deliveries/:orderId/cash-collection
   The courier must explicitly confirm receipt before payment is
   marked Paid. This endpoint is restricted to the assigned courier.
========================================================= */
export const confirmCourierCashCollection = async (req, res) => {
  try {
    const userId = req.user?._id;
    const { orderId } = req.params;
    const { cashCollected, amount } = req.body || {};

    if (!userId) {
      return res.status(401).json({ success: false, message: "Authentication required." });
    }
    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).json({ success: false, message: "Invalid order ID." });
    }
    if (cashCollected !== true) {
      return res.status(400).json({ success: false, message: "Confirm that the cash was actually received from the customer." });
    }

    const courier = await Courier.findOne({ userId });
    if (!courier || courier.verificationStatus !== "verified" || courier.isActive !== true || courier.status === "suspended") {
      return res.status(403).json({ success: false, message: "Your courier account is not eligible." });
    }

    const order = await Order.findOne({ _id: orderId, "shipping.courier": courier._id });
    if (!order) {
      return res.status(404).json({ success: false, message: "Assigned delivery not found." });
    }
    if (order.shipping?.assignmentStatus !== "accepted") {
      return res.status(409).json({ success: false, message: "Accept this delivery before collecting payment." });
    }

    const method = String(order.payment?.method || "").trim().toLowerCase();
    if (method !== "cod" && method !== "cash on delivery") {
      return res.status(400).json({ success: false, message: "Cash collection is available only for Cash on Delivery orders." });
    }
    if (!["Out for Delivery", "Delivered"].includes(order.status)) {
      return res.status(409).json({ success: false, message: "Cash collection is available when the order is Out for Delivery or when a delivered COD order still has pending payment." });
    }
    if (order.payment?.status === "Paid") {
      return res.status(200).json({ success: true, alreadyPaid: true, message: "This order is already marked as paid.", order });
    }

    const expectedAmount = Number(order.pricing?.total || 0);
    const confirmedAmount = Number(amount);
    if (!Number.isFinite(expectedAmount) || expectedAmount <= 0 || !Number.isFinite(confirmedAmount) || Math.abs(confirmedAmount - expectedAmount) > 0.009) {
      return res.status(400).json({ success: false, message: "The confirmed cash amount does not match the order total.", expectedAmount });
    }

    const collectedAt = new Date();
    const updatedOrder = await Order.findOneAndUpdate(
      {
        _id: order._id,
        "shipping.courier": courier._id,
        "shipping.assignmentStatus": "accepted",
        status: { $in: ["Out for Delivery", "Delivered"] },
        "payment.method": { $in: ["COD", "Cash on Delivery", "cod", "cash on delivery"] },
        "payment.status": "Pending",
      },
      {
        $set: {
          "payment.status": "Paid",
          "payment.paymentDate": collectedAt,
          "payment.transactionId": `COD-${order.orderNumber || order._id}`,
          "payment.paymentFailureReason": "",
          "payment.cashCollection.collected": true,
          "payment.cashCollection.amount": expectedAmount,
          "payment.cashCollection.method": "Cash",
          "payment.cashCollection.collectedBy": userId,
          "payment.cashCollection.collectedAt": collectedAt,
        },
      },
      { new: true, runValidators: true }
    );

    if (!updatedOrder) {
      const latest = await Order.findById(orderId);
      if (latest?.payment?.status === "Paid") {
        return res.status(200).json({ success: true, alreadyPaid: true, message: "This order is already marked as paid.", order: latest });
      }
      return res.status(409).json({ success: false, message: "Payment could not be confirmed. Refresh the order and try again." });
    }

    return res.status(200).json({ success: true, message: "Cash collection confirmed. COD payment marked as Paid.", order: updatedOrder });
  } catch (error) {
    console.error("Courier COD cash collection error:", error);
    return res.status(500).json({ success: false, message: "Unable to confirm cash collection." });
  }
};

export const updateMyCourierDeliveryStatus = async (req, res) => {
  try {
    const userId = req.user?._id;
    const { orderId } = req.params;
    const { status, remark = "", deliveryOtp } = req.body || {};

    // 1. Authentication
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

    // 2. Validate order ID
    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID.",
      });
    }

    // 3. Find courier
    const courier = await Courier.findOne({ userId });

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier profile not found.",
      });
    }

    // 4. Courier eligibility
    if (
      courier.verificationStatus !== "verified" ||
      courier.isActive !== true ||
      courier.status === "suspended"
    ) {
      return res.status(403).json({
        success: false,
        message: "Your courier account is not eligible.",
      });
    }

    // 5. Allowed delivery transitions
    const allowedTransitions = {
      "Ready for Pickup": "Shipped",
      Shipped: "In Transit",
      "In Transit": "Out for Delivery",
      "Out for Delivery": "Delivered",
    };

    if (
      typeof status !== "string" ||
      !Object.values(allowedTransitions).includes(status)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid delivery status.",
      });
    }

    // 6. Find order assigned to this courier
    const order = await Order.findOne({
      _id: orderId,
      "shipping.courier": courier._id,
    }).select(
      "+deliveryOtp.hash +deliveryOtp.encryptedValue +deliveryOtp.iv +deliveryOtp.authTag"
    );

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Assigned delivery not found.",
      });
    }

    // 7. Require courier acceptance before delivery progression
    if (order.shipping?.assignmentStatus !== "accepted") {
      return res.status(409).json({
        success: false,
        code: "ASSIGNMENT_NOT_ACCEPTED",
        message:
          "You must accept this delivery assignment before updating its status.",
        assignmentStatus: order.shipping?.assignmentStatus || null,
      });
    }

    // 8. Validate next status
    const currentStatus = order.status;
    const expectedNextStatus = allowedTransitions[currentStatus];

    if (!expectedNextStatus || expectedNextStatus !== status) {
      return res.status(409).json({
        success: false,
        message: `Cannot change status from ${currentStatus} to ${status}.`,
        currentStatus,
        expectedStatus: expectedNextStatus || null,
      });
    }

    // 9. Delivery OTP is mandatory only for final delivery
    if (status === "Delivered") {
      const suppliedOtp = String(deliveryOtp || "").trim();

      if (!/^\d{6}$/.test(suppliedOtp)) {
        return res.status(400).json({
          success: false,
          code: "DELIVERY_OTP_REQUIRED",
          message: "Enter the customer's current 6-digit delivery OTP.",
        });
      }

      if (!order.deliveryOtp?.hash || !order.deliveryOtp?.expiresAt) {
        return res.status(409).json({
          success: false,
          code: "DELIVERY_OTP_NOT_GENERATED",
          message:
            "Delivery OTP is not available. Ask the customer to refresh the order screen.",
        });
      }

      if (
        new Date(order.deliveryOtp.expiresAt).getTime() <= Date.now()
      ) {
        await regenerateDeliveryOtp(order);

        return res.status(400).json({
          success: false,
          code: "DELIVERY_OTP_EXPIRED",
          message:
            "This OTP has expired. Ask the customer to use the latest OTP.",
        });
      }

      if (
        Number(order.deliveryOtp.attempts || 0) >=
        DELIVERY_OTP_MAX_ATTEMPTS
      ) {
        return res.status(429).json({
          success: false,
          code: "DELIVERY_OTP_ATTEMPTS_EXCEEDED",
          message:
            "Too many incorrect attempts. Wait for the next OTP to be generated.",
        });
      }

      const expectedHash = Buffer.from(
        String(order.deliveryOtp.hash),
        "hex"
      );

      const suppliedHash = Buffer.from(
        hashDeliveryOtp(suppliedOtp),
        "hex"
      );

      const validOtp =
        expectedHash.length === suppliedHash.length &&
        crypto.timingSafeEqual(expectedHash, suppliedHash);

      if (!validOtp) {
        order.deliveryOtp.attempts =
          Number(order.deliveryOtp.attempts || 0) + 1;

        await order.save();

        return res.status(400).json({
          success: false,
          code: "INVALID_DELIVERY_OTP",
          attemptsRemaining: Math.max(
            0,
            DELIVERY_OTP_MAX_ATTEMPTS -
              Number(order.deliveryOtp.attempts || 0)
          ),
          message: "Incorrect delivery OTP.",
        });
      }
    }

    // COD must be explicitly collected and marked Paid before delivery completion.
    if (status === "Delivered") {
      const paymentMethod = String(order.payment?.method || "").trim().toLowerCase();
      const isCod = paymentMethod === "cod" || paymentMethod === "cash on delivery";
      if (isCod && order.payment?.status !== "Paid") {
        return res.status(409).json({
          success: false,
          code: "COD_CASH_NOT_COLLECTED",
          message: "Collect the COD amount and confirm cash collection before completing delivery.",
        });
      }
    }

    // Calculate distance on the server from the immutable order pickup snapshot
    // and the customer's saved delivery coordinates. Never trust app input.
    let verifiedDistanceKm = null;
    if (status === "Delivered") {
      verifiedDistanceKm = calculateDeliveryDistanceKm(
        order.shipping?.pickupLocation,
        order.deliveryAddress?.location
      );
    }

    const now = new Date();

    // 10. Prepare timestamps
    const updateFields = {
      status,
    };

    if (status === "Shipped") {
      updateFields["shipping.shippedAt"] = now;
      updateFields["timeline.shippedAt"] = now;
    }

    if (status === "Out for Delivery") {
      updateFields["timeline.outForDeliveryAt"] = now;

      const generated = createDeliveryOtpPayload();

      updateFields["deliveryOtp.hash"] =
        generated.fields["deliveryOtp.hash"];

      updateFields["deliveryOtp.encryptedValue"] =
        generated.fields["deliveryOtp.encryptedValue"];

      updateFields["deliveryOtp.iv"] =
        generated.fields["deliveryOtp.iv"];

      updateFields["deliveryOtp.authTag"] =
        generated.fields["deliveryOtp.authTag"];

      updateFields["deliveryOtp.expiresAt"] =
        generated.fields["deliveryOtp.expiresAt"];

      updateFields["deliveryOtp.sentAt"] =
        generated.fields["deliveryOtp.sentAt"];

      updateFields["deliveryOtp.verifiedAt"] = null;
      updateFields["deliveryOtp.attempts"] = 0;
      updateFields["deliveryOtp.isVerified"] = false;

      updateFields["deliveryOtp.generation"] =
        Number(order.deliveryOtp?.generation || 0) + 1;
    }

    if (status === "Delivered") {
      updateFields["deliveryOtp.isVerified"] = true;
      updateFields["deliveryOtp.verifiedAt"] = now;
      updateFields["shipping.deliveredAt"] = now;
      updateFields.deliveredAt = now;
      updateFields["timeline.deliveredAt"] = now;
    }

    // 11. Prepare remark
    const safeRemark = String(remark ?? "").trim();

    // 12. Atomic order update + warehouse inventory commit.
    // The reservation is consumed only after a valid delivery OTP.
    const inventorySession = await mongoose.startSession();
    let updatedOrder;
    try {
      await inventorySession.withTransaction(async () => {
        if (status === "Delivered" && order.stock?.reservationStatus === "reserved") {
          const committed = await commitWarehouseReservation({ order, session: inventorySession });
          if (committed.committed) {
            order.stock.reservationStatus = "committed";
            order.stock.committedAt = committed.committedAt || now;
            order.stock.deducted = true;
            order.stock.restored = false;
            order.stock.releasedAt = null;
          }
          await order.save({ session: inventorySession });
        }

        updatedOrder = await Order.findOneAndUpdate(
      {
        _id: orderId,
        "shipping.courier": courier._id,
        "shipping.assignmentStatus": "accepted",
        status: currentStatus,
      },
      {
        $set: updateFields,
        $push: {
          statusHistory: {
            status,
            date: now,
            updatedBy: userId,
            remark: safeRemark,
          },
        },
      },
          {
            new: true,
            runValidators: true,
            session: inventorySession,
          }
        );
        if (!updatedOrder) {
          throw new Error("Order status changed during delivery. Inventory commit was rolled back; refresh and retry.");
        }
      });
    } finally {
      await inventorySession.endSession();
    }

    if (!updatedOrder) {
      return res.status(409).json({
        success: false,
        message:
          "This order was updated by another request. Refresh and try again.",
      });
    }

    // 13. Create the courier earning only after the OTP-backed Delivered
    // status has been committed successfully. Earning failures must not roll
    // back or misreport an already completed customer delivery.
    let earningResult = null;
    if (status === "Delivered") {
      try {
        earningResult = await createCourierEarning({
          courierId: courier._id,
          order: updatedOrder,
          distanceKm: verifiedDistanceKm,
          deliveredAt: now,
        });
      } catch (earningError) {
        console.error("Courier earning creation error:", {
          orderId: String(updatedOrder._id),
          courierId: String(courier._id),
          message: earningError?.message,
        });
      }
    }

    // 14. Automatically update courier availability after delivery
    if (status === "Delivered") {
      try {
        const remainingActiveDelivery = await Order.exists({
          "shipping.courier": courier._id,
          "shipping.assignmentStatus": "accepted",
          status: {
            $in: [
              "Ready for Pickup",
              "Shipped",
              "In Transit",
              "Out for Delivery",
            ],
          },
        });

        if (!remainingActiveDelivery) {
          await Courier.updateOne(
            {
              _id: courier._id,
              isActive: true,
              verificationStatus: "verified",
              status: { $in: ["busy", "available"] },
              activeDelivery: order._id,
            },
            {
              $set: {
                status: "available",
                activeDelivery: null,
              },
            }
          );
        }
      } catch (availabilityError) {
        // Delivery is already saved.
        // Do not report successful delivery as failed.
        console.error(
          "Courier availability update error:",
          availabilityError
        );
      }
    }

    // 15. Seller wallet settlement remains separate. COD collection is confirmed by the dedicated courier endpoint.

    // 16. Success response
    return res.status(200).json({
      success: true,
      message: `Delivery status updated to ${status}.`,
      ...(status === "Delivered"
        ? {
            earning: earningResult
              ? {
                  created: earningResult.created,
                  distanceKm: earningResult.earning?.distanceKm,
                  total: earningResult.earning?.total,
                  currency: earningResult.earning?.currency,
                  payoutStatus: earningResult.earning?.payoutStatus,
                }
              : {
                  created: false,
                  pendingConfiguration: true,
                },
          }
        : {}),
      order: removePrivateDeliveryOtpFields(
        updatedOrder.toObject()
      ),
    });

  } catch (error) {
    console.error("Courier delivery status error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to update delivery status.",
    });
  }
};
