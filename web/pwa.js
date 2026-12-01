/* Phần riêng của web app: cài ra màn hình chính và tải dữ liệu ngoại tuyến. Bản APK không dùng tệp này. */
(() => {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!('serviceWorker' in navigator) || !window.caches) return;
  navigator.serviceWorker.register('sw.js');

  const bar = document.createElement('div');
  bar.style.cssText = 'position:fixed;left:10px;right:10px;bottom:calc(10px + env(safe-area-inset-bottom,0px));z-index:10000;background:#fff;color:#1f2a2e;border-radius:14px;box-shadow:0 2px 14px rgba(0,0,0,.35);padding:12px;font-size:14px;line-height:1.4;max-width:460px;margin:auto';
  const show = (text, buttons = []) => {
    bar.textContent = text;
    buttons.forEach(([label, fn]) => { const b = document.createElement('button'); b.textContent = label; b.style.cssText = 'margin:8px 8px 0 0;padding:8px 12px'; b.onclick = fn; bar.appendChild(b); });
    document.body.appendChild(bar);
  };
  const hide = () => bar.remove();
  const close = ['Đóng', hide];
  const sha1 = async buf => [...new Uint8Array(await crypto.subtle.digest('SHA-1', buf))].map(x => x.toString(16).padStart(2, '0')).join('');
  const manifest = async () => (await fetch('offline-files.json', { cache: 'no-store' })).json();
  const mark = () => caches.open('e07mark');
  const activeName = async () => { const r = await (await mark()).match('active'); return r ? r.text() : null; };
  const complete = async (name, m) => {
    const c = await caches.open(name);
    for (const f of Object.keys(m.files)) if (!await c.match(encodeURI(f))) return false;
    return true;
  };

  let busy = false;
  async function download(asked) {
    if (busy) return; busy = true;
    try {
      if (navigator.storage && navigator.storage.persist) await navigator.storage.persist();   // xin trình duyệt đừng tự xóa
      const m = await manifest(), name = 'e07-' + m.ver, before = await activeName();
      if (before === name && await complete(name, m)) { if (asked) show('Đã đủ dữ liệu ngoại tuyến, đang là bản mới nhất.', [close]); return; }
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
      show(old ? 'Đã tải bản mới.' : 'Xong. Bản đồ dùng được khi không có mạng.', old ? [['Mở lại', () => location.reload()], ['Để sau', hide]] : [close]);
    } catch (e) {
      show('Chưa tải xong: ' + e.message + '. Phần đã tải được giữ lại.', [['Tải tiếp', () => download(true)], close]);
    } finally { busy = false; }
  }

  async function check() {
    if (ios && !standalone) { show('iPhone/iPad: mở bằng Safari, bấm Chia sẻ → “Thêm vào MH chính”, rồi mở từ biểu tượng mới để tải dữ liệu.', [['Đã hiểu', hide]]); return; }
    if (!navigator.onLine) {
      if (!await activeName()) show('Chưa tải dữ liệu ngoại tuyến. Hãy mở lại khi có mạng.', [close]);
      return;
    }
    try {
      await navigator.serviceWorker.ready;
      const have = await activeName();
      if (have || standalone) await download(false);   // đã cài: tự tải và tự cập nhật
      else show('Tải dữ liệu để dùng khi mất mạng (nên dùng Wi-Fi).', [['Tải ngay', () => download(true)], ['Để sau', hide]]);
    } catch (e) { /* mạng chập chờn: bỏ qua */ }
  }

  addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    const go = () => { hide(); e.prompt(); };
    const menuBtn = document.getElementById('pwa-install');
    if (menuBtn) { menuBtn.hidden = false; menuBtn.onclick = go; }
  });

  const menu = document.getElementById('lyr');   // thêm mục vào menu lớp
  const box = document.createElement('div');
  box.innerHTML = '<button class="lyr-fn" id="pwa-dl">Tải / kiểm tra dữ liệu ngoại tuyến</button><button class="lyr-fn" id="pwa-install" hidden>Cài ứng dụng ra màn hình chính</button>';
  const keep = () => { if (menu.firstChild && box.parentNode !== menu) menu.appendChild(box); };
  new MutationObserver(keep).observe(menu, { childList: true });
  menu.appendChild(box);
  box.querySelector('#pwa-dl').onclick = () => navigator.onLine ? download(true) : activeName().then(n => show(n ? 'Đang mất mạng. Dữ liệu ngoại tuyến đã có trên máy.' : 'Chưa có dữ liệu, cần mạng để tải.', [close]));

  addEventListener('online', check);
  check();
})();
