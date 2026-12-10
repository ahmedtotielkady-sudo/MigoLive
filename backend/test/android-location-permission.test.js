"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");

test("first-run location permission uses Capacitor permission API without reading coordinates", () => {
  const onboarding = fs.readFileSync(path.join(root, "first-run-permissions.js"), "utf8");
  assert.ok(onboarding.includes("geo.requestPermissions()"));
  assert.ok(!onboarding.includes("navigator.geolocation.getCurrentPosition"));
});

test("Android build includes runtime location permissions and Capacitor Geolocation", () => {
  const workflow = fs.readFileSync(path.join(root, ".github/workflows/android-preview.yml"), "utf8");
  assert.ok(workflow.includes("@capacitor/geolocation@^8"));
  assert.ok(workflow.includes("android.permission.ACCESS_COARSE_LOCATION"));
  assert.ok(workflow.includes("android.permission.ACCESS_FINE_LOCATION"));
});
