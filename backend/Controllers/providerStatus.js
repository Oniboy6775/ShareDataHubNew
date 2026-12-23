const axios = require("axios");
const Settings = require("../Models/settingsModel");
const Transaction = require("../Models/transactionModel");

const statuses = new Set(["processing", "success", "failed", "refunded"]);

async function lookup(tx) {
  const ref = tx.apiResponseId;
  // Do not call getSingleton here: it can create a settings document.
  const cfg = await Settings.findOne({}, "mainPlatformUrl mainPlatformApiKey").lean();
  const base = cfg?.mainPlatformUrl?.replace(/\/+$/, "");
  if (!base || !cfg.mainPlatformApiKey || !/^https:\/\//i.test(base)) {
    throw Error("Provider lookup unavailable");
  }
  const { data } = await axios.get(base + "/transaction/", {
    params: { transactionId: ref },
    headers: { Authorization: "Bearer " + cfg.mainPlatformApiKey },
    timeout: 10000, maxRedirects: 0,
  });
  const rows = data?.transactions;
  const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  if (!row || (data.totalTransactions != null && data.totalTransactions !== 1) ||
      row.trans_Id !== ref || row.trans_Type !== tx.trans_Type ||
      !tx.phone_number || row.phone_number !== tx.phone_number ||
      (tx.providerAccount && row.trans_UserName !== tx.providerAccount) ||
      (tx.providerCost != null && row.trans_amount !== tx.providerCost) ||
      !statuses.has(row.trans_Status)) {
    return null;
  }
  return row;
}

// Mounted after auth and isAdmin. The caller can only supply a local receipt ID.
module.exports = async function providerStatus(req, res) {
  res.set("Cache-Control", "no-store");
  const id = req.params.transactionId;
  if (typeof id !== "string" || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(id)) {
    return res.status(400).json({ msg: "Invalid transaction reference." });
  }

  try {
    const tx = await Transaction.findOne({ trans_Id: id })
      .select("trans_Type phone_number +apiResponseId +providerAccount +providerCost").lean();
    if (!tx || !["data", "airtime"].includes(tx.trans_Type)) {
      return res.status(404).json({ msg: "Purchase not found." });
    }
    const ref = tx.apiResponseId;
    if (!ref?.trim()) {
      return res.status(409).json({ msg: "No provider reference saved. Review provider history manually." });
    }

    const row = await lookup(tx);
    if (!row) {
      return res.status(409).json({ msg: "No single verified match. Check provider history before taking action." });
    }
    return res.json({ reference: ref, status: row.trans_Status, checkedAt: new Date().toISOString() });
  } catch {
    return res.status(503).json({ msg: "Provider status unavailable. No changes made." });
  }
};

module.exports.lookup = lookup;
