
import Courier from "../models/Courier.js";

/**
 * Register or update a courier's FCM device token.
 * Requires verifiedCourierAuth middleware.
 */
export const registerFcmToken = async (req, res) => {
  try {
    const { token, platform = "android" } = req.body;

    if (!token || typeof token !== "string" || !token.trim()) {
      return res.status(400).json({
        success: false,
        message: "A valid FCM token is required.",
      });
    }

    if (!["android", "ios"].includes(platform)) {
      return res.status(400).json({
        success: false,
        message: "Invalid device platform.",
      });
    }

    const courier = await Courier.findById(req.courier._id)
      .select("+fcmTokens");

    if (!courier) {
      return res.status(404).json({
        success: false,
        message: "Courier profile not found.",
      });
    }

    const existingToken = courier.fcmTokens.find(
      (item) => item.token === token.trim()
    );

    if (existingToken) {
      existingToken.platform = platform;
      existingToken.updatedAt = new Date();
    } else {
      courier.fcmTokens.push({
        token: token.trim(),
        platform,
        updatedAt: new Date(),
      });
    }

    await courier.save();

    return res.status(200).json({
      success: true,
      message: "FCM token registered successfully.",
    });
  } catch (error) {
    console.error("Register FCM token error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to register notification token.",
    });
  }
};

/**
 * Remove a courier's FCM device token.
 * Useful during logout.
 */
export const removeFcmToken = async (req, res) => {
  try {
    const { token } = req.body;

    if (!token || typeof token !== "string") {
      return res.status(400).json({
        success: false,
        message: "FCM token is required.",
      });
    }

    const result = await Courier.updateOne(
      { _id: req.courier._id },
      {
        $pull: {
          fcmTokens: {
            token: token.trim(),
          },
        },
      }
    );

    return res.status(200).json({
      success: true,
      message: "FCM token removed successfully.",
    });
  } catch (error) {
    console.error("Remove FCM token error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to remove notification token.",
    });
  }
};
