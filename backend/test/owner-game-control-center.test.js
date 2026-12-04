"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..", "..");
const route = fs.readFileSync(path.join(root, "backend/routes/game-control.js"), "utf8");
const server = fs.readFileSync(path.join(root, "backend/server.js"), "utf8");
const model = fs.readFileSync(path.join(root, "backend/models/GameIssueReport.js"), "utf8");
const frontend = fs.readFileSync(path.join(root, "index.html"), "utf8");

test("owner game center exposes server-side game health and issue workflow", () => {
  assert.match(route, /router\.get\("\/health", ownerOnly/);
  assert.match(route, /GameRound\.aggregate/);
  assert.match(route, /payoutRate/);
  assert.match(route, /router\.post\("\/reports"/);
  assert.match(route, /router\.get\("\/reports", ownerOnly/);
  assert.match(route, /router\.put\("\/reports\/:reportId", ownerOnly/);
  assert.match(model, /severity/);
  assert.match(server, /require\("\.\/routes\/game-control"\)/);
  assert.match(frontend, /مركز مراقبة وتحكم الألعاب/);
  assert.match(frontend, /migo:game:report/);
  assert.match(frontend, /const offlineGameHtml=gameSource\.replace/);
  assert.match(frontend, /reportButton\.onclick=async/);
  assert.match(frontend, /\$\('#gf'\)\.srcdoc=offlineGameHtml/);
  assert.match(frontend, /ownerGamesBind/);
  assert.match(frontend, /\['games','🎮 مركز مراقبة الألعاب'\]/);
});
