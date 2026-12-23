require("dotenv").config({ path: require("path").join(__dirname, ".env") });
const express = require("express");
const cors = require("cors");
const morgan = require("morgan");
const mongoose = require("mongoose");
const path = require("path");

const app = express();
app.use(cors());
app.use(morgan("dev"));
app.use(express.json());

app.use("/api/v1/auth", require("./Routes/authRoutes"));
app.use("/api/v1/plans", require("./Routes/planRoutes"));
app.use("/api/v1/buy", require("./Routes/purchaseRoutes"));
app.post("/api/v1/webhook/datareloaded", require("./Utils/dataSettlement").webhook);
app.use("/api/v1/webhook", require("./Routes/walletRoutes"));
app.use("/api/v1/fundwallet", require("./Routes/walletRoutes"));
app.use("/api/v1/admin", require("./Routes/adminRoutes"));
app.use("/api/v1/contacts", require("./Routes/contactRoutes"));
app.use("/api/v1/whatsapp", require("./Routes/whatsappWebhook"));

// Public — active broadcasts shown to all logged-in users as banners
const { getActiveBroadcasts } = require("./Routes/adminRoutes");
app.get("/api/v1/broadcasts", getActiveBroadcasts);

// Public — theme overrides (safe, no secrets)
const { getPublicTheme } = require("./Controllers/adminController");
app.get("/api/v1/theme", getPublicTheme);

const frontendDist = path.join(__dirname, "../frontend/dist");
app.get("/site.webmanifest", require("./Utils/appManifest"));
app.get("/downloads/ShareDataHub.apk", (req, res) => {
  res.type("application/vnd.android.package-archive").set("Cache-Control", "no-cache");
  res.download(path.join(frontendDist, "downloads/ShareDataHub.apk"), "ShareDataHub.apk");
});
app.use(express.static(frontendDist, {
  setHeaders(res, file) {
    if (file.endsWith("index.html")) res.set("Cache-Control", "no-cache");
  },
}));
app.get("*", (req, res) => {
  res.set("Cache-Control", "no-cache").sendFile(path.join(frontendDist, "index.html"));
});

const PORT = process.env.PORT || 5001;

const start = async () => {
  try {
    await mongoose.connect(process.env.MONGODB_URI);
    console.log("DB connected");
    require("./Utils/dataSettlement").start();
    app.listen(PORT, () =>
      console.log(`Affiliate backend running on port ${PORT}`),
    );
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
};

start();
