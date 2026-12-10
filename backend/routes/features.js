// =====================================================================
// FEATURE SWITCHES   (Settings → Features)
//   GET /api/features   → any logged-in staff (the Kitchen Display needs it)
//   PUT /api/features   → Manager / Admin only
// The restaurant ALWAYS comes from the login token.
//
// 🛡️ SUPER ADMIN page access (Super Admin dashboard → open a restaurant)
//   GET /api/features/admin/:restaurantId   → which pages that restaurant may use
//   PUT /api/features/admin/:restaurantId   → { adminDisabledPages: [...] }
//   A page OFF here is hidden for that restaurant, and its own Settings → Features cannot turn it on.
// =====================================================================
const express = require("express");
const RestaurantFeatures = require("../models/restaurantFeatures");
const RestaurantUser = require("../models/login");
const { requireManager, requireAdmin } = require("../utils/auth");
const realtime = require("../utils/realtime");

const router = express.Router();

// 🧭 Pages that can be hidden from the sidebar. Dashboard + Settings can never be hidden
//    (so nobody can lock themselves out).
const HIDEABLE_PAGES = [
  "pos", "quickorder", "orders", "notifications", "delivery", "tables", "kitchen", "inventory", "stock",
  "createbill", "unpaidbill", "deliverybill", "totalorder", "foodcost", "billing", "staff", "attendance",
];
const DEFAULTS = { skipBeverageKot: false, vatEnabled: false, vatRate: 13, kitchenAlerts: false, autoStock: false, hiddenPages: [], adminDisabledPages: [], themeColor: "", themeBg: "" };
const HEX = /^#[0-9a-f]{6}$/i; // 🎨 theme color
const view = (doc) => ({
  skipBeverageKot: Boolean(doc?.skipBeverageKot),
  vatEnabled: Boolean(doc?.vatEnabled),
  vatRate: Number.isFinite(doc?.vatRate) ? doc.vatRate : 13,
  kitchenAlerts: Boolean(doc?.kitchenAlerts),
  autoStock: Boolean(doc?.autoStock), // 📦 auto stock deduction (default OFF)
  hiddenPages: Array.isArray(doc?.hiddenPages) ? doc.hiddenPages.filter((p) => HIDEABLE_PAGES.includes(p)) : [],
  adminDisabledPages: Array.isArray(doc?.adminDisabledPages) ? doc.adminDisabledPages.filter((p) => HIDEABLE_PAGES.includes(p)) : [], // 🛡️ set by Super Admin
  themeColor: HEX.test(doc?.themeColor || "") ? doc.themeColor.toLowerCase() : "",
  themeBg: HEX.test(doc?.themeBg || "") ? doc.themeBg.toLowerCase() : "",
});

router.get("/", async (req, res) => {
  try {
    const doc = await RestaurantFeatures.findOne({ restaurantId: req.auth.restaurantId }).lean();
    res.json({ success: true, data: doc ? view(doc) : DEFAULTS });
  } catch (e) {
    console.error("🔴 FEATURES GET:", e);
    res.status(500).json({ success: false, message: "Could not load features." });
  }
});

router.put("/", requireManager, async (req, res) => {
  try {
    const update = {};
    if (typeof req.body?.skipBeverageKot === "boolean") update.skipBeverageKot = req.body.skipBeverageKot;
    if (typeof req.body?.vatEnabled === "boolean") update.vatEnabled = req.body.vatEnabled;
    if (typeof req.body?.kitchenAlerts === "boolean") update.kitchenAlerts = req.body.kitchenAlerts;
    if (typeof req.body?.autoStock === "boolean") update.autoStock = req.body.autoStock;
    if (req.body?.hiddenPages !== undefined) {
      if (!Array.isArray(req.body.hiddenPages) || req.body.hiddenPages.some((p) => typeof p !== "string")) {
        return res.status(400).json({ success: false, message: "Invalid sidebar list." });
      }
      // only known pages, no duplicates
      update.hiddenPages = [...new Set(req.body.hiddenPages.filter((p) => HIDEABLE_PAGES.includes(p)))];
    }
    if (req.body?.themeColor !== undefined) {
      const c = req.body.themeColor;
      if (c !== "" && !(typeof c === "string" && HEX.test(c))) {
        return res.status(400).json({ success: false, message: "Theme color must look like #2563eb." });
      }
      update.themeColor = c.toLowerCase();
    }
    if (req.body?.themeBg !== undefined) {
      const c = req.body.themeBg;
      if (c !== "" && !(typeof c === "string" && HEX.test(c))) {
        return res.status(400).json({ success: false, message: "Background color must look like #fdf6e9." });
      }
      update.themeBg = c.toLowerCase();
    }
    if (req.body?.vatRate !== undefined) {
      const rate = Number(req.body.vatRate);
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
        return res.status(400).json({ success: false, message: "VAT must be between 0 and 100 %." });
      }
      update.vatRate = Math.round(rate * 100) / 100;
    }
    const doc = await RestaurantFeatures.findOneAndUpdate(
      { restaurantId: req.auth.restaurantId },
      { $set: update, $setOnInsert: { restaurantId: req.auth.restaurantId } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
        // Other open screens of this restaurant pick up the change (e.g. kitchen notifications on/off)
    realtime.emitToRestaurant(req.auth.restaurantId, "features:update", view(doc));
    res.json({ success: true, message: "Saved.", data: view(doc) });
  } catch (e) {
    console.error("🔴 FEATURES PUT:", e);
    res.status(500).json({ success: false, message: "Could not save features." });
  }
});

// ---------------------------------------------------------------------
// 🛡️ SUPER ADMIN — which pages each restaurant may use
// ---------------------------------------------------------------------
const cleanRid = (v) => (typeof v === "string" ? v.trim().slice(0, 80) : "");

router.get("/admin/:restaurantId", requireAdmin, async (req, res) => {
  try {
    const rid = cleanRid(req.params.restaurantId);
    if (!rid || !(await RestaurantUser.exists({ id: rid }))) return res.status(404).json({ success: false, message: "Restaurant not found." });
    const doc = await RestaurantFeatures.findOne({ restaurantId: rid }).lean();
    const v = doc ? view(doc) : DEFAULTS;
    res.json({ success: true, data: { restaurantId: rid, adminDisabledPages: v.adminDisabledPages, hiddenPages: v.hiddenPages, pages: HIDEABLE_PAGES } });
  } catch (e) {
    console.error("🔴 ADMIN FEATURES GET:", e);
    res.status(500).json({ success: false, message: "Could not load page access." });
  }
});

router.put("/admin/:restaurantId", requireAdmin, async (req, res) => {
  try {
    const rid = cleanRid(req.params.restaurantId);
    if (!rid || !(await RestaurantUser.exists({ id: rid }))) return res.status(404).json({ success: false, message: "Restaurant not found." });
    const list = req.body?.adminDisabledPages;
    if (!Array.isArray(list) || list.some((p) => typeof p !== "string")) {
      return res.status(400).json({ success: false, message: "Invalid page list." });
    }
    const adminDisabledPages = [...new Set(list.filter((p) => HIDEABLE_PAGES.includes(p)))]; // Dashboard + Settings can never be turned off
    const doc = await RestaurantFeatures.findOneAndUpdate(
      { restaurantId: rid },
      { $set: { adminDisabledPages }, $setOnInsert: { restaurantId: rid } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    // That restaurant's open screens update their sidebar at once
    realtime.emitToRestaurant(rid, "features:update", view(doc));
    realtime.emitToRestaurant(rid, "data:changed", { area: "features", at: Date.now() });
    res.json({ success: true, message: "Saved.", data: { restaurantId: rid, adminDisabledPages: view(doc).adminDisabledPages, hiddenPages: view(doc).hiddenPages, pages: HIDEABLE_PAGES } });
  } catch (e) {
    console.error("🔴 ADMIN FEATURES PUT:", e);
    res.status(500).json({ success: false, message: "Could not save page access." });
  }
});

module.exports = router;