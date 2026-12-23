const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { receiptSummary } = require("../../frontend/src/services/receipt.js");

for (const type of ["data", "airtime"]) {
  for (const scenario of ["declined", "error", "unconfirmed", "notification", "concurrent", "success"]) {
    test(type + " " + scenario, async () => {
      let balance = 98940.31, credits = 0, tx;
      const mocks = {
        "../Models/userModel": {
          findById: async () => ({ balance }),
          updateOne: async (_, update) => { balance += update.$inc.balance; },
          findOneAndUpdate: async (_, update, options) => {
            credits++;
            if (scenario === "unconfirmed") throw Error("unknown");
            if (scenario === "concurrent") balance += 50;
            balance += update.$inc.balance;
            return options.new ? { balance } : null;
          },
        },
        "../Models/planModel": { findOne: async () => ({ sellingPrice: 415 }) },
        "../Models/settingsModel": { getSingleton: async () => ({ mainPlatformUrl: "mock", mainPlatformApiKey: "mock" }) },
        "../Models/transactionModel": {
          updateOne: async (_, update) => Object.assign(tx, update.$set),
          findOne: async () => tx,
        },
        "../Utils/generateReceipt": async (r) => {
          tx = { trans_Type: r.type, balance_Before: r.balance, balance_After: r.balance - r.amountToCharge };
        },
        "../Utils/notify": async () => { if (scenario === "notification") throw Error("mock"); },
        uuid: { v4: () => "test" },
        axios: { post: async () => {
          if (scenario === "error") throw Error("mock");
          return { data: { receipt: { trans_Status: scenario === "success" ? "success" : "failed" } } };
        }},
      };
      const mod = { exports: {} };
      vm.runInNewContext(fs.readFileSync(require.resolve("../Controllers/purchaseController"), "utf8"),
        { module: mod, require: id => mocks[id] });
      const handler = type === "data" ? mod.exports.buyData : mod.exports.buyAirtime;
      await handler({ user: { userId: "test" }, body: { plan: 1, network: "mock", mobile_number: "mock", amount: 415 } },
        { status() { return this; }, json() {} });
      const success = scenario === "success";
      assert.equal(credits, success ? 0 : 1);
      assert.equal(tx.trans_Status, success ? "success" : "failed");
      const expected = scenario === "unconfirmed" ? null : success ? 98525.31 : scenario === "concurrent" ? 98990.31 : 98940.31;
      assert.equal(tx.balance_After, expected);
      assert.equal(receiptSummary(tx).balance, expected);
      assert.equal(!!receiptSummary(tx).refunded, !success && expected !== null);
    });
  }
}

test("old failed receipt does not claim a credit or display the temporary debit", () => {
  const tx = { trans_Type: "data", trans_Status: "failed", balance_Before: 98940.31, balance_After: 98525.31 };
  assert.equal(receiptSummary(tx).balance, null);
  assert.equal(receiptSummary(tx).refunded, undefined);
  assert.equal(receiptSummary({ ...tx, trans_Status: "processing" }).balance, 98525.31);
});
