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
  const target = new URL((event.notification.data && event.notification.data.url) || '/umbra', self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        try {
          await client.focus();
          if ('navigate' in client) await client.navigate(target);
          return;
        } catch (e) {
          // Try the next window, then fall back to opening a new one.
        }
      }
      await self.clients.openWindow(target);
    })(),
  );
});