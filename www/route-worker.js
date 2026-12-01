/* Web Worker: nạp dữ liệu đường (data/roads.bin) và tính tuyến ở luồng nền để giao diện không bị đơ. */
importScripts('router.js');
let G = null;
self.onmessage = async e => {
  const m = e.data;
  try {
    if (m.cmd === 'load') {
      let buf = null;
      for (const url of m.urls) {   // thử lần lượt: bản nén .gz trước, rồi bản thô
        try {
          const res = await fetch(url);
          if (!res.ok) continue;
          if (/\.gz(\?|$)/.test(url) && typeof DecompressionStream !== 'undefined' && res.headers.get('content-encoding') !== 'gzip')
            buf = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
          else buf = await res.arrayBuffer();
          break;
        } catch (err) { /* thử đường dẫn kế tiếp */ }
      }
      if (!buf) throw new Error('không tải được data/roads.bin');
      G = RoadRouter.parse(buf);
      postMessage({ id: m.id, ok: true, info: { V: G.V, S: G.S, built: G.hdr.built } });
    } else if (m.cmd === 'route') {
      if (!G) throw new Error('dữ liệu đường chưa sẵn sàng');
      postMessage({ id: m.id, ok: true, res: RoadRouter.route(G, m.from, m.to, m.opt) });
    }
  } catch (err) { postMessage({ id: m.id, ok: false, error: String((err && err.message) || err) }); }
};
