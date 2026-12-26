/* The page in real Chrome using the Claude server, with a stand-in for Anthropic's API: a photo goes in, a pattern comes out.
 * npm install --prefix server, then: node test/server.ui.test.js */
'use strict';
require('./cap.js');
const assert = require('assert'), http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process'), puppeteer = require('puppeteer-core');
const root = path.join(__dirname, '..'), dir = path.join(root, 'server'), types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const { Miniflare, Log, LogLevel, convertV4MiniflareOptions } = require(path.join(dir, 'node_modules/miniflare'));
const P = 'title: From a photo\nCast on 10 sts.\nRow 1: Knit.\nRow 2: Purl.\nBind off all sts.', seen = [];
const api = http.createServer(async (q, r) => {
  let raw = ''; for await (const c of q) raw += c;
  seen.push(JSON.parse(raw));
  r.writeHead(200, { 'content-type': 'text/event-stream' });
  const ev = (type, d) => r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
  ev('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 9, output_tokens: 1 } } });
  ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: `<knitscript>\n${P}\n</knitscript>\n<notes>\n- Read from the photo.\n</notes>` } });
  ev('content_block_stop', { index: 0 });
  ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 50 } }); ev('message_stop', {}); r.end();
});
(async () => {
  const built = fs.mkdtempSync(path.join(os.tmpdir(), 'loopwise-')); let mf, browser, site;
  try {
    await new Promise((ok) => api.listen(0, '127.0.0.1', ok));
    execFileSync(process.execPath, [path.join(dir, 'node_modules/wrangler/bin/wrangler.js'), 'deploy', '--dry-run', '--outdir', built], { cwd: dir, stdio: 'pipe', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' } });
    let server = '';
    site = http.createServer((q, r) => fs.readFile(path.join(root, decodeURIComponent(q.url.split('?')[0])), (e, d) => {
      if (!e && /index\.html/.test(q.url)) d = Buffer.from(String(d).replace(/(name="loopwise-server" content=")[^"]*/, '$1' + server));
      r.writeHead(e ? 404 : 200, { 'content-type': types[path.extname(q.url.split('?')[0])] || 'application/octet-stream' }); r.end(d || '');
    }));
    await new Promise((ok) => site.listen(0, ok));
    const origin = `http://localhost:${site.address().port}`;
    mf = new Miniflare(convertV4MiniflareOptions({ log: new Log(LogLevel.NONE), host: '127.0.0.1', port: 0, modules: true, scriptPath: path.join(built, 'index.js'), modulesRoot: built, compatibilityDate: '2026-12-01',
      durableObjects: { GATE: { className: 'Gate', useSQLite: true } }, bindings: { ALLOWED_ORIGINS: origin, DAILY_USD: '1', MONTHLY_USD: '9', VISITOR_DAILY_USD: '1', ANTHROPIC_API_KEY: 'not-a-real-key', TEST_API_URL: `http://127.0.0.1:${api.address().port}` } }));
    server = String(await mf.ready).replace(/\/$/, '');
    browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 240000, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
    const page = await browser.newPage(), faults = [];
    await page.setViewport({ width: 1000, height: 760 });
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    page.on('pageerror', (e) => faults.push(e.message));
    await page.setRequestInterception(true);
    page.on('request', (q) => (/jsdelivr.*three\.min\.js/.test(q.url()) ? q.respond({ contentType: 'text/javascript', body: fs.readFileSync(path.join(__dirname, 'three.min.js')) }) : q.continue()));
    await page.goto(origin + '/app/index.html', { waitUntil: 'load' });
    const wait = (f, ...a) => page.waitForFunction(f, { timeout: 60000, polling: 200 }, ...a);
    await wait(() => document.getElementById('now-label').textContent === 'Finished');
    const photo = path.join(built, 'photo.png');
    fs.writeFileSync(photo, Buffer.from(await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 300; c.height = 200; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 300, 200); g.fillStyle = '#000'; g.font = '20px serif'; g.fillText('CO 10 sts', 20, 50); return c.toDataURL('image/png').split(',')[1]; }), 'base64'));
    // The dialog is opened by whichever button leads there.
    await page.evaluate(() => { const d = document.getElementById('bring'); if (!d.open) { const b = [...document.querySelectorAll('button')].find((x) => /bring a pattern|new pattern|bring/i.test(x.textContent + (x.getAttribute('aria-label') || '')) && !d.contains(x)); b.click(); } });
    await wait(() => document.getElementById('bring').open);
    await page.click('[data-bring="photo"]');
    await wait(() => /made by Anthropic/.test(document.getElementById('bring-note').textContent) && !document.getElementById('bring-go').disabled);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    await (await page.$('#bring-file')).uploadFile(photo);
    await wait(() => document.querySelectorAll('#bring-files li').length === 1);
    await page.click('#bring-go');
    await wait(() => !document.getElementById('bring-out').hidden);
    assert.match(await page.$eval('#bring-out', (n) => n.textContent + [...n.querySelectorAll('textarea')].map((t) => t.value).join('')), /From a photo|Read from the photo/);
    const sent = seen[0].messages[0].content;
    assert.deepStrictEqual(sent.map((b) => b.type), ['image', 'text']);
    assert.strictEqual(sent[0].source.media_type, 'image/jpeg'); assert.strictEqual(Buffer.from(sent[0].source.data, 'base64').readUInt16BE(0), 0xffd8, 'a real JPEG');
    assert.strictEqual(seen[0].output_config.effort, 'high');
    assert(!(await page.content()).includes('not-a-real-key'));
    assert.deepStrictEqual(faults, []);
    console.log('server.ui: all passed');
  } catch (e) { console.error(e); process.exitCode = 1; } finally {
    if (browser) await browser.close(); if (mf) await mf.dispose().catch(() => {}); if (site) { site.closeAllConnections(); site.close(); }
    api.closeAllConnections(); api.close(); fs.rmSync(built, { recursive: true, force: true }); process.exit();
  }
})();
