/* First-login permission onboarding for MigoLive.
 * Permissions are requested only after the user explicitly taps Continue.
 * Microphone access is tested and immediately released; it never starts room audio.
 */
(() => {
  "use strict";
  const KEY = "migolive_first_permissions_v1";
  const readSeen = () => { try { return localStorage.getItem(KEY) === "1"; } catch (_) { return false; } };
  const markSeen = () => { try { localStorage.setItem(KEY, "1"); } catch (_) {} };

  function showPermissionIntro() {
    if (readSeen() || document.getElementById("migo-first-permissions")) return;
    const overlay = document.createElement("div");
    overlay.id = "migo-first-permissions";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "migo-permission-title");
    overlay.style.cssText = "position:fixed;inset:0;z-index:2147483000;background:#080414eF;display:flex;align-items:center;justify-content:center;padding:18px;font-family:system-ui,Tahoma,sans-serif";
    overlay.innerHTML = `
      <section style="width:min(100%,420px);max-height:90dvh;overflow:auto;background:#180d30;border:1px solid #8b5cf6;border-radius:22px;padding:20px;color:#fff;box-shadow:0 20px 70px #000b;text-align:right">
        <div style="font-size:34px;text-align:center">🎙️</div>
        <h2 id="migo-permission-title" style="font-size:21px;text-align:center;color:#ffd36a;margin:6px 0 12px">إعداد صلاحيات ميجو لايف</h2>
        <p style="font-size:13px;color:#d6c9ef;line-height:1.8;margin-bottom:12px">حتى تعمل مزايا التطبيق بشكل صحيح، يمكنك السماح بالصلاحيات التالية. لن يفتح الميكروفون أثناء الجلوس على المايك؛ أنت من يفتحه عند الضغط على أيقونة المايك.</p>
        <div style="background:#261744;border-radius:13px;padding:11px;margin:8px 0"><b>🎙️ الميكروفون</b><div style="font-size:12px;color:#cbbce7;margin-top:4px">للتحدث داخل الغرف فقط، ويظل مغلقًا حتى تضغط أيقونة المايك.</div></div>
        <div style="background:#261744;border-radius:13px;padding:11px;margin:8px 0"><b>📍 الموقع</b><div style="font-size:12px;color:#cbbce7;margin-top:4px">للمزايا التي تحتاج موقعك، ولن نطلبه إلا بموافقتك.</div></div>
        <div style="background:#261744;border-radius:13px;padding:11px;margin:8px 0"><b>🖼️ الصور والوسائط</b><div style="font-size:12px;color:#cbbce7;margin-top:4px">لاختيار صورة الملف الشخصي والوسائط. يمكنك أيضًا الاختيار من منتقي الملفات عند الحاجة.</div></div>
        <p id="migo-permission-status" aria-live="polite" style="font-size:12px;color:#ffd36a;min-height:20px;margin:8px 0"></p>
        <button id="migo-permission-allow" type="button" style="width:100%;min-height:48px;border:0;border-radius:13px;background:linear-gradient(90deg,#7c3aed,#a855f7);color:#fff;font-weight:800">متابعة وطلب الصلاحيات</button>
        <button id="migo-permission-later" type="button" style="width:100%;min-height:42px;border:1px solid #765b9b;border-radius:13px;background:transparent;color:#eee;margin-top:8px">ليس الآن</button>
      </section>`;
    document.body.appendChild(overlay);

    const status = overlay.querySelector("#migo-permission-status");
    const allow = overlay.querySelector("#migo-permission-allow");
    const later = overlay.querySelector("#migo-permission-later");
    const close = () => { markSeen(); overlay.remove(); };
    later.addEventListener("click", close);
    allow.addEventListener("click", async () => {
      allow.disabled = true;
      later.disabled = true;
      const outcomes = [];
      const plugins = window.Capacitor && window.Capacitor.Plugins || {};

      // Trigger Android's microphone prompt with a user gesture, then release
      // the temporary stream immediately. This does not join a room or publish.
      try {
        if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          stream.getTracks().forEach(track => track.stop());
          outcomes.push("الميكروفون");
        } else {
          outcomes.push("الميكروفون: متاح عند أول استخدام");
        }
      } catch (_) { outcomes.push("الميكروفون: لم يتم السماح"); }

      try {
        if (plugins.Geolocation && typeof plugins.Geolocation.requestPermissions === "function") {
          await plugins.Geolocation.requestPermissions();
          outcomes.push("الموقع");
        } else if (navigator.geolocation) {
          await new Promise(resolve => navigator.geolocation.getCurrentPosition(
            () => resolve(), () => resolve(), { maximumAge: 0, timeout: 5000 }
          ));
          outcomes.push("الموقع");
        } else {
          outcomes.push("الموقع: متاح عند الحاجة");
        }
      } catch (_) { outcomes.push("الموقع: لم يتم السماح"); }

      try {
        if (plugins.Camera && typeof plugins.Camera.requestPermissions === "function") {
          await plugins.Camera.requestPermissions({ permissions: ["photos"] });
          outcomes.push("الصور");
        } else {
          outcomes.push("الصور: سيظهر منتقي الوسائط عند الاختيار");
        }
      } catch (_) { outcomes.push("الصور: لم يتم السماح"); }

      status.textContent = outcomes.join(" · ");
      markSeen();
      const doneButton = allow.cloneNode(true);
      doneButton.textContent = "تم";
      doneButton.disabled = false;
      doneButton.addEventListener("click", close);
      allow.replaceWith(doneButton);
      later.textContent = "إغلاق";
      later.disabled = false;
    });
  }

  // start() is called only after a successful first login; wrap it so the
  // onboarding appears once after the app shell is visible.
  const originalStart = window.start;
  if (typeof originalStart === "function") {
    window.start = async function () {
      const result = await originalStart.apply(this, arguments);
      if (!readSeen()) showPermissionIntro();
      return result;
    };
  }
})();
