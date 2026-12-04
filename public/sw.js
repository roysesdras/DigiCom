/**
 * DigiCom Service Worker - PWA Offline Support & Background Web Push Dispatcher
 */

const CACHE_NAME = 'digicom-pwa-v1565';
const MEDIA_CACHE_NAME = 'digicom-media-v1';
const ASSETS_TO_CACHE = [
  '/',
  '/index.html',
  '/socket.io/socket.io.js',
  '/css/style.min.css',
  '/js/qrcode.min.js',
  '/js/idb-store.min.js',
  '/js/push-client.min.js',
  '/js/guided-tour.min.js',
  '/js/app.min.js',
  '/img/icon.webp',
  '/img/bubble.webp',
  '/img/bot.webp',
  '/img/logos_notif.png',
  '/img/logos_notif.webp',
  '/img/icon-192.webp',
  '/img/icon-192.png',
  '/img/icon-512.webp',
  '/img/icon-512.png',
  '/img/apple-touch-icon.webp',
  '/img/apple-touch-icon.png',
  '/img/favicon.webp',
  '/img/favicon.png',
  '/img/badge-72.webp',
  '/img/badge-72.png',
  '/img/stickers/stk_thumbs_up.svg',
  '/img/stickers/stk_fire.svg',
  '/img/stickers/stk_heart_love.svg',
  '/img/stickers/stk_party_popper.svg',
  '/img/stickers/stk_rocket.svg',
  '/img/stickers/stk_laugh.svg',
  '/img/stickers/stk_cool.svg',
  '/img/stickers/stk_pray_thanks.svg',
  '/img/stickers/stk_shield_check.svg',
  '/img/stickers/stk_100.svg',
  '/img/stickers/stk_clap.svg',
  '/img/stickers/stk_muscle.svg',
  '/img/stickers/stk_money.svg',
  '/img/stickers/stk_handshake.svg',
  '/img/stickers/stk_coffee.svg',
  '/img/stickers/stk_mind_blown.svg',
  '/manifest.json'
];

// Strip external Cloudflare beacon scripts from cached HTML so Chrome never blocks window.onload on external requests
async function buildCleanHtmlResponse(res) {
  if (!res) return null;
  try {
    const rawHtml = await res.clone().text();
    const cleanHtml = rawHtml.replace(/<script[^>]*cloudflareinsights\.com[^>]*><\/script>/gi, '');
    return new Response(cleanHtml, {
      status: 200,
      statusText: 'OK',
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache'
      }
    });
  } catch (e) {
    return res;
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const newCache = await caches.open(CACHE_NAME);
      // 1. Zero-gap seed: copy existing assets from previous digicom-pwa-* cache in < 5ms
      try {
        const allKeys = await caches.keys();
        const prevCacheName = allKeys.reverse().find(k => k.startsWith('digicom-pwa-') && k !== CACHE_NAME);
        if (prevCacheName) {
          const prevCache = await caches.open(prevCacheName);
          const prevRequests = await prevCache.keys();
          await Promise.all(
            prevRequests.map(async (req) => {
              const match = await prevCache.match(req);
              if (match) await newCache.put(req, match.clone());
            })
          );
        }
      } catch (e) { }

      // 2. Refresh assets from network
      await Promise.all(
        ASSETS_TO_CACHE.map(async (url) => {
          try {
            const res = await fetch(url, { cache: 'reload' });
            if (res && res.status === 200) {
              if (url === '/' || url === '/index.html') {
                const clean = await buildCleanHtmlResponse(res);
                await newCache.put(url, clean);
              } else {
                await newCache.put(url, res);
              }
            }
          } catch (err) {
            console.warn(`[SW] Non-blocking cache skip for ${url}:`, err.message);
          }
        })
      );

      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME && key !== MEDIA_CACHE_NAME && key !== 'digicom-share-target-v1') {
            console.log('[SW] Purging stale cache key:', key);
            return caches.delete(key);
          }
        })
      );
      await self.clients.claim();
    })()
  );
});

// Helper: Trim media cache to max items
async function trimMediaCache(maxItems = 150) {
  try {
    const cache = await caches.open(MEDIA_CACHE_NAME);
    const keys = await cache.keys();
    if (keys.length > maxItems) {
      for (let i = 0; i < keys.length - maxItems; i++) {
        await cache.delete(keys[i]);
      }
    }
  } catch (e) { }
}

// Range 206 helper for offline audio/video streaming playback
async function handleRangeMediaResponse(request, cachedResponse) {
  const rangeHeader = request.headers.get('range');
  if (!rangeHeader || !cachedResponse) return cachedResponse;

  try {
    const arrayBuffer = await cachedResponse.arrayBuffer();
    const bytes = rangeHeader.replace(/bytes=/, '').split('-');
    const total = arrayBuffer.byteLength;
    const start = parseInt(bytes[0], 10);
    const end = bytes[1] ? parseInt(bytes[1], 10) : total - 1;

    if (start >= total || end >= total) {
      return new Response('', {
        status: 416,
        statusText: 'Requested Range Not Satisfiable',
        headers: { 'Content-Range': `bytes */${total}` }
      });
    }

    const chunk = arrayBuffer.slice(start, end + 1);
    return new Response(chunk, {
      status: 206,
      statusText: 'Partial Content',
      headers: {
        'Content-Type': cachedResponse.headers.get('Content-Type') || 'audio/webm',
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Content-Length': String(chunk.byteLength),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=31536000, immutable'
      }
    });
  } catch (e) {
    return cachedResponse;
  }
}

// Fetch event listener with Smart Network-First for Navigation & Version-Exact Caching for Assets
self.addEventListener('fetch', (event) => {
  let url;
  try {
    url = new URL(event.request.url);
  } catch (e) {
    return;
  }

  // Intercept Android / Web Share Target POST requests (/share-target)
  if (event.request.method === 'POST' && url.origin === self.location.origin && url.pathname === '/share-target') {
    event.respondWith(
      (async () => {
        try {
          const formData = await event.request.formData();
          const title = formData.get('title') || '';
          const text = formData.get('text') || '';
          const sharedUrl = formData.get('url') || '';
          const mediaFiles = formData.getAll('media');

          await caches.delete('digicom-share-target-v1');
          const shareCache = await caches.open('digicom-share-target-v1');

          const validFiles = [];
          for (let i = 0; i < mediaFiles.length; i++) {
            const f = mediaFiles[i];
            if (f && typeof f.size === 'number' && f.size > 0) {
              const key = `/__shared_file_${validFiles.length}__`;
              await shareCache.put(
                key,
                new Response(f, {
                  headers: {
                    'Content-Type': f.type || 'application/octet-stream',
                    'X-File-Name': encodeURIComponent(f.name || `capture_${Date.now()}.png`),
                    'X-File-Size': String(f.size)
                  }
                })
              );
              validFiles.push({
                cacheKey: key,
                name: f.name || `capture_${Date.now()}.png`,
                type: f.type || 'application/octet-stream',
                size: f.size
              });
            }
          }

          await shareCache.put(
            '/__shared_meta__',
            new Response(
              JSON.stringify({
                title: String(title),
                text: String(text),
                url: String(sharedUrl),
                files: validFiles,
                timestamp: Date.now()
              }),
              { headers: { 'Content-Type': 'application/json' } }
            )
          );

          return Response.redirect('/?shared=1&twa=1', 303);
        } catch (err) {
          console.error('[SW] Share Target error:', err);
          return Response.redirect('/?shared=1&twa=1', 303);
        }
      })()
    );
    return;
  }

  // Intercept Cloudflare Insights external beacon script in 0ms so Chrome Android never shows a top loading bar waiting for it
  if (url.hostname.includes('cloudflareinsights.com')) {
    event.respondWith(
      new Response('/* noop */', {
        status: 200,
        headers: {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=31536000, immutable'
        }
      })
    );
    return;
  }

  // Bypass socket.io WebSocket polling/transports, API endpoints, uploads and native audio/video media streaming
  // Note: /socket.io/socket.io.js is allowed to be cached for instant 0ms offline launch
  if (
    event.request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    (url.pathname.startsWith('/socket.io/') && !url.pathname.endsWith('socket.io.js')) ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/uploads/') ||
    event.request.destination === 'audio' ||
    event.request.destination === 'video'
  ) {
    return;
  }

  // 1. Instant Start: Cache-First with Background Revalidation for Navigation (Instant paint, zero loading bar)
  if (event.request.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        let cachedHTML =
          (await cache.match('/index.html')) ||
          (await cache.match('/')) ||
          (await cache.match(event.request, { ignoreSearch: true })) ||
          (await caches.match('/index.html', { ignoreSearch: true })) ||
          (await caches.match('/', { ignoreSearch: true }));

        // Always revalidate in background asynchronously without blocking page render
        fetch(event.request).then(async (networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const cleanRes = await buildCleanHtmlResponse(networkResponse);
            const c = await caches.open(CACHE_NAME);
            await c.put('/index.html', cleanRes.clone());
            await c.put('/', cleanRes.clone());
          }
        }).catch(() => null);

        // Instant launch from local cache (< 2ms) with guaranteed non-redirected status
        if (cachedHTML) {
          return await buildCleanHtmlResponse(cachedHTML);
        }

        // First launch fallback: wait for network
        try {
          const netRes = await fetch(event.request);
          if (netRes && netRes.status === 200) {
            const cleanRes = await buildCleanHtmlResponse(netRes);
            const c = await caches.open(CACHE_NAME);
            c.put('/index.html', cleanRes.clone()).catch(() => { });
            c.put('/', cleanRes.clone()).catch(() => { });
            return cleanRes;
          }
        } catch (e) { }

        return new Response('Application hors-ligne', { status: 503, statusText: 'Offline' });
      })()
    );
    return;
  }

  // 2. Instant Decoupled Stale-While-Revalidate for Static Assets (CSS, JS, Fonts, Images)
  event.respondWith(
    (async () => {
      try {
        const cache = await caches.open(CACHE_NAME);
        // Try exact match first, then ignoreSearch in active cache, then across all caches (zero network wait on version bump)
        let cachedResponse =
          (await cache.match(event.request)) ||
          (await cache.match(event.request, { ignoreSearch: true })) ||
          (await cache.match(url.pathname)) ||
          (await caches.match(event.request, { ignoreSearch: true })) ||
          (await caches.match(url.pathname, { ignoreSearch: true }));

        // Asynchronous background revalidation (never blocks the render thread)
        const fetchPromise = fetch(event.request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              cache.put(event.request, networkResponse.clone()).catch(() => { });
              cache.put(url.pathname, networkResponse.clone()).catch(() => { });
            }
            return networkResponse;
          })
          .catch(() => null);

        // Instant response from cache (< 2ms) - kills Chrome's top loading bar
        if (cachedResponse) {
          return cachedResponse;
        }

        // If not in cache (first time download), await network fetch
        const netResponse = await fetchPromise;
        if (netResponse && netResponse.status !== 0) return netResponse;

        try {
          const directRes = await fetch(event.request);
          if (directRes && directRes.status !== 0) return directRes;
        } catch (e) { }

        return new Response('Ressource indisponible hors-ligne', { status: 503, statusText: 'Offline' });
      } catch (err) {
        console.warn('[SW] Fetch handler error:', err);
        try {
          return await fetch(event.request);
        } catch (e) {
          return new Response('Ressource indisponible hors-ligne', { status: 503, statusText: 'Offline' });
        }
      }
    })()
  );
});

// Track current active chat in SW for instant foreground suppression
self.currentActiveChat = self.currentActiveChat || { contactId: null, salonId: null, isVisible: false };
// Sequential push queue & stacking state so rapid bursts of messages never race or overwrite each other
self.pushProcessQueue = self.pushProcessQueue || Promise.resolve();
self.recentPushMessageIds = self.recentPushMessageIds || new Map(); // messageId -> timestamp
self.notifStackState = self.notifStackState || new Map(); // notifTag -> { count, messages, updatedAt }

function clearNotifStackByTag(tag) {
  if (!tag || !self.notifStackState) return;
  self.notifStackState.delete(String(tag));
}

function clearNotifStackByMatch(contactId, salonId, all = false) {
  if (!self.notifStackState) return;
  if (all) {
    self.notifStackState.clear();
    return;
  }
  if (contactId) {
    const cStr = String(contactId);
    const cClean = cStr.replace(/^admin_/, '');
    self.notifStackState.delete(`contact-${cStr}`);
    self.notifStackState.delete(`contact-${cClean}`);
    self.notifStackState.delete(`contact-admin_${cClean}`);
  }
  if (salonId) {
    const sStr = String(salonId);
    self.notifStackState.delete(`salon-${sStr}`);
  }
}

async function isChatActivelyViewed(targetContactId, targetSalonId) {
  try {
    const cTarget = targetContactId ? String(targetContactId).replace(/^admin_/, '') : null;
    const sTarget = targetSalonId ? String(targetSalonId) : null;
    if (!cTarget && !sTarget) return false;

    // 1. First verify if ANY window client is genuinely visible on screen right now (< 1ms when app is backgrounded/locked)
    const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const visibleClients = (windowClients || []).filter(
      (client) => client && (client.visibilityState === 'visible' || client.focused === true)
    );

    // If screen is off or app is minimized/closed, return false immediately with zero timeout delay!
    if (visibleClients.length === 0) {
      if (self.currentActiveChat) {
        self.currentActiveChat.isVisible = false;
      }
      return false;
    }

    // 2. Direct memory check (only trusted when a window is confirmed visible)
    const active = self.currentActiveChat;
    if (active && active.isVisible) {
      const cActive = active.contactId ? String(active.contactId).replace(/^admin_/, '') : null;
      const sActive = active.salonId ? String(active.salonId) : null;
      if (cTarget && cActive && cTarget === cActive) return true;
      if (sTarget && sActive && sTarget === sActive) return true;
    }

    // 3. Query visible window clients (handles cold SW restarts while app is open)
    for (const client of visibleClients) {
      try {
        const isMatch = await new Promise((resolve) => {
          const timeout = setTimeout(() => resolve(false), 120);
          const channel = new MessageChannel();
          channel.port1.onmessage = (msgEvent) => {
            clearTimeout(timeout);
            resolve(Boolean(msgEvent.data && msgEvent.data.isActiveChat));
          };
          client.postMessage({
            type: 'QUERY_ACTIVE_CHAT',
            contactId: cTarget,
            salonId: sTarget
          }, [channel.port2]);
        });
        if (isMatch) return true;
      } catch (e) { }
    }
  } catch (err) {
    console.warn('[SW] isChatActivelyViewed check error:', err);
  }
  return false;
}

// Web Push Event Handler (Sequential Queue + Instant Wakeup + Active Tab Suppression)
self.addEventListener('push', (event) => {
  let data = {
    title: 'DigiCom',
    body: 'Nouveau message reçu.',
    icon: '/img/icon-192.webp',
    badge: '/img/badge-72.webp',
    data: { url: '/' }
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      data = { ...data, ...parsed };
    } catch (e) {
      data.body = event.data.text();
    }
  }

  const payloadData = data.data || {};
  let notifTag = 'digicom-general';
  const isAnnouncement = payloadData.type === 'admin_announcement';
  const isMeeting = payloadData.type === 'meeting';
  const isCall = payloadData.type === 'incoming_call' || payloadData.type === 'call_request' || payloadData.type === 'call_incoming';
  const isUrgentAlert = isCall || isMeeting;

  if (data.tag) {
    notifTag = data.tag;
  } else if (isAnnouncement) {
    notifTag = 'digicom-announcement-' + (payloadData.announcementId || Date.now());
  } else if (isMeeting && (payloadData.salonId || data.salonId)) {
    notifTag = 'meeting-' + (payloadData.salonId || data.salonId);
  } else if (payloadData.salonId || data.salonId) {
    notifTag = 'salon-' + (payloadData.salonId || data.salonId);
  } else if (payloadData.contactId || payloadData.senderId || data.contactId) {
    notifTag = 'contact-' + (payloadData.contactId || payloadData.senderId || data.contactId);
  }

  const handlePushTask = async () => {
    // Silent Cross-Device Notification Dismissal (when conversation was read or answered on PC / another device)
    if (data.type === 'dismiss_notification' || payloadData.type === 'dismiss_notification') {
      const dismissAll = Boolean(data.all || payloadData.all);
      const targetContactId = payloadData.contactId || data.contactId || payloadData.senderId || null;
      const targetSalonId = payloadData.salonId || data.salonId || null;
      clearNotifStackByMatch(targetContactId, targetSalonId, dismissAll);
      if (notifTag) clearNotifStackByTag(notifTag);

      try {
        const notifications = await self.registration.getNotifications();
        if (notifications && notifications.length > 0) {
          notifications.forEach((notif) => {
            if (dismissAll) {
              clearNotifStackByTag(notif.tag);
              notif.close();
              return;
            }
            const d = notif.data || {};
            const tag = notif.tag || '';
            let shouldClose = false;
            if (targetContactId) {
              const cStr = String(targetContactId);
              const cClean = cStr.replace(/^admin_/, '');
              if (
                tag === `contact-${cStr}` || tag.includes(`contact-${cStr}`) ||
                tag === `contact-${cClean}` || tag.includes(`contact-${cClean}`) ||
                (cClean && tag.includes(cClean)) ||
                String(d.contactId) === cStr || String(d.contactId) === cClean ||
                String(d.senderId) === cStr || String(d.senderId) === cClean ||
                (d.url && (d.url.includes(`contact=${cStr}`) || d.url.includes(`contact=${cClean}`)))
              ) {
                shouldClose = true;
              }
            }
            if (targetSalonId) {
              const sStr = String(targetSalonId);
              if (
                tag === `salon-${sStr}` || tag.includes(`salon-${sStr}`) ||
                (sStr && tag.includes(sStr)) ||
                String(d.salonId) === sStr ||
                (d.url && d.url.includes(`salon=${sStr}`))
              ) {
                shouldClose = true;
              }
            }
            if (shouldClose) {
              clearNotifStackByTag(tag);
              notif.close();
            }
          });
        }
        const remaining = await self.registration.getNotifications();
        if ((!remaining || remaining.length === 0) && self.navigator && 'clearAppBadge' in self.navigator) {
          self.navigator.clearAppBadge().catch(() => { });
        }
      } catch (dismissErr) {
        console.warn('[-] SW cross-device dismiss error:', dismissErr);
      }
      return;
    }

    const now = Date.now();
    const incomingMsgId = payloadData.messageId || data.messageId || null;

    // Deduplicate identical messageId delivered twice within 30s
    if (incomingMsgId && !isCall) {
      const prevTs = self.recentPushMessageIds.get(String(incomingMsgId));
      if (prevTs && now - prevTs < 30000) {
        return;
      }
      self.recentPushMessageIds.set(String(incomingMsgId), now);
      if (self.recentPushMessageIds.size > 200) {
        for (const [k, ts] of self.recentPushMessageIds.entries()) {
          if (now - ts > 60000) self.recentPushMessageIds.delete(k);
        }
      }
    }

    // Active Foreground Suppression: If user is actively reading this exact conversation on this device, drop the notification
    if (!isCall && !isAnnouncement) {
      const targetContactId = payloadData.contactId || payloadData.senderId || data.contactId;
      const targetSalonId = payloadData.salonId || data.salonId;
      if (targetContactId || targetSalonId) {
        const isActivelyViewed = await isChatActivelyViewed(targetContactId, targetSalonId);
        if (isActivelyViewed) {
          fetch('/api/client-log', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              level: 'info',
              tag: 'SW_PUSH_SUPPRESSED',
              message: `Push notification suppressed: user is actively viewing chat (${targetContactId || targetSalonId})`,
              data: payloadData
            })
          }).catch(() => { });
          return;
        }
      }
    }

    // Stacking / Grouping for multiple consecutive messages from same contact or salon
    let finalTitle = data.title || 'DigiCom';
    let finalBody = data.body || '';
    if (typeof finalBody === 'string' && finalBody.trim().startsWith('{') && finalBody.trim().endsWith('}')) {
      try {
        const parsedB = JSON.parse(finalBody.trim());
        if (parsedB.type === 'sticker') finalBody = parsedB.name ? `Sticker · ${parsedB.name}` : 'Sticker';
        else if (parsedB.text) finalBody = parsedB.text;
      } catch (e) { }
    }
    let messageHistory = [finalBody];
    let messageCount = 1;

    if (!isUrgentAlert && !isAnnouncement && notifTag) {
      try {
        const existingNotifs = await self.registration.getNotifications({ tag: notifTag });
        const stackMem = self.notifStackState.get(notifTag);

        if (existingNotifs && existingNotifs.length > 0) {
          const oldNotif = existingNotifs[0];
          const oldData = (oldNotif && oldNotif.data) || {};
          const memRecent = stackMem && (now - stackMem.updatedAt < 10000) && stackMem.count >= (oldData.count || 1);
          const oldHistory = memRecent
            ? stackMem.messages
            : (Array.isArray(oldData.messages) ? oldData.messages : (oldNotif.body ? [oldNotif.body] : []));
          const baseCount = memRecent ? stackMem.count : (oldData.count || 1);

          messageCount = baseCount + 1;
          messageHistory = [...oldHistory, finalBody].slice(-4);
        } else if (stackMem && (now - stackMem.updatedAt < 5000)) {
          // Rapid burst (< 5s) where TWA DelegationService is still indexing the previous notification
          messageCount = stackMem.count + 1;
          messageHistory = [...stackMem.messages, finalBody].slice(-4);
        }

        if (messageCount > 1) {
          const baseTitle = (data.title || 'DigiCom').replace(/\s*\(\d+\s*messages?\)$/i, '');
          finalTitle = `${baseTitle} (${messageCount} messages)`;
          finalBody = messageHistory.join('\n');
        }

        self.notifStackState.set(notifTag, {
          count: messageCount,
          messages: messageHistory,
          updatedAt: now
        });
      } catch (err) {
        console.warn('[-] Notification grouping error:', err);
      }
    }

    let iconUrl = '/img/icon-192.png';
    let badgeUrl = '/img/badge-72.png';
    let imageUrl = '';
    try {
      if (data.icon) iconUrl = new URL(data.icon, self.location.origin).href;
    } catch (e) { }
    try {
      if (data.badge) badgeUrl = new URL(data.badge, self.location.origin).href;
    } catch (e) { }
    try {
      const rawImage = data.image || payloadData.image || '';
      if (rawImage) imageUrl = new URL(rawImage, self.location.origin).href;
    } catch (e) { }

    const options = {
      body: finalBody,
      icon: iconUrl,
      badge: badgeUrl,
      ...(imageUrl ? { image: imageUrl } : {}),
      vibrate: isUrgentAlert ? [400, 200, 400, 200, 400] : (isAnnouncement ? [300, 150, 300] : [200, 100, 200]),
      data: {
        url: payloadData.url || data.url || '/',
        salonId: payloadData.salonId || data.salonId || null,
        contactId: payloadData.contactId || payloadData.senderId || data.contactId || null,
        messageId: payloadData.messageId || data.messageId || null,
        channel: payloadData.channel || data.channel || null,
        count: messageCount,
        messages: messageHistory,
        ...payloadData
      },
      tag: notifTag,
      renotify: true,
      requireInteraction: isUrgentAlert ? true : false,
      silent: false,
      timestamp: now,
      actions: isAnnouncement
        ? [{ action: 'open', title: "Voir l'annonce" }]
        : (isMeeting
          ? [{ action: 'join_meeting', title: 'Rejoindre la réunion' }]
          : [
              { action: 'reply', title: 'Répondre' },
              { action: 'mark_read', title: 'Marquer lu' }
            ])
    };

    // App Badging API for PWA app icon on mobile / desktop
    if (self.navigator && 'setAppBadge' in self.navigator) {
      self.navigator.setAppBadge().catch(() => { });
    }

    try {
      await self.registration.showNotification(finalTitle, options);
      fetch('/api/client-log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          level: 'info',
          tag: 'SW_NOTIF_SHOWN',
          message: `Notification shown: ${finalTitle} (${finalBody})`,
          data: { tag: notifTag, messageId: incomingMsgId, count: messageCount }
        })
      }).catch(() => { });
    } catch (notifErr) {
      console.warn('[-] showNotification failed with options, trying safe fallback:', notifErr);
      try {
        await self.registration.showNotification(finalTitle, {
          body: finalBody,
          icon: iconUrl,
          badge: badgeUrl,
          tag: notifTag,
          renotify: true,
          data: options.data
        });
        fetch('/api/client-log', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            level: 'info',
            tag: 'SW_NOTIF_FALLBACK_SHOWN',
            message: `Notification fallback shown: ${finalTitle}`,
            data: { tag: notifTag }
          })
        }).catch(() => { });
      } catch (fallbackErr) {
        console.error('[-] showNotification fallback error:', fallbackErr);
        fetch('/api/client-log', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            level: 'error',
            tag: 'SW_NOTIF_FAILED',
            message: `Notification failed: ${fallbackErr.message || fallbackErr}`,
            data: { error: String(fallbackErr) }
          })
        }).catch(() => { });
      }
    }
  };

  self.pushProcessQueue = self.pushProcessQueue.then(handlePushTask, handlePushTask);
  event.waitUntil(self.pushProcessQueue);
});

// Clear stack state if user swipes notification away from Android drawer
self.addEventListener('notificationclose', (event) => {
  if (event.notification && event.notification.tag) {
    clearNotifStackByTag(event.notification.tag);
  }
});

// Notification Click Handler (Targeted foreground focus + Continuous Quick Reply & Mark Read actions)
self.addEventListener('notificationclick', (event) => {
  const notifData = (event.notification && event.notification.data) || {};
  const action = event.action;

  // 1. Inline Quick Reply directly if platform provided reply text
  if (action === 'reply' && event.reply && event.reply.trim()) {
    const targetTag = event.notification.tag;
    const replyText = event.reply.trim();
    const payload = notifData.salonId
      ? { salonId: notifData.salonId, content: { type: 'text', text: replyText } }
      : { receiverId: notifData.contactId || notifData.senderId, content: { type: 'text', text: replyText } };

    event.waitUntil((async () => {
      try {
        await fetch('/api/messages', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });

        const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of windowClients) {
          try { client.postMessage({ type: 'INLINE_REPLY_SENT', payload }); } catch (e) { }
        }

        // Keep notification alive and update conversation history so the user can continue sending more messages!
        const existingMessages = Array.isArray(notifData.messages) ? notifData.messages : (event.notification.body ? [event.notification.body] : []);
        const updatedMessages = [...existingMessages, `Vous : ${replyText}`].slice(-4);
        const updatedBody = updatedMessages.join('\n');
        const currentTitle = (event.notification.title || 'DigiCom').replace(/\s*\(\d+\s*messages?\)$/i, '');

        if (self.registration && targetTag) {
          await self.registration.showNotification(currentTitle, {
            body: updatedBody,
            icon: event.notification.icon || '/img/logos_notif.png',
            badge: event.notification.badge || '/img/badge-72.png',
            tag: targetTag,
            renotify: false,
            data: {
              ...notifData,
              messages: updatedMessages,
              body: updatedBody
            },
            actions: [
              { action: 'reply', title: 'Répondre' },
              { action: 'mark_read', title: 'Fermer' }
            ]
          });
        }
      } catch (err) {
        console.error('[-] SW Inline reply error:', err);
      }
    })());
    return;
  }

  // Only close notification if it's NOT an ongoing inline reply!
  if (event.notification && event.notification.tag) {
    clearNotifStackByTag(event.notification.tag);
  }
  event.notification.close();

  // Clear App Badge when notification is clicked
  if (self.navigator && 'clearAppBadge' in self.navigator) {
    self.navigator.clearAppBadge().catch(() => { });
  }

  // 2. Mark Read directly from notification button (disappears automatically in background)
  if (action === 'mark_read') {
    const targetTag = event.notification.tag;
    clearNotifStackByTag(targetTag);
    const payload = {
      contactId: notifData.contactId || notifData.senderId,
      salonId: notifData.salonId
    };
    event.waitUntil((async () => {
      try {
        if (targetTag) {
          const matching = await self.registration.getNotifications({ tag: targetTag });
          if (matching && matching.length > 0) {
            matching.forEach(n => n.close());
          }
        }
        await fetch('/api/messages/mark-read', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const remaining = await self.registration.getNotifications();
        if ((!remaining || remaining.length === 0) && self.navigator && 'clearAppBadge' in self.navigator) {
          self.navigator.clearAppBadge().catch(() => { });
        }
      } catch (err) {
        console.error('[-] SW Mark read error:', err);
      }
    })());
    return;
  }

  let targetPath = '/';
  const msgParam = notifData.messageId ? `&msg=${encodeURIComponent(notifData.messageId)}` : '';
  const focusParam = (action === 'reply') ? '&focus=1' : '';
  const activeContactId = notifData.contactId || notifData.senderId || null;
  const activeCallerId = notifData.callerId || notifData.senderId || null;
  const isIncomingCall = notifData.type === 'incoming_call' || notifData.type === 'call_request';

  if (notifData.url && notifData.url !== '/') {
    targetPath = notifData.url.includes('?') ? `${notifData.url}${focusParam}` : `${notifData.url}?${focusParam.replace(/^&/, '')}`;
  } else if (notifData.openRequests || notifData.type === 'contact_request') {
    targetPath = '/?openRequests=true';
  } else if (notifData.salonId) {
    targetPath = `/?salon=${encodeURIComponent(notifData.salonId)}${msgParam}${focusParam}`;
  } else if ((notifData.channel === 'support' || notifData.channel === 'sos') && notifData.senderId) {
    targetPath = `/?channel=support&sender=${encodeURIComponent(notifData.senderId)}${msgParam}${focusParam}`;
  } else if (activeContactId) {
    targetPath = `/?contact=${encodeURIComponent(activeContactId)}${msgParam}${focusParam}`;
  } else {
    targetPath = focusParam ? `/?${focusParam.replace(/^&/, '')}` : '/';
  }

  const targetUrl = new URL(targetPath, self.location.origin).href;

  // Log click event to server
  try {
    fetch('/api/client-log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        level: 'info',
        tag: 'SW_CLICK',
        message: `Notification clicked: ${event.notification.title || ''} -> target: ${targetPath}`,
        data: notifData
      })
    }).catch(() => { });
  } catch (e) { }

  const navPayload = {
    action: 'NAVIGATE_TO_SALON',
    type: 'NOTIFICATION_CLICK',
    salonId: notifData.salonId || null,
    contactId: activeContactId,
    senderId: notifData.senderId || activeContactId,
    callerId: activeCallerId,
    callAction: isIncomingCall ? (action || null) : null,
    messageId: notifData.messageId || null,
    channel: notifData.channel || null,
    focusInput: (action === 'reply'),
    url: targetUrl,
    data: {
      ...notifData,
      contactId: activeContactId,
      callerId: activeCallerId
    },
    timestamp: Date.now()
  };

  // Keep in memory for instant pickup when window resumes or becomes visible
  self.pendingNotificationNav = navPayload;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clientList) => {
      const matchingClients = clientList.filter(c => c.url && c.url.includes(self.location.origin));

      if (matchingClients.length > 0) {
        // 1. Send navigation instruction to ALL open DigiCom tabs (visible or hidden)
        for (const client of matchingClients) {
          try { client.postMessage(navPayload); } catch (e) { }
        }

        // 2. Broadcast across BroadcastChannel as guaranteed redundancy
        if (typeof BroadcastChannel !== 'undefined') {
          try {
            const bc = new BroadcastChannel('digicom_nav_channel');
            bc.postMessage(navPayload);
            bc.close();
          } catch (e) { }
        }

        // 3. Focus existing client tab directly (no background reload)
        const targetClient = matchingClients.find(c => c.focused) || matchingClients[0];
        if (targetClient && 'focus' in targetClient) {
          try {
            await targetClient.focus();
          } catch (e) {
            console.warn('[-] SW focus client error:', e);
          }
        }
        return;
      }

      // 4. Si aucune fenêtre n'est ouverte du tout, on ouvre l'app
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});

// Background Sync Handler for Offline Messages
self.addEventListener('sync', (event) => {
  if (event.tag === 'digicom-outbox-sync') {
    event.waitUntil(
      clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
        for (const client of clientList) {
          client.postMessage({ type: 'FLUSH_OUTBOX' });
        }
      })
    );
  }
});

// Helper: Convert base64 VAPID key to Uint8Array in Service Worker context
function swUrlB64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/\-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

// Automatic Background Push Token Rotation Handler (FCM / WebPush token refresh while app is closed)
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      try {
        let applicationServerKey =
          event.oldSubscription &&
          event.oldSubscription.options &&
          event.oldSubscription.options.applicationServerKey;

        if (!applicationServerKey) {
          const keyRes = await fetch('/api/vapid-public-key');
          const keyData = await keyRes.json();
          if (keyData && keyData.publicKey) {
            applicationServerKey = swUrlB64ToUint8Array(keyData.publicKey);
          }
        }

        const newSubscription =
          event.newSubscription ||
          (await self.registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey
          }));

        if (newSubscription) {
          await fetch('/api/subscribe', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              subscription: newSubscription.toJSON()
            })
          });
        }
      } catch (err) {
        console.warn('[-] SW pushsubscriptionchange sync error:', err);
      }
    })()
  );
});

// Periodic Background Sync (keeps Android TWA / Chrome App Standby Bucket active)
self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'digicom-push-keepalive') {
    event.waitUntil(
      (async () => {
        try {
          const sub = await self.registration.pushManager.getSubscription();
          if (sub) {
            await fetch('/api/subscribe', {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ subscription: sub.toJSON() })
            });
          }
        } catch (e) { }
      })()
    );
  }
});

// Real-time Push Notification Dismissal & Active Chat Presence Handler
self.addEventListener('message', (event) => {
  if (!event.data) return;

  if (event.data.type === 'GET_PENDING_NAV') {
    if (self.pendingNotificationNav && (Date.now() - self.pendingNotificationNav.timestamp < 20000)) {
      if (event.source && event.source.postMessage) {
        event.source.postMessage({
          ...self.pendingNotificationNav,
          type: 'NOTIFICATION_CLICK'
        });
      }
      self.pendingNotificationNav = null;
    }
    return;
  }

  if (event.data.type === 'SET_ACTIVE_CHAT') {
    self.currentActiveChat = {
      contactId: event.data.contactId ? String(event.data.contactId) : null,
      salonId: event.data.salonId ? String(event.data.salonId) : null,
      isVisible: event.data.isVisible !== false
    };

    // When a chat is made active, immediately dismiss any lingering notifications & reset stack for it!
    const { contactId, salonId } = self.currentActiveChat;
    clearNotifStackByMatch(contactId, salonId, false);
    event.waitUntil(
      self.registration.getNotifications().then((notifications) => {
        if (!notifications || notifications.length === 0) return;
        notifications.forEach((notif) => {
          const d = notif.data || {};
          const tag = notif.tag || '';
          let shouldClose = false;
          if (contactId) {
            const cStr = String(contactId);
            if (tag === `contact-${cStr}` || tag.includes(`contact-${cStr}`) ||
              String(d.contactId) === cStr || String(d.senderId) === cStr ||
              (d.url && d.url.includes(`contact=${cStr}`))) {
              shouldClose = true;
            }
          }
          if (salonId) {
            const sStr = String(salonId);
            if (tag === `salon-${sStr}` || tag.includes(`salon-${sStr}`) ||
              String(d.salonId) === sStr ||
              (d.url && d.url.includes(`salon=${sStr}`))) {
              shouldClose = true;
            }
          }
          if (shouldClose) {
            clearNotifStackByTag(tag);
            notif.close();
          }
        });
      }).catch(() => { })
    );
  } else if (event.data.type === 'CLEAR_ACTIVE_CHAT') {
    self.currentActiveChat = { contactId: null, salonId: null, isVisible: false };
  } else if (event.data.type === 'DISMISS_NOTIFICATIONS') {
    const { contactId, salonId, all } = event.data;
    clearNotifStackByMatch(contactId, salonId, Boolean(all));
    const sweepNotifications = async () => {
      try {
        const notifications = await self.registration.getNotifications();
        if (!notifications || notifications.length === 0) {
          if (self.navigator && 'clearAppBadge' in self.navigator) {
            self.navigator.clearAppBadge().catch(() => { });
          }
          return;
        }
        notifications.forEach((notif) => {
          if (all) {
            clearNotifStackByTag(notif.tag);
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
            clearNotifStackByTag(tag);
            notif.close();
          }
        });
        const remaining = await self.registration.getNotifications();
        if (!remaining || remaining.length === 0) {
          if (self.navigator && 'clearAppBadge' in self.navigator) {
            self.navigator.clearAppBadge().catch(() => { });
          }
        }
      } catch (err) {
        console.warn('[-] Error in SW sweepNotifications:', err);
      }
    };

    event.waitUntil((async () => {
      await sweepNotifications();
      setTimeout(sweepNotifications, 300);
      setTimeout(sweepNotifications, 800);
    })());
  }
});
