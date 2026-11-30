// =====================================================================
// ✏️ BILL EDITING · ❌ CANCEL · 🛵 RIDER
// Used by Create Bill, Pending Bills and Delivery Bills.
//
//  • The SERVER works out every total (subtotal, discount, VAT, grand total).
//    Numbers sent by the browser are never trusted.
//  • Prices can't be changed from the browser: an item already on the bill / order
//    keeps its price, a NEW item gets its price from the Menu (offer price if running).
//  • A changed bill also changes its order (items + amount), so every page shows the same.
//  • A bill is NEVER deleted (IRD): it is marked "Cancelled" with a credit note number,
//    and it stays in Billing & VAT Audit, clearly marked as cancelled.
// =====================================================================
const mongoose = require("mongoose");
const Bill = require("../models/bill");
const Order = require("../models/createOrder");
const Menu = require("../models/menu");
const Rider = require("../models/rider");
const DeliveryOrder = require("../models/deliveryOrder"); // 🛵 online orders
const RestaurantStaff = require("../models/loginStaff");
const KI = require("./kitchenItems");
const { offerPrice } = require("./offer");
const { nextCreditNoteNumber } = require("./billNumber");
const { toBS } = require("./nepaliDate");
const realtime = require("./realtime");

class BillError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const MAX_LINES = 200;
const MAX_QTY = 9999;
const MAX_RATE = 10000000;
const UNPAID = ["Pending", "Delivery", "Due"]; // bills that are not finished yet → can be edited
const ONLINE_PREFIX = "Delivery DLV-"; // online delivery orders are changed from the Delivery page

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const nameKey = (s) => String(s || "").trim().toLowerCase();
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : NaN);
const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Who did it, e.g. "Admin" or "Cashier · Ram (111)" — saved on the bill for the audit. */
async function whoIs(auth) {
  if (auth?.isAdmin) return "Admin";
  const role = auth?.role || "Staff";
  if (!auth?.staffId || !mongoose.isValidObjectId(auth.staffId)) return role;
  const s = await RestaurantStaff.findById(auth.staffId).select("staffName id").lean().catch(() => null);
  return s ? `${role} · ${s.staffName || "Staff"}${s.id ? ` (${s.id})` : ""}`.slice(0, 80) : role;
}

const isRole = (auth, ...roles) => !!auth?.isAdmin || (auth?.kind === "staff" && roles.includes(auth.role));

/** Items from the browser → safe list (name, qty, rate, description). */
function cleanItems(raw) {
  if (!Array.isArray(raw) || raw.length === 0) throw new BillError("A bill needs at least one item. To remove everything, cancel the bill.");
  if (raw.length > MAX_LINES) throw new BillError("Too many items on one bill.");
  return raw.map((i) => {
    const itemName = typeof i?.itemName === "string" ? i.itemName.trim().slice(0, 120) : "";
    const quantity = num(i?.quantity);
    const rate = num(i?.rate);
    if (!itemName) throw new BillError("An item has no name.");
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QTY) throw new BillError(`Please check the quantity of "${itemName}".`);
    if (!Number.isFinite(rate) || rate < 0 || rate > MAX_RATE) throw new BillError(`Please check the price of "${itemName}".`);
    return {
      itemName,
      description: typeof i?.description === "string" ? i.description.trim().slice(0, 300) : "",
      quantity,
      rate,
    };
  });
}

/**
 * Prices are checked on the server:
 *   same name as a line we already know (bill / order) → that line's price
 *   a new name → the Menu price (offer price if an offer is running)
 * `known` = [{ itemName, rate }]. `trustUnknown` = keep the sent price if the item is not on the menu
 * (only for bills made offline whose order can't be found any more).
 */
async function priceItems(restaurantId, items, known, trustUnknown = false) {
  const pool = known.map((k) => ({ key: nameKey(k.itemName), rate: Number(k.rate) || 0 }));
  const menuCache = new Map();
  const menuPrice = async (name) => {
    const key = nameKey(name);
    if (menuCache.has(key)) return menuCache.get(key);
    const m = await Menu.findOne({
      restaurantId,
      itemName: mongoose.trusted({ $regex: `^${escapeRx(String(name).trim())}$`, $options: "i" }),
    }).lean();
    const price = m ? offerPrice(m) : null;
    menuCache.set(key, price);
    return price;
  };

  const out = [];
  for (const it of items) {
    const key = nameKey(it.itemName);
    const sameName = pool.filter((p) => p.key === key);
    let rate;
    if (sameName.length) {
      // keep the price the item already had (a same-price line first, if there are two prices)
      rate = (sameName.find((p) => Math.abs(p.rate - it.rate) < 0.005) || sameName[0]).rate;
    } else {
      const price = await menuPrice(it.itemName);
      if (price === null) {
        if (!trustUnknown) throw new BillError(`"${it.itemName}" is not on the menu.`);
        rate = it.rate;
      } else rate = price;
    }
    out.push({ ...it, rate, total: r2(rate * it.quantity) });
  }
  return out;
}

/**
 * Totals — the same maths as the Create Bill screen:
 *   discount (percent OR flat) → taxable → VAT on taxable → + delivery charge (no VAT on it)
 */
function computeTotals({ items, discountMode, discountPercent, discount, vatRate, deliveryCharge }) {
  const subtotal = items.reduce((s, i) => s + i.rate * i.quantity, 0);
  const pct = Math.min(Math.max(num(discountPercent) || 0, 0), 100);
  const flat = Math.min(Math.max(num(discount) || 0, 0), subtotal);
  const usePercent = discountMode === "percent" || (discountMode !== "flat" && !(flat > 0) && pct > 0);
  const discountAmount = usePercent ? (subtotal * pct) / 100 : flat;
  const vat = Math.min(Math.max(num(vatRate) || 0, 0), 100);
  const taxable = Math.max(subtotal - discountAmount, 0);
  const vatCollected = vat > 0 ? (taxable * vat) / 100 : 0;
  const charge = Math.min(Math.max(num(deliveryCharge) || 0, 0), 100000);
  return {
    subtotal: r2(subtotal),
    discountPercent: subtotal > 0 ? r2((discountAmount / subtotal) * 100) : 0,
    discount: r2(discountAmount),
    vatRate: vat,
    taxableAmount: r2(taxable),
    vatCollected: r2(vatCollected),
    deliveryCharge: r2(charge),
    grandTotal: r2(taxable + vatCollected + charge),
  };
}

/** Rider from the Delivery page (only this restaurant's riders). "" / null = no rider. */
async function findRider(restaurantId, riderId) {
  if (riderId === undefined) return undefined; // not sent → leave as it is
  if (!riderId) return { riderId: "", riderName: "", riderPhone: "" };
  if (!mongoose.isValidObjectId(riderId)) throw new BillError("Please choose a rider from the list.");
  const r = await Rider.findOne({ _id: riderId, restaurantId }).select("name phone isActive").lean();
  if (!r) throw new BillError("This rider was not found. Please choose again.");
  return { riderId: String(r._id), riderName: r.name || "", riderPhone: r.phone || "" };
}

/**
 * The order behind a bill gets the same items + amount.
 * Lines the kitchen already has keep their progress. Items ADDED on a bill are not sent to
 * the kitchen (they count as given out) — to cook something new, use Create Order.
 */
async function syncOrderItems(restaurantId, orderId, billItems, extra = {}) {
  if (!orderId || !mongoose.isValidObjectId(orderId)) return null;
  const order = await Order.findOne({ _id: orderId, restaurantId });
  const online = String(order?.tableNumber || "").startsWith(ONLINE_PREFIX) || !!order?.fromOnline;
  if (!order || (online && !extra.allowOnline)) return null;

  const old = (order.items || []).map((l) => KI.normalizeLine(l.toObject ? l.toObject() : l, order.orderStatus));
  const oldQty = new Map();
  const drinks = new Set(); // drinks that skip the kitchen stay that way
  old.forEach((l) => {
    oldQty.set(nameKey(l.itemName), (oldQty.get(nameKey(l.itemName)) || 0) + l.quantity);
    if (l.noKitchen) drinks.add(nameKey(l.itemName));
  });

  const sent = billItems.map((i) => ({ itemName: i.itemName, description: i.description || "", itemPrice: i.rate, quantity: i.quantity }));
  const now = new Date();
  const used = new Map();
  const lines = KI.mergeLines(old, sent, null, now).map((l) => {
    const k = nameKey(l.itemName);
    const before = Math.max((oldQty.get(k) || 0) - (used.get(k) || 0), 0);
    used.set(k, (used.get(k) || 0) + l.quantity);
    if (drinks.has(k)) l = { ...l, noKitchen: true };
    if (l.quantity > before) {
      // new / more than before → already given to the customer, no kitchen ticket
      return { ...l, readyQty: l.quantity, servedQty: l.quantity, cooking: false, readyAt: l.readyAt || now };
    }
    return l;
  });

  order.items = lines;
  order.totalAmount = r2(lines.reduce((s, l) => s + (Number(l.itemPrice) || 0) * l.quantity, 0)); // food only, like Create Order
  if (extra.deliveryCharge !== undefined) order.deliveryCharge = extra.deliveryCharge;
  if (KI.FLOW.includes(order.orderStatus) && lines.length) order.orderStatus = KI.deriveStatus(lines);
  await order.save();
  realtime.emitToRestaurant(restaurantId, "data:changed", { area: "orders", at: Date.now() });
  return order;
}

/**
 * 🛵 Online order: the Delivery page, the rider and the customer's tracking page get the
 * same items and the same amount as the changed bill (so the rider collects the right cash).
 */
async function syncDeliveryOrder(dlv, billItems, totals) {
  const label = (l) => nameKey(l.addons?.length ? `${l.itemName} + ${l.addons.map((a) => a.name).join(", ")}` : l.itemName);
  const old = (dlv.items || []).map((l) => (l.toObject ? l.toObject() : l));
  const used = new Set();
  const lines = [];
  for (const it of billItems) {
    const i = old.findIndex((l, n) => !used.has(n) && label(l) === nameKey(it.itemName));
    if (i >= 0) {
      used.add(i);
      const l = old[i];
      const addonsTotal = (l.addons || []).reduce((s, a) => s + (Number(a.price) || 0), 0);
      lines.push({ ...l, quantity: it.quantity, lineTotal: r2((Number(l.itemPrice) + addonsTotal) * it.quantity) });
    } else {
      const m = await Menu.findOne({
        restaurantId: dlv.restaurantId,
        itemName: mongoose.trusted({ $regex: `^${escapeRx(String(it.itemName).trim())}$`, $options: "i" }),
      }).select("_id").lean();
      lines.push({ menuItemId: m ? String(m._id) : "bill", itemName: it.itemName, itemPrice: it.rate, quantity: it.quantity, addons: [], note: it.description || "", lineTotal: r2(it.rate * it.quantity) });
    }
  }
  dlv.items = lines;
  dlv.deliveryCharge = totals.deliveryCharge;
  dlv.totalAmount = totals.grandTotal; // what the customer pays (after discount, with VAT)
  dlv.subTotal = r2(totals.grandTotal - totals.deliveryCharge);
  await dlv.save();
  const plain = dlv.toObject();
  realtime.emitToRestaurant(plain.restaurantId, "delivery:order", { type: "updated", order: plain });
  realtime.emitToTracking(plain.trackingToken, "delivery:update", require("./deliveryCore").publicOrderView(plain));
  if (plain.riderId && realtime.emitToRider) realtime.emitToRider(plain.riderId, "delivery:assigned", { orderId: String(plain._id), status: plain.status });
}

/** Short summary kept in the bill's change history. */
const snap = (b) => ({
  items: (b.items || []).reduce((s, i) => s + (Number(i.quantity) || 0), 0),
  subtotal: r2(b.subtotal),
  discount: r2(b.discount),
  vat: r2(b.vatCollected),
  deliveryCharge: r2(b.deliveryCharge),
  grandTotal: r2(b.grandTotal),
});

/** What changed, in words, e.g. "Momo 2 → 3 · Coke removed · Tea added (1)". */
function describeChange(before, after) {
  const qty = (list) => {
    const m = new Map();
    list.forEach((i) => m.set(i.itemName, (m.get(i.itemName) || 0) + (Number(i.quantity) || 0)));
    return m;
  };
  const a = qty(before);
  const b = qty(after);
  const parts = [];
  b.forEach((q, name) => {
    if (!a.has(name)) parts.push(`${name} added (${q})`);
    else if (a.get(name) !== q) parts.push(`${name} ${a.get(name)} → ${q}`);
  });
  a.forEach((q, name) => {
    if (!b.has(name)) parts.push(`${name} removed`);
  });
  return parts.join(" · ").slice(0, 500);
}

/**
 * ✏️ Change a Pending / Delivery bill: items, discount, delivery charge, rider.
 * Body: { items, discountMode, discountPercent, discount, deliveryCharge, riderId }
 */
async function editBill(req) {
  const auth = req.auth;
  if (!isRole(auth, "Manager", "Cashier")) throw new BillError("Your role is not allowed to change bills.", 403);
  const id = req.params.id;
  if (!mongoose.isValidObjectId(id)) throw new BillError("Invalid bill.");

  const bill = await Bill.findOne({ _id: id, restaurantId: auth.restaurantId });
  if (!bill) throw new BillError("Bill not found.", 404);
  if (bill.status === "Cancelled") throw new BillError("This bill is cancelled. It can't be changed.", 409);
  if (!UNPAID.includes(bill.paymentMethod)) throw new BillError("This bill is already paid. A paid bill can't be changed — cancel it instead.", 409);
  // 🛵 Online order: it can be changed too, unless the customer already paid online or it was cancelled
  const dlvMatch = /^Delivery (DLV-\d+)$/.exec(String(bill.tableNumber || ""));
  let dlv = null;
  if (dlvMatch) {
    dlv = await DeliveryOrder.findOne({ restaurantId: auth.restaurantId, orderNo: dlvMatch[1] });
    if (dlv && dlv.status === "Cancelled") throw new BillError("This online order is cancelled. It can't be changed.", 409);
    if (dlv && dlv.paymentMethod === "Online" && dlv.paymentStatus === "Paid")
      throw new BillError("The customer already paid online for this order, so it can't be changed. Cancel the bill instead.", 409);
  }

  const body = req.body || {};
  const items = await priceItems(auth.restaurantId, cleanItems(body.items), bill.items || []);
  const totals = computeTotals({
    items,
    discountMode: body.discountMode,
    discountPercent: body.discountPercent,
    discount: body.discount,
    vatRate: bill.vatRate, // VAT rate of the bill never changes
    deliveryCharge: body.deliveryCharge !== undefined ? body.deliveryCharge : bill.deliveryCharge,
  });
  const rider = await findRider(auth.restaurantId, body.riderId);

  const before = snap(bill);
  const change = describeChange(bill.items || [], items);
  const by = await whoIs(auth);
  const oldRider = bill.riderName || "";
  const set = { items, ...totals, editedAt: new Date() };
  if (rider) Object.assign(set, rider);

  const notes = [];
  if (change) notes.push(change);
  if (before.discount !== totals.discount) notes.push(`Discount ${before.discount} → ${totals.discount}`);
  if (before.deliveryCharge !== totals.deliveryCharge) notes.push(`Delivery charge ${before.deliveryCharge} → ${totals.deliveryCharge}`);
  if (rider && rider.riderName !== oldRider) notes.push(rider.riderName ? `Rider: ${rider.riderName}` : "Rider removed");
  if (!notes.length) return { bill, changed: false };

  // Only if nobody changed / paid / cancelled it meanwhile
  const updated = await Bill.findOneAndUpdate(
    { _id: bill._id, restaurantId: auth.restaurantId, status: mongoose.trusted({ $ne: "Cancelled" }), paymentMethod: mongoose.trusted({ $in: UNPAID }), updatedAt: bill.updatedAt },
    {
      $set: {
        ...set,
        // change history (last 50 changes)
        edits: [
          ...(bill.edits || []).map((e) => (e.toObject ? e.toObject() : e)),
          { at: new Date(), by, note: notes.join(" · ").slice(0, 600), before, after: snap({ items, ...totals }) },
        ].slice(-50),
      },
    },
    { new: true, runValidators: true }
  );
  if (!updated) throw new BillError("This bill was just changed or paid by someone else. Please refresh and try again.", 409);

  await syncOrderItems(auth.restaurantId, bill.orderId, items, { deliveryCharge: totals.deliveryCharge, allowOnline: !!dlvMatch });
  if (dlv) await syncDeliveryOrder(dlv, items, totals);
  // 📦 Items changed → correct the stock (old items back, new items out)
  await require("./stockAuto").resyncForBill(bill._id, auth.restaurantId);
  return { bill: updated, changed: true };
}

/** Who may cancel: Manager / Admin any bill · Cashier only bills that are not paid yet. */
function canCancel(auth, bill) {
  if (isRole(auth, "Manager")) return true;
  return isRole(auth, "Cashier") && UNPAID.includes(bill.paymentMethod);
}

/**
 * ❌ Cancel a bill (never deleted — IRD). It gets a credit note number, drops out of every sales
 * report, and stays in Billing & VAT Audit marked "Cancelled". Its order is cancelled too.
 */
async function cancelBill(auth, billId, reasonRaw, { stage = "" } = {}) {
  if (!mongoose.isValidObjectId(billId)) throw new BillError("Invalid bill.");
  const reason = typeof reasonRaw === "string" ? reasonRaw.trim().slice(0, 200) : "";
  if (reason.length < 3) throw new BillError("Please write the reason for cancelling.");

  const current = await Bill.findOne({ _id: billId, restaurantId: auth.restaurantId }).select("paymentMethod status").lean();
  if (!current) throw new BillError("Bill not found.", 404);
  if (current.status === "Cancelled") throw new BillError("This bill is already cancelled.");
  if (!canCancel(auth, current)) throw new BillError("Only a manager can cancel a paid bill.", 403);

  const now = new Date();
  const by = await whoIs(auth);
  // Claim the bill in ONE step, so two clicks can't cancel it twice
  const bill = await Bill.findOneAndUpdate(
    { _id: billId, restaurantId: auth.restaurantId, status: mongoose.trusted({ $ne: "Cancelled" }) },
    {
      $set: {
        status: "Cancelled",
        cancelReason: reason,
        cancelledBy: by,
        cancelledAt: now,
        cancelledDateBS: toBS(now),
        cancelStage: stage || (UNPAID.includes(current.paymentMethod) ? current.paymentMethod : "Paid"),
      },
    },
    { new: true }
  );
  if (!bill) throw new BillError("This bill is already cancelled.");

  bill.creditNoteNo = await nextCreditNoteNumber(auth.restaurantId, now);
  await bill.save();

  // 📦 This bill took drinks / others out of Stock → put them back
  await require("./stockAuto").restoreForBill(bill._id, auth.restaurantId);

  // The order behind it no longer counts as a sale — and leaves Create Bill / the table
  if (bill.orderId && mongoose.isValidObjectId(bill.orderId)) {
    const online = String(bill.tableNumber || "").startsWith(ONLINE_PREFIX);
    await Order.updateOne(
      { _id: bill.orderId, restaurantId: auth.restaurantId },
      { $set: online ? { paymentStatus: "Refunded" } : { paymentStatus: "Refunded", orderStatus: "Cancelled" } }
    );
    realtime.emitToRestaurant(auth.restaurantId, "data:changed", { area: "orders", at: Date.now() });
  }
  return bill;
}

module.exports = { BillError, cleanItems, priceItems, computeTotals, findRider, syncOrderItems, editBill, cancelBill, canCancel, whoIs, isRole, UNPAID };