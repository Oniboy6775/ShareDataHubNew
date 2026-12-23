const mongoose = require("mongoose");

// The original transaction ID is the unique key, even after the receipt expires.
const schema = new mongoose.Schema({
  _id: { type: String, required: true },
  source: { type: String, enum: ["admin", "provider", "purchase"], default: "admin" },
  admin: { type: mongoose.Schema.Types.ObjectId, required() { return this.source === "admin"; } },
  providerRef: { type: String, unique: true, sparse: true },
  providerStatus: { type: String, enum: ["failed", "refunded"] },
  wallet: { type: mongoose.Schema.Types.ObjectId, required: true },
  amount: { type: Number, required: true },
  previousStatus: { type: String, required: true },
  nonDeliveryConfirmed: Boolean,
  balanceAfter: Number,
  createdAt: { type: Date, default: Date.now },
});

module.exports = mongoose.model("AdminRefund", schema);
