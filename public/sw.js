// Only here to show a friendly page when the server can't be reached. Nothing
// is stored, so you always run the version that's on the server.
const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Not connected</title>
<style>:root{color-scheme:light dark}body{font:16px system-ui,sans-serif;display:grid;place-content:center;min-height:90vh;text-align:center;padding:0 24px}a{color:inherit;display:inline-block;margin-top:12px;padding:9px 18px;border:1px solid;border-radius:9px;text-decoration:none}p{max-width:34ch;opacity:.75}</style>
<h1>Can’t reach your server</h1><p>It may be turned off, or this device may not be connected to it.</p><div><a href="/">Try again</a></div></html>`;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate' || new URL(e.request.url).pathname !== '/') return;
  e.respondWith(fetch(e.request).catch(() => new Response(PAGE, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});

// Notifications from the server, also when the desktop is closed.
const isSafari = /Safari\//.test(self.navigator.userAgent) && !/Chrome\/|Chromium\//.test(self.navigator.userAgent);
self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data.json(); } catch { /* show something anyway: browsers insist */ }
  e.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // An open desktop shows its own message. Safari wants to see one every time.
    if (!isSafari && m.app !== 'settings' && pages.some((c) => c.visibilityState === 'visible' && new URL(c.url).pathname === '/')) return;
    await self.registration.showNotification(m.title || 'Reminder', { body: m.body ?? '', icon: '/icons/192.png', tag: `${m.app} ${m.title} ${m.body}`, requireInteraction: m.app === 'clock', data: { app: m.app ?? '' } });
  })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const { app } = e.notification.data;
  e.waitUntil((async () => {
    const page = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).find((c) => new URL(c.url).pathname === '/');
    if (!page) return self.clients.openWindow(`/?open=${encodeURIComponent(app)}`);
    page.postMessage({ open: app });
    await page.focus();
  })());
});
