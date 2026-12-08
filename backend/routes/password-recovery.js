const express = require("express");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");
const User = require("../models/User");
const PasswordRecoveryRequest = require("../models/PasswordRecoveryRequest");

const router = express.Router();
const requestLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false, message: { ok: false, message: "طلبات كثيرة، حاول بعد قليل" } });
const statusLimiter = rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
const completeLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false });

router.post("/", requestLimiter, async (req, res, next) => {
  try {
    const raw = String(req.body && req.body.uid || "").replace(/[٠-٩]/g, d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[۰-۹]/g, d => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).trim();
    if (!/^\d{5,10}$/.test(raw)) return res.status(400).json({ ok: false, message: "اكتب رقم ID صحيحًا" });
    const user = await User.findOne({ $or: [{ uid: Number(raw) }, { legacyUid: raw }] }).select("_id uid role status").lean();
    if (!user || user.status === "banned" || user.role === "owner") {
      return res.json({ ok: true, message: "إذا كان الحساب مؤهلًا، فسيصل طلب الاستعادة إلى الإدارة." });
    }
    const pending = await PasswordRecoveryRequest.findOne({ userId: user._id, status: { $in: ["pending", "approved"] }, expiresAt: { $gt: new Date() } }).lean();
    if (pending) return res.json({ ok: true, message: "يوجد طلب استعادة قيد المراجعة بالفعل." });

    const challenge = crypto.randomBytes(32).toString("hex");
    const challengeHash = crypto.createHash("sha256").update(challenge).digest("hex");
    await PasswordRecoveryRequest.create({ userId: user._id, uid: user.uid, challengeHash });
    const io = req.app.get("io");
    if (io) io.to("owners").emit("owner:password-recovery-request", { uid: user.uid, requestedAt: new Date().toISOString() });
    return res.status(201).json({ ok: true, challenge, message: "تم إرسال طلبك إلى الإدارة. انتظر الموافقة." });
  } catch (error) { return next(error); }
});

router.get("/:challenge/status", statusLimiter, async (req, res, next) => {
  try {
    const challenge = String(req.params.challenge || "");
    if (!/^[a-f0-9]{64}$/.test(challenge)) return res.status(404).json({ ok: false, message: "طلب الاستعادة غير موجود" });
    const challengeHash = crypto.createHash("sha256").update(challenge).digest("hex");
    const request = await PasswordRecoveryRequest.findOne({ challengeHash }).select("+challengeHash").lean();
    if (!request) return res.status(404).json({ ok: false, message: "طلب الاستعادة غير موجود" });
    if (request.status === "approved" && request.expiresAt && request.expiresAt <= new Date()) {
      await PasswordRecoveryRequest.updateOne({ _id: request._id, status: "approved" }, { $set: { status: "expired" } });
      return res.json({ ok: true, status: "expired" });
    }
    return res.json({ ok: true, status: request.status });
  } catch (error) { return next(error); }
});

router.post("/:challenge/complete", completeLimiter, async (req, res, next) => {
  try {
    const challenge = String(req.params.challenge || "");
    const password = String(req.body && req.body.newPassword || "");
    if (!/^[a-f0-9]{64}$/.test(challenge)) return res.status(404).json({ ok: false, message: "طلب الاستعادة غير موجود" });
    if (password.length < 8 || Buffer.byteLength(password, "utf8") > 72) return res.status(400).json({ ok: false, message: "كلمة المرور يجب أن تكون 8 أحرف على الأقل وألا تتجاوز 72 بايتًا" });
    const challengeHash = crypto.createHash("sha256").update(challenge).digest("hex");
    const request = await PasswordRecoveryRequest.findOne({ challengeHash, status: "approved", expiresAt: { $gt: new Date() } });
    if (!request) return res.status(403).json({ ok: false, message: "الطلب لم تتم الموافقة عليه أو انتهت صلاحيته" });
    const claimed = await PasswordRecoveryRequest.findOneAndUpdate(
      { _id: request._id, status: "approved", expiresAt: { $gt: new Date() } },
      { $set: { status: "completed", completedAt: new Date() } },
      { new: true }
    );
    if (!claimed) return res.status(409).json({ ok: false, message: "تم استخدام طلب الاستعادة بالفعل" });
    const user = await User.findById(claimed.userId);
    if (!user || user.status !== "active" || user.role === "owner") {
      await PasswordRecoveryRequest.updateOne({ _id: claimed._id }, { $set: { status: "expired" } });
      return res.status(403).json({ ok: false, message: "الحساب غير مؤهل للاستعادة" });
    }
    user.passwordHash = await bcrypt.hash(password, 12);
    user.activeSessionId = null;
    user.activeSessionExpiresAt = null;
    await user.save();
    const io = req.app.get("io");
    if (io) io.to("user:" + String(user._id)).emit("auth:session-replaced", { message: "تم تغيير كلمة المرور، سجّل الدخول من جديد" });
    return res.json({ ok: true, message: "تم إنشاء كلمة المرور الجديدة. سجّل الدخول الآن." });
  } catch (error) { return next(error); }
});

module.exports = router;
