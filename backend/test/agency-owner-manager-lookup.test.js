"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const agencies = fs.readFileSync(path.join(root, "routes", "agencies.js"), "utf8");
const bridge = fs.readFileSync(path.join(root, "..", "api-bridge.js"), "utf8");

test("owner agency manager lookup uses canonical MongoDB uid and permits legacy status-less accounts", () => {
  assert.ok(agencies.includes('{ uid: managerUid }, { legacyUid: String(managerUid) }'));
  assert.ok(agencies.includes('manager.status === "banned"'));
  assert.ok(agencies.includes("لم يتم العثور على هذا الـ ID في قاعدة بيانات الخادم"));
  const createStart = agencies.indexOf('router.post("/owner"');
  const createEnd = agencies.indexOf('router.delete("/owner/:agencyId"');
  assert.ok(createStart >= 0 && createEnd > createStart);
  const createRoute = agencies.slice(createStart, createEnd);
  assert.ok(createRoute.includes('{ uid: managerUid }, { legacyUid: String(managerUid) }'));
  assert.ok(createRoute.includes('agency:membership-updated'));
  assert.ok(createRoute.includes('owner:agencies-updated'));
  assert.ok(!createRoute.includes('User.findOne({ uid: managerUid, status: "active" })'));
});

test("owner agency directory returns manager identity and member counts from MongoDB", () => {
  assert.ok(agencies.includes('User.find({ _id: { $in: managerIds } })'));
  assert.ok(agencies.includes("manager: manager ?"));
  assert.ok(agencies.includes("counts: byId.get(String(a._id))"));
});

test("agency creation is server-backed in the owner screen and receives live updates", () => {
  assert.ok(bridge.includes("api('/agencies/owner'"));
  assert.ok(bridge.includes("managerUid"));
  assert.ok(bridge.includes("owner:agencies-updated"));
  assert.ok(bridge.includes("setInterval(()=>{const current=agencyForm()"));
});


test("legacy numeric account IDs resolve through legacyUid in member operations", () => {
  assert.ok(agencies.includes('{ uid }, { legacyUid: String(uid) }'));
  assert.ok(agencies.includes('agency:membership-updated'));
  assert.ok(bridge.includes("agency:membership-updated"));
});
