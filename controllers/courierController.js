import mongoose from "mongoose";
import Courier from "../models/Courier.js";
import Order from "../models/Order.js";
import User from "../models/User.js";

/* =========================================================
   CONFIG
========================================================= */

const MAX_NAME_LENGTH = 120;
const MAX_PHONE_LENGTH = 20;
const MAX_VEHICLE_NUMBER_LENGTH = 30;
const MAX_AREA_LENGTH = 150;
const MAX_AREAS = 100;
const MAX_NOTE_LENGTH = 1000;
const MAX_REJECTION_REASON_LENGTH = 1000;

const ALLOWED_VEHICLE_TYPES = [
  "Bike",
  "Scooter",
  "Cycle",
  "Auto",
  "Car",
  "Van",
  "Other",
];

const ACTIVE_DELIVERY_STATUSES = [
  "Ready for Pickup",
  "Shipped",
  "In Transit",
  "Out for Delivery",
];

/* =========================================================
   DEBUG LOGGING
   Set COURIER_DEBUG=false in .env to disable these logs.
========================================================= */

const COURIER_DEBUG =
  String(process.env.COURIER_DEBUG ?? "false").toLowerCase() === "true";

const courierDebug = (label, data = {}) => {
  if (!COURIER_DEBUG) return;

  const sensitiveKeyPattern =
    /aadhaar|aadhar|license|licence|document|token|password|secret|authorization|cookie|phone|mobile|email|latitude|longitude|\blat\b|\blng\b|\blon\b|location|coordinates|filepath|filename|url|otp|otpcode|reset/i;

  const redactSensitiveData = (key, value) => {
    if (sensitiveKeyPattern.test(key)) {
      return value == null ? value : "[REDACTED]";
    }

    if (key === "buffer" || key === "stream") {
      return "[FILE]";
    }

    return value;
  };

  console.log(`[COURIER DEBUG] ${label}`);

  try {
    const safeData = JSON.stringify(
      data,
      redactSensitiveData,
      2
    );

    console.log(safeData ?? "[No debug data]");
  } catch {
    // Never print the original object on serialization failure.
    console.log("[Debug data omitted - serialization failed]");
  }
};

const courierDebugError = (label, error) => {
  // Avoid logging sensitive document values, upload URLs, or stack traces.
  console.error(`[COURIER ERROR] ${label}`, {
    name: error?.name,
    code: error?.code,
  });
};

/* =========================================================
   HELPERS
========================================================= */

const isValidObjectId = (id) => {
  return (
    Boolean(id) &&
    mongoose.Types.ObjectId.isValid(id)
  );
};

const normalizeText = (
  value,
  maxLength
) => {
  return String(value ?? "")
    .trim()
    .slice(0, maxLength);
};

const normalizePhone = (value) => {
  return String(value ?? "")
    .trim()
    .replace(/[^\d+]/g, "")
    .slice(0, MAX_PHONE_LENGTH);
};

const normalizeVehicleNumber = (value) => {
  return String(value ?? "")
    .trim()
    .toUpperCase()
    .slice(0, MAX_VEHICLE_NUMBER_LENGTH);
};

const isAdmin = (req) => {
  return req.user?.role === "admin";
};

const isCourier = (req) => {
  return Boolean(req.courier?._id);
};

/* Resolve the courier profile through the authenticated User account. */
const getAuthenticatedCourier = (req) => {
  if (!req.user?._id || !isCourier(req)) return null;
  return Courier.findOne({ userId: req.user._id }).select(
    "+documents.aadhaar.publicId +documents.drivingLicense.publicId"
  );
};

const sendServerError = (
  res,
  error,
  context
) => {
  courierDebugError(context, error);

  return res.status(500).json({
    success: false,
    message:
      "An unexpected error occurred",
  });
};

/* =========================================================
   COURIER VERIFICATION HELPERS
========================================================= */

const hasAadhaar = (courier) =>
  Boolean(courier?.documents?.aadhaar?.publicId);

const hasDrivingLicense = (courier) =>
  Boolean(courier?.documents?.drivingLicense?.publicId);

const isDocumentsVerified = (courier) => {
  if (!courier) return false;

  const aadhaar = courier.documents?.aadhaar;
  const aadhaarVerified =
    aadhaar?.verified === true &&
    aadhaar?.verificationStatus === "verified" &&
    Boolean(aadhaar?.publicId);

  if (courier.vehicleType === "Cycle") {
    return aadhaarVerified;
  }

  const license = courier.documents?.drivingLicense;
  const licenseVerified =
    license?.verified === true &&
    license?.verificationStatus === "verified" &&
    Boolean(license?.publicId);

  return aadhaarVerified && licenseVerified;
};

const isCourierVerified = (courier) => {
  return Boolean(
    courier &&
    courier.verificationStatus === "verified" &&
    isDocumentsVerified(courier)
  );
};

/* =========================================================
   SANITIZE COURIER
========================================================= */

const sanitizeCourier = (courier) => {
  if (!courier) {
    return null;
  }

  const data =
    typeof courier.toObject ===
    "function"
      ? courier.toObject()
      : { ...courier };

  /*
    NEVER expose verification documents
    through normal courier APIs.
  */

  if (data.documents) {
    delete data.documents;
  }

  /*
    Remove possible sensitive fields.
  */

  delete data.apiKey;

  delete data.aadhaarNumber;

  delete data.drivingLicenseNumber;

  return data;
};

/* =========================================================
   SANITIZE COURIER FOR CUSTOMER
========================================================= */

const sanitizeCourierForCustomer = (
  courier
) => {
  if (!courier) {
    return null;
  }

  return {
    _id: courier._id,
    name: courier.name,
    photo: courier.photo || "",
    vehicleType:
      courier.vehicleType || "",
    vehicleNumber:
      courier.vehicleNumber || "",

    rating:
      typeof courier.rating ===
      "number"
        ? courier.rating
        : 5,

    totalDeliveries:
      courier.totalDeliveries || 0,

    showPhoneToCustomer:
      courier.showPhoneToCustomer ===
      true,

    phone:
      courier.showPhoneToCustomer ===
      true
        ? courier.phone
        : undefined,

    // Live location is omitted from public profiles; use authorized tracking only.
  };
};

/* =========================================================
   VALIDATE COURIER INPUT
========================================================= */

const validateCourierInput = (
  body = {},
  { isCreate = false } = {}
) => {
  /* =========================
     NAME
  ========================= */

  if (
    isCreate ||
    body.name !== undefined
  ) {
    const name = normalizeText(
      body.name,
      MAX_NAME_LENGTH
    );

    if (name.length < 2) {
      return "Courier name must be at least 2 characters";
    }
  }

  /* =========================
     PHONE
  ========================= */

  if (
    isCreate ||
    body.phone !== undefined
  ) {
    const phone = normalizePhone(
      body.phone
    );

    if (phone.length < 10) {
      return "Valid courier phone number is required";
    }
  }

  /* =========================
     VEHICLE TYPE
  ========================= */

  if (
    body.vehicleType !== undefined
  ) {
    if (
      !ALLOWED_VEHICLE_TYPES.includes(
        body.vehicleType
      )
    ) {
      return "Invalid vehicle type";
    }
  }

  /* =========================
     VEHICLE NUMBER
  ========================= */

  if (
    body.vehicleNumber !== undefined
  ) {
    const vehicleType =
      body.vehicleType || "Bike";

    if (
      vehicleType !== "Cycle" &&
      !normalizeVehicleNumber(
        body.vehicleNumber
      )
    ) {
      return "Vehicle number is required for this vehicle type";
    }
  }

  /* =========================
     DELIVERY TIME
  ========================= */

  if (
    body.estimatedDeliveryMinutes !==
    undefined
  ) {
    const minutes = Number(
      body.estimatedDeliveryMinutes
    );

    if (
      !Number.isFinite(minutes) ||
      minutes < 1 ||
      minutes > 1440
    ) {
      return "Estimated delivery time must be between 1 and 1440 minutes";
    }
  }

  /* =========================
     SERVICE AREAS

     Accept:

     serviceAreas=Hyderabad

     OR

     serviceAreas=Hyderabad
     serviceAreas=Berhampur

     OR

     serviceAreas=["Hyderabad","Berhampur"]
  ========================= */

  if (
    body.serviceAreas !== undefined
  ) {
    let areas = body.serviceAreas;

    if (
      typeof areas === "string"
    ) {
      const trimmed =
        areas.trim();

      if (trimmed.startsWith("[") &&
          trimmed.endsWith("]")) {
        try {
          areas = JSON.parse(trimmed);
        } catch {
          areas = [trimmed];
        }
      } else {
        areas = [trimmed];
      }
    }

    if (!Array.isArray(areas)) {
      return "Invalid service areas";
    }

    if (
      areas.length > MAX_AREAS
    ) {
      return `Maximum ${MAX_AREAS} service areas allowed`;
    }
  }

  /* =========================
     STATUS
  ========================= */

  if (
    body.status !== undefined
  ) {
    const allowedStatuses = [
      "available",
      "busy",
      "offline",
      "suspended",
    ];

    if (
      !allowedStatuses.includes(
        body.status
      )
    ) {
      return "Invalid courier status";
    }
  }

  return null;
};
/* =========================================================
   BUILD COURIER PAYLOAD
========================================================= */

const parseBoolean = (value) => {
  return (
    value === true ||
    value === "true" ||
    value === 1 ||
    value === "1"
  );
};

const normalizeServiceAreas = (value) => {
  if (value === undefined || value === null || value === "") {
    return [];
  }

  let areas = value;

  if (typeof areas === "string") {
    const trimmed = areas.trim();

    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        areas = JSON.parse(trimmed);
      } catch {
        areas = [trimmed];
      }
    } else {
      areas = [trimmed];
    }
  }

  if (!Array.isArray(areas)) {
    return [];
  }

  return areas
    .slice(0, MAX_AREAS)
    .map((area) => normalizeText(area, MAX_AREA_LENGTH))
    .filter(Boolean);
};

const normalizeAadhaarNumber = (value) => {
  return String(value ?? "")
    .replace(/\D/g, "")
    .slice(0, 12);
};

const normalizeDrivingLicenseNumber = (value) => {
  return String(value ?? "")
    .trim()
    .toUpperCase()
    .slice(0, 30);
};

const getUploadedFileUrl = (file) => {
  if (!file) {
    courierDebug("FILE URL: no file received");
    return "";
  }

  courierDebug("FILE RECEIVED", {
    fieldname: file.fieldname,
    mimetype: file.mimetype,
    size: file.size,
  });

  return (
    file.path ||
    file.location ||
    file.secure_url ||
    file.url ||
    ""
  );
};

const MAX_COURIER_DOCUMENT_SIZE = 5 * 1024 * 1024; // 5 MB
const ALLOWED_COURIER_DOCUMENT_MIME_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

const validateCourierDocumentFile = (file) => {
  if (!file) return null;
  if (!ALLOWED_COURIER_DOCUMENT_MIME_TYPES.has(file.mimetype)) {
    return "Documents must be PDF, JPG, PNG, or WEBP files";
  }
  if (!Number.isFinite(Number(file.size)) || file.size <= 0) {
    return "Uploaded document is empty or invalid";
  }
  if (file.size > MAX_COURIER_DOCUMENT_SIZE) {
    return "Each document must be 5 MB or smaller";
  }
  return null;
};


const buildCourierPayload = (body = {}, files = {}) => {
  const payload = {};

  if (body.name !== undefined) {
    payload.name = normalizeText(body.name, MAX_NAME_LENGTH);
  }

  if (body.phone !== undefined) {
    payload.phone = normalizePhone(body.phone);
  }

  const photoFile = files?.photo?.[0];

  if (photoFile) {
    const photoUrl = getUploadedFileUrl(photoFile);

    if (photoUrl) {
      payload.photo = photoUrl;
    }
  } else if (body.photo !== undefined) {
    payload.photo = normalizeText(body.photo, 500);
  }

  if (body.vehicleType !== undefined) {
    payload.vehicleType = body.vehicleType;
  }

  const vehicleType = body.vehicleType || "Bike";

  if (vehicleType === "Cycle") {
    payload.vehicleNumber = "";
  } else if (body.vehicleNumber !== undefined) {
    payload.vehicleNumber = normalizeVehicleNumber(body.vehicleNumber);
  }

  if (body.serviceAreas !== undefined) {
    payload.serviceAreas = normalizeServiceAreas(body.serviceAreas);
  }

  if (body.estimatedDeliveryMinutes !== undefined) {
    payload.estimatedDeliveryMinutes =
      Number(body.estimatedDeliveryMinutes);
  }

  if (body.status !== undefined) {
    payload.status = body.status;
  }

  if (body.isActive !== undefined) {
    payload.isActive = parseBoolean(body.isActive);
  }

  if (body.showPhoneToCustomer !== undefined) {
    payload.showPhoneToCustomer =
      parseBoolean(body.showPhoneToCustomer);
  }

  if (body.isLocationSharing !== undefined) {
    payload.isLocationSharing =
      parseBoolean(body.isLocationSharing);
  }

  if (body.adminNote !== undefined) {
    payload.adminNote =
      normalizeText(body.adminNote, MAX_NOTE_LENGTH);
  }

  return payload;
};

/* =========================================================
   CREATE COURIER
   ADMIN ONLY
========================================================= */

export const createCourier = async (req, res) => {
  try {
    if (!isAdmin(req)) {
      return res.status(403).json({
        success: false,
        message: "Admin access only",
      });
    }

    const body = req.body || {};
    const files = req.files || {};

    const validationError = validateCourierInput(body, {
      isCreate: true,
    });

    if (validationError) {
      return res.status(400).json({
        success: false,
        message: validationError,
      });
    }

    const linkedUserId = body.userId;
    if (!isValidObjectId(linkedUserId)) {
      return res.status(400).json({
        success: false,
        message: "A valid userId for the courier account is required",
      });
    }

    const linkedUser = await User.findById(linkedUserId).select("_id role");
    if (!linkedUser) {
      return res.status(404).json({
        success: false,
        message: "Courier user account not found",
      });
    }

    if (linkedUser.role !== "courier") {
      return res.status(403).json({
        success: false,
        message: "The linked user must have a courier account",
      });
    }

    const existingCourier = await Courier.findOne({ userId: linkedUserId });
    if (existingCourier) {
      return res.status(409).json({
        success: false,
        message: "This user already has a courier profile",
      });
    }

    // This admin endpoint creates the courier profile only.
    // KYC documents must be uploaded through the private KYC endpoint.
    if (files.aadhaar?.length || files.drivingLicense?.length ||
        body.aadhaarNumber || body.drivingLicenseNumber) {
      return res.status(400).json({
        success: false,
        message: "KYC documents must be submitted through the private courier KYC upload endpoint.",
      });
    }

    const payload = buildCourierPayload(body, files);
    payload.userId = linkedUser._id;
    payload.verificationStatus = "pending";
    payload.status = "offline";
    payload.isActive = false;
    payload.isLocationSharing = false;

    const courier = await Courier.create(payload);

    return res.status(201).json({
      success: true,
      message: "Courier profile created. KYC documents are required before activation.",
      courier: sanitizeCourier(courier),
    });
  } catch (error) {
    return sendServerError(res, error, "Create Courier Error");
  }
};

/* =========================================================
   GET ALL COURIERS
   ADMIN
========================================================= */

export const getCouriers = async (
  req,
  res
) => {
  try {
    const filter = isAdmin(req)
      ? {}
      : {
          isActive: true,
          verificationStatus:
            "verified",
        };

    const couriers =
      await Courier.find(filter)
        .select(
          "-documents.aadhaar.documentNumber -documents.drivingLicense.documentNumber"
        )
        .sort({
          name: 1,
        })
        .lean();

    const result = isAdmin(req)
      ? couriers.map(
          sanitizeCourier
        )
      : couriers.map(
          sanitizeCourierForCustomer
        );

    return res.status(200).json({
      success: true,
      count: result.length,
      couriers: result,
    });
  } catch (error) {
    return sendServerError(
      res,
      error,
      "Get Couriers Error"
    );
  }
};

/* =========================================================
   GET SINGLE COURIER
========================================================= */

const sanitizeCourierForAdmin = (courier) => {
  if (!courier) return null;

  const data =
    typeof courier.toObject === "function"
      ? courier.toObject()
      : { ...courier };

  delete data.apiKey;
  delete data.aadhaarNumber;
  delete data.drivingLicenseNumber;

  const safeDoc = (doc) => ({
    uploaded: Boolean(doc?.publicId),
    maskedNumber: doc?.maskedNumber || "",
    uploadedAt: doc?.uploadedAt || null,
    verified: doc?.verified === true,
    verificationStatus: doc?.verificationStatus || "not_uploaded",
    rejectionReason: doc?.rejectionReason || "",
    verifiedAt: doc?.verifiedAt || null,
  });

  if (data.documents) {
    data.documents = {
      aadhaar: safeDoc(data.documents.aadhaar),
      drivingLicense:
        data.vehicleType === "Cycle"
          ? undefined
          : safeDoc(data.documents.drivingLicense),
    };
  }

  return data;
};



export const getCourierById = async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid courier ID",
      });
    }

    const courier = await Courier.findById(id)
      .select("+documents.aadhaar.publicId +documents.drivingLicense.publicId")
      .lean();

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier not found",
      });
    }

    const response = isAdmin(req)
      ? sanitizeCourierForAdmin(courier)
      : sanitizeCourierForCustomer(courier);

    return res.status(200).json({
      success: true,
      courier: response,
    });
  } catch (error) {
    return sendServerError(
      res,
      error,
      "Get Courier Error"
    );
  }
};

/* =========================================================
   UPDATE COURIER
   ADMIN ONLY
========================================================= */

export const updateCourier = async (req, res) => {
  try {
    if (!isAdmin(req)) {
      return res.status(403).json({
        success: false,
        message: "Admin access only",
      });
    }

    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid courier ID",
      });
    }

    const courier = await Courier.findById(id).select(
      "+documents.aadhaar.publicId +documents.drivingLicense.publicId"
    );
    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier not found",
      });
    }

    const body = req.body || {};
    const files = req.files || {};
    const validationError = validateCourierInput(body);

    if (validationError) {
      return res.status(400).json({
        success: false,
        message: validationError,
      });
    }

    // Never accept KYC uploads or document numbers through profile update.
    if (files.aadhaar?.length || files.drivingLicense?.length ||
        body.aadhaarNumber || body.drivingLicenseNumber) {
      return res.status(400).json({
        success: false,
        message: "Use the private KYC document endpoint to upload or replace identity documents.",
      });
    }

    const previousVehicleType = courier.vehicleType;
    const payload = buildCourierPayload(body, files);

    // Only permit basic profile/admin fields here.
    delete payload.isActive;
    delete payload.status;
    delete payload.isLocationSharing;

    Object.entries(payload).forEach(([key, value]) => {
      if (value !== undefined) courier[key] = value;
    });

    const nextVehicleType = courier.vehicleType;

    // A vehicle-type change changes the required KYC set.
    // Force a fresh KYC review rather than reusing approvals from another vehicle type.
    if (body.vehicleType !== undefined && nextVehicleType !== previousVehicleType) {
      for (const type of ["aadhaar", "drivingLicense"]) {
        const doc = courier.documents?.[type];
        if (doc) {
          doc.verified = false;
          doc.verificationStatus = doc.publicId ? "pending" : "not_uploaded";
          doc.verifiedAt = null;
          doc.verifiedBy = null;
        }
      }

      courier.verificationStatus = "under_review";
      courier.verifiedAt = null;
      courier.verifiedBy = null;
      courier.rejectionReason = "";
      courier.rejectedAt = null;
      courier.rejectedBy = null;
      courier.isActive = false;
      courier.status = "offline";
      courier.isLocationSharing = false;
    }

    if (nextVehicleType === "Cycle") {
      courier.vehicleNumber = "";
    }

    if (courier.isActive !== true || courier.verificationStatus !== "verified") {
      courier.status = "offline";
      courier.isLocationSharing = false;
    }

    await courier.save();

    return res.status(200).json({
      success: true,
      message: "Courier profile updated successfully",
      courier: sanitizeCourier(courier),
    });
  } catch (error) {
    return sendServerError(res, error, "Update Courier Error");
  }
};

/* =========================================================
   DISABLE COURIER
   ADMIN ONLY
========================================================= */

export const deleteCourier =
  async (req, res) => {
    try {
      if (!isAdmin(req)) {
        return res.status(403).json({
          success: false,
          message:
            "Admin access only",
        });
      }

      const { id } =
        req.params;

      if (
        !isValidObjectId(id)
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Invalid courier ID",
        });
      }

      const courier =
        await Courier.findById(id).select(
          "+documents.aadhaar.publicId +documents.drivingLicense.publicId"
        );

      if (!courier) {
        return res.status(404).json({
          success: false,
          message:
            "Courier not found",
        });
      }

      /*
        IMPORTANT:
        Do not use courier.save() here.

        Some legacy Courier documents may not contain fields
        that are required by the current schema (for example
        phone). save() performs full document validation and
        can therefore fail even though we are only changing
        the active state.

        This operation only changes courier state, so use an
        atomic MongoDB update instead.
      */
      const updatedCourier =
        await Courier.findByIdAndUpdate(
          id,
          {
            $set: {
              isActive: false,
              status: "offline",
              isLocationSharing: false,
              locationUpdatedAt: new Date(),
            },
          },
          {
            new: true,
          }
        );

      return res.status(200).json({
        success: true,
        message:
          "Courier disabled successfully",
        courier:
          sanitizeCourier(updatedCourier),
      });
    } catch (error) {
      return sendServerError(
        res,
        error,
        "Delete Courier Error"
      );
    }
  };

/* =========================================================
   ENABLE COURIER
   ADMIN ONLY
========================================================= */

export const enableCourier =
  async (req, res) => {
    try {
      if (!isAdmin(req)) {
        return res.status(403).json({
          success: false,
          message:
            "Admin access only",
        });
      }

      const { id } =
        req.params;

      if (
        !isValidObjectId(id)
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Invalid courier ID",
        });
      }

      const courier =
        await Courier.findById(id).select(
          "+documents.aadhaar.publicId +documents.drivingLicense.publicId"
        );

      if (!courier) {
        return res.status(404).json({
          success: false,
          message:
            "Courier not found",
        });
      }

      if (!isCourierVerified(courier)) {
        return res.status(400).json({
          success: false,
          message: "Courier must be verified before activation",
        });
      }

      /* Activation keeps the courier offline until they manually go online. */
      const updatedCourier =
        await Courier.findByIdAndUpdate(
          id,
          {
            $set: {
              isActive: true,
              status: "offline",
              isLocationSharing: false,
            },
          },
          {
            new: true,
          }
        );

      return res.status(200).json({
        success: true,
        message:
          "Courier enabled successfully",
        courier:
          sanitizeCourier(
            updatedCourier
          ),
      });
    } catch (error) {
      return sendServerError(
        res,
        error,
        "Enable Courier Error"
      );
    }
  };

/* =========================================================
   UPLOAD VERIFICATION DOCUMENTS
   ADMIN / COURIER
========================================================= */

export const uploadCourierDocuments = async (req, res) => {
  return res.status(410).json({
    success: false,
    message: "KYC uploads must use the private /documents/me endpoint.",
  });
};

/* =========================================================
   GET VERIFICATION DETAILS
   ADMIN ONLY
========================================================= */

export const getCourierVerification = async (req, res) => {
  return res.status(410).json({
    success: false,
    message: "Use the admin KYC queue and private preview endpoints.",
  });
};

/* =========================================================
   VERIFY COURIER
   ADMIN ONLY
========================================================= */

export const verifyCourier = async (req, res) => {
  return res.status(410).json({
    success: false,
    message: "Use individual document review and final KYC approval endpoints.",
  });
};

/* =========================================================
   REJECT COURIER
   ADMIN ONLY
========================================================= */

export const rejectCourier = async (req, res) => {
  return res.status(410).json({
    success: false,
    message: "Use the admin KYC rejection endpoint.",
  });
};

/* =========================================================
   RESUBMIT VERIFICATION
========================================================= */

export const resubmitCourierVerification = async (req, res) => {
  return res.status(410).json({
    success: false,
    message: "Resubmit documents through the private /documents/me endpoint.",
  });
};

/* =========================================================
   SET COURIER AVAILABLE
   COURIER ONLY
========================================================= */

export const setCourierAvailable =
  async (req, res) => {
    try {
      courierDebug("SET AVAILABLE START", {
        userId: req.user?._id,
      });
      if (!isCourier(req)) {
        return res.status(403).json({
          success: false,
          message:
            "Courier access only",
        });
      }

      const courier = await getAuthenticatedCourier(req);

      if (!courier) {
        return res.status(404).json({
          success: false,
          message:
            "Courier not found",
        });
      }

      if (
        !isCourierVerified(
          courier
        )
      ) {
        return res.status(403).json({
          success: false,
          message:
            "Courier must be verified before becoming available",
        });
      }

      if (!courier.isActive) {
        return res.status(403).json({
          success: false,
          message:
            "Courier account is inactive",
        });
      }

      if (
        courier.status ===
        "suspended"
      ) {
        return res.status(403).json({
          success: false,
          message:
            "Courier account is suspended",
        });
      }

      courier.status =
        "available";

      await courier.save();

      return res.status(200).json({
        success: true,
        message:
          "Courier is now available",
        courier:
          sanitizeCourier(
            courier
          ),
      });
    } catch (error) {
      return sendServerError(
        res,
        error,
        "Set Courier Available Error"
      );
    }
  };

/* =========================================================
   SET COURIER OFFLINE
   COURIER ONLY
========================================================= */

export const setCourierOffline = async (req, res) => {
  try {
    if (!isCourier(req)) {
      return res.status(403).json({
        success: false,
        message: "Courier access only",
      });
    }

    const courier = await getAuthenticatedCourier(req);

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier not found",
      });
    }

    // Prevent going offline during an active delivery
    const activeOrder = await Order.findOne({
      "shipping.courier": courier._id,
      status: { $in: ACTIVE_DELIVERY_STATUSES },
    }).select("_id status");

    if (activeOrder) {
      return res.status(409).json({
        success: false,
        message:
          "You cannot go offline while you have an active delivery.",
        activeDelivery: {
          orderId: activeOrder._id,
          status: activeOrder.status,
        },
      });
    }

    // No active deliveries — safely go offline
    courier.status = "offline";
    courier.isLocationSharing = false;

    await courier.save();

    return res.status(200).json({
      success: true,
      message: "Courier is now offline",
    });
  } catch (error) {
    return sendServerError(
      res,
      error,
      "Set Courier Offline Error"
    );
  }
};

/* =========================================================
   UPDATE COURIER LOCATION
   COURIER ONLY
========================================================= */

export const updateCourierLocation = async (req, res) => {
  try {
    if (!isCourier(req)) {
      return res.status(403).json({
        success: false,
        message: "Courier access required.",
      });
    }

    const courier = await getAuthenticatedCourier(req);

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier profile not found.",
      });
    }

    if (!isCourierVerified(courier)) {
      return res.status(403).json({
        success: false,
        message: "Courier verification and required KYC documents are required.",
      });
    }

    if (!courier.isActive || courier.status === "suspended") {
      return res.status(403).json({
        success: false,
        message: "Courier account is inactive or suspended.",
      });
    }

    if (!courier.isLocationSharing) {
      return res.status(403).json({
        success: false,
        message: "Location sharing is disabled.",
      });
    }

    const latitude = Number(req.body.latitude);
    const longitude = Number(req.body.longitude);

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
        message: "Invalid latitude or longitude.",
      });
    }

    courier.currentLocation = {
      type: "Point",
      coordinates: [longitude, latitude],
    };

    courier.locationUpdatedAt = new Date();

    await courier.save();

    // Notify only the courier's own room here.
    const io = req.app.get("io");

    if (io) {
      io.to(`courier:${courier._id}`).emit("courier-location-updated", {
        courierId: courier._id,
        location: courier.currentLocation,
        updatedAt: courier.locationUpdatedAt,
      });
    }

    return res.status(200).json({
      success: true,
      message: "Location updated successfully.",
    });
  } catch (error) {
    console.error("[COURIER ERROR] Update courier location", {
  name: error?.name,
  code: error?.code,
});

    return res.status(500).json({
      success: false,
      message: "Failed to update courier location.",
    });
  }
};

/* =========================================================
   START LOCATION SHARING
   COURIER ONLY
========================================================= */

export const startLocationSharing = async (req, res) => {
  try {
    if (!isCourier(req)) {
      return res.status(403).json({
        success: false,
        message: "Courier access required.",
      });
    }

    const courier = await getAuthenticatedCourier(req);

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier profile not found.",
      });
    }

    if (!isCourierVerified(courier)) {
      return res.status(403).json({
        success: false,
        message: "Your courier account and required KYC documents are not verified.",
      });
    }

    if (!courier.isActive) {
      return res.status(403).json({
        success: false,
        message: "Your courier account is inactive.",
      });
    }

    if (courier.status === "suspended") {
      return res.status(403).json({
        success: false,
        message: "Suspended couriers cannot share location.",
      });
    }
   if (!["available", "busy"].includes(courier.status)) {
  return res.status(403).json({
    success: false,
    message: "Go online before starting location sharing.",
  });
}
    // Do not refresh locationUpdatedAt here.
    // It must represent the time of an actual GPS update,
    // not the time the courier toggled location sharing.
    courier.isLocationSharing = true;

    await courier.save();

    return res.status(200).json({
      success: true,
      message: "Location sharing started successfully.",
      courier: sanitizeCourier(courier),
    });
  } catch (error) {
  console.error("[COURIER ERROR] Start location sharing", {
  name: error?.name,
  code: error?.code,
});

    return res.status(500).json({
      success: false,
      message: "Failed to start location sharing.",
    });
  }
};
/* =========================================================
   STOP LOCATION SHARING
   COURIER ONLY
========================================================= */

export const stopLocationSharing =
  async (req, res) => {
    try {
      if (!isCourier(req)) {
        return res.status(403).json({
          success: false,
          message:
            "Courier access only",
        });
      }

      const courier = await getAuthenticatedCourier(req);

      if (!courier) {
        return res.status(404).json({
          success: false,
          message:
            "Courier not found",
        });
      }

      courier.isLocationSharing =
        false;

      await courier.save();

      return res.status(200).json({
        success: true,
        message:
          "Location sharing stopped",
      });
    } catch (error) {
      return sendServerError(
        res,
        error,
        "Stop Location Sharing Error"
      );
    }
  };

/* =========================================================
   GET COURIER LOCATION
   CUSTOMER / SELLER / ADMIN
========================================================= */

export const getCourierLocation =
  async (req, res) => {
    try {
      // Until order/customer ownership authorization is implemented, deny public access.
      if (!isAdmin(req)) {
        return res.status(403).json({
          success: false,
          message: "Courier location access is restricted",
        });
      }

      const { courierId } =
        req.params;

      if (
        !isValidObjectId(
          courierId
        )
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Invalid courier ID",
        });
      }

      const courier =
        await Courier.findById(
          courierId
        )
          .select(
            "name photo vehicleType vehicleNumber currentLocation locationUpdatedAt isLocationSharing verificationStatus isActive"
          )
          .lean();

      if (!courier) {
        return res.status(404).json({
          success: false,
          message:
            "Courier not found",
        });
      }

      /*
        Only verified active couriers
        can expose live location.
      */

      if (
        courier.verificationStatus !==
          "verified" ||
        !courier.isActive
      ) {
        return res.status(403).json({
          success: false,
          message:
            "Courier location is unavailable",
        });
      }

      if (
        !courier.isLocationSharing
      ) {
        return res.status(200).json({
          success: true,
          tracking: false,
          message:
            "Courier is not currently sharing location",
          location: null,
        });
      }

      return res.status(200).json({
        success: true,
        tracking: true,

        courier: {
          _id:
            courier._id,

          name:
            courier.name,

          photo:
            courier.photo || "",

          vehicleType:
            courier.vehicleType,

          vehicleNumber:
            courier.vehicleNumber,
        },

        location:
          courier.currentLocation,

        locationUpdatedAt:
          courier.locationUpdatedAt,
      });
    } catch (error) {
      return sendServerError(
        res,
        error,
        "Get Courier Location Error"
      );
    }
  };

/* =========================================================
   GET VERIFICATION QUEUE
   ADMIN ONLY
========================================================= */

export const getVerificationQueue =
  async (req, res) => {
    try {
      if (!isAdmin(req)) {
        return res.status(403).json({
          success: false,
          message:
            "Admin access only",
        });
      }

      const couriers =
        await Courier.find({
          verificationStatus: {
            $in: [
              "pending",
              "under_review",
              "rejected",
            ],
          },
        })
          .select(
            "name phone photo vehicleType vehicleNumber verificationStatus verificationNote rejectionReason createdAt updatedAt"
          )
          .sort({
            updatedAt: -1,
          })
          .lean();

      return res.status(200).json({
        success: true,
        count:
          couriers.length,
        couriers,
      });
    } catch (error) {
      return sendServerError(
        res,
        error,
        "Get Verification Queue Error"
      );
    }
  };

/* =========================================================
   SUSPEND COURIER
   ADMIN ONLY
========================================================= */

export const suspendCourier =
  async (req, res) => {
    try {
      if (!isAdmin(req)) {
        return res.status(403).json({
          success: false,
          message:
            "Admin access only",
        });
      }

      const { id } =
        req.params;

      if (
        !isValidObjectId(id)
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Invalid courier ID",
        });
      }

      const courier =
        await Courier.findById(id).select(
          "+documents.aadhaar.publicId +documents.drivingLicense.publicId"
        );

      if (!courier) {
        return res.status(404).json({
          success: false,
          message:
            "Courier not found",
        });
      }

      courier.status =
        "suspended";

      courier.isLocationSharing =
        false;

      await courier.save();

      return res.status(200).json({
        success: true,
        message:
          "Courier suspended successfully",
      });
    } catch (error) {
      return sendServerError(
        res,
        error,
        "Suspend Courier Error"
      );
    }
  };

/* =========================================================
   REACTIVATE COURIER
   ADMIN ONLY
========================================================= */

export const reactivateCourier =
  async (req, res) => {
    try {
      if (!isAdmin(req)) {
        return res.status(403).json({
          success: false,
          message:
            "Admin access only",
        });
      }

      const { id } =
        req.params;

      const courier =
        await Courier.findById(id).select(
          "+documents.aadhaar.publicId +documents.drivingLicense.publicId"
        );

      if (!courier) {
        return res.status(404).json({
          success: false,
          message:
            "Courier not found",
        });
      }

      if (
        !isCourierVerified(
          courier
        )
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Courier must be verified before reactivation",
        });
      }

      courier.status =
        "offline";

      courier.isActive =
        true;

      await courier.save();

      return res.status(200).json({
        success: true,
        message:
          "Courier reactivated successfully",
        courier:
          sanitizeCourier(
            courier
          ),
      });
    } catch (error) {
      return sendServerError(
        res,
        error,
        "Reactivate Courier Error"
      );
    }
  };

/* =========================================================
   CHECK WHETHER COURIER CAN RECEIVE ORDER
========================================================= */

export const canCourierReceiveOrder = async (req, res) => {
  try {
    if (req.user?.role !== "admin") {
      return res.status(403).json({
        success: false,
        message: "Admin access denied.",
      });
    }

    const { id } = req.params;

    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid courier ID.",
      });
    }

    const courier = await Courier.findById(id).select(
      "+documents.aadhaar.publicId +documents.drivingLicense.publicId"
    );

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier not found.",
      });
    }

    let eligible = true;
    let reason = "Courier is eligible to receive deliveries.";

   if (!isCourierVerified(courier)) {
  eligible = false;
  reason = "Courier verification or required documents are incomplete.";
} else if (!courier.isActive) {
      eligible = false;
      reason = "Courier account is inactive.";
    } else if (courier.status === "suspended") {
      eligible = false;
      reason = "Courier account is suspended.";
    } else if (courier.status !== "available") {
      eligible = false;
      reason = "Courier is not currently available.";
    }

    return res.status(200).json({
      success: true,
      eligible,
      reason,
      courier: {
        _id: courier._id,
        name: courier.name,
        status: courier.status,
        verificationStatus: courier.verificationStatus,
        isActive: courier.isActive,
      },
    });
  } catch (error) {
 console.error("[COURIER ERROR] Courier eligibility check", {
  name: error?.name,
  code: error?.code,
});
    return res.status(500).json({
      success: false,
      message: "Failed to check courier eligibility.",
    });
  }
};