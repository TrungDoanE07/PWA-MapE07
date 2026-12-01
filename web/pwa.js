/* Phần riêng của web app: tự tải dữ liệu ngoại tuyến, chỉ hiện tiến độ khi đang tải. Bản APK không dùng tệp này. */
(() => {
  if (!('serviceWorker' in navigator) || !window.caches) return;
  navigator.serviceWorker.register('sw.js');

  const bar = document.createElement('div');
  bar.style.cssText = 'position:fixed;left:10px;right:10px;bottom:calc(10px + env(safe-area-inset-bottom,0px));z-index:10000;background:#fff;color:#1f2a2e;border-radius:14px;box-shadow:0 2px 14px rgba(0,0,0,.35);padding:12px;font-size:14px;line-height:1.4;max-width:460px;margin:auto';
  bar.style.pointerEvents = 'none';
  const show = text => { bar.textContent = text; if (!bar.isConnected) document.body.appendChild(bar); };
  const hide = () => bar.remove();
  const sha1 = async buf => [...new Uint8Array(await crypto.subtle.digest('SHA-1', buf))].map(x => x.toString(16).padStart(2, '0')).join('');
  const manifest = async () => (await fetch('offline-files.json', { cache: 'no-store' })).json();
  const mark = () => caches.open('e07mark');
  const activeName = async () => { const r = await (await mark()).match('active'); return r ? r.text() : null; };
  const complete = async (name, m) => {
    const c = await caches.open(name);
    for (const f of Object.keys(m.files)) if (!await c.match(encodeURI(f))) return false;
    return true;
  };

  let busy = false, retry = null;
  async function download() {
    if (busy) return; busy = true;
    try {
      if (navigator.storage && navigator.storage.persist) await navigator.storage.persist();   // xin trình duyệt đừng tự xóa
      const m = await manifest(), name = 'e07-' + m.ver, before = await activeName();
      if (before === name && await complete(name, m)) return;   // đã đủ: không hiện gì
      const cache = await caches.open(name), old = before && before !== name ? await caches.open(before) : null;
      const list = Object.entries(m.files); let done = 0, next = 0, failed = null;
      const worker = async () => {
        while (!failed && next < list.length) {
          const [file, hash] = list[next++], key = encodeURI(file);
          try {
            let res = await cache.match(key);   // đã tải ở lần trước thì bỏ qua (tải tiếp)
            if (!res) {
              const prev = old && await old.match(key);
              if (prev && await sha1(await prev.clone().arrayBuffer()) === hash) res = prev;   // không đổi: chép lại
              else {
                const net = await fetch(key + '?_dl=' + hash, { cache: 'no-store' });
                if (!net.ok) throw new Error('mã ' + net.status);
                const body = await net.arrayBuffer();
                if (await sha1(body) !== hash) throw new Error('máy chủ chưa cập nhật xong, thử lại sau ít phút');
                res = new Response(body, { headers: { 'Content-Type': net.headers.get('Content-Type') || 'application/octet-stream' } });
              }
              await cache.put(key, res);
            }
            show('Đang tải dữ liệu ngoại tuyến: ' + (++done) + '/' + list.length + ' tệp. Giữ ứng dụng mở…');
          } catch (e) { failed = new Error(file + ' (' + e.message + ')'); }
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      if (failed) throw failed;
      await (await mark()).put('active', new Response(name));   // chỉ đổi bản khi đã đủ tệp
      await Promise.all((await caches.keys()).filter(k => k.startsWith('e07-') && k !== name).map(k => caches.delete(k)));
      hide();   // xong thì im lặng; bản mới được dùng ở lần mở sau
    } catch (e) {   // phần đã tải được giữ lại, tự thử tiếp
      if (bar.isConnected) show('Đang chờ mạng để tải tiếp dữ liệu…');
      clearTimeout(retry); retry = setTimeout(start, 15000);
    } finally { busy = false; }
  }

  async function start() {
    if (!navigator.onLine) return;   // sự kiện 'online' sẽ gọi lại
    await navigator.serviceWorker.ready;
    await download();
  }
  addEventListener('online', start);
  start();
})();
