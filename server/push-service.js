const webpush = require('web-push');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const db = require('./database');

const keysFile = path.join(__dirname, 'data', 'vapid.json');
const firebaseSaFile = path.join(__dirname, 'data', 'firebase-service-account.json');

let fcmServiceAccount = null;
let fcmTokenCache = { token: null, expiresAt: 0 };

function initFirebase() {
  try {
    if (fs.existsSync(firebaseSaFile)) {
      const parsed = JSON.parse(fs.readFileSync(firebaseSaFile, 'utf8'));
      if (parsed && parsed.project_id && parsed.client_email && parsed.private_key) {
        fcmServiceAccount = parsed;
        console.log(`[+] Firebase Cloud Messaging (HTTP v1) configured for project: ${parsed.project_id}`);
      }
    }
  } catch (err) {
    console.error('[-] Failed to load firebase-service-account.json:', err.message);
  }
}

async function getFirebaseAccessToken() {
  if (!fcmServiceAccount) initFirebase();
  if (!fcmServiceAccount) return null;

  const now = Date.now();
  if (fcmTokenCache.token && now < fcmTokenCache.expiresAt) {
    return fcmTokenCache.token;
  }

  const nowSec = Math.floor(now / 1000);
  const headerB64 = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify({
    iss: fcmServiceAccount.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: nowSec,
    exp: nowSec + 3600
  })).toString('base64url');

  const unsignedJwt = `${headerB64}.${payloadB64}`;
  const signature = crypto
    .createSign('RSA-SHA256')
    .update(unsignedJwt)
    .sign(fcmServiceAccount.private_key, 'base64url');

  const assertion = `${unsignedJwt}.${signature}`;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(assertion)}`
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`FCM OAuth2 token error (${res.status}): ${errText}`);
  }

  const tokenData = await res.json();
  fcmTokenCache = {
    token: tokenData.access_token,
    expiresAt: now + Math.max(60, (tokenData.expires_in || 3600) - 300) * 1000
  };
  return fcmTokenCache.token;
}

function getActionHmacKey() {
  return vapidKeys.privateKey || process.env.JWT_SECRET || 'digicom-fcm-action-secret';
}

function signFcmActionToken({ userId, salonId, contactId }) {
  if (!userId) return '';
  const bodyB64 = Buffer.from(JSON.stringify({
    u: String(userId),
    s: salonId ? String(salonId) : '',
    c: contactId ? String(contactId) : '',
    exp: Date.now() + 7 * 86400 * 1000
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', getActionHmacKey()).update(bodyB64).digest('base64url');
  return `${bodyB64}.${sig}`;
}

function verifyFcmActionToken(token) {
  try {
    if (!token || typeof token !== 'string' || !token.includes('.')) return null;
    const [bodyB64, sig] = token.split('.');
    const expectedSig = crypto.createHmac('sha256', getActionHmacKey()).update(bodyB64).digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
    const parsed = JSON.parse(Buffer.from(bodyB64, 'base64url').toString('utf8'));
    if (!parsed || !parsed.u || !parsed.exp || parsed.exp < Date.now()) return null;
    return {
      userId: String(parsed.u),
      salonId: parsed.s ? String(parsed.s) : null,
      contactId: parsed.c ? String(parsed.c) : null
    };
  } catch (e) {
    return null;
  }
}

// In-Memory RAM Caches for ultrafast <1ms push dispatch
const subCache = new Map(); // userId -> { data, expiresAt }
const privacyCache = new Map(); // userId -> { data, expiresAt }
const CACHE_TTL_MS = 60000; // 60s cache TTL

function invalidateUserCache(userId) {
  if (userId) {
    subCache.delete(String(userId));
    privacyCache.delete(String(userId));
  }
}

function invalidateAllPushCache() {
  subCache.clear();
  privacyCache.clear();
}

async function getCachedSubscriptions(userId) {
  const key = String(userId);
  const now = Date.now();
  const cached = subCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }
  const subscriptions = await db.getSubscriptionsByUserId(userId);
  const list = subscriptions || [];
  subCache.set(key, { data: list, expiresAt: now + CACHE_TTL_MS });
  return list;
}

async function getCachedUserPushPrivacy(userId) {
  const key = String(userId);
  const now = Date.now();
  const cached = privacyCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }
  const hideContent = await db.getUserPushPrivacy(userId);
  const val = Boolean(hideContent);
  privacyCache.set(key, { data: val, expiresAt: now + CACHE_TTL_MS });
  return val;
}

function getAbsoluteUrl(pathStr) {
  if (!pathStr) return '/img/logos_notif.png';
  if (pathStr.startsWith('http://') || pathStr.startsWith('https://')) {
    return pathStr;
  }
  const origin = process.env.APP_URL || 'https://chat.digiroys.app';
  const cleanPath = pathStr.startsWith('/') ? pathStr : '/' + pathStr;
  try {
    return new URL(cleanPath, origin).href;
  } catch (e) {
    return origin + cleanPath;
  }
}

function getPrivacyPayload(payload) {
  const payloadObj = typeof payload === 'string' ? JSON.parse(payload) : { ...payload };
  const data = payloadObj.data || {};
  const type = data.type || '';
  const titleLower = (payloadObj.title || '').toLowerCase();

  if (type === 'call_incoming' || type === 'meeting' || data.callerId || titleLower.includes('appel') || titleLower.includes('réunion')) {
    return payloadObj; // Do not hide call or live salon meeting notifications
  }

  let body = 'Nouveau message confidentiel reçu';
  let title = 'DigiCom';

  if (type === 'contact_request') {
    body = 'Nouvelle demande de contact confidentielle';
  } else if (type === 'admin_announcement') {
    body = 'Nouvelle annonce officielle';
  } else if (data.openDeadlines || titleLower.includes('échéance') || titleLower.includes('contrat')) {
    body = 'Mise à jour de contrat confidentielle';
  } else if (titleLower.includes('paiement') || titleLower.includes('versement')) {
    body = 'Notification de paiement confidentielle';
  } else if (titleLower.includes('tâche')) {
    body = 'Mise à jour de tâche confidentielle';
  }

  return {
    ...payloadObj,
    title,
    body
  };
}

async function sendBatchNotifications(subscriptions, payload, batchSize = 15) {
  if (!subscriptions || subscriptions.length === 0) return 0;
  let successCount = 0;
  for (let i = 0; i < subscriptions.length; i += batchSize) {
    const chunk = subscriptions.slice(i, i + batchSize);
    const results = await Promise.all(
      chunk.map(sub => sendNotificationToSubscription(sub, payload))
    );
    successCount += results.filter(Boolean).length;
  }
  return successCount;
}

let vapidKeys = {
  publicKey: process.env.VAPID_PUBLIC_KEY,
  privateKey: process.env.VAPID_PRIVATE_KEY,
  subject: process.env.VAPID_SUBJECT || 'mailto:admin@digiroys.app'
};

function initVapid() {
  if (!vapidKeys.publicKey || !vapidKeys.privateKey) {
    if (fs.existsSync(keysFile)) {
      try {
        const saved = JSON.parse(fs.readFileSync(keysFile, 'utf8'));
        vapidKeys.publicKey = saved.publicKey;
        vapidKeys.privateKey = saved.privateKey;
        vapidKeys.subject = saved.subject || vapidKeys.subject;
        console.log('[+] Loaded existing VAPID keys from data/vapid.json');
      } catch (err) {
        console.error('[-] Error reading vapid.json, generating new keys:', err.message);
        generateAndSaveVapidKeys();
      }
    } else {
      console.log('[*] No VAPID keys provided in environment, generating automatic pair...');
      generateAndSaveVapidKeys();
    }
  }

  webpush.setVapidDetails(
    vapidKeys.subject,
    vapidKeys.publicKey,
    vapidKeys.privateKey
  );
  console.log('[+] Web Push service configured with public key:', vapidKeys.publicKey.substring(0, 15) + '...');
}

function generateAndSaveVapidKeys() {
  const generated = webpush.generateVAPIDKeys();
  vapidKeys.publicKey = generated.publicKey;
  vapidKeys.privateKey = generated.privateKey;

  const dataDir = path.dirname(keysFile);
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  fs.writeFileSync(keysFile, JSON.stringify(vapidKeys, null, 2), 'utf8');
  console.log('[+] Generated and saved new VAPID keys to:', keysFile);
  return vapidKeys;
}

function getPublicKey() {
  return vapidKeys.publicKey;
}

async function sendFcmNativeNotification(subscription, payloadObj, isCall) {
  const accessToken = await getFirebaseAccessToken();
  if (!accessToken || !fcmServiceAccount || !fcmServiceAccount.project_id) {
    console.warn('[-] FCM native push skipped: Firebase service account not configured');
    return false;
  }

  const fcmToken = subscription.endpoint.slice(4).trim();
  const dataPayload = payloadObj.data || {};
  const salonId = String(payloadObj.salonId || dataPayload.salonId || '');
  const salonName = String(payloadObj.salonName || dataPayload.salonName || '');
  const roomName = String(payloadObj.roomName || dataPayload.roomName || '');
  const contactId = String(payloadObj.contactId || dataPayload.contactId || payloadObj.senderId || dataPayload.senderId || '');
  const messageId = String(payloadObj.messageId || dataPayload.messageId || '');
  const targetUrl = String(payloadObj.url || dataPayload.url || '/');
  const rawMsgType = String(dataPayload.type || payloadObj.type || 'message');
  const isMeeting = rawMsgType === 'meeting';
  // Use 'call_incoming' for Android FCM on live salon meetings so existing installed APKs
  // immediately route them to CHANNEL_CALLS (TYPE_RINGTONE + vibration + PRIORITY_MAX)
  const fcmType = (isCall || isMeeting) ? 'call_incoming' : rawMsgType;
  const tag = String(
    payloadObj.tag
    || dataPayload.tag
    || (isMeeting && salonId ? `meeting_${salonId}` : (salonId ? `salon_${salonId}` : (contactId ? `dm_${contactId}` : 'digicom_general')))
  );
  const subUserId = subscription.user_id || subscription.userId || '';
  const actionToken = (!isCall && !isMeeting && subUserId && (salonId || contactId))
    ? signFcmActionToken({ userId: subUserId, salonId, contactId })
    : '';
  const imageUrl = String(payloadObj.image || dataPayload.image || '');

  const fcmBody = {
    message: {
      token: fcmToken,
      data: {
        title: String(payloadObj.title || 'DigiCom'),
        body: String(payloadObj.body || ''),
        salonId,
        salonName,
        roomName,
        contactId,
        messageId,
        url: targetUrl,
        type: fcmType,
        originalType: rawMsgType,
        tag,
        actionToken,
        image: imageUrl
      },
      android: {
        priority: 'high',
        ttl: isCall ? '45s' : (isMeeting ? '600s' : '86400s')
      }
    }
  };

  const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(fcmServiceAccount.project_id)}/messages:send`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(fcmBody)
  });

  if (!res.ok) {
    const errText = await res.text();
    console.error(`[-] FCM HTTP v1 error (${res.status}) for token ${fcmToken.slice(0, 18)}...:`, errText.slice(0, 220));
    if (
      res.status === 404
      || errText.includes('UNREGISTERED')
      || (res.status === 400 && errText.includes('INVALID_ARGUMENT') && errText.includes('registration token'))
    ) {
      console.log('[*] Expired/unregistered FCM token removed from DB:', fcmToken.slice(0, 24));
      await db.deleteSubscriptionByEndpoint(subscription.endpoint);
      if (subUserId) {
        invalidateUserCache(subUserId);
      } else {
        invalidateAllPushCache();
      }
    }
    return false;
  }

  return true;
}

async function sendFcmDismissNotification(subscription, { salonId = '', contactId = '', tag = '', all = false } = {}) {
  const accessToken = await getFirebaseAccessToken();
  if (!accessToken || !fcmServiceAccount || !fcmServiceAccount.project_id) {
    return false;
  }

  const fcmToken = subscription.endpoint.slice(4).trim();
  const subUserId = subscription.user_id || subscription.userId || '';
  const resolvedTag = String(
    tag || (salonId ? `salon-${salonId}` : (contactId ? `contact-${contactId}` : 'digicom_general'))
  );

  const fcmBody = {
    message: {
      token: fcmToken,
      data: {
        type: 'dismiss_notification',
        salonId: String(salonId || ''),
        contactId: String(contactId || ''),
        tag: resolvedTag,
        all: all ? 'true' : 'false'
      },
      android: {
        priority: 'high',
        ttl: '300s'
      }
    }
  };

  const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(fcmServiceAccount.project_id)}/messages:send`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(fcmBody)
  });

  if (!res.ok) {
    const errText = await res.text();
    if (
      res.status === 404
      || errText.includes('UNREGISTERED')
      || (res.status === 400 && errText.includes('INVALID_ARGUMENT') && errText.includes('registration token'))
    ) {
      await db.deleteSubscriptionByEndpoint(subscription.endpoint);
      if (subUserId) {
        invalidateUserCache(subUserId);
      } else {
        invalidateAllPushCache();
      }
    }
    return false;
  }

  return true;
}

async function sendNotificationToSubscription(subscription, payload) {
  try {
    let payloadObj = typeof payload === 'string' ? JSON.parse(payload) : { ...payload };
    if (typeof payloadObj === 'object' && payloadObj !== null) {
      payloadObj.icon = getAbsoluteUrl(payloadObj.icon || '/img/logos_notif.png');
      payloadObj.badge = getAbsoluteUrl(payloadObj.badge || '/img/badge-72.png');

      payloadObj.data = payloadObj.data || {};

      // Enrich salonId, contactId, messageId and url if present in payload or payloadObj.data
      const salonId = payloadObj.salonId || payloadObj.data.salonId;
      const contactId = payloadObj.contactId || payloadObj.data.contactId || payloadObj.senderId || payloadObj.data.senderId;
      const messageId = payloadObj.messageId || payloadObj.data.messageId;

      if (salonId) payloadObj.data.salonId = salonId;
      if (contactId) payloadObj.data.contactId = contactId;
      if (messageId) payloadObj.data.messageId = messageId;

      if (!payloadObj.url && !payloadObj.data.url) {
        const msgQuery = messageId ? `&msg=${encodeURIComponent(messageId)}` : '';
        if (salonId) {
          payloadObj.data.url = `/?salon=${encodeURIComponent(salonId)}${msgQuery}`;
        } else if (contactId) {
          payloadObj.data.url = `/?contact=${encodeURIComponent(contactId)}${msgQuery}`;
        } else {
          payloadObj.data.url = '/';
        }
        payloadObj.url = payloadObj.data.url;
      }
    }

    const isCall = payloadObj && payloadObj.data && (payloadObj.data.type === 'call_incoming' || payloadObj.data.callerId);
    const isMeeting = payloadObj && payloadObj.data && payloadObj.data.type === 'meeting';

    // Native Android FCM dispatch (100% Chrome-free, works even without browser installed)
    if (subscription && subscription.endpoint && subscription.endpoint.startsWith('fcm:')) {
      return await sendFcmNativeNotification(subscription, payloadObj, isCall);
    }

    const pushSubscription = {
      endpoint: subscription.endpoint,
      keys: {
        p256dh: subscription.p256dh,
        auth: subscription.auth
      }
    };

    const payloadString = JSON.stringify(payloadObj);
    const isAppleEndpoint = Boolean(subscription.endpoint && subscription.endpoint.includes('apple.com'));

    // Generate RFC 8030 compliant topic (max 32 URL-safe base64 chars)
    // Unique per messageId so FCM treats it as an immediate high-priority event without overwriting previous unread messages in transit
    let pushTopic = undefined;
    if (isCall) {
      pushTopic = 'call';
    } else if (isMeeting) {
      const cleanSalon = String((payloadObj.data && payloadObj.data.salonId) || payloadObj.salonId || 'live').replace(/[^A-Za-z0-9\-_]/g, '').slice(0, 24);
      pushTopic = `meet_${cleanSalon}`;
    } else {
      const rawMsgId = (payloadObj && payloadObj.data && payloadObj.data.messageId) || (payloadObj && payloadObj.messageId);
      if (rawMsgId) {
        const cleanTopic = String(rawMsgId).replace(/[^A-Za-z0-9\-_]/g, '').slice(0, 32);
        if (cleanTopic.length > 0) {
          pushTopic = cleanTopic;
        }
      }
    }

    // Call notifications need short TTL (45s), live meetings 10 min (600s), chat messages 24h (86400s)
    const extraHeaders = {};
    if (isAppleEndpoint) {
      extraHeaders['apns-priority'] = '10';
      extraHeaders['apns-push-type'] = isCall ? 'voip' : 'alert';
    }

    const pushOptions = {
      TTL: isCall ? 45 : (isMeeting ? 600 : 86400),
      urgency: 'high',
      topic: pushTopic,
      headers: extraHeaders
    };

    await webpush.sendNotification(pushSubscription, payloadString, pushOptions);
    return true;
  } catch (err) {
    console.error(`[-] Push error for endpoint ${subscription.endpoint ? subscription.endpoint.substring(0, 30) : 'unknown'}...:`, err.statusCode || err.message);
    if (err.statusCode === 410 || err.statusCode === 404 || err.statusCode === 400) {
      console.log('[*] Invalid/expired subscription removed from DB:', subscription.endpoint.substring(0, 40));
      await db.deleteSubscriptionByEndpoint(subscription.endpoint);
      if (subscription.user_id || subscription.userId) {
        invalidateUserCache(subscription.user_id || subscription.userId);
      } else {
        invalidateAllPushCache();
      }
    }
    return false;
  }
}

const logger = require('./logger');

let activeChatCheckerFn = null;
const lastPushTimestamps = new Map(); // userId -> timestamp
const PUSH_THROTTLE_MS = 500; // 500ms minimum gap to prevent double-click duplicates without dropping normal chat messages
const lastDismissTimestamps = new Map(); // userId:target -> timestamp
const DISMISS_THROTTLE_MS = 400; // Prevent duplicate dismiss bursts on simultaneous mark_read + history fetch

function setActiveChatChecker(fn) {
  activeChatCheckerFn = fn;
}

function isUserActiveInChat(userId, senderOrSalonId) {
  if (typeof activeChatCheckerFn === 'function') {
    return Boolean(activeChatCheckerFn(userId, senderOrSalonId));
  }
  return false;
}

function filterDuplicateUserEndpoints(subscriptions) {
  if (!Array.isArray(subscriptions) || subscriptions.length <= 1) return subscriptions || [];

  const hasFcmByUser = new Set();
  for (const s of subscriptions) {
    if (s && s.endpoint && String(s.endpoint).startsWith('fcm:') && (s.user_id || s.userId)) {
      hasFcmByUser.add(String(s.user_id || s.userId));
    }
  }

  const seenEndpoints = new Set();
  const fcmCountByUser = new Map();
  const filtered = [];

  for (const s of subscriptions) {
    if (!s || !s.endpoint) continue;
    const ep = String(s.endpoint);
    if (seenEndpoints.has(ep)) continue;
    seenEndpoints.add(ep);

    const uid = String(s.user_id || s.userId || '');
    if (ep.startsWith('fcm:')) {
      const c = fcmCountByUser.get(uid) || 0;
      if (uid && c >= 2) continue;
      fcmCountByUser.set(uid, c + 1);
      filtered.push(s);
    } else {
      // Never send duplicate Android Chrome/TWA Web Push if user already has Native Android FCM
      if (uid && hasFcmByUser.has(uid) && s.platform !== 'desktop-web' && s.platform !== 'ios-web') {
        continue;
      }
      filtered.push(s);
    }
  }

  return filtered;
}

async function sendNotificationToUser(userId, payload, options = {}) {
  const isCall = payload && payload.data && (payload.data.type === 'call_incoming' || payload.data.type === 'meeting' || payload.data.callerId);
  const isAnnouncement = payload && payload.data && payload.data.type === 'admin_announcement';

  const payloadData = payload && payload.data ? payload.data : {};

  // Note: Active chat suppression is handled per-device by the Service Worker (sw.js -> isChatActivelyViewed)
  // so that backgrounded mobile devices or secondary devices never miss notifications due to a stale socket state.

  // Duplicate Protection: Only throttle if the exact same messageId (or identical title+body) is triggered twice within 500ms
  if (!isCall && !isAnnouncement) {
    const msgId = payloadData.messageId || (payload && payload.messageId);
    const dedupKey = msgId
      ? `${userId}:${msgId}`
      : `${userId}:${payload && payload.title ? payload.title : ''}:${payload && payload.body ? payload.body : ''}`;
    const now = Date.now();
    const lastTime = lastPushTimestamps.get(dedupKey) || 0;
    if (now - lastTime < PUSH_THROTTLE_MS) {
      logger.info('PUSH', `Throttled duplicate push notification to user: ${userId} (${now - lastTime}ms since last identical push)`);
      return { success: true, sentCount: 0, reason: 'Throttled (Duplicate protection)' };
    }
    lastPushTimestamps.set(dedupKey, now);
    if (lastPushTimestamps.size > 500) {
      for (const [k, ts] of lastPushTimestamps.entries()) {
        if (now - ts > 60000) lastPushTimestamps.delete(k);
      }
    }
  }

  let subscriptions = filterDuplicateUserEndpoints(await getCachedSubscriptions(userId));
  if (!subscriptions || subscriptions.length === 0) {
    logger.info('PUSH', `No subscriptions found for user: ${userId}`);
    return { success: false, sentCount: 0, reason: 'No subscriptions found' };
  }

  // Suppress Native Android FCM push when the user is actively viewing this exact 1-on-1 or Salon chat
  // (Web Push endpoints continue to be filtered per-tab locally inside sw.js -> isChatActivelyViewed)
  const isChatOrReaction = Boolean(
    options.suppressIfActiveInChat ||
    payloadData.channel === 'direct' ||
    payloadData.channel === 'salon' ||
    (payload && typeof payload.tag === 'string' && payload.tag.startsWith('reaction-'))
  );
  if (!isCall && !isAnnouncement && isChatOrReaction) {
    const activeTargetId = options.salonId
      || payloadData.salonId
      || (payload && payload.salonId)
      || options.contactId
      || payloadData.contactId
      || payloadData.senderId
      || (payload && (payload.contactId || payload.senderId))
      || null;

    if (activeTargetId && isUserActiveInChat(userId, activeTargetId)) {
      subscriptions = subscriptions.filter(
        sub => !(sub && typeof sub.endpoint === 'string' && sub.endpoint.startsWith('fcm:'))
      );
      if (subscriptions.length === 0) {
        logger.info('PUSH', `Suppressed FCM push for user ${userId} (actively viewing chat ${activeTargetId})`);
        return { success: true, sentCount: 0, reason: 'Suppressed (Active chat open)' };
      }
    }
  }

  let finalPayload = payload;
  try {
    const hideContent = await getCachedUserPushPrivacy(userId);
    if (hideContent) {
      finalPayload = getPrivacyPayload(payload);
    }
  } catch (err) {
    console.error('[-] Error applying push privacy filter:', err.message);
  }

  const sentCount = await sendBatchNotifications(subscriptions, finalPayload, 15);
  const logTitle = typeof finalPayload === 'string' ? 'Push' : finalPayload.title;
  const logBody = typeof finalPayload === 'string' ? '' : finalPayload.body;
  logger.info('PUSH', `Sent push notification to user: ${userId} (${sentCount}/${subscriptions.length} succeeded)`, { title: logTitle, body: logBody });
  return { success: true, sentCount, total: subscriptions.length };
}

async function sendNotificationToAdmin(payload) {
  const adminSubscriptions = filterDuplicateUserEndpoints(await db.getAdminSubscriptions());
  if (!adminSubscriptions || adminSubscriptions.length === 0) {
    return { success: false, sentCount: 0, reason: 'No admin subscriptions found' };
  }

  const sentCount = await sendBatchNotifications(adminSubscriptions, payload, 15);
  return { success: true, sentCount, total: adminSubscriptions.length };
}

async function sendNotificationToAll(payload) {
  const allSubscriptions = filterDuplicateUserEndpoints(await db.getAllPushSubscriptions());
  if (!allSubscriptions || allSubscriptions.length === 0) {
    logger.info('PUSH', 'No push subscriptions found in database for broadcast push');
    return { success: false, sentCount: 0, reason: 'No subscriptions found' };
  }

  const sentCount = await sendBatchNotifications(allSubscriptions, payload, 15);
  const logTitle = typeof payload === 'string' ? 'Push Broadcast' : payload.title;
  const logBody = typeof payload === 'string' ? '' : payload.body;
  logger.info('PUSH', `Sent broadcast push notification (${sentCount}/${allSubscriptions.length} succeeded)`, { title: logTitle, body: logBody });
  return { success: true, sentCount, total: allSubscriptions.length };
}

async function dismissNotificationsForUser(userId, { contactId = null, salonId = null, all = false } = {}) {
  if (!userId || (!contactId && !salonId && !all)) {
    return { success: false, sentCount: 0 };
  }

  const targetKey = all ? 'all' : (salonId ? `salon:${salonId}` : `contact:${contactId}`);
  const dedupKey = `${userId}:${targetKey}`;
  const now = Date.now();
  const prevTs = lastDismissTimestamps.get(dedupKey) || 0;
  if (now - prevTs < DISMISS_THROTTLE_MS) {
    return { success: true, sentCount: 0, reason: 'Throttled' };
  }
  lastDismissTimestamps.set(dedupKey, now);
  if (lastDismissTimestamps.size > 500) {
    for (const [k, ts] of lastDismissTimestamps.entries()) {
      if (now - ts > 60000) lastDismissTimestamps.delete(k);
    }
  }

  const subscriptions = await getCachedSubscriptions(userId);
  if (!subscriptions || subscriptions.length === 0) {
    return { success: false, sentCount: 0, reason: 'No subscriptions' };
  }

  const sStr = salonId ? String(salonId) : '';
  const cStr = contactId ? String(contactId) : '';
  const tag = sStr ? `salon-${sStr}` : (cStr ? `contact-${cStr}` : 'digicom_general');

  const webDismissPayload = JSON.stringify({
    type: 'dismiss_notification',
    tag,
    salonId: sStr || null,
    contactId: cStr || null,
    all: Boolean(all),
    data: {
      type: 'dismiss_notification',
      tag,
      salonId: sStr || null,
      contactId: cStr || null,
      all: Boolean(all)
    }
  });

  let sentCount = 0;
  await Promise.all(
    subscriptions.map(async (sub) => {
      if (!sub || !sub.endpoint) return;
      try {
        // IMPORTANT: Silent background dismissal push is ONLY sent to Native Android FCM v2 endpoints.
        // Browser Web Push enforces userVisibleOnly=true: sending silent push payloads without title/body
        // causes Chrome/Android Web Push to generate phantom generic "DigiCom - Nouveau message reçu." alerts!
        if (sub.endpoint.startsWith('fcm:') && sub.p256dh === 'fcm-native-v2') {
          const ok = await sendFcmDismissNotification(sub, { salonId: sStr, contactId: cStr, tag, all: Boolean(all) });
          if (ok) sentCount++;
        }
      } catch (err) {
        if (err && (err.statusCode === 410 || err.statusCode === 404 || err.statusCode === 400)) {
          await db.deleteSubscriptionByEndpoint(sub.endpoint).catch(() => {});
          invalidateUserCache(userId);
        }
      }
    })
  );

  return { success: true, sentCount };
}

initVapid();
initFirebase();

module.exports = {
  setActiveChatChecker,
  getPublicKey,
  generateAndSaveVapidKeys,
  getAbsoluteUrl,
  signFcmActionToken,
  verifyFcmActionToken,
  sendNotificationToSubscription,
  sendNotificationToUser,
  sendNotificationToAdmin,
  sendNotificationToAll,
  dismissNotificationsForUser,
  invalidateUserCache,
  invalidateAllPushCache
};

