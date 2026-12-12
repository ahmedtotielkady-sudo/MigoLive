"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");

test("host salary withdrawal page clearly caps each withdrawal at five dollars", () => {
  const html = fs.readFileSync(path.join(root, "..", "index.html"), "utf8");
  assert.match(html, /Math\.min\(balance,5\)\.toFixed\(2\)/);
  assert.match(html, /الحد الأقصى لكل عملية سحب هو 5 دولارات/);
  assert.match(html, /if\(cents>500\)\{preview\.textContent=/);
  assert.match(html, /if\(cents>500\)\{preview\.textContent=/);
  assert.match(html, /cents>500\|\|cents>Math\.round\(balance\*100\)\)\{updatePreview\(\);return\}/);
});

test("host salary conversion preview uses the agreed 1800 coins per dollar", () => {
  const html = fs.readFileSync(path.join(root, "..", "index.html"), "utf8");
  assert.match(html, /fmt\(cents\*18\)/);
});

test("server enforces the five-dollar cap and converts cents atomically", () => {
  const route = fs.readFileSync(path.join(root, "routes", "host-performance.js"), "utf8");
  assert.match(route, /amountCents > 500/);
  assert.match(route, /const creditedCoins = amountCents \* COINS_PER_USD_CENT/);
  assert.match(route, /session\.withTransaction/);
  assert.match(route, /idempotencyKey: salaryKey/);
  assert.match(route, /findOne\(\{ userId: user\._id, idempotencyKey: salaryKey \}\)/);
  assert.match(route, /idempotencyKey: walletKey/);
});
