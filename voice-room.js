/* MigoLive real-time room audio bridge.
 * Socket.IO controls room membership, seats and microphone leases.
 * LiveKit transports audio media; it never trusts local UI state for publish rights.
 */
(() => {
  "use strict";

  const origin = API_BASE.replace(/\/api\/?$/, "");
  let socketLoader;
  let voiceSession = null;
  let connectingRoom = null;
  const migrationPromises = new Map();
  const LIVEKIT_RETRY_DELAYS = [1000, 2000, 4000, 8000, 15000, 30000];

  function currentToken() {
    try { return localStorage.getItem("migolive_token") || ""; } catch (_) { return ""; }
  }

  function loadSocketClient() {
    if (window.io) return Promise.resolve();
    if (socketLoader) return socketLoader;
    socketLoader = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = origin + "/socket.io/socket.io.js";
      script.async = true;
      script.onload = () => window.io ? resolve() : reject(new Error("تعذر تحميل اتصال الغرف"));
      script.onerror = () => reject(new Error("تعذر تحميل اتصال الغرف"));
      document.head.appendChild(script);
    });
    return socketLoader;
  }

  function emitAck(socket, event, payload) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("انتهت مهلة استجابة الغرفة")), 10000);
      socket.emit(event, payload || {}, response => {
        clearTimeout(timer);
        if (!response || response.ok !== true) {
          const errors = {
            NOT_ROOM_MEMBER: "يجب الانضمام إلى الغرفة أولاً",
            SPEAKER_SEAT_REQUIRED: "اجلس على مقعد متحدث قبل فتح المايك",
            MIC_ALREADY_ACTIVE: "الميكروفون مستخدم من اتصال آخر",
            SEAT_OCCUPIED: "المقعد مشغول بالفعل",
            SEAT_LOCKED: "هذا المايك مقفول من إدارة الغرفة",
            SEATS_FULL: "لا توجد مقاعد متاحة",
            FORBIDDEN: "ليست لديك صلاحية تنفيذ هذا الإجراء",
            LIVEKIT_NOT_CONNECTED: "تعذر تفعيل اتصال الصوت",
            LIVEKIT_NOT_CONFIGURED: "خدمة الصوت المباشر غير مهيأة على الخادم؛ يلزم ضبط LiveKit"
          };
          return reject(new Error(errors[response && response.error] || "تعذر تنفيذ العملية"));
        }
        resolve(response);
      });
    });
  }

  function localKeyForUid(uid, displayName, isRoomOwner) {
    const n = Number(uid);
    let key = Object.keys(DB.users || {}).find(k => Number(DB.users[k] && DB.users[k].uid) === n);
    if (!key) key = "remote-" + String(n);
    if (!DB.users[key]) {
      DB.users[key] = {
        name: String(displayName || ("مستخدم " + n)),
        uid: n, role: "user", coins: 0, avatar: "", friends: [], blocked: []
      };
    }
    if (displayName && key.startsWith("remote-")) DB.users[key].name = String(displayName);
    // Room-scoped role: never grant global app-owner/admin privileges from room data.
    DB.users[key].roomRole = isRoomOwner === true ? "owner" : "member";
    return key;
  }

  function syncSeats(snapshot) {
    if (!room || !Array.isArray(snapshot)) return;
    const count = Array.isArray(room.seats) ? room.seats.length : 24;
    const next = Array(count).fill(null);
    for (const item of snapshot) {
      const index = Number(item && item.seat) - 1;
      if (!Number.isInteger(index) || index < 0 || index >= count) continue;
      next[index] = localKeyForUid(item.uid);
    }
    room.seats = next;
    save();
    if (typeof renderRoom === "function") renderRoom(document.querySelector("#room-float-panel"));
  }

  document.addEventListener("click", unlockRemoteAudio, true);
  document.addEventListener("touchend", unlockRemoteAudio, true);

  function voiceBadge() {
    let badge = document.getElementById("migo-voice-status");
    const host = document.querySelector(".room-title-card");
    if (!host) return null;
    if (!badge) {
      badge = document.createElement("small");
      badge.id = "migo-voice-status";
      badge.style.cssText = "display:block;font-size:9px;color:#ffd36a;line-height:1.2;margin-top:2px";
      host.appendChild(badge);
    }
    return badge;
  }

  function setVoiceStatus(message, good) {
    const badge = voiceBadge();
    if (badge) {
      badge.textContent = message;
      badge.style.color = good ? "#a3e635" : "#ffc24a";
    }
  }

  function attachRemoteAudio(track, participant) {
    if (!track || !window.LivekitClient || track.kind !== window.LivekitClient.Track.Kind.Audio) return;
    const root = document.getElementById("migo-live-audio") || (() => {
      const el = document.createElement("div");
      el.id = "migo-live-audio";
      el.style.cssText = "position:fixed;width:1px;height:1px;overflow:hidden;opacity:.01;pointer-events:none;left:-10px;bottom:-10px";
      document.body.appendChild(el);
      return el;
    })();
    const audio = track.attach();
    audio.autoplay = true;
    audio.muted = false;
    audio.volume = 1;
    audio.playsInline = true;
    audio.setAttribute("autoplay", "");
    audio.setAttribute("playsinline", "");
    audio.dataset.participant = participant && participant.identity || "";
    root.appendChild(audio);
    const play = audio.play();
    if (play && typeof play.catch === "function") play.catch(() => {
      setVoiceStatus("اضغط زر تفعيل الصوت داخل الغرفة لسماع المتحدثين", false);
    });
  }

  async function unlockRemoteAudio() {
    const session = voiceSession;
    // LiveKit exposes startAudio specifically for browsers/WebViews that block
    // remote playback until a user gesture has occurred.
    if (session && session.liveRoom && typeof session.liveRoom.startAudio === "function") {
      try {
        await session.liveRoom.startAudio();
      } catch (_) {
        setVoiceStatus("تعذر تفعيل صوت المستمعين — اضغط داخل الغرفة مرة أخرى", false);
      }
    }
    const root = document.getElementById("migo-live-audio");
    if (!root) return;
    root.querySelectorAll("audio").forEach(audio => {
      audio.muted = false;
      audio.volume = 1;
      if (audio.paused) {
        const play = audio.play();
        if (play && typeof play.catch === "function") {
          play.catch(() => setVoiceStatus("صوت المستمعين محظور من إعدادات تشغيل الوسائط", false));
        }
      }
    });
  }

  async function connectLiveKit(session) {
    if (!session || session.closing || voiceSession !== session) return;
    if (session.liveRoom && session.liveRoom.state === "connected") return;
    if (session.liveKitConnecting) return session.liveKitConnecting;
    session.liveKitConnecting = (async () => {
      const tokenData = await apiRequest("/rooms/livekit/" + session.roomCode + "/token", { method: "POST" });
      if (session.closing || voiceSession !== session) return;
      const lk = new window.LivekitClient.Room({ adaptiveStream: true, dynacast: true });
      const events = window.LivekitClient.RoomEvent;
      lk.on(events.TrackSubscribed, (track, _publication, participant) => attachRemoteAudio(track, participant));
      lk.on(events.TrackUnsubscribed, track => track.detach().forEach(el => el.remove()));
      if (events.AudioPlaybackStatusChanged) {
        lk.on(events.AudioPlaybackStatusChanged, (playing) => {
          setVoiceStatus(playing ? "الصوت المباشر يعمل" : "اضغط داخل الغرفة لتفعيل صوت المستمعين", playing);
        });
      }
      if (events.TrackSubscriptionFailed) {
        lk.on(events.TrackSubscriptionFailed, (trackSid, participant) => {
          console.warn("LiveKit track subscription failed", trackSid, participant && participant.identity);
          setVoiceStatus("تعذر استقبال صوت أحد المتحدثين — تحقق من اتصال الشبكة", false);
        });
      }
      lk.on(events.Disconnected, () => {
        if (session.closing || voiceSession !== session) return;
        session.liveRoom = null;
        // Revoke the server-side mic lease immediately while preserving the
        // user's intent so publishing can resume after LiveKit reconnects.
        if (session.wantMic === true) {
          emitAck(session.socket, "mic:state", { enabled: false, transport: "livekit" }).catch(() => {});
          talk = false;
          if (room) {
            room.talkingUsers = (room.talkingUsers || []).filter(key => key !== me);
            if (room.owner === me) {
              room.hostTalk = false;
              room.hostUser = null;
            }
            renderRoom(document.querySelector("#room-float-panel"));
          }
        }
        setVoiceStatus("انقطع الصوت — جارٍ إعادة الاتصال تلقائيًا", false);
        if (session.liveKitRetryTimer) clearTimeout(session.liveKitRetryTimer);
        const attempt = session.liveKitRetryCount || 0;
        const delay = LIVEKIT_RETRY_DELAYS[Math.min(attempt, LIVEKIT_RETRY_DELAYS.length - 1)];
        session.liveKitRetryCount = attempt + 1;
        session.liveKitRetryTimer = setTimeout(async () => {
          session.liveKitRetryTimer = null;
          try {
            await connectLiveKit(session);
            session.liveKitRetryCount = 0;
            if (session.wantMic) await setLocalMicrophone(true);
          } catch (_) {
            if (!session.closing && voiceSession === session) {
              setVoiceStatus("الصوت غير متاح — سنحاول الاتصال مجددًا", false);
              session.liveKitRetryTimer = setTimeout(() => {
                session.liveKitRetryTimer = null;
                connectLiveKit(session).then(() => {
                  session.liveKitRetryCount = 0;
                  if (session.wantMic) return setLocalMicrophone(true);
                }).catch(() => {});
              }, delay);
            }
          }
        }, delay);
      });
      await lk.connect(tokenData.serverUrl, tokenData.token);
      if (session.closing || voiceSession !== session) {
        try { await lk.disconnect(); } catch (_) {}
        return;
      }
      session.liveRoom = lk;
      session.liveKitRetryCount = 0;
      setVoiceStatus("الصوت المباشر متصل", true);
    })().finally(() => { session.liveKitConnecting = null; });
    return session.liveKitConnecting;
  }

  function refreshMicManagerRoster() {
    if (typeof window.__migoRefreshMicManager === "function") window.__migoRefreshMicManager();
  }

  function stopPresenceSync(session) {
    if (!session) return;
    if (session.presenceTimer) clearInterval(session.presenceTimer);
    if (session.heartbeatTimer) clearInterval(session.heartbeatTimer);
    session.presenceTimer = null;
    session.heartbeatTimer = null;
  }

  async function syncRoomPresence(session) {
    if (!session || session.closing || voiceSession !== session || !room || Number(room.id) !== session.roomCode) return;
    try {
      const data = await apiRequest("/rooms/" + session.roomCode + "/presence");
      if (!data || !Array.isArray(data.online) || voiceSession !== session || !room || Number(room.id) !== session.roomCode) return;
      const next = [];
      for (const peer of data.online) {
        const key = localKeyForUid(peer.uid, peer.displayName, peer.isOwner);
        if (peer.isOwner === true) room.owner = key;
        if (peer.isHost === true) room.host = key;
        if (!next.includes(key)) next.push(key);
      }
      const selfKey = localKeyForUid(session.uid);
      if (!next.includes(selfKey)) next.push(selfKey);
      const changed = next.length !== (room.online || []).length || next.some((key, index) => key !== room.online[index]);
      room.online = next;
      refreshMicManagerRoster();
      if (changed) renderRoom(document.querySelector("#room-float-panel"));
    } catch (_) {
      // Keep the last confirmed roster while the API is temporarily unavailable.
    }
  }

  function startPresenceSync(session) {
    stopPresenceSync(session);
    session.heartbeatTimer = setInterval(() => {
      if (session.socket && session.socket.connected && !session.closing) {
        session.socket.emit("room:heartbeat", {}, () => {});
      }
    }, 15_000);
    session.presenceTimer = setInterval(() => syncRoomPresence(session), 2_500);
    syncRoomPresence(session);
  }

  async function connectVoiceRoom(targetRoom) {
    if (!targetRoom || !currentToken()) return;
    const roomCode = Number(targetRoom.id);
    if (!Number.isSafeInteger(roomCode)) throw new Error("رقم الغرفة غير صحيح");
    if (voiceSession && voiceSession.roomCode === roomCode && voiceSession.socket.connected) return;
    if (connectingRoom === roomCode) return;
    connectingRoom = roomCode;
    let pendingSocket = null;
    try {
      if (voiceSession) await disconnectVoiceRoom(true);
      setVoiceStatus("جارٍ الاتصال بالصوت...", false);
      // Membership is established by the room-list click handler or room creation.
      // Do not join again here: private rooms would be prompted for a password twice.
      await loadSocketClient();
      const socket = window.io(origin, {
        auth: { token: currentToken() },
        // Railway/mobile WebViews can stall a websocket-first handshake.
        // Start with HTTP polling (reliable through the proxy), then upgrade to
        // websocket; explicitly allow Socket.IO to try the next transport.
        transports: ["polling", "websocket"],
        tryAllTransports: true,
        upgrade: true,
        reconnection: true,
        reconnectionAttempts: Infinity,
        timeout: 20000
      });
      pendingSocket = socket;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("تعذر الاتصال بخادم الغرف")), 15000);
        socket.once("connect", () => { clearTimeout(timer); resolve(); });
        socket.once("connect_error", error => { clearTimeout(timer); reject(error); });
      });
      // Subscribe before room:join: the server may broadcast peer-joined immediately
      // after its acknowledgement, so registering listeners afterwards loses fast joins.
      socket.on("room:roster", data => {
        if (!room || !data || !Array.isArray(data.online)) return;
        const next = [];
        for (const peer of data.online) {
          if (!peer || !peer.uid) continue;
          const key = localKeyForUid(peer.uid, peer.displayName, peer.isOwner);
          if (peer.isOwner === true) room.owner = key;
          if (peer.isHost === true) room.host = key;
          if (!next.includes(key)) next.push(key);
        }
        room.online = next;
        refreshMicManagerRoster();
        renderRoom(document.querySelector("#room-float-panel"));
      });
      socket.on("room:peer-joined", data => {
        if (!room || !data || !data.uid) return;
        const key = localKeyForUid(data.uid, data.displayName, data.isOwner);
        if (data.isOwner === true) room.owner = key;
        room.online = room.online || [];
        if (!room.online.includes(key)) room.online.push(key);
        refreshMicManagerRoster();
        renderRoom(document.querySelector("#room-float-panel"));
      });
      const joined = await emitAck(socket, "room:join", { roomCode });
      voiceSession = { roomCode, socket, liveRoom: null, closing: false, uid: joined.uid, wantMic: false };
      // Every room entry starts muted. A user must deliberately enable the mic icon.
      syncSeats(joined.seats || []);
      const initialOnline = Array.isArray(joined.online) ? joined.online : (joined.peers || []);
      room.online = [];
      for (const peer of initialOnline) {
        const key = localKeyForUid(peer.uid, peer.displayName, peer.isOwner);
        if (peer.isOwner === true) room.owner = key;
        if (!room.online.includes(key)) room.online.push(key);
      }
      const selfKey = localKeyForUid(joined.uid, "", joined.isOwner);
      if (joined.isHost === true) room.host = selfKey;
      if (joined.hostUid) room.host = localKeyForUid(joined.hostUid, "مضيف الغرفة");
      if (!room.online.includes(selfKey)) room.online.push(selfKey);
      renderRoom(document.querySelector("#room-float-panel"));
      startPresenceSync(voiceSession);
      socket.on("seats:state", data => syncSeats(data && data.seats));
      socket.on("room:peer-left", data => {
        if (!room || !data || !data.uid) return;
        const key = localKeyForUid(data.uid);
        room.online = (room.online || []).filter(x => x !== key);
        refreshMicManagerRoster();
        renderRoom(document.querySelector("#room-float-panel"));
      });
      socket.on("mic:state", data => {
        if (!room || !data) return;
        const key = localKeyForUid(data.uid);
        room.talkingUsers = room.talkingUsers || [];
        room.talkingUsers = data.enabled
          ? [...new Set(room.talkingUsers.concat(key))]
          : room.talkingUsers.filter(x => x !== key);
        if (key === me) talk = data.enabled === true;
        if (room.owner === key) {
          room.hostTalk = data.enabled === true;
          room.hostUser = data.enabled ? key : null;
        }
        renderRoom(document.querySelector("#room-float-panel"));
      });
      socket.on("host:mute-state", data => {
        if (!room || !data) return;
        const key = localKeyForUid(data.uid);
        room.muted = room.muted || [];
        room.muted = data.muted
          ? [...new Set(room.muted.concat(key))]
          : room.muted.filter(x => x !== key);
        if (key === me && data.muted) setLocalMicrophone(false).catch(() => {});
        renderRoom(document.querySelector("#room-float-panel"));
      });
      socket.on("room:host-account", data => {
        if (!room || !data) return;
        room.host = data.uid ? localKeyForUid(data.uid, "مضيف الغرفة") : null;
        renderRoom(document.querySelector("#room-float-panel"));
      });
      socket.on("room:host-changed", data => {
        if (!room || !data) return;
        room.owner = localKeyForUid(data.ownerUid, "مالك الغرفة", true);
        renderRoom(document.querySelector("#room-float-panel"));
      });
      socket.on("room:kicked", data => {
        if (!room || Number(data && data.roomCode) !== roomCode) return;
        toast("تم إخراجك من الغرفة");
        const oldLeave = originalLeaveRoom;
        disconnectVoiceRoom(true).finally(() => {
          if (typeof oldLeave === "function") oldLeave(true);
          if (typeof render === "function") render();
        });
      });
      socket.on("disconnect", () => {
        if (voiceSession && voiceSession.roomCode === roomCode) {
          setVoiceStatus("انقطع اتصال الغرفة — جارٍ إعادة الاتصال", false);
          setLocalMicrophone(false).catch(() => {});
        }
      });
      socket.on("connect", () => {
        if (!voiceSession || voiceSession.roomCode !== roomCode) return;
        socket.emit("room:join", { roomCode }, response => {
          if (!response || !response.ok) return;
          syncSeats(response.seats || []);
          room.online = [];
          // Treat null as an authoritative cleared host value after reconnect.
          room.host = response.hostUid ? localKeyForUid(response.hostUid, "مضيف الغرفة") : null;
          const currentOnline = Array.isArray(response.online) ? response.online : (response.peers || []);
          for (const peer of currentOnline) {
            const key = localKeyForUid(peer.uid, peer.displayName, peer.isOwner);
            if (peer.isOwner === true) room.owner = key;
            if (peer.isHost === true) room.host = key;
            if (!room.online.includes(key)) room.online.push(key);
          }
          const selfKey = localKeyForUid(response.uid, "", response.isOwner);
          if (response.isOwner === true) room.owner = selfKey;
          if (response.isHost === true) room.host = selfKey;
          if (response.hostUid) room.host = localKeyForUid(response.hostUid, "مضيف الغرفة");
          if (!room.online.includes(selfKey)) room.online.push(selfKey);
          renderRoom(document.querySelector("#room-float-panel"));
        });
      });

      if (!window.LivekitClient || !window.LivekitClient.Room) {
        setVoiceStatus("مكتبة الصوت غير متاحة", false);
        throw new Error("تعذر تحميل مكتبة الصوت المباشر");
      }
      await connectLiveKit(voiceSession);
    } catch (error) {
      if (voiceSession && voiceSession.roomCode === roomCode && !voiceSession.liveRoom) {
        // Room presence is independent from the LiveKit audio transport.
        // Keep Socket.IO alive so members still see one another if audio setup fails.
        voiceSession.audioError = String(error && error.message || "LIVEKIT_UNAVAILABLE");
        setVoiceStatus("الأعضاء متصلون — الصوت غير متاح مؤقتًا", false);
        toast("تم الاتصال بالغرفة، لكن الصوت غير متاح مؤقتًا");
      } else {
        setVoiceStatus("الصوت غير متاح", false);
        toast(error.message || "تعذر الاتصال بالغرفة");
        if (pendingSocket && (!voiceSession || voiceSession.roomCode !== roomCode)) {
          try { pendingSocket.disconnect(); } catch (_) {}
        }
      }
    } finally {
      connectingRoom = null;
    }
  }

  async function ensureMicrophonePermission() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
      throw new Error("الميكروفون غير مدعوم في إصدار WebView الحالي. حدّث التطبيق وAndroid System WebView.");
    }
    let stream;
    try {
      // Trigger Android WebView's native AUDIO_CAPTURE permission flow directly
      // from the user's mic-button gesture before asking the server for a mic lease.
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false
      });
      const tracks = stream.getAudioTracks();
      if (!tracks.length) throw new Error("لم يتم العثور على مدخل صوت في الهاتف");
      tracks.forEach(track => track.stop());
    } catch (error) {
      const name = error && error.name;
      if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
        throw new Error("إذن الميكروفون مرفوض. افتح إعدادات الهاتف ← التطبيقات ← Migo Live ← الأذونات ← الميكروفون، واختر سماح، ثم أعد فتح التطبيق.");
      }
      if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        throw new Error("لم يتم العثور على ميكروفون متاح في الهاتف.");
      }
      if (name === "NotReadableError" || name === "TrackStartError") {
        throw new Error("الميكروفون مشغول بتطبيق آخر أو تعذر تشغيله. أغلق التطبيقات التي تستخدم الصوت وحاول مجددًا.");
      }
      throw new Error((error && error.message) || "تعذر الوصول إلى ميكروفون الهاتف.");
    }
  }

  async function setLocalMicrophone(enabled) {
    const session = voiceSession;
    if (!session) throw new Error("اتصال الغرفة غير جاهز");
    // Turning the mic off is a server action too; it must still work when
    // LiveKit media has disconnected so the lease/publish permission is revoked.
    if (enabled && !session.liveRoom) throw new Error("اتصال الصوت لم يكتمل بعد");
    // Ask Android/WebView for microphone capture permission first. Do not
    // acquire a server-side speaker lease until local capture is available.
    if (enabled) await ensureMicrophonePermission();
    if (!enabled) {
      session.wantMic = false;
      if (session.liveRoom) {
        try { await session.liveRoom.localParticipant.setMicrophoneEnabled(false); } catch (_) {}
      }
    }
    const response = await emitAck(session.socket, "mic:state", { enabled: enabled === true, transport: "livekit" });
    if (enabled && response.enabled !== true) throw new Error("المايك مكتوم أو لا تملك مقعد متحدث صالحًا");
    if (enabled) {
      session.wantMic = true;
      try {
        await session.liveRoom.localParticipant.setMicrophoneEnabled(true);
      } catch (error) {
        try { await emitAck(session.socket, "mic:state", { enabled: false, transport: "livekit" }); } catch (_) {}
        throw new Error("تعذر تشغيل الميكروفون. تحقق من إذن المايك في الهاتف");
      }
    }
    talk = enabled === true;
    if (room) {
      if (room.owner === me) {
        room.hostTalk = talk;
        room.hostUser = talk ? me : null;
      }
      room.talkingUsers = room.talkingUsers || [];
      room.talkingUsers = talk
        ? [...new Set(room.talkingUsers.concat(me))]
        : room.talkingUsers.filter(x => x !== me);
    }
    renderRoom(document.querySelector("#room-float-panel"));
    return response;
  }

  async function disconnectVoiceRoom(skipApiLeave) {
    const session = voiceSession;
    if (!session || session.closing) return;
    session.closing = true;
    if (session.liveKitRetryTimer) clearTimeout(session.liveKitRetryTimer);
    stopPresenceSync(session);
    voiceSession = null;
    try {
      if (session.liveRoom) {
        try { await session.liveRoom.localParticipant.setMicrophoneEnabled(false); } catch (_) {}
        try { await session.liveRoom.disconnect(); } catch (_) {}
      }
      if (session.socket) {
        if (!skipApiLeave) {
          try { await emitAck(session.socket, "seat:leave", {}); } catch (_) {}
        }
        session.socket.disconnect();
      }
      if (!skipApiLeave) {
        try {
          const result = await apiRequest("/rooms/" + session.roomCode + "/leave", { method: "POST", body: JSON.stringify({}) });
          if (room && result.ownerUid) room.owner = localKeyForUid(result.ownerUid);
        } catch (_) {}
      }
    } finally {
      const audio = document.getElementById("migo-live-audio");
      if (audio) audio.replaceChildren();
      talk = false;
    }
  }

  async function migrateLocalRoom(localRoom) {
    const oldId = Number(localRoom.id);
    if (migrationPromises.has(oldId)) return migrationPromises.get(oldId);
    const task = (async () => {
      const created = await apiRequest("/rooms", {
        method: "POST",
        body: JSON.stringify({ name: localRoom.name, description: "", isPrivate: false, capacity: 24 })
      });
      const newId = Number(created.room && created.room.id);
      if (!Number.isSafeInteger(newId)) throw new Error("تعذر إنشاء الغرفة أونلاين");
      localRoom.id = newId;
      localRoom.serverManaged = true;
      localRoom.serverMember = true;
      localRoom.members = [me];
      localRoom.seats = Array(SEATMAX).fill(null);
      localRoom.online = [me];
      save();
      try { history.replaceState(null, "", "#room-" + newId); } catch (_) {}
      return localRoom;
    })();
    migrationPromises.set(oldId, task);
    try { return await task; }
    finally { migrationPromises.delete(oldId); }
  }

  async function refreshRemoteRooms(container) {
    if (!currentToken()) return;
    try {
      const data = await apiRequest("/rooms");
      const remoteIds = new Set();
      for (const remote of data.rooms || []) {
        const id = Number(remote.id);
        if (!Number.isSafeInteger(id)) continue;
        remoteIds.add(id);
        const ownerKey = localKeyForUid(remote.ownerUid, "مالك الغرفة", true);
        let local = DB.rooms.find(x => Number(x.id) === id);
        if (!local) {
          local = normRoom({
            id, name: remote.name, owner: ownerKey,
            seats: Array(SEATMAX).fill(null), members: [], online: [],
            admins: [], hosts: [], muted: [], smute: [], lock: [],
            chat: [], serverManaged: true
          });
          DB.rooms.push(local);
        }
        local.name = remote.name;
        local.owner = ownerKey;
        local.serverManaged = true;
        local.membersCount = remote.membersCount;
        local.serverMember = remote.isMember === true;
        local.pass = remote.isPrivate ? true : false;
        if (local.seats.length !== SEATMAX) local.seats = Array(SEATMAX).fill(null);
      }
      save();
      if (container && container.isConnected && tab === "rooms" && !room) originalRRooms(container);
    } catch (_) { /* Preserve cached rooms when the API is temporarily offline. */ }
  }

  function wrapRoomList() {
    const originalRRooms = rRooms;
    const originalBindRooms = bindRooms;
    window.__migoOriginalRRooms = originalRRooms;
    rRooms = function (container) {
      originalRRooms(container);
      refreshRemoteRooms(container);
      const create = document.getElementById("mk");
      if (create) create.onclick = async () => {
        const name = document.getElementById("nr").value.trim();
        if (!name) return toast("اكتب اسم الغرفة");
        create.disabled = true;
        try {
          const result = await apiRequest("/rooms", {
            method: "POST",
            body: JSON.stringify({ name, description: "", isPrivate: false, capacity: 24 })
          });
          const id = Number(result.room && result.room.id);
          const createdRoom = normRoom({
            id, name, owner: me, seats: Array(SEATMAX).fill(null),
            members: [me], online: [me], chat: [], serverManaged: true, serverMember: true
          });
          DB.rooms = DB.rooms.filter(x => Number(x.id) !== id);
          DB.rooms.unshift(createdRoom);
          save();
          nav("room-" + id);
        } catch (error) { toast(error.message || "تعذر إنشاء الغرفة"); }
        finally { create.disabled = false; }
      };
    };
    bindRooms = function () {
      originalBindRooms();
      document.querySelectorAll("[data-r]").forEach(card => {
        card.onclick = async event => {
          if (event.target && event.target.dataset && event.target.dataset.fav) return;
          const id = Number(card.dataset.r);
          const target = DB.rooms.find(x => Number(x.id) === id);
          if (!target) return;
          if (!target.serverManaged) {
            if (target.owner === me) {
              try { await migrateLocalRoom(target); }
              catch (error) { toast(error.message || "تعذر تحويل الغرفة إلى غرفة أونلاين"); return; }
            } else {
              toast("الغرفة القديمة محفوظة محليًا؛ اطلب من مالكها إنشاء غرفة أونلاين جديدة");
              return;
            }
          }
          let password = target.pass && typeof target.pass === "string" ? target.pass : "";
          if (target.pass === true && !target.serverMember) {
            password = window.prompt("أدخل كلمة مرور الغرفة") || "";
            if (!password) return;
          }
          try {
            if (!target.serverMember) {
              await apiRequest("/rooms/" + id + "/join", {
                method: "POST",
                body: JSON.stringify({ password })
              });
              target.serverMember = true;
            }
            nav("room-" + id);
          } catch (error) { toast(error.message || "تعذر الانضمام إلى الغرفة"); }
        };
      });
    };
  }

  const originalLeaveRoom = leaveRoom;
  window.__migoOriginalLeaveRoom = originalLeaveRoom;
  leaveRoom = function (silent) {
    disconnectVoiceRoom(false);
    return originalLeaveRoom(silent);
  };

  const originalRoomEnter = roomEnter;
  roomEnter = function (targetRoom) {
    originalRoomEnter(targetRoom);
    if (!targetRoom) return;
    if (!targetRoom.serverManaged && targetRoom.owner === me) {
      migrateLocalRoom(targetRoom)
        .then(migrated => connectVoiceRoom(migrated))
        .catch(error => { setVoiceStatus("الغرفة غير متصلة", false); toast(error.message || "تعذر إنشاء غرفة أونلاين"); });
    } else if (targetRoom.serverManaged) {
      connectVoiceRoom(targetRoom);
    } else {
      setVoiceStatus("غرفة محلية — الصوت غير متصل", false);
    }
  };

  function paintMicToggle(button) {
    if (!button) return;
    const enabled = talk === true;
    button.classList.toggle("migo-mic-on", enabled);
    button.classList.toggle("migo-mic-off", !enabled);
    button.setAttribute("aria-pressed", enabled ? "true" : "false");
    button.setAttribute("aria-label", enabled ? "إغلاق المايك" : "فتح المايك");
    button.title = enabled ? "اضغط لإغلاق المايك" : "اضغط لفتح المايك";
    button.dataset.micState = enabled ? "on" : "off";
  }

  function installMicToggleAppearance() {
    if (document.getElementById("migo-mic-toggle-appearance")) return;
    const style = document.createElement("style");
    style.id = "migo-mic-toggle-appearance";
    style.textContent = `
      body.inroom .room-compose #mic.migo-mic-off {
        background:linear-gradient(145deg,#4a245f,#24102f)!important;
        border:1px solid rgba(255,255,255,.3)!important;
        box-shadow:0 2px 9px rgba(0,0,0,.45)!important;
      }
      body.inroom .room-compose #mic.migo-mic-on {
        background:linear-gradient(145deg,#d94a58,#8d172d)!important;
        border:1px solid #ffb1b8!important;
        box-shadow:0 0 0 3px rgba(255,75,94,.18),0 0 16px rgba(255,65,83,.55)!important;
      }
      body.inroom #hostMic.migo-mic-on .host-mic-state {
        color:#ff777f!important;text-shadow:0 0 10px #ff334f!important;
      }
      body.inroom #hostMic.migo-mic-off .host-mic-state {color:#ffe58a!important}
      body.inroom #mic:disabled {opacity:.65!important}
    `;
    document.head.appendChild(style);
  }

  const originalRenderRoom = renderRoom;
  renderRoom = function (container) {
    originalRenderRoom(container);
    if (!container || !container.isConnected) return;
    installMicToggleAppearance();
    const badge = voiceBadge();
    if (badge && voiceSession && voiceSession.liveRoom) setVoiceStatus("الصوت المباشر متصل", true);
    const mic = container.querySelector("#mic");
    if (mic) {
      paintMicToggle(mic);
      mic.onclick = async () => {
        if (mic.dataset.busy === "true") return;
        if (!voiceSession || !voiceSession.liveRoom) return toast("انتظر اتصال الصوت أولاً");
        if (!room || (!room.seats.includes(me) && room.owner !== me)) return toast("اجلس على مقعد متحدث أولاً");
        const muted = room.muted || [];
        if (muted.includes(me)) return toast("تم كتمك من مالك الغرفة");
        mic.dataset.busy = "true";
        mic.disabled = true;
        try { await setLocalMicrophone(!talk); }
        catch (error) { toast(error.message || "تعذر تشغيل الميكروفون"); }
        finally {
          const current = container.querySelector("#mic");
          if (current) {
            current.dataset.busy = "false";
            current.disabled = false;
            paintMicToggle(current);
          }
        }
      };
    }
    const host = container.querySelector("#hostMic");
    if (host) {
      paintMicToggle(host);
      host.onclick = async () => {
        if (host.dataset.busy === "true") return;
        if (!room || (room.owner !== me && room.host !== me)) return toast("مايك المضيف مخصص لصاحب الغرفة أو المضيف المعتمد");
        if (!voiceSession || !voiceSession.liveRoom) return toast("انتظر اتصال الصوت أولاً");
        host.dataset.busy = "true";
        host.disabled = true;
        try { await setLocalMicrophone(!talk); }
        catch (error) { toast(error.message || "تعذر تشغيل مايك المضيف"); }
        finally {
          const current = container.querySelector("#hostMic");
          if (current) {
            current.dataset.busy = "false";
            current.disabled = false;
            paintMicToggle(current);
          }
        }
      };
    }
    container.querySelectorAll("[data-s]").forEach(button => {
      button.onclick = async () => {
        if (!voiceSession) return toast("اتصال الغرفة غير جاهز");
        const index = Number(button.dataset.s);
        const occupied = room && room.seats[index];
        try {
          if (occupied === me) {
            // A seated speaker keeps their seat when tapping it or muting.
            // Microphone state is controlled only by the fixed bottom #mic button.
            toast("أنت جالس على المايك بالفعل — استخدم زر المايك أسفل الشاشة للفتح والكتم");
            return;
          } else if (!occupied) {
            await emitAck(voiceSession.socket, "seat:take", { seat: index + 1 });
            // Taking a seat never opens the microphone automatically.
            await setLocalMicrophone(false);
          } else {
            toast("المقعد مشغول");
          }
        } catch (error) { toast(error.message || "تعذر تحديث المقعد"); }
      };
    });
    container.querySelectorAll("[data-s]").forEach(button => {
      const index = Number(button.dataset.s);
      const key = room && room.seats[index];
      button.classList.toggle("talk", !!(key && room.talkingUsers && room.talkingUsers.includes(key)));
    });
    const hostButton = container.querySelector("#hostMic");
    if (hostButton) hostButton.classList.toggle("talking", !!(room && room.hostTalk));
    container.querySelectorAll("[data-a]").forEach(button => {
      const action = button.dataset.a;
      if (action !== "mute" && action !== "kick" && action !== "ban" && action !== "kicklock") return;
      button.onclick = async () => {
        const targetKey = room && room.seats[Number(sel)];
        const target = targetKey && DB.users[targetKey];
        if (!target || !voiceSession) return toast("اتصال الغرفة غير جاهز");
        try {
          if (action === "mute") {
            await emitAck(voiceSession.socket, "host:mute", {
              uid: target.uid, muted: !(room.muted || []).includes(targetKey)
            });
          } else {
            await emitAck(voiceSession.socket, "host:kick", { uid: target.uid });
            if (action === "kicklock") room.lock.push(Number(sel));
          }
          sel = null;
          renderRoom(container);
        } catch (error) { toast(error.message || "تعذر تنفيذ أمر الغرفة"); }
      };
    });
  };


  // Microphone-seat administration is handled from the room settings screen.
  // Remove any legacy floating manager left by an already-running page.
  function installMicManager() {
    document.getElementById("migo-mic-manager")?.remove();
    window.__migoRefreshMicManager = null;
  }
  installMicManager();

  // MigoLive concert-room visual theme (v944). Presentation only:
  // room membership, seat leases, microphone permissions and audio transport stay unchanged.
  function installConcertRoomTheme() {
    if (document.getElementById("migo-concert-room-theme-v944")) return;
    const style = document.createElement("style");
    style.id = "migo-concert-room-theme-v944";
    style.textContent = `
      body.inroom #room-float-panel {
        background:
          radial-gradient(ellipse at 50% 24%,rgba(255,190,30,.22),transparent 29%),
          radial-gradient(ellipse at 12% 43%,rgba(157,32,255,.32),transparent 27%),
          radial-gradient(ellipse at 88% 48%,rgba(36,110,255,.25),transparent 30%),
          linear-gradient(180deg,#09070a 0%,#18101c 54%,#08070a 100%)!important;
        color:#fff!important;
      }
      body.inroom #room-float-panel:before {
        content:"";position:absolute;inset:0;z-index:0;pointer-events:none;
        background:
          radial-gradient(ellipse at 50% 88%,rgba(255,255,255,.11),transparent 25%),
          radial-gradient(ellipse at 18% 32%,rgba(255,210,54,.24),transparent 4%),
          radial-gradient(ellipse at 82% 34%,rgba(113,48,255,.30),transparent 5%),
          linear-gradient(112deg,transparent 0 17%,rgba(255,218,69,.12) 18%,transparent 23% 100%),
          linear-gradient(72deg,transparent 0 74%,rgba(129,63,255,.14) 78%,transparent 83% 100%),
          linear-gradient(180deg,transparent 0 72%,rgba(0,0,0,.38) 100%);
      }
      body.inroom #room-float-panel > * {position:relative;z-index:1}
      body.inroom .mygo-room-top {
        display:flex!important;align-items:center!important;gap:7px!important;
        min-height:54px!important;height:auto!important;padding:7px 9px!important;
        border:0!important;border-radius:0!important;background:rgba(0,0,0,.58)!important;
        box-shadow:none!important;backdrop-filter:blur(9px)!important;
      }
      body.inroom .room-close,body.inroom .room-top-action {
        width:38px!important;height:38px!important;flex:0 0 38px!important;
        border:0!important;border-radius:50%!important;background:rgba(255,255,255,.15)!important;
        color:#fff!important;font-size:21px!important;box-shadow:0 3px 12px #0008!important;
      }
      body.inroom .room-title-card {
        min-width:0!important;max-width:none!important;flex:1 1 auto!important;
        border:0!important;border-radius:12px!important;
        background:linear-gradient(100deg,rgba(40,37,34,.94),rgba(74,60,38,.78))!important;
        box-shadow:none!important;color:#fff!important;
      }
      body.inroom .room-title-name {color:#fff!important;font-size:13px!important}
      body.inroom .room-title-meta {color:#eee!important;font-size:10px!important}
      body.inroom .room-vip-badge {
        flex:0 0 auto!important;background:linear-gradient(135deg,#f5c83e,#a76b12)!important;
        color:#241400!important;border:1px solid #ffe58a!important;font-weight:900!important;
      }
      body.inroom .mygo-room-stage {
        display:flex!important;align-items:center!important;justify-content:center!important;
        min-height:148px!important;height:148px!important;margin:4px 0 8px!important;
        border:0!important;border-radius:0!important;background:transparent!important;box-shadow:none!important;
      }
      body.inroom .mygo-room-host {color:#fff!important;text-shadow:0 2px 8px #000!important}
      body.inroom .host-mic-seat {
        border:3px solid #f4d05e!important;
        box-shadow:0 0 0 4px rgba(255,204,72,.18),0 0 25px rgba(255,194,45,.7)!important;
      }
      body.inroom .host-mic-label {color:#fff!important}
      body.inroom .rbg {
        margin:0!important;padding:10px 4px 14px!important;border:0!important;
        border-radius:0!important;background:rgba(0,0,0,.17)!important;box-shadow:none!important;
      }
      body.inroom .seats {
        display:grid!important;grid-template-columns:repeat(6,minmax(0,1fr))!important;
        gap:14px 3px!important;width:100%!important;max-height:43dvh!important;
        overflow-y:auto!important;overflow-x:hidden!important;padding:10px 2px 14px!important;
        align-content:start!important;
      }
      body.inroom .seat {
        min-width:0!important;width:100%!important;display:flex!important;
        flex-direction:column!important;align-items:center!important;gap:4px!important;
        color:#fff!important;text-shadow:0 2px 5px #000!important;font-size:10px!important;
        background:transparent!important;border:0!important;
      }
      body.inroom .seat .av {
        width:clamp(40px,11vw,60px)!important;height:clamp(40px,11vw,60px)!important;
        border:2px solid #72d8ed!important;border-radius:50%!important;
        background:linear-gradient(145deg,#45434b,#16141b)!important;
        box-shadow:0 0 0 4px rgba(78,208,238,.15),0 5px 15px #000b!important;
      }
      body.inroom .seat.on .av,body.inroom .seat.talk .av {
        border-color:#ffce55!important;
        box-shadow:0 0 0 4px rgba(255,207,82,.2),0 0 20px rgba(255,199,62,.75)!important;
      }
      body.inroom .seat .av img {
        width:100%!important;height:100%!important;object-fit:cover!important;border-radius:50%!important;
      }
      body.inroom .chat {
        min-height:110px!important;max-height:29dvh!important;padding:10px!important;
        border:0!important;border-radius:0!important;background:rgba(0,0,0,.30)!important;color:#fff!important;
      }
      body.inroom .msg {align-items:flex-start!important;gap:7px!important}
      body.inroom .msg .bb {
        border:2px solid rgba(255,87,190,.9)!important;border-radius:18px!important;
        background:linear-gradient(135deg,rgba(28,12,23,.90),rgba(18,10,20,.82))!important;
        box-shadow:0 0 10px rgba(255,65,190,.28),inset 0 0 12px rgba(255,255,255,.05)!important;
        color:#fff!important;
      }
      body.inroom .room-compose {
        position:fixed!important;left:0!important;right:0!important;bottom:0!important;
        width:100%!important;max-width:none!important;transform:none!important;
        padding:8px 10px calc(8px + env(safe-area-inset-bottom,0px))!important;
        background:linear-gradient(180deg,rgba(0,0,0,.18),rgba(0,0,0,.96))!important;
        border:0!important;backdrop-filter:blur(12px)!important;z-index:999!important;
      }
      body.inroom .room-compose .row {gap:6px!important;align-items:center!important}
      body.inroom .room-compose button {
        width:42px!important;min-width:42px!important;flex:0 0 42px!important;height:42px!important;
        border:1px solid rgba(255,255,255,.18)!important;border-radius:50%!important;
        background:rgba(255,255,255,.18)!important;color:#fff!important;box-shadow:0 3px 10px #0008!important;
      }
      body.inroom .room-compose #gift {order:1!important}
      body.inroom .room-compose #roomGames {order:2!important}
      body.inroom .room-compose #emo {order:3!important}
      body.inroom .room-compose #inviteRoom {order:4!important}
      body.inroom .room-compose #mi {
        min-width:0!important;flex:1 1 auto!important;width:auto!important;order:5!important;
        border:1px solid #d8a94b!important;border-radius:24px!important;
        background:rgba(18,14,24,.94)!important;color:#fff!important;
      }
      body.inroom .room-compose #mi::placeholder {color:#ddd!important}
      body.inroom .room-compose #sd {order:6!important;background:#8c35df!important}
      body.inroom .room-compose #mic {order:7!important}
      @media(max-width:390px) {
        body.inroom .room-compose button {width:36px!important;min-width:36px!important;flex-basis:36px!important}
      }
    `;
    /* Strongly override the legacy 4-column mobile rule in index.html.
       The #room-float-panel ID has higher specificity than body.inroom. */
    style.textContent += `
      #room-float-panel .seats,
      #room-float-panel .seats.many {
        display:grid!important;
        grid-template-columns:repeat(6,minmax(0,1fr))!important;
        justify-items:center!important;
        align-items:start!important;
        gap:clamp(8px,2.2vw,14px) 4px!important;
        width:100%!important;
        max-height:43dvh!important;
        overflow-y:auto!important;
        overflow-x:hidden!important;
      }
      #room-float-panel .seat {
        min-width:0!important;width:100%!important;
        display:flex!important;flex-direction:column!important;
        align-items:center!important;
      }
      #room-float-panel .seat .av {
        width:clamp(38px,10.5vw,58px)!important;
        height:clamp(38px,10.5vw,58px)!important;
      }
      @media(max-width:390px) {
        #room-float-panel .seats,
        #room-float-panel .seats.many {
          grid-template-columns:repeat(6,minmax(0,1fr))!important;
        }
      }
    `;
    style.textContent += `
      /* Screenshot-matched concert room layout */
      body.inroom #room-float-panel {
        background:#08080d url("assets/migo-concert-stage.svg") center center / cover no-repeat!important;
        color:#fff!important;
      }
      body.inroom #room-float-panel:before {
        background:linear-gradient(180deg,rgba(0,0,0,.34),rgba(0,0,0,.06) 34%,rgba(0,0,0,.16) 70%,rgba(0,0,0,.55))!important;
      }
      body.inroom .mygo-room-top {
        background:linear-gradient(180deg,rgba(0,0,0,.86),rgba(0,0,0,.34))!important;
        border:0!important;border-radius:0 0 18px 18px!important;
        padding:8px 10px!important;min-height:62px!important;
      }
      body.inroom .mygo-room-stage {
        min-height:132px!important;height:132px!important;
        background:transparent!important;
        align-items:flex-start!important;padding-top:8px!important;
      }
      body.inroom .rbg {
        background:transparent!important;border:0!important;
        padding:0 10px 8px!important;
      }
      body.inroom .seats,
      body.inroom .seats.many {
        display:grid!important;
        grid-template-columns:repeat(6,minmax(0,1fr))!important;
        gap:clamp(12px,3vw,22px) 5px!important;
        max-height:42dvh!important;overflow-y:auto!important;
        padding:10px 4px 16px!important;
      }
      body.inroom .seat {background:transparent!important;color:#fff!important}
      body.inroom .seat .av {
        width:clamp(48px,13vw,76px)!important;
        height:clamp(48px,13vw,76px)!important;
        border:2px solid #6bd9f5!important;
        box-shadow:0 0 0 5px rgba(86,205,244,.14),0 0 20px rgba(75,195,255,.42)!important;
      }
      body.inroom .seat.on .av,body.inroom .seat.talk .av {
        border-color:#ffce55!important;
        box-shadow:0 0 0 5px rgba(255,207,82,.22),0 0 22px rgba(255,199,62,.75)!important;
      }
      body.inroom .chat {
        background:transparent!important;
        min-height:100px!important;max-height:31dvh!important;
        padding:8px 10px!important;
      }
      body.inroom .msg .bb {
        background:linear-gradient(135deg,rgba(15,10,14,.90),rgba(25,10,22,.78))!important;
        border:2px solid #ff70c8!important;border-radius:18px!important;
        box-shadow:0 0 12px rgba(255,70,190,.42),inset 0 0 10px rgba(255,255,255,.08)!important;
      }
      body.inroom .room-compose {
        background:linear-gradient(180deg,rgba(0,0,0,.08),rgba(0,0,0,.78))!important;
        border-top:1px solid rgba(255,255,255,.12)!important;
      }
      body.inroom .room-compose button {
        border:0!important;background:rgba(22,22,28,.78)!important;
        box-shadow:0 3px 12px #0009!important;
      }
      body.inroom .room-compose #gift {background:linear-gradient(135deg,#ffcc55,#e8479c)!important}
      body.inroom .room-compose #sd {background:linear-gradient(135deg,#ffb52e,#ed397c)!important}
      @media(max-width:390px) {
        body.inroom .seats,body.inroom .seats.many {
          grid-template-columns:repeat(6,minmax(0,1fr))!important;
        }
      }
    `;
    document.head.appendChild(style);

    // Final screenshot-matched royal purple / gold finish.
    if (!document.getElementById("migo-room-reference-finish")) {
      const finish = document.createElement("style");
      finish.id = "migo-room-reference-finish";
      finish.textContent = `
        body.inroom #room-float-panel {
          background:
            radial-gradient(ellipse at 50% 35%,rgba(140,55,255,.24),transparent 54%),
            linear-gradient(180deg,#10071f 0%,#1b0b32 48%,#080611 100%)!important;
          color:#fff!important;
          border:2px solid #d7ae48!important;
          border-radius:28px!important;
          overflow:hidden!important;
          box-shadow:0 0 22px rgba(173,100,255,.28),inset 0 0 26px rgba(255,208,93,.08)!important;
        }
        body.inroom .mygo-room-top {
          margin:0 0 8px!important;
          min-height:76px!important;
          padding:9px 12px!important;
          border:1px solid rgba(255,218,112,.92)!important;
          border-radius:22px!important;
          background:linear-gradient(105deg,rgba(35,12,62,.98),rgba(20,8,37,.96))!important;
          box-shadow:0 0 16px rgba(255,203,82,.17),inset 0 0 18px rgba(174,90,255,.14)!important;
        }
        body.inroom .room-title-card {
          border:1px solid rgba(239,198,94,.7)!important;
          border-radius:18px!important;
          background:linear-gradient(135deg,rgba(70,34,103,.94),rgba(28,12,49,.96))!important;
        }
        body.inroom .room-vip-badge {
          border:2px solid #ffe58a!important;
          border-radius:50%!important;
          background:radial-gradient(circle at 35% 25%,#ffe9a0,#b77b16 72%,#5b3509)!important;
          box-shadow:0 0 14px rgba(255,205,67,.55)!important;
        }
        body.inroom .mygo-room-stage {
          margin:7px 4px 9px!important;
          min-height:142px!important;height:142px!important;
          border:1px solid rgba(255,215,105,.85)!important;
          border-radius:28px!important;
          background:linear-gradient(90deg,rgba(25,8,48,.3),rgba(92,35,147,.18),rgba(25,8,48,.3))!important;
          box-shadow:0 0 18px rgba(177,79,255,.28),inset 0 -8px 22px rgba(255,198,59,.12)!important;
        }
        body.inroom .host-mic-seat {
          border:3px solid #ffe17b!important;
          background:radial-gradient(circle at 35% 25%,#9a5be0,#35115c 72%,#170725)!important;
          box-shadow:0 0 0 5px rgba(255,213,99,.16),0 0 28px rgba(255,201,70,.72)!important;
        }
        body.inroom .host-mic-label {
          color:#ffe58a!important;
          text-shadow:0 2px 8px #000!important;
        }
        body.inroom .rbg {
          margin:0 3px 8px!important;
          padding:10px 8px 14px!important;
          border:1px solid rgba(255,211,102,.78)!important;
          border-radius:28px!important;
          background:linear-gradient(155deg,rgba(28,10,51,.92),rgba(12,7,26,.94))!important;
          box-shadow:0 0 16px rgba(255,203,82,.12),inset 0 0 20px rgba(140,67,219,.12)!important;
        }
        body.inroom #room-float-panel .seats,
        body.inroom #room-float-panel .seats.many {
          grid-template-columns:repeat(6,minmax(0,1fr))!important;
          gap:clamp(8px,2vw,12px) 3px!important;
          max-height:45dvh!important;
          overflow-x:hidden!important;
          padding:6px 2px 10px!important;
        }
        body.inroom #room-float-panel .seat {
          gap:4px!important;
          color:#ffe7a0!important;
          text-shadow:0 2px 5px #000!important;
        }
        body.inroom #room-float-panel .seat .av {
          width:clamp(32px,9vw,34px)!important;
          height:clamp(32px,9vw,34px)!important;
          border:2px solid #f5d36d!important;
          border-radius:50%!important;
          background:radial-gradient(circle at 35% 25%,#9a60d5,#482071 70%,#211032)!important;
          box-shadow:0 0 0 2px rgba(255,212,103,.12),0 0 9px rgba(255,204,75,.3)!important;
        }
        body.inroom #room-float-panel .seat.on .av,
        body.inroom #room-float-panel .seat.talk .av {
          border-color:#fff0a0!important;
          box-shadow:0 0 0 5px rgba(255,213,91,.22),0 0 24px rgba(255,206,72,.82)!important;
        }
        body.inroom #room-float-panel .seat > span:not(.av),
        body.inroom #room-float-panel .seat .seat-name,
        body.inroom #room-float-panel .seat .name {
          display:inline-block!important;
          padding:3px 9px!important;
          border:1px solid #d9b44e!important;
          border-radius:14px!important;
          background:rgba(19,9,31,.92)!important;
          color:#ffe9a6!important;
          font-size:9px!important;
          line-height:1.15!important;
        }
        body.inroom .chat {
          background:rgba(11,6,22,.5)!important;
          border:1px solid rgba(224,184,82,.35)!important;
          border-radius:18px!important;
        }
        body.inroom .msg .bb {
          border:1px solid #d957b5!important;
          border-radius:18px!important;
          background:linear-gradient(135deg,rgba(45,17,63,.96),rgba(22,9,35,.96))!important;
          box-shadow:0 0 12px rgba(235,78,194,.25)!important;
        }
        body.inroom .room-compose {
          left:8px!important;right:8px!important;bottom:6px!important;
          width:auto!important;
          padding:8px 9px calc(8px + env(safe-area-inset-bottom,0px))!important;
          border:1px solid rgba(213,171,75,.8)!important;
          border-radius:26px!important;
          background:linear-gradient(100deg,rgba(40,13,67,.98),rgba(17,8,33,.98))!important;
          box-shadow:0 0 20px rgba(166,70,255,.28)!important;
        }
        body.inroom .room-compose button {
          border:1px solid rgba(255,220,123,.65)!important;
          background:linear-gradient(145deg,#51217e,#24103c)!important;
          box-shadow:0 0 10px rgba(255,204,79,.16)!important;
        }
        body.inroom .room-compose #gift,
        body.inroom .room-compose #sd {
          background:linear-gradient(145deg,#ffd45e,#e34b98)!important;
          color:#27102d!important;
        } @media(max-width:390px) {
          body.inroom #room-float-panel .seats,
          body.inroom #room-float-panel .seats.many {
            grid-template-columns:repeat(6,minmax(0,1fr))!important;
          }
        }
      `;
      document.head.appendChild(finish);
    }
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", installConcertRoomTheme, { once:true });
  } else {
    installConcertRoomTheme();
  }

  wrapRoomList();
  window.migoVoiceRoom = {
    connect: connectVoiceRoom,
    disconnect: disconnectVoiceRoom,
    setMicrophoneEnabled: setLocalMicrophone,
    assignSeat: async (uid, seat) => {
      if (!voiceSession) throw new Error("اتصال الغرفة غير جاهز");
      return emitAck(voiceSession.socket, "seat:assign", { uid:Number(uid), seat:Number(seat) });
    },
    removeSeat: async uid => {
      if (!voiceSession) throw new Error("اتصال الغرفة غير جاهز");
      return emitAck(voiceSession.socket, "seat:remove", { uid:Number(uid) });
    },
    setHostAccount: async uid => {
      if (!voiceSession) throw new Error("اتصال الغرفة غير جاهز");
      return emitAck(voiceSession.socket, "host:set-account", { uid:Number(uid) });
    },
    bulkAction: async action => {
      if (!voiceSession) throw new Error("اتصال الغرفة غير جاهز");
      return emitAck(voiceSession.socket, "room:mic:bulk", { action:String(action) });
    },
    // Shared helper for the room-settings screen: build the supported 24 mic-seat choices.
    populateMicSeatOptions: select => {
      if (!select) return;
      select.replaceChildren();
      for(let n=1;n<=24;n++) {
        const option=document.createElement("option");
        option.value=String(n);
        option.textContent="مايك "+n;
        select.appendChild(option);
      }
    }
  };
})();
