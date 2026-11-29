"use strict";
const mongoose = require("mongoose");
const User = require("../models/User");
const Wallet = require("../models/Wallet");
const WalletTransaction = require("../models/WalletTransaction");
const GameRound = require("../models/GameRound");
const veggie = require("../game-engines/veggie");

let timer = null;
let running = false;

async function settlePending(io) {
  if (running || mongoose.connection.readyState !== 1) return;
  running = true;
  try {
    const currentRound = String(veggie.clock().round);
    const pending = await GameRound.find({
      gameId: "veggie", status: "accepted", roundId: { $lt: currentRound }
    }).sort({ roundId: 1, createdAt: 1 }).limit(100).select("_id userId roundId").lean();

    const announced = new Set();
    for (const item of pending) {
      const session = await mongoose.startSession();
      let update = null;
      try {
        await session.withTransaction(async () => {
          const round = await GameRound.findOne({
            _id: item._id, gameId: "veggie", status: "accepted"
          }).session(session);
          if (!round) return;
          const user = await User.findById(round.userId).session(session).select("coins");
          if (!user) {
            round.status = "cancelled";
            round.settledAt = new Date();
            await round.save({ session });
            return;
          }
          const outcome = veggie.outcomeFor(Number(round.roundId));
          const bets = round.outcome && Array.isArray(round.outcome.bets)
            ? round.outcome.bets : Array(8).fill(0);
          const payout = veggie.payoutFor(bets, outcome);
          if (payout > 0) {
            user.coins += payout;
            await WalletTransaction.create([{
              to: user._id, amount: payout, type: "game_reward",
              description: "مكسب وليمة الخضار",
              idempotencyKey: "veggie-win:" + round.roundId + ":" + user._id
            }], { session });
          }
          round.payout = payout;
          round.status = payout > 0 ? "settled" : "lost";
          round.outcome = { bets, result: outcome };
          round.settledAt = new Date();
          await round.save({ session });
          await user.save({ session });
          await Wallet.updateOne(
            { userId: user._id }, { $set: { balance: user.coins } },
            { upsert: true, session }
          );
          update = { userId: String(user._id), coins: user.coins, roundId: round.roundId };
        });
      } finally {
        await session.endSession();
      }
      if (update && io) {
        io.to("user:" + update.userId).emit("wallet:updated", { coins: update.coins });
        if (!announced.has(update.roundId)) {
          announced.add(update.roundId);
          const rows = await GameRound.aggregate([
            { $match: { gameId: "veggie", roundId: update.roundId } },
            { $group: { _id: null, totalBet: { $sum: "$bet" }, bets: { $push: "$outcome.bets" } } }
          ]);
          const totals = Array(8).fill(0);
          for (const arr of (rows[0] && rows[0].bets) || []) {
            if (Array.isArray(arr)) arr.forEach((v, i) => { totals[i] += Number(v) || 0; });
          }
          io.to("game:veggie").emit("veggie:round-result", {
            roundId: update.roundId, outcome: veggie.outcomeFor(Number(update.roundId)),
            totalBet: rows[0] ? rows[0].totalBet : 0, bets: totals
          });
        }
      }
    }
  } catch (error) {
    console.error("Veggie auto-settlement failed:", error && error.message ? error.message : error);
  } finally {
    running = false;
  }
}

function startVeggieSettlement(io) {
  if (timer) clearInterval(timer);
  timer = setInterval(() => settlePending(io), 2000);
  if (timer.unref) timer.unref();
  settlePending(io);
  return () => { if (timer) clearInterval(timer); timer = null; };
}
module.exports = { startVeggieSettlement, settlePending };
