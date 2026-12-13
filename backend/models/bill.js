const mongoose = require("mongoose");

const billItemSchema = mongoose.Schema({
    itemName: {
        type: String,
        required: true,
    },
    // 📝 Short menu description printed under the item name (optional)
    description: {
        type: String,
        default: "",
    },
    quantity: {
        type: Number,
        required: true,
        min: 1,
        default: 1,
    },
    rate: {
        type: Number,
        required: true,
        default: 0,
    },
    total: {
        type: Number,
        required: true,
    },
}, { _id: false });
const restaurantBillingSchema = mongoose.Schema({
    restaurantName: {
        type: String,
        required: true,
    },
    location: {
        type: String,
    },
    panOrVat: {
        type: String,
    },
        invoiceNo: {
        type: String,
        required: true,
    },
    // 🧾 IRD: official number given by the server (1, 2, 3 ... per fiscal year)
    fiscalYear: { type: String },        // e.g. "2082/83"
    billNumber: { type: Number },        // e.g. 125
    dateBS: { type: String },            // Nepali date, e.g. "2082-06-16"
        clientRef: { type: String },         // temporary number the bill had in the browser (offline bills)
    // 🧾 IRD: a bill is NEVER deleted. A wrong bill is cancelled with a credit note.
    status: { type: String, enum: ["Active", "Cancelled"], default: "Active" },
    // 💰 When the money was actually received. Empty while the bill is Pending / Due / Delivery.
    //    Daily revenue counts a bill on this day (a pending bill paid tomorrow counts tomorrow).
    paidAt: { type: Date, default: null },
    creditNoteNo: { type: String },      // e.g. "CN-2083/84-00001"
    cancelReason: { type: String },
    cancelledBy: { type: String },
    cancelledAt: { type: Date },
    cancelledDateBS: { type: String },
    billTo: {
        type: String, 
        default: "Guest",
    },
    customerPhone: { type: String, default: "" },
    // 🗂️ Name of the Pending Bills tab this bill belongs to (set when a delivery bill is moved
    //    to Pending). The printed bill name (billTo) is never changed (IRD).
    tabName: { type: String, default: "" },
    customerAddress: { type: String, default: "" },
        deliveryCharge: { type: Number, default: 0, min: 0 },
    tableNumber: {
        type: String,
    },
    paymentMethod: {
        type: String,
        enum: ["Cash", "eSewa", "Khalti", "Fonepay", "IMEPay",  "Card", "Due","Pending","Split","Delivery"],
        default: "Cash",
    },
    cashPaidMoney: {
        type: Number,
        default: 0,
    },
    eSewaPaidMoney: {
        type: Number,
        default: 0,
    },
    khaltiPaidMoney: {
        type: Number,
        default: 0,
    },
    fonepayPaidMoney: {
        type: Number,
        default: 0,
    },
    date: {
        type: Date,
        default: Date.now,
    },
    items: {
        type: [billItemSchema],
        required: true,
    },
    subtotal: {
        type: Number,
        required: true,
    },
    discountPercent: {
        type: Number,
        default: 0,
    },
    discount: {
        type: Number,
        default: 0,
    },
    vatRate: {
        type: Number,
        default: 0,
    },
    taxableAmount: {
        type: Number,
    },
    vatCollected: {
        type: Number,
    },
    grandTotal: {
        type: Number,
        required: true,
    },
    restaurantId: {
        type: String,
        required: true,
    },
    orderId: {
        type: String,
    },
        // 🛵 Delivery rider (picked from the Delivery page riders)
    riderId: { type: String, default: "" },
    riderName: { type: String, default: "" },
    riderPhone: { type: String, default: "" },
    // ❌ Where the bill was cancelled: "Create Bill", "Pending", "Delivery" or "Paid"
    cancelStage: { type: String, default: "" },
    // 📦 Auto stock: drinks / others of this bill were taken out of Stock (given back if cancelled)
    stockDeducted: { type: Boolean, default: false },
    stockMoves: { type: [{ _id: false, stockId: String, stockName: String, qty: Number }], default: [] },
    // ✏️ Every change made to the bill before it was paid (who, when, what, old → new total)
    editedAt: { type: Date, default: null },
    edits: {
        type: [{
            _id: false,
            at: { type: Date, default: Date.now },
            by: { type: String, default: "" },
            note: { type: String, default: "" },
            before: { type: Object, default: {} },
            after: { type: Object, default: {} },
        }],
        default: [],
    },
},
{
    timestamps: true,
});

restaurantBillingSchema.index({ restaurantId: 1, createdAt: -1 });
// ⚡ fast loading: unpaid lists, paid-date windows, infinite scroll
restaurantBillingSchema.index({ restaurantId: 1, paymentMethod: 1 });
restaurantBillingSchema.index({ restaurantId: 1, paidAt: -1 });
restaurantBillingSchema.index({ restaurantId: 1, _id: -1 });
// The same bill number can never be used twice in one restaurant's fiscal year
restaurantBillingSchema.index(
    { restaurantId: 1, fiscalYear: 1, billNumber: 1 },
    { unique: true, partialFilterExpression: { billNumber: { $exists: true } } }
);
const Bill = mongoose.model("RestaurantBill", restaurantBillingSchema);
module.exports = Bill;