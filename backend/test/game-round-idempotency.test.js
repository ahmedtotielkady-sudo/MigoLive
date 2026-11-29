"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");

test("game rounds persist a bounded request fingerprint", () => {
  const schema = require("../models/GameRound").schema;
  assert.ok(schema.path("idempotencyKey").options.unique);
  assert.ok(schema.path("requestHash"));
  assert.equal(schema.path("requestHash").options.maxlength, 64);
});

test("all live game settlement routes persist request fingerprints", () => {
  const route = fs.readFileSync(path.join(root, "routes", "games.js"), "utf8");
  for (const gameId of ["slot-777", "wheel-animals", "fruit-luck", "big-warrior"]) {
    assert.ok(route.includes('gameId: "' + gameId + '"'));
  }
  assert.equal((route.match(/idempotencyKey: key, requestHash/g) || []).length, 4);
});

test("concurrent game round duplicates recover only the committed matching round", () => {
  const route = fs.readFileSync(path.join(root, "routes", "games.js"), "utf8");
  assert.ok(route.includes("async function recoverDuplicateRound"));
  assert.ok(route.includes("prior.requestHash !== requestHash"));
  assert.equal((route.match(/error && error.code === 11000/g) || []).length, 4);
  assert.ok(route.includes("تعذر تأكيد نتيجة الجولة"));
});

test("duplicate-key replay returns valid quoted game IDs for every route", () => {
  const route = fs.readFileSync(path.join(root, "routes", "games.js"), "utf8");
  for (const gameId of ["wheel-animals", "fruit-luck", "big-warrior"]) {
    assert.ok(route.includes('gameId: "' + gameId + '", ...replay'));
  }
  assert.ok(!route.includes("gameId: wheel-animals"));
  assert.ok(!route.includes("gameId: fruit-luck"));
  assert.ok(!route.includes("gameId: big-warrior"));
});

test("Fruit Luck is listed in the Games section and in-room game picker", () => {
  const launcher = fs.readFileSync(path.resolve(root, "..", "scripts", "apply-game-room-launcher.py"), "utf8");
  const bridge = fs.readFileSync(path.resolve(root, "..", "api-bridge.js"), "utf8");
  const game = fs.readFileSync(path.resolve(root, "..", "games", "fruit-luck.html"), "utf8");
  assert.ok(launcher.includes('name:"وليمة الحظ",url:"games/fruit-luck.html"'));
  assert.ok(launcher.includes('g.name==="وليمة الحظ"'));
  assert.ok(bridge.includes("'fruit-luck:spin': '/games/fruit-luck/spin'"));
  assert.ok(game.includes('migoGameCall("fruit-luck","spin"'));
});
