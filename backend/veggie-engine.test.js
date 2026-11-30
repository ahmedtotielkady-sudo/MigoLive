"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const engine=require("./game-engines/veggie");

test("server outcome always selects a valid food or valid group",()=>{
  for(let i=0;i<5000;i++){
    const result=engine.outcome(i);
    assert.ok(result&&["single","group"].includes(result.type));
    assert.ok(Number.isInteger(result.target)&&result.target>=0&&result.target<engine.FOODS.length);
    if(result.type==="single")assert.ok(Number.isInteger(result.i)&&result.i>=0&&result.i<engine.FOODS.length);
    else assert.ok(["v","m"].includes(result.g));
  }
});
test("group outcome wins for every food in the selected group only",()=>{
  for(const group of ["v","m"]){
    const result={type:"group",g:group,target:0};
    engine.FOODS.forEach((food,index)=>assert.equal(engine.wins(result,index),food.group===group));
  }
});
test("single outcome wins only for the exact selected food",()=>{
  engine.FOODS.forEach((food,index)=>{
    const result={type:"single",i:index,target:index};
    engine.FOODS.forEach((_,candidate)=>assert.equal(engine.wins(result,candidate),candidate===index));
  });
});
test("clock uses fixed 29-second rounds",()=>{
  assert.deepEqual(engine.clock(0),{round:0,offset:0});
  assert.deepEqual(engine.clock(29000),{round:1,offset:0});
  assert.equal(engine.clock(20500).offset,20.5);
});
test("chips and food multipliers match the supplied game",()=>{
  assert.deepEqual(engine.CHIPS,[10,50,100,1000,10000]);
  assert.deepEqual(engine.FOODS.map(x=>x.multiplier),[5,5,5,5,10,15,25,45]);
});

test("Veggie router exports authenticated state and bet endpoints",()=>{
  const {router,settleDue}=require("./routes/veggie");
  assert.equal(typeof settleDue,"function");
  const routes=router.stack.filter(layer=>layer.route).map(layer=>({
    path:layer.route.path,methods:Object.keys(layer.route.methods)
  }));
  assert.ok(routes.some(x=>x.path==="/veggie/state"&&x.methods.includes("get")));
  assert.ok(routes.some(x=>x.path==="/veggie/bet"&&x.methods.includes("post")));
});

test("each 500-round block has exactly one special plate round",()=>{
  for(const block of [0,1,2]){
    let special=0;
    for(let offset=0;offset<500;offset++){
      const round=block*500+offset;
      if(engine.outcome(round).type==="group")special++;
    }
    assert.equal(special,1);
    assert.equal(engine.specialRoundForBlock(block)>=block*500,true);
    assert.equal(engine.specialRoundForBlock(block)<(block+1)*500,true);
  }
});
