const express = require("express");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");
const User = require("../models/User");
const PasswordResetRequest = require("../models/PasswordResetRequest");
const requireAuth = require("../middleware/requireAuth");

const router = express.Router();
const hash = value => crypto.createHash("sha256").update(String(value)).digest("hex");
const requestLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false, message: { ok: false, message: "طلبات كثيرة. حاول مرة أخرى لاحقاً." } });
const completionLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: true, legacyHeaders: false });

function normalizeUid(value) {
  const text = String(value || "").replace(/[٠-٩]/g, d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[۰-۹]/g, d => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).trim();
  const uid = Number(text);
  return /^\d{5,10}$/.test(text) && Number.isSafeInteger(uid) ? uid : null;
}

router.post("/request", requestLimiter, async (req, res, next) => {
  try {
    const uid = normalizeUid(req.body && req.body.uid);
    if (!uid) return res.status(400).json({ ok: false, message: "أدخل رقم ID صحيحاً" });
    const user = await User.findOne({ $or: [{ uid }, { legacyUid: String(uid) }] }).select("_id uid username displayName status role").lean();
    if (!user || user.status !== "active" || user.role === "owner") {
      return res.status(404).json({ ok: false, message: "تعذر إنشاء طلب لهذا الحساب. راجع بيانات ID أو تواصل مع الإدارة." });
    }
    const existing = await PasswordResetRequest.findOne({ userId: user._id, status: { $in: ["pending", "approved", "processing"] }, expiresAt: { $gt: new Date() } }).select("+requestKeyHash +resetTokenHash");
    if (existing) return res.status(409).json({ ok: false, message: "يوجد طلب استعادة قيد المراجعة بالفعل. تابع الطلب من نفس الجهاز." });
    const requestKey = crypto.randomBytes(32).toString("hex");
    const resetToken = crypto.randomBytes(32).toString("hex");
    const item = await PasswordResetRequest.create({
      userId: user._id, uid: user.uid || uid, username: user.username, displayName: user.displayName,
      requestKeyHash: hash(requestKey), resetTokenHash: hash(resetToken),
      status: "pending", expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
    });
    const io = req.app.get("io");
    if (io) io.to("owners").emit("owner:password-reset-request", { id: String(item._id), uid: item.uid, username: item.username, displayName: item.displayName, requestedAt: item.requestedAt });
    return res.status(201).json({ ok: true, requestId: String(item._id), requestKey, resetToken, status: "pending", message: "تم إرسال طلبك إلى الإدارة. انتظر الموافقة." });
  } catch (error) { return next(error); }
});

router.get("/status/:uid", async (req, res, next) => {
  try {
    const uid = normalizeUid(req.params.uid);
    const requestKey = String(req.get("x-reset-request-key") || "");
    if (!uid || !/^[a-f0-9]{64}$/i.test(requestKey)) return res.status(400).json({ ok: false, message: "بيانات الطلب غير صحيحة" });
    const item = await PasswordResetRequest.findOne({ uid, requestKeyHash: hash(requestKey) }).select("+requestKeyHash");
    if (!item) return res.status(404).json({ ok: false, message: "لم يتم العثور على طلب الاستعادة" });
    if (item.status === "pending" && item.expiresAt <= new Date()) {
      item.status = "expired"; await item.save();
    }
    return res.json({ ok: true, status: item.status, approvedAt: item.approvedAt, message: item.status === "approved" ? "وافق المسؤول. يمكنك إنشاء كلمة مرور جديدة." : item.status === "rejected" ? "تم رفض طلب الاستعادة. تواصل مع الإدارة." : item.status === "completed" ? "تم تغيير كلمة المرور بنجاح." : item.status === "expired" ? "انتهت صلاحية الطلب. أرسل طلباً جديداً." : "طلبك قيد انتظار موافقة المسؤول." });
  } catch (error) { return next(error); }
});

router.post("/complete", completionLimiter, async (req, res, next) => {
  try {
    const token = String(req.body && req.body.resetToken || "");
    const password = String(req.body && req.body.newPassword || "");
    if (!/^[a-f0-9]{64}$/i.test(token)) return res.status(400).json({ ok: false, message: "رمز الاستعادة غير صالح" });
    if (password.length < 8 || Buffer.byteLength(password, "utf8") > 72) return res.status(400).json({ ok: false, message: "كلمة المرور يجب أن تكون 8 أحرف على الأقل وألا تتجاوز 72 بايتاً" });
    // Atomically claim the approved token so concurrent submissions cannot
    // change the password more than once.
    const item = await PasswordResetRequest.findOneAndUpdate(
      { resetTokenHash: hash(token), status: "approved", expiresAt: { $gt: new Date() }, usedAt: null },
      { $set: { status: "processing" } },
      { new: true }
    ).select("+resetTokenHash");
    if (!item) return res.status(403).json({ ok: false, message: "رمز الاستعادة غير صالح أو منتهي أو مستخدم من قبل" });
    try {
      const passwordHash = await bcrypt.hash(password, 12);
      const user = await User.findOneAndUpdate(
        { _id: item.userId, status: "active", role: { $ne: "owner" } },
        { $set: { passwordHash, activeSessionId: null, activeSessionExpiresAt: null } },
        { new: true }
      ).select("_id");
      if (!user) {
        item.status = "rejected";
        item.resetTokenHash = hash(crypto.randomBytes(32).toString("hex"));
        await item.save();
        return res.status(404).json({ ok: false, message: "الحساب غير متاح" });
      }
      item.status = "completed";
      item.usedAt = new Date();
      item.resetTokenHash = hash(crypto.randomBytes(32).toString("hex"));
      await item.save();
    } catch (error) {
      await PasswordResetRequest.updateOne({ _id: item._id, status: "processing" }, { $set: { status: "approved" } }).catch(() => {});
      throw error;
    }
    const io = req.app.get("io");
    if (io) {
      const room = "user:" + String(user._id);
      io.to(room).emit("auth:session-replaced", { message: "تم تغيير كلمة المرور. سجّل الدخول من جديد." });
      io.in(room).disconnectSockets(true);
    }
    return res.json({ ok: true, message: "تم إنشاء كلمة المرور الجديدة. يمكنك تسجيل الدخول الآن." });
  } catch (error) { return next(error); }
});

router.use(requireAuth);
router.use(async (req, res, next) => {
  try {
    const actor = await User.findById(req.auth.sub).select("role status").lean();
    if (!actor || actor.status !== "active" || actor.role !== "owner") return res.status(403).json({ ok: false, message: "هذا القسم متاح لمالك التطبيق فقط" });
    return next();
  } catch (error) { return next(error); }
});

router.get("/admin", async (_req, res, next) => {
  try {
    const requests = await PasswordResetRequest.find({ status: { $in: ["pending", "approved", "processing", "rejected", "completed", "expired"] } }).sort({ requestedAt: -1 }).limit(100).lean();
    return res.json({ ok: true, requests: requests.map(x => ({ id: String(x._id), uid: x.uid, username: x.username, displayName: x.displayName, status: x.status, requestedAt: x.requestedAt, approvedAt: x.approvedAt, rejectedAt: x.rejectedAt })) });
  } catch (error) { return next(error); }
});

router.post("/admin/:id/:action", async (req, res, next) => {
  try {
    const action = String(req.params.action || "");
    if (!["approve", "reject"].includes(action)) return res.status(400).json({ ok: false, message: "الإجراء غير صحيح" });
    const item = await PasswordResetRequest.findById(req.params.id).select("+resetTokenHash");
    if (!item) return res.status(404).json({ ok: false, message: "الطلب غير موجود" });
    if (item.status !== "pending" || item.expiresAt <= new Date()) return res.status(409).json({ ok: false, message: "الطلب لم يعد قيد الانتظار أو انتهت صلاحيته" });
    item.status = action === "approve" ? "approved" : "rejected";
    item.reviewedBy = req.auth.sub;
    if (action === "approve") { item.approvedAt = new Date(); item.expiresAt = new Date(Date.now() + 30 * 60 * 1000); }
    else { item.rejectedAt = new Date(); item.resetTokenHash = hash(crypto.randomBytes(32).toString("hex")); }
    await item.save();
    const io = req.app.get("io");
    if (io) io.to("user:" + String(item.userId)).emit("auth:password-reset-status", { status: item.status });
    return res.json({ ok: true, status: item.status, message: action === "approve" ? "تمت الموافقة. يمكن للمستخدم إنشاء كلمة مرور جديدة." : "تم رفض طلب الاستعادة." });
  } catch (error) { return next(error); }
});

module.exports = router;
