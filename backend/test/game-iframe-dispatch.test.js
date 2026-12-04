"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("iframe bridge routes all four live games to their server-authoritative endpoints", () => {
  const index = fs.readFileSync(path.resolve(__dirname, "../../index.html"), "utf8");
  const expected = [
    "'wheel-animals':{spin:'/games/wheel-animals/spin'}",
    "'fruit-luck':{spin:'/games/fruit-luck/spin'}",
    "'big-warrior':{fight:'/games/big-warrior/fight'}",
    "pizza:{state:'/games/pizza/state',bet:'/games/pizza/bet',spin:'/games/pizza/spin',refund:'/games/pizza/refund'}"
  ];
  for (const route of expected) assert.ok(index.includes(route), "missing bridge route: " + route);
  assert.ok(index.includes("window.migoApi(endpoint,options)"));
  assert.ok(index.includes("headers:{'Idempotency-Key':requestId}"));
});

test("game iframe bridge no longer rejects every non-pizza game", () => {
  const index = fs.readFileSync(path.resolve(__dirname, "../../index.html"), "utf8");
  assert.ok(!index.includes("gameId!=='pizza'"));
  assert.ok(index.includes("const endpoint=gameActions[gameId]&&gameActions[gameId][action]"));
});
