const express = require("express");
const requireAuth = require("../middleware/requireAuth");
const RoomActivity = require("../models/RoomActivity");
const User = require("../models/User");
const Agency = require("../models/Agency");
const AgencyMembership = require("../models/AgencyMembership");
const WalletTransaction = require("../models/WalletTransaction");
const mongoose = require("mongoose");
const Wallet = require("../models/Wallet");
const HostSalaryAccount = require("../models/HostSalaryAccount");
const HostSalaryTransaction = require("../models/HostSalaryTransaction");

const router = express.Router();
router.use(requireAuth);

function monthWindow(value) {
  const supplied = value != null && String(value).trim() !== "";
  const match = supplied ? /^(\d{4})-(\d{2})$/.exec(String(value).trim()) : null;
  if (supplied && !match) return null;
  const now = new Date();
  const year = match ? Number(match[1]) : now.getUTCFullYear();
  const month = match ? Number(match[2]) : now.getUTCMonth() + 1;
  if (!Number.isInteger(year) || month < 1 || month > 12 || year < 2020 || year > 2100) return null;
  return { from: new Date(Date.UTC(year, month - 1, 1)), to: new Date(Date.UTC(year, month, 1)), key: year + "-" + String(month).padStart(2, "0") };
}

router.get("/me", async (req, res) => {
  try {
    const window = monthWindow(req.query.month);
    if (!window) return res.status(400).json({ ok: false, message: "الشهر غير صحيح، استخدم YYYY-MM" });
    const user = await User.findById(req.auth.sub).select("_id uid displayName username avatar").lean();
    if (!user) return res.status(404).json({ ok: false, message: "الحساب غير موجود" });
    const membership = await AgencyMembership.findOne({ userId: user._id, memberType: "host", status: "active" }).sort({ joinedAt: -1 }).lean();
    const agency = membership ? await Agency.findById(membership.agencyId).select("name agencyCode").lean() : null;
    const [giftTotals, giftDays] = await Promise.all([
      WalletTransaction.aggregate([
        { $match: { to: user._id, type: "gift", createdAt: { $gte: window.from, $lt: window.to } } },
        { $group: { _id: null, coins: { $sum: "$amount" }, count: { $sum: 1 } } }
      ]),
      WalletTransaction.aggregate([
        { $match: { to: user._id, type: "gift", createdAt: { $gte: window.from, $lt: window.to } } },
        { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: "UTC" } }, coins: { $sum: "$amount" }, count: { $sum: 1 } } }
      ])
    ]);
    const sessions = await RoomActivity.find({
      userId: user._id,
      isHost: true,
      startedAt: { $lt: window.to },
      $or: [{ endedAt: null }, { endedAt: { $gt: window.from } }]
    }).select("roomCode startedAt lastHeartbeatAt endedAt").lean();

    const dailyMs = new Map();
    let totalMs = 0;
    const now = new Date();
    for (const session of sessions) {
      const start = new Date(Math.max(new Date(session.startedAt).getTime(), window.from.getTime()));
      const naturalEnd = session.endedAt ? new Date(session.endedAt).getTime() : new Date(session.lastHeartbeatAt).getTime() + 60_000;
      const end = new Date(Math.min(naturalEnd, window.to.getTime(), now.getTime()));
      if (end <= start) continue;
      let cursor = start;
      while (cursor < end) {
        const nextDay = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), cursor.getUTCDate() + 1));
        const sliceEnd = new Date(Math.min(end.getTime(), nextDay.getTime()));
        const dayKey = cursor.toISOString().slice(0, 10);
        const ms = sliceEnd.getTime() - cursor.getTime();
        dailyMs.set(dayKey, (dailyMs.get(dayKey) || 0) + ms);
        totalMs += ms;
        cursor = sliceEnd;
      }
    }
    const reportEnd = new Date(Math.min(window.to.getTime(), now.getTime()));
    for (let cursor = new Date(window.from); cursor < reportEnd;) {
      const dayKey = cursor.toISOString().slice(0, 10);
      if (!dailyMs.has(dayKey)) dailyMs.set(dayKey, 0);
      cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), cursor.getUTCDate() + 1));
    }
    const days = [...dailyMs.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, ms]) => ({
      date, active: ms > 0, minutes: Math.floor(ms / 60_000), hours: Number((ms / 3_600_000).toFixed(2))
    }));
    return res.json({
      ok: true,
      month: window.key,
      host: { uid: user.uid, name: user.displayName || user.username || String(user.uid), avatar: user.avatar || "" },
      agency: agency ? { name: agency.name, code: agency.agencyCode, joinedAt: membership.joinedAt || null } : null,
      totals: {
        activeDays: days.filter(day => day.active).length,
        minutes: Math.floor(totalMs / 60_000),
        hours: Number((totalMs / 3_600_000).toFixed(2)),
        receivedGiftCoins: Number(giftTotals[0] && giftTotals[0].coins) || 0,
        receivedGiftCount: Number(giftTotals[0] && giftTotals[0].count) || 0
      },
      days: days.map(day => ({ ...day, receivedGiftCoins: Number((giftDays.find(row => row._id === day.date) || {}).coins) || 0 })),
      timezone: "UTC",
      source: "server_room_activity"
    });
  } catch (_error) {
    return res.status(500).json({ ok: false, message: "تعذر تحميل الأداء الشهري" });
  }
});


const SALARY_USD_TO_EGP = 45;
const COIN_PRICE_EGP_PER_1000 = 25;
const COINS_PER_USD_CENT = 18;
if (SALARY_USD_TO_EGP * 1000 / (COIN_PRICE_EGP_PER_1000 * 100) !== COINS_PER_USD_CENT) {
  throw new Error("Invalid host salary conversion configuration");
}

async function requireActiveHost(userId, session) {
  const membership = await AgencyMembership.findOne({ userId, memberType: "host", status: "active" }).session(session || null).lean();
  if (!membership) {
    const error = new Error("ميزة سحب راتب المضيف متاحة للمضيفين المرتبطين بوكالة نشطة فقط");
    error.status = 403;
    throw error;
  }
  return membership;
}

router.get("/salary", async (req, res) => {
  try {
    const user = await User.findById(req.auth.sub).select("_id").lean();
    if (!user) return res.status(404).json({ ok: false, message: "الحساب غير موجود" });
    await requireActiveHost(user._id);
    const [account, transactions] = await Promise.all([
      HostSalaryAccount.findOne({ userId: user._id }).lean(),
      HostSalaryTransaction.find({ userId: user._id }).sort({ createdAt: -1 }).limit(20).lean()
    ]);
    const balanceCents = Number(account && account.balanceCents) || 0;
    return res.json({
      ok: true, balanceUsd: balanceCents / 100,
      lifetimeEarnedUsd: (Number(account && account.lifetimeEarnedCents) || 0) / 100,
      lifetimeWithdrawnUsd: (Number(account && account.lifetimeWithdrawnCents) || 0) / 100,
      conversion: { usdToEgp: SALARY_USD_TO_EGP, egpPer1000Coins: COIN_PRICE_EGP_PER_1000, coinsPerUsd: 1800 },
      transactions: transactions.map(item => ({
        id: String(item._id), kind: item.kind, amountUsd: item.amountCents / 100,
        coins: item.coins || 0, description: item.description, createdAt: item.createdAt
      }))
    });
  } catch (error) {
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تحميل رصيد الراتب" });
  }
});

router.post("/salary/withdraw", async (req, res) => {
  const session = await mongoose.startSession();
  try {
    const raw = req.body && req.body.amountUsd;
    const amountUsd = Number(raw);
    const amountCents = Math.round(amountUsd * 100);
    if (!Number.isFinite(amountUsd) || amountCents < 1 || amountCents > 500 ||
        Math.abs(amountUsd - amountCents / 100) > 0.000001) {
      return res.status(400).json({ ok: false, message: "الحد الأقصى للسحب في العملية الواحدة 5 دولارات، والمبلغ حتى منزلتين عشريتين" });
    }
    const key = String(req.get("idempotency-key") || "");
    if (!/^[A-Za-z0-9_-]{16,100}$/.test(key)) {
      return res.status(400).json({ ok: false, message: "معرّف عملية السحب مطلوب" });
    }
    const salaryKey = "salary-withdraw-" + key;
    const walletKey = "salary-wallet-" + key;
    let result;
    await session.withTransaction(async () => {
      const user = await User.findById(req.auth.sub).session(session).select("_id uid coins username displayName");
      if (!user) {
        const error = new Error("الحساب غير موجود"); error.status = 404; throw error;
      }
      await requireActiveHost(user._id, session);
      const prior = await HostSalaryTransaction.findOne({ userId: user._id, idempotencyKey: salaryKey }).session(session).lean();
      if (prior) {
        if (prior.kind !== "withdrawn" || prior.amountCents !== amountCents) {
          const error = new Error("معرّف العملية مستخدم لطلب مختلف"); error.status = 409; throw error;
        }
        const current = await User.findById(user._id).session(session).select("coins").lean();
        const account = await HostSalaryAccount.findOne({ userId: user._id }).session(session).lean();
        result = { coins: current.coins, balanceUsd: (Number(account && account.balanceCents) || 0) / 100,
          withdrawnUsd: amountCents / 100, creditedCoins: prior.coins, repeated: true };
        return;
      }
      const account = await HostSalaryAccount.findOneAndUpdate(
        { userId: user._id, balanceCents: { $gte: amountCents } },
        { $inc: { balanceCents: -amountCents, lifetimeWithdrawnCents: amountCents } },
        { new: true, session }
      );
      if (!account) {
        const error = new Error("رصيد راتبك بالدولار لا يكفي لهذا السحب"); error.status = 409; throw error;
      }
      const creditedCoins = amountCents * COINS_PER_USD_CENT;
      const updatedUser = await User.findOneAndUpdate(
        { _id: user._id, status: { $ne: "banned" } },
        { $inc: { coins: creditedCoins } },
        { new: true, session, projection: { coins: 1, uid: 1, username: 1, displayName: 1 } }
      );
      if (!updatedUser) {
        const error = new Error("الحساب غير نشط"); error.status = 403; throw error;
      }
      await Wallet.updateOne({ userId: user._id }, { $set: { balance: updatedUser.coins } }, { upsert: true, session });
      await WalletTransaction.create([{
        from: null, to: user._id, actorUserId: user._id, targetUserId: user._id,
        actorName: user.displayName || user.username || "", targetName: user.displayName || user.username || "",
        amount: creditedCoins, type: "salary_withdrawal",
        description: "تحويل راتب المضيف من الدولار إلى العملات",
        idempotencyKey: walletKey, beforeBalance: Number(user.coins) || 0, afterBalance: updatedUser.coins
      }], { session });
      await HostSalaryTransaction.create([{
        userId: user._id, kind: "withdrawn", amountCents, coins: creditedCoins,
        idempotencyKey: salaryKey, description: "سحب راتب المضيف كعملات"
      }], { session });
      result = { coins: updatedUser.coins, balanceUsd: account.balanceCents / 100,
        withdrawnUsd: amountCents / 100, creditedCoins, repeated: false };
    });
    const io = req.app.get("io");
    if (io && result) io.to("user:" + String(req.auth.sub)).emit("wallet:updated", { coins: result.coins });
    return res.json({ ok: true, ...result, message: "تم تحويل الراتب إلى عملات بنجاح" });
  } catch (error) {
    if (error && error.code === 11000) return res.status(409).json({ ok: false, message: "تم تسجيل عملية السحب بالفعل" });
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تحويل الراتب إلى عملات" });
  } finally {
    await session.endSession();
  }
});

router.monthWindow = monthWindow;
module.exports = router;
