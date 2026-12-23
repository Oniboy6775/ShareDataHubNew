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
              (query.guestOrderId === null && tx.guestOrderId)) return null;
          return { ...tx, async save(options) {
            assert.equal(options.session, session);
            if (failure === "receipt") throw Error("failed write");
            const { save, ...updated } = this;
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
    "../Utils/notify": async () => {},
  };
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
  return { state, refund };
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
