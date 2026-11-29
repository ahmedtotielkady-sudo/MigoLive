"use strict";

const crypto = require("crypto");

const FOODS = Object.freeze([
  { emoji: "🥕", multiplier: 5, group: "v" },
  { emoji: "🥑", multiplier: 5, group: "v" },
  { emoji: "🥬", multiplier: 5, group: "v" },
  { emoji: "🍅", multiplier: 5, group: "v" },
  { emoji: "🌯", multiplier: 10, group: "m" },
  { emoji: "🌭", multiplier: 15, group: "m" },
  { emoji: "🍕", multiplier: 25, group: "m" },
  { emoji: "🍗", multiplier: 45, group: "m" }
]);
const BET_MS = 20_000;
const SPIN_MS = 5_000;
const WAIT_MS = 4_000;
const CYCLE_MS = BET_MS + SPIN_MS + WAIT_MS;
const MAX_TOTAL_BET = 5_000_000;

function secretValue(secret) {
  const value = String(secret || process.env.WALIMA_GAME_SECRET || process.env.JWT_SECRET || "");
  if (value.length < 24) {
    throw Object.assign(new Error("سر اللعبة غير مضبوط على الخادم"), { status: 503 });
  }
  return value;
}

function rngFor(round, secret, label = "round") {
  const digest = crypto.createHmac("sha256", secretValue(secret))
    .update(label + ":" + String(round)).digest();
  let a = digest.readUInt32BE(0);
  return function random() {
    a = (a + 0x6D2B79F5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function pickInGroup(group, random) {
  const indices = FOODS.map((food, index) => food.group === group ? index : -1).filter(index => index >= 0);
  return indices[Math.floor(random() * indices.length)];
}

function outcomeFor(round, secret) {
  const random = rngFor(round, secret);
  const block = Math.floor(round / 500);
  const blockRandom = rngFor(block + 7777777, secret, "group");
  const groupRound = block * 500 + Math.floor(blockRandom() * 500);
  const group = blockRandom() < 0.5 ? "v" : "m";
  let outcome;
  if (round === groupRound) {
    outcome = { type: "group", group };
  } else {
    const weights = FOODS.map(food => 1 / food.multiplier);
    const totalWeight = weights.reduce((sum, value) => sum + value, 0);
    let pick = random() * totalWeight;
    let index = 0;
    for (; index < weights.length; index++) {
      pick -= weights[index];
      if (pick <= 0) break;
    }
    outcome = { type: "single", index: Math.min(index, FOODS.length - 1), group: null };
  }
  outcome.target = outcome.type === "single" ? outcome.index : pickInGroup(outcome.group, random);
  return outcome;
}

function winnersOf(outcome) {
  if (outcome.type === "single") return [outcome.index];
  return FOODS.map((food, index) => food.group === outcome.group ? index : -1).filter(index => index >= 0);
}

function normalizeBets(bets) {
  if (!Array.isArray(bets) || bets.length !== FOODS.length ||
      bets.some(value => !Number.isSafeInteger(value) || value < 0 || value % 10 !== 0)) {
    throw Object.assign(new Error("توزيع الرهانات غير صحيح"), { status: 400 });
  }
  const totalBet = bets.reduce((sum, value) => sum + value, 0);
  if (!Number.isSafeInteger(totalBet) || totalBet < 1 || totalBet > MAX_TOTAL_BET) {
    throw Object.assign(new Error("إجمالي الرهان خارج الحد المسموح"), { status: 400 });
  }
  return { bets: bets.slice(), totalBet };
}

function state(now = Date.now(), secret) {
  const round = Math.floor(now / CYCLE_MS);
  const elapsedMs = now - round * CYCLE_MS;
  const phase = elapsedMs < BET_MS ? "bet" :
    elapsedMs < BET_MS + SPIN_MS ? "spin" :
    elapsedMs < BET_MS + SPIN_MS + 3_000 ? "result" : "wait";
  const revealed = elapsedMs >= BET_MS + SPIN_MS;
  const history = [];
  for (let offset = 1; offset <= 8; offset++) {
    const previous = outcomeFor(round - offset, secret);
    history.push(previous.type === "group" ? previous.group : String(previous.index));
  }
  return {
    round, elapsedMs, phase, serverTime: now,
    outcome: revealed ? outcomeFor(round, secret) : null,
    history, betMs: BET_MS, spinMs: SPIN_MS, cycleMs: CYCLE_MS
  };
}

function play(bets, round, now = Date.now(), secret) {
  if (!Number.isSafeInteger(round) || round < 0) {
    throw Object.assign(new Error("رقم الجولة غير صحيح"), { status: 400 });
  }
  const currentRound = Math.floor(now / CYCLE_MS);
  const elapsedMs = now - currentRound * CYCLE_MS;
  if (round !== currentRound || elapsedMs < BET_MS || elapsedMs >= BET_MS + SPIN_MS) {
    throw Object.assign(new Error("انتهى وقت اعتماد الرهانات لهذه الجولة"), { status: 409 });
  }
  const normalized = normalizeBets(bets);
  const result = outcomeFor(round, secret);
  const payout = winnersOf(result).reduce((sum, index) => sum + normalized.bets[index] * FOODS[index].multiplier, 0);
  if (!Number.isSafeInteger(payout)) {
    throw Object.assign(new Error("قيمة المكسب خارج الحد المسموح"), { status: 400 });
  }
  return {
    round, requestedBets: normalized.bets, totalBet: normalized.totalBet,
    payout, net: payout - normalized.totalBet,
    outcome: { ...result, result: { ...result } }
  };
}

module.exports = {
  FOODS, BET_MS, SPIN_MS, WAIT_MS, CYCLE_MS, MAX_TOTAL_BET,
  state, play, outcomeFor, winnersOf, normalizeBets
};
