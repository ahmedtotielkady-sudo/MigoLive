"use strict";
const crypto = require("crypto");
const FOODS = [
 {e:"🥕",m:5,g:"v"},{e:"🥑",m:5,g:"v"},{e:"🥬",m:5,g:"v"},{e:"🍅",m:5,g:"v"},
 {e:"🌯",m:10,g:"m"},{e:"🌭",m:15,g:"m"},{e:"🍕",m:25,g:"m"},{e:"🍗",m:45,g:"m"}
];
const MAX_TOTAL_BET=5000000;
function play(bets){
 if(!Array.isArray(bets)||bets.length!==8||bets.some(x=>!Number.isSafeInteger(x)||x<0||x>MAX_TOTAL_BET||x%10!==0))
  throw Object.assign(new Error("توزيع الرهانات غير صحيح"),{status:400});
 const totalBet=bets.reduce((a,b)=>a+b,0);
 if(!Number.isSafeInteger(totalBet)||totalBet<10||totalBet>MAX_TOTAL_BET)
  throw Object.assign(new Error("إجمالي الرهان خارج الحد المسموح"),{status:400});
 const groupRoll=crypto.randomInt(500);
 let outcome;
 if(groupRoll===0){
  const g=crypto.randomInt(2)===0?"v":"m";
  const members=FOODS.map((f,i)=>f.g===g?i:-1).filter(i=>i>=0);
  outcome={type:"group",g,target:members[crypto.randomInt(members.length)]};
 }else{
  const weights=FOODS.map(f=>1/f.m),sum=weights.reduce((a,b)=>a+b,0);
  let roll=crypto.randomInt(0,0x100000000)/0x100000000*sum,i=weights.length-1;
  for(let n=0;n<weights.length;n++){roll-=weights[n];if(roll<0){i=n;break}}
  outcome={type:"single",i,target:i};
 }
 const winners=outcome.type==="single"?[outcome.i]:FOODS.map((f,i)=>f.g===outcome.g?i:-1).filter(i=>i>=0);
 const payout=winners.reduce((sum,i)=>sum+bets[i]*FOODS[i].m,0);
 return {...outcome,totalBet,payout,net:payout-totalBet,winners};
}
module.exports={play,FOODS,MAX_TOTAL_BET};
