// Service Worker for the naru PWA
// Cache only manifest (needed for PWA install). HTML and JS are never pre-cached
// so a rebuild + refresh always picks up the latest assets.
const CACHE_NAME = 'naru-v1';
const urlsToCache = [
  '/manifest.json'
];

// Install event
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(urlsToCache))
  );
  self.skipWaiting();
});

// Fetch event — network-first for everything except hashed assets
self.addEventListener('fetch', event => {
  const url = event.request.url;

  // Never intercept API requests or WebSocket upgrades
  if (url.includes('/api/') || url.includes('/ws')) {
    return;
  }

  // Navigation requests (HTML) — always go to network, no caching
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(() => caches.match('/manifest.json').then(() =>
        new Response('<h1>Offline</h1><p>Please check your connection.</p>', {
          headers: { 'Content-Type': 'text/html' }
        })
      ))
    );
    return;
  }

  // Hashed assets (JS/CSS in /assets/) — cache-first since filenames change per build
  if (url.includes('/assets/')) {
    event.respondWith(
      caches.match(event.request).then(cached => {
        if (cached) return cached;
        return fetch(event.request).then(response => {
          if (response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
          }
          return response;
        });
      })
    );
    return;
  }

  // Everything else — network-first
  event.respondWith(
    fetch(event.request).catch(() => caches.match(event.request).then(cached => cached || Response.error()))
  );
});

// Activate event — purge old caches
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(cacheNames =>
      Promise.all(
        cacheNames
          .filter(name => name !== CACHE_NAME)
          .map(name => caches.delete(name))
      )
    )
  );
  self.clients.claim();
});

// Push notification event
const MAX_SHOWN_NOTIFICATIONS = 15;

self.addEventListener('push', event => {
  if (!event.data) return;

  let payload;
  try {
    payload = event.data.json();
  } catch {
    payload = { title: 'naru', body: event.data.text() };
  }

  const options = {
    body: payload.body || '',
    icon: '/logo-256.png',
    badge: '/logo-128.png',
    data: payload.data || {},
    tag: payload.data?.tag || `${payload.data?.sessionId || 'global'}:${payload.data?.code || 'default'}`,
    renotify: true
  };
  // naru (M6): "remind me in 1 hour" (the server signed a snooze token into the push).
  if (payload.data?.snooze) {
    const korean = (self.navigator?.language || '').toLowerCase().startsWith('ko');
    options.actions = [{ action: 'snooze', title: korean ? '1시간 뒤 다시 알림' : 'Remind me in 1 hour' }];
  }

  event.waitUntil((async () => {
    // naru: Android caps a site's notifications (Samsung: 25) and then drops new
    // ones silently, and every session gets its own tag — close the oldest first.
    const shown = await self.registration.getNotifications();
    for (const old of shown.slice(0, Math.max(0, shown.length - (MAX_SHOWN_NOTIFICATIONS - 1)))) {
      old.close();
    }
    await self.registration.showNotification(payload.title || 'naru', options);
  })());
});

// Notification click event
self.addEventListener('notificationclick', event => {
  event.notification.close();

  if (event.action === 'snooze') {
    const data = event.notification.data || {};
    event.waitUntil(fetch('/api/notification-snooze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: data.snooze, title: event.notification.title, body: event.notification.body, data })
    }).catch(() => {}));
    return;
  }

  const sessionId = event.notification.data?.sessionId;
  const provider = event.notification.data?.provider || null;
  const speechId = event.notification.data?.speechId || null;
  // naru (M5): "voice reply ready" opens the session and plays it.
  const urlPath = sessionId ? `/session/${sessionId}${speechId ? `?play=${encodeURIComponent(speechId)}` : ''}` : '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async clientList => {
      for (const client of clientList) {
        if (client.url.includes(self.location.origin)) {
          await client.focus();
          client.postMessage({
            type: 'notification:navigate',
            sessionId: sessionId || null,
            speechId,
            provider,
            urlPath
          });
          return;
        }
      }
      return self.clients.openWindow(urlPath);
    })
  );
});
