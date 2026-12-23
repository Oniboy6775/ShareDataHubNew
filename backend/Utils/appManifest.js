const fs = require("node:fs/promises");
const path = require("node:path");
const Settings = require("../Models/settingsModel");

// Use the same logo precedence as ThemeContext. No remote image is fetched by the server.
module.exports = async function appManifest(req, res, next) {
  try {
    const file = path.join(__dirname, "../../frontend/dist/site.webmanifest");
    const manifest = JSON.parse(await fs.readFile(file, "utf8"));
    const settings = await Settings.findOne({}, "themeLogoUrl").lean().maxTimeMS(1500);
    const logo = settings?.themeLogoUrl || process.env.VITE_LOGO_PATH;
    if (logo && /^(https:\/\/|\/(?!\/))/i.test(logo)) {
      manifest.icons = [{ src: logo, sizes: "any" }];
    }
    res.set("Cache-Control", "no-cache").type("application/manifest+json").json(manifest);
  } catch {
    // Express static serves the bundled manifest when settings are unavailable.
    next();
  }
};
