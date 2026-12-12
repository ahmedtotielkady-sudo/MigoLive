function rHostPerformance(m){
  const u=U(),api=window.migoApi;
  const now=new Date(),month=now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0');
  m.innerHTML='<button class="btn o s" id="bk">← رجوع</button><section style="margin:10px -12px 14px;padding:24px 16px;border-radius:0 0 18px 18px;background:linear-gradient(145deg,#650b78,#26083f);color:#fff;text-align:center"><h3 style="margin:0 0 14px">📊 الأداء الشهري</h3><img id="host-performance-avatar" alt="" style="width:88px;height:88px;border-radius:50%;object-fit:cover;border:3px solid rgba(255,255,255,.75);margin:0 auto 12px;background:#351047"><div style="font-size:19px;font-weight:700" id="host-performance-name">أداء المضيف</div><div style="opacity:.9;margin-top:5px" id="host-performance-id">ID —</div><div style="opacity:.9;margin-top:5px" id="host-performance-agency">الوكالة —</div></section><div class="card"><label class="mu" for="host-performance-month">اختر الشهر</label><input class="in" id="host-performance-month" type="month" value="'+month+'"><section id="host-server-performance"><p class="mu">جارٍ تحميل الأداء الفعلي…</p></section></div><section class="card" id="host-salary-panel"><b>💵 راتبي بالدولار</b><p class="mu">يضاف الراتب بعد تسوية التارجت المعتمدة.</p><div class="mu">جارٍ تحميل رصيد الراتب…</div></section>';
  m.querySelector('#bk').onclick=()=>goBack('me');
  const box=m.querySelector('#host-server-performance'),picker=m.querySelector('#host-performance-month'),salaryBox=m.querySelector('#host-salary-panel');
  const makeSalaryKey=()=>window.crypto&&typeof window.crypto.randomUUID==='function'?window.crypto.randomUUID().replace(/-/g,''):('salary'+Date.now().toString(36)+Math.random().toString(36).slice(2,18));
  if(!api||!u){box.innerHTML='<p class="err">تعذر تحميل الأداء.</p>';salaryBox.innerHTML='<p class="err">الاتصال غير متاح.</p>';return}
  const loadSalary=async()=>{
    try{
      const salary=await api('/host-performance/salary');
      const balance=Number(salary.balanceUsd)||0,history=Array.isArray(salary.transactions)?salary.transactions:[];
      salaryBox.innerHTML='<b>💵 راتبي بالدولار</b>'+
        '<div class="sec" style="margin-top:10px"><div class="card grow"><div class="mu">المتاح للسحب</div><b style="font-size:25px;color:var(--gd)">$'+balance.toFixed(2)+'</b></div>'+
        '<div class="card grow"><div class="mu">إجمالي ما كسبته</div><b style="font-size:21px">$'+(Number(salary.lifetimeEarnedUsd)||0).toFixed(2)+'</b></div></div>'+
        '<div class="card"><b>سحب الراتب عملات</b><p class="mu">كل 1 دولار = 45 جنيهًا، وكل 1,000 عملة = 25 جنيهًا. كل دولار يساوي 1,800 عملة.</p>'+
        '<label class="mu" for="host-salary-amount">المبلغ بالدولار</label><input class="in" id="host-salary-amount" type="number" min="0.01" max="'+balance.toFixed(2)+'" step="0.01" inputmode="decimal" placeholder="مثال: 5">'+
        '<div class="mu" id="host-salary-preview">أدخل المبلغ لمعرفة عدد العملات.</div><button class="btn g w" id="host-salary-withdraw" type="button">تحويل الراتب إلى عملات</button><div class="mu" id="host-salary-message"></div></div>'+
        '<b>سجل الراتب والسحب</b>'+
        (history.map(item=>'<div class="row card"><div class="grow"><b>'+(item.kind==='earned'?'راتب تارجت مكتسب':'سحب راتب كعملات')+'</b><div class="mu">'+esc(item.description||'')+' · '+(item.createdAt?new Date(item.createdAt).toLocaleString('ar-EG'):'')+'</div></div><div style="text-align:end"><b>'+(item.kind==='earned'?'+':'−')+'$'+Number(item.amountUsd||0).toFixed(2)+'</b>'+(item.kind==='withdrawn'?'<div class="mu">🪙 '+fmt(item.coins||0)+'</div>':'')+'</div></div>').join('')||'<p class="mu">لا توجد حركات راتب حتى الآن.</p>');
      const amount=salaryBox.querySelector('#host-salary-amount'),preview=salaryBox.querySelector('#host-salary-preview'),submit=salaryBox.querySelector('#host-salary-withdraw'),message=salaryBox.querySelector('#host-salary-message');
      const updatePreview=()=>{const value=Number(amount.value),cents=Math.round(value*100);if(!Number.isFinite(value)||cents<1){preview.textContent='أدخل المبلغ لمعرفة عدد العملات.';return}preview.textContent='ستحصل على '+fmt(cents*18)+' عملة مقابل $'+(cents/100).toFixed(2)+' · المتاح $'+balance.toFixed(2)};
      amount.oninput=updatePreview;
      submit.onclick=async()=>{
        const value=Number(amount.value),cents=Math.round(value*100);
        if(!Number.isFinite(value)||cents<1||Math.abs(value-cents/100)>0.000001){message.textContent='أدخل مبلغًا صحيحًا حتى منزلتين عشريتين.';return}
        if(cents>Math.round(balance*100)){message.textContent='المبلغ أكبر من رصيد راتبك المتاح.';return}
        const coins=cents*18;
        if(!confirm('تأكيد تحويل $'+(cents/100).toFixed(2)+' إلى '+fmt(coins)+' عملة؟ سيتم خصم المبلغ من رصيد راتبك وإضافة العملات إلى محفظتك.'))return;
        submit.disabled=true;message.textContent='جارٍ تنفيذ التحويل بأمان…';
        try{
          const result=await api('/host-performance/salary/withdraw',{method:'POST',headers:{'Idempotency-Key':makeSalaryKey()},body:JSON.stringify({amountUsd:cents/100})});
          message.textContent='تم تحويل $'+Number(result.withdrawnUsd).toFixed(2)+' وإضافة '+fmt(result.creditedCoins)+' عملة.';
          if(U())U().coins=Number(result.coins)||U().coins;
          const coinNode=document.getElementById('mycoins');if(coinNode)coinNode.textContent=fmt(U().coins);
          window.dispatchEvent(new Event('migo:wallet-updated'));
          if(window.MigoWallet&&typeof window.MigoWallet.refresh==='function')window.MigoWallet.refresh().catch(()=>{});
          await loadSalary();
        }catch(error){message.textContent=error.message||'تعذر تحويل الراتب.'}
        finally{submit.disabled=false}
      };
    }catch(error){salaryBox.innerHTML='<b>💵 راتبي بالدولار</b><p class="err">'+esc(error.message||'تعذر تحميل رصيد الراتب')+'</p>'}
  };
  const load=async()=>{
    box.innerHTML='<p class="mu">جارٍ تحميل بيانات الشهر من الخادم…</p>';
    try{
      const result=await api('/host-performance/me?month='+encodeURIComponent(picker.value||month));
      const totals=result.totals||{},host=result.host||{},agency=result.agency||{},days=result.days||[];
      const rows='<tr style="font-weight:700;background:rgba(124,58,237,.07)"><td>الإجمالي</td><td>'+fmt(totals.activeDays||0)+'</td><td>'+fmt(totals.hours||0)+'</td><td>'+fmt(totals.receivedGiftCoins||0)+'</td></tr>'+(days.length?days.map(day=>'<tr><td>'+esc(day.date.slice(5))+'</td><td>'+fmt(day.active?1:0)+'</td><td>'+fmt(day.hours||0)+'</td><td>'+fmt(day.receivedGiftCoins||0)+'</td></tr>').join(''):'<tr><td colspan="4" class="mu">لا يوجد نشاط استضافة مسجل في هذا الشهر.</td></tr>');
      m.querySelector('#host-performance-name').textContent=host.name||u.name||'المضيف';
      const avatarNode=m.querySelector('#host-performance-avatar');if(avatarNode&&host.avatar){avatarNode.src=host.avatar;avatarNode.hidden=false}else if(avatarNode){avatarNode.hidden=true}
      m.querySelector('#host-performance-id').textContent='ID - '+(host.uid||u.uid||'—');
      m.querySelector('#host-performance-agency').textContent='الوكالة: '+(agency.name||'غير مرتبط بوكالة مضيفين')+(agency.code?' · '+agency.code:'');
      box.innerHTML='<div class="sec"><div class="card grow"><div class="mu">الأيام السارية</div><b style="font-size:22px">'+fmt(totals.activeDays||0)+'</b></div><div class="card grow"><div class="mu">ساعات الاستضافة الفعلية</div><b style="font-size:22px">'+fmt(totals.hours||0)+'</b></div></div><div class="sec"><div class="card grow"><div class="mu">العملات المستلمة من الهدايا</div><b style="font-size:22px">🎁 '+fmt(totals.receivedGiftCoins||0)+'</b></div><div class="card grow"><div class="mu">عدد الهدايا</div><b style="font-size:22px">'+fmt(totals.receivedGiftCount||0)+'</b></div></div><div class="tbw"><table><thead><tr><th>التاريخ</th><th>الأيام السارية</th><th>ساعات الغرفة</th><th>العملات المستلمة</th></tr></thead><tbody>'+rows+'</tbody></table></div><div class="mu" style="margin-top:8px">يُحسب الوقت من جلسات التواجد الفعلية داخل الغرف كمضيف، ويُغلق تلقائياً بعد انتهاء نبض الاتصال.</div>';
    }catch(error){box.innerHTML='<p class="err">'+esc(error.message||'تعذر تحميل الأداء الشهري')+'</p>'}
  };
  picker.addEventListener('change',load);
  load();
  loadSalary();
}
