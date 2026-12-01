"use strict";
const crypto = require("crypto");
const FOODS = [
  { name: "جزر", emoji: "🥕", multiplier: 5, group: "v" },
  { name: "أفوكادو", emoji: "🥑", multiplier: 5, group: "v" },
  { name: "خس", emoji: "🥬", multiplier: 5, group: "v" },
  { name: "طماطم", emoji: "🍅", multiplier: 5, group: "v" },
  { name: "راب", emoji: "🌯", multiplier: 10, group: "m" },
  { name: "هوت دوج", emoji: "🌭", multiplier: 15, group: "m" },
  { name: "بيتزا", emoji: "🍕", multiplier: 25, group: "m" },
  { name: "دجاج", emoji: "🍗", multiplier: 45, group: "m" }
];
const MAX_TOTAL_BET = 5000000;
function play(bets, randomBytes = crypto.randomBytes) {
  if (!Array.isArray(bets) || bets.length !== FOODS.length ||
      bets.some(v => !Number.isSafeInteger(v) || v < 0 || v > MAX_TOTAL_BET || v % 10 !== 0)) {
    throw Object.assign(new Error("توزيع الرهانات غير صحيح"), { status: 400 });
  }
  const totalBet = bets.reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(totalBet) || totalBet < 1 || totalBet > MAX_TOTAL_BET) {
    throw Object.assign(new Error("إجمالي الرهان خارج الحد المسموح"), { status: 400 });
  }
  const bytes = randomBytes(12);
  const rand = (offset = 0) => bytes.readUInt32BE(offset) / 0x100000000;
  let outcome;
  if (rand() < 0.002) {
    const group = rand(4) < 0.5 ? "v" : "m";
    const winners = FOODS.map((f, i) => f.group === group ? i : -1).filter(i => i >= 0);
    outcome = { type: "group", group, g: group, index: winners[Math.floor(rand(8) * winners.length)], winners };
  } else {
    const weights = FOODS.map(f => 1 / f.multiplier);
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    let roll = rand(4) * totalWeight, index = weights.length - 1;
    for (let i = 0; i < weights.length; i++) { roll -= weights[i]; if (roll < 0) { index = i; break; } }
    outcome = { type: "single", index, winners: [index] };
  }
  const payout = outcome.winners.reduce((sum, i) => sum + bets[i] * FOODS[i].multiplier, 0);
  return { ...outcome, target: outcome.index, emoji: FOODS[outcome.index].emoji,
    food: FOODS[outcome.index].name, multiplier: FOODS[outcome.index].multiplier,
    totalBet, payout, net: payout - totalBet };
}
module.exports = { play, FOODS, MAX_TOTAL_BET };
