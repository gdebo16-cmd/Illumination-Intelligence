// Service worker for Umbra approval notifications (lib/umbra/push.ts sends them).
// It only shows a notification when a push arrives, and opens the Flicker's chat when it is tapped.
// It caches nothing, so the app itself behaves exactly as before.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = {};
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Umbra', {
      body: data.body || '',
      tag: data.tag || undefined,
      icon: '/icons/umbra-180.png',
      data: { url: data.url || '/umbra' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || '/umbra', self.location.origin);
  // Only open our own app, never a URL from a bad payload.
  if (target.origin !== self.location.origin || !target.pathname.startsWith('/umbra')) {
    target.pathname = '/umbra';
    target.search = '';
    target.hash = '';
  }
  const href = target.href;
  const path = target.pathname + target.search + target.hash;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        try {
          let here;
          try { here = new URL(client.url); } catch (e) { continue; }
          if (here.origin !== target.origin) continue;
          await client.focus();
          if (client.url !== href && 'navigate' in client) {
            try { await client.navigate(href); } catch (e) { /* iOS often ignores navigate; postMessage below still opens the link. */ }
          }
          if (client.postMessage) client.postMessage({ type: 'umbra-open', url: path });
          return;
        } catch (e) {
          // Try the next window, then fall back to opening a new one.
        }
      }
      await self.clients.openWindow(href);
    })(),
  );
});