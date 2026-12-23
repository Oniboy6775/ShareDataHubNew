const Transaction = require("../Models/transactionModel");
const User = require("../Models/userModel");
const Refund = require("../Models/adminRefundModel");
const notify = require("./notify");

// All refund paths use the same ledger and receipt. The audit document's _id is the
// local transaction ID, so a duplicate insert aborts the entire wallet credit.
async function credit(query, audit, failure) {
  const tx = await Transaction.db.transaction(async session => {
    const receipt = await Transaction.findOne(query).session(session);
    if (!receipt || !receipt.trans_By || !Number.isFinite(receipt.trans_amount) ||
        receipt.trans_amount <= 0) return null;
    const amount = receipt.trans_amount;
    const processing = receipt.trans_Status === "processing";
    if (processing && (!Number.isFinite(receipt.balance_Before) ||
        !Number.isFinite(receipt.balance_After) ||
        Math.round((receipt.balance_Before - receipt.balance_After) * 100) !== Math.round(amount * 100))) {
      return null;
    }
    const wallet = await User.findByIdAndUpdate(receipt.trans_By, { $inc: { balance: amount } },
      { session, new: true, projection: { balance: 1 } });
    if (!wallet) throw Error("Missing wallet");
    await Refund.create([{
      ...audit, _id: receipt.trans_Id, wallet: receipt.trans_By,
      previousStatus: receipt.trans_Status, nonDeliveryConfirmed: processing && !failure,
      amount, balanceAfter: wallet.balance,
    }], { session });
    if (failure) {
      receipt.set(failure);
    }
    receipt.trans_Status = failure ? "failed" : "refunded";
    receipt.refundConfirmed = true;
    receipt.trans_profit = receipt.trans_volume_ratio = 0;
    receipt.balance_After = wallet.balance;
    return receipt.save({ session });
  });
  if (tx && !failure) await notify({ title: "Refund Issued", body: "Refunded transaction " + tx.trans_Id,
    type: "refund", userId: tx.trans_By });
  return tx;
}

function refundByAdmin(id, status, admin) {
  const query = { trans_Id: id, trans_Status: status, refundConfirmed: { $ne: true } };
  if (status === "processing") {
    query.createdAt = { $lte: new Date(Date.now() - 5 * 60000) };
    query.trans_Type = { $in: ["data", "airtime"] };
    query.guestOrderId = null;
  }
  return credit(query, { source: "admin", admin });
}

// Only called with a record returned by the authenticated history API.
// Recheck the identity and debit inside the transaction after the network wait.
function refundVerified(tx, row) {
  if (!["failed", "refunded"].includes(row?.trans_Status) ||
      !tx.providerRefundEligible || tx.trans_Type !== "data" || !tx.trans_By ||
      !tx.apiResponseId || !tx.providerAccount || !(tx.providerCost > 0) ||
      row.trans_Id !== tx.apiResponseId || row.trans_Type !== tx.trans_Type ||
      row.trans_UserName !== tx.providerAccount || row.phone_number !== tx.phone_number ||
      row.trans_amount !== tx.providerCost) return null;
  return credit({
    _id: tx._id, trans_Id: tx.trans_Id, trans_By: tx.trans_By, trans_amount: tx.trans_amount,
    trans_Type: { $in: ["data"] }, trans_Status: "processing", refundConfirmed: { $ne: true },
    guestOrderId: null, providerRefundEligible: true, apiResponseId: tx.apiResponseId,
    providerAccount: tx.providerAccount, providerCost: tx.providerCost, phone_number: tx.phone_number,
  }, { source: "provider", providerRef: tx.apiResponseId, providerStatus: row.trans_Status });
}

// A failed purchase keeps its failed status. Its wallet credit and the
// balance shown on its receipt must commit together.
function refundFailedPurchase(id, userId, amount, failure) {
  return credit({
    trans_Id: id, trans_By: userId, trans_amount: amount,
    trans_Type: { $in: ["data", "airtime"] }, trans_Status: "processing",
    refundConfirmed: { $ne: true },
  }, { source: "purchase" }, failure);
}

module.exports = { refundByAdmin, refundVerified, refundFailedPurchase };
