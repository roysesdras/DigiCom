const webpush = require('web-push');
const path = require('path');
const fs = require('fs');
const db = require('./database');

const keysFile = path.join(__dirname, 'data', 'vapid.json');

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

    let payloadObj = typeof payload === 'string' ? JSON.parse(payload) : payload;
    if (typeof payloadObj === 'object' && payloadObj !== null) {
      if (!payloadObj.icon) payloadObj.icon = '/img/icon-192.webp';
      if (!payloadObj.badge) payloadObj.badge = '/img/badge-72.webp';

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

    // Call notifications need short TTL (45s) and high urgency to wake screen, while messages get long TTL
    const pushOptions = {
      TTL: isCall ? 45 : 2419200,
      urgency: 'high',
      topic: isCall ? 'call' : undefined,
      headers: isCall ? { Urgency: 'high', Topic: 'call' } : { Urgency: 'high' }
    };

    await webpush.sendNotification(pushSubscription, payloadString, pushOptions);
    return true;
  } catch (err) {
    console.error(`[-] Push error for endpoint ${subscription.endpoint ? subscription.endpoint.substring(0, 30) : 'unknown'}...:`, err.statusCode || err.message);
    if (err.statusCode === 410 || err.statusCode === 404 || err.statusCode === 400) {
      console.log('[*] Invalid/expired subscription removed from DB:', subscription.endpoint.substring(0, 40));
      await db.deleteSubscriptionByEndpoint(subscription.endpoint);
    }
    return false;
  }
}

const logger = require('./logger');

async function sendNotificationToUser(userId, payload) {
  const subscriptions = await db.getSubscriptionsByUserId(userId);
  if (!subscriptions || subscriptions.length === 0) {
    logger.info('PUSH', `No subscriptions found for user: ${userId}`);
    return { success: false, sentCount: 0, reason: 'No subscriptions found' };
  }

  let finalPayload = payload;
  try {
    const hideContent = await db.getUserPushPrivacy(userId);
    if (hideContent) {
      const payloadObj = typeof payload === 'string' ? JSON.parse(payload) : { ...payload };
      const isCall = (payloadObj && payloadObj.data && (payloadObj.data.type === 'call_incoming' || payloadObj.data.callerId)) ||
                     (payloadObj && payloadObj.title && payloadObj.title.toLowerCase().includes('appel'));

      if (!isCall) {
        finalPayload = {
          ...payloadObj,
          title: 'DigiCom',
          body: 'Nouveau message confidentiel reçu'
        };
      }
    }
  } catch (err) {
    console.error('[-] Error applying push privacy filter:', err.message);
  }

  const results = await Promise.all(
    subscriptions.map(sub => sendNotificationToSubscription(sub, finalPayload))
  );
  const sentCount = results.filter(Boolean).length;
  logger.info('PUSH', `Sent push notification to user: ${userId} (${sentCount}/${subscriptions.length} succeeded)`, { title: finalPayload.title, body: finalPayload.body });
  return { success: true, sentCount, total: subscriptions.length };
}

async function sendNotificationToAdmin(payload) {
  const adminSubscriptions = await db.getAdminSubscriptions();
  if (!adminSubscriptions || adminSubscriptions.length === 0) {
    return { success: false, sentCount: 0, reason: 'No admin subscriptions found' };
  }

  const results = await Promise.all(
    adminSubscriptions.map(sub => sendNotificationToSubscription(sub, payload))
  );
  const sentCount = results.filter(Boolean).length;
  return { success: true, sentCount, total: adminSubscriptions.length };
}

async function sendNotificationToAll(payload) {
  const allSubscriptions = await db.getAllPushSubscriptions();
  if (!allSubscriptions || allSubscriptions.length === 0) {
    logger.info('PUSH', 'No push subscriptions found in database for broadcast push');
    return { success: false, sentCount: 0, reason: 'No subscriptions found' };
  }

  const results = await Promise.all(
    allSubscriptions.map(sub => sendNotificationToSubscription(sub, payload))
  );
  const sentCount = results.filter(Boolean).length;
  logger.info('PUSH', `Sent broadcast push notification (${sentCount}/${allSubscriptions.length} succeeded)`, { title: payload.title, body: payload.body });
  return { success: true, sentCount, total: allSubscriptions.length };
}

initVapid();

module.exports = {
  getPublicKey,
  generateAndSaveVapidKeys,
  sendNotificationToSubscription,
  sendNotificationToUser,
  sendNotificationToAdmin,
  sendNotificationToAll
};
