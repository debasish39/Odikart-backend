
import mongoose from "mongoose";
import Order from "../models/Order.js";
import CourierAssignmentSettings from "../models/CourierAssignmentSettings.js";

const isValidObjectId = (value) =>
  Boolean(value) && mongoose.Types.ObjectId.isValid(value);

const requireAdmin = (req, res) => {
  if (req.user?.role !== "admin") {
    res.status(403).json({
      success: false,
      message: "Admin access required",
    });
    return false;
  }

  return true;
};

const getGlobalSettings = async () => {
  const settings = await CourierAssignmentSettings.findOne({
    key: "global",
  }).lean();

  return {
    assignmentMode: settings?.assignmentMode || "manual",
    searchRadiusMeters: settings?.searchRadiusMeters ?? 10000,
    maxLocationAgeSeconds: settings?.maxLocationAgeSeconds ?? 120,
  };
};

// GET ORDER-SPECIFIC COURIER ASSIGNMENT SETTINGS
export const getOrderCourierAssignmentSettings = async (req, res) => {
  try {
    if (!requireAdmin(req, res)) return;

    const { orderId } = req.params;

    if (!isValidObjectId(orderId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID",
      });
    }

    const order = await Order.findById(orderId)
      .select(
        "orderNumber status shipping.courier shipping.assignmentSettingsOverride"
      )
      .lean();

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    const globalSettings = await getGlobalSettings();
    const override = order.shipping?.assignmentSettingsOverride || {};

    const effectiveSettings = {
      assignmentMode:
        override.assignmentMode || globalSettings.assignmentMode,
      searchRadiusMeters:
        override.searchRadiusMeters ?? globalSettings.searchRadiusMeters,
      maxLocationAgeSeconds:
        override.maxLocationAgeSeconds ??
        globalSettings.maxLocationAgeSeconds,
    };

    return res.status(200).json({
      success: true,
      orderId: order._id,
      orderNumber: order.orderNumber,
      orderStatus: order.status,
      assignedCourier: order.shipping?.courier || null,
      override: {
        assignmentMode: override.assignmentMode ?? null,
        searchRadiusMeters: override.searchRadiusMeters ?? null,
        maxLocationAgeSeconds:
          override.maxLocationAgeSeconds ?? null,
        updatedBy: override.updatedBy ?? null,
        updatedAt: override.updatedAt ?? null,
      },
      globalSettings,
      effectiveSettings,
    });
  } catch (error) {
    console.error("[GET ORDER COURIER SETTINGS ERROR]", {
      name: error?.name,
      code: error?.code,
    });

    return res.status(500).json({
      success: false,
      message: "Failed to load order courier assignment settings",
    });
  }
};

// UPDATE ORDER-SPECIFIC COURIER ASSIGNMENT SETTINGS

export const updateOrderCourierAssignmentSettings = async (req, res) => {
  console.log("\n========== PER-ORDER SETTINGS UPDATE ==========");

  try {
    console.log("🔥 PER-ORDER CONTROLLER HIT");

    console.log("Request method:", req.method);
    console.log("Request URL:", req.originalUrl);
    console.log("Order ID:", req.params.orderId);
    console.log("Admin ID:", req.user?._id);
    console.log("User role:", req.user?.role);
    console.log("Request body:", req.body);

    if (!requireAdmin(req, res)) {
      console.log("❌ Admin authorization failed");
      return;
    }

    const { orderId } = req.params;

    if (!isValidObjectId(orderId)) {
      console.log("❌ Invalid MongoDB order ID");

      return res.status(400).json({
        success: false,
        message: "Invalid order ID",
      });
    }

    console.log("🔍 Searching order in MongoDB...");

    const order = await Order.findById(orderId);

    if (!order) {
      console.log("❌ Order not found");

      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    console.log("✅ Order found:", {
      id: order._id,
      orderNumber: order.orderNumber,
      status: order.status,
      courier: order.shipping?.courier || null,
    });

    if (order.shipping?.courier) {
      console.log("❌ Order already has an assigned courier");

      return res.status(409).json({
        success: false,
        code: "ORDER_ALREADY_ASSIGNED",
        message:
          "Courier settings cannot be changed after a courier is assigned",
      });
    }

    if (order.status !== "Ready for Pickup") {
      console.log("❌ Order status is not Ready for Pickup");

      return res.status(409).json({
        success: false,
        code: "ORDER_NOT_READY_FOR_PICKUP",
        message:
          "Courier assignment settings can only be changed when the order is Ready for Pickup",
        currentStatus: order.status,
      });
    }

    const body = req.body || {};

    const allowedModes = [
      "manual",
      "automatic",
      "automatic_fallback",
    ];

    const updates = {};

    if (Object.prototype.hasOwnProperty.call(body, "assignmentMode")) {
      if (
        body.assignmentMode !== null &&
        !allowedModes.includes(body.assignmentMode)
      ) {
        console.log("❌ Invalid assignment mode:", body.assignmentMode);

        return res.status(400).json({
          success: false,
          message:
            "assignmentMode must be manual, automatic, automatic_fallback, or null",
        });
      }

      updates.assignmentMode = body.assignmentMode;
    }

    const numericFields = [
      { key: "searchRadiusMeters", min: 100, max: 50000 },
      { key: "maxLocationAgeSeconds", min: 30, max: 1800 },
    ];

    for (const field of numericFields) {
      if (!Object.prototype.hasOwnProperty.call(body, field.key)) {
        continue;
      }

      const value = body[field.key];

      if (value === null) {
        updates[field.key] = null;
        continue;
      }

      if (
        value === "" ||
        !Number.isInteger(Number(value)) ||
        Number(value) < field.min ||
        Number(value) > field.max
      ) {
        console.log("❌ Invalid numeric setting:", {
          field: field.key,
          value,
        });

        return res.status(400).json({
          success: false,
          message: `${field.key} must be an integer between ${field.min} and ${field.max}, or null`,
        });
      }

      updates[field.key] = Number(value);
    }

    if (Object.keys(updates).length === 0) {
      console.log("❌ Empty settings update");

      return res.status(400).json({
        success: false,
        message: "Provide at least one setting to update",
      });
    }

    console.log("📝 Validated updates:", updates);

    if (!order.shipping) {
      order.shipping = {};
    }

    const currentOverride =
      order.shipping.assignmentSettingsOverride || {};

    console.log("📦 Current order override:", currentOverride);

    const nextOverride = {
      assignmentMode: currentOverride.assignmentMode ?? null,
      searchRadiusMeters:
        currentOverride.searchRadiusMeters ?? null,
      maxLocationAgeSeconds:
        currentOverride.maxLocationAgeSeconds ?? null,
      ...updates,
      updatedBy: req.user._id,
      updatedAt: new Date(),
    };

    console.log("🛠️ New order override:", nextOverride);

    order.shipping.assignmentSettingsOverride = nextOverride;

    console.log("💾 Saving Order document...");

    const savedOrder = await order.save();

    console.log("✅ Order document saved:", {
      id: savedOrder._id,
      orderNumber: savedOrder.orderNumber,
      override:
        savedOrder.shipping?.assignmentSettingsOverride,
    });

    // Read back from MongoDB to verify persistence.
    const verifiedOrder = await Order.findById(orderId)
      .select("shipping.assignmentSettingsOverride")
      .lean();

    console.log("🔎 MongoDB persistence verification:", {
      orderId: verifiedOrder?._id,
      override:
        verifiedOrder?.shipping?.assignmentSettingsOverride,
    });

    const globalSettings = await getGlobalSettings();

    const effectiveSettings = {
      assignmentMode:
        nextOverride.assignmentMode ||
        globalSettings.assignmentMode,
      searchRadiusMeters:
        nextOverride.searchRadiusMeters ??
        globalSettings.searchRadiusMeters,
      maxLocationAgeSeconds:
        nextOverride.maxLocationAgeSeconds ??
        globalSettings.maxLocationAgeSeconds,
    };

    console.log("🌍 Global settings:", globalSettings);
    console.log("⚙️ Effective settings:", effectiveSettings);

    console.log("========== UPDATE SUCCESS ==========\n");

    return res.status(200).json({
      success: true,
      message:
        "Order courier assignment settings updated successfully",
      orderId: savedOrder._id,
      orderNumber: savedOrder.orderNumber,
      override: verifiedOrder?.shipping?.assignmentSettingsOverride,
      globalSettings,
      effectiveSettings,
    });

  } catch (error) {
    console.error("\n========== ORDER SETTINGS ERROR ==========");
    console.error("Error name:", error.name);
    console.error("Error message:", error.message);
    console.error("Error code:", error.code);
    console.error("Stack:", error.stack);
    console.error("============================================\n");

    return res.status(500).json({
      success: false,
      message: "Failed to update order courier assignment settings",
      debug: {
        error: error.message,
        code: error.code || null,
      },
    });
  }
};
