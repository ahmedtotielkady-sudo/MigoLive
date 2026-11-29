"use strict";
const crypto = require("crypto");
const FOODS = [
  { e: "🥕", m: 5, g: "v" }, { e: "🥑", m: 5, g: "v" },
  { e: "🥬", m: 5, g: "v" }, { e: "🍅", m: 5, g: "v" },
  { e: "🌯", m: 10, g: "m" }, { e: "🌭", m: 15, g: "m" },
  { e: "🍕", m: 25, g: "m" }, { e: "🍗", m: 45, g: "m" }
];
const MAX_TOTAL_BET = 5_000_000;
function play(bets, randomBytes = crypto.randomBytes) {
  if (!Array.isArray(bets) || bets.length !== FOODS.length ||
      bets.some(v => !Number.isSafeInteger(v) || v < 0 || v > MAX_TOTAL_BET || v % 10 !== 0)) {
    throw Object.assign(new Error("توزيع الرهانات غير صحيح"), { status: 400 });
  }
  const totalBet = bets.reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(totalBet) || totalBet < 10 || totalBet > MAX_TOTAL_BET)
    throw Object.assign(new Error("إجمالي الرهان خارج الحد المسموح"), { status: 400 });
  const bytes = randomBytes(4);
  const value = bytes.readUInt32BE(0) / 0x100000000;
  let outcome;
  if (value < 1 / 500) {
    const group = randomBytes(1)[0] % 2 ? "m" : "v";
    const members = FOODS.map((f, i) => f.g === group ? i : -1).filter(i => i >= 0);
    const target = members[randomBytes(4).readUInt32BE(0) % members.length];
    outcome = { type: "group", group, target, winners: members };
  } else {
    const weights = FOODS.map(f => 1 / f.m);
    const sum = weights.reduce((a, b) => a + b, 0);
    let roll = randomBytes(4).readUInt32BE(0) / 0x100000000 * sum, index = weights.length - 1;
    for (let i = 0; i < weights.length; i++) { roll -= weights[i]; if (roll < 0) { index = i; break; } }
    outcome = { type: "single", index, target: index, winners: [index] };
  }
  const payout = outcome.winners.reduce((sum, i) => sum + bets[i] * FOODS[i].m, 0);
  return { ...outcome, animalIndex: outcome.target, multiplier: FOODS[outcome.target].m,
    totalBet, payout, net: payout - totalBet };
}
module.exports = { play, FOODS, MAX_TOTAL_BET };
