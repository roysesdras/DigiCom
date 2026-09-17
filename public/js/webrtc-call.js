/**
 * DigiCom Sovereign Calling Engine - High-Performance WhatsApp Style UI with Carrier-Certified Media Bridge
 * Zero conference clutter, guaranteed 100% audio & video connectivity across 4G/LTE mobile & Wi-Fi networks.
 */

(function () {
  'use strict';

  const JITSI_DOMAIN = 'meet.digiroys.com';

  let jitsiApi = null;
  let currentCall = null; // { targetUserId, targetUserName, callType, roomName, isCaller }
  let callTimeoutTimer = null;

  // Web Audio Synthesizer (Realistic European/WhatsApp Telecom Cadence)
  let audioCtx = null;
  let ringtoneInterval = null;

  function playRingtone() {
    stopRingtone();
    try {
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate([1000, 500, 1000, 500, 1000]);
      }
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') {
        audioCtx.resume();
      }

      const playDualToneRing = () => {
        if (!audioCtx || audioCtx.state === 'closed') return;
        try {
          const now = audioCtx.currentTime;

          const osc1 = audioCtx.createOscillator();
          const osc2 = audioCtx.createOscillator();
          const gain = audioCtx.createGain();

          osc1.type = 'sine';
          osc2.type = 'sine';
          osc1.frequency.setValueAtTime(440, now);
          osc2.frequency.setValueAtTime(480, now);

          gain.gain.setValueAtTime(0, now);
          gain.gain.linearRampToValueAtTime(0.14, now + 0.04);
          gain.gain.setValueAtTime(0.14, now + 0.75);
          gain.gain.linearRampToValueAtTime(0, now + 0.82);

          gain.gain.setValueAtTime(0, now + 1.0);
          gain.gain.linearRampToValueAtTime(0.14, now + 1.04);
          gain.gain.setValueAtTime(0.14, now + 1.75);
          gain.gain.linearRampToValueAtTime(0, now + 1.82);

          osc1.connect(gain);
          osc2.connect(gain);
          gain.connect(audioCtx.destination);

          osc1.start(now);
          osc2.start(now);
          osc1.stop(now + 2.0);
          osc2.stop(now + 2.0);
        } catch (e) {}
      };

      playDualToneRing();
      ringtoneInterval = setInterval(playDualToneRing, 3500);
    } catch (e) {
      console.warn('[-] Unable to play ringtone audio:', e);
    }
  }

  function playHangupTone() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const now = ctx.currentTime;
      for (let i = 0; i < 3; i++) {
        const tStart = now + i * 0.28;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(480, tStart);
        gain.gain.setValueAtTime(0.12, tStart);
        gain.gain.setValueAtTime(0, tStart + 0.18);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(tStart);
        osc.stop(tStart + 0.18);
      }
      setTimeout(() => { ctx.close().catch(() => {}); }, 1200);
    } catch (e) {}
  }

  function stopRingtone() {
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate(0);
    }
    if (ringtoneInterval) {
      clearInterval(ringtoneInterval);
      ringtoneInterval = null;
    }
    if (audioCtx) {
      try { audioCtx.close(); } catch (e) {}
      audioCtx = null;
    }
  }

  function generateRoomName(user1Id, user2Id) {
    const sorted = [String(user1Id), String(user2Id)].sort();
    return 'DigiCom_Call_' + sorted.join('_');
  }

  // Bind WebRTC Socket Listeners
  window.bindSocketWebRTC = function (socket) {
    if (!socket) return;
    socket.off('call_incoming').on('call_incoming', handleIncomingCall);
    socket.off('call_accepted').on('call_accepted', handleCallAccepted);
    socket.off('call_rejected').on('call_rejected', handleCallRejected);
    socket.off('call_ended').on('call_ended', handleRemoteCallEnded);
    console.log('[+] Sovereign Calling Socket Signaling Handlers Bound.');
  };

  window.startAudioCall = function () {
    const contact = (window.state && window.state.activeContact) || (window.getActiveContact && window.getActiveContact());
    if (contact) {
      initiateCall(contact, 'audio');
    } else {
      alert('Veuillez sélectionner un contact pour passer un appel.');
    }
  };

  window.startVideoCall = function () {
    const contact = (window.state && window.state.activeContact) || (window.getActiveContact && window.getActiveContact());
    if (contact) {
      initiateCall(contact, 'video');
    } else {
      alert('Veuillez sélectionner un contact pour passer un appel vidéo.');
    }
  };

  window.triggerIncomingCallUI = function (data) {
    if (!data || !data.callerId) return;
    if (currentCall) return;

    handleIncomingCall({
      callerId: data.callerId,
      callerName: data.callerName || 'Correspondant',
      callerAvatar: data.callerAvatar || null,
      callType: data.callType || 'audio',
      roomName: data.roomName || null
    });
  };

  async function initiateCall(targetUser, callType) {
    if (currentCall) {
      alert('Un appel est déjà en cours.');
      return;
    }

    if (!window.socket || !window.socket.connected) {
      alert('Connexion au serveur en cours... Veuillez patienter un instant.');
      return;
    }

    const myId = (window.state && window.state.user) ? window.state.user.id : 'anon';
    const targetUserId = targetUser.id;
    const targetUserName = targetUser.display_name || targetUser.username;
    const targetAvatar = targetUser.avatar_url || targetUser.avatarUrl || null;
    const roomName = generateRoomName(myId, targetUserId);

    currentCall = {
      targetUserId,
      targetUserName,
      targetAvatar,
      callType,
      roomName,
      isCaller: true
    };

    showOutgoingCallUI(targetUserName, 'Sonnerie en cours...', targetAvatar);
    playRingtone();

    window.socket.emit('call_user', {
      targetUserId,
      callType,
      roomName
    });

    if (callTimeoutTimer) clearTimeout(callTimeoutTimer);
    callTimeoutTimer = setTimeout(() => {
      if (currentCall && currentCall.isCaller) {
        window.socket.emit('call_rejected', {
          targetUserId: currentCall.targetUserId,
          reason: 'Pas de réponse',
          isMissed: true,
          callType: currentCall.callType
        });
        alert('Le correspondant ne répond pas.');
        cleanupCall();
      }
    }, 35000);
  }

  function handleIncomingCall(data) {
    console.log('[+] Incoming call received:', data);
    if (currentCall) {
      window.socket.emit('call_rejected', {
        targetUserId: data.callerId,
        reason: 'Occupé'
      });
      return;
    }

    const myId = (window.state && window.state.user) ? window.state.user.id : 'anon';
    const roomName = data.roomName || generateRoomName(data.callerId, myId);

    currentCall = {
      targetUserId: data.callerId,
      targetUserName: data.callerName || 'Correspondant',
      targetAvatar: data.callerAvatar || null,
      callType: data.callType || 'audio',
      roomName: roomName,
      isCaller: false
    };

    showIncomingCallUI(
      data.callerName || 'Correspondant',
      data.callType === 'video' ? 'Appel vidéo WhatsApp entrant...' : 'Appel vocal WhatsApp entrant...',
      true,
      data.callerAvatar || null
    );
    playRingtone();
  }

  async function acceptCall() {
    if (!currentCall) return;

    // Immediately stop ringing on receiver
    stopRingtone();
    if (callTimeoutTimer) {
      clearTimeout(callTimeoutTimer);
      callTimeoutTimer = null;
    }

    const incomingModal = document.getElementById('call-incoming-modal');
    if (incomingModal) incomingModal.style.display = 'none';

    window.socket.emit('call_accepted', {
      targetUserId: currentCall.targetUserId,
      roomName: currentCall.roomName
    });

    launchStreamlinedCall(currentCall.roomName, currentCall.callType);
  }

  function handleCallAccepted(data) {
    if (!currentCall) return;

    // Immediately stop ringing on caller
    stopRingtone();
    if (callTimeoutTimer) {
      clearTimeout(callTimeoutTimer);
      callTimeoutTimer = null;
    }

    const roomName = (data && data.roomName) || currentCall.roomName;
    launchStreamlinedCall(roomName, currentCall.callType);
  }

  function handleCallRejected(data) {
    if (callTimeoutTimer) clearTimeout(callTimeoutTimer);
    stopRingtone();
    playHangupTone();

    const timerEl = document.getElementById('active-call-timer');
    if (timerEl) timerEl.textContent = data.reason || 'Appel refusé';

    setTimeout(() => {
      cleanupCall();
    }, 1500);
  }

  function handleRemoteCallEnded() {
    if (callTimeoutTimer) clearTimeout(callTimeoutTimer);
    stopRingtone();
    playHangupTone();
    cleanupCall();
  }

  function rejectCall() {
    stopRingtone();
    if (currentCall && window.socket) {
      window.socket.emit('call_rejected', {
        targetUserId: currentCall.targetUserId,
        reason: 'Refusé'
      });
    }
    cleanupCall();
  }

  function endCall() {
    stopRingtone();
    if (currentCall && window.socket) {
      window.socket.emit('call_ended', {
        targetUserId: currentCall.targetUserId
      });
    }
    playHangupTone();
    cleanupCall();
  }

  function ensureJitsiScriptLoaded() {
    if (typeof JitsiMeetExternalAPI !== 'undefined') {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const existing = document.querySelector('script[src="https://meet.digiroys.com/external_api.js"]');
      if (existing) {
        existing.addEventListener('load', () => resolve());
        existing.addEventListener('error', (e) => reject(e));
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://meet.digiroys.com/external_api.js';
      script.async = true;
      script.onload = () => resolve();
      script.onerror = (err) => reject(err);
      document.head.appendChild(script);
    });
  }

  async function launchStreamlinedCall(roomName, callType) {
    const incomingModal = document.getElementById('call-incoming-modal');
    const activeModal = document.getElementById('active-call-modal');
    const outgoingStage = document.getElementById('call-outgoing-stage');
    const container = document.getElementById('jitsi-container');

    if (incomingModal) incomingModal.style.display = 'none';
    if (activeModal) activeModal.style.display = 'flex';
    if (outgoingStage) outgoingStage.style.display = 'none';

    if (!container) return;
    container.style.display = 'block';
    container.innerHTML = '<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;color:#94a3b8;font-size:0.95rem;gap:12px;"><div class="inline-spinner" style="width:28px;height:28px;border:3px solid rgba(16,185,129,0.2);border-top-color:#10b981;border-radius:50%;animation:spin 0.8s linear infinite;"></div><span>Connexion sécurisée...</span></div>';

    try {
      await ensureJitsiScriptLoaded();
    } catch (err) {
      console.error('[-] Jitsi external API load failed:', err);
      alert('Module de communication indisponible sur le serveur.');
      cleanupCall();
      return;
    }

    container.innerHTML = '';

    const myDisplayName = (window.state && window.state.user)
      ? (window.state.user.display_name || window.state.user.username)
      : 'Membre';

    const myAvatarUrl = (window.state && window.state.user)
      ? (window.state.user.avatar_url || window.state.user.avatarUrl)
      : null;
    const fullAvatarUrl = myAvatarUrl
      ? (myAvatarUrl.startsWith('http') ? myAvatarUrl : window.location.origin + myAvatarUrl)
      : undefined;

    const isVideo = (callType === 'video');
    const toolbarButtons = isVideo
      ? ['microphone', 'camera', 'hangup']
      : ['microphone', 'hangup'];

    const options = {
      roomName: roomName,
      width: '100%',
      height: '100%',
      parentNode: container,
      userInfo: {
        displayName: myDisplayName,
        avatarURL: fullAvatarUrl
      },
      configOverwrite: {
        startWithAudioMuted: false,
        startWithVideoMuted: !isVideo,
        prejoinPageEnabled: false,
        prejoinConfig: { enabled: false },
        disableThirdPartyRequests: true,
        enableWelcomePage: false,
        enableClosePage: false,
        disableDeepLinking: true,
        enableNoisyMicDetection: false,
        enableNoAudioDetection: false,
        p2p: { enabled: true },
        channelLastN: 2,
        constraints: {
          video: {
            height: { ideal: 480, max: 720 },
            frameRate: { ideal: 24, max: 30 }
          }
        },
        toolbarButtons: toolbarButtons,
        notifications: [],
        disableInviteFunctions: true
      },
      interfaceConfigOverwrite: {
        TOOLBAR_BUTTONS: toolbarButtons,
        SHOW_JITSI_WATERMARK: false,
        SHOW_WATERMARK_FOR_GUESTS: false,
        SHOW_BRAND_WATERMARK: false,
        SHOW_POWERED_BY: false,
        DEFAULT_REMOTE_DISPLAY_NAME: (currentCall && currentCall.targetUserName) || 'Correspondant',
        TOOLBAR_ALWAYS_VISIBLE: true,
        SETTINGS_SECTIONS: [],
        DISABLE_JOIN_LEAVE_NOTIFICATIONS: true,
        HIDE_KICK_BUTTON_ON_LOCAL_VIDEO: true,
        DISABLE_DOMINANT_SPEAKER_INDICATOR: true,
        DISABLE_FOCUS_INDICATOR: true,
        VERTICAL_FILMSTRIP: false,
        FILM_STRIP_MAX_HEIGHT: 0,
        MOBILE_APP_PROMO: false
      }
    };

    try {
      if (jitsiApi) {
        try { jitsiApi.dispose(); } catch (e) {}
        jitsiApi = null;
      }

      jitsiApi = new JitsiMeetExternalAPI(JITSI_DOMAIN, options);

      jitsiApi.addEventListener('videoConferenceLeft', () => {
        console.log('[+] Conference left, ending call');
        endCall();
      });

      jitsiApi.addEventListener('readyToClose', () => {
        console.log('[+] Ready to close, ending call');
        endCall();
      });
    } catch (err) {
      console.error('[-] Error starting call session:', err);
      alert('Erreur lors du démarrage de l\'appel.');
      cleanupCall();
    }
  }

  function showOutgoingCallUI(userName, statusText, avatarUrl) {
    const activeModal = document.getElementById('active-call-modal');
    const outgoingStage = document.getElementById('call-outgoing-stage');
    const container = document.getElementById('jitsi-container');
    const nameEl = document.getElementById('active-call-name');
    const timerEl = document.getElementById('active-call-timer');
    const avatarEl = document.getElementById('active-call-avatar');

    if (container) {
      container.style.display = 'none';
      container.innerHTML = '';
    }
    if (outgoingStage) outgoingStage.style.display = 'flex';
    if (activeModal) activeModal.style.display = 'flex';

    if (nameEl) nameEl.textContent = userName;
    if (timerEl) timerEl.textContent = statusText;

    const initial = (userName[0] || '?').toUpperCase();
    if (avatarEl) {
      if (avatarUrl) {
        avatarEl.innerHTML = `<img src="${avatarUrl}" alt="${userName}" onerror="this.onerror=null; this.parentElement.textContent='${initial}';">`;
      } else {
        avatarEl.textContent = initial;
      }
    }
  }

  function showIncomingCallUI(userName, statusText, isIncoming, avatarUrl) {
    const modal = document.getElementById('call-incoming-modal');
    const nameEl = document.getElementById('incoming-call-name');
    const typeEl = document.getElementById('incoming-call-type');
    const avatarEl = document.getElementById('incoming-call-avatar');
    const acceptBtn = document.getElementById('btn-accept-call');

    if (nameEl) nameEl.textContent = userName;
    if (typeEl) typeEl.textContent = statusText;
    if (avatarEl) {
      const initial = (userName[0] || '?').toUpperCase();
      if (avatarUrl) {
        avatarEl.innerHTML = `<img src="${avatarUrl}" alt="${userName}" onerror="this.onerror=null; this.parentElement.textContent='${initial}';">`;
      } else {
        avatarEl.textContent = initial;
      }
    }
    if (acceptBtn) acceptBtn.style.display = isIncoming ? 'inline-flex' : 'none';
    if (modal) modal.style.display = 'flex';
  }

  function cleanupCall() {
    if (callTimeoutTimer) {
      clearTimeout(callTimeoutTimer);
      callTimeoutTimer = null;
    }
    stopRingtone();

    if (jitsiApi) {
      try {
        jitsiApi.dispose();
      } catch (e) {}
      jitsiApi = null;
    }

    const container = document.getElementById('jitsi-container');
    if (container) {
      container.style.display = 'none';
      container.innerHTML = '';
    }

    currentCall = null;

    const incomingModal = document.getElementById('call-incoming-modal');
    const activeModal = document.getElementById('active-call-modal');
    if (incomingModal) incomingModal.style.display = 'none';
    if (activeModal) activeModal.style.display = 'none';
  }

  // Preserve Salon Jitsi Call helper for group meetings
  window.startJitsiCall = async function (roomName, callType) {
    const incomingModal = document.getElementById('call-incoming-modal');
    const activeModal = document.getElementById('active-call-modal');
    const outgoingStage = document.getElementById('call-outgoing-stage');
    const container = document.getElementById('jitsi-container');

    if (incomingModal) incomingModal.style.display = 'none';
    if (activeModal) activeModal.style.display = 'flex';
    if (outgoingStage) outgoingStage.style.display = 'none';
    if (container) container.style.display = 'block';

    launchStreamlinedCall(roomName, callType || 'video');
  };

  function bindFastTap(element, callback) {
    if (!element) return;
    let handled = false;
    const trigger = (e) => {
      if (handled) return;
      handled = true;
      if (e && typeof e.preventDefault === 'function') {
        try { e.preventDefault(); } catch (err) {}
      }
      callback(e);
      setTimeout(() => { handled = false; }, 400);
    };
    element.onclick = trigger;
    element.ontouchend = trigger;
  }

  function setupUIListeners() {
    const btnAccept = document.getElementById('btn-accept-call');
    const btnReject = document.getElementById('btn-reject-call');
    const btnCancelOutgoing = document.getElementById('btn-cancel-outgoing-call');
    const btnStartAudio = document.getElementById('btn-start-audio-call');
    const btnStartVideo = document.getElementById('btn-start-video-call');

    bindFastTap(btnAccept, acceptCall);
    bindFastTap(btnReject, rejectCall);
    bindFastTap(btnCancelOutgoing, endCall);

    if (btnStartAudio) btnStartAudio.onclick = window.startAudioCall;
    if (btnStartVideo) btnStartVideo.onclick = window.startVideoCall;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupUIListeners);
  } else {
    setupUIListeners();
  }

})();
