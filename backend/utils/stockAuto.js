// =====================================================================
// 📦 AUTOMATIC STOCK DEDUCTION  (Settings → Features → "Take sold drinks & others out of stock")
//   When a bill is PAID (Cash / wallets / split — also a Pending or Delivery bill
//   when it gets paid) the sold quantity of every
//     • Beverage item   (water, soft drinks, alcohol …)
//     • Other item      (cigarettes …)
//   is taken off the matching item in Stock (same name as on the Menu).
//   Food is NEVER touched.
//   • Each bill is counted only ONCE (it is marked "stockDeducted").
//   • A cancelled paid bill puts the stock BACK (exactly what was taken).
//   • Switch OFF (default) → nothing happens.
//   • It never stops a bill: any problem here is only written to the log.
// =====================================================================
const mongoose = require("mongoose");
const Bill = require("../models/bill");
const Menu = require("../models/menu");
const Stock = require("../models/stock");
const RestaurantFeatures = require("../models/restaurantFeatures");
const realtime = require("./realtime");

const T = (v) => mongoose.trusted(v);
// Menu categories that are counted in stock (lower case). Food categories are never here.
const STOCK_CATEGORIES = ["beverage", "beverages", "drink", "drinks", "other", "others"];
// "Coke + Ice" (online add-ons) → "coke"; extra spaces / capitals don't matter
const norm = (s) => String(s || "").split(" + ")[0].trim().toLowerCase().replace(/\s+/g, " ");
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

async function isOn(restaurantId) {
  const f = await RestaurantFeatures.findOne({ restaurantId }).select("autoStock").lean();
  return Boolean(f?.autoStock);
}

const tellStockPage = (restaurantId) => realtime.emitToRestaurant(restaurantId, "data:changed", { area: "stocks", at: Date.now() });

// Change "left in stock" by `change` (minus = sold, plus = given back) without losing a change
// made at the same moment by another bill (tries again if the number moved meanwhile).
async function moveStock(restaurantId, stockId, change) {
  for (let i = 0; i < 5; i++) {
    const s = await Stock.findOne({ _id: stockId, restaurantId }).lean();
    if (!s) return 0;
    const before = s.closingStock ?? s.quantity ?? 0;
    const after = Math.max(0, r2(before + change)); // never below 0
    const res = await Stock.updateOne(
      { _id: stockId, restaurantId, closingStock: s.closingStock === undefined ? T({ $exists: false }) : s.closingStock },
      { $set: { closingStock: after, totalPrice: r2(after * (Number(s.perPiecePrice) || 0)) } }
    );
    if (res.modifiedCount || res.matchedCount) return r2(after - before);
  }
  console.warn("⚠️ stock was busy, not changed:", String(stockId));
  return 0;
}

/** Take the sold drinks / others of a PAID bill out of stock (once). */
async function deductForBill(billId, restaurantId) {
  try {
    if (!(await isOn(restaurantId))) return null;
    // Claim the bill in ONE step → it can never be counted twice
    const bill = await Bill.findOneAndUpdate(
      { _id: billId, restaurantId, status: T({ $ne: "Cancelled" }), paidAt: T({ $ne: null }), stockDeducted: T({ $ne: true }) },
      { $set: { stockDeducted: true } },
      { new: true }
    ).lean();
    if (!bill) return null;

    const menu = await Menu.find({ restaurantId }).select("itemName category").lean();
    const categoryOf = new Map(menu.map((m) => [norm(m.itemName), String(m.category || "").trim().toLowerCase()]));

    // Quantity sold per item (only Beverage / Other)
    const sold = new Map();
    for (const it of bill.items || []) {
      const key = norm(it.itemName);
      if (!STOCK_CATEGORIES.includes(categoryOf.get(key))) continue; // food → skip
      sold.set(key, (sold.get(key) || 0) + (Number(it.quantity) || 0));
    }
    if (!sold.size) return [];

    // Matching Stock item: same name as the menu item (oldest one if there are two)
    const stocks = await Stock.find({ restaurantId }).select("stockName").sort({ createdAt: 1 }).lean();
    const stockByName = new Map();
    for (const s of stocks) if (!stockByName.has(norm(s.stockName))) stockByName.set(norm(s.stockName), s);

    const moves = [];
    for (const [key, qty] of sold) {
      const s = stockByName.get(key);
      if (!s || !(qty > 0)) continue; // no stock item with this name → nothing to take
      const changed = await moveStock(restaurantId, s._id, -qty);
      if (changed < 0) moves.push({ stockId: String(s._id), stockName: s.stockName, qty: -changed });
    }
    await Bill.updateOne({ _id: bill._id, restaurantId }, { $set: { stockMoves: moves } });
    if (moves.length) tellStockPage(restaurantId);
    return moves;
  } catch (e) {
    console.error("⚠️ auto stock deduction failed:", e.message);
    return null;
  }
}

/** A cancelled bill: put back exactly what was taken for it. */
async function restoreForBill(billId, restaurantId) {
  try {
    const bill = await Bill.findOneAndUpdate(
      { _id: billId, restaurantId, stockDeducted: true },
      { $set: { stockDeducted: false, stockMoves: [] } }
    ).lean(); // the OLD bill → its moves
    if (!bill || !(bill.stockMoves || []).length) return [];
    for (const m of bill.stockMoves) {
      if (mongoose.isValidObjectId(m.stockId) && m.qty > 0) await moveStock(restaurantId, m.stockId, m.qty);
    }
    tellStockPage(restaurantId);
    return bill.stockMoves;
  } catch (e) {
    console.error("⚠️ stock give-back failed:", e.message);
    return null;
  }
}

module.exports = { deductForBill, restoreForBill, STOCK_CATEGORIES };