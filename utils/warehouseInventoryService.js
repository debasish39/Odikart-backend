import mongoose from "mongoose";
import Product from "../models/Product.js";
import Warehouse from "../models/Warehouse.js";
import WarehouseInventory from "../models/WarehouseInventory.js";

const normalizeItems = (items = []) => {
  const grouped = new Map();

  for (const item of items) {
    const productId = String(item.productId || "");
    const variantSku = String(item.variantSku || "").trim();
    const quantity = Number(item.quantity);

    if (
      !mongoose.isValidObjectId(productId) ||
      !variantSku ||
      !Number.isSafeInteger(quantity) ||
      quantity <= 0
    ) {
      throw new Error("Invalid product, variant SKU, or quantity for warehouse inventory.");
    }

    const key = `${productId}:${variantSku}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.quantity += quantity;
      if (!Number.isSafeInteger(existing.quantity)) {
        throw new Error("The combined item quantity is invalid.");
      }
    } else {
      grouped.set(key, { productId, variantSku, quantity });
    }
  }

  if (!grouped.size) throw new Error("The order contains no valid inventory items.");
  return [...grouped.values()];
};

/**
 * Confirms every requested SKU belongs to its supplied Product and is active.
 * Product.variants[].sku and Product.variants[].isActive are the catalogue fields.
 */
const validateProductVariants = async (items, session) => {
  const productIds = [...new Set(items.map((item) => item.productId))];
  const products = await Product.find({ _id: { $in: productIds } })
    .select("variants.sku variants.isActive")
    .session(session);

  const productById = new Map(products.map((product) => [String(product._id), product]));

  for (const item of items) {
    const product = productById.get(item.productId);
    if (!product) {
      throw new Error(`Product ${item.productId} was not found.`);
    }

    const variant = product.variants.find(
      (candidate) => String(candidate.sku || "").trim() === item.variantSku,
    );

    if (!variant) {
      throw new Error(`SKU ${item.variantSku} does not belong to product ${item.productId}.`);
    }

    if (variant.isActive === false) {
      throw new Error(`SKU ${item.variantSku} is inactive and cannot be ordered.`);
    }
  }
};

/**
 * Reserves every item from ONE active warehouse serving the delivery PIN.
 * Physical stock is not reduced here. All reservation writes and the caller's
 * order save must be performed in the same MongoDB transaction/session.
 */
export const reserveWarehouseInventory = async ({ items, postalCode, session }) => {
  if (!session) throw new Error("A MongoDB session is required to reserve warehouse inventory.");
  const pin = String(postalCode || "").trim();
  if (!/^[1-9][0-9]{5}$/.test(pin)) throw new Error("A valid delivery PIN code is required.");

  const normalizedItems = normalizeItems(items);
  await validateProductVariants(normalizedItems, session);

  const warehouses = await Warehouse.find({
    isActive: true,
    serviceablePincodes: pin,
  }).sort({ isDefault: -1, createdAt: 1 }).session(session);

  for (const warehouse of warehouses) {
    const inventoryRows = await WarehouseInventory.find({
      warehouseId: warehouse._id,
      $or: normalizedItems.map(({ productId, variantSku }) => ({ productId, variantSku })),
    }).session(session);

    const inventoryByKey = new Map(
      inventoryRows.map((row) => [`${row.productId}:${row.variantSku}`, row]),
    );

    const canFulfilAll = normalizedItems.every((item) => {
      const row = inventoryByKey.get(`${item.productId}:${item.variantSku}`);
      const stock = Number(row?.stock);
      const reservedStock = Number(row?.reservedStock ?? 0);
      return row && Number.isSafeInteger(stock) && Number.isSafeInteger(reservedStock) &&
        stock >= 0 && reservedStock >= 0 && reservedStock <= stock &&
        stock - reservedStock >= item.quantity;
    });
    if (!canFulfilAll) continue;

    // Conditional updates protect against concurrent reservations and invalid legacy rows.
    for (const item of normalizedItems) {
      const result = await WarehouseInventory.updateOne(
        {
          warehouseId: warehouse._id,
          productId: item.productId,
          variantSku: item.variantSku,
          $expr: {
            $and: [
              { $gte: ["$stock", item.quantity] },
              { $gte: [{ $ifNull: ["$reservedStock", 0] }, 0] },
              {
                $gte: [
                  { $subtract: ["$stock", { $ifNull: ["$reservedStock", 0] }] },
                  item.quantity,
                ],
              },
            ],
          },
        },
        { $inc: { reservedStock: item.quantity } },
        { session },
      );

      if (result.modifiedCount !== 1) {
        throw new Error("Warehouse stock changed during reservation. Please retry the order.");
      }
    }

    return {
      warehouse,
      items: normalizedItems,
      reservedAt: new Date(),
    };
  }

  const error = new Error(`No single active warehouse has enough stock for all items serving PIN code ${pin}.`);
  error.code = "WAREHOUSE_STOCK_UNAVAILABLE";
  throw error;
};

/** Release a reservation once. Caller must save the order state in this session. */
export const releaseWarehouseReservation = async ({ order, session }) => {
  if (!session) throw new Error("A MongoDB session is required to release warehouse inventory.");
  if (order?.stock?.reservationStatus !== "reserved") return { released: false };

  const items = normalizeItems(order.items || []);
  const warehouseId = order.warehouse?.warehouseId;
  if (!warehouseId) throw new Error("Order has no warehouse reference; reservation cannot be released safely.");

  for (const item of items) {
    const result = await WarehouseInventory.updateOne(
      {
        warehouseId,
        productId: item.productId,
        variantSku: item.variantSku,
        reservedStock: { $gte: item.quantity },
      },
      { $inc: { reservedStock: -item.quantity } },
      { session },
    );
    if (result.modifiedCount !== 1) {
      throw new Error(`Could not safely release reserved stock for SKU ${item.variantSku}.`);
    }
  }

  return { released: true, releasedAt: new Date() };
};

/** Commit a reservation at delivery: reduce physical and reserved stock once. */
export const commitWarehouseReservation = async ({ order, session }) => {
  if (!session) throw new Error("A MongoDB session is required to commit warehouse inventory.");
  if (order?.stock?.reservationStatus === "committed") return { committed: false };
  if (order?.stock?.reservationStatus !== "reserved") {
    throw new Error("Order does not have an active warehouse stock reservation.");
  }

  const items = normalizeItems(order.items || []);
  const warehouseId = order.warehouse?.warehouseId;
  if (!warehouseId) throw new Error("Order has no warehouse reference; stock cannot be committed safely.");

  for (const item of items) {
    const result = await WarehouseInventory.updateOne(
      {
        warehouseId,
        productId: item.productId,
        variantSku: item.variantSku,
        stock: { $gte: item.quantity },
        reservedStock: { $gte: item.quantity },
      },
      { $inc: { stock: -item.quantity, reservedStock: -item.quantity } },
      { session },
    );
    if (result.modifiedCount !== 1) {
      throw new Error(`Could not safely commit warehouse stock for SKU ${item.variantSku}.`);
    }
  }

  return { committed: true, committedAt: new Date() };
};
