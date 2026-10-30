const webpush = require('web-push');
const path = require('path');
const fs = require('fs');
const db = require('./database');

const keysFile = path.join(__dirname, 'data', 'vapid.json');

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
  const origin = process.env.APP_URL || 'https://chat.digiroys.com';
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

  if (type === 'call_incoming' || data.callerId || titleLower.includes('appel')) {
    return payloadObj; // Do not hide call notifications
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
  subject: process.env.VAPID_SUBJECT || 'mailto:admin@digiroys.com'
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

async function sendNotificationToSubscription(subscription, payload) {
  try {
    const pushSubscription = {
      endpoint: subscription.endpoint,
      keys: {
        p256dh: subscription.p256dh,
        auth: subscription.auth
      }
    };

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

    const payloadString = JSON.stringify(payloadObj);

    const isCall = payloadObj && payloadObj.data && (payloadObj.data.type === 'call_incoming' || payloadObj.data.callerId);
    const isAppleEndpoint = Boolean(subscription.endpoint && subscription.endpoint.includes('apple.com'));

    // Generate RFC 8030 compliant topic (max 32 URL-safe base64 chars)
    // Unique per messageId so FCM treats it as an immediate high-priority event without overwriting previous unread messages in transit
    let pushTopic = undefined;
    if (isCall) {
      pushTopic = 'call';
    } else {
      const rawMsgId = (payloadObj && payloadObj.data && payloadObj.data.messageId) || (payloadObj && payloadObj.messageId);
      if (rawMsgId) {
        const cleanTopic = String(rawMsgId).replace(/[^A-Za-z0-9\-_]/g, '').slice(0, 32);
        if (cleanTopic.length > 0) {
          pushTopic = cleanTopic;
        }
      }
    }

    // Call notifications need short TTL (45s), while chat messages use 24h (86400s) TTL for immediate high-priority FCM delivery
    const extraHeaders = {};
    if (isAppleEndpoint) {
      extraHeaders['apns-priority'] = '10';
      extraHeaders['apns-push-type'] = isCall ? 'voip' : 'alert';
    }

    const pushOptions = {
      TTL: isCall ? 45 : 86400,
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

function setActiveChatChecker(fn) {
  activeChatCheckerFn = fn;
}

function isUserActiveInChat(userId, senderOrSalonId) {
  if (typeof activeChatCheckerFn === 'function') {
    return Boolean(activeChatCheckerFn(userId, senderOrSalonId));
  }
  return false;
}

async function sendNotificationToUser(userId, payload, options = {}) {
  const isCall = payload && payload.data && (payload.data.type === 'call_incoming' || payload.data.callerId);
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

  const subscriptions = await getCachedSubscriptions(userId);
  if (!subscriptions || subscriptions.length === 0) {
    logger.info('PUSH', `No subscriptions found for user: ${userId}`);
    return { success: false, sentCount: 0, reason: 'No subscriptions found' };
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
  const adminSubscriptions = await db.getAdminSubscriptions();
  if (!adminSubscriptions || adminSubscriptions.length === 0) {
    return { success: false, sentCount: 0, reason: 'No admin subscriptions found' };
  }

  const sentCount = await sendBatchNotifications(adminSubscriptions, payload, 15);
  return { success: true, sentCount, total: adminSubscriptions.length };
}

async function sendNotificationToAll(payload) {
  const allSubscriptions = await db.getAllPushSubscriptions();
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

initVapid();

module.exports = {
  setActiveChatChecker,
  getPublicKey,
  generateAndSaveVapidKeys,
  getAbsoluteUrl,
  sendNotificationToSubscription,
  sendNotificationToUser,
  sendNotificationToAdmin,
  sendNotificationToAll,
  invalidateUserCache,
  invalidateAllPushCache
};

