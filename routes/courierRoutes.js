import express from "express";
import {
  getCourierEarningsDashboard,
  getCourierEarningsHistory,
} from "../controllers/courierEarningController.js";
/* =========================================
   EXISTING COURIER CONTROLLER
========================================= */

import {
  createCourier,
  getCouriers,
  getCourierById,
  updateCourier,
  deleteCourier,
  enableCourier,
  setCourierAvailable,
  setCourierOffline,
  updateCourierLocation,
  startLocationSharing,
  stopLocationSharing,
  getCourierLocation,
  getVerificationQueue,
  suspendCourier,
  reactivateCourier,
  canCourierReceiveOrder,
} from "../controllers/courierController.js";
import {
  registerFcmToken,
  removeFcmToken,
} from "../controllers/courierNotificationController.js";
/* =========================================
   COURIER ONBOARDING
========================================= */
import {
  getNearbyCouriersForOrder,
} from "../controllers/courierRecommendationController.js";
import {
  applyAsCourier,
  getMyCourierApplication,
} from "../controllers/courierOnboardingController.js";

/* =========================================
   NEW KYC CONTROLLER
========================================= */

import {
  getMyKycDocuments,
  uploadMyKycDocuments,
  getAdminKycQueue,
  getKycDocumentPreview,
  reviewKycDocument,
  approveCourierKyc,
  rejectCourierKyc,
} from "../controllers/courierKycController.js";

/* =========================================
   AUTHENTICATION
========================================= */

import { authMiddleware, protectAdmin } from "../middleware/authMiddleware.js";

import {
  requireCourierRole,
  courierProfileAuth,
  verifiedCourierAuth,
} from "../middleware/courierAuthMiddleware.js";

/* =========================================
   UPLOAD MIDDLEWARE
========================================= */

import {
  courierProfileUpload,
  courierKycUpload,
} from "../middleware/courierUploadMiddleware.js";

const router = express.Router();

/* =========================================================
   1. COURIER ONBOARDING

   Existing Seller and Customer accounts can apply.
   Their original User role remains unchanged.
========================================================= */

// Apply as courier.
router.post(
  "/apply",
  authMiddleware,
  requireCourierRole,
  courierProfileUpload,
  applyAsCourier,
);

// Get own application.
router.get(
  "/my-application",
  authMiddleware,
  requireCourierRole,
  getMyCourierApplication,
);

/* =========================================================
   2. ADMIN COURIER MANAGEMENT
========================================================= */

// Create courier.
// Only profile-photo uploads are accepted here.
router.post("/", protectAdmin, courierProfileUpload, createCourier);

// Get all couriers.
router.get("/", protectAdmin, getCouriers);

// Existing admin verification queue.
router.get("/verification/queue", protectAdmin, getVerificationQueue);

/* =========================================================
   3. COURIER KYC DOCUMENTS

   Courier must have an application.
   Pending and rejected couriers can upload/resubmit.
========================================================= */

// Get own document statuses.
router.get("/documents/me", courierProfileAuth, getMyKycDocuments);

// Upload or replace Aadhaar / Driving Licence.
// KYC files use authenticated Cloudinary delivery.
router.post(
  "/documents/me",
  courierProfileAuth,
  courierKycUpload,
  uploadMyKycDocuments,
);

/* =========================================================
   4. ADMIN KYC VERIFICATION
========================================================= */

// Get KYC applications.
router.get("/admin/kyc", protectAdmin, getAdminKycQueue);

// Generate temporary secure document preview.
router.get(
  "/admin/kyc/:id/preview/:documentType",
  protectAdmin,
  getKycDocumentPreview,
);

// Verify or reject an individual document.
router.put(
  "/admin/kyc/:id/document/:documentType",
  protectAdmin,
  reviewKycDocument,
);

// Final approval.
// All required documents must be verified.
router.put("/admin/kyc/:id/approve", protectAdmin, approveCourierKyc);

// Reject complete application.
router.put("/admin/kyc/:id/reject", protectAdmin, rejectCourierKyc);

/* =========================================================
   5. COURIER AVAILABILITY

   Only verified and active couriers can change availability.
========================================================= */
// Register Android device notification token.
router.post(
  "/fcm-token",
  verifiedCourierAuth,
  registerFcmToken
);

// Remove device notification token.
router.delete(
  "/fcm-token",
  verifiedCourierAuth,
  removeFcmToken
);
router.put("/availability/online", verifiedCourierAuth, setCourierAvailable);

router.put("/availability/offline", verifiedCourierAuth, setCourierOffline);
/* =========================================================
   6. COURIER EARNINGS
   Only verified and active couriers can view their earnings.
========================================================= */

router.get(
  "/earnings/dashboard",
  verifiedCourierAuth,
  getCourierEarningsDashboard
);

router.get(
  "/earnings/history",
  verifiedCourierAuth,
  getCourierEarningsHistory
);
/* =========================================================
   6. LIVE LOCATION UPDATES
========================================================= */

// Update courier location.
router.put("/location", verifiedCourierAuth, updateCourierLocation);

// Start location sharing.
router.put("/location/start", verifiedCourierAuth, startLocationSharing);

// Stop location sharing.
router.put("/location/stop", verifiedCourierAuth, stopLocationSharing);

// Admin reads courier location.
router.get("/:courierId/location", protectAdmin, getCourierLocation);
/* =========================================================
   7. NEARBY COURIER RECOMMENDATIONS
   ADMIN ONLY
========================================================= */

router.get(
  "/recommendations/order/:orderId",
  protectAdmin,
  getNearbyCouriersForOrder
);
/* =========================================================
   7. ADMIN COURIER CONTROL
========================================================= */

// Suspend courier.
router.put("/:id/suspend", protectAdmin, suspendCourier);

// Reactivate courier.
router.put("/:id/reactivate", protectAdmin, reactivateCourier);

// Enable courier.
router.put("/:id/enable", protectAdmin, enableCourier);

// Delete courier.
router.delete("/:id", protectAdmin, deleteCourier);

// Update courier.
// Only profile photos are accepted.
router.put("/:id", protectAdmin, courierProfileUpload, updateCourier);

// Check order eligibility.
router.get("/:id/order-eligibility", protectAdmin, canCourierReceiveOrder);

// Get courier by ID.
router.get("/:id", protectAdmin, getCourierById);

export default router;