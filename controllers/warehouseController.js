
import mongoose from "mongoose";
import Warehouse from "../models/Warehouse.js";


// =====================================
// SERVICEABLE PIN CODE HELPERS
// =====================================
const normalizeServiceablePincodes = (value) => {
  if (!Array.isArray(value)) {
    return {
      valid: false,
      pincodes: [],
    };
  }

  const pincodes = value.map((pin) => String(pin).trim());

  const hasInvalidPin = pincodes.some(
    (pin) => !/^[1-9][0-9]{5}$/.test(pin)
  );

  if (hasInvalidPin) {
    return {
      valid: false,
      pincodes: [],
    };
  }

  return {
    valid: true,
    pincodes: [...new Set(pincodes)],
  };
};

// =====================================
// GET ALL WAREHOUSES
// =====================================
export const getWarehouses = async (req, res) => {
  try {
    const warehouses = await Warehouse.find()
      .sort({ isDefault: -1, createdAt: -1 });

    return res.status(200).json({
      success: true,
      warehouses,
    });
  } catch (error) {
    console.error("Get warehouses error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch warehouses",
    });
  }
};

// =====================================
// CREATE WAREHOUSE
// =====================================
export const createWarehouse = async (req, res) => {
  try {
    const {
      name,
      code,
      imageUrl = "",
      contactPerson,
      phone,
      address,
      latitude,
      longitude,
      mapUrl,
      isDefault,
      serviceablePincodes = [],
    } = req.body;

    if (
      !name?.trim() ||
      !code?.trim() ||
      !address?.trim()
    ) {
      return res.status(400).json({
        success: false,
        message: "Name, code and address are required",
      });
    }

    const pinResult = normalizeServiceablePincodes(
      serviceablePincodes
    );

    if (!pinResult.valid) {
      return res.status(400).json({
        success: false,
        message: "Please provide valid six-digit Indian PIN codes.",
      });
    }

    const lat = Number(latitude);
    const lng = Number(longitude);

    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      return res.status(400).json({
        success: false,
        message: "Valid latitude and longitude are required",
      });
    }

    const normalizedCode = code.trim().toUpperCase();

    const existing = await Warehouse.findOne({
      code: normalizedCode,
    });

    if (existing) {
      return res.status(409).json({
        success: false,
        message: "Warehouse code already exists",
      });
    }

    const shouldBeDefault =
      Boolean(isDefault) ||
      !(await Warehouse.exists({ isDefault: true }));

    // Use a transaction so default switching is atomic.
    const session = await mongoose.startSession();

    let warehouse;

    try {
      await session.withTransaction(async () => {
        if (shouldBeDefault) {
          await Warehouse.updateMany(
            { isDefault: true },
            { $set: { isDefault: false } },
            { session }
          );
        }

        const created = await Warehouse.create(
          [
            {
              name: name.trim(),
              code: normalizedCode,
              imageUrl: typeof imageUrl === "string" ? imageUrl.trim() : "",
              contactPerson: contactPerson?.trim() || "",
              phone: phone?.trim() || "",
              address: address.trim(),
              latitude: lat,
              longitude: lng,
              mapUrl: mapUrl?.trim() || "",
              serviceablePincodes: pinResult.pincodes,
              isDefault: shouldBeDefault,
              isActive: true,
              createdBy: req.user?._id || null,
            },
          ],
          { session }
        );

        warehouse = created[0];
      });
    } finally {
      await session.endSession();
    }

    return res.status(201).json({
      success: true,
      message: "Warehouse created successfully",
      warehouse,
    });
  } catch (error) {
    console.error("Create warehouse error:", error);

    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: "Warehouse code or default already exists",
      });
    }

    return res.status(500).json({
      success: false,
      message: "Unable to create warehouse",
    });
  }
};

// =====================================
// UPDATE WAREHOUSE
// =====================================
export const updateWarehouse = async (req, res) => {
  try {
    const { warehouseId } = req.params;

    if (!mongoose.isValidObjectId(warehouseId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid warehouse ID",
      });
    }

    const allowedFields = [
      "name",
      "code",
      "imageUrl",
      "contactPerson",
      "phone",
      "address",
      "latitude",
      "longitude",
      "mapUrl",
      "serviceablePincodes",
    ];

    const updates = {};

    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        updates[field] = req.body[field];
      }
    }

    if (updates.serviceablePincodes !== undefined) {
      const pinResult = normalizeServiceablePincodes(
        updates.serviceablePincodes
      );

      if (!pinResult.valid) {
        return res.status(400).json({
          success: false,
          message: "Please provide valid six-digit Indian PIN codes.",
        });
      }

      updates.serviceablePincodes = pinResult.pincodes;
    }

    if (updates.imageUrl !== undefined) {
      if (typeof updates.imageUrl !== "string") {
        return res.status(400).json({
          success: false,
          message: "Image URL must be a valid string",
        });
      }

      updates.imageUrl = updates.imageUrl.trim();
    }

    if (updates.name !== undefined) {
      if (!String(updates.name).trim()) {
        return res.status(400).json({
          success: false,
          message: "Warehouse name is required",
        });
      }
      updates.name = String(updates.name).trim();
    }

    if (updates.code !== undefined) {
      if (!String(updates.code).trim()) {
        return res.status(400).json({
          success: false,
          message: "Warehouse code is required",
        });
      }
      updates.code = String(updates.code).trim().toUpperCase();
    }

    if (updates.address !== undefined) {
      if (!String(updates.address).trim()) {
        return res.status(400).json({
          success: false,
          message: "Warehouse address is required",
        });
      }
      updates.address = String(updates.address).trim();
    }

    if (updates.latitude !== undefined) {
      updates.latitude = Number(updates.latitude);
    }

    if (updates.longitude !== undefined) {
      updates.longitude = Number(updates.longitude);
    }

    if (
      (updates.latitude !== undefined &&
        (!Number.isFinite(updates.latitude) ||
          updates.latitude < -90 ||
          updates.latitude > 90)) ||
      (updates.longitude !== undefined &&
        (!Number.isFinite(updates.longitude) ||
          updates.longitude < -180 ||
          updates.longitude > 180))
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid warehouse coordinates",
      });
    }

    if (
      updates.latitude !== undefined ||
      updates.longitude !== undefined
    ) {
      const current = await Warehouse.findById(warehouseId);

      if (!current) {
        return res.status(404).json({
          success: false,
          message: "Warehouse not found",
        });
      }

      updates.latitude ??= current.latitude;
      updates.longitude ??= current.longitude;
    }

    if (updates.code) {
      const duplicate = await Warehouse.findOne({
        code: updates.code,
        _id: { $ne: warehouseId },
      });

      if (duplicate) {
        return res.status(409).json({
          success: false,
          message: "Warehouse code already exists",
        });
      }
    }

    const warehouse = await Warehouse.findByIdAndUpdate(
      warehouseId,
      { $set: updates },
      { new: true, runValidators: true }
    );

    if (!warehouse) {
      return res.status(404).json({
        success: false,
        message: "Warehouse not found",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Warehouse updated successfully",
      warehouse,
    });
  } catch (error) {
    console.error("Update warehouse error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to update warehouse",
    });
  }
};

// =====================================
// SET DEFAULT WAREHOUSE
// =====================================
export const setDefaultWarehouse = async (req, res) => {
  const session = await mongoose.startSession();

  try {
    const { warehouseId } = req.params;

    if (!mongoose.isValidObjectId(warehouseId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid warehouse ID",
      });
    }

    let warehouse;

    await session.withTransaction(async () => {
      warehouse = await Warehouse.findOne({
        _id: warehouseId,
        isActive: true,
      }).session(session);

      if (!warehouse) {
        throw new Error("ACTIVE_WAREHOUSE_NOT_FOUND");
      }

      await Warehouse.updateMany(
        { isDefault: true },
        { $set: { isDefault: false } },
        { session }
      );

      warehouse.isDefault = true;
      await warehouse.save({ session });
    });

    return res.status(200).json({
      success: true,
      message: "Default warehouse updated",
      warehouse,
    });
  } catch (error) {
    if (error.message === "ACTIVE_WAREHOUSE_NOT_FOUND") {
      return res.status(404).json({
        success: false,
        message: "Active warehouse not found",
      });
    }

    console.error("Set default warehouse error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to set default warehouse",
    });
  } finally {
    await session.endSession();
  }
};

// =====================================
// ACTIVATE / DEACTIVATE
// =====================================
export const toggleWarehouseStatus = async (req, res) => {
  try {
    const { warehouseId } = req.params;
    const { isActive } = req.body;

    if (!mongoose.isValidObjectId(warehouseId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid warehouse ID",
      });
    }

    if (typeof isActive !== "boolean") {
      return res.status(400).json({
        success: false,
        message: "isActive must be true or false",
      });
    }

    const warehouse = await Warehouse.findById(warehouseId);

    if (!warehouse) {
      return res.status(404).json({
        success: false,
        message: "Warehouse not found",
      });
    }

    if (!isActive && warehouse.isDefault) {
      return res.status(400).json({
        success: false,
        message: "Set another default warehouse before deactivating this one",
      });
    }

    warehouse.isActive = isActive;
    await warehouse.save();

    return res.status(200).json({
      success: true,
      message: `Warehouse ${isActive ? "activated" : "deactivated"} successfully`,
      warehouse,
    });
  } catch (error) {
    console.error("Toggle warehouse error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to update warehouse status",
    });
  }
};

// =====================================
// DELETE WAREHOUSE
// =====================================
export const deleteWarehouse = async (req, res) => {
  try {
    const { warehouseId } = req.params;

    if (!mongoose.isValidObjectId(warehouseId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid warehouse ID",
      });
    }

    const warehouse = await Warehouse.findById(warehouseId);

    if (!warehouse) {
      return res.status(404).json({
        success: false,
        message: "Warehouse not found",
      });
    }

    if (warehouse.isDefault) {
      return res.status(400).json({
        success: false,
        message: "Set another default warehouse before deleting this one",
      });
    }

    await warehouse.deleteOne();

    return res.status(200).json({
      success: true,
      message: "Warehouse deleted successfully",
    });
  } catch (error) {
    console.error("Delete warehouse error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to delete warehouse",
    });
  }
};
