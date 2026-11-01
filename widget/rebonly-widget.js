/**
 * RebOnly SOS Support Floating Widget (Upgraded v2.0)
 * Standalone embeddable script with elastic textarea, voice notes, file attachments & read receipts.
 */

(function () {
  function getPersistentGuestId() {
    try {
      let id = localStorage.getItem('rebonly_guest_id');
      if (!id) {
        id = 'student_' + Math.random().toString(36).substring(2, 8);
        localStorage.setItem('rebonly_guest_id', id);
      }
      return id;
    } catch (e) {
      return 'student_' + Math.random().toString(36).substring(2, 8);
    }
  }

  const defaultTrainerId = getPersistentGuestId();
  let defaultTitle = (document.title || 'Support Client').replace(/Campus/gi, 'Academy');

  const isSelf = typeof window !== 'undefined' && (window.location.hostname === 'chat.digiroys.com' || window.location.hostname === 'localhost');
  const defaultServerUrl = isSelf ? window.location.origin : 'https://chat.digiroys.com';

  const config = Object.assign(
    {
      serverUrl: defaultServerUrl,
      trainerName: 'Visiteur',
      trainerId: defaultTrainerId,
      courseTitle: defaultTitle,
      primaryColor: '#6366f1',
      sosColor: '#f43f5e',
      position: 'bottom-right' // 'bottom-right' | 'bottom-left'
    },
    window.RebOnlyConfig || window.DigiComWidgetConfig || {}
  );

  try {
    if (!config.widgetToken) {
      config.widgetToken = localStorage.getItem('rebonly_widget_token') || null;
    }
  } catch (e) {}

  let tokenPromise = null;
  function ensureWidgetToken() {
    if (config.widgetToken) {
      return Promise.resolve(config.widgetToken);
    }
    if (tokenPromise) return tokenPromise;

    tokenPromise = fetch(config.serverUrl + '/api/support/guest-token?guestId=' + encodeURIComponent(config.trainerId) + '&guestName=' + encodeURIComponent(config.trainerName))
      .then(res => res.json())
      .then(data => {
        if (data && data.success && data.token) {
          config.widgetToken = data.token;
          try {
            localStorage.setItem('rebonly_widget_token', data.token);
          } catch (e) {}
          return data.token;
        }
        return null;
      })
      .catch(err => {
        console.warn('[RebOnly Widget] Token fetch failed:', err);
        return null;
      });

    return tokenPromise;
  }

  if (config.courseTitle && typeof config.courseTitle === 'string') {
    config.courseTitle = config.courseTitle.replace(/Campus/gi, 'Academy');
  }

  let socket = null;
  let isOpen = false;
  let mediaRecorder = null;
  let audioChunks = [];
  let recordingTimer = null;
  let recordingSeconds = 0;

  // Generate styles
  const styles = `
    #rebonly-widget-root * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
    #rebonly-floating-btn {
      position: fixed;
      bottom: 20px;
      ${config.position === 'bottom-left' ? 'left: 20px;' : 'right: 20px;'}
      width: 96px;
      height: 96px;
      background: transparent !important;
      border: none !important;
      outline: none !important;
      box-shadow: none !important;
      border-radius: 0 !important;
      padding: 0 !important;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer !important;
      z-index: 99999999 !important;
      pointer-events: auto !important;
      transition: transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1);
      -webkit-appearance: none;
      appearance: none;
    }
    #rebonly-floating-btn img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: block;
      filter: drop-shadow(0 8px 20px rgba(0, 0, 0, 0.5));
      transition: transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1), filter 0.2s ease;
      pointer-events: none;
      user-select: none;
    }
    #rebonly-floating-btn:hover img {
      transform: scale(1.08);
      filter: drop-shadow(0 12px 26px rgba(0, 0, 0, 0.65));
    }
    #rebonly-floating-btn:active img {
      transform: scale(0.94);
    }

    #rebonly-floating-badge {
      position: absolute;
      top: -2px;
      right: -2px;
      background: #f43f5e;
      color: #ffffff;
      font-size: 11px;
      font-weight: 700;
      width: 24px;
      height: 24px;
      border-radius: 50%;
      display: none;
      align-items: center;
      justify-content: center;
      border: 2px solid #0f172a;
      box-shadow: 0 0 8px rgba(244, 63, 94, 0.7);
      z-index: 999999999 !important;
      animation: rebonlyBadgePop 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275);
    }
    @keyframes rebonlyBadgePop {
      0% { transform: scale(0); }
      100% { transform: scale(1); }
    }

    .rebonly-pulse img {
      animation: rebonlyPulseImg 1.6s infinite ease-in-out !important;
    }
    @keyframes rebonlyPulseImg {
      0% { transform: scale(1); filter: drop-shadow(0 8px 20px rgba(0, 0, 0, 0.5)); }
      50% { transform: scale(1.12); filter: drop-shadow(0 0 18px rgba(16, 185, 129, 0.7)); }
      100% { transform: scale(1); filter: drop-shadow(0 8px 20px rgba(0, 0, 0, 0.5)); }
    }

    /* Welcome Speech Bubble */
    #rebonly-welcome-bubble {
      position: fixed;
      bottom: 124px;
      ${config.position === 'bottom-left' ? 'left: 20px;' : 'right: 20px;'}
      z-index: 99999999 !important;
      background: #0f172a;
      border: 1px solid rgba(16, 185, 129, 0.45);
      color: #f1f5f9;
      padding: 10px 14px;
      padding-right: 28px;
      border-radius: 14px;
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.65), 0 0 16px rgba(16, 185, 129, 0.18);
      font-size: 12px;
      max-width: 250px;
      cursor: pointer;
      display: none;
      pointer-events: auto !important;
      animation: rebonlyBubbleSlide 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      transition: transform 0.2s ease, border-color 0.2s ease;
    }
    #rebonly-welcome-bubble:hover {
      transform: translateY(-2px);
      border-color: #10b981;
    }
    #rebonly-welcome-bubble::after {
      content: '';
      position: absolute;
      bottom: -7px;
      ${config.position === 'bottom-left' ? 'left: 42px;' : 'right: 42px;'}
      width: 12px;
      height: 12px;
      background: #0f172a;
      border-right: 1px solid rgba(16, 185, 129, 0.45);
      border-bottom: 1px solid rgba(16, 185, 129, 0.45);
      transform: rotate(45deg);
    }
    #rebonly-welcome-title {
      font-weight: 700;
      font-size: 12px;
      color: #34d399;
      margin-bottom: 3px;
    }
    #rebonly-welcome-text {
      font-size: 11.5px;
      color: #cbd5e1;
      line-height: 1.4;
    }
    #rebonly-welcome-close {
      position: absolute;
      top: 6px;
      right: 8px;
      background: none;
      border: none;
      color: #64748b;
      font-size: 13px;
      line-height: 1;
      padding: 3px;
      cursor: pointer;
      border-radius: 4px;
      transition: color 0.15s ease;
    }
    #rebonly-welcome-close:hover {
      color: #f1f5f9;
    }
    @keyframes rebonlyBubbleSlide {
      from { transform: translateY(12px) scale(0.92); opacity: 0; }
      to { transform: translateY(0) scale(1); opacity: 1; }
    }

    #rebonly-toast-tooltip {
      position: fixed;
      bottom: 80px;
      ${config.position === 'bottom-left' ? 'left: 20px;' : 'right: 20px;'}
      z-index: 99999999 !important;
      background: #0f172a;
      border: 1px solid rgba(244, 63, 94, 0.4);
      color: #e2e8f0;
      padding: 8px 12px;
      border-radius: 10px;
      box-shadow: 0 8px 20px rgba(0, 0, 0, 0.5);
      font-size: 11.5px;
      max-width: 250px;
      cursor: pointer;
      display: none;
      pointer-events: auto !important;
      animation: rebonlyToastSlide 0.3s ease-out;
    }
    @keyframes rebonlyToastSlide {
      from { transform: translateY(8px); opacity: 0; }
      to { transform: translateY(0); opacity: 1; }
    }

    #rebonly-chat-window {
      position: fixed;
      bottom: 80px;
      ${config.position === 'bottom-left' ? 'left: 20px;' : 'right: 20px;'}
      width: 330px;
      max-width: calc(100vw - 32px);
      height: 460px;
      max-height: calc(100vh - 100px);
      background: #0f172a;
      color: #f8fafc;
      border-radius: 16px;
      box-shadow: 0 16px 40px rgba(0, 0, 0, 0.65);
      border: none;
      display: none;
      flex-direction: column;
      overflow: hidden;
      z-index: 99999999 !important;
      pointer-events: auto !important;
      animation: rebonlyFadeIn 0.25s ease;
    }
    @keyframes rebonlyFadeIn {
      from { opacity: 0; transform: translateY(10px); }
      to { opacity: 1; transform: translateY(0); }
    }

    @media (max-width: 640px) {
      #rebonly-chat-window {
        width: min(360px, calc(100vw - 20px)) !important;
        height: min(420px, 58dvh, 58vh) !important;
        max-height: calc(100dvh - 96px) !important;
        bottom: 84px !important;
        right: 10px !important;
        left: auto !important;
        max-width: none !important;
        border-radius: 16px !important;
        box-shadow: 0 14px 40px rgba(0, 0, 0, 0.75), 0 0 0 1px rgba(16, 185, 129, 0.25) !important;
        border: none !important;
      }
    }

    .rebonly-header {
      background: linear-gradient(135deg, #1e293b, #0f172a);
      padding: 11px 14px;
      border: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .rebonly-header-title {
      font-weight: 600;
      font-size: 13.5px;
      display: flex;
      align-items: center;
      gap: 7px;
    }
    .rebonly-status-tag {
      font-size: 9.5px;
      background: rgba(16, 185, 129, 0.2);
      color: #10b981;
      padding: 2px 7px;
      border-radius: 8px;
      border: none;
    }
    .rebonly-close-btn {
      background: none;
      border: none;
      color: #94a3b8;
      font-size: 16px;
      cursor: pointer;
      padding: 3px;
    }
    .rebonly-close-btn:hover { color: #fff; }

    .rebonly-meta-bar {
      background: rgba(244, 63, 94, 0.08);
      border: none;
      padding: 6px 12px;
      font-size: 11px;
      color: #fda4af;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .rebonly-feed {
      flex: 1;
      padding: 10px 12px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 8px;
      background: #090d16;
      border: none;
      scrollbar-width: thin;
      scrollbar-color: transparent transparent;
      transition: scrollbar-color 0.25s ease;
    }
    .rebonly-feed:hover,
    .rebonly-feed:focus-within {
      scrollbar-color: rgba(16, 185, 129, 0.45) transparent;
    }

    /* Smart Scrollbar - Fond blanc supprimé, ultra-fine et discrète */
    #rebonly-chat-window *::-webkit-scrollbar,
    .rebonly-feed::-webkit-scrollbar,
    .rebonly-textarea::-webkit-scrollbar {
      width: 5px;
      height: 5px;
      background: transparent !important;
    }
    #rebonly-chat-window *::-webkit-scrollbar-track,
    .rebonly-feed::-webkit-scrollbar-track,
    .rebonly-textarea::-webkit-scrollbar-track {
      background: transparent !important;
      border-radius: 9999px;
    }
    #rebonly-chat-window *::-webkit-scrollbar-thumb,
    .rebonly-feed::-webkit-scrollbar-thumb,
    .rebonly-textarea::-webkit-scrollbar-thumb {
      background: transparent;
      border-radius: 9999px;
      transition: background 0.25s ease;
    }
    #rebonly-chat-window:hover *::-webkit-scrollbar-thumb,
    .rebonly-feed:hover::-webkit-scrollbar-thumb,
    .rebonly-textarea:hover::-webkit-scrollbar-thumb {
      background: rgba(16, 185, 129, 0.35);
    }
    #rebonly-chat-window *::-webkit-scrollbar-thumb:hover,
    .rebonly-feed::-webkit-scrollbar-thumb:hover,
    .rebonly-textarea::-webkit-scrollbar-thumb:hover {
      background: rgba(16, 185, 129, 0.8) !important;
    }
    #rebonly-chat-window *::-webkit-scrollbar-corner {
      background: transparent !important;
    }

    .rebonly-bubble-row {
      display: flex;
      flex-direction: column;
      max-width: 86%;
      position: relative;
      border: none;
    }
    .rebonly-bubble-row.other { align-self: flex-start; }
    .rebonly-bubble-row.me { align-self: flex-end; }

    .rebonly-bubble {
      padding: 8px 11px;
      border-radius: 12px;
      font-size: 12.5px;
      line-height: 1.4;
      word-break: break-word;
      position: relative;
      z-index: 2;
      will-change: transform;
      border: none;
    }
    .rebonly-swipe-indicator {
      position: absolute;
      top: 50%;
      transform: translateY(-50%) scale(0.3);
      width: 26px;
      height: 26px;
      border-radius: 50%;
      background: rgba(0, 168, 132, 0.2);
      border: 1px solid rgba(0, 168, 132, 0.45);
      color: #00a884;
      display: flex;
      align-items: center;
      justify-content: center;
      opacity: 0;
      pointer-events: none;
      z-index: 1;
      transition: background 0.15s ease, color 0.15s ease;
    }
    .rebonly-swipe-indicator.swipe-active {
      background: #00a884;
      border-color: #00a884;
      color: #ffffff;
      box-shadow: 0 0 10px rgba(0, 168, 132, 0.6);
    }
    .rebonly-bubble-row.other .rebonly-bubble {
      background: #1e293b;
      color: #f1f5f9;
      border-bottom-left-radius: 2px;
      border: none;
    }
    .rebonly-bubble-row.me .rebonly-bubble {
      background: #005c4b;
      color: #fff;
      border-bottom-right-radius: 2px;
      border: none;
    }

    .rebonly-msg-meta {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 4px;
      font-size: 9.5px;
      color: rgba(255, 255, 255, 0.5);
      margin-top: 2px;
      padding: 0 4px;
      border: none;
    }
    .rebonly-read-receipt {
      font-size: 10px;
    }
    .rebonly-read-receipt.read {
      color: #38bdf8;
    }

    /* Elastic Textarea & Action Bar */
    .rebonly-input-bar {
      padding: 8px 10px;
      background: #1e293b;
      border: none;
      display: flex;
      align-items: flex-end;
      gap: 5px;
      position: relative;
    }
    .rebonly-textarea {
      flex: 1;
      background: #0f172a;
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 14px;
      color: #fff;
      padding: 8px 12px;
      font-size: 13px;
      font-family: inherit;
      outline: none;
      resize: none;
      box-sizing: border-box;
      min-height: 36px;
      height: 36px;
      max-height: 125px;
      line-height: 1.4;
      overflow-y: hidden;
      box-shadow: none;
      transition: height 0.1s ease-out, border-color 0.2s ease;
    }
    .rebonly-textarea:focus {
      border-color: rgba(16, 185, 129, 0.5);
      outline: none;
      box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.15);
    }
    .rebonly-action-btn {
      width: 32px;
      height: 32px;
      border-radius: 50%;
      background: rgba(255, 255, 255, 0.06);
      border: none;
      color: #94a3b8;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
      transition: all 0.2s;
    }
    .rebonly-action-btn:hover {
      background: rgba(255, 255, 255, 0.15);
      color: #fff;
      border: none;
    }
    .rebonly-send-btn {
      width: 32px;
      height: 32px;
      border-radius: 50%;
      background: ${config.sosColor};
      border: none;
      color: #fff;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
    }

    /* Voice Recording Banner */
    .rebonly-voice-banner {
      display: none;
      flex: 1;
      align-items: center;
      justify-content: space-between;
      background: #331018;
      border: none;
      border-radius: 14px;
      padding: 5px 10px;
      color: #f43f5e;
      font-size: 11.5px;
      font-weight: 600;
    }
    .rebonly-rec-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #f43f5e;
      display: inline-block;
      animation: rebonlyBlink 1s infinite;
      margin-right: 5px;
      border: none;
    }
    @keyframes rebonlyBlink { 0%, 100% { opacity: 1; } 50% { opacity: 0.3; } }

    .rebonly-media-img {
      max-width: 100%;
      border-radius: 8px;
      margin-top: 4px;
      cursor: pointer;
      border: none;
    }
    .rebonly-file-card {
      display: flex;
      align-items: center;
      gap: 7px;
      background: rgba(255,255,255,0.08);
      padding: 6px 9px;
      border-radius: 8px;
      margin-top: 4px;
      color: #fff;
      text-decoration: none;
      font-size: 11.5px;
      border: none;
    }
    
    .rebonly-bubble.is-image-only {
      padding: 0 !important;
      background: transparent !important;
      border: none !important;
      box-shadow: none !important;
      max-width: 100%;
    }
    .rebonly-bubble.is-image-only .rebonly-media-img {
      margin: 0 !important;
      display: block;
      border-radius: 12px;
      max-width: 100%;
      max-height: 320px;
      object-fit: cover;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.4);
      border: 1px solid rgba(255, 255, 255, 0.12);
      cursor: pointer;
      transition: transform 0.2s ease, box-shadow 0.2s ease;
    }
    .rebonly-bubble.is-image-only .rebonly-media-img:hover {
      transform: scale(1.02);
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.55);
    }

    .rebonly-bubble.has-voice {
      min-width: 220px;
      padding: 9px 12px;
    }
    .rebonly-voice-card {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      user-select: none;
    }
    .rebonly-voice-play-btn {
      width: 36px;
      height: 36px;
      border-radius: 50%;
      background: #00a884;
      color: #ffffff;
      border: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
      transition: transform 0.15s ease, background 0.15s ease;
      box-shadow: 0 2px 6px rgba(0, 0, 0, 0.25);
    }
    .rebonly-bubble-row.other .rebonly-voice-play-btn {
      background: #38bdf8;
    }
    .rebonly-voice-play-btn:hover {
      transform: scale(1.06);
    }
    .rebonly-voice-play-btn:active {
      transform: scale(0.95);
    }
    .rebonly-voice-body {
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 5px;
      min-width: 0;
    }
    .rebonly-voice-waveform {
      position: relative;
      height: 8px;
      background: rgba(255, 255, 255, 0.2);
      border-radius: 4px;
      cursor: pointer;
      overflow: hidden;
    }
    .rebonly-voice-fill {
      position: absolute;
      left: 0;
      top: 0;
      bottom: 0;
      width: 0%;
      background: #00a884;
      border-radius: 4px;
      transition: width 0.08s linear;
    }
    .rebonly-bubble-row.other .rebonly-voice-fill {
      background: #38bdf8;
    }
    .rebonly-voice-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 10.5px;
      color: rgba(255, 255, 255, 0.75);
      font-variant-numeric: tabular-nums;
    }
  `;

  function init() {
    if (!document.body) {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
      } else {
        setTimeout(init, 50);
      }
      return;
    }
    if (document.getElementById('rebonly-widget-root')) return;

    // Inject style
    const styleEl = document.createElement('style');
    styleEl.textContent = styles;
    document.head.appendChild(styleEl);

    // Create Container
    const root = document.createElement('div');
    root.id = 'rebonly-widget-root';
    root.innerHTML = `
      <div id="rebonly-floating-wrap" style="position: fixed; bottom: 20px; ${config.position === 'bottom-left' ? 'left: 20px;' : 'right: 20px;'} z-index: 99999999; display: inline-block;">
        <button id="rebonly-floating-btn" title="Besoin d'aide ? Support DigiCom" aria-label="Support DigiCom">
          <img src="${config.serverUrl}/img/bot.png" alt="DigiCom" width="96" height="96" loading="eager">
        </button>
        <span id="rebonly-floating-badge">0</span>
      </div>

      <div id="rebonly-welcome-bubble">
        <button type="button" id="rebonly-welcome-close" aria-label="Fermer" title="Fermer">✕</button>
        <div id="rebonly-welcome-title">Assistance DigiCom</div>
        <div id="rebonly-welcome-text">Une question ? Échangez en direct avec nous !</div>
      </div>

      <div id="rebonly-toast-tooltip">
        <div style="font-weight: 700; font-size: 11.5px; color: #38bdf8; margin-bottom: 2px;">Support DigiCom</div>
        <div id="rebonly-toast-body" style="font-size: 11px; color: #cbd5e1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">Nouveau message du support...</div>
      </div>
      <div id="rebonly-chat-window">
        <div class="rebonly-header">
          <div class="rebonly-header-title">
            <div style="display:flex;align-items:center;gap:5px;"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#f43f5e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"></polygon><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg><span>SOS Support Direct</span></div>
            <span class="rebonly-status-tag">En ligne</span>
          </div>
          <button class="rebonly-close-btn" id="rebonly-close">✕</button>
        </div>

        <div class="rebonly-feed" id="rebonly-feed">
          <div class="rebonly-bubble-row other">
            <div class="rebonly-bubble">Bonjour ${escapeText(config.trainerName)}. En quoi pouvons-nous vous aider ? Écrivez votre message ou envoyez une note vocale. Le support vous répond en direct sous 15 secondes, ou accédez directement à <a href="https://chat.digiroys.com/?invite=roys" target="_blank" style="color: #38bdf8; font-weight: 600; text-decoration: underline;">chat.digiroys.com</a>.</div>
          </div>
        </div>

        <div class="rebonly-typing-bar" id="rebonly-typing-bar" style="display: none; padding: 4px 12px; font-size: 10.5px; color: #10b981; font-style: italic; background: rgba(16, 185, 129, 0.08); border: none;">Support DigiCom est en train d'écrire...</div>

        <div class="rebonly-reply-bar" id="rebonly-reply-bar" style="display: none; padding: 4px 10px; background: rgba(0, 168, 132, 0.12); border-left: 3px solid #00a884; font-size: 11px; align-items: center; justify-content: space-between; flex-shrink: 0;">
          <div style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #cbd5e1; font-size: 11px;">
            <strong style="color: #00a884;">Réponse :</strong> <span id="rebonly-reply-text"></span>
          </div>
          <button type="button" id="rebonly-cancel-reply" style="background: none; border: none; color: #94a3b8; cursor: pointer; padding: 0 4px; font-size: 13px;">✕</button>
        </div>

        <form class="rebonly-input-bar" id="rebonly-form">
          <input type="file" id="rebonly-file-input" accept="image/*,application/pdf" style="display: none;">
          <button type="button" class="rebonly-action-btn" id="rebonly-attach-btn" title="Joindre une photo ou un PDF"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"></path></svg></button>
          <button type="button" class="rebonly-action-btn" id="rebonly-mic-btn" title="Enregistrer une note vocale"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line></svg></button>
          
          <div class="rebonly-voice-banner" id="rebonly-voice-banner">
            <span><span class="rebonly-rec-dot"></span><span id="rebonly-rec-timer">00:00</span></span>
            <div style="display: flex; gap: 5px; align-items: center;">
              <button type="button" id="rebonly-cancel-rec" style="background: none; border: none; color: #94a3b8; cursor: pointer; display: flex; align-items: center;"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></button>
              <button type="button" id="rebonly-send-rec" style="background: #10b981; border: none; color: #fff; border-radius: 8px; padding: 2px 8px; cursor: pointer; font-size: 11.5px;">Envoyer</button>
            </div>
          </div>

          <textarea class="rebonly-textarea" id="rebonly-input" placeholder="Message d'urgence..." rows="1" autocomplete="off"></textarea>
          <button type="submit" class="rebonly-send-btn" id="rebonly-submit-btn"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg></button>
        </form>
      </div>
    `;
    document.body.appendChild(root);

    const btn = document.getElementById('rebonly-floating-btn');
    const win = document.getElementById('rebonly-chat-window');
    const closeBtn = document.getElementById('rebonly-close');
    const form = document.getElementById('rebonly-form');
    const textarea = document.getElementById('rebonly-input');
    const attachBtn = document.getElementById('rebonly-attach-btn');
    const fileInput = document.getElementById('rebonly-file-input');
    const micBtn = document.getElementById('rebonly-mic-btn');
    const voiceBanner = document.getElementById('rebonly-voice-banner');
    const cancelRecBtn = document.getElementById('rebonly-cancel-rec');
    const sendRecBtn = document.getElementById('rebonly-send-rec');
    const recTimer = document.getElementById('rebonly-rec-timer');
    const toastTooltip = document.getElementById('rebonly-toast-tooltip');
    const welcomeBubble = document.getElementById('rebonly-welcome-bubble');
    const welcomeCloseBtn = document.getElementById('rebonly-welcome-close');

    let unreadWidgetCount = 0;

    function openChatWindow() {
      ensureSocketConnected();
      win.style.display = 'flex';
      btn.classList.remove('rebonly-pulse');
      const badge = document.getElementById('rebonly-floating-badge');
      if (badge) {
        badge.style.display = 'none';
        badge.textContent = '0';
      }
      if (toastTooltip) toastTooltip.style.display = 'none';
      if (welcomeBubble) welcomeBubble.style.display = 'none';
      unreadWidgetCount = 0;
      
      // Sur mobile, ne pas forcer le focus pour éviter le pop agressif du clavier virtuel
      const isMobile = window.innerWidth <= 640 || ('ontouchstart' in window) || /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
      if (!isMobile) {
        textarea.focus();
      }
      const feed = document.getElementById('rebonly-feed');
      if (feed) feed.scrollTop = feed.scrollHeight;
    }

    // Auto display welcome speech bubble after 2.2 seconds if chat not opened
    setTimeout(() => {
      try {
        if (win.style.display !== 'flex' && welcomeBubble && !sessionStorage.getItem('rebonly_welcome_dismissed')) {
          welcomeBubble.style.display = 'block';
        }
      } catch (e) {}
    }, 2200);

    if (welcomeCloseBtn) {
      welcomeCloseBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (welcomeBubble) welcomeBubble.style.display = 'none';
        try { sessionStorage.setItem('rebonly_welcome_dismissed', '1'); } catch (e) {}
      });
    }

    if (welcomeBubble) {
      welcomeBubble.addEventListener('click', () => {
        if (welcomeBubble) welcomeBubble.style.display = 'none';
        try { sessionStorage.setItem('rebonly_welcome_dismissed', '1'); } catch (e) {}
        openChatWindow();
      });
    }

    btn.addEventListener('click', () => {
      if (win.style.display === 'flex') {
        win.style.display = 'none';
      } else {
        openChatWindow();
      }
    });

    // Gestion adaptative du clavier virtuel mobile via visualViewport
    if (window.visualViewport) {
      let isKeyboardOpen = false;
      const handleVisualResize = () => {
        if (!win || win.style.display !== 'flex') return;
        if (window.innerWidth <= 640) {
          const vv = window.visualViewport;
          const keyboardHeight = window.innerHeight - vv.height;
          if (keyboardHeight > 80) {
            // Clavier virtuel déployé
            isKeyboardOpen = true;
            win.style.bottom = `${keyboardHeight + 8}px`;
            win.style.height = `${Math.min(290, vv.height - 16)}px`;
            const feed = document.getElementById('rebonly-feed');
            if (feed) feed.scrollTop = feed.scrollHeight;
          } else if (isKeyboardOpen) {
            // Clavier virtuel fermé
            isKeyboardOpen = false;
            win.style.bottom = '';
            win.style.height = '';
          }
        }
      };
      window.visualViewport.addEventListener('resize', handleVisualResize);
      window.visualViewport.addEventListener('scroll', handleVisualResize);
    }

    textarea.addEventListener('focus', () => {
      if (window.innerWidth <= 640) {
        setTimeout(() => {
          const feed = document.getElementById('rebonly-feed');
          if (feed) feed.scrollTop = feed.scrollHeight;
        }, 300);
      }
    });

    if (toastTooltip) {
      toastTooltip.addEventListener('click', () => {
        openChatWindow();
      });
    }

    let lastTypingEmit = 0;

    // Fonction élastique fluide et dynamique pour la zone de saisie
    function autoExpandTextarea() {
      if (!textarea) return;
      textarea.style.height = 'auto';
      const scrollHeight = textarea.scrollHeight;
      const minHeight = 36;
      const maxHeight = 125;

      if (scrollHeight > maxHeight) {
        textarea.style.height = maxHeight + 'px';
        textarea.style.overflowY = 'auto';
      } else {
        const nextHeight = Math.max(minHeight, scrollHeight);
        textarea.style.height = nextHeight + 'px';
        textarea.style.overflowY = 'hidden';
      }

      const feed = document.getElementById('rebonly-feed');
      if (feed) feed.scrollTop = feed.scrollHeight;
    }

    textarea.addEventListener('input', () => {
      autoExpandTextarea();

      const now = Date.now();
      if (now - lastTypingEmit > 1500) {
        lastTypingEmit = now;
        if (socket) {
          socket.emit('typing', {
            channel: 'support',
            senderId: config.trainerId,
            senderName: config.trainerName
          });
        }
      }
    });

    textarea.addEventListener('paste', () => {
      setTimeout(autoExpandTextarea, 0);
    });

    textarea.addEventListener('cut', () => {
      setTimeout(autoExpandTextarea, 0);
    });

    let activeReply = null;
    function setWidgetReply(msgId, senderName, snippet) {
      activeReply = { id: msgId, senderName: senderName || 'Support', snippet: snippet || 'Message' };
      const bar = document.getElementById('rebonly-reply-bar');
      const textEl = document.getElementById('rebonly-reply-text');
      if (bar && textEl) {
        textEl.textContent = (activeReply.senderName ? activeReply.senderName + ': ' : '') + activeReply.snippet;
        bar.style.display = 'flex';
      }
      if (textarea) textarea.focus();
    }

    function clearWidgetReply() {
      activeReply = null;
      const bar = document.getElementById('rebonly-reply-bar');
      if (bar) bar.style.display = 'none';
    }

    const cancelReplyBtn = document.getElementById('rebonly-cancel-reply');
    if (cancelReplyBtn) {
      cancelReplyBtn.addEventListener('click', clearWidgetReply);
    }

    function submitCurrentText() {
      const text = textarea.value.trim();
      if (!text) return;
      textarea.value = '';
      textarea.style.height = '36px';
      textarea.style.overflowY = 'hidden';

      if (activeReply) {
        const payload = {
          type: 'text',
          text: text,
          replyTo: {
            id: activeReply.id,
            senderName: activeReply.senderName,
            previewText: activeReply.snippet,
            text: activeReply.snippet
          }
        };
        sendSOS(JSON.stringify(payload));
        clearWidgetReply();
      } else {
        sendSOS(text);
      }
    }

    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        submitCurrentText();
        return false;
      }
    });

    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      win.style.display = 'none';
    });

    // Swipe-to-Reply on widget bubbles
    let widgetActiveRow = null;
    let widgetActiveBubble = null;
    let widgetStartX = 0;
    let widgetStartY = 0;
    let widgetIsSwiping = false;
    let widgetDirLocked = null;
    let widgetIndicatorEl = null;
    let widgetHasVibrated = false;

    const onWidgetGestureStart = (target, clientX, clientY) => {
      if (!target) return;
      if (target.closest('button') || target.closest('a') || target.closest('audio') || target.closest('input')) return;
      const row = target.closest('.rebonly-bubble-row');
      if (!row) return;
      const bubble = row.querySelector('.rebonly-bubble') || row;

      widgetActiveRow = row;
      widgetActiveBubble = bubble;
      widgetStartX = clientX;
      widgetStartY = clientY;
      widgetIsSwiping = false;
      widgetDirLocked = null;
      widgetHasVibrated = false;
      widgetActiveBubble.style.transition = 'none';

      widgetIndicatorEl = widgetActiveRow.querySelector('.rebonly-swipe-indicator');
      if (!widgetIndicatorEl) {
        widgetIndicatorEl = document.createElement('div');
        widgetIndicatorEl.className = 'rebonly-swipe-indicator';
        widgetIndicatorEl.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 17 4 12 9 7"></polyline><path d="M20 18v-2a4 4 0 0 0-4-4H4"></path></svg>`;
        widgetActiveRow.appendChild(widgetIndicatorEl);
      }
      widgetIndicatorEl.style.transition = 'none';
      widgetIndicatorEl.style.opacity = '0';
      widgetIndicatorEl.style.transform = 'translateY(-50%) scale(0.3)';
    };

    const onWidgetGestureMove = (clientX, clientY) => {
      if (!widgetActiveRow || !widgetActiveBubble) return;
      const deltaX = clientX - widgetStartX;
      const deltaY = clientY - widgetStartY;

      if (widgetDirLocked === null) {
        if (Math.abs(deltaY) > Math.abs(deltaX)) {
          widgetDirLocked = true;
        } else if (Math.abs(deltaX) > 6 && Math.abs(deltaX) > Math.abs(deltaY)) {
          widgetDirLocked = false;
          widgetIsSwiping = true;
        }
      }

      if (widgetDirLocked === true) return;

      if (widgetIsSwiping) {
        const isSwipeRight = deltaX >= 0;
        const dampedX = Math.sign(deltaX) * Math.min(Math.abs(deltaX) * 0.58, 60);
        widgetActiveBubble.style.transform = `translateX(${dampedX}px)`;

        if (widgetIndicatorEl) {
          const bubbleLeft = widgetActiveBubble.offsetLeft;
          const bubbleTop = widgetActiveBubble.offsetTop + (widgetActiveBubble.offsetHeight / 2);

          if (isSwipeRight) {
            widgetIndicatorEl.style.left = `${Math.max(2, bubbleLeft - 4)}px`;
            widgetIndicatorEl.style.right = 'auto';
          } else {
            widgetIndicatorEl.style.left = 'auto';
            widgetIndicatorEl.style.right = `${Math.max(2, widgetActiveRow.offsetWidth - (bubbleLeft + widgetActiveBubble.offsetWidth) - 4)}px`;
          }
          widgetIndicatorEl.style.top = `${bubbleTop}px`;

          const absDamped = Math.abs(dampedX);
          const progress = Math.min(absDamped / 36, 1);
          widgetIndicatorEl.style.opacity = progress;
          widgetIndicatorEl.style.transform = `translateY(-50%) scale(${0.4 + (progress * 0.6)})`;

          if (absDamped >= 36) {
            widgetIndicatorEl.classList.add('swipe-active');
            if (!widgetHasVibrated) {
              widgetHasVibrated = true;
              if (navigator.vibrate) try { navigator.vibrate(30); } catch (e) {}
            }
          } else {
            widgetIndicatorEl.classList.remove('swipe-active');
            widgetHasVibrated = false;
          }
        }
      }
    };

    const onWidgetGestureEnd = () => {
      if (!widgetActiveRow || !widgetActiveBubble) return;
      const currentRow = widgetActiveRow;
      const currentBubble = widgetActiveBubble;
      const currentIndicator = widgetIndicatorEl;
      const shouldReply = widgetHasVibrated;

      if (widgetIsSwiping) {
        currentBubble.style.transition = 'transform 0.26s cubic-bezier(0.18, 0.89, 0.32, 1.28)';
        currentBubble.style.transform = 'translateX(0px)';

        if (currentIndicator) {
          currentIndicator.style.transition = 'opacity 0.2s ease, transform 0.2s ease';
          currentIndicator.style.opacity = '0';
          currentIndicator.style.transform = 'translateY(-50%) scale(0.3)';
          currentIndicator.classList.remove('swipe-active');
        }

        if (shouldReply) {
          const text = currentRow._msgText || currentBubble.textContent || 'Message';
          const author = currentRow._msgAuthor || (currentRow.classList.contains('me') ? config.trainerName : 'Support DigiCom');
          setWidgetReply(currentRow._msgId || null, author, text);
        }

        setTimeout(() => {
          if (currentBubble) {
            currentBubble.style.transition = '';
            currentBubble.style.transform = '';
          }
          if (currentIndicator && currentIndicator.parentNode) {
            currentIndicator.remove();
          }
        }, 280);
      }

      widgetActiveRow = null;
      widgetActiveBubble = null;
      widgetIsSwiping = false;
      widgetDirLocked = null;
      widgetHasVibrated = false;
      widgetIndicatorEl = null;
    };

    const widgetFeed = document.getElementById('rebonly-feed');
    if (widgetFeed) {
      widgetFeed.addEventListener('touchstart', (e) => {
        if (e.touches && e.touches[0]) onWidgetGestureStart(e.target, e.touches[0].clientX, e.touches[0].clientY);
      }, { passive: true });
      widgetFeed.addEventListener('touchmove', (e) => {
        if (e.touches && e.touches[0]) onWidgetGestureMove(e.touches[0].clientX, e.touches[0].clientY);
      }, { passive: true });
      widgetFeed.addEventListener('touchend', onWidgetGestureEnd, { passive: true });
      widgetFeed.addEventListener('touchcancel', onWidgetGestureEnd, { passive: true });
      widgetFeed.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        onWidgetGestureStart(e.target, e.clientX, e.clientY);
      });
      window.addEventListener('mousemove', (e) => {
        onWidgetGestureMove(e.clientX, e.clientY);
      });
      window.addEventListener('mouseup', onWidgetGestureEnd);
    }

    // File Upload Handler
    attachBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async (e) => {
      let file = e.target.files[0];
      if (!file) return;
      fileInput.value = '';

      if (file.type && file.type.startsWith('image/')) {
        try {
          file = await compressWidgetImage(file);
        } catch (err) {}
      }

      const formData = new FormData();
      formData.append('file', file);

      try {
        const token = await ensureWidgetToken();
        const uploadHeaders = {};
        if (token || config.widgetToken) {
          uploadHeaders['Authorization'] = 'Bearer ' + (token || config.widgetToken);
        }
        const res = await fetch(config.serverUrl + '/api/upload', {
          method: 'POST',
          headers: uploadHeaders,
          body: formData
        });
        const data = await res.json();
        if (data.success && data.url) {
          const isImg = file.type.startsWith('image/');
          const isPdf = file.type === 'application/pdf';
          const msgPayload = {
            type: isImg ? 'image' : (isPdf ? 'pdf' : 'file'),
            url: data.url,
            fileName: data.fileName,
            text: isImg ? '' : (isPdf ? `[Document] ${data.fileName}` : `[Fichier] ${data.fileName}`)
          };
          sendSOS(JSON.stringify(msgPayload));
        }
      } catch (err) {
        console.error('[RebOnly Widget] File upload failed:', err);
      }
    });

    // Voice Recorder Handler
    let recTypingInterval = null;

    function emitWidgetVoiceSignal(isRec) {
      if (socket) {
        socket.emit('typing', {
          channel: 'support',
          senderId: config.trainerId,
          senderName: config.trainerName,
          isTyping: isRec,
          isRecordingVoice: isRec,
          action: isRec ? 'recording_voice' : 'stop'
        });
      }
    }

    micBtn.addEventListener('click', async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaRecorder = new MediaRecorder(stream);
        audioChunks = [];

        mediaRecorder.ondataavailable = (e) => {
          if (e.data.size > 0) audioChunks.push(e.data);
        };

        mediaRecorder.start();
        recordingSeconds = 0;
        recTimer.textContent = '00:00';

        // Emit voice recording signal immediately and periodically
        emitWidgetVoiceSignal(true);
        if (recTypingInterval) clearInterval(recTypingInterval);
        recTypingInterval = setInterval(() => emitWidgetVoiceSignal(true), 1500);

        recordingTimer = setInterval(() => {
          recordingSeconds++;
          const mins = String(Math.floor(recordingSeconds / 60)).padStart(2, '0');
          const secs = String(recordingSeconds % 60).padStart(2, '0');
          recTimer.textContent = `${mins}:${secs}`;
        }, 1000);

        voiceBanner.style.display = 'flex';
        textarea.style.display = 'none';
        attachBtn.style.display = 'none';
        micBtn.style.display = 'none';
      } catch (err) {
        alert('Veuillez autoriser le microphone pour enregistrer une note vocale.');
      }
    });

    function resetVoiceUI() {
      if (recTypingInterval) {
        clearInterval(recTypingInterval);
        recTypingInterval = null;
      }
      emitWidgetVoiceSignal(false);
      if (recordingTimer) clearInterval(recordingTimer);
      voiceBanner.style.display = 'none';
      textarea.style.display = 'block';
      attachBtn.style.display = 'flex';
      micBtn.style.display = 'flex';
      if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        mediaRecorder.stream.getTracks().forEach(t => t.stop());
      }
    }

    cancelRecBtn.addEventListener('click', () => {
      resetVoiceUI();
    });

    sendRecBtn.addEventListener('click', () => {
      if (!mediaRecorder || sendRecBtn.disabled) return;
      sendRecBtn.disabled = true;
      cancelRecBtn.disabled = true;
      sendRecBtn.innerHTML = `
        <svg style="animation: spin 0.8s linear infinite;" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <line x1="12" y1="2" x2="12" y2="6"></line><line x1="12" y1="18" x2="12" y2="22"></line>
          <line x1="4.93" y1="4.93" x2="7.76" y2="7.76"></line><line x1="16.24" y1="16.24" x2="19.07" y2="19.07"></line>
          <line x1="2" y1="12" x2="6" y2="12"></line><line x1="18" y1="12" x2="22" y2="12"></line>
        </svg>
      `;
      recTimer.textContent = 'Envoi...';

      mediaRecorder.onstop = async () => {
        const audioBlob = new Blob(audioChunks, { type: 'audio/webm' });
        const formData = new FormData();
        formData.append('file', audioBlob, `voice_${Date.now()}.webm`);

        try {
          const token = await ensureWidgetToken();
          const uploadHeaders = {};
          if (token || config.widgetToken) {
            uploadHeaders['Authorization'] = 'Bearer ' + (token || config.widgetToken);
          }
          const res = await fetch(config.serverUrl + '/api/upload', {
            method: 'POST',
            headers: uploadHeaders,
            body: formData
          });
          const data = await res.json();
          if (data.success && data.url) {
            const msgPayload = {
              type: 'audio',
              url: data.url,
              text: 'Note vocale'
            };
            sendSOS(JSON.stringify(msgPayload));
          }
        } catch (err) {
          console.error('[RebOnly Widget] Audio upload failed:', err);
        }
        sendRecBtn.disabled = false;
        cancelRecBtn.disabled = false;
        sendRecBtn.innerHTML = `
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="20 6 9 17 4 12"></polyline>
          </svg>
        `;
        resetVoiceUI();
      };
      mediaRecorder.stop();
    });

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      e.stopPropagation();
      submitCurrentText();
      return false;
    });

    // Eagerly connect socket and authenticate guest token in background
    ensureWidgetToken();
    ensureSocketConnected();
  }

  const pendingQueue = [];

  function ensureSocketConnected() {
    if (socket) return;

    function connect() {
      if (socket) return;
      socket = window.io(config.serverUrl, {
        reconnection: true,
        reconnectionAttempts: 15,
        reconnectionDelay: 1000,
        query: { userId: config.trainerId }
      });

      socket.on('connect', () => {
        ensureWidgetToken().then(token => {
          socket.emit('authenticate', {
            token: token || config.widgetToken || null,
            id: config.trainerId,
            username: config.trainerName,
            role: 'guest_support'
          });
          socket.emit('join_support', { senderId: config.trainerId });

          // Deliver all pending messages queued before socket was ready
          while (pendingQueue.length > 0) {
            const queued = pendingQueue.shift();
            socket.emit('trainer_message', queued);
          }

          // Load widget chat history for persistent student ID
          const histHeaders = {};
          if (token || config.widgetToken) {
            histHeaders['Authorization'] = 'Bearer ' + (token || config.widgetToken);
          }
          fetch(config.serverUrl + '/api/history/support?senderId=' + encodeURIComponent(config.trainerId), {
            headers: histHeaders
          })
            .then(res => res.json())
            .then(data => {
              if (data.messages && data.messages.length > 0) {
                const feed = document.getElementById('rebonly-feed');
                if (feed) {
                  feed.innerHTML = ''; // Clear default greeting
                  data.messages.forEach(m => {
                    const isMe = m.senderId === config.trainerId || m.sender_id === config.trainerId;
                    appendMessage(m.content, isMe ? 'me' : 'other', m.is_read || m.isRead, m.id);
                  });
                }
              }
            }).catch(err => { });
        });
      });

      socket.on('support_message', (msg) => {
        const msgSender = msg.senderId || msg.sender_id;
        const msgReceiver = msg.receiverId || msg.receiver_id;

        // Strict Privacy Check: Formateur only sees messages meant for them!
        const isForMe = (msgSender === config.trainerId || msgReceiver === config.trainerId);
        if (!isForMe) {
          return;
        }

        const isFromOther = msgSender !== config.trainerId;
        if (isFromOther) {
          appendMessage(msg.content, 'other', msg.is_read || msg.isRead, msg.id);
          playNotificationSound();

          const winEl = document.getElementById('rebonly-chat-window');
          if (winEl && winEl.style.display !== 'flex') {
            unreadWidgetCount++;
            const badge = document.getElementById('rebonly-floating-badge');
            const floatBtn = document.getElementById('rebonly-floating-btn');
            const toast = document.getElementById('rebonly-toast-tooltip');
            const toastBody = document.getElementById('rebonly-toast-body');

            if (badge) {
              badge.textContent = unreadWidgetCount > 99 ? '99+' : unreadWidgetCount;
              badge.style.display = 'flex';
            }
            if (floatBtn) {
              floatBtn.classList.add('rebonly-pulse');
            }
            if (toast && toastBody) {
              let textSnippet = typeof msg.content === 'object' ? (msg.content.text || 'Nouveau fichier') : msg.content;
              if (typeof textSnippet === 'string' && (textSnippet.startsWith('{') || textSnippet.startsWith('&quot;{'))) {
                try {
                  const inner = JSON.parse(textSnippet.replace(/&quot;/g, '"'));
                  textSnippet = inner.text || 'Nouveau message';
                } catch (e) { }
              }
              toastBody.textContent = textSnippet;
              toast.style.display = 'block';
              clearTimeout(window.rebonlyToastTimeout);
              window.rebonlyToastTimeout = setTimeout(() => {
                toast.style.display = 'none';
              }, 6000);
            }
          }
        }
      });

      // Listen for Read Receipt from Admin
      socket.on('support_read_receipt', () => {
        const wrappers = document.querySelectorAll('.rebonly-read-receipt-wrapper');
        wrappers.forEach(el => {
          el.innerHTML = `<svg class="rebonly-read-icon read" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>`;
        });
      });

      // Listen for Typing & Voice recording indicator from Admin
      socket.on('typing', (data) => {
        const bar = document.getElementById('rebonly-typing-bar');
        if (bar) {
          if (data.isTyping === false || data.action === 'stop') {
            bar.style.display = 'none';
            return;
          }
          bar.style.display = 'block';
          if (data.isRecordingVoice || data.action === 'recording_voice') {
            bar.innerHTML = `<span style="display:inline-flex;align-items:center;gap:5px;"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="color:#ef4444;"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line></svg> <strong>${data.senderName || 'Le support'}</strong> enregistre un vocal...</span>`;
          } else {
            bar.textContent = `${data.senderName || 'Le support'} est en train d'écrire...`;
          }
          clearTimeout(window.rebonlyTypingTimeout);
          window.rebonlyTypingTimeout = setTimeout(() => {
            bar.style.display = 'none';
          }, 2500);
        }
      });
    }

    if (typeof window.io === 'undefined') {
      const script = document.createElement('script');
      script.src = config.serverUrl + '/socket.io/socket.io.js';
      script.onload = connect;
      document.head.appendChild(script);
    } else {
      connect();
    }
  }

  function sendSOS(text) {
    const msgId = 'sos_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5);
    const payload = {
      id: msgId,
      senderId: config.trainerId,
      senderName: config.trainerName,
      content: text,
      contextData: {
        trainerId: config.trainerId,
        trainerName: config.trainerName,
        courseTitle: config.courseTitle,
        pageUrl: window.location.href
      }
    };

    if (socket && socket.connected) {
      socket.emit('trainer_message', payload);
    } else {
      pendingQueue.push(payload);
      ensureSocketConnected();

      // Reliable HTTP fallback after 3.5s if socket didn't connect
      setTimeout(() => {
        const idx = pendingQueue.findIndex(p => p.id === msgId);
        if (idx !== -1) {
          pendingQueue.splice(idx, 1);
          fetch(config.serverUrl + '/api/support/guest-message', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              senderId: config.trainerId,
              name: config.trainerName,
              message: typeof text === 'string' ? text : JSON.stringify(text),
              courseTitle: config.courseTitle,
              pageUrl: window.location.href
            })
          }).catch(e => console.warn('[RebOnly Widget] HTTP Fallback error:', e));
        }
      }, 3500);
    }

    appendMessage(text, 'me', 0, msgId);
  }

  
  window.rebonlyToggleAudio = function(id) {
    var audio = document.getElementById("rebonly_audio_" + id);
    var playIcon = document.getElementById("rebonly_play_" + id);
    var pauseIcon = document.getElementById("rebonly_pause_" + id);
    if (!audio) return;

    // Pause any other playing voice notes
    document.querySelectorAll("audio[id^='rebonly_audio_']").forEach(function(a) {
      if (a !== audio && !a.paused) {
        a.pause();
        var oId = a.id.replace("rebonly_audio_", "");
        var p1 = document.getElementById("rebonly_play_" + oId);
        var p2 = document.getElementById("rebonly_pause_" + oId);
        if (p1) p1.style.display = "inline";
        if (p2) p2.style.display = "none";
      }
    });

    if (audio.paused) {
      audio.play().then(function() {
        if (playIcon) playIcon.style.display = "none";
        if (pauseIcon) pauseIcon.style.display = "inline";
      }).catch(function() {});
    } else {
      audio.pause();
      if (playIcon) playIcon.style.display = "inline";
      if (pauseIcon) pauseIcon.style.display = "none";
    }

    if (!audio._hasCustomEvents) {
      audio._hasCustomEvents = true;
      audio.addEventListener("timeupdate", function() {
        var fill = document.getElementById("rebonly_fill_" + id);
        var timeEl = document.getElementById("rebonly_time_" + id);
        if (audio.duration && !isNaN(audio.duration) && isFinite(audio.duration)) {
          var pct = (audio.currentTime / audio.duration) * 100;
          if (fill) fill.style.width = pct + "%";
          if (timeEl) {
            var m = Math.floor(audio.currentTime / 60);
            var s = Math.floor(audio.currentTime % 60).toString().padStart(2, "0");
            timeEl.textContent = m + ":" + s;
          }
        }
      });
      audio.addEventListener("ended", function() {
        if (playIcon) playIcon.style.display = "inline";
        if (pauseIcon) pauseIcon.style.display = "none";
        var fill = document.getElementById("rebonly_fill_" + id);
        if (fill) fill.style.width = "0%";
      });
      audio.addEventListener("loadedmetadata", function() {
        var timeEl = document.getElementById("rebonly_time_" + id);
        if (timeEl && audio.duration && !isNaN(audio.duration) && isFinite(audio.duration)) {
          var m = Math.floor(audio.duration / 60);
          var s = Math.floor(audio.duration % 60).toString().padStart(2, "0");
          timeEl.textContent = m + ":" + s;
        }
      });
    }
  };

  window.rebonlySeekAudio = function(e, id) {
    var audio = document.getElementById("rebonly_audio_" + id);
    if (!audio || !audio.duration || isNaN(audio.duration)) return;
    var rect = e.currentTarget.getBoundingClientRect();
    var pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    audio.currentTime = pos * audio.duration;
  };

  
  async function compressWidgetImage(file, maxDimension = 1600, quality = 0.82) {
    if (!file || !file.type || !file.type.startsWith("image/") || file.type === "image/gif" || file.type === "image/svg+xml") {
      return file;
    }
    if (file.size < 150 * 1024) {
      return file;
    }
    return new Promise((resolve) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        let { width, height } = img;
        if (width > maxDimension || height > maxDimension) {
          if (width > height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);

        const exportType = "image/webp";
        canvas.toBlob((blob) => {
          if (blob && blob.size < file.size) {
            const newName = file.name.replace(/\.[^/.]+$/, "") + ".webp";
            const compressedFile = new File([blob], newName, { type: exportType, lastModified: Date.now() });
            console.log(`[RebOnly Widget] Image optimisée : ${(file.size / 1024).toFixed(0)} Ko -> ${(compressedFile.size / 1024).toFixed(0)} Ko`);
            resolve(compressedFile);
          } else {
            resolve(file);
          }
        }, exportType, quality);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(file);
      };
      img.src = url;
    });
  }

  function appendMessage(rawContent, type, isRead = 0, msgId = null) {
    const feed = document.getElementById('rebonly-feed');
    if (!feed) return;

    const row = document.createElement('div');
    row.className = `rebonly-bubble-row ${type}`;

    const bubble = document.createElement('div');
    bubble.className = 'rebonly-bubble';

    let mediaHtml = '';
    let parsedText = '';
    let data = null;

    // Déballer objet ou JSON stringifiée
    if (typeof rawContent === 'object' && rawContent !== null) {
      data = rawContent;
    } else if (typeof rawContent === 'string') {
      const trimmed = rawContent.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('&quot;{')) {
        try {
          data = JSON.parse(trimmed.replace(/&quot;/g, '"'));
        } catch (e) {
          parsedText = rawContent;
        }
      } else {
        parsedText = rawContent;
      }
    }

    // Déballer imbrications éventuelles
    while (data && typeof data.text === 'string' && (data.text.trim().startsWith('{') || data.text.trim().startsWith('&quot;{'))) {
      try {
        const inner = JSON.parse(data.text.replace(/&quot;/g, '"'));
        if (inner.type) data.type = inner.type;
        if (inner.url) data.url = inner.url;
        if (inner.fileName) data.fileName = inner.fileName;
        if (inner.duration) data.duration = inner.duration;
        if (inner.text !== undefined) data.text = inner.text;
        else break;
      } catch (e) {
        break;
      }
    }

    if (data) {
      if (data.type === 'audio' && data.url) {
        bubble.classList.add('has-voice');
        const voiceId = 'v_' + Math.random().toString(36).substr(2, 8);
        const fullUrl = data.url.startsWith('http') ? data.url : config.serverUrl + data.url;
        mediaHtml = `
          <div class="rebonly-voice-card">
            <button type="button" class="rebonly-voice-play-btn" onclick="window.rebonlyToggleAudio('${voiceId}')" aria-label="Lire la note vocale">
              <svg id="rebonly_play_${voiceId}" width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                <polygon points="6 4 20 12 6 20 6 4"></polygon>
              </svg>
              <svg id="rebonly_pause_${voiceId}" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style="display:none;">
                <rect x="6" y="4" width="4" height="16"></rect>
                <rect x="14" y="4" width="4" height="16"></rect>
              </svg>
            </button>
            <div class="rebonly-voice-body">
              <div class="rebonly-voice-waveform" onclick="window.rebonlySeekAudio(event, '${voiceId}')" title="Cliquer pour avancer">
                <div class="rebonly-voice-fill" id="rebonly_fill_${voiceId}"></div>
              </div>
              <div class="rebonly-voice-meta">
                <span id="rebonly_time_${voiceId}">0:00</span>
                <span>Note vocale</span>
              </div>
            </div>
            <audio id="rebonly_audio_${voiceId}" src="${fullUrl}" preload="metadata" playsinline style="display:none;"></audio>
          </div>
        `;
        parsedText = '';
      } else if (data.type === 'image' && data.url) {
        const fullUrl = data.url.startsWith('http') ? data.url : config.serverUrl + data.url;
        mediaHtml = `<img src="${fullUrl}" class="rebonly-media-img" onclick="window.open('${fullUrl}', '_blank')" />`;
        if (!data.text || data.text === 'Photo jointe' || data.text === 'Photo') {
          bubble.classList.add('is-image-only');
          parsedText = '';
        } else {
          parsedText = data.text;
        }
      } else if ((data.type === 'pdf' || data.type === 'file') && data.url) {
        const fullUrl = data.url.startsWith('http') ? data.url : config.serverUrl + data.url;
        mediaHtml = `<a href="${fullUrl}" target="_blank" class="rebonly-file-card">${escapeText(data.fileName || 'Document')} ↗</a>`;
        parsedText = '';
      } else if (data.text) {
        parsedText = typeof data.text === 'string' ? data.text : JSON.stringify(data.text);
      } else if (typeof data === 'object') {
        parsedText = '';
      }
    }

    let quotedReplyHtml = '';
    if (typeof rawContent === 'string' && rawContent.startsWith('{')) {
      try {
        const d = JSON.parse(rawContent);
        if (d.replyTo) {
          quotedReplyHtml = `<div style="background:rgba(0,0,0,0.2);border-left:2.5px solid #00a884;padding:3px 6px;margin-bottom:5px;border-radius:3px;font-size:11px;opacity:0.95;"><strong style="color:#00a884;">${escapeText(d.replyTo.senderName || 'Réponse')}</strong>: ${escapeText(d.replyTo.previewText || d.replyTo.text || '')}</div>`;
        }
      } catch (e) {}
    }

    bubble.innerHTML = quotedReplyHtml + (parsedText ? escapeText(parsedText) : '') + mediaHtml;
    row._msgId = msgId;
    row._msgAuthor = (type === 'me') ? config.trainerName : 'Support DigiCom';
    row._msgText = parsedText || (mediaHtml ? 'Média' : 'Message');
    row.appendChild(bubble);

    // Metadata line (Time + Read receipt status for sent messages)
    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const meta = document.createElement('div');
    meta.className = 'rebonly-msg-meta';

    const checkSvg = `<svg class="rebonly-read-receipt" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
    const eyeSvg = `<svg class="rebonly-read-receipt read" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>`;

    let statusIcon = `<span class="rebonly-read-receipt-wrapper">${isRead ? eyeSvg : checkSvg}</span>`;
    meta.innerHTML = `<span>${timeStr}</span> ${type === 'me' ? statusIcon : ''}`;
    row.appendChild(meta);

    feed.appendChild(row);
    feed.scrollTop = feed.scrollHeight;
  }

  function playNotificationSound() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12);
      gain.gain.setValueAtTime(0.2, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.25);
    } catch (e) { }
  }

  function escapeText(str) {
    const div = document.createElement('div');
    div.textContent = str || '';
    return div.innerHTML;
  }

  if (document.body) {
    init();
  } else if (document.readyState === 'complete' || document.readyState === 'interactive') {
    setTimeout(init, 0);
  } else {
    document.addEventListener('DOMContentLoaded', init);
    window.addEventListener('load', init);
  }
})();
