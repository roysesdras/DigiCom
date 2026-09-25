/**
 * DigiCom WebRTC Pure P2P Engine (Haute Fiabilite 4G/LTE Mobile & WiFi)
 * Architecture standard P2P native relayee par serveur Coturn STUN/TURN/TURNS.
 * Elimination de toute dependance tierce (zero SFU, zero lag, debit direct).
 */

(function () {
  'use strict';

  let peerConnection = null;
  let localStream = null;
  let remoteStream = null;
  let currentCall = null; // { targetUserId, targetUserName, targetAvatar, isCaller, offer }
  let queuedIceCandidates = [];
  let isCallConnecting = false;

  let callTimeoutTimer = null;
  let callDurationTimer = null;
  let callDurationSeconds = 0;
  let statsInterval = null;

  let isMicMuted = false;
  let isSpeakerOn = false;

  const rtcConfiguration = {
    iceServers: [
      {
        urls: [
          'stun:chat.digiroys.com:3478',
          'stun:stun.l.google.com:19302'
        ]
      }
    ],
    iceTransportPolicy: 'all',
    iceCandidatePoolSize: 4
  };

  let cachedIceServers = null;
  let cachedIceServersTime = 0;

  async function getFetchIceServers() {
    const now = Date.now();
    if (cachedIceServers && (now - cachedIceServersTime < 12 * 3600 * 1000)) {
      return cachedIceServers;
    }
    try {
      const fetchFn = window.authFetch || fetch;
      const res = await fetchFn('/api/webrtc/ice-servers');
      const data = await res.json();
      if (data && data.success && data.iceServers) {
        cachedIceServers = data.iceServers;
        cachedIceServersTime = now;
        return cachedIceServers;
      }
    } catch (e) {
      console.warn('[-] Fallback STUN/TURN servers used:', e);
    }
    return rtcConfiguration.iceServers;
  }

  // Synthetiseur Audio Web (Tonalite telecom WhatsApp)
  let audioCtx = null;
  let ringtoneInterval = null;

  function playRingtone() {
    stopRingtone();
    try {
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        try { navigator.vibrate([1000, 500, 1000, 500, 1000]); } catch (e) {}
      }
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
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
      console.warn('[-] Impossible de jouer la tonalite:', e);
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
      try { navigator.vibrate(0); } catch (e) {}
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

  function updateDiagnosticHUD(netText, netColor, packText, audioText, audioColor) {
    const netEl = document.getElementById('diag-network-type');
    const packEl = document.getElementById('diag-packets');
    const audioEl = document.getElementById('diag-audio-status');

    if (netEl && netText) {
      netEl.textContent = netText;
      if (netColor) netEl.style.color = netColor;
    }
    if (packEl && packText) {
      packEl.textContent = packText;
    }
    if (audioEl && audioText) {
      audioEl.textContent = audioText;
      if (audioColor) audioEl.style.color = audioColor;
    }
  }

  function startStatsPoller() {
    if (statsInterval) clearInterval(statsInterval);
    updateDiagnosticHUD('Recherche ICE...', '#38bdf8', 'Initialisation...', 'Attente...', '#facc15');

    statsInterval = setInterval(async () => {
      if (!peerConnection) return;
      try {
        const stats = await peerConnection.getStats();
        let activePair = null;
        let localCandidate = null;
        let remoteCandidate = null;
        let bytesSent = 0;
        let bytesReceived = 0;

        stats.forEach((report) => {
          if (report.type === 'transport' && report.selectedCandidatePairId) {
            activePair = stats.get(report.selectedCandidatePairId);
          } else if (report.type === 'candidate-pair' && (report.selected || report.nominated || report.state === 'succeeded')) {
            activePair = report;
          }

          if (report.type === 'outbound-rtp' && report.kind === 'audio') {
            bytesSent = report.bytesSent || 0;
          }
          if (report.type === 'inbound-rtp' && report.kind === 'audio') {
            bytesReceived = report.bytesReceived || 0;
          }
        });

        if (activePair) {
          localCandidate = stats.get(activePair.localCandidateId);
          remoteCandidate = stats.get(activePair.remoteCandidateId);

          const localType = localCandidate ? localCandidate.candidateType : '';
          const remoteType = remoteCandidate ? remoteCandidate.candidateType : '';
          const isRelayed = localType === 'relay' || remoteType === 'relay';

          const netText = isRelayed ? 'Relais Coturn (4G/LTE)' : 'P2P Direct';
          const netColor = '#4ade80';

          const packText = `${Math.round(bytesReceived / 1024)} ko / ${Math.round(bytesSent / 1024)} ko`;
          const audioText = (bytesReceived > 0) ? 'Audio bidirectionnel actif' : 'En attente audio distant...';
          const audioColor = (bytesReceived > 0) ? '#4ade80' : '#facc15';

          updateDiagnosticHUD(netText, netColor, packText, audioText, audioColor);
        }
      } catch (e) {
        console.warn('[-] Erreur diagnostic ICE stats:', e);
      }
    }, 1500);
  }

  function unlockMobileAudio() {
    try {
      const remoteAudio = document.getElementById('remote-audio');
      if (remoteAudio) {
        remoteAudio.src = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
        remoteAudio.play().catch(() => {});
      }
    } catch (e) {}

    try {
      if (!window.callAudioContext || window.callAudioContext.state === 'closed') {
        window.callAudioContext = new (window.AudioContext || window.webkitAudioContext)();
      }
      if (window.callAudioContext.state === 'suspended') {
        window.callAudioContext.resume().catch(() => {});
      }
      const buffer = window.callAudioContext.createBuffer(1, 1, 22050);
      const source = window.callAudioContext.createBufferSource();
      source.buffer = buffer;
      source.connect(window.callAudioContext.destination);
      source.start(0);
    } catch (e) {}
  }

  function formatOpusSdp(sdp) {
    if (!sdp) return sdp;
    return sdp.replace(/a=fmtp:(\d+)\s+(.+)/g, (match, payloadType, params) => {
      if (sdp.includes(`a=rtpmap:${payloadType} opus/48000`)) {
        let newParams = params;
        if (!newParams.includes('useinbandfec=')) newParams += ';useinbandfec=1';
        if (!newParams.includes('usedtx=')) newParams += ';usedtx=1';
        if (!newParams.includes('minptime=')) newParams += ';minptime=10';
        return `a=fmtp:${payloadType} ${newParams}`;
      }
      return match;
    });
  }

  function attachRemoteStream(stream) {
    remoteStream = stream;
    const remoteAudioEl = document.getElementById('remote-audio');
    let webAudioSuccess = false;

    // Détection stricte des navigateurs mobiles (iOS Safari / Chrome Mobile)
    const isMobileDevice = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');

    // 1. Sur Desktop uniquement : Boost via WebAudio API pour éviter le double son
    // Sur Mobile : Bypass de WebAudio car WebKit/Safari bloque createMediaStreamSource sur WebRTC stream
    if (!isMobileDevice) {
      try {
        if (!window.callAudioContext || window.callAudioContext.state === 'closed') {
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          if (AudioCtx) window.callAudioContext = new AudioCtx();
        }
        if (window.callAudioContext) {
          if (window.callAudioContext.state === 'suspended') {
            window.callAudioContext.resume().catch(() => {});
          }
          if (window.callAudioSourceNode) {
            try { window.callAudioSourceNode.disconnect(); } catch (e) {}
            window.callAudioSourceNode = null;
          }
          if (window.callAudioGainNode) {
            try { window.callAudioGainNode.disconnect(); } catch (e) {}
            window.callAudioGainNode = null;
          }
          const source = window.callAudioContext.createMediaStreamSource(stream);
          const gainNode = window.callAudioContext.createGain();
          gainNode.gain.value = isSpeakerOn ? 1.8 : 1.0;
          source.connect(gainNode);
          gainNode.connect(window.callAudioContext.destination);
          window.callAudioSourceNode = source;
          window.callAudioGainNode = gainNode;
          webAudioSuccess = true;
          console.log('[+] [Desktop] Audio dist. connecté sur WebAudio (gain=' + gainNode.gain.value + ')');
        }
      } catch (err) {
        console.warn('[-] [Desktop] Secours WebAudio vers balise audio native:', err);
        webAudioSuccess = false;
      }
    } else {
      console.log('[+] [Mobile] Routage direct via balise <audio> native (bypass WebAudio pour iOS/Android).');
    }

    // 2. Element <audio> : non muté sur Mobile ou si WebAudio n'est pas actif
    if (remoteAudioEl) {
      try {
        if (remoteAudioEl.srcObject !== stream) {
          remoteAudioEl.srcObject = stream;
        }
        remoteAudioEl.muted = isMobileDevice ? false : webAudioSuccess;
        remoteAudioEl.volume = isMobileDevice ? 1.0 : (isSpeakerOn ? 1.0 : 0.65);
        const playPromise = remoteAudioEl.play();
        if (playPromise !== undefined) {
          playPromise.then(() => {
            console.log('[+] Diffusion audio distante active (muted=' + remoteAudioEl.muted + ', mobile=' + isMobileDevice + ').');
          }).catch((e) => {
            console.warn('[-] Reprise audio tactile requise:', e);
            const resumeOnTouch = () => {
              if (window.callAudioContext && window.callAudioContext.state === 'suspended') {
                window.callAudioContext.resume().catch(() => {});
              }
              remoteAudioEl.play().catch(() => {});
              document.removeEventListener('touchstart', resumeOnTouch);
              document.removeEventListener('click', resumeOnTouch);
            };
            document.addEventListener('touchstart', resumeOnTouch, { once: true });
            document.addEventListener('click', resumeOnTouch, { once: true });
          }); 
        }
      } catch (err) {
        console.warn('[-] Erreur attachement element audio:', err);
        if (remoteAudioEl) remoteAudioEl.muted = false;
      }
    }
  }

  async function createPeerConnection(targetUserId) {
    if (peerConnection) {
      try { peerConnection.close(); } catch (e) {}
      peerConnection = null;
    }

    const dynamicIce = await getFetchIceServers();
    const config = { ...rtcConfiguration, iceServers: dynamicIce };
    peerConnection = new RTCPeerConnection(config);

    peerConnection.onicecandidate = (event) => {
      if (event.candidate && window.socket && window.socket.connected) {
        window.socket.emit('ice_candidate', {
          targetUserId: targetUserId,
          candidate: event.candidate
        });
      }
    };

    peerConnection.ontrack = (event) => {
      console.log('[+] Piste WebRTC distante recue:', event.track.kind);
      const inboundStream = (event.streams && event.streams[0]) ? event.streams[0] : new MediaStream([event.track]);
      attachRemoteStream(inboundStream);

      event.track.onunmute = () => {
        console.log('[+] Piste audio demutee par le reseau RTP distant.');
        attachRemoteStream(inboundStream);
      };

      stopRingtone();
      if (callTimeoutTimer) {
        clearTimeout(callTimeoutTimer);
        callTimeoutTimer = null;
      }
      if (!callDurationTimer) {
        startCallTimer();
      }
    };

    peerConnection.oniceconnectionstatechange = () => {
      console.log('[*] Etat ICE connection:', peerConnection.iceConnectionState);
      const timerEl = document.getElementById('active-call-timer');
      if (peerConnection.iceConnectionState === 'connected' || peerConnection.iceConnectionState === 'completed') {
        stopRingtone();
        if (callTimeoutTimer) {
          clearTimeout(callTimeoutTimer);
          callTimeoutTimer = null;
        }
        if (!callDurationTimer) {
          startCallTimer();
        }
      } else if (peerConnection.iceConnectionState === 'failed') {
        console.warn('[-] Echec ICE. Fin de l\'appel.');
        const timerEl = document.getElementById('active-call-timer');
        if (timerEl) timerEl.textContent = 'Connexion perdue';
        playHangupTone();
        setTimeout(() => { cleanupCall(); }, 800);
      } else if (peerConnection.iceConnectionState === 'disconnected') {
        if (timerEl) timerEl.textContent = 'Reconnexion (4G)...';
        console.log('[*] Tendance déconnexion ICE. Tentative de relance ICE Restart complet...');
        if (peerConnection && typeof peerConnection.restartIce === 'function') {
          try { peerConnection.restartIce(); } catch (e) {}
        }
        if (currentCall && currentCall.isCaller && peerConnection) {
          (async () => {
            try {
              const offer = await peerConnection.createOffer({ iceRestart: true });
              await peerConnection.setLocalDescription(offer);
              if (window.socket && window.socket.connected) {
                window.socket.emit('call_reconnect', {
                  targetUserId: currentCall.targetUserId,
                  offer: offer
                });
              }
            } catch (e) { console.warn('[-] Erreur offre ICE restart:', e); }
          })();
        }
        setTimeout(() => {
          if (peerConnection && (peerConnection.iceConnectionState === 'disconnected' || peerConnection.iceConnectionState === 'failed')) {
            console.log('[*] Delai reconnexion ICE depasse. Fermeture de l\'appel.');
            cleanupCall();
          }
        }, 5000);
      }
    };

    peerConnection.onconnectionstatechange = () => {
      console.log('[*] Etat PeerConnection:', peerConnection.connectionState);
      if (peerConnection.connectionState === 'connected') {
        stopRingtone();
        if (callTimeoutTimer) {
          clearTimeout(callTimeoutTimer);
          callTimeoutTimer = null;
        }
        if (!callDurationTimer) {
          startCallTimer();
        }
      } else if (peerConnection.connectionState === 'disconnected' || peerConnection.connectionState === 'failed' || peerConnection.connectionState === 'closed') {
        console.log('[*] Session WebRTC terminee (' + peerConnection.connectionState + '). Fermeture automatique.');
        const timerEl = document.getElementById('active-call-timer');
        if (timerEl) timerEl.textContent = 'Appel terminé';
        playHangupTone();
        setTimeout(() => { cleanupCall(); }, 800);
      }
    };

    // Ajout des pistes audio locales
    if (localStream) {
      localStream.getTracks().forEach((track) => {
        peerConnection.addTrack(track, localStream);
      });
    }

    return peerConnection;
  }

  async function drainQueuedIceCandidates() {
    if (!peerConnection || !peerConnection.remoteDescription) return;
    const candidates = [...queuedIceCandidates];
    queuedIceCandidates = [];
    for (const candidate of candidates) {
      try {
        await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (e) {
        console.warn('[-] Erreur ajout candidat ICE file:', e);
      }
    }
  }

  // Ecouteurs Socket.IO pour la signalisation WebRTC P2P
  window.bindSocketWebRTC = function (socket) {
    if (!socket) return;
    socket.off('call_incoming').on('call_incoming', handleIncomingCall);
    socket.off('call_accepted').on('call_accepted', handleCallAccepted);
    socket.off('call_rejected').on('call_rejected', handleCallRejected);
    socket.off('call_ended').on('call_ended', handleRemoteCallEnded);
    socket.off('ice_candidate').on('ice_candidate', handleRemoteIceCandidate);
    console.log('[+] Gestionnaires de signalisation WebRTC P2P Coturn enregistres.');
  };



  window.startVideoCall = function () {
    alert('Le prototype actuel est focalise sur la fiabilite de l\'appel audio 4G. L\'appel audio va demarrer.');
    window.startAudioCall();
  };

  window.triggerIncomingCallUI = function (data) {
    if (!data || !data.callerId) return;
    if (currentCall) return;

    handleIncomingCall({
      callerId: data.callerId,
      callerName: data.callerName || 'Correspondant',
      callerAvatar: data.callerAvatar || null,
      callType: 'audio',
      offer: data.offer || null
    });

    if (data.autoAnswer) {
      setTimeout(() => { acceptCall(); }, 300);
    } else if (data.autoReject) {
      setTimeout(() => { rejectCall(); }, 200);
    }
  };

  // Helper: Contraintes audio WebRTC standard W3C (compatibilite mobile totale)
  function getAudioMediaConstraints() {
    return {
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      },
      video: false
    };
  }

  window.startAudioCall = function () {
    unlockMobileAudio();

    if (currentCall) {
      if (currentCall.isCaller) {
        alert('Un appel est déjà en cours.');
      } else {
        alert('Vous recevez déjà un appel. Touchez "Répondre" pour décrocher.');
      }
      return;
    }

    const contact = (window.state && window.state.activeContact) || (window.getActiveContact && window.getActiveContact());
    if (!contact) {
      alert('Veuillez sélectionner un contact pour passer un appel.');
      return;
    }

    initiateOutgoingAudioCall(contact);
  };

  async function initiateOutgoingAudioCall(targetUser) {
    if (currentCall) {
      alert('Un appel est déjà en cours.');
      return;
    }

    if (!window.socket || !window.socket.connected) {
      alert('Connexion au serveur en cours... Veuillez patienter un instant.');
      return;
    }

    unlockMobileAudio();

    const targetUserId = targetUser.id;
    const targetUserName = targetUser.display_name || targetUser.username;
    const targetAvatar = targetUser.avatar_url || targetUser.avatarUrl || null;

    currentCall = {
      targetUserId: targetUserId,
      targetUserName: targetUserName,
      targetAvatar: targetAvatar,
      isCaller: true,
      offer: null
    };

    showActiveCallUI(targetUserName, 'Sonnerie en cours...', targetAvatar);
    startStatsPoller();
    playRingtone();

    try {
      // Capture micro avec annulation d'écho matérielle
      localStream = await navigator.mediaDevices.getUserMedia(getAudioMediaConstraints());
      window.localStream = localStream;
      localStream.getAudioTracks().forEach((track) => {
        track.enabled = true;
      });

      const pc = await createPeerConnection(targetUserId);
      const offer = await pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: false
      });
      if (offer && offer.sdp) {
        offer.sdp = formatOpusSdp(offer.sdp);
      }
      await pc.setLocalDescription(offer);
      currentCall.offer = offer;

      // Envoi de l'offre SDP via Socket.IO
      window.socket.emit('call_user', {
        targetUserId: targetUserId,
        callType: 'audio',
        offer: offer
      });
      console.log('[+] Offre WebRTC envoyee a user_' + targetUserId);
    } catch (err) {
      console.error('[-] Erreur initiation appel audio:', err);
      if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError' || err.name === 'NotFoundError')) {
        alert('Impossible d\'acceder a votre microphone. Verifiez les autorisations.');
      } else {
        alert('Erreur technique lors du lancement de l\'appel: ' + (err.message || err));
      }
      endCall();
      return;
    }

    // Delai d'attente de 35s si pas de reponse
    if (callTimeoutTimer) clearTimeout(callTimeoutTimer);
    callTimeoutTimer = setTimeout(() => {
      if (currentCall && currentCall.isCaller) {
        window.socket.emit('call_rejected', {
          targetUserId: currentCall.targetUserId,
          reason: 'Pas de reponse',
          isMissed: true,
          callType: 'audio'
        });
        alert('Le correspondant ne repond pas.');
        endCall();
      }
    }, 35000);
  }

  // Reception d'un appel entrant sur l'appareil du destinataire
  function handleIncomingCall(data) {
    console.log('[+] Appel entrant recu:', data);
    if (currentCall) {
      if (String(currentCall.targetUserId) === String(data.callerId)) {
        if (data.offer) currentCall.offer = data.offer;
        return;
      }
      window.socket.emit('call_rejected', {
        targetUserId: data.callerId,
        reason: 'Occupe'
      });
      return;
    }

    currentCall = {
      targetUserId: data.callerId,
      targetUserName: data.callerName || 'Correspondant',
      targetAvatar: data.callerAvatar || null,
      offer: data.offer || null,
      isCaller: false
    };

    showIncomingCallModal(
      data.callerName || 'Correspondant',
      'Appel vocal entrant...',
      true,
      data.callerAvatar || null
    );
    playRingtone();
  }

  // Action de decrochage par le destinataire
  async function acceptCall() {
    if (!currentCall || isCallConnecting) return;
    isCallConnecting = true;
    stopRingtone();
    if (callTimeoutTimer) {
      clearTimeout(callTimeoutTimer);
      callTimeoutTimer = null;
    }

    unlockMobileAudio();

    const incomingModal = document.getElementById('call-incoming-modal');
    if (incomingModal) incomingModal.style.display = 'none';

    showActiveCallUI(currentCall.targetUserName, 'Connexion audio en cours...', currentCall.targetAvatar);
    startStatsPoller();

    try {
      // Capture micro destinataire avec annulation d'echo materielle
      localStream = await navigator.mediaDevices.getUserMedia(getAudioMediaConstraints());
      window.localStream = localStream;
      localStream.getAudioTracks().forEach((track) => {
        track.enabled = true;
      });

      const pc = await createPeerConnection(currentCall.targetUserId);

      if (currentCall.offer) {
        await pc.setRemoteDescription(new RTCSessionDescription(currentCall.offer));
        await drainQueuedIceCandidates();
      }

      const answer = await pc.createAnswer();
      if (answer && answer.sdp) {
        answer.sdp = formatOpusSdp(answer.sdp);
      }
      await pc.setLocalDescription(answer);

      // Envoi de la reponse SDP a l'appelant
      window.socket.emit('call_accepted', {
        targetUserId: currentCall.targetUserId,
        answer: answer
      });
      console.log('[+] Reponse WebRTC envoyee a user_' + currentCall.targetUserId);
    } catch (err) {
      console.error('[-] Erreur lors du decrochage:', err);
      alert('Erreur technique lors de la connexion de l\'appel.');
      endCall();
    } finally {
      isCallConnecting = false;
    }
  }

  // Reception de l'acceptation par l'appelant
  async function handleCallAccepted(data) {
    if (!currentCall || isCallConnecting) return;
    isCallConnecting = true;
    stopRingtone();
    if (callTimeoutTimer) {
      clearTimeout(callTimeoutTimer);
      callTimeoutTimer = null;
    }

    const timerEl = document.getElementById('active-call-timer');
    if (timerEl) timerEl.textContent = 'Connexion audio...';

    try {
      if (data && data.answer && peerConnection) {
        await peerConnection.setRemoteDescription(new RTCSessionDescription(data.answer));
        await drainQueuedIceCandidates();
        console.log('[+] Reponse WebRTC distante appliquee chez l\'appelant.');
      }
    } catch (err) {
      console.error('[-] Erreur application reponse SDP chez l\'appelant:', err);
      alert('Erreur technique lors de la connexion de l\'appel.');
      endCall();
    } finally {
      isCallConnecting = false;
    }
  }

  // Reception d'un candidat ICE distant
  async function handleRemoteIceCandidate(data) {
    if (!data || !data.candidate) return;
    if (peerConnection && peerConnection.remoteDescription) {
      try {
        await peerConnection.addIceCandidate(new RTCIceCandidate(data.candidate));
      } catch (e) {
        console.warn('[-] Erreur ajout candidat ICE distant:', e);
      }
    } else {
      queuedIceCandidates.push(data.candidate);
    }
  }

  function handleCallRejected(data) {
    if (callTimeoutTimer) clearTimeout(callTimeoutTimer);
    stopRingtone();
    playHangupTone();

    const reason = (data && data.reason) ? data.reason : 'Correspondant indisponible';
    const timerEl = document.getElementById('active-call-timer');
    if (timerEl) timerEl.textContent = reason;

    const incomingStatus = document.getElementById('incoming-call-type');
    if (incomingStatus) incomingStatus.textContent = reason;

    const incomingModal = document.getElementById('call-incoming-modal');
    if (incomingModal) incomingModal.style.display = 'none';

    setTimeout(() => { cleanupCall(); }, 1200);
  }

  function handleRemoteCallEnded() {
    if (callTimeoutTimer) clearTimeout(callTimeoutTimer);
    stopRingtone();
    playHangupTone();

    const timerEl = document.getElementById('active-call-timer');
    if (timerEl) timerEl.textContent = 'Appel terminé';

    const incomingStatus = document.getElementById('incoming-call-type');
    if (incomingStatus) incomingStatus.textContent = 'Appel terminé';

    const incomingModal = document.getElementById('call-incoming-modal');
    if (incomingModal) incomingModal.style.display = 'none';

    setTimeout(() => { cleanupCall(); }, 800);
  }

  function rejectCall() {
    stopRingtone();
    if (currentCall && window.socket) {
      window.socket.emit('call_rejected', {
        targetUserId: currentCall.targetUserId,
        reason: 'Refusé',
        isMissed: false,
        callType: 'audio'
      });
    }
    cleanupCall();
  }

  function endCall() {
    stopRingtone();
    if (currentCall && window.socket) {
      window.socket.emit('call_ended', {
        targetUserId: currentCall.targetUserId,
        durationSeconds: callDurationSeconds,
        isCaller: Boolean(currentCall.isCaller),
        callType: 'audio'
      });
    }
    playHangupTone();
    const timerEl = document.getElementById('active-call-timer');
    if (timerEl) timerEl.textContent = 'Appel terminé';
    setTimeout(() => { cleanupCall(); }, 500);
  }

  function toggleMuteMic() {
    if (!localStream) return;
    isMicMuted = !isMicMuted;
    localStream.getAudioTracks().forEach((track) => {
      track.enabled = !isMicMuted;
    });

    const btn = document.getElementById('btn-toggle-mic');
    const iconOn = document.getElementById('icon-mic-on');
    const iconOff = document.getElementById('icon-mic-off');
    const labelMic = document.getElementById('call-mic-label');

    if (btn) btn.classList.toggle('is-active-off', isMicMuted);
    if (iconOn) iconOn.style.display = isMicMuted ? 'none' : 'block';
    if (iconOff) iconOff.style.display = isMicMuted ? 'block' : 'none';
    if (labelMic) {
      labelMic.textContent = isMicMuted ? 'Coupé' : 'Micro';
      labelMic.style.color = isMicMuted ? '#ef4444' : '#94a3b8';
    }
  }

  async function toggleSpeaker() {
    const remoteAudio = document.getElementById('remote-audio');
    isSpeakerOn = !isSpeakerOn;

    const btn = document.getElementById('btn-toggle-speaker');
    const iconOn = document.getElementById('icon-speaker-on');
    const iconOff = document.getElementById('icon-speaker-off');
    const labelSpeaker = document.getElementById('call-speaker-label');

    if (btn) {
      btn.classList.toggle('is-active-speaker', isSpeakerOn);
      btn.setAttribute('title', isSpeakerOn ? 'Mode Mains-libres (Haut-parleur activé)' : 'Mode Écouteur standard');
    }
    if (iconOn) iconOn.style.display = isSpeakerOn ? 'block' : 'none';
    if (iconOff) iconOff.style.display = isSpeakerOn ? 'none' : 'block';
    if (labelSpeaker) {
      labelSpeaker.textContent = isSpeakerOn ? 'Mains-libres' : 'Écouteur';
      labelSpeaker.style.color = isSpeakerOn ? '#34d399' : '#94a3b8';
    }

    const targetVol = isSpeakerOn ? 1.0 : 0.45;
    if (remoteAudio) {
      remoteAudio.volume = targetVol;

      if (typeof remoteAudio.setSinkId === 'function') {
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const audioOutputs = devices.filter((d) => d.kind === 'audiooutput');
          if (audioOutputs.length > 1) {
            const targetDevice = isSpeakerOn ? audioOutputs[audioOutputs.length - 1] : audioOutputs[0];
            await remoteAudio.setSinkId(targetDevice.deviceId);
            console.log('[+] Sortie audio basculee vers:', targetDevice.label || targetDevice.deviceId);
          }
        } catch (e) {
          console.warn('[-] Erreur setSinkId:', e);
        }
      }
    }

    const audioEl = document.getElementById('diag-audio-status');
    if (audioEl) {
      audioEl.textContent = isSpeakerOn ? 'Mains-libres (Haut-parleur)' : 'Écouteur d\'oreille';
      audioEl.style.color = isSpeakerOn ? '#34d399' : '#38bdf8';
    }
  }

  function showIncomingCallModal(userName, statusText, isIncoming, avatarUrl) {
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

  function showActiveCallUI(userName, statusText, avatarUrl) {
    const incomingModal = document.getElementById('call-incoming-modal');
    const activeModal = document.getElementById('active-call-modal');
    const nameEl = document.getElementById('active-call-name');
    const timerEl = document.getElementById('active-call-timer');
    const avatarEl = document.getElementById('active-call-avatar');
    const audioStage = document.getElementById('call-audio-stage');
    const videoStage = document.getElementById('call-video-stage');

    if (incomingModal) incomingModal.style.display = 'none';
    if (activeModal) activeModal.style.display = 'flex';

    if (nameEl) nameEl.textContent = userName;
    if (timerEl) timerEl.textContent = statusText;

    if (avatarEl) {
      const initial = (userName[0] || '?').toUpperCase();
      if (avatarUrl) {
        avatarEl.innerHTML = `<img src="${avatarUrl}" alt="${userName}" onerror="this.onerror=null; this.parentElement.textContent='${initial}';">`;
      } else {
        avatarEl.textContent = initial;
      }
    }

    if (audioStage) audioStage.style.display = 'flex';
    if (videoStage) videoStage.style.display = 'none';

    // Reinitialisation de l'etat des controles
    isMicMuted = false;
    isSpeakerOn = false;

    const micBtn = document.getElementById('btn-toggle-mic');
    if (micBtn) micBtn.classList.remove('is-active-off');
    const micOn = document.getElementById('icon-mic-on');
    const micOff = document.getElementById('icon-mic-off');
    if (micOn) micOn.style.display = 'block';
    if (micOff) micOff.style.display = 'none';
    const micLabel = document.getElementById('call-mic-label');
    if (micLabel) {
      micLabel.textContent = 'Micro';
      micLabel.style.color = '#94a3b8';
    }

    const speakerBtn = document.getElementById('btn-toggle-speaker');
    if (speakerBtn) speakerBtn.classList.remove('is-active-speaker');
    const speakerOn = document.getElementById('icon-speaker-on');
    const speakerOff = document.getElementById('icon-speaker-off');
    if (speakerOn) speakerOn.style.display = 'none';
    if (speakerOff) speakerOff.style.display = 'block';
    const speakerLabel = document.getElementById('call-speaker-label');
    if (speakerLabel) {
      speakerLabel.textContent = 'Écouteur';
      speakerLabel.style.color = '#94a3b8';
    }

    // Effacement immediat de toute notification push d'appel restant sur l'ecran mobile
    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({ type: 'DISMISS_CALL_NOTIFICATIONS' });
    }
  }

  function cleanupCall() {
    isCallConnecting = false;
    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({ type: 'DISMISS_CALL_NOTIFICATIONS' });
    }
    if (callTimeoutTimer) {
      clearTimeout(callTimeoutTimer);
      callTimeoutTimer = null;
    }
    if (callDurationTimer) {
      clearInterval(callDurationTimer);
      callDurationTimer = null;
    }
    callDurationSeconds = 0;
    if (statsInterval) {
      clearInterval(statsInterval);
      statsInterval = null;
    }

    updateDiagnosticHUD('En attente', '#38bdf8', '0 ko / 0 ko', 'Inactif', '#94a3b8');
    stopRingtone();

    if (localStream) {
      try {
        localStream.getTracks().forEach((track) => track.stop());
      } catch (e) {}
      localStream = null;
      window.localStream = null;
    }

    if (peerConnection) {
      try { peerConnection.close(); } catch (e) {}
      peerConnection = null;
    }

    queuedIceCandidates = [];
    remoteStream = null;

    const remoteAudio = document.getElementById('remote-audio');
    if (remoteAudio) {
      remoteAudio.srcObject = null;
    }

    if (window.callAudioSourceNode) {
      try { window.callAudioSourceNode.disconnect(); } catch (e) {}
      window.callAudioSourceNode = null;
    }
    if (window.callAudioGainNode) {
      try { window.callAudioGainNode.disconnect(); } catch (e) {}
      window.callAudioGainNode = null;
    }
    if (window.callAudioContext) {
      try { window.callAudioContext.close(); } catch (e) {}
      window.callAudioContext = null;
    }

    currentCall = null;

    const incomingModal = document.getElementById('call-incoming-modal');
    const activeModal = document.getElementById('active-call-modal');
    if (incomingModal) incomingModal.style.display = 'none';
    if (activeModal) activeModal.style.display = 'none';
  }

  function bindFastTap(element, callback) {
    if (!element) return;
    let handled = false;
    const trigger = (e) => {
      if (!handled) {
        handled = true;
        if (e && typeof e.preventDefault === 'function') {
          try { e.preventDefault(); } catch (err) {}
        }
        callback(e);
        setTimeout(() => { handled = false; }, 400);
      }
    };
    element.onclick = trigger;
    element.ontouchend = trigger;
  }

  function setupUIListeners() {
    const btnAccept = document.getElementById('btn-accept-call');
    const btnReject = document.getElementById('btn-reject-call');
    const btnEnd = document.getElementById('btn-end-call');
    const btnToggleMic = document.getElementById('btn-toggle-mic');
    const btnToggleSpeaker = document.getElementById('btn-toggle-speaker');
    const btnStartAudio = document.getElementById('btn-start-audio-call');

    bindFastTap(btnAccept, acceptCall);
    bindFastTap(btnReject, rejectCall);
    bindFastTap(btnEnd, endCall);
    bindFastTap(btnToggleMic, toggleMuteMic);
    bindFastTap(btnToggleSpeaker, toggleSpeaker);

    if (btnStartAudio) {
      btnStartAudio.onclick = window.startAudioCall;
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupUIListeners);
  } else {
    setupUIListeners();
  }

  if (typeof navigator !== 'undefined' && navigator.mediaDevices && typeof navigator.mediaDevices.addEventListener === 'function') {
    navigator.mediaDevices.addEventListener('devicechange', async () => {
      console.log('[*] Changement de périphérique audio détecté (Bluetooth / Casque).');
      const remoteAudio = document.getElementById('remote-audio');
      if (remoteAudio && typeof remoteAudio.setSinkId === 'function') {
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const audioOutputs = devices.filter((d) => d.kind === 'audiooutput');
          if (audioOutputs.length > 1) {
            await remoteAudio.setSinkId(audioOutputs[audioOutputs.length - 1].deviceId);
          }
        } catch (e) {}
      }
    });
  }

  window.cleanupWebRTCCall = cleanupCall;
  window.acceptWebRTCCall = acceptCall;
})();
