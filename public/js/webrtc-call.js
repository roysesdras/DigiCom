/**
 * DigiCom Native WebRTC Sovereign Calling Engine (WhatsApp Style P2P)
 * Zero external iframes for 1-on-1 private calls. Direct peer-to-peer audio & video.
 */

(function () {
  'use strict';

  const rtcConfiguration = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:stun3.l.google.com:19302' }
    ],
    iceCandidatePoolSize: 10
  };

  let peerConnection = null;
  let localStream = null;
  let remoteStream = null;
  let currentCall = null; // { targetUserId, targetUserName, callType, isCaller, offer }
  let callTimeoutTimer = null;
  let callDurationTimer = null;
  let callDurationSeconds = 0;
  let pendingIceCandidates = [];

  let isMicMuted = false;
  let isCameraOff = false;
  let isSpeakerOn = false;
  let currentFacingMode = 'user'; // 'user' or 'environment'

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
        if (!audioCtx) return;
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
          gain.gain.linearRampToValueAtTime(0.15, now + 0.04);
          gain.gain.setValueAtTime(0.15, now + 0.75);
          gain.gain.linearRampToValueAtTime(0, now + 0.82);

          gain.gain.setValueAtTime(0, now + 1.0);
          gain.gain.linearRampToValueAtTime(0.15, now + 1.04);
          gain.gain.setValueAtTime(0.15, now + 1.75);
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
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
  }

  function formatCallDuration(seconds) {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
  }

  function startCallTimer() {
    if (callDurationTimer) clearInterval(callDurationTimer);
    callDurationSeconds = 0;
    const timerEl = document.getElementById('active-call-timer');
    if (timerEl) timerEl.textContent = '00:00';

    callDurationTimer = setInterval(() => {
      callDurationSeconds++;
      if (timerEl) timerEl.textContent = formatCallDuration(callDurationSeconds);
    }, 1000);
  }

  function stopCallTimer() {
    if (callDurationTimer) {
      clearInterval(callDurationTimer);
      callDurationTimer = null;
    }
    callDurationSeconds = 0;
  }

  // Bind WebRTC Socket Listeners
  window.bindSocketWebRTC = function (socket) {
    if (!socket) return;
    socket.off('call_incoming').on('call_incoming', handleIncomingCall);
    socket.off('call_accepted').on('call_accepted', handleCallAccepted);
    socket.off('call_rejected').on('call_rejected', handleCallRejected);
    socket.off('call_ended').on('call_ended', handleRemoteCallEnded);
    socket.off('ice_candidate').on('ice_candidate', handleRemoteIceCandidate);
    console.log('[+] Native WhatsApp-style WebRTC signaling handlers bound.');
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
      offer: data.offer || null
    });
  };

  // Create Native RTCPeerConnection
  function createPeerConnection() {
    if (peerConnection) {
      try { peerConnection.close(); } catch (e) {}
      peerConnection = null;
    }

    peerConnection = new RTCPeerConnection(rtcConfiguration);
    pendingIceCandidates = [];

    peerConnection.onicecandidate = (event) => {
      if (event.candidate && currentCall && window.socket) {
        window.socket.emit('ice_candidate', {
          targetUserId: currentCall.targetUserId,
          candidate: event.candidate
        });
      }
    };

    peerConnection.ontrack = (event) => {
      console.log('[+] Remote media track received:', event.track.kind);
      if (event.streams && event.streams[0]) {
        remoteStream = event.streams[0];
        attachRemoteStream(remoteStream);
      }
    };

    peerConnection.onconnectionstatechange = () => {
      if (!peerConnection) return;
      const state = peerConnection.connectionState;
      console.log('[*] WebRTC connection state changed to:', state);

      const timerEl = document.getElementById('active-call-timer');
      if (state === 'connected') {
        stopRingtone();
        if (callTimeoutTimer) {
          clearTimeout(callTimeoutTimer);
          callTimeoutTimer = null;
        }
        startCallTimer();
      } else if (state === 'disconnected') {
        if (timerEl) timerEl.textContent = 'Reconnexion...';
      } else if (state === 'failed') {
        alert('La connexion a échoué en raison d\'un problème réseau.');
        endCall();
      } else if (state === 'closed') {
        cleanupCall();
      }
    };

    peerConnection.oniceconnectionstatechange = () => {
      if (!peerConnection) return;
      const iceState = peerConnection.iceConnectionState;
      console.log('[*] WebRTC ICE state changed to:', iceState);
      if (iceState === 'connected' || iceState === 'completed') {
        stopRingtone();
        if (callTimeoutTimer) {
          clearTimeout(callTimeoutTimer);
          callTimeoutTimer = null;
        }
        if (!callDurationTimer) {
          startCallTimer();
        }
      }
    };

    return peerConnection;
  }

  function attachRemoteStream(stream) {
    const remoteAudioEl = document.getElementById('remote-audio');
    const remoteVideoEl = document.getElementById('remote-video');

    if (remoteAudioEl) {
      remoteAudioEl.srcObject = stream;
      remoteAudioEl.play().catch(e => console.warn('[-] Autoplay audio notice:', e));
    }
    if (remoteVideoEl && currentCall && currentCall.callType === 'video') {
      remoteVideoEl.srcObject = stream;
      remoteVideoEl.play().catch(e => console.warn('[-] Autoplay video notice:', e));
    }
  }

  async function getLocalMediaStream(callType) {
    const isVideo = (callType === 'video');
    const constraints = {
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      },
      video: isVideo ? {
        facingMode: currentFacingMode,
        width: { ideal: 1280, max: 1920 },
        height: { ideal: 720, max: 1080 }
      } : false
    };

    try {
      localStream = await navigator.mediaDevices.getUserMedia(constraints);
      window.localMediaStream = localStream;

      const localVideoEl = document.getElementById('local-video');
      if (localVideoEl && isVideo) {
        localVideoEl.srcObject = localStream;
        localVideoEl.play().catch(e => console.warn('[-] Autoplay local video notice:', e));
      }
      return localStream;
    } catch (err) {
      console.error('[-] Error accessing microphone/camera:', err);
      throw err;
    }
  }

  async function initiateCall(targetUser, callType) {
    if (currentCall) {
      alert('Un appel est déjà en cours.');
      return;
    }

    if (!window.socket || !window.socket.connected) {
      alert('Connexion au serveur en cours... Veuillez patienter un instant.');
      return;
    }

    const targetUserId = targetUser.id;
    const targetUserName = targetUser.display_name || targetUser.username;
    const targetAvatar = targetUser.avatar_url || targetUser.avatarUrl || null;

    currentCall = {
      targetUserId,
      targetUserName,
      targetAvatar,
      callType,
      isCaller: true
    };

    try {
      await getLocalMediaStream(callType);
    } catch (err) {
      alert('Impossible d\'accéder à votre micro ou caméra. Veuillez autoriser les permissions dans votre navigateur.');
      cleanupCall();
      return;
    }

    showActiveCallUI(targetUserName, 'Sonnerie en cours...', targetAvatar, callType);
    playRingtone();

    createPeerConnection();
    localStream.getTracks().forEach(track => {
      peerConnection.addTrack(track, localStream);
    });

    try {
      const offer = await peerConnection.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: (callType === 'video')
      });
      await peerConnection.setLocalDescription(offer);

      window.socket.emit('call_user', {
        targetUserId,
        callType,
        offer
      });
    } catch (err) {
      console.error('[-] Error creating WebRTC offer:', err);
      alert('Erreur lors de l\'initialisation de l\'appel.');
      cleanupCall();
      return;
    }

    // 35s timeout if no answer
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
        endCall();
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

    currentCall = {
      targetUserId: data.callerId,
      targetUserName: data.callerName || 'Correspondant',
      targetAvatar: data.callerAvatar || null,
      callType: data.callType || 'audio',
      offer: data.offer || null,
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
    if (callTimeoutTimer) clearTimeout(callTimeoutTimer);
    stopRingtone();

    const incomingModal = document.getElementById('call-incoming-modal');
    if (incomingModal) incomingModal.style.display = 'none';

    try {
      await getLocalMediaStream(currentCall.callType);
    } catch (err) {
      alert('Impossible d\'accéder à votre micro ou caméra pour répondre.');
      rejectCall();
      return;
    }

    showActiveCallUI(
      currentCall.targetUserName,
      'Connexion en cours...',
      currentCall.targetAvatar,
      currentCall.callType
    );

    createPeerConnection();
    localStream.getTracks().forEach(track => {
      peerConnection.addTrack(track, localStream);
    });

    try {
      if (currentCall.offer) {
        await peerConnection.setRemoteDescription(new RTCSessionDescription(currentCall.offer));
        // Flush pending ICE candidates
        while (pendingIceCandidates.length > 0) {
          const cand = pendingIceCandidates.shift();
          await peerConnection.addIceCandidate(new RTCIceCandidate(cand));
        }

        const answer = await peerConnection.createAnswer();
        await peerConnection.setLocalDescription(answer);

        window.socket.emit('call_accepted', {
          targetUserId: currentCall.targetUserId,
          answer
        });
      }
    } catch (err) {
      console.error('[-] Error setting remote description / answer:', err);
      alert('Erreur technique lors de la connexion de l\'appel.');
      endCall();
    }
  }

  async function handleCallAccepted(data) {
    if (!currentCall) return;
    if (callTimeoutTimer) clearTimeout(callTimeoutTimer);
    stopRingtone();

    const timerEl = document.getElementById('active-call-timer');
    if (timerEl) timerEl.textContent = 'Connexion...';

    if (data && data.answer && peerConnection) {
      try {
        await peerConnection.setRemoteDescription(new RTCSessionDescription(data.answer));
        // Flush pending ICE candidates
        while (pendingIceCandidates.length > 0) {
          const cand = pendingIceCandidates.shift();
          await peerConnection.addIceCandidate(new RTCIceCandidate(cand));
        }
      } catch (err) {
        console.error('[-] Error applying answer from remote peer:', err);
      }
    }
  }

  async function handleRemoteIceCandidate(data) {
    if (data && data.candidate) {
      if (peerConnection && peerConnection.remoteDescription && peerConnection.remoteDescription.type) {
        try {
          await peerConnection.addIceCandidate(new RTCIceCandidate(data.candidate));
        } catch (err) {
          console.warn('[-] Error adding ICE candidate:', err);
        }
      } else {
        pendingIceCandidates.push(data.candidate);
      }
    }
  }

  function handleCallRejected(data) {
    if (callTimeoutTimer) clearTimeout(callTimeoutTimer);
    stopRingtone();
    playHangupTone();
    const reason = data && data.reason ? data.reason : 'Correspondant indisponible';
    const timerEl = document.getElementById('active-call-timer');
    if (timerEl) timerEl.textContent = reason;
    setTimeout(() => { cleanupCall(); }, 1800);
  }

  function handleRemoteCallEnded() {
    if (callTimeoutTimer) clearTimeout(callTimeoutTimer);
    stopRingtone();
    playHangupTone();
    const timerEl = document.getElementById('active-call-timer');
    if (timerEl) timerEl.textContent = 'Appel terminé';
    setTimeout(() => { cleanupCall(); }, 1200);
  }

  function rejectCall() {
    if (currentCall && window.socket) {
      window.socket.emit('call_rejected', {
        targetUserId: currentCall.targetUserId,
        reason: 'Refusé'
      });
    }
    stopRingtone();
    cleanupCall();
  }

  function endCall() {
    if (currentCall && window.socket) {
      window.socket.emit('call_ended', {
        targetUserId: currentCall.targetUserId
      });
    }
    playHangupTone();
    const timerEl = document.getElementById('active-call-timer');
    if (timerEl) timerEl.textContent = 'Appel terminé';
    setTimeout(() => { cleanupCall(); }, 500);
  }

  function toggleMuteMic() {
    if (!localStream) return;
    const audioTrack = localStream.getAudioTracks()[0];
    if (audioTrack) {
      isMicMuted = !isMicMuted;
      audioTrack.enabled = !isMicMuted;

      const btn = document.getElementById('btn-toggle-mic');
      const iconOn = document.getElementById('icon-mic-on');
      const iconOff = document.getElementById('icon-mic-off');

      if (btn) btn.classList.toggle('is-active-off', isMicMuted);
      if (iconOn) iconOn.style.display = isMicMuted ? 'none' : 'block';
      if (iconOff) iconOff.style.display = isMicMuted ? 'block' : 'none';
    }
  }

  function toggleCamera() {
    if (!localStream) return;
    const videoTrack = localStream.getVideoTracks()[0];
    if (videoTrack) {
      isCameraOff = !isCameraOff;
      videoTrack.enabled = !isCameraOff;

      const btn = document.getElementById('btn-toggle-video');
      const iconOn = document.getElementById('icon-cam-on');
      const iconOff = document.getElementById('icon-cam-off');
      const localVideo = document.getElementById('local-video');

      if (btn) btn.classList.toggle('is-active-off', isCameraOff);
      if (iconOn) iconOn.style.display = isCameraOff ? 'none' : 'block';
      if (iconOff) iconOff.style.display = isCameraOff ? 'block' : 'none';
      if (localVideo) localVideo.style.opacity = isCameraOff ? '0' : '1';
    }
  }

  async function switchCamera() {
    if (!localStream || !peerConnection) return;
    currentFacingMode = (currentFacingMode === 'user') ? 'environment' : 'user';

    try {
      const newStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: currentFacingMode, width: { ideal: 1280 }, height: { ideal: 720 } }
      });
      const newVideoTrack = newStream.getVideoTracks()[0];

      const oldVideoTrack = localStream.getVideoTracks()[0];
      if (oldVideoTrack) {
        localStream.removeTrack(oldVideoTrack);
        oldVideoTrack.stop();
      }
      localStream.addTrack(newVideoTrack);

      const localVideoEl = document.getElementById('local-video');
      if (localVideoEl) localVideoEl.srcObject = localStream;

      const senders = peerConnection.getSenders();
      const videoSender = senders.find(s => s.track && s.track.kind === 'video');
      if (videoSender) {
        videoSender.replaceTrack(newVideoTrack);
      }
    } catch (err) {
      console.warn('[-] Unable to flip camera:', err);
    }
  }

  function toggleSpeaker() {
    const remoteAudio = document.getElementById('remote-audio');
    isSpeakerOn = !isSpeakerOn;
    const btn = document.getElementById('btn-toggle-speaker');
    if (btn) btn.classList.toggle('is-active-off', isSpeakerOn);

    if (remoteAudio && typeof remoteAudio.setSinkId === 'function') {
      navigator.mediaDevices.enumerateDevices().then(devices => {
        const audioOutputs = devices.filter(d => d.kind === 'audiooutput');
        if (audioOutputs.length > 1) {
          const targetDevice = isSpeakerOn ? audioOutputs[audioOutputs.length - 1] : audioOutputs[0];
          remoteAudio.setSinkId(targetDevice.deviceId).catch(() => {});
        }
      }).catch(() => {});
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

  function showActiveCallUI(userName, statusText, avatarUrl, callType) {
    const incomingModal = document.getElementById('call-incoming-modal');
    const activeModal = document.getElementById('active-call-modal');
    const nameEl = document.getElementById('active-call-name');
    const timerEl = document.getElementById('active-call-timer');
    const avatarEl = document.getElementById('active-call-avatar');
    const audioStage = document.getElementById('call-audio-stage');
    const videoStage = document.getElementById('call-video-stage');
    const btnSwitchCam = document.getElementById('btn-switch-cam');
    const btnToggleVideo = document.getElementById('btn-toggle-video');

    if (incomingModal) incomingModal.style.display = 'none';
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

    if (callType === 'video') {
      if (audioStage) audioStage.style.display = 'none';
      if (videoStage) videoStage.style.display = 'block';
      if (btnToggleVideo) btnToggleVideo.style.display = 'flex';

      const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
      if (btnSwitchCam) btnSwitchCam.style.display = isMobile ? 'flex' : 'none';
    } else {
      if (audioStage) audioStage.style.display = 'flex';
      if (videoStage) videoStage.style.display = 'none';
      if (btnSwitchCam) btnSwitchCam.style.display = 'none';
    }

    // Reset buttons state
    isMicMuted = false;
    isCameraOff = false;
    isSpeakerOn = false;

    const micBtn = document.getElementById('btn-toggle-mic');
    if (micBtn) micBtn.classList.remove('is-active-off');
    const micOn = document.getElementById('icon-mic-on');
    const micOff = document.getElementById('icon-mic-off');
    if (micOn) micOn.style.display = 'block';
    if (micOff) micOff.style.display = 'none';

    const camBtn = document.getElementById('btn-toggle-video');
    if (camBtn) camBtn.classList.remove('is-active-off');
    const camOn = document.getElementById('icon-cam-on');
    const camOff = document.getElementById('icon-cam-off');
    if (camOn) camOn.style.display = 'block';
    if (camOff) camOff.style.display = 'none';
  }

  function cleanupCall() {
    if (callTimeoutTimer) {
      clearTimeout(callTimeoutTimer);
      callTimeoutTimer = null;
    }
    stopCallTimer();
    stopRingtone();

    if (localStream) {
      try {
        localStream.getTracks().forEach(t => {
          try { t.enabled = false; } catch (e) {}
          try { t.stop(); } catch (e) {}
        });
      } catch (e) {}
      localStream = null;
      window.localMediaStream = null;
    }

    if (peerConnection) {
      try {
        peerConnection.close();
      } catch (e) {}
      peerConnection = null;
    }

    const remoteAudio = document.getElementById('remote-audio');
    if (remoteAudio) remoteAudio.srcObject = null;
    const remoteVideo = document.getElementById('remote-video');
    if (remoteVideo) remoteVideo.srcObject = null;
    const localVideo = document.getElementById('local-video');
    if (localVideo) localVideo.srcObject = null;

    currentCall = null;
    pendingIceCandidates = [];

    const incomingModal = document.getElementById('call-incoming-modal');
    const activeModal = document.getElementById('active-call-modal');
    if (incomingModal) incomingModal.style.display = 'none';
    if (activeModal) activeModal.style.display = 'none';
  }

  // Preserve Salon Jitsi Call helper for collective group meetings
  window.startJitsiCall = async function (roomName, callType) {
    const incomingModal = document.getElementById('call-incoming-modal');
    const activeModal = document.getElementById('active-call-modal');
    const container = document.getElementById('jitsi-container');
    const audioStage = document.getElementById('call-audio-stage');
    const videoStage = document.getElementById('call-video-stage');

    if (incomingModal) incomingModal.style.display = 'none';
    if (activeModal) activeModal.style.display = 'flex';
    if (audioStage) audioStage.style.display = 'none';
    if (videoStage) videoStage.style.display = 'none';
    if (container) {
      container.style.display = 'block';
      container.innerHTML = '<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;color:#94a3b8;font-size:0.95rem;gap:12px;"><div class="inline-spinner" style="width:28px;height:28px;border:3px solid rgba(16,185,129,0.2);border-top-color:#10b981;border-radius:50%;animation:spin 0.8s linear infinite;"></div><span>Connexion à la réunion de salon...</span></div>';
    }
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
    const btnEnd = document.getElementById('btn-end-call');
    const btnToggleMic = document.getElementById('btn-toggle-mic');
    const btnToggleVideo = document.getElementById('btn-toggle-video');
    const btnSwitchCam = document.getElementById('btn-switch-cam');
    const btnToggleSpeaker = document.getElementById('btn-toggle-speaker');
    const btnStartAudio = document.getElementById('btn-start-audio-call');
    const btnStartVideo = document.getElementById('btn-start-video-call');

    bindFastTap(btnAccept, acceptCall);
    bindFastTap(btnReject, rejectCall);
    bindFastTap(btnEnd, endCall);
    bindFastTap(btnToggleMic, toggleMuteMic);
    bindFastTap(btnToggleVideo, toggleCamera);
    bindFastTap(btnSwitchCam, switchCamera);
    bindFastTap(btnToggleSpeaker, toggleSpeaker);

    if (btnStartAudio) btnStartAudio.onclick = window.startAudioCall;
    if (btnStartVideo) btnStartVideo.onclick = window.startVideoCall;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupUIListeners);
  } else {
    setupUIListeners();
  }

})();
