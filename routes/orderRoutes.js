import express from "express";

import {
  saveOrder,
  getOrders,
  getUserOrders,
  getSingleOrder,
  updateOrderStatus,
  rollbackOrderStatus,
  trackOrder,
  cancelOrder,
  assignCourier,
  assignCourierCompany,
  updateTracking,
  changeCourier,
  getCourierDetails,
  getSellerAnalytics,
  getSellerOrders,
  requestReturn,
  approveReturn,
  rejectReturn,
  assignReturnCourier,
  returnPickedUp,
  receiveReturnedProduct,
  inspectReturnedProduct,
  completeRefund,
  getMyCourierDeliveries,
  updateMyCourierDeliveryStatus,
  confirmCourierCashCollection,
  acceptCourierDelivery,
  rejectCourierDelivery,
  updateOrderPickupLocation,
} from "../controllers/orderController.js";

import {
  getNearbyCouriersForOrder,
  autoAssignCourierToOrder,
} from "../controllers/courierRecommendationController.js";
import {
  authorizeCourier,
} from "../middleware/authMiddleware.js";
import {
  getOrderCourierAssignmentSettings,
  updateOrderCourierAssignmentSettings,
} from "../controllers/orderCourierAssignmentSettingsController.js";

import authMiddleware from "../middleware/authMiddleware.js";
import authorizeRoles from "../middleware/roleMiddleware.js";

const router = express.Router();

/* =====================================================
   CUSTOMER ROUTES
===================================================== */

router.post("/save-order", authMiddleware, saveOrder);
router.get("/my-orders", authMiddleware, getUserOrders);

/* =====================================================
   COURIER DELIVERY ROUTES
===================================================== */

router.get(
  "/courier/my-deliveries",
  authMiddleware,
  authorizeCourier,
  getMyCourierDeliveries
);

router.put(
  "/courier/my-deliveries/:orderId/accept",
  authMiddleware,
  authorizeCourier,
  acceptCourierDelivery
);

router.put(
  "/courier/my-deliveries/:orderId/reject",
  authMiddleware,
  authorizeCourier,
  rejectCourierDelivery
);

router.put(
  "/courier/my-deliveries/:orderId/cash-collection",
  authMiddleware,
  authorizeCourier,
  confirmCourierCashCollection
);

router.put(
  "/courier/my-deliveries/:orderId/status",
  authMiddleware,
  authorizeCourier,
  updateMyCourierDeliveryStatus
);

/* =====================================================
   CUSTOMER ORDER DETAILS / TRACKING
===================================================== */

router.get(
  "/order/:id",
  authMiddleware,
  authorizeRoles("user", "seller", "admin"),
  getSingleOrder
);

router.get(
  "/track-order/:orderNumber",
  authMiddleware,
  authorizeRoles("user", "seller", "admin"),
  trackOrder
);

router.put("/order/cancel/:id", authMiddleware, cancelOrder);

/* =====================================================
   RETURN REQUEST
===================================================== */

router.put(
  "/return/request/:orderId",
  authMiddleware,
  authorizeRoles("user", "seller"),
  requestReturn
);

/* =====================================================
   ADMIN ROUTES
===================================================== */

router.get(
  "/orders",
  authMiddleware,
  authorizeRoles("admin"),
  getOrders
);

router.put(
  "/order/status/:orderId/rollback",
  authMiddleware,
  authorizeRoles("admin"),
  rollbackOrderStatus
);

router.put(
  "/order/status/:orderId",
  authMiddleware,
  authorizeRoles("seller", "admin"),
  updateOrderStatus
);

/* =====================================================
   ADMIN: UPDATE ORDER PICKUP LOCATION
===================================================== */

router.put(
  "/order/:orderId/pickup-location",
  authMiddleware,
  authorizeRoles("admin"),
  updateOrderPickupLocation
);

/* =====================================================
   PER-ORDER COURIER ASSIGNMENT SETTINGS
===================================================== */

router.get(
  "/order/:orderId/courier-assignment-settings",
  authMiddleware,
  authorizeRoles("admin"),
  getOrderCourierAssignmentSettings
);

router.put(
  "/order/:orderId/courier-assignment-settings",
  authMiddleware,
  authorizeRoles("admin"),
  updateOrderCourierAssignmentSettings
);

/* =====================================================
   COURIER RECOMMENDATION & ASSIGNMENT
===================================================== */

router.get(
  "/order/:orderId/nearby-couriers",
  authMiddleware,
  authorizeRoles("admin"),
  getNearbyCouriersForOrder
);

router.put(
  "/order/auto-assign/:orderId",
  authMiddleware,
  authorizeRoles("admin"),
  autoAssignCourierToOrder
);

/* Existing manual courier assignment — preserved */
router.put(
  "/order/assign/:orderId",
  authMiddleware,
  authorizeRoles("admin"),
  assignCourier
);

/* Assign Logistics Company */
router.put(
  "/:orderId/assign-courier-company",
  authMiddleware,
  authorizeRoles("admin"),
  assignCourierCompany
);

/* Update Tracking */
router.put(
  "/order/tracking/:orderId",
  authMiddleware,
  authorizeRoles("admin"),
  updateTracking
);

/* Change Courier */
router.put(
  "/courier/order/change/:orderId",
  authMiddleware,
  authorizeRoles("admin"),
  changeCourier
);

/* Courier Details */
router.get(
  "/courier/order/:orderId",
  authMiddleware,
  authorizeRoles("user", "seller", "admin"),
  getCourierDetails
);

/* =====================================================
   RETURN MANAGEMENT
===================================================== */

router.put(
  "/return/approve/:orderId",
  authMiddleware,
  authorizeRoles("admin"),
  approveReturn
);

router.put(
  "/return/reject/:orderId",
  authMiddleware,
  authorizeRoles("admin"),
  rejectReturn
);

router.put(
  "/return/assign-courier/:orderId",
  authMiddleware,
  authorizeRoles("admin"),
  assignReturnCourier
);

router.put(
  "/return/picked/:orderId",
  authMiddleware,
  authorizeRoles("admin"),
  returnPickedUp
);

router.put(
  "/return/received/:orderId",
  authMiddleware,
  authorizeRoles("admin"),
  receiveReturnedProduct
);

router.put(
  "/return/inspection/:orderId",
  authMiddleware,
  authorizeRoles("admin"),
  inspectReturnedProduct
);

router.put(
  "/return/refund-complete/:orderId",
  authMiddleware,
  authorizeRoles("admin"),
  completeRefund
);

/* =====================================================
   SELLER
===================================================== */

router.get(
  "/order/seller/orders",
  authMiddleware,
  authorizeRoles("seller"),
  getSellerOrders
);

router.get(
  "/seller/orders/analytics",
  authMiddleware,
  authorizeRoles("seller"),
  getSellerAnalytics
);

export default router;
