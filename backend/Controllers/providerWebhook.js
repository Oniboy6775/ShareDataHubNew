const Transaction = require("../Models/transactionModel");
const { refundVerified } = require("../Utils/purchaseRefund");
const { lookup } = require("./providerStatus");

// Callbacks are unsigned. Treat the reference as a hint, never as settlement evidence.
async function reconcile(ref) {
  const matches = await Transaction.find({ apiResponseId: ref })
    .select("trans_Id trans_By trans_amount trans_Status trans_Type phone_number refundConfirmed +apiResponseId +providerAccount +providerCost +providerRefundEligible")
    .limit(2).lean();
  if (!matches.length) return "early";
  if (matches.length !== 1) return "ambiguous";
  const tx = matches[0];
  if (tx.trans_Status !== "processing" || tx.refundConfirmed ||
      !["data", "airtime"].includes(tx.trans_Type)) return "ignored";

  const row = await lookup(tx);
  if (!row || row.trans_Status === "processing") return "unconfirmed";
  if (row.trans_Status !== "success") {
    // The final callback can precede completion of the original purchase handler.
    if (!tx.providerRefundEligible) return "unconfirmed";
    try {
      return await refundVerified(tx, row) ? "refunded" : "review";
    } catch (error) {
      // Never retry an uncertain financial write through the webhook queue.
      if (error.code === 11000) return "ignored";
      console.error("[provider webhook] Refund requires manual review", tx.trans_Id);
      return "review";
    }
  }

  // An admin may have refunded this order while the history request was in flight.
  const result = await Transaction.updateOne({
    _id: tx._id, apiResponseId: ref, trans_Type: tx.trans_Type, phone_number: tx.phone_number,
    trans_Status: "processing", refundConfirmed: { $ne: true },
  }, { $set: { trans_Status: "success" } });
  return result.modifiedCount ? "confirmed" : "ignored";
}

// Bound concurrent reads and coalesce simultaneous notifications per reference.
// Only the local lookup and authenticated history GET can be repeated.
const active = new Set();
const queue = [];
let running = 0;
function drain() {
  while (running < 4 && queue.length) {
    const job = queue.shift();
    running++;
    reconcile(job.ref)
      .catch(() => "unavailable")
      .then(outcome => {
        if (["early", "unavailable", "unconfirmed"].includes(outcome) && job.attempt < 2) {
          const delay = job.attempt++ === 0 ? 3000 : 15000;
          setTimeout(() => { queue.push(job); drain(); }, delay).unref();
        } else {
          active.delete(job.ref);
          if (!["ignored", "early"].includes(outcome)) console.info("[provider webhook]", outcome);
        }
      })
      .finally(() => { running--; drain(); });
  }
}

function receive(req, res) {
  const ref = req.body?.trans_Id;
  if (typeof ref !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(ref) ||
      !["data", "airtime"].includes(req.body.trans_Type) ||
      !["success", "failed", "refunded"].includes(req.body.trans_Status) ||
      active.has(ref)) return res.sendStatus(200);
  if (active.size >= 128) return res.sendStatus(503);

  active.add(ref);
  queue.push({ ref, attempt: 0 });
  res.sendStatus(200);
  drain();
}

module.exports = { receive, reconcile };
