const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function load(name, mocks) {
  const mod = {};
  const source = fs.readFileSync(require.resolve("../Controllers/" + name), "utf8");
  vm.runInNewContext(source, { module: mod, require: id => mocks[id] });
  return mod.exports;
}

const cfg = { mainPlatformUrl: "https://example.invalid/api/v1", mainPlatformApiKey: "fake" };
const sample = { trans_Id: "provider-1", apiResponseId: "supplier-2", trans_Type: "data",
  phone_number: "08000000000", trans_UserName: "affiliate", trans_amount: 270, trans_Status: "success" };

async function check(rows, ref = sample.trans_Id) {
  let calls = 0;
  const tx = Object.freeze({ apiResponseId: ref, trans_Type: "data", phone_number: sample.phone_number,
    providerCost: 270, providerAccount: "affiliate", trans_Status: "processing" });
  const controller = load("providerStatus", {
    "../Models/transactionModel": { findOne: q => {
      assert.equal(q.trans_Id, "local-1");
      return { select: () => ({ lean: async () => tx }) };
    } },
    "../Models/settingsModel": { findOne: () => ({ lean: async () => cfg }) },
    axios: { get: async (url, options) => {
      calls++;
      assert.equal(url, cfg.mainPlatformUrl + "/transaction/");
      assert.equal(options.params.transactionId, sample.trans_Id);
      assert.equal(options.headers.Authorization, "Bearer fake");
      assert.equal(options.maxRedirects, 0);
      if (rows instanceof Error) throw rows;
      return { data: { transactions: rows } };
    } },
  });
  let code = 200, body;
  await controller({ params: { transactionId: "local-1" }, query: { reference: "other" } }, {
    set() {}, status(n) { code = n; return this; }, json(data) { body = data; },
  });
  return { code, body, calls };
}

for (const status of ["success", "processing", "failed", "refunded"]) {
  test("verified status only: " + status, async () => {
    const { code, body, calls } = await check([{ ...sample, trans_Status: status }]);
    assert.equal(calls, 1);
    assert.equal(code, 200);
    assert.equal(body.status, status);
    assert.deepEqual(Object.keys(body).sort(), ["checkedAt", "reference", "status"]);
  });
}
test("missing reference never calls provider", async () => {
  const result = await check([], "");
  assert.equal(result.calls, 0);
  assert.equal(result.code, 409);
});
test("inconclusive or mismatched evidence never produces a verified status", async () => {
  for (const rows of [[], [sample, sample], null, ...Object.keys(sample)
    .filter(k => k !== "apiResponseId").map(k => [{ ...sample, [k]: "different" }])]) {
    const result = await check(rows);
    assert.equal(result.code, 409);
    assert.equal(result.body.status, undefined);
  }
});
test("lookup failure hides provider diagnostics", async () => {
  const result = await check(new Error("sensitive"));
  assert.equal(result.code, 503);
  assert.doesNotMatch(result.body.msg, /sensitive/);
});

for (const type of ["data", "airtime"]) {
  for (const scenario of ["success", "processing", "failed", "missing", "rejected", "timeout"]) {
    test(type + " retains purchase behavior: " + scenario, async () => {
      const deltas = [];
      const tx = {};
      const calls = [];
      const receipt = { ...sample, trans_Type: type, trans_Status: scenario };
      if (scenario === "missing") {
        receipt.trans_Status = "success";
        delete receipt.trans_Id;
      }
      const controller = load("purchaseController", {
        uuid: { v4: () => "test" },
        "../Models/userModel": {
          findById: async () => ({ balance: 1000 }),
          updateOne: async (_, update) => deltas.push(update.$inc.balance),
        },
        "../Models/planModel": { findOne: async () => ({ planId: 42, sellingPrice: 310 }) },
        "../Models/settingsModel": { getSingleton: async () => cfg },
        "../Models/transactionModel": {
          updateOne: async (_, update) => Object.assign(tx, update.$set),
          findOne: async () => tx,
        },
        "../Utils/generateReceipt": async () => {},
        "../Utils/purchaseRefund": {
          refundFailedPurchase: async (id, userId, amount, fields) => {
            deltas.push(amount);
            return Object.assign(tx, fields, { trans_Status: "failed", refundConfirmed: true, balance_After: 1000 });
          },
        },
        "../Utils/notify": async () => {},
        axios: { post: async (url, payload, options) => {
          calls.push({ url, payload, options });
          if (scenario === "timeout") throw Error("timeout");
          if (scenario === "rejected") throw { response: { status: 400, data: { receipt } } };
          return { status: scenario === "processing" ? 202 : 200, data: { receipt } };
        } },
      });
      let code;
      const buy = type === "data" ? controller.buyData : controller.buyAirtime;
      await buy({ user: { userId: "local" }, body: {
        plan: 42, network: "MTN", mobile_number: sample.phone_number, amount: 310,
      } }, { status(n) { code = n; return this; }, json() {} });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, cfg.mainPlatformUrl + "/buy/" + type);
      assert.deepEqual(Object.keys(calls[0].options), ["headers"]);
      assert.deepEqual({ ...calls[0].payload }, { network: "MTN", mobile_number: sample.phone_number,
        ...(type === "data" ? { plan: 42 } : { amount: 310 }) });
      const accepted = ["success", "processing", "missing"].includes(scenario);
      assert.equal(code, accepted ? 200 : 500);
      assert.deepEqual(deltas, accepted ? [-310] : [-310, 310]);
      assert.equal(tx.trans_Status, !accepted ? "failed" :
        type === "data" && scenario === "processing" ? "processing" : "success");
      assert.equal(tx.apiResponseId, scenario === "timeout" ? undefined : receipt.trans_Id);
      if (tx.apiResponseId) assert.equal(tx.providerCost, 270);
    });
  }
}
