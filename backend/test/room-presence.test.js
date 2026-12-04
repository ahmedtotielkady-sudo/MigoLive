"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const root = path.resolve(__dirname, "../..");

test("room presence is persisted in MongoDB with a TTL and unique socket identity", () => {
  const model = fs.readFileSync(path.join(root, "backend/models/RoomPresence.js"), "utf8");
  assert.match(model, /roomCode/);
  assert.match(model, /userId/);
  assert.match(model, /socketId/);
  assert.match(model, /expiresAt:\s*\{\s*type:\s*Date,\s*required:\s*true,\s*index:\s*\{\s*expires:\s*0/);
  assert.match(model, /unique:\s*true/);
});

test("realtime join and heartbeat maintain cross-instance presence snapshots", () => {
  const realtime = fs.readFileSync(path.join(root, "backend/realtime.js"), "utf8");
  assert.match(realtime, /RoomPresence\.findOneAndUpdate/);
  assert.match(realtime, /socket\.on\("room:heartbeat"/);
  assert.match(realtime, /expiresAt:\s*new Date\(Date\.now\(\) \+ 60_000\)/);
  assert.match(realtime, /online,[\s\S]*?seats:/);
  assert.match(realtime, /RoomPresence\.deleteOne/);
  assert.match(realtime, /RoomPresence\.deleteMany/);
});

test("authenticated room presence endpoint returns active unique members only", () => {
  const route = fs.readFileSync(path.join(root, "backend/routes/room-details.js"), "utf8");
  assert.match(route, /router\.get\("\/:roomCode\/presence"/);
  assert.match(route, /expiresAt:\s*\{\s*\$gt:\s*new Date\(\)\s*\}/);
  assert.match(route, /userId:\s*\{\s*\$in:\s*room\.members\s*\}/);
  assert.match(route, /new Map\(\)/);
  assert.match(route, /"انضم إلى الغرفة أولاً"/);
});

test("Android room client polls the shared roster and renews its presence lease", () => {
  const bridge = fs.readFileSync(path.join(root, "voice-room.js"), "utf8");
  assert.match(bridge, /\/rooms\/" \+ session\.roomCode \+ "\/presence/);
  assert.match(bridge, /room:heartbeat/);
  assert.match(bridge, /setInterval\(\(\) => syncRoomPresence\(session\), 2_500\)/);
  assert.match(bridge, /stopPresenceSync\(session\)/);
  assert.match(bridge, /Array\.isArray\(joined\.online\)/);
  assert.match(bridge, /Keep Socket\.IO alive so members still see one another/);
  assert.doesNotMatch(bridge, /stopPresenceSync\(voiceSession\);\s*try \{ voiceSession\.socket\.disconnect\(\); \} catch/);
});

test("room presence server and client scripts parse without syntax errors", () => {
  for (const file of [
    "backend/realtime.js",
    "backend/routes/rooms.js",
    "backend/routes/room-details.js",
    "backend/server.js",
    "voice-room.js"
  ]) {
    execFileSync(process.execPath, ["--check", path.join(root, file)]);
  }
});


test("only room owner and appointed host can control exactly 24 speaker seats", () => {
  const model = fs.readFileSync(path.join(root, "backend/models/Room.js"), "utf8");
  const realtime = fs.readFileSync(path.join(root, "backend/realtime.js"), "utf8");
  assert.match(model, /hostUser: \{ type: mongoose\.Schema\.Types\.ObjectId, ref: "User", default: null/);
  assert.match(model, /speakerSeats:\s*\[\{[\s\S]*?max: 24/);
  assert.match(realtime, /const isOwner = String\(room\.owner\) === socket\.auth\.sub/);
  assert.match(realtime, /const isHost = String\(room\.hostUser \|\| ""\) === socket\.auth\.sub \|\| appointedHost/);
  assert.match(realtime, /const isRoomAdmin = appointedAdmin \|\| user\.role === "admin" \|\| user\.role === "owner"/);
  assert.match(realtime, /isController:\s*isOwner \|\| isHost \|\| isRoomAdmin/);
  for (const event of ["seat:assign", "seat:remove", "host:mute", "host:kick"]) {
    const start = realtime.indexOf('socket.on("' + event + '"');
    assert.notEqual(start, -1, event + " handler exists");
    const handler = realtime.slice(start, start + 1100);
    assert.match(handler, /ctx\.isController/, event + " checks controller permission");
  }
  const takeStart = realtime.indexOf('socket.on("seat:take"');
  assert.notEqual(takeStart, -1, "seat:take handler exists");
  const takeHandler = realtime.slice(takeStart, takeStart + 900);
  assert.match(takeHandler, /if \(!ctx\) return ack\(\{ ok: false, error: "NOT_ROOM_MEMBER" \}\)/);
  assert.doesNotMatch(takeHandler, /ctx\.isController/, "regular room members can request their own seat");
  const leaveStart = realtime.indexOf('socket.on("seat:leave"');
  assert.notEqual(leaveStart, -1, "seat:leave handler exists");
  const leaveHandler = realtime.slice(leaveStart, leaveStart + 1300);
  assert.match(leaveHandler, /ctx\.isController\s*\?\s*\{\}\s*:\s*\{\s*speakerSeats:\s*\{\s*\$elemMatch:\s*\{\s*userId:\s*ctx\.user\._id/);
  assert.match(leaveHandler, /\$pull:\s*\{\s*speakerSeats:\s*\{\s*userId:\s*ctx\.user\._id/);
  assert.match(realtime, /seat < 1 \|\| seat > 24/);
  assert.match(realtime, /seat < 1 \|\| seat > 24\) continue/);
  assert.match(realtime, /host:set-account/);
});

test("leaving room clears stale host privileges and broadcasts the new host state", () => {
  const route = fs.readFileSync(path.join(root, "backend/routes/rooms.js"), "utf8");
  const client = fs.readFileSync(path.join(root, "voice-room.js"), "utf8");
  assert.match(route, /const wasHost = String\(room\.hostUser \|\| ""\) === req\.auth\.sub/);
  assert.match(route, /if \(wasHost\) room\.hostUser = null/);
  assert.match(route, /صاحب الغرفة لا يغادر غرفته/);
  assert.match(route, /emit\("room:host-account", \{ uid: null \}\)/);
  assert.match(client, /room\.host = data\.uid \? localKeyForUid\(data\.uid, "مضيف الغرفة"\) : null/);
});


test("concert room keeps the 24 speaker seats in a consistent six-column grid at every mobile width", () => {
  const bridge = fs.readFileSync(path.join(root, "voice-room.js"), "utf8");
  assert.ok(bridge.includes("#room-float-panel .seats"));
  assert.ok(bridge.includes("grid-template-columns:repeat(6,minmax(0,1fr))"));
  assert.ok(!bridge.includes("grid-template-columns:repeat(5,minmax(0,1fr))"));
  assert.ok(bridge.includes("for(let n=1;n<=24;n++)"));
});


test("collective room mic controls are permission-checked, persisted, and broadcast", () => {
  const realtime = fs.readFileSync(path.join(root, "backend/realtime.js"), "utf8");
  const bridge = fs.readFileSync(path.join(root, "voice-room.js"), "utf8");
  const client = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.match(realtime, /socket\.on\("room:mic:bulk"/);
  assert.match(realtime, /if \(!ctx \|\| !ctx\.isController\)/);
  assert.match(realtime, /"settings\.micLockedSeats": \{ \$ne: seat \}/);
  assert.match(realtime, /\$set: \{ "settings\.micLockedSeats": lockedSeats \}/);
  assert.match(realtime, /\$set: \{ "settings\.mutedUids": mutedUids \}/);
  assert.match(realtime, /emitRoom\(roomCode, "room:mic-lock-state"/);
  assert.match(realtime, /emitRoom\(roomCode, "host:mute-state"/);
  assert.match(realtime, /action === "clear-seats"/);
  assert.match(realtime, /emitRoom\(roomCode, "seats:state", \{ seats \}\)/);
  assert.match(realtime, /const retainedSeats = \(room\.speakerSeats \|\| \[\]\)\.filter/);
  assert.match(realtime, /protectedUsers\.has\(String\(seat\.userId\)\)/);
  assert.match(realtime, /action === "clear-chat"/);
  assert.match(realtime, /RoomMessage\.deleteMany\(\{ roomCode \}\)/);
  assert.match(realtime, /emitRoom\(roomCode, "room:chat:cleared"/);
  assert.match(realtime, /"settings\.micLockedSeats": \{ \$ne: seat \}/);
  assert.match(bridge, /bulkAction: async action/);
  assert.match(bridge, /SEAT_LOCKED:/);
  assert.match(client, /api\.bulkAction\(actions\[a\]\)/);
  assert.match(client, /api\.bulkAction\('clear-chat'\)/);
  assert.match(client, /socket\.on\('room:mic-lock-state'/);
  assert.match(client, /socket\.on\('room:chat:cleared'/);
});

test("individual host mute state is persisted so all backend instances enforce it", () => {
  const realtime = fs.readFileSync(path.join(root, "backend/realtime.js"), "utf8");
  assert.match(realtime, /persistedMuted = Array\.isArray\(room\.settings\?\.mutedUids\)/);
  assert.match(realtime, /\$addToSet: \{ "settings\.mutedUids": targetUid \}/);
  assert.match(realtime, /\$pull: \{ "settings\.mutedUids": targetUid \}/);
});


test("collective room microphone controls and chat clearing are authorized and persisted", () => {
  const realtime = fs.readFileSync(path.join(root, "backend/realtime.js"), "utf8");
  const client = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const bridge = fs.readFileSync(path.join(root, "voice-room.js"), "utf8");
  const bulkStart = realtime.indexOf('socket.on("room:mic:bulk"');
  assert.notEqual(bulkStart, -1);
  const bulk = realtime.slice(bulkStart, bulkStart + 5200);
  assert.match(bulk, /ctx\.isController/);
  assert.match(bulk, /settings\.micLockedSeats/);
  assert.match(bulk, /settings\.mutedUids/);
  assert.match(bulk, /RoomMessage\.deleteMany\(\{ roomCode \}\)/);
  assert.match(bulk, /room:chat:cleared/);
  assert.match(realtime, /"settings\.micLockedSeats":\s*\{\s*\$ne:\s*seat\s*\}/);
  assert.match(realtime, /persistedMuted/);
  assert.match(client, /actions=\{lockall:'lock-empty',unlockall:'unlock-all',muteall:'mute-all',unmuteall:'unmute-all',clear:'clear-seats'\}/);
  assert.match(client, /api\.bulkAction\('clear-chat'\)/);
  assert.match(client, /socket\.on\('room:chat:cleared'/);
  assert.match(client, /socket\.on\('room:mic-lock-state'/);
  assert.match(client, /active\.lock=\(ack\.lockedSeats\|\|\[\]\)/);
  assert.match(bridge, /bulkAction: async action/);
});
