"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");

test("host activity sessions persist room joins, heartbeats, and disconnect boundaries", () => {
  const model = fs.readFileSync(path.join(root, "models/RoomActivity.js"), "utf8");
  const realtime = fs.readFileSync(path.join(root, "realtime.js"), "utf8");
  assert.match(model, /roomCode/);
  assert.match(model, /userId/);
  assert.match(model, /startedAt/);
  assert.match(model, /lastHeartbeatAt/);
  assert.match(model, /endedAt/);
  assert.match(realtime, /RoomActivity\.updateOne/);
  assert.match(realtime, /socket\.on\("room:heartbeat"/);
  assert.match(realtime, /appointedHosts\.includes\(Number\(user\.uid\)\)/);
  assert.match(realtime, /endedAt: new Date\(\)/);
  assert.match(realtime, /if \(ctx\.isHost \|\| ctx\.isOwner\)/);
  assert.match(realtime, /isHost: true/);
});

test("monthly host report derives hours and active days from persisted host sessions", () => {
  const route = fs.readFileSync(path.join(root, "routes/host-performance.js"), "utf8");
  assert.match(route, /router\.get\("\/me"/);
  assert.match(route, /isHost: true/);
  assert.match(route, /lastHeartbeatAt/);
  assert.match(route, /activeDays/);
  assert.match(route, /receivedGiftCoins/);
  assert.match(route, /server_room_activity/);
});

test("host performance and owner room controls are mounted behind authenticated APIs", () => {
  const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
  assert.match(server, /\/api\/host-performance/);
  assert.match(server, /\/api\/admin\/rooms/);
  assert.match(server, /RoomActivity\.init\(\)/);
});

test("owner room controls list, suspend, reopen, and delete server rooms", () => {
  const route = fs.readFileSync(path.join(root, "routes/admin-rooms.js"), "utf8");
  const client = fs.readFileSync(path.join(root, "..", "index.html"), "utf8");
  assert.match(route, /router\.get\("\/"/);
  assert.match(route, /router\.patch\("\/:roomCode\/status"/);
  assert.match(route, /router\.delete\("\/:roomCode"/);
  assert.match(route, /actor\.role !== "owner"/);
  assert.match(route, /service\.deleteRoom\("migo-room-" \+ Number\(roomCode\)\)/);
  assert.match(route, /RoomActivity\.updateMany\(\{ roomCode, endedAt: null \}/);
  assert.match(client, /api\('\/admin\/rooms\?limit=100/);
  assert.match(client, /data-room-toggle/);
  assert.match(client, /data-room-delete/);
  assert.match(client, /data-agency-balance/);
  assert.match(client, /data\.agencyBalanceCoins/);
});

test("monthly host performance is presented as a dedicated page, not generic statistics", () => {
  const client = fs.readFileSync(path.join(root, "..", "index.html"), "utf8");
  assert.match(client, /📊 الأداء الشهري/);
  assert.match(client, /ساعات الاستضافة الفعلية/);
  assert.match(client, /الأيام السارية/);
  assert.match(client, /إجمالي/);
});


test("host target salary table and settlement credit are persisted for each host", () => {
  const agencies = fs.readFileSync(path.join(root, "routes/agencies.js"), "utf8");
  const settlement = fs.readFileSync(path.join(root, "models/AgencySettlement.js"), "utf8");
  assert.match(agencies, /\[45000,1000,100\]/);
  assert.match(agencies, /\[2800000,8600,2000\]/);
  assert.match(agencies, /salaryForGiftCoins\(giftCoins\)/);
  assert.match(agencies, /HostSalaryAccount\.updateOne/);
  assert.match(agencies, /HostSalaryTransaction\.create/);
  assert.match(settlement, /userId: \{ type: mongoose\.Schema\.Types\.ObjectId/);
  assert.match(settlement, /salaryUsd: \{ type: Number/);
});

test("host salary withdrawal converts USD to coins using the approved fixed rates", () => {
  const route = fs.readFileSync(path.join(root, "routes/host-performance.js"), "utf8");
  const wallet = fs.readFileSync(path.join(root, "models/WalletTransaction.js"), "utf8");
  const client = fs.readFileSync(path.join(root, "..", "index.html"), "utf8");
  assert.match(route, /SALARY_USD_TO_EGP = 45/);
  assert.match(route, /COIN_PRICE_EGP_PER_1000 = 25/);
  assert.match(route, /COINS_PER_USD_CENT = 18/);
  assert.match(route, /balanceCents: \{ \$gte: amountCents \}/);
  assert.match(route, /type: "salary_withdrawal"/);
  assert.match(wallet, /"salary_withdrawal"/);
  assert.match(client, /سحب الراتب عملات/);
  assert.match(client, /cents\*18/);
});
