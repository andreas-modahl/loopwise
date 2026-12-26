/*
 * Loopwise's Claude server. The page is public and static, so it cannot hold an
 * API key. This keeps the key, passes knitting requests on to Claude, and stops
 * when the spending limits in wrangler.jsonc are reached.
 *
 * GET  /status   {ok, code?}
 * POST /message  {effort, messages, tools?} -> lines of JSON:
 *                {text}                      a piece of the answer
 *                {done: stop_reason, content?}  the end; content only when a tool is called
 *                {error: code}               the end, badly
 *                empty lines keep the connection open
 */
import { DurableObject } from 'cloudflare:workers';
import Anthropic from '@anthropic-ai/sdk';
import { price, worstCase, stoppedEarly, checkBody, forNextTurn } from './rules.js';

const MODEL = 'claude-opus-5-6';
const MAX_BODY = 12e6;
const PER_MINUTE = 15;       // requests from one visitor; a question with look-ups takes several
const AT_ONCE = 4;           // requests running for everybody together
const LONGEST_MS = 10 * 60e3;

const SYSTEM = `You work inside Loopwise, a website that simulates knitting. The people writing to you are its visitors.
Help only with knitting, yarn, patterns and using Loopwise. If a request is about anything else, say in one sentence that you can only help with knitting here.
When a request asks for a particular answer format, keep to it exactly.`;

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export default {
  async fetch(request, env) {
    const origin = request.headers.get('origin') || '';
    if (!env.ALLOWED_ORIGINS.split(/\s+/).includes(origin)) return json(403, { error: 'not_allowed' });
    const cors = (r) => {
      const out = new Response(r.body, r);
      out.headers.set('access-control-allow-origin', origin);
      out.headers.set('vary', 'Origin');
      return out;
    };
    if (request.method === 'OPTIONS') {
      return cors(new Response(null, { status: 204, headers: { 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } }));
    }
    const { pathname } = new URL(request.url);
    const known = (request.method === 'GET' && pathname === '/status') || (request.method === 'POST' && pathname === '/message');
    if (!known) return cors(json(404, { error: 'not_found' }));
    if (+request.headers.get('content-length') > MAX_BODY) return cors(json(413, { error: 'prompt_too_large' }));
    // One object does the counting for everybody, so the limits cannot be passed by asking twice at once.
    return cors(await env.GATE.get(env.GATE.idFromName('gate')).fetch(request));
  },
};

export class Gate extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS spent (k TEXT PRIMARY KEY, usd REAL NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS salt (v TEXT NOT NULL)');
    if (!this.sql.exec('SELECT v FROM salt').toArray().length) this.sql.exec('INSERT INTO salt VALUES (?)', crypto.randomUUID());
    this.recent = new Map();   // visitor -> times of their latest requests
    this.running = 0;
  }

  spent(k) { const r = this.sql.exec('SELECT usd FROM spent WHERE k = ?', k).toArray()[0]; return r ? r.usd : 0; }
  add(keys, usd) { for (const k of keys) this.sql.exec('INSERT INTO spent VALUES (?1, ?2) ON CONFLICT (k) DO UPDATE SET usd = MAX(0, usd + ?2)', k, usd); }

  /** The visitor's address is only kept as a salted hash, and only for the day. */
  async visitor(request) {
    let ip = request.headers.get('cf-connecting-ip') || 'unknown';
    if (ip.includes(':')) ip = ip.split(':').slice(0, 4).join(':');   // one IPv6 home has many addresses
    const salt = this.sql.exec('SELECT v FROM salt').one().v;
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ip));
    return Array.from(new Uint8Array(hash).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  /** Why nobody can be served now, or ''. usd is what the next request could cost at most. */
  closed(usd) {
    const day = new Date().toISOString().slice(0, 10), e = this.env;
    if (!e.ANTHROPIC_API_KEY) return 'server_setup';
    if (this.spent('d:' + day) + usd > +e.DAILY_USD || this.spent('m:' + day.slice(0, 7)) + usd > +e.MONTHLY_USD) return 'budget_spent';
    return '';
  }

  async fetch(request) {
    if (request.method === 'GET') {
      const code = this.closed(0.05);
      return json(200, code ? { ok: false, code } : { ok: true });
    }
    const who = await this.visitor(request);
    const now = Date.now(), times = (this.recent.get(who) || []).filter((t) => now - t < 60e3);
    if (times.length >= PER_MINUTE) return json(429, { error: 'rate_limited' });
    times.push(now); this.recent.set(who, times);
    if (this.recent.size > 5000) for (const [k, v] of this.recent) if (now - v[v.length - 1] > 60e3) this.recent.delete(k);

    const raw = await request.text();
    if (raw.length > MAX_BODY) return json(413, { error: 'prompt_too_large' });
    let body;
    try { body = checkBody(JSON.parse(raw)); } catch (e) { return json(400, { error: 'bad_request' }); }

    // From here to the reservation nothing waits, so two requests cannot both take the last of the budget.
    const maxTokens = body.effort === 'high' ? 32000 : 16000;
    const reserve = worstCase(body, maxTokens);
    const day = new Date().toISOString().slice(0, 10);
    const shut = this.closed(reserve);
    if (shut) return json(503, { error: shut });
    const mine = `v:${day}:${who}`;
    if (this.spent(mine) >= +this.env.VISITOR_DAILY_USD) return json(429, { error: 'visitor_limit' });
    if (this.running >= AT_ONCE) return json(429, { error: 'rate_limited' });
    this.sql.exec("DELETE FROM spent WHERE (k LIKE 'v:%' AND k NOT LIKE ?1) OR (k LIKE 'd:%' AND k <> ?2)", `v:${day}:%`, `d:${day}`);
    // The worst case is written down first and corrected afterwards, so a crash can only count too much.
    const keys = ['d:' + day, 'm:' + day.slice(0, 7), mine];
    this.add(keys, reserve);
    this.running++;
    let open = true;
    const settle = (usd) => { if (open) { open = false; this.running--; this.add(keys, usd - reserve); } };
    return this.answer(body, maxTokens, settle);
  }

  answer(body, maxTokens, settle) {
    const started = Date.now(), stop = new AbortController(), enc = new TextEncoder();
    let input = null, timer = null, beat = null;
    const giveUp = () => { stop.abort(); clearInterval(beat); clearTimeout(timer); settle(stoppedEarly(body, input, Date.now() - started, maxTokens)); };
    const stream = new ReadableStream({
      start: (out) => {
        const put = (s) => { try { out.enqueue(enc.encode(s + '\n')); } catch (e) { giveUp(); } };
        beat = setInterval(() => put(''), 10e3);
        timer = setTimeout(giveUp, LONGEST_MS);
        (async () => {
          const client = new Anthropic({ apiKey: this.env.ANTHROPIC_API_KEY, baseURL: this.env.TEST_API_URL || undefined });
          let last;
          try {
            const run = client.beta.messages.stream({
              model: MODEL,
              max_tokens: maxTokens,
              system: SYSTEM,
              thinking: { type: 'adaptive' },
              output_config: { effort: body.effort },
              // Another model answers if a safety check stops this one by mistake.
              betas: ['server-side-fallback-2026-07-01'],
              fallbacks: 'default',
              messages: body.messages,
              // Look-ups send the same long start again and again, so that part is worth caching.
              ...(body.tools ? { tools: body.tools, cache_control: { type: 'ephemeral' } } : {}),
            }, { signal: stop.signal });
            for await (const ev of run) {
              if (ev.type === 'message_start') input = ev.message.usage;
              else if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') put(JSON.stringify({ text: ev.delta.text }));
            }
            const m = await run.finalMessage();
            // A connection that drops can look like a normal end, but then there is no reason for stopping.
            if (!m.stop_reason) throw new Error('the stream ended early');
            settle(price(m.usage, m.model));
            last = { done: m.stop_reason };
            if (m.stop_reason === 'tool_use') last.content = forNextTurn(m.content);
          } catch (e) {
            if (!stop.signal.aborted) console.error('claude', e.status || '', e.type || e.name, e.requestID || '');
            // Nothing is billed for a request Claude's API turned down; a broken stream is.
            settle(input || !(e instanceof Anthropic.APIError) || stop.signal.aborted ? stoppedEarly(body, input, Date.now() - started, maxTokens) : 0);
            last = { error: errorCode(e) };
          }
          clearInterval(beat); clearTimeout(timer);
          put(JSON.stringify(last));
          try { out.close(); } catch (e) { /* the visitor has left */ }
        })();
      },
      cancel: giveUp,
    });
    return new Response(stream, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store, no-transform' } });
  }
}

function errorCode(e) {
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError || e instanceof Anthropic.NotFoundError) return 'server_setup';
  if (e.type === 'billing_error' || e.errorCode === 'enforced_spend_limit_reached') return 'budget_spent';
  if (e instanceof Anthropic.ContentTooLargeError) return 'prompt_too_large';
  if (e instanceof Anthropic.RateLimitError || e.type === 'rate_limit_error' || e.type === 'overloaded_error') return 'rate_limited';
  // An empty credit balance or a spend limit set in the Console also arrives as a plain 400; the log has the details.
  if (e instanceof Anthropic.BadRequestError) return 'request_refused';
  return 'upstream_error';
}
