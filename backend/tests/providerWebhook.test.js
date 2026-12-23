const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");

function fixture() {
  const tx = { _id: "local", trans_Status: "processing", trans_Type: "data",
    apiResponseId: "provider-1", phone_number: "08000000000", providerAccount: "account", providerCost: 270 };
  const row = { trans_Id: tx.apiResponseId, trans_Status: "success", trans_Type: "data",
    phone_number: tx.phone_number, trans_UserName: "account", trans_amount: 270 };
  const state = { tx, row, rows: [tx], writes: 0, reads: 0, events: [], timers: [] };
  const mocks = {
    "../Utils/purchaseRefund": { refundVerified: async (_, verified) => {
      state.refunds = (state.refunds || 0) + 1;
      state.evidence = verified;
      if (state.writeError) throw Error("unknown commit");
      return true;
    } },
    "../Models/transactionModel": {
      find(q) {
        assert.equal(q.apiResponseId, "provider-1");
        state.events.push("read");
        return { select() { return this; }, limit(n) { assert.equal(n, 2); return this; },
          lean: async () => state.rows.map(r => ({ ...r })) };
      },
      async updateOne(q, update) {
        assert.equal(q._id, tx._id);
        assert.equal(q.trans_Status, "processing");
        assert.equal(q.refundConfirmed.$ne, true);
        assert.equal(q.apiResponseId, tx.apiResponseId);
        assert.deepEqual(JSON.parse(JSON.stringify(update)), { $set: { trans_Status: "success" } });
        if (tx.trans_Status !== q.trans_Status || tx.refundConfirmed) return { modifiedCount: 0 };
        state.writes++;
        tx.trans_Status = update.$set.trans_Status;
        return { modifiedCount: 1 };
      },
    },
    "../Models/settingsModel": { findOne: () => ({ lean: async () => ({
      mainPlatformUrl: "https://mock.invalid/api/v1", mainPlatformApiKey: "mock",
    }) }) },
    axios: { get: async (url, options) => {
      state.reads++;
      assert.equal(url, "https://mock.invalid/api/v1/transaction/");
      assert.equal(options.params.transactionId, tx.apiResponseId);
      assert.equal(options.headers.Authorization, "Bearer mock");
      if (state.fail) throw Error("mock outage");
      if (state.race) tx.trans_Status = "refunded";
      return { data: { transactions: [row] } };
    } },
  };
  function load(name) {
    const mod = {};
    vm.runInNewContext(fs.readFileSync(require.resolve("../Controllers/" + name), "utf8"), {
      module: mod, require: id => mocks[id],
      setTimeout(fn) { state.timers.push(fn); return { unref() {} }; },
    });
    return mod.exports;
  }
  mocks["./providerStatus"] = load("providerStatus");
  const { receive, reconcile } = load("providerWebhook");
  state.run = () => reconcile(tx.apiResponseId);
  state.send = (overrides = {}) => receive({ body: { ...row, trans_Status: "success", ...overrides } },
    { sendStatus(code) { state.events.push(code); } });
  return state;
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test("acknowledges before lookup, coalesces duplicates and updates only once", async () => {
  const f = fixture();
  f.send();
  f.send();
  await tick();
  f.send();
  await tick();
  assert.equal(f.events[0], 200);
  assert.equal(f.reads, 1);
  assert.equal(f.writes, 1);
  assert.equal(f.tx.trans_Status, "success");
});
for (const status of ["failed", "refunded", "processing"]) {
  test("untrusted success cannot override provider " + status, async () => {
    const f = fixture();
    f.row.trans_Status = status;
    f.send();
    await tick();
    assert.equal(f.reads, 1);
    assert.equal(f.writes, 0);
  });
}
test("refund during provider verification wins", async () => {
  const f = fixture();
  f.race = true;
  assert.equal(await f.run(), "ignored");
  assert.equal(f.tx.trans_Status, "refunded");
});
test("duplicate local references, completed and refunded orders never call provider", async () => {
  const f = fixture();
  f.rows.push({ ...f.tx });
  assert.equal(await f.run(), "ambiguous");
  f.rows.pop();
  for (const status of ["failed", "refunded", "success"]) {
    f.tx.trans_Status = status;
    assert.equal(await f.run(), "ignored");
  }
  assert.equal(f.reads, 0);
});
test("mismatched provider records cannot update local status", async () => {
  for (const key of ["trans_Id", "phone_number", "trans_Type", "trans_UserName", "trans_amount"]) {
    const f = fixture();
    f.row[key] = "mismatch";
    assert.equal(await f.run(), "unconfirmed");
    assert.equal(f.writes, 0);
  }
});
test("early callback retries lookup after reference capture", async () => {
  const f = fixture();
  f.rows = [];
  f.send();
  await tick();
  f.rows = [f.tx];
  f.timers.shift()();
  await tick();
  assert.equal(f.writes, 1);
});
test("provider outage stops after bounded read attempts", async () => {
  const f = fixture();
  f.fail = true;
  f.send();
  await tick();
  for (let i = 0; i < 2; i++) { f.timers.shift()(); await tick(); }
  assert.equal(f.timers.length, 0);
  assert.equal(f.reads, 3);
  assert.equal(f.writes, 0);
});
test("invalid IDs and non-final notifications are ignored", () => {
  const f = fixture();
  f.send({ trans_Id: { $ne: "" } });
  f.send({ trans_Status: "processing" });
  f.send({ trans_Type: "wallet" });
  assert.deepEqual(f.events, [200, 200, 200]);
});

test("uses only the authenticated history response as refund evidence", async () => {
  const f = fixture();
  f.tx.providerRefundEligible = true;
  f.row.trans_Status = "failed";
  f.send({ trans_Status: "refunded", trans_amount: 999999 });
  await tick();
  assert.equal(f.refunds, 1);
  assert.equal(f.evidence.trans_Status, "failed");
  assert.equal(f.evidence.trans_amount, 270);
});
test("forged failure cannot refund a verified successful purchase", async () => {
  const f = fixture();
  f.tx.providerRefundEligible = true;
  f.send({ trans_Status: "failed" });
  await tick();
  assert.equal(f.refunds, undefined);
  assert.equal(f.tx.trans_Status, "success");
});
test("callback arriving before eligibility waits and verifies again", async () => {
  const f = fixture();
  f.row.trans_Status = "refunded";
  f.send();
  await tick();
  assert.equal(f.refunds, undefined);
  f.tx.providerRefundEligible = true;
  f.timers.shift()();
  await tick();
  assert.equal(f.refunds, 1);
  assert.equal(f.reads, 2);
});
test("uncertain financial writes are not requeued", async () => {
  const f = fixture();
  f.row.trans_Status = "failed";
  f.tx.providerRefundEligible = true;
  f.writeError = true;
  f.send();
  await tick();
  assert.equal(f.refunds, 1);
  assert.equal(f.timers.length, 0);
});
