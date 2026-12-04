"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (...parts) => fs.readFileSync(path.join(__dirname, "..", ...parts), "utf8");
const route = read("routes", "maintenance.js");
const gate = read("middleware", "maintenanceGate.js");
const server = read("server.js");
const realtime = read("realtime.js");
const bridge = fs.readFileSync(path.join(__dirname, "..", "..", "api-bridge.js"), "utf8");
const app = fs.readFileSync(path.join(__dirname, "..", "..", "index.html"), "utf8");

test("maintenance policy is central, public status is uncached, and Cairo is explicit", () => {
  assert.match(route, /MaintenancePolicy\.findById\("global"\)/);
  assert.match(route, /Cache-Control.*no-store/);
  assert.match(route, /Africa\/Cairo/);
  assert.match(route, /serverTime/);
});

test("only an active primary owner can read or change maintenance controls", () => {
  assert.match(route, /router\.get\("\/owner", requireAuth, ownerOnly/);
  assert.match(route, /router\.put\("\/owner", requireAuth, ownerOnly/);
  assert.match(route, /user\.role !== "owner"/);
  assert.match(route, /user\.status !== "active"/);
  assert.match(route, /AdminAuditLog\.create/);
});

test("maintenance changes are broadcast and validated before persistence", () => {
  assert.match(route, /endsAt <= startsAt/);
  assert.match(route, /message\.length > 500/);
  assert.match(route, /maintenance:updated/);
  assert.match(route, /findOneAndUpdate/);
});

test("maintenance gate is mounted before protected APIs and permits status and login", () => {
  const policyRoute = server.indexOf('app.use("/api/maintenance"');
  const gateRoute = server.indexOf('app.use("/api", require("./middleware/maintenanceGate"))');
  const walletRoute = server.indexOf('app.use("/api/wallet"');
  const authRoute = server.indexOf('app.use("/api/auth"');
  assert.ok(policyRoute >= 0 && gateRoute > policyRoute && walletRoute > gateRoute && authRoute > gateRoute);
  assert.match(gate, /\/maintenance\/status/);
  assert.match(gate, /\/auth\/login/);
  assert.match(gate, /MAINTENANCE_MODE/);
  assert.match(gate, /status\(503\)/);
});

test("maintenance bypass validates the active owner session and bound device", () => {
  assert.match(gate, /activeSessionId: claims\.sid/);
  assert.match(gate, /activeSessionExpiresAt: \{ \$gt: now \}/);
  assert.match(gate, /claims\.did/);
  assert.match(gate, /blocked: true/);
});

test("realtime rejects new users and blocks packets from existing users during maintenance", () => {
  assert.match(realtime, /maintenanceActive && !socket\.data\.isOwner/);
  assert.match(realtime, /socket\.use\(async/);
  assert.match(realtime, /if \(active\) return next\(new Error\("MAINTENANCE_MODE"\)\)/);
});

test("connected clients receive maintenance broadcasts and still poll on resume", () => {
  assert.match(bridge, /socket\.on\('maintenance:updated'/);
  assert.match(bridge, /migo:maintenance-updated/);
  assert.match(bridge, /setInterval\(checkMaintenance,\s*15000\)/);
  assert.match(bridge, /visibilitychange/);
});

test("owner maintenance panel previews Cairo schedules and supports early end", () => {
  assert.match(app, /maintenanceOwnerBind/);
  assert.match(app, /cairoInputToISO/);
  assert.match(app, /cairoISOToInput/);
  assert.match(app, /confirm\(/);
  assert.match(app, /إنهاء الصيانة الآن/);
});
