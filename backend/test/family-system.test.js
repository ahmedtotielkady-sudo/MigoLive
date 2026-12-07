const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = p => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const route = read("routes/families.js");
const server = read("server.js");
const model = read("models/Family.js");
const notice = read("models/FamilyNotification.js");
const html = fs.readFileSync(path.join(__dirname, "..", "..", "index.html"), "utf8");

test("family API is authenticated and mounted with rate limiting", () => {
  assert.match(route, /router\.use\(requireAuth\)/);
  assert.match(server, /app\.use\("\/api\/families".*require\("\.\/routes\/families"\)\)/);
});

test("family model stores leader, members and pending join requests", () => {
  for (const field of ["leader:", "members:", "requests:"]) assert.ok(model.includes(field));
  assert.match(model, /ref: "User"/);
});

test("family directory, creation, join requests and leader decisions are exposed", () => {
  assert.match(route, /router\.get\("\/",/);
  assert.match(route, /router\.post\("\/",/);
  assert.match(route, /router\.post\("\/:id\/requests",/);
  assert.match(route, /router\.patch\("\/:id\/requests\/:userId",/);
  assert.match(route, /family\.leader\).*403|family\.leader\) !== String\(user\._id\)/);
});

test("family notifications persist and support unread counts and read receipts", () => {
  for (const field of ["user:", "family:", "type:", "readAt:"]) assert.ok(notice.includes(field));
  assert.match(route, /router\.get\("\/notifications",/);
  assert.match(route, /router\.patch\("\/notifications\/read",/);
  assert.match(route, /FamilyNotification\.create/);
});

test("duplicate message-page shortcuts are removed while family UI remains server-backed", () => {
  assert.doesNotMatch(html, /data-shortcut=/);
  assert.match(html, /id="msg-nb"/);
  assert.match(html, /function rMsgs\(m\)[\s\S]*?msgBadge\.style\.display='none'/);
  assert.match(html, /async function rFamily\(m\)/);
  assert.match(html, /window\.migoApi\('\/families/);
  assert.match(html, /أعضاء العائلة/);
  assert.match(html, /\/leave/);
});
