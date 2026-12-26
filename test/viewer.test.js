/* The 3D view in headless Chrome: framing round overlays, the work in the picture, pulling the fabric with real pointers.
 * node test/viewer.test.js   (about 40 seconds; 3D is drawn in software) */
'use strict';
const assert = require('assert'), http = require('http'), fs = require('fs'), path = require('path'), puppeteer = require('puppeteer-core');
const root = path.join(__dirname, '..'), types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }, nap = t => new Promise(r => setTimeout(r, t));
const PAGE = `<!doctype html><meta charset="utf-8"><style>body{margin:0}</style><div id="host" style="width:400px;height:300px"></div>
<script src="https://cdnjs.cloudflare.com/ajax/libs/three.js/0.159.0/three.min.js"></script>` + ['language', 'machine', 'layout', 'yarn', 'viewer', 'library'].map(f => `<script src="/app/js/${f}.js"></script>`).join('');
let passed = 0; const ok = name => { passed++; console.log('ok  ' + name); };
(async () => {
  const server = http.createServer((q, r) => { const url = decodeURIComponent(q.url.split('?')[0]); if (url === '/bare.html') { r.writeHead(200, { 'content-type': 'text/html' }); r.end(PAGE); return; }
    fs.readFile(path.join(root, url), (e, d) => { r.writeHead(e ? 404 : 200, { 'content-type': types[path.extname(url)] || 'application/octet-stream' }); r.end(d || ''); }); });
  await new Promise(r => server.listen(0, r)); const base = `http://localhost:${server.address().port}/`;
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 240000, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const faults = [];
  const open = async (url, view) => {
    const page = await browser.newPage(); await page.setViewport(view); await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    page.on('pageerror', e => faults.push(e.stack || e.message)); page.on('console', m => { if (m.type() === 'error' && !/404/.test(m.text())) faults.push(m.text()); });
    await page.setRequestInterception(true);
    page.on('request', q => /three\.min\.js/.test(q.url()) && !q.url().includes('localhost') ? q.respond({ contentType: 'text/javascript', body: fs.readFileSync(path.join(__dirname, 'three.min.js')) }) : q.continue());
    await page.evaluateOnNewDocument(() => { // keep hold of the app's view, and count the poses it is given
      let make; window.KNIT = {}; window.poses = 0;
      Object.defineProperty(window.KNIT, 'createViewer', { enumerable: true, configurable: true, get: () => make, set: f => { make = (...a) => { const v = f(...a); if (!window.view) { window.view = v; const set = v.setPose; v.setPose = l => { window.poses++; window.pose = l; set(l); }; } return v; }; } });
    });
    await page.goto(base + url, { waitUntil: 'load' }); return page;
  };
  try {
    const page = await open('bare.html', { width: 800, height: 600 });
    await page.evaluate(() => {
      window.host = document.getElementById('host'); window.v = KNIT.createViewer(host);
      window.knit = id => { const sim = KNIT.simulate(KNIT.compile(KNIT.library.find(p => p.id === id).text)); return { sim, layout: KNIT.layout(sim, { quality: 0.4 }) }; };
      window.size = (w, h) => { host.style.width = w + 'px'; host.style.height = h + 'px'; v.resize(); };
      window.box = () => { const L = [1e9, 1e9, -1, -1]; for (let x = 1; x < host.clientWidth; x += 3) for (let y = 1; y < host.clientHeight; y += 3) if (v.pick(x, y) >= 0) { L[0] = Math.min(L[0], x); L[1] = Math.min(L[1], y); L[2] = Math.max(L[2], x); L[3] = Math.max(L[3], y); } return L; };
      // strong colours on the rim of the picture, and in all of it
      window.rim = async () => { const i = await createImageBitmap(await v.snapshot()), c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data; let rim = 0, all = 0;
        for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) { const q = 4 * (y * c.width + x); if (Math.max(d[q], d[q + 1], d[q + 2]) - Math.min(d[q], d[q + 1], d[q + 2]) > 90) { all++; if (x < 2 || y < 2 || x >= c.width - 2 || y >= c.height - 2) rim++; } } return { rim, all }; };
      window.hat = knit('nordlys-hat'); v.setModel(hat.sim, hat.layout); v.setView('fit', true);
    });
    const plain = await page.evaluate(() => box());
    assert(Math.abs((plain[0] + plain[2]) / 2 - 200) < 14 && plain[3] - plain[1] > 220, 'fills the window: ' + plain);
    const inset = await page.evaluate(() => { v.setInsets({ top: 90, right: 120, bottom: 20, left: 0 }); return box(); });
    assert(inset[1] >= 88 && inset[2] <= 282 && inset[3] <= 282 && inset[0] >= 0, 'keeps clear of the overlays: ' + inset); assert(inset[3] - inset[1] > 130, 'and is as large as it can be: ' + inset);
    assert.deepStrictEqual(await page.evaluate(() => { v.setInsets(null); return box(); }), plain, 'and back');
    const huge = await page.evaluate(() => { v.setInsets({ top: 5000, bottom: 5000 }); const b = box(); v.setInsets(null); return b; }); assert(huge[2] > huge[0], 'silly insets do not lose the work: ' + huge);
    ok('setInsets keeps the work clear of overlays, and changes nothing until it is called');
    for (const [w, h] of [[190, 380], [380, 300]]) {
      const r = await page.evaluate(async (w, h) => { size(w, h); v.setProgress(hat.sim.n >> 1); v.setView('fit', true); return rim(); }, w, h);
      assert(r.all > 300 && r.rim === 0, `everything is in the picture at ${w} x ${h}: ` + JSON.stringify(r));
    }
    ok('balls of yarn are inside narrow pictures while the work goes on');
    const end = await page.evaluate(() => { size(400, 300); const s = knit('harbour-sock'); v.setModel(s.sim, s.layout); v.setProgress(s.sim.n); v.setView('fit', true); return v.stats().calls; });
    assert(end > 0);
    // Every edit in the app is followed by a resize: it must not freeze the camera on the way to the bigger piece.
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
    const grown = await page.evaluate(async () => {
      const show = rows => { const s = KNIT.simulate(KNIT.compile('Cast on 24 sts.' + (rows ? '\nKnit ' + rows + ' rows.' : ''))); v.setModel(s, KNIT.layout(s)); };
      show(0); v.setView('fit', true); await new Promise(r => setTimeout(r, 1500)); show(60); v.resize(); await new Promise(r => setTimeout(r, 2500)); const got = v._cam.dist; v.setView('fit', true); return { got, want: v._cam.dist };
    });
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    assert(Math.abs(grown.got - grown.want) < 0.05 * grown.want, 'the camera stopped at ' + grown.got + ' on its way to ' + grown.want);
    ok('a resize does not stop the camera on its way to a piece that has grown');
    // A wrong side row in red, just begun at the left edge of blue garter stitch; the ball lies on the right.
    const across = await page.evaluate(async () => {
      size(400, 300); const sim = KNIT.simulate(KNIT.compile('gauge: 20 sts 28 rows\nyarn A: #1030c0\nyarn B: #e01010\nCast on 50 sts with A.\nKnit 40 rows.\nWith B, knit 4 rows.\nBind off all sts.')), layout = KNIT.layout(sim, { quality: 0.4 });
      v.setModel(sim, layout); const row = sim.rows.find((r, q) => q > 1 && r.side === 'WS' && sim.yarn[r.first] === 1); v.setProgress(row.first + 6.5); v.setView('front', true);
      const i = await createImageBitmap(await v.snapshot()), c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data; let red = 0, blue = 0;
      const L = []; for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) { const q = 4 * (y * c.width + x); if (d[q + 2] > 60 && d[q + 2] > 2 * d[q]) L.push([x, y]); }
      const X = L.map(p => p[0]).sort((a, b) => a - b), Y = L.map(p => p[1]).sort((a, b) => a - b), at = (S, t) => S[Math.floor(t * (S.length - 1))], x0 = at(X, 0.25), x1 = at(X, 0.9), y0 = at(Y, 0.12), y1 = at(Y, 0.95);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const q = 4 * (y * c.width + x); if (d[q] > 60 && d[q] > 2 * d[q + 2]) red++; else blue++; } return { red, blue };
    });
    assert(across.blue > 2000 && across.red === 0, 'the yarn runs across the face of the work: ' + JSON.stringify(across));
    ok('on wrong side rows the yarn passes behind the work on its way to the ball'); await page.close();

    const app = await open('app/index.html', { width: 1100, height: 700 });
    await app.waitForFunction(() => document.getElementById('now-label').textContent === 'Finished', { timeout: 120000, polling: 200 }); await nap(300);
    await app.$eval('#tug', n => n.click());
    const at = await app.evaluate(() => { const r = view.canvas.getBoundingClientRect(), L = []; for (let x = r.left; x < r.right; x += 9) for (let y = r.top; y < r.bottom; y += 9) if (document.elementFromPoint(x, y) === view.canvas && view.pick(x, y) >= 0) L.push([x, y]); const m = [0, 1].map(k => L.reduce((s, p) => s + p[k], 0) / L.length); return L.sort((a, b) => Math.hypot(a[0] - m[0], a[1] - m[1]) - Math.hypot(b[0] - m[0], b[1] - m[1]))[0]; });
    const id = await app.evaluate((x, y) => view.pick(x, y), ...at), mouse = app.mouse; await mouse.move(...at); await mouse.down();
    for (let i = 1; i <= 12; i++) { await mouse.move(at[0] + 6 * i, at[1] - 3 * i); await nap(20); }
    await app.waitForFunction(() => window.poses > 4, { timeout: 30000 }); await nap(2500);
    const held = await app.evaluate(id => ({ p: Array.from(pose.pos.slice(3 * id, 3 * id + 3)), poses, first: Array.from(pose.pos.slice(0, 3)) }), id);
    const hit = await app.evaluate((x, y) => view.pick(x, y), at[0] + 72, at[1] - 36); assert(hit >= 0, 'there is fabric under the hand'); assert(Math.abs(hit - id) < 420, `the fabric stays under the hand: ${id}, ${hit}`);
    await mouse.up(); await app.waitForFunction(() => { const n = window.poses; if (n === window.seen) return true; window.seen = n; return false; }, { timeout: 60000, polling: 900 });
    const rest = await app.evaluate(id => Array.from(pose.pos.slice(3 * id, 3 * id + 3)), id), gone = Math.hypot(...rest.map((x, e) => x - held.p[e])); assert(gone > 1, 'springs back by ' + gone);
    ok('pulling the fabric with the mouse: it follows, stays under the hand, springs back and comes to rest');
    assert.deepStrictEqual(faults, []);
    console.log(passed + ' passed');
  } catch (e) { console.log('FAIL ' + (e.stack || e)); if (faults.length) console.log(faults.join('\n')); process.exitCode = 1; } finally { await browser.close(); server.close(); }
})();
