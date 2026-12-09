"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = "test-jwt-secret-with-at-least-thirty-two-characters";
process.env.DEVICE_HASH_SECRET = "new-device-hash-secret-with-at-least-thirty-two-characters";

const userPath = require.resolve("../models/User");
const devicePath = require.resolve("../models/Device");
const identityPath = require.resolve("../utils/device");
const authPath = require.resolve("../middleware/requireAuth");
const originals = [userPath, devicePath, identityPath, authPath].map(path => require.cache[path]);
let blocked = false;
let mapped = false;
require.cache[userPath] = { id: userPath, filename: userPath, loaded: true, exports: {
  exists: async filter => filter.activeSessionId === "session-1" && filter.activeSessionExpiresAt.$gt instanceof Date
}};
require.cache[devicePath] = { id: devicePath, filename: devicePath, loaded: true, exports: {
  exists: async filter => {
    if (filter && Array.isArray(filter.$and)) return mapped;
    return !!(blocked && filter && filter.blocked === true && Array.isArray(filter.$or));
  }
}};
require.cache[identityPath] = { id: identityPath, filename: identityPath, loaded: true, exports: {
  getDeviceIdentity: () => ({ deviceKey: "current-device-key" })
}};
const requireAuth = require("../middleware/requireAuth");

function makeToken(did, didCompat) {
  return jwt.sign(
    { sub: "user-1", uid: 100001, sid: "session-1", did, ...(didCompat ? { didCompat } : {}) },
    process.env.JWT_SECRET,
    { expiresIn: "1h", issuer: "migolive-api", audience: "migolive-app" }
  );
}
function makeRequest(token, deviceId = "same-stable-device-id-123456") {
  return { headers: { authorization: "Bearer " + token, "x-migo-device-id": deviceId } };
}
function makeResponse() {
  return { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}

test("accepts a session carrying the legacy JWT_SECRET device hash", async () => {
  blocked = false;
  const legacy = crypto.createHmac("sha256", process.env.JWT_SECRET).update("same-stable-device-id-123456").digest("hex");
  const req = makeRequest(makeToken(legacy));
  const res = makeResponse();
  let continued = false;
  await requireAuth(req, res, () => { continued = true; });
  assert.equal(continued, true);
});

test("accepts a cross-replica token through its JWT-secret compatibility fingerprint", async () => {
  blocked = false;
  const compatible = crypto.createHmac("sha256", process.env.JWT_SECRET).update("same-stable-device-id-123456").digest("hex");
  const req = makeRequest(makeToken("hash-from-another-api-replica", compatible));
  const res = makeResponse();
  let continued = false;
  await requireAuth(req, res, () => { continued = true; });
  assert.equal(continued, true);
});

test("accepts an older token through a persisted device fingerprint alias", async () => {
  blocked = false;
  mapped = true;
  const req = makeRequest(makeToken("hash-from-another-api-replica"));
  const res = makeResponse();
  let continued = false;
  await requireAuth(req, res, () => { continued = true; });
  assert.equal(continued, true);
  mapped = false;
});

test("still rejects a token bound to a different device identity", async () => {
  blocked = false;
  const req = makeRequest(makeToken("not-this-device"));
  const res = makeResponse();
  let continued = false;
  await requireAuth(req, res, () => { continued = true; });
  assert.equal(continued, false);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, "DEVICE_MISMATCH");
});

test.after(() => {
  [userPath, devicePath, identityPath, authPath].forEach((path, index) => {
    if (originals[index]) require.cache[path] = originals[index];
    else delete require.cache[path];
  });
});
