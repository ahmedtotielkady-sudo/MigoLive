"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..", "..");
const wallet = fs.readFileSync(path.join(__dirname, "..", "routes", "wallet.js"), "utf8");
const frontend = fs.readFileSync(path.join(root, "index.html"), "utf8");
const gameRound = fs.readFileSync(path.join(__dirname, "..", "models", "GameRound.js"), "utf8");

test("owner overview exposes live room presence and game health metrics", () => {
  assert.match(wallet, /const RoomPresence = require\("\.\.\/models\/RoomPresence"\)/);
  assert.match(wallet, /RoomPresence\.aggregate/);
  assert.match(wallet, /expiresAt: \{ \$gt: now \}/);
  assert.match(wallet, /liveRoomUsers: presence\.uniqueUsers/);
  assert.match(wallet, /liveRoomConnections: presence\.connections/);
  assert.match(wallet, /livePresenceRooms: presence\.activeRooms/);
  assert.match(wallet, /staleRounds10m/);
  assert.match(wallet, /games24h: games24h\.map/);
  assert.match(gameRound, /gameRoundSchema\.index\(\{ createdAt: 1 \}\)/);
  assert.match(gameRound, /gameRoundSchema\.index\(\{ status: 1, createdAt: 1 \}\)/);
});

test("owner dashboard renders and refreshes live room and game metrics", () => {
  for (const id of [
    "owner-live-room-users",
    "owner-live-room-connections",
    "owner-live-presence-rooms",
    "owner-stale-rounds",
    "owner-games-health"
  ]) assert.ok(frontend.includes(id), "missing dashboard metric " + id);
  assert.match(frontend, /refreshOverview\(\)/);
  assert.match(frontend, /setInterval\(\(\)=>\{if\(!m\.isConnected\)/);
  assert.match(frontend, /data\.games24h/);
});

test("admin credit writes the same ledger type used by idempotent retries", () => {
  const creditRoute = wallet.split('router.post("/admin/credit"')[1]?.split('router.post("/admin/debit"')[0] || "";
  assert.match(creditRoute, /type: "admin_adjustment"/);
  assert.match(creditRoute, /existing\.type !== "admin_adjustment"/);
});
