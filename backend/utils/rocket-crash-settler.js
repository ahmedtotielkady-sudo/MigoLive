"use strict";

const crypto = require("node:crypto");
const GameRound = require("../models/GameRound");
const RocketCrashRound = require("../models/RocketCrashRound");
const User = require("../models/User");
const engine = require("../game-engines/rocket-crash");

function startRocketCrashSettler(io, options = {}) {
  const intervalMs = Math.max(250, Number(options.intervalMs) || 500);
  let running = false;

  async function ensureRound(now) {
    let round = await RocketCrashRound.findById("global");
    if (!round) {
      try {
        round = await RocketCrashRound.create({
          _id: "global", roundId: crypto.randomUUID(),
          startAt: now + engine.START_DELAY_MS,
          crashAt: engine.generateCrashPoint(), status: "waiting"
        });
      } catch (error) {
        if (error.code !== 11000) throw error;
        round = await RocketCrashRound.findById("global");
      }
    } else if (round.status === "crashed" && now - Number(round.crashedAt || 0) >= 2600) {
      round.roundId = crypto.randomUUID();
      round.startAt = now + engine.START_DELAY_MS;
      round.crashAt = engine.generateCrashPoint();
      round.status = "waiting";
      round.crashedAt = null;
      await round.save();
    }
    return round;
  }

  async function settleDueRounds() {
    if (running) return;
    running = true;
    try {
      const now = Date.now();
      let globalRound = await ensureRound(now);
      if (globalRound.status === "waiting" && now >= Number(globalRound.startAt)) {
        globalRound.status = "flying";
        await globalRound.save();
      }
      if (globalRound.status === "flying") {
        const multiplier = engine.multiplierAt(globalRound.startAt, now);
        if (multiplier >= Number(globalRound.crashAt)) {
          const claimed = await RocketCrashRound.updateOne(
            { _id: "global", roundId: globalRound.roundId, status: "flying" },
            { $set: { status: "crashed", crashedAt: now } }
          );
          if (claimed.modifiedCount) {
            const pending = await GameRound.find({
              gameId: "rocket-crash", roundId: globalRound.roundId, status: "accepted"
            }).select("_id userId roundId bet").lean();
            await GameRound.updateMany(
              { gameId: "rocket-crash", roundId: globalRound.roundId, status: "accepted" },
              { $set: { status: "lost", settledAt: new Date(now), "outcome.crashedAt": now } }
            );
            for (const round of pending) {
              const user = await User.findById(round.userId).select("coins").lean();
              const userRoom = io.to("user:" + String(round.userId));
              userRoom.emit("game:result", {
                gameId: "rocket-crash", roundId: round.roundId,
                coins: user ? user.coins : null, bet: Number(round.bet) || 0,
                payout: 0, crashed: true, multiplier: Number(globalRound.crashAt),
                action: "crash", serverTime: new Date(now).toISOString()
              });
              if (user && Number.isSafeInteger(user.coins) && user.coins >= 0) {
                userRoom.emit("wallet:updated", { coins: user.coins });
              }
            }
            io.emit("rocket-crash:round", {
              gameId: "rocket-crash", roundId: globalRound.roundId,
              crashed: true, multiplier: Number(globalRound.crashAt),
              serverTime: new Date(now).toISOString()
            });
          }
        }
      }
    } catch (error) {
      console.error("Rocket Crash background settlement failed:", error.message);
    } finally {
      running = false;
    }
  }

  const timer = setInterval(settleDueRounds, intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  settleDueRounds();
  return () => clearInterval(timer);
}

module.exports = { startRocketCrashSettler };
