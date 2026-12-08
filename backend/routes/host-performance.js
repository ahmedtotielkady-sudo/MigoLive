const express = require("express");
const requireAuth = require("../middleware/requireAuth");
const RoomActivity = require("../models/RoomActivity");
const User = require("../models/User");
const Agency = require("../models/Agency");
const AgencyMembership = require("../models/AgencyMembership");
const WalletTransaction = require("../models/WalletTransaction");

const router = express.Router();
router.use(requireAuth);

function monthWindow(value) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(value || ""));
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
    const user = await User.findById(req.auth.sub).select("_id uid displayName username").lean();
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
    const days = [...dailyMs.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, ms]) => ({
      date, active: ms > 0, minutes: Math.floor(ms / 60_000), hours: Number((ms / 3_600_000).toFixed(2))
    }));
    return res.json({
      ok: true,
      month: window.key,
      host: { uid: user.uid, name: user.displayName || user.username || String(user.uid) },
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

router.monthWindow = monthWindow;
module.exports = router;
