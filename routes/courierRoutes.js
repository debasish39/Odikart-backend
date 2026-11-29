// routes/courierRoutes.js
import express from "express";

import {
  createCourier,
  getCouriers,
  getCourierById,
  updateCourier,
  deleteCourier,
  enableCourier,
  uploadCourierDocuments,
  getCourierVerification,
  verifyCourier,
  rejectCourier,
  resubmitCourierVerification,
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
  applyAsCourier,
  getMyCourierApplication,
} from "../controllers/courierOnboardingController.js";


import { authMiddleware, protectAdmin } from "../middleware/authMiddleware.js";

import {
  courierProfileAuth,
  verifiedCourierAuth,
  requireOwnCourierId,
} from "../middleware/courierAuthMiddleware.js";


// Dedicated courier upload pipeline: memory staging, signature validation,
// strict field/size limits, then upload to Cloudinary.
import courierUpload from "../middleware/courierUploadMiddleware.js";


const router = express.Router();


/* ================= COURIER ONBOARDING ================= */
router.post("/apply", authMiddleware, applyAsCourier);
router.get("/my-application", authMiddleware, getMyCourierApplication);


/* ================= ADMIN MANAGEMENT ================= */
router.post("/", protectAdmin, courierUpload, createCourier);
router.get("/", protectAdmin, getCouriers);
router.get("/verification/queue", protectAdmin, getVerificationQueue);


/* ================= DOCUMENT MANAGEMENT ================= */
router.post(
  "/:id/documents",
  courierProfileAuth,
  requireOwnCourierId,
  courierUpload,
  uploadCourierDocuments,
);

router.put(
  "/:id/resubmit-verification",
  courierProfileAuth,
  requireOwnCourierId,
  courierUpload,
  resubmitCourierVerification,
);

router.get("/:id/verification", protectAdmin, getCourierVerification);
router.put("/:id/verify", protectAdmin, verifyCourier);
router.put("/:id/reject", protectAdmin, rejectCourier);


/* ================= COURIER AVAILABILITY ================= */
router.put("/availability/online", verifiedCourierAuth, setCourierAvailable);
router.put("/availability/offline", verifiedCourierAuth, setCourierOffline);


/* ================= LIVE LOCATION ================= */
router.put("/location", verifiedCourierAuth, updateCourierLocation);
router.put("/location/start", verifiedCourierAuth, startLocationSharing);
router.put("/location/stop", verifiedCourierAuth, stopLocationSharing);
router.get("/:courierId/location", authMiddleware, getCourierLocation);


/* ================= ADMIN COURIER CONTROL ================= */
router.put("/:id/suspend", protectAdmin, suspendCourier);
router.put("/:id/reactivate", protectAdmin, reactivateCourier);
router.put("/:id/enable", protectAdmin, enableCourier);
router.delete("/:id", protectAdmin, deleteCourier);
router.put("/:id", protectAdmin, courierUpload, updateCourier);
router.get("/:id", protectAdmin, getCourierById);
router.get("/:id/order-eligibility", protectAdmin, canCourierReceiveOrder);


export default router;
