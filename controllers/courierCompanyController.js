
import mongoose from "mongoose";
import CourierCompany from "../models/CourierCompany.js";

/* =====================================================
   CREATE COURIER COMPANY
===================================================== */
export const createCourierCompany = async (req, res) => {
  try {
    const {
      name,
      code,
      logo,
      description,
      website,
      email,
      phone,
      customerCareNumber,
      trackingUrl,
      apiBaseUrl,
      apiKey,
      estimatedDeliveryDays,
      supportsCOD,
      supportsReturn,
      supportsInternational,
      serviceAreas,
      baseCharge,
      pricePerKg,
      codCharge,
      featured,
      isActive,
    } = req.body;

    if (!name?.trim() || !code?.trim()) {
      return res.status(400).json({
        success: false,
        message: "Company name and code are required",
      });
    }

    const normalizedCode = code.trim().toUpperCase();

    const existingCompany = await CourierCompany.findOne({
      $or: [
        { code: normalizedCode },
        { name: { $regex: `^${name.trim()}$`, $options: "i" } },
      ],
    });

    if (existingCompany) {
      return res.status(409).json({
        success: false,
        message: "A courier company with this name or code already exists",
      });
    }

    const company = await CourierCompany.create({
      name: name.trim(),
      code: normalizedCode,
      logo,
      description,
      website,
      email,
      phone,
      customerCareNumber,
      trackingUrl,
      apiBaseUrl,
      apiKey,
      estimatedDeliveryDays,
      supportsCOD,
      supportsReturn,
      supportsInternational,
      serviceAreas,
      baseCharge,
      pricePerKg,
      codCharge,
      featured,
      isActive,
    });

    return res.status(201).json({
      success: true,
      message: "Courier company created successfully",
      data: company,
    });
  } catch (error) {
    console.error("Create courier company error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to create courier company",
      error: error.message,
    });
  }
};

/* =====================================================
   GET ALL COURIER COMPANIES
===================================================== */
export const getCourierCompanies = async (req, res) => {
  try {
    const {
      search,
      isActive,
      featured,
      page = 1,
      limit = 20,
    } = req.query;

    const filter = {};

    if (isActive !== undefined) {
      filter.isActive = isActive === "true";
    }

    if (featured !== undefined) {
      filter.featured = featured === "true";
    }

    if (search?.trim()) {
      const escapedSearch = search.trim().replace(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&"
      );

      filter.$or = [
        { name: { $regex: escapedSearch, $options: "i" } },
        { code: { $regex: escapedSearch, $options: "i" } },
      ];
    }

    const pageNumber = Math.max(1, Number(page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(limit) || 20));

    const [companies, total] = await Promise.all([
      CourierCompany.find(filter)
        .sort({ featured: -1, createdAt: -1 })
        .skip((pageNumber - 1) * pageSize)
        .limit(pageSize)
        .lean(),

      CourierCompany.countDocuments(filter),
    ]);

    return res.status(200).json({
      success: true,
      data: companies,
      pagination: {
        total,
        page: pageNumber,
        limit: pageSize,
        totalPages: Math.ceil(total / pageSize),
      },
    });
  } catch (error) {
    console.error("Get courier companies error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to fetch courier companies",
      error: error.message,
    });
  }
};

/* =====================================================
   GET COURIER COMPANY BY ID
===================================================== */
export const getCourierCompanyById = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid courier company ID",
      });
    }

    const company = await CourierCompany.findById(id).lean();

    if (!company) {
      return res.status(404).json({
        success: false,
        message: "Courier company not found",
      });
    }

    return res.status(200).json({
      success: true,
      data: company,
    });
  } catch (error) {
    console.error("Get courier company error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to fetch courier company",
      error: error.message,
    });
  }
};

/* =====================================================
   UPDATE COURIER COMPANY
===================================================== */
export const updateCourierCompany = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid courier company ID",
      });
    }

    const allowedFields = [
      "name",
      "code",
      "logo",
      "description",
      "website",
      "email",
      "phone",
      "customerCareNumber",
      "trackingUrl",
      "apiBaseUrl",
      "apiKey",
      "estimatedDeliveryDays",
      "supportsCOD",
      "supportsReturn",
      "supportsInternational",
      "serviceAreas",
      "baseCharge",
      "pricePerKg",
      "codCharge",
      "featured",
      "isActive",
    ];

    const updates = {};

    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        updates[field] = req.body[field];
      }
    }

    if (updates.name !== undefined) {
      if (!updates.name.trim()) {
        return res.status(400).json({
          success: false,
          message: "Company name cannot be empty",
        });
      }

      updates.name = updates.name.trim();
    }

    if (updates.code !== undefined) {
      if (!updates.code.trim()) {
        return res.status(400).json({
          success: false,
          message: "Company code cannot be empty",
        });
      }

      updates.code = updates.code.trim().toUpperCase();
    }

    const duplicateConditions = [];

    if (updates.code) {
      duplicateConditions.push({ code: updates.code });
    }

    if (updates.name) {
      duplicateConditions.push({
        name: { $regex: `^${updates.name}$`, $options: "i" },
      });
    }

    if (duplicateConditions.length) {
      const duplicate = await CourierCompany.findOne({
        _id: { $ne: id },
        $or: duplicateConditions,
      });

      if (duplicate) {
        return res.status(409).json({
          success: false,
          message: "Another courier company already uses this name or code",
        });
      }
    }

    const company = await CourierCompany.findByIdAndUpdate(
      id,
      { $set: updates },
      {
        returnDocument: "after",
        runValidators: true,
      }
    );

    if (!company) {
      return res.status(404).json({
        success: false,
        message: "Courier company not found",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Courier company updated successfully",
      data: company,
    });
  } catch (error) {
    console.error("Update courier company error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to update courier company",
      error: error.message,
    });
  }
};

/* =====================================================
   DELETE COURIER COMPANY
===================================================== */
export const deleteCourierCompany = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid courier company ID",
      });
    }

    const company = await CourierCompany.findByIdAndDelete(id);

    if (!company) {
      return res.status(404).json({
        success: false,
        message: "Courier company not found",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Courier company deleted successfully",
    });
  } catch (error) {
    console.error("Delete courier company error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to delete courier company",
      error: error.message,
    });
  }
};

/* =====================================================
   ENABLE / DISABLE COURIER COMPANY
===================================================== */
export const enableCourierCompany = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid courier company ID",
      });
    }

    const company = await CourierCompany.findById(id);

    if (!company) {
      return res.status(404).json({
        success: false,
        message: "Courier company not found",
      });
    }

    company.isActive = !company.isActive;
    await company.save();

    return res.status(200).json({
      success: true,
      message: `Courier company ${
        company.isActive ? "enabled" : "disabled"
      } successfully`,
      data: company,
    });
  } catch (error) {
    console.error("Toggle courier company error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to change courier company status",
      error: error.message,
    });
  }
};
