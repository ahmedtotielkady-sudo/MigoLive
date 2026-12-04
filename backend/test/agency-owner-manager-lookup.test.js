"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const agencies = fs.readFileSync(path.join(root, "routes", "agencies.js"), "utf8");
const bridge = fs.readFileSync(path.join(root, "..", "api-bridge.js"), "utf8");

test("owner agency manager lookup uses canonical MongoDB uid and permits legacy status-less accounts", () => {
  assert.ok(agencies.includes('User.findOne({ uid: managerUid })'));
  assert.ok(agencies.includes('manager.status === "banned"'));
  assert.ok(agencies.includes("لم يتم العثور على هذا الـ ID في قاعدة بيانات الخادم"));
  const createStart = agencies.indexOf('router.post("/owner"');
  const createEnd = agencies.indexOf('router.delete("/owner/:agencyId"');
  assert.ok(createStart >= 0 && createEnd > createStart);
  const createRoute = agencies.slice(createStart, createEnd);
  assert.ok(createRoute.includes('User.findOne({ uid: managerUid })'));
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

test("agency manager IDs accept Arabic numerals and common ID prefixes", () => {
  assert.ok(agencies.includes('.replace(/[٠-٩]/g'));
  assert.ok(agencies.includes('.replace(/[۰-۹]/g'));
  assert.ok(agencies.includes('replace(/^[#＃\\\\s]*(?:id|uid|آي ?دي|ايدي)'));
});
test("legacy accounts without status remain eligible unless explicitly banned", () => {
  assert.ok(agencies.includes('actor.status === "banned"'));
  assert.ok(agencies.includes('manager.status === "banned"'));
});
test("assigned manager receives a targeted live agency event and all clients receive broadcast", () => {
  const createStart = agencies.indexOf('router.post("/owner"');
  const createEnd = agencies.indexOf('router.delete("/owner/:agencyId"');
  const createRoute = agencies.slice(createStart, createEnd);
  assert.ok(createRoute.includes('io.emit("owner:agencies-updated"'));
  assert.ok(createRoute.includes('io.to("user:" + String(managerDoc._id)).emit("owner:agencies-updated"'));
});
test("owner agency controls verify account and create agency through server APIs, not local DB cache", () => {
  const html = fs.readFileSync(path.join(root, "..", "index.html"), "utf8");
  const start = html.indexOf("function agencyOwnerHTML()");
  const end = html.indexOf("\\nconst logTable=", start);
  const ownerAgencyUi = html.slice(start, end);
  assert.ok(ownerAgencyUi.includes("window.migoApi('/admin/users?q='"));
  assert.ok(ownerAgencyUi.includes("window.migoApi('/agencies/owner'"));
  assert.ok(ownerAgencyUi.includes("window.migoApi('/agencies/owner/'+encodeURIComponent(id)"));
  assert.ok(ownerAgencyUi.includes("migo:agencies-updated"));
  assert.ok(!ownerAgencyUi.includes("DB.users["));
  assert.ok(!ownerAgencyUi.includes("DB.agencies.map"));
});
