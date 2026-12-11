/* MigoLive production API bridge.
 * Authentication, wallet reads, rooms and direct messages use the Railway API.
 * Local UI data is only a presentation cache; server remains authoritative.
 */
(() => {
  'use strict';
  const API = /^(https?:\/\/localhost|capacitor:\/\/localhost)$/i.test(location.origin) ? 'https://migolive-api-production.up.railway.app/api' : '/api';
  const TOKEN_KEY = 'migolive_token';
  const DEVICE_KEY = 'migolive_device_id_v1';
  let deviceInfoPromise = null;
  async function deviceHeaders() {
    if (!deviceInfoPromise) deviceInfoPromise = (async () => {
      let id = ''; let info = {};
      // Keep the exact same device identity across app upgrades and WebView restarts.
      // Prefer the persisted ID used when the account session was issued; native IDs
      // are only a first-install fallback because plugin availability can vary by build.
      // Match the identity used by the login flow and the room/voice modules.
      // The legacy key is preferred because existing sessions were issued from it;
      // the v1 key is migrated only when the legacy key does not exist.
      try { id = localStorage.getItem('migolive_device_id') || localStorage.getItem(DEVICE_KEY) || ''; } catch (_) {}
      try {
        const nativeDevice = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Device;
        if (nativeDevice && typeof nativeDevice.getInfo === 'function') info = await nativeDevice.getInfo() || {};
      } catch (_) {}
      try {
        if (!/^[A-Za-z0-9_-]{20,100}$/.test(id)) {
          if (window.crypto && window.crypto.getRandomValues) {
            const bytes = new Uint8Array(24);
            window.crypto.getRandomValues(bytes);
            id = Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
          } else {
            id = 'mg' + Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
          }
        }
        // Keep both keys synchronized to prevent different app modules from
        // generating different HMAC fingerprints for the same logged-in user.
        localStorage.setItem('migolive_device_id',id);
        localStorage.setItem(DEVICE_KEY,id);
      } catch (_) {}
      const ua = navigator.userAgent || '';
      const match = ua.match(/;\s*([^;)]+)\s+Build\//i);
      let appVersion = String(info.appVersion || '');
      try { if (!appVersion && typeof installedAppVersion === 'function') appVersion = await installedAppVersion(); } catch (_) {}
      return { 'X-Migo-Device-ID': id, 'X-Migo-Device-Platform': String(info.platform || (window.Capacitor && window.Capacitor.getPlatform && window.Capacitor.getPlatform()) || 'web').slice(0,32), 'X-Migo-Device-Model': String(info.model || (match && match[1]) || 'غير معروف').slice(0,120), 'X-Migo-Device-Manufacturer': String(info.manufacturer || '').slice(0,80), 'X-Migo-OS-Version': String(info.osVersion || '').slice(0,40), 'X-Migo-App-Version': String(appVersion || '1.0.1').slice(0,32) };
    })();
    return deviceInfoPromise;
  }
  const $id = (id) => document.getElementById(id);
  const token = () => { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (_) { return ''; } };
  const saveToken = (v) => { try { if (v) localStorage.setItem(TOKEN_KEY, v); else localStorage.removeItem(TOKEN_KEY); } catch (_) {} };
  async function api(path, options = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {}, await deviceHeaders());
    if (token()) headers.Authorization = 'Bearer ' + token();
    let response;
    const method = String(options.method || 'GET').toUpperCase();
    const requestOptions = Object.assign({}, options, { headers });
    // Wallet polling must bypass browser/WebView ETag caching: a 304 has no JSON
    // body and the API wrapper correctly treats it as a failed API response.
    if (method === 'GET') requestOptions.cache = 'no-store';
    try {
      response = await fetch(API + path, requestOptions);
      markNetworkOnline();
    } catch (error) {
      markNetworkOffline();
      throw error;
    }
    let data = {};
    try { data = await response.json(); } catch (_) {}
    if (!response.ok || data.ok === false) {
      const error = new Error(data.message || ('HTTP ' + response.status));
      error.code = data.code || '';
      // A legacy token can be bound to a different device ID after an APK/WebView
      // upgrade. Stop protected game calls and require a fresh login so the server
      // can bind a new token to the stable persisted device identity.
      if (response.status === 401 && data.code === 'DEVICE_MISMATCH') {
        saveToken('');
        if (typeof forceOut === 'function') forceOut('تم تحديث التحقق من الجهاز. سجّل الدخول مرة أخرى لمزامنة الرصيد والألعاب.');
      }
      // Preserve authoritative server balance on rejected game bets so the iframe
      // can reconcile immediately instead of keeping a stale local wallet value.
      if (Number.isSafeInteger(Number(data.coins)) && Number(data.coins) >= 0) {
        error.coins = Number(data.coins);
      }
      error.status = response.status;
      throw error;
    }
    return data;
  }
  window.migoApi = api;
  window.migoDeviceHeaders = deviceHeaders;

  // Server-controlled mandatory update gate. APK installation still requires Android confirmation.
  const MIGO_APP_VERSION = '1.0.1';
  let updateGateVisible = false;
  function compareVersions(a, b) {
    const pa=String(a||'0').split(/[+-]/)[0].split('.').map(Number);
    const pb=String(b||'0').split(/[+-]/)[0].split('.');
    for(let i=0;i<3;i++){const x=pa[i]||0,y=pb[i]||0;if(x!==y)return x<y?-1:1}
    return 0;
  }
  function showMandatoryUpdate(policy) {
    if(updateGateVisible)return;
    updateGateVisible=true;
    const overlay=document.createElement('div');
    overlay.id='migo-mandatory-update';
    overlay.style.cssText='position:fixed;inset:0;z-index:2147483647;background:#090516;color:#fff;display:flex;align-items:center;justify-content:center;padding:24px;font-family:system-ui,sans-serif;text-align:center';
    const card=document.createElement('div');
    card.style.cssText='width:100%;max-width:420px;background:#1a1035;border:1px solid #7542bb;border-radius:22px;padding:26px;box-shadow:0 12px 50px #0009';
    const title=document.createElement('h2');title.textContent='📲 تحديث إجباري مطلوب';title.style.cssText='font-size:24px;margin:0 0 14px;color:#ffc24a';
    const message=document.createElement('p');message.textContent=policy.message||'يتوفر تحديث جديد. حدّث التطبيق للمتابعة.';message.style.cssText='line-height:1.8;margin:0 0 18px';
    const version=document.createElement('p');version.textContent='الإصدار المطلوب: '+policy.minimumVersion;version.style.cssText='color:#c7b5ee;margin:0 0 20px';
    const button=document.createElement('button');button.type='button';button.textContent='تنزيل التحديث';button.style.cssText='width:100%;padding:15px;border:0;border-radius:13px;background:linear-gradient(90deg,#7c3aed,#a855f7);color:white;font-weight:800;font-size:16px';
    button.onclick=()=>{if(/^https:\/\//i.test(policy.downloadUrl||''))location.href=policy.downloadUrl;else alert('رابط التحديث غير متاح حالياً. تواصل مع الإدارة.')};
    card.append(title,message,version,button);overlay.append(card);document.body.append(overlay);
    document.body.style.overflow='hidden';
  }
  async function installedAppVersion(){
    try{
      const app=window.Capacitor&&window.Capacitor.Plugins&&window.Capacitor.Plugins.App;
      if(app&&typeof app.getInfo==='function'){
        const info=await app.getInfo();
        if(info&&info.version)return String(info.version);
      }
    }catch(_){}
    return MIGO_APP_VERSION;
  }
  let installedVersionPromise=null;
  async function checkMandatoryUpdate(){
    try{
      if(!installedVersionPromise)installedVersionPromise=installedAppVersion();
      const installed=await installedVersionPromise;
      const response=await fetch(API+'/app-update/status?version='+encodeURIComponent(installed),{cache:'no-store'});
      if(!response.ok)return;
      const data=await response.json(),policy=data.policy||{};
      const individuallyBlocked=Array.isArray(policy.blockedVersions)&&policy.blockedVersions.includes(installed);
      if(individuallyBlocked||(policy.enabled&&compareVersions(installed,policy.minimumVersion)<0))showMandatoryUpdate(policy);
    }catch(_){}
  }
  checkMandatoryUpdate();
  setInterval(checkMandatoryUpdate,60000);

  // Server-backed maintenance gate. It checks on launch, reconnect, and periodically.
  let maintenanceOverlay=null;
  function removeMaintenanceGate(){
    if(maintenanceOverlay){maintenanceOverlay.remove();maintenanceOverlay=null;document.body.style.overflow='';}
  }
  function showMaintenanceGate(policy){
    if(maintenanceOverlay)return;
    const overlay=document.createElement('div');
    overlay.id='migo-maintenance-gate';
    overlay.setAttribute('role','alert');
    overlay.style.cssText='position:fixed;inset:0;z-index:2147483646;background:#090516;color:#fff;display:flex;align-items:center;justify-content:center;padding:24px;font-family:system-ui,sans-serif;text-align:center';
    const card=document.createElement('div');
    card.style.cssText='width:100%;max-width:420px;background:#1a1035;border:1px solid #7542bb;border-radius:22px;padding:26px;box-shadow:0 12px 50px #0009';
    const icon=document.createElement('div');icon.textContent='🛠️';icon.style.cssText='font-size:48px;margin-bottom:12px';
    const title=document.createElement('h2');title.textContent='ميجو لايف في وضع الصيانة';title.style.cssText='font-size:22px;margin:0 0 14px;color:#ffc24a';
    const message=document.createElement('p');message.textContent=policy.message||'التطبيق متوقف مؤقتًا للصيانة. سنعود للعمل قريبًا.';message.style.cssText='line-height:1.9;margin:0 0 16px';
    const end=document.createElement('p');end.style.cssText='color:#c7b5ee;font-size:13px;margin:0';
    if(policy.endsAt){try{end.textContent='العودة المتوقعة: '+new Intl.DateTimeFormat('ar-EG',{timeZone:'Africa/Cairo',dateStyle:'medium',timeStyle:'short'}).format(new Date(policy.endsAt))+' بتوقيت القاهرة';}catch(_){end.textContent='موعد العودة: '+policy.endsAt;}}
    else end.textContent='سنبلغك عند انتهاء الصيانة.';
    card.append(icon,title,message,end);overlay.append(card);document.body.append(overlay);
    document.body.style.overflow='hidden';maintenanceOverlay=overlay;
  }
  async function checkMaintenance(){
    try{
      const headers=await deviceHeaders();
      if(token())headers.Authorization='Bearer '+token();
      const response=await fetch(API+'/maintenance/status',{headers,cache:'no-store'});
      if(!response.ok)return;
      const data=await response.json(),policy=data.maintenance||{};
      // Keep the login screen available to users without a session; the API
      // itself blocks registration and protected operations during maintenance.
      if(token()&&policy.enabled&&!data.ownerBypass)showMaintenanceGate(policy);
      else removeMaintenanceGate();
    }catch(_){}
  }
  checkMaintenance();
  setInterval(checkMaintenance,15000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){checkMaintenance();checkMandatoryUpdate();}});


  const message = (text) => { const el = $id('aerr'); if (el) el.textContent = text; else if (typeof toast === 'function') toast(text); };

  // Graceful offline gate: wait 7 seconds before blocking the app, then resume automatically.
  let offlineTimer = null;
  let offlineOverlay = null;
  function showOfflineGate() {
    if (offlineOverlay || !document.body) return;
    offlineOverlay = document.createElement('div');
    offlineOverlay.id = 'migo-offline-gate';
    offlineOverlay.setAttribute('role', 'alert');
    offlineOverlay.setAttribute('aria-live', 'assertive');
    offlineOverlay.style.cssText = 'position:fixed;inset:0;z-index:2147483646;background:rgba(8,5,20,.97);color:#fff;display:flex;align-items:center;justify-content:center;padding:24px;font-family:system-ui,sans-serif;text-align:center';
    const card = document.createElement('div');
    card.style.cssText = 'width:100%;max-width:380px;background:#1a1035;border:1px solid #7542bb;border-radius:20px;padding:28px 22px;box-shadow:0 12px 50px #0009';
    const title = document.createElement('h2');
    title.textContent = '📡 الإنترنت لا يعمل';
    title.style.cssText = 'font-size:23px;margin:0 0 12px;color:#ffc24a';
    const note = document.createElement('p');
    note.textContent = 'تأكد من اتصالك بالإنترنت. سيعود التطبيق للعمل تلقائياً بمجرد رجوع الاتصال.';
    note.style.cssText = 'line-height:1.9;margin:0;color:#eee';
    card.append(title, note);
    offlineOverlay.append(card);
    document.body.append(offlineOverlay);
    document.body.style.overflow = 'hidden';
  }
  function clearOfflineGate() {
    if (offlineTimer) clearTimeout(offlineTimer);
    offlineTimer = null;
    if (offlineOverlay) offlineOverlay.remove();
    offlineOverlay = null;
    if (!document.getElementById('migo-mandatory-update')) document.body.style.overflow = '';
  }
  function markNetworkOffline() {
    if (offlineTimer || offlineOverlay) return;
    offlineTimer = setTimeout(() => {
      offlineTimer = null;
      showOfflineGate();
    }, 7000);
  }
  function markNetworkOnline() {
    clearOfflineGate();
  }
  window.addEventListener('offline', markNetworkOffline);
  window.addEventListener('online', () => {
    markNetworkOnline();
    if (typeof refreshWalletSafely === 'function') refreshWalletSafely();
  });
  if (navigator.onLine === false) markNetworkOffline();


  // Bind the existing owner Coins form to the server-authoritative wallet.
  // No new controls are added; only the existing username/amount/Execute form is handled.
  const ownerAdjustmentRetries = new WeakMap();
  function findCoinsAdjustmentForm(node) {
    let root = node && node.closest && (node.closest('form') || node.closest('[role="form"]'));
    if (!root && node && node.parentElement) {
      let current = node.parentElement;
      for (let depth = 0; depth < 5 && current; depth++, current = current.parentElement) {
        const fields = Array.from(current.querySelectorAll('input'));
        // Accept both the original placeholder and the normalized ID placeholder.
        // The first server-backed adjustment changes the placeholder, so matching
        // only "اسم المستخدم" made later clicks fall through to the local handler.
        if (fields.some(x => /اسم المستخدم|رقم ID المستخدم|رقم المعرف/i.test(x.placeholder || '')) &&
            fields.some(x => /العدد/.test(x.placeholder || ''))) { root = current; break; }
      }
    }
    if (!root) return null;
    const inputs = Array.from(root.querySelectorAll('input'));
    const username = inputs.find(x => /اسم المستخدم|رقم ID المستخدم|رقم المعرف/i.test(x.placeholder || ''));
    const amount = inputs.find(x => /العدد/.test(x.placeholder || ''));
    if (username) username.placeholder = 'رقم ID المستخدم';
    return username && amount ? { root, username, amount } : null;
  }
  async function submitExistingCoinsAdjustment(node) {
    const form = findCoinsAdjustmentForm(node);
    if (!form) return false;
    const rawUid = String(form.username.value || '').trim()
      .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
      .replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
      .replace(/٬/g, '').replace(/,/g, '');
    const targetUid = Number(rawUid);
    const rawAmount = String(form.amount.value || '').trim()
      .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
      .replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
      .replace(/[٬,]/g, '').replace(/٫/g, '.')
      .replace(/[−–—]/g, '-');
    const signedAmount = Number(rawAmount);
    const amount = Math.abs(signedAmount);
    if (!/^\d{6,10}$/.test(rawUid) || !Number.isSafeInteger(targetUid) ||
        !Number.isSafeInteger(signedAmount) || signedAmount === 0 || amount > 1000000000) {
      if (typeof toast === 'function') toast('اكتب رقم ID صحيحًا (6 إلى 10 أرقام) وعدد عملات صحيحًا غير صفر؛ استخدم السالب للخصم');
      return true;
    }
    const action = signedAmount < 0 ? 'debit' : 'credit';
    let pending = ownerAdjustmentRetries.get(form.root);
    if (!pending || pending.targetUid !== targetUid || pending.amount !== signedAmount) {
      if (!window.crypto || !window.crypto.getRandomValues) {
        if (typeof toast === 'function') toast('تعذر تأمين العملية');
        return true;
      }
      const bytes = new Uint8Array(20);
      window.crypto.getRandomValues(bytes);
      pending = { targetUid, amount: signedAmount, key: 'owner-adjust-' +
        Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('') };
      ownerAdjustmentRetries.set(form.root, pending);
    }
    const button = Array.from(form.root.querySelectorAll('button,input[type="submit"]'))
      .find(x => /تنفيذ/.test(x.textContent || x.value || ''));
    if (button) button.disabled = true;
    try {
      const data = await api('/wallet/admin/' + action, {
        method: 'POST',
        headers: { 'Idempotency-Key': pending.key },
        body: JSON.stringify({
          targetUid,
          amount,
          description: signedAmount < 0 ? 'خصم من صفحة العملات بواسطة المالك' : 'شحن من صفحة العملات بواسطة المالك'
        })
      });
      ownerAdjustmentRetries.delete(form.root);
      if (data && Number.isSafeInteger(Number(data.uid)) && Number.isFinite(Number(data.coins))) {
        const targetKey = Object.keys(DB.users || {}).find(key =>
          Number(DB.users[key] && DB.users[key].uid) === Number(data.uid));
        if (targetKey) {
          DB.users[targetKey].coins = Number(data.coins);
          save();
        }
      }
      if (typeof toast === 'function') {
        toast((signedAmount < 0 ? 'تم الخصم بنجاح' : 'تم الشحن بنجاح') +
          ' · الرصيد الحالي: ' + Number(data.coins).toLocaleString('ar-EG') + ' عملة');
      }
      if (typeof me !== 'undefined' && me && DB?.users?.[me] &&
          Number(DB.users[me].uid) === Number(data.uid)) refreshWallet().catch(() => {});
      window.dispatchEvent(new Event('migo:wallet-updated'));
    } catch (error) {
      if (typeof toast === 'function') {
        toast('لم يتم تأكيد العملية: ' + error.message +
          ' · أعد المحاولة بنفس البيانات دون تغييرها لتجنب تكرار الحركة');
      }
    } finally {
      if (button) button.disabled = false;
    }
    return true;
  }
  // Approve receipt-backed package top-ups on the server, not only in localStorage.
  // The top-up request itself is local in this build; approval is the point where
  // the canonical server wallet must be credited.
  async function approveTopupOnServer(button) {
    const index = Number(button && button.getAttribute('data-tok'));
    const topup = Number.isInteger(index) && index >= 0 ? DB.topups[index] : null;
    const user = topup && DB.users[topup.user];
    const targetUid = Number(user && user.uid);
    const amount = Number(topup && topup.amount);
    if (!topup || topup.status !== 'pending' || !user ||
        !Number.isSafeInteger(targetUid) || targetUid < 100000 ||
        !Number.isSafeInteger(amount) || amount < 1) {
      if (typeof toast === 'function') toast('طلب الشحن غير صالح أو تمت معالجته');
      return;
    }
    if (button) button.disabled = true;
    try {
      const stableId = String(topup.id || '');
      if (!/^\d{10,20}$/.test(stableId)) throw new Error('رقم طلب الشحن غير صالح');
      const data = await api('/wallet/admin/credit', {
        method: 'POST',
        headers: { 'Idempotency-Key': 'topup-approval-' + stableId },
        body: JSON.stringify({
          targetUid,
          amount,
          description: 'اعتماد طلب شحن بإيصال' + (topup.pack ? ' · باقة ' + Number(topup.pack.coins || amount) : '')
        })
      });
      // Only mark the receipt approved after the server confirms its atomic ledger write.
      topup.status = 'ok';
      user.coins = Number(data.coins);
      if (typeof addCharge === 'function') addCharge(topup.user, amount);
      if (typeof notifyUserResult === 'function') {
        notifyUserResult(topup.user, 'تم تنفيذ شحن ' + amount.toLocaleString('ar-EG') +
          ' عملة بنجاح. رصيدك الآن ' + Number(data.coins).toLocaleString('ar-EG') + ' عملة');
      }
      if (typeof logIt === 'function') logIt('مالك', 'شحن ' + amount + ' عملة لـ ' + (user.name || targetUid) + ' (إيصال)');
      save();
      if (typeof toast === 'function') toast('تم الشحن وحفظ الرصيد');
      if (typeof render === 'function') render();
      window.dispatchEvent(new Event('migo:wallet-updated'));
    } catch (error) {
      if (typeof toast === 'function') {
        toast('لم يتم تأكيد الشحن: ' + (error.message || 'خطأ غير معروف') +
          ' · الطلب لم يُعتمد محلياً، ويمكن إعادة المحاولة بأمان');
      }
    } finally {
      if (button) button.disabled = false;
    }
  }

  document.addEventListener('submit', async event => {
    const form = findCoinsAdjustmentForm(event.target);
    if (!form) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    await submitExistingCoinsAdjustment(form.root);
  }, true);
  document.addEventListener('click', async event => {
    const button = event.target && event.target.closest &&
      event.target.closest('button,input[type="submit"]');
    if (!button) return;
    if (button.hasAttribute('data-tok')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      await approveTopupOnServer(button);
      return;
    }
    if (!/تنفيذ/.test(button.textContent || button.value || '')) return;
    const form = findCoinsAdjustmentForm(button);
    if (!form) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    await submitExistingCoinsAdjustment(form.root);
  }, true);

  const cacheUser = async (user, password) => {
    const key = 'server-' + String(user.uid);
    const old = DB.users[key] || {};
    DB.users[key] = Object.assign(old, {
      name: user.displayName || user.username || ('عضو ' + user.uid),
      username: user.username, phone: user.phone || '', email: user.email || '', uid: user.uid,
      coins: Number(user.coins) || 0, role: user.role || 'user',
      avatar: user.avatar || '', pass: password ? await hash(password) : (old.pass || ''),
      serverId: user.id, serverBacked: true, banned: false
    });
    return key;
  };
  // Add a country-aware registration contact form without replacing the existing auth screen.
  function installInternationalContactFields() {
    const phoneInput = $id('reg-phone');
    if (!phoneInput || $id('reg-country')) return;
    const flagFor = code => String(code || '').toUpperCase().replace(/[A-Z]/g, c => String.fromCodePoint(127397 + c.charCodeAt(0)));
    const countryWrap = document.createElement('div');
    countryWrap.id = 'reg-phone-country-wrap';
    countryWrap.className = 'mowj-country-picker';
    countryWrap.setAttribute('dir', 'rtl');

    const countryFlag = document.createElement('span');
    countryFlag.id = 'reg-country-flag';
    countryFlag.className = 'mowj-country-flag';
    countryFlag.setAttribute('aria-hidden', 'true');
    countryFlag.textContent = '🇪🇬';

    const countrySelect = document.createElement('select');
    countrySelect.id = 'reg-country';
    countrySelect.className = 'mowj-country-select';
    countrySelect.setAttribute('aria-label', 'دولة رقم الهاتف');
    countrySelect.innerHTML = '<option value="EG">مصر</option>';

    const countryCode = document.createElement('span');
    countryCode.id = 'reg-country-code';
    countryCode.className = 'mowj-country-code';
    countryCode.textContent = '+20';

    const countryChevron = document.createElement('span');
    countryChevron.className = 'mowj-country-chevron';
    countryChevron.setAttribute('aria-hidden', 'true');
    countryChevron.textContent = '⌄';

    countryWrap.append(countryFlag, countrySelect, countryCode, countryChevron);
    phoneInput.insertAdjacentElement('beforebegin', countryWrap);

    if (!$id('mowj-country-picker-style')) {
      const style = document.createElement('style');
      style.id = 'mowj-country-picker-style';
      style.textContent = `
        body.auth-screen #auth .mowj-country-picker{
          box-sizing:border-box;display:flex;align-items:center;gap:10px;width:100%;
          min-height:66px;margin:8px 0 12px;padding:9px 13px;
          border:1.7px solid rgba(190,255,220,.82);border-radius:25px;
          background:linear-gradient(120deg,rgba(3,65,38,.94),rgba(9,91,52,.76),rgba(3,55,34,.94));
          box-shadow:inset 0 0 16px rgba(43,255,147,.10),0 0 13px rgba(255,203,65,.13);
          direction:rtl;position:relative;z-index:4;transition:border-color .25s,box-shadow .25s;
        }
        body.auth-screen #auth .mowj-country-picker:focus-within{
          border-color:#f4d46e;box-shadow:inset 0 0 18px rgba(43,255,147,.14),0 0 17px rgba(255,203,65,.24);
        }
        body.auth-screen #auth .mowj-country-flag{
          display:grid;place-items:center;flex:0 0 43px;width:43px;height:43px;
          border-radius:15px;border:1px solid rgba(255,215,105,.85);
          background:linear-gradient(145deg,rgba(255,221,125,.18),rgba(0,75,40,.7));
          box-shadow:0 0 12px rgba(255,205,75,.17);font-size:24px;line-height:1;
        }
        body.auth-screen #auth .mowj-country-select{
          appearance:none;-webkit-appearance:none;flex:1 1 auto;width:1%;min-width:0;
          margin:0!important;padding:10px 4px!important;border:0!important;outline:0!important;
          background:transparent!important;color:#f4ffe9!important;font:inherit!important;
          font-size:17px!important;font-weight:700!important;box-shadow:none!important;direction:rtl;
        }
        body.auth-screen #auth .mowj-country-select option{background:#063b25;color:#fff}
        body.auth-screen #auth .mowj-country-code{
          flex:0 0 auto;padding:9px 12px;border:1px solid rgba(255,216,111,.8);
          border-radius:14px;color:#ffe39a;font-weight:800;font-size:16px;
          background:rgba(4,44,27,.72);text-shadow:0 0 8px rgba(255,211,92,.28);
        }
        body.auth-screen #auth .mowj-country-chevron{color:#f5d46f;font-size:25px;line-height:1;padding:0 3px}
        body.auth-screen #auth #reg-phone{
          box-sizing:border-box;border:1.6px solid rgba(190,255,220,.78)!important;
          border-radius:25px!important;background:rgba(5,73,43,.72)!important;
          color:#f5fff4!important;box-shadow:inset 0 0 15px rgba(35,255,142,.08)!important;
          min-height:66px;padding-inline:22px!important;
        }
        body.auth-screen #auth #reg-phone::placeholder{color:rgba(226,239,228,.58)!important}
      `;
      document.head.append(style);
    }

    const emailInput = document.createElement('input');
    emailInput.id = 'reg-email';
    emailInput.type = 'email';
    emailInput.className = 'in hide';
    emailInput.autocomplete = 'email';
    emailInput.inputMode = 'email';
    emailInput.placeholder = 'البريد الإلكتروني (بديل رقم الهاتف)';
    emailInput.setAttribute('aria-label', 'البريد الإلكتروني');
    emailInput.style.cssText = 'width:100%;box-sizing:border-box';
    phoneInput.insertAdjacentElement('afterend', emailInput);

    let allCountries = [{ country: 'EG', callingCode: '+20', name: 'مصر' }];
    const flagFor = code => String(code || '').toUpperCase().replace(/[A-Z]/g, c => String.fromCodePoint(127397 + c.charCodeAt(0)));
    const renderCountries = () => {
      const previous = countrySelect.value || 'EG';
      const list = allCountries;
      countrySelect.innerHTML = '';
      list.forEach(c => {
        const option = document.createElement('option');
        option.value = c.country;
        option.textContent = c.name;
        countrySelect.append(option);
      });
      if (list.some(c => c.country === previous)) countrySelect.value = previous;
      else if (list.some(c => c.country === 'EG')) countrySelect.value = 'EG';
      else if (list.length) countrySelect.value = list[0].country;
      const selected = list.find(c => c.country === countrySelect.value) || list[0];
      if (selected) {
        countryFlag.textContent = flagFor(selected.country);
        countryCode.textContent = selected.callingCode;
      }
    };
    countrySelect.addEventListener('change', () => {
      const selected = allCountries.find(c => c.country === countrySelect.value);
      if (selected) {
        countryFlag.textContent = flagFor(selected.country);
        countryCode.textContent = selected.callingCode;
      }
    });
    api('/auth/phone-countries').then(data => {
      if (Array.isArray(data.countries) && data.countries.length) {
        allCountries = data.countries;
        renderCountries();
      }
    }).catch(error => console.warn('Country list unavailable:', error.message));

    const syncVisibility = () => {
      const registering = !!(typeof reg !== 'undefined' && reg);
      countryWrap.classList.toggle('hide', !registering);
      emailInput.classList.toggle('hide', !registering);
    };
    const switchButton = $id('bsw');
    if (switchButton && !switchButton.dataset.migoContactWrapped) {
      const prior = switchButton.onclick;
      switchButton.onclick = function () {
        if (typeof prior === 'function') prior.apply(this, arguments);
        syncVisibility();
      };
      switchButton.dataset.migoContactWrapped = '1';
    }
    syncVisibility();
  }
  installInternationalContactFields();
  const originalLogin = $id('bin') && $id('bin').onclick;
  if ($id('bin') && typeof originalLogin === 'function') {
    $id('bin').onclick = async () => {
      const rawInput = ($id('u')?.value || '');
      const raw = rawInput.normalize('NFKC').trim();
      const phoneCountry = $id('reg-country')?.value || 'EG';
      let phone = ($id('reg-phone')?.value || '').trim()
        .replace(/[٠-٩]/g,d=>'٠١٢٣٤٥٦٧٨٩'.indexOf(d))
        .replace(/[۰-۹]/g,d=>'۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
        .replace(/[\s\u00a0\u200e\u200f\u202a-\u202e()-]/g,'');
      if (phoneCountry === 'EG') {
        if(/^01[0-9]{9}$/.test(phone)) phone='+20'+phone.slice(1);
        else if(/^00201[0-9]{9}$/.test(phone)) phone='+20'+phone.slice(4);
        else if(/^201[0-9]{9}$/.test(phone)) phone='+'+phone;
      }
      const email = ($id('reg-email')?.value || '').trim().toLowerCase();
      const password = $id('p')?.value || '';
      const registering = !!(typeof reg !== 'undefined' && reg);
      if (!raw || !password) return message('أدخل اسم المستخدم وكلمة المرور');
      if (registering) {
        const usernameLength = [...raw].length;
        if (usernameLength < 3) return message('اسم المستخدم يجب أن يكون 3 أحرف على الأقل');
        if (usernameLength > 24) return message('اسم المستخدم يجب ألا يزيد عن 24 حرفاً');
        if (!/^[\p{L}\p{N}_.-]+$/u.test(raw)) {
          return message('اسم المستخدم يقبل الحروف والأرقام والشرطة والشرطة السفلية والنقطة فقط، دون مسافات');
        }
        if (!phone && !email) return message('أدخل رقم الهاتف أو البريد الإلكتروني');
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return message('البريد الإلكتروني غير صحيح');
      }
      if (password.length < (registering ? 8 : 1)) return message(registering ? 'كلمة المرور يجب ألا تقل عن 8 أحرف' : 'أدخل كلمة المرور');
      const button = $id('bin');
      if (button) button.disabled = true;
      try {
        let data;
        if (registering) {
          data = await api('/auth/register', { method: 'POST', body: JSON.stringify({
            username: raw, displayName: raw, phone, phoneCountry, email, password
          }) });
        } else {
          data = await api('/auth/login', { method: 'POST', body: JSON.stringify({ identifier: raw, password }) });
        }
        saveToken(data.token);
        const key = await cacheUser(data.user, password);
        me = key;
        save();
        try { localStorage.setItem('mygo_session', key); localStorage.setItem('mygo_remember_login', '1'); } catch (_) {}
        message('');
        start();
        refreshWallet().catch(() => {});
        if (typeof toast === 'function') toast(registering ? ('تم إنشاء الحساب · رقم ID: ' + data.user.uid) : 'تم تسجيل الدخول بنجاح');
      } catch (error) {
        message(error.message || 'تعذر الاتصال');
      } finally {
        if (button) button.disabled = false;
      }
    };
  }

  function applyServerWalletCoins(value) {
    const coins = Math.max(0, Math.floor(Number(value) || 0));
    if (typeof me !== 'undefined' && me && DB.users[me]) {
      DB.users[me].coins = coins;
      save();
    }
    const top = $id('mycoins');
    if (top) top.textContent = coins.toLocaleString('en-US');
    document.querySelectorAll('[data-server-wallet-balance]').forEach(node => {
      node.textContent = coins.toLocaleString('en-US');
    });
    // Push the canonical server balance to every active game immediately.
    // Pizza and other games can be opened in room launchers, overlays, or
    // standalone game containers. Push the canonical wallet to every live iframe;
    // limiting this to #gf and one overlay leaves room-launched games stale.
    const gameFrames = Array.from(document.querySelectorAll('iframe'));
    const legacyFrame = $id('gf');
    if (legacyFrame && !gameFrames.includes(legacyFrame)) gameFrames.push(legacyFrame);
    gameFrames.forEach(frame => {
      try {
        if (frame.contentWindow) frame.contentWindow.postMessage({ t: 'bal', v: coins }, '*');
      } catch (_) {}
    });
    return coins;
  }

  async function refreshWallet() {
    if (!token() || typeof me === 'undefined' || !me || !DB.users[me]) return;
    const data = await api('/wallet');
    applyServerWalletCoins(data.coins);
    return data;
  }

  // Read-only wallet bridge used by room and main-game launchers.
  window.MigoWallet = Object.freeze({
    refresh: refreshWallet,
    balance: () => {
      const user = typeof me !== 'undefined' && me ? DB.users[me] : null;
      return user && Number.isSafeInteger(Number(user.coins)) ? Number(user.coins) : 0;
    }
  });

  // The server is authoritative for incoming transfers and owner/agency credits.
  // Refresh while the app is foregrounded so a recipient sees newly received coins
  // without signing out or reopening the wallet. Pause polling while a game is open.
  let walletRefreshBusy = false;
  async function refreshWalletSafely() {
    if (walletRefreshBusy || document.visibilityState === 'hidden') return;
    walletRefreshBusy = true;
    try { await refreshWallet(); }
    catch (error) { console.warn('Server wallet sync pending:', error.message); }
    finally { walletRefreshBusy = false; }
  }
  // Socket.IO pushes wallet changes immediately; reconcile with the server
  // every second while the app is visible to recover missed events safely.
  // The busy guard prevents overlapping requests on slow connections.
  setInterval(refreshWalletSafely, 1000);
  window.addEventListener('focus', refreshWalletSafely);
  document.addEventListener('visibilitychange', refreshWalletSafely);
  window.addEventListener('migo:wallet-updated', refreshWalletSafely);

  // Keep the balance display synchronized with the server whenever the wallet opens.
  if (typeof rWallet === 'function') {
    const oldWallet = rWallet;
    rWallet = function (m) {
      oldWallet(m);
      refreshWallet().then(() => {
        const balance = m.querySelector('[data-server-wallet-balance]');
        if (balance && typeof me !== 'undefined' && me) balance.textContent = DB.users[me].coins;
      }).catch((e) => console.warn('Wallet refresh failed:', e.message));
    };
  }

  // Load rooms from the API and make room creation/joining server-backed.
  if (typeof rRooms === 'function') {
    const oldRooms = rRooms;
    rRooms = function (m) {
      oldRooms(m);
      api('/rooms').then((data) => {
        const serverRooms = (data.rooms || []).map((r) => {
          const localId = Number(r.id);
          (r.memberUsers || []).forEach((member) => {
            const memberKey = String(member.username || member.uid).trim().toLowerCase();
            if (!memberKey) return;
            DB.users[memberKey] = Object.assign(DB.users[memberKey] || {}, { uid: Number(member.uid), name: member.displayName || ('عضو ' + member.uid), username: member.username || '', avatar: member.avatar || '', serverBacked: true });
          });
          const prior = DB.rooms.find((x) => Number(x.id) === localId);
          const ownerKey = Object.keys(DB.users).find((k) => Number(DB.users[k].uid) === Number(r.ownerUid)) || '';
          const room = prior || { id: localId, seats: Array(25).fill(null), chat: [], online: [] };
          Object.assign(room, { id: localId, name: r.name, owner: ownerKey, serverBacked: true, serverManaged: true, serverId: r.id, membersCount: r.membersCount, capacity: r.capacity, micCapacity: r.micCapacity || 24, serverMember: r.isMember === true, pass: r.isPrivate ? true : false, isPrivate: r.isPrivate, mgr: !!(r.settings && r.settings.mgr), lucky: !!(r.settings && r.settings.lucky), free: !!(r.settings && r.settings.free), vipMin: Number(r.settings && r.settings.vipMin || 0), bg: r.settings && r.settings.background || '', img: r.settings && r.settings.image || '', hosts: Object.keys(DB.users||{}).filter(k => (r.settings && r.settings.hostUids || []).includes(Number(DB.users[k]&&DB.users[k].uid))), admins: Object.keys(DB.users||{}).filter(k => (r.settings && r.settings.adminUids || []).includes(Number(DB.users[k]&&DB.users[k].uid))), kicked: Object.keys(DB.users||{}).filter(k => (r.settings && r.settings.kickedUids || []).includes(Number(DB.users[k]&&DB.users[k].uid))), members: (r.memberUsers || []).map(member => String(member.username || member.uid).trim().toLowerCase()).filter(Boolean) });
          if (!Array.isArray(room.seats)) room.seats = Array(25).fill(null);
          return room;
        });
        DB.rooms = serverRooms;
        // The server is authoritative: hide creation once the signed-in user owns a personal room.
        const currentUid = Number(DB.users[me] && DB.users[me].uid);
        const hasPersonalRoom = Number.isSafeInteger(currentUid) && serverRooms.some((room) => Number(room.ownerUid) === currentUid);
        const createControl = $id('room-create-control');
        if (createControl && hasPersonalRoom) createControl.style.display = 'none';
        const list = $id('rl');
        if (list) { list.innerHTML = roomListHTML(DB.rooms); bindRooms(); }
      }).catch((e) => console.warn('Room list unavailable:', e.message));
      const create = $id('mk');
      if (create) create.onclick = async () => {
        const name = ($id('nr')?.value || '').trim();
        if (name.length < 2) return toast('اسم الغرفة قصير');
        create.disabled = true;
        try {
          const data = await api('/rooms', { method: 'POST', body: JSON.stringify({ name, capacity: 25 }) });
          const r = data.room;
          const key = Object.keys(DB.users).find((k) => Number(DB.users[k].uid) === Number(r.ownerUid)) || me;
          DB.rooms.unshift({ id: Number(r.id), name: r.name, owner: key, serverBacked: true, serverManaged: true, serverId: r.id, seats: Array(r.micCapacity || 24).fill(null), chat: [], online: [] });
          const createControl = $id('room-create-control');
          if (createControl) createControl.style.display = 'none';
          save();
          nav('room-' + r.id);
        } catch (e) { toast(e.message || 'تعذر إنشاء الغرفة'); }
        finally { create.disabled = false; }
      };
    };
  }

  // Open server-backed rooms immediately; confirm membership in the background.
  // Socket.IO room:join is also authoritative and safely handles the same idempotent join.
  document.addEventListener('click', (event) => {
    const card = event.target && event.target.closest && event.target.closest('[data-r]');
    if (!card || (event.target.closest && event.target.closest('[data-fav]'))) return;
    const roomId = Number(card.getAttribute('data-r'));
    const localRoom = DB.rooms.find((r) => Number(r.id) === roomId);
    if (!localRoom || !localRoom.serverBacked) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    nav('room-' + roomId);
    api('/rooms/' + encodeURIComponent(roomId) + '/join', { method: 'POST', body: JSON.stringify({}) })
      .then(() => { localRoom.serverMember = true; })
      .catch((error) => {
        toast(error.message || 'تعذر تأكيد دخول الغرفة');
        if (room && Number(room.id) === roomId) {
          leaveRoom(true);
          tab = 'rooms';
          try { history.replaceState(null, '', '#rooms'); } catch (_) {}
          render();
        }
      });
  }, true);

  // Direct messages are persisted by the API rather than the browser's local cache.
  if (typeof rMsgs === 'function') {
    const oldMsgs = rMsgs;
    rMsgs = function (m) {
      oldMsgs(m);
      const find = $id('msg-find');
      if (find) find.onclick = async () => {
        const uid = String($id('msg-id')?.value || '').trim().replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
        if (!/^\d{5,10}$/.test(uid)) return toast('اكتب رقم ID صحيح');
        try {
          const data = await api('/users/' + encodeURIComponent(uid));
          const peer = data.user || data;
          const key = 'server-' + peer.uid;
          DB.users[key] = Object.assign(DB.users[key] || {}, { uid: peer.uid, name: peer.displayName || ('عضو ' + peer.uid), username: peer.username || '', avatar: peer.avatar || '', serverBacked: true, serverId: peer.id });
          dmTo = key;
          const historyData = await api('/messages/' + encodeURIComponent(peer.uid));
          DB.msgs = DB.msgs.filter(x => !(x.serverConversation === String(peer.uid)));
          (historyData.messages || []).forEach((item) => {
            const fromUid = Number(item.from && item.from.uid);
            const toUid = Number(item.to && item.to.uid);
            const fromKey = 'server-' + fromUid;
            const toKey = 'server-' + toUid;
            [item.from, item.to].forEach((person) => {
              if (!person || !person.uid) return;
              const personKey = 'server-' + person.uid;
              DB.users[personKey] = Object.assign(DB.users[personKey] || {}, {
                uid: person.uid, name: person.displayName || ('عضو ' + person.uid), serverBacked: true
              });
            });
            DB.msgs.push({
              from: fromKey, to: toKey, m: item.text || '', t: item.createdAt || '',
              serverConversation: String(peer.uid), serverBacked: true
            });
          });
          render();
        } catch (e) { toast(e.message || 'لم يتم العثور على المستخدم'); }
      };
      if (!window.__migoDmRealtimeBound) {
        window.__migoDmRealtimeBound = true;
        window.addEventListener('migo:dm-message', async event => {
          const payload = event && event.detail || {};
          const myUid = Number(U() && U().uid);
          const fromUid = Number(payload.fromUid), toUid = Number(payload.toUid);
          const peerUid = fromUid === myUid ? toUid : fromUid;
          if (!Number.isSafeInteger(peerUid) || peerUid < 1) return;
          const key = 'server-' + peerUid;
          if (!DB.users[key]) DB.users[key] = { uid: peerUid, name: payload.fromName || payload.toName || ('عضو ' + peerUid), serverBacked: true };
          if (dmTo === key) {
            try {
              const historyData = await api('/messages/' + encodeURIComponent(peerUid));
              DB.msgs = DB.msgs.filter(x => x.serverConversation !== String(peerUid));
              (historyData.messages || []).forEach(item => {
                const fromUidValue = Number(item.from && item.from.uid);
                const toUidValue = Number(item.to && item.to.uid);
                [item.from, item.to].forEach(person => {
                  if (!person || !person.uid) return;
                  const personKey = 'server-' + person.uid;
                  DB.users[personKey] = Object.assign(DB.users[personKey] || {}, {
                    uid: person.uid, name: person.displayName || ('عضو ' + person.uid), serverBacked: true
                  });
                });
                DB.msgs.push({
                  from: 'server-' + fromUidValue, to: 'server-' + toUidValue,
                  m: item.text || '', t: item.createdAt || '', serverId: String(item._id || item.id || ''),
                  serverConversation: String(peerUid), serverBacked: true
                });
              });
              if (typeof render === 'function') render();
            } catch (error) { console.warn('Realtime message refresh pending:', error.message); }
          } else if (toUid === myUid && typeof toast === 'function') {
            toast('📩 رسالة جديدة من ' + (payload.fromName || ('ID ' + fromUid)));
          }
        });
      }
      const send = $id('sm');
      if (send) send.onclick = async () => {
        const peer = dmTo && DB.users[dmTo];
        const text = ($id('tx')?.value || '').trim();
        if (!peer || !peer.uid || !text) return toast('اكتب الرسالة وحدد المستلم');
        send.disabled = true;
        try {
          const sent = await api('/messages/' + encodeURIComponent(peer.uid), { method: 'POST', body: JSON.stringify({ text }) });
          DB.msgs.push({ from: me, to: dmTo, m: text, t: sent.message && sent.message.createdAt || new Date().toISOString(), serverId: sent.message && sent.message.id || '', serverConversation: String(peer.uid), serverBacked: true });
          $id('tx').value = '';
          toast('تم إرسال الرسالة');
          render();
        } catch (e) { toast(e.message || 'تعذر إرسال الرسالة'); }
        finally { send.disabled = false; }
      };
    };
  }

  // Restore server identity validation for remembered sessions.
  if (token() && typeof me !== 'undefined' && me && DB.users[me]) {
    api('/auth/me').then(async (data) => {
      const key = await cacheUser(data.user);
      if (key !== me) { me = key; try { localStorage.setItem('mygo_session', key); } catch (_) {} }
      refreshWallet().catch(() => {});
    }).catch(() => {
      saveToken('');
      if (typeof forceOut === 'function') forceOut('انتهت جلسة الدخول؛ سجّل الدخول مرة أخرى');
    });
  }

  // Server-authoritative settlement bridge for every game iframe.
  // Iframes submit bets/choices only; balances and payouts are never client supplied.
  const GAME_ACTIONS = {
    'slot-777:spin': '/games/slot-777/spin',
    'ocean-storm:spin': '/games/ocean-storm/spin',
    'cleopatra-gold:spin': '/games/cleopatra-gold/spin',
    'wheel-animals:spin': '/games/wheel-animals/spin',
    'fruit-luck:spin': '/games/fruit-luck/spin',
    'big-warrior:fight': '/games/big-warrior/fight',
    'rocket-crash:start': '/games/rocket-crash/start',
    'rocket-crash:state': '/games/rocket-crash/state',
    'rocket-crash:cashout': '/games/rocket-crash/cashout',
    'rocket-crash:cancel': '/games/rocket-crash/cancel',
    'pizza:spin': '/games/pizza/spin',
    'pizza:bet': '/games/pizza/bet',
    'pizza:refund': '/games/pizza/refund',
    'pizza:state': '/games/pizza/state'
  };
  function gameFrameFor(source) {
    // Game launchers use more than one container across rooms and the full-screen
    // overlay. Match the actual iframe window rather than assuming one fixed ID.
    const frames = Array.from(document.querySelectorAll('iframe'));
    const legacy = $id('gf');
    if (legacy && !frames.includes(legacy)) frames.push(legacy);
    return frames.find(frame => frame.contentWindow === source) || null;
  }
  function validateGameServerResult(gameId, action, result) {
    if (!result || result.gameId !== gameId ||
        !Number.isSafeInteger(Number(result.coins)) || Number(result.coins) < 0) {
      throw new Error('رد الخادم غير مكتمل: لم يتم تأكيد رصيد الجولة');
    }
    if (action === 'state' || action === 'wallet') {
      return result;
    }
    if (typeof result.roundId !== 'string' || !result.roundId) {
      throw new Error('رد الخادم لا يحتوي على رقم الجولة');
    }
    if (action === 'start') {
      if (!Number.isFinite(Number(result.startAt))) throw new Error('بيانات بدء الجولة غير مكتملة');
      return result;
    }
    if (action === 'cancel' || action === 'refund') {
      if (!Number.isFinite(Number(result.refunded))) throw new Error('بيانات استرداد الرهان غير مكتملة');
      return result;
    }
    if (action === 'bet') {
      if (!Number.isSafeInteger(Number(result.bet)) || Number(result.bet) < 1) throw new Error('لم يتم تأكيد خصم الرهان');
      return result;
    }
    if (action === 'cashout') {
      if (!Number.isFinite(Number(result.payout))) throw new Error('بيانات سحب الأرباح غير مكتملة');
      return result;
    }
    if (!Number.isFinite(Number(result.payout)) || !result.outcome || typeof result.outcome !== 'object') {
      throw new Error('نتيجة اللعبة أو قيمة الربح غير مكتملة من الخادم');
    }
    const o = result.outcome;
    if (gameId === 'wheel-animals' &&
        (!Number.isInteger(Number(o.index)) || Number(o.index) < 0 || Number(o.index) > 7 ||
         typeof o.animal !== 'string' || !o.animal)) {
      throw new Error('الحيوان الفائز غير محدد بشكل صحيح من الخادم');
    }
    if (gameId === 'fruit-luck' && !['m', '77', 'o'].includes(o.result)) {
      throw new Error('رمز نتيجة الفواكه غير صحيح');
    }
    if (gameId === 'pizza' && (!Number.isInteger(Number(o.index)) || Number(o.index) < 0 || Number(o.index) > 7 || !Array.isArray(o.winners) || o.winners.some(i => !Number.isInteger(i) || i < 0 || i > 7))) {
      throw new Error('نتيجة لعبة بيتزا غير صحيحة من الخادم');
    }
    if (gameId === 'slot-777' && (!Array.isArray(o.grid) || !Number.isFinite(Number(o.bonus)) || !Number.isFinite(Number(o.freeSpinsRemaining)))) {
      throw new Error('نتيجة سلوت 777 غير مكتملة من الخادم');
    }
    if (gameId === 'ocean-storm' && (!Array.isArray(o.grid) || !Array.isArray(o.steps) || !Array.isArray(o.freeSpinRounds))) {
      throw new Error('نتيجة عاصفة المحيط غير مكتملة من الخادم');
    }
    if (gameId === 'cleopatra-gold' && (!Array.isArray(o.grid) || !Number.isFinite(Number(o.win)) || !Number.isFinite(Number(o.freeSpinsRemaining)))) {
      throw new Error('نتيجة ذهب كليوباترا غير مكتملة من الخادم');
    }
    if (gameId === 'big-warrior' && !['lion', 'tiger', 'draw'].includes(o.winner)) {
      throw new Error('الفائز في المحارب الكبير غير محدد من الخادم');
    }
    return result;
  }

  window.addEventListener('message', async event => {
    const request = event.data;
    if (!request || request.t !== 'migo:game:request' || !gameFrameFor(event.source)) return;
    const endpoint = GAME_ACTIONS[String(request.gameId || '') + ':' + String(request.action || '')];
    const requestId = String(request.requestId || '');
    const reply = payload => {
      try { event.source.postMessage(Object.assign({ t: 'migo:game:response', requestId }, payload), event.origin || '*'); } catch (_) {}
    };
    if (!endpoint || !/^[A-Za-z0-9_-]{16,80}$/.test(requestId)) {
      reply({ ok: false, message: 'طلب اللعبة غير صالح' });
      return;
    }
    try {
      const payload = request.payload && typeof request.payload === 'object' ? request.payload : {};
      const readOnlyState = request.action === 'state' || request.action === 'wallet';
      const options = (request.action === 'wallet' || request.action === 'state') ? { method: 'GET' } : {
        method: 'POST',
        body: JSON.stringify(payload)
      };
      if (!readOnlyState) options.headers = { 'Idempotency-Key': requestId };
      const rawResult = await api(endpoint, options);
      const result = validateGameServerResult(String(request.gameId), readOnlyState ? 'state' : String(request.action), rawResult);
      if (result && Number.isFinite(Number(result.coins))) {
        const coins = applyServerWalletCoins(result.coins);
        window.dispatchEvent(new CustomEvent('migo:wallet-updated', {
          detail: { coins, source: 'server-game' }
        }));
      }
      reply({ ok: true, result });
      if (result && Number.isFinite(Number(result.coins))) refreshWalletSafely();
    } catch (error) {
      // Reconcile the canonical wallet after any rejected game action (e.g. insufficient
      // funds), so the game HUD cannot keep showing a stale balance.
      let coins = Number.isSafeInteger(Number(error && error.coins)) ? Number(error.coins) : null;
      if (coins === null) {
        try {
          const wallet = await api('/wallet');
          if (Number.isSafeInteger(Number(wallet && wallet.coins)) && Number(wallet.coins) >= 0) {
            coins = applyServerWalletCoins(wallet.coins);
          }
        } catch (_) {}
      } else {
        coins = applyServerWalletCoins(coins);
      }
      const failure = {
        ok: false,
        status: Number(error && error.status) || 0,
        code: error && error.code ? String(error.code) : '',
        message: error && error.message ? error.message : 'تعذر تنفيذ الجولة على الخادم'
      };
      if (coins !== null) {
        window.dispatchEvent(new CustomEvent('migo:wallet-updated', {
          detail: { coins, source: 'server-game-rejected' }
        }));
        failure.coins = coins;
      }
      // Preserve HTTP status so game clients can distinguish final 4xx
      // rejections from retryable network/server failures.
      reply(failure);
    }
  });


  function openPasswordResetDialog(user) {
    const existing = document.getElementById('migo-password-reset');
    if (existing) existing.remove();
    const overlay = document.createElement('section');
    overlay.id = 'migo-password-reset';
    overlay.dir = 'rtl';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483600;background:#080414dd;display:flex;align-items:center;justify-content:center;padding:18px;font-family:system-ui,sans-serif';
    const card = document.createElement('form');
    card.style.cssText = 'width:100%;max-width:420px;background:#1b1032;border:1px solid #8052b8;border-radius:18px;padding:20px;color:#fff;box-shadow:0 18px 60px #000b';
    card.innerHTML = '<h3 style="margin:0 0 8px;color:#f4d48b">إعادة تعيين كلمة المرور</h3><p id="mpr-user" style="margin:0 0 16px;color:#cbb9e9;font-size:13px"></p><label style="display:block;margin:10px 0 6px">كلمة المرور الجديدة</label><input id="mpr-pass" type="password" minlength="8" maxlength="72" autocomplete="new-password" required style="width:100%;box-sizing:border-box;padding:13px;border-radius:10px;border:1px solid #6940a6;background:#100827;color:#fff"><label style="display:block;margin:12px 0 6px">تأكيد كلمة المرور</label><input id="mpr-confirm" type="password" minlength="8" maxlength="72" autocomplete="new-password" required style="width:100%;box-sizing:border-box;padding:13px;border-radius:10px;border:1px solid #6940a6;background:#100827;color:#fff"><p id="mpr-note" style="min-height:20px;color:#f0b4b4;font-size:12px"></p><div style="display:flex;gap:8px"><button id="mpr-submit" type="submit" style="flex:1;padding:12px;border:0;border-radius:10px;background:#7040b2;color:#fff;font-weight:800">حفظ كلمة المرور</button><button id="mpr-cancel" type="button" style="padding:12px;border:1px solid #6940a6;border-radius:10px;background:#28134b;color:#fff">إلغاء</button></div>';
    card.querySelector('#mpr-user').textContent = 'العضو: ' + String(user.displayName || '') + ' · ID: ' + String(user.uid);
    const pass = card.querySelector('#mpr-pass');
    const confirmPass = card.querySelector('#mpr-confirm');
    const note = card.querySelector('#mpr-note');
    const submit = card.querySelector('#mpr-submit');
    const close = () => overlay.remove();
    card.querySelector('#mpr-cancel').onclick = close;
    overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
    card.addEventListener('submit', async event => {
      event.preventDefault();
      const password = pass.value;
      if (password.length < 8 || password.length > 72) { note.textContent = 'كلمة المرور يجب أن تكون من 8 إلى 72 حرفًا'; return; }
      if (password !== confirmPass.value) { note.textContent = 'تأكيد كلمة المرور غير متطابق'; return; }
      if (!confirm('تأكيد تغيير كلمة مرور العضو رقم ' + user.uid + '؟ سيتم إنهاء جلساته الحالية.')) return;
      submit.disabled = true;
      submit.textContent = 'جارٍ الحفظ…';
      note.textContent = '';
      try {
        await api('/admin/users/' + encodeURIComponent(user.uid) + '/reset-password', {
          method: 'POST',
          body: JSON.stringify({ newPassword: password })
        });
        pass.value = '';
        confirmPass.value = '';
        close();
        alert('تم تغيير كلمة المرور. يجب على العضو تسجيل الدخول من جديد.');
      } catch (error) {
        note.textContent = error && error.message ? error.message : 'تعذر تغيير كلمة المرور';
        submit.disabled = false;
        submit.textContent = 'حفظ كلمة المرور';
      }
    });
    overlay.append(card);
    document.body.append(overlay);
    pass.focus();
  }

  function openGlobalAnnouncementDialog() {
    const existing=document.getElementById('migo-announcement-admin');
    if(existing){existing.remove();return;}
    const root=document.createElement('section');root.id='migo-announcement-admin';root.dir='rtl';
    root.style.cssText='position:fixed;inset:0;z-index:2147483004;background:#100827;color:#fff;overflow:auto;padding:20px 15px;font-family:system-ui,sans-serif';
    root.innerHTML='<div style="max-width:620px;margin:auto"><header style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:18px"><b style="font-size:21px;color:#f4d48b">الرسائل العامة</b><button id="ga-close" style="background:#28134b;color:#fff;border:1px solid #6940a6;border-radius:10px;padding:10px">إغلاق ✕</button></header><div style="background:#1b1034;border:1px solid #6940a6;border-radius:16px;padding:14px"><label for="ga-message" style="display:block;margin-bottom:8px;color:#f4d48b">رسالة جديدة لجميع المستخدمين (حتى 500 حرف)</label><textarea id="ga-message" maxlength="500" rows="4" style="width:100%;box-sizing:border-box;background:#100827;color:#fff;border:1px solid #6940a6;border-radius:10px;padding:12px;font:inherit"></textarea><div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;gap:8px"><small id="ga-count" style="color:#c7b5e9">0 / 500</small><button id="ga-send" style="background:#a87922;color:#160d25;border:0;border-radius:10px;padding:11px 18px;font-weight:800">إرسال للجميع</button></div></div><h3 style="color:#f4d48b;margin:22px 0 10px">الرسائل المنشورة</h3><div id="ga-status" style="color:#c7b5e9;margin:8px 0">جارٍ تحميل الرسائل…</div><div id="ga-list"></div></div>';
    document.body.append(root);
    const box=root.querySelector('#ga-message'),count=root.querySelector('#ga-count'),send=root.querySelector('#ga-send'),list=root.querySelector('#ga-list'),status=root.querySelector('#ga-status');
    const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    box.addEventListener('input',()=>count.textContent=box.value.length+' / 500');
    root.querySelector('#ga-close').onclick=()=>root.remove();
    async function load(){
      status.textContent='جارٍ تحميل الرسائل…';list.innerHTML='';
      try{
        const data=await api('/announcements/owner');
        const rows=Array.isArray(data.announcements)?data.announcements:[];
        status.textContent='عدد الرسائل المنشورة: '+rows.length;
        if(!rows.length){list.innerHTML='<p style="color:#c7b5e9">لا توجد رسائل منشورة حاليًا.</p>';return;}
        rows.forEach(item=>{
          const card=document.createElement('article');card.style.cssText='background:#1b1034;border:1px solid #55328a;border-radius:13px;padding:13px;margin:9px 0';
          const date=item.createdAt?new Date(item.createdAt).toLocaleString('ar-EG'):'';
          card.innerHTML='<div style="white-space:pre-wrap;line-height:1.7">'+esc(item.message)+'</div><small style="display:block;color:#c7b5e9;margin:8px 0">'+esc(date)+'</small><button data-delete style="background:#641b32;color:#fff;border:1px solid #a93c5d;border-radius:9px;padding:9px 13px">حذف الرسالة</button>';
          card.querySelector('[data-delete]').onclick=async event=>{
            if(!confirm('هل تريد حذف هذه الرسالة العامة من سجل الرسائل؟'))return;
            const button=event.currentTarget;button.disabled=true;button.textContent='جارٍ الحذف…';
            try{await api('/announcements/owner/'+encodeURIComponent(item.id),{method:'DELETE'});card.remove();status.textContent='تم تحديث قائمة الرسائل';}
            catch(error){button.disabled=false;button.textContent='حذف الرسالة';alert(error.message||'تعذر حذف الرسالة');}
          };
          list.append(card);
        });
      }catch(error){status.textContent=error.message||'تعذر تحميل الرسائل';}
    }
    send.onclick=async()=>{
      const message=String(box.value||'').trim();
      if(!message||message.length>500){alert('اكتب رسالة من حرف واحد إلى 500 حرف');return;}
      send.disabled=true;send.textContent='جارٍ الإرسال…';
      try{await api('/announcements/owner',{method:'POST',body:JSON.stringify({message})});box.value='';count.textContent='0 / 500';if(typeof toast==='function')toast('تم إرسال الرسالة العامة لجميع المستخدمين');await load();}
      catch(error){alert(error.message||'تعذر إرسال الرسالة');}
      finally{send.disabled=false;send.textContent='إرسال للجميع';}
    };
    load();
  }

  function openAgencyManagement() {
    if (document.getElementById('migo-agency-admin')) return;
    const root=document.createElement('section');root.id='migo-agency-admin';root.dir='rtl';
    root.style.cssText='position:fixed;inset:0;z-index:2147483001;background:#100827;color:#fff;overflow:auto;padding:18px 14px 36px;font-family:system-ui,sans-serif';
    root.innerHTML='<style>#migo-agency-admin *{box-sizing:border-box}#migo-agency-admin .h{display:flex;justify-content:space-between;align-items:center;margin:5px 0 18px}#migo-agency-admin .t{font-size:22px;font-weight:900;color:#f4d48b}#migo-agency-admin button{border:1px solid #6940a6;background:#28134b;color:#fff;border-radius:11px;padding:10px;font-weight:700}#migo-agency-admin .card{background:linear-gradient(135deg,#241044,#180b32);border:1px solid #55328a;border-radius:16px;padding:13px;margin:10px 0}#migo-agency-admin .meta{font-size:12px;color:#c7b5e9;line-height:1.9}#migo-agency-admin .actions{display:flex;gap:7px;flex-wrap:wrap;margin-top:10px}</style><header class="h"><b class="t">إدارة الوكالات</b><div style="display:flex;gap:7px"><button id="ag-create">＋ إنشاء وكالة</button><button id="ag-refresh">تحديث</button><button id="ag-close">إغلاق ✕</button></div></header><div id="ag-stats">جارٍ تحميل الوكالات…</div><div id="ag-list"></div>';
    document.body.append(root);
    const list=root.querySelector('#ag-list'),stats=root.querySelector('#ag-stats');
    const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const labels={pending:'قيد المراجعة',active:'نشطة',suspended:'موقوفة',closed:'مغلقة'};
    async function load(){
      stats.textContent='جارٍ تحميل الوكالات…';list.innerHTML='';
      try{
        const data=await api('/agencies/owner');
        const agencies=Array.isArray(data.agencies)?data.agencies:[];
        stats.textContent='إجمالي الوكالات: '+agencies.length;
        if(!agencies.length){list.textContent='لا توجد وكالات مسجلة حتى الآن.';return}
        agencies.forEach(a=>{
          const card=document.createElement('article');card.className='card';
          const counts=a.counts||{};
          card.innerHTML='<b>'+esc(a.name)+'</b><div class="meta">الكود: '+esc(a.agencyCode)+'<br>النوع: '+(a.type==='host'?'وكالة مضيفين':'وكالة شحن')+'<br>الحالة: '+esc(labels[a.status]||a.status)+'<br>معرّف المدير: '+esc(a.managerUserId)+'<br>الأعضاء: '+Number(counts.members||0)+' · المضيفون: '+Number(counts.hosts||0)+' · الموزعون: '+Number(counts.distributors||0)+'</div>';
          const actions=document.createElement('div');actions.className='actions';
          const change=document.createElement('button');change.textContent='تغيير الحالة';
          change.onclick=async()=>{
            const next=prompt('اكتب الحالة الجديدة: active أو suspended أو closed أو pending',a.status);
            if(next===null)return;
            if(!['active','suspended','closed','pending'].includes(next.trim())){alert('الحالة غير صحيحة');return}
            try{await api('/agencies/owner/'+encodeURIComponent(a.id),{method:'PATCH',body:JSON.stringify({status:next.trim()})});await load()}
            catch(error){alert(error.message||'تعذر تحديث الوكالة')}
          };
          const remove=document.createElement('button');remove.textContent='حذف نهائي';
          remove.style.cssText='background:#6f182d;border-color:#d94b68;color:#fff';
          remove.onclick=async()=>{
            const typed=prompt('هذا حذف نهائي لا يمكن التراجع عنه. اكتب كود الوكالة للتأكيد: '+a.agencyCode);
            if(typed===null)return;
            if(typed.trim()!==String(a.agencyCode)){alert('كود الوكالة غير مطابق. لم يتم الحذف.');return}
            if(!confirm('تأكيد أخير: سيتم حذف الوكالة وعضوياتها وسجل حركاتها نهائيًا. هل تريد المتابعة؟'))return;
            remove.disabled=true;remove.textContent='جارٍ الحذف…';
            try{await api('/agencies/owner/'+encodeURIComponent(a.id),{method:'DELETE',body:JSON.stringify({reason:'حذف نهائي بطلب مالك التطبيق'})});alert('تم حذف الوكالة نهائيًا');await load()}
            catch(error){remove.disabled=false;remove.textContent='حذف نهائي';alert(error.message||'تعذر حذف الوكالة')}
          };
          actions.append(change,remove);card.append(actions);list.append(card);
        });
      }catch(error){stats.textContent=error.message||'تعذر تحميل الوكالات'}
    }
    root.querySelector('#ag-create').onclick=async()=>{
      const type=prompt('نوع الوكالة: اكتب recharge لوكالة شحن أو host لوكالة مضيفين','recharge');
      if(type===null)return;
      const normalizedType=type.trim().toLowerCase();
      if(!['recharge','host'].includes(normalizedType)){alert('نوع الوكالة غير صحيح');return}
      const name=prompt('اسم الوكالة الجديدة:');
      if(name===null||name.trim().length<2){if(name!==null)alert('اسم الوكالة يجب أن يكون حرفين على الأقل');return}
      const rawUid=prompt('رقم المستخدم الذي سيكون مدير الوكالة:');
      if(rawUid===null)return;
      const managerUid=Number(String(rawUid).replace(/[٠-٩۰-۹]/g,d=> '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹'.indexOf(d)%10).trim());
      if(!Number.isSafeInteger(managerUid)||managerUid<1){alert('رقم المدير غير صحيح');return}
      if(!confirm('تأكيد إنشاء وكالة '+(normalizedType==='host'?'مضيفين':'شحن')+' باسم '+name.trim()+' وربطها بالمدير ID '+managerUid+'؟'))return;
      const button=root.querySelector('#ag-create');button.disabled=true;button.textContent='جارٍ الإنشاء…';
      try{
        const result=await api('/agencies/owner',{method:'POST',body:JSON.stringify({type:normalizedType,name:name.trim(),managerUid})});
        alert('تم إنشاء الوكالة بنجاح. كود الوكالة: '+(result.agency&&result.agency.agencyCode||''));
        await load();
      }catch(error){alert(error.message||'تعذر إنشاء الوكالة')}
      finally{button.disabled=false;button.textContent='＋ إنشاء وكالة'}
    };
    root.querySelector('#ag-close').onclick=()=>root.remove();
    root.querySelector('#ag-refresh').onclick=load;
    load();
  }

  function openOwnerAuditLog() {
    if (document.getElementById('migo-owner-audit')) return;
    const root=document.createElement('section');root.id='migo-owner-audit';root.dir='rtl';
    root.style.cssText='position:fixed;inset:0;z-index:2147483003;background:#100827;color:#fff;overflow:auto;padding:18px 14px 36px;font-family:system-ui,sans-serif';
    root.innerHTML='<style>#migo-owner-audit *{box-sizing:border-box}#migo-owner-audit button{border:1px solid #6940a6;background:#28134b;color:#fff;border-radius:11px;padding:10px;font-weight:700}#migo-owner-audit .card{background:linear-gradient(135deg,#241044,#180b32);border:1px solid #55328a;border-radius:14px;padding:13px;margin:9px 0}#migo-owner-audit .muted{color:#c7b5e9;font-size:12px;line-height:1.8}</style><header style="display:flex;justify-content:space-between;gap:8px;align-items:center"><b style="font-size:21px;color:#f4d48b">سجل إجراءات مالك التطبيق</b><div><button id="oa-refresh">تحديث</button> <button id="oa-close">إغلاق ✕</button></div></header><div id="oa-status" class="muted">جارٍ تحميل السجل…</div><div id="oa-list"></div><button id="oa-more" style="width:100%;display:none">عرض المزيد</button>';
    document.body.append(root);
    const status=root.querySelector('#oa-status'),list=root.querySelector('#oa-list'),more=root.querySelector('#oa-more');
    let page=1,total=0,busy=false;
    const esc=v=>String(v==null?'—':v).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
    async function load(reset){
      if(busy)return;busy=true;more.disabled=true;
      if(reset){page=1;list.innerHTML='';status.textContent='جارٍ تحميل السجل من الخادم…'}
      try{
        const data=await api('/admin/audit?page='+page+'&limit=30');
        total=Number(data.total||0);
        (data.items||[]).forEach(item=>{
          const card=document.createElement('article');card.className='card';
          const actor=item.actor?(item.actor.displayName||item.actor.username||item.actor.uid):'مالك التطبيق';
          const date=item.createdAt?new Date(item.createdAt).toLocaleString('ar-EG'):'';
          let meta='';try{meta=JSON.stringify(item.metadata||{})}catch(_){}
          card.innerHTML='<b>'+esc(item.action)+'</b><div class="muted">المنفذ: '+esc(actor)+' · الهدف: '+esc(item.targetType)+' / '+esc(item.targetId)+'<br>السبب: '+esc(item.reason||'—')+'<br>التاريخ: '+esc(date)+'<br>تفاصيل: '+esc(meta.slice(0,700))+'</div>';
          list.append(card);
        });
        status.textContent='إجمالي السجلات: '+Number(total).toLocaleString('ar-EG')+' · المعروض: '+Number(list.children.length).toLocaleString('ar-EG');
        more.style.display=list.children.length<total?'block':'none';page++;
        if(!list.children.length)status.textContent='لا توجد إجراءات مسجلة حتى الآن.';
      }catch(error){status.textContent=error.message||'تعذر تحميل سجل الإجراءات';more.style.display='none'}
      finally{busy=false;more.disabled=false}
    }
    root.querySelector('#oa-close').onclick=()=>root.remove();
    root.querySelector('#oa-refresh').onclick=()=>load(true);
    more.onclick=()=>load(false);
    load(true);
  }

  function openMemberManagement() {
    if (document.getElementById('migo-member-admin')) return;
    const root=document.createElement('section'); root.id='migo-member-admin'; root.dir='rtl';
    root.style.cssText='position:fixed;inset:0;z-index:2147483000;background:#100827;color:#fff;overflow:auto;padding:18px 14px 36px;font-family:system-ui,sans-serif';
    root.innerHTML='<style>#migo-member-admin *{box-sizing:border-box}#migo-member-admin .h{display:flex;justify-content:space-between;align-items:center;margin:5px 0 18px}#migo-member-admin .t{font-size:22px;font-weight:900;color:#f4d48b}#migo-member-admin button,#migo-member-admin input,#migo-member-admin select{border:1px solid #6940a6;background:#28134b;color:#fff;border-radius:11px;padding:11px;font-weight:700}#migo-member-admin input{width:100%;background:#1c1038;margin-bottom:9px}#migo-member-admin .filters{display:grid;grid-template-columns:1fr 120px;gap:8px}#migo-member-admin .card{background:linear-gradient(135deg,#241044,#180b32);border:1px solid #55328a;border-radius:16px;padding:13px;margin:10px 0}#migo-member-admin .meta{font-size:12px;color:#c7b5e9;line-height:1.8}#migo-member-admin .actions{display:flex;gap:7px;flex-wrap:wrap;margin-top:12px}#migo-member-admin .bad{background:#5b1736}#migo-member-admin .good{background:#174b3d}#migo-member-admin .stats{color:#d8c8f5;font-size:13px;margin:8px 0}</style><header class="h"><b class="t">إدارة الأعضاء</b><div style="display:flex;gap:7px"><button id="ma-agencies">الوكالات</button><button id="ma-audit">سجل الإجراءات</button><button id="ma-broadcast">رسالة عامة</button><button id="ma-close">إغلاق ✕</button></div></header><div class="filters"><input id="ma-q" placeholder="ابحث بالاسم أو رقم ID"><select id="ma-status"><option value="">كل الأعضاء</option><option value="active">النشطون</option><option value="banned">المحظورون</option></select></div><div class="stats" id="ma-stats">جارٍ التحميل…</div><div id="ma-list"></div><button id="ma-more" style="width:100%;display:none">عرض المزيد</button>';
    document.body.append(root);
    const list=root.querySelector('#ma-list'),stats=root.querySelector('#ma-stats'),more=root.querySelector('#ma-more');
    let page=1,total=0,busy=false,q='';
    const normalizeSearchDigits=value=>String(value||'').normalize('NFKC').replace(/[٠-٩]/g,d=>'٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g,d=>'۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/^[#＃\\s]*(?:id|uid|آي ?دي|ايدي)[:：#＃\\s]*/i,'').trim();
    const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const fmt=n=>Number(n||0).toLocaleString('ar-EG');
    async function load(reset){if(busy)return;busy=true;more.disabled=true;if(reset){page=1;list.innerHTML='';stats.textContent='جارٍ تحميل الأعضاء…'}
      try{const p=new URLSearchParams({page:String(page),limit:'30',q:normalizeSearchDigits(q),status:root.querySelector('#ma-status').value});const d=await api('/admin/users?'+p);
        total=Number(d.total||0);(d.users||[]).forEach(u=>{const c=document.createElement('article');c.className='card';c.innerHTML='<b>'+esc(u.displayName)+'</b><div class="meta">ID: '+esc(u.uid)+' · @'+esc(u.username)+'<br>الرصيد: '+fmt(u.coins)+' عملة · '+(u.status==='banned'?'محظور':'نشط')+' · '+(u.role==='admin'?'مشرف':'عضو')+'</div>';
          if(u.role!=='owner'){const a=document.createElement('div');a.className='actions';const add=(label,fn,cl='')=>{const b=document.createElement('button');b.textContent=label;if(cl)b.classList.add(cl);b.onclick=fn;a.append(b)};
            add('إضافة عملات',async()=>{
              const raw=prompt('عدد العملات المراد إضافتها للمستخدم '+u.uid+':');
              if(raw===null)return;
              const amount=Number(String(raw).replace(/[٠-٩]/g,d=>'٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/٬/g,'').trim());
              if(!Number.isSafeInteger(amount)||amount<1||amount>1000000000){alert('اكتب عدد عملات موجبًا وصحيحًا');return}
              const bytes=new Uint8Array(20);if(!window.crypto||!window.crypto.getRandomValues){alert('تعذر تأمين العملية');return}window.crypto.getRandomValues(bytes);
              const key='owner-credit-'+Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
              try{const result=await api('/wallet/admin/credit',{method:'POST',headers:{'Idempotency-Key':key},body:JSON.stringify({targetUid:Number(u.uid),amount,description:'شحن من لوحة المالك'})});alert('تم الشحن. الرصيد الحالي: '+fmt(result.coins));load(true)}catch(e){alert(e.message||'تعذر شحن العملات')}
            });
            add('تعديل الاسم',async()=>{const v=prompt('اسم العرض الجديد:',u.displayName||'');if(v===null)return;try{await api('/admin/users/'+u.uid,{method:'PATCH',body:JSON.stringify({displayName:v})});load(true)}catch(e){alert(e.message)}});
            add(u.role==='admin'?'إلغاء المشرف':'جعله مشرفاً',async()=>{if(!confirm('تأكيد تغيير صلاحية العضو؟'))return;try{await api('/admin/users/'+u.uid,{method:'PATCH',body:JSON.stringify({role:u.role==='admin'?'user':'admin'})});load(true)}catch(e){alert(e.message)}});
            add('تسجيل خروج',async()=>{if(!confirm('إنهاء جلسة العضو على جميع الأجهزة؟'))return;try{await api('/admin/users/'+u.uid+'/logout',{method:'POST',body:'{}'});alert('تم إنهاء الجلسة')}catch(e){alert(e.message)}});
            add('إعادة تعيين كلمة المرور',()=>openPasswordResetDialog(u));
            add(u.status==='banned'?'فك الحظر':'حظر العضو',async()=>{if(!confirm('تأكيد '+(u.status==='banned'?'فك حظر':'حظر')+' العضو؟'))return;try{await api('/admin/users/'+u.uid+'/'+(u.status==='banned'?'unban':'ban'),{method:'POST',body:'{}'});load(true)}catch(e){alert(e.message)}},u.status==='banned'?'good':'bad');c.append(a)}
          list.append(c)});
        stats.textContent='إجمالي الأعضاء: '+fmt(total)+' · المعروض: '+fmt(list.children.length);more.style.display=list.children.length<total?'block':'none';page++;
      }catch(e){stats.textContent=e.message||'تعذر تحميل الأعضاء';if(!list.children.length)list.textContent='تأكد من تسجيل الدخول بحساب المالك ونشر تحديث إدارة الأعضاء.';more.style.display='none'}finally{busy=false;more.disabled=false}}
    root.querySelector('#ma-close').onclick=()=>root.remove();window.addEventListener('migo:member-updated',()=>{if(root.isConnected)load(true)});root.querySelector('#ma-agencies').onclick=openAgencyManagement;root.querySelector('#ma-audit').onclick=openOwnerAuditLog;root.querySelector('#ma-broadcast').onclick=openGlobalAnnouncementDialog;more.onclick=()=>load(false);root.querySelector('#ma-status').onchange=()=>load(true);
    let timer;root.querySelector('#ma-q').oninput=e=>{clearTimeout(timer);timer=setTimeout(()=>{q=e.target.value.normalize('NFKC').replace(/[٠-٩]/g,d=>'٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g,d=>'۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).trim();load(true)},250)};root.querySelector('#ma-close').onclick=()=>{clearTimeout(timer);root.remove()};load(true);
  }
  document.addEventListener('click',event=>{if(event.target.closest('#migo-member-admin'))return;let n=event.target;for(let i=0;n&&i<7;i++,n=n.parentElement){const t=String(n.innerText||n.textContent||'').replace(/[›❯>]/g,'').trim();if(t==='الأعضاء'||(t.startsWith('الأعضاء')&&t.length<45)){event.preventDefault();event.stopImmediatePropagation();openMemberManagement();return}}},true);


  // Automatically guide a selected recharge package to payment and receipt upload.
  // The original package selection handler still owns package state and pricing.
  // This enhancement only scrolls to the existing payment/receipt controls.
  (function installRechargePackageScroll() {
    function isVisible(element) {
      if (!element || !element.isConnected) return false;
      const style = getComputedStyle(element);
      return style.display !== 'none' && style.visibility !== 'hidden' &&
        element.getClientRects().length > 0;
    }
    function findPaymentTarget() {
      // The live wallet screen labels this exact destination section
      // "شحن العملات بالتحويل". Locate its heading and scroll the whole card
      // into view, even when the file input itself is visually hidden.
      const headings = Array.from(document.querySelectorAll('h1,h2,h3,h4,[role="heading"],strong,b'))
        .filter(isVisible);
      const heading = headings.find(element =>
        /شحن\\s*العملات\\s*بالتحويل/.test((element.textContent || '').replace(/\\s+/g, ' ').trim())
      );
      if (heading) {
        let section = heading;
        for (let depth = 0; depth < 5 && section.parentElement; depth++) {
          const parent = section.parentElement;
          const text = (parent.textContent || '').slice(0, 2400);
          if (/(?:رقم\\s*المحفظة|لم\\s*يحدد\\s*المالك|رفع\\s*المرفق|صورة\\s*الإيصال|إرسال\\s*طلب\\s*الشحن)/.test(text)) {
            section = parent;
            if (parent.tagName === 'SECTION' || parent.tagName === 'FORM' ||
                parent.classList.contains('card')) break;
          }
        }
        return section;
      }
      // Fallback for older UI wording or layouts without a semantic heading.
      const candidates = Array.from(document.querySelectorAll(
        'button,label,h2,h3,h4,p,span,div,input[type="file"]'
      )).filter(element => {
        if (!isVisible(element) || (element.children && element.children.length > 5)) return false;
        const text = (element.textContent || '').replace(/\\s+/g, ' ').trim();
        return text.length < 130 &&
          /(?:نسخ\\s*(?:الرقم|رقم)|رقم\\s*المحفظة|لم\\s*يحدد\\s*المالك|رفع\\s*(?:المرفق|مستند|إيصال)|إرسال\\s*طلب\\s*الشحن)/i.test(text);
      });
      if (!candidates.length) return null;
      let section = candidates[0];
      for (let depth = 0; depth < 5 && section.parentElement; depth++) {
        const parent = section.parentElement;
        const text = (parent.textContent || '').slice(0, 2400);
        if (/(?:رقم\\s*المحفظة|رفع\\s*المرفق|إرسال\\s*طلب\\s*الشحن)/.test(text) &&
            (parent.tagName === 'SECTION' || parent.tagName === 'FORM' ||
             parent.querySelector('input[type="file"]'))) {
          section = parent;
          break;
        }
        section = parent;
      }
      return section;
    }
    document.addEventListener('click', event => {
      const button = event.target && event.target.closest &&
        event.target.closest('button, [role="button"], input[type="button"]');
      if (!button || !isVisible(button)) return;
      const label = String(button.textContent || button.value || '').trim();
      if (label !== 'اختيار') return;
      // Restrict this to package cards, not unrelated "اختيار" controls.
      const card = button.closest('article, .pack, .package, .pkg, .card') ||
        button.parentElement && button.parentElement.parentElement;
      if (!card || !/1,?000|5,?000|10,?000|50,?000|100,?000/.test(card.textContent || '')) return;
      // Allow the application's existing click handler to render the selected
      // package before locating the receipt section.
      [120, 450].forEach((delay, index) => setTimeout(() => {
        const target = findPaymentTarget();
        if (!target) return;
        if (index === 0 || !isVisible(target)) return;
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, delay));
    }, false);
  })();

  // Shared owner settings: persisted centrally and pushed to every connected app.
  let sharedPublicSettings = {};
  let sharedSettingsRevision = 0;
  function applySharedSettings(payload, source) {
    if (!payload || !payload.settings || typeof payload.settings !== 'object') return;
    const incomingRevision = Number(payload.revision || 0);
    if (Number.isFinite(incomingRevision) && incomingRevision < sharedSettingsRevision) return;
    sharedPublicSettings = payload.settings;
    sharedSettingsRevision = Number.isFinite(incomingRevision) ? incomingRevision : sharedSettingsRevision;
    try {
      localStorage.setItem('migo_public_settings_v1', JSON.stringify({
        settings: sharedPublicSettings, revision: sharedSettingsRevision,
        updatedAt: payload.updatedAt || null
      }));
    } catch (_) {}
    window.dispatchEvent(new CustomEvent('migo:settings-updated', {
      detail: { settings: sharedPublicSettings, revision: sharedSettingsRevision,
        updatedAt: payload.updatedAt || null, source: source || 'server' }
    }));
  }
  async function refreshSharedSettings() {
    try {
      const payload = await api('/app-settings/public');
      applySharedSettings(payload, 'server');
      return sharedPublicSettings;
    } catch (error) {
      // Keep the last server-confirmed cache visible during temporary outages.
      try {
        const cached = JSON.parse(localStorage.getItem('migo_public_settings_v1') || '{}');
        if (cached.settings && typeof cached.settings === 'object') {
          sharedPublicSettings = cached.settings;
          sharedSettingsRevision = Number(cached.revision || 0);
        }
      } catch (_) {}
      throw error;
    }
  }
  window.MigoSettings = Object.freeze({
    get: () => sharedPublicSettings,
    refresh: refreshSharedSettings,
    update: async patch => {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('بيانات الإعدادات غير صالحة');
      const payload = await api('/app-settings/owner', {
        method: 'PUT', body: JSON.stringify({ settings: patch })
      });
      applySharedSettings(payload, 'owner-save');
      return payload;
    }
  });

  // One server-backed interface for owner controls. All writes go to the API;
  // local storage is never treated as the authoritative owner configuration.
  window.MigoOwnerAPI = Object.freeze({
    getSettings: async () => {
      const data = await api('/app-settings/owner');
      applySharedSettings(data, 'owner-load');
      return data;
    },
    saveSettings: async settings => {
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('إعدادات غير صالحة');
      const data = await api('/app-settings/owner', { method: 'PUT', body: JSON.stringify({ settings }) });
      applySharedSettings(data, 'owner-save');
      return data;
    },
    getGames: async () => (await api('/game-control/policy')).games || [],
    setGameEnabled: async (gameId, enabled) => {
      if (typeof enabled !== 'boolean') throw new Error('حالة اللعبة غير صحيحة');
      return api('/game-control/' + encodeURIComponent(gameId), { method: 'PUT', body: JSON.stringify({ enabled }) });
    },
    getUpdatePolicy: async () => api('/app-update/status'),
    saveUpdatePolicy: async policy => api('/app-update/policy', { method: 'PUT', body: JSON.stringify(policy || {}) }),
    getAppVersions: async () => api('/app-update/versions'),
    saveBlockedVersions: async blockedVersions => api('/app-update/versions', { method: 'PUT', body: JSON.stringify({ blockedVersions }) }),
    getAuditLog: async (filters = {}) => {
      const query = new URLSearchParams();
      Object.entries(filters).forEach(([key, value]) => { if (value !== undefined && value !== null && String(value) !== '') query.set(key, String(value)); });
      return api('/admin/audit?' + query.toString());
    },
    refresh: async () => {
      const [settings, games, update] = await Promise.all([
        api('/app-settings/owner'), api('/game-control/policy'), api('/app-update/status')
      ]);
      applySharedSettings(settings, 'owner-refresh');
      return { settings, games: games.games || [], update: update.policy || {} };
    }
  });

  // Authenticated live updates from the API. Reconnects re-read canonical data.
  (function installOwnerLiveSync(){
    if(window.__migoLiveSyncInstalled)return;window.__migoLiveSyncInstalled=true;
    // Reconcile shared recharge/payment settings periodically if a realtime packet is missed.
    setInterval(()=>{if(token())refreshSharedSettings().catch(()=>{})},30000);
    const script=document.createElement('script');
    script.src=API.replace(/\/api$/,'')+'/socket.io/socket.io.js';script.async=true;
    script.onload=()=>{
      if(typeof window.io!=='function')return;
      let socket=null;
      const connectNow=()=>{
        if(socket||!token())return;
        socket=window.io(API.replace(/\/api$/,''),{transports:['websocket','polling'],auth:{token:token()},reconnection:true,reconnectionDelay:1000,reconnectionDelayMax:10000,timeout:15000});
        window.migoLiveSocket=socket;
        const resync=()=>{if(typeof refreshWalletSafely==='function')refreshWalletSafely();refreshSharedSettings().catch(()=>{});syncAnnouncements();window.dispatchEvent(new Event('migo:live-sync'));};
        socket.on('connect',resync);
        socket.on('wallet:updated',payload=>{
          if(payload&&Number.isFinite(Number(payload.coins))){
            try{const uid=Number(payload.uid),key=Object.keys(DB.users||{}).find(k=>Number(DB.users[k]&&DB.users[k].uid)===uid);if(key){DB.users[key].coins=Number(payload.coins);if(typeof save==='function')save();}}catch(_){}
            if(typeof refreshWalletSafely==='function')refreshWalletSafely();
            window.dispatchEvent(new CustomEvent('migo:wallet-updated',{detail:payload}));
          }
        });
        socket.on('dm:message',payload=>{
          if(!payload||!Number(payload.fromUid)||!Number(payload.toUid))return;
          window.dispatchEvent(new CustomEvent('migo:dm-message',{detail:payload}));
        });
        socket.on('gift:received',payload=>{
          if(payload)window.dispatchEvent(new CustomEvent('migo:gift-received',{detail:payload}));
        });
        socket.on('game:result',payload=>{
          if(!payload||!payload.gameId)return;
          window.dispatchEvent(new CustomEvent('migo:game-result',{detail:payload}));
          if(payload.gameId==='rocket-crash'&&payload.crashed===true&&typeof toast==='function'){
            toast('🚀 انتهت جولة الصاروخ تلقائيًا عند '+Number(payload.multiplier||1).toFixed(2)+'x');
          }
          // Keep any open game iframe's displayed balance aligned with the server result.
          if(Number.isSafeInteger(Number(payload.coins))&&Number(payload.coins)>=0){
            document.querySelectorAll('iframe').forEach(frame=>{
              try{frame.contentWindow&&frame.contentWindow.postMessage({t:'bal',v:Number(payload.coins)},'*')}catch(_){}
            });
          }
        });
        socket.on('owner:settings-updated',payload=>applySharedSettings(payload,'realtime'));
        socket.on('owner:member-updated',payload=>window.dispatchEvent(new CustomEvent('migo:member-updated',{detail:payload||{}})));
        socket.on('owner:user-registered',payload=>window.dispatchEvent(new CustomEvent('migo:user-registered',{detail:payload||{}})));
        socket.on('maintenance:updated',payload=>{
          window.dispatchEvent(new CustomEvent('migo:maintenance-updated',{detail:payload||{}}));
          if(typeof checkMaintenance==='function')checkMaintenance();
        });
        socket.on('owner:agencies-updated',payload=>window.dispatchEvent(new CustomEvent('migo:agencies-updated',{detail:payload||{}})));
        socket.on('agency:membership-updated',payload=>{window.dispatchEvent(new CustomEvent('migo:agencies-updated',{detail:payload||{}}));window.dispatchEvent(new CustomEvent('migo:agency-membership-updated',{detail:payload||{}}));});
        const seenAnnouncementIds = new Set((()=>{try{return JSON.parse(localStorage.getItem('migo_seen_announcement_ids_v1')||'[]')}catch(_){return []}})());
        function showAnnouncement(payload){
          if(!payload||!payload.id||seenAnnouncementIds.has(String(payload.id)))return;
          const msg=String(payload.message||'').trim();if(!msg)return;
          seenAnnouncementIds.add(String(payload.id));
          while(seenAnnouncementIds.size>50)seenAnnouncementIds.delete(seenAnnouncementIds.values().next().value);
          try{localStorage.setItem('migo_seen_announcement_ids_v1',JSON.stringify([...seenAnnouncementIds]));if(payload.createdAt)localStorage.setItem('migo_last_announcement_at',new Date(payload.createdAt).toISOString())}catch(_){}
          if(typeof toast==='function')toast('رسالة من إدارة ميجو لايف: '+msg);
          window.dispatchEvent(new CustomEvent('migo:announcement',{detail:payload}));
        }
        async function syncAnnouncements(){
          try{
            const after=localStorage.getItem('migo_last_announcement_at')||'';
            const query=after?'?after='+encodeURIComponent(after)+'&limit=20':'?limit=1';
            const data=await api('/announcements'+query);
            (data.announcements||[]).forEach(showAnnouncement);
          }catch(error){console.warn('Announcement sync pending:',error.message)}
        }
        socket.on('owner:announcement',showAnnouncement);
        socket.on('owner:announcement-deleted',payload=>{
          const id=String(payload&&payload.id||'');if(!id)return;
          seenAnnouncementIds.delete(id);
          try{localStorage.setItem('migo_seen_announcement_ids_v1',JSON.stringify([...seenAnnouncementIds]));}catch(_){}
          window.dispatchEvent(new CustomEvent('migo:announcement-deleted',{detail:{id}}));
        });
        socket.on('owner:policy-updated',payload=>{window.dispatchEvent(new CustomEvent('migo:policy-updated',{detail:payload||{}}));if(payload&&payload.kind==='app-update'&&typeof checkMandatoryUpdate==='function')checkMandatoryUpdate();if(payload&&payload.kind==='game-control')window.dispatchEvent(new Event('migo:games-updated'));});
        socket.on('owner:member-updated',payload=>window.dispatchEvent(new CustomEvent('migo:member-updated',{detail:payload||{}})));
        socket.on('auth:revoked',payload=>{alert(String(payload&&payload.message||'تم إيقاف هذا الحساب'));if(typeof logout==='function')logout();});
        socket.on('auth:session-replaced',payload=>{alert(String(payload&&payload.message||'تم إنهاء جلسة الحساب'));if(typeof logout==='function')logout();});
      };
      connectNow();
      const waitForLogin=setInterval(()=>{if(!socket)connectNow();else clearInterval(waitForLogin);},1000);
    };
    script.onerror=()=>{window.__migoLiveSyncInstalled=false;};document.head.append(script);
  })();



  // Always show the live agency directory to every authenticated account.
  (function installAgencyDirectoryEntry(){
    if(window.__migoAgencyDirectoryInstalled)return;
    window.__migoAgencyDirectoryInstalled=true;
    const panelStyle='position:fixed;inset:0;z-index:2147483002;background:#100827;color:#fff;overflow:auto;padding:22px 16px 40px;font-family:system-ui,sans-serif;direction:rtl';
    let agencyCache=null,checkedAt=0,checking=null,myAgencyCache=null,myCheckedAt=0,myChecking=null;
    async function getAgencies(force){
      if(!force&&agencyCache&&Date.now()-checkedAt<10000)return agencyCache;
      if(checking)return checking;
      checking=api('/agencies/discover').then(data=>{
        agencyCache=Array.isArray(data.agencies)?data.agencies:[];
        checkedAt=Date.now();return agencyCache;
      }).finally(()=>{checking=null});
      return checking;
    }
    async function getMyAgencies(force){
      if(!force&&myAgencyCache&&Date.now()-myCheckedAt<5000)return myAgencyCache;
      if(myChecking)return myChecking;
      myChecking=api('/agencies/mine').then(data=>{
        myAgencyCache=Array.isArray(data.agencies)?data.agencies.filter(x=>x&&x.agency):[];
        myCheckedAt=Date.now();return myAgencyCache;
      }).catch(error=>{throw error}).finally(()=>{myChecking=null});
      return myChecking;
    }
    async function getManagedAgencyIds(){
      const mine=await getMyAgencies();
      return new Set(mine.filter(x=>x.membership&&x.membership.type==='manager').map(x=>String(x.agency.id)));
    }
    async function showAgencyDirectory(agencies){
      const old=document.getElementById('migo-agency-directory');if(old)old.remove();
      const mine=await getMyAgencies();
      const mineById=new Map(mine.map(x=>[String(x.agency.id),x]));
      const managed=new Set(mine.filter(x=>x.membership&&x.membership.type==='manager').map(x=>String(x.agency.id)));
      const root=document.createElement('section');root.id='migo-agency-directory';root.style.cssText=panelStyle;
      root.innerHTML='<div style="max-width:560px;margin:auto"><button id="mya-close" style="float:left;background:#29164b;color:white;border:1px solid #a65cff;border-radius:12px;padding:9px 15px">إغلاق ✕</button><h2 style="color:#f6c34b;margin:8px 0 22px">🏢 انضم لوكالة</h2><div id="mya-content" style="background:#1b1034;border:1px solid #7542bb;border-radius:18px;padding:18px"></div></div>';
      document.body.append(root);root.querySelector('#mya-close').onclick=()=>root.remove();
      const box=root.querySelector('#mya-content');
      const esc=v=>String(v==null?'—':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
      const mySection=mine.length?'<section style="margin-bottom:22px;padding:14px;border:1px solid #f6c34b;border-radius:14px;background:#26163f"><h3 style="color:#f6c34b;margin:0 0 12px">⭐ وكالتك المسجلة</h3>'+mine.map(item=>{const a=item.agency,m=item.membership||{},role=m.type==='manager'?'مدير الوكالة':m.type==='host'?'مضيف بالوكالة':m.type==='distributor'?'موزع':'عضو';const status={active:'نشطة',pending:'قيد المراجعة',suspended:'موقوفة',closed:'مغلقة'}[a.status]||a.status;return '<article data-agency="'+esc(a.id)+'" style="padding:10px 0;border-top:1px solid #624a7e"><b style="font-size:17px">'+esc(a.name)+'</b><p>كود الوكالة: <b>'+esc(a.agencyCode)+'</b></p><p>النوع: '+(a.type==='host'?'وكالة مضيفين':'وكالة شحن')+' · صفتك: '+role+'</p><p>الحالة: '+esc(status)+'</p>'+(m.type==='manager'?'<button data-requests style="background:#6b35a8;color:white;border:1px solid #bd83ff;border-radius:10px;padding:10px 14px">إدارة طلبات الانضمام</button>':'')+'<div data-result style="margin-top:8px;color:#d9c8f3"></div></article>';}).join('')+'</section>':'';
      const available=agencies.filter(a=>!mineById.has(String(a.id)));
      box.innerHTML=mySection+'<h3 style="color:#f6c34b">الوكالات المتاحة للانضمام</h3>'+(available.length?available.map(a=>'<article data-agency="'+esc(a.id)+'" style="padding:14px 0;border-bottom:1px solid #49306c"><h3 style="color:#f6c34b;margin:0 0 10px">'+esc(a.name)+'</h3><p>كود الوكالة: <b>'+esc(a.agencyCode)+'</b></p><p>النوع: '+(a.type==='host'?'وكالة مضيفين':'وكالة شحن')+'</p><p>الحالة: نشطة</p><button data-join style="background:#f4b832;color:#211039;border:0;border-radius:10px;padding:10px 14px;font-weight:700">إرسال طلب انضمام</button><div data-result style="margin-top:8px;color:#d9c8f3"></div></article>').join(''):'<p style="text-align:center;color:#d7c9ee">لا توجد وكالات متاحة للانضمام حاليًا</p>');
      box.querySelectorAll('[data-join]').forEach(button=>button.onclick=async()=>{
        const card=button.closest('[data-agency]'),result=card.querySelector('[data-result]');
        button.disabled=true;button.textContent='جارٍ الإرسال...';
        try{const data=await api('/agencies/'+encodeURIComponent(card.dataset.agency)+'/request',{method:'POST',body:JSON.stringify({})});result.textContent=data.message||'تم إرسال الطلب';button.textContent=data.status==='active'?'أنت عضو بالفعل':'تم إرسال الطلب';}
        catch(error){result.textContent=error.message||'تعذر إرسال الطلب';button.textContent='إرسال طلب انضمام';button.disabled=false;}
      });
      box.querySelectorAll('[data-requests]').forEach(button=>button.onclick=async()=>{
        const card=button.closest('[data-agency]'),result=card.querySelector('[data-result]');
        button.disabled=true;result.textContent='جارٍ تحميل الطلبات...';
        try{
          const data=await api('/agencies/'+encodeURIComponent(card.dataset.agency)+'/requests');
          if(!data.requests.length){result.textContent='لا توجد طلبات معلّقة';return;}
          result.innerHTML=data.requests.map(r=>'<div data-uid="'+esc(r.uid)+'" style="padding:10px;margin-top:8px;background:#281744;border-radius:10px"><b>'+esc(r.displayName||r.username||r.uid)+'</b> · ID '+esc(r.uid)+'<div style="margin-top:8px"><button data-approve style="background:#268b55;color:white;border:0;border-radius:8px;padding:7px 12px">قبول</button> <button data-reject style="background:#9e354d;color:white;border:0;border-radius:8px;padding:7px 12px">رفض</button></div></div>').join('');
          result.querySelectorAll('[data-approve],[data-reject]').forEach(action=>action.onclick=async()=>{
            const row=action.closest('[data-uid]'),approve=action.hasAttribute('data-approve');
            action.disabled=true;
            try{await api('/agencies/'+encodeURIComponent(card.dataset.agency)+'/requests/'+encodeURIComponent(row.dataset.uid),{method:'PATCH',body:JSON.stringify({action:approve?'approve':'reject'})});row.remove();if(!result.querySelector('[data-uid]'))result.textContent='لا توجد طلبات معلّقة';}
            catch(error){action.disabled=false;alert(error.message||'تعذر تنفيذ القرار');}
          });
        }catch(error){result.textContent=error.message||'تعذر تحميل الطلبات';}
        finally{button.disabled=false;}
      });
    }
    async function bindEntry(){
      const entries=[...document.querySelectorAll('button,a,[role="button"]')].filter(el=>{
        const label=String(el.innerText||el.textContent||'').replace(/\\s+/g,' ').trim();
        return label==='الانضمام لوكالة'||label==='الانضمام لوكالة 🏢'||label==='وكالتي 🏢'||el.dataset.migoAgencyDirectory==='1';
      });
      let mine=[];
      try{mine=await getMyAgencies(false)}catch(_){}
      entries.forEach(el=>{
        if(!el.isConnected)return;
        const isAlreadyBound=el.dataset.migoAgencyDirectory==='1';
        const original=el.dataset.migoAgencyOriginal||String(el.textContent||'').trim();
        if(!isAlreadyBound)el.dataset.migoAgencyOriginal=original;
        const label=mine.length?'وكالتي 🏢':'الانضمام لوكالة 🏢';
        el.textContent=label;
        if(isAlreadyBound)return;
        el.dataset.migoAgencyDirectory='1';
        el.addEventListener('click',async event=>{
          event.preventDefault();event.stopPropagation();
          if(event.stopImmediatePropagation)event.stopImmediatePropagation();
          try{
            const [agencies,my]=await Promise.all([getAgencies(true),getMyAgencies(true)]);
            if(my.length){const currentRoot=document.getElementById('migo-agency-directory');if(currentRoot)currentRoot.remove()}
            showAgencyDirectory(agencies);
          }catch(error){alert(error.message||'تعذر تحميل الوكالات من الخادم')}
        },true);
      });
    }
    bindEntry();
    new MutationObserver(()=>bindEntry()).observe(document.documentElement,{childList:true,subtree:true});
    setInterval(()=>{agencyCache=null;},10000);
    const refreshAgencyViews=async()=>{
      agencyCache=null;myAgencyCache=null;myCheckedAt=0;
      await bindEntry();
      const root=document.getElementById('migo-agency-directory');
      if(root){try{await showAgencyDirectory(await getAgencies(true))}catch(_){}}
    };
    window.addEventListener('migo:member-updated',refreshAgencyViews);
    window.addEventListener('migo:agency-membership-updated',refreshAgencyViews);
    window.addEventListener('migo:agencies-updated',refreshAgencyViews);
    setInterval(async()=>{
      const root=document.getElementById('migo-agency-directory');
      if(!root||document.visibilityState==='hidden')return;
      try{await showAgencyDirectory(await getAgencies(true))}catch(_){}
    },10000);
  })();


  // Server-authoritative owner agency controls. The legacy page used DB.users
  // (a device-local cache) to resolve manager IDs, which hid real MongoDB users.
  (function installOwnerAgencyServerControls(){
    if(window.__migoOwnerAgencyServerControls)return;
    window.__migoOwnerAgencyServerControls=true;
    const digits=value=>String(value||'').trim()
      .replace(/[٠-٩]/g,d=>'٠١٢٣٤٥٦٧٨٩'.indexOf(d))
      .replace(/[۰-۹]/g,d=>'۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
      .replace(/[٬,\s]/g,'');
    const escHtml=value=>String(value==null?'':value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    let refreshTimer=null,refreshBusy=false;
    function agencyForm(){
      const name=document.getElementById('an'),uid=document.getElementById('tu'),button=document.getElementById('go');
      if(!name||!uid||!button)return null;
      const card=button.closest('.card');
      if(!card||!(/إنشاء وكالة يدوياً/.test(card.textContent||'')))return null;
      return {name,uid,button,card,error:document.getElementById('er')};
    }
    async function refreshAgencies(form){
      if(refreshBusy||!form||!form.card.isConnected)return;
      refreshBusy=true;
      const panelId='migo-owner-server-agencies';
      let panel=document.getElementById(panelId);
      if(!panel){panel=document.createElement('section');panel.id=panelId;panel.className='card';form.card.insertAdjacentElement('afterend',panel);}
      panel.textContent='جارٍ تحميل الوكالات من قاعدة البيانات…';
      try{
        const data=await api('/agencies/owner');
        const agencies=Array.isArray(data.agencies)?data.agencies:[];
        const statusLabel={pending:'قيد المراجعة',active:'نشطة',suspended:'موقوفة',closed:'مغلقة'};
        panel.innerHTML='<b>الوكالات المسجلة على الخادم</b><p class="mu">تحديث مباشر من قاعدة البيانات · '+agencies.length+' وكالة</p>'+
          (agencies.map(a=>'<article data-server-agency="'+escHtml(a.id)+'" style="padding:12px 0;border-top:1px solid var(--line)">'+
            '<div class="row"><div class="grow"><b>'+escHtml(a.name)+'</b><div class="mu">كود '+escHtml(a.agencyCode)+' · '+(a.type==='host'?'وكالة مضيفين':'وكالة شحن')+'</div>'+
            '<div class="mu">المدير: '+escHtml(a.manager?.displayName||a.manager?.username||('حساب '+(a.manager?.uid||'مسجل')))+' · الأعضاء '+Number(a.counts?.members||0)+'</div></div>'+
            '<span class="badge">'+escHtml(statusLabel[a.status]||a.status)+'</span></div>'+
            '<div class="row" style="gap:6px;margin-top:8px;flex-wrap:wrap">'+
            '<button type="button" class="btn o s" data-agency-status="active">تفعيل</button>'+
            '<button type="button" class="btn o s" data-agency-status="suspended">إيقاف</button>'+
            '<button type="button" class="btn r s" data-agency-delete="1">حذف</button></div></article>').join('')||'<p class="mu">لا توجد وكالات محفوظة على الخادم حتى الآن.</p>');
        panel.querySelectorAll('[data-server-agency]').forEach(row=>{
          row.querySelectorAll('[data-agency-status]').forEach(button=>button.onclick=async()=>{
            button.disabled=true;
            try{await api('/agencies/owner/'+encodeURIComponent(row.dataset.serverAgency),{method:'PATCH',body:JSON.stringify({status:button.dataset.agencyStatus})});if(typeof toast==='function')toast('تم تحديث حالة الوكالة على الخادم');await refreshAgencies(form);}
            catch(error){if(typeof toast==='function')toast(error.message||'تعذر تحديث الوكالة');button.disabled=false;}
          });
          const remove=row.querySelector('[data-agency-delete]');
          remove.onclick=async()=>{
            if(!confirm('حذف الوكالة نهائيًا من قاعدة البيانات؟ سيتم حذف عضوياتها وسجل وكالتها.'))return;
            remove.disabled=true;
            try{await api('/agencies/owner/'+encodeURIComponent(row.dataset.serverAgency),{method:'DELETE',body:JSON.stringify({reason:'حذف من لوحة مالك التطبيق'})});if(typeof toast==='function')toast('تم حذف الوكالة من الخادم');await refreshAgencies(form);}
            catch(error){if(typeof toast==='function')toast(error.message||'تعذر حذف الوكالة');remove.disabled=false;}
          };
        });
      }catch(error){
        panel.innerHTML='<b>الوكالات المسجلة على الخادم</b><p class="err">'+escHtml(error.message||'تعذر الاتصال بقاعدة البيانات')+'</p><button type="button" class="btn o s" data-agency-refresh>إعادة المحاولة</button>';
        panel.querySelector('[data-agency-refresh]').onclick=()=>refreshAgencies(form);
      }finally{refreshBusy=false;}
    }
    document.addEventListener('click',async event=>{
      const button=event.target&&event.target.closest&&event.target.closest('#go');
      if(!button)return;
      const form=agencyForm();
      if(!form)return;
      event.preventDefault();event.stopPropagation();event.stopImmediatePropagation();
      const name=String(form.name.value||'').trim().normalize('NFKC');
      const rawUid=digits(form.uid.value);
      const managerUid=Number(rawUid);
      if(name.length<2||name.length>80){if(form.error)form.error.textContent='اسم الوكالة يجب أن يكون من حرفين إلى 80 حرفًا';return;}
      if(!/^\d{1,10}$/.test(rawUid)||!Number.isSafeInteger(managerUid)||managerUid<1){if(form.error)form.error.textContent='اكتب ID صحيحًا للمستخدم';return;}
      if(form.error)form.error.textContent='جارٍ التحقق من الحساب في قاعدة بيانات الخادم…';
      form.button.disabled=true;
      try{
        const result=await api('/agencies/owner',{method:'POST',body:JSON.stringify({type:'host',name,managerUid,reason:'إنشاء وكالة مضيفين من لوحة المالك'})});
        if(form.error)form.error.textContent='تم إنشاء الوكالة وحفظها في قاعدة البيانات';
        form.name.value='';form.uid.value='';
        if(typeof toast==='function')toast('تم إنشاء الوكالة على الخادم · الكود '+String(result.agency?.agencyCode||''));
        window.dispatchEvent(new CustomEvent('migo:agencies-updated',{detail:result.agency||{}}));
        await refreshAgencies(form);
      }catch(error){
        if(form.error)form.error.textContent=error.message||'تعذر إنشاء الوكالة على الخادم';
      }finally{form.button.disabled=false;}
    },true);
    function watch(){
      const form=agencyForm();
      if(form){refreshAgencies(form);if(!refreshTimer)refreshTimer=setInterval(()=>{const current=agencyForm();if(current&&document.visibilityState!=='hidden')refreshAgencies(current);},10000);}
      else if(refreshTimer){clearInterval(refreshTimer);refreshTimer=null;}
    }
    watch();
    new MutationObserver(watch).observe(document.documentElement,{childList:true,subtree:true});
    window.addEventListener('migo:live-sync',watch);
    window.addEventListener('migo:agencies-updated',watch);
  })();

})();
