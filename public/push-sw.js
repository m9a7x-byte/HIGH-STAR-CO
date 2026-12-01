self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

// Only handle documents. API requests and signed-in data are never cached.
self.addEventListener('fetch', event => {
  if (event.request.mode !== 'navigate' || event.request.method !== 'GET'
    || new URL(event.request.url).origin !== self.location.origin) return;

  event.respondWith(fetch(event.request).catch(() => new Response(
    '<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>VOGA</title><main style="margin:3rem auto;padding:1rem;max-width:26rem;font:1rem system-ui;color:#0e3c63"><h1>VOGA</h1><p>الاتصال بالإنترنت غير متاح. حاول مجدداً بعد عودة الاتصال.</p><a href="/">إعادة المحاولة</a></main></html>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
  )));
});

self.addEventListener('push', event => {
  let data;
  try {
    data = event.data?.json() || {};
  } catch {
    data = { body: event.data?.text() || '' };
  }

  event.waitUntil(self.registration.showNotification(data.title || 'VOGA', {
    body: data.body || data.message || '',
    icon: '/push-icon-192x192.png',
    badge: '/push-badge-96x96.png',
    image: data.image || undefined,
    tag: data.tag || data.notificationId || 'voga-notification',
    dir: 'rtl',
    lang: 'ar',
    data: { url: data.url || '/' }
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();

  let target = new URL('/', self.location.origin);
  try {
    const url = new URL(event.notification.data?.url || '/', self.location.origin);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) target = url;
  } catch {
    // A malformed action falls back to this portal.
  }

  event.waitUntil((async () => {
    if (target.origin === self.location.origin) {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const existing = windows.find(client => new URL(client.url).origin === target.origin);
      if (existing) {
        try {
          const client = existing.url === target.href ? existing : await existing.navigate(target.href);
          if (client) return client.focus();
        } catch {
          // The previous window may have closed while handling the notification.
        }
      }
    }
    return self.clients.openWindow(target.href);
  })());
});
