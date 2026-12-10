"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..", "..");

const games = [
  "slot-777.html",
  "slot-ocean-storm.html",
  "wheel-animals.html",
  "cleopatra-gold.html",
  "fruit-luck.html",
  "rocket-crash.html",
  "big-warrior.html"
];

test("all seven games preserve their full background artwork on mobile", () => {
  for (const file of games) {
    const candidates = [
      path.join(root, "games", file),
      path.join(root, "games", file === "wheel-animals.html" ? file : file)
    ];
    const sourcePath = candidates.find(candidate => fs.existsSync(candidate));
    assert.ok(sourcePath, "missing game asset: " + file);
    const html = fs.readFileSync(sourcePath, "utf8");
    assert.match(html, /migo-full-background-v1/, file + " missing full-background rules");
    assert.match(html, /background-size:\s*(?:contain|100% 100%|auto 100dvh)/, file + " missing fitted background sizing");
  }
});

test("all seven game settlement paths use the account wallet as authority", () => {
  const shared = fs.readFileSync(path.join(root, "backend", "routes", "games.js"), "utf8");
  const routes = {
    "wheel-animals": shared,
    "fruit-luck": shared,
    "big-warrior": shared,
    "slot-777": fs.readFileSync(path.join(root, "backend", "routes", "slot-777.js"), "utf8"),
    "ocean-storm": fs.readFileSync(path.join(root, "backend", "routes", "ocean-storm.js"), "utf8"),
    "cleopatra-gold": fs.readFileSync(path.join(root, "backend", "routes", "cleopatra-gold.js"), "utf8"),
    "rocket-crash": fs.readFileSync(path.join(root, "backend", "routes", "rocket-crash.js"), "utf8")
  };
  for (const [gameId, source] of Object.entries(routes)) {
    assert.match(source, /require\(["']\.\.\/models\/User["']\)/, gameId + " must read the account user");
    assert.match(source, /Wallet\.updateOne\(/, gameId + " must synchronize the shared wallet record");
    assert.match(source, /WalletTransaction/, gameId + " must record wallet movements");
    assert.match(source, /GameRound/, gameId + " must persist server-side rounds");
  }
  const userModel = fs.readFileSync(path.join(root, "backend", "models", "User.js"), "utf8");
  assert.match(userModel, /coins:\s*\{\s*type:\s*Number/, "user account coins remain the canonical balance");
  const walletModel = fs.readFileSync(path.join(root, "backend", "models", "Wallet.js"), "utf8");
  assert.match(walletModel, /userId:[\s\S]*unique:\s*true/, "there must be one wallet record per user");
});
