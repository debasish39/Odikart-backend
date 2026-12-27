
import express from "express";

import {
  getWarehouses,
  createWarehouse,
  updateWarehouse,
  setDefaultWarehouse,
  toggleWarehouseStatus,
  deleteWarehouse,
} from "../controllers/warehouseController.js";

import authMiddleware from "../middleware/authMiddleware.js";
import authorizeRoles from "../middleware/roleMiddleware.js";

const router = express.Router();

// All warehouse management routes require admin authentication.
router.use(authMiddleware);
router.use(authorizeRoles("admin"));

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

export default router;
