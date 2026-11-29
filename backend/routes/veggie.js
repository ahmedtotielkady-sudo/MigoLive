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
router.use(require("../../middleware/requireAuth"));

router.get("/veggie/state", (req, res) => {
  const c = veggie.clock();
  return res.json({ ok: true, gameId: "veggie", round: String(c.round), phase: c.phase,
    remaining: c.remaining, result: c.phase === "bet" ? null : veggie.outcomeFor(c.round) });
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
        const existing = await GameRound.findOne({userId,gameId:"veggie",roundId}).session(session);
        result = {coins:user.coins,bets:existing && existing.outcome && existing.outcome.bets || [],repeated:true};
        return;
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
    return res.json({ok:true,gameId:"veggie",roundId, ...result});
  } catch (e) {
    if (e && e.code === 11000) return res.status(409).json({ok:false,message:"تم تسجيل الرهان بالفعل"});
    return res.status(e.status || 500).json({ok:false,message:e.status?e.message:"تعذر تسجيل الرهان",...(Number.isSafeInteger(e.currentCoins)?{coins:e.currentCoins}:{})});
  } finally { await session.endSession(); }
});

router.post("/veggie/settle", async (req, res) => {
  const roundId = String(req.body && req.body.roundId || "");
  if (!/^\d{1,16}$/.test(roundId)) return res.status(400).json({ok:false,message:"رقم الجولة غير صحيح"});
  if (veggie.clock().round <= Number(roundId) || veggie.clock().phase === "bet")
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
    return res.json({ok:true,gameId:"veggie",roundId,...result});
  } catch(e) { return res.status(e.status || 500).json({ok:false,message:e.status?e.message:"تعذر تسوية الجولة"}); }
  finally { await session.endSession(); }
});
module.exports = router;
