"use strict";
const crypto = require("crypto");
const Device = require("../models/Device");

function header(req, name, max = 120) {
  return String(req.headers[name] || "").trim().slice(0, max);
}
function getDeviceIdentity(req) {
  const rawId = header(req, "x-migo-device-id", 256);
  if (!rawId) return null;
  const jwtSecret = String(process.env.JWT_SECRET || "");
  const secret = String(process.env.DEVICE_HASH_SECRET || jwtSecret);
  if (secret.length < 32) return null;
  const deviceKey = crypto.createHmac("sha256", secret).update(rawId).digest("hex");
  // A second stable fingerprint derived from the shared JWT secret lets tokens
  // survive requests routed to another API replica with a different optional
  // DEVICE_HASH_SECRET. The raw device ID is never stored in MongoDB or the JWT.
  const compatibilityKey = jwtSecret.length >= 32
    ? crypto.createHmac("sha256", jwtSecret).update(rawId).digest("hex")
    : null;
  return {
    deviceKey,
    compatibilityKey,
    platform: header(req, "x-migo-device-platform", 32) || "unknown",
    model: header(req, "x-migo-device-model", 120) || "غير معروف",
    manufacturer: header(req, "x-migo-device-manufacturer", 80),
    osVersion: header(req, "x-migo-os-version", 40),
    appVersion: header(req, "x-migo-app-version", 32),
    userAgent: header(req, "user-agent", 400)
  };
}
async function registerDevice(req, user) {
  const info = getDeviceIdentity(req);
  if (!info) return { deviceKey: null, blocked: false };
  const identityKeys = [...new Set([info.deviceKey, info.compatibilityKey].filter(Boolean))];
  const existing = await Device.findOne({
    $or: [
      { deviceKey: { $in: identityKeys } },
      { aliasKeys: { $in: identityKeys } }
    ]
  }).select("_id blocked platform model osVersion appVersion").lean();
  if (existing && existing.blocked) return { deviceKey: info.deviceKey, blocked: true };
  const now = new Date();
  const versionChanged = !existing || existing.appVersion !== info.appVersion || existing.osVersion !== info.osVersion || existing.platform !== info.platform || existing.model !== info.model;
  const update = {
    $set: {
      platform: info.platform, model: info.model, manufacturer: info.manufacturer,
      osVersion: info.osVersion, appVersion: info.appVersion,
      userAgent: info.userAgent, lastUid: user.uid, lastSeenAt: now
    },
    $setOnInsert: { firstSeenAt: now },
    $addToSet: { userIds: user._id, aliasKeys: { $each: identityKeys } }
  };
  if (versionChanged) update.$push = { versionHistory: { $each: [{ platform: info.platform, model: info.model, manufacturer: info.manufacturer, osVersion: info.osVersion, appVersion: info.appVersion, recordedAt: now }], $slice: -50 } };
  if (existing) {
    await Device.updateOne(
      { _id: existing._id, blocked: { $ne: true } },
      update
    );
  } else {
    try {
      await Device.create({
        deviceKey: info.deviceKey,
        userIds: [user._id],
        aliasKeys: identityKeys,
        platform: info.platform,
        model: info.model,
        manufacturer: info.manufacturer,
        osVersion: info.osVersion,
        appVersion: info.appVersion,
        userAgent: info.userAgent,
        lastUid: user.uid,
        firstSeenAt: now,
        lastSeenAt: now,
        versionHistory: [{ platform: info.platform, model: info.model, manufacturer: info.manufacturer, osVersion: info.osVersion, appVersion: info.appVersion, recordedAt: now }]
      });
    } catch (error) {
      // Concurrent first requests may race on the unique deviceKey; the
      // winner's record is then updated with this replica's alias.
      if (!error || error.code !== 11000) throw error;
      await Device.updateOne(
        { deviceKey: info.deviceKey, blocked: { $ne: true } },
        update
      );
    }
  }
  const stillBlocked = await Device.exists({
    blocked: true,
    $or: [
      { deviceKey: { $in: identityKeys } },
      { aliasKeys: { $in: identityKeys } }
    ]
  });
  return { deviceKey: info.deviceKey, compatibilityKey: info.compatibilityKey, blocked: !!stillBlocked };
}
module.exports = { getDeviceIdentity, registerDevice };
