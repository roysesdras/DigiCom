/**
 * DigiCom Service Worker - PWA Offline Support & Background Web Push Dispatcher
 */

const CACHE_NAME = 'digicom-pwa-v1308';
const MEDIA_CACHE_NAME = 'digicom-media-v1';
const ASSETS_TO_CACHE = [
  '/',
  '/index.html',
  '/css/style.min.css',
  '/fonts/plus-jakarta-sans-latin.woff2',
  '/js/qrcode.min.js',
  '/js/idb-store.min.js',
  '/js/push-client.min.js',
  '/js/webrtc-call.min.js',
  '/js/guided-tour.min.js',
  '/js/app.min.js',
  '/img/bubble.webp',
  '/img/chat.webp',
  '/img/bot.webp',
  '/img/icon-192.webp',
  '/img/icon-192.png',
  '/img/icon-512.webp',
  '/img/icon-512.png',
  '/img/apple-touch-icon.webp',
  '/img/apple-touch-icon.png',
  '/img/favicon.webp',
  '/img/favicon.png',
  '/img/badge-72.webp',
  '/manifest.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS_TO_CACHE).catch((err) => {
        console.warn('[SW] Cache non-blocking warning:', err);
      });
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME && key !== MEDIA_CACHE_NAME) {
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
  } catch (e) {}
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

  // Bypass socket.io WebSocket polling & scripts, plus API endpoints
  if (
    event.request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/socket.io/') ||
    url.pathname.startsWith('/api/')
  ) {
    return;
  }

  // 1. Dedicated Cache-First Strategy for Media / Uploads (Images, Voice Notes, Files) with Range 206 Support
  if (url.pathname.startsWith('/uploads/')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(MEDIA_CACHE_NAME);
        const cacheKey = new Request(url.origin + url.pathname);
        let cached = await cache.match(cacheKey);

        if (cached) {
          return handleRangeMediaResponse(event.request, cached.clone());
        }

        try {
          const netRes = await fetch(cacheKey);
          if (netRes && netRes.status === 200) {
            await cache.put(cacheKey, netRes.clone());
            trimMediaCache(150);
            return handleRangeMediaResponse(event.request, netRes);
          }
          return netRes;
        } catch (err) {
          return new Response('Média indisponible hors-ligne', { status: 503, statusText: 'Offline Media' });
        }
      })()
    );
    return;
  }

  // 2. Fast Network-First with 2.5s Timeout for Navigation & HTML Entry Points (Instant mobile start, background update)
  if (event.request.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') {
    event.respondWith(
      (async () => {
        // Fast race: network vs 2.5s timeout to prevent white-screen freeze on weak mobile data
        const timeoutPromise = new Promise((_, reject) => {
          setTimeout(() => reject(new Error('SW_NAV_TIMEOUT')), 2500);
        });

        try {
          const networkResponse = await Promise.race([fetch(event.request), timeoutPromise]);
          if (networkResponse && networkResponse.status === 200) {
            const cache = await caches.open(CACHE_NAME);
            cache.put('/index.html', networkResponse.clone()).catch(() => {});
          }
          return networkResponse;
        } catch (err) {
          // Instant fallback to cached index.html
          const cache = await caches.open(CACHE_NAME);
          const cachedHTML = (await cache.match('/index.html')) || (await cache.match('/'));
          if (cachedHTML) {
            // Background revalidation
            fetch(event.request).then(async (bgRes) => {
              if (bgRes && bgRes.status === 200) {
                const c = await caches.open(CACHE_NAME);
                await c.put('/index.html', bgRes.clone());
              }
            }).catch(() => {});
            return cachedHTML;
          }
          return new Response('Application hors-ligne', { status: 503, statusText: 'Offline' });
        }
      })()
    );
    return;
  }

  // 3. Version-Exact Stale-While-Revalidate for Static Assets (CSS, JS, Fonts, Images)
  event.respondWith(
    (async () => {
      try {
        // Exact match respecting version queries (?v=...)
        let cachedResponse = await cache.match(event.request);
        if (!cachedResponse && !url.search) {
          cachedResponse = await cache.match(url.pathname);
        }

        // Fetch in parallel to keep cache fresh
        const fetchPromise = fetch(event.request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              cache.put(event.request, networkResponse.clone()).catch(() => {});
            }
            return networkResponse;
          })
          .catch(() => null);

        // If exact version is in cache, return immediately (< 10ms)
        if (cachedResponse) {
          return cachedResponse;
        }

        // If not in cache (new version deployed), await network fetch
        const netResponse = await fetchPromise;
        if (netResponse && netResponse.status !== 0) return netResponse;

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

// Web Push Event Handler (With Active Tab Suppression)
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
  const isCall = payloadData.type === 'call_incoming' || payloadData.callerId;
  const isAnnouncement = payloadData.type === 'admin_announcement';

  if (isCall) {
    notifTag = 'digicom-call-incoming';
  } else if (isAnnouncement) {
    notifTag = 'digicom-announcement-' + (payloadData.announcementId || Date.now());
  } else if (payloadData.salonId || data.salonId) {
    notifTag = 'salon-' + (payloadData.salonId || data.salonId);
  } else if (payloadData.contactId || payloadData.senderId || data.contactId) {
    notifTag = 'contact-' + (payloadData.contactId || payloadData.senderId || data.contactId);
  }

  // Log incoming push notification to server
  try {
    fetch('/api/client-log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        level: 'info',
        tag: 'SW_PUSH',
        message: `Push received: ${data.title || 'DigiCom'} -> ${data.body || ''}`,
        data: payloadData
      })
    }).catch(() => {});
  } catch (e) {}

  event.waitUntil((async () => {
    // Check if the user is ALREADY actively viewing this chat in an open visible window
    if (!isCall) {
      const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const targetContactId = payloadData.contactId || payloadData.senderId || data.contactId;
      const targetSalonId = payloadData.salonId || data.salonId;

      for (const client of windowClients) {
        if (client.visibilityState === 'visible') {
          // If active chat state in SW matches this conversation
          if (self.currentActiveChat && self.currentActiveChat.isVisible) {
            const isMatchingContact = targetContactId && String(self.currentActiveChat.contactId) === String(targetContactId);
            const isMatchingSalon = targetSalonId && String(self.currentActiveChat.salonId) === String(targetSalonId);
            if (isMatchingContact || isMatchingSalon) {
              console.log('[SW_PUSH] Suppressed push notification: user is actively viewing this chat.');
              return;
            }
          }

          // Fallback check on client URL
          if (client.url) {
            if (targetContactId && client.url.includes(`contact=${encodeURIComponent(targetContactId)}`)) {
              console.log('[SW_PUSH] Suppressed push notification via client URL match.');
              return;
            }
            if (targetSalonId && client.url.includes(`salon=${encodeURIComponent(targetSalonId)}`)) {
              console.log('[SW_PUSH] Suppressed push notification via client URL salon match.');
              return;
            }
          }
        }
      }
    }

    // Stacking / Grouping for multiple consecutive messages from same contact or salon
    let finalTitle = data.title || 'DigiCom';
    let finalBody = data.body || '';
    let messageHistory = [finalBody];
    let messageCount = 1;

    if (!isCall && !isAnnouncement && notifTag) {
      try {
        const existingNotifs = await self.registration.getNotifications({ tag: notifTag });
        if (existingNotifs && existingNotifs.length > 0) {
          const oldNotif = existingNotifs[0];
          const oldData = (oldNotif && oldNotif.data) || {};
          const oldHistory = Array.isArray(oldData.messages) ? oldData.messages : (oldNotif.body ? [oldNotif.body] : []);
          messageCount = (oldData.count || 1) + 1;
          messageHistory = [...oldHistory, finalBody].slice(-3); // Keep up to 3 most recent lines

          // Clean base title without count
          const baseTitle = (data.title || 'DigiCom').replace(/\s*\(\d+\s*messages?\)$/i, '');
          finalTitle = `${baseTitle} (${messageCount} messages)`;
          finalBody = messageHistory.join('\n');
        }
      } catch (err) {
        console.warn('[-] Notification grouping error:', err);
      }
    }

    const options = {
      body: finalBody,
      icon: new URL(data.icon || '/img/icon-192.webp', self.location.origin).href,
      badge: new URL(data.badge || '/img/badge-72.webp', self.location.origin).href,
      vibrate: isCall
        ? [1000, 500, 1000, 500, 1000, 500, 1000, 500, 1000, 500, 1000]
        : (isAnnouncement ? [300, 150, 300] : [100, 50, 100]), // Continuous ringing pattern on mobile lockscreen
      data: {
        url: payloadData.url || data.url || '/',
        salonId: payloadData.salonId || data.salonId || null,
        contactId: payloadData.contactId || payloadData.senderId || payloadData.callerId || data.contactId || null,
        callerId: payloadData.callerId || null,
        messageId: payloadData.messageId || data.messageId || null,
        channel: payloadData.channel || data.channel || null,
        count: messageCount,
        messages: messageHistory,
        ...payloadData
      },
      tag: notifTag,
      renotify: true,
      requireInteraction: isCall ? true : false,
      silent: false,
      timestamp: Date.now(),
      actions: isCall ? [
        { action: 'answer', title: 'Décrocher' },
        { action: 'reject', title: 'Refuser' }
      ] : [
        { action: 'reply', title: 'Répondre', type: 'text', placeholder: 'Écrire une réponse...' },
        { action: 'mark_read', title: 'Marquer lu' }
      ]
    };

    // App Badging API for PWA app icon on mobile / desktop
    if (self.navigator && 'setAppBadge' in self.navigator) {
      self.navigator.setAppBadge().catch(() => {});
    }

    return self.registration.showNotification(finalTitle, options);
  })());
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
          try { client.postMessage({ type: 'INLINE_REPLY_SENT', payload }); } catch (e) {}
        }

        // Keep notification alive and update conversation history so the user can continue sending more messages!
        const existingMessages = Array.isArray(notifData.messages) ? notifData.messages : (event.notification.body ? [event.notification.body] : []);
        const updatedMessages = [...existingMessages, `Vous : ${replyText}`].slice(-4);
        const updatedBody = updatedMessages.join('\n');
        const currentTitle = (event.notification.title || 'DigiCom').replace(/\s*\(\d+\s*messages?\)$/i, '');

        if (self.registration && targetTag) {
          await self.registration.showNotification(currentTitle, {
            body: updatedBody,
            icon: event.notification.icon || '/img/icon-192.webp',
            badge: event.notification.badge || '/img/badge-72.webp',
            tag: targetTag,
            renotify: false,
            data: {
              ...notifData,
              messages: updatedMessages,
              body: updatedBody
            },
            actions: [
              { action: 'reply', title: 'Répondre', type: 'text', placeholder: 'Écrire une autre réponse...' },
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
  event.notification.close();

  // Clear App Badge when notification is clicked
  if (self.navigator && 'clearAppBadge' in self.navigator) {
    self.navigator.clearAppBadge().catch(() => {});
  }

  // 2. Mark Read directly from notification button (disappears automatically in background)
  if (action === 'mark_read') {
    const targetTag = event.notification.tag;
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
          self.navigator.clearAppBadge().catch(() => {});
        }
      } catch (err) {
        console.error('[-] SW Mark read error:', err);
      }
    })());
    return;
  }

  // 3. Reject Call directly from notification button without opening app
  if (action === 'reject') {
    const callerId = notifData.callerId || notifData.contactId || notifData.senderId;
    event.waitUntil((async () => {
      try {
        if (callerId) {
          await fetch('/api/calls/reject', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ callerId })
          });
        }
        const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of windowClients) {
          try { client.postMessage({ type: 'CALL_REJECTED_FROM_SW', callerId }); } catch (e) {}
        }
      } catch (err) {
        console.error('[-] SW Call Reject error:', err);
      }
    })());
    return;
  }

  let targetPath = '/';
  const msgParam = notifData.messageId ? `&msg=${encodeURIComponent(notifData.messageId)}` : '';
  const focusParam = (action === 'reply') ? '&focus=1' : '';
  const callerContactId = notifData.callerId || notifData.contactId || notifData.senderId;

  if (notifData.type === 'call_incoming' || notifData.callerId) {
    targetPath = `/?contact=${encodeURIComponent(callerContactId)}&openCall=true&callerId=${encodeURIComponent(callerContactId)}&callerName=${encodeURIComponent(notifData.callerName || '')}&callType=${encodeURIComponent(notifData.callType || 'audio')}&action=${encodeURIComponent(action || '')}`;
  } else if (notifData.openRequests || notifData.type === 'contact_request') {
    targetPath = '/?openRequests=true';
  } else if (notifData.salonId) {
    targetPath = `/?salon=${encodeURIComponent(notifData.salonId)}${msgParam}${focusParam}`;
  } else if ((notifData.channel === 'support' || notifData.channel === 'sos') && notifData.senderId) {
    targetPath = `/?channel=support&sender=${encodeURIComponent(notifData.senderId)}${msgParam}${focusParam}`;
  } else if (notifData.contactId || notifData.senderId) {
    const cid = notifData.contactId || notifData.senderId;
    targetPath = `/?contact=${encodeURIComponent(cid)}${msgParam}${focusParam}`;
  } else if (notifData.url && notifData.url !== '/') {
    targetPath = notifData.url.includes('?') ? `${notifData.url}${focusParam}` : `${notifData.url}?${focusParam.replace(/^&/, '')}`;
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
    }).catch(() => {});
  } catch (e) {}

  const navPayload = {
    action: 'NAVIGATE_TO_SALON',
    type: 'NOTIFICATION_CLICK',
    salonId: notifData.salonId || null,
    contactId: callerContactId || notifData.contactId || notifData.senderId || null,
    senderId: notifData.senderId || callerContactId || null,
    callerId: callerContactId || null,
    callAction: action || null,
    messageId: notifData.messageId || null,
    channel: notifData.channel || null,
    focusInput: (action === 'reply'),
    url: targetUrl,
    data: { ...notifData, contactId: callerContactId, callerId: callerContactId },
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
          try { client.postMessage(navPayload); } catch (e) {}
        }

        // 2. Broadcast across BroadcastChannel as guaranteed redundancy
        if (typeof BroadcastChannel !== 'undefined') {
          try {
            const bc = new BroadcastChannel('digicom_nav_channel');
            bc.postMessage(navPayload);
            bc.close();
          } catch (e) {}
        }

        // 3. Focus and Navigate existing client to the target conversation
        const targetClient = matchingClients.find(c => c.focused) || matchingClients[0];
        if (targetClient) {
          if ('navigate' in targetClient) {
            try {
              await targetClient.navigate(targetUrl);
            } catch (e) {}
          }
          if ('focus' in targetClient) {
            return targetClient.focus();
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

// Track current active chat in SW for instant foreground suppression
self.currentActiveChat = { contactId: null, salonId: null, isVisible: false };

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

    // When a chat is made active, immediately dismiss any lingering notifications for it!
    const { contactId, salonId } = self.currentActiveChat;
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
            notif.close();
          }
        });
      }).catch(() => {})
    );
  } else if (event.data.type === 'CLEAR_ACTIVE_CHAT') {
    self.currentActiveChat = { contactId: null, salonId: null, isVisible: false };
  } else if (event.data.type === 'DISMISS_NOTIFICATIONS') {
    const { contactId, salonId, all } = event.data;
    const sweepNotifications = async () => {
      try {
        const notifications = await self.registration.getNotifications();
        if (!notifications || notifications.length === 0) {
          if (self.navigator && 'clearAppBadge' in self.navigator) {
            self.navigator.clearAppBadge().catch(() => {});
          }
          return;
        }
        notifications.forEach((notif) => {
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
        const remaining = await self.registration.getNotifications();
        if (!remaining || remaining.length === 0) {
          if (self.navigator && 'clearAppBadge' in self.navigator) {
            self.navigator.clearAppBadge().catch(() => {});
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
  } else if (event.data.type === 'DISMISS_CALL_NOTIFICATIONS') {
    event.waitUntil(
      self.registration.getNotifications().then((notifications) => {
        if (!notifications || notifications.length === 0) return;
        notifications.forEach((notif) => {
          const tag = notif.tag || '';
          const d = notif.data || {};
          if (tag.includes('call') || d.type === 'call_incoming' || d.callerId) {
            notif.close();
          }
        });
      }).catch(() => {})
    );
  }
});
