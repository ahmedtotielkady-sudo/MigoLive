"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),engine=require("../game-engines/feast-of-fortune");
test("feast validates eight non-negative bets and total limit",()=>{
 assert.throws(()=>engine.play([10]),/توزيع الرهانات/);
 assert.throws(()=>engine.play([10,-10,0,0,0,0,0,0]),/توزيع الرهانات/);
 assert.throws(()=>engine.play([0,0,0,0,0,0,0,0]),/إجمالي الرهان/);
 assert.throws(()=>engine.play([3000000,3000000,0,0,0,0,0,0]),/إجمالي الرهان/);
});
test("feast returns a valid server-side outcome and bounded payout",()=>{
 for(let n=0;n<100;n++){
  const r=engine.play([10,20,30,40,50,60,70,80]);
  assert.ok(["single","group"].includes(r.type));
  assert.ok(r.target>=0&&r.target<8);
  assert.ok(Number.isSafeInteger(r.payout)&&r.payout>=0);
  assert.equal(r.totalBet,360);
 }
});
