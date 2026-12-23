const mongoose = require("mongoose");
const axios = require("axios");
const User = require("../Models/userModel");
const Transaction = require("../Models/transactionModel");
const Settings = require("../Models/settingsModel");
const GuestOrder = require("../Models/GuestPendingOrder");
const GuestUser = require("../Models/GuestUser");
const notify = require("./notify");

// MongoDB's unique _id binds a provider reference to exactly one local receipt.
const schema = new mongoose.Schema({
  _id: String, localId: { type: String, unique: true },
  account: String, cost: Number, url: String,
  nextCheck: Date, lastHint: Date, settled: Boolean,
});
schema.index({ settled: 1, nextCheck: 1 });
const Job = mongoose.model("DataSettlement", schema);
const period = 300000;
const validId = id => typeof id === "string" && /^[a-zA-Z0-9_.:-]{1,128}$/.test(id);
const final = new Set(["success", "failed", "refunded"]);
const pending = { trans_Type: "data", trans_Status: "processing" };

function matches(row, tx) {
  return validId(row?.trans_Id) && row.trans_Type === "data" &&
    typeof row.trans_UserName === "string" && !!row.trans_UserName.trim() &&
    row.phone_number === tx.phone_number && Number.isFinite(row.trans_amount) &&
    row.trans_amount > 0;
}

async function link(tx, row, url) {
  if (!matches(row, tx)) throw Error("Unmatched provider receipt");
  await mongoose.connection.transaction(async session => {
    await new Job({
      _id: row.trans_Id, localId: tx.trans_Id, account: row.trans_UserName,
      cost: row.trans_amount, url, settled: false, nextCheck: new Date(Date.now() + period),
    }).save({ session });
    const result = await Transaction.updateOne(
      { ...pending, trans_Id: tx.trans_Id, apiResponseId: "" },
      { $set: { apiResponseId: row.trans_Id } }, { session },
    );
    if (!result.modifiedCount) throw Error("Receipt already linked");
  });
}

async function settle(ref, status) {
  if (!final.has(status)) return;
  const success = status === "success";
  const result = await mongoose.connection.transaction(async session => {
    const job = await Job.findOneAndUpdate({ _id: ref, settled: false },
      { $set: { settled: true } }, { session });
    if (!job) return;
    const tx = await Transaction.findOne({
      ...pending, trans_Id: job.localId, apiResponseId: ref,
    }).select("+guestOrderId +sponsorName +sponsorAmount").session(session);
    if (!tx || !(tx.trans_amount > 0) || tx.refundConfirmed) throw Error("Invalid receipt");
    tx.trans_Status = status;
    tx.apiResponse = success ? "Data delivered" : "Data purchase refunded";
    if (!success) {
      const wallet = await User.findByIdAndUpdate(tx.trans_By,
        { $inc: { balance: tx.trans_amount } }, { session, new: true });
      if (!wallet) throw Error("Missing wallet");
      tx.balance_After = wallet.balance;
      tx.refundConfirmed = true;
      tx.trans_profit = tx.trans_volume_ratio = 0;
    } else if (tx.sponsorName && tx.sponsorAmount > 0) {
      await User.updateOne({ userName: tx.sponsorName },
        { $inc: { earningBalance: tx.sponsorAmount } }, { session });
      await User.updateOne({ userName: tx.sponsorName, "referrals.userName": tx.trans_UserName },
        { $inc: { "referrals.$.amountEarn": tx.sponsorAmount } }, { session });
    }
    const guest = tx.guestOrderId && await GuestOrder.findOneAndUpdate(
      { _id: tx.guestOrderId, status: "processing", localId: tx.trans_Id },
      { $set: { status: success ? "completed" : "failed", processedAt: new Date(),
        expiresAt: new Date(Date.now() + 86400000) } }, { session });
    if (tx.guestOrderId && !guest) throw Error("Missing guest order");
    if (guest && !success) {
      const model = guest.linkedWallet ? User : GuestUser;
      const credit = await model.updateOne({ _id: guest.walletId },
        { $inc: { balance: guest.totalAmount } }, { session });
      if (!credit.modifiedCount) throw Error("Missing guest wallet");
    }
    await tx.save({ session });
    return { id: tx.trans_Id, userId: tx.trans_By, phone: guest?.phoneNumber };
  });
  if (!result) return;
  const title = success ? "Data delivered" : "Data purchase refunded to your wallet";
  await notify({ title, body: result.id, type: success ? "transaction" : "refund", userId: result.userId });
  if (result.phone) {
    require("./whatsappHelper").sendWhatsAppMessage(result.phone, title)
      .catch(() => console.error("[data] Notification failed"));
  }
}

// Never trust webhook amounts, status, account or customer identifiers.
async function verify(ref, due = false) {
  const job = await Job.findOneAndUpdate({
    _id: ref, settled: false,
    ...(due ? { nextCheck: { $lte: new Date() } } : {}),
  }, { $set: { nextCheck: new Date(Date.now() + period) } });
  if (!job) return;
  const tx = await Transaction.findOne({ ...pending, trans_Id: job.localId, apiResponseId: ref });
  if (!tx) return;
  const cfg = await Settings.getSingleton();
  if (!cfg.mainPlatformApiKey || cfg.mainPlatformUrl?.replace(/\/+$/, "") !== job.url) return;
  const { data } = await axios.get(job.url + "/transaction/", {
    headers: { Authorization: "Bearer " + cfg.mainPlatformApiKey },
    params: { transactionId: ref }, timeout: 10000, maxRedirects: 0,
  });
  const rows = data?.transactions;
  if (!Array.isArray(rows) || rows.length !== 1) return;
  const row = rows[0];
  if (!matches(row, tx) || row.trans_Id !== ref || row.trans_UserName !== job.account ||
      row.trans_amount !== job.cost || !final.has(row.trans_Status)) return;
  await settle(ref, row.trans_Status);
  return row.trans_Status;
}

async function webhook(req, res) {
  res.sendStatus(200);
  const ref = req.body?.trans_Id;
  if (!validId(ref) || req.body.trans_Type !== "data") return;
  try {
    // Coalesce duplicate hints. An early or lost callback is covered by the sweep.
    const claimed = await Job.updateOne({ _id: ref, settled: false,
      nextCheck: { $gt: new Date() }, lastHint: { $not: { $gt: new Date(Date.now() - 60000) } } },
      { $set: { lastHint: new Date() } });
    if (claimed.modifiedCount) await verify(ref);
  } catch { console.error("[data] Webhook verification deferred"); }
}

async function recheck(req, res) {
  const id = req.body?.transactionId;
  if (!validId(id)) return res.status(400).json({ msg: "Invalid reference" });
  try {
    const tx = await Transaction.findOne({ ...pending, trans_Id: id });
    if (!tx?.apiResponseId) return res.status(409).json({ msg: "No linked pending receipt. Review manually." });
    const status = await verify(tx.apiResponseId);
    res.json({ msg: status ? "Provider status: " + status : "No verified final status yet." });
  } catch { res.status(503).json({ msg: "Verification unavailable. Check transaction history." }); }
}

function start() {
  async function sweep() {
    try {
      const jobs = await Job.find({ settled: false, nextCheck: { $lte: new Date() } })
        .sort({ nextCheck: 1 }).limit(30);
      for (const job of jobs) {
        await verify(job._id, true).catch(() => console.error("[data] Recheck deferred"));
      }
    } catch { console.error("[data] Sweep unavailable"); }
    finally { setTimeout(sweep, 15000).unref(); }
  }
  sweep();
}

module.exports = { link, settle, verify, webhook, recheck, start };
