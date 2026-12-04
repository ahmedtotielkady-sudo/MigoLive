"use strict";
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const User = require("../models/User");
const Device = require("../models/Device");
const { getDeviceIdentity } = require("../utils/device");
const MaintenancePolicy = require("../models/MaintenancePolicy");

module.exports = async function maintenanceGate(req, res, next) {
  try {
    const path = String(req.path || "");
    // Keep health checks, public maintenance status, and login available so the
    // owner can authenticate and end maintenance. Registration remains blocked.
    if (path === "/health" || path === "/maintenance/status" || path === "/auth/login") return next();

    const policy = await MaintenancePolicy.findById("global").lean();
    const now = new Date();
    const active = !!(policy && policy.enabled === true &&
      (!policy.startsAt || now >= new Date(policy.startsAt)) &&
      (!policy.endsAt || now < new Date(policy.endsAt)));
    if (!active) return next();

    const header = String(req.headers.authorization || "");
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (token) {
      try {
        const claims = jwt.verify(token, process.env.JWT_SECRET, {
          issuer: "migolive-api", audience: "migolive-app"
        });
        let deviceMatches = true;
        const device = getDeviceIdentity(req);
        const rawDeviceId = String(req.headers["x-migo-device-id"] || "").trim().slice(0, 256);
        const jwtSecret = String(process.env.JWT_SECRET || "");
        const legacyDeviceKey = rawDeviceId && jwtSecret.length >= 32
          ? crypto.createHmac("sha256", jwtSecret).update(rawDeviceId).digest("hex")
          : null;
        const acceptedDeviceKeys = new Set([device && device.deviceKey, legacyDeviceKey].filter(Boolean));
        if (claims.did && !acceptedDeviceKeys.has(claims.did)) deviceMatches = false;
        if (deviceMatches && acceptedDeviceKeys.size &&
            await Device.exists({ deviceKey: { $in: [...acceptedDeviceKeys] }, blocked: true })) deviceMatches = false;
        const owner = claims.sid && deviceMatches ? await User.findOne({
          _id: claims.sub, role: "owner", status: "active",
          activeSessionId: claims.sid, activeSessionExpiresAt: { $gt: now }
        }).select("_id").lean() : null;
        if (owner) return next();
      } catch (_) {}
    }
    return res.status(503).set("Retry-After", "300").json({
      ok: false, code: "MAINTENANCE_MODE",
      message: policy.message || "التطبيق متوقف مؤقتًا للصيانة. سنعود للعمل قريبًا.",
      startsAt: policy.startsAt || null, endsAt: policy.endsAt || null,
      serverTime: now.toISOString(), timezone: "Africa/Cairo"
    });
  } catch (error) { return next(error); }
};
