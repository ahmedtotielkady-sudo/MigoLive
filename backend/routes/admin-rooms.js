const express = require("express");
const requireAuth = require("../middleware/requireAuth");
const User = require("../models/User");
const Room = require("../models/Room");
const RoomPresence = require("../models/RoomPresence");
const RoomActivity = require("../models/RoomActivity");
const MicLease = require("../models/MicLease");
const RoomMessage = require("../models/RoomMessage");
const AdminAuditLog = require("../models/AdminAuditLog");
const { RoomServiceClient } = require("livekit-server-sdk");

async function removeLiveKitRoom(roomCode) {
  if (!process.env.LIVEKIT_URL || !process.env.LIVEKIT_API_KEY || !process.env.LIVEKIT_API_SECRET) return;
  const service = new RoomServiceClient(
    process.env.LIVEKIT_URL.replace(/^wss:/i, "https:").replace(/^ws:/i, "http:"),
    process.env.LIVEKIT_API_KEY,
    process.env.LIVEKIT_API_SECRET
  );
  try { await service.deleteRoom("migo-room-" + Number(roomCode)); }
  catch (error) { console.warn("LiveKit room cleanup failed:", error && error.message ? error.message : error); }
}

const router = express.Router();
router.use(requireAuth);
router.use(async (req, res, next) => {
  try {
    const actor = await User.findById(req.auth.sub).select("role status").lean();
    if (!actor || actor.status !== "active" || actor.role !== "owner") {
      return res.status(403).json({ ok: false, message: "هذه الإدارة متاحة لمالك التطبيق فقط" });
    }
    next();
  } catch (error) { next(error); }
});

function roomSummary(room) {
  return {
    roomCode: room.roomCode, name: room.name, status: room.status,
    owner: room.owner && typeof room.owner === "object" ? {
      uid: room.owner.uid, name: room.owner.displayName || room.owner.username || ""
    } : null,
    hostUser: room.hostUser && typeof room.hostUser === "object" ? {
      uid: room.hostUser.uid, name: room.hostUser.displayName || room.hostUser.username || ""
    } : null,
    membersCount: Array.isArray(room.members) ? room.members.length : 0,
    createdAt: room.createdAt, updatedAt: room.updatedAt
  };
}

router.get("/", async (req, res, next) => {
  try {
    const page = Math.max(1, Math.min(10000, Number.parseInt(req.query.page, 10) || 1));
    const limit = Math.max(1, Math.min(100, Number.parseInt(req.query.limit, 10) || 30));
    const q = String(req.query.q || "").trim().slice(0, 50);
    const filter = { systemVersion: 2 };
    if (q) {
      const code = Number(q);
      filter.$or = [{ name: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } }];
      if (Number.isSafeInteger(code) && code > 0) filter.$or.push({ roomCode: code });
    }
    if (["open", "closed"].includes(String(req.query.status || ""))) filter.status = String(req.query.status);
    const [rooms, total] = await Promise.all([
      Room.find(filter).select("roomCode name status owner hostUser members createdAt updatedAt")
        .populate("owner", "uid displayName username").populate("hostUser", "uid displayName username")
        .sort({ updatedAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Room.countDocuments(filter)
    ]);
    res.json({ ok: true, rooms: rooms.map(roomSummary), page, limit, total });
  } catch (error) { next(error); }
});

router.patch("/:roomCode/status", async (req, res, next) => {
  try {
    const roomCode = Number(req.params.roomCode);
    const status = String((req.body || {}).status || "");
    if (!Number.isSafeInteger(roomCode) || !["open", "closed"].includes(status)) {
      return res.status(400).json({ ok: false, message: "رقم الغرفة أو الحالة غير صحيح" });
    }
    const room = await Room.findOneAndUpdate(
      { roomCode, systemVersion: 2 },
      { $set: { status } }, { new: true }
    ).select("roomCode name status owner hostUser members").lean();
    if (!room) return res.status(404).json({ ok: false, message: "الغرفة غير موجودة" });
    await AdminAuditLog.create({
      actorUserId: req.auth.sub, action: status === "closed" ? "room.suspended" : "room.reopened",
      targetType: "room", targetId: String(roomCode),
      reason: String((req.body || {}).reason || "").slice(0, 500),
      metadata: { roomCode, status }
    });
    const io = req.app.get("io");
    if (io) {
      io.to("room:" + roomCode).emit(status === "closed" ? "room:closed-by-owner" : "room:reopened-by-owner", { roomCode });
      io.emit("owner:rooms-updated", { roomCode, status, changedAt: new Date().toISOString() });
    }
    if (status === "closed") {
      await Promise.all([
        RoomPresence.deleteMany({ roomCode }),
        RoomActivity.updateMany({ roomCode, endedAt: null }, { $set: { endedAt: new Date() } }),
        MicLease.deleteMany({ roomCode }),
        removeLiveKitRoom(roomCode)
      ]);
    }
    res.json({ ok: true, room: roomSummary(room) });
  } catch (error) { next(error); }
});

router.delete("/:roomCode", async (req, res, next) => {
  try {
    const roomCode = Number(req.params.roomCode);
    if (!Number.isSafeInteger(roomCode)) return res.status(400).json({ ok: false, message: "رقم الغرفة غير صحيح" });
    const room = await Room.findOne({ roomCode, systemVersion: 2 }).select("roomCode name members").lean();
    if (!room) return res.status(404).json({ ok: false, message: "الغرفة غير موجودة" });
    const io = req.app.get("io");
    if (io) {
      io.to("room:" + roomCode).emit("room:deleted-by-owner", { roomCode });
      io.emit("owner:rooms-updated", { roomCode, deleted: true, changedAt: new Date().toISOString() });
    }
    await Promise.all([
      Room.deleteOne({ _id: room._id }),
      RoomPresence.deleteMany({ roomCode }),
      RoomActivity.updateMany({ roomCode, endedAt: null }, { $set: { endedAt: new Date() } }),
      MicLease.deleteMany({ roomCode }),
      RoomMessage.deleteMany({ roomCode }),
      removeLiveKitRoom(roomCode)
    ]);
    await AdminAuditLog.create({
      actorUserId: req.auth.sub, action: "room.deleted", targetType: "room",
      targetId: String(roomCode), reason: String((req.body || {}).reason || "").slice(0, 500),
      metadata: { roomCode, roomName: room.name, memberCount: (room.members || []).length }
    });
    res.json({ ok: true, deleted: { roomCode, name: room.name } });
  } catch (error) { next(error); }
});

module.exports = router;
