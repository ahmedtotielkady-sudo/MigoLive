"use strict";
const crypto = require("crypto");
const FOODS = [
  { emoji:"🥕", multiplier:5, group:"v" }, { emoji:"🥑", multiplier:5, group:"v" },
  { emoji:"🥬", multiplier:5, group:"v" }, { emoji:"🍅", multiplier:5, group:"v" },
  { emoji:"🌯", multiplier:10, group:"m" }, { emoji:"🌭", multiplier:15, group:"m" },
  { emoji:"🍕", multiplier:25, group:"m" }, { emoji:"🍗", multiplier:45, group:"m" }
];
const CHIPS=[10,50,100,1000,10000], BET_TIME=20, SPIN_TIME=5, WAIT_TIME=4, CYCLE=29;
const SINGLE_WEIGHTS=FOODS.map(food=>450/food.multiplier);
function clock(ms=Date.now()){const round=Math.floor(ms/(CYCLE*1000));return{round,offset:(ms-round*CYCLE*1000)/1000};}
function specialRoundForBlock(block){
  const secret=String(process.env.JWT_SECRET||"migolive-veggie-engine-test-secret");
  const digest=crypto.createHmac("sha256",secret).update("veggie-special:"+block).digest();
  return block*500+(digest.readUInt32BE(0)%500);
}
function outcome(roundNumber=clock().round){
  if(!Number.isSafeInteger(roundNumber)||roundNumber<0)throw new TypeError("Invalid Veggie round number");
  const block=Math.floor(roundNumber/500);
  if(roundNumber===specialRoundForBlock(block)){
    const group=crypto.randomInt(2)===0?"v":"m";
    const ids=FOODS.map((food,index)=>food.group===group?index:-1).filter(index=>index>=0);
    return{type:"group",g:group,target:ids[crypto.randomInt(ids.length)]};
  }
  let draw=crypto.randomInt(SINGLE_WEIGHTS.reduce((sum,value)=>sum+value,0));
  for(let i=0;i<SINGLE_WEIGHTS.length;i++){draw-=SINGLE_WEIGHTS[i];if(draw<0)return{type:"single",i,target:i};}
  return{type:"single",i:0,target:0};
}
function wins(result,food){return result.type==="group"?FOODS[food].group===result.g:food===result.i;}
module.exports={FOODS,CHIPS,BET_TIME,SPIN_TIME,WAIT_TIME,CYCLE,clock,outcome,wins,specialRoundForBlock};
