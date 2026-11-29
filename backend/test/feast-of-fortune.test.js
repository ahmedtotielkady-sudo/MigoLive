"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const game=require("../game-engines/feast-of-fortune");
const SECRET="test-secret-for-feast-of-fortune-2026";
test("validates eight bets and total limits",()=>{
 assert.throws(()=>game.normalizeBets([10]),/توزيع الرهانات/);
 assert.throws(()=>game.normalizeBets([10,-10,0,0,0,0,0,0]),/توزيع الرهانات/);
 assert.throws(()=>game.normalizeBets([0,0,0,0,0,0,0,0]),/إجمالي الرهان/);
 assert.throws(()=>game.normalizeBets([5000010,0,0,0,0,0,0,0]),/إجمالي الرهان/);
});
test("round outcome is deterministic and contains valid food winners",()=>{
 const a=game.outcomeFor(12345,SECRET),b=game.outcomeFor(12345,SECRET);
 assert.deepEqual(a,b);
 assert.ok(["single","group"].includes(a.type));
 assert.ok(a.winners.length>0);
 assert.ok(a.winners.every(i=>Number.isInteger(i)&&i>=0&&i<8));
});
test("play validates server round and computes the server payout",()=>{
 const now=12345*game.CYCLE_MS+game.BET_MS+100;
 const bets=[100,100,100,100,100,100,100,100];
 const result=game.play(bets,12345,now,SECRET);
 const expected=game.winnersOf(result.outcome).reduce((sum,i)=>sum+bets[i]*game.FOODS[i].multiplier,0);
 assert.equal(result.payout,expected);
 assert.equal(result.totalBet,800);
 assert.equal(result.round,12345);
});
test("play rejects betting outside the server settlement window",()=>{
 const now=12345*game.CYCLE_MS+game.BET_MS-1;
 assert.throws(()=>game.play([10,0,0,0,0,0,0,0],12345,now,SECRET),/انتهى وقت/);
});
test("state uses the server clock and hides result before spin completes",()=>{
 const before=game.state(12345*game.CYCLE_MS+game.BET_MS+game.SPIN_MS-1,SECRET);
 const after=game.state(12345*game.CYCLE_MS+game.BET_MS+game.SPIN_MS,SECRET);
 assert.equal(before.outcome,null);
 assert.ok(after.outcome);
 assert.equal(after.round,12345);
});
