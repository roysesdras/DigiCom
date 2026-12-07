/**
 * DigiCom - Direct 1-to-1 Sovereign Messaging & Support Engine
 * Modern Bento Glassmorphic Controller
 * With Client-Side Compressed Attachments (Images, PDF, Files, Voice Notes, Clickable Links)
 */

let state = {
  user: null,
  socket: null,
  pushClient: null,
  activeTab: 'all',      // 'all' | 'unread' | 'contacts' | 'salons' | 'archived' | 'support'
  activeContact: null,   // { id, username, displayName, role }
  activeSupportSession: null, // targetUserId for support replies
  contacts: [],
  salons: [],
  activeSalon: null,     // { id, name, description, icon, created_by, my_role }
  unreadCounts: {},      // contactId -> unread count
  unreadSalonCounts: {}, // salonId -> unread count
  directMessages: {},    // contactId -> array of messages
  salonMessages: {},     // salonId -> array of messages
  supportMessages: {},   // senderId -> array of messages
  activeSalonMembers: [], // active salon members for @mentions
  currentMentionList: [], // filtered members list in popover
  mentionSelectedIndex: 0,
  currentMentionAtIndex: -1,
  onlineUserIds: [],
  supportConversations: [],
  replyingTo: null,      // { id, senderName, previewText, type }
  editingMessage: null,  // { id, text }
  processedMsgIds: new Set(),
  pinned: new Set(),
  archived: new Set(),
  systemAnnouncements: [],
  activeOfficialChannel: false
};

window.state = state;
const DIGICOM_ASSET_VERSION = '1568';
window.DIGICOM_ASSET_VERSION = DIGICOM_ASSET_VERSION;

// Centralized Left-Sidebar Preview, Unread & Multi-Device Read Sync Helpers
let _sidebarCacheSaveTimer = null;
function persistSidebarCache() {
  if (typeof localStorage === 'undefined' || !state.user || !state.user.id) return;
  if (_sidebarCacheSaveTimer) return;
  _sidebarCacheSaveTimer = setTimeout(() => {
    _sidebarCacheSaveTimer = null;
    try {
      const uId = state.user && state.user.id;
      if (!uId) return;
      if (Array.isArray(state.contacts)) {
        localStorage.setItem(`digicom_cached_contacts_${uId}`, JSON.stringify(state.contacts));
      }
      if (Array.isArray(state.salons)) {
        localStorage.setItem(`digicom_cached_salons_${uId}`, JSON.stringify(state.salons));
      }
    } catch (e) { }
  }, 250);
}
window.persistSidebarCache = persistSidebarCache;

function updateCachedContactPreview(contactId, msg, options = {}) {
  if (!contactId || !Array.isArray(state.contacts)) return;
  const cStr = String(contactId);
  const cClean = cStr.replace(/^admin_/, '');
  const contact = state.contacts.find(c => {
    const idStr = String(c.id);
    return idStr === cStr || idStr.replace(/^admin_/, '') === cClean;
  });
  if (!contact) return;

  if (msg) {
    contact.last_message = msg.content;
    contact.last_message_time = msg.timestamp || msg.created_at || new Date().toISOString();
    contact.last_sender_id = msg.senderId || msg.sender_id || contact.last_sender_id;
    contact.last_is_read = (msg.is_read === 1 || msg.is_read === true || msg.isRead === true) ? 1 : 0;
  } else if (options.clearPreview) {
    contact.last_message = null;
    contact.last_message_time = null;
    contact.last_sender_id = null;
    contact.last_is_read = 0;
  }
  if (options.isRead !== undefined) {
    contact.last_is_read = options.isRead ? 1 : 0;
  }
  if (options.unreadCount !== undefined) {
    contact.unreadCount = Math.max(0, Number(options.unreadCount) || 0);
  }
  persistSidebarCache();
}
window.updateCachedContactPreview = updateCachedContactPreview;

function updateCachedSalonPreview(salonId, msg, options = {}) {
  if (!salonId || !Array.isArray(state.salons)) return;
  const sStr = String(salonId);
  const salon = state.salons.find(s => String(s.id) === sStr);
  if (!salon) return;

  if (msg) {
    salon.last_message = msg.content;
    salon.last_activity = msg.timestamp || msg.created_at || new Date().toISOString();
    salon.last_sender_id = msg.senderId || msg.sender_id || salon.last_sender_id;
    salon.last_sender_name = msg.senderName || msg.sender_name || salon.last_sender_name;
    salon.last_is_read = (msg.is_read === 1 || msg.is_read === true || msg.isRead === true) ? 1 : 0;
  } else if (options.clearPreview) {
    salon.last_message = null;
    salon.last_activity = null;
    salon.last_sender_id = null;
    salon.last_is_read = 0;
  }
  if (options.isRead !== undefined) {
    salon.last_is_read = options.isRead ? 1 : 0;
  }
  if (options.unreadCount !== undefined) {
    salon.unread_count = Math.max(0, Number(options.unreadCount) || 0);
  }
  persistSidebarCache();
}
window.updateCachedSalonPreview = updateCachedSalonPreview;

function markConversationReadLocally({ contactId = null, salonId = null, emitToServer = true } = {}) {
  if (contactId) {
    const cStr = String(contactId);
    const cClean = cStr.replace(/^admin_/, '');
    state.unreadCounts[cStr] = 0;
    state.unreadCounts[cClean] = 0;
    updateCachedContactPreview(cStr, null, { unreadCount: 0 });
    if (emitToServer) {
      if (state.socket && state.socket.connected) {
        state.socket.emit('mark_read', { senderId: contactId });
      } else if (typeof authFetch === 'function') {
        authFetch('/api/messages/mark-read', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contactId })
        }).catch(() => { });
      }
    }
  }
  if (salonId) {
    const sStr = String(salonId);
    state.unreadSalonCounts[sStr] = 0;
    updateCachedSalonPreview(sStr, null, { unreadCount: 0 });
    if (emitToServer) {
      if (state.socket && state.socket.connected) {
        state.socket.emit('salon_mark_read', { salonId });
      } else if (typeof authFetch === 'function') {
        authFetch('/api/messages/mark-read', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ salonId })
        }).catch(() => { });
      }
    }
  }
  if (typeof window.renderCurrentActiveTabFeed === 'function') {
    window.renderCurrentActiveTabFeed();
  }
  if (typeof window.updateAllTabsBadges === 'function') {
    window.updateAllTabsBadges();
  }
}
window.markConversationReadLocally = markConversationReadLocally;

// Native Android UI Shield: Eradicate "chat.digiroys.app indique" browser popups across the entire app
window.alert = function (message) {
  if (typeof window.showToast === 'function') {
    const isError = /erreur|interdit|invalide|refus|échou|bloqu|échec|attention/i.test(String(message));
    const isSuccess = /succès|réussi|activé|enregistré/i.test(String(message));
    window.showToast(String(message || ''), isError ? 'error' : (isSuccess ? 'success' : 'info'));
  } else {
    console.log('[Native Alert Suppressed]:', message);
  }
};

// Early capture of ?invite= parameter into localStorage so it survives login/registration
let isRedirectingToPlayStoreInvite = false;

function getDisplayInviteUsername(rawInvite) {
  return String(rawInvite || '')
    .trim()
    .replace(/^@+/, '')
    .split('.ik_')[0]
    .replace(/[^a-zA-Z0-9_.-]/g, '');
}

function getMyInviteUrl() {
  if (!state.user || !state.user.username) return window.location.origin;
  const code = state.user.inviteCode || state.user.username;
  return `${window.location.origin}/?invite=${encodeURIComponent(code)}`;
}

function clearInviteFromUrlAndStorage() {
  try {
    localStorage.removeItem('digicom_pending_invite');
    if (window.history && window.history.replaceState && window.location.search.includes('invite=')) {
      const url = new URL(window.location.href);
      url.searchParams.delete('invite');
      const cleanSearch = url.searchParams.toString();
      const cleanUrl = url.pathname + (cleanSearch ? `?${cleanSearch}` : '') + url.hash;
      window.history.replaceState({}, document.title, cleanUrl);
    }
  } catch (e) { }
}

try {
  const urlParams = new URLSearchParams(window.location.search);
  const incomingFcmToken = urlParams.get('fcm_token');
  const incomingFcmTest = urlParams.get('fcm_test') === '1';
  const incomingAnnouncement = urlParams.get('announcement');
  if (incomingAnnouncement) {
    sessionStorage.setItem('digicom_pending_announcement', String(incomingAnnouncement).trim());
  }
  const hasNativeBridge = typeof window.DigiComAndroid !== 'undefined';
  if (urlParams.get('twa') === '1' || incomingFcmToken || hasNativeBridge) {
    localStorage.setItem('digicom_native_apk', '1');
  }
  if (hasNativeBridge && typeof navigator !== 'undefined' && !navigator.share) {
    navigator.share = async function (data) {
      if (data && window.DigiComAndroid && typeof window.DigiComAndroid.shareText === 'function') {
        window.DigiComAndroid.shareText(
          String(data.title || 'DigiCom'),
          String(data.text || ''),
          String(data.url || '')
        );
      }
    };
  }
  if (incomingFcmToken && incomingFcmToken.trim().length >= 20) {
    localStorage.setItem('digicom_fcm_token', incomingFcmToken.trim());
  }
  if (incomingFcmTest) {
    sessionStorage.setItem('digicom_fcm_test_pending', '1');
  }
  if (incomingFcmToken || incomingFcmTest) {
    try {
      const cleanParams = new URLSearchParams(window.location.search);
      cleanParams.delete('fcm_token');
      cleanParams.delete('fcm_test');
      const qs = cleanParams.toString();
      window.history.replaceState({}, document.title, window.location.pathname + (qs ? '?' + qs : '') + window.location.hash);
    } catch (e) { }
  }

  const isTwaSession = urlParams.get('twa') === '1'
    || localStorage.getItem('digicom_native_apk') === '1'
    || sessionStorage.getItem('digicom_is_twa') === '1'
    || window.matchMedia('(display-mode: standalone)').matches
    || window.navigator.standalone === true
    || (document.referrer && document.referrer.includes('android-app://'));

  if (isTwaSession) {
    sessionStorage.setItem('digicom_is_twa', '1');
  }

  const earlyInviteParam = urlParams.get('invite');
  if (earlyInviteParam) {
    const cleanEarlyInvite = earlyInviteParam.trim().replace(/^@/, '').replace(/[^a-zA-Z0-9_.-]/g, '');
    const displayEarlyInvite = getDisplayInviteUsername(cleanEarlyInvite);
    if (cleanEarlyInvite && displayEarlyInvite) {
      localStorage.setItem('digicom_pending_invite', cleanEarlyInvite);

      // Universal Smart Invite Routing on Android (works for ALL users dynamically):
      // If opened in an external browser or WebView on Android (not inside the installed TWA/Standalone app),
      // immediately launch the installed com.digiroys.digicom app, or fallback straight to Google Play Store
      // with referrer=invite%3D<username> so the user never has to register in a web browser.
      const ua = (window.navigator.userAgent || navigator.vendor || window.opera || '').toLowerCase();
      const isAndroid = /android/i.test(ua);
      if (isAndroid && !isTwaSession) {
        isRedirectingToPlayStoreInvite = true;
        const encodedInvite = encodeURIComponent(cleanEarlyInvite);
        const referrerParam = encodeURIComponent('invite=' + cleanEarlyInvite);
        const playStoreUrl = `https://play.google.com/store/apps/details?id=com.digiroys.digicom&referrer=${referrerParam}`;
        const appIntentUrl = `intent://${window.location.host}/?invite=${encodedInvite}&twa=1#Intent;scheme=https;package=com.digiroys.digicom;S.browser_fallback_url=${encodeURIComponent(playStoreUrl)};end`;

        try {
          window.location.replace(appIntentUrl);
        } catch (err) {
          window.location.href = playStoreUrl;
        }

        const renderPlayStoreGate = () => {
          if (document.getElementById('digicom-playstore-invite-gate')) return;
          const gate = document.createElement('div');
          gate.id = 'digicom-playstore-invite-gate';
          gate.style.cssText = 'position:fixed;inset:0;z-index:999999;background:#0b141a;color:#f8fafc;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;text-align:center;font-family:system-ui,-apple-system,sans-serif;';
          const card = document.createElement('div');
          card.style.cssText = 'max-width:380px;width:100%;background:rgba(30,41,59,0.85);border:1px solid rgba(16,185,129,0.28);border-radius:20px;padding:28px 22px;box-shadow:0 20px 50px rgba(0,0,0,0.5);';
          const badge = document.createElement('div');
          badge.style.cssText = 'display:inline-block;padding:6px 14px;border-radius:999px;background:rgba(16,185,129,0.15);color:#34d399;font-size:0.85rem;font-weight:600;margin-bottom:14px;';
          badge.textContent = `Invitation de @${displayEarlyInvite}`;
          const title = document.createElement('h2');
          title.style.cssText = 'margin:0 0 10px;font-size:1.35rem;color:#fff;';
          title.textContent = 'Rejoindre sur DigiCom';
          const desc = document.createElement('p');
          desc.style.cssText = 'margin:0 0 22px;font-size:0.92rem;line-height:1.5;color:#94a3b8;';
          desc.textContent = `Téléchargez l'application DigiCom sur Google Play pour créer votre compte et discuter directement avec @${displayEarlyInvite}.`;
          const btnPlay = document.createElement('a');
          btnPlay.href = playStoreUrl;
          btnPlay.style.cssText = 'display:block;width:100%;box-sizing:border-box;padding:14px 18px;border-radius:12px;background:#10b981;color:#052e16;font-weight:700;font-size:0.98rem;text-decoration:none;margin-bottom:12px;';
          btnPlay.textContent = 'Installer sur Google Play';
          const btnOpenApp = document.createElement('a');
          btnOpenApp.href = appIntentUrl;
          btnOpenApp.style.cssText = 'display:block;width:100%;box-sizing:border-box;padding:11px 16px;border-radius:12px;background:rgba(255,255,255,0.06);color:#cbd5e1;font-weight:500;font-size:0.86rem;text-decoration:none;';
          btnOpenApp.textContent = "J'ai déjà l'application — Ouvrir";

          const btnContinueWeb = document.createElement('button');
          btnContinueWeb.type = 'button';
          btnContinueWeb.style.cssText = 'display:block;width:100%;box-sizing:border-box;padding:10px 16px;border-radius:12px;background:transparent;border:none;color:#94a3b8;font-weight:500;font-size:0.84rem;cursor:pointer;margin-top:8px;text-decoration:underline;';
          btnContinueWeb.textContent = 'Continuer sur le Web dans ce navigateur';
          btnContinueWeb.onclick = () => {
            isRedirectingToPlayStoreInvite = false;
            gate.remove();
            if (typeof syncRegisterInviteBanner === 'function') {
              syncRegisterInviteBanner();
            }
          };

          card.appendChild(badge);
          card.appendChild(title);
          card.appendChild(desc);
          card.appendChild(btnPlay);
          card.appendChild(btnOpenApp);
          card.appendChild(btnContinueWeb);
          gate.appendChild(card);
          document.body.appendChild(gate);
        };

        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', renderPlayStoreGate);
        } else {
          renderPlayStoreGate();
        }
      }
    }
  }
} catch (e) { }

// ---------------- IN-APP BROWSER (WHATSAPP / WEBVIEW) ESCAPE ENGINE ----------------
function checkAndBreakoutFromInAppBrowser() {
  try {
    if (isRedirectingToPlayStoreInvite) return;
    const ua = (window.navigator.userAgent || navigator.vendor || window.opera || '').toLowerCase();
    const isAndroid = /android/i.test(ua);
    if (!isAndroid) return;

    // Do not interfere if running as standalone PWA or TWA
    if (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true || document.referrer.includes('android-app://') || sessionStorage.getItem('digicom_is_twa') === '1') {
      return;
    }

    // Detect WhatsApp or other common in-app WebViews (Facebook, Instagram, Threads, Messenger, TikTok, Line, etc.)
    const isWhatsApp = /whatsapp/i.test(ua);
    const isInApp = isWhatsApp || /fbav|fban|instagram|threads|line|micromessenger|musical_ly|tiktok/i.test(ua) || (ua.includes('wv') && !ua.includes('chrome/'));

    if (isInApp) {
      console.log('[+] In-App Browser detected on Android (WhatsApp/WebView). Triggering Google Chrome Intent breakout...');
      const cleanUrl = window.location.href.replace(/^https?:\/\//i, '');
      const chromeIntent = `intent://${cleanUrl}#Intent;scheme=https;package=com.android.chrome;end;`;

      // 1. Automatic Chrome intent breakout
      try {
        window.location.href = chromeIntent;
      } catch (err) {
        console.warn('[-] Intent auto-redirect prevented:', err);
      }

      // 2. Persistent breakout banner at the top of the page
      const showEscapeBanner = () => {
        if (document.getElementById('whatsapp-breakout-banner')) return;
        const banner = document.createElement('div');
        banner.id = 'whatsapp-breakout-banner';
        banner.className = 'whatsapp-breakout-banner';
        banner.innerHTML = `
          <div class="whatsapp-breakout-content">
            <div class="whatsapp-breakout-text">
              <span class="whatsapp-breakout-badge">${isWhatsApp ? 'WhatsApp' : 'Navigateur'}</span>
              <span>Ouvrez dans <strong>Google Chrome</strong> pour installer l'application et activer les notifications.</span>
            </div>
            <a href="${chromeIntent}" class="whatsapp-breakout-btn" id="btn-whatsapp-breakout">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="10"></circle>
                <circle cx="12" cy="12" r="4"></circle>
                <line x1="21.17" y1="8" x2="12" y2="8"></line>
                <line x1="3.95" y1="6.06" x2="8.54" y2="14"></line>
                <line x1="10.88" y1="21.94" x2="15.46" y2="14"></line>
              </svg>
              Ouvrir dans Chrome
            </a>
          </div>
        `;
        document.body.prepend(banner);
      };

      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', showEscapeBanner);
      } else {
        showEscapeBanner();
      }
    }
  } catch (e) {
    console.error('Error during in-app breakout check:', e);
  }
}
checkAndBreakoutFromInAppBrowser();

function savePinnedConversations() {
  try {
    const key = state.user && state.user.id ? `digicom_pinned_${state.user.id}` : 'digicom_pinned';
    localStorage.setItem(key, JSON.stringify(Array.from(state.pinned)));
  } catch (e) { }
}

function saveArchivedConversations() {
  try {
    const key = state.user && state.user.id ? `digicom_archived_${state.user.id}` : 'digicom_archived';
    localStorage.setItem(key, JSON.stringify(Array.from(state.archived)));
  } catch (e) { }
}

function formatMeetingDateFr(isoStr) {
  if (!isoStr) return '';
  try {
    const d = new Date(isoStr);
    const now = new Date();
    const isToday = d.toDateString() === now.toDateString();
    const timeStr = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    if (isToday) {
      return `Aujourd'hui à ${timeStr}`;
    }
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    if (d.toDateString() === tomorrow.toDateString()) {
      return `Demain à ${timeStr}`;
    }
    return d.toLocaleString('fr-FR', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch (e) {
    return isoStr;
  }
}
window.formatMeetingDateFr = formatMeetingDateFr;

function buildMeetingCardHtml(mData, msgId, salonId) {
  if (!mData) return '';
  const startedBy = mData.startedBy || 'un membre';
  const endedBy = mData.endedBy ? `par ${escapeHtml(mData.endedBy)}` : '';
  const roomName = mData.roomName || (state.activeSalon ? `DigiCom_Salon_${state.activeSalon.id}` : '');
  const cleanRoom = escapeHtml(roomName);
  const cleanSalonId = escapeHtml(salonId || (state.activeSalon ? state.activeSalon.id : ''));
  const cleanMsgId = escapeHtml(msgId || '');
  const status = mData.status || (mData.type === 'scheduled_meeting' ? 'scheduled' : 'live');
  const title = escapeHtml(mData.title || 'Réunion de salon');
  const description = mData.description ? escapeHtml(mData.description) : '';

  // 1. Session clôturée
  if (status === 'ended') {
    return `
      <div class="chat-meeting-card ended">
        <div class="chat-meeting-card-top">
          <div class="chat-meeting-card-icon ended" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"></path>
              <line x1="23" y1="1" x2="1" y2="23"></line>
            </svg>
          </div>
          <div class="chat-meeting-card-info">
            <div class="chat-meeting-card-title">${title}</div>
            <div class="chat-meeting-card-sub">Session clôturée ${endedBy}</div>
          </div>
        </div>
      </div>
    `;
  }

  // 2. Réunion Programmée (En attente de démarrage)
  if (status === 'scheduled') {
    const currentUserId = state.user && state.user.id;
    // Strict : Seul l'hôte qui a créé / programmé la réunion a les boutons Démarrer et Annuler
    const isHost = Boolean(currentUserId && ((mData.startedById && String(mData.startedById) === String(currentUserId)) || (mData.senderId && String(mData.senderId) === String(currentUserId))));
    const formattedDate = formatMeetingDateFr(mData.scheduledAt);

    let actionBtn = '';
    if (isHost) {
      actionBtn = `
        <div class="chat-meeting-actions-row">
          <button type="button" class="chat-meeting-card-btn host-start" onclick="window.startScheduledSalonMeeting && window.startScheduledSalonMeeting('${cleanMsgId}', '${cleanRoom}', '${cleanSalonId}')">
            <span>Démarrer</span>
          </button>
          <button type="button" class="chat-meeting-card-btn cancel-btn" onclick="window.deleteMessage && window.deleteMessage('${cleanMsgId}')" title="Annuler et supprimer cette réunion">
            <span>Annuler</span>
          </button>
        </div>
      `;
    }

    return `
      <div class="chat-meeting-card scheduled" id="meeting-card-${cleanMsgId}">
        <div class="chat-meeting-card-top">
          <div class="chat-meeting-card-icon scheduled" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
              <line x1="16" y1="2" x2="16" y2="6"></line>
              <line x1="8" y1="2" x2="8" y2="6"></line>
              <line x1="3" y1="10" x2="21" y2="10"></line>
            </svg>
          </div>
          <div class="chat-meeting-card-info">
            <div class="chat-meeting-card-title">${title}</div>
            <div class="chat-meeting-card-sub">Programmée par ${escapeHtml(startedBy)}</div>
            ${formattedDate ? `<div class="chat-meeting-card-date-badge"><span>📅</span> ${formattedDate}</div>` : ''}
          </div>
        </div>
        ${description ? `<div class="chat-meeting-card-desc">📝 ${description}</div>` : ''}
        ${actionBtn}
      </div>
    `;
  }

  // 3. Réunion En direct (Live)
  return `
    <div class="chat-meeting-card" id="meeting-card-${cleanMsgId}">
      <div class="chat-meeting-card-top">
        <div class="chat-meeting-card-icon" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polygon points="23 7 16 12 23 17 23 7"></polygon>
            <rect x="1" y="5" width="15" height="14" rx="2" ry="2"></rect>
          </svg>
        </div>
        <div class="chat-meeting-card-info">
          <div class="chat-meeting-card-title">${title}</div>
          <div class="chat-meeting-card-sub" style="display: flex; align-items: center; gap: 5px;">
            <span style="display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: #10b981;"></span>
            <span>EN DIRECT &bull; Lancée par ${escapeHtml(startedBy)}</span>
          </div>
        </div>
      </div>
      ${description ? `<div class="chat-meeting-card-desc">📝 ${description}</div>` : ''}
      <button type="button" class="chat-meeting-card-btn" onclick="window.joinSalonMeeting && window.joinSalonMeeting('${cleanRoom}', '${cleanSalonId}')">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <polygon points="5 3 19 12 5 21 5 3"></polygon>
        </svg>
        <span>Rejoindre la réunion</span>
      </button>
    </div>
  `;
}
window.buildMeetingCardHtml = buildMeetingCardHtml;

window.autoResizeInput = function (el) {
  const target = el || document.getElementById('message-input');
  if (!target) return;
  target.style.height = 'auto';
  const scrollH = target.scrollHeight;
  if (scrollH > 0) {
    target.style.height = Math.min(scrollH, 140) + 'px';
  }
};

function getActiveDraftStorageKey() {
  if (state.activeContact && state.activeContact.id) {
    return `digicom_draft_contact_${state.activeContact.id}`;
  }
  if (state.activeSalon && state.activeSalon.id) {
    return `digicom_draft_salon_${state.activeSalon.id}`;
  }
  return null;
}

function saveActiveDraft() {
  if (state.editingMessage) return;
  const key = getActiveDraftStorageKey();
  if (!key) return;
  const input = document.getElementById('message-input');
  if (!input) return;
  const val = input.value;
  try {
    if (val && val.trim().length > 0) {
      localStorage.setItem(key, val);
    } else {
      localStorage.removeItem(key);
    }
  } catch (e) { }
}
window.saveActiveDraft = saveActiveDraft;

let isHandlingAndroidBackPop = false;

// --- ÉTAPE 7: Native Android Shimmer Skeletons ---
window.buildChatFeedSkeleton = function () {
  return `<div class="skeleton-chat-feed" aria-hidden="true">
    <div class="skeleton-bubble is-in"><div class="skeleton-line w-80 native-skeleton-shimmer"></div><div class="skeleton-line w-40 native-skeleton-shimmer"></div></div>
    <div class="skeleton-bubble is-out"><div class="skeleton-line w-60 native-skeleton-shimmer"></div></div>
    <div class="skeleton-bubble is-in"><div class="skeleton-line w-90 native-skeleton-shimmer"></div><div class="skeleton-line w-60 native-skeleton-shimmer"></div></div>
    <div class="skeleton-bubble is-out"><div class="skeleton-line w-80 native-skeleton-shimmer"></div><div class="skeleton-line w-40 native-skeleton-shimmer"></div></div>
    <div class="skeleton-bubble is-in"><div class="skeleton-line w-60 native-skeleton-shimmer"></div></div>
  </div>`;
};

window.buildFilesListSkeleton = function (count = 4) {
  let rows = "";
  for (let i = 0; i < count; i++) {
    rows += `<div class="skeleton-file-row"><div class="skeleton-file-icon native-skeleton-shimmer"></div><div class="skeleton-file-meta"><div class="skeleton-line w-80 native-skeleton-shimmer"></div><div class="skeleton-line w-40 native-skeleton-shimmer"></div></div></div>`;
  }
  return `<div class="skeleton-files-stack" aria-hidden="true">${rows}</div>`;
};

window.buildPollSkeleton = function () {
  return `<div class="skeleton-poll-card" aria-hidden="true"><div class="skeleton-line w-80 native-skeleton-shimmer"></div><div class="skeleton-line w-90 native-skeleton-shimmer" style="height:26px;"></div><div class="skeleton-line w-90 native-skeleton-shimmer" style="height:26px;"></div></div>`;
};

// Global Native Android Guard: Suppress Chrome browser long-press contextmenu & drag ghost on all non-input UI elements
document.addEventListener('contextmenu', (e) => {
  const t = e.target;
  if (!t || !t.closest) {
    e.preventDefault();
    return;
  }
  // Allow native Paste / Cut / Copy menu inside text inputs & textareas
  if (t.closest('input, textarea, [contenteditable="true"]')) {
    return;
  }
  // Always suppress Chrome native "Open in new tab / Download image" popup
  e.preventDefault();
}, false);

document.addEventListener('dragstart', (e) => {
  const t = e.target;
  if (t && t.closest && !t.closest('input, textarea, [contenteditable="true"]')) {
    e.preventDefault();
  }
}, false);

function pushAndroidBackState(layer) {
  if (isHandlingAndroidBackPop) return;
  try {
    if (window.history && window.history.pushState) {
      const curState = window.history.state || {};
      if (layer === 'mobile-chat' && curState.digicomLayer === 'mobile-chat') {
        return;
      }
      window.history.pushState({ digicomLayer: layer, ts: Date.now() }, document.title, window.location.pathname + window.location.search);
    }
  } catch (e) { }
}
window.pushAndroidBackState = pushAndroidBackState;

window.handleNativeAndroidBack = function () {
  // 1. Custom Confirmation / Prompt Modal
  const confirmModal = document.getElementById('custom-confirm-modal');
  if (confirmModal && confirmModal.style.display !== 'none') {
    const cancelBtn = document.getElementById('confirm-modal-btn-cancel');
    const confirmBtn = document.getElementById('confirm-modal-btn-confirm');
    if (cancelBtn && cancelBtn.style.display !== 'none') cancelBtn.click();
    else if (confirmBtn) confirmBtn.click();
    else confirmModal.style.display = 'none';
    return true;
  }

  // 2. Native Document Bottom Sheet
  const docModal = document.getElementById('native-doc-modal');
  if (docModal && docModal.style.display !== 'none') {
    if (typeof window.closeNativeDocumentSheet === 'function') window.closeNativeDocumentSheet();
    else docModal.style.display = 'none';
    return true;
  }

  // 3. Image / Video Lightbox
  const lightbox = document.getElementById('image-lightbox');
  // 2.9 Media Preview & Caption Composer Overlay
  const mediaCaptionModal = document.getElementById('media-caption-modal');
  if (mediaCaptionModal && mediaCaptionModal.style.display !== 'none') {
    if (typeof window.closeMediaCaptionComposer === 'function') window.closeMediaCaptionComposer(true);
    else mediaCaptionModal.style.display = 'none';
    return true;
  }

  if (lightbox && lightbox.style.display !== 'none') {
    if (typeof window.closeLightbox === 'function') window.closeLightbox();
    else lightbox.style.display = 'none';
    return true;
  }

  // 4. Avatar Preview Dialog
  const avatarDialog = document.getElementById('avatar-preview-dialog');
  if (avatarDialog && avatarDialog.style.display !== 'none') {
    if (typeof window.closeAvatarPreviewDialog === 'function') window.closeAvatarPreviewDialog();
    else avatarDialog.style.display = 'none';
    return true;
  }

  // 5. Context menus, dropdowns, attachment & emoji popovers
  const popovers = [
    'msg-context-menu',
    'conversation-context-menu',
    'chat-more-dropdown',
    'sidebar-more-dropdown',
    'composer-attachment-menu',
    'emoji-picker-popover'
  ];
  for (const pid of popovers) {
    const el = document.getElementById(pid);
    if (el && el.style.display !== 'none' && el.offsetParent !== null) {
      el.style.display = 'none';
      return true;
    }
  }

  // 6. Salon Files Drawer Overlay
  const salonDrawer = document.getElementById('salon-files-drawer-overlay');
  if (salonDrawer && salonDrawer.style.display !== 'none') {
    salonDrawer.style.display = 'none';
    return true;
  }

  // 7. Any open Modal or Drawer Backdrop (except auth modals when logged out)
  const openModals = Array.from(document.querySelectorAll('.modal-backdrop, .drawer-backdrop')).filter(m => {
    if (m.style.display === 'none' || !m.style.display) return false;
    if (!state.user && (m.id === 'login-modal' || m.id === 'register-modal')) return false;
    return true;
  });
  if (openModals.length > 0) {
    const topModal = openModals[openModals.length - 1];
    topModal.style.display = 'none';
    return true;
  }

  // 8. In-Chat Search Bar
  const inChatSearch = document.getElementById('in-chat-search-bar');
  if (inChatSearch && inChatSearch.style.display !== 'none') {
    if (typeof window.closeInChatSearch === 'function') window.closeInChatSearch();
    else inChatSearch.style.display = 'none';
    return true;
  }

  // 9. Active Mobile Chat -> Return to Conversations List
  if (isMobileChatOpen()) {
    const btnBack = document.getElementById('btn-back-to-contacts');
    if (btnBack) {
      btnBack.click();
    } else {
      closeMobileChat();
    }
    return true;
  }

  return false;
};

window.addEventListener('popstate', () => {
  isHandlingAndroidBackPop = true;
  try {
    window.handleNativeAndroidBack();
  } finally {
    setTimeout(() => {
      isHandlingAndroidBackPop = false;
    }, 30);
  }
});

function openMobileChat() {
  const wasOpen = isMobileChatOpen();
  document.body.classList.add('mobile-chat-open');
  if (document.documentElement) {
    document.documentElement.classList.add('mobile-chat-open');
  }
  if (!wasOpen) {
    pushAndroidBackState('mobile-chat');
  }
}

function closeMobileChat() {
  document.body.classList.remove('mobile-chat-open');
  if (document.documentElement) {
    document.documentElement.classList.remove('mobile-chat-open');
  }
  const chatEl = document.querySelector('.bento-chat');
  const sidebarEl = document.querySelector('.bento-sidebar');
  if (chatEl) {
    chatEl.style.transform = '';
    chatEl.style.transition = '';
    chatEl.style.boxShadow = '';
    chatEl.style.willChange = '';
  }
  if (sidebarEl) {
    sidebarEl.style.transform = '';
    sidebarEl.style.transition = '';
    sidebarEl.style.opacity = '';
    sidebarEl.style.willChange = '';
  }
}

function isMobileChatOpen() {
  return document.body.classList.contains('mobile-chat-open') ||
    Boolean(document.documentElement && document.documentElement.classList.contains('mobile-chat-open'));
}

window.openMobileChat = openMobileChat;
window.closeMobileChat = closeMobileChat;
window.isMobileChatOpen = isMobileChatOpen;

function restoreActiveDraft() {
  const input = document.getElementById('message-input');
  if (!input) return;
  if (state.editingMessage) return;
  const key = getActiveDraftStorageKey();
  let draft = '';
  if (key) {
    try {
      draft = localStorage.getItem(key) || '';
    } catch (e) { }
  }
  input.value = draft;
  if (typeof window.autoResizeInput === 'function') {
    window.autoResizeInput(input);
  }
  if (typeof window.updateComposerButtons === 'function') {
    window.updateComposerButtons();
  }
}
window.restoreActiveDraft = restoreActiveDraft;

function clearActiveDraft() {
  const key = getActiveDraftStorageKey();
  if (key) {
    try {
      localStorage.removeItem(key);
    } catch (e) { }
  }
}
window.clearActiveDraft = clearActiveDraft;

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    saveActiveDraft();
  }
});
window.addEventListener('pagehide', saveActiveDraft);
window.addEventListener('beforeunload', saveActiveDraft);
window.addEventListener('freeze', saveActiveDraft);


// Voice recording state
let voiceRecorder = {
  mediaRecorder: null,
  audioChunks: [],
  startTime: null,
  timerInterval: null,
  signalInterval: null,
  stream: null,
  isRecording: false
};

// Helper: Emit voice recording / typing signal in real time
function emitVoiceRecordingSignal(isRecording) {
  if (!state.socket || !state.user) return;
  const action = isRecording ? 'recording_voice' : 'stop';
  const isTyping = isRecording;
  const isRecordingVoice = isRecording;

  if (state.activeContact) {
    state.socket.emit('typing', {
      channel: 'private',
      senderId: state.user.id,
      senderName: state.user.displayName || state.user.username,
      receiverId: state.activeContact.id,
      isTyping,
      isRecordingVoice,
      action
    });
  } else if (state.activeSalon) {
    state.socket.emit('typing', {
      channel: 'salon',
      salonId: state.activeSalon.id,
      senderId: state.user.id,
      senderName: state.user.displayName || state.user.username,
      isTyping,
      isRecordingVoice,
      action
    });
  } else if (state.activeSupportSession) {
    state.socket.emit('typing', {
      channel: 'support',
      senderId: state.user.id,
      senderName: state.user.displayName || 'Support DigiCom',
      targetRoom: `support_${state.activeSupportSession}`,
      isTyping,
      isRecordingVoice,
      action
    });
  }
}

// Helper: Update live preview in conversation sidebar card
const activeCardTypingTimeouts = window.activeCardTypingTimeouts || {};
window.activeCardTypingTimeouts = activeCardTypingTimeouts;

function updateConversationCardTypingState(type, id, data) {
  let card = null;
  if (type === 'contact') {
    card = document.querySelector(`.contact-card[data-user-id="${id}"]`);
  } else if (type === 'salon') {
    card = document.querySelector(`.salon-card[data-salon-id="${id}"]`);
  }
  if (!card) return;

  const previewBox = card.querySelector('.contact-preview-box');
  if (!previewBox) return;

  const key = `${type}_${id}`;
  if (!previewBox.dataset.originalHtml) {
    previewBox.dataset.originalHtml = previewBox.innerHTML;
  }

  if (activeCardTypingTimeouts[key]) {
    clearTimeout(activeCardTypingTimeouts[key]);
    delete activeCardTypingTimeouts[key];
  }

  if (data.isTyping === false || data.action === 'stop') {
    if (previewBox.dataset.originalHtml) {
      previewBox.innerHTML = previewBox.dataset.originalHtml;
      delete previewBox.dataset.originalHtml;
    }
    return;
  }

  if (data.isRecordingVoice || data.action === 'recording_voice') {
    const namePrefix = (type === 'salon' && (data.userName || data.senderName)) ? `${escapeHtml(data.userName || data.senderName)}: ` : '';
    previewBox.innerHTML = `<span style="color: #10b981; font-weight: 500; display: inline-flex; align-items: center; gap: 4px;"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line></svg> ${namePrefix}enregistre un vocal...</span>`;
  } else {
    const namePrefix = (type === 'salon' && (data.userName || data.senderName)) ? `${escapeHtml(data.userName || data.senderName)}: ` : '';
    previewBox.innerHTML = `<span style="color: #10b981; font-weight: 500;">${namePrefix}en train d'écrire...</span>`;
  }

  activeCardTypingTimeouts[key] = setTimeout(() => {
    if (previewBox.dataset.originalHtml) {
      previewBox.innerHTML = previewBox.dataset.originalHtml;
      delete previewBox.dataset.originalHtml;
    }
    delete activeCardTypingTimeouts[key];
  }, 2600);
}

// ---------------- EMOJIS & STICKERS DATA ----------------
const EMOJI_CATEGORIES = [
  {
    name: 'Smileys & Visages',
    emojis: ['😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '😊', '😇', '🙂', '🙃', '😉', '😌', '😍', '🥰', '😘', '😋', '😜', '😎', '🤩', '🥳', '😏', '😒', '😔', '😟', '😕', '🙁', '😣', '😫', '😩', '🥺', '😢', '😭', '😤', '😠', '😡', '🤬', '🤯', '😳', '🥵', '🥶', '😱', '😨', '😰', '🤗', '🤔', '🤭', '🤫', '🤥', '😶', '😐', '😬', '🙄', '😲', '🥱', '😴', '🤤', '😵', '🤐', '🥴', '🤢', '🤮', '🤧', '😷', '🤒', '🤕', '🤑', '🤠', '😈', '🤡', '💩', '👻', '💀', '👽', '🤖']
  },
  {
    name: 'Mains & Gestes',
    emojis: ['👋', '✋', '👌', '🤏', '✌️', '🤞', '🤟', '🤘', '🤙', '👈', '👉', '☝️', '👇', '👍', '👎', '✊', '👏', '🙌', '🤝', '🙏', '✍️', '💅', '🤳', '💪']
  },
  {
    name: 'Cœurs & Symboles',
    emojis: ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔', '💖', '💕', '🔥', '✨', '🌟', '💥', '⚡', '🎉', '🚀', '🎯', '🏆', '👑', '💎', '💡', '📌', '📈', '💯', '✅', '❌', '⚠️', 'ℹ️', '🔔']
  }
];

const STICKERS = [
  { id: 'stk_thumbs_up', name: 'Validé !', url: '/img/stickers/stk_thumbs_up.svg?v=2' },
  { id: 'stk_fire', name: 'Incroyable !', url: '/img/stickers/stk_fire.svg?v=2' },
  { id: 'stk_heart_love', name: 'Amour & Merci', url: '/img/stickers/stk_heart_love.svg?v=2' },
  { id: 'stk_party_popper', name: 'Félicitations !', url: '/img/stickers/stk_party_popper.svg?v=2' },
  { id: 'stk_rocket', name: 'C\'est parti !', url: '/img/stickers/stk_rocket.svg?v=2' },
  { id: 'stk_laugh', name: 'MDR', url: '/img/stickers/stk_laugh.svg?v=2' },
  { id: 'stk_cool', name: 'Au calme', url: '/img/stickers/stk_cool.svg?v=2' },
  { id: 'stk_pray_thanks', name: 'Merci beaucoup !', url: '/img/stickers/stk_pray_thanks.svg?v=2' },
  { id: 'stk_shield_check', name: 'Validé & Sécurisé', url: '/img/stickers/stk_shield_check.svg?v=2' },
  { id: 'stk_100', name: '100% Carré', url: '/img/stickers/stk_100.svg?v=2' },
  { id: 'stk_clap', name: 'Bravo !', url: '/img/stickers/stk_clap.svg?v=2' },
  { id: 'stk_muscle', name: 'Force !', url: '/img/stickers/stk_muscle.svg?v=2' },
  { id: 'stk_money', name: 'Wari & Succès', url: '/img/stickers/stk_money.svg?v=2' },
  { id: 'stk_handshake', name: 'D\'accord !', url: '/img/stickers/stk_handshake.svg?v=2' },
  { id: 'stk_coffee', name: 'Pause café', url: '/img/stickers/stk_coffee.svg?v=2' },
  { id: 'stk_mind_blown', name: 'Choc / Wow !', url: '/img/stickers/stk_mind_blown.svg?v=2' }
];

// Dynamic On-Demand Script Loader (Zero Initial Overhead)
function loadDynamicScript(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"], script[src^="${src.split('?')[0]}"]`);
    if (existing) {
      if (existing.dataset.loaded === 'true' || window.DigiQR || window.DigiComTour) {
        return resolve();
      }
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', (e) => reject(e));
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => {
      script.dataset.loaded = 'true';
      resolve();
    };
    script.onerror = (err) => reject(err);
    document.head.appendChild(script);
  });
}

// Guided Tour On-Demand Loader & Auto-Trigger
async function triggerGuidedTour(force = false) {
  if (!force && localStorage.getItem('digicom_tour_done_v1') === 'true') return;
  try {
    if (typeof window.startDigiComTour !== 'function') {
      await loadDynamicScript('/js/guided-tour.min.js?v=' + DIGICOM_ASSET_VERSION);
    }
    if (typeof window.startDigiComTour === 'function') {
      window.startDigiComTour(force);
    }
  } catch (e) {
    console.warn('[-] Unable to load guided tour script:', e);
  }
}
window.triggerGuidedTour = triggerGuidedTour;

// Client-Side Image Compressor (WebP / Canvas scaling before upload)
async function compressImageForUpload(file, maxDimension = 1920, quality = 0.82) {
  if (!file || !file.type || !file.type.startsWith('image/') || file.type === 'image/gif' || file.type === 'image/svg+xml') {
    return file;
  }
  if (file.size < 200 * 1024) {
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
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);

      const exportType = 'image/webp';
      canvas.toBlob((blob) => {
        if (blob && blob.size < file.size) {
          const newName = file.name.replace(/\.[^/.]+$/, '') + '.webp';
          const compressedFile = new File([blob], newName, { type: exportType, lastModified: Date.now() });
          console.log(`[+] Image optimized before upload: ${(file.size / 1024).toFixed(1)} KB -> ${(compressedFile.size / 1024).toFixed(1)} KB (-${((1 - compressedFile.size / file.size) * 100).toFixed(0)}%)`);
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

document.addEventListener('DOMContentLoaded', async () => {
  if (window.digiStore) {
    await window.digiStore.init().catch(err => console.warn('DigiStore init error:', err));
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // Seamless background update: DO NOT trigger window.location.reload()
      // to prevent kicking user out of active conversations during app resume or updates.
      console.log('[+] Service Worker controller updated cleanly in background.');
    });

    navigator.serviceWorker.ready.then((reg) => {
      try { reg.update(); } catch (e) { }
    }).catch(() => { });

    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data && event.data.type === 'FLUSH_OUTBOX') {
        flushOutbox();
      }
    });
  }

  state.pushClient = new DigiPushClient();
  if ('requestIdleCallback' in window) {
    requestIdleCallback(() => state.pushClient.init(), { timeout: 2500 });
  } else {
    setTimeout(() => state.pushClient.init(), 1500);
  }

  setupEventListeners();
  await checkAuthAndInit();
});

function hideMentionsPopover() {
  const popover = document.getElementById('mentions-popover');
  if (popover) popover.style.display = 'none';
  const listEl = document.getElementById('mentions-list-scroll');
  if (listEl) listEl.innerHTML = '';
  state.currentMentionList = [];
  state.mentionSelectedIndex = 0;
  state.currentMentionAtIndex = -1;
}
window.hideMentionsPopover = hideMentionsPopover;

async function authFetch(url, options = {}, retries = 1) {
  const token = localStorage.getItem('digicom_token');
  const headers = { ...(options.headers || {}) };
  if (token && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  try {
    const res = await fetch(url, {
      ...options,
      headers,
      credentials: 'include'
    });
    if ((res.status === 401 || res.status === 403) && url !== '/api/login' && url !== '/api/setup') {
      if (res.status === 403) {
        const cloned = res.clone();
        cloned.json().then(errData => {
          if (errData && errData.banned) {
            if (typeof window.showToast === 'function') {
              window.showToast(errData.error || 'Votre compte a été suspendu.', 'error');
            }
            if (typeof window.performSeamlessLogoutReset === 'function') {
              window.performSeamlessLogoutReset();
            }
          }
        }).catch(() => { });
      } else if (token) {
        console.warn('[!] Session token invalid or expired. Prompting login.');
        localStorage.removeItem('digicom_token');
        localStorage.removeItem('digicom_user');
        state.user = null;
        showModal('login-modal');
      }
    }
    return res;
  } catch (err) {
    if (retries > 0) {
      await new Promise(r => setTimeout(r, 600));
      return authFetch(url, options, retries - 1);
    }
    throw err;
  }
}

let isAppInitializing = false;
let isAppInitialized = false;

function syncRegisterInviteBanner() {
  try {
    const pendingInvite = (localStorage.getItem('digicom_pending_invite') || new URLSearchParams(window.location.search).get('invite') || '')
      .trim()
      .replace(/^@/, '')
      .replace(/[^a-zA-Z0-9_.-]/g, '');
    const displayInvite = getDisplayInviteUsername(pendingInvite);
    const regForm = document.getElementById('register-form');
    if (!regForm) return pendingInvite;

    let banner = document.getElementById('register-invite-banner');
    if (pendingInvite && displayInvite) {
      if (!banner) {
        banner = document.createElement('div');
        banner.id = 'register-invite-banner';
        banner.style.cssText = 'margin:0 0 14px;padding:10px 14px;border-radius:10px;background:rgba(16,185,129,0.14);border:1px solid rgba(16,185,129,0.32);color:#34d399;font-size:0.86rem;line-height:1.4;text-align:center;';
        regForm.parentNode.insertBefore(banner, regForm);
      }
      banner.textContent = `Invitation de @${displayInvite} activée — inscrivez-vous pour discuter directement ensemble.`;
      banner.style.display = 'block';
    } else if (banner) {
      banner.style.display = 'none';
    }
    return pendingInvite;
  } catch (e) {
    return '';
  }
}

function showDefaultAuthModal() {
  const pendingInvite = syncRegisterInviteBanner();
  if (pendingInvite) {
    showModal('register-modal');
  } else {
    showModal('login-modal');
  }
}

async function checkAuthAndInit() {
  if (isRedirectingToPlayStoreInvite) return;
  if (isAppInitializing) return;
  isAppInitializing = true;

  const cachedUserStr = localStorage.getItem('digicom_user');

  // Instant restoration: immediately render app interface with 0ms latency!
  if (cachedUserStr) {
    try {
      state.user = JSON.parse(cachedUserStr);
      hideModals();
      await initAppInterface();
    } catch (e) { }
  }

  try {
    const meRes = await authFetch('/api/me');
    if (meRes.ok) {
      const data = await meRes.json();
      state.user = data.user;
      if (data.token) {
        localStorage.setItem('digicom_token', data.token);
      }
      localStorage.setItem('digicom_user', JSON.stringify(data.user));
      hideModals();
      if (!isAppInitialized) {
        await initAppInterface();
      } else {
        updateCurrentUserUI();
      }
    } else {
      localStorage.removeItem('digicom_user');
      localStorage.removeItem('digicom_token');
      isAppInitialized = false;
      showDefaultAuthModal();
    }
  } catch (err) {
    console.error('[-] Initialization check error:', err);
    if (!state.user) {
      showDefaultAuthModal();
    }
  } finally {
    isAppInitializing = false;
  }
}

function updateCurrentUserUI() {
  if (!state.user) return;
  const username = state.user.displayName || state.user.username;
  const usernameEl = document.getElementById('current-username');
  if (usernameEl) usernameEl.textContent = username;

  const profileBtnEl = document.getElementById('btn-open-user-profile');
  if (profileBtnEl && username) profileBtnEl.title = `Mon Profil (${username})`;

  const initial = (username || '?').charAt(0).toUpperCase();
  const avatarInitEl = document.getElementById('sidebar-user-avatar-initial');
  const avatarImgEl = document.getElementById('sidebar-user-avatar-img');
  const avatarUrl = state.user.avatarUrl || state.user.avatar_url;

  if (avatarInitEl) avatarInitEl.textContent = initial;
  if (avatarImgEl) {
    if (avatarUrl) {
      avatarImgEl.src = avatarUrl;
      avatarImgEl.style.display = 'block';
      if (avatarInitEl) avatarInitEl.style.display = 'none';
    } else {
      avatarImgEl.style.display = 'none';
      if (avatarInitEl) avatarInitEl.style.display = 'block';
    }
  }

  const roleEl = document.getElementById('user-role-badge');
  if (roleEl) roleEl.textContent = state.user.role === 'admin' ? 'Admin' : 'Membre';

  const tabSupport = document.getElementById('tab-btn-support');
  if (tabSupport) {
    tabSupport.style.display = (state.user && state.user.role === 'admin') ? 'inline-flex' : 'none';
  }

  const btnAdminManage = document.getElementById('btn-admin-manage');
  if (btnAdminManage) {
    btnAdminManage.style.display = 'none';
  }

  const sidebarAdminManage = document.getElementById('sidebar-menu-item-admin-manage');
  if (sidebarAdminManage) {
    sidebarAdminManage.style.display = (state.user && state.user.role === 'admin') ? 'flex' : 'none';
  }

  const btnChatAdminManage = document.getElementById('btn-chat-admin-manage');
  if (btnChatAdminManage) {
    btnChatAdminManage.style.display = (state.user && state.user.role === 'admin') ? 'flex' : 'none';
  }

  const btnSuperAdmin = document.getElementById('btn-superadmin-dashboard');
  if (btnSuperAdmin) {
    btnSuperAdmin.style.display = (state.user && state.user.role === 'admin') ? 'inline-flex' : 'none';
  }

  const sidebarMenuSuperAdmin = document.getElementById('sidebar-menu-item-superadmin');
  if (sidebarMenuSuperAdmin) {
    sidebarMenuSuperAdmin.style.display = (state.user && state.user.role === 'admin') ? 'flex' : 'none';
  }

  const menuSuperAdmin = document.getElementById('menu-item-superadmin');
  if (menuSuperAdmin) {
    menuSuperAdmin.style.display = (state.user && state.user.role === 'admin') ? 'flex' : 'none';
  }

  // Check if current user has a recovery PIN configured
  const pinBanner = document.getElementById('pin-security-banner');
  if (pinBanner) {
    const hasPin = state.user && (state.user.hasRecoveryPin || state.user.has_recovery_pin);
    const dismissed = sessionStorage.getItem('pin_banner_dismissed') === '1';
    pinBanner.style.display = (!hasPin && !dismissed) ? 'flex' : 'none';
  }
}

window.onNativeAndroidFcmToken = function (token, triggerTest) {
  if (token && String(token).trim().length >= 20) {
    localStorage.setItem('digicom_native_apk', '1');
    localStorage.setItem('digicom_fcm_token', String(token).trim());
    syncNativeAndroidFcm(Boolean(triggerTest));
  }
};

async function syncNativeAndroidFcm(triggerTest = false) {
  const fcmToken = localStorage.getItem('digicom_fcm_token');
  if (!fcmToken || !state.user || !state.user.id) return false;

  let oldWebPushEndpoint = null;
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && reg.pushManager) {
        const existingSub = await reg.pushManager.getSubscription();
        if (existingSub) {
          oldWebPushEndpoint = existingSub.endpoint;
          await existingSub.unsubscribe().catch(() => { });
        }
      }
    }
  } catch (e) { }

  try {
    const dismissCapable = Boolean(
      typeof window.DigiComAndroid !== 'undefined' &&
      window.DigiComAndroid &&
      typeof window.DigiComAndroid.dismissNotification === 'function'
    );
    const res = await authFetch('/api/fcm/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fcmToken, oldWebPushEndpoint, dismissCapable })
    });
    if (res && res.ok) {
      const pushBtn = document.getElementById('btn-push-toggle');
      if (pushBtn) {
        pushBtn.classList.add('active');
        pushBtn.title = 'Notifications natives DigiCom actives';
      }
      if (triggerTest) {
        sessionStorage.removeItem('digicom_fcm_test_pending');
        if (typeof window.showToast === 'function') {
          window.showToast('Vos notifications DigiCom sont actives sur cet appareil.', 'success');
        }
      }
      return true;
    }
  } catch (err) {
    console.warn('[-] Native FCM sync error:', err);
  }
  return false;
}

async function initAppInterface() {
  if (!state.user) return;
  isAppInitialized = true;
  updateCurrentUserUI();
  if (typeof updatePWAInstallUI === 'function') updatePWAInstallUI();

  // Auto-activate & Auto-heal push subscription on launch for logged in user
  if (localStorage.getItem('digicom_native_apk') === '1' && localStorage.getItem('digicom_fcm_token')) {
    const shouldTest = sessionStorage.getItem('digicom_fcm_test_pending') === '1';
    syncNativeAndroidFcm(shouldTest);
  } else if (typeof Notification !== 'undefined' && localStorage.getItem('digicom_native_apk') !== '1') {
    const pushBtn = document.getElementById('btn-push-toggle');
    if (!state.pushClient && typeof DigiPushClient !== 'undefined') {
      state.pushClient = new DigiPushClient();
    }
    if (state.pushClient && state.user && state.user.id) {
      state.pushClient.autoSync(state.user.id).then((ok) => {
        if (ok && pushBtn) pushBtn.classList.add('active');
      }).catch((err) => {
        console.warn('[-] Auto-sync push notification error:', err);
      });
    }
  }

  // Initialize Socket.io
  initSocket();

  // 1. Instant Cache-First Local Storage Hydration (< 1ms, zero network wait)
  if (typeof localStorage !== 'undefined') {
    try {
      // Clean up stale unscoped legacy caches immediately
      localStorage.removeItem('digicom_cached_contacts');
      localStorage.removeItem('digicom_cached_salons');

      const uId = state.user && state.user.id;
      if (uId) {
        const uPinned = localStorage.getItem(`digicom_pinned_${uId}`);
        if (uPinned) state.pinned = new Set(JSON.parse(uPinned));
        const uArchived = localStorage.getItem(`digicom_archived_${uId}`);
        if (uArchived) state.archived = new Set(JSON.parse(uArchived));

        const cachedContacts = localStorage.getItem(`digicom_cached_contacts_${uId}`);
        if (cachedContacts && (!state.contacts || state.contacts.length === 0)) {
          state.contacts = JSON.parse(cachedContacts);
        }
        const cachedSalons = localStorage.getItem(`digicom_cached_salons_${uId}`);
        if (cachedSalons && (!state.salons || state.salons.length === 0)) {
          state.salons = JSON.parse(cachedSalons);
        }
      }
    } catch (e) { }
  }

  // If no cached contacts/salons in storage yet, fetch them from server before initial render
  const hasLocalFeedData = (state.contacts && state.contacts.length > 0) || (state.salons && state.salons.length > 0);
  if (!hasLocalFeedData) {
    await Promise.all([
      loadContacts().catch(() => { }),
      loadSalons().catch(() => { }),
      loadOfficialAnnouncements().catch(() => { })
    ]);
  } else {
    await loadOfficialAnnouncements().catch(() => { });
  }

  // 2. Render initial active tab immediately
  await switchTab(state.activeTab || 'all');

  const urlParams = new URLSearchParams(window.location.search);

  // 3. Instant restoration of active chat or URL deep links
  const coldAnnouncement = urlParams.get('announcement') || sessionStorage.getItem('digicom_pending_announcement');
  const coldSalon = urlParams.get('salon') || urlParams.get('salonId');
  const coldContact = urlParams.get('contact') || urlParams.get('contactId');
  const coldSender = urlParams.get('sender') || urlParams.get('senderId');
  const coldChannel = urlParams.get('channel') || (urlParams.get('support') ? 'support' : null);
  const coldMsg = urlParams.get('msg') || urlParams.get('messageId');

  if (coldAnnouncement) {
    sessionStorage.removeItem('digicom_pending_announcement');
    await window.openOfficialAnnouncementsChannel(coldAnnouncement);
  } else if (coldSalon || coldContact || coldSender || coldChannel) {
    console.log('[+] Deep link detected at startup:', { coldSalon, coldContact, coldSender, coldChannel, coldMsg });
    await navigateToTarget({
      salonId: coldSalon,
      contactId: coldContact || coldSender,
      senderId: coldSender,
      channel: coldChannel,
      messageId: coldMsg,
      focusInput: urlParams.get('focus') === '1'
    });
  } else if (localStorage.getItem('digicom_active_contact')) {
    const savedContactId = localStorage.getItem('digicom_active_contact');
    const found = (state.contacts || []).find(c => String(c.id) === String(savedContactId));
    if (found) {
      await selectContact(found);
    }
  } else if (localStorage.getItem('digicom_active_salon')) {
    const savedSalonId = localStorage.getItem('digicom_active_salon');
    const found = (state.salons || []).find(s => String(s.id) === String(savedSalonId));
    if (found) {
      await selectSalon(found);
    }
  }

  // Remove startup transition lock once initial render is established
  setTimeout(() => {
    if (document.documentElement) document.documentElement.classList.remove('app-launching');
    if (document.body) document.body.classList.remove('app-launching');
    if (!state.activeContact && !state.activeSalon && !state.activeSupportSession) {
      closeMobileChat();
    }
  }, 280);

  // 4. Background Silent Server Sync (Stale-While-Revalidate if local cache was already present)
  if (hasLocalFeedData) {
    Promise.all([
      loadContacts().catch(() => { }),
      loadSalons().catch(() => { })
    ]).then(() => {
      loadPendingContactRequests();
      if (typeof checkAndProcessPendingInvite === 'function') checkAndProcessPendingInvite();
      if (state.user && state.user.role === 'admin') {
        loadSupportConversations().catch(() => { });
      }
    }).catch(() => { });
  } else {
    loadPendingContactRequests();
    if (typeof checkAndProcessPendingInvite === 'function') checkAndProcessPendingInvite();
    if (state.user && state.user.role === 'admin') {
      loadSupportConversations().catch(() => { });
    }
  }

  // Mobile Viewport Scroll Lock & Dynamic --vh Height Protector for Chrome Standalone PWA
  function enforceViewportAlignment() {
    const vh = window.innerHeight * 0.01;
    document.documentElement.style.setProperty('--vh', `${vh}px`);
    if (window.scrollY !== 0 || window.scrollX !== 0) {
      window.scrollTo(0, 0);
    }
    if (document.documentElement && document.documentElement.scrollTop !== 0) {
      document.documentElement.scrollTop = 0;
    }
    if (document.body && document.body.scrollTop !== 0) {
      document.body.scrollTop = 0;
    }

    // Dynamic desktop/responsive window resizing cleanup
    if (window.innerWidth > 900) {
      const chatEl = document.querySelector('.bento-chat');
      const sidebarEl = document.querySelector('.bento-sidebar');
      if (chatEl) {
        chatEl.style.transform = '';
        chatEl.style.transition = '';
        chatEl.style.opacity = '';
        chatEl.style.pointerEvents = '';
      }
      if (sidebarEl) {
        sidebarEl.style.transform = '';
        sidebarEl.style.transition = '';
        sidebarEl.style.opacity = '';
        sidebarEl.style.pointerEvents = '';
      }
    } else {
      if (typeof state !== 'undefined' && (state.activeContact || state.activeSalon)) {
        document.body.classList.add('mobile-chat-open');
        if (document.documentElement) document.documentElement.classList.add('mobile-chat-open');
      }
    }
  }
  window.addEventListener('resize', enforceViewportAlignment, { passive: true });
  window.addEventListener('orientationchange', () => {
    setTimeout(enforceViewportAlignment, 100);
  }, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      enforceViewportAlignment();
    }
  });
  enforceViewportAlignment();
  setTimeout(enforceViewportAlignment, 100);
  setTimeout(enforceViewportAlignment, 350);
  setTimeout(enforceViewportAlignment, 800);
}

function highlightAndScrollMessage(messageId) {
  if (!messageId) return;
  let attempts = 0;
  const maxAttempts = 25;

  const checkAndScroll = () => {
    const el = document.getElementById(messageId) ||
      document.getElementById(`msg_${messageId}`) ||
      document.getElementById(`msg-${messageId}`) ||
      document.querySelector(`[data-msg-id="${messageId}"]`);

    if (el) {
      const bubble = el.querySelector('.msg-bubble') || el;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      bubble.classList.remove('highlight-message');
      void bubble.offsetWidth; // Force CSS reflow
      bubble.classList.add('highlight-message');
      setTimeout(() => {
        bubble.classList.remove('highlight-message');
      }, 3500);
    } else if (attempts < maxAttempts) {
      attempts++;
      setTimeout(checkAndScroll, 200);
    }
  };

  requestAnimationFrame(checkAndScroll);
}

async function navigateToTarget(targetData) {
  if (!targetData) return;
  const payloadData = targetData.data || targetData;
  let salonId = payloadData.salonId || targetData.salonId;
  let contactId = payloadData.contactId || payloadData.senderId || targetData.contactId || targetData.senderId;
  let messageId = payloadData.messageId || targetData.messageId;
  let channel = payloadData.channel || targetData.channel;
  const senderName = payloadData.senderName || payloadData.sender_name || targetData.senderName || targetData.title || 'Contact';
  const salonName = payloadData.salonName || payloadData.salon_name || targetData.salonName || targetData.title || 'Salon';

  const rawUrl = targetData.url || targetData.targetUrl || (payloadData && (payloadData.url || payloadData.targetUrl));
  if (rawUrl) {
    try {
      const parsedUrl = new URL(rawUrl, window.location.origin);
      if (!salonId) salonId = parsedUrl.searchParams.get('salon') || parsedUrl.searchParams.get('salonId');
      if (!contactId) contactId = parsedUrl.searchParams.get('contact') || parsedUrl.searchParams.get('contactId') || parsedUrl.searchParams.get('sender') || parsedUrl.searchParams.get('senderId');
      if (!messageId) messageId = parsedUrl.searchParams.get('msg') || parsedUrl.searchParams.get('messageId');
      if (!channel) channel = parsedUrl.searchParams.get('channel');
    } catch (e) { }
  }

  console.log('[+] navigateToTarget -> switching active conversation to:', { salonId, contactId, messageId, channel, senderName, salonName });
  try {
    fetch('/api/client-log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        level: 'info',
        tag: 'APP_NAV',
        message: `App navigating to target conversation: ${contactId ? 'Contact ' + contactId : 'Salon ' + salonId}`,
        data: { salonId, contactId, messageId, channel, senderName }
      })
    }).catch(() => { });
  } catch (e) { }

  if (targetData.type === 'admin_announcement' || payloadData.type === 'admin_announcement' || (rawUrl && rawUrl.includes('announcement'))) {
    let annId = payloadData.announcementId || targetData.announcementId || payloadData.id || null;
    if (!annId && rawUrl) {
      try {
        annId = new URL(rawUrl, window.location.origin).searchParams.get('announcement');
      } catch (e) { }
    }
    sessionStorage.removeItem('digicom_pending_announcement');
    try {
      const cleanUrl = new URL(window.location.href);
      if (cleanUrl.searchParams.has('announcement')) {
        cleanUrl.searchParams.delete('announcement');
        const qs = cleanUrl.searchParams.toString();
        window.history.replaceState({}, document.title, cleanUrl.pathname + (qs ? '?' + qs : '') + cleanUrl.hash);
      }
    } catch (e) { }

    if (typeof window.openOfficialAnnouncementsChannel === 'function') {
      await window.openOfficialAnnouncementsChannel(annId);
    }
    return;
  }

  if (targetData.openRequests || (targetData.url && targetData.url.includes('openRequests=true'))) {
    await switchTab('contacts');
    showModal('add-contact-modal');
    switchAddContactModalTab('requests');
    return;
  }

  if (channel === 'support' || targetData.type === 'support') {
    if (contactId) {
      if (window.openSupportConversationBySenderId) {
        window.openSupportConversationBySenderId(contactId);
      }
    } else {
      await switchTab('support');
    }
    if (messageId) highlightAndScrollMessage(messageId);
    return;
  }

  if (targetData.type === 'meeting' || (rawUrl && rawUrl.includes('openSalonMeeting=true'))) {
    if (typeof window.stopMeetingRingtone === 'function') {
      window.stopMeetingRingtone();
    }
    if (salonId) {
      await switchTab('salons');
      let found = Array.isArray(state.salons) ? state.salons.find(s => String(s.id) === String(salonId)) : null;
      if (!found) found = { id: salonId, name: salonName };
      await selectSalon(found);
      openMobileChat();
    }
    const room = targetData.roomName || (rawUrl && new URL(rawUrl, window.location.origin).searchParams.get('roomName'));
    if (room && typeof window.joinSalonMeeting === 'function') {
      setTimeout(() => {
        window.joinSalonMeeting(room, salonId);
      }, 350);
    }
    return;
  }

  if (salonId) {
    await switchTab('salons');
    let found = Array.isArray(state.salons) ? state.salons.find(s => String(s.id) === String(salonId)) : null;
    if (!found) {
      found = { id: salonId, name: salonName };
    }
    await selectSalon(found);
    openMobileChat();
    if (messageId) {
      highlightAndScrollMessage(messageId);
    }
    if (targetData.focusInput) {
      setTimeout(() => {
        const inp = document.getElementById('message-input');
        if (inp) {
          inp.focus();
          scrollToBottom(false);
          setTimeout(() => scrollToBottom(false), 80);
          setTimeout(() => scrollToBottom(false), 250);
          setTimeout(() => scrollToBottom(false), 500);
        }
      }, 300);
    }
    // Background async refresh without blocking UI
    if (!state.salons || !Array.isArray(state.salons) || state.salons.length === 0) {
      authFetch('/api/salons').then(r => r.ok && r.json()).then(sData => {
        if (sData) state.salons = sData.salons || sData || [];
      }).catch(() => { });
    }
  } else if (contactId) {
    const rawContactId = String(contactId);
    await switchTab('contacts');
    let found = Array.isArray(state.contacts)
      ? state.contacts.find(c => String(c.id) === rawContactId || String(c.id) === rawContactId.replace(/^admin_/, '') || (c.username && c.username.toLowerCase() === senderName.toLowerCase()))
      : null;
    if (!found) {
      found = { id: rawContactId, username: senderName, display_name: senderName };
    }
    selectContact(found);
    openMobileChat();
    if (messageId) {
      highlightAndScrollMessage(messageId);
    }
    if (targetData.focusInput) {
      setTimeout(() => {
        const inp = document.getElementById('message-input');
        if (inp) {
          inp.focus();
          scrollToBottom(false);
          setTimeout(() => scrollToBottom(false), 80);
          setTimeout(() => scrollToBottom(false), 250);
          setTimeout(() => scrollToBottom(false), 500);
        }
      }, 300);
    }

    // Background async refresh without blocking UI
    if (!state.contacts || !Array.isArray(state.contacts) || state.contacts.length === 0) {
      authFetch('/api/contacts').then(r => r.ok && r.json()).then(cData => {
        if (cData) state.contacts = cData.contacts || cData || [];
      }).catch(() => { });
    }
  }

  // Handle openDeadlines modal popup when coming from push notification
  if (targetData.openDeadlines || (targetData.url && targetData.url.includes('openDeadlines=true')) || (rawUrl && rawUrl.includes('openDeadlines=true'))) {
    setTimeout(() => {
      if (window.openDirectDeadlinesModal) window.openDirectDeadlinesModal();
    }, 400);
  }

  // Announcements modal removed per user preference
  // checkLatestSystemAnnouncement();

  // Clean URL parameters cleanly without reloading page
  if (window.location.search) {
    try {
      window.history.replaceState({}, document.title, window.location.pathname);
    } catch (e) { }
  }
}
window.navigateToTarget = navigateToTarget;
window.highlightAndScrollMessage = highlightAndScrollMessage;

function isUserOnline(userId) {
  if (!userId || !Array.isArray(state.onlineUserIds)) return false;
  const strId = String(userId);
  return state.onlineUserIds.some(id => String(id) === strId);
}

function updateOnlineIndicatorsInLists(userId, isOnline) {
  const strId = String(userId);
  const contactItems = document.querySelectorAll(`.contact-card[data-user-id="${strId}"], .contact-item[data-user-id="${strId}"]`);
  contactItems.forEach(contactItem => {
    let microDot = contactItem.querySelector('.micro-dot');
    const avatarBox = contactItem.querySelector('.contact-avatar-box, .salon-icon-box');
    if (isOnline) {
      if (!microDot && avatarBox && !contactItem.querySelector('.salon-icon-box')) {
        microDot = document.createElement('div');
        microDot.className = 'micro-dot online';
        microDot.title = 'En ligne';
        avatarBox.appendChild(microDot);
      } else if (microDot) {
        microDot.classList.add('online');
        microDot.style.display = 'block';
        microDot.title = 'En ligne';
      }
    } else {
      if (microDot) {
        microDot.remove();
      }
    }
    const badge = contactItem.querySelector('.contact-online-badge, .status-indicator');
    if (badge) {
      badge.className = isOnline ? 'contact-online-badge online' : 'contact-online-badge offline';
    }
  });

  if (state.activeContact && String(state.activeContact.id) === strId) {
    updateActiveContactStatus();
  }
  if (state.activeSupportSession && String(state.activeSupportSession) === strId) {
    const statusEl = document.getElementById('active-contact-status');
    if (statusEl) {
      statusEl.style.display = 'none';
      statusEl.textContent = '';
    }
  }
}

function initSocket() {
  if (typeof io === 'undefined') {
    console.warn('[!] Socket.io library not available offline. Operating in local store mode.');
    return;
  }
  if (state.socket && state.socket.connected) {
    if (state.user) {
      state.socket.emit('authenticate', {
        ...state.user,
        token: state.token || (typeof localStorage !== 'undefined' ? localStorage.getItem('digicom_token') : null)
      });
    }
    return;
  }
  if (state.socket) {
    try {
      state.socket.off();
      state.socket.disconnect();
    } catch (e) { }
    state.socket = null;
  }
  state.socket = io({
    transports: ['polling', 'websocket'],
    upgrade: true,
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    randomizationFactor: 0.3,
    reconnectionAttempts: Infinity,
    timeout: 20000
  });

  window.socket = state.socket;

  // Auto-reconnect when device regains connectivity (e.g. mobile data turned back on)
  if (!window._digiOnlineListenerBound) {
    window._digiOnlineListenerBound = true;
    window.addEventListener('online', () => {
      console.log('[+] Device network online event detected, reconnecting socket...');
      if (state.socket && !state.socket.connected) {
        state.socket.connect();
      }
      flushOutbox();
      if (state.user) {
        Promise.all([loadContacts().catch(() => { }), loadSalons().catch(() => { })]).catch(() => { });
      }
    });
  }

  let _hasSocketConnectedOnce = false;
  state.socket.on('connect', () => {
    const isReconnect = _hasSocketConnectedOnce;
    _hasSocketConnectedOnce = true;
    console.log('[+] Socket connected:', state.socket.id);
    if (state.user) {
      state.socket.emit('authenticate', {
        ...state.user,
        token: state.token || (typeof localStorage !== 'undefined' ? localStorage.getItem('digicom_token') : null)
      });
    }
    const isDocVisible = !document.hidden && document.visibilityState === 'visible' && (typeof document.hasFocus === 'function' ? document.hasFocus() : true);
    if (state.activeContact && isDocVisible) {
      state.socket.emit('enter_active_chat', { partnerId: state.activeContact.id });
      markConversationReadLocally({ contactId: state.activeContact.id, emitToServer: true });
      if (typeof dismissPushNotificationForChat === 'function') {
        dismissPushNotificationForChat({ contactId: state.activeContact.id });
      }
    }
    if (state.activeSalon) {
      state.socket.emit('join_salon', state.activeSalon.id);
      if (isDocVisible) {
        state.socket.emit('enter_active_chat', { partnerId: state.activeSalon.id });
        markConversationReadLocally({ salonId: state.activeSalon.id, emitToServer: true });
        if (typeof dismissPushNotificationForChat === 'function') {
          dismissPushNotificationForChat({ salonId: state.activeSalon.id });
        }
      }
    }
    if (state.salons && state.salons.length > 0) {
      state.salons.forEach(s => state.socket.emit('join_salon', s.id));
    }
    if (isReconnect && state.user) {
      Promise.all([loadContacts().catch(() => { }), loadSalons().catch(() => { })]).catch(() => { });
    }
    flushOutbox();
  });

  state.socket.on('presence_initial', (data) => {
    state.onlineUserIds = data.onlineUserIds || [];
    renderCurrentActiveTabFeed();
    updateActiveContactStatus();
  });

  state.socket.on('presence_delta', (data) => {
    if (!data || !data.userId) return;
    if (data.status === 'online') {
      if (!state.onlineUserIds.includes(data.userId)) {
        state.onlineUserIds.push(data.userId);
      }
      if (state.activeContact && (String(state.activeContact.id) === String(data.userId) || String(state.activeContact.id).replace(/^admin_/, '') === String(data.userId).replace(/^admin_/, ''))) {
        const sentReceipts = document.querySelectorAll('.msg-read-receipt.sent');
        sentReceipts.forEach(el => {
          el.className = 'msg-read-receipt msg-status-eye delivered';
          el.title = 'Message distribué (destinataire en ligne)';
          el.innerHTML = `
            <svg width="16" height="11" viewBox="0 0 16 11" fill="none" stroke="#8696a0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M1.5 6L4.5 9L11.5 2"/>
              <path d="M5.5 6L8.5 9L15.5 2"/>
            </svg>
          `;
        });
      }
    } else if (data.status === 'offline') {
      state.onlineUserIds = state.onlineUserIds.filter(id => String(id) !== String(data.userId));
      if (state.activeContact && (String(state.activeContact.id) === String(data.userId) || String(state.activeContact.id).replace(/^admin_/, '') === String(data.userId).replace(/^admin_/, ''))) {
        if (data.lastActive) state.activeContact.last_active_at = data.lastActive;
        if (data.privacyLastSeen) state.activeContact.privacy_last_seen = data.privacyLastSeen;
      }
      if (Array.isArray(state.contacts)) {
        const targetC = state.contacts.find(c => String(c.id) === String(data.userId) || String(c.id).replace(/^admin_/, '') === String(data.userId).replace(/^admin_/, ''));
        if (targetC) {
          if (data.lastActive) targetC.last_active_at = data.lastActive;
          if (data.privacyLastSeen) targetC.privacy_last_seen = data.privacyLastSeen;
        }
      }
    }
    updateActiveContactStatus();
    updateOnlineIndicatorsInLists(data.userId, data.status === 'online');
  });

  state.socket.on('presence_update', (data) => {
    if (data.onlineUserIds) {
      state.onlineUserIds = data.onlineUserIds;
    }
    renderCurrentActiveTabFeed();
    updateActiveContactStatus();
  });

  state.socket.on('admin_announcement', (data) => {
    if (!data || !data.content) return;
    const incoming = {
      id: data.id || data.announcementId || Date.now(),
      title: data.title || 'Annonce Officielle DigiCom',
      content: data.content,
      image_url: data.image_url || data.image || null,
      author_name: data.author_name || 'Direction DigiCom',
      created_at: data.created_at || data.timestamp || new Date().toISOString()
    };
    if (!Array.isArray(state.systemAnnouncements)) state.systemAnnouncements = [];
    const existsIdx = state.systemAnnouncements.findIndex(a => String(a.id) === String(incoming.id));
    if (existsIdx >= 0) {
      state.systemAnnouncements[existsIdx] = incoming;
    } else {
      state.systemAnnouncements.push(incoming);
    }

    if (state.activeOfficialChannel) {
      markOfficialAnnouncementsSeen();
      renderOfficialAnnouncementsFeed(incoming.id);
    } else if (typeof showInAppToast === 'function') {
      showInAppToast({
        title: `📢 ${incoming.title}`,
        body: 'Nouvelle annonce officielle — appuyez pour lire',
        type: 'private',
        onClick: () => {
          if (typeof window.openOfficialAnnouncementsChannel === 'function') {
            window.openOfficialAnnouncementsChannel(incoming.id);
          }
        }
      });
    }
    renderCurrentActiveTabFeed();
    updateAllTabsBadges();
  });

  state.socket.on('admin_announcements_cleared', () => {
    state.systemAnnouncements = [];
    if (state.activeOfficialChannel) {
      renderOfficialAnnouncementsFeed();
    }
    renderCurrentActiveTabFeed();
    updateAllTabsBadges();
  });

  state.socket.on('admin_reset_request', (data) => {
    if (state.user && state.user.role === 'admin') {
      if (typeof window.loadAdminResetRequests === 'function') {
        window.loadAdminResetRequests();
      }
      console.log(`[!] Demande de code temporaire reçue pour: @${data.username}`);
    }
  });

  state.socket.on('force_disconnect', (data) => {
    const reasonMsg = data && data.reason ? data.reason : 'Votre connexion a été interrompue par l\'administration.';
    if (typeof showInAppToast === 'function') {
      showInAppToast({ title: 'Session interrompue', body: reasonMsg, type: 'private' });
    }
    if (typeof window.performSeamlessLogoutReset === 'function') {
      window.performSeamlessLogoutReset();
    }
  });

  state.socket.on('user_nuked', (data) => {
    const nukedId = data && data.userId ? String(data.userId) : '';
    if (!nukedId) return;
    if (Array.isArray(state.contacts)) {
      state.contacts = state.contacts.filter(c => String(c.id) !== nukedId);
    }
    if (state.directMessages && state.directMessages[nukedId]) {
      delete state.directMessages[nukedId];
    }
    if (state.unreadCounts && state.unreadCounts[nukedId]) {
      delete state.unreadCounts[nukedId];
    }
    if (state.activeContact && String(state.activeContact.id) === nukedId) {
      state.activeContact = null;
      const feedEl = document.getElementById('messages-feed');
      if (feedEl) feedEl.innerHTML = '';
    }
    updateCachedContactPreview(nukedId, null, { clearPreview: true, unreadCount: 0 });
    renderCurrentActiveTabFeed();
    updateAllTabsBadges();
  });

  state.socket.on('auth_error', (err) => {
    console.warn('[!] Socket auth error:', err ? err.error : 'Session expired');
  });

  // Rejection notification if sending to unverified contact (Sovereign Rule)
  state.socket.on('message_rejected', (data) => {
    if (typeof showToast === 'function') {
      showToast(data.error || 'Message rejeté : cet utilisateur ne fait pas partie de vos contacts.', 'error');
    }
  });

  // Direct 1-to-1 Message Received
  state.socket.on('private_message', (msg) => {
    const otherPartyId = msg.senderId === state.user.id ? msg.receiverId : msg.senderId;

    if (msg.id) {
      if (state.processedMsgIds.has(msg.id)) return;
      state.processedMsgIds.add(msg.id);
      if (state.processedMsgIds.size > 500) {
        const first = state.processedMsgIds.values().next().value;
        state.processedMsgIds.delete(first);
      }
    }

    if (!state.directMessages[otherPartyId]) {
      state.directMessages[otherPartyId] = [];
    }

    if (window.digiStore) {
      window.digiStore.saveMessage(msg).catch(() => { });
    }

    // Multi-device sync: if this message was sent by us (from PC or another device),
    // clear unread state & notifications on this device, and append if sent from a different device.
    if (msg.senderId === state.user.id) {
      const alreadyRendered = state.directMessages[otherPartyId].some(m => m && m.id && m.id === msg.id);
      state.unreadCounts[otherPartyId] = 0;
      if (typeof dismissPushNotificationForChat === 'function') {
        dismissPushNotificationForChat({ contactId: otherPartyId });
      }
      if (!alreadyRendered) {
        state.directMessages[otherPartyId].push(msg);
        if (state.activeContact && String(state.activeContact.id) === String(otherPartyId)) {
          appendMessageToFeed(msg, false, true);
          scrollToBottom(false);
          requestAnimationFrame(() => scrollToBottom(false));
        }
      } else {
        const existingMsg = state.directMessages[otherPartyId].find(m => m && m.id && m.id === msg.id);
        if (existingMsg) {
          existingMsg.status = 'sent';
          existingMsg.isPending = false;
          existingMsg.pending = false;
          if (msg.timestamp) existingMsg.timestamp = msg.timestamp;
        }
      }
      updateCachedContactPreview(otherPartyId, msg, { unreadCount: 0 });
      renderCurrentActiveTabFeed();
      updateAllTabsBadges();
      return;
    }

    state.directMessages[otherPartyId].push(msg);

    const isChatVisibleToUser = Boolean(
      state.activeContact &&
      String(state.activeContact.id) === String(otherPartyId) &&
      !document.hidden &&
      document.visibilityState === 'visible' &&
      (typeof document.hasFocus === 'function' ? document.hasFocus() : true)
    );

    if (!isChatVisibleToUser) {
      state.unreadCounts[otherPartyId] = (state.unreadCounts[otherPartyId] || 0) + 1;
      updateCachedContactPreview(otherPartyId, msg, { unreadCount: state.unreadCounts[otherPartyId] });
      renderCurrentActiveTabFeed();
      updateAllTabsBadges();

      let textSnippet = typeof getCleanMessageDisplayText === 'function'
        ? getCleanMessageDisplayText(msg.content)
        : (typeof msg.content === 'object' ? (msg.content.text || msg.content.caption || 'Nouveau fichier') : msg.content);
      if (!textSnippet) textSnippet = 'Nouveau message';

      const isElectronApp = Boolean(window.digicomDesktop && window.digicomDesktop.isElectron);
      const isWindowAway = Boolean(document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus()));

      // If page is visible (user is in Digicom but on another conversation/tab), show in-app toast
      if (!document.hidden) {
        showInAppToast({
          title: msg.senderName || 'Discussion',
          body: textSnippet,
          type: 'private',
          senderId: otherPartyId
        });
      }

      // Always play notification sound when visible OR in Electron desktop app (even minimized to tray)
      if (!document.hidden || isElectronApp) {
        playNotificationSound();
      }

      // Native OS notification: always in Electron when window is hidden/unfocused, or Web fallback when WebPush is not active
      const hasWebPushSub = Boolean(state.pushClient && state.pushClient.isSubscribed);
      if ((isElectronApp && isWindowAway) || (!isElectronApp && isWindowAway && !hasWebPushSub)) {
        showLocalNotification(msg.senderName || 'DigiCom', textSnippet, {
          channel: 'direct',
          contactId: String(otherPartyId),
          messageId: msg.id
        });
      }

      // If this contact was previously selected, append silently to feed without marking as read
      if (state.activeContact && String(state.activeContact.id) === String(otherPartyId)) {
        appendMessageToFeed(msg, false, false);
      }
    } else {
      // User is actively staring at this conversation right now!
      state.unreadCounts[otherPartyId] = 0;
      if (state.socket) {
        state.socket.emit('mark_read', { senderId: otherPartyId });
      }
      if (typeof dismissPushNotificationForChat === 'function') {
        dismissPushNotificationForChat({ contactId: otherPartyId });
      }
      updateCachedContactPreview(otherPartyId, msg, { unreadCount: 0 });
      renderCurrentActiveTabFeed();
      updateAllTabsBadges();

      // Append incoming message in active conversation and auto-scroll to bottom
      appendMessageToFeed(msg, false, true);
      playNotificationSound();
      scrollToBottom(false);
      requestAnimationFrame(() => scrollToBottom(false));
      setTimeout(() => scrollToBottom(true), 80);
    }
  });

  // Cross-Device Read & Notification Dismissal Sync (PC <-> Android <-> PWA)
  state.socket.on('sync_read_state', (data) => {
    if (!data) return;
    const { contactId, salonId, all } = data;
    if (all) {
      state.unreadCounts = {};
      state.unreadSalonCounts = {};
      (state.contacts || []).forEach(c => { c.unreadCount = 0; });
      (state.salons || []).forEach(s => { s.unread_count = 0; });
      persistSidebarCache();
      renderCurrentActiveTabFeed();
      updateAllTabsBadges();
      if (typeof dismissPushNotificationForChat === 'function') {
        dismissPushNotificationForChat({ all: true });
      }
      return;
    }
    if (contactId) {
      const cStr = String(contactId);
      const cClean = cStr.replace(/^admin_/, '');
      state.unreadCounts[cStr] = 0;
      state.unreadCounts[cClean] = 0;
      updateCachedContactPreview(cStr, null, { unreadCount: 0 });
      renderCurrentActiveTabFeed();
      updateAllTabsBadges();
      if (typeof dismissPushNotificationForChat === 'function') {
        dismissPushNotificationForChat({ contactId: cStr });
      }
    }
    if (salonId) {
      const sStr = String(salonId);
      state.unreadSalonCounts[sStr] = 0;
      updateCachedSalonPreview(sStr, null, { unreadCount: 0 });
      renderCurrentActiveTabFeed();
      updateAllTabsBadges();
      if (typeof dismissPushNotificationForChat === 'function') {
        dismissPushNotificationForChat({ salonId: sStr });
      }
    }
  });

  // Real-time Read Receipts (Messenger-Style Micro-Avatar & Double Check)
  state.socket.on('messages_read_by_recipient', (data) => {
    const readerClean = String(data && data.readerId || '').replace(/^admin_/, '');
    if (!readerClean) return;
    const activeClean = state.activeContact ? String(state.activeContact.id).replace(/^admin_/, '') : '';

    // Always update in-memory messages & cached contact preview (even when viewing another chat)
    for (const k in state.directMessages) {
      if (String(k).replace(/^admin_/, '') === readerClean) {
        state.directMessages[k].forEach(m => {
          if (state.user && (m.senderId === state.user.id || m.sender_id === state.user.id)) {
            m.is_read = 1;
            m.isRead = true;
          }
        });
      }
    }
    updateCachedContactPreview(data.readerId, null, { isRead: true });

    if (state.activeContact && (String(state.activeContact.id) === String(data.readerId) || readerClean === activeClean)) {
      const unreadReceipts = document.querySelectorAll('.msg-read-receipt.unread, .msg-read-receipt.delivered, .msg-read-receipt.sent, .msg-status-eye.unread');
      unreadReceipts.forEach(el => {
        el.className = 'msg-read-receipt msg-status-eye read';
        el.title = `Message lu`;
        el.innerHTML = `
          <svg width="16" height="11" viewBox="0 0 16 11" fill="none" stroke="#34b7f1" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M1.5 6L4.5 9L11.5 2"/>
            <path d="M5.5 6L8.5 9L15.5 2"/>
          </svg>
        `;
      });
    }

    renderCurrentActiveTabFeed();
  });

  // Real-time Contact Removed Event
  state.socket.on('contact_removed', (data) => {
    const cId = data && data.contactId;
    if (!cId) return;
    const cleanCId = String(cId).replace(/^admin_/, '');
    if (state.activeContact) {
      const activeClean = String(state.activeContact.id).replace(/^admin_/, '');
      if (activeClean === cleanCId) {
        state.activeContact = null;
        showEmptyFeed(true, 'Ce contact a été retiré de vos liaisons.');
        if (typeof showToast === 'function') {
          showToast('Cette liaison de contact a été supprimée.', 'info');
        }
      }
    }
    loadContacts();
  });

  // Contact Request & Direct Connection Real-time Events
  state.socket.on('contact_added', (data) => {
    loadContacts();
    if (data && data.contact) {
      showInAppToast({
        title: 'Nouveau Contact Connecté',
        body: `${data.contact.displayName || data.contact.display_name || data.contact.username} fait désormais partie de vos contacts.`,
        type: 'system'
      });
    }
  });

  state.socket.on('new_contact_request', (data) => {
    playNotificationSound();
    showInAppToast({
      title: 'Demande de contact reçue',
      body: `${data.sender.displayName || data.sender.username} (@${data.sender.username}) souhaite vous ajouter. Cliquez pour voir.`,
      type: 'system',
      onClick: () => {
        switchTab('contacts');
        showModal('add-contact-modal');
        switchAddContactModalTab('requests');
      }
    });
    loadPendingContactRequests();
  });

  state.socket.on('contact_request_accepted', (data) => {
    loadContacts();
    if (data && data.contact) {
      showInAppToast({
        title: 'Demande acceptée',
        body: `Votre demande à @${data.contact.username} a été acceptée.`,
        type: 'system',
        onClick: () => {
          switchTab('contacts');
          const found = state.contacts ? state.contacts.find(c => c.id === data.contact.id) : null;
          if (found) selectContact(found);
        }
      });
    }
  });

  state.socket.on('contact_request_rejected', (data) => {
    if (data && data.receiver) {
      showInAppToast({
        title: 'Demande refusée',
        body: `Votre demande à @${data.receiver.username} a été refusée.`,
        type: 'system'
      });
    }
  });

  // Real-time Salon Read Receipts (Modern Micro-Indicator in Salons with Reader Details)
  state.socket.on('salon_messages_read', (data) => {
    if (!data || !data.salonId) return;
    const salonId = String(data.salonId);
    const myId = state.user ? String(state.user.id) : '';
    const isReadByOther = !data.readerId || String(data.readerId) !== myId;

    if (isReadByOther) {
      if (state.salonMessages[data.salonId]) {
        state.salonMessages[data.salonId].forEach(m => {
          if (String(m.senderId || m.sender_id || '') === myId) {
            m.is_read = 1;
            m.isRead = true;
            m.read_count = (m.read_count || 0) + 1;
          }
        });
      }
      updateCachedSalonPreview(salonId, null, { isRead: true });
    }

    if (isReadByOther && state.activeSalon && String(state.activeSalon.id) === salonId) {
      const unreadReceipts = document.querySelectorAll('.msg-read-receipt.unread, .msg-status-eye.unread');
      unreadReceipts.forEach(el => {
        const row = el.closest('.message-row');
        const msgId = row ? (row.dataset.msgId || row.id) : '';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'msg-read-receipt msg-status-eye read salon-read-btn';
        btn.dataset.msgId = msgId;
        btn.dataset.salonId = salonId;
        btn.title = 'Lu par 1 membre(s) - Cliquer pour voir les détails';
        btn.onclick = (e) => {
          e.stopPropagation();
          window.showSalonMessageReaders(salonId, msgId);
        };
        btn.innerHTML = `
          <div class="msg-read-avatar" style="width: 14px; height: 14px; box-shadow: none;">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="20 6 9 17 4 12"></polyline>
            </svg>
          </div>
          <span class="salon-read-count">1</span>
        `;
        el.replaceWith(btn);
      });
    }

    renderCurrentActiveTabFeed();
  });

  // Real-time Support Read Receipts (Modern Micro-Indicator in Support Chat)
  state.socket.on('support_read_receipt', (data) => {
    if (state.activeSupportSession && String(state.activeSupportSession) === String(data.senderId)) {
      const unreadReceipts = document.querySelectorAll('.msg-read-receipt.unread, .msg-status-eye.unread');
      unreadReceipts.forEach(el => {
        el.className = 'msg-read-receipt msg-status-eye read';
        el.title = 'Message lu';
        el.innerHTML = `
          <div class="msg-read-avatar" style="width: 14px; height: 14px; box-shadow: none;">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="20 6 9 17 4 12"></polyline>
            </svg>
          </div>
        `;
      });

      if (state.supportMessages[data.senderId]) {
        state.supportMessages[data.senderId].forEach(m => {
          if (m.senderId === 'admin' || m.senderId === state.user.id || m.sender_id === state.user.id) {
            m.is_read = 1;
            m.isRead = true;
          }
        });
      }
    }
  });

  // Support Message (RebOnly SOS Widget & Admin Reply)
  state.socket.on('support_message', (msg) => {
    // Determine the student / target user ID for this support conversation
    const targetId = (msg.senderId === 'admin' || msg.senderId === state.user.id) ? msg.receiverId : msg.senderId;
    if (!targetId) return;

    if (!state.supportMessages[targetId]) {
      state.supportMessages[targetId] = [];
    }
    state.supportMessages[targetId].push(msg);

    const isFromOther = (msg.senderId !== 'admin' && msg.senderId !== state.user.id);
    if (isFromOther) {
      playNotificationSound();
    }

    const isCurrentActive = Boolean(
      state.activeSupportSession &&
      String(state.activeSupportSession) === String(targetId) &&
      !document.hidden &&
      document.visibilityState === 'visible' &&
      (typeof document.hasFocus === 'function' ? document.hasFocus() : true)
    );

    if (isCurrentActive) {
      if (state.socket && isFromOther) {
        state.socket.emit('support_mark_read', { senderId: targetId });
      }
      appendMessageToFeed(msg, true);
      scrollToBottom(true);
    } else if (isFromOther) {
      let textSnippet = typeof msg.content === 'object' ? (msg.content.text || 'Alerte SOS') : msg.content;
      if (typeof textSnippet === 'string' && (textSnippet.startsWith('{') || textSnippet.startsWith('&quot;{'))) {
        try {
          const inner = JSON.parse(textSnippet.replace(/&quot;/g, '"'));
          textSnippet = inner.text || 'Demande d\'assistance SOS';
        } catch (e) { }
      }

      showInAppToast({
        title: `SOS Support - ${msg.senderName || 'Formateur'}`,
        body: textSnippet,
        type: 'support',
        senderId: targetId
      });

      const isElectronApp = Boolean(window.digicomDesktop && window.digicomDesktop.isElectron);
      const isWindowAway = Boolean(document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus()));
      if (isElectronApp && isWindowAway) {
        showLocalNotification(`SOS Support • ${msg.senderName || 'Formateur'}`, textSnippet, {
          channel: 'support',
          contactId: String(targetId)
        });
      }
    }

    if (state.user.role === 'admin') {
      loadSupportConversations();
    }
  });

  // ---------------- SALON REALTIME SOCKET LISTENERS ----------------
  state.socket.on('salon_created', (data) => {
    if (data && data.salon) {
      const exists = state.salons.some(s => String(s.id) === String(data.salon.id));
      if (!exists) {
        state.salons.unshift(data.salon);
        persistSidebarCache();
        renderCurrentActiveTabFeed();
        updateAllTabsBadges();
        state.socket.emit('join_salon', data.salon.id);
        showInAppToast({
          title: `Nouveau Salon : ${formatSalonName(data.salon.name)}`,
          body: `Vous avez été ajouté à ce Salon.`,
          type: 'private'
        });
        playNotificationSound();
      }
    }
  });

  state.socket.on('salon_invited', (data) => {
    if (data && data.salonId) {
      loadSalons();
      state.socket.emit('join_salon', data.salonId);
      showInAppToast({
        title: 'Invitation à un Salon',
        body: 'Vous avez été ajouté à un nouveau Salon.',
        type: 'private'
      });
      playNotificationSound();
    }
  });

  state.socket.on('salon_updated', async (data) => {
    if (data && data.salonId) {
      await loadSalons();
      if (state.activeSalon && String(state.activeSalon.id) === String(data.salonId)) {
        const refreshed = (state.salons || []).find(s => String(s.id) === String(data.salonId));
        if (refreshed && refreshed.my_role) {
          state.activeSalon.my_role = refreshed.my_role;
        }
        try {
          const memRes = await authFetch(`/api/salons/${data.salonId}/members`);
          if (memRes.ok) {
            const memData = await memRes.json();
            state.activeSalonMembers = memData.members || [];
          }
        } catch (e) { }

        if (data.name) {
          state.activeSalon.name = data.name;
          const formattedName = formatSalonName(data.name);
          const headerName = document.getElementById('active-contact-name');
          if (headerName) headerName.textContent = formattedName;
          const inputEl = document.getElementById('message-input');
          if (inputEl && !inputEl.disabled) inputEl.placeholder = `Écrire dans ${formattedName}...`;
        }
        if (data.description !== undefined) {
          state.activeSalon.description = data.description;
        }
        if (data.broadcastOnly !== undefined) {
          state.activeSalon.broadcast_only = data.broadcastOnly ? 1 : 0;
        }
        const isSalonAdmin = isCurrentActiveSalonAdmin();
        const menuItemBroadcast = document.getElementById('menu-item-salon-broadcast');
        if (menuItemBroadcast) {
          menuItemBroadcast.style.display = isSalonAdmin ? 'flex' : 'none';
        }
        updateSalonBroadcastComposerState(Boolean(state.activeSalon.broadcast_only), isSalonAdmin);
      }
    }
  });

  state.socket.on('salon_member_blocked_status', (data) => {
    if (data && state.activeSalon && String(data.salonId) === String(state.activeSalon.id)) {
      updateSalonBlockedComposerState(Boolean(data.isBlocked), formatSalonName(state.activeSalon.name));
      if (data.isBlocked) {
        showInAppToast({
          title: 'Accès restreint',
          body: 'Vous avez été bloqué dans ce Salon par l\'administrateur.',
          type: 'private'
        });
      }
    }
  });

  state.socket.on('salon_error', (data) => {
    if (data && data.message) {
      showInAppToast({
        title: 'Action impossible',
        body: data.message,
        type: 'private'
      });
      playNotificationSound();
    }
  });

  state.socket.on('salon_deleted', (data) => {
    if (data && data.salonId) {
      state.salons = state.salons.filter(s => String(s.id) !== String(data.salonId));
      delete state.unreadSalonCounts[data.salonId];
      persistSidebarCache();
      renderCurrentActiveTabFeed();
      updateAllTabsBadges();
      if (state.activeSalon && String(state.activeSalon.id) === String(data.salonId)) {
        state.activeSalon = null;
        showEmptyFeed(true, 'Ce Salon a été supprimé par son administrateur.');
        showInAppToast({
          title: 'Salon supprimé',
          body: 'Ce Salon a été supprimé.',
          type: 'private'
        });
      }
    }
  });

  // Realtime Salon Collaborative Modules Listeners (Tâches, Décisions, Caisse, Fils)
  state.socket.on('salon_task_updated', (data) => {
    if (data && state.activeSalon && String(state.activeSalon.id) === String(data.salonId)) {
      window.salonModulesState.tasks = data.tasks || [];
      const modal = document.getElementById('modal-salon-tasks');
      if (modal && modal.style.display !== 'none') {
        renderKanbanBoard(window.salonModulesState.tasks);
      }
    }
  });

  state.socket.on('salon_decision_updated', (data) => {
    if (data && state.activeSalon && String(state.activeSalon.id) === String(data.salonId)) {
      window.salonModulesState.decisions = data.decisions || [];
      const modal = document.getElementById('modal-salon-decisions');
      if (modal && modal.style.display !== 'none') {
        applyDecisionFilters();
      }
    }
  });

  state.socket.on('salon_finance_updated', (data) => {
    if (data && state.activeSalon && String(state.activeSalon.id) === String(data.salonId)) {
      window.salonModulesState.finances = data.finances;
      const modal = document.getElementById('modal-salon-caisse');
      if (modal && modal.style.display !== 'none') {
        renderCaisse(data.finances);
      }
    }
  });

  state.socket.on('salon_thread_updated', (data) => {
    if (data && state.activeSalon && String(state.activeSalon.id) === String(data.salonId)) {
      const drawer = document.getElementById('drawer-salon-threads');
      if (drawer && drawer.style.display !== 'none' && String(window.salonModulesState.activeThreadParentId) === String(data.parentMessageId)) {
        renderThreadReplies(data.messages || []);
      }
    }
  });

  state.socket.on('new_salon_message', (msg) => {
    const salonId = msg.receiverId || msg.receiver_id;
    if (!salonId) return;

    if (msg.id) {
      if (state.processedMsgIds.has(msg.id)) return;
      state.processedMsgIds.add(msg.id);
      if (state.processedMsgIds.size > 500) {
        const first = state.processedMsgIds.values().next().value;
        state.processedMsgIds.delete(first);
      }
    }

    if (!state.salonMessages[salonId]) {
      state.salonMessages[salonId] = [];
    }

    const isOwnSalonMsg = (msg.senderId === state.user.id || msg.sender_id === state.user.id);
    if (isOwnSalonMsg) {
      state.unreadSalonCounts[salonId] = 0;
      if (typeof dismissPushNotificationForChat === 'function') {
        dismissPushNotificationForChat({ salonId });
      }
    }

    const exists = state.salonMessages[salonId].some(m => m.id === msg.id);
    if (exists) {
      const existingMsg = state.salonMessages[salonId].find(m => m.id === msg.id);
      if (existingMsg) {
        existingMsg.status = 'sent';
        existingMsg.isPending = false;
        existingMsg.pending = false;
        if (msg.timestamp) existingMsg.timestamp = msg.timestamp;
      }
      updateCachedSalonPreview(salonId, msg, isOwnSalonMsg ? { unreadCount: 0 } : {});
      renderCurrentActiveTabFeed();
      updateAllTabsBadges();
      return;
    }

    state.salonMessages[salonId].push(msg);

    const isSalonActive = Boolean(
      state.activeSalon &&
      String(state.activeSalon.id) === String(salonId) &&
      !document.hidden &&
      document.visibilityState === 'visible' &&
      (typeof document.hasFocus === 'function' ? document.hasFocus() : true)
    );

    if (isSalonActive) {
      state.unreadSalonCounts[salonId] = 0;
      if (state.socket && !isOwnSalonMsg) {
        state.socket.emit('salon_mark_read', { salonId });
      }
      if (typeof dismissPushNotificationForChat === 'function') {
        dismissPushNotificationForChat({ salonId });
      }
      updateCachedSalonPreview(salonId, msg, { unreadCount: 0 });
      renderCurrentActiveTabFeed();
      updateAllTabsBadges();
      appendMessageToFeed(msg, false, true);
      if (!isOwnSalonMsg) {
        let isActiveMeetingMsg = false;
        try {
          const rawCheck = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content || {});
          if (rawCheck.includes('"type":"meeting"')) isActiveMeetingMsg = true;
        } catch (e) { }
        if (!isActiveMeetingMsg) {
          playNotificationSound();
        }
      }
      scrollToBottom(false);
      requestAnimationFrame(() => scrollToBottom(false));
      setTimeout(() => scrollToBottom(true), 80);
    } else if (isOwnSalonMsg) {
      updateCachedSalonPreview(salonId, msg, { unreadCount: 0 });
      renderCurrentActiveTabFeed();
      updateAllTabsBadges();
      if (state.activeSalon && String(state.activeSalon.id) === String(salonId)) {
        appendMessageToFeed(msg, false, false);
      }
    } else {
      if (msg.senderId !== state.user.id) {
        state.unreadSalonCounts[salonId] = (state.unreadSalonCounts[salonId] || 0) + 1;
        updateCachedSalonPreview(salonId, msg, { unreadCount: state.unreadSalonCounts[salonId] });
        renderCurrentActiveTabFeed();
        updateAllTabsBadges();

        if (state.activeSalon && String(state.activeSalon.id) === String(salonId)) {
          appendMessageToFeed(msg, false, false);
        }

        let isMeetingMsg = false;
        let snippet = typeof getCleanMessageDisplayText === 'function'
          ? getCleanMessageDisplayText(msg.content)
          : (typeof msg.content === 'object' ? (msg.content.text || msg.content.caption || 'Nouveau fichier') : msg.content);
        try {
          const rawCheck = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content || {});
          if (rawCheck.includes('"type":"meeting"') || rawCheck.includes('"type":"scheduled_meeting"')) {
            isMeetingMsg = true;
          }
        } catch (e) { }
        if (!snippet) snippet = 'Nouveau message';

        if (typeof snippet === 'string' && snippet.includes('[Réunion]')) {
          isMeetingMsg = true;
        }

        const salonObj = state.salons.find(s => String(s.id) === String(salonId));
        const salonName = formatSalonName(salonObj ? salonObj.name : 'Salon');

        // Ne pas afficher le toast générique si c'est une réunion : salon_meeting_started affiche la bannière interactive avec bouton Rejoindre !
        if (isMeetingMsg) {
          return;
        }

        const notifTitle = `${salonName} • ${msg.senderName || msg.sender_name || 'Membre'}`;
        const isElectronApp = Boolean(window.digicomDesktop && window.digicomDesktop.isElectron);
        const isWindowAway = Boolean(document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus()));

        if (!document.hidden) {
          showInAppToast({
            title: notifTitle,
            body: snippet,
            type: 'private'
          });
        }

        if (!document.hidden || isElectronApp) {
          playNotificationSound();
        }

        const hasWebPushSub = Boolean(state.pushClient && state.pushClient.isSubscribed);
        if ((isElectronApp && isWindowAway) || (!isElectronApp && isWindowAway && !hasWebPushSub)) {
          showLocalNotification(notifTitle, snippet, {
            channel: 'salon',
            salonId: String(salonId),
            messageId: msg.id
          });
        }
      }
    }
  });

  state.socket.on('salon_typing', (data) => {
    if (data && data.salonId && state.activeSalon && String(state.activeSalon.id) === String(data.salonId)) {
      if (data.userId === state.user.id || data.senderId === state.user.id) return;
      const bar = document.getElementById('typing-indicator');
      if (bar) {
        if (data.isTyping !== false && data.action !== 'stop') {
          const name = escapeHtml(data.userName || data.senderName || 'Un membre');
          if (data.isRecordingVoice || data.action === 'recording_voice') {
            bar.innerHTML = `
              <div class="typing-recording-wrapper">
                <span class="recording-pulse-mic">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path>
                    <path d="M19 10v2a7 7 0 0 1-14 0v-2"></path>
                    <line x1="12" y1="19" x2="12" y2="23"></line>
                    <line x1="8" y1="23" x2="16" y2="23"></line>
                  </svg>
                </span>
                <span class="typing-recording-text"><strong>${name}</strong> enregistre une note vocale...</span>
              </div>`;
          } else {
            bar.innerHTML = `<div class="typing-dots-wrapper"><span class="typing-dots-name">${name}</span><div class="typing-dots-bubble"><span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span></div></div>`;
          }
          clearTimeout(window.typingTimeout);
          window.typingTimeout = setTimeout(() => {
            if (bar) bar.innerHTML = '';
          }, 2500);
        } else {
          bar.innerHTML = '';
        }
      }
    }

    // Live update in salon conversation card in sidebar
    if (data && data.salonId) {
      updateConversationCardTypingState('salon', data.salonId, data);
    }
  });

  // Typing & Voice recording indicator (Direct chat & Support)
  state.socket.on('typing', (data) => {
    if (data.channel === 'support') {
      if (state.activeTab === 'support' && state.activeSupportSession === data.senderId) {
        const bar = document.getElementById('typing-indicator');
        if (bar) {
          if (data.isTyping === false || data.action === 'stop') {
            bar.innerHTML = '';
            return;
          }
          const name = escapeHtml(data.senderName || 'Le formateur');
          if (data.isRecordingVoice || data.action === 'recording_voice') {
            bar.innerHTML = `
              <div class="typing-recording-wrapper">
                <span class="recording-pulse-mic" style="color: #f43f5e; background: rgba(244,63,94,0.15);">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path>
                    <path d="M19 10v2a7 7 0 0 1-14 0v-2"></path>
                    <line x1="12" y1="19" x2="12" y2="23"></line>
                    <line x1="8" y1="23" x2="16" y2="23"></line>
                  </svg>
                </span>
                <span class="typing-recording-text" style="color: #f43f5e;"><strong>${name}</strong> enregistre une note vocale...</span>
              </div>`;
          } else {
            bar.innerHTML = `<div class="typing-dots-wrapper"><span class="typing-dots-name" style="color: #f43f5e;">${name}</span><div class="typing-dots-bubble"><span class="typing-dot" style="background: #f43f5e;"></span><span class="typing-dot" style="background: #f43f5e;"></span><span class="typing-dot" style="background: #f43f5e;"></span></div></div>`;
          }
          clearTimeout(window.typingTimeout);
          window.typingTimeout = setTimeout(() => {
            if (bar) bar.innerHTML = '';
          }, 2500);
        }
      }
      return;
    }

    if (state.activeContact && data.senderId === state.activeContact.id) {
      const bar = document.getElementById('typing-indicator');
      const statusEl = document.getElementById('active-contact-status');

      if (data.isTyping === false || data.action === 'stop') {
        if (bar) bar.innerHTML = '';
        if (statusEl) {
          statusEl.textContent = '';
          statusEl.style.display = 'none';
        }
      } else if (data.isRecordingVoice || data.action === 'recording_voice') {
        if (bar) {
          bar.innerHTML = `
            <div class="typing-recording-wrapper">
              <span class="recording-pulse-mic">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path>
                  <path d="M19 10v2a7 7 0 0 1-14 0v-2"></path>
                  <line x1="12" y1="19" x2="12" y2="23"></line>
                  <line x1="8" y1="23" x2="16" y2="23"></line>
                </svg>
              </span>
              <span class="typing-recording-text">enregistre une note vocale...</span>
            </div>`;
        }
        if (statusEl) {
          statusEl.innerHTML = `<span class="active-contact-recording-status">Enr. vocal</span>`;
          statusEl.style.display = 'inline-flex';
        }
        clearTimeout(window.typingTimeout);
        window.typingTimeout = setTimeout(() => {
          if (bar) bar.innerHTML = '';
          if (statusEl) {
            statusEl.textContent = '';
            statusEl.style.display = 'none';
          }
        }, 2500);
      } else {
        if (bar) {
          bar.innerHTML = `<div class="typing-dots-bubble"><span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span></div>`;
        }
        if (statusEl) {
          statusEl.innerHTML = `<span class="active-contact-typing-status">en train d'écrire...</span>`;
          statusEl.style.display = 'inline-flex';
        }
        clearTimeout(window.typingTimeout);
        window.typingTimeout = setTimeout(() => {
          if (bar) bar.innerHTML = '';
          if (statusEl) {
            statusEl.textContent = '';
            statusEl.style.display = 'none';
          }
        }, 2500);
      }
    }

    // Live update in contact conversation card in sidebar
    if (data && data.senderId) {
      updateConversationCardTypingState('contact', data.senderId, data);
    }
  });

  // Realtime Message Deletion
  state.socket.on('message_deleted', (data) => {
    const msgId = data && (data.messageId || data.id);
    if (!msgId) return;

    const el = document.getElementById(msgId);
    if (el) {
      el.style.transition = 'opacity 0.25s ease, transform 0.25s ease';
      el.style.opacity = '0';
      el.style.transform = 'scale(0.95)';
      setTimeout(() => el.remove(), 250);
    }

    // Filter out from memory cache and refresh sidebar previews
    let sidebarDirty = false;
    for (const cId in state.directMessages) {
      const beforeLen = state.directMessages[cId].length;
      state.directMessages[cId] = state.directMessages[cId].filter(m => m.id !== msgId);
      if (state.directMessages[cId].length !== beforeLen) {
        sidebarDirty = true;
        const lastRemaining = state.directMessages[cId][state.directMessages[cId].length - 1] || null;
        updateCachedContactPreview(cId, lastRemaining, lastRemaining ? {} : { clearPreview: true });
      }
    }
    for (const sId in state.salonMessages) {
      const beforeLen = state.salonMessages[sId].length;
      state.salonMessages[sId] = state.salonMessages[sId].filter(m => m.id !== msgId);
      if (state.salonMessages[sId].length !== beforeLen) {
        sidebarDirty = true;
        const lastRemaining = state.salonMessages[sId][state.salonMessages[sId].length - 1] || null;
        updateCachedSalonPreview(sId, lastRemaining, lastRemaining ? {} : { clearPreview: true });
      }
    }

    // Remove from IndexedDB cache
    if (window.digiStore) {
      window.digiStore.deleteMessage(msgId).catch(() => { });
    }
    if (sidebarDirty) {
      renderCurrentActiveTabFeed();
    }
  });

  // Realtime Conversation Cleared (Option A)
  state.socket.on('conversation_cleared', (data) => {
    if (!data) return;
    if (data.contactId) {
      state.directMessages[data.contactId] = [];
      if (window.digiStore && state.user) {
        window.digiStore.clearMessagesForChat(state.user.id, data.contactId).catch(() => { });
      }
      if (state.activeContact && String(state.activeContact.id) === String(data.contactId)) {
        const feed = document.getElementById('messages-feed');
        if (feed) feed.innerHTML = '';
        showEmptyFeed(true, 'Discussion effacée.');
      }
    } else if (data.salonId) {
      state.salonMessages[data.salonId] = [];
      if (window.digiStore) {
        window.digiStore.clearMessagesForSalon(data.salonId).catch(() => { });
      }
      if (state.activeSalon && String(state.activeSalon.id) === String(data.salonId)) {
        const feed = document.getElementById('messages-feed');
        if (feed) feed.innerHTML = '';
        showEmptyFeed(true, 'L\'historique du salon a été effacé.');
      }
    }
    renderCurrentActiveTabFeed();
    updateAllTabsBadges();
  });

  state.socket.on('support_conversation_cleared', (data) => {
    if (!data || !data.supportId) return;
    const sId = data.supportId;
    state.supportMessages[sId] = [];
    state.supportConversations = (state.supportConversations || []).filter(c => String(c.sender_id) !== String(sId));
    if (state.activeSupportSession && String(state.activeSupportSession) === String(sId)) {
      state.activeSupportSession = null;
      const feed = document.getElementById('messages-feed');
      if (feed) feed.innerHTML = '';
      showEmptyFeed(true, 'Ticket SOS effacé.');
    }
    renderCurrentActiveTabFeed();
    updateAllTabsBadges();
  });

  // Realtime User Avatar & Profile Updates
  state.socket.on('user_avatar_updated', (data) => {
    if (!data || !data.userId) return;
    const uId = String(data.userId);
    if (state.user && String(state.user.id) === uId) {
      state.user.avatarUrl = data.avatarUrl;
      state.user.avatar_url = data.avatarUrl;
      localStorage.setItem('digicom_user', JSON.stringify(state.user));
      updateCurrentUserUI();
    }
    if (state.contacts && Array.isArray(state.contacts)) {
      const found = state.contacts.find(c => String(c.id) === uId);
      if (found) {
        found.avatar_url = data.avatarUrl;
        found.avatarUrl = data.avatarUrl;
        renderCurrentActiveTabFeed();
      }
    }
    if (state.activeContact && String(state.activeContact.id) === uId) {
      state.activeContact.avatar_url = data.avatarUrl;
      state.activeContact.avatarUrl = data.avatarUrl;
      const avatarEl = document.getElementById('active-contact-avatar');
      if (avatarEl) {
        const initial = (state.activeContact.display_name || state.activeContact.username || '?').charAt(0).toUpperCase();
        if (data.avatarUrl) {
          avatarEl.innerHTML = `<img src="${escapeHtml(data.avatarUrl)}" class="chat-header-avatar-img" alt="${escapeHtml(state.activeContact.display_name || state.activeContact.username)}" onerror="this.onerror=null; this.replaceWith('${initial}');">`;
        } else {
          avatarEl.textContent = initial;
        }
      }
    }
  });

  // Realtime Salon Avatar Updates
  state.socket.on('salon_avatar_updated', (data) => {
    if (!data || !data.salonId) return;
    const sId = String(data.salonId);
    if (state.salons && Array.isArray(state.salons)) {
      const found = state.salons.find(s => String(s.id) === sId);
      if (found) found.avatar_url = data.avatarUrl;
    }
    if (state.activeSalon && String(state.activeSalon.id) === sId) {
      state.activeSalon.avatar_url = data.avatarUrl;
      const avatarEl = document.getElementById('active-contact-avatar');
      if (avatarEl) {
        if (data.avatarUrl) {
          avatarEl.innerHTML = `<img src="${escapeHtml(data.avatarUrl)}" class="header-avatar-img" alt="${escapeHtml(state.activeSalon.name || 'Salon')}" onerror="this.onerror=null; this.parentElement.textContent='#';">`;
        } else {
          avatarEl.textContent = '#';
        }
      }
    }
    loadSalons();
    renderCurrentActiveTabFeed();
  });

  state.socket.on('user_updated', (data) => {
    if (!data || !data.userId) return;
    const uId = String(data.userId);
    if (state.user && String(state.user.id) === uId) {
      state.user.displayName = data.displayName;
      if (data.avatarUrl !== undefined) {
        state.user.avatarUrl = data.avatarUrl;
        state.user.avatar_url = data.avatarUrl;
      }
      localStorage.setItem('digicom_user', JSON.stringify(state.user));
      updateCurrentUserUI();
    }
    if (state.contacts && Array.isArray(state.contacts)) {
      const found = state.contacts.find(c => String(c.id) === uId);
      if (found) {
        found.display_name = data.displayName;
        if (data.avatarUrl !== undefined) found.avatar_url = data.avatarUrl;
        renderCurrentActiveTabFeed();
      }
    }
    if (state.activeContact && String(state.activeContact.id) === uId) {
      state.activeContact.display_name = data.displayName;
      const nameEl = document.getElementById('active-contact-name');
      if (nameEl) nameEl.textContent = data.displayName;
    }
  });

  // Helper for applying message edit across Memory, DOM, and IndexedDB
  window.applyMessageEditLocally = function (messageId, newContent, isEdited = 1, editedAt = null) {
    if (!messageId || newContent === undefined || newContent === null) return;

    let plainText = newContent;
    if (typeof newContent === 'object' && newContent !== null) {
      plainText = newContent.text || '';
    } else if (typeof newContent === 'string' && (newContent.startsWith('{"') || newContent.startsWith('{&quot;'))) {
      try {
        const inner = JSON.parse(newContent.replace(/&quot;/g, '"'));
        plainText = inner.text || newContent;
      } catch (e) { }
    }
    if (typeof plainText !== 'string') plainText = String(plainText || '');

    // 1. Update in memory cache
    for (const cId in state.directMessages) {
      const msg = state.directMessages[cId].find(m => m.id === messageId);
      if (msg) {
        if (typeof msg.content === 'object' && msg.content !== null) {
          msg.content.text = plainText;
        } else {
          msg.content = { type: 'text', text: plainText };
        }
        msg.is_edited = isEdited ? 1 : 0;
        msg.isEdited = isEdited ? 1 : 0;
        if (editedAt) msg.edited_at = editedAt;
      }
    }
    for (const sId in state.salonMessages) {
      const msg = state.salonMessages[sId].find(m => m.id === messageId);
      if (msg) {
        if (typeof msg.content === 'object' && msg.content !== null) {
          msg.content.text = plainText;
        } else {
          msg.content = { type: 'text', text: plainText };
        }
        msg.is_edited = isEdited ? 1 : 0;
        msg.isEdited = isEdited ? 1 : 0;
        if (editedAt) msg.edited_at = editedAt;
      }
    }

    // 2. Update the DOM element
    const row = document.getElementById(messageId);
    if (row) {
      const bubble = row.querySelector('.msg-bubble');
      if (bubble) {
        const forwarded = bubble.querySelector('.msg-forwarded-badge');
        const audit = bubble.querySelector('.msg-audit-badge, .msg-deleted-badge');
        const quoted = bubble.querySelector('.msg-quoted-reply');
        const meta = bubble.querySelector('.msg-meta');
        const reactions = bubble.querySelector('.msg-reaction-badge, .msg-reactions-badge');

        const existingMeetingCard = bubble.querySelector('.chat-meeting-card');
        const isMeetingContent = (typeof newContent === 'string' && (newContent.includes('"type":"meeting"') || newContent.includes('"type":"scheduled_meeting"')))
          || (typeof newContent === 'object' && newContent && (newContent.type === 'meeting' || newContent.type === 'scheduled_meeting'));

        if (existingMeetingCard || isMeetingContent) {
          let mData = newContent;
          if (typeof mData === 'string') {
            try { mData = JSON.parse(mData); } catch (e) { }
          }
          const fnCard = (typeof buildMeetingCardHtml === 'function') ? buildMeetingCardHtml : window.buildMeetingCardHtml;
          const mCardHtml = fnCard ? fnCard(mData, messageId, state.activeSalon ? state.activeSalon.id : '') : '';
          if (existingMeetingCard) {
            existingMeetingCard.outerHTML = mCardHtml;
          } else {
            bubble.innerHTML = mCardHtml + (meta ? meta.outerHTML : '');
          }
          return;
        }

        // Adjust emoji bubble classes if applicable
        const emojiCount = typeof getOnlyEmojisCount === 'function' ? getOnlyEmojisCount(plainText) : 0;
        bubble.classList.remove('emoji-only-bubble', 'emoji-only-1', 'emoji-only-2', 'emoji-only-3');
        if (emojiCount >= 1 && emojiCount <= 3) {
          bubble.classList.add('emoji-only-bubble', `emoji-only-${emojiCount}`);
        }

        const formattedHtml = typeof formatCollapsibleMessageHtml === 'function'
          ? formatCollapsibleMessageHtml(plainText)
          : (typeof linkifyText === 'function' ? linkifyText(plainText) : escapeHtml(plainText));
        let newInner = '';
        if (forwarded) newInner += forwarded.outerHTML;
        if (audit) newInner += audit.outerHTML;
        if (quoted) newInner += quoted.outerHTML;
        newInner += formattedHtml;

        if (meta) {
          if (!meta.querySelector('.msg-edited-tag')) {
            const metaTime = meta.querySelector('.msg-meta-time');
            const tag = document.createElement('span');
            tag.className = 'msg-edited-tag';
            tag.textContent = 'modifié';
            if (metaTime) {
              meta.insertBefore(tag, metaTime);
            } else {
              meta.prepend(tag);
            }
          }
          newInner += meta.outerHTML;
        }
        if (reactions) newInner += reactions.outerHTML;
        bubble.innerHTML = newInner;
      }
    }

    // 3. Persist edit in IndexedDB & refresh sidebar preview if this was the latest message
    if (window.digiStore && typeof window.digiStore.updateMessageContent === 'function') {
      window.digiStore.updateMessageContent(messageId, plainText, isEdited, editedAt).catch(() => { });
    }
    for (const cId in state.directMessages) {
      const list = state.directMessages[cId];
      if (Array.isArray(list) && list.length > 0 && list[list.length - 1].id === messageId) {
        updateCachedContactPreview(cId, list[list.length - 1]);
      }
    }
    for (const sId in state.salonMessages) {
      const list = state.salonMessages[sId];
      if (Array.isArray(list) && list.length > 0 && list[list.length - 1].id === messageId) {
        updateCachedSalonPreview(sId, list[list.length - 1]);
      }
    }
    if (typeof window.renderCurrentActiveTabFeed === 'function') {
      window.renderCurrentActiveTabFeed();
    }
  };

  // Realtime Message Edit Handler
  state.socket.on('message_edited', async (data) => {
    if (!data) return;
    const messageId = data.messageId || data.id;
    const newContent = data.newContent !== undefined ? data.newContent : data.content;
    if (!messageId || newContent === undefined) return;

    window.applyMessageEditLocally(messageId, newContent, data.is_edited || data.isEdited || 1, data.edited_at || data.editedAt);
  });

  // Realtime Message Reaction Handler
  state.socket.on('message_reaction_updated', (data) => {
    if (!data || !data.messageId) return;
    window.updateMessageReactionsUI(data.messageId, data.reactions);
  });

  // Admin Audit Notification on Recall
  state.socket.on('message_audit_update', (data) => {
    const msgId = data && data.messageId;
    if (!msgId) return;

    const el = document.getElementById(msgId);
    if (el) {
      const bubble = el.querySelector('.msg-bubble');
      if (bubble && !el.querySelector('.msg-deleted-badge')) {
        const badge = document.createElement('div');
        badge.className = 'msg-deleted-badge';
        badge.innerHTML = `<span style="display: inline-flex; align-items: center; gap: 4px;"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>Supprimé par ${escapeHtml(data.deletedBy || "l'expéditeur")}</span>`;
        bubble.insertBefore(badge, bubble.firstChild);
      }
    }
  });

  // Universal Message Pinning Updates
  state.socket.on('chat_pinned_update', (data) => {
    let currentTargetId = null;
    if (state.activeTab === 'salons' && state.activeSalon) currentTargetId = state.activeSalon.id;
    else if (state.activeContact) currentTargetId = state.activeContact.id;
    else if (state.activeTab === 'support') currentTargetId = state.activeSupportSession || (state.user ? state.user.id : null);

    if (currentTargetId === data.targetId) {
      updatePinnedMessageBanner(data.channelType, data.targetId, data.pinnedMessages || []);
    }
  });

  state.socket.on('salon_pinned_update', (data) => {
    if (state.activeSalon && state.activeSalon.id === data.salonId) {
      updatePinnedMessageBanner('salon', data.salonId, data.pinnedMessages || []);
    }
  });

  let lastHandledMeetingKey = null;
  state.socket.on('salon_meeting_started', (data) => {
    if (!data || !data.roomName) return;
    const meetingKey = `${data.salonId}_${data.roomName}`;
    if (lastHandledMeetingKey === meetingKey) return; // Déduplication
    lastHandledMeetingKey = meetingKey;
    setTimeout(() => { if (lastHandledMeetingKey === meetingKey) lastHandledMeetingKey = null; }, 5000);

    if (data.startedById && state.user && String(data.startedById) === String(state.user.id)) {
      return; // Déjà initié par ce client
    }

    // Ne pas sonner si l'utilisateur est déjà connecté à cette même réunion
    if (window.salonMeetingState && window.salonMeetingState.api && window.salonMeetingState.roomName === data.roomName) {
      return;
    }

    // 1. Vraie sonnerie d'appel / réunion répétée (+ vibration rythmée sur mobile)
    if (typeof window.startMeetingRingtone === 'function') {
      window.startMeetingRingtone(data.roomName, data.salonId);
    } else if (typeof playNotificationSound === 'function') {
      playNotificationSound();
    }

    // 2. Notification système OS sur Desktop (.deb/.exe Electron) ou Web sans WebPush
    const isElectronApp = Boolean(window.digicomDesktop && window.digicomDesktop.isElectron);
    const isWindowAway = Boolean(document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus()));
    const hasWebPushSub = Boolean(state.pushClient && state.pushClient.isSubscribed);
    const cleanSalonName = formatSalonName(data.salonName || 'Salon');
    const meetingNotifTitle = `📞 Réunion en direct • ${cleanSalonName}`;
    const meetingNotifBody = `${data.startedBy || 'Un membre'} a démarré une réunion. Cliquez pour rejoindre.`;

    if ((isElectronApp && isWindowAway) || (!isElectronApp && isWindowAway && !hasWebPushSub)) {
      showLocalNotification(meetingNotifTitle, meetingNotifBody, {
        type: 'meeting',
        channel: 'salon',
        salonId: String(data.salonId || ''),
        salonName: data.salonName || 'Salon',
        roomName: data.roomName,
        messageId: `meeting:${data.roomName}`
      });
    }

    // 3. Bannière interactive in-app (Rejoindre en 1 clic ou Ignorer pour couper la sonnerie)
    if (typeof window.showMeetingInviteToast === 'function') {
      window.showMeetingInviteToast(data.salonId, data.salonName, data.roomName, data.startedBy);
    }
  });

  state.socket.on('salon_meeting_ended', (data) => {
    if (data && data.messageId && data.meetingData) {
      if (typeof window.applyMessageEditLocally === 'function') {
        window.applyMessageEditLocally(data.messageId, data.meetingData);
      }
    }
    if (typeof window.stopMeetingRingtone === 'function') {
      window.stopMeetingRingtone(data && data.salonId);
    }
    if (data && data.salonId) {
      try {
        document.querySelectorAll(`.toast-card.meeting[data-meeting-salon="${CSS.escape(String(data.salonId))}"]`).forEach(el => el.remove());
      } catch (e) { }
    }
    if (salonMeetingState.activeSalonId && String(salonMeetingState.activeSalonId) === String(data.salonId)) {
      window.closeSalonMeeting(false);
    }
  });

  state.socket.on('salon_meeting_scheduled', (data) => {
    if (!data || !data.meetingData) return;
    if (data.meetingData.startedById && state.user && String(data.meetingData.startedById) === String(state.user.id)) {
      return; // Déjà programmé par nous-même
    }
    if (navigator.vibrate) {
      try { navigator.vibrate([150, 80, 150]); } catch (e) { }
    }
    if (typeof playNotificationSound === 'function') {
      playNotificationSound();
    }
    if (typeof showToast === 'function') {
      const formattedDate = formatMeetingDateFr(data.meetingData.scheduledAt);
      showToast(`📅 Réunion programmée dans "${data.salonName || 'Salon'}" par ${data.meetingData.startedBy || 'un membre'} pour le ${formattedDate}.`);
    }
  });

  state.socket.on('salon_meeting_reminder', (data) => {
    if (!data || !data.meetingData) return;
    if (navigator.vibrate) {
      try { navigator.vibrate([250, 100, 250]); } catch (e) { }
    }
    if (typeof playNotificationSound === 'function') {
      playNotificationSound();
    }
    if (typeof showToast === 'function') {
      showToast(`⏰ Rappel : La réunion "${data.meetingData.title || 'Réunion'}" démarre dans 15 minutes !`);
    }
  });

  // Direct 1-on-1 Modules Realtime Socket Listeners
  state.socket.on('direct_contract_updated', (data) => {
    const isRelated = state.activeContact && (
      state.activeContact.id === data.contactId ||
      (state.user && state.user.id === data.contactId) ||
      (data.user1Id && [data.user1Id, data.user2Id].includes(state.activeContact.id))
    );
    if (isRelated) {
      if (data.contracts) {
        window.directModulesState.contracts = data.contracts;
      }
      if (document.getElementById('modal-direct-contract')?.style.display !== 'none') {
        if (typeof openDirectContractModal === 'function') openDirectContractModal();
      }
    }
  });

  state.socket.on('direct_deadline_updated', (data) => {
    const isRelated = state.activeContact && (
      state.activeContact.id === data.contactId ||
      (state.user && state.user.id === data.contactId) ||
      (data.user1Id && [data.user1Id, data.user2Id].includes(state.activeContact.id))
    );
    if (isRelated) {
      if (data.deadlines) {
        window.directModulesState.deadlines = data.deadlines;
      }
      if (document.getElementById('modal-direct-deadlines')?.style.display !== 'none') {
        if (typeof renderDirectDeadlines === 'function' && data.deadlines) {
          renderDirectDeadlines(data.deadlines);
        } else if (typeof openDirectDeadlinesModal === 'function') {
          openDirectDeadlinesModal();
        }
      }
    }
  });

  state.socket.on('direct_payment_updated', (data) => {
    const isRelated = state.activeContact && (
      state.activeContact.id === data.contactId ||
      (state.user && state.user.id === data.contactId) ||
      (data.user1Id && [data.user1Id, data.user2Id].includes(state.activeContact.id))
    );
    if (isRelated) {
      if (data.payments) {
        window.directModulesState.payments = data.payments;
      }
      if (document.getElementById('modal-direct-payments')?.style.display !== 'none') {
        if (typeof renderDirectPayments === 'function' && data.payments) {
          renderDirectPayments(data.payments, window.directModulesState.contracts);
        } else if (typeof openDirectPaymentsModal === 'function') {
          openDirectPaymentsModal();
        }
      }
    }
  });
}

let _digiNotifAudioCtx = null;
let _lastNotifSoundTs = 0;

function _ensureNotifAudioCtx() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  if (!_digiNotifAudioCtx || _digiNotifAudioCtx.state === 'closed') {
    _digiNotifAudioCtx = new AudioCtx();
  }
  return _digiNotifAudioCtx;
}

function _unlockNotifAudio() {
  try {
    const ctx = _ensureNotifAudioCtx();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => { });
    }
  } catch (e) { }
}

if (typeof window !== 'undefined') {
  ['pointerdown', 'keydown', 'click'].forEach((evName) => {
    window.addEventListener(evName, _unlockNotifAudio, { passive: true, capture: true });
  });
}

function _scheduleTwoToneChime(ctx) {
  try {
    const now = ctx.currentTime + 0.01;

    // Note 1: 587.33 Hz (D5)
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(587.33, now);
    gain1.gain.setValueAtTime(0.0001, now);
    gain1.gain.linearRampToValueAtTime(0.22, now + 0.01);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.15);

    // Note 2: 880.00 Hz (A5)
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(880.00, now + 0.09);
    gain2.gain.setValueAtTime(0.0001, now + 0.09);
    gain2.gain.linearRampToValueAtTime(0.26, now + 0.10);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.30);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(now + 0.09);
    osc2.stop(now + 0.31);
  } catch (e) { }
}

function playNotificationSound() {
  const nowTs = Date.now();
  if (nowTs - _lastNotifSoundTs < 180) return;
  _lastNotifSoundTs = nowTs;

  // WebAudio synthesis using a single reusable AudioContext (never hits Chromium's 6-context ceiling)
  try {
    const ctx = _ensureNotifAudioCtx();
    if (ctx) {
      if (ctx.state === 'suspended') {
        ctx.resume().then(() => _scheduleTwoToneChime(ctx)).catch(() => { });
      } else {
        _scheduleTwoToneChime(ctx);
      }
    }
  } catch (e) { }

  // Discreet haptic feedback if supported
  try {
    if (navigator.vibrate) {
      navigator.vibrate([80, 50, 80]);
    }
  } catch (e) { }
}

// Dedicated repeating ringtone for live Salon Meetings (Desktop .deb/.exe, Web/PWA, Mobile WebView)
let _meetingRingInterval = null;
let _meetingRingTimeout = null;
let _meetingRingTargetSalonId = null;

function _playSingleMeetingRingBurst(ctx) {
  try {
    const base = ctx.currentTime + 0.02;
    // Two clear melodic rising bursts (F5 -> A5 -> C6) reminiscent of a conference call ringtone
    const burstOffsets = [0, 0.56];
    const notes = [
      { freq: 698.46, start: 0.00, dur: 0.14 },  // F5
      { freq: 880.00, start: 0.12, dur: 0.14 },  // A5
      { freq: 1046.50, start: 0.24, dur: 0.24 }  // C6
    ];

    for (const offset of burstOffsets) {
      for (const n of notes) {
        const t0 = base + offset + n.start;
        const osc = ctx.createOscillator();
        const overtone = ctx.createOscillator();
        const gain = ctx.createGain();
        const overtoneGain = ctx.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(n.freq, t0);
        overtone.type = 'triangle';
        overtone.frequency.setValueAtTime(n.freq * 2, t0);

        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.linearRampToValueAtTime(0.26, t0 + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, t0 + n.dur);

        overtoneGain.gain.setValueAtTime(0.0001, t0);
        overtoneGain.gain.linearRampToValueAtTime(0.06, t0 + 0.015);
        overtoneGain.gain.exponentialRampToValueAtTime(0.001, t0 + n.dur);

        osc.connect(gain);
        overtone.connect(overtoneGain);
        overtoneGain.connect(gain);
        gain.connect(ctx.destination);

        osc.start(t0);
        osc.stop(t0 + n.dur + 0.02);
        overtone.start(t0);
        overtone.stop(t0 + n.dur + 0.02);
      }
    }
  } catch (e) { }
}

function stopMeetingRingtone(onlyForSalonId = null) {
  if (onlyForSalonId && _meetingRingTargetSalonId && String(_meetingRingTargetSalonId) !== String(onlyForSalonId)) {
    return;
  }
  if (_meetingRingInterval) {
    clearInterval(_meetingRingInterval);
    _meetingRingInterval = null;
  }
  if (_meetingRingTimeout) {
    clearTimeout(_meetingRingTimeout);
    _meetingRingTimeout = null;
  }
  _meetingRingTargetSalonId = null;
  try {
    if (navigator.vibrate) {
      navigator.vibrate(0);
    }
  } catch (e) { }
}
window.stopMeetingRingtone = stopMeetingRingtone;

function startMeetingRingtone(roomName, salonId = null) {
  stopMeetingRingtone();
  _meetingRingTargetSalonId = salonId ? String(salonId) : null;

  const triggerCycle = () => {
    // Auto-stop if user has already joined this meeting
    if (window.salonMeetingState && window.salonMeetingState.api && (!roomName || window.salonMeetingState.roomName === roomName)) {
      stopMeetingRingtone();
      return;
    }
    try {
      const ctx = _ensureNotifAudioCtx();
      if (ctx) {
        if (ctx.state === 'suspended') {
          ctx.resume().then(() => _playSingleMeetingRingBurst(ctx)).catch(() => { });
        } else {
          _playSingleMeetingRingBurst(ctx);
        }
      }
    } catch (e) { }

    try {
      if (navigator.vibrate) {
        navigator.vibrate([400, 180, 400]);
      }
    } catch (e) { }
  };

  triggerCycle();
  _meetingRingInterval = setInterval(triggerCycle, 2100);
  // Automatically stop ringing after 19 seconds (approx. 9 ring cycles)
  _meetingRingTimeout = setTimeout(() => {
    stopMeetingRingtone();
  }, 19000);
}
window.startMeetingRingtone = startMeetingRingtone;

function showLocalNotification(title, body, meta = null) {
  const cleanTitle = String(title || 'DigiCom');
  const cleanBody = String(body || 'Nouveau message');
  if (window.digicomDesktop && window.digicomDesktop.isElectron && typeof window.digicomDesktop.notify === 'function') {
    window.digicomDesktop.notify(cleanTitle, cleanBody, meta || undefined);
    return;
  }
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    const isMeetingNotif = Boolean(meta && (meta.type === 'meeting' || meta.roomName));
    const notifData = meta ? { ...meta } : {};
    if (isMeetingNotif && !notifData.url && notifData.roomName) {
      notifData.url = `/?openSalonMeeting=true&salonId=${encodeURIComponent(notifData.salonId || '')}&roomName=${encodeURIComponent(notifData.roomName)}`;
    }
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker.ready.then(reg => {
        reg.showNotification(cleanTitle, {
          body: cleanBody,
          icon: '/img/logos_notif.png',
          badge: '/img/badge-72.png',
          vibrate: isMeetingNotif ? [400, 200, 400, 200, 400] : [200, 100, 200],
          requireInteraction: isMeetingNotif,
          ...(isMeetingNotif && notifData.salonId ? { tag: `meeting-${notifData.salonId}`, renotify: true } : {}),
          data: notifData
        });
      }).catch(() => { });
    } else {
      try {
        const n = new Notification(cleanTitle, {
          body: cleanBody,
          icon: '/img/logos_notif.png',
          requireInteraction: isMeetingNotif
        });
        n.onclick = () => {
          try { window.focus(); } catch (e) { }
          if (meta && typeof window.handleDesktopNotificationNavigation === 'function') {
            window.handleDesktopNotificationNavigation(meta);
          }
        };
      } catch (e) { }
    }
  }
}

window.handleDesktopNotificationNavigation = function (meta) {
  if (!meta) return;
  try {
    if (typeof window.stopMeetingRingtone === 'function') {
      window.stopMeetingRingtone();
    }
    const isMeetingClick = Boolean(
      meta.type === 'meeting'
      || meta.roomName
      || (typeof meta.messageId === 'string' && meta.messageId.startsWith('meeting:'))
    );
    if (isMeetingClick) {
      const roomName = meta.roomName
        || (typeof meta.messageId === 'string' && meta.messageId.startsWith('meeting:') ? meta.messageId.slice('meeting:'.length) : null);
      if (meta.salonId) {
        if (typeof switchTab === 'function') switchTab('salons');
        const targetSalon = Array.isArray(state.salons)
          ? state.salons.find(s => String(s.id) === String(meta.salonId))
          : null;
        if (typeof selectSalon === 'function') {
          selectSalon(targetSalon || { id: meta.salonId, name: meta.salonName || 'Salon' });
        }
      }
      if (roomName && typeof window.joinSalonMeeting === 'function') {
        setTimeout(() => {
          window.joinSalonMeeting(roomName, meta.salonId || null);
        }, 250);
      }
      return;
    }
    if (meta.channel === 'salon' && meta.salonId && Array.isArray(state.salons)) {
      const targetSalon = state.salons.find(s => String(s.id) === String(meta.salonId));
      if (targetSalon && typeof selectSalon === 'function') {
        selectSalon(targetSalon);
        return;
      }
    }
    if (meta.channel === 'direct' && meta.contactId && Array.isArray(state.contacts)) {
      const targetContact = state.contacts.find(c => String(c.id) === String(meta.contactId));
      if (targetContact && typeof selectContact === 'function') {
        selectContact(targetContact);
        return;
      }
    }
  } catch (e) { }
};

if (window.digicomDesktop && typeof window.digicomDesktop.onNotificationClick === 'function') {
  window.digicomDesktop.onNotificationClick((meta) => {
    window.handleDesktopNotificationNavigation(meta);
  });
}

function getCookie(name) {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(new RegExp('(^|;\\s*)' + name + '=([^;]*)'));
  return match ? decodeURIComponent(match[2]) : null;
}
window.getCookie = getCookie;

window.showToast = function (msg, type = 'info') {
  if (!msg) return;
  let container = document.getElementById('digi-toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'digi-toast-container';
    container.className = 'digi-toast-container';
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = `digi-toast-item ${type}`;

  const msgSpan = document.createElement('span');
  msgSpan.className = 'digi-toast-msg';
  msgSpan.textContent = msg;

  toast.appendChild(msgSpan);
  container.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('hide');
    setTimeout(() => toast.remove(), 250);
  }, 3200);
};

let currentActiveAnnouncementId = null;

function formatStructuredAnnouncementHtml(rawText) {
  const safe = String(rawText || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const inlineFormat = (str) => str
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');

  const lines = safe.replace(/\r\n/g, '\n').split('\n');
  const htmlParts = [];
  let inList = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^#{1,3}\s+/.test(trimmed)) {
      if (inList) { htmlParts.push('</ul>'); inList = false; }
      htmlParts.push(`<h4>${inlineFormat(trimmed.replace(/^#{1,3}\s+/, ''))}</h4>`);
    } else if (/^[-•*]\s+/.test(trimmed)) {
      if (!inList) { htmlParts.push('<ul>'); inList = true; }
      htmlParts.push(`<li>${inlineFormat(trimmed.replace(/^[-•*]\s+/, ''))}</li>`);
    } else if (!trimmed) {
      if (inList) { htmlParts.push('</ul>'); inList = false; }
    } else {
      if (inList) { htmlParts.push('</ul>'); inList = false; }
      htmlParts.push(`<p>${inlineFormat(trimmed)}</p>`);
    }
  }
  if (inList) htmlParts.push('</ul>');
  return htmlParts.join('');
}

function getSeenOfficialAnnouncementId() {
  try {
    const uId = state.user && state.user.id ? String(state.user.id) : '';
    const scoped = uId ? localStorage.getItem(`digicom_seen_announcement_id_${uId}`) : null;
    if (scoped !== null) return Number(scoped) || 0;
    return Number(localStorage.getItem('digicom_seen_announcement_id')) || 0;
  } catch (e) {
    return 0;
  }
}

function markOfficialAnnouncementsSeen() {
  try {
    const list = Array.isArray(state.systemAnnouncements) ? state.systemAnnouncements : [];
    if (list.length === 0) return;
    const maxId = list.reduce((m, a) => Math.max(m, Number(a.id) || 0), 0);
    if (maxId > 0) {
      const uId = state.user && state.user.id ? String(state.user.id) : '';
      if (uId) localStorage.setItem(`digicom_seen_announcement_id_${uId}`, String(maxId));
      localStorage.setItem('digicom_seen_announcement_id', String(maxId));
      if (typeof window.DigiComAndroid !== 'undefined' && window.DigiComAndroid && typeof window.DigiComAndroid.dismissNotification === 'function') {
        list.forEach(a => {
          try { window.DigiComAndroid.dismissNotification(`announcement_${a.id}`); } catch (e) { }
        });
      }
    }
  } catch (e) { }
}

function getUnreadOfficialAnnouncementsCount() {
  const list = Array.isArray(state.systemAnnouncements) ? state.systemAnnouncements : [];
  if (list.length === 0) return 0;
  if (state.activeOfficialChannel) return 0;
  const seenId = getSeenOfficialAnnouncementId();
  return list.filter(a => (Number(a.id) || 0) > seenId).length;
}

function getOfficialChannelCardItem() {
  const list = Array.isArray(state.systemAnnouncements) ? state.systemAnnouncements : [];
  if (list.length === 0) return null;
  if (state.archived && state.archived.has('official_digicom')) return null;
  const lastAnn = list[list.length - 1];
  const ts = lastAnn.created_at || lastAnn.timestamp;
  const plainBody = String(lastAnn.content || '')
    .replace(/^#{1,3}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s*\n+\s*/g, ' ')
    .trim();
  const snippet = lastAnn.title ? `📢 ${lastAnn.title} — ${plainBody}` : `📢 ${plainBody}`;
  const unreadCount = getUnreadOfficialAnnouncementsCount();
  return {
    type: 'official',
    id: 'official_digicom',
    title: 'DigiCom Officiel',
    rawItem: lastAnn,
    avatarInitial: 'D',
    avatarUrl: '/img/icon-192.png',
    isOnline: false,
    unreadCount,
    categoryTag: 'Officiel',
    categoryClass: 'official',
    lastInfo: {
      snippet,
      previewHtml: `<span>${escapeHtml(snippet.length > 90 ? snippet.substring(0, 87) + '...' : snippet)}</span>`,
      timestamp: ts ? new Date(ts).getTime() : Date.now(),
      timeStr: typeof formatConversationTime === 'function' ? formatConversationTime(ts) : '',
      isMe: false,
      isRead: unreadCount === 0,
      isPending: false,
      isRecipientOnline: false,
      isSalon: false
    }
  };
}

function resetOfficialChannelBannerState() {
  const lockedBanner = document.getElementById('broadcast-locked-banner');
  if (lockedBanner) {
    lockedBanner.style.display = 'none';
    const span = lockedBanner.querySelector('span');
    if (span) {
      span.textContent = 'Ce salon est en mode Annonces : seuls les administrateurs peuvent publier.';
    }
  }
}

async function loadOfficialAnnouncements() {
  try {
    const res = await authFetch('/api/announcements');
    if (!res.ok) return [];
    const data = await res.json();
    if (data && data.success && Array.isArray(data.announcements)) {
      state.systemAnnouncements = data.announcements;
      renderCurrentActiveTabFeed();
      updateAllTabsBadges();
      return state.systemAnnouncements;
    }
  } catch (e) {
    console.warn('[-] Error loading official announcements:', e);
  }
  return state.systemAnnouncements || [];
}

function renderOfficialAnnouncementsFeed(highlightId = null) {
  const feed = document.getElementById('messages-feed');
  if (!feed) return;
  const list = Array.isArray(state.systemAnnouncements) ? state.systemAnnouncements : [];
  if (list.length === 0) {
    feed.innerHTML = `
      <div class="official-channel-intro">
        📢 <strong>Canal Officiel DigiCom</strong><br>
        Aucune annonce active pour le moment. Les mises à jour et informations officielles s'afficheront ici.
      </div>
    `;
    return;
  }

  const cardsHtml = list.map(ann => {
    const ts = ann.created_at || ann.timestamp;
    const dateStr = ts
      ? new Date(ts).toLocaleString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '';
    const imgUrl = ann.image_url || ann.image || '';
    const safeImgAttr = imgUrl ? escapeHtml(imgUrl).replace(/'/g, "\\'") : '';
    const imgHtml = imgUrl
      ? `<img src="${escapeHtml(imgUrl)}" class="official-announcement-image" alt="Illustration" onclick="window.openLightbox && window.openLightbox('${safeImgAttr}', 'annonce_digicom.jpg')">`
      : '';
    return `
      <article class="official-announcement-card" id="announcement_msg_${escapeHtml(String(ann.id))}" data-msg-id="announcement_msg_${escapeHtml(String(ann.id))}">
        <div class="official-announcement-header">
          <span class="official-announcement-badge">📢 Annonce Officielle DigiCom</span>
          <span class="official-announcement-date">${escapeHtml(dateStr)}</span>
        </div>
        <h3 class="official-announcement-title">${escapeHtml(ann.title || 'Annonce Officielle DigiCom')}</h3>
        ${imgHtml}
        <div class="official-announcement-body">${formatStructuredAnnouncementHtml(ann.content || '')}</div>
      </article>
    `;
  }).join('');

  feed.innerHTML = `
    <div class="official-channel-intro">
      🔒 <strong>Canal officiel d'information DigiCom</strong> • Seule l'équipe d'administration publie ici. Cliquez directement sur les liens ci-dessous pour accéder aux mises à jour.
    </div>
    ${cardsHtml}
  `;

  // Apply WhatsApp-style "Lire la suite" / "Voir moins" to long structured official announcements
  feed.querySelectorAll('.official-announcement-card').forEach(card => {
    const bodyEl = card.querySelector('.official-announcement-body');
    if (!bodyEl) return;
    if (bodyEl.scrollHeight > 210) {
      bodyEl.classList.add('is-collapsed');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'official-read-more-btn';
      btn.textContent = 'Lire la suite';
      btn.setAttribute('aria-expanded', 'false');
      btn.addEventListener('click', (ev) => {
        if (typeof window.toggleOfficialAnnouncementReadMore === 'function') {
          window.toggleOfficialAnnouncementReadMore(ev, btn);
        }
      });
      bodyEl.insertAdjacentElement('afterend', btn);
    }
  });

  requestAnimationFrame(() => {
    const targetCard = highlightId
      ? document.getElementById(`announcement_msg_${highlightId}`)
      : feed.querySelector('.official-announcement-card:last-of-type');
    if (targetCard) {
      targetCard.scrollIntoView({ behavior: 'smooth', block: 'end' });
      if (highlightId) {
        targetCard.classList.add('highlight-message');
        setTimeout(() => targetCard.classList.remove('highlight-message'), 3200);
      }
    } else {
      feed.scrollTop = feed.scrollHeight;
    }
  });
}

window.toggleOfficialAnnouncementReadMore = function (event, btnEl) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }
  if (!btnEl) return;
  const card = btnEl.closest('.official-announcement-card');
  if (!card) return;
  const bodyEl = card.querySelector('.official-announcement-body');
  if (!bodyEl) return;

  const isCollapsed = bodyEl.classList.contains('is-collapsed');
  if (isCollapsed) {
    bodyEl.classList.remove('is-collapsed');
    btnEl.textContent = 'Voir moins';
    btnEl.setAttribute('aria-expanded', 'true');
  } else {
    bodyEl.classList.add('is-collapsed');
    btnEl.textContent = 'Lire la suite';
    btnEl.setAttribute('aria-expanded', 'false');
  }
};

window.openOfficialAnnouncementsChannel = async function (highlightId = null) {
  if (typeof window.saveActiveDraft === 'function') window.saveActiveDraft();
  if (typeof window.closeInChatSearch === 'function') window.closeInChatSearch();

  if (state.socket) {
    if (state.activeSalon) {
      state.socket.emit('leave_active_chat', { partnerId: state.activeSalon.id });
    }
    if (state.activeContact) {
      state.socket.emit('leave_active_chat', { partnerId: state.activeContact.id });
    }
  }

  hideMentionsPopover();
  state.activeOfficialChannel = true;
  state.activeContact = null;
  state.activeSalon = null;
  state.activeSalonMembers = [];
  state.activeSupportSession = null;
  localStorage.removeItem('digicom_active_contact');
  localStorage.removeItem('digicom_active_salon');

  openMobileChat();

  const avatarEl = document.getElementById('active-contact-avatar');
  if (avatarEl) {
    avatarEl.innerHTML = `<img src="/img/icon-192.png" class="chat-header-avatar-img" alt="DigiCom Officiel" onerror="this.onerror=null; this.replaceWith('D');">`;
    avatarEl.style.cursor = 'default';
    avatarEl.onclick = null;
  }
  const nameEl = document.getElementById('active-contact-name');
  if (nameEl) {
    nameEl.innerHTML = `DigiCom Officiel <span style="display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:50%;background:#10b981;color:#052e16;font-size:10px;font-weight:900;margin-left:4px;vertical-align:middle;" title="Canal officiel vérifié">✓</span>`;
  }
  const statusEl = document.getElementById('active-contact-status');
  if (statusEl) {
    statusEl.textContent = 'Canal officiel • Lecture seule';
    statusEl.style.display = 'block';
  }
  const statusDot = document.getElementById('active-contact-status-dot');
  if (statusDot) {
    statusDot.className = 'status-dot-overlay online';
  }

  // Strictly read-only: hide message composer, show locked broadcast banner
  const composer = document.getElementById('chat-input-area');
  if (composer) composer.style.display = 'none';
  const lockedBanner = document.getElementById('broadcast-locked-banner');
  if (lockedBanner) {
    const span = lockedBanner.querySelector('span');
    if (span) {
      span.textContent = 'Canal officiel DigiCom : les réponses sont désactivées sur ces annonces.';
    }
    lockedBanner.style.display = 'flex';
  }

  // Hide Salon & Direct 1-to-1 specific header/menu controls
  const btnSalonMeeting = document.getElementById('btn-salon-meeting');
  if (btnSalonMeeting) btnSalonMeeting.style.display = 'none';
  const btnCreatePoll = document.getElementById('btn-create-poll');
  if (btnCreatePoll) btnCreatePoll.style.display = 'none';
  const btnRefreshChat = document.getElementById('btn-refresh-chat');
  if (btnRefreshChat) btnRefreshChat.style.display = 'none';
  const pinnedBanner = document.getElementById('pinned-message-banner');
  if (pinnedBanner) pinnedBanner.style.display = 'none';

  [
    'menu-item-files', 'menu-item-members', 'menu-item-salon-meeting', 'menu-item-salon-tasks',
    'menu-item-salon-broadcast', 'menu-item-salon-search', 'menu-item-salon-decisions', 'menu-item-salon-caisse',
    'menu-item-direct-contract', 'menu-item-direct-deadlines', 'menu-item-direct-privacy', 'menu-item-direct-payments', 'menu-item-direct-files'
  ].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  });

  if (!Array.isArray(state.systemAnnouncements) || state.systemAnnouncements.length === 0) {
    await loadOfficialAnnouncements();
  } else {
    loadOfficialAnnouncements().then(() => {
      if (state.activeOfficialChannel) {
        markOfficialAnnouncementsSeen();
        renderOfficialAnnouncementsFeed(highlightId);
        updateAllTabsBadges();
      }
    }).catch(() => { });
  }

  markOfficialAnnouncementsSeen();
  renderOfficialAnnouncementsFeed(highlightId);
  renderCurrentActiveTabFeed();
  updateAllTabsBadges();
};

window.showAdminAnnouncementModal = function (data) {
  const targetId = data && (data.id || data.announcementId) ? (data.id || data.announcementId) : null;
  window.openOfficialAnnouncementsChannel(targetId);
};

window.confirmAdminAnnouncement = function () {
  markOfficialAnnouncementsSeen();
  closeModal('modal-admin-announcement');
};

async function checkLatestSystemAnnouncement() {
  await loadOfficialAnnouncements();
}

function showInAppToast({ title, body, type = 'private', senderId = null, onClick = null }) {
  let container = document.getElementById('toast-notifications-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-notifications-container';
    container.className = 'toast-container';
    document.body.appendChild(container);
  }

  const iconSvg = type === 'support'
    ? `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#f43f5e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z"></path><path d="M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1"></path></svg>`
    : `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>`;

  let safeBody = escapeHtml(body || 'Nouveau message');
  // Remplacer [Réunion] par une icône SVG
  if (safeBody.includes('[Réunion]')) {
    safeBody = safeBody.replace(
      /\[Réunion\]/g,
      '<span class="toast-badge-reunion"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="23 7 16 12 23 17 23 7"></polygon><rect x="1" y="5" width="15" height="14" rx="2" ry="2"></rect></svg> Réunion</span>'
    );
  }

  const card = document.createElement('div');
  card.className = `toast-card ${type}`;
  card.innerHTML = `
    <div class="toast-icon" style="display: flex; align-items: center;">${iconSvg}</div>
    <div class="toast-content">
      <div class="toast-title">${escapeHtml(title.replace(/^[🚨💬🛡️]\s*/, ''))}</div>
      <div class="toast-body">${safeBody}</div>
    </div>
    <div class="toast-actions-wrap" style="display: flex; align-items: center;">
      <button type="button" class="toast-action-btn" style="display: inline-flex; align-items: center; gap: 4px;">
        Voir
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <line x1="5" y1="12" x2="19" y2="12"></line>
          <polyline points="12 5 19 12 12 19"></polyline>
        </svg>
      </button>
    </div>
  `;

  const btnAction = card.querySelector('.toast-action-btn');

  function dismissInAppToast(direction = 1) {
    card.style.transition = 'transform 0.22s ease, opacity 0.22s ease';
    card.style.opacity = '0';
    card.style.transform = direction > 0 ? 'translateX(100%)' : 'translateX(-100%)';
    setTimeout(() => card.remove(), 230);
  }

  // Touch Swipe-To-Dismiss support (Swipe to dismiss cleanly)
  let touchStartX = 0;
  let touchCurrentX = 0;
  card.addEventListener('touchstart', (e) => {
    touchStartX = e.touches[0].clientX;
    touchCurrentX = touchStartX;
  }, { passive: true });
  card.addEventListener('touchmove', (e) => {
    touchCurrentX = e.touches[0].clientX;
    const diff = touchCurrentX - touchStartX;
    if (Math.abs(diff) > 8) {
      card.style.transform = `translateX(${diff}px)`;
      card.style.opacity = `${Math.max(0, 1 - Math.abs(diff) / 180)}`;
    }
  }, { passive: true });
  card.addEventListener('touchend', () => {
    const diff = touchCurrentX - touchStartX;
    if (Math.abs(diff) > 60) {
      dismissInAppToast(diff > 0 ? 1 : -1);
    } else {
      card.style.transition = 'transform 0.18s ease, opacity 0.18s ease';
      card.style.transform = '';
      card.style.opacity = '';
      setTimeout(() => { card.style.transition = ''; }, 180);
    }
  }, { passive: true });
  if (btnAction) {
    btnAction.addEventListener('click', () => {
      card.remove();
      if (typeof onClick === 'function') {
        onClick();
        return;
      }
      if (type === 'support') {
        if (senderId) {
          window.openSupportConversationBySenderId(senderId);
        } else {
          switchTab('support');
        }
      } else {
        switchTab('contacts');
        if (senderId && state.contacts) {
          const found = state.contacts.find(c => String(c.id) === String(senderId));
          if (found) selectContact(found);
        }
      }
    });
  }

  card.addEventListener('click', (e) => {
    if (e.target !== btnAction && !btnAction.contains(e.target)) {
      if (typeof onClick === 'function') {
        card.remove();
        onClick();
      }
    }
  });

  container.appendChild(card);

  setTimeout(() => {
    card.style.opacity = '0';
    card.style.transform = 'translateX(100%)';
    setTimeout(() => card.remove(), 250);
  }, 6000);
}

function showMeetingInviteToast(salonId, salonName, roomName, startedBy) {
  let container = document.getElementById('toast-notifications-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-notifications-container';
    container.className = 'toast-container';
    document.body.appendChild(container);
  }

  const existingCard = container.querySelector(`[data-meeting-room="${escapeHtml(roomName)}"]`);
  if (existingCard) return;

  const card = document.createElement('div');
  card.className = 'toast-card meeting';
  card.setAttribute('data-meeting-room', roomName);
  if (salonId) card.setAttribute('data-meeting-salon', String(salonId));

  const cleanSalon = escapeHtml(salonName || 'Salon');
  const cleanStarted = escapeHtml(startedBy || 'Un membre');

  card.innerHTML = `
    <div class="toast-icon">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <polygon points="23 7 16 12 23 17 23 7"></polygon>
        <rect x="1" y="5" width="15" height="14" rx="2" ry="2"></rect>
      </svg>
    </div>
    <div class="toast-content">
      <div class="toast-title">
        <span class="toast-title-text">${cleanSalon}</span>
        <span class="toast-tag-live">En direct</span>
      </div>
      <div class="toast-body">Réunion lancée par <strong>${cleanStarted}</strong></div>
    </div>
    <div class="toast-actions-wrap">
      <button type="button" class="toast-join-btn">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
          <polygon points="5 3 19 12 5 21 5 3"></polygon>
        </svg>
        Rejoindre
      </button>
      <button type="button" class="toast-close-btn" title="Ignorer" aria-label="Ignorer">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <line x1="18" y1="6" x2="6" y2="18"></line>
          <line x1="6" y1="6" x2="18" y2="18"></line>
        </svg>
      </button>
    </div>
  `;

  const btnJoin = card.querySelector('.toast-join-btn');
  const btnClose = card.querySelector('.toast-close-btn');

  function dismiss(direction = 1) {
    if (typeof window.stopMeetingRingtone === 'function') {
      window.stopMeetingRingtone(salonId);
    }
    card.style.transition = 'transform 0.22s ease, opacity 0.22s ease';
    card.style.opacity = '0';
    card.style.transform = direction > 0 ? 'translateX(100%)' : 'translateX(-100%)';
    setTimeout(() => card.remove(), 230);
  }

  // Touch Swipe-To-Dismiss
  let meetStartX = 0;
  let meetCurrentX = 0;
  card.addEventListener('touchstart', (e) => {
    meetStartX = e.touches[0].clientX;
    meetCurrentX = meetStartX;
  }, { passive: true });
  card.addEventListener('touchmove', (e) => {
    meetCurrentX = e.touches[0].clientX;
    const diff = meetCurrentX - meetStartX;
    if (Math.abs(diff) > 8) {
      card.style.transform = `translateX(${diff}px)`;
      card.style.opacity = `${Math.max(0, 1 - Math.abs(diff) / 180)}`;
    }
  }, { passive: true });
  card.addEventListener('touchend', () => {
    const diff = meetCurrentX - meetStartX;
    if (Math.abs(diff) > 60) {
      dismiss(diff > 0 ? 1 : -1);
    } else {
      card.style.transition = 'transform 0.18s ease, opacity 0.18s ease';
      card.style.transform = '';
      card.style.opacity = '';
      setTimeout(() => { card.style.transition = ''; }, 180);
    }
  }, { passive: true });

  if (btnJoin) {
    btnJoin.addEventListener('click', (e) => {
      e.stopPropagation();
      dismiss();
      if (typeof switchTab === 'function') switchTab('salons');
      if (state.salons) {
        const targetSalon = state.salons.find(s => String(s.id) === String(salonId));
        if (targetSalon && typeof selectSalon === 'function') {
          selectSalon(targetSalon);
        }
      }
      if (typeof joinSalonMeeting === 'function') {
        joinSalonMeeting(roomName, salonId);
      }
    });
  }

  if (btnClose) {
    btnClose.addEventListener('click', (e) => {
      e.stopPropagation();
      dismiss();
    });
  }

  card.addEventListener('click', (e) => {
    if (!btnClose || (e.target !== btnClose && !btnClose.contains(e.target))) {
      if (btnJoin) btnJoin.click();
    }
  });

  container.appendChild(card);

  setTimeout(() => {
    if (card.parentNode) dismiss();
  }, 20000);
}
window.showMeetingInviteToast = showMeetingInviteToast;

function getMessagePreviewText(content) {
  if (typeof content === 'string') {
    try {
      const obj = JSON.parse(content);
      if (obj.type === 'sticker') return obj.name ? `🎨 Sticker · ${obj.name}` : '🎨 Sticker';
      if (obj.type === 'image') return 'Photo';
      if (obj.type === 'file') return `Fichier : ${obj.fileName}`;
      if (obj.type === 'audio') return 'Note vocale';
    } catch (e) { }
    return content;
  }
  if (typeof content === 'object' && content !== null) {
    if (content.type === 'sticker') return content.name ? `🎨 Sticker · ${content.name}` : '🎨 Sticker';
    if (content.type === 'image') return 'Photo';
    if (content.type === 'file') return `Fichier : ${content.fileName}`;
    if (content.type === 'audio') return 'Note vocale';
  }
  return 'Nouveau message';
}

function setupEventListeners() {
  const btnStartTour = document.getElementById('btn-start-tour');
  if (btnStartTour) {
    btnStartTour.addEventListener('click', () => {
      triggerGuidedTour(true);
    });
  }

  const btnTabAll = document.getElementById('tab-btn-all');
  if (btnTabAll) btnTabAll.addEventListener('click', () => switchTab('all'));
  const btnTabUnread = document.getElementById('tab-btn-unread');
  if (btnTabUnread) btnTabUnread.addEventListener('click', () => switchTab('unread'));
  const btnTabContacts = document.getElementById('tab-btn-contacts');
  if (btnTabContacts) btnTabContacts.addEventListener('click', () => switchTab('contacts'));
  const btnTabSalons = document.getElementById('tab-btn-salons');
  if (btnTabSalons) btnTabSalons.addEventListener('click', () => switchTab('salons'));
  const btnTabArchived = document.getElementById('tab-btn-archived');
  if (btnTabArchived) btnTabArchived.addEventListener('click', () => switchTab('archived'));
  const btnTabSupport = document.getElementById('tab-btn-support');
  if (btnTabSupport) btnTabSupport.addEventListener('click', () => switchTab('support'));
  initSidebarTabSwipe();

  // Sidebar Search Listeners
  const searchInput = document.getElementById('search-contacts-input');
  const clearSearchBtn = document.getElementById('btn-clear-search');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      if (clearSearchBtn) {
        clearSearchBtn.style.display = state.searchQuery ? 'flex' : 'none';
      }
      renderCurrentActiveTabFeed();
    });
  }
  if (clearSearchBtn) {
    clearSearchBtn.addEventListener('click', () => {
      if (searchInput) searchInput.value = '';
      state.searchQuery = '';
      clearSearchBtn.style.display = 'none';
      renderCurrentActiveTabFeed();
    });
  }

  // Mobile Back Button (Return to contacts/salons list)
  const btnBack = document.getElementById('btn-back-to-contacts');
  if (btnBack) {
    btnBack.addEventListener('click', () => {
      if (typeof window.saveActiveDraft === 'function') window.saveActiveDraft();
      if (typeof window.closeInChatSearch === 'function') window.closeInChatSearch();
      closeMobileChat();
      if (typeof syncActiveChatToServiceWorker === 'function') {
        syncActiveChatToServiceWorker({ clear: true });
      }
      if (state.socket) {
        if (state.activeContact) {
          state.socket.emit('leave_active_chat', { partnerId: state.activeContact.id });
        }
        if (state.activeSalon) {
          state.socket.emit('leave_active_chat', { partnerId: state.activeSalon.id });
        }
      }
      localStorage.removeItem('digicom_active_contact');
      localStorage.removeItem('digicom_active_salon');
      state.activeContact = null;
      state.activeSalon = null;
      cancelReply();
      const inputEl = document.getElementById('message-input');
      if (inputEl) {
        inputEl.value = '';
        if (typeof window.autoResizeInput === 'function') window.autoResizeInput(inputEl);
        if (typeof window.updateComposerButtons === 'function') window.updateComposerButtons();
      }
      showEmptyFeed(true);
      if (typeof renderCurrentActiveTabFeed === 'function') {
        renderCurrentActiveTabFeed();
      } else if (state.activeTab === 'salons') {
        renderSalonsList();
      } else {
        renderContactsList();
      }
      if (navigator.vibrate) { try { navigator.vibrate(15); } catch (e) { } }
      if (typeof updateAllTabsBadges === 'function') {
        updateAllTabsBadges();
      }
    });

    // Edge Swipe Back Gesture on Mobile has been disabled to prevent conflict with Swipe-to-Reply (back arrow at top remains sole return action)
  }

  // Context Menu Action Listeners
  const ctxModal = document.getElementById('msg-context-modal');
  const btnCtxReply = document.getElementById('ctx-action-reply');
  const btnCtxCopy = document.getElementById('ctx-action-copy');
  const btnCtxDelete = document.getElementById('ctx-action-delete');
  const btnCtxCancel = document.getElementById('ctx-action-cancel');

  if (btnCtxReply) {
    btnCtxReply.addEventListener('click', () => {
      if (window.currentActiveCtxMessage) {
        startReply(window.currentActiveCtxMessage.id, window.currentActiveCtxMessage.senderName, window.currentActiveCtxMessage.content);
      }
      closeMessageContextMenu();
    });
  }

  if (btnCtxCopy) {
    btnCtxCopy.addEventListener('click', () => {
      if (window.currentActiveCtxMessage) {
        let textToCopy = '';
        const content = window.currentActiveCtxMessage.content;
        if (typeof content === 'string') {
          try {
            const parsed = JSON.parse(content);
            textToCopy = parsed.text || content;
          } catch (e) {
            textToCopy = content;
          }
        } else if (typeof content === 'object' && content !== null) {
          textToCopy = content.text || '';
        }
        if (textToCopy && navigator.clipboard) {
          navigator.clipboard.writeText(textToCopy);
        }
      }
      closeMessageContextMenu();
    });
  }

  if (btnCtxDelete) {
    btnCtxDelete.addEventListener('click', () => {
      if (window.currentActiveCtxMessage) {
        deleteMessage(window.currentActiveCtxMessage.id);
      }
      closeMessageContextMenu();
    });
  }

  const btnCtxPin = document.getElementById('ctx-action-pin');
  if (btnCtxPin) {
    btnCtxPin.addEventListener('click', () => {
      if (window.currentActiveCtxMessage) {
        window.pinCurrentChatMessage(window.currentActiveCtxMessage.id);
      }
      closeMessageContextMenu();
    });
  }

  // Quick Emoji Reaction Buttons Handler (WhatsApp/Telegram direct reaction)
  const reactionBtns = document.querySelectorAll('.ctx-emoji-btn');
  reactionBtns.forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const emoji = btn.dataset.emoji;
      if (window.currentActiveCtxMessage && window.socket) {
        if (navigator.vibrate) {
          try { navigator.vibrate(25); } catch (err) { }
        }
        window.socket.emit('message_reaction', {
          messageId: window.currentActiveCtxMessage.id,
          emoji: emoji
        });
      }
      closeMessageContextMenu();
    });
  });

  if (btnCtxCancel) {
    btnCtxCancel.addEventListener('click', closeMessageContextMenu);
  }

  if (ctxModal) {
    ctxModal.addEventListener('click', (e) => {
      if (e.target === ctxModal) closeMessageContextMenu();
    });
  }

  // Scroll to bottom button handler & scroll observer
  const feed = document.getElementById('messages-feed');
  const scrollBtn = document.getElementById('btn-scroll-bottom');
  const btnRefreshChat = document.getElementById('btn-refresh-chat');

  // Floating Refresh-Chat Button & Universal Active Chat Synchronizer
  async function refreshActiveChat() {
    const btn = document.getElementById('btn-refresh-chat');
    if (btn && btn.classList.contains('is-refreshing')) return;
    if (btn) btn.classList.add('is-refreshing');
    if (navigator.vibrate) { try { navigator.vibrate(12); } catch (e) { } }

    try {
      if (state.activeContact) {
        if (state.socket) {
          state.socket.emit('enter_active_chat', { partnerId: state.activeContact.id });
          state.socket.emit('mark_read', { senderId: state.activeContact.id });
        }
        await loadDirectHistory(state.activeContact.id);
        if (typeof window.loadPinnedMessageForActiveChat === 'function') {
          await window.loadPinnedMessageForActiveChat();
        }
        updateActiveContactStatus();
        if (typeof window.showToast === 'function') {
          window.showToast('Discussion actualisée', 'info');
        }
      } else if (state.activeSalon) {
        if (state.socket) {
          state.socket.emit('join_salon', state.activeSalon.id);
          state.socket.emit('salon_mark_read', { salonId: state.activeSalon.id });
        }
        await loadSalonHistory(state.activeSalon.id);
        if (typeof window.loadPinnedMessageForActiveChat === 'function') {
          await window.loadPinnedMessageForActiveChat();
        }
        if (typeof window.showToast === 'function') {
          window.showToast('Salon actualisé', 'info');
        }
      } else if (state.activeSupportSession) {
        if (typeof loadSupportHistory === 'function') {
          await loadSupportHistory(state.activeSupportSession);
        }
        if (typeof window.showToast === 'function') {
          window.showToast('Discussion actualisée', 'info');
        }
      } else {
        if (typeof window.showToast === 'function') {
          window.showToast('Aucune discussion active à actualiser', 'info');
        }
      }
    } catch (err) {
      console.error('[-] Error in refreshActiveChat:', err);
      if (typeof window.showToast === 'function') {
        window.showToast('Erreur lors de l\'actualisation', 'error');
      }
    } finally {
      if (btn) {
        setTimeout(() => {
          btn.classList.remove('is-refreshing');
        }, 700);
      }
    }
  }
  window.refreshActiveChat = refreshActiveChat;

  if (btnRefreshChat) {
    btnRefreshChat.addEventListener('click', (e) => {
      e.stopPropagation();
      refreshActiveChat();
    });
  }

  if (feed) {
    if (scrollBtn) {
      feed.addEventListener('scroll', () => {
        const distFromBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight;
        if (distFromBottom > 160) {
          scrollBtn.classList.add('is-visible');
        } else {
          scrollBtn.classList.remove('is-visible');
          const badge = document.getElementById('scroll-unread-badge');
          if (badge) {
            badge.textContent = '0';
            badge.style.display = 'none';
          }
        }

        // Infinite scroll upward to load older messages
        if (!state.isInitialFeedLoading && feed.scrollTop <= 150 && (feed.scrollHeight > feed.clientHeight + 15)) {
          const now = Date.now();
          if (now - (state.lastPaginationScrollTime || 0) > 600) {
            state.lastPaginationScrollTime = now;
            if (state.activeContact) {
              const pag = state.feedPagination && state.feedPagination[state.activeContact.id];
              if (pag && !pag.isLoading && pag.hasMore) {
                loadDirectHistory(state.activeContact.id, true);
              }
            } else if (state.activeSalon) {
              const pag = state.salonPagination && state.salonPagination[state.activeSalon.id];
              if (pag && !pag.isLoading && pag.hasMore) {
                loadSalonHistory(state.activeSalon.id, true);
              }
            } else if (state.activeSupportSession) {
              loadSupportHistory(state.activeSupportSession, true);
            }
          }
        }
      }, { passive: true });

      scrollBtn.addEventListener('click', () => {
        if (navigator.vibrate) { try { navigator.vibrate(10); } catch (e) { } }
        scrollToBottom(true);
        scrollBtn.classList.remove('is-visible');
        const badge = document.getElementById('scroll-unread-badge');
        if (badge) {
          badge.textContent = '0';
          badge.style.display = 'none';
        }
      });
    }

    // 1. Single click delegation for Reply, Forward, Delete buttons and Multi-selection mode
    feed.addEventListener('click', (e) => {
      if (window.preventSyntheticClickUntil && Date.now() < window.preventSyntheticClickUntil) {
        window.preventSyntheticClickUntil = 0;
        e.stopPropagation();
        e.preventDefault();
        return;
      }

      if (window.selectedMessagesMap && window.selectedMessagesMap.size > 0) {
        const row = e.target.closest('.message-row');
        if (row) {
          e.stopPropagation();
          const isRowMe = row.classList.contains('me') || row.dataset.isMe === 'true';
          window.toggleMessageSelection(
            row.dataset.msgId || row.id,
            row.dataset.sender || 'Contact',
            row._msgContent,
            row.dataset.canDelete === 'true',
            row.dataset.timestamp,
            isRowMe
          );
          return;
        } else if (
          !e.target.closest('#chat-selection-header') &&
          !e.target.closest('#selection-reaction-bar') &&
          !e.target.closest('#floating-reaction-bar') &&
          !e.target.closest('#desktop-reaction-popover')
        ) {
          window.exitMessageSelection();
          return;
        }
      }

      const reactBtn = e.target.closest('.msg-btn-react');
      if (reactBtn) {
        e.stopPropagation();
        const row = reactBtn.closest('.message-row');
        if (row && typeof window.openDesktopReactionPopover === 'function') {
          window.openDesktopReactionPopover(row.dataset.msgId || row.id, reactBtn);
        }
        return;
      }

      const replyBtn = e.target.closest('.msg-btn-reply');
      if (replyBtn) {
        e.stopPropagation();
        const row = replyBtn.closest('.message-row');
        if (row) {
          startReply(row.dataset.msgId || row.id, row.dataset.sender, row._msgContent);
        }
        return;
      }
      const threadBtn = e.target.closest('.msg-btn-thread');
      if (threadBtn) {
        e.stopPropagation();
        const row = threadBtn.closest('.message-row');
        if (row && typeof window.openSalonThreadDrawer === 'function') {
          const previewText = typeof getCleanMessageDisplayText === 'function'
            ? getCleanMessageDisplayText(row._msgContent)
            : (row.querySelector('.msg-bubble')?.innerText || 'Message');
          window.openSalonThreadDrawer(row.dataset.msgId || row.id, previewText, row.dataset.sender || 'Membre');
        }
        return;
      }
      const fwdBtn = e.target.closest('.msg-btn-forward');
      if (fwdBtn) {
        e.stopPropagation();
        const row = fwdBtn.closest('.message-row');
        if (row) {
          window.openForwardMessageModal(row.dataset.msgId || row.id, row._msgContent);
        }
        return;
      }
      const delBtn = e.target.closest('.msg-btn-del');
      if (delBtn) {
        e.stopPropagation();
        const row = delBtn.closest('.message-row');
        if (row) {
          deleteMessage(row.dataset.msgId || row.id);
        }
        return;
      }
    }, true);

    // 2. Single context menu delegation (desktop right-click & long-press fallback)
    feed.addEventListener('contextmenu', (e) => {
      if (window.preventSyntheticClickUntil && Date.now() < window.preventSyntheticClickUntil) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const bubble = e.target.closest('.msg-bubble');
      if (bubble) {
        const row = bubble.closest('.message-row');
        if (row) {
          e.preventDefault();
          e.stopPropagation();
          const isRowMe = row.classList.contains('me') || row.dataset.isMe === 'true';
          openMessageContextMenu(
            row.dataset.msgId || row.id,
            row.dataset.sender || 'Contact',
            row._msgContent,
            row.dataset.canDelete === 'true',
            row.dataset.timestamp,
            isRowMe
          );
        }
      }
    });

    // 3. Global single gesture delegator for Swipe-to-Reply & Long-Press (Touch & Mouse)
    let activeGestureRow = null;
    let activeGestureBubble = null;
    let gestureStartX = 0;
    let gestureStartY = 0;
    let isGestureSwiping = false;
    let gestureDirLocked = null;
    let hasGestureVibrated = false;
    let gestureLongPressTimer = null;
    let gestureIndicatorEl = null;
    let lastTouchGestureTs = 0;

    const onGlobalGestureStart = (target, clientX, clientY) => {
      if (!target) return;
      if (
        target.closest('input') ||
        target.closest('textarea') ||
        target.closest('audio') ||
        target.closest('.msg-reaction-badge') ||
        target.closest('.voice-progress-container') ||
        target.closest('.voice-play-btn') ||
        target.closest('.voice-speed-badge') ||
        target.closest('.msg-actions') ||
        target.closest('.media-download-overlay') ||
        target.closest('.btn-join-salon-meeting-card') ||
        target.closest('.btn-contract-btn') ||
        target.closest('.btn-task-card-action') ||
        target.closest('.msg-read-more-btn')
      ) return;
      const row = target.closest('.message-row');
      if (!row) return;

      const bubble = row.querySelector('.msg-bubble') || row;

      activeGestureRow = row;
      activeGestureBubble = bubble;
      gestureStartX = clientX;
      gestureStartY = clientY;
      isGestureSwiping = false;
      gestureDirLocked = null;
      hasGestureVibrated = false;

      // Add pressing visual effect immediately
      activeGestureBubble.classList.add('is-pressing');

      gestureIndicatorEl = activeGestureRow.querySelector('.swipe-reply-indicator');
      if (!gestureIndicatorEl) {
        gestureIndicatorEl = document.createElement('div');
        gestureIndicatorEl.className = 'swipe-reply-indicator';
        gestureIndicatorEl.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 17 4 12 9 7"></polyline><path d="M20 18v-2a4 4 0 0 0-4-4H4"></path></svg>`;
        activeGestureRow.appendChild(gestureIndicatorEl);
      }
      gestureIndicatorEl.style.transition = 'none';
      gestureIndicatorEl.style.opacity = '0';
      gestureIndicatorEl.style.transform = 'translateY(-50%) scale(0.3)';

      clearTimeout(gestureLongPressTimer);
      gestureLongPressTimer = setTimeout(() => {
        if (activeGestureRow && !isGestureSwiping) {
          window.preventSyntheticClickUntil = Date.now() + 800;
          if (navigator.vibrate) {
            try { navigator.vibrate(25); } catch (err) { }
          }
          if (activeGestureBubble) {
            activeGestureBubble.classList.remove('is-pressing');
          }
          const isRowMe = activeGestureRow.classList.contains('me') || activeGestureRow.dataset.isMe === 'true';
          openMessageContextMenu(
            activeGestureRow.dataset.msgId || activeGestureRow.id,
            activeGestureRow.dataset.sender || 'Contact',
            activeGestureRow._msgContent,
            activeGestureRow.dataset.canDelete === 'true',
            activeGestureRow.dataset.timestamp,
            isRowMe
          );
          activeGestureRow = null;
          activeGestureBubble = null;
        }
      }, 280);
    };

    const onGlobalGestureMove = (clientX, clientY, e) => {
      if (!activeGestureRow || !activeGestureBubble) return;
      const deltaX = clientX - gestureStartX;
      const deltaY = clientY - gestureStartY;
      const absX = Math.abs(deltaX);
      const absY = Math.abs(deltaY);

      if (absX > 6 || absY > 6) {
        clearTimeout(gestureLongPressTimer);
        if (activeGestureBubble && !isGestureSwiping) {
          activeGestureBubble.classList.remove('is-pressing');
        }
      }

      // Smooth direction locking: require at least 8px horizontal or 12px vertical to lock direction
      // (prevents 1px micro vertical jitter from accidentally locking out horizontal swipe)
      if (gestureDirLocked === null) {
        if (absX >= 8 && absX > absY) {
          clearTimeout(gestureLongPressTimer);
          gestureDirLocked = false;
          isGestureSwiping = true;
          if (activeGestureBubble) {
            activeGestureBubble.classList.remove('is-pressing');
          }
        } else if (absY >= 12 && absY > absX) {
          gestureDirLocked = true;
          if (activeGestureBubble) {
            activeGestureBubble.classList.remove('is-pressing');
          }
        }
      }

      if (gestureDirLocked === true) return;

      if (isGestureSwiping) {
        if (e && e.cancelable) e.preventDefault();
        clearTimeout(gestureLongPressTimer);
        const isSwipeRight = deltaX >= 0;
        const dampedX = Math.sign(deltaX) * Math.min(absX * 0.65, 75);
        activeGestureBubble.style.transform = `translateX(${dampedX}px)`;

        if (gestureIndicatorEl) {
          const bubbleLeft = activeGestureBubble.offsetLeft;
          const bubbleTop = activeGestureBubble.offsetTop + (activeGestureBubble.offsetHeight / 2);

          if (isSwipeRight) {
            gestureIndicatorEl.style.left = `${Math.max(2, bubbleLeft - 4)}px`;
            gestureIndicatorEl.style.right = 'auto';
          } else {
            gestureIndicatorEl.style.left = 'auto';
            gestureIndicatorEl.style.right = `${Math.max(2, activeGestureRow.offsetWidth - (bubbleLeft + activeGestureBubble.offsetWidth) - 4)}px`;
          }
          gestureIndicatorEl.style.top = `${bubbleTop}px`;

          const absDamped = Math.abs(dampedX);
          const progress = Math.min(absDamped / 28, 1);
          const scale = 0.4 + (progress * 0.6);
          gestureIndicatorEl.style.opacity = progress;
          gestureIndicatorEl.style.transform = `translateY(-50%) scale(${scale})`;

          // Trigger reply readiness at 28px damped (snappy and responsive)
          if (absDamped >= 28) {
            gestureIndicatorEl.classList.add('swipe-active');
            if (!hasGestureVibrated) {
              hasGestureVibrated = true;
              if (navigator.vibrate) {
                try { navigator.vibrate(30); } catch (err) { }
              }
            }
          } else {
            gestureIndicatorEl.classList.remove('swipe-active');
            hasGestureVibrated = false;
          }
        }
      }
    };

    const onGlobalGestureEnd = () => {
      clearTimeout(gestureLongPressTimer);
      if (!activeGestureRow || !activeGestureBubble) return;

      const currentRow = activeGestureRow;
      const currentBubble = activeGestureBubble;
      const currentIndicator = gestureIndicatorEl;
      const shouldReply = hasGestureVibrated;
      const msgId = currentRow.dataset.msgId || currentRow.id;
      const sender = currentRow.dataset.sender;
      const content = currentRow._msgContent;

      if (currentBubble) {
        currentBubble.classList.remove('is-pressing');
      }

      if (isGestureSwiping) {
        window.preventSyntheticClickUntil = Date.now() + 500;
        currentBubble.style.transition = 'transform 0.32s cubic-bezier(0.16, 1, 0.3, 1)';
        currentBubble.style.transform = 'translateX(0px)';

        if (currentIndicator) {
          currentIndicator.style.transition = 'opacity 0.2s ease, transform 0.2s ease';
          currentIndicator.style.opacity = '0';
          currentIndicator.style.transform = 'translateY(-50%) scale(0.3)';
          currentIndicator.classList.remove('swipe-active');
        }

        if (shouldReply) {
          startReply(msgId, sender, content);
        }

        setTimeout(() => {
          if (currentBubble) {
            currentBubble.style.transition = '';
            currentBubble.style.transform = '';
          }
          if (currentIndicator && currentIndicator.parentNode) {
            currentIndicator.remove();
          }
        }, 300);
      }

      activeGestureRow = null;
      activeGestureBubble = null;
      isGestureSwiping = false;
      gestureDirLocked = null;
      hasGestureVibrated = false;
      gestureIndicatorEl = null;
    };

    feed.addEventListener('dragstart', (e) => {
      if (e.target.closest('.message-row')) {
        e.preventDefault();
      }
    });

    feed.addEventListener('scroll', () => {
      if (typeof window.closeDesktopReactionPopover === 'function') {
        window.closeDesktopReactionPopover();
      }
    }, { passive: true });

    feed.addEventListener('touchstart', (e) => {
      lastTouchGestureTs = Date.now();
      if (e.touches && e.touches[0]) {
        onGlobalGestureStart(e.target, e.touches[0].clientX, e.touches[0].clientY);
      }
    }, { passive: true });

    feed.addEventListener('touchmove', (e) => {
      lastTouchGestureTs = Date.now();
      if (e.touches && e.touches[0]) {
        onGlobalGestureMove(e.touches[0].clientX, e.touches[0].clientY, e);
      }
    }, { passive: false });

    feed.addEventListener('touchend', () => {
      lastTouchGestureTs = Date.now();
      onGlobalGestureEnd();
    }, { passive: true });

    feed.addEventListener('touchcancel', () => {
      lastTouchGestureTs = Date.now();
      onGlobalGestureEnd();
    }, { passive: true });

    feed.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (Date.now() - lastTouchGestureTs < 650) return;
      onGlobalGestureStart(e.target, e.clientX, e.clientY);
    });

    window.addEventListener('mousemove', (e) => {
      if (Date.now() - lastTouchGestureTs < 650) return;
      onGlobalGestureMove(e.clientX, e.clientY, e);
    });

    window.addEventListener('mouseup', () => {
      if (Date.now() - lastTouchGestureTs < 650) return;
      onGlobalGestureEnd();
    });
  }

  const btnCtxEdit = document.getElementById('ctx-action-edit');
  if (btnCtxEdit) {
    btnCtxEdit.addEventListener('click', () => {
      if (window.currentActiveCtxMessage) {
        let textToEdit = '';
        const content = window.currentActiveCtxMessage.content;
        if (typeof content === 'string') {
          try {
            const parsed = JSON.parse(content);
            textToEdit = parsed.text || content;
          } catch (e) {
            textToEdit = content;
          }
        } else if (typeof content === 'object' && content !== null) {
          textToEdit = content.text || '';
        }
        if (textToEdit) {
          startEdit(window.currentActiveCtxMessage.id, textToEdit);
        }
      }
      closeMessageContextMenu();
    });
  }

  // Cancel Reply Button
  const btnCancelReply = document.getElementById('btn-cancel-reply');
  if (btnCancelReply) {
    btnCancelReply.addEventListener('click', () => {
      cancelReply();
    });
  }

  // Cancel Edit Button
  const btnCancelEdit = document.getElementById('btn-cancel-edit');
  if (btnCancelEdit) {
    btnCancelEdit.addEventListener('click', () => {
      cancelEdit();
    });
  }

  let lastTypingEmit = 0;

  // Handle Notification Click message from Service Worker (postMessage + BroadcastChannel)
  async function handleNotificationNavigationEvent(eventData) {
    if (!eventData) return;

    if (eventData.type === 'INLINE_REPLY_SENT') {
      const p = eventData.payload || {};
      if (p.salonId && state.activeSalon && String(state.activeSalon.id) === String(p.salonId)) {
        await loadSalonHistory(p.salonId);
      } else if (p.receiverId && state.activeContact && String(state.activeContact.id) === String(p.receiverId)) {
        await loadDirectHistory(p.receiverId);
      }
      return;
    }

    if (eventData.action === 'NAVIGATE_TO_SALON' || eventData.type === 'NOTIFICATION_CLICK') {
      const notifData = { ...(eventData.data || {}), ...eventData };
      const targetUrl = eventData.url || eventData.targetUrl || notifData.url || '';
      const act = eventData.action;

      // Merge URL params into notifData as fallback
      if (targetUrl) {
        try {
          const parsedUrl = new URL(targetUrl, window.location.origin);
          if (!notifData.contactId && !notifData.senderId) {
            const urlContact = parsedUrl.searchParams.get('contact') || parsedUrl.searchParams.get('contactId') || parsedUrl.searchParams.get('sender') || parsedUrl.searchParams.get('senderId');
            if (urlContact) notifData.contactId = urlContact;
          }
          if (!notifData.salonId) {
            const urlSalon = parsedUrl.searchParams.get('salon') || parsedUrl.searchParams.get('salonId');
            if (urlSalon) notifData.salonId = urlSalon;
          }
          if (!notifData.messageId) {
            const urlMsg = parsedUrl.searchParams.get('msg') || parsedUrl.searchParams.get('messageId');
            if (urlMsg) notifData.messageId = urlMsg;
          }
          if (!notifData.channel) {
            const urlChannel = parsedUrl.searchParams.get('channel');
            if (urlChannel) notifData.channel = urlChannel;
          }
          if (parsedUrl.searchParams.get('focus') === '1') {
            notifData.focusInput = true;
          }
        } catch (e) { }
      }


      if (notifData.type === 'admin_announcement' || (targetUrl && targetUrl.includes('announcement'))) {
        if (window.showAdminAnnouncementModal) {
          window.showAdminAnnouncementModal(notifData);
        }
        return;
      }

      if (eventData.focusInput) {
        notifData.focusInput = true;
      }

      await navigateToTarget(notifData);
    }
  }
  window.handleNotificationNavigationEvent = handleNotificationNavigationEvent;

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', async (event) => {
      if (event.data && event.data.type === 'QUERY_ACTIVE_CHAT') {
        const { contactId, salonId } = event.data;
        const isDocVisible = !document.hidden && document.visibilityState === 'visible';
        let isActive = false;
        if (isDocVisible) {
          const targetC = contactId ? String(contactId).replace(/^admin_/, '') : null;
          const targetS = salonId ? String(salonId) : null;
          const currentC = state.activeContact ? String(state.activeContact.id).replace(/^admin_/, '') : null;
          const currentS = state.activeSalon ? String(state.activeSalon.id) : null;

          if (targetC && currentC && targetC === currentC) {
            isActive = true;
          } else if (targetS && currentS && targetS === currentS) {
            isActive = true;
          }
        }
        if (event.ports && event.ports[0]) {
          event.ports[0].postMessage({ isActiveChat: isActive });
        }
        return;
      }
      if (event.data) {
        await handleNotificationNavigationEvent(event.data);
      }
    });
  }

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const navChannel = new BroadcastChannel('digicom_nav_channel');
      navChannel.onmessage = async (event) => {
        if (event.data) {
          await handleNotificationNavigationEvent(event.data);
        }
      };
    } catch (e) { }
  }

  // Page Visibility & Tab Focus Handler (Instant synchronous leave on backgrounding, debounced on resume)
  let currentActiveRoomId = null;
  let activeRoomSyncTimeout = null;
  let lastPushWakeSyncAt = Date.now();

  function syncActiveChatPresence() {
    const isDesktopWindow = window.innerWidth > 900 && typeof window.DigiComAndroid === 'undefined';
    const isVisible = !document.hidden && document.visibilityState === 'visible' && (!isDesktopWindow || (typeof document.hasFocus === 'function' ? document.hasFocus() : true));

    if (!isVisible) {
      // 1. Immediately cancel any pending enter room timeout
      if (activeRoomSyncTimeout) {
        clearTimeout(activeRoomSyncTimeout);
        activeRoomSyncTimeout = null;
      }
      // 2. Synchronous immediate leave emission over websocket
      if (state.socket && state.socket.connected) {
        const leaveId = currentActiveRoomId || (state.activeContact ? state.activeContact.id : (state.activeSalon ? state.activeSalon.id : null));
        if (leaveId) {
          state.socket.emit('leave_active_chat', { partnerId: leaveId });
        }
        currentActiveRoomId = null;
      }
      // 3. Inform Service Worker immediately that app is hidden/blurred
      if (typeof syncActiveChatToServiceWorker === 'function') {
        syncActiveChatToServiceWorker({ isVisible: false });
      }
      return;
    }

    // Ensure WebSocket is connected immediately upon waking screen / resuming app
    if (state.socket && !state.socket.connected) {
      try { state.socket.connect(); } catch (e) { }
    }

    // Keep Web Push subscription & Service Worker warm on wake (throttled to every 15 mins)
    if (state.user && state.pushClient && (Date.now() - lastPushWakeSyncAt > 15 * 60 * 1000)) {
      lastPushWakeSyncAt = Date.now();
      state.pushClient.autoSync(state.user.id).catch(() => { });
    }

    // Check if a notification was clicked while the app was in background or under notification drawer
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({ type: 'GET_PENDING_NAV' });
    }

    // When becoming visible again:
    // A. Immediate instant notification dismissal, read-state clear & SW sync on resuming visibility (zero delay, socket-independent)
    if (state.activeContact) {
      if ((state.unreadCounts[state.activeContact.id] || 0) > 0) {
        markConversationReadLocally({ contactId: state.activeContact.id, emitToServer: true });
      }
      if (typeof dismissPushNotificationForChat === 'function') {
        dismissPushNotificationForChat({ contactId: state.activeContact.id });
      }
      if (typeof syncActiveChatToServiceWorker === 'function') {
        syncActiveChatToServiceWorker({ contactId: state.activeContact.id, isVisible: true });
      }
    } else if (state.activeSalon) {
      if ((state.unreadSalonCounts[state.activeSalon.id] || 0) > 0) {
        markConversationReadLocally({ salonId: state.activeSalon.id, emitToServer: true });
      }
      if (typeof dismissPushNotificationForChat === 'function') {
        dismissPushNotificationForChat({ salonId: state.activeSalon.id });
      }
      if (typeof syncActiveChatToServiceWorker === 'function') {
        syncActiveChatToServiceWorker({ salonId: state.activeSalon.id, isVisible: true });
      }
    }

    // B. Re-sync room & socket presence (debounced 100ms to ensure layout / tab state has settled)
    if (activeRoomSyncTimeout) clearTimeout(activeRoomSyncTimeout);
    activeRoomSyncTimeout = setTimeout(() => {
      let targetRoomId = null;
      let targetSenderId = null;
      let targetSalonId = null;

      if (state.activeContact) {
        targetRoomId = String(state.activeContact.id);
        targetSenderId = state.activeContact.id;
      } else if (state.activeSalon) {
        targetRoomId = String(state.activeSalon.id);
        targetSalonId = state.activeSalon.id;
      } else if (state.activeSupportSession) {
        targetRoomId = 'admin_' + state.activeSupportSession;
      }

      if (state.socket && state.socket.connected) {
        if (currentActiveRoomId && currentActiveRoomId !== targetRoomId) {
          state.socket.emit('leave_active_chat', { partnerId: currentActiveRoomId });
        }
        if (targetRoomId) {
          state.socket.emit('enter_active_chat', { partnerId: targetRoomId });
          if (targetSenderId) {
            markConversationReadLocally({ contactId: targetSenderId, emitToServer: true });
          } else if (targetSalonId) {
            markConversationReadLocally({ salonId: targetSalonId, emitToServer: true });
          }
        }
      }

      if (state.activeContact) {
        if (typeof syncActiveChatToServiceWorker === 'function') {
          syncActiveChatToServiceWorker({ contactId: state.activeContact.id, isVisible: true });
        }
        if (typeof dismissPushNotificationForChat === 'function') {
          dismissPushNotificationForChat({ contactId: state.activeContact.id });
        }
      } else if (state.activeSalon) {
        if (typeof syncActiveChatToServiceWorker === 'function') {
          syncActiveChatToServiceWorker({ salonId: state.activeSalon.id, isVisible: true });
        }
        if (typeof dismissPushNotificationForChat === 'function') {
          dismissPushNotificationForChat({ salonId: state.activeSalon.id });
        }
      }

      currentActiveRoomId = targetRoomId;
    }, 100);
  }

  document.addEventListener('visibilitychange', syncActiveChatPresence);
  window.addEventListener('blur', syncActiveChatPresence);
  window.addEventListener('focus', syncActiveChatPresence);
  window.addEventListener('pagehide', syncActiveChatPresence);
  window.addEventListener('freeze', syncActiveChatPresence);

  // Push subscription toggle & Immediate Test
  const btnPushToggle = document.getElementById('btn-push-toggle');
  if (btnPushToggle) {
    if (window.digicomDesktop && window.digicomDesktop.isElectron) {
      btnPushToggle.classList.add('active');
      btnPushToggle.title = 'Notifications Desktop actives';
    }
    btnPushToggle.addEventListener('click', async () => {
      if (window.digicomDesktop && window.digicomDesktop.isElectron) {
        btnPushToggle.classList.add('active');
        if (typeof window.showToast === 'function') {
          window.showToast('Vos notifications Desktop sont déjà actives.', 'info');
        }
        return;
      }
      if (localStorage.getItem('digicom_native_apk') === '1') {
        const alreadyActive = btnPushToggle.classList.contains('active') && Boolean(localStorage.getItem('digicom_fcm_token'));
        btnPushToggle.style.pointerEvents = 'none';
        try {
          if (localStorage.getItem('digicom_fcm_token')) {
            await syncNativeAndroidFcm(false);
            if (typeof window.showToast === 'function') {
              window.showToast(
                alreadyActive
                  ? 'Vos notifications sont déjà actives sur cet appareil.'
                  : 'Notifications DigiCom activées !',
                alreadyActive ? 'info' : 'success'
              );
            }
          } else if (window.DigiComAndroid && typeof window.DigiComAndroid.syncFcm === 'function') {
            window.DigiComAndroid.syncFcm();
          } else {
            window.location.href = 'digicom://fcm-sync';
          }
        } finally {
          btnPushToggle.style.pointerEvents = 'auto';
        }
        return;
      }
      const wasActive = btnPushToggle.classList.contains('active');
      btnPushToggle.style.pointerEvents = 'none';
      try {
        const ok = await state.pushClient.subscribeUser(state.user ? state.user.id : null);
        if (ok) {
          btnPushToggle.classList.add('active');
          if (typeof window.showToast === 'function') {
            window.showToast(
              wasActive
                ? 'Vos notifications sont déjà actives sur cet appareil.'
                : 'Notifications DigiCom activées !',
              wasActive ? 'info' : 'success'
            );
          }
        } else {
          alert('Veuillez autoriser les notifications dans votre navigateur pour recevoir les alertes.');
        }
      } finally {
        btnPushToggle.style.pointerEvents = 'auto';
      }
    });
  }

  // ---------------- MENTIONS & TAGGING AUTOCOMPLETE ----------------
  function handleMessageInputMention() {
    if (state.justSelectedMention) {
      hideMentionsPopover();
      return;
    }

    const input = document.getElementById('message-input');
    const popover = document.getElementById('mentions-popover');
    const listEl = document.getElementById('mentions-list-scroll');
    if (!input || !popover || !listEl) return;

    const cursorPos = input.selectionStart || 0;
    const textBefore = input.value.substring(0, cursorPos);

    // Look for an active '@' pattern before the cursor
    const match = textBefore.match(/(?:^|\s)@([a-zA-Z0-9_\-]*)$/);
    if (!match) {
      hideMentionsPopover();
      return;
    }

    const query = match[1].toLowerCase();
    const atIndex = textBefore.lastIndexOf('@');

    let candidates = [];
    const isSalon = !!(state.activeSalon && state.activeSalonMembers && state.activeSalonMembers.length > 0);
    if (isSalon) {
      candidates = state.activeSalonMembers;
    } else if (state.contacts && state.contacts.length > 0) {
      candidates = state.contacts;
    }

    const currentUserId = state.user ? String(state.user.id) : '';
    let matched = candidates.filter(u => {
      if (String(u.id) === currentUserId) return false;
      const uname = (u.username || '').toLowerCase();
      const dname = (u.display_name || '').toLowerCase();
      return !query || uname.includes(query) || dname.includes(query);
    });

    // In a salon, offer "@tous" at the top of candidate list
    if (isSalon) {
      const matchTous = !query || 'tous'.startsWith(query) || 'tout le monde'.includes(query) || 'all'.startsWith(query);
      if (matchTous) {
        matched.unshift({
          id: 'mention_all_users',
          username: 'tous',
          display_name: 'Tout le monde',
          isAll: true,
          salon_role: 'tous'
        });
      }
    }

    if (matched.length === 0) {
      hideMentionsPopover();
      return;
    }

    renderMentionsList(matched, atIndex);
  }

  function renderMentionsList(members, atIndex) {
    const popover = document.getElementById('mentions-popover');
    const listEl = document.getElementById('mentions-list-scroll');
    if (!popover || !listEl) return;

    listEl.innerHTML = '';
    state.mentionSelectedIndex = 0;
    state.currentMentionList = members;
    state.currentMentionAtIndex = atIndex;

    members.forEach((m, idx) => {
      const item = document.createElement('div');
      item.className = `mention-item ${idx === 0 ? 'selected' : ''}`;
      item.dataset.index = idx;
      const initial = (m.display_name || m.username || '?').charAt(0).toUpperCase();
      const isAll = Boolean(m.isAll);
      const isOnline = isAll ? true : state.onlineUserIds.includes(m.id);
      const isCreator = m.salon_role === 'creator' || (state.activeSalon && m.id === state.activeSalon.created_by);
      const avatarUrl = m.avatar_url || m.avatarUrl || m.avatar;

      let avatarMarkup = '';
      if (isAll) {
        avatarMarkup = `
          <div class="mention-avatar mention-avatar-all" title="Tout le monde">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path>
              <circle cx="9" cy="7" r="4"></circle>
              <path d="M23 21v-2a4 4 0 0 0-3-3.87"></path>
              <path d="M16 3.13a4 4 0 0 1 0 7.75"></path>
            </svg>
          </div>
        `;
      } else if (avatarUrl) {
        avatarMarkup = `
          <div class="mention-avatar">
            <img src="${escapeHtml(avatarUrl)}" class="mention-avatar-img" alt="${escapeHtml(m.display_name || m.username)}" onerror="this.style.display='none'; if(this.nextElementSibling) this.nextElementSibling.style.display='flex';">
            <span style="display:none;">${initial}</span>
          </div>
        `;
      } else {
        avatarMarkup = `
          <div class="mention-avatar">
            <span>${initial}</span>
          </div>
        `;
      }

      let roleMarkup = '';
      if (isAll) {
        roleMarkup = '<span class="mention-role-tag mention-role-all">Salon</span>';
      } else if (isCreator) {
        roleMarkup = '<span class="mention-role-tag">Admin</span>';
      }

      item.innerHTML = `
        <div class="mention-item-left">
          <div style="position: relative; flex-shrink: 0;">
            ${avatarMarkup}
            ${!isAll ? `<div class="micro-dot ${isOnline ? 'online' : ''}" style="width: 8px; height: 8px;"></div>` : ''}
          </div>
          <div style="min-width: 0; overflow: hidden;">
            <div class="mention-name">${escapeHtml(m.display_name || m.username)}</div>
            <div class="mention-username">@${escapeHtml(m.username)}</div>
          </div>
        </div>
        ${roleMarkup}
      `;

      let selectedFired = false;
      const triggerSelect = (e) => {
        if (e) {
          e.preventDefault();
          e.stopPropagation();
        }
        if (selectedFired) return;
        selectedFired = true;
        selectMentionUser(m, atIndex);
      };

      item.addEventListener('pointerdown', triggerSelect);
      item.addEventListener('touchstart', triggerSelect, { passive: false });
      item.addEventListener('mousedown', triggerSelect);

      listEl.appendChild(item);
    });

    popover.style.display = 'block';
  }

  function updateMentionSelectionUI() {
    const listEl = document.getElementById('mentions-list-scroll');
    if (!listEl) return;
    const items = listEl.querySelectorAll('.mention-item');
    items.forEach((item, idx) => {
      if (idx === state.mentionSelectedIndex) {
        item.classList.add('selected');
        item.scrollIntoView({ block: 'nearest' });
      } else {
        item.classList.remove('selected');
      }
    });
  }

  function selectMentionUser(user, atIndex) {
    state.justSelectedMention = true;
    setTimeout(() => {
      state.justSelectedMention = false;
    }, 450);

    const input = document.getElementById('message-input');
    if (!input) return;

    const val = input.value;
    const cursorPos = input.selectionStart || val.length;

    const before = val.substring(0, atIndex);
    const after = val.substring(cursorPos);
    const inserted = `@${user.username} `;

    input.value = before + inserted + after;
    const newCursorPos = before.length + inserted.length;
    input.selectionStart = newCursorPos;
    input.selectionEnd = newCursorPos;

    hideMentionsPopover();
    input.focus();
    autoResizeInput(input);
    updateComposerButtons();
  }

  function hideMentionsPopover() {
    const popover = document.getElementById('mentions-popover');
    if (popover) popover.style.display = 'none';
    const listEl = document.getElementById('mentions-list-scroll');
    if (listEl) listEl.innerHTML = '';
    state.currentMentionList = [];
    state.mentionSelectedIndex = 0;
    state.currentMentionAtIndex = -1;
  }

  // Message Send Logic
  const msgInput = document.getElementById('message-input');
  const btnSend = document.getElementById('btn-send');

  function autoResizeInput(el) {
    const target = el || msgInput;
    if (!target) return;
    target.style.height = 'auto';
    const scrollH = target.scrollHeight;
    if (scrollH > 0) {
      target.style.height = Math.min(scrollH, 140) + 'px';
    }
  }
  window.autoResizeInput = autoResizeInput;

  function updateComposerButtons() {
    if (!msgInput) return;
    const text = (msgInput.value || '').trim();
    if (text.length > 0) {
      if (btnRecordVoice) btnRecordVoice.style.display = 'none';
      if (btnSend) btnSend.style.display = 'flex';
    } else {
      if (btnRecordVoice) btnRecordVoice.style.display = 'flex';
      if (btnSend) btnSend.style.display = 'none';
    }
  }
  window.updateComposerButtons = updateComposerButtons;

  function handleSend() {
    const text = (msgInput.value || '').trim();
    if (!text) return;

    hideMentionsPopover();
    msgInput.value = '';
    autoResizeInput(msgInput);
    updateComposerButtons();
    if (typeof window.clearActiveDraft === 'function') {
      window.clearActiveDraft();
    }
    sendMessage(text);

    // Auto-scroll feed immediately to bottom across rendering frames
    scrollToBottom(false);
    requestAnimationFrame(() => scrollToBottom(false));
    setTimeout(() => scrollToBottom(false), 50);
    setTimeout(() => scrollToBottom(true), 150);

    // Maintain keyboard open and focused for fluid continuous typing
    if (msgInput) {
      msgInput.focus();
    }
  }

  if (btnSend) {
    const onSendTrigger = (e) => {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      handleSend();
    };

    btnSend.addEventListener('touchstart', onSendTrigger, { passive: false });
    btnSend.addEventListener('click', onSendTrigger);
  }

  if (msgInput) {
    // Auto-resize, typing indicator and mentions autocomplete
    msgInput.addEventListener('input', () => {
      autoResizeInput(msgInput);
      updateComposerButtons();
      if (typeof window.saveActiveDraft === 'function') {
        window.saveActiveDraft();
      }
      handleMessageInputMention();
      const now = Date.now();
      if (state.socket && now - lastTypingEmit > 1500) {
        lastTypingEmit = now;
        if (state.activeContact) {
          state.socket.emit('typing', {
            channel: 'private',
            senderId: state.user.id,
            senderName: state.user.displayName || state.user.username,
            receiverId: state.activeContact.id
          });
        } else if (state.activeSalon) {
          state.socket.emit('typing', {
            channel: 'salon',
            salonId: state.activeSalon.id,
            senderId: state.user.id,
            senderName: state.user.displayName || state.user.username,
            isTyping: true
          });
        } else if (state.activeTab === 'support' && state.activeSupportSession) {
          state.socket.emit('typing', {
            channel: 'support',
            senderId: state.user.id,
            senderName: state.user.displayName || 'Support DigiCom',
            targetRoom: `support_${state.activeSupportSession}`
          });
        }
      }
    });

    msgInput.addEventListener('keyup', (e) => {
      if (['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(e.key)) return;
      handleMessageInputMention();
    });

    msgInput.addEventListener('click', () => {
      handleMessageInputMention();
      setTimeout(() => scrollToBottom(false), 80);
      setTimeout(() => scrollToBottom(false), 250);
    });

    // Dismiss OS push notifications for current conversation immediately upon user interaction
    const dismissActiveOnInteraction = () => {
      if (state.activeContact && typeof dismissPushNotificationForChat === 'function') {
        dismissPushNotificationForChat({ contactId: state.activeContact.id });
      } else if (state.activeSalon && typeof dismissPushNotificationForChat === 'function') {
        dismissPushNotificationForChat({ salonId: state.activeSalon.id });
      }
    };
    msgInput.addEventListener('focus', () => {
      dismissActiveOnInteraction();
      setTimeout(() => scrollToBottom(false), 60);
      setTimeout(() => scrollToBottom(false), 200);
      setTimeout(() => scrollToBottom(false), 450);
    });
    msgInput.addEventListener('input', dismissActiveOnInteraction);
    msgInput.addEventListener('touchstart', dismissActiveOnInteraction, { passive: true });
    window.addEventListener('pointerdown', () => {
      if (document.visibilityState === 'visible' && !document.hidden) {
        dismissActiveOnInteraction();
      }
    }, { passive: true });

    // Enter key handling (Line break on Mobile virtual keyboards, Send on Desktop) + Mentions autocomplete navigation
    msgInput.addEventListener('keydown', (e) => {
      const popover = document.getElementById('mentions-popover');
      if (popover && popover.style.display !== 'none' && state.currentMentionList && state.currentMentionList.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          state.mentionSelectedIndex = (state.mentionSelectedIndex + 1) % state.currentMentionList.length;
          updateMentionSelectionUI();
          return;
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          state.mentionSelectedIndex = (state.mentionSelectedIndex - 1 + state.currentMentionList.length) % state.currentMentionList.length;
          updateMentionSelectionUI();
          return;
        } else if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          const selectedUser = state.currentMentionList[state.mentionSelectedIndex || 0];
          if (selectedUser) {
            selectMentionUser(selectedUser, state.currentMentionAtIndex);
          }
          return;
        } else if (e.key === 'Escape') {
          e.preventDefault();
          hideMentionsPopover();
          return;
        }
      }

      if (e.key === 'Enter') {
        // Distinguish mobile virtual keyboard from desktop:
        // A device is considered mobile virtual keyboard only if screen width <= 768px AND it is a mobile device
        const isMobileScreen = window.matchMedia('(max-width: 768px)').matches && (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || ('ontouchstart' in window));

        if (e.shiftKey || e.ctrlKey || e.metaKey) {
          // Shift+Enter inserts a newline
          setTimeout(() => autoResizeInput(msgInput), 0);
          return;
        }

        if (isMobileScreen) {
          // On mobile touch virtual keyboard, plain Enter inserts a newline
          setTimeout(() => autoResizeInput(msgInput), 0);
          return;
        }

        // On desktop, plain Enter sends the message immediately
        e.preventDefault();
        handleSend();
      }
    });
  }

  // Emoji & Sticker Picker Toggle
  const btnEmoji = document.getElementById('btn-emoji');
  const emojiPopover = document.getElementById('emoji-picker-popover');
  const tabEmojis = document.getElementById('tab-emoji-emojis');
  const tabStickers = document.getElementById('tab-emoji-stickers');

  if (btnEmoji && emojiPopover) {
    btnEmoji.addEventListener('click', (e) => {
      e.stopPropagation();
      const isVisible = emojiPopover.style.display === 'flex';
      const attachMenu = document.getElementById('composer-attachment-menu');
      if (attachMenu) attachMenu.style.display = 'none';

      if (isVisible) {
        emojiPopover.style.display = 'none';
        btnEmoji.classList.remove('active');
      } else {
        renderEmojiTab();
        if (tabEmojis) tabEmojis.className = 'emoji-nav-tab active';
        if (tabStickers) tabStickers.className = 'emoji-nav-tab';
        emojiPopover.style.display = 'flex';
        btnEmoji.classList.add('active');
      }
    });

    if (tabEmojis) {
      tabEmojis.addEventListener('click', (e) => {
        e.stopPropagation();
        tabEmojis.className = 'emoji-nav-tab active';
        if (tabStickers) tabStickers.className = 'emoji-nav-tab';
        renderEmojiTab();
      });
    }

    if (tabStickers) {
      tabStickers.addEventListener('click', (e) => {
        e.stopPropagation();
        tabStickers.className = 'emoji-nav-tab active';
        if (tabEmojis) tabEmojis.className = 'emoji-nav-tab';
        renderStickerTab();
      });
    }

    document.addEventListener('click', (e) => {
      if (!emojiPopover.contains(e.target) && e.target !== btnEmoji && !btnEmoji.contains(e.target)) {
        emojiPopover.style.display = 'none';
        btnEmoji.classList.remove('active');
      }
      const mentionsPopover = document.getElementById('mentions-popover');
      if (mentionsPopover && !mentionsPopover.contains(e.target) && e.target !== msgInput) {
        hideMentionsPopover();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && emojiPopover.style.display !== 'none') {
        emojiPopover.style.display = 'none';
        btnEmoji.classList.remove('active');
      }
    });
  }

  // WhatsApp-style Attachment Menu & Optimistic File Upload
  const btnAttach = document.getElementById('btn-attach');
  const attachmentMenu = document.getElementById('composer-attachment-menu');
  const fileInputCamera = document.getElementById('file-input-camera');
  const fileInputMedia = document.getElementById('file-input-media');
  const fileInputDoc = document.getElementById('file-input-doc');
  const fileInputAudio = document.getElementById('file-input-audio');
  const fileInputLegacy = document.getElementById('file-input');

  const btnAttachCamera = document.getElementById('btn-attach-camera');
  const btnAttachMedia = document.getElementById('btn-attach-media');
  const btnAttachDoc = document.getElementById('btn-attach-document');
  const btnAttachAudio = document.getElementById('btn-attach-audio');
  const btnAttachPoll = document.getElementById('btn-attach-poll');

  const hasNativeAndroidMediaUploader = () => Boolean(
    window.DigiComAndroid &&
    typeof window.DigiComAndroid.hasNativeMediaUploader === 'function' &&
    window.DigiComAndroid.hasNativeMediaUploader()
  );

  let pendingNativeAttachTarget = null;
  const nativeAttachmentJobs = new Map();

  // --- WhatsApp-style Media Preview & Caption Composer (Unified Web + Android APK) ---
  let mediaCaptionItems = [];
  let mediaCaptionActiveIdx = 0;
  let mediaCaptionBorrowedDraft = false;

  const mediaCaptionModal = document.getElementById('media-caption-modal');
  const mediaCaptionStage = document.getElementById('media-caption-stage');
  const mediaCaptionThumbs = document.getElementById('media-caption-thumbs');
  const mediaCaptionInput = document.getElementById('media-caption-input');
  const mediaCaptionRecipient = document.getElementById('media-caption-recipient');
  const mediaCaptionUploadStatus = document.getElementById('media-caption-upload-status');
  const btnCloseMediaCaption = document.getElementById('btn-close-media-caption');
  const btnSendMediaCaption = document.getElementById('btn-send-media-caption');
  const btnMediaCaptionAddMore = document.getElementById('btn-media-caption-add-more');
  const mediaCaptionSendCount = document.getElementById('media-caption-send-count');

  function getActiveChatDisplayName() {
    if (state.activeSalon) return state.activeSalon.name || 'Salon';
    if (state.activeContact) return state.activeContact.displayName || state.activeContact.username || 'Contact';
    return 'Aperçu avant envoi';
  }

  function resizeMediaCaptionInput() {
    if (!mediaCaptionInput) return;
    mediaCaptionInput.style.height = 'auto';
    mediaCaptionInput.style.height = Math.min(mediaCaptionInput.scrollHeight, 120) + 'px';
  }

  function updateMediaCaptionStatusUI() {
    if (!mediaCaptionUploadStatus) return;
    const item = mediaCaptionItems[mediaCaptionActiveIdx];
    if (!item || item.source !== 'native') {
      mediaCaptionUploadStatus.style.display = 'none';
      mediaCaptionUploadStatus.textContent = '';
      return;
    }
    const job = nativeAttachmentJobs.get(String(item.jobId));
    if (!job) {
      mediaCaptionUploadStatus.style.display = 'none';
      return;
    }
    mediaCaptionUploadStatus.style.display = 'block';
    if (job.failed) {
      mediaCaptionUploadStatus.style.color = '#f87171';
      mediaCaptionUploadStatus.textContent = job.errorMsg || 'Échec de préparation du fichier';
    } else if (job.uploaded) {
      mediaCaptionUploadStatus.style.color = '#34d399';
      mediaCaptionUploadStatus.textContent = 'Prêt à envoyer ✓';
    } else {
      mediaCaptionUploadStatus.style.color = '#94a3b8';
      mediaCaptionUploadStatus.textContent = `Préparation… ${Math.max(0, Math.min(100, Number(job.uploadPct) || 0))}%`;
    }
  }

  function renderMediaCaptionComposerUI() {
    if (!mediaCaptionModal || !mediaCaptionStage) return;
    if (mediaCaptionItems.length === 0) {
      window.closeMediaCaptionComposer(false);
      return;
    }
    if (mediaCaptionActiveIdx >= mediaCaptionItems.length) {
      mediaCaptionActiveIdx = mediaCaptionItems.length - 1;
    }
    if (mediaCaptionActiveIdx < 0) mediaCaptionActiveIdx = 0;

    const item = mediaCaptionItems[mediaCaptionActiveIdx];
    if (mediaCaptionRecipient) {
      mediaCaptionRecipient.textContent = `Envoyer à ${getActiveChatDisplayName()}`;
    }

    // Show "+ Add more" only for web files
    if (btnMediaCaptionAddMore) {
      btnMediaCaptionAddMore.style.display = (item.source === 'web') ? 'inline-flex' : 'none';
    }

    // Send count badge when multiple items
    if (mediaCaptionSendCount) {
      if (mediaCaptionItems.length > 1) {
        mediaCaptionSendCount.textContent = String(mediaCaptionItems.length);
        mediaCaptionSendCount.style.display = 'inline-flex';
      } else {
        mediaCaptionSendCount.style.display = 'none';
      }
    }

    // Render active item preview stage
    mediaCaptionStage.innerHTML = '';
    const safeName = escapeHtml(item.fileName || 'Fichier');
    const sizeText = item.fileSize ? formatBytes(item.fileSize) : '';

    if (item.fileType === 'image' && item.previewUrl) {
      mediaCaptionStage.innerHTML = `<img class="media-caption-preview-img" src="${escapeHtml(item.previewUrl)}" alt="${safeName}">`;
    } else if (item.fileType === 'video') {
      if (item.source === 'web' && item.previewUrl) {
        mediaCaptionStage.innerHTML = `<video class="media-caption-preview-video" src="${escapeHtml(item.previewUrl)}" controls playsinline webkit-playsinline muted></video>`;
      } else if (item.previewUrl && item.previewUrl.startsWith('data:image/')) {
        mediaCaptionStage.innerHTML = `
          <div style="position:relative;display:flex;align-items:center;justify-content:center;max-width:100%;max-height:100%;">
            <img class="media-caption-preview-img" src="${escapeHtml(item.previewUrl)}" alt="${safeName}">
            <div class="native-video-play-overlay" style="pointer-events:none;">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"></polygon></svg>
            </div>
          </div>`;
      } else {
        mediaCaptionStage.innerHTML = `
          <div class="media-caption-preview-doc">
            <div class="media-caption-doc-icon">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="23 7 16 12 23 17 23 7"></polygon><rect x="1" y="5" width="15" height="14" rx="2" ry="2"></rect></svg>
            </div>
            <div class="media-caption-doc-name">${safeName}</div>
            <div class="media-caption-doc-meta">Vidéo${sizeText ? ' • ' + escapeHtml(sizeText) : ''}</div>
          </div>`;
      }
    } else if (item.fileType === 'audio') {
      mediaCaptionStage.innerHTML = `
        <div class="media-caption-preview-doc">
          <div class="media-caption-doc-icon">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>
          </div>
          <div class="media-caption-doc-name">${safeName}</div>
          <div class="media-caption-doc-meta">Audio${sizeText ? ' • ' + escapeHtml(sizeText) : ''}</div>
          ${item.previewUrl ? `<audio class="media-caption-preview-audio" src="${escapeHtml(item.previewUrl)}" controls playsinline></audio>` : ''}
        </div>`;
    } else {
      mediaCaptionStage.innerHTML = `
        <div class="media-caption-preview-doc">
          <div class="media-caption-doc-icon">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>
          </div>
          <div class="media-caption-doc-name">${safeName}</div>
          <div class="media-caption-doc-meta">Document${sizeText ? ' • ' + escapeHtml(sizeText) : ''}</div>
        </div>`;
    }

    // Render thumbnail strip when 2+ items
    if (mediaCaptionThumbs) {
      if (mediaCaptionItems.length > 1) {
        mediaCaptionThumbs.style.display = 'flex';
        mediaCaptionThumbs.innerHTML = '';
        mediaCaptionItems.forEach((it, idx) => {
          const thumb = document.createElement('div');
          thumb.className = 'media-caption-thumb-item' + (idx === mediaCaptionActiveIdx ? ' active' : '');
          if ((it.fileType === 'image' || (it.fileType === 'video' && it.previewUrl && it.previewUrl.startsWith('data:image/'))) && it.previewUrl) {
            thumb.innerHTML = `<img src="${escapeHtml(it.previewUrl)}" alt="">`;
          } else {
            thumb.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>`;
          }
          const rmBtn = document.createElement('button');
          rmBtn.type = 'button';
          rmBtn.className = 'media-caption-thumb-remove';
          rmBtn.textContent = '×';
          rmBtn.title = 'Retirer ce fichier';
          rmBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (it.source === 'web' && it.previewUrl && it.previewUrl.startsWith('blob:')) {
              try { URL.revokeObjectURL(it.previewUrl); } catch (_) { }
            } else if (it.source === 'native') {
              const job = nativeAttachmentJobs.get(String(it.jobId));
              if (job) {
                job.cancelled = true;
                nativeAttachmentJobs.delete(String(it.jobId));
              }
            }
            mediaCaptionItems.splice(idx, 1);
            if (mediaCaptionActiveIdx >= mediaCaptionItems.length) {
              mediaCaptionActiveIdx = Math.max(0, mediaCaptionItems.length - 1);
            }
            renderMediaCaptionComposerUI();
          });
          thumb.appendChild(rmBtn);
          thumb.addEventListener('click', () => {
            if (mediaCaptionInput && mediaCaptionItems[mediaCaptionActiveIdx]) {
              mediaCaptionItems[mediaCaptionActiveIdx].caption = mediaCaptionInput.value;
            }
            mediaCaptionActiveIdx = idx;
            renderMediaCaptionComposerUI();
          });
          mediaCaptionThumbs.appendChild(thumb);
        });
      } else {
        mediaCaptionThumbs.style.display = 'none';
        mediaCaptionThumbs.innerHTML = '';
      }
    }

    if (mediaCaptionInput) {
      mediaCaptionInput.value = item.caption || '';
      resizeMediaCaptionInput();
    }

    updateMediaCaptionStatusUI();
  }

  function openMediaCaptionComposerWithFiles(fileList) {
    const files = Array.from(fileList || []).filter(Boolean);
    if (files.length === 0) return;

    if (!state.activeContact && !state.activeSalon) {
      if (typeof showToast === 'function') showToast('Veuillez sélectionner une discussion pour envoyer un fichier.', 'info');
      return;
    }

    const wasClosed = !mediaCaptionModal || mediaCaptionModal.style.display === 'none';
    if (wasClosed) {
      mediaCaptionItems = [];
      mediaCaptionActiveIdx = 0;
      mediaCaptionBorrowedDraft = false;
    } else if (mediaCaptionInput && mediaCaptionItems[mediaCaptionActiveIdx]) {
      mediaCaptionItems[mediaCaptionActiveIdx].caption = mediaCaptionInput.value;
    }

    const mainInput = document.getElementById('message-input');
    let initialDraft = '';
    if (wasClosed && mainInput && mainInput.value && mainInput.value.trim()) {
      initialDraft = mainInput.value.trim();
      mediaCaptionBorrowedDraft = true;
    }

    files.forEach((file, idx) => {
      let fileType = 'file';
      let previewUrl = '';
      if (file.type && file.type.startsWith('image/')) {
        fileType = 'image';
        try { previewUrl = URL.createObjectURL(file); } catch (_) { }
      } else if (file.type && file.type.startsWith('video/')) {
        fileType = 'video';
        try { previewUrl = URL.createObjectURL(file); } catch (_) { }
      } else if (file.type && file.type.startsWith('audio/')) {
        fileType = 'audio';
        try { previewUrl = URL.createObjectURL(file); } catch (_) { }
      }
      mediaCaptionItems.push({
        id: 'web_' + Date.now() + '_' + idx + '_' + Math.random().toString(36).slice(2, 6),
        source: 'web',
        file,
        fileType,
        fileName: file.name || 'Fichier',
        fileSize: file.size || 0,
        mimeType: file.type || 'application/octet-stream',
        previewUrl,
        caption: (wasClosed && idx === 0 && initialDraft) ? initialDraft : ''
      });
    });

    if (mediaCaptionModal) {
      mediaCaptionModal.style.display = 'flex';
      if (wasClosed && typeof pushAndroidBackState === 'function') {
        pushAndroidBackState('media-caption');
      }
    }
    renderMediaCaptionComposerUI();

    // Auto-focus caption input on desktop (avoid jarring virtual keyboard jump on phones before seeing the image)
    if (mediaCaptionInput && window.innerWidth > 768) {
      setTimeout(() => {
        try { mediaCaptionInput.focus(); } catch (_) { }
      }, 60);
    }
  }
  window.openMediaCaptionComposerWithFiles = openMediaCaptionComposerWithFiles;

  window.closeMediaCaptionComposer = function (cancelPending = true) {
    if (cancelPending) {
      mediaCaptionItems.forEach((it) => {
        if (it.source === 'web' && it.previewUrl && it.previewUrl.startsWith('blob:')) {
          try { URL.revokeObjectURL(it.previewUrl); } catch (_) { }
        } else if (it.source === 'native') {
          const job = nativeAttachmentJobs.get(String(it.jobId));
          if (job && job.stage === 'composing') {
            job.cancelled = true;
            nativeAttachmentJobs.delete(String(it.jobId));
          }
        }
      });
    }
    mediaCaptionItems = [];
    mediaCaptionActiveIdx = 0;
    mediaCaptionBorrowedDraft = false;
    if (mediaCaptionStage) mediaCaptionStage.innerHTML = '';
    if (mediaCaptionThumbs) {
      mediaCaptionThumbs.innerHTML = '';
      mediaCaptionThumbs.style.display = 'none';
    }
    if (mediaCaptionInput) {
      mediaCaptionInput.value = '';
      mediaCaptionInput.style.height = 'auto';
    }
    if (mediaCaptionModal) mediaCaptionModal.style.display = 'none';
  };

  function appendOptimisticNativeBubble(job) {
    if (!job || !state.user || job.optimisticAppended) return;
    job.optimisticAppended = true;

    let replyData = job.replyData || null;
    const optimisticContent = {
      type: job.fileType || 'file',
      url: job.thumbDataUrl || '',
      fileName: job.fileName || 'Fichier',
      fileSize: Number(job.fileSize) || 0,
      mimeType: job.mimeType || 'application/octet-stream',
      isOptimistic: true
    };
    if (job.caption) optimisticContent.caption = job.caption;
    if (replyData) optimisticContent.replyTo = replyData;

    const isSameVisibleChat = (job.isSalon && state.activeSalon && String(state.activeSalon.id) === String(job.targetId)) ||
      (!job.isSalon && state.activeContact && String(state.activeContact.id) === String(job.targetId));

    if (isSameVisibleChat) {
      appendMessageToFeed({
        id: job.tempMsgId,
        senderId: state.user.id,
        sender_id: state.user.id,
        senderName: state.user.displayName || state.user.username,
        sender_name: state.user.displayName || state.user.username,
        receiverId: job.targetId,
        receiver_id: job.targetId,
        channelType: job.isSalon ? 'salon' : 'direct',
        channel_type: job.isSalon ? 'salon' : 'direct',
        content: optimisticContent,
        replyTo: replyData,
        status: 'uploading',
        timestamp: job.timestamp
      }, false, true);
    }
  }

  async function finalizeNativeAttachmentJob(jobId) {
    const job = nativeAttachmentJobs.get(String(jobId));
    if (!job || !job.completedResult) return;
    nativeAttachmentJobs.delete(String(jobId));

    const { success, url, fileName, fileSize, mimeType, errorMsg } = job.completedResult;
    const tempMsgId = job.tempMsgId || ('temp_' + String(jobId));
    const rowEl = document.getElementById(tempMsgId) || document.querySelector(`[data-msg-id="${tempMsgId}"]`);

    if (!success || !url) {
      if (rowEl) rowEl.remove();
      if (typeof showToast === 'function') {
        showToast(errorMsg || 'Échec de l\'envoi du média.', 'error');
      }
      return;
    }

    if (!state.user) return;

    const realMsgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    const finalName = fileName || job.fileName;
    const cleanCaption = (job.caption || '').trim();
    const finalContent = {
      type: job.fileType,
      url: url,
      fileName: finalName,
      fileSize: Number(fileSize) || job.fileSize,
      mimeType: mimeType || job.mimeType
    };
    if (cleanCaption) finalContent.caption = cleanCaption;
    if (job.replyData) finalContent.replyTo = job.replyData;

    const isConnected = Boolean(state.socket && state.socket.connected);
    const realMsgPayload = {
      id: realMsgId,
      senderId: state.user.id,
      sender_id: state.user.id,
      senderName: state.user.displayName || state.user.username,
      sender_name: state.user.displayName || state.user.username,
      receiverId: job.targetId,
      receiver_id: job.targetId,
      ...(job.isSalon ? { salonId: job.targetId } : {}),
      channelType: job.isSalon ? 'salon' : 'direct',
      channel_type: job.isSalon ? 'salon' : 'direct',
      content: finalContent,
      replyTo: job.replyData,
      status: isConnected ? 'sent' : 'pending',
      timestamp: new Date().toISOString()
    };

    if (rowEl) {
      rowEl.id = realMsgId;
      rowEl.dataset.msgId = realMsgId;
      rowEl._msgContent = finalContent;
      const spinner = rowEl.querySelector('.optimistic-upload-spinner');
      if (spinner) spinner.remove();

      if (job.fileType === 'image') {
        const img = rowEl.querySelector('.chat-image-card img');
        if (img) img.src = url;
        const card = rowEl.querySelector('.chat-image-card');
        if (card) card.setAttribute('onclick', `openLightbox('${escapeHtml(url)}', '${escapeHtml(finalName)}', event)`);
      } else if (job.fileType === 'video') {
        const vid = rowEl.querySelector('.chat-video-card video');
        if (vid) vid.src = url.includes('#') ? url : `${url}#t=0.1`;
        const vCard = rowEl.querySelector('.chat-video-card');
        if (vCard) {
          vCard.dataset.url = url;
          vCard.setAttribute('onclick', `window.openVideoLightbox && window.openVideoLightbox('${escapeHtml(url).replace(/'/g, "\\'")}', '${escapeHtml(finalName).replace(/'/g, "\\'")}', event)`);
          if (!vCard.querySelector('.native-video-play-overlay')) {
            const overlay = document.createElement('div');
            overlay.className = 'native-video-play-overlay';
            overlay.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"></polygon></svg>`;
            vCard.appendChild(overlay);
          }
        }
      } else if (job.fileType === 'file') {
        const a = rowEl.querySelector('.chat-file-card');
        if (a) {
          if (a.href) a.href = url;
          a.dataset.url = url;
        }
      }

      const meta = rowEl.querySelector('.msg-meta');
      if (meta) {
        const oldTick = meta.querySelector('.optimistic-upload-indicator, .msg-status-pending');
        if (oldTick) {
          oldTick.outerHTML = `
            <span class="msg-read-receipt msg-status-eye sent" title="Message envoyé">
              <svg width="12" height="11" viewBox="0 0 12 11" fill="none" stroke="#8696a0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M1.5 6L4.5 9L10.5 2"/>
              </svg>
            </span>
          `;
        }
      }
    } else {
      const isSameVisibleChat = (job.isSalon && state.activeSalon && String(state.activeSalon.id) === String(job.targetId)) ||
        (!job.isSalon && state.activeContact && String(state.activeContact.id) === String(job.targetId));
      if (isSameVisibleChat) {
        appendMessageToFeed(realMsgPayload, false, true);
      }
    }

    if (window.digiStore) {
      await window.digiStore.saveMessage(realMsgPayload).catch(() => { });
    }

    if (!job.isSalon) {
      if (!state.directMessages[job.targetId]) state.directMessages[job.targetId] = [];
      state.directMessages[job.targetId].push(realMsgPayload);
      updateCachedContactPreview(job.targetId, realMsgPayload, { unreadCount: 0 });
      renderCurrentActiveTabFeed();
      updateAllTabsBadges();
      if (isConnected) {
        state.socket.emit('private_message', realMsgPayload);
      } else {
        if (window.digiStore) await window.digiStore.addToOutbox(realMsgPayload).catch(() => { });
        authFetch('/api/messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(realMsgPayload)
        }).catch(() => { });
      }
    } else {
      if (!state.salonMessages[job.targetId]) state.salonMessages[job.targetId] = [];
      if (!state.salonMessages[job.targetId].some(m => m.id === realMsgId)) {
        state.salonMessages[job.targetId].push(realMsgPayload);
      }
      updateCachedSalonPreview(job.targetId, realMsgPayload, { unreadCount: 0 });
      renderCurrentActiveTabFeed();
      updateAllTabsBadges();
      if (isConnected) {
        state.socket.emit('salon_message', realMsgPayload);
      } else {
        if (window.digiStore) await window.digiStore.addToOutbox(realMsgPayload).catch(() => { });
        authFetch('/api/messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(realMsgPayload)
        }).catch(() => { });
      }
    }
  }

  async function sendMediaCaptionQueue() {
    if (mediaCaptionItems.length === 0) return;

    if (mediaCaptionInput && mediaCaptionItems[mediaCaptionActiveIdx]) {
      mediaCaptionItems[mediaCaptionActiveIdx].caption = mediaCaptionInput.value;
    }

    const itemsToSend = mediaCaptionItems.slice();
    const shouldClearMainDraft = mediaCaptionBorrowedDraft;

    // Close modal without cancelling queued jobs
    window.closeMediaCaptionComposer(false);

    if (shouldClearMainDraft) {
      const mainInput = document.getElementById('message-input');
      if (mainInput) {
        mainInput.value = '';
        mainInput.style.height = 'auto';
        mainInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (typeof saveActiveDraft === 'function') saveActiveDraft('');
    }

    for (const item of itemsToSend) {
      const caption = (item.caption || '').trim();
      if (item.source === 'web') {
        if (item.previewUrl && item.previewUrl.startsWith('blob:')) {
          try { URL.revokeObjectURL(item.previewUrl); } catch (_) { }
        }
        handleOptimisticFileUpload(item.file, caption);
      } else if (item.source === 'native') {
        const job = nativeAttachmentJobs.get(String(item.jobId));
        if (!job) continue;
        job.caption = caption;
        job.stage = 'sending';
        if (job.completedResult) {
          await finalizeNativeAttachmentJob(item.jobId);
        } else {
          appendOptimisticNativeBubble(job);
        }
      }
    }
  }

  if (btnCloseMediaCaption) {
    btnCloseMediaCaption.addEventListener('click', () => {
      window.closeMediaCaptionComposer(true);
    });
  }
  if (btnSendMediaCaption) {
    btnSendMediaCaption.addEventListener('click', () => {
      sendMediaCaptionQueue();
    });
  }
  if (btnMediaCaptionAddMore) {
    btnMediaCaptionAddMore.addEventListener('click', () => {
      const activeItem = mediaCaptionItems[mediaCaptionActiveIdx];
      const targetInput = (activeItem && (activeItem.fileType === 'image' || activeItem.fileType === 'video'))
        ? (fileInputMedia || fileInputDoc)
        : (fileInputDoc || fileInputMedia);
      if (targetInput) {
        try { targetInput.value = ''; } catch (_) { }
        targetInput.click();
      }
    });
  }
  if (mediaCaptionInput) {
    mediaCaptionInput.addEventListener('input', () => {
      if (mediaCaptionItems[mediaCaptionActiveIdx]) {
        mediaCaptionItems[mediaCaptionActiveIdx].caption = mediaCaptionInput.value;
      }
      resizeMediaCaptionInput();
    });
    mediaCaptionInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        window.closeMediaCaptionComposer(true);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && window.innerWidth > 768) {
        e.preventDefault();
        sendMediaCaptionQueue();
      }
    });
  }

  // Desktop clipboard image/file paste directly into WhatsApp-style Caption Composer
  document.addEventListener('paste', (e) => {
    if (!state.user || (!state.activeContact && !state.activeSalon)) return;
    if (mediaCaptionModal && mediaCaptionModal.style.display !== 'none') return;
    const activeEl = document.activeElement;
    if (activeEl && activeEl.id && activeEl.id !== 'message-input' && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) {
      return;
    }
    const items = e.clipboardData && e.clipboardData.files ? Array.from(e.clipboardData.files) : [];
    if (items.length > 0) {
      e.preventDefault();
      openMediaCaptionComposerWithFiles(items);
    }
  });

  function captureActiveAttachTarget() {
    if (!state.activeContact && !state.activeSalon) {
      if (typeof showToast === 'function') showToast('Veuillez sélectionner une discussion pour envoyer un fichier.', 'info');
      return false;
    }
    const isSalon = Boolean(state.activeSalon);
    pendingNativeAttachTarget = {
      isSalon,
      targetId: isSalon ? state.activeSalon.id : state.activeContact.id,
      replyData: state.replyingTo ? { ...state.replyingTo } : null
    };
    return true;
  }

  window.onNativeAttachmentStarted = function (jobId, fileType, fileName, fileSize, mimeType, thumbDataUrl) {
    if (!state.user) return;
    const ctx = pendingNativeAttachTarget || (
      (state.activeSalon || state.activeContact)
        ? {
          isSalon: Boolean(state.activeSalon),
          targetId: state.activeSalon ? state.activeSalon.id : state.activeContact.id,
          replyData: state.replyingTo ? { ...state.replyingTo } : null
        }
        : null
    );
    if (!ctx || !ctx.targetId) return;

    let replyData = ctx.replyData || null;
    if (replyData) {
      ctx.replyData = null; // Attach reply quote only to the first item when multi-selecting photos
      if (state.replyingTo) cancelReply();
    }

    const tempMsgId = 'temp_' + String(jobId);
    const ts = new Date().toISOString();
    const resolvedType = fileType || 'file';

    const jobRecord = {
      jobId: String(jobId),
      tempMsgId,
      fileType: resolvedType,
      fileName: fileName || 'Fichier',
      fileSize: Number(fileSize) || 0,
      mimeType: mimeType || 'application/octet-stream',
      thumbDataUrl: thumbDataUrl || '',
      isSalon: ctx.isSalon,
      targetId: ctx.targetId,
      replyData,
      timestamp: ts,
      caption: '',
      stage: 'composing',
      uploadPct: 0,
      uploaded: false,
      failed: false,
      errorMsg: '',
      cancelled: false,
      optimisticAppended: false,
      completedResult: null
    };
    nativeAttachmentJobs.set(String(jobId), jobRecord);

    const wasClosed = !mediaCaptionModal || mediaCaptionModal.style.display === 'none';
    if (wasClosed) {
      mediaCaptionItems = [];
      mediaCaptionActiveIdx = 0;
      mediaCaptionBorrowedDraft = false;
    } else if (mediaCaptionInput && mediaCaptionItems[mediaCaptionActiveIdx]) {
      mediaCaptionItems[mediaCaptionActiveIdx].caption = mediaCaptionInput.value;
    }

    let initialDraft = '';
    const mainInput = document.getElementById('message-input');
    if (wasClosed && mainInput && mainInput.value && mainInput.value.trim()) {
      initialDraft = mainInput.value.trim();
      mediaCaptionBorrowedDraft = true;
    }

    mediaCaptionItems.push({
      id: 'native_' + String(jobId),
      source: 'native',
      jobId: String(jobId),
      fileType: resolvedType,
      fileName: fileName || 'Fichier',
      fileSize: Number(fileSize) || 0,
      mimeType: mimeType || 'application/octet-stream',
      previewUrl: thumbDataUrl || '',
      caption: (wasClosed && initialDraft) ? initialDraft : ''
    });

    if (mediaCaptionModal) {
      mediaCaptionModal.style.display = 'flex';
      if (wasClosed && typeof pushAndroidBackState === 'function') {
        pushAndroidBackState('media-caption');
      }
    }
    renderMediaCaptionComposerUI();
  };

  window.onNativeAttachmentProgress = function (jobId, pct) {
    const job = nativeAttachmentJobs.get(String(jobId));
    if (!job || job.cancelled) return;
    job.uploadPct = pct;
    if (job.stage === 'composing') {
      updateMediaCaptionStatusUI();
      return;
    }
    const rowProgress = document.getElementById(job.tempMsgId) || document.querySelector(`[data-msg-id="${job.tempMsgId}"]`);
    if (!rowProgress) return;
    const sp = rowProgress.querySelector('.optimistic-upload-spinner');
    if (sp) {
      let pctBadge = sp.querySelector('.upload-pct-label');
      if (!pctBadge) {
        pctBadge = document.createElement('span');
        pctBadge.className = 'upload-pct-label';
        pctBadge.style.cssText = 'display:block;margin-top:4px;font-size:11px;font-weight:700;color:#ffffff;text-shadow:0 1px 3px rgba(0,0,0,0.85);';
        sp.appendChild(pctBadge);
      }
      pctBadge.textContent = `${pct}%`;
    }
  };

  window.onNativeAttachmentCompleted = async function (jobId, success, url, fileName, fileSize, mimeType, errorMsg) {
    const job = nativeAttachmentJobs.get(String(jobId));
    if (!job || job.cancelled) {
      nativeAttachmentJobs.delete(String(jobId));
      return;
    }

    job.completedResult = { success, url, fileName, fileSize, mimeType, errorMsg };
    job.uploaded = Boolean(success && url);
    job.failed = !job.uploaded;
    job.errorMsg = errorMsg || '';

    if (job.stage === 'composing') {
      const uiItem = mediaCaptionItems.find((it) => it.source === 'native' && String(it.jobId) === String(jobId));
      if (uiItem) {
        if (fileName) uiItem.fileName = fileName;
        if (fileSize) uiItem.fileSize = Number(fileSize) || uiItem.fileSize;
        if (job.uploaded && job.fileType === 'image' && url && !uiItem.previewUrl) {
          uiItem.previewUrl = url;
          renderMediaCaptionComposerUI();
        }
      }
      updateMediaCaptionStatusUI();
      return;
    }

    await finalizeNativeAttachmentJob(jobId);
  };

  function toggleAttachmentMenu(show) {
    if (!attachmentMenu) return;
    const shouldShow = typeof show === 'boolean' ? show : (attachmentMenu.style.display === 'none' || !attachmentMenu.style.display);
    if (shouldShow) {
      attachmentMenu.style.display = 'block';
      if (navigator.vibrate) try { navigator.vibrate(8); } catch (e) { }
    } else {
      attachmentMenu.style.display = 'none';
    }
  }

  function hideAttachmentMenu() {
    if (attachmentMenu) attachmentMenu.style.display = 'none';
  }

  if (btnAttach) {
    btnAttach.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleAttachmentMenu();
    });
  }

  if (btnAttachCamera) {
    btnAttachCamera.addEventListener('click', (e) => {
      e.stopPropagation();
      hideAttachmentMenu();
      if (hasNativeAndroidMediaUploader()) {
        if (!captureActiveAttachTarget()) return;
        window.DigiComAndroid.captureCameraPhoto(localStorage.getItem('digicom_token') || '');
        return;
      }
      if (fileInputCamera) {
        try { fileInputCamera.value = ''; } catch (_) { }
        fileInputCamera.click();
      }
    });
  }

  if (btnAttachMedia && fileInputMedia) {
    btnAttachMedia.addEventListener('click', (e) => {
      e.stopPropagation();
      hideAttachmentMenu();
      if (hasNativeAndroidMediaUploader()) {
        if (!captureActiveAttachTarget()) return;
        window.DigiComAndroid.pickMediaFromGallery(localStorage.getItem('digicom_token') || '');
        return;
      }
      try { fileInputMedia.value = ''; } catch (_) { }
      fileInputMedia.click();
    });
  }

  if (btnAttachDoc && fileInputDoc) {
    btnAttachDoc.addEventListener('click', (e) => {
      e.stopPropagation();
      hideAttachmentMenu();
      if (hasNativeAndroidMediaUploader()) {
        if (!captureActiveAttachTarget()) return;
        window.DigiComAndroid.pickDocumentAndUpload(localStorage.getItem('digicom_token') || '');
        return;
      }
      try { fileInputDoc.value = ''; } catch (_) { }
      fileInputDoc.click();
    });
  }

  if (btnAttachAudio && fileInputAudio) {
    btnAttachAudio.addEventListener('click', (e) => {
      e.stopPropagation();
      hideAttachmentMenu();
      if (hasNativeAndroidMediaUploader()) {
        if (!captureActiveAttachTarget()) return;
        window.DigiComAndroid.pickAudioAndUpload(localStorage.getItem('digicom_token') || '');
        return;
      }
      try { fileInputAudio.value = ''; } catch (_) { }
      fileInputAudio.click();
    });
  }

  if (btnAttachPoll) {
    btnAttachPoll.addEventListener('click', (e) => {
      e.stopPropagation();
      hideAttachmentMenu();
      const btnCreatePoll = document.getElementById('btn-create-poll');
      if (btnCreatePoll && btnCreatePoll.style.display !== 'none') {
        btnCreatePoll.click();
      } else if (state.activeSalon) {
        if (typeof openCreatePollModal === 'function') openCreatePollModal(state.activeSalon.id);
      } else {
        if (typeof showToast === 'function') showToast('Les sondages sont disponibles dans les Salons de groupe.', 'info');
      }
    });
  }

  document.addEventListener('click', (e) => {
    if (attachmentMenu && attachmentMenu.style.display !== 'none') {
      if (!attachmentMenu.contains(e.target) && e.target !== btnAttach && !btnAttach.contains(e.target)) {
        hideAttachmentMenu();
      }
    }
  });

  async function handleOptimisticFileUpload(file, caption = '') {
    if (!file) return;

    if (!state.activeContact && !state.activeSalon) {
      if (typeof showToast === 'function') showToast('Veuillez sélectionner une discussion pour envoyer un fichier.', 'info');
      return;
    }

    const cleanCaption = typeof caption === 'string' ? caption.trim() : '';
    const tempMsgId = 'temp_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    let localPreviewUrl = '';
    let fileType = 'file';

    if (file.type.startsWith('image/')) {
      fileType = 'image';
      try { localPreviewUrl = URL.createObjectURL(file); } catch (e) { }
    } else if (file.type.startsWith('video/')) {
      fileType = 'video';
      try { localPreviewUrl = URL.createObjectURL(file); } catch (e) { }
    } else if (file.type.startsWith('audio/')) {
      fileType = 'audio';
      try { localPreviewUrl = URL.createObjectURL(file); } catch (e) { }
    } else {
      fileType = 'file';
    }

    const optimisticContent = {
      type: fileType,
      url: localPreviewUrl || '',
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type,
      isOptimistic: true
    };
    if (cleanCaption) optimisticContent.caption = cleanCaption;

    let replyData = null;
    if (state.replyingTo) {
      replyData = { ...state.replyingTo };
      cancelReply();
    }
    if (replyData) optimisticContent.replyTo = replyData;

    const isConnected = state.socket && state.socket.connected;
    const isSalon = Boolean(state.activeSalon);
    const targetId = isSalon ? state.activeSalon.id : state.activeContact.id;

    const tempMsgPayload = {
      id: tempMsgId,
      senderId: state.user.id,
      sender_id: state.user.id,
      senderName: state.user.displayName || state.user.username,
      sender_name: state.user.displayName || state.user.username,
      receiverId: targetId,
      receiver_id: targetId,
      channelType: isSalon ? 'salon' : 'direct',
      channel_type: isSalon ? 'salon' : 'direct',
      content: optimisticContent,
      replyTo: replyData,
      status: 'uploading',
      timestamp: new Date().toISOString()
    };

    // Instant WhatsApp feel: immediately add to conversation feed!
    appendMessageToFeed(tempMsgPayload, false, true);

    try {
      let fileToUpload = file;
      if (file.type.startsWith('image/') && file.type !== 'image/gif' && file.type !== 'image/svg+xml') {
        try {
          fileToUpload = await compressImage(file, 1600, 0.82);
        } catch (e) {
          console.warn('Image pre-compression warning:', e);
        }
      } else if (file.type.startsWith('video/') && file.size > 100 * 1024 * 1024) {
        try {
          fileToUpload = await compressVideo(file);
        } catch (e) {
          console.warn('Video pre-compression warning:', e);
        }
      }

      const uploaded = await uploadFile(fileToUpload, (pct, loaded, total) => {
        const rowProgress = document.getElementById(tempMsgId) || document.querySelector(`[data-msg-id="${tempMsgId}"]`);
        if (rowProgress) {
          const sp = rowProgress.querySelector('.optimistic-upload-spinner');
          if (sp) {
            let pctBadge = sp.querySelector('.upload-pct-label');
            if (!pctBadge) {
              pctBadge = document.createElement('span');
              pctBadge.className = 'upload-pct-label';
              pctBadge.style.cssText = 'display:block;margin-top:4px;font-size:11px;font-weight:700;color:#ffffff;text-shadow:0 1px 3px rgba(0,0,0,0.85);';
              sp.appendChild(pctBadge);
            }
            pctBadge.textContent = `${pct}%`;
          }
        }
      });

      const realMsgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
      const finalContent = {
        type: fileType,
        url: uploaded.url,
        fileName: uploaded.fileName || file.name,
        fileSize: uploaded.fileSize || file.size,
        mimeType: uploaded.mimeType || file.type
      };
      if (cleanCaption) finalContent.caption = cleanCaption;
      if (replyData) finalContent.replyTo = replyData;

      const realMsgPayload = {
        id: realMsgId,
        senderId: state.user.id,
        sender_id: state.user.id,
        senderName: state.user.displayName || state.user.username,
        sender_name: state.user.displayName || state.user.username,
        receiverId: targetId,
        receiver_id: targetId,
        ...(isSalon ? { salonId: targetId } : {}),
        channelType: isSalon ? 'salon' : 'direct',
        channel_type: isSalon ? 'salon' : 'direct',
        content: finalContent,
        replyTo: replyData,
        status: isConnected ? 'sent' : 'pending',
        timestamp: tempMsgPayload.timestamp
      };

      // Smoothly update the rendered DOM row without redraw jerkiness
      const rowEl = document.getElementById(tempMsgId) || document.querySelector(`[data-msg-id="${tempMsgId}"]`);
      if (rowEl) {
        rowEl.id = realMsgId;
        rowEl.dataset.msgId = realMsgId;
        rowEl._msgContent = finalContent;
        const spinner = rowEl.querySelector('.optimistic-upload-spinner');
        if (spinner) spinner.remove();

        if (fileType === 'image') {
          const img = rowEl.querySelector('.chat-image-card img');
          if (img) img.src = uploaded.url;
          const card = rowEl.querySelector('.chat-image-card');
          if (card) card.setAttribute('onclick', `openLightbox('${escapeHtml(uploaded.url)}', '${escapeHtml(uploaded.fileName || file.name)}', event)`);
        } else if (fileType === 'video') {
          const vid = rowEl.querySelector('.chat-video-card video');
          if (vid) vid.src = uploaded.url.includes('#') ? uploaded.url : `${uploaded.url}#t=0.1`;
          const vCard = rowEl.querySelector('.chat-video-card');
          if (vCard) {
            vCard.dataset.url = uploaded.url;
            vCard.setAttribute('onclick', `window.openVideoLightbox && window.openVideoLightbox('${escapeHtml(uploaded.url).replace(/'/g, "\\'")}', '${escapeHtml(uploaded.fileName || file.name).replace(/'/g, "\\'")}', event)`);
            if (!vCard.querySelector('.native-video-play-overlay')) {
              const overlay = document.createElement('div');
              overlay.className = 'native-video-play-overlay';
              overlay.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"></polygon></svg>`;
              vCard.appendChild(overlay);
            }
          }
        } else if (fileType === 'file') {
          const a = rowEl.querySelector('.chat-file-card');
          if (a) {
            if (a.href) a.href = uploaded.url;
            a.dataset.url = uploaded.url;
          }
        }

        const meta = rowEl.querySelector('.msg-meta');
        if (meta) {
          const oldTick = meta.querySelector('.optimistic-upload-indicator, .msg-status-pending');
          if (oldTick) {
            oldTick.outerHTML = `
              <span class="msg-read-receipt msg-status-eye sent" title="Message envoyé">
                <svg width="12" height="11" viewBox="0 0 12 11" fill="none" stroke="#8696a0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M1.5 6L4.5 9L10.5 2"/>
                </svg>
              </span>
            `;
          }
        }
      }

      // Persist to IndexedDB
      if (window.digiStore) {
        await window.digiStore.saveMessage(realMsgPayload).catch(() => { });
      }

      // Socket or HTTP fallback emit
      if (!isSalon && state.activeContact) {
        if (!state.directMessages[targetId]) state.directMessages[targetId] = [];
        state.directMessages[targetId].push(realMsgPayload);
        updateCachedContactPreview(targetId, realMsgPayload, { unreadCount: 0 });
        renderCurrentActiveTabFeed();
        updateAllTabsBadges();
        if (isConnected) {
          state.socket.emit('private_message', realMsgPayload);
        } else {
          if (window.digiStore) await window.digiStore.addToOutbox(realMsgPayload).catch(() => { });
          authFetch('/api/messages', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(realMsgPayload)
          }).catch(() => { });
        }
      } else if (isSalon) {
        if (!state.salonMessages[targetId]) state.salonMessages[targetId] = [];
        if (!state.salonMessages[targetId].some(m => m.id === realMsgId)) {
          state.salonMessages[targetId].push(realMsgPayload);
        }
        updateCachedSalonPreview(targetId, realMsgPayload, { unreadCount: 0 });
        renderCurrentActiveTabFeed();
        updateAllTabsBadges();
        if (isConnected) {
          state.socket.emit('salon_message', realMsgPayload);
        } else {
          if (window.digiStore) await window.digiStore.addToOutbox(realMsgPayload).catch(() => { });
          authFetch('/api/messages', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(realMsgPayload)
          }).catch(() => { });
        }
      }

    } catch (err) {
      console.error('[-] Upload error:', err);
      const rowEl = document.getElementById(tempMsgId) || document.querySelector(`[data-msg-id="${tempMsgId}"]`);
      if (rowEl) {
        const spinner = rowEl.querySelector('.optimistic-upload-spinner');
        if (spinner) {
          spinner.style.pointerEvents = 'auto';
          spinner.style.cursor = 'pointer';
          spinner.onclick = (ev) => {
            ev.stopPropagation();
            rowEl.remove();
            handleOptimisticFileUpload(file, cleanCaption);
          };
          spinner.innerHTML = `
            <div class="upload-error-badge" style="display:flex;flex-direction:column;align-items:center;gap:4px;background:rgba(15,23,42,0.88);padding:8px 12px;border-radius:10px;border:1px solid rgba(239,68,68,0.6);" title="Échec de l'envoi : ${escapeHtml(err.message)} — Appuyez pour réessayer">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="23 4 23 10 17 10"></polyline>
                <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path>
              </svg>
              <span style="font-size:11px;font-weight:700;color:#fca5a5;">Échec • Réessayer</span>
            </div>
          `;
        }
      }
      if (typeof showToast === 'function') showToast(`Échec de l'envoi : ${err.message || 'Connexion interrompue — appuyez sur Réessayer'}`, 'error');
    }
  }
  window.handleOptimisticFileUpload = handleOptimisticFileUpload;

  // Bind change listener to dedicated and legacy file inputs -> Open WhatsApp-style Preview & Caption Composer
  [fileInputCamera, fileInputMedia, fileInputDoc, fileInputAudio, fileInputLegacy].forEach(inp => {
    if (!inp) return;
    inp.addEventListener('change', async (e) => {
      const files = e.target.files ? Array.from(e.target.files) : [];
      if (files.length === 0) return;
      openMediaCaptionComposerWithFiles(files);
      inp.value = '';
    });
  });

  // Voice Note Recording
  const btnRecordVoice = document.getElementById('btn-record-voice');
  const btnCancelVoice = document.getElementById('btn-cancel-voice');
  const btnSendVoice = document.getElementById('btn-send-voice');

  if (btnRecordVoice) {
    btnRecordVoice.addEventListener('click', startVoiceRecording);
  }
  if (btnCancelVoice) {
    btnCancelVoice.addEventListener('click', cancelVoiceRecording);
  }
  if (btnSendVoice) {
    btnSendVoice.addEventListener('click', stopAndSendVoiceRecording);
  }

  // Lightbox Close (Backdrop click or Escape key)
  const btnCloseLightbox = document.getElementById('btn-close-lightbox');
  const lightbox = document.getElementById('image-lightbox');
  if (lightbox) {
    if (btnCloseLightbox) {
      btnCloseLightbox.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof window.closeLightbox === 'function') {
          window.closeLightbox();
        } else {
          lightbox.style.display = 'none';
        }
      });
    }
    lightbox.addEventListener('click', (e) => {
      if (e.target === lightbox || e.target.classList.contains('lightbox-container') || e.target.classList.contains('lightbox-backdrop')) {
        if (typeof window.closeLightbox === 'function') {
          window.closeLightbox();
        } else {
          lightbox.style.display = 'none';
        }
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && lightbox.style.display !== 'none') {
        if (typeof window.closeLightbox === 'function') {
          window.closeLightbox();
        } else {
          lightbox.style.display = 'none';
        }
      }
    });
  }

  // First time setup form
  const setupForm = document.getElementById('setup-form');
  if (setupForm) {
    setupForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = document.getElementById('setup-username').value.trim();
      const displayName = document.getElementById('setup-displayname').value.trim();
      const password = document.getElementById('setup-password').value;
      const errBox = document.getElementById('setup-error');

      try {
        const res = await fetch('/api/setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, displayName, password })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Erreur lors de l\'initialisation');

        state.user = data.user;
        state.contacts = [];
        state.salons = [];
        state.directMessages = {};
        state.activeContact = null;
        state.activeSalon = null;
        state.pinned = new Set();
        state.archived = new Set();
        if (data.token) {
          localStorage.setItem('digicom_token', data.token);
        }
        localStorage.setItem('digicom_user', JSON.stringify(data.user));
        if (window.digiStore) {
          try { await window.digiStore.clearAllStores(); } catch (e) { }
        }

        hideModals();
        initAppInterface();
        if (data.backupKey) {
          showBackupKeyModal(data.backupKey, data.user ? data.user.username : username, null, data.backupKeyDownloadToken || '');
        }
      } catch (err) {
        if (errBox) {
          errBox.textContent = err.message;
          errBox.style.display = 'block';
        }
      }
    });
  }

  // Login form
  const loginForm = document.getElementById('login-form');
  if (loginForm) {
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = document.getElementById('login-username').value.trim();
      const password = document.getElementById('login-password').value;
      const errBox = document.getElementById('login-error');

      try {
        const res = await fetch('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Identifiants invalides');

        state.user = data.user;
        state.contacts = [];
        state.salons = [];
        state.directMessages = {};
        state.activeContact = null;
        state.activeSalon = null;
        state.supportMessages = {};
        state.activeSupportSession = null;
        state.pinned = new Set();
        state.archived = new Set();
        if (data.token) {
          localStorage.setItem('digicom_token', data.token);
        }
        localStorage.setItem('digicom_user', JSON.stringify(data.user));

        if (window.digiStore) {
          try { await window.digiStore.clearAllStores(); } catch (e) { }
        }

        hideModals();
        initAppInterface();
        if (data.backupKey) {
          showBackupKeyModal(data.backupKey, data.user ? data.user.username : username, null, data.backupKeyDownloadToken || '');
        }
        if (typeof checkAndProcessPendingInvite === 'function') {
          checkAndProcessPendingInvite();
        }
      } catch (err) {
        if (errBox) {
          const isNetworkError = err && (err.message === 'Failed to fetch' || err.name === 'TypeError');
          errBox.textContent = isNetworkError
            ? 'Connexion au serveur momentanément impossible. Vérifiez votre connexion internet.'
            : (err.message || 'Identifiants invalides');
          errBox.style.display = 'block';
        }
      }
    });
  }

  // Registration / Login Modal Switchers
  const linkShowRegister = document.getElementById('link-show-register');
  const linkShowLogin = document.getElementById('link-show-login');
  if (linkShowRegister) {
    linkShowRegister.addEventListener('click', (e) => {
      e.preventDefault();
      hideModals();
      showModal('register-modal');
    });
  }
  if (linkShowLogin) {
    linkShowLogin.addEventListener('click', (e) => {
      e.preventDefault();
      hideModals();
      showModal('login-modal');
    });
  }

  // ==========================================
  // Sovereign Backup Key Modal Helper + Password Recovery (Option 1 + Option 3)
  // ==========================================
  let currentDisplayedBackupKey = '';
  let currentBackupKeyUsername = '';
  let currentBackupKeyDownloadToken = '';
  let onBackupKeyModalClosed = null;

  const SVG_ICON_COPY = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
  const SVG_ICON_DOWNLOAD = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>';
  const SVG_ICON_CHECK = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><polyline points="20 6 9 17 4 12"></polyline></svg>';

  function showBackupKeyModal(backupKey, username, onCloseCallback = null, downloadToken = '') {
    if (!backupKey) {
      if (typeof onCloseCallback === 'function') onCloseCallback();
      return;
    }
    currentDisplayedBackupKey = backupKey;
    currentBackupKeyUsername = username || (state.user && state.user.username) || 'membre';
    currentBackupKeyDownloadToken = downloadToken || '';
    onBackupKeyModalClosed = onCloseCallback;

    const valEl = document.getElementById('backup-key-value');
    if (valEl) valEl.textContent = backupKey;
    const copyBtn = document.getElementById('btn-copy-backup-key');
    if (copyBtn) copyBtn.innerHTML = `${SVG_ICON_COPY}<span>Copier la clé</span>`;
    const dlBtn = document.getElementById('btn-download-backup-key');
    if (dlBtn) dlBtn.innerHTML = `${SVG_ICON_DOWNLOAD}<span>Enregistrer (.txt)</span>`;
    showModal('backup-key-modal');
  }
  window.showBackupKeyModal = showBackupKeyModal;

  const btnCopyBackupKey = document.getElementById('btn-copy-backup-key');
  if (btnCopyBackupKey) {
    btnCopyBackupKey.addEventListener('click', async () => {
      if (!currentDisplayedBackupKey) return;
      try {
        await navigator.clipboard.writeText(currentDisplayedBackupKey);
        btnCopyBackupKey.innerHTML = `${SVG_ICON_CHECK}<span>Clé copiée</span>`;
        if (typeof window.showToast === 'function') {
          window.showToast('Clé de secours copiée dans le presse-papiers', 'success');
        }
      } catch (e) {
        if (typeof window.showToast === 'function') {
          window.showToast('Sélectionnez la clé pour la copier : ' + currentDisplayedBackupKey, 'info');
        }
      }
    });
  }

  const btnDownloadBackupKey = document.getElementById('btn-download-backup-key');
  if (btnDownloadBackupKey) {
    btnDownloadBackupKey.addEventListener('click', () => {
      if (!currentDisplayedBackupKey) return;
      const safeUser = String(currentBackupKeyUsername || 'membre').replace(/[^a-zA-Z0-9_.-]/g, '') || 'membre';
      const fileName = `digicom-cle-secours-${safeUser}.txt`;

      if (currentBackupKeyDownloadToken) {
        const dlUrl = `${window.location.origin}/api/auth/download-backup-key?t=${encodeURIComponent(currentBackupKeyDownloadToken)}`;
        if (window.DigiComAndroid && typeof window.DigiComAndroid.downloadFile === 'function') {
          window.DigiComAndroid.downloadFile(dlUrl, fileName, '');
        } else {
          const a = document.createElement('a');
          a.style.display = 'none';
          a.href = dlUrl;
          a.download = fileName;
          document.body.appendChild(a);
          a.click();
          setTimeout(() => a.remove(), 1500);
        }
      } else {
        const content = [
          '============================================',
          '  DIGICOM — CLE DE SECOURS PERSONNELLE',
          '============================================',
          `Compte         : @${safeUser}`,
          `Cle de secours : ${currentDisplayedBackupKey}`,
          `Date           : ${new Date().toLocaleString('fr-FR')}`,
          '',
          'Conservez ce fichier en lieu sur.',
          'Cette cle vous permet de reinitialiser votre mot de passe',
          'meme si vous oubliez votre code PIN.',
          '============================================'
        ].join('\r\n');
        const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      }

      btnDownloadBackupKey.innerHTML = `${SVG_ICON_CHECK}<span>Enregistré</span>`;
      if (typeof window.showToast === 'function') {
        window.showToast(`Fichier ${fileName} enregistré dans vos Téléchargements`, 'success');
      }
    });
  }

  const btnConfirmBackupKey = document.getElementById('btn-confirm-backup-key');
  if (btnConfirmBackupKey) {
    btnConfirmBackupKey.addEventListener('click', () => {
      hideModal('backup-key-modal');
      const cb = onBackupKeyModalClosed;
      onBackupKeyModalClosed = null;
      if (typeof cb === 'function') cb();
    });
  }

  const linkForgot = document.getElementById('link-forgot-password');
  const btnForgotBack = document.getElementById('btn-forgot-back-login');
  const btnCloseForgot = document.getElementById('btn-close-forgot-modal');
  let forgotTargetUsername = '';
  let forgotHasSelfRecovery = false;
  let forgotContactsCount = 0;

  function resetForgotModal() {
    forgotTargetUsername = '';
    forgotHasSelfRecovery = false;
    forgotContactsCount = 0;
    const step1 = document.getElementById('forgot-step-1');
    const step2a = document.getElementById('forgot-step-2a');
    const step2b = document.getElementById('forgot-step-2b');
    const errBox = document.getElementById('forgot-error');
    const successBox = document.getElementById('forgot-success');
    const formPin = document.getElementById('form-forgot-pin');
    const formTemp = document.getElementById('form-forgot-temp-code');
    const btnSendReq = document.getElementById('btn-forgot-send-request');
    const noContactsWarn = document.getElementById('forgot-no-contacts-warning');
    const reqAction = document.getElementById('forgot-req-action');
    const back2aWrap = document.getElementById('forgot-back-step2a-wrap');

    if (step1) step1.style.display = 'block';
    if (step2a) step2a.style.display = 'none';
    if (step2b) step2b.style.display = 'none';
    if (formPin) formPin.style.display = 'block';
    if (formTemp) formTemp.style.display = 'block';
    if (noContactsWarn) noContactsWarn.style.display = 'none';
    if (reqAction) reqAction.style.display = 'block';
    if (back2aWrap) back2aWrap.style.display = 'none';
    if (btnSendReq) {
      btnSendReq.disabled = false;
      btnSendReq.textContent = 'Envoyer le code à mon contact';
    }
    if (errBox) { errBox.style.display = 'none'; errBox.textContent = ''; }
    if (successBox) { successBox.style.display = 'none'; successBox.textContent = ''; }
    const uIn = document.getElementById('forgot-username');
    if (uIn) uIn.value = '';
    const pIn = document.getElementById('forgot-pin');
    if (pIn) pIn.value = '';
    const passIn = document.getElementById('forgot-new-password');
    if (passIn) passIn.value = '';
    const cIn = document.getElementById('forgot-trusted-contact');
    if (cIn) cIn.value = '';
    const tCode = document.getElementById('forgot-temp-code');
    if (tCode) tCode.value = '';
    const tPass = document.getElementById('forgot-temp-new-password');
    if (tPass) tPass.value = '';
    const tPin = document.getElementById('forgot-temp-new-pin');
    if (tPin) tPin.value = '';
  }

  function showForgotStep2B() {
    const step2a = document.getElementById('forgot-step-2a');
    const step2b = document.getElementById('forgot-step-2b');
    const noContactsWarn = document.getElementById('forgot-no-contacts-warning');
    const reqAction = document.getElementById('forgot-req-action');
    const back2aWrap = document.getElementById('forgot-back-step2a-wrap');
    const errBox = document.getElementById('forgot-error');
    if (errBox) { errBox.style.display = 'none'; errBox.textContent = ''; }
    if (step2a) step2a.style.display = 'none';
    if (step2b) step2b.style.display = 'block';
    if (noContactsWarn) {
      noContactsWarn.style.display = forgotContactsCount === 0 ? 'block' : 'none';
    }
    if (reqAction) {
      reqAction.style.display = forgotContactsCount === 0 ? 'none' : 'block';
    }
    if (back2aWrap) {
      back2aWrap.style.display = forgotHasSelfRecovery ? 'block' : 'none';
    }
  }

  if (linkForgot) {
    linkForgot.addEventListener('click', (e) => {
      e.preventDefault();
      resetForgotModal();
      hideModals();
      showModal('forgot-password-modal');
    });
  }
  if (btnForgotBack) {
    btnForgotBack.addEventListener('click', () => {
      resetForgotModal();
      hideModals();
      showModal('login-modal');
    });
  }
  if (btnCloseForgot) {
    btnCloseForgot.addEventListener('click', () => {
      resetForgotModal();
      hideModals();
      showModal('login-modal');
    });
  }

  // Step 1: Check Username
  const formForgotStep1 = document.getElementById('form-forgot-step-1');
  if (formForgotStep1) {
    formForgotStep1.addEventListener('submit', async (e) => {
      e.preventDefault();
      const usernameInput = document.getElementById('forgot-username');
      const errBox = document.getElementById('forgot-error');
      const username = usernameInput ? usernameInput.value.trim() : '';
      if (!username) return;

      errBox.style.display = 'none';
      errBox.textContent = '';

      try {
        const res = await fetch('/api/auth/forgot-check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Erreur lors de la vérification');

        forgotTargetUsername = data.username;
        forgotHasSelfRecovery = Boolean(data.hasRecoveryPin || data.hasBackupKey);
        forgotContactsCount = Number(data.contactsCount || 0);
        document.getElementById('forgot-step-1').style.display = 'none';

        if (forgotHasSelfRecovery) {
          document.getElementById('forgot-step-2a').style.display = 'block';
          document.getElementById('forgot-step-2b').style.display = 'none';
        } else {
          showForgotStep2B();
        }
      } catch (err) {
        errBox.textContent = err.message;
        errBox.style.display = 'block';
      }
    });
  }

  // Step 2A: Reset with PIN or Backup Key
  const formForgotPin = document.getElementById('form-forgot-pin');
  if (formForgotPin) {
    formForgotPin.addEventListener('submit', async (e) => {
      e.preventDefault();
      const pin = document.getElementById('forgot-pin').value.trim();
      const newPassword = document.getElementById('forgot-new-password').value;
      const errBox = document.getElementById('forgot-error');
      const successBox = document.getElementById('forgot-success');
      errBox.style.display = 'none';
      successBox.style.display = 'none';

      if (!newPassword || newPassword.length < 8) {
        errBox.textContent = 'Le nouveau mot de passe doit contenir au moins 8 caractères.';
        errBox.style.display = 'block';
        return;
      }

      try {
        const res = await fetch('/api/auth/reset-with-pin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: forgotTargetUsername, pin, newPassword })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Code PIN ou Clé de secours invalide');

        successBox.textContent = data.message;
        successBox.style.display = 'block';
        formForgotPin.style.display = 'none';

        setTimeout(() => {
          const uname = forgotTargetUsername;
          resetForgotModal();
          hideModals();
          const loginUser = document.getElementById('login-username');
          if (loginUser) loginUser.value = uname;
          showModal('login-modal');
        }, 1600);
      } catch (err) {
        errBox.textContent = err.message;
        errBox.style.display = 'block';
      }
    });
  }

  // Switch between 2A and 2B
  const btnSwitchTemp = document.getElementById('btn-forgot-switch-temp');
  if (btnSwitchTemp) {
    btnSwitchTemp.addEventListener('click', () => {
      showForgotStep2B();
    });
  }
  const btnBackStep2a = document.getElementById('btn-forgot-back-step2a');
  if (btnBackStep2a) {
    btnBackStep2a.addEventListener('click', () => {
      const errBox = document.getElementById('forgot-error');
      if (errBox) { errBox.style.display = 'none'; errBox.textContent = ''; }
      document.getElementById('forgot-step-2b').style.display = 'none';
      document.getElementById('forgot-step-2a').style.display = 'block';
    });
  }

  // Step 2B: Send 6-digit Unlock Code to Trusted Contact on DigiCom
  const btnSendRequest = document.getElementById('btn-forgot-send-request');
  if (btnSendRequest) {
    btnSendRequest.addEventListener('click', async () => {
      const errBox = document.getElementById('forgot-error');
      const successBox = document.getElementById('forgot-success');
      const contactInput = document.getElementById('forgot-trusted-contact');
      const contactUsername = contactInput ? contactInput.value.trim().replace(/^@+/, '') : '';
      errBox.style.display = 'none';
      successBox.style.display = 'none';

      if (!contactUsername) {
        errBox.textContent = 'Veuillez saisir le @pseudo d\'un ami avec qui vous êtes déjà en contact sur DigiCom.';
        errBox.style.display = 'block';
        return;
      }

      try {
        btnSendRequest.disabled = true;
        btnSendRequest.textContent = 'Envoi en cours...';
        const res = await fetch('/api/auth/request-trusted-code', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: forgotTargetUsername, contactUsername })
        });
        const data = await res.json();
        if (!res.ok) {
          btnSendRequest.disabled = false;
          btnSendRequest.textContent = 'Envoyer le code à mon contact';
          throw new Error(data.error || 'Erreur lors de l\'envoi du code');
        }

        successBox.textContent = data.message;
        successBox.style.display = 'block';
        btnSendRequest.innerHTML = `<span style="display:inline-flex;align-items:center;gap:0.35rem;">${SVG_ICON_CHECK}<span>Code envoyé à @${escapeHtml(contactUsername)}</span></span>`;
        setTimeout(() => {
          if (btnSendRequest) {
            btnSendRequest.disabled = false;
            btnSendRequest.textContent = 'Renvoyer un code';
          }
        }, 20000);
      } catch (err) {
        errBox.textContent = err.message;
        errBox.style.display = 'block';
      }
    });
  }

  // Step 2B: Reset with 6-digit Trusted Contact Code
  const formForgotTempCode = document.getElementById('form-forgot-temp-code');
  if (formForgotTempCode) {
    formForgotTempCode.addEventListener('submit', async (e) => {
      e.preventDefault();
      const tempCode = document.getElementById('forgot-temp-code').value.trim();
      const newPassword = document.getElementById('forgot-temp-new-password').value;
      const newPin = document.getElementById('forgot-temp-new-pin').value.trim();
      const errBox = document.getElementById('forgot-error');
      const successBox = document.getElementById('forgot-success');
      errBox.style.display = 'none';
      successBox.style.display = 'none';

      if (!newPassword || newPassword.length < 8) {
        errBox.textContent = 'Le nouveau mot de passe doit contenir au moins 8 caractères.';
        errBox.style.display = 'block';
        return;
      }
      if (!/^[0-9]{4,8}$/.test(newPin)) {
        errBox.textContent = 'Le nouveau code PIN doit comporter entre 4 et 8 chiffres.';
        errBox.style.display = 'block';
        return;
      }

      try {
        const res = await fetch('/api/auth/reset-with-temp-code', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: forgotTargetUsername, tempCode, newPassword, newPin })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Code invalide ou expiré');

        const uname = forgotTargetUsername;
        const newBackupKey = data.backupKey;
        resetForgotModal();
        hideModals();

        const goToLogin = () => {
          const loginUser = document.getElementById('login-username');
          if (loginUser) loginUser.value = uname;
          showModal('login-modal');
          if (typeof window.showToast === 'function') {
            window.showToast('Compte débloqué avec succès ! Connectez-vous.', 'success');
          }
        };

        if (newBackupKey) {
          showBackupKeyModal(newBackupKey, uname, goToLogin, data.backupKeyDownloadToken || '');
        } else {
          goToLogin();
        }
      } catch (err) {
        errBox.textContent = err.message;
        errBox.style.display = 'block';
      }
    });
  }

  // ==========================================
  // PIN Setup Modal for Logged-In Users
  // ==========================================
  function openSetPinModal() {
    const errBox = document.getElementById('set-pin-error');
    const successBox = document.getElementById('set-pin-success');
    const passGroup = document.getElementById('set-pin-current-pass-group');
    if (errBox) { errBox.style.display = 'none'; errBox.textContent = ''; }
    if (successBox) { successBox.style.display = 'none'; successBox.textContent = ''; }

    const hasPin = state.user && (state.user.hasRecoveryPin || state.user.has_recovery_pin);
    if (passGroup) {
      passGroup.style.display = hasPin ? 'block' : 'none';
    }
    const currentPass = document.getElementById('set-pin-current-pass');
    if (currentPass) currentPass.value = '';
    const newPin = document.getElementById('set-pin-new');
    if (newPin) newPin.value = '';
    const confirmPin = document.getElementById('set-pin-confirm');
    if (confirmPin) confirmPin.value = '';

    showModal('set-pin-modal');
  }

  window.openSetPinModal = openSetPinModal;

  const btnBannerSetPin = document.getElementById('btn-banner-set-pin');
  if (btnBannerSetPin) {
    btnBannerSetPin.addEventListener('click', openSetPinModal);
  }

  const pinBanner = document.getElementById('pin-security-banner');
  if (pinBanner) {
    let startX = 0;
    let currentX = 0;
    pinBanner.addEventListener('touchstart', (e) => {
      startX = e.touches[0].clientX;
      currentX = startX;
    }, { passive: true });
    pinBanner.addEventListener('touchmove', (e) => {
      currentX = e.touches[0].clientX;
      const diffX = currentX - startX;
      if (Math.abs(diffX) > 10) {
        pinBanner.style.transform = `translateX(${diffX}px)`;
        pinBanner.style.opacity = `${Math.max(0, 1 - Math.abs(diffX) / 200)}`;
      }
    }, { passive: true });
    pinBanner.addEventListener('touchend', () => {
      const diffX = currentX - startX;
      if (Math.abs(diffX) > 80) {
        // Swiped away
        pinBanner.style.transition = 'transform 0.25s ease, opacity 0.25s ease';
        pinBanner.style.transform = diffX > 0 ? 'translateX(100%)' : 'translateX(-100%)';
        pinBanner.style.opacity = '0';
        setTimeout(() => {
          pinBanner.style.display = 'none';
          sessionStorage.setItem('pin_banner_dismissed', '1');
        }, 250);
      } else {
        // Reset position
        pinBanner.style.transition = 'transform 0.2s ease, opacity 0.2s ease';
        pinBanner.style.transform = '';
        pinBanner.style.opacity = '';
        setTimeout(() => { pinBanner.style.transition = ''; }, 200);
      }
    }, { passive: true });
  }

  const menuItemSetPin = document.getElementById('menu-item-set-pin');
  if (menuItemSetPin) {
    menuItemSetPin.addEventListener('click', () => {
      if (typeof window.closeChatMoreMenu === 'function') window.closeChatMoreMenu();
      openSetPinModal();
    });
  }

  // ==========================================
  // Push Notification Privacy (Mode Discret)
  // ==========================================
  async function openPushPrivacyModal() {
    const modal = document.getElementById('modal-push-privacy');
    if (modal) modal.style.display = 'flex';

    const toggle = document.getElementById('toggle-push-privacy');
    const preview = document.getElementById('push-privacy-preview');

    try {
      const res = await fetch('/api/user/push-privacy');
      if (res.ok) {
        const data = await res.json();
        const isDiscreet = Boolean(data.hidePushContent);
        if (toggle) toggle.checked = isDiscreet;
        if (preview) {
          preview.textContent = isDiscreet
            ? 'Mode Discret : DigiCom → "Nouveau message confidentiel reçu"'
            : 'Mode Standard : DigiCom → "Alex : Salut, es-tu disponible ?"';
        }
      }
    } catch (err) {
      console.error('[-] Error fetching push privacy settings:', err);
    }
  }

  window.openPushPrivacyModal = openPushPrivacyModal;

  const btnPushPrivacy = document.getElementById('btn-push-privacy');
  if (btnPushPrivacy) {
    btnPushPrivacy.addEventListener('click', openPushPrivacyModal);
  }

  const menuItemPushPrivacy = document.getElementById('menu-item-push-privacy');
  if (menuItemPushPrivacy) {
    menuItemPushPrivacy.addEventListener('click', () => {
      if (typeof window.closeChatMoreMenu === 'function') window.closeChatMoreMenu();
      openPushPrivacyModal();
    });
  }

  const btnClosePushPrivacy = document.getElementById('btn-close-push-privacy-modal');
  if (btnClosePushPrivacy) {
    btnClosePushPrivacy.addEventListener('click', () => {
      hideModal('modal-push-privacy');
    });
  }

  const togglePushPrivacy = document.getElementById('toggle-push-privacy');
  if (togglePushPrivacy) {
    togglePushPrivacy.addEventListener('change', async (e) => {
      const isChecked = e.target.checked;
      const preview = document.getElementById('push-privacy-preview');
      if (preview) {
        preview.textContent = isChecked
          ? 'Mode Discret : DigiCom → "Nouveau message confidentiel reçu"'
          : 'Mode Standard : DigiCom → "Alex : Salut, es-tu disponible ?"';
      }

      try {
        const res = await fetch('/api/user/push-privacy', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hidePushContent: isChecked })
        });
        if (res.ok) {
          if (typeof showToast === 'function') {
            showToast(isChecked
              ? 'Mode discret activé (contenu masqué sur l\'écran verrouillé)'
              : 'Mode standard rétabli (aperçu affiché)',
              'success'
            );
          }
        } else {
          if (typeof showToast === 'function') showToast('Erreur lors de la sauvegarde.', 'error');
        }
      } catch (err) {
        console.error('[-] Error updating push privacy:', err);
        if (typeof showToast === 'function') showToast('Erreur réseau.', 'error');
      }
    });
  }

  const btnCloseSetPin = document.getElementById('btn-close-set-pin-modal');
  if (btnCloseSetPin) {
    btnCloseSetPin.addEventListener('click', () => {
      hideModal('set-pin-modal');
    });
  }

  const btnCloseMessageReaders = document.getElementById('btn-close-message-readers-modal');
  if (btnCloseMessageReaders) {
    btnCloseMessageReaders.addEventListener('click', () => {
      hideModal('modal-message-readers');
    });
  }

  const modalMessageReaders = document.getElementById('modal-message-readers');
  if (modalMessageReaders) {
    modalMessageReaders.addEventListener('click', (e) => {
      if (e.target === modalMessageReaders) {
        hideModal('modal-message-readers');
      }
    });
  }

  const formSetPin = document.getElementById('set-pin-form');
  if (formSetPin) {
    formSetPin.addEventListener('submit', async (e) => {
      e.preventDefault();
      const currentPassword = document.getElementById('set-pin-current-pass')?.value || '';
      const pin = document.getElementById('set-pin-new')?.value.trim();
      const confirm = document.getElementById('set-pin-confirm')?.value.trim();
      const errBox = document.getElementById('set-pin-error');
      const successBox = document.getElementById('set-pin-success');
      errBox.style.display = 'none';
      successBox.style.display = 'none';

      if (pin !== confirm) {
        errBox.textContent = 'Les deux codes PIN ne correspondent pas.';
        errBox.style.display = 'block';
        return;
      }
      if (!/^[0-9]{4,8}$/.test(pin)) {
        errBox.textContent = 'Le code PIN doit comporter entre 4 et 8 chiffres.';
        errBox.style.display = 'block';
        return;
      }

      try {
        const res = await authFetch('/api/auth/set-pin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin, currentPassword })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Erreur lors de l\'enregistrement du PIN');

        if (state.user) {
          state.user.hasRecoveryPin = true;
          state.user.has_recovery_pin = 1;
          state.user.hasBackupKey = true;
          localStorage.setItem('digicom_user', JSON.stringify(state.user));
        }

        const banner = document.getElementById('pin-security-banner');
        if (banner) banner.style.display = 'none';

        hideModal('set-pin-modal');
        if (data.backupKey) {
          showBackupKeyModal(data.backupKey, state.user ? state.user.username : '', null, data.backupKeyDownloadToken || '');
        } else if (typeof window.showToast === 'function') {
          window.showToast(data.message || 'Code PIN enregistré avec succès !', 'success');
        }
      } catch (err) {
        errBox.textContent = err.message;
        errBox.style.display = 'block';
      }
    });
  }

  // Universal Password Visibility Toggle (Eye Icon)
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.password-toggle-btn');
    if (!btn) return;
    e.preventDefault();
    const targetId = btn.dataset.target;
    if (!targetId) return;
    const input = document.getElementById(targetId);
    if (!input) return;

    const isPassword = input.type === 'password';
    input.type = isPassword ? 'text' : 'password';
    btn.setAttribute('aria-label', isPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe');
    btn.setAttribute('title', isPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe');

    const eyeShow = btn.querySelector('.eye-icon-show');
    const eyeHide = btn.querySelector('.eye-icon-hide');
    if (eyeShow && eyeHide) {
      eyeShow.style.display = isPassword ? 'none' : 'inline-block';
      eyeHide.style.display = isPassword ? 'inline-block' : 'none';
    }
  });

  // Register form
  const registerForm = document.getElementById('register-form');
  if (registerForm) {
    const inputPass = document.getElementById('register-password');
    const inputUser = document.getElementById('register-username');
    if (inputUser) {
      inputUser.addEventListener('input', () => {
        if (inputUser.value.startsWith('@')) {
          inputUser.value = inputUser.value.replace(/^@+/, '');
        }
      });
    }

    registerForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const displayName = document.getElementById('register-displayname').value.trim();
      const rawUsername = document.getElementById('register-username').value.trim();
      const password = document.getElementById('register-password').value;
      const recoveryPin = document.getElementById('register-pin')?.value.trim() || undefined;
      const errBox = document.getElementById('register-error');
      const submitBtn = registerForm.querySelector('button[type="submit"]');

      if (errBox) errBox.style.display = 'none';

      const username = rawUsername.replace(/^@+/, '').trim();
      if (!username || username.length < 3) {
        if (errBox) {
          errBox.textContent = 'Votre identifiant doit contenir au moins 3 caractères (ex: john).';
          errBox.style.display = 'block';
        }
        return;
      }

      if (!password || password.length < 8) {
        if (errBox) {
          errBox.textContent = 'Le mot de passe doit comporter au moins 8 caractères.';
          errBox.style.display = 'block';
        }
        return;
      }

      if (!recoveryPin || !/^[0-9]{4,8}$/.test(recoveryPin)) {
        if (errBox) {
          errBox.textContent = 'Veuillez définir un Code PIN de secours obligatoire (4 à 8 chiffres).';
          errBox.style.display = 'block';
        }
        return;
      }

      const pendingInvite = localStorage.getItem('digicom_pending_invite') || new URLSearchParams(window.location.search).get('invite');

      try {
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = 'Création en cours...';
        }
        const res = await fetch('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, displayName, password, inviteUsername: pendingInvite, recoveryPin })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Erreur lors de l\'inscription');

        // Keep pendingInvite in localStorage until checkAndProcessPendingInvite() inside initAppInterface()
        // selects the newly linked contact and cleans both localStorage and ?invite= from URL.
        if (pendingInvite) {
          localStorage.setItem('digicom_pending_invite', pendingInvite);
          sessionStorage.setItem('digicom_invite_handled_on_register', '1');
        }

        state.user = data.user;
        state.contacts = [];
        state.salons = [];
        state.directMessages = {};
        state.activeContact = null;
        state.activeSalon = null;
        state.supportMessages = {};
        state.activeSupportSession = null;
        state.pinned = new Set();
        state.archived = new Set();
        if (data.token) {
          localStorage.setItem('digicom_token', data.token);
        }
        localStorage.setItem('digicom_user', JSON.stringify(data.user));

        if (window.digiStore) {
          try { await window.digiStore.clearAllStores(); } catch (e) { }
        }

        hideModals();
        initAppInterface();
        if (data.backupKey) {
          showBackupKeyModal(data.backupKey, data.user ? data.user.username : username, null, data.backupKeyDownloadToken || '');
        }
      } catch (err) {
        if (errBox) {
          const isNetworkError = err && (err.message === 'Failed to fetch' || err.name === 'TypeError');
          errBox.textContent = isNetworkError
            ? 'Connexion au serveur momentanément impossible. Vérifiez votre connexion internet ou réessayez dans quelques secondes.'
            : (err.message || 'Erreur lors de l\'inscription');
          errBox.style.display = 'block';
        }
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Créer mon compte';
        }
      }
    });
  }

  // Add Contact Modal & Sovereign Connection Handlers
  const btnAddContact = document.getElementById('btn-add-contact');
  const btnCloseAddContactModal = document.getElementById('btn-close-add-contact-modal');
  const addContactModal = document.getElementById('add-contact-modal');
  const btnCopyMyUsername = document.getElementById('btn-copy-my-username');
  const btnCopyInviteLink = document.getElementById('btn-copy-invite-link');
  const btnShareInviteLink = document.getElementById('btn-share-invite-link');
  const formExactSearch = document.getElementById('form-exact-contact-search');

  window.openAddContactModal = function () {
    showModal('add-contact-modal');
    switchAddContactModalTab('qr');
    loadPendingContactRequests();
  };

  const btnFabAddContact = document.getElementById('btn-fab-add-contact');
  if (btnFabAddContact) {
    btnFabAddContact.addEventListener('click', window.openAddContactModal);
  }

  if (btnAddContact && addContactModal) {
    btnAddContact.addEventListener('click', window.openAddContactModal);
  }

  const sidebarBtnAddContact = document.getElementById('sidebar-menu-item-contacts');
  if (sidebarBtnAddContact && addContactModal) {
    sidebarBtnAddContact.addEventListener('click', () => {
      showModal('add-contact-modal');
      switchAddContactModalTab('qr');
      loadPendingContactRequests();
      if (typeof window.closeSidebarMoreMenu === 'function') window.closeSidebarMoreMenu();
    });
  }

  if (btnCloseAddContactModal && addContactModal) {
    btnCloseAddContactModal.addEventListener('click', () => {
      hideModal('add-contact-modal');
    });
  }

  // Modal Tabs Switching
  document.querySelectorAll('.modal-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tab = btn.getAttribute('data-tab');
      if (tab) switchAddContactModalTab(tab);
    });
  });

  if (formExactSearch) {
    formExactSearch.addEventListener('submit', handleExactContactSearch);
  }

  if (btnCopyMyUsername) {
    btnCopyMyUsername.addEventListener('click', () => {
      if (state.user && state.user.username && navigator.clipboard) {
        navigator.clipboard.writeText(`@${state.user.username}`);
        const origText = btnCopyMyUsername.innerHTML;
        btnCopyMyUsername.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: middle;"><polyline points="20 6 9 17 4 12"></polyline></svg>Copié !';
        btnCopyMyUsername.style.background = 'var(--emerald-light)';
        btnCopyMyUsername.style.color = '#000';
        setTimeout(() => {
          btnCopyMyUsername.innerHTML = origText;
          btnCopyMyUsername.style.background = '';
          btnCopyMyUsername.style.color = '';
        }, 2000);
      }
    });
  }

  if (btnCopyInviteLink) {
    btnCopyInviteLink.addEventListener('click', () => {
      if (state.user && state.user.username && navigator.clipboard) {
        const inviteUrl = getMyInviteUrl();
        navigator.clipboard.writeText(inviteUrl);
        const origText = btnCopyInviteLink.innerHTML;
        btnCopyInviteLink.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: middle;"><polyline points="20 6 9 17 4 12"></polyline></svg>Lien copié !';
        btnCopyInviteLink.style.background = 'var(--emerald-light)';
        btnCopyInviteLink.style.color = '#000';
        setTimeout(() => {
          btnCopyInviteLink.innerHTML = origText;
          btnCopyInviteLink.style.background = '';
          btnCopyInviteLink.style.color = '';
        }, 2000);
      }
    });
  }

  if (btnShareInviteLink) {
    btnShareInviteLink.addEventListener('click', async () => {
      if (!state.user || !state.user.username) return;
      const inviteUrl = getMyInviteUrl();
      const shareData = {
        title: 'Rejoindre sur DigiCom',
        text: `Rejoignez-moi sur DigiCom (@${state.user.username}) pour discuter directement ensemble :`,
        url: inviteUrl
      };

      if (navigator.share) {
        try {
          await navigator.share(shareData);
          return;
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
      }

      if (navigator.clipboard) {
        await navigator.clipboard.writeText(inviteUrl).catch(() => { });
        const origText = btnShareInviteLink.innerHTML;
        btnShareInviteLink.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: middle;"><polyline points="20 6 9 17 4 12"></polyline></svg>Lien copié !';
        setTimeout(() => {
          btnShareInviteLink.innerHTML = origText;
        }, 2000);
      }
    });
  }

  // Create Salon Modal Handlers
  const btnOpenCreateSalon = document.getElementById('btn-open-create-salon-modal');
  const btnCloseCreateSalon = document.getElementById('btn-close-create-salon-modal');
  const btnCancelCreateSalon = document.getElementById('btn-cancel-create-salon');
  const createSalonForm = document.getElementById('create-salon-form');

  if (btnOpenCreateSalon) {
    btnOpenCreateSalon.addEventListener('click', () => {
      showModal('create-salon-modal');
      renderSalonMembersChecklist();
    });
  }

  const btnFooterCreateSalon = document.getElementById('btn-footer-create-salon');
  if (btnFooterCreateSalon) {
    btnFooterCreateSalon.addEventListener('click', () => {
      showModal('create-salon-modal');
      renderSalonMembersChecklist();
    });
  }
  if (btnCloseCreateSalon) {
    btnCloseCreateSalon.addEventListener('click', () => hideModal('create-salon-modal'));
  }
  if (btnCancelCreateSalon) {
    btnCancelCreateSalon.addEventListener('click', () => hideModal('create-salon-modal'));
  }

  if (createSalonForm) {
    createSalonForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = document.getElementById('salon-name-input').value.trim();
      const description = document.getElementById('salon-desc-input').value.trim();
      const errBox = document.getElementById('create-salon-error');
      if (errBox) errBox.style.display = 'none';

      const selectedCheckboxes = document.querySelectorAll('.salon-member-checkbox:checked');
      const memberIds = Array.from(selectedCheckboxes).map(cb => cb.value);

      if (!name) return;

      try {
        const res = await authFetch('/api/salons/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, description, memberIds })
        });
        const data = await res.json();
        if (!res.ok) {
          if (errBox) {
            errBox.textContent = data.error || 'Erreur lors de la création du Salon';
            errBox.style.display = 'block';
          }
          return;
        }

        hideModal('create-salon-modal');
        document.getElementById('salon-name-input').value = '';
        document.getElementById('salon-desc-input').value = '';
        await loadSalons();
        if (data.salon) {
          selectSalon(data.salon);
        }
      } catch (err) {
        if (errBox) {
          errBox.textContent = 'Erreur de connexion au serveur';
          errBox.style.display = 'block';
        }
      }
    });
  }

  if (btnCloseAddContactModal && addContactModal) {
    btnCloseAddContactModal.addEventListener('click', () => {
      addContactModal.style.display = 'none';
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.target && e.target.classList && e.target.classList.contains('single-line-textarea') && e.key === 'Enter') {
      e.preventDefault();
    }
  });


  // Admin user creation form
  const addUserForm = document.getElementById('add-user-form');
  if (addUserForm) {
    addUserForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = document.getElementById('new-username').value.trim();
      const displayName = document.getElementById('new-displayname').value.trim();
      const password = document.getElementById('new-password').value;
      const role = document.getElementById('new-role').value;
      const errBox = document.getElementById('add-user-error');

      try {
        const res = await fetch('/api/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, displayName, password, role })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Erreur d\'ajout');

        alert(`Utilisateur ${displayName || username} créé avec succès !`);
        addUserForm.reset();
        document.getElementById('admin-modal').style.display = 'none';
        loadContacts();
        loadAdminUsers();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.style.display = 'block';
      }
    });
  }

  const btnAdmin = document.getElementById('btn-admin-manage');
  if (btnAdmin) {
    btnAdmin.addEventListener('click', () => {
      document.getElementById('admin-modal').style.display = 'flex';
      loadAdminUsers();
    });
  }

  const sidebarBtnAdmin = document.getElementById('sidebar-menu-item-admin-manage');
  if (sidebarBtnAdmin) {
    sidebarBtnAdmin.addEventListener('click', () => {
      const adminModal = document.getElementById('admin-modal');
      if (adminModal) adminModal.style.display = 'flex';
      loadAdminUsers();
      if (typeof window.closeSidebarMoreMenu === 'function') window.closeSidebarMoreMenu();
    });
  }

  const btnChatAdmin = document.getElementById('btn-chat-admin-manage');
  if (btnChatAdmin) {
    btnChatAdmin.addEventListener('click', () => {
      document.getElementById('admin-modal').style.display = 'flex';
      loadAdminUsers();
    });
  }

  const openSuperAdminDashboard = () => {
    if (window.AdminDashboard) {
      window.AdminDashboard.open();
    } else {
      const script = document.createElement('script');
      script.src = '/js/admin-dashboard.min.js?v=' + DIGICOM_ASSET_VERSION;
      script.onload = () => {
        if (window.AdminDashboard) window.AdminDashboard.open();
      };
      document.body.appendChild(script);
    }
  };

  const btnSuperAdmin = document.getElementById('btn-superadmin-dashboard');
  if (btnSuperAdmin) {
    btnSuperAdmin.addEventListener('click', openSuperAdminDashboard);
  }

  const sidebarMenuSuperadmin = document.getElementById('sidebar-menu-item-superadmin');
  if (sidebarMenuSuperadmin) {
    sidebarMenuSuperadmin.addEventListener('click', () => {
      const moreMenu = document.getElementById('sidebar-more-dropdown-menu');
      if (moreMenu) moreMenu.style.display = 'none';
      openSuperAdminDashboard();
    });
  }

  const btnCloseAdmin = document.getElementById('btn-close-admin-modal');
  if (btnCloseAdmin) {
    btnCloseAdmin.addEventListener('click', () => {
      document.getElementById('admin-modal').style.display = 'none';
    });
  }

  // Logout
  const logoutBtn = document.getElementById('btn-logout');
  window.performSeamlessLogoutReset = function () {
    try {
      if (state.socket) {
        state.socket.disconnect();
        state.socket = null;
      }
    } catch (e) { }

    try {
      const keysToRemove = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('digicom_')) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach(k => localStorage.removeItem(k));
    } catch (e) { }
    try { sessionStorage.clear(); } catch (e) { }

    state.user = null;
    state.contacts = [];
    state.salons = [];
    state.activeContact = null;
    state.activeSalon = null;
    state.activeSupportSession = null;
    isAppInitialized = false;

    ['all-list', 'contacts-list', 'salons-list', 'archived-list', 'support-list', 'messages-container'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.innerHTML = '';
    });

    const mainChat = document.getElementById('main-chat');
    if (mainChat) mainChat.classList.remove('mobile-active');
    document.documentElement.classList.remove('mobile-chat-open');

    if (typeof hideModals === 'function') hideModals();
    if (typeof showModal === 'function') showModal('login-modal');
  };

  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      if (typeof dismissPushNotificationForChat === 'function') {
        dismissPushNotificationForChat({ all: true });
      }
      try {
        if (window.digiPushClient) {
          await window.digiPushClient.unsubscribeUser().catch(() => { });
        }
      } catch (e) { }
      try {
        if (window.digiStore) {
          await window.digiStore.clearAllStores().catch(() => { });
        }
      } catch (e) { }
      try {
        await authFetch('/api/logout', { method: 'POST' });
      } catch (e) { }

      window.performSeamlessLogoutReset();
    });
  }

  // Chat options dropdown menu listeners
  const btnChatMoreMenu = document.getElementById('btn-chat-more-menu');
  if (btnChatMoreMenu) {
    btnChatMoreMenu.onclick = (e) => {
      if (window.toggleChatMoreMenu) window.toggleChatMoreMenu(e);
    };
    btnChatMoreMenu.ontouchend = (e) => {
      e.preventDefault();
      if (window.toggleChatMoreMenu) window.toggleChatMoreMenu(e);
    };
  }



  const menuItemFiles = document.getElementById('menu-item-files');
  if (menuItemFiles) {
    menuItemFiles.addEventListener('click', () => {
      if (typeof openSalonFilesDrawer === 'function') openSalonFilesDrawer();
      else if (window.openSalonFilesDrawer) window.openSalonFilesDrawer();
      if (window.closeChatMoreMenu) window.closeChatMoreMenu();
    });
  }

  const menuItemMembers = document.getElementById('menu-item-members');
  if (menuItemMembers) {
    menuItemMembers.addEventListener('click', () => {
      if (state.activeSalon) {
        if (typeof openSalonInfoModal === 'function') openSalonInfoModal(state.activeSalon.id);
        else if (window.openSalonInfoModal) window.openSalonInfoModal(state.activeSalon.id);
      }
      if (window.closeChatMoreMenu) window.closeChatMoreMenu();
    });
  }

  const menuItemSuperadmin = document.getElementById('menu-item-superadmin');
  if (menuItemSuperadmin) {
    menuItemSuperadmin.addEventListener('click', () => {
      openSuperAdminDashboard();
      if (window.closeChatMoreMenu) window.closeChatMoreMenu();
    });
  }

  const menuItemRefresh = document.getElementById('menu-item-refresh');
  if (menuItemRefresh) {
    menuItemRefresh.addEventListener('click', () => {
      if (typeof window.refreshActiveChat === 'function') window.refreshActiveChat();
      if (window.closeChatMoreMenu) window.closeChatMoreMenu();
    });
  }

  const menuItemAdmin = document.getElementById('menu-item-admin');
  if (menuItemAdmin) {
    menuItemAdmin.addEventListener('click', () => {
      const adminModal = document.getElementById('admin-modal');
      if (adminModal) adminModal.style.display = 'flex';
      if (typeof loadAdminUsers === 'function') loadAdminUsers();
      else if (window.loadAdminUsers) window.loadAdminUsers();
      if (window.closeChatMoreMenu) window.closeChatMoreMenu();
    });
  }

  const menuItemSalonTasks = document.getElementById('menu-item-salon-tasks');
  if (menuItemSalonTasks) {
    menuItemSalonTasks.addEventListener('click', () => {
      if (state.activeSalon) {
        if (typeof openSalonTasksModal === 'function') openSalonTasksModal(state.activeSalon.id);
        else if (window.openSalonTasksModal) window.openSalonTasksModal(state.activeSalon.id);
      }
      if (window.closeChatMoreMenu) window.closeChatMoreMenu();
    });
  }

  const menuItemSalonBroadcast = document.getElementById('menu-item-salon-broadcast');
  if (menuItemSalonBroadcast) {
    menuItemSalonBroadcast.addEventListener('click', () => {
      if (state.activeSalon) {
        if (typeof toggleSalonBroadcastMode === 'function') toggleSalonBroadcastMode(state.activeSalon.id);
        else if (window.toggleSalonBroadcastMode) window.toggleSalonBroadcastMode(state.activeSalon.id);
      }
      if (window.closeChatMoreMenu) window.closeChatMoreMenu();
    });
  }

  const menuItemSalonSearch = document.getElementById('menu-item-salon-search');
  if (menuItemSalonSearch) {
    menuItemSalonSearch.addEventListener('click', () => {
      if (state.activeSalon) {
        if (typeof openSalonSearchModal === 'function') openSalonSearchModal(state.activeSalon.id);
        else if (window.openSalonSearchModal) window.openSalonSearchModal(state.activeSalon.id);
      }
      if (window.closeChatMoreMenu) window.closeChatMoreMenu();
    });
  }

  const menuItemSalonDecisions = document.getElementById('menu-item-salon-decisions');
  if (menuItemSalonDecisions) {
    menuItemSalonDecisions.addEventListener('click', () => {
      if (state.activeSalon) {
        if (typeof openSalonDecisionsModal === 'function') openSalonDecisionsModal(state.activeSalon.id);
        else if (window.openSalonDecisionsModal) window.openSalonDecisionsModal(state.activeSalon.id);
      }
      if (window.closeChatMoreMenu) window.closeChatMoreMenu();
    });
  }

  const menuItemSalonCaisse = document.getElementById('menu-item-salon-caisse');
  if (menuItemSalonCaisse) {
    menuItemSalonCaisse.addEventListener('click', () => {
      if (state.activeSalon) {
        if (typeof openSalonCaisseModal === 'function') openSalonCaisseModal(state.activeSalon.id);
        else if (window.openSalonCaisseModal) window.openSalonCaisseModal(state.activeSalon.id);
      }
      if (window.closeChatMoreMenu) window.closeChatMoreMenu();
    });
  }
}

// ---------------- CLIENT-SIDE IMAGE COMPRESSION ----------------
async function compressImage(file, maxDimension = 1600, quality = 0.82) {
  return new Promise((resolve) => {
    if (!file.type.startsWith('image/') || file.type === 'image/gif' || file.type === 'image/svg+xml') {
      return resolve(file);
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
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

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);

        canvas.toBlob((blob) => {
          if (!blob) return resolve(file);
          const compressedName = file.name.replace(/\.[^/.]+$/, "") + ".webp";
          const compressedFile = new File([blob], compressedName, {
            type: 'image/webp',
            lastModified: Date.now()
          });
          console.log(`[+] Image compressed: ${(file.size / 1024).toFixed(0)} KB -> ${(compressedFile.size / 1024).toFixed(0)} KB`);
          resolve(compressedFile);
        }, 'image/webp', quality);
      };
      img.onerror = () => resolve(file);
      img.src = e.target.result;
    };
    reader.onerror = () => resolve(file);
    reader.readAsDataURL(file);
  });
}

// ---------------- CLIENT-SIDE VIDEO COMPRESSION ----------------
async function compressVideo(file) {
  return new Promise((resolve) => {
    if (!window.MediaRecorder || file.size <= 100 * 1024 * 1024) {
      return resolve(file);
    }

    console.log(`[*] Video size ${(file.size / (1024 * 1024)).toFixed(1)} MB exceeds 100 MB. Starting client-side compression...`);

    const video = document.createElement('video');
    video.src = URL.createObjectURL(file);
    video.muted = true;
    video.playsInline = true;

    video.onloadedmetadata = () => {
      let width = video.videoWidth || 1280;
      let height = video.videoHeight || 720;
      const targetMax = 1280;

      if (width > targetMax || height > targetMax) {
        if (width > height) {
          height = Math.round((height * targetMax) / width);
          width = targetMax;
        } else {
          width = Math.round((width * targetMax) / height);
          height = targetMax;
        }
      }

      width = width % 2 === 0 ? width : width - 1;
      height = height % 2 === 0 ? height : height - 1;

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      const stream = canvas.captureStream(30);

      let mimeType = 'video/webm;codecs=vp8,opus';
      if (!MediaRecorder.isTypeSupported(mimeType)) {
        mimeType = 'video/webm';
      }

      const recorder = new MediaRecorder(stream, {
        mimeType: mimeType,
        videoBitsPerSecond: 2200000 // ~2.2 Mbps
      });

      const chunks = [];
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };

      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: mimeType });
        const compressedName = file.name.replace(/\.[^/.]+$/, '') + '_compressed.webm';
        const compressedFile = new File([blob], compressedName, {
          type: 'video/webm',
          lastModified: Date.now()
        });
        console.log(`[+] Video compressed: ${(file.size / (1024 * 1024)).toFixed(1)} MB -> ${(compressedFile.size / (1024 * 1024)).toFixed(1)} MB`);
        URL.revokeObjectURL(video.src);
        resolve(compressedFile);
      };

      recorder.start(100);
      video.play();

      function drawFrame() {
        if (!video.paused && !video.ended) {
          ctx.drawImage(video, 0, 0, width, height);
          requestAnimationFrame(drawFrame);
        }
      }
      drawFrame();

      video.onended = () => {
        if (recorder.state === 'recording') recorder.stop();
      };

      setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop();
      }, (video.duration + 5) * 1000);
    };

    video.onerror = () => resolve(file);
  });
}

// ---------------- EMOJI & STICKER RENDERERS ----------------
const RECENT_EMOJIS_KEY = 'digicom_recent_emojis';
const MAX_RECENT_EMOJIS = 14;

function getRecentEmojis() {
  try {
    const raw = localStorage.getItem(RECENT_EMOJIS_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr;
    }
  } catch (e) {}
  return [];
}

function addRecentEmoji(emoji) {
  if (!emoji || typeof emoji !== 'string') return;
  try {
    let list = getRecentEmojis().filter(e => e !== emoji);
    list.unshift(emoji);
    if (list.length > MAX_RECENT_EMOJIS) {
      list = list.slice(0, MAX_RECENT_EMOJIS);
    }
    localStorage.setItem(RECENT_EMOJIS_KEY, JSON.stringify(list));
  } catch (e) {}
}

function renderEmojiTab() {
  const body = document.getElementById('emoji-picker-body');
  if (!body) return;
  body.innerHTML = '';

  const recents = getRecentEmojis();
  if (recents && recents.length > 0) {
    const title = document.createElement('div');
    title.className = 'emoji-category-title';
    title.textContent = 'Récents';
    body.appendChild(title);

    const grid = document.createElement('div');
    grid.className = 'emoji-grid';

    recents.forEach(emo => {
      const item = document.createElement('div');
      item.className = 'emoji-item';
      item.textContent = emo;
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        addRecentEmoji(emo);
        insertEmojiAtCursor(emo);
        const popover = document.getElementById('emoji-picker-popover');
        if (popover) popover.style.display = 'none';
        const btnEmoji = document.getElementById('btn-emoji');
        if (btnEmoji) btnEmoji.classList.remove('active');
      });
      grid.appendChild(item);
    });

    body.appendChild(grid);
  }

  EMOJI_CATEGORIES.forEach(cat => {
    const title = document.createElement('div');
    title.className = 'emoji-category-title';
    title.textContent = cat.name;
    body.appendChild(title);

    const grid = document.createElement('div');
    grid.className = 'emoji-grid';

    cat.emojis.forEach(emo => {
      const item = document.createElement('div');
      item.className = 'emoji-item';
      item.textContent = emo;
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        addRecentEmoji(emo);
        insertEmojiAtCursor(emo);
        const popover = document.getElementById('emoji-picker-popover');
        if (popover) popover.style.display = 'none';
        const btnEmoji = document.getElementById('btn-emoji');
        if (btnEmoji) btnEmoji.classList.remove('active');
      });
      grid.appendChild(item);
    });

    body.appendChild(grid);
  });
}

function renderStickerTab() {
  const body = document.getElementById('emoji-picker-body');
  if (!body) return;
  body.innerHTML = '';

  let selectedSticker = null;

  const confirmBar = document.createElement('div');
  confirmBar.className = 'sticker-confirm-bar';
  confirmBar.innerHTML = `
    <div class="sticker-confirm-left">
      <img src="" alt="" class="sticker-confirm-img">
      <span class="sticker-confirm-name"></span>
    </div>
    <div class="sticker-confirm-actions">
      <button type="button" class="sticker-confirm-cancel" title="Annuler">✕</button>
      <button type="button" class="sticker-confirm-send">Envoyer ➤</button>
    </div>
  `;

  const previewImg = confirmBar.querySelector('.sticker-confirm-img');
  const previewName = confirmBar.querySelector('.sticker-confirm-name');
  const btnCancel = confirmBar.querySelector('.sticker-confirm-cancel');
  const btnSend = confirmBar.querySelector('.sticker-confirm-send');

  function clearSelection() {
    selectedSticker = null;
    confirmBar.classList.remove('visible');
    body.querySelectorAll('.sticker-item.selected').forEach(el => el.classList.remove('selected'));
  }

  function commitSend() {
    if (!selectedSticker) return;
    if (selectedSticker.url) {
      sendMessage({ type: 'sticker', name: selectedSticker.name, url: selectedSticker.url });
    } else {
      sendMessage({ type: 'text', text: selectedSticker.name });
    }
    clearSelection();
    const popover = document.getElementById('emoji-picker-popover');
    if (popover) popover.style.display = 'none';
    const btnEmoji = document.getElementById('btn-emoji');
    if (btnEmoji) btnEmoji.classList.remove('active');
  }

  btnCancel.addEventListener('click', (e) => {
    e.stopPropagation();
    clearSelection();
  });

  btnSend.addEventListener('click', (e) => {
    e.stopPropagation();
    commitSend();
  });

  const grid = document.createElement('div');
  grid.className = 'sticker-grid';

  STICKERS.forEach(stk => {
    const item = document.createElement('div');
    item.className = 'sticker-item';
    const isObject = typeof stk === 'object' && stk !== null;
    const name = isObject ? (stk.name || 'Sticker') : String(stk);
    const url = isObject ? stk.url : '';

    item.title = name;
    if (url) {
      item.innerHTML = `<img src="${escapeHtml(url)}" alt="${escapeHtml(name)}" class="sticker-thumb" loading="lazy">`;
    } else {
      item.textContent = name;
    }

    item.addEventListener('click', (e) => {
      e.stopPropagation();
      // Second deliberate tap on the same selected sticker also sends it
      if (selectedSticker && selectedSticker.url === url && selectedSticker.name === name) {
        commitSend();
        return;
      }
      selectedSticker = { name, url };
      body.querySelectorAll('.sticker-item.selected').forEach(el => el.classList.remove('selected'));
      item.classList.add('selected');
      if (previewImg && url) previewImg.src = url;
      if (previewName) previewName.textContent = name;
      confirmBar.classList.add('visible');
    });

    grid.appendChild(item);
  });

  body.appendChild(confirmBar);
  body.appendChild(grid);
}

function insertEmojiAtCursor(emoji) {
  const input = document.getElementById('message-input');
  if (!input) return;

  const start = input.selectionStart !== undefined ? input.selectionStart : input.value.length;
  const end = input.selectionEnd !== undefined ? input.selectionEnd : input.value.length;
  const original = input.value;

  input.value = original.substring(0, start) + emoji + original.substring(end);
  input.selectionStart = input.selectionEnd = start + emoji.length;
  input.focus();

  // Auto resize textarea height and show send button
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 140) + 'px';
  const btnVoice = document.getElementById('btn-record-voice');
  const btnSend = document.getElementById('btn-send');
  if (btnVoice && btnSend) {
    btnVoice.style.display = 'none';
    btnSend.style.display = 'flex';
  }
  if (typeof window.saveActiveDraft === 'function') {
    window.saveActiveDraft();
  }
}

// ---------------- UPLOAD PROGRESS INDICATORS ----------------
function showUploadProgress(text = 'Envoi du fichier en cours...') {
  const banner = document.getElementById('upload-progress-banner');
  const textEl = document.getElementById('upload-progress-text');
  if (banner && textEl) {
    textEl.textContent = text;
    banner.style.display = 'flex';
  }
}

function updateUploadProgressText(text) {
  const textEl = document.getElementById('upload-progress-text');
  if (textEl) textEl.textContent = text;
}

function hideUploadProgress() {
  const banner = document.getElementById('upload-progress-banner');
  if (banner) banner.style.display = 'none';
}

// ---------------- MULTIPART FILE UPLOADER (With Client-Side Image Pre-Compression, WakeLock & XHR Progress) ----------------
function ensureUploadFileExtension(file) {
  if (!file || !file.name) return file;
  if (/\.[a-zA-Z0-9]{2,5}$/.test(file.name)) return file;
  const mime = String(file.type || '').toLowerCase().split(';')[0].trim();
  const mimeExtMap = {
    'video/mp4': '.mp4',
    'video/x-m4v': '.m4v',
    'video/3gpp': '.3gp',
    'video/quicktime': '.mov',
    'video/webm': '.webm',
    'video/x-matroska': '.mkv',
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'audio/webm': '.webm',
    'audio/ogg': '.ogg',
    'audio/mp4': '.m4a',
    'audio/x-m4a': '.m4a',
    'audio/aac': '.aac',
    'audio/mpeg': '.mp3',
    'audio/wav': '.wav',
    'application/pdf': '.pdf'
  };
  let ext = mimeExtMap[mime] || '';
  if (!ext) {
    if (mime.startsWith('video/')) ext = '.mp4';
    else if (mime.startsWith('image/')) ext = '.jpg';
    else if (mime.startsWith('audio/')) ext = '.m4a';
  }
  if (!ext) return file;
  try {
    return new File([file], `${file.name}${ext}`, { type: file.type, lastModified: file.lastModified || Date.now() });
  } catch (e) {
    return file;
  }
}

async function uploadFile(file, onProgress = null) {
  let fileToUpload = ensureUploadFileExtension(file);
  if (fileToUpload && fileToUpload.type && fileToUpload.type.startsWith('image/')) {
    try {
      fileToUpload = await compressImageForUpload(fileToUpload);
    } catch (e) {
      console.warn('[-] Client image compression error, sending original:', e);
    }
  }

  const isLargeUpload = Boolean(fileToUpload && fileToUpload.size > 1.5 * 1024 * 1024);
  let uploadWakeLock = null;
  if (isLargeUpload) {
    try {
      if ('wakeLock' in navigator && navigator.wakeLock.request) {
        uploadWakeLock = await navigator.wakeLock.request('screen');
      }
    } catch (e) { }
    const totalMB = (fileToUpload.size / (1024 * 1024)).toFixed(1);
    showUploadProgress(`Envoi du fichier (0% • 0.0 / ${totalMB} Mo)... Gardez l'application ouverte`);
  }

  const attemptXhrUpload = () => new Promise((resolve, reject) => {
    const formData = new FormData();
    formData.append('file', fileToUpload);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload', true);
    xhr.withCredentials = true;
    // Allow up to 12 minutes for large 25-60MB videos on slow mobile 3G/4G connections
    xhr.timeout = 12 * 60 * 1000;

    const token = (window.state && window.state.token) || (typeof localStorage !== 'undefined' ? localStorage.getItem('digicom_token') : null);
    if (token) {
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    }

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        const pct = Math.min(99, Math.round((evt.loaded / evt.total) * 100));
        if (typeof onProgress === 'function') {
          try { onProgress(pct, evt.loaded, evt.total); } catch (_) { }
        }
        if (isLargeUpload) {
          const sentMB = (evt.loaded / (1024 * 1024)).toFixed(1);
          const totalMB = (evt.total / (1024 * 1024)).toFixed(1);
          updateUploadProgressText(`Envoi en cours : ${pct}% (${sentMB} / ${totalMB} Mo)...`);
        }
      }
    };

    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch (parseErr) {
        if (xhr.status === 413) {
          return reject(new Error('Fichier trop volumineux (limite maximale : 60 Mo).'));
        }
        return reject(new Error(`Erreur serveur lors de l'envoi (code ${xhr.status}).`));
      }
      if (xhr.status >= 200 && xhr.status < 300 && data && data.url) {
        resolve(data);
      } else {
        reject(new Error(data.error || `Échec de l'envoi du fichier (${xhr.status})`));
      }
    };

    xhr.onerror = () => reject(new Error('Connexion réseau interrompue pendant l\'envoi du fichier.'));
    xhr.ontimeout = () => reject(new Error('Délai d\'envoi dépassé (connexion trop lente).'));
    xhr.send(formData);
  });

  try {
    try {
      return await attemptXhrUpload();
    } catch (firstErr) {
      // Automatic single retry on transient mobile network drop (only for network interruption, not 400 validation errors)
      if (/Connexion réseau interrompue/i.test(firstErr.message || '')) {
        await new Promise(r => setTimeout(r, 1200));
        return await attemptXhrUpload();
      }
      throw firstErr;
    }
  } finally {
    if (isLargeUpload) {
      hideUploadProgress();
    }
    if (uploadWakeLock) {
      try { uploadWakeLock.release(); } catch (e) { }
    }
  }
}

// ---------------- COMPRESSED OPUS/WEBM VOICE RECORDER (24 kbps Ultra-Lightweight) ----------------

let voiceWakeLock = null;

async function acquireVoiceWakeLock() {
  try {
    if ('wakeLock' in navigator && navigator.wakeLock.request) {
      voiceWakeLock = await navigator.wakeLock.request('screen');
      voiceWakeLock.addEventListener('release', () => {
        voiceWakeLock = null;
      });
    }
  } catch (err) {
    console.warn('[-] WakeLock request failed:', err);
  }
}

function releaseVoiceWakeLock() {
  if (voiceWakeLock) {
    try {
      voiceWakeLock.release();
    } catch (e) { }
    voiceWakeLock = null;
  }
}

let mediaRecorder = null;
let recordedAudioChunks = [];

function getSupportedAudioMimeType() {
  const types = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
    'audio/aac'
  ];
  for (const t of types) {
    if (window.MediaRecorder && typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(t)) {
      return t;
    }
  }
  return '';
}

const pendingNativeVoiceUploads = new Map();

window.onNativeVoiceUploadResult = function (reqId, success, url, durationSec, errorMsg) {
  const resolver = pendingNativeVoiceUploads.get(String(reqId));
  if (!resolver) return;
  pendingNativeVoiceUploads.delete(String(reqId));
  clearTimeout(resolver.timer);
  if (success && url) {
    resolver.resolve({ url: String(url), durationSec: Number(durationSec) || 1 });
  } else {
    resolver.reject(new Error(errorMsg || 'Échec de l\'envoi vocal natif.'));
  }
};

async function startVoiceRecording() {
  try {
    const canUseNativeVoice = Boolean(
      window.DigiComAndroid &&
      typeof window.DigiComAndroid.hasNativeVoiceRecorder === 'function' &&
      window.DigiComAndroid.hasNativeVoiceRecorder()
    );

    if (canUseNativeVoice) {
      const nativeStatus = String(window.DigiComAndroid.startNativeVoiceRecording() || '');
      if (nativeStatus === 'PERMISSION_REQUIRED') {
        window.onNativeVoiceMicPermission = function (granted) {
          window.onNativeVoiceMicPermission = null;
          if (granted) {
            startVoiceRecording();
          } else if (typeof window.showToast === 'function') {
            window.showToast('Veuillez autoriser le microphone pour envoyer une note vocale.', 'error');
          }
        };
        return;
      }

      if (nativeStatus === 'OK') {
        voiceRecorder.isNativeAndroid = true;
        voiceRecorder.stream = null;
        voiceRecorder.isRecording = true;
        voiceRecorder.startTime = Date.now();

        emitVoiceRecordingSignal(true);
        if (voiceRecorder.signalInterval) clearInterval(voiceRecorder.signalInterval);
        voiceRecorder.signalInterval = setInterval(() => {
          if (voiceRecorder.isRecording) {
            emitVoiceRecordingSignal(true);
          } else {
            clearInterval(voiceRecorder.signalInterval);
            voiceRecorder.signalInterval = null;
          }
        }, 1500);

        document.getElementById('normal-composer-pill').style.display = 'none';
        document.getElementById('voice-recording-panel').style.display = 'flex';

        const timerEl = document.getElementById('recording-timer');
        timerEl.textContent = '00:00';
        voiceRecorder.timerInterval = setInterval(() => {
          const elapsed = Math.floor((Date.now() - voiceRecorder.startTime) / 1000);
          const mins = String(Math.floor(elapsed / 60)).padStart(2, '0');
          const secs = String(elapsed % 60).padStart(2, '0');
          timerEl.textContent = `${mins}:${secs}`;
        }, 1000);
        return;
      }
      console.warn('[NativeVoice] Falling back to Web MediaRecorder:', nativeStatus);
    }

    voiceRecorder.isNativeAndroid = false;
    await acquireVoiceWakeLock();
    // Important on Android WebView / Samsung: DO NOT enable echoCancellation or autoGainControl
    // during 1-way voice note dictation (no speaker playback -> hardware VOICE_COMMUNICATION DSP causes hollow metallic echo & muffled syllables)
    // and DO NOT force sampleRate: 16000 (Opus natively encodes at 48 kHz cleanly).
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: false,
          autoGainControl: false,
          noiseSuppression: true
        }
      });
    } catch (constraintErr) {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    }

    const mimeType = getSupportedAudioMimeType();
    // 32 kbps Opus @ native 48 kHz = crystal-clear natural voice (~240 KB/min, ~40 KB for 10s)
    const recorderOptions = mimeType ? { mimeType, audioBitsPerSecond: 32000 } : { audioBitsPerSecond: 32000 };

    if (window.MediaRecorder) {
      try {
        mediaRecorder = new MediaRecorder(stream, recorderOptions);
      } catch (e) {
        try {
          mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
        } catch (e2) {
          mediaRecorder = new MediaRecorder(stream);
        }
      }
      recordedAudioChunks = [];

      mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          recordedAudioChunks.push(e.data);
        }
      };

      // Start without tiny 250ms timeslices so Chromium/Android writes one clean contiguous container header without slice boundary corruption
      mediaRecorder.start();
    }

    voiceRecorder.stream = stream;
    voiceRecorder.isRecording = true;
    voiceRecorder.startTime = Date.now();

    // Signal interlocutor immediately that voice note is being recorded
    emitVoiceRecordingSignal(true);
    if (voiceRecorder.signalInterval) clearInterval(voiceRecorder.signalInterval);
    voiceRecorder.signalInterval = setInterval(() => {
      if (voiceRecorder.isRecording) {
        emitVoiceRecordingSignal(true);
      } else {
        clearInterval(voiceRecorder.signalInterval);
        voiceRecorder.signalInterval = null;
      }
    }, 1500);

    // UI Switches
    document.getElementById('normal-composer-pill').style.display = 'none';
    document.getElementById('voice-recording-panel').style.display = 'flex';

    const timerEl = document.getElementById('recording-timer');
    timerEl.textContent = '00:00';
    voiceRecorder.timerInterval = setInterval(() => {
      const elapsed = Math.floor((Date.now() - voiceRecorder.startTime) / 1000);
      const mins = String(Math.floor(elapsed / 60)).padStart(2, '0');
      const secs = String(elapsed % 60).padStart(2, '0');
      timerEl.textContent = `${mins}:${secs}`;
    }, 1000);

  } catch (err) {
    alert('Accès au microphone refusé ou non disponible. Veuillez autoriser le microphone dans votre navigateur.');
  }
}

function cancelVoiceRecording() {
  releaseVoiceWakeLock();
  if (voiceRecorder.signalInterval) {
    clearInterval(voiceRecorder.signalInterval);
    voiceRecorder.signalInterval = null;
  }
  emitVoiceRecordingSignal(false);
  if (voiceRecorder.isRecording) {
    clearInterval(voiceRecorder.timerInterval);
    voiceRecorder.isRecording = false;
    if (voiceRecorder.isNativeAndroid && window.DigiComAndroid && typeof window.DigiComAndroid.cancelNativeVoiceRecording === 'function') {
      try { window.DigiComAndroid.cancelNativeVoiceRecording(); } catch (e) { }
    }
    voiceRecorder.isNativeAndroid = false;
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      try { mediaRecorder.stop(); } catch (e) { }
    }
    mediaRecorder = null;
    if (voiceRecorder.stream) {
      voiceRecorder.stream.getTracks().forEach(t => t.stop());
      voiceRecorder.stream = null;
    }
    recordedAudioChunks = [];
  }
  document.getElementById('voice-recording-panel').style.display = 'none';
  document.getElementById('normal-composer-pill').style.display = 'flex';
}

async function detectVoiceBlobFormat(blob, fallbackMime) {
  let mime = String((blob && blob.type) || fallbackMime || 'audio/webm').toLowerCase();
  let ext = 'webm';
  if (mime.includes('ogg') || mime.includes('opus') && !mime.includes('webm')) ext = 'ogg';
  else if (mime.includes('mp4') || mime.includes('aac') || mime.includes('m4a') || mime.includes('3gp')) ext = 'm4a';
  else if (mime.includes('wav')) ext = 'wav';
  else if (mime.includes('mpeg') || mime.includes('mp3')) ext = 'mp3';

  try {
    const headerBuf = await blob.slice(0, 16).arrayBuffer();
    const u8 = new Uint8Array(headerBuf);
    if (u8.length >= 4) {
      // Strip duplicate 0x1A or leading 0x00 before WebM EBML 1A 45 DF A3
      for (let i = 0; i <= Math.min(8, u8.length - 4); i++) {
        if (u8[i] === 0x1a && u8[i + 1] === 0x45 && u8[i + 2] === 0xdf && u8[i + 3] === 0xa3) {
          if (i > 0) blob = blob.slice(i, blob.size, 'audio/webm');
          return { blob, ext: 'webm', mime: 'audio/webm' };
        }
      }
      // OggS
      if (u8[0] === 0x4f && u8[1] === 0x67 && u8[2] === 0x67 && u8[3] === 0x53) {
        return { blob, ext: 'ogg', mime: 'audio/ogg' };
      }
      // RIFF....WAVE
      if (u8.length >= 12 && u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 &&
          u8[8] === 0x57 && u8[9] === 0x41 && u8[10] === 0x56 && u8[11] === 0x45) {
        return { blob, ext: 'wav', mime: 'audio/wav' };
      }
      // ISO BMFF ftyp / moov / mdat (MP4 / M4A / 3GP)
      if (u8.length >= 8) {
        const box = String.fromCharCode(u8[4], u8[5], u8[6], u8[7]);
        if (box === 'ftyp' || box === 'moov' || box === 'mdat' || box === 'free') {
          return { blob, ext: 'm4a', mime: 'audio/mp4' };
        }
      }
    }
  } catch (e) { }
  return { blob, ext, mime: mime || 'audio/webm' };
}

async function stopAndSendVoiceRecording() {
  if (!voiceRecorder.isRecording) return;

  const elapsedMs = Date.now() - (voiceRecorder.startTime || Date.now());
  if (elapsedMs < 450) {
    cancelVoiceRecording();
    if (typeof showToast === 'function') {
      showToast('Note vocale trop courte. Parlez au moins 1 seconde avant d\'envoyer.', 'info');
    }
    return;
  }

  if (voiceRecorder.signalInterval) {
    clearInterval(voiceRecorder.signalInterval);
    voiceRecorder.signalInterval = null;
  }
  emitVoiceRecordingSignal(false);

  clearInterval(voiceRecorder.timerInterval);
  const durationSec = Math.max(1, Math.floor((Date.now() - voiceRecorder.startTime) / 1000));
  const wasNativeAndroid = Boolean(voiceRecorder.isNativeAndroid);
  voiceRecorder.isNativeAndroid = false;
  voiceRecorder.isRecording = false;

  const panel = document.getElementById('voice-recording-panel');
  const btnSend = document.getElementById('btn-send-voice');
  const btnCancel = document.getElementById('btn-cancel-voice');
  const timerEl = document.getElementById('recording-timer');
  const waveVisualizer = panel ? panel.querySelector('.recording-wave-visualizer') : null;

  // 1. Instantly lock buttons & show spinner so user knows upload is processing
  if (btnSend) {
    btnSend.disabled = true;
    btnSend.classList.add('loading');
    btnSend.innerHTML = `
      <svg class="spinner-audio-upload" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <line x1="12" y1="2" x2="12" y2="6"></line>
        <line x1="12" y1="18" x2="12" y2="22"></line>
        <line x1="4.93" y1="4.93" x2="7.76" y2="7.76"></line>
        <line x1="16.24" y1="16.24" x2="19.07" y2="19.07"></line>
        <line x1="2" y1="12" x2="6" y2="12"></line>
        <line x1="18" y1="12" x2="22" y2="12"></line>
        <line x1="4.93" y1="19.07" x2="7.76" y2="16.24"></line>
        <line x1="16.24" y1="7.76" x2="19.07" y2="4.93"></line>
      </svg>
    `;
  }
  if (btnCancel) btnCancel.disabled = true;
  if (panel) panel.classList.add('uploading');
  if (timerEl) timerEl.textContent = 'Envoi...';
  if (waveVisualizer) waveVisualizer.style.opacity = '0.3';

  // 2. Insert optimistic placeholder bubble in chat feed
  const tempVoiceId = 'temp_voice_' + Date.now();
  const feed = document.getElementById('messages-feed');
  let tempBubble = null;
  if (feed) {
    tempBubble = document.createElement('div');
    tempBubble.className = 'message-row outgoing temp-voice-row';
    tempBubble.id = tempVoiceId;
    tempBubble.innerHTML = `
      <div class="message-bubble outgoing optimistic-voice-bubble">
        <svg class="spinner-audio-upload" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <line x1="12" y1="2" x2="12" y2="6"></line>
          <line x1="12" y1="18" x2="12" y2="22"></line>
          <line x1="4.93" y1="4.93" x2="7.76" y2="7.76"></line>
          <line x1="16.24" y1="16.24" x2="19.07" y2="19.07"></line>
          <line x1="2" y1="12" x2="6" y2="12"></line>
          <line x1="18" y1="12" x2="22" y2="12"></line>
        </svg>
        <span>Envoi de la note vocale (${durationSec}s)...</span>
      </div>
    `;
    feed.appendChild(tempBubble);
    feed.scrollTop = feed.scrollHeight;
  }

  try {
    if (wasNativeAndroid && window.DigiComAndroid && typeof window.DigiComAndroid.stopAndUploadVoiceNote === 'function') {
      const reqId = 'nvoice_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
      const nativeRes = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingNativeVoiceUploads.delete(reqId);
          reject(new Error('Délai dépassé lors de l\'envoi de la note vocale.'));
        }, 65000);
        pendingNativeVoiceUploads.set(reqId, { resolve, reject, timer });
        window.DigiComAndroid.stopAndUploadVoiceNote(reqId, localStorage.getItem('digicom_token') || '');
      });

      if (tempBubble && tempBubble.parentNode) {
        tempBubble.remove();
      }

      sendMessage({
        type: 'audio',
        url: nativeRes.url,
        duration: nativeRes.durationSec || durationSec
      });
      return;
    }

    const audioBlob = await new Promise((resolve, reject) => {
      if (!mediaRecorder) return reject(new Error('MediaRecorder non initialisé'));

      mediaRecorder.onstop = async () => {
        const mimeType = mediaRecorder.mimeType || 'audio/webm';
        const rawBlob = new Blob(recordedAudioChunks, { type: mimeType });
        resolve({ rawBlob, mimeType });
      };

      mediaRecorder.onerror = (err) => reject(err);

      if (mediaRecorder.state !== 'inactive') {
        try {
          if (typeof mediaRecorder.requestData === 'function') {
            mediaRecorder.requestData();
          }
        } catch (e) { }
        mediaRecorder.stop();
      }
    });

    if (voiceRecorder.stream) {
      voiceRecorder.stream.getTracks().forEach(t => t.stop());
      voiceRecorder.stream = null;
    }

    const detected = await detectVoiceBlobFormat(audioBlob.rawBlob, audioBlob.mimeType);
    if (!detected.blob || detected.blob.size < 64) {
      if (tempBubble && tempBubble.parentNode) tempBubble.remove();
      if (typeof showToast === 'function') {
        showToast('Aucun son capturé par le microphone. Veuillez réessayer.', 'info');
      }
      return;
    }
    const audioFile = new File([detected.blob], `voice_${Date.now()}.${detected.ext}`, { type: detected.mime });

    console.log(`[+] Voice note compressed: ${(audioFile.size / 1024).toFixed(1)} KB for ${durationSec}s`);

    const uploaded = await uploadFile(audioFile);

    // Remove optimistic placeholder before standard message insertion
    if (tempBubble && tempBubble.parentNode) {
      tempBubble.remove();
    }

    sendMessage({
      type: 'audio',
      url: uploaded.url,
      duration: durationSec
    });
  } catch (err) {
    if (tempBubble && tempBubble.parentNode) {
      tempBubble.remove();
    }
    alert('Erreur lors de l\'envoi de la note vocale : ' + err.message);
  } finally {
    releaseVoiceWakeLock();
    recordedAudioChunks = [];
    mediaRecorder = null;
    if (panel) {
      panel.classList.remove('uploading');
      panel.style.display = 'none';
    }
    if (btnSend) {
      btnSend.disabled = false;
      btnSend.classList.remove('loading');
      btnSend.innerHTML = `
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
          stroke-linecap="round" stroke-linejoin="round">
          <polyline points="20 6 9 17 4 12"></polyline>
        </svg>
      `;
    }
    if (btnCancel) btnCancel.disabled = false;
    if (waveVisualizer) waveVisualizer.style.opacity = '1';
    document.getElementById('normal-composer-pill').style.display = 'flex';
  }
}

async function loadContacts() {
  const uId = state.user && state.user.id;
  if ((!state.contacts || state.contacts.length === 0) && typeof localStorage !== 'undefined' && uId) {
    try {
      const cached = localStorage.getItem(`digicom_cached_contacts_${uId}`);
      if (cached) state.contacts = JSON.parse(cached);
    } catch (e) { }
  }
  try {
    const res = await authFetch('/api/contacts');
    if (res.ok) {
      const data = await res.json();
      state.contacts = data.contacts || [];
      if (typeof localStorage !== 'undefined' && uId) {
        try { localStorage.setItem(`digicom_cached_contacts_${uId}`, JSON.stringify(state.contacts)); } catch (e) { }
      }
      if (window.digiStore) {
        window.digiStore.saveContacts(uId, state.contacts).catch(() => { });
      }
    } else if (window.digiStore) {
      state.contacts = await window.digiStore.getContacts(uId);
    }
  } catch (err) {
    if (err.name !== 'AbortError') {
      console.warn('[-] Error loading contacts from network, using offline store:', err.message || err);
    }
    if (window.digiStore) {
      try {
        state.contacts = await window.digiStore.getContacts(uId);
      } catch (e) { }
    }
  }

  const newUnreadCounts = {};
  const isDocVisible = !document.hidden && document.visibilityState === 'visible' && (typeof document.hasFocus === 'function' ? document.hasFocus() : true);
  (state.contacts || []).forEach(c => {
    const count = Number(c.unreadCount) || 0;
    const isActiveVisibleContact = Boolean(isDocVisible && state.activeContact && String(state.activeContact.id) === String(c.id));
    if (isActiveVisibleContact) {
      newUnreadCounts[c.id] = 0;
      c.unreadCount = 0;
      if (count > 0) {
        markConversationReadLocally({ contactId: c.id, emitToServer: true });
      }
    } else {
      newUnreadCounts[c.id] = count;
    }
  });
  state.unreadCounts = newUnreadCounts;
  renderCurrentActiveTabFeed();
  updateAllTabsBadges();

  // Restore active salon, contact, support session, or official announcement from URL on startup
  const urlParams = new URLSearchParams(window.location.search);
  const urlAnnouncement = urlParams.get('announcement') || sessionStorage.getItem('digicom_pending_announcement');
  if (urlAnnouncement) {
    sessionStorage.removeItem('digicom_pending_announcement');
    window.openOfficialAnnouncementsChannel(urlAnnouncement);
    return;
  }
  const urlSalon = urlParams.get('salon') || urlParams.get('salonId');
  const urlContact = urlParams.get('contact') || urlParams.get('contactId');
  const urlChannel = urlParams.get('channel') || (urlParams.get('support') ? 'support' : null);
  const urlSender = urlParams.get('sender') || urlParams.get('senderId');
  const urlMsg = urlParams.get('msg') || urlParams.get('messageId');

  if (urlSalon || urlContact || urlSender || urlChannel) {
    navigateToTarget({
      salonId: urlSalon,
      contactId: urlContact || urlSender,
      senderId: urlSender,
      channel: urlChannel,
      messageId: urlMsg,
      openDeadlines: urlParams.get('openDeadlines') === 'true'
    });
    return;
  }

  if (urlParams.get('openRequests') === 'true') {
    switchTab('contacts');
    showModal('add-contact-modal');
    switchAddContactModalTab('requests');
  }

  // Process any pending direct invite link (?invite=username)
  checkAndProcessPendingInvite();

  // Process any incoming Android / Web Share Target payload (screenshots, images, files, links)
  checkAndProcessSharedTarget();
}

let pendingShareTargetPayload = null;
let isCheckingShareTarget = false;
const processedShareTargetIds = new Set();

function decodeSharePayloadBase64Url(spStr) {
  if (!spStr) return null;
  try {
    let b64 = String(spStr).replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (b64.length % 4)) % 4;
    if (padLen > 0) b64 += '='.repeat(padLen);
    const rawBin = window.atob(b64);
    let jsonStr;
    if (typeof TextDecoder !== 'undefined') {
      const bytes = new Uint8Array(rawBin.length);
      for (let i = 0; i < rawBin.length; i++) bytes[i] = rawBin.charCodeAt(i);
      jsonStr = new TextDecoder('utf-8').decode(bytes);
    } else {
      jsonStr = decodeURIComponent(escape(rawBin));
    }
    return JSON.parse(jsonStr);
  } catch (e) {
    return null;
  }
}

async function checkAndProcessSharedTarget() {
  if (!state.user || isCheckingShareTarget) return;
  isCheckingShareTarget = true;
  try {
    const urlParams = new URLSearchParams(window.location.search);
    const hasSharedFlag = urlParams.get('shared') === '1';
    const spParam = urlParams.get('sp');

    let meta = null;
    const loadedFiles = [];
    let serverFiles = [];
    let shareId = null;

    if (window.caches) {
      try {
        const shareCache = await window.caches.open('digicom-share-target-v1');
        const metaRes = await shareCache.match('/__shared_meta__');
        if (metaRes) {
          meta = await metaRes.json();
          if (meta && Array.isArray(meta.files)) {
            for (const fInfo of meta.files) {
              const fileRes = await shareCache.match(fInfo.cacheKey);
              if (fileRes) {
                const blob = await fileRes.blob();
                const fileObj = new File([blob], fInfo.name || 'capture.png', {
                  type: fInfo.type || blob.type || 'image/png',
                  lastModified: Date.now()
                });
                loadedFiles.push(fileObj);
              }
            }
          }
          await window.caches.delete('digicom-share-target-v1');
        }
      } catch (cacheErr) {
        console.warn('[-] Share Target cache read warning:', cacheErr);
      }
    }

    if (!meta && spParam) {
      const parsed = decodeSharePayloadBase64Url(spParam);
      if (parsed) {
        shareId = parsed.id || null;
        meta = {
          title: parsed.title || '',
          text: parsed.text || '',
          url: parsed.url || ''
        };
        serverFiles = Array.isArray(parsed.files) ? parsed.files : [];
      }
      fetch('/api/native-share-consume', { method: 'POST' }).catch(() => { });
    }

    // Check server-side staged native share (for when Android TWA was already open in background)
    if (!meta && loadedFiles.length === 0 && serverFiles.length === 0) {
      try {
        const pendRes = await fetch('/api/native-share-pending', { cache: 'no-store' });
        if (pendRes.ok) {
          const pendData = await pendRes.json();
          if (pendData && pendData.pending && pendData.sp) {
            const parsed = decodeSharePayloadBase64Url(pendData.sp);
            if (parsed) {
              shareId = parsed.id || pendData.id || null;
              meta = {
                title: parsed.title || '',
                text: parsed.text || '',
                url: parsed.url || ''
              };
              serverFiles = Array.isArray(parsed.files) ? parsed.files : [];
            }
          }
        }
      } catch (pendErr) { }
    }

    if (shareId) {
      if (processedShareTargetIds.has(shareId)) {
        return;
      }
      processedShareTargetIds.add(shareId);
    }

    // Clean ?shared=1 from address bar without reload
    if (window.history && window.history.replaceState && (hasSharedFlag || spParam)) {
      const cleanUrl = window.location.pathname + window.location.hash;
      window.history.replaceState({}, document.title, cleanUrl);
    }

    if (!meta && !hasSharedFlag) return;

    const sharedTextParts = [];
    if (meta && meta.title) sharedTextParts.push(meta.title.trim());
    if (meta && meta.text && meta.text.trim() !== (meta.title || '').trim()) sharedTextParts.push(meta.text.trim());
    if (meta && meta.url && !sharedTextParts.some(p => p.includes(meta.url.trim()))) sharedTextParts.push(meta.url.trim());
    const combinedText = sharedTextParts.filter(Boolean).join(' — ');

    if (loadedFiles.length === 0 && serverFiles.length === 0 && !combinedText) {
      return;
    }

    pendingShareTargetPayload = {
      files: loadedFiles,
      serverFiles,
      text: combinedText,
      previewUrls: []
    };

    const previewBox = document.getElementById('share-target-preview-box');
    const captionInput = document.getElementById('share-target-caption-input');
    const searchInput = document.getElementById('share-target-search-input');

    if (captionInput) captionInput.value = combinedText || '';
    if (searchInput) searchInput.value = '';

    if (previewBox) {
      let previewHtml = '';
      loadedFiles.forEach((f) => {
        if (f.type && f.type.startsWith('image/')) {
          const objUrl = URL.createObjectURL(f);
          pendingShareTargetPayload.previewUrls.push(objUrl);
          previewHtml += `
            <div style="display:flex;align-items:center;gap:12px;background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.25);border-radius:12px;padding:10px;margin-bottom:6px;">
              <img src="${escapeHtml(objUrl)}" alt="Aperçu" style="width:64px;height:64px;object-fit:cover;border-radius:8px;flex-shrink:0;border:1px solid rgba(255,255,255,0.12);">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:600;font-size:0.88rem;color:#f8fafc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(f.name || 'Capture d\'écran')}</div>
                <div style="font-size:0.76rem;color:#94a3b8;margin-top:2px;">Image prête à être envoyée (${formatBytes(f.size || 0)})</div>
              </div>
            </div>
          `;
        } else {
          previewHtml += `
            <div class="forward-preview-chip" style="margin-bottom:6px;">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>
              <span class="forward-file-title">${escapeHtml(f.name || 'Fichier partagé')} (${formatBytes(f.size || 0)})</span>
            </div>
          `;
        }
      });

      serverFiles.forEach((sf) => {
        if (sf.type && sf.type.startsWith('image/')) {
          previewHtml += `
            <div style="display:flex;align-items:center;gap:12px;background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.25);border-radius:12px;padding:10px;margin-bottom:6px;">
              <img src="${escapeHtml(sf.url)}" alt="Aperçu" style="width:64px;height:64px;object-fit:cover;border-radius:8px;flex-shrink:0;border:1px solid rgba(255,255,255,0.12);">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:600;font-size:0.88rem;color:#f8fafc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(sf.name || 'Capture d\'écran')}</div>
                <div style="font-size:0.76rem;color:#94a3b8;margin-top:2px;">Image prête à être envoyée (${formatBytes(sf.size || 0)})</div>
              </div>
            </div>
          `;
        } else {
          previewHtml += `
            <div class="forward-preview-chip" style="margin-bottom:6px;">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>
              <span class="forward-file-title">${escapeHtml(sf.name || 'Fichier partagé')}</span>
            </div>
          `;
        }
      });

      if (loadedFiles.length === 0 && serverFiles.length === 0 && combinedText) {
        const isUrl = /https?:\/\/[^\s]+/i.test(combinedText);
        let linkUrl = '';
        if (isUrl) {
          const m = combinedText.match(/https?:\/\/[^\s]+/i);
          linkUrl = m ? m[0] : '';
        }
        let domain = '';
        if (linkUrl) {
          try { domain = new URL(linkUrl).hostname; } catch (e) { }
        }
        previewHtml = `
          <div style="display:flex;align-items:flex-start;gap:12px;background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.25);border-radius:12px;padding:12px;margin-bottom:8px;">
            <div style="width:40px;height:40px;border-radius:10px;background:rgba(16,185,129,0.18);display:flex;align-items:center;justify-content:center;color:#10b981;flex-shrink:0;">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path>
                <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path>
              </svg>
            </div>
            <div style="min-width:0;flex:1;">
              <div style="font-weight:600;font-size:0.9rem;color:#f8fafc;margin-bottom:2px;">
                ${isUrl ? (domain || 'Lien Web') : 'Message partagé'}
              </div>
              <div style="font-size:0.8rem;color:#94a3b8;word-break:break-all;line-height:1.4;">
                ${escapeHtml(combinedText)}
              </div>
            </div>
          </div>
        `;
      }

      previewBox.innerHTML = previewHtml;
    }

    if ((!state.contacts || state.contacts.length === 0)) {
      await loadContacts().catch(() => { });
    }
    if ((!state.salons || state.salons.length === 0)) {
      try {
        const sRes = await authFetch('/api/salons');
        if (sRes.ok) {
          const sData = await sRes.json();
          state.salons = sData.salons || sData || [];
        }
      } catch (e) { }
    }

    renderShareTargetDestinations('');
    showModal('modal-share-target');
  } catch (err) {
    console.error('[-] Error in checkAndProcessSharedTarget:', err);
  } finally {
    isCheckingShareTarget = false;
  }
}

function scheduleShareTargetPolling() {
  if (!state.user) return;
  checkAndProcessSharedTarget();
  [250, 600, 1200, 2200].forEach((delay) => {
    setTimeout(() => {
      if (document.visibilityState === 'visible' && state.user && !pendingShareTargetPayload) {
        checkAndProcessSharedTarget();
      }
    }, delay);
  });
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    scheduleShareTargetPolling();
  }
});

window.addEventListener('focus', () => {
  scheduleShareTargetPolling();
});

function renderShareTargetDestinations(query = '') {
  const list = document.getElementById('share-target-destinations-list');
  if (!list) return;

  const cleanQ = (query || '').toLowerCase().trim();
  const contacts = (state.contacts || []).filter(c => !cleanQ || (c.displayName || c.display_name || c.username || '').toLowerCase().includes(cleanQ));
  const salons = (state.salons || []).filter(s => !cleanQ || (s.name || '').toLowerCase().includes(cleanQ));

  let html = '';

  if (contacts.length > 0) {
    html += `<div class="forward-section-heading">Contacts</div>`;
    contacts.forEach(c => {
      const name = c.displayName || c.display_name || c.username || 'Contact';
      const initial = (name[0] || 'C').toUpperCase();
      const avUrl = c.avatar_url || c.avatarUrl || c.avatar || null;
      const avHtml = avUrl
        ? `<img src="${escapeHtml(avUrl)}" alt="${escapeHtml(name)}" class="forward-avatar-img" onerror="this.style.display='none'; if (this.nextElementSibling) this.nextElementSibling.style.display='flex';"><span class="forward-avatar-fallback" style="display:none;">${initial}</span>`
        : `<span class="forward-avatar-fallback">${initial}</span>`;

      html += `
        <div class="forward-dest-item" onclick="window.sendSharedTargetToDestination('contact', '${c.id}', '${escapeHtml(name).replace(/'/g, "\\'")}')">
          <div class="forward-dest-avatar">${avHtml}</div>
          <div class="forward-dest-info">
            <span class="forward-dest-name">${escapeHtml(name)}</span>
            <span class="forward-dest-sub">Discussion privée</span>
          </div>
          <button type="button" class="btn-forward-send" title="Envoyer">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>
          </button>
        </div>
      `;
    });
  }

  if (salons.length > 0) {
    html += `<div class="forward-section-heading" style="margin-top: 0.75rem;">Salons &amp; Groupes</div>`;
    salons.forEach(s => {
      const sName = (typeof formatSalonName === 'function') ? formatSalonName(s.name) : (s.name || 'Salon');
      const sAvUrl = s.avatar_url || s.avatarUrl || s.avatar || null;
      const sAvHtml = sAvUrl
        ? `<img src="${escapeHtml(sAvUrl)}" alt="${escapeHtml(sName)}" class="forward-avatar-img" onerror="this.style.display='none'; if (this.nextElementSibling) this.nextElementSibling.style.display='flex';"><span class="forward-avatar-fallback" style="display:none;">#</span>`
        : `<span class="forward-avatar-fallback">#</span>`;

      html += `
        <div class="forward-dest-item" onclick="window.sendSharedTargetToDestination('salon', '${s.id}', '${escapeHtml(sName).replace(/'/g, "\\'")}')">
          <div class="forward-dest-avatar salon-av">${sAvHtml}</div>
          <div class="forward-dest-info">
            <span class="forward-dest-name">${escapeHtml(sName)}</span>
            <span class="forward-dest-sub">${s.membersCount || 1} membre(s)</span>
          </div>
          <button type="button" class="btn-forward-send" title="Envoyer">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>
          </button>
        </div>
      `;
    });
  }

  if (!html) {
    html = `<div style="text-align: center; color: #64748b; padding: 1.5rem; font-size: 0.85rem;">Aucun destinataire trouvé</div>`;
  }

  list.innerHTML = html;
}

window.filterShareTargetDestinations = function (query) {
  renderShareTargetDestinations(query);
};

window.closeShareTargetModal = function () {
  if (pendingShareTargetPayload && Array.isArray(pendingShareTargetPayload.previewUrls)) {
    pendingShareTargetPayload.previewUrls.forEach(u => {
      try { URL.revokeObjectURL(u); } catch (e) { }
    });
  }
  pendingShareTargetPayload = null;
  hideModal('modal-share-target');
};

window.sendSharedTargetToDestination = async function (destType, destId, destName) {
  if (!pendingShareTargetPayload) return;
  const payload = pendingShareTargetPayload;
  const captionInput = document.getElementById('share-target-caption-input');
  const captionText = captionInput ? captionInput.value.trim() : (payload.text || '');

  window.closeShareTargetModal();

  if (destType === 'contact') {
    await switchTab('contacts');
    let found = (state.contacts || []).find(c => String(c.id) === String(destId));
    if (!found) found = { id: destId, username: destName, displayName: destName };
    selectContact(found);
    openMobileChat();
  } else if (destType === 'salon') {
    await switchTab('salons');
    let found = (state.salons || []).find(s => String(s.id) === String(destId));
    if (!found) found = { id: destId, name: destName };
    await selectSalon(found);
    openMobileChat();
  }

  // Send shared File objects (screenshots, images, PDFs, videos) using the optimistic upload pipeline
  if (Array.isArray(payload.files) && payload.files.length > 0 && typeof window.handleOptimisticFileUpload === 'function') {
    for (const fileObj of payload.files) {
      await window.handleOptimisticFileUpload(fileObj);
    }
  }

  // Send any server-fallback uploaded files
  if (Array.isArray(payload.serverFiles) && payload.serverFiles.length > 0) {
    for (const sf of payload.serverFiles) {
      let fType = 'file';
      if (sf.type && sf.type.startsWith('image/')) fType = 'image';
      else if (sf.type && sf.type.startsWith('video/')) fType = 'video';
      else if (sf.type && sf.type.startsWith('audio/')) fType = 'audio';
      await sendMessage({
        type: fType,
        url: sf.url,
        fileName: sf.name,
        fileSize: sf.size,
        mimeType: sf.type
      });
    }
  }

  // Send optional caption or shared text/link
  if (captionText) {
    await sendMessage({ type: 'text', text: captionText });
  }

  if (typeof showToast === 'function') {
    showToast(`Envoyé à ${destName} !`);
  }
};

async function checkAndProcessPendingInvite() {
  if (!state.user) return;
  const urlInvite = new URLSearchParams(window.location.search).get('invite');
  const pendingInvite = urlInvite || localStorage.getItem('digicom_pending_invite');
  if (!pendingInvite) return;

  const cleanInput = pendingInvite.trim().replace(/^@+/, '');
  const displayUsername = getDisplayInviteUsername(cleanInput);
  if (!displayUsername || displayUsername.toLowerCase() === (state.user.username || '').toLowerCase()) {
    clearInviteFromUrlAndStorage();
    sessionStorage.removeItem('digicom_invite_handled_on_register');
    return;
  }

  try {
    const infoRes = await authFetch(`/api/contacts/invite-info/${encodeURIComponent(cleanInput)}`);
    if (!infoRes.ok) {
      clearInviteFromUrlAndStorage();
      sessionStorage.removeItem('digicom_invite_handled_on_register');
      return;
    }

    const infoData = await infoRes.json();
    const wasHandledOnRegister = sessionStorage.getItem('digicom_invite_handled_on_register') === '1';
    sessionStorage.removeItem('digicom_invite_handled_on_register');

    if (infoData.isContact) {
      clearInviteFromUrlAndStorage();
      let found = state.contacts ? state.contacts.find(c => c.id === infoData.user.id) : null;
      if (!found) {
        await loadContacts().catch(() => { });
        found = state.contacts ? state.contacts.find(c => c.id === infoData.user.id) : null;
      }
      if (found) selectContact(found);
      return;
    }

    if (wasHandledOnRegister) {
      // Unverified invite link submitted during registration already created a pending contact request on server
      clearInviteFromUrlAndStorage();
      showInAppToast({
        title: 'Demande envoyée !',
        body: `Votre demande a été transmise à @${infoData.user.username}. Dès qu'elle sera acceptée, vous serez connectés.`,
        type: 'system'
      });
      loadPendingContactRequests();
      return;
    }

    // Populate and show Confirmation Dialog Modal
    const avatarEl = document.getElementById('confirm-invite-avatar');
    const nameEl = document.getElementById('confirm-invite-name');
    const tagEl = document.getElementById('confirm-invite-tag');
    const btnAccept = document.getElementById('btn-accept-direct-invite');
    const btnReject = document.getElementById('btn-reject-direct-invite');

    if (avatarEl) avatarEl.textContent = (infoData.user.displayName || infoData.user.username || '?').charAt(0).toUpperCase();
    if (nameEl) nameEl.textContent = infoData.user.displayName || infoData.user.username;
    if (tagEl) tagEl.textContent = `@${infoData.user.username}`;

    showModal('confirm-invite-modal');

    // Clean up ?invite= query parameter from browser address bar without reload
    if (window.history && window.history.replaceState && window.location.search.includes('invite=')) {
      const url = new URL(window.location.href);
      url.searchParams.delete('invite');
      const cleanSearch = url.searchParams.toString();
      const cleanUrl = url.pathname + (cleanSearch ? `?${cleanSearch}` : '') + url.hash;
      window.history.replaceState({}, document.title, cleanUrl);
    }

    if (btnAccept) {
      btnAccept.onclick = async () => {
        btnAccept.disabled = true;
        btnAccept.textContent = '...';
        try {
          const accRes = await authFetch('/api/contacts/accept-invite', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: cleanInput })
          });
          clearInviteFromUrlAndStorage();
          hideModal('confirm-invite-modal');
          btnAccept.disabled = false;
          btnAccept.textContent = 'Accepter';

          if (accRes.ok) {
            const data = await accRes.json();
            if (data.autoAccepted && data.contact) {
              await loadContacts();
              const contactToSelect = state.contacts ? state.contacts.find(c => c.id === data.contact.id) : null;
              if (contactToSelect) selectContact(contactToSelect);
              showInAppToast({
                title: 'Contact Ajouté !',
                body: `Vous pouvez désormais échanger avec ${data.contact.displayName || data.contact.username}.`,
                type: 'system'
              });
            } else {
              showInAppToast({
                title: 'Demande envoyée !',
                body: `Votre demande a été transmise à @${infoData.user.username}. Dès qu'elle sera acceptée, vous serez connectés.`,
                type: 'system'
              });
              loadPendingContactRequests();
            }
          } else {
            const err = await accRes.json().catch(() => ({}));
            alert(err.error || 'Erreur lors de l\'envoi de la demande');
          }
        } catch (e) {
          btnAccept.disabled = false;
          btnAccept.textContent = 'Accepter';
          alert('Erreur réseau lors de l\'invitation');
        }
      };
    }

    if (btnReject) {
      btnReject.onclick = () => {
        clearInviteFromUrlAndStorage();
        hideModal('confirm-invite-modal');
      };
    }
  } catch (e) {
    console.error('[-] Error handling checkAndProcessPendingInvite:', e);
  }
}

async function renderMyQrCode() {
  const qrBox = document.getElementById('user-qr-code-box');
  const myTag = document.getElementById('my-username-tag');
  if (!qrBox || !state.user) return;
  const username = state.user.username;
  if (myTag) myTag.textContent = `@${username}`;
  const inviteUrl = getMyInviteUrl();

  if (typeof window.DigiQR === 'undefined') {
    qrBox.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:200px;color:#94a3b8;font-size:0.85rem;"><div class="inline-spinner" style="width:20px;height:20px;border:2px solid rgba(16,185,129,0.2);border-top-color:#10b981;border-radius:50%;animation:spin 0.8s linear infinite;margin-right:8px;"></div> Chargement du QR Code...</div>';
    try {
      await loadDynamicScript('/js/qrcode.min.js?v=' + DIGICOM_ASSET_VERSION);
    } catch (e) {
      console.warn('[-] Unable to load QR code engine:', e);
      qrBox.innerHTML = '<div style="color:#ef4444;font-size:0.85rem;padding:20px;">Erreur de chargement du QR Code</div>';
      return;
    }
  }

  if (window.DigiQR && typeof window.DigiQR.renderTo === 'function') {
    window.DigiQR.renderTo(qrBox, inviteUrl, 200, '#00a884', '#ffffff');
  }
}

function switchAddContactModalTab(tabName) {
  document.querySelectorAll('.modal-tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-tab') === tabName);
  });
  const panels = {
    qr: document.getElementById('modal-panel-qr'),
    exact: document.getElementById('modal-panel-exact'),
    requests: document.getElementById('modal-panel-requests')
  };
  Object.keys(panels).forEach(k => {
    if (panels[k]) {
      panels[k].style.display = (k === tabName) ? 'block' : 'none';
    }
  });

  if (tabName === 'qr') {
    renderMyQrCode();
  } else if (tabName === 'exact') {
    const input = document.getElementById('contact-exact-input');
    if (input) input.focus();
  } else if (tabName === 'requests') {
    loadPendingContactRequests();
  }
}

async function loadPendingContactRequests() {
  try {
    const res = await authFetch('/api/contacts/requests/pending');
    if (res.ok) {
      const data = await res.json();
      state.pendingContactRequests = data.requests || [];
      updateContactRequestsBadge();
      renderPendingContactRequests(state.pendingContactRequests);
    }
  } catch (e) {
    console.error('[-] Error loading pending contact requests:', e);
  }
}

function updateContactRequestsBadge() {
  const modalBadge = document.getElementById('modal-requests-badge');
  const headerBadge = document.getElementById('btn-add-contact-badge');
  const sidebarMenuBadge = document.getElementById('sidebar-menu-item-contacts-badge');
  const sidebarMoreBtnBadge = document.getElementById('sidebar-more-menu-badge');
  const count = (state.pendingContactRequests || []).length;

  if (modalBadge) {
    if (count > 0) {
      modalBadge.textContent = count > 99 ? '99+' : count;
      modalBadge.style.display = 'inline-block';
    } else {
      modalBadge.textContent = '0';
      modalBadge.style.display = 'none';
    }
  }

  if (headerBadge) {
    if (count > 0) {
      headerBadge.textContent = count > 99 ? '99+' : count;
      headerBadge.classList.remove('action-btn-badge-hidden');
      headerBadge.style.display = 'block';
    } else {
      headerBadge.textContent = '0';
      headerBadge.classList.add('action-btn-badge-hidden');
      headerBadge.style.display = 'none';
    }
  }

  if (sidebarMenuBadge) {
    if (count > 0) {
      sidebarMenuBadge.textContent = count > 99 ? '99+' : count;
      sidebarMenuBadge.style.display = 'inline-block';
    } else {
      sidebarMenuBadge.textContent = '0';
      sidebarMenuBadge.style.display = 'none';
    }
  }

  if (sidebarMoreBtnBadge) {
    sidebarMoreBtnBadge.style.display = count > 0 ? 'block' : 'none';
  }

  if (state.activeTab === 'contacts') {
    renderContactsList();
  }
}

function renderPendingContactRequests(requests) {
  const container = document.getElementById('pending-requests-container');
  if (!container) return;
  container.innerHTML = '';
  if (!requests || requests.length === 0) {
    container.innerHTML = `
      <div class="contact-search-placeholder">
        <div class="placeholder-icon">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="20 6 9 17 4 12"></polyline>
          </svg>
        </div>
        <div>Aucune demande de contact en attente.</div>
      </div>
    `;
    return;
  }

  requests.forEach(r => {
    const initial = (r.display_name || r.username || '?').charAt(0).toUpperCase();
    const avHtml = r.avatar_url
      ? `<img src="${escapeHtml(r.avatar_url)}" class="user-avatar-img" alt="${escapeHtml(r.display_name || r.username)}" onerror="this.onerror=null; this.replaceWith('${initial}');">`
      : initial;
    const card = document.createElement('div');
    card.className = 'pending-request-card';
    card.innerHTML = `
      <div class="exact-user-info">
        <div class="exact-user-avatar">${avHtml}</div>
        <div class="exact-user-details">
          <strong>${escapeHtml(r.display_name || r.username)}</strong>
          <span>@${escapeHtml(r.username)}</span>
        </div>
      </div>
      <div class="pending-actions">
        <button type="button" class="btn-action-accept" data-req-id="${r.request_id}">Accepter</button>
        <button type="button" class="btn-action-reject" data-req-id="${r.request_id}">Refuser</button>
      </div>
    `;

    const btnAccept = card.querySelector('.btn-action-accept');
    const btnReject = card.querySelector('.btn-action-reject');

    if (btnAccept) {
      btnAccept.onclick = async () => {
        try {
          btnAccept.disabled = true;
          if (btnReject) btnReject.disabled = true;
          btnAccept.textContent = '...';
          const acceptRes = await authFetch(`/api/contacts/requests/${r.request_id}/accept`, { method: 'POST' });
          if (acceptRes.ok) {
            const accData = await acceptRes.json();
            state.pendingContactRequests = (state.pendingContactRequests || []).filter(x => x.request_id !== r.request_id);
            updateContactRequestsBadge();
            hideModal('add-contact-modal');
            await loadContacts();
            if (accData.contact) {
              const newC = state.contacts.find(c => c.id === accData.contact.id);
              if (newC) selectContact(newC);
            }
            showInAppToast({
              title: 'Contact Ajouté !',
              body: `Vous pouvez désormais échanger avec ${r.display_name || r.username}.`,
              type: 'system'
            });
          } else {
            const errData = await acceptRes.json().catch(() => ({}));
            alert(errData.error || 'Erreur lors de l\'acceptation');
            btnAccept.disabled = false;
            if (btnReject) btnReject.disabled = false;
            btnAccept.textContent = 'Accepter';
          }
        } catch (e) {
          alert('Erreur réseau lors de l\'acceptation');
          btnAccept.disabled = false;
          if (btnReject) btnReject.disabled = false;
          btnAccept.textContent = 'Accepter';
        }
      };
    }

    if (btnReject) {
      btnReject.onclick = async () => {
        try {
          btnReject.disabled = true;
          if (btnAccept) btnAccept.disabled = true;
          btnReject.textContent = '...';
          const rejRes = await authFetch(`/api/contacts/requests/${r.request_id}/reject`, { method: 'POST' });
          if (rejRes.ok) {
            state.pendingContactRequests = (state.pendingContactRequests || []).filter(x => x.request_id !== r.request_id);
            updateContactRequestsBadge();
            renderPendingContactRequests(state.pendingContactRequests);
          } else {
            const errData = await rejRes.json().catch(() => ({}));
            alert(errData.error || 'Erreur lors du refus');
            btnReject.disabled = false;
            if (btnAccept) btnAccept.disabled = false;
            btnReject.textContent = 'Refuser';
          }
        } catch (e) {
          alert('Erreur lors du refus');
          btnReject.disabled = false;
          if (btnAccept) btnAccept.disabled = false;
          btnReject.textContent = 'Refuser';
        }
      };
    }

    container.appendChild(card);
  });
}

async function handleExactContactSearch(e) {
  if (e) e.preventDefault();
  const input = document.getElementById('contact-exact-input');
  const feedback = document.getElementById('exact-search-feedback');
  if (!input || !feedback) return;
  const raw = input.value.trim().replace(/^@/, '');
  if (!raw) return;

  feedback.innerHTML = '<div style="text-align:center; padding: 1rem; color: var(--text-dim); font-size: 0.85rem;">Recherche en cours...</div>';

  try {
    const res = await authFetch('/api/contacts/find-exact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: raw })
    });
    const data = await res.json();
    if (!res.ok) {
      feedback.innerHTML = `
        <div style="text-align: center; padding: 1rem; color: #f43f5e; font-size: 0.85rem;">
          ${escapeHtml(data.error || 'Utilisateur introuvable.')}
        </div>
      `;
      return;
    }

    const u = data.user;
    const initial = (u.displayName || u.username || '?').charAt(0).toUpperCase();

    let actionBtnHtml = '';
    if (data.isContact) {
      actionBtnHtml = `<span class="exact-status-pill">Déjà dans vos contacts</span>`;
    } else if (data.hasPendingSent) {
      actionBtnHtml = `<span class="exact-status-pill" style="color: #f59e0b;">Demande déjà envoyée</span>`;
    } else if (data.incomingRequestId) {
      actionBtnHtml = `<button type="button" class="btn-action-accept" id="btn-exact-accept-now">Accepter</button>`;
    } else {
      actionBtnHtml = `<button type="button" class="btn-action-accept" id="btn-exact-send-invite">+ Envoyer une invitation</button>`;
    }

    const uAvatar = u.avatarUrl || u.avatar_url;
    const avHtml = uAvatar
      ? `<img src="${escapeHtml(uAvatar)}" class="user-avatar-img" alt="${escapeHtml(u.displayName || u.username)}" onerror="this.onerror=null; this.replaceWith('${initial}');">`
      : initial;
    feedback.innerHTML = `
      <div class="exact-user-card">
        <div class="exact-user-info">
          <div class="exact-user-avatar">${avHtml}</div>
          <div class="exact-user-details">
            <strong>${escapeHtml(u.displayName || u.username)}</strong>
            <span>@${escapeHtml(u.username)}</span>
          </div>
        </div>
        <div id="exact-card-actions">
          ${actionBtnHtml}
        </div>
      </div>
    `;

    const btnSend = document.getElementById('btn-exact-send-invite');
    if (btnSend) {
      btnSend.onclick = async () => {
        try {
          btnSend.disabled = true;
          const reqRes = await authFetch('/api/contacts/request', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ targetUserId: u.id })
          });
          const reqData = await reqRes.json();
          if (reqRes.ok) {
            if (reqData.autoAccepted) {
              hideModal('add-contact-modal');
              await loadContacts();
              const newC = state.contacts.find(c => c.id === u.id);
              if (newC) selectContact(newC);
            } else {
              document.getElementById('exact-card-actions').innerHTML = `<span class="exact-status-pill" style="color: #10b981;">✓ Invitation envoyée</span>`;
            }
          } else {
            alert(reqData.error || 'Erreur lors de l\'envoi');
            btnSend.disabled = false;
          }
        } catch (e) {
          alert('Erreur réseau');
          btnSend.disabled = false;
        }
      };
    }

    const btnAcceptNow = document.getElementById('btn-exact-accept-now');
    if (btnAcceptNow && data.incomingRequestId) {
      btnAcceptNow.onclick = async () => {
        try {
          btnAcceptNow.disabled = true;
          btnAcceptNow.textContent = '...';
          const accRes = await authFetch(`/api/contacts/requests/${data.incomingRequestId}/accept`, { method: 'POST' });
          if (accRes.ok) {
            state.pendingContactRequests = (state.pendingContactRequests || []).filter(x => x.request_id !== data.incomingRequestId);
            updateContactRequestsBadge();
            hideModal('add-contact-modal');
            await loadContacts();
            const newC = state.contacts.find(c => c.id === u.id);
            if (newC) selectContact(newC);
          } else {
            const errData = await accRes.json().catch(() => ({}));
            alert(errData.error || 'Erreur lors de l\'acceptation');
            btnAcceptNow.disabled = false;
            btnAcceptNow.textContent = 'Accepter';
          }
        } catch (e) {
          alert('Erreur réseau');
          btnAcceptNow.disabled = false;
          btnAcceptNow.textContent = 'Accepter';
        }
      };
    }

  } catch (err) {
    feedback.innerHTML = '<div style="text-align: center; padding: 1rem; color: #f43f5e; font-size: 0.85rem;">Erreur de connexion.</div>';
  }
}

function renderContactSearchResults(users) {
  const container = document.getElementById('contact-search-results');
  if (!container) return;

  if (!users || users.length === 0) {
    container.innerHTML = `
      <div class="contact-search-placeholder">
        <div class="placeholder-icon">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
            <circle cx="12" cy="7" r="4"></circle>
          </svg>
        </div>
        <div>Aucun utilisateur trouvé avec ce pseudo.</div>
      </div>
    `;
    return;
  }

  container.innerHTML = '';
  users.forEach(u => {
    const item = document.createElement('div');
    item.className = 'user-search-row';
    const isContact = Boolean(u.is_contact);

    if (isContact) {
      item.innerHTML = `
        <div class="user-meta-left">
          <div class="user-avatar-sm">${(u.display_name || u.username).charAt(0).toUpperCase()}</div>
          <div>
            <div class="user-name-title">${escapeHtml(u.display_name || u.username)}</div>
            <div class="user-username-subtitle">@${escapeHtml(u.username)}</div>
          </div>
        </div>
        <div class="badge-already-contact" style="display: inline-flex; align-items: center; gap: 4px;">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="20 6 9 17 4 12"></polyline>
          </svg>
          Dans vos contacts
        </div>
      `;
    } else {
      item.innerHTML = `
        <div class="user-meta-left">
          <div class="user-avatar-sm">${(u.display_name || u.username).charAt(0).toUpperCase()}</div>
          <div>
            <div class="user-name-title">${escapeHtml(u.display_name || u.username)}</div>
            <div class="user-username-subtitle">@${escapeHtml(u.username)}</div>
          </div>
        </div>
        <button type="button" class="btn-add-searched-user" data-user-id="${u.id}">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 3px; vertical-align: middle;">
            <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path>
            <circle cx="8.5" cy="7.5" r="4"></circle>
            <line x1="20" y1="8" x2="20" y2="14"></line>
            <line x1="23" y1="11" x2="17" y2="11"></line>
          </svg>
          Ajouter
        </button>
      `;

      const addBtn = item.querySelector('.btn-add-searched-user');
      addBtn.addEventListener('click', async () => {
        try {
          addBtn.disabled = true;
          const res = await authFetch('/api/contacts/add', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contactId: u.id })
          });
          if (res.ok) {
            const parent = addBtn.parentElement;
            if (parent) {
              parent.innerHTML = `
                <div class="badge-already-contact" style="display: inline-flex; align-items: center; gap: 4px;">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="20 6 9 17 4 12"></polyline>
                  </svg>
                  Dans vos contacts
                </div>
              `;
            }
            loadContacts();
          } else {
            const data = await res.json();
            alert(data.error || 'Erreur lors de l\'ajout');
            addBtn.disabled = false;
            addBtn.style.opacity = '1';
            addBtn.innerHTML = '<span>+ Ajouter</span>';
          }
        } catch (e) {
          alert('Erreur lors de l\'ajout du contact');
          addBtn.disabled = false;
          addBtn.style.opacity = '1';
          addBtn.innerHTML = '<span>+ Ajouter</span>';
        }
      });
    }

    container.appendChild(item);
  });
}

function formatConversationTime(timestamp) {
  if (!timestamp) return '';
  const d = new Date(timestamp);
  if (isNaN(d.getTime())) return '';
  const now = new Date();

  const isToday = d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear();
  if (isToday) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday = d.getDate() === yesterday.getDate() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getFullYear() === yesterday.getFullYear();
  if (isYesterday) {
    return 'Hier';
  }

  const diffDays = Math.floor((now - d) / (1000 * 60 * 60 * 24));
  if (diffDays < 7) {
    const days = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];
    return days[d.getDay()];
  }

  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function renderEyeStatusHtml(isRead, isPending, isRecipientOnline = false, isSalon = false) {
  if (isPending) {
    return `
      <span class="preview-status-eye pending" title="En attente d'envoi">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#eab308" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10"></circle>
          <polyline points="12 6 12 12 16 14"></polyline>
        </svg>
      </span>
    `;
  }
  if (isRead) {
    return `
      <span class="preview-status-eye read" title="Message lu">
        <svg width="15" height="11" viewBox="0 0 16 11" fill="none" stroke="#34b7f1" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M1.5 6L4.5 9L11.5 2"/>
          <path d="M5.5 6L8.5 9L15.5 2"/>
        </svg>
      </span>
    `;
  }
  if (isSalon) {
    return `
      <span class="preview-status-eye delivered" title="Message distribué (Salon)">
        <svg width="15" height="11" viewBox="0 0 16 11" fill="none" stroke="#8696a0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M1.5 6L4.5 9L11.5 2"/>
          <path d="M5.5 6L8.5 9L15.5 2"/>
        </svg>
      </span>
    `;
  }
  if (isRecipientOnline) {
    return `
      <span class="preview-status-eye delivered" title="Message distribué (destinataire en ligne)">
        <svg width="15" height="11" viewBox="0 0 16 11" fill="none" stroke="#8696a0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M1.5 6L4.5 9L11.5 2"/>
          <path d="M5.5 6L8.5 9L15.5 2"/>
        </svg>
      </span>
    `;
  }
  return `
    <span class="preview-status-eye sent" title="Message envoyé (destinataire hors-ligne)">
      <svg width="12" height="11" viewBox="0 0 12 11" fill="none" stroke="#8696a0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M1.5 6L4.5 9L10.5 2"/>
      </svg>
    </span>
  `;
}

function formatConversationPreviewInfo(content) {
  if (!content) {
    return {
      snippet: '',
      previewHtml: '<span></span>'
    };
  }

  let parsed = content;
  if (typeof content === 'string') {
    const trimmed = content.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try { parsed = JSON.parse(trimmed); } catch (e) { parsed = content; }
    }
  }

  // Unwrap nested JSON if any
  while (parsed && typeof parsed.text === 'string' && (parsed.text.startsWith('{"') || parsed.text.startsWith('{&quot;'))) {
    try {
      parsed = JSON.parse(parsed.text.replace(/&quot;/g, '"'));
    } catch (e) {
      break;
    }
  }

  if (typeof parsed === 'object' && parsed !== null) {
    // 0. Sticker
    if (parsed.type === 'sticker') {
      const name = (parsed.name || '').trim();
      const label = name ? `Sticker · ${name}` : 'Sticker';
      const stickerSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="preview-media-svg sticker-svg"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path><line x1="7" y1="7" x2="7.01" y2="7"></line></svg>`;
      const truncated = label.length > 32 ? label.substring(0, 32) + '...' : label;
      return {
        snippet: label,
        previewHtml: `<span class="preview-media-wrap">${stickerSvg}<span class="preview-media-label">${escapeHtml(truncated)}</span></span>`
      };
    }

    // 1. Appel vocal (Call Log)
    if (parsed.type === 'call_log' || (parsed.text && typeof parsed.text === 'string' && parsed.text.includes('"type":"call_log"'))) {
      if (parsed.type !== 'call_log' && typeof parsed.text === 'string') {
        try { Object.assign(parsed, JSON.parse(parsed.text)); } catch (e) { }
      }
      const myIdClean = String((state.user && state.user.id) || '').replace(/^(user_|admin_)/, '');
      const callerIdClean = String(parsed.callerId || '').replace(/^(user_|admin_)/, '');
      const isCallerMe = Boolean(callerIdClean && myIdClean && callerIdClean === myIdClean);
      const isMissed = parsed.status === 'missed';
      const durationSec = Number(parsed.duration || 0);
      const durStr = durationSec > 0 ? ` (${formatDuration(durationSec)})` : '';

      if (isMissed) {
        const label = isCallerMe ? 'Appel vocal sans réponse' : 'Appel vocal manqué';
        const missedSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#f87171" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" class="preview-media-svg call-missed-svg"><line x1="2" y1="2" x2="22" y2="22"/><path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-6-6 19.8 19.8 0 0 1-3.12-8.68A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"/></svg>`;
        return {
          snippet: label,
          previewHtml: `<span class="preview-media-wrap" style="color: #f87171;">${missedSvg}<span class="preview-media-label">${escapeHtml(label)}</span></span>`
        };
      }
      const label = (isCallerMe ? 'Appel vocal sortant' : 'Appel vocal entrant') + durStr;
      const callSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" class="preview-media-svg call-svg"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>`;
      return {
        snippet: label,
        previewHtml: `<span class="preview-media-wrap">${callSvg}<span class="preview-media-label">${escapeHtml(label)}</span></span>`
      };
    }

    // 2. Note vocale (Audio)
    if (parsed.type === 'audio') {
      const durSec = Number(parsed.duration || 0);
      let durText = '';
      if (durSec > 0) {
        const m = Math.floor(durSec / 60);
        const s = Math.floor(durSec % 60);
        durText = ` (${m}:${s < 10 ? '0' : ''}${s})`;
      }
      const caption = (parsed.caption || '').trim();
      const label = caption ? `Audio · ${caption}` : `Note vocale${durText}`;
      const micSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" class="preview-media-svg mic-svg"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>`;
      return {
        snippet: label,
        previewHtml: `<span class="preview-media-wrap">${micSvg}<span class="preview-media-label">${escapeHtml(label)}</span></span>`
      };
    }

    // 3. Photo / Image
    if (parsed.type === 'image') {
      const caption = (parsed.caption || '').trim();
      const label = caption ? `Photo · ${caption}` : 'Photo';
      const photoSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="preview-media-svg photo-svg"><rect width="18" height="18" x="3" y="3" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>`;
      const truncated = label.length > 32 ? label.substring(0, 32) + '...' : label;
      return {
        snippet: label,
        previewHtml: `<span class="preview-media-wrap">${photoSvg}<span class="preview-media-label">${escapeHtml(truncated)}</span></span>`
      };
    }

    // 4. Vidéo
    if (parsed.type === 'video') {
      const caption = (parsed.caption || '').trim();
      const label = caption ? `Vidéo · ${caption}` : 'Vidéo';
      const videoSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="preview-media-svg video-svg"><path d="m22 8-6 4 6 4V8Z"/><rect width="14" height="12" x="2" y="6" rx="2"/></svg>`;
      const truncated = label.length > 32 ? label.substring(0, 32) + '...' : label;
      return {
        snippet: label,
        previewHtml: `<span class="preview-media-wrap">${videoSvg}<span class="preview-media-label">${escapeHtml(truncated)}</span></span>`
      };
    }

    // 5. Document / PDF / Fichier
    if (parsed.type === 'file') {
      const fileName = (parsed.fileName || '').trim();
      const caption = (parsed.caption || '').trim();
      const isPdf = fileName.toLowerCase().endsWith('.pdf') || (parsed.mimeType && parsed.mimeType.includes('pdf'));
      const label = caption
        ? (isPdf ? `PDF · ${caption}` : `Document · ${caption}`)
        : (fileName ? (isPdf ? `PDF · ${fileName}` : `Document · ${fileName}`) : (isPdf ? 'PDF' : 'Document'));
      const docSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="preview-media-svg doc-svg"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>`;
      const truncated = label.length > 30 ? label.substring(0, 30) + '...' : label;
      return {
        snippet: label,
        previewHtml: `<span class="preview-media-wrap">${docSvg}<span class="preview-media-label">${escapeHtml(truncated)}</span></span>`
      };
    }

    // 6. Sondage
    if (parsed.type === 'poll' || parsed.pollId) {
      const q = (parsed.question || '').trim();
      const label = q ? `Sondage · ${q}` : 'Sondage';
      const pollSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="preview-media-svg poll-svg"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>`;
      const truncated = label.length > 32 ? label.substring(0, 32) + '...' : label;
      return {
        snippet: label,
        previewHtml: `<span class="preview-media-wrap">${pollSvg}<span class="preview-media-label">${escapeHtml(truncated)}</span></span>`
      };
    }

    // 7. Réunion
    if (parsed.type === 'meeting') {
      const label = (parsed.title || '').trim() ? `Réunion · ${parsed.title}` : 'Réunion';
      const meetingSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="preview-media-svg meeting-svg"><rect width="14" height="12" x="2" y="6" rx="2"/><polygon points="22 8 16 12 22 16 22 8"/></svg>`;
      const truncated = label.length > 32 ? label.substring(0, 32) + '...' : label;
      return {
        snippet: label,
        previewHtml: `<span class="preview-media-wrap">${meetingSvg}<span class="preview-media-label">${escapeHtml(truncated)}</span></span>`
      };
    }

    // 8. Tâche
    if (parsed.type === 'task_announcement' || parsed.isTaskAnnouncement || parsed.type === 'task') {
      const label = (parsed.title || '').trim() ? `Tâche · ${parsed.title}` : 'Tâche';
      const taskSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="preview-media-svg task-svg"><path d="M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10z"/><path d="m9 12 2 2 4-4"/></svg>`;
      const truncated = label.length > 32 ? label.substring(0, 32) + '...' : label;
      return {
        snippet: label,
        previewHtml: `<span class="preview-media-wrap">${taskSvg}<span class="preview-media-label">${escapeHtml(truncated)}</span></span>`
      };
    }

    // 9. Décision
    if (parsed.type === 'decision_announcement' || parsed.isDecisionAnnouncement) {
      const label = (parsed.title || '').trim() ? `Décision · ${parsed.title}` : 'Décision';
      const decSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="preview-media-svg decision-svg"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
      const truncated = label.length > 32 ? label.substring(0, 32) + '...' : label;
      return {
        snippet: label,
        previewHtml: `<span class="preview-media-wrap">${decSvg}<span class="preview-media-label">${escapeHtml(truncated)}</span></span>`
      };
    }

    // 10. Texte direct dans l'objet
    if (parsed.text) {
      const raw = String(parsed.text);
      const snippet = raw.length > 34 ? raw.substring(0, 34) + '...' : raw;
      return {
        snippet,
        previewHtml: `<span>${escapeHtml(snippet)}</span>`
      };
    }
  }

  // 11. Texte simple
  const raw = String(content || '');
  const snippet = raw.length > 34 ? raw.substring(0, 34) + '...' : raw;
  return {
    snippet,
    previewHtml: `<span>${escapeHtml(snippet)}</span>`
  };
}

function getCleanMessageDisplayText(content) {
  if (!content) return '';
  return formatConversationPreviewInfo(content).snippet;
}

function getLastMessageInfo(type, id, item) {
  let content = null;
  let timestamp = null;
  let senderId = null;
  let isRead = false;
  let isPending = false;

  if (type === 'contact') {
    const history = state.directMessages[id];
    const lastHist = (history && history.length > 0) ? history[history.length - 1] : null;
    const histTs = lastHist ? new Date(lastHist.timestamp || lastHist.created_at || 0).getTime() : 0;
    const itemTs = (item && item.last_message_time) ? new Date(item.last_message_time).getTime() : 0;

    if (lastHist && (histTs >= itemTs || !item || !item.last_message)) {
      content = lastHist.content;
      timestamp = lastHist.timestamp || lastHist.created_at;
      senderId = lastHist.senderId || lastHist.sender_id;
      isRead = Boolean(lastHist.is_read === 1 || lastHist.is_read === true || lastHist.isRead === true);
      isPending = Boolean(lastHist.isPending || lastHist.pending || lastHist.status === 'pending');
    } else if (item && item.last_message !== null && item.last_message !== undefined) {
      content = item.last_message;
      timestamp = item.last_message_time;
      senderId = item.last_sender_id;
      isRead = Boolean(item.last_is_read === 1 || item.last_is_read === true);
    } else if (item) {
      timestamp = item.created_at;
    }
  } else if (type === 'salon') {
    const history = state.salonMessages[id];
    const lastHist = (history && history.length > 0) ? history[history.length - 1] : null;
    const histTs = lastHist ? new Date(lastHist.timestamp || lastHist.created_at || 0).getTime() : 0;
    const itemTs = (item && item.last_activity) ? new Date(item.last_activity).getTime() : 0;

    if (lastHist && (histTs >= itemTs || !item || !item.last_message)) {
      content = lastHist.content;
      timestamp = lastHist.timestamp || lastHist.created_at;
      senderId = lastHist.senderId || lastHist.sender_id;
      isRead = Boolean(lastHist.is_read === 1 || lastHist.is_read === true || lastHist.isRead === true);
      isPending = Boolean(lastHist.isPending || lastHist.pending || lastHist.status === 'pending');
    } else if (item && item.last_message !== null && item.last_message !== undefined) {
      content = item.last_message;
      timestamp = item.last_activity || item.created_at;
      senderId = item.last_sender_id;
      isRead = Boolean(item.last_is_read === 1 || item.last_is_read === true);
    } else if (item) {
      timestamp = item.last_activity || item.created_at;
    }
  } else if (type === 'support') {
    content = item ? item.last_message : null;
    timestamp = item ? (item.last_message_at || item.last_activity) : null;
    senderId = item ? item.last_sender_id : null;
    isRead = Boolean(item && (item.last_is_read === 1 || item.last_is_read === true));
  }

  const isMe = Boolean(state.user && senderId && (String(senderId) === String(state.user.id) || String(senderId).startsWith('admin_')));

  let previewMeta = { snippet: '', previewHtml: '<span></span>' };
  if (content !== null && content !== undefined) {
    previewMeta = formatConversationPreviewInfo(content);
  }

  const timeStr = formatConversationTime(timestamp);

  const isRecipientOnline = (type === 'contact' || type === 'support') ? isUserOnline(id) : false;
  const isSalon = type === 'salon';

  return {
    snippet: previewMeta.snippet,
    previewHtml: previewMeta.previewHtml,
    timestamp: timestamp ? new Date(timestamp).getTime() : 0,
    timeStr,
    isMe,
    isRead,
    isPending,
    isRecipientOnline,
    isSalon
  };
}

function sortConversationsWithPin(items) {
  return items.sort((a, b) => {
    const isPinnedA = Boolean(state.pinned && state.pinned.has(String(a.id)));
    const isPinnedB = Boolean(state.pinned && state.pinned.has(String(b.id)));
    if (isPinnedA && !isPinnedB) return -1;
    if (!isPinnedA && isPinnedB) return 1;
    const timeA = a.lastInfo ? (a.lastInfo.timestamp || 0) : 0;
    const timeB = b.lastInfo ? (b.lastInfo.timestamp || 0) : 0;
    return timeB - timeA;
  });
}

window.openAvatarPreviewDialog = function (name, url, initial, type, id, e) {
  if (e && e.stopPropagation) e.stopPropagation();
  const dialog = document.getElementById('avatar-quick-dialog');
  const titleEl = document.getElementById('avatar-dialog-title');
  const imgEl = document.getElementById('avatar-dialog-img');
  const fallbackEl = document.getElementById('avatar-dialog-fallback');
  const btnChat = document.getElementById('avatar-action-chat');

  if (!dialog) return;

  window._currentAvatarPreview = { name, url, initial, type, id };

  if (titleEl) titleEl.textContent = name || 'Contact';

  if (url) {
    if (imgEl) {
      imgEl.src = url;
      imgEl.style.display = 'block';
    }
    if (fallbackEl) fallbackEl.style.display = 'none';
  } else {
    if (imgEl) imgEl.style.display = 'none';
    if (fallbackEl) {
      fallbackEl.textContent = initial || '?';
      fallbackEl.style.display = 'flex';
    }
  }

  // Action Chat
  if (btnChat) {
    btnChat.onclick = () => {
      window.closeAvatarPreviewDialog();
      if (type === 'official') {
        if (typeof window.openOfficialAnnouncementsChannel === 'function') {
          window.openOfficialAnnouncementsChannel();
        }
      } else if (type === 'contact') {
        const c = (state.contacts || []).find(item => String(item.id) === String(id));
        if (c) selectContact(c);
      } else if (type === 'salon') {
        const s = (state.salons || []).find(item => String(item.id) === String(id));
        if (s) selectSalon(s);
      } else if (type === 'support') {
        if (typeof window.openSupportConversationBySenderId === 'function') {
          window.openSupportConversationBySenderId(id);
        }
      }
    };
  }


  dialog.style.display = 'flex';
  if (navigator.vibrate) { try { navigator.vibrate(12); } catch (err) { } }
};

window.closeAvatarPreviewDialog = function () {
  const dialog = document.getElementById('avatar-quick-dialog');
  if (dialog) dialog.style.display = 'none';
  window._currentAvatarPreview = null;
};

window.zoomAvatarFull = function () {
  if (window._currentAvatarPreview && window._currentAvatarPreview.url) {
    const { url, name } = window._currentAvatarPreview;
    window.closeAvatarPreviewDialog();
    if (typeof window.openLightbox === 'function') {
      window.openLightbox(url, name);
    }
  }
};

function renderConversationCardHtml({ type, id, title, avatarInitial, avatarUrl, isOnline, isActive, unreadCount, categoryTag, categoryClass, lastInfo }) {
  const eyeHtml = lastInfo.isMe ? renderEyeStatusHtml(lastInfo.isRead, lastInfo.isPending, lastInfo.isRecipientOnline, lastInfo.isSalon) : '';
  const isUnreadMsg = !lastInfo.isMe && unreadCount > 0;
  const timeClass = unreadCount > 0 ? 'contact-time-text has-unread' : 'contact-time-text';
  const previewClass = isUnreadMsg ? 'contact-preview-box unread-text' : 'contact-preview-box';

  let avatarClass = 'contact-avatar-box';
  let badgeOnline = isOnline ? `<div class="micro-dot online" title="En ligne"></div>` : '';

  if (type === 'salon') {
    avatarClass = 'salon-icon-box';
    badgeOnline = '';
  } else if (type === 'support') {
    avatarClass = 'contact-avatar-box sos';
    badgeOnline = isOnline ? `<div class="micro-dot online" title="En ligne (Widget actif)"></div>` : '';
  }

  const categoryTagHtml = categoryTag ? `<span class="conversation-category-tag ${categoryClass}">${categoryTag}</span>` : '';
  const unreadBadgeHtml = unreadCount > 0 ? `<span class="contact-unread-badge">${unreadCount > 99 ? '99+' : unreadCount}</span>` : '';
  const isPinned = Boolean(state.pinned && state.pinned.has(String(id)));
  const pinIconHtml = isPinned ? `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" style="color: #34d399; margin-left: 3px; flex-shrink: 0;" title="Épinglé en haut"><line x1="12" y1="17" x2="12" y2="22"></line><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.89A2 2 0 0 1 15 10.77V7h1a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v1a1 1 0 0 0 1 1h1v3.77a2 2 0 0 1-1.11 1.79l-1.78.89A2 2 0 0 0 5 15.24Z"></path></svg>` : '';

  const avatarContentHtml = avatarUrl
    ? `<img src="${escapeHtml(avatarUrl)}" class="contact-avatar-img" alt="${escapeHtml(title)}" onerror="this.style.display='none'; if (this.nextElementSibling) this.nextElementSibling.style.display='flex';"><span class="avatar-fallback" style="display:none;">${avatarInitial}</span>`
    : `<span>${avatarInitial}</span>`;

  const avatarClickAttr = `onclick="event.stopPropagation(); window.openAvatarPreviewDialog('${escapeHtml(title).replace(/'/g, "\\'")}', '${avatarUrl ? escapeHtml(avatarUrl).replace(/'/g, "\\'") : ''}', '${escapeHtml(avatarInitial)}', '${type}', '${id}', event)"`;

  return `
    <div class="${avatarClass}" ${avatarClickAttr} title="Voir la photo de profil">
      ${avatarContentHtml}
      ${badgeOnline}
    </div>
    <div class="contact-details">
      <div class="contact-row-top">
        <div style="display: flex; align-items: center; min-width: 0; gap: 4px; overflow: hidden;">
          <span class="contact-name-text">${escapeHtml(title)}</span>
          ${pinIconHtml}
          ${categoryTagHtml}
        </div>
        <span class="${timeClass}">${escapeHtml(lastInfo.timeStr || '')}</span>
      </div>
      <div class="contact-row-bottom">
        <div class="${previewClass}">
          ${eyeHtml}
          ${lastInfo.previewHtml || `<span>${escapeHtml(lastInfo.snippet || '')}</span>`}
        </div>
        ${unreadBadgeHtml}
      </div>
    </div>
    <div class="contact-card-actions">
      <button type="button" class="btn-card-more" onclick="event.preventDefault(); event.stopPropagation(); window.openConversationMenu('${type}', '${id}', '${escapeHtml(title).replace(/'/g, "\\'")}', event)" title="Options de discussion">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
          <circle cx="12" cy="5" r="2"></circle>
          <circle cx="12" cy="12" r="2"></circle>
          <circle cx="12" cy="19" r="2"></circle>
        </svg>
      </button>
    </div>
  `;
}

function renderAllConversationsList() {
  const container = document.getElementById('all-list-container');
  if (!container || state.activeTab !== 'all') return;

  container.innerHTML = '';

  // Render prominent Pending Contact Requests banner if any
  if (state.pendingContactRequests && state.pendingContactRequests.length > 0) {
    const reqBanner = document.createElement('div');
    reqBanner.className = 'pending-requests-banner';
    const reqCount = state.pendingContactRequests.length;
    reqBanner.innerHTML = `
      <div class="pending-requests-banner-content">
        <div class="pending-banner-icon">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path>
            <circle cx="8.5" cy="7" r="4"></circle>
            <line x1="20" y1="8" x2="20" y2="14"></line>
            <line x1="23" y1="11" x2="17" y2="11"></line>
          </svg>
        </div>
        <div class="pending-banner-text">
          <strong>${reqCount} demande${reqCount > 1 ? 's' : ''} de contact reçue${reqCount > 1 ? 's' : ''}</strong>
          <span>Cliquez pour confirmer ou refuser</span>
        </div>
      </div>
      <button type="button" class="btn-pending-banner-action">Voir (${reqCount})</button>
    `;
    reqBanner.addEventListener('click', () => {
      showModal('add-contact-modal');
      switchAddContactModalTab('requests');
    });
    container.appendChild(reqBanner);
  }

  const allItems = [];

  // Add Official Read-Only Announcements Channel if active announcements exist
  const officialItem = getOfficialChannelCardItem();
  if (officialItem) {
    allItems.push(officialItem);
  }

  // Add Direct Contacts (excluding archived)
  (state.contacts || []).forEach(c => {
    if (state.archived && state.archived.has(String(c.id))) return;
    const lastInfo = getLastMessageInfo('contact', c.id, c);
    const unreadCount = state.unreadCounts[c.id] || 0;
    const isOnline = state.onlineUserIds.includes(c.id);
    allItems.push({
      type: 'contact',
      id: c.id,
      title: c.display_name || c.username,
      rawItem: c,
      avatarInitial: (c.display_name || c.username || '?').charAt(0).toUpperCase(),
      avatarUrl: c.avatar_url || c.avatarUrl || null,
      isOnline,
      unreadCount,
      categoryTag: '',
      categoryClass: '',
      lastInfo
    });
  });

  // Add Salons (excluding archived)
  (state.salons || []).forEach(s => {
    if (state.archived && state.archived.has(String(s.id))) return;
    const lastInfo = getLastMessageInfo('salon', s.id, s);
    const unreadCount = state.unreadSalonCounts[s.id] || 0;
    allItems.push({
      type: 'salon',
      id: s.id,
      title: formatSalonName(s.name),
      rawItem: s,
      avatarInitial: '#',
      avatarUrl: s.avatar_url || null,
      isOnline: false,
      unreadCount,
      categoryTag: 'Salon',
      categoryClass: 'salon',
      lastInfo
    });
  });

  // Add Support SOS if Admin (excluding archived)
  if (state.user && state.user.role === 'admin') {
    (state.supportConversations || []).forEach(conv => {
      if (state.archived && state.archived.has(String(conv.sender_id))) return;
      const lastInfo = getLastMessageInfo('support', conv.sender_id, conv);
      const unreadCount = conv.unread_count || 0;
      const title = (conv.sender_name && conv.sender_name.trim()) ? conv.sender_name : (conv.sender_id || 'Étudiant');
      const isOnline = isUserOnline(conv.sender_id);
      allItems.push({
        type: 'support',
        id: conv.sender_id,
        title,
        rawItem: conv,
        avatarInitial: title.charAt(0).toUpperCase(),
        isOnline,
        unreadCount,
        categoryTag: 'SOS',
        categoryClass: 'support',
        lastInfo
      });
    });
  }

  if (allItems.length === 0) {
    const emptyDiv = document.createElement('div');
    emptyDiv.style.cssText = 'padding: 2rem 1.5rem; font-size: 0.85rem; color: var(--text-dim); text-align: center; line-height: 1.5;';
    emptyDiv.innerHTML = `
      Aucune conversation pour le moment.<br>
      Utilisez le bouton <strong>Connexions</strong> ci-dessus pour inviter vos amis ou créer un Salon.
    `;
    container.appendChild(emptyDiv);
    return;
  }

  // Filter with Search query
  const query = (state.searchQuery || '').trim().toLowerCase();
  let filteredItems = allItems;
  if (query) {
    filteredItems = allItems.filter(item => {
      return item.title.toLowerCase().includes(query) ||
        (item.lastInfo && item.lastInfo.snippet.toLowerCase().includes(query));
    });
  }

  sortConversationsWithPin(filteredItems);

  filteredItems.forEach(item => {
    let isActive = false;
    if (item.type === 'official') isActive = Boolean(state.activeOfficialChannel);
    else if (item.type === 'contact') isActive = state.activeContact && String(state.activeContact.id) === String(item.id);
    else if (item.type === 'salon') isActive = state.activeSalon && String(state.activeSalon.id) === String(item.id);
    else if (item.type === 'support') isActive = state.activeSupportSession && String(state.activeSupportSession) === String(item.id);

    const card = document.createElement('div');
    card.className = `contact-card ${isActive ? 'active' : ''}`;
    card.dataset.userId = item.id;
    card.innerHTML = renderConversationCardHtml({
      type: item.type,
      id: item.id,
      title: item.title,
      avatarInitial: item.avatarInitial,
      avatarUrl: item.avatarUrl || null,
      isOnline: item.isOnline,
      isActive,
      unreadCount: item.unreadCount,
      categoryTag: item.categoryTag,
      categoryClass: item.categoryClass,
      lastInfo: item.lastInfo
    });

    card.addEventListener('click', () => {
      if (item.type === 'official') window.openOfficialAnnouncementsChannel();
      else if (item.type === 'contact') selectContact(item.rawItem);
      else if (item.type === 'salon') selectSalon(item.rawItem);
      else if (item.type === 'support') window.openSupportConversationBySenderId(item.rawItem.sender_id);
    });

    container.appendChild(card);
  });
}

function renderUnreadConversationsList() {
  const container = document.getElementById('unread-list-container');
  if (!container || state.activeTab !== 'unread') return;

  container.innerHTML = '';

  const unreadItems = [];

  const officialItem = getOfficialChannelCardItem();
  if (officialItem && officialItem.unreadCount > 0) {
    unreadItems.push(officialItem);
  }

  // Direct Contacts
  (state.contacts || []).forEach(c => {
    if (state.archived && state.archived.has(String(c.id))) return;
    const unreadCount = state.unreadCounts[c.id] || 0;
    if (unreadCount > 0) {
      const lastInfo = getLastMessageInfo('contact', c.id, c);
      const isOnline = state.onlineUserIds.includes(c.id);
      unreadItems.push({
        type: 'contact',
        id: c.id,
        title: c.display_name || c.username,
        rawItem: c,
        avatarInitial: (c.display_name || c.username || '?').charAt(0).toUpperCase(),
        avatarUrl: c.avatar_url || c.avatarUrl || null,
        isOnline,
        unreadCount,
        categoryTag: '',
        categoryClass: '',
        lastInfo
      });
    }
  });

  // Salons
  (state.salons || []).forEach(s => {
    if (state.archived && state.archived.has(String(s.id))) return;
    const unreadCount = state.unreadSalonCounts[s.id] || 0;
    if (unreadCount > 0) {
      const lastInfo = getLastMessageInfo('salon', s.id, s);
      unreadItems.push({
        type: 'salon',
        id: s.id,
        title: formatSalonName(s.name),
        rawItem: s,
        avatarInitial: '#',
        avatarUrl: s.avatar_url || null,
        isOnline: false,
        unreadCount,
        categoryTag: 'Salon',
        categoryClass: 'salon',
        lastInfo
      });
    }
  });

  // Support SOS
  if (state.user && state.user.role === 'admin') {
    (state.supportConversations || []).forEach(conv => {
      if (state.archived && state.archived.has(String(conv.sender_id))) return;
      const unreadCount = conv.unread_count || 0;
      if (unreadCount > 0) {
        const lastInfo = getLastMessageInfo('support', conv.sender_id, conv);
        const title = (conv.sender_name && conv.sender_name.trim()) ? conv.sender_name : (conv.sender_id || 'Étudiant');
        const isOnline = isUserOnline(conv.sender_id);
        unreadItems.push({
          type: 'support',
          id: conv.sender_id,
          title,
          rawItem: conv,
          avatarInitial: title.charAt(0).toUpperCase(),
          isOnline,
          unreadCount,
          categoryTag: 'SOS',
          categoryClass: 'support',
          lastInfo
        });
      }
    });
  }

  if (unreadItems.length === 0) {
    const emptyDiv = document.createElement('div');
    emptyDiv.style.cssText = 'padding: 2.5rem 1.5rem; font-size: 0.85rem; color: var(--text-dim); text-align: center; line-height: 1.5;';
    emptyDiv.innerHTML = `
      <div style="font-size: 1.8rem; margin-bottom: 0.5rem;">✨</div>
      <strong>Aucun message non lu</strong><br>
      Vous êtes parfaitement à jour dans toutes vos discussions !
    `;
    container.appendChild(emptyDiv);
    return;
  }

  // Filter with Search query
  const query = (state.searchQuery || '').trim().toLowerCase();
  let filteredItems = unreadItems;
  if (query) {
    filteredItems = unreadItems.filter(item => {
      return item.title.toLowerCase().includes(query) ||
        (item.lastInfo && item.lastInfo.snippet.toLowerCase().includes(query));
    });
  }

  sortConversationsWithPin(filteredItems);

  filteredItems.forEach(item => {
    let isActive = false;
    if (item.type === 'official') isActive = Boolean(state.activeOfficialChannel);
    else if (item.type === 'contact') isActive = state.activeContact && String(state.activeContact.id) === String(item.id);
    else if (item.type === 'salon') isActive = state.activeSalon && String(state.activeSalon.id) === String(item.id);
    else if (item.type === 'support') isActive = state.activeSupportSession && String(state.activeSupportSession) === String(item.id);

    const card = document.createElement('div');
    card.className = `contact-card ${isActive ? 'active' : ''}`;
    card.dataset.userId = item.id;
    card.innerHTML = renderConversationCardHtml({
      type: item.type,
      id: item.id,
      title: item.title,
      avatarInitial: item.avatarInitial,
      avatarUrl: item.avatarUrl || null,
      isOnline: item.isOnline,
      isActive,
      unreadCount: item.unreadCount,
      categoryTag: item.categoryTag,
      categoryClass: item.categoryClass,
      lastInfo: item.lastInfo
    });

    card.addEventListener('click', () => {
      if (item.type === 'official') window.openOfficialAnnouncementsChannel();
      else if (item.type === 'contact') selectContact(item.rawItem);
      else if (item.type === 'salon') selectSalon(item.rawItem);
      else if (item.type === 'support') window.openSupportConversationBySenderId(item.rawItem.sender_id);
    });

    container.appendChild(card);
  });
}

function renderArchivedConversationsList() {
  const container = document.getElementById('archived-list-container');
  if (!container || state.activeTab !== 'archived') return;

  container.innerHTML = '';

  const archivedItems = [];

  // Direct Contacts
  (state.contacts || []).forEach(c => {
    if (state.archived && state.archived.has(String(c.id))) {
      const lastInfo = getLastMessageInfo('contact', c.id, c);
      const unreadCount = state.unreadCounts[c.id] || 0;
      const isOnline = state.onlineUserIds.includes(c.id);
      archivedItems.push({
        type: 'contact',
        id: c.id,
        title: c.display_name || c.username,
        rawItem: c,
        avatarInitial: (c.display_name || c.username || '?').charAt(0).toUpperCase(),
        avatarUrl: c.avatar_url || c.avatarUrl || null,
        isOnline,
        unreadCount,
        categoryTag: 'Archivé',
        categoryClass: '',
        lastInfo
      });
    }
  });

  // Salons
  (state.salons || []).forEach(s => {
    if (state.archived && state.archived.has(String(s.id))) {
      const lastInfo = getLastMessageInfo('salon', s.id, s);
      const unreadCount = state.unreadSalonCounts[s.id] || 0;
      archivedItems.push({
        type: 'salon',
        id: s.id,
        title: formatSalonName(s.name),
        rawItem: s,
        avatarInitial: '#',
        avatarUrl: s.avatar_url || null,
        isOnline: false,
        unreadCount,
        categoryTag: 'Archivé',
        categoryClass: 'salon',
        lastInfo
      });
    }
  });

  // Support SOS
  if (state.user && state.user.role === 'admin') {
    (state.supportConversations || []).forEach(conv => {
      if (state.archived && state.archived.has(String(conv.sender_id))) {
        const lastInfo = getLastMessageInfo('support', conv.sender_id, conv);
        const unreadCount = conv.unread_count || 0;
        const title = (conv.sender_name && conv.sender_name.trim()) ? conv.sender_name : (conv.sender_id || 'Étudiant');
        const isOnline = isUserOnline(conv.sender_id);
        archivedItems.push({
          type: 'support',
          id: conv.sender_id,
          title,
          rawItem: conv,
          avatarInitial: title.charAt(0).toUpperCase(),
          isOnline,
          unreadCount,
          categoryTag: 'Archivé',
          categoryClass: 'support',
          lastInfo
        });
      }
    });
  }

  if (archivedItems.length === 0) {
    const emptyDiv = document.createElement('div');
    emptyDiv.style.cssText = 'padding: 2.5rem 1.5rem; font-size: 0.85rem; color: var(--text-dim); text-align: center; line-height: 1.5;';
    emptyDiv.innerHTML = `
      <div style="font-size: 1.8rem; margin-bottom: 0.5rem;">🗄️</div>
      <strong>Aucune discussion archivée</strong><br>
      Utilisez le menu <strong>⋮</strong> sur une discussion pour l'archiver et désencombrer votre boîte de réception.
    `;
    container.appendChild(emptyDiv);
    return;
  }

  // Filter with Search query
  const query = (state.searchQuery || '').trim().toLowerCase();
  let filteredItems = archivedItems;
  if (query) {
    filteredItems = archivedItems.filter(item => {
      return item.title.toLowerCase().includes(query) ||
        (item.lastInfo && item.lastInfo.snippet.toLowerCase().includes(query));
    });
  }

  // Sort by latest timestamp descending
  filteredItems.sort((a, b) => (b.lastInfo.timestamp || 0) - (a.lastInfo.timestamp || 0));

  filteredItems.forEach(item => {
    let isActive = false;
    if (item.type === 'official') isActive = Boolean(state.activeOfficialChannel);
    else if (item.type === 'contact') isActive = state.activeContact && String(state.activeContact.id) === String(item.id);
    else if (item.type === 'salon') isActive = state.activeSalon && String(state.activeSalon.id) === String(item.id);
    else if (item.type === 'support') isActive = state.activeSupportSession && String(state.activeSupportSession) === String(item.id);

    const card = document.createElement('div');
    card.className = `contact-card ${isActive ? 'active' : ''}`;
    card.dataset.userId = item.id;
    card.innerHTML = renderConversationCardHtml({
      type: item.type,
      id: item.id,
      title: item.title,
      avatarInitial: item.avatarInitial,
      avatarUrl: item.avatarUrl || null,
      isOnline: item.isOnline,
      isActive,
      unreadCount: item.unreadCount,
      categoryTag: item.categoryTag,
      categoryClass: item.categoryClass,
      lastInfo: item.lastInfo
    });

    card.addEventListener('click', () => {
      if (item.type === 'official') window.openOfficialAnnouncementsChannel();
      else if (item.type === 'contact') selectContact(item.rawItem);
      else if (item.type === 'salon') selectSalon(item.rawItem);
      else if (item.type === 'support') window.openSupportConversationBySenderId(item.rawItem.sender_id);
    });

    container.appendChild(card);
  });
}

function renderContactsList() {
  const container = document.getElementById('contacts-list-container');
  if (!container || state.activeTab !== 'contacts') return;

  container.innerHTML = '';

  // Render prominent Pending Contact Requests banner if any
  if (state.pendingContactRequests && state.pendingContactRequests.length > 0) {
    const reqBanner = document.createElement('div');
    reqBanner.className = 'pending-requests-banner';
    const reqCount = state.pendingContactRequests.length;
    reqBanner.innerHTML = `
      <div class="pending-requests-banner-content">
        <div class="pending-banner-icon">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path>
            <circle cx="8.5" cy="7" r="4"></circle>
            <line x1="20" y1="8" x2="20" y2="14"></line>
            <line x1="23" y1="11" x2="17" y2="11"></line>
          </svg>
        </div>
        <div class="pending-banner-text">
          <strong>${reqCount} demande${reqCount > 1 ? 's' : ''} de contact reçue${reqCount > 1 ? 's' : ''}</strong>
          <span>Cliquez pour confirmer ou refuser</span>
        </div>
      </div>
      <button type="button" class="btn-pending-banner-action">Voir (${reqCount})</button>
    `;
    reqBanner.addEventListener('click', () => {
      showModal('add-contact-modal');
      switchAddContactModalTab('requests');
    });
    container.appendChild(reqBanner);
  }

  // Exclude archived contacts
  const nonArchivedContacts = (state.contacts || []).filter(c => !state.archived || !state.archived.has(String(c.id)));

  if (nonArchivedContacts.length === 0) {
    const emptyDiv = document.createElement('div');
    emptyDiv.style.cssText = 'padding: 2rem 1.5rem; font-size: 0.85rem; color: var(--text-dim); text-align: center; line-height: 1.5;';
    emptyDiv.innerHTML = `
      Aucun contact pour le moment.<br>
      Cliquez sur l'icône <strong>Connexions</strong> en haut pour partager votre QR Code ou ajouter un ami par @pseudo.
    `;
    container.appendChild(emptyDiv);
    return;
  }

  const query = (state.searchQuery || '').trim().toLowerCase();
  let contactsToRender = [...nonArchivedContacts];

  if (query) {
    contactsToRender = contactsToRender.filter(c => {
      const name = (c.display_name || c.username || '').toLowerCase();
      const username = (c.username || '').toLowerCase();
      const lastInfo = getLastMessageInfo('contact', c.id, c);
      return name.includes(query) || username.includes(query) || (lastInfo.snippet || '').toLowerCase().includes(query);
    });
  }

  // Pre-calculate lastInfo and sort with Pin
  const contactObjects = contactsToRender.map(c => {
    const lastInfo = getLastMessageInfo('contact', c.id, c);
    return { id: c.id, rawItem: c, lastInfo };
  });

  sortConversationsWithPin(contactObjects);

  if (contactObjects.length === 0) {
    container.innerHTML = `
      <div style="padding: 1.5rem; font-size: 0.85rem; color: var(--text-dim); text-align: center;">
        Aucune discussion trouvée pour "${escapeHtml(state.searchQuery)}"
      </div>
    `;
    return;
  }

  contactObjects.forEach(obj => {
    const c = obj.rawItem;
    const isOnline = state.onlineUserIds.includes(c.id);
    const isActive = state.activeContact && String(state.activeContact.id) === String(c.id);
    const unreadCount = state.unreadCounts[c.id] || 0;
    const lastInfo = obj.lastInfo;
    const initial = (c.display_name || c.username || '?').charAt(0).toUpperCase();

    const item = document.createElement('div');
    item.className = `contact-card ${isActive ? 'active' : ''}`;
    item.dataset.userId = c.id;
    item.innerHTML = renderConversationCardHtml({
      type: 'contact',
      id: c.id,
      title: c.display_name || c.username,
      avatarInitial: initial,
      avatarUrl: c.avatar_url || c.avatarUrl || null,
      isOnline,
      isActive,
      unreadCount,
      categoryTag: '',
      categoryClass: '',
      lastInfo
    });

    item.addEventListener('click', () => {
      selectContact(c);
    });

    container.appendChild(item);
  });
}

function showEmptyFeed(show, text = 'Choisissez un contact dans la liste pour démarrer votre échange 100% privé.') {
  const feed = document.getElementById('messages-feed');
  const composer = document.getElementById('chat-input-area');
  if (!feed) return;

  if (show) {
    const nameEl = document.getElementById('active-contact-name');
    if (nameEl) nameEl.textContent = 'Sélectionnez une discussion';
    const statusEl = document.getElementById('active-contact-status');
    if (statusEl) {
      statusEl.textContent = '';
      statusEl.style.display = 'none';
    }
    const avatarEl = document.getElementById('active-contact-avatar');
    if (avatarEl) avatarEl.textContent = '?';
    const inputEl = document.getElementById('message-input');
    if (inputEl) inputEl.placeholder = 'Écrire un message...';

    feed.innerHTML = `
      <div class="empty-state" id="empty-feed-placeholder">
        <div class="empty-icon">
          <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
          </svg>
        </div>
        <h3>Messagerie Privée Sécurisée</h3>
        <p>${escapeHtml(text)}</p>
        <button type="button" class="btn-empty-return-mobile" onclick="if(typeof window.closeMobileChat==='function'){window.closeMobileChat();}const b=document.getElementById('btn-back-to-contacts');if(b)b.click();">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="19" y1="12" x2="5" y2="12"></line>
            <polyline points="12 19 5 12 12 5"></polyline>
          </svg>
          <span>Retour aux discussions</span>
        </button>
      </div>
    `;
    if (composer) composer.style.display = 'none';
  } else {
    if (composer) composer.style.display = 'block';
  }

  const btnRefreshChat = document.getElementById('btn-refresh-chat');
  if (btnRefreshChat) {
    btnRefreshChat.style.display = show ? 'none' : 'flex';
  }
}

function selectContact(contact) {
  if (!contact) return;
  if (typeof window.saveActiveDraft === 'function') window.saveActiveDraft();
  if (typeof window.closeInChatSearch === 'function') window.closeInChatSearch();
  state.isInitialFeedLoading = true;

  if (state.socket) {
    if (state.activeSalon) {
      state.socket.emit('leave_active_chat', { partnerId: state.activeSalon.id });
    }
    if (state.activeContact && String(state.activeContact.id) !== String(contact.id)) {
      state.socket.emit('leave_active_chat', { partnerId: state.activeContact.id });
    }
    state.socket.emit('enter_active_chat', { partnerId: contact.id });
  }

  hideMentionsPopover();
  state.activeOfficialChannel = false;
  resetOfficialChannelBannerState();
  state.activeContact = contact;
  state.activeSalon = null;
  state.activeSalonMembers = [];
  state.activeSupportSession = null;
  markConversationReadLocally({ contactId: contact.id, emitToServer: true });
  if (typeof syncActiveChatToServiceWorker === 'function') {
    syncActiveChatToServiceWorker({ contactId: contact.id, isVisible: true });
  }
  if (typeof dismissPushNotificationForChat === 'function') {
    dismissPushNotificationForChat({ contactId: contact.id });
  }
  localStorage.setItem('digicom_active_contact', contact.id);
  localStorage.removeItem('digicom_active_salon');

  // Reset scroll unread badge
  const scrollBadge = document.getElementById('scroll-unread-badge');
  if (scrollBadge) {
    scrollBadge.textContent = '0';
    scrollBadge.style.display = 'none';
  }

  // Open mobile chat view
  openMobileChat();

  // Immediately clear feed container so no messages from previous contact remain visible
  const feed = document.getElementById('messages-feed');
  if (feed) {
    feed.innerHTML = '';
  }

  // Update top bar avatar initial & names
  const avatarEl = document.getElementById('active-contact-avatar');
  if (avatarEl) {
    const initial = (contact.display_name || contact.username || '?').charAt(0).toUpperCase();
    const avUrl = contact.avatar_url || contact.avatarUrl;
    if (avUrl) {
      avatarEl.innerHTML = `<img src="${escapeHtml(avUrl)}" class="chat-header-avatar-img" alt="${escapeHtml(contact.display_name || contact.username)}" onerror="this.onerror=null; this.replaceWith('${initial}');">`;
    } else {
      avatarEl.textContent = initial;
    }
    avatarEl.style.cursor = 'pointer';
    avatarEl.removeAttribute('title');
    avatarEl.onclick = null;
  }
  const nameEl = document.getElementById('active-contact-name');
  if (nameEl) {
    nameEl.textContent = contact.display_name || contact.username;
  }
  const statusEl = document.getElementById('active-contact-status');
  if (statusEl) {
    statusEl.textContent = '';
    statusEl.style.display = 'none';
  }
  const headerInfo = document.getElementById('active-contact-info');
  if (headerInfo) {
    headerInfo.title = 'Cliquez pour voir les médias et documents partagés';
    headerInfo.style.cursor = 'pointer';
  }
  updateActiveContactStatus();

  // Update composer placeholder
  const inputEl = document.getElementById('message-input');
  if (inputEl) {
    const cleanHandle = String(contact.username || contact.display_name || '').trim().replace(/^@+/, '');
    inputEl.placeholder = cleanHandle ? `Écrire à @${cleanHandle}...` : 'Écrire un message...';
  }
  if (typeof window.restoreActiveDraft === 'function') {
    window.restoreActiveDraft();
  }

  // Show composer
  const composer = document.getElementById('chat-input-area');
  if (composer) composer.style.display = 'block';

  // Strictly hide all Salon-specific tools in 1-on-1 private chat
  const btnCreatePoll = document.getElementById('btn-create-poll');
  if (btnCreatePoll) btnCreatePoll.style.display = 'none';
  const btnSalonMeeting = document.getElementById('btn-salon-meeting');
  if (btnSalonMeeting) btnSalonMeeting.style.display = 'none';

  ['menu-item-files', 'menu-item-members', 'menu-item-salon-meeting', 'menu-item-salon-tasks', 'menu-item-salon-broadcast', 'menu-item-salon-search', 'menu-item-salon-decisions', 'menu-item-salon-caisse'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  });

  // Show Direct 1-on-1 items in 3-dots dropdown
  ['menu-item-direct-contract', 'menu-item-direct-deadlines', 'menu-item-direct-privacy', 'menu-item-direct-payments', 'menu-item-direct-files'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = 'flex';
  });

  renderCurrentActiveTabFeed();
  updateAllTabsBadges();
  const btnRefreshChat = document.getElementById('btn-refresh-chat');
  if (btnRefreshChat) btnRefreshChat.style.display = 'flex';
  loadDirectHistory(contact.id);
  loadPinnedMessageForActiveChat();
}

function formatLastActiveText(rawTimestamp, privacySetting = 'contacts', contactId = null) {
  if (!rawTimestamp || privacySetting === 'nobody') return '';

  if (privacySetting === 'contacts' && contactId) {
    const targetClean = String(contactId).replace(/^admin_/, '');
    const isContact = Array.isArray(state.contacts) && state.contacts.some(c => {
      const cClean = String(c.id || '').replace(/^admin_/, '');
      return cClean === targetClean;
    });
    if (!isContact) return '';
  }

  const d = safeParseDate(rawTimestamp);
  if (!d || isNaN(d.getTime())) return '';

  const now = new Date();
  const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  const isToday = d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear();

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday = d.getDate() === yesterday.getDate() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getFullYear() === yesterday.getFullYear();

  if (isToday) {
    return `En ligne ce jour à ${timeStr}`;
  } else if (isYesterday) {
    return `En ligne hier à ${timeStr}`;
  } else {
    const dayStr = String(d.getDate()).padStart(2, '0');
    const monthStr = String(d.getMonth() + 1).padStart(2, '0');
    return `En ligne le ${dayStr}/${monthStr} à ${timeStr}`;
  }
}

function updateActiveContactStatus() {
  const dotEl = document.getElementById('active-contact-status-dot');
  const statusEl = document.getElementById('active-contact-status');
  if (!dotEl) return;

  if (!state.activeContact) {
    dotEl.className = 'status-dot-overlay offline';
    if (statusEl) {
      statusEl.textContent = '';
      statusEl.style.display = 'none';
      statusEl.className = '';
    }
    return;
  }

  const isOnline = Boolean(state.onlineUserIds && state.onlineUserIds.includes(state.activeContact.id));
  dotEl.className = `status-dot-overlay ${isOnline ? 'online' : 'offline'}`;
  dotEl.removeAttribute('title');

  if (statusEl && state.activeContact && !statusEl.dataset.isTyping) {
    if (isOnline) {
      statusEl.textContent = 'En ligne';
      statusEl.style.display = 'inline-flex';
      statusEl.className = 'active-contact-online-status';
    } else {
      const lastActiveRaw = state.activeContact.last_active_at || state.activeContact.lastActive;
      const privacy = state.activeContact.privacy_last_seen || state.activeContact.privacyLastSeen || 'contacts';

      const formatted = formatLastActiveText(lastActiveRaw, privacy, state.activeContact.id);
      if (formatted) {
        statusEl.textContent = formatted;
        statusEl.style.display = 'inline-flex';
        statusEl.className = 'active-contact-lastseen-status';
      } else {
        statusEl.textContent = '';
        statusEl.style.display = 'none';
        statusEl.className = '';
      }
    }
  }
}

async function loadDirectHistory(targetUserId, loadMore = false) {
  const feed = document.getElementById('messages-feed');

  if (!state.feedPagination) {
    state.feedPagination = {};
  }
  const pag = state.feedPagination[targetUserId] || { hasMore: true, isLoading: false, oldestTimestamp: null };
  state.feedPagination[targetUserId] = pag;

  if (loadMore) {
    const now = Date.now();
    if (pag.isLoading || !pag.hasMore || !pag.oldestTimestamp || (pag.lastLoadTime && now - pag.lastLoadTime < 800)) return;
    pag.isLoading = true;
    pag.lastLoadTime = now;
    try {
      const res = await authFetch(`/api/history/direct/${targetUserId}?limit=20&before=${encodeURIComponent(pag.oldestTimestamp)}`);
      if (res.ok) {
        const data = await res.json();
        const olderMsgs = data.messages || [];
        if (olderMsgs.length < 20) {
          pag.hasMore = false;
        }
        if (olderMsgs.length > 0) {
          pag.oldestTimestamp = olderMsgs[0].timestamp;
          state.directMessages[targetUserId] = [...olderMsgs, ...(state.directMessages[targetUserId] || [])];
          if (window.digiStore) {
            window.digiStore.saveMessagesBatch(olderMsgs).catch(() => { });
          }
          prependOlderMessagesToFeed(olderMsgs);
        }
      }
    } catch (e) {
      console.error('[-] Error loading older direct messages:', e);
    } finally {
      pag.isLoading = false;
    }
    return;
  }

  // Initial load of 20 messages
  pag.hasMore = true;
  pag.isLoading = false;

  // 1. Instant local offline load from IndexedDB (first 20)
  if (window.digiStore && state.user) {
    try {
      const cachedMsgs = await window.digiStore.getMessages(state.user.id, targetUserId, 20);
      if (cachedMsgs && cachedMsgs.length > 0) {
        state.directMessages[targetUserId] = cachedMsgs;
        pag.oldestTimestamp = cachedMsgs[0].timestamp;
        if (state.activeContact && String(state.activeContact.id) === String(targetUserId)) {
          renderDirectFeed(targetUserId);
        }
      }
    } catch (e) { }
  }

  if (feed && (!state.directMessages[targetUserId] || state.directMessages[targetUserId].length === 0)) {
    feed.innerHTML = typeof window.buildChatFeedSkeleton === 'function' ? window.buildChatFeedSkeleton() : '';
  }

  try {
    const res = await authFetch(`/api/history/direct/${targetUserId}?limit=20`);
    if (res.ok) {
      const data = await res.json();
      const newMsgs = data.messages || [];

      // Reconcile: compare message IDs to avoid destroying and rebuilding DOM if identical,
      // while ALWAYS clearing any temporary skeleton loader (including empty/virgin chats)
      const currentIds = (state.directMessages[targetUserId] || []).map(m => m.id).join(',');
      const incomingIds = newMsgs.map(m => m.id).join(',');
      const hasSkeleton = Boolean(feed && feed.querySelector('.skeleton-chat-feed'));
      const hasChanged = currentIds !== incomingIds || hasSkeleton || newMsgs.length === 0;

      state.directMessages[targetUserId] = newMsgs;
      state.unreadCounts[targetUserId] = 0;
      if (newMsgs.length > 0) {
        pag.oldestTimestamp = newMsgs[0].timestamp;
        if (newMsgs.length < 20) pag.hasMore = false;
        updateCachedContactPreview(targetUserId, newMsgs[newMsgs.length - 1], { unreadCount: 0 });
      } else {
        pag.hasMore = false;
        updateCachedContactPreview(targetUserId, null, { unreadCount: 0 });
      }
      if (window.digiStore) {
        window.digiStore.saveMessagesBatch(newMsgs).catch(() => { });
        window.digiStore.pruneOldMessages().catch(() => { });
      }
      renderCurrentActiveTabFeed();
      updateAllTabsBadges();
      if (hasChanged && state.activeContact && String(state.activeContact.id) === String(targetUserId)) {
        renderDirectFeed(targetUserId);
        updateActiveContactStatus();
      } else {
        setTimeout(() => {
          state.isInitialFeedLoading = false;
        }, 300);
      }
    }
  } catch (err) {
    console.error('[-] Error loading direct history from network:', err);
    if (feed && feed.querySelector('.skeleton-chat-feed') && state.activeContact && String(state.activeContact.id) === String(targetUserId)) {
      renderDirectFeed(targetUserId);
    }
    state.isInitialFeedLoading = false;
  }
}

function safeParseDate(dateInput) {
  if (!dateInput) return new Date();
  if (dateInput instanceof Date) return dateInput;
  let str = String(dateInput).trim();
  // Normalize SQLite space-separated timestamps "YYYY-MM-DD HH:MM:SS" into ISO "YYYY-MM-DDTHH:MM:SSZ" (UTC)
  if (/^\d{4}-\d{2}-\d{2}\s\d{2}:\d{2}:\d{2}/.test(str)) {
    str = str.replace(' ', 'T') + 'Z';
  }
  const d = new Date(str);
  return isNaN(d.getTime()) ? new Date() : d;
}

function formatMessageDateGroup(dateStr) {
  if (!dateStr) return '';
  const date = safeParseDate(dateStr);
  const now = new Date();

  const isToday = date.toDateString() === now.toDateString();
  if (isToday) return "Aujourd'hui";

  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday = date.toDateString() === yesterday.toDateString();
  if (isYesterday) return "Hier";

  const isSameYear = date.getFullYear() === now.getFullYear();
  if (isSameYear) {
    return date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
  }
  return date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
}

window.startReply = function (msgId, senderName, content) {
  let previewText = '';
  let contentType = 'text';
  let mediaUrl = '';
  let fileName = '';

  let parsed = content;
  if (typeof content === 'string') {
    try {
      parsed = JSON.parse(content);
    } catch (e) {
      parsed = { type: 'text', text: content };
    }
  }

  // Recursively unwrap JSON
  while (parsed && typeof parsed.text === 'string' && (parsed.text.startsWith('{"') || parsed.text.startsWith('{&quot;'))) {
    try {
      parsed = JSON.parse(parsed.text.replace(/&quot;/g, '"'));
    } catch (e) {
      break;
    }
  }

  if (parsed && typeof parsed === 'object') {
    contentType = parsed.type || 'text';
    mediaUrl = parsed.url || '';
    fileName = parsed.fileName || '';

    if (parsed.type === 'image') {
      previewText = parsed.caption || parsed.text || 'Photo';
    } else if (parsed.type === 'video') {
      previewText = parsed.caption || parsed.text || 'Vidéo';
    } else if (parsed.type === 'audio') {
      const dur = parseFloat(parsed.duration || 0);
      previewText = parsed.caption || (dur > 0 ? `Note vocale (${formatDuration(dur)})` : 'Note vocale');
    } else if (parsed.type === 'file') {
      previewText = parsed.caption || parsed.fileName || 'Document';
    } else if (parsed.type === 'sticker') {
      previewText = parsed.name ? `Sticker · ${parsed.name}` : 'Sticker';
    } else {
      previewText = parsed.text || '';
    }
  } else {
    previewText = String(content || '');
  }

  // If no mediaUrl directly in parsed (or if it is an expired optimistic blob URL), try to look up in active state or DOM message row
  if (msgId) {
    if (!mediaUrl || mediaUrl.startsWith('blob:')) {
      const activeList = (state.activeContact ? state.directMessages[state.activeContact.id] : state.activeSalon ? state.salonMessages[state.activeSalon.id] : []) || [];
      const found = activeList.find(m => m.id === msgId);
      if (found && found.content) {
        let fContent = typeof found.content === 'object' ? found.content : null;
        if (!fContent && typeof found.content === 'string') {
          try { fContent = JSON.parse(found.content); } catch (e) { }
        }
        if (fContent && fContent.url && !String(fContent.url).startsWith('blob:')) {
          mediaUrl = fContent.url;
          if (fContent.type && contentType === 'text') contentType = fContent.type;
        }
      }
    }
    const row = document.getElementById(msgId) || document.querySelector(`[data-msg-id="${msgId}"]`);
    if (row) {
      if (!mediaUrl || mediaUrl.startsWith('blob:')) {
        const img = row.querySelector('.chat-image-card img');
        if (img && img.src) {
          mediaUrl = img.getAttribute('src') || img.src;
          if (contentType === 'text') contentType = 'image';
        }
        const stickerImg = row.querySelector('.chat-sticker-card img');
        if (stickerImg && stickerImg.src) {
          mediaUrl = stickerImg.getAttribute('src') || stickerImg.src;
          if (contentType === 'text') contentType = 'sticker';
        }
        const vid = row.querySelector('.chat-video-card video');
        if (vid && (vid.src || vid.currentSrc)) {
          mediaUrl = vid.getAttribute('src') || vid.currentSrc || vid.src;
          if (contentType === 'text') contentType = 'video';
        }
        const linkImg = row.querySelector('.link-preview-image');
        if (linkImg && linkImg.src) {
          mediaUrl = linkImg.getAttribute('src') || linkImg.src;
          if (contentType === 'text') contentType = 'link';
        }
      }
      const linkTitleEl = row.querySelector('.link-preview-title');
      const linkDomainEl = row.querySelector('.link-preview-domain');
      if (linkTitleEl && linkTitleEl.textContent.trim()) {
        const domainPrefix = linkDomainEl && linkDomainEl.textContent.trim() ? `[${linkDomainEl.textContent.trim()}] ` : '';
        previewText = `${domainPrefix}${linkTitleEl.textContent.trim()}`;
        if (contentType === 'text') contentType = 'link';
      }
    }
  }

  // Remove any leftover JSON syntax from preview text
  while (typeof previewText === 'string' && (previewText.startsWith('{"') || previewText.startsWith('{&quot;'))) {
    try {
      const inner = JSON.parse(previewText.replace(/&quot;/g, '"'));
      previewText = inner.text || inner.previewText || previewText;
    } catch (e) {
      break;
    }
  }

  state.replyingTo = {
    id: msgId,
    senderName: senderName || 'Membre',
    previewText: previewText.length > 80 ? previewText.substring(0, 80) + '...' : previewText,
    type: contentType,
    mediaUrl: mediaUrl,
    fileName: fileName
  };

  const replyBar = document.getElementById('chat-reply-bar');
  const replySender = document.getElementById('reply-sender-name');
  const replyText = document.getElementById('reply-text-preview');
  const replyThumbWrapper = document.getElementById('reply-thumb-wrapper');

  const renderReplyBarThumb = (type, rawUrl) => {
    if (!replyThumbWrapper) return;
    const safeUrl = sanitizeMediaUrl(rawUrl);
    const isAudio = type === 'audio' || type === 'voice' || /^Note vocale/i.test(String(state.replyingTo?.previewText || ''));
    const isVid = !isAudio && type !== 'file' && type !== 'image' && type !== 'sticker' && (type === 'video' || (type === 'text' && safeUrl && /\.(mp4|mov|m4v|ogv)(\?|#|$)/i.test(safeUrl)));
    if (safeUrl && isVid) {
      const vidSrc = escapeHtml(safeUrl.includes('#') ? safeUrl : `${safeUrl}#t=0.1`);
      replyThumbWrapper.innerHTML = `
        <video src="${vidSrc}" muted playsinline preload="metadata" onloadedmetadata="try{if(this.currentTime===0)this.currentTime=0.1;}catch(e){}" onerror="this.style.display='none'"></video>
        <div class="quoted-video-play-badge">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"></polygon></svg>
        </div>
      `;
      replyThumbWrapper.style.display = 'flex';
    } else if (safeUrl && (type === 'image' || type === 'sticker' || type === 'link')) {
      replyThumbWrapper.innerHTML = `<img id="reply-thumb-img" src="${escapeHtml(safeUrl)}" alt="" onerror="this.parentElement.style.display='none'">`;
      replyThumbWrapper.style.display = 'flex';
    } else if (type === 'file') {
      replyThumbWrapper.innerHTML = `
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#34d399" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
          <polyline points="14 2 14 8 20 8"></polyline>
        </svg>
      `;
      replyThumbWrapper.style.display = 'flex';
    } else if (type === 'audio') {
      replyThumbWrapper.innerHTML = `
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#34d399" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path>
          <path d="M19 10v2a7 7 0 0 1-14 0v-2"></path>
          <line x1="12" y1="19" x2="12" y2="23"></line>
          <line x1="8" y1="23" x2="16" y2="23"></line>
        </svg>
      `;
      replyThumbWrapper.style.display = 'flex';
    } else {
      replyThumbWrapper.style.display = 'none';
      replyThumbWrapper.innerHTML = `<img id="reply-thumb-img" src="" alt="">`;
    }
  };

  if (replyBar && replySender && replyText) {
    replySender.textContent = `Répondre à ${state.replyingTo.senderName}`;

    let iconSvg = '';
    if (contentType === 'image' || contentType === 'sticker') {
      iconSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: -2px; flex-shrink: 0;"><rect x="3" y="3" width="18" height="18" rx="3" ry="3"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>`;
    } else if (contentType === 'video') {
      iconSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: -2px; flex-shrink: 0;"><polygon points="23 7 16 12 23 17 23 7"></polygon><rect x="1" y="5" width="15" height="14" rx="2" ry="2"></rect></svg>`;
    } else if (contentType === 'audio') {
      iconSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: -2px; flex-shrink: 0;"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line></svg>`;
    } else if (contentType === 'file') {
      iconSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: -2px; flex-shrink: 0;"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>`;
    } else if (contentType === 'link') {
      iconSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: -2px; flex-shrink: 0;"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>`;
    }

    replyText.innerHTML = `${iconSvg}<span>${escapeHtml(state.replyingTo.previewText)}</span>`;

    renderReplyBarThumb(contentType, mediaUrl);

    // Dynamic resolution if preview is cached in Promise
    const targetRow = msgId ? (document.getElementById(msgId) || document.querySelector(`[data-msg-id="${msgId}"]`)) : null;
    const linkEl = targetRow ? targetRow.querySelector('.chat-link') : null;
    const linkUrl = linkEl ? (linkEl.dataset.url || linkEl.getAttribute('href')) : null;
    if (linkUrl && _linkPreviewCache && _linkPreviewCache.has(linkUrl)) {
      Promise.resolve(_linkPreviewCache.get(linkUrl)).then((cData) => {
        if (cData && state.replyingTo && state.replyingTo.id === msgId) {
          let updated = false;
          if (cData.image && !state.replyingTo.mediaUrl) {
            state.replyingTo.mediaUrl = cData.image;
            state.replyingTo.type = 'link';
            renderReplyBarThumb('link', cData.image);
            updated = true;
          }
          if (cData.title && (!state.replyingTo.previewText || state.replyingTo.previewText.startsWith('http'))) {
            const domainPref = cData.domain ? `[${cData.domain}] ` : '';
            state.replyingTo.previewText = `${domainPref}${cData.title}`;
            if (state.replyingTo.previewText.length > 80) {
              state.replyingTo.previewText = state.replyingTo.previewText.substring(0, 80) + '...';
            }
            state.replyingTo.type = 'link';
            updated = true;
          }
          if (updated && replyText) {
            const linkIco = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: -2px; flex-shrink: 0;"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>`;
            replyText.innerHTML = `${linkIco}<span>${escapeHtml(state.replyingTo.previewText)}</span>`;
          }
        }
      }).catch(() => { });
    }

    replyBar.style.display = 'flex';
  }

  const input = document.getElementById('message-input');
  if (input) {
    input.focus({ preventScroll: true });
  }
};

window.cancelReply = function () {
  state.replyingTo = null;
  const replyBar = document.getElementById('chat-reply-bar');
  if (replyBar) replyBar.style.display = 'none';
  const replyThumbWrapper = document.getElementById('reply-thumb-wrapper');
  if (replyThumbWrapper) {
    replyThumbWrapper.style.display = 'none';
    replyThumbWrapper.innerHTML = `<img id="reply-thumb-img" src="" alt="">`;
  }
};

window.scrollToMessage = function (targetMsgId) {
  if (!targetMsgId) return;
  if (typeof window.jumpToPinnedMessage === 'function') {
    window.jumpToPinnedMessage(targetMsgId);
  } else {
    const el = document.getElementById(targetMsgId);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
};

// Global Native-Style Confirmation, Prompt & Alert Dialogs (Zero Chrome System Popups)
window.showConfirmDialog = function ({
  title = 'Confirmation',
  message = 'Voulez-vous continuer ?',
  confirmText = 'Supprimer',
  cancelText = 'Annuler',
  danger = true
} = {}) {
  return new Promise((resolve) => {
    const backdrop = document.getElementById('custom-confirm-modal');
    const titleEl = document.getElementById('confirm-modal-title');
    const textEl = document.getElementById('confirm-modal-text');
    const inputEl = document.getElementById('confirm-modal-input');
    const btnCancel = document.getElementById('confirm-modal-btn-cancel');
    const btnConfirm = document.getElementById('confirm-modal-btn-confirm');

    if (!backdrop || !btnConfirm || !btnCancel) {
      resolve(false);
      return;
    }

    if (titleEl) titleEl.textContent = title;
    if (textEl) textEl.textContent = message;
    if (inputEl) {
      inputEl.style.display = 'none';
      inputEl.value = '';
      inputEl.classList.remove('is-code');
      inputEl.readOnly = false;
    }
    btnCancel.style.display = cancelText === null ? 'none' : 'inline-flex';
    btnConfirm.textContent = confirmText;
    if (cancelText !== null) btnCancel.textContent = cancelText;

    if (danger) {
      btnConfirm.className = 'confirm-btn confirm-btn-confirm';
    } else {
      btnConfirm.className = 'confirm-btn confirm-btn-primary';
    }

    backdrop.style.display = 'flex';
    if (navigator.vibrate) {
      try { navigator.vibrate(10); } catch (e) { }
    }

    function cleanup(result) {
      backdrop.style.display = 'none';
      btnConfirm.removeEventListener('click', onConfirm);
      btnCancel.removeEventListener('click', onCancel);
      backdrop.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKeyDown);
      resolve(result);
    }

    function onConfirm(e) {
      e.stopPropagation();
      cleanup(true);
    }

    function onCancel(e) {
      e.stopPropagation();
      cleanup(false);
    }

    function onBackdrop(e) {
      if (e.target === backdrop) {
        cleanup(false);
      }
    }

    function onKeyDown(e) {
      if (e.key === 'Escape') {
        cleanup(false);
      } else if (e.key === 'Enter') {
        cleanup(true);
      }
    }

    btnConfirm.addEventListener('click', onConfirm);
    btnCancel.addEventListener('click', onCancel);
    backdrop.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKeyDown);
  });
};

window.showPromptDialog = function ({
  title = 'Saisie requise',
  message = '',
  defaultValue = '',
  placeholder = '',
  confirmText = 'Valider',
  cancelText = 'Annuler',
  danger = false,
  readOnly = false,
  isCode = false,
  copyOnConfirm = false
} = {}) {
  return new Promise((resolve) => {
    const backdrop = document.getElementById('custom-confirm-modal');
    const titleEl = document.getElementById('confirm-modal-title');
    const textEl = document.getElementById('confirm-modal-text');
    const inputEl = document.getElementById('confirm-modal-input');
    const btnCancel = document.getElementById('confirm-modal-btn-cancel');
    const btnConfirm = document.getElementById('confirm-modal-btn-confirm');

    if (!backdrop || !btnConfirm || !btnCancel || !inputEl) {
      resolve(null);
      return;
    }

    if (titleEl) titleEl.textContent = title;
    if (textEl) textEl.textContent = message;

    inputEl.style.display = 'block';
    inputEl.value = defaultValue || '';
    inputEl.placeholder = placeholder || '';
    inputEl.readOnly = Boolean(readOnly);
    if (isCode) {
      inputEl.classList.add('is-code');
    } else {
      inputEl.classList.remove('is-code');
    }

    btnCancel.style.display = 'inline-flex';
    btnCancel.textContent = cancelText;
    btnConfirm.textContent = confirmText;
    btnConfirm.className = danger ? 'confirm-btn confirm-btn-confirm' : 'confirm-btn confirm-btn-primary';

    backdrop.style.display = 'flex';
    setTimeout(() => {
      try {
        inputEl.focus();
        if (defaultValue) inputEl.select();
      } catch (e) { }
    }, 40);

    function cleanup(result) {
      backdrop.style.display = 'none';
      inputEl.style.display = 'none';
      inputEl.classList.remove('is-code');
      inputEl.readOnly = false;
      btnConfirm.removeEventListener('click', onConfirm);
      btnCancel.removeEventListener('click', onCancel);
      backdrop.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKeyDown);
      resolve(result);
    }

    function onConfirm(e) {
      e.stopPropagation();
      const val = inputEl.value;
      if (copyOnConfirm && val && navigator.clipboard) {
        navigator.clipboard.writeText(val).then(() => {
          if (typeof showInAppToast === 'function') {
            showInAppToast({ title: 'Code copié !', body: `Le code ${val} est dans le presse-papiers.`, type: 'private' });
          }
        }).catch(() => { });
      }
      cleanup(val);
    }

    function onCancel(e) {
      e.stopPropagation();
      cleanup(null);
    }

    function onBackdrop(e) {
      if (e.target === backdrop) {
        cleanup(null);
      }
    }

    function onKeyDown(e) {
      if (e.key === 'Escape') {
        cleanup(null);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        onConfirm(e);
      }
    }

    btnConfirm.addEventListener('click', onConfirm);
    btnCancel.addEventListener('click', onCancel);
    backdrop.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKeyDown);
  });
};

window.nativeAlert = function (message, customTitle = '') {
  const text = String(message || '').trim();
  if (!text) return;

  // Multi-line or long instructions open the native Material Dialog with a single "Compris" button
  if (text.includes('\n') || text.length > 115) {
    window.showConfirmDialog({
      title: customTitle || 'Information',
      message: text,
      confirmText: 'Compris',
      cancelText: null,
      danger: false
    });
    return;
  }

  const isSuccess = /succès|copié|créé|supprimé|activé|diffusée|désactivé|mis à jour|enregistré/i.test(text);
  const isError = /erreur|impossible|refusé|invalide|incorrect|échec|vide|requis|maximum/i.test(text);
  const autoTitle = customTitle || (isSuccess ? 'Succès' : (isError ? 'Attention' : 'DigiCom'));

  if (typeof showInAppToast === 'function') {
    showInAppToast({
      title: autoTitle,
      body: text,
      type: isError ? 'support' : 'private'
    });
  }
};
window.alert = window.nativeAlert;

window.deleteMessage = async function (msgId, skipConfirm = false) {
  if (!msgId) return;
  if (!skipConfirm) {
    const isConfirmed = await window.showConfirmDialog({
      title: 'Supprimer le message ?',
      message: 'Voulez-vous vraiment supprimer ce message ?',
      confirmText: 'Supprimer',
      cancelText: 'Annuler',
      danger: true
    });
    if (!isConfirmed) return;
  }

  if (state.socket) {
    state.socket.emit('delete_message', { messageId: msgId });
  }

  fetch(`/api/messages/${msgId}`, { method: 'DELETE' }).catch(() => { });
  authFetch(`/api/messages/${encodeURIComponent(msgId)}`, { method: 'DELETE' }).catch(() => { });
};

window.startEdit = function (msgId, plainText) {
  if (!msgId) return;
  if (window.cancelReply) window.cancelReply();

  state.editingMessage = {
    id: msgId,
    text: plainText
  };

  const editBar = document.getElementById('chat-edit-bar');
  const editText = document.getElementById('edit-text-preview');
  if (editBar && editText) {
    editText.textContent = plainText.length > 80 ? plainText.substring(0, 80) + '...' : plainText;
    editBar.style.display = 'flex';
  }

  const input = document.getElementById('message-input');
  if (input) {
    // Preserve any draft that was currently typed before editing started
    if (!state.preEditDraftText && input.value && input.value.trim().length > 0) {
      state.preEditDraftText = input.value;
    }
    input.value = plainText;
    input.focus({ preventScroll: true });

    // Place cursor at the end of the text
    try {
      const len = input.value.length;
      input.setSelectionRange(len, len);
    } catch (e) { }

    // Instantly auto-resize textarea to fit multiline content seamlessly
    if (typeof window.autoResizeInput === 'function') {
      window.autoResizeInput(input);
    }
    requestAnimationFrame(() => {
      if (typeof window.autoResizeInput === 'function') {
        window.autoResizeInput(input);
      }
    });
    setTimeout(() => {
      if (typeof window.autoResizeInput === 'function') {
        window.autoResizeInput(input);
      }
    }, 40);

    if (typeof window.updateComposerButtons === 'function') {
      window.updateComposerButtons();
    }
  }
};

window.cancelEdit = function () {
  state.editingMessage = null;
  const editBar = document.getElementById('chat-edit-bar');
  if (editBar) editBar.style.display = 'none';
  const input = document.getElementById('message-input');
  if (input) {
    const restoredText = state.preEditDraftText || '';
    state.preEditDraftText = null;
    input.value = restoredText;
    if (typeof window.autoResizeInput === 'function') {
      window.autoResizeInput(input);
    }
    if (typeof window.updateComposerButtons === 'function') {
      window.updateComposerButtons();
    }
  }
};

window.currentActiveCtxMessage = null;
window.selectedMessagesMap = new Map();

window.addMessageToSelection = function (msgId, senderName, content, canDelete, msgTimestamp, isMe) {
  if (!window.selectedMessagesMap) window.selectedMessagesMap = new Map();

  const row = document.getElementById(msgId);
  const isRowMe = isMe !== undefined ? Boolean(isMe === true || isMe === 'true') : (row ? (row.classList.contains('me') || row.dataset.isMe === 'true') : false);

  window.selectedMessagesMap.set(msgId, {
    id: msgId,
    senderName: senderName || 'Contact',
    content: content,
    canDelete: Boolean(canDelete === true || canDelete === 'true'),
    isMe: isRowMe,
    timestamp: msgTimestamp
  });
  if (row) row.classList.add('msg-selected');

  document.body.classList.add('selection-mode-active');

  const count = window.selectedMessagesMap.size;
  const countEl = document.getElementById('selection-count');
  if (countEl) countEl.textContent = `${count} sélectionné${count > 1 ? 's' : ''}`;

  const selectionHeader = document.getElementById('chat-selection-header');
  const normalHeaderUser = document.getElementById('active-contact-info');
  const normalHeaderActions = document.getElementById('chat-header-actions');

  if (selectionHeader) selectionHeader.style.display = 'flex';
  if (normalHeaderUser) normalHeaderUser.style.display = 'none';
  if (normalHeaderActions) normalHeaderActions.style.display = 'none';

  const isSingle = count === 1;
  const singleItem = isSingle ? Array.from(window.selectedMessagesMap.values())[0] : null;

  const canDeleteAll = Array.from(window.selectedMessagesMap.values()).every(m => m.canDelete);
  const btnDel = document.getElementById('btn-selection-delete');
  if (btnDel) btnDel.style.display = canDeleteAll ? 'inline-flex' : 'none';

  // SÉCURITÉ STRICTE : Seuls les messages SORTANTS (saisis par l'utilisateur lui-même : isMe) peuvent être modifiés
  const canEdit = Boolean(isSingle && singleItem && singleItem.isMe);
  const btnEdit = document.getElementById('btn-selection-edit');
  if (btnEdit) {
    btnEdit.style.display = canEdit ? 'inline-flex' : 'none';
  }

  if (typeof window.closeDesktopReactionPopover === 'function') {
    window.closeDesktopReactionPopover();
  }
  if (typeof window.renderSelectionReactionBar === 'function') {
    window.renderSelectionReactionBar();
  }

  if (navigator.vibrate) {
    try { navigator.vibrate(25); } catch (e) { }
  }
};

window.toggleMessageSelection = function (msgId, senderName, content, canDelete, msgTimestamp, isMe) {
  if (!window.selectedMessagesMap) window.selectedMessagesMap = new Map();

  if (window.selectedMessagesMap.has(msgId)) {
    const row = document.getElementById(msgId);
    window.selectedMessagesMap.delete(msgId);
    if (row) row.classList.remove('msg-selected');

    const count = window.selectedMessagesMap.size;
    if (count === 0) {
      window.exitMessageSelection();
      return;
    }

    const countEl = document.getElementById('selection-count');
    if (countEl) countEl.textContent = `${count} sélectionné${count > 1 ? 's' : ''}`;

    const isSingle = count === 1;
    const singleItem = isSingle ? Array.from(window.selectedMessagesMap.values())[0] : null;

    const canDeleteAll = Array.from(window.selectedMessagesMap.values()).every(m => m.canDelete);
    const btnDel = document.getElementById('btn-selection-delete');
    if (btnDel) btnDel.style.display = canDeleteAll ? 'inline-flex' : 'none';

    // SÉCURITÉ STRICTE : Seuls les messages SORTANTS (isMe) peuvent être modifiés
    const canEdit = Boolean(isSingle && singleItem && singleItem.isMe);
    const btnEdit = document.getElementById('btn-selection-edit');
    if (btnEdit) {
      btnEdit.style.display = canEdit ? 'inline-flex' : 'none';
    }

    if (typeof window.renderSelectionReactionBar === 'function') {
      window.renderSelectionReactionBar();
    }

    if (navigator.vibrate) {
      try { navigator.vibrate(25); } catch (e) { }
    }
  } else {
    window.addMessageToSelection(msgId, senderName, content, canDelete, msgTimestamp, isMe);
  }
};

window.renderFloatingReactionContainer = function (row) {
  const oldBar = document.getElementById('floating-reaction-bar');
  if (oldBar) oldBar.remove();
};

window.enterMessageSelection = function (msgId, senderName, content, canDelete, msgTimestamp, isMe) {
  window.addMessageToSelection(msgId, senderName, content, canDelete, msgTimestamp, isMe);
};

window.exitMessageSelection = function () {
  if (window.selectedMessagesMap) {
    window.selectedMessagesMap.forEach(item => {
      const row = document.getElementById(item.id);
      if (row) row.classList.remove('msg-selected');
    });
    window.selectedMessagesMap.clear();
  }

  document.body.classList.remove('selection-mode-active');

  const oldBar = document.getElementById('floating-reaction-bar');
  if (oldBar) oldBar.remove();

  if (typeof window.renderSelectionReactionBar === 'function') {
    window.renderSelectionReactionBar();
  }
  if (typeof window.closeDesktopReactionPopover === 'function') {
    window.closeDesktopReactionPopover();
  }

  const selectionHeader = document.getElementById('chat-selection-header');
  const normalHeaderUser = document.getElementById('active-contact-info');
  const normalHeaderActions = document.getElementById('chat-header-actions');

  if (selectionHeader) selectionHeader.style.display = 'none';
  if (normalHeaderUser) normalHeaderUser.style.display = 'flex';
  if (normalHeaderActions) normalHeaderActions.style.display = 'flex';
};

// Global Listeners for Deselection & Desktop Reaction Popover on outside click or Escape
document.addEventListener('click', (e) => {
  if (
    !e.target.closest('#desktop-reaction-popover') &&
    !e.target.closest('.msg-btn-react') &&
    typeof window.closeDesktopReactionPopover === 'function'
  ) {
    window.closeDesktopReactionPopover();
  }

  if (window.preventSyntheticClickUntil && Date.now() < window.preventSyntheticClickUntil) {
    window.preventSyntheticClickUntil = 0;
    return;
  }
  if (!window.selectedMessagesMap || window.selectedMessagesMap.size === 0) return;
  if (
    e.target.closest('#chat-selection-header') ||
    e.target.closest('#selection-reaction-bar') ||
    e.target.closest('.message-row') ||
    e.target.closest('.modal-backdrop') ||
    e.target.closest('#floating-reaction-bar') ||
    e.target.closest('#desktop-reaction-popover')
  ) {
    return;
  }
  window.exitMessageSelection();
});

// Raccourcis clavier Desktop
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.getElementById('desktop-reaction-popover')) {
    if (typeof window.closeDesktopReactionPopover === 'function') {
      window.closeDesktopReactionPopover();
    }
  }

  if (!window.selectedMessagesMap || window.selectedMessagesMap.size === 0) return;

  if (e.key === 'Escape') {
    window.exitMessageSelection();
    return;
  }

  // Raccourci 'e' pour modifier sur Desktop
  if ((e.key === 'e' || e.key === 'E') && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (document.activeElement && (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA')) return;
    const isSingle = window.selectedMessagesMap.size === 1;
    const singleItem = isSingle ? Array.from(window.selectedMessagesMap.values())[0] : null;
    if (isSingle && singleItem && singleItem.isMe && typeof window.handleHeaderEdit === 'function') {
      e.preventDefault();
      window.handleHeaderEdit();
    }
    return;
  }

  // Raccourci 'Delete' pour supprimer sur Desktop
  if (e.key === 'Delete') {
    if (document.activeElement && (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA')) return;
    const canDeleteAll = Array.from(window.selectedMessagesMap.values()).every(m => m.canDelete);
    if (canDeleteAll && typeof window.handleHeaderDelete === 'function') {
      e.preventDefault();
      window.handleHeaderDelete();
    }
    return;
  }
});

window.handleHeaderPin = async function () {
  if (!window.selectedMessagesMap || window.selectedMessagesMap.size === 0) return;
  const items = Array.from(window.selectedMessagesMap.values());
  for (const item of items) {
    if (typeof window.pinCurrentChatMessage === 'function') {
      await window.pinCurrentChatMessage(item.id, 'pin');
    }
  }
  if (typeof window.loadPinnedMessageForActiveChat === 'function') {
    window.loadPinnedMessageForActiveChat();
  }
  window.exitMessageSelection();
};

window.handleHeaderCopy = function () {
  if (!window.selectedMessagesMap || window.selectedMessagesMap.size === 0) return;
  const texts = [];
  window.selectedMessagesMap.forEach(item => {
    const content = item.content;
    let t = '';
    if (typeof content === 'string') {
      try {
        const parsed = JSON.parse(content);
        t = parsed.text || parsed.caption || parsed.url || content;
      } catch (e) { t = content; }
    } else if (typeof content === 'object' && content !== null) {
      t = content.text || content.caption || content.url || '';
    }
    if (t) texts.push(t);
  });

  if (texts.length > 0 && navigator.clipboard) {
    navigator.clipboard.writeText(texts.join('\n---\n'));
    if (typeof showToast === 'function') showToast('Copié dans le presse-papier !');
  }
  window.exitMessageSelection();
};

window.handleHeaderDelete = async function () {
  if (!window.selectedMessagesMap || window.selectedMessagesMap.size === 0) return;
  const count = window.selectedMessagesMap.size;
  const isConfirmed = await window.showConfirmDialog({
    title: count > 1 ? 'Supprimer les messages ?' : 'Supprimer le message ?',
    message: `Voulez-vous vraiment supprimer ${count > 1 ? count + ' messages' : 'ce message'} ?`,
    confirmText: 'Supprimer',
    cancelText: 'Annuler',
    danger: true
  });
  if (!isConfirmed) return;

  const items = Array.from(window.selectedMessagesMap.values());
  for (const item of items) {
    if (typeof deleteMessage === 'function') {
      deleteMessage(item.id, true);
    }
  }
  window.exitMessageSelection();
};

window.handleHeaderEdit = function () {
  if (!window.selectedMessagesMap || window.selectedMessagesMap.size !== 1) return;
  const item = Array.from(window.selectedMessagesMap.values())[0];
  if (!item || !item.isMe) {
    if (typeof showToast === 'function') showToast('Vous ne pouvez modifier que vos propres messages.');
    window.exitMessageSelection();
    return;
  }

  let textToEdit = '';
  const content = item.content;
  if (typeof content === 'string') {
    try {
      const parsed = JSON.parse(content);
      textToEdit = parsed.text || content;
    } catch (e) {
      textToEdit = content;
    }
  } else if (typeof content === 'object' && content !== null) {
    textToEdit = content.text || '';
  }

  window.exitMessageSelection();
  if (textToEdit && typeof window.startEdit === 'function') {
    window.startEdit(item.id, textToEdit);
  } else if (!textToEdit) {
    if (typeof showToast === 'function') showToast('Seuls les messages texte peuvent être modifiés');
  }
};

window.handleHeaderForward = function () {
  if (!window.selectedMessagesMap || window.selectedMessagesMap.size === 0) return;
  const items = Array.from(window.selectedMessagesMap.values());
  window.exitMessageSelection();

  const firstItem = items[0];
  window.openForwardMessageModal(firstItem.id, firstItem.content);
};

window.openForwardMessageModal = function (msgId, content) {
  let fileData = null;
  let textData = 'Message';

  if (content) {
    if (typeof content === 'string') {
      try {
        const parsed = JSON.parse(content);
        if (parsed.url || parsed.file_url) {
          fileData = {
            id: msgId,
            media_type: parsed.type || 'file',
            media_url: parsed.url || parsed.file_url,
            file_name: parsed.fileName || parsed.text || 'Fichier',
            file_size: parsed.fileSize || null,
            caption: typeof parsed.caption === 'string' ? parsed.caption.trim() : ''
          };
        } else {
          textData = parsed.text || content;
        }
      } catch (e) {
        textData = content;
      }
    } else if (typeof content === 'object' && content !== null) {
      if (content.url || content.file_url) {
        fileData = {
          id: msgId,
          media_type: content.type || 'file',
          media_url: content.url || content.file_url,
          file_name: content.fileName || content.text || 'Fichier',
          file_size: content.fileSize || null,
          caption: typeof content.caption === 'string' ? content.caption.trim() : ''
        };
      } else {
        textData = content.text || 'Message';
      }
    }
  } else if (msgId) {
    const row = document.getElementById(msgId);
    if (row && row._msgContent) {
      return window.openForwardMessageModal(msgId, row._msgContent);
    }
  }

  if (!fileData) {
    fileData = {
      id: msgId,
      media_type: 'text',
      text: textData,
      file_name: textData
    };
  }

  window.currentForwardingFile = fileData;

  const banner = document.getElementById('forward-file-preview-banner');
  if (banner) {
    let iconSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>`;
    if (fileData.media_type === 'image') {
      iconSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>`;
    } else if (fileData.media_type === 'audio') {
      iconSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path></svg>`;
    }

    banner.innerHTML = `
      <div class="forward-preview-chip">
        ${iconSvg}
        <span class="forward-file-title">${escapeHtml(fileData.file_name || fileData.text || 'Message')}</span>
      </div>
    `;
  }

  const modalTitle = document.getElementById('forward-modal-title');
  if (modalTitle) {
    modalTitle.textContent = (fileData.media_type === 'text') ? 'Transférer le message' : 'Transférer le document';
  }

  const searchInput = document.getElementById('forward-search-input');
  if (searchInput) searchInput.value = '';

  if (typeof renderForwardDestinations === 'function') renderForwardDestinations();
  const modal = document.getElementById('modal-forward-file');
  if (modal) modal.style.display = 'flex';
};

window.openMessageContextMenu = function (msgId, senderName, content, canDelete, msgTimestamp, isMe) {
  window.enterMessageSelection(msgId, senderName, content, canDelete, msgTimestamp, isMe);
};

window.closeMessageContextMenu = function () {
  window.exitMessageSelection();
  window.currentActiveCtxMessage = null;
  const modal = document.getElementById('msg-context-modal');
  if (modal) modal.style.display = 'none';
};

window.renderReactionsBadgeHtml = function (reactionsData, msgId) {
  if (!reactionsData) return '';
  let reactionsObj = {};
  if (typeof reactionsData === 'string') {
    try {
      reactionsObj = JSON.parse(reactionsData);
    } catch (e) {
      reactionsObj = {};
    }
  } else if (typeof reactionsData === 'object' && reactionsData !== null) {
    reactionsObj = reactionsData;
  }

  const keys = Object.keys(reactionsObj);
  if (keys.length === 0) return '';

  const myUid = state.user && state.user.id ? String(state.user.id) : '';
  const myEmoji = (myUid && reactionsObj[myUid] && reactionsObj[myUid].emoji) ? reactionsObj[myUid].emoji : null;

  const emojiCounts = {};
  keys.forEach(uId => {
    const r = reactionsObj[uId];
    if (r && r.emoji) {
      emojiCounts[r.emoji] = (emojiCounts[r.emoji] || 0) + 1;
    }
  });

  const emojiEntries = Object.entries(emojiCounts);
  if (emojiEntries.length === 0) return '';

  const badgesHtml = emojiEntries.map(([emoji, count]) => {
    const isMine = myEmoji === emoji;
    return `<span class="reaction-item${isMine ? ' is-mine' : ''}" data-emoji="${escapeHtml(emoji)}">${emoji}${count > 1 ? `<span class="reaction-count">${count}</span>` : ''}</span>`;
  }).join('');

  return `<div class="msg-reaction-badge" data-msg-id="${escapeHtml(msgId)}" title="Appuyez pour ajouter ou retirer votre réaction" onpointerdown="event.stopPropagation()" ontouchstart="event.stopPropagation()" ontouchend="event.stopPropagation()" onclick="window.onReactionBadgeClick(event, '${escapeHtml(msgId)}')">${badgesHtml}</div>`;
};

window.inferSmartReactionEmoji = function (row) {
  if (!row) return '👍';

  let rawText = '';
  const content = row._msgContent;
  if (typeof content === 'string') {
    const trimmed = content.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        rawText = String(parsed.text || parsed.caption || parsed.name || '');
      } catch (e) {
        rawText = content;
      }
    } else {
      rawText = content;
    }
  } else if (typeof content === 'object' && content !== null) {
    rawText = String(content.text || content.caption || content.name || '');
  }

  if (!rawText) {
    const textEl = row.querySelector('.msg-text');
    if (textEl) rawText = textEl.textContent || '';
  }

  const text = String(rawText || '').trim();
  if (!text) return '👍';

  const norm = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’`]/g, "'");

  // 1. Love, Romance & Warm Affection -> ❤️
  if (
    /(?:❤️|🧡|💛|💚|💙|💜|🖤|🤍|🤎|💖|💗|💓|💞|💕|💘|💝|💟|❣️|😘|😗|😙|😚|🥰|😍|😻|💋|🫶|🫂|🌹)/.test(text) ||
    /\b(je t'aime|jtm|mon coeur|mon amour|ma vie|ma cherie|mon cheri|cheri|cherie|bebe|mon bb|mon ange|ma reine|mon roi|ma belle|mon beau|mon tresor|doudou|bisou|bisous|bises|calin|calins|tu me manques|me manques|hate de te voir|envie de toi|pense fort a toi|pense a toi|doux reves|beaux reves|love you|i love u|miss you|sweetheart|darling|xoxo|trop mignon|trop chou|adorable)\b/.test(norm)
  ) {
    return '❤️';
  }

  // 2. Laughter & Humor -> 😂
  if (
    /(?:😂|🤣|😹|😆|🤪)/.test(text) ||
    /\b(mdr+|ptdr+|xptdr+|lol+|lmao|rofl|jpp|ahah+|haha+|hihi+|hehe+|trop drole|tu me tues|fou rire)\b/.test(norm)
  ) {
    return '😂';
  }

  // 3. Celebrations, Birthdays & Big Wins -> 🎉
  if (
    /(?:🎉|🎊|🥳|🎂|🥂|🍾|🏆|🥇|🎓)/.test(text) ||
    /\b(joyeux anniversaire|bon anniversaire|happy birthday|hbd|felicitation|felicitations|congrats|congratulations|bonne annee|joyeux noel|bonne fete|bienvenue|victoire|on a gagne|champion)\b/.test(norm)
  ) {
    return '🎉';
  }

  // 4. Gratitude, Prayers, Apologies & Moral Support -> 🙏
  if (
    /(?:🙏|🤲|🕊️)/.test(text) ||
    /\b(merci+|thanks|thank you|amen|inchallah|incha allah|dieu te benisse|sois beni|soyez benis|que dieu|pardon|excuse-moi|desole|bon courage|du courage|prompt retablissement|condoleances|paix a son ame)\b/.test(norm)
  ) {
    return '🙏';
  }

  // 5. Hype, Praise & Energy -> 🔥
  if (
    /(?:🔥|🚀|💪|⚡|💯|👑)/.test(text) ||
    /\b(bravo+|chapeau|exceptionnel|genial|magnifique|excellent|trop fort|masterclass|respect)\b/.test(norm)
  ) {
    return '🔥';
  }

  // 6. Sadness / Empathy -> ❤️ (warm support rather than cold thumbs-up)
  if (
    /(?:😢|😭|💔|😞|😔)/.test(text) ||
    /\b(triste|deprime|je pleure|mauvaise nouvelle|ca fait mal|j'ai mal)\b/.test(norm)
  ) {
    return '❤️';
  }

  // 7. Surprise / Amazement -> 😮
  if (
    /(?:😮|😲|😱|🤯)/.test(text) ||
    /\b(pas possible|sans blague|omg|wtf|choque)\b/.test(norm)
  ) {
    return '😮';
  }

  // Default universal confirmation -> 👍
  return '👍';
};

window.triggerQuickBubbleReaction = function (msgId, explicitEmoji = null) {
  if (!msgId || !state.socket) return;
  if (String(msgId).startsWith('temp_')) return;

  if (navigator.vibrate) {
    try { navigator.vibrate(18); } catch (e) { }
  }

  const row = document.getElementById(msgId);
  const bubble = row ? row.querySelector('.msg-bubble') : null;
  if (bubble) {
    bubble.style.transition = 'transform 0.14s cubic-bezier(0.2, 0, 0, 1)';
    bubble.style.transform = 'scale(1.03)';
    setTimeout(() => {
      if (bubble) {
        bubble.style.transform = '';
        setTimeout(() => { if (bubble) bubble.style.transition = ''; }, 140);
      }
    }, 120);
  }

  let emojiToSend = explicitEmoji;
  if (!emojiToSend) {
    // If current user already reacted on this bubble, send their existing emoji so Double-Tap toggles it OFF cleanly
    const existingMine = row ? row.querySelector('.msg-reaction-badge .reaction-item.is-mine') : null;
    if (existingMine && existingMine.dataset && existingMine.dataset.emoji) {
      emojiToSend = existingMine.dataset.emoji;
    } else {
      emojiToSend = window.inferSmartReactionEmoji(row);
    }
  }

  state.socket.emit('message_reaction', {
    messageId: msgId,
    emoji: emojiToSend || '👍'
  });
};

window.QUICK_REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '🙏', '🔥'];

window.getQuickReactionChoicesForRow = function (row) {
  const existingMine = row ? row.querySelector('.msg-reaction-badge .reaction-item.is-mine') : null;
  const myActiveEmoji = (existingMine && existingMine.dataset && existingMine.dataset.emoji) ? existingMine.dataset.emoji : null;
  const suggestedEmoji = (!myActiveEmoji && typeof window.inferSmartReactionEmoji === 'function')
    ? window.inferSmartReactionEmoji(row)
    : null;

  const emojis = window.QUICK_REACTION_EMOJIS.slice();
  if (suggestedEmoji && !emojis.includes(suggestedEmoji)) {
    emojis.push(suggestedEmoji);
  }
  if (myActiveEmoji && !emojis.includes(myActiveEmoji)) {
    emojis.unshift(myActiveEmoji);
  }
  return { emojis, myActiveEmoji, suggestedEmoji };
};

window.renderSelectionReactionBar = function () {
  const bar = document.getElementById('selection-reaction-bar');
  const list = document.getElementById('selection-reaction-list');
  if (!bar || !list) return;

  const count = window.selectedMessagesMap ? window.selectedMessagesMap.size : 0;
  if (count !== 1) {
    bar.style.display = 'none';
    list.innerHTML = '';
    return;
  }

  const singleItem = Array.from(window.selectedMessagesMap.values())[0];
  const msgId = singleItem ? singleItem.id : null;
  if (!msgId || String(msgId).startsWith('temp_')) {
    bar.style.display = 'none';
    list.innerHTML = '';
    return;
  }

  const row = document.getElementById(msgId);
  const { emojis, myActiveEmoji, suggestedEmoji } = window.getQuickReactionChoicesForRow(row);

  list.innerHTML = '';
  emojis.forEach((emoji) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'selection-reaction-btn';
    if (myActiveEmoji === emoji) {
      btn.classList.add('is-active');
      btn.setAttribute('aria-pressed', 'true');
      btn.title = `Retirer ${emoji}`;
    } else if (!myActiveEmoji && suggestedEmoji === emoji) {
      btn.classList.add('is-suggested');
      btn.title = `Réaction suggérée : ${emoji}`;
    } else {
      btn.title = `Réagir avec ${emoji}`;
    }
    btn.textContent = emoji;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      window.triggerQuickBubbleReaction(msgId, emoji);
      window.exitMessageSelection();
    });
    list.appendChild(btn);
  });

  bar.style.display = 'flex';
};

window.closeDesktopReactionPopover = function () {
  const pop = document.getElementById('desktop-reaction-popover');
  if (pop) pop.remove();
};

window.openDesktopReactionPopover = function (msgId, anchorBtn) {
  if (!msgId || String(msgId).startsWith('temp_') || !anchorBtn) return;

  const existing = document.getElementById('desktop-reaction-popover');
  if (existing && existing.dataset.msgId === String(msgId)) {
    existing.remove();
    return;
  }
  if (existing) existing.remove();

  const row = document.getElementById(msgId);
  const { emojis, myActiveEmoji, suggestedEmoji } = window.getQuickReactionChoicesForRow(row);

  const pop = document.createElement('div');
  pop.id = 'desktop-reaction-popover';
  pop.className = 'desktop-reaction-popover';
  pop.dataset.msgId = String(msgId);
  pop.setAttribute('role', 'toolbar');
  pop.setAttribute('aria-label', 'Réactions rapides');

  emojis.forEach((emoji) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'desktop-reaction-btn';
    if (myActiveEmoji === emoji) {
      btn.classList.add('is-active');
      btn.title = `Retirer ${emoji}`;
    } else if (!myActiveEmoji && suggestedEmoji === emoji) {
      btn.classList.add('is-suggested');
      btn.title = `Réaction suggérée : ${emoji}`;
    } else {
      btn.title = `Réagir avec ${emoji}`;
    }
    btn.textContent = emoji;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      window.triggerQuickBubbleReaction(msgId, emoji);
      window.closeDesktopReactionPopover();
    });
    pop.appendChild(btn);
  });

  pop.style.visibility = 'hidden';
  document.body.appendChild(pop);

  const anchorRect = anchorBtn.getBoundingClientRect();
  const popRect = pop.getBoundingClientRect();
  const margin = 10;

  let left = anchorRect.left + (anchorRect.width / 2) - (popRect.width / 2);
  left = Math.max(margin, Math.min(left, window.innerWidth - popRect.width - margin));

  let top = anchorRect.top - popRect.height - 8;
  if (top < 58) {
    top = anchorRect.bottom + 8;
  }
  top = Math.max(margin, Math.min(top, window.innerHeight - popRect.height - margin));

  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
  pop.style.visibility = 'visible';
};

window.cancelPendingChatMediaTap = function () {};

window.scheduleChatMediaOpen = function (_eventOrEl, openFn) {
  if (typeof openFn === 'function') openFn();
};

window.onReactionBadgeClick = function (event, msgId) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }
  if (!msgId) return;
  const itemEl = event && event.target && typeof event.target.closest === 'function'
    ? event.target.closest('.reaction-item')
    : null;
  const chosenEmoji = (itemEl && itemEl.dataset && itemEl.dataset.emoji) ? itemEl.dataset.emoji : '👍';
  window.triggerQuickBubbleReaction(msgId, chosenEmoji);
};

window.updateMessageReactionsUI = function (msgId, reactionsData) {
  const row = document.getElementById(msgId);
  if (!row) return;
  const bubble = row.querySelector('.msg-bubble');
  if (!bubble) return;

  let existingBadge = bubble.querySelector('.msg-reaction-badge');
  const newBadgeHtml = window.renderReactionsBadgeHtml(reactionsData, msgId);

  if (newBadgeHtml) {
    if (existingBadge) {
      existingBadge.outerHTML = newBadgeHtml;
    } else {
      bubble.insertAdjacentHTML('beforeend', newBadgeHtml);
    }
  } else if (existingBadge) {
    existingBadge.remove();
  }
};

function scrollToBottom(smooth = false) {
  const feed = document.getElementById('messages-feed');
  if (!feed) return;
  if (smooth) {
    feed.scrollTo({ top: feed.scrollHeight, behavior: 'smooth' });
  } else {
    feed.scrollTop = feed.scrollHeight;
  }
}

// Adapt to mobile virtual keyboard height changes (keep latest messages visible above keyboard)
if (window.visualViewport) {
  let prevViewportHeight = window.visualViewport.height;
  window.visualViewport.addEventListener('resize', () => {
    const currentHeight = window.visualViewport.height;
    const heightDiff = prevViewportHeight - currentHeight;
    prevViewportHeight = currentHeight;

    const feed = document.getElementById('messages-feed');
    const msgInput = document.getElementById('message-input');
    const isInputFocused = msgInput && (document.activeElement === msgInput || isMobileChatOpen());

    // When virtual keyboard opens (viewport height shrank by > 60px) and chat is active
    if (feed && heightDiff > 60 && isInputFocused) {
      scrollToBottom(false);
      requestAnimationFrame(() => scrollToBottom(false));
      setTimeout(() => scrollToBottom(false), 80);
      setTimeout(() => scrollToBottom(false), 200);
      setTimeout(() => scrollToBottom(false), 450);
    }
  });
}

function renderDirectFeed(targetUserId) {
  const feed = document.getElementById('messages-feed');
  feed.innerHTML = '';

  const allMsgs = state.directMessages[targetUserId] || [];
  // Cap in-memory array to 200 items to prevent unbounded heap growth on mobile
  if (allMsgs.length > 200) {
    state.directMessages[targetUserId] = allMsgs.slice(-200);
  }
  if (allMsgs.length === 0) {
    const emptyNotice = document.createElement('div');
    emptyNotice.style.cssText = 'margin: auto; text-align: center; color: var(--text-dim); font-size: 0.85rem;';
    emptyNotice.textContent = `Début de votre conversation privée avec ${(state.activeContact && (state.activeContact.display_name || state.activeContact.username)) || 'votre contact'}.`;
    feed.appendChild(emptyNotice);
    return;
  }

  // Render max 20 messages initially to keep mobile DOM ultra-lightweight
  const msgs = allMsgs.length > 20 ? allMsgs.slice(-20) : allMsgs;
  if (allMsgs.length > 20 && state.feedPagination && state.feedPagination[targetUserId]) {
    state.feedPagination[targetUserId].hasMore = true;
    state.feedPagination[targetUserId].oldestTimestamp = msgs[0].timestamp;
  }

  let lastDateKey = null;
  msgs.forEach(msg => {
    try {
      const dateKey = formatMessageDateGroup(msg.timestamp);
      if (dateKey && dateKey !== lastDateKey) {
        const sep = document.createElement('div');
        sep.className = 'chat-date-separator';
        sep.dataset.dateKey = dateKey;
        sep.innerHTML = `<span>${escapeHtml(dateKey)}</span>`;
        feed.appendChild(sep);
        lastDateKey = dateKey;
      }
      appendMessageToFeed(msg, false, false, false);
    } catch (err) {
      console.error('[-] Error rendering message:', err, msg);
    }
  });

  // Guarantee instant positioning on the very latest message even with heavy images
  scrollToBottom(false);
  requestAnimationFrame(() => scrollToBottom(false));
  setTimeout(() => scrollToBottom(false), 50);
  setTimeout(() => scrollToBottom(false), 200);
  setTimeout(() => {
    scrollToBottom(false);
    state.isInitialFeedLoading = false;
  }, 600);
}

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function sanitizeMediaUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('/uploads/') || trimmed.startsWith('/') || /^https?:\/\//i.test(trimmed) || /^blob:/i.test(trimmed)) {
    return trimmed.replace(/[\x00-\x1F\x7F<>"]/g, '');
  }
  return '';
}

function linkifyText(text) {
  if (!text) return '';
  const normalized = String(text)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
  const urlRegex = /(https?:\/\/[^\s]+)/g;
  let escaped = escapeHtml(normalized).replace(urlRegex, (url) => {
    return `<span class="chat-link" data-url="${url}" role="link" tabindex="0" onclick="handleChatLinkClick(event, this)">${url}</span>`;
  });

  // Highlight @username mentions
  const currentUsername = (state.user && state.user.username) ? state.user.username.toLowerCase() : '';
  const currentDisplayName = (state.user && state.user.displayName) ? state.user.displayName.toLowerCase() : '';
  const mentionRegex = /@([a-zA-Z0-9_\-]+)/g;
  escaped = escaped.replace(mentionRegex, (match, username) => {
    const lowerUser = username.toLowerCase();
    const isTous = lowerUser === 'tous' || lowerUser === 'all';
    const isSelf = isTous || lowerUser === currentUsername || (currentDisplayName && lowerUser === currentDisplayName);
    return `<span class="chat-mention-pill ${isSelf ? 'self-mention' : ''} ${isTous ? 'mention-all' : ''}" data-mention="${escapeHtml(username)}">@${escapeHtml(username)}</span>`;
  });

  return escaped.replace(/\n/g, '<br>');
}

function formatCollapsibleMessageHtml(text, options = {}) {
  if (!text) return '';
  const normalized = String(text)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n{3,}/g, '\n\n');

  const isCaption = Boolean(options && options.isCaption);
  const maxChars = Number(options && options.maxChars) || (isCaption ? 260 : 520);
  const maxLines = Number(options && options.maxLines) || (isCaption ? 5 : 10);
  const minHiddenChars = isCaption ? 30 : 45;

  const lines = normalized.split('\n');
  const exceedsLines = lines.length > maxLines;
  const exceedsChars = normalized.length > maxChars;

  if (!exceedsLines && !exceedsChars) {
    return linkifyText(normalized);
  }

  let cutIdx = normalized.length;
  if (exceedsLines) {
    cutIdx = Math.min(cutIdx, lines.slice(0, maxLines).join('\n').length);
  }
  if (exceedsChars) {
    cutIdx = Math.min(cutIdx, maxChars);
  }

  // Avoid cutting inside a URL (https://...) or @mention or mid-word
  const urlOrMentionRegex = /(https?:\/\/[^\s]+|@[a-zA-Z0-9_\-]+)/g;
  let tokenMatch;
  while ((tokenMatch = urlOrMentionRegex.exec(normalized)) !== null) {
    const start = tokenMatch.index;
    const end = start + tokenMatch[0].length;
    if (start < cutIdx && cutIdx < end) {
      cutIdx = start > 24 ? start : end;
      break;
    }
  }

  if (cutIdx < normalized.length && !/\s/.test(normalized[cutIdx])) {
    const windowStart = Math.max(0, cutIdx - 60);
    const sliceWindow = normalized.slice(windowStart, cutIdx);
    const lastSpaceRel = Math.max(sliceWindow.lastIndexOf(' '), sliceWindow.lastIndexOf('\n'));
    if (lastSpaceRel > 12) {
      cutIdx = windowStart + lastSpaceRel;
    }
  }

  const shortText = normalized.slice(0, cutIdx).trimEnd();
  const remainingText = normalized.slice(cutIdx).trim();

  // Never show "Lire la suite" for a tiny tail of 1-2 words
  if (!shortText || (remainingText.length < minHiddenChars && !exceedsLines)) {
    return linkifyText(normalized);
  }

  return `<span class="msg-collapsible is-collapsed" data-collapsed="true"><span class="msg-text-short">${linkifyText(shortText)}<span class="msg-ellipsis">…</span></span><span class="msg-text-full">${linkifyText(normalized)}</span><button type="button" class="msg-read-more-btn" onclick="window.toggleMessageReadMore(event, this)" onpointerdown="event.stopPropagation()" ontouchstart="event.stopPropagation()">Lire la suite</button></span>`;
}

window.toggleMessageReadMore = function (event, btnEl) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }
  if (!btnEl) return;
  const wrapper = btnEl.closest('.msg-collapsible');
  if (!wrapper) return;
  const isCollapsed = wrapper.classList.contains('is-collapsed');
  if (isCollapsed) {
    wrapper.classList.remove('is-collapsed');
    wrapper.dataset.collapsed = 'false';
    btnEl.textContent = 'Voir moins';
  } else {
    wrapper.classList.add('is-collapsed');
    wrapper.dataset.collapsed = 'true';
    btnEl.textContent = 'Lire la suite';
  }
};

window.expandCollapsibleForElement = function (el) {
  if (!el || typeof el.closest !== 'function') return;
  const wrapper = el.closest('.msg-collapsible.is-collapsed');
  if (!wrapper) return;
  wrapper.classList.remove('is-collapsed');
  wrapper.dataset.collapsed = 'false';
  const btn = wrapper.querySelector('.msg-read-more-btn');
  if (btn) btn.textContent = 'Voir moins';
};

// ---- Link Preview Engine (with Promise Caching & Hotlink Protection) ----
const _linkPreviewCache = new Map(); // url -> Promise<data>

function extractFirstUrl(text) {
  if (!text) return null;
  const m = String(text).match(/https?:\/\/[^\s<>"]+/i);
  if (!m) return null;
  let url = m[0];
  // Strip trailing punctuation attached to url
  url = url.replace(/[.,;:!?)\]>]+$/, '');
  return url;
}

async function fetchLinkPreview(url) {
  if (!url) return null;
  if (_linkPreviewCache.has(url)) {
    return await _linkPreviewCache.get(url);
  }

  const promise = (async () => {
    try {
      const res = await authFetch(`/api/link-preview?url=${encodeURIComponent(url)}`);
      if (!res.ok) return null;
      const data = await res.json();
      return (data && (data.title || data.image || data.description)) ? data : null;
    } catch {
      return null;
    }
  })();

  _linkPreviewCache.set(url, promise);
  return await promise;
}

function buildLinkPreviewCard(data) {
  if (!data || (!data.title && !data.image && !data.description)) return null;
  const card = document.createElement('div');
  card.dataset.url = data.url;
  card.setAttribute('role', 'link');
  card.setAttribute('tabindex', '0');
  card.setAttribute('onclick', 'handleChatLinkClick(event, this)');
  card.className = 'link-preview-card';
  card.style.cursor = 'pointer';

  let imageHtml = '';
  if (data.image) {
    imageHtml = `
      <div class="link-preview-image-wrapper">
        <img class="link-preview-image" src="${escapeHtml(data.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.closest('.link-preview-image-wrapper')?.remove()">
      </div>
    `;
  }

  card.innerHTML = `
    ${imageHtml}
    <div class="link-preview-body">
      ${data.domain ? `<span class="link-preview-domain"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path></svg>${escapeHtml(data.domain)}</span>` : ''}
      ${data.title ? `<span class="link-preview-title">${escapeHtml(data.title)}</span>` : ''}
      ${data.description ? `<span class="link-preview-desc">${escapeHtml(data.description)}</span>` : ''}
    </div>
  `;
  return card;
}

async function attachLinkPreviews(rowEl) {
  if (!rowEl) return;
  const bubble = rowEl.querySelector('.msg-bubble');
  if (!bubble) return;

  // Only text bubbles (skip media and voice notes)
  if (bubble.classList.contains('media-bubble') || bubble.classList.contains('image-bubble') ||
    bubble.classList.contains('video-bubble') || bubble.classList.contains('file-bubble') ||
    bubble.classList.contains('audio-bubble')) return;
  if (rowEl.querySelector('.link-preview-card') || rowEl.querySelector('.link-preview-loading')) return;

  const linkEl = bubble.querySelector('.chat-link');
  let url = linkEl ? (linkEl.dataset.url || linkEl.getAttribute('href')) : null;
  if (!url) {
    const metaEl = bubble.querySelector('.msg-meta');
    const tempText = metaEl ? bubble.innerText.replace(metaEl.innerText, '') : bubble.innerText;
    url = extractFirstUrl(tempText);
  }
  if (!url || !url.startsWith('http')) return;

  // Ensure message bubble has a vertical column wrapper so the preview card sits cleanly on top outside msg-bubble
  let msgCol = rowEl.querySelector('.msg-col');
  if (!msgCol) {
    msgCol = document.createElement('div');
    msgCol.className = 'msg-col';
    const isMe = rowEl.classList.contains('me') || rowEl.dataset.isMe === 'true';
    msgCol.style.cssText = `display: flex; flex-direction: column; ${isMe ? 'align-items: flex-end;' : 'align-items: flex-start;'} max-width: 100%;`;
    bubble.parentNode.insertBefore(msgCol, bubble);
    msgCol.appendChild(bubble);
  }

  // If already resolved in cache, render immediately without any loading spinner
  if (_linkPreviewCache.has(url)) {
    const cachedData = await _linkPreviewCache.get(url);
    if (cachedData && !rowEl.querySelector('.link-preview-card')) {
      const card = buildLinkPreviewCard(cachedData);
      if (card) {
        msgCol.insertBefore(card, bubble);
      }
      return;
    }
  }

  // Not in cache: show subtle spinner and fetch
  const loader = document.createElement('div');
  loader.className = 'link-preview-loading';
  loader.innerHTML = `<div class="link-preview-spinner"></div><span>Aperçu du lien…</span>`;
  msgCol.insertBefore(loader, bubble);

  const data = await fetchLinkPreview(url);
  loader.remove();

  if (data && !rowEl.querySelector('.link-preview-card')) {
    const card = buildLinkPreviewCard(data);
    if (card) {
      msgCol.insertBefore(card, bubble);
      const feed = document.getElementById('messages-feed');
      if (feed) {
        const distFromBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight;
        if (distFromBottom < 60) {
          scrollToBottom(false);
        }
      }
    }
  }
}



function getOnlyEmojisCount(str) {
  if (!str) return 0;
  const trimmed = String(str).trim();
  if (!trimmed) return 0;

  const emojiRegex = /(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g;
  const nonEmojiText = trimmed.replace(emojiRegex, '').replace(/[\s\uFE0F\u200D]+/g, '');
  if (nonEmojiText.length > 0) return 0;

  const matches = trimmed.match(emojiRegex);
  return matches ? matches.length : 0;
}

function getMessageSenderInfo(msg, isMe, isSalon) {
  if (isMe) {
    const u = state.user || {};
    const name = u.display_name || u.name || u.username || 'Vous';
    const avatar = u.avatar_url || u.avatarUrl || u.avatar || null;
    const initial = (name.trim()[0] || 'V').toUpperCase();
    return { name, avatar, initial };
  }

  const senderId = String(msg.senderId || msg.sender_id || '');
  let avatar = msg.senderAvatarUrl || msg.sender_avatar_url || msg.senderAvatar || msg.avatar_url || msg.avatarUrl || null;
  let name = msg.senderName || msg.sender_name || '';

  if (!isSalon && !avatar && state.activeContact) {
    avatar = state.activeContact.avatar_url || state.activeContact.avatarUrl || state.activeContact.avatar || null;
    if (!name) name = state.activeContact.display_name || state.activeContact.name || state.activeContact.username || '';
  }

  if (!avatar && state.activeContact && String(state.activeContact.id) === senderId) {
    avatar = state.activeContact.avatar_url || state.activeContact.avatarUrl || state.activeContact.avatar || null;
    if (!name) name = state.activeContact.display_name || state.activeContact.name || state.activeContact.username || '';
  }

  if (!avatar && Array.isArray(state.contacts)) {
    const c = state.contacts.find(x => String(x.id) === senderId);
    if (c) {
      avatar = c.avatar_url || c.avatarUrl || c.avatar || null;
      if (!name) name = c.display_name || c.name || c.username || '';
    }
  }

  if (!avatar && state.activeSalon && state.salonMembers) {
    const members = state.salonMembers[state.activeSalon.id] || [];
    const m = members.find(x => String(x.id || x.userId || x.user_id) === senderId);
    if (m) {
      avatar = m.avatar_url || m.avatarUrl || m.avatar || null;
      if (!name) name = m.display_name || m.name || m.username || '';
    }
  }

  if (!name) name = msg.senderName || msg.sender_name || 'Contact';
  const initial = (name.trim()[0] || '?').toUpperCase();
  return { name, avatar, initial };
}

function createMessageRowElement(msg, isSos = false) {
  const currentUserId = state.user ? String(state.user.id || '') : '';
  const msgSenderId = String(msg.senderId || msg.sender_id || '');
  const isMe = currentUserId !== '' && msgSenderId !== '' && currentUserId === msgSenderId;
  const isSalon = Boolean(msg.channel_type === 'salon' || msg.channelType === 'salon' || (state.activeSalon && state.activeTab === 'salons'));
  const senderInfo = getMessageSenderInfo(msg, isMe, isSalon);
  const row = document.createElement('div');
  const msgId = msg.id || 'msg_' + Date.now();
  row.id = msgId;
  row.dataset.msgId = msgId;
  row.dataset.sender = senderInfo.name;
  row.dataset.timestamp = msg.timestamp || '';
  row._msgContent = msg.content;

  const isSalonAdminOrCreator = Boolean(isSalon && state.activeSalon && (state.activeSalon.my_role === 'creator' || state.activeSalon.my_role === 'admin' || String(state.activeSalon.created_by) === currentUserId || String(state.activeSalon.creator_id) === currentUserId));
  const canDelete = isMe || (state.user && state.user.role === 'admin') || isSalonAdminOrCreator;
  row.dataset.canDelete = canDelete ? 'true' : 'false';
  row.dataset.isMe = isMe ? 'true' : 'false';
  row.className = `message-row ${isMe ? 'me' : 'other'} ${isSos ? 'sos' : ''}`;

  let parsedContent = null;
  if (typeof msg.content === 'object' && msg.content !== null) {
    parsedContent = { ...msg.content };
  } else if (typeof msg.content === 'string') {
    try {
      parsedContent = JSON.parse(msg.content);
    } catch (e) {
      parsedContent = { type: 'text', text: msg.content };
    }
  }

  // Unpack nested JSON strings if present
  while (parsedContent && typeof parsedContent.text === 'string' && (parsedContent.text.startsWith('{"') || parsedContent.text.startsWith('{&quot;'))) {
    try {
      const inner = JSON.parse(parsedContent.text.replace(/&quot;/g, '"'));
      if (!parsedContent.replyTo && inner.replyTo) parsedContent.replyTo = inner.replyTo;
      if (inner.text !== undefined) parsedContent.text = inner.text;
      if (inner.type) parsedContent.type = inner.type;
      if (inner.url) parsedContent.url = inner.url;
    } catch (e) {
      break;
    }
  }

  if (msg.replyTo && !parsedContent.replyTo) {
    parsedContent.replyTo = msg.replyTo;
  }

  // Quoted reply box if replying to another message (WhatsApp Rich Preview)
  let quotedReplyHtml = '';
  if (parsedContent && parsedContent.replyTo) {
    let replySender = parsedContent.replyTo.senderName || 'Membre';
    let replyText = parsedContent.replyTo.previewText || parsedContent.replyTo.text || '';
    let replyType = parsedContent.replyTo.type || 'text';
    let replyMediaUrl = parsedContent.replyTo.mediaUrl || parsedContent.replyTo.url || '';

    // If no mediaUrl directly in replyTo (or if it is an expired optimistic blob URL), search for it in current messages or DOM
    if ((!replyMediaUrl || replyMediaUrl.startsWith('blob:')) && parsedContent.replyTo.id) {
      const activeList = (state.activeContact ? state.directMessages[state.activeContact.id] : state.activeSalon ? state.salonMessages[state.activeSalon.id] : []) || [];
      const found = activeList.find(m => m.id === parsedContent.replyTo.id);
      if (found && found.content) {
        let fContent = typeof found.content === 'object' ? found.content : null;
        if (!fContent && typeof found.content === 'string') {
          try { fContent = JSON.parse(found.content); } catch (e) { }
        }
        if (fContent) {
          if (fContent.url && !String(fContent.url).startsWith('blob:')) replyMediaUrl = fContent.url;
          if (fContent.type) replyType = fContent.type;
        }
      }
      if (!replyMediaUrl || replyMediaUrl.startsWith('blob:')) {
        const origRow = document.getElementById(parsedContent.replyTo.id) || document.querySelector(`[data-msg-id="${parsedContent.replyTo.id}"]`);
        if (origRow) {
          const imgEl = origRow.querySelector('.chat-image-card img');
          if (imgEl && imgEl.src) {
            replyMediaUrl = imgEl.getAttribute('src') || imgEl.src;
            replyType = 'image';
          }
          const stickerEl = origRow.querySelector('.chat-sticker-card img');
          if (stickerEl && stickerEl.src) {
            replyMediaUrl = stickerEl.getAttribute('src') || stickerEl.src;
            replyType = 'sticker';
          }
          const vidEl = origRow.querySelector('.chat-video-card video');
          if (vidEl && (vidEl.src || vidEl.currentSrc)) {
            replyMediaUrl = vidEl.getAttribute('src') || vidEl.currentSrc || vidEl.src;
            replyType = 'video';
          }
          const linkImg = origRow.querySelector('.link-preview-image');
          if (linkImg && linkImg.src) {
            replyMediaUrl = linkImg.getAttribute('src') || linkImg.src;
            if (replyType === 'text') replyType = 'link';
          }
        }
      }
    }

    if (typeof replyText === 'string' && (replyText.startsWith('{"') || replyText.startsWith('{&quot;'))) {
      try {
        const inner = JSON.parse(replyText.replace(/&quot;/g, '"'));
        replyText = inner.text || inner.previewText || 'Message';
        if (inner.type) replyType = inner.type;
        if (inner.url && !replyMediaUrl) replyMediaUrl = inner.url;
      } catch (e) { }
    }

    let mediaIconSvg = '';
    if (replyType === 'image' || replyType === 'sticker') {
      mediaIconSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: -2px; flex-shrink: 0;"><rect x="3" y="3" width="18" height="18" rx="3" ry="3"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>`;
    } else if (replyType === 'video') {
      mediaIconSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: -2px; flex-shrink: 0;"><polygon points="23 7 16 12 23 17 23 7"></polygon><rect x="1" y="5" width="15" height="14" rx="2" ry="2"></rect></svg>`;
    } else if (replyType === 'audio') {
      mediaIconSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: -2px; flex-shrink: 0;"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line></svg>`;
    } else if (replyType === 'file') {
      mediaIconSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: -2px; flex-shrink: 0;"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>`;
    } else if (replyType === 'link') {
      mediaIconSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: -2px; flex-shrink: 0;"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>`;
    }

    let thumbHtml = '';
    const safeReplyUrl = sanitizeMediaUrl(replyMediaUrl);
    const isAudioReply = replyType === 'audio' || replyType === 'voice' || /^Note vocale/i.test(String(replyText || ''));
    const isVideoReply = !isAudioReply && replyType !== 'file' && replyType !== 'image' && replyType !== 'sticker' && (replyType === 'video' || (replyType === 'text' && safeReplyUrl && /\.(mp4|mov|m4v|ogv)(\?|#|$)/i.test(safeReplyUrl)));
    if (safeReplyUrl && isVideoReply) {
      const escapedVidUrl = escapeHtml(safeReplyUrl.includes('#') ? safeReplyUrl : `${safeReplyUrl}#t=0.1`);
      thumbHtml = `
        <div class="quoted-media-thumb quoted-video-thumb">
          <video src="${escapedVidUrl}" muted playsinline preload="metadata" onloadedmetadata="try{if(this.currentTime===0)this.currentTime=0.1;}catch(e){}" onerror="this.style.display='none'"></video>
          <div class="quoted-video-play-badge">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"></polygon></svg>
          </div>
        </div>
      `;
    } else if (!isAudioReply && safeReplyUrl && (replyType === 'image' || replyType === 'sticker' || replyType === 'link')) {
      thumbHtml = `
        <div class="quoted-media-thumb">
          <img src="${escapeHtml(safeReplyUrl)}" alt="" loading="lazy" onerror="this.parentElement.style.display='none'">
        </div>
      `;
    } else if (replyType === 'file') {
      thumbHtml = `
        <div class="quoted-media-thumb quoted-file-thumb">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
          </svg>
        </div>
      `;
    }

    quotedReplyHtml = `
      <div class="msg-quoted-reply ${thumbHtml ? 'has-media-thumb' : ''}" onclick="scrollToMessage('${escapeHtml(parsedContent.replyTo.id)}')">
        <div class="quoted-reply-left">
          <div class="quoted-author">${escapeHtml(replySender)}</div>
          <div class="quoted-text">${mediaIconSvg}<span>${escapeHtml(replyText)}</span></div>
        </div>
        ${thumbHtml}
      </div>
    `;
  }

  let bodyHtml = '';
  let textContent = '';
  const mediaCaption = (parsedContent && typeof parsedContent.caption === 'string') ? parsedContent.caption.trim() : '';
  const mediaCaptionHtml = mediaCaption ? `<div class="msg-media-caption">${formatCollapsibleMessageHtml(mediaCaption, { isCaption: true })}</div>` : '';

  if (parsedContent && parsedContent.type === 'sticker') {
    const fn = escapeHtml(parsedContent.name || 'Sticker');
    const safeUrl = sanitizeMediaUrl(parsedContent.url);
    const escapedUrl = escapeHtml(safeUrl);
    bodyHtml = `
      <div class="chat-sticker-card">
        <img src="${escapedUrl}" alt="${fn}" class="chat-sticker-img" loading="lazy">
      </div>
    `;
  } else if (parsedContent && parsedContent.type === 'image') {
    const fn = escapeHtml(parsedContent.fileName || 'Image');
    const safeUrl = sanitizeMediaUrl(parsedContent.url);
    const escapedUrl = escapeHtml(safeUrl);
    const isUploading = Boolean(msg.status === 'uploading');
    bodyHtml = `
      <div class="chat-image-card" onclick="openLightbox('${escapedUrl}', '${fn}', event)" style="position: relative;">
        <img src="${escapedUrl}" alt="${fn}" loading="lazy">
        ${isUploading ? `
        <div class="optimistic-upload-spinner" title="Envoi en cours...">
          <div class="spinner-ring-wa"></div>
        </div>` : ''}
        ${!isMe && !isUploading ? `
        <a href="${escapedUrl}" download="${fn}" class="media-download-overlay" onclick="handleMediaDownload(event, this);" title="Télécharger">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
            <polyline points="7 10 12 15 17 10"></polyline>
            <line x1="12" y1="15" x2="12" y2="3"></line>
          </svg>
        </a>` : ''}
      </div>
      ${mediaCaptionHtml}
    `;
  } else if (parsedContent && parsedContent.type === 'video') {
    const fn = escapeHtml(parsedContent.fileName || 'Video');
    const safeUrl = sanitizeMediaUrl(parsedContent.url);
    const escapedUrl = escapeHtml(safeUrl);
    const thumbVidUrl = escapedUrl.includes('#') ? escapedUrl : `${escapedUrl}#t=0.1`;
    const isUploading = Boolean(msg.status === 'uploading');
    const safeUrlJs = escapedUrl.replace(/'/g, "\\'");
    const safeFnJs = fn.replace(/'/g, "\\'");
    bodyHtml = `
      <div class="chat-video-card" data-url="${escapedUrl}" data-fn="${fn}" style="position: relative; cursor: pointer;" onclick="window.openVideoLightbox && window.openVideoLightbox('${safeUrlJs}', '${safeFnJs}', event)">
        <video src="${thumbVidUrl}" muted preload="metadata" playsinline webkit-playsinline disablepictureinpicture class="chat-video-player" onloadedmetadata="try{if(this.currentTime===0)this.currentTime=0.1; var d=this.duration; if(isFinite(d)&&d>0){var b=this.parentElement.querySelector('.video-duration-text'); if(b && typeof formatDuration==='function') b.textContent=formatDuration(d);}}catch(e){}"></video>
        ${isUploading ? `
        <div class="optimistic-upload-spinner" title="Envoi en cours...">
          <div class="spinner-ring-wa"></div>
        </div>` : `
        <div class="native-video-play-overlay" aria-hidden="true">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
            <polygon points="7 4 20 12 7 20 7 4"></polygon>
          </svg>
        </div>`}
        <div class="video-duration-pill" aria-hidden="true">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
            <polygon points="23 7 16 12 23 17 23 7"></polygon>
            <rect x="1" y="5" width="15" height="14" rx="2" ry="2"></rect>
          </svg>
          <span class="video-duration-text">Vidéo</span>
        </div>
        ${!isMe && !isUploading ? `
        <a href="${escapedUrl}" download="${fn}" class="media-download-overlay" onclick="handleMediaDownload(event, this);" title="Télécharger la vidéo">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
            <polyline points="7 10 12 15 17 10"></polyline>
            <line x1="12" y1="15" x2="12" y2="3"></line>
          </svg>
        </a>` : ''}
      </div>
      ${mediaCaptionHtml}
    `;
  } else if (parsedContent && parsedContent.type === 'file') {
    const fn = escapeHtml(parsedContent.fileName || 'Document');
    const safeUrl = sanitizeMediaUrl(parsedContent.url);
    const escapedUrl = escapeHtml(safeUrl);
    const isUploading = Boolean(msg.status === 'uploading');
    const isOfflineCached = Boolean(
      safeUrl &&
      window.DigiComAndroid &&
      typeof window.DigiComAndroid.isDocumentCachedOffline === 'function' &&
      window.DigiComAndroid.isDocumentCachedOffline(safeUrl, parsedContent.fileName || 'Document')
    );
    const sizeText = formatBytes(parsedContent.fileSize) + (isOfflineCached ? ' • Hors-ligne ✓' : '');
    bodyHtml = `
      <div class="chat-file-card" data-url="${escapedUrl}" data-fn="${fn}" data-base-size="${escapeHtml(formatBytes(parsedContent.fileSize))}" onclick="handleFileCardClick(event, this)" role="button" tabindex="0" style="position: relative; cursor: pointer;">
        <div class="file-icon-box">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
          </svg>
        </div>
        <div class="file-meta">
          <div class="file-name">${fn}</div>
          <div class="file-size">${escapeHtml(sizeText)}</div>
        </div>
        ${isUploading ? `
        <div class="optimistic-upload-spinner doc-spinner" title="Envoi en cours...">
          <div class="spinner-ring-wa"></div>
        </div>` : (!isMe ? `
        <div class="file-download-btn" onclick="handleMediaDownload(event, this);" title="Télécharger le fichier">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
            <polyline points="7 10 12 15 17 10"></polyline>
            <line x1="12" y1="15" x2="12" y2="3"></line>
          </svg>
          <span>Télécharger</span>
        </div>` : '')}
      </div>
      ${mediaCaptionHtml}
    `;
  } else if (parsedContent && parsedContent.type === 'audio') {
    const audioId = 'audio_' + Math.random().toString(36).substr(2, 9);
    const audioDur = parseFloat(parsedContent.duration || 0);
    const durationFormatted = audioDur > 0 ? formatDuration(audioDur) : '0:00';
    const safeUrl = sanitizeMediaUrl(parsedContent.url);
    const escapedUrl = escapeHtml(safeUrl);
    const waveformHtml = generateWaveformBars(safeUrl || audioId, 28);

    bodyHtml = `
      <div class="chat-voice-note" id="box_${audioId}">
        <audio id="${audioId}" src="${escapedUrl}" data-duration="${audioDur}" preload="metadata" playsinline webkit-playsinline
          onloadedmetadata="var d = (isFinite(this.duration) && this.duration > 0) ? this.duration : parseFloat(this.dataset.duration || 0); if(d > 0){ var el=document.getElementById('time_${audioId}'); if(el) el.textContent = '0:00 / ' + formatDuration(d); }"
          ontimeupdate="updateAudioProgress('${audioId}')"
          onended="resetAudioPlayback('${audioId}', true)">
          <source src="${escapedUrl}" type="${escapedUrl.endsWith('.m4a') ? 'audio/mp4' : 'audio/webm'}">
        </audio>

        <button type="button" class="voice-play-btn" onclick="toggleAudioPlay('${audioId}')" title="Lire / Pause" aria-label="Lire la note vocale">
          <svg id="icon_play_${audioId}" width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
            <polygon points="5 3 19 12 5 21 5 3"></polygon>
          </svg>
          <svg id="icon_pause_${audioId}" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style="display: none;">
            <rect x="6" y="4" width="4" height="16"></rect>
            <rect x="14" y="4" width="4" height="16"></rect>
          </svg>
        </button>
        
        <div class="voice-main-content">
          <div class="voice-progress-container" onclick="seekAudio(event, '${audioId}')" onpointerdown="window.initVoiceScrubber && window.initVoiceScrubber(this, '${audioId}')">
            <div class="voice-waveform-track" id="wave_${audioId}">
              ${waveformHtml}
            </div>
            <div class="voice-progress-thumb" id="thumb_${audioId}"></div>
          </div>
          
          <div class="voice-meta-row">
            <span class="voice-mic-icon">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path>
                <path d="M19 10v2a7 7 0 0 1-14 0v-2"></path>
                <line x1="12" y1="19" x2="12" y2="23"></line>
                <line x1="8" y1="23" x2="16" y2="23"></line>
              </svg>
            </span>
            <span class="voice-duration" id="time_${audioId}">0:00 / ${durationFormatted}</span>
          </div>
        </div>

        <button type="button" class="voice-speed-badge" id="speed_${audioId}" onclick="cycleAudioSpeed('${audioId}')" title="Vitesse de lecture">1x</button>
      </div>
      ${mediaCaptionHtml}
    `;
  } else if (parsedContent && (parsedContent.type === 'meeting' || parsedContent.type === 'scheduled_meeting')) {
    const fnCard = (typeof buildMeetingCardHtml === 'function') ? buildMeetingCardHtml : window.buildMeetingCardHtml;
    bodyHtml = fnCard ? fnCard(parsedContent, msg.id, msg.receiverId || (state.activeSalon ? state.activeSalon.id : '')) : '';
  } else if (parsedContent && (parsedContent.type === 'call_log' || (parsedContent.text && typeof parsedContent.text === 'string' && parsedContent.text.includes('"type":"call_log"')))) {
    if (parsedContent.type !== 'call_log' && typeof parsedContent.text === 'string') {
      try {
        const inner = JSON.parse(parsedContent.text);
        parsedContent = { ...parsedContent, ...inner };
      } catch (e) { }
    }

    const myIdClean = String((state.user && state.user.id) || '').replace(/^(user_|admin_)/, '');
    const callerIdClean = String(parsedContent.callerId || '').replace(/^(user_|admin_)/, '');
    const isCallerMe = Boolean(callerIdClean && myIdClean && callerIdClean === myIdClean);
    const isCompleted = parsedContent.status === 'completed';
    const isMissed = parsedContent.status === 'missed';
    const durationSec = Number(parsedContent.duration || 0);
    const durationFormatted = durationSec > 0 ? formatDuration(durationSec) : '';

    let iconBoxClass = 'call-success';
    let titleText = 'Appel vocal';
    let subText = durationFormatted ? `Durée : ${durationFormatted}` : 'Appel abouti';
    let arrowSvg = '';

    if (isCompleted) {
      iconBoxClass = 'call-success';
      titleText = isCallerMe ? 'Appel vocal sortant' : 'Appel vocal entrant';
      arrowSvg = isCallerMe
        ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="7" y1="17" x2="17" y2="7"></line><polyline points="7 7 17 7 17 17"></polyline></svg>`
        : `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="17" y1="7" x2="7" y2="17"></line><polyline points="17 17 7 17 7 7"></polyline></svg>`;
    } else if (isMissed) {
      iconBoxClass = 'call-missed';
      if (isCallerMe) {
        titleText = 'Appel vocal sans réponse';
        subText = 'Non répondu';
        arrowSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="7" y1="17" x2="17" y2="7"></line><polyline points="7 7 17 7 17 17"></polyline></svg>`;
      } else {
        titleText = 'Appel vocal manqué';
        subText = 'Appel manqué';
        arrowSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="17" y1="7" x2="7" y2="17"></line><polyline points="17 17 7 17 7 7"></polyline></svg>`;
      }
    } else {
      iconBoxClass = 'call-rejected';
      titleText = 'Appel vocal refusé';
      subText = isCallerMe ? 'Correspondant indisponible' : 'Appel refusé';
      arrowSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`;
    }

    bodyHtml = `
      <div class="chat-call-card ${isMissed ? 'missed' : ''}">
        <div class="chat-call-left">
          <div class="chat-call-icon-box ${iconBoxClass}">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path>
            </svg>
          </div>
          <div class="chat-call-info">
            <div class="chat-call-title">${escapeHtml(titleText)}</div>
            <div class="chat-call-subtitle">
              ${arrowSvg}
              <span>${escapeHtml(subText)}</span>
            </div>
          </div>
      </div>
    `;
  } else if (parsedContent && parsedContent.type === 'direct_contract_card') {
    const ctrId = parsedContent.contractId || '';
    const ctrTitle = escapeHtml(parsedContent.title || 'Micro-Contrat');
    const ctrDesc = escapeHtml(parsedContent.description || '');
    const ctrAmount = `${Number(parsedContent.amount || 0).toLocaleString('fr-FR')} ${escapeHtml(parsedContent.currency || 'FCFA')}`;
    const ctrDeadline = parsedContent.deadline ? new Date(parsedContent.deadline).toLocaleDateString('fr-FR') : 'Non spécifiée';
    const ctrStatus = parsedContent.status || 'pending';
    const myId = state.user ? state.user.id : '';
    const isCreator = (parsedContent.createdBy === myId);

    let statusPillClass = 'contract-status-pending';
    let statusLabel = 'En attente';
    if (ctrStatus === 'accepted') { statusPillClass = 'contract-status-accepted'; statusLabel = 'En cours'; }
    else if (ctrStatus === 'adjustment_requested') { statusPillClass = 'contract-status-adjustment'; statusLabel = 'À ajuster'; }
    else if (ctrStatus === 'completed') { statusPillClass = 'contract-status-completed'; statusLabel = 'Terminé'; }
    else if (ctrStatus === 'cancelled') { statusPillClass = 'contract-status-cancelled'; statusLabel = 'Annulé'; }

    let actionsHtml = '';
    if (['pending', 'adjustment_requested'].includes(ctrStatus)) {
      if (!isCreator || ctrStatus === 'adjustment_requested') {
        actionsHtml = `
          <div class="contract-actions-group">
            <button type="button" class="btn-contract-btn btn-contract-accept-lg" onclick="window.handleContractAction('${ctrId}', 'accept')">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
              <span>${ctrStatus === 'adjustment_requested' && isCreator ? "Accepter l'ajustement" : 'Accepter'}</span>
            </button>
            <div class="contract-actions-subrow">
              <button type="button" class="btn-contract-btn btn-contract-adjust-sm" onclick="window.handleContractAction('${ctrId}', 'adjust')">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
                <span>Ajuster</span>
              </button>
              <button type="button" class="btn-contract-btn btn-contract-reject-sm" onclick="window.handleContractAction('${ctrId}', '${isCreator ? 'cancel' : 'reject'}')">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                <span>${isCreator ? 'Annuler' : 'Rejeter'}</span>
              </button>
            </div>
          </div>
        `;
      } else {
        actionsHtml = `
          <div class="contract-actions-group">
            <button type="button" class="btn-contract-btn btn-contract-cancel-lg" onclick="window.handleContractAction('${ctrId}', 'cancel')">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
              <span>Annuler</span>
            </button>
          </div>
        `;
      }
    } else if (ctrStatus === 'accepted') {
      actionsHtml = `
        <div class="contract-actions-group">
          <button type="button" class="btn-contract-btn btn-contract-complete-lg" onclick="window.handleContractAction('${ctrId}', 'complete')">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>
            <span>Terminer</span>
          </button>
          <div class="contract-actions-subrow">
            <button type="button" class="btn-contract-btn btn-contract-reject-sm" style="width: 100%;" onclick="window.handleContractAction('${ctrId}', 'cancel')">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
              <span>Annuler</span>
            </button>
          </div>
        </div>
      `;
    }

    bodyHtml = `
      <div class="chat-contract-card-premium status-${ctrStatus}" data-contract-id="${escapeHtml(ctrId)}">
        <div class="contract-card-header-bar">
          <div class="contract-card-badge-pill">
            <span>MICRO-CONTRAT</span>
          </div>
          <div style="display: flex; align-items: center; gap: 6px;">
            <span class="contract-card-status-pill ${statusPillClass}">${statusLabel}</span>
            <button type="button" class="btn-contract-delete-sm" onclick="window.deleteDirectContract('${ctrId}')" title="Supprimer">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
            </button>
          </div>
        </div>

        <div class="contract-box-title">
          <div class="contract-title-text">${ctrTitle}</div>
          ${ctrDesc ? `<div class="contract-desc-text">${ctrDesc}</div>` : ''}
          ${parsedContent.actionNote ? `<div class="contract-note-text"><strong>Note :</strong> "${escapeHtml(parsedContent.actionNote)}"</div>` : ''}
        </div>

        <div class="contract-meta-row">
          <div class="contract-meta-item">
            <span class="contract-meta-label">Montant</span>
            <span class="contract-meta-val amount">${ctrAmount}</span>
          </div>
          <div class="contract-meta-item">
            <span class="contract-meta-label">Échéance</span>
            <span class="contract-meta-val">${ctrDeadline}</span>
          </div>
        </div>

        ${actionsHtml}
      </div>
    `;
  } else if (parsedContent && parsedContent.type === 'direct_payment_card') {
    const payAmount = `${Number(parsedContent.amount || 0).toLocaleString('fr-FR')} ${escapeHtml(parsedContent.currency || 'FCFA')}`;
    const payMethod = escapeHtml(parsedContent.paymentMethod || 'Mobile Money');
    const isMe = (parsedContent.paidBy === (state.user ? state.user.id : ''));
    const isConfirmed = (parsedContent.status === 'confirmed');

    bodyHtml = `
      <div class="direct-chat-contract-card" style="background: linear-gradient(145deg, #064e3b, #0f172a);">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
          <span style="font-size:0.7rem; font-weight:700; color:#34d399; text-transform:uppercase; letter-spacing:0.04em;">${isConfirmed ? 'Paiement Confirmé ✓' : 'Versement Déclaré'}</span>
          <span style="background:rgba(52,211,153,0.2); color:#34d399; font-weight:700; font-size:0.8rem; padding:2px 8px; border-radius:12px;">${payAmount}</span>
        </div>
        <div style="font-size:0.82rem; color:#e2e8f0; margin-top:2px;">Via <strong>${payMethod}</strong> ${parsedContent.reference ? `• Réf: ${escapeHtml(parsedContent.reference)}` : ''}</div>
        ${parsedContent.note ? `<div style="font-size:0.75rem; color:#cbd5e1; font-style:italic;">"${escapeHtml(parsedContent.note)}"</div>` : ''}
        <button type="button" class="btn-contract-action btn-contract-accept" style="margin-top:6px;" onclick="window.openDirectPaymentsModal && window.openDirectPaymentsModal()">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"></rect><line x1="12" y1="8" x2="12" y2="16"></line><line x1="8" y1="12" x2="16" y2="12"></line></svg>
          <span>${isConfirmed ? 'Voir la quittance' : (isMe ? 'Consulter le règlement' : 'Confirmer la réception')}</span>
        </button>
      </div>
    `;
    } else if (parsedContent && parsedContent.type === 'direct_deadline_card') {
      const dlTitle = escapeHtml(parsedContent.title || 'Échéance');
      const dlDate = parsedContent.dueDate ? new Date(parsedContent.dueDate).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }) : 'À définir';
      const dlDesc = parsedContent.description ? escapeHtml(parsedContent.description) : '';

      bodyHtml = `
      <div class="chat-contract-card-premium" style="background: linear-gradient(145deg, #0b1f1a, #091814);">
        <div class="contract-card-header-bar">
          <div class="contract-card-badge-pill">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
            <span>ÉCHÉANCE &amp; AGENDA</span>
          </div>
          <span class="contract-card-status-pill status-pill-pending">Planifié</span>
        </div>

        <div class="contract-box-title">
          <div class="contract-title-text">${dlTitle}</div>
          ${dlDesc ? `<div class="contract-desc-text">${dlDesc}</div>` : ''}
        </div>

        <div class="contract-box-deadline">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color: #34d399;"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
          <span>Date limite : <strong>${dlDate}</strong></span>
        </div>

        <button type="button" class="btn-contract-btn btn-contract-accept-lg" style="margin-top: 8px; width: 100%;" onclick="window.openDirectDeadlinesModal && window.openDirectDeadlinesModal()">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
          <span>Consulter dans l'Agenda</span>
        </button>
      </div>
    `;
    } else if (parsedContent && (parsedContent.isTaskAnnouncement || parsedContent.type === 'task_announcement')) {
      const isCreated = parsedContent.action !== 'updated';
      const taskTitle = escapeHtml(parsedContent.title || 'Tâche du salon');
      const creator = escapeHtml(parsedContent.creatorName || parsedContent.changerName || 'Membre');
      const assigned = escapeHtml(parsedContent.assignedName || 'Toute l\'équipe');

      // Status theme determination (in_progress = Orange, done = Cyan, todo = Purple)
      let statusTheme = 'todo';
      let statusLbl = parsedContent.statusLabel || (isCreated ? 'À faire' : 'Mise à jour');
      const rawStatus = (parsedContent.status || '').toLowerCase();
      if (rawStatus === 'in_progress' || /cours/i.test(statusLbl)) {
        statusTheme = 'in_progress';
        statusLbl = 'En cours';
      } else if (rawStatus === 'done' || /termin/i.test(statusLbl)) {
        statusTheme = 'done';
        statusLbl = 'Terminé';
      } else if (rawStatus === 'todo' || /faire/i.test(statusLbl) || isCreated) {
        statusTheme = 'todo';
        statusLbl = 'À faire';
      }
      const escapedStatusLbl = escapeHtml(statusLbl);

      bodyHtml = `
      <div class="chat-task-card">
        <div class="task-card-header">
          <div class="task-card-badge">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="9 11 12 14 22 4"></polyline>
              <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path>
            </svg>
            <span>${isCreated ? 'NOUVELLE TÂCHE' : 'MISE À JOUR DE TÂCHE'}</span>
          </div>
        </div>

        <div class="task-card-body">
          <div class="task-card-title">${taskTitle}</div>
          <div class="task-card-details">
            ${isCreated ? `
              <span class="task-detail-item">Créée par : <strong>${creator}</strong></span>
              <span class="task-detail-item">Assignée à : <strong>${assigned}</strong></span>
              <span class="task-detail-item">Statut initial : <strong class="status-${statusTheme}-text">${escapedStatusLbl}</strong></span>
            ` : `
              <span class="task-detail-item">Modifiée par : <strong>${creator}</strong></span>
              <span class="task-detail-item">Nouveau statut : <strong class="status-${statusTheme}-text">${escapedStatusLbl}</strong></span>
            `}
          </div>
        </div>

        <button type="button" class="btn-task-card-action" onclick="if(state.activeSalon){openSalonTasksModal(state.activeSalon.id);}">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
            <circle cx="12" cy="12" r="3"></circle>
          </svg>
          <span>Ouvrir les Tâches du Salon</span>
        </button>
      </div>
    `;
    } else if (parsedContent && parsedContent.type === 'task_reminder') {
      const taskTitle = escapeHtml(parsedContent.title || 'Tâche');
      const assignedName = escapeHtml(parsedContent.assignedName || 'Toute l\'équipe');
      const taskId = escapeHtml(parsedContent.taskId || '');

      bodyHtml = `
      <div class="chat-task-card task-reminder-card">
        <div class="task-card-header">
          <div class="task-card-badge reminder-badge">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="10"></circle>
              <polyline points="12 6 12 12 16 14"></polyline>
            </svg>
            <span>RAPPEL D'ÉCHÉANCE DU JOUR</span>
          </div>
        </div>

        <div class="task-card-body">
          <div class="task-card-title">${taskTitle}</div>
          <div class="task-reminder-desc">
            La tâche <strong>"${taskTitle}"</strong> (Assignée à : <strong>${assignedName}</strong>) est prévue pour <strong>aujourd'hui</strong> !<br>
            <span class="task-reminder-instruction">Si entamée, basculez sur <strong>En cours</strong>. Une fois terminée, passez sur <strong>Terminé</strong>.</span>
          </div>
        </div>

        <div class="task-quick-actions-row">
          <button type="button" class="btn-task-quick-action btn-task-start" onclick="window.moveSalonTask('${taskId}', 'in_progress')">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
            <span>Démarrer</span>
          </button>
          <button type="button" class="btn-task-quick-action btn-task-finish" onclick="window.moveSalonTask('${taskId}', 'done')">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
            <span>Fin</span>
          </button>
        </div>
      </div>
    `;
    } else if (parsedContent && (parsedContent.isDecisionAnnouncement || parsedContent.type === 'decision_announcement')) {
      const decisionTitle = escapeHtml(parsedContent.title || 'Décision Actée');
      const responsible = escapeHtml(parsedContent.responsibleName || 'Toute l\'équipe');
      const creator = escapeHtml(parsedContent.creatorName || 'Membre');
      const desc = escapeHtml(parsedContent.description || '');

      bodyHtml = `
      <div class="chat-task-card chat-decision-card">
        <div class="task-card-header">
          <div class="task-card-badge decision-badge">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>
            </svg>
            <span>DÉCISION ACTÉE</span>
          </div>
        </div>

        <div class="task-card-body">
          <div class="task-card-title">${decisionTitle}</div>
          ${desc ? `<div class="decision-card-desc-preview">${desc}</div>` : ''}
          <div class="task-card-details" style="margin-top: 0.35rem;">
            <span class="task-detail-item">Responsable : <strong>${responsible}</strong></span>
            <span class="task-detail-item">Acté par : <strong>${creator}</strong></span>
          </div>
        </div>

        <button type="button" class="btn-task-card-action btn-decision-action" onclick="if(state.activeSalon){openSalonDecisionsModal(state.activeSalon.id);}">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
            <circle cx="12" cy="12" r="3"></circle>
          </svg>
          <span>Consulter le Registre des Décisions</span>
        </button>
      </div>
    `;
    } else if (msg.pollId || (parsedContent && parsedContent.pollId)) {
      const pollId = msg.pollId || parsedContent.pollId;
      bodyHtml = `<div class="poll-container-placeholder" id="poll-container-${pollId}">${typeof window.buildPollSkeleton === 'function' ? window.buildPollSkeleton() : ''}</div>`;
      setTimeout(() => loadAndRenderPollCard(pollId), 50);
    } else {
      if (parsedContent && typeof parsedContent.text === 'string') {
        textContent = parsedContent.text;
      } else if (typeof msg.content === 'string') {
        textContent = msg.content;
      } else {
        textContent = (parsedContent && parsedContent.text !== undefined) ? String(parsedContent.text) : (typeof msg.content === 'object' ? (msg.content.text || '') : String(msg.content || ''));
      }

      // Fully unwrap stringified JSON in case of nested payload
      while (typeof textContent === 'string' && (textContent.startsWith('{"') || textContent.startsWith('{&quot;'))) {
        try {
          const inner = JSON.parse(textContent.replace(/&quot;/g, '"'));
          if (inner.text !== undefined) textContent = inner.text;
          else break;
        } catch (e) {
          break;
        }
      }

      bodyHtml = formatCollapsibleMessageHtml(textContent);
    }

    const timeStr = msg.timestamp ? safeParseDate(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    const isDeletedAudit = (msg.deleted_scope === 'sender_only' || msg.deletedScope === 'sender_only') && state.user && state.user.role === 'admin';
    const auditBadgeHtml = isDeletedAudit ? `<div class="msg-deleted-badge"><span style="display: inline-flex; align-items: center; gap: 4px;"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>Supprimé par le membre</span></div>` : '';

    const deleteBtnHtml = canDelete ? `
    <button type="button" class="msg-action-btn msg-btn-del" title="Supprimer ce message">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="3 6 5 6 21 6"></polyline>
        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
      </svg>
    </button>
  ` : '';

    const threadBtnHtml = isSalon ? `
    <button type="button" class="msg-action-btn msg-btn-thread" title="Discuter en fil">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
      </svg>
    </button>
  ` : '';

    const actionsHtml = `
    <div class="msg-actions">
      <button type="button" class="msg-action-btn msg-btn-react" title="Réagir à ce message">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10"></circle>
          <path d="M8 14s1.5 2 4 2 4-2 4-2"></path>
          <line x1="9" y1="9" x2="9.01" y2="9"></line>
          <line x1="15" y1="9" x2="15.01" y2="9"></line>
        </svg>
      </button>
      <button type="button" class="msg-action-btn msg-btn-reply" title="Répondre à ce message">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="9 17 4 12 9 7"></polyline>
          <path d="M20 18v-2a4 4 0 0 0-4-4H4"></path>
        </svg>
      </button>
      ${threadBtnHtml}
      <button type="button" class="msg-action-btn msg-btn-forward" title="Transférer ce message">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="15 14 20 9 15 4"></polyline>
          <path d="M4 20v-7a4 4 0 0 1 4-4h12"></path>
        </svg>
      </button>
      ${deleteBtnHtml}
    </div>
  `;

    const isRead = Boolean(msg.is_read === 1 || msg.is_read === true || msg.isRead === true);
    const isPending = msg.status === 'pending';

    const pendingClockHtml = `
    <span class="msg-status-pending" onclick="event.stopPropagation(); if (window.flushOutbox) window.flushOutbox();" title="En attente d'envoi. Touchez pour forcer l'envoi immédiat" style="font-size: 0.75rem; margin-left: 4px; color: #fbbf24; display: inline-flex; align-items: center; cursor: pointer;">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#fbbf24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="12" r="10"></circle>
        <polyline points="12 6 12 12 16 14"></polyline>
      </svg>
    </span>
  `;

    const currentSalonId = (msg.channel_type === 'salon' || msg.channelType === 'salon')
      ? (msg.receiver_id || msg.receiverId || (state.activeSalon ? state.activeSalon.id : ''))
      : (state.activeSalon ? state.activeSalon.id : '');
    const rawReadCount = Number(msg.read_count || msg.readCount || 0);
    const readCount = isRead ? Math.max(rawReadCount, 1) : 0;

    let readIndicatorHtml = '';
    if (msg.status === 'uploading') {
      readIndicatorHtml = `
      <span class="optimistic-upload-indicator" title="Envoi en cours...">
        <svg class="spin-svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#8696a0" stroke-width="2.5">
          <circle cx="12" cy="12" r="9" stroke-opacity="0.3"></circle>
          <path d="M12 3a9 9 0 0 1 9 9" stroke="#00a884"></path>
        </svg>
      </span>
    `;
    } else if (isPending) {
      readIndicatorHtml = pendingClockHtml;
    } else if (isSalon && currentSalonId) {
      if (isRead) {
        const countBadge = readCount > 0 ? `<span class="salon-read-count">${readCount}</span>` : '';
        readIndicatorHtml = `
        <button type="button" class="msg-read-receipt msg-status-eye read salon-read-btn" data-msg-id="${msgId}" data-salon-id="${currentSalonId}" title="Lu par ${readCount} membre(s) - Cliquer pour voir les détails" onclick="event.stopPropagation(); window.showSalonMessageReaders('${currentSalonId}', '${msgId}')">
          <div class="msg-read-avatar" style="width: 14px; height: 14px; box-shadow: none;">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="20 6 9 17 4 12"></polyline>
            </svg>
          </div>
          ${countBadge}
        </button>
      `;
      } else {
        readIndicatorHtml = `
        <span class="msg-read-receipt msg-status-eye unread" title="Message distribué (non lu)">
          <svg width="15" height="11" viewBox="0 0 16 11" fill="none" stroke="#8696a0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M1.5 6L4.5 9L11.5 2"/>
            <path d="M5.5 6L8.5 9L15.5 2"/>
          </svg>
        </span>
      `;
      }
    } else {
      // 1-to-1 Direct Messaging 4-State Read Receipt System
      const activeContactId = state.activeContact ? state.activeContact.id : msg.receiver_id;
      const isRecipientOnline = isUserOnline(activeContactId);

      if (isRead) {
        // 4. Lu (Read) -> Double coche BLEUE (#34b7f1)
        readIndicatorHtml = `
        <span class="msg-read-receipt msg-status-eye read" title="Message lu">
          <svg width="16" height="11" viewBox="0 0 16 11" fill="none" stroke="#34b7f1" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M1.5 6L4.5 9L11.5 2"/>
            <path d="M5.5 6L8.5 9L15.5 2"/>
          </svg>
        </span>
      `;
      } else if (isRecipientOnline) {
        // 3. Connecté mais pas encore lu (Delivered & Online) -> Double coche GRISE (#8696a0)
        readIndicatorHtml = `
        <span class="msg-read-receipt msg-status-eye delivered" title="Message distribué (destinataire en ligne)">
          <svg width="16" height="11" viewBox="0 0 16 11" fill="none" stroke="#8696a0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M1.5 6L4.5 9L11.5 2"/>
            <path d="M5.5 6L8.5 9L15.5 2"/>
          </svg>
        </span>
      `;
      } else {
        // 2. Envoyé au serveur mais destinataire hors-ligne -> Simple coche GRISE (#8696a0)
        readIndicatorHtml = `
        <span class="msg-read-receipt msg-status-eye sent" title="Message envoyé (destinataire hors-ligne)">
          <svg width="12" height="11" viewBox="0 0 12 11" fill="none" stroke="#8696a0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M1.5 6L4.5 9L10.5 2"/>
          </svg>
        </span>
      `;
      }
    }

    const isEdited = Boolean(msg.is_edited === 1 || msg.is_edited === true || msg.isEdited === true);
    const editedTagHtml = isEdited ? `<span class="msg-edited-tag">modifié</span>` : '';

    const metaHtml = `
    <span class="msg-meta">
      ${editedTagHtml}
      <span class="msg-meta-time">${timeStr}</span>
      ${isMe ? readIndicatorHtml : ''}
    </span>
  `;

    const contentType = parsedContent ? parsedContent.type : 'text';
    const isStickerBubble = contentType === 'sticker';
    const isMediaBubble = contentType === 'image' || contentType === 'video' || contentType === 'file';

    let emojiClass = '';
    if (!isMediaBubble && !isStickerBubble && contentType !== 'audio') {
      const emojiCount = getOnlyEmojisCount(textContent);
      if (emojiCount >= 1 && emojiCount <= 3) {
        emojiClass = `emoji-only-bubble emoji-only-${emojiCount}`;
      }
    }

    const bubbleTypeClass = isStickerBubble
      ? 'sticker-bubble'
      : (isMediaBubble
        ? `${contentType}-bubble media-bubble${mediaCaption ? ' has-caption' : ''}`
        : (contentType === 'audio' && mediaCaption ? 'audio-bubble has-caption' : emojiClass));
    const reactionsBadgeHtml = typeof window.renderReactionsBadgeHtml === 'function' ? window.renderReactionsBadgeHtml(msg.reactions, msg.id) : '';

    const isForwarded = Boolean(
      msg.is_forwarded === 1 || msg.is_forwarded === true || msg.isForwarded === true ||
      (parsedContent && (parsedContent.is_forwarded === true || parsedContent.isForwarded === true))
    );

    const forwardedBadgeHtml = isForwarded ? `
    <div class="msg-forwarded-badge">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="15 14 20 9 15 4"></polyline>
        <path d="M4 20v-7a4 4 0 0 1 4-4h12"></path>
      </svg>
      <span>Transféré</span>
    </div>
  ` : '';

    if (!isSalon) {
      // 1-on-1 private chat: purely clean bubbles, no sender name floating above or below (WhatsApp style)
      row.innerHTML = `
      <div style="display: inline-flex; align-items: flex-end; gap: 0.25rem; ${isMe ? 'flex-direction: row;' : 'flex-direction: row-reverse;'} width: fit-content; max-width: 100%; min-width: 0;">
        ${actionsHtml}
        <div class="msg-col" style="display: flex; flex-direction: column; ${isMe ? 'align-items: flex-end;' : 'align-items: flex-start;'} max-width: 100%; min-width: 0;">
          <div class="msg-bubble ${bubbleTypeClass}">
            ${forwardedBadgeHtml}
            ${auditBadgeHtml}
            ${quotedReplyHtml}
            ${bodyHtml}
            ${metaHtml}
            ${reactionsBadgeHtml}
          </div>
        </div>
      </div>
    `;
    } else {
      // Salon (group chat):
      if (isMe) {
        // My own messages in Salon: no "Vous", no avatar, clean bubble on the right
        row.innerHTML = `
        <div style="display: inline-flex; align-items: flex-end; gap: 0.25rem; flex-direction: row; width: fit-content; max-width: 100%; min-width: 0;">
          ${actionsHtml}
          <div class="msg-col" style="display: flex; flex-direction: column; align-items: flex-end; max-width: 100%; min-width: 0;">
            <div class="msg-bubble ${bubbleTypeClass}">
              ${forwardedBadgeHtml}
              ${auditBadgeHtml}
              ${quotedReplyHtml}
              ${bodyHtml}
              ${metaHtml}
              ${reactionsBadgeHtml}
            </div>
          </div>
        </div>
      `;
      } else {
        // Other members in Salon: display member's circular avatar on the side + their colored name at top of bubble
        const salonAvatarHtml = `
        <div class="salon-msg-avatar" title="${escapeHtml(senderInfo.name)}"${senderInfo.avatar ? ` onclick="openLightbox('${escapeHtml(senderInfo.avatar)}', '${escapeHtml(senderInfo.name)}')"` : ''}>
          ${senderInfo.avatar
            ? `<img src="${escapeHtml(senderInfo.avatar)}" alt="${escapeHtml(senderInfo.name)}" loading="lazy" onerror="this.onerror=null; this.parentElement.innerHTML='<div class=\\'salon-avatar-initial\\'>${senderInfo.initial}</div>';">`
            : `<div class="salon-avatar-initial">${senderInfo.initial}</div>`
          }
        </div>
      `;

        row.innerHTML = `
        <div style="display: flex; align-items: flex-end; gap: 6px; width: fit-content; max-width: 100%; min-width: 0;">
          ${salonAvatarHtml}
          <div style="display: inline-flex; align-items: flex-end; gap: 0.25rem; flex-direction: row-reverse; width: fit-content; max-width: 100%; min-width: 0;">
            ${actionsHtml}
            <div class="msg-col" style="display: flex; flex-direction: column; align-items: flex-start; max-width: 100%; min-width: 0;">
              <div class="msg-bubble ${bubbleTypeClass}">
                <div class="salon-sender-name">${escapeHtml(senderInfo.name)}</div>
                ${forwardedBadgeHtml}
                ${auditBadgeHtml}
                ${quotedReplyHtml}
                ${bodyHtml}
                ${metaHtml}
                ${reactionsBadgeHtml}
              </div>
            </div>
          </div>
        </div>
      `;
      }
    }

    if (parsedContent && parsedContent.type === 'audio') {
      const audioEl = row.querySelector('audio');
      if (audioEl) {
        setupAudioPlayer(audioEl.id);
      }
    }

    return row;
  }

  function prependOlderMessagesToFeed(olderMsgs) {
    const feed = document.getElementById('messages-feed');
    if (!feed || !olderMsgs || olderMsgs.length === 0) return;

    const previousScrollHeight = feed.scrollHeight;
    const previousScrollTop = feed.scrollTop;
    const prevBehavior = feed.style.scrollBehavior;
    feed.style.scrollBehavior = 'auto';

    const fragment = document.createDocumentFragment();
    let lastDateKey = null;

    olderMsgs.forEach(msg => {
      const dateKey = formatMessageDateGroup(msg.timestamp);
      if (dateKey && dateKey !== lastDateKey) {
        const sep = document.createElement('div');
        sep.className = 'chat-date-separator';
        sep.dataset.dateKey = dateKey;
        sep.innerHTML = `<span>${escapeHtml(dateKey)}</span>`;
        fragment.appendChild(sep);
        lastDateKey = dateKey;
      }
      const row = createMessageRowElement(msg, false);
      if (row) {
        fragment.appendChild(row);
        attachLinkPreviews(row);
      }
    });

    feed.insertBefore(fragment, feed.firstChild);

    // Maintain precise scroll position immediately
    const newScrollHeight = feed.scrollHeight;
    const heightDifference = newScrollHeight - previousScrollHeight;
    feed.scrollTop = previousScrollTop + heightDifference;

    requestAnimationFrame(() => {
      feed.style.scrollBehavior = prevBehavior || '';
    });
  }

  // RAM & VRAM Pruning Engine (Guarantees stability on 4GB / Older phones like Samsung Galaxy S9)
  const MAX_FEED_DOM_MESSAGES = 70;
  const PRUNE_BATCH_SIZE = 15;

  function pruneFeedDomIfNeeded() {
    const feed = document.getElementById('messages-feed');
    if (!feed) return;

    const messageRows = feed.querySelectorAll('.message-row');
    if (messageRows.length <= MAX_FEED_DOM_MESSAGES) return;

    // Only prune from the top if user is reading near the bottom of the feed (within 700px)
    const isNearBottom = (feed.scrollHeight - feed.scrollTop - feed.clientHeight) < 700;
    if (!isNearBottom) return;

    const countToRemove = Math.min(PRUNE_BATCH_SIZE, messageRows.length - (MAX_FEED_DOM_MESSAGES - 10));
    for (let i = 0; i < countToRemove; i++) {
      const row = messageRows[i];
      if (row && row.parentNode === feed) {
        // 1. Immediately pause and release media decoders/buffers to free RAM & VRAM
        row.querySelectorAll('audio, video').forEach(media => {
          try {
            media.pause();
            media.removeAttribute('src');
            media.load();
          } catch (e) { }
        });
        row.querySelectorAll('img').forEach(img => {
          try { img.src = ''; } catch (e) { }
        });
        feed.removeChild(row);
      }
    }

    // 2. Clean up any orphaned date separators at the top of the feed
    const firstChild = feed.firstElementChild;
    if (firstChild && firstChild.classList.contains('chat-date-separator')) {
      const nextElem = firstChild.nextElementSibling;
      if (!nextElem || nextElem.classList.contains('chat-date-separator')) {
        feed.removeChild(firstChild);
      }
    }

    // 3. Update pagination pointer so scrolling up seamlessly fetches older messages
    const newTopRow = feed.querySelector('.message-row');
    if (newTopRow && newTopRow.dataset.timestamp) {
      if (state.activeTab === 'salons' && state.activeSalon) {
        if (state.salonPagination && state.salonPagination[state.activeSalon.id]) {
          state.salonPagination[state.activeSalon.id].hasMore = true;
          state.salonPagination[state.activeSalon.id].oldestTimestamp = newTopRow.dataset.timestamp;
        }
      } else if (state.activeContact) {
        if (state.feedPagination && state.feedPagination[state.activeContact.id]) {
          state.feedPagination[state.activeContact.id].hasMore = true;
          state.feedPagination[state.activeContact.id].oldestTimestamp = newTopRow.dataset.timestamp;
        }
      }
    }
  }

  function appendMessageToFeed(msg, isSos = false, autoScroll = true, insertDateSep = true) {
    const feed = document.getElementById('messages-feed');
    if (!feed) return;

    if (insertDateSep) {
      const dateKey = formatMessageDateGroup(msg.timestamp);
      const dateSeps = feed.querySelectorAll('.chat-date-separator');
      const lastDateKey = dateSeps.length > 0 ? dateSeps[dateSeps.length - 1].dataset.dateKey : null;
      if (dateKey && dateKey !== lastDateKey) {
        const sep = document.createElement('div');
        sep.className = 'chat-date-separator';
        sep.dataset.dateKey = dateKey;
        sep.innerHTML = `<span>${escapeHtml(dateKey)}</span>`;
        feed.appendChild(sep);
      }
    }

    const row = createMessageRowElement(msg, isSos);
    if (!row) return;

    const parsedContent = typeof msg.content === 'object' ? msg.content : null;
    if (parsedContent && parsedContent.type === 'image') {
      const imgEl = row.querySelector('.chat-image-card img');
      if (imgEl) {
        imgEl.addEventListener('load', () => {
          const distFromBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight;
          if (autoScroll || distFromBottom < 60) {
            scrollToBottom(false);
          }
        }, { once: true });
      }
    }

    feed.appendChild(row);
    attachLinkPreviews(row);

    // Auto-prune top messages if feed exceeds safe memory threshold
    pruneFeedDomIfNeeded();

    if (autoScroll) {
      scrollToBottom(false);
      requestAnimationFrame(() => scrollToBottom(false));
      setTimeout(() => scrollToBottom(false), 50);
    }
  }

  function generateWaveformBars(seedStr, count = 28) {
    let hash = 0;
    const str = String(seedStr || 'audio');
    for (let i = 0; i < str.length; i++) {
      hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
    }
    const bars = [];
    for (let i = 0; i < count; i++) {
      const angle = i * 0.48 + (Math.abs(hash) % 13);
      const wave1 = Math.sin(angle) * 0.5 + 0.5;
      const wave2 = Math.cos(i * 0.95 + (Math.abs(hash) % 7)) * 0.5 + 0.5;
      const combined = wave1 * 0.65 + wave2 * 0.35;
      const bell = Math.sin((i / (count - 1)) * Math.PI);
      const height = Math.round(5 + combined * 15 * (0.35 + bell * 0.65));
      const finalH = Math.max(5, Math.min(22, height));
      bars.push(`<span class="v-bar" style="height:${finalH}px;"></span>`);
    }
    return bars.join('');
  }

  function formatDuration(sec) {
    if (!sec || isNaN(sec) || !isFinite(sec)) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  function setupAudioPlayer(audioId) {
    const audio = document.getElementById(audioId);
    const fill = document.getElementById('fill_' + audioId);
    const timeEl = document.getElementById('time_' + audioId);
    const playIcon = document.getElementById('icon_play_' + audioId);
    const pauseIcon = document.getElementById('icon_pause_' + audioId);

    if (!audio) return;

    const box = document.getElementById('box_' + audioId);
    if (box) {
      const container = box.querySelector('.voice-progress-container');
      if (container && window.initVoiceScrubber) {
        window.initVoiceScrubber(container, audioId);
      }
    }

    const updateDuration = () => {
      if (audio.duration && !isNaN(audio.duration) && isFinite(audio.duration)) {
        if (timeEl && audio.paused && (!audio.currentTime || audio.currentTime === 0)) {
          timeEl.textContent = formatDuration(audio.duration);
        }
      }
    };

    audio.addEventListener('loadedmetadata', updateDuration);
    audio.addEventListener('durationchange', updateDuration);

    audio.addEventListener('timeupdate', () => {
      if (audio.duration && isFinite(audio.duration)) {
        const pct = (audio.currentTime / audio.duration) * 100;
        if (fill) fill.style.width = pct + '%';
        if (timeEl) timeEl.textContent = formatDuration(audio.currentTime);
      }
    });

    audio.addEventListener('ended', () => {
      if (playIcon) playIcon.style.display = 'block';
      if (pauseIcon) pauseIcon.style.display = 'none';
      if (fill) fill.style.width = '0%';
      if (timeEl && audio.duration && isFinite(audio.duration)) {
        timeEl.textContent = formatDuration(audio.duration);
      }
    });
  }

  let globalAudioCtx = null;
  let currentBufferSource = null;

  window.handleChatLinkClick = function (event, linkEl) {
    if (window.preventSyntheticClickUntil && Date.now() < window.preventSyntheticClickUntil) {
      if (event) { event.preventDefault(); event.stopPropagation(); }
      return;
    }
    if (event) event.stopPropagation();
    const url = typeof linkEl === 'string' ? linkEl : (linkEl.dataset ? linkEl.dataset.url : linkEl.getAttribute('href'));
    if (url) {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  window.onNativeGallerySaved = function (success, fileName, mediaKind, errorMsg) {
    if (success) {
      const label = mediaKind === 'video' ? 'Vidéo enregistrée dans la Galerie' : 'Photo enregistrée dans la Galerie';
      if (typeof showInAppToast === 'function') {
        showInAppToast({
          title: label,
          body: `Album DigiCom • ${fileName || ''}`.replace(/\s*•\s*$/, ''),
          type: 'private'
        });
      } else if (typeof window.showToast === 'function') {
        window.showToast(`${label} (Album DigiCom)`, 'success');
      }
    } else if (errorMsg && typeof window.showToast === 'function') {
      window.showToast(errorMsg, 'error');
    }
  };

  // Native background Blob download helper (Zero page navigation, zero Chrome top loading bar, zero external tab)
  window.triggerNativeDownload = async function (url, fileName, event) {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    const cleanUrl = String(url || '').replace(/#t=[0-9.]+$/, '');
    if (!cleanUrl || cleanUrl === '#' || cleanUrl.endsWith('/#')) return;
    const safeName = fileName || cleanUrl.split('/').pop().split('?')[0] || ('fichier_' + Date.now());

    if (window.DigiComAndroid && typeof window.DigiComAndroid.downloadFile === 'function') {
      const absUrl = new URL(cleanUrl, window.location.origin).href;
      window.DigiComAndroid.downloadFile(absUrl, safeName, localStorage.getItem('digicom_token') || '');
      return;
    }

    // Electron Desktop (.deb / .exe): use same-origin attachment download so Electron's will-navigate guard
    // never diverts blob: URLs to xdg-open, and Chromium triggers native OS file saving immediately.
    if (window.digicomDesktop && window.digicomDesktop.isElectron) {
      if (typeof window.digicomDesktop.downloadFile === 'function') {
        const absUrl = new URL(cleanUrl, window.location.origin).href;
        window.digicomDesktop.downloadFile(absUrl, safeName);
      } else {
        const dlUrl = new URL(cleanUrl, window.location.origin);
        dlUrl.searchParams.set('download', '1');
        dlUrl.searchParams.set('name', safeName);
        let dlIframe = document.getElementById('digicom-electron-dl-frame');
        if (!dlIframe) {
          dlIframe = document.createElement('iframe');
          dlIframe.id = 'digicom-electron-dl-frame';
          dlIframe.style.display = 'none';
          document.body.appendChild(dlIframe);
        }
        dlIframe.src = dlUrl.href;
      }
      if (typeof showInAppToast === 'function') {
        showInAppToast({ title: 'Téléchargement lancé', body: safeName, type: 'private' });
      }
      return;
    }

    try {
      const res = await fetch(cleanUrl, { credentials: 'include' });
      if (!res.ok) throw new Error('Download failed');
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.style.display = 'none';
      a.href = blobUrl;
      a.download = safeName;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(blobUrl);
      }, 2000);
      if (typeof showInAppToast === 'function') {
        showInAppToast({ title: 'Téléchargement terminé', body: safeName, type: 'private' });
      }
    } catch (e) {
      const a = document.createElement('a');
      a.style.display = 'none';
      a.href = cleanUrl;
      a.download = safeName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
  };

  window.closeNativeDocumentSheet = function () {
    const modal = document.getElementById('native-doc-modal');
    if (modal) modal.style.display = 'none';
  };

  window.openNativeDocumentSheet = async function (url, fileName, fileSizeStr = '', event = null) {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    if (window.preventSyntheticClickUntil && Date.now() < window.preventSyntheticClickUntil) {
      return;
    }
    const cleanUrl = String(url || '').replace(/#t=[0-9.]+$/, '');
    if (!cleanUrl) return;
    ensureLightboxNativeGestures();
    resetLightboxTransform();
    pushAndroidBackState('video-lightbox');

    const modal = document.getElementById('native-doc-modal');
    const badgeEl = document.getElementById('native-doc-badge');
    const extEl = document.getElementById('native-doc-ext');
    const titleEl = document.getElementById('native-doc-title');
    const metaEl = document.getElementById('native-doc-meta');
    const previewEl = document.getElementById('native-doc-text-preview');
    const btnOpen = document.getElementById('btn-native-doc-open');
    const btnOpenLabel = document.getElementById('btn-native-doc-open-label');
    const btnShare = document.getElementById('btn-native-doc-share');
    const btnShareLabel = document.getElementById('btn-native-doc-share-label');
    const btnDownload = document.getElementById('btn-native-doc-download');

    if (!modal) {
      window.triggerNativeDownload(cleanUrl, fileName, event);
      return;
    }

    const safeName = fileName || cleanUrl.split('/').pop().split('?')[0] || 'Document';
    const extMatch = safeName.match(/\.([a-z0-9]{1,6})$/i) || cleanUrl.match(/\.([a-z0-9]{1,6})(\?|$)/i);
    const ext = extMatch ? extMatch[1].toUpperCase() : 'DOC';
    const hasNativeDocOpener = Boolean(
      window.DigiComAndroid &&
      typeof window.DigiComAndroid.hasNativeDocumentOpener === 'function' &&
      window.DigiComAndroid.hasNativeDocumentOpener()
    );
    const cachedAlready = hasNativeDocOpener &&
      typeof window.DigiComAndroid.isDocumentCachedOffline === 'function' &&
      window.DigiComAndroid.isDocumentCachedOffline(cleanUrl, safeName);

    if (titleEl) titleEl.textContent = safeName;
    if (extEl) extEl.textContent = ext;
    if (badgeEl) {
      badgeEl.className = 'native-doc-badge';
      if (ext === 'PDF') badgeEl.classList.add('type-pdf');
      else if (['DOC', 'DOCX', 'RTF', 'ODT'].includes(ext)) badgeEl.classList.add('type-word');
      else if (['XLS', 'XLSX', 'CSV', 'ODS'].includes(ext)) badgeEl.classList.add('type-excel');
      else if (['ZIP', 'RAR', '7Z', 'TAR', 'GZ'].includes(ext)) badgeEl.classList.add('type-archive');
    }

    const typeLabelMap = {
      PDF: 'Document PDF',
      DOC: 'Document Word',
      DOCX: 'Document Word',
      XLS: 'Feuille Excel',
      XLSX: 'Feuille Excel',
      CSV: 'Tableau CSV',
      PPT: 'Présentation',
      PPTX: 'Présentation',
      TXT: 'Fichier Texte',
      ZIP: 'Archive compressée',
      RAR: 'Archive compressée'
    };
    const typeDesc = typeLabelMap[ext] || `Fichier ${ext}`;
    if (metaEl) {
      const baseMeta = fileSizeStr ? `${typeDesc} • ${fileSizeStr}` : typeDesc;
      metaEl.textContent = cachedAlready ? `${baseMeta} • Hors-ligne ✓` : baseMeta;
    }

    if (previewEl) {
      previewEl.style.display = 'none';
      previewEl.textContent = '';
      if (['TXT', 'CSV', 'JSON', 'MD', 'LOG'].includes(ext)) {
        fetch(cleanUrl, { credentials: 'include' })
          .then(r => r.ok ? r.text() : '')
          .then(txt => {
            if (txt && previewEl) {
              previewEl.textContent = txt.slice(0, 4000);
              previewEl.style.display = 'block';
            }
          })
          .catch(() => { });
      }
    }

    if (btnOpen && hasNativeDocOpener) {
      btnOpen.style.display = 'inline-flex';
      if (btnShare) btnShare.className = 'native-doc-btn native-doc-btn-secondary';
      if (btnShareLabel) btnShareLabel.textContent = 'Partager avec…';
      if (btnOpenLabel) {
        btnOpenLabel.textContent = cachedAlready ? 'Ouvrir maintenant (Hors-ligne ✓)' : 'Ouvrir le document';
      }
      btnOpen.onclick = (ev) => {
        ev.stopPropagation();
        window.triggerNativeAndroidDocOpen(cleanUrl, safeName, null, btnOpenLabel);
      };
    } else {
      if (btnOpen) btnOpen.style.display = 'none';
      if (btnShare) btnShare.className = 'native-doc-btn native-doc-btn-primary';
      if (btnShareLabel) btnShareLabel.textContent = 'Ouvrir / Partager avec…';
    }

    if (btnShare) {
      btnShare.onclick = async (ev) => {
        ev.stopPropagation();
        if (window.DigiComAndroid && typeof window.DigiComAndroid.shareFile === 'function') {
          const absUrl = new URL(cleanUrl, window.location.origin).href;
          window.DigiComAndroid.shareFile(absUrl, safeName, localStorage.getItem('digicom_token') || '');
          window.closeNativeDocumentSheet();
          return;
        }
        const origLabel = btnShareLabel ? btnShareLabel.textContent : 'Ouvrir / Partager avec…';
        try {
          if (btnShareLabel) btnShareLabel.textContent = 'Préparation…';
          const res = await fetch(cleanUrl, { credentials: 'include' });
          if (!res.ok) throw new Error('Fetch error');
          const blob = await res.blob();
          const mime = blob.type || (ext === 'PDF' ? 'application/pdf' : 'application/octet-stream');
          const fileObj = new File([blob], safeName, { type: mime });
          if (navigator.canShare && navigator.canShare({ files: [fileObj] })) {
            await navigator.share({
              files: [fileObj],
              title: safeName
            });
            window.closeNativeDocumentSheet();
            return;
          }
          if (navigator.share) {
            await navigator.share({
              title: safeName,
              url: new URL(cleanUrl, window.location.origin).href
            });
            window.closeNativeDocumentSheet();
            return;
          }
        } catch (err) {
          if (err && err.name === 'AbortError') {
            if (btnShareLabel) btnShareLabel.textContent = origLabel;
            return;
          }
        } finally {
          if (btnShareLabel) btnShareLabel.textContent = origLabel;
        }
        window.triggerNativeDownload(cleanUrl, safeName);
        window.closeNativeDocumentSheet();
      };
    }

    if (btnDownload) {
      btnDownload.onclick = (ev) => {
        ev.stopPropagation();
        window.triggerNativeDownload(cleanUrl, safeName, ev);
        window.closeNativeDocumentSheet();
      };
    }

    modal.style.display = 'flex';
    pushAndroidBackState('doc-sheet');
    if (navigator.vibrate) {
      try { navigator.vibrate(10); } catch (e) { }
    }
  };

  const pendingNativeDocOpens = new Map();

  window.onNativeDocOpenStatus = function (reqId, stateStr, pct, errorMsg) {
    const entry = pendingNativeDocOpens.get(String(reqId));
    if (!entry) return;
    const { cardEl, labelEl, baseSizeText } = entry;
    const sizeEl = cardEl ? cardEl.querySelector('.file-size') : null;

    if (stateStr === 'PROGRESS') {
      if (sizeEl) sizeEl.textContent = `Ouverture… ${pct}%`;
      if (labelEl) labelEl.textContent = `Ouverture… ${pct}%`;
      return;
    }

    pendingNativeDocOpens.delete(String(reqId));
    if (cardEl) cardEl.dataset.opening = '';

    if (stateStr === 'OPENED') {
      if (sizeEl) {
        const cleanBase = (baseSizeText || '').replace(/\s*•\s*Hors-ligne\s*✓/g, '').trim();
        sizeEl.textContent = cleanBase ? `${cleanBase} • Hors-ligne ✓` : 'Hors-ligne ✓';
      }
      if (labelEl) labelEl.textContent = 'Ouvrir maintenant (Hors-ligne ✓)';
      window.closeNativeDocumentSheet();
    } else if (stateStr === 'ERROR') {
      if (sizeEl && baseSizeText) sizeEl.textContent = baseSizeText;
      if (labelEl) labelEl.textContent = 'Ouvrir le document';
      if (typeof showToast === 'function') {
        showToast(errorMsg || 'Impossible d\'ouvrir ce document hors-ligne.', 'error');
      }
    }
  };

  window.triggerNativeAndroidDocOpen = function (url, fileName, cardEl = null, labelEl = null) {
    if (!window.DigiComAndroid || typeof window.DigiComAndroid.openFileNatively !== 'function') return false;
    if (cardEl && cardEl.dataset.opening === '1') return true;
    if (cardEl) cardEl.dataset.opening = '1';

    const reqId = 'ndoc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const sizeEl = cardEl ? cardEl.querySelector('.file-size') : null;
    const baseSizeText = cardEl ? (cardEl.dataset.baseSize || (sizeEl ? sizeEl.textContent.trim() : '')) : '';
    pendingNativeDocOpens.set(reqId, { cardEl, labelEl, baseSizeText });

    const absUrl = new URL(url, window.location.origin).href;
    window.DigiComAndroid.openFileNatively(reqId, absUrl, fileName || 'Document', localStorage.getItem('digicom_token') || '');
    return true;
  };

  window.handleFileCardClick = function (event, cardEl) {
    if (window.preventSyntheticClickUntil && Date.now() < window.preventSyntheticClickUntil) {
      if (event) { event.preventDefault(); event.stopPropagation(); }
      return;
    }
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    const url = cardEl.dataset.url;
    const fn = cardEl.dataset.fn || 'Document';
    const sizeEl = cardEl.querySelector('.file-size');
    const sizeStr = sizeEl ? sizeEl.textContent.replace(/\s*•\s*Hors-ligne\s*✓/g, '').trim() : '';
    if (!url) return;

    // Étape 3: Direct 1-tap WhatsApp-style native document launch on Android APK (0ms delay, instant open!)
    if (
      window.DigiComAndroid &&
      typeof window.DigiComAndroid.hasNativeDocumentOpener === 'function' &&
      window.DigiComAndroid.hasNativeDocumentOpener()
    ) {
      if (navigator.vibrate) {
        try { navigator.vibrate(10); } catch (e) { }
      }
      window.triggerNativeAndroidDocOpen(url, fn, cardEl, null);
      return;
    }

    window.openNativeDocumentSheet(url, fn, sizeStr, null);
  };

  window.handleMediaDownload = function (event, btnEl) {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    if (window.preventSyntheticClickUntil && Date.now() < window.preventSyntheticClickUntil) {
      return;
    }
    const parentCard = btnEl.closest('.chat-file-card') || btnEl.closest('.chat-image-card') || btnEl.closest('.chat-video-card');
    const url = (parentCard && parentCard.dataset.url) || (btnEl && btnEl.href) || (btnEl.parentElement && btnEl.parentElement.href) || (btnEl.dataset && btnEl.dataset.url);
    const fn = (parentCard && parentCard.dataset.fn) || (btnEl && btnEl.download) || 'Fichier';
    if (url) {
      window.triggerNativeDownload(url, fn, event);
    }
    if (btnEl) {
      btnEl.classList.add('downloaded');
      const span = btnEl.querySelector('span');
      if (span) span.textContent = 'Téléchargé';
      setTimeout(() => {
        btnEl.style.opacity = '0.35';
        btnEl.style.pointerEvents = 'none';
      }, 1500);
    }
  };

  function syncNativeMediaSession(mediaEl, title, artist) {
    if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: title || 'Média DigiCom',
        artist: artist || 'DigiCom',
        album: 'Messagerie Souveraine DigiCom',
        artwork: [
          { src: '/img/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/img/icon-512.png', sizes: '512x512', type: 'image/png' }
        ]
      });
      navigator.mediaSession.setActionHandler('play', () => {
        try { mediaEl.play(); } catch (e) { }
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        try { mediaEl.pause(); } catch (e) { }
      });
      navigator.mediaSession.setActionHandler('seekbackward', (details) => {
        const skipTime = details.seekOffset || 5;
        try { mediaEl.currentTime = Math.max(mediaEl.currentTime - skipTime, 0); } catch (e) { }
      });
      navigator.mediaSession.setActionHandler('seekforward', (details) => {
        const skipTime = details.seekOffset || 5;
        const d = (isFinite(mediaEl.duration) && mediaEl.duration > 0) ? mediaEl.duration : 9999;
        try { mediaEl.currentTime = Math.min(mediaEl.currentTime + skipTime, d); } catch (e) { }
      });
    } catch (e) { }
  }

  window._activeVoiceAudioId = null;

  function syncAndroidVoiceProximity(active, audioEl) {
    if (!window.DigiComAndroid || typeof window.DigiComAndroid.setVoiceProximityActive !== 'function') return;
    try {
      const srcUrl = audioEl ? (audioEl.currentSrc || audioEl.src || '') : '';
      const rate = audioEl ? (audioEl.playbackRate || 1.0) : 1.0;
      const tok = localStorage.getItem('digicom_token') || '';
      window.DigiComAndroid.setVoiceProximityActive(Boolean(active), srcUrl, rate, tok);
    } catch (e) { }
  }

  window.onNativeProximityEarSwitch = function (toEarpiece, lastPosSec) {
    const audioId = window._activeVoiceAudioId;
    if (!audioId) return;
    const audio = document.getElementById(audioId);
    const playIcon = document.getElementById('icon_play_' + audioId);
    const pauseIcon = document.getElementById('icon_pause_' + audioId);
    if (!audio) return;

    if (toEarpiece) {
      const curSec = audio.currentTime || 0;
      audio._pausedForEarpiece = true;
      try { audio.pause(); } catch (e) { }
      clearInterval(audio._progressInterval);
      if (playIcon) playIcon.style.display = 'none';
      if (pauseIcon) pauseIcon.style.display = 'block';
      if (window.DigiComAndroid && typeof window.DigiComAndroid.startEarpiecePlaybackFromSec === 'function') {
        window.DigiComAndroid.startEarpiecePlaybackFromSec(curSec);
      }
    } else {
      audio._pausedForEarpiece = false;
      window._activeVoiceAudioId = null;
      syncAndroidVoiceProximity(false, null);
      if (typeof lastPosSec === 'number' && isFinite(lastPosSec) && lastPosSec >= 0) {
        try { audio.currentTime = lastPosSec; } catch (e) { }
        window.updateAudioProgress(audioId);
      }
      if (playIcon) playIcon.style.display = 'block';
      if (pauseIcon) pauseIcon.style.display = 'none';
    }
  };

  window.onNativeEarpieceProgress = function (curSec, durSec) {
    const audioId = window._activeVoiceAudioId;
    if (!audioId) return;
    const audio = document.getElementById(audioId);
    const thumb = document.getElementById('thumb_' + audioId);
    const timeEl = document.getElementById('time_' + audioId);
    const wave = document.getElementById('wave_' + audioId);
    if (!audio) return;

    const total = (durSec && isFinite(durSec) && durSec > 0)
      ? durSec
      : ((isFinite(audio.duration) && audio.duration > 0) ? audio.duration : parseFloat(audio.dataset.duration || 1));
    try { audio.currentTime = curSec; } catch (e) { }
    const pct = Math.min(100, Math.max(0, (curSec / Math.max(total, 0.1)) * 100));

    if (wave) {
      const bars = wave.children;
      const activeCount = Math.round((pct / 100) * bars.length);
      for (let i = 0; i < bars.length; i++) {
        if (i < activeCount) bars[i].classList.add('played');
        else bars[i].classList.remove('played');
      }
    }
    if (thumb) thumb.style.left = pct + '%';
    if (timeEl) {
      timeEl.textContent = `${formatDuration(curSec)} / ${formatDuration(total)}`;
    }
  };

  window.onNativeEarpieceEnded = function () {
    const audioId = window._activeVoiceAudioId;
    window._activeVoiceAudioId = null;
    syncAndroidVoiceProximity(false, null);
    if (audioId) {
      const audio = document.getElementById(audioId);
      if (audio) audio._pausedForEarpiece = false;
      window.resetAudioPlayback(audioId, true);
    }
  };

  window.toggleAudioPlay = async function (audioId) {
    const audio = document.getElementById(audioId);
    const playIcon = document.getElementById('icon_play_' + audioId);
    const pauseIcon = document.getElementById('icon_pause_' + audioId);

    if (!audio) return;

    if (audio._pausedForEarpiece) {
      audio._pausedForEarpiece = false;
      window._activeVoiceAudioId = null;
      syncAndroidVoiceProximity(false, null);
      if (playIcon) playIcon.style.display = 'block';
      if (pauseIcon) pauseIcon.style.display = 'none';
      return;
    }

    if (audio.paused) {
      // Reset currentTime if audio ended or reached near end to allow seamless replay on mobile WebKit/Chrome
      const dur = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : parseFloat(audio.dataset.duration || 0);
      if (audio.ended || (dur > 0 && audio.currentTime >= dur - 0.1)) {
        try { audio.currentTime = 0; } catch (e) { }
      }

      // Pause any playing video in Lightbox
      const lbVid = document.getElementById('lightbox-video');
      if (lbVid && !lbVid.paused) {
        try { lbVid.pause(); } catch (e) { }
      }

      // Pause any other playing audios and reset their icons
      document.querySelectorAll('audio').forEach(a => {
        if (a !== audio && (!a.paused || a._pausedForEarpiece)) {
          a._pausedForEarpiece = false;
          a.pause();
          clearInterval(a._progressInterval);
          const otherId = a.id;
          const otherPlay = document.getElementById('icon_play_' + otherId);
          const otherPause = document.getElementById('icon_pause_' + otherId);
          if (otherPlay) otherPlay.style.display = 'block';
          if (otherPause) otherPause.style.display = 'none';
        }
      });

      const activePartnerName = (state.activeContact && (state.activeContact.display_name || state.activeContact.username)) ||
        (state.activeSalon && state.activeSalon.name) || 'DigiCom';

      try {
        if (audio.error || !audio.currentSrc || (typeof HTMLMediaElement !== 'undefined' && audio.networkState === HTMLMediaElement.NETWORK_NO_SOURCE)) {
          audio.load();
        }
        await audio.play();
        window._activeVoiceAudioId = audioId;
        syncAndroidVoiceProximity(true, audio);
        if (playIcon) playIcon.style.display = 'none';
        if (pauseIcon) pauseIcon.style.display = 'block';
        syncNativeMediaSession(audio, 'Note vocale', activePartnerName);

        // Start high-frequency smooth progress update
        clearInterval(audio._progressInterval);
        audio._progressInterval = setInterval(() => {
          if (audio.paused || audio.ended) {
            clearInterval(audio._progressInterval);
            return;
          }
          updateAudioProgress(audioId);
        }, 80);
      } catch (err) {
        if (err.name === 'NotSupportedError' || audio.error) {
          try {
            const audioUrl = audio.currentSrc || audio.src;
            if (audioUrl && !audio._blobFallbackAttempted) {
              audio._blobFallbackAttempted = true;
              console.log('[+] Attempting Blob fallback playback for:', audioUrl);
              const res = await fetch(audioUrl);
              const arrayBuf = await res.arrayBuffer();
              let u8 = new Uint8Array(arrayBuf);
              if (u8[0] === 0x1a && u8[1] === 0x1a && u8[2] === 0x45 && u8[3] === 0xdf) {
                u8 = u8.subarray(1);
              }
              const mime = audioUrl.endsWith('.m4a') ? 'audio/mp4' : 'audio/webm';
              const fixedBlob = new Blob([u8], { type: mime });
              const blobUrl = URL.createObjectURL(fixedBlob);
              audio.src = blobUrl;
              audio.load();
              await audio.play();
              window._activeVoiceAudioId = audioId;
              syncAndroidVoiceProximity(true, audio);
              if (playIcon) playIcon.style.display = 'none';
              if (pauseIcon) pauseIcon.style.display = 'block';
              syncNativeMediaSession(audio, 'Note vocale', activePartnerName);

              clearInterval(audio._progressInterval);
              audio._progressInterval = setInterval(() => {
                if (audio.paused || audio.ended) {
                  clearInterval(audio._progressInterval);
                  return;
                }
                updateAudioProgress(audioId);
              }, 80);
              return;
            }
          } catch (fallbackErr) {
            console.warn('Audio fallback playback error:', fallbackErr);
          }
        }
        console.warn('Native HTML5 audio playback error:', err);
      }
    } else {
      audio.pause();
      if (window._activeVoiceAudioId === audioId) {
        window._activeVoiceAudioId = null;
        syncAndroidVoiceProximity(false, null);
      }
      clearInterval(audio._progressInterval);
      if (playIcon) playIcon.style.display = 'block';
      if (pauseIcon) pauseIcon.style.display = 'none';
    }
  };

  window.updateAudioProgress = function (audioId) {
    const audio = document.getElementById(audioId);
    const thumb = document.getElementById('thumb_' + audioId);
    const timeEl = document.getElementById('time_' + audioId);
    const wave = document.getElementById('wave_' + audioId);
    if (!audio) return;

    // Resolve duration handling Android / Chromium WebM Infinity issue
    let dur = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : parseFloat(audio.dataset.duration || 0);
    if (!dur || !isFinite(dur) || dur <= 0) {
      if (audio.currentTime > 0) {
        dur = Math.max(audio.currentTime, 1);
      } else {
        return;
      }
    }

    const curTime = audio.currentTime || 0;
    const pct = Math.min(100, Math.max(0, (curTime / dur) * 100));

    if (wave) {
      const bars = wave.children;
      const activeCount = Math.round((pct / 100) * bars.length);
      for (let i = 0; i < bars.length; i++) {
        if (i < activeCount) {
          bars[i].classList.add('played');
        } else {
          bars[i].classList.remove('played');
        }
      }
    }

    if (thumb) thumb.style.left = pct + '%';
    if (timeEl) {
      const curStr = formatDuration(curTime);
      const totStr = formatDuration(dur);
      timeEl.textContent = `${curStr} / ${totStr}`;
    }
  };

  window.resetAudioPlayback = function (audioId, autoAdvance = false) {
    const audio = document.getElementById(audioId);
    const playIcon = document.getElementById('icon_play_' + audioId);
    const pauseIcon = document.getElementById('icon_pause_' + audioId);
    const thumb = document.getElementById('thumb_' + audioId);
    const timeEl = document.getElementById('time_' + audioId);
    const wave = document.getElementById('wave_' + audioId);

    if (audio) {
      audio._pausedForEarpiece = false;
      if (window._activeVoiceAudioId === audioId) {
        window._activeVoiceAudioId = null;
        syncAndroidVoiceProximity(false, null);
      }
      clearInterval(audio._progressInterval);
      try { audio.currentTime = 0; } catch (e) { }
      if (audio.src && audio.src.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(audio.src);
        } catch (e) { }
      }
    }

    if (playIcon) playIcon.style.display = 'block';
    if (pauseIcon) pauseIcon.style.display = 'none';

    if (wave) {
      const bars = wave.children;
      for (let i = 0; i < bars.length; i++) {
        bars[i].classList.remove('played');
      }
    }

    if (thumb) thumb.style.left = '0%';
    if (audio && timeEl) {
      const dur = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : parseFloat(audio.dataset.duration || 0);
      if (dur > 0) {
        timeEl.textContent = `0:00 / ${formatDuration(dur)}`;
      }
    }

    // Native WhatsApp/Telegram style sequential voice-note auto-advance
    if (autoAdvance && audio) {
      const feed = document.getElementById('messages-feed');
      if (feed) {
        const allVoiceAudios = Array.from(feed.querySelectorAll('.chat-voice-note audio'));
        const curIdx = allVoiceAudios.indexOf(audio);
        if (curIdx !== -1 && curIdx + 1 < allVoiceAudios.length) {
          const nextAudio = allVoiceAudios[curIdx + 1];
          if (nextAudio && nextAudio.id) {
            setTimeout(() => {
              window.toggleAudioPlay(nextAudio.id);
            }, 250);
          }
        }
      }
    }
  };

  window.cycleAudioSpeed = function (audioId) {
    const audio = document.getElementById(audioId);
    const speedBtn = document.getElementById('speed_' + audioId);
    if (!audio || !speedBtn) return;

    let currentRate = audio.playbackRate || 1.0;
    let nextRate = 1.0;
    if (currentRate === 1.0) nextRate = 1.5;
    else if (currentRate === 1.5) nextRate = 2.0;
    else nextRate = 1.0;

    audio.playbackRate = nextRate;
    if (window._activeVoiceAudioId === audioId && !audio.paused) {
      syncAndroidVoiceProximity(true, audio);
    }
    speedBtn.textContent = `${nextRate}x`;
    if (nextRate > 1.0) {
      speedBtn.classList.add('active-speed');
    } else {
      speedBtn.classList.remove('active-speed');
    }
  };

  window.initVoiceScrubber = function (container, audioId) {
    if (!container || container._scrubberAttached) return;
    container._scrubberAttached = true;
    let isDragging = false;

    const doSeek = (e) => {
      const audio = document.getElementById(audioId);
      const wave = container.querySelector('.voice-waveform-track') || container.querySelector('.voice-progress-bar');
      if (!audio || !wave) return;
      const dur = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : parseFloat(audio.dataset.duration || 0);
      if (!dur || !isFinite(dur) || dur <= 0) return;

      const rect = wave.getBoundingClientRect();
      const clientX = (e.clientX !== undefined) ? e.clientX : (e.touches && e.touches[0] ? e.touches[0].clientX : 0);
      const clickX = clientX - rect.left;
      const pct = Math.max(0, Math.min(1, clickX / rect.width));
      audio.currentTime = pct * dur;
      updateAudioProgress(audioId);
    };

    container.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      isDragging = true;
      container.classList.add('is-scrubbing');
      try { container.setPointerCapture(e.pointerId); } catch (err) { }
      if (navigator.vibrate) { try { navigator.vibrate(8); } catch (err) { } }
      doSeek(e);
    });

    container.addEventListener('pointermove', (e) => {
      if (!isDragging) return;
      doSeek(e);
    });

    const stopDragging = (e) => {
      if (!isDragging) return;
      isDragging = false;
      container.classList.remove('is-scrubbing');
      try { if (e && e.pointerId) container.releasePointerCapture(e.pointerId); } catch (err) { }
      if (navigator.vibrate) { try { navigator.vibrate(5); } catch (err) { } }
    };

    container.addEventListener('pointerup', stopDragging);
    container.addEventListener('pointercancel', stopDragging);
  };

  window.seekAudio = function (event, audioId) {
    const audio = document.getElementById(audioId);
    const container = event.currentTarget;
    const wave = container ? (container.querySelector('.voice-waveform-track') || container.querySelector('.voice-progress-bar')) : null;
    if (!audio || !wave) return;

    const dur = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : parseFloat(audio.dataset.duration || 0);
    if (!dur || !isFinite(dur) || dur <= 0) return;

    const rect = wave.getBoundingClientRect();
    const clickX = event.clientX - rect.left;
    const pct = Math.max(0, Math.min(1, clickX / rect.width));
    audio.currentTime = pct * dur;
    updateAudioProgress(audioId);
  };

  let lbScale = 1;
  let lbPanX = 0;
  let lbPanY = 0;

  function resetLightboxTransform() {
    lbScale = 1;
    lbPanX = 0;
    lbPanY = 0;
    const lightbox = document.getElementById('image-lightbox');
    const img = document.getElementById('lightbox-img');
    const vidWrapper = document.getElementById('lightbox-video-wrapper');
    if (lightbox) {
      lightbox.style.backgroundColor = '';
      lightbox.style.transition = '';
    }
    if (img) {
      img.style.transition = '';
      img.style.transform = 'translate3d(0px, 0px, 0px) scale(1)';
    }
    if (vidWrapper) {
      vidWrapper.style.transition = '';
      vidWrapper.style.transform = 'translate3d(0px, 0px, 0px) scale(1)';
    }
  }

  function ensureLightboxNativeGestures() {
    const lightbox = document.getElementById('image-lightbox');
    const img = document.getElementById('lightbox-img');
    const vidWrapper = document.getElementById('lightbox-video-wrapper');
    if (!lightbox || lightbox._nativeGesturesAttached) return;
    lightbox._nativeGesturesAttached = true;

    let startX = 0;
    let startY = 0;
    let startPanX = 0;
    let startPanY = 0;
    let isSwipingDismiss = false;
    let isPanningZoom = false;
    let isPinching = false;
    let initialPinchDist = 0;
    let initialPinchScale = 1;
    let lastTapTime = 0;
    let swipeStartTime = 0;
    let currentDy = 0;

    const getActiveTarget = () => {
      if (vidWrapper && vidWrapper.style.display !== 'none') return vidWrapper;
      return img;
    };

    const getTouchDist = (t1, t2) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    lightbox.addEventListener('touchstart', (e) => {
      if (e.target && (e.target.closest('.native-video-controls') || e.target.closest('.lightbox-header-actions'))) {
        return;
      }

      if (e.touches.length === 2 && img && img.style.display !== 'none') {
        isPinching = true;
        isSwipingDismiss = false;
        isPanningZoom = false;
        initialPinchDist = getTouchDist(e.touches[0], e.touches[1]);
        initialPinchScale = lbScale;
        img.style.transition = 'none';
        return;
      }

      if (e.touches.length === 1) {
        const touch = e.touches[0];
        const now = Date.now();

        // Double-tap zoom on image
        if (img && img.style.display !== 'none' && (now - lastTapTime < 280)) {
          e.preventDefault();
          lastTapTime = 0;
          img.style.transition = 'transform 0.22s cubic-bezier(0.2, 0.9, 0.3, 1)';
          if (lbScale > 1.05) {
            lbScale = 1;
            lbPanX = 0;
            lbPanY = 0;
          } else {
            lbScale = 2.4;
            const rect = img.getBoundingClientRect();
            const centerX = rect.left + rect.width / 2;
            const centerY = rect.top + rect.height / 2;
            lbPanX = (centerX - touch.clientX) * 0.8;
            lbPanY = (centerY - touch.clientY) * 0.8;
          }
          img.style.transform = `translate3d(${lbPanX}px, ${lbPanY}px, 0px) scale(${lbScale})`;
          return;
        }
        lastTapTime = now;

        startX = touch.clientX;
        startY = touch.clientY;
        startPanX = lbPanX;
        startPanY = lbPanY;
        swipeStartTime = now;
        currentDy = 0;

        if (lbScale > 1.02 && img && img.style.display !== 'none') {
          isPanningZoom = true;
          isSwipingDismiss = false;
          img.style.transition = 'none';
        } else {
          isPanningZoom = false;
          isSwipingDismiss = true;
          const targetEl = getActiveTarget();
          if (targetEl) targetEl.style.transition = 'none';
          lightbox.style.transition = 'none';
        }
      }
    }, { passive: false });

    lightbox.addEventListener('touchmove', (e) => {
      if (isPinching && e.touches.length === 2 && img) {
        e.preventDefault();
        const dist = getTouchDist(e.touches[0], e.touches[1]);
        if (initialPinchDist > 0) {
          lbScale = Math.max(0.85, Math.min(4.2, initialPinchScale * (dist / initialPinchDist)));
          img.style.transform = `translate3d(${lbPanX}px, ${lbPanY}px, 0px) scale(${lbScale})`;
        }
        return;
      }

      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (isPanningZoom && img) {
        e.preventDefault();
        const maxPanX = (window.innerWidth * (lbScale - 1)) * 0.6;
        const maxPanY = (window.innerHeight * (lbScale - 1)) * 0.6;
        lbPanX = Math.max(-maxPanX, Math.min(maxPanX, startPanX + dx));
        lbPanY = Math.max(-maxPanY, Math.min(maxPanY, startPanY + dy));
        img.style.transform = `translate3d(${lbPanX}px, ${lbPanY}px, 0px) scale(${lbScale})`;
        return;
      }

      if (isSwipingDismiss && Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx) * 1.15) {
        e.preventDefault();
        currentDy = dy;
        const targetEl = getActiveTarget();
        const shrink = Math.max(0.78, 1 - Math.abs(dy) / 1100);
        const alpha = Math.max(0.18, 0.92 - Math.abs(dy) / 360);
        if (targetEl) {
          targetEl.style.transform = `translate3d(${dx * 0.25}px, ${dy}px, 0px) scale(${shrink})`;
        }
        lightbox.style.backgroundColor = `rgba(0, 0, 0, ${alpha.toFixed(2)})`;
      }
    }, { passive: false });

    const onTouchEnd = () => {
      if (isPinching && img) {
        isPinching = false;
        if (lbScale < 1.05) {
          lbScale = 1;
          lbPanX = 0;
          lbPanY = 0;
          img.style.transition = 'transform 0.2s cubic-bezier(0.2, 0.9, 0.3, 1)';
          img.style.transform = 'translate3d(0px, 0px, 0px) scale(1)';
        }
        return;
      }

      if (isPanningZoom) {
        isPanningZoom = false;
        return;
      }

      if (isSwipingDismiss) {
        isSwipingDismiss = false;
        const elapsed = Math.max(1, Date.now() - swipeStartTime);
        const velocityY = Math.abs(currentDy) / elapsed;
        const shouldClose = Math.abs(currentDy) > 90 || (Math.abs(currentDy) > 45 && velocityY > 0.55);
        const targetEl = getActiveTarget();

        if (shouldClose) {
          const exitY = currentDy >= 0 ? window.innerHeight : -window.innerHeight;
          if (targetEl) {
            targetEl.style.transition = 'transform 0.17s ease-out';
            targetEl.style.transform = `translate3d(0px, ${exitY}px, 0px) scale(0.76)`;
          }
          lightbox.style.transition = 'background-color 0.17s ease-out';
          lightbox.style.backgroundColor = 'rgba(0, 0, 0, 0)';
          if (navigator.vibrate) {
            try { navigator.vibrate(8); } catch (e) { }
          }
          setTimeout(() => {
            window.closeLightbox();
          }, 165);
        } else if (Math.abs(currentDy) > 0) {
          if (targetEl) {
            targetEl.style.transition = 'transform 0.22s cubic-bezier(0.2, 0.9, 0.3, 1)';
            targetEl.style.transform = 'translate3d(0px, 0px, 0px) scale(1)';
          }
          lightbox.style.transition = 'background-color 0.22s ease';
          lightbox.style.backgroundColor = '';
        }
        currentDy = 0;
      }
    };

    lightbox.addEventListener('touchend', onTouchEnd);
    lightbox.addEventListener('touchcancel', onTouchEnd);
  }

  window.closeLightbox = function () {
    const lightbox = document.getElementById('image-lightbox');
    const vidWrapper = document.getElementById('lightbox-video-wrapper');
    const vid = document.getElementById('lightbox-video');
    if (vid) {
      try { vid.pause(); } catch (e) { }
      vid.removeAttribute('src');
      try { vid.load(); } catch (e) { }
    }
    resetLightboxTransform();
    if (vidWrapper) vidWrapper.style.display = 'none';
    const lbCap = document.getElementById('lightbox-caption');
    if (lbCap) {
      lbCap.textContent = '';
      lbCap.style.display = 'none';
    }
    if (lightbox) lightbox.style.display = 'none';
  };

  function resolveLightboxCaptionFromEvent(event) {
    try {
      const target = event && event.target && typeof event.target.closest === 'function' ? event.target : null;
      const row = target ? target.closest('.message-row') : null;
      if (!row || !row._msgContent) return '';
      let content = row._msgContent;
      if (typeof content === 'string') {
        try { content = JSON.parse(content); } catch (_) { return ''; }
      }
      return (content && typeof content.caption === 'string') ? content.caption.trim() : '';
    } catch (_) {
      return '';
    }
  }

  function updateLightboxCaptionUI(captionText) {
    const lbCap = document.getElementById('lightbox-caption');
    if (!lbCap) return;
    if (captionText) {
      lbCap.textContent = captionText;
      lbCap.style.display = 'block';
    } else {
      lbCap.textContent = '';
      lbCap.style.display = 'none';
    }
  }

  window.openLightbox = function (url, fileName = '', event = null) {
    if (event && event.stopPropagation) {
      event.stopPropagation();
    }
    if (window.preventSyntheticClickUntil && Date.now() < window.preventSyntheticClickUntil) {
      return;
    }
    ensureLightboxNativeGestures();
    resetLightboxTransform();
    pushAndroidBackState('lightbox');
    const lightbox = document.getElementById('image-lightbox');
    const img = document.getElementById('lightbox-img');
    const vidWrapper = document.getElementById('lightbox-video-wrapper');
    const vid = document.getElementById('lightbox-video');
    const downloadBtn = document.getElementById('btn-download-lightbox');
    if (vid) {
      try { vid.pause(); } catch (e) { }
    }
    if (vidWrapper) vidWrapper.style.display = 'none';
    if (lightbox && img) {
      img.style.display = 'block';
      img.src = url;
      if (downloadBtn) {
        downloadBtn.href = url;
        downloadBtn.download = fileName || 'image_' + Date.now();
        const dlLabel = downloadBtn.querySelector('span');
        if (dlLabel) {
          const isNativeGallery = Boolean(window.DigiComAndroid && typeof window.DigiComAndroid.hasNativeGallerySaver === 'function' && window.DigiComAndroid.hasNativeGallerySaver());
          dlLabel.textContent = isNativeGallery ? 'Enregistrer dans Galerie' : 'Télécharger';
        }
      }
      updateLightboxCaptionUI(resolveLightboxCaptionFromEvent(event));
      lightbox.style.display = 'flex';
    }
  };

  window.openVideoLightbox = function (url, fileName = '', event = null) {
    if (event) {
      event.stopPropagation();
    }
    if (window.preventSyntheticClickUntil && Date.now() < window.preventSyntheticClickUntil) {
      return;
    }
    const cleanUrl = String(url || '').replace(/#t=[0-9.]+$/, '');
    if (!cleanUrl) return;

    updateLightboxCaptionUI(resolveLightboxCaptionFromEvent(event));
    window._openVideoLightboxImmediate(cleanUrl, fileName);
  };

  window._openVideoLightboxImmediate = function (cleanUrl, fileName = '') {

    // Pause any playing chat voice notes
    document.querySelectorAll('audio').forEach(a => {
      if (!a.paused) {
        try { a.pause(); } catch (e) { }
        clearInterval(a._progressInterval);
        const otherPlay = document.getElementById('icon_play_' + a.id);
        const otherPause = document.getElementById('icon_pause_' + a.id);
        if (otherPlay) otherPlay.style.display = 'block';
        if (otherPause) otherPause.style.display = 'none';
      }
    });

    const lightbox = document.getElementById('image-lightbox');
    const img = document.getElementById('lightbox-img');
    const vidWrapper = document.getElementById('lightbox-video-wrapper');
    const vid = document.getElementById('lightbox-video');
    const audioPlaceholder = document.getElementById('lightbox-audio-placeholder');
    const audioTitle = document.getElementById('lightbox-audio-title');
    const downloadBtn = document.getElementById('btn-download-lightbox');
    const playIcon = document.getElementById('lb-vid-icon-play');
    const pauseIcon = document.getElementById('lb-vid-icon-pause');
    const centerPlay = document.getElementById('lightbox-video-center-play');
    const curTimeEl = document.getElementById('lb-vid-cur-time');
    const durTimeEl = document.getElementById('lb-vid-dur-time');
    const slider = document.getElementById('lb-vid-seek-slider');
    const speedBtn = document.getElementById('lb-vid-speed-btn');
    const unmutedIcon = document.getElementById('lb-vid-icon-unmuted');
    const mutedIcon = document.getElementById('lb-vid-icon-muted');
    const fsBtn = document.getElementById('lb-vid-fs-btn');

    if (!lightbox || !vidWrapper || !vid) return;

    if (img) img.style.display = 'none';
    vidWrapper.style.display = 'flex';

    const isAudioOnly = /\.(mp3|wav|ogg|m4a|weba|aac)(\?|#|$)/i.test(cleanUrl) || cleanUrl.includes('_voice_');
    if (audioPlaceholder) {
      audioPlaceholder.style.display = isAudioOnly ? 'flex' : 'none';
    }
    if (audioTitle && isAudioOnly) {
      audioTitle.textContent = fileName || 'Note vocale / Audio';
    }
    vid.style.display = isAudioOnly ? 'none' : 'block';
    if (fsBtn) fsBtn.style.display = isAudioOnly ? 'none' : 'inline-flex';

    if (downloadBtn) {
      downloadBtn.href = cleanUrl;
      downloadBtn.download = fileName || (isAudioOnly ? 'audio_' : 'video_') + Date.now();
    }

    // Reset controls UI
    if (curTimeEl) curTimeEl.textContent = '0:00';
    if (durTimeEl) durTimeEl.textContent = '0:00';
    if (slider) {
      slider.value = '0';
      slider.style.setProperty('--seek-pct', '0%');
    }
    if (speedBtn) speedBtn.textContent = '1x';
    vid.playbackRate = 1.0;
    vid.muted = false;
    if (unmutedIcon) unmutedIcon.style.display = 'block';
    if (mutedIcon) mutedIcon.style.display = 'none';
    if (centerPlay) centerPlay.style.display = 'none';

    if (!vid._listenersAttached) {
      vid._listenersAttached = true;

      const updateSliderUI = () => {
        const d = (isFinite(vid.duration) && vid.duration > 0) ? vid.duration : 0;
        const c = vid.currentTime || 0;
        if (curTimeEl) curTimeEl.textContent = formatDuration(c);
        if (durTimeEl && d > 0) durTimeEl.textContent = formatDuration(d);
        if (slider && !slider._isDragging && d > 0) {
          const val = Math.round((c / d) * 1000);
          slider.value = String(val);
          slider.style.setProperty('--seek-pct', `${(val / 10).toFixed(1)}%`);
        }
      };

      vid.addEventListener('loadedmetadata', updateSliderUI);
      vid.addEventListener('timeupdate', updateSliderUI);
      vid.addEventListener('play', () => {
        if (playIcon) playIcon.style.display = 'none';
        if (pauseIcon) pauseIcon.style.display = 'block';
        if (centerPlay) centerPlay.style.display = 'none';
      });
      vid.addEventListener('pause', () => {
        if (playIcon) playIcon.style.display = 'block';
        if (pauseIcon) pauseIcon.style.display = 'none';
        if (centerPlay) centerPlay.style.display = 'flex';
      });
      vid.addEventListener('ended', () => {
        if (playIcon) playIcon.style.display = 'block';
        if (pauseIcon) pauseIcon.style.display = 'none';
        if (centerPlay) centerPlay.style.display = 'flex';
      });

      if (slider) {
        slider.addEventListener('input', () => {
          slider._isDragging = true;
          const pct = parseFloat(slider.value) / 1000;
          slider.style.setProperty('--seek-pct', `${(pct * 100).toFixed(1)}%`);
          const d = (isFinite(vid.duration) && vid.duration > 0) ? vid.duration : 0;
          if (d > 0) {
            vid.currentTime = pct * d;
            if (curTimeEl) curTimeEl.textContent = formatDuration(vid.currentTime);
          }
        });
        slider.addEventListener('change', () => {
          slider._isDragging = false;
        });
      }
    }

    vid.src = cleanUrl;
    lightbox.style.display = 'flex';

    const partnerName = (state.activeContact && (state.activeContact.display_name || state.activeContact.username)) ||
      (state.activeSalon && state.activeSalon.name) || 'DigiCom';

    vid.play().then(() => {
      syncNativeMediaSession(vid, fileName || (isAudioOnly ? 'Audio' : 'Vidéo'), partnerName);
    }).catch(() => {
      if (playIcon) playIcon.style.display = 'block';
      if (pauseIcon) pauseIcon.style.display = 'none';
      if (centerPlay) centerPlay.style.display = 'flex';
    });
  };

  window.toggleLightboxVideoPlay = function (event) {
    if (event) event.stopPropagation();
    const vid = document.getElementById('lightbox-video');
    if (!vid) return;
    if (vid.paused || vid.ended) {
      if (vid.ended) {
        try { vid.currentTime = 0; } catch (e) { }
      }
      vid.play().catch(() => { });
    } else {
      vid.pause();
    }
  };

  window.toggleLightboxVideoMute = function (event) {
    if (event) event.stopPropagation();
    const vid = document.getElementById('lightbox-video');
    const unmutedIcon = document.getElementById('lb-vid-icon-unmuted');
    const mutedIcon = document.getElementById('lb-vid-icon-muted');
    if (!vid) return;
    vid.muted = !vid.muted;
    if (unmutedIcon) unmutedIcon.style.display = vid.muted ? 'none' : 'block';
    if (mutedIcon) mutedIcon.style.display = vid.muted ? 'block' : 'none';
  };

  window.cycleLightboxVideoSpeed = function (event) {
    if (event) event.stopPropagation();
    const vid = document.getElementById('lightbox-video');
    const speedBtn = document.getElementById('lb-vid-speed-btn');
    if (!vid || !speedBtn) return;
    let nextRate = 1.0;
    if (vid.playbackRate === 1.0) nextRate = 1.5;
    else if (vid.playbackRate === 1.5) nextRate = 2.0;
    else nextRate = 1.0;
    vid.playbackRate = nextRate;
    speedBtn.textContent = `${nextRate}x`;
  };

  window.toggleLightboxVideoFullscreen = function (event) {
    if (event) event.stopPropagation();
    const stage = document.getElementById('lightbox-video-wrapper') || document.getElementById('lightbox-video');
    if (!stage) return;
    try {
      if (!document.fullscreenElement) {
        if (stage.requestFullscreen) stage.requestFullscreen();
        else if (stage.webkitRequestFullscreen) stage.webkitRequestFullscreen();
      } else if (document.exitFullscreen) {
        document.exitFullscreen();
      }
    } catch (e) { }
  };

  async function sendMessage(contentPayload) {
    if (state.editingMessage) {
      const editMsgId = state.editingMessage.id;
      let textToEdit = typeof contentPayload === 'string' ? contentPayload : (contentPayload && contentPayload.text ? contentPayload.text : '');
      if (textToEdit && textToEdit.trim()) {
        const cleanText = textToEdit.trim();

        // 1. Instant local optimistic update for UI and IndexedDB
        if (window.applyMessageEditLocally) {
          window.applyMessageEditLocally(editMsgId, cleanText, 1, new Date().toISOString());
        }

        // 2. Realtime Socket emit
        if (state.socket && state.socket.connected) {
          state.socket.emit('edit_message', {
            messageId: editMsgId,
            newContent: cleanText
          });
        }

        // 3. Fallback REST API request (resilience for PWA/mobile reconnects)
        authFetch(`/api/messages/${encodeURIComponent(editMsgId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ newContent: cleanText })
        }).catch(() => { });
      }
      state.preEditDraftText = null;
      cancelEdit();
      return;
    }
    // Dismiss any existing notification for current active chat upon sending a message
    if (state.activeContact && typeof dismissPushNotificationForChat === 'function') {
      dismissPushNotificationForChat({ contactId: state.activeContact.id });
    } else if (state.activeSalon && typeof dismissPushNotificationForChat === 'function') {
      dismissPushNotificationForChat({ salonId: state.activeSalon.id });
    }

    if (state.activeContact) {
      const msgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
      let replyData = null;
      if (state.replyingTo) {
        replyData = { ...state.replyingTo };
        cancelReply();
      }

      let finalContent = contentPayload;
      if (typeof contentPayload === 'string') {
        finalContent = { type: 'text', text: contentPayload };
      } else if (typeof contentPayload === 'object' && contentPayload !== null) {
        finalContent = { ...contentPayload };
      }
      if (replyData) {
        finalContent.replyTo = replyData;
      }

      const isConnected = state.socket && state.socket.connected;

      const msgPayload = {
        id: msgId,
        senderId: state.user.id,
        senderName: state.user.displayName || state.user.username,
        receiverId: state.activeContact.id,
        content: finalContent,
        replyTo: replyData,
        status: isConnected ? 'sent' : 'pending',
        timestamp: new Date().toISOString()
      };

      if (window.digiStore) {
        await window.digiStore.saveMessage(msgPayload).catch(() => { });
      }

      if (isConnected) {
        state.socket.emit('private_message', msgPayload);
      } else {
        console.warn('[!] Socket offline. Storing in outbox & attempting Dual-Transport HTTP fallback:', msgId);
        if (window.digiStore) {
          await window.digiStore.addToOutbox(msgPayload).catch(() => { });
        }
        if ('serviceWorker' in navigator && 'SyncManager' in window) {
          navigator.serviceWorker.ready.then(reg => reg.sync.register('digicom-outbox-sync')).catch(() => { });
        }

        // Dual-Transport: Immediate HTTP REST fallback (bypasses mobile carrier WebSocket blocks)
        authFetch('/api/messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(msgPayload)
        }).then(async (res) => {
          if (res && res.ok) {
            console.log('[+] Private message delivered via HTTP fallback:', msgId);
            msgPayload.status = 'sent';
            if (window.digiStore) {
              await window.digiStore.saveMessage(msgPayload).catch(() => { });
              await window.digiStore.removeFromOutbox(msgPayload.id).catch(() => { });
            }
            markMessageAsSentInUI(msgPayload.id);
          }
        }).catch((err) => {
          console.warn('[-] HTTP fallback send failed, queued for retry:', err);
        });
      }

      if (!state.directMessages[state.activeContact.id]) {
        state.directMessages[state.activeContact.id] = [];
      }
      state.directMessages[state.activeContact.id].push(msgPayload);
      state.unreadCounts[state.activeContact.id] = 0;
      updateCachedContactPreview(state.activeContact.id, msgPayload, { unreadCount: 0 });
      renderCurrentActiveTabFeed();
      updateAllTabsBadges();
      appendMessageToFeed(msgPayload, false, true);

    } else if (state.activeSalon) {
      const salonId = state.activeSalon.id;
      const msgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
      let replyData = null;
      if (state.replyingTo) {
        replyData = { ...state.replyingTo };
        cancelReply();
      }

      let finalContent = contentPayload;
      if (typeof contentPayload === 'string') {
        finalContent = { type: 'text', text: contentPayload };
      } else if (typeof contentPayload === 'object' && contentPayload !== null) {
        finalContent = { ...contentPayload };
      }
      if (replyData) {
        finalContent.replyTo = replyData;
      }

      const isConnected = state.socket && state.socket.connected;

      const msgPayload = {
        id: msgId,
        channelType: 'salon',
        channel_type: 'salon',
        salonId: salonId,
        senderId: state.user.id,
        sender_id: state.user.id,
        senderName: state.user.displayName || state.user.username,
        sender_name: state.user.displayName || state.user.username,
        receiverId: salonId,
        receiver_id: salonId,
        content: finalContent,
        replyTo: replyData,
        status: isConnected ? 'sent' : 'pending',
        timestamp: new Date().toISOString()
      };

      if (isConnected) {
        state.socket.emit('salon_message', msgPayload);
      } else {
        console.warn('[!] Socket offline in Salon. Storing in outbox & attempting Dual-Transport HTTP fallback:', msgId);
        if (window.digiStore) {
          await window.digiStore.addToOutbox(msgPayload).catch(() => { });
        }
        if ('serviceWorker' in navigator && 'SyncManager' in window) {
          navigator.serviceWorker.ready.then(reg => reg.sync.register('digicom-outbox-sync')).catch(() => { });
        }

        // Dual-Transport: Immediate HTTP REST fallback
        authFetch('/api/messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(msgPayload)
        }).then(async (res) => {
          if (res && res.ok) {
            console.log('[+] Salon message delivered via HTTP fallback:', msgId);
            msgPayload.status = 'sent';
            if (window.digiStore) {
              await window.digiStore.saveMessage(msgPayload).catch(() => { });
              await window.digiStore.removeFromOutbox(msgPayload.id).catch(() => { });
            }
            markMessageAsSentInUI(msgPayload.id);
          }
        }).catch((err) => {
          console.warn('[-] Salon HTTP fallback send failed, queued for retry:', err);
        });
      }

      if (!state.salonMessages[salonId]) {
        state.salonMessages[salonId] = [];
      }
      state.salonMessages[salonId].push(msgPayload);
      state.unreadSalonCounts[salonId] = 0;
      updateCachedSalonPreview(salonId, msgPayload, { unreadCount: 0 });
      renderCurrentActiveTabFeed();
      updateAllTabsBadges();
      appendMessageToFeed(msgPayload, false, true);

    } else if (state.activeSupportSession) {
      const replyPayload = {
        targetUserId: state.activeSupportSession,
        senderName: state.user.displayName || 'Support DigiCom',
        content: contentPayload
      };

      state.socket.emit('admin_reply', replyPayload);
    }
  }

  function markMessageAsSentInUI(msgId) {
    const el = document.getElementById(msgId);
    if (el) {
      const pendingBadge = el.querySelector('.msg-status-pending');
      if (pendingBadge) {
        pendingBadge.outerHTML = `
        <span class="msg-read-receipt msg-status-eye unread" title="Message distribué (non lu)">
          <svg width="15" height="11" viewBox="0 0 16 11" fill="none" stroke="#8696a0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M1.5 6L4.5 9L11.5 2"/>
            <path d="M5.5 6L8.5 9L15.5 2"/>
          </svg>
        </span>
      `;
      }
    }
  }
  window.markMessageAsSentInUI = markMessageAsSentInUI;

  async function flushOutbox() {
    if (!window.digiStore) return;

    try {
      const pendingMsgs = await window.digiStore.getOutbox();
      if (!pendingMsgs || pendingMsgs.length === 0) return;

      console.log(`[+] Flushing ${pendingMsgs.length} offline/pending messages...`);

      for (const msg of pendingMsgs) {
        let sentSuccessfully = false;

        if (state.socket && state.socket.connected) {
          if (msg.channelType === 'salon' || msg.channel_type === 'salon') {
            if (!msg.salonId && (msg.receiverId || msg.receiver_id)) {
              msg.salonId = msg.receiverId || msg.receiver_id;
            }
            state.socket.emit('salon_message', msg);
          } else {
            state.socket.emit('private_message', msg);
          }
          sentSuccessfully = true;
        } else {
          // Dual-Transport HTTP fallback (works on any mobile carrier / transparent proxy)
          try {
            const res = await authFetch('/api/messages', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(msg)
            });
            if (res && res.ok) {
              sentSuccessfully = true;
            }
          } catch (e) {
            console.warn('[-] HTTP flush failed for message', msg.id, e);
          }
        }

        if (sentSuccessfully) {
          msg.status = 'sent';
          await window.digiStore.saveMessage(msg).catch(() => { });
          await window.digiStore.removeFromOutbox(msg.id).catch(() => { });
          markMessageAsSentInUI(msg.id);
        }
      }
    } catch (err) {
      console.error('[-] Error flushing outbox:', err);
    }
  }
  window.flushOutbox = flushOutbox;

  // Periodic outbox flusher for resilient mobile network recovery
  if (!window._digiOutboxIntervalBound) {
    window._digiOutboxIntervalBound = true;
    setInterval(() => {
      if (state.user) {
        flushOutbox();
      }
    }, 4000);

    window.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.user) {
        flushOutbox();
      }
    });
  }

  async function switchTab(tab) {
    if (typeof window.saveActiveDraft === 'function') window.saveActiveDraft();
    if (tab !== 'salons' && tab !== 'all' && tab !== 'unread' && tab !== 'archived' && state.activeSalon && state.socket) {
      state.socket.emit('leave_active_chat', { partnerId: state.activeSalon.id });
      state.activeSalon = null;
    }
    if (tab !== 'contacts' && tab !== 'all' && tab !== 'unread' && tab !== 'archived' && state.activeContact && state.socket) {
      state.socket.emit('leave_active_chat', { partnerId: state.activeContact.id });
      state.activeContact = null;
    }
    if (tab !== 'support' && tab !== 'all' && tab !== 'unread' && tab !== 'archived' && state.activeSupportSession && state.socket) {
      state.socket.emit('leave_active_chat', { partnerId: 'admin_' + state.activeSupportSession });
      state.activeSupportSession = null;
    }

    const mentionsPopover = document.getElementById('mentions-popover');
    if (mentionsPopover) mentionsPopover.style.display = 'none';

    state.activeTab = tab;
    document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));

    const allFeed = document.getElementById('all-list-container');
    const unreadFeed = document.getElementById('unread-list-container');
    const contactsFeed = document.getElementById('contacts-list-container');
    const salonsFeed = document.getElementById('salons-list-container');
    const archivedFeed = document.getElementById('archived-list-container');
    const supportFeed = document.getElementById('support-list-container');

    if (allFeed) allFeed.style.display = (tab === 'all') ? 'block' : 'none';
    if (unreadFeed) unreadFeed.style.display = (tab === 'unread') ? 'block' : 'none';
    if (contactsFeed) contactsFeed.style.display = (tab === 'contacts') ? 'block' : 'none';
    if (salonsFeed) salonsFeed.style.display = (tab === 'salons') ? 'block' : 'none';
    if (archivedFeed) archivedFeed.style.display = (tab === 'archived') ? 'block' : 'none';
    if (supportFeed) supportFeed.style.display = (tab === 'support') ? 'block' : 'none';

    const tabBtn = document.getElementById(`tab-btn-${tab}`);
    if (tabBtn) {
      tabBtn.classList.add('active');
      centerActiveTabPill(tabBtn);
    }

    renderCurrentActiveTabFeed();
    updateAllTabsBadges();
  }

  // Keep the active filter pill visible/centered in the horizontally scrollable tabs row
  function centerActiveTabPill(btn) {
    const row = document.getElementById('sidebar-tabs-row');
    if (!row || !btn) return;
    const rowRect = row.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    const target = row.scrollLeft + (btnRect.left - rowRect.left) - (row.clientWidth - btnRect.width) / 2;
    try {
      row.scrollTo({ left: Math.max(0, target), behavior: 'smooth' });
    } catch (e) {
      row.scrollLeft = Math.max(0, target);
    }
  }

  // Ordered list of currently visible sidebar tabs (hidden ones like admin-only 'support' are skipped)
  function getSwipeableSidebarTabs() {
    return Array.from(document.querySelectorAll('#sidebar-tabs-row .tab-btn'))
      .filter(b => b.style.display !== 'none' && b.offsetParent !== null)
      .map(b => b.dataset.tab)
      .filter(Boolean);
  }

  // WhatsApp-style horizontal swipe on the conversations list to move between filter tabs
  function initSidebarTabSwipe() {
    const zone = document.getElementById('sidebar-scrollable-body');
    if (!zone || zone.dataset.tabSwipeInit === '1') return;
    zone.dataset.tabSwipeInit = '1';

    const EXCLUDE = '.sidebar-tabs-container, .sidebar-search-box, input, textarea, select, [data-no-tab-swipe]';
    const LOCK_DISTANCE = 10;
    const EDGE_RESISTANCE = 0.25;
    const ANIM_MS = 180;

    let tracking = false;
    let dirLock = null;
    let startX = 0;
    let startY = 0;
    let startT = 0;
    let dx = 0;
    let feedEl = null;
    let suppressClickUntil = 0;
    let animating = false;

    const resetFeedStyles = (el) => {
      if (!el) return;
      el.classList.remove('tab-swiping');
      el.style.transition = '';
      el.style.transform = '';
      el.style.opacity = '';
    };

    zone.addEventListener('touchstart', (e) => {
      tracking = false;
      if (animating || !e.touches || e.touches.length !== 1) return;
      if (e.target.closest(EXCLUDE)) return;
      const t = e.touches[0];
      startX = t.clientX;
      startY = t.clientY;
      startT = performance.now();
      dirLock = null;
      dx = 0;
      feedEl = document.getElementById(`${state.activeTab}-list-container`);
      tracking = !!feedEl;
    }, { passive: true });

    zone.addEventListener('touchmove', (e) => {
      if (!tracking || !e.touches || !e.touches[0]) return;
      const t = e.touches[0];
      const mx = t.clientX - startX;
      const my = t.clientY - startY;

      if (!dirLock) {
        if (Math.abs(mx) < LOCK_DISTANCE && Math.abs(my) < LOCK_DISTANCE) return;
        dirLock = Math.abs(mx) > Math.abs(my) * 1.4 ? 'x' : 'y';
        if (dirLock === 'y') { tracking = false; return; }
        feedEl.classList.add('tab-swiping');
      }

      if (e.cancelable) e.preventDefault();

      const tabs = getSwipeableSidebarTabs();
      const idx = tabs.indexOf(state.activeTab);
      const atEdge = (mx > 0 && idx <= 0) || (mx < 0 && idx >= tabs.length - 1);
      dx = atEdge ? mx * EDGE_RESISTANCE : mx;

      const width = zone.clientWidth || window.innerWidth;
      feedEl.style.transform = `translate3d(${dx}px, 0, 0)`;
      feedEl.style.opacity = String(1 - Math.min(Math.abs(dx) / width, 1) * 0.6);
    }, { passive: false });

    const onEnd = async () => {
      if (!tracking) return;
      tracking = false;
      if (dirLock !== 'x' || !feedEl) return;

      suppressClickUntil = Date.now() + 400;
      const el = feedEl;
      const width = zone.clientWidth || window.innerWidth;
      const elapsed = Math.max(performance.now() - startT, 1);
      const velocity = Math.abs(dx) / elapsed; // px/ms
      const tabs = getSwipeableSidebarTabs();
      const idx = tabs.indexOf(state.activeTab);
      const dir = dx < 0 ? 1 : -1; // swipe left -> next tab, swipe right -> previous tab
      const targetTab = idx >= 0 ? tabs[idx + dir] : null;
      const passed = Math.abs(dx) > width * 0.22 || (velocity > 0.45 && Math.abs(dx) > 40);

      if (targetTab && passed) {
        animating = true;
        el.style.transition = `transform ${ANIM_MS}ms ease-out, opacity ${ANIM_MS}ms ease-out`;
        el.style.transform = `translate3d(${-dir * width}px, 0, 0)`;
        el.style.opacity = '0';
        await new Promise(r => setTimeout(r, ANIM_MS));
        resetFeedStyles(el);

        try {
          await switchTab(targetTab);
        } finally {
          animating = false;
        }

        const newFeed = document.getElementById(`${targetTab}-list-container`);
        if (newFeed) {
          const cls = dir > 0 ? 'tab-slide-in-right' : 'tab-slide-in-left';
          newFeed.classList.remove('tab-slide-in-right', 'tab-slide-in-left');
          void newFeed.offsetWidth; // restart animation
          newFeed.classList.add(cls);
          newFeed.addEventListener('animationend', () => newFeed.classList.remove(cls), { once: true });
        }
        if (navigator.vibrate) { try { navigator.vibrate(6); } catch (err) { } }
      } else {
        el.style.transition = 'transform 0.22s cubic-bezier(.2,.8,.2,1), opacity 0.22s ease';
        el.style.transform = 'translate3d(0, 0, 0)';
        el.style.opacity = '1';
        setTimeout(() => resetFeedStyles(el), 230);
      }
    };

    zone.addEventListener('touchend', onEnd, { passive: true });
    zone.addEventListener('touchcancel', onEnd, { passive: true });

    // Prevent an accidental conversation open right after a swipe gesture
    zone.addEventListener('click', (e) => {
      if (Date.now() < suppressClickUntil) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);
  }

  function syncSidebarTabPillsAndContainers() {
    const validTabs = ['all', 'unread', 'contacts', 'salons', 'archived', 'support'];
    const tab = validTabs.includes(state.activeTab) ? state.activeTab : 'all';
    state.activeTab = tab;

    document.querySelectorAll('#sidebar-tabs-row .tab-btn').forEach(btn => {
      const isMatch = btn.id === `tab-btn-${tab}` || btn.dataset.tab === tab;
      btn.classList.toggle('active', isMatch);
    });

    const feeds = {
      all: document.getElementById('all-list-container'),
      unread: document.getElementById('unread-list-container'),
      contacts: document.getElementById('contacts-list-container'),
      salons: document.getElementById('salons-list-container'),
      archived: document.getElementById('archived-list-container'),
      support: document.getElementById('support-list-container')
    };
    Object.keys(feeds).forEach(k => {
      if (feeds[k]) feeds[k].style.display = (k === tab) ? 'block' : 'none';
    });
  }

  function renderCurrentActiveTabFeed() {
    syncSidebarTabPillsAndContainers();
    if (state.activeTab === 'all') {
      renderAllConversationsList();
    } else if (state.activeTab === 'unread') {
      renderUnreadConversationsList();
    } else if (state.activeTab === 'contacts') {
      renderContactsList();
    } else if (state.activeTab === 'salons') {
      renderSalonsList();
    } else if (state.activeTab === 'archived') {
      renderArchivedConversationsList();
    } else if (state.activeTab === 'support') {
      renderSupportConversations();
    }
  }
  window.renderCurrentActiveTabFeed = renderCurrentActiveTabFeed;

  function updateAllTabsBadges() {
    const contactsUnread = (state.contacts || []).reduce((acc, c) => {
      if (state.archived && state.archived.has(String(c.id))) return acc;
      return acc + (Number(state.unreadCounts[c.id]) || 0);
    }, 0);
    const salonsUnread = (state.salons || []).reduce((acc, s) => {
      if (state.archived && state.archived.has(String(s.id))) return acc;
      return acc + (Number(state.unreadSalonCounts[s.id]) || 0);
    }, 0);
    const supportUnread = (state.supportConversations || []).reduce((a, c) => {
      if (state.archived && state.archived.has(String(c.sender_id))) return a;
      return a + (Number(c.unread_count) || 0);
    }, 0);
    const officialUnread = getUnreadOfficialAnnouncementsCount();
    const totalUnread = contactsUnread + salonsUnread + officialUnread + (state.user && state.user.role === 'admin' ? supportUnread : 0);

    const allBadge = document.getElementById('all-badge');
    const unreadFilterBadge = document.getElementById('unread-filter-badge');
    const contactsBadge = document.getElementById('contacts-badge');
    const salonsBadge = document.getElementById('salons-badge');
    const archivedBadge = document.getElementById('archived-badge');
    const supportBadge = document.getElementById('support-badge');

    if (allBadge) {
      allBadge.textContent = totalUnread > 99 ? '99+' : totalUnread;
      allBadge.style.display = totalUnread > 0 ? 'inline-block' : 'none';
    }
    if (unreadFilterBadge) {
      unreadFilterBadge.textContent = totalUnread > 99 ? '99+' : totalUnread;
      unreadFilterBadge.style.display = totalUnread > 0 ? 'inline-block' : 'none';
    }
    if (contactsBadge) {
      contactsBadge.textContent = contactsUnread > 99 ? '99+' : contactsUnread;
      contactsBadge.style.display = contactsUnread > 0 ? 'inline-block' : 'none';
    }
    if (salonsBadge) {
      salonsBadge.textContent = salonsUnread > 99 ? '99+' : salonsUnread;
      salonsBadge.style.display = salonsUnread > 0 ? 'inline-block' : 'none';
    }
    if (archivedBadge) {
      const archivedCount = state.archived ? state.archived.size : 0;
      archivedBadge.textContent = archivedCount > 99 ? '99+' : archivedCount;
      archivedBadge.style.display = archivedCount > 0 ? 'inline-block' : 'none';
    }
    if (supportBadge) {
      supportBadge.textContent = supportUnread > 99 ? '99+' : supportUnread;
      supportBadge.style.display = supportUnread > 0 ? 'inline-block' : 'none';
    }

    // Window title unread counter (immediately visible in Linux Mint / Windows taskbar & browser tab)
    try {
      document.title = totalUnread > 0
        ? `(${totalUnread > 99 ? '99+' : totalUnread}) DigiCom`
        : 'DigiCom';
    } catch (e) { }

    // Dynamic Favicon red badge (Web & Electron)
    try {
      if (typeof window._updateFaviconBadge === 'function') {
        window._updateFaviconBadge(totalUnread);
      }
    } catch (e) { }

    // Electron Desktop Native Badge (Linux Dock / Tray red dot / Windows Taskbar Overlay)
    if (window.digicomDesktop && window.digicomDesktop.isElectron && typeof window.digicomDesktop.setBadge === 'function') {
      try {
        window.digicomDesktop.setBadge(totalUnread);
      } catch (e) { }
    }

    // Native PWA App Badge API (Android / iOS / Chrome / Edge)
    if (typeof navigator !== 'undefined' && 'setAppBadge' in navigator) {
      if (totalUnread > 0) {
        navigator.setAppBadge(totalUnread).catch(() => { });
      } else {
        navigator.clearAppBadge().catch(() => { });
      }
    }
  }
  window.updateAllTabsBadges = updateAllTabsBadges;

  let _baseFaviconHref = null;
  let _lastFaviconBadgeCount = -1;
  window._updateFaviconBadge = function (count) {
    const cleanCount = Math.max(0, Number(count) || 0);
    if (cleanCount === _lastFaviconBadgeCount) return;
    _lastFaviconBadgeCount = cleanCount;

    const link = document.querySelector('link[rel="icon"]') || document.querySelector('link[rel="shortcut icon"]');
    if (!link) return;
    if (!_baseFaviconHref) _baseFaviconHref = link.getAttribute('href') || '/img/favicon.png';

    if (cleanCount === 0) {
      link.setAttribute('href', _baseFaviconHref);
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const size = 64;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, size, size);

        // Red notification pill at bottom-right
        const label = cleanCount > 99 ? '99+' : String(cleanCount);
        const radius = label.length >= 3 ? 21 : 18;
        const cx = size - radius - 1;
        const cy = size - radius - 1;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fillStyle = '#ef4444';
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#0b1216';
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.font = `bold ${label.length >= 3 ? 17 : (label.length === 2 ? 21 : 24)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, cx, cy + 1);

        link.setAttribute('href', canvas.toDataURL('image/png'));
      } catch (e) { }
    };
    img.src = _baseFaviconHref;
  };

  async function syncActiveChatToServiceWorker({ contactId = null, salonId = null, isVisible = true, clear = false } = {}) {
    try {
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        let swTarget = navigator.serviceWorker.controller;
        if (!swTarget && navigator.serviceWorker.ready) {
          const reg = await navigator.serviceWorker.ready;
          swTarget = reg ? reg.active : null;
        }
        if (swTarget && typeof swTarget.postMessage === 'function') {
          if (clear || isVisible === false) {
            swTarget.postMessage({ type: 'CLEAR_ACTIVE_CHAT' });
          } else {
            swTarget.postMessage({
              type: 'SET_ACTIVE_CHAT',
              contactId: contactId ? String(contactId) : null,
              salonId: salonId ? String(salonId) : null,
              isVisible: true
            });
          }
        }
      }
    } catch (e) { }
  }
  window.syncActiveChatToServiceWorker = syncActiveChatToServiceWorker;

  /**
   * Dismiss OS system push notifications for a conversation when the user views it.
   * Uses both direct ServiceWorkerRegistration.getNotifications().close() and SW postMessage,
   * with multi-pass sweep (immediate, +250ms, +750ms, +1500ms) to catch notifications arriving in-flight from OS.
   */
  async function dismissPushNotificationForChat({ contactId = null, salonId = null, all = false } = {}) {
    const doClose = async () => {
      try {
        // Also dismiss Native Android FCM system notifications when running inside the DigiCom APK
        if (typeof window.DigiComAndroid !== 'undefined' && window.DigiComAndroid) {
          try {
            if (all && typeof window.DigiComAndroid.dismissAllNotifications === 'function') {
              window.DigiComAndroid.dismissAllNotifications();
            } else if (typeof window.DigiComAndroid.dismissNotification === 'function') {
              if (contactId) {
                const cStr = String(contactId);
                const cClean = cStr.replace(/^admin_/, '');
                window.DigiComAndroid.dismissNotification(`contact-${cStr}`);
                if (cClean && cClean !== cStr) {
                  window.DigiComAndroid.dismissNotification(`contact-${cClean}`);
                }
                if (cClean) {
                  window.DigiComAndroid.dismissNotification(`dm_${cClean}`);
                }
              }
              if (salonId) {
                const sStr = String(salonId);
                window.DigiComAndroid.dismissNotification(`salon-${sStr}`);
                window.DigiComAndroid.dismissNotification(`salon_${sStr}`);
              }
            }
          } catch (bridgeErr) { }
        }

        if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
          const reg = await navigator.serviceWorker.ready;
          if (reg && typeof reg.getNotifications === 'function') {
            const notifs = await reg.getNotifications();
            if (notifs && notifs.length > 0) {
              notifs.forEach(notif => {
                if (all) {
                  notif.close();
                  return;
                }
                const d = notif.data || {};
                const tag = notif.tag || '';
                let shouldClose = false;
                if (contactId) {
                  const cStr = String(contactId);
                  const cClean = cStr.replace(/^admin_/, '');
                  if (tag === `contact-${cStr}` || tag.includes(`contact-${cStr}`) ||
                    tag === `contact-${cClean}` || tag.includes(`contact-${cClean}`) ||
                    (cClean && tag.includes(cClean)) ||
                    String(d.contactId) === cStr || String(d.contactId) === cClean ||
                    String(d.senderId) === cStr || String(d.senderId) === cClean ||
                    (d.url && (d.url.includes(`contact=${cStr}`) || d.url.includes(`contact=${cClean}`)))) {
                    shouldClose = true;
                  }
                }
                if (salonId) {
                  const sStr = String(salonId);
                  if (tag === `salon-${sStr}` || tag.includes(`salon-${sStr}`) ||
                    (sStr && tag.includes(sStr)) ||
                    String(d.salonId) === sStr ||
                    (d.url && d.url.includes(`salon=${sStr}`))) {
                    shouldClose = true;
                  }
                }
                if (shouldClose) {
                  notif.close();
                }
              });
            }
          }

          const swTarget = navigator.serviceWorker.controller || (reg && reg.active);
          if (swTarget && typeof swTarget.postMessage === 'function') {
            swTarget.postMessage({
              type: 'DISMISS_NOTIFICATIONS',
              contactId: contactId ? String(contactId) : null,
              salonId: salonId ? String(salonId) : null,
              all: !!all
            });
          }
        }

        if (typeof updateAllTabsBadges === 'function') {
          updateAllTabsBadges();
        }
      } catch (err) { }
    };

    await doClose();
    setTimeout(doClose, 250);
    setTimeout(doClose, 750);
    setTimeout(doClose, 1500);
  }
  window.dismissPushNotificationForChat = dismissPushNotificationForChat;

  async function loadSupportConversations() {
    try {
      const res = await fetch('/api/support/conversations');
      if (res.ok) {
        const data = await res.json();
        state.supportConversations = data.conversations || [];
        updateAllTabsBadges();
        if (state.activeTab === 'support') {
          renderSupportConversations();
        } else if (state.activeTab === 'all') {
          renderAllConversationsList();
        }
      }
    } catch (e) {
      console.error('[-] Error loading support conversations:', e);
    }
  }

  function renderSupportConversations() {
    const container = document.getElementById('support-list-container');
    if (!container || state.activeTab !== 'support') return;

    container.innerHTML = '';
    if (state.supportConversations.length === 0) {
      container.innerHTML = '<div style="padding: 2rem 1.5rem; font-size: 0.85rem; color: var(--text-dim); text-align: center;">Aucun ticket SOS pour le moment.</div>';
      return;
    }

    const query = (state.searchQuery || '').trim().toLowerCase();
    let supportToRender = [...state.supportConversations];
    if (query) {
      supportToRender = supportToRender.filter(conv => {
        const name = (conv.sender_name || conv.sender_id || '').toLowerCase();
        const lastInfo = getLastMessageInfo('support', conv.sender_id, conv);
        return name.includes(query) || (lastInfo.snippet || '').toLowerCase().includes(query);
      });
    }

    supportToRender.forEach(conv => {
      const studentDisplayName = (conv.sender_name && conv.sender_name.trim()) ? conv.sender_name : (conv.sender_id || 'Formateur / Étudiant');
      const initial = studentDisplayName.charAt(0).toUpperCase();
      const isActive = String(state.activeSupportSession) === String(conv.sender_id);
      const isOnline = isUserOnline(conv.sender_id);
      const unreadCount = conv.unread_count || 0;
      const lastInfo = getLastMessageInfo('support', conv.sender_id, conv);

      const item = document.createElement('div');
      item.className = `contact-card ${isActive ? 'active' : ''}`;
      item.dataset.userId = conv.sender_id;
      item.innerHTML = renderConversationCardHtml({
        type: 'support',
        id: conv.sender_id,
        title: studentDisplayName,
        avatarInitial: initial,
        isOnline,
        isActive,
        avatarInitial: initial,
        isOnline,
        isActive,
        unreadCount,
        categoryTag: 'SOS',
        categoryClass: 'support',
        lastInfo
      });

      item.addEventListener('click', () => {
        window.openSupportConversationBySenderId(conv.sender_id);
      });

      container.appendChild(item);
    });
  }

  window.openSupportConversationBySenderId = async function (senderId) {
    if (state.socket) {
      if (state.activeContact) {
        state.socket.emit('leave_active_chat', { partnerId: state.activeContact.id });
      }
      if (state.activeSalon) {
        state.socket.emit('leave_active_chat', { partnerId: state.activeSalon.id });
      }
      if (state.activeSupportSession && String(state.activeSupportSession) !== String(senderId)) {
        state.socket.emit('leave_active_chat', { partnerId: 'admin_' + state.activeSupportSession });
      }
      state.socket.emit('enter_active_chat', { partnerId: 'admin_' + senderId });
      state.socket.emit('support_mark_read', { senderId });
    }

    if (state.activeTab !== 'all' && state.activeTab !== 'unread' && state.activeTab !== 'archived' && state.activeTab !== 'support') {
      switchTab('support');
    }
    state.activeOfficialChannel = false;
    resetOfficialChannelBannerState();
    state.activeSupportSession = senderId;
    state.activeContact = null;
    state.activeSalon = null;
    const btnRefreshChat = document.getElementById('btn-refresh-chat');
    if (btnRefreshChat) btnRefreshChat.style.display = 'flex';
    openMobileChat();

    const mainChat = document.getElementById('main-chat');
    if (mainChat) mainChat.classList.add('mobile-active');

    let conv = (state.supportConversations || []).find(c => c.sender_id === senderId);
    if (conv) {
      conv.unread_count = 0;
    }
    renderCurrentActiveTabFeed();
    updateAllTabsBadges();
    let studentName = conv ? conv.sender_name : (senderId || 'Formateur / Étudiant');
    let ctxTitle = 'Assistance SOS';
    if (conv && conv.context_data) {
      try {
        const ctx = typeof conv.context_data === 'string' ? JSON.parse(conv.context_data) : conv.context_data;
        ctxTitle = ctx.courseTitle || ctx.pageTitle || ctxTitle;
      } catch (e) { }
    }

    const avatarEl = document.getElementById('active-contact-avatar');
    if (avatarEl) {
      avatarEl.innerHTML = `
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"></polygon>
        <line x1="12" y1="8" x2="12" y2="12"></line>
        <line x1="12" y1="16" x2="12.01" y2="16"></line>
      </svg>
    `;
    }
    const nameEl = document.getElementById('active-contact-name');
    if (nameEl) nameEl.textContent = studentName;
    const statusEl = document.getElementById('active-contact-status');
    if (statusEl) {
      statusEl.style.display = 'none';
      statusEl.textContent = '';
    }
    const composer = document.getElementById('chat-input-area');
    if (composer) composer.style.display = 'block';

    loadSupportHistory(senderId);
    loadPinnedMessageForActiveChat();
  };



  async function loadSupportHistory(senderId, loadMore = false) {
    try {
      if (!state.supportPagination) {
        state.supportPagination = {};
      }
      const pag = state.supportPagination[senderId] || { hasMore: true, isLoading: false, oldestTimestamp: null };
      state.supportPagination[senderId] = pag;

      if (loadMore) {
        const now = Date.now();
        if (pag.isLoading || !pag.hasMore || !pag.oldestTimestamp || (pag.lastLoadTime && now - pag.lastLoadTime < 800)) return;
        pag.isLoading = true;
        pag.lastLoadTime = now;
        try {
          const res = await fetch(`/api/history/support?senderId=${senderId}&limit=20&before=${encodeURIComponent(pag.oldestTimestamp)}`);
          if (res.ok) {
            const data = await res.json();
            const olderMsgs = data.messages || [];
            if (olderMsgs.length < 20) pag.hasMore = false;
            if (olderMsgs.length > 0) {
              pag.oldestTimestamp = olderMsgs[0].timestamp;
              prependOlderMessagesToFeed(olderMsgs);
            }
          }
        } catch (e) {
          console.error('[-] Error loading older support messages:', e);
        } finally {
          pag.isLoading = false;
        }
        return;
      }

      pag.hasMore = true;
      pag.isLoading = false;

      if (state.socket) {
        state.socket.emit('support_mark_read', { senderId });
      }
      const res = await fetch(`/api/history/support?senderId=${senderId}&limit=20`);
      if (res.ok) {
        const data = await res.json();
        const feed = document.getElementById('messages-feed');
        feed.innerHTML = '';
        const msgs = data.messages || [];
        if (msgs.length > 0) {
          pag.oldestTimestamp = msgs[0].timestamp;
          if (msgs.length < 20) pag.hasMore = false;
        } else {
          pag.hasMore = false;
        }
        msgs.forEach(m => appendMessageToFeed(m, true, false));
        feed.scrollTop = feed.scrollHeight;
      }
    } catch (e) {
      console.error('[-] Error loading support history:', e);
    }
  }

  async function loadAdminUsers() {
    const list = document.getElementById('admin-users-list');
    if (!list) return;

    try {
      const res = await fetch('/api/users');
      if (res.ok) {
        const data = await res.json();
        list.innerHTML = data.users.map(u => {
          const isSelf = state.user && state.user.id === u.id;
          const userJson = JSON.stringify(u).replace(/"/g, '&quot;');
          return `
          <div class="admin-user-card">
            <div class="user-info-text">
              <strong>${escapeHtml(u.display_name || u.username)}</strong>
              <span class="user-username-tag">(@${escapeHtml(u.username)})</span>
              <span class="role-badge-pill ${u.role === 'admin' ? 'admin' : 'family'}">${u.role}</span>
            </div>
            <div class="user-card-actions">
              <button type="button" class="btn-card-edit" onclick="openEditUser(${userJson})">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: middle;">
                  <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                  <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                </svg>
                Modifier
              </button>
              ${!isSelf ? `
                <button type="button" class="btn-card-temp-code" onclick="generateTempResetCode('${u.id}', '${escapeHtml(u.username)}')" title="Générer un code à usage unique de 15 min pour débloquer cet utilisateur">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: middle;">
                    <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
                    <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
                  </svg>
                  Code de secours
                </button>
                <button type="button" class="btn-card-delete" onclick="deleteUser('${u.id}', '${escapeHtml(u.display_name || u.username)}')">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: middle;">
                    <polyline points="3 6 5 6 21 6"></polyline>
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                  </svg>
                  Supprimer
                </button>
              ` : ''}
            </div>
          </div>
        `;
        }).join('');
        loadAdminResetRequests();
      }
    } catch (e) { }
  }

  async function loadAdminResetRequests() {
    const list = document.getElementById('admin-reset-requests-list');
    if (!list) return;

    try {
      const res = await authFetch('/api/admin/reset-requests');
      if (res.ok) {
        const data = await res.json();
        if (!data.requests || data.requests.length === 0) {
          list.innerHTML = '<div style="padding: 0.85rem; color: var(--text-dim); font-size: 0.82rem; text-align: center;">Aucune demande de code temporaire en attente.</div>';
          return;
        }
        list.innerHTML = data.requests.map(r => {
          const isApproved = r.status === 'approved';
          const isExpired = r.expires_at && r.expires_at < Date.now();
          const codeDisplay = r.temp_code_display || '------';
          return `
          <div class="admin-user-card" style="margin-bottom: 0.5rem;">
            <div class="user-info-text">
              <strong>@${escapeHtml(r.username)}</strong>
              <span class="role-badge-pill ${isApproved ? (isExpired ? 'family' : 'admin') : 'family'}">
                ${isApproved ? (isExpired ? 'Expiré' : 'Actif (15 min)') : 'En attente'}
              </span>
              ${isApproved && !isExpired ? `<span style="font-family: monospace; font-weight: bold; color: #fbbf24; background: rgba(245,158,11,0.15); padding: 2px 6px; border-radius: 4px; margin-left: 6px;">Code: ${codeDisplay}</span>` : ''}
            </div>
            <div class="user-card-actions">
              ${!isApproved || isExpired ? `
                <button type="button" class="btn-card-temp-code" onclick="approveResetRequest(${r.id}, '${escapeHtml(r.username)}')">
                  Générer code à 6 chiffres
                </button>
              ` : `
                <button type="button" class="btn-card-edit" onclick="navigator.clipboard && navigator.clipboard.writeText('${codeDisplay}').then(() => alert('Code ${codeDisplay} copié !'));">
                  Copier le code
                </button>
              `}
            </div>
          </div>
        `;
        }).join('');
      }
    } catch (e) { }
  }
  window.loadAdminResetRequests = loadAdminResetRequests;

  window.approveResetRequest = async function (requestId, username) {
    try {
      const res = await authFetch(`/api/admin/reset-requests/${requestId}/generate`, {
        method: 'POST'
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erreur lors de la génération du code');

      await window.showPromptDialog({
        title: `Code temporaire (@${username})`,
        message: 'Ce code à 6 chiffres est valable 15 minutes. Transmettez-le en privé à l\'utilisateur :',
        defaultValue: data.tempCode,
        readOnly: true,
        isCode: true,
        copyOnConfirm: true,
        confirmText: 'Copier le code',
        cancelText: 'Fermer'
      });
      loadAdminResetRequests();
    } catch (err) {
      alert(err.message);
    }
  };

  window.generateTempResetCode = async function (userId, username) {
    try {
      const res = await authFetch(`/api/admin/users/${userId}/generate-reset-code`, {
        method: 'POST'
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erreur lors de la génération du code');

      await window.showPromptDialog({
        title: `Code temporaire (@${username})`,
        message: 'Ce code à 6 chiffres est valable 15 minutes. Transmettez-le en privé à l\'utilisateur :',
        defaultValue: data.tempCode,
        readOnly: true,
        isCode: true,
        copyOnConfirm: true,
        confirmText: 'Copier le code',
        cancelText: 'Fermer'
      });
      loadAdminResetRequests();
    } catch (err) {
      alert(err.message);
    }
  };

  const btnRefreshResetRequests = document.getElementById('btn-refresh-reset-requests');
  if (btnRefreshResetRequests) {
    btnRefreshResetRequests.addEventListener('click', loadAdminResetRequests);
  }

  window.openEditUser = function (user) {
    document.getElementById('edit-user-id').value = user.id;
    document.getElementById('edit-username').value = user.username;
    document.getElementById('edit-displayname').value = user.display_name || user.username;
    document.getElementById('edit-password').value = '';
    document.getElementById('edit-role').value = user.role || 'family';
    document.getElementById('edit-user-error').style.display = 'none';

    document.getElementById('edit-user-modal').style.display = 'flex';
  };

  window.deleteUser = async function (userId, name) {
    const confirmed = await window.showConfirmDialog({
      title: 'Supprimer le contact ?',
      message: `Voulez-vous vraiment supprimer définitivement le contact "${name}" et toutes ses discussions ?`,
      confirmText: 'Supprimer',
      cancelText: 'Annuler',
      danger: true
    });
    if (!confirmed) {
      return;
    }

    try {
      const res = await fetch(`/api/users/${userId}`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erreur de suppression');

      alert(`Le contact "${name}" a été supprimé.`);
      loadAdminUsers();
      loadContacts();
    } catch (err) {
      alert(err.message);
    }
  };

  // Edit User Form submission & close
  const editUserForm = document.getElementById('edit-user-form');
  if (editUserForm) {
    editUserForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const userId = document.getElementById('edit-user-id').value;
      const username = document.getElementById('edit-username').value.trim();
      const displayName = document.getElementById('edit-displayname').value.trim();
      const password = document.getElementById('edit-password').value;
      const role = document.getElementById('edit-role').value;
      const errBox = document.getElementById('edit-user-error');

      try {
        const res = await fetch(`/api/users/${userId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, displayName, password, role })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Erreur lors de la modification');

        alert('Contact mis à jour avec succès !');
        document.getElementById('edit-user-modal').style.display = 'none';
        loadAdminUsers();
        loadContacts();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.style.display = 'block';
      }
    });
  }

  const btnCloseEditModal = document.getElementById('btn-close-edit-user-modal');
  if (btnCloseEditModal) {
    btnCloseEditModal.addEventListener('click', () => {
      document.getElementById('edit-user-modal').style.display = 'none';
    });
  }

  function showModal(id) {
    if (isRedirectingToPlayStoreInvite && (id === 'login-modal' || id === 'register-modal')) {
      return;
    }
    if (id === 'register-modal') {
      syncRegisterInviteBanner();
    }
    const modal = document.getElementById(id);
    if (modal) {
      const wasVisible = modal.style.display === 'flex' || modal.style.display === 'block';
      modal.style.display = 'flex';
      if (!wasVisible && id !== 'login-modal' && id !== 'register-modal') {
        pushAndroidBackState(`modal:${id}`);
      }
    }
  }

  function hideModals() {
    document.querySelectorAll('.modal-backdrop, .drawer-backdrop').forEach(m => m.style.display = 'none');
  }

  function hideModal(id) {
    if (!id) {
      hideModals();
      return;
    }
    const modal = document.getElementById(id);
    if (modal) modal.style.display = 'none';
  }

  window.openModal = showModal;
  window.closeModal = hideModal;
  window.closeDrawer = function (id) {
    const drawer = document.getElementById(id);
    if (drawer) drawer.style.display = 'none';
  };

  // Global backdrop click to close any modal or drawer
  document.addEventListener('click', (e) => {
    if (e.target && (e.target.classList.contains('modal-backdrop') || e.target.classList.contains('drawer-backdrop'))) {
      if (e.target.id === 'backup-key-modal') return;
      e.target.style.display = 'none';
    }
  });

  function escapeHtml(text) {
    if (text === null || text === undefined) return '';
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatSalonName(name) {
    if (!name) return '#Salon';
    const clean = String(name).trim().replace(/^#+/, '');
    return `#${clean}`;
  }

  // Helper to detect if the PWA or Native Android/Desktop App is already installed
  function isPWAInstalled() {
    return typeof window.DigiComAndroid !== 'undefined' ||
      /DigiComNativeAndroid/i.test(window.navigator.userAgent || '') ||
      localStorage.getItem('digicom_native_apk') === '1' ||
      sessionStorage.getItem('digicom_is_twa') === '1' ||
      Boolean(window.digicomDesktop && window.digicomDesktop.isElectron) ||
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true ||
      document.referrer.includes('android-app://') ||
      localStorage.getItem('digicom_pwa_installed') === 'true';
  }

  function updatePWAInstallUI() {
    const installBtn = document.getElementById('btn-pwa-install');
    const floatingBanner = document.getElementById('pwa-floating-banner');
    const installed = isPWAInstalled();

    if (installBtn) {
      installBtn.style.display = installed ? 'none' : 'flex';
    }
    if (floatingBanner && installed) {
      floatingBanner.classList.remove('pwa-banner-visible');
      floatingBanner.style.display = 'none';
    }
    const iosBanner = document.getElementById('ios-install-banner');
    if (iosBanner && installed) {
      iosBanner.classList.remove('ios-banner-visible');
      iosBanner.style.display = 'none';
    }
  }

  // iOS Safari Dedicated Install Banner Logic
  function checkAndShowIosInstallBanner() {
    const userAgent = window.navigator.userAgent.toLowerCase();
    const isIOS = /iphone|ipad|ipod/.test(userAgent);
    if (!isIOS) return;

    if (isPWAInstalled()) return;

    const urlParams = new URLSearchParams(window.location.search);
    const forceShow = urlParams.get('ios_install') === '1';
    const dismissedTime = localStorage.getItem('digicom_ios_install_dismissed');

    // If already dismissed, suppress for 5 days unless ?ios_install=1 is present
    if (!forceShow && dismissedTime && (Date.now() - parseInt(dismissedTime, 10)) < (5 * 24 * 60 * 60 * 1000)) {
      return;
    }

    const banner = document.getElementById('ios-install-banner');
    if (!banner) return;

    banner.style.display = 'block';
    requestAnimationFrame(() => {
      banner.classList.add('ios-banner-visible');
    });
  }

  window.dismissIosInstallBanner = function () {
    const banner = document.getElementById('ios-install-banner');
    if (banner) {
      banner.classList.remove('ios-banner-visible');
      setTimeout(() => {
        banner.style.display = 'none';
      }, 450);
    }
    localStorage.setItem('digicom_ios_install_dismissed', Date.now().toString());
  };

  // PWA Direct Install & Cross-Platform Installation Guide Handling
  let deferredInstallPrompt = null;
  let pwaBannerTimeoutId = null;

  function showFloatingInstallBanner(autoHideMs = 7000) {
    if (isPWAInstalled()) return;
    const banner = document.getElementById('pwa-floating-banner');
    if (!banner) return;

    banner.style.display = 'flex';
    banner.classList.add('pwa-banner-visible');

    if (pwaBannerTimeoutId) {
      clearTimeout(pwaBannerTimeoutId);
    }
    if (autoHideMs > 0) {
      pwaBannerTimeoutId = setTimeout(() => {
        banner.classList.remove('pwa-banner-visible');
      }, autoHideMs);
    }
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (!isPWAInstalled()) {
      updatePWAInstallUI();
      showFloatingInstallBanner(7000);
    }
  });

  async function handlePWAInstallAction() {
    const installBtn = document.getElementById('btn-pwa-install');
    const banner = document.getElementById('pwa-floating-banner');
    if (banner) {
      banner.classList.remove('pwa-banner-visible');
    }

    // 1. If Chrome / Android beforeinstallprompt event is available, trigger immediate native prompt!
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const choiceResult = await deferredInstallPrompt.userChoice;
      if (choiceResult.outcome === 'accepted') {
        localStorage.setItem('digicom_pwa_installed', 'true');
        updatePWAInstallUI();
        showInAppToast({ title: 'Application installée !', body: 'DigiCom a été ajouté avec succès.', type: 'private' });
      }
      deferredInstallPrompt = null;
      return;
    }

    // 2. Check if already running as standalone PWA or installed
    if (isPWAInstalled()) {
      updatePWAInstallUI();
      showInAppToast({ title: 'Déjà installée !', body: 'L\'application DigiCom est déjà installée sur cet appareil.', type: 'private' });
      return;
    }

    // 3. Device & Platform Detection
    const userAgent = window.navigator.userAgent.toLowerCase();
    const isIOS = /iphone|ipad|ipod/.test(userAgent);
    const isAndroid = /android/.test(userAgent);

    // 4. ON ANDROID: Immediate Native Install (0 Guide Modal, 0 Frustration!)
    if (isAndroid) {
      // If deferredInstallPrompt has not arrived yet, wait briefly (up to 1200ms) for Chrome beforeinstallprompt event
      if (!deferredInstallPrompt) {
        await new Promise((resolve) => {
          const onPrompt = () => {
            window.removeEventListener('beforeinstallprompt', onPrompt);
            resolve(true);
          };
          window.addEventListener('beforeinstallprompt', onPrompt, { once: true });
          setTimeout(() => {
            window.removeEventListener('beforeinstallprompt', onPrompt);
            resolve(false);
          }, 1200);
        });
      }

      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        const choiceResult = await deferredInstallPrompt.userChoice;
        if (choiceResult && choiceResult.outcome === 'accepted') {
          localStorage.setItem('digicom_pwa_installed', 'true');
          updatePWAInstallUI();
          showInAppToast({ title: 'Application installée !', body: 'DigiCom a été ajouté avec succès.', type: 'private' });
        }
        deferredInstallPrompt = null;
        return;
      }

      // If deferredInstallPrompt is not available (e.g. prompt already shown or browser preparing):
      showInAppToast({
        title: 'Installation DigiCom',
        body: 'L\'invitation d\'installation s\'affichera automatiquement dans quelques instants.',
        type: 'private'
      });
      return; // Exit here on Android: No guide modal, and NO Play Store redirect while in review!
    }

    // 5. ON IPHONE & IPAD (iOS Safari): Display the step-by-step installation guide modal
    const guideContent = document.getElementById('pwa-guide-content');
    let guideHtml = '';

    if (isIOS) {
      guideHtml = `
      <div class="pwa-guide-hero">
        <div class="pwa-guide-icon">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="5" y="2" width="14" height="20" rx="3" ry="3"></rect>
            <line x1="12" y1="18" x2="12.01" y2="18"></line>
          </svg>
        </div>
        <strong class="pwa-guide-title">Installation sur iPhone & iPad (Safari)</strong>
      </div>
      <ol class="pwa-guide-list">
        <li>Appuyez sur le bouton <strong>Partager</strong> <span class="pwa-guide-badge" title="Partager"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"></path><polyline points="16 6 12 2 8 6"></polyline><line x1="12" y1="2" x2="12" y2="15"></line></svg></span> dans la barre de Safari.</li>
        <li>Faites défiler les options vers le bas.</li>
        <li>Sélectionnez <strong>"Sur l'écran d'accueil"</strong> <span class="pwa-guide-badge" title="Ajouter"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg></span>.</li>
        <li>Confirmez en touchant <strong>Ajouter</strong> en haut à droite.</li>
      </ol>
    `;
    } else {
      guideHtml = `
      <div class="pwa-guide-hero">
        <div class="pwa-guide-icon">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect>
            <line x1="8" y1="21" x2="16" y2="21"></line>
            <line x1="12" y1="17" x2="12" y2="21"></line>
          </svg>
        </div>
        <strong class="pwa-guide-title">Installation sur Ordinateur (Chrome / Edge / Brave)</strong>
      </div>
      <ol class="pwa-guide-list">
        <li>Regardez dans la barre d'adresse (URL) en haut de votre navigateur.</li>
        <li>Cliquez sur l'icône <strong>Installer l'application</strong> <span class="pwa-guide-badge" title="Installer"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="16"></line><line x1="8" y1="12" x2="16" y2="12"></line></svg></span> située à droite de l'URL.</li>
        <li>Cliquez sur <strong>Installer</strong> pour lancer DigiCom en fenêtre d'application indépendante.</li>
      </ol>
    `;
    }

    if (guideContent) {
      const parsedDoc = new DOMParser().parseFromString(guideHtml, 'text/html');
      guideContent.replaceChildren(...parsedDoc.body.childNodes);
    }

    showModal('modal-pwa-guide');
  }

  document.addEventListener('DOMContentLoaded', () => {
    const installBtn = document.getElementById('btn-pwa-install');
    const closeBtn = document.getElementById('btn-close-pwa-modal');
    const floatingBanner = document.getElementById('pwa-floating-banner');
    const bannerBtn = document.getElementById('btn-pwa-banner-action');

    updatePWAInstallUI();

    if (installBtn) {
      installBtn.addEventListener('click', handlePWAInstallAction);
    }

    if (floatingBanner) {
      floatingBanner.addEventListener('click', () => {
        handlePWAInstallAction();
      });
    }

    if (closeBtn) {
      closeBtn.addEventListener('click', hideModals);
    }

    if (bannerBtn) {
      bannerBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        handlePWAInstallAction();
      });
    }

    // Banner appearance: iOS Safari dedicated guide or Chrome/Android floating banner
    if (!isPWAInstalled()) {
      const ua = window.navigator.userAgent.toLowerCase();
      const isIOSDevice = /iphone|ipad|ipod/.test(ua);
      if (isIOSDevice) {
        setTimeout(() => {
          checkAndShowIosInstallBanner();
        }, 1600);
      } else {
        setTimeout(() => {
          showFloatingInstallBanner(7000);
        }, 1500);
      }
    }
  });

  window.addEventListener('appinstalled', () => {
    localStorage.setItem('digicom_pwa_installed', 'true');
    updatePWAInstallUI();
    console.log('[+] DigiCom PWA was installed successfully!');
  });

  // ---------------- SALONS (CONFIDENTIAL GROUP WORKSPACES) LOGIC ----------------
  function renderSalonMembersChecklist() {
    const container = document.getElementById('salon-members-checklist');
    if (!container) return;

    container.innerHTML = '';
    if (state.contacts.length === 0) {
      container.innerHTML = `
      <div style="font-size: 0.78rem; color: var(--text-dim); text-align: center; padding: 0.5rem;">
        Aucun contact disponible à inviter.
      </div>
    `;
      return;
    }

    state.contacts.forEach(c => {
      const name = escapeHtml(c.display_name || c.username);
      const item = document.createElement('label');
      item.className = 'salon-checklist-item';
      item.innerHTML = `
      <input type="checkbox" class="salon-member-checkbox" value="${escapeHtml(c.id)}">
      <span style="font-weight: 600; font-size: 0.82rem; color: var(--text-main);">${name}</span>
      <span style="font-size: 0.72rem; color: var(--text-dim);">(@${escapeHtml(c.username)})</span>
    `;
      container.appendChild(item);
    });
  }

  async function loadSalons() {
    const uId = state.user && state.user.id;
    if ((!state.salons || state.salons.length === 0) && typeof localStorage !== 'undefined' && uId) {
      try {
        const cached = localStorage.getItem(`digicom_cached_salons_${uId}`);
        if (cached) state.salons = JSON.parse(cached);
      } catch (e) { }
    }
    try {
      const res = await authFetch('/api/salons');
      if (res.ok) {
        const data = await res.json();
        state.salons = data.salons || [];
        if (typeof localStorage !== 'undefined' && uId) {
          try { localStorage.setItem(`digicom_cached_salons_${uId}`, JSON.stringify(state.salons)); } catch (e) { }
        }
        const newSalonCounts = {};
        const isDocVisible = !document.hidden && document.visibilityState === 'visible' && (typeof document.hasFocus === 'function' ? document.hasFocus() : true);
        state.salons.forEach(s => {
          const count = Number(s.unread_count) || 0;
          const isActiveVisibleSalon = Boolean(isDocVisible && state.activeSalon && String(state.activeSalon.id) === String(s.id));
          if (isActiveVisibleSalon) {
            newSalonCounts[s.id] = 0;
            s.unread_count = 0;
            if (count > 0) {
              markConversationReadLocally({ salonId: s.id, emitToServer: true });
            }
          } else {
            newSalonCounts[s.id] = count;
          }
        });
        state.unreadSalonCounts = newSalonCounts;
        renderCurrentActiveTabFeed();
        updateAllTabsBadges();
      }
    } catch (err) {
      console.error('[-] Error loading salons:', err);
    }
  }

  function renderSalonsList() {
    const container = document.getElementById('salons-cards-list');
    if (!container) return;

    container.innerHTML = '';
    const nonArchivedSalons = (state.salons || []).filter(s => !state.archived || !state.archived.has(String(s.id)));

    if (nonArchivedSalons.length === 0) {
      container.innerHTML = `
      <div style="padding: 2rem 1.5rem; font-size: 0.85rem; color: var(--text-dim); text-align: center; line-height: 1.5;">
        Aucun Salon pour le moment.<br>
        Cliquez sur "Nouveau Salon" ci-dessus pour créer votre premier espace de travail confidentiel.
      </div>
    `;
      return;
    }

    const query = (state.searchQuery || '').trim().toLowerCase();
    let salonsToRender = [...nonArchivedSalons];
    if (query) {
      salonsToRender = salonsToRender.filter(s => {
        const name = (s.name || '').toLowerCase();
        const lastInfo = getLastMessageInfo('salon', s.id, s);
        return name.includes(query) || (lastInfo.snippet || '').toLowerCase().includes(query);
      });
    }

    const salonObjects = salonsToRender.map(s => {
      const lastInfo = getLastMessageInfo('salon', s.id, s);
      return { id: s.id, rawItem: s, lastInfo };
    });

    sortConversationsWithPin(salonObjects);

    if (salonObjects.length === 0) {
      container.innerHTML = `
      <div style="padding: 1.5rem; font-size: 0.85rem; color: var(--text-dim); text-align: center;">
        Aucun Salon trouvé pour "${escapeHtml(state.searchQuery)}"
      </div>
    `;
      return;
    }

    salonObjects.forEach(obj => {
      const s = obj.rawItem;
      const isActive = state.activeSalon && String(state.activeSalon.id) === String(s.id);
      const unreadCount = state.unreadSalonCounts[s.id] || 0;
      const isCreator = s.my_role === 'creator' || s.created_by === (state.user ? state.user.id : '');
      const displayName = formatSalonName(s.name);
      const lastInfo = obj.lastInfo;

      const card = document.createElement('div');
      card.className = `salon-card ${isActive ? 'active' : ''}`;
      card.innerHTML = renderConversationCardHtml({
        type: 'salon',
        id: s.id,
        title: displayName,
        avatarInitial: '#',
        avatarUrl: s.avatar_url || null,
        isOnline: false,
        isActive,
        unreadCount,
        categoryTag: isCreator ? 'Admin' : '',
        categoryClass: 'salon',
        lastInfo
      });

      card.addEventListener('click', () => selectSalon(s));
      container.appendChild(card);
    });
  }

  function updateSalonBlockedComposerState(isBlocked, salonName = '') {
    const inputEl = document.getElementById('message-input');
    const btnSend = document.getElementById('btn-send');
    const btnVoice = document.getElementById('btn-record-voice');
    const btnAttach = document.getElementById('btn-attach');
    const btnEmoji = document.getElementById('btn-emoji');

    if (isBlocked) {
      if (inputEl) {
        inputEl.disabled = true;
        inputEl.placeholder = "Vous avez été bloqué dans ce Salon par l'administrateur.";
        inputEl.value = '';
      }
      if (btnSend) btnSend.disabled = true;
      if (btnVoice) btnVoice.style.display = 'none';
      if (btnAttach) btnAttach.style.display = 'none';
      if (btnEmoji) btnEmoji.style.display = 'none';
    } else {
      if (inputEl) {
        inputEl.disabled = false;
        inputEl.placeholder = `Écrire dans ${salonName || 'le Salon'}...`;
      }
      if (btnSend) btnSend.disabled = false;
      if (btnVoice) btnVoice.style.display = '';
      if (btnAttach) btnAttach.style.display = '';
      if (btnEmoji) btnEmoji.style.display = '';
    }
  }

  async function selectSalon(salon) {
    if (typeof window.saveActiveDraft === 'function') window.saveActiveDraft();
    state.isInitialFeedLoading = true;
    if (state.socket) {
      if (state.activeContact) {
        state.socket.emit('leave_active_chat', { partnerId: state.activeContact.id });
      }
      if (state.activeSalon && String(state.activeSalon.id) !== String(salon.id)) {
        state.socket.emit('leave_active_chat', { partnerId: state.activeSalon.id });
      }
      state.socket.emit('enter_active_chat', { partnerId: salon.id });
    }

    if (typeof window.closeInChatSearch === 'function') window.closeInChatSearch();
    hideMentionsPopover();
    state.activeOfficialChannel = false;
    resetOfficialChannelBannerState();
    state.activeSalon = salon;
    state.activeSalonMembers = [];
    state.activeContact = null;
    state.activeSupportSession = null;
    markConversationReadLocally({ salonId: salon.id, emitToServer: true });
    if (typeof syncActiveChatToServiceWorker === 'function') {
      syncActiveChatToServiceWorker({ salonId: salon.id, isVisible: true });
    }
    if (typeof dismissPushNotificationForChat === 'function') {
      dismissPushNotificationForChat({ salonId: salon.id });
    }
    cancelReply();
    localStorage.removeItem('digicom_active_contact');
    localStorage.setItem('digicom_active_salon', salon.id);

    openMobileChat();

    const formattedName = formatSalonName(salon.name);

    // Update top bar for Salon
    const avatarEl = document.getElementById('active-contact-avatar');
    if (avatarEl) {
      if (salon.avatar_url) {
        avatarEl.innerHTML = `<img src="${escapeHtml(salon.avatar_url)}" class="header-avatar-img" alt="${formattedName}" onerror="this.onerror=null; this.parentElement.textContent='#';">`;
      } else {
        avatarEl.textContent = '#';
      }
      avatarEl.style.fontWeight = '800';
    }
    const nameEl = document.getElementById('active-contact-name');
    if (nameEl) {
      nameEl.textContent = formattedName;
    }
    const statusEl = document.getElementById('active-contact-status');
    if (statusEl) {
      statusEl.textContent = '';
      statusEl.style.display = 'none';
    }
    const statusDot = document.getElementById('active-contact-status-dot');
    if (statusDot) {
      statusDot.className = 'status-dot-overlay offline';
      statusDot.removeAttribute('title');
    }

    const headerInfo = document.getElementById('active-contact-info');
    if (headerInfo) {
      headerInfo.title = 'Cliquez pour voir les participants du Salon';
    }

    // Reset composer state
    updateSalonBlockedComposerState(false, formattedName);
    if (typeof window.restoreActiveDraft === 'function') {
      window.restoreActiveDraft();
    }

    // Show composer
    const composer = document.getElementById('chat-input-area');
    if (composer) composer.style.display = 'block';

    // Show poll button in composer
    const btnCreatePoll = document.getElementById('btn-create-poll');
    if (btnCreatePoll) btnCreatePoll.style.display = 'flex';

    // Show Salon meeting button in top chat header
    const btnSalonMeeting = document.getElementById('btn-salon-meeting');
    if (btnSalonMeeting) btnSalonMeeting.style.display = 'flex';

    // Show Salon items in 3-dots options menu
    ['menu-item-files', 'menu-item-members', 'menu-item-salon-meeting', 'menu-item-salon-tasks', 'menu-item-salon-search', 'menu-item-salon-decisions', 'menu-item-salon-caisse'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = 'flex';
    });

    // Hide Direct 1-on-1 items
    ['menu-item-direct-contract', 'menu-item-direct-deadlines', 'menu-item-direct-privacy', 'menu-item-direct-payments', 'menu-item-direct-files'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });

    // Load universal pinned message banner
    loadPinnedMessageForActiveChat();

    // Clear feed container before loading
    const feed = document.getElementById('messages-feed');
    if (feed) feed.innerHTML = '';

    renderCurrentActiveTabFeed();
    updateAllTabsBadges();
    const btnRefreshChat = document.getElementById('btn-refresh-chat');
    if (btnRefreshChat) btnRefreshChat.style.display = 'flex';
    await loadSalonHistory(salon.id);

    // Check member role, broadcast mode & mentions cache
    let isSalonAdmin = (salon.created_by === (state.user ? state.user.id : '')) || (state.user && state.user.role === 'admin');
    try {
      const memRes = await authFetch(`/api/salons/${salon.id}/members`);
      if (memRes.ok) {
        const memData = await memRes.json();
        state.activeSalonMembers = memData.members || [];
        const me = state.activeSalonMembers.find(m => String(m.id) === String(state.user ? state.user.id : ''));
        if (me) {
          if (me.salon_role === 'admin' || me.salon_role === 'creator' || me.role === 'admin' || me.role === 'creator') isSalonAdmin = true;
          if (Boolean(me.is_blocked)) {
            updateSalonBlockedComposerState(true, formattedName);
          }
        }
      }
    } catch (e) { }

    // Mode Annonces Menu Item: Visible ONLY to Salon Admins
    const menuItemBroadcast = document.getElementById('menu-item-salon-broadcast');
    if (menuItemBroadcast) {
      menuItemBroadcast.style.display = isSalonAdmin ? 'flex' : 'none';
    }

    // Update Broadcast Mode Composer lock state
    updateSalonBroadcastComposerState(Boolean(salon.broadcast_only), isSalonAdmin);

    if (state.socket) {
      state.socket.emit('join_salon', salon.id);
    }
  }

  async function loadSalonHistory(salonId, loadMore = false) {
    const feed = document.getElementById('messages-feed');
    if (!feed) return;

    if (!state.salonPagination) {
      state.salonPagination = {};
    }
    const pag = state.salonPagination[salonId] || { hasMore: true, isLoading: false, oldestTimestamp: null };
    state.salonPagination[salonId] = pag;

    if (loadMore) {
      const now = Date.now();
      if (pag.isLoading || !pag.hasMore || !pag.oldestTimestamp || (pag.lastLoadTime && now - pag.lastLoadTime < 800)) return;
      pag.isLoading = true;
      pag.lastLoadTime = now;
      try {
        const res = await authFetch(`/api/salons/${salonId}/messages?limit=20&before=${encodeURIComponent(pag.oldestTimestamp)}`);
        if (res.ok) {
          const data = await res.json();
          const olderMsgs = data.messages || [];
          if (olderMsgs.length < 20) pag.hasMore = false;
          if (olderMsgs.length > 0) {
            pag.oldestTimestamp = olderMsgs[0].timestamp;
            state.salonMessages[salonId] = [...olderMsgs, ...(state.salonMessages[salonId] || [])];
            prependOlderMessagesToFeed(olderMsgs);
          }
        }
      } catch (e) {
        console.error('[-] Error loading older salon messages:', e);
      } finally {
        pag.isLoading = false;
      }
      return;
    }

    pag.hasMore = true;
    pag.isLoading = false;
    feed.innerHTML = (!state.salonMessages[salonId] || state.salonMessages[salonId].length === 0) && typeof window.buildChatFeedSkeleton === 'function'
      ? window.buildChatFeedSkeleton()
      : '';

    try {
      const res = await authFetch(`/api/salons/${salonId}/messages?limit=20`);
      if (res.ok) {
        const data = await res.json();
        state.salonMessages[salonId] = data.messages || [];
        if (state.salonMessages[salonId].length > 200) {
          state.salonMessages[salonId] = state.salonMessages[salonId].slice(-200);
        }
        state.unreadSalonCounts[salonId] = 0;
        const loadedSalonMsgs = state.salonMessages[salonId] || [];
        if (loadedSalonMsgs.length > 0) {
          updateCachedSalonPreview(salonId, loadedSalonMsgs[loadedSalonMsgs.length - 1], { unreadCount: 0 });
        } else {
          updateCachedSalonPreview(salonId, null, { unreadCount: 0 });
        }
        renderCurrentActiveTabFeed();
        updateAllTabsBadges();
        const messages = state.salonMessages[salonId];

        if (messages.length === 0) {
          pag.hasMore = false;
          state.isInitialFeedLoading = false;
          feed.innerHTML = `
          <div style="padding: 2rem; text-align: center; color: var(--text-dim); font-size: 0.85rem;">
            Début du Salon Confidentiel <strong>${escapeHtml(formatSalonName(state.activeSalon ? state.activeSalon.name : ''))}</strong>.<br>
            Vos échanges dans ce Salon sont strictement privés et isolés.
          </div>
        `;
          return;
        }

        pag.oldestTimestamp = messages[0].timestamp;
        if (messages.length < 20) pag.hasMore = false;

        // Clear initial skeleton loader before rendering real Salon messages
        feed.innerHTML = '';

        let lastDateKey = null;
        messages.forEach(msg => {
          const dateKey = formatMessageDateGroup(msg.timestamp);
          if (dateKey && dateKey !== lastDateKey) {
            const sep = document.createElement('div');
            sep.className = 'chat-date-separator';
            sep.dataset.dateKey = dateKey;
            sep.innerHTML = `<span>${escapeHtml(dateKey)}</span>`;
            feed.appendChild(sep);
            lastDateKey = dateKey;
          }
          appendMessageToFeed(msg, false, false, false);
        });
        scrollToBottom(false);
        setTimeout(() => {
          scrollToBottom(false);
          state.isInitialFeedLoading = false;
        }, 500);
      }
    } catch (err) {
      console.error('[-] Error loading Salon history:', err);
      const staleSkel = feed ? feed.querySelector('.skeleton-chat-feed') : null;
      if (staleSkel) staleSkel.remove();
      state.isInitialFeedLoading = false;
    }
  }

  // Format timestamp for reader list (e.g. "Aujourd'hui à 14:20")
  function formatReaderTimestamp(dateStr) {
    if (!dateStr) return '';
    const date = safeParseDate(dateStr);
    const now = new Date();
    const time = date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    if (date.toDateString() === now.toDateString()) {
      return `Aujourd'hui à ${time}`;
    }
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) {
      return `Hier à ${time}`;
    }
    return `${date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} à ${time}`;
  }

  // Salon Message Readers Modal Handler
  window.showSalonMessageReaders = async function (salonId, messageId) {
    const targetSalonId = salonId || (state.activeSalon ? state.activeSalon.id : null);
    if (!targetSalonId || !messageId) return;

    showModal('modal-message-readers');
    const loadingEl = document.getElementById('readers-modal-loading');
    const emptyEl = document.getElementById('readers-modal-empty');
    const listEl = document.getElementById('readers-modal-list');
    const countLabel = document.getElementById('readers-modal-count-label');

    if (loadingEl) loadingEl.style.display = 'flex';
    if (emptyEl) emptyEl.style.display = 'none';
    if (listEl) listEl.innerHTML = '';
    if (countLabel) countLabel.textContent = 'Chargement des lectures...';

    try {
      const res = await authFetch(`/api/salons/${encodeURIComponent(targetSalonId)}/messages/${encodeURIComponent(messageId)}/readers`);
      if (loadingEl) loadingEl.style.display = 'none';

      if (!res.ok) {
        if (countLabel) countLabel.textContent = 'Erreur lors de la récupération';
        if (emptyEl) {
          emptyEl.textContent = 'Impossible de charger les détails de lecture.';
          emptyEl.style.display = 'block';
        }
        return;
      }

      const data = await res.json();
      const readers = (data && data.readers) ? data.readers : [];

      if (countLabel) {
        countLabel.textContent = readers.length === 1
          ? '1 membre a lu ce message'
          : `${readers.length} membre(s) ont lu ce message`;
      }

      if (readers.length === 0) {
        if (emptyEl) {
          emptyEl.textContent = "Aucun membre n'a encore lu ce message.";
          emptyEl.style.display = 'block';
        }
        return;
      }

      listEl.innerHTML = readers.map(r => {
        const name = escapeHtml(r.display_name || r.username || 'Membre');
        const timeFormatted = formatReaderTimestamp(r.read_at);
        const initial = (name.charAt(0) || 'M').toUpperCase();
        const roleText = r.role === 'admin' ? 'Administrateur' : `@${escapeHtml(r.username || '')}`;
        const avatarUrl = r.avatar_url || r.avatarUrl;
        const avatarMarkup = avatarUrl
          ? `<img src="${escapeHtml(avatarUrl)}" class="msg-read-avatar-img" alt="${name}" onerror="this.onerror=null; this.replaceWith('${initial}');">`
          : `<span>${initial}</span>`;

        return `
        <div class="reader-item">
          <div class="reader-avatar">
            ${avatarMarkup}
          </div>
          <div class="reader-info">
            <div class="reader-name">${name}</div>
            <div class="reader-sub">${roleText}</div>
          </div>
          <div class="reader-time">
            <svg width="13" height="9" viewBox="0 0 16 11" fill="none" stroke="#10b981" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M1.5 6L4.5 9L11.5 2"/>
              <path d="M5.5 6L8.5 9L15.5 2"/>
            </svg>
            <span>${timeFormatted}</span>
          </div>
        </div>
      `;
      }).join('');
    } catch (err) {
      console.error('[-] Error fetching salon message readers:', err);
      if (loadingEl) loadingEl.style.display = 'none';
      if (countLabel) countLabel.textContent = 'Erreur lors de la récupération';
      if (emptyEl) {
        emptyEl.textContent = 'Erreur de connexion.';
        emptyEl.style.display = 'block';
      }
    }
  };

  // Salon Info / Members Modal with Creator Controls (Rename, Remove Member, Block/Unblock, Add Members)
  async function openSalonInfoModal(salonId) {
    const modal = document.getElementById('salon-info-modal');
    const titleEl = document.getElementById('salon-info-title');
    const metaEl = document.getElementById('salon-info-meta');
    const listEl = document.getElementById('salon-info-members-list');
    const deleteBtn = document.getElementById('btn-delete-active-salon');
    const btnClose = document.getElementById('btn-close-salon-info-modal');

    const btnToggleEdit = document.getElementById('btn-toggle-edit-salon');
    const editSection = document.getElementById('salon-edit-section');
    const editNameInput = document.getElementById('salon-edit-name-input');
    const editDescInput = document.getElementById('salon-edit-desc-input');
    const btnCancelEdit = document.getElementById('btn-cancel-edit-salon');
    const btnSaveEdit = document.getElementById('btn-save-edit-salon');

    const addMembersSection = document.getElementById('salon-add-members-section');
    const btnToggleAdd = document.getElementById('btn-toggle-add-members');
    const addMembersPicker = document.getElementById('salon-add-members-picker');
    const availableContactsList = document.getElementById('salon-available-contacts-list');
    const btnCancelAdd = document.getElementById('btn-cancel-add-members');
    const btnConfirmAdd = document.getElementById('btn-confirm-add-members');

    if (btnClose) {
      btnClose.onclick = () => hideModal('salon-info-modal');
    }

    if (!modal) return;
    showModal('salon-info-modal');

    // Reset collapsible sections
    if (editSection) editSection.style.display = 'none';
    if (addMembersPicker) addMembersPicker.style.display = 'none';

    try {
      const [salonRes, membersRes] = await Promise.all([
        authFetch(`/api/salons`),
        authFetch(`/api/salons/${salonId}/members`)
      ]);

      if (salonRes.ok && membersRes.ok) {
        const salonData = await salonRes.json();
        const membersData = await membersRes.json();

        const salon = (salonData.salons || []).find(s => String(s.id) === String(salonId)) || state.activeSalon;
        const members = membersData.members || [];
        state.activeSalonMembers = members;

        const isCurrentUserCreator = salon && (
          String(salon.created_by) === String(state.user ? state.user.id : '') ||
          (state.user && state.user.role === 'superadmin')
        );
        const isCurrentUserAdmin = isCurrentUserCreator || (members && members.some(m => String(m.id) === String(state.user?.id) && (m.salon_role === 'admin' || m.salon_role === 'creator')));
        const isCreatorOrAdmin = isCurrentUserAdmin;

        if (titleEl && salon) titleEl.textContent = formatSalonName(salon.name);
        if (metaEl && salon) {
          metaEl.innerHTML = `
          <div style="font-size: 0.82rem; color: var(--text-dim); margin-bottom: 0.5rem;">
            ${escapeHtml(salon.description || 'Salon confidentiel')} • <strong>${members.length} participant(s)</strong>
          </div>
        `;
        }

        // Salon avatar UI
        const badgeEl = document.getElementById('salon-info-badge');
        const imgEl = document.getElementById('salon-info-avatar-img');
        const editOverlay = document.getElementById('salon-info-avatar-edit-overlay');
        const avatarActions = document.getElementById('salon-info-avatar-actions');
        const removePhotoBtn = document.getElementById('btn-remove-salon-photo');
        const triggerPhotoBtn = document.getElementById('btn-trigger-salon-photo');
        const fileInput = document.getElementById('input-salon-avatar-file');
        const avatarWrapper = document.getElementById('salon-info-avatar-wrapper');

        const updateSalonModalAvatar = (url) => {
          if (url) {
            if (imgEl) {
              imgEl.src = url;
              imgEl.style.display = 'block';
            }
            if (badgeEl) badgeEl.style.display = 'none';
            if (removePhotoBtn) removePhotoBtn.style.display = isCreatorOrAdmin ? 'inline' : 'none';
          } else {
            if (imgEl) {
              imgEl.src = '';
              imgEl.style.display = 'none';
            }
            if (badgeEl) badgeEl.style.display = 'flex';
            if (removePhotoBtn) removePhotoBtn.style.display = 'none';
          }
        };

        updateSalonModalAvatar(salon ? salon.avatar_url : null);

        if (editOverlay) editOverlay.style.display = isCreatorOrAdmin ? 'flex' : 'none';
        if (avatarActions) avatarActions.style.display = isCreatorOrAdmin ? 'flex' : 'none';

        if (isCreatorOrAdmin && fileInput) {
          if (avatarWrapper) {
            avatarWrapper.onclick = (e) => {
              if (e.target !== removePhotoBtn) fileInput.click();
            };
          }
          if (triggerPhotoBtn) {
            triggerPhotoBtn.onclick = () => fileInput.click();
          }

          fileInput.onchange = async (e) => {
            const file = e.target.files && e.target.files[0];
            if (!file) return;
            if (!file.type.startsWith('image/')) {
              alert('Veuillez sélectionner un fichier image valide (JPG, PNG ou WebP).');
              return;
            }

            // Client-side lightweight compression (320x320, WebP 85% ~25KB)
            const reader = new FileReader();
            reader.onload = function (evt) {
              const img = new Image();
              img.onload = function () {
                const maxDim = 320;
                let w = img.width;
                let h = img.height;
                const minSide = Math.min(w, h);
                const sx = (w - minSide) / 2;
                const sy = (h - minSide) / 2;

                const canvas = document.createElement('canvas');
                canvas.width = maxDim;
                canvas.height = maxDim;
                const ctx = canvas.getContext('2d');
                // Circular clipping for circular avatar badge
                ctx.beginPath();
                ctx.arc(maxDim / 2, maxDim / 2, maxDim / 2, 0, Math.PI * 2);
                ctx.closePath();
                ctx.clip();
                ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, maxDim, maxDim);

                canvas.toBlob(async (blob) => {
                  if (!blob) return;
                  try {
                    if (triggerPhotoBtn) triggerPhotoBtn.textContent = 'Téléversement...';
                    const formData = new FormData();
                    formData.append('avatar', blob, 'salon_avatar.webp');

                    const uploadRes = await authFetch(`/api/salons/${salonId}/avatar`, {
                      method: 'POST',
                      body: formData
                    });

                    if (uploadRes.ok) {
                      const uploadData = await uploadRes.json();
                      if (salon) salon.avatar_url = uploadData.avatarUrl;
                      if (state.activeSalon && String(state.activeSalon.id) === String(salonId)) {
                        state.activeSalon.avatar_url = uploadData.avatarUrl;
                      }
                      updateSalonModalAvatar(uploadData.avatarUrl);
                      selectSalon(salon);
                      loadSalons();
                      renderCurrentActiveTabFeed();
                      if (typeof showToast === 'function') showToast('Photo du Salon mise à jour avec succès');
                    } else {
                      const err = await uploadRes.json().catch(() => ({}));
                      alert(err.error || 'Erreur lors du téléversement de la photo.');
                    }
                  } catch (upErr) {
                    alert('Erreur lors du téléversement : ' + upErr.message);
                  } finally {
                    if (triggerPhotoBtn) triggerPhotoBtn.textContent = 'Changer la photo';
                    fileInput.value = '';
                  }
                }, 'image/webp', 0.85);
              };
              img.src = evt.target.result;
            };
            reader.readAsDataURL(file);
          };

          if (removePhotoBtn) {
            removePhotoBtn.onclick = async (e) => {
              e.stopPropagation();
              const ok = await window.showConfirmDialog({
                title: 'Supprimer la photo ?',
                message: 'Voulez-vous supprimer la photo de ce Salon ?',
                confirmText: 'Supprimer',
                danger: true
              });
              if (!ok) return;
              try {
                removePhotoBtn.textContent = 'Suppression...';
                const delRes = await authFetch(`/api/salons/${salonId}/avatar`, { method: 'DELETE' });
                if (delRes.ok) {
                  if (salon) salon.avatar_url = null;
                  if (state.activeSalon && String(state.activeSalon.id) === String(salonId)) {
                    state.activeSalon.avatar_url = null;
                  }
                  updateSalonModalAvatar(null);
                  selectSalon(salon);
                  loadSalons();
                  renderCurrentActiveTabFeed();
                  if (typeof showToast === 'function') showToast('Photo du Salon supprimée');
                }
              } catch (delErr) {
                alert('Erreur lors de la suppression : ' + delErr.message);
              } finally {
                removePhotoBtn.textContent = 'Supprimer';
              }
            };
          }
        }

        // Setup Edit Salon feature
        if (btnToggleEdit) {
          btnToggleEdit.style.display = isCreatorOrAdmin ? 'inline-flex' : 'none';
          btnToggleEdit.onclick = () => {
            if (!editSection) return;
            const isOpening = editSection.style.display === 'none';
            editSection.style.display = isOpening ? 'block' : 'none';
            if (isOpening && editNameInput) {
              editNameInput.value = (salon.name || '').replace(/^#+/, '');
              if (editDescInput) editDescInput.value = salon.description || '';
              editNameInput.focus();
            }
          };
        }

        if (btnCancelEdit && editSection) {
          btnCancelEdit.onclick = () => {
            editSection.style.display = 'none';
          };
        }

        if (btnSaveEdit) {
          btnSaveEdit.onclick = async () => {
            const newName = (editNameInput ? editNameInput.value.trim() : '');
            const newDesc = (editDescInput ? editDescInput.value.trim() : '');
            if (!newName) {
              alert('Le nom du Salon ne peut pas être vide.');
              return;
            }

            try {
              btnSaveEdit.disabled = true;
              const updateRes = await authFetch(`/api/salons/${salonId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: newName, description: newDesc })
              });

              if (updateRes.ok) {
                const updatedData = await updateRes.json();
                if (updatedData.salon && state.activeSalon && String(state.activeSalon.id) === String(salonId)) {
                  state.activeSalon.name = updatedData.salon.name;
                  state.activeSalon.description = updatedData.salon.description;
                  const nameEl = document.getElementById('active-contact-name');
                  if (nameEl) nameEl.textContent = formatSalonName(updatedData.salon.name);
                }
                await loadSalons();
                if (editSection) editSection.style.display = 'none';
                await openSalonInfoModal(salonId);
                if (typeof showToast === 'function') showToast('Salon mis à jour avec succès');
              } else {
                const errData = await updateRes.json().catch(() => ({}));
                alert(errData.error || 'Erreur lors de la modification du Salon.');
              }
            } catch (e) {
              console.error('[-] Error saving salon edit:', e);
              alert(e.message || 'Erreur lors de la modification du Salon.');
            } finally {
              btnSaveEdit.disabled = false;
            }
          };
        }

        // Setup Add Members Section
        if (addMembersSection) {
          addMembersSection.style.display = isCreatorOrAdmin ? 'block' : 'none';
        }

        if (btnToggleAdd && addMembersPicker) {
          btnToggleAdd.onclick = () => {
            const isOpening = addMembersPicker.style.display === 'none';
            addMembersPicker.style.display = isOpening ? 'block' : 'none';
            if (isOpening && availableContactsList) {
              const currentMemberIds = new Set(members.map(m => String(m.id)));
              const eligibleContacts = (state.contacts || []).filter(c => !currentMemberIds.has(String(c.id)));

              availableContactsList.innerHTML = '';
              if (eligibleContacts.length === 0) {
                availableContactsList.innerHTML = '<div style="font-size: 0.76rem; color: var(--text-dim); padding: 0.5rem; text-align: center;">Tous vos contacts sont déjà membres de ce Salon.</div>';
                if (btnConfirmAdd) btnConfirmAdd.style.display = 'none';
              } else {
                if (btnConfirmAdd) btnConfirmAdd.style.display = 'inline-block';
                eligibleContacts.forEach(c => {
                  const label = document.createElement('label');
                  label.className = 'salon-checklist-item';
                  label.style.display = 'flex';
                  label.style.alignItems = 'center';
                  label.style.gap = '8px';
                  label.style.padding = '4px 0';
                  label.style.cursor = 'pointer';

                  const initial = (c.display_name || c.username || '?').charAt(0).toUpperCase();
                  const cAvatar = c.avatar_url || c.avatarUrl;
                  const cAvatarHtml = cAvatar
                    ? `<img src="${escapeHtml(cAvatar)}" style="width: 100%; height: 100%; object-fit: cover; border-radius: 50%;" alt="${escapeHtml(c.display_name || c.username)}" onerror="this.style.display='none'; if (this.nextElementSibling) this.nextElementSibling.style.display='flex';"><span class="avatar-fallback" style="display:none;">${initial}</span>`
                    : `<span>${initial}</span>`;

                  label.innerHTML = `
                  <input type="checkbox" value="${c.id}" class="salon-add-contact-checkbox">
                  <div style="width: 24px; height: 24px; border-radius: 50%; background: rgba(0,168,132,0.2); display: flex; align-items: center; justify-content: center; font-size: 0.72rem; font-weight: 700; color: #10b981; overflow: hidden; flex-shrink: 0;">${cAvatarHtml}</div>
                  <span style="font-size: 0.8rem; color: var(--text-main); font-weight: 500;">${escapeHtml(c.display_name || c.username)}</span>
                  <span style="font-size: 0.72rem; color: var(--text-dim);">(@${escapeHtml(c.username)})</span>
                `;
                  availableContactsList.appendChild(label);
                });
              }
            }
          };
        }

        if (btnCancelAdd && addMembersPicker) {
          btnCancelAdd.onclick = () => {
            addMembersPicker.style.display = 'none';
          };
        }

        if (btnConfirmAdd) {
          btnConfirmAdd.onclick = async () => {
            const checkedBoxes = document.querySelectorAll('.salon-add-contact-checkbox:checked');
            const memberIds = Array.from(checkedBoxes).map(cb => cb.value);

            if (memberIds.length === 0) {
              alert('Veuillez sélectionner au moins un contact à ajouter.');
              return;
            }

            try {
              btnConfirmAdd.disabled = true;
              const addRes = await authFetch(`/api/salons/${salonId}/members/add`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ memberIds })
              });

              if (addRes.ok) {
                addMembersPicker.style.display = 'none';
                await openSalonInfoModal(salonId);
              } else {
                const errData = await addRes.json();
                alert(errData.error || 'Erreur lors de l\'ajout des participants.');
              }
            } catch (e) {
              alert('Erreur lors de l\'ajout des participants.');
            } finally {
              btnConfirmAdd.disabled = false;
            }
          };
        }

        // Delete Salon button (Creator only)
        if (deleteBtn) {
          deleteBtn.style.display = isCurrentUserCreator ? 'flex' : 'none';
          deleteBtn.onclick = async () => {
            const ok = await window.showConfirmDialog({
              title: 'Supprimer le Salon ?',
              message: `Êtes-vous sûr de vouloir supprimer définitivement le Salon "${formatSalonName(salon.name)}" ? Tous les messages seront effacés.`,
              confirmText: 'Supprimer',
              danger: true
            });
            if (ok) {
              try {
                const delRes = await authFetch(`/api/salons/${salonId}`, { method: 'DELETE' });
                if (delRes.ok) {
                  hideModal('salon-info-modal');
                  state.activeSalon = null;
                  localStorage.removeItem('digicom_active_salon');
                  closeMobileChat();
                  showEmptyFeed(true);
                  await loadSalons();
                }
              } catch (e) {
                alert('Erreur lors de la suppression du Salon.');
              }
            }
          };
        }

        // Leave Salon button (Non-creator members)
        const leaveBtn = document.getElementById('btn-leave-active-salon');
        if (leaveBtn) {
          leaveBtn.style.display = !isCurrentUserCreator ? 'flex' : 'none';
          leaveBtn.onclick = async () => {
            const ok = await window.showConfirmDialog({
              title: 'Quitter le Salon ?',
              message: `Êtes-vous sûr de vouloir quitter le Salon "${formatSalonName(salon.name)}" ?`,
              confirmText: 'Quitter',
              danger: true
            });
            if (ok) {
              try {
                leaveBtn.disabled = true;
                const res = await authFetch(`/api/salons/${salonId}/members/${state.user ? state.user.id : ''}`, { method: 'DELETE' });
                if (res.ok) {
                  hideModal('salon-info-modal');
                  state.activeSalon = null;
                  localStorage.removeItem('digicom_active_salon');
                  closeMobileChat();
                  showEmptyFeed(true);
                  await loadSalons();
                  if (typeof showToast === 'function') showToast('Vous avez quitté le Salon.');
                } else {
                  const errData = await res.json();
                  alert(errData.error || 'Erreur lors de la sortie du Salon.');
                }
              } catch (e) {
                alert('Erreur lors de la sortie du Salon.');
              } finally {
                leaveBtn.disabled = false;
              }
            }
          };
        }

        // Render participants list
        if (listEl) {
          listEl.innerHTML = '';
          if (members.length === 0) {
            listEl.innerHTML = '<div style="padding: 1rem; text-align: center; color: var(--text-dim); font-size: 0.82rem;">Aucun participant trouvé.</div>';
          } else {
            members.forEach(m => {
              const row = document.createElement('div');
              row.className = 'salon-member-row';
              const isTargetCreator = m.salon_role === 'creator' || String(m.id) === String(salon.created_by);
              const isTargetAdmin = m.salon_role === 'admin';
              const isBlocked = Boolean(m.is_blocked === 1 || m.is_blocked === true);
              const isOnline = state.onlineUserIds.includes(m.id);
              const initial = (m.display_name || m.username || '?').charAt(0).toUpperCase();

              // Role Badge
              // Role Badge (Clean text only, zero emoji)
              let roleBadgeHtml = '';
              if (isTargetCreator) {
                roleBadgeHtml = `<span class="salon-role-badge creator">Créateur</span>`;
              } else if (isTargetAdmin) {
                roleBadgeHtml = `<span class="salon-role-badge coadmin">Admin</span>`;
              } else {
                roleBadgeHtml = `<span class="salon-role-badge member">Membre</span>`;
              }

              // Creator actions for other members (Nommer Admin, Rétrograder, Bloquer, Retirer)
              let actionsHtml = '';
              if (isCurrentUserCreator && !isTargetCreator && String(m.id) !== String(state.user ? state.user.id : '')) {
                actionsHtml = `
                <div class="salon-member-actions-row">
                  ${isTargetAdmin ? `
                    <button type="button" class="btn-member-icon-action demote-admin-btn" data-action="demote" data-user-id="${m.id}" data-name="${escapeHtml(m.display_name || m.username)}" title="Rétrograder au rang de Membre" aria-label="Rétrograder">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                        <line x1="18" y1="12" x2="6" y2="12"></line>
                      </svg>
                    </button>
                  ` : `
                    <button type="button" class="btn-member-icon-action promote-admin-btn" data-action="promote" data-user-id="${m.id}" data-name="${escapeHtml(m.display_name || m.username)}" title="Nommer Administrateur délégué" aria-label="Nommer Admin">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>
                      </svg>
                    </button>
                  `}
                  ${isBlocked ? `
                    <button type="button" class="btn-member-icon-action unblock-btn" data-action="unblock" data-user-id="${m.id}" data-name="${escapeHtml(m.display_name || m.username)}" title="Débloquer ce participant" aria-label="Débloquer">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>
                        <polyline points="9 12 11 14 15 10"></polyline>
                      </svg>
                    </button>
                  ` : `
                    <button type="button" class="btn-member-icon-action block-btn" data-action="block" data-user-id="${m.id}" data-name="${escapeHtml(m.display_name || m.username)}" title="Bloquer ce participant dans le Salon" aria-label="Bloquer">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="10"></circle>
                        <line x1="4.93" y1="4.93" x2="19.07" y2="19.07"></line>
                      </svg>
                    </button>
                  `}
                  <button type="button" class="btn-member-icon-action remove-btn" data-action="remove" data-user-id="${m.id}" data-name="${escapeHtml(m.display_name || m.username)}" title="Retirer du Salon" aria-label="Retirer">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                      <polyline points="3 6 5 6 21 6"></polyline>
                      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                    </svg>
                  </button>
                </div>
              `;
              } else {
                actionsHtml = `
                <div style="display: flex; align-items: center; gap: 4px;">
                  ${isBlocked ? `<span class="salon-blocked-tag">Bloqué</span>` : ''}
                </div>
              `;
              }

              const isAlreadyContact = (state.contacts || []).some(c => String(c.id) === String(m.id));
              let addContactHtml = '';
              if (!isAlreadyContact && m.id !== (state.user ? state.user.id : '')) {
                addContactHtml = `
                <button type="button" class="btn-salon-add-contact" data-user-id="${m.id}" data-username="${escapeHtml(m.username)}" title="Ajouter à mes contacts directs">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                    <line x1="12" y1="5" x2="12" y2="19"></line>
                    <line x1="5" y1="12" x2="19" y2="12"></line>
                  </svg>
                  Ajouter
                </button>
              `;
              }

              const mAvatar = m.avatar_url || m.avatarUrl;
              const mAvatarHtml = mAvatar
                ? `<img src="${escapeHtml(mAvatar)}" style="width: 100%; height: 100%; object-fit: cover; border-radius: 50%;" alt="${escapeHtml(m.display_name || m.username)}" onerror="this.style.display='none'; if (this.nextElementSibling) this.nextElementSibling.style.display='flex';"><span class="avatar-fallback" style="display:none;">${initial}</span>`
                : `<span>${initial}</span>`;

              row.innerHTML = `
              <div style="display: flex; align-items: center; gap: 0.65rem; min-width: 0;">
                <div style="position: relative; width: 32px; height: 32px; border-radius: 50%; background: rgba(0,168,132,0.15); border: 1px solid rgba(0,168,132,0.3); display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 0.82rem; color: #10b981; flex-shrink: 0; overflow: hidden;">
                  ${mAvatarHtml}
                  <div class="micro-dot ${isOnline ? 'online' : ''}" style="width: 9px; height: 9px;"></div>
                </div>
                <div style="min-width: 0; overflow: hidden;">
                  <div style="display: flex; align-items: center; gap: 6px;">
                    <div style="font-size: 0.88rem; font-weight: 600; color: var(--text-main); text-overflow: ellipsis; overflow: hidden; white-space: nowrap;">${escapeHtml(m.display_name || m.username)}</div>
                    ${roleBadgeHtml}
                    ${(isBlocked && isCurrentUserCreator && !isTargetCreator) ? `<span class="salon-blocked-tag">Bloqué</span>` : ''}
                  </div>
                  <div style="font-size: 0.72rem; color: var(--text-dim);">@${escapeHtml(m.username)}</div>
                </div>
              </div>
              <div style="display: flex; align-items: center; gap: 6px;">
                ${addContactHtml}
                ${actionsHtml}
              </div>
            `;

              // Attach promote / demote listeners
              const btnPromote = row.querySelector('[data-action="promote"]');
              if (btnPromote) {
                btnPromote.onclick = async () => {
                  const targetName = btnPromote.getAttribute('data-name');
                  const targetId = btnPromote.getAttribute('data-user-id');
                  const ok = await window.showConfirmDialog({
                    title: 'Nommer Administrateur délégué ?',
                    message: `Nommer "${targetName}" Administrateur délégué de ce salon ?\n\nIl aura accès aux Tâches, Décisions, Annonces et à la Caisse pour vous assister.`,
                    confirmText: 'Nommer Admin',
                    danger: false
                  });
                  if (ok) {
                    try {
                      const res = await authFetch(`/api/salons/${salonId}/members/${targetId}/role`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ role: 'admin' })
                      });
                      const data = await res.json();
                      if (data.error) {
                        if (typeof showToast === 'function') showToast(data.error);
                        else alert(data.error);
                      } else {
                        if (typeof showToast === 'function') showToast(`${targetName} est maintenant Administrateur délégué`);
                        await openSalonInfoModal(salonId);
                      }
                    } catch (e) {
                      alert('Erreur lors de la nomination de l\'administrateur.');
                    }
                  }
                };
              }

              const btnDemote = row.querySelector('[data-action="demote"]');
              if (btnDemote) {
                btnDemote.onclick = async () => {
                  const targetName = btnDemote.getAttribute('data-name');
                  const targetId = btnDemote.getAttribute('data-user-id');
                  const ok = await window.showConfirmDialog({
                    title: 'Rétrograder le membre ?',
                    message: `Rétrograder "${targetName}" au rang de simple participant ?`,
                    confirmText: 'Rétrograder',
                    danger: true
                  });
                  if (ok) {
                    try {
                      const res = await authFetch(`/api/salons/${salonId}/members/${targetId}/role`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ role: 'member' })
                      });
                      const data = await res.json();
                      if (data.error) {
                        if (typeof showToast === 'function') showToast(data.error);
                        else alert(data.error);
                      } else {
                        if (typeof showToast === 'function') showToast(`${targetName} est redevenu simple membre`);
                        await openSalonInfoModal(salonId);
                      }
                    } catch (e) {
                      alert('Erreur lors de la rétrogradation.');
                    }
                  }
                };
              }

              // Attach salon add contact listener
              const addBtn = row.querySelector('.btn-salon-add-contact');
              if (addBtn) {
                addBtn.onclick = async (ev) => {
                  ev.stopPropagation();
                  const uId = addBtn.getAttribute('data-user-id');
                  try {
                    addBtn.disabled = true;
                    const reqRes = await authFetch('/api/contacts/request', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ targetUserId: uId })
                    });
                    const reqData = await reqRes.json();
                    if (reqRes.ok) {
                      if (reqData.autoAccepted) {
                        await loadContacts();
                        addBtn.outerHTML = '<span class="exact-status-pill" style="color: #10b981;">Ami</span>';
                      } else {
                        addBtn.outerHTML = '<span class="exact-status-pill" style="color: #f59e0b;">Envoyé</span>';
                      }
                    } else {
                      alert(reqData.error || 'Erreur');
                      addBtn.disabled = false;
                    }
                  } catch (e) {
                    addBtn.disabled = false;
                  }
                };
              }

              // Attach action listeners
              const btnBlock = row.querySelector('[data-action="block"]');
              if (btnBlock) {
                btnBlock.onclick = async () => {
                  const targetName = btnBlock.getAttribute('data-name');
                  const targetId = btnBlock.getAttribute('data-user-id');
                  const ok = await window.showConfirmDialog({
                    title: 'Bloquer ce membre ?',
                    message: `Bloquer "${targetName}" ? Il ne pourra plus envoyer de messages dans ce Salon.`,
                    confirmText: 'Bloquer',
                    danger: true
                  });
                  if (ok) {
                    try {
                      const blkRes = await authFetch(`/api/salons/${salonId}/members/${targetId}/block`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ blocked: true })
                      });
                      if (blkRes.ok) {
                        await openSalonInfoModal(salonId);
                      }
                    } catch (e) {
                      alert('Erreur lors du blocage du membre.');
                    }
                  }
                };
              }

              const btnUnblock = row.querySelector('[data-action="unblock"]');
              if (btnUnblock) {
                btnUnblock.onclick = async () => {
                  const targetId = btnUnblock.getAttribute('data-user-id');
                  try {
                    const blkRes = await authFetch(`/api/salons/${salonId}/members/${targetId}/block`, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ blocked: false })
                    });
                    if (blkRes.ok) {
                      await openSalonInfoModal(salonId);
                    }
                  } catch (e) {
                    alert('Erreur lors du déblocage du membre.');
                  }
                };
              }

              const btnRemove = row.querySelector('[data-action="remove"]');
              if (btnRemove) {
                btnRemove.onclick = async () => {
                  const targetName = btnRemove.getAttribute('data-name');
                  const targetId = btnRemove.getAttribute('data-user-id');
                  const ok = await window.showConfirmDialog({
                    title: 'Retirer du Salon ?',
                    message: `Retirer définitivement "${targetName}" de ce Salon ?`,
                    confirmText: 'Retirer',
                    danger: true
                  });
                  if (ok) {
                    try {
                      const remRes = await authFetch(`/api/salons/${salonId}/members/${targetId}`, {
                        method: 'DELETE'
                      });
                      if (remRes.ok) {
                        await openSalonInfoModal(salonId);
                      }
                    } catch (e) {
                      alert('Erreur lors du retrait du participant.');
                    }
                  }
                };
              }

              listEl.appendChild(row);
            });
          }
        }
      }
    } catch (e) {
      console.error('[-] Error opening Salon info modal:', e);
    }
  }

  // Attach listener to active contact header avatar/name to open Salon info or 1-on-1 Shared Files modal
  const activeContactHeaderUser = document.getElementById('active-contact-info');
  if (activeContactHeaderUser) {
    activeContactHeaderUser.style.cursor = 'pointer';
    activeContactHeaderUser.addEventListener('click', () => {
      if (state.activeSalon) {
        openSalonInfoModal(state.activeSalon.id);
      } else if (state.activeContact) {
        openDirectFilesModal();
      }
    });
  }

  // ==========================================
  // COLLABORATIVE SALON EXTENSIONS
  // ==========================================



  // 2. Salon Files Drawer
  async function openSalonFilesDrawer() {
    if (!state.activeSalon) return;
    const drawerOverlay = document.getElementById('salon-files-drawer-overlay');
    const filesList = document.getElementById('salon-files-list');
    if (drawerOverlay) drawerOverlay.style.display = 'flex';
    if (filesList) filesList.innerHTML = typeof window.buildFilesListSkeleton === 'function' ? window.buildFilesListSkeleton(5) : '';

    try {
      const res = await authFetch(`/api/salons/${state.activeSalon.id}/files`);
      if (res.ok) {
        const data = await res.json();
        window.currentSalonFiles = data.files || [];
        renderSalonFilesList('all');
      }
    } catch (e) {
      if (filesList) filesList.innerHTML = '<div class="drawer-empty-state">Erreur lors de la récupération des fichiers</div>';
    }
  }

  function closeSalonFilesDrawer() {
    const drawerOverlay = document.getElementById('salon-files-drawer-overlay');
    if (drawerOverlay) drawerOverlay.style.display = 'none';
  }

  function renderSalonFilesList(filterTab = 'all') {
    const filesList = document.getElementById('salon-files-list');
    if (!filesList) return;
    const files = window.currentSalonFiles || [];
    if (files.length === 0) {
      filesList.innerHTML = '<div class="drawer-empty-state">Aucun fichier partagé dans ce salon</div>';
      return;
    }

    const filtered = files.filter(f => {
      if (f.media_type === 'sticker' || f.file_type === 'sticker') return false;
      if (filterTab === 'all') return true;
      const fType = (f.file_type || '').toLowerCase();
      const mType = (f.media_type || '').toLowerCase();
      const fName = (f.file_name || f.file_url || '').toLowerCase();
      if (filterTab === 'image') return mType === 'image' || fType.startsWith('image') || /\.(jpg|jpeg|png|webp|gif|svg)(\?|$)/i.test(fName);
      if (filterTab === 'video') return mType === 'video' || fType.startsWith('video') || /\.(mp4|webm|mov|mkv)(\?|$)/i.test(fName);
      if (filterTab === 'audio') return mType === 'audio' || mType === 'voice' || fType.startsWith('audio') || /\.(mp3|wav|ogg|m4a|weba|aac)(\?|$)/i.test(fName);
      if (filterTab === 'doc') {
        return mType === 'doc' || mType === 'file' ||
          fType.includes('pdf') || fType.includes('word') || fType.includes('document') || fType.includes('sheet') || fType.includes('excel') || fType.includes('zip') || fType.includes('text') ||
          /\.(pdf|doc|docx|xls|xlsx|ppt|pptx|txt|csv|zip|rar|7z)(\?|$)/i.test(fName);
      }
      return true;
    });

    if (filtered.length === 0) {
      filesList.innerHTML = `<div class="drawer-empty-state">Aucun fichier dans la catégorie "${filterTab}"</div>`;
      return;
    }

    filesList.innerHTML = filtered.map(f => {
      const fname = f.file_name || f.content || 'Fichier';
      const fsize = f.file_size ? (Math.round(f.file_size / 1024) + ' Ko') : '';
      const dateStr = new Date(f.timestamp).toLocaleDateString('fr-FR');
      const safeFileUrlJs = escapeHtml(f.file_url).replace(/'/g, "\\'");
      const safeFileNameJs = escapeHtml(fname).replace(/'/g, "\\'");
      return `
      <div class="drawer-file-card">
        <div class="drawer-file-info" style="cursor:pointer;" onclick="if(window.DigiComAndroid&&window.DigiComAndroid.hasNativeDocumentOpener&&window.DigiComAndroid.hasNativeDocumentOpener()){window.triggerNativeAndroidDocOpen('${safeFileUrlJs}','${safeFileNameJs}',null,null);}else if(window.openNativeDocumentSheet){window.openNativeDocumentSheet('${safeFileUrlJs}','${safeFileNameJs}','${escapeHtml(fsize)}',event);}">
          <div class="drawer-file-name" title="${escapeHtml(fname)}">${escapeHtml(fname)}</div>
          <div class="drawer-file-meta">${escapeHtml(f.sender_name)} • ${dateStr} ${fsize ? '• ' + fsize : ''}</div>
        </div>
        <a href="${escapeHtml(f.file_url)}" download="${escapeHtml(fname)}" onclick="if(window.triggerNativeDownload){window.triggerNativeDownload('${safeFileUrlJs}','${safeFileNameJs}',event);return false;}" class="btn-lightbox-download" style="padding:6px 10px; font-size:0.75rem; border-radius:6px; background:rgba(16,185,129,0.15); border:1px solid rgba(16,185,129,0.3); color:#10b981; text-decoration:none; display:inline-flex; align-items:center; gap:4px;">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
            <polyline points="7 10 12 15 17 10"></polyline>
            <line x1="12" y1="15" x2="12" y2="3"></line>
          </svg>
          Télécharger
        </a>
      </div>
    `;
    }).join('');
  }

  // 4. Polls Handling
  async function loadAndRenderPollCard(pollId) {
    const container = document.getElementById(`poll-container-${pollId}`);
    if (!container) return;

    try {
      const res = await authFetch(`/api/polls/${pollId}`);
      if (res.ok) {
        const data = await res.json();
        if (data.poll) {
          renderPollCard(container, data.poll);
        }
      }
    } catch (e) {
      container.innerHTML = '<div style="font-size:0.8rem; color:rgba(255,255,255,0.5);">Impossible de charger le sondage</div>';
    }
  }

  function renderPollCard(container, poll) {
    if (!container || !poll) return;
    const currentUserId = state.user ? String(state.user.id || '') : '';
    const votes = poll.votes || [];
    const totalVotes = votes.length;

    const myVote = votes.find(v => String(v.user_id) === currentUserId);
    const myVotedOptionIndex = myVote ? parseInt(myVote.option_index, 10) : -1;

    const options = poll.options || [];
    const optionVotes = options.map((_, idx) => votes.filter(v => parseInt(v.option_index, 10) === idx).length);

    const optionsHtml = options.map((opt, idx) => {
      const voteCount = optionVotes[idx] || 0;
      const percent = totalVotes > 0 ? Math.round((voteCount / totalVotes) * 100) : 0;
      const isMyChoice = myVotedOptionIndex === idx;

      return `
      <div class="poll-option-row">
        <button type="button" class="poll-option-btn ${isMyChoice ? 'voted' : ''}" onclick="window.submitPollVote('${poll.id}', ${idx})">
          <span>${escapeHtml(opt)}</span>
          <span style="font-size:0.75rem; font-weight:700;">${percent}% (${voteCount})</span>
        </button>
        <div class="poll-bar-container">
          <div class="poll-bar-fill" style="width: ${percent}%;"></div>
        </div>
      </div>
    `;
    }).join('');

    container.innerHTML = `
    <div class="poll-card">
      <div class="poll-question">${escapeHtml(poll.question)}</div>
      <div style="display:flex; flex-direction:column; gap:8px;">
        ${optionsHtml}
      </div>
      <div class="poll-meta-text">${totalVotes} vote${totalVotes > 1 ? 's' : ''} au total</div>
    </div>
  `;
  }

  window.submitPollVote = async function (pollId, optionIndex) {
    try {
      const res = await authFetch(`/api/polls/${pollId}/vote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ optionIndex })
      });
      const data = await res.json();
      if (data.success && data.poll) {
        const container = document.getElementById(`poll-container-${pollId}`);
        if (container) renderPollCard(container, data.poll);
      }
    } catch (e) {
      console.error('[-] Error submitting poll vote:', e);
    }
  };

  // Global Window Exports for Collaborative Salon Helpers
  window.openSalonFilesDrawer = openSalonFilesDrawer;
  window.closeSalonFilesDrawer = closeSalonFilesDrawer;
  window.openCreatePollModal = function () {
    const modal = document.getElementById('modal-create-poll');
    if (modal) modal.style.display = 'flex';
  };
  window.closeCreatePollModal = function () {
    const modal = document.getElementById('modal-create-poll');
    if (modal) modal.style.display = 'none';
  };
  window.toggleChatMoreMenu = function (e) {
    if (e) e.stopPropagation();
    const dropdown = document.getElementById('chat-more-dropdown-menu');
    if (!dropdown) return;
    const isShown = dropdown.style.display === 'flex';
    dropdown.style.display = isShown ? 'none' : 'flex';
    if (typeof window.closeSidebarMoreMenu === 'function') window.closeSidebarMoreMenu();
  };

  window.closeChatMoreMenu = function () {
    const dropdown = document.getElementById('chat-more-dropdown-menu');
    if (dropdown) dropdown.style.display = 'none';
  };

  window.toggleSidebarMoreMenu = function (e) {
    if (e) e.stopPropagation();
    const dropdown = document.getElementById('sidebar-more-dropdown-menu');
    if (!dropdown) return;
    const isShown = dropdown.style.display === 'flex';
    dropdown.style.display = isShown ? 'none' : 'flex';
    if (typeof window.closeChatMoreMenu === 'function') window.closeChatMoreMenu();
  };

  window.closeSidebarMoreMenu = function () {
    const dropdown = document.getElementById('sidebar-more-dropdown-menu');
    if (dropdown) dropdown.style.display = 'none';
  };

  const sidebarPushPrivacy = document.getElementById('sidebar-menu-item-push-privacy');
  if (sidebarPushPrivacy) {
    sidebarPushPrivacy.addEventListener('click', () => {
      if (typeof window.openPushPrivacyModal === 'function') window.openPushPrivacyModal();
      if (typeof window.closeSidebarMoreMenu === 'function') window.closeSidebarMoreMenu();
    });
  }

  const sidebarSetPin = document.getElementById('sidebar-menu-item-set-pin');
  if (sidebarSetPin) {
    sidebarSetPin.addEventListener('click', () => {
      if (typeof window.openSetPinModal === 'function') window.openSetPinModal();
      if (typeof window.closeSidebarMoreMenu === 'function') window.closeSidebarMoreMenu();
    });
  }

  document.addEventListener('click', (e) => {
    const chatDropdown = document.getElementById('chat-more-dropdown-menu');
    const chatBtn = document.getElementById('btn-chat-more-menu');
    if (chatDropdown && chatDropdown.style.display === 'flex') {
      if (chatBtn && chatBtn.contains(e.target)) return;
      if (!chatDropdown.contains(e.target)) {
        chatDropdown.style.display = 'none';
      }
    }

    const sidebarDropdown = document.getElementById('sidebar-more-dropdown-menu');
    const sidebarBtn = document.getElementById('btn-sidebar-more-menu');
    if (sidebarDropdown && sidebarDropdown.style.display === 'flex') {
      if (sidebarBtn && sidebarBtn.contains(e.target)) return;
      if (!sidebarDropdown.contains(e.target)) {
        sidebarDropdown.style.display = 'none';
      }
    }
  });

  // ==========================================
  // FEATURE INFO EXPLANATORY POPUP (ZERO EMOJIS, CLEAN GLASSMORPHISM)
  // ==========================================
  window.FEATURE_EXPLANATIONS = {

    files: {
      title: "Documents & Fichiers du salon",
      badge: "Salon • Médias partagés",
      desc: "Ouvre le panneau latéral des documents partagés dans le groupe. Vous y retrouvez facilement toutes les photos, vidéos, enregistrements vocaux et fichiers PDF échangés au fil du temps.",
      action: () => {
        if (typeof window.openSalonFilesDrawer === 'function') window.openSalonFilesDrawer();
      }
    },
    members: {
      title: "Participants du salon",
      badge: "Salon • Gestion des membres",
      desc: "Affiche la liste complète des membres du salon avec leur présence en direct (en ligne ou hors-ligne), et permet aux administrateurs de gérer les rôles, permissions et invitations.",
      action: () => {
        if (typeof window.openSalonInfoModal === 'function' && window.state && window.state.activeSalon) {
          window.openSalonInfoModal(window.state.activeSalon.id);
        }
      }
    },
    superadmin: {
      title: "Panneau d'administration",
      badge: "Serveur • Supervision",
      desc: "Console réservée aux administrateurs pour piloter l'ensemble de la plateforme : gestion des comptes utilisateurs, demandes de réinitialisation de mot de passe et diffusion d'annonces générales.",
      action: () => {
        const superBtn = document.getElementById('menu-item-superadmin');
        if (superBtn) superBtn.click();
      }
    },
    refresh: {
      title: "Actualiser la discussion",
      badge: "Outil • Synchronisation",
      desc: "Recharge immédiatement la conversation active et rétablit la synchronisation avec le serveur. Pratique si vous observez un léger retard ou après une coupure de réseau.",
      action: () => {
        if (typeof window.refreshActiveChat === 'function') window.refreshActiveChat();
      }
    },
    'salon-tasks': {
      title: "Tâches du salon",
      badge: "Salon • Productivité",
      desc: "Tableau de tâches collaboratif propre au salon. Permet de créer des fiches de travail, d'assigner des responsables parmi les membres, de définir des dates limites et de suivre l'avancement.",
      action: () => {
        if (typeof window.openSalonTasksModal === 'function' && window.state && window.state.activeSalon) {
          window.openSalonTasksModal(window.state.activeSalon.id);
        }
      }
    },
    'salon-broadcast': {
      title: "Mode Annonces",
      badge: "Salon • Canal officiel",
      desc: "Bascule temporairement le salon en canal de diffusion unilatéral : seuls les administrateurs peuvent écrire, évitant ainsi que les messages essentiels ne soient noyés par d'autres échanges.",
      action: () => {
        if (typeof window.toggleSalonBroadcastMode === 'function' && window.state && window.state.activeSalon) {
          window.toggleSalonBroadcastMode(window.state.activeSalon.id);
        }
      }
    },
    'salon-search': {
      title: "Recherche & Filtres du salon",
      badge: "Salon • Recherche ciblée",
      desc: "Outil de recherche approfondie dans l'historique du salon avec filtres par mots-clés, expéditeur ou date pour retrouver instantanément une note ou un détail important.",
      action: () => {
        if (typeof window.openSalonSearchModal === 'function' && window.state && window.state.activeSalon) {
          window.openSalonSearchModal(window.state.activeSalon.id);
        }
      }
    },
    'salon-decisions': {
      title: "Registre des Décisions",
      badge: "Salon • Gouvernance",
      desc: "Espace officiel pour consigner les décisions validées par le groupe. Idéal pour garder une trace formelle et partagée de ce qui a été approuvé en réunion.",
      action: () => {
        if (typeof window.openSalonDecisionsModal === 'function' && window.state && window.state.activeSalon) {
          window.openSalonDecisionsModal(window.state.activeSalon.id);
        }
      }
    },
    'salon-caisse': {
      title: "Caisse & Cotisations",
      badge: "Salon • Trésorerie",
      desc: "Registre comptable commun du salon. Permet de suivre les cotisations versées par chacun, d'enregistrer les dépenses effectuées et de consulter le solde disponible en temps réel.",
      action: () => {
        if (typeof window.openSalonCaisseModal === 'function' && window.state && window.state.activeSalon) {
          window.openSalonCaisseModal(window.state.activeSalon.id);
        }
      }
    },
    'direct-contract': {
      title: "Micro-Contrat",
      badge: "Discussion privée • Accord",
      desc: "Permet de formaliser un engagement clair entre vous deux (prêt, prestation, livraison ou promesse d'achat) avec des termes précis acceptés par les deux parties.",
      action: () => {
        if (typeof window.openDirectContractModal === 'function') window.openDirectContractModal();
      }
    },
    'direct-deadlines': {
      title: "Échéances & Agenda",
      badge: "Discussion privée • Rappels",
      desc: "Fixez des rendez-vous, des livrables ou des dates butoirs partagées directement dans votre discussion, avec rappels pour que chacun garde ses engagements en vue.",
      action: () => {
        if (typeof window.openDirectDeadlinesModal === 'function') window.openDirectDeadlinesModal();
      }
    },
    'direct-privacy': {
      title: "Épingles & Masquage",
      badge: "Discussion privée • Sécurité",
      desc: "Accédez rapidement aux messages épinglés cruciaux de la conversation ou activez le masquage discret pour protéger vos échanges confidentiels des regards alentour.",
      action: () => {
        if (typeof window.openDirectPrivacyModal === 'function') window.openDirectPrivacyModal();
      }
    },
    'direct-payments': {
      title: "Règlements & Créances",
      badge: "Discussion privée • Finances",
      desc: "Suivez les petites sommes d'argent dues ou partagées entre vous deux : montants enregistrés, remboursements partiels ou totaux et solde récapitulatif.",
      action: () => {
        if (typeof window.openDirectPaymentsModal === 'function') window.openDirectPaymentsModal();
      }
    },
    'direct-files': {
      title: "Documents & Médias",
      badge: "Discussion privée • Galerie",
      desc: "Retrouvez commodément au même endroit tous les fichiers, images, enregistrements audio et documents PDF échangés au sein de cette discussion privée.",
      action: () => {
        if (typeof window.openDirectFilesModal === 'function') window.openDirectFilesModal();
      }
    },
    profile: {
      title: "Mon Profil & Photo",
      badge: "Compte • Identité",
      desc: "Personnalisez votre identité sur DigiCom : mettez à jour votre photo d'avatar, modifiez votre pseudo affiché auprès de vos contacts et vérifiez vos informations personnelles.",
      action: () => {
        if (typeof window.openUserProfileModal === 'function') window.openUserProfileModal();
      }
    },
    contacts: {
      title: "Connexions & Contacts",
      badge: "Social • Carnet d'adresses",
      desc: "Gérez votre réseau et vos relations : scannez un code QR de connexion, envoyez des demandes d'ajout et validez les invitations reçues.",
      action: () => {
        const btn = document.getElementById('sidebar-menu-item-contacts');
        if (btn) btn.click();
      }
    },
    'admin-manage': {
      title: "Gestion des membres",
      badge: "Administration • Modération",
      desc: "Outil réservé aux administrateurs pour superviser les inscriptions, valider les comptes en attente et attribuer les rôles aux utilisateurs.",
      action: () => {
        const btn = document.getElementById('sidebar-menu-item-admin-manage');
        if (btn) btn.click();
      }
    },
    wallpaper: {
      title: "Fond d'écran du chat",
      badge: "Personnalisation • Visuel",
      desc: "Personnalisez l'arrière-plan de vos conversations avec des teintes et textures soignées pour un rendu visuel adapté à vos goûts.",
      action: () => {
        if (typeof window.openWallpaperModal === 'function') window.openWallpaperModal();
      }
    },
    'push-privacy': {
      title: "Confidentialité des notifications",
      badge: "Sécurité • Écran verrouillé",
      desc: "Activez le masquage automatique du texte et de l'expéditeur dans les alertes Web Push pour garantir votre totale confidentialité lorsque l'écran de votre téléphone est visible.",
      action: () => {
        if (typeof window.openPushPrivacyModal === 'function') window.openPushPrivacyModal();
      }
    },
    'set-pin': {
      title: "Code PIN de secours",
      badge: "Sécurité • Clé d'accès",
      desc: "Définissez un code PIN secret pour déverrouiller rapidement l'accès à votre application ou réinitialiser votre session en toute sécurité en cas d'oubli.",
      action: () => {
        if (typeof window.openSetPinModal === 'function') window.openSetPinModal();
      }
    },
    logout: {
      title: "Déconnexion sécurisée",
      badge: "Session • Fermeture",
      desc: "Ferme votre session active en vidant les clés et caches temporaires sur cet appareil afin de protéger vos discussions lorsque vous quittez l'application.",
      action: () => {
        const btn = document.getElementById('btn-logout');
        if (btn) btn.click();
      }
    }
  };

  window.openFeatureInfoPopup = function (key) {
    const info = window.FEATURE_EXPLANATIONS && window.FEATURE_EXPLANATIONS[key];
    if (!info) return;

    const modal = document.getElementById('feature-info-modal');
    const titleEl = document.getElementById('feature-info-title');
    const badgeEl = document.getElementById('feature-info-badge');
    const descEl = document.getElementById('feature-info-desc');
    const launchBtn = document.getElementById('btn-feature-info-launch');

    if (titleEl) titleEl.textContent = info.title;
    if (badgeEl) badgeEl.textContent = info.badge;
    if (descEl) descEl.textContent = info.desc;

    if (launchBtn) {
      launchBtn.onclick = () => {
        window.closeFeatureInfoPopup();
        if (typeof window.closeChatMoreMenu === 'function') window.closeChatMoreMenu();
        if (typeof window.closeSidebarMoreMenu === 'function') window.closeSidebarMoreMenu();
        if (typeof info.action === 'function') {
          setTimeout(() => info.action(), 80);
        }
      };
    }

    if (modal) {
      modal.style.display = 'flex';
    }
  };

  window.closeFeatureInfoPopup = function () {
    const modal = document.getElementById('feature-info-modal');
    if (modal) modal.style.display = 'none';
  };

  // Global click delegation for (i) info buttons (capture phase to stop parent button action)
  document.addEventListener('click', (e) => {
    const infoBtn = e.target.closest && e.target.closest('.btn-item-info');
    if (infoBtn) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      const key = infoBtn.getAttribute('data-info-key');
      if (key) window.openFeatureInfoPopup(key);
      return false;
    }

    // Dismiss feature info modal when clicking backdrop
    const modal = document.getElementById('feature-info-modal');
    if (modal && modal.style.display === 'flex') {
      if (e.target === modal) {
        window.closeFeatureInfoPopup();
      }
    }
  }, true);

  // Close button & Dismiss button listeners
  const initFeatureInfoEvents = function () {
    const btnClose = document.getElementById('btn-close-feature-info');
    if (btnClose) btnClose.onclick = () => window.closeFeatureInfoPopup();

    const btnDismiss = document.getElementById('btn-feature-info-dismiss');
    if (btnDismiss) btnDismiss.onclick = () => window.closeFeatureInfoPopup();
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initFeatureInfoEvents);
  } else {
    initFeatureInfoEvents();
  }

  // Escape key to close feature info modal
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const modal = document.getElementById('feature-info-modal');
      if (modal && modal.style.display === 'flex') {
        window.closeFeatureInfoPopup();
      }
    }
  });



  const btnSalonFiles = document.getElementById('btn-toggle-salon-files');
  if (btnSalonFiles) {
    btnSalonFiles.onclick = openSalonFilesDrawer;
    btnSalonFiles.ontouchend = (e) => { e.preventDefault(); openSalonFilesDrawer(); };
  }

  const btnCloseSalonFiles = document.getElementById('btn-close-salon-files');
  if (btnCloseSalonFiles) {
    btnCloseSalonFiles.onclick = closeSalonFilesDrawer;
    btnCloseSalonFiles.ontouchend = (e) => { e.preventDefault(); closeSalonFilesDrawer(); };
  }

  const drawerOverlay = document.getElementById('salon-files-drawer-overlay');
  if (drawerOverlay) {
    drawerOverlay.addEventListener('click', (e) => {
      if (e.target === drawerOverlay) closeSalonFilesDrawer();
    });
  }

  document.querySelectorAll('.drawer-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.drawer-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      renderSalonFilesList(tab.dataset.tab);
    });
  });

  const btnCreatePoll = document.getElementById('btn-create-poll');
  const modalCreatePoll = document.getElementById('modal-create-poll');
  const btnClosePollModal = document.getElementById('btn-close-poll-modal');
  const btnAddPollOption = document.getElementById('btn-add-poll-option');
  const formCreatePoll = document.getElementById('form-create-poll');

  if (btnCreatePoll) {
    btnCreatePoll.onclick = window.openCreatePollModal;
    btnCreatePoll.ontouchend = (e) => { e.preventDefault(); window.openCreatePollModal(); };
  }

  if (btnClosePollModal) {
    btnClosePollModal.onclick = window.closeCreatePollModal;
    btnClosePollModal.ontouchend = (e) => { e.preventDefault(); window.closeCreatePollModal(); };
  }

  if (btnAddPollOption) {
    btnAddPollOption.addEventListener('click', () => {
      const container = document.getElementById('poll-options-container');
      if (!container) return;
      const count = container.querySelectorAll('.poll-option-input').length + 1;
      if (count > 6) return alert('Maximum 6 options');
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'poll-option-input';
      input.placeholder = `Option ${count}`;
      input.required = true;
      input.autocomplete = 'off';
      container.appendChild(input);
    });
  }

  if (formCreatePoll) {
    formCreatePoll.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.activeSalon) return;
      const questionInput = document.getElementById('poll-question-input');
      const optionInputs = document.querySelectorAll('.poll-option-input');
      const question = questionInput ? questionInput.value.trim() : '';
      const options = Array.from(optionInputs).map(i => i.value.trim()).filter(Boolean);

      if (!question || options.length < 2) {
        return alert('La question et au moins 2 options sont requises.');
      }

      try {
        const res = await authFetch(`/api/salons/${state.activeSalon.id}/polls/create`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ question, options })
        });
        const data = await res.json();
        if (data.success) {
          if (modalCreatePoll) modalCreatePoll.style.display = 'none';
          if (questionInput) questionInput.value = '';
          optionInputs.forEach((i, idx) => {
            if (idx < 2) i.value = '';
            else i.remove();
          });
        }
      } catch (err) {
        alert('Erreur lors de la création du sondage.');
      }
    });
  }

  // Universal Message Pinning Helpers (Discussions, Salons & Support SOS - Limit 5 Pinned Messages with Anti-Disappearance)
  state.pinnedMessages = [];
  state.pinnedCurrentIndex = 0;

  window.pinCurrentChatMessage = async function (messageId, action = 'pin') {
    let channelType = 'private';
    let targetId = null;

    if (state.activeTab === 'salons' && state.activeSalon) {
      channelType = 'salon';
      targetId = state.activeSalon.id;
    } else if (state.activeTab === 'support') {
      channelType = 'support';
      targetId = state.activeSupportSession || (state.user ? state.user.id : null);
    } else if (state.activeContact) {
      channelType = 'private';
      targetId = state.activeContact.id;
    }

    if (!channelType || !targetId) return;

    try {
      const res = await authFetch('/api/chat/pin-message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelType, targetId, messageId, action })
      });
      const data = await res.json();
      if (data.success) {
        updatePinnedMessageBanner(channelType, targetId, data.pinnedMessages);
        if (typeof showToast === 'function') {
          if (action === 'unpin') {
            showToast('Message dépinglé');
          } else {
            showToast('Message épinglé (jusqu\'à 5 par discussion)');
          }
        }
        // If the pinned list modal is open, re-render it
        const modal = document.getElementById('modal-pinned-messages-list');
        if (modal && modal.style.display !== 'none' && typeof window.openPinnedMessagesListModal === 'function') {
          window.openPinnedMessagesListModal();
        }
      } else if (data.error) {
        if (typeof showToast === 'function') {
          showToast(data.error);
        } else {
          alert(data.error);
        }
      }
    } catch (e) {
      console.error('[-] Error pinning message:', e);
    }
  };

  window.loadPinnedMessageForActiveChat = async function () {
    let channelType = 'private';
    let targetId = null;

    if (state.activeTab === 'salons' && state.activeSalon) {
      channelType = 'salon';
      targetId = state.activeSalon.id;
    } else if (state.activeTab === 'support') {
      channelType = 'support';
      targetId = state.activeSupportSession || (state.user ? state.user.id : null);
    } else if (state.activeContact) {
      channelType = 'private';
      targetId = state.activeContact.id;
    }

    const banner = document.getElementById('salon-pinned-banner');
    if (!banner || !channelType || !targetId) {
      if (banner) banner.style.display = 'none';
      return;
    }

    try {
      const res = await authFetch(`/api/chat/pinned-messages?channelType=${channelType}&targetId=${targetId}`);
      const data = await res.json();
      updatePinnedMessageBanner(channelType, targetId, data.pinnedMessages || []);
    } catch (e) {
      if (banner) banner.style.display = 'none';
    }
  };

  window.jumpToPinnedMessage = async function (messageId) {
    if (!messageId) return;
    const targetId = String(messageId).trim();

    // 1. Close overlay modals immediately so they don't block viewport or trigger resize interrupts
    if (typeof window.closeModal === 'function') {
      window.closeModal('modal-pinned-messages-list');
      window.closeModal('modal-salon-search');
    }

    const findElement = () => {
      try {
        return document.getElementById(targetId) ||
          document.querySelector(`[data-msg-id="${CSS.escape(targetId)}"]`) ||
          document.querySelector(`.message-row[data-msg-id="${CSS.escape(targetId)}"]`);
      } catch (e) {
        return document.getElementById(targetId);
      }
    };

    const flashBubble = (el) => {
      if (!el) return;
      const bubble = el.querySelector('.msg-bubble') || el;
      setTimeout(() => {
        bubble.classList.remove('whatsapp-flash-highlight');
        el.classList.remove('whatsapp-flash-highlight');
        void bubble.offsetWidth; // Force reflow
        bubble.classList.add('whatsapp-flash-highlight');
        el.classList.add('whatsapp-flash-highlight');

        setTimeout(() => {
          bubble.classList.remove('whatsapp-flash-highlight');
          el.classList.remove('whatsapp-flash-highlight');
        }, 2500);
      }, 100);
    };

    const smoothScrollToElement = (el) => {
      if (!el) return;
      const feed = document.getElementById('messages-feed');
      if (feed) {
        const targetScrollTop = el.offsetTop - (feed.clientHeight / 2) + (el.clientHeight / 2);
        feed.scrollTo({ top: Math.max(0, targetScrollTop), behavior: 'smooth' });
      }
      requestAnimationFrame(() => {
        el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
        flashBubble(el);
      });
    };

    // Step A: Instant check in existing DOM (0ms)
    let msgEl = findElement();
    if (msgEl) {
      smoothScrollToElement(msgEl);
      return;
    }

    // Step B: Instant Server Context Teleport (1 single roundtrip of ~20 contextual messages)
    try {
      const res = await authFetch(`/api/messages/${encodeURIComponent(targetId)}/context`);
      if (res.ok) {
        const context = await res.json();
        if (context && Array.isArray(context.messages) && context.messages.length > 0) {
          const feed = document.getElementById('messages-feed');
          if (feed) {
            feed.innerHTML = '';
            const targetKey = (context.channelType === 'salon'
              ? ((state.activeSalon && state.activeSalon.id) || context.targetId)
              : ((state.activeContact && state.activeContact.id) || context.targetId));

            if (context.channelType === 'private') {
              state.directMessages[targetKey] = context.messages;
              if (!state.feedPagination) state.feedPagination = {};
              state.feedPagination[targetKey] = {
                hasMore: true,
                isLoading: false,
                oldestTimestamp: context.messages[0].timestamp
              };
            } else if (context.channelType === 'salon') {
              state.salonMessages[targetKey] = context.messages;
              if (!state.salonPagination) state.salonPagination = {};
              state.salonPagination[targetKey] = {
                hasMore: true,
                isLoading: false,
                oldestTimestamp: context.messages[0].timestamp
              };
            }

            let lastDateKey = null;
            context.messages.forEach(msg => {
              const dateKey = formatMessageDateGroup(msg.timestamp);
              if (dateKey && dateKey !== lastDateKey) {
                const sep = document.createElement('div');
                sep.className = 'chat-date-separator';
                sep.dataset.dateKey = dateKey;
                sep.innerHTML = `<span>${escapeHtml(dateKey)}</span>`;
                feed.appendChild(sep);
                lastDateKey = dateKey;
              }
              appendMessageToFeed(msg, false, false, false);
            });

            msgEl = findElement();
            if (msgEl) {
              const feedEl = document.getElementById('messages-feed');
              if (feedEl) {
                const targetScrollTop = msgEl.offsetTop - (feedEl.clientHeight / 2) + (msgEl.clientHeight / 2);
                feedEl.scrollTop = Math.max(0, targetScrollTop);
              }
              msgEl.scrollIntoView({ behavior: 'auto', block: 'center', inline: 'nearest' });
              flashBubble(msgEl);
              return;
            }
          }
        }
      }
    } catch (err) {
      console.warn('[-] Context teleport failed, falling back to local/batch search:', err);
    }

    // Step C: Fallback progressive batch loader if offline or context missed
    if (!msgEl) {
      let attempts = 0;
      while (!findElement() && attempts < 10) {
        attempts++;
        let loadedMore = false;
        if (state.activeTab === 'salons' && state.activeSalon) {
          if (typeof loadSalonHistory === 'function') {
            const pag = state.salonPagination && state.salonPagination[state.activeSalon.id];
            if (pag && !pag.hasMore) break;
            if (pag) pag.lastLoadTime = 0;
            await loadSalonHistory(state.activeSalon.id, true);
            loadedMore = true;
          }
        } else if (state.activeContact) {
          if (typeof loadDirectHistory === 'function') {
            const pag = state.feedPagination && state.feedPagination[state.activeContact.id];
            if (pag && !pag.hasMore) break;
            if (pag) pag.lastLoadTime = 0;
            await loadDirectHistory(state.activeContact.id, true);
            loadedMore = true;
          }
        } else {
          break;
        }
        if (!loadedMore) break;
        msgEl = findElement();
        if (msgEl) break;
        await new Promise(r => setTimeout(r, 60));
      }
    }

    msgEl = findElement();
    if (msgEl) {
      smoothScrollToElement(msgEl);
    }
  };

  window.unpinSpecificMessage = function (messageId) {
    if (!messageId) return;
    window.pinCurrentChatMessage(messageId, 'unpin');
  };

  window.openPinnedMessagesListModal = function () {
    const modal = document.getElementById('modal-pinned-messages-list');
    const titleEl = document.getElementById('modal-pinned-title');
    const container = document.getElementById('pinned-messages-list-container');
    if (!modal || !container) return;

    const msgs = state.pinnedMessages || [];
    if (titleEl) {
      titleEl.textContent = `Messages Épinglés (${msgs.length}/5)`;
    }

    if (msgs.length === 0) {
      container.innerHTML = `
      <div style="text-align:center; padding: 2.5rem 1rem; color: #94a3b8;">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="margin-bottom: 0.75rem; opacity: 0.6;"><line x1="12" y1="17" x2="12" y2="22"></line><path d="M5 17h14l-1.5-6H6.5L5 17z"></path><path d="M9 11V4a3 3 0 0 1 6 0v7"></path></svg>
        <p style="margin: 0; font-size: 0.9rem;">Aucun message épinglé pour le moment.</p>
      </div>
    `;
    } else {
      container.innerHTML = msgs.map((msg, idx) => {
        let preview = getCleanMessageDisplayText(msg.content);

        let dateStr = '';
        if (msg.timestamp) {
          try {
            const d = new Date(msg.timestamp);
            dateStr = d.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
          } catch (e) { }
        }

        const isActive = idx === state.pinnedCurrentIndex;
        const targetId = msg.message_id || msg.id;

        return `
        <div class="pinned-msg-item-card ${isActive ? 'active-pinned-card' : ''}">
          <div class="pinned-msg-item-header">
            <div class="pinned-msg-item-author">
              <span class="pinned-msg-num-tag">#${idx + 1}</span>
              <span class="pinned-msg-time">${dateStr}</span>
            </div>
            <div class="pinned-msg-item-actions">
              <button type="button" class="pinned-btn-jump" onclick="window.jumpToPinnedMessage('${targetId}')" title="Voir dans le chat">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="7" y1="17" x2="17" y2="7"></line><polyline points="7 7 17 7 17 17"></polyline></svg>
                <span>Voir</span>
              </button>
              <button type="button" class="pinned-btn-unpin" onclick="window.unpinSpecificMessage('${targetId}')" title="Dépingler ce message">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
              </button>
            </div>
          </div>
          <div class="pinned-msg-item-preview" onclick="window.jumpToPinnedMessage('${targetId}')">${escapeHtml(preview)}</div>
        </div>
      `;
      }).join('');
    }

    if (typeof window.openModal === 'function') {
      window.openModal('modal-pinned-messages-list');
    }
  };

  window.updatePinnedMessageBanner = function (channelType, targetId, pinnedMessages = []) {
    const banner = document.getElementById('salon-pinned-banner');
    const bannerText = document.getElementById('pinned-banner-text');
    const badgeEl = document.getElementById('pinned-banner-badge');
    const btnNext = document.getElementById('btn-next-pinned');
    const btnList = document.getElementById('btn-list-pinned');
    const btnUnpin = document.getElementById('btn-unpin-message');
    if (!banner) return;

    const msgs = Array.isArray(pinnedMessages) ? pinnedMessages : (pinnedMessages ? [pinnedMessages] : []);
    state.pinnedMessages = msgs;

    if (msgs.length === 0) {
      banner.style.display = 'none';
      state.pinnedCurrentIndex = 0;
      return;
    }

    banner.style.display = 'flex';

    if (state.pinnedCurrentIndex >= msgs.length) {
      state.pinnedCurrentIndex = 0;
    }

    const currentMsg = msgs[state.pinnedCurrentIndex];
    const activeMsgId = currentMsg.message_id || currentMsg.id;

    // Clean text preview (NO SENDER NAME, WhatsApp style)
    let rawText = currentMsg.content || '';
    try {
      const parsed = JSON.parse(rawText);
      if (parsed.text) rawText = parsed.text;
      else if (parsed.fileName) rawText = `📎 ${parsed.fileName}`;
      else if (parsed.type === 'voice') rawText = '🎤 Note vocale';
      else if (parsed.type === 'image') rawText = '🖼️ Photo';
      else if (parsed.type === 'video') rawText = '🎥 Vidéo';
      else if (parsed.type === 'sticker') rawText = parsed.name ? `🎨 Sticker · ${parsed.name}` : '🎨 Sticker';
    } catch (e) { }

    if (rawText.length > 55) {
      rawText = rawText.substring(0, 55) + '...';
    }

    // Pure WhatsApp layout: only message content text, no author name
    if (bannerText) {
      bannerText.innerHTML = `<span>${escapeHtml(rawText)}</span>`;
    }

    // Clicking anywhere on the banner jumps instantly to the currently displayed pinned message
    const handleBannerJump = (e) => {
      if (e.target.closest('.pinned-banner-badge') ||
        e.target.closest('.pinned-banner-btn-icon') ||
        e.target.closest('.pinned-banner-close')) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();

      // Dismiss soft keyboard immediately if active so viewport doesn't shift
      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }

      window.jumpToPinnedMessage(activeMsgId);
    };

    banner.onclick = handleBannerJump;
    banner.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        handleBannerJump(e);
      }
    };

    // Counter badge (e.g. 1/5)
    if (badgeEl) {
      badgeEl.style.display = 'inline-flex';
      badgeEl.textContent = `${state.pinnedCurrentIndex + 1}/${msgs.length}`;
      badgeEl.onclick = (e) => {
        e.stopPropagation();
        window.openPinnedMessagesListModal();
      };
    }

    // SVG Next Chevron Button
    if (btnNext) {
      if (msgs.length > 1) {
        btnNext.style.display = 'inline-flex';
        btnNext.onclick = (e) => {
          e.stopPropagation();
          state.pinnedCurrentIndex = (state.pinnedCurrentIndex + 1) % msgs.length;
          window.updatePinnedMessageBanner(channelType, targetId, msgs);
          const nextMsg = msgs[state.pinnedCurrentIndex];
          if (nextMsg) {
            window.jumpToPinnedMessage(nextMsg.message_id || nextMsg.id);
          }
        };
      } else {
        btnNext.style.display = 'none';
      }
    }

    // SVG List / Drawer Button
    if (btnList) {
      btnList.onclick = (e) => {
        e.stopPropagation();
        window.openPinnedMessagesListModal();
      };
    }

    // Close/Unpin button
    if (btnUnpin) {
      btnUnpin.style.display = 'inline-flex';
      btnUnpin.onclick = (e) => {
        e.stopPropagation();
        window.pinCurrentChatMessage(activeMsgId, 'unpin');
      };
    }
  };

  /* ==========================================================================
     6 Collaborative Salon Modules (Tâches, Fils, Annonces, Recherche, Décisions, Caisse)
     ========================================================================== */

  window.salonModulesState = {
    tasks: [],
    decisions: [],
    finances: null,
    activeThreadParentId: null,
    activeFilter: 'all'
  };

  function initSalonModulesBar() {
    const bar = document.getElementById('salon-modules-bar');
    if (!bar) return;

    const tabTasks = document.getElementById('tab-salon-tasks');
    if (tabTasks) {
      tabTasks.addEventListener('click', () => {
        if (state.activeSalon) openSalonTasksModal(state.activeSalon.id);
      });
    }

    const tabThreads = document.getElementById('tab-salon-threads');
    if (tabThreads) {
      tabThreads.addEventListener('click', () => {
        if (state.activeSalon) {
          if (typeof showToast === 'function') showToast('Cliquez sur "Discuter en fil" sous un message du salon.');
          else alert('Cliquez sur "Discuter en fil" sous un message du salon.');
        }
      });
    }

    const tabBroadcast = document.getElementById('tab-salon-broadcast');
    if (tabBroadcast) {
      tabBroadcast.addEventListener('click', () => {
        if (state.activeSalon) toggleSalonBroadcastMode(state.activeSalon.id);
      });
    }

    const tabSearch = document.getElementById('tab-salon-search');
    if (tabSearch) {
      tabSearch.addEventListener('click', () => {
        if (state.activeSalon) openSalonSearchModal(state.activeSalon.id);
      });
    }

    const tabDecisions = document.getElementById('tab-salon-decisions');
    if (tabDecisions) {
      tabDecisions.addEventListener('click', () => {
        if (state.activeSalon) openSalonDecisionsModal(state.activeSalon.id);
      });
    }

    const tabCaisse = document.getElementById('tab-salon-caisse');
    if (tabCaisse) {
      tabCaisse.addEventListener('click', () => {
        if (state.activeSalon) openSalonCaisseModal(state.activeSalon.id);
      });
    }
  }

  // 1. Tâches (Tasks & Kanban)
  async function openSalonTasksModal(salonId) {
    if (typeof window.openModal === 'function') window.openModal('modal-salon-tasks');
    else {
      const m = document.getElementById('modal-salon-tasks');
      if (m) m.style.display = 'flex';
    }
    populateSalonMembersDropdown('task-select-assigned');
    try {
      const res = await authFetch(`/api/salons/${salonId}/tasks`);
      const data = await res.json();
      window.salonModulesState.tasks = data.tasks || [];
      renderKanbanBoard(window.salonModulesState.tasks);
    } catch (err) {
      console.error('[-] Error fetching salon tasks:', err);
    }
  }

  function renderKanbanBoard(tasks) {
    const todoList = document.getElementById('list-kanban-todo');
    const inProgressList = document.getElementById('list-kanban-in_progress');
    const doneList = document.getElementById('list-kanban-done');
    if (!todoList || !inProgressList || !doneList) return;

    const todo = tasks.filter(t => t.status === 'todo');
    const inProgress = tasks.filter(t => t.status === 'in_progress');
    const done = tasks.filter(t => t.status === 'done');

    document.getElementById('count-kanban-todo').textContent = todo.length;
    document.getElementById('count-kanban-in_progress').textContent = inProgress.length;
    document.getElementById('count-kanban-done').textContent = done.length;

    const isAdmin = isCurrentActiveSalonAdmin();
    const currentUserId = state.user ? String(state.user.id) : '';

    const renderCards = (items, currentStatus) => {
      if (items.length === 0) return '<div style="font-size:0.75rem; color:var(--text-muted); text-align:center; padding:1rem;">Aucune tâche</div>';
      return items.map(t => {
        const canDelete = isAdmin || (t.created_by && String(t.created_by) === currentUserId);
        const canMove = isAdmin || !t.assigned_to || String(t.assigned_to) === currentUserId || (t.created_by && String(t.created_by) === currentUserId);
        return `
      <div class="kanban-card">
        <span class="kanban-card-title">${escapeHtml(t.title)}</span>
        ${t.description ? `<span style="font-size:0.78rem; color:var(--text-muted);">${escapeHtml(t.description)}</span>` : ''}
        <div class="kanban-card-meta">
          <span>${t.assigned_name ? `Assigné: ${escapeHtml(t.assigned_name)}` : 'Non assigné'}</span>
          ${t.due_date ? `<span>Échéance: ${new Date(t.due_date).toLocaleDateString()}</span>` : ''}
        </div>
        <div class="kanban-card-actions">
          ${canMove && currentStatus !== 'todo' ? `<button type="button" class="btn-kanban-move btn-move-todo" onclick="moveSalonTask('${t.id}', 'todo')">À faire</button>` : ''}
          ${canMove && currentStatus !== 'in_progress' ? `<button type="button" class="btn-kanban-move btn-move-in_progress" onclick="moveSalonTask('${t.id}', 'in_progress')">En cours</button>` : ''}
          ${canMove && currentStatus !== 'done' ? `<button type="button" class="btn-kanban-move btn-move-done" onclick="moveSalonTask('${t.id}', 'done')">Terminé</button>` : ''}
          ${canDelete ? `<button type="button" class="btn-kanban-move" style="color:#f43f5e;" onclick="deleteSalonTask('${t.id}')">Supprimer</button>` : ''}
        </div>
      </div>
    `;
      }).join('');
    };

    todoList.innerHTML = renderCards(todo, 'todo');
    inProgressList.innerHTML = renderCards(inProgress, 'in_progress');
    doneList.innerHTML = renderCards(done, 'done');
  }

  window.moveSalonTask = async function (taskId, newStatus) {
    if (!state.activeSalon) return;
    try {
      const res = await authFetch(`/api/salons/${state.activeSalon.id}/tasks/${taskId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus })
      });
      const data = await res.json();
      if (data.error) {
        if (typeof showToast === 'function') showToast(data.error);
        return;
      }
      if (data.tasks) {
        window.salonModulesState.tasks = data.tasks;
        renderKanbanBoard(data.tasks);
      }
    } catch (err) {
      console.error('[-] Error moving task:', err);
    }
  };

  window.deleteSalonTask = async function (taskId) {
    if (!state.activeSalon) return;
    try {
      const res = await authFetch(`/api/salons/${state.activeSalon.id}/tasks/${taskId}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.error) {
        if (typeof showToast === 'function') showToast(data.error);
        return;
      }
      if (data.tasks) {
        window.salonModulesState.tasks = data.tasks;
        renderKanbanBoard(data.tasks);
      }
    } catch (err) {
      console.error('[-] Error deleting task:', err);
    }
  };

  // 2. Fils (Threads)
  window.closeDrawer = function (drawerId) {
    const drawer = document.getElementById(drawerId);
    if (drawer) drawer.style.display = 'none';
  };

  window.openSalonThreadDrawer = async function (messageId, parentText, senderName) {
    window.salonModulesState.activeThreadParentId = messageId;
    const drawer = document.getElementById('drawer-salon-threads');
    if (drawer) {
      drawer.style.display = 'flex';
      if (!drawer._backdropBound) {
        drawer._backdropBound = true;
        drawer.addEventListener('click', (e) => {
          if (e.target === drawer) window.closeDrawer('drawer-salon-threads');
        });
      }
    }

    const parentCard = document.getElementById('thread-parent-message');
    if (parentCard) {
      parentCard.innerHTML = `
      <div style="font-size:0.75rem; font-weight:700; color:var(--emerald-light); margin-bottom:2px;">${escapeHtml(senderName || 'Membre')}</div>
      <div style="font-size:0.85rem; color:var(--text-main);">${escapeHtml(parentText || 'Message')}</div>
    `;
    }

    try {
      const res = await authFetch(`/api/salons/${state.activeSalon.id}/threads/${messageId}`);
      const data = await res.json();
      renderThreadReplies(data.messages || []);
    } catch (err) {
      console.error('[-] Error loading thread messages:', err);
    }
  };

  function renderThreadReplies(messages) {
    const feed = document.getElementById('thread-replies-feed');
    if (!feed) return;
    if (messages.length === 0) {
      feed.innerHTML = '<div style="text-align:center; color:var(--text-muted); font-size:0.8rem; padding:2rem;">Aucune réponse dans ce fil pour le moment.</div>';
      return;
    }
    feed.innerHTML = messages.map(m => `
    <div class="thread-reply-card">
      <div style="display:flex; justify-content:space-between; font-size:0.74rem; margin-bottom:2px;">
        <span style="font-weight:700; color:var(--text-main);">${escapeHtml(m.sender_name)}</span>
        <span style="color:var(--text-muted);">${new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
      </div>
      <div style="font-size:0.84rem; color:var(--text-main);">${escapeHtml(m.content)}</div>
    </div>
  `).join('');
  }

  function updateSalonBroadcastComposerState(isBroadcastOnly, isUserAdmin) {
    const composer = document.getElementById('chat-input-area');
    const lockedBanner = document.getElementById('broadcast-locked-banner');

    if (isBroadcastOnly && !isUserAdmin) {
      if (composer) composer.style.display = 'none';
      if (lockedBanner) lockedBanner.style.display = 'flex';
    } else {
      if (lockedBanner) lockedBanner.style.display = 'none';
      if (composer && state.activeSalon) composer.style.display = 'block';
    }
  }

  // 3. Annonces (Broadcast Mode Toggle)
  async function toggleSalonBroadcastMode(salonId) {
    if (!state.activeSalon) return;
    const currentBroadcast = Boolean(state.activeSalon.broadcast_only);
    const newBroadcast = !currentBroadcast;
    const confirmMsg = newBroadcast
      ? 'Activer le mode Annonces ? Seuls les administrateurs pourront publier dans ce salon.'
      : 'Désactiver le mode Annonces ? Tous les membres pourront à nouveau publier.';

    const ok = await window.showConfirmDialog({
      title: newBroadcast ? 'Activer le mode Annonces ?' : 'Désactiver le mode Annonces ?',
      message: confirmMsg,
      confirmText: newBroadcast ? 'Activer' : 'Désactiver',
      danger: false
    });
    if (!ok) return;

    try {
      const res = await authFetch(`/api/salons/${salonId}/broadcast`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ broadcastOnly: newBroadcast })
      });
      const data = await res.json();
      if (data.error) {
        if (typeof showToast === 'function') showToast(data.error);
        else alert(data.error);
      } else {
        state.activeSalon.broadcast_only = data.broadcastOnly ? 1 : 0;
        const isSalonAdmin = isCurrentActiveSalonAdmin();
        updateSalonBroadcastComposerState(Boolean(data.broadcastOnly), isSalonAdmin);
        if (typeof showToast === 'function') showToast(data.broadcastOnly ? 'Mode Annonces activé' : 'Mode Annonces désactivé');
      }
    } catch (err) {
      console.error('[-] Error toggling broadcast mode:', err);
    }
  }

  function isCurrentActiveSalonAdmin() {
    if (!state.user || !state.activeSalon) return false;

    // 1. Is user creator of the salon?
    if (state.activeSalon.created_by && String(state.activeSalon.created_by) === String(state.user.id)) {
      return true;
    }

    // 2. Is user global admin or superadmin?
    if (state.user.role === 'superadmin' || state.user.role === 'admin') {
      return true;
    }

    // 3. Does activeSalon carry my_role?
    if (state.activeSalon.my_role === 'admin' || state.activeSalon.my_role === 'creator') {
      return true;
    }

    // 4. Is user an admin in salon_members list?
    if (state.activeSalonMembers && Array.isArray(state.activeSalonMembers)) {
      const me = state.activeSalonMembers.find(m => String(m.id) === String(state.user.id));
      if (me && (me.role === 'admin' || me.salon_role === 'admin' || me.role === 'creator' || me.salon_role === 'creator')) {
        return true;
      }
    }

    return false;
  }

  function populateDecisionMembersPicker() {
    const container = document.getElementById('decision-members-chips');
    if (!container) return;

    if (!state.activeSalonMembers || state.activeSalonMembers.length === 0) {
      container.innerHTML = '<span style="color:var(--text-muted); font-size:0.75rem;">Aucun membre dans le salon</span>';
      return;
    }

    container.innerHTML = state.activeSalonMembers.map(m => {
      const name = escapeHtml(m.display_name || m.username);
      return `
      <div class="member-select-chip" data-user-id="${m.id}" onclick="this.classList.toggle('selected')">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="chip-check-icon">
          <polyline points="20 6 9 17 4 12"></polyline>
        </svg>
        <span>${name}</span>
      </div>
    `;
    }).join('');
  }

  // 5. Décisions (Decision Log)
  async function openSalonDecisionsModal(salonId) {
    if (typeof window.openModal === 'function') window.openModal('modal-salon-decisions');
    else {
      const m = document.getElementById('modal-salon-decisions');
      if (m) m.style.display = 'flex';
    }

    // Hide form by default immediately
    const decisionForm = document.getElementById('form-create-salon-decision');
    if (decisionForm) decisionForm.style.display = 'none';

    // Ensure active salon members are loaded
    try {
      if (!state.activeSalonMembers || state.activeSalonMembers.length === 0) {
        const memRes = await authFetch(`/api/salons/${salonId}/members`);
        if (memRes.ok) {
          const memData = await memRes.json();
          state.activeSalonMembers = memData.members || [];
        }
      }
    } catch (e) { }

    populateDecisionMembersPicker();
    const monthFilter = document.getElementById('decision-filter-month');
    const yearFilter = document.getElementById('decision-filter-year');
    if (monthFilter) monthFilter.value = '';
    if (yearFilter) yearFilter.value = '';

    // Check admin status strictly
    const isUserAdmin = isCurrentActiveSalonAdmin();
    if (decisionForm) {
      if (isUserAdmin) {
        decisionForm.classList.add('active-admin-form');
        decisionForm.style.display = 'flex';
      } else {
        decisionForm.classList.remove('active-admin-form');
        decisionForm.style.display = 'none';
      }
    }

    try {
      const res = await authFetch(`/api/salons/${salonId}/decisions`);
      const data = await res.json();
      window.salonModulesState.decisions = data.decisions || [];
      renderDecisions(window.salonModulesState.decisions);
    } catch (err) {
      console.error('[-] Error fetching decisions:', err);
    }
  }

  function applyDecisionFilters() {
    const month = document.getElementById('decision-filter-month')?.value || '';
    const year = document.getElementById('decision-filter-year')?.value || '';
    const allDecisions = window.salonModulesState.decisions || [];

    let filtered = allDecisions.filter(d => {
      if (!d.created_at) return true;
      const dateObj = new Date(d.created_at);
      if (isNaN(dateObj.getTime())) return true;

      if (year && String(dateObj.getFullYear()) !== String(year)) return false;
      if (month) {
        const mStr = String(dateObj.getMonth() + 1).padStart(2, '0');
        if (mStr !== month) return false;
      }
      return true;
    });

    renderDecisions(filtered);
  }

  async function deleteSalonDecision(decisionId) {
    if (!state.activeSalon) return;
    const ok = await window.showConfirmDialog({
      title: 'Supprimer la décision ?',
      message: 'Voulez-vous vraiment supprimer cette décision du registre ?',
      confirmText: 'Supprimer',
      danger: true
    });
    if (!ok) return;

    try {
      const res = await authFetch(`/api/salons/${state.activeSalon.id}/decisions/${decisionId}`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (data.decisions) {
        window.salonModulesState.decisions = data.decisions;
        applyDecisionFilters();
        if (typeof showToast === 'function') showToast('Décision supprimée du registre');
      }
    } catch (err) {
      console.error('[-] Error deleting decision:', err);
    }
  }

  function renderDecisions(decisions) {
    const container = document.getElementById('list-salon-decisions');
    if (!container) return;
    if (!Array.isArray(decisions) || decisions.length === 0) {
      container.innerHTML = '<div style="text-align:center; color:var(--text-muted); font-size:0.8rem; padding:2rem;">Aucune décision actée pour ce filtre.</div>';
      return;
    }

    const isUserAdmin = isCurrentActiveSalonAdmin();

    container.innerHTML = decisions.map(d => `
    <div class="decision-card">
      <div class="decision-header">
        <span class="decision-title">${escapeHtml(d.title)}</span>
        <span class="decision-badge-verified">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
          Décision Validée
        </span>
      </div>
      ${d.description ? `<div class="decision-desc">${escapeHtml(d.description)}</div>` : ''}
      <div class="decision-meta">
        <span>${d.responsible_name ? `Responsable: ${escapeHtml(d.responsible_name)}` : 'Équipe entière'}</span>
        <span>Acté le ${new Date(d.created_at).toLocaleDateString()}</span>
      </div>
      ${isUserAdmin ? `
        <div style="margin-top: 0.4rem; text-align: right;">
          <button type="button" class="btn-delete-decision" onclick="deleteSalonDecision('${d.id}')">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
            <span>Supprimer</span>
          </button>
        </div>
      ` : ''}
    </div>
  `).join('');
  }

  // 6. Caisse (Finances & Mobile Money Ledger)
  async function openSalonCaisseModal(salonId) {
    if (typeof window.openModal === 'function') window.openModal('modal-salon-caisse');
    else {
      const m = document.getElementById('modal-salon-caisse');
      if (m) m.style.display = 'flex';
    }

    // Hide form and target edit box by default immediately
    const txForm = document.getElementById('form-create-salon-transaction');
    const btnEditTarget = document.getElementById('btn-edit-caisse-target');
    const targetEditBox = document.getElementById('caisse-target-edit-box');
    if (txForm) {
      txForm.classList.remove('active-admin-form');
      txForm.style.display = 'none';
    }
    if (btnEditTarget) btnEditTarget.style.display = 'none';
    if (targetEditBox) targetEditBox.style.display = 'none';

    // Ensure active salon members are loaded
    try {
      if (!state.activeSalonMembers || state.activeSalonMembers.length === 0) {
        const memRes = await authFetch(`/api/salons/${salonId}/members`);
        if (memRes.ok) {
          const memData = await memRes.json();
          state.activeSalonMembers = memData.members || [];
        }
      }
    } catch (e) { }

    populateSalonMembersDropdown('tx-select-member');

    // Check admin status strictly
    const isUserAdmin = isCurrentActiveSalonAdmin();
    if (txForm) {
      if (isUserAdmin) {
        txForm.classList.add('active-admin-form');
        txForm.style.display = 'flex';
      } else {
        txForm.classList.remove('active-admin-form');
        txForm.style.display = 'none';
      }
    }
    if (btnEditTarget) {
      btnEditTarget.style.display = isUserAdmin ? 'inline-flex' : 'none';
    }

    try {
      const res = await authFetch(`/api/salons/${salonId}/finances`);
      const data = await res.json();
      window.salonModulesState.finances = data.finances;
      renderCaisse(data.finances);
    } catch (err) {
      console.error('[-] Error fetching finances:', err);
    }
  }

  function renderCaisse(finances) {
    if (!finances) return;
    const balance = finances.balance || 0;
    const contributions = finances.total_contributions || 0;
    const expenses = finances.total_expenses || 0;
    const target = finances.target_amount || 0;
    const isUserAdmin = isCurrentActiveSalonAdmin();

    document.getElementById('caisse-stat-balance').textContent = balance.toLocaleString() + ' FCFA';
    document.getElementById('caisse-stat-contributions').textContent = contributions.toLocaleString() + ' FCFA';
    document.getElementById('caisse-stat-expenses').textContent = expenses.toLocaleString() + ' FCFA';

    const targetEl = document.getElementById('caisse-stat-target');
    const pctEl = document.getElementById('caisse-progress-pct');
    const fill = document.getElementById('caisse-progress-fill');

    if (target > 0) {
      const pct = Math.min(Math.round((contributions / target) * 100), 100);
      if (targetEl) targetEl.textContent = target.toLocaleString() + ' FCFA';
      if (pctEl) pctEl.textContent = `${pct}% (${contributions.toLocaleString()} / ${target.toLocaleString()} FCFA)`;
      if (fill) fill.style.width = `${pct}%`;
    } else {
      if (targetEl) targetEl.textContent = 'Non défini';
      if (pctEl) pctEl.textContent = '0% (Aucun objectif fixé)';
      if (fill) fill.style.width = '0%';
    }

    const list = document.getElementById('list-salon-transactions');
    if (!list) return;
    const txs = finances.transactions || [];
    if (txs.length === 0) {
      list.innerHTML = '<div style="text-align:center; color:var(--text-muted); font-size:0.8rem; padding:1.5rem;">Aucune transaction enregistrée.</div>';
      return;
    }

    list.innerHTML = txs.map(t => {
      const isPlus = t.type === 'contribution';
      const catClass = 'badge-' + (t.category || 'autre').toLowerCase();
      const deleteBtnHtml = isUserAdmin ? `
      <button type="button" class="btn-delete-decision" onclick="deleteSalonTransaction('${t.id}')" title="Supprimer cette transaction">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="3 6 5 6 21 6"></polyline>
          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
        </svg>
      </button>
    ` : '';

      return `
      <div class="caisse-tx-item">
        <div style="display:flex; align-items:center; gap:0.6rem;">
          <span class="tx-badge ${catClass}">${escapeHtml(t.category)}</span>
          <div style="display:flex; flex-direction:column;">
            <span style="font-size:0.82rem; font-weight:600; color:var(--text-main);">${escapeHtml(t.member_name || 'Membre')}</span>
            <span style="font-size:0.72rem; color:var(--text-muted);">${escapeHtml(t.note || (isPlus ? 'Cotisation' : 'Dépense'))} • ${new Date(t.created_at).toLocaleDateString()}</span>
          </div>
        </div>
        <div style="display:flex; align-items:center; gap:0.65rem;">
          <span class="${isPlus ? 'tx-amount-plus' : 'tx-amount-minus'}">${isPlus ? '+' : '-'}${Number(t.amount).toLocaleString()} FCFA</span>
          ${deleteBtnHtml}
        </div>
      </div>
    `;
    }).join('');
  }

  async function deleteSalonTransaction(txId) {
    if (!state.activeSalon) return;
    const ok = await window.showConfirmDialog({
      title: 'Supprimer la transaction ?',
      message: 'Voulez-vous vraiment supprimer cette transaction ?',
      confirmText: 'Supprimer',
      danger: true
    });
    if (!ok) return;

    try {
      const res = await authFetch(`/api/salons/${state.activeSalon.id}/finances/transactions/${txId}`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (data.finances) {
        window.salonModulesState.finances = data.finances;
        renderCaisse(data.finances);
        if (typeof showToast === 'function') showToast('Transaction supprimée');
      }
    } catch (err) {
      console.error('[-] Error deleting transaction:', err);
    }
  }


  // 4. Recherche & Filtres
  async function openSalonSearchModal(salonId) {
    if (typeof window.openModal === 'function') window.openModal('modal-salon-search');
    else {
      const m = document.getElementById('modal-salon-search');
      if (m) m.style.display = 'flex';
    }
    const input = document.getElementById('salon-search-keyword');
    if (input) {
      input.value = '';
      input.focus();
    }
    window.salonModulesState.activeFilter = 'all';
    document.querySelectorAll('.filter-chip').forEach(c => c.classList.remove('active'));
    const firstChip = document.querySelector('.filter-chip[data-filter="all"]');
    if (firstChip) firstChip.classList.add('active');

    renderSearchResults('', 'all');

    if (salonId) {
      try {
        const res = await authFetch(`/api/salons/${salonId}/messages?limit=300`);
        if (res.ok) {
          const data = await res.json();
          window.salonModulesState.searchPool = Array.isArray(data.messages) ? data.messages : [];
          const currentQ = document.getElementById('salon-search-keyword')?.value || '';
          renderSearchResults(currentQ, window.salonModulesState.activeFilter || 'all');
        }
      } catch (e) {
        console.error('[-] Error loading full salon search history:', e);
      }
    }
  }

  function renderSearchResults(query, filterType) {
    const container = document.getElementById('list-salon-search-results');
    if (!container || !state.activeSalon) return;

    const msgs = (window.salonModulesState.searchPool && window.salonModulesState.searchPool.length > 0)
      ? window.salonModulesState.searchPool
      : (state.salonMessages[state.activeSalon.id] || []);
    let filtered = msgs.filter(m => {
      let parsed = m.content;
      if (typeof parsed === 'string') {
        const trimmed = parsed.trim();
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
          try { parsed = JSON.parse(trimmed); } catch (e) { }
        }
      }

      const cleanText = getCleanMessageDisplayText(m.content);
      if (!cleanText) return false;

      if (query && !cleanText.toLowerCase().includes(query.toLowerCase())) return false;

      if (filterType === 'all') return true;

      if (typeof parsed === 'object' && parsed !== null) {
        const type = parsed.type || 'text';
        if (filterType === 'image' && type === 'image') return true;
        if (filterType === 'video' && type === 'video') return true;
        if (filterType === 'audio' && type === 'audio') return true;
        if (filterType === 'file' && (type === 'file' || type === 'pdf')) return true;
        if (filterType === 'text' && (type === 'text' || (!type && parsed.text))) return true;
        return false;
      }
      return filterType === 'text';
    });

    if (filtered.length === 0) {
      container.innerHTML = '<div style="text-align:center; color:var(--text-muted); font-size:0.8rem; padding:2rem;">Aucun résultat correspondant.</div>';
      return;
    }

    container.innerHTML = filtered.slice(0, 50).map(m => {
      const cleanText = getCleanMessageDisplayText(m.content);
      const dateStr = new Date(m.timestamp || m.created_at).toLocaleDateString();
      return `
      <div class="search-result-card" onclick="if(typeof closeModal==='function')closeModal('modal-salon-search'); scrollToMessage('${m.id}');">
        <div style="display:flex; justify-content:space-between; font-size:0.75rem; margin-bottom:3px;">
          <span style="font-weight:700; color:var(--emerald-light);">${escapeHtml(m.sender_name || 'Membre')}</span>
          <span style="color:var(--text-muted);">${dateStr}</span>
        </div>
        <div style="font-size:0.84rem; color:var(--text-main); line-height:1.4;">${escapeHtml(cleanText)}</div>
      </div>
    `;
    }).join('');
  }

  function populateSalonMembersDropdown(selectId) {
    const select = document.getElementById(selectId);
    if (!select || !state.activeSalonMembers) return;
    const currentVal = select.value;
    select.innerHTML = '<option value="">Sélectionner un membre...</option>' +
      state.activeSalonMembers.map(m => `<option value="${m.id}">${escapeHtml(m.display_name || m.username)}</option>`).join('');
    if (currentVal) select.value = currentVal;
  }

  function initSalonForms() {
    const formTask = document.getElementById('form-create-salon-task');
    if (formTask) {
      formTask.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!state.activeSalon) return;
        const title = document.getElementById('task-input-title').value;
        const assignedTo = document.getElementById('task-select-assigned').value;
        const dueDate = document.getElementById('task-input-due').value;

        try {
          const res = await authFetch(`/api/salons/${state.activeSalon.id}/tasks`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title, assignedTo, dueDate })
          });
          const data = await res.json();
          if (data.tasks) {
            window.salonModulesState.tasks = data.tasks;
            renderKanbanBoard(data.tasks);
            document.getElementById('task-input-title').value = '';
            const dueInput = document.getElementById('task-input-due');
            if (dueInput) {
              dueInput.value = '';
              dueInput.removeAttribute('value');
              dueInput.classList.remove('has-value');
            }
          }
        } catch (err) {
          console.error('[-] Error creating task:', err);
        }
      });
    }

    const taskDueInput = document.getElementById('task-input-due');
    if (taskDueInput) {
      taskDueInput.addEventListener('change', () => {
        if (taskDueInput.value) {
          taskDueInput.setAttribute('value', taskDueInput.value);
        } else {
          taskDueInput.removeAttribute('value');
        }
      });
    }

    const formThread = document.getElementById('form-send-thread-reply');
    if (formThread) {
      formThread.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!state.activeSalon || !window.salonModulesState.activeThreadParentId) return;
        const input = document.getElementById('input-thread-reply');
        const content = input.value;
        if (!content.trim()) return;

        try {
          const res = await authFetch(`/api/salons/${state.activeSalon.id}/threads/${window.salonModulesState.activeThreadParentId}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content })
          });
          const data = await res.json();
          if (data.messages) {
            renderThreadReplies(data.messages);
            input.value = '';
          }
        } catch (err) {
          console.error('[-] Error sending thread reply:', err);
        }
      });
    }

    const formDecision = document.getElementById('form-create-salon-decision');
    if (formDecision) {
      formDecision.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!state.activeSalon) return;
        const title = document.getElementById('decision-input-title').value;
        const description = document.getElementById('decision-input-desc').value;

        const selectedChips = document.querySelectorAll('#decision-members-chips .member-select-chip.selected');
        const responsibleId = Array.from(selectedChips).map(c => c.getAttribute('data-user-id')).join(',');

        try {
          const res = await authFetch(`/api/salons/${state.activeSalon.id}/decisions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title, description, responsibleId })
          });
          const data = await res.json();
          if (data.error) {
            if (typeof showToast === 'function') showToast(data.error);
            else alert(data.error);
            return;
          }
          if (data.decisions) {
            window.salonModulesState.decisions = data.decisions;
            applyDecisionFilters();
            document.getElementById('decision-input-title').value = '';
            const descEl = document.getElementById('decision-input-desc');
            if (descEl) {
              descEl.value = '';
              descEl.style.height = 'auto';
            }
            document.querySelectorAll('#decision-members-chips .member-select-chip.selected').forEach(c => c.classList.remove('selected'));
            if (typeof showToast === 'function') showToast('Décision enregistrée avec succès');
          }
        } catch (err) {
          console.error('[-] Error creating decision:', err);
        }
      });
    }

    const filterMonth = document.getElementById('decision-filter-month');
    if (filterMonth) filterMonth.addEventListener('change', () => applyDecisionFilters());

    const filterYear = document.getElementById('decision-filter-year');
    if (filterYear) filterYear.addEventListener('change', () => applyDecisionFilters());

    // Caisse Target Edit Listeners
    const btnEditCaisse = document.getElementById('btn-edit-caisse-target');
    if (btnEditCaisse) {
      btnEditCaisse.addEventListener('click', () => {
        const box = document.getElementById('caisse-target-edit-box');
        if (!box) return;
        const isOpening = box.style.display === 'none';
        box.style.display = isOpening ? 'flex' : 'none';
        if (isOpening) {
          const input = document.getElementById('caisse-input-target-amount');
          if (input) {
            input.value = (window.salonModulesState.finances?.target_amount) || '';
            input.focus();
          }
        }
      });
    }

    const btnCancelCaisse = document.getElementById('btn-cancel-caisse-target');
    if (btnCancelCaisse) {
      btnCancelCaisse.addEventListener('click', () => {
        const box = document.getElementById('caisse-target-edit-box');
        if (box) box.style.display = 'none';
      });
    }

    const btnSaveCaisse = document.getElementById('btn-save-caisse-target');
    if (btnSaveCaisse) {
      btnSaveCaisse.addEventListener('click', async () => {
        if (!state.activeSalon) return;
        const input = document.getElementById('caisse-input-target-amount');
        const targetAmount = parseFloat(input?.value) || 0;

        try {
          const res = await authFetch(`/api/salons/${state.activeSalon.id}/finances/target`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ targetAmount })
          });
          const data = await res.json();
          if (data.error) {
            if (typeof showToast === 'function') showToast(data.error);
            else alert(data.error);
            return;
          }
          if (data.finances) {
            window.salonModulesState.finances = data.finances;
            renderCaisse(data.finances);
            const box = document.getElementById('caisse-target-edit-box');
            if (box) box.style.display = 'none';
            if (typeof showToast === 'function') showToast('Objectif financier mis à jour');
          }
        } catch (err) {
          console.error('[-] Error saving caisse target:', err);
        }
      });
    }

    const formTx = document.getElementById('form-create-salon-transaction');
    if (formTx) {
      formTx.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!state.activeSalon) return;
        const type = document.getElementById('tx-select-type').value;
        const amount = document.getElementById('tx-input-amount').value;
        const category = document.getElementById('tx-select-category').value;
        const memberSelect = document.getElementById('tx-select-member');
        const memberId = memberSelect ? memberSelect.value : '';
        const memberName = memberSelect && memberSelect.selectedOptions[0] && memberSelect.value ? memberSelect.selectedOptions[0].text : '';
        const note = document.getElementById('tx-input-note').value;

        try {
          const res = await authFetch(`/api/salons/${state.activeSalon.id}/finances/transactions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type, amount, category, memberId, memberName, note })
          });
          const data = await res.json();
          if (data.error) {
            if (typeof showToast === 'function') showToast(data.error);
            else alert(data.error);
            return;
          }
          if (data.finances) {
            window.salonModulesState.finances = data.finances;
            renderCaisse(data.finances);
            document.getElementById('tx-input-amount').value = '';
            document.getElementById('tx-input-note').value = '';
            if (memberSelect) memberSelect.value = '';
            if (typeof showToast === 'function') showToast('Transaction enregistrée avec succès');
          }
        } catch (err) {
          console.error('[-] Error creating transaction:', err);
        }
      });
    }

    const searchInput = document.getElementById('salon-search-keyword');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        renderSearchResults(e.target.value, window.salonModulesState.activeFilter);
      });
    }

    document.querySelectorAll('.filter-chip').forEach(chip => {
      chip.addEventListener('click', (e) => {
        document.querySelectorAll('.filter-chip').forEach(c => c.classList.remove('active'));
        e.target.classList.add('active');
        window.salonModulesState.activeFilter = e.target.getAttribute('data-filter') || 'all';
        const query = document.getElementById('salon-search-keyword')?.value || '';
        renderSearchResults(query, window.salonModulesState.activeFilter);
      });
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    initSalonModulesBar();
    initSalonForms();
    initDirectForms();
  });

  window.openSalonTasksModal = openSalonTasksModal;
  window.toggleSalonBroadcastMode = toggleSalonBroadcastMode;
  window.openSalonSearchModal = openSalonSearchModal;
  window.openSalonDecisionsModal = openSalonDecisionsModal;
  window.openSalonCaisseModal = openSalonCaisseModal;
  window.openSalonFilesDrawer = openSalonFilesDrawer;
  window.openSalonInfoModal = openSalonInfoModal;


  // ==================== DIRECT 1-ON-1 COLLABORATIVE MODULES ====================

  window.directModulesState = {
    contracts: [],
    deadlines: [],
    pins: [],
    payments: [],
    files: [],
    activeFilesFilter: 'all',
    filesSearchQuery: '',
    privacyShieldActive: false
  };

  // 1. Micro-Contrat
  async function openDirectContractModal() {
    if (!state.activeContact) return;
    const modal = document.getElementById('modal-direct-contract');
    if (modal) modal.style.display = 'flex';

    try {
      const res = await authFetch(`/api/direct/contracts?contactId=${state.activeContact.id}`);
      if (res.ok) {
        const data = await res.json();
        window.directModulesState.contracts = data.contracts || [];
        renderDirectContracts(window.directModulesState.contracts);
      }
    } catch (err) {
      console.error('[-] Error fetching direct contracts:', err);
    }
  }

  function renderDirectContracts(contracts) {
    const container = document.getElementById('list-direct-contracts');
    if (!container) return;

    if (!contracts || contracts.length === 0) {
      container.innerHTML = `
      <div style="text-align: center; color: #64748b; padding: 2rem 1rem; font-size: 0.85rem;">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="margin-bottom: 0.5rem; opacity: 0.5;"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>
        <p>Aucun micro-contrat actif avec ce contact.<br>Proposez un accord clair ci-dessus pour sceller vos engagements.</p>
      </div>
    `;
      return;
    }

    const myId = state.user ? state.user.id : '';
    container.innerHTML = contracts.map(c => {
      const isCreator = (c.created_by === myId);
      const amountStr = `${Number(c.amount || 0).toLocaleString('fr-FR')} ${escapeHtml(c.currency || 'FCFA')}`;
      const deadlineStr = c.deadline ? new Date(c.deadline).toLocaleDateString('fr-FR') : 'Non spécifiée';

      let badgeClass = 'badge-pending';
      let statusText = 'En attente';
      if (c.status === 'accepted') { badgeClass = 'badge-accepted'; statusText = 'En cours'; }
      else if (c.status === 'adjustment_requested') { badgeClass = 'badge-adjustment'; statusText = 'À ajuster'; }
      else if (c.status === 'completed') { badgeClass = 'badge-completed'; statusText = 'Terminé'; }
      else if (c.status === 'cancelled') { badgeClass = 'badge-cancelled'; statusText = 'Annulé'; }

      let actionsHtml = '';
      if (['pending', 'adjustment_requested'].includes(c.status)) {
        if (!isCreator || c.status === 'adjustment_requested') {
          actionsHtml = `
          <div class="direct-contract-actions">
            <button type="button" class="btn-contract-action btn-contract-accept" onclick="window.handleContractAction('${c.id}', 'accept')">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
              <span>${c.status === 'adjustment_requested' && isCreator ? "Accepter l'ajustement" : 'Accepter'}</span>
            </button>
            <button type="button" class="btn-contract-action btn-contract-adjust" onclick="window.handleContractAction('${c.id}', 'adjust')">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
              <span>Ajuster</span>
            </button>
            <button type="button" class="btn-contract-action btn-contract-reject" onclick="window.handleContractAction('${c.id}', '${isCreator ? 'cancel' : 'reject'}')">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
              <span>${isCreator ? 'Annuler' : 'Rejeter'}</span>
            </button>
          </div>
        `;
        } else {
          actionsHtml = `
          <div class="direct-contract-actions">
            <button type="button" class="btn-contract-action btn-contract-reject" onclick="window.handleContractAction('${c.id}', 'cancel')">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
              <span>Annuler</span>
            </button>
          </div>
        `;
        }
      } else if (c.status === 'accepted') {
        actionsHtml = `
        <div class="direct-contract-actions">
          <button type="button" class="btn-contract-action btn-contract-complete" onclick="window.handleContractAction('${c.id}', 'complete')">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>
            <span>Terminer</span>
          </button>
          <button type="button" class="btn-contract-action btn-contract-reject" onclick="window.handleContractAction('${c.id}', 'cancel')">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
            <span>Annuler</span>
          </button>
        </div>
      `;
      }

      return `
      <div class="direct-contract-card status-${c.status}">
        <div class="direct-contract-header">
          <span class="direct-contract-title">${escapeHtml(c.title)}</span>
          <div style="display: flex; align-items: center; gap: 8px;">
            <span class="direct-contract-amount-badge">${amountStr}</span>
            <button type="button" class="btn-delete-deadline" onclick="window.deleteDirectContract('${c.id}')" title="Supprimer ce contrat">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
            </button>
          </div>
        </div>
        ${c.description ? `<div class="direct-contract-desc">${escapeHtml(c.description)}</div>` : ''}
        <div class="direct-contract-meta">
          <span>Date limite : <strong>${deadlineStr}</strong></span>
          <span class="direct-contract-badge ${badgeClass}">${statusText}</span>
        </div>
        ${actionsHtml}
      </div>
    `;
    }).join('');
  }

  async function deleteDirectContract(id) {
    const ok = await window.showConfirmDialog({
      title: 'Supprimer le micro-contrat ?',
      message: 'Voulez-vous supprimer définitivement ce micro-contrat ?',
      confirmText: 'Supprimer',
      danger: true
    });
    if (!ok) return;
    if (!state.activeContact) return;
    try {
      const res = await authFetch(`/api/direct/contracts/${id}?contactId=${state.activeContact.id}`, {
        method: 'DELETE'
      });
      if (res.ok) {
        const data = await res.json();
        window.directModulesState.contracts = data.contracts || [];
        renderDirectContracts(window.directModulesState.contracts);
        document.querySelectorAll(`.chat-contract-card-premium[data-contract-id="${id}"]`).forEach(cardEl => {
          const pill = cardEl.querySelector('.contract-card-status-pill');
          if (pill) {
            pill.className = 'contract-card-status-pill contract-status-cancelled';
            pill.textContent = 'Supprimé';
          }
          const actionsGroup = cardEl.querySelector('.contract-actions-group');
          if (actionsGroup) actionsGroup.remove();
        });
        if (typeof showToast === 'function') showToast('Micro-contrat supprimé');
      }
    } catch (err) {
      console.error('[-] Error deleting contract:', err);
    }
  }

  async function handleContractAction(contractId, action) {
    if (!state.activeContact) return;
    let note = '';
    if (action === 'adjust') {
      note = await window.showPromptDialog({
        title: 'Modifications souhaitées',
        message: 'Précisez les modifications souhaitées (ex: ajuster le tarif ou décaler la date) :',
        placeholder: 'Votre proposition...',
        confirmText: 'Envoyer',
        cancelText: 'Annuler'
      });
      if (note === null) return;
    } else if (action === 'reject') {
      const ok = await window.showConfirmDialog({
        title: 'Rejeter la proposition ?',
        message: 'Êtes-vous certain de vouloir rejeter cette proposition de micro-contrat ?',
        confirmText: 'Rejeter',
        danger: true
      });
      if (!ok) return;
    } else if (action === 'cancel') {
      const ok = await window.showConfirmDialog({
        title: 'Annuler le micro-contrat ?',
        message: 'Êtes-vous certain de vouloir annuler ce micro-contrat ?',
        confirmText: 'Annuler le contrat',
        danger: true
      });
      if (!ok) return;
    }

    try {
      const res = await authFetch(`/api/direct/contracts/${contractId}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, note, contactId: state.activeContact.id })
      });
      if (res.ok) {
        const data = await res.json();
        window.directModulesState.contracts = data.contracts || [];
        renderDirectContracts(window.directModulesState.contracts);
        if (data.actionRecord && state.activeContact) {
          state.directMessages[state.activeContact.id] = state.directMessages[state.activeContact.id] || [];
          state.directMessages[state.activeContact.id].push(data.actionRecord);
          appendMessageToFeed(data.actionRecord, false, true);
        }
        if (typeof showToast === 'function') {
          if (action === 'accept') showToast('Micro-Contrat accepté & scellé avec succès !');
          else if (action === 'reject') showToast('Proposition de micro-contrat rejetée');
          else if (action === 'complete') showToast('Micro-Contrat marqué comme terminé');
          else if (action === 'cancel') showToast('Micro-Contrat annulé');
          else showToast('Statut du micro-contrat mis à jour');
        }
      }
    } catch (err) {
      console.error('[-] Error updating contract action:', err);
    }
  }

  // 2. Échéances & Agenda
  async function openDirectDeadlinesModal() {
    if (!state.activeContact) return;
    const modal = document.getElementById('modal-direct-deadlines');
    if (modal) modal.style.display = 'flex';

    try {
      const res = await authFetch(`/api/direct/deadlines?contactId=${state.activeContact.id}`);
      if (res.ok) {
        const data = await res.json();
        window.directModulesState.deadlines = data.deadlines || [];
        renderDirectDeadlines(window.directModulesState.deadlines);
      }
    } catch (err) {
      console.error('[-] Error fetching direct deadlines:', err);
    }
  }

  function renderDirectDeadlines(deadlines) {
    const container = document.getElementById('list-direct-deadlines');
    if (!container) return;

    if (!deadlines || deadlines.length === 0) {
      container.innerHTML = `
      <div style="text-align: center; color: #64748b; padding: 2rem 1rem; font-size: 0.85rem;">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="margin-bottom: 0.5rem; opacity: 0.5;"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
        <p>Aucune échéance planifiée.<br>Ajoutez une date clé pour déclencher des rappels Push mutuels.</p>
      </div>
    `;
      return;
    }

    const typeLabels = {
      deadline: 'Livrable',
      meeting: 'Visio',
      call: 'Appel',
      payment: 'Paiement',
      encounter: 'Rencontre'
    };

    container.innerHTML = deadlines.map(d => {
      const isDone = (d.status === 'completed');
      const dateObj = new Date(d.due_date);
      const dateStr = !isNaN(dateObj.getTime()) ? `${dateObj.toLocaleDateString('fr-FR')} à ${dateObj.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}` : d.due_date;
      const typeLbl = typeLabels[d.type] || 'Échéance';

      return `
      <div class="direct-deadline-card ${isDone ? 'completed' : ''}">
        <input type="checkbox" ${isDone ? 'checked' : ''} onchange="window.toggleDirectDeadline('${d.id}')" style="cursor: pointer; width: 18px; height: 18px; accent-color: #10b981; border: none !important;">
        <div class="direct-deadline-info">
          <span class="direct-deadline-title">${escapeHtml(d.title)}</span>
          <div class="direct-deadline-meta">
            <span class="deadline-type-badge type-${d.type}">${typeLbl}</span>
            <span>${dateStr}</span>
          </div>
        </div>
        <button type="button" class="btn-delete-deadline" onclick="window.deleteDirectDeadline('${d.id}')" title="Supprimer">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>
    `;
    }).join('');
  }

  async function toggleDirectDeadline(id) {
    if (!state.activeContact) return;
    try {
      const res = await authFetch(`/api/direct/deadlines/${id}/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contactId: state.activeContact.id })
      });
      if (res.ok) {
        const dl = window.directModulesState.deadlines.find(x => x.id === id);
        if (dl) dl.status = (dl.status === 'completed' ? 'pending' : 'completed');
        renderDirectDeadlines(window.directModulesState.deadlines);
      }
    } catch (err) {
      console.error('[-] Error toggling deadline:', err);
    }
  }

  async function deleteDirectDeadline(id) {
    if (!state.activeContact) return;
    try {
      const res = await authFetch(`/api/direct/deadlines/${id}?contactId=${state.activeContact.id}`, {
        method: 'DELETE'
      });
      if (res.ok) {
        window.directModulesState.deadlines = window.directModulesState.deadlines.filter(x => x.id !== id);
        renderDirectDeadlines(window.directModulesState.deadlines);
        if (typeof showToast === 'function') showToast('Échéance supprimée');
      }
    } catch (err) {
      console.error('[-] Error deleting deadline:', err);
    }
  }

  // 3. Épingles & Masquage (Privacy Shield)
  async function openDirectPrivacyModal() {
    if (!state.activeContact) return;
    const modal = document.getElementById('modal-direct-privacy');
    if (modal) modal.style.display = 'flex';

    const toggle = document.getElementById('toggle-privacy-blur');
    if (toggle) toggle.checked = window.directModulesState.privacyShieldActive;

    try {
      const res = await authFetch(`/api/direct/pins?contactId=${state.activeContact.id}`);
      if (res.ok) {
        const data = await res.json();
        window.directModulesState.pins = data.pins || [];
        renderDirectPins(window.directModulesState.pins);
      }
    } catch (err) {
      console.error('[-] Error fetching direct pins:', err);
    }
  }

  function togglePrivacyShield(isActive) {
    window.directModulesState.privacyShieldActive = Boolean(isActive);
    document.body.classList.toggle('privacy-blur-active', window.directModulesState.privacyShieldActive);
    if (typeof showToast === 'function') {
      showToast(window.directModulesState.privacyShieldActive ? 'Bouclier activé : données sensibles floutées' : 'Bouclier désactivé');
    }
  }

  function renderDirectPins(pins) {
    const container = document.getElementById('list-direct-pins');
    if (!container) return;

    if (!pins || pins.length === 0) {
      container.innerHTML = `
      <div style="text-align: center; color: #64748b; padding: 1.5rem 1rem; font-size: 0.82rem;">
        <p>Aucune note confidentielle épinglée pour ce contact.<br>Enregistrez un RIB, une adresse ou un tarif ci-dessus.</p>
      </div>
    `;
      return;
    }

    const categoryLabels = {
      iban: 'RIB / IBAN',
      address: 'Adresse',
      tariff: 'Tarif',
      note: 'Note',
      password: 'Code / MDP'
    };

    container.innerHTML = pins.map(p => `
    <div class="direct-pin-card">
      <div class="direct-pin-header">
        <span class="direct-pin-title">${escapeHtml(p.title)}</span>
        <span class="direct-pin-category">${categoryLabels[p.category] || 'Mémo'}</span>
      </div>
      <div class="direct-pin-content">${escapeHtml(p.content)}</div>
      <div class="direct-pin-actions">
        <button type="button" class="btn-pin-action" onclick="window.insertPinToComposer('${escapeHtml(p.content).replace(/'/g, "\\'")}')" title="Insérer dans la zone de saisie">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 11 12 14 22 4"></polyline><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path></svg>
          <span>Insérer</span>
        </button>
        <button type="button" class="btn-pin-action" onclick="navigator.clipboard.writeText('${escapeHtml(p.content).replace(/'/g, "\\'")}'); if(typeof showToast === 'function') showToast('Copié dans le presse-papiers');">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
          <span>Copier</span>
        </button>
        <button type="button" class="btn-pin-action delete" onclick="window.deleteDirectPin('${p.id}')">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
          <span>Supprimer</span>
        </button>
      </div>
    </div>
  `).join('');
  }

  window.insertPinToComposer = function (content) {
    const input = document.getElementById('message-input');
    if (input) {
      input.value = (input.value ? input.value + '\n' : '') + content;
      input.focus();
      if (typeof window.autoResizeInput === 'function') window.autoResizeInput(input);
      if (typeof window.updateComposerButtons === 'function') window.updateComposerButtons();
      if (typeof window.saveActiveDraft === 'function') window.saveActiveDraft();
      if (window.closeModal) window.closeModal('modal-direct-privacy');
      if (typeof showToast === 'function') showToast('Mémo inséré dans le message');
    }
  };

  async function deleteDirectPin(id) {
    try {
      const res = await authFetch(`/api/direct/pins/${id}`, { method: 'DELETE' });
      if (res.ok) {
        window.directModulesState.pins = window.directModulesState.pins.filter(x => x.id !== id);
        renderDirectPins(window.directModulesState.pins);
        if (typeof showToast === 'function') showToast('Épingle supprimée');
      }
    } catch (err) {
      console.error('[-] Error deleting pin:', err);
    }
  }

  // 4. Règlements & Quittances
  async function openDirectPaymentsModal() {
    if (!state.activeContact) return;
    const modal = document.getElementById('modal-direct-payments');
    if (modal) modal.style.display = 'flex';

    try {
      const [payRes, ctrRes] = await Promise.all([
        authFetch(`/api/direct/payments?contactId=${state.activeContact.id}`),
        authFetch(`/api/direct/contracts?contactId=${state.activeContact.id}`)
      ]);

      if (payRes.ok) {
        const data = await payRes.json();
        window.directModulesState.payments = data.payments || [];
      }
      if (ctrRes.ok) {
        const ctrData = await ctrRes.json();
        window.directModulesState.contracts = ctrData.contracts || [];
      }

      renderDirectPayments(window.directModulesState.payments, window.directModulesState.contracts);
    } catch (err) {
      console.error('[-] Error fetching direct payments:', err);
    }
  }

  function renderDirectPayments(payments, contracts) {
    const container = document.getElementById('list-direct-payments');
    if (!container) return;

    // Compute financial stats
    let totalConcluded = 0;
    if (contracts && contracts.length > 0) {
      contracts.filter(c => c.status === 'accepted' || c.status === 'completed').forEach(c => {
        totalConcluded += Number(c.amount || 0);
      });
    }

    let totalPaid = 0;
    if (payments && payments.length > 0) {
      payments.filter(p => p.status === 'confirmed').forEach(p => {
        totalPaid += Number(p.amount || 0);
      });
    }

    const remaining = Math.max(0, totalConcluded - totalPaid);
    const pct = totalConcluded > 0 ? Math.min(100, Math.round((totalPaid / totalConcluded) * 100)) : (totalPaid > 0 ? 100 : 0);

    const elConcluded = document.getElementById('direct-stat-concluded');
    const elPaid = document.getElementById('direct-stat-paid');
    const elRem = document.getElementById('direct-stat-remaining');
    const elPct = document.getElementById('direct-progress-pct');
    const elFill = document.getElementById('direct-progress-fill');

    if (elConcluded) elConcluded.textContent = `${totalConcluded.toLocaleString('fr-FR')} FCFA`;
    if (elPaid) elPaid.textContent = `${totalPaid.toLocaleString('fr-FR')} FCFA`;
    if (elRem) elRem.textContent = `${remaining.toLocaleString('fr-FR')} FCFA`;
    if (elPct) elPct.textContent = `${pct}%`;
    if (elFill) elFill.style.width = `${pct}%`;

    if (!payments || payments.length === 0) {
      container.innerHTML = `
      <div style="text-align: center; color: #64748b; padding: 1.5rem 1rem; font-size: 0.82rem;">
        <p>Aucun versement enregistré.<br>Déclarez un acompte ou solde ci-dessus pour le consigner.</p>
      </div>
    `;
      return;
    }

    const myId = state.user ? state.user.id : '';
    container.innerHTML = payments.map(p => {
      const isPayer = (p.paid_by === myId);
      const dateObj = new Date(p.created_at);
      const dateStr = !isNaN(dateObj.getTime()) ? dateObj.toLocaleDateString('fr-FR') : p.created_at;
      const isConfirmed = (p.status === 'confirmed');

      return `
      <div class="direct-payment-card">
        <div class="direct-payment-header">
          <span class="direct-payment-amount">+ ${Number(p.amount).toLocaleString('fr-FR')} ${escapeHtml(p.currency || 'FCFA')}</span>
          <span class="direct-contract-badge ${isConfirmed ? 'badge-accepted' : 'badge-pending'}">${isConfirmed ? 'Confirmé' : 'Déclaré'}</span>
        </div>
        <div class="direct-contract-desc">
          <strong>${escapeHtml(p.payment_method || 'Mobile Money')}</strong> ${p.reference ? `• Réf: ${escapeHtml(p.reference)}` : ''}
          ${p.note ? `<br>${escapeHtml(p.note)}` : ''}
        </div>
        <div class="direct-payment-meta">
          <span>${isPayer ? 'Versé par vous' : 'Versé par votre contact'} le ${dateStr}</span>
          ${(!isConfirmed && !isPayer) ? `
            <button type="button" class="btn-contract-action btn-contract-accept" style="padding: 2px 8px; font-size: 0.7rem;" onclick="window.confirmDirectPayment('${p.id}')">
              <span>Confirmer réception</span>
            </button>
          ` : ''}
        </div>
      </div>
    `;
    }).join('');
  }

  async function confirmDirectPayment(id) {
    if (!state.activeContact) return;
    try {
      const res = await authFetch(`/api/direct/payments/${id}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contactId: state.activeContact.id })
      });
      if (res.ok) {
        const data = await res.json();
        window.directModulesState.payments = data.payments || [];
        renderDirectPayments(window.directModulesState.payments, window.directModulesState.contracts);
        if (data.confirmRecord && state.activeContact) {
          state.directMessages[state.activeContact.id] = state.directMessages[state.activeContact.id] || [];
          state.directMessages[state.activeContact.id].push(data.confirmRecord);
          appendMessageToFeed(data.confirmRecord, false, true);
        }
        if (typeof showToast === 'function') showToast('Réception du paiement confirmée');
      }
    } catch (err) {
      console.error('[-] Error confirming payment:', err);
    }
  }

  // 5. Coffre-fort Documents & Médias
  async function openDirectFilesModal() {
    if (!state.activeContact) return;
    const modal = document.getElementById('modal-direct-files');
    if (modal) {
      const titleEl = modal.querySelector('.modal-title-group h3');
      const cName = state.activeContact.display_name || state.activeContact.displayName || state.activeContact.username || '';
      if (titleEl) {
        titleEl.textContent = cName ? `Documents & Médias — ${cName}` : 'Coffre-fort Documents & Médias';
      }
      modal.style.display = 'flex';
    }

    try {
      const res = await authFetch(`/api/direct/files?contactId=${state.activeContact.id}`);
      if (res.ok) {
        const data = await res.json();
        window.directModulesState.files = data.files || [];
        renderDirectFiles();
      }
    } catch (err) {
      console.error('[-] Error fetching direct files:', err);
    }
  }

  function setDirectFilesCategory(category, buttonEl) {
    window.directModulesState.activeFilesFilter = category;
    document.querySelectorAll('[data-direct-filter]').forEach(b => b.classList.remove('active'));
    if (buttonEl) buttonEl.classList.add('active');
    renderDirectFiles();
  }

  function filterDirectFilesList(query) {
    window.directModulesState.filesSearchQuery = (query || '').toLowerCase().trim();
    renderDirectFiles();
  }

  function formatFileSizeHuman(bytes) {
    if (!bytes || isNaN(bytes)) return '';
    const num = Number(bytes);
    if (num < 1024) return `${num} B`;
    if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} Ko`;
    return `${(num / (1024 * 1024)).toFixed(1)} Mo`;
  }

  function getFileDateGroupKey(timestamp) {
    if (!timestamp) return { key: 'unknown', label: 'Date inconnue', sortTime: 0 };
    const d = new Date(timestamp);
    if (isNaN(d.getTime())) return { key: 'unknown', label: 'Date inconnue', sortTime: 0 };

    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const itemDate = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const diffDays = Math.round((today - itemDate) / (1000 * 60 * 60 * 24));

    if (diffDays === 0) {
      return { key: 'today', label: "Aujourd'hui", sortTime: today.getTime() };
    } else if (diffDays === 1) {
      return { key: 'yesterday', label: 'Hier', sortTime: today.getTime() - 86400000 };
    } else if (diffDays < 7 && diffDays > 1) {
      return { key: 'this_week', label: 'Cette semaine', sortTime: today.getTime() - (diffDays * 86400000) };
    } else if (d.getFullYear() === now.getFullYear()) {
      const monthName = d.toLocaleDateString('fr-FR', { month: 'long' });
      const capitalized = monthName.charAt(0).toUpperCase() + monthName.slice(1);
      const monthStart = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
      return { key: `m_${d.getFullYear()}_${d.getMonth()}`, label: capitalized, sortTime: monthStart };
    } else {
      const monthYear = d.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
      const capitalized = monthYear.charAt(0).toUpperCase() + monthYear.slice(1);
      const monthStart = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
      return { key: `my_${d.getFullYear()}_${d.getMonth()}`, label: capitalized, sortTime: monthStart };
    }
  }

  function renderDirectFiles() {
    const container = document.getElementById('list-direct-files');
    if (!container) return;

    const files = window.directModulesState.files || [];
    const filter = window.directModulesState.activeFilesFilter || 'all';
    const query = window.directModulesState.filesSearchQuery || '';

    const filtered = files.filter(f => {
      const url = String(f.media_url || f.file_url || '');
      const mType = f.media_type || f.file_type || 'file';
      if (mType === 'sticker' || url.includes('/img/stickers/')) return false;

      const isAud = ['audio', 'voice'].includes(mType) || url.includes('_voice_') || Boolean(url.match(/\.(mp3|wav|ogg|m4a|weba|aac)$/i));
      const isImgOrVid = !isAud && (['image', 'video'].includes(mType) || Boolean(url.match(/\.(jpg|jpeg|png|webp|gif|svg|mp4|webm|mov|mkv)$/i)));

      // Type filter
      if (filter === 'doc' && (isImgOrVid || isAud)) return false;
      if (filter === 'media' && !isImgOrVid) return false;
      if (filter === 'audio' && !isAud) return false;

      // Search query filter
      if (query) {
        const name = (f.file_name || f.text || url).toLowerCase();
        if (!name.includes(query)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      container.innerHTML = `
      <div class="direct-files-empty">
        <div class="direct-files-empty-icon">
          <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
          </svg>
        </div>
        <h4>Aucun document ou média</h4>
        <p>Les photos, vidéos, documents et notes vocales partagés s'afficheront ici automatiquement regroupés par date.</p>
      </div>
    `;
      return;
    }

    // Sort by date descending (newest first)
    filtered.sort((a, b) => {
      const timeA = new Date(a.timestamp || a.created_at || 0).getTime();
      const timeB = new Date(b.timestamp || b.created_at || 0).getTime();
      return timeB - timeA;
    });

    // Group files by date
    const groupsMap = new Map();
    filtered.forEach(f => {
      const dateInfo = getFileDateGroupKey(f.timestamp || f.created_at);
      if (!groupsMap.has(dateInfo.key)) {
        groupsMap.set(dateInfo.key, {
          label: dateInfo.label,
          sortTime: dateInfo.sortTime,
          items: []
        });
      }
      groupsMap.get(dateInfo.key).items.push(f);
    });

    const isMediaGrid = (filter === 'media');

    let outputHtml = '';
    groupsMap.forEach((group) => {
      const count = group.items.length;
      outputHtml += `
      <div class="direct-files-date-section">
        <div class="direct-files-date-header">
          <div class="date-header-left">
            <span class="date-header-title">${escapeHtml(group.label)}</span>
            <span class="date-header-count">${count} élément${count > 1 ? 's' : ''}</span>
          </div>
          <div class="date-header-line"></div>
        </div>
        <div class="direct-files-subgrid ${isMediaGrid ? 'media-pure-grid' : ''}">
          ${group.items.map(f => renderDirectFileCard(f, isMediaGrid)).join('')}
        </div>
      </div>
    `;
    });

    container.innerHTML = outputHtml;
  }

  function renderDirectFileCard(f, isPureMedia = false) {
    const url = f.media_url || f.file_url || '';
    const isAudio = ['audio', 'voice'].includes(f.media_type) || url.includes('_voice_') || Boolean(url.match(/\.(mp3|wav|ogg|m4a|weba|aac)$/i));
    const isImg = !isAudio && ((f.media_type === 'image') || Boolean(url.match(/\.(jpg|jpeg|png|webp|gif|svg)$/i)));
    const isVideo = !isAudio && !isImg && ((f.media_type === 'video') || Boolean(url.match(/\.(mp4|webm|mov|mkv)$/i)));
    const isPdf = Boolean(url.match(/\.pdf$/i) || f.file_type === 'pdf');
    const dateObj = new Date(f.timestamp || f.created_at);
    const timeStr = !isNaN(dateObj.getTime()) ? dateObj.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';
    const displayName = f.file_name || f.text || (url ? url.split('/').pop() : 'Fichier');
    const sizeStr = f.file_size ? formatFileSizeHuman(f.file_size) : '';
    const safeUrlEsc = escapeHtml(url);
    const safeNameEsc = escapeHtml(displayName).replace(/'/g, "\\'");
    const safeSizeEsc = escapeHtml(sizeStr).replace(/'/g, "\\'");
    const cardClickAction = isImg
      ? `if(typeof openLightbox==='function'){openLightbox('${safeUrlEsc}','${safeNameEsc}');}`
      : (isVideo || isAudio)
        ? `if(typeof openVideoLightbox==='function'){openVideoLightbox('${safeUrlEsc}','${safeNameEsc}',event);}`
        : `if(typeof openNativeDocumentSheet==='function'){openNativeDocumentSheet('${safeUrlEsc}','${safeNameEsc}','${safeSizeEsc}',event);}`;
    const vidThumbUrl = safeUrlEsc.includes('#') ? safeUrlEsc : `${safeUrlEsc}#t=0.1`;

    return `
    <div class="direct-file-card ${isImg ? 'type-image' : ''} ${isVideo ? 'type-video' : ''}" onclick="${cardClickAction}">
      <div class="direct-file-thumb-container">
        ${isImg ? `
          <img src="${safeUrlEsc}" alt="" class="direct-file-preview-img" loading="lazy">
          <div class="media-type-badge photo">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>
          </div>
        ` : isVideo ? `
          <video src="${vidThumbUrl}" muted playsinline preload="metadata" onloadedmetadata="try{if(this.currentTime===0)this.currentTime=0.1;}catch(e){}" class="direct-file-preview-video"></video>
          <div class="media-video-overlay-badge">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"></polygon></svg>
          </div>
          <div class="media-type-badge video">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="23 7 16 12 23 17 23 7"></polygon><rect x="1" y="5" width="15" height="14" rx="2" ry="2"></rect></svg>
          </div>
        ` : `
          <div class="direct-file-icon-box ${isPdf ? 'pdf-box' : (isAudio ? 'audio-box' : '')}">
            ${isAudio ? `
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line></svg>
            ` : isPdf ? `
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line></svg>
            ` : `
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>
            `}
          </div>
        `}
      </div>

      <div class="direct-file-info-block">
        <span class="direct-file-name" title="${escapeHtml(displayName)}">${escapeHtml(displayName)}</span>
        <div class="direct-file-meta-row">
          <span class="direct-file-time">${timeStr}</span>
          ${sizeStr ? `<span class="direct-file-size">${sizeStr}</span>` : ''}
        </div>
      </div>

      <div class="direct-file-actions" onclick="event.stopPropagation()">
        <button type="button" class="btn-file-icon-btn forward" onclick="window.openForwardFileModal('${f.id}', event)" title="Transférer">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 14 20 9 15 4"></polyline><path d="M4 20v-7a4 4 0 0 1 4-4h12"></path></svg>
        </button>
        <button type="button" class="btn-file-icon-btn delete" onclick="window.deleteDirectFile('${f.id}', event)" title="Supprimer">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
        </button>
      </div>
    </div>
  `;
  }

  window.currentForwardingFile = null;

  async function deleteDirectFile(msgId, e) {
    if (e) e.stopPropagation();
    if (!msgId) return;
    const isConfirmed = await window.showConfirmDialog({
      title: 'Supprimer le document ?',
      message: 'Voulez-vous vraiment supprimer ce document de la discussion ?',
      confirmText: 'Supprimer',
      cancelText: 'Annuler',
      danger: true
    });
    if (!isConfirmed) return;

    if (state.socket && state.socket.connected) {
      state.socket.emit('delete_message', { messageId: msgId });
    }
    try {
      await authFetch(`/api/messages/${encodeURIComponent(msgId)}`, { method: 'DELETE' });
      window.directModulesState.files = (window.directModulesState.files || []).filter(f => f.id !== msgId);
      renderDirectFiles();
      const row = document.getElementById(msgId);
      if (row) row.remove();
      if (typeof showToast === 'function') showToast('Document supprimé de la discussion');
    } catch (err) {
      console.error('[-] Error deleting file:', err);
    }
  }

  function openForwardFileModal(fileId, e) {
    if (e) e.stopPropagation();
    const file = (window.directModulesState.files || []).find(f => f.id === fileId);
    if (!file) return;
    window.currentForwardingFile = file;

    const banner = document.getElementById('forward-file-preview-banner');
    if (banner) {
      banner.innerHTML = `
      <div class="forward-preview-chip">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>
        <span class="forward-file-title">${escapeHtml(file.file_name || file.text || 'Document')}</span>
      </div>
    `;
    }

    const searchInput = document.getElementById('forward-search-input');
    if (searchInput) searchInput.value = '';

    renderForwardDestinations();
    const modal = document.getElementById('modal-forward-file');
    if (modal) modal.style.display = 'flex';
  }

  function renderForwardDestinations(query = '') {
    const list = document.getElementById('forward-destinations-list');
    if (!list) return;

    const cleanQ = (query || '').toLowerCase().trim();
    const contacts = (state.contacts || []).filter(c => !cleanQ || (c.displayName || c.display_name || c.username || '').toLowerCase().includes(cleanQ));
    const salons = (state.salons || []).filter(s => !cleanQ || (s.name || '').toLowerCase().includes(cleanQ));

    let html = '';

    if (contacts.length > 0) {
      html += `<div class="forward-section-heading">Contacts</div>`;
      contacts.forEach(c => {
        const name = c.displayName || c.display_name || c.username || 'Contact';
        const initial = (name[0] || 'C').toUpperCase();
        const avUrl = c.avatar_url || c.avatarUrl || c.avatar || null;
        const avHtml = avUrl
          ? `<img src="${escapeHtml(avUrl)}" alt="${escapeHtml(name)}" class="forward-avatar-img" onerror="this.style.display='none'; if (this.nextElementSibling) this.nextElementSibling.style.display='flex';"><span class="forward-avatar-fallback" style="display:none;">${initial}</span>`
          : `<span class="forward-avatar-fallback">${initial}</span>`;

        html += `
        <div class="forward-dest-item" onclick="window.confirmForwardToFile('contact', '${c.id}', '${escapeHtml(name).replace(/'/g, "\\'")}')">
          <div class="forward-dest-avatar">${avHtml}</div>
          <div class="forward-dest-info">
            <span class="forward-dest-name">${escapeHtml(name)}</span>
            <span class="forward-dest-sub">Discussion privée</span>
          </div>
          <button type="button" class="btn-forward-send" title="Envoyer">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>
          </button>
        </div>
      `;
      });
    }

    if (salons.length > 0) {
      html += `<div class="forward-section-heading" style="margin-top: 0.75rem;">Salons &amp; Groupes</div>`;
      salons.forEach(s => {
        const sName = (typeof formatSalonName === 'function') ? formatSalonName(s.name) : (s.name || 'Salon');
        const sAvUrl = s.avatar_url || s.avatarUrl || s.avatar || null;
        const sAvHtml = sAvUrl
          ? `<img src="${escapeHtml(sAvUrl)}" alt="${escapeHtml(sName)}" class="forward-avatar-img" onerror="this.style.display='none'; if (this.nextElementSibling) this.nextElementSibling.style.display='flex';"><span class="forward-avatar-fallback" style="display:none;">#</span>`
          : `<span class="forward-avatar-fallback">#</span>`;

        html += `
        <div class="forward-dest-item" onclick="window.confirmForwardToFile('salon', '${s.id}', '${escapeHtml(sName).replace(/'/g, "\\'")}')">
          <div class="forward-dest-avatar salon-av">${sAvHtml}</div>
          <div class="forward-dest-info">
            <span class="forward-dest-name">${escapeHtml(sName)}</span>
            <span class="forward-dest-sub">${s.membersCount || 1} membre(s)</span>
          </div>
          <button type="button" class="btn-forward-send" title="Envoyer">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>
          </button>
        </div>
      `;
      });
    }

    if (!html) {
      html = `<div style="text-align: center; color: #64748b; padding: 1.5rem; font-size: 0.85rem;">Aucun destinataire trouvé</div>`;
    }

    list.innerHTML = html;
  }

  function filterForwardDestinations(query) {
    renderForwardDestinations(query);
  }

  async function confirmForwardToFile(destType, destId, destName) {
    if (!window.currentForwardingFile) return;
    const file = window.currentForwardingFile;

    let payload = null;
    if (file.media_type === 'text' || (!file.media_url && !file.file_url)) {
      payload = {
        text: file.text || file.file_name || 'Message',
        is_forwarded: true
      };
    } else {
      payload = {
        type: file.media_type || file.file_type || 'file',
        url: file.media_url || file.file_url,
        fileName: file.file_name || file.text || 'Fichier',
        fileSize: file.file_size || null,
        is_forwarded: true
      };
      if (file.caption) payload.caption = file.caption;
    }

    const msgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    const isConnected = state.socket && state.socket.connected;

    if (destType === 'contact') {
      const msgRecord = {
        id: msgId,
        senderId: state.user.id,
        senderName: state.user.displayName || state.user.username,
        receiverId: destId,
        content: payload,
        is_forwarded: true,
        status: isConnected ? 'sent' : 'pending',
        timestamp: new Date().toISOString()
      };
      if (isConnected) {
        state.socket.emit('private_message', msgRecord);
      }
      if (state.directMessages[destId]) {
        state.directMessages[destId].push(msgRecord);
      }
      updateCachedContactPreview(destId, msgRecord, { unreadCount: 0 });
      if (typeof window.renderCurrentActiveTabFeed === 'function') window.renderCurrentActiveTabFeed();
      if (typeof window.updateAllTabsBadges === 'function') window.updateAllTabsBadges();
    } else if (destType === 'salon') {
      const msgRecord = {
        id: msgId,
        salonId: destId,
        senderId: state.user.id,
        senderName: state.user.displayName || state.user.username,
        content: payload,
        is_forwarded: true,
        status: isConnected ? 'sent' : 'pending',
        timestamp: new Date().toISOString()
      };
      if (isConnected) {
        state.socket.emit('salon_message', msgRecord);
      }
      if (state.salonMessages[destId]) {
        state.salonMessages[destId].push(msgRecord);
      }
      updateCachedSalonPreview(destId, msgRecord, { unreadCount: 0 });
      if (typeof window.renderCurrentActiveTabFeed === 'function') window.renderCurrentActiveTabFeed();
      if (typeof window.updateAllTabsBadges === 'function') window.updateAllTabsBadges();
    }

    if (window.closeModal) window.closeModal('modal-forward-file');
    if (typeof showToast === 'function') showToast(`Message transféré à ${destName} avec succès !`);
  }

  // Initialise Direct Form Submissions
  function initDirectForms() {
    const formContract = document.getElementById('form-create-direct-contract');
    if (formContract) {
      formContract.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!state.activeContact) return;

        const title = document.getElementById('contract-input-title')?.value || '';
        const amount = document.getElementById('contract-input-amount')?.value || '0';
        const currency = document.getElementById('contract-select-currency')?.value || 'FCFA';
        const deadline = document.getElementById('contract-input-deadline')?.value || '';
        const desc = document.getElementById('contract-input-desc')?.value || '';

        try {
          const res = await authFetch('/api/direct/contracts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contactId: state.activeContact.id,
              title,
              amount,
              currency,
              deadline,
              description: desc
            })
          });
          if (res.ok) {
            const data = await res.json();
            window.directModulesState.contracts = data.contracts || [];
            renderDirectContracts(window.directModulesState.contracts);
            formContract.reset();
            if (window.closeModal) window.closeModal('modal-direct-contract');
            if (typeof showToast === 'function') showToast('Micro-Contrat proposé avec succès');
            if (data.contractRecord && state.activeContact) {
              state.directMessages[state.activeContact.id] = state.directMessages[state.activeContact.id] || [];
              state.directMessages[state.activeContact.id].push(data.contractRecord);
              appendMessageToFeed(data.contractRecord, false, true);
            }
          }
        } catch (err) {
          console.error('[-] Error creating contract:', err);
        }
      });
    }

    const formDeadline = document.getElementById('form-create-direct-deadline');
    if (formDeadline) {
      formDeadline.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!state.activeContact) return;

        const title = document.getElementById('deadline-input-title')?.value || '';
        const type = document.getElementById('deadline-select-type')?.value || 'deadline';
        const dueDate = document.getElementById('deadline-input-date')?.value || '';
        const desc = document.getElementById('deadline-input-desc')?.value || '';

        try {
          const res = await authFetch('/api/direct/deadlines', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contactId: state.activeContact.id,
              title,
              type,
              dueDate,
              description: desc
            })
          });
          if (res.ok) {
            const data = await res.json();
            window.directModulesState.deadlines = data.deadlines || [];
            renderDirectDeadlines(window.directModulesState.deadlines);
            formDeadline.reset();
            if (window.closeModal) window.closeModal('modal-direct-deadlines');
            if (typeof showToast === 'function') showToast('Échéance planifiée avec rappel Push');
            if (data.deadlineRecord && state.activeContact) {
              state.directMessages[state.activeContact.id] = state.directMessages[state.activeContact.id] || [];
              state.directMessages[state.activeContact.id].push(data.deadlineRecord);
              appendMessageToFeed(data.deadlineRecord, false, true);
            }
          }
        } catch (err) {
          console.error('[-] Error creating deadline:', err);
        }
      });
    }

    const formPin = document.getElementById('form-create-direct-pin');
    if (formPin) {
      formPin.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!state.activeContact) return;

        const category = document.getElementById('pin-select-category')?.value || 'note';
        const title = document.getElementById('pin-input-title')?.value || '';
        const content = document.getElementById('pin-input-content')?.value || '';

        try {
          const res = await authFetch('/api/direct/pins', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contactId: state.activeContact.id,
              category,
              title,
              content
            })
          });
          if (res.ok) {
            const data = await res.json();
            window.directModulesState.pins = data.pins || [];
            renderDirectPins(window.directModulesState.pins);
            formPin.reset();
            if (typeof showToast === 'function') showToast('Épingle privée enregistrée');
          }
        } catch (err) {
          console.error('[-] Error creating pin:', err);
        }
      });
    }

    const formPayment = document.getElementById('form-create-direct-payment');
    if (formPayment) {
      formPayment.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!state.activeContact) return;

        const amount = document.getElementById('payment-input-amount')?.value || '';
        const currency = document.getElementById('payment-select-currency')?.value || 'FCFA';
        const method = document.getElementById('payment-select-method')?.value || 'Mobile Money';
        const reference = document.getElementById('payment-input-reference')?.value || '';
        const note = document.getElementById('payment-input-note')?.value || '';

        try {
          const res = await authFetch('/api/direct/payments', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contactId: state.activeContact.id,
              amount,
              currency,
              paymentMethod: method,
              reference,
              note
            })
          });
          if (res.ok) {
            const data = await res.json();
            window.directModulesState.payments = data.payments || [];
            renderDirectPayments(window.directModulesState.payments, window.directModulesState.contracts);
            formPayment.reset();
            if (window.closeModal) window.closeModal('modal-direct-payments');
            if (typeof showToast === 'function') showToast('Versement déclaré avec succès');
            if (data.paymentRecord && state.activeContact) {
              state.directMessages[state.activeContact.id] = state.directMessages[state.activeContact.id] || [];
              state.directMessages[state.activeContact.id].push(data.paymentRecord);
              appendMessageToFeed(data.paymentRecord, false, true);
            }
          }
        } catch (err) {
          console.error('[-] Error creating payment:', err);
        }
      });
    }
  }

  window.openDirectContractModal = openDirectContractModal;
  window.handleContractAction = handleContractAction;
  window.deleteDirectContract = deleteDirectContract;
  window.openDirectDeadlinesModal = openDirectDeadlinesModal;
  window.toggleDirectDeadline = toggleDirectDeadline;
  window.deleteDirectDeadline = deleteDirectDeadline;
  window.openDirectPrivacyModal = openDirectPrivacyModal;
  window.togglePrivacyShield = togglePrivacyShield;
  window.deleteDirectPin = deleteDirectPin;
  window.openDirectPaymentsModal = openDirectPaymentsModal;
  window.confirmDirectPayment = confirmDirectPayment;
  window.openDirectFilesModal = openDirectFilesModal;
  window.setDirectFilesCategory = setDirectFilesCategory;
  window.filterDirectFilesList = filterDirectFilesList;
  window.deleteDirectFile = deleteDirectFile;
  window.openForwardFileModal = openForwardFileModal;
  window.filterForwardDestinations = filterForwardDestinations;
  window.confirmForwardToFile = confirmForwardToFile;

  // ---------------- CONVERSATION CONTEXT MENU (Pin, Archive, Clear) ----------------
  let currentContextConv = null;

  window.openConversationMenu = function (type, id, title, event) {
    currentContextConv = { type, id, title };
    const menu = document.getElementById('conversation-context-menu');
    if (!menu) return;

    const isPinned = Boolean(state.pinned && state.pinned.has(String(id)));
    const isArchived = Boolean(state.archived && state.archived.has(String(id)));

    const pinLabel = document.getElementById('ctx-label-pin');
    if (pinLabel) pinLabel.textContent = isPinned ? 'Désépingler' : 'Épingler en haut';

    const archiveLabel = document.getElementById('ctx-label-archive');
    if (archiveLabel) archiveLabel.textContent = isArchived ? 'Désarchiver' : 'Archiver la discussion';

    const clickX = event.clientX || (event.touches && event.touches[0] ? event.touches[0].clientX : window.innerWidth / 2);
    const clickY = event.clientY || (event.touches && event.touches[0] ? event.touches[0].clientY : window.innerHeight / 2);

    // Position menu without overflowing viewport
    const menuWidth = 205;
    const menuHeight = 135;
    let posX = clickX;
    let posY = clickY;

    if (posX + menuWidth > window.innerWidth - 10) {
      posX = window.innerWidth - menuWidth - 10;
    }
    if (posY + menuHeight > window.innerHeight - 10) {
      posY = window.innerHeight - menuHeight - 10;
    }

    menu.style.left = `${Math.max(10, posX)}px`;
    menu.style.top = `${Math.max(10, posY)}px`;
    menu.style.display = 'flex';
  };

  window.closeConversationMenu = function () {
    const menu = document.getElementById('conversation-context-menu');
    if (menu) menu.style.display = 'none';
    currentContextConv = null;
  };

  document.addEventListener('click', (e) => {
    const menu = document.getElementById('conversation-context-menu');
    if (menu && menu.style.display !== 'none' && !menu.contains(e.target) && !e.target.closest('.btn-card-more')) {
      window.closeConversationMenu();
    }
  });

  window.togglePinCurrentConversation = function (e) {
    if (e) e.stopPropagation();
    if (!currentContextConv) return;
    const { id } = currentContextConv;
    const isPinned = state.pinned.has(String(id));
    if (isPinned) {
      state.pinned.delete(String(id));
      showToast('Discussion désépinglée.', 'info');
    } else {
      if (state.pinned.size >= 5) {
        showToast('Limite de 5 discussions épinglées atteinte.', 'warning');
        window.closeConversationMenu();
        return;
      }
      state.pinned.add(String(id));
      showToast('Discussion épinglée en haut 📌', 'success');
    }
    savePinnedConversations();
    window.closeConversationMenu();
    renderCurrentActiveTabFeed();
  };

  window.toggleArchiveCurrentConversation = function (e) {
    if (e) e.stopPropagation();
    if (!currentContextConv) return;
    const { id } = currentContextConv;
    const isArchived = state.archived.has(String(id));
    if (isArchived) {
      state.archived.delete(String(id));
      showToast('Discussion désarchivée.', 'info');
    } else {
      state.archived.add(String(id));
      state.pinned.delete(String(id));
      savePinnedConversations();
      showToast('Discussion archivée 🗄️', 'success');
    }
    saveArchivedConversations();
    window.closeConversationMenu();
    renderCurrentActiveTabFeed();
    updateAllTabsBadges();
  };

  window.confirmClearCurrentConversation = async function (e) {
    if (e) e.stopPropagation();
    if (!currentContextConv) return;
    const { type, id, title } = currentContextConv;
    window.closeConversationMenu();

    const confirmMsg = `Voulez-vous vraiment effacer l'historique de la discussion avec "${title}" ?`;
    const ok = await window.showConfirmDialog({
      title: 'Effacer la discussion ?',
      message: confirmMsg,
      confirmText: 'Effacer',
      danger: true
    });
    if (!ok) return;

    try {
      let payload = {};
      if (type === 'salon') payload = { salonId: id };
      else if (type === 'support') payload = { supportId: id };
      else payload = { contactId: id };

      const res = await authFetch('/api/messages/clear-conversation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (res.ok) {
        if (type === 'official') {
        if (typeof window.openOfficialAnnouncementsChannel === 'function') {
          window.openOfficialAnnouncementsChannel();
        }
      } else if (type === 'contact') {
          state.directMessages[id] = [];
          if (window.digiStore && state.user) {
            window.digiStore.clearMessagesForChat(state.user.id, id).catch(() => { });
          }
          if (state.activeContact && String(state.activeContact.id) === String(id)) {
            const feed = document.getElementById('messages-feed');
            if (feed) feed.innerHTML = '';
            showEmptyFeed(true, 'Discussion effacée. Écrivez un message pour relancer l\'échange.');
          }
        } else if (type === 'salon') {
          state.salonMessages[id] = [];
          if (window.digiStore) {
            window.digiStore.clearMessagesForSalon(id).catch(() => { });
          }
          if (state.activeSalon && String(state.activeSalon.id) === String(id)) {
            const feed = document.getElementById('messages-feed');
            if (feed) feed.innerHTML = '';
            showEmptyFeed(true, 'Historique du salon effacé.');
          }
        } else if (type === 'support') {
          state.supportMessages[id] = [];
          state.supportConversations = (state.supportConversations || []).filter(c => String(c.sender_id) !== String(id));
          if (state.activeSupportSession && String(state.activeSupportSession) === String(id)) {
            state.activeSupportSession = null;
            const feed = document.getElementById('messages-feed');
            if (feed) feed.innerHTML = '';
            showEmptyFeed(true, 'Ticket SOS effacé.');
          }
        }
        showToast('Discussion effacée avec succès 🗑️', 'success');
        renderCurrentActiveTabFeed();
        updateAllTabsBadges();
      } else {
        showToast(data.error || 'Erreur lors de la suppression.', 'error');
      }
    } catch (err) {
      showToast('Erreur réseau lors de la suppression.', 'error');
    }
  };

  /* =======================================================
     IN-CHAT MESSAGE SEARCH MODULE (Retractable Bar / Ctrl+F)
     Zero border, sovereign, instant DOM highlighting + Deep history
     ======================================================= */

  let inChatSearchState = {
    isOpen: false,
    matches: [],
    currentIndex: -1,
    query: '',
    debounceTimer: null
  };

  function clearSearchHighlights() {
    const container = document.getElementById('messages-feed');
    if (!container) return;
    const marks = container.querySelectorAll('mark.chat-search-match');
    marks.forEach(mark => {
      const parent = mark.parentNode;
      if (parent) {
        parent.replaceChild(document.createTextNode(mark.textContent), mark);
        parent.normalize();
      }
    });
  }

  function highlightSearchMatches(query) {
    clearSearchHighlights();
    if (!query || !query.trim()) return [];

    const container = document.getElementById('messages-feed');
    if (!container) return [];

    const textNodes = [];
    const bubbles = container.querySelectorAll('.msg-bubble');

    bubbles.forEach(bubble => {
      const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          if (parent.closest('.msg-meta') ||
            parent.closest('.msg-actions') ||
            parent.closest('.media-download-overlay') ||
            parent.closest('.voice-main-content') ||
            parent.closest('.msg-deleted-badge') ||
            parent.closest('.msg-text-short') ||
            parent.closest('.msg-read-more-btn')) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
      }, false);

      let n;
      while ((n = walker.nextNode())) {
        textNodes.push(n);
      }
    });

    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(${escaped})`, 'gi');
    const matches = [];

    textNodes.forEach(node => {
      const val = node.nodeValue;
      if (regex.test(val)) {
        const frag = document.createDocumentFragment();
        let lastIndex = 0;
        regex.lastIndex = 0;
        let match;
        while ((match = regex.exec(val)) !== null) {
          if (match.index > lastIndex) {
            frag.appendChild(document.createTextNode(val.substring(lastIndex, match.index)));
          }
          const m = document.createElement('mark');
          m.className = 'chat-search-match';
          m.textContent = match[0];
          frag.appendChild(m);
          matches.push(m);
          lastIndex = regex.lastIndex;
        }
        if (lastIndex < val.length) {
          frag.appendChild(document.createTextNode(val.substring(lastIndex)));
        }
        if (node.parentNode) {
          node.parentNode.replaceChild(frag, node);
        }
      }
    });

    return matches;
  }

  window.toggleInChatSearch = function () {
    const bar = document.getElementById('in-chat-search-bar');
    const input = document.getElementById('in-chat-search-input');
    if (!bar) return;

    if (inChatSearchState.isOpen) {
      window.closeInChatSearch();
    } else {
      bar.style.display = 'block';
      inChatSearchState.isOpen = true;
      if (input) {
        const selected = window.getSelection ? window.getSelection().toString().trim() : '';
        if (selected && selected.length < 50) {
          input.value = selected;
        }
        input.focus();
        input.select();
        if (input.value.trim()) {
          performInChatSearch(input.value.trim());
        }
      }
    }
  };

  window.closeInChatSearch = function () {
    const bar = document.getElementById('in-chat-search-bar');
    const input = document.getElementById('in-chat-search-input');
    const counter = document.getElementById('in-chat-search-counter');
    const serverResults = document.getElementById('in-chat-server-results');

    clearSearchHighlights();

    if (bar) bar.style.display = 'none';
    if (serverResults) {
      serverResults.style.display = 'none';
      serverResults.innerHTML = '';
    }
    if (counter) counter.textContent = '';
    if (input) input.value = '';

    inChatSearchState.isOpen = false;
    inChatSearchState.matches = [];
    inChatSearchState.currentIndex = -1;
    inChatSearchState.query = '';
    if (inChatSearchState.debounceTimer) clearTimeout(inChatSearchState.debounceTimer);
  };

  window.navigateInChatSearch = function (direction = 1) {
    const matches = inChatSearchState.matches;
    if (!matches || matches.length === 0) return;

    if (inChatSearchState.currentIndex >= 0 && matches[inChatSearchState.currentIndex]) {
      matches[inChatSearchState.currentIndex].classList.remove('current-active');
    }

    let nextIdx = inChatSearchState.currentIndex + direction;
    if (nextIdx >= matches.length) nextIdx = 0;
    if (nextIdx < 0) nextIdx = matches.length - 1;

    inChatSearchState.currentIndex = nextIdx;
    const currentMatch = matches[nextIdx];
    if (currentMatch) {
      if (typeof window.expandCollapsibleForElement === 'function') {
        window.expandCollapsibleForElement(currentMatch);
      }
      currentMatch.classList.add('current-active');
      const feed = document.getElementById('messages-feed');
      if (feed) {
        const row = currentMatch.closest('.message-row') || currentMatch;
        const targetTop = row.offsetTop - (feed.clientHeight / 2) + (row.clientHeight / 2);
        feed.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      }
      currentMatch.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    const counter = document.getElementById('in-chat-search-counter');
    if (counter) {
      counter.textContent = `${nextIdx + 1}/${matches.length}`;
    }
  };

  function performInChatSearch(query) {
    inChatSearchState.query = query;
    const counter = document.getElementById('in-chat-search-counter');

    if (!query || query.trim().length === 0) {
      clearSearchHighlights();
      inChatSearchState.matches = [];
      inChatSearchState.currentIndex = -1;
      if (counter) counter.textContent = '';
      const serverResults = document.getElementById('in-chat-server-results');
      if (serverResults) {
        serverResults.style.display = 'none';
        serverResults.innerHTML = '';
      }
      return;
    }

    // 1. Instant local DOM highlight
    const matches = highlightSearchMatches(query);
    inChatSearchState.matches = matches;

    if (matches.length > 0) {
      inChatSearchState.currentIndex = 0;
      if (typeof window.expandCollapsibleForElement === 'function') {
        window.expandCollapsibleForElement(matches[0]);
      }
      matches[0].classList.add('current-active');
      const feed = document.getElementById('messages-feed');
      if (feed) {
        const row = matches[0].closest('.message-row') || matches[0];
        const targetTop = row.offsetTop - (feed.clientHeight / 2) + (row.clientHeight / 2);
        feed.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      }
      matches[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (counter) counter.textContent = `1/${matches.length}`;
    } else {
      inChatSearchState.currentIndex = -1;
      if (counter) counter.textContent = '0/0';
    }

    // 2. Query deep server history if search string >= 2 chars
    if (query.trim().length >= 2) {
      triggerDeepServerSearch(query.trim());
    } else {
      const serverResults = document.getElementById('in-chat-server-results');
      if (serverResults) {
        serverResults.style.display = 'none';
        serverResults.innerHTML = '';
      }
    }
  }

  async function triggerDeepServerSearch(query) {
    let contactId = null;
    let salonId = null;

    if (state.activeSalon) {
      salonId = state.activeSalon.id;
    } else if (state.activeContact) {
      contactId = state.activeContact.id;
    } else {
      return;
    }

    const serverResults = document.getElementById('in-chat-server-results');
    if (!serverResults) return;

    try {
      const params = new URLSearchParams({ q: query });
      if (salonId) params.append('salonId', salonId);
      else if (contactId) params.append('contactId', contactId);

      const res = await authFetch(`/api/messages/search?${params.toString()}`);
      if (!res.ok) return;

      const data = await res.json();
      const serverMsgs = data.messages || [];

      if (serverMsgs.length === 0) {
        if (inChatSearchState.matches.length === 0) {
          serverResults.innerHTML = '<div style="padding: 6px 10px; font-size: 0.75rem; color: #64748b; text-align: center;">Aucun message trouvé dans l’historique</div>';
          serverResults.style.display = 'flex';
        } else {
          serverResults.style.display = 'none';
        }
        return;
      }

      serverResults.innerHTML = `
      <div style="font-size: 0.7rem; font-weight: 700; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.5px; padding: 2px 6px;">
        ${serverMsgs.length} résultat${serverMsgs.length > 1 ? 's' : ''} dans l'historique :
      </div>
      ${serverMsgs.map(msg => {
        let snippet = msg.content || '';
        try {
          const parsed = JSON.parse(snippet);
          if (parsed && parsed.text) snippet = parsed.text;
          else if (parsed && parsed.type === 'sticker') snippet = parsed.name ? `[Sticker · ${parsed.name}]` : '[Sticker]';
          else if (parsed && parsed.type) snippet = `[${parsed.type}]`;
        } catch (e) { }

        const timeStr = msg.timestamp ? safeParseDate(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        const sender = msg.sender_name || (String(msg.sender_id) === String(state.user ? state.user.id : '') ? 'Vous' : 'Membre');

        return `
          <div class="in-chat-server-item" onclick="window.jumpToOlderSearchResult('${msg.id}')" title="Aller à ce message">
            <div class="in-chat-server-item-header">
              <span style="font-weight: 600; color: #cbd5e1;">${escapeHtml(sender)}</span>
              <span>${timeStr}</span>
            </div>
            <div class="in-chat-server-item-text">${escapeHtml(snippet)}</div>
          </div>
        `;
      }).join('')}
    `;
      serverResults.style.display = 'flex';

    } catch (err) {
      console.error('[-] Error fetching server in-chat search:', err);
    }
  }

  window.jumpToOlderSearchResult = async function (messageId) {
    const serverResults = document.getElementById('in-chat-server-results');
    if (serverResults) serverResults.style.display = 'none';

    if (typeof window.jumpToPinnedMessage === 'function') {
      await window.jumpToPinnedMessage(messageId);
      if (inChatSearchState.query) {
        setTimeout(() => {
          inChatSearchState.matches = highlightSearchMatches(inChatSearchState.query);
          const counter = document.getElementById('in-chat-search-counter');
          if (counter && inChatSearchState.matches.length > 0) {
            counter.textContent = `${inChatSearchState.currentIndex + 1 || 1}/${inChatSearchState.matches.length}`;
          }
        }, 300);
      }
    }
  };

  function initInChatSearchEvents() {
    const input = document.getElementById('in-chat-search-input');
    if (input) {
      input.addEventListener('input', (e) => {
        const q = e.target.value;
        if (inChatSearchState.debounceTimer) clearTimeout(inChatSearchState.debounceTimer);
        inChatSearchState.debounceTimer = setTimeout(() => {
          performInChatSearch(q);
        }, 180);
      });

      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (e.shiftKey) {
            window.navigateInChatSearch(-1);
          } else {
            window.navigateInChatSearch(1);
          }
        } else if (e.key === 'Escape') {
          e.preventDefault();
          window.closeInChatSearch();
        }
      });
    }

    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
        const isChatActive = Boolean(state.activeContact || state.activeSalon);
        if (isChatActive) {
          e.preventDefault();
          window.toggleInChatSearch();
        }
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initInChatSearchEvents);
  } else {
    initInChatSearchEvents();
  }

  // ====================================================
  // User Profile & Avatar Management (WhatsApp Style)
  // ====================================================
  window._pendingAvatarBlob = null;

  window.openUserProfileModal = function () {
    if (!state.user) return;
    if (typeof window.closeSidebarMoreMenu === 'function') window.closeSidebarMoreMenu();

    const modal = document.getElementById('modal-user-profile');
    if (!modal) return;

    const displayName = state.user.displayName || state.user.username || '';
    const username = state.user.username || '';
    const role = state.user.role === 'admin' ? 'Administrateur' : 'Membre';
    const initial = (displayName || username || '?').charAt(0).toUpperCase();
    const avatarUrl = state.user.avatarUrl || state.user.avatar_url;

    const nameInput = document.getElementById('input-profile-displayname');
    if (nameInput) nameInput.value = displayName;

    const privacySelect = document.getElementById('select-profile-privacy-last-seen');
    if (privacySelect) {
      privacySelect.value = state.user.privacyLastSeen || state.user.privacy_last_seen || 'contacts';
    }

    const usernameEl = document.getElementById('profile-display-username');
    if (usernameEl) usernameEl.textContent = `@${username}`;

    const roleEl = document.getElementById('profile-display-role');
    if (roleEl) roleEl.textContent = role;

    const letterEl = document.getElementById('profile-avatar-letter');
    const imgEl = document.getElementById('profile-avatar-img');
    const removeBtn = document.getElementById('btn-profile-remove-photo');

    if (letterEl) letterEl.textContent = initial;
    window._pendingAvatarBlob = null;

    if (avatarUrl) {
      if (imgEl) {
        imgEl.src = avatarUrl;
        imgEl.style.display = 'block';
      }
      if (letterEl) letterEl.style.display = 'none';
      if (removeBtn) removeBtn.style.display = 'inline-flex';
    } else {
      if (imgEl) {
        imgEl.src = '';
        imgEl.style.display = 'none';
      }
      if (letterEl) letterEl.style.display = 'block';
      if (removeBtn) removeBtn.style.display = 'none';
    }

    const debugBtn = document.getElementById('btn-toggle-debug-profile');
    if (debugBtn) {
      const isDebugActive = localStorage.getItem('digicom_debug') === 'true';
      debugBtn.textContent = isDebugActive ? '❌ Désactiver la console diagnostic' : '🛠️ Activer la console de diagnostic';
      debugBtn.style.color = isDebugActive ? '#ef4444' : '#64748b';
    }

    modal.style.display = 'flex';
  };

  let _profileHeaderClicks = 0;
  let _profileHeaderTimer = null;
  window.handleProfileHeaderClick = function () {
    _profileHeaderClicks++;
    clearTimeout(_profileHeaderTimer);
    _profileHeaderTimer = setTimeout(() => { _profileHeaderClicks = 0; }, 1500);
    if (_profileHeaderClicks >= 5) {
      _profileHeaderClicks = 0;
      window.toggleDebugMode();
    }
  };

  window.closeUserProfileModal = function () {
    const modal = document.getElementById('modal-user-profile');
    if (modal) modal.style.display = 'none';
    window._pendingAvatarBlob = null;
    const fileInput = document.getElementById('input-profile-avatar-file');
    if (fileInput) fileInput.value = '';
  };

  window.openAboutModal = function () {
    const modal = document.getElementById('modal-about-digicom');
    if (modal) modal.style.display = 'flex';
  };

  window.closeAboutModal = function () {
    const modal = document.getElementById('modal-about-digicom');
    if (modal) modal.style.display = 'none';
  };

  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      const aboutModal = document.getElementById('modal-about-digicom');
      if (aboutModal && aboutModal.style.display === 'flex') {
        window.closeAboutModal();
      }
    }
  });

  // Client-side lightweight image crop & compression for mobile efficiency
  window.handleProfileAvatarSelect = function (file) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      alert('Veuillez sélectionner un fichier image valide (JPG, PNG ou WebP).');
      return;
    }

    const reader = new FileReader();
    reader.onload = function (e) {
      const img = new Image();
      img.onload = function () {
        const maxDim = 320;
        let w = img.width;
        let h = img.height;
        const minSide = Math.min(w, h);
        const sx = (w - minSide) / 2;
        const sy = (h - minSide) / 2;

        const canvas = document.createElement('canvas');
        canvas.width = maxDim;
        canvas.height = maxDim;
        const ctx = canvas.getContext('2d');
        // Circular clipping for circular avatar badge
        ctx.beginPath();
        ctx.arc(maxDim / 2, maxDim / 2, maxDim / 2, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, maxDim, maxDim);

        canvas.toBlob((blob) => {
          if (!blob) return;
          window._pendingAvatarBlob = blob;
          const previewUrl = URL.createObjectURL(blob);
          const imgEl = document.getElementById('profile-avatar-img');
          const letterEl = document.getElementById('profile-avatar-letter');
          const removeBtn = document.getElementById('btn-profile-remove-photo');
          if (imgEl) {
            imgEl.src = previewUrl;
            imgEl.style.display = 'block';
          }
          if (letterEl) letterEl.style.display = 'none';
          if (removeBtn) removeBtn.style.display = 'inline-flex';
        }, 'image/webp', 0.85);
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  };

  window.saveUserProfile = async function () {
    if (!state.user) return;
    const saveBtn = document.getElementById('btn-save-profile');
    const nameInput = document.getElementById('input-profile-displayname');
    const newName = nameInput ? nameInput.value.trim() : '';

    if (!newName) {
      alert('Le nom d\'affichage ne peut pas être vide.');
      return;
    }

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = '<span>Enregistrement...</span>';
    }

    try {
      let updatedAvatarUrl = state.user.avatarUrl || state.user.avatar_url;

      // 1. Upload avatar if pending
      if (window._pendingAvatarBlob) {
        const formData = new FormData();
        formData.append('avatar', window._pendingAvatarBlob, 'avatar.webp');
        const avRes = await authFetch('/api/user/avatar', {
          method: 'POST',
          body: formData
        });
        if (avRes.ok) {
          const avData = await avRes.json();
          if (avData && avData.avatarUrl) {
            updatedAvatarUrl = avData.avatarUrl;
          }
        } else {
          const err = await avRes.json().catch(() => ({}));
          alert(err.error || 'Erreur lors du téléversement de la photo.');
        }
      }

      const privacySelect = document.getElementById('select-profile-privacy-last-seen');
      const newPrivacy = privacySelect ? privacySelect.value : 'contacts';

      // 2. Update display name or privacy if changed
      if (newName !== (state.user.displayName || state.user.username) || newPrivacy !== (state.user.privacyLastSeen || state.user.privacy_last_seen || 'contacts')) {
        const profRes = await authFetch('/api/user/profile', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ displayName: newName, privacyLastSeen: newPrivacy })
        });
        if (!profRes.ok) {
          const err = await profRes.json().catch(() => ({}));
          alert(err.error || 'Erreur lors de la mise à jour du profil.');
        }
      }

      // 3. Update local state
      state.user.displayName = newName;
      state.user.privacyLastSeen = newPrivacy;
      state.user.privacy_last_seen = newPrivacy;
      state.user.avatarUrl = updatedAvatarUrl;
      state.user.avatar_url = updatedAvatarUrl;
      localStorage.setItem('digicom_user', JSON.stringify(state.user));

      updateCurrentUserUI();
      window.closeUserProfileModal();
      if (typeof showToast === 'function') {
        showToast('Profil mis à jour avec succès');
      }
    } catch (err) {
      console.error('[-] Error saving user profile:', err);
      alert('Erreur lors de l\'enregistrement : ' + err.message);
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.innerHTML = '<span>Enregistrer</span>';
      }
    }
  };

  window.removeUserAvatar = async function () {
    const isConfirmed = await window.showConfirmDialog({
      title: 'Supprimer la photo ?',
      message: 'Voulez-vous supprimer votre photo de profil ?',
      confirmText: 'Supprimer',
      cancelText: 'Annuler',
      danger: true
    });
    if (!isConfirmed) return;
    try {
      const res = await authFetch('/api/user/avatar', { method: 'DELETE' });
      if (res.ok) {
        state.user.avatarUrl = null;
        state.user.avatar_url = null;
        localStorage.setItem('digicom_user', JSON.stringify(state.user));
        window._pendingAvatarBlob = null;

        const imgEl = document.getElementById('profile-avatar-img');
        const letterEl = document.getElementById('profile-avatar-letter');
        const removeBtn = document.getElementById('btn-profile-remove-photo');
        const initial = (state.user.displayName || state.user.username || '?').charAt(0).toUpperCase();

        if (imgEl) {
          imgEl.src = '';
          imgEl.style.display = 'none';
        }
        if (letterEl) {
          letterEl.textContent = initial;
          letterEl.style.display = 'block';
        }
        if (removeBtn) removeBtn.style.display = 'none';

        updateCurrentUserUI();
        if (typeof showToast === 'function') {
          showToast('Photo de profil supprimée');
        }
      } else {
        alert('Erreur lors de la suppression de la photo.');
      }
    } catch (err) {
      console.error('[-] Error deleting avatar:', err);
    }
  };

  // Hook file input listener
  document.addEventListener('DOMContentLoaded', () => {
    const inputAvatarFile = document.getElementById('input-profile-avatar-file');
    if (inputAvatarFile) {
      inputAvatarFile.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (file) window.handleProfileAvatarSelect(file);
      });
    }
  });
  if (document.readyState !== 'loading') {
    const inputAvatarFile = document.getElementById('input-profile-avatar-file');
    if (inputAvatarFile) {
      inputAvatarFile.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (file) window.handleProfileAvatarSelect(file);
      });
    }
  }

  // ---------------- MOBILE DEVTOOLS & DIAGNOSTIC CONSOLE (ERUDA) ----------------
  function loadErudaDebugger(autoOpen = false) {
    if (window.eruda) {
      if (autoOpen && typeof window.eruda.show === 'function') {
        window.eruda.show();
      }
      return;
    }
    const script = document.createElement('script');
    script.src = '/js/eruda.min.js';
    script.onload = () => {
      if (window.eruda && typeof window.eruda.init === 'function') {
        window.eruda.init({
          tool: ['console', 'elements', 'network', 'resources', 'info'],
          defaults: {
            theme: 'Dark'
          }
        });
        console.log('%c[*] DigiCom Console de Diagnostic Active', 'color: #10b981; font-weight: bold; font-size: 13px;');
        console.log('App: DigiCom (Mode Diagnostic)');
        console.log('User-Agent:', navigator.userAgent);
        console.log('Résolution Viewport:', window.innerWidth + 'x' + window.innerHeight, '| Ratio Pixels:', window.devicePixelRatio);
        console.log('Réseau en ligne:', navigator.onLine);
        console.log('Statut WebSocket:', Boolean(state.socket && state.socket.connected));
        console.log('Utilisateur Actif:', state.user ? (state.user.username + ' (ID: ' + state.user.id + ')') : 'Non connecté');

        const debugBtn = document.getElementById('btn-toggle-debug-profile');
        if (debugBtn) {
          debugBtn.textContent = '❌ Désactiver la console diagnostic';
          debugBtn.style.color = '#ef4444';
        }

        if (autoOpen && typeof window.eruda.show === 'function') {
          setTimeout(() => window.eruda.show(), 350);
        }
      }
    };
    script.onerror = () => {
      console.error('[-] Impossible de charger la console Eruda.');
    };
    document.head.appendChild(script);
  }

  function toggleDebugMode() {
    const isDebugActive = localStorage.getItem('digicom_debug') === 'true';
    if (isDebugActive) {
      localStorage.removeItem('digicom_debug');
      if (window.eruda && typeof window.eruda.destroy === 'function') {
        window.eruda.destroy();
        window.eruda = null;
      }
      const debugBtn = document.getElementById('btn-toggle-debug-profile');
      if (debugBtn) {
        debugBtn.textContent = '🛠️ Activer la console de diagnostic';
        debugBtn.style.color = '#64748b';
      }
      alert('Mode Diagnostic désactivé.');
    } else {
      localStorage.setItem('digicom_debug', 'true');
      loadErudaDebugger(true);
      alert('Console de diagnostic activée !\n\nTouchez la bulle d\'outils flottante en bas à droite pour ouvrir la console et inspecter les erreurs.');
    }
  }
  window.toggleDebugMode = toggleDebugMode;
  window.loadErudaDebugger = loadErudaDebugger;

  // Auto-check at startup for ?debug=true or persistent debug flag
  (function checkDebugParam() {
    try {
      const params = new URLSearchParams(window.location.search);
      const debug = params.get('debug');
      if (debug === 'false' || debug === '0' || debug === 'off') {
        localStorage.removeItem('digicom_debug');
        return;
      }
      if (debug === 'true' || debug === '1' || debug === 'on' || localStorage.getItem('digicom_debug') === 'true') {
        localStorage.setItem('digicom_debug', 'true');
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', () => loadErudaDebugger(false));
        } else {
          loadErudaDebugger(false);
        }
      }
    } catch (e) { }
  })();

  // ====================================================
  // Custom Wallpaper & Background Customization System
  // ====================================================

  window.openWallpaperModal = function () {
    if (typeof window.closeSidebarMoreMenu === 'function') window.closeSidebarMoreMenu();
    const modal = document.getElementById('chat-wallpaper-modal');
    if (!modal) return;

    const currentPreset = localStorage.getItem('digicom_wallpaper_preset') || 'doodle-default';
    const customImg = localStorage.getItem('digicom_wallpaper_custom_img');
    const opacityVal = localStorage.getItem('digicom_wallpaper_opacity') || '82';

    // Highlight active preset
    const presetItems = document.querySelectorAll('.wallpaper-preset-item');
    presetItems.forEach(item => {
      if (item.dataset.preset === currentPreset) item.classList.add('active');
      else item.classList.remove('active');
    });

    // Custom preview row
    const previewRow = document.getElementById('wallpaper-custom-preview-row');
    const previewImg = document.getElementById('wallpaper-custom-preview-img');
    if (customImg && previewRow && previewImg) {
      previewImg.src = customImg;
      previewRow.style.display = 'flex';
    } else if (previewRow) {
      previewRow.style.display = 'none';
    }

    // Slider val
    const slider = document.getElementById('wallpaper-dim-slider');
    const opacityValEl = document.getElementById('wallpaper-opacity-val');
    if (slider) slider.value = opacityVal;
    if (opacityValEl) opacityValEl.textContent = opacityVal + '%';

    if (typeof showModal === 'function') showModal('chat-wallpaper-modal');
    else modal.style.display = 'flex';
  };

  window.selectWallpaperPreset = function (presetKey) {
    localStorage.setItem('digicom_wallpaper_preset', presetKey);
    const presetItems = document.querySelectorAll('.wallpaper-preset-item');
    presetItems.forEach(item => {
      if (item.dataset.preset === presetKey) item.classList.add('active');
      else item.classList.remove('active');
    });
    window.applyWallpaperSettings();
  };

  window.handleCustomWallpaperUpload = function (event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      if (typeof showToast === 'function') showToast('Veuillez sélectionner un fichier image valide.', 'error');
      return;
    }

    const reader = new FileReader();
    reader.onload = function (e) {
      const img = new Image();
      img.onload = function () {
        // Ultra-light compression using Canvas for fast load and minimal localStorage footprint (~100 KB)
        const compressCanvas = (maxDim, quality) => {
          let w = img.width;
          let h = img.height;
          if (w > maxDim || h > maxDim) {
            if (w > h) {
              h = Math.round((h * maxDim) / w);
              w = maxDim;
            } else {
              w = Math.round((w * maxDim) / h);
              h = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          try {
            return canvas.toDataURL('image/webp', quality);
          } catch (err) {
            return canvas.toDataURL('image/jpeg', quality);
          }
        };

        let compressedDataUrl = compressCanvas(1080, 0.65);

        try {
          localStorage.setItem('digicom_wallpaper_custom_img', compressedDataUrl);
          localStorage.setItem('digicom_wallpaper_preset', 'custom');
        } catch (err) {
          console.warn('[-] Premier essai de stockage echoue, tentative secours ultra-compressee...', err);
          try {
            // Secours ultra-léger (~50 KB)
            compressedDataUrl = compressCanvas(720, 0.45);
            localStorage.setItem('digicom_wallpaper_custom_img', compressedDataUrl);
            localStorage.setItem('digicom_wallpaper_preset', 'custom');
          } catch (err2) {
            console.error('[-] Storage quota exceeded even after heavy compression:', err2);
            if (typeof showToast === 'function') showToast('Stockage navigateur plein. Supprimez des données pour libérer de l\'espace.', 'error');
            return;
          }
        }

        const previewRow = document.getElementById('wallpaper-custom-preview-row');
        const previewImg = document.getElementById('wallpaper-custom-preview-img');
        if (previewRow && previewImg) {
          previewImg.src = compressedDataUrl;
          previewRow.style.display = 'flex';
        }

        const presetItems = document.querySelectorAll('.wallpaper-preset-item');
        presetItems.forEach(item => item.classList.remove('active'));

        window.applyWallpaperSettings();
        if (typeof showToast === 'function') showToast('Fond d\'écran personnalisé appliqué avec succès !', 'success');
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  };

  window.removeCustomWallpaper = function () {
    localStorage.removeItem('digicom_wallpaper_custom_img');
    localStorage.setItem('digicom_wallpaper_preset', 'doodle-default');
    const previewRow = document.getElementById('wallpaper-custom-preview-row');
    if (previewRow) previewRow.style.display = 'none';

    const presetItems = document.querySelectorAll('.wallpaper-preset-item');
    presetItems.forEach(item => {
      if (item.dataset.preset === 'doodle-default') item.classList.add('active');
      else item.classList.remove('active');
    });

    window.applyWallpaperSettings();
    if (typeof showToast === 'function') showToast('Image personnalisée supprimée.', 'info');
  };

  window.updateWallpaperDimOpacity = function (val) {
    localStorage.setItem('digicom_wallpaper_opacity', val);
    const opacityValEl = document.getElementById('wallpaper-opacity-val');
    if (opacityValEl) opacityValEl.textContent = val + '%';
    window.applyWallpaperSettings();
  };

  window.resetWallpaperToDefault = function () {
    localStorage.removeItem('digicom_wallpaper_custom_img');
    localStorage.setItem('digicom_wallpaper_preset', 'doodle-default');
    localStorage.setItem('digicom_wallpaper_opacity', '82');

    const previewRow = document.getElementById('wallpaper-custom-preview-row');
    if (previewRow) previewRow.style.display = 'none';

    const slider = document.getElementById('wallpaper-dim-slider');
    const opacityValEl = document.getElementById('wallpaper-opacity-val');
    if (slider) slider.value = 82;
    if (opacityValEl) opacityValEl.textContent = '82%';

    const presetItems = document.querySelectorAll('.wallpaper-preset-item');
    presetItems.forEach(item => {
      if (item.dataset.preset === 'doodle-default') item.classList.add('active');
      else item.classList.remove('active');
    });

    window.applyWallpaperSettings();
    if (typeof showToast === 'function') showToast('Fond d\'écran réinitialisé.', 'info');
  };

  window.applyWallpaperSettings = function () {
    const bentoChat = document.querySelector('.bento-chat');
    if (!bentoChat) return;

    const preset = localStorage.getItem('digicom_wallpaper_preset') || 'doodle-default';
    const customImg = localStorage.getItem('digicom_wallpaper_custom_img');
    const dimVal = parseInt(localStorage.getItem('digicom_wallpaper_opacity') || '82', 10);
    const opacityRatio = (dimVal / 100).toFixed(2);
    const secondaryRatio = Math.min(1, (dimVal / 100 + 0.08)).toFixed(2);

    if (preset === 'custom' && customImg) {
      bentoChat.style.backgroundImage = `radial-gradient(circle at 50% 50%, rgba(11, 20, 26, ${opacityRatio}) 0%, rgba(11, 20, 26, ${secondaryRatio}) 100%), url("${customImg}")`;
      bentoChat.style.backgroundRepeat = 'no-repeat';
      bentoChat.style.backgroundSize = 'cover';
      bentoChat.style.backgroundColor = '#0b141a';
    } else if (preset === 'dark-pure') {
      bentoChat.style.backgroundImage = 'none';
      bentoChat.style.backgroundColor = '#0b141a';
    } else if (preset === 'night-gradient') {
      bentoChat.style.backgroundImage = `radial-gradient(circle at 50% 50%, rgba(15, 23, 42, ${opacityRatio}) 0%, rgba(2, 6, 23, ${secondaryRatio}) 100%)`;
      bentoChat.style.backgroundColor = '#020617';
    } else if (preset === 'emerald-doodle') {
      bentoChat.style.backgroundColor = '#022c22';
      bentoChat.style.backgroundImage = `radial-gradient(circle at 50% 50%, rgba(2, 44, 34, ${opacityRatio}) 0%, rgba(2, 44, 34, ${secondaryRatio}) 100%), url('/img/bubble.webp')`;
      bentoChat.style.backgroundRepeat = 'repeat';
      bentoChat.style.backgroundSize = (window.innerWidth <= 768) ? '380px' : '400px';
    } else {
      // Default: Doodle Officiel
      bentoChat.style.backgroundColor = '#0b141a';
      bentoChat.style.backgroundImage = `radial-gradient(circle at 50% 50%, rgba(11, 20, 26, ${opacityRatio}) 0%, rgba(11, 20, 26, ${secondaryRatio}) 100%), url('/img/bubble.webp')`;
      bentoChat.style.backgroundRepeat = 'repeat';
      bentoChat.style.backgroundSize = (window.innerWidth <= 768) ? '380px' : '400px';
    }
  };

  // Auto-apply saved wallpaper on load
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      setTimeout(window.applyWallpaperSettings, 100);
    });
  } else {
    setTimeout(window.applyWallpaperSettings, 100);
  }

  /* ==========================================================================
     SALON FLOATING MEETING CONTROLLER (APPROCHE B - IN-DOM OVERLAY & DOCUMENT PIP)
     ========================================================================== */

  const salonMeetingState = {
    api: null,
    activeSalonId: null,
    roomName: null,
    isMinimized: false,
    isExpanded: false,
    docPipWindow: null,
    isStarting: false
  };

  let jitsiScriptLoadingPromise = null;
  function loadJitsiScript() {
    if (window.JitsiMeetExternalAPI) return Promise.resolve();
    if (jitsiScriptLoadingPromise) return jitsiScriptLoadingPromise;

    jitsiScriptLoadingPromise = new Promise((resolve, reject) => {
      const meetDomain = 'meet.digiroys.app';
      const existing = document.querySelector('script[src*="/external_api.js"]');
      if (existing) {
        if (window.JitsiMeetExternalAPI) {
          resolve();
        } else {
          existing.addEventListener('load', () => resolve(), { once: true });
          existing.addEventListener('error', (e) => reject(new Error('Erreur de chargement Jitsi API')), { once: true });
        }
        return;
      }
      const script = document.createElement('script');
      script.src = `https://${meetDomain}/external_api.js`;
      script.async = true;
      script.onload = () => {
        console.log('[+] Jitsi external API loaded successfully from ' + meetDomain);
        resolve();
      };
      script.onerror = (err) => {
        console.error('[-] Failed to load Jitsi external API from ' + meetDomain, err);
        jitsiScriptLoadingPromise = null;
        reject(new Error('Impossible de joindre le serveur de réunion (' + meetDomain + ').'));
      };
      document.head.appendChild(script);
    });
    return jitsiScriptLoadingPromise;
  }

  async function startOrToggleSalonMeeting() {
    if (!state.activeSalon) {
      if (typeof showToast === 'function') showToast('Veuillez d\'abord ouvrir un salon.');
      return;
    }
    const salon = state.activeSalon;

    // Si une réunion est déjà active pour ce salon, restaurer ou basculer
    if (salonMeetingState.api && salonMeetingState.activeSalonId === salon.id) {
      if (salonMeetingState.isMinimized) {
        restoreSalonMeeting();
      } else {
        minimizeSalonMeeting();
      }
      return;
    }

    if (salonMeetingState.isStarting) return;
    salonMeetingState.isStarting = true;

    try {
      if (typeof showToast === 'function') showToast('Démarrage de la réunion...');
      const token = state.token || (typeof localStorage !== 'undefined' ? localStorage.getItem('digicom_token') : null) || (typeof getCookie === 'function' ? getCookie('digicom_token') : null);
      const res = await fetch(`/api/salons/${salon.id}/meeting/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        }
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Erreur lors du démarrage de la réunion');
      }

      const data = await res.json();
      salonMeetingState.isHost = true;
      salonMeetingState.isHostSalonId = salon.id;
      await openSalonMeetingWindow(data.roomName, data.salonName || salon.name, salon.id);
    } catch (err) {
      console.error('[-] startOrToggleSalonMeeting error:', err);
      if (typeof showToast === 'function') showToast(err.message || 'Erreur réunion');
    } finally {
      salonMeetingState.isStarting = false;
    }
  }

  async function joinSalonMeeting(roomName, salonId) {
    if (!roomName) return;
    if (typeof window.stopMeetingRingtone === 'function') {
      window.stopMeetingRingtone();
    }

    // Si on n'est pas dans ce salon, changer de vue pour ouvrir le salon
    if (salonId && (!state.activeSalon || String(state.activeSalon.id) !== String(salonId))) {
      const targetSalon = Array.isArray(state.salons) && state.salons.find(s => String(s.id) === String(salonId));
      if (targetSalon && typeof selectSalon === 'function') {
        selectSalon(targetSalon);
      }
    }

    const salonTitle = (state.activeSalon && String(state.activeSalon.id) === String(salonId))
      ? state.activeSalon.name
      : 'Salon';

    await openSalonMeetingWindow(roomName, salonTitle, salonId || (state.activeSalon ? state.activeSalon.id : null));
  }

  function isCurrentUserMeetingHost(salonId) {
    if (salonMeetingState.isHost && salonMeetingState.activeSalonId === salonId) return true;
    if (salonMeetingState.isHostSalonId && String(salonMeetingState.isHostSalonId) === String(salonId)) return true;
    const currentUserId = state.user && state.user.id;
    if (!currentUserId) return false;
    if (state.salonMessages && state.salonMessages[salonId]) {
      const activeMeeting = [...state.salonMessages[salonId]].reverse().find(m => {
        try {
          const d = typeof m.content === 'object' ? m.content : JSON.parse(m.content);
          return d && d.type === 'meeting' && d.status !== 'ended';
        } catch (e) { return false; }
      });
      if (activeMeeting) {
        const parsed = typeof activeMeeting.content === 'object' ? activeMeeting.content : JSON.parse(activeMeeting.content);
        if (parsed.startedById && String(parsed.startedById) === String(currentUserId)) return true;
        if (activeMeeting.senderId && String(activeMeeting.senderId) === String(currentUserId)) return true;
        if (activeMeeting.sender_id && String(activeMeeting.sender_id) === String(currentUserId)) return true;
      }
    }
    return false;
  }

  async function openSalonMeetingWindow(roomName, salonTitle, salonId) {
    if (typeof window.stopMeetingRingtone === 'function') {
      window.stopMeetingRingtone();
    }
    try {
      // Si déjà dans cette salle et ouvert, simplement restaurer
      if (salonMeetingState.api && salonMeetingState.roomName === roomName) {
        restoreSalonMeeting();
        return;
      }

      // Si une autre réunion était en cours, fermer l'ancienne
      if (salonMeetingState.api) {
        closeSalonMeeting();
      }

      const floatingEl = document.getElementById('salon-floating-meeting');
      const pillEl = document.getElementById('salon-meeting-pill');
      const container = document.getElementById('jitsi-meet-container');
      const titleText = document.getElementById('salon-meeting-title-text');
      const pillText = document.getElementById('salon-meeting-pill-text');
      const btnDocPip = document.getElementById('btn-meeting-doc-pip');

      if (!floatingEl || !container) return;

      if (titleText) titleText.textContent = `Réunion • ${salonTitle || 'Salon'}`;
      if (pillText) pillText.textContent = `Réunion • ${salonTitle || 'Salon'}`;

      // Document Picture-in-Picture check
      if (btnDocPip) {
        if ('documentPictureInPicture' in window) {
          btnDocPip.style.display = 'inline-flex';
        } else {
          btnDocPip.style.display = 'none';
        }
      }

      // Charger l'API Jitsi
      await loadJitsiScript();

      container.replaceChildren(); // Safe DOM clear
      floatingEl.style.display = 'flex';
      floatingEl.classList.remove('expanded');
      if (pillEl) pillEl.style.display = 'none';

      salonMeetingState.isMinimized = false;
      salonMeetingState.isExpanded = false;
      salonMeetingState.activeSalonId = salonId;
      salonMeetingState.roomName = roomName;

      const myDisplayName = (state.user && (state.user.displayName || state.user.username)) || 'Membre';

      const isHost = isCurrentUserMeetingHost(salonId);
      salonMeetingState.isHost = isHost;

      const toolbarButtons = [
        'microphone', 'camera', 'desktop', 'fullscreen',
        'chat', 'raisehand', 'tileview'
      ];
      // Seul l'hôte dispose du bouton rouge raccrocher dans Jitsi !
      if (isHost) {
        toolbarButtons.push('hangup');
      }

      // Inject iframe WebRTC permissions SYNCHRONOUSLY as soon as Jitsi inserts the iframe (critical on Android WebView!)
      const iframeAllowPolicy = 'camera *; microphone *; display-capture *; autoplay *; clipboard-write *; fullscreen *; speaker-selection *';
      let permObserver = null;
      if (typeof MutationObserver !== 'undefined') {
        permObserver = new MutationObserver((mutations) => {
          for (const m of mutations) {
            for (const node of m.addedNodes) {
              if (node && node.tagName === 'IFRAME') {
                node.setAttribute('allow', iframeAllowPolicy);
              }
            }
          }
        });
        permObserver.observe(container, { childList: true, subtree: true });
      }

      const domain = 'meet.digiroys.app';
      const options = {
        roomName: roomName,
        width: '100%',
        height: '100%',
        parentNode: container,
        onload: () => {
          const ifr = container.querySelector('iframe');
          if (ifr) ifr.setAttribute('allow', iframeAllowPolicy);
        },
        userInfo: {
          displayName: myDisplayName
        },
        configOverwrite: {
          prejoinPageEnabled: false,
          startWithAudioMuted: false,
          startWithVideoMuted: true,
          disableDeepLinking: true,
          enableWelcomePage: false,
          enableNoAudioDetection: true,
          enableNoisyMicDetection: true,
          p2p: {
            enabled: true,
            stunServers: [
              { urls: 'stun:chat.digiroys.app:3478' },
              { urls: 'stun:stun.l.google.com:19302' }
            ]
          }
        },
        interfaceConfigOverwrite: {
          SHOW_JITSI_WATERMARK: false,
          SHOW_WATERMARK_FOR_GUESTS: false,
          DEFAULT_BACKGROUND: '#020617',
          TOOLBAR_BUTTONS: toolbarButtons
        }
      };

      // Personnaliser le bouton croix de la fenêtre selon le rôle
      const btnLeave = document.getElementById('btn-meeting-leave');
      if (btnLeave) {
        if (isHost) {
          btnLeave.setAttribute('title', 'Mettre fin à la réunion (fermer pour tous)');
          btnLeave.setAttribute('aria-label', 'Terminer la réunion');
          btnLeave.className = 'meeting-ctrl-btn danger host-end-btn';
          btnLeave.innerHTML = `
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        `;
        } else {
          btnLeave.setAttribute('title', 'Quitter la réunion (fermer ma fenêtre)');
          btnLeave.setAttribute('aria-label', 'Quitter la réunion');
          btnLeave.className = 'meeting-ctrl-btn participant-leave-btn';
          btnLeave.innerHTML = `
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
            <polyline points="16 17 21 12 16 7"></polyline>
            <line x1="21" y1="12" x2="9" y2="12"></line>
          </svg>
        `;
        }
      }

      const api = new window.JitsiMeetExternalAPI(domain, options);
      salonMeetingState.api = api;

      // Étape 5: Activate Native Android Foreground Service strictly for Salon Meetings (keeps mic/Wi-Fi/Bluetooth alive when switching apps)
      if (window.DigiComAndroid && typeof window.DigiComAndroid.setSalonMeetingActive === 'function') {
        try {
          window.DigiComAndroid.setSalonMeetingActive(true, salonTitle || (state.activeSalon && state.activeSalon.name) || 'Salon');
        } catch (e) { }
      }

      const immediateIframe = container.querySelector('iframe');
      if (immediateIframe) {
        immediateIframe.setAttribute('allow', iframeAllowPolicy);
      }
      if (permObserver) {
        setTimeout(() => {
          try { permObserver.disconnect(); } catch (e) { }
        }, 3000);
      }

      salonMeetingState.participantCount = 1;
      api.addEventListener('participantJoined', () => {
        try {
          if (typeof api.getNumberOfParticipants === 'function') {
            salonMeetingState.participantCount = api.getNumberOfParticipants();
          } else {
            salonMeetingState.participantCount = (salonMeetingState.participantCount || 1) + 1;
          }
        } catch (e) {
          salonMeetingState.participantCount = (salonMeetingState.participantCount || 1) + 1;
        }
      });

      api.addEventListener('participantLeft', () => {
        try {
          if (typeof api.getNumberOfParticipants === 'function') {
            salonMeetingState.participantCount = api.getNumberOfParticipants();
          } else if (salonMeetingState.participantCount > 1) {
            salonMeetingState.participantCount--;
          }
        } catch (e) {
          if (salonMeetingState.participantCount > 1) salonMeetingState.participantCount--;
        }
      });

      api.addEventListener('videoConferenceLeft', () => {
        // Si l'hôte raccroche, il met fin à la session. Si un invité quitte, il ne fait que fermer sa fenêtre locale.
        closeSalonMeeting(isHost);
      });

      api.addEventListener('videoConferenceJoined', () => {
        try {
          if (typeof api.isVideoMuted === 'function') {
            Promise.resolve(api.isVideoMuted()).then(muted => {
              if (!muted && typeof api.executeCommand === 'function') api.executeCommand('toggleVideo');
            }).catch(() => { });
          }
        } catch (e) { }
      });

      api.addEventListener('readyToClose', () => {
        closeSalonMeeting(isHost);
      });

      // Initialiser le déplacement par glisser (drag) si pas encore fait
      initSalonMeetingDrag();

    } catch (err) {
      console.error('[-] openSalonMeetingWindow error:', err);
      if (typeof showToast === 'function') showToast(err.message || 'Impossible d\'ouvrir la réunion');
      closeSalonMeeting();
    }
  }

  function minimizeSalonMeeting() {
    const floatingEl = document.getElementById('salon-floating-meeting');
    const pillEl = document.getElementById('salon-meeting-pill');
    if (floatingEl) floatingEl.style.display = 'none';
    if (pillEl) pillEl.style.display = 'flex';
    salonMeetingState.isMinimized = true;
  }

  function restoreSalonMeeting() {
    const floatingEl = document.getElementById('salon-floating-meeting');
    const pillEl = document.getElementById('salon-meeting-pill');
    if (pillEl) pillEl.style.display = 'none';
    if (floatingEl) floatingEl.style.display = 'flex';
    salonMeetingState.isMinimized = false;
  }

  function toggleExpandSalonMeeting() {
    const floatingEl = document.getElementById('salon-floating-meeting');
    if (!floatingEl) return;
    floatingEl.classList.toggle('expanded');
    salonMeetingState.isExpanded = floatingEl.classList.contains('expanded');
  }

  function closeSalonMeeting(forceEndServer = null) {
    const endingSalonId = salonMeetingState.activeSalonId;
    const wasHost = Boolean(salonMeetingState.isHost || isCurrentUserMeetingHost(endingSalonId));

    // RÈGLE ABSOLUE : Seul l'hôte qui a démarré la réunion peut y mettre fin pour tout le monde.
    // Les autres participants ne font que QUITTER pour eux-mêmes (fenêtre fermée, réunion toujours en cours dans le salon).
    const shouldNotifyEnd = wasHost && (forceEndServer === true || forceEndServer !== false);

    // Stop Native Android Salon Meeting Foreground Service immediately when leaving or closing
    if (window.DigiComAndroid && typeof window.DigiComAndroid.setSalonMeetingActive === 'function') {
      try {
        window.DigiComAndroid.setSalonMeetingActive(false, '');
      } catch (e) { }
    }

    // Fermer la fenêtre Document PiP si active
    if (salonMeetingState.docPipWindow) {
      try {
        salonMeetingState.docPipWindow.close();
      } catch (e) { }
      salonMeetingState.docPipWindow = null;
    }

    // Quitter proprement Jitsi
    if (salonMeetingState.api) {
      try {
        salonMeetingState.api.dispose();
      } catch (e) { }
      salonMeetingState.api = null;
    }

    const container = document.getElementById('jitsi-meet-container');
    if (container) container.replaceChildren();

    const floatingEl = document.getElementById('salon-floating-meeting');
    if (floatingEl) {
      floatingEl.style.display = 'none';
      floatingEl.classList.remove('expanded');
    }

    const pillEl = document.getElementById('salon-meeting-pill');
    if (pillEl) pillEl.style.display = 'none';

    salonMeetingState.activeSalonId = null;
    salonMeetingState.roomName = null;
    salonMeetingState.isMinimized = false;
    salonMeetingState.isExpanded = false;
    salonMeetingState.participantCount = 0;

    // Notifier le serveur UNIQUEMENT si la réunion est terminée (salle vide)
    if (shouldNotifyEnd && endingSalonId) {
      const token = state.token || (typeof localStorage !== 'undefined' ? localStorage.getItem('digicom_token') : null) || (typeof getCookie === 'function' ? getCookie('digicom_token') : null);
      fetch(`/api/salons/${endingSalonId}/meeting/end`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        }
      }).catch(err => console.warn('[-] Error notifying meeting end:', err));
    }
  }

  async function toggleDocumentPiP() {
    if (!('documentPictureInPicture' in window)) {
      if (typeof showToast === 'function') showToast('Picture-in-Picture non supporté par ce navigateur.');
      return;
    }

    const container = document.getElementById('jitsi-meet-container');
    const floatingEl = document.getElementById('salon-floating-meeting');
    if (!container) return;

    // Si déjà en PiP, refermer pour réintégrer dans la page
    if (salonMeetingState.docPipWindow) {
      try {
        salonMeetingState.docPipWindow.close();
      } catch (e) { }
      return;
    }

    try {
      const pipWin = await window.documentPictureInPicture.requestWindow({
        width: 440,
        height: 330
      });
      salonMeetingState.docPipWindow = pipWin;

      // Copier les feuilles de style dans la sous-fenêtre PiP
      document.querySelectorAll('link[rel="stylesheet"], style').forEach(el => {
        pipWin.document.head.appendChild(el.cloneNode(true));
      });

      // Configuration de la sous-fenêtre
      pipWin.document.body.style.margin = '0';
      pipWin.document.body.style.padding = '0';
      pipWin.document.body.style.overflow = 'hidden';
      pipWin.document.body.style.background = '#020617';
      pipWin.document.body.appendChild(container);

      if (floatingEl) floatingEl.style.display = 'none';

      // Restauration automatique quand la fenêtre PiP est fermée
      pipWin.addEventListener('pagehide', () => {
        if (floatingEl) {
          floatingEl.appendChild(container);
          if (!salonMeetingState.isMinimized && salonMeetingState.api) {
            floatingEl.style.display = 'flex';
          }
        }
        salonMeetingState.docPipWindow = null;
      });

    } catch (err) {
      console.error('[-] Document PiP error:', err);
      if (typeof showToast === 'function') showToast('Impossible d\'ouvrir la fenêtre PiP');
    }
  }

  // Déplacement fluide (Drag & Drop) de la fenêtre flottante
  let dragInitialized = false;
  function initSalonMeetingDrag() {
    if (dragInitialized) return;
    const handle = document.getElementById('salon-meeting-drag-handle');
    const floatingEl = document.getElementById('salon-floating-meeting');
    if (!handle || !floatingEl) return;
    dragInitialized = true;

    let isDragging = false;
    let startX, startY, origLeft, origTop;

    function onPointerDown(e) {
      if (e.target.closest('.salon-meeting-controls')) return; // Ne pas glisser sur les clics de boutons
      if (floatingEl.classList.contains('expanded')) return; // Ne pas glisser en plein écran

      isDragging = true;
      startX = e.clientX || (e.touches && e.touches[0].clientX);
      startY = e.clientY || (e.touches && e.touches[0].clientY);

      const rect = floatingEl.getBoundingClientRect();
      origLeft = rect.left;
      origTop = rect.top;

      floatingEl.style.right = 'auto';
      floatingEl.style.bottom = 'auto';
      floatingEl.style.left = `${origLeft}px`;
      floatingEl.style.top = `${origTop}px`;
      floatingEl.style.transition = 'none';

      document.addEventListener('pointermove', onPointerMove);
      document.addEventListener('pointerup', onPointerUp);
    }

    function onPointerMove(e) {
      if (!isDragging) return;
      const clientX = e.clientX || (e.touches && e.touches[0].clientX);
      const clientY = e.clientY || (e.touches && e.touches[0].clientY);

      const deltaX = clientX - startX;
      const deltaY = clientY - startY;

      let newLeft = origLeft + deltaX;
      let newTop = origTop + deltaY;

      // Contraindre dans la fenêtre
      const maxLeft = window.innerWidth - floatingEl.offsetWidth - 10;
      const maxTop = window.innerHeight - floatingEl.offsetHeight - 10;

      newLeft = Math.max(10, Math.min(maxLeft, newLeft));
      newTop = Math.max(10, Math.min(maxTop, newTop));

      floatingEl.style.left = `${newLeft}px`;
      floatingEl.style.top = `${newTop}px`;
    }

    function onPointerUp() {
      if (!isDragging) return;
      isDragging = false;
      floatingEl.style.transition = '';
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerup', onPointerUp);
    }

    handle.addEventListener('pointerdown', onPointerDown);
  }

  // Auto-join meeting from push notification or direct link
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      checkUrlForMeetingAutoJoin();
    });
  } else {
    checkUrlForMeetingAutoJoin();
  }

  function checkUrlForMeetingAutoJoin() {
    try {
      const urlParams = new URLSearchParams(window.location.search);
      if (urlParams.get('openSalonMeeting') === 'true') {
        const salonId = urlParams.get('salonId');
        const roomName = urlParams.get('roomName');
        if (roomName) {
          setTimeout(() => {
            if (window.history && window.history.replaceState) {
              try {
                const cleanUrl = new URL(window.location.href);
                cleanUrl.searchParams.delete('openSalonMeeting');
                cleanUrl.searchParams.delete('salonId');
                cleanUrl.searchParams.delete('roomName');
                const qs = cleanUrl.searchParams.toString();
                window.history.replaceState({}, document.title, cleanUrl.pathname + (qs ? '?' + qs : '') + cleanUrl.hash);
              } catch (e) { }
            }
            joinSalonMeeting(roomName, salonId);
          }, 800);
        }
      }
    } catch (e) { }
  }

  function toggleSalonMeetingMenu(e) {
    if (e) e.stopPropagation();
    const menu = document.getElementById('salon-meeting-dropdown-menu');
    if (!menu) return;
    const isShown = menu.style.display !== 'none';
    if (isShown) {
      menu.style.display = 'none';
    } else {
      menu.style.display = 'flex';
      const handleOutsideClick = (evt) => {
        if (!menu.contains(evt.target) && evt.target.id !== 'btn-salon-meeting' && !evt.target.closest('#btn-salon-meeting')) {
          menu.style.display = 'none';
          document.removeEventListener('click', handleOutsideClick);
        }
      };
      setTimeout(() => {
        document.addEventListener('click', handleOutsideClick);
      }, 10);
    }
  }

  function closeSalonMeetingMenu() {
    const menu = document.getElementById('salon-meeting-dropdown-menu');
    if (menu) menu.style.display = 'none';
  }

  function startInstantSalonMeeting() {
    return startOrToggleSalonMeeting();
  }

  function openScheduleMeetingModal() {
    if (!state.activeSalon) {
      if (typeof showToast === 'function') showToast('Veuillez d\'abord ouvrir un salon.');
      return;
    }
    const modal = document.getElementById('schedule-meeting-modal');
    if (!modal) return;

    const titleInput = document.getElementById('schedule-meeting-title');
    const dateInput = document.getElementById('schedule-meeting-datetime');
    const descInput = document.getElementById('schedule-meeting-desc');
    const errorEl = document.getElementById('schedule-meeting-error');

    if (titleInput) {
      titleInput.value = `Réunion - ${state.activeSalon.name || 'Salon'}`;
    }
    if (descInput) descInput.value = '';
    if (errorEl) errorEl.style.display = 'none';

    // Pré-remplir avec l'heure actuelle + 15 min
    if (dateInput) {
      const now = new Date();
      const plus15 = new Date(now.getTime() + 15 * 60 * 1000);
      plus15.setSeconds(0, 0);
      const year = plus15.getFullYear();
      const month = String(plus15.getMonth() + 1).padStart(2, '0');
      const day = String(plus15.getDate()).padStart(2, '0');
      const hours = String(plus15.getHours()).padStart(2, '0');
      const minutes = String(plus15.getMinutes()).padStart(2, '0');
      dateInput.value = `${year}-${month}-${day}T${hours}:${minutes}`;
      dateInput.min = `${year}-${month}-${day}T${hours}:${minutes}`;
    }

    modal.style.display = 'flex';
  }

  function closeScheduleMeetingModal() {
    const modal = document.getElementById('schedule-meeting-modal');
    if (modal) modal.style.display = 'none';
  }

  async function submitScheduleMeetingForm(e) {
    if (e) e.preventDefault();
    if (!state.activeSalon) return;

    const titleInput = document.getElementById('schedule-meeting-title');
    const dateInput = document.getElementById('schedule-meeting-datetime');
    const descInput = document.getElementById('schedule-meeting-desc');
    const errorEl = document.getElementById('schedule-meeting-error');
    const submitBtn = document.getElementById('btn-submit-schedule-meeting');

    const title = (titleInput && titleInput.value || '').trim();
    const scheduledAt = dateInput && dateInput.value;
    const description = (descInput && descInput.value || '').trim();

    if (!title) {
      if (errorEl) { errorEl.textContent = 'Veuillez saisir un titre de réunion.'; errorEl.style.display = 'block'; }
      return;
    }
    if (!scheduledAt) {
      if (errorEl) { errorEl.textContent = 'Veuillez sélectionner la date et l\'heure.'; errorEl.style.display = 'block'; }
      return;
    }

    try {
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Programmation en cours...';
      }
      const token = state.token || (typeof localStorage !== 'undefined' ? localStorage.getItem('digicom_token') : null) || (typeof getCookie === 'function' ? getCookie('digicom_token') : null);
      const res = await fetch(`/api/salons/${state.activeSalon.id}/meeting/schedule`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        },
        body: JSON.stringify({
          title,
          scheduledAt: new Date(scheduledAt).toISOString(),
          description
        })
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Erreur lors de la programmation de la réunion');
      }

      closeScheduleMeetingModal();
      if (typeof showToast === 'function') {
        showToast('📅 Réunion programmée avec succès ! Les membres ont reçu une invitation.');
      }
    } catch (err) {
      console.error('[-] submitScheduleMeetingForm error:', err);
      if (errorEl) {
        errorEl.textContent = err.message || 'Erreur lors de la programmation';
        errorEl.style.display = 'block';
      }
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Programmer la réunion';
      }
    }
  }

  async function startScheduledSalonMeeting(messageId, roomName, salonId) {
    if (!messageId || !salonId) return;

    try {
      if (typeof showToast === 'function') showToast('Démarrage de la réunion programmée...');
      const token = state.token || (typeof localStorage !== 'undefined' ? localStorage.getItem('digicom_token') : null) || (typeof getCookie === 'function' ? getCookie('digicom_token') : null);
      const res = await fetch(`/api/salons/${salonId}/meeting/start-scheduled`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        },
        body: JSON.stringify({ messageId })
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Erreur lors du démarrage');
      }

      const data = await res.json();
      salonMeetingState.isHost = true;
      salonMeetingState.isHostSalonId = salonId;

      await openSalonMeetingWindow(data.roomName || roomName, data.salonName || (state.activeSalon ? state.activeSalon.name : 'Salon'), salonId);
    } catch (err) {
      console.error('[-] startScheduledSalonMeeting error:', err);
      if (typeof showToast === 'function') showToast(err.message || 'Erreur');
    }
  }

  // Exposer sur l'objet window pour les handlers HTML inline
  window.startOrToggleSalonMeeting = startOrToggleSalonMeeting;
  window.startInstantSalonMeeting = startInstantSalonMeeting;
  window.toggleSalonMeetingMenu = toggleSalonMeetingMenu;
  window.closeSalonMeetingMenu = closeSalonMeetingMenu;
  window.openScheduleMeetingModal = openScheduleMeetingModal;
  window.closeScheduleMeetingModal = closeScheduleMeetingModal;
  window.submitScheduleMeetingForm = submitScheduleMeetingForm;
  window.startScheduledSalonMeeting = startScheduledSalonMeeting;
  window.joinSalonMeeting = joinSalonMeeting;
  window.minimizeSalonMeeting = minimizeSalonMeeting;
  window.restoreSalonMeeting = restoreSalonMeeting;
  window.toggleExpandSalonMeeting = toggleExpandSalonMeeting;
  window.closeSalonMeeting = closeSalonMeeting;
  window.toggleDocumentPiP = toggleDocumentPiP;
  window.salonMeetingState = salonMeetingState;