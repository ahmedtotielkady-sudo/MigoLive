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

test("owner agency create screen verifies legacy account IDs through the server user directory", () => {
  const index = fs.readFileSync(path.join(root, "..", "index.html"), "utf8");
  assert.ok(index.includes("api('/admin/users?q='+encodeURIComponent(uid)+'&limit=5')"));
  assert.ok(index.includes("api('/agencies/owner'"));
  assert.ok(index.includes("server-agency-list"));
  assert.ok(index.includes("migo:agencies-updated"));
  assert.ok(!index.includes("if(!x)return toast('حساب مقدم الطلب غير موجود')"));
});

test("agency creation notifies the assigned manager directly after database commit", () => {
  const createStart = agencies.indexOf('router.post("/owner"');
  const createEnd = agencies.indexOf('router.delete("/owner/:agencyId"');
  const route = agencies.slice(createStart, createEnd);
  assert.ok(route.includes('io.emit("owner:agencies-updated"'));
  assert.ok(route.includes('io.to("user:" + String(created.managerUserId)).emit("agency:membership-updated"'));
  assert.ok(bridge.includes("socket.on('agency:membership-updated'"));
});

test("agency member and host lookup accept legacy records unless explicitly banned", () => {
  assert.ok(agencies.includes('{ uid }, { legacyUid: String(uid) }'));
  assert.ok(agencies.includes('legacyUid: String(uid)'));
  const usersRoute = fs.readFileSync(path.join(root, "routes", "users.js"), "utf8");
  assert.ok(usersRoute.includes('legacyUid: String(uid)'));
  assert.ok(usersRoute.includes('Number(user.legacyUid)'));
});

test("owner search resolves legacyUid accounts and returns a usable numeric ID", () => {
  const admin = fs.readFileSync(path.join(root, "routes", "admin-users.js"), "utf8");
  assert.ok(admin.includes("{ legacyUid: String(numericUid) }"));
  assert.ok(admin.includes("uid: user.uid || Number(user.legacyUid)"));
  assert.ok(admin.includes('select("uid legacyUid username displayName'));
});
test("legacy accounts without status can read their server agency memberships", () => {
  assert.ok(agencies.includes('actor.status === "banned"'));
});
test("owner agency list returns the legacy ID for a manager account", () => {
  assert.ok(agencies.includes('select("_id uid legacyUid displayName username status")'));
  assert.ok(agencies.includes("uid: manager.uid || Number(manager.legacyUid)"));
});


test("legacy UID login uses the historical ID and returns a normalized session UID", () => {
  const auth = fs.readFileSync(path.join(root, "routes", "auth.js"), "utf8");
  assert.ok(auth.includes("{ legacyUid: String(byUid) }"));
  assert.ok(auth.includes("uid: user.uid || Number(user.legacyUid)"));
});
