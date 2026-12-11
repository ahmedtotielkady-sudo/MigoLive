const express = require("express");
const mongoose = require("mongoose");
const crypto = require("crypto");
const User = require("../models/User");
const Wallet = require("../models/Wallet");
const WalletTransaction = require("../models/WalletTransaction");
const AppSettings = require("../models/AppSettings");
const AdminAuditLog = require("../models/AdminAuditLog");
const requireAuth = require("../middleware/requireAuth");

const router = express.Router();
router.use(requireAuth);

const DEFAULT_ITEMS = [
  { id:"frame-silver", name:"إطار فضي", type:"frame", price:1200, icon:"🩶", description:"إطار فضي أنيق حول صورتك", style:"silver", active:true },
  { id:"frame-gold", name:"إطار ذهبي", type:"frame", price:2500, icon:"🌟", description:"إطار ذهبي لامع", style:"gold", active:true },
  { id:"frame-fire", name:"إطار ناري", type:"frame", price:3500, icon:"🔥", description:"توهج ناري حول الصورة", style:"fire", active:true },
  { id:"frame-royal", name:"إطار ملكي", type:"frame", price:5000, icon:"👑", description:"إطار ملكي مميز", style:"royal", active:true },
  { id:"frame-glow", name:"إطار متوهج", type:"frame", price:4200, icon:"💫", description:"هالة مضيئة حول الصورة", style:"glow", active:true },
  { id:"entry-lightning", name:"دخول البرق", type:"entrance", price:3000, icon:"⚡", description:"تأثير برق عند دخول الغرفة", style:"lightning", active:true },
  { id:"entry-fire", name:"دخول النار", type:"entrance", price:3500, icon:"🔥", description:"دخول بتأثير اللهب", style:"fire", active:true },
  { id:"entry-roses", name:"دخول الورود", type:"entrance", price:2800, icon:"🌹", description:"ورود متحركة عند الدخول", style:"roses", active:true },
  { id:"entry-gold", name:"الهالة الذهبية", type:"entrance", price:6000, icon:"✨", description:"هالة ذهبية فاخرة", style:"gold", active:true },
  { id:"decor-vip", name:"شارة VIP", type:"decoration", price:1800, icon:"💎", description:"شارة مميزة بجانب الاسم", style:"vip", active:true },
  { id:"decor-royal", name:"لقب ملكي", type:"decoration", price:2500, icon:"♛", description:"لقب ملكي مميز", style:"royal", active:true },
  { id:"decor-neon", name:"اسم نيون", type:"decoration", price:2200, icon:"🌈", description:"لون متوهج للاسم", style:"neon", active:true }
];
const allowedTypes = new Set(["frame","entrance","decoration"]);
const cleanItem = item => ({
  id:String(item.id), name:String(item.name), type:item.type, price:Number(item.price),
  icon:String(item.icon || "✨"), description:String(item.description || ""),
  style:String(item.style || "default"), active:item.active !== false
});
async function catalog() {
  const doc=await AppSettings.findById("global").lean();
  const rows=doc && doc.public && Array.isArray(doc.public.storeItems) ? doc.public.storeItems : DEFAULT_ITEMS;
  return rows.map(cleanItem);
}
async function ownerOnly(req,res,next) {
  try {
    const user=await User.findById(req.auth.sub).select("role status");
    if(!user || user.status!=="active" || user.role!=="owner") return res.status(403).json({ok:false,message:"إدارة المتجر للمالك فقط"});
    next();
  } catch(error){next(error);}
}
function validateItems(input) {
  if(!Array.isArray(input) || input.length>200) throw Object.assign(new Error("قائمة المتجر غير صالحة"),{status:400});
  const ids=new Set();
  return input.map(raw=>{
    const id=String(raw && raw.id || "").trim(), name=String(raw && raw.name || "").trim().slice(0,40);
    const type=String(raw && raw.type || ""), price=Math.floor(Number(raw && raw.price));
    if(!/^[A-Za-z0-9_-]{1,80}$/.test(id) || ids.has(id) || !name || !allowedTypes.has(type) || !Number.isSafeInteger(price) || price<1 || price>100000000)
      throw Object.assign(new Error("تحقق من معرّف واسم ونوع وسعر كل عنصر"),{status:400});
    ids.add(id);
    return {id,name,type,price,icon:String(raw.icon||"✨").slice(0,16),description:String(raw.description||"").slice(0,180),style:String(raw.style||"default").slice(0,40),active:raw.active!==false};
  });
}
router.get("/catalog",async(_req,res,next)=>{
  try{res.set("Cache-Control","no-store");return res.json({ok:true,items:(await catalog()).filter(x=>x.active)});}catch(e){next(e);}
});
router.get("/mine",async(req,res,next)=>{
  try{
    const [user,purchases]=await Promise.all([
      User.findById(req.auth.sub).select("cosmetics equippedCosmetics coins"),
      mongoose.connection.collection("storepurchases").find({userId:new mongoose.Types.ObjectId(req.auth.sub),status:"owned"}).sort({purchasedAt:-1}).toArray()
    ]);
    if(!user)return res.status(404).json({ok:false,message:"الحساب غير موجود"});
    return res.json({ok:true,coins:user.coins,inventory:purchases.map(p=>({itemId:p.itemId,type:p.type,purchasedAt:p.purchasedAt})),equipped:user.equippedCosmetics||{}});
  }catch(e){next(e);}
});
router.post("/purchase",async(req,res)=>{
  const itemId=String(req.body.itemId||"");
  const key=String(req.get("idempotency-key")||"");
  if(!/^[A-Za-z0-9_-]{16,100}$/.test(key))return res.status(400).json({ok:false,message:"معرّف عملية الشراء مطلوب"});
  const item=(await catalog()).find(x=>x.id===itemId&&x.active);
  if(!item)return res.status(404).json({ok:false,message:"العنصر غير متاح حالياً"});
  const hash=crypto.createHash("sha256").update(JSON.stringify({action:"store_purchase",userId:String(req.auth.sub),itemId,price:item.price})).digest("hex");
  const session=await mongoose.startSession();
  try{
    let result;
    await session.withTransaction(async()=>{
      const old=await mongoose.connection.collection("storepurchases").findOne({idempotencyKey:key},{session});
      if(old){
        if(String(old.userId)!==String(req.auth.sub)||old.itemId!==itemId||old.requestHash!==hash)throw Object.assign(new Error("معرّف العملية مستخدم لطلب مختلف"),{status:409});
        const user=await User.findById(req.auth.sub).session(session).select("coins");
        result={coins:user.coins,repeated:true};return;
      }
      const user=await User.findOneAndUpdate({_id:req.auth.sub,status:"active",coins:{$gte:item.price}},{$inc:{coins:-item.price}},{new:true,session,projection:{coins:1,uid:1,username:1,displayName:1}});
      if(!user)throw Object.assign(new Error("رصيدك غير كافٍ أو الحساب غير نشط"),{status:409});
      const now=new Date();
      await Wallet.updateOne({userId:user._id},{$set:{balance:user.coins}},{upsert:true,session});
      await WalletTransaction.create([{
        from:user._id,to:user._id,actorUserId:user._id,targetUserId:user._id,
        actorName:user.displayName||user.username||"",targetName:user.displayName||user.username||"",
        beforeBalance:user.coins+item.price,afterBalance:user.coins,amount:item.price,
        type:"store_purchase",description:"شراء من المتجر: "+item.name,
        idempotencyKey:key,requestHash:hash
      }],{session});
      await mongoose.connection.collection("storepurchases").insertOne({
        userId:user._id,itemId:item.id,type:item.type,itemName:item.name,price:item.price,
        status:"owned",idempotencyKey:key,requestHash:hash,purchasedAt:now
      },{session});
      result={coins:user.coins,repeated:false};
    });
    const io=req.app.get("io");if(io)io.to("user:"+String(req.auth.sub)).emit("wallet:updated",{coins:result.coins});
    return res.json({ok:true,...result,item});
  }catch(e){return res.status(e.status||500).json({ok:false,message:e.status?e.message:"تعذر إتمام الشراء"});}
  finally{await session.endSession();}
});
router.post("/equip",async(req,res)=>{
  const itemId=String(req.body.itemId||"");
  try{
    const owned=await mongoose.connection.collection("storepurchases").findOne({userId:new mongoose.Types.ObjectId(req.auth.sub),itemId,status:"owned"});
    if(!owned)return res.status(403).json({ok:false,message:"يجب شراء العنصر أولاً"});
    const field=owned.type;
    await User.updateOne({_id:req.auth.sub},{$set:{["equippedCosmetics."+field]:itemId}});
    const user=await User.findById(req.auth.sub).select("equippedCosmetics");
    return res.json({ok:true,equipped:user.equippedCosmetics||{}});
  }catch(e){return res.status(500).json({ok:false,message:"تعذر تفعيل العنصر"});}
});
router.delete("/equip/:type",async(req,res)=>{
  if(!allowedTypes.has(req.params.type))return res.status(400).json({ok:false,message:"نوع العنصر غير صحيح"});
  try{
    await User.updateOne({_id:req.auth.sub},{$unset:{["equippedCosmetics."+req.params.type]:""}});
    const user=await User.findById(req.auth.sub).select("equippedCosmetics");
    return res.json({ok:true,equipped:user.equippedCosmetics||{}});
  }catch(e){return res.status(500).json({ok:false,message:"تعذر إزالة العنصر"});}
});
router.put("/owner/catalog",ownerOnly,async(req,res)=>{
  try{
    const items=validateItems(req.body.items);
    const doc=await AppSettings.findOneAndUpdate({_id:"global"},{$set:{"public.storeItems":items,updatedAt:new Date(),updatedBy:req.auth.sub},$inc:{revision:1}},{new:true,upsert:true,setDefaultsOnInsert:true}).lean();
    await AdminAuditLog.create({actorUserId:req.auth.sub,action:"store.catalog.updated",targetType:"store_catalog",targetId:"global",reason:"تحديث عناصر المتجر",metadata:{count:items.length}});
    const io=req.app.get("io");if(io)io.emit("store:catalog-updated",{revision:Number(doc.revision||0)});
    return res.json({ok:true,items,revision:Number(doc.revision||0)});
  }catch(e){return res.status(e.status||500).json({ok:false,message:e.status?e.message:"تعذر حفظ المتجر"});}
});
module.exports=router;
