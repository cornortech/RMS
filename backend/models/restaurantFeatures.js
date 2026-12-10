const mongoose = require("mongoose");

// On/off switches for optional features, one document per restaurant.
const restaurantFeaturesSchema = new mongoose.Schema(
  {
    restaurantId: { type: String, required: true, unique: true },
    // ON → Beverage items are left out of the KOT / Kitchen Display.
    //      An order with ONLY beverages never goes to the kitchen (it goes straight to Create Bill).
    skipBeverageKot: { type: Boolean, default: false },
    // ON → Create Bill starts every bill with this VAT % (cashier can still change it on one bill)
    vatEnabled: { type: Boolean, default: false },
    vatRate: { type: Number, default: 13, min: 0, max: 100 },
        // ON → Kitchen Staff and Managers get a pop-up + sound for every new kitchen order
    kitchenAlerts: { type: Boolean, default: false },
    // 📦 ON → a PAID bill takes its Beverage / Other items (drinks, cigarettes…) out of Stock. Food never.
    autoStock: { type: Boolean, default: false },
    // 🛡️ Pages the SUPER ADMIN switched OFF for this restaurant (the restaurant cannot turn them back on)
    adminDisabledPages: { type: [String], default: [] },
    // 🧭 SIDEBAR MENU: pages switched OFF for this restaurant (hidden from everyone). Empty = show all.
    hiddenPages: { type: [String], default: [] },
    // 🎨 COLOR THEME: this restaurant's main color, e.g. "#2563eb". "" = normal purple.
    themeColor: { type: String, default: "" },
    // 🎨 PAGE BACKGROUND color, e.g. "#fdf6e9". "" = normal white.
    themeBg: { type: String, default: "" },
  },
  { timestamps: true }
);

module.exports = mongoose.model("RestaurantFeatures", restaurantFeaturesSchema);