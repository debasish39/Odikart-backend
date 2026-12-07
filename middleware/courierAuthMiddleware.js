import Courier from "../models/Courier.js";
import { authMiddleware } from "./authMiddleware.js";

/**
 * Check that the authenticated user can access the Courier app.
 *
 * User.role is deliberately NOT checked here.
 * A Seller or Customer can also have a linked Courier profile.
 */


export const requireCourierRole = (req, res, next) => {
  if (!req.user?._id) {
    return res.status(401).json({
      success: false,
      message: "Authentication required",
    });
  }

  // Only allow requests authenticated through the Courier app.
  if (req.auth?.app !== "courier") {
    return res.status(403).json({
      success: false,
      message: "Please login through the Courier application.",
    });
  }

  // Admin accounts cannot access Courier operations.
  if (req.user.role === "admin") {
    return res.status(403).json({
      success: false,
      message: "Admin accounts cannot access Courier operations.",
    });
  }

  return next();
};



/**
 * Require an authenticated user with an existing Courier profile.
 *
 * Pending, rejected, and verified applications can pass.
 * Useful for documents, onboarding status, and resubmission.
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
        message: "Courier profile not found. Please apply first.",
      });
    }

    if (courier.userId.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: "Courier profile access denied.",
      });
    }

    req.courier = courier;

    return next();
  } catch (error) {
    console.error("Courier profile authorization error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to verify courier profile.",
    });
  }
};

/**
 * Require an approved and operational courier.
 *
 * Requirements:
 * - Authenticated account
 * - Courier profile exists
 * - Verification completed
 * - Account active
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

    if (courier.isActive !== true) {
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

    return next();
  } catch (error) {
    console.error("Verified courier authorization error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to authorize courier.",
    });
  }
};

/**
 * Authentication + non-admin account + Courier profile.
 *
 * Pending applications are allowed.
 */
export const courierProfileAuth = [
  authMiddleware,
  requireCourierRole,
  requireCourierProfile,
];

/**
 * Authentication + non-admin account + verified Courier profile.
 *
 * Used for operational delivery actions.
 */
export const verifiedCourierAuth = [
  authMiddleware,
  requireCourierRole,
  requireVerifiedCourier,
];

/**
 * Ensure a courier can access only their own profile.
 */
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

    return next();
  } catch (error) {
    console.error("Courier ownership check error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to verify courier ownership.",
    });
  }
};