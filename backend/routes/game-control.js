"use strict";
const express = require("express");
const User = require("../models/User");
const AppGamePolicy = require("../models/AppGamePolicy");
const GameRound = require("../models/GameRound");
const GameIssueReport = require("../models/GameIssueReport");
const requireAuth = require("../middleware/requireAuth");
const AdminAuditLog = require("../models/AdminAuditLog");

const router = express.Router();
router.use(requireAuth);
const GAMES = [
  { id: "slot-777", name: "سلوت 777" },
  { id: "ocean-storm", name: "عاصفة المحيط" },
  { id: "wheel-animals", name: "عجلة الحيوانات" },
  { id: "cleopatra-gold", name: "ذهب كليوباترا" },
  { id: "fruit-luck", name: "فواكه الحظ" },
  { id: "rocket-crash", name: "الصاروخ" },
  { id: "big-warrior", name: "المحارب الكبير" }
];
async function ownerOnly(req, res, next) {
  try {
    const user = await User.findById(req.auth.sub).select("role status");
    if (!user || user.status !== "active" || user.role !== "owner")
      return res.status(403).json({ ok: false, message: "هذا الإجراء متاح لمالك التطبيق فقط" });
    req.owner = user; return next();
  } catch (error) { return next(error); }
}
function policyGames(policy) {
  const stored = policy && policy.games ? policy.games : {};
  return GAMES.map(game => {
    const value = stored instanceof Map ? stored.get(game.id) : stored[game.id];
    return { ...game, enabled: !(value && value.enabled === false), targetPayoutRate: value && Number.isFinite(value.targetPayoutRate) ? value.targetPayoutRate : null };
  });
}
router.get("/status", async (_req, res, next) => {
  try { return res.json({ ok: true, games: policyGames(await AppGamePolicy.findById("global").lean()) }); }
  catch (error) { return next(error); }
});
router.get("/policy", ownerOnly, async (_req, res, next) => {
  try { return res.json({ ok: true, games: policyGames(await AppGamePolicy.findById("global").lean()) }); }
  catch (error) { return next(error); }
});
router.get("/health", ownerOnly, async (_req, res, next) => {
  try {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [rounds, issues] = await Promise.all([
      GameRound.aggregate([
        { $match: { createdAt: { $gte: since }, status: { $in: ["accepted", "settled", "lost"] } } },
        { $group: { _id: "$gameId", rounds: { $sum: 1 }, bets: { $sum: "$bet" }, payouts: { $sum: "$payout" },
          wins: { $sum: { $cond: [{ $and: [{ $eq: ["$status", "settled"] }, { $gt: ["$payout", 0] }] }, 1, 0] } },
          losses: { $sum: { $cond: [{ $eq: ["$status", "lost"] }, 1, 0] } },
          pending: { $sum: { $cond: [{ $eq: ["$status", "accepted"] }, 1, 0] } } } }
      ]),
      GameIssueReport.aggregate([
        { $match: { createdAt: { $gte: since }, status: { $in: ["open", "investigating"] } } },
        { $group: { _id: "$gameId", openIssues: { $sum: 1 }, criticalIssues: { $sum: { $cond: [{ $eq: ["$severity", "critical"] }, 1, 0] } } } }
      ])
    ]);
    const roundMap = new Map(rounds.map(x => [x._id, x]));
    const issueMap = new Map(issues.map(x => [x._id, x]));
    const games = policyGames(await AppGamePolicy.findById("global").lean()).map(game => {
      const r = roundMap.get(game.id) || {}, i = issueMap.get(game.id) || {};
      return { ...game, rounds: r.rounds || 0, bets: r.bets || 0, payouts: r.payouts || 0,
        net: (r.bets || 0) - (r.payouts || 0), wins: r.wins || 0, losses: r.losses || 0,
        pending: r.pending || 0, openIssues: i.openIssues || 0, criticalIssues: i.criticalIssues || 0,
        payoutRate: r.bets > 0 ? Math.round((r.payouts / r.bets) * 10000) / 100 : null };
    });
    return res.json({ ok: true, periodHours: 24, games });
  } catch (error) { return next(error); }
});
router.post("/reports", async (req, res, next) => {
  try {
    const gameId = String(req.body && req.body.gameId || "");
    const game = GAMES.find(item => item.id === gameId);
    const message = String(req.body && req.body.message || "").trim().slice(0, 1000);
    if (!game) return res.status(400).json({ ok: false, message: "اللعبة غير معروفة" });
    if (message.length < 5) return res.status(400).json({ ok: false, message: "اكتب وصفًا أوضح للمشكلة" });
    const category = ["crash", "result", "wallet", "performance", "display", "other"].includes(req.body.category) ? req.body.category : "other";
    const severity = ["low", "medium", "high", "critical"].includes(req.body.severity) ? req.body.severity : "medium";
    const report = await GameIssueReport.create({
      gameId, userId: req.auth.sub, roundId: String(req.body.roundId || "").slice(0, 100),
      category, severity, message,
      appVersion: String(req.body.appVersion || "").slice(0, 40),
      device: String(req.body.device || "").slice(0, 120)
    });
    return res.status(201).json({ ok: true, reportId: report._id });
  } catch (error) { return next(error); }
});
router.get("/reports", ownerOnly, async (req, res, next) => {
  try {
    const status = ["open", "investigating", "resolved", "ignored"].includes(req.query.status) ? req.query.status : "";
    const filter = status ? { status } : {};
    const [reports, total] = await Promise.all([
      GameIssueReport.find(filter).sort({ createdAt: -1 }).limit(100).populate("userId", "uid username displayName").lean(),
      GameIssueReport.countDocuments(filter)
    ]);
    return res.json({ ok: true, total, reports: reports.map(r => ({ ...r, user: r.userId ? {
      uid: r.userId.uid, username: r.userId.username, displayName: r.userId.displayName
    } : null, userId: undefined })) });
  } catch (error) { return next(error); }
});
router.put("/reports/:reportId", ownerOnly, async (req, res, next) => {
  try {
    const status = String(req.body && req.body.status || "");
    if (!["open", "investigating", "resolved", "ignored"].includes(status))
      return res.status(400).json({ ok: false, message: "حالة البلاغ غير صحيحة" });
    const report = await GameIssueReport.findByIdAndUpdate(req.params.reportId, {
      $set: { status, ownerNote: String(req.body.note || "").slice(0, 500),
        reviewedBy: req.auth.sub, reviewedAt: new Date() }
    }, { new: true });
    if (!report) return res.status(404).json({ ok: false, message: "البلاغ غير موجود" });
    await AdminAuditLog.create({ actorUserId: req.auth.sub, action: "game.issue_reviewed", targetType: "game_issue", targetId: String(report._id), reason: status, metadata: { gameId: report.gameId, status } });
    return res.json({ ok: true, report: { id: report._id, status: report.status } });
  } catch (error) { return next(error); }
});
router.put("/:gameId/return-target", ownerOnly, async (req, res, next) => {
  try {
    const game = GAMES.find(item => item.id === String(req.params.gameId));
    if (!game) return res.status(404).json({ ok: false, message: "اللعبة غير موجودة" });
    const target = req.body && req.body.targetPayoutRate;
    if (target !== null && (!Number.isFinite(target) || target < 0 || target > 1000))
      return res.status(400).json({ ok: false, message: "حدد معدل عائد مستهدف بين 0 و1000%" });
    const value = target === null ? null : Math.round(target * 100) / 100;
    const now = new Date();
    const update = {
      ["games." + game.id + ".targetPayoutRate"]: value,
      ["games." + game.id + ".updatedAt"]: now,
      ["games." + game.id + ".updatedBy"]: req.auth.sub,
      updatedAt: now
    };
    await AppGamePolicy.findOneAndUpdate({ _id: "global" }, { $set: update }, { new: true, upsert: true, setDefaultsOnInsert: true });
    await AdminAuditLog.create({
      actorUserId: req.auth.sub, action: "game.return_target_updated", targetType: "game",
      targetId: game.id, reason: "تحديث مؤشر العائد المستهدف",
      metadata: { targetPayoutRate: value, affectsOutcomes: false }
    });
    const io = req.app.get("io");
    if (io) io.emit("owner:policy-updated", { kind: "game-return-target", gameId: game.id, targetPayoutRate: value });
    return res.json({ ok: true, gameId: game.id, targetPayoutRate: value, affectsOutcomes: false });
  } catch (error) { return next(error); }
});
router.put("/:gameId", ownerOnly, async (req, res, next) => {
  try {
    const game = GAMES.find(item => item.id === String(req.params.gameId));
    if (!game) return res.status(404).json({ ok: false, message: "اللعبة غير موجودة" });
    if (typeof req.body.enabled !== "boolean") return res.status(400).json({ ok: false, message: "حدد حالة تشغيل اللعبة" });
    const update = { ["games." + game.id + ".enabled"]: req.body.enabled,
      ["games." + game.id + ".updatedAt"]: new Date(), ["games." + game.id + ".updatedBy"]: req.auth.sub, updatedAt: new Date() };
    const policy = await AppGamePolicy.findOneAndUpdate({ _id: "global" }, { $set: update }, { new: true, upsert: true, setDefaultsOnInsert: true }).lean();
    await AdminAuditLog.create({ actorUserId: req.auth.sub, action: "game.policy_updated", targetType: "game", targetId: game.id, reason: req.body.enabled ? "تفعيل اللعبة" : "إيقاف اللعبة", metadata: { enabled: req.body.enabled } });
    const value = policy.games instanceof Map ? policy.games.get(game.id) : policy.games[game.id];
    const updatedGame = { ...game, enabled: !(value && value.enabled === false) };
    const io = req.app.get("io");
    if (io) io.emit("owner:policy-updated", { kind: "game-control", game: updatedGame });
    return res.json({ ok: true, game: updatedGame });
  } catch (error) { return next(error); }
});
module.exports = router;
