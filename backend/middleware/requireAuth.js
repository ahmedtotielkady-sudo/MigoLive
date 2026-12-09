const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const User = require("../models/User");
const Device = require("../models/Device");
const { getDeviceIdentity } = require("../utils/device");

function rejectAuth(req, res, reason, status, code, message) {
  // Never log credentials, JWTs, device IDs, or personal identifiers.
  console.warn("[AUTH_REJECT]", JSON.stringify({
    reason,
    method: req.method,
    path: req.originalUrl,
    hasBearer: String(req.headers.authorization || "").startsWith("Bearer "),
    hasDeviceHeader: Boolean(req.headers["x-migo-device-id"]),
    at: new Date().toISOString()
  }));
  return res.status(status).json({ ok: false, ...(code ? { code } : {}), message });
}

module.exports = async function requireAuth(req, res, next) {
  const header = String(req.headers.authorization || "");
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) {
    return rejectAuth(req, res, "MISSING_BEARER", 401, "AUTH_REQUIRED", "سجّل الدخول أولاً");
  }

  let claims;
  try {
    claims = jwt.verify(token, process.env.JWT_SECRET, {
      issuer: "migolive-api",
      audience: "migolive-app"
    });
  } catch (error) {
    const reason = error && error.name === "TokenExpiredError"
      ? "TOKEN_EXPIRED"
      : error && error.name === "NotBeforeError"
        ? "TOKEN_NOT_ACTIVE"
        : "TOKEN_INVALID";
    return rejectAuth(req, res, reason, 401, "AUTH_INVALID", "انتهت الجلسة أو لم تعد صالحة، سجّل الدخول مرة أخرى");
  }

  if (!claims.sid) {
    return rejectAuth(req, res, "SESSION_ID_MISSING", 401, "SESSION_REPLACED", "انتهت الجلسة، سجّل الدخول مرة أخرى");
  }

  try {
    const device = getDeviceIdentity(req);
    // Compatibility for sessions created before DEVICE_HASH_SECRET was configured.
    const rawDeviceId = String(req.headers["x-migo-device-id"] || "").trim().slice(0, 256);
    const jwtSecret = String(process.env.JWT_SECRET || "");
    const legacyDeviceKey = rawDeviceId && jwtSecret.length >= 32
      ? crypto.createHmac("sha256", jwtSecret).update(rawDeviceId).digest("hex")
      : null;
    const acceptedDeviceKeys = new Set([
      device && device.deviceKey,
      device && device.compatibilityKey,
      legacyDeviceKey
    ].filter(Boolean));
    // New tokens carry a compatibility fingerprint signed by the API. This
    // prevents false DEVICE_MISMATCH when a request reaches another Railway
    // replica whose optional DEVICE_HASH_SECRET differs.
    const tokenDeviceKeys = [claims.did, claims.didCompat].filter(Boolean);
    const directIdentityMatch = tokenDeviceKeys.some(key => acceptedDeviceKeys.has(key));
    // If this request lands on a replica with a different optional hash secret,
    // resolve the token fingerprint through the persisted one-way alias mapping.
    const mappedIdentityMatch = !directIdentityMatch && claims.did && acceptedDeviceKeys.size
      ? !!(await Device.exists({
          $and: [
            { $or: [
              { deviceKey: { $in: [...acceptedDeviceKeys] } },
              { aliasKeys: { $in: [...acceptedDeviceKeys] } }
            ] },
            { $or: [{ deviceKey: claims.did }, { aliasKeys: claims.did }] }
          ]
        }))
      : false;
    const identityMatches = !claims.did || directIdentityMatch || mappedIdentityMatch;

    if (!identityMatches) {
      // Compare one-way HMAC fingerprints only; never log the raw device ID or token.
      console.warn("[DEVICE_FINGERPRINT_MISMATCH]", JSON.stringify({
        tokenFingerprint: String(claims.did).slice(0, 12),
        currentFingerprint: device && device.deviceKey ? device.deviceKey.slice(0, 12) : null,
        legacyFingerprint: legacyDeviceKey ? legacyDeviceKey.slice(0, 12) : null,
        deviceHashSecretConfigured: Boolean(process.env.DEVICE_HASH_SECRET),
        deviceHeaderPresent: Boolean(rawDeviceId),
        at: new Date().toISOString()
      }));
      return rejectAuth(req, res, "DEVICE_MISMATCH", 401, "DEVICE_MISMATCH", "تعذر التحقق من الجهاز المسجل لهذا الحساب");
    }

    if (acceptedDeviceKeys.size && await Device.exists({
      blocked: true,
      $or: [
        { deviceKey: { $in: [...acceptedDeviceKeys] } },
        { aliasKeys: { $in: [...acceptedDeviceKeys] } }
      ]
    })) {
      return rejectAuth(req, res, "DEVICE_BLOCKED", 403, "DEVICE_BANNED", "هذا الجهاز محظور من استخدام ميجو لايف");
    }

    const active = await User.exists({
      _id: claims.sub,
      status: { $ne: "banned" },
      activeSessionId: claims.sid,
      activeSessionExpiresAt: { $gt: new Date() }
    });
    if (!active) {
      return rejectAuth(req, res, "SESSION_NOT_ACTIVE", 401, "SESSION_REPLACED", "تم تسجيل الدخول من جهاز آخر أو انتهت الجلسة");
    }

    req.auth = claims;
    return next();
  } catch (error) {
    // Database/runtime errors are server failures, not authentication failures.
    return next(error);
  }
};
