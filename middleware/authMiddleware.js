
import jwt from "jsonwebtoken";
import User from "../models/User.js";
import Courier from "../models/Courier.js";

/* =====================================================
   AUTHENTICATION
===================================================== */

export const authMiddleware = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }

    const token = authHeader.slice(7).trim();

    if (!token || !process.env.JWT_SECRET) {
      return res.status(401).json({
        success: false,
        message: "Invalid authentication",
      });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    if (!decoded?.id) {
      return res.status(401).json({
        success: false,
        message: "Invalid authentication token",
      });
    }

    const user = await User.findById(decoded.id).select(
      "-password -otp -resetPasswordOTP"
    );

    if (!user || user.isBlocked || user.isDeleted) {
      return res.status(401).json({
        success: false,
        message: "Account unavailable",
      });
    }

    // Authenticated database account.
    req.user = user;

    // Verified JWT claims.
    req.auth = decoded;

    return next();
  } catch (error) {
    console.error("Authentication error:", error.name);

    return res.status(401).json({
      success: false,
      message: "Invalid or expired authentication token",
    });
  }
};

/* =====================================================
   ADMIN AUTHORIZATION
===================================================== */

export const protectAdmin = (req, res, next) => {
  return authMiddleware(req, res, () => {
    if (req.user?.role !== "admin") {
      return res.status(403).json({
        success: false,
        message: "Admin access denied",
      });
    }

    return next();
  });
};

/* =====================================================
   ROLE-BASED AUTHORIZATION
===================================================== */

export const authorizeRoles = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }

    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: "Access denied",
      });
    }

    return next();
  };
};

/* =====================================================
   COURIER AUTHORIZATION
   Supports approved seller + courier accounts.
===================================================== */

export const authorizeCourier = async (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }

    const courier = await Courier.findOne({
      userId: req.user._id,
      verificationStatus: "verified",
      isActive: true,
    });

    if (!courier) {
      return res.status(403).json({
        success: false,
        message: "Courier access denied. Approval required.",
      });
    }

    if (courier.status === "suspended") {
      return res.status(403).json({
        success: false,
        message: "Your courier account is suspended",
      });
    }

    // Attach verified courier profile.
    req.courier = courier;

    return next();
  } catch (error) {
    console.error("Courier authorization error:", error.name);

    return res.status(500).json({
      success: false,
      message: "Unable to verify courier access",
    });
  }
};

export default authMiddleware;