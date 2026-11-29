"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const game=require("../game-engines/feast-of-fortune");
test("Feast of Fortune validates eight non-negative bets and caps total",()=>{
 assert.throws(()=>game.play([10]),/توزيع الرهانات/);
 assert.throws(()=>game.play([10,-10,0,0,0,0,0,0]),/توزيع الرهانات/);
 assert.throws(()=>game.play([0,0,0,0,0,0,0,0]),/إجمالي الرهان/);
 assert.throws(()=>game.play([5000010,0,0,0,0,0,0,0]),/توزيع الرهانات/);
});
test("server returns a single winning food and computes payout",()=>{
 const result=game.play([100,0,0,0,0,0,0,0],()=>Buffer.from([1,0,0,0,0,0,0,0]));
 assert.equal(result.type,"single");assert.equal(result.index,0);assert.equal(result.payout,500);assert.equal(result.totalBet,100);
});
test("server can return group outcome",()=>{
 const result=game.play([100,100,100,100,100,100,100,100],()=>Buffer.from([0,0,0,0,0,0,0,0]));
 assert.equal(result.type,"group");assert.ok(["v","m"].includes(result.group));assert.ok(result.winners.length===4);
});
