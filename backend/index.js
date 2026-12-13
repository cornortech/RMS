require("dotenv").config();
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const mongoose = require("mongoose");
const http = require("http"); // 🛵 DELIVERY: needed for Socket.IO
const realtime = require("./utils/realtime"); // 🛵 DELIVERY: live updates

const conectDb = require("./connectDb");
const Menu = require("./models/menu");
const Order = require("./models/createOrder");
const Table = require("./models/table");
const Bill = require("./models/bill");
const Stock = require("./models/stock");
const stockAuto = require("./utils/stockAuto"); // 📦 paid bills take drinks / others out of stock
const RestaurantUser = require("./models/login");
const RestaurantStaff = require("./models/loginStaff");
const { hashPassword, verifyPassword, needsRehash, validateNewPassword } = require("./utils/password");
const { signToken, requireAuth, requireAdmin, requireManager } = require("./utils/auth");
const loyaltyRoutes = require("./routes/loyalty");
const WaiterCall = require("./models/waiterCall");
const QrConfig = require("./models/QrConfig");
const Loyalty = require("./models/loyalty");
const Customer = require("./models/customerName");
const { isExpired, EXPIRED_MESSAGE, daysLeft } = require("./utils/subscription");
const adminOtp = require("./utils/adminOtp"); // 🔐 admin login email code
const { nextBillNumber, nextCreditNoteNumber } = require("./utils/billNumber");
const { toBS } = require("./utils/nepaliDate");
const { deleteImage } = require("./utils/cloudinary");
const RestaurantFeatures = require("./models/restaurantFeatures");
const KI = require("./utils/kitchenItems"); // 🍳 item-level kitchen status
const BE = require("./utils/billEdit"); // ✏️ edit / ❌ cancel bills, 🛵 rider on the bill
const activity = require("./routes/activity"); // 📋 Activity & session log + auto-deactivate

// 🥤 "No beverage in KOT" feature. Returns a function that says if an item is a beverage,
// or null when the feature is OFF. Items are matched to the Menu by name (category "Beverage").
async function beverageChecker(restaurantId) {
    const f = await RestaurantFeatures.findOne({ restaurantId }).lean();
    if (!f?.skipBeverageKot) return null;
    const drinks = await Menu.find({ restaurantId, category: "Beverage" }).select("itemName").lean();
    const names = new Set(drinks.map((d) => String(d.itemName || "").trim().toLowerCase()));
    return (itemName) => names.has(String(itemName || "").split(" + ")[0].trim().toLowerCase());
}


const app = express();
const PORT = process.env.PORT || 5000;

// Neutralises NoSQL-injection such as {"id": {"$ne": null}} in query filters.
mongoose.set("sanitizeFilter", true);

app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(helmet());

// Health check for the app's offline sync, Render and uptime monitors.
// It is placed BEFORE the CORS check so any monitor or website can read it
// (it shows no private data). It also reports whether the database is connected.
app.get("/health", (req, res) => {
    const dbUp = mongoose.connection.readyState === 1;
    res.set("Cache-Control", "no-store");
    res.set("Access-Control-Allow-Origin", "*");
    res.status(dbUp ? 200 : 503).json({
        status: dbUp ? "ok" : "error",
        database: dbUp ? "connected" : "disconnected",
        uptimeSeconds: Math.round(process.uptime()),
    });
});

// Only these websites may call the API from a browser (set ALLOWED_ORIGINS in .env).
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "https://rms-seven-neon.vercel.app,http://localhost:3000")
    .split(",").map((o) => o.trim()).filter(Boolean);

app.use(cors({
    origin(origin, callback) {
        if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
        return callback(new Error("CORS: origin not allowed"));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
    optionsSuccessStatus: 200
}));

app.use(express.json({ limit: "100kb" }));


// ---------- Helpers ----------
const getValue = (val, fallback) => (val !== undefined && val !== null && String(val).trim() !== "") ? val : fallback;

const COMBO_CATEGORY = "Combo"; // menu items in this category are combos

const parseNum = (val, fallback = 0) => {
    const parsed = Number(val);
    return isNaN(parsed) ? fallback : parsed;
};

// Only accept real strings from the browser (blocks object/array tricks).
const str = (v) => (typeof v === "string" ? v.trim() : "");








// ==========================
// SAVED CUSTOMERS (name + phone + address) — all optional except name
// 🔒 Login required. The restaurant ALWAYS comes from the login token,
//    so one restaurant can never see or change another's customers.
// ==========================
const cleanText = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const cleanPhone = (v) => (typeof v === "string" ? v.replace(/[^0-9+\-\s]/g, "").trim().slice(0, 20) : "");
// 💳 "Paid when ordered" — only these values are allowed, anything else = "" (Not paid)
const PAID_VIA = ["Cash", "eSewa", "Khalti", "Fonepay"];
const cleanPaidVia = (v) => (PAID_VIA.includes(v) ? v : "");
// 💰 Bills with these methods are NOT paid yet → not counted in revenue until paid
const UNPAID_METHODS = ["Pending", "Due", "Delivery"];
const isPaidMethod = (m) => !!m && !UNPAID_METHODS.includes(m);
const { activeOffer, offerPrice } = require("./utils/offer"); // 🏷️ item offers
const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");


// Last 10 digits of a phone ("+977 98-1234 5678" → "9812345678")
const phoneKey = (p) => String(p || "").replace(/\D/g, "").slice(-10);
// Finds a saved phone even if it was typed with spaces, dashes or +977
const phoneRegex = (key) => mongoose.trusted({ $regex: `${key.split("").join("\\D*")}$` });

// 1. SAVE: name and/or phone is needed.
//    • Same name already saved      → update its phone/address
//    • Only phone (no name)          → find by phone, update address (or create)
//    • Name + phone of a phone-only customer → that customer gets the name
app.post("/api/customers", requireAuth, async (req, res) => {
    try {
        const restaurantId = req.auth.restaurantId;
        const customerName = cleanText(req.body?.customerName, 80);
        const customerPhone = cleanPhone(req.body?.customerPhone);
        const customerAddress = cleanText(req.body?.customerAddress, 200);
        const key = phoneKey(customerPhone);
        const hasPhone = key.length >= 7;
        if (!customerName && !hasPhone) {
            return res.status(400).json({ success: false, message: "Customer name or phone number is required." });
        }

        const update = {};
        if (customerPhone) update.customerPhone = customerPhone;
        if (customerAddress) update.customerAddress = customerAddress;

        let existing = null;
        if (customerName) {
            existing = await Customer.findOne({
                restaurantId,
                customerName: mongoose.trusted({ $regex: `^${escapeRx(customerName)}$`, $options: "i" }),
            });
            // No customer with this name yet → maybe this phone was saved before without a name
            if (!existing && hasPhone) {
                existing = await Customer.findOne({ restaurantId, customerName: "", customerPhone: phoneRegex(key) });
                if (existing) update.customerName = customerName;
            }
        } else {
            // Phone only → newest customer with this phone (named or not)
            existing = await Customer.findOne({ restaurantId, customerPhone: phoneRegex(key) }).sort({ updatedAt: -1 });
            delete update.customerPhone; // keep their saved phone format
        }

        const saved = existing && Object.keys(update).length === 0
            ? existing
            : existing
            ? await Customer.findOneAndUpdate({ _id: existing._id, restaurantId }, { $set: update }, { new: true })
            : await Customer.create({ restaurantId, customerName, customerPhone, customerAddress });
        return res.status(201).json({ success: true, message: "Customer saved", data: saved });
    } catch (error) {
        console.error("🔴 CUSTOMER SAVE:", error);
        return res.status(500).json({ success: false, message: "Could not save customer." });
    }
});

// 2. LIST: this restaurant's customers (newest first). The :restaurantId in the link is ignored.
app.get("/api/customers/:restaurantId", requireAuth, async (req, res) => {
    try {
        const customers = await Customer.find({ restaurantId: req.auth.restaurantId })
            .select("restaurantId customerName customerPhone customerAddress createdAt")
            .sort({ updatedAt: -1 })
            .limit(2000)
            .lean();
        return res.status(200).json({ success: true, count: customers.length, data: customers });
    } catch (error) {
        console.error("🔴 CUSTOMER LIST:", error);
        return res.status(500).json({ success: false, message: "Could not load customers." });
    }
});

// 3. UPDATE: change name / phone / address (only this restaurant's customer)
app.put("/api/customers/:id", requireAuth, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid id." });
        const update = {};
        if (req.body?.customerName !== undefined) {
            const n = cleanText(req.body.customerName, 80);
            if (!n) return res.status(400).json({ success: false, message: "Customer name cannot be empty." });
            update.customerName = n;
        }
        if (req.body?.customerPhone !== undefined) update.customerPhone = cleanPhone(req.body.customerPhone);
        if (req.body?.customerAddress !== undefined) update.customerAddress = cleanText(req.body.customerAddress, 200);

        const updated = await Customer.findOneAndUpdate(
            { _id: req.params.id, restaurantId: req.auth.restaurantId },
            { $set: update },
            { new: true, runValidators: true }
        );
        if (!updated) return res.status(404).json({ success: false, message: "Customer not found." });
        return res.status(200).json({ success: true, message: "Customer updated", data: updated });
    } catch (error) {
        console.error("🔴 CUSTOMER UPDATE:", error);
        return res.status(500).json({ success: false, message: "Could not update customer." });
    }
});

// 4. DELETE (only this restaurant's customer)
app.delete("/api/customers/:id", requireAuth, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid id." });
        const deleted = await Customer.findOneAndDelete({ _id: req.params.id, restaurantId: req.auth.restaurantId });
        if (!deleted) return res.status(404).json({ success: false, message: "Customer not found." });
        return res.status(200).json({ success: true, message: "Customer deleted" });
    } catch (error) {
        console.error("🔴 CUSTOMER DELETE:", error);
        return res.status(500).json({ success: false, message: "Could not delete customer." });
    }
});





// ==========================================
// ⏱️ RESTAURANT SUBSCRIPTION TIME (self-service, read-only)
// ==========================================

// Deducts one day for every full calendar day since the last sync, saves it,
// and returns the restaurant with an up-to-date remainingTime. No cron job
// needed — this runs lazily, the moment anyone asks for the time left.
const syncRemainingTime = async (restaurant) => {
    const now = new Date();
    const last = restaurant.lastTimeSync || restaurant.createdAt || now;
    const msPerDay = 24 * 60 * 60 * 1000;
    const daysPassed = Math.floor((now.getTime() - new Date(last).getTime()) / msPerDay);

    if (daysPassed > 0) {
        const currentRemaining = restaurant.remainingTime ?? restaurant.totalTime ?? 0;
        restaurant.remainingTime = Math.max(0, currentRemaining - daysPassed);
        restaurant.lastTimeSync = new Date(new Date(last).getTime() + daysPassed * msPerDay);
        await restaurant.save();
    }
    return restaurant;
};

// ==========================================
// PUBLIC ROUTES (no token needed)
// ==========================================


// Fingerprint machines send their scans here (no login - they are checked by serial number)
app.use("/iclock", require("./routes/iclock"));

// 10 FAILED attempts per IP per 15 min. Successful logins are not counted.
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: "Too many login attempts. Please wait 15 minutes and try again." }
});

const publicUser = (r) => ({
    _id: r._id,
    id: r.id,
    restaurantName: r.restaurantName,
    phone: r.phone,
    email: r.email,
    location: r.location,
    PanOrVat: r.PanOrVat,
    isActive: r.isActive,
    isAdmin: r.isAdmin,
    deactivatedReason: r.deactivatedReason || null, // "subscription" = days finished (automatic)
    totalTime: r.totalTime,
    // Real days left, worked out from today's date (not the old saved number)
    remainingTime: Number.isFinite(daysLeft(r)) ? Math.max(0, daysLeft(r)) : r.remainingTime,
});

app.post("/api/auth/login", loginLimiter, async (req, res) => {
    try {
        const restaurantName = str(req.body?.restaurantName);
        const id = str(req.body?.id);
        const password = typeof req.body?.password === "string" ? req.body.password : "";

        if (!restaurantName || !id || !password) {
            return res.status(400).json({ success: false, message: "Restaurant name, ID and password are required." });
        }

        // One vague message for every failure, so attackers can't learn which part was wrong.
        const fail = () => res.status(401).json({ success: false, message: "Invalid restaurant name, ID or password." });

        const restaurant = await RestaurantUser.findOne({ id }).select("+password");
        if (!restaurant) {
            await activity.logEvent(req, { id, restaurantName }, "login-failed", "Unknown login ID");
            return fail();
        }
        if (String(restaurant.restaurantName || "").trim().toLowerCase() !== restaurantName.toLowerCase()) {
            await activity.logEvent(req, restaurant, "login-failed", `Wrong restaurant name typed: "${restaurantName.slice(0, 60)}"`);
            return fail();
        }
        if (!(await verifyPassword(password, restaurant.password))) {
            await activity.logEvent(req, restaurant, "login-failed", "Wrong password");
            return fail();
        }

        // ⏳ Subscription days finished → deactivate automatically
        if (restaurant.isActive && !restaurant.isAdmin && activity.autoDeactivateOn() && daysLeft(restaurant) <= 0) {
            await activity.deactivateForSubscription(restaurant, req);
            restaurant.isActive = false;
            restaurant.deactivatedReason = "subscription";
        }

        if (!restaurant.isActive) {
            const bySubscription = restaurant.deactivatedReason === "subscription";
            await activity.logEvent(req, restaurant, bySubscription ? "blocked-expired" : "blocked-deactivated", "Tried to log in");
            return res.status(403).json(
                bySubscription
                    ? { success: false, code: "SUBSCRIPTION_EXPIRED", message: EXPIRED_MESSAGE }
                    : { success: false, message: "Account is deactivated. Contact Admin." }
            );
        }
        if (isExpired(restaurant)) {
            await activity.logEvent(req, restaurant, "blocked-expired", "Tried to log in");
            return res.status(403).json({ success: false, code: "SUBSCRIPTION_EXPIRED", message: EXPIRED_MESSAGE });
        }
        // Upgrade an old plain-text password to a secure hash on the first successful login.
        if (needsRehash(restaurant.password)) {
            restaurant.password = await hashPassword(password);
            await restaurant.save();
        }

        // 🔐 Admin: password is not enough — a code is emailed, and the token is given only after the code
        // 🚨 Emergency switch: ADMIN_OTP_OFF=true on Render skips the code (only if email is broken). Turn it off again after!
        if (restaurant.isAdmin && process.env.ADMIN_OTP_OFF === "true") {
            console.warn("⚠️ ADMIN LOGIN WITHOUT EMAIL CODE — ADMIN_OTP_OFF is true. Remove it as soon as email works again.");
        }
        if (restaurant.isAdmin && process.env.ADMIN_OTP_OFF !== "true") {
            try {
                const otp = await adminOtp.startAdminOtp(restaurant);
                return res.status(200).json({
                    success: true,
                    otpRequired: true,
                    message: otp.reused
                        ? `A code was already sent to ${otp.sentTo} — use the latest email. It works for ${otp.expiresIn} more seconds.`
                        : `We sent a 6-digit code to ${otp.sentTo}. It expires in 1 minute.`,
                    ...otp,
                });
            } catch (e) {
                return res.status(e.status || 500).json({ success: false, message: e.message || "Could not start admin login." });
            }
        }

        const token = signToken({ kind: "restaurant", uid: String(restaurant._id) });
        await activity.logEvent(req, restaurant, "login", "Restaurant login");
        return res.status(200).json({
            success: true,
            message: "Login successful!",
            token,
            user: publicUser(restaurant)
        });
    } catch (error) {
        console.error("🔴 LOGIN ERROR:", error);
        return res.status(500).json({ success: false, message: "Server error during login." });
    }
});

// ==========================================
// 🔐 ADMIN LOGIN — CHECK THE EMAIL CODE
//   POST /api/auth/admin-otp/verify  { challengeId, code }
//   POST /api/auth/admin-otp/resend  { challengeId }   (only after the old code expired)
// ==========================================
const validChallenge = (v) => typeof v === "string" && /^[a-f0-9]{48}$/.test(v);

app.post("/api/auth/admin-otp/verify", loginLimiter, async (req, res) => {
    try {
        const challengeId = req.body?.challengeId;
        const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
        if (!validChallenge(challengeId) || !/^\d{6}$/.test(code)) {
            return res.status(400).json({ success: false, code: "OTP_BAD_INPUT", message: "Please enter the 6-digit code." });
        }

        // Count this try FIRST (in one step), so many fast guesses can't get around the limit
        const ch = await adminOtp.AdminOtp.findOneAndUpdate(
            { challengeId, attempts: mongoose.trusted({ $lt: adminOtp.MAX_ATTEMPTS }) },
            { $inc: { attempts: 1 } },
            { new: true }
        );
        if (!ch) {
            await adminOtp.AdminOtp.deleteOne({ challengeId });
            return res.status(401).json({ success: false, code: "OTP_RESTART", message: "This login is no longer valid. Please log in again." });
        }

        // ⏱️ Expired codes never work — even if the number is right
        if (ch.expiresAt.getTime() <= Date.now()) {
            return res.status(400).json({ success: false, code: "OTP_EXPIRED", message: "This code has expired. Please send a new code." });
        }

        if (!adminOtp.sameHash(adminOtp.hashCode(challengeId, code), ch.codeHash)) {
            const left = adminOtp.MAX_ATTEMPTS - ch.attempts;
            if (left <= 0) {
                await adminOtp.AdminOtp.deleteOne({ challengeId });
                return res.status(401).json({ success: false, code: "OTP_RESTART", message: "Too many wrong codes. Please log in again." });
            }
            return res.status(400).json({ success: false, code: "OTP_WRONG", message: `Wrong code. ${left} ${left === 1 ? "try" : "tries"} left.` });
        }

        // ✅ Correct: the code can never be used again
        await adminOtp.AdminOtp.deleteOne({ challengeId });

        const user = await RestaurantUser.findById(ch.userId);
        if (!user || !user.isAdmin || !user.isActive) {
            return res.status(401).json({ success: false, code: "OTP_RESTART", message: "Account not available. Please log in again." });
        }

        const token = signToken({ kind: "restaurant", uid: String(user._id) });
        await activity.logEvent(req, user, "login", "Admin login (email code)");
        return res.status(200).json({ success: true, message: "Login successful!", token, user: publicUser(user) });
    } catch (error) {
        console.error("🔴 ADMIN OTP VERIFY:", error);
        return res.status(500).json({ success: false, message: "Server error while checking the code." });
    }
});

app.post("/api/auth/admin-otp/resend", loginLimiter, async (req, res) => {
    try {
        const challengeId = req.body?.challengeId;
        if (!validChallenge(challengeId)) {
            return res.status(400).json({ success: false, code: "OTP_RESTART", message: "Please log in again." });
        }
        const ch = await adminOtp.AdminOtp.findOne({ challengeId });
        if (!ch || Date.now() - ch.createdAt.getTime() > adminOtp.LOGIN_WINDOW_MS || ch.resends >= adminOtp.MAX_RESENDS) {
            if (ch) await adminOtp.AdminOtp.deleteOne({ challengeId });
            return res.status(401).json({ success: false, code: "OTP_RESTART", message: "This login is no longer valid. Please log in again." });
        }
        // Only after the old code has expired
        const waitMs = ch.expiresAt.getTime() - Date.now();
        if (waitMs > 0) {
            return res.status(429).json({ success: false, code: "OTP_WAIT", message: `Please wait ${Math.ceil(waitMs / 1000)} seconds before asking for a new code.` });
        }

        const code = adminOtp.newCode();
        ch.codeHash = adminOtp.hashCode(challengeId, code); // the old code stops working
        ch.expiresAt = new Date(Date.now() + adminOtp.CODE_TTL_MS);
        ch.attempts = 0;
        ch.resends += 1;
        await ch.save();

        try {
            await adminOtp.sendCodeEmail(code);
        } catch (e) {
            console.error("🔴 ADMIN OTP RESEND EMAIL:", e.message);
            ch.expiresAt = new Date(); // nothing was sent → allow trying again straight away
            await ch.save();
            return res.status(502).json({ success: false, message: "Could not send the email. Please try again." });
        }

        return res.status(200).json({
            success: true,
            message: `New code sent to ${adminOtp.maskEmail(process.env.ADMIN_OTP_EMAIL)}.`,
            expiresIn: adminOtp.CODE_TTL_MS / 1000,
            sentTo: adminOtp.maskEmail(process.env.ADMIN_OTP_EMAIL),
        });
    } catch (error) {
        console.error("🔴 ADMIN OTP RESEND:", error);
        return res.status(500).json({ success: false, message: "Server error while sending a new code." });
    }
});

// ==========================================
// 🔒 EVERYTHING BELOW THIS LINE NEEDS A VALID TOKEN
// ==========================================

// 🛵 DELIVERY: customer website + rider app (no restaurant login needed)
app.use("/api/online", require("./routes/deliveryOnline"));
app.use("/api/rider-app", require("./routes/riderApp"));

app.use("/api/public", require("./routes/publicMenu"));
app.use("/api", requireAuth);
app.use("/api", require("./utils/idempotency"));
app.use("/api", require("./utils/liveSync")); // 🔄 tell open screens what changed (no F5 needed)

// 📋 Activity log: the app says "open / still open / closed" here, the Super Admin reads the log
app.use("/api/activity", activity.sessionRouter);
app.use("/api/admin/activity", requireAdmin, activity.adminRouter);

app.post("/api/auth/verify", requireAuth, async (req, res) => {
    try {
        const restaurant = await RestaurantUser.findById(req.auth.uid);
        if (!restaurant) {
            return res.status(401).json({ success: false, message: "Invalid token" });
        }
        return res.json({ success: true, user: publicUser(restaurant) });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Server error." });
    }
});

app.post("/api/staff/login", loginLimiter, async (req, res) => {
    try {
        const id = str(req.body?.id);
        const password = typeof req.body?.password === "string" ? req.body.password : "";

        if (!id || !password) {
            return res.status(400).json({ success: false, message: "Staff ID and password are required." });
        }

        // This computer is already logged in as a restaurant.
        // Only THAT restaurant's staff can sign in here.
        const restaurantName = req.auth.restaurantName;

        const staff = await RestaurantStaff.findOne({ id, restaurantName })
            .collation({ locale: "en", strength: 2 })
            .select("+password");

        const thisRestaurant = { _id: req.auth.uid, id: req.auth.restaurantId, restaurantName };
        if (!staff || !(await verifyPassword(password, staff.password))) {
            await activity.logEvent(req, thisRestaurant, "login-failed", `Staff login failed (ID "${id.slice(0, 40)}")`);
            return res.status(401).json({ success: false, message: "Invalid staff ID or password." });
        }
        if (staff.isActive === false) {
            return res.status(403).json({ success: false, message: "Your account is deactivated. Only active staff can log in." });
        }

        if (needsRehash(staff.password)) {
            staff.password = await hashPassword(password);
            await staff.save();
        }

        await activity.logEvent(req, thisRestaurant, "staff-login", `${staff.staffName || staff.id} (${staff.role})`);

        // uid = the restaurant from the current session, never looked up by name
        const token = signToken({ kind: "staff", uid: req.auth.uid, sid: String(staff._id) });

        return res.json({
            success: true,
            token,
            user: { id: staff.id, staffName: staff.staffName, role: staff.role, restaurantName: req.auth.restaurantName },
        });
    } catch (error) {
        console.error("🔴 STAFF LOGIN ERROR:", error);
        return res.status(500).json({ success: false, message: "Server error during staff login." });
    }
});

// Every write is forced to belong to the logged-in restaurant,
// even if someone edits the request in the browser.
app.use(["/api/menu", "/api/orders", "/api/tables", "/api/bills", "/api/stocks"], (req, res, next) => {
    if (["POST", "PUT", "PATCH"].includes(req.method) && req.body && typeof req.body === "object") {
        req.body.restaurantId = req.auth.restaurantId;
    }
    next();
});

// For /something/:id routes, make sure that record belongs to this restaurant.
const ownsDoc = (Model) => async (req, res, next) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ success: false, message: "Invalid id." });
        }
        const doc = await Model.findById(req.params.id).select("restaurantId").lean();
        if (!doc || doc.restaurantId !== req.auth.restaurantId) {
            return res.status(404).json({ success: false, message: "Not found." });
        }
        next();
    } catch (err) {
        next(err);
    }
};
app.use("/api/menu/:id", ownsDoc(Menu));
app.use("/api/orders/:id", ownsDoc(Order));
app.use("/api/tables/:id", ownsDoc(Table));
app.use("/api/bills/:id", ownsDoc(Bill));
app.use("/api/stocks/:id", ownsDoc(Stock));


// Server-side role checks (the sidebar hides pages, this enforces it)
const allowRoles = (...roles) => (req, res, next) =>
    req.auth?.isAdmin || (req.auth?.kind === "staff" && roles.includes(req.auth.role))
        ? next()
        : res.status(403).json({ success: false, message: "Your role is not allowed to do this." });

const guard = (path, rules) =>
    app.use(path, (req, res, next) => (rules[req.method] ? allowRoles(...rules[req.method])(req, res, next) : next()));

const M = "Manager", W = "Waiter", K = "Kitchen Staff", C = "Cashier";

guard("/api/menu",   { POST: [M], PUT: [M], DELETE: [M] });
guard("/api/orders", { POST: [M, W], PUT: [M, W, K, C], PATCH: [M, W, K, C], DELETE: [M] });
guard("/api/bills",  { POST: [M, C], PUT: [M, C], PATCH: [M, C] });
guard("/api/tables", { POST: [M, C], PUT: [M, W, C], DELETE: [M] });
guard("/api/stocks", { POST: [M, K, C], PUT: [M, K, C], DELETE: [M] });
guard("/api/loyalty", { POST: [M, C], PUT: [M, C], PATCH: [M, C], DELETE: [M] });



app.use("/api/loyalty", requireAuth, loyaltyRoutes);
app.use('/api/qr', requireAuth, require('./routes/qr'));
app.use("/api/features", require("./routes/features")); // ⚙️ Settings → Features (on/off switches)
app.use("/api/menu", require("./routes/menuImage")); // 📷 menu photos (Cloudinary)

app.use("/api/table-qr", require("./routes/tableQr"));
app.use("/api/notifications", require("./routes/notifications"));
app.use("/api/delivery", require("./routes/delivery")); // 🛵 DELIVERY: staff/admin pages
app.use("/api/attendance", requireManager, require("./routes/attendance")); // 🖐️ ATTENDANCE: Manager / Admin only
app.use("/api/menu-offers", requireManager, require("./routes/menuOffers")); // 🏷️ SLOW ITEMS + OFFERS: Manager / Admin only
app.use("/api/food-cost", require("./routes/foodCost")); // 🍳 FOOD PREPARATION COST: Manager / Kitchen Staff / Cashier




// ==========================================
// Menu
// ==========================================
const sanitizeComboItems = (items) =>
    Array.isArray(items)
        ? items
              .filter((c) => c && c.menuItemId)
              .map((c) => ({
                  menuItemId: String(c.menuItemId),
                  itemName: String(c.itemName || "").trim(),
                  quantity: Math.max(1, parseInt(c.quantity, 10) || 1),
                  price: parseNum(c.price || 0),
              }))
        : [];

// A combo must contain at least 2 items in total (e.g. 1 Momo + 1 Coke, or 2 Momo)
const comboItemCount = (items) => items.reduce((sum, c) => sum + (c.quantity || 0), 0);

// ==========================================
// POST: Create a New Menu Item (regular item or combo)
// ==========================================
app.post("/api/menu", async (req, res) => {
    try {
        const formData = req.body;

        const category = getValue(formData.category, "Uncategorized");
        const isCombo =
            formData.isCombo !== undefined ? Boolean(formData.isCombo) : category === COMBO_CATEGORY;
        const comboItems = isCombo ? sanitizeComboItems(formData.comboItems) : [];

        if (isCombo && comboItemCount(comboItems) < 2) {
            return res.status(400).json({
                success: false,
                message: "A combo needs at least 2 items.",
            });
        }

        const newMenuItem = await Menu.create({
            itemName: getValue(formData.itemName, "Unknown Dish"),
            description: getValue(formData.description, "No description provided"),
            category,
            price: parseNum(getValue(formData.price, 0)),
            status: getValue(formData.status, "Available"),
            skuBarcodeReference: getValue(formData.skuBarcodeReference, ""),
            restaurantId: getValue(formData.restaurantId, ""),
            isCombo,
            comboItems,
        });

        return res.status(201).json({
            success: true,
            message: isCombo ? "Combo created successfully!" : "Menu item added successfully!",
            data: newMenuItem,
        });
    } catch (error) {
        console.error("🔴 DATABASE WRITE CRASH:", error);

        if (error.code === 11000) {
            const duplicateField = Object.keys(error.keyValue)[0];
            return res.status(400).json({
                success: false,
                message: `A menu item with this ${duplicateField} ("${error.keyValue[duplicateField]}") already exists! Please use a unique value.`,
            });
        }

        return res.status(500).json({
            success: false,
            message: "Failed to save menu item to database.",
            error: process.env.NODE_ENV === "production" ? undefined : error.message,
        });
    }
});

// ==========================================
// GET: Fetch All Menu Items (compatible with all existing pages)
// ==========================================
app.get("/api/menu", async (req, res) => {
    try {
        // Works with or without auth middleware
        const restaurantId =
            (req.auth && req.auth.restaurantId) || req.query.restaurantId || "";
        const filter = restaurantId ? { restaurantId: String(restaurantId) } : {};

        // .lean() returns plain objects, so old/odd combo data can't crash Mongoose
        const dbItems = await Menu.find(filter).sort({ createdAt: -1 }).lean();

        const items = dbItems.map((item) => {
            // Keep only valid combo lines; ignore anything saved in an old format
            const comboItems = Array.isArray(item.comboItems)
                ? item.comboItems
                      .filter((c) => c && typeof c === "object" && c.menuItemId)
                      .map((c) => ({
                          menuItemId: String(c.menuItemId),
                          itemName: String(c.itemName || ""),
                          quantity: Number(c.quantity) || 1,
                          price: Number(c.price) || 0,
                      }))
                : [];

            return {
                id: item._id,
                _id: item._id,
                itemName: item.itemName,
                description: item.description,
                category: item.category,
                // 🏷️ price = what to charge NOW (offer price while an offer runs). basePrice = normal price.
                price: offerPrice(item),
                basePrice: item.price,
                offer: activeOffer(item),
                status: item.status,
                skuBarcodeReference: item.skuBarcodeReference || "",
                imageUrl: item.imageUrl || "",
                restaurantId: item.restaurantId,
                isCombo: Boolean(item.isCombo) || item.category === "Combo",
                comboItems,
                createdAt: item.createdAt || new Date().toISOString(),
            };
        });

        return res.status(200).json({ success: true, count: items.length, data: items });
    } catch (error) {
        console.error("🔴 Backend fetch failed:", error);
        return res.status(500).json({
            success: false,
            message: "Error fetching menu data.",
                        error: process.env.NODE_ENV === "production" ? undefined : error.message,
        });
    }
});

// ==========================================
// PUT: Update an Existing Menu Item by ID
// Only the fields that are sent get changed, so a page that doesn't know
// about combos can never wipe a combo's contents.
// ==========================================
app.put("/api/menu/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const updateData = req.body;
        const updatedFields = {};

        if (updateData.itemName !== undefined) updatedFields.itemName = getValue(updateData.itemName, "Unknown Dish");
        if (updateData.description !== undefined) updatedFields.description = getValue(updateData.description, "No description provided");
        if (updateData.category !== undefined) updatedFields.category = getValue(updateData.category, "Uncategorized");
        if (updateData.price !== undefined) updatedFields.price = parseNum(getValue(updateData.price, 0));
        if (updateData.status !== undefined) updatedFields.status = getValue(updateData.status, "Available");
        if (updateData.skuBarcodeReference !== undefined) updatedFields.skuBarcodeReference = getValue(updateData.skuBarcodeReference, "");
        if (updateData.restaurantId) updatedFields.restaurantId = String(updateData.restaurantId);

        // Combo flag: explicit value wins; otherwise follow the category if it was sent
        if (updateData.isCombo !== undefined) {
            updatedFields.isCombo = Boolean(updateData.isCombo);
        } else if (updateData.category !== undefined) {
            updatedFields.isCombo = updateData.category === COMBO_CATEGORY;
        }

        // Combo contents: only touched when the request actually sends them
        if (Array.isArray(updateData.comboItems)) {
            updatedFields.comboItems = sanitizeComboItems(updateData.comboItems);
        }

        // Turning an item into a regular item clears its combo contents
        if (updatedFields.isCombo === false) {
            updatedFields.comboItems = [];
        }

        // A combo being saved with new contents still needs at least 2 items
        if (updatedFields.isCombo === true && updatedFields.comboItems && comboItemCount(updatedFields.comboItems) < 2) {
            return res.status(400).json({
                success: false,
                message: "A combo needs at least 2 items.",
            });
        }

        if (Object.keys(updatedFields).length === 0) {
            return res.status(400).json({ success: false, message: "Nothing to update." });
        }

        const updatedItem = await Menu.findByIdAndUpdate(
            id,
            { $set: updatedFields },
            { new: true, runValidators: true }
        );

        if (!updatedItem) {
            return res.status(404).json({ success: false, message: "Menu item not found." });
        }

        return res.status(200).json({
            success: true,
            message: "Menu item updated successfully!",
            data: updatedItem,
        });
    } catch (error) {
        console.error("🔴 Backend update failed:", error);

        if (error.code === 11000) {
            const duplicateField = Object.keys(error.keyValue)[0];
            return res.status(400).json({
                success: false,
                message: `Update rejected! Another item already uses this ${duplicateField}.`,
            });
        }

        return res.status(500).json({
            success: false,
            message: "Error updating menu entry.",
            error: process.env.NODE_ENV === "production" ? undefined : error.message,
        });
    }
});

// ==========================================
// DELETE: Remove a Menu Item by ID
// ==========================================
app.delete("/api/menu/:id", async (req, res) => {
    try {
        const { id } = req.params;

        const deletedItem = await Menu.findByIdAndDelete(id);

        if (!deletedItem) {
            return res.status(404).json({ success: false, message: "Menu item not found." });
        }

                deleteImage(deletedItem.imagePublicId); // 📷 remove its photo from Cloudinary too

        // Tell the caller which combos still reference this item (the UI shows them as "removed")
        const affectedCombos = await Menu.find(
            { isCombo: true, "comboItems.menuItemId": String(id) },
            { itemName: 1 }
        ).lean();

        return res.status(200).json({
            success: true,
            message: "Menu item deleted successfully!",
            deletedItemId: id,
            affectedCombos: affectedCombos.map((c) => ({ _id: c._id, itemName: c.itemName })),
        });
    } catch (error) {
        console.error("🔴 Backend deletion failed:", error);
        return res.status(500).json({ success: false, message: "Error deleting menu entry." });
    }
});

// ==========================================
// Order
// ==========================================

app.post("/api/orders", requireAuth, async (req, res) => {
    try {
        const formData = req.body;
        const restaurantId = req.auth.restaurantId; // Securely enforced from session

        // Save the staff "id" (e.g. "111"), NOT the _id.
        // 1) Use the id from the login token if auth.js provides it.
        // 2) Otherwise use the id the browser sent from localStorage,
        //    but only if that staff member exists in THIS restaurant.
        let staffId = req.auth.staffLoginId || null;
        if (!staffId) {
            const sentId = String(formData.staffId || "").trim();
            if (sentId) {
                const exists = await RestaurantStaff.exists({
                    restaurantName: req.auth.restaurantName,
                    id: sentId
                });
                if (exists) staffId = sentId;
            }
        }

        // 🥤 Only drinks + feature ON → no kitchen ticket: goes straight to Create Bill
        const isBeverage = await beverageChecker(restaurantId);
        // 🍳 each item keeps its own kitchen progress (drinks that skip the kitchen are ready at once)
        const orderItems = (formData.items || []).map((i) => KI.newLine(i, isBeverage));
        const onlyDrinks = !!isBeverage && orderItems.length > 0 && orderItems.every((i) => isBeverage(i.itemName));
        if (onlyDrinks) orderItems.forEach((l) => { l.readyQty = l.quantity; l.servedQty = l.quantity; });

        const newOrder = await Order.create({
            restaurantId: restaurantId,
            staffId: staffId,   // the staff "id" like "111"
            customerName: getValue(formData.customerName, "Guest"),
            customerPhone: cleanPhone(formData.customerPhone),
            customerAddress: cleanText(formData.customerAddress, 200),
            deliveryCharge: Math.min(Math.max(parseNum(getValue(formData.deliveryCharge, 0)), 0), 100000),
            paidVia: cleanPaidVia(formData.paidVia),
            tableNumber: getValue(formData.tableNumber, "N/A"),
            orderNote: getValue(formData.orderNote, ""),
            items: orderItems,
            totalAmount: parseNum(getValue(formData.totalAmount, 0)),
            orderStatus: onlyDrinks ? "Served" : getValue(formData.orderStatus, "Pending"),
            autoServed: onlyDrinks,
            paymentStatus: getValue(formData.paymentStatus, "Unpaid")
        });
        
        // Kitchen pop-up (only shown when "Kitchen order notifications" is ON in Settings)
        if (!onlyDrinks) {
            realtime.emitToRestaurant(restaurantId, "kitchen:order", {
                id: String(newOrder._id),
                tableNumber: newOrder.tableNumber,
                itemCount: orderItems.reduce((sum, i) => sum + i.quantity, 0),
            });
        }

        return res.status(201).json({
            success: true,
            message: "Order created successfully!",
            data: newOrder
        });

    } catch (error) {
        console.error("🔴 DATABASE WRITE CRASH:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to save order to database.",
            error: process.env.NODE_ENV === "production" ? undefined : error.message
        });
    }
});

app.get("/api/orders", requireAuth, async (req, res) => {
    try {
        const restaurantId = req.auth.restaurantId;
        const filter = req.auth.isAdmin ? {} : { restaurantId };

        // ⚡ FAST LOADING (all optional — without them the full list is sent like before)
        //   ?active=1 → only orders still open (not paid / refunded / cancelled) + any changed in the last 24 hours
        //   ?status=Pending|Preparing|...  ?search=text (name, table or 4-letter ticket)
        //   ?limit=20&before=<last order id> → a few at a time (infinite scroll)
        //   ?counts=1 → also send the numbers for the Orders page cards and tabs
        const q = req.query;
        const scope = { ...filter };
        if (q.active === "1") {
            filter.$or = [
                { paymentStatus: mongoose.trusted({ $nin: ["Paid", "Refunded"] }), orderStatus: mongoose.trusted({ $ne: "Cancelled" }) },
                { updatedAt: mongoose.trusted({ $gte: new Date(Date.now() - 24 * 3600000) }) },
            ];
        }
        const STATUSES = ["Pending", "Served", "Preparing", "Ready", "Completed", "Cancelled"];
        if (STATUSES.includes(q.status)) filter.orderStatus = q.status;
        if (typeof q.search === "string" && q.search.trim()) {
            const s = q.search.trim().toLowerCase().slice(0, 60);
            const light = await Order.find(filter).select("_id customerName tableNumber").lean();
            const ids = light
                .filter((o) =>
                    String(o.customerName || "").toLowerCase().includes(s) ||
                    String(o.tableNumber ?? "").toLowerCase().includes(s) ||
                    String(o._id).slice(-4).toLowerCase().includes(s))
                .map((o) => o._id);
            filter._id = mongoose.trusted({ $in: ids });
        }
        const limit = Math.min(parseInt(q.limit, 10) || 0, 300);
        if (limit > 0 && mongoose.isValidObjectId(q.before)) {
            const lt = new mongoose.Types.ObjectId(String(q.before));
            filter._id = mongoose.trusted(filter._id ? { $in: filter._id.$in.filter((id) => String(id) < String(lt)) } : { $lt: lt });
        }

        let counts;
        if (q.counts === "1") {
            const rows = await Order.find(scope).select("orderStatus paymentStatus totalAmount").lean();
            counts = { All: rows.length, active: 0, unpaidValue: 0 };
            rows.forEach((o) => {
                counts[o.orderStatus] = (counts[o.orderStatus] || 0) + 1;
                if (!["Served", "Completed", "Cancelled"].includes(o.orderStatus)) counts.active += 1;
                if (o.paymentStatus === "Unpaid" && o.orderStatus !== "Cancelled") counts.unpaidValue += Number(o.totalAmount) || 0;
            });
        }

        let dbItems = limit > 0
            ? await Order.find(filter).sort({ _id: -1 }).limit(limit + 1)
            : await Order.find(filter).sort({ createdAt: -1 });
        const hasMore = limit > 0 && dbItems.length > limit;
        if (hasMore) dbItems = dbItems.slice(0, limit);

        const items = dbItems.map(item => ({
            id: item._id,
            _id: item._id,
            restaurantId: item.restaurantId,
            staffId: item.staffId || null, // <--- Mapping staffId to the response
            customerName: item.customerName,
            customerPhone: item.customerPhone || "",
            customerAddress: item.customerAddress || "",
            deliveryCharge: item.deliveryCharge || 0,
            paidVia: item.paidVia || "",
            paidAt: item.paidAt || null,
            autoServed: !!item.autoServed,
            fromOnline: !!item.fromOnline,
            skipKitchen: !!item.skipKitchen,
            tableNumber: item.tableNumber,
            orderNote: item.orderNote,
            items: item.items,
            totalAmount: item.totalAmount,
            orderStatus: item.orderStatus,
            paymentStatus: item.paymentStatus,
            createdAt: item.createdAt || new Date().toISOString(),
            updatedAt: item.updatedAt || item.createdAt || null
        }));

        return res.status(200).json({
            success: true,
            count: items.length,
            data: items,
            hasMore,
            ...(counts ? { counts } : {})
        });
    } catch (error) {
        console.error("🔴 Backend fetch failed:", error);
        return res.status(500).json({ success: false, message: "Error fetching orders data." });
    }
});
app.get("/api/staff/names", requireAuth, async (req, res) => {
    try {
        const staff = await RestaurantStaff
            .find({ restaurantName: req.auth.restaurantName })
            .select("id staffName role");

        res.status(200).json({
            success: true,
            data: staff.map((s) => ({ _id: s._id, id: s.id, staffName: s.staffName, role: s.role }))
        });
    } catch (err) {
        console.error("🔴 STAFF NAMES ERROR:", err);
        res.status(500).json({ success: false, message: "Error fetching staff names" });
    }
});

// 🍳 KITCHEN / WAITER: change the status of single items of an order (not the whole order)
//    body: { action: "start" | "ready" | "ready1" | "serve" | "undo", lines: [{ index, itemName }] }
app.patch("/api/orders/:id/items", requireAuth, async (req, res) => {
    try {
        const action = String(req.body?.action || "");
        const want = Array.isArray(req.body?.lines) ? req.body.lines.slice(0, 100) : [];
        if (!["start", "ready", "ready1", "serve", "undo"].includes(action) || !want.length) {
            return res.status(400).json({ success: false, message: "Nothing to change." });
        }
        const order = await Order.findOne({ _id: req.params.id, restaurantId: req.auth.restaurantId });
        if (!order) return res.status(404).json({ success: false, message: "Order not found." });
        if (["Completed", "Cancelled"].includes(order.orderStatus)) {
            return res.status(409).json({ success: false, message: "This order is already finished." });
        }

        const now = new Date();
        const lines = order.items.map((i) => KI.normalizeLine(i.toObject ? i.toObject() : i, order.orderStatus));
        for (const w of want) {
            const idx = Number(w?.index);
            const line = Number.isInteger(idx) ? lines[idx] : null;
            // The order was edited meanwhile (line moved / removed) → don't touch the wrong item
            if (!line || KI.nameKey(line.itemName) !== KI.nameKey(w?.itemName)) {
                return res.status(409).json({ success: false, message: "This order was just changed. Please try again." });
            }
            lines[idx] = KI.applyLineAction(line, action, now);
        }

        const before = order.orderStatus;
        order.items = lines;
        order.orderStatus = KI.deriveStatus(lines);
        await order.save();

        // 🛵 online order: move the delivery order forward too
        if (order.orderStatus !== before) {
            require("./utils/kitchenSync")
                .syncFromKitchen(order)
                .catch((e) => console.error("⚠️ kitchen → delivery sync failed:", e.message));
        }
        return res.status(200).json({ success: true, data: order });
    } catch (error) {
        console.error("🔴 ITEM STATUS:", error);
        return res.status(500).json({ success: false, message: "Could not update the item." });
    }
});

app.put("/api/orders/:id", requireAuth, async (req, res) => {
    try {
        const { id } = req.params;
        const updateData = req.body;

        const updatedFields = {};
                if (updateData.customerPhone !== undefined) updatedFields.customerPhone = cleanPhone(updateData.customerPhone);
        if (updateData.deliveryCharge !== undefined) updatedFields.deliveryCharge = Math.min(Math.max(parseNum(updateData.deliveryCharge), 0), 100000);
        if (updateData.paidVia !== undefined) updatedFields.paidVia = cleanPaidVia(updateData.paidVia);        
        if (updateData.customerName !== undefined) updatedFields.customerName = updateData.customerName;
        if (updateData.tableNumber !== undefined) updatedFields.tableNumber = updateData.tableNumber;
        if (updateData.orderNote !== undefined) updatedFields.orderNote = updateData.orderNote;
        if (updateData.totalAmount !== undefined) updatedFields.totalAmount = Number(updateData.totalAmount);
        if (updateData.orderStatus !== undefined) updatedFields.orderStatus = updateData.orderStatus;
        if (updateData.paymentStatus !== undefined) updatedFields.paymentStatus = updateData.paymentStatus;
        if (updateData.staffId !== undefined) updatedFields.staffId = updateData.staffId; // <--- Allow updating staffId if needed

        const query = req.auth.isAdmin ? { _id: id } : { _id: id, restaurantId: req.auth.restaurantId };

        // 🍳 ITEM-LEVEL KITCHEN STATUS: items edited → each line keeps its progress (added qty waits for the kitchen).
        //    Whole order set to a status by hand → every line follows. Then the order status comes from its lines.
        if (Array.isArray(updateData.items) || updateData.orderStatus !== undefined) {
            const existing = await Order.findOne(query).select("items autoServed orderStatus restaurantId").lean();
            if (existing) {
                let lines = (existing.items || []).map((l) => KI.normalizeLine(l, existing.orderStatus));
                if (Array.isArray(updateData.items)) {
                    const isBeverage = await beverageChecker(existing.restaurantId);
                    lines = KI.mergeLines(lines, updateData.items, isBeverage);
                    // 🥤 A drinks-only order (sent straight to billing) got FOOD added → send it to the kitchen now
                    if (existing.autoServed && existing.orderStatus === "Served") {
                        const hasFood = !isBeverage || lines.some((i) => !isBeverage(i.itemName));
                        if (hasFood) updatedFields.autoServed = false;
                    }
                }
                const sent = updateData.orderStatus;
                if (sent !== undefined && sent !== existing.orderStatus && !(sent === "Pending" && Array.isArray(updateData.items))) {
                    lines = KI.applyOrderStatus(lines, sent);
                }
                updatedFields.items = lines;
                const finalStatus = updatedFields.orderStatus ?? existing.orderStatus;
                if (KI.FLOW.includes(finalStatus) && lines.length) updatedFields.orderStatus = KI.deriveStatus(lines);
            }
        }

        const updatedItem = await Order.findOneAndUpdate(
            query,
            { $set: updatedFields },
            { new: true, runValidators: true }
        );

        if (!updatedItem) {
            return res.status(404).json({ success: false, message: "Order not found or unauthorized." });
        }

        // 💰 Order just became Paid → remember WHEN (only the first time)
        if (updatedItem.paymentStatus === "Paid" && !updatedItem.paidAt) {
            updatedItem.paidAt = new Date();
            await Order.updateOne({ _id: updatedItem._id, paidAt: null }, { $set: { paidAt: updatedItem.paidAt } });
        }

                // 🛵 DELIVERY: if this is an online order, move the delivery order forward too
        if (updateData.orderStatus !== undefined) {
            require("./utils/kitchenSync")
                .syncFromKitchen(updatedItem)
                .catch((e) => console.error("⚠️ kitchen → delivery sync failed:", e.message));
        }

        return res.status(200).json({
            success: true,
            message: "Order updated successfully!",
            data: updatedItem
        });
    } catch (error) {
        console.error("🔴 Backend update failed:", error);
        return res.status(500).json({
            success: false,
            message: "Error updating order entry.",
            error: process.env.NODE_ENV === "production" ? undefined : error.message
        });
    }
});

app.delete("/api/orders/:id", requireAuth, async (req, res) => {
    try {
        const { id } = req.params;
        const query = req.auth.isAdmin ? { _id: id } : { _id: id, restaurantId: req.auth.restaurantId };

        const deletedItem = await Order.findOneAndDelete(query);

        if (!deletedItem) {
            return res.status(404).json({ success: false, message: "Order not found or unauthorized." });
        }

        return res.status(200).json({
            success: true,
            message: "Order deleted successfully!",
            deletedItemId: id
        });
    } catch (error) {
        console.error("🔴 Backend deletion failed:", error);
        return res.status(500).json({ success: false, message: "Error deleting order entry." });
    }
});



// ==========================================
// Table
// ==========================================

app.post("/api/tables", requireAuth, async (req, res) => {
    try {
        const formData = req.body;
        const restaurantId = req.auth.restaurantId;

        const capacity = parseNum(getValue(formData.capacity, 2));
        const occupiedSeats = parseNum(getValue(formData.occupiedSeats, 0));

        const newTable = await Table.create({
            restaurantId: restaurantId,
            tableName: getValue(formData.tableName, "Table 1"),
            capacity: capacity,
            occupiedSeats: Math.min(occupiedSeats, capacity), // ensures occupied doesn't exceed capacity
            status: getValue(formData.status, "Available")
        });

        return res.status(201).json({
            success: true,
            message: "Table added successfully!",
            data: newTable
        });

    } catch (error) {
        console.error("🔴 DATABASE WRITE CRASH:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to save table to database.",
            error: process.env.NODE_ENV === "production" ? undefined : error.message
        });
    }
});

app.get("/api/tables", requireAuth, async (req, res) => {
    try {
        const restaurantId = req.auth.restaurantId;
        const filter = req.auth.isAdmin ? {} : { restaurantId };

        const dbItems = await Table.find(filter).sort({ createdAt: -1 });

        const items = dbItems.map(item => ({
            id: item._id,
            _id: item._id,
            restaurantId: item.restaurantId,
            tableName: item.tableName,
            capacity: item.capacity,
            occupiedSeats: item.occupiedSeats ?? 0,
            freeSeats: item.freeSeats ?? Math.max(0, item.capacity - (item.occupiedSeats ?? 0)),
            status: item.status,
            createdAt: item.createdAt || new Date().toISOString()
        }));

        return res.status(200).json({
            success: true,
            count: items.length,
            data: items
        });
    } catch (error) {
        console.error("🔴 Backend fetch failed:", error);
        return res.status(500).json({ success: false, message: "Error fetching tables data." });
    }
});

app.put("/api/tables/:id", requireAuth, async (req, res) => {
    try {
        const { id } = req.params;
        const updateData = req.body;

        const capacity = parseNum(getValue(updateData.capacity, 2));
        const occupiedSeats = parseNum(getValue(updateData.occupiedSeats, 0));

        const updatedFields = {
            tableName: getValue(updateData.tableName, "Table 1"),
            capacity: capacity,
            occupiedSeats: Math.min(occupiedSeats, capacity),
            status: getValue(updateData.status, "Available")
        };

        const query = req.auth.isAdmin ? { _id: id } : { _id: id, restaurantId: req.auth.restaurantId };

        const updatedItem = await Table.findOneAndUpdate(
            query,
            { $set: updatedFields },
            { new: true, runValidators: true }
        );

        if (!updatedItem) {
            return res.status(404).json({ success: false, message: "Table not found or unauthorized." });
        }

        return res.status(200).json({
            success: true,
            message: "Table updated successfully!",
            data: updatedItem
        });
    } catch (error) {
        console.error("🔴 Backend update failed:", error);
        return res.status(500).json({
            success: false,
            message: "Error updating table entry.",
            error: process.env.NODE_ENV === "production" ? undefined : error.message
        });
    }
});

app.delete("/api/tables/:id", requireAuth, async (req, res) => {
    try {
        const { id } = req.params;
        const query = req.auth.isAdmin ? { _id: id } : { _id: id, restaurantId: req.auth.restaurantId };

        const deletedItem = await Table.findOneAndDelete(query);

        if (!deletedItem) {
            return res.status(404).json({ success: false, message: "Table not found or unauthorized." });
        }

        return res.status(200).json({
            success: true,
            message: "Table deleted successfully!",
            deletedItemId: id
        });
    } catch (error) {
        console.error("🔴 Backend deletion failed:", error);
        return res.status(500).json({ success: false, message: "Error deleting table entry." });
    }
});

// ==========================================
// 🧾 BILLS ROUTES
// ==========================================

app.post("/api/bills", requireAuth, async (req, res) => {
    try {
        const formData = req.body;
        // Securely force the restaurantId from the logged-in user session
                const restaurantId = req.auth.restaurantId;

        // 🧾 Bill date: the time the browser says (needed for bills made offline and sent later),
        // but only if it is sensible - not in the future and not older than 3 days. Otherwise: now.
        const sentDate = formData.date ? new Date(formData.date) : null;
        const nowMs = Date.now();
        const billDate =
            sentDate && !isNaN(sentDate) && sentDate.getTime() <= nowMs + 5 * 60 * 1000 && sentDate.getTime() >= nowMs - 3 * 86400000
                ? sentDate
                : new Date(nowMs);

                        // ✏️ Items + totals are worked out on the SERVER (prices and amounts from the browser are not trusted)
        const orderIdSent = typeof formData.orderId === "string" ? formData.orderId.trim() : "";
        const order = mongoose.isValidObjectId(orderIdSent)
            ? await Order.findOne({ _id: orderIdSent, restaurantId }).select("items deliveryCharge").lean()
            : null;
        const items = await BE.priceItems(
            restaurantId,
            BE.cleanItems(formData.items),
            (order?.items || []).map((i) => ({ itemName: i.itemName, rate: i.itemPrice })),
            !order // a bill made offline whose order is gone → keep its prices
        );
        const totals = BE.computeTotals({
            items,
            discountMode: formData.discountMode,
            discountPercent: formData.discountPercent,
            discount: formData.discount,
            vatRate: formData.vatRate,
            deliveryCharge: formData.deliveryCharge,
        });

        // ❌ "Cancel bill" in Create Bill: the bill is saved AND cancelled at once, so it shows in
        //    Billing & VAT Audit as a cancelled bill (never hidden, never deleted)
        const cancelOnCreate = formData.cancelBill === true;
        const cancelReason = typeof formData.cancelReason === "string" ? formData.cancelReason.trim() : "";
        if (cancelOnCreate && cancelReason.length < 3) {
            return res.status(400).json({ success: false, message: "Please write the reason for cancelling." });
        }

        // 🛵 Rider (only riders of this restaurant). A rider that was deleted meanwhile is just left out.
        let rider = { riderId: "", riderName: "", riderPhone: "" };
        if (formData.riderId) {
            try { rider = (await BE.findRider(restaurantId, formData.riderId)) || rider; } catch { /* no rider */ }
        }
        const method = cancelOnCreate ? "Pending" : getValue(formData.paymentMethod, "Cash");

        // 🧾 IRD: the SERVER gives the official bill number (never the browser)
        const official = await nextBillNumber(restaurantId, billDate);

        const newBill = await Bill.create({
            restaurantName: getValue(formData.restaurantName, req.auth.restaurantName),
            location: getValue(formData.location, "N/A"),
            panOrVat: getValue(formData.panOrVat, "N/A"),
                        invoiceNo: official.invoiceNo,
            fiscalYear: official.fiscalYear,
            billNumber: official.billNumber,
            dateBS: toBS(billDate),
            clientRef: typeof formData.invoiceNo === "string" ? formData.invoiceNo.slice(0, 40) : "",
            billTo: getValue(formData.billTo, "Anonymous Customer"),
            customerPhone: cleanPhone(formData.customerPhone),
            customerAddress: cleanText(formData.customerAddress, 200),
            tableNumber: getValue(formData.tableNumber, "N/A"),
            paymentMethod: method,
            cashPaidMoney: cancelOnCreate ? 0 : Math.max(parseNum(getValue(formData.cashPaidMoney, 0)), 0),
            eSewaPaidMoney: cancelOnCreate ? 0 : Math.max(parseNum(getValue(formData.eSewaPaidMoney, 0)), 0),
            khaltiPaidMoney: cancelOnCreate ? 0 : Math.max(parseNum(getValue(formData.khaltiPaidMoney, 0)), 0),
            fonepayPaidMoney: cancelOnCreate ? 0 : Math.max(parseNum(getValue(formData.fonepayPaidMoney, 0)), 0),
            date: billDate,
            paidAt: isPaidMethod(method) ? billDate : null,
            items,
            ...totals,
            ...rider,
            restaurantId: restaurantId,
            orderId: orderIdSent,
        });

        // ✏️ Items / delivery charge were changed on the bill → the order gets the same (all pages match)
        if (order && !cancelOnCreate) {
            const key = (list, price) => list.map((i) => `${String(i.itemName).trim().toLowerCase()}|${i.quantity}|${Number(i[price]) || 0}`).sort().join(";");
            const changed = key(order.items || [], "itemPrice") !== key(items, "rate") || (Number(order.deliveryCharge) || 0) !== totals.deliveryCharge;
            if (changed) {
                await BE.syncOrderItems(restaurantId, orderIdSent, items, { deliveryCharge: totals.deliveryCharge })
                    .catch((e) => console.error("⚠️ bill → order sync failed:", e.message));
            }
        }

        if (cancelOnCreate) {
            const cancelled = await BE.cancelBill(req.auth, newBill._id, cancelReason, { stage: "Create Bill" });
            return res.status(201).json({
                success: true,
                message: `Bill ${cancelled.invoiceNo} cancelled. Credit note ${cancelled.creditNoteNo}.`,
                data: cancelled,
            });
        }

        // 📦 Bill made (paid, Pending or Delivery) → take its drinks / others out of Stock (only if the switch is ON)
        await stockAuto.deductForBill(newBill._id, restaurantId);

        return res.status(201).json({
            success: true,
            message: "Bill generated and saved successfully!",
            data: newBill
        });
    } catch (error) {
        if (error instanceof BE.BillError) {
            return res.status(error.status).json({ success: false, message: error.message });
        }
        console.error("🔴 BILL WRITE CRASH:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to write billing record to database.",
            error: process.env.NODE_ENV === "production" ? undefined : error.message
        });
    }
});

app.get("/api/bills", requireAuth, async (req, res) => {
    try {
        const restaurantId = req.auth.restaurantId;
        // Admins can see all if needed, but standard users are strictly scoped
              const filter = req.auth.isAdmin ? {} : { restaurantId };
        // Cancelled bills are left out of every report. Billing & VAT Audit asks for them
        // with ?includeCancelled=1 so it can show them with their credit note.
        if (req.query.includeCancelled !== "1") filter.status = mongoose.trusted({ $ne: "Cancelled" });

        // ⚡ FAST LOADING (all optional — without them the full list is sent like before)
        //   ?pay=Pending  or  ?pay=Delivery,Pending → only those bills
        //   ?paidFrom=ISO&paidTo=ISO       → only bills paid in that time
        //   ?status=active|cancelled|edited and ?search=text  (Billing & VAT Audit)
        //   ?limit=20&before=<last bill id> → a few at a time (infinite scroll)
        //   ?counts=1 → also send how many bills are all / cancelled / changed
        //   ?summary=1 → only totals for Total Sales (count, money, days, first sale)
        const q = req.query;
        const scope = req.auth.isAdmin ? {} : { restaurantId };
        const and = [];
        const payList = String(q.pay || "").split(",").filter((p) => p === "Pending" || p === "Delivery");
        if (payList.length) filter.paymentMethod = payList.length === 1 ? payList[0] : mongoose.trusted({ $in: payList });
        if (q.status === "cancelled") filter.status = "Cancelled";
        else if (q.status === "active") filter.status = mongoose.trusted({ $ne: "Cancelled" });
        else if (q.status === "edited") filter["edits.0"] = mongoose.trusted({ $exists: true });
        const paidRange = {};
        if (q.paidFrom && !isNaN(Date.parse(q.paidFrom))) paidRange.$gte = new Date(q.paidFrom);
        if (q.paidTo && !isNaN(Date.parse(q.paidTo))) paidRange.$lt = new Date(q.paidTo);
        const paidMethod = mongoose.trusted({ $nin: [...UNPAID_METHODS, null, ""] });
        if (Object.keys(paidRange).length) {
            and.push({ $or: [
                { paidAt: mongoose.trusted(paidRange) },
                { paidAt: null, paymentMethod: paidMethod, date: mongoose.trusted(paidRange) }, // old bills
            ] });
        }
        if (typeof q.search === "string" && q.search.trim()) {
            const rx = new RegExp(escapeRx(q.search.trim().slice(0, 60)), "i");
            and.push({ $or: [{ invoiceNo: rx }, { billTo: rx }, { creditNoteNo: rx }, { riderName: rx }] });
        }

        if (q.summary === "1") {
            and.push({ $or: [{ paidAt: mongoose.trusted({ $ne: null }) }, { paymentMethod: paidMethod }] });
            const rows = await Bill.find({ ...filter, ...(and.length ? { $and: and } : {}) })
                .select("paidAt date grandTotal").lean();
            const tz = Number.isFinite(Number(q.tz)) ? Number(q.tz) : -345; // minutes, like getTimezoneOffset()
            const days = new Set();
            let total = 0, first = null;
            rows.forEach((b) => {
                const t = new Date(b.paidAt || b.date).getTime();
                if (!Number.isFinite(t)) return;
                total += Number(b.grandTotal) || 0;
                if (first === null || t < first) first = t;
                days.add(new Date(t - tz * 60000 - 5 * 3600000).toISOString().slice(0, 10)); // day starts 5 AM
            });
            return res.status(200).json({
                success: true,
                summary: { count: rows.length, total, days: days.size, firstPaidAt: first ? new Date(first) : null },
            });
        }

        const limit = Math.min(parseInt(q.limit, 10) || 0, 300);
        if (limit > 0 && mongoose.isValidObjectId(q.before)) {
            filter._id = mongoose.trusted({ $lt: new mongoose.Types.ObjectId(String(q.before)) });
        }
        if (and.length) filter.$and = and;

        let counts;
        if (q.counts === "1") {
            const [all, cancelled, edited] = await Promise.all([
                Bill.countDocuments(scope),
                Bill.countDocuments({ ...scope, status: "Cancelled" }),
                Bill.countDocuments({ ...scope, "edits.0": mongoose.trusted({ $exists: true }) }),
            ]);
            counts = { all, cancelled, edited };
        }

        let dbBills = limit > 0
            ? await Bill.find(filter).sort({ _id: -1 }).limit(limit + 1)
            : await Bill.find(filter).sort({ createdAt: -1 });
        const hasMore = limit > 0 && dbBills.length > limit;
        if (hasMore) dbBills = dbBills.slice(0, limit);

        const bills = dbBills.map(bill => ({
            id: bill._id,
            _id: bill._id,
            orderId: bill.orderId,
            restaurantName: bill.restaurantName,
            location: bill.location,
            panOrVat: bill.panOrVat,
                        invoiceNo: bill.invoiceNo,
            fiscalYear: bill.fiscalYear,
            billNumber: bill.billNumber,
            dateBS: bill.dateBS,
            clientRef: bill.clientRef,
            status: bill.status || "Active",
            creditNoteNo: bill.creditNoteNo,
            cancelReason: bill.cancelReason,
            cancelledBy: bill.cancelledBy,
            cancelledAt: bill.cancelledAt,
            cancelledDateBS: bill.cancelledDateBS,
            billTo: bill.billTo,
            customerPhone: bill.customerPhone || "",
            customerAddress: bill.customerAddress || "",
            tabName: bill.tabName || "",
            tableNumber: bill.tableNumber,
            paymentMethod: bill.paymentMethod,
            cashPaidMoney: bill.cashPaidMoney,
            eSewaPaidMoney: bill.eSewaPaidMoney,
            khaltiPaidMoney: bill.khaltiPaidMoney,
            fonepayPaidMoney: bill.fonepayPaidMoney,
            date: bill.date,
            // old bills (made before this change) have no paidAt → a paid one counts on its bill date
            paidAt: bill.paidAt || (isPaidMethod(bill.paymentMethod) ? bill.date : null),
            items: bill.items,
            subtotal: bill.subtotal,
            discount: bill.discount,
            discountPercent: bill.discountPercent || 0,
            vatRate: bill.vatRate || 0,
            riderId: bill.riderId || "",
            riderName: bill.riderName || "",
            riderPhone: bill.riderPhone || "",
            cancelStage: bill.cancelStage || "",
            editedAt: bill.editedAt || null,
            edits: (bill.edits || []).slice(-20),
            taxableAmount: bill.taxableAmount,
            vatCollected: bill.vatCollected,
            deliveryCharge: bill.deliveryCharge || 0,            
            grandTotal: bill.grandTotal,
            restaurantId: bill.restaurantId,
            createdAt: bill.createdAt
        }));

        return res.status(200).json({
            success: true,
            count: bills.length,
            data: bills,
            hasMore,
            ...(counts ? { counts } : {})
        });
    } catch (error) {
        console.error("🔴 Backend bills fetch failed:", error);
        return res.status(500).json({
            success: false,
            message: "Error fetching billing metrics from database."
        });
    }
});

app.patch("/api/bills/:id", requireAuth, async (req, res) => {
    try {
        const { id } = req.params;
        const { paymentMethod, cashPaidMoney, eSewaPaidMoney, khaltiPaidMoney, fonepayPaidMoney } = req.body;

        const updateFields = {};
        if (paymentMethod !== undefined) updateFields.paymentMethod = paymentMethod;
        if (cashPaidMoney !== undefined) updateFields.cashPaidMoney = parseNum(cashPaidMoney);
        if (eSewaPaidMoney !== undefined) updateFields.eSewaPaidMoney = parseNum(eSewaPaidMoney);
        if (khaltiPaidMoney !== undefined) updateFields.khaltiPaidMoney = parseNum(khaltiPaidMoney);
       if (fonepayPaidMoney !== undefined) updateFields.fonepayPaidMoney = parseNum(fonepayPaidMoney);
        // 🗂️ Pending tab name (moving a delivery bill to Pending). billTo itself is never changed.
        if (typeof req.body.tabName === "string") updateFields.tabName = cleanText(req.body.tabName, 80);

        // Ensure users can only update bills belonging to their restaurant (unless admin)
        const query = req.auth.isAdmin ? { _id: id } : { _id: id, restaurantId: req.auth.restaurantId };
        query.status = mongoose.trusted({ $ne: "Cancelled" }); // a cancelled bill can't be paid
        query.paymentMethod = mongoose.trusted({ $in: BE.UNPAID }); // 🔒 a bill that is already paid can't be changed here

        const updatedBill = await Bill.findOneAndUpdate(
            query,
            updateFields,
            { new: true, runValidators: true }
        );

        if (!updatedBill) {
            return res.status(404).json({ success: false, message: "Bill not found, already paid, or cancelled." });
        }

        // 💰 Pending / Delivery bill just got paid → remember WHEN (only the first time)
        if (isPaidMethod(updatedBill.paymentMethod) && !updatedBill.paidAt) {
            updatedBill.paidAt = new Date();
            await Bill.updateOne({ _id: updatedBill._id, paidAt: null }, { $set: { paidAt: updatedBill.paidAt } });
        }


        return res.status(200).json({
            success: true,
            message: "Bill payment updated successfully.",
            data: updatedBill
        });
    } catch (error) {
        console.error("🔴 BILL PATCH CRASH:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to update bill.",
            error: process.env.NODE_ENV === "production" ? undefined : error.message
        });
    }
});


// ==========================================
// 🧾 CANCEL A BILL (credit note) - Manager only
// The bill is NEVER deleted (IRD). It is marked Cancelled, gets its own
// credit note number, and drops out of every sales report.
// ==========================================
app.post("/api/bills/:id/cancel", requireAuth, async (req, res) => {
    try {
        // Manager / Admin: any bill · Cashier: only bills that are not paid yet (Pending / Delivery)
        const bill = await BE.cancelBill(req.auth, req.params.id, req.body?.reason);
        return res.json({
            success: true,
            message: `Bill ${bill.invoiceNo} cancelled. Credit note ${bill.creditNoteNo}.`,
            data: bill,
        });
    } catch (error) {
        if (error instanceof BE.BillError) {
            return res.status(error.status).json({ success: false, message: error.message });
        }
        console.error("🔴 BILL CANCEL CRASH:", error);
        return res.status(500).json({ success: false, message: "Could not cancel the bill." });
    }
});

// ==========================================
// ✏️ CHANGE A PENDING / DELIVERY BILL (before it is paid)
//   PUT /api/bills/:id/items
//   body: { items:[{itemName, quantity, rate, description}], discountMode, discountPercent,
//           discount, deliveryCharge, riderId }
//   The server checks prices, works out the totals, saves who changed what,
//   and changes the order too. Paid / cancelled bills can't be changed.
// ==========================================
app.put("/api/bills/:id/items", requireAuth, async (req, res) => {
    try {
        const { bill, changed } = await BE.editBill(req);
        return res.json({ success: true, changed, message: changed ? "Bill updated." : "Nothing was changed.", data: bill });
    } catch (error) {
        if (error instanceof BE.BillError) {
            return res.status(error.status).json({ success: false, message: error.message });
        }
        console.error("🔴 BILL EDIT CRASH:", error);
        return res.status(500).json({ success: false, message: "Could not change the bill." });
    }
});



// ==========================================
// ⚠️ Cancelled bills for one phone number
//   GET /api/cancel-history?phone=98XXXXXXXX
//   Create Order uses this to warn: "Take payment first" + the cancel reasons.
//   Only this restaurant's bills (restaurant comes from the login token).
// ==========================================
app.get("/api/cancel-history", requireAuth, async (req, res) => {
    try {
        // Compare only the last 10 digits, so "+977-98..." and "98..." match
        const digits = String(req.query.phone || "").replace(/\D/g, "").slice(-10);
        if (digits.length < 7) return res.json({ success: true, data: [] });

        const bills = await Bill.find({
            restaurantId: req.auth.restaurantId,
            status: "Cancelled",
            customerPhone: mongoose.trusted({ $gt: "" }),
        })
            .select("invoiceNo customerName customerPhone grandTotal cancelReason cancelledAt cancelledDateBS")
            .sort({ cancelledAt: -1 })
            .limit(1000)
            .lean();

        const data = bills
            .filter((b) => String(b.customerPhone).replace(/\D/g, "").slice(-10) === digits)
            .slice(0, 20)
            .map((b) => ({
                invoiceNo: b.invoiceNo || "",
                customerName: b.customerName || "",
                grandTotal: Number(b.grandTotal) || 0,
                reason: b.cancelReason || "",
                cancelledAt: b.cancelledAt || null,
                cancelledDateBS: b.cancelledDateBS || "",
            }));

        return res.json({ success: true, data });
    } catch (error) {
        console.error("🔴 CANCEL HISTORY:", error);
        return res.status(500).json({ success: false, message: "Could not check cancelled bills." });
    }
});

// ==========================================
// 🧾 Stock
// ==========================================

app.post("/api/stocks", requireAuth, async (req, res) => {
    try {
        const { stockName, quantity, closingStock, perPiecePrice } = req.body;
        const restaurantId = req.auth.restaurantId; // Securely take from session

        const calculatedTotalPrice = parseNum(quantity) * parseNum(perPiecePrice);

        const newStock = new Stock({
            restaurantId,
            stockName,
            quantity,
            closingStock,
            perPiecePrice,
            totalPrice: calculatedTotalPrice,
        });

        const savedStock = await newStock.save();

        res.status(201).json({
            success: true,
            message: "Stock created successfully",
            data: savedStock,
        });
    } catch (error) {
        res.status(400).json({ success: false, message: error.message });
    }
});

app.get("/api/stocks", requireAuth, async (req, res) => {
    try {
        const restaurantId = req.auth.restaurantId;
        const filter = req.auth.isAdmin ? {} : { restaurantId };

        const stocks = await Stock.find(filter);

        res.status(200).json({
            success: true,
            count: stocks.length,
            data: stocks,
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

app.get("/api/stocks/:id", requireAuth, async (req, res) => {
    try {
        const query = req.auth.isAdmin 
            ? { _id: req.params.id } 
            : { _id: req.params.id, restaurantId: req.auth.restaurantId };

        const stock = await Stock.findOne(query);

        if (!stock) {
            return res.status(404).json({ success: false, message: "Stock item not found" });
        }

        res.status(200).json({ success: true, data: stock });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

app.put("/api/stocks/:id", requireAuth, async (req, res) => {
    try {
        let updateData = { ...req.body };
        const query = req.auth.isAdmin 
            ? { _id: req.params.id } 
            : { _id: req.params.id, restaurantId: req.auth.restaurantId };

        if (updateData.quantity !== undefined || updateData.perPiecePrice !== undefined || updateData.closingStock !== undefined) {
            const existingStock = await Stock.findOne(query);
            if (!existingStock) {
                return res.status(404).json({ success: false, message: "Stock item not found" });
            }
            const q = updateData.quantity !== undefined ? parseNum(updateData.quantity) : existingStock.quantity;
            const p = updateData.perPiecePrice !== undefined ? parseNum(updateData.perPiecePrice) : existingStock.perPiecePrice;
            // Value of what is LEFT (closing stock), same as the Stock page shows
            const c = updateData.closingStock !== undefined ? parseNum(updateData.closingStock) : (existingStock.closingStock ?? q);
            updateData.totalPrice = c * p;
        }

        const updatedStock = await Stock.findOneAndUpdate(
            query,
            updateData,
            { new: true, runValidators: true }
        );

        if (!updatedStock) {
            return res.status(404).json({ success: false, message: "Stock item not found" });
        }

        res.status(200).json({ success: true, message: "Stock updated successfully", data: updatedStock });
    } catch (error) {
        res.status(400).json({ success: false, message: error.message });
    }
});

app.delete("/api/stocks/:id", requireAuth, async (req, res) => {
    try {
        const query = req.auth.isAdmin 
            ? { _id: req.params.id } 
            : { _id: req.params.id, restaurantId: req.auth.restaurantId };

        const deletedStock = await Stock.findOneAndDelete(query);

        if (!deletedStock) {
            return res.status(404).json({ success: false, message: "Stock item not found" });
        }

        res.status(200).json({ success: true, message: "Stock deleted successfully" });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});


app.get("/api/restaurant/time", requireAuth, async (req, res) => {
    try {
        // Non-admins can only ever see their own restaurant's time — same
        // restaurantId that /api/bills and /api/orders already use, taken
        // from the token, never trusted from the query string.
        const lookupId = req.auth.isAdmin
            ? (str(req.query.restaurantId) || req.auth.restaurantId)
            : req.auth.restaurantId;

        if (!lookupId) {
            return res.status(400).json({ success: false, message: "restaurantId is required." });
        }

        let restaurant = await RestaurantUser.findOne({ id: lookupId });
        if (!restaurant) {
            return res.status(404).json({ success: false, message: "Account not found." });
        }

        restaurant = await syncRemainingTime(restaurant);

        return res.status(200).json({
            success: true,
            data: {
                totalTime: restaurant.totalTime,
                remainingTime: restaurant.remainingTime,
            },
        });
    } catch (error) {
        console.error("🔴 RESTAURANT TIME ERROR:", error);
        return res.status(500).json({ success: false, message: "Could not load subscription time." });
    }
});

// ==========================================
// 🛠️ ADMIN ROUTES (restaurant accounts)
// ==========================================

// List all restaurant accounts (admin only). Passwords are never returned.
// Add requireAuth before requireAdmin
// Add requireAuth before requireAdmin
app.get("/api/admin/users", requireAuth, requireAdmin, async (req, res) => {
    try {
        const users = await RestaurantUser.find({}).sort({ createdAt: -1 });
        res.json({ success: true, data: users.map(publicUser) });
    } catch (error) {
        console.error("🔴 ADMIN LIST ERROR:", error);
        res.status(500).json({ success: false, message: "Could not load accounts." });
    }
});

// Create a restaurant account (admin only)
app.post("/api/admin/users", requireAuth, requireAdmin, async (req, res) => {
    try {
        const b = req.body || {};
        const restaurantName = str(b.restaurantName || b.RESTAURANTName);
        const id = str(b.id);
        const phone = str(b.phone);
        const email = str(b.email);
        const location = str(b.location);
        const PanOrVat = str(b.PanOrVat);

        if (!restaurantName) {
            return res.status(400).json({ success: false, message: "Restaurant name is required." });
        }
        const pwError = validateNewPassword(b.password);
        if (pwError) return res.status(400).json({ success: false, message: pwError });

        if (await RestaurantUser.exists({ id })) {
            return res.status(400).json({ success: false, message: "User ID already exists." });
        }
        if (await RestaurantUser.exists({ restaurantName }).collation({ locale: "en", strength: 2 })) {
            return res.status(400).json({ success: false, message: "A restaurant with this name already exists." });
        }

        const created = await RestaurantUser.create({
            restaurantName,
            id,
            password: await hashPassword(b.password),
            phone,
            email,
            location,
            PanOrVat,
            isActive: true,
            totalTime: Number(b.totalTime) || 30,
            remainingTime: Number(b.remainingTime) || 30
        });

        return res.status(201).json({
            success: true,
            message: "New restaurant account created successfully!",
            data: publicUser(created)
        });
    } catch (error) {
        console.error("🔴 ADMIN USER CREATION ERROR:", error);
        return res.status(500).json({ success: false, message: "Server error while creating user." });
    }
});

// Update a restaurant account.
app.put("/api/admin/users/:userId", requireAuth, requireManager, async (req, res) => {
    try {
        const { userId } = req.params;
        if (!mongoose.isValidObjectId(userId)) {
            return res.status(400).json({ success: false, message: "Invalid id." });
        }
        if (!req.auth.isAdmin && userId !== req.auth.uid) {
            return res.status(403).json({ success: false, message: "You can only edit your own restaurant." });
        }

        const restaurant = await RestaurantUser.findById(userId).select("+password");
        if (!restaurant) return res.status(404).json({ success: false, message: "User not found." });

        const b = req.body || {};
        const oldName = restaurant.restaurantName;
        const oldId = restaurant.id;

        if (str(b.id) && str(b.id) !== restaurant.id) {
            if (await RestaurantUser.exists({ id: str(b.id) })) {
                return res.status(400).json({ success: false, message: "That ID is already taken." });
            }
            restaurant.id = str(b.id);
        }

        const newRestaurantName = str(b.restaurantName || b.RESTAURANTName);
        if (newRestaurantName && newRestaurantName !== restaurant.restaurantName) {
            const clash = await RestaurantUser
                .exists({ restaurantName: newRestaurantName, _id: mongoose.trusted({ $ne: restaurant._id }) })
                .collation({ locale: "en", strength: 2 });
            if (clash) return res.status(400).json({ success: false, message: "A restaurant with this name already exists." });
            restaurant.restaurantName = newRestaurantName;
        }

        if (str(b.phone)) restaurant.phone = str(b.phone);
        if (str(b.email)) restaurant.email = str(b.email);
        if (str(b.location)) restaurant.location = str(b.location);
        if (b.PanOrVat !== undefined) restaurant.PanOrVat = str(b.PanOrVat);

        // ✨ UPDATE TIME ALLOCATIONS (ADMIN ONLY)
        if (req.auth.isAdmin) {
            if (b.totalTime !== undefined) restaurant.totalTime = Number(b.totalTime);
            if (b.remainingTime !== undefined) restaurant.remainingTime = Number(b.remainingTime);
            // Restart the daily countdown from right now, so the elapsed days
            // since the account's last sync aren't immediately re-subtracted
            // from whatever new number the admin just set.
            if (b.totalTime !== undefined || b.remainingTime !== undefined) {
                restaurant.lastTimeSync = new Date();
            }
        }

        if (b.password) {
            const pwError = validateNewPassword(b.password);
            if (pwError) return res.status(400).json({ success: false, message: pwError });
            restaurant.password = await hashPassword(b.password);
        }

        if (req.auth.isAdmin && b.isActive !== undefined) {
            if (restaurant.isAdmin && b.isActive !== true) {
                return res.status(400).json({ success: false, message: "An admin account cannot be deactivated." });
            }
            const wasActive = restaurant.isActive;
            restaurant.isActive = b.isActive === true;
            if (restaurant.isActive) {
                restaurant.deactivatedReason = null;
                restaurant.deactivatedAt = null;
            } else if (wasActive) {
                restaurant.deactivatedReason = "manual";
                restaurant.deactivatedAt = new Date();
            }
        }

        // ⏳ Subscription: days added → switch an auto-deactivated account back on
        if (req.auth.isAdmin && !restaurant.isAdmin) {
            const left = daysLeft(restaurant);
            const renewed = b.totalTime !== undefined || b.remainingTime !== undefined;
            if (!restaurant.isActive && restaurant.deactivatedReason === "subscription" && left > 0 && renewed) {
                restaurant.isActive = true;
                restaurant.deactivatedReason = null;
                restaurant.deactivatedAt = null;
                await activity.logEvent(req, restaurant, "reactivated", `Subscription renewed (${left} days)`);
            } else if (restaurant.isActive && left <= 0 && activity.autoDeactivateOn()) {
                return res.status(400).json({ success: false, message: "This account has 0 subscription days left. Add days first, then activate it." });
            }
        }

        await restaurant.save();

        if (restaurant.restaurantName !== oldName) {
            await RestaurantStaff.updateMany({ restaurantName: oldName }, { $set: { restaurantName: restaurant.restaurantName } });
        }
        if (restaurant.id !== oldId) {
            await Promise.all(
                 [Menu, Order, Table, Bill, Stock, WaiterCall, QrConfig, Loyalty].map((M) =>
                    M.updateMany({ restaurantId: oldId }, { $set: { restaurantId: restaurant.id } })
                )
            );
        }

        return res.status(200).json({ success: true, message: "Updated successfully.", data: publicUser(restaurant) });
    } catch (error) {
        console.error("🔴 UPDATE USER ERROR:", error);
        return res.status(500).json({ success: false, message: "Server error during update." });
    }
});

// Delete a restaurant account (admin only)
app.delete("/api/admin/users/:id", requireAuth, requireAdmin, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ success: false, message: "Invalid id." });
        }
        const target = await RestaurantUser.findById(req.params.id);
        if (!target) return res.status(404).json({ success: false, message: "Account profile not found." });
        if (target.isAdmin) {
            return res.status(400).json({ success: false, message: "An admin account cannot be deleted." });
        }
        await target.deleteOne();
        return res.status(200).json({ success: true, message: "Restaurant account permanently deleted by Admin." });
    } catch (error) {
        console.error("🔴 ADMIN DELETE USER ERROR:", error);
        return res.status(500).json({ success: false, message: "Error deleting account." });
    }
});

// ==========================================
// 👥 STAFF ROUTES (Manager of that restaurant, or Admin)
// ==========================================
const STAFF_ROLES = ["Manager", "Waiter", "Kitchen Staff", "Cashier"];

const publicStaff = (s) => ({
    _id: s._id,
    id: s.id,
    staffName: s.staffName,
    role: s.role,
    restaurantName: s.restaurantName,
    isActive: s.isActive
});

// A non-admin may only touch staff of their own restaurant.
const findStaffInScope = async (req, mongoId) => {
    if (!mongoose.isValidObjectId(mongoId)) return null;
    const staff = await RestaurantStaff.findById(mongoId).select("+password");
    if (!staff) return null;
    if (!req.auth.isAdmin && staff.restaurantName !== req.auth.restaurantName) return null;
    return staff;
};

app.get("/api/admin/staff-by-restaurant/:restaurantName", requireAuth, requireManager, async (req, res) => {
    try {
        if (!req.auth.isAdmin && req.params.restaurantName !== req.auth.restaurantName) {
            return res.status(403).json({ success: false, message: "Not allowed." });
        }
        const staff = await RestaurantStaff.find({ restaurantName: req.params.restaurantName });
        res.status(200).json({ success: true, data: staff.map(publicStaff) });
    } catch (err) {
        res.status(500).json({ success: false, message: "Error fetching staff" });
    }
});

app.post("/api/staff/create", requireAuth, requireManager, async (req, res) => {
    try {
        const b = req.body || {};
        const restaurantName = req.auth.isAdmin 
    ? str(b.restaurantName || b.RESTAURANTName) 
    : req.auth.restaurantName;
        const id = str(b.id);
        const staffName = str(b.staffName);
        const role = str(b.role);

        if (!restaurantName || !id || !staffName || !b.password) {
            return res.status(400).json({ success: false, message: "Staff name, ID and password are required." });
        }
        if (!STAFF_ROLES.includes(role)) {
            return res.status(400).json({ success: false, message: `Role must be one of: ${STAFF_ROLES.join(", ")}.` });
        }
        const pwError = validateNewPassword(b.password);
        if (pwError) return res.status(400).json({ success: false, message: pwError });

        if (!(await RestaurantUser.exists({ restaurantName }))) {
            return res.status(404).json({ success: false, message: "Restaurant not found." });
        }
        if (await RestaurantStaff.exists({ restaurantName, id })) {
            return res.status(400).json({ success: false, message: "A staff member with this ID already exists." });
        }

        const created = await RestaurantStaff.create({
            staffName,
            restaurantName,
            id,
            role,
            password: await hashPassword(b.password),
            isActive: b.isActive !== false
        });
        res.status(201).json({ success: true, message: "Staff created", data: publicStaff(created) });
    } catch (error) {
        console.error("🔴 STAFF CREATE ERROR:", error);
        res.status(500).json({ success: false, message: "Creation failed" });
    }
});

app.put("/api/staff/:id", requireAuth, requireManager, async (req, res) => {
    try {
        const staff = await findStaffInScope(req, req.params.id);
        if (!staff) return res.status(404).json({ success: false, message: "Staff member not found" });

        const b = req.body || {};
        const isSelf = String(staff._id) === req.auth.staffId;

        if (str(b.staffName)) staff.staffName = str(b.staffName);

        if (str(b.id) && str(b.id) !== staff.id) {
            if (await RestaurantStaff.exists({ restaurantName: staff.restaurantName, id: str(b.id) })) {
                return res.status(400).json({ success: false, message: "That staff ID is already taken." });
            }
            staff.id = str(b.id);
        }
        if (b.role !== undefined) {
            if (!STAFF_ROLES.includes(str(b.role))) {
                return res.status(400).json({ success: false, message: "Invalid role." });
            }
            if (isSelf && str(b.role) !== staff.role) {
                return res.status(400).json({ success: false, message: "You cannot change your own role." });
            }
            staff.role = str(b.role);
        }
        if (b.isActive !== undefined) {
            if (isSelf && b.isActive !== true) {
                return res.status(400).json({ success: false, message: "You cannot deactivate your own account." });
            }
            staff.isActive = b.isActive === true;
        }
        if (b.password) {
            const pwError = validateNewPassword(b.password);
            if (pwError) return res.status(400).json({ success: false, message: pwError });
            staff.password = await hashPassword(b.password);
        }

        await staff.save();
        res.status(200).json({ success: true, data: publicStaff(staff) });
    } catch (err) {
        console.error("🔴 STAFF UPDATE ERROR:", err);
        res.status(400).json({ success: false, message: "Could not update staff member." });
    }
});

app.delete("/api/staff/:id", requireAuth, requireManager, async (req, res) => {
    try {
        const staff = await findStaffInScope(req, req.params.id);
        if (!staff) return res.status(404).json({ success: false, message: "Staff member not found" });
        if (String(staff._id) === req.auth.staffId) {
            return res.status(400).json({ success: false, message: "You cannot delete your own account." });
        }
        await staff.deleteOne();
        res.status(200).json({ success: true, message: "Staff member deleted successfully" });
    } catch (err) {
        res.status(500).json({ success: false, message: "Failed to delete staff" });
    }
});

// Placeholder so the dashboard's customer lookup does not fail (no customer feature yet).
app.get("/api/customers", (req, res) => {
    res.json({ success: true, data: [] });
});

// ==========================================
// Fallbacks
// ==========================================
app.use("/api", (req, res) => {
    res.status(404).json({ success: false, message: "API route not found." });
});

// Central error handler: never leak stack traces or internals to the browser.
app.use((err, req, res, next) => {
    if (err && err.message && err.message.startsWith("CORS")) {
        return res.status(403).json({ success: false, message: "Origin not allowed." });
    }
    // Bad JSON, body too large, etc. are the client's fault, not a server crash.
    if (err && err.status >= 400 && err.status < 500) {
        return res.status(err.status).json({
            success: false,
            message: err.type === "entity.too.large" ? "Request body is too large." : "Invalid request."
        });
    }
    console.error("🔴 UNHANDLED ERROR:", err);
    res.status(500).json({ success: false, message: "Something went wrong on the server." });
});

// Safety nets: log a forgotten error instead of dying silently.
process.on("unhandledRejection", (reason) => console.error("🔴 UNHANDLED PROMISE REJECTION:", reason));
process.on("uncaughtException", (err) => {
    console.error("🔴 UNCAUGHT EXCEPTION:", err);
    process.exit(1); // the host (Render) restarts the server in a clean state
});

// Start the server ONLY after the database is connected.


conectDb()
    .then(async () => {
        // Automatically drop the old single-field index if it exists
        try {
            await mongoose.connection.collection('qrconfigs').dropIndex('restaurantName_1');
            console.log('✅ Old restaurantName_1 index dropped successfully.');
        } catch (err) {
            // Index already dropped or doesn't exist — safe to ignore
        }

                // 🛵 DELIVERY: use a http server so Socket.IO can share the same port
        const server = http.createServer(app);
        realtime.init(server, allowedOrigins);
        activity.startActivityJobs(); // 📋 closes silent sessions + ⏳ deactivates finished subscriptions
        server.listen(Number(PORT), "0.0.0.0", () => {
            console.log(`✅ RMS server running on port ${PORT}`);
        });
    })
    .catch((err) => {
        console.error("❌ Server not started: database connection failed.", err);
        process.exit(1);
    });


    