#!/usr/bin/env node
/* Tải MỘT LẦN các tệp để nền bản đồ chạy ngoại tuyến: style, phông chữ (glyphs) và biểu tượng (sprite) của nền OpenFreeMap "liberty".
 * Style này dùng cùng định dạng OpenMapTiles với tệp .pmtiles do Planetiler tạo ra, nên ghép được với nhau.
 *   node tools/fetch-assets.mjs                      (ghi vào www/offline/)
 * Kết quả: www/offline/style.js, www/offline/glyphs/<phông>/<dải>.pbf, www/offline/sprite/sprite*.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const STYLE_URL = process.argv[2] || 'https://tiles.openfreemap.org/styles/liberty';
const OUT = process.argv[3] || 'www/offline';
// Các dải ký tự cần cho tiếng Việt: Latin cơ bản, Latin mở rộng, dấu kết hợp, Latin mở rộng bổ sung (ắ, ề, ộ...), dấu câu
const RANGES = [0, 256, 512, 768, 7680, 7936, 8192, 8448].map(s => `${s}-${s + 255}`);

const getBuf = async url => { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url); return Buffer.from(await r.arrayBuffer()); };
const save = async (file, buf) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, buf); };

console.log('Tải style:', STYLE_URL);
const style = JSON.parse((await getBuf(STYLE_URL)).toString('utf8'));

// 1. Chỉ giữ nguồn dạng vector (sẽ trỏ về tệp .pmtiles); bỏ nguồn khác (ảnh raster, địa hình...) cùng các lớp dùng chúng
const keepSrc = new Set(Object.keys(style.sources).filter(k => style.sources[k].type === 'vector'));
const dropped = Object.keys(style.sources).filter(k => !keepSrc.has(k));
style.layers = style.layers.filter(l => l.type === 'background' || keepSrc.has(l.source));
dropped.forEach(k => delete style.sources[k]);
Object.keys(style.sources).forEach(k => { style.sources[k] = { type: 'vector' }; });   // địa chỉ thật được gắn lúc chạy (index.html)
if (dropped.length) console.log('Bỏ nguồn không dùng được ngoại tuyến:', dropped.join(', '));

// 2. Gom các phông chữ style đang dùng
const fonts = new Set(['Noto Sans Regular', 'Noto Sans Bold']);   // 2 phông này luôn cần (lớp UBND, tên tỉnh trong index.html dùng Noto Sans Bold)
const collect = v => { if (Array.isArray(v)) v.forEach(collect); else if (typeof v === 'string' && /\s(Regular|Bold|Italic|Medium|Light|Semibold)$/i.test(v)) fonts.add(v); };
style.layers.forEach(l => l.layout && l.layout['text-font'] && collect(l.layout['text-font']));
console.log('Phông chữ:', [...fonts].join(', '));

// 3. Tải glyphs
let okG = 0, missG = 0;
for (const f of fonts) for (const r of RANGES) {
  const url = style.glyphs.replace('{fontstack}', encodeURIComponent(f)).replace('{range}', r);
  try { await save(path.join(OUT, 'glyphs', f, r + '.pbf'), await getBuf(url)); okG++; }
  catch (e) { missG++; console.log('  (không có)', f, r); }
}
console.log(`Glyphs: tải được ${okG}, không có ${missG}`);
if (!okG) { console.error('LỖI: không tải được phông chữ nào.'); process.exit(1); }

// 4. Tải sprite (biểu tượng)
let sprite = style.sprite; if (Array.isArray(sprite)) sprite = (sprite[0] && sprite[0].url) || sprite[0];
if (sprite) {
  for (const suf of ['.json', '.png', '@2x.json', '@2x.png']) {
    try { await save(path.join(OUT, 'sprite', 'sprite' + suf), await getBuf(sprite + suf)); console.log('Sprite', suf, 'OK'); }
    catch (e) { console.log('  (không tải được sprite' + suf + ')'); }
  }
}

// 5. Ghi style (đường dẫn thật được gắn lúc chạy)
delete style.sprite; delete style.glyphs;
await save(path.join(OUT, 'style.js'), Buffer.from('window.OFFLINE_STYLE = ' + JSON.stringify(style) + ';\n'));
console.log(`Xong. ${style.layers.length} lớp bản đồ. Đã ghi ${OUT}/style.js`);
