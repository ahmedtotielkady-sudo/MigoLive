"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const pizza = require("../game-engines/pizza");
test("pizza validates bets and computes server payout", () => {
  const fixed = Buffer.alloc(8);
  fixed.writeUInt32BE(0xffffffff, 0);
  fixed.writeUInt32BE(0xffffffff, 4);
  const result = pizza.play([10,0,0,0,0,0,0,0], () => fixed);
  assert.equal(result.totalBet, 10);
  assert.ok(Array.isArray(result.winners));
  assert.ok(result.payout >= 0);
});
test("pizza rejects malformed and excessive bets", () => {
  assert.throws(() => pizza.play([10,0]), /توزيع/);
  assert.throws(() => pizza.play([11,0,0,0,0,0,0,0]), /توزيع/);
  assert.throws(() => pizza.play([5000000,10,0,0,0,0,0,0]), /إجمالي/);
});
