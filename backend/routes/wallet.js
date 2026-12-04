const express = require("express");
const rateLimit = require("express-rate-limit");
const mongoose = require("mongoose");
const crypto = require("crypto");
function requestFingerprint(value) { return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex"); }
const User = require("../models/User");
const Room = require("../models/Room");
const GameRound = require("../models/GameRound");
const RoomPresence = require("../models/RoomPresence");
const Wallet = require("../models/Wallet");
const WalletTransaction = require("../models/WalletTransaction");
const requireAuth = require("../middleware/requireAuth");

const router = express.Router();
router.use(requireAuth);
// Apply the wallet limit per authenticated account, not per shared mobile-network IP.
// The previous IP-wide 40/minute limit was exhausted by normal wallet refreshes.
router.use(rateLimit({
  windowMs: 60_000,
  limit: 240,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(req.auth.sub)
}));

router.get("/", async (req, res, next) => {
  try {
    // Wallet balances are live account data; never let browsers or WebViews
    // reuse an ETag/304 response without the JSON balance payload.
    res.set({
      "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
      "Pragma": "no-cache",
      "Expires": "0"
    });
    // Express can still emit 304 from If-None-Match even with no-store.
    // Wallet reads must always return the current JSON balance.
    delete req.headers["if-none-match"];
    delete req.headers["if-modified-since"];
    const user = await User.findById(req.auth.sub).select("uid coins");
    if (!user) return res.status(404).json({ ok: false, message: "الحساب غير موجود" });
    await Wallet.updateOne(
      { userId: user._id },
      { $set: { balance: user.coins } },
      { upsert: true }
    );
    return res.json({ ok: true, uid: user.uid, coins: user.coins });
  } catch (error) { return next(error); }
});

router.get("/transactions", async (req, res, next) => {
  try {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const userId = new mongoose.Types.ObjectId(req.auth.sub);
    const [rows, legacyRows] = await Promise.all([
      WalletTransaction.find({
        $or: [{ from: userId }, { to: userId }]
      }).sort({ createdAt: -1 }).limit(limit).lean(),
      // Read the old ledger collection too: preserve transaction history created
      // before the wallet API switched to WalletTransaction.
      mongoose.connection.collection("ledgers")
        .find({ userId, status: "posted" })
        .sort({ createdAt: -1 }).limit(limit).toArray()
    ]);
    const current = rows.map(row => ({
      id: String(row._id), type: row.type, amount: row.amount,
      direction: String(row.to) === req.auth.sub ? "in" : "out",
      description: row.description, createdAt: row.createdAt
    }));
    const legacy = legacyRows.map(row => ({
      id: "legacy:" + String(row._id),
      type: row.type,
      amount: row.amount,
      direction: row.direction === "credit" ? "in" : "out",
      description: row.metadata && row.metadata.action === "new_account_registration"
        ? "مكافأة التسجيل" : String(row.type || "حركة رصيد"),
      createdAt: row.createdAt
    }));
    const transactions = current.concat(legacy)
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
      .slice(0, limit);
    return res.json({ ok: true, transactions });
  } catch (error) { return next(error); }
});

router.post("/transfer", async (req, res, next) => {
  const amount = Number(req.body.amount);
  const targetUid = Number(req.body.targetUid);
  const type = req.body.type === "gift" ? "gift" : "transfer";
  const description = String(req.body.description || (type === "gift" ? "إرسال هدية" : "تحويل عملات")).slice(0, 160);
  const key = String(req.get("idempotency-key") || "");
  const requestHash = requestFingerprint({ action: "wallet_transfer", actorId: String(req.auth.sub), targetUid, amount, type, description });
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000000000) {
    return res.status(400).json({ ok: false, message: "قيمة العملات غير صحيحة" });
  }
  if (!Number.isSafeInteger(targetUid) || targetUid < 100000) {
    return res.status(400).json({ ok: false, message: "رقم ID المستلم غير صحيح" });
  }
  if (!/^[A-Za-z0-9_-]{16,100}$/.test(key)) {
    return res.status(400).json({ ok: false, message: "معرّف العملية مطلوب" });
  }

  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const existing = await WalletTransaction.findOne({ idempotencyKey: key }).session(session);
      if (existing) {
        if (String(existing.from) !== req.auth.sub ||
            String(existing.to) !== String((await User.findOne({ uid: targetUid }).session(session).select("_id"))?._id || "") ||
            existing.amount !== amount || existing.type !== type || existing.description !== description || (existing.requestHash && existing.requestHash !== requestHash)) {
          throw Object.assign(new Error("مفتاح العملية مستخدم لطلب مختلف"), { status: 409 });
        }
        const sender = await User.findById(req.auth.sub).session(session).select("coins uid");
        if (!sender) throw Object.assign(new Error("الحساب غير موجود"), { status: 404 });
        result = { coins: sender.coins, transactionId: String(existing._id), repeated: true };
        return;
      }
      const recipient = await User.findOne({ uid: targetUid, status: "active" }).session(session).select("_id uid username displayName");
      if (!recipient) throw Object.assign(new Error("المستلم غير موجود أو موقوف"), { status: 404 });
      if (String(recipient._id) === req.auth.sub) throw Object.assign(new Error("لا يمكنك التحويل إلى نفسك"), { status: 400 });
      const sender = await User.findOneAndUpdate(
        { _id: req.auth.sub, status: "active", coins: { $gte: amount } },
        { $inc: { coins: -amount } },
        { new: true, session, projection: { coins: 1, uid: 1, username: 1, displayName: 1 } }
      );
      if (!sender) throw Object.assign(new Error("رصيدك غير كافٍ أو الحساب غير نشط"), { status: 409 });
      const recipientAfter = await User.findOneAndUpdate({ _id: recipient._id }, { $inc: { coins: amount } }, { new: true, session, projection: { coins: 1, username: 1, displayName: 1 } });
      await Wallet.updateOne({ userId: sender._id }, { $set: { balance: sender.coins } }, { upsert: true, session });
      await Wallet.updateOne({ userId: recipient._id }, { $set: { balance: recipientAfter.coins } }, { upsert: true, session });
      const [tx] = await WalletTransaction.create([{
        from: sender._id, to: recipient._id, actorUserId: sender._id, targetUserId: recipient._id, actorName: sender.displayName || sender.username || "", targetName: recipient.displayName || recipient.username || "", beforeBalance: Number(recipientAfter.coins) - amount, afterBalance: Number(recipientAfter.coins), amount, type, description, idempotencyKey: key, requestHash
      }], { session });
      result = { coins: sender.coins, transactionId: String(tx._id), repeated: false };
    });
    return res.json({ ok: true, ...result });
  } catch (error) {
    if (error && error.code === 11000) {
      try {
        const [existing, sender, recipient] = await Promise.all([
          WalletTransaction.findOne({ idempotencyKey: key }).lean(),
          User.findById(req.auth.sub).select("coins").lean(),
          User.findOne({ uid: targetUid }).select("_id").lean()
        ]);
        if (existing && sender && recipient && String(existing.from) === String(req.auth.sub) &&
            String(existing.to) === String(recipient._id) && existing.amount === amount &&
            existing.type === type && existing.description === description &&
            (!existing.requestHash || existing.requestHash === requestHash)) {
          return res.json({ ok: true, coins: sender.coins, transactionId: String(existing._id), repeated: true });
        }
        return res.status(409).json({ ok: false, message: "مفتاح العملية مستخدم لطلب مختلف" });
      } catch (_) {
        return res.status(503).json({ ok: false, message: "تعذر تأكيد نتيجة التحويل؛ أعد المحاولة بنفس المعرّف" });
      }
    }
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تنفيذ التحويل" });
  } finally { await session.endSession(); }
});



// Owner/admin credits are committed to the canonical User balance and ledger in one transaction.
router.post("/admin/credit", async (req, res) => {
  const amount = Number(req.body.amount);
  const targetUid = Number(req.body.targetUid);
  const description = String(req.body.description || "شحن من الإدارة").slice(0, 160);
  const key = String(req.get("idempotency-key") || "");
  const requestHash = requestFingerprint({ action: "admin_credit", actorId: String(req.auth.sub), targetUid, amount, description });
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000000000) {
    return res.status(400).json({ ok: false, message: "قيمة العملات غير صحيحة" });
  }
  if (!Number.isSafeInteger(targetUid) || targetUid < 100000) {
    return res.status(400).json({ ok: false, message: "رقم ID المستخدم غير صحيح" });
  }
  if (!/^[A-Za-z0-9_-]{16,100}$/.test(key)) {
    return res.status(400).json({ ok: false, message: "معرّف عملية الشحن مطلوب" });
  }

  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const admin = await User.findById(req.auth.sub).session(session).select("role status username displayName");
      if (!admin || admin.status !== "active" || !["owner", "admin"].includes(admin.role)) {
        throw Object.assign(new Error("صلاحية الشحن للإدارة فقط"), { status: 403 });
      }
      const target = await User.findOne({ uid: targetUid, status: "active" }).session(session).select("_id uid coins username displayName");
      if (!target) throw Object.assign(new Error("المستخدم غير موجود أو موقوف"), { status: 404 });
      if (target.role === "owner") throw Object.assign(new Error("لا يمكن خصم عملات من مالك التطبيق"), { status: 403 });

      const existing = await WalletTransaction.findOne({ idempotencyKey: key }).session(session);
      if (existing) {
        if (String(existing.from || "") !== String(admin._id) ||
            String(existing.to || "") !== String(target._id) ||
            existing.amount !== amount || existing.type !== "admin_adjustment" || existing.description !== description || (existing.requestHash && existing.requestHash !== requestHash)) {
          throw Object.assign(new Error("معرّف العملية مستخدم لشحنة مختلفة"), { status: 409 });
        }
        result = { coins: target.coins, transactionId: String(existing._id), repeated: true };
        return;
      }

      const updated = await User.findOneAndUpdate(
        { _id: target._id, status: "active" },
        { $inc: { coins: amount } },
        { new: true, session, projection: { uid: 1, username: 1, displayName: 1, coins: 1 } }
      );
      if (!updated) throw Object.assign(new Error("تعذر تحديث رصيد المستخدم"), { status: 409 });
      await Wallet.updateOne(
        { userId: updated._id },
        { $set: { balance: updated.coins } },
        { upsert: true, session }
      );
      const [tx] = await WalletTransaction.create([{
        from: admin._id, to: updated._id, actorUserId: admin._id, targetUserId: updated._id, actorName: admin.displayName || admin.username || "", targetName: updated.displayName || updated.username || "", beforeBalance: Number(target.coins), afterBalance: Number(updated.coins), amount,
        type: "admin_adjustment",
        description,
        idempotencyKey: key,
        requestHash
      }], { session });
      result = { uid: updated.uid, coins: updated.coins, transactionId: String(tx._id), repeated: false };
    });
    return res.json({ ok: true, ...result });
  } catch (error) {
    if (error && error.code === 11000) {
      try {
        const [existing, admin, target] = await Promise.all([
          WalletTransaction.findOne({ idempotencyKey: key }).lean(),
          User.findById(req.auth.sub).select("_id role status").lean(),
          User.findOne({ uid: targetUid }).select("_id uid coins").lean()
        ]);
        if (existing && admin && target && admin.status === "active" && ["owner", "admin"].includes(admin.role) &&
            String(existing.from) === String(admin._id) && String(existing.to) === String(target._id) &&
            existing.amount === amount && existing.type === "admin_adjustment" && existing.description === description &&
            (!existing.requestHash || existing.requestHash === requestHash)) {
          return res.json({ ok: true, uid: target.uid, coins: target.coins, transactionId: String(existing._id), repeated: true });
        }
        return res.status(409).json({ ok: false, message: "معرّف العملية مستخدم لشحنة مختلفة" });
      } catch (_) { return res.status(503).json({ ok: false, message: "تعذر تأكيد نتيجة الشحن؛ أعد المحاولة بنفس المعرّف" }); }
    }
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تنفيذ شحن الإدارة" });
  } finally {
    await session.endSession();
  }
});


// Owner-only debits require a positive amount, an explicit reason and an
// idempotency key. The user balance and audit ledger commit atomically.
router.post("/admin/debit", async (req, res) => {
  const amount = Number(req.body.amount);
  const targetUid = Number(req.body.targetUid);
  const description = String(req.body.description || "").trim().slice(0, 160);
  const key = String(req.get("idempotency-key") || "");
  const requestHash = requestFingerprint({ action: "admin_debit", actorId: String(req.auth.sub), targetUid, amount, description });
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000000000) {
    return res.status(400).json({ ok: false, message: "قيمة الخصم غير صحيحة" });
  }
  if (!Number.isSafeInteger(targetUid) || targetUid < 100000) {
    return res.status(400).json({ ok: false, message: "رقم ID المستخدم غير صحيح" });
  }
  if (!description) {
    return res.status(400).json({ ok: false, message: "سبب الخصم مطلوب" });
  }
  if (!/^[A-Za-z0-9_-]{16,100}$/.test(key)) {
    return res.status(400).json({ ok: false, message: "معرّف عملية الخصم مطلوب" });
  }

  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const admin = await User.findById(req.auth.sub).session(session).select("role status username displayName");
      if (!admin || admin.status !== "active" || !["owner", "admin"].includes(admin.role)) {
        throw Object.assign(new Error("صلاحية الخصم للإدارة فقط"), { status: 403 });
      }
      // Owner can adjust any registered account, including legacy or currently
      // suspended accounts; only the primary owner account is protected.
      const target = await User.findOne({ uid: targetUid })
        .session(session).select("_id uid coins username displayName role");
      if (!target) throw Object.assign(new Error("المستخدم غير موجود"), { status: 404 });

      const existing = await WalletTransaction.findOne({ idempotencyKey: key }).session(session);
      if (existing) {
        if (String(existing.from || "") !== String(admin._id) ||
            String(existing.to || "") !== String(target._id) ||
            existing.amount !== amount || existing.type !== "admin_deduction" ||
            existing.description !== description || (existing.requestHash && existing.requestHash !== requestHash)) {
          throw Object.assign(new Error("معرّف العملية مستخدم لخصم مختلف"), { status: 409 });
        }
        const current = await User.findById(target._id).session(session).select("uid coins");
        result = { uid: current.uid, coins: current.coins, transactionId: String(existing._id), repeated: true };
        return;
      }

      const updated = await User.findOneAndUpdate(
        { _id: target._id, coins: { $gte: amount } },
        { $inc: { coins: -amount } },
        { new: true, session, projection: { uid: 1, coins: 1 } }
      );
      if (!updated) throw Object.assign(new Error("رصيد المستخدم غير كافٍ"), { status: 409 });
      await Wallet.updateOne(
        { userId: updated._id },
        { $set: { balance: updated.coins } },
        { upsert: true, session }
      );
      const [tx] = await WalletTransaction.create([{
        from: admin._id, to: updated._id, actorUserId: admin._id, targetUserId: updated._id, actorName: admin.displayName || admin.username || "", targetName: updated.displayName || updated.username || "", beforeBalance: Number(target.coins), afterBalance: Number(updated.coins), amount,
        type: "admin_deduction",
        description,
        idempotencyKey: key,
        requestHash
      }], { session });
      result = { uid: updated.uid, coins: updated.coins, transactionId: String(tx._id), repeated: false };
    });
    return res.json({ ok: true, ...result });
  } catch (error) {
    if (error && error.code === 11000) {
      try {
        const [existing, admin, target] = await Promise.all([
          WalletTransaction.findOne({ idempotencyKey: key }).lean(),
          User.findById(req.auth.sub).select("_id role status").lean(),
          User.findOne({ uid: targetUid }).select("_id uid coins").lean()
        ]);
        if (existing && admin && target && admin.status === "active" && ["owner", "admin"].includes(admin.role) &&
            String(existing.from) === String(admin._id) && String(existing.to) === String(target._id) &&
            existing.amount === amount && existing.type === "admin_deduction" && existing.description === description &&
            (!existing.requestHash || existing.requestHash === requestHash)) {
          return res.json({ ok: true, uid: target.uid, coins: target.coins, transactionId: String(existing._id), repeated: true });
        }
        return res.status(409).json({ ok: false, message: "معرّف العملية مستخدم لخصم مختلف" });
      } catch (_) { return res.status(503).json({ ok: false, message: "تعذر تأكيد نتيجة الخصم؛ أعد المحاولة بنفس المعرّف" }); }
    }
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تنفيذ الخصم" });
  } finally {
    await session.endSession();
  }
});


// Owner/admin credit or debit by immutable numeric user ID only.
// Owner-only immutable financial ledger for all wallet transactions.
// Owner dashboard financial aggregates are computed from server-side records.
router.get("/admin/overview", async (req, res) => {
  try {
    const owner = await User.findById(req.auth.sub).select("role status").lean();
    if (!owner || owner.status !== "active" || owner.role !== "owner") {
      return res.status(403).json({ ok: false, message: "إحصائيات المالك متاحة لمالك التطبيق فقط" });
    }
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const now = new Date();
    const staleSince = new Date(Date.now() - 10 * 60 * 1000);
    const [users, newUsers24h, activeUsers5m, openRooms, activeRounds, staleRounds10m, roundStats, games24h, livePresence, coins, grouped, recent, health] = await Promise.all([
      User.countDocuments({}),
      User.countDocuments({ createdAt: { $gte: since } }),
      User.countDocuments({ lastLoginAt: { $gte: new Date(Date.now() - 5 * 60 * 1000) }, status: "active" }),
      Room.countDocuments({ status: "open" }),
      GameRound.countDocuments({ status: "accepted" }),
      GameRound.countDocuments({ status: "accepted", createdAt: { $lt: staleSince } }),
      GameRound.aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: "$status", count: { $sum: 1 }, bet: { $sum: "$bet" }, payout: { $sum: "$payout" } } }]),
      GameRound.aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: "$gameId", rounds: { $sum: 1 }, bet: { $sum: "$bet" }, payout: { $sum: "$payout" }, pending: { $sum: { $cond: [{ $eq: ["$status", "accepted"] }, 1, 0] } } } }, { $sort: { rounds: -1, _id: 1 } }]),
      RoomPresence.aggregate([{ $match: { expiresAt: { $gt: now } } }, { $group: { _id: null, connections: { $sum: 1 }, users: { $addToSet: "$userId" }, rooms: { $addToSet: "$roomCode" } } }, { $project: { _id: 0, connections: 1, uniqueUsers: { $size: "$users" }, activeRooms: { $size: "$rooms" } } }]),
      User.aggregate([{ $group: { _id: null, total: { $sum: { $ifNull: ["$coins", 0] } } } }]),
      WalletTransaction.aggregate([{ $group: { _id: "$type", count: { $sum: 1 }, amount: { $sum: "$amount" } } }]),
      WalletTransaction.find().sort({ createdAt: -1, _id: -1 }).limit(5).select("type amount createdAt").lean(),
      Promise.resolve({ database: mongoose.connection.readyState === 1 ? "connected" : "disconnected", uptimeSeconds: Math.floor(process.uptime()) })
    ]);
    const byType = {};
    for (const row of grouped) byType[row._id] = { count: row.count, amount: row.amount };
    const presence = livePresence[0] || { connections: 0, uniqueUsers: 0, activeRooms: 0 };
    return res.json({ ok: true, users, newUsers24h, activeUsers5m, openRooms, activeRounds, staleRounds10m, liveRoomUsers: presence.uniqueUsers, liveRoomConnections: presence.connections, livePresenceRooms: presence.activeRooms, games24h: games24h.map(row => ({ gameId: row._id, rounds: row.rounds, bet: row.bet, payout: row.payout, pending: row.pending })), rounds24h: roundStats, totalCoins: Number(coins[0] && coins[0].total) || 0, byType, recent, server: health });
  } catch (error) {
    return res.status(500).json({ ok: false, message: "تعذر تحميل إحصائيات لوحة المالك" });
  }
});

router.get("/admin/transactions", async (req, res) => {
  try {
    const owner = await User.findById(req.auth.sub).select("role status").lean();
    if (!owner || owner.status !== "active" || owner.role !== "owner") {
      return res.status(403).json({ ok: false, message: "سجل الحركات المالية متاح لمالك التطبيق فقط" });
    }
    const page = Math.max(1, Math.min(100000, Number.parseInt(req.query.page, 10) || 1));
    const limit = Math.max(1, Math.min(100, Number.parseInt(req.query.limit, 10) || 30));
    const filter = {};
    const type = String(req.query.type || "");
    if (["admin_adjustment", "admin_deduction", "transfer", "gift", "game_bet", "game_reward", "agency_charge"].includes(type)) filter.type = type;
    const uid = Number(req.query.uid);
    if (req.query.uid && Number.isSafeInteger(uid) && uid > 0) {
      const target = await User.findOne({ uid }).select("_id").lean();
      filter.$or = target
        ? [{ targetUserId: target._id }, { to: target._id }, { from: target._id }]
        : [{ targetUserId: null, to: null, from: null, _id: null }];
    }
    const [total, rows] = await Promise.all([
      WalletTransaction.countDocuments(filter),
      WalletTransaction.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit)
        .populate("actorUserId", "uid username displayName")
        .populate("targetUserId", "uid username displayName")
        .populate("from", "uid username displayName")
        .populate("to", "uid username displayName")
        .lean()
    ]);
    const person = value => value && typeof value === "object" ? {
      uid: value.uid || null, username: value.username || "", displayName: value.displayName || ""
    } : null;
    return res.json({ ok: true, total, page, limit, transactions: rows.map(row => {
      const actor = person(row.actorUserId) || (["admin_adjustment", "admin_deduction"].includes(row.type) ? person(row.from) : person(row.from));
      const target = person(row.targetUserId) || person(row.to);
      return {
        id: String(row._id), type: row.type, amount: row.amount, description: row.description || "",
        actor: actor || (row.actorName ? { displayName: row.actorName } : null),
        target: target || (row.targetName ? { displayName: row.targetName } : null),
        beforeBalance: Number.isSafeInteger(row.beforeBalance) ? row.beforeBalance : null,
        afterBalance: Number.isSafeInteger(row.afterBalance) ? row.afterBalance : null,
        createdAt: row.createdAt || null
      };
    }) });
  } catch (error) {
    return res.status(500).json({ ok: false, message: "تعذر تحميل السجل المالي" });
  }
});

router.post("/admin/adjust", async (req, res) => {
  const targetUid = Number(req.body.targetUid);
  const signedAmount = Number(req.body.amount);
  const description = String(req.body.description || (signedAmount < 0 ? "خصم من الإدارة" : "شحن من الإدارة")).trim().slice(0, 160);
  const key = String(req.get("idempotency-key") || "");
  if (!Number.isSafeInteger(targetUid) || targetUid < 100000) return res.status(400).json({ ok: false, message: "رقم ID المستخدم غير صحيح" });
  if (!Number.isSafeInteger(signedAmount) || signedAmount === 0 || Math.abs(signedAmount) > 1000000000) return res.status(400).json({ ok: false, message: "العدد يجب أن يكون صحيحًا وغير صفر" });
  if (!/^[A-Za-z0-9_-]{16,100}$/.test(key)) return res.status(400).json({ ok: false, message: "معرّف العملية مطلوب" });
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const admin = await User.findById(req.auth.sub).session(session).select("role status username displayName");
      if (!admin || admin.status !== "active" || !["owner", "admin"].includes(admin.role)) throw Object.assign(new Error("صلاحية التعديل للإدارة فقط"), { status: 403 });
      const target = await User.findOne({ uid: targetUid, status: "active" }).session(session).select("_id uid coins username displayName");
      if (!target) throw Object.assign(new Error("رقم ID غير موجود أو الحساب موقوف"), { status: 404 });
      if (target.role === "owner") throw Object.assign(new Error("لا يمكن تعديل رصيد مالك التطبيق"), { status: 403 });
      const type = signedAmount < 0 ? "admin_deduction" : "admin_adjustment";
      const amount = Math.abs(signedAmount);
      const existing = await WalletTransaction.findOne({ idempotencyKey: key }).session(session);
      if (existing) {
        if (String(existing.from || "") !== String(admin._id) || String(existing.to || "") !== String(target._id) || existing.amount !== amount || existing.type !== type || existing.description !== description) throw Object.assign(new Error("معرّف العملية مستخدم لطلب مختلف"), { status: 409 });
        const current = await User.findById(target._id).session(session).select("uid coins username");
        result = { username: current.username, uid: current.uid, coins: current.coins, transactionId: String(existing._id), repeated: true };
        return;
      }
      const updated = await User.findOneAndUpdate(
        { _id: target._id, status: "active", ...(signedAmount < 0 ? { coins: { $gte: amount } } : {}) },
        { $inc: { coins: signedAmount } },
        { new: true, session, projection: { uid: 1, username: 1, displayName: 1, coins: 1 } }
      );
      if (!updated) throw Object.assign(new Error("الرصيد غير كافٍ لإتمام الخصم"), { status: 409 });
      await Wallet.updateOne({ userId: updated._id }, { $set: { balance: updated.coins } }, { upsert: true, session });
      const [tx] = await WalletTransaction.create([{
        from: admin._id, to: updated._id, actorUserId: admin._id, targetUserId: updated._id, actorName: admin.displayName || admin.username || "", targetName: updated.displayName || updated.username || "", beforeBalance: Number(target.coins), afterBalance: Number(updated.coins), amount, type, description, idempotencyKey: key
      }], { session });
      result = { username: updated.username, uid: updated.uid, coins: updated.coins, transactionId: String(tx._id), repeated: false };
    });
    const io = req.app.get("io");
    if (io && result && Number.isSafeInteger(Number(result.uid))) {
      const target = await User.findOne({ uid: Number(result.uid) }).select("_id").lean();
      if (target) io.to("user:" + String(target._id)).emit("wallet:updated", { uid: Number(result.uid), coins: Number(result.coins) });
    }
    return res.json({ ok: true, ...result });
  } catch (error) {
    if (error && error.code === 11000) {
      try {
        const [existing, admin, target] = await Promise.all([
          WalletTransaction.findOne({ idempotencyKey: key }).lean(),
          User.findById(req.auth.sub).select("_id role status").lean(),
          User.findOne({ uid: targetUid }).select("_id uid username coins").lean()
        ]);
        const type = signedAmount < 0 ? "admin_deduction" : "admin_adjustment";
        if (existing && admin && target && admin.status === "active" && ["owner", "admin"].includes(admin.role) && String(existing.from || "") === String(admin._id) && String(existing.to || "") === String(target._id) && existing.amount === Math.abs(signedAmount) && existing.type === type && existing.description === description) return res.json({ ok: true, username: target.username, uid: target.uid, coins: target.coins, transactionId: String(existing._id), repeated: true });
        return res.status(409).json({ ok: false, message: "معرّف العملية مستخدم بالفعل" });
      } catch (_) { return res.status(503).json({ ok: false, message: "تعذر التحقق من نتيجة العملية؛ أعد المحاولة بنفس المعرّف" }); }
    }
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تنفيذ تعديل الرصيد" });
  } finally { await session.endSession(); }
});

module.exports = router;
