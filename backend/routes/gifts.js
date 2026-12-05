const express = require("express");
const mongoose = require("mongoose");
const crypto = require("crypto");
const User = require("../models/User");
const Room = require("../models/Room");
const WalletTransaction = require("../models/WalletTransaction");
const Wallet = require("../models/Wallet");
const AgencyMembership = require("../models/AgencyMembership");
const AppSettings = require("../models/AppSettings");
const AdminAuditLog = require("../models/AdminAuditLog");
const requireAuth = require("../middleware/requireAuth");

const router = express.Router();

function requestFingerprint(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
router.use(requireAuth);

// Default catalog is used only to bootstrap a fresh installation. Thereafter MongoDB is authoritative.
const DEFAULT_GIFTS = [
  { id: "1", name: "وردة", price: 10, icon: "🌹", fx: "pop", category: "popular" },
  { id: "2", name: "قلب", price: 50, icon: "❤️", fx: "hearts", category: "popular" },
  { id: "3", name: "نجمة", price: 100, icon: "⭐", fx: "stars", category: "popular" },
  { id: "4", name: "تاج", price: 500, icon: "👑", fx: "confetti", category: "popular" },
  { id: "5", name: "سيارة", price: 1000, icon: "🏎️", fx: "royal", category: "special" },
  { id: "lucky-leaf", name: "ورقة الحظ", price: 10, icon: "🍀", fx: "pop", category: "lucky" },
  { id: "lucky-star", name: "نجمة الحظ", price: 50, icon: "🌟", fx: "stars", category: "lucky" },
  { id: "lucky-gem", name: "جوهرة الحظ", price: 100, icon: "💎", fx: "royal", category: "lucky" },
  { id: "lucky-crown", name: "تاج الحظ", price: 500, icon: "👑", fx: "confetti", category: "lucky" },
  { id: "lucky-treasure", name: "كنز الحظ", price: 1000, icon: "🎁", fx: "fireworks", category: "lucky" }
];
const ALLOWED_FX = new Set(["none", "pop", "hearts", "stars", "confetti", "rain", "fireworks", "royal"]);
const ALLOWED_CATEGORIES = new Set(["popular", "lucky", "special"]);

async function getGiftCatalog() {
  const doc = await AppSettings.findById("global").lean();
  const stored = doc && doc.public && Array.isArray(doc.public.gifts) ? doc.public.gifts : null;
  // An explicitly empty catalog means the owner removed every gift; defaults are only for first boot.
  return (stored !== null ? stored : DEFAULT_GIFTS).map(g => ({
    id: String(g.id), name: String(g.name), coins: Number(g.price || g.coins),
    emoji: String(g.icon || g.emoji || "🎁"), icon: String(g.icon || g.emoji || "🎁"),
    price: Number(g.price || g.coins), fx: ALLOWED_FX.has(g.fx) ? g.fx : "pop",
    category: ALLOWED_CATEGORIES.has(g.category) ? g.category : "popular",
    ...(typeof g.img === "string" ? { img: g.img } : {}),
    ...(typeof g.video === "string" ? { video: g.video } : {}),
    ...(typeof g.audio === "string" ? { audio: g.audio } : {})
  }));
}

async function ownerOnly(req, res, next) {
  try {
    const user = await User.findById(req.auth.sub).select("role status");
    if (!user || user.status !== "active" || user.role !== "owner") {
      return res.status(403).json({ ok: false, message: "هذا الإجراء متاح لمالك التطبيق فقط" });
    }
    return next();
  } catch (error) { return next(error); }
}

function validateGiftCatalog(input) {
  if (!Array.isArray(input) || input.length > 200) throw Object.assign(new Error("قائمة الهدايا غير صالحة"), { status: 400 });
  const seen = new Set();
  const gifts = input.map(raw => {
    const id = String(raw && raw.id || "").trim();
    const name = String(raw && raw.name || "").trim().slice(0, 30);
    const icon = String(raw && (raw.icon || raw.emoji) || "🎁").trim().slice(0, 16);
    const price = Math.floor(Number(raw && (raw.price || raw.coins)));
    const category = String(raw && raw.category || "popular");
    const fx = String(raw && raw.fx || "pop");
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id) || seen.has(id) || !name || !Number.isSafeInteger(price) || price < 1 || price > 100000000 || !ALLOWED_CATEGORIES.has(category) || !ALLOWED_FX.has(fx)) {
      throw Object.assign(new Error("تأكد من معرّف واسم وسعر وقسم وتأثير كل هدية"), { status: 400 });
    }
    seen.add(id);
    const gift = { id, name, icon, price, category, fx };
    for (const field of ["img", "video", "audio"]) {
      if (typeof raw[field] === "string" && raw[field]) {
        const max = field === "video" ? 2100000 : field === "audio" ? 750000 : 500000;
        if (!raw[field].startsWith("data:") || Buffer.byteLength(raw[field], "utf8") > max) {
          throw Object.assign(new Error("حجم أو صيغة وسائط الهدية غير مسموح بها"), { status: 413 });
        }
        gift[field] = raw[field];
      }
    }
    return gift;
  });
  if (Buffer.byteLength(JSON.stringify(gifts), "utf8") > 4_000_000) {
    throw Object.assign(new Error("إجمالي حجم الهدايا والوسائط أكبر من الحد المسموح"), { status: 413 });
  }
  return gifts;
}

router.get("/catalog", async (_req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    return res.json({ ok: true, gifts: await getGiftCatalog() });
  } catch (error) { return next(error); }
});

router.put("/owner/catalog", ownerOnly, async (req, res, next) => {
  try {
    const gifts = validateGiftCatalog(req.body && req.body.gifts);
    const doc = await AppSettings.findOneAndUpdate(
      { _id: "global" },
      { $set: { "public.gifts": gifts, updatedAt: new Date(), updatedBy: req.auth.sub }, $inc: { revision: 1 } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    ).lean();
    await AdminAuditLog.create({
      actorUserId: req.auth.sub, action: "gifts.catalog.updated",
      targetType: "gift_catalog", targetId: "global", reason: "تحديث كتالوج الهدايا",
      metadata: { count: gifts.length, revision: Number(doc.revision || 0) }
    });
    const payload = { gifts, revision: Number(doc.revision || 0), updatedAt: doc.updatedAt || new Date() };
    const io = req.app.get("io");
    if (io) io.emit("gifts:catalog-updated", payload);
    return res.json({ ok: true, ...payload });
  } catch (error) { return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر حفظ الهدايا" }); }
});

router.post("/send", async (req, res) => {
  const giftCatalog = await getGiftCatalog();
  const gift = giftCatalog.find(item => item.id === String(req.body.giftId || ""));
  const recipientUid = Number(req.body.recipientUid);
  const roomCode = Number(req.body.roomCode);
  const quantity = Number(req.body.quantity == null ? 1 : req.body.quantity);
  const totalAmount = gift ? gift.coins * quantity : 0;
  const key = String(req.get("idempotency-key") || "");
  const requestHash = requestFingerprint({ action: "gift", senderId: String(req.auth.sub), recipientUid, roomCode, giftId: gift && gift.id, quantity, coins: totalAmount });
  if (!gift) return res.status(400).json({ ok: false, message: "الهدية غير معروفة" });
  if (!Number.isSafeInteger(recipientUid) || recipientUid < 100000) {
    return res.status(400).json({ ok: false, message: "رقم المستلم غير صحيح" });
  }
  if (!Number.isSafeInteger(roomCode)) return res.status(400).json({ ok: false, message: "رقم الغرفة مطلوب" });
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 499) return res.status(400).json({ ok: false, message: "كمية الهدية غير صحيحة" });
  if (!/^[A-Za-z0-9_-]{16,100}$/.test(key)) {
    return res.status(400).json({ ok: false, message: "معرّف العملية مطلوب" });
  }

  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const existing = await WalletTransaction.findOne({ idempotencyKey: key }).session(session);
      if (existing) {
        const recipientForReplay = await User.findOne({ uid: recipientUid }).session(session).select("_id");
        if (String(existing.from) !== req.auth.sub || String(existing.to) !== String(recipientForReplay?._id || "") ||
            existing.amount !== totalAmount || existing.type !== "gift" || existing.description !== (quantity > 1 ? gift.name + " ×" + quantity : gift.name) || (existing.requestHash && existing.requestHash !== requestHash)) {
          throw Object.assign(new Error("معرّف العملية مستخدم لطلب مختلف"), { status: 409 });
        }
        const sender = await User.findById(req.auth.sub).session(session).select("coins");
        if (!sender) throw Object.assign(new Error("الحساب غير موجود"), { status: 404 });
        result = { coins: sender.coins, transactionId: String(existing._id), repeated: true };
        return;
      }

      const recipient = await User.findOne({ uid: recipientUid, status: "active" }).session(session).select("_id uid displayName username");
      if (!recipient) throw Object.assign(new Error("المستلم غير موجود"), { status: 404 });
      const selfGift = String(recipient._id) === String(req.auth.sub);
      const room = await Room.findOne({ roomCode, status: "open", members: { $all: [req.auth.sub, recipient._id] } }).session(session).select("_id");
      if (!room) throw Object.assign(new Error("يجب أن تكون أنت والمستلم داخل الغرفة"), { status: 403 });

      const sender = await User.findOneAndUpdate(
        { _id: req.auth.sub, status: "active", coins: { $gte: totalAmount } },
        { $inc: { coins: -totalAmount } },
        { new: true, session, projection: { coins: 1, username: 1, displayName: 1, uid: 1 } }
      );
      if (!sender) throw Object.assign(new Error("رصيدك غير كافٍ"), { status: 409 });
      const recipientAfter = selfGift
        ? sender
        : await User.findOneAndUpdate({ _id: recipient._id }, { $inc: { coins: totalAmount } }, { new: true, session, projection: { coins: 1 } });
      await Wallet.updateOne({ userId: sender._id }, { $set: { balance: sender.coins } }, { upsert: true, session });
      if (!selfGift) await Wallet.updateOne({ userId: recipient._id }, { $set: { balance: recipientAfter.coins } }, { upsert: true, session });
      const [tx] = await WalletTransaction.create([{
        from: req.auth.sub, to: recipient._id, actorUserId: req.auth.sub, targetUserId: recipient._id, actorName: sender.displayName || sender.username || "", targetName: recipient.displayName || recipient.username || "", beforeBalance: selfGift ? Number(sender.coins) + totalAmount : Number(recipientAfter.coins) - totalAmount, afterBalance: Number(recipientAfter.coins), amount: totalAmount, type: "gift",
        description: quantity > 1 ? gift.name + " ×" + quantity : gift.name, idempotencyKey: key, requestHash
      }], { session });
      result = { coins: sender.coins, recipientCoins: Number(recipientAfter.coins), recipientId: String(recipient._id), transactionId: String(tx._id), repeated: false, selfGift, totalAmount, quantity, senderUid: Number(sender.uid) || null, senderName: sender.displayName || sender.username || "", recipientUid: Number(recipient.uid) || recipientUid, recipientName: recipient.displayName || recipient.username || "" };
    });
    if (result && !result.repeated) {
      const io = req.app.get("io");
      if (io) {
        const recipient = result.selfGift
          ? await User.findById(req.auth.sub).select("_id uid displayName username").lean()
          : await User.findOne({ uid: recipientUid }).select("_id uid displayName username").lean();
        if (recipient) {
          const giftPayload = {
            roomCode, senderUid: result.senderUid, senderName: result.senderName,
            recipientUid: Number(recipient.uid) || recipientUid,
            recipientName: recipient.displayName || recipient.username || "",
            giftId: gift.id, giftName: gift.name, quantity, amount: totalAmount,
            selfGift: Boolean(result.selfGift), transactionId: result.transactionId,
            createdAt: new Date().toISOString()
          };
          io.to("room:" + roomCode).emit("room:gift-sent", giftPayload);
          // The committed wallet balances reach every authenticated session immediately.
          io.to("user:" + String(req.auth.sub)).emit("wallet:updated", {
            uid: Number(result.senderUid) || Number(req.auth.uid), coins: Number(result.coins)
          });
          io.to("user:" + String(recipient._id)).emit("wallet:updated", {
            uid: Number(recipient.uid) || recipientUid, coins: Number(result.recipientCoins)
          });
          io.to("user:" + String(recipient._id)).emit("gift:received", giftPayload);
          const hostMemberships = await AgencyMembership.find({
            userId: recipient._id, memberType: "host", status: "active"
          }).select("agencyId userId").lean();
          for (const membership of hostMemberships) {
            const managers = await AgencyMembership.find({
              agencyId: membership.agencyId, memberType: "manager", status: "active"
            }).select("userId").lean();
            const notifyIds = new Set([String(membership.userId), String(req.auth.sub), ...managers.map(item => String(item.userId))]);
            const payload = {
              agencyId: String(membership.agencyId), recipientUid,
              senderUid: Number(req.auth.uid) || null, giftId: gift.id,
              giftName: gift.name, amount: totalAmount, quantity, roomCode,
              selfGift: Boolean(result.selfGift), transactionId: result.transactionId,
              createdAt: new Date().toISOString()
            };
            for (const userId of notifyIds) io.to("user:" + userId).emit("agency:gifts-updated", payload);
          }
        }
      }
    }
    return res.status(200).json({ ok: true, gift, recipientUid, roomCode, ...result });
  } catch (error) {
    // Two concurrent retries can both pass the initial lookup. The unique
    // idempotency index lets only one transaction commit; recover the winner.
    if (error && error.code === 11000) {
      try {
        const [existing, sender, recipient] = await Promise.all([
          WalletTransaction.findOne({ idempotencyKey: key }).lean(),
          User.findById(req.auth.sub).select("coins").lean(),
          User.findOne({ uid: recipientUid }).select("_id").lean()
        ]);
        if (existing && sender && recipient &&
            String(existing.from) === String(req.auth.sub) &&
            String(existing.to) === String(recipient._id) &&
            existing.amount === totalAmount && existing.type === "gift" &&
            existing.description === (quantity > 1 ? gift.name + " ×" + quantity : gift.name) &&
            (!existing.requestHash || existing.requestHash === requestHash)) {
          return res.status(200).json({
            ok: true, gift, recipientUid, roomCode, coins: sender.coins,
            transactionId: String(existing._id), repeated: true, totalAmount, quantity
          });
        }
        return res.status(409).json({ ok: false, message: "معرّف العملية مستخدم لطلب مختلف" });
      } catch (_recoveryError) {
        return res.status(503).json({ ok: false, message: "تعذر تأكيد نتيجة الهدية؛ أعد المحاولة بنفس المعرّف" });
      }
    }
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر إرسال الهدية" });
  } finally { await session.endSession(); }
});

module.exports = router;
