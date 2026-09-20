/**
 * DigiCom WebRTC Audio Engine via LiveKit SFU (Haute Fiabilite 4G/LTE Mobile)
 * Architecture SFU centralisee souveraine hebergee sur VPS DigiCom.
 * Support complet STUN/TURN/TURNS TLS (port 5349) + Repli ICE TCP (port 7881)
 * Elimination totale des echecs de traversee NAT/CGNAT mobile-a-mobile.
 */

(function () {
  'use strict';

  let livekitRoom = null;
  let localAudioTrack = null;
  let remoteAudioTrack = null;
  let currentCall = null; // { targetUserId, targetUserName, targetAvatar, isCaller, roomName, token }
  let callTimeoutTimer = null;
  let callDurationTimer = null;
  let callDurationSeconds = 0;
  let statsInterval = null;
  let isCallConnecting = false;

  let isMicMuted = false;
  let isSpeakerOn = false;

  const rtcIceServers = [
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
  ];

  // Synthetiseur Audio Web (Cadence telecom europeenne / WhatsApp)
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

  function stopCallTimer() {
    if (callDurationTimer) {
      clearInterval(callDurationTimer);
      callDurationTimer = null;
    }
    callDurationSeconds = 0;
  }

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
    updateDiagnosticHUD('Connexion SFU LiveKit 4G...', '#38bdf8', 'Initialisation...', 'Attente...', '#facc15');

    statsInterval = setInterval(() => {
      if (!livekitRoom) return;
      try {
        const connState = livekitRoom.state;
        const netEl = document.getElementById('diag-network-type');
        const packEl = document.getElementById('diag-packets');
        const audioEl = document.getElementById('diag-audio-status');

        if (connState === 'connected') {
          if (netEl) {
            netEl.textContent = 'SFU Centralise LiveKit (4G/LTE)';
            netEl.style.color = '#4ade80';
          }
          if (packEl) {
            const numParticipants = livekitRoom.remoteParticipants ? livekitRoom.remoteParticipants.size : 0;
            packEl.textContent = `${numParticipants} correspondant(s) connecte(s)`;
          }
          if (audioEl) {
            if (remoteAudioTrack) {
              audioEl.textContent = 'Audio bidirectionnel actif';
              audioEl.style.color = '#4ade80';
            } else {
              audioEl.textContent = 'En attente du flux audio distant...';
              audioEl.style.color = '#facc15';
            }
          }
        } else if (connState === 'reconnecting') {
          if (netEl) {
            netEl.textContent = 'Reconnexion au serveur...';
            netEl.style.color = '#facc15';
          }
        }
      } catch (e) {
        console.warn('[-] Erreur dans stats poller:', e);
      }
    }, 1500);
  }

  function stopStatsPoller() {
    if (statsInterval) {
      clearInterval(statsInterval);
      statsInterval = null;
    }
    updateDiagnosticHUD('En attente', '#38bdf8', '0 flux', 'Inactif', '#94a3b8');
  }

  // Deverrouillage audio sur navigateur mobile lors de l'interaction utilisateur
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
      const buffer = window.callAudioContext.createBuffer(1, 1, 22050);
      const source = window.callAudioContext.createBufferSource();
      source.buffer = buffer;
      source.connect(window.callAudioContext.destination);
      source.start(0);
    } catch (e) {}
  }

  // Attachement securise du flux audio distant avec secours WebAudio pour haut-parleur mobile
  function attachRemoteAudio(track) {
    remoteAudioTrack = track;
    const remoteAudioEl = document.getElementById('remote-audio');

    if (remoteAudioEl) {
      try {
        track.attach(remoteAudioEl);
        remoteAudioEl.muted = false;
        remoteAudioEl.volume = 1.0;
        const playPromise = remoteAudioEl.play();
        if (playPromise !== undefined) {
          playPromise.then(() => {
            console.log('[+] Flux audio distant diffuse avec succes sur element audio.');
          }).catch(e => {
            console.warn('[-] Reprise audio tactile requise:', e);
            const resumeOnTouch = () => {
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
      }
    }

    // Circuit de secours WebAudio pour forcer la sortie haut-parleur sous Android / iOS
    try {
      if (!window.callAudioContext || window.callAudioContext.state === 'closed') {
        window.callAudioContext = new (window.AudioContext || window.webkitAudioContext)();
      }
      if (window.callAudioContext.state === 'suspended') {
        window.callAudioContext.resume().catch(() => {});
      }
      if (!window.callAudioSourceNode && track.mediaStreamTrack) {
        const stream = new MediaStream([track.mediaStreamTrack]);
        window.callAudioSourceNode = window.callAudioContext.createMediaStreamSource(stream);
        window.callAudioSourceNode.connect(window.callAudioContext.destination);
        console.log('[+] Flux audio distant ponte via WebAudio AudioContext.');
      }
    } catch (err) {
      console.warn('[-] Remarque circuit secours WebAudio:', err);
    }
  }

  // Connexion a la salle LiveKit SFU et publication du microphone
  async function connectToLivekitRoom(roomName, token) {
    if (!window.LivekitClient) {
      throw new Error('SDK LiveKit non charge dans la page.');
    }

    const { Room, RoomEvent, Track, createLocalAudioTrack } = window.LivekitClient;

    if (livekitRoom) {
      try { livekitRoom.disconnect(); } catch (e) {}
      livekitRoom = null;
    }

    livekitRoom = new Room({
      adaptiveStream: true,
      dynacast: true,
      peerConnectionTimeout: 30000,
      audioCaptureDefaults: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      },
      rtcConfig: {
        iceServers: rtcIceServers,
        iceTransportPolicy: 'all'
      }
    });

    // Reception d'un flux audio publie par le correspondant distant
    livekitRoom.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
      console.log('[+] Piste LiveKit souscrite:', track.kind, 'depuis:', participant.identity);
      if (track.kind === Track.Kind.Audio) {
        attachRemoteAudio(track);
        stopRingtone();
        if (callTimeoutTimer) {
          clearTimeout(callTimeoutTimer);
          callTimeoutTimer = null;
        }
        if (!callDurationTimer) {
          startCallTimer();
        }
        updateDiagnosticHUD('SFU LiveKit (4G/LTE)', '#4ade80', 'Connecte', 'Audio bidirectionnel actif', '#4ade80');
      }
    });

    livekitRoom.on(RoomEvent.TrackUnsubscribed, (track) => {
      console.log('[-] Piste LiveKit desouscrite:', track.kind);
      if (track.kind === Track.Kind.Audio) {
        try { track.detach(); } catch (e) {}
        remoteAudioTrack = null;
      }
    });

    livekitRoom.on(RoomEvent.ParticipantConnected, (participant) => {
      console.log('[+] Correspondant rejoint la salle LiveKit:', participant.identity);
    });

    livekitRoom.on(RoomEvent.ParticipantDisconnected, (participant) => {
      console.log('[-] Correspondant a quitte la salle LiveKit:', participant.identity);
      const timerEl = document.getElementById('active-call-timer');
      if (timerEl) timerEl.textContent = 'Appel termine';
      playHangupTone();
      setTimeout(() => { cleanupCall(); }, 1200);
    });

    livekitRoom.on(RoomEvent.Disconnected, () => {
      console.log('[*] Deconnexion de la salle LiveKit SFU.');
      cleanupCall();
    });

    livekitRoom.on(RoomEvent.ConnectionStateChanged, (state) => {
      console.log('[*] Etat de connexion LiveKit:', state);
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
        updateDiagnosticHUD('SFU LiveKit (4G/LTE)', '#4ade80', '1 distant', 'Connexion etablie', '#4ade80');
      } else if (state === 'reconnecting') {
        if (timerEl) timerEl.textContent = 'Reconnexion...';
      }
    });

    // Connexion au serveur SFU via l'URL actuelle du site (Traefik route /rtc vers LiveKit)
    const serverUrl = window.location.origin;
    console.log('[+] Connexion au serveur LiveKit SFU:', serverUrl, 'room:', roomName);
    await livekitRoom.connect(serverUrl, token, {
      rtcConfig: {
        iceServers: rtcIceServers,
        iceTransportPolicy: 'all'
      }
    });
    console.log('[+] Connecte avec succes au SFU LiveKit.');

    // Creation et publication du micro local
    try {
      localAudioTrack = await createLocalAudioTrack({
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      });
      window.localAudioTrack = localAudioTrack;
      await livekitRoom.localParticipant.publishTrack(localAudioTrack);
      console.log('[+] Microphone local publie sur le serveur SFU.');
    } catch (micErr) {
      console.error('[-] Erreur microphone:', micErr);
      alert('Impossible d\'acceder a votre microphone. Verifiez les autorisations.');
      throw micErr;
    }
  }

  // Ecouteurs Socket.IO pour la signalisation des appels
  window.bindSocketWebRTC = function (socket) {
    if (!socket) return;
    socket.off('call_incoming').on('call_incoming', handleIncomingCall);
    socket.off('call_token').on('call_token', handleCallToken);
    socket.off('call_accepted').on('call_accepted', handleCallAccepted);
    socket.off('call_rejected').on('call_rejected', handleCallRejected);
    socket.off('call_ended').on('call_ended', handleRemoteCallEnded);
    console.log('[+] Gestionnaires de signalisation SFU LiveKit enregistres.');
  };

  window.startAudioCall = function () {
    unlockMobileAudio();
    if (currentCall) {
      if (!currentCall.isCaller) {
        alert('Vous recevez deja un appel. Touchez "Repondre" pour decrocher.');
        return;
      }
      alert('Un appel est deja en cours.');
      return;
    }
    const contact = (window.state && window.state.activeContact) || (window.getActiveContact && window.getActiveContact());
    if (contact) {
      initiateAudioCall(contact);
    } else {
      alert('Veuillez selectionner un contact pour passer un appel.');
    }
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
      roomName: data.roomName || null,
      token: data.token || null
    });

    if (data.autoAnswer) {
      setTimeout(() => { acceptCall(); }, 300);
    } else if (data.autoReject) {
      setTimeout(() => { rejectCall(); }, 200);
    }
  };

  // Demarrage d'un appel par l'appelant
  async function initiateAudioCall(targetUser) {
    if (currentCall) {
      alert('Un appel est deja en cours.');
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
      isCaller: true,
      roomName: null,
      token: null
    };

    showActiveCallUI(targetUserName, 'Sonnerie en cours...', targetAvatar);
    startStatsPoller();
    playRingtone();

    // Envoi de la requete d'appel au serveur Socket.IO
    window.socket.emit('call_user', {
      targetUserId,
      callType: 'audio'
    });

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

  // Reception du jeton LiveKit pour l'appelant
  function handleCallToken(data) {
    if (!currentCall || !currentCall.isCaller) return;
    console.log('[+] Jeton LiveKit SFU recu par l\'appelant pour la salle:', data.roomName);
    currentCall.roomName = data.roomName;
    currentCall.token = data.token;
  }

  // Reception d'un appel entrant sur l'appareil du destinataire
  function handleIncomingCall(data) {
    console.log('[+] Appel entrant recu:', data);
    if (currentCall) {
      if (String(currentCall.targetUserId) === String(data.callerId)) {
        if (data.token) currentCall.token = data.token;
        if (data.roomName) currentCall.roomName = data.roomName;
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
      roomName: data.roomName || null,
      token: data.token || null,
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

  // Decrochage de l'appel par le destinataire avec protection anti double-clic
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

    showActiveCallUI(
      currentCall.targetUserName,
      'Connexion SFU en cours...',
      currentCall.targetAvatar
    );
    startStatsPoller();

    try {
      if (!currentCall.token || !currentCall.roomName) {
        throw new Error('Jeton de salle LiveKit manquant.');
      }

      await connectToLivekitRoom(currentCall.roomName, currentCall.token);

      // Notification au serveur et a l'appelant que l'appel est accepte
      window.socket.emit('call_accepted', {
        targetUserId: currentCall.targetUserId,
        roomName: currentCall.roomName
      });
    } catch (err) {
      console.error('[-] Erreur connexion SFU lors du decrochage:', err);
      alert('Erreur technique lors de la connexion de l\'appel.');
      endCall();
    } finally {
      isCallConnecting = false;
    }
  }

  // Appelant notifie que le destinataire a decroche avec protection anti double-clic
  async function handleCallAccepted(data) {
    if (!currentCall || isCallConnecting) return;
    isCallConnecting = true;

    stopRingtone();
    if (callTimeoutTimer) {
      clearTimeout(callTimeoutTimer);
      callTimeoutTimer = null;
    }

    const timerEl = document.getElementById('active-call-timer');
    if (timerEl) timerEl.textContent = 'Connexion SFU...';

    const roomName = (data && data.roomName) || currentCall.roomName;
    const token = currentCall.token;

    try {
      if (!token || !roomName) {
        throw new Error('Jeton de salle LiveKit de l\'appelant introuvable.');
      }
      await connectToLivekitRoom(roomName, token);
    } catch (err) {
      console.error('[-] Erreur connexion SFU chez l\'appelant:', err);
      alert('Erreur technique lors de la connexion de l\'appel.');
      endCall();
    } finally {
      isCallConnecting = false;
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
    if (timerEl) timerEl.textContent = 'Appel termine';
    setTimeout(() => { cleanupCall(); }, 1200);
  }

  function rejectCall() {
    stopRingtone();
    if (currentCall && window.socket) {
      window.socket.emit('call_rejected', {
        targetUserId: currentCall.targetUserId,
        reason: 'Refuse'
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
    if (timerEl) timerEl.textContent = 'Appel termine';
    setTimeout(() => { cleanupCall(); }, 500);
  }

  function toggleMuteMic() {
    if (!localAudioTrack) return;
    isMicMuted = !isMicMuted;
    if (isMicMuted) {
      localAudioTrack.mute();
    } else {
      localAudioTrack.unmute();
    }

    const btn = document.getElementById('btn-toggle-mic');
    const iconOn = document.getElementById('icon-mic-on');
    const iconOff = document.getElementById('icon-mic-off');

    if (btn) btn.classList.toggle('is-active-off', isMicMuted);
    if (iconOn) iconOn.style.display = isMicMuted ? 'none' : 'block';
    if (iconOff) iconOff.style.display = isMicMuted ? 'block' : 'none';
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

    // Reinitialisation des boutons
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
    isCallConnecting = false;
    if (callTimeoutTimer) {
      clearTimeout(callTimeoutTimer);
      callTimeoutTimer = null;
    }
    stopCallTimer();
    stopStatsPoller();
    stopRingtone();

    if (localAudioTrack) {
      try {
        localAudioTrack.stop();
      } catch (e) {}
      localAudioTrack = null;
      window.localAudioTrack = null;
    }

    if (remoteAudioTrack) {
      try {
        remoteAudioTrack.detach();
      } catch (e) {}
      remoteAudioTrack = null;
    }

    if (livekitRoom) {
      try {
        livekitRoom.disconnect();
      } catch (e) {}
      livekitRoom = null;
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
