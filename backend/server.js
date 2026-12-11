require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
const mongoose = require("mongoose");
const requireAuth = require("./middleware/requireAuth");
const requireGameEnabled = require("./middleware/requireGameEnabled");
const http = require("http");
const { attachRealtime } = require("./realtime");

const app = express();
const httpServer = http.createServer(app);
const port = Number(process.env.PORT || 3000);
const allowedOrigins = (process.env.CORS_ORIGINS || "")
  .split(",").map((value) => value.trim()).filter(Boolean);
const capacitorOrigins = new Set(["https://localhost", "http://localhost", "capacitor://localhost"]);
const originAllowed = (origin) => !origin || allowedOrigins.includes(origin) || capacitorOrigins.has(origin);

app.disable("x-powered-by");
// Railway terminates the public connection at one trusted proxy hop.
app.set("trust proxy", 1);
app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    if (originAllowed(origin)) return callback(null, true);
    return callback(new Error("Origin is not allowed by CORS"));
  }
}));
app.use(express.json({ limit: "5mb" }));

app.get("/api/health", (_req, res) => {
  const connected = mongoose.connection.readyState === 1;
  res.status(connected ? 200 : 503).json({
    ok: connected,
    service: "MigoLive API",
    database: connected ? "connected" : "disconnected",
    voice: {
      configured: Boolean(
        String(process.env.LIVEKIT_URL || "").trim() &&
        String(process.env.LIVEKIT_API_KEY || "").trim() &&
        String(process.env.LIVEKIT_API_SECRET || "").trim()
      )
    }
  });
});

// Owner-managed maintenance is persisted centrally and enforced before protected API routes.
app.use("/api/maintenance", rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }), require("./routes/maintenance"));
app.use("/api", require("./middleware/maintenanceGate"));

app.use("/api/gifts", rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false }), require("./routes/gifts"));
app.use("/api/store", rateLimit({ windowMs: 60_000, limit: 40, standardHeaders: true, legacyHeaders: false }), require("./routes/store"));

app.use("/api/wallet", require("./routes/wallet"));
app.use("/api/app-update", rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }), require("./routes/app-update"));
app.use("/api/app-settings", rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }), require("./routes/app-settings"));

// Owner-managed game policy is persisted in MongoDB. All game API requests pass
// through the policy gate before reaching individual game routers.
app.use("/api/game-control", rateLimit({ windowMs: 60_000, limit: 40, standardHeaders: true, legacyHeaders: false }), require("./routes/game-control"));
app.use("/api/games", requireAuth, requireGameEnabled);

// Broadcast committed server-wallet balances to the user's authenticated realtime
// sessions after game actions settle. realtime.js joins each socket to user:<id>.
app.use("/api/games", (req, res, next) => {
  const sendJson = res.json.bind(res);
  res.json = (body) => {
    const coins = body && Number(body.coins);
    const userId = req.auth && req.auth.sub;
    // State polling is read-only; do not emit a wallet update on every poll.
    if (Number.isSafeInteger(coins) && coins >= 0 && userId && !req.path.endsWith("/state") && !(req.body && req.body.state === true)) {
      const io = req.app.get("io");
      if (io) {
        const uid = Number(req.auth && req.auth.uid) || null;
        const userRoom = io.to("user:" + String(userId));
        userRoom.emit("wallet:updated", { uid, coins });
        // A game result is sent only after the route has committed its authoritative
        // wallet/round transaction and is about to return the successful response.
        if (body && body.ok === true && body.gameId && body.roundId) {
          userRoom.emit("game:result", {
            gameId: String(body.gameId), roundId: String(body.roundId),
            coins, bet: Number(body.bet) || 0, payout: Number(body.payout) || 0,
            refunded: Number(body.refunded) || 0, outcome: body.outcome || null,
            repeated: body.repeated === true, action: String(req.path || "").split("/").pop(),
            serverTime: new Date().toISOString()
          });
        }
      }
    }
    return sendJson(body);
  };
  next();
});

app.use("/api/games/rocket-crash/state", rateLimit({ windowMs: 60_000, limit: 360, standardHeaders: true, legacyHeaders: false }));
app.use("/api/games", rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false, skip: req => req.path === "/rocket-crash/state" }), require("./routes/games"));
app.use("/api/games", rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false }), require("./routes/slot-777"));
app.use("/api/games", rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false }), require("./routes/ocean-storm"));
app.use("/api/games", rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false }), require("./routes/cleopatra-gold"));
app.use("/api/games", rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false }), require("./routes/rocket-crash"));
app.use("/api/rooms/ice-config", rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false }), require("./routes/ice-config"));
app.use("/api/rooms/livekit", rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false }), require("./routes/livekit"));

app.use("/api/rooms", rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }), require("./routes/rooms"));
app.use("/api/rooms", rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }), require("./routes/room-details"));

app.use("/api/admin/users", rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }), require("./routes/admin-users"));
app.use("/api/password-reset-requests", rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }), require("./routes/password-reset-requests"));
app.use("/api/admin/rooms", rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }), require("./routes/admin-rooms"));
app.use("/api/announcements", rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false }), require("./routes/announcements"));
app.use("/api/admin/devices", rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }), require("./routes/admin-devices"));
app.use("/api/admin/audit", rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }), require("./routes/admin-audit"));
app.use("/api/agencies", rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }), require("./routes/agencies"));
app.use("/api/host-performance", rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }), require("./routes/host-performance"));
app.use("/api/families", rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }), require("./routes/families"));

app.use("/api/users", rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false }), require("./routes/users"));

app.use("/api/messages", rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false }), require("./routes/messages"));

app.use("/api/auth", rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, message: "محاولات كثيرة، حاول مرة أخرى بعد قليل" }
}), require("./routes/auth"));

app.use((error, _req, res, _next) => {
  if (error && error.message === "Origin is not allowed by CORS") {
    return res.status(403).json({ ok: false, message: "مصدر الطلب غير مسموح" });
  }
  console.error("API error:", error && error.message ? error.message : error);
  return res.status(500).json({ ok: false, message: "حدث خطأ بالخادم" });
});

async function start() {
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is required");
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters");
  }
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10_000 });
  const Room = require("./models/Room");
  const MicLease = require("./models/MicLease");
  const RoomPresence = require("./models/RoomPresence");
  const RoomActivity = require("./models/RoomActivity");
  const Agency = require("./models/Agency");
  const AgencyMembership = require("./models/AgencyMembership");
  const AgencyLedger = require("./models/AgencyLedger");
  const HostAgencyTransfer = require("./models/HostAgencyTransfer");
  const AdminAuditLog = require("./models/AdminAuditLog");
  const Announcement = require("./models/Announcement");
  const Family = require("./models/Family");
  const FamilyNotification = require("./models/FamilyNotification");
  const GameRound = require("./models/GameRound");
  const RocketCrashRound = require("./models/RocketCrashRound");
  const GameState = require("./models/GameState");
  const StorePurchase = require("./models/StorePurchase");
  // Permanently remove old room documents; personal v2 rooms are preserved.
  const { deleteLegacyRooms } = require("./utils/archive-legacy-rooms");
  const deletionResult = await deleteLegacyRooms(Room);
  console.log(`Legacy rooms deleted: ${deletionResult.deleted}`);
  await Promise.all([Room.init(), MicLease.init(), RoomPresence.init(), RoomActivity.init(), GameRound.init(), RocketCrashRound.init(), GameState.init(), Agency.init(), AgencyMembership.init(), AgencyLedger.init(), HostAgencyTransfer.init(), AdminAuditLog.init(), Announcement.init(), Family.init(), FamilyNotification.init(), StorePurchase.init()]);
  const io = attachRealtime(httpServer, allowedOrigins);
  app.set("io", io);
  require("./utils/rocket-crash-settler").startRocketCrashSettler(io);
  httpServer.listen(port, "0.0.0.0", () => console.log(`MigoLive API + realtime listening on port ${port}`));
}
start().catch((error) => {
  console.error("Backend startup failed:", error.message);
  process.exit(1);
});
