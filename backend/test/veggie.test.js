"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const E=require("../game-engines/veggie");

test("Veggie game uses the published chips and payout multipliers",()=>{
 assert.deepEqual(E.CHIPS,[10,50,100,1000,10000]);
 assert.deepEqual(E.FOODS.map(x=>x.multiplier),[5,5,5,5,10,15,25,45]);
 assert.equal(E.CYCLE,E.BET_TIME+E.SPIN_TIME+E.WAIT_TIME);
});

test("round clock stays within one 29-second cycle",()=>{
 const epoch=Date.UTC(2026,0,1);
 const start=Math.floor(epoch/(29*1000))*29*1000;
 assert.deepEqual(E.clock(start),{round:Math.floor(start/(29*1000)),offset:0});
 const value=E.clock(start+28_999);
 assert.equal(value.offset,28.999);
 assert.equal(E.clock(start+29_000).offset,0);
});

test("server outcomes always select valid food positions",()=>{
 for(let i=0;i<2000;i++){
  const result=E.outcome();
  assert.ok(result.type==="single"||result.type==="group");
  assert.ok(Number.isInteger(result.target)&&result.target>=0&&result.target<8);
  if(result.type==="single")assert.ok(Number.isInteger(result.i)&&result.i>=0&&result.i<8);
  else assert.ok(result.g==="v"||result.g==="m");
 }
});

test("single-food wins are exact and group wins include the matching food family",()=>{
 assert.equal(E.wins({type:"single",i:2,target:2},2),true);
 assert.equal(E.wins({type:"single",i:2,target:2},1),false);
 assert.equal(E.wins({type:"group",g:"v",target:0},0),true);
 assert.equal(E.wins({type:"group",g:"v",target:0},3),true);
 assert.equal(E.wins({type:"group",g:"v",target:0},4),false);
 assert.equal(E.wins({type:"group",g:"m",target:4},7),true);
});
