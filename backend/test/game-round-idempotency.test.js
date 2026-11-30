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
  for (const gameId of ["wheel-animals", "fruit-luck", "big-warrior"]) {
    assert.ok(route.includes('gameId: "' + gameId + '"'));
  }
  assert.equal((route.match(/idempotencyKey: key, requestHash/g) || []).length, 3);
  const veggieRoute = fs.readFileSync(path.join(root, "routes", "veggie.js"), "utf8");
  assert.ok(veggieRoute.includes("idempotencyKey:key,requestHash"));
});

test("concurrent game round duplicates recover only the committed matching round", () => {
  const route = fs.readFileSync(path.join(root, "routes", "games.js"), "utf8");
  assert.ok(route.includes("async function recoverDuplicateRound"));
  assert.ok(route.includes("prior.requestHash !== requestHash"));
  assert.equal((route.match(/error && error.code === 11000/g) || []).length, 3);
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

test("veggie game uses cryptographic shared rounds and the Migo wallet ledger", () => {
  const engine = require("../game-engines/veggie");
  const route = fs.readFileSync(path.join(root, "routes", "veggie.js"), "utf8");
  assert.equal(engine.CYCLE, 29);
  assert.equal(engine.clock(0).round, 0);
  assert.equal(engine.clock(0).offset, 0);
  for (let i = 0; i < 100; i++) {
    const outcome = engine.outcome();
    assert.ok(["single", "group"].includes(outcome.type));
    assert.ok(Number.isInteger(outcome.target) && outcome.target >= 0 && outcome.target < 8);
  }
  assert.equal(engine.wins({type:"single",i:0,target:0},0), true);
  assert.equal(engine.wins({type:"single",i:0,target:0},1), false);
  assert.ok(route.includes("WalletTransaction.create"));
  assert.ok(route.includes("async function settleDue"));
  assert.ok(route.includes("E.wins(result,food)"));
  assert.ok(route.includes('status=payout>0?"settled":"lost"'));
});

test("veggie accepted bets are settled by the server background worker", () => {
  const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
  const route = fs.readFileSync(path.join(root, "routes", "veggie.js"), "utf8");
  assert.ok(server.includes("veggieGames.settleDue(io)"));
  assert.ok(server.includes("setInterval"));
  assert.ok(route.includes('status:"accepted"'));
  assert.ok(route.includes('bet.status=payout>0?"settled":"lost"'));
  assert.ok(route.includes('io.to("user:"+notify.userId).emit("wallet:updated"'));
});
