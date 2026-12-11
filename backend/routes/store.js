"use strict";
const express = require("express");
const mongoose = require("mongoose");
const crypto = require("crypto");
const User = require("../models/User");
const Wallet = require("../models/Wallet");
const WalletTransaction = require("../models/WalletTransaction");
const StorePurchase = require("../models/StorePurchase");
const AppSettings = require("../models/AppSettings");
const requireAuth = require("../middleware/requireAuth");
const router = express.Router();
router.use(requireAuth);

const DURATION_DISCOUNTS = Object.freeze({1:0,3:5,15:15,30:25});
const durationPrice = (dailyPrice, days) => Math.max(1, Math.round(Number(dailyPrice) * days * (1 - DURATION_DISCOUNTS[days] / 100)));
const durationOptions = dailyPrice => Object.entries(DURATION_DISCOUNTS).map(([days,discount]) => ({days:Number(days),discount,price:durationPrice(dailyPrice,Number(days))}));
const DEFAULT_ITEMS = [
 {id:"frame-silver",name:"إطار فضي",type:"frame",category:"إطارات الصور",price:2500,icon:"🩶",style:"silver",active:true},
 {id:"frame-gold",name:"إطار ذهبي",type:"frame",category:"إطارات الصور",price:7500,icon:"👑",style:"gold",active:true},
 {id:"frame-emerald",name:"إطار زمردي",type:"frame",category:"إطارات الصور",price:5000,icon:"💚",style:"emerald",active:true},
 {id:"entry-lightning",name:"دخول البرق",type:"entrance",category:"الدخوليات",price:12000,icon:"⚡",style:"lightning",active:true},
 {id:"entry-royal",name:"الدخول الملكي",type:"entrance",category:"الدخوليات",price:25000,icon:"✨",style:"royal",active:true},
 {id:"badge-star",name:"شارة النجم",type:"badge",category:"الشارات والألقاب",price:4000,icon:"🌟",style:"star",active:true}
];
const safeItem = x => ({id:String(x.id),name:String(x.name),type:String(x.type),category:String(x.category),price:Number(x.price),icon:String(x.icon||"🎁"),style:String(x.style||"default"),active:x.active!==false});
async function catalog(){const d=await AppSettings.findById("global").lean();return d&&Array.isArray(d.public&&d.public.storeItems)?d.public.storeItems.map(safeItem):DEFAULT_ITEMS;}
async function ownerOnly(req,res,next){try{const u=await User.findById(req.auth.sub).select("role status");if(!u||u.status!=="active"||u.role!=="owner")return res.status(403).json({ok:false,message:"إدارة المتجر متاحة لمالك التطبيق فقط"});next()}catch(e){next(e)}}

router.get("/catalog",async(req,res,next)=>{try{
 res.set("Cache-Control","no-store");
 const [items,owned,user]=await Promise.all([
  catalog(),
  StorePurchase.find({userId:req.auth.sub,$or:[{expiresAt:null},{expiresAt:{$exists:false}},{expiresAt:{$gt:new Date()}}]}).select("itemId expiresAt").lean(),
  User.findById(req.auth.sub).select("role").lean()
 ]);
 const withDurations=items.map(x=>({...x,durationOptions:durationOptions(x.price)}));
 res.json({ok:true,items:withDurations.filter(x=>x.active),allItems:user&&user.role==="owner"?withDurations:undefined,owned:[...new Set(owned.map(x=>x.itemId))],permanentOwned:[...new Set(owned.filter(x=>!x.expiresAt).map(x=>x.itemId))],durationDiscounts:DURATION_DISCOUNTS});
}catch(e){next(e)}});

router.get("/inventory",async(req,res,next)=>{try{
 res.set("Cache-Control","no-store");
 const now=new Date();
 const [purchases,items]=await Promise.all([StorePurchase.find({userId:req.auth.sub,$or:[{expiresAt:null},{expiresAt:{$exists:false}},{expiresAt:{$gt:now}}]}).sort({createdAt:-1}).lean(),catalog()]);
 const byId=new Map(items.map(x=>[x.id,x]));
 res.json({ok:true,items:purchases.map(p=>{const item=byId.get(p.itemId)||{};return {purchaseId:String(p._id),itemId:p.itemId,name:p.itemName,type:item.type||"decoration",icon:item.icon||"🎁",style:item.style||"default",price:p.price,durationDays:p.durationDays||null,expiresAt:p.expiresAt||null,activated:p.activated!==false,createdAt:p.createdAt,permanent:!p.expiresAt}})});
}catch(e){next(e)}});

router.post("/inventory/:purchaseId/activate",async(req,res,next)=>{try{
 const active=req.body&&req.body.active;
 if(typeof active!=="boolean")return res.status(400).json({ok:false,message:"حالة التفعيل غير صحيحة"});
 const now=new Date();
 const purchase=await StorePurchase.findOneAndUpdate({
  _id:req.params.purchaseId,userId:req.auth.sub,
  $or:[{expiresAt:null},{expiresAt:{$exists:false}},{expiresAt:{$gt:now}}]
 },{$set:{activated:active,activatedAt:active?now:null}},{new:true});
 if(!purchase)return res.status(404).json({ok:false,message:"العنصر انتهت مدته أو لم يعد موجوداً"});
 res.set("Cache-Control","no-store");
 res.json({ok:true,item:{purchaseId:String(purchase._id),itemId:purchase.itemId,activated:purchase.activated,expiresAt:purchase.expiresAt||null}});
}catch(e){next(e)}});

router.put("/owner/catalog",ownerOnly,async(req,res)=>{try{
 const input=req.body&&req.body.items;
 if(!Array.isArray(input)||input.length>200)return res.status(400).json({ok:false,message:"قائمة المتجر غير صالحة"});
 const seen=new Set();
 const items=input.map(x=>{
  const id=String(x&&x.id||"").trim(),name=String(x&&x.name||"").trim().slice(0,40),type=String(x&&x.type||"frame"),category=String(x&&x.category||"إطارات الصور"),price=Math.floor(Number(x&&x.price));
  if(!/^[a-zA-Z0-9_-]{1,80}$/.test(id)||seen.has(id)||!name||!Number.isSafeInteger(price)||price<1||price>100000000||!["frame","entrance","badge","decoration"].includes(type))throw new Error("راجع اسم ومعرّف وسعر ونوع كل عنصر");
  seen.add(id);return {id,name,type,category,price,icon:String(x.icon||"🎁").slice(0,12),style:String(x.style||"default").slice(0,40),active:x.active!==false};
 });
 const doc=await AppSettings.findOneAndUpdate({_id:"global"},{$set:{"public.storeItems":items,updatedAt:new Date(),updatedBy:req.auth.sub},$inc:{revision:1}},{new:true,upsert:true}).lean();
 const io=req.app.get("io");if(io)io.emit("store:catalog-updated",{revision:doc.revision});
 res.json({ok:true,items,revision:doc.revision});
}catch(e){res.status(400).json({ok:false,message:e.message||"تعذر حفظ المتجر"});}});

router.post("/purchase",async(req,res)=>{
 const itemId=String(req.body&&req.body.itemId||"");
 const durationDays=Number(req.body&&req.body.durationDays||1);
 if(!Object.prototype.hasOwnProperty.call(DURATION_DISCOUNTS,durationDays))return res.status(400).json({ok:false,message:"مدة الشراء غير مدعومة"});
 const key=String(req.get("idempotency-key")||"");
 if(!/^[A-Za-z0-9_-]{16,100}$/.test(key))return res.status(400).json({ok:false,message:"معرّف عملية الشراء مطلوب"});
 const items=await catalog(),item=items.find(x=>x.id===itemId&&x.active);
 if(!item)return res.status(404).json({ok:false,message:"العنصر غير متاح حالياً"});
 const price=durationPrice(item.price,durationDays);
 const hash=crypto.createHash("sha256").update(JSON.stringify({user:String(req.auth.sub),itemId,durationDays,price})).digest("hex");
 const session=await mongoose.startSession();
 try{
  let result;
  await session.withTransaction(async()=>{
   const existing=await WalletTransaction.findOne({idempotencyKey:key}).session(session);
   if(existing){
    if(String(existing.from)!==String(req.auth.sub)||existing.type!=="admin_deduction"||existing.amount!==price||existing.requestHash!==hash)throw Object.assign(new Error("معرّف العملية مستخدم"),{status:409});
    const user=await User.findById(req.auth.sub).session(session).select("coins");
    const purchase=await StorePurchase.findOne({userId:req.auth.sub,itemId}).session(session);
    result={coins:user.coins,repeated:true,expiresAt:purchase&&purchase.expiresAt||null};
    return;
   }
   const prior=await StorePurchase.findOne({userId:req.auth.sub,itemId}).session(session);
   if(prior&&!prior.expiresAt)throw Object.assign(new Error("هذا العنصر مملوك لديك بالفعل بشكل دائم"),{status:409});
   const user=await User.findOneAndUpdate({_id:req.auth.sub,status:"active",coins:{$gte:price}},{$inc:{coins:-price}},{new:true,session,projection:{coins:1,uid:1,displayName:1,username:1}});
   if(!user)throw Object.assign(new Error("رصيد العملات غير كافٍ"),{status:409});
   await Wallet.updateOne({userId:user._id},{$set:{balance:user.coins}},{upsert:true,session});
   const now=new Date(),baseExpiry=prior&&prior.expiresAt&&prior.expiresAt>now?prior.expiresAt:now;
   const expiresAt=new Date(baseExpiry.getTime()+durationDays*24*60*60*1000);
   await StorePurchase.findOneAndUpdate({userId:user._id,itemId},{
    $set:{itemName:item.name,price,durationDays:(prior&&prior.durationDays||0)+durationDays,expiresAt,activated:true,activatedAt:now,createdAt:prior&&prior.createdAt||now},
    $setOnInsert:{userId:user._id,itemId}
   },{upsert:true,new:true,session,setDefaultsOnInsert:true});
   await WalletTransaction.create([{from:user._id,to:user._id,actorUserId:user._id,targetUserId:user._id,actorName:user.displayName||user.username||"",targetName:user.displayName||user.username||"",amount:price,type:"admin_deduction",description:"شراء من المتجر: "+item.name+" ("+durationDays+" يوم)",beforeBalance:Number(user.coins)+price,afterBalance:Number(user.coins),idempotencyKey:key,requestHash:hash}],{session});
   result={coins:user.coins,uid:user.uid,repeated:false,expiresAt};
  });
  if(!result.repeated){const io=req.app.get("io");if(io)io.to("user:"+String(req.auth.sub)).emit("wallet:updated",{uid:result.uid,coins:result.coins});}
  res.json({ok:true,...result,item:{...item,price,durationDays,discount:DURATION_DISCOUNTS[durationDays]}});
 }catch(e){res.status(e.status||500).json({ok:false,message:e.message||"تعذر إتمام الشراء"});}
 finally{await session.endSession();}
});
module.exports=router;
