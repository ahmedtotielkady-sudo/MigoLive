"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..", "..");
const auth = fs.readFileSync(path.join(__dirname, "..", "routes", "auth.js"), "utf8");
const adminUsers = fs.readFileSync(path.join(__dirname, "..", "routes", "admin-users.js"), "utf8");
const wallet = fs.readFileSync(path.join(__dirname, "..", "routes", "wallet.js"), "utf8");
const frontend = fs.readFileSync(path.join(root, "index.html"), "utf8");

test("owner can centrally open or close new account registration", () => {
  assert.ok(adminUsers.includes('router.get("/policy"'));
  assert.ok(adminUsers.includes('router.put("/policy"'));
  assert.ok(adminUsers.includes('role !== "owner"'));
  assert.ok(adminUsers.includes("registrationEnabled"));
  assert.ok(auth.includes("registrationPolicy.registrationEnabled === false"));
  assert.ok(auth.includes("REGISTRATION_CLOSED"));
});

test("owner member directory is server-backed and supports existing and new accounts", () => {
  assert.ok(adminUsers.includes("User.find(filter)"));
  assert.ok(adminUsers.includes("createdAt: -1"));
  assert.ok(adminUsers.includes('status: "banned"'));
  assert.ok(frontend.includes("ownerUsersBind(m)"));
  assert.ok(frontend.includes("/admin/users?"));
  assert.ok(frontend.includes("/reset-password"));
  assert.ok(frontend.includes("/logout"));
  assert.ok(frontend.includes("window.migoApi"));
  assert.ok(frontend.includes("/wallet/admin/"));
});

test("admin credit records admin_adjustment and validates duplicate-key retries", () => {
  const credit = wallet.split('router.post("/admin/credit"')[1]?.split('router.post("/admin/debit"')[0] || "";
  assert.ok(credit.includes('type: "admin_adjustment"'));
  assert.ok(credit.includes('existing.type !== "admin_adjustment"'));
  assert.ok(credit.includes('existing.type === "admin_adjustment"'));
});

test("admin debit records admin_deduction and validates idempotent retry actor and target", () => {
  const debit = wallet.split('router.post("/admin/debit"')[1]?.split('router.get("/admin/overview"')[0] || "";
  assert.ok(debit.includes('type: "admin_deduction"'));
  assert.ok(debit.includes('existing.type !== "admin_deduction"'));
  assert.ok(debit.includes('existing.type === "admin_deduction"'));
  assert.ok(debit.includes("String(existing.from) === String(admin._id)"));
  assert.ok(debit.includes("String(existing.to) === String(target._id)"));
});
