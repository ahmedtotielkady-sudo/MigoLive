"use strict";
const express=require("express");
const mongoose=require("mongoose");
const crypto=require("crypto");
const User=require("../models/User");
const Wallet=require("../models/Wallet");
const WalletTransaction=require("../models/WalletTransaction");
const GameRound=require("../models/GameRound");
const engine=require("../game-engines/feast-of-fortune");
const router=express.Router();
router.post("/feast-of-fortune/spin",async(req,res)=>{
 const bets=req.body&&req.body.bets,key=String(req.get("idempotency-key")||"");
 if(!/^[A-Za-z0-9_-]{16,80}$/.test(key))return res.status(400).json({ok:false,message:"معرّف الجولة مطلوب"});
 let game;try{game=engine.play(bets)}catch(e){return res.status(e.status||400).json({ok:false,message:e.message})}
 const requestHash=crypto.createHash("sha256").update(JSON.stringify({gameId:"feast-of-fortune",userId:String(req.auth.sub),bets})).digest("hex");
 const session=await mongoose.startSession();
 try{
  let result;
  await session.withTransaction(async()=>{
   const prior=await GameRound.findOne({idempotencyKey:key}).session(session);
   if(prior){
    const same=JSON.stringify(prior.outcome&&prior.outcome.requestedBets)===JSON.stringify(bets);
    if(String(prior.userId)!==req.auth.sub||prior.gameId!=="feast-of-fortune"||!same)throw Object.assign(new Error("معرّف الجولة مستخدم لطلب مختلف"),{status:409});
    const current=await User.findById(req.auth.sub).session(session).select("coins");
    if(!current)throw Object.assign(new Error("الحساب غير موجود"),{status:404});
    result={roundId:prior.roundId,coins:current.coins,bet:prior.bet,payout:prior.payout,outcome:prior.outcome,repeated:true};return;
   }
   const user=await User.findOne({_id:req.auth.sub,status:"active"}).session(session).select("coins");
   if(!user)throw Object.assign(new Error("الحساب غير موجود أو غير نشط"),{status:404});
   if(user.coins<game.totalBet)throw Object.assign(new Error("رصيدك غير كافٍ"),{status:409,currentCoins:user.coins});
   user.coins-=game.totalBet;
   await WalletTransaction.create([{from:user._id,amount:game.totalBet,type:"game_bet",description:"رهان وليمة الحظ",idempotencyKey:key+"_bet"}],{session});
   if(game.payout>0){user.coins+=game.payout;await WalletTransaction.create([{to:user._id,amount:game.payout,type:"game_reward",description:"مكسب وليمة الحظ",idempotencyKey:key+"_win"}],{session});}
   await user.save({session});
   await Wallet.updateOne({userId:user._id},{$set:{balance:user.coins}},{upsert:true,session});
   const roundId=crypto.randomUUID(),outcome={...game,requestedBets:bets};
   const [round]=await GameRound.create([{userId:user._id,gameId:"feast-of-fortune",roundId,idempotencyKey:key,requestHash,bet:game.totalBet,payout:game.payout,status:game.payout>0?"settled":"lost",outcome,settledAt:new Date()}],{session});
   result={roundId:round.roundId,coins:user.coins,bet:game.totalBet,payout:game.payout,outcome,repeated:false};
  });
  return res.json({ok:true,gameId:"feast-of-fortune",...result});
 }catch(e){
  if(e&&e.code===11000){try{const prior=await GameRound.findOne({idempotencyKey:key}).lean();const user=await User.findById(req.auth.sub).select("coins").lean();if(prior&&user&&String(prior.userId)===req.auth.sub&&prior.gameId==="feast-of-fortune"&&prior.requestHash===requestHash)return res.json({ok:true,gameId:"feast-of-fortune",roundId:prior.roundId,coins:user.coins,bet:prior.bet,payout:prior.payout,outcome:prior.outcome,repeated:true});return res.status(409).json({ok:false,message:"معرّف الجولة مستخدم لطلب مختلف"});}catch(_){return res.status(503).json({ok:false,message:"تعذر تأكيد نتيجة الجولة؛ أعد المحاولة بنفس المعرّف"});}}
  return res.status(e.status||500).json({ok:false,message:e.status?e.message:"تعذر تنفيذ الجولة",...(Number.isSafeInteger(e.currentCoins)?{coins:e.currentCoins}:{})});
 }finally{await session.endSession();}
});
module.exports=router;
