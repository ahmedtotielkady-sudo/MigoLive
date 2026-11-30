"use strict";
const crypto = require("crypto");
const FOODS = [
  { emoji:"🥕", multiplier:5, group:"v" }, { emoji:"🥑", multiplier:5, group:"v" },
  { emoji:"🥬", multiplier:5, group:"v" }, { emoji:"🍅", multiplier:5, group:"v" },
  { emoji:"🌯", multiplier:10, group:"m" }, { emoji:"🌭", multiplier:15, group:"m" },
  { emoji:"🍕", multiplier:25, group:"m" }, { emoji:"🍗", multiplier:45, group:"m" }
];
const CHIPS=[10,50,100,1000,10000], BET_TIME=20, SPIN_TIME=5, WAIT_TIME=4, CYCLE=29;
function clock(ms=Date.now()){const round=Math.floor(ms/(CYCLE*1000));return{round,offset:(ms-round*CYCLE*1000)/1000};}
function outcome(){
  if(crypto.randomInt(500)===0){const group=crypto.randomInt(2)===0?"v":"m";const ids=FOODS.map((f,i)=>f.group===group?i:-1).filter(i=>i>=0);const target=ids[crypto.randomInt(ids.length)];return{type:"group",g:group,target};}
  const weights=[90,90,90,90,45,30,18,10];let draw=crypto.randomInt(weights.reduce((a,b)=>a+b,0));
  for(let i=0;i<weights.length;i++){draw-=weights[i];if(draw<0)return{type:"single",i,target:i};}
  return{type:"single",i:0,target:0};
}
function wins(result,food){return result.type==="group"?FOODS[food].group===result.g:food===result.i;}
module.exports={FOODS,CHIPS,BET_TIME,SPIN_TIME,WAIT_TIME,CYCLE,clock,outcome,wins};
