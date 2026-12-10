/* First-login permission explainer. Permissions are requested only after a clear user action. */
(() => {
  "use strict";
  const KEY = "migo_first_run_permissions_v1";
  function button(label, action) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.style.cssText = "width:100%;padding:13px 14px;border:1px solid #b88a35;border-radius:14px;background:linear-gradient(120deg,#59218d,#281044);color:#fff;font-weight:800;margin:6px 0";
    b.addEventListener("click", action);
    return b;
  }
  function show() {
    try { if (localStorage.getItem(KEY)) return; } catch (_) {}
    if (document.getElementById("migo-first-permissions")) return;
    const overlay = document.createElement("div");
    overlay.id = "migo-first-permissions";
    overlay.style.cssText = "position:fixed;inset:0;z-index:2147483000;background:#080510ed;display:flex;align-items:center;justify-content:center;padding:18px;font-family:system-ui,sans-serif;color:#fff";
    const panel = document.createElement("section");
    panel.style.cssText = "width:100%;max-width:430px;max-height:90dvh;overflow:auto;background:linear-gradient(160deg,#281342,#10091e);border:1px solid #d7ae48;border-radius:22px;padding:22px;box-shadow:0 16px 55px #000b";
    const title = document.createElement("h2"); title.textContent = "إعداد أذونات ميجو لايف"; title.style.cssText = "margin:0 0 8px;text-align:center;color:#ffdc82;font-size:22px";
    const desc = document.createElement("p"); desc.textContent = "لأفضل تجربة، اسمح بالأذونات عند استخدام ميزاتها. المايك للصوت، والموقع عند مشاركة موقعك، والوسائط عند اختيار صورة أو فيديو."; desc.style.cssText = "font-size:14px;line-height:1.8;color:#eee;text-align:center;margin:8px 0 16px";
    const note = document.createElement("p"); note.style.cssText = "font-size:12px;color:#ffd66c;line-height:1.6";
    const finish = () => { try { localStorage.setItem(KEY, "1"); } catch (_) {} overlay.remove(); };
    panel.append(title, desc);
    panel.appendChild(button("🎙️ السماح بالميكروفون", async () => {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error("الميكروفون غير متاح في هذا الإصدار");
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach(track => track.stop());
        note.textContent = "تم السماح بالميكروفون. سيظل مكتومًا عند الجلوس على أي مقعد حتى تضغط أيقونة المايك.";
      } catch (e) { note.textContent = e.message || "لم يتم منح إذن الميكروفون. يمكنك تفعيله لاحقًا من إعدادات الهاتف."; }
    }));
    panel.appendChild(button("📍 السماح بالموقع", async () => {
      try {
        const geo = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Geolocation;
        if (!geo || typeof geo.requestPermissions !== "function") {
          note.textContent = "سيظهر طلب إذن الموقع عند استخدام ميزة تحتاج إلى موقعك.";
          return;
        }
        const result = await geo.requestPermissions();
        const granted = result && (result.location === "granted" || result.coarseLocation === "granted");
        note.textContent = granted
          ? "تم السماح بإذن الموقع. لن نحدد موقعك إلا عند استخدام ميزة تحتاج إليه."
          : "لم يتم منح إذن الموقع. يمكنك السماح به لاحقًا من إعدادات الهاتف.";
      } catch (_) {
        note.textContent = "لم يتم منح إذن الموقع. يمكنك السماح به لاحقًا من إعدادات الهاتف.";
      }
    }));
    panel.appendChild(button("🖼️ اختيار صورة أو فيديو", () => {
      let picker = document.getElementById("migo-first-media-picker");
      if (!picker) {
        picker = document.createElement("input"); picker.id = "migo-first-media-picker"; picker.type = "file"; picker.accept = "image/*,video/*"; picker.multiple = true; picker.hidden = true;
        picker.addEventListener("change", () => { note.textContent = picker.files && picker.files.length ? "تم اختيار الوسائط. لن تُرفع إلا عند تأكيدك داخل الميزة المناسبة." : "لم يتم اختيار ملف."; });
        panel.appendChild(picker);
      }
      picker.click();
    }));
    panel.appendChild(note);
    panel.appendChild(button("متابعة إلى التطبيق", finish));
    overlay.appendChild(panel); document.body.appendChild(overlay);
  }
  window.migoShowFirstRunPermissions = show;
})();