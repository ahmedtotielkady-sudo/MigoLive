"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..", "..");
const wallet = fs.readFileSync(path.join(__dirname, "..", "routes", "wallet.js"), "utf8");
const model = fs.readFileSync(path.join(__dirname, "..", "models", "WalletTransaction.js"), "utf8");
const games = fs.readFileSync(path.join(__dirname, "..", "routes", "games.js"), "utf8");
const gifts = fs.readFileSync(path.join(__dirname, "..", "routes", "gifts.js"), "utf8");
const agencies = fs.readFileSync(path.join(__dirname, "..", "routes", "agencies.js"), "utf8");
const frontend = fs.readFileSync(path.join(root, "index.html"), "utf8");

test("owner financial endpoints are owner-only and paginated", () => {
  assert.match(wallet, /router\.get\("\/admin\/transactions"/);
  assert.match(wallet, /router\.get\("\/admin\/overview"/);
  assert.match(wallet, /owner\.role !== "owner"/);
  assert.match(wallet, /\.skip\(\(page - 1\) \* limit\)/);
  assert.match(wallet, /WalletTransaction\.aggregate/);
  assert.match(wallet, /Room\.countDocuments/);
  assert.match(wallet, /GameRound\.countDocuments/);
  assert.match(wallet, /uptimeSeconds/);
});

test("wallet transaction model stores audit snapshot fields", () => {
  for (const field of ["actorUserId", "targetUserId", "actorName", "targetName", "beforeBalance", "afterBalance"]) assert.match(model, new RegExp(field));
});

test("admin adjustments, gifts, agency charges and game wagers capture balance snapshots", () => {
  assert.match(wallet, /beforeBalance: Number\(target\.coins\)/);
  assert.match(wallet, /afterBalance: Number\(updated\.coins\)/);
  assert.match(gifts, /beforeBalance: selfGift \\? Number\\(sender\\.coins\\) \\+ totalAmount : Number\\(recipientAfter\\.coins\\) - totalAmount/);
  assert.match(agencies, /beforeBalance: Number\(updatedUser\.coins\) - pkg\.coins/);
  assert.ok((games.match(/beforeBalance: balanceBeforeBet/g) || []).length >= 4);
  assert.ok((games.match(/beforeBalance: balanceBeforeReward/g) || []).length >= 4);
  assert.match(games, /beforeBalance: user\.coins - refund/);
  assert.match(gifts, /actorName: sender\.displayName/);
  assert.match(wallet, /type: "admin_deduction"/);
});

test("owner finance panel renders server statistics, database status and transaction ledger", () => {
  assert.match(frontend, /\['finance','💰 السجل المالي'\]/);
  assert.match(frontend, /ownerFinancialBind\(m\)/);
  assert.match(frontend, /\/wallet\/admin\/transactions/);
  assert.match(frontend, /\/wallet\/admin\/overview/);
  assert.match(frontend, /of-server/);
  assert.match(frontend, /owner-open-rooms/);
  assert.match(frontend, /owner-active-rounds/);
  assert.match(frontend, /owner-db-status/);
  assert.match(frontend, /قبل: /);
  assert.match(frontend, /بعد: /);
});
