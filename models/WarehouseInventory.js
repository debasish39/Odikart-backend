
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
      validate: {
        validator: Number.isInteger,
        message: "Stock must be a whole number.",
      },
    },

    reservedStock: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "Reserved stock must be a whole number.",
      },
    },

    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { timestamps: true }
);

// Prevent duplicate inventory records for the same warehouse/product/SKU.
warehouseInventorySchema.index(
  { warehouseId: 1, productId: 1, variantSku: 1 },
  { unique: true }
);

// Validate the relationship between physical and reserved stock.
warehouseInventorySchema.pre("validate", function () {
  if (this.reservedStock > this.stock) {
    throw new Error(
      "Reserved stock cannot exceed physical stock."
    );
  }
});

const WarehouseInventory =
  mongoose.models.WarehouseInventory ||
  mongoose.model("WarehouseInventory", warehouseInventorySchema);

export default WarehouseInventory;
