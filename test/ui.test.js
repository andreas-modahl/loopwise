/* The whole page in headless Chrome: boots, plays, edits, undoes, recolours, charts, saves, restores.
 * node test/ui.test.js   (takes about a minute; 3D is drawn in software) */
'use strict';
const assert = require('assert'), http = require('http'), fs = require('fs'), path = require('path'), puppeteer = require('puppeteer-core');
const root = path.join(__dirname, '..'), types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
(async () => {
  const server = http.createServer((q, r) => fs.readFile(path.join(root, decodeURIComponent(q.url.split('?')[0])), (e, d) => {
    r.writeHead(e ? 404 : 200, { 'content-type': types[path.extname(q.url.split('?')[0])] || 'application/octet-stream' }); r.end(d || '');
  }));
  await new Promise(ok => server.listen(0, ok));
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 240000, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const faults = [];
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 360, height: 720 });
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    page.on('pageerror', e => faults.push(e.stack || e.message));
    page.on('console', m => { if (m.type() === 'error' && !/404/.test(m.text())) faults.push(m.text()); });
    await page.setRequestInterception(true);
    page.on('request', q => /three\.min\.js/.test(q.url()) && !q.url().includes('localhost')
      ? q.respond({ contentType: 'text/javascript', body: fs.readFileSync(path.join(__dirname, 'three.min.js')) }) : q.continue());
    await page.goto(`http://localhost:${server.address().port}/app/index.html`, { waitUntil: 'load' });
    const text = id => page.$eval('#' + id, n => n.textContent), wait = f => page.waitForFunction(f, { timeout: 120000, polling: 200 });
    const click = id => page.$eval('#' + id, n => n.click()), value = () => page.$eval('#text', n => n.value);
    const setText = async v => page.$eval('#text', (n, v) => { n.value = v; n.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' })); }, v);

    await wait(() => document.getElementById('now-label').textContent === 'Finished'); // reduced motion starts finished
    assert.strictEqual(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, 'no sideways scroll at 360px');
    const original = await value();

    await setText('title: Test\nyarn A: #336699 Blue\ncast on 10 sts.\nRow 1: k to end.\nRow 2: k4, frobnicate, k to end.\nRow 3: k3, k2tog, k to end. (9 sts)\nBind off all sts.');
    await wait(() => document.querySelector('.ln.error') && document.getElementById('title').textContent === 'Test');
    assert(await page.$eval('#problem-list button b', n => /5$/.test(n.textContent)), 'the problem names line 5');
    assert(await page.$eval('#fix', n => !n.hidden));

    await setText('title: Test\nyarn A: #336699 Blue\ncast on 10 sts.\nRow 1: k to end.\nRow 2: k to end.\nRow 3: k3, k2tog, k to end. (9 sts)\nBind off all sts.');
    await wait(() => !document.querySelector('.ln.error') && document.getElementById('seek').max === '48');
    await click('row-back');
    // The last row is undone, so the newest stitch belongs to the row before it.
    assert.strictEqual(await text('now-label'), 'Row 3');
    assert.match(await text('now-text'), /^k3, k2tog/);
    await click('st-on'); assert.strictEqual(await text('now-label'), 'Bind off');
    await page.evaluate(() => document.querySelectorAll('.ln .no')[4].click());
    assert.strictEqual(await text('now-label'), 'Row 2');

    await page.$eval('#colour-yarns input', n => { n.value = '#aa5500'; n.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.match(await value(), /yarn A: #aa5500 Blue/);
    await click('undo'); assert.match(await value(), /yarn A: #336699 Blue/);
    await click('undo'); await click('undo'); assert.strictEqual(await value(), original);
    await click('redo'); await click('redo');
    await wait(() => document.getElementById('seek').max === '48');

    await click('show-chart');
    await new Promise(r => setTimeout(r, 400));
    assert(await page.$eval('#viewchart canvas', c => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const s = new Set(); for (let i = 0; i < d.length; i += 4) s.add(d[i] << 16 | d[i + 1] << 8 | d[i + 2]); return s.size > 4; }), 'the chart draws something');
    assert.strictEqual(await page.$$eval('#key li', l => l.length), 5); // knit, purl, cast on, k2tog, bind off

    await click('tab-knit'); await click('along-done'); await click('along-done');
    assert.strictEqual(await text('along-label'), 'Row 2');
    await click('do-save');
    await page.reload({ waitUntil: 'load' });
    await wait(() => document.getElementById('seek').max === '48');
    assert.strictEqual(await text('title'), 'Test');
    await click('tab-knit'); assert.strictEqual(await text('along-label'), 'Row 2', 'the place is remembered');
    await click('tab-ask'); await wait(() => /only available|not available/.test(document.getElementById('chat').textContent));

    // Text from outside never becomes markup.
    await setText('title: <img src=x onerror="window.hacked=1">\nyarn A: #336699 <b>x</b>\ncast on 5 sts.\nRow 1: <script>1</script>');
    await wait(() => /<img/.test(document.getElementById('title').textContent));
    await new Promise(r => setTimeout(r, 1500));
    assert.strictEqual(await page.evaluate(() => window.hacked || document.querySelectorAll('#title *, #lines img, #problem-list script').length), 0);
    assert.deepStrictEqual(faults, []);
    console.log('ui ok');
  } finally { await browser.close(); server.close(); }
})().catch(e => { console.error(e); process.exit(1); });
