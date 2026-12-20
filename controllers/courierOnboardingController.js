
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
  const startedAt = Date.now();
  const requestId =
    req.headers["x-request-id"] ||
    req.id ||
    `courier-apply-${startedAt}`;

  // Never log passwords, tokens, phone numbers, full request bodies,
  // or private Cloudinary URLs.
  const log = (stage, details = {}) => {
    console.log("[COURIER_APPLY]", {
      requestId,
      stage,
      elapsedMs: Date.now() - startedAt,
      ...details,
    });
  };

  const reject = (statusCode, message, stage, extra = {}) => {
    log(stage, { statusCode, message, ...extra });
    return res.status(statusCode).json({
      success: false,
      message,
      ...extra.response,
    });
  };

  log("REQUEST_RECEIVED", {
    method: req.method,
    path: req.originalUrl,
    contentType: req.headers["content-type"] || "unknown",
    authenticated: Boolean(req.user?._id),
    bodyKeys: Object.keys(req.body || {}),
    uploadedFileFields: Object.keys(req.files || {}),
    photoFileCount: req.files?.photo?.length || 0,
  });

  try {
    /* =====================================
       1. AUTHENTICATION
    ===================================== */

    const userId = req.user?._id;

    if (!userId) {
      return reject(401, "Authentication required.", "AUTHENTICATION_FAILED");
    }

    log("AUTHENTICATION_PASSED");

    /* =====================================
       2. FETCH USER ACCOUNT
    ===================================== */

    log("USER_LOOKUP_STARTED");

    const user = await User.findById(userId).select(
      "_id phone isPhoneVerified role isBlocked isDeleted",
    );

    if (!user) {
      return reject(404, "User account not found.", "USER_NOT_FOUND");
    }

    log("USER_LOOKUP_SUCCESS", {
      phoneVerified: user.isPhoneVerified === true,
      role: user.role,
      isBlocked: Boolean(user.isBlocked),
      isDeleted: Boolean(user.isDeleted),
    });

    /* =====================================
       3. ACCOUNT AVAILABILITY
    ===================================== */

    if (user.isBlocked || user.isDeleted) {
      return reject(403, "Your account is unavailable.", "ACCOUNT_UNAVAILABLE");
    }

    if (user.role === "admin") {
      return reject(
        403,
        "Admin accounts cannot apply as couriers.",
        "ADMIN_APPLICATION_BLOCKED",
      );
    }

    /* =====================================
       4. VERIFIED PHONE
    ===================================== */

    if (
      user.isPhoneVerified !== true ||
      typeof user.phone !== "string" ||
      !user.phone.trim()
    ) {
      return reject(
        403,
        "Verified phone number required.",
        "PHONE_VERIFICATION_FAILED",
        {
          phoneVerified: user.isPhoneVerified === true,
          phonePresent: Boolean(user.phone),
        },
      );
    }

    const verifiedPhone = user.phone.trim();
    log("PHONE_VERIFICATION_PASSED");

    /* =====================================
       5. PROFILE PHOTO
    ===================================== */

    const photoFile = req.files?.photo?.[0];

    const photoUrl =
      photoFile?.secure_url ||
      photoFile?.path ||
      "";

    log("PHOTO_UPLOAD_CHECK", {
      photoPresent: Boolean(photoUrl),
      fileCount: req.files?.photo?.length || 0,
      fileSize: photoFile?.size || null,
      mimeType: photoFile?.mimetype || null,
      hasSecureUrl: Boolean(photoFile?.secure_url),
      hasPath: Boolean(photoFile?.path),
    });

    if (!photoUrl) {
      return reject(
        400,
        "Please capture and upload your profile selfie.",
        "PHOTO_MISSING",
      );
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

    log("REQUEST_DATA_RECEIVED", {
      namePresent: typeof name === "string" && Boolean(name.trim()),
      vehicleType: vehicleType || "Bike",
      vehicleNumberPresent: Boolean(vehicleNumber),
      serviceAreasType: Array.isArray(serviceAreas)
        ? "array"
        : typeof serviceAreas,
      serviceAreasCount: Array.isArray(serviceAreas)
        ? serviceAreas.length
        : typeof serviceAreas === "string"
          ? "string"
          : 0,
    });

    /* =====================================
       7. VALIDATE NAME
    ===================================== */

    if (typeof name !== "string" || !name.trim()) {
      return reject(400, "Name is required.", "NAME_VALIDATION_FAILED");
    }

    const normalizedName = name
      .trim()
      .replace(/\s+/g, " ");

    if (normalizedName.length > MAX_NAME_LENGTH) {
      return reject(
        400,
        `Name cannot exceed ${MAX_NAME_LENGTH} characters.`,
        "NAME_TOO_LONG",
        { nameLength: normalizedName.length },
      );
    }

    log("NAME_VALIDATION_PASSED");

    /* =====================================
       8. VALIDATE VEHICLE TYPE
    ===================================== */

    const selectedVehicleType = vehicleType || "Bike";

    if (!ALLOWED_VEHICLE_TYPES.includes(selectedVehicleType)) {
      return reject(
        400,
        "Invalid vehicle type.",
        "VEHICLE_TYPE_INVALID",
        { receivedVehicleType: selectedVehicleType },
      );
    }

    log("VEHICLE_TYPE_VALIDATION_PASSED", {
      vehicleType: selectedVehicleType,
    });

    /* =====================================
       9. VALIDATE VEHICLE NUMBER
    ===================================== */

    let normalizedVehicleNumber = "";

    if (selectedVehicleType !== "Cycle") {
      if (
        vehicleNumber !== undefined &&
        typeof vehicleNumber !== "string"
      ) {
        return reject(
          400,
          "Invalid vehicle number.",
          "VEHICLE_NUMBER_INVALID_TYPE",
          { receivedType: typeof vehicleNumber },
        );
      }

      normalizedVehicleNumber = (vehicleNumber || "")
        .trim()
        .replace(/\s+/g, "")
        .toUpperCase();

      if (
        normalizedVehicleNumber.length >
        MAX_VEHICLE_NUMBER_LENGTH
      ) {
        return reject(
          400,
          "Vehicle number is too long.",
          "VEHICLE_NUMBER_TOO_LONG",
          { vehicleNumberLength: normalizedVehicleNumber.length },
        );
      }
    }

    log("VEHICLE_NUMBER_VALIDATION_PASSED", {
      vehicleNumberRequired: selectedVehicleType !== "Cycle",
      vehicleNumberPresent: Boolean(normalizedVehicleNumber),
    });

    /* =====================================
       10. VALIDATE SERVICE AREAS
    ===================================== */

    const normalizedAreas = normalizeServiceAreas(serviceAreas);

    if (normalizedAreas === null) {
      return reject(
        400,
        "Invalid service areas. Maximum 20 areas allowed, each up to 80 characters.",
        "SERVICE_AREAS_VALIDATION_FAILED",
      );
    }

    log("SERVICE_AREAS_VALIDATION_PASSED", {
      serviceAreasCount: normalizedAreas.length,
    });

    /* =====================================
       11. CHECK EXISTING APPLICATION
    ===================================== */

    log("EXISTING_APPLICATION_CHECK_STARTED");

    const existingCourier = await Courier.findOne({
      userId,
    }).select("_id verificationStatus");

    if (existingCourier) {
      return reject(
        409,
        "You already have a courier application.",
        "DUPLICATE_APPLICATION",
        {
          verificationStatus: existingCourier.verificationStatus,
          response: {
            verificationStatus: existingCourier.verificationStatus,
          },
        },
      );
    }

    log("NO_EXISTING_APPLICATION");

    /* =====================================
       12. CREATE COURIER PROFILE
    ===================================== */

    log("COURIER_CREATE_STARTED", {
      vehicleType: selectedVehicleType,
      serviceAreasCount: normalizedAreas.length,
      photoPresent: Boolean(photoUrl),
    });

    const courier = await Courier.create({
      userId,
      name: normalizedName,
      phone: verifiedPhone,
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

    log("COURIER_CREATE_SUCCESS", {
      courierId: String(courier._id),
      verificationStatus: courier.verificationStatus,
    });

    /* =====================================
       13. SEND SAFE RESPONSE
    ===================================== */

    log("RESPONSE_SUCCESS", {
      statusCode: 201,
      totalElapsedMs: Date.now() - startedAt,
    });

    return res.status(201).json({
      success: true,
      message:
        "Courier application submitted successfully. Please upload your identity documents.",
      courier: safeCourierApplication(courier),
    });
  } catch (error) {
    /* =====================================
       14. ERROR HANDLING
    ===================================== */

    if (error?.code === 11000) {
      log("DUPLICATE_KEY_ERROR", {
        code: error.code,
        keyPattern: error.keyPattern || null,
        keyValueFields: error.keyValue
          ? Object.keys(error.keyValue)
          : [],
      });

      return res.status(409).json({
        success: false,
        message:
          "A courier application already exists for this account.",
      });
    }

    console.error("[COURIER_APPLY] UNHANDLED_ERROR", {
      requestId,
      elapsedMs: Date.now() - startedAt,
      name: error?.name,
      message: error?.message,
      code: error?.code,
      stack: error?.stack,
    });

    return res.status(500).json({
      success: false,
      message: "Unable to submit courier application.",
      // Helpful for matching the API response with Render logs.
      requestId,
    });
  } finally {
    /* =====================================
       15. CLEANUP FAILED PHOTO UPLOAD
    ===================================== */

    if (
      !applicationCreated &&
      req.photoUploadedAssets?.length
    ) {
      log("PHOTO_CLEANUP_STARTED", {
        assetCount: req.photoUploadedAssets.length,
      });

      try {
        await cleanupUploadedAssets(req.photoUploadedAssets);
        log("PHOTO_CLEANUP_SUCCESS");
      } catch (cleanupError) {
        console.error("[COURIER_APPLY] PHOTO_CLEANUP_FAILED", {
          requestId,
          message: cleanupError?.message,
          stack: cleanupError?.stack,
        });
      }
    }

    log("REQUEST_FINISHED", {
      applicationCreated,
      totalElapsedMs: Date.now() - startedAt,
    });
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
    console.error("[GET_MY_COURIER_APPLICATION] ERROR", {
      message: error?.message,
      name: error?.name,
      code: error?.code,
      stack: error?.stack,
    });

    return res.status(500).json({
      success: false,
      message: "Unable to fetch courier application.",
    });
  }
};