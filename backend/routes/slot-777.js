"use strict";
const express = require("express");
const mongoose = require("mongoose");
const crypto = require("crypto");
const User = require("../models/User");
const Wallet = require("../models/Wallet");
const WalletTransaction = require("../models/WalletTransaction");
const GameRound = require("../models/GameRound");
const GameState = require("../models/GameState");
const requireAuth = require("../middleware/requireAuth");
const slot777 = require("../game-engines/slot-777");

const router = express.Router();
router.use(requireAuth);
const validKey = key => /^[A-Za-z0-9_-]{16,80}$/.test(key);

async function recover(key, userId, requestHash) {
  const [round, user] = await Promise.all([
    GameRound.findOne({ idempotencyKey: key }).lean(),
    User.findById(userId).select("coins").lean()
  ]);
  if (!round || !user || String(round.userId) !== String(userId) ||
      round.gameId !== "slot-777" || round.requestHash !== requestHash) return null;
  return {
    roundId: round.roundId, coins: user.coins, bet: round.bet, payout: round.payout,
    outcome: round.outcome, freeSpin: !!round.outcome.freeSpin,
    freeSpinsRemaining: Number(round.outcome.freeSpinsRemaining) || 0, repeated: true
  };
}

router.post("/slot-777/spin", async (req, res) => {
  const bet = Number(req.body && req.body.bet);
  const key = String(req.get("idempotency-key") || "");
  const requestHash = crypto.createHash("sha256").update(JSON.stringify({
    gameId: "slot-777", userId: String(req.auth.sub), bet
  })).digest("hex");
  if (!validKey(key)) return res.status(400).json({ ok: false, message: "معرّف الجولة مطلوب" });
  if (!Number.isSafeInteger(bet) || !slot777.MULTIPLIERS.some(m => bet === slot777.BASE * m)) {
    return res.status(400).json({ ok: false, message: "قيمة الرهان غير مسموح بها" });
  }

  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const prior = await GameRound.findOne({ idempotencyKey: key }).session(session);
      if (prior) {
        if (String(prior.userId) !== req.auth.sub || prior.gameId !== "slot-777" || prior.requestHash !== requestHash) {
          throw Object.assign(new Error("معرّف الجولة مستخدم لطلب مختلف"), { status: 409 });
        }
        const current = await User.findById(req.auth.sub).session(session).select("coins");
        if (!current) throw Object.assign(new Error("الحساب غير موجود"), { status: 404 });
        result = { roundId: prior.roundId, coins: current.coins, bet: prior.bet, payout: prior.payout,
          outcome: prior.outcome, freeSpin: !!prior.outcome.freeSpin,
          freeSpinsRemaining: Number(prior.outcome.freeSpinsRemaining) || 0, repeated: true };
        return;
      }

      const user = await User.findOne({ _id: req.auth.sub, status: "active" }).session(session).select("coins");
      if (!user) throw Object.assign(new Error("الحساب غير موجود أو غير نشط"), { status: 404 });
      let state = await GameState.findOne({ userId: user._id, gameId: "slot-777" }).session(session);
      if (!state) state = new GameState({ userId: user._id, gameId: "slot-777", freeSpins: 0 });
      const freeSpin = state.freeSpins > 0;
      const actualBet = freeSpin ? 0 : bet;
      if (!freeSpin && user.coins < bet) throw Object.assign(new Error("رصيدك غير كافٍ"), { status: 409 });
      const outcome = slot777.play({ bet, freeSpin });

      if (actualBet > 0) {
        const before = user.coins;
        user.coins -= actualBet;
        await WalletTransaction.create([{
          from: user._id, to: user._id, actorUserId: user._id, targetUserId: user._id,
          beforeBalance: before, afterBalance: user.coins, amount: actualBet, type: "game_bet",
          description: "رهان سلوت 777", idempotencyKey: key + "_bet"
        }], { session });
      } else state.freeSpins--;

      if (outcome.win > 0) {
        const before = user.coins;
        user.coins += outcome.win;
        await WalletTransaction.create([{
          from: user._id, to: user._id, actorUserId: user._id, targetUserId: user._id,
          beforeBalance: before, afterBalance: user.coins, amount: outcome.win, type: "game_reward",
          description: "مكسب سلوت 777", idempotencyKey: key + "_win"
        }], { session });
      }
      state.freeSpins += outcome.freeSpins;
      state.updatedAt = new Date();
      await state.save({ session });
      await user.save({ session });
      await Wallet.updateOne({ userId: user._id }, { $set: { balance: user.coins } }, { upsert: true, session });
      const roundId = crypto.randomUUID();
      const savedOutcome = {
        grid: outcome.grid, bonus: outcome.bonus, freeSpinsAwarded: outcome.freeSpins,
        freeSpinsRemaining: state.freeSpins, hits: outcome.hits, requestedBet: bet, freeSpin
      };
      const [round] = await GameRound.create([{
        userId: user._id, gameId: "slot-777", roundId, idempotencyKey: key, requestHash,
        bet: actualBet, payout: outcome.win, status: outcome.win > 0 ? "settled" : "lost",
        outcome: savedOutcome, settledAt: new Date()
      }], { session });
      result = { roundId: round.roundId, coins: user.coins, bet: actualBet, payout: outcome.win,
        outcome: round.outcome, freeSpin, freeSpinsRemaining: state.freeSpins, repeated: false };
    });
    return res.json({ ok: true, gameId: "slot-777", ...result });
  } catch (error) {
    if (error && error.code === 11000) {
      try {
        const replay = await recover(key, req.auth.sub, requestHash);
        if (replay) return res.json({ ok: true, gameId: "slot-777", ...replay });
        return res.status(409).json({ ok: false, message: "معرّف الجولة مستخدم لطلب مختلف" });
      } catch (_) {
        return res.status(503).json({ ok: false, message: "تعذر تأكيد نتيجة الجولة؛ أعد المحاولة بنفس المعرّف" });
      }
    }
    return res.status(error.status || 500).json({
      ok: false, message: error.status ? error.message : "تعذر تنفيذ الجولة",
      ...(Number.isSafeInteger(error.currentCoins) ? { coins: error.currentCoins } : {})
    });
  } finally { await session.endSession(); }
});

module.exports = router;
