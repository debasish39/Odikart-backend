
import mongoose from "mongoose";

const warehouseInventorySchema = new mongoose.Schema(
  {
    warehouseId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Warehouse",
      required: true,
    },

    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
    },

    variantSku: {
      type: String,
      required: true,
      trim: true,
    },

    stock: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },

    reservedStock: {
      type: Number,
      default: 0,
      min: 0,
    },

    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { timestamps: true }
);

warehouseInventorySchema.index(
  { warehouseId: 1, productId: 1, variantSku: 1 },
  { unique: true }
);

const WarehouseInventory =
  mongoose.models.WarehouseInventory ||
  mongoose.model("WarehouseInventory", warehouseInventorySchema);

export default WarehouseInventory;
