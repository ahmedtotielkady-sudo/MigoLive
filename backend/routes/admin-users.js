const express = require("express");
const User = require("../models/User");
const UserPolicy = require("../models/UserPolicy");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");
const requireAuth = require("../middleware/requireAuth");
const AdminAuditLog = require("../models/AdminAuditLog");
const PasswordRecoveryRequest = require("../models/PasswordRecoveryRequest");
async function audit(req, action, target, reason, metadata={}) { await AdminAuditLog.create({actorUserId:req.auth.sub,action,targetType:"user",targetId:String(target.uid),reason:String(reason||"").slice(0,500),metadata}); }

const router = express.Router();
router.use(requireAuth);

// Member administration is restricted to the verified primary owner role.
// Never trust a role value supplied by the browser or JWT alone.
router.use(async (req, res, next) => {
  try {
    const actor = await User.findById(req.auth.sub).select("role status").lean();
    if (!actor || actor.status !== "active" || actor.role !== "owner") {
      return res.status(403).json({ ok: false, message: "ليس لديك صلاحية إدارة الأعضاء" });
    }
    return next();
  } catch (error) {
    return next(error);
  }
});

function escapeRegex(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function memberView(user) {
  return {
    userId: String(user._id),
    uid: user.uid || Number(user.legacyUid) || undefined,
    username: user.username,
    displayName: user.displayName,
    avatar: user.avatar || "",
    phoneMasked: user.phone ? String(user.phone).replace(/(\+?\d{2,4})\d+(\d{2,3})$/, "$1••••••$2") : "",
    emailMasked: user.email ? String(user.email).replace(/^(.).+(@.*)$/, "$1••••$2") : "",
    role: user.role,
    status: user.status,
    coins: Number(user.coins) || 0,
    createdAt: user.createdAt || null,
    lastLoginAt: user.lastLoginAt || null
  };
}


const recoveryDecisionLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });

// Owner inbox: password recovery requests persist in MongoDB across restarts.
router.get("/password-recovery/requests", async (_req, res, next) => {
  try {
    const requests = await PasswordRecoveryRequest.find({ status: "pending" }).sort({ requestedAt: 1 }).limit(100).lean();
    return res.json({ ok: true, requests: requests.map(item => ({ id: String(item._id), uid: item.uid, requestedAt: item.requestedAt })) });
  } catch (error) { return next(error); }
});

router.post("/password-recovery/:requestId/:decision", recoveryDecisionLimiter, async (req, res, next) => {
  try {
    const { requestId, decision } = req.params;
    if (!/^[a-f0-9]{24}$/i.test(requestId) || !["approve", "reject"].includes(decision)) {
      return res.status(400).json({ ok: false, message: "طلب أو قرار غير صالح" });
    }
    const status = decision === "approve" ? "approved" : "rejected";
    const update = {
      status, reviewedAt: new Date(), reviewedBy: req.auth.sub,
      ...(decision === "approve" ? { expiresAt: new Date(Date.now() + 15 * 60 * 1000) } : { expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) })
    };
    const request = await PasswordRecoveryRequest.findOneAndUpdate(
      { _id: requestId, status: "pending" }, { $set: update }, { new: true }
    ).lean();
    if (!request) return res.status(404).json({ ok: false, message: "الطلب غير موجود أو تمت مراجعته بالفعل" });
    await audit(req, "user.password_recovery_" + decision, { uid: request.uid }, decision === "approve" ? "الموافقة على طلب استعادة كلمة المرور" : "رفض طلب استعادة كلمة المرور");
    const io = req.app.get("io");
    if (io) io.to("owners").emit("owner:password-recovery-reviewed", { uid: request.uid, status });
    return res.json({ ok: true, status, uid: request.uid, expiresAt: request.expiresAt });
  } catch (error) { return next(error); }
});

// Owner-controlled signup policy. Existing accounts and their balances are unaffected.
router.get("/policy", async (_req, res, next) => {
  try {
    const policy = await UserPolicy.findById("global").lean();
    return res.json({ ok: true, registrationEnabled: !policy || policy.registrationEnabled !== false });
  } catch (error) { return next(error); }
});

router.put("/policy", async (req, res, next) => {
  try {
    if (typeof (req.body || {}).registrationEnabled !== "boolean") {
      return res.status(400).json({ ok: false, message: "قيمة إعداد التسجيل غير صحيحة" });
    }
    const registrationEnabled = req.body.registrationEnabled;
    const policy = await UserPolicy.findOneAndUpdate(
      { _id: "global" },
      { $set: { registrationEnabled, updatedBy: req.auth.sub, updatedAt: new Date() } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    ).lean();
    await audit(req, "user.registration_policy", { uid: "global" }, registrationEnabled ? "فتح التسجيل للأعضاء الجدد" : "إغلاق التسجيل للأعضاء الجدد", { registrationEnabled });
    const io = req.app.get("io");
    if (io) io.emit("owner:registration-policy-updated", { registrationEnabled, updatedAt: policy.updatedAt });
    return res.json({ ok: true, registrationEnabled: policy.registrationEnabled !== false, updatedAt: policy.updatedAt });
  } catch (error) { return next(error); }
});

// GET /api/admin/users/summary — global totals from the shared MongoDB user collection.
router.get("/summary", async (req, res, next) => {
  try {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [totalUsers, totals, statusTotals, newUsers24h] = await Promise.all([
      User.countDocuments({}),
      User.aggregate([
        { $group: { _id: null, totalCoins: { $sum: { $ifNull: ["$coins", 0] } } } }
      ]),
      User.aggregate([
        { $group: { _id: "$status", count: { $sum: 1 } } }
      ]),
      User.countDocuments({ createdAt: { $gte: since } })
    ]);
    const totalCoins = Number(totals[0] && totals[0].totalCoins) || 0;
    const counts = Object.fromEntries(statusTotals.map(row => [row._id, row.count]));
    return res.json({
      ok: true,
      totalUsers,
      activeUsers: Number(counts.active) || 0,
      bannedUsers: Number(counts.banned) || 0,
      newUsers24h,
      totalCoins
    });
  } catch (error) { return next(error); }
});

// GET /api/admin/users?q=&status=all|active|banned&page=1&limit=30
router.get("/", async (req, res, next) => {
  try {
    const page = Math.max(1, Math.min(100000, Number.parseInt(req.query.page, 10) || 1));
    const limit = Math.max(1, Math.min(100, Number.parseInt(req.query.limit, 10) || 30));
    const status = ["active", "banned"].includes(String(req.query.status || ""))
      ? String(req.query.status) : "";
    // Accept Arabic-Indic and Persian numerals as well as Western digits.
    // Owner searches often come from phones configured with an Arabic keyboard.
    const rawQuery = String(req.query.q || "").normalize("NFKC").trim().slice(0, 80);
    const q = rawQuery
      .replace(/[٠-٩]/g, digit => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
      .replace(/[۰-۹]/g, digit => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
      .replace(/^[#＃\s]*(?:id|uid|آي ?دي|ايدي)[:：#＃\s]*/i, "")
      .trim();
    const filter = {};
    if (status) filter.status = status;
    const role = ["user", "admin", "owner", "gm", "mod", "agm", "sup"].includes(String(req.query.role || "")) ? String(req.query.role) : "";
    if (role) filter.role = role;
    if (q) {
      const numericUid = /^\d{1,10}$/.test(q) ? Number(q) : null;
      const regex = new RegExp(escapeRegex(q), "i");
      filter.$or = [
        { username: regex },
        { displayName: regex },
        ...(numericUid !== null ? [{ uid: numericUid }, { legacyUid: String(numericUid) }] : [])
      ];
    }
    const [total, users] = await Promise.all([
      User.countDocuments(filter),
      User.find(filter)
        .select("uid legacyUid username displayName avatar phone email role status coins createdAt lastLoginAt")
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
    ]);
    return res.json({
      ok: true,
      users: users.map(memberView),
      page,
      limit,
      total,
      pages: Math.ceil(total / limit)
    });
  } catch (error) { return next(error); }
});

// POST /api/admin/users/:uid/ban
router.post("/:uid/ban", async (req, res, next) => {
  try {
    const uid = Number(req.params.uid);
    if (!Number.isSafeInteger(uid) || uid < 1) {
      return res.status(400).json({ ok: false, message: "رقم العضو غير صحيح" });
    }
    const target = await User.findOne({ $or: [{ uid }, { legacyUid: String(uid) }] });
    if (!target) return res.status(404).json({ ok: false, message: "العضو غير موجود" });
    if (target.role === "owner") {
      return res.status(403).json({ ok: false, message: "لا يمكن حظر مالك التطبيق" });
    }
    const reason = String(req.body && req.body.reason || "").trim().slice(0, 240);
    target.status = "banned";
    target.activeSessionId = null;
    target.activeSessionExpiresAt = null;
    await target.save();
    await audit(req,"user.ban",target,reason);

    const io = req.app.get("io");
    if (io) {
      const room = "user:" + String(target._id);
      io.emit("owner:member-updated", { uid: target.uid, action: "banned", status: "banned" });
      io.to(room).emit("auth:revoked", { message: "تم إيقاف هذا الحساب" });
      io.in(room).disconnectSockets(true);
    }
    return res.json({ ok: true, user: memberView(target), reason });
  } catch (error) { return next(error); }
});

// POST /api/admin/users/:uid/unban
router.post("/:uid/unban", async (req, res, next) => {
  try {
    const uid = Number(req.params.uid);
    if (!Number.isSafeInteger(uid) || uid < 1) {
      return res.status(400).json({ ok: false, message: "رقم العضو غير صحيح" });
    }
    const target = await User.findOne({ $or: [{ uid }, { legacyUid: String(uid) }] });
    if (!target) return res.status(404).json({ ok: false, message: "العضو غير موجود" });
    target.status = "active";
    // A previously banned user must sign in again; never restore an old session.
    target.activeSessionId = null;
    target.activeSessionExpiresAt = null;
    await target.save();
    await audit(req,"user.unban",target,"رفع الحظر");
    const io = req.app.get("io");
    if (io) io.emit("owner:member-updated", { uid: target.uid, action: "unbanned", status: "active" });
    return res.json({ ok: true, user: memberView(target) });
  } catch (error) { return next(error); }
});

// PATCH /api/admin/users/:uid — owner can correct a display name or assign an application staff role.
router.patch("/:uid", async (req, res, next) => {
  try {
    const uid = Number(req.params.uid);
    if (!Number.isSafeInteger(uid) || uid < 1) {
      return res.status(400).json({ ok: false, message: "رقم العضو غير صحيح" });
    }
    const target = await User.findOne({ $or: [{ uid }, { legacyUid: String(uid) }] });
    if (!target) return res.status(404).json({ ok: false, message: "العضو غير موجود" });
    if (target.role === "owner") {
      return res.status(403).json({ ok: false, message: "لا يمكن تعديل صلاحيات مالك التطبيق" });
    }

    const updates = {};
    if (Object.prototype.hasOwnProperty.call(req.body || {}, "displayName")) {
      const displayName = String(req.body.displayName || "").normalize("NFKC").trim();
      if (displayName.length < 2 || displayName.length > 40) {
        return res.status(400).json({ ok: false, message: "اسم العرض يجب أن يكون من حرفين إلى 40 حرفاً" });
      }
      updates.displayName = displayName;
    }
    if (Object.prototype.hasOwnProperty.call(req.body || {}, "role")) {
      const role = String(req.body.role || "");
      if (!["user", "admin", "gm", "mod", "agm", "sup"].includes(role)) {
        return res.status(400).json({ ok: false, message: "الصلاحية المطلوبة غير مسموحة" });
      }
      updates.role = role;
    }
    if (!Object.keys(updates).length) {
      return res.status(400).json({ ok: false, message: "لا توجد تغييرات صالحة" });
    }
    Object.assign(target, updates);
    await target.save();
    await audit(req,"user.update",target,"تعديل بيانات أو صلاحية",updates);
    const io = req.app.get("io");
    if (io) {
      const payload = { uid: target.uid, action: "profile-updated", user: memberView(target) };
      io.emit("owner:member-updated", payload);
      io.to("user:" + String(target._id)).emit("auth:role-updated", payload);
    }
    return res.json({ ok: true, user: memberView(target) });
  } catch (error) { return next(error); }
});

// POST /api/admin/users/:uid/logout — revoke the current device session immediately.
router.post("/:uid/logout", async (req, res, next) => {
  try {
    const uid = Number(req.params.uid);
    if (!Number.isSafeInteger(uid) || uid < 1) {
      return res.status(400).json({ ok: false, message: "رقم العضو غير صحيح" });
    }
    const target = await User.findOne({ $or: [{ uid }, { legacyUid: String(uid) }] });
    if (!target) return res.status(404).json({ ok: false, message: "العضو غير موجود" });
    if (target.role === "owner") {
      return res.status(403).json({ ok: false, message: "لا يمكن إنهاء جلسة مالك التطبيق" });
    }
    target.activeSessionId = null;
    target.activeSessionExpiresAt = null;
    await target.save();
    await audit(req,"user.logout",target,"إنهاء جلسة المستخدم");
    const io = req.app.get("io");
    if (io) {
      const room = "user:" + String(target._id);
      io.emit("owner:member-updated", { uid: target.uid, action: "logout" });
      io.to(room).emit("auth:session-replaced", { message: "تم إنهاء جلسة الحساب بواسطة الإدارة" });
      io.in(room).disconnectSockets(true);
    }
    return res.json({ ok: true, user: memberView(target) });
  } catch (error) { return next(error); }
});

// POST /api/admin/users/:uid/reset-password
// The owner can set a new password, but no endpoint ever returns the current
// password or password hash. Revoke all existing sessions after the reset.
const passwordResetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, message: "محاولات كثيرة لإعادة تعيين كلمات المرور، حاول بعد 15 دقيقة" }
});

router.post("/:uid/reset-password", passwordResetLimiter, async (req, res, next) => {
  try {
    const uid = Number(req.params.uid);
    if (!Number.isSafeInteger(uid) || uid < 1) {
      return res.status(400).json({ ok: false, message: "رقم العضو غير صحيح" });
    }
    const password = String(req.body && req.body.newPassword || "");
    if (password.length < 8 || Buffer.byteLength(password, "utf8") > 72) {
      return res.status(400).json({ ok: false, message: "كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل وألا تتجاوز 72 بايتًا" });
    }

    const target = await User.findOne({ $or: [{ uid }, { legacyUid: String(uid) }] });
    if (!target) return res.status(404).json({ ok: false, message: "العضو غير موجود" });
    if (target.role === "owner") {
      return res.status(403).json({ ok: false, message: "لا يمكن تغيير كلمة مرور مالك التطبيق من إدارة الأعضاء" });
    }

    // Hash the supplied new password; never log or return it or its hash.
    target.passwordHash = await bcrypt.hash(password, 12);
    target.activeSessionId = null;
    target.activeSessionExpiresAt = null;
    await target.save();
    await audit(req, "user.password_reset", target, "إعادة تعيين كلمة المرور بواسطة المالك");

    const io = req.app.get("io");
    if (io) {
      const room = "user:" + String(target._id);
      io.emit("owner:member-updated", { uid: target.uid, action: "password-reset" });
      io.to(room).emit("auth:session-replaced", { message: "تم تغيير كلمة مرور الحساب، سجّل الدخول مرة أخرى" });
      io.in(room).disconnectSockets(true);
    }
    return res.json({ ok: true, message: "تم تغيير كلمة المرور بنجاح، يجب على المستخدم تسجيل الدخول من جديد" });
  } catch (error) { return next(error); }
});

module.exports = router;
