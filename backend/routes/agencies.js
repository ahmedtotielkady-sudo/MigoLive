"use strict";
const express = require("express");
const crypto = require("crypto");
const mongoose = require("mongoose");
const requireAuth = require("../middleware/requireAuth");
const User = require("../models/User");
const Agency = require("../models/Agency");
const AgencyCounter = require("../models/AgencyCounter");
const AgencyMembership = require("../models/AgencyMembership");
const AgencyLedger = require("../models/AgencyLedger");
const AdminAuditLog = require("../models/AdminAuditLog");
const HostAgencyTransfer = require("../models/HostAgencyTransfer");
const Wallet = require("../models/Wallet");
const WalletTransaction = require("../models/WalletTransaction");
const AgencySettlement = require("../models/AgencySettlement");
const HostSalaryAccount = require("../models/HostSalaryAccount");
const HostSalaryTransaction = require("../models/HostSalaryTransaction");

const HOST_TARGET_SALARY = [
  [45000,1000,100],[60000,1400,200],[80000,1800,300],[100000,2200,400],[150000,2600,500],
  [200000,3000,600],[280000,3400,700],[350000,3800,800],[450000,4200,900],[550000,4600,1000],
  [650000,5000,1100],[750000,5400,1200],[850000,5800,1300],[1000000,6200,1400],
  [1200000,6600,1500],[1450000,7000,1600],[1700000,7400,1700],[2000000,7800,1800],
  [2400000,8200,1900],[2800000,8600,2000]
];
function salaryForGiftCoins(giftCoins) {
  const amount = Number(giftCoins) || 0;
  let tier = null;
  for (const row of HOST_TARGET_SALARY) if (amount >= row[0]) tier = row;
  return tier ? { targetCoins: tier[0], salaryCents: tier[1], agencySalaryCents: tier[2] } : { targetCoins: 0, salaryCents: 0, agencySalaryCents: 0 };
}

const router = express.Router();
router.use(requireAuth);

async function emitAgencyUpdate(req, payload, userIds = []) {
  const io = req.app.get("io");
  if (!io) return;
  const update = { ...payload, updatedAt: new Date().toISOString() };
  io.emit("owner:agencies-updated", update);
  io.emit("agency:members-updated", update);
  const agencyId = payload.agencyId || (payload.agency && (payload.agency.id || payload.agency._id));
  if (agencyId && validObjectId(agencyId)) {
    const memberships = await AgencyMembership.find({ agencyId, status: { $in: ["active", "pending"] } }).select("userId").lean();
    userIds.push(...memberships.map(item => item.userId));
  }
  for (const userId of new Set(userIds.filter(Boolean).map(String))) {
    io.to("user:" + userId).emit("agency:membership-updated", update);
  }
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}
function requestFingerprint(value) { return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex"); }
function idempotencyKey(req) {
  const key = String(req.get("idempotency-key") || "");
  if (!/^[A-Za-z0-9_-]{16,100}$/.test(key)) throw httpError(400, "معرّف العملية مطلوب");
  return key;
}
async function activeActor(userId, session) {
  let query = User.findById(userId).select("_id uid role status coins username displayName");
  if (session) query = query.session(session);
  const actor = await query.lean();
  // Legacy accounts created before the status field existed remain active unless explicitly banned.
  if (!actor || actor.status === "banned") throw httpError(401, "الحساب غير نشط");
  return actor;
}
async function requireOwner(userId, session) {
  const actor = await activeActor(userId, session);
  if (actor.role !== "owner") throw httpError(403, "هذه العملية متاحة لمالك التطبيق فقط");
  return actor;
}
async function agencyAccess(userId, agency, allowedTypes) {
  const actor = await activeActor(userId);
  if (actor.role === "owner") return { actor, membership: null };
  const membership = await AgencyMembership.findOne({
    agencyId: agency._id, userId, status: "active",
    ...(allowedTypes ? { memberType: { $in: allowedTypes } } : {})
  }).lean();
  if (!membership) throw httpError(403, "ليس لديك صلاحية على هذه الوكالة");
  return { actor, membership };
}
function normalizeUid(value) {
  const normalized = String(value == null ? "" : value).normalize("NFKC")
    .replace(/[٠-٩]/g, digit => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/[۰-۹]/g, digit => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .trim();
  const uid = Number(normalized);
  return Number.isSafeInteger(uid) && uid > 0 ? uid : null;
}
function validObjectId(value) { return mongoose.isValidObjectId(value); }
function safeAgency(agency) {
  return {
    id: String(agency._id), agencyCode: agency.agencyCode, name: agency.name,
    type: agency.type, status: agency.status, managerUserId: String(agency.managerUserId),
    balanceCoins: agency.balanceCoins, creditLimitCoins: agency.creditLimitCoins,
    monthlyTargetCoins: agency.monthlyTargetCoins, setupFeeMinor: agency.setupFeeMinor,
    currency: agency.currency, graceDays: agency.graceDays, renewalAt: agency.renewalAt,
    packages: agency.packages, createdAt: agency.createdAt, updatedAt: agency.updatedAt
  };
}

function emitAgencyChange(req, action, agency, extra = {}) {
  const io = req.app.get("io");
  if (!io) return;
  const payload = {
    action,
    agencyId: String(agency && (agency.id || agency._id) || extra.agencyId || ""),
    agencyCode: agency && agency.agencyCode || extra.agencyCode || null,
    changedAt: new Date().toISOString(),
    ...extra
  };
  io.emit("agency:changed", payload);
  io.emit("owner:agencies-updated", payload);
  io.emit("agency:members-updated", payload);
}

function reportWindow(query) {
  const period = String(query.period || "daily");
  if (!["daily", "monthly"].includes(period)) throw httpError(400, "نوع التقرير غير صحيح");
  const now = new Date();
  let from = query.from ? new Date(query.from) : null;
  let to = query.to ? new Date(query.to) : null;
  if (query.from && (!from || Number.isNaN(from.getTime()))) throw httpError(400, "تاريخ البداية غير صحيح");
  if (query.to && (!to || Number.isNaN(to.getTime()))) throw httpError(400, "تاريخ النهاية غير صحيح");
  if (!from && !to) {
    if (period === "monthly") {
      from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    } else {
      from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      to = new Date(from.getTime() + 24 * 60 * 60 * 1000);
    }
  } else if (!from || !to) {
    throw httpError(400, "يجب إرسال تاريخ البداية والنهاية معًا");
  }
  if (to <= from || to.getTime() - from.getTime() > 366 * 24 * 60 * 60 * 1000) {
    throw httpError(400, "نطاق التقرير غير صحيح أو يتجاوز 366 يومًا");
  }
  return { period, from, to };
}

async function aggregateAgencyReport(filter, period) {
  const dateFormat = period === "monthly" ? "%Y-%m" : "%Y-%m-%d";
  return AgencyLedger.aggregate([
    { $match: filter },
    { $group: {
      _id: {
        agencyId: "$agencyId",
        bucket: { $dateToString: { format: dateFormat, date: "$createdAt", timezone: "UTC" } },
        currency: "$currency"
      },
      chargeCount: { $sum: { $cond: [{ $eq: ["$type", "user_charge"] }, 1, 0] } },
      chargedCoins: { $sum: { $cond: [{ $eq: ["$type", "user_charge"] }, "$amountCoins", 0] } },
      salesMinor: { $sum: { $cond: [{ $eq: ["$type", "user_charge"] }, "$amountMinor", 0] } },
      commissionMinor: { $sum: "$commissionMinor" },
      ownerCreditCoins: { $sum: { $cond: [{ $eq: ["$type", "owner_credit"] }, "$amountCoins", 0] } },
      lastTransactionAt: { $max: "$createdAt" }
    } },
    { $sort: { "_id.bucket": 1, "_id.agencyId": 1 } }
  ]);
}

async function audit(session, actor, action, targetType, targetId, reason, metadata = {}) {
  await AdminAuditLog.create([{
    actorUserId: actor._id, action, targetType, targetId: String(targetId),
    reason: String(reason || "").slice(0, 500), metadata
  }], { session });
}


function agencyPeriodWindow(period, now = new Date()) {
  if (period === "weekly") {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const day = start.getUTCDay();
    start.setUTCDate(start.getUTCDate() - ((day + 6) % 7));
    const end = new Date(start); end.setUTCDate(end.getUTCDate() + 7);
    return { start, end };
  }
  if (period === "monthly") {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    return { start, end };
  }
  throw httpError(400, "اختر تسوية أسبوعية أو شهرية");
}
async function agencyGiftSnapshot(userIds, from, to, session) {
  if (!userIds.length) return { giftCoins: 0, giftCount: 0, byUser: [] };
  let aggregate = WalletTransaction.aggregate([
    { $match: { to: { $in: userIds }, type: "gift", createdAt: { $gte: from, $lt: to } } },
    { $group: { _id: "$to", giftCoins: { $sum: "$amount" }, giftCount: { $sum: 1 } } }
  ]);
  if (session) aggregate = aggregate.session(session);
  const byUser = await aggregate;
  return {
    giftCoins: byUser.reduce((sum, row) => sum + (Number(row.giftCoins) || 0), 0),
    giftCount: byUser.reduce((sum, row) => sum + (Number(row.giftCount) || 0), 0),
    byUser
  };
}

// Owner-only agency search and control center.
router.get("/owner/manage/search", async (req, res) => {
  try {
    await requireOwner(req.auth.sub);
    const q = String(req.query.q || "").normalize("NFKC").trim().slice(0, 80);
    if (q.length < 2) return res.status(400).json({ ok: false, message: "اكتب كود الوكالة أو معرّفها للبحث" });
    const clauses = [{ agencyCode: q }];
    if (validObjectId(q)) clauses.push({ _id: new mongoose.Types.ObjectId(q) });
    const agencies = await Agency.find({ $or: clauses }).sort({ createdAt: -1 }).limit(20).lean();
    return res.json({ ok: true, agencies: agencies.map(safeAgency) });
  } catch (error) {
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر البحث عن الوكالة" });
  }
});

router.get("/owner/manage/:agencyId", async (req, res) => {
  try {
    await requireOwner(req.auth.sub);
    if (!validObjectId(req.params.agencyId)) return res.status(400).json({ ok: false, message: "معرّف الوكالة غير صحيح" });
    const agency = await Agency.findById(req.params.agencyId).lean();
    if (!agency) return res.status(404).json({ ok: false, message: "الوكالة غير موجودة" });
    const period = String(req.query.period || "weekly");
    const window = agencyPeriodWindow(period);
    const memberships = agency.type === "host" ? await AgencyMembership.find({
      agencyId: agency._id, memberType: "host", status: "active"
    }).populate("userId", "uid legacyUid username displayName status").lean() : [];
    const validMembers = memberships.filter(row => row.userId);
    const userIds = validMembers.map(row => row.userId._id);
    const latest = await AgencySettlement.findOne({ agencyId: agency._id, period, periodStart: { $gte: window.start, $lt: window.end } }).sort({ settledAt: -1 }).lean();
    const from = latest && latest.settledAt > window.start ? latest.settledAt : window.start;
    const [current, allTime] = await Promise.all([
      agencyGiftSnapshot(userIds, from, new Date()),
      agencyGiftSnapshot(userIds, new Date(0), new Date())
    ]);
    const [periodLedger, allTimeLedger] = await Promise.all([
      AgencyLedger.aggregate([{ $match: { agencyId: agency._id, createdAt: { $gte: from, $lt: new Date() } } }, { $group: { _id: "$type", count: { $sum: 1 }, amountCoins: { $sum: "$amountCoins" }, amountMinor: { $sum: "$amountMinor" }, commissionMinor: { $sum: "$commissionMinor" } } }]),
      AgencyLedger.aggregate([{ $match: { agencyId: agency._id } }, { $group: { _id: "$type", count: { $sum: 1 }, amountCoins: { $sum: "$amountCoins" }, amountMinor: { $sum: "$amountMinor" }, commissionMinor: { $sum: "$commissionMinor" } } }])
    ]);
    const summarizeLedger = rows => rows.reduce((out, row) => {
      out.entries += row.count || 0; out.coins += row.amountCoins || 0;
      out.salesMinor += row.amountMinor || 0; out.commissionMinor += row.commissionMinor || 0;
      out.byType[row._id] = { count: row.count || 0, amountCoins: row.amountCoins || 0, amountMinor: row.amountMinor || 0, commissionMinor: row.commissionMinor || 0 };
      return out;
    }, { entries: 0, coins: 0, salesMinor: 0, commissionMinor: 0, byType: {} });
    const ledgerStats = summarizeLedger(periodLedger), lifetimeLedgerStats = summarizeLedger(allTimeLedger);
        const currentByUser = new Map(current.byUser.map(row => [String(row._id), row]));
    const allTimeByUser = new Map(allTime.byUser.map(row => [String(row._id), row]));
    const hosts = validMembers.map(row => {
      const user = row.userId, gift = currentByUser.get(String(user._id)), lifetime = allTimeByUser.get(String(user._id));
      return {
        uid: user.uid || Number(user.legacyUid) || null,
        name: user.displayName || user.username || String(user.uid || user.legacyUid || ""),
        username: user.username || "", accountStatus: user.status || "active",
        joinedAt: row.joinedAt, giftCoins: Number(gift && gift.giftCoins) || 0,
        giftCount: Number(gift && gift.giftCount) || 0,
        allTimeGiftCoins: Number(lifetime && lifetime.giftCoins) || 0,
        allTimeGiftCount: Number(lifetime && lifetime.giftCount) || 0
      };
    });
    const settlements = await AgencySettlement.find({ agencyId: agency._id }).sort({ settledAt: -1 }).limit(12).lean();
    return res.json({
      ok: true, agency: safeAgency(agency), period,
      periodStart: window.start, periodEnd: window.end, counterFrom: from,
      settledAt: latest && latest.settledAt || null,
      hostCount: hosts.length, hosts,
      giftCoins: current.giftCoins, giftCount: current.giftCount,
      allTimeGiftCoins: allTime.giftCoins, allTimeGiftCount: allTime.giftCount,
      ledgerStats, lifetimeLedgerStats, agencyBalanceCoins: agency.balanceCoins || 0,
      settlements: settlements.map(item => ({
        id: String(item._id), period: item.period, periodStart: item.periodStart,
        periodEnd: item.periodEnd, settledAt: item.settledAt,
        hostCount: item.hostCount, giftCoins: item.giftCoins, giftCount: item.giftCount
      }))
    });
  } catch (error) {
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تحميل بيانات الوكالة" });
  }
});


router.delete("/owner/manage/:agencyId/hosts/:uid", async (req, res) => {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const actor = await requireOwner(req.auth.sub, session);
      if (!validObjectId(req.params.agencyId)) throw httpError(400, "معرّف الوكالة غير صحيح");
      const uid = normalizeUid(req.params.uid);
      if (!uid) throw httpError(400, "ID المضيف غير صحيح");
      const agency = await Agency.findById(req.params.agencyId).session(session);
      if (!agency) throw httpError(404, "الوكالة غير موجودة");
      if (agency.type !== "host") throw httpError(409, "إدارة المضيفين متاحة لوكالات المضيفين فقط");
      const user = await User.findOne({ uid }).select("_id uid displayName username").session(session);
      if (!user) throw httpError(404, "المضيف غير موجود");
      const membership = await AgencyMembership.findOne({
        agencyId: agency._id, userId: user._id, memberType: "host", status: "active"
      }).session(session);
      if (!membership) throw httpError(404, "المضيف ليس عضوًا نشطًا في هذه الوكالة");
      membership.status = "removed";
      membership.removedAt = new Date();
      membership.removalReason = "تمت الإزالة من لوحة مالك التطبيق";
      await membership.save({ session });
      await audit(session, actor, "agency.host.removed", "agency_membership", membership._id,
        "إزالة مضيف من الوكالة", { agencyId: String(agency._id), uid, userId: String(user._id) });
      result = { uid, name: user.displayName || user.username || String(uid), agencyId: String(agency._id) };
    });
    await emitAgencyUpdate(req, { action: "agency-host-removed", agencyId: result.agencyId, hostUid: result.uid });
    return res.json({ ok: true, removed: result, message: "تمت إزالة المضيف من الوكالة" });
  } catch (error) {
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذرت إزالة المضيف من الوكالة" });
  } finally { await session.endSession(); }
});

router.post("/owner/manage/:agencyId/settle", async (req, res) => {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const actor = await requireOwner(req.auth.sub, session);
      if (!validObjectId(req.params.agencyId)) throw httpError(400, "معرّف الوكالة غير صحيح");
      const agency = await Agency.findById(req.params.agencyId).session(session);
      if (!agency) throw httpError(404, "الوكالة غير موجودة");
      if (agency.type !== "host") throw httpError(409, "تسوية الهدايا متاحة لوكالات المضيفين فقط");
      const period = String(req.body.period || "");
      const window = agencyPeriodWindow(period);
      const latest = await AgencySettlement.findOne({ agencyId: agency._id, period, periodStart: { $gte: window.start, $lt: window.end } }).sort({ settledAt: -1 }).session(session).lean();
      const counterFrom = latest && latest.settledAt > window.start ? latest.settledAt : window.start;
      const existing = await AgencySettlement.findOne({ agencyId: agency._id, period, periodStart: counterFrom }).session(session).lean();
      if (existing) throw httpError(409, "تم تنفيذ التسوية لهذا العداد بالفعل");
      const members = await AgencyMembership.find({
        agencyId: agency._id, memberType: "host", status: "active"
      }).populate("userId", "uid legacyUid username displayName").session(session).lean();
      const validMembers = members.filter(row => row.userId);
      const userIds = validMembers.map(row => row.userId._id);
      const now = new Date();
      const snapshot = await agencyGiftSnapshot(userIds, counterFrom, now, session);
      const giftByUser = new Map(snapshot.byUser.map(row => [String(row._id), row]));
      const hostBreakdown = validMembers.map(row => {
        const user = row.userId, gift = giftByUser.get(String(user._id));
        const giftCoins = Number(gift && gift.giftCoins) || 0;
        const salary = salaryForGiftCoins(giftCoins);
        return {
          userId: user._id,
          uid: user.uid || Number(user.legacyUid) || 0,
          name: user.displayName || user.username || String(user.uid || user.legacyUid || ""),
          giftCoins,
          giftCount: Number(gift && gift.giftCount) || 0,
          targetCoins: salary.targetCoins,
          salaryUsd: salary.salaryCents / 100,
          agencySalaryUsd: salary.agencySalaryCents / 100
        };
      });
      const [settlement] = await AgencySettlement.create([{
        agencyId: agency._id, period, periodStart: counterFrom, periodEnd: now,
        settledAt: now, settledBy: actor._id, hostCount: validMembers.length,
        giftCoins: snapshot.giftCoins, giftCount: snapshot.giftCount, hostBreakdown
      }], { session });
      for (const host of hostBreakdown) {
        const salaryCents = Math.round(Number(host.salaryUsd || 0) * 100);
        if (!host.userId || salaryCents <= 0) continue;
        await HostSalaryAccount.updateOne(
          { userId: host.userId },
          { $setOnInsert: { userId: host.userId }, $inc: { balanceCents: salaryCents, lifetimeEarnedCents: salaryCents } },
          { upsert: true, session }
        );
        await HostSalaryTransaction.create([{
          userId: host.userId, kind: "earned", amountCents: salaryCents,
          settlementId: settlement._id,
          idempotencyKey: "settlement-" + String(settlement._id) + "-" + String(host.userId),
          description: "راتب تارجت المضيف عن تسوية الوكالة"
        }], { session });
      }
      await audit(session, actor, "agency.gifts.settled", "agency", agency._id,
        period === "weekly" ? "تسوية هدايا الوكالة أسبوعيًا" : "تسوية هدايا الوكالة شهريًا",
        { period, periodStart: window.start, periodEnd: now, giftCoins: snapshot.giftCoins, giftCount: snapshot.giftCount, hostCount: validMembers.length, settlementId: String(settlement._id) });
      result = { settlementId: String(settlement._id), period, settledAt: now,
        hostCount: validMembers.length, giftCoins: snapshot.giftCoins, giftCount: snapshot.giftCount };
    });
    const io = req.app.get("io");
    if (io) {
      io.emit("owner:agencies-updated", { action: "agency-gifts-settled", agencyId: req.params.agencyId, settlement: result });
      io.emit("agency:members-updated", { action: "agency-gifts-settled", agencyId: req.params.agencyId, settlement: result });
    }
    return res.json({ ok: true, settlement: result, message: "تم حفظ التسوية وبدء عداد جديد للهدايا" });
  } catch (error) {
    if (error && error.code === 11000) return res.status(409).json({ ok: false, message: "تمت تسوية هذه الفترة بالفعل" });
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تنفيذ تسوية الوكالة" });
  } finally { await session.endSession(); }
});

// Owner-only central registry.

router.get("/owner/reports/agencies", async (req, res) => {
  try {
    await requireOwner(req.auth.sub);
    const { period, from, to } = reportWindow(req.query);
    const rows = await aggregateAgencyReport({ createdAt: { $gte: from, $lt: to } }, period);
    const ids = [...new Set(rows.map(row => String(row._id.agencyId)))];
    const agencies = await Agency.find({ _id: { $in: ids } }).select("agencyCode name type status").lean();
    const byId = new Map(agencies.map(a => [String(a._id), a]));
    const reports = rows.map(row => ({
      agency: byId.get(String(row._id.agencyId)) || null,
      period: row._id.bucket,
      currency: row._id.currency || "EGP",
      chargeCount: row.chargeCount,
      chargedCoins: row.chargedCoins,
      salesMinor: row.salesMinor,
      commissionMinor: row.commissionMinor,
      ownerCreditCoins: row.ownerCreditCoins,
      lastTransactionAt: row.lastTransactionAt
    }));
    return res.json({
      ok: true, period, timezone: "UTC", from, to, generatedAt: new Date(),
      totalsByCurrency: Object.values(reports.reduce((acc, row) => {
        const currency = row.currency;
        if (!acc[currency]) acc[currency] = {
          currency, chargeCount: 0, chargedCoins: 0, salesMinor: 0,
          commissionMinor: 0, ownerCreditCoins: 0
        };
        acc[currency].chargeCount += row.chargeCount;
        acc[currency].chargedCoins += row.chargedCoins;
        acc[currency].salesMinor += row.salesMinor;
        acc[currency].commissionMinor += row.commissionMinor;
        acc[currency].ownerCreditCoins += row.ownerCreditCoins;
        return acc;
      }, {})),
      reports
    });
  } catch (error) {
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر إنشاء التقرير المالي" });
  }
});

router.get("/:agencyId/reports", async (req, res) => {
  try {
    if (!validObjectId(req.params.agencyId)) return res.status(400).json({ ok: false, message: "معرّف الوكالة غير صحيح" });
    const agency = await Agency.findById(req.params.agencyId).lean();
    if (!agency) return res.status(404).json({ ok: false, message: "الوكالة غير موجودة" });
    await agencyAccess(req.auth.sub, agency, ["manager"]);
    const { period, from, to } = reportWindow(req.query);
    const rows = await aggregateAgencyReport({ agencyId: agency._id, createdAt: { $gte: from, $lt: to } }, period);
    const reports = rows.map(row => ({
      period: row._id.bucket, currency: row._id.currency || agency.currency,
      chargeCount: row.chargeCount, chargedCoins: row.chargedCoins,
      salesMinor: row.salesMinor, commissionMinor: row.commissionMinor,
      ownerCreditCoins: row.ownerCreditCoins, lastTransactionAt: row.lastTransactionAt
    }));
    return res.json({
      ok: true, agency: { id: String(agency._id), agencyCode: agency.agencyCode, name: agency.name },
      period, timezone: "UTC", from, to, generatedAt: new Date(), reports
    });
  } catch (error) {
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر إنشاء تقرير الوكالة" });
  }
});

router.get("/owner", async (req, res, next) => {
  try {
    await requireOwner(req.auth.sub);
    const type = ["host", "recharge"].includes(String(req.query.type || "")) ? String(req.query.type) : null;
    const status = ["pending", "active", "suspended", "closed"].includes(String(req.query.status || "")) ? String(req.query.status) : null;
    const filter = {};
    if (type) filter.type = type;
    if (status) filter.status = status;
    const agencies = await Agency.find(filter).sort({ createdAt: -1 }).limit(500).lean();
    const ids = agencies.map(a => a._id);
    const managerIds = [...new Set(agencies.map(a => String(a.managerUserId)))];
    const managers = await User.find({ _id: { $in: managerIds } }).select("_id uid legacyUid displayName username status").lean();
    const managerById = new Map(managers.map(user => [String(user._id), user]));
    const counts = await AgencyMembership.aggregate([
      { $match: { agencyId: { $in: ids }, status: "active" } },
      { $group: { _id: "$agencyId", members: { $sum: 1 }, hosts: { $sum: { $cond: [{ $eq: ["$memberType", "host"] }, 1, 0] } }, distributors: { $sum: { $cond: [{ $eq: ["$memberType", "distributor"] }, 1, 0] } } } }
    ]);
    const byId = new Map(counts.map(row => [String(row._id), row]));
    return res.json({ ok: true, agencies: agencies.map(a => {
      const manager = managerById.get(String(a.managerUserId));
      return {
        ...safeAgency(a),
        manager: manager ? { uid: manager.uid || Number(manager.legacyUid), displayName: manager.displayName, username: manager.username, status: manager.status } : null,
        counts: byId.get(String(a._id)) || { members: 0, hosts: 0, distributors: 0 }
      };
    }) });
  } catch (error) { return next(error); }
});

router.post("/owner", async (req, res, next) => {
  const session = await mongoose.startSession();
  try {
    let created;
    await session.withTransaction(async () => {
      const actor = await requireOwner(req.auth.sub, session);
      const type = String(req.body.type || "");
      const name = String(req.body.name || "").normalize("NFKC").trim();
      const managerUid = Number(req.body.managerUid);
      if (!["host", "recharge"].includes(type)) throw httpError(400, "نوع الوكالة غير صحيح");
      if (name.length < 2 || name.length > 80) throw httpError(400, "اسم الوكالة يجب أن يكون من حرفين إلى 80 حرفًا");
      if (!Number.isSafeInteger(managerUid) || managerUid < 1) throw httpError(400, "رقم مدير الوكالة غير صحيح");
      // Resolve against the canonical MongoDB users collection, not a device-local
      // cache. Legacy accounts may predate the status field; only an explicit ban blocks them.
      const managerUserId = String(req.body.managerUserId || "").trim();
      const manager = managerUserId && validObjectId(managerUserId)
        ? await User.findOne({ _id: managerUserId, status: { $ne: "banned" } }).session(session).select("_id uid legacyUid status")
        : await User.findOne({ $or: [{ uid: managerUid }, { legacyUid: String(managerUid) }], status: { $ne: "banned" } }).session(session).select("_id uid legacyUid status");
      if (!manager) throw httpError(404, "لم يتم العثور على هذا الـ ID في قاعدة بيانات الخادم");
      if (manager.status === "banned") throw httpError(403, "هذا الحساب موقوف ولا يمكن تعيينه مديرًا لوكالة");
      const numericCodes = await Agency.find({ agencyCode: /^\d+$/ }).select("agencyCode").session(session).lean();
      const existingMax = numericCodes.reduce((max, item) => Math.max(max, Number(item.agencyCode) || 0), 99);
      if (numericCodes.length) {
        await AgencyCounter.updateOne(
          { _id: "agency-code" },
          { $max: { seq: existingMax } },
          { upsert: true, session }
        );
      } else {
        // Initialize only when no counter exists. Never reset a sequence after
        // agencies have been deleted, otherwise an old agency code could be reused.
        await AgencyCounter.updateOne(
          { _id: "agency-code" },
          { $setOnInsert: { seq: 99 } },
          { upsert: true, session }
        );
      }
      const counter = await AgencyCounter.findOneAndUpdate(
        { _id: "agency-code" },
        { $inc: { seq: 1 } },
        { new: true, session }
      );
      const code = String(counter.seq);
      const [agency] = await Agency.create([{
        agencyCode: code, name, type, managerUserId: manager._id,
        monthlyTargetCoins: Math.max(0, Number(req.body.monthlyTargetCoins) || 0),
        creditLimitCoins: type === "recharge" ? Math.max(0, Number(req.body.creditLimitCoins) || 0) : 0,
        setupFeeMinor: Math.max(0, Number(req.body.setupFeeMinor) || 0),
        currency: String(req.body.currency || "EGP").toUpperCase(),
        graceDays: Number.isInteger(Number(req.body.graceDays)) ? Math.min(365, Math.max(0, Number(req.body.graceDays))) : 30,
        createdBy: actor._id
      }], { session });
      await AgencyMembership.create([{
        agencyId: agency._id, userId: manager._id, memberType: "manager",
        status: "active", invitedBy: actor._id
      }], { session });
      await audit(session, actor, "agency.created", "agency", agency._id, req.body.reason || "إنشاء وكالة", { type, agencyCode: code, managerUid });
      created = safeAgency(agency);
    });
    const io = req.app.get("io");
    if (io) {
      const update = { action: "created", agencyId: created.id, agencyCode: created.agencyCode, updatedAt: new Date().toISOString() };
      io.emit("owner:agencies-updated", update);
      io.emit("agency:changed", update);
      io.emit("agency:members-updated", update);
      io.to("user:" + String(created.managerUserId)).emit("agency:membership-updated", { ...update, agency: created });
    }
    return res.status(201).json({ ok: true, agency: created });
  } catch (error) {
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر إنشاء الوكالة" });
  } finally { await session.endSession(); }
});

router.delete("/owner/:agencyId", async (req, res) => {
  const session = await mongoose.startSession();
  try {
    let deleted;
    await session.withTransaction(async () => {
      const actor = await requireOwner(req.auth.sub, session);
      if (!validObjectId(req.params.agencyId)) throw httpError(400, "معرّف الوكالة غير صحيح");
      const agency = await Agency.findById(req.params.agencyId).session(session);
      if (!agency) throw httpError(404, "الوكالة غير موجودة أو تم حذفها بالفعل");
      const agencyId = agency._id;
      const memberRows = await AgencyMembership.find({ agencyId }).select("userId").session(session).lean();
      const snapshot = { id: String(agencyId), agencyCode: agency.agencyCode, name: agency.name, type: agency.type, managerUserId: String(agency.managerUserId), memberUserIds: memberRows.map(row => String(row.userId)) };
      await AgencyMembership.deleteMany({ agencyId }).session(session);
      await AgencyLedger.deleteMany({ agencyId }).session(session);
      await HostAgencyTransfer.deleteMany({ $or: [{ fromAgencyId: agencyId }, { toAgencyId: agencyId }] }).session(session);
      await Agency.deleteOne({ _id: agencyId }).session(session);
      await audit(session, actor, "agency.permanently_deleted", "agency", agencyId, req.body && req.body.reason || "حذف نهائي للوكالة", snapshot);
      deleted = snapshot;
    });
    const { memberUserIds = [], ...deletedAgency } = deleted;
    emitAgencyChange(req, "deleted", deletedAgency, { agencyCode: deletedAgency.agencyCode });
    await emitAgencyUpdate(req, { action: "deleted", agencyId: deleted.id, agency: deletedAgency }, [deleted.managerUserId, ...memberUserIds]);
    return res.json({ ok: true, deleted: true, agency: deleted, message: "تم حذف الوكالة نهائيًا" });
  } catch (error) {
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر حذف الوكالة نهائيًا" });
  } finally { await session.endSession(); }
});

router.patch("/owner/:agencyId", async (req, res, next) => {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const actor = await requireOwner(req.auth.sub, session);
      if (!validObjectId(req.params.agencyId)) throw httpError(400, "معرّف الوكالة غير صحيح");
      const agency = await Agency.findById(req.params.agencyId).session(session);
      if (!agency) throw httpError(404, "الوكالة غير موجودة");
      const body = req.body || {};
      const allowed = ["name", "status", "monthlyTargetCoins", "creditLimitCoins", "setupFeeMinor", "currency", "graceDays", "renewalAt", "packages"];
      const changed = {};
      for (const key of allowed) if (Object.prototype.hasOwnProperty.call(body, key)) changed[key] = body[key];
      if (!Object.keys(changed).length) throw httpError(400, "لا توجد تغييرات صالحة");
      if (Object.prototype.hasOwnProperty.call(changed, "name")) {
        changed.name = String(changed.name || "").normalize("NFKC").trim();
        if (changed.name.length < 2 || changed.name.length > 80) throw httpError(400, "اسم الوكالة غير صحيح");
      }
      if (Object.prototype.hasOwnProperty.call(changed, "status") && !["pending", "active", "suspended", "closed"].includes(changed.status)) throw httpError(400, "حالة الوكالة غير صحيحة");
      for (const key of ["monthlyTargetCoins", "creditLimitCoins", "setupFeeMinor"]) {
        if (Object.prototype.hasOwnProperty.call(changed, key)) {
          const n = Number(changed[key]);
          if (!Number.isSafeInteger(n) || n < 0) throw httpError(400, "قيمة مالية غير صحيحة: " + key);
          changed[key] = n;
        }
      }
      if (Object.prototype.hasOwnProperty.call(changed, "graceDays")) {
        const n = Number(changed.graceDays);
        if (!Number.isInteger(n) || n < 0 || n > 365) throw httpError(400, "فترة السماح غير صحيحة");
        changed.graceDays = n;
      }
      if (Object.prototype.hasOwnProperty.call(changed, "currency")) {
        changed.currency = String(changed.currency).toUpperCase();
        if (!/^[A-Z]{3}$/.test(changed.currency)) throw httpError(400, "رمز العملة غير صحيح");
      }
      if (Object.prototype.hasOwnProperty.call(changed, "packages")) {
        if (!Array.isArray(changed.packages) || changed.packages.length > 30) throw httpError(400, "قائمة الباقات غير صحيحة");
        changed.packages = changed.packages.map(p => ({
          packageId: String(p.packageId || "").trim(),
          coins: Number(p.coins), priceMinor: Number(p.priceMinor),
          currency: String(p.currency || agency.currency).toUpperCase(),
          commissionRateBps: Number(p.commissionRateBps || 0), active: p.active !== false
        }));
        for (const p of changed.packages) {
          if (!/^[A-Za-z0-9_-]{1,40}$/.test(p.packageId) || !Number.isSafeInteger(p.coins) || p.coins < 1 ||
              !Number.isSafeInteger(p.priceMinor) || p.priceMinor < 0 || !/^[A-Z]{3}$/.test(p.currency) ||
              !Number.isInteger(p.commissionRateBps) || p.commissionRateBps < 0 || p.commissionRateBps > 10000) {
            throw httpError(400, "بيانات إحدى الباقات غير صحيحة");
          }
        }
        if (new Set(changed.packages.map(p => p.packageId)).size !== changed.packages.length) throw httpError(409, "معرّف الباقة مكرر");
      }
      Object.assign(agency, changed);
      await agency.save({ session });
      await audit(session, actor, "agency.updated", "agency", agency._id, body.reason || "تعديل إعدادات الوكالة", { changedFields: Object.keys(changed) });
      result = safeAgency(agency);
    });
    emitAgencyChange(req, "updated", result);
    await emitAgencyUpdate(req, { action: "updated", agency: result });
    return res.json({ ok: true, agency: result });
  } catch (error) { return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تعديل الوكالة" }); }
  finally { await session.endSession(); }
});

router.post("/owner/:agencyId/credit", async (req, res) => {
  const amountCoins = Number(req.body.amountCoins);
  const reason = String(req.body.reason || "").trim().slice(0, 240);
  let key;
  try { key = idempotencyKey(req); } catch (error) { return res.status(error.status).json({ ok: false, message: error.message }); }
  if (!Number.isSafeInteger(amountCoins) || amountCoins < 1 || amountCoins > 1000000000) return res.status(400).json({ ok: false, message: "قيمة الرصيد غير صحيحة" });
  if (!reason) return res.status(400).json({ ok: false, message: "سبب إضافة الرصيد مطلوب" });
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const actor = await requireOwner(req.auth.sub, session);
      if (!validObjectId(req.params.agencyId)) throw httpError(400, "معرّف الوكالة غير صحيح");
      const existing = await AgencyLedger.findOne({ idempotencyKey: key }).session(session);
      if (existing) {
        if (String(existing.agencyId) !== req.params.agencyId || existing.type !== "owner_credit" || existing.amountCoins !== amountCoins || String(existing.actorUserId) !== String(actor._id) || (existing.requestHash && existing.requestHash !== requestFingerprint({ action: "owner_credit", agencyId: req.params.agencyId, actorId: String(actor._id), amountCoins, reason }))) throw httpError(409, "معرّف العملية مستخدم لطلب مختلف");
        const current = await Agency.findById(existing.agencyId).session(session);
        result = { agency: safeAgency(current), transactionId: String(existing._id), repeated: true };
        return;
      }
      const agency = await Agency.findById(req.params.agencyId).session(session);
      if (!agency || agency.type !== "recharge") throw httpError(404, "وكالة الشحن غير موجودة");
      if (agency.status !== "active") throw httpError(409, "الوكالة غير نشطة");
      const before = agency.balanceCoins;
      agency.balanceCoins += amountCoins;
      await agency.save({ session });
      const [entry] = await AgencyLedger.create([{
        agencyId: agency._id, actorUserId: actor._id, type: "owner_credit",
        direction: "credit", amountCoins, balanceBefore: before, balanceAfter: agency.balanceCoins,
        currency: agency.currency, description: reason, idempotencyKey: key,
        requestHash: requestFingerprint({ action: "owner_credit", agencyId: String(agency._id), actorId: String(actor._id), amountCoins, reason })
      }], { session });
      await audit(session, actor, "agency.balance.credit", "agency", agency._id, reason, { amountCoins, before, after: agency.balanceCoins, ledgerId: String(entry._id) });
      result = { agency: safeAgency(agency), transactionId: String(entry._id), repeated: false };
    });
    if (result && result.agency) emitAgencyChange(req, result.repeated ? "credit-replayed" : "credited", result.agency, { balanceCoins: result.agency.balanceCoins });
    await emitAgencyUpdate(req, { action: "balance-updated", agency: result.agency, transactionId: result.transactionId });
    return res.json({ ok: true, ...result });
  } catch (error) {
    if (error && error.code === 11000) {
      const existing = await AgencyLedger.findOne({ idempotencyKey: key }).lean().catch(() => null);
      if (existing && String(existing.agencyId) === req.params.agencyId && existing.type === "owner_credit" &&
          existing.amountCoins === amountCoins && String(existing.actorUserId) === String(req.auth.sub) &&
          (!existing.requestHash || existing.requestHash === requestFingerprint({ action: "owner_credit", agencyId: req.params.agencyId, actorId: String(req.auth.sub), amountCoins, reason }))) {
        const agency = await Agency.findById(existing.agencyId).lean();
        return res.json({ ok: true, agency: safeAgency(agency), transactionId: String(existing._id), repeated: true });
      }
      return res.status(409).json({ ok: false, message: "معرّف العملية مستخدم لطلب مختلف" });
    }
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر إضافة رصيد الوكالة" });
  }
  finally { await session.endSession(); }
});


// Transfer agency management to another active account; only the verified owner may do this.
router.post("/owner/:agencyId/manager", async (req, res) => {
  const managerUid = Number(req.body.managerUid);
  const reason = String(req.body.reason || "").trim().slice(0, 240);
  if (!Number.isSafeInteger(managerUid) || managerUid < 1) {
    return res.status(400).json({ ok: false, message: "رقم المدير الجديد غير صحيح" });
  }
  if (!reason) return res.status(400).json({ ok: false, message: "سبب تغيير المدير مطلوب" });
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const actor = await requireOwner(req.auth.sub, session);
      if (!validObjectId(req.params.agencyId)) throw httpError(400, "معرّف الوكالة غير صحيح");
      const agency = await Agency.findById(req.params.agencyId).session(session);
      if (!agency) throw httpError(404, "الوكالة غير موجودة");
      const nextManager = await User.findOne({ $or: [{ uid: managerUid }, { legacyUid: String(managerUid) }], status: { $ne: "banned" } }).session(session).select("_id uid legacyUid");
      if (!nextManager) throw httpError(404, "المدير الجديد غير موجود أو موقوف");
      const previousManagerId = String(agency.managerUserId);
      if (previousManagerId === String(nextManager._id)) {
        result = { agency: safeAgency(agency), repeated: true, previousManagerId, nextManagerId: String(nextManager._id) };
        return;
      }

      const previousMembership = await AgencyMembership.findOne({
        agencyId: agency._id, userId: agency.managerUserId, memberType: "manager", status: "active"
      }).session(session);
      if (previousMembership) {
        previousMembership.status = "removed";
        previousMembership.removedAt = new Date();
        previousMembership.removalReason = reason;
        await previousMembership.save({ session });
      }

      let nextMembership = await AgencyMembership.findOne({
        agencyId: agency._id, userId: nextManager._id, memberType: "manager"
      }).session(session);
      if (nextMembership) {
        nextMembership.status = "active";
        nextMembership.invitedBy = actor._id;
        nextMembership.joinedAt = new Date();
        nextMembership.removedAt = null;
        nextMembership.removalReason = "";
        await nextMembership.save({ session });
      } else {
        [nextMembership] = await AgencyMembership.create([{
          agencyId: agency._id, userId: nextManager._id, memberType: "manager",
          status: "active", invitedBy: actor._id
        }], { session });
      }
      agency.managerUserId = nextManager._id;
      await agency.save({ session });
      await audit(session, actor, "agency.manager.transferred", "agency", agency._id, reason, {
        previousManagerId, nextManagerId: String(nextManager._id), nextManagerUid: managerUid
      });
      result = { agency: safeAgency(agency), repeated: false, previousManagerId, nextManagerId: String(nextManager._id) };
    });
    if (result && result.agency) {
      emitAgencyChange(req, "manager-transferred", result.agency);
      const io = req.app.get("io");
      if (io && result.previousManagerId) io.to("user:" + result.previousManagerId).emit("agency:membership-updated", { action: "manager-removed", agencyId: result.agency.id });
      if (io && result.nextManagerId) io.to("user:" + result.nextManagerId).emit("agency:membership-updated", { action: "manager-assigned", agency: result.agency });
    }
    await emitAgencyUpdate(req, { action: "manager-updated", agency: result.agency });
    return res.json({ ok: true, ...result });
  } catch (error) {
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تغيير مدير الوكالة" });
  } finally { await session.endSession(); }
});



router.get("/owner/hosts/:uid/transfers", async (req, res) => {
  try {
    await requireOwner(req.auth.sub);
    const uid = Number(req.params.uid);
    if (!uid) return res.status(400).json({ ok: false, message: "رقم المضيف غير صحيح" });
    const host = await User.findOne({ $or: [{ uid }, { legacyUid: String(uid) }], status: { $ne: "banned" } }).select("_id uid legacyUid").lean();
    if (!host) return res.status(404).json({ ok: false, message: "المضيف غير موجود" });
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const transfers = await HostAgencyTransfer.find({ hostUserId: host._id })
      .populate("fromAgencyId", "agencyCode name")
      .populate("toAgencyId", "agencyCode name")
      .populate("actorUserId", "uid displayName")
      .sort({ createdAt: -1 }).limit(limit).lean();
    return res.json({ ok: true, transfers });
  } catch (error) {
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تحميل سجل نقل المضيف" });
  }
});

router.post("/owner/hosts/:uid/transfer", async (req, res) => {
  const uid = normalizeUid(req.params.uid);
  const targetAgencyId = String(req.body.targetAgencyId || "");
  const reason = String(req.body.reason || "").trim().slice(0, 240);
  let key;
  try { key = idempotencyKey(req); }
  catch (error) { return res.status(error.status).json({ ok: false, message: error.message }); }
  const commissionRateBps = Number(req.body.commissionRateBps || 0);
  if (!Number.isInteger(commissionRateBps) || commissionRateBps < 0 || commissionRateBps > 10000) return res.status(400).json({ ok: false, message: "نسبة العمولة غير صحيحة" });
  const requestHash = requestFingerprint({ action: "host_transfer", uid, targetAgencyId, reason, commissionRateBps, actorId: String(req.auth.sub) });
  if (!Number.isSafeInteger(uid) || uid < 1) return res.status(400).json({ ok: false, message: "رقم المضيف غير صحيح" });
  if (!validObjectId(targetAgencyId)) return res.status(400).json({ ok: false, message: "الوكالة المستهدفة غير صحيحة" });
  if (!reason) return res.status(400).json({ ok: false, message: "سبب نقل المضيف مطلوب" });
  const session = await mongoose.startSession();
  try {
    let result; let hostUserId = null; let hostUid = uid; let targetAgencySnapshot = null;
    await session.withTransaction(async () => {
      const actor = await requireOwner(req.auth.sub, session);
      const prior = await HostAgencyTransfer.findOne({ idempotencyKey: key }).session(session);
      if (prior) {
        if (String(prior.actorUserId) !== String(actor._id) || String(prior.toAgencyId) !== targetAgencyId || prior.requestHash !== requestHash) throw httpError(409, "معرّف النقل مستخدم لطلب مختلف");
        result = { repeated: true, transferId: String(prior._id), fromAgencyId: prior.fromAgencyId ? String(prior.fromAgencyId) : null, toAgencyId: String(prior.toAgencyId) };
        return;
      }
      const host = await User.findOne({ $or: [{ uid }, { legacyUid: String(uid) }], status: { $ne: "banned" } }).session(session).select("_id uid legacyUid");
      if (!host) throw httpError(404, "المضيف غير موجود أو موقوف");
      hostUserId = String(host._id);
      hostUid = host.uid || Number(host.legacyUid) || uid;
      const targetAgency = await Agency.findById(targetAgencyId).session(session);
      if (!targetAgency || targetAgency.type !== "host") throw httpError(404, "وكالة المضيفين المستهدفة غير موجودة");
      if (targetAgency.status !== "active") throw httpError(409, "الوكالة المستهدفة غير نشطة");
      targetAgencySnapshot = { id: String(targetAgency._id), agencyCode: targetAgency.agencyCode, name: targetAgency.name, type: targetAgency.type };
      const current = await AgencyMembership.findOne({
        userId: host._id, memberType: "host", status: "active"
      }).session(session);
      if (current && String(current.agencyId) === String(targetAgency._id)) {
        result = { repeated: true, transferId: null, fromAgencyId: String(targetAgency._id), toAgencyId: String(targetAgency._id) };
        return;
      }
      const fromAgencyId = current ? current.agencyId : null;
      if (current) {
        current.status = "removed";
        current.removedAt = new Date();
        current.removalReason = "نقل إلى وكالة أخرى: " + reason;
        await current.save({ session });
      }
      let nextMembership = await AgencyMembership.findOne({
        agencyId: targetAgency._id, userId: host._id, memberType: "host"
      }).session(session);
      if (nextMembership) {
        nextMembership.status = "active";
        nextMembership.invitedBy = actor._id;
        nextMembership.joinedAt = new Date();
        nextMembership.removedAt = null;
        nextMembership.removalReason = "";
        nextMembership.commissionRateBps = commissionRateBps;
        await nextMembership.save({ session });
      } else {
        [nextMembership] = await AgencyMembership.create([{
          agencyId: targetAgency._id, userId: host._id, memberType: "host",
          status: "active", invitedBy: actor._id,
          commissionRateBps
        }], { session });
      }
      const [transfer] = await HostAgencyTransfer.create([{
        hostUserId: host._id, fromAgencyId, toAgencyId: targetAgency._id,
        actorUserId: actor._id, reason, status: "completed", idempotencyKey: key, requestHash
      }], { session });
      await audit(session, actor, "agency.host.transferred", "user", host._id, reason, {
        uid, fromAgencyId: fromAgencyId ? String(fromAgencyId) : null,
        toAgencyId: String(targetAgency._id), transferId: String(transfer._id)
      });
      result = {
        repeated: false, transferId: String(transfer._id),
        fromAgencyId: fromAgencyId ? String(fromAgencyId) : null,
        toAgencyId: String(targetAgency._id), membershipId: String(nextMembership._id)
      };
    });
    if (result && !result.repeated && hostUserId) {
      const io = req.app.get("io");
      if (io) {
        const update = {
          action: "host-transferred", uid: hostUid, userId: hostUserId,
          fromAgencyId: result.fromAgencyId, toAgency: targetAgencySnapshot,
          membershipId: result.membershipId, updatedAt: new Date().toISOString()
        };
        io.to("user:" + hostUserId).emit("agency:membership-updated", update);
        io.emit("owner:agency-members-updated", update);
        io.emit("agency:members-updated", update);
        io.emit("owner:agencies-updated", update);
      }
    }
    return res.json({ ok: true, ...result });
  } catch (error) {
    if (error && error.code === 11000) {
      const prior = await HostAgencyTransfer.findOne({ idempotencyKey: key }).lean().catch(() => null);
      if (prior && prior.requestHash === requestHash && String(prior.actorUserId) === String(req.auth.sub)) return res.json({ ok: true, repeated: true, transferId: String(prior._id), fromAgencyId: prior.fromAgencyId ? String(prior.fromAgencyId) : null, toAgencyId: String(prior.toAgencyId) });
      return res.status(409).json({ ok: false, message: "تم تحديث ارتباط المضيف بالتزامن؛ أعد تحميل البيانات" });
    }
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر نقل المضيف" });
  } finally { await session.endSession(); }
});


// User self-service join requests. Memberships remain pending until a manager approves them.
router.post("/:agencyId/request", async (req, res) => {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      if (!validObjectId(req.params.agencyId)) throw httpError(400, "معرّف الوكالة غير صحيح");
      const actor = await activeActor(req.auth.sub, session);
      const agency = await Agency.findById(req.params.agencyId).session(session);
      if (!agency || agency.status !== "active") throw httpError(404, "الوكالة غير متاحة");
      if (String(agency.managerUserId) === String(actor._id)) throw httpError(409, "أنت مدير هذه الوكالة بالفعل");
      const memberType = agency.type === "host" ? "host" : "distributor";
      const current = await AgencyMembership.findOne({
        userId: actor._id, memberType: "host", status: "active"
      }).session(session);
      if (memberType === "host" && current) throw httpError(409, "أنت مرتبط بالفعل بوكالة مضيفين نشطة");
      let membership = await AgencyMembership.findOne({
        agencyId: agency._id, userId: actor._id, memberType
      }).session(session);
      if (membership && membership.status === "active") {
        result = { status: "active", repeated: true };
        return;
      }
      if (membership && membership.status === "pending") {
        result = { status: "pending", repeated: true };
        return;
      }
      if (membership) {
        membership.status = "pending";
        membership.invitedBy = agency.managerUserId;
        membership.removedAt = null;
        membership.removalReason = "";
        membership.joinedAt = new Date();
        await membership.save({ session });
      } else {
        [membership] = await AgencyMembership.create([{
          agencyId: agency._id, userId: actor._id, memberType,
          status: "pending", invitedBy: agency.managerUserId
        }], { session });
      }
      result = { status: "pending", repeated: false, requestId: String(membership._id) };
    });
    if (result && !result.repeated) {
      const io = req.app.get("io");
      if (io) {
        const agency = await Agency.findById(req.params.agencyId).select("agencyCode managerUserId").lean();
        const payload = { action: "join-requested", agencyId: req.params.agencyId, agencyCode: agency && agency.agencyCode };
        io.emit("agency:changed", payload);
        io.emit("owner:agency-members-updated", payload);
        if (agency && agency.managerUserId) io.to("user:" + String(agency.managerUserId)).emit("agency:membership-updated", payload);
      }
    }
    if (!result.repeated) {
      const agency = await Agency.findById(req.params.agencyId).select("managerUserId").lean();
      await emitAgencyUpdate(req, { action: "join-requested", agencyId: req.params.agencyId }, [agency && agency.managerUserId, req.auth.sub]);
    }
    return res.status(result.status === "pending" && !result.repeated ? 201 : 200).json({ ok: true, ...result, message: result.status === "active" ? "أنت عضو بالفعل" : "تم إرسال طلب الانضمام للمدير" });
  } catch (error) {
    if (error && error.code === 11000) return res.status(409).json({ ok: false, message: "لديك طلب أو عضوية قائمة بالفعل" });
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر إرسال طلب الانضمام" });
  } finally { await session.endSession(); }
});

router.get("/:agencyId/requests", async (req, res) => {
  try {
    if (!validObjectId(req.params.agencyId)) return res.status(400).json({ ok: false, message: "معرّف الوكالة غير صحيح" });
    const agency = await Agency.findById(req.params.agencyId).lean();
    if (!agency) return res.status(404).json({ ok: false, message: "الوكالة غير موجودة" });
    await agencyAccess(req.auth.sub, agency, ["manager"]);
    const rows = await AgencyMembership.find({ agencyId: agency._id, status: "pending", invitation: { $ne: true } })
      .populate("userId", "uid username displayName avatar").sort({ createdAt: 1 }).limit(300).lean();
    return res.json({ ok: true, requests: rows.filter(row => row.userId).map(row => ({
      uid: row.userId.uid, username: row.userId.username, displayName: row.userId.displayName,
      avatar: row.userId.avatar, memberType: row.memberType, requestedAt: row.createdAt
    })) });
  } catch (error) { return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تحميل طلبات الانضمام" }); }
});

router.patch("/:agencyId/requests/:uid", async (req, res) => {
  const session = await mongoose.startSession();
  try {
    let decision;
    await session.withTransaction(async () => {
      if (!validObjectId(req.params.agencyId)) throw httpError(400, "معرّف الوكالة غير صحيح");
      const agency = await Agency.findById(req.params.agencyId).session(session);
      if (!agency || agency.status !== "active") throw httpError(404, "الوكالة غير متاحة");
      const actor = await activeActor(req.auth.sub, session);
      if (actor.role !== "owner") {
        const manager = await AgencyMembership.exists({ agencyId: agency._id, userId: actor._id, memberType: "manager", status: "active" }).session(session);
        if (!manager) throw httpError(403, "إدارة طلبات الانضمام متاحة لمدير الوكالة فقط");
      }
      const uid = Number(req.params.uid);
      if (!Number.isSafeInteger(uid) || uid < 1) throw httpError(400, "رقم المستخدم غير صحيح");
      const target = await User.findOne({ $or: [{ uid }, { legacyUid: String(uid) }], status: { $ne: "banned" } }).session(session).select("_id uid legacyUid");
      if (!target) throw httpError(404, "لم يتم العثور على الحساب بهذا الـ ID في قاعدة بيانات الخادم أو أن الحساب موقوف");
      const request = await AgencyMembership.findOne({ agencyId: agency._id, userId: target._id, status: "pending" }).session(session);
      if (!request) throw httpError(404, "طلب الانضمام غير موجود");
      const action = String(req.body.action || "");
      if (action === "approve") {
        if (request.memberType === "host") {
          const other = await AgencyMembership.findOne({ userId: target._id, memberType: "host", status: "active" }).session(session);
          if (other) throw httpError(409, "المستخدم مرتبط بالفعل بوكالة مضيفين أخرى");
        }
        request.status = "active"; request.joinedAt = new Date(); request.removedAt = null; request.removalReason = "";
        decision = "approved";
      } else if (action === "reject") {
        request.status = "removed"; request.removedAt = new Date(); request.removalReason = "تم رفض طلب الانضمام";
        decision = "rejected";
      } else throw httpError(400, "قرار الطلب غير صحيح");
      await request.save({ session });
      await audit(session, actor, "agency.join_request." + decision, "agency", agency._id, decision === "approved" ? "قبول طلب انضمام" : "رفض طلب انضمام", { uid, memberType: request.memberType });
    });
    const io = req.app.get("io");
    if (io) {
      const agency = await Agency.findById(req.params.agencyId).select("agencyCode").lean();
      const target = await User.findOne({ $or: [{ uid: Number(req.params.uid) }, { legacyUid: String(req.params.uid) }] }).select("_id").lean();
      const payload = { action: "join-request-" + decision, agencyId: req.params.agencyId, agencyCode: agency && agency.agencyCode, uid: Number(req.params.uid) };
      io.emit("agency:changed", payload);
      io.emit("owner:agency-members-updated", payload);
      if (target) io.to("user:" + String(target._id)).emit("agency:membership-updated", payload);
    }
    const agency = await Agency.findById(req.params.agencyId).select("managerUserId").lean();
    const member = await User.findOne({ $or: [{ uid: Number(req.params.uid) }, { legacyUid: String(req.params.uid) }] }).select("_id").lean();
    await emitAgencyUpdate(req, { action: "join-request-" + decision, agencyId: req.params.agencyId, uid: Number(req.params.uid) }, [agency && agency.managerUserId, member && member._id]);
    return res.json({ ok: true, decision });
  } catch (error) {
    if (error && error.code === 11000) return res.status(409).json({ ok: false, message: "المستخدم مرتبط بالفعل بوكالة مضيفين نشطة" });
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر معالجة طلب الانضمام" });
  } finally { await session.endSession(); }
});

// Public directory for authenticated users: always read active agencies from MongoDB,
// so existing and newly registered accounts see the same current list.
router.get("/discover", async (req, res) => {
  try {
    await activeActor(req.auth.sub);
    const agencies = await Agency.find({ status: "active", type: "host" })
      .select("_id agencyCode name type status packages createdAt")
      .sort({ createdAt: -1 }).limit(500).lean();
    return res.json({ ok: true, agencies: agencies.map(a => ({
      id: String(a._id), agencyCode: a.agencyCode, name: a.name,
      type: a.type, status: a.status,
      packages: (a.packages || []).filter(p => p.active).map(p => ({
        packageId: p.packageId, coins: p.coins, priceMinor: p.priceMinor, currency: p.currency
      })),
      createdAt: a.createdAt
    })) });
  } catch (error) {
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تحميل الوكالات" });
  }
});

router.get("/mine", async (req, res, next) => {
  try {
    await activeActor(req.auth.sub);
    const [memberships, invitations] = await Promise.all([AgencyMembership.find({ userId: req.auth.sub, status: "active" }).populate("agencyId").lean(), AgencyMembership.find({ userId: req.auth.sub, status: "pending", invitation: true }).populate("agencyId").lean()]);
    const mapMembership = m => ({ membership: { type: m.memberType, permissions: m.permissions, status: m.status }, agency: safeAgency(m.agencyId) });
    return res.json({ ok: true, agencies: memberships.filter(m => m.agencyId).map(mapMembership), invitations: invitations.filter(m => m.agencyId).map(mapMembership) });
  } catch (error) { return next(error); }
});

// Accept or reject a pending invitation sent by an agency manager.
router.patch("/:agencyId/invitation", async (req, res) => {
  const session = await mongoose.startSession();
  try {
    let decision, targetUserId, managerUserId;
    await session.withTransaction(async () => {
      if (!validObjectId(req.params.agencyId)) throw httpError(400, "معرّف الوكالة غير صحيح");
      const actor = await activeActor(req.auth.sub, session);
      const agency = await Agency.findById(req.params.agencyId).session(session);
      if (!agency || agency.status !== "active") throw httpError(404, "الوكالة غير متاحة");
      const membership = await AgencyMembership.findOne({ agencyId: agency._id, userId: actor._id, status: "pending", invitation: true }).session(session);
      if (!membership) throw httpError(404, "لا توجد دعوة معلقة لهذه الوكالة");
      const action = String(req.body.action || "");
      if (action === "accept") {
        if (membership.memberType === "host") {
          const other = await AgencyMembership.findOne({ userId: actor._id, memberType: "host", status: "active" }).session(session);
          if (other) throw httpError(409, "أنت مرتبط بالفعل بوكالة مضيفين أخرى");
        }
        membership.status = "active"; membership.invitation = false; membership.joinedAt = new Date(); membership.removedAt = null; membership.removalReason = ""; decision = "accepted";
      } else if (action === "reject") {
        membership.status = "removed"; membership.invitation = false; membership.removedAt = new Date(); membership.removalReason = "رفض المستخدم دعوة الوكالة"; decision = "rejected";
      } else throw httpError(400, "الاختيار غير صحيح");
      await membership.save({ session }); targetUserId = String(actor._id); managerUserId = String(agency.managerUserId);
      await audit(session, actor, "agency.invitation." + decision, "agency", agency._id, decision === "accepted" ? "قبول دعوة وكالة" : "رفض دعوة وكالة", { memberType: membership.memberType });
    });
    await emitAgencyUpdate(req, { action: "invitation-" + decision, agencyId: req.params.agencyId }, [targetUserId, managerUserId]);
    return res.json({ ok: true, decision });
  } catch (error) {
    if (error && error.code === 11000) return res.status(409).json({ ok: false, message: "أنت مرتبط بالفعل بوكالة مضيفين أخرى" });
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تحديث الدعوة" });
  } finally { await session.endSession(); }
});
router.get("/:agencyId/stats", async (req, res) => {
  try {
    if (!validObjectId(req.params.agencyId)) return res.status(400).json({ ok: false, message: "معرّف الوكالة غير صحيح" });
    const agency = await Agency.findById(req.params.agencyId).lean();
    if (!agency || agency.type !== "host") return res.status(404).json({ ok: false, message: "وكالة المضيفين غير موجودة" });
    await agencyAccess(req.auth.sub, agency, ["manager"]);
    const [members, manager] = await Promise.all([
      AgencyMembership.find({ agencyId: agency._id, memberType: "host", status: "active" }).select("userId joinedAt").lean(),
      User.findById(agency.managerUserId).select("uid username displayName avatar status").lean()
    ]);
    const ids = members.map(m => m.userId).filter(Boolean);
    const [totals, daily] = ids.length ? await Promise.all([
      WalletTransaction.aggregate([
        { $match: { to: { $in: ids }, type: "gift" } },
        { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } }
      ]),
      WalletTransaction.aggregate([
        { $match: { to: { $in: ids }, type: "gift" } },
        { $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: "UTC" } },
          total: { $sum: "$amount" }, count: { $sum: 1 }
        } },
        { $sort: { _id: -1 } }, { $limit: 90 }
      ])
    ]) : [[], []];
    return res.json({
      ok: true,
      agency: { id: String(agency._id), name: agency.name, agencyCode: agency.agencyCode },
      manager: manager ? { uid: manager.uid, username: manager.username, displayName: manager.displayName, status: manager.status } : null,
      hostCount: ids.length,
      totalGifts: Number(totals[0] && totals[0].total) || 0,
      giftCount: Number(totals[0] && totals[0].count) || 0,
      dailyGifts: daily.map(row => ({ date: row._id, total: Number(row.total) || 0, count: Number(row.count) || 0 }))
    });
  } catch (error) {
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تحميل إحصائيات الوكالة" });
  }
});

router.get("/:agencyId/hosts/:uid/gifts", async (req, res) => {
  try {
    if (!validObjectId(req.params.agencyId)) return res.status(400).json({ ok: false, message: "معرّف الوكالة غير صحيح" });
    const uid = normalizeUid(req.params.uid);
    if (!uid) return res.status(400).json({ ok: false, message: "رقم المضيف غير صحيح" });
    const agency = await Agency.findById(req.params.agencyId).lean();
    if (!agency || agency.type !== "host") return res.status(404).json({ ok: false, message: "وكالة المضيفين غير موجودة" });
    const host = await User.findOne({ $or: [{ uid }, { legacyUid: String(uid) }] })
      .select("_id uid legacyUid username displayName avatar status").lean();
    if (!host) return res.status(404).json({ ok: false, message: "المضيف غير موجود" });
    const membership = await AgencyMembership.findOne({
      agencyId: agency._id, userId: host._id, memberType: "host", status: "active"
    }).lean();
    if (!membership) return res.status(403).json({ ok: false, message: "هذا الحساب ليس مضيفًا نشطًا في وكالتك" });
    const isSelf = String(host._id) === String(req.auth.sub);
    if (!isSelf) await agencyAccess(req.auth.sub, agency, ["manager"]);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const [gifts, totals, daily] = await Promise.all([
      WalletTransaction.find({ to: host._id, type: "gift" })
        .populate("from", "uid username displayName").sort({ createdAt: -1 }).limit(limit).lean(),
      WalletTransaction.aggregate([
        { $match: { to: host._id, type: "gift" } },
        { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } }
      ]),
      WalletTransaction.aggregate([
        { $match: { to: host._id, type: "gift", createdAt: { $gte: membership.joinedAt || agency.createdAt } } },
        { $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: "UTC" } },
          total: { $sum: "$amount" }, count: { $sum: 1 }
        } },
        { $sort: { _id: -1 } }, { $limit: 90 }
      ])
    ]);
    const joinedAt = membership.joinedAt || agency.createdAt;
    const daysActive = Math.max(1, Math.floor((Date.now() - new Date(joinedAt).getTime()) / 86400000) + 1);
    return res.json({
      ok: true,
      host: { uid: host.uid || Number(host.legacyUid) || uid, username: host.username, displayName: host.displayName, avatar: host.avatar, status: host.status },
      agency: { id: String(agency._id), agencyCode: agency.agencyCode, name: agency.name },
      joinedAt, daysActive,
      totalGifts: Number(totals[0] && totals[0].total) || 0,
      giftCount: Number(totals[0] && totals[0].count) || 0,
      dailyGifts: daily.map(row => ({ date: row._id, total: Number(row.total) || 0, count: Number(row.count) || 0 })),
      gifts: gifts.map(g => ({
        amount: Number(g.amount) || 0,
        fromName: g.from && (g.from.displayName || g.from.username) || g.actorName || "مستخدم",
        fromUid: g.from && (g.from.uid || Number(g.from.legacyUid)) || null,
        createdAt: g.createdAt
      }))
    });
  } catch (error) {
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تحميل سجل هدايا المضيف" });
  }
});

router.get("/:agencyId/members", async (req, res, next) => {
  try {
    if (!validObjectId(req.params.agencyId)) return res.status(400).json({ ok: false, message: "معرّف الوكالة غير صحيح" });
    const agency = await Agency.findById(req.params.agencyId).lean();
    if (!agency) return res.status(404).json({ ok: false, message: "الوكالة غير موجودة" });
    await agencyAccess(req.auth.sub, agency, ["manager"]);
    const rows = await AgencyMembership.find({ agencyId: agency._id, status: "active" })
      .populate("userId", "uid username displayName avatar status").sort({ createdAt: -1 }).limit(500).lean();
    return res.json({ ok: true, members: rows.filter(m => m.userId).map(m => ({
      uid: m.userId.uid, username: m.userId.username, displayName: m.userId.displayName,
      avatar: m.userId.avatar, accountStatus: m.userId.status, memberType: m.memberType,
      status: m.status, permissions: m.permissions, commissionRateBps: m.commissionRateBps,
      joinedAt: m.joinedAt
    })) });
  } catch (error) { return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تحميل أعضاء الوكالة" }); }
});

router.post("/:agencyId/members", async (req, res) => {
  const session = await mongoose.startSession();
  try {
    let result; let repeated = false; let targetUserId = null; let targetUid = null; let agencySnapshot = null;
    await session.withTransaction(async () => {
      if (!validObjectId(req.params.agencyId)) throw httpError(400, "معرّف الوكالة غير صحيح");
      const agency = await Agency.findById(req.params.agencyId).session(session);
      if (!agency) throw httpError(404, "الوكالة غير موجودة");
      if (agency.status !== "active") throw httpError(409, "لا يمكن إضافة أعضاء لوكالة غير نشطة");
      const actor = await activeActor(req.auth.sub, session);
      const isOwner = actor.role === "owner";
      if (!isOwner) {
        const manager = await AgencyMembership.exists({ agencyId: agency._id, userId: actor._id, memberType: "manager", status: "active" }).session(session);
        if (!manager) throw httpError(403, "إضافة الأعضاء متاحة لمالك التطبيق أو مدير الوكالة");
      }
      const uid = normalizeUid(req.body.uid);
      if (!uid) throw httpError(400, "رقم المستخدم غير صحيح");
      const target = await User.findOne({ $or: [{ uid }, { legacyUid: String(uid) }], status: { $ne: "banned" } }).session(session).select("_id uid legacyUid role");
      if (!target) throw httpError(404, "لم يتم العثور على الحساب بهذا الـ ID في قاعدة بيانات الخادم أو أن الحساب موقوف");
      targetUserId = String(target._id);
      targetUid = target.uid || Number(target.legacyUid) || uid;
      agencySnapshot = { id: String(agency._id), agencyCode: agency.agencyCode, name: agency.name, type: agency.type };
      if (String(target._id) === String(agency.managerUserId)) throw httpError(409, "مدير الوكالة مسجل بالفعل");
      const memberType = agency.type === "host" ? "host" : "distributor";
      const rate = Number(req.body.commissionRateBps || 0);
      if (!Number.isInteger(rate) || rate < 0 || rate > 10000) throw httpError(400, "نسبة العمولة غير صحيحة");
      const existing = await AgencyMembership.findOne({ agencyId: agency._id, userId: target._id, memberType }).session(session);
      if (existing && existing.status === "active") {
        if (existing.commissionRateBps !== rate) throw httpError(409, "المستخدم عضو بالفعل بنسبة عمولة مختلفة");
        result = existing; repeated = true; return;
      }
      if (existing && existing.status === "pending" && existing.invitation === true) { result = existing; repeated = true; return; }
      if (existing) {
        existing.status = "pending"; existing.invitation = true; existing.invitedBy = actor._id;
        existing.joinedAt = new Date(); existing.removedAt = null; existing.removalReason = "";
        existing.commissionRateBps = rate; await existing.save({ session }); result = existing;
      } else {
        [result] = await AgencyMembership.create([{ agencyId: agency._id, userId: target._id, memberType, status: "pending", invitation: true, invitedBy: actor._id, commissionRateBps: rate }], { session });
      }
      await audit(session, actor, "agency.member.added", "agency", agency._id, req.body.reason || "إضافة عضو", { uid, memberType });
    });
    if (!repeated && targetUserId) {
      const io = req.app.get("io");
      if (io) {
        const update = {
          action: "member-invited", uid: targetUid, userId: targetUserId,
          agency: agencySnapshot, memberType: result.memberType,
          status: result.status, invitation: true, membershipId: String(result._id),
          updatedAt: new Date().toISOString()
        };
        io.to("user:" + targetUserId).emit("agency:membership-updated", update);
        io.emit("owner:agency-members-updated", update);
        io.emit("agency:members-updated", update);
        io.emit("agency:changed", update);
      }
    }
    return res.status(repeated ? 200 : 202).json({ ok: true, membershipId: String(result._id), repeated, status: result.status, invitation: true, message: repeated ? "الدعوة موجودة بالفعل" : "تم إرسال الدعوة إلى حساب المستخدم" });
  } catch (error) {
    if (error && error.code === 11000) return res.status(409).json({ ok: false, message: "المستخدم مرتبط بالفعل بوكالة مضيفين نشطة" });
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر إضافة العضو" });
  } finally { await session.endSession(); }
});

router.post("/:agencyId/members/:uid/remove", async (req, res) => {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      if (!validObjectId(req.params.agencyId)) throw httpError(400, "معرّف الوكالة غير صحيح");
      const agency = await Agency.findById(req.params.agencyId).session(session);
      if (!agency) throw httpError(404, "الوكالة غير موجودة");
      const actor = await activeActor(req.auth.sub, session);
      const isOwner = actor.role === "owner";
      if (!isOwner) {
        const manager = await AgencyMembership.exists({ agencyId: agency._id, userId: actor._id, memberType: "manager", status: "active" }).session(session);
        if (!manager) throw httpError(403, "ليس لديك صلاحية إزالة الأعضاء");
      }
      const uid = Number(req.params.uid);
      const target = await User.findOne({ $or: [{ uid }, { legacyUid: String(uid) }] }).session(session).select("_id uid legacyUid");
      if (!target) throw httpError(404, "المستخدم غير موجود");
      if (String(target._id) === String(agency.managerUserId)) throw httpError(403, "تغيير مدير الوكالة يتم من لوحة المالك");
      const member = await AgencyMembership.findOne({ agencyId: agency._id, userId: target._id }).session(session);
      if (!member) throw httpError(404, "العضوية غير موجودة");
      if (member.status === "removed") return;
      if (member.status !== "active") throw httpError(409, "حالة العضوية لا تسمح بالإزالة");
      member.status = "removed"; member.removedAt = new Date();
      member.removalReason = String(req.body.reason || "").trim().slice(0, 240);
      await member.save({ session });
      await audit(session, actor, "agency.member.removed", "agency", agency._id, member.removalReason || "إزالة عضو", { uid, memberType: member.memberType });
    });
    emitAgencyChange(req, "member-removed", { id: req.params.agencyId }, { uid: Number(req.params.uid) });
    const agency = await Agency.findById(req.params.agencyId).select("managerUserId").lean();
    const member = await User.findOne({ $or: [{ uid: Number(req.params.uid) }, { legacyUid: String(req.params.uid) }] }).select("_id").lean();
    await emitAgencyUpdate(req, { action: "member-removed", agencyId: req.params.agencyId, uid: Number(req.params.uid) }, [agency && agency.managerUserId, member && member._id]);
    return res.json({ ok: true });
  } catch (error) { return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر إزالة العضو" }); }
  finally { await session.endSession(); }
});

router.post("/:agencyId/charge", async (req, res) => {
  const uid = Number(req.body.uid);
  const packageId = String(req.body.packageId || "");
  let key;
  try { key = idempotencyKey(req); } catch (error) { return res.status(error.status).json({ ok: false, message: error.message }); }
  if (!Number.isSafeInteger(uid) || uid < 1 || !/^[A-Za-z0-9_-]{1,40}$/.test(packageId)) return res.status(400).json({ ok: false, message: "بيانات الشحن غير صحيحة" });
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      if (!validObjectId(req.params.agencyId)) throw httpError(400, "معرّف الوكالة غير صحيح");
      const actor = await activeActor(req.auth.sub, session);
      const agency = await Agency.findById(req.params.agencyId).session(session);
      if (!agency || agency.type !== "recharge") throw httpError(404, "وكالة الشحن غير موجودة");
      if (agency.status !== "active") throw httpError(409, "وكالة الشحن موقوفة");
      if (String(agency.managerUserId) !== String(actor._id)) throw httpError(403, "الشحن متاح من حساب مدير وكالة الشحن فقط");
      const pkg = agency.packages.find(p => p.packageId === packageId && p.active);
      if (!pkg) throw httpError(404, "باقة الشحن غير متاحة");
      const target = await User.findOne({ $or: [{ uid }, { legacyUid: String(uid) }], status: { $ne: "banned" } }).session(session).select("_id uid legacyUid coins username displayName");
      if (!target) throw httpError(404, "المستخدم غير موجود أو موقوف");
      if (String(target._id) === String(actor._id)) throw httpError(409, "لا يمكن شحن حساب مدير الوكالة نفسه");
      const targetRechargeAgency = await Agency.findOne({ type: "recharge", status: { $in: ["active", "pending", "suspended"] }, managerUserId: target._id }).select("_id").session(session).lean();
      const targetAgencyMembership = await AgencyMembership.findOne({ userId: target._id, status: "active", memberType: { $in: ["manager", "distributor"] } }).select("_id").session(session).lean();
      if (targetRechargeAgency || targetAgencyMembership) throw httpError(409, "الشحن متاح للمستخدمين العاديين فقط، ولا يمكن شحن حسابات الوكالات");
      const fingerprint = requestFingerprint({ action: "user_charge", agencyId: String(agency._id), actorId: String(actor._id), targetId: String(target._id), packageId, coins: pkg.coins });
      const existing = await AgencyLedger.findOne({ idempotencyKey: key }).session(session);
      if (existing) {
        if (String(existing.agencyId) !== String(agency._id) || String(existing.targetUserId) !== String(target._id) || existing.type !== "user_charge" || existing.amountCoins !== pkg.coins || String(existing.actorUserId) !== String(actor._id) || (existing.requestHash && existing.requestHash !== fingerprint)) throw httpError(409, "معرّف العملية مستخدم لطلب شحن مختلف");
        const [currentTarget, currentManager] = await Promise.all([User.findById(target._id).session(session).select("coins"), User.findById(actor._id).session(session).select("coins")]);
        result = { coins: currentTarget.coins, managerCoins: currentManager.coins, transactionId: String(existing._id), repeated: true };
        return;
      }
      const managerBefore = Number(actor.coins) || 0;
      const updatedManager = await User.findOneAndUpdate({ _id: actor._id, status: "active", coins: { $gte: pkg.coins } }, { $inc: { coins: -pkg.coins } }, { new: true, session, projection: { coins: 1, uid: 1 } });
      if (!updatedManager) throw httpError(409, "رصيد العملات في حساب مدير وكالة الشحن غير كافٍ");
      const updatedUser = await User.findOneAndUpdate({ _id: target._id, status: "active" }, { $inc: { coins: pkg.coins } }, { new: true, session, projection: { coins: 1, uid: 1, username: 1, displayName: 1 } });
      if (!updatedUser) throw httpError(409, "تعذر تحديث محفظة المستخدم");
      await Promise.all([
        Wallet.updateOne({ userId: actor._id }, { $set: { balance: updatedManager.coins } }, { upsert: true, session }),
        Wallet.updateOne({ userId: target._id }, { $set: { balance: updatedUser.coins } }, { upsert: true, session })
      ]);
      const [walletTx] = await WalletTransaction.create([{
        from: actor._id, to: target._id, actorUserId: actor._id, targetUserId: target._id,
        actorName: actor.displayName || actor.username || "", targetName: updatedUser.displayName || updatedUser.username || "",
        beforeBalance: Number(updatedUser.coins) - pkg.coins, afterBalance: Number(updatedUser.coins),
        amount: pkg.coins, type: "agency_charge", description: "شحن عبر وكالة " + agency.agencyCode,
        idempotencyKey: key
      }], { session });
      const commissionMinor = Math.floor(pkg.priceMinor * pkg.commissionRateBps / 10000);
      const [entry] = await AgencyLedger.create([{
        agencyId: agency._id, actorUserId: actor._id, targetUserId: target._id,
        type: "user_charge", direction: "debit", amountCoins: pkg.coins,
        balanceBefore: managerBefore, balanceAfter: updatedManager.coins,
        amountMinor: pkg.priceMinor, currency: pkg.currency, commissionMinor,
        description: "شحن المستخدم ID " + uid + " من رصيد مدير الوكالة عبر الباقة " + packageId,
        idempotencyKey: key, referenceId: String(walletTx._id), requestHash: fingerprint
      }], { session });
      result = { coins: updatedUser.coins, managerCoins: updatedManager.coins, transactionId: String(entry._id), walletTransactionId: String(walletTx._id), repeated: false };
    });
    const io = req.app.get("io");
    if (io && result) {
      io.to("user:" + String(req.auth.sub)).emit("wallet:updated", { coins: result.managerCoins });
      const target = await User.findOne({ $or: [{ uid }, { legacyUid: String(uid) }] }).select("_id uid legacyUid").lean();
      if (target) {
        io.to("user:" + String(target._id)).emit("wallet:updated", { uid, coins: result.coins });
        await emitAgencyUpdate(req, { action: "user-charged", agencyId: req.params.agencyId, uid, coins: result.coins, managerCoins: result.managerCoins }, [target._id, req.auth.sub]);
      }
      emitAgencyChange(req, result.repeated ? "charge-replayed" : "charged", { id: req.params.agencyId }, { uid, coins: result.coins, managerCoins: result.managerCoins });
      io.emit("agency:ledger-updated", { agencyId: req.params.agencyId, transactionId: result.transactionId });
    }
    return res.json({ ok: true, ...result });
  } catch (error) {
    if (error && error.code === 11000) {
      try {
        const [existing, target, manager, agency] = await Promise.all([
          AgencyLedger.findOne({ idempotencyKey: key }).lean(),
          User.findOne({ $or: [{ uid }, { legacyUid: String(uid) }] }).select("_id uid legacyUid coins").lean(),
          User.findById(req.auth.sub).select("coins").lean(),
          Agency.findById(req.params.agencyId).select("packages type managerUserId").lean()
        ]);
        const pkg = agency && agency.packages.find(p => p.packageId === packageId && p.active);
        if (existing && target && manager && agency && agency.type === "recharge" && String(agency.managerUserId) === String(req.auth.sub) && pkg &&
            String(existing.agencyId) === String(agency._id) && String(existing.targetUserId) === String(target._id) && String(existing.actorUserId) === String(req.auth.sub) &&
            existing.type === "user_charge" && existing.amountCoins === pkg.coins &&
            (!existing.requestHash || existing.requestHash === requestFingerprint({ action: "user_charge", agencyId: String(agency._id), actorId: String(req.auth.sub), targetId: String(target._id), packageId, coins: pkg.coins }))) {
          return res.json({ ok: true, coins: target.coins, managerCoins: manager.coins, transactionId: String(existing._id), repeated: true });
        }
        return res.status(409).json({ ok: false, message: "معرّف العملية مستخدم لطلب مختلف" });
      } catch (_recoveryError) {
        return res.status(503).json({ ok: false, message: "تعذر تأكيد نتيجة الشحن؛ أعد المحاولة بنفس المعرّف" });
      }
    }
    return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تنفيذ شحن الوكالة" });
  } finally { await session.endSession(); }
});

router.get("/:agencyId/ledger", async (req, res) => {
  try {
    if (!validObjectId(req.params.agencyId)) return res.status(400).json({ ok: false, message: "معرّف الوكالة غير صحيح" });
    const agency = await Agency.findById(req.params.agencyId).lean();
    if (!agency) return res.status(404).json({ ok: false, message: "الوكالة غير موجودة" });
    await agencyAccess(req.auth.sub, agency, ["manager"]);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const entries = await AgencyLedger.find({ agencyId: agency._id }).sort({ createdAt: -1 }).limit(limit).lean();
    return res.json({ ok: true, entries });
  } catch (error) { return res.status(error.status || 500).json({ ok: false, message: error.status ? error.message : "تعذر تحميل كشف الوكالة" }); }
});

module.exports = router;
