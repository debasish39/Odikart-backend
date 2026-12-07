import jwt from "jsonwebtoken";
import dotenv from "dotenv";

dotenv.config();

const ALLOWED_APPS = ["customer", "seller", "courier", "admin"];

const generateToken = (user, app) => {
  if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET is not configured.");
  }

  // Use the explicitly requested app, or infer it safely.
  const application =
    app || user.activeMode || (user.role === "admin" ? "admin" : "customer");

  if (!ALLOWED_APPS.includes(application)) {
    throw new Error("Invalid application mode.");
  }

  return jwt.sign(
    {
      id: user._id,
      role: user.role,
      email: user.email,
      app: application,
      activeMode: user.activeMode || "customer",
      sellerStatus: user.sellerStatus || "none",
    },
    process.env.JWT_SECRET,
    {
      expiresIn: "7d",
    },
  );
};

export default generateToken;
