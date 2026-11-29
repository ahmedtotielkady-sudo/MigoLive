"use strict";
const express=require("express");
const crypto=require("crypto");
const mongoose=require("mongoose");
const User=require("../models/User");
const Wallet=require("../models/Wallet");
const WalletTransaction=require("../models/WalletTransaction");
const GameRound=require("../models/GameRound");
const engine=require("../game-engines/feast-of-fortune");
const router=express.Router();
router.post("/spin",async(req,res)=>{
 const bets=req.body&&req.body.bets;
 const key=String(req.get("idempotency-key")||"");
 if(!/^[A-Za-z0-9_-]{16,100}$/.test(key))return res.status(400).json({ok:false,message:"معرّف الجولة مطلوب"});
 let game;try{game=engine.play(bets)}catch(e){return res.status(e.status||400).json({ok:false,message:e.message})}
 const requestHash=crypto.createHash("sha256").update(JSON.stringify({gameId:"feast-of-fortune",userId:String(req.auth.sub),bets})).digest("hex");
 const session=await mongoose.startSession();
 try{
  let result;
  await session.withTransaction(async()=>{
   const prior=await GameRound.findOne({idempotencyKey:key}).session(session);
   if(prior){
    if(String(prior.userId)!==String(req.auth.sub)||prior.gameId!=="feast-of-fortune"||prior.requestHash!==requestHash)
     throw Object.assign(new Error("معرّف الجولة مستخدم لطلب مختلف"),{status:409});
    const user=await User.findById(req.auth.sub).session(session).select("coins");
    if(!user)throw Object.assign(new Error("الحساب غير موجود"),{status:404});
    result={roundId:prior.roundId,coins:user.coins,bet:prior.bet,payout:prior.payout,outcome:prior.outcome,repeated:true};return;
   }
   const user=await User.findOne({_id:req.auth.sub,status:"active"}).session(session).select("coins");
   if(!user)throw Object.assign(new Error("الحساب غير موجود أو غير نشط"),{status:404});
   if(user.coins<game.totalBet)throw Object.assign(new Error("رصيدك غير كافٍ"),{status:409,currentCoins:user.coins});
   user.coins-=game.totalBet;
   await WalletTransaction.create([{from:user._id,amount:game.totalBet,type:"game_bet",description:"رهان وليمة الحظ",idempotencyKey:key+"_bet"}],{session});
   if(game.payout>0){user.coins+=game.payout;await WalletTransaction.create([{to:user._id,amount:game.payout,type:"game_reward",description:"مكسب وليمة الحظ",idempotencyKey:key+"_win"}],{session})}
   await user.save({session});
   await Wallet.updateOne({userId:user._id},{$set:{balance:user.coins}},{upsert:true,session});
   const roundId=crypto.randomUUID(),outcome={...game};
   const [round]=await GameRound.create([{userId:user._id,gameId:"feast-of-fortune",roundId,idempotencyKey:key,requestHash,bet:game.totalBet,payout:game.payout,status:game.payout>0?"settled":"lost",outcome,settledAt:new Date()}],{session});
   result={roundId:round.roundId,coins:user.coins,bet:game.totalBet,payout:game.payout,outcome,repeated:false};
  });
  return res.json({ok:true,gameId:"feast-of-fortune",...result});
 }catch(e){
  if(e&&e.code===11000)return res.status(409).json({ok:false,message:"تعذر تأكيد الجولة؛ أعد المحاولة بنفس المعرّف"});
  return res.status(e.status||500).json({ok:false,message:e.status?e.message:"تعذر تنفيذ الجولة",...(Number.isSafeInteger(e.currentCoins)?{coins:e.currentCoins}:{})});
 }finally{await session.endSession()}
});
module.exports=router;
