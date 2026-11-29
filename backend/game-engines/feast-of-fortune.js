"use strict";
const crypto = require("crypto");
const FOODS = [
  { emoji:"🥕", multiplier:5, group:"v" }, { emoji:"🥑", multiplier:5, group:"v" },
  { emoji:"🥬", multiplier:5, group:"v" }, { emoji:"🍅", multiplier:5, group:"v" },
  { emoji:"🌯", multiplier:10, group:"m" }, { emoji:"🌭", multiplier:15, group:"m" },
  { emoji:"🍕", multiplier:25, group:"m" }, { emoji:"🍗", multiplier:45, group:"m" }
];
const MAX_TOTAL_BET=5000000;
function play(bets, randomBytes=crypto.randomBytes) {
  if (!Array.isArray(bets) || bets.length!==8 || bets.some(x=>!Number.isSafeInteger(x)||x<0||x>MAX_TOTAL_BET||x%10!==0))
    throw Object.assign(new Error("توزيع الرهانات غير صحيح"),{status:400});
  const totalBet=bets.reduce((a,b)=>a+b,0);
  if (!Number.isSafeInteger(totalBet)||totalBet<10||totalBet>MAX_TOTAL_BET)
    throw Object.assign(new Error("إجمالي الرهان خارج الحد المسموح"),{status:400});
  const bytes=randomBytes(8), n=bytes.readUInt32BE(0);
  let type="single", group=null, index=0;
  if (n%500===0) { type="group"; group=(bytes.readUInt32BE(4)%2)?"m":"v"; }
  else {
    const weights=FOODS.map(f=>1/f.multiplier), sum=weights.reduce((a,b)=>a+b,0);
    let roll=(bytes.readUInt32BE(4)/0x100000000)*sum;
    for(let i=0;i<8;i++){roll-=weights[i];if(roll<=0){index=i;break;}}
  }
  const winners=type==="group"?FOODS.map((f,i)=>f.group===group?i:-1).filter(i=>i>=0):[index];
  const payout=winners.reduce((sum,i)=>sum+bets[i]*FOODS[i].multiplier,0);
  const target=type==="single"?index:winners[bytes.readUInt32BE(0)%winners.length];
  return {type,group,index:type==="single"?index:null,target,winners,totalBet,payout,net:payout-totalBet};
}
module.exports={play,FOODS,MAX_TOTAL_BET};
