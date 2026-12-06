"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const bridge = fs.readFileSync(path.join(root, "api-bridge.js"), "utf8");

test("Cloudflare Pages web builds use the Pages API proxy while native builds retain Railway", () => {
  assert.ok(bridge.includes("const RAILWAY_API = 'https://migolive-api-production.up.railway.app/api';"));
  assert.ok(bridge.includes("const isNativeApp = !!(window.Capacitor"));
  assert.ok(bridge.includes("host === 'migolive.pages.dev' || host.endsWith('.migolive.pages.dev')"));
  assert.ok(bridge.includes("window.location.origin + '/api'"));
  assert.ok(bridge.includes("const API = isPagesHost && !isNativeApp ? window.location.origin + '/api' : RAILWAY_API;"));
});

test("client does not settle gifts or agency commission when the server gift request is unavailable", () => {
  assert.match(html, /إرسال الهدايا متاح فقط عندما تكون الغرفة والحساب متصلين بالخادم/);
  assert.doesNotMatch(html, /DB\.gifts\.unshift\(/);
  assert.doesNotMatch(html, /u\.coins\s*-=\s*total/);
  assert.doesNotMatch(html, /A\.earn\s*=\s*\(A\.earn\|\|0\)\s*\+\s*fee/);
});

test("client does not generate random lucky rewards or mutate wallet for lucky rolls", () => {
  assert.match(html, /لعبة الحظ غير متاحة حتى يتم ربط نتيجتها وتسويتها بالخادم/);
  assert.doesNotMatch(html, /const roll=Math\.random\(\)\*100/);
});

test("local host approval, referral credit and VIP plan mutation paths are disabled", () => {
  assert.match(html, /function localHostAppsBind\(\)\{return false\}/);
  assert.match(html, /function localReferralsBind\(\)\{return false\}/);
  assert.match(html, /function localVipPlansBind\(\)\{return false\}/);
  assert.doesNotMatch(html, /u\.coins=\(u\.coins\|\|0\)\+r\.reward/);
  assert.doesNotMatch(html, /u\.role='host'/);
});

test("local account database export and import controls are not exposed", () => {
  assert.doesNotMatch(html, /id="local-export"/);
  assert.doesNotMatch(html, /id="local-import"/);
  assert.match(html, /تم إيقاف أدوات النسخ والاستيراد المحلية/);
});

test("owner member realtime event has exactly one API bridge subscription", () => {
  const count = (bridge.match(/socket\.on\('owner:member-updated'/g) || []).length;
  assert.equal(count, 1);
});

test("remembered sessions are revalidated by the server before start", () => {
  assert.match(html, /window\.__migoSessionRestorePending=true/);
  assert.doesNotMatch(html, /if\(savedAccount && DB\.users && DB\.users\[savedAccount\].*?start\(\)/s);
  assert.match(bridge, /if \(window\.__migoSessionRestorePending\)/);
  assert.match(bridge, /api\('\/auth\/me'\)/);
  assert.match(bridge, /await start\(\)/);
});

test("room list never renders seeded local rooms when the server is unavailable", () => {
  assert.match(bridge, /DB\.rooms = \[\];\s*m\.innerHTML = '<div class="card" role="status">جار تحميل الغرف من الخادم/);
  assert.match(bridge, /تعذر تحميل الغرف من الخادم/);
});

test("room navigation waits for the server to confirm membership", () => {
  assert.match(bridge, /api\('\/rooms\/' \+ encodeURIComponent\(roomId\) \+ '\/join'/);
  assert.match(bridge, /\.then\(\(\) => \{\s*localRoom\.serverMember = true;\s*nav\('room-' \+ roomId\);/);
  assert.doesNotMatch(bridge, /nav\('room-' \+ roomId\);\s*api\('\/rooms\/'/);
});
