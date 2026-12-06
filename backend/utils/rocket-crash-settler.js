"use strict";

const GameRound = require("../models/GameRound");
const User = require("../models/User");
const engine = require("../game-engines/rocket-crash");

function startRocketCrashSettler(io, options = {}) {
  const intervalMs = Math.max(250, Number(options.intervalMs) || 500);
  let running = false;

  async function settleDueRounds() {
    if (running) return;
    running = true;
    try {
      const now = Date.now();
      const rounds = await GameRound.find({
        gameId: "rocket-crash",
        status: "accepted",
        "outcome.startAt": { $lte: now }
      }).sort({ createdAt: 1 }).limit(100).select("_id userId roundId bet outcome").lean();

      for (const round of rounds) {
        const startAt = Number(round.outcome && round.outcome.startAt);
        const crashAt = Number(round.outcome && round.outcome.crashAt);
        if (!Number.isFinite(startAt) || !Number.isFinite(crashAt)) continue;
        const multiplier = engine.multiplierAt(startAt, now);
        if (multiplier < crashAt) continue;

        // Atomic claim: the API state poll and this worker may race, but only one
        // process can transition an accepted round and publish its result.
        const claimed = await GameRound.updateOne(
          {
            _id: round._id,
            gameId: "rocket-crash",
            status: "accepted",
            "outcome.startAt": startAt,
            "outcome.crashAt": crashAt
          },
          {
            $set: {
              status: "lost",
              settledAt: new Date(now),
              "outcome.crashedAt": now
            }
          }
        );
        if (!claimed.modifiedCount) continue;

        const user = await User.findById(round.userId).select("coins").lean();
        const payload = {
          gameId: "rocket-crash",
          roundId: round.roundId,
          coins: user ? user.coins : null,
          bet: Number(round.bet) || 0,
          payout: 0,
          crashed: true,
          multiplier: crashAt,
          action: "crash",
          serverTime: new Date(now).toISOString()
        };
        const userRoom = io.to("user:" + String(round.userId));
        userRoom.emit("game:result", payload);
        if (user && Number.isSafeInteger(user.coins) && user.coins >= 0) {
          userRoom.emit("wallet:updated", { coins: user.coins });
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
  // Catch rounds that became due while this process was starting.
  settleDueRounds();
  return () => clearInterval(timer);
}

module.exports = { startRocketCrashSettler };
