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
  assert.match(adminUsers, /router\.get\("\/policy"/);
  assert.match(adminUsers, /router\.put\("\/policy"/);
  assert.match(adminUsers, /role !== "owner"/);
  assert.match(adminUsers, /registrationEnabled/);
  assert.match(auth, /registrationPolicy\.registrationEnabled === false/);
  assert.match(auth, /REGISTRATION_CLOSED/);
});

test("owner member directory is server-backed and supports existing and new accounts", () => {
  assert.match(adminUsers, /User\.find\(filter\)/);
  assert.match(adminUsers, /createdAt: -1/);
  assert.match(adminUsers, /status: "banned"/);
  assert.match(frontend, /ownerUsersBind\(m\)/);
  assert.match(frontend, /\/admin\/users\?/);
  assert.match(frontend, /\/admin\/users\/.*\/reset-password/);
  assert.match(frontend, /\/admin\/users\/.*\/logout/);
  assert.match(frontend, /window\.migoApi/);
  assert.match(frontend, /\/wallet\/admin\//);
});

test("admin credit records admin_adjustment and validates duplicate-key retries", () => {
  const credit = wallet.split('router.post("/admin/credit"')[1]?.split('router.post("/admin/debit"')[0] || "";
  assert.match(credit, /type: "admin_adjustment"/);
  assert.match(credit, /existing\\.type === "admin_adjustment"/);
});

test("admin debit records admin_deduction and validates idempotent retry actor and target", () => {
  const debit = wallet.split('router.post("/admin/debit"')[1]?.split('router.get("/admin/overview"')[0] || "";
  assert.match(debit, /type: "admin_deduction"/);
  assert.match(debit, /existing\\.type !== "admin_deduction"/);
  assert.match(debit, /existing\\.type === "admin_deduction"/);
  assert.match(debit, /String\\(existing\\.from\\) === String\\(admin\\._id\\)/);
  assert.match(debit, /String\\(existing\\.to\\) === String\\(target\\._id\\)/);
});
