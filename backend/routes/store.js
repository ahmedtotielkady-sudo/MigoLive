const express = require("express");
const mongoose = require("mongoose");
const crypto = require("crypto");
const User = require("../models/User");
const Wallet = require("../models/Wallet");
const WalletTransaction = require("../models/WalletTransaction");
const StoreItem = require("../models/StoreItem");
const StorePurchase = require("../models/StorePurchase");
const requireAuth = require("../middleware/requireAuth");
const router = express.Router();
router.use(requireAuth);
const CATEGORIES = new Set(["frame", "entry", "decoration"]);
const STARTER_ITEMS = [
 {itemId:"frame-silver",name:"إطار فضي",category:"frame",price:1200,icon:"🩶",description:"إطار أنيق للصورة الشخصية",sortOrder:1},
 {itemId:"frame-gold",name:"إطار ذهبي",category:"frame",price:2500,icon:"🌟",description:"إطار ذهبي فاخر",sortOrder:2},
 {itemId:"frame-fire",name:"إطار ناري",category:"frame",price:4000,icon:"🔥",description:"إطار بتوهج ناري",sortOrder:3},
 {itemId:"entry-lightning",name:"دخول البرق",category:"entry",price:5000,icon:"⚡",description:"تأثير دخول مميز",sortOrder:4},
 {itemId:"entry-rose",name:"دخول الورود",category:"entry",price:3500,icon:"🌹",description:"تأثير ورود عند الدخول",sortOrder:5},
 {itemId:"deco-vip",name:"شارة VIP",category:"decoration",price:1800,icon:"👑",description:"شارة مميزة بجوار الاسم",sortOrder:6}
];
const publicItem = item => ({ itemId:item.itemId, name:item.name, category:item.category, price:item.price, icon:item.icon, assetUrl:item.assetUrl, description:item.description, active:item.active, sortOrder:item.sortOrder });
async function ownerOnly(req,res,next) {
  try { const user=await User.findById(req.auth.sub).select("role status"); if(!user || user.status!=="active" || user.role!=="owner") return res.status(403).json({ok:false,message:"إدارة المتجر للمالك فقط"}); next(); }
  catch(error){next(error);}
}
function validate(raw) {
  const itemId=String(raw.itemId||"").trim(), name=String(raw.name||"").trim();
  const category=String(raw.category||""), price=Number(raw.price), icon=String(raw.icon||"✨").trim();
  const assetUrl=String(raw.assetUrl||"").trim(), description=String(raw.description||"").trim();
  if(!/^[A-Za-z0-9_-]{2,80}$/.test(itemId) || !name || name.length>50 || !CATEGORIES.has(category) || !Number.isSafeInteger(price) || price<1 || price>100000000) throw Object.assign(new Error("راجع معرّف العنصر واسمه وقسمه وسعره"),{status:400});
  if(assetUrl && !/^https:\/\//i.test(assetUrl) && !/^data:image\/(png|jpeg|webp|gif);base64,/i.test(assetUrl)) throw Object.assign(new Error("رابط الصورة غير صالح"),{status:400});
  if(assetUrl.length>500000) throw Object.assign(new Error("الصورة أكبر من الحد المسموح"),{status:413});
  return {itemId,name,category,price,icon:icon.slice(0,16),assetUrl,description:description.slice(0,180),active:raw.active!==false,sortOrder:Number(raw.sortOrder)||0};
}
router.get("/catalog",async(req,res,next)=>{try{
  res.set("Cache-Control","no-store");
  let items=await StoreItem.find({active:true}).sort({sortOrder:1,createdAt:1}).lean();
  if(!items.length && !(await StoreItem.exists({}))) { await StoreItem.bulkWrite(STARTER_ITEMS.map(item=>({updateOne:{filter:{itemId:item.itemId},update:{$setOnInsert:item},upsert:true}}))); items=await StoreItem.find({active:true}).sort({sortOrder:1,createdAt:1}).lean(); }
  const owned=await StorePurchase.find({userId:req.auth.sub}).select("itemId").lean();
  return res.json({ok:true,items:items.map(publicItem),owned:owned.map(x=>x.itemId)});
}catch(e){next(e)}});
router.get("/mine",async(req,res,next)=>{try{
  const owned=await StorePurchase.find({userId:req.auth.sub}).sort({createdAt:-1}).lean();
  return res.json({ok:true,items:owned.map(x=>({itemId:x.itemId,name:x.itemName,category:x.category,price:x.price,purchasedAt:x.createdAt}))});
}catch(e){next(e)}});
router.get("/owner/items",ownerOnly,async(_req,res,next)=>{try{const items=await StoreItem.find({}).sort({sortOrder:1,createdAt:1}).lean();return res.json({ok:true,items:items.map(publicItem)});}catch(e){next(e)}});
router.post("/purchase",async(req,res)=>{
  const itemId=String(req.body.itemId||"").trim(), key=String(req.get("idempotency-key")||"");
  if(!/^[A-Za-z0-9_-]{2,80}$/.test(itemId)) return res.status(400).json({ok:false,message:"العنصر غير صالح"});
  if(!/^[A-Za-z0-9_-]{16,100}$/.test(key)) return res.status(400).json({ok:false,message:"معرّف عملية الشراء مطلوب"});
  const session=await mongoose.startSession();
  try{
    let result;
    await session.withTransaction(async()=>{
      const previous=await StorePurchase.findOne({idempotencyKey:key}).session(session);
      if(previous){
        if(String(previous.userId)!==req.auth.sub || previous.itemId!==itemId) throw Object.assign(new Error("معرّف العملية مستخدم لطلب آخر"),{status:409});
        const user=await User.findById(req.auth.sub).session(session).select("coins");
        result={coins:user.coins,itemId,repeated:true}; return;
      }
      const item=await StoreItem.findOne({itemId,active:true}).session(session);
      if(!item) throw Object.assign(new Error("العنصر غير متاح حاليًا"),{status:404});
      if(await StorePurchase.exists({userId:req.auth.sub,itemId}).session(session)) throw Object.assign(new Error("أنت تمتلك هذا العنصر بالفعل"),{status:409});
      const before=await User.findById(req.auth.sub).session(session).select("coins username displayName status");
      if(!before || before.status!=="active") throw Object.assign(new Error("الحساب غير نشط"),{status:403});
      const user=await User.findOneAndUpdate({_id:req.auth.sub,status:"active",coins:{$gte:item.price}},{$inc:{coins:-item.price}},{new:true,session,projection:{coins:1,username:1,displayName:1}});
      if(!user) throw Object.assign(new Error("رصيدك من العملات غير كافٍ"),{status:409});
      await Wallet.updateOne({userId:user._id},{$set:{balance:user.coins}},{upsert:true,session});
      await StorePurchase.create([{userId:user._id,itemId,itemName:item.name,category:item.category,price:item.price,idempotencyKey:key}],{session});
      await WalletTransaction.create([{from:user._id,to:null,actorUserId:user._id,targetUserId:null,actorName:user.displayName||user.username,amount:item.price,type:"store_purchase",description:"شراء من المتجر: "+item.name,beforeBalance:before.coins,afterBalance:user.coins,idempotencyKey:"store_"+key,requestHash:crypto.createHash("sha256").update(itemId+":"+item.price).digest("hex")}],{session});
      result={coins:user.coins,itemId,itemName:item.name,repeated:false};
    });
    const io=req.app.get("io"); if(io&&result) io.to("user:"+String(req.auth.sub)).emit("wallet:updated",{coins:result.coins});
    return res.json({ok:true,...result});
  }catch(error){if(error && error.code===11000)return res.status(409).json({ok:false,message:"أنت تمتلك هذا العنصر بالفعل أو أن عملية الشراء مسجلة"});return res.status(error.status||500).json({ok:false,message:error.status?error.message:"تعذر إتمام الشراء"});}
  finally{await session.endSession();}
});
router.put("/owner/items",ownerOnly,async(req,res)=>{try{
  const item=validate(req.body||{});
  const saved=await StoreItem.findOneAndUpdate({itemId:item.itemId},{$set:item},{new:true,upsert:true,runValidators:true,setDefaultsOnInsert:true});
  const io=req.app.get("io");if(io)io.emit("store:catalog-updated",{item:publicItem(saved)});
  return res.json({ok:true,item:publicItem(saved)});
}catch(e){return res.status(e.status||500).json({ok:false,message:e.status?e.message:"تعذر حفظ العنصر"});}});
router.delete("/owner/items/:itemId",ownerOnly,async(req,res)=>{try{
  const item=await StoreItem.findOneAndUpdate({itemId:req.params.itemId},{$set:{active:false}},{new:true});
  if(!item)return res.status(404).json({ok:false,message:"العنصر غير موجود"});
  const io=req.app.get("io");if(io)io.emit("store:catalog-updated",{item:publicItem(item)});
  return res.json({ok:true,item:publicItem(item)});
}catch(e){next(e)}});
module.exports=router;
