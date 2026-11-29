"use strict";
const crypto=require("crypto");
const FOODS=Object.freeze([
 {emoji:"🥕",multiplier:5,group:"v"},{emoji:"🥑",multiplier:5,group:"v"},
 {emoji:"🥬",multiplier:5,group:"v"},{emoji:"🍅",multiplier:5,group:"v"},
 {emoji:"🌯",multiplier:10,group:"m"},{emoji:"🌭",multiplier:15,group:"m"},
 {emoji:"🍕",multiplier:25,group:"m"},{emoji:"🍗",multiplier:45,group:"m"}
]);
const BET_MS=20000,SPIN_MS=5000,WAIT_MS=4000,CYCLE_MS=BET_MS+SPIN_MS+WAIT_MS,MAX_TOTAL_BET=5000000;
function secretValue(secret){const v=String(secret||process.env.WALIMA_GAME_SECRET||process.env.JWT_SECRET||"");if(v.length<24)throw Object.assign(new Error("سر اللعبة غير مضبوط على الخادم"),{status:503});return v;}
function rngFor(round,secret,label="round"){const d=crypto.createHmac("sha256",secretValue(secret)).update(label+":"+String(round)).digest();let a=d.readUInt32BE(0);return()=>{a=(a+0x6D2B79F5)>>>0;let x=a;x=Math.imul(x^(x>>>15),x|1);x^=x+Math.imul(x^(x>>>7),x|61);return((x^(x>>>14))>>>0)/4294967296;};}
function pickInGroup(group,random){const ids=FOODS.map((f,i)=>f.group===group?i:-1).filter(i=>i>=0);return ids[Math.floor(random()*ids.length)];}
function winnersOf(o){return o.type==="group"?FOODS.map((f,i)=>f.group===o.group?i:-1).filter(i=>i>=0):[o.index];}
function outcomeFor(round,secret){const random=rngFor(round,secret),block=Math.floor(round/500),gr=rngFor(block+7777777,secret,"group"),groupRound=block*500+Math.floor(gr()*500),group=gr()<0.5?"v":"m";let o;if(round===groupRound)o={type:"group",group,index:null};else{const w=FOODS.map(f=>1/f.multiplier),sum=w.reduce((a,b)=>a+b,0);let p=random()*sum,i=0;for(;i<w.length;i++){p-=w[i];if(p<=0)break;}o={type:"single",index:Math.min(i,7),group:null};}o.target=o.type==="single"?o.index:pickInGroup(o.group,random);o.winners=winnersOf(o);return o;}
function normalizeBets(bets){if(!Array.isArray(bets)||bets.length!==8||bets.some(x=>!Number.isSafeInteger(x)||x<0||x%10!==0))throw Object.assign(new Error("توزيع الرهانات غير صحيح"),{status:400});const totalBet=bets.reduce((a,b)=>a+b,0);if(!Number.isSafeInteger(totalBet)||totalBet<10||totalBet>MAX_TOTAL_BET)throw Object.assign(new Error("إجمالي الرهان خارج الحد المسموح"),{status:400});return{bets:bets.slice(),totalBet};}
function state(now=Date.now(),secret){const round=Math.floor(now/CYCLE_MS),elapsedMs=now-round*CYCLE_MS,phase=elapsedMs<BET_MS?"bet":elapsedMs<BET_MS+SPIN_MS?"spin":elapsedMs<BET_MS+SPIN_MS+3000?"result":"wait",history=[];for(let k=1;k<=8;k++){const o=outcomeFor(round-k,secret);history.push(o.type==="group"?o.group:String(o.index));}return{round,elapsedMs,phase,serverTime:now,outcome:elapsedMs>=BET_MS+SPIN_MS?outcomeFor(round,secret):null,history,betMs:BET_MS,spinMs:SPIN_MS,cycleMs:CYCLE_MS};}
function play(bets,round,now=Date.now(),secret){if(!Number.isSafeInteger(round)||round<0)throw Object.assign(new Error("رقم الجولة غير صحيح"),{status:400});const current=Math.floor(now/CYCLE_MS),elapsed=now-current*CYCLE_MS;if(round!==current||elapsed<BET_MS||elapsed>=BET_MS+SPIN_MS+3000)throw Object.assign(new Error("انتهى وقت اعتماد الرهانات لهذه الجولة"),{status:409});const n=normalizeBets(bets),outcome=outcomeFor(round,secret),payout=winnersOf(outcome).reduce((sum,i)=>sum+n.bets[i]*FOODS[i].multiplier,0);if(!Number.isSafeInteger(payout))throw Object.assign(new Error("قيمة المكسب خارج الحد المسموح"),{status:400});return{round,requestedBets:n.bets,totalBet:n.totalBet,payout,net:payout-n.totalBet,outcome};}
module.exports={FOODS,BET_MS,SPIN_MS,WAIT_MS,CYCLE_MS,MAX_TOTAL_BET,state,play,outcomeFor,winnersOf,normalizeBets};
