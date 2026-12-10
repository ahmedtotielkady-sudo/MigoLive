const express = require("express");
const { AccessToken, TrackSource } = require("livekit-server-sdk");
const Room = require("../models/Room");
const User = require("../models/User");
const requireAuth = require("../middleware/requireAuth");

const router = express.Router();
router.use(requireAuth);

// Short-lived owner-only token for the official LiveKit Connection Test page.
// Never exposes the API key or secret; the token expires after five minutes.
router.post("/diagnostic-token", async (req, res, next) => {
  try {
    const user = await User.findById(req.auth.sub).select("_id role status").lean();
    if (!user || user.status !== "active" || !["owner", "admin"].includes(user.role)) {
      return res.status(403).json({ ok: false, message: "غير مسموح بإنشاء رمز اختبار الصوت" });
    }

    const livekitUrl = String(process.env.LIVEKIT_URL || "").trim();
    const apiKey = String(process.env.LIVEKIT_API_KEY || "").trim();
    const apiSecret = String(process.env.LIVEKIT_API_SECRET || "").trim();
    if (!livekitUrl || !apiKey || !apiSecret) {
      return res.status(503).json({ ok: false, message: "إعدادات LiveKit غير مكتملة على الخادم" });
    }

    const roomName = "migo-diagnostic-" + require("crypto").randomBytes(6).toString("hex");
    const accessToken = new AccessToken(apiKey, apiSecret, {
      identity: "migo-diagnostic-" + String(user._id),
      ttl: "5m"
    });
    accessToken.addGrant({
      roomJoin: true,
      room: roomName,
      canSubscribe: true,
      canPublish: true,
      canPublishSources: [TrackSource.MICROPHONE],
      canPublishData: false
    });

    const token = await accessToken.toJwt();
    res.set("Cache-Control", "no-store");
    return res.json({ ok: true, serverUrl: livekitUrl, roomName, token, expiresInSeconds: 300 });
  } catch (error) {
    return next(error);
  }
});

router.post("/:roomCode/token", async (req, res, next) => {
  try {
    const livekitUrl = String(process.env.LIVEKIT_URL || "").trim();
    const apiKey = String(process.env.LIVEKIT_API_KEY || "").trim();
    const apiSecret = String(process.env.LIVEKIT_API_SECRET || "").trim();
    if (!livekitUrl || !apiKey || !apiSecret) {
      return res.status(503).json({ ok: false, message: "خدمة الصوت الجديدة غير مهيأة بعد" });
    }

    const roomCode = Number(req.params.roomCode);
    if (!Number.isSafeInteger(roomCode)) {
      return res.status(400).json({ ok: false, message: "رقم الغرفة غير صحيح" });
    }

    const [room, user] = await Promise.all([
      Room.findOne({ roomCode, status: "open", systemVersion: 2 }).select("roomCode owner members speakerSeats").lean(),
      User.findById(req.auth.sub).select("_id uid role status").lean()
    ]);
    if (!room || !user || user.status !== "active" || !room.members.some(id => String(id) === String(user._id))) {
      return res.status(403).json({ ok: false, message: "يجب أن تكون عضوًا في الغرفة أولاً" });
    }

    const canPublish = false; // Publish is granted only after the realtime mic lease is acquired.
    const roomName = "migo-room-" + roomCode;
    const identity = "migo-user-" + String(user._id);

    const accessToken = new AccessToken(apiKey, apiSecret, {
      identity,
      ttl: "15m"
    });
    accessToken.addGrant({
      roomJoin: true,
      room: roomName,
      canSubscribe: true,
      canPublish,
      canPublishSources: [TrackSource.MICROPHONE],
      canPublishData: false
    });

    const token = await accessToken.toJwt();
    res.set("Cache-Control", "no-store");
    return res.json({
      ok: true,
      serverUrl: livekitUrl,
      token,
      roomName,
      canPublish
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
