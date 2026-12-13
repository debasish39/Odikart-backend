import mongoose from "mongoose";
import Courier from "../models/Courier.js";
import Order from "../models/Order.js";
import CourierAssignmentSettings from "../models/CourierAssignmentSettings.js";
import { createOrderNotification } from "../utils/notificationService.js";

/* =========================================================
   CONFIGURATION
========================================================= */

const DEFAULT_RADIUS_METERS = 10_000;
const MAX_RADIUS_METERS = 50_000;
const DEFAULT_MAX_LOCATION_AGE_SECONDS = 120;
const MAX_LOCATION_AGE_SECONDS = 1800;
const MIN_LOCATION_AGE_SECONDS = 30;
const RESULT_LIMIT = 20;

const isValidObjectId = (value) =>
  Boolean(value) && mongoose.Types.ObjectId.isValid(value);

const getRadiusMeters = (value, fallback = DEFAULT_RADIUS_METERS) => {
  // Null/undefined means inherit the fallback; do not coerce null to zero.
  if (value === null || value === undefined || value === "") {
    return fallback;
  }

  const requestedRadius = Number(value);

  if (!Number.isFinite(requestedRadius)) {
    return fallback;
  }

  return Math.min(
    Math.max(requestedRadius, 100),
    MAX_RADIUS_METERS
  );
};

const getMaxLocationAgeSeconds = (value) => {
  const seconds = Number(value);
  if (!Number.isFinite(seconds)) return DEFAULT_MAX_LOCATION_AGE_SECONDS;
  return Math.min(
    Math.max(seconds, MIN_LOCATION_AGE_SECONDS),
    MAX_LOCATION_AGE_SECONDS
  );
};

/*
 * Order-level values override global values.
 * Missing/null order values inherit the global setting.
 */
const getEffectiveAssignmentSettings = async (order) => {
  const globalSettings = await CourierAssignmentSettings.findOne({ key: "global" })
    .lean();

  const override = order.shipping?.assignmentSettingsOverride || {};

  return {
    assignmentMode:
      override.assignmentMode ||
      globalSettings?.assignmentMode ||
      "manual",
    searchRadiusMeters: getRadiusMeters(
      override.searchRadiusMeters,
      getRadiusMeters(globalSettings?.searchRadiusMeters)
    ),
    maxLocationAgeSeconds: getMaxLocationAgeSeconds(
      override.maxLocationAgeSeconds ??
        globalSettings?.maxLocationAgeSeconds
    ),
  };
};

const getDeliveryCoordinates = (order) => {
  const latitude = Number(order.deliveryAddress?.location?.latitude);
  const longitude = Number(order.deliveryAddress?.location?.longitude);

  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180 ||
    (latitude === 0 && longitude === 0)
  ) {
    return null;
  }

  return { latitude, longitude };
};

/* =========================================================
   DISTANCE HELPER
========================================================= */

const calculateDistanceKm = (lat1, lon1, lat2, lon2) => {
  const toRadians = (degrees) => (degrees * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLon / 2) ** 2;

  return 2 * earthRadiusKm * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

/* =========================================================
   FIND ELIGIBLE NEARBY COURIERS
========================================================= */

const findNearbyCouriers = async ({
  coordinates,
  radiusMeters,
  maxLocationAgeSeconds,
}) => {
  const safeAgeSeconds = getMaxLocationAgeSeconds(maxLocationAgeSeconds);
  const locationCutoff = new Date(Date.now() - safeAgeSeconds * 1000);

  const couriers = await Courier.find({
    verificationStatus: "verified",
    isActive: true,
    status: "available",
    isLocationSharing: true,
    activeDelivery: null,
    locationUpdatedAt: { $gte: locationCutoff },
    currentLocation: {
      $near: {
        $geometry: {
          type: "Point",
          coordinates: [coordinates.longitude, coordinates.latitude],
        },
        $maxDistance: radiusMeters,
      },
    },
  })
    .select(
      "name photo vehicleType vehicleNumber rating totalDeliveries currentLocation locationUpdatedAt estimatedDeliveryMinutes maxActiveDeliveries"
    )
    .limit(RESULT_LIMIT)
    .lean();

  return couriers
    .filter((courier) => {
      const point = courier.currentLocation?.coordinates;
      return (
        Array.isArray(point) &&
        point.length === 2 &&
        Number.isFinite(point[0]) &&
        Number.isFinite(point[1]) &&
        !(point[0] === 0 && point[1] === 0)
      );
    })
    .map((courier) => {
      const [longitude, latitude] = courier.currentLocation.coordinates;
      const distanceKm = calculateDistanceKm(
        coordinates.latitude,
        coordinates.longitude,
        latitude,
        longitude
      );

      return {
        _id: courier._id,
        name: courier.name,
        photo: courier.photo || "",
        vehicleType: courier.vehicleType,
        vehicleNumber: courier.vehicleNumber || "",
        rating: courier.rating ?? 5,
        totalDeliveries: courier.totalDeliveries ?? 0,
        estimatedDeliveryMinutes: courier.estimatedDeliveryMinutes ?? 30,
        maxActiveDeliveries: courier.maxActiveDeliveries ?? 1,
        distanceKm: Number(distanceKm.toFixed(2)),
        locationUpdatedAt: courier.locationUpdatedAt,
      };
    })
    .sort((a, b) => a.distanceKm - b.distanceKm);
};

/* =========================================================
   GET NEARBY COURIERS FOR MANUAL ADMIN ASSIGNMENT
   Existing manual assignment UI can use this endpoint.
========================================================= */

export const getNearbyCouriersForOrder = async (req, res) => {
  try {
    const { orderId } = req.params;

    if (!isValidObjectId(orderId)) {
      return res.status(400).json({ success: false, message: "Invalid order ID" });
    }

    const order = await Order.findById(orderId)
      .select(
        "deliveryAddress.location.latitude deliveryAddress.location.longitude shipping.courier shipping.assignmentSettingsOverride status"
      )
      .lean();

    if (!order) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    if (order.shipping?.courier) {
      return res.status(409).json({
        success: false,
        code: "ORDER_ALREADY_ASSIGNED",
        message: "This order already has an assigned courier",
        assignedCourierId: order.shipping.courier,
      });
    }

    if (order.status !== "Ready for Pickup") {
      return res.status(409).json({
        success: false,
        code: "ORDER_NOT_READY_FOR_PICKUP",
        message: "Courier assignment is available after the order is Ready for Pickup",
        currentStatus: order.status,
      });
    }

    const coordinates = getDeliveryCoordinates(order);
    if (!coordinates) {
      return res.status(400).json({
        success: false,
        code: "ORDER_DELIVERY_LOCATION_MISSING",
        message: "This order does not have valid map coordinates",
      });
    }

    const effectiveSettings = await getEffectiveAssignmentSettings(order);
    const radiusMeters = effectiveSettings.searchRadiusMeters;
    const maxLocationAgeSeconds = effectiveSettings.maxLocationAgeSeconds;
    const couriers = await findNearbyCouriers({
      coordinates,
      radiusMeters,
      maxLocationAgeSeconds,
    });

    return res.status(200).json({
      success: true,
      message: couriers.length ? "Nearby couriers found" : "No eligible couriers found nearby",
      orderId: order._id,
      deliveryLocation: coordinates,
      search: {
        radiusMeters,
        maxLocationAgeSeconds,
        assignmentMode: effectiveSettings.assignmentMode,
        resultLimit: RESULT_LIMIT,
      },
      count: couriers.length,
      couriers,
    });
  } catch (error) {
    console.error("[COURIER RECOMMENDATION ERROR]", {
      name: error?.name,
      code: error?.code,
    });
    return res.status(500).json({
      success: false,
      message: "Failed to find nearby couriers",
    });
  }
};

/* =========================================================
   AUTOMATIC COURIER ASSIGNMENT
   Admin-only route. Tries nearest eligible courier first.
   If fallbackToManual=true and no courier can be reserved,
   returns manualFallbackAvailable=true without changing order.

   IMPORTANT:
   Courier.activeDelivery is a single Order reference, so this
   implementation intentionally reserves one active order per
   courier. maxActiveDeliveries > 1 is not enabled by this field.
========================================================= */

export const autoAssignCourierToOrder = async (req, res) => {
  let reservedCourierId = null;
  let assignmentCommitted = false;

  try {
    if (!req.user || req.user.role !== "admin") {
      return res.status(403).json({ success: false, message: "Admin access required" });
    }

    const { orderId } = req.params;
    const { estimatedDelivery } = req.body || {};

    if (!isValidObjectId(orderId)) {
      return res.status(400).json({ success: false, message: "Invalid order ID" });
    }

    const order = await Order.findById(orderId)
      .select(
        "orderNumber status deliveryAddress.location.latitude deliveryAddress.location.longitude shipping"
      )
      .lean();

    if (!order) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    if (order.shipping?.courier) {
      return res.status(409).json({
        success: false,
        code: "ORDER_ALREADY_ASSIGNED",
        message: "This order already has an assigned courier",
        assignedCourierId: order.shipping.courier,
      });
    }

    if (order.status !== "Ready for Pickup") {
      return res.status(409).json({
        success: false,
        code: "ORDER_NOT_READY_FOR_PICKUP",
        message: "Courier assignment is available after the order is Ready for Pickup",
        currentStatus: order.status,
      });
    }

    const coordinates = getDeliveryCoordinates(order);
    if (!coordinates) {
      return res.status(400).json({
        success: false,
        code: "ORDER_DELIVERY_LOCATION_MISSING",
        message: "This order does not have valid map coordinates",
      });
    }

    const effectiveSettings = await getEffectiveAssignmentSettings(order);
    const { assignmentMode, searchRadiusMeters, maxLocationAgeSeconds } =
      effectiveSettings;

    if (assignmentMode === "manual") {
      return res.status(200).json({
        success: true,
        assigned: false,
        assignmentMode,
        manualFallbackAvailable: true,
        code: "MANUAL_ASSIGNMENT_REQUIRED",
        message: "Global/order settings require manual courier assignment.",
        orderId: order._id,
      });
    }

    const radiusMeters = searchRadiusMeters;
    const candidates = await findNearbyCouriers({
      coordinates,
      radiusMeters,
      maxLocationAgeSeconds,
    });

    const fallbackToManual = assignmentMode === "automatic_fallback";

    if (!candidates.length) {
      return res.status(200).json({
        success: true,
        assigned: false,
        manualFallbackAvailable: fallbackToManual,
        code: "NO_ELIGIBLE_COURIER",
        message: fallbackToManual
          ? "No nearby courier is available. You can assign a courier manually."
          : "No nearby courier is available.",
        orderId: order._id,
        search: { radiusMeters, maxLocationAgeSeconds },
        candidatesTried: 0,
      });
    }

    const locationCutoff = new Date(
      Date.now() - maxLocationAgeSeconds * 1000
    );
    let reservedCourier = null;

    // Try candidates in nearest-first order. Atomic update prevents
    // two simultaneous assignment requests reserving the same courier.
    for (const candidate of candidates) {
      reservedCourier = await Courier.findOneAndUpdate(
        {
          _id: candidate._id,
          verificationStatus: "verified",
          isActive: true,
          status: "available",
          isLocationSharing: true,
          activeDelivery: null,
          locationUpdatedAt: { $gte: locationCutoff },
        },
        {
          $set: {
            status: "busy",
            activeDelivery: order._id,
          },
        },
        { new: true }
      ).select("_id name estimatedDeliveryMinutes");

      if (reservedCourier) {
        reservedCourierId = reservedCourier._id;
        break;
      }
    }

    if (!reservedCourier) {
      return res.status(200).json({
        success: true,
        assigned: false,
        manualFallbackAvailable: fallbackToManual,
        code: "COURIERS_BECAME_UNAVAILABLE",
        message: fallbackToManual
          ? "Nearby couriers became unavailable. Please assign a courier manually."
          : "No courier could be reserved. Please retry later.",
        orderId: order._id,
        search: { radiusMeters, maxLocationAgeSeconds },
        candidatesTried: candidates.length,
      });
    }

    const now = new Date();
    const deliveryMinutes = Number(estimatedDelivery) > 0
      ? Number(estimatedDelivery)
      : Number(reservedCourier.estimatedDeliveryMinutes) > 0
        ? Number(reservedCourier.estimatedDeliveryMinutes)
        : 30;

    const expectedDelivery = new Date(now.getTime() + deliveryMinutes * 60 * 1000);
    const trackingNumber = order.orderNumber
      ? `ODK-TRK-${String(order.orderNumber).replace(/^ODK-/, "")}`
      : `ODK-TRK-${Date.now()}`;
    const trackingUrl = `https://odikart.in/track-order/${encodeURIComponent(order.orderNumber || "")}`;

    // Conditional order update prevents duplicate assignment to one order.
    const updatedOrder = await Order.findOneAndUpdate(
      {
        _id: order._id,
        status: "Ready for Pickup",
        $or: [
          { "shipping.courier": null },
          { "shipping.courier": { $exists: false } },
        ],
      },
      {
        $set: {
          status: "Shipped",
          "shipping.courier": reservedCourier._id,
          "shipping.courierName": reservedCourier.name,
          "shipping.trackingNumber": trackingNumber,
          "shipping.trackingUrl": trackingUrl,
          "shipping.assignedAt": now,
          "shipping.shippedAt": now,
          "shipping.estimatedDelivery": expectedDelivery,
        },
        $push: {
          statusHistory: {
            status: "Shipped",
            date: now,
            updatedBy: req.user._id,
            changedBy: req.user._id,
            remark: `Courier automatically assigned: ${reservedCourier.name}. Tracking: ${trackingNumber}`,
          },
        },
      },
      { new: true, runValidators: true }
    );

    if (!updatedOrder) {
      // Compensating release if the order was changed by another request.
      await Courier.updateOne(
        { _id: reservedCourier._id, activeDelivery: order._id },
        { $set: { status: "available", activeDelivery: null } }
      );
      reservedCourierId = null;

      return res.status(409).json({
        success: false,
        code: "ORDER_ASSIGNMENT_CONFLICT",
        message: "The order changed while assigning a courier. Refresh and try again.",
      });
    }

    assignmentCommitted = true;

    // Notify the assigned courier through the existing Socket.IO room.
    try {
      const io = req.app.get("io");
      if (io) {
        io.to(`courier:${reservedCourier._id}`).emit("order-assigned", {
          orderId: updatedOrder._id,
          orderNumber: updatedOrder.orderNumber,
          status: updatedOrder.status,
        });
      }
    } catch (socketError) {
      console.error("[AUTO ASSIGN COURIER SOCKET ERROR]", {
        name: socketError?.name,
        code: socketError?.code,
      });
    }

    // Customer notification must not undo a successful assignment.
    try {
      await createOrderNotification({
        userId: order.userId,
        orderId: updatedOrder._id,
        title: "Order Shipped 🚚",
        message: `Your order ${order.orderNumber} has been shipped.`,
        link: `/orders/${updatedOrder._id}`,
      });
    } catch (notificationError) {
      console.error("[AUTO ASSIGN CUSTOMER NOTIFICATION ERROR]", {
        name: notificationError?.name,
        code: notificationError?.code,
      });
    }

    return res.status(200).json({
      success: true,
      assigned: true,
      assignmentMode,
      message: "Nearest available courier assigned successfully",
      search: { radiusMeters, maxLocationAgeSeconds },
      trackingNumber,
      trackingUrl,
      order: updatedOrder,
      courier: {
        _id: reservedCourier._id,
        name: reservedCourier.name,
        estimatedDeliveryMinutes: deliveryMinutes,
      },
      distanceKm: candidates.find(
        (candidate) => String(candidate._id) === String(reservedCourier._id)
      )?.distanceKm ?? null,
    });
  } catch (error) {
    if (reservedCourierId && !assignmentCommitted) {
      try {
        await Courier.updateOne(
          { _id: reservedCourierId, activeDelivery: req.params.orderId },
          { $set: { status: "available", activeDelivery: null } }
        );
      } catch (releaseError) {
        console.error("[AUTO ASSIGN COURIER RELEASE ERROR]", {
          name: releaseError?.name,
          code: releaseError?.code,
        });
      }
    }

    console.error("[AUTO COURIER ASSIGNMENT ERROR]", {
      name: error?.name,
      code: error?.code,
    });
    return res.status(500).json({
      success: false,
      message: "Failed to automatically assign a courier",
    });
  }
};
