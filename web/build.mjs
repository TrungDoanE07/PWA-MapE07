// Tạo thư mục dist/ cho web app từ www/. Không sửa gì trong www/ nên bản APK giữ nguyên.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, '..');
const www = path.join(root, 'www'), dist = path.join(root, 'dist');
const need = ['index.html', 'tru-so.js', 'route-worker.js', 'logo.png', 'lib/maplibre-gl.js', 'lib/maplibre-gl.css', 'lib/pmtiles.js', 'offline/style.js', 'data/bando-3tinh.pmtiles'];
const missing = () => need.filter(f => !fs.existsSync(path.join(www, f)));
const fail = m => { console.error('LỖI: ' + m); process.exit(1); };

if (missing().length && fs.existsSync(path.join(root, 'tools/fetch-assets.mjs'))) {
  console.log('Thiếu thư viện, chạy tools/fetch-assets.mjs…');
  spawnSync(process.execPath, ['tools/fetch-assets.mjs'], { cwd: root, stdio: 'inherit' });
}
// Thư viện bản đồ: thiếu thì tải về www/lib (lấy phiên bản trong package.json nếu có)
let pkg = {};
try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch (e) { /* không có package.json */ }
const deps = Object.assign({}, pkg.devDependencies, pkg.dependencies);
const version = (name, def) => /^[\^~]?\d+(\.\d+){0,2}$/.test(deps[name] || '') ? deps[name] : def;   // giữ nguyên dấu ^ ~ để CDN chọn bản mới nhất trong dải, như npm install
for (const [name, file, def] of [['maplibre-gl', 'maplibre-gl.js', '^4.7.1'], ['maplibre-gl', 'maplibre-gl.css', '^4.7.1'], ['pmtiles', 'pmtiles.js', '^3.2.1']]) {
  const out = path.join(www, 'lib', file);
  if (fs.existsSync(out)) continue;
  const url = `${name}@${version(name, def)}/dist/${file}`;
  let body = null, why = '';
  for (const host of ['https://cdn.jsdelivr.net/npm/', 'https://unpkg.com/']) {
    try {
      const r = await fetch(host + url);
      if (r.ok) { body = Buffer.from(await r.arrayBuffer()); break; }
      why = 'mã ' + r.status;
    } catch (e) { why = e.message; }
  }
  if (!body) fail('không tải được ' + url + ' (' + why + ')');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, body);
  console.log('Đã tải ' + url);
}
if (missing().length) fail('thiếu tệp trong www/: ' + missing().join(', '));

fs.rmSync(dist, { recursive: true, force: true });
fs.cpSync(www, dist, { recursive: true, filter: s => {
  const r = path.relative(www, s).replace(/\\/g, '/');
  return !(r === 'data/backup' || r.endsWith('.txt') || r.endsWith('.md'));
} });

const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const rel = f => '/' + path.relative(dist, f).replace(/\\/g, '/');
for (const f of walk(dist)) if (fs.statSync(f).size < 1000 && fs.readFileSync(f, 'utf8').startsWith('version https://git-lfs')) fail(rel(f) + ' mới là con trỏ Git LFS. Đặt biến môi trường GIT_LFS_ENABLED hoặc bỏ LFS cho tệp này.');

if (!fs.existsSync(path.join(dist, 'config.js'))) {
  const src = path.join(www, 'config.js');
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dist, 'config.js'));
  else fs.writeFileSync(path.join(dist, 'config.js'), 'window.USER_CONFIG = {};\n');
}

// Biểu tượng và manifest
const icon = ['assets/icon.png', 'assets/icon-only.png', 'assets/logo.png', 'www/logo.png'].map(p => path.join(root, p)).find(p => fs.existsSync(p));
const png = fs.readFileSync(icon), w = png.readUInt32BE(16), h = png.readUInt32BE(20);
if (w !== h || w < 192) console.warn(`CHÚ Ý: biểu tượng ${w}x${h}. Android cần ảnh vuông từ 192px (nên 512px): đặt vào assets/icon.png.`);
for (const n of ['app-icon.png', 'icon-192.png']) fs.writeFileSync(path.join(dist, n), png);
fs.writeFileSync(path.join(dist, 'manifest.webmanifest'), JSON.stringify({
  name: 'Bản đồ E07', short_name: 'Bản đồ E07', lang: 'vi', start_url: './', scope: './', display: 'fullscreen', display_override: ['fullscreen', 'standalone'],
  background_color: '#ffffff', theme_color: '#0f766e', icons: [{ src: 'app-icon.png', sizes: `${w}x${h}`, type: 'image/png', purpose: 'any' }]
}));

let html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
if (!html.includes('</body>') || !html.includes('</head>')) fail('index.html thiếu </head> hoặc </body>');
html = html.replace('</head>', () => '<meta name="mobile-web-app-capable" content="yes">\n<meta name="apple-mobile-web-app-capable" content="yes">\n<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">\n<meta name="apple-mobile-web-app-title" content="Bản đồ E07">\n</head>');
const at = html.lastIndexOf('</body>');
html = html.slice(0, at) + '<script src="pwa.js"></script>\n' + html.slice(at);
fs.writeFileSync(path.join(dist, 'index.html'), html);
fs.copyFileSync(path.join(here, 'pwa.js'), path.join(dist, 'pwa.js'));
fs.writeFileSync(path.join(dist, '.nojekyll'), '');

// Danh sách tệp tải ngoại tuyến (kèm mã kiểm tra)
const files = {}; let bytes = 0;
for (const f of walk(dist)) {
  const r = rel(f).slice(1); if (r === 'sw.js' || /(^|\/)\./.test(r)) continue;
  const buf = fs.readFileSync(f);
  if (buf.length > 100 * 1024 * 1024) fail(r + ' lớn hơn 100 MB, GitHub không nhận');
  files[r === 'index.html' ? './' : r] = crypto.createHash('sha1').update(buf).digest('hex');
  bytes += buf.length;
}
const ver = crypto.createHash('sha1').update(JSON.stringify(files)).digest('hex').slice(0, 10);
fs.writeFileSync(path.join(dist, 'offline-files.json'), JSON.stringify({ ver, bytes, files }));
fs.copyFileSync(path.join(here, 'sw.js'), path.join(dist, 'sw.js'));
console.log(`Xong dist/: ${Object.keys(files).length} tệp, ${Math.round(bytes / 1048576)} MB, bản ${ver}`);
