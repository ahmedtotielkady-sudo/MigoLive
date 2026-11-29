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
 if(req.body&&req.body.state===true){
  try{
   const user=await User.findById(req.auth.sub).select("coins").lean();
   if(!user)return res.status(404).json({ok:false,message:"الحساب غير موجود"});
   return res.json({ok:true,gameId:"feast-of-fortune",coins:Number(user.coins)||0,...engine.state(Date.now())});
  }catch(e){return res.status(e.status||500).json({ok:false,message:e.status?e.message:"تعذر تحميل حالة اللعبة"});}
 }
 const roundNumber=Number(req.body&&req.body.round),bets=req.body&&req.body.bets,userId=String(req.auth.sub);
 if(!Number.isSafeInteger(roundNumber)||roundNumber<0)return res.status(400).json({ok:false,message:"رقم الجولة غير صحيح"});
 const key="feast_"+userId+"_"+String(roundNumber);
 const requestHash=crypto.createHash("sha256").update(JSON.stringify({gameId:"feast-of-fortune",userId,round:roundNumber,bets})).digest("hex");
 const session=await mongoose.startSession();
 try{
  let result;
  await session.withTransaction(async()=>{
   const prior=await GameRound.findOne({idempotencyKey:key}).session(session);
   if(prior){
    if(String(prior.userId)!==userId||prior.gameId!=="feast-of-fortune"||prior.requestHash!==requestHash||Number(prior.outcome&&prior.outcome.round)!==roundNumber)
     throw Object.assign(new Error("تم استخدام رهان مختلف لهذه الجولة"),{status:409});
    const current=await User.findById(userId).session(session).select("coins");
    if(!current)throw Object.assign(new Error("الحساب غير موجود"),{status:404});
    result={roundId:prior.roundId,coins:current.coins,bet:prior.bet,payout:prior.payout,outcome:prior.outcome,repeated:true};return;
   }
   const game=engine.play(bets,roundNumber,Date.now());
   const user=await User.findOne({_id:userId,status:"active"}).session(session).select("coins");
   if(!user)throw Object.assign(new Error("الحساب غير موجود أو غير نشط"),{status:404});
   if(user.coins<game.totalBet)throw Object.assign(new Error("رصيدك غير كافٍ"),{status:409,currentCoins:user.coins});
   user.coins-=game.totalBet;
   await WalletTransaction.create([{from:user._id,amount:game.totalBet,type:"game_bet",description:"رهان وليمة الحظ",idempotencyKey:key+"_bet"}],{session});
   if(game.payout>0){user.coins+=game.payout;await WalletTransaction.create([{to:user._id,amount:game.payout,type:"game_reward",description:"مكسب وليمة الحظ",idempotencyKey:key+"_win"}],{session});}
   await user.save({session});
   await Wallet.updateOne({userId:user._id},{$set:{balance:user.coins}},{upsert:true,session});
   const roundId=crypto.randomUUID(),outcome={...game.outcome,round:roundNumber,requestedBets:game.requestedBets};
   const [saved]=await GameRound.create([{userId:user._id,gameId:"feast-of-fortune",roundId,idempotencyKey:key,requestHash,bet:game.totalBet,payout:game.payout,status:game.payout>0?"settled":"lost",outcome,settledAt:new Date()}],{session});
   result={roundId:saved.roundId,coins:user.coins,bet:game.totalBet,payout:game.payout,outcome:saved.outcome,repeated:false};
  });
  return res.json({ok:true,gameId:"feast-of-fortune",...result});
 }catch(e){
  if(e&&e.code===11000){
   try{
    const prior=await GameRound.findOne({idempotencyKey:key}).lean(),user=await User.findById(userId).select("coins").lean();
    if(prior&&user&&String(prior.userId)===userId&&prior.gameId==="feast-of-fortune"&&prior.requestHash===requestHash)
     return res.json({ok:true,gameId:"feast-of-fortune",roundId:prior.roundId,coins:user.coins,bet:prior.bet,payout:prior.payout,outcome:prior.outcome,repeated:true});
    return res.status(409).json({ok:false,message:"تم استخدام رهان مختلف لهذه الجولة"});
   }catch(_){return res.status(503).json({ok:false,message:"تعذر تأكيد نتيجة الجولة؛ أعد المحاولة"});}
  }
  return res.status(e.status||500).json({ok:false,message:e.status?e.message:"تعذر تنفيذ الجولة",...(Number.isSafeInteger(e.currentCoins)?{coins:e.currentCoins}:{})});
 }finally{await session.endSession();}
});
module.exports=router;
