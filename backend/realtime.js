const { Server } = require("socket.io");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const Room = require("./models/Room");
const MaintenancePolicy = require("./models/MaintenancePolicy");
const User = require("./models/User");
const MicLease = require("./models/MicLease");
const RoomPresence = require("./models/RoomPresence");
const RoomActivity = require("./models/RoomActivity");
const RoomMessage = require("./models/RoomMessage");
const StorePurchase = require("./models/StorePurchase");
const AppSettings = require("./models/AppSettings");
const { RoomServiceClient, TrackSource } = require("livekit-server-sdk");

function attachRealtime(httpServer, allowedOrigins) {
  const capacitorOrigins = new Set(["https://localhost", "http://localhost", "capacitor://localhost"]);
  const originAllowed = (origin) => !origin || allowedOrigins.includes(origin) || capacitorOrigins.has(origin);
  const io = new Server(httpServer, {
    cors: {
      origin(origin, callback) {
        if (originAllowed(origin)) return callback(null, true);
        return callback(new Error("Origin is not allowed by CORS"));
      },
      methods: ["GET", "POST"]
    },
    transports: ["websocket", "polling"],
    pingInterval: 25000,
    pingTimeout: 20000
  });

  io.use(async (socket, next) => {
    try {
      const token = String(socket.handshake.auth?.token || "");
      if (!token) return next(new Error("AUTH_REQUIRED"));
      const claims = jwt.verify(token, process.env.JWT_SECRET, {
        issuer: "migolive-api", audience: "migolive-app"
      });
      if (!claims.sid) return next(new Error("SESSION_REPLACED"));
      const active = await User.exists({
        _id: claims.sub,
        status: { $ne: "banned" },
        activeSessionId: claims.sid,
        activeSessionExpiresAt: { $gt: new Date() }
      });
      if (!active) return next(new Error("SESSION_REPLACED"));
      socket.auth = claims;
      // Only trusted owner/admin sessions join the private owner notification room.
      const account = await User.findById(claims.sub).select("role status").lean();
      socket.data.isOwner = !!(account && account.role === "owner" && account.status === "active");
      if (account && (account.role === "owner" || account.role === "admin")) socket.data.isPrivileged = true;
      const maintenance = await MaintenancePolicy.findById("global").lean();
      const now = new Date();
      const maintenanceActive = !!(maintenance && maintenance.enabled === true &&
        (!maintenance.startsAt || now >= new Date(maintenance.startsAt)) &&
        (!maintenance.endsAt || now < new Date(maintenance.endsAt)));
      if (maintenanceActive && !socket.data.isOwner) return next(new Error("MAINTENANCE_MODE"));
      next();
    } catch (_error) { next(new Error("INVALID_TOKEN")); }
  });

  // The LiveKit SFU carries audio; Socket.IO remains the authority for seats and mic leases.
  const livekitReady = Boolean(process.env.LIVEKIT_URL && process.env.LIVEKIT_API_KEY && process.env.LIVEKIT_API_SECRET);
  const livekit = livekitReady
    ? new RoomServiceClient(
        process.env.LIVEKIT_URL.replace(/^wss:/i, "https:").replace(/^ws:/i, "http:"),
        process.env.LIVEKIT_API_KEY,
        process.env.LIVEKIT_API_SECRET
      )
    : null;
  async function livekitPublish(roomCode, userId, enabled) {
    if (!livekit) throw new Error("LIVEKIT_NOT_CONFIGURED");
    await livekit.updateParticipant("migo-room-" + roomCode, "migo-user-" + String(userId), {
      canSubscribe: true, canPublish: Boolean(enabled), canPublishSources: [TrackSource.MICROPHONE], canPublishData: false
    });
  }
  async function livekitRemove(roomCode, userId) {
    if (!livekit) return;
    try {
      await livekit.removeParticipant("migo-room-" + roomCode, "migo-user-" + String(userId));
    } catch (error) {
      // A participant may already have left or may never have completed joining.
      // Cleanup is idempotent; do not report this expected state as a server error.
      const message = String(error && error.message || "").toLowerCase();
      if (!message.includes("participant does not exist") && !message.includes("participant not found")) {
        console.warn("LiveKit remove participant:", error.message);
      }
    }
  }
  async function livekitRevoke(roomCode, userId) {
    if (!livekit) return;
    try { await livekitPublish(roomCode, userId, false); }
    catch (error) {
      // Revoking a participant that has already disconnected is a successful no-op.
      const message = String(error && error.message || "").toLowerCase();
      if (!message.includes("participant does not exist") && !message.includes("participant not found")) {
        console.warn("LiveKit revoke publish:", error.message);
      }
    }
  }

  const socketRooms = new Map();
  const mutedUsers = new Map();
  // MongoDB-backed microphone leases enforce one active mic across all API replicas.
  // The local map is only used to renew leases owned by this process.
  const activeMicSockets = new Map();
  const MIC_LEASE_MS = 45_000;
  const MIC_RENEW_MS = 15_000;

  function micKey(roomCode, userId) {
    return String(roomCode) + ":" + String(userId);
  }

  async function acquireMic(roomCode, userId, socketId) {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + MIC_LEASE_MS);
    try {
      const lease = await MicLease.findOneAndUpdate(
        {
          roomCode: Number(roomCode),
          userId,
          $or: [{ socketId }, { expiresAt: { $lte: now } }]
        },
        { $set: { socketId, expiresAt } },
        { new: true, upsert: true, setDefaultsOnInsert: true }
      ).lean();
      if (!lease || lease.socketId !== socketId) return false;
      activeMicSockets.set(micKey(roomCode, userId), { roomCode: Number(roomCode), userId: String(userId), socketId });
      return true;
    } catch (error) {
      // A concurrent upsert for the unique room/account key means another socket won.
      if (error && error.code === 11000) return false;
      throw error;
    }
  }

  async function releaseMic(roomCode, userId, socketId) {
    const key = micKey(roomCode, userId);
    const local = activeMicSockets.get(key);
    if (!socketId || (local && local.socketId === socketId)) activeMicSockets.delete(key);
    const filter = { roomCode: Number(roomCode), userId };
    if (socketId) filter.socketId = socketId;
    await MicLease.deleteOne(filter);
  }

  const micLeaseRenewal = setInterval(async () => {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + MIC_LEASE_MS);
    for (const lease of activeMicSockets.values()) {
      try {
        const result = await MicLease.updateOne(
          { roomCode: lease.roomCode, userId: lease.userId, socketId: lease.socketId },
          { $set: { expiresAt } }
        );
        if (!result.matchedCount) activeMicSockets.delete(micKey(lease.roomCode, lease.userId));
      } catch (error) {
        console.error("Mic lease renewal failed:", error.message);
      }
    }
  }, MIC_RENEW_MS);
  if (typeof micLeaseRenewal.unref === "function") micLeaseRenewal.unref();

  async function memberContext(socket, roomCode) {
    const room = await Room.findOne({ roomCode: Number(roomCode), status: "open", systemVersion: 2 })
      .select("roomCode owner hostUser members speakerSeats settings").lean();
    if (!room || !room.members.some(id => String(id) === socket.auth.sub)) return null;
    const user = await User.findById(socket.auth.sub).select("uid displayName role").lean();
    if (!user) return null;
    const settings = room.settings || {};
    const appointedHost = Array.isArray(settings.hostUids) && settings.hostUids.map(Number).includes(Number(user.uid));
    const appointedAdmin = Array.isArray(settings.adminUids) && settings.adminUids.map(Number).includes(Number(user.uid));
    const isOwner = String(room.owner) === socket.auth.sub;
    const isHost = String(room.hostUser || "") === socket.auth.sub || appointedHost;
    const isRoomAdmin = appointedAdmin || user.role === "admin" || user.role === "owner";
    return { room, user, isOwner, isHost, isRoomAdmin, isController: isOwner || isHost || isRoomAdmin, isAdmin: isRoomAdmin };
  }

async function seatSnapshot(room) {
    const source = Array.isArray(room.speakerSeats) ? room.speakerSeats : [];
    const ids = [...new Set(source.map(s => String(s.userId)))];
    const users = await User.find({ _id: { $in: ids } }).select("_id uid").lean();
    const uidById = new Map(users.map(u => [String(u._id), u.uid]));
    // A user can occupy only one speaker seat. Prefer the last valid seat
    // if legacy data contains duplicates, and never emit duplicate UI entries.
    const byUser = new Map();
    const usedSeats = new Set();
    for (const s of source) {
      const key = String(s.userId);
      const uid = uidById.get(key);
      const seat = Number(s.seat);
      if (!uid || !Number.isInteger(seat) || seat < 1 || seat > 24) continue;
      if (byUser.has(key)) {
        const previous = byUser.get(key);
        usedSeats.delete(previous.seat);
      }
      if (usedSeats.has(seat)) continue;
      byUser.set(key, { seat, uid });
      usedSeats.add(seat);
    }
    return [...byUser.values()];
  }

    function emitRoom(roomCode, event, payload, exceptSocket) {
    const target = io.to("room:" + roomCode);
    if (exceptSocket) target.except(exceptSocket).emit(event, payload);
    else target.emit(event, payload);
  }

  io.on("connection", socket => {
    // Re-check on every incoming event so already-connected clients cannot
    // continue room, mic, or game realtime actions during maintenance.
    socket.use(async (_packet, next) => {
      try {
        if (socket.data.isOwner) return next();
        const maintenance = await MaintenancePolicy.findById("global").lean();
        const now = new Date();
        const active = !!(maintenance && maintenance.enabled === true &&
          (!maintenance.startsAt || now >= new Date(maintenance.startsAt)) &&
          (!maintenance.endsAt || now < new Date(maintenance.endsAt)));
        if (active) return next(new Error("MAINTENANCE_MODE"));
        return next();
      } catch (error) { return next(error); }
    });
    socket.join("user:" + String(socket.auth.sub));
    if (socket.data.isPrivileged) socket.join("owners");
    socket.join("game:veggie");
    socket.on("room:heartbeat", async (_payload = {}, ack = () => {}) => {
      try {
        const roomCode = socket.data.roomCode;
        if (!roomCode) return ack({ ok: false, error: "NOT_IN_ROOM" });
        const now = new Date();
        const result = await RoomPresence.updateOne(
          { roomCode: Number(roomCode), userId: socket.auth.sub, socketId: socket.id },
          { $set: { expiresAt: new Date(Date.now() + 60_000) } }
        );
        if (result.matchedCount) {
          const room = await Room.findOne({ roomCode: Number(roomCode), status: "open", systemVersion: 2 })
            .select("owner hostUser settings").lean();
          const user = await User.findById(socket.auth.sub).select("uid displayName").lean();
          const appointedHosts = Array.isArray(room && room.settings && room.settings.hostUids) ? room.settings.hostUids.map(Number) : [];
          const isHost = !!(room && user && (
            String(room.owner) === String(socket.auth.sub) ||
            String(room.hostUser || "") === String(socket.auth.sub) ||
            appointedHosts.includes(Number(user.uid))
          ));
          if (isHost) {
            await RoomActivity.updateOne(
              { socketId: socket.id, roomCode: Number(roomCode), userId: socket.auth.sub, endedAt: null, isHost: true },
              { $setOnInsert: {
                roomCode: Number(roomCode), userId: socket.auth.sub, socketId: socket.id,
                uid: user.uid, displayName: user.displayName || "", startedAt: now
              }, $set: { lastHeartbeatAt: now, isHost: true } },
              { upsert: true, setDefaultsOnInsert: true }
            );
          } else {
            await RoomActivity.updateOne(
              { socketId: socket.id, roomCode: Number(roomCode), userId: socket.auth.sub, endedAt: null, isHost: true },
              { $set: { endedAt: now, lastHeartbeatAt: now } }
            );
          }
        }
        return ack({ ok: result.matchedCount > 0 });
      } catch (_error) { return ack({ ok: false, error: "SERVER_ERROR" }); }
    });

    socket.on("room:join", async (payload = {}, ack = () => {}) => {
      try {
        const roomCode = Number(payload.roomCode);
        if (!Number.isSafeInteger(roomCode)) return ack({ ok: false, error: "INVALID_ROOM" });
        let ctx = await memberContext(socket, roomCode);
        // Public rooms can be joined directly from a deep link or a stale room card.
        // Persist membership before registering presence so every device sees the same roster.
        if (!ctx) {
          const roomBeforeJoin = await Room.findOne({ roomCode, status: "open", systemVersion: 2 })
            .select("_id isPrivate capacity members settings").lean();
          if (!roomBeforeJoin) return ack({ ok: false, error: "ROOM_NOT_FOUND" });
          const kickedUids = Array.isArray(roomBeforeJoin.settings?.kickedUids) ? roomBeforeJoin.settings.kickedUids : [];
          const joiningUser = await User.findById(socket.auth.sub).select("uid").lean();
          if (joiningUser && kickedUids.includes(Number(joiningUser.uid))) return ack({ ok: false, error: "ROOM_KICKED" });
          if (roomBeforeJoin.isPrivate) return ack({ ok: false, error: "NOT_ROOM_MEMBER" });
          const joinedRoom = await Room.findOneAndUpdate(
            {
              _id: roomBeforeJoin._id, status: "open", systemVersion: 2, isPrivate: false,
              members: { $ne: socket.auth.sub },
              $expr: { $lt: [{ $size: { $ifNull: ["$members", []] } }, "$capacity"] }
            },
            { $addToSet: { members: socket.auth.sub } },
            { new: true }
          );
          const alreadyMember = await Room.exists({ _id: roomBeforeJoin._id, members: socket.auth.sub });
          if (!joinedRoom && !alreadyMember) return ack({ ok: false, error: "SEATS_FULL" });
          ctx = await memberContext(socket, roomCode);
        }
        if (!ctx) return ack({ ok: false, error: "NOT_ROOM_MEMBER" });
        const key = String(roomCode);
        const previous = socketRooms.get(socket.id);
        if (previous && previous !== key) {
          await releaseMic(previous, socket.auth.sub, socket.id);
          socket.leave("room:" + previous);
          await RoomPresence.deleteOne({ roomCode: Number(previous), userId: socket.auth.sub, socketId: socket.id });
          await RoomActivity.updateOne(
            { socketId: socket.id, roomCode: Number(previous), userId: socket.auth.sub, endedAt: null },
            { $set: { endedAt: new Date(), lastHeartbeatAt: new Date() } }
          );
          try {
            // Another device/tab for this account may still be in the old room.
            // Do not revoke its LiveKit participant or remove its shared speaker seat.
            // MongoDB presence is shared across API replicas; the local Socket.IO
            // adapter cannot see sockets connected to another Railway replica.
            const sameUserStillPresent = await RoomPresence.exists({
              roomCode: Number(previous),
              userId: socket.auth.sub,
              socketId: { $ne: socket.id },
              expiresAt: { $gt: new Date() }
            });
            if (!sameUserStillPresent) {
              await livekitRemove(previous, socket.auth.sub);
              const previousRoom = await Room.findOneAndUpdate(
                { roomCode: Number(previous), status: "open", systemVersion: 2 },
                { $pull: { speakerSeats: { userId: ctx.user._id } } },
                { new: true }
              ).select("speakerSeats").lean();
              if (previousRoom) emitRoom(previous, "seats:state", {
                seats: await seatSnapshot(previousRoom)
              });
              emitRoom(previous, "mic:state", { uid: ctx.user.uid, enabled: false });
              emitRoom(previous, "hand:state", { uid: ctx.user.uid, raised: false });
              emitRoom(previous, "room:peer-left", { socketId: socket.id, uid: socket.auth.uid });
            }
          } catch (_cleanupError) { /* switching rooms must continue */ }
        }
        socketRooms.set(socket.id, key);
        socket.data.roomCode = roomCode;
        socket.data.uid = ctx.user.uid;
        socket.data.displayName = ctx.user.displayName;
        socket.join("room:" + key);
        const presenceExpiry = new Date(Date.now() + 60_000);
        await RoomPresence.findOneAndUpdate(
          { roomCode: Number(roomCode), userId: ctx.user._id, socketId: socket.id },
          { $set: {
            uid: ctx.user.uid,
            displayName: ctx.user.displayName || "",
            expiresAt: presenceExpiry
          } },
          { upsert: true, new: true, setDefaultsOnInsert: true }
        );
        if (ctx.isHost || ctx.isOwner) {
          const activityNow = new Date();
          await RoomActivity.updateOne(
            { socketId: socket.id, roomCode: Number(roomCode), userId: ctx.user._id, endedAt: null, isHost: true },
            { $setOnInsert: {
              roomCode: Number(roomCode), userId: ctx.user._id, socketId: socket.id,
              uid: ctx.user.uid, displayName: ctx.user.displayName || "",
              startedAt: activityNow
            }, $set: { lastHeartbeatAt: activityNow, isHost: true } },
            { upsert: true, setDefaultsOnInsert: true }
          );
        }
        const activePresence = await RoomPresence.find({
          roomCode: Number(roomCode),
          expiresAt: { $gt: new Date() },
          userId: { $in: ctx.room.members }
        }).select("userId uid displayName").sort({ createdAt: 1 }).lean();
        const onlineByUser = new Map();
        for (const peer of activePresence) {
          onlineByUser.set(String(peer.userId), {
            uid: peer.uid,
            displayName: String(peer.displayName || ""),
            isOwner: String(peer.userId) === String(ctx.room.owner),
            isHost: String(peer.userId) === String(ctx.room.hostUser || "")
          });
        }
        const online = [...onlineByUser.values()];
        const peers = online.filter(peer => Number(peer.uid) !== Number(ctx.user.uid));
        // Full roster snapshots make every client converge on the same room membership,
        // even if an individual peer-joined event was missed during a reconnect.
        emitRoom(roomCode, "room:roster", { roomCode, online });
        /* Keep Socket.IO room membership for same-process signaling; MongoDB presence
           is the cross-replica source of truth for the visible online roster. */
        socket.data.chatJoinedAt = new Date();
        ack({ ok: true, roomCode, socketId: socket.id, uid: ctx.user.uid, isOwner: ctx.isOwner, isHost: ctx.isHost, hostUid: ctx.room.hostUser ? (await User.findById(ctx.room.hostUser).select("uid").lean())?.uid || null : null, peers, online, lockedSeats: Array.isArray(ctx.room.settings?.micLockedSeats) ? ctx.room.settings.micLockedSeats : [], mutedUids: Array.isArray(ctx.room.settings?.mutedUids) ? ctx.room.settings.mutedUids : [], seats: await seatSnapshot(ctx.room), chat: [] });
        socket.to("room:" + key).emit("room:peer-joined", {
          socketId: socket.id, uid: ctx.user.uid, displayName: ctx.user.displayName, isOwner: ctx.isOwner
        });
      } catch (_error) { ack({ ok: false, error: "SERVER_ERROR" }); }
    });

    socket.on("room:store-effects:request", async (_payload = {}, ack = () => {}) => {
      try {
        const roomCode = Number(socket.data.roomCode);
        if (!Number.isSafeInteger(roomCode) || !await memberContext(socket, roomCode)) {
          return ack({ ok: false, error: "NOT_IN_ROOM" });
        }
        const now = new Date();
        const [purchases, settings] = await Promise.all([
          StorePurchase.find({ userId: socket.auth.sub, activated: true, expiresAt: { $gt: now } }).lean(),
          AppSettings.findById("global").lean()
        ]);
        const catalog = Array.isArray(settings && settings.public && settings.public.storeItems)
          ? settings.public.storeItems : [];
        const effects = purchases.map(purchase => {
          const item = catalog.find(entry => String(entry.id) === String(purchase.itemId) && entry.active !== false);
          if (!item || !["frame", "entrance", "badge", "decoration"].includes(String(item.type))) return null;
          return { itemId: String(item.id), name: String(item.name || "عنصر"), type: String(item.type),
            icon: String(item.icon || "🎁"), style: String(item.style || "default"),
            expiresAt: purchase.expiresAt };
        }).filter(Boolean);
        emitRoom(roomCode, "room:store-effects", { roomCode, uid: Number(socket.data.uid), displayName: String(socket.data.displayName || ""),
          effects });
        return ack({ ok: true, effects });
      } catch (_error) { return ack({ ok: false, error: "SERVER_ERROR" }); }
    });

    socket.on("room:leave", async (_payload = {}, ack = () => {}) => {
      try {
        const roomCode = socketRooms.get(socket.id);
        if (!roomCode) { socket.data.roomCode = null; return ack({ ok: true }); }
        await releaseMic(roomCode, socket.auth.sub, socket.id);
        await RoomPresence.deleteOne({ roomCode: Number(roomCode), userId: socket.auth.sub, socketId: socket.id });
        await RoomActivity.updateOne(
          { socketId: socket.id, roomCode: Number(roomCode), userId: socket.auth.sub, endedAt: null },
          { $set: { endedAt: new Date(), lastHeartbeatAt: new Date() } }
        );
        socket.leave("room:" + roomCode);
        socketRooms.delete(socket.id);
        socket.data.roomCode = null;
        socket.data.chatJoinedAt = null;
        const anotherSession = await RoomPresence.exists({
          roomCode: Number(roomCode), userId: socket.auth.sub, expiresAt: { $gt: new Date() }
        });
        if (!anotherSession) {
          await livekitRemove(roomCode, socket.auth.sub);
          emitRoom(roomCode, "room:peer-left", { socketId: socket.id, uid: socket.auth.uid });
          emitRoom(roomCode, "mic:state", { uid: socket.auth.uid, enabled: false });
          emitRoom(roomCode, "hand:state", { uid: socket.auth.uid, raised: false });
          const user = await User.findById(socket.auth.sub).select("_id").lean();
          if (user) {
            const updatedRoom = await Room.findOneAndUpdate(
              { roomCode: Number(roomCode), status: "open", systemVersion: 2 },
              { $pull: { speakerSeats: { userId: user._id } } }, { new: true }
            ).select("speakerSeats").lean();
            if (updatedRoom) emitRoom(roomCode, "seats:state", { seats: await seatSnapshot(updatedRoom) });
          }
        }
        const currentRoom = await Room.findOne({ roomCode: Number(roomCode), status: "open", systemVersion: 2 })
          .select("members owner hostUser").lean();
        if (currentRoom) {
          const rows = await RoomPresence.find({
            roomCode: Number(roomCode), expiresAt: { $gt: new Date() }, userId: { $in: currentRoom.members }
          }).select("userId uid displayName").lean();
          const byUser = new Map();
          for (const row of rows) byUser.set(String(row.userId), {
            uid: row.uid, displayName: String(row.displayName || ""),
            isOwner: String(row.userId) === String(currentRoom.owner),
            isHost: String(row.userId) === String(currentRoom.hostUser || "")
          });
          emitRoom(roomCode, "room:roster", { roomCode: Number(roomCode), online: [...byUser.values()] });
        }
        ack({ ok: true });
      } catch (_error) { ack({ ok: false, error: "SERVER_ERROR" }); }
    });

    socket.on("room:mic:bulk", async (payload = {}, ack = () => {}) => {
      try {
        const roomCode = Number(socket.data.roomCode);
        const ctx = Number.isSafeInteger(roomCode) && await memberContext(socket, roomCode);
        if (!ctx || !ctx.isController) return ack({ ok: false, error: "FORBIDDEN" });
        const action = String(payload.action || "");
        const room = await Room.findOne({ _id: ctx.room._id, status: "open", systemVersion: 2 })
          .select("roomCode owner hostUser members speakerSeats micCapacity settings").lean();
        if (!room) return ack({ ok: false, error: "ROOM_NOT_FOUND" });
        if (action === "lock-empty" || action === "unlock-all") {
          const current = Array.isArray(room.settings?.micLockedSeats) ? room.settings.micLockedSeats.map(Number) : [];
          const occupied = new Set((room.speakerSeats || []).map(item => Number(item.seat)));
          const lockedSeats = action === "unlock-all" ? [] : [...new Set(current.concat(
            Array.from({ length: Number(room.micCapacity || 24) }, (_, index) => index + 1).filter(seat => !occupied.has(seat))
          ))].sort((a,b) => a-b);
          await Room.updateOne({ _id: room._id }, { $set: { "settings.micLockedSeats": lockedSeats } });
          emitRoom(roomCode, "room:mic-lock-state", { roomCode, lockedSeats });
          return ack({ ok: true, lockedSeats });
        }
        if (action === "mute-all" || action === "unmute-all") {
          const members = await User.find({ _id: { $in: room.members } }).select("_id uid role").lean();
          const protectedUids = new Set([...(room.settings?.hostUids || []), ...(room.settings?.adminUids || [])].map(Number));
          const protectedIds = new Set([String(room.owner), String(room.hostUser || "")]);
          const targets = members.filter(user => user.role !== "admin" && user.role !== "owner" && !protectedIds.has(String(user._id)) && !protectedUids.has(Number(user.uid)));
          const mutedUids = action === "mute-all" ? targets.map(user => Number(user.uid)) : [];
          await Room.updateOne({ _id: room._id }, { $set: { "settings.mutedUids": mutedUids } });
          for (const user of targets) {
            const muted = action === "mute-all";
            mutedUsers.set(String(roomCode) + ":" + String(user._id), muted);
            if (muted) {
              await releaseMic(roomCode, user._id);
              await livekitRevoke(roomCode, user._id);
            }
            emitRoom(roomCode, "host:mute-state", { uid: user.uid, muted });
            if (muted) emitRoom(roomCode, "mic:state", { uid: user.uid, enabled: false });
          }
          return ack({ ok: true, mutedUids });
        }
        if (action === "clear-seats") {
          const occupants = await User.find({ _id: { $in: (room.speakerSeats || []).map(item => item.userId) } }).select("_id uid role").lean();
          const protectedUids = new Set([...(room.settings?.hostUids || []), ...(room.settings?.adminUids || [])].map(Number));
          const protectedIds = new Set([String(room.owner), String(room.hostUser || "")]);
          const protectedUsers = new Set(occupants.filter(user => user.role === "admin" || user.role === "owner" || protectedIds.has(String(user._id)) || protectedUids.has(Number(user.uid))).map(user => String(user._id)));
          const retainedSeats = (room.speakerSeats || []).filter(seat => protectedUsers.has(String(seat.userId)));
          const removedUsers = occupants.filter(user => !protectedUsers.has(String(user._id)));
          await Room.updateOne({ _id: room._id }, { $set: { speakerSeats: retainedSeats } });
          for (const user of removedUsers) {
            await releaseMic(roomCode, user._id);
            await livekitRevoke(roomCode, user._id);
            emitRoom(roomCode, "mic:state", { uid: user.uid, enabled: false });
          }
          const seats = await seatSnapshot({ speakerSeats: retainedSeats });
          emitRoom(roomCode, "seats:state", { seats });
          return ack({ ok: true, seats });
        }
        if (action === "clear-chat") {
          await RoomMessage.deleteMany({ roomCode });
          emitRoom(roomCode, "room:chat:cleared", { roomCode, clearedAt: new Date().toISOString() });
          return ack({ ok: true });
        }
        return ack({ ok: false, error: "INVALID_ACTION" });
      } catch (_error) { return ack({ ok: false, error: "SERVER_ERROR" }); }
    });

    // Cross-replica chat recovery: Socket.IO room broadcasts are process-local
    // unless a shared adapter is configured, so clients also sync persisted messages.
    socket.on("room:chat:sync", async (payload = {}, ack = () => {}) => {
      try {
        const roomCode = Number(socket.data.roomCode);
        if (!Number.isSafeInteger(roomCode) || !socketRooms.has(socket.id)) {
          return ack({ ok: false, error: "NOT_IN_ROOM", messages: [] });
        }
        const ctx = await memberContext(socket, roomCode);
        if (!ctx) return ack({ ok: false, error: "NOT_ROOM_MEMBER", messages: [] });
        const filter = { roomCode, createdAt: { $gte: socket.data.chatJoinedAt || new Date() } };
        const afterId = String(payload.afterId || "");
        if (/^[a-f0-9]{24}$/i.test(afterId)) filter._id = { $gt: new mongoose.Types.ObjectId(afterId) };
        const messages = await RoomMessage.find(filter)
          .sort({ _id: 1 }).limit(100).lean();
        return ack({
          ok: true,
          messages: messages.map(item => ({
            id: String(item._id), roomCode, uid: item.uid,
            userId: String(item.userId), name: item.displayName,
            text: item.text, createdAt: item.createdAt
          }))
        });
      } catch (_error) {
        return ack({ ok: false, error: "SERVER_ERROR", messages: [] });
      }
    });

    socket.on("room:chat:send", async (payload = {}, ack = () => {}) => {
      try {
        const roomCode = Number(socket.data.roomCode);
        const text = String(payload.text || "").trim();
        if (!Number.isSafeInteger(roomCode) || !socketRooms.has(socket.id)) return ack({ ok: false, error: "NOT_IN_ROOM" });
        if (!text || text.length > 200) return ack({ ok: false, error: "INVALID_MESSAGE" });
        const now = Date.now();
        if (now - Number(socket.data.lastChatAt || 0) < 500) return ack({ ok: false, error: "RATE_LIMIT" });
        const ctx = await memberContext(socket, roomCode);
        if (!ctx) return ack({ ok: false, error: "NOT_ROOM_MEMBER" });
        socket.data.lastChatAt = now;
        const saved = await RoomMessage.create({
          roomCode,
          userId: ctx.user._id,
          uid: ctx.user.uid,
          displayName: String(ctx.user.displayName || "").slice(0, 60),
          text
        });
        const message = {
          id: String(saved._id),
          uid: ctx.user.uid,
          userId: String(ctx.user._id),
          name: String(ctx.user.displayName || ""),
          text: saved.text,
          createdAt: saved.createdAt
        };
        emitRoom(roomCode, "room:chat:message", message);
        // Keep only the most recent 100 messages per room.
        const stale = await RoomMessage.find({ roomCode }).sort({ createdAt: -1 }).skip(100).select("_id").lean();
        if (stale.length) await RoomMessage.deleteMany({ _id: { $in: stale.map(item => item._id) } });
        return ack({ ok: true, message });
      } catch (_error) { return ack({ ok: false, error: "SERVER_ERROR" }); }
    });

    for (const event of ["rtc:offer", "rtc:answer", "rtc:ice"]) {
      socket.on(event, async (payload = {}, ack = () => {}) => {
        try {
          const roomCode = socket.data.roomCode;
          const target = String(payload.to || "");
          const targetSocket = io.sockets.sockets.get(target);
          if (!roomCode || !targetSocket || targetSocket.data.roomCode !== roomCode) {
            return ack({ ok: false, error: "PEER_NOT_IN_ROOM" });
          }
          // Re-check both memberships against MongoDB for every signaling packet.
          // This prevents a socket removed from a room from continuing to exchange
          // WebRTC offers, answers, or ICE candidates using stale socket state.
          const [senderContext, targetContext] = await Promise.all([
            memberContext(socket, roomCode),
            memberContext(targetSocket, roomCode)
          ]);
          if (!senderContext || !targetContext) {
            return ack({ ok: false, error: "NOT_ROOM_MEMBER" });
          }
          targetSocket.emit(event, {
            from: socket.id,
            description: payload.description,
            candidate: payload.candidate
          });
          return ack({ ok: true });
        } catch (_error) {
          return ack({ ok: false, error: "SERVER_ERROR" });
        }
      });
    }

    // Only the room owner may appoint or replace the dedicated room host account.
    socket.on("host:set-account", async (payload = {}, ack = () => {}) => {
      try {
        const roomCode = socket.data.roomCode;
        const ctx = roomCode && await memberContext(socket, roomCode);
        if (!ctx || !ctx.isOwner) return ack({ ok: false, error: "FORBIDDEN" });
        const targetUid = Number(payload.uid);
        if (!Number.isSafeInteger(targetUid) || targetUid < 1) return ack({ ok: false, error: "INVALID_USER" });
        const target = await User.findOne({ uid: targetUid, status: "active" }).select("_id uid").lean();
        if (!target || !ctx.room.members.some(id => String(id) === String(target._id))) {
          return ack({ ok: false, error: "USER_NOT_IN_ROOM" });
        }
        const previousHostId = ctx.room.hostUser ? String(ctx.room.hostUser) : null;
        await Room.updateOne({ _id: ctx.room._id }, { $set: { hostUser: target._id } });
        // Revoke the former host's live microphone immediately unless they still
        // hold a normal speaker seat or are the room owner.
        if (previousHostId && previousHostId !== String(target._id) && previousHostId !== String(ctx.room.owner)) {
          const previousHost = await User.findById(previousHostId).select("_id uid").lean();
          const stillHasSeat = (ctx.room.speakerSeats || []).some(seat => String(seat.userId) === previousHostId);
          if (previousHost && !stillHasSeat) {
            await releaseMic(roomCode, previousHost._id);
            await livekitRevoke(roomCode, previousHost._id);
            emitRoom(roomCode, "mic:state", { uid: previousHost.uid, enabled: false });
          }
        }
        emitRoom(roomCode, "room:host-account", { uid: targetUid });
        return ack({ ok: true, hostUid: targetUid });
      } catch (_error) { return ack({ ok: false, error: "SERVER_ERROR" }); }
    });

    // The owner or appointed host may place any room member in one of 24 speaker seats.
    socket.on("seat:assign", async (payload = {}, ack = () => {}) => {
      try {
        const roomCode = socket.data.roomCode;
        const ctx = roomCode && await memberContext(socket, roomCode);
        if (!ctx || !ctx.isController) return ack({ ok: false, error: "FORBIDDEN" });
        const seat = Number(payload.seat);
        const targetUid = Number(payload.uid);
        if (!Number.isInteger(seat) || seat < 1 || seat > 24 ||
            !Number.isSafeInteger(targetUid) || targetUid < 1) {
          return ack({ ok: false, error: "INVALID_SEAT" });
        }
        const target = await User.findOne({ uid: targetUid, status: "active" }).select("_id uid").lean();
        if (!target || !ctx.room.members.some(id => String(id) === String(target._id))) {
          return ack({ ok: false, error: "USER_NOT_IN_ROOM" });
        }
        const updated = await Room.findOneAndUpdate(
          { _id: ctx.room._id, status: "open", systemVersion: 2,
            speakerSeats: { $not: { $elemMatch: { seat, userId: { $ne: target._id } } } } },
          [{ $set: { speakerSeats: { $concatArrays: [
            { $filter: { input: { $ifNull: ["$speakerSeats", []] }, as: "speaker",
              cond: { $and: [
                { $ne: ["$speaker.userId", target._id] },
                { $ne: ["$speaker.seat", seat] }
              ] } } },
            [{ seat, userId: target._id }]
          ] } } }],
          { new: true }
        );
        if (!updated) return ack({ ok: false, error: "SEAT_OCCUPIED" });
        emitRoom(roomCode, "seats:state", { seats: await seatSnapshot(updated) });
        return ack({ ok: true, seats: await seatSnapshot(updated) });
      } catch (_error) { return ack({ ok: false, error: "SERVER_ERROR" }); }
    });

    socket.on("seat:remove", async (payload = {}, ack = () => {}) => {
      try {
        const roomCode = socket.data.roomCode;
        const ctx = roomCode && await memberContext(socket, roomCode);
        if (!ctx || !ctx.isController) return ack({ ok: false, error: "FORBIDDEN" });
        const targetUid = Number(payload.uid);
        if (!Number.isSafeInteger(targetUid) || targetUid < 1) return ack({ ok: false, error: "INVALID_USER" });
        const target = await User.findOne({ uid: targetUid }).select("_id uid").lean();
        if (!target || !ctx.room.members.some(id => String(id) === String(target._id))) return ack({ ok: false, error: "USER_NOT_IN_ROOM" });
        const updated = await Room.findOneAndUpdate({ _id: ctx.room._id }, { $pull: { speakerSeats: { userId: target._id } } }, { new: true });
        await releaseMic(roomCode, target._id);
        await livekitRevoke(roomCode, target._id);
        emitRoom(roomCode, "seats:state", { seats: await seatSnapshot(updated) });
        emitRoom(roomCode, "mic:state", { uid: targetUid, enabled: false });
        return ack({ ok: true });
      } catch (_error) { return ack({ ok: false, error: "SERVER_ERROR" }); }
    });

    socket.on("seat:take", async (payload = {}, ack = () => {}) => {
      try {
        const roomCode = socket.data.roomCode;
        const seat = Number(payload.seat);
        if (!roomCode || !Number.isInteger(seat) || seat < 1 || seat > 24) {
          return ack({ ok: false, error: "INVALID_SEAT" });
        }
        const ctx = await memberContext(socket, roomCode);
        if (!ctx) return ack({ ok: false, error: "NOT_ROOM_MEMBER" });
        // Any authenticated room member may request a seat for themselves.
        // Only seat:assign/remove and host controls are restricted to controllers.
        const userId = ctx.user._id;
        const room = await Room.findOneAndUpdate(
          {
            roomCode, status: "open", systemVersion: 2,
            "settings.micLockedSeats": { $ne: seat },
            speakerSeats: { $not: { $elemMatch: { seat, userId: { $ne: userId } } } },
            $or: [
              { speakerSeats: { $elemMatch: { userId } } },
              { $expr: { $lt: [
                { $size: { $ifNull: ["$speakerSeats", []] } },
                24
              ] } }
            ]
          },
          [{
            $set: {
              speakerSeats: {
                $concatArrays: [
                  { $filter: {
                    input: { $ifNull: ["$speakerSeats", []] },
                    as: "speaker",
                    cond: { $ne: ["$speaker.userId", userId] }
                  } },
                  [{ seat, userId }]
                ]
              }
            }
          }],
          { new: true }
        );
        if (!room) {
          const current = await Room.findOne({ roomCode, status: "open", systemVersion: 2 }).select("speakerSeats settings").lean();
          if (!current) return ack({ ok: false, error: "ROOM_NOT_FOUND" });
          if ((current.settings?.micLockedSeats || []).map(Number).includes(seat)) return ack({ ok: false, error: "SEAT_LOCKED" });
          if ((current.speakerSeats || []).some(s => s.seat === seat && String(s.userId) !== String(userId))) {
            return ack({ ok: false, error: "SEAT_OCCUPIED" });
          }
          return ack({ ok: false, error: "SEATS_FULL" });
        }
        const seats = await seatSnapshot(room);
        emitRoom(roomCode, "seats:state", { seats });
        return ack({ ok: true, seats });
      } catch (_error) { return ack({ ok: false, error: "SERVER_ERROR" }); }
    });

    socket.on("seat:leave", async (_payload = {}, ack = () => {}) => {
      try {
        const roomCode = socket.data.roomCode;
        const ctx = roomCode && await memberContext(socket, roomCode);
        if (!ctx) return ack({ ok: false, error: "NOT_ROOM_MEMBER" });
        // Controllers may clear their own seat; an assigned speaker may also
        // release only their own seat, never another member's seat.
        const room = await Room.findOneAndUpdate(
          {
            roomCode, status: "open", systemVersion: 2,
            ...(ctx.isController ? {} : { speakerSeats: { $elemMatch: { userId: ctx.user._id } } })
          },
          { $pull: { speakerSeats: { userId: ctx.user._id } } },
          { new: true }
        );
        if (!room) return ack({ ok: false, error: "ROOM_NOT_FOUND" });
        await releaseMic(roomCode, ctx.user._id, socket.id);
        await livekitRevoke(roomCode, ctx.user._id);
        const seats = await seatSnapshot(room);
        emitRoom(roomCode, "seats:state", { seats });
        emitRoom(roomCode, "mic:state", { uid: ctx.user.uid, enabled: false });
        return ack({ ok: true, seats });
      } catch (_error) { return ack({ ok: false, error: "SERVER_ERROR" }); }
    });

    socket.on("mic:state", async (payload = {}, ack = () => {}) => {
      try {
        const roomCode = socket.data.roomCode;
        if (!roomCode) return ack({ ok: false, error: "NOT_IN_ROOM" });
        const ctx = await memberContext(socket, roomCode);
        if (!ctx) return ack({ ok: false, error: "NOT_ROOM_MEMBER" });
        const room = await Room.findOne({ roomCode, status: "open", systemVersion: 2 }).select("owner hostUser speakerSeats settings").lean();
        if (!room) return ack({ ok: false, error: "ROOM_NOT_FOUND" });
        const isOwner = String(room.owner) === String(ctx.user._id);
        const isHost = String(room.hostUser || "") === String(ctx.user._id);
        const hasSeat = isHost || (room.speakerSeats || []).some(s => String(s.userId) === String(ctx.user._id));
        const persistedMuted = Array.isArray(room.settings?.mutedUids) && room.settings.mutedUids.map(Number).includes(Number(ctx.user.uid));
        const muted = persistedMuted || mutedUsers.get(String(roomCode) + ":" + socket.auth.sub) === true;
        if (payload.enabled === true && !isOwner && !hasSeat) {
          return ack({ ok: false, error: "SPEAKER_SEAT_REQUIRED" });
        }
        const enabled = payload.enabled === true && !muted;
        // Never report a successful live microphone when the SFU is not configured.
        // Without LiveKit credentials the app can show room presence, but cannot
        // transport real audio between users.
        if (enabled && payload.transport === "livekit" && !livekit) {
          return ack({ ok: false, error: "LIVEKIT_NOT_CONFIGURED" });
        }
        if (enabled) {
          const acquired = await acquireMic(roomCode, ctx.user._id, socket.id);
          if (!acquired) return ack({ ok: false, error: "MIC_ALREADY_ACTIVE" });
          if (payload.transport === "livekit") {
            try { await livekitPublish(roomCode, ctx.user._id, true); }
            catch (error) {
              await releaseMic(roomCode, ctx.user._id, socket.id);
              console.warn("LiveKit publish permission:", error.message);
              return ack({ ok: false, error: "LIVEKIT_NOT_CONNECTED" });
            }
          }
        } else {
          await releaseMic(roomCode, ctx.user._id, socket.id);
          await livekitRevoke(roomCode, ctx.user._id);
        }
        emitRoom(roomCode, "mic:state", { uid: ctx.user.uid, enabled });
        ack({ ok: true, enabled, forcedMuted: muted });
      } catch (_error) { ack({ ok: false, error: "SERVER_ERROR" }); }
    });

    socket.on("hand:raise", async (payload = {}, ack = () => {}) => {
      try {
        const roomCode = socket.data.roomCode;
        const ctx = roomCode && await memberContext(socket, roomCode);
        if (!ctx) return ack({ ok: false, error: "NOT_ROOM_MEMBER" });
        emitRoom(roomCode, "hand:state", { uid: ctx.user.uid, raised: payload.raised === true });
        ack({ ok: true });
      } catch (_error) { ack({ ok: false, error: "SERVER_ERROR" }); }
    });

    socket.on("host:mute", async (payload = {}, ack = () => {}) => {
      try {
        const roomCode = socket.data.roomCode;
        const ctx = roomCode && await memberContext(socket, roomCode);
        if (!ctx || !ctx.isController) return ack({ ok: false, error: "FORBIDDEN" });
        const targetUid = Number(payload.uid);
        if (!Number.isSafeInteger(targetUid) || targetUid < 1) return ack({ ok: false, error: "INVALID_USER" });
        const target = await User.findOne({ uid: targetUid }).select("_id uid role").lean();
        if (!target) return ack({ ok: false, error: "USER_NOT_FOUND" });
        const room = await Room.findOne({ roomCode, status: "open", systemVersion: 2, members: target._id }).select("_id owner hostUser settings").lean();
        if (!room) return ack({ ok: false, error: "USER_NOT_IN_ROOM" });
        const protectedUids = new Set([...(room.settings?.hostUids || []), ...(room.settings?.adminUids || [])].map(Number));
        if (String(room.owner) === String(target._id) || String(room.hostUser || "") === String(target._id) || target.role === "admin" || target.role === "owner" || protectedUids.has(Number(target.uid))) return ack({ ok: false, error: "CANNOT_MUTE_OWNER" });
        const mute = payload.muted === true;
        mutedUsers.set(String(roomCode) + ":" + String(target._id), mute);
        await Room.updateOne({ _id: room._id }, mute
          ? { $addToSet: { "settings.mutedUids": targetUid } }
          : { $pull: { "settings.mutedUids": targetUid } });
        if (mute) {
          await releaseMic(roomCode, target._id);
          await livekitRevoke(roomCode, target._id);
        }
        emitRoom(roomCode, "host:mute-state", { uid: targetUid, muted: mute });
        ack({ ok: true });
      } catch (_error) { ack({ ok: false, error: "SERVER_ERROR" }); }
    });

    socket.on("host:kick", async (payload = {}, ack = () => {}) => {
      try {
        const roomCode = socket.data.roomCode;
        const ctx = roomCode && await memberContext(socket, roomCode);
        if (!ctx || !ctx.isController) return ack({ ok: false, error: "FORBIDDEN" });
        const targetUid = Number(payload.uid);
        if (!Number.isSafeInteger(targetUid) || targetUid < 1) return ack({ ok: false, error: "INVALID_TARGET" });
        const target = await User.findOne({ uid: targetUid }).select("_id uid").lean();
        if (!target || String(target._id) === String(ctx.room.owner) || String(target._id) === String(ctx.room.hostUser || "")) return ack({ ok: false, error: "INVALID_TARGET" });
        const updated = await Room.updateOne({ _id: ctx.room._id, members: target._id }, { $pull: { members: target._id, speakerSeats: { userId: target._id } } });
        if (!updated.modifiedCount) return ack({ ok: false, error: "USER_NOT_IN_ROOM" });
        mutedUsers.delete(String(roomCode) + ":" + String(target._id));
        await releaseMic(roomCode, target._id);
        await livekitRemove(roomCode, target._id);
        const refreshedRoom = await Room.findById(ctx.room._id).select("speakerSeats").lean();
        emitRoom(roomCode, "seats:state", { seats: await seatSnapshot(refreshedRoom || { speakerSeats: [] }) });
        emitRoom(roomCode, "mic:state", { uid: targetUid, enabled: false });
        emitRoom(roomCode, "hand:state", { uid: targetUid, raised: false });
        const targetSocketIds = [...(io.sockets.adapter.rooms.get("room:" + roomCode) || [])]
          .filter(id => io.sockets.sockets.get(id)?.auth?.sub === String(target._id));
        for (const id of targetSocketIds) {
          const peer = io.sockets.sockets.get(id);
          peer.emit("room:kicked", { roomCode });
          peer.leave("room:" + roomCode);
          socketRooms.delete(id);
          peer.data.roomCode = null;
        }
        await RoomPresence.deleteMany({ roomCode: Number(roomCode), userId: target._id });
        emitRoom(roomCode, "room:peer-left", { uid: targetUid, reason: "kicked" });
        ack({ ok: true });
      } catch (_error) { ack({ ok: false, error: "SERVER_ERROR" }); }
    });

    socket.on("disconnect", async () => {
      const roomCode = socketRooms.get(socket.id);
      if (roomCode) {
        await releaseMic(roomCode, socket.auth.sub, socket.id);
        await RoomPresence.deleteOne({ roomCode: Number(roomCode), userId: socket.auth.sub, socketId: socket.id });
        await RoomActivity.updateOne(
          { socketId: socket.id, roomCode: Number(roomCode), userId: socket.auth.sub, endedAt: null },
          { $set: { endedAt: new Date(), lastHeartbeatAt: new Date() } }
        );
        try {
          const currentRoom = await Room.findOne({ roomCode: Number(roomCode), status: "open", systemVersion: 2 })
            .select("members owner hostUser").lean();
          if (currentRoom) {
            const activeRows = await RoomPresence.find({
              roomCode: Number(roomCode), expiresAt: { $gt: new Date() },
              userId: { $in: currentRoom.members }
            }).select("userId uid displayName").sort({ createdAt: 1 }).lean();
            const byUser = new Map();
            for (const row of activeRows) byUser.set(String(row.userId), {
              uid: row.uid, displayName: String(row.displayName || ""),
              isOwner: String(row.userId) === String(currentRoom.owner),
              isHost: String(row.userId) === String(currentRoom.hostUser || "")
            });
            emitRoom(roomCode, "room:roster", { roomCode: Number(roomCode), online: [...byUser.values()] });
          }
          // A socket disconnect is not the same as the account leaving the room:
          // keep the shared LiveKit participant and seat while another socket remains.
          // Check the shared presence collection rather than local Socket.IO sockets:
          // another device may be connected to a different API replica.
          const sameUserStillPresent = await RoomPresence.exists({
            roomCode: Number(roomCode),
            userId: socket.auth.sub,
            socketId: { $ne: socket.id },
            expiresAt: { $gt: new Date() }
          });
          if (!sameUserStillPresent) {
            await livekitRemove(roomCode, socket.auth.sub);
            emitRoom(roomCode, "room:peer-left", { socketId: socket.id, uid: socket.auth.uid });
            emitRoom(roomCode, "mic:state", { uid: socket.auth.uid, enabled: false });
            emitRoom(roomCode, "hand:state", { uid: socket.auth.uid, raised: false });
            const user = await User.findById(socket.auth.sub).select("_id").lean();
            if (user) {
              const room = await Room.findOneAndUpdate(
                { roomCode, status: "open", systemVersion: 2 },
                { $pull: { speakerSeats: { userId: user._id } } },
                { new: true }
              ).select("speakerSeats").lean();
              if (room) emitRoom(roomCode, "seats:state", {
                seats: await seatSnapshot(room)
              });
            }
          }
        } catch (_error) { /* disconnect cleanup is best-effort */ }
      }
      socketRooms.delete(socket.id);
      socket.data.roomCode = null;
    });
  });

  return io;
}

module.exports = { attachRealtime };
