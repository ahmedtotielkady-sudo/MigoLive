const express = require("express");
const Room = require("../models/Room");
const RoomPresence = require("../models/RoomPresence");
const User = require("../models/User");
const requireAuth = require("../middleware/requireAuth");

const router = express.Router();
router.use(requireAuth);

function view(room, userId) {
  return {
    id: room.roomCode,
    name: room.name,
    description: room.description || "",
    ownerUid: room.owner && room.owner.uid,
    hostUid: null,
    membersCount: Array.isArray(room.members) ? room.members.length : 0,
    capacity: room.capacity || 25,
    micCapacity: room.micCapacity || 24,
    settings: room.settings || {},
    isPrivate: false,
    isMember: (room.members || []).some(id => String(id._id || id) === String(userId)),
    status: room.status,
    createdAt: room.createdAt
  };
}

async function ensurePersonalRoom(user) {
  const room = await Room.findOneAndUpdate(
    { owner: user._id, systemVersion: 2 },
    { $setOnInsert: {
      roomCode: user.uid,
      name: (user.displayName || ("غرفة " + user.uid)).slice(0, 50),
      description: "الغرفة الشخصية",
      owner: user._id,
      members: [user._id],
      capacity: 25,
      isPrivate: false,
      status: "open",
      systemVersion: 2
    }},
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
  return room;
}

router.get("/", async (req, res, next) => {
  try {
    const user = await User.findById(req.auth.sub).select("_id uid displayName status").lean();
    if (!user || user.status !== "active") return res.status(401).json({ ok: false, message: "الحساب غير متاح" });
    await ensurePersonalRoom(user);
    const rooms = await Room.find({ status: "open", systemVersion: 2 })
      .select("roomCode name description owner members capacity micCapacity settings isPrivate status createdAt")
      .populate("owner", "uid displayName")
      .sort({ updatedAt: -1 }).limit(500).lean();
    return res.json({ ok: true, rooms: rooms.map(r => view(r, req.auth.sub)) });
  } catch (error) { return next(error); }
});

// A user always owns exactly one personal room. Repeated create requests return it.
router.post("/", async (req, res, next) => {
  try {
    const user = await User.findById(req.auth.sub).select("_id uid displayName status").lean();
    if (!user || user.status !== "active") return res.status(401).json({ ok: false, message: "الحساب غير متاح" });
    const name = String(req.body.name || user.displayName || ("غرفة " + user.uid)).trim().slice(0, 50);
    if (name.length < 2) return res.status(400).json({ ok: false, message: "اسم الغرفة قصير" });
    const room = await Room.findOneAndUpdate(
      { owner: user._id, systemVersion: 2 },
      { $setOnInsert: {
        roomCode: user.uid, owner: user._id, members: [user._id],
        capacity: 25, isPrivate: false, status: "open", systemVersion: 2
      }, $set: { name } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    ).populate("owner", "uid displayName");
    return res.status(200).json({ ok: true, room: view(room, req.auth.sub) });
  } catch (error) { return next(error); }
});

// Persist owner-controlled room appearance and access settings for every member.
router.patch("/:roomCode/settings", async (req, res, next) => {
  try {
    const roomCode = Number(req.params.roomCode);
    if (!Number.isSafeInteger(roomCode)) return res.status(400).json({ ok: false, message: "رقم الغرفة غير صحيح" });
    const room = await Room.findOne({ roomCode, systemVersion: 2, status: "open" });
    if (!room) return res.status(404).json({ ok: false, message: "الغرفة غير موجودة" });
    if (String(room.owner) !== String(req.auth.sub)) return res.status(403).json({ ok: false, message: "مالك الغرفة فقط يمكنه تعديل هذه الإعدادات" });
    const body = req.body || {}, settings = Object.assign({}, room.settings || {});
    if (Object.prototype.hasOwnProperty.call(body, "name")) {
      const name = String(body.name || "").trim();
      if (name.length < 2 || name.length > 50) return res.status(400).json({ ok: false, message: "اسم الغرفة يجب أن يكون من 2 إلى 50 حرفاً" });
      room.name = name;
    }
    for (const key of ["mgr", "lucky", "free"]) if (Object.prototype.hasOwnProperty.call(body, key)) {
      if (typeof body[key] !== "boolean") return res.status(400).json({ ok: false, message: "قيمة إعداد غير صحيحة" });
      settings[key] = body[key];
    }
    if (Object.prototype.hasOwnProperty.call(body, "vipMin")) {
      const level = Number(body.vipMin);
      if (!Number.isInteger(level) || level < 0 || level > 13) return res.status(400).json({ ok: false, message: "مستوى VIP غير صحيح" });
      settings.vipMin = level;
    }
    for (const key of ["background", "image"]) if (Object.prototype.hasOwnProperty.call(body, key)) {
      const value = String(body[key] || "");
      if (value.length > 1500000 || (value && !/^(#[0-9a-f]{3,8}|data:image\\/(png|jpeg|webp|gif);base64,[a-z0-9+/=]+)$/i.test(value))) return res.status(400).json({ ok: false, message: "صورة الغرفة غير صالحة أو كبيرة جداً" });
      settings[key] = value;
    }
    if (Object.prototype.hasOwnProperty.call(body, "passwordHash")) {
      const value = String(body.passwordHash || "");
      if (value.length > 300) return res.status(400).json({ ok: false, message: "كلمة المرور غير صالحة" });
      room.passwordHash = value;
      room.isPrivate = Boolean(value);
    }
    room.settings = settings;
    await room.save();
    const payload = { roomCode, name: room.name, isPrivate: room.isPrivate, settings, updatedAt: room.updatedAt };
    const io = req.app.get("io");
    if (io) io.to("room:" + roomCode).emit("room:settings-updated", payload);
    return res.json({ ok: true, ...payload });
  } catch (error) { return next(error); }
});

// Room owner controls the visible microphone-seat count (1..24).
router.patch("/:roomCode/mic-capacity", async (req, res, next) => {
  try {
    const roomCode = Number(req.params.roomCode);
    const micCapacity = Number(req.body.micCapacity);
    if (!Number.isSafeInteger(roomCode) || !Number.isInteger(micCapacity) || micCapacity < 1 || micCapacity > 24) {
      return res.status(400).json({ ok: false, message: "عدد المايكات يجب أن يكون من 1 إلى 24" });
    }
    const room = await Room.findOne({ roomCode, systemVersion: 2, status: "open" });
    if (!room) return res.status(404).json({ ok: false, message: "الغرفة غير موجودة" });
    if (String(room.owner) !== String(req.auth.sub)) {
      return res.status(403).json({ ok: false, message: "مالك الغرفة فقط يمكنه تغيير عدد المايكات" });
    }
    const current = room.micCapacity || 24;
    if (micCapacity < current) room.speakerSeats = (room.speakerSeats || []).filter(seat => seat.seat <= micCapacity);
    room.micCapacity = micCapacity;
    await room.save();
    const payload = { roomCode, micCapacity, updatedAt: room.updatedAt };
    const io = req.app.get("io");
    if (io) io.to("room:" + roomCode).emit("room:mic-capacity-updated", payload);
    return res.json({ ok: true, ...payload });
  } catch (error) { return next(error); }
});

router.post("/:roomCode/join", async (req, res, next) => {
  try {
    const roomCode = Number(req.params.roomCode);
    if (!Number.isSafeInteger(roomCode)) return res.status(400).json({ ok: false, message: "رقم الغرفة غير صحيح" });
    const room = await Room.findOneAndUpdate(
      { roomCode, status: "open", systemVersion: 2, members: { $ne: req.auth.sub },
        $expr: { $lt: [{ $size: { $ifNull: ["$members", []] } }, "$capacity"] } },
      { $addToSet: { members: req.auth.sub } },
      { new: true }
    ).populate("owner", "uid displayName");
    const existing = room || await Room.findOne({ roomCode, status: "open", systemVersion: 2, members: req.auth.sub })
      .populate("owner", "uid displayName");
    if (!existing) return res.status(404).json({ ok: false, message: "الغرفة غير موجودة أو ممتلئة" });
    return res.json({ ok: true, room: view(existing, req.auth.sub) });
  } catch (error) { return next(error); }
});

router.post("/:roomCode/leave", async (req, res, next) => {
  try {
    const roomCode = Number(req.params.roomCode);
    const room = await Room.findOne({ roomCode, status: "open", systemVersion: 2 });
    if (!room) return res.status(404).json({ ok: false, message: "الغرفة غير موجودة" });
    if (String(room.owner) === String(req.auth.sub)) {
      return res.status(409).json({ ok: false, message: "صاحب الغرفة لا يغادر غرفته؛ يمكنه إغلاقها من إعدادات الغرفة" });
    }
    const wasHost = String(room.hostUser || "") === req.auth.sub;
    room.members.pull(req.auth.sub);
    if (wasHost) room.hostUser = null;
    room.speakerSeats = (room.speakerSeats || []).filter(seat => String(seat.userId) !== String(req.auth.sub));
    await room.save();
    await RoomPresence.deleteMany({ roomCode, userId: req.auth.sub });
    const io = req.app.get("io");
    if (io) {
      io.to("room:" + roomCode).emit("room:peer-left", { uid: Number(req.auth.uid), reason: "left" });
      io.to("room:" + roomCode).emit("mic:state", { uid: Number(req.auth.uid), enabled: false });
      if (wasHost) io.to("room:" + roomCode).emit("room:host-account", { uid: null });
      const peers = await io.in("room:" + roomCode).fetchSockets();
      for (const peer of peers) if (String(peer.auth?.sub) === String(req.auth.sub)) {
        peer.leave("room:" + roomCode); peer.data.roomCode = null;
      }
    }
    return res.json({ ok: true, closed: false });
  } catch (error) { return next(error); }
});

module.exports = router;
