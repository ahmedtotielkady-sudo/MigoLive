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

test("all remaining live game settlement routes persist request fingerprints", () => {
  const route = fs.readFileSync(path.join(root, "routes", "games.js"), "utf8");
  for (const gameId of ["wheel-animals", "fruit-luck", "big-warrior", "pizza"]) {
    assert.ok(route.includes('gameId: "' + gameId + '"'));
  }
  assert.equal((route.match(/idempotencyKey: key, requestHash/g) || []).length, 6);
  assert.ok(!fs.existsSync(path.join(root, "routes", "veggie.js")));
});

test("concurrent game round duplicates recover only the committed matching round", () => {
  const route = fs.readFileSync(path.join(root, "routes", "games.js"), "utf8");
  assert.ok(route.includes("async function recoverDuplicateRound"));
  assert.ok(route.includes("prior.requestHash !== requestHash"));
  assert.equal((route.match(/error && error.code === 11000/g) || []).length, 5);
  assert.ok(route.includes("تعذر تأكيد نتيجة الجولة"));
});

test("duplicate-key replay returns valid quoted game IDs for every remaining route", () => {
  const route = fs.readFileSync(path.join(root, "routes", "games.js"), "utf8");
  for (const gameId of ["wheel-animals", "fruit-luck", "big-warrior"]) {
    assert.ok(route.includes('gameId: "' + gameId + '", ...replay'));
  }
  assert.ok(!route.includes("gameId: wheel-animals"));
  assert.ok(!route.includes("gameId: fruit-luck"));
  assert.ok(!route.includes("gameId: big-warrior"));
  assert.ok(!route.includes("gameId: pizza"));
});

test("removed games are absent from app, room launcher, and server controls", () => {
  const launcher = fs.readFileSync(path.resolve(root, "..", "scripts", "apply-game-room-launcher.py"), "utf8");
  const index = fs.readFileSync(path.resolve(root, "..", "index.html"), "utf8");
  const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
  const bridge = fs.readFileSync(path.resolve(root, "..", "api-bridge.js"), "utf8");
  const gameControl = fs.readFileSync(path.join(root, "routes", "game-control.js"), "utf8");
  const policy = fs.readFileSync(path.join(root, "middleware", "requireGameEnabled.js"), "utf8");
  for (const source of [launcher, index, server, gameControl, policy]) {
    assert.ok(!/veggie|وليمة الخضار/i.test(source));
  }
  assert.ok(!fs.existsSync(path.resolve(root, "..", "games", "veggie.html")));
  assert.ok(!fs.existsSync(path.join(root, "routes", "veggie.js")));
  assert.ok(!fs.existsSync(path.join(root, "game-engines", "veggie.js")));
  assert.ok(!fs.existsSync(path.join(root, "models", "VeggieRound.js")));
});


test("pizza wagers debit the canonical wallet immediately and settle from ledger-backed bets", () => {
  const route = fs.readFileSync(path.join(root, "routes", "games.js"), "utf8");
  const html = fs.readFileSync(path.resolve(root, "..", "games", "pizza.html"), "utf8");
  const bridge = fs.readFileSync(path.resolve(root, "..", "api-bridge.js"), "utf8");
  assert.ok(route.includes('router.post("/pizza/bet"'));
  assert.ok(route.includes('router.post("/pizza/refund"'));
  assert.ok(route.includes('return new RegExp("^رهان وليمة الخضار")'));
  assert.ok(route.includes('user.coins -= amount'));
  assert.ok(route.includes('description: "مكسب لعبة وليمة الخضار"'));
  assert.ok(route.includes('JSON.stringify(requestedBets) !== JSON.stringify(actualBets)'));
  assert.ok(html.includes('request("bet",{round:round,index:i,amount:amount})'));
  assert.ok(html.includes('request("refund",{round:job.round},job.refundKey)'));
  assert.ok(html.includes('$("coins").textContent=fmt(coins)'));
  assert.ok(bridge.includes("'pizza:bet': '/games/pizza/bet'"));
  assert.ok(bridge.includes("'pizza:refund': '/games/pizza/refund'"));
});

test("Rocket Crash is policy-gated and uses server-side settlement", () => {
  const policy = fs.readFileSync(path.join(root, "middleware", "requireGameEnabled.js"), "utf8");
  const route = fs.readFileSync(path.join(root, "routes", "rocket-crash.js"), "utf8");
  const html = fs.readFileSync(path.resolve(root, "..", "games", "rocket-crash.html"), "utf8");
  assert.ok(policy.includes('  [/^\\/(?:rocket-crash)\\//, "rocket-crash"],'));
  assert.ok(route.includes('router.get("/rocket-crash/state"'));
  assert.ok(route.includes('router.post("/rocket-crash/start"'));
  assert.ok(route.includes('router.post("/rocket-crash/cashout"'));
  assert.ok(route.includes('router.post("/rocket-crash/cancel"'));
  assert.ok(html.includes("migo:game:request"));
  assert.ok(!html.includes("localStorage.getItem('cr-bal')"));
  assert.ok(!html.includes("bal+=10000"));
});


test("Rocket Crash rounds settle and broadcast while the player is outside the game", () => {
  const settler = fs.readFileSync(path.join(root, "utils", "rocket-crash-settler.js"), "utf8");
  const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
  const bridge = fs.readFileSync(path.resolve(root, "..", "api-bridge.js"), "utf8");
  assert.ok(server.includes('require("./utils/rocket-crash-settler").startRocketCrashSettler(io)'));
  assert.ok(settler.includes('status: "accepted"'));
  assert.ok(settler.includes('status: "lost"'));
  assert.ok(settler.includes('userRoom.emit("game:result", {'));
  assert.ok(settler.includes('userRoom.emit("wallet:updated"'));
  assert.ok(settler.includes('RocketCrashRound.findById("global")'));
  assert.ok(settler.includes('GameRound.updateMany('));
  assert.ok(settler.includes('io.emit("rocket-crash:round"'));
  assert.ok(settler.includes('setInterval(settleDueRounds, intervalMs)'));
  assert.ok(bridge.includes("payload.gameId==='rocket-crash'&&payload.crashed===true"));
  assert.ok(bridge.includes("انتهت جولة الصاروخ تلقائيًا"));
  assert.ok(!settler.includes('"/rocket-crash/start"'));
});


test("Rocket Crash uses one automatic shared round even without a bet", () => {
  const route = fs.readFileSync(path.join(root, "routes", "rocket-crash.js"), "utf8");
  const model = fs.readFileSync(path.join(root, "models", "RocketCrashRound.js"), "utf8");
  const html = fs.readFileSync(path.resolve(root, "..", "games", "rocket-crash.html"), "utf8");
  assert.ok(route.includes('currentGlobalRound(session)'));
  assert.ok(route.includes('hasBet, hasCashed'));
  assert.ok(model.includes('_id: { type: String, default: "global" }'));
  assert.ok(html.includes("if(polling||busy)return;"));
  assert.ok(html.includes("setInterval(()=>pollServer(),500)"));
});

test("Rocket Crash continues the shared flight after cashout", () => {
  const route = fs.readFileSync(path.join(root, "routes", "rocket-crash.js"), "utf8");
  const html = fs.readFileSync(path.resolve(root, "..", "games", "rocket-crash.html"), "utf8");
  assert.ok(route.includes('status: { $in: ["accepted", "settled"] }'));
  assert.ok(html.includes("bet.st='cashed';bet.win=Number(r.payout)||0;res="));
  assert.ok(html.includes("ثم انفجر الصاروخ عند ×"));
});


test("Rocket Crash debits, cashouts, and refunds are recorded against the same server wallet", () => {
  const route = fs.readFileSync(path.join(root, "routes", "rocket-crash.js"), "utf8");
  assert.ok(route.includes("const balanceBeforeBet = user.coins;"));
  assert.ok(route.includes("from: user._id, to: user._id, actorUserId: user._id, targetUserId: user._id,"));
  assert.ok(route.includes("beforeBalance: balanceBeforeBet, afterBalance: user.coins"));
  assert.ok(route.includes("beforeBalance: user.coins - payout, afterBalance: user.coins"));
  assert.ok(route.includes("beforeBalance: user.coins - round.bet, afterBalance: user.coins"));
  assert.ok(route.includes('Wallet.updateOne(\n        { userId: user._id }, { $set: { balance: user.coins } }'));
});


test("Rocket Crash uses a fresh random crash point strictly below 22x", () => {
  const engine = require("../game-engines/rocket-crash");
  const outcomes = new Set();
  for (let i = 0; i < 5000; i++) {
    const crashPoint = engine.generateCrashPoint();
    assert.ok(crashPoint >= 1 && crashPoint < 22, "crash point must stay in [1x, 22x)");
    outcomes.add(crashPoint);
  }
  assert.equal(engine.MAX_MULTIPLIER, 21.99);
  assert.ok(outcomes.size > 100, "crash points should vary randomly between rounds");
  assert.ok(engine.multiplierAt(0, 10 ** 9) < 22, "flight multiplier must never reach 22x");
});
