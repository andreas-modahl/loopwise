/* The page under pressure: awkward timing, Claude absent, hanging, refusing or answering oddly, no WebGL, a sandboxed frame,
 * keyboard only, narrow screens, contrast and target sizes. Most of these checks stand for a fault that was found and fixed.
 * node test/ui.edge.test.js   (about a minute) */
'use strict';
const assert = require('assert'), http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), puppeteer = require('puppeteer-core');
const root = path.join(__dirname, '..'), types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** A stand-in for the host's window.claude. mode: ok | hang | denied | rate */
const claude = mode => `(() => {
  const mode = ${JSON.stringify(mode)}; window.calls = [];
  const sample = async (input, o) => {
    calls.push(JSON.stringify(input));
    if (mode === 'denied') throw { code: 'not_granted', message: '' };
    if (mode === 'rate') throw { code: 'rate_limited', message: '' };
    if (o.tools) { await o.tools.find(t => t.name === 'propose_edit').execute({ summary: 'Longer', text: 'title: Longer\\nCast on 10 sts.\\nRows 1-5: Knit.\\nBind off all sts.' }); return { text: '<b>Done</b>', truncated: false }; }
    return { text: '<knitscript>\\ntitle: New <img src=x onerror=hacked=1>\\nCast on 10 sts.\\nRow 1: Knit.\\nBind off all sts.\\n</knitscript>\\n<notes>\\n- Note <img src=x onerror=hacked=2>\\n</notes>', truncated: false };
  };
  sample.limits = async () => ({ images: { maxCount: 4 }, tools: { maxCount: 8 } });
  window.claude = { use: n => mode === 'hang' ? new Promise(() => {}) : Promise.resolve(n === 'sample' ? sample : null) };
})()`;

/** Contrast (WCAG AA), type size, target size, names and sideways scroll of everything on screen. Runs in the page. */
function audit() {
  const lum = c => { const f = c.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  const g = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const over = (under, c) => { g.fillStyle = 'rgb(' + under + ')'; g.fillRect(0, 0, 1, 1); g.fillStyle = c; g.fillRect(0, 0, 1, 1); return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3); };
  const ground = n => { const st = []; for (let e = n; e; e = e.parentElement) st.push(getComputedStyle(e).backgroundColor); return st.reverse().reduce(over, [255, 255, 255]); };
  const ratio = (a, b) => { a = lum(a); b = lum(b); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); };
  const shown = n => { const r = n.getBoundingClientRect(); return r.width > 1 && r.height > 1 && n.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !n.closest('.sr'); };
  const name = n => n.id || n.tagName + '.' + (n.getAttribute('class') || '') + ' in ' + (n.parentElement.id || n.parentElement.getAttribute('class')), out = new Set();
  const w = document.createTreeWalker(document.body, 4);
  while (w.nextNode()) {
    const n = w.currentNode.parentElement;
    if (!w.currentNode.data.trim() || !shown(n) || n.closest('script, :disabled, .tx, #busy')) continue;
    const s = getComputedStyle(n), px = parseFloat(s.fontSize), bg = ground(n), r = ratio(over(bg, s.color), bg);
    if (px < 13 && px) out.add('type ' + px + 'px ' + name(n));
    if (px && r < (px >= 24 || px >= 18.66 && +s.fontWeight >= 700 ? 3 : 4.5)) out.add('contrast ' + r.toFixed(2) + ' ' + name(n));
  }
  for (const n of document.querySelectorAll('button, input, select, textarea')) {
    if (!shown(n) || n.matches('.no')) continue;
    const l = n.closest('label'), r = (l || n).getBoundingClientRect();
    if (r.width < 43.5 || r.height < 43.5) out.add('target ' + Math.round(r.width) + 'x' + Math.round(r.height) + ' ' + name(n));
    if (!n.getAttribute('aria-label') && !n.textContent.trim() && !(n.labels && n.labels.length)) out.add('no name ' + name(n));
    if (n.placeholder) { const bg = ground(n), c = ratio(over(bg, getComputedStyle(n, '::placeholder').color), bg); if (c < 4.5) out.add('placeholder ' + c.toFixed(2) + ' ' + name(n)); }
  }
  if (document.documentElement.scrollWidth > innerWidth) out.add('page scrolls sideways');
  for (const n of document.querySelectorAll('dialog[open] .dbody, #details, #problem-list, .along')) if (shown(n) && n.scrollWidth > n.clientWidth + 1) out.add('scrolls sideways: ' + name(n));
  return [...out];
}

(async () => {
  const server = http.createServer((q, r) => {
    const url = decodeURIComponent(q.url.split('?')[0]);
    if (url === '/frame.html') { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<!DOCTYPE html><iframe sandbox="allow-scripts" src="/app/index.html" style="width:900px;height:700px"></iframe>'); return; }
    fs.readFile(path.join(root, url), (e, d) => { r.writeHead(e ? 404 : 200, { 'content-type': types[path.extname(url)] || 'application/octet-stream', 'access-control-allow-origin': '*' }); r.end(d || ''); });
  });
  await new Promise(ok => server.listen(0, ok));
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 240000, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const faults = [], home = `http://localhost:${server.address().port}/`;
  async function open(o) {
    const page = await (await browser.createBrowserContext()).newPage();
    await page.setViewport({ width: o.w || 1000, height: o.h || 760 });
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: o.dark ? 'dark' : 'light' }]);
    page.on('pageerror', e => faults.push(e.stack || e.message));
    await page.setRequestInterception(true);
    page.on('request', q => /three\.min\.js/.test(q.url()) && !q.url().includes('localhost') ? q.respond({ contentType: 'text/javascript', body: fs.readFileSync(path.join(__dirname, 'three.min.js')) }) : q.continue());
    if (o.before) await page.evaluateOnNewDocument(o.before);
    await page.goto(home + (o.page || 'app/index.html'), { waitUntil: 'load' });
    page.wait = (f, ...a) => page.waitForFunction(f, { timeout: 60000, polling: 100 }, ...a);
    page.click1 = sel => page.$eval(sel, n => n.click());
    page.txt = id => page.$eval('#' + id, n => n.textContent);
    page.focused = () => page.evaluate(() => document.activeElement.id || document.activeElement.getAttribute('aria-label') || document.activeElement.tagName);
    page.stitches = n => page.wait(n => document.getElementById('seek').max === String(n) && document.getElementById('busy').hidden, n);
    page.setText = v => page.$eval('#text', (n, v) => { n.value = v; n.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' })); }, v);
    if (!o.page) await page.wait(() => document.getElementById('now-label').textContent === 'Finished');
    return page;
  }
  const swatch = (rows, title) => `title: ${title || 'T'}\nyarn A: #336699 Blue\nCast on 10 sts.\nRows 1-${rows}: k to end.\nBind off all sts.`;
  const label = page => page.$eval('#play', n => n.getAttribute('aria-label'));

  async function timing() {
    const p = await open({});
    assert.deepStrictEqual(await p.$$eval('#welcome button', b => b.map(n => n.textContent)), ['Paste text', 'Photo or PDF', 'Describe it'], 'a first visit says what can be brought');
    await p.setText(swatch(4, 'Mine')); assert(await p.$eval('#welcome', n => n.hidden));
    // Undoing past a save must not bring the unsaved identity back.
    await p.click1('#do-save'); await p.setText(swatch(6, 'Mine')); await p.click1('#undo'); await p.click1('#do-save');
    assert.strictEqual(await p.evaluate(() => JSON.parse(localStorage['loopwise.v1']).saved.length), 1);
    // A pattern that grows while it plays is played to its new end.
    await p.stitches(60); await p.select('#speed', 'brisk'); await p.click1('#play'); await sleep(300); await p.setText(swatch(8)); await p.stitches(100);
    assert.strictEqual(await label(p), 'Pause'); await p.wait(() => document.getElementById('play').getAttribute('aria-label') === 'Play');
    assert.strictEqual(await p.$eval('#seek', n => n.value), '100');
    // Choosing another fabric while the text is being knitted must not lose the text.
    await p.setText(swatch(40)); await p.wait(() => !document.getElementById('busy').hidden || document.getElementById('seek').max === '420'); await p.click1('[data-shape=hang]'); await p.stitches(420);
    // Two fields in a row: the run that the first starts must not wipe the second.
    await p.click1('#tab-details'); await p.focus('#g-sts'); await p.keyboard.press('End'); await p.keyboard.press('Backspace'); await p.keyboard.type('4'); await p.keyboard.press('Tab');
    await p.keyboard.down('Control'); await p.keyboard.press('a'); await p.keyboard.up('Control'); await p.keyboard.type('3'); await sleep(900); await p.keyboard.type('2'); await p.keyboard.press('Tab'); await sleep(300);
    assert.match(await p.$eval('#text', n => n.value), /gauge: 24 sts 32 rows/);
    // A colour picker that is open survives the run its first colour starts, and "MC:" is changed where it stands.
    await p.setText('MC: #112233 Navy\nCast on 10 sts with MC.\nRow 1: Knit.\nBind off all sts.'); await p.stitches(30);
    await p.evaluate(() => { window.q = document.querySelector('#d-yarns input'); q.focus(); q.value = '#ff0000'; q.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.strictEqual((await p.$eval('#text', n => n.value)).split('\n')[0], 'MC: #ff0000 Navy');
    await p.setText('Cast on 12 sts.\nRow 1: Knit.\nBind off all sts.'); await p.stitches(36);
    await p.evaluate(() => { window.q = document.querySelector('#d-yarns input'); q.focus(); q.value = '#ff0000'; q.dispatchEvent(new Event('input', { bubbles: true })); }); await sleep(1300);
    assert(await p.evaluate(() => q.isConnected && document.activeElement === q));
    // Sizes.
    await p.click1('#tab-pattern'); await p.setText('Sizes: S (M, L)\nCast on 20 (24, 28) sts.\nRows 1-4: Knit.\nBind off all sts.'); await p.stitches(120);
    await p.select('#size', '3'); await p.stitches(168); assert.match(await p.$eval('#text', n => n.value), /^size: 3$/m); assert.strictEqual(await p.$eval('#size', n => n.selectedOptions[0].textContent), 'L');
    // Undo back through another pattern brings its identity along.
    await p.click1('#open-library'); await p.evaluate(() => document.querySelectorAll('#library .card button:first-child')[3].click()); const id = () => p.evaluate(() => JSON.parse(localStorage['loopwise.v1']).draft.id);
    const other = await id(); await p.click1('#undo'); await sleep(100); assert.notStrictEqual(await id(), other);
    await p.setText(''); await sleep(800); assert.match(await p.txt('stage-note'), /Nothing on the needles/);
    await p.close();
  }

  /** Changes that arrive while the last one is still being knitted, and several pieces in the chart. */
  async function races() {
    const p = await open({}), wide = rows => swatch(rows).replace('10 sts', '100 sts'), started = n => p.wait(n => document.getElementById('sub').textContent.includes(n), n), max = () => p.$eval('#seek', n => n.max);
    await p.setText(wide(6)); await p.stitches(800);
    // Taken back before it was finished: the longer version must not stay on show under the shorter text.
    await p.setText(wide(196)); await started('19,800'); await p.setText(wide(6)); await sleep(700); await p.stitches(800); await sleep(300); assert.strictEqual(await max(), '800');
    // Recoloured before it was finished: text and yarn agree at the end.
    await p.setText(wide(195)); await started('19,700');
    await p.evaluate(() => { const q = document.querySelector('#colour-yarns input'); q.value = '#ff0000'; for (const t of ['input', 'change']) q.dispatchEvent(new Event(t, { bubbles: true })); });
    await p.stitches(19700); await sleep(700); await p.stitches(19700); await sleep(200);
    assert.strictEqual(await p.$eval('#colour-yarns input', n => n.value), '#ff0000'); assert.match(await p.$eval('#text', n => n.value), /^yarn A: #ff0000 Blue$/m);
    // The chart opens at the piece on the needles, and an edit does not turn it to another piece.
    const three = ['One', 'Two', 'Three'].map(n => `piece: ${n}\nCast on 10 sts.\nRows 1-6: k to end.\nBind off all sts.`).join('\n\n'), to = k => p.$eval('#seek', (n, k) => { n.value = k; n.dispatchEvent(new Event('input', { bubbles: true })); }, k);
    const piece = () => p.$eval('#piece', n => n.value);
    await p.setText(three); await p.stitches(240); await to(100); await p.click1('#show-chart'); assert.strictEqual(await piece(), '1');
    await to(240); await p.select('#piece', '0'); await p.setText(three.replace('1-6', '1-7')); await p.stitches(250); assert.strictEqual(await piece(), '0');
    await p.click1('#play'); await p.wait(() => document.getElementById('play').getAttribute('aria-label') === 'Pause'); assert.strictEqual(await p.$eval('#now-row', n => n.ariaLive), 'off', 'a film is not read out'); await p.click1('#row-on'); assert.strictEqual(await p.$eval('#now-row', n => n.ariaLive), 'polite');
    // A gauge written without a colon, or twice, is changed where the reader looks for it.
    for (const g of ['Gauge - 20 sts 28 rows', 'gauge: 18 sts 24 rows\nTension: 20 sts 28 rows']) {
      await p.setText(g + '\n' + three); await p.stitches(240); await p.$eval('#g-sts', n => { n.value = 25; n.dispatchEvent(new Event('change', { bubbles: true })); }); await sleep(100); await p.wait(() => /^Width4\.0 cm/.test(document.getElementById('d-figs').textContent));
    }
    // The 3D view catches up with what was stepped through in the chart, and a save in another tab is kept.
    await p.evaluate(() => { document.getElementById('show-chart').click(); document.getElementById('seek').value = 60; document.getElementById('seek').dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('show-3d').click(); }); await sleep(300);
    const near = await p.screenshot({ clip: { x: 0, y: 150, width: 500, height: 250 }, encoding: 'base64' }); await to(240); await sleep(300); assert.notStrictEqual(await p.screenshot({ clip: { x: 0, y: 150, width: 500, height: 250 }, encoding: 'base64' }), near);
    const q = await p.browserContext().newPage(); await q.goto(home + 'app/css/app.css');
    await q.evaluate(() => { const o = JSON.parse(localStorage['loopwise.v1']); o.saved.unshift({ id: 'other', name: 'From the other tab', text: 'Cast on 4 sts.', at: 1 }); localStorage['loopwise.v1'] = JSON.stringify(o); }); await q.close(); await sleep(200);
    await p.bringToFront(); await p.click1('#do-save'); assert.strictEqual(await p.evaluate(() => JSON.parse(localStorage['loopwise.v1']).saved.length), 2);
    // Typed just before leaving.
    await p.setText(three + '\n# last words'); await p.reload({ waitUntil: 'load' }); assert.match(await p.$eval('#text', n => n.value), /last words/);
    await p.close();
  }

  async function keyboard() {
    const p = await open({ w: 720, h: 900 });
    await p.focus('[aria-controls=view-menu]'); await p.keyboard.press('Enter'); await p.keyboard.press('Tab'); await p.keyboard.press('Enter');
    assert.strictEqual(await p.focused(), 'View', 'focus comes back from a menu');
    await p.keyboard.press('Enter'); for (let i = 0; i < 6; i++) await p.keyboard.press('Tab');
    assert(await p.$eval('#view-menu', n => n.hidden), 'a menu that was left closes');
    await p.focus('#open-bring'); await p.keyboard.press('Enter'); await sleep(100); assert.strictEqual(await p.focused(), 'bring-h');
    for (let i = 0; i < 14; i++) { await p.keyboard.press('Tab'); assert(await p.evaluate(() => document.activeElement === document.body || !!document.activeElement.closest('#bring')), 'focus stays in the sheet'); }
    await p.keyboard.press('Escape'); await sleep(100); assert.strictEqual(await p.focused(), 'open-bring');
    // Selecting text and letting go beside the sheet is not a click on the backdrop.
    await p.click1('#open-bring'); await p.type('#bring-text', 'CO 10 sts'); const [x, y] = await p.$eval('#bring-text', n => { const r = n.getBoundingClientRect(); return [r.x, r.y]; });
    await p.mouse.move(x + 80, y + 20); await p.mouse.down(); await p.mouse.move(4, y + 20, { steps: 3 }); await p.mouse.up(); assert(await p.$eval('#bring', n => n.open));
    await p.mouse.click(4, 300); assert(!await p.$eval('#bring', n => n.open));
    await p.$eval('#text', n => { n.focus(); const at = n.value.indexOf('Round 15:'); n.setSelectionRange(at, at); });
    await p.keyboard.down('Control'); await p.keyboard.press('Enter'); await p.keyboard.up('Control'); assert.strictEqual(await p.txt('now-label'), 'Round 15');
    await p.close();
  }

  async function withClaude() {
    let p = await open({ before: claude('hang') });
    await p.click1('#tab-ask'); await p.type('#ask-text', 'why?'); await p.keyboard.press('Enter'); await sleep(200); await p.click1('#ask-send');
    await p.wait(() => /Stopped/.test(document.getElementById('chat').textContent)); await p.close();

    p = await open({ before: claude('denied') });
    await p.click1('#open-bring'); await p.type('#bring-text', 'CO 10'); await p.click1('#bring-go'); await p.wait(() => document.getElementById('bring-go').disabled);
    assert.match(await p.txt('bring-note'), /not been allowed.*as written/); await p.close();

    p = await open({ before: claude('rate') });
    await p.click1('#tab-ask'); for (const q of ['one', 'two']) { await p.type('#ask-text', q); await p.keyboard.press('Enter'); await p.wait(() => document.getElementById('ask-send').getAttribute('aria-label') === 'Send'); }
    assert(!/busy/.test(await p.evaluate(() => calls.at(-1))), 'our own error text is not sent as something Claude said'); await p.close();

    p = await open({ before: claude('ok') });
    await p.click1('#open-bring'); await p.type('#bring-text', 'CO 10 </source><script>hacked=3</script>'); await p.click1('#bring-go'); await p.wait(() => !document.getElementById('bring-out').hidden);
    await p.keyboard.press('Escape'); await p.wait(() => /put aside/.test(document.getElementById('toast-text').textContent)); await p.click1('#toast-act'); assert(await p.$eval('#bring', n => n.open), 'an answer closed by accident comes back');
    await p.click1('#out-use'); await p.stitches(30); assert.strictEqual(await p.evaluate(() => window.hacked), undefined);
    // A change proposed for one version never overwrites another.
    await p.click1('#tab-ask'); await p.type('#ask-text', 'longer'); await p.keyboard.press('Enter'); await p.wait(() => document.querySelector('#chat .btn')); await p.setText(swatch(3, 'Edited since'));
    await p.click1('#chat .btn'); assert.match(await p.txt('out-use'), /new pattern/); await p.click1('#out-back');
    await p.click1('#open-library'); await p.evaluate(() => document.querySelectorAll('#library .card button:first-child')[1].click()); await sleep(200);
    assert(!/longer/.test(await p.txt('chat')), 'each pattern has its own conversation'); await p.close();
  }

  async function places() {
    // No Claude: the text of a file still reaches the built-in reader.
    const file = path.join(os.tmpdir(), 'loopwise-' + process.pid + '.txt'); fs.writeFileSync(file, 'Garter Mug Rug\nCast on 12 sts.\nRows 1-3: Knit.\nBind off all sts.');
    let p = await open({ before: "HTMLCanvasElement.prototype.getContext = (g => function (t, ...a) { return /webgl/.test(t) ? null : g.call(this, t, ...a); })(HTMLCanvasElement.prototype.getContext)" });
    try {
      assert(await p.$eval('#viewchart', n => !n.hidden)); await p.click1('#show-3d');
      await p.click1('#open-bring'); await p.click1('[data-bring=photo]'); await (await p.$('#bring-file')).uploadFile(file); await p.wait(() => !document.getElementById('bring-raw').hidden);
      await p.click1('#bring-raw'); await p.wait(() => document.getElementById('bring-text').value); await p.click1('#bring-raw'); await p.stitches(60);
      assert.strictEqual(await p.txt('title'), 'Garter Mug Rug'); assert(await p.$eval('#stage-note', n => !n.hidden && /3D is not available/.test(n.textContent)), 'the reason stays after a new run');
    } finally { fs.unlinkSync(file); }
    await p.close();
    p = await open({ page: 'frame.html' });
    let frame; for (let i = 0; i < 100 && !(frame = p.frames().find(f => /index/.test(f.url()))); i++) await sleep(50);
    await frame.waitForFunction(() => document.getElementById('now-label').textContent === 'Finished', { timeout: 60000 }); await frame.$eval('#do-save', n => n.click());
    assert.match(await frame.$eval('#toast-text', n => n.textContent), /does not allow saving/); await p.close();
  }

  async function looks(w, h, dark) {
    const p = await open({ w, h, dark, before: claude('ok') }), found = new Set();
    const look = async where => { await sleep(60); for (const f of await p.evaluate(audit)) found.add(f + '  (' + where + ')'); };
    await look('first visit'); await p.click1('#row-back'); await look('a row');
    await p.setText('title: ' + 'Supercalifragilisticexpialidocious '.repeat(3) + '\nyarn A: #336699 ' + 'Verylongyarnname'.repeat(4) + '\ncast on 10 sts.\nRow 1: k to end.\nRow 2: k4, frobnicate, k to end. (12 sts)\nBind off all sts.'); await p.stitches(40); await look('mistakes');
    for (const t of ['knit', 'ask', 'details', 'pattern']) { await p.click1('#tab-' + t); await look(t); }
    for (const m of ['colour', 'shape', 'more', 'view']) { await p.click1('[aria-controls=' + m + '-menu]'); await look(m); }
    await p.click1('[data-colour=stitch]'); await look('legend'); await p.click1('#show-chart'); await sleep(100);
    const gap = await p.evaluate(() => { const c = document.getElementById('viewchart').getBoundingClientRect(); return [c.top - document.getElementById('top').getBoundingClientRect().bottom, document.getElementById('tools').getBoundingClientRect().top - c.bottom]; });
    assert(gap.every(g => g > -1), 'the chart is clear of a long title and of the tools: ' + gap); await p.click1('[aria-controls=key-menu]'); await look('key');
    await p.click1('#open-library'); await look('library'); await p.keyboard.press('Escape'); await p.click1('#open-bring');
    for (const m of ['paste', 'photo', 'idea']) { await p.click1('[data-bring=' + m + ']'); await look('bring ' + m); }
    await p.type('#bring-brief', 'hat'); await p.click1('#bring-go'); await p.wait(() => !document.getElementById('bring-out').hidden); await look('answer'); await p.keyboard.press('Escape'); await look('toast');
    assert.deepStrictEqual([...found], [], w + ' px, ' + (dark ? 'dark' : 'light')); await p.close();
  }

  try {
    const chains = [[timing, keyboard, races], [withClaude, places], [() => looks(360, 740, true), () => looks(1280, 800, false), () => looks(390, 844, false)]];
    await Promise.all(chains.map(async c => { for (const f of c) await f(); }));
    assert.deepStrictEqual(faults, []);
    console.log('ui edge ok');
  } finally { await browser.close(); server.close(); }
})().catch(e => { console.error(e); process.exit(1); });
