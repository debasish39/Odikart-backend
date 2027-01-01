import mongoose from "mongoose";
import dotenv from "dotenv";

dotenv.config();

const run = async () => {
  try {
    await mongoose.connect(process.env.MONGO_URI);

    console.log("MongoDB connected");

    const db = mongoose.connection.db;

    const order = await db.collection("orders").findOne(
      {
        _id: new mongoose.Types.ObjectId(
          "6b37106444d75f0870adbe90"
        ),
      },
      {
        projection: {
          orderNumber: 1,
          "shipping.pickupLocation": 1,
          "deliveryAddress.location": 1,
          "deliveryAddress.address": 1,
        },
      }
    );
const warehouse = await db.collection("warehouses").findOne({
  name: "gsffsdf"
});
const result = await db.collection("warehouses").updateOne(
  { _id: new mongoose.Types.ObjectId("6b30eacd7513cbd8fd33aac5") },
  {
    $set: {
      latitude: 19.6229637,
      longitude: 84.9453357,
      updatedAt: new Date()
    }
  }
);

console.log("Warehouse update:", result);
console.log(
  "WAREHOUSE DETAILS:",
  JSON.stringify(warehouse, null, 2)
);
    console.log(
      "ORDER DETAILS:",
      JSON.stringify(order, null, 2)
    );
  } catch (error) {
    console.error("Error:", error.message);
  } finally {
    await mongoose.disconnect();
  }
};

run();
