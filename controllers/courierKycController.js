
import mongoose from "mongoose";
import Courier from "../models/Courier.js";
import cloudinary from "../config/cloudinary.js";

import {
  deleteCloudinaryAsset,
  cleanupUploadedAssets,
} from "../middleware/courierUploadMiddleware.js";

/* =========================================================
   CONFIGURATION
========================================================= */

const REQUIRED_DOCUMENTS = {
  Cycle: ["aadhaar"],
  Bike: ["aadhaar", "drivingLicense"],
  Scooter: ["aadhaar", "drivingLicense"],
  Auto: ["aadhaar", "drivingLicense"],
  Car: ["aadhaar", "drivingLicense"],
  Van: ["aadhaar", "drivingLicense"],
  Other: ["aadhaar", "drivingLicense"],
};

const ALLOWED_DOCUMENT_TYPES = [
  "aadhaar",
  "drivingLicense",
];

const ALLOWED_COURIER_STATUSES = [
  "pending",
  "under_review",
  "verified",
  "rejected",
];

/* =========================================================
   HELPERS
========================================================= */

const getRequiredDocuments = (vehicleType) => {
  return REQUIRED_DOCUMENTS[vehicleType] || ["aadhaar", "drivingLicense"];
};

const isValidDocumentType = (documentType) => {
  return ALLOWED_DOCUMENT_TYPES.includes(documentType);
};

const isValidObjectId = (id) => {
  return mongoose.Types.ObjectId.isValid(id);
};

const maskDocumentNumber = (value, documentType) => {
  if (typeof value !== "string") return "";

  const normalized = value.replace(/[\s-]/g, "").toUpperCase();

  if (!normalized) return "";

  if (documentType === "aadhaar") {
    if (!/^\d{12}$/.test(normalized)) {
      throw new Error("Aadhaar number must contain exactly 12 digits.");
    }

    return `XXXX XXXX ${normalized.slice(-4)}`;
  }

  if (!/^[A-Z0-9]{5,20}$/.test(normalized)) {
    throw new Error("Invalid Driving Licence number.");
  }

  return `XXXXXX${normalized.slice(-4)}`;
};

const getDocument = (courier, documentType) => {
  return courier.documents?.[documentType] || null;
};

/* =========================================================
   SAFE DOCUMENT RESPONSE

   Never return:
   - Cloudinary publicId
   - Cloudinary private URLs
   - Full document numbers
========================================================= */

const safeDocument = (document) => {
  if (!document) {
    return {
      uploaded: false,
      maskedNumber: "",
      uploadedAt: null,
      verified: false,
      verificationStatus: "not_uploaded",
      rejectionReason: "",
    };
  }

  return {
    uploaded: Boolean(document.publicId),
    maskedNumber: document.maskedNumber || "",
    uploadedAt: document.uploadedAt || null,
    verified: document.verified === true,
    verificationStatus:
      document.verificationStatus || "not_uploaded",
    rejectionReason: document.rejectionReason || "",
    verifiedAt: document.verifiedAt || null,
  };
};

const safeCourier = (courier) => {
  if (!courier) return null;

  return {
    id: courier._id,
    name: courier.name,
    phone: courier.phone,
    photo: courier.photo || "",
    vehicleType: courier.vehicleType,
    vehicleNumber: courier.vehicleNumber,
    serviceAreas: courier.serviceAreas || [],

    verificationStatus: courier.verificationStatus,
    status: courier.status,
    isActive: courier.isActive,

    rejectionReason: courier.rejectionReason || "",
    verificationNote: courier.verificationNote || "",

    documents: {
      aadhaar: safeDocument(courier.documents?.aadhaar),
      drivingLicense: safeDocument(
        courier.documents?.drivingLicense,
      ),
    },

    createdAt: courier.createdAt,
    updatedAt: courier.updatedAt,
  };
};

/* =========================================================
   FETCH COURIER WITH PRIVATE DOCUMENT METADATA
========================================================= */

const findCourierWithKyc = async (courierId) => {
  return Courier.findById(courierId).select(
    [
      "+documents.aadhaar.publicId",
      "+documents.aadhaar.documentNumber",
      "+documents.drivingLicense.publicId",
      "+documents.drivingLicense.documentNumber",
    ].join(" "),
  );
};

const findCourierForUser = async (userId) => {
  return Courier.findOne({ userId }).select(
    [
      "+documents.aadhaar.publicId",
      "+documents.aadhaar.documentNumber",
      "+documents.drivingLicense.publicId",
      "+documents.drivingLicense.documentNumber",
    ].join(" "),
  );
};

/* =========================================================
   CHECK REQUIRED DOCUMENTS
========================================================= */

const checkRequiredDocuments = (courier) => {
  const requiredDocuments = getRequiredDocuments(
    courier.vehicleType,
  );

  const missing = [];
  const unverified = [];

  for (const documentType of requiredDocuments) {
    const document = getDocument(courier, documentType);

    if (!document?.publicId) {
      missing.push(documentType);
      continue;
    }

    if (
      document.verified !== true ||
      document.verificationStatus !== "verified"
    ) {
      unverified.push(documentType);
    }
  }

  return {
    requiredDocuments,
    missing,
    unverified,
    complete: missing.length === 0 && unverified.length === 0,
  };
};

/* =========================================================
   CLOUDINARY PRIVATE PREVIEW URL

   Only generate for authenticated admin requests.
   URL expires after five minutes.
========================================================= */

const createPrivatePreviewUrl = (document) => {
  if (
    !document?.publicId ||
    document.deliveryType !== "authenticated" ||
    !document.format
  ) {
    throw new Error("Private document is unavailable.");
  }

  const expiresAt = Math.floor(Date.now() / 1000) + 300;

  return cloudinary.utils.private_download_url(
    document.publicId,
    document.format,
    {
      resource_type: "image",
      type: "authenticated",
      expires_at: expiresAt,
    },
  );
};

/* =========================================================
   GET MY KYC DOCUMENTS

   GET /api/couriers/documents/me
========================================================= */

export const getMyKycDocuments = async (req, res) => {
  try {
    const userId = req.user?._id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

    const courier = await findCourierForUser(userId);

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier application not found.",
      });
    }

    const documentRequirements = getRequiredDocuments(
      courier.vehicleType,
    );

    return res.status(200).json({
      success: true,
      message: "KYC documents fetched successfully.",

      courier: {
        id: courier._id,
        name: courier.name,
        vehicleType: courier.vehicleType,
        verificationStatus: courier.verificationStatus,
        isActive: courier.isActive,

        requiredDocuments: documentRequirements,

        documents: {
          aadhaar: safeDocument(courier.documents?.aadhaar),
          drivingLicense: safeDocument(
            courier.documents?.drivingLicense,
          ),
        },
      },
    });
  } catch (error) {
    console.error("Get courier KYC error:", error?.message);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch KYC documents.",
    });
  }
};

/* =========================================================
   UPLOAD / REPLACE MY KYC DOCUMENTS

   POST /api/couriers/documents/me

   FormData:
   - aadhaar
   - drivingLicense

   Cycle requires Aadhaar only.
========================================================= */

export const uploadMyKycDocuments = async (req, res) => {
  const uploadedAssets = req.kycUploadedAssets || [];
  let databaseCommitted = false;

  try {
    const userId = req.user?._id;

    if (!userId) {
      await cleanupUploadedAssets(uploadedAssets);

      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

    const courier = await findCourierForUser(userId);

    if (!courier) {
      await cleanupUploadedAssets(uploadedAssets);

      return res.status(404).json({
        success: false,
        message: "Courier application not found.",
      });
    }

    if (courier.verificationStatus === "verified") {
      await cleanupUploadedAssets(uploadedAssets);

      return res.status(403).json({
        success: false,
        message:
          "Your courier application is already verified. Contact admin for document changes.",
      });
    }

    if (courier.status === "suspended") {
      await cleanupUploadedAssets(uploadedAssets);

      return res.status(403).json({
        success: false,
        message: "Suspended courier accounts cannot upload documents.",
      });
    }

    const requiredDocuments = getRequiredDocuments(
      courier.vehicleType,
    );

    const assetsByField = new Map(
      uploadedAssets.map((asset) => [asset.field, asset]),
    );

    if (uploadedAssets.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Please select at least one KYC document.",
      });
    }

    // Reject documents that are not required for this vehicle.
    for (const asset of uploadedAssets) {
      if (!requiredDocuments.includes(asset.field)) {
        await cleanupUploadedAssets(uploadedAssets);

        return res.status(400).json({
          success: false,
          message: `${asset.field} is not required for your vehicle type.`,
        });
      }

      if (asset.deliveryType !== "authenticated") {
        await cleanupUploadedAssets(uploadedAssets);

        return res.status(400).json({
          success: false,
          message: "KYC documents must use private storage.",
        });
      }
    }

    const oldAssets = [];

    // Replace only documents that were actually uploaded.
    for (const documentType of requiredDocuments) {
      const asset = assetsByField.get(documentType);

      if (!asset) continue;

      const oldDocument = getDocument(courier, documentType);

      if (oldDocument?.publicId) {
        oldAssets.push({
          publicId: oldDocument.publicId,
          resourceType: oldDocument.resourceType || "image",
          deliveryType: oldDocument.deliveryType || "authenticated",
        });
      }

      const numberField =
        documentType === "aadhaar"
          ? "aadhaarNumber"
          : "drivingLicenseNumber";

      let maskedNumber = "";

      try {
        if (req.body?.[numberField]) {
          maskedNumber = maskDocumentNumber(
            req.body[numberField],
            documentType,
          );
        }
      } catch (validationError) {
        await cleanupUploadedAssets(uploadedAssets);

        return res.status(400).json({
          success: false,
          message: validationError.message,
        });
      }

      courier.documents[documentType] = {
        publicId: asset.publicId,
        resourceType: asset.resourceType,
        deliveryType: "authenticated",
        format: asset.format,

        // Store only the masked value.
        // Do not persist the complete Aadhaar/DL number.
        documentNumber: "",
        maskedNumber,

        uploadedAt: new Date(),

        verified: false,
        verificationStatus: "pending",
        verifiedAt: null,
        verifiedBy: null,
        rejectionReason: "",
      };
    }

    // New upload means the application needs another review.
    courier.verificationStatus = "under_review";
    courier.status = "offline";
    courier.isActive = false;
    courier.isLocationSharing = false;

    courier.rejectionReason = "";
    courier.rejectedAt = null;
    courier.rejectedBy = null;
    courier.verifiedAt = null;
    courier.verifiedBy = null;

    await courier.save();
    databaseCommitted = true;

    // Database saved successfully. Old documents can now be deleted.
    await Promise.all(
      oldAssets.map((asset) =>
        deleteCloudinaryAsset(asset.publicId, {
          resourceType: asset.resourceType,
          deliveryType: asset.deliveryType,
        }),
      ),
    );

    return res.status(200).json({
      success: true,
      message:
        "KYC documents uploaded successfully. Your documents are awaiting admin verification.",

      courier: safeCourier(courier),
    });
  } catch (error) {
    console.error("Upload courier KYC error:", error?.message);

    // Only remove newly uploaded assets if the database did not commit.
    // Never delete files that the saved courier record now references.
    if (!databaseCommitted) {
      await cleanupUploadedAssets(uploadedAssets);
    }

    return res.status(500).json({
      success: false,
      message: "Unable to upload KYC documents.",
    });
  }
};

/* =========================================================
   GET ADMIN KYC QUEUE

   GET /api/couriers/admin/kyc
========================================================= */

export const getAdminKycQueue = async (req, res) => {
  try {
    const { status, page = 1, limit = 20 } = req.query;

    const pageNumber = Math.max(1, Number(page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(limit) || 20));

    const filter = {};

    if (
      status &&
      ALLOWED_COURIER_STATUSES.includes(status)
    ) {
      filter.verificationStatus = status;
    } else {
      filter.verificationStatus = {
        $in: ["pending", "under_review", "rejected"],
      };
    }

    const [couriers, total] = await Promise.all([
      Courier.find(filter)
        .select(
          [
            "name",
            "phone",
            "photo",
            "vehicleType",
            "vehicleNumber",
            "serviceAreas",
            "verificationStatus",
            "status",
            "isActive",
            "rejectionReason",
            "createdAt",
            "updatedAt",
            "+documents.aadhaar.publicId",
            "+documents.drivingLicense.publicId",
            "documents.aadhaar.maskedNumber",
            "documents.aadhaar.uploadedAt",
            "documents.aadhaar.verified",
            "documents.aadhaar.verificationStatus",
            "documents.aadhaar.rejectionReason",
            "documents.drivingLicense.maskedNumber",
            "documents.drivingLicense.uploadedAt",
            "documents.drivingLicense.verified",
            "documents.drivingLicense.verificationStatus",
            "documents.drivingLicense.rejectionReason",
          ].join(" "),
        )
        .sort({ createdAt: -1 })
        .skip((pageNumber - 1) * pageSize)
        .limit(pageSize)
        .lean(),

      Courier.countDocuments(filter),
    ]);

    return res.status(200).json({
      success: true,
      couriers: couriers.map(safeCourier),
      pagination: {
        total,
        page: pageNumber,
        limit: pageSize,
        totalPages: Math.ceil(total / pageSize),
      },
    });
  } catch (error) {
    console.error("Admin KYC queue error:", error?.message);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch KYC verification queue.",
    });
  }
};

/* =========================================================
   GET ADMIN PRIVATE DOCUMENT PREVIEW

   GET /api/couriers/admin/kyc/:id/preview/:documentType

   Only admin-protected route.
   Preview URL expires after five minutes.
========================================================= */

export const getKycDocumentPreview = async (req, res) => {
  try {
    const { id, documentType } = req.params;

    if (!isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid courier ID.",
      });
    }

    if (!isValidDocumentType(documentType)) {
      return res.status(400).json({
        success: false,
        message: "Invalid document type.",
      });
    }

    const courier = await findCourierWithKyc(id);

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier not found.",
      });
    }

    const document = getDocument(courier, documentType);

    if (!document?.publicId) {
      return res.status(404).json({
        success: false,
        message: "Document has not been uploaded.",
      });
    }

    const previewUrl = createPrivatePreviewUrl(document);

    res.set({
      "Cache-Control": "private, no-store, no-cache, must-revalidate",
      Pragma: "no-cache",
      Expires: "0",
    });

    return res.status(200).json({
      success: true,
      documentType,
      previewUrl,
      expiresIn: 300,
    });
  } catch (error) {
    console.error("KYC document preview error:", error?.message);

    return res.status(500).json({
      success: false,
      message: "Unable to generate private document preview.",
    });
  }
};

/* =========================================================
   REVIEW INDIVIDUAL KYC DOCUMENT

   PUT /api/couriers/admin/kyc/:id/document/:documentType

   Request body:
   {
     "decision": "approve"
   }

   OR

   {
     "decision": "reject",
     "rejectionReason": "Document is unclear."
   }
========================================================= */

export const reviewKycDocument = async (req, res) => {
  try {
    const { id, documentType } = req.params;
    const { decision, rejectionReason } = req.body || {};

    if (!isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid courier ID.",
      });
    }

    if (!isValidDocumentType(documentType)) {
      return res.status(400).json({
        success: false,
        message: "Invalid document type.",
      });
    }

    if (!["approve", "reject"].includes(decision)) {
      return res.status(400).json({
        success: false,
        message: "Decision must be approve or reject.",
      });
    }

    const courier = await findCourierWithKyc(id);

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier not found.",
      });
    }

    const requiredDocuments = getRequiredDocuments(
      courier.vehicleType,
    );

    if (!requiredDocuments.includes(documentType)) {
      return res.status(400).json({
        success: false,
        message: "This document is not required for this vehicle.",
      });
    }

    const document = getDocument(courier, documentType);

    if (!document?.publicId) {
      return res.status(400).json({
        success: false,
        message: "The document has not been uploaded.",
      });
    }

    if (decision === "reject") {
      const reason =
        typeof rejectionReason === "string"
          ? rejectionReason.trim()
          : "";

      if (!reason) {
        return res.status(400).json({
          success: false,
          message: "Rejection reason is required.",
        });
      }

      if (reason.length > 500) {
        return res.status(400).json({
          success: false,
          message: "Rejection reason cannot exceed 500 characters.",
        });
      }

      document.verified = false;
      document.verificationStatus = "rejected";
      document.verifiedAt = null;
      document.verifiedBy = null;
      document.rejectionReason = reason;

      courier.verificationStatus = "rejected";
      courier.rejectionReason = reason;
      courier.rejectedAt = new Date();
      courier.rejectedBy = req.user?._id || null;
    } else {
      document.verified = true;
      document.verificationStatus = "verified";
      document.verifiedAt = new Date();
      document.verifiedBy = req.user?._id || null;
      document.rejectionReason = "";

      // Document approval is not final courier approval.
      courier.verificationStatus = "under_review";

      courier.rejectionReason = "";
      courier.rejectedAt = null;
      courier.rejectedBy = null;
    }

    // Individual document approval does not activate courier.
    courier.isActive = false;
    courier.status = "offline";
    courier.isLocationSharing = false;

    await courier.save();

    return res.status(200).json({
      success: true,
      message:
        decision === "approve"
          ? "Document verified successfully. Final courier approval is still required."
          : "Document rejected successfully.",

      courier: safeCourier(courier),
    });
  } catch (error) {
    console.error("Review KYC document error:", error?.message);

    return res.status(500).json({
      success: false,
      message: "Unable to review KYC document.",
    });
  }
};

/* =========================================================
   FINAL COURIER APPROVAL

   PUT /api/couriers/admin/kyc/:id/approve

   All required documents must be verified.
========================================================= */

export const approveCourierKyc = async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid courier ID.",
      });
    }

    const courier = await findCourierWithKyc(id);

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier not found.",
      });
    }

    if (courier.status === "suspended") {
      return res.status(403).json({
        success: false,
        message: "Suspended couriers cannot be approved.",
      });
    }

    const result = checkRequiredDocuments(courier);

    if (result.missing.length > 0) {
      return res.status(400).json({
        success: false,
        message: "Some required documents are missing.",
        missingDocuments: result.missing,
      });
    }

    if (result.unverified.length > 0) {
      return res.status(400).json({
        success: false,
        message: "All required documents must be verified first.",
        unverifiedDocuments: result.unverified,
      });
    }

    courier.verificationStatus = "verified";

    courier.verifiedAt = new Date();
    courier.verifiedBy = req.user?._id || null;

    courier.rejectionReason = "";
    courier.rejectedAt = null;
    courier.rejectedBy = null;

    courier.isActive = true;
    courier.status = "offline";
    courier.isLocationSharing = false;

    await courier.save();

    return res.status(200).json({
      success: true,
      message:
        "Courier application approved successfully. Courier can now go online.",

      courier: safeCourier(courier),
    });
  } catch (error) {
    console.error("Approve courier KYC error:", error?.message);

    return res.status(500).json({
      success: false,
      message: "Unable to approve courier application.",
    });
  }
};

/* =========================================================
   REJECT COMPLETE COURIER APPLICATION

   PUT /api/couriers/admin/kyc/:id/reject

   Request body:
   {
     "rejectionReason": "Documents are invalid."
   }
========================================================= */

export const rejectCourierKyc = async (req, res) => {
  try {
    const { id } = req.params;

    const reason =
      typeof req.body?.rejectionReason === "string"
        ? req.body.rejectionReason.trim()
        : "";

    if (!isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid courier ID.",
      });
    }

    if (!reason) {
      return res.status(400).json({
        success: false,
        message: "Rejection reason is required.",
      });
    }

    if (reason.length > 500) {
      return res.status(400).json({
        success: false,
        message: "Rejection reason cannot exceed 500 characters.",
      });
    }

    const courier = await findCourierWithKyc(id);

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier not found.",
      });
    }

    courier.verificationStatus = "rejected";

    courier.rejectionReason = reason;
    courier.rejectedAt = new Date();
    courier.rejectedBy = req.user?._id || null;

    courier.verifiedAt = null;
    courier.verifiedBy = null;

    courier.isActive = false;
    courier.status = "offline";
    courier.isLocationSharing = false;

    // Keep document files for admin audit and possible resubmission.
    await courier.save();

    return res.status(200).json({
      success: true,
      message: "Courier application rejected successfully.",
      courier: safeCourier(courier),
    });
  } catch (error) {
    console.error("Reject courier KYC error:", error?.message);

    return res.status(500).json({
      success: false,
      message: "Unable to reject courier application.",
    });
  }
};
