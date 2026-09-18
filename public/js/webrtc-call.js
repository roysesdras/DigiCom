/**
 * DigiCom 100% Pure Native WebRTC Audio Engine (WhatsApp Style P2P + Verified TURNS TLS Relay)
 * Zero external iframes, zero Jitsi dependencies. 100% sovereign browser-native voice call.
 */

(function () {
  'use strict';

  const rtcConfiguration = {
    iceServers: [
      {
        urls: [
          'stun:chat.digiroys.com:3478',
          'stun:stun.l.google.com:19302',
          'stun:stun1.l.google.com:19302'
        ]
      },
      {
        urls: 'turn:chat.digiroys.com:3478?transport=udp',
        username: 'digicom',
        credential: 'DigiComTurnKey2026'
      },
      {
        urls: 'turn:chat.digiroys.com:3478?transport=tcp',
        username: 'digicom',
        credential: 'DigiComTurnKey2026'
      },
      {
        urls: 'turns:chat.digiroys.com:5349?transport=tcp',
        username: 'digicom',
        credential: 'DigiComTurnKey2026'
      }
    ],
    bundlePolicy: 'max-bundle',
    rtcpMuxPolicy: 'require'
  };

  let peerConnection = null;
  let localStream = null;
  let remoteStream = null;
  let currentCall = null; // { targetUserId, targetUserName, isCaller, offer }
  let callTimeoutTimer = null;
  let callDurationTimer = null;
  let callDurationSeconds = 0;
  let pendingIceCandidates = [];

  let isMicMuted = false;
  let isSpeakerOn = false;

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

  let statsInterval = null;

  function updateDiagnosticHUD(netText, netColor, packText, audioText, audioColor) {
    const netEl = document.getElementById('diag-network-type');
    const packEl = document.getElementById('diag-packets');
    const audioEl = document.getElementById('diag-audio-status');
    if (netEl && netText) {
      netEl.textContent = netText;
      if (netColor) netEl.style.color = netColor;
    }
    if (packEl && packText) packEl.textContent = packText;
    if (audioEl && audioText) {
      audioEl.textContent = audioText;
      if (audioColor) audioEl.style.color = audioColor;
    }
  }

  function startStatsPoller() {
    if (statsInterval) clearInterval(statsInterval);
    updateDiagnosticHUD('Recherche routes ICE...', '#38bdf8', '0 / 0', 'Initialisation...', '#facc15');

    statsInterval = setInterval(async () => {
      if (!peerConnection) return;
      try {
        const stats = await peerConnection.getStats();
        let networkType = null;
        let packetsRecv = 0;
        let packetsSent = 0;
        let isRelay = false;

        stats.forEach(report => {
          if (report.type === 'candidate-pair' && (report.state === 'succeeded' || report.nominated)) {
            const localCandidate = stats.get(report.localCandidateId);
            const remoteCandidate = stats.get(report.remoteCandidateId);
            if (localCandidate && remoteCandidate) {
              if (localCandidate.candidateType === 'relay' || remoteCandidate.candidateType === 'relay') {
                isRelay = true;
                networkType = 'Relais TURNS (4G/LTE)';
              } else if (localCandidate.candidateType === 'srflx' || remoteCandidate.candidateType === 'srflx') {
                networkType = 'Direct STUN (srflx)';
              } else {
                networkType = 'Direct P2P (' + localCandidate.candidateType + ')';
              }
            }
          }
          if (report.type === 'inbound-rtp' && report.kind === 'audio') {
            packetsRecv = report.packetsReceived || 0;
          }
          if (report.type === 'outbound-rtp' && report.kind === 'audio') {
            packetsSent = report.packetsSent || 0;
          }
        });

        const netEl = document.getElementById('diag-network-type');
        const packEl = document.getElementById('diag-packets');
        const audioEl = document.getElementById('diag-audio-status');

        if (netEl && networkType) {
          netEl.textContent = networkType;
          netEl.style.color = isRelay ? '#38bdf8' : '#60a5fa';
        }

        if (packEl) {
          packEl.textContent = `${packetsRecv} reçus / ${packetsSent} envoyés`;
        }

        if (audioEl) {
          const remoteAudio = document.getElementById('remote-audio');
          if (packetsRecv > 0) {
            audioEl.textContent = `Actif (${packetsRecv} reçus)`;
            audioEl.style.color = '#4ade80';
            if (remoteAudio && remoteAudio.paused) {
              remoteAudio.play().catch(() => {});
            }
          } else {
            audioEl.textContent = 'En attente de flux audio...';
            audioEl.style.color = '#facc15';
          }
        }
      } catch (e) {
        console.warn('[-] Error in stats poller:', e);
      }
    }, 1000);
  }

  function stopStatsPoller() {
    if (statsInterval) {
      clearInterval(statsInterval);
      statsInterval = null;
    }
    updateDiagnosticHUD('En attente', '#38bdf8', '0 / 0', 'Inactif', '#94a3b8');
  }

  // Pre-unlock mobile browser audio on user gesture
  function unlockMobileAudio() {
    try {
      const remoteAudio = document.getElementById('remote-audio');
      if (remoteAudio) {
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
    } catch (e) {}
  }

  // Bind WebRTC Socket Listeners
  window.bindSocketWebRTC = function (socket) {
    if (!socket) return;
    socket.off('call_incoming').on('call_incoming', handleIncomingCall);
    socket.off('call_accepted').on('call_accepted', handleCallAccepted);
    socket.off('call_rejected').on('call_rejected', handleCallRejected);
    socket.off('call_ended').on('call_ended', handleRemoteCallEnded);
    socket.off('ice_candidate').on('ice_candidate', handleRemoteIceCandidate);
    console.log('[+] 100% Pure Native WebRTC Audio signaling handlers bound.');
  };

  window.startAudioCall = function () {
    unlockMobileAudio();
    if (currentCall) {
      if (!currentCall.isCaller) {
        alert('Vous recevez déjà un appel. Touchez "Répondre" pour décrocher.');
        return;
      }
      alert('Un appel est déjà en cours.');
      return;
    }
    const contact = (window.state && window.state.activeContact) || (window.getActiveContact && window.getActiveContact());
    if (contact) {
      initiateAudioCall(contact);
    } else {
      alert('Veuillez sélectionner un contact pour passer un appel.');
    }
  };

  // Video call fallback placeholder during audio-first prototype
  window.startVideoCall = function () {
    alert('Le prototype actuel est focalisé sur l\'appel audio. L\'appel audio va être démarré.');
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
      setTimeout(() => {
        acceptCall();
      }, 300);
    } else if (data.autoReject) {
      setTimeout(() => {
        rejectCall();
      }, 200);
    }
  };

  // Create Native RTCPeerConnection
  function createPeerConnection(preserveIceQueue = false) {
    if (peerConnection) {
      try { peerConnection.close(); } catch (e) {}
      peerConnection = null;
    }

    if (!preserveIceQueue) {
      pendingIceCandidates = [];
    }

    peerConnection = new RTCPeerConnection(rtcConfiguration);

    peerConnection.onicecandidate = (event) => {
      if (event.candidate) {
        const candidateStr = event.candidate.candidate || '';
        const candidateType = event.candidate.type || (candidateStr.includes('typ relay') ? 'relay' : (candidateStr.includes('typ srflx') ? 'srflx' : 'host'));
        console.log(`[+] ICE candidat local [${candidateType}]:`, candidateStr);

        if (candidateType === 'relay') {
          const netEl = document.getElementById('diag-network-type');
          if (netEl && netEl.textContent.includes('Recherche')) {
            netEl.textContent = 'Relais TURNS détecté';
            netEl.style.color = '#38bdf8';
          }
        }

        if (currentCall && window.socket) {
          const candidatePayload = event.candidate.toJSON ? event.candidate.toJSON() : {
            candidate: event.candidate.candidate,
            sdpMid: event.candidate.sdpMid,
            sdpMLineIndex: event.candidate.sdpMLineIndex
          };
          window.socket.emit('ice_candidate', {
            targetUserId: currentCall.targetUserId,
            candidate: candidatePayload
          });
        }
      } else {
        console.log('[*] Collecte ICE locale terminée.');
      }
    };

    peerConnection.onicecandidateerror = (event) => {
      console.warn('[-] ICE Candidate Error:', event.errorCode, event.errorText, event.url);
      if (event.errorCode === 401 || event.errorCode === 403) {
        console.error('[-] Erreur authentification TURN:', event.errorCode, event.errorText);
      }
    };

    peerConnection.onicegatheringstatechange = () => {
      if (!peerConnection) return;
      console.log('[*] ICE gatheringState:', peerConnection.iceGatheringState);
    };

    peerConnection.oniceconnectionstatechange = () => {
      if (!peerConnection) return;
      const iceState = peerConnection.iceConnectionState;
      console.log('[*] WebRTC iceConnectionState:', iceState);
      const netEl = document.getElementById('diag-network-type');

      if (iceState === 'checking') {
        if (netEl) {
          netEl.textContent = 'Vérification routes ICE...';
          netEl.style.color = '#38bdf8';
        }
      } else if (iceState === 'connected' || iceState === 'completed') {
        stopRingtone();
        if (callTimeoutTimer) {
          clearTimeout(callTimeoutTimer);
          callTimeoutTimer = null;
        }
        if (!callDurationTimer) {
          startCallTimer();
        }
        const remoteAudio = document.getElementById('remote-audio');
        if (remoteAudio) {
          remoteAudio.play().catch(() => {});
        }
      } else if (iceState === 'failed') {
        console.warn('[-] ICE Connection failed');
        if (netEl) {
          netEl.textContent = 'Échec ICE (Relais inaccessible)';
          netEl.style.color = '#ef4444';
        }
        if (currentCall && currentCall.isCaller && peerConnection.restartIce) {
          console.log('[*] Redémarrage ICE...');
          peerConnection.restartIce();
        }
      } else if (iceState === 'disconnected') {
        if (netEl) {
          netEl.textContent = 'Signal intermittent...';
          netEl.style.color = '#facc15';
        }
      }
    };

    peerConnection.onconnectionstatechange = () => {
      if (!peerConnection) return;
      const state = peerConnection.connectionState;
      console.log('[*] WebRTC connectionState:', state);
      const timerEl = document.getElementById('active-call-timer');

      if (state === 'connected') {
        stopRingtone();
        if (callTimeoutTimer) {
          clearTimeout(callTimeoutTimer);
          callTimeoutTimer = null;
        }
        if (!callDurationTimer) {
          startCallTimer();
        }
        const remoteAudio = document.getElementById('remote-audio');
        if (remoteAudio) {
          remoteAudio.play().catch(() => {});
        }
      } else if (state === 'disconnected') {
        if (timerEl) timerEl.textContent = 'Reconnexion...';
      } else if (state === 'failed') {
        console.warn('[-] WebRTC connectionState failed');
        const netEl = document.getElementById('diag-network-type');
        if (netEl) {
          netEl.textContent = 'Échec réseau';
          netEl.style.color = '#ef4444';
        }
        alert('La connexion a échoué en raison d\'un problème réseau.');
        endCall();
      } else if (state === 'closed') {
        cleanupCall();
      }
    };

    peerConnection.ontrack = (event) => {
      console.log('[+] Remote audio track received:', event.track.kind, 'id:', event.track.id);
      const remoteAudioEl = document.getElementById('remote-audio');

      if (event.streams && event.streams[0]) {
        remoteStream = event.streams[0];
      } else {
        if (!remoteStream) remoteStream = new MediaStream();
        remoteStream.addTrack(event.track);
      }

      event.track.enabled = true;

      if (remoteAudioEl) {
        remoteAudioEl.srcObject = remoteStream;
        remoteAudioEl.muted = false;
        remoteAudioEl.volume = 1.0;
        const playPromise = remoteAudioEl.play();
        if (playPromise !== undefined) {
          playPromise.then(() => {
            console.log('[+] Remote audio playing on element.');
          }).catch(e => {
            console.warn('[-] Audio element autoplay note:', e);
            const resumeOnTouch = () => {
              remoteAudioEl.play().catch(() => {});
              document.removeEventListener('touchstart', resumeOnTouch);
              document.removeEventListener('click', resumeOnTouch);
            };
            document.addEventListener('touchstart', resumeOnTouch, { once: true });
            document.addEventListener('click', resumeOnTouch, { once: true });
          });
        }
      }

      // WebAudio fallback route to guarantee audible playback on mobile
      try {
        if (!window.callAudioContext || window.callAudioContext.state === 'closed') {
          window.callAudioContext = new (window.AudioContext || window.webkitAudioContext)();
        }
        if (window.callAudioContext.state === 'suspended') {
          window.callAudioContext.resume();
        }
        if (!window.callAudioSourceNode && remoteStream) {
          window.callAudioSourceNode = window.callAudioContext.createMediaStreamSource(remoteStream);
          window.callAudioSourceNode.connect(window.callAudioContext.destination);
          console.log('[+] Remote audio also piped via WebAudio AudioContext.');
        }
      } catch (err) {
        console.warn('[-] WebAudio route note:', err);
      }
    };

    return peerConnection;
  }

  async function flushPendingIceCandidates() {
    if (!peerConnection || !peerConnection.remoteDescription || !peerConnection.remoteDescription.type) {
      return;
    }
    while (pendingIceCandidates.length > 0) {
      const cand = pendingIceCandidates.shift();
      try {
        await peerConnection.addIceCandidate(cand);
        console.log('[+] Applied queued remote ICE candidate.');
      } catch (err) {
        console.warn('[-] Error adding pending ICE candidate:', err);
      }
    }
  }

  async function getLocalAudioStream() {
    // Pure standard audio constraints: hardware echo cancellation, noise suppression, AGC
    const constraints = {
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      },
      video: false
    };

    try {
      localStream = await navigator.mediaDevices.getUserMedia(constraints);
      window.localMediaStream = localStream;
      return localStream;
    } catch (err) {
      console.error('[-] Error accessing microphone:', err);
      throw err;
    }
  }

  async function initiateAudioCall(targetUser) {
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
      targetUserId,
      targetUserName,
      targetAvatar,
      isCaller: true
    };

    try {
      await getLocalAudioStream();
    } catch (err) {
      alert('Impossible d\'accéder à votre microphone. Veuillez autoriser l\'accès dans les paramètres de votre navigateur.');
      cleanupCall();
      return;
    }

    showActiveCallUI(targetUserName, 'Sonnerie en cours...', targetAvatar);
    startStatsPoller();
    playRingtone();

    createPeerConnection(false);
    localStream.getTracks().forEach(track => {
      peerConnection.addTrack(track, localStream);
    });

    try {
      const offer = await peerConnection.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: false
      });
      await peerConnection.setLocalDescription(offer);

      window.socket.emit('call_user', {
        targetUserId,
        callType: 'audio',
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
          callType: 'audio'
        });
        alert('Le correspondant ne répond pas.');
        endCall();
      }
    }, 35000);
  }

  function handleIncomingCall(data) {
    console.log('[+] Incoming audio call received:', data);
    if (currentCall) {
      if (String(currentCall.targetUserId) === String(data.callerId)) {
        if (data.offer && !currentCall.offer) {
          currentCall.offer = data.offer;
          if (peerConnection && !peerConnection.remoteDescription) {
            peerConnection.setRemoteDescription(new RTCSessionDescription(data.offer))
              .then(() => flushPendingIceCandidates())
              .then(() => peerConnection.createAnswer())
              .then(answer => peerConnection.setLocalDescription(answer))
              .then(() => {
                window.socket.emit('call_accepted', {
                  targetUserId: currentCall.targetUserId,
                  answer: peerConnection.localDescription
                });
              })
              .catch(err => console.error('[-] Error applying deferred offer in handleIncomingCall:', err));
          }
        }
        return;
      }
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
      offer: data.offer || null,
      isCaller: false
    };

    showIncomingCallUI(
      data.callerName || 'Correspondant',
      'Appel vocal entrant...',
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

    unlockMobileAudio();

    const incomingModal = document.getElementById('call-incoming-modal');
    if (incomingModal) incomingModal.style.display = 'none';

    try {
      await getLocalAudioStream();
    } catch (err) {
      alert('Impossible d\'accéder à votre microphone pour répondre.');
      rejectCall();
      return;
    }

    showActiveCallUI(
      currentCall.targetUserName,
      'Connexion en cours...',
      currentCall.targetAvatar
    );
    startStatsPoller();

    // Preserve any ICE candidates that arrived during the ring
    createPeerConnection(true);
    localStream.getTracks().forEach(track => {
      peerConnection.addTrack(track, localStream);
    });

    try {
      if (currentCall.offer) {
        await peerConnection.setRemoteDescription(new RTCSessionDescription(currentCall.offer));
        await flushPendingIceCandidates();

        const answer = await peerConnection.createAnswer();
        await peerConnection.setLocalDescription(answer);

        window.socket.emit('call_accepted', {
          targetUserId: currentCall.targetUserId,
          answer
        });
      } else {
        console.log('[*] Waiting for SDP offer from server...');
        if (window.socket && window.socket.connected) {
          window.socket.emit('get_pending_call');
        }
      }
    } catch (err) {
      console.error('[-] Error setting remote description / answer:', err);
      alert('Erreur technique lors de la connexion de l\'appel.');
      endCall();
    }
  }

  async function handleCallAccepted(data) {
    if (!currentCall) return;

    // Immediately stop ringing on caller when receiver accepts
    stopRingtone();
    if (callTimeoutTimer) {
      clearTimeout(callTimeoutTimer);
      callTimeoutTimer = null;
    }

    const timerEl = document.getElementById('active-call-timer');
    if (timerEl) timerEl.textContent = 'Connexion...';

    if (data && data.answer && peerConnection) {
      try {
        await peerConnection.setRemoteDescription(new RTCSessionDescription(data.answer));
        await flushPendingIceCandidates();
      } catch (err) {
        console.error('[-] Error applying answer from remote peer:', err);
      }
    }
  }

  async function handleRemoteIceCandidate(data) {
    if (data && data.candidate) {
      console.log('[+] Remote ICE candidate received:', data.candidate.candidate || '(end)');
      if (peerConnection && peerConnection.remoteDescription && peerConnection.remoteDescription.type) {
        try {
          await peerConnection.addIceCandidate(data.candidate);
          console.log('[+] Remote ICE candidate added directly.');
        } catch (err) {
          console.warn('[-] Error adding ICE candidate directly:', err);
        }
      } else {
        pendingIceCandidates.push(data.candidate);
        console.log('[*] Remote ICE candidate queued.');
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

    const initial = (userName[0] || '?').toUpperCase();
    if (avatarEl) {
      if (avatarUrl) {
        avatarEl.innerHTML = `<img src="${avatarUrl}" alt="${userName}" onerror="this.onerror=null; this.parentElement.textContent='${initial}';">`;
      } else {
        avatarEl.textContent = initial;
      }
    }

    if (audioStage) audioStage.style.display = 'flex';
    if (videoStage) videoStage.style.display = 'none';

    // Reset controls state
    isMicMuted = false;
    isSpeakerOn = false;

    const micBtn = document.getElementById('btn-toggle-mic');
    if (micBtn) micBtn.classList.remove('is-active-off');
    const micOn = document.getElementById('icon-mic-on');
    const micOff = document.getElementById('icon-mic-off');
    if (micOn) micOn.style.display = 'block';
    if (micOff) micOff.style.display = 'none';
  }

  function cleanupCall() {
    if (callTimeoutTimer) {
      clearTimeout(callTimeoutTimer);
      callTimeoutTimer = null;
    }
    stopCallTimer();
    stopStatsPoller();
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

    if (window.callAudioSourceNode) {
      try { window.callAudioSourceNode.disconnect(); } catch (e) {}
      window.callAudioSourceNode = null;
    }
    if (window.callAudioContext) {
      try { window.callAudioContext.close(); } catch (e) {}
      window.callAudioContext = null;
    }

    currentCall = null;
    pendingIceCandidates = [];

    const incomingModal = document.getElementById('call-incoming-modal');
    const activeModal = document.getElementById('active-call-modal');
    if (incomingModal) incomingModal.style.display = 'none';
    if (activeModal) activeModal.style.display = 'none';
  }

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
    const btnToggleSpeaker = document.getElementById('btn-toggle-speaker');
    const btnStartAudio = document.getElementById('btn-start-audio-call');

    bindFastTap(btnAccept, acceptCall);
    bindFastTap(btnReject, rejectCall);
    bindFastTap(btnEnd, endCall);
    bindFastTap(btnToggleMic, toggleMuteMic);
    bindFastTap(btnToggleSpeaker, toggleSpeaker);

    if (btnStartAudio) btnStartAudio.onclick = window.startAudioCall;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupUIListeners);
  } else {
    setupUIListeners();
  }

  window.cleanupWebRTCCall = cleanupCall;
  window.acceptWebRTCCall = acceptCall;

})();
