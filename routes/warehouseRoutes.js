
import express from "express";

import {
  getWarehouses,
  createWarehouse,
  updateWarehouse,
  setDefaultWarehouse,
  toggleWarehouseStatus,
  deleteWarehouse,
} from "../controllers/warehouseController.js";

import {
  getWarehouseInventory,
  createWarehouseInventory,
  updateWarehouseInventoryStock,
} from "../controllers/warehouseInventoryController.js";

import authMiddleware from "../middleware/authMiddleware.js";
import authorizeRoles from "../middleware/roleMiddleware.js";

const router = express.Router();

// All warehouse management routes require admin authentication.
router.use(authMiddleware);
router.use(authorizeRoles("admin"));

// ========================================
// WAREHOUSE MANAGEMENT
// ========================================

// Get all warehouses
router.get("/", getWarehouses);

// Create warehouse
router.post("/", createWarehouse);

// Update warehouse
router.put("/:warehouseId", updateWarehouse);

// Set default warehouse
router.patch("/:warehouseId/default", setDefaultWarehouse);

// Activate / deactivate warehouse
router.patch("/:warehouseId/status", toggleWarehouseStatus);

// Delete warehouse
router.delete("/:warehouseId", deleteWarehouse);


// ========================================
// WAREHOUSE INVENTORY MANAGEMENT
// ========================================

// Get inventory for all warehouses
router.get("/inventory", getWarehouseInventory);

// Add inventory for a warehouse
router.post("/inventory", createWarehouseInventory);

// Update physical stock quantity
router.patch(
  "/inventory/:inventoryId/stock",
  updateWarehouseInventoryStock
);

export default router;
