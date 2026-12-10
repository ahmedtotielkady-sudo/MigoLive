"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");

test("Android room UI loads the LiveKit and Socket.IO audio bridge", () => {
  const workflow = fs.readFileSync(path.join(root, ".github/workflows/android-preview.yml"), "utf8");
  const bridge = fs.readFileSync(path.join(root, "voice-room.js"), "utf8");
  assert.ok(workflow.includes("livekit-client@2.25.0"));
  assert.ok(workflow.includes("cp voice-room.js www/voice-room.js"));
  assert.ok(workflow.includes("android.permission.RECORD_AUDIO"));
  assert.ok(workflow.includes("android.permission.MODIFY_AUDIO_SETTINGS"));
  const index = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.ok(index.includes('<script src="https://cdn.jsdelivr.net/npm/livekit-client@2.25.0/dist/livekit-client.umd.min.js"></script>'));
  assert.ok(index.includes('<script src="voice-room.js"></script>'));
  assert.ok(!index.includes('<script src="room-voice.js"></script>'));
  assert.ok(index.indexOf("livekit-client@2.25.0") < index.indexOf('src="voice-room.js"'));
  assert.ok(bridge.includes("window.io(origin"));
  assert.ok(bridge.includes('"/rooms/livekit/" + session.roomCode + "/token"'));
  assert.ok(!bridge.includes('apiRequest("/rooms/" + roomCode + "/join"'));
  assert.ok(bridge.includes("local.serverMember = remote.isMember === true"));
  assert.ok(bridge.includes('target.pass === true && !target.serverMember'));
});

test("room membership and seat actions are confirmed by the server before local UI changes", () => {
  const bridge = fs.readFileSync(path.join(root, "voice-room.js"), "utf8");
  assert.ok(bridge.includes('emitAck(socket, "room:join"'));
  assert.ok(bridge.includes('emitAck(voiceSession.socket, "seat:take"'));
  assert.ok(bridge.includes('emitAck(session.socket, "seat:leave"')); // only explicit room exit releases the seat
  assert.ok(bridge.includes('emitAck(session.socket, "mic:state"'));
});

test("LiveKit audio is attached for remote tracks and local publishing requires server permission", () => {
  const bridge = fs.readFileSync(path.join(root, "voice-room.js"), "utf8");
  assert.ok(bridge.includes("events.TrackSubscribed"));
  assert.ok(bridge.includes("track.attach()"));
  assert.ok(bridge.includes("response.enabled !== true"));
  assert.ok(bridge.includes("setMicrophoneEnabled(true)"));
  assert.ok(bridge.includes("LIVEKIT_RETRY_DELAYS"));
  assert.ok(bridge.includes("connectLiveKit(session)"));
  assert.ok(bridge.includes("unlockRemoteAudio"));
  assert.ok(bridge.includes("session.wantMic"));
  assert.ok(!bridge.includes("room.hostUser = talk ? me : null"));
  assert.ok(bridge.includes("The bottom microphone button controls audio only"));
});

test("Capacitor localhost origins are allowed by the API and realtime CORS gates", () => {
  const server = fs.readFileSync(path.join(root, "backend/server.js"), "utf8");
  const realtime = fs.readFileSync(path.join(root, "backend/realtime.js"), "utf8");
  for (const origin of ["https://localhost", "http://localhost", "capacitor://localhost"]) {
    assert.ok(server.includes(origin));
    assert.ok(realtime.includes(origin));
  }
});


test("LiveKit must be configured before the server grants a real microphone", () => {
  const realtime = fs.readFileSync(path.join(root, "backend/realtime.js"), "utf8");
  const route = fs.readFileSync(path.join(root, "backend/routes/livekit.js"), "utf8");
  assert.ok(realtime.includes('if (!livekit) throw new Error("LIVEKIT_NOT_CONFIGURED")'));
  assert.ok(realtime.includes('if (enabled && payload.transport === "livekit" && !livekit)'));
  assert.ok(route.includes('return res.status(503).json({ ok: false, message: "خدمة الصوت الجديدة غير مهيأة بعد" })'));
});

test("Only the maintained LiveKit room bridge is loaded by the app", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const liveKitTag = '<script src="https://cdn.jsdelivr.net/npm/livekit-client@2.25.0/dist/livekit-client.umd.min.js"></script>';
  const bridgeTag = '<script src="voice-room.js"></script>';
  assert.ok(html.includes(liveKitTag));
  assert.ok(html.includes(bridgeTag));
  assert.ok(!html.includes('<script src="room-voice.js"></script>'));
  assert.ok(html.indexOf(liveKitTag) < html.indexOf(bridgeTag));
});


test("Room microphone button toggles on/off and exposes its visual state", () => {
  const bridge = fs.readFileSync(path.join(root, "voice-room.js"), "utf8");
  assert.ok(bridge.includes("await setLocalMicrophone(!talk)"));
  assert.ok(bridge.includes('button.setAttribute("aria-pressed", enabled ? "true" : "false")'));
  assert.ok(bridge.includes('button.dataset.micState = enabled ? "on" : "off"'));
  assert.ok(bridge.includes('button.classList.toggle("migo-mic-on", enabled)'));
  assert.ok(bridge.includes('button.classList.toggle("migo-mic-off", !enabled)'));
  assert.ok(bridge.includes('if (mic.dataset.busy === "true") return'));
  assert.ok(bridge.includes('mic.disabled = true'));
});


test("LiveKit disconnect revokes the server mic lease while retaining reconnect intent", () => {
  const bridge = fs.readFileSync(path.join(root, "voice-room.js"), "utf8");
  assert.ok(bridge.includes('emitAck(session.socket, "mic:state", { enabled: false, transport: "livekit" }).catch(() => {})'));
  assert.ok(bridge.includes("if (session.wantMic === true)"));
  assert.ok(bridge.includes("if (session.wantMic) await setLocalMicrophone(true)"));
});

test("The mic can be muted through the server while LiveKit media is disconnected", () => {
  const bridge = fs.readFileSync(path.join(root, "voice-room.js"), "utf8");
  assert.ok(bridge.includes('if (enabled && !session.liveRoom) throw new Error("اتصال الصوت لم يكتمل بعد")'));
  assert.ok(bridge.includes('if (session.liveRoom) {\n        try { await session.liveRoom.localParticipant.setMicrophoneEnabled(false); } catch (_) {}'));
  assert.ok(bridge.includes('const response = await emitAck(session.socket, "mic:state", { enabled: enabled === true, transport: "livekit" })'));
});


test("Tapping the occupied speaker seat never releases it; the bottom mic control handles mute only", () => {
  const bridge = fs.readFileSync(path.join(root, "voice-room.js"), "utf8");
  const seatHandler = bridge.slice(bridge.indexOf('container.querySelectorAll("[data-s]")'), bridge.indexOf('container.querySelectorAll("[data-s]")', bridge.indexOf('container.querySelectorAll("[data-s]")') + 1));
  assert.ok(seatHandler.includes('if (occupied === me)'));
  assert.ok(seatHandler.includes('أنت جالس على المايك بالفعل'));
  const occupiedBranch = seatHandler.slice(seatHandler.indexOf("if (occupied === me)"), seatHandler.indexOf("} else if (!occupied)"));
  assert.ok(!occupiedBranch.includes('emitAck(voiceSession.socket, "seat:leave"'));
  assert.ok(!occupiedBranch.includes("setLocalMicrophone"));
  const micHandler = bridge.slice(bridge.indexOf('const mic = container.querySelector("#mic")'), bridge.indexOf('const host = container.querySelector("#hostMic")'));
  assert.ok(micHandler.includes('await setLocalMicrophone(!talk)'));
  assert.ok(!micHandler.includes('seat:leave'));
});
