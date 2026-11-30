"use strict";
const express = require("express");
const mongoose = require("mongoose");
const crypto = require("crypto");
const User = require("../models/User");
const Wallet = require("../models/Wallet");
const WalletTransaction = require("../models/WalletTransaction");
const GameRound = require("../models/GameRound");
const veggie = require("../game-engines/veggie");
const router = express.Router();
router.use(require("../middleware/requireAuth"));

async function publicRound(roundId) {
  const rows = await GameRound.aggregate([
    { $match: { gameId: "veggie", roundId: String(roundId) } },
    { $group: { _id: null, totalBet: { $sum: "$bet" }, bets: { $push: "$outcome.bets" } } }
  ]);
  const row = rows[0] || { totalBet: 0, bets: [] };
  const totals = Array(8).fill(0);
  for (const arr of row.bets) if (Array.isArray(arr)) arr.forEach((v, i) => { totals[i] += Number(v) || 0; });
  return { totalBet: row.totalBet || 0, bets: totals };
}
function broadcast(io, event, payload) {
  if (io) io.to("game:veggie").emit(event, payload);
}
router.get("/veggie/state", async (req, res) => {
  const c = veggie.clock();
  const shared = await publicRound(c.round);
  const previous = c.phase === "bet" ? await GameRound.findOne({ gameId: "veggie", roundId: String(c.round - 1) }).select("roundId").lean() : null;
  return res.json({ ok: true, gameId: "veggie", round: String(c.round), phase: c.phase,
    remaining: c.remaining, result: c.phase === "bet" ? null : veggie.outcomeFor(c.round),
    publicBets: shared.bets, totalBet: shared.totalBet });
});

router.post("/veggie/bet", async (req, res, next) => {
  const index = Number(req.body && req.body.index), amount = Number(req.body && req.body.amount);
  const key = String(req.get("idempotency-key") || "");
  try { veggie.validateBet(index, amount); } catch (e) { return res.status(e.status || 400).json({ ok:false, message:e.message }); }
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(key)) return res.status(400).json({ok:false,message:"معرّف الرهان مطلوب"});
  const c = veggie.clock();
  if (c.phase !== "bet") return res.status(409).json({ok:false,message:"انتهى وقت الرهان"});
  const userId = req.auth.sub, roundId = String(c.round), idem = "veggie:" + roundId + ":" + userId;
  const requestHash = crypto.createHash("sha256").update(JSON.stringify({userId,roundId,index,amount,key})).digest("hex");
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const priorTx = await WalletTransaction.findOne({idempotencyKey:"veggie-bet:"+key}).session(session);
      const user = await User.findOne({_id:userId,status:"active"}).session(session).select("coins");
      if (!user) throw Object.assign(new Error("الحساب غير موجود أو غير نشط"),{status:404});
      if (priorTx) {
        if (priorTx.requestHash !== requestHash) {
          throw Object.assign(new Error("مفتاح الرهان مستخدم لطلب مختلف"), {status:409});
        }
        const existing = await GameRound.findOne({userId,gameId:"veggie",roundId}).session(session);
        result = {coins:user.coins,bets:existing && existing.outcome && existing.outcome.bets || [],repeated:true};
        return;
      }
      // Re-check the authoritative round inside the transaction: every distinct
      // click is a new debit, but no new debit is accepted after spinning starts.
      const liveClock = veggie.clock();
      if (String(liveClock.round) !== roundId || liveClock.phase !== "bet") {
        throw Object.assign(new Error("بدأ دوران الجولة؛ تم إغلاق الرهان"), {status:409,currentCoins:user.coins});
      }
      if (user.coins < amount) throw Object.assign(new Error("رصيدك غير كافٍ"),{status:409,currentCoins:user.coins});
      let round = await GameRound.findOne({userId,gameId:"veggie",roundId}).session(session);
      if (round && round.status !== "accepted") throw Object.assign(new Error("الجولة مغلقة"),{status:409});
      if (!round) {
        round = new GameRound({userId,gameId:"veggie",roundId,idempotencyKey:idem,requestHash,bet:0,payout:0,status:"accepted",outcome:{bets:[0,0,0,0,0,0,0,0]}});
      }
      user.coins -= amount;
      const bets = (round.outcome.bets || [0,0,0,0,0,0,0,0]).slice();
      bets[index] += amount; round.bet += amount; round.outcome = {bets};
      await WalletTransaction.create([{from:user._id,amount,type:"game_bet",description:"رهان وليمة الخضار",idempotencyKey:"veggie-bet:"+key,requestHash}],{session});
      await user.save({session}); await round.save({session});
      await Wallet.updateOne({userId:user._id},{$set:{balance:user.coins}},{upsert:true,session});
      result = {coins:user.coins,bets,repeated:false};
    });
    const shared = await publicRound(roundId);
    broadcast(req.app.get("io"), "veggie:bet-update", { roundId, bets: shared.bets, totalBet: shared.totalBet });
    return res.json({ok:true,gameId:"veggie",roundId, ...result, publicBets: shared.bets, totalBet: shared.totalBet});
  } catch (e) {
    if (e && e.code === 11000) return res.status(409).json({ok:false,message:"تم تسجيل الرهان بالفعل"});
    return res.status(e.status || 500).json({ok:false,message:e.status?e.message:"تعذر تسجيل الرهان",...(Number.isSafeInteger(e.currentCoins)?{coins:e.currentCoins}:{})});
  } finally { await session.endSession(); }
});

router.post("/veggie/settle", async (req, res) => {
  const roundId = String(req.body && req.body.roundId || "");
  if (!/^\d{1,16}$/.test(roundId)) return res.status(400).json({ok:false,message:"رقم الجولة غير صحيح"});
  if (veggie.clock().round <= Number(roundId))
    return res.status(409).json({ok:false,message:"لم تنتهِ الجولة بعد"});
  const userId = req.auth.sub, idem = "veggie:" + roundId + ":" + userId;
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const round = await GameRound.findOne({userId,gameId:"veggie",roundId}).session(session);
      const user = await User.findOne({_id:userId,status:"active"}).session(session).select("coins");
      if (!user) throw Object.assign(new Error("الحساب غير موجود"),{status:404});
      if (!round) { result = {coins:user.coins,bet:0,payout:0,outcome:null,repeated:true}; return; }
      if (round.status === "settled" || round.status === "lost") {
        result = {coins:user.coins,bet:round.bet,payout:round.payout,outcome:round.outcome.result,repeated:true}; return;
      }
      const outcome = veggie.outcomeFor(Number(roundId));
      const bets = round.outcome.bets || [0,0,0,0,0,0,0,0];
      const payout = veggie.payoutFor(bets,outcome);
      if (payout > 0) {
        user.coins += payout;
        await WalletTransaction.create([{to:user._id,amount:payout,type:"game_reward",description:"مكسب وليمة الخضار",idempotencyKey:"veggie-win:"+roundId+":"+userId}],{session});
      }
      round.payout = payout; round.status = payout > 0 ? "settled" : "lost";
      round.outcome = {bets,result:outcome}; round.settledAt = new Date();
      await round.save({session}); await user.save({session});
      await Wallet.updateOne({userId:user._id},{$set:{balance:user.coins}},{upsert:true,session});
      result = {coins:user.coins,bet:round.bet,payout,outcome,repeated:false};
    });
    if (!result.repeated) {
      const shared = await publicRound(roundId);
      broadcast(req.app.get("io"), "veggie:round-result", { roundId, outcome: result.outcome, totalBet: shared.totalBet, bets: shared.bets });
    }
    return res.json({ok:true,gameId:"veggie",roundId,...result});
  } catch(e) { return res.status(e.status || 500).json({ok:false,message:e.status?e.message:"تعذر تسوية الجولة"}); }
  finally { await session.endSession(); }
});
module.exports = router;
