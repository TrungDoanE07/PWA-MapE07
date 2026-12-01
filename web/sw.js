// Phục vụ từ bản đã tải ĐẦY ĐỦ gần nhất; chưa có thì lấy qua mạng.
async function active() {
  const r = await (await caches.open('e07mark')).match('active');
  return r ? caches.open(await r.text()) : null;
}
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return;   // Goong, OpenStreetMap: đi thẳng
  if (url.searchParams.has('_dl') || /\/(sw\.js|offline-files\.json)$/.test(url.pathname)) return;   // lệnh tải bản mới luôn qua mạng
  e.respondWith((async () => {
    const c = await active();
    const hit = c && await c.match(req.mode === 'navigate' ? './' : req, { ignoreSearch: true, ignoreVary: true });
    return hit || fetch(req).catch(() => new Response('', { status: 404 }));   // 404 để app thử tên tệp khác
  })());
});
