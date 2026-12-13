
import mongoose from "mongoose";
import Courier from "../models/Courier.js";

/* =========================================================
   GET AUTHENTICATED COURIER
========================================================= */

const getAuthenticatedCourier = async (req) => {
  const userId = req.user?._id || req.user?.id;

  if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
    return null;
  }

  return Courier.findOne({ userId });
};

/* =========================================================
   UPDATE COURIER LIVE LOCATION
========================================================= */

export const updateCourierLocation = async (req, res) => {
  try {
    const courier = await getAuthenticatedCourier(req);

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier profile not found",
      });
    }

    if (!courier.isActive || courier.verificationStatus !== "verified") {
      return res.status(403).json({
        success: false,
        message: "Your courier account is not approved",
      });
    }

    if (!courier.isLocationSharing) {
      return res.status(403).json({
        success: false,
        message: "Please enable location sharing first",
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
        message: "Invalid latitude or longitude",
      });
    }

    courier.currentLocation = {
      type: "Point",
      coordinates: [longitude, latitude],
    };

    courier.locationUpdatedAt = new Date();

    await courier.save();

    return res.status(200).json({
      success: true,
      message: "Courier location updated successfully",
      location: {
        latitude,
        longitude,
        updatedAt: courier.locationUpdatedAt,
      },
    });
  } catch (error) {
    console.error("Update courier location error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to update courier location",
    });
  }
};

/* =========================================================
   ENABLE / DISABLE LOCATION SHARING
========================================================= */

export const setCourierLocationSharing = async (req, res) => {
  try {
    const courier = await getAuthenticatedCourier(req);

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier profile not found",
      });
    }

    const { enabled } = req.body;

    if (typeof enabled !== "boolean") {
      return res.status(400).json({
        success: false,
        message: "Enabled must be true or false",
      });
    }

    if (enabled) {
      if (
        !courier.isActive ||
        courier.verificationStatus !== "verified" ||
        courier.status === "suspended"
      ) {
        return res.status(403).json({
          success: false,
          message: "Your courier account cannot share its location",
        });
      }

      courier.isLocationSharing = true;
    } else {
      courier.isLocationSharing = false;
    }

    await courier.save();

    return res.status(200).json({
      success: true,
      message: enabled
        ? "Location sharing enabled"
        : "Location sharing disabled",
      isLocationSharing: courier.isLocationSharing,
    });
  } catch (error) {
    console.error("Set courier location sharing error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to update location sharing",
    });
  }
};
