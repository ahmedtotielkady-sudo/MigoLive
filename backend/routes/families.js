"use strict";
const express = require("express");
const mongoose = require("mongoose");
const requireAuth = require("../middleware/requireAuth");
const Family = require("../models/Family");
const User = require("../models/User");
const FamilyNotification = require("../models/FamilyNotification");

const router = express.Router();
router.use(requireAuth);

async function actor(req) {
  const user = await User.findById(req.auth.sub).select("_id uid displayName avatar status").lean();
  if (!user || user.status === "banned") throw Object.assign(new Error("الحساب غير نشط"), { status: 401 });
  return user;
}
function publicFamily(row) {
  return {
    id: String(row._id), name: row.name, description: row.description, image: row.image,
    leader: row.leader, members: row.members, memberCount: row.members.length,
    requestCount: row.requests.length, createdAt: row.createdAt
  };
}

// Durable family notification inbox.
router.get("/notifications", async (req, res, next) => {
  try {
    const user = await actor(req);
    const unread = await FamilyNotification.countDocuments({ user: user._id, readAt: null });
    const rows = await FamilyNotification.find({ user: user._id }).sort({ createdAt: -1 }).limit(50)
      .populate("actor", "uid displayName avatar").lean();
    res.json({ ok: true, unread, notifications: rows });
  } catch (e) { next(e); }
});

router.patch("/notifications/read", async (req, res, next) => {
  try {
    const user = await actor(req);
    const ids = Array.isArray(req.body.ids) ? req.body.ids.filter(mongoose.isValidObjectId).slice(0, 50) : [];
    const filter = { user: user._id, readAt: null };
    if (ids.length) filter._id = { $in: ids };
    const result = await FamilyNotification.updateMany(filter, { $set: { readAt: new Date() } });
    res.json({ ok: true, modified: result.modifiedCount, unread: await FamilyNotification.countDocuments({ user: user._id, readAt: null }) });
  } catch (e) { next(e); }
});

// Public directory (authenticated users only).
router.get("/", async (req, res, next) => {
  try {
    await actor(req);
    const q = String(req.query.q || "").trim().slice(0, 50);
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(30, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const filter = q ? { $text: { $search: q } } : {};
    const [rows, total] = await Promise.all([
      Family.find(filter).select("name description image leader members requests createdAt")
        .populate("leader", "uid displayName avatar")
        .sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Family.countDocuments(filter)
    ]);
    res.json({ ok: true, families: rows.map(publicFamily), page, pages: Math.ceil(total / limit), total });
  } catch (e) { next(e); }
});

// Create a family; each account may belong to only one family.
router.post("/", async (req, res, next) => {
  try {
    const user = await actor(req);
    const name = String(req.body.name || "").normalize("NFKC").trim();
    const description = String(req.body.description || "").trim();
    const image = String(req.body.image || "").trim();
    if (name.length < 2 || name.length > 32 || description.length > 240 || image.length > 500)
      return res.status(400).json({ ok: false, message: "بيانات العائلة غير صحيحة" });
    const existing = await Family.findOne({ members: user._id }).select("_id").lean();
    if (existing) return res.status(409).json({ ok: false, message: "أنت عضو بالفعل في عائلة" });
    const family = await Family.create({ name, description, image, leader: user._id, members: [user._id] });
    res.status(201).json({ ok: true, family: publicFamily(family.toObject()) });
  } catch (e) { next(e); }
});

// Current user's family.
router.get("/mine", async (req, res, next) => {
  try {
    const user = await actor(req);
    const family = await Family.findOne({ members: user._id })
      .populate("leader", "uid displayName avatar")
      .populate("members", "uid displayName avatar").lean();
    res.json({ ok: true, isLeader: !!(family && String(family.leader && family.leader._id || family.leader) === String(user._id)), family: family ? publicFamily(family) : null });
  } catch (e) { next(e); }
});

// Request to join a family.
router.post("/:id/requests", async (req, res, next) => {
  try {
    const user = await actor(req);
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ ok: false, message: "معرّف العائلة غير صحيح" });
    const current = await Family.findOne({ members: user._id }).select("_id").lean();
    if (current) return res.status(409).json({ ok: false, message: "غادر عائلتك الحالية أولاً" });
    const family = await Family.findById(req.params.id);
    if (!family) return res.status(404).json({ ok: false, message: "العائلة غير موجودة" });
    if (family.members.some(x => String(x) === String(user._id))) return res.status(409).json({ ok: false, message: "أنت عضو بالفعل" });
    if (family.requests.some(x => String(x.user) === String(user._id))) return res.status(409).json({ ok: false, message: "طلبك قيد المراجعة بالفعل" });
    family.requests.push({ user: user._id });
    await family.save();
    await FamilyNotification.create({ user: family.leader, family: family._id, type: "join_request", title: "طلب انضمام جديد", message: user.displayName + " طلب الانضمام إلى " + family.name, actor: user._id });
    const io = req.app.get("io");
    if (io) io.to("user:" + String(family.leader)).emit("family:request", { familyId: String(family._id), familyName: family.name, userId: String(user._id), displayName: user.displayName });
    res.status(201).json({ ok: true, requested: true });
  } catch (e) { next(e); }
});

// Leader reviews a join request.
router.patch("/:id/requests/:userId", async (req, res, next) => {
  try {
    const user = await actor(req);
    const { id, userId } = req.params;
    if (!mongoose.isValidObjectId(id) || !mongoose.isValidObjectId(userId)) return res.status(400).json({ ok: false, message: "معرّف غير صحيح" });
    const decision = String(req.body.decision || "");
    if (!["accept", "reject"].includes(decision)) return res.status(400).json({ ok: false, message: "القرار غير صحيح" });
    const family = await Family.findById(id);
    if (!family) return res.status(404).json({ ok: false, message: "العائلة غير موجودة" });
    if (String(family.leader) !== String(user._id)) return res.status(403).json({ ok: false, message: "قائد العائلة فقط يستطيع مراجعة الطلبات" });
    const index = family.requests.findIndex(x => String(x.user) === userId);
    if (index < 0) return res.status(404).json({ ok: false, message: "الطلب غير موجود" });
    if (decision === "accept") {
      const already = await Family.exists({ _id: { $ne: family._id }, members: userId });
      if (already) return res.status(409).json({ ok: false, message: "المستخدم عضو في عائلة أخرى" });
      if (!family.members.some(x => String(x) === userId)) family.members.push(new mongoose.Types.ObjectId(userId));
    }
    family.requests.splice(index, 1);
    await family.save();
    await FamilyNotification.create({ user: userId, family: family._id, type: decision === "accept" ? "request_accepted" : "request_rejected", title: decision === "accept" ? "تم قبول طلبك" : "تم رفض طلبك", message: decision === "accept" ? "تم قبول انضمامك إلى " + family.name : "لم تتم الموافقة على انضمامك إلى " + family.name, actor: user._id });
    const io = req.app.get("io");
    if (io) io.to("user:" + userId).emit("family:request-result", { familyId: String(family._id), familyName: family.name, decision });
    res.json({ ok: true, decision, family: publicFamily(family.toObject()) });
  } catch (e) { next(e); }
});

// Leader may view pending requests.
router.get("/:id/requests", async (req, res, next) => {
  try {
    const user = await actor(req);
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ ok: false, message: "معرّف العائلة غير صحيح" });
    const family = await Family.findById(req.params.id).populate("requests.user", "uid displayName avatar").lean();
    if (!family) return res.status(404).json({ ok: false, message: "العائلة غير موجودة" });
    if (String(family.leader) !== String(user._id)) return res.status(403).json({ ok: false, message: "غير مسموح" });
    res.json({ ok: true, requests: family.requests });
  } catch (e) { next(e); }
});

// A member may leave; the leader must transfer leadership or close the family in a later admin flow.
router.post("/:id/leave", async (req, res, next) => {
  try {
    const user = await actor(req);
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ ok: false, message: "معرّف العائلة غير صحيح" });
    const family = await Family.findById(req.params.id);
    if (!family || !family.members.some(x => String(x) === String(user._id))) return res.status(404).json({ ok: false, message: "أنت لست عضوًا في هذه العائلة" });
    if (String(family.leader) === String(user._id)) return res.status(409).json({ ok: false, message: "قائد العائلة لا يمكنه المغادرة قبل نقل القيادة" });
    family.members = family.members.filter(x => String(x) !== String(user._id));
    await family.save();
    res.json({ ok: true, left: true });
  } catch (e) { next(e); }
});

module.exports = router;
