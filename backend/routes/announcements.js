"use strict";
const express = require("express");
const requireAuth = require("../middleware/requireAuth");
const User = require("../models/User");
const Announcement = require("../models/Announcement");
const AdminAuditLog = require("../models/AdminAuditLog");

const router = express.Router();
router.use(requireAuth);

async function activeActor(userId) {
  const actor = await User.findById(userId).select("_id role status").lean();
  if (!actor || actor.status !== "active") {
    throw Object.assign(new Error("الحساب غير نشط"), { status: 401 });
  }
  return actor;
}

// Authenticated users can retrieve the most recent broadcasts after reconnecting.
// Without an after cursor, return only the latest item for a first-time client.
router.get("/", async (req, res, next) => {
  try {
    await activeActor(req.auth.sub);
    const limit = Math.min(20, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));
    const afterRaw = String(req.query.after || "");
    const after = afterRaw ? new Date(afterRaw) : null;
    if (afterRaw && Number.isNaN(after.getTime())) {
      return res.status(400).json({ ok: false, message: "مؤشر الرسائل غير صحيح" });
    }
    const filter = { expiresAt: { $gt: new Date() } };
    if (after) filter.createdAt = { $gt: after };
    const rows = await Announcement.find(filter)
      .select("message createdAt")
      .sort({ createdAt: after ? 1 : -1 })
      .limit(after ? limit : 1)
      .lean();
    if (!after) rows.reverse();
    return res.json({
      ok: true,
      announcements: rows.map(row => ({
        id: String(row._id), message: row.message, createdAt: row.createdAt
      }))
    });
  } catch (error) { return next(error); }
});

// Owner-only message history for managing previously published broadcasts.
router.get("/owner", async (req, res, next) => {
  try {
    const actor = await activeActor(req.auth.sub);
    if (actor.role !== "owner") return res.status(403).json({ ok: false, message: "عرض الرسائل العامة متاح لمالك التطبيق فقط" });
    const rows = await Announcement.find({ expiresAt: { $gt: new Date() } })
      .select("message createdAt expiresAt")
      .sort({ createdAt: -1 }).limit(100).lean();
    return res.json({ ok: true, announcements: rows.map(row => ({
      id: String(row._id), message: row.message, createdAt: row.createdAt, expiresAt: row.expiresAt
    })) });
  } catch (error) { return next(error); }
});

// Only the verified primary owner can broadcast. Persist first, then emit.
router.post("/owner", async (req, res, next) => {
  try {
    const actor = await activeActor(req.auth.sub);
    if (actor.role !== "owner") {
      return res.status(403).json({ ok: false, message: "إرسال الرسائل العامة متاح لمالك التطبيق فقط" });
    }
    const message = String(req.body && req.body.message || "").normalize("NFKC").trim();
    if (!message || message.length > 500) {
      return res.status(400).json({ ok: false, message: "اكتب رسالة من حرف واحد إلى 500 حرف" });
    }
    const announcement = await Announcement.create({ message, createdBy: actor._id });
    await AdminAuditLog.create({
      actorUserId: actor._id,
      action: "announcement.broadcast",
      targetType: "announcement",
      targetId: String(announcement._id),
      reason: "رسالة عامة لجميع المستخدمين",
      metadata: { messageLength: message.length }
    });
    const payload = {
      id: String(announcement._id),
      message: announcement.message,
      createdAt: announcement.createdAt
    };
    const io = req.app.get("io");
    if (io) io.emit("owner:announcement", payload);
    return res.status(201).json({ ok: true, announcement: payload });
  } catch (error) { return next(error); }
});

router.delete("/owner/:announcementId", async (req, res, next) => {
  try {
    const actor = await activeActor(req.auth.sub);
    if (actor.role !== "owner") return res.status(403).json({ ok: false, message: "حذف الرسائل العامة متاح لمالك التطبيق فقط" });
    if (!require("mongoose").isValidObjectId(req.params.announcementId)) {
      return res.status(400).json({ ok: false, message: "معرّف الرسالة غير صحيح" });
    }
    const announcement = await Announcement.findById(req.params.announcementId);
    if (!announcement) return res.status(404).json({ ok: false, message: "الرسالة غير موجودة أو محذوفة بالفعل" });
    await Announcement.deleteOne({ _id: announcement._id });
    await AdminAuditLog.create({
      actorUserId: actor._id, action: "announcement.deleted", targetType: "announcement",
      targetId: String(announcement._id), reason: "حذف رسالة عامة",
      metadata: { messageLength: announcement.message.length }
    });
    const io = req.app.get("io");
    if (io) io.emit("owner:announcement-deleted", { id: String(announcement._id) });
    return res.json({ ok: true, deleted: true, id: String(announcement._id) });
  } catch (error) { return next(error); }
});

module.exports = router;
