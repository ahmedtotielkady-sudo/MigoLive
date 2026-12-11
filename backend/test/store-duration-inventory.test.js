"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const store = fs.readFileSync(path.join(root, "routes", "store.js"), "utf8");
const model = fs.readFileSync(path.join(root, "models", "StorePurchase.js"), "utf8");
const html = fs.readFileSync(path.join(root, "..", "index.html"), "utf8");

test("store exposes the requested duration and discount schedule", () => {
  assert.match(store, /DURATION_DISCOUNTS\s*=\s*Object\.freeze\(\{1:0,3:5,15:15,30:25\}\)/);
  assert.match(store, /durationPrice\(item\.price,durationDays\)/);
  assert.match(store, /durationDays\*24\*60\*60\*1000/);
});

test("store purchases extend from the existing expiry instead of replacing remaining time", () => {
  assert.match(store, /baseExpiry=prior&&prior\.expiresAt&&prior\.expiresAt>now\?prior\.expiresAt:now/);
  assert.match(store, /durationDays:\(prior&&prior\.durationDays\|\|0\)\+durationDays/);
});

test("inventory and activation are server-owned and hide expired items", () => {
  assert.match(store, /router\.get\("\/inventory"/);
  assert.match(store, /router\.post\("\/inventory\/:purchaseId\/activate"/);
  assert.match(store, /expiresAt:\{\$gt:now\}/);
  assert.match(model, /expireAfterSeconds:\s*0/);
});

test("frontend exposes My Tools and sends selected duration to the purchase API", () => {
  assert.match(html, /data-t="tools"[\s\S]*?أدواتي/);
  assert.match(html, /async function rTools\(m\)/);
  assert.match(html, /durationDays:days/);
  assert.match(html, /api\('\/store\/inventory'/);
});
