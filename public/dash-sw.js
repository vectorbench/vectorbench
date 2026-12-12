// The owner's notifications from /dash (worker/push.js). A held reply draft
// arrives as a push; tapping it opens X's composer with the reply filled in.
self.addEventListener('push', (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {}
  const title = message.title || 'VectorBench';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: message.body || 'Something on /dash needs you.',
      tag: message.tag || undefined,
      renotify: Boolean(message.tag),
      requireInteraction: true,
      icon: '/icon-192.png',
      badge: '/favicon-48.png',
      data: { url: message.url || '/dash' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || '/dash', self.location.origin).href;
  event.waitUntil(self.clients.openWindow(url));
});
