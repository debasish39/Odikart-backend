
import Earning from "../models/Earning.js";

// GET /api/couriers/earnings/dashboard
export const getCourierEarningsDashboard = async (req, res) => {
  try {
    const courierId = req.courier._id;

    const earnings = await Earning.find({ courier: courierId })
      .sort({ earnedAt: -1 })
      .lean();

    const totalEarned = earnings.reduce(
      (sum, item) => sum + (item.total || 0),
      0
    );

    const pendingAmount = earnings
      .filter((item) => item.payoutStatus === "pending")
      .reduce((sum, item) => sum + (item.total || 0), 0);

    const paidAmount = earnings
      .filter((item) => item.payoutStatus === "paid")
      .reduce((sum, item) => sum + (item.total || 0), 0);

    const now = new Date();

    const weeklyEarnings = earnings
      .filter(
        (item) =>
          item.payoutWeekStart <= now &&
          item.payoutWeekEnd >= now
      )
      .reduce((sum, item) => sum + (item.total || 0), 0);

    const totalDistanceKm = earnings.reduce(
      (sum, item) => sum + (item.distanceKm || 0),
      0
    );

    return res.status(200).json({
      success: true,
      dashboard: {
        currency: "INR",
        totalEarned: Number(totalEarned.toFixed(2)),
        pendingAmount: Number(pendingAmount.toFixed(2)),
        paidAmount: Number(paidAmount.toFixed(2)),
        weeklyEarnings: Number(weeklyEarnings.toFixed(2)),
        totalDeliveries: earnings.length,
        totalDistanceKm: Number(totalDistanceKm.toFixed(2)),
        recentEarnings: earnings.slice(0, 5),
      },
    });
  } catch (error) {
    console.error("Courier Earnings Dashboard Error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to load courier earnings dashboard",
    });
  }
};

// GET /api/couriers/earnings/history?page=1&limit=20
export const getCourierEarningsHistory = async (req, res) => {
  try {
    const courierId = req.courier._id;

    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.min(
      Math.max(Number(req.query.limit) || 20, 1),
      100
    );

    const skip = (page - 1) * limit;

    const filter = { courier: courierId };

    const [earnings, total] = await Promise.all([
      Earning.find(filter)
        .populate("order", "orderNumber status deliveredAt")
        .sort({ earnedAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),

      Earning.countDocuments(filter),
    ]);

    return res.status(200).json({
      success: true,
      earnings,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("Courier Earnings History Error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to load courier earnings history",
    });
  }
};
