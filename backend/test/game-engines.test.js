"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const wheel = require("../game-engines/wheel-animals");
const fruit = require("../game-engines/fruit-luck");
const warrior = require("../game-engines/big-warrior");

test("Animal wheel settles the same indexed animal and multiplier", () => {
  const result = wheel.play([0, 0, 0, 0, 0, 0, 500, 0], () => {
    const bytes = Buffer.alloc(4);
    // Pick a value in the goat interval of the weighted distribution.
    bytes.writeUInt32BE(0xB0000000);
    return bytes;
  });
  assert.ok(Number.isInteger(result.index) && result.index >= 0 && result.index < wheel.ANIMALS.length);
  assert.equal(result.animal, wheel.ANIMALS[result.index].name);
  assert.equal(result.index, 6);
  assert.equal(result.animal, "ماعز");
  assert.equal(result.payout, 2500);
  assert.equal(result.net, result.payout - result.totalBet);
});

test("Fruit Luck result and payout use the same server-selected symbol", () => {
  const bets = { m: 10, "77": 10, o: 10 };
  const cases = [
    [0, "77", 80],
    [300, "o", 20],
    [700, "m", 20]
  ];
  for (const [draw, symbol, payout] of cases) {
    const result = fruit.play(bets, () => draw);
    assert.equal(result.result, symbol);
    assert.equal(result.payout, payout);
    assert.equal(result.net, payout - result.totalBet);
  }
});

test("Big Warrior winner and payout are determined by the engine", () => {
  const result = warrior.play({ bet: 100, pick: "lion", randomInt: () => 0 });
  assert.equal(result.winner, "lion");
  assert.equal(result.won, true);
  assert.equal(result.payout, 200);
  assert.throws(() => warrior.play({ bet: 99, pick: "lion" }), /الرهان/);
});


const rocket = require("../game-engines/rocket-crash");
test("Rocket Crash validates supported server-side bets", () => {
  for (const bet of rocket.BETS) assert.doesNotThrow(() => rocket.validateBet(bet));
  assert.throws(() => rocket.validateBet(99), /الرهان/);
  assert.throws(() => rocket.validateBet(100.5), /الرهان/);
});
test("Rocket Crash multiplier is derived from server time and capped", () => {
  const start = 1_000_000;
  assert.equal(rocket.multiplierAt(start, start), 1);
  const visibleValue = rocket.multiplierAt(start, start + 1000);
  assert.ok(visibleValue > 1);
  assert.equal(Number(visibleValue.toFixed(2)), visibleValue, "server multiplier must match the two-decimal display");
  assert.equal(rocket.multiplierAt(start, start + 1_000_000), rocket.MAX_MULTIPLIER);
});
test("Rocket Crash crash point is bounded and rounded", () => {
  for (let i = 0; i < 100; i++) {
    const value = rocket.generateCrashPoint();
    assert.ok(value >= 1 && value <= rocket.MAX_MULTIPLIER);
    assert.equal(Number(value.toFixed(2)), value);
  }
});
