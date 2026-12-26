/* What a request may contain and what it costs. No Cloudflare here, so plain Node can test it. */

/* US dollars per million tokens. */
const OPUS = { in: 4, out: 20, read: 0.2, write: 5 };
const DEAREST = { in: 5, out: 25, read: 0.5, write: 6.25 };   // what a fallback model may cost
const rate = (model) => (/^claude-opus-5-[56]$/.test(model || '') ? OPUS : DEAREST);
const cost = (u, r) => ((u.input_tokens || 0) * r.in + (u.output_tokens || 0) * r.out + (u.cache_read_input_tokens || 0) * r.read + (u.cache_creation_input_tokens || 0) * r.write) / 1e6;

/** The cost of a finished answer. Each model that tried is billed. */
export function price(usage, model) {
  const tries = usage.iterations && usage.iterations.length ? usage.iterations : [{ ...usage, model }];
  return tries.reduce((sum, u) => sum + cost(u, rate(u.model || model)), 0);
}

function inputTokens(body) {
  let chars = 1500, pictures = 0;
  const count = (v) => {
    if (typeof v === 'string') chars += v.length * (/[^\x00-\x7f]/.test(v) ? 2 : 1);
    else if (v && v.type === 'image') pictures++;
    else if (v && typeof v === 'object') Object.values(v).forEach(count);
  };
  count(body.messages); count(body.tools);
  return Math.ceil(chars / 2) + pictures * 5000;
}

export const worstCase = (body, maxTokens) => (inputTokens(body) * DEAREST.write + maxTokens * OPUS.out) / 1e6;

/** Stopped halfway: the API does not say what was used, so the output is guessed from the time, on the high side. */
export function stoppedEarly(body, usage, ms, maxTokens) {
  const start = usage ? cost({ ...usage, output_tokens: 0 }, DEAREST) : inputTokens(body) * DEAREST.write / 1e6;
  return Math.min(worstCase(body, maxTokens), start + Math.min(maxTokens, 200 + ms * 0.2) * OPUS.out / 1e6);
}

/** After a fallback, some blocks from before the switch must not be sent back. */
export function forNextTurn(content) {
  const at = content.map((b) => b.type).lastIndexOf('fallback');
  return content.filter((b, i) => i >= at || !['thinking', 'redacted_thinking', 'connector_text', 'tool_use'].includes(b.type));
}

const TOOLS = new Set(['get_row', 'simulate_text', 'goto_row', 'propose_edit']);
const PICTURES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const need = (ok) => { if (!ok) throw new Error('bad request'); };
const str = (v) => { need(typeof v === 'string'); return v; };

const BLOCKS = {
  text: (b) => ({ type: 'text', text: str(b.text) }),
  image: (b) => {
    need(b.source && b.source.type === 'base64' && PICTURES.has(b.source.media_type));
    return { type: 'image', source: { type: 'base64', media_type: b.source.media_type, data: str(b.source.data) } };
  },
  tool_result: (b) => ({ type: 'tool_result', tool_use_id: str(b.tool_use_id), content: str(b.content), is_error: !!b.is_error }),
};
/* What Claude wrote goes back exactly as it came. */
const FROM_CLAUDE = new Set(['text', 'thinking', 'redacted_thinking', 'connector_text', 'tool_use', 'fallback']);

/** Only what the page itself sends gets through: no other models, settings, tools, documents or links. */
export function checkBody(b) {
  need(b && typeof b === 'object' && Array.isArray(b.messages) && b.messages.length > 0 && b.messages.length <= 60);
  let pictures = 0;
  const messages = b.messages.map((m) => {
    need(m && (m.role === 'user' || m.role === 'assistant'));
    if (typeof m.content === 'string') { need(m.content.trim()); return { role: m.role, content: m.content }; }
    need(Array.isArray(m.content) && m.content.length > 0 && m.content.length <= 40);
    return {
      role: m.role,
      content: m.content.map((c) => {
        need(c && typeof c === 'object');
        if (m.role === 'assistant') { need(FROM_CLAUDE.has(c.type)); return c; }
        need(Object.hasOwn(BLOCKS, c.type));
        if (c.type === 'image') need(++pictures <= 8);
        return BLOCKS[c.type](c);
      }),
    };
  });
  need(messages[0].role === 'user' && messages[messages.length - 1].role === 'user');
  const out = { effort: b.effort === 'high' ? 'high' : 'medium', messages };
  if (b.tools !== undefined) {
    need(Array.isArray(b.tools) && b.tools.length > 0 && b.tools.length <= TOOLS.size);
    out.tools = b.tools.map((t) => {
      need(t && TOOLS.has(t.name) && t.input_schema && t.input_schema.type === 'object');
      return { name: t.name, description: str(t.description).slice(0, 2000), input_schema: t.input_schema };
    });
    need(JSON.stringify(out.tools).length < 12000);
  }
  return out;
}
