"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const wallet = fs.readFileSync(path.join(__dirname, "..", "routes", "wallet.js"), "utf8");
const model = fs.readFileSync(path.join(__dirname, "..", "models", "WalletTransaction.js"), "utf8");
const frontend = fs.readFileSync(path.join(__dirname, "..", "..", "index.html"), "utf8");

test("owner financial ledger is owner-only and paginated", () => {
  assert.match(wallet, /router\.get\("\/admin\/transactions"/);
  assert.match(wallet, /owner\.role !== "owner"/);
  assert.match(wallet, /WalletTransaction\.find\(filter\)/);
  assert.match(wallet, /\.skip\(\(page - 1\) \* limit\)/);
  assert.match(wallet, /\.limit\(limit\)/);
});

test("admin wallet adjustments preserve actor, target and before/after balances", () => {
  for (const field of ["actorUserId", "targetUserId", "actorName", "targetName", "beforeBalance", "afterBalance"]) {
    assert.match(model, new RegExp(field));
    assert.match(wallet, new RegExp(field));
  }
  assert.match(wallet, /beforeBalance: Number\(target\.coins\)/);
  assert.match(wallet, /afterBalance: Number\(updated\.coins\)/);
  assert.match(wallet, /await session\.withTransaction/);
});

test("owner UI reads the financial ledger from the server", () => {
  assert.match(frontend, /\['finance','💰 السجل المالي'\]/);
  assert.match(frontend, /ownerFinancialBind\(m\)/);
  assert.match(frontend, /\/wallet\/admin\/transactions/);
  assert.match(frontend, /قبل: /);
  assert.match(frontend, /بعد: /);
});
