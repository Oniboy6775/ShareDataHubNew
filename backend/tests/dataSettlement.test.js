const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function setup(status = 202) {
  const state = { balance: 1000, posts: 0, gets: 0, earnings: 0, notices: 0 };
  const row = { trans_Id: "2026-DATA-123", trans_Type: "data", phone_number: "08000000000",
    trans_UserName: "provider-account", trans_amount: 270, trans_Status: "processing" };
  class Job {
    constructor(data) { Object.assign(this, data); }
    async save() { if (state.job) throw Error("duplicate"); state.job = this; }
    static async updateOne(q) {
      return { modifiedCount: state.job?._id === q._id && !state.job.settled ? 1 : 0 };
    }
    static async findOneAndUpdate(q, update) {
      if (state.job?._id !== q._id || state.job.settled) return;
      Object.assign(state.job, update.$set);
      return state.job;
    }
  }
  let tail = Promise.resolve();
  const mongoose = {
    Schema: class { index() {} }, model: () => Job,
    connection: { transaction(fn) {
      // Serialize mock commits and roll back failed writes.
      const promise = tail.then(async () => {
        const before = { ...state, job: state.job && { ...state.job }, tx: state.tx && { ...state.tx } };
        try { return await fn({}); }
        catch (e) { Object.assign(state, before); throw e; }
      });
      tail = promise.catch(() => {});
      return promise;
    } },
  };
  const user = { balance: 1000, userName: "local", referredBy: "sponsor" };
  const mocks = {
    mongoose, uuid: { v4: () => "test" },
    "../Models/GuestPendingOrder": {
      updateOne: async () => ({ modifiedCount: 1 }),
      findOneAndUpdate: async () => ({ walletId: "guest", totalAmount: 475 }),
    },
    "../Models/GuestUser": {
      updateOne: async (_, update) => {
        state.guestBalance = (state.guestBalance || 0) + update.$inc.balance;
        return { modifiedCount: 1 };
      },
    },
    "../Models/userModel": {
      findById: async () => user,
      findOneAndUpdate: async (_, update) => { state.balance += update.$inc.balance; return user; },
      findByIdAndUpdate: async (_, update) => {
        if (state.missing) return null;
        state.balance += update.$inc.balance;
        return { balance: state.balance };
      },
      updateOne: async (_, update) => { state.earnings += update.$inc.earningBalance || 0; },
    },
    "../Models/planModel": { findOne: async () => ({ sellingPrice: 415, planId: 42 }) },
    "../Models/settingsModel": { getSingleton: async () => ({
      mainPlatformUrl: "https://mock.invalid/api/v1", mainPlatformApiKey: "fake",
      commissionPerPlan: [{ planId: 42, amount: 10 }],
    }) },
    "../Models/transactionModel": {
      updateOne: async (_, update) => { Object.assign(state.tx, update.$set); return { modifiedCount: 1 }; },
      findOne: q => {
        const tx = Object.entries(q).every(([k,v]) => state.tx[k] === v) ? state.tx : null;
        return { select: () => ({ session: async () => tx }), then: resolve => resolve(tx) };
      },
    },
    "../Utils/generateReceipt": async r => state.tx = {
      trans_Id: r.transactionId, trans_Type: "data", trans_Status: r.status,
      phone_number: r.phoneNumber, trans_amount: r.amountToCharge, balance_After: state.balance,
      guestOrderId: r.guestOrderId, sponsorName: r.sponsorName, sponsorAmount: r.sponsorAmount,
      async save() { if (state.failSave) throw Error("write failed"); },
    },
    axios: {
      post: async () => {
        state.posts++;
        if (!status) throw Error("timeout");
        return { status, data: { receipt: { ...row, trans_Status: status === 200 ? "success" : "processing" } } };
      },
      get: async (url, options) => {
        state.gets++;
        assert.equal(url, "https://mock.invalid/api/v1/transaction/");
        assert.equal(options.params.transactionId, "2026-DATA-123");
        assert.equal(options.headers.Authorization, "Bearer fake");
        return { data: { transactions: state.rows || [row] } };
      },
    },
    "./notify": async () => state.notices++,
  };
  function load(file) {
    const mod = { exports: {} };
    vm.runInNewContext(fs.readFileSync(require.resolve(file), "utf8"),
      { module: mod, require: id => mocks[id], URL });
    return mod.exports;
  }
  const service = mocks["../Utils/dataSettlement"] = load("../Utils/dataSettlement");
  const { buyData } = load("../Controllers/purchaseController");
  const res = { status(code) { state.code = code; return this; }, json(body) { state.body = body; },
    sendStatus(code) { state.ack = code; } };
  const buy = (claims = {}) => buyData({ user: { userId: "user", ...claims },
    body: { network: "MTN", mobile_number: row.phone_number, plan: 42 } }, res);
  const hint = () => service.webhook({ body: { ...row, trans_Status: "failed", trans_amount: 9999 } }, res);
  return { state, row, service, buy, hint, res };
}

test("202 is pending; simultaneous hints and admin check refund retail price only once", async () => {
  const { state, row, service, buy, hint, res } = setup();
  await buy();
  assert.equal(state.code, 202);
  assert.equal(state.tx.apiResponseId, row.trans_Id);
  assert.equal(state.balance, 585);
  assert.equal(state.earnings, 0);
  await hint();
  assert.equal(state.ack, 200);
  assert.equal(state.balance, 585);
  row.trans_Status = "failed";
  state.balance += 20;
  await Promise.all([hint(), hint(), service.recheck({ body: { transactionId: state.tx.trans_Id } }, res)]);
  assert.equal(state.tx.trans_Status, "failed");
  assert.equal(state.balance, 1020);
  assert.equal(state.tx.balance_After, 1020);
  assert.equal(state.tx.refundConfirmed, true);
  assert.equal(state.notices, 1);
  assert.equal(state.posts, 1);
});

for (const status of [200, 202]) test("commission once on success " + status, async () => {
  const { state, row, buy, hint } = setup(status);
  await buy();
  assert.equal(state.code, status);
  row.trans_Status = "success";
  await hint();
  await hint();
  assert.equal(state.balance, 585);
  assert.equal(state.earnings, 10);
  assert.equal(state.tx.trans_Status, "success");
});

test("mismatches, unknown statuses and ambiguous history cannot settle", async () => {
  const { state, row, buy, hint } = setup();
  await buy();
  row.trans_Status = "refunded";
  for (const field of Object.keys(row)) {
    state.rows = [{ ...row, [field]: field === "trans_amount" ? 415 : "wrong" }];
    await hint();
  }
  state.rows = [row, row];
  await hint();
  assert.equal(state.tx.trans_Status, "processing");
  assert.equal(state.balance, 585);
});

test("failed receipt write rolls back wallet and claim; subsequent verified check succeeds", async () => {
  const { state, row, buy, service } = setup();
  await buy();
  row.trans_Status = "refunded";
  state.failSave = true;
  await assert.rejects(service.verify(row.trans_Id), /write failed/);
  assert.equal(state.balance, 585);
  assert.equal(state.job.settled, false);
  state.failSave = false;
  await service.verify(row.trans_Id, true);
  assert.equal(state.balance, 1000);
  assert.equal(state.tx.trans_Status, "refunded");
});

test("timeout without reference stays unresolved; unsolicited hint cannot create a job", async () => {
  const { state, buy, hint } = setup(0);
  await buy();
  await hint();
  assert.equal(state.code, 202);
  assert.equal(state.balance, 585);
  assert.equal(state.gets, 0);
  assert.equal(state.posts, 1);
});

test("linked guest refund restores the bot float and guest retail amount once", async () => {
  const { state, row, buy, hint } = setup();
  await buy({ guestOrderId: "guest-order", walletId: "guest" });
  row.trans_Status = "refunded";
  await hint();
  await hint();
  assert.equal(state.balance, 1000);
  assert.equal(state.guestBalance, 475);
  assert.equal(state.posts, 1);
});

test("missing wallet keeps the claim open", async () => {
  const { state, row, buy, service } = setup();
  await buy();
  state.missing = true;
  row.trans_Status = "failed";
  await assert.rejects(service.verify(row.trans_Id), /Missing wallet/);
  assert.equal(state.job.settled, false);
  assert.equal(state.tx.trans_Status, "processing");
});
