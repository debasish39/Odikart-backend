
import express from "express";

import {
  createCourierCompany,
  getCourierCompanies,
  getCourierCompanyById,
  updateCourierCompany,
  deleteCourierCompany,
  enableCourierCompany,
} from "../controllers/courierCompanyController.js";

import { protectAdmin } from "../middleware/authMiddleware.js";

const router = express.Router();

// Admin company management
router.post("/", protectAdmin, createCourierCompany);
router.get("/", protectAdmin, getCourierCompanies);
router.get("/:id", protectAdmin, getCourierCompanyById);
router.put("/:id", protectAdmin, updateCourierCompany);
router.delete("/:id", protectAdmin, deleteCourierCompany);
router.put("/:id/enable", protectAdmin, enableCourierCompany);

export default router;
