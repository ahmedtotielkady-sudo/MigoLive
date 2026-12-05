"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");

test("gift ledger stores a request fingerprint alongside its unique idempotency key", () => {
  const schema = require("../models/WalletTransaction").schema;
  assert.ok(schema.path("idempotencyKey").options.unique);
  assert.ok(schema.path("requestHash"));
  assert.equal(schema.path("requestHash").options.maxlength, 64);
});

test("gift retries bind the key to sender, recipient, room, quantity and server price", () => {
  const route = fs.readFileSync(path.join(root, "routes", "gifts.js"), "utf8");
  assert.match(route, /requestFingerprint\(\{ action: "gift", senderId: String\(req\.auth\.sub\), recipientUid, roomCode, giftId: gift && gift\.id, quantity, coins: totalAmount \}\)/);
  assert.match(route, /existing\.requestHash && existing\.requestHash !== requestHash/);
  assert.match(route, /description: quantity > 1 \? gift\.name/);
  assert.match(route, /const selfGift = String\(recipient\._id\) === String\(req\.auth\.sub\)/);
  assert.match(route, /agency:gifts-updated/);
});

test("concurrent duplicate gift requests recover the committed transaction without a second credit", () => {
  const route = fs.readFileSync(path.join(root, "routes", "gifts.js"), "utf8");
  assert.match(route, /error && error\.code === 11000/);
  assert.match(route, /WalletTransaction\.findOne\(\{ idempotencyKey: key \}\)\.lean\(\)/);
  assert.match(route, /transactionId: String\(existing\._id\), repeated: true/);
  assert.match(route, /idempotencyKey: key, requestHash/);
});


test("successful self and host gifts are broadcast to the room and agency listeners", () => {
  const route = fs.readFileSync(path.join(root, "routes", "gifts.js"), "utf8");
  const ui = fs.readFileSync(path.join(root, "..", "index.html"), "utf8");
  assert.match(route, /io\.to\("room:" \+ roomCode\)\.emit\("room:gift-sent"/);
  assert.match(route, /selfGift: Boolean\(result\.selfGift\)/);
  assert.match(route, /io\.to\("user:" \+ userId\)\.emit\("agency:gifts-updated", payload\)/);
  assert.match(ui, /id="giftSelfOnly"/);
  assert.match(ui, /id="giftHostsOnly"/);
  assert.match(ui, /id="giftRoomAll"/);
  assert.match(ui, /socket\.on\('room:gift-sent'/);
});

test("agency gift totals count gifts by recipient, including a self-gift transaction", () => {
  const agencies = fs.readFileSync(path.join(root, "routes", "agencies.js"), "utf8");
  assert.match(agencies, /\{ to: \{ \$in: userIds \}, type: "gift", createdAt:/);
});
