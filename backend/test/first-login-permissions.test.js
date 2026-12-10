"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");

test("joining a room and taking a speaker seat never opens the microphone", () => {
  const voice = fs.readFileSync(path.join(root, "voice-room.js"), "utf8");
  assert.match(voice, /voiceSession = \{ roomCode, socket, liveRoom: null, closing: false, uid: joined\.uid \};\s*\/\/ A seat grants speaking eligibility only; it never opens the microphone\.\s*talk = false;\s*voiceSession\.wantMic = false;/);
  assert.match(voice, /await emitAck\(voiceSession\.socket, "seat:take", \{ seat: index \+ 1 \} \);\s*talk = false;/);
  assert.match(voice, /await connectLiveKit\(voiceSession\);\s*\/\/ Explicitly revoke any stale microphone lease when entering a room\.\s*await setLocalMicrophone\(false\);/);
});

test("first-login onboarding requests permissions only after user action", () => {
  const onboarding = fs.readFileSync(path.join(root, "first-run-permissions.js"), "utf8");
  assert.ok(onboarding.includes("navigator.mediaDevices.getUserMedia({ audio: true })"));
  assert.ok(onboarding.includes('plugins.Geolocation.requestPermissions()'));
  assert.ok(onboarding.includes('plugins.Camera.requestPermissions({ permissions: ["photos"] })'));
  assert.ok(onboarding.includes('allow.addEventListener("click"'));
  assert.ok(onboarding.includes('localStorage.setItem(KEY, "1")'));
  assert.ok(onboarding.includes("track.stop()"));
});

test("Android preview installs the Capacitor permission plugins and includes onboarding", () => {
  const workflow = fs.readFileSync(path.join(root, ".github/workflows/android-preview.yml"), "utf8");
  assert.ok(workflow.includes("@capacitor/camera@^8"));
  assert.ok(workflow.includes("@capacitor/geolocation@^8"));
  assert.ok(workflow.includes("cp first-run-permissions.js www/first-run-permissions.js"));
  assert.ok(workflow.includes('<script src="first-run-permissions.js"></script>'));
});
