import Courier from "../models/Courier.js";
import { authMiddleware } from "./authMiddleware.js";

/**
 * Require an authenticated user who has a Courier profile.
 *
 * Pending, rejected, and verified couriers can pass this middleware.
 * Useful for onboarding, application status, documents, and resubmission.
 */
export const requireCourierProfile = async (req, res, next) => {
  try {
    if (!req.user?._id) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

    const courier = await Courier.findOne({
      userId: req.user._id,
    });

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier profile not found.",
      });
    }

    req.courier = courier;

    next();
  } catch (error) {
    console.error("Courier profile authorization error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to verify courier profile.",
    });
  }
};

/**
 * Require an approved and operational delivery partner.
 *
 * Requirements:
 * - Courier profile exists
 * - Verified
 * - Active
 * - Not suspended
 */
export const requireVerifiedCourier = async (req, res, next) => {
  try {
    if (!req.user?._id) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

    const courier = await Courier.findOne({
      userId: req.user._id,
    });

    if (!courier) {
      return res.status(403).json({
        success: false,
        message: "Courier profile not found.",
      });
    }

    if (courier.verificationStatus !== "verified") {
      return res.status(403).json({
        success: false,
        message: "Your courier account is not verified yet.",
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
        message: "Your courier account has been suspended.",
      });
    }

    req.courier = courier;

    next();
  } catch (error) {
    console.error("Verified courier authorization error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to authorize courier.",
    });
  }
};

/**
 * Authentication + courier profile.
 * Pending applications are allowed.
 */
export const courierProfileAuth = [
  authMiddleware,
  requireCourierProfile,
];

/**
 * Authentication + verified courier.
 * For operational delivery partner actions.
 */
export const verifiedCourierAuth = [
  authMiddleware,
  requireVerifiedCourier,
];
export const requireOwnCourierId = (req, res, next) => {
  try {
    if (!req.courier?._id) {
      return res.status(403).json({
        success: false,
        message: "Courier profile authorization required.",
      });
    }

    const requestedCourierId = req.params.id;

    if (
      requestedCourierId &&
      String(requestedCourierId) !== String(req.courier._id)
    ) {
      return res.status(403).json({
        success: false,
        message: "You can only access your own courier profile.",
      });
    }

    next();
  } catch (error) {
    console.error("Courier ownership check error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to verify courier ownership.",
    });
  }
};