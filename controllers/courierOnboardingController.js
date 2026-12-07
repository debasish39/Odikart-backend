import Courier from "../models/Courier.js";
import User from "../models/User.js";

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
========================================= */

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
  return [
    ...new Map(normalized.map((area) => [area.toLowerCase(), area])).values(),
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
   - No existing courier profile
========================================= */

export const applyAsCourier = async (req, res) => {
  try {
    // 1. AUTHENTICATION

    const userId = req.user?._id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

    // 2. FETCH USER ACCOUNT

    const user = await User.findById(userId).select(
      "_id phone isPhoneVerified role isBlocked isDeleted",
    );

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User account not found.",
      });
    }

    // 3. ACCOUNT AVAILABILITY

    if (user.isBlocked || user.isDeleted) {
      return res.status(403).json({
        success: false,
        message: "Your account is unavailable.",
      });
    }

    // Admin accounts cannot register as couriers.
    if (user.role === "admin") {
      return res.status(403).json({
        success: false,
        message: "Admin accounts cannot apply as couriers.",
      });
    }

    // 4. REQUIRE VERIFIED PHONE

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

    // Phone comes from the authenticated database account.
    const verifiedPhone = user.phone.trim();

    // 5. READ REQUEST BODY

    const body = req.body || {};

    const { name, vehicleType, vehicleNumber, serviceAreas } = body;

    // 6. VALIDATE NAME

    if (typeof name !== "string" || !name.trim()) {
      return res.status(400).json({
        success: false,
        message: "Name is required.",
      });
    }

    const normalizedName = name.trim().replace(/\s+/g, " ");

    if (normalizedName.length > MAX_NAME_LENGTH) {
      return res.status(400).json({
        success: false,
        message: `Name cannot exceed ${MAX_NAME_LENGTH} characters.`,
      });
    }

    // 7. VALIDATE VEHICLE TYPE

    const selectedVehicleType = vehicleType || "Bike";

    if (!ALLOWED_VEHICLE_TYPES.includes(selectedVehicleType)) {
      return res.status(400).json({
        success: false,
        message: "Invalid vehicle type.",
      });
    }

    // 8. VALIDATE VEHICLE NUMBER

    let normalizedVehicleNumber = "";

    if (selectedVehicleType !== "Cycle") {
      if (vehicleNumber !== undefined && typeof vehicleNumber !== "string") {
        return res.status(400).json({
          success: false,
          message: "Invalid vehicle number.",
        });
      }

      normalizedVehicleNumber = (vehicleNumber || "")
        .trim()
        .replace(/\s+/g, "")
        .toUpperCase();

      if (normalizedVehicleNumber.length > MAX_VEHICLE_NUMBER_LENGTH) {
        return res.status(400).json({
          success: false,
          message: "Vehicle number is too long.",
        });
      }
    }

    // 9. VALIDATE SERVICE AREAS

    const normalizedAreas = normalizeServiceAreas(serviceAreas);

    if (normalizedAreas === null) {
      return res.status(400).json({
        success: false,
        message:
          "Invalid service areas. Maximum 20 areas allowed, each up to 80 characters.",
      });
    }

    // 10. CHECK EXISTING APPLICATION

    const existingCourier = await Courier.findOne({
      userId,
    }).select("_id verificationStatus");

    if (existingCourier) {
      return res.status(409).json({
        success: false,
        message: "You already have a courier application.",
        verificationStatus: existingCourier.verificationStatus,
      });
    }

    // 11. CREATE COURIER PROFILE

 const courier = await Courier.create({
  userId,
  name: normalizedName,
  phone: verifiedPhone,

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

    // 12. SEND SAFE RESPONSE

    return res.status(201).json({
      success: true,
      message:
        "Courier application submitted successfully. Please wait for admin verification.",

      courier: {
        id: courier._id,
        name: courier.name,
        vehicleType: courier.vehicleType,
        verificationStatus: courier.verificationStatus,
        status: courier.status,
        createdAt: courier.createdAt,
      },
    });
  } catch (error) {
    // Protect against duplicate-key race conditions.
    if (error?.code === 11000) {
      return res.status(409).json({
        success: false,
        message: "A courier application already exists for this account.",
      });
    }

    console.error("Courier application error:", error?.message);

    return res.status(500).json({
      success: false,
      message: "Unable to submit courier application.",
    });
  }
};

/* =========================================
   GET MY COURIER APPLICATION
   GET /api/couriers/my-application
========================================= */

export const getMyCourierApplication = async (req, res) => {
  try {
    // 1. AUTHENTICATION

    const userId = req.user?._id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

    // 2. FETCH ONLY THE AUTHENTICATED USER'S APPLICATION

    const courier = await Courier.findOne({
      userId,
    });

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier application not found.",
      });
    }

    // 3. RETURN SAFE APPLICATION DATA

    return res.status(200).json({
      success: true,
      courier: safeCourierApplication(courier),
    });
  } catch (error) {
    console.error("Get courier application error:", error?.message);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch courier application.",
    });
  }
};
