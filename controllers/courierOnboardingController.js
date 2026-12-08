
import Courier from "../models/Courier.js";
import User from "../models/User.js";
import {
  cleanupUploadedAssets,
} from "../middleware/courierUploadMiddleware.js";

/* =========================================
   CONFIGURATION
========================================= */

const ALLOWED_VEHICLE_TYPES = [
  "Bike",
  "Scooter",
  "Cycle",
  "Auto",
  "Car",
  "Van",
  "Other",
];

const MAX_SERVICE_AREAS = 20;
const MAX_SERVICE_AREA_LENGTH = 80;
const MAX_NAME_LENGTH = 100;
const MAX_VEHICLE_NUMBER_LENGTH = 30;

/* =========================================
   NORMALIZE SERVICE AREAS

   Supports:
   - Normal JSON array
   - JSON string from FormData
========================================= */

const normalizeServiceAreas = (serviceAreas) => {
  if (serviceAreas === undefined || serviceAreas === null) {
    return [];
  }

  let areas = serviceAreas;

  // Multipart FormData sends arrays as strings.
  if (typeof areas === "string") {
    try {
      areas = JSON.parse(areas);
    } catch {
      return null;
    }
  }

  if (!Array.isArray(areas)) {
    return null;
  }

  if (areas.length > MAX_SERVICE_AREAS) {
    return null;
  }

  const normalized = [];

  for (const area of areas) {
    if (typeof area !== "string") {
      return null;
    }

    const trimmedArea = area.trim();

    if (!trimmedArea) {
      continue;
    }

    if (trimmedArea.length > MAX_SERVICE_AREA_LENGTH) {
      return null;
    }

    normalized.push(trimmedArea);
  }

  // Remove duplicate areas (case-insensitive).
  return [
    ...new Map(
      normalized.map((area) => [
        area.toLowerCase(),
        area,
      ]),
    ).values(),
  ];
};

/* =========================================
   SAFE COURIER RESPONSE
========================================= */

const safeCourierApplication = (courier) => {
  if (!courier) return null;

  return {
    id: courier._id,
    name: courier.name,
    phone: courier.phone,
    photo: courier.photo || "",
    vehicleType: courier.vehicleType,
    vehicleNumber: courier.vehicleNumber,
    serviceAreas: courier.serviceAreas,
    verificationStatus: courier.verificationStatus,
    status: courier.status,
    isActive: courier.isActive,
    rejectionReason: courier.rejectionReason || "",
    createdAt: courier.createdAt,
    updatedAt: courier.updatedAt,
  };
};

/* =========================================
   APPLY AS COURIER
   POST /api/couriers/apply

   Requirements:
   - Authenticated account
   - Non-admin account
   - Active account
   - Firebase-verified phone
   - Required profile selfie
   - No existing courier profile
========================================= */

export const applyAsCourier = async (req, res) => {
  let applicationCreated = false;

  try {
    /* =====================================
       1. AUTHENTICATION
    ===================================== */

    const userId = req.user?._id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

    /* =====================================
       2. FETCH USER ACCOUNT
    ===================================== */

    const user = await User.findById(userId).select(
      "_id phone isPhoneVerified role isBlocked isDeleted",
    );

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User account not found.",
      });
    }

    /* =====================================
       3. ACCOUNT AVAILABILITY
    ===================================== */

    if (user.isBlocked || user.isDeleted) {
      return res.status(403).json({
        success: false,
        message: "Your account is unavailable.",
      });
    }

    if (user.role === "admin") {
      return res.status(403).json({
        success: false,
        message: "Admin accounts cannot apply as couriers.",
      });
    }

    /* =====================================
       4. VERIFIED PHONE
    ===================================== */

    if (
      user.isPhoneVerified !== true ||
      typeof user.phone !== "string" ||
      !user.phone.trim()
    ) {
      return res.status(403).json({
        success: false,
        message: "Verified phone number required.",
      });
    }

    const verifiedPhone = user.phone.trim();

    /* =====================================
       5. PROFILE PHOTO
    ===================================== */

    const photoFile = req.files?.photo?.[0];

    const photoUrl =
      photoFile?.secure_url ||
      photoFile?.path ||
      "";

    if (!photoUrl) {
      return res.status(400).json({
        success: false,
        message: "Please capture and upload your profile selfie.",
      });
    }

    /* =====================================
       6. READ REQUEST BODY
    ===================================== */

    const body = req.body || {};

    const {
      name,
      vehicleType,
      vehicleNumber,
      serviceAreas,
    } = body;

    /* =====================================
       7. VALIDATE NAME
    ===================================== */

    if (typeof name !== "string" || !name.trim()) {
      return res.status(400).json({
        success: false,
        message: "Name is required.",
      });
    }

    const normalizedName = name
      .trim()
      .replace(/\s+/g, " ");

    if (normalizedName.length > MAX_NAME_LENGTH) {
      return res.status(400).json({
        success: false,
        message: `Name cannot exceed ${MAX_NAME_LENGTH} characters.`,
      });
    }

    /* =====================================
       8. VALIDATE VEHICLE TYPE
    ===================================== */

    const selectedVehicleType = vehicleType || "Bike";

    if (!ALLOWED_VEHICLE_TYPES.includes(selectedVehicleType)) {
      return res.status(400).json({
        success: false,
        message: "Invalid vehicle type.",
      });
    }

    /* =====================================
       9. VALIDATE VEHICLE NUMBER
    ===================================== */

    let normalizedVehicleNumber = "";

    if (selectedVehicleType !== "Cycle") {
      if (
        vehicleNumber !== undefined &&
        typeof vehicleNumber !== "string"
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid vehicle number.",
        });
      }

      normalizedVehicleNumber = (vehicleNumber || "")
        .trim()
        .replace(/\s+/g, "")
        .toUpperCase();

      if (
        normalizedVehicleNumber.length >
        MAX_VEHICLE_NUMBER_LENGTH
      ) {
        return res.status(400).json({
          success: false,
          message: "Vehicle number is too long.",
        });
      }
    }

    /* =====================================
       10. VALIDATE SERVICE AREAS
    ===================================== */

    const normalizedAreas =
      normalizeServiceAreas(serviceAreas);

    if (normalizedAreas === null) {
      return res.status(400).json({
        success: false,
        message:
          "Invalid service areas. Maximum 20 areas allowed, each up to 80 characters.",
      });
    }

    /* =====================================
       11. CHECK EXISTING APPLICATION
    ===================================== */

    const existingCourier = await Courier.findOne({
      userId,
    }).select("_id verificationStatus");

    if (existingCourier) {
      return res.status(409).json({
        success: false,
        message: "You already have a courier application.",
        verificationStatus:
          existingCourier.verificationStatus,
      });
    }

    /* =====================================
       12. CREATE COURIER PROFILE
    ===================================== */

    const courier = await Courier.create({
      userId,

      name: normalizedName,
      phone: verifiedPhone,

      // Cloudinary profile photo URL.
      photo: photoUrl,

      vehicleType: selectedVehicleType,

      vehicleNumber:
        selectedVehicleType === "Cycle"
          ? ""
          : normalizedVehicleNumber,

      serviceAreas: normalizedAreas,

      verificationStatus: "pending",
      status: "offline",
      isActive: false,
      isLocationSharing: false,

      documents: {
        aadhaar: {
          verified: false,
        },
        drivingLicense: {
          verified: false,
        },
      },
    });

    applicationCreated = true;

    /* =====================================
       13. SEND SAFE RESPONSE
    ===================================== */

    return res.status(201).json({
      success: true,

      message:
        "Courier application submitted successfully. Please upload your identity documents.",

      courier: safeCourierApplication(courier),
    });

  } catch (error) {
    /* =====================================
       14. DUPLICATE APPLICATION
    ===================================== */

    if (error?.code === 11000) {
      return res.status(409).json({
        success: false,
        message:
          "A courier application already exists for this account.",
      });
    }

    console.error(
      "Courier application error:",
      error?.message,
    );

    return res.status(500).json({
      success: false,
      message: "Unable to submit courier application.",
    });

  } finally {
    /* =====================================
       15. CLEANUP FAILED PHOTO UPLOAD
    ===================================== */

    if (
      !applicationCreated &&
      req.photoUploadedAssets?.length
    ) {
      await cleanupUploadedAssets(
        req.photoUploadedAssets,
      );
    }
  }
};

/* =========================================
   GET MY COURIER APPLICATION
   GET /api/couriers/my-application
========================================= */

export const getMyCourierApplication = async (req, res) => {
  try {
    /* =====================================
       1. AUTHENTICATION
    ===================================== */

    const userId = req.user?._id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

    /* =====================================
       2. FETCH OWN APPLICATION
    ===================================== */

    const courier = await Courier.findOne({
      userId,
    });

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier application not found.",
      });
    }

    /* =====================================
       3. SAFE RESPONSE
    ===================================== */

    return res.status(200).json({
      success: true,
      courier: safeCourierApplication(courier),
    });

  } catch (error) {
    console.error(
      "Get courier application error:",
      error?.message,
    );

    return res.status(500).json({
      success: false,
      message: "Unable to fetch courier application.",
    });
  }
};
