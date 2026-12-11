"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..", "..");
const read = p => fs.readFileSync(path.join(root, p), "utf8");
const seven = ["slot-777", "ocean-storm", "wheel-animals", "cleopatra-gold", "fruit-luck", "rocket-crash", "big-warrior"];

test("exactly the requested seven games are listed for players and owner controls", () => {
  const frontend = read("index.html");
  const control = read("backend/routes/game-control.js");
  const policy = read("backend/middleware/requireGameEnabled.js");
  const bridge = read("api-bridge.js");
  for (const id of seven) {
    assert.ok(frontend.includes(id) || frontend.includes(id.replace(/-([a-z])/g, (_, c) => c.toUpperCase())));
    assert.ok(control.includes('"'+id+'"'));
    assert.ok(policy.includes('"'+id+'"'));
    assert.ok(bridge.includes("'"+id+":"));
  }
  assert.match(frontend, /const GM=\{slot777:/);
  assert.doesNotMatch(frontend, /pizza/);
  assert.doesNotMatch(control, /id: "pizza"/);
});

test("all seven games have one canonical page and are mounted on the authenticated server", () => {
  const server = read("backend/server.js");
  for (const file of [
    "games/slot-777.html", "games/slot-ocean-storm.html", "games/wheel-animals.html",
    "games/cleopatra-gold.html", "games/fruit-luck.html", "games/rocket-crash.html",
    "games/big-warrior.html"
  ]) assert.ok(fs.statSync(path.join(root, file)).size > 1000, file + " must exist");
  for (const route of ["slot-777", "ocean-storm", "cleopatra-gold", "rocket-crash"]) {
    assert.ok(server.includes('require("./routes/'+route+'")'), route + " route must be mounted");
  }
  assert.ok(server.includes('require("./routes/games")'));
  assert.ok(read("backend/models/GameRound.js").includes('"cleopatra-gold"'));
});

test("restored slot games settle only through server routes with stable idempotency", () => {
  const files = [
    ["backend/routes/slot-777.js", "slot-777"],
    ["backend/routes/ocean-storm.js", "ocean-storm"],
    ["backend/routes/cleopatra-gold.js", "cleopatra-gold"]
  ];
  for (const [file, id] of files) {
    const route = read(file);
    assert.ok(route.includes('gameId: "'+id+'"') || route.includes('gameId:"'+id+'"'));
    assert.ok(route.includes("requestHash"));
    assert.ok(route.includes("idempotency-key"));
    assert.ok(route.includes("withTransaction"));
    assert.ok(route.includes("WalletTransaction.create"));
  }
  for (const file of ["games/slot-777.html", "games/slot-ocean-storm.html", "games/cleopatra-gold.html"]) {
    const html = read(file);
    assert.ok(html.includes("migoGameCall"), file + " must use the authenticated parent bridge");
    assert.doesNotMatch(html, /postMessage\(\{\s*t\s*:\s*['"]set['"]/);
  }
});

test("MOWJ login uses the approved green-and-gold animated screen without changing auth controls", () => {
  const frontend = read("index.html");
  assert.match(frontend, /--primary:#00C853/);
  assert.match(frontend, /--dark-green:#003B24/);
  assert.match(frontend, /class="mowj-screen"/);
  assert.match(frontend, /class="mowj-logo"/);
  assert.match(frontend, /mowj-polished-login-effects-v1/);
  assert.match(frontend, /@keyframes mowjAuroraDrift/);
  assert.match(frontend, /@keyframes mowjGoldPulse/);
  assert.match(frontend, /mowj-remove-email-alias-field/);
  assert.match(frontend, /id="u"/);
  assert.match(frontend, /id="bin"/);
});
