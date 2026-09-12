jest.mock("bcrypt", () => ({}));
jest.mock("axios", () => ({ post: jest.fn() }));
jest.mock("../Models/userModel", () => ({
  findOne: jest.fn(),
  updateOne: jest.fn(),
}));
jest.mock("../Models/transactionModel", () => ({}));
jest.mock("../Models/settingsModel", () => ({
  getSingleton: jest.fn(),
}));
jest.mock("../Utils/generateReceipt", () => jest.fn());
jest.mock("../Utils/notify", () => jest.fn());

const { monnifyWebhook } = require("../Controllers/walletController");
const mockAxiosPost = require("axios").post;
const mockUserFindOne = require("../Models/userModel").findOne;
const mockUserUpdateOne = require("../Models/userModel").updateOne;
const mockGenerateReceipt = require("../Utils/generateReceipt");
const mockNotify = require("../Utils/notify");

describe("monnifyWebhook", () => {
  let req;
  let res;

  beforeEach(() => {
    req = { body: {} };
    res = {
      sendStatus: jest.fn().mockReturnThis(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    jest.clearAllMocks();
  });

  test("TEST A — Normal ShareDataHub successful transaction acknowledges with 200 immediately", async () => {
    process.env.SPARKFOOD_WEBHOOK_URL = "https://sparkfood.test/webhook";
    process.env.SPARKFOOD_WEBHOOK_SECRET = "secret123";

    const mockUser = {
      _id: "user123",
      userName: "Test User",
      balance: 5000,
    };

    req.body = {
      eventType: "SUCCESSFUL_TRANSACTION",
      eventData: {
        paymentReference: "NORMAL-REF-123",
        settlementAmount: 1000,
        amountPaid: 1050,
        customer: { email: "user@test.com" },
        destinationAccountInformation: { accountNumber: "123456" },
      },
    };

    mockUserFindOne.mockResolvedValue(mockUser);
    mockUserUpdateOne.mockResolvedValue({});

    await monnifyWebhook(req, res);

    expect(res.sendStatus).toHaveBeenCalledWith(200);
    expect(res.sendStatus).toHaveBeenCalledTimes(1);
    expect(mockAxiosPost).not.toHaveBeenCalled();
    expect(mockUserFindOne).toHaveBeenCalledWith({ email: "user@test.com" });
    expect(mockUserUpdateOne).toHaveBeenCalledWith(
      { _id: "user123" },
      { $inc: { balance: 1000 } }
    );
    expect(mockGenerateReceipt).toHaveBeenCalled();
    expect(mockNotify).toHaveBeenCalled();
  });

  test("TEST B — Normal ShareDataHub processing error does not return 500", async () => {
    process.env.SPARKFOOD_WEBHOOK_URL = "https://sparkfood.test/webhook";
    process.env.SPARKFOOD_WEBHOOK_SECRET = "secret123";

    req.body = {
      eventType: "SUCCESSFUL_TRANSACTION",
      eventData: {
        paymentReference: "NORMAL-REF-123",
        settlementAmount: 1000,
        amountPaid: 1050,
        customer: { email: "user@test.com" },
        destinationAccountInformation: { accountNumber: "123456" },
      },
    };

    mockUserFindOne.mockResolvedValue({
      _id: "user123",
      userName: "Test User",
      balance: 5000,
    });
    mockUserUpdateOne.mockRejectedValue(new Error("DB error"));

    await monnifyWebhook(req, res);

    expect(res.sendStatus).toHaveBeenCalledWith(200);
    expect(res.sendStatus).toHaveBeenCalledTimes(1);
    expect(res.sendStatus).not.toHaveBeenCalledWith(500);
  });

  test("TEST C — SV-ORDER successful forwarding waits for SparkFood and returns 200", async () => {
    process.env.SPARKFOOD_WEBHOOK_URL = "https://sparkfood.test/webhook";
    process.env.SPARKFOOD_WEBHOOK_SECRET = "secret123";

    req.body = {
      eventType: "SUCCESSFUL_TRANSACTION",
      eventData: {
        paymentReference: "SV-ORDER-test-order-id",
        settlementAmount: 1000,
        amountPaid: 1050,
        customer: { email: "user@test.com" },
        destinationAccountInformation: { accountNumber: "123456" },
      },
    };

    mockAxiosPost.mockResolvedValue({ status: 200 });

    await monnifyWebhook(req, res);

    expect(mockAxiosPost).toHaveBeenCalledWith(
      "https://sparkfood.test/webhook",
      {
        eventType: "SUCCESSFUL_TRANSACTION",
        eventData: req.body.eventData,
      },
      {
        headers: { "X-SparkFood-Webhook-Secret": "secret123" },
        timeout: 10000,
      }
    );
    expect(res.sendStatus).toHaveBeenCalledWith(200);
    expect(mockUserFindOne).not.toHaveBeenCalled();
    expect(mockUserUpdateOne).not.toHaveBeenCalled();
    expect(mockGenerateReceipt).not.toHaveBeenCalled();
  });

  test("TEST D — SV-ORDER forwarding failure returns 502", async () => {
    process.env.SPARKFOOD_WEBHOOK_URL = "https://sparkfood.test/webhook";
    process.env.SPARKFOOD_WEBHOOK_SECRET = "secret123";

    req.body = {
      eventType: "SUCCESSFUL_TRANSACTION",
      eventData: {
        paymentReference: "SV-ORDER-test-order-id",
        settlementAmount: 1000,
        amountPaid: 1050,
        customer: { email: "user@test.com" },
        destinationAccountInformation: { accountNumber: "123456" },
      },
    };

    mockAxiosPost.mockResolvedValue({ status: 500 });

    await monnifyWebhook(req, res);

    expect(res.sendStatus).toHaveBeenCalledWith(502);
    expect(mockUserFindOne).not.toHaveBeenCalled();
    expect(mockUserUpdateOne).not.toHaveBeenCalled();
    expect(mockGenerateReceipt).not.toHaveBeenCalled();
  });

  test("TEST E — SV-ORDER never credits ShareDataHub wallet", async () => {
    process.env.SPARKFOOD_WEBHOOK_URL = "https://sparkfood.test/webhook";
    process.env.SPARKFOOD_WEBHOOK_SECRET = "secret123";

    const mockUser = {
      _id: "user123",
      userName: "Test User",
      balance: 5000,
    };

    req.body = {
      eventType: "SUCCESSFUL_TRANSACTION",
      eventData: {
        paymentReference: "SV-ORDER-test-order-id",
        settlementAmount: 1000,
        amountPaid: 1050,
        customer: { email: "user@test.com" },
        destinationAccountInformation: { accountNumber: "123456" },
      },
    };

    mockUserFindOne.mockResolvedValue(mockUser);
    mockUserUpdateOne.mockResolvedValue({});
    mockAxiosPost.mockResolvedValue({ status: 200 });

    await monnifyWebhook(req, res);

    expect(mockUserUpdateOne).not.toHaveBeenCalled();
    expect(mockGenerateReceipt).not.toHaveBeenCalled();
    expect(mockNotify).not.toHaveBeenCalled();
    expect(res.sendStatus).toHaveBeenCalledWith(200);
  });
});
