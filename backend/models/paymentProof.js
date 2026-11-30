const mongoose = require("mongoose");

// =====================================================================
// 📷 PAYMENT SCREENSHOT (proof of an online payment)
//   The customer pays with the QR, then uploads a screenshot BEFORE the
//   order can be placed. The picture is stored in Cloudinary; only its
//   address is kept here. When the order is placed it is linked to it.
// =====================================================================
const paymentProofSchema = new mongoose.Schema(
  {
    // 🔑 Same value as orders.restaurantId (the restaurant's login ID) — every query filters by it
    restaurantId: { type: String, required: true },
    url: { type: String, required: true }, // Cloudinary https address
    publicId: { type: String, default: "" }, // Cloudinary id (to delete it)
    provider: { type: String, default: "" }, // eSewa / Khalti / Fonepay / manual
    amount: { type: Number, default: 0 }, // amount shown on the QR when the screenshot was uploaded

    // Secret the customer's browser gets back — needed to attach this screenshot to an order
    uploadToken: { type: String, required: true },

    // Filled in when the order is placed ("" = not attached to an order yet)
    orderId: { type: String, default: "" },
    orderNo: { type: String, default: "" },
    customerName: { type: String, default: "" },
    customerPhone: { type: String, default: "" },

    uploadedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

paymentProofSchema.index({ restaurantId: 1, uploadedAt: -1 });
paymentProofSchema.index({ restaurantId: 1, orderId: 1 });

module.exports = mongoose.model("PaymentProof", paymentProofSchema);