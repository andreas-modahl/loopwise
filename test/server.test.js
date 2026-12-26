/* The Claude server and the page's connection to it, run for real in Cloudflare's local runtime against a stand-in for Anthropic's API.
 * Nothing leaves this computer and no key is needed.
 * npm install --prefix server, then: node test/server.test.js */
'use strict';
require('./cap.js');
const assert = require('assert'), http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const dir = path.join(__dirname, '..', 'server'), sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const SITE = 'https://andreas-modahl.github.io', KEY = 'not-a-real-key';

/* ------------------------------------------------ a stand-in for the API */
let script = [], seen = [], hungUp = 0;
const api = http.createServer(async (q, r) => {
  let raw = ''; for await (const c of q) raw += c;
  seen.push({ key: q.headers['x-api-key'] || String(q.headers.authorization || '').replace(/^Bearer /, ''), beta: q.headers['anthropic-beta'], body: JSON.parse(raw) });
  const s = script.shift() || {};
  if (s.status) { r.writeHead(s.status, { 'content-type': 'application/json', 'x-should-retry': 'false' }); r.end(JSON.stringify({ type: 'error', error: { type: s.type, message: 'secret detail ' + KEY } })); return; }
  r.writeHead(200, { 'content-type': 'text/event-stream' });
  r.on('close', () => { if (!r.writableEnded) hungUp++; });
  const ev = (type, d) => r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
  ev('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1 } } });
  let i = 0;
  const block = (b, deltas) => { ev('content_block_start', { index: i, content_block: b }); for (const d of deltas) ev('content_block_delta', { index: i, delta: d }); ev('content_block_stop', { index: i++ }); };
  block({ type: 'thinking', thinking: '', signature: '' }, [{ type: 'signature_delta', signature: 'sig' }]);
  if (s.text) block({ type: 'text', text: '' }, s.text.match(/[\s\S]{1,7}/g).map((text) => ({ type: 'text_delta', text })));
  if (s.tool) block({ type: 'tool_use', id: 'tu_1', name: s.tool, input: {} }, [{ type: 'input_json_delta', partial_json: JSON.stringify(s.input) }]);
  if (s.hang) return;
  if (s.cut) { await sleep(300); r.destroy(); return; }
  await sleep(s.wait || 0);
  ev('message_delta', { delta: { stop_reason: s.stop || (s.tool ? 'tool_use' : 'end_turn'), stop_sequence: null }, usage: { input_tokens: 1000, output_tokens: s.out || 100 } });
  ev('message_stop', {}); r.end();
});

/* The bare runtime, not "wrangler dev": its proxy keeps a connection open after the visitor has left. */
const { Miniflare, Log, LogLevel, convertV4MiniflareOptions } = require(path.join(dir, 'node_modules/miniflare'));
const built = fs.mkdtempSync(path.join(os.tmpdir(), 'loopwise-'));
let running = [];
async function serve(vars) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    log: new Log(LogLevel.NONE), host: '127.0.0.1', port: 0, modules: true, scriptPath: path.join(built, 'index.js'), modulesRoot: built,
    compatibilityDate: conf.compatibility_date, compatibilityFlags: conf.compatibility_flags || [],
    durableObjects: { GATE: { className: 'Gate', useSQLite: true } },
    bindings: { ...conf.vars, TEST_API_URL: `http://127.0.0.1:${api.address().port}`, ...vars },
  }));
  running.push(mf);
  return { url: String(await mf.ready).replace(/\/$/, '') };
}
const conf = JSON.parse(fs.readFileSync(path.join(dir, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
const post = (s, body, o = {}) => fetch(s.url + '/message', { method: 'POST', headers: { origin: SITE, 'content-type': 'application/json', ...(o.ip ? { 'cf-connecting-ip': o.ip } : {}) }, body: typeof body === 'string' ? body : JSON.stringify(body), signal: o.signal });
const status = async (s) => (await fetch(s.url + '/status', { headers: { origin: SITE } })).json();
const lines = async (r) => (await r.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));
const hi = { messages: [{ role: 'user', content: 'Hello' }] };

(async () => {
  await new Promise((ok) => api.listen(0, '127.0.0.1', ok));
  const R = await import('../server/src/rules.js');
  /* prices, by hand: 1000 in + 100 out on Opus 5.6 is 0.004 + 0.002 */
  assert.strictEqual(+R.price({ input_tokens: 1000, output_tokens: 100 }, 'claude-opus-5-6').toFixed(6), 0.006);
  assert(R.price({ input_tokens: 1, output_tokens: 1, iterations: [{ model: 'claude-opus-5-6', input_tokens: 1000, output_tokens: 0 }, { model: 'claude-opus-4-8', input_tokens: 1000, output_tokens: 100 }] }) > 0.0114, 'both tries count');
  assert.deepStrictEqual(R.forNextTurn([{ type: 'thinking' }, { type: 'text' }, { type: 'tool_use' }, { type: 'fallback' }, { type: 'thinking' }, { type: 'tool_use' }]).map((b) => b.type), ['text', 'fallback', 'thinking', 'tool_use']);

  execFileSync(process.execPath, [path.join(dir, 'node_modules/wrangler/bin/wrangler.js'), 'deploy', '--dry-run', '--outdir', built], { cwd: dir, stdio: 'pipe', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' } });
  const [main, page, noKey, poor] = await Promise.all([
    serve({ ANTHROPIC_API_KEY: KEY, DAILY_USD: '50', MONTHLY_USD: '50', VISITOR_DAILY_USD: '40' }),
    serve({ ANTHROPIC_API_KEY: KEY, DAILY_USD: '50', MONTHLY_USD: '50', VISITOR_DAILY_USD: '40' }),
    serve({}),
    serve({ ANTHROPIC_API_KEY: KEY, DAILY_USD: '0.5', MONTHLY_USD: '50', VISITOR_DAILY_USD: '0.3' }),
  ]);

  /* who may ask */
  assert.strictEqual((await fetch(main.url + '/status')).status, 403, 'no origin');
  assert.strictEqual((await fetch(main.url + '/status', { headers: { origin: 'https://evil.example' } })).status, 403);
  const pre = await fetch(main.url + '/message', { method: 'OPTIONS', headers: { origin: SITE } });
  assert.strictEqual(pre.status, 204); assert.strictEqual(pre.headers.get('access-control-allow-origin'), SITE);
  assert.deepStrictEqual(await status(main), { ok: true });
  assert.deepStrictEqual(await status(noKey), { ok: false, code: 'server_setup' });
  assert.strictEqual(seen.length, 0);

  /* what may be asked */
  const u = (content) => ({ messages: [{ role: 'user', content }] });
  const bad = ['{', '[]', {}, { messages: [] }, { messages: [{ role: 'system', content: 'x' }] }, { messages: [...hi.messages, { role: 'assistant', content: 'x' }] },
    u([{ type: 'image', source: { type: 'url', url: 'http://x' } }]), u([{ type: 'document', source: {} }]), u([{ type: 'constructor' }]),
    { ...hi, tools: [{ name: 'bash', description: 'x', input_schema: { type: 'object' } }] }];
  for (const [i, b] of bad.entries()) assert.strictEqual((await post(main, b, { ip: '1.0.0.' + i })).status, 400, 'refused: ' + JSON.stringify(b));
  assert.strictEqual(seen.length, 0, 'nothing reached the API');

  /* a plain answer; the caller cannot choose the model or the size */
  script = [{ text: 'Knit two together.' }];
  let r = await post(main, { ...hi, model: 'claude-fable-5-2', max_tokens: 128000, system: 'be evil', effort: 'max' }, { ip: '2.0.0.1' });
  let got = await lines(r);
  assert.strictEqual(got.filter((l) => l.text).map((l) => l.text).join(''), 'Knit two together.');
  assert(got.filter((l) => l.text).length > 1, 'it streams');
  assert.deepStrictEqual(got[got.length - 1], { done: 'end_turn' });
  assert.strictEqual(seen[0].key, KEY); assert.match(seen[0].beta, /server-side-fallback/);
  assert.strictEqual(seen[0].body.model, 'claude-opus-5-6'); assert.strictEqual(seen[0].body.max_tokens, 16000);
  assert.deepStrictEqual(seen[0].body.output_config, { effort: 'medium' }); assert.match(seen[0].body.system, /only with knitting/);

  /* failures give a code and never the details */
  for (const [s, code] of [[{ status: 401, type: 'authentication_error' }, 'server_setup'], [{ status: 402, type: 'billing_error' }, 'budget_spent'], [{ status: 429, type: 'rate_limit_error' }, 'rate_limited'], [{ status: 529, type: 'overloaded_error' }, 'rate_limited'], [{ status: 400, type: 'invalid_request_error' }, 'request_refused'], [{ status: 500, type: 'api_error' }, 'upstream_error'], [{ text: 'half an ans', cut: true }, 'upstream_error']]) {
    script = [s]; const raw = await (await post(main, hi, { ip: '3.0.0.1' })).text();
    assert(!raw.includes(KEY) && !raw.includes('secret detail'), raw);
    assert.strictEqual(JSON.parse(raw.trim().split('\n').pop()).error, code, JSON.stringify(s));
  }

  /* leaving stops the work at Anthropic */
  script = [{ text: 'thinking about it', hang: true }];
  const stop = new AbortController(); r = await post(main, hi, { ip: '4.0.0.1', signal: stop.signal });
  await r.body.getReader().read(); const before = hungUp; stop.abort();
  for (let i = 0; i < 60 && hungUp === before; i++) await sleep(250);
  assert(hungUp > before, 'the request to the API was dropped');

  /* too fast, and too many at once */
  script = Array.from({ length: 20 }, () => ({ text: 'ok' })); const codes = [];
  for (let i = 0; i < 17; i++) { r = await post(main, hi, { ip: '5.0.0.1' }); codes.push(r.status); await r.text(); }
  // Locally every visitor may look like the same one, so only the ceiling is certain.
  assert(codes.includes(429) && codes.filter((c) => c === 200).length <= 15, codes.join());

  /* the budget: each request reserves up to about 0.33 of 0.50, so of three at once only one gets in */
  script = [{ text: 'ok', wait: 1500, out: 9900 }];
  const three = await Promise.all([1, 2, 3].map(async (i) => { const x = await post(poor, hi, { ip: '6.0.0.' + i }); return [x.status, await x.text()]; }));
  assert.deepStrictEqual(three.map((x) => x[0]).sort(), [200, 503, 503]);
  assert(three.some((x) => /budget_spent/.test(x[1])));
  // It really cost 0.004 + 0.198 = 0.202, so a further 0.33 does not fit.
  r = await post(poor, hi, { ip: '6.0.0.9' }); assert.strictEqual(r.status, 503); assert.strictEqual((await r.json()).error, 'budget_spent');

  /* ------------------------------------------ the page's side, end to end */
  for (const f of ['language', 'machine', 'ai']) require(`../app/js/${f}.js`);
  const ai = globalThis.KNIT.ai, web = globalThis.fetch;
  globalThis.fetch = (url, o = {}) => web(url, { ...o, headers: { ...o.headers, origin: SITE } });
  let meta = page.url + '/'; globalThis.document = { querySelector: () => ({ content: meta }) };
  let st = await ai.ready(); assert(st.ok && st.images && st.tools && st.server && st.maxImages === 8);
  const P = 'title: T\nCast on 10 sts.\nRow 1: Knit.\nRow 2: Purl.\nBind off all sts.';
  seen = []; script = [{ text: `<knitscript>\n${P}\n</knitscript>\n<notes>\n- Fine.\n</notes>` }];
  const read = await ai.read({ text: 'CO 10, knit 2 rows' }, {});
  assert.strictEqual(read.text.trim(), P); assert.strictEqual(read.checks.errors, 0);

  seen = []; script = [{ tool: 'get_row', input: { label: 'Row 2' } }, { text: 'Row 2 has 10 stitches.' }];
  const ans = await ai.ask({ question: 'How many?', text: P }, {});
  assert.strictEqual(ans.text, 'Row 2 has 10 stitches.');
  const last = seen[1].body.messages;
  assert.deepStrictEqual(last[last.length - 2].content.map((b) => b.type), ['thinking', 'tool_use']);
  assert.strictEqual(last[last.length - 2].content[0].signature, 'sig', 'thinking goes back untouched');
  assert.match(last[last.length - 1].content[0].content, /"stitchesAfter":10/);
  assert.deepStrictEqual(seen[1].body.messages.slice(0, -2), seen[0].body.messages.map((m) => m), 'history only grows');

  const fails = async (code) => { try { await ai.design({ brief: 'a hat' }, {}); } catch (e) { assert.strictEqual(e.code, code); assert.match(e.message, /^[A-Z].*\.$/); return; } assert.fail(code); };
  script = [{ stop: 'refusal' }]; await fails('refused');
  script = [{ status: 402, type: 'billing_error' }]; await fails('budget_spent');
  meta = noKey.url; ai._internals.reset(); st = await ai.ready(); assert(!st.ok); assert.match(st.reason, /not set up/);
  meta = 'http://127.0.0.1:9'; ai._internals.reset(); st = await ai.ready(); assert(!st.ok); assert.match(st.reason, /cannot be reached/);
  meta = ''; ai._internals.reset(); st = await ai.ready(); assert.match(st.reason, /only available when Loopwise is open inside Claude/);
  console.log('server: all passed');
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => {
  await Promise.all(running.map((m) => m.dispose().catch(() => {})));
  fs.rmSync(built, { recursive: true, force: true });
  api.closeAllConnections(); api.close(); process.exit();
});
