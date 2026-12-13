import CourierAssignmentSettings from "../models/CourierAssignmentSettings.js";

const DEFAULT_SETTINGS = {
  assignmentMode: "manual",
  searchRadiusMeters: 10000,
  maxLocationAgeSeconds: 120,
};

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

// GET GLOBAL COURIER ASSIGNMENT SETTINGS
export const getCourierAssignmentSettings = async (req, res) => {
  try {
    if (!requireAdmin(req, res)) return;

    const settings = await CourierAssignmentSettings.findOneAndUpdate(
      { key: "global" },
      {
        $setOnInsert: {
          key: "global",
          ...DEFAULT_SETTINGS,
        },
      },
      {
        new: true,
        upsert: true,
        setDefaultsOnInsert: true,
      }
    );

    return res.status(200).json({
      success: true,
      settings,
    });
  } catch (error) {
    console.error("[GET COURIER SETTINGS ERROR]", error);

    return res.status(500).json({
      success: false,
      message: "Failed to load courier assignment settings",
    });
  }
};

// UPDATE GLOBAL COURIER ASSIGNMENT SETTINGS

// UPDATE GLOBAL COURIER ASSIGNMENT SETTINGS
export const updateCourierAssignmentSettings = async (req, res) => {
  try {
    if (!requireAdmin(req, res)) return;

    const body = req.body || {};
    const allowedModes = ["manual", "automatic", "automatic_fallback"];

    const updates = {};

    if (Object.prototype.hasOwnProperty.call(body, "assignmentMode")) {
      if (!allowedModes.includes(body.assignmentMode)) {
        return res.status(400).json({
          success: false,
          message: "Invalid assignment mode",
        });
      }

      updates.assignmentMode = body.assignmentMode;
    }

    const numericFields = [
      { key: "searchRadiusMeters", min: 100, max: 50000 },
      { key: "maxLocationAgeSeconds", min: 30, max: 1800 },
    ];

    for (const field of numericFields) {
      if (!Object.prototype.hasOwnProperty.call(body, field.key)) continue;

      const value = body[field.key];

      if (
        value === "" ||
        !Number.isInteger(Number(value)) ||
        Number(value) < field.min ||
        Number(value) > field.max
      ) {
        return res.status(400).json({
          success: false,
          message: `${field.key} must be an integer between ${field.min} and ${field.max}`,
        });
      }

      updates[field.key] = Number(value);
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        message: "Provide at least one setting to update",
      });
    }

    updates.updatedBy = req.user._id;

    // Build insert defaults without overlapping update fields.
    const insertDefaults = {
      key: "global",
      ...DEFAULT_SETTINGS,
    };

    for (const key of Object.keys(updates)) {
      delete insertDefaults[key];
    }

    const settings = await CourierAssignmentSettings.findOneAndUpdate(
      { key: "global" },
      {
        $set: updates,
        $setOnInsert: insertDefaults,
      },
      {
        returnDocument: "after",
        upsert: true,
        runValidators: true,
        setDefaultsOnInsert: true,
      }
    );

    return res.status(200).json({
      success: true,
      message: "Courier assignment settings updated successfully",
      settings,
    });
  } catch (error) {
    console.error("[UPDATE COURIER SETTINGS ERROR]", error);

    return res.status(500).json({
      success: false,
      message: "Failed to update courier assignment settings",
    });
  }
};
