/* Bộ tìm đường ngoại tuyến cho 3 tỉnh Đắk Lắk, Khánh Hòa, Lâm Đồng.
 * Chạy trong Web Worker (route-worker.js) hoặc Node. Không phụ thuộc thư viện ngoài.
 *
 *   const g = RoadRouter.parse(arrayBuffer);                         // nạp roads.bin
 *   const r = RoadRouter.route(g, [lng, lat], [lng, lat], { veh: 'car' | 'moto', alt: 2 });
 *   r.routes[i] = { coords, dist (m), dur (giây), steps, segs }  hoặc r.error
 *
 * Thuật toán: A* hai chiều (thế năng đối xứng, nhất quán) trên đồ thị đoạn đường; tuyến thay thế bằng phương pháp phạt.
 * Thời gian = bảng tốc độ theo loại đường Việt Nam (CFG) + phạt nút giao/đèn đỏ + giảm tốc đoạn quanh co. Chưa có dữ liệu kẹt xe.
 */
(function (root) {
  'use strict';
  const CFG = {
    // Tốc độ chạy thực tế trung bình (km/h) theo loại đường OSM: 0 cao tốc, 1 quốc lộ lớn (trunk), 2 primary, 3 secondary, 4 tertiary, 5 unclassified, 6 đường khu dân cư, 7 đường dịch vụ, 8 đường đất
    speed: { car: [80, 52, 46, 40, 34, 28, 20, 14, 12], moto: [0, 44, 42, 38, 33, 28, 22, 16, 14] },
    maxspeedK: { car: 0.85, moto: 0.8 },   // nếu OSM có maxspeed: tốc độ không quá hệ số này nhân biển báo
    unpavedK: 0.65, linkK: 0.7, minSpeed: 6,
    // đoạn quanh co (độ ngoặt tổng cộng trên mỗi km → hệ số tốc độ)
    curve: { car: [[0, 1], [60, 0.93], [120, 0.84], [200, 0.74]], moto: [[0, 1], [60, 0.96], [120, 0.90], [200, 0.82]] },
    sigS: 20,                              // giây chờ trung bình ở mỗi đèn giao thông
    juncS: { car: 5, moto: 3 },            // giây cộng thêm khi đi qua ngã ba/ngã tư
    fixedS: { car: 90, moto: 45 },         // giây cố định đầu/cuối hành trình
    alt: { count: 2, penalty: 1.7, maxShare: 0.7, maxDetour: 1.4, attempts: 4 },
    // Chi phí tìm đường = thời gian + distK × chiều dài (giây trên mét). Càng lớn càng ưu tiên đường ngắn, ít đi vòng sang quốc lộ nhanh.
    // Thời gian HIỂN THỊ vẫn là thời gian thật (không cộng phần này). Nếu vẫn thấy đi vòng thì tăng (0.045); nếu đường quá chậm thì giảm (0.02); 0 = như cũ.
    distK: 0.03,
    snapMaxM: 3000                         // điểm chọn cách đường xa hơn mức này thì báo ngoài vùng
  };
  const T = { 0: 'u8' };

  /* ---------- Nạp tệp ---------- */
  function parse(buf) {
    const dv = new DataView(buf);
    const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
    if (magic !== 'RDG1') throw new Error('Tệp roads.bin không đúng định dạng');
    const hl = dv.getUint32(4, true);
    const hdr = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hl)));
    const base = 8 + hl, g = { hdr, V: hdr.V, S: hdr.S, bbox: hdr.bbox, _p: {} };
    const ctor = { Int32Array, Uint32Array, Float32Array, Uint8Array };
    hdr.sections.forEach(s => {
      if (s.k === 'names') g.names = new TextDecoder().decode(new Uint8Array(buf, base + s.o, s.n)).split('\n');
      else g[s.k] = new ctor[s.t](buf, base + s.o, s.n);
    });
    buildIndex(g);
    return g;
  }

  /* ---------- Chỉ mục không gian cho việc dò điểm gần nhất ---------- */
  function buildIndex(g) {
    const cs = 0.01, minLon = g.bbox[0] - 0.02, minLat = g.bbox[1] - 0.02;
    const nx = Math.ceil((g.bbox[2] - minLon) / cs) + 3, ny = Math.ceil((g.bbox[3] - minLat) / cs) + 3;
    g.cell = cs; g.minLon = minLon; g.minLat = minLat; g.nx = nx; g.ny = ny;
    const cnt = new Uint32Array(nx * ny + 1), last = new Int32Array(nx * ny).fill(-1);
    const visit = (cb) => {
      for (let s = 0; s < g.S; s++) {
        let px = g.vLon[g.segA[s]] / 1e6, py = g.vLat[g.segA[s]] / 1e6;
        const k0 = g.shapeOff[s], k1 = g.shapeOff[s + 1];
        for (let k = k0; k <= k1; k++) {
          const x = k < k1 ? g.shLon[k] / 1e6 : g.vLon[g.segB[s]] / 1e6, y = k < k1 ? g.shLat[k] / 1e6 : g.vLat[g.segB[s]] / 1e6;
          const n = Math.max(1, Math.ceil(Math.max(Math.abs(x - px), Math.abs(y - py)) / (cs * 0.5)));
          for (let q = (k === k0 ? 0 : 1); q <= n; q++) {
            const xx = px + (x - px) * q / n, yy = py + (y - py) * q / n;
            const c = Math.floor((yy - minLat) / cs) * nx + Math.floor((xx - minLon) / cs);
            if (c >= 0 && c < nx * ny && last[c] !== s) { last[c] = s; cb(c, s); }
          }
          px = x; py = y;
        }
      }
    };
    visit(c => { cnt[c + 1]++; });
    for (let i = 0; i < nx * ny; i++) cnt[i + 1] += cnt[i];
    const fill = cnt.slice(0, nx * ny), arr = new Uint32Array(cnt[nx * ny]);
    last.fill(-1);
    visit((c, s) => { arr[fill[c]++] = s; });
    g.cellOff = cnt; g.cellSeg = arr;
  }

  /* ---------- Chi phí từng đoạn theo phương tiện ---------- */
  function prepare(g, veh) {
    if (g._p[veh]) return g._p[veh];
    const S = g.S, cost = new Float32Array(S), gen = new Float32Array(S), allow = new Uint8Array(S), sp = CFG.speed[veh], ct = CFG.curve[veh];
    let vmax = 1;
    for (let s = 0; s < S; s++) {
      const f = g.segFlags[s], al = veh === 'car' ? (f & 3) : ((f >> 2) & 3);
      let v = sp[g.segCls[s]];
      if (!al || !v) continue;
      if (g.segSpd[s]) v = Math.min(v, g.segSpd[s] * CFG.maxspeedK[veh]);
      if (f & 16) v *= CFG.unpavedK;
      if (f & 32) v *= CFG.linkK;
      if (g.segCls[s] >= 1 && g.segCls[s] <= 5) { const c = g.segCurve[s] * 2; let m = 1; for (const [lim, mu] of ct) if (c >= lim) m = mu; v *= m; }
      v = Math.max(v, CFG.minSpeed);
      if (v > vmax) vmax = v;
      allow[s] = al; cost[s] = g.segLen[s] / (v / 3.6) + g.segSig[s] * CFG.sigS; gen[s] = cost[s] + CFG.distK * g.segLen[s];
    }
    const pen = new Float32Array(g.V);
    for (let v = 0; v < g.V; v++) pen[v] = (g.vSig[v] ? CFG.sigS : 0) + (g.adjOff[v + 1] - g.adjOff[v] >= 3 ? CFG.juncS[veh] : 0);
    return (g._p[veh] = { cost, gen, allow, pen, c: (3.6 / vmax + CFG.distK) * 0.97 });
  }

  /* ---------- Dò điểm gần nhất trên đường ---------- */
  function segXY(g, s) {
    const k0 = g.shapeOff[s], k1 = g.shapeOff[s + 1], n = k1 - k0 + 2, x = new Float64Array(n), y = new Float64Array(n);
    x[0] = g.vLon[g.segA[s]] / 1e6; y[0] = g.vLat[g.segA[s]] / 1e6;
    for (let k = k0; k < k1; k++) { x[k - k0 + 1] = g.shLon[k] / 1e6; y[k - k0 + 1] = g.shLat[k] / 1e6; }
    x[n - 1] = g.vLon[g.segB[s]] / 1e6; y[n - 1] = g.vLat[g.segB[s]] / 1e6;
    return { x, y, n };
  }
  function snap(g, lng, lat, veh) {
    const P = prepare(g, veh), kx = 111320 * Math.cos(lat * Math.PI / 180), ky = 110540, cs = g.cell, wm = cs * kx;
    const cx = Math.floor((lng - g.minLon) / cs), cy = Math.floor((lat - g.minLat) / cs), maxR = Math.ceil(CFG.snapMaxM / wm) + 1;
    let bs = -1, bd = Infinity;
    const scan = (ix, iy) => {
      if (ix < 0 || iy < 0 || ix >= g.nx || iy >= g.ny) return;
      const c = iy * g.nx + ix;
      for (let q = g.cellOff[c]; q < g.cellOff[c + 1]; q++) {
        const s = g.cellSeg[q]; if (!P.allow[s]) continue;
        const { x, y, n } = segXY(g, s);
        for (let i = 0; i + 1 < n; i++) {
          const ax = (x[i] - lng) * kx, ay = (y[i] - lat) * ky, dx = (x[i + 1] - x[i]) * kx, dy = (y[i + 1] - y[i]) * ky, l2 = dx * dx + dy * dy;
          const u = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0, d = Math.hypot(ax + u * dx, ay + u * dy);
          if (d < bd) { bd = d; bs = s; }
        }
      }
    };
    for (let r = 0; r <= maxR; r++) {
      if (r === 0) scan(cx, cy);
      else { for (let d = -r; d <= r; d++) { scan(cx + d, cy - r); scan(cx + d, cy + r); } for (let d = -r + 1; d <= r - 1; d++) { scan(cx - r, cy + d); scan(cx + r, cy + d); } }
      if (bs >= 0 && bd <= r * wm) break;
    }
    if (bs < 0 || bd > CFG.snapMaxM) return null;
    const { x, y, n } = segXY(g, bs);   // tính lại chi tiết cho đoạn đã chọn: đoạn con, điểm chiếu, vị trí dọc đường
    let bi = 0, bt = 0, bb = Infinity;
    for (let i = 0; i + 1 < n; i++) {
      const ax = (x[i] - lng) * kx, ay = (y[i] - lat) * ky, dx = (x[i + 1] - x[i]) * kx, dy = (y[i + 1] - y[i]) * ky, l2 = dx * dx + dy * dy;
      const u = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0, d = Math.hypot(ax + u * dx, ay + u * dy);
      if (d < bb) { bb = d; bi = i; bt = u; }
    }
    let along = 0, total = 0;
    for (let i = 0; i + 1 < n; i++) { const L = Math.hypot((x[i + 1] - x[i]) * kx, (y[i + 1] - y[i]) * ky); if (i < bi) along += L; else if (i === bi) along += L * bt; total += L; }
    return { seg: bs, i: bi, t: bt, px: x[bi] + (x[bi + 1] - x[bi]) * bt, py: y[bi] + (y[bi + 1] - y[bi]) * bt, frac: total ? along / total : 0, along, total, dist: bb, lng, lat, xy: { x, y, n } };
  }

  /* ---------- Hàng đợi ưu tiên ---------- */
  class Heap {
    constructor() { this.k = new Float64Array(4096); this.v = new Int32Array(4096); this.n = 0; }
    push(key, val) {
      if (this.n === this.k.length) { const k2 = new Float64Array(this.n * 2), v2 = new Int32Array(this.n * 2); k2.set(this.k); v2.set(this.v); this.k = k2; this.v = v2; }
      let i = this.n++; const k = this.k, v = this.v;
      while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
      k[i] = key; v[i] = val;
    }
    get top() { return this.n ? this.k[0] : Infinity; }
    pop() {
      const k = this.k, v = this.v, r = v[0], key = k[--this.n], val = v[this.n]; let i = 0;
      for (;;) { let c = 2 * i + 1; if (c >= this.n) break; if (c + 1 < this.n && k[c + 1] < k[c]) c++; if (k[c] >= key) break; k[i] = k[c]; v[i] = v[c]; i = c; }
      if (this.n) { k[i] = key; v[i] = val; }
      return r;
    }
  }

  /* ---------- A* hai chiều ---------- */
  function search(g, P, cost, s, t) {
    const V = g.V, W = g._w || (g._w = { gf: new Float64Array(V), gb: new Float64Array(V), pf: new Int32Array(V), pb: new Int32Array(V), uf: new Int32Array(V), ub: new Int32Array(V), df: new Uint8Array(V), db: new Uint8Array(V) });
    const { gf, gb, pf, pb, uf, ub, df, db } = W; gf.fill(Infinity); gb.fill(Infinity); pf.fill(-1); pb.fill(-1); df.fill(0); db.fill(0);
    const kx = 111320 * Math.cos(s.lat * Math.PI / 180), ky = 110540, c = P.c, pen = P.pen, A = g.segA, B = g.segB, adjOff = g.adjOff, adj = g.adj, allow = P.allow;
    const hT = v => Math.hypot((g.vLon[v] / 1e6 - t.px) * kx, (g.vLat[v] / 1e6 - t.py) * ky) * c;
    const hS = v => Math.hypot((g.vLon[v] / 1e6 - s.px) * kx, (g.vLat[v] / 1e6 - s.py) * ky) * c;
    const pot = v => 0.5 * (hT(v) - hS(v));
    const hf = new Heap(), hb = new Heap(), sideF = {}, sideB = {};
    let mu = Infinity, meet = -1, direct = false;
    const ss = s.seg, st = t.seg;
    if (ss === st) {   // cùng một đoạn đường: có thể đi thẳng
      if (s.frac <= t.frac && (allow[ss] & 1)) { mu = (t.frac - s.frac) * cost[ss]; direct = true; }
      else if (s.frac > t.frac && (allow[ss] & 2)) { mu = (s.frac - t.frac) * cost[ss]; direct = true; }
    }
    const initF = (v, val, side) => { if (val < gf[v]) { gf[v] = val; sideF[v] = side; } };
    const initB = (v, val, side) => { if (val < gb[v]) { gb[v] = val; sideB[v] = side; } };
    if (allow[ss] & 1) initF(B[ss], (1 - s.frac) * cost[ss], 0);
    if (allow[ss] & 2) initF(A[ss], s.frac * cost[ss], 1);
    if (allow[st] & 1) initB(A[st], t.frac * cost[st] + pen[A[st]], 0);   // từ đầu a đi tới điểm đích
    if (allow[st] & 2) initB(B[st], (1 - t.frac) * cost[st] + pen[B[st]], 1);
    for (const v of [B[ss], A[ss]]) if (gf[v] < Infinity) hf.push(gf[v] + pot(v), v);
    for (const v of [A[st], B[st]]) if (gb[v] < Infinity) hb.push(gb[v] - pot(v), v);
    for (const v of [A[ss], B[ss]]) if (gf[v] < Infinity && gb[v] < Infinity && gf[v] + gb[v] < mu) { mu = gf[v] + gb[v]; meet = v; direct = false; }
    let expanded = 0;
    while (hf.n && hb.n && hf.top + hb.top < mu) {
      if (hf.top <= hb.top) {
        const u = hf.pop(); if (df[u]) continue; df[u] = 1; expanded++;
        const base = gf[u] + pen[u];
        for (let e = adjOff[u]; e < adjOff[u + 1]; e++) {
          const code = adj[e], sg = code >> 1, dir = code & 1;
          if (!(allow[sg] & (1 << dir))) continue;
          const v = dir === 0 ? B[sg] : A[sg], nd = base + cost[sg];
          if (nd < gf[v]) { gf[v] = nd; pf[v] = code; uf[v] = u; hf.push(nd + pot(v), v); if (gb[v] < Infinity && nd + gb[v] < mu) { mu = nd + gb[v]; meet = v; direct = false; } }
        }
      } else {
        const u = hb.pop(); if (db[u]) continue; db[u] = 1; expanded++;
        for (let e = adjOff[u]; e < adjOff[u + 1]; e++) {
          const code = adj[e], sg = code >> 1, dir = code & 1;
          if (!(allow[sg] & (1 << (1 - dir)))) continue;   // ngược lại: cạnh gốc đi từ v tới u
          const v = dir === 0 ? B[sg] : A[sg], nd = gb[u] + cost[sg] + pen[v];
          if (nd < gb[v]) { gb[v] = nd; pb[v] = sg * 2 + (1 - dir); ub[v] = u; hb.push(nd - pot(v), v); if (gf[v] < Infinity && nd + gf[v] < mu) { mu = nd + gf[v]; meet = v; direct = false; } }
        }
      }
    }
    if (mu === Infinity) return null;
    if (direct) return { cost: mu, direct: true, verts: [], trav: [], expanded };
    const left = [], trav = []; let v = meet;
    const verts = [];
    while (true) { verts.unshift(v); if (pf[v] < 0) break; trav.unshift(pf[v]); v = uf[v]; }
    const startSide = sideF[verts[0]];
    v = meet;
    while (pb[v] >= 0) { trav.push(pb[v]); v = ub[v]; verts.push(v); }
    return { cost: mu, direct: false, verts, trav, startSide, endSide: sideB[verts[verts.length - 1]], expanded };
  }
  function evalPath(g, P, cost, path, s, t) {   // tính lại thời gian thật của một đường theo bảng chi phí gốc
    if (path.direct) return Math.abs(t.frac - s.frac) * cost[s.seg];
    let c = (path.startSide === 0 ? (1 - s.frac) : s.frac) * cost[s.seg] + (path.endSide === 0 ? t.frac : (1 - t.frac)) * cost[t.seg];
    for (const code of path.trav) c += cost[code >> 1];
    for (const v of path.verts) c += P.pen[v];
    return c;
  }

  /* ---------- Hình học và chỉ dẫn ---------- */
  const eq = (a, b) => Math.hypot((a[0] - b[0]) * 111320 * Math.cos(a[1] * Math.PI / 180), (a[1] - b[1]) * 110540);
  const polyLen = pts => { let d = 0; for (let i = 1; i < pts.length; i++) d += eq(pts[i - 1], pts[i]); return d; };
  const bearing = (a, b) => Math.atan2((b[0] - a[0]) * Math.cos(a[1] * Math.PI / 180), b[1] - a[1]) * 180 / Math.PI;
  const segPts = (g, s, dir) => { const { x, y, n } = segXY(g, s), o = []; for (let i = 0; i < n; i++) o.push([x[i], y[i]]); return dir ? o.reverse() : o; };
  function cutPts(sn, toward) {   // từ điểm chiếu tới đầu a (toward 0) hoặc đầu b (toward 1)
    const { x, y, n } = sn.xy, o = [[sn.px, sn.py]];
    if (toward === 1) for (let i = sn.i + 1; i < n; i++) o.push([x[i], y[i]]);
    else for (let i = sn.i; i >= 0; i--) o.push([x[i], y[i]]);
    return o;
  }
  function turnText(din, dout, name) {
    let d = dout - din; while (d > 180) d -= 360; while (d < -180) d += 360;
    const side = d > 0 ? 'phải' : 'trái', tail = name ? ' vào ' + name : '';
    const a = Math.abs(d);
    return a < 25 ? 'Đi thẳng' + tail : a < 60 ? 'Chếch sang ' + side + tail : a < 135 ? 'Rẽ ' + side + tail : 'Quay đầu' + tail;
  }
  function assemble(g, path, s, t, veh, dur) {
    const parts = [];   // { name, pts }
    const nm = seg => g.names[g.segName[seg]] || '';
    if (path.direct) {
      const a = s.along <= t.along, { x, y, n } = s.xy, pts = [[s.px, s.py]];
      if (a) { for (let i = s.i + 1; i <= t.i; i++) pts.push([x[i], y[i]]); } else { for (let i = s.i; i > t.i; i--) pts.push([x[i], y[i]]); }
      pts.push([t.px, t.py]); parts.push({ name: nm(s.seg), pts, seg: s.seg });
    } else {
      parts.push({ name: nm(s.seg), pts: cutPts(s, path.startSide === 0 ? 1 : 0), seg: s.seg, edge: true });
      for (const code of path.trav) parts.push({ name: nm(code >> 1), pts: segPts(g, code >> 1, code & 1), seg: code >> 1 });
      parts.push({ name: nm(t.seg), pts: cutPts(t, path.endSide === 0 ? 0 : 1).reverse(), seg: t.seg, edge: true });
    }
    const coords = [[s.lng, s.lat]]; let dist = 0;
    const steps = []; let cur = null;
    const push = (p, pts, name) => { for (const q of pts) { const l = coords[coords.length - 1]; if (l[0] !== q[0] || l[1] !== q[1]) coords.push(q); } };
    coords.push(...[]);
    let from = 0;
    parts.forEach((p, pi) => {
      const start = coords.length - 1;
      push(p, p.pts, p.name);
      const d = polyLen(coords.slice(start));
      dist += d;
      if (!cur || (p.name && p.name !== cur.name && cur.name !== '') || (p.name && cur.name === '' && cur.d > 150)) {
        if (cur) cur.endIdx = start;
        cur = { name: p.name, d: 0, startIdx: start }; steps.push(cur);
      } else if (!cur.name && p.name) cur.name = p.name;
      cur.d += d;
    });
    coords.push([t.lng, t.lat]); dist += eq(coords[coords.length - 2], coords[coords.length - 1]);
    if (steps.length) steps[steps.length - 1].endIdx = coords.length - 1;
    const back = (i) => { let j = i; while (j > 0 && eq(coords[j], coords[i]) < 25) j--; return j; };
    const fwd = (i) => { let j = i; while (j < coords.length - 1 && eq(coords[j], coords[i]) < 25) j++; return j; };
    const out = steps.map((st, i) => {
      let txt;
      if (i === 0) txt = st.name ? 'Đi theo ' + st.name : 'Bắt đầu đi';
      else txt = turnText(bearing(coords[back(st.startIdx)], coords[st.startIdx]), bearing(coords[st.startIdx], coords[fwd(st.startIdx)]), st.name);
      return { t: txt, d: st.d, n: st.name, c: coords[st.startIdx], end: false };
    });
    out.push({ t: 'Bạn đã đến nơi', d: 0, n: '', c: coords[coords.length - 1], end: true });
    return { coords, dist, dur: Math.round(dur + CFG.fixedS[veh]), steps: out, segs: parts.map(p => p.seg) };
  }

  /* ---------- Hàm chính ---------- */
  function route(g, from, to, opt) {
    opt = opt || {}; const veh = opt.veh === 'moto' ? 'moto' : 'car', P = prepare(g, veh);
    const s = snap(g, from[0], from[1], veh), t = snap(g, to[0], to[1], veh);
    if (!s) return { error: 'Điểm đi nằm ngoài vùng dữ liệu đường (hoặc cách đường quá xa).' };
    if (!t) return { error: 'Điểm đến nằm ngoài vùng dữ liệu đường (hoặc cách đường quá xa).' };
    const t0 = Date.now(), first = search(g, P, P.gen, s, t);
    if (!first) return { error: 'Không tìm thấy đường đi giữa hai điểm này (có thể do đường một chiều hoặc dữ liệu thiếu).' };
    const best = Object.assign(first, { tc: evalPath(g, P, P.cost, first, s, t) });
    const mk = p => assemble(g, p, s, t, veh, p.tc);
    const routes = [mk(best)], segSets = [new Set(routes[0].segs)];
    let expanded = first.expanded;
    const want = opt.alt == null ? CFG.alt.count : opt.alt;
    if (want > 0) {
      const mod = Float32Array.from(P.gen);
      let used = best.trav.map(c => c >> 1);
      for (let at = 0; at < CFG.alt.attempts && routes.length < 1 + want; at++) {
        used.forEach(sg => { mod[sg] *= CFG.alt.penalty; });
        const cand = search(g, P, mod, s, t); if (!cand) break;
        expanded += cand.expanded;
        cand.tc = evalPath(g, P, P.cost, cand, s, t);
        used = cand.trav.map(c => c >> 1);
        if (cand.tc > best.tc * CFG.alt.maxDetour) continue;
        const r = mk(cand), set = new Set(r.segs);
        const share = rr => { let sh = 0, tot = 0; for (const sg of set) { const L = g.segLen[sg]; tot += L; if (rr.has(sg)) sh += L; } return tot ? sh / tot : 1; };
        if (segSets.some(rr => share(rr) > CFG.alt.maxShare)) continue;
        routes.push(r); segSets.push(set);
      }
    }
    routes.forEach(r => { delete r.segs; });
    routes.sort((a, b) => a.dur - b.dur);
    return { routes, ms: Date.now() - t0, expanded };
  }

  const API = { CFG, parse, route, prepare, snap, search, evalPath };
  root.RoadRouter = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof self !== 'undefined' ? self : globalThis);
