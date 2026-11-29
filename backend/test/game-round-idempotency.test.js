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

test("legacy feast-of-fortune is absent while veggie is registered", () => {
  const launcher = fs.readFileSync(path.resolve(root, "..", "scripts", "apply-game-room-launcher.py"), "utf8");
  const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
  const gameControl = fs.readFileSync(path.join(root, "routes", "game-control.js"), "utf8");
  const policy = fs.readFileSync(path.join(root, "middleware", "requireGameEnabled.js"), "utf8");
  for (const source of [launcher, server, gameControl, policy]) {
    assert.ok(!source.includes("feast-of-fortune"));
    assert.ok(!source.includes("وليمة الحظ"));
  }
  assert.ok(launcher.includes("وليمة الخضار"));
  assert.ok(gameControl.includes('id: "veggie"'));
  assert.ok(policy.includes('"veggie"'));
});

test("veggie game uses server-side shared rounds and wallet settlement", () => {
  const engine = require("../game-engines/veggie");
  const route = fs.readFileSync(path.join(root, "routes", "veggie.js"), "utf8");
  assert.equal(engine.CYCLE_SECONDS, 29);
  assert.equal(engine.clock(0).round, 0);
  assert.equal(engine.clock(0).phase, "bet");
  assert.deepEqual(engine.outcomeFor(17), engine.outcomeFor(17));
  assert.equal(engine.payoutFor([10,0,0,0,0,0,0,0], {type:"single",i:0}), 50);
  assert.ok(route.includes('WalletTransaction.create'));
  assert.ok(route.includes('/veggie/settle'));
  assert.ok(route.includes('status = payout > 0 ? "settled" : "lost"'));
});

test("veggie rounds have a server-side automatic settlement worker", () => {
  const worker = fs.readFileSync(path.join(root, "services", "veggie-settlement.js"), "utf8");
  const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
  assert.ok(server.includes('startVeggieSettlement(io)'));
  assert.ok(worker.includes('status: "accepted"'));
  assert.ok(worker.includes('round.status = payout > 0 ? "settled" : "lost"'));
  assert.ok(worker.includes('"veggie:round-result"'));
  assert.ok(worker.includes('"wallet:updated"'));
  assert.ok(worker.includes('setInterval(() => settlePending(io), 2000)'));
});
