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
  assert.match(realtime, /online,\s*seats:/);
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
  assert.match(realtime, /isController:\s*String\(room\.owner\)[\s\S]*?String\(room\.hostUser/);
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


test("realtime room leave releases the final host identity and server microphone state", () => {
  const realtime = fs.readFileSync(path.join(root, "backend/realtime.js"), "utf8");
  const bridge = fs.readFileSync(path.join(root, "api-bridge.js"), "utf8");
  const index = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const start = realtime.indexOf('socket.on("room:leave"');
  assert.notEqual(start, -1, "room:leave handler exists");
  const handler = realtime.slice(start, start + 4200);
  assert.match(handler, /RoomPresence\.deleteOne/);
  assert.match(handler, /releaseMic\(roomCode, socket\.auth\.sub, socket\.id\)/);
  assert.match(handler, /sameUserStillPresent/);
  assert.match(handler, /leavingWasHost/);
  assert.match(handler, /room:host-account/);
  assert.match(handler, /seats:state/);
  assert.match(bridge, /leaveRoom:async\(\)=>/);
  assert.match(index, /m\.querySelector\('#hostMic'\)/);
  assert.match(index, /rt\.setMic\(!window\.migoRoomMicEnabled\)/);
  assert.match(index, /on\('migo:room-host-account'/);
});

test("room host mic is authorized by server role, not a local-only toggle", () => {
  const bridge = fs.readFileSync(path.join(root, "api-bridge.js"), "utf8");
  const index = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const realtime = fs.readFileSync(path.join(root, "backend/realtime.js"), "utf8");
  assert.match(bridge, /window\.migoRoomIsOwner=!!result\.isOwner/);
  assert.match(index, /rt\.setHostAccount\(uid\)/);
  assert.match(index, /اطلب من مالك الغرفة تعيينك مضيفاً/);
  const start = realtime.indexOf('socket.on("mic:state"');
  const handler = realtime.slice(start, start + 1600);
  assert.match(handler, /const isHost = String\(room\.hostUser \|\| ""\) === String\(ctx\.user\._id\)/);
  assert.match(handler, /!isOwner && !hasSeat/);
});
