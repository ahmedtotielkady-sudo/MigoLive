(function () {
  "use strict";
  const API = window.migoApi;
  let liveRoom = null, liveRoomId = null, joining = false, micOn = false, control = null, isRoomOwner = false;
  const audioNodes = new Map();
  const socket = () => window.migoLiveSocket;
  const roomId = () => {
    const match = /^#room-(\d+)$/.exec(location.hash || "");
    return match ? Number(match[1]) : null;
  };
  function button() {
    if (control && control.isConnected) return control;
    control = document.createElement("button");
    control.type = "button";
    control.className = "migo-voice-toggle";
    control.textContent = "🎙️ تشغيل الميكروفون";
    control.style.cssText = "position:fixed;z-index:9999;right:14px;bottom:calc(88px + env(safe-area-inset-bottom,0px));padding:12px 16px;border:1px solid #d7b66b;border-radius:24px;background:linear-gradient(135deg,#45206f,#241039);color:#fff;font-weight:800;box-shadow:0 5px 18px #0008";
    control.addEventListener("click", toggleMic);
    document.body.appendChild(control);
    return control;
  }
  function status(message) { const b=button(); b.textContent=message; }
  function cleanup() {
    const wasMicOn = micOn;
    micOn = false;
    // Release the server-side microphone lease before leaving LiveKit, otherwise
    // the next room/device can be blocked until the lease expires.
    if (wasMicOn && socket() && socket().connected) {
      try { socket().emit("mic:state", { enabled: false, transport: "livekit" }, () => {}); } catch (_) {}
    }
    if (liveRoom) {
      try { liveRoom.localParticipant.setMicrophoneEnabled(false); } catch (_) {}
      try { liveRoom.disconnect(); } catch (_) {}
    }
    liveRoom = null; liveRoomId = null; joining = false; isRoomOwner=false; window.__migoRoomSeats=[];
    if(window.__migoRoomHeartbeat){clearInterval(window.__migoRoomHeartbeat);window.__migoRoomHeartbeat=null;}
    audioNodes.forEach(node => { try { node.remove(); } catch (_) {} });
    audioNodes.clear();
    if (control) { control.remove(); control = null; }
  }
  function attachTrack(track, participant) {
    if (!track || track.kind !== "audio") return;
    const node = track.attach();
    node.autoplay = true;
    node.playsInline = true;
    node.setAttribute("playsinline", "");
    node.dataset.participant = participant.identity;
    document.body.appendChild(node);
    const playback = node.play();
    if (playback && typeof playback.catch === "function") {
      playback.catch(() => status("اضغط تشغيل الصوت للسماح بسماع الموجودين"));
    }
    audioNodes.set(track.sid, node);
  }
  async function toggleMic() {
    if (!liveRoom || !socket() || !socket().connected) return status("الصوت غير متصل");
    const next = !micOn;
    if (next) {
      status("جارٍ تشغيل الميكروفون…");
      const enable = () => socket().emit("mic:state", { enabled: true, transport: "livekit" }, async result => {
        if (!result || !result.ok) { micOn=false; return status("تعذر فتح الميكروفون"); }
        try {
          await liveRoom.localParticipant.setMicrophoneEnabled(true);
          micOn = true; status("🔴 إيقاف الميكروفون");
        } catch (error) {
          socket().emit("mic:state", { enabled: false, transport: "livekit" }, () => {});
          micOn=false; status("اسمح باستخدام الميكروفون");
        }
      });
      if (isRoomOwner) return enable();
      const seats = (window.__migoRoomSeats || []).map(x=>Number(x.seat));
      const freeSeat = Array.from({length:24},(_,i)=>i+1).find(n=>!seats.includes(n));
      if (!freeSeat) return status("الميكروفونات ممتلئة");
      socket().emit("seat:take",{seat:freeSeat},seatResult=>{
        if(!seatResult || !seatResult.ok) return status("تعذر حجز الميكروفون");
        window.__migoRoomSeats=seatResult.seats||window.__migoRoomSeats;
        enable();
      });
    } else {
      try { await liveRoom.localParticipant.setMicrophoneEnabled(false); } catch (_) {}
      socket().emit("mic:state", { enabled: false, transport: "livekit" }, () => {});
      micOn=false; status("🎙️ تشغيل الميكروفون");
    }
  }
  async function connect(id) {
    if (joining || liveRoomId === id || !API) return;
    joining = true;
    status("جارٍ الاتصال بالصوت…");
    try {
      if (!window.LivekitClient) {
        await new Promise((resolve,reject)=>{
          const script=document.createElement("script");
          script.src="https://cdn.jsdelivr.net/npm/livekit-client/dist/livekit-client.umd.min.js";
          script.onload=resolve; script.onerror=()=>reject(new Error("تعذر تحميل مكتبة الصوت"));
          document.head.appendChild(script);
        });
      }
      const io=socket();
      if (!io || !io.connected) throw new Error("انتظر اتصال الغرفة ثم حاول مجددًا");
      const joined=await new Promise(resolve=>io.emit("room:join",{roomCode:id},resolve));
      if (!joined || !joined.ok) throw new Error("تعذر دخول قناة الغرفة");
      isRoomOwner=joined.isOwner===true; window.__migoRoomSeats=joined.seats||[];
      const data=await API("/rooms/"+encodeURIComponent(id)+"/token",{method:"POST"});
      if (!data || !data.token || !data.serverUrl) throw new Error("خدمة الصوت غير مهيأة");
      const client=window.LivekitClient;
      liveRoom=new client.Room({adaptiveStream:true,dynacast:true});
      liveRoom.on(client.RoomEvent.TrackSubscribed,(track,publication,participant)=>attachTrack(track,participant));
      liveRoom.on(client.RoomEvent.TrackUnsubscribed,(track)=>{const node=audioNodes.get(track.sid);if(node){track.detach(node);node.remove();audioNodes.delete(track.sid);}});
      liveRoom.on(client.RoomEvent.Disconnected,()=>{micOn=false;status("انقطع الصوت — أعد دخول الغرفة");});
      await liveRoom.connect(data.serverUrl,data.token,{autoSubscribe:true});
      liveRoomId=id;
      const beat=()=>{ if(liveRoomId===id && socket() && socket().connected) socket().emit("room:heartbeat",{},()=>{}); };
      beat(); window.__migoRoomHeartbeat=setInterval(beat,20000);
      status("🎙️ تشغيل الميكروفون");
    } catch(error) {
      cleanup();
      status(error.message || "تعذر الاتصال بالصوت");
      console.warn("Migo room voice:",error);
    } finally { joining=false; }
  }
  function sync() {
    const id=roomId();
    const inRoom=document.body.classList.contains("inroom") && id;
    if (!inRoom) { if(liveRoom || control) cleanup(); return; }
    button();
    if (!liveRoom && !joining) connect(id);
  }
  new MutationObserver(sync).observe(document.body,{attributes:true,attributeFilter:["class"]});
  window.addEventListener("hashchange",()=>setTimeout(sync,100));
  window.addEventListener("beforeunload",cleanup);
  const poll=setInterval(sync,1000);
  window.addEventListener("pagehide",()=>{clearInterval(poll);cleanup();});
})();