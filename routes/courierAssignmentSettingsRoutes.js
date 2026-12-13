import express from "express";

import {
  getCourierAssignmentSettings,
  updateCourierAssignmentSettings,
} from "../controllers/courierAssignmentSettingsController.js";

import authMiddleware from "../middleware/authMiddleware.js";
import authorizeRoles from "../middleware/roleMiddleware.js";

const router = express.Router();

/* =========================================================
   ADMIN: COURIER ASSIGNMENT SETTINGS
========================================================= */

// Read the global courier assignment preferences.
router.get(
  "/",
  authMiddleware,
  authorizeRoles("admin"),
  getCourierAssignmentSettings,
);

// Update the global courier assignment preferences.
router.put(
  "/",
  authMiddleware,
  authorizeRoles("admin"),
  updateCourierAssignmentSettings,
);

export default router;