
import mongoose from "mongoose";

import Warehouse from "../models/Warehouse.js";
import Product from "../models/Product.js";
import WarehouseInventory from "../models/WarehouseInventory.js";

// ============================================
// GET ALL WAREHOUSE INVENTORY
// GET /api/admin/warehouses/inventory
// ============================================

export const getWarehouseInventory = async (req, res) => {
  try {
    const inventory = await WarehouseInventory.find()
      .populate({
        path: "warehouseId",
        select: "name code address isActive",
      })
      .populate({
        path: "productId",
        select: "title media variants status isActive isDeleted",
      })
      .sort({ updatedAt: -1 })
      .lean();

    const formattedInventory = inventory.map((item) => ({
      ...item,

      warehouse: item.warehouseId || null,
      product: item.productId || null,

      availableStock:
        Number(item.stock || 0) -
        Number(item.reservedStock || 0),
    }));

    return res.status(200).json({
      success: true,
      count: formattedInventory.length,
      inventory: formattedInventory,
    });
  } catch (error) {
    console.error("Get warehouse inventory error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to fetch warehouse inventory.",
    });
  }
};

// ============================================
// CREATE WAREHOUSE INVENTORY
// POST /api/admin/warehouses/inventory
// ============================================

export const createWarehouseInventory = async (req, res) => {
  try {
    const {
      warehouseId,
      productId,
      variantSku,
      stock,
    } = req.body;

    // Validate required fields
    if (
      !warehouseId ||
      !productId ||
      !variantSku ||
      stock === undefined
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Warehouse, product, variant SKU and stock are required.",
      });
    }

    // Validate MongoDB IDs
    if (
      !mongoose.isValidObjectId(warehouseId) ||
      !mongoose.isValidObjectId(productId)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid warehouse or product ID.",
      });
    }

    // Validate stock
    const physicalStock = Number(stock);

    if (
      !Number.isSafeInteger(physicalStock) ||
      physicalStock < 0
    ) {
      return res.status(400).json({
        success: false,
        message: "Stock must be a non-negative whole number.",
      });
    }

    const normalizedSku = String(variantSku).trim();

    if (!normalizedSku) {
      return res.status(400).json({
        success: false,
        message: "Variant SKU is required.",
      });
    }

    // Verify warehouse
    const warehouse = await Warehouse.findById(warehouseId);

    if (!warehouse) {
      return res.status(404).json({
        success: false,
        message: "Warehouse not found.",
      });
    }

    if (!warehouse.isActive) {
      return res.status(400).json({
        success: false,
        message: "Cannot add inventory to an inactive warehouse.",
      });
    }

    // Verify product
    const product = await Product.findById(productId);

    if (!product) {
      return res.status(404).json({
        success: false,
        message: "Product not found.",
      });
    }

    if (product.isActive === false || product.isDeleted === true) {
      return res.status(400).json({
        success: false,
        message: "Cannot add inventory for an inactive or deleted product.",
      });
    }

    // Verify exact SKU belongs to the product
    const variant = product.variants.find(
      (item) =>
        String(item.sku || "").trim() === normalizedSku
    );

    if (!variant) {
      return res.status(400).json({
        success: false,
        message: "This SKU does not belong to the selected product.",
      });
    }

    if (variant.isActive === false) {
      return res.status(400).json({
        success: false,
        message: "This product variant is inactive.",
      });
    }

    // Prevent duplicate warehouse + product + SKU
    const existingInventory = await WarehouseInventory.findOne({
      warehouseId,
      productId,
      variantSku: normalizedSku,
    });

    if (existingInventory) {
      return res.status(409).json({
        success: false,
        message:
          "Inventory already exists for this product variant in this warehouse. Update its stock instead.",
      });
    }

    // Create inventory
    const inventory = await WarehouseInventory.create({
      warehouseId,
      productId,
      variantSku: normalizedSku,
      stock: physicalStock,
      reservedStock: 0,
      updatedBy: req.user?._id || req.user?.id || null,
    });

    const populatedInventory = await WarehouseInventory.findById(
      inventory._id
    )
      .populate("warehouseId", "name code")
      .populate(
        "productId",
        "title variants.sku variants.attributes"
      );

    return res.status(201).json({
      success: true,
      message: "Warehouse inventory created successfully.",
      inventory: {
        ...populatedInventory.toObject(),
        availableStock:
          populatedInventory.stock -
          populatedInventory.reservedStock,
      },
    });
  } catch (error) {
    console.error("Create warehouse inventory error:", error);

    // Handles concurrent duplicate creation
    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message:
          "Inventory already exists for this product variant in this warehouse.",
      });
    }

    if (error.name === "ValidationError") {
      return res.status(400).json({
        success: false,
        message: error.message,
      });
    }

    return res.status(500).json({
      success: false,
      message: "Failed to create warehouse inventory.",
    });
  }
};


// ============================================
// UPDATE PHYSICAL STOCK
// PATCH /api/admin/warehouses/inventory/:inventoryId/stock
// ============================================

export const updateWarehouseInventoryStock = async (
  req,
  res
) => {
  try {
    const { inventoryId } = req.params;
    const { stock } = req.body;

    if (!mongoose.isValidObjectId(inventoryId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid inventory ID.",
      });
    }

    const physicalStock = Number(stock);

    if (
      stock === undefined ||
      !Number.isSafeInteger(physicalStock) ||
      physicalStock < 0
    ) {
      return res.status(400).json({
        success: false,
        message: "Stock must be a non-negative whole number.",
      });
    }

    // Atomic condition: requested stock must not be below reserved stock.
    const inventory = await WarehouseInventory.findOneAndUpdate(
      {
        _id: inventoryId,
        $expr: {
          $lte: [
            { $ifNull: ["$reservedStock", 0] },
            physicalStock,
          ],
        },
      },
      {
        $set: {
          stock: physicalStock,
          updatedBy:
            req.user?._id || req.user?.id || null,
        },
      },
      {
        new: true,
        runValidators: true,
      }
    )
      .populate("warehouseId", "name code")
      .populate(
        "productId",
        "title variants.sku variants.attributes"
      );

    if (!inventory) {
      const existing = await WarehouseInventory.findById(
        inventoryId
      );

      if (!existing) {
        return res.status(404).json({
          success: false,
          message: "Inventory record not found.",
        });
      }

      return res.status(400).json({
        success: false,
        message:
          `Physical stock cannot be lower than reserved stock (${existing.reservedStock}).`,
      });
    }

    return res.status(200).json({
      success: true,
      message: "Warehouse stock updated successfully.",
      inventory: {
        ...inventory.toObject(),
        availableStock:
          inventory.stock - inventory.reservedStock,
      },
    });
  } catch (error) {
    console.error("Update warehouse inventory error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to update warehouse stock.",
    });
  }
};
