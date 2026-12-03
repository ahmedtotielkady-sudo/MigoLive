const express = require("express");
const mongoose = require("mongoose");
const crypto = require("crypto");
const User = require("../models/User");
const Wallet = require("../models/Wallet");
const WalletTransaction = require("../models/WalletTransaction");
const GameRound = require("../models/GameRound");
const requireAuth = require("../middleware/requireAuth");

const router = express.Router();
router.use(requireAuth);

async function recoverDuplicateRound(key, userId, gameId, requestHash) {
  const [prior, user] = await Promise.all([
    GameRound.findOne({ idempotencyKey: key }).lean(),
    User.findById(userId).select("coins username displayName").lean()
  ]);
  if (!prior || !user || String(prior.userId) !== String(userId) ||
      prior.gameId !== gameId || !prior.requestHash || prior.requestHash !== requestHash) return null;
  return {
    roundId: prior.roundId, coins: user.coins, bet: prior.bet,
    payout: prior.payout, outcome: prior.outcome,
    freeSpin: !!(prior.outcome && prior.outcome.freeSpin),
    freeSpinsRemaining: Number(prior.outcome && prior.outcome.freeSpinsRemaining) || 0, repeated: true
  };
}


const wheelAnimals = require("../game-engines/wheel-animals");

router.post("/wheel-animals/spin", async (req, res) => {
  const bets = req.body && req.body.bets;
  const key = String(req.get("idempotency-key") || "");
  const requestHash = crypto.createHash("sha256").update(JSON.stringify({ gameId: "wheel-animals", userId: String(req.auth.sub), bets })).digest("hex");
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(key)) {
    return res.status(400).json({ ok: false, message: "معرّف الجولة مطلوب" });
  }
  let game;
  try { game = wheelAnimals.play(bets); }
  catch (error) { return res.status(error.status || 400).json({ ok: false, message: error.message }); }

  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const prior = await GameRound.findOne({ idempotencyKey: key }).session(session);
      if (prior) {
        const sameBets = JSON.stringify(prior.outcome && prior.outcome.requestedBets) === JSON.stringify(bets);
        if (String(prior.userId) !== req.auth.sub || prior.gameId !== "wheel-animals" || !sameBets) {
          throw Object.assign(new Error("معرّف الجولة مستخدم لطلب مختلف"), { status: 409 });
        }
        const current = await User.findById(req.auth.sub).session(session).select("coins username displayName");
        if (!current) throw Object.assign(new Error("الحساب غير موجود"), { status: 404 });
        result = { roundId: prior.roundId, coins: current.coins, bet: prior.bet,
          payout: prior.payout, outcome: prior.outcome, repeated: true };
        return;
      }

      const user = await User.findOne({ _id: req.auth.sub, status: "active" })
        .session(session).select("coins username displayName");
      if (!user) throw Object.assign(new Error("الحساب غير موجود أو غير نشط"), { status: 404 });
      if (user.coins < game.totalBet) throw Object.assign(new Error("رصيدك غير كافٍ"), { status: 409, currentCoins: user.coins });

      const balanceBeforeBet = user.coins;
      user.coins -= game.totalBet;
      await WalletTransaction.create([{
        from: user._id, to: user._id, actorUserId: user._id, targetUserId: user._id, actorName: user.displayName || user.username || "", targetName: user.displayName || user.username || "", beforeBalance: balanceBeforeBet, afterBalance: user.coins, amount: game.totalBet, type: "game_bet",
        description: "رهان عجلة الحيوانات", idempotencyKey: key + "_bet"
      }], { session });
      if (game.payout > 0) {
        const balanceBeforeReward = user.coins;
        user.coins += game.payout;
        await WalletTransaction.create([{
          from: user._id, to: user._id, actorUserId: user._id, targetUserId: user._id, actorName: user.displayName || user.username || "", targetName: user.displayName || user.username || "", beforeBalance: balanceBeforeReward, afterBalance: user.coins, amount: game.payout, type: "game_reward",
          description: "مكسب عجلة الحيوانات", idempotencyKey: key + "_win"
        }], { session });
      }
      await user.save({ session });
      await Wallet.updateOne({ userId: user._id }, { $set: { balance: user.coins } }, { upsert: true, session });

      const roundId = crypto.randomUUID();
      const outcome = { ...game, requestedBets: bets };
      const [round] = await GameRound.create([{
        userId: user._id, gameId: "wheel-animals", roundId, idempotencyKey: key, requestHash,
        bet: game.totalBet, payout: game.payout,
        status: game.payout > 0 ? "settled" : "lost", outcome, settledAt: new Date()
      }], { session });
      result = { roundId: round.roundId, coins: user.coins, bet: game.totalBet,
        payout: game.payout, outcome, repeated: false };
    });
    return res.json({ ok: true, gameId: "wheel-animals", ...result });
  } catch (error) {
    if (error && error.code === 11000) {
      try {
        const replay = await recoverDuplicateRound(key, req.auth.sub, "wheel-animals", requestHash);
        if (replay) return res.json({ ok: true, gameId: "wheel-animals", ...replay });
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


const fruitLuck = require("../game-engines/fruit-luck");

router.post("/fruit-luck/spin", async (req, res) => {
  const bets = req.body && req.body.bets;
  const key = String(req.get("idempotency-key") || "");
  const requestHash = crypto.createHash("sha256").update(JSON.stringify({ gameId: "fruit-luck", userId: String(req.auth.sub), bets })).digest("hex");
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(key)) {
    return res.status(400).json({ ok: false, message: "معرّف الجولة مطلوب" });
  }
  let game;
  try { game = fruitLuck.play(bets); }
  catch (error) { return res.status(error.status || 400).json({ ok: false, message: error.message }); }

  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const prior = await GameRound.findOne({ idempotencyKey: key }).session(session);
      if (prior) {
        const sameBets = JSON.stringify(prior.outcome && prior.outcome.requestedBets) === JSON.stringify(game.requestedBets);
        if (String(prior.userId) !== req.auth.sub || prior.gameId !== "fruit-luck" || !sameBets) {
          throw Object.assign(new Error("معرّف الجولة مستخدم لطلب مختلف"), { status: 409 });
        }
        const current = await User.findById(req.auth.sub).session(session).select("coins username displayName");
        if (!current) throw Object.assign(new Error("الحساب غير موجود"), { status: 404 });
        result = { roundId: prior.roundId, coins: current.coins, bet: prior.bet,
          payout: prior.payout, outcome: prior.outcome, repeated: true };
        return;
      }

      const user = await User.findOne({ _id: req.auth.sub, status: "active" }).session(session).select("coins username displayName");
      if (!user) throw Object.assign(new Error("الحساب غير موجود أو غير نشط"), { status: 404 });
      if (user.coins < game.totalBet) throw Object.assign(new Error("رصيدك غير كافٍ"), { status: 409 });

      const balanceBeforeBet = user.coins;
      user.coins -= game.totalBet;
      await WalletTransaction.create([{
        from: user._id, to: user._id, actorUserId: user._id, targetUserId: user._id, actorName: user.displayName || user.username || "", targetName: user.displayName || user.username || "", beforeBalance: balanceBeforeBet, afterBalance: user.coins, amount: game.totalBet, type: "game_bet",
        description: "رهان وليمة الحظ", idempotencyKey: key + "_bet"
      }], { session });
      if (game.payout > 0) {
        const balanceBeforeReward = user.coins;
        user.coins += game.payout;
        await WalletTransaction.create([{
          from: user._id, to: user._id, actorUserId: user._id, targetUserId: user._id, actorName: user.displayName || user.username || "", targetName: user.displayName || user.username || "", beforeBalance: balanceBeforeReward, afterBalance: user.coins, amount: game.payout, type: "game_reward",
          description: "مكسب وليمة الحظ", idempotencyKey: key + "_win"
        }], { session });
      }
      await user.save({ session });
      await Wallet.updateOne({ userId: user._id }, { $set: { balance: user.coins } }, { upsert: true, session });

      const roundId = crypto.randomUUID();
      const outcome = { ...game };
      const [round] = await GameRound.create([{
        userId: user._id, gameId: "fruit-luck", roundId, idempotencyKey: key, requestHash,
        bet: game.totalBet, payout: game.payout,
        status: game.payout > 0 ? "settled" : "lost", outcome, settledAt: new Date()
      }], { session });
      result = { roundId: round.roundId, coins: user.coins, bet: game.totalBet,
        payout: game.payout, outcome, repeated: false };
    });
    return res.json({ ok: true, gameId: "fruit-luck", ...result });
  } catch (error) {
    if (error && error.code === 11000) {
      try {
        const replay = await recoverDuplicateRound(key, req.auth.sub, "fruit-luck", requestHash);
        if (replay) return res.json({ ok: true, gameId: "fruit-luck", ...replay });
        return res.status(409).json({ ok: false, message: "معرّف الجولة مستخدم لطلب مختلف" });
      } catch (_) {
        return res.status(503).json({ ok: false, message: "تعذر تأكيد نتيجة الجولة؛ أعد المحاولة بنفس المعرّف" });
      }
    }
    return res.status(error.status || 500).json({
      ok: false, message: error.status ? error.message : "تعذر تنفيذ الجولة"
    });
  } finally { await session.endSession(); }
});



const bigWarrior = require("../game-engines/big-warrior");

router.post("/big-warrior/fight", async (req, res) => {
  const bet = Number(req.body && req.body.bet);
  const pick = String(req.body && req.body.pick || "");
  const key = String(req.get("idempotency-key") || "");
  const requestHash = crypto.createHash("sha256").update(JSON.stringify({ gameId: "big-warrior", userId: String(req.auth.sub), bet, pick })).digest("hex");
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(key)) {
    return res.status(400).json({ ok: false, message: "معرّف الجولة مطلوب" });
  }
  try { bigWarrior.validate(bet, pick); }
  catch (error) { return res.status(error.status || 400).json({ ok: false, message: error.message }); }

  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const prior = await GameRound.findOne({ idempotencyKey: key }).session(session);
      if (prior) {
        if (String(prior.userId) !== req.auth.sub || prior.gameId !== "big-warrior" ||
            Number(prior.outcome && prior.outcome.requestedBet) !== bet ||
            String(prior.outcome && prior.outcome.pick) !== pick) {
          throw Object.assign(new Error("معرّف الجولة مستخدم لطلب مختلف"), { status: 409 });
        }
        const current = await User.findById(req.auth.sub).session(session).select("coins username displayName");
        if (!current) throw Object.assign(new Error("الحساب غير موجود"), { status: 404 });
        result = { roundId: prior.roundId, coins: current.coins, bet: prior.bet,
          payout: prior.payout, outcome: prior.outcome, repeated: true };
        return;
      }
      const user = await User.findOne({ _id: req.auth.sub, status: "active" })
        .session(session).select("coins username displayName");
      if (!user) throw Object.assign(new Error("الحساب غير موجود أو غير نشط"), { status: 404 });
      if (user.coins < bet) throw Object.assign(new Error("رصيدك غير كافٍ"), { status: 409 });

      const outcome = bigWarrior.play({ bet, pick });
      const balanceBeforeBet = user.coins;
      user.coins -= bet;
      await WalletTransaction.create([{
        from: user._id, to: user._id, actorUserId: user._id, targetUserId: user._id, actorName: user.displayName || user.username || "", targetName: user.displayName || user.username || "", beforeBalance: balanceBeforeBet, afterBalance: user.coins, amount: bet, type: "game_bet",
        description: "رهان المحارب الكبير", idempotencyKey: key + "_bet"
      }], { session });
      if (outcome.payout > 0) {
        const balanceBeforeReward = user.coins;
        user.coins += outcome.payout;
        await WalletTransaction.create([{
          from: user._id, to: user._id, actorUserId: user._id, targetUserId: user._id, actorName: user.displayName || user.username || "", targetName: user.displayName || user.username || "", beforeBalance: balanceBeforeReward, afterBalance: user.coins, amount: outcome.payout, type: "game_reward",
          description: "مكسب المحارب الكبير", idempotencyKey: key + "_win"
        }], { session });
      }
      await user.save({ session });
      await Wallet.updateOne({ userId: user._id }, { $set: { balance: user.coins } }, { upsert: true, session });
      const roundId = crypto.randomUUID();
      const [round] = await GameRound.create([{
        userId: user._id, gameId: "big-warrior", roundId, idempotencyKey: key, requestHash,
        bet, payout: outcome.payout,
        status: outcome.payout > 0 ? "settled" : "lost",
        outcome, settledAt: new Date()
      }], { session });
      result = { roundId: round.roundId, coins: user.coins, bet, payout: outcome.payout,
        outcome: round.outcome, repeated: false };
    });
    return res.json({ ok: true, gameId: "big-warrior", ...result });
  } catch (error) {
    if (error && error.code === 11000) {
      try {
        const replay = await recoverDuplicateRound(key, req.auth.sub, "big-warrior", requestHash);
        if (replay) return res.json({ ok: true, gameId: "big-warrior", ...replay });
        return res.status(409).json({ ok: false, message: "معرّف الجولة مستخدم لطلب مختلف" });
      } catch (_) {
        return res.status(503).json({ ok: false, message: "تعذر تأكيد نتيجة الجولة؛ أعد المحاولة بنفس المعرّف" });
      }
    }
    return res.status(error.status || 500).json({
      ok: false, message: error.status ? error.message : "تعذر تنفيذ الجولة"
    });
  } finally { await session.endSession(); }
});

const pizzaGame = require("../game-engines/pizza");

router.get("/pizza/state", async (req, res) => {
  const session = await mongoose.startSession();
  try {
    let snapshot;
    await session.withTransaction(async () => {
      const user = await User.findOne({ _id: req.auth.sub, status: "active" }).session(session).select("coins username displayName");
      if (!user) throw Object.assign(new Error("الحساب غير موجود أو غير نشط"), { status: 404 });
      // If the app was closed mid-round, return any un-settled wager after two minutes.
      const staleBefore = new Date(Date.now() - 120000);
      const stale = (await WalletTransaction.find({
        from: user._id, type: "game_bet",
        description: { $regex: pizzaWagerPattern(0) },
        createdAt: { $lt: staleBefore }
      }).session(session)).filter(w => w.description.startsWith("رهان وليمة الخضار | الجولة:"));
      const refund = stale.reduce((sum, wager) => sum + wager.amount, 0);
      if (refund > 0) {
        user.coins += refund;
        await user.save({ session });
        await Wallet.updateOne({ userId: user._id }, { $set: { balance: user.coins } }, { upsert: true, session });
        await WalletTransaction.updateMany(
          { _id: { $in: stale.map(w => w._id) } },
          { $set: { description: "استرجاع تلقائي لرهانات وليمة الخضار" } },
          { session }
        );
        const recoveryKey = "pizza_stale_refund_" + String(stale[0]._id);
        await WalletTransaction.create([{
          from: user._id, to: user._id, actorUserId: user._id, targetUserId: user._id, actorName: user.displayName || user.username || "", targetName: user.displayName || user.username || "", beforeBalance: user.coins - refund, afterBalance: user.coins, amount: refund, type: "game_reward",
          description: "استرجاع تلقائي لرهانات وليمة الخضار",
          idempotencyKey: recoveryKey,
          requestHash: crypto.createHash("sha256").update(recoveryKey).digest("hex")
        }], { session });
      }
      snapshot = { coins: user.coins };
    });
    return res.json({ ok: true, gameId: "pizza", coins: snapshot.coins, serverTime: Date.now() });
  } catch (error) {
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر قراءة رصيد اللعبة" });
  } finally { await session.endSession(); }
});

function pizzaWagerDescription(roundNumber, index) {
  return "رهان وليمة الخضار | الجولة:" + roundNumber + " | الطعام:" + index;
}
function pizzaWagerPattern(roundNumber) {
  return new RegExp("^رهان وليمة الخضار");
}

router.post("/pizza/bet", async (req, res) => {
  const amount = Number(req.body && req.body.amount);
  const index = Number(req.body && req.body.index);
  const roundNumber = Number(req.body && req.body.round);
  const key = String(req.get("idempotency-key") || "");
  const description = pizzaWagerDescription(roundNumber, index);
  const requestHash = crypto.createHash("sha256").update(JSON.stringify({
    gameId: "pizza", userId: String(req.auth.sub), round: roundNumber, index, amount
  })).digest("hex");
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(key)) return res.status(400).json({ ok: false, message: "معرّف الرهان مطلوب" });
  if (!Number.isSafeInteger(roundNumber) || !Number.isInteger(index) || index < 0 || index > 7 ||
      !Number.isSafeInteger(amount) || amount < 10 || amount > 5000000 || amount % 10 !== 0) {
    return res.status(400).json({ ok: false, message: "بيانات الرهان غير صحيحة" });
  }
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const prior = await WalletTransaction.findOne({ idempotencyKey: key }).session(session);
      if (prior) {
        if (String(prior.from) !== req.auth.sub || prior.type !== "game_bet" ||
            prior.amount !== amount || prior.description !== description ||
            prior.requestHash !== requestHash) {
          throw Object.assign(new Error("معرّف الرهان مستخدم لطلب مختلف"), { status: 409 });
        }
        const current = await User.findById(req.auth.sub).session(session).select("coins username displayName");
        if (!current) throw Object.assign(new Error("الحساب غير موجود"), { status: 404 });
        result = { roundId: String(roundNumber), index, bet: amount, coins: current.coins, repeated: true };
        return;
      }
      const serverRound = Math.floor(Date.now() / 29000);
      if (roundNumber !== serverRound) throw Object.assign(new Error("انتهى وقت الرهان؛ انتظر الجولة القادمة"), { status: 409 });
      const user = await User.findOne({ _id: req.auth.sub, status: "active" }).session(session).select("coins username displayName");
      if (!user) throw Object.assign(new Error("الحساب غير موجود أو غير نشط"), { status: 404 });
      if (user.coins < amount) throw Object.assign(new Error("رصيدك غير كافٍ"), { status: 409, currentCoins: user.coins });
      const balanceBeforeBet = user.coins;
      user.coins -= amount;
      await user.save({ session });
      await Wallet.updateOne({ userId: user._id }, { $set: { balance: user.coins } }, { upsert: true, session });
      await WalletTransaction.create([{
        from: user._id, to: user._id, actorUserId: user._id, targetUserId: user._id, actorName: user.displayName || user.username || "", targetName: user.displayName || user.username || "", beforeBalance: balanceBeforeBet, afterBalance: user.coins, amount, type: "game_bet", description,
        idempotencyKey: key, requestHash
      }], { session });
      result = { roundId: String(roundNumber), index, bet: amount, coins: user.coins, repeated: false };
    });
    return res.json({ ok: true, gameId: "pizza", ...result });
  } catch (error) {
    if (error && error.code === 11000) {
      const [prior, user] = await Promise.all([
        WalletTransaction.findOne({ idempotencyKey: key }).lean(),
        User.findById(req.auth.sub).select("coins username displayName").lean()
      ]);
      if (prior && user && String(prior.from) === req.auth.sub && prior.type === "game_bet" &&
          prior.amount === amount && prior.description === description && prior.requestHash === requestHash) {
        return res.json({ ok: true, gameId: "pizza", roundId: String(roundNumber), index, bet: amount, coins: user.coins, repeated: true });
      }
      return res.status(409).json({ ok: false, message: "معرّف الرهان مستخدم لطلب مختلف" });
    }
    return res.status(error.status || 500).json({
      ok: false, message: error.status ? error.message : "تعذر خصم الرهان من محفظتك",
      ...(Number.isSafeInteger(error.currentCoins) ? { coins: error.currentCoins } : {})
    });
  } finally { await session.endSession(); }
});

router.post("/pizza/refund", async (req, res) => {
  const roundNumber = Number(req.body && req.body.round);
  const key = String(req.get("idempotency-key") || "");
  const requestHash = crypto.createHash("sha256").update(JSON.stringify({
    gameId: "pizza", action: "refund", userId: String(req.auth.sub), round: roundNumber
  })).digest("hex");
  if (!Number.isSafeInteger(roundNumber) || !/^[A-Za-z0-9_-]{16,80}$/.test(key)) {
    return res.status(400).json({ ok: false, message: "بيانات استرجاع الرهان غير صحيحة" });
  }
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const prior = await WalletTransaction.findOne({ idempotencyKey: key }).session(session);
      const user = await User.findOne({ _id: req.auth.sub, status: "active" }).session(session).select("coins username displayName");
      if (!user) throw Object.assign(new Error("الحساب غير موجود أو غير نشط"), { status: 404 });
      if (prior) {
        if (String(prior.to) !== req.auth.sub || prior.type !== "game_reward" || prior.requestHash !== requestHash) {
          throw Object.assign(new Error("معرّف الاسترجاع مستخدم لعملية مختلفة"), { status: 409 });
        }
        result = { roundId: String(roundNumber), refunded: prior.amount, coins: user.coins, repeated: true };
        return;
      }
      const wagers = (await WalletTransaction.find({
        from: user._id, type: "game_bet", description: { $regex: pizzaWagerPattern(roundNumber) }
      }).session(session)).filter(w => w.description.startsWith("رهان وليمة الخضار | الجولة:" + roundNumber + " | الطعام:"));
      const refunded = wagers.reduce((sum, wager) => sum + wager.amount, 0);
      if (refunded > 0) {
        user.coins += refunded;
        await user.save({ session });
        await Wallet.updateOne({ userId: user._id }, { $set: { balance: user.coins } }, { upsert: true, session });
        await WalletTransaction.updateMany(
          { _id: { $in: wagers.map(w => w._id) } },
          { $set: { description: "استرجاع رهانات وليمة الخضار | الجولة:" + roundNumber } },
          { session }
        );
        await WalletTransaction.create([{
          from: user._id, to: user._id, actorUserId: user._id, targetUserId: user._id, actorName: user.displayName || user.username || "", targetName: user.displayName || user.username || "", beforeBalance: user.coins - refunded, afterBalance: user.coins, amount: refunded, type: "game_reward",
          description: "استرجاع رهانات وليمة الخضار",
          idempotencyKey: key, requestHash
        }], { session });
      } else {
        // Persist a zero-value recovery marker is not allowed by the ledger schema.
        result = { roundId: String(roundNumber), refunded: 0, coins: user.coins, repeated: false };
        return;
      }
      result = { roundId: String(roundNumber), refunded, coins: user.coins, repeated: false };
    });
    return res.json({ ok: true, gameId: "pizza", ...result });
  } catch (error) {
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر استرجاع الرهان" });
  } finally { await session.endSession(); }
});

router.post("/pizza/spin", async (req, res) => {
  const requestedBets = req.body && req.body.bets;
  const roundNumber = Number(req.body && req.body.round);
  const key = String(req.get("idempotency-key") || "");
  const requestHash = crypto.createHash("sha256").update(JSON.stringify({
    gameId: "pizza", userId: String(req.auth.sub), round: roundNumber, bets: requestedBets
  })).digest("hex");
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(key)) return res.status(400).json({ ok: false, message: "معرّف الجولة مطلوب" });
  if (!Number.isSafeInteger(roundNumber)) return res.status(400).json({ ok: false, message: "رقم الجولة غير صحيح" });
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const prior = await GameRound.findOne({ idempotencyKey: key }).session(session);
      if (prior) {
        const same = String(prior.userId) === req.auth.sub && prior.gameId === "pizza" && prior.requestHash === requestHash;
        if (!same) throw Object.assign(new Error("معرّف الجولة مستخدم لطلب مختلف"), { status: 409 });
        const current = await User.findById(req.auth.sub).session(session).select("coins username displayName");
        if (!current) throw Object.assign(new Error("الحساب غير موجود"), { status: 404 });
        result = { roundId: prior.roundId, coins: current.coins, bet: prior.bet,
          payout: prior.payout, outcome: prior.outcome, repeated: true };
        return;
      }
      const serverRound = Math.floor(Date.now() / 29000);
      if (roundNumber > serverRound || roundNumber < serverRound - 2) {
        throw Object.assign(new Error("انتهت صلاحية الجولة؛ سيتم استرجاع الرهان"), { status: 409 });
      }
      const user = await User.findOne({ _id: req.auth.sub, status: "active" }).session(session).select("coins username displayName");
      if (!user) throw Object.assign(new Error("الحساب غير موجود أو غير نشط"), { status: 404 });
      const wagers = (await WalletTransaction.find({
        from: user._id, type: "game_bet", description: { $regex: pizzaWagerPattern(roundNumber) }
      }).session(session)).filter(w => w.description.startsWith("رهان وليمة الخضار | الجولة:" + roundNumber + " | الطعام:"));
      const actualBets = [0,0,0,0,0,0,0,0];
      wagers.forEach(wager => {
        const match = wager.description.match(/الطعام:(\d+)$/);
        if (match) actualBets[Number(match[1])] += wager.amount;
      });
      if (!Array.isArray(requestedBets) || JSON.stringify(requestedBets) !== JSON.stringify(actualBets)) {
        throw Object.assign(new Error("رهانات اللعبة لا تطابق الخصم المسجل في المحفظة"), { status: 409, currentCoins: user.coins });
      }
      let game;
      try { game = pizzaGame.play(actualBets); }
      catch (error) { throw error; }
      if (game.payout > 0) {
        const balanceBeforeReward = user.coins;
        user.coins += game.payout;
        await WalletTransaction.create([{
          from: user._id, to: user._id, actorUserId: user._id, targetUserId: user._id, actorName: user.displayName || user.username || "", targetName: user.displayName || user.username || "", beforeBalance: balanceBeforeReward, afterBalance: user.coins, amount: game.payout, type: "game_reward",
          description: "مكسب لعبة وليمة الخضار", idempotencyKey: key + "_win"
        }], { session });
      }
      await user.save({ session });
      await Wallet.updateOne({ userId: user._id }, { $set: { balance: user.coins } }, { upsert: true, session });
      if (wagers.length) {
        await WalletTransaction.updateMany(
          { _id: { $in: wagers.map(w => w._id) } },
          { $set: { description: "رهانات وليمة الخضار | الجولة:" + roundNumber + " | تمت التسوية" } },
          { session }
        );
      }
      const roundId = crypto.randomUUID();
      const outcome = { ...game, requestedBets: actualBets };
      const [saved] = await GameRound.create([{
        userId: user._id, gameId: "pizza", roundId, idempotencyKey: key, requestHash,
        bet: game.totalBet, payout: game.payout,
        status: game.payout > 0 ? "settled" : "lost", outcome, settledAt: new Date()
      }], { session });
      result = { roundId: saved.roundId, coins: user.coins, bet: game.totalBet,
        payout: game.payout, outcome: saved.outcome, repeated: false };
    });
    return res.json({ ok: true, gameId: "pizza", ...result });
  } catch (error) {
    if (error && error.code === 11000) {
      try {
        const replay = await recoverDuplicateRound(key, req.auth.sub, "pizza", requestHash);
        if (replay) return res.json({ ok: true, gameId: "pizza", ...replay });
        return res.status(409).json({ ok: false, message: "معرّف الجولة مستخدم لطلب مختلف" });
      } catch (_) {
        return res.status(503).json({ ok: false, message: "تعذر تأكيد نتيجة الجولة؛ أعد المحاولة بنفس المعرّف" });
      }
    }
    return res.status(error.status || 500).json({
      ok: false, message: error.status ? error.message : "تعذر تنفيذ جولة وليمة الخضار",
      ...(Number.isSafeInteger(error.currentCoins) ? { coins: error.currentCoins } : {})
    });
  } finally { await session.endSession(); }
});
module.exports = router;
