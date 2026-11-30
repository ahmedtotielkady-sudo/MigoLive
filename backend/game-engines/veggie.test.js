"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const E=require("./veggie");
test("Veggie round configuration preserves the supplied game timings and chips",()=>{
 assert.deepEqual(E.CHIPS,[10,50,100,1000,10000]);
 assert.equal(E.FOODS.length,8);assert.equal(E.CYCLE,29);
 assert.deepEqual(E.FOODS.map(x=>x.multiplier),[5,5,5,5,10,15,25,45]);
});
test("server outcomes are valid and group outcomes pay every food in their group",()=>{
 for(let n=0;n<3000;n++){
  const o=E.outcome();assert.ok(o.type==="single"||o.type==="group");
  assert.ok(Number.isInteger(o.target)&&o.target>=0&&o.target<8);
  if(o.type==="single"){assert.ok(Number.isInteger(o.i)&&o.i>=0&&o.i<8);for(let i=0;i<8;i++)assert.equal(E.wins(o,i),i===o.i);}
  else{assert.ok(o.g==="v"||o.g==="m");for(let i=0;i<8;i++)assert.equal(E.wins(o,i),E.FOODS[i].group===o.g);}
 }
});
test("round clock uses the 29 second server cycle",()=>{
 assert.deepEqual(E.clock(0),{round:0,offset:0});
 assert.equal(E.clock(29000).round,1);assert.equal(E.clock(25000).offset,25);
});
