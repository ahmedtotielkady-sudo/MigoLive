"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");

test("direct messages are persisted before delivery to both authenticated user rooms", () => {
  const route = fs.readFileSync(path.join(root, "routes/messages.js"), "utf8");
  assert.match(route, /await Message\.create\(\{ from: req\.auth\.sub, to: peer\._id, text: body \}\)/);
  assert.match(route, /io\.to\("user:" \+ String\(peer\._id\)\)\.emit\("dm:message", payload\)/);
  assert.match(route, /io\.to\("user:" \+ String\(req\.auth\.sub\)\)\.emit\("dm:message", payload\)/);
  assert.match(route, /fromUid: Number\(req\.auth\.uid\), toUid: Number\(peer\.uid\)/);
});

test("gift settlement broadcasts committed sender and recipient balances and room animation", () => {
  const route = fs.readFileSync(path.join(root, "routes/gifts.js"), "utf8");
  assert.match(route, /recipientCoins: Number\(recipientAfter\.coins\)/);
  assert.match(route, /emit\("room:gift-sent", giftPayload\)/);
  assert.match(route, /emit\("wallet:updated", \{[\s\S]*?coins: Number\(result\.coins\)/);
  assert.match(route, /emit\("wallet:updated", \{[\s\S]*?coins: Number\(result\.recipientCoins\)/);
  assert.match(route, /emit\("gift:received", giftPayload\)/);
});

test("successful game settlements broadcast wallet and round results after route commit", () => {
  const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
  assert.match(server, /emit\("wallet:updated", \{ uid, coins \}\)/);
  assert.match(server, /emit\("game:result", \{[\s\S]*?gameId: String\(body\.gameId\)/);
  assert.match(server, /!req\.path\.endsWith\("\/state"\)/);
  assert.match(server, /body\.roundId/);
});

test("authenticated client consumes DM, gift and game events and reconciles open game frames", () => {
  const bridge = fs.readFileSync(path.join(root, "..", "api-bridge.js"), "utf8");
  assert.match(bridge, /socket\.on\('dm:message'/);
  assert.match(bridge, /migo:dm-message/);
  assert.match(bridge, /socket\.on\('gift:received'/);
  assert.match(bridge, /socket\.on\('game:result'/);
  assert.match(bridge, /postMessage\(\{t:'bal',v:Number\(payload\.coins\)\}/);
  assert.match(bridge, /migo:game-result/);
});

test("direct-message view reloads the canonical conversation when a peer sends a realtime message", () => {
  const bridge = fs.readFileSync(path.join(root, "..", "api-bridge.js"), "utf8");
  assert.match(bridge, /window\.addEventListener\('migo:dm-message'/);
  assert.match(bridge, /api\('\/messages\/' \+ encodeURIComponent\(peerUid\)\)/);
  assert.match(bridge, /serverConversation: String\(peerUid\)/);
});

test("changed realtime server and client scripts parse", () => {
  for (const file of [
    "backend/routes/messages.js",
    "backend/routes/gifts.js",
    "backend/server.js",
  ]) {
    execFileSync(process.execPath, ["--check", path.join(root, file)]);
  }
  execFileSync(process.execPath, ["--check", path.join(root, "..", "api-bridge.js")]);
});
