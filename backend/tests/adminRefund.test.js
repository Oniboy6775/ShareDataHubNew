const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");

function fixture(overrides = {}, failure) {
  const state = { balance: 125, tx: {
    trans_Id: "order-1", trans_Type: "data", trans_Status: "processing",
    trans_amount: 310, trans_By: "buyer", balance_Before: 910, balance_After: 600,
    trans_profit: 10, createdAt: new Date(Date.now() - 3600000), ...overrides,
  } };
  let queue = Promise.resolve();
  const session = {};
  const mocks = {
    "../Models/transactionModel": {
      db: { transaction(fn) {
        const run = queue.then(async () => {
          const before = structuredClone(state);
          try { return await fn(session); }
          catch (e) { state.balance = before.balance; state.tx = before.tx; state.audit = before.audit; throw e; }
        });
        queue = run.catch(() => {});
        return run;
      } },
      findOne(query) {
        return { session: async s => {
          assert.equal(s, session);
          const tx = state.tx;
          if (query.trans_Id !== tx.trans_Id || query.trans_Status !== tx.trans_Status ||
              query.refundConfirmed.$ne === tx.refundConfirmed ||
              (query.createdAt && tx.createdAt > query.createdAt.$lte) ||
              (query.trans_Type && !query.trans_Type.$in.includes(tx.trans_Type)) ||
              (query.providerRefundEligible && ["providerRefundEligible", "trans_By", "trans_amount", "apiResponseId",
                "providerCost", "providerAccount", "phone_number"].some(field => query[field] !== tx[field])) ||
              (query.guestOrderId === null && tx.guestOrderId)) return null;
          return { ...tx, set(fields) { Object.assign(this, fields); }, async save(options) {
            assert.equal(options.session, session);
            if (failure === "receipt") throw Error("failed write");
            const { save, set, ...updated } = this;
            state.tx = updated;
            return updated;
          }};
        } };
      },
    },
    "../Models/userModel": {
      async findByIdAndUpdate(id, change, options) {
        assert.equal(options.session, session);
        assert.equal(options.new, true);
        assert.equal(id, "buyer");
        if (failure === "wallet") return null;
        state.balance += change.$inc.balance;
        return { balance: state.balance };
      },
    },
    "../Models/adminRefundModel": {
      async create([record], options) {
        assert.equal(options.session, session);
        if (failure === "duplicate" || state.audit) throw Object.assign(Error("duplicate"), { code: 11000 });
        state.audit = record;
      },
    },
    "./notify": async () => {},
  };
  const helper = {};
  vm.runInNewContext(fs.readFileSync(require.resolve("../Utils/purchaseRefund"), "utf8"),
    { module: helper, require: id => mocks[id] || {} });
  mocks["../Utils/purchaseRefund"] = helper.exports;
  const mod = {};
  vm.runInNewContext(fs.readFileSync(require.resolve("../Controllers/adminController"), "utf8"),
    { module: mod, require: id => mocks[id] || {} });
  async function refund(body = {}) {
    let status = 200;
    await mod.exports.refundTransaction({ user: { userId: "admin" }, body: {
      transactionId: "order-1", expectedStatus: "processing", nonDeliveryConfirmed: true, ...body,
    } }, { status(n) { status = n; return this; }, json() {} });
    return status;
  }
  const verified = (row = {}) => helper.exports.refundVerified({ ...state.tx }, {
    trans_Status: "failed", trans_Id: "remote", trans_Type: "data",
    phone_number: "08000000000", trans_UserName: "provider-account", trans_amount: 270, ...row,
  });
  const decline = () => helper.exports.refundFailedPurchase("order-1", "buyer", 310,
    { apiResponse: "Declined", apiResponseId: "remote" });
  return { state, refund, verified, decline };
}

test("two admin submissions credit the stored amount once and record the actual balance", async () => {
  const { state, refund } = fixture();
  assert.deepEqual(await Promise.all([refund({ amount: 99999 }), refund()]), [200, 409]);
  assert.equal(state.balance, 435);
  assert.equal(state.tx.balance_After, 435);
  assert.equal(state.tx.trans_profit, 0);
  assert.equal(state.tx.trans_Status, "refunded");
  assert.equal(state.audit.admin, "admin");
  assert.equal(state.audit.amount, 310);
  assert.equal(state.audit.previousStatus, "processing");
});
test("processing requires explicit confirmation", async () => {
  const { state, refund } = fixture();
  assert.equal(await refund({ nonDeliveryConfirmed: false }), 400);
  assert.equal(state.balance, 125);
});
for (const [name, fields] of Object.entries({
  stale: { trans_Status: "success" }, failed: { trans_Status: "failed" },
  refunded: { trans_Status: "refunded" }, credited: { refundConfirmed: true },
  fresh: { createdAt: new Date() }, guest: { guestOrderId: "guest" },
  wallet: { trans_Type: "wallet" }, inconsistent: { balance_After: 910 },
})) test("rejects " + name, async () => {
  const { state, refund } = fixture(fields);
  assert.equal(await refund(), 409);
  assert.equal(state.balance, 125);
});
for (const mode of ["receipt", "wallet", "duplicate"]) test("rollback on " + mode, async () => {
  const { state, refund } = fixture({}, mode);
  assert.equal(await refund(), mode === "duplicate" ? 409 : 503);
  assert.equal(state.balance, 125);
  assert.equal(state.tx.trans_Status, "processing");
  assert.equal(state.audit, undefined);
});
test("successful transaction refund remains available", async () => {
  const { refund } = fixture({ trans_Status: "success" });
  assert.equal(await refund({ expectedStatus: "success", nonDeliveryConfirmed: false }), 200);
});

const eligible = {
  _id: "receipt", apiResponseId: "remote", phone_number: "08000000000",
  providerAccount: "provider-account", providerCost: 270, providerRefundEligible: true,
};

for (const status of ["failed", "refunded"]) {
  test("verified " + status + " credits retail price once and records evidence", async () => {
    const { state, verified } = fixture(eligible);
    await Promise.all([verified({ trans_Status: status }), verified({ trans_Status: status })]);
    assert.equal(state.balance, 435);
    assert.equal(state.audit.source, "provider");
    assert.equal(state.audit.amount, 310);
    assert.equal(state.audit.providerRef, "remote");
    assert.equal(state.audit.providerStatus, status);
    assert.equal(state.tx.balance_After, 435);
    assert.equal(state.tx.trans_Status, "refunded");
    assert.equal(state.tx.refundConfirmed, true);
    assert.equal(state.tx.trans_profit, 0);
  });
}
for (const first of ["provider", "admin"]) {
  test("concurrent refund requests share one credit when " + first + " wins", async () => {
    const { state, verified, refund } = fixture(eligible);
    await Promise.all(first === "provider" ? [verified(), refund()] : [refund(), verified()]);
    assert.equal(state.balance, 435);
    assert.equal(state.audit.source, first);
  });
}
test("ineligible receipts and mismatched verification cannot credit a wallet", async () => {
  for (const fields of [{ providerRefundEligible: false }, { guestOrderId: "guest" },
    { providerAccount: "" }, { providerCost: 0 }, { refundConfirmed: true },
    { balance_Before: 0 }, { trans_Status: "success" }, { trans_Type: "airtime" }]) {
    const { state, verified } = fixture({ ...eligible, ...fields });
    await verified();
    assert.equal(state.balance, 125);
  }
  for (const row of [{ trans_Status: "processing" }, { trans_Status: "success" },
    { trans_Id: "other" }, { trans_UserName: "other" }, { phone_number: "wrong" },
    { trans_amount: 310 }, { trans_Type: "airtime" }]) {
    const { state, verified } = fixture(eligible);
    await verified(row);
    assert.equal(state.balance, 125);
  }
});
for (const failure of ["wallet", "receipt", "duplicate"]) {
  test("provider refund rolls back on " + failure, async () => {
    const { state, verified } = fixture(eligible, failure);
    await assert.rejects(verified());
    assert.equal(state.balance, 125);
    assert.equal(state.tx.trans_Status, "processing");
    assert.equal(state.audit, undefined);
  });
}

test("failed receipt displays the actual post-credit balance despite intervening activity", async () => {
  const { state, decline, refund } = fixture();
  await Promise.all([decline(), decline(), refund()]);
  assert.equal(state.balance, 435);
  assert.equal(state.tx.trans_Status, "failed");
  assert.equal(state.tx.refundConfirmed, true);
  assert.equal(state.tx.balance_After, 435);
  assert.equal(state.tx.apiResponseId, "remote");
  assert.equal(state.tx.trans_profit, 0);
  assert.equal(state.audit.source, "purchase");
});

test("a failed receipt write cannot commit an unrecorded refund", async () => {
  const { state, decline } = fixture({}, "receipt");
  await assert.rejects(decline());
  assert.equal(state.balance, 125);
  assert.equal(state.audit, undefined);
  assert.equal(state.tx.refundConfirmed, undefined);
});

test("old failed receipts hide temporary deductions without claiming an unverified refund", async () => {
  const { receiptSummary } = await import("../../frontend/src/services/receipt.js");
  for (const trans_Type of ["data", "airtime"]) {
    const tx = { trans_Type, trans_Status: "failed", balance_Before: 98940.31, balance_After: 98525.31 };
    const legacy = receiptSummary(tx);
    assert.equal(legacy.balance, null);
    assert.ok(!legacy.refunded);
    assert.equal(receiptSummary({ ...tx, trans_Status: "processing" }).balance, 98525.31);
    assert.equal(receiptSummary({ ...tx, trans_Status: "success" }).balance, 98525.31);
    const corrected = receiptSummary({ ...tx, refundConfirmed: true, balance_After: 98940.31 });
    assert.equal(corrected.balance, 98940.31);
    assert.equal(corrected.refunded, true);
  }
});
