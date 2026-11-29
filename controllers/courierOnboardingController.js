
import Courier from "../models/Courier.js";
import User from "../models/User.js";

/**
 * POST /api/couriers/apply
 * A logged-in customer applies to become a delivery partner.
 *
 * Security:
 * - Requires authenticated user.
 * - Requires Firebase-verified phone.
 * - Phone is sourced from the database user, never from request body.
 * - Never auto-approves a courier.
 * - Prevents duplicate courier applications.
 */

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

/**
 * Normalize service areas safely.
 */
const normalizeServiceAreas = (serviceAreas) => {
  if (serviceAreas === undefined || serviceAreas === null) {
    return [];
  }

  if (!Array.isArray(serviceAreas)) {
    return null;
  }

  if (serviceAreas.length > MAX_SERVICE_AREAS) {
    return null;
  }

  const normalized = [];

  for (const area of serviceAreas) {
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
  const uniqueAreas = [
    ...new Map(
      normalized.map((area) => [
        area.toLowerCase(),
        area,
      ])
    ).values(),
  ];

  return uniqueAreas;
};

/**
 * Safe courier response for application endpoints.
 * Never returns KYC documents, Aadhaar details, license details,
 * or internal admin notes.
 */
const safeCourierApplication = (courier) => {
  if (!courier) {
    return null;
  }

  return {
    id: courier._id,
    userId: courier.userId,
    name: courier.name,
    phone: courier.phone,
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

/**
 * POST /api/couriers/apply
 *
 * Logged-in customer applies to become a courier.
 */
export const applyAsCourier = async (req, res) => {
  try {
    const userId = req.user?._id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }

    const body = req.body || {};

    const {
      name,
        vehicleType,
      vehicleNumber,
        serviceAreas,
    } = body;

    // --------------------------------------------------
    // 1. Validate name
    // --------------------------------------------------

    if (
      typeof name !== "string" ||
      !name.trim()
    ) {
      return res.status(400).json({
        success: false,
        message: "Name is required",
      });
    }

    const normalizedName = name
      .trim()
      .replace(/\s+/g, " ");

    if (normalizedName.length > MAX_NAME_LENGTH) {
      return res.status(400).json({
        success: false,
        message: `Name cannot exceed ${MAX_NAME_LENGTH} characters`,
      });
    }

    // --------------------------------------------------
    // 2. Validate vehicle type
    // --------------------------------------------------

    const selectedVehicleType = vehicleType || "Bike";

    if (
      !ALLOWED_VEHICLE_TYPES.includes(
        selectedVehicleType
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid vehicle type",
      });
    }

    // --------------------------------------------------
    // 3. Validate vehicle number
    // --------------------------------------------------

    let normalizedVehicleNumber = "";

    if (selectedVehicleType !== "Cycle") {
      if (
        vehicleNumber !== undefined &&
        typeof vehicleNumber !== "string"
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid vehicle number",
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
          message: "Vehicle number is too long",
        });
      }
    }

    // --------------------------------------------------
    // 4. Validate service areas
    // --------------------------------------------------

    const normalizedAreas = normalizeServiceAreas(
      serviceAreas
    );

    if (normalizedAreas === null) {
      return res.status(400).json({
        success: false,
        message:
          "Invalid service areas. Maximum 20 areas allowed, each up to 80 characters.",
      });
    }

    // --------------------------------------------------
    // 5. Check existing courier application
    // --------------------------------------------------

    const existingCourier = await Courier.findOne({
      userId,
    }).select("_id verificationStatus");

    if (existingCourier) {
      return res.status(409).json({
        success: false,
        message: "You already have a courier application",
        verificationStatus:
          existingCourier.verificationStatus,
      });
    }

    // --------------------------------------------------
    // 6. Fetch authenticated User
    // --------------------------------------------------

    const user = await User.findById(userId).select(
      "_id phone isPhoneVerified isVerified role isBlocked isDeleted"
    );

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User account not found",
      });
    }

    // --------------------------------------------------
    // 7. Require verified phone
    // --------------------------------------------------

    if (
      user.isPhoneVerified !== true ||
      typeof user.phone !== "string" ||
      !user.phone.trim()
    ) {
      return res.status(403).json({
        success: false,
        message: "Verified phone number required",
      });
    }

    // Phone is trusted because it comes from the authenticated
    // User record and is verified through Firebase.
    const verifiedPhone = user.phone.trim();

    // --------------------------------------------------
    // 8. Create courier application
    // --------------------------------------------------

    const courier = await Courier.create({
      userId,

      name: normalizedName,

      // Never accept phone number from frontend.
      phone: verifiedPhone,

      vehicleType: selectedVehicleType,

      vehicleNumber:
        selectedVehicleType === "Cycle"
          ? ""
          : normalizedVehicleNumber,

      serviceAreas: normalizedAreas,

      // Applications are NEVER automatically approved.
      verificationStatus: "pending",

      status: "offline",

      isActive: true,

      documents: {
        aadhaar: {
          verified: false,
        },
        drivingLicense: {
          verified: false,
        },
      },
    });

    // --------------------------------------------------
    // 9. Safe response
    // --------------------------------------------------

    return res.status(201).json({
      success: true,
      message:
        "Delivery partner application submitted successfully",
      courier: {
        id: courier._id,
        name: courier.name,
        vehicleType: courier.vehicleType,
        verificationStatus:
          courier.verificationStatus,
        status: courier.status,
        createdAt: courier.createdAt,
      },
    });
  } catch (error) {
    // MongoDB duplicate-key race condition protection.
    if (error?.code === 11000) {
      return res.status(409).json({
        success: false,
        message:
          "A courier application already exists for this account",
      });
    }

    console.error(
      "Courier application error:",
      error?.message
    );

    return res.status(500).json({
      success: false,
      message: "Unable to submit courier application",
    });
  }
};

/**
 * GET /api/couriers/my-application
 *
 * Logged-in user retrieves their own courier application.
 *
 * Never returns:
 * - Aadhaar document details
 * - Driving license details
 * - Internal admin notes
 * - Sensitive verification document data
 */
export const getMyCourierApplication = async (
  req,
  res
) => {
  try {
    const userId = req.user?._id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }

    const courier = await Courier.findOne({
      userId,
    });

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier application not found",
      });
    }

    return res.status(200).json({
      success: true,
      courier: safeCourierApplication(courier),
    });
  } catch (error) {
    console.error(
      "Get courier application error:",
      error?.message
    );

    return res.status(500).json({
      success: false,
      message: "Unable to fetch courier application",
    });
  }
};
