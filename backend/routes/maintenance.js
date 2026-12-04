"use strict";
const express = require("express");
const User = require("../models/User");
const MaintenancePolicy = require("../models/MaintenancePolicy");
const requireAuth = require("../middleware/requireAuth");
const AdminAuditLog = require("../models/AdminAuditLog");
const jwt = require("jsonwebtoken");

const router = express.Router();
const CAIRO_TZ = "Africa/Cairo";

function activeNow(policy, now = new Date()) {
  if (!policy || policy.enabled !== true) return false;
  if (policy.startsAt && now < new Date(policy.startsAt)) return false;
  if (policy.endsAt && now >= new Date(policy.endsAt)) return false;
  return true;
}
function publicView(policy, now = new Date()) {
  return {
    enabled: activeNow(policy, now),
    configuredEnabled: !!(policy && policy.enabled),
    scheduled: !!(policy && policy.enabled && policy.startsAt && now < new Date(policy.startsAt)),
    startsAt: policy && policy.startsAt || null,
    endsAt: policy && policy.endsAt || null,
    message: policy && policy.message || "التطبيق متوقف مؤقتًا للصيانة. سنعود للعمل قريبًا.",
    serverTime: now.toISOString(),
    timezone: CAIRO_TZ,
    updatedAt: policy && policy.updatedAt || null
  };
}
async function ownerOnly(req, res, next) {
  try {
    const user = await User.findById(req.auth.sub).select("role status").lean();
    if (!user || user.status !== "active" || user.role !== "owner") {
      return res.status(403).json({ ok: false, message: "التحكم في الصيانة متاح لمالك التطبيق فقط" });
    }
    req.owner = user;
    next();
  } catch (error) { next(error); }
}

router.get("/status", async (req, res, next) => {
  try {
    res.set({ "Cache-Control": "no-store, no-cache, must-revalidate", Pragma: "no-cache", Expires: "0" });
    const policy = await MaintenancePolicy.findById("global").lean();
    let ownerBypass = false;
    const header = String(req.headers.authorization || "");
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (token) {
      try {
        const claims = jwt.verify(token, process.env.JWT_SECRET, { issuer: "migolive-api", audience: "migolive-app" });
        if (claims.sid) {
          const device = require("../utils/device").getDeviceIdentity(req);
          const rawDeviceId = String(req.headers["x-migo-device-id"] || "").trim().slice(0, 256);
          const jwtSecret = String(process.env.JWT_SECRET || "");
          const legacyDeviceKey = rawDeviceId && jwtSecret.length >= 32
            ? require("crypto").createHmac("sha256", jwtSecret).update(rawDeviceId).digest("hex")
            : null;
          const acceptedDeviceKeys = new Set([device && device.deviceKey, legacyDeviceKey].filter(Boolean));
          const deviceMatches = (!claims.did || acceptedDeviceKeys.has(claims.did)) &&
            !(acceptedDeviceKeys.size && await require("../models/Device").exists({
              deviceKey: { $in: [...acceptedDeviceKeys] }, blocked: true
            }));
          if (deviceMatches) ownerBypass = !!(await User.findOne({
            _id: claims.sub, role: "owner", status: "active",
            activeSessionId: claims.sid, activeSessionExpiresAt: { $gt: new Date() }
          }).select("_id").lean());
        }
      } catch (_) {}
    }
    return res.json({ ok: true, maintenance: publicView(policy), ownerBypass });
  } catch (error) { next(error); }
});

router.get("/owner", requireAuth, ownerOnly, async (_req, res, next) => {
  try {
    const policy = await MaintenancePolicy.findById("global").lean();
    return res.json({ ok: true, maintenance: publicView(policy) });
  } catch (error) { next(error); }
});

router.put("/owner", requireAuth, ownerOnly, async (req, res, next) => {
  try {
    const body = req.body || {};
    if (typeof body.enabled !== "boolean") {
      return res.status(400).json({ ok: false, message: "حدد تشغيل أو إيقاف وضع الصيانة" });
    }
    const message = String(body.message || "").normalize("NFKC").trim();
    if (!message || message.length > 500) {
      return res.status(400).json({ ok: false, message: "رسالة الصيانة مطلوبة وبحد أقصى 500 حرف" });
    }
    const parseDate = value => {
      if (value === null || value === undefined || value === "") return null;
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? undefined : date;
    };
    const startsAt = parseDate(body.startsAt);
    const endsAt = parseDate(body.endsAt);
    if (startsAt === undefined || endsAt === undefined) {
      return res.status(400).json({ ok: false, message: "موعد الصيانة غير صحيح" });
    }
    if (startsAt && endsAt && endsAt <= startsAt) {
      return res.status(400).json({ ok: false, message: "موعد انتهاء الصيانة يجب أن يكون بعد موعد البداية" });
    }
    const policy = await MaintenancePolicy.findOneAndUpdate(
      { _id: "global" },
      { $set: { enabled: body.enabled, startsAt, endsAt, message, updatedAt: new Date(), updatedBy: req.auth.sub } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    ).lean();
    await AdminAuditLog.create({
      actorUserId: req.auth.sub, action: "maintenance.policy_updated",
      targetType: "maintenance", targetId: "global",
      reason: body.enabled ? "تفعيل أو جدولة وضع الصيانة" : "إيقاف وضع الصيانة",
      metadata: { enabled: body.enabled, startsAt, endsAt, timezone: CAIRO_TZ }
    });
    const payload = publicView(policy);
    const io = req.app.get("io");
    if (io) io.emit("maintenance:updated", payload);
    return res.json({ ok: true, maintenance: payload });
  } catch (error) { next(error); }
});

module.exports = router;
