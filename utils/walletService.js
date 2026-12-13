import mongoose from "mongoose";
import User from "../models/User.js";
import Wallet from "../models/Wallet.js";
import WalletTransaction from "../models/WalletTransaction.js";
import Order from "../models/Order.js";

const roundMoney = (value) =>
  Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const readMoney = (value, fieldName, sellerId) => {
  const amount = Number(value);

  if (!Number.isFinite(amount) || amount < 0) {
    throw new Error(
      `Invalid ${fieldName} in order financial snapshot for seller: ${sellerId}`
    );
  }

  return roundMoney(amount);
};

export const creditSellerWallet = async (orderId) => {
  const session = await mongoose.startSession();

  try {
    let result = {
      success: true,
      creditedSellers: [],
      skippedSellers: [],
    };

    await session.withTransaction(async () => {
      // Reset because MongoDB may retry the transaction callback.
      result = {
        success: true,
        creditedSellers: [],
        skippedSellers: [],
      };

      // 1. Find and validate the order.
      const order = await Order.findById(orderId).session(session);

      if (!order) {
        throw new Error("Order not found");
      }

      if (order.status !== "Delivered") {
        throw new Error("Wallet can only be credited after delivery");
      }

      // Use the immutable checkout snapshot. Never recalculate commission
      // from the seller's current subscription rate during delivery.
      const sellerBreakdown = order.marketplace?.sellerBreakdown;

      if (!Array.isArray(sellerBreakdown) || sellerBreakdown.length === 0) {
        throw new Error(
          "Order is missing marketplace seller financial snapshots. Wallet credit stopped to prevent incorrect earnings."
        );
      }

      // 2. Validate and process each seller snapshot.
      const seenSellerIds = new Set();

      for (const breakdown of sellerBreakdown) {
        if (!breakdown?.sellerId) {
          throw new Error("Seller ID missing in order marketplace breakdown");
        }

        const sellerId = breakdown.sellerId.toString();

        if (seenSellerIds.has(sellerId)) {
          throw new Error(
            `Duplicate seller financial snapshot found for seller: ${sellerId}`
          );
        }
        seenSellerIds.add(sellerId);

        const grossAmount = readMoney(
          breakdown.commissionableAmount,
          "commissionableAmount",
          sellerId
        );
        const grossProductAmount = readMoney(
          breakdown.grossProductAmount,
          "grossProductAmount",
          sellerId
        );
        const couponDiscount = readMoney(
          breakdown.couponDiscount ?? 0,
          "couponDiscount",
          sellerId
        );
        const commissionRate = Number(breakdown.commissionRate);
        const commission = readMoney(
          breakdown.commissionAmount,
          "commissionAmount",
          sellerId
        );
        const sellerAmount = readMoney(
          breakdown.sellerEarnings,
          "sellerEarnings",
          sellerId
        );

        if (
          !Number.isFinite(commissionRate) ||
          commissionRate < 0 ||
          commissionRate > 100
        ) {
          throw new Error(
            `Invalid commission rate in order snapshot for seller: ${sellerId}`
          );
        }

        if (Math.abs(grossProductAmount - couponDiscount - grossAmount) > 0.01) {
          throw new Error(
            `Financial snapshot mismatch for seller: ${sellerId}`
          );
        }

        if (Math.abs(grossAmount - commission - sellerAmount) > 0.01) {
          throw new Error(
            `Seller earning does not reconcile with commission for seller: ${sellerId}`
          );
        }

        if (grossAmount <= 0 || sellerAmount <= 0) {
          result.skippedSellers.push({
            sellerId,
            reason: "Zero earning amount",
          });
          continue;
        }

        // 3. Check whether this seller/order was already credited.
        const existingTransaction = await WalletTransaction.findOne({
          sellerId,
          orderId: order._id,
          type: "SALE",
        }).session(session);

        if (existingTransaction) {
          result.skippedSellers.push({
            sellerId,
            reason: "Already credited",
          });
          continue;
        }

        // 4. Verify seller account.
        const seller = await User.findById(sellerId)
          .select("_id role")
          .session(session);

        if (!seller || seller.role !== "seller") {
          throw new Error(`Valid seller account not found: ${sellerId}`);
        }

        // 5. Find or create the seller wallet.
        const wallet = await Wallet.findOneAndUpdate(
          { sellerId: seller._id },
          {
            $setOnInsert: {
              sellerId: seller._id,
              currency: "INR",
              isActive: true,
            },
          },
          {
            new: true,
            upsert: true,
            setDefaultsOnInsert: true,
            runValidators: true,
            session,
          }
        );

        if (!wallet || !wallet.isActive) {
          throw new Error(`Seller wallet is inactive: ${sellerId}`);
        }

        // 6. Capture balance before credit.
        const balanceBefore = roundMoney(
          Number(wallet.availableBalance || 0)
        );

        // 7. Update wallet atomically.
        const updatedWallet = await Wallet.findOneAndUpdate(
          {
            _id: wallet._id,
            isActive: true,
          },
          {
            $inc: {
              availableBalance: sellerAmount,
              lifetimeEarnings: sellerAmount,
              totalCommission: commission,
            },
          },
          {
            new: true,
            runValidators: true,
            session,
          }
        );

        if (!updatedWallet) {
          throw new Error(`Failed to update seller wallet: ${sellerId}`);
        }

        const balanceAfter = roundMoney(
          Number(updatedWallet.availableBalance)
        );

        // 8. Create the matching ledger transaction.
        // grossAmount is the commissionable amount after coupon allocation,
        // so grossAmount - commission equals the credited seller amount.
        const [transaction] = await WalletTransaction.create(
          [
            {
              sellerId: seller._id,
              walletId: wallet._id,
              orderId: order._id,

              type: "SALE",
              direction: "CREDIT",

              grossAmount,
              commission,
              amount: sellerAmount,

              balanceBefore,
              balanceAfter,

              status: "COMPLETED",
              createdBy: "SYSTEM",

              description: `Sale earning for order ${
                order.orderNumber || order._id
              } (gross ₹${grossProductAmount}, coupon ₹${couponDiscount})`,

              processedAt: new Date(),
            },
          ],
          { session }
        );

        result.creditedSellers.push({
          sellerId,
          grossAmount,
          grossProductAmount,
          couponDiscount,
          commissionRate,
          commission,
          sellerAmount,
          balanceAfter,
          transactionId: transaction._id,
        });
      }
    });

    console.log("=================================");
    console.log("SELLER WALLET CREDIT COMPLETED");
    console.log("ORDER:", orderId);
    console.log("CREDITED:", result.creditedSellers.length);
    console.log("SKIPPED:", result.skippedSellers.length);
    console.log("=================================");

    return result;
  } catch (error) {
    console.error("SELLER WALLET CREDIT ERROR:", error);
    throw error;
  } finally {
    await session.endSession();
  }
};