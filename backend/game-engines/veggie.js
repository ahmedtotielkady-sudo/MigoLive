"use strict";
const FOODS = Object.freeze([
  { multiplier: 5, group: "v" }, { multiplier: 5, group: "v" },
  { multiplier: 5, group: "v" }, { multiplier: 5, group: "v" },
  { multiplier: 10, group: "m" }, { multiplier: 15, group: "m" },
  { multiplier: 25, group: "m" }, { multiplier: 45, group: "m" }
]);
const BET_SECONDS = 20, SPIN_SECONDS = 5, WAIT_SECONDS = 4;
const CYCLE_SECONDS = BET_SECONDS + SPIN_SECONDS + WAIT_SECONDS;
function rngFor(seed) {
  let a = (Math.imul(seed, 2654435761) ^ 0x9e3779b9) >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
function drawOutcome(rng) {
  const weights = FOODS.map(food => 1 / food.multiplier);
  let roll = rng() * weights.reduce((a, b) => a + b, 0), i = 0;
  for (; i < weights.length; i++) { roll -= weights[i]; if (roll <= 0) break; }
  return { type: "single", i: Math.min(i, FOODS.length - 1) };
}
function outcomeFor(round) {
  const rng = rngFor(round);
  const batch = Math.floor(round / 500), batchRng = rngFor(batch + 7777777);
  const groupRound = batch * 500 + Math.floor(batchRng() * 500);
  const group = batchRng() < 0.5 ? "v" : "m";
  const outcome = round === groupRound ? { type: "group", group } : drawOutcome(rng);
  outcome.target = outcome.type === "single" ? outcome.i :
    [0,1,2,3,4,5,6,7].filter(i => FOODS[i].group === outcome.group)[Math.floor(rng() * 4)];
  return outcome;
}
function clock(now = Date.now()) {
  const round = Math.floor(now / (CYCLE_SECONDS * 1000));
  const elapsed = (now - round * CYCLE_SECONDS * 1000) / 1000;
  return { round, elapsed, phase: elapsed < BET_SECONDS ? "bet" : elapsed < BET_SECONDS + SPIN_SECONDS ? "spin" : "wait",
    remaining: Math.max(0, Math.ceil((elapsed < BET_SECONDS ? BET_SECONDS : elapsed < BET_SECONDS + SPIN_SECONDS ? BET_SECONDS + SPIN_SECONDS : CYCLE_SECONDS) - elapsed)) };
}
function payoutFor(bets, outcome) {
  const winners = outcome.type === "single" ? [outcome.i] : FOODS.map((f, i) => f.group === outcome.group ? i : -1).filter(i => i >= 0);
  return winners.reduce((sum, i) => sum + (bets[i] || 0) * FOODS[i].multiplier, 0);
}
function validateBet(index, amount) {
  if (!Number.isInteger(index) || index < 0 || index >= FOODS.length ||
      !Number.isSafeInteger(amount) || amount < 10 || amount > 100000 || ![10,50,100,1000,10000].includes(amount))
    throw Object.assign(new Error("قيمة الرهان غير صحيحة"), { status: 400 });
}
module.exports = { FOODS, BET_SECONDS, SPIN_SECONDS, WAIT_SECONDS, CYCLE_SECONDS, clock, outcomeFor, payoutFor, validateBet };
