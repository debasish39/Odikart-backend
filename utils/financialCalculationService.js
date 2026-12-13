
import User from "../models/User.js";

const roundMoney = (value) =>
  Math.round((Number(value) + Number.EPSILON) * 100) / 100;

export const calculateOrderFinancials = async ({
  items,
  couponDiscount = 0,
}) => {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("Order items are required");
  }

  // Group product amounts by seller.
  const sellerMap = new Map();

  for (const item of items) {
    if (!item.sellerId) {
      throw new Error("Seller ID is missing from an order item");
    }

    const sellerId = item.sellerId.toString();
    const price = Number(item.price);
    const quantity = Number(item.quantity);

    if (
      !Number.isFinite(price) ||
      price < 0 ||
      !Number.isInteger(quantity) ||
      quantity <= 0
    ) {
      throw new Error("Invalid product price or quantity");
    }

    const itemAmount = roundMoney(price * quantity);

    sellerMap.set(
      sellerId,
      roundMoney((sellerMap.get(sellerId) || 0) + itemAmount)
    );
  }

  const totalSubtotal = roundMoney(
    [...sellerMap.values()].reduce((sum, amount) => sum + amount, 0)
  );

  if (totalSubtotal <= 0) {
    throw new Error("Order subtotal must be greater than zero");
  }

  // Validate coupon discount.
  const requestedDiscount = Number(couponDiscount);

  if (!Number.isFinite(requestedDiscount) || requestedDiscount < 0) {
    throw new Error("Invalid coupon discount");
  }

  const finalCouponDiscount = roundMoney(
    Math.min(requestedDiscount, totalSubtotal)
  );

  // Fetch sellers from database.
  const sellerIds = [...sellerMap.keys()];

  const sellers = await User.find({
    _id: { $in: sellerIds },
    role: "seller",
  })
    .select("_id role sellerInfo.subscription.commissionRate")
    .lean();

  const sellerLookup = new Map(
    sellers.map((seller) => [seller._id.toString(), seller])
  );

  if (sellerLookup.size !== sellerIds.length) {
    throw new Error("One or more valid seller accounts could not be found");
  }

  // Allocate coupon discount proportionally.
  const sellerEntries = [...sellerMap.entries()];
  let allocatedDiscountTotal = 0;

  const sellerBreakdown = [];

  for (let index = 0; index < sellerEntries.length; index++) {
    const [sellerId, grossAmount] = sellerEntries[index];
    const isLastSeller = index === sellerEntries.length - 1;

    let allocatedDiscount;

    if (isLastSeller) {
      allocatedDiscount = roundMoney(
        finalCouponDiscount - allocatedDiscountTotal
      );
    } else {
      allocatedDiscount = roundMoney(
        (grossAmount / totalSubtotal) * finalCouponDiscount
      );

      allocatedDiscountTotal = roundMoney(
        allocatedDiscountTotal + allocatedDiscount
      );
    }

    const commissionableAmount = roundMoney(
      grossAmount - allocatedDiscount
    );

    const seller = sellerLookup.get(sellerId);

    const commissionRate = Number(
      seller.sellerInfo?.subscription?.commissionRate ?? 10
    );

    if (
      !Number.isFinite(commissionRate) ||
      commissionRate < 0 ||
      commissionRate > 100
    ) {
      throw new Error(`Invalid commission rate for seller ${sellerId}`);
    }

    const commissionAmount = roundMoney(
      (commissionableAmount * commissionRate) / 100
    );

    const sellerEarnings = roundMoney(
      commissionableAmount - commissionAmount
    );

    sellerBreakdown.push({
      sellerId,
      grossProductAmount: grossAmount,
      couponDiscount: allocatedDiscount,
      commissionableAmount,
      commissionRate,
      commissionAmount,
      sellerEarnings,
    });
  }

  // Marketplace totals.
  const totalCommission = roundMoney(
    sellerBreakdown.reduce(
      (sum, seller) => sum + seller.commissionAmount,
      0
    )
  );

  const totalSellerEarnings = roundMoney(
    sellerBreakdown.reduce(
      (sum, seller) => sum + seller.sellerEarnings,
      0
    )
  );

  return {
    subtotal: totalSubtotal,
    couponDiscount: finalCouponDiscount,
    commissionAmount: totalCommission,
    sellerAmount: totalSellerEarnings,
    platformProfit: totalCommission,
    sellerBreakdown,
  };
};
