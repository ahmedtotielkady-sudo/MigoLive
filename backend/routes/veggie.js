"use strict";
const express=require("express");
const mongoose=require("mongoose");
const crypto=require("crypto");
const User=require("../models/User");
const Wallet=require("../models/Wallet");
const WalletTransaction=require("../models/WalletTransaction");
const GameRound=require("../models/GameRound");
const VeggieRound=require("../models/VeggieRound");
const E=require("../game-engines/veggie");
const router=express.Router();
const keyPattern=/^[A-Za-z0-9_-]{16,100}$/;

async function outcomeForRound(roundNumber){
  let row=await VeggieRound.findOne({roundNumber}).lean();
  if(row)return row.outcome;
  try{row=await VeggieRound.create({roundNumber,outcome:E.outcome(roundNumber)});return row.outcome;}
  catch(err){if(err&&err.code===11000){row=await VeggieRound.findOne({roundNumber}).lean();if(row)return row.outcome;}throw err;}
}
function summarize(rows){
  const map=new Map();
  for(const row of rows){const round=Number(row.roundId);let v=map.get(round);if(!v){v={round,staked:0,win:0,outcome:null};map.set(round,v);}v.staked+=Number(row.bet)||0;v.win+=Number(row.payout)||0;if(!v.outcome&&row.outcome&&row.outcome.result)v.outcome=row.outcome.result;}
  return [...map.values()].sort((a,b)=>b.round-a.round);
}
async function settleDue(io){
  const clock=E.clock(), maxDue=clock.offset>=E.BET_TIME+E.SPIN_TIME?clock.round:clock.round-1;
  if(maxDue<0)return;
  const rounds=await GameRound.distinct("roundId",{gameId:"veggie",status:"accepted"});
  for(const raw of rounds){const roundNumber=Number(raw);if(!Number.isSafeInteger(roundNumber)||roundNumber>maxDue)continue;
    const result=await outcomeForRound(roundNumber);
    const ids=await GameRound.find({gameId:"veggie",roundId:String(roundNumber),status:"accepted"}).select("_id").limit(1000).lean();
    for(const { _id } of ids){const session=await mongoose.startSession();let notify=null;
      try{await session.withTransaction(async()=>{
        const bet=await GameRound.findOne({_id,gameId:"veggie",status:"accepted"}).session(session);
        if(!bet)return;
        const food=Number(bet.outcome&&bet.outcome.food),amount=Number(bet.outcome&&bet.outcome.amount);
        if(!Number.isInteger(food)||food<0||food>=E.FOODS.length||!Number.isSafeInteger(amount)||amount<=0){bet.status="cancelled";bet.settledAt=new Date();await bet.save({session});return;}
        const payout=E.wins(result,food)?amount*E.FOODS[food].multiplier:0;
        const user=await User.findById(bet.userId).session(session).select("coins");
        if(!user){bet.status="cancelled";bet.outcome={...(bet.outcome||{}),result};bet.settledAt=new Date();await bet.save({session});return;}
        if(payout>0){user.coins+=payout;await WalletTransaction.create([{to:user._id,amount:payout,type:"game_reward",description:"مكسب وليمة الخضار",idempotencyKey:bet.idempotencyKey+"_win"}],{session});await user.save({session});await Wallet.updateOne({userId:user._id},{$set:{balance:user.coins}},{upsert:true,session});notify={userId:String(user._id),coins:user.coins};}
        bet.payout=payout;bet.status=payout>0?"settled":"lost";bet.outcome={...(bet.outcome||{}),result};bet.settledAt=new Date();await bet.save({session});
      });if(notify&&io)io.to("user:"+notify.userId).emit("wallet:updated",{coins:notify.coins});}
      catch(err){if(!(err&&err.code===11000))console.error("Veggie settlement:",err.message);}
      finally{await session.endSession();}
    }
  }
}
router.use(require("../middleware/requireAuth"));
router.get("/veggie/state",async(req,res)=>{
 try{
  const io=req.app.get("io");await settleDue(io);
  const user=await User.findOne({_id:req.auth.sub,status:"active"}).select("coins").lean();
  if(!user)return res.status(401).json({ok:false,message:"الحساب غير نشط"});
  const c=E.clock();
  const phase=c.offset<E.BET_TIME?"bet":c.offset<E.BET_TIME+E.SPIN_TIME?"spin":"wait";
  const remaining=phase==="bet"?E.BET_TIME-c.offset:phase==="spin"?E.BET_TIME+E.SPIN_TIME-c.offset:E.CYCLE-c.offset;
  let currentOutcome=null;
  if(c.offset>=E.BET_TIME)currentOutcome=await outcomeForRound(c.round);
  const dayStart=new Date();dayStart.setUTCHours(0,0,0,0);
  const [openRows,historyRows,globalHistory,todayRows]=await Promise.all([
   GameRound.find({userId:req.auth.sub,gameId:"veggie",roundId:String(c.round),status:"accepted"}).lean(),
   GameRound.find({userId:req.auth.sub,gameId:"veggie",status:{$in:["settled","lost"]}}).sort({createdAt:-1}).limit(80).lean(),
   VeggieRound.find({}).sort({roundNumber:-1}).limit(8).lean(),
   GameRound.find({userId:req.auth.sub,gameId:"veggie",status:{$in:["settled","lost"]},createdAt:{$gte:dayStart}}).select("bet payout").lean()
  ]);
  const pending=Array(8).fill(0);for(const row of openRows){const f=Number(row.outcome&&row.outcome.food);if(Number.isInteger(f)&&f>=0&&f<8)pending[f]+=Number(row.outcome.amount)||0;}
  const history=summarize(historyRows),last=history[0]||null;
  const today=todayRows.reduce((sum,row)=>sum+(Number(row.payout)||0)-(Number(row.bet)||0),0);
  return res.json({ok:true,gameId:"veggie",coins:user.coins,today,pending,last,history:globalHistory.map(x=>({round:x.roundNumber,outcome:x.outcome})),currentOutcome,result:currentOutcome,round:c.round,offset:c.offset,phase,remaining,serverTime:Date.now(),betTime:E.BET_TIME,spinTime:E.SPIN_TIME,cycle:E.CYCLE});
 }catch(err){console.error("Veggie state:",err.message);return res.status(500).json({ok:false,message:"تعذر تحديث حالة اللعبة"});}
});
router.post("/veggie/bet",async(req,res)=>{
 const food=Number(req.body&&req.body.food),amount=Number(req.body&&req.body.amount),key=String(req.get("idempotency-key")||"");
 if(!keyPattern.test(key))return res.status(400).json({ok:false,message:"معرّف الرهان غير صالح"});
 if(!Number.isInteger(food)||food<0||food>=E.FOODS.length||!E.CHIPS.includes(amount))return res.status(400).json({ok:false,message:"اختيار الرهان غير صالح"});
 const requestHash=crypto.createHash("sha256").update(JSON.stringify({userId:String(req.auth.sub),food,amount})).digest("hex");
 const replay=async()=>{
  const prior=await GameRound.findOne({idempotencyKey:key}).lean();
  if(!prior||String(prior.userId)!==String(req.auth.sub)||prior.gameId!=="veggie"||prior.requestHash!==requestHash)return null;
  const [user,rows]=await Promise.all([User.findById(req.auth.sub).select("coins").lean(),GameRound.find({userId:req.auth.sub,gameId:"veggie",roundId:prior.roundId,status:"accepted"}).lean()]);
  const bets=Array(8).fill(0);for(const row of rows){const f=Number(row.outcome&&row.outcome.food);if(f>=0&&f<8)bets[f]+=Number(row.outcome.amount)||0;}
  return{ok:true,gameId:"veggie",coins:user?user.coins:0,bets,repeated:true};
 };
 const prior=await replay();if(prior)return res.json(prior);
 const session=await mongoose.startSession();
 try{let result;
  await session.withTransaction(async()=>{
   const old=await GameRound.findOne({idempotencyKey:key}).session(session);
   if(old){if(String(old.userId)!==String(req.auth.sub)||old.gameId!=="veggie"||old.requestHash!==requestHash)throw Object.assign(new Error("معرّف الرهان مستخدم لطلب مختلف"),{status:409});const user=await User.findById(req.auth.sub).session(session).select("coins");result={coins:user?user.coins:0,bets:Array(8).fill(0),repeated:true};return;}
   const c=E.clock();if(c.offset>=E.BET_TIME)throw Object.assign(new Error("انتهى وقت الرهان"),{status:409});
   const user=await User.findOne({_id:req.auth.sub,status:"active"}).session(session).select("coins");
   if(!user)throw Object.assign(new Error("الحساب غير موجود أو غير نشط"),{status:404});
   if(user.coins<amount)throw Object.assign(new Error("رصيدك غير كافٍ"),{status:409,coins:user.coins});
   user.coins-=amount;await user.save({session});
   await WalletTransaction.create([{from:user._id,amount,type:"game_bet",description:"رهان وليمة الخضار",idempotencyKey:key+"_bet"}],{session});
   await Wallet.updateOne({userId:user._id},{$set:{balance:user.coins}},{upsert:true,session});
   await GameRound.create([{userId:user._id,gameId:"veggie",roundId:String(c.round),idempotencyKey:key,requestHash,bet:amount,payout:0,status:"accepted",outcome:{food,amount}}],{session});
   const rows=await GameRound.find({userId:user._id,gameId:"veggie",roundId:String(c.round),status:"accepted"}).session(session).lean();
   const bets=Array(8).fill(0);for(const row of rows){const f=Number(row.outcome&&row.outcome.food);if(f>=0&&f<8)bets[f]+=Number(row.outcome.amount)||0;}
   result={coins:user.coins,bets,repeated:false};
  });
  return res.json({ok:true,gameId:"veggie",...result});
 }catch(err){if(err&&err.code===11000){const value=await replay();if(value)return res.json(value);return res.status(409).json({ok:false,message:"معرّف الرهان مستخدم لطلب مختلف"});}return res.status(err.status||500).json({ok:false,message:err.status?err.message:"تعذر تسجيل الرهان",...(Number.isSafeInteger(err.coins)?{coins:err.coins}:{})});}
 finally{await session.endSession();}
});
module.exports={router,settleDue};
