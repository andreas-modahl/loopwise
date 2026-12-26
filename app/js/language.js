/*
 * Loopwise pattern language: written knitting patterns -> Program (AST).
 *
 *   KNIT.compile(text) -> Program      never throws, never loops
 *
 * The language is ordinary pattern English, so the parser is built the way a
 * knitter reads: line -> sentence -> statement or row -> stitches. Anything
 * that depends on what is on the needles ("to last 3 sts", "until 8 sts
 * remain") stays symbolic; machine.js resolves it while knitting.
 *
 * Program.pieces[].steps is a list of:
 *   {op:'caston', n, yarn}            {op:'join'}          {op:'assert', n}
 *   {op:'row', def}                   one written row
 *   {op:'cycle', defs|last, times|until}   "repeat rows 1-8 three times"
 *   {op:'every', def, every, times|until}  "dec row every 4th row"
 *   {op:'rows', count|until, fabric}  "work 10 rows in stockinette"
 *   {op:'shape'|'edge', ...}          "dec 1 at each end", "BO 5 at beg of next 2 rows"
 *   {op:'bindoff'}, {op:'icord'}, {op:'do', body}   loose instructions
 * def = {label, num, kind:'row'|'round', side, body:[node], assert, text, line, col}
 * node = {t:'st', s:'k2tog', n, to, yarn, ...pos} and friends (see parseBody).
 */
(function () {
  'use strict';
  const KNIT = globalThis.KNIT = globalThis.KNIT || {};

  // ------------------------------------------------------------------ words
  const WORDS = {
    a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
    ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, twenty: 20,
    once: 1, twice: 2, thrice: 3
  };
  const ORD = {
    other: 2, alt: 2, alternate: 2, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7,
    eighth: 8, ninth: 9, tenth: 10, twelfth: 12
  };
  const NUM = '(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|twenty)';
  const ROWW = '(?:rows?|rounds?|rnds?)';
  const STS = '(?:sts?\\b\\.?|stitch(?:es)?\\b|loops?\\b)';
  const LIST = '\\d+(?:\\s*(?:-|to|through|thru|,\\s*and|,|and|&)\\s*(?:(?:' + ROWW + '|r)\\s*)?\\d+(?![\\d]|\\s*(?:more\\s+|further\\s+)?times|\\s*x(?![a-z])))*';
  const FRACTION = '[1-7]\\s*\\/\\s*[2-8](?!\\d)';
  const QTY = '(\\d+\\s*[\\u00bc\\u00bd\\u00be]|' + FRACTION + '|\\d+(?:\\.\\d+)?(?:[\\s-]+' + FRACTION + ')?|[\\u00bc\\u00bd\\u00be]|\\.\\d+)';
  const LEN = QTY + '\\s*(cms?|centimet(?:er|re)s?|mm|inch(?:es)?|ins?\\b|")';

  function num(w) {
    if (w == null || w === '') return null;
    const n = /^\d/.test(w) ? parseInt(w, 10) : WORDS[w];
    return n == null || !isFinite(n) ? null : Math.min(n, 100000);
  }
  /** Like num, but nothing written means one; a written 0 stays 0. */
  const orOne = w => { const n = num(w); return n == null ? 1 : n; };
  /** "7", "7.5", "7 1/2", "7\u00bd" */
  function qty(s) {
    const m = /^\s*(\d*\.?\d*)?[\s-]*(?:([1-7])\s*\/\s*([2-8])|([\u00bc\u00bd\u00be]))?\s*$/.exec(String(s));
    if (!m) return parseFloat(s) || 0;
    if (m[2] === undefined && m[4] === undefined) return parseFloat(m[1]) || 0;
    return (parseFloat(m[1]) || 0) + (m[4] ? { '\u00bc': 0.25, '\u00bd': 0.5, '\u00be': 0.75 }[m[4]] : m[2] / m[3]);
  }
  function ord(w) { const m = /^\d+/.exec(w); return m ? Math.max(1, +m[0]) : (ORD[w] || 2); }
  function toCm(v, unit) {
    v = qty(v);
    return /^mm/.test(unit) ? v / 10 : /^(in|")/.test(unit) ? v * 2.54 : v;
  }
  /** "1-3, 5 and 7" -> [1,2,3,5,7], bounded so junk cannot blow it up. */
  function numList(s) {
    const out = [], re = /(\d+)(?:\s*(?:-|to|through|thru)\s*(?:rows?|rounds?|rnds?|r)?\s*(\d+))?/g;
    let m;
    while ((m = re.exec(s)) && out.length < 5000) {
      const a = Math.min(+m[1], 99999), b = m[2] ? Math.min(+m[2], a + 2000) : a;
      if (b < a) { out.push(a, +m[2]); continue; }
      for (let i = a; i <= b && out.length < 5000; i++) out.push(i);
    }
    return out;
  }

  // Same length in, same length out: columns in diagnostics stay honest.
  const CHARS = {
    '\u201c': '"', '\u201d': '"', '\u201e': '"', '\u2033': '"', '\u2018': "'", '\u2019': "'", '\u2032': "'",
    '\u2010': '-', '\u2011': '-', '\u2012': '-', '\u2013': '-', '\u2014': '-', '\u2015': '-', '\u2212': '-',
    '\u00d7': 'x', '\u2715': 'x', '\u2716': 'x', '\u2217': '*', '\uff0a': '*', '\u2731': '*',
    '\u00a0': ' ', '\u2002': ' ', '\u2003': ' ', '\u2009': ' ', '\u202f': ' ', '\t': ' ',
    '\u2022': ' ', '\u00b7': ' ', '\u25cf': ' ', '\ufeff': ' ', '\u2026': '.', '\uff1a': ':', '\uff0c': ','
  };
  function normalise(s) {
    return s.replace(/[^\x20-\x7e\n]/g, c => CHARS[c] || c)
      // no pattern has these; they only make matching slow
      .replace(/\d{8,}/g, m => '99999' + blank(m.slice(5))).replace(/ {120,}/g, m => m.slice(0, 120));
  }
  const blank = s => ' '.repeat(s.length);

  /** Damerau-Levenshtein, for "did you mean". */
  function distance(a, b) {
    const d = [];
    for (let i = 0; i <= a.length; i++) { d[i] = [i]; }
    for (let j = 0; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        const c = a[i - 1] === b[j - 1] ? 0 : 1;
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
    return d[a.length][b.length];
  }
  const VOCAB = ('knit purl k2tog p2tog k3tog p3tog ssk ssp sssk skp sk2p s2kp cdd kfb pfb kfbf m1 m1l m1r m1p yo ktbl ptbl ' +
    'sl1 slip turn w&t ds mds pm sm rm marker bobble mb brk brp sl1yo c4f c4b c6f c6b c8f c8b t3f t3b t4f t4b repeat rep ' +
    'cast bind graft pick join place holder return stockinette garter seed rib round row work psso yarn seam draw drop to end').split(' ');
  function suggest(word) {
    const w = word.toLowerCase();
    if (w.length > 24) return null;
    let best = null, bd = w.length <= 3 ? 1.5 : w.length <= 6 ? 2.1 : 3.1;
    for (const v of VOCAB) {
      const dd = distance(w, v);
      if (dd < bd && dd < Math.max(w.length, v.length) * 0.6) { bd = dd; best = v; }
    }
    return best;
  }

  const COLOURS = {
    red: '#b3312c', crimson: '#a3202f', burgundy: '#6d1f2f', wine: '#6d1f2f', rust: '#a8502a', orange: '#d9772f',
    coral: '#e2775f', gold: '#c9982f', mustard: '#c8962e', yellow: '#e6c34a', cream: '#f3ead8', ivory: '#f4eee0',
    white: '#f7f4ee', oat: '#e6d9bf', oatmeal: '#ddcfb4', beige: '#d8c6a5', tan: '#bf9b6f', brown: '#6f4a32',
    chocolate: '#4b2f22', green: '#3f7d4e', olive: '#74783a', sage: '#96a588', forest: '#2c5840', mint: '#a9d6bd',
    teal: '#22717a', turquoise: '#3aa6a6', aqua: '#7cc7c9', blue: '#3b67a5', navy: '#24344f', sky: '#8db8d8',
    denim: '#4a6585', purple: '#6c4a86', plum: '#5e3352', lilac: '#b7a0cb', lavender: '#b5a7d1', pink: '#dc8fa1',
    rose: '#c76b7b', magenta: '#a83a72', grey: '#8d8f92', gray: '#8d8f92', silver: '#bfc2c4', charcoal: '#3f4347',
    black: '#26262a'
  };
  const PALETTE = ['#b5342c', '#f3ead8', '#24506b', '#d3a13b', '#4f7a5b', '#7b5272', '#3f4347', '#d98a72'];

  /** What a fabric name means. Order matters: the longer names come first. */
  const FABRICS = [
    [/\b(?:rev(?:erse)?\.?\s*(?:st(?:oc?kinette|ocking)?\.?\s*(?:st(?:itch)?\b\.?)?))/, 'revstockinette'],
    [/\b(?:stoc?kin(?:g|ette|et)(?:\s*st(?:itch)?\b\.?)?|st\.?(?:\s+|-)st\b\.?|stst\b|(?:s\.s\.|ss\b)(?=\s*(?:$|[,;]|for\b|until\b|\d|and\b)))/, 'stockinette'],
    [/\bgarter(?:\s*(?:st(?:itch)?\b\.?|ridges?))?|\bg\.?[\s-]?st\b\.?/, 'garter'],
    [/\bdouble\s+(?:moss|seed)(?:\s*st(?:itch)?\b\.?)?/, 'doublemoss'],
    [/\b(?:moss|seed)(?:\s*st(?:itch)?\b\.?)?/, 'seed'],
    [/\btwisted\s+(?:(?:k\s*1|1)\s*[,x\/]?\s*(?:p\s*)?1\s+)?rib(?:bing)?\b/, 'ribtw'],
    [/\bk\s*(\d+)\s*(tbl)?[\s,/x*-]*p\s*(\d+)[\s,*-]*\)?\s*(?:twisted\s+)?(?:rib(?:bing)?|ribbed)\b/, 'rib'],
    [/\*\s*k\s*(\d+)()\s*,?\s*p\s*(\d+)\s*\*\s*rib(?:bing)?\b/, 'rib'],
    [/\b(\d+)\s*[x\/]\s*(\d+)\s*rib(?:bing)?\b/, 'ribx'],
    [/\brib(?:bing|bed)?\b/, 'ribany']
  ];
  // stitch patterns with a name of their own; a pattern has to say what they are
  const STITCHES = /\b(?:(?:(?:half|double|single|wide|broken|irish|chinese|indian)\s+)?(?:linen|basket\s*-?\s*weave|brioche|waffle|honeycomb|herringbone|trinity|bramble|blackberry|sand|rice|tweed|slip(?:ped)?|andalusian|daisy|star|box|bobble|eyelet|feather(?:\s+and\s+fan)?|old\s+shale|cane|loop|tuck|dot|diamond|chevron|ripple|smock(?:ed|ing)?)(?:\s+(?:st(?:itch)?|rib|patt(?:ern)?)\b\.?)?|(?:fisherman'?s?|broken|mistake|cartridge|corrugated|slip(?:ped)?(?:\s+st(?:itch)?)?|farrow|beaded|half\s+fisherman'?s?)\s+rib(?:bing)?)(?=\s*(?:$|[,;.]|for\b|until\b|over\b|on\b|as\b|with\b|\d))/;
  /** The name of a stitch pattern in "work 8 rows in linen stitch", or null. */
  function namedStitch(s) {
    let m = STITCHES.exec(s);
    if (m) return { name: m[0].trim(), end: m.index + m[0].length };
    m = /\b(?:in|of)\s+(?:the\s+)?((?:[a-z][a-z'-]*\s+){1,3}?)(?:st(?:itch)?)\b(?!\s*(?:es|marker|holder))\.?/.exec(s);
    if (!m || findFabric(m[0]) || /\b(?:each|every|last|first|next|cent(?:re|er)|this|that|same|one|edge|a|patt\w*|marked|and|lace|cable|set|est\w*|colou?r\w*|k|p|knit|purl)\b/.test(m[1])) return null;
    return { name: m[0].replace(/^(?:in|of)\s+(?:the\s+)?/, ''), end: m.index + m[0].length };
  }
  /** Find a fabric in s; anchored=true demands it at the start. */
  function findFabric(s, anchored) {
    for (const [re, name] of FABRICS) {
      const m = re.exec(s);
      if (!m || (anchored && s.slice(0, m.index).trim() !== '')) continue;
      let f = { name };
      if (name === 'rib') f = { name: 'rib', k: Math.max(1, +m[1]), p: Math.max(1, +m[3]), tbl: !!m[2] };
      else if (name === 'ribtw') f = { name: 'rib', k: 1, p: 1, tbl: true };
      else if (name === 'ribx') f = { name: 'rib', k: Math.max(1, +m[1]), p: Math.max(1, +m[2]) };
      else if (name === 'ribany') f = { name: 'rib', k: 1, p: 1, vague: true };
      f.index = m.index; f.length = m[0].length;
      return f;
    }
    return null;
  }

  // ------------------------------------------------------- stitch vocabulary
  // [regex source, builder(match) -> partial node]. Tried in order at the
  // current position, so longer and more specific spellings come first.
  const SEP = '[\\s,.]*';                                      // "Sl1. K2tog. psso." in older patterns
  const NEXT1 = '\\s*(?:all\\s+)?in(?:to)?\\s+(?:the\\s+)?(?:same|next|one|1|each|every|first|last|a\\s+single)\\s*(?:st(?:itch)?\\b\\.?)?';
  const st = (s, extra) => m => Object.assign({ t: 'st', s, n: 1 }, typeof extra === 'function' ? extra(m) : extra);
  const STITCH = [
    ['(k|p)(?:nit|url)?\\s*(?:the\\s+)?(?:next\\s+)?(?:wrapped\\s*)?st(?:itch)?\\s*(?:tog(?:ether)?\\s*)?(?:with|and)\\s*(?:its|the)\\s*wraps?(?:\\s*tog(?:ether)?)?', m => ({ t: 'st', s: m[1], n: 1 })],
    ['pick\\s*up\\s*(?:the\\s+)?(?:next\\s+)?wraps?\\s*(?:and|&|,)\\s*(k|p)(?:nit|url)?\\b[^,;.*()]*\\b(?:tog(?:ether)?|with)\\b[^,;.*()]*', m => ({ t: 'st', s: m[1], n: 1 })],
    // written-out decreases
    ['s(?:lip|l)\\s*1(?:\\s*(?:st|kwise|k-wise|knitwise|kw|pwise|wyib|wyif))*' + SEP + 'k\\s*2\\s*tog' + SEP + 'p(?:ass)?\\s*(?:sl(?:ipped)?\\s*)?(?:st(?:itch)?\\s*)?s?\\s*(?:s\\s*)?o(?:ver)?\\b(?:\\s+the\\s+k2tog)?', st('sk2p')],
    ['s(?:lip|l)\\s*1(?:\\s*(?:st|kwise|k-wise|knitwise|kw|pwise|wyib|wyif))*' + SEP + 'k(?:nit)?\\s*1' + SEP + '(?:psso|pass\\s+(?:the\\s+)?sl(?:ipped)?\\s*st(?:itch)?\\s*over)\\b', st('skp')],
    ['s(?:lip|l)\\s*2(?:\\s*sts?)?(?:\\s*(?:tog(?:ether)?|as if to k2tog|kwise|k-wise|knitwise|kw|at the same time))*' + SEP + 'k(?:nit)?\\s*1' + SEP + 'p(?:ass)?\\s*2?\\s*s(?:l(?:ipped)?)?\\s*s?(?:t(?:itche)?s?)?\\s*o(?:ver)?\\b', st('s2kp')],
    ['s(?:lip|l)\\s*1(?:\\s*kwise)?' + SEP + 's(?:lip|l)\\s*1(?:\\s*kwise)?' + SEP + 'k(?:nit)?\\s*(?:2|the two|those 2)\\s*(?:sts\\s*)?tog\\s*tbl', st('ssk')],
    ['(?:k|knit)\\s*(?:next\\s+)?(\\d+|two|three|four|five)\\s*(?:sts?\\s*)?tog(?:ether)?\\b(\\s*(?:tbl|through (?:the )?back loops?)\\b)?', m => decNode('k', m)],
    ['(?:p|purl)\\s*(?:next\\s+)?(\\d+|two|three|four|five)\\s*(?:sts?\\s*)?tog(?:ether)?\\b(\\s*(?:tbl|through (?:the )?back loops?)\\b)?', m => decNode('p', m)],
    ['k(?:nit)?\\s*(?:2|two)\\s*tog(?:ether)?\\s*-?\\s*(?:tbl|(?:through|thru)\\s+(?:the\\s+)?back\\s+loops?)\\b', st('ssk')], ['p(?:url)?\\s*(?:2|two)\\s*tog(?:ether)?\\s*-?\\s*(?:tbl|(?:through|thru)\\s+(?:the\\s+)?back\\s+loops?)\\b', st('ssp')],
    ['sssk\\b', st('sssk')], ['sssp\\b', st('sssp')], ['ssk\\b', st('ssk')], ['ssp\\b', st('ssp')],
    ['sk2po?\\b|sl1-?k2tog-?psso\\b|dd\\b', st('sk2p')], ['skpo?\\b|sl1-?k1-?psso\\b', st('skp')],
    ['s2kp2?o?\\b|s2k1p2?s?s?o?\\b|cdd\\b|centr(?:e|al) double dec(?:rease)?\\b|centered double dec(?:rease)?\\b', st('s2kp')],
    ['sppo?\\b', st('ssp')],
    ['k(?:nit)?\\s+(?:the\\s+)?(?:marked\\s+)?cent(?:er|re)\\s*st(?:itch)?\\b', st('k')], ['p(?:url)?\\s+(?:the\\s+)?(?:marked\\s+)?cent(?:er|re)\\s*st(?:itch)?\\b', st('p')],
    // increases
    ['k(?:nit)?\\s*1?\\s*f\\s*b\\s*f\\b|kfbf\\b', st('kfbf')],
    ['k(?:nit)?\\s*1?\\s*(?:f\\s*(?:&|and|\\/|-)?\\s*b|(?:(?:in(?:to)?|through) )?(?:the )?front and (?:the )?back)\\b(?:\\s+(?:of|in|into)\\s+(?:the\\s+)?(?:(?:next|same)\\s+)?st(?:itch)?(?![a-z]))?', st('kfb')],
    ['p(?:url)?\\s*1?\\s*(?:f\\s*(?:&|and|\\/|-)?\\s*b|(?:(?:in(?:to)?|through) )?(?:the )?front and (?:the )?back)\\b(?:\\s+(?:of|in|into)\\s+(?:the\\s+)?(?:(?:next|same)\\s+)?st(?:itch)?(?![a-z]))?', st('pfb')],
    ['m(?:ake)?\\s*1\\s*-?\\s*(?:lp|pl|p-?l|l-?p)\\b', st('m1pl')], ['m(?:ake)?\\s*1\\s*-?\\s*(?:rp|pr|p-?r|r-?p)\\b', st('m1pr')],
    ['m(?:ake)?\\s*1\\s*-?\\s*l(?:eft)?\\b', st('m1l')], ['m(?:ake)?\\s*1\\s*-?\\s*r(?:ight)?\\b', st('m1r')],
    ['m(?:ake)?\\s*1\\s*-?\\s*p(?:urlwise|w|url)?\\b', st('m1p')],
    ['m(?:ake)?\\s*1\\b(?:\\s*(?:st(?:itch)?|tbl|kwise)\\b)?', st('m1')], ['m\\s*(\\d+)\\b', st('m1', m => ({ n: num(m[1]) }))],
    ['lli\\b', st('lli')], ['rli\\b', st('rli')],
    // brioche
    ['br\\s*k\\s*yo\\s*br\\s*k(?:\\s*1)?\\b', st('brkyobrk')], ['br\\s*l\\s*sl\\s*dec\\b', st('brlsldec')], ['br\\s*r\\s*sl\\s*dec\\b', st('brrsldec')],
    ['(?:brk|bark)\\s*(\\d+)?(?![a-z\\d])', st('brk', m => ({ n: num(m[1]) || 1 }))], ['(?:brp|burp)\\s*(\\d+)?(?![a-z\\d])', st('brp', m => ({ n: num(m[1]) || 1 }))],
    ['s(?:lip|l)\\s*1?\\s*(?:st\\s*)?-?\\s*yof?\\b', st('sl1yo')],
    // yarn overs
    ['(?:double\\s+yo|yo\\s*2|yo\\s*x\\s*2|yo\\s*twice|yarn\\s*over\\s*twice|(?:2|two)\\s*yo|yrn\\s*twice|yfwd\\s*twice)\\b', st('yo', { n: 2 })],
    ['(?:yo|yarn\\s*-?over|yfwd|yfrn|yf|yrn|yon|y\\.o\\.?|wool\\s*(?:fwd|forward)|yarn\\s*(?:fwd|forward)(?:\\s*(?:and\\s*)?(?:over|round)\\s*(?:the\\s*)?needle)?|wfwd|wrn|won|o)(?![a-z\\d])', st('yo', { n: 1 })],
    // cables
    ['s(?:lip|l)\\s*(?:the\\s+)?(?:next\\s+)?(\\d+)\\s*(?:sts?\\s*)?(?:on|to|onto)\\s*(?:a\\s*)?(?:cn|cable\\s*needle)(?:\\s*(?:and|,))?\\s*(?:hold|leave|held)?\\s*(?:it\\s*)?(?:in|at|to|on)\\s*(?:the\\s*)?(front|back)(?:\\s*of\\s*(?:the\\s*)?work)?[\\s,;]*(?:then\\s*)?(k|p)(?:nit|url)?\\s*(\\d+)(?:\\s*sts?)?(?:\\s*from\\s*(?:the\\s*)?(?:left[- ]hand\\s*)?(?:ln|lh|left)?\\s*(?:needle)?)?[\\s,;]*(?:then\\s*|and\\s*)?(k|p)(?:nit|url)?\\s*(\\d+)?\\s*(?:sts?\\s*)?from\\s*(?:the\\s*)?(?:cn|cable\\s*needle)',
      m => ({ t: 'cable', s: 'c' + (+m[1] + +m[4]) + m[2][0], front: m[2] === 'front', a: num(m[1]), b: num(m[4]), fa: m[5], fb: m[3], off: m[6] && num(m[6]) !== num(m[1]) ? num(m[6]) : undefined })],
    ['(\\d+)\\s*\\/\\s*(\\d+)\\s*(?:st\\s*)?([lr])\\s*(p?)\\s*(?:c|t)?(p?)\\b', m => crossNode(+m[1], +m[2], m[3] === 'l', !!(m[4] || m[5]))],
    ['c(?:able)?\\s*(\\d+)\\s*(?:-?st(?:itch)?s?\\s*)?(f|b|front|back|l|r|left|right)\\s*(p?)\\b', m => cableNode(+m[1], /^[fl]/.test(m[2]), !!m[3])],
    ['t(?:w(?:ist)?)?\\s*(\\d+)\\s*(f|b|l|r|front|back|left|right)\\b', m => cableNode(+m[1], /^[fl]/.test(m[2]), true)],
    ['(\\d+)\\s*-?\\s*st(?:itch)?\\s*(left|right|front|back)\\s*cable\\b', m => cableNode(+m[1], /^[fl]/.test(m[2]), false)],
    ['(?:rt|right\\s*twist|tw2r)\\b', () => Object.assign(cableNode(2, false, false), { s: 'rt' })], ['(?:lt|left\\s*twist|tw2l)\\b', () => Object.assign(cableNode(2, true, false), { s: 'lt' })],
    // specials
    ['(?:mb|make\\s+(?:a\\s+)?bobble|bobble|nupp|make\\s+(?:a\\s+)?nupp|bbl)\\b', st('mb')],
    ['drop\\s*(?:(?:the\\s*)?next\\s*)?(\\d+)?\\s*(?:sts?|stitch(?:es)?|yo)\\b(?:\\s*off(?:\\s*(?:the\\s*)?needle)?)?', st('drop', m => ({ n: num(m[1]) || 1 }))],
    // slips
    ['s(?:lip|l)(?![a-z])\\s*(?:the\\s+)?(?:next\\s+|first\\s+)?(\\d+|one|two|three|four)?\\s*(?:sts?\\b\\.?|stitch(?:es)?\\b)?(?!\\s*(?:m\\b|marker|bead))((?:[\\s,]*\\(?(?:purl-?wise|p-?wise|pw|knit-?wise|k-?wise|kw|as if to (?:knit|purl)|wyi[fb]|wyb|wyf|with\\s*(?:the\\s*)?yarn\\s*(?:held\\s*)?(?:in|at|to)\\s*(?:the\\s*)?(?:front|back))\\)?)*)',
      m => ({ t: 'st', s: 'sl', n: num(m[1]) || 1, kwise: /k-?w|knit/.test(m[2] || ''), wyif: /wyi?f|front/.test(m[2] || '') })],
    // plain stitches, with or without a count
    ['(?:k|knit)\\s*(\\d+)?\\s*(?:sts?\\s*)?-?\\s*(?:tbl|b\\s*tbl|through\\s*(?:the\\s*)?back\\s*loops?)\\b', st('ktbl', m => ({ n: num(m[1]) || 1 }))],
    ['(?:p|purl)\\s*(\\d+)?\\s*(?:sts?\\s*)?-?\\s*(?:tbl|through\\s*(?:the\\s*)?back\\s*loops?)\\b', st('ptbl', m => ({ n: num(m[1]) || 1 }))],
    ['k\\s*1?(?:-?b|\\s*-?\\s*below|\\s*in(?:to)?\\s*(?:the\\s*)?st(?:itch)?\\s*below)(?![a-z\\d])', st('k', { n: 1 })],
    ['k(?:nit)?\\s*(?:the\\s+)?(?:next\\s+|first\\s+|last\\s+)?(\\d+)(?![\\d\\/]|\\s*times\\b|\\s*tog)\\s*(?:sts?\\b\\.?|stitch(?:es)?\\b)?', st('k', m => ({ n: num(m[1]) }))],
    ['p(?:url)?\\s*(?:the\\s+)?(?:next\\s+|first\\s+|last\\s+)?(\\d+)(?![\\d\\/]|\\s*times\\b|\\s*tog)\\s*(?:sts?\\b\\.?|stitch(?:es)?\\b)?', st('p', m => ({ n: num(m[1]) }))],
    ['(?:k|knit)\\s+(?:the\\s+)?(?:next\\s+)?(one|two|three|four|five|six|seven|eight|nine|ten|twelve)\\b\\s*(?:sts?\\b\\.?|stitch(?:es)?\\b)?', st('k', m => ({ n: num(m[1]) }))],
    ['(?:p|purl)\\s+(?:the\\s+)?(?:next\\s+)?(one|two|three|four|five|six|seven|eight|nine|ten|twelve)\\b\\s*(?:sts?\\b\\.?|stitch(?:es)?\\b)?', st('p', m => ({ n: num(m[1]) }))],
    ['(?:knit(?:ting)?|ks?)(?![a-z\\d])', m => ({ t: 'st', s: 'k', n: 1, bare: m[0].length > 2 ? 2 : 1 })],
    ['(?:purl(?:ing)?|ps?)(?![a-z\\d])', m => ({ t: 'st', s: 'p', n: 1, bare: m[0].length > 2 ? 2 : 1 })]
  ].map(([src, fn]) => [new RegExp('(?:' + src + ')', 'y'), fn]);

  const LONG_CABLE = STITCH.find(([re]) => /cable\\s\*needle/.test(re.source));

  function decNode(kind, m) {
    const n = Math.max(1, Math.min(num(m[1]) || 2, 40)), tbl = !!m[2];
    if (n === 1) return { t: 'st', s: kind, n: 1 };
    return { t: 'st', s: kind + n + 'tog' + (tbl ? 'tbl' : ''), n: 1 };
  }
  /** C6F, T3B: the knit strand that travels over is the larger half. */
  function cableNode(n, front, purl) {
    n = Math.max(2, Math.min(n, 60));
    const over = Math.ceil(n / 2), under = n - over;
    return {
      t: 'cable', s: (purl ? 't' : 'c') + n + (front ? 'f' : 'b'), front,
      a: front ? over : under, b: front ? under : over,
      fa: front || !purl ? 'k' : 'p', fb: front && purl ? 'p' : 'k'
    };
  }
  /** 2/1 LC, 2/2 RPC: first number travels over the second. */
  function crossNode(over, under, left, purl) {
    over = Math.max(1, Math.min(over, 30)); under = Math.max(1, Math.min(under, 30));
    return {
      t: 'cable', s: over + '/' + under + ' ' + (left ? 'l' : 'r') + (purl ? 'p' : '') + 'c', front: left,
      a: left ? over : under, b: left ? under : over,
      fa: left || !purl ? 'k' : 'p', fb: left && purl ? 'p' : 'k'
    };
  }

  // Words that carry no instruction of their own inside a row.
  const NOISE = new RegExp('(?:and then|and|then|(?:re-?join|re-?attach|join|attach)(?:ing)? (?:the )?(?:new )?yarn|the|a|of|now|loosely|tightly|firmly|carefully|again|also|sts?|stitch(?:es)?|across|this|' +
    'row|round|rnd|next|work(?:ing)?|as follows|on (?:the )?(?:rs|ws|needle)|over|by|in|do not turn|don\'t turn|without turning|' +
    'wrapping (?:the )?yarn (?:twice|\\d+ times)(?: around (?:the )?needle)?|yarn (?:in|to|at) (?:the )?(?:front|back)|wyi[fb]|yib|yif|bring yarn (?:to|in) (?:the )?(?:front|back)|' +
    'do not (?:wrap|cut)[^,;.]*|tw(?:ist)? (?:the )?yarns?[^,;.]*|with (?:rs|ws|right side|wrong side) facing|(?:rs|ws) facing|as set up|' +
    'end(?:ing)?(?: with)?|end last rep(?:eat)?(?: with)?|beg(?:inning)?(?: with)?|start(?:ing)?(?: with)?|decrease (?:row|round)|increase (?:row|round))(?![a-z\\d])', 'y');

  // ----------------------------------------------------------------- targets
  const G = 'y';
  const EDGEWORD = '(?:next\\s+|first\\s+|following\\s+|foll\\s+|the\\s+)*';
  const T_RIGHT = new RegExp('(?:to|until|till)\\s+(?:there\\s+are\\s+|you\\s+have\\s+)?(' + NUM + ')\\s*' + STS + '?\\s*(?:are\\s+|rem\\w*\\s+|left\\s+)?(?:on|in)\\s+(?:the\\s+|your\\s+)?(?:right|rh|r\\.h\\.?)[\\s-]*(?:hand\\s+)?(?:needle|ndl|side)?(?![a-z])', G);
  const T_LAST = new RegExp('(?:to|until|till|up\\s+to)\\s+(?:the\\s+)?(?:last|final)\\s+(?:(' + NUM + ')\\s*)?' + STS + '?(?:\\s*(?:before|of|on)\\s+(?:(?:the|this|each|first|that)\\s+)*(marker|m|rnd|round|row|end|needle)\\b)?', G);
  const T_LASTM = new RegExp('(?:to|until|till)\\s+(?:the\\s+)?last\\s+(?:marker|m)\\b', G);
  const T_BEFORE = new RegExp('(?:to|until|till)\\s+(?:within\\s+)?(' + NUM + ')\\s*' + STS + '?\\s*(?:(?:rem(?:ain(?:ing|s)?)?|left)\\s*)?(?:before|from|of|to|bef)\\s+' + EDGEWORD +
    '(end|marker|m|gap|turn(?:ing)?(?:\\s+(?:gap|point))?|(?:previous(?:ly)?\\s+|last\\s+)?wrapped\\s*(?:st(?:itch)?)?|wrap|(?:last\\s+)?(?:double\\s*st(?:itch)?|ds)|bor|heel|previous turn|last turn)\\b(?:\\s+([a-z]|\\d)(?![a-z\\d]))?(?:\\s+of\\s+(?:the\\s+)?(?:row|round|rnd|needle))?', G);
  const T_REMAIN = new RegExp('(?:to|until|till)\\s+(?:only\\s+)?(' + NUM + ')\\s*' + STS + '?\\s*(?:remain(?:s|ing)?|rem|left)\\b(?:\\s+(?:on|in)\\s+[^,;.()]*)?', G);
  const T_MARK = new RegExp('(?:to|until|till)\\s+' + EDGEWORD + '(?:marker|m)\\b(?:\\s+([a-z]|\\d)(?![a-z\\d]))?', G);
  const T_GAP = new RegExp('(?:to|until|till)\\s+' + EDGEWORD + '(gap|(?:previous\\s+|last\\s+)?turn(?:ing)?(?:\\s+(?:gap|point))?|(?:previous(?:ly)?\\s+|last\\s+)?wrapped\\s*st(?:itch)?|wrap|(?:previous\\s+|last\\s+)?(?:double\\s*st(?:itch)?|ds))\\b', G);
  const T_BOUND = new RegExp('(?:to|until|till)\\s+' + EDGEWORD + '(?:(?:previous(?:ly)?\\s+)?(?:bound|cast|bind)\\s*-?\\s*off\\s*(?:' + STS + ')?|bo\\s+' + STS + '|button\\s?holes?)(?![a-z])', G);
  const T_CENTRE = new RegExp('(?:to|until|till)\\s+(?:(' + NUM + ')\\s*' + STS + '?\\s*before\\s+)?(?:the\\s+)?(?:marked\\s+)?cent(?:re|er)\\s*' + STS, G);
  const T_END = new RegExp('(?:(?:rep(?:eat)?\\s+)?(?:to|until|till)\\s+(?:the\\s+)?(?:end|bor|beg(?:inning)?\\s+of\\s+(?:the\\s+)?(?:rnd|round))\\b(?:\\s+of\\s+(?:the\\s+)?(?:row|round|rnd|needle|heel|flap)\\b)?|(?:all\\s+(?:the\\s+)?way\\s+)?(?:across|around)\\b(?:\\s+(?:(?:the\\s+|all\\s+)?(?:row|round|rnd|sts?|stitches)\\b))?|(?:all|every|each|(?:the\\s+)?rem(?:aining|\\.)?|(?:the\\s+)?rest(?:\\s+of)?)\\s*(?:(?:the\\s+)?(?:sts?\\b\\.?|stitch(?:es)?|row|round|rnd)\\b)?(?:\\s*(?:to end|around|across))?)', G);
  const TIMES = new RegExp('(?:for\\s+)?(?:a\\s+total\\s+of\\s+)?(?:x\\s*(\\d+)(?:\\s*times)?|(' + NUM + ')\\s*(?:x(?![a-z])|(?:(more|additional|further)\\s+)?times?\\b)|(once|twice|thrice)\\b)(?:\\s*(more|again|in\\s+total|total|in\\s+all|altogether))?', G);

  function sticky(re, src, i) { re.lastIndex = i; return re.exec(src); }

  /** "to last 3 sts", "to marker" ... at position i. -> {to:{kind,n,name}, end} or null */
  function target(src, i) {
    while (src[i] === ' ' || src[i] === ',') i++;
    let m;
    if ((m = sticky(/(?:across|around|even|straight)\s+(?=(?:to|until|till)\b)/y, src, i))) i += m[0].length;
    const special = w => /gap|turn/.test(w) ? 'gap' : /wrap/.test(w) ? 'wrap' : /ds|double/.test(w) ? 'ds' : /^(marker|m)$/.test(w) ? 'marker' : 'end';
    if ((m = sticky(T_RIGHT, src, i))) return { to: { kind: 'right', n: num(m[1]) || 0 }, end: i + m[0].length };
    if ((m = sticky(T_LASTM, src, i))) return { to: { kind: 'lastmarker', n: 0 }, end: i + m[0].length };
    if ((m = sticky(T_LAST, src, i))) {
      const n = orOne(m[1]);
      return { to: { kind: /^(marker|m)$/.test(m[2] || '') ? 'marker' : /needle/.test(m[0]) ? 'needle' : 'end', n }, end: i + m[0].length };
    }
    if ((m = sticky(T_BOUND, src, i))) return { to: { kind: 'gap', n: 0 }, end: i + m[0].length };
    if ((m = sticky(T_CENTRE, src, i))) return { to: { kind: 'centre', n: num(m[1]) || 0 }, end: i + m[0].length };
    if ((m = sticky(T_BEFORE, src, i))) return { to: { kind: /needle/.test(m[0]) ? 'needle' : special(m[2]), n: num(m[1]) || 0, name: m[3] || null }, end: i + m[0].length };
    if ((m = sticky(T_REMAIN, src, i))) return { to: { kind: 'end', n: num(m[1]) || 0 }, end: i + m[0].length };
    if ((m = sticky(T_MARK, src, i))) return { to: { kind: 'marker', n: 0, name: m[1] || null }, end: i + m[0].length };
    if ((m = sticky(T_GAP, src, i))) return { to: { kind: special(m[1]), n: 0 }, end: i + m[0].length };
    if ((m = sticky(T_END, src, i))) return { to: { kind: /needle/.test(m[0]) ? 'needle' : 'end', n: 0, open: true }, end: i + m[0].length };
    return null;
  }
  /** "x 4", "3 times", "twice more" -> {times, more, total, end} or null */
  function times(src, i) {
    while (src[i] === ' ' || src[i] === ',') i++;
    const m = sticky(TIMES, src, i);
    if (!m) return null;
    const n = num(m[1] || m[2] || m[4]);
    if (n == null) return null;
    const tail = m[5] || '';
    return { times: n, more: !!m[3] || /more|again/.test(tail), total: /total|all/.test(tail) || !!m[1] || /a\s+total/.test(m[0]), end: i + m[0].length };
  }

  // ------------------------------------------------------------ row grammar
  const EDGE = '(?:(?:neck|armhole|armscye|raglan|front|centre\\s+front|center\\s+front|side|seam|shoulder|sleeve|inside|inner|outside|outer|opening|shaped)\\s+(?:edge|side)s?)';
  const HOLDER = '(?:(?:stitch\\s*|st\\s*)?holders?|(?:a\\s+)?(?:piece\\s+of\\s+)?(?:waste|scrap)\\s*yarn|spare\\s*needle|hold)\\b';
  const NAME = '(?:\\s*(?::|for|named|called|=)?\\s*(?:the\\s+)?((?:(?!\\b(?:to|on|onto|back\\s+(?:to|on)|and|with|for|while|until|as|then|later)\\b)[^,;.:()\\[\\]*]){1,40}))?';
  const TO_NEEDLE = '(?:\\s*(?:back\\s*)?(?:to|on|onto|on\\s+to)\\s+(?:the\\s+)?(?:[a-z\\d.-]+\\s+){0,3}needles?\\b)?';
  const R = {};
  const rx = (name, src) => { R[name] = new RegExp('(?:' + src + ')', G); };
  rx('knits', '(?:k(?:nit)?|work)\\s+(?:(?:all|the|into)\\s+)*k(?:nit(?:ted)?)?s?\\s*(?:sts?\\b|stitches)?[\\s,]*(?:and|&)?\\s*p(?:url)?\\s+(?:(?:all|the)\\s+)*p(?:url(?:ed)?)?s?\\b(?:\\s*(?:sts?\\b|stitches))?(?:\\s+as\\s+(?:they\\s+)?(?:appear|present|face|come|set)[^,;.()]*)?|work\\s+(?:sts|stitches|each st)\\s+as\\s+(?:they|it)[^,;.()]*');
  rx('est', '(?:(?:work(?:ing)?|cont(?:inu(?:e|ing))?\\.?|keep(?:ing)?|rib|knit|patt(?:ern)?)\\s+)*(?:(?:even|straight)\\s+)?(?:(?:in|to|with)\\s+)?(?:(?:the|est(?:ablished|\'d)?\\.?|same|rib|lace|cable|colou?r|set)\\s+)*(?:(?:patt(?:erns?)?\\b\\.?|rib(?:bing)?|sts?)\\s+)?as\\s+(?:previously\\s+)?(?:est(?:ablished|\'?d|ab)?\\b\\.?|(?:now\\s+)?set|before|for\\s+previous\\s+rows?)' +
    '|(?:(?:work(?:ing)?|cont(?:inu(?:e|ing))?\\.?|keep(?:ing)?)\\s+)*(?:in\\s+)?(?:(?:the|est(?:ablished|\'d)?\\.?|same|rib|lace|cable)\\s+)*patt(?:ern)?\\b\\.?|work\\s+(?:even|straight)\\b|rib(?=\\s+(?:to|across|around|until|\\d))|rib(?=\\s*(?:$|[,;.]))|work(?=\\s+(?:to|across|around|until|\\d+\\s*sts?\\b))');
  rx('fabricPre', '(?:(?:work(?:ing)?|cont(?:inu(?:e|ing))?\\.?|knit)\\s+)?(?:(?:the\\s+)?(?:next\\s+)?(\\d+)\\s*sts?\\s+)?(?:in\\s+)?');
  rx('hold', '(?:place|put|slip|sl|leave|transfer|move|set)\\s+(?:the\\s+)?((?:(?:next|first|last|foll(?:owing)?|rem(?:aining)?|these|other|all|rest\\s+of|the|cent(?:re|er)|middle|front)\\s+)*)(' + NUM + ')?\\s*((?:(?!sts?\\b|stitch)[a-z]+\\s+){0,3}?)' + STS + '\\s*(?:\\([^)]*\\)\\s*)?(?:worked\\s+)?(?:aside\\s+)?(?:on|onto|to)\\s+(?:a\\s+|the\\s+|another\\s+|same\\s+)*(?:(?:separate|left|right|new|large|small)\\s+)?' + HOLDER + NAME);
  rx('resume', '(?:return|replace|transfer|slip|sl|put|place|move|bring|take)\\s+(?:the\\s+)?(?:(' + NUM + ')|all|rem(?:aining)?)?\\s*(?:the\\s+)?((?:(?!sts?\\b|stitch)[a-z\\d]+\\s+){0,3}?)' + STS + '\\s*(?:held\\s+|back\\s+)?(?:from|off)\\s+(?:the\\s+|a\\s+)?((?:(?!holder|stitch|waste|scrap|spare|hold)[a-z\\d]+\\s+){0,3}?)' + HOLDER + NAME + TO_NEEDLE);
  rx('resume2', '(?:return|replace|transfer|slip|put|place|move)\\s+(?:the\\s+)?(?:(' + NUM + ')\\s+)?((?:(?!sts?\\b|stitch)[a-z\\d]+\\s+){0,3}?)' + STS + '\\s*(?:back\\s+)?(?:to|on|onto)\\s+(?:the\\s+)?(?:[a-z\\d.-]+\\s+){0,3}(?:needles?|dpns?|circulars?)\\b');
  rx('waste', '(?:(?:with|using)\\s+(?:a\\s+)?(?:piece\\s+of\\s+)?(?:waste|scrap|contrast(?:ing)?|spare)\\s+yarn\\s*,?\\s*(?:k(?:nit)?|work)\\s*(?:the\\s+)?(?:next\\s+)?(\\d+)\\s*' + STS + '?|(?:k(?:nit)?|work)\\s*(?:the\\s+)?(?:next\\s+)?(\\d+)\\s*' + STS + '?\\s*(?:sts\\s+)?(?:with|using|in|onto)\\s+(?:a\\s+)?(?:piece\\s+of\\s+)?(?:waste|scrap|contrast(?:ing)?|spare)\\s+(?:coloured\\s+|colored\\s+|colou?r\\s+)?yarn)' +
    '(?:\\s*[,;.]?\\s*(?:and\\s+|then\\s+)*(?:slip|sl|return|place|put|transfer|move)\\s+(?:(?:these|those|the|them|same|all)\\s*)*(?:\\d+\\s*)?(?:waste\\s+yarn\\s+)?(?:' + STS + ')?\\s*back\\s*(?:on|to|onto|on\\s+to)?\\s*(?:the\\s+)?(?:(?:left|lh|left-hand|hand)\\s*)*(?:needle)?)?(?:\\s*,?\\s*(?:and\\s+|then\\s+)*(k(?:nit)?|work)\\s+(?:across\\s+)?(?:(?:them|these|those|the|same|waste|yarn|\\d+|' + STS + ')\\s*)+(?:again\\b)?)?');
  rx('resume3', 'resume\\s+(?:work(?:ing)?\\s+)?(?:(?:on|with)\\s+)?(?:the\\s+)?(?:(' + NUM + ')\\s+)?(?!in\\b|knitting\\b|round\\b|patt)((?:(?!sts?\\b|stitch)[^,;.:()\\[\\]*\\s]+\\s*){1,3}?)(?:\\s*' + STS + ')?(?=\\s*(?:[,;.)]|$))');
  rx('workheld', '(k(?:nit)?|p(?:url)?|work)\\s*(?:across\\s+)?(?:the\\s+)?(' + NUM + ')?\\s*((?:(?!sts?\\b|stitch)[a-z]+\\s+){0,3}?)' + STS + '?\\s*(?:from|on)\\s+(?:the\\s+|a\\s+)?' + HOLDER + NAME);
  rx('workheld2', '(k(?:nit)?|p(?:url)?|work)\\s*(?:across\\s+)?(?:the\\s+)?(' + NUM + ')?\\s*held\\s+((?:(?!sts?\\b|stitch)[a-z]+\\s+){0,3}?)' + STS);
  rx('across', '(k(?:nit)?|p(?:url)?|work)\\s*(?:across\\s+)?(?:the\\s+|all\\s+)*(' + NUM + ')?\\s*(?:sts?\\s+(?:of|from)\\s+)?(?:the\\s+)?((?:(?:first|second|left|right|other|one|next)\\s+)*(?:sleeve|body|front|back|thumb|yoke|instep|sole|heel|hood|neck|underarm)s?)(?:\\s+' + STS + ')(?!\\s*(?:from|on|off|to)\\b)|(k(?:nit)?|work)\\s*(?!)');
  rx('wraps', '(?:(?:and|while|,)?\\s*(?:pick(?:ing)?\\s*up|work(?:ing)?|hid(?:e|ing)|lift(?:ing)?|knit(?:ting)?|k)\\s+(?:and\\s+(?:knit(?:ting)?|work(?:ing)?|hid(?:e|ing))\\s+)?(?:(?:the|all|any|up|in|each)\\s+)*wraps?\\b[^,;.*()]*|(?:clos|resolv)ing\\s+(?:the\\s+|all\\s+)*gaps?[^,;.*()]*)');
  rx('pickup', '(?:pick(?:ing)?\\s*-?up|puk?)(?![a-z])\\s*(?:(?:and|&|,)\\s*)?(?:(k(?:nit)?|p(?:url)?)(?![a-z])\\s*)?(?:(?:about|approx\\.?|approximately)\\s+)?(' + NUM + ')?\\s*(?:new\\s+|more\\s+)?' + STS + '?((?:\\s*(?:evenly|spaced))*\\s*(?:(?:along|from|across|around|at|in|down|up|on|over|through|into|of|between|under)\\s+(?:[^,;.()\\[\\]*]|\\.(?=[a-z])){1,70})?)');
  rx('tnbo', '(?:work\\s+(?:a\\s+)?|using\\s+(?:a\\s+)?|join\\s+with\\s+(?:a\\s+)?)?(?:three|3)\\s*-?\\s*needles?\\s*-?\\s*(?:bind\\s*-?\\s*off|cast\\s*-?\\s*off|bo)\\b(?:\\s+(?:all|rem(?:aining)?|the|live)\\s*)*(?:' + STS + ')?(?:\\s*(?:with|to)\\s+(?:the\\s+)?(?:[a-z]+\\s+)?(?:sts?\\s+(?:from|on)\\s+)?(?:the\\s+)?' + HOLDER + NAME + ')?|3nbo\\b');
  rx('graft', '(?:graft|kitchener|using\\s+kitchener\\s+st(?:itch)?,?\\s*graft)\\b(?:\\s*st(?:itch)?\\b)?(?:\\s*(?:the|all|rem(?:aining)?|live|toe|sets?\\s+of|two|both)\\b)*(?:\\s*(?:\\d+\\s*)?' + STS + ')?(?:\\s*(?:with|to)\\s+(?:the\\s+)?(?:sts?\\s+(?:from|on)\\s+)?(?:the\\s+)?' + HOLDER + NAME + ')?(?:\\s*(?:together|closed|using|with|tog)\\b[^,;.]*)?');
  rx('bo', '(?:bind(?:ing)?\\s*-?\\s*off|cast(?:ing)?\\s*-?\\s*off|bo)(?![a-z])\\s*(?:(?:the|next|first|last|center|centre|middle|rem(?:aining)?|all|these|both|loosely|knitwise|purlwise|in\\s+patt(?:ern)?)\\s+)*(?:(' + NUM + ')(?!\\s*(?:times|needle))\\s*|(?:all|rem(?:aining)?)\\b\\s*)?(?:(?:the|rem(?:aining)?|center|centre|underarm|shoulder|neck)\\s+)*(?:' + STS + ')?(?:\\s*(?:for|at)\\s+(?:the\\s+)?(?:back\\s+|front\\s+|centre\\s+|center\\s+)*(?:neck|armhole|underarm|shoulder|buttonhole|thumb|opening)s?\\b(?:\\s+edge)?|\\s*(?:on|at)\\s+(?:each|both)\\s+(?:sides?|shoulders?))?((?:\\s*,?\\s*(?:in|as)\\s+(?:(?:the|est(?:ablished)?\\.?|k\\d+\\s*,?\\s*p\\d+)\\s+)*(?:patt(?:ern)?\\b\\.?|rib(?:bing)?|established|they appear|set|purl|knit)|\\s*,?\\s*(?:very\\s+)?(?:loosely|knit-?wise|purl-?wise|k-?wise|p-?wise|kw|pw|firmly|in\\s+k\\b|in\\s+p\\b)|\\s*(?:using|with)\\s+(?!(?:yarn\\s+)?(?!a\\s+[a-z])[a-z]\\b)[^,;.()]*(?:bind|cast|method|off)[^,;.()]*)*)');
  rx('co', '(?:(?:using|with)\\s+(?:the\\s+)?[a-z -]{3,40}(?:method|cast\\s*-?on|loop)s?\\s*,?\\s*)?(?:cast\\s*-?\\s*on|co)(?![a-z])\\s*(?:loosely\\s+)?(?:an?\\s+additional\\s+|another\\s+)?(' + NUM + ')\\s*(?:new\\s+|more\\s+|additional\\s+|extra\\s+|underarm\\s+)*(?:' + STS + ')?(?:\\s*(?:using|with|by|over)\\s+(?:the\\s+|a\\s+)?(?:[a-z-]+\\s+){0,3}(?:methods?|loops?|cast\\s*-?on|gap|bound\\s*-?off\\s*sts?))?(?:\\s*(?:at|for|under|across|over)\\s+(?:the\\s+)?(?:underarm|gap|thumb|end|armhole|sleeve)[^,;.()]*)?');
  rx('pm', '(?:pm|place\\s+(?:an?\\s+|the\\s+)?(?:(?:stitch|unique|new|bor|removable|second|third|another|side|end-of-round|contrasting|coloured|colored)\\s+)*(?:marker|m))(?![a-z\\d])(?:\\s+([a-z]|\\d)(?=\\s*(?:[,;.)\\]*]|$)))?(?:\\s+(?:(?:for|to\\s+(?:mark|indicate|denote)|at|as|here)\\b)[^,;.()*]*)?');
  rx('sm', '(?:slm|sm|sl\\s*(?:m|marker)|slip\\s+(?:the\\s+)?(?:next\\s+)?(?:markers?|m))(?![a-z\\d])(?:\\s+([a-z]|\\d)(?=\\s*(?:[,;.)\\]*]|$)))?');
  rx('rm', '(?:rm|remov(?:e|ing)\\s+(?:the\\s+|all\\s+|any\\s+)*(?:[a-z-]+\\s+)?(?:markers?|m))(?![a-z\\d])(?:\\s+as\\s+you\\s+(?:go|come[^,;.]*))?');
  rx('wt', 'w\\s*(?:&|\\+|and|\\/|n)?\\s*t(?![a-z\\d])|wrap\\s*(?:the\\s+)?(?:next\\s*(?:st(?:itch)?)?\\s*)?(?:&|and|,|\\+)?\\s*(?:then\\s+)?turn\\b');
  rx('ds', '(?:make\\s+(?:an?\\s+)?(?:double\\s*st(?:itch)?|ds)|mds|ds|gsr|work\\s+(?:a\\s+)?(?:double\\s*st(?:itch)?|ds))(?![a-z\\d])');
  rx('turnhold', 'turn(?:\\s+work)?\\s*,?\\s*(?:and\\s+|then\\s+)*(?:(?:leav(?:e|ing)|plac(?:e|ing)|put(?:ting)?|slip(?:ping)?)\\s+(?:the\\s+)?(?:(?:rem(?:aining|\\.)?|other|rest\\s+of|last|the)\\s+)*(' + NUM + ')?\\s*' + STS + '\\s*(?:on|onto|to)\\s+(?:a\\s+|the\\s+|another\\s+)?' + HOLDER + NAME + '|(?:work(?:ing)?|complet(?:e|ing)|cont(?:inu(?:e|ing))?|finish(?:ing)?)\\s+(?:(?:on|over)\\s+)?(?:this|these|first|the\\s+first|each)\\b[^,;.()]*\\b(?:only|first|side|sts|separately))');
  rx('ball2', '(?:join|attach)(?:ing)?\\s+(?:in\\s+)?(?:an?\\s+)?(?:second|2nd|another|separate)\\s+ball(?:\\s+of\\s+(?:yarn|wool))?(?:\\s+(?:to|at|for)\\s+(?:the\\s+)?(?:(?:rem(?:aining)?|next|other|second|2nd|left|right|neck)\\s+)+(?:' + STS + '|shoulder|side|half|edge|front))?');
  rx('dyo', '\\(?(?:(?:working|purling|knitting|work|and)\\s+)*[([]?\\s*(?:k\\s*1\\s*,?\\s*(?:and\\s+)?p\\s*1|p\\s*1\\s*,?\\s*(?:and\\s+)?k\\s*1)\\s*[)\\]]?\\s*(?:in|into)\\s+(?:(?:each|every|the|both|all)\\s+)*(?:loops?\\s+of\\s+(?:each|the)\\s+)?(?:double\\s+(?:yo|yarn\\s*-?\\s*over)|yo\\s*2|dyo)s?\\b[^,;.()]*\\)?');
  rx('chart', '(?:(?:work(?:ing)?|cont(?:inu(?:e|ing))?|foll(?:ow(?:ing)?)?|knit|k)\\s+)*(?:(?:from|in|with)\\s+)?(?:(?:the\\s+)?(?:next\\s+)?(?:row|rnd|round)\\s*(\\d+)?\\s+(?:of|from)\\s+)?(?:the\\s+)?chart\\b(?:\\s+(?!row|rnd|round|over|across|to\\b|for\\b|once|twice|patt)([a-z0-9]{1,12})(?![a-z0-9]))?(?:\\s*,?\\s*(?:row|rnd|round)\\s*(\\d+))?(?:\\s*patt(?:ern)?)?');
  rx('needleN', '(?:on\\s+)?(?:the\\s+)?(?:(?:needle|ndl|n)\\s*\\.?\\s*#?\\s*([1-5])(?![\\d.]|\\s*(?:mm|cm))|(1st|2nd|3rd|4th|5th|first|second|third|fourth|fifth)\\s+(?:needle|ndl))\\s*[:,-]?');
  rx('turn', 'turn(?:\\s+(?:the\\s+)?work\\b)?(?![a-z\\d])(?:\\s*,?\\s*leaving\\s+[^,;.()]*)?');
  rx('stay', '(?:do\\s+not|don\'t|dont|without)\\s+turn(?:ing)?\\b(?:\\s+(?:the\\s+)?(?:work|needles?)\\b)?');
  rx('slide', '(?:slide|push|slip)\\s+(?:(?:the|all|these|your|\\d+)\\s+)*(?:' + STS + '|work\\b|them\\b|cord\\b)\\s*(?:back\\s+)?(?:along\\s+)?(?:to|onto)\\s+(?:the\\s+)?(?:other|opposite|right(?:-?\\s*hand)?|beginning|start|front|far)(?:\\s+(?:end|side|tip|point|edge)\\b)?(?:\\s+of\\s+(?:the\\s+|your\\s+)?(?:[a-z-]+\\s+)?(?:needles?|dpns?|dpn|row)\\b)?');
  rx('evenly3', '(inc|dec)(?:reas)?(?:e|ing)?\\s+(?:evenly\\s+)?(?:(?:across|over|in|on|along)\\s+(?:(?:the|this|next|these)\\s+)*(?:row|round|rnd|sts|stitches)\\s+)?(?:evenly\\s+)?to\\s+(\\d+)\\s*' + STS + '(?:\\s*evenly\\b)?(?:\\s+(?:spaced|across|around|over|along|on|in)\\b[^,;.()\\[]*)?');
  rx('evenly', '(inc|dec)(?:reas)?(?:e|ing)?\\s*(' + NUM + ')\\s*(?:' + STS + ')?\\s*(?:evenly|spaced)(?:\\s+(?:spaced|across|around|over|along|on|in)\\b[^,;.()\\[]*)?');
  rx('evenly2', 'evenly\\s+(inc|dec)(?:reas)?(?:e|ing)?\\s*(' + NUM + ')\\s*(?:' + STS + ')?(?:\\s+(?:across|around|over)\\b[^,;.()\\[]*)?');
  rx('ends', '(inc|dec)(?:reas)?(?:e|ing)?\\s*(' + NUM + ')?\\s*(?:' + STS + ')?\\s*(?:(?:at|on)\\s+)?(?:the\\s+)?(each end|both ends|each side|both sides|each edge|' + EDGE + '|beg(?:inning)?\\b|start\\b|end\\b)(?:\\s+of\\s+(?:the\\s+|this\\s+)?(?:row|rnd|round))?');
  rx('inc1', '(inc|dec)(?:rease)?(?![a-z])\\s*(\\d+)?\\s*(?:' + STS + ')?(?:\\s*in(?:to)?\\s+(?:the\\s+)?(next|first|last|each|every|foll(?:owing)?)\\s*' + STS + '?)?');
  rx('repstar', '[\\s,;.:]*(?:and\\s+|then\\s+)?rep(?:eat)?(?:ing)?\\b\\.?\\s*(?:(?:the\\s+)?instructions\\s+)?(?:from|between|betw?\\.?|btw)?\\s*(?:the\\s+)?(?:\\*+\\s*(?:(?:to|and|-)\\s*\\*+\\s*)?s?\\b)?');
  rx('inst', NEXT1);
  rx('eachst', '\\s*(?:(?:in|into|of)\\s+)?(?=(?:the\\s+)?(?:each|every)\\s+st|(?:in|into|of)\\b)(?:in\\s+|into\\s+|of\\s+)?(?:(?:the\\s+)?(each|every)(?:\\s+of)?(?:\\s+the)?(?:\\s+next\\s+(\\d+))?|(?:the\\s+)?next\\s+(\\d+)|(?:the\\s+)?(?:next|same|following|foll|first|last|that))\\s*' + STS + '?(?:\\s*(?:to\\s+end|across|around)(?:\\s+of\\s+(?:row|rnd|round))?)?');
  const REPSTAR_BEFORE = /(?:[\s,;.:]*(?:\b(?:and|then)\s+)?\brep(?:eat)?(?:ing)?\b\.?\s*(?:(?:the\s+)?instructions\s+)?(?:from|between|betw?\.?|btw)?\s*(?:the\s+)?)$/;
  const ASSERT_PAREN = new RegExp('^\\s*=?\\s*(?:total\\s*:?\\s*)?(\\d+)\\s*(sts?\\.?|stitch(?:es)?)?\\s*((?:total|in total|rem(?:ain(?:ing|s)?)?|left|on (?:the )?needles?|now on[^)]*|st count|count)\\s*)*(?:[,;:-].*)?$');
  const ASSERT_TAIL = new RegExp('(?:[-=;:,.]|\\bto\\s+(?=\\d+\\s*sts?\\s*(?:total|in total))|\\(|\\[)\\s*(\\d+)\\s*(?:sts?|stitch(?:es)?)\\b\\.?(?:\\s+(?:remain(?:ing|s)?|rem|left|total|in total|now|on (?:the )?needles?|(?:(?:on|at|for)\\s+)?(?:each|both)\\s+(?:sides?|shoulders?|fronts?)(?:\\s+of\\s+(?:the\\s+)?neck)?))*\\s*[.;)\\]]?\\s*$');

  // ---------------------------------------------------------------- compile
  const MAX_DIAGS = 300, MAX_DEPTH = 24;

  function compile(text) {
    const prog = {
      title: '', gauge: { sts: 20, rows: 28 }, needles: '', yarns: [], pieces: [], seams: [], notes: '', diagnostics: []
    };
    try {
      new Compiler(prog, String(text == null ? '' : text)).run();
    } catch (e) {
      // The parser is written not to throw; this is the promise, not the plan.
      prog.diagnostics.push({ level: 'error', line: 1, col: 1, len: 1, message: 'This pattern could not be read completely (' + (e && e.message || e) + ').' });
    }
    if (!prog.yarns.length) prog.yarns.push({ id: 'A', name: 'Yarn A', color: PALETTE[0] });
    return prog;
  }

  const HEADER = /^\s*(?:(?:yarns?|colou?rs?)\b[^:=]{0,12}|mc|cc\d?|[a-h]|piece|section|part|seam|sew|join seam|title|name|pattern(?: name)?|needles?(?: size)?|hooks?|notes?|designer|by|sizes?|materials|finished (?:size|measurements)|measurements|abbreviations|difficulty|level|skill level|notions|yardage|techniques?|stitch guide|description)\s*[:=]|^\s*(?:gauge|tension)\b/i;

  const SIZE_ITEM = /\d+(?:\.\d+)?(?:\s*[\u00bc-\u00be]|[ -][1-7]\/[2-8](?!\d))?(?:\s*-\s*\d+)?|--?|\bno\b/g;
  const SIZES = (() => {
    const one = '(?:\\d+(?:\\.\\d+)?(?:\\s*[\\u00bc-\\u00be]|[ -][1-7]\\/[2-8](?!\\d))?|-{1,2}|no)', item = '(?:' + one + '(?:\\s*-\\s*\\d+)?)';
    return new RegExp('(^|[^\\d./])(' + one + ')((?:\\s*[([{]\\s*' + item + '(?:\\s*[,:;/]\\s*' + item + ')*\\s*[)\\]}])+)', 'gi');
  })();
  const CHART_HEAD = /^\s*chart(?:\s+([a-z0-9]{1,12}))?\s*(?:\([^)]*\)\s*)?:\s*(.*)$/i;
  const CHART_KEY = {
    k: 'k', '|': 'k', '\u25a1': 'k', _: 'k', p: 'p', '-': 'p', '.': 'p', '\u2022': 'p', o: 'yo', '/': 'k2tog', '\\': 'ssk', '^': 's2kp', 'v': 'sl', m: 'm1', t: 'ktbl', b: 'mb', x: 'none', '#': 'none'
  };
  const CHART_WORD = [[/^(?:k(?:nit)?\b(?!\s*\d*\s*(?:tog|tbl)|\d))/, 'k'], [/^p(?:url)?\b(?!\s*\d*\s*tog|\d)/, 'p'], [/^(?:yo|yarn\s*over)/, 'yo'], [/^k\s*2\s*tog/, 'k2tog'], [/^k\s*3\s*tog/, 'k3tog'], [/^(?:ssk|skp|skpo|sl\s*1,?\s*k\s*1)/, 'ssk'],
    [/^(?:s2kp|cdd|cent)/, 's2kp'], [/^(?:sk2p|sssk)/, 'sssk'], [/^p\s*2\s*tog/, 'p2tog'], [/^sl/, 'sl'], [/^m\s*1\s*l/, 'm1l'], [/^m\s*1\s*r/, 'm1r'], [/^(?:m\s*1|make)/, 'm1'], [/^k\s*1?\s*tbl|twist/, 'ktbl'], [/^(?:mb|bobble)/, 'mb'], [/^(?:no\s+st|nothing|blank|ignore)/, 'none']];

  /*
   * Words that tell the hands what to do, not the fabric: needles, care, markers
   * slipped in passing. They are blanked out (same length, so columns hold)
   * before a line is read; the text shown to the reader keeps them.
   */
  const TIDY = [
    [/(?:\b(?:change|changing|switch|switching|swap|swapping)\s+(?:back\s+)?to|\b(?:and\s+)?(?:using|with|on|onto|over)|\band)\s+(?:(?:an?|the|your|two|three|four|five|set|pair|of|or|size|sizes|us|uk|no\b\.?|smaller|larger|bigger|main|straight|circular|long|longer|short|shorter|double|pointed|mm|cms?|inch|ins?|\d[\d\/.]*|"|\u00bd|[-,])\s*|\(\s*(?:us|uk|size|[\d.])[^)]*\)\s*)*(?:needles?|dpns?|dpn's|circulars?|circs?|ndls?)\b(?!\s*#?\d)(?:\s*,?\s*and\b(?=\s*(?:,|beg|work|cont|k\b|knit|p\b|purl)))?/g, 'needles'],
    [/,?\s*\b(?:being|taking|be|take)\s+(?:very\s+)?care(?:ful)?\b[^,;.:(]*/g],
    [/,?\s*\b(?:making|make)\s+sure\b[^,;.]*/g],
    [/,?\s*\bleaving\s+(?:an?\s+)?(?:(?:long|\d[\d\s\/."]*(?:cms?|ins?|inch(?:es)?|")?)\s+)*(?:yarn\s+)?(?:tails?|ends?|lengths?)\b[^,;.]*/g],
    [/,?\s*\b(?:slipping|passing|moving)\s+(?:the\s+|all\s+)*markers?\b[^,;.()]*/g],
    [/\b(?:slip|move|pass)\s+(?:the\s+|all\s+)?markers\s+as\s+(?:you|they)\b[^,;.()]*/g],
    [/,?\s*\b(?:(?:with|keep(?:ing)?|hold(?:ing)?|bring(?:ing)?|mov(?:e|ing)|tak(?:e|ing))\s+)?both\s+(?:yarns?|strands?|colou?rs?)\s+(?:held\s+)?(?:in|to|at)\s+(?:the\s+)?(?:front|back)\b[^,;.*]*/g],
    [/,?\s*\b(?:always\s+)?(?:taking|bringing|picking\s+up|passing|crossing|twisting|carrying|stranding)\s+(?:(?:each|the|every|a)\s+)*(?:(?:new|next|working|other|unused)\s+)*(?:strands?|yarns?|colou?rs?)\b[^,;.*]*/g],
    [/,?\s*\balways\s+bring\w*[^,;.]*/g], [/\bbring(?:ing)?\s+both\s+(?:yarns?|strands?)[^,;.*]*/g],
    [/\bprovisional(?:ly)?\s+(?=cast|co\b)/g],
    [/\brotate\s+(?:the\s+)?(?:work|piece)\b(?:\s+(?:90|by|degrees|clockwise|counter-?clockwise|to\s+the\s+(?:right|left)|\d+))*\s*(?:,|and\b)*/g],
    [/\b(?:work(?:ing)?|knit(?:ting)?|shape|shaping)\s+(?:both|each)\s+(?:sides?|shoulders?|fronts?)\s*(?:of\s+(?:the\s+)?neck\s*)?(?:at\s+(?:the\s+same\s+time|once)|separately(?=[^.;:]*\bseparate\s+ball)|simultaneously)(?:\s*,?\s*(?:with|using)\s+(?:a\s+)?separate\s+balls?(?:\s+of\s+(?:yarn|wool))?)?\s*,?/g, 'both'],
    [/\b(?:with|using)\s+(?:a\s+)?separate\s+balls?\s+of\s+(?:yarn|wool)\b/g], [/\bthroughout\b/g], [/\bas\s+(?:folls?|follows)\b/g],
    [/,?\s*\bor\s+(?:until\s+(?:you|nearly|desired|required|it)\b[^,;.]*|(?:to\s+|until\s+)?(?:the\s+)?(?:desired|required)\s+length[^,;.]*|size\s+(?:needed|required)[^,;.)]*)/g]
  ];
  function tidy(low) {
    for (const [re, kind] of TIDY) {
      low = low.replace(re, (m, ...a) => {
        const off = a[a.length - 2];
        if (kind === 'needles') {
          if (/\bcable\s*$/.test(low.slice(0, off)) || /^and\b/.test(m) && !/\d|dpn|circ|needles/.test(m)) return m;
          // "place 30 sts back on the needle" is a move, not a remark
          const lead = low.slice(0, off).split(/[.;:,]/).pop();
          // "k to last st on needle" is a place, not a tool
          if (/^on\b/.test(m) && /\b(?:to|until|till)\s+(?:the\s+)?(?:last|final)\s+(?:[a-z\d]+\s+)?(?:sts?|stitch(?:es)?)\s*$/.test(lead)) return m;
          if (/^(?:on|onto)/.test(m) && /\b(?:place|put|return|transfer|slip|sl|move|replace|bring|rejoin|leave)\b/.test(lead)) return m;
        }
        return blank(m);
      });
    }
    return low;
  }
  /** What a row edge is called -> beg, end, both, or a named edge the machine finds. */
  function whereOf(w) {
    if (/each\s+(?:neck|front|inside|inner)|(?:neck|front|inside|inner|opening)\s*(?:edge|side)|centre\s+front|center\s+front/.test(w)) return 'neck';
    if (/armhole|armscye|raglan|seam|shoulder|sleeve|side\s*edge|side\s+side|outer|outside|shaped/.test(w)) return 'armhole';
    return /each|both|either/.test(w) ? 'both' : /end/.test(w) ? 'end' : 'beg';
  }
  // Sentences that look like work but only explain, advise or finish off.
  const DOING = /\b(?:cross|wrap|halve|skip|unravel|twist|double|swap|lift|knit(?:ting)?|purl(?:ing)?|k\d+|p\d+|k|p|work(?:ing)?|dec\w*|inc\w*|cast|bind|bo|co|pick|rep(?:eat)?|slip|sl|graft|turn|divide|join|place|put|leave|hold|complete|cont(?:inue)?|shape|shaping|revers\w+|chart|resume|return|drop|rib|follow|make)\b/;
  const EXPLAINS = /^\s*(?:this|these|it|there|note|you|your|if|the\s+(?:pattern|pieces?|chart|first|second|last|stitch|sts|markers?|beginning|instructions|yarn|main|body|hat|sock|size|next)|all\s+(?:sizes|pieces|seams)|every|each|when\s+you|to\s+fit|sizes?|sample|shown|optional(?:ly)?|for\s+an?\s+(?:longer|shorter|larger|smaller|bigger|wider|different))\b/;
  const FINISHING = /^\s*(?:and\s+|then\s+)*(?:weave|fasten|block\b|finish|secure|enjoy|stuff|wash|steam|press\b|sew|seam|embroider|cut\b|trim|tie\b|knot\b|fringe|turn\s+(?:the\s+)?(?:work\s+)?(?:right|inside)|do\s+not|don't|dont|see\b|check|try\b|change|switch|pull\s+(?:tight|snug)|leaving|attach\s+(?:the\s+)?(?:buttons?|pom|tassel|zip|fringe|ribbon)|make\s+(?:a\s+|an\s+|one\s+|the\s+|\d+\s+)?(?:pom|tassel|fringe|twisted|buttonhole\s+loop)|divide\s*(?:$|\()|divide\s+(?:the\s+)?(?:sts?|stitches|evenly|onto|over|on|between|among)|distribut\w+|arrang\w+|measure|count|with\s+(?:rs|ws|right|wrong)|using|(?:pass|move|slide|slip)\s+(?:all\s+|the\s+)*(?:sts?|stitches|work)\b[^.;]*\bneedle|double\s+check|twist(?:ing)?\s+(?:the\s+)?yarn|with\s+(?:a|the)\s+(?:tapestry|yarn|darning)|worked\b|weigh|repeat\s+for\s+(?:the\s+)?(?:fringe|other\s+end)|lay\b|fold\b(?!.*\b(?:knit|k\d|sts?|loops?)\b)|remove\s+(?:the\s+)?markers?|once\s+more|rest\b|buy|gather\b)/;

  class Compiler {
    constructor(prog, text) {
      this.prog = prog;
      this.raw = normalise(text.slice(0, 2000000).replace(/\r\n?/g, '\n')).split('\n');
      this.piece = null;            // piece being filled
      this.block = null;            // numbered rows not yet put in order
      this.named = new Map();       // "dec round" -> def
      this.rowDefs = new Map();     // number -> def, for "repeat rows 1-8"
      this.lastDef = null;          // sentences after a row may still belong to it
      this.heading = '';
      this.comments = [];          // line numbers of # comments
      this.declared = false;        // did the header name the yarns?
      this.charts = new Map();      // name -> {rows:[{num, cells}]}
      this.section = null;          // "Sleeves (make 2)" whose steps may have to be knitted twice
      this.together = null;         // steps that "at the same time" joins to the next ones
    }
    diag(level, at, len, message, hint) {
      const ds = this.prog.diagnostics;
      if (ds.length >= MAX_DIAGS) return;
      const d = { level, line: at.line, col: at.col, len: Math.max(1, len | 0), message };
      if (hint) d.hint = hint;
      ds.push(d);
      if (ds.length === MAX_DIAGS) ds.push({ level: 'warning', line: at.line, col: 1, len: 1, message: 'There are more problems than are listed here.' });
    }

    // ---- lines
    run() {
      const lines = this.raw;
      this.findSizes(lines);
      // Yarns first: "k3 A" can only be read when A is known.
      for (let i = 0; i < lines.length; i++) this.yarnHeader(lines[i], i + 1);
      let logical = null;
      const flush = () => { if (logical) { this.logical(logical); logical = null; } };
      for (let i = 0; i < lines.length; i++) {
        let s = lines[i];
        if (/^\s*(?:\/\/|#(?![0-9a-f]{6}\b))/i.test(s)) { flush(); this.comments.push(i + 1); continue; }
        // markdown and list furniture from pasted or generated text
        s = s.replace(/^(\s*)([>\u25a0-]|[-*]\s(?=\s*(?:\*\*|row|round|rnd|cast|r\d)))+/i, blank).replace(/\*\*([^*]*[a-z][^*]*:?)\*\*/gi, m => /\brep|^\*\*\s*(?:to|and|until)\s*\*\*$/i.test(m) ? m : '  ' + m.slice(2, -2) + '  ').replace(/(\D[)\]]|^|[^\d\s\u00bc-\u00be)\]])(\s*)"/g, '$1$2 ').replace(/`/g, ' ');
        if (!s.trim()) { flush(); continue; }
        const ch = CHART_HEAD.exec(s);
        if (ch && this.chartLines(lines, i, ch) > i) { flush(); i = this.chartLines(lines, i, ch, true); continue; }
        if (HEADER.test(s)) flush();
        if (this.header(s, i + 1)) continue;
        s = this.sizeLists(s, i + 1);
        const low = s.toLowerCase();
        const starts = this.startsStatement(low);
        const open = logical && !/(?:[.!]|\d\s*(?:sts?|stitches)|\(\s*\d+\s*(?:sts?|stitches)?\s*\))\s*$/.test(logical.low);
        // a wrapped line goes on in lower case, or after a comma; "Stuff firmly" does not
        const goesOn = /^\s*[a-z*([\d]/.test(s) || (logical && /(?:[,;*([-]|\b(?:to|from|and|then|rep|with|last|next|the|in|of))\s*$/.test(logical.low) && /^\s*[a-z]/.test(low));
        if (logical && open && !starts && goesOn) {
          logical.segs.push({ at: logical.low.length + 1, line: i + 1, col: 1 });
          logical.text += ' ' + s; logical.low += ' ' + low;
        } else {
          flush();
          logical = { text: s, low, segs: [{ at: 0, line: i + 1, col: 1 }] };
        }
        if (logical.low.length > 60000) flush();
      }
      flush();
      this.flushBlock();
      this.finish();
    }
    at(L, i) {
      let k = L.segs.length - 1;
      while (k > 0 && L.segs[k].at > i) k--;
      return { line: L.segs[k].line, col: L.segs[k].col + i - L.segs[k].at };
    }
    startsStatement(low) {
      const star = /^\s*\*+\s*(?=[a-z\d])/.exec(low);
      if (star && (this.matchHeader(low, star[0].length) || this.ownStatement(low, star[0].length))) return true;
      return this.matchHeader(low, 0) !== null ||
        /^\s*(?:(?:st\s*st|stst|garter|moss|seed|rib|k|p)(?:\b|(?=\d))[^,;*(]{0,24}?\d+\s*(?:rows?|rounds?|rnds?)\b|with\b|complete\b|leave\b|shape\b|cast|co\b|join|bind|bo\b|repeat|rep\b(?!\s+from)|work\b|knit\b|purl\b|break|cut|place|return|graft|with\b|using\b|continue|cont\b|pick|sew|seam|turn\b|next\b|dec|inc|three|3-needle|i-?cord|slip|resume|change|switch|fasten|weave|set|for\b|now\b|note)/.test(low) ||
        /^[^a-z]*[a-z][a-z '&-]{1,40}:\s*$/.test(low);
    }
    /**
     * "Sizes: S (M, L)" names the sizes; "size: 2" or "size: M" picks one. Without a
     * pick the first is used. Names win over positions, so "size: 36" finds 34 (36, 38).
     */
    findSizes(lines) {
      const S = this.size = { at: 0, names: [], pick: null, line: 0, said: false };
      for (let i = 0; i < lines.length; i++) {
        const m = /^\s*(?:finished\s+)?sizes?\s*[:=]\s*(.+?)[\s.]*$/i.exec(lines[i]) || /^\s*sizes\s+((?:(?:[2-6]?x*[sml]|\d+(?:-\d+)?|small|medium|large)\s*[,;()[\]\/ ]*){2,})$/i.exec(lines[i]);
        if (!m) continue;
        const v = m[1], cut = /[([{]/.test(v) ? /\s*[,;:()[\]{}]+\s*/ : /\s*[,;\/]+\s*/;
        const names = v.split(cut).map(x => x.trim()).filter(x => x && !/^(?:years?|yrs?|months?|mths?|cms?|ins?|inches|")$/i.test(x));
        if (names.length > 1 && !/^[^()]*\(\s*[\d.\s-]+\s*(?:cm|in|inch|inches|")?\s*\)$/i.test(v)) { if (!S.names.length) S.names = names; } else if (S.pick == null) { S.pick = names[0] || null; S.line = i + 1; }
      }
      if (S.pick == null) return;
      const key = w => { const x = w.toLowerCase().replace(/[^a-z0-9.]/g, ''); return { xsmall: 'xs', extrasmall: 'xs', small: 's', medium: 'm', med: 'm', large: 'l', xlarge: 'xl', extralarge: 'xl' }[x] || x; };
      const k = S.names.findIndex(x => key(x) === key(S.pick)), n = /^\d+$/.test(S.pick) ? +S.pick : 0;
      if (k >= 0) S.at = k; else if (n >= 1 && n <= (S.names.length || 30)) S.at = n - 1; else if (S.names.length) {
        this.diag('warning', { line: S.line, col: 1 }, lines[S.line - 1].length, 'There is no size "' + S.pick + '" in this pattern, so the first size is used.', 'Sizes: ' + S.names.join(', ') + '.');
      }
    }
    /** "88 (96, 104) sts": keep the number for the chosen size and say so once. */
    sizeLists(s, line) {
      const S = this.size;
      // "(70, 77, 84 sts)": one count for every size; without sizes it is no count to check
      s = s.replace(/([(\[])(\s*)(\d+(?:\s*[,:;\/]\s*\d+)+)(\s*(?:sts?|stitch(?:es)?)\b[^()[\]]*)([)\]])/gi, (m, o, sp, l, rest, c) => {
        const all = l.split(/\D+/), known = S.names.length || (this.prog.sizes && this.prog.sizes.count); if (known !== all.length) return blank(m);
        const v = all[Math.min(S.at, all.length - 1)]; return o + sp + v + blank(l.slice(v.length)) + rest + c;
      });
      return s.replace(SIZES, (m, before, n, lists, off) => {
        if (!/^\d/.test(n) && /\w/.test(before)) return m;
        const all = [n].concat(lists.match(SIZE_ITEM)), last = s.slice(off + m.length);
        if (all.length === 2 && !/^\s*(?:sts?\b|stitches|times|rows?\b|rounds?\b|rnds?\b|cm|in\b|inch|"|more)/i.test(last)) return m;
        if (!S.said) {
          S.said = true;
          this.prog.sizes = { names: S.names, index: S.at, count: Math.max(S.names.length, all.length) };
          const name = S.names[S.at];
          this.diag('info', { line, col: off + before.length + 1 }, m.length - before.length, 'This pattern is written for several sizes' + (S.names.length > 1 ? ' (' + S.names.join(', ') + ')' : '') + '. ' +
            (S.at ? 'Size ' + (S.at + 1) + (name && !/^\d$/.test(name) ? ', ' + name + ',' : '') + ' is used.' : 'The first size' + (name ? ', ' + name + ',' : '') + ' is used.'), 'Write "size: 2" at the top to knit the second number in each bracket.');
        }
        if (S.pick && !S.names.length && !/^\d+$/.test(S.pick) && !S.lost) {
          S.lost = true;
          this.diag('warning', { line, col: off + before.length + 1 }, m.length - before.length, 'The pattern does not say which number belongs to size "' + S.pick + '", so the first one is used.', 'Name the sizes, for example "sizes: S (M, L)", or give the position: "size: 2".');
        }
        if (S.at >= all.length) this.diag('warning', { line, col: off + before.length + 1 }, m.length - before.length, 'This bracket has only ' + all.length + ' sizes, so its last number is used for size ' + (S.at + 1) + '.');
        let pick = all[Math.min(S.at, all.length - 1)];
        if (/^(?:-+|no)$/i.test(pick)) pick = '0';
        return before + pick + blank(m.slice(before.length + pick.length));
      });
    }

    // ---- charts
    /**
     * A chart as text: "chart A:" and rows of symbols, the first row at the bottom
     * as in print. Returns the index of its last line, or the start when the lines
     * under the heading are not a chart. Symbols show the right side of the work.
     */
    chartLines(lines, from, head, keep) {
      const name = (head[1] || 'chart').toLowerCase(), rows = [], legend = {};
      let end = from, unknown = 0;
      const letters = new Set(this.prog.yarns.map(y => y.id).filter(x => x.length === 1));
      let shape = null;                                         // how the rows are numbered: in front, behind or not at all
      const take = (s, line, col) => {
        if (/^\s*(?:co|bo|k|p)\s*\d+\b/i.test(s)) return false;  // "CO 14" under a chart is the pattern going on
        const m = /^\s*(?:(?:row|rnd|round|r)?\s*(\d{1,3})(?:\s*(rs|ws)\b)?(?:[:.)]|\s+[:)])?\s+)?(\S.*?)\s*$/i.exec(s);
        if (!m) return false;
        let body = m[3], num2 = m[1] ? +m[1] : null;
        const tail = /\s+:?\s*(\d{1,3})\s*$/.exec(body);
        if (tail && num2 == null) { num2 = +tail[1]; body = body.slice(0, tail.index); }
        const cells = /\s/.test(body) ? body.split(/\s+/) : body.split('');
        const read = [];
        for (const c of cells) {
          const y = letters.has(c) || (/^[A-H]$/.test(c) && !legend[c]);
          const known = legend[c] || (y ? { yarn: c } : CHART_KEY[c.toLowerCase()] ? { s: CHART_KEY[c.toLowerCase()] } : null);
          if (!known) return null;
          read.push(known);
        }
        if (!read.length) return false;
        const how = m[1] ? 'front' : num2 != null ? 'behind' : 'none';
        if (shape == null) shape = how; else if (shape !== how && (how === 'none') !== (shape === 'none') && read.length < 5) return false;
        rows.push({ num: num2, cells: read, line, col, framed: /^\|[^|\s]+\|$/.test(body) }); return true;
      };
      for (let i = from; i < lines.length; i++) {
        const s = i === from ? head[2] : lines[i];
        if (!s.trim()) { if (i === from) continue; if (rows.length) break; continue; }
        const key = /^\s*(?:key|legend)\s*:?\s*(.*)$/i.exec(s);
        const pairs = (key ? key[1] : s).match(/\S\s*=\s*[^,;=]+(?=[,;]|$)/g);
        if ((key || (!rows.length && pairs)) && (pairs || key)) {
          for (const p of pairs || []) {
            const q = /^(\S)\s*=\s*(.+?)\s*$/.exec(p), y = this.prog.yarns.find(x => x.id === q[2].toUpperCase() || x.name.toLowerCase() === q[2].toLowerCase());
            const w = CHART_WORD.find(([re]) => re.test(q[2].toLowerCase()));
            if (w) legend[q[1]] = { s: w[1] }; else if (y) legend[q[1]] = { yarn: y.id };
            else if (keep) this.diag('error', { line: i + 1, col: 1 }, s.length, 'The chart key gives "' + q[1] + '" a meaning I do not know: "' + q[2] + '".', 'For example: key: . = purl, o = yo, / = k2tog');
          }
          end = i; continue;
        }
        const ok = take(s, i + 1, 1);
        if (ok) { end = i; continue; }
        if (ok === null && rows.length + (/^\s*\d+\s/.test(s) ? 1 : 0) > 0 && !/[a-z]{3}/i.test(s)) {
          if (keep) this.diag('error', { line: i + 1, col: 1 }, s.length, 'This chart row has a symbol I do not know, so the row is left out.', 'Known: k or | knit, - or . purl, o yo, / k2tog, \\ ssk, ^ centred double decrease, v slip, m M1, yarn letters.');
          end = i; unknown++; continue;
        }
        break;
      }
      if (!rows.length) return unknown ? end : from;
      if (keep) {
        // "|-o/-|" in every row of a chart that has another sign for knit: the bars are its frame
        if (rows.every(r => r.framed) && rows.some(r => r.cells.slice(1, -1).some(c => c.s === 'k'))) for (const r of rows) r.cells = r.cells.slice(1, -1);
        for (const r of rows) delete r.framed;
        const drawn = lines.slice(from + 1, end + 1).filter(s => !/=/.test(s)).join(' ');
        if (/\./.test(drawn.replace(/\d\./g, '')) && /-/.test(drawn) && !legend['.'] && !legend['-'] && !rows.some(r => r.cells.some(c => c.s === 'k'))) {
          this.diag('warning', { line: from + 1, col: 1 }, lines[from].length, 'This chart uses both "." and "-", and both are read as purl.', 'If one of them is a knit stitch, say so under the chart heading: "key: . = knit, - = purl".');
        }
        // numbered rows say their place; otherwise the bottom line is row 1
        const plain = rows.every(r => r.num == null), list = plain ? rows.slice().reverse() : rows.filter(r => r.num != null).sort((a, b) => a.num - b.num);
        list.forEach((r, k) => { if (plain) r.num = k + 1; });
        for (const r of list) for (const c of r.cells) if (c.yarn) { let y = this.prog.yarns.findIndex(q => q.id === c.yarn); if (y < 0) { y = this.prog.yarns.length; this.prog.yarns.push({ id: c.yarn, name: 'Yarn ' + c.yarn, color: PALETTE[y % PALETTE.length] }); } c.y = y; }
        this.charts.set(name, { name, rows: list, line: from + 1 });
      }
      return end;
    }
    chart(name) {
      if (name && this.charts.has(name)) return this.charts.get(name);
      return !name && this.charts.size === 1 ? [...this.charts.values()][0] : null;
    }

    // ---- headers
    yarnHeader(s, line) {
      const m = /^\s*(?:yarns?|colou?rs?)\s*(?!:)([a-z]{1,3}\d?|main|contrast\w*|\d)?\s*(?::|=|-)\s*(.*)$/i.exec(s) || /^\s*((?:mc|cc\d?|[a-h]))\s*(?::|=)\s*(#[0-9a-f]{6}\b.*)$/i.exec(s) ||
        (/^\s*yarn\s*:\s*(#?.*)$/i.test(s) ? [s, 'A', /^\s*yarn\s*:\s*(.*)$/i.exec(s)[1]] : null);
      if (!m || /\bk\d|\bp\d|\brep\b/i.test(m[2])) return false;
      const id = (m[1] || 'A').toUpperCase();
      const hex = /#([0-9a-f]{6}|[0-9a-f]{3})\b/i.exec(m[2]);
      let color = hex ? '#' + (hex[1].length === 3 ? hex[1].replace(/./g, '$&$&') : hex[1]).toLowerCase() : null;
      const name = (hex ? m[2].replace(hex[0], '') : m[2]).replace(/^[\s,:-]+|[\s,.]+$/g, '');
      if (!color) color = this.colourOf(name) || PALETTE[this.prog.yarns.length % PALETTE.length];
      const old = this.prog.yarns.find(y => y.id === id);
      if (old) { old.color = color; old.name = name || old.name; old.line = line; } else if (this.prog.yarns.length < 200) this.prog.yarns.push({ id, name: name || 'Yarn ' + id, color, line });
      this.declared = true;
      return true;
    }
    colourOf(name) {
      for (const w of (name || '').toLowerCase().split(/[^a-z]+/).reverse()) if (Object.prototype.hasOwnProperty.call(COLOURS, w)) return COLOURS[w];
      return null;
    }
    header(s, line) {
      let m;
      if (/^\s*(?:yarns?|colou?rs?)\s*[a-z\d]{0,9}\s*[:=]/i.test(s) && this.yarnHeader(s, line)) return true;
      if (/^\s*(?:mc|cc\d?|[a-h])\s*[:=]\s*#[0-9a-f]{6}/i.test(s)) return true;
      if ((m = /^\s*(piece|section|part)\s*[:=]\s*(.*)$/i.exec(s))) { this.startPiece(m[2], line); return true; }
      if ((m = /^\s*(?:seam|sew|join seam)\s*:\s*(.*)$/i.exec(s))) { this.seam(m[1], line, s.length - m[1].length + 1); return true; }
      m = /^\s*(title|name|pattern(?: name)?|gauge|tension|needles?(?: size)?|hooks?|notes?|designer|by|sizes?|materials|finished (?:size|measurements)|measurements|abbreviations|difficulty|level|skill level|notions|yardage|techniques?|stitch guide|description)\s*:\s*(.*)$/i.exec(s);
      if (!m) {
        // "To fit chest: 86 cm", "Actual length: 50 cm": facts about the garment, not a piece of it
        if ((m = /^\s*((?:to\s+fit|actual|finished|approx\w*|chest|bust|hips?|length|width|height|depth|circumference|sleeve\s+(?:length|seam)|foot\s+length|body\s+length|yarn\s+(?:amounts?|requirements?|needed))[a-z ]*?)\s*[:=]?\s+(\S.*)$/i.exec(s)) && /\d/.test(m[2]) && /[:=]/.test(s.slice(0, s.length - m[2].length)) | /^\s*(?:to\s+fit|actual|finished)/i.test(s) && !/\b(?:cast|knit|purl|work|row|rnd|round|until|k\d|p\d)\b/i.test(s)) {
          this.prog.notes += (this.prog.notes ? '\n' : '') + this.sizeLists(s, line).trim().replace(/\s+/g, ' '); return true;
        }
        if (/^\s*(?:gauge|tension)\b/i.test(s) && /\d/.test(s)) { this.gauge(s, line); return true; }
        return false;
      }
      const key = m[1].toLowerCase(), v = m[2].trim();
      if (/^(title|name|pattern)/.test(key)) this.prog.title = this.prog.title || v;
      else if (/^(gauge|tension)/.test(key)) this.gauge(v, line);
      else if (/^needle/.test(key)) this.prog.needles = v;
      else if (v) this.prog.notes += (this.prog.notes ? '\n' : '') + (/^note/.test(key) ? v : m[1] + ': ' + v);
      return true;
    }
    gauge(v, line) {
      const s = v.toLowerCase();
      const sts = /(\d+(?:\.\d+)?)\s*(?:sts?\b|stitch)/.exec(s), rows = /(\d+(?:\.\d+)?)\s*(?:rows?|rounds?|rnds?|r\b)/.exec(s);
      const pair = /(\d+(?:\.\d+)?)\s*(?:x|\/|by|,|and|&)\s*(\d+(?:\.\d+)?)/.exec(s);
      let a = sts ? +sts[1] : pair ? +pair[1] : 0, b = rows ? +rows[1] : pair && !sts ? +pair[2] : 0;
      let cm = 10;
      const len = /(\d+(?:\.\d+)?)\s*(cm|in\b|inch|")/.exec(s), per = /(?:\/|per|an?|to the)\s*(in\b|inch|cm|")/.exec(s);
      if (len) { cm = toCm(len[1], len[2]); if (Math.abs(cm - 10.16) < 0.01) cm = 10; } // 4 in and 10 cm are the same swatch
      else if (per) cm = toCm(1, per[1]);
      if (cm > 0.3) { a = a * 10 / cm; b = b * 10 / cm; }
      if (a && !b) b = a * 1.4;
      if (!(a >= 2 && a <= 120 && b >= 2 && b <= 200)) {
        this.diag('warning', { line, col: 1 }, v.length, 'This gauge is not usable; 20 sts and 28 rows to 10 cm is used instead.', 'gauge: 20 sts 28 rows');
        return;
      }
      this.prog.gauge = { sts: Math.round(a * 100) / 100, rows: Math.round(b * 100) / 100 };
    }
    /**
     * A seam is written with edges, "Front.left rows 1-60 to Back.right rows 1-60", where either side may be a run of
     * edges joined by "+", or by name: "shoulders of Front to Back", "sides ...", "Sleeve into armhole of Front and Back".
     */
    seam(v, line, col) {
      const at = { line, col }, EXAMPLE = 'seam: Front.left to Back.right', cur = this.piece ? this.piece.name : null, put = s => this.prog.seams.push(Object.assign(s, at, { len: Math.max(1, v.trim().length) }));
      const clean = s => s && s.trim().replace(/^the\s+/i, '').replace(/\.$/, '');
      const m = /^\s*(?:(.+?)\s*[. ]\s*)?(left|right|top|bottom)(?:\s+(?:edge|side))?\s*(?:to|with|and|\+|-+>?|,)\s*(?:(.+?)\s*[. ]\s*)?(left|right|top|bottom)\b(?:\s+(?:edge|side))?(.*)$/i.exec(v);
      const plain = () => this.prog.seams.push({ a: { piece: clean(m[1]) || cur, edge: m[2].toLowerCase() }, b: { piece: clean(m[3]) || clean(m[1]) || cur, edge: m[4].toLowerCase() }, line, col });
      const note = s => /^[\s.,;]*(?:\([^)]*\)[\s.]*)?$/.test(s) && !/\d\s*(?:-|rows?\b|sts?\b|stitch)/i.test(s);
      if (m && note(m[5]) && !/\s(?:to|with|into|onto)\s|->/i.test((m[1] || '') + ' | ' + (m[3] || '')) && !/\d\s*(?:rows?|sts?|stitch\w*)?\b.*\b(?:to|and)\b|\+/i.test(m[3] || '') && !/\b(?:rows?|sts?|stitch\w*)\s*\d|[+&]|\d\s*(?:sts|rows)/i.test((m[1] || '') + ' ' + (m[3] || ''))) { plain(); return; }
      // brackets: "(rows 1-60)" counts, "(underarm)" is a remark
      let s = v.replace(/\(([^)]*)\)/g, (x, y) => /\d/.test(y) && /row|round|st/i.test(y) ? ' ' + y + ' ' : ' ').replace(/[\s.;,]+$/, '').replace(/\s+/g, ' ').trim();
      const said = s;
      s = s.replace(/\b(\d+)\s*(?:to|through|thru|till|until)\s*(?:rows?\s*)?(\d+|(?:the\s+)?(?:end|top)\b)/gi, '$1-$2');
      const cuts = []; { const re = /\s+(?:to|with|into|onto)\s+|\s*-+>\s*/gi; let x; while ((x = re.exec(s))) cuts.push([x.index, x.index + x[0].length]); }
      const runs = (part, first) => {
        const out = []; let last = first;
        for (const x of part.split(/\s*[+&,]\s*|\s+(?:and|plus|then)\s+/i)) { const r = this.seamRun(x, last); if (!r) return null; r.piece = clean(r.piece); out.push(r); last = r.piece; }
        return out;
      };
      for (const [a, b] of cuts) { const A = runs(s.slice(0, a), cur), B = A && runs(s.slice(b), A[A.length - 1].piece); if (B) { put({ kind: 'edges', a: A, b: B }); return; } }
      if (!cuts.length) { const A = runs(s, cur); if (A && A.length === 2) { put({ kind: 'edges', a: [A[0]], b: [A[1]] }); return; } }
      // by name
      const low = s.toLowerCase(), names = x => { const l = x.split(/\s*[+&,]\s*|\s+(?:and|plus)\s+/i).map(clean).filter(Boolean); return l.length ? l : null; };
      if (!/\.\s*(?:left|right|top|bottom)\b/.test(low)) {
        const pair = /^(?:the\s+)?sides?\s*(?:seams?\s*)?(?:and|&|\+|,)\s*(?:sleeves?|under\s*-?arms?)(?:\s+(?:seams?|sides?|edges?))?$/.test(low);
        if (pair) { put({ kind: 'sides', a: ['Sleeves'], b: null, which: null }); put({ kind: 'sides', a: null, b: null, which: null }); return; }
        for (const [kind, src] of [['armhole', 'arm\\s*-?holes?|arm\\s*scyes?'], ['raglan', 'raglans?'], ['shoulders', 'shoulders?'], ['sides', 'sides?|under\\s*-?arms?']]) {
          const re = new RegExp('(?:\\b(left|right|both|each)\\s+)?\\b(?:' + src + ')\\b(?:\\s+(?:seams?|edges?|lines?|shapings?))?', 'gi'), k = re.exec(s); if (!k) continue;
          let rest = s.replace(re, ' ').replace(/\b(?:of|the|its|own|sets?|sewn?|caps?|seams?|together|(?:to\s+)?each\s+other|between|formed\s+by)\b/gi, ' ').replace(/[.:]/g, ' ').replace(/\s+/g, ' ').trim();
          const cut = /(?:^|\s)(?:to|with|into|onto|in|-+>)(?:\s|$)/i.exec(rest), A = names(cut ? rest.slice(0, cut.index) : rest), B = cut ? names(rest.slice(cut.index + cut[0].length)) : null;
          if (A && A.concat(B || []).some(x => /\d\s*-|\b\d+\s*(?:rows?|sts?)\b|[^\w\s'/-]/i.test(x) || x.split(/\s+/).length > 5)) break;
          put({ kind, a: A, b: B, which: k[1] && /left|right/i.test(k[1]) ? k[1].toLowerCase() : null }); return;
        }
      }
      if (m && !/\d/.test(m[5])) { plain(); this.diag('warning', at, v.length, 'The end of this seam is not understood: "' + m[5].trim() + '". The whole edges are sewn.', 'Say which part: seam: Front.left rows 1-60 to Back.right rows 1-60'); return; }
      const rows = /\brows?\b|\bsts?\b|\bstitch/i.test(said);
      this.diag('error', at, v.length, /left|right|top|bottom/.test(low) ? 'This seam cannot be read.' : 'This seam names no two edges.', rows ? 'seam: Front.left rows 1-60 to Back.right rows 1-60, or seam: Front.top first 14 sts to Back.top last 14 sts' : EXAMPLE + ', or by name: seam: shoulders of Front to Back; seam: sides of Front to Back; seam: Sleeve into armhole of Front and Back');
    }
    /** "Front.left rows 1-60", "Back.top last 14 sts", "Sleeve.cap": one edge, or a part of it. Null when it is none. */
    seamRun(s, piece) {
      s = s.trim();
      const PART = '(?:rows?|rounds?|rnds?|sts?|stitch(?:es)?)\\s*\\d+(?:\\s*-\\s*(?:\\d+|(?:the\\s+)?(?:end|top)))?|(?:the\\s+)?(?:first|last|lower|lowest|bottom|upper|top|middle|cent(?:re|er))\\s+\\d+\\s*(?:rows?|rounds?|rnds?|sts?|stitch(?:es)?)';
      const swap = new RegExp('^(' + PART + ')\\s+(?:of|from|along|on)\\s+(.+)$', 'i').exec(s); if (swap) s = swap[2] + ' ' + swap[1];
      const m = new RegExp('^(?:(.+?)\\s*(?:\\.\\s*|\\s))?((?:left|right)\\s+(?:armhole|shoulder|side)|left|right|top|bottom|neck(?:line)?|cap|armhole|shoulder|cast\\s*-?\\s*on|b(?:i|ou)nd\\s*-?\\s*off|cast\\s*-?\\s*off)(?:\\s+(?:edge|side))?(?:\\s*,?\\s*(?:(?:from|for|at|over|between|the)\\s+)*(' + PART + '))?$', 'i').exec(s);
      if (!m) return null;
      let edge = m[2].toLowerCase().replace(/\s+/g, ' ').replace('neckline', 'neck').replace(/ side$/, ''); if (/on$/.test(edge)) edge = 'bottom'; else if (/off$/.test(edge)) edge = 'top';
      const r = { piece: (m[1] || piece || '').trim(), edge }, p = m[3] && m[3].toLowerCase().replace(/^the\s+/, ''); if (!p) return r;
      const n = p.match(/\d+/g).map(Number), unit = /row|round|rnd/.test(p) ? 'rows' : 'sts', w = /^[a-z]+/.exec(p)[0];
      r.part = /^(?:rows?|rounds?|rnds?|sts?|stitch(?:es)?)$/.test(w) ? { unit, from: n[0], to: n.length > 1 ? n[1] : /end|top/.test(p) ? Infinity : n[0] } : { unit, n: n[0], at: /^(?:first|low|bottom)/.test(w) ? 'first' : /^(?:mid|cent)/.test(w) ? 'middle' : 'last' };
      return r;
    }
    startPiece(name, line) {
      this.flushBlock(); this.endSection();
      const mk = /\(?\s*make\s+(\w+)[^)]*\)?/i.exec(name);
      let copies = mk ? num(mk[1].toLowerCase()) || 1 : 1;
      copies = Math.max(1, Math.min(copies, 6));
      name = (mk ? name.replace(mk[0], '') : name).replace(/[\s.:]+$/, '').trim() || 'Piece ' + (this.prog.pieces.length + 1);
      this.piece = { name, line, steps: [], copies };
      this.prog.pieces.push(this.piece);
      this.rowDefs = this.piece.rowDefs = new Map(); this.named = new Map(); this.lastDef = null; this.alternate = null;
    }
    /** "Sleeves (both alike)": when the section only took stitches off a holder, knit it again on the next holder. */
    endSection() {
      const s = this.section; this.section = null;
      if (!s || s.make < 2 || s.piece !== this.piece || !s.piece) return;
      const part = s.piece.steps.slice(s.at);
      if (!part.some(x => x.body && x.body.some(y => y.t === 'resume' || y.t === 'pickup')) || part.some(x => x.op === 'caston' && !x.more)) return;
      for (let k = 1; k < Math.min(s.make, 6); k++) s.piece.steps.push(...part);
    }
    needPiece(line) {
      if (!this.piece) this.startPiece(this.heading || this.prog.title || 'Piece 1', line);
      return this.piece;
    }
    push(step) { this.needPiece(step.line || 1).steps.push(step); return step; }
    finish() {
      this.endSection();
      if (this.prog.seams.some(s => !s.implied)) this.prog.seams = this.prog.seams.filter(s => !(s.implied && s.kind));
      // "make 2": the same instructions, knitted again
      const out = [];
      for (const p of this.prog.pieces) {
        out.push(p);
        for (let c = 2; c <= p.copies; c++) out.push({ name: p.name + ' ' + c, line: p.line, steps: p.steps, copies: 1, copyOf: p.name });
      }
      this.prog.pieces = out.filter((p, i) => p.steps.length || out.length === 1 || i > 0);
      if (!this.prog.title && out.length) this.prog.title = '';
    }

    // ---- numbered rows
    openBlock() { return this.block || (this.block = { defs: new Map(), filler: null, line: 0 }); }
    flushBlock() {
      const b = this.block; this.block = null;
      if (!b) return;
      const nums = [...b.defs.keys()].sort((x, y) => x - y);
      if (!nums.length) {
        if (b.filler) this.diag('warning', b.filler.def, 3, 'These rows have no numbered rows to go between, so they were not worked.');
        return;
      }
      const lo = nums[0], hi = nums[nums.length - 1];
      // which parity is the wrong side? whatever the pattern marked, else even
      let wsPar = 0;
      for (const n of nums) { const s = b.defs.get(n).side; if (s) { wsPar = s === 'WS' ? n % 2 : (n + 1) % 2; break; } }
      const order = [], missing = [];
      const f = b.filler;
      const fits = n => {
        if (!f) return false;
        if (f.which === 'missing') return true;
        const par = f.which === 'even' ? 0 : f.which === 'odd' ? 1 : f.which === 'ws' ? wsPar : f.which === 'rs' ? 1 - wsPar : f.from % 2;
        return n % 2 === par;
      };
      const from = f && fits(lo - 1) && lo - 1 >= 1 && lo <= 2 ? lo - 1 : lo;
      const to = f && f.which !== 'missing' && fits(hi + 1) && nums.length > 0 ? hi + 1 : hi;
      for (let n = from; n <= to; n++) {
        if (b.defs.has(n)) order.push([n, b.defs.get(n)]);
        else if (fits(n)) order.push([n, f.def]);
        else missing.push(n);
      }
      if (missing.length) {
        const m = missing.length === 1 ? 'Row ' + missing[0] + ' is' : 'Rows ' + missing[0] + (missing.length > 1 ? '-' + missing[missing.length - 1] : '') + ' are';
        this.diag('warning', b.defs.get(hi), 5, m + ' not written, so the knitting goes straight on.');
      }
      for (const [n, d] of order) if (!d.alias) this.rowDefs.set(n, d);
      this.lastBlock = order.map(x => x[0]);
      for (const [n, d] of order) {
        let def = d;
        if (d.alias) {
          const list = d.alias.nums.map(k => this.rowDefs.get(k)).filter(Boolean);
          if (!list.length) {
            this.diag('error', d, d.label.length, d.label + ' repeats ' + (d.alias.nums.length > 1 ? 'rows' : 'row') + ' ' + brief(d.alias.nums) + ', which ' + (d.alias.nums.length > 1 ? 'are' : 'is') + ' not written.');
            continue;
          }
          def = list[(n - d.alias.start) % list.length];
          if (!def) continue;
          if (d.alias.yarn != null) def = Object.assign({}, def, { body: [{ t: 'color', yarn: d.alias.yarn, line: d.line, col: 1, len: 1 }].concat(def.body), alt: null });
          this.rowDefs.set(n, def);
        }
        this.push({ op: 'row', def, num: n, label: (def.kind === 'round' || d.kind === 'round' ? 'Round ' : 'Row ') + n, line: d.line, last: d.last === n || d.last == null, assert: d.alias && (d.last === n || d.last == null) ? d.assert : undefined });
      }
      this.lastDef = null;
    }

    /**
     * Row headings: "Row 1 (RS):", "Rnds 3-20", "3rd row:", "Row 2 and all WS rows:",
     * "Next row:", "Dec round:", "All even rows:". Returns null when there is none.
     */
    matchHeader(low, i) {
      while (i < low.length && /[\s;.,]/.test(low[i])) i++;
      const S = '\\s*(?:[([]?\\s*(rs|ws|right side|wrong side)\\s*[)\\]]?)?';
      const AND = '(?:\\s*\\(?\\s*(?:,|and|&)\\s*(?:all\\s+|every\\s+)?(?:(foll(?:owing|\\.)?|subsequent|rem(?:aining)?|other|alt(?:ernate|\\.)?|even|odd|ws|rs)[\\s-]*(?:numbered\\s*)?)+' + ROWW + '\\s*\\)?)?';
      const END = '\\s*(?:\\(([^)]{0,40})\\)\\s*)?(:|\\.(?=\\s)|-+(?=\\s)|=|\\)|(?=\\s*(?:[*([]|k\\d|p\\d|k\\b|p\\b|knit\\b|purl\\b|sl\\s*1|with\\b|rep\\b|repeat\\b|as\\b|work\\b|ssk|yo\\b|bind|bo\\b|co\\b|cast)))';
      const test = src => sticky(HEAD[src] || (HEAD[src] = new RegExp(src, 'y')), low, i);
      let m = test('(?:on\\s+)?(rows?|rounds?|rnds?|r)\\s*\\.?\\s*(' + LIST + ')(?:st|nd|rd|th)?(?![\\d\\/]|\\s*(?:times|sts?\\b|more\\b|cm\\b))' + S + AND + S + END);
      if (m) return { nums: numList(m[2]), kind: /^r(?:ound|nd)/.test(m[1]) ? 'round' : 'row', side: side(m[3] || m[5]), and: m[4] || null, note: m[6], end: i + m[0].length, start: i };
      m = test('(\\d+)(?:st|nd|rd|th)\\s+(?:(?:rib(?:bing)?|patt(?:ern)?\\.?|border|foundation|lace|cable|eyelet|moss|heel)\\s+)?(rows?|rounds?|rnds?)' + S + AND + S + END);
      if (m) return { nums: [Math.min(+m[1], 99999)], kind: /^r(?:ound|nd)/.test(m[2]) ? 'round' : 'row', side: side(m[3] || m[5]), and: m[4] || null, note: m[6], end: i + m[0].length, start: i };
      if (!low.slice(0, i).trim() && (m = test('(\\d{1,3})\\s*[.):]\\s+(?=(?:[*([]|k\\s*\\d|p\\s*\\d|k\\b|p\\b|knit\\b|purl\\b|sl\\b|yo\\b|ssk|kfb|cast\\s*off|bind|bo\\b)(?![^.]{0,60}(?:needles?|mm\\b)))'))) return { nums: [+m[1]], kind: 'row', side: null, and: null, note: null, end: i + m[0].length, start: i };
      m = test('(\\d+)(?:st|nd|rd|th)\\s*(?:,|and|&)\\s*(?:all\\s+|every\\s+|each\\s+)*((?:foll\\w*\\.?\\s+|even\\s+|odd\\s+|alt\\w*\\.?\\s+|other\\s+|ws\\s+|rs\\s+)+)(rows?|rounds?|rnds?)' + S + END);
      if (m) return { nums: [Math.min(+m[1], 99999)], kind: /^r(?:ound|nd)/.test(m[3]) ? 'round' : 'row', side: side(m[4]), and: m[2].trim().split(/\s+/).pop(), note: m[5], end: i + m[0].length, start: i };
      m = test('(?:on\\s+)?(?:work\\s+)?(?:all|every|each)\\s+(?:(other|even|odd|ws|rs|alt(?:ernate)?|unlisted|missing|remaining|foll(?:owing)?|wrong[ -]side|right[ -]side)[\\s-]*(?:numbered\\s*)?)+(rows?|rounds?|rnds?)' + S + END);
      if (m) {
        const w = m[1];
        return { filler: /even/.test(w) ? 'even' : /odd/.test(w) ? 'odd' : /ws|wrong/.test(w) ? 'ws' : /rs|right/.test(w) ? 'rs' : 'missing', kind: /^r(?:ound|nd)/.test(m[2]) ? 'round' : 'row', side: null, end: i + m[0].length, start: i };
      }
      m = test('(rs|ws|right[ -]side|wrong[ -]side|even|odd)\\s+(rows|rounds|rnds)\\s*:');
      if (m) return { filler: /even/.test(m[1]) ? 'even' : /odd/.test(m[1]) ? 'odd' : /^w/.test(m[1]) ? 'ws' : 'rs', kind: /^r(?:ound|nd)/.test(m[2]) ? 'round' : 'row', side: null, end: i + m[0].length, start: i };
      m = test('(?:on\\s+)?(?:the\\s+)?(?:next|following|foll)\\s+(?:(' + NUM + ')\\s+)?(rs\\s+|ws\\s+)?((?:[a-z-]+\\s+){0,2}?)(rows?|rounds?|rnds?)' + S + '\\s*(?:\\(([^)]{0,40})\\)\\s*)?((?:and|&)\\s+every\\s+(?:foll\\w*\\s+|other\\s+|alt\\w*\\s+|ws\\s+|rs\\s+)+(?:rows?|rounds?|rnds?)\\s*:|:|,|\\.(?=\\s)|-+(?=\\s)|(?=\\s+(?:[*([]|k\\d|p\\d|knit\\b|purl\\b|k\\b|p\\b|bind|bo\\b)))');
      if (m) return { count: num(m[1]) || 1, name: (m[3] || '').trim() ? norm(m[3]) + ' row' : /^[a-z][a-z ]*$/.test((m[6] || '').trim()) ? norm(m[6]).replace(/ (?:row|round|rnd)$/, '') + ' row' : null, and: /^,?\s*(?:and|&)/.test(m[7] || ''), label: 'Next', kind: /^r(?:ound|nd)/.test(m[4]) ? 'round' : 'row', side: side(m[2] || m[5]), note: m[6], end: i + m[0].length, start: i };
      m = test('(row|round|rnd)\\s+([a-h])(?![a-z\\d])' + S + '\\s*(?:\\(([^)]{0,40})\\)\\s*)?:');
      if (m) return { count: 1, name: 'row ' + m[2], full: (m[1] === 'row' ? 'Row ' : 'Round ') + m[2].toUpperCase(), label: 'Next', kind: m[1] === 'row' ? 'row' : 'round', side: side(m[3]), note: m[4], end: i + m[0].length, start: i };
      m = test('((?:(?!repeat|rep|knit|purl|work|every|all|until|k\\d|p\\d|end|of|last|same)[a-z][a-z\\d-]*\\s+){1,3})(row|round|rnd)s?(?:\\s*(\\d+|[a-d])(?![a-z\\d]))?' + S + '\\s*(?:\\(([^)]{0,40})\\)\\s*)?:');
      if (m) return { count: 1, name: norm(m[1]) + ' row' + (m[3] ? ' ' + m[3] : ''), label: cap(m[1].trim()), suffix: m[3], kind: /^r(?:ound|nd)/.test(m[2]) ? 'round' : 'row', side: side(m[4]), note: m[5], end: i + m[0].length, start: i };
      return null;
    }

    // ---- one logical line: a chain of row definitions and loose sentences
    logical(L) {
      const low = L.low = tidy(L.low), n = low.length;
      this.cur = L;
      let i = 0, guard = 0;
      while (i < n && guard++ < 5000) {
        while (i < n && /[\s;.,!]/.test(low[i])) i++;
        if (i >= n) break;
        if (low[i] === '*') { const k = this.starred(L, i); if (k > i) { i = k; continue; } }
        const h = this.matchHeader(low, i);
        if (h) {
          let e = this.sentenceEnd(low, h.end, true);
          // "Row 4: P*": the star that closes a block of rows
          const shut = this.openStar && this.openStar.end == null && /^[^*]*?(\*+)\s*$/.exec(low.slice(h.end, e));
          if (shut) { this.rowDef(L, h, h.end + low.slice(h.end, e).indexOf('*')); i = h.end + low.slice(h.end, e).indexOf('*'); continue; }
          // Sentences without a head of their own still belong to this row.
          while (e < n) {
            let k = e;
            while (k < n && /[\s.;,]/.test(low[k])) k++;
            if (k >= n || this.matchHeader(low, k) || this.ownStatement(low, k)) break;
            if (this.openStar && !low.slice(h.end, e).includes('*') && (sticky(REPFROM, low, k) || (this.openStar.end == null && sticky(/\*+\s*(?:$|[.;,]|rep(?:eat)?\b)/y, low, k)))) break;
            const e2 = this.sentenceEnd(low, k, true);
            if (!this.looksLikeStitches(low.slice(k, e2))) break;
            e = e2;
          }
          this.rowDef(L, h, e);
          i = Math.max(e, h.end, i + 1);
          continue;
        }
        const e = Math.max(this.sentenceEnd(low, i, false), i + 1);
        this.sentence(L, i, e);
        i = e;
      }
    }
    /**
     * A star in front of a row heading, or two stars anywhere, brackets whole rows:
     * "*Row 1: k. Row 2: p.* Rep from * to * 5 more times." Returns where the text goes on.
     */
    starred(L, i) {
      const low = L.low, m = sticky(/\*+\s*/y, low, i), n = m[0].trim().length, k = i + m[0].length, o = this.openStar, rest = low.slice(k);
      if (o && o.piece === this.piece && o.n === n && o.end == null && (/^(?:$|[.;,])/.test(rest) || sticky(REPFROM, low, k))) {
        this.flushBlock(); o.end = this.piece.steps.length;
        if (n > 1) this.push({ op: 'stars', line: this.at(L, i).line });
        return k;
      }
      if (!rest || !(this.matchHeader(low, k) || this.ownStatement(low, k) || (n > 1 && /^[a-z]/.test(rest)))) return i;
      const h = this.matchHeader(low, k), e = this.sentenceEnd(low, h ? h.end : k, true);
      if (n === 1 && (/\brep(?:eat)?\.?\s+(?:from\s+)?\*/.test(low.slice(k, e)) || /\*/.test(low.slice(k, e).replace(/\*+\s*$/, '')))) return i;
      this.needPiece(this.at(L, i).line); this.flushBlock();
      if (n > 1) this.push({ op: 'stars', line: this.at(L, i).line });
      this.openStar = { n, piece: this.piece, from: this.piece.steps.length, end: null };
      return k;
    }
    sentenceEnd(low, i) {
      const n = low.length;
      for (; i < n; i++) {
        const c = low[i];
        if (c === ';' && this.matchHeader(low, i + 1)) return i;
        // "... k10. (25 sts) Row 22: knit": a new heading needs no full stop before it
        if (c === ' ' && NEXTHEAD.test(low.slice(i, i + 40)) && !/(?:\b(?:rep|repeat|to|from|as|for|like|and|of|work|on|at|every|all|foll|last|next|same|these|with|both|the|in|through|until|than|before|after)\.?|[,&(-])\s*$/.test(low.slice(Math.max(0, i - 12), i)) && this.matchHeader(low, i + 1)) return i;
        if (c !== '.' && c !== '!') continue;
        if (c === '.' && /\d/.test(low[i + 1] || '') && /\d/.test(low[i - 1] || '')) continue;    // 4.5
        if (i + 1 < n && !/[\s)\]*]/.test(low[i + 1])) continue;                                 // Piece.left
        const w = /([a-z]+)$/.exec(low.slice(Math.max(0, i - 12), i));
        if (w && /^(?:rep|st|sts|rnd|rnds|approx|cont|beg|rem|patt|tog|alt|foll|inc|dec|est|sl|ea|opp|incl|yo|rev|bet)$/.test(w[1])) {
          // an abbreviation's dot ends a sentence only when a new one plainly starts
          const rest = low.slice(i + 1).replace(/^\s+/, '');
          if (/^(?:rnds?|sts?|tog)$/.test(w[1]) && /^\s+[*([]/.test(low.slice(i + 1))) return i;   // "K 1 rnd. *K2, p2*"
          if (this.cur && this.cur.low === low && /^\s+(?:[A-Z][a-z]|[KP]\s*\d)/.test(this.cur.text.slice(i + 1))) return i;
          if (rest && !/^(?:row|round|rnd|cast|bind|bo\b|complete|join|knit|purl|work|repeat|turn|break|cut|next|place|return|graft|with|using|change|continue|pick|you|there|fasten|weave|slip|k\b)/.test(rest)) continue;
        }
        return i;
      }
      return n;
    }
    ownStatement(low, i) {
      const s = low.slice(i, i + 400);
      return /^(?:cast\s*-?on|co)\s+\d+\s*(?:sts?|stitches)?\s*(?:with|\.|$|,\s*join)/.test(s) || /^(?:rep(?:eat)?)\s+(?:the\s+)?(?:last|these|rows?|rounds?|rnds?|previous|[a-z]+\s+(?:row|round|rnd))\b/.test(s) ||
        /^(?:bind|cast|bo)\s*-?\s*(?:off)?\s*(?:all|rem|in\s|loosely|\.|$)/.test(s) || /^(?:break|cut|fasten|weave|graft|sew|seam|join\b(?!\s+[a-z]\b)|i-?cord|change to|return|finishing|three-needle|3-needle)/.test(s) ||
        /^(?:with\s+[a-z]{1,3}\s*,?\s*)?(?:knit|purl|k|p|work)\s+(?:even\s+)?(?:for\s+)?(?:\d+|one|two|three|four|five|six|eight|ten)\s+(?:more\s+)?(?:rows?|rounds?|rnds?)\b/.test(s) ||
        /^(?:work|knit|cont\w*|purl)\b[^.]*\b(?:until|for\s+[\d.]+\s*(?:cm|in|"))/.test(s) || /^(?:dec|inc)\w*\s+\d*\s*(?:sts?)?\s*(?:at\s+)?each/.test(s) ||
        /^(?:place|put|slip|leave)\b[^.]*\bhold/.test(s) || /^(?:cast on|co|bind off|bo)\s+\d+[^.]*(?:next|foll\w*)\s+\d+\s+rows/.test(s) || /^(?:you|there|this|total)\b/.test(s);
    }
    looksLikeStitches(s) {
      return /^\s*(?:turn|do\s+not\s+turn|don'?t\s+turn|slide\b|w&t|wrap|\*|\(|\[|\d+\s*sts?|rep(?:eat)?\s+(?:from|to)|yfwd|yfd|yrn|yon|yfrn|yf\b|psso|p[ns]so|pass\b|inc\b|dec\b|tw\d|cr\d|m\d|sk|wyi|yarn\b|k\b|k\d|p\b|p\d|knit|purl|sl|ssk|yo|m1|with|sm|pm|rm|remove|slip|place|pick|bo\b|bind|co\b|cast|c\d|t\d|work|kfb|mb|[a-z]\d*\s*:)/.test(s);
    }

    /** "*K1, p1* around for 12 rounds": the row, and how often it is worked. -> {end, count|until} or null */
    overRows(L, a, b) {
      const s = L.low.slice(a, b), k = Math.max(s.lastIndexOf('for '), s.lastIndexOf('until '), s.lastIndexOf('till '));
      // "k2 p2 across every row until": the row is what stands before "every row"
      const all = /(?:\s+(?:on|for|in))?\s+(?:every|each|all)\s+(?:single\s+)?(?:rows?|rounds?|rnds?)\s*,?\s*$/.exec(s.slice(0, Math.max(k, 0)));
      if (all) L.low = L.low.slice(0, a + all.index) + blank(all[0]) + L.low.slice(a + k);
      if (k < 3 || !/[*)\]\d]\s*,?\s*$|\b(?:end|around|round|rnd|across|row|sts?|rib(?:bing)?|knit|purl|k|p)\s*,?\s*$/.test(s.slice(0, k)) || /\*/.test(s.slice(k))) return null;
      if (!/\bk|\bp|\*|sl/.test(s.slice(0, k))) return null;
      const c = new RegExp('^for\\s+(?:the\\s+)?(?:next\\s+)?(' + NUM + ')\\s+(?:more\\s+)?' + ROWW + '\\b[\\s.;,)]*$').exec(s.slice(k));
      if (c) return { end: a + k, count: Math.min(num(c[1]) || 1, 10000) };
      const u = untilOf(s.slice(k));
      return u && /^(?:measure|square|match)$/.test(u.kind) && u.index === 0 && !/[a-z\d]/.test(s.slice(k + u.length)) ? { end: a + k, until: Object.assign(u, { less: 1 }) } : null;
    }
    rowDef(L, h, end) {
      const over = h.nums || h.filler ? null : this.overRows(L, h.end, end);
      if (over) end = over.end;
      const stripe = this.stripes(L, h.end, end), at = this.at(L, h.start), low = L.low;
      const def = {
        label: '', kind: h.kind, side: h.side, body: [], assert: null, text: L.text.slice(h.start, end).trim().replace(/\s+/g, ' '),
        line: at.line, col: at.col, num: h.nums ? h.nums[0] : null
      };
      if (stripe) def.stripe = stripe;
      if (h.note) this.parenNote(h.note, def);
      this.cur = L;
      const name = h.name || (h.label && h.label !== 'Next' ? norm(h.label) : null);
      def.label = h.full ? h.full : h.nums ? (h.kind === 'round' ? 'Round' : 'Row') + (h.nums.length > 1 ? 's ' : ' ') + brief(h.nums) : h.label === 'Next' || !h.label ? (h.kind === 'round' ? 'Next round' : 'Next row') : h.label + (h.kind === 'round' ? ' round' : ' row') + (h.suffix ? ' ' + h.suffix.toUpperCase() : '');

      // "Rows 5-20: repeat rows 1-4"
      const bodyText = low.slice(h.end, end);
      const al = /^\s*[:,-]?\s*(?:(?:rep(?:eat)?|work|same|as(?:\s+for)?|like|knit)\s+)+(?:as\s+)?(?:(?:for|the|in)\s+)*(?:(?:(?:rows?|rounds?|rnds?|r)\s*(?=\d)|(?=(?:\d+(?:st|nd|rd|th)[\s,-]*(?:(?:and|to|&)\s*)?)+(?:rows?|rounds?|rnds?)\b))(\d+(?:st|nd|rd|th)?(?:\s*(?:,|and|&|to|through|thru|[-\u2013])+\s*(?:(?:rows?|rounds?|rnds?|r)\s*)?\d+(?:st|nd|rd|th)?)*)(?:\s+(?:rows?|rounds?|rnds?)\b)?|(last|previous)\s+(?:(\w+)\s+)?(?:rows?|rounds?|rnds?))\s*(.*)$/.exec(bodyText);
      if (al && h.nums && !/^\s*(?:until|for|\d+\s*times|chart)/.test(al[4])) {
        def.alias = { nums: al[1] ? numList(al[1].replace(/(\d)(?:st|nd|rd|th)/g, '$1')) : [], start: h.nums[0] };
        if (al[2]) { const c = num(al[3]) || 1; for (let k = h.nums[0] - c; k < h.nums[0]; k++) def.alias.nums.push(k); }
        // what stands behind: a count, a colour, or something this row does differently
        const at4 = h.end + bodyText.length - al[4].length, wy = /\b(?:with|in|using)\s+(?:the\s+)?/.exec(al[4]);
        let tail = al[4];
        if (wy) { const y = this.yarnAt(L, at4 + wy.index + wy[0].length, end, true); if (y) { def.alias.yarn = y.yarn; tail = tail.slice(0, wy.index) + tail.slice(y.end - at4); } }
        tail = tail.replace(/[-\u2013\u2014=([,.;:\s]*\b(\d+)\s*(?:sts?|stitches)\b\s*(?:rem\w*|left|on\s+(?:the\s+)?needles?)?[)\].\s]*$/, (q, n) => { def.assert = +n; return ''; }).replace(/\b(?:again|once(?:\s+more)?|across|to\s+(?:the\s+)?end|exactly|using|established|as|set)\b/g, '');
        // "rows 3-8: rep rows 1 and 2 three more times" says the same thing twice
        if (h.nums.length > def.alias.nums.length) tail = tail.replace(new RegExp('(?:' + NUM + ')\\s+(?:more\\s+|further\\s+)?times(?:\\s+more)?|\\b(?:once|twice)\\b(?:\\s+more)?'), '');
        if (/[a-z\d]/.test(tail)) this.diag('warning', this.at(L, at4), Math.max(1, al[4].trim().length), 'This row is knitted just like ' + (def.alias.nums.length > 1 ? 'rows ' : 'row ') + brief(def.alias.nums) + '; what it does differently is not read.', 'Write the row out in full.');
      } else if (/^\s*[:,-]?\s*(?:cont(?:inu(?:e|ing))?|keep)\s+(?:to\s+)?(?:dec|inc)\w*\b|^\s*[:,-]?\s*(?:dec|inc)\w*\s+(?:as\s+(?:est|set|before)|in\s+(?:this|the\s+same|same)\s+(?:way|manner))/.test(bodyText) && !/\beach\s+(?:end|side)/.test(bodyText)) {
        // "Rnds 5, 7, 9: continue to dec 8 sts per rnd as established"
        def.taper = true;
        const as = /[(\[=\u2013\u2014.-]\s*(\d+)\s*(?:sts?|stitches)\b[^a-z\d]*(?:rem\w*|left)?[^a-z\d]*$/.exec(bodyText); if (as) def.assert = +as[1];
        def.body = [{ t: 'est', to: { kind: 'end', n: 0, open: true }, line: at.line, col: at.col, len: 1 }];
      } else {
        const r = this.parseBody(L, h.end, end);
        def.body = r.nodes;
        if (r.assert != null) def.assert = r.assert;
        if (r.alt) def.alt = r.alt;
        if (!def.body.length && !r.unknown) this.diag('warning', at, h.end - h.start, def.label + ' has no instructions; it is worked as established.');
      }
      if (h.filler) {
        const b = this.openBlock();
        if (b.filler) { this.flushBlock(); this.openBlock(); }
        this.block.filler = { which: h.filler, def };
        return;
      }
      if (h.nums && h.nums.length) {
        let b = this.openBlock();
        const top = Math.max(0, ...lastKeys(b.defs));
        // Under a new "# Toe" heading, numbering that starts lower again is a new section, not
        // an earlier row written late. Rows with gaps (1, 3, 5 ...) still take in the ones between.
        const have = lastKeys(b.defs), low = Math.min(...have);
        const fresh = b.defs.size && h.nums[0] < low && have.length === top - low + 1 && this.comments.some(c => c > b.line && c < def.line);
        if (fresh || h.nums.some(n => b.defs.has(n)) || (b.defs.size && h.nums[0] === 1 && top > 1 && !b.defs.has(1) && Math.min(...lastKeys(b.defs)) > 2)) { this.flushBlock(); b = this.openBlock(); }
        def.last = h.nums[h.nums.length - 1];
        for (const n of h.nums) b.defs.set(n, def);
        b.line = def.line;
        if (h.and) b.filler = { which: /even/.test(h.and) ? 'even' : /odd/.test(h.and) ? 'odd' : /^ws/.test(h.and) ? 'ws' : /^rs/.test(h.and) ? 'rs' : 'every', from: h.nums[h.nums.length - 1], def };
        return;
      }
      this.flushBlock();
      if (name) { this.named.set(name, def); this.named.set(name.replace(/^(dec|inc)rease\b/, '$1'), def); }
      const count = Math.min(h.count || 1, 5000);
      for (let k = 0; k < count; k++) this.push({ op: 'row', def, num: null, label: def.label, line: def.line, last: k === count - 1 });
      if (over) this.push({ op: 'cycle', defs: [def], nums: null, last: 1, times: over.count ? over.count - 1 : null, until: over.until || null, ending: null, line: at.line, col: at.col, len: end - h.start });
      // "Next row and every foll alt row: purl" goes between the rows that follow
      if (h.and) this.alternate = def;
      else if (this.alternate && h.label === 'Next' && this.alternate.piece === this.piece) this.push({ op: 'row', def: this.alternate, num: null, label: this.alternate.label, line: this.alternate.line, last: false });
      if (h.and) def.piece = this.piece;
      this.lastDef = def;
    }
    parenNote(note, def) {
      if (/\brs\b|right side/.test(note)) def.side = 'RS'; else if (/\bws\b|wrong side/.test(note)) def.side = 'WS';
      const m = /^\s*(\d+)\s*sts?/.exec(note); if (m) def.assert = +m[1];
    }
  }
  const HEAD = Object.create(null);
  const NEXTHEAD = /^\s+(?:(?:row|round|rnd)s?\s+\d+(?:\s*[-,&]\s*\d+)*\s*(?:\([^)]{0,12}\)\s*)?:|next\s+(?:row|round|rnd)\s*(?:\([^)]{0,12}\)\s*)?:|\d+(?:st|nd|rd|th)\s+(?:row|round|rnd)\s*(?:\([^)]{0,12}\)\s*)?:)/;
  const side = s => !s ? null : /^\s*(?:ws|wrong)/.test(s) ? 'WS' : 'RS';
  const norm = s => s.trim().toLowerCase().replace(/^decreas(?:e|ing)\b/, 'dec').replace(/^increas(?:e|ing)\b/, 'inc').replace(/\s+/g, ' ');
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  function lastKeys(map) { return [...map.keys()]; }
  /** [1,2,3,7] -> "1-3, 7" */
  function brief(nums) {
    const out = [];
    for (let i = 0; i < nums.length && out.length < 8; i++) {
      let j = i;
      while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
      out.push(j > i ? nums[i] + '-' + nums[j] : '' + nums[i]);
      i = j;
    }
    return out.join(', ');
  }

  // ------------------------------------------------------------- row bodies
  Object.assign(Compiler.prototype, {
    /** Yarn mentioned at i ("with B", "in cream")? Creates undeclared yarns on demand. */
    yarnAt(L, i, end, loose) {
      const m = sticky(/(?:(?:the\s+)?(?:yarn|colou?r|col\.?|shade)\s+)?(main\s+colou?r|contrast(?:ing)?\s+colou?r(?:\s+\d)?|[a-z]+\d?)(?![a-z\d])/y, L.low.slice(0, end), i);
      if (!m) return null;
      const w = m[1].replace(/\s+/g, ' '), at = i + m[0].length - m[1].length, explicit = at > i;
      const ys = this.prog.yarns;
      let id = /^main/.test(w) ? 'MC' : /^contrast/.test(w) ? 'CC' + (/\d/.exec(w) || '') : w.toUpperCase();
      let k = ys.findIndex(y => y.id === id);
      if (w.length === 1 && !explicit) {
        // a lone lower-case letter followed by a word is an article, not a yarn
        const upper = L.text[at] >= 'A' && L.text[at] <= 'Z';
        if (!upper && /^\s+[a-z]/.test(L.low.slice(at + 1, end))) return null;
        if (k < 0 && !(upper || loose) || (k < 0 && !/[a-h]/.test(w))) return null;
      } else if (k < 0 && w.length > 2) {
        k = ys.findIndex(y => y.name && y.name.toLowerCase().split(/[^a-z]+/).includes(w));
        if (k < 0) { if (!COLOURS[w] || !loose) return null; id = w.toUpperCase(); }
      } else if (k < 0 && !/^(?:mc|cc\d?|[a-h])$/.test(w)) return null;
      if (k < 0) {
        if (ys.length >= 200) return null;
        if (!this.declared && ys.length === 1 && ys[0].auto && ys[0].unused) ys.pop();
        const color = COLOURS[w] || (ys.length === 0 ? PALETTE[0] : PALETTE[ys.length % PALETTE.length]);
        ys.push({ id, name: COLOURS[w] ? cap(w) : 'Yarn ' + id, color });
        k = ys.length - 1;
        if (this.declared) this.diag('info', this.at(L, at), w.length, 'Yarn ' + id + ' is not in the yarn list, so a colour was chosen for it.', 'yarn ' + id + ': ' + color);
      }
      return { yarn: k, end: i + m[0].length };
    },

    /** Parse stitches in L[a,b). -> {nodes, assert, known, unknown} ; diagnostics go to sink or straight out */
    parseBody(L, a, b, sink) {
      const out = { nodes: [], assert: null, known: 0, unknown: 0 };
      const report = sink ? d => sink.push(d) : d => this.diag(d.level, d.at, d.len, d.message, d.hint);
      const say = (level, i, len, message, hint) => report({ level, at: this.at(L, i), len, message, hint });
      // a stitch count at the very end of the row is a check, not an instruction
      const tail = ASSERT_TAIL.exec(L.low.slice(a, b));
      if (tail && !/\b(?:last|next|first|rep(?:eat)?|k|p|sl|slip|to)\s*$/.test(L.low.slice(a, a + tail.index)) && !/[([]\s*$/.test(tail[0]) &&
        (tail[0].match(/[([]/) ? /[)\]]/.test(tail[0]) : true)) {
        out.assert = Math.min(+tail[1], 1e6) * (/each|both/.test(tail[0]) ? 2 : 1); b = a + tail.index;
      }
      out.nodes = this.seq(L, a, b, 0, out, say);
      finishBare(out.nodes, 0);
      // "Next row: dec 8 sts." with nothing else said: spread over the row
      if (out.nodes.length === 1 && out.nodes[0].vague) { const v = out.nodes[0]; out.nodes[0] = { t: 'evenly', kind: v.vague, n: v.n, line: v.line, col: v.col, len: v.len }; }
      // "k7, k2tog around": the last stitch alone, or all of it? The machine takes what fits.
      const z = out.nodes[out.nodes.length - 1];
      if (z && z.t === 'rep' && z.loose && out.nodes.length > 1 && out.nodes.every(x => x === z || (x.t === 'st' && !x.to))) {
        out.alt = [{ t: 'rep', body: out.nodes.slice(0, -1).concat(z.body), times: null, to: z.to, line: z.line, col: z.col, len: z.len }];
      }
      return out;
    },

    seq(L, i, b, depth, out, say) {
      const src = L.low.slice(0, b), nodes = [];
      const add = (node, from, to) => {
        const at = this.at(L, from);
        node.line = at.line; node.col = at.col; node.len = to - from;
        if (node.off) say('error', from, to - from, node.a + ' sts are slipped onto the cable needle, but ' + node.off + ' are worked from it.', 'Both numbers should be the same.');
        nodes.push(node); out.known++;
        return node;
      };
      let m, bad = null;
      const endBad = () => {
        if (!bad) return;
        const word = L.text.slice(bad.a, bad.b).trim();
        let hint = null;
        for (const w of word.split(/\s+/)) { hint = suggest(w.replace(/[^a-z0-9&]/gi, '')); if (hint) break; }
        out.unknown += bad.n;
        say('error', bad.a, bad.b - bad.a, '"' + (word.length > 40 ? word.slice(0, 40) + '...' : word) + '" is not a stitch or instruction I know, so it was skipped.', hint ? 'Did you mean "' + hint + '"?' : null);
        bad = null;
      };
      let guard = 0;
      while (i < b && guard++ < 200000) {
        const c = src[i];
        if (/[\s,;.:&!+"']/.test(c)) { if (/[,;]/.test(c)) endBad(); i++; continue; }
        // ---- groups
        if (c === '*') { endBad(); i = this.star(L, i, b, depth, out, say, nodes); continue; }
        if (c === '(' || c === '[' || c === '{') { endBad(); i = this.group(L, i, b, depth, out, say, nodes); continue; }
        if (c === ')' || c === ']' || c === '}') {
          endBad(); say('warning', i, 1, 'This bracket was never opened.'); i++; continue;
        }
        if (c === 'r' && depth === 0 && !bad && nodes.some(x => USES.has(x.t)) && (m = sticky(/rep(?:eat)?(?:ing)?\b\.?\s*(?:(?:this|these|that|the|above|patt(?:ern)?|sequence|sts|stitches)\b\.?\s*)*(?=(?:to|until|till|across|around|all|x\s*\d|\d+\s*(?:more\s+)?times|once|twice)\b|[.;,)]?\s*$)/y, src, i))) {
          const k = nodes.map(x => x.t === 'rep' || isTurnNode(x)).lastIndexOf(true) + 1, part = nodes.splice(k), tl = this.tail(src, i + m[0].length, true);
          if (part.length) {
            finishBare(part, 1);
            nodes.push(Object.assign({ t: 'rep', body: part, times: null, to: null, line: part[0].line, col: part[0].col, len: part[0].len }, tl.times != null ? { times: Math.min(tl.times + 1, 100000), fit: !tl.more } : { to: tl.to || { kind: 'end', n: 0, open: true } }));
            if (tl.times != null && !tl.more) nodes[nodes.length - 1].times--;
            i = Math.max(tl.end, i + m[0].length); continue;
          }
        }
        const next = this.simple(L, src, i, b, add, nodes, say);
        if (next > i) { endBad(); i = next; continue; }
        m = sticky(NOISE, src, i);
        if (m) { i += m[0].length; continue; }
        m = sticky(/[a-z0-9&'\/.%\u0080-\uffff-]+|[^]/y, src, i);
        if (bad) { bad.b = i + m[0].length; bad.n++; } else bad = { a: i, b: i + m[0].length, n: 1 };
        i += m[0].length;
      }
      endBad();
      return nodes;
    },

    /** One non-group instruction at i. Returns the new position, or i when nothing matched. */
    simple(L, src, i, b, add, nodes, say) {
      let m, t;
      const at = re => sticky(re, src, i);
      // ---- colour
      if ((m = at(/(?:(?:change|switch|return|go\s+back)\s+to|with|using|in|join(?:\s+in)?|attach|pick\s*up)\s+(?:the\s+)?/y))) {
        const y = this.yarnAt(L, i + m[0].length, b, true);
        if (y) { add({ t: 'color', yarn: y.yarn }, i, y.end); return y.end; }
      }
      if ((m = at(/([a-z]{1,2}\d?)\s*:/y))) {
        const y = this.yarnAt(L, i, b, false);
        if (y) { add({ t: 'color', yarn: y.yarn }, i, y.end); return y.end + 1; }
      }
      // ---- keep the pattern going
      if ((m = at(R.knits)) || ((m = at(R.est)) && m[0].length)) {
        let e = i + m[0].length;
        const node = add({ t: 'est', strict: /\b(?:k|knits?|sts|stitches|p|purls?)\b.*\b(?:p|purls?|appear|present|they)\b/.test(m[0]), to: { kind: 'end', n: 0, open: true } }, i, e);
        if ((t = target(src, e))) { node.to = t.to; e = t.end; } else {
          const c = sticky(/\s*(?:(?:over|across|for)\s+)?(?:the\s+)?(?:next\s+)?(\d+)(?:\s*sts?\b)?(?!\s*(?:times|rows|rounds|x\b))/y, src, e);
          if (c) { node.n = num(c[1]); node.to = null; e += c[0].length; }
        }
        return e;
      }
      // "seed 4, k to last 4 sts, seed 4", "rib 20, m1, rib 20"
      if ((m = sticky(/(seed|moss|garter|gst|g-st|rib|st\s*st|stst)\s*(?:st(?:itch)?\b\.?\s*)?(\d+)(?:\s*sts?\b)?(?!\s*(?:rows?|rounds?|rnds?|times|cm|in\b|inch|"|x|\d|\.\d))/y, src, i))) {
        const w = m[1].replace(/\s/g, '');
        add(w === 'rib' ? { t: 'est', to: null, n: num(m[2]) } : { t: 'fabric', fabric: { name: /^s(?:eed|oss)|moss/.test(w) ? 'seed' : /^st/.test(w) ? 'stockinette' : 'garter' }, n: num(m[2]), to: null }, i, i + m[0].length);
        return i + m[0].length;
      }
      m = at(R.fabricPre);
      {
        const e0 = i + m[0].length, f = /^(?:k\s*\d|\d+\s*x|rev|st|double|moss|seed|garter|rib)/.test(src.slice(e0, e0 + 8)) ? findFabric(src.slice(e0, e0 + 60), true) : null;
        if (f && (m[0] || f.name !== 'rib' || !f.vague)) {
          let e = e0 + f.index + f.length;
          const node = add({ t: 'fabric', fabric: f, n: num(m[1]), to: m[1] ? null : { kind: 'end', n: 0, open: true } }, i, e);
          if ((t = target(src, e))) { node.to = t.to; node.n = null; e = t.end; } else {
            const c = sticky(/\s*(?:over|across|for)\s+(?:the\s+)?(?:next\s+)?(\d+)\s*sts?\b/y, src, e);
            if (c) { node.n = num(c[1]); node.to = null; e += c[0].length; }
          }
          return e;
        }
      }
      if (src[i] === 's' && /^s(?:lip|l)\b[^;.]{0,40}?(?:\bcn\b|cable\s*needle)/.test(src.slice(i, i + 80)) && (m = at(LONG_CABLE[0]))) { add(LONG_CABLE[1](m), i, i + m[0].length); return i + m[0].length; }
      // ---- needles, holders, edges
      if ((m = at(R.waste))) {
        add({ t: 'waste', n: Math.min(num(m[1] || m[2]) || 1, 500), again: !!m[3] }, i, i + m[0].length);
        return i + m[0].length;
      }
      if ((m = at(R.turnhold))) {
        add({ t: 'hold', n: num(m[1]), which: 'all', name: holderName(m[2], true), rest: true, half: true }, i, i + m[0].length);
        add({ t: 'turn' }, i, i + m[0].length);
        return i + m[0].length;
      }
      if ((m = at(R.ball2))) { add({ t: 'ball2' }, i, i + m[0].length); return i + m[0].length; }
      if (nodes.length && (m = at(R.dyo))) { const p = nodes[nodes.length - 1]; if (p.t === 'st') { p.dyo = /^\W*(?:\w+ )*?[([]?\s*p\s*1/.test(m[0].replace(/^\(?(?:(?:working|purling|knitting|work|and)\s+)*/, '')) ? 2 : 1; return i + m[0].length; } }
      if ((m = at(R.needleN)) && (m[2] || /:|needle|ndl/.test(m[0]))) {
        if (!m[2] && /^n/.test(m[0]) && !/^ne|^nd/.test(m[0]) && !/:/.test(m[0])) return i;
        add({ t: 'needle', k: m[1] ? +m[1] : { f: m[2][1] === 'i' ? 1 : m[2][1] === 'o' ? 4 : 5, s: 2, t: 3 }[m[2][0]] || +m[2][0] }, i, i + m[0].length); return i + m[0].length;
      }
      if (/chart/.test(src.slice(i, i + 60)) && (m = at(R.chart))) {
        const c = this.chart(m[2]);
        let e = i + m[0].length;
        if (!c) { say('error', i, m[0].length, 'There is no chart' + (m[2] ? ' "' + m[2].toUpperCase() + '"' : '') + ' in this pattern, so these stitches cannot be worked from it.', 'Write it as text: a line "chart A:", then one line of symbols for each row, the first row at the bottom.'); return e; }
        const node = add({ t: 'chart', chart: c, row: num(m[1] || m[3]), n: null, reps: null, to: { kind: 'end', n: 0, open: true } }, i, e);
        for (let g = 0; g < 2; g++) {
          const o = sticky(/\s*(?:over|across|on|for)\s+(?:the\s+)?(?:next\s+)?(\d+)\s*sts?\b/y, src, e);
          if (o) { node.n = +o[1]; node.to = null; e += o[0].length; continue; }
          const r = times(src, e);
          if (r) { node.reps = Math.min(r.times, 10000); node.to = null; e = r.end; const x = sticky(/\s*(?:across|around)\b(?:\s+(?:the\s+)?(?:row|round|rnd))?/y, src, e); if (x) e += x[0].length; continue; }
          t = target(src, e); if (t) { node.to = t.to; e = t.end; }
          break;
        }
        return e;
      }
      if ((m = sticky(yre('(?:place|put|slip|sl|leave)\\s+(?:the\\s+)?(?:next|last|rem(?:aining)?)\\s+(' + NUM + ')\\s*(?:' + STS + ')?\\s*(?:of\\s+(?:the\\s+)?(?:rnd|round)\\s*)?(?:and|&|\\+|plus|with)\\s+(?:the\\s+)?(?:first|next)\\s+(' + NUM + ')\\s*(?:' + STS + ')?\\s*(?:of\\s+(?:the\\s+)?(?:next\\s+|foll\\w*\\s+)?(?:rnd|round)\\s*)?(?:on|onto|to)\\s+(?:a\\s+|the\\s+|another\\s+)*' + HOLDER + NAME), src, i))) {
        add({ t: 'hold', n: (num(m[1]) || 0) + (num(m[2]) || 0), which: 'wrap', first: num(m[2]) || 0, name: holderName(m[3], true), worked: false, rest: false }, i, i + m[0].length);
        return i + m[0].length;
      }
      if ((m = at(R.hold))) {
        const which = /last/.test(m[1]) ? 'last' : /rem|all|rest|other|these|^\s*$/.test(m[1]) && !m[2] ? 'all' : 'next';
        const n = num(m[2]);
        if (n === 0) return i + m[0].length;
        add({ t: 'hold', n: which === 'all' ? null : n == null && which === 'next' && !/next|first/.test(m[1]) ? null : n || 1, which, name: holderName(m[4], true) || holderName(m[3]), worked: /\bworked\b/.test(m[0]), rest: which !== 'last' && /rem|other|rest/.test(m[1]), these: which === 'next' && /these/.test(m[1]) }, i, i + m[0].length);
        return i + m[0].length;
      }
      if ((m = at(R.resume))) { add({ t: 'resume', n: num(m[1]), name: holderName(m[4], true) || holderName(m[3]) || holderName(m[2]) }, i, i + m[0].length); return i + m[0].length; }
      if ((m = at(R.workheld)) || (m = at(R.workheld2))) {
        const e = i + m[0].length, n = num(m[2]);
        const r = add({ t: 'resume', n, name: holderName(m[4], true) || holderName(m[3]) }, i, e);
        add(m[1] === 'work' ? { t: 'est', heldFrom: r, to: null, n: null } : { t: 'st', s: m[1][0] === 'p' ? 'p' : 'k', heldFrom: r, n: n || 1 }, i, e);
        return e;
      }
      // "k 40 sleeve sts", "knit across the 72 front sts": from the needle, a holder or a finished piece
      if ((m = at(R.across))) {
        const e = i + m[0].length, who = m[3].trim().replace(/s$/, '');
        const r = add({ t: 'fetch', n: num(m[2]), name: who }, i, e);
        add(/^w/.test(m[1]) ? { t: 'est', heldFrom: r, to: null, n: num(m[2]) } : { t: 'st', s: m[1][0] === 'p' ? 'p' : 'k', heldFrom: r, n: num(m[2]) || 1 }, i, e);
        return e;
      }
      if ((m = at(R.resume2))) { add({ t: 'resume', n: num(m[1]), name: holderName(m[2]) }, i, i + m[0].length); return i + m[0].length; }
      if ((m = at(R.resume3))) { add({ t: 'resume', n: num(m[1]), name: holderName(m[2], true) }, i, i + m[0].length); return i + m[0].length; }
      if (/^(?:k|p|pick\s*up)[a-z]*\s[^,;.*]{0,44}?wrap/.test(src.slice(i, i + 64)) && ((m = at(STITCH[0][0])) || (m = at(STITCH[1][0])))) { add({ t: 'st', s: m[1], n: 1 }, i, i + m[0].length); return i + m[0].length; }
      if ((m = at(R.wraps))) return i + m[0].length;
      if ((m = at(R.pickup)) && (m[2] || m[3])) {
        const loc = pickupPlace(m[3] || '', L.text.slice(i, i + m[0].length));
        const purl = !!m[1] && m[1][0] === 'p';
        add({ t: 'pickup', n: num(m[2]), purl, edge: loc.edge, piece: loc.piece, what: loc.what, part: loc.part }, i, i + m[0].length);
        // "..., then 3 sts from the cast-on edge and 12 along the other side"
        const held = e => { let h; while ((h = sticky(FROM_HOLDER, src, e))) { add({ t: 'resume', n: num(h[1]), name: holderName(h[2]), exact: true }, e, e + h[0].length); add({ t: 'st', s: purl ? 'p' : 'k', n: num(h[1]) }, e, e + h[0].length); e += h[0].length; } return e; };
        let e = held(i + m[0].length), x;
        while ((x = sticky(PICK_MORE, src, e))) {
          const q = pickupPlace(x[2], L.text.slice(e, e + x[0].length));
          add({ t: 'pickup', n: num(x[1]), purl, edge: q.edge, piece: q.piece, what: q.what, part: q.part }, e, e + x[0].length); e += x[0].length;
          // "..., 10 from holder"
          e = held(e);
        }
        return e;
      }
      if ((m = at(R.tnbo))) { add({ t: 'graft', bindoff: true, name: holderName(m[1]) }, i, i + m[0].length); return i + m[0].length; }
      if ((m = at(R.graft))) { add({ t: 'graft', bindoff: false, name: holderName(m[1]) }, i, i + m[0].length); return i + m[0].length; }
      if ((m = at(R.bo))) {
        let e = i + m[0].length;
        if (num(m[1]) === 0) { add({ t: 'nothing' }, i, e); return e; }
        const node = add({ t: 'bo', n: num(m[1]), patt: /patt|\brib|\best|appear|\bset\b/.test(m[0]), purl: /purl|\bp-?wise|\bpw\b|in p\b/.test(m[0]), to: null }, i, e);
        if (node.n == null) { node.to = { kind: 'end', n: 0, open: true }; t = target(src, e); if (t) { node.to = t.to; e = t.end; } }
        const y = sticky(/\s*(?:with|in|using)\s+/y, src, e);
        if (y) { const q = this.yarnAt(L, e + y[0].length, b, true); if (q) { node.yarn = q.yarn; e = q.end; } }
        const late = sticky(/\s*,?\s*(?:in\s+(?:patt(?:ern)?|rib)\b|loosely)/y, src, e);
        if (late) { if (/patt|rib/.test(late[0])) node.patt = true; e += late[0].length; }
        return e;
      }
      if ((m = at(R.co)) && num(m[1]) === 0) { add({ t: 'nothing' }, i, i + m[0].length); return i + m[0].length; }
      if ((m = at(R.co))) { add({ t: 'co', n: orOne(m[1]) }, i, i + m[0].length); return i + m[0].length; }
      // ---- markers and turns
      if ((m = at(R.pm))) { add({ t: 'pm', name: m[1] || null, bor: /\b(?:beg|bor|start|round|rnd)/.test(m[0]) }, i, i + m[0].length); return i + m[0].length; }
      if ((m = at(R.sm))) { add({ t: 'sm', name: m[1] || null }, i, i + m[0].length); return i + m[0].length; }
      if ((m = at(R.rm))) { add({ t: 'rm' }, i, i + m[0].length); return i + m[0].length; }
      if ((m = at(R.wt))) { add({ t: 'wt' }, i, i + m[0].length); return i + m[0].length; }
      if ((m = at(R.slide))) { add({ t: 'slide' }, i, i + m[0].length); return i + m[0].length; }
      if ((m = at(R.stay))) { add({ t: 'stay' }, i, i + m[0].length); return i + m[0].length; }
      if ((m = at(R.turn))) { add({ t: 'turn' }, i, i + m[0].length); return i + m[0].length; }
      if ((m = at(R.ds))) { add({ t: 'ds' }, i, i + m[0].length); return i + m[0].length; }
      // ---- "dec 8 sts evenly", "inc 1 at each end", "inc in next st"
      let goal = null;
      if ((m = at(R.evenly3)) ? (goal = +m[2]) || true : (m = at(R.evenly)) || (m = at(R.evenly2))) {
        add(goal ? { t: 'evenly', kind: m[1], n: null, goal } : { t: 'evenly', kind: m[1], n: num(m[2]) || 1 }, i, i + m[0].length);
        // "knit, decreasing 8 sts evenly": the knit is how, not how many
        const p = nodes[nodes.length - 2];
        if (p && p.t === 'st' && (p.s === 'k' || p.s === 'p') && (p.bare || (p.to && p.to.kind === 'end'))) { nodes[nodes.length - 1].purl = p.s === 'p'; nodes.splice(nodes.length - 2, 1); }
        return i + m[0].length;
      }
      if ((m = at(R.ends))) { add({ t: 'ends', kind: m[1], n: num(m[2]) || 1, where: whereOf(m[3]) }, i, i + m[0].length); return i + m[0].length; }
      if ((m = at(R.inc1))) {
        const node = add({ t: 'st', s: m[1] === 'inc' ? 'kfb' : 'k2tog', n: num(m[2]) || 1, vague: !m[3] && num(m[2]) > 1 ? m[1] : undefined }, i, i + m[0].length);
        if (/^(?:each|every)$/.test(m[3] || '')) { node.n = 1; const r = { t: 'rep', body: [node], times: null, to: { kind: 'end', n: 0, open: true }, line: node.line, col: node.col, len: node.len }; nodes[nodes.length - 1] = r; }
        return i + m[0].length;
      }
      // ---- stitches
      for (const [re, build] of STITCH) {
        if (!(m = at(re)) || !m[0].length) continue;
        let e = i + m[0].replace(/\s+$/, '').length;
        const node = add(build(m), i, e);
        if (node.t === 'st' && node.bare) {
          t = target(src, e);
          if (t) { node.to = t.to; node.bare = 0; e = t.end; }
        }
        // "k3 A", "k2tog with B"
        const y = sticky(/\s*,?\s*(?:with|in|using)\s+|\s+/y, src, e);
        if (y && !(/,/.test(y[0]))) {
          const bareLetter = !/[a-z]/.test(y[0]);
          const q = this.yarnAt(L, e + y[0].length, b, !bareLetter);
          if (q && /^\s*(?:[,;:.)\]*(]|$|(?:then|and|x|rep|\d+\s*times|to|\d+\s*sts)\b)/.test(src.slice(q.end))) {
            node.yarn = q.yarn; e = q.end;
            if (node.bare && (t = target(src, e))) { node.to = t.to; node.bare = 0; e = t.end; }
          }
        }
        // "kfb in each st", "k1 in next 3 sts"
        const each = sticky(R.eachst, src, e);
        if (each && node.t === 'st') {
          e += each[0].length;
          const k = num(each[2] || each[3]);
          if (each[1] && !k) node.to = { kind: 'end', n: 0, open: true }; else if (k) node.n = node.n * k;
          node.bare = 0;
        } else if (!node.to && !node.bare && (t = target(src, e)) && !/^\s*,/.test(src.slice(e))) { node.to = t.to; e = t.end; }
        const r = times(src, e);
        if (r && !/^\s*,\s*(?:\d+|[a-z]+)\s*(?:sts|rows)/.test(src.slice(e))) {
          const k = Math.min(r.times + (r.more ? 1 : 0), 100000); e = r.end; node.bare = 0;
          if (node.t === 'st') node.n *= k; else wrapLast(nodes, k, null);
        }
        if (node.to && (node.t !== 'st' || !(node.s === 'k' || node.s === 'p' || node.s === 'sl' || node.s === 'ktbl' || node.s === 'ptbl'))) { const to = node.to; node.to = null; wrapLast(nodes, null, to); if (to.open) nodes[nodes.length - 1].loose = true; }
        node.len = Math.max(1, e - i);
        return e;
      }
      return i;
    },

    /** "(k2, p2) x 4", "[k1, yo, k1] in next st", "(88 sts)", "(see note)" */
    group(L, i, b, depth, out, say, nodes) {
      const src = L.low, open = src[i], close = open === '(' ? ')' : open === '[' ? ']' : '}';
      let d = 0, j = i;
      for (; j < b; j++) { if (src[j] === open) d++; else if (src[j] === close && --d === 0) break; }
      const closed = j < b;
      if (!closed) say('warning', i, 1, 'This bracket is never closed.');
      const inner = src.slice(i + 1, j), after = closed ? j + 1 : b;
      const as = ASSERT_PAREN.exec(inner);
      if (as && closed && (as[2] || /^[\s.;,)]*$/.test(src.slice(after, b))) && !/(?:dec|inc)/.test(inner)) { out.assert = Math.min(+as[1], 1e6); return after; }
      if (depth >= MAX_DEPTH) { say('error', i, 1, 'Brackets are nested too deeply to follow.'); return after; }
      if (/^\s*(?:rs|ws|right side|wrong side|\d+\s*sts?\s*(?:dec|inc|bound|cast|less|more)[^)]*|(?:dec|inc)[a-z']*\s*\d*\s*(?:sts?)?[^)]*(?:made|total)?|e\.?g\.?.*|see\b.*|note\b.*|if\b.*|i\.?e\.?.*|\d+|or\b.*|same\b.*|this\b.*|for\b.*|half\b.*|left\b.*|right\b.*|front\b.*|back\b.*|heel.*|instep.*|sleeve.*|gusset.*|yarn ?over.*|\d*\s*(?:rep|pattern).*)\s*$/.test(inner)) return after;
      // parse on trial: prose in brackets is a remark, not an error
      const trial = { nodes: [], assert: null, known: 0, unknown: 0 }, held = [];
      const body = this.seq(L, i + 1, closed ? j : b, depth + 1, trial, (...x) => held.push(x));
      if (trial.unknown && trial.unknown >= trial.known) {
        if (trial.known || suggest(inner.trim().split(/\s+/)[0].replace(/[^a-z0-9&]/g, ''))) held.forEach(x => say(...x));
        if (!trial.known) return after;
      } else held.forEach(x => say(...x));
      out.known += trial.known; out.unknown += trial.unknown;
      if (!body.length) return after;
      finishBare(body, 1);
      const at = this.at(L, i), pos = { line: at.line, col: at.col, len: after - i };
      let e = after;
      const dyo = sticky(DYO_AFTER, src.slice(0, b), e);           // "(k1, p1) into the double yo" works its two loops
      if (dyo) { nodes.push(Object.assign({ t: 'rep', body, times: 1, to: null }, pos)); return e + dyo[0].length; }
      const one = sticky(R.inst, src.slice(0, b), e);
      if (one && body.every(x => x.t === 'st' && /^(?:k|p|yo|ktbl|ptbl|sl)$/.test(x.s))) {
        const made = [];
        for (const x of body) for (let k = 0; k < Math.min(x.n, 30) && made.length < 30; k++) made.push(x.s);
        nodes.push(Object.assign({ t: 'st', s: 'multi', n: 1, made, yarn: body[0].yarn }, pos));
        e += one[0].length;
        if (/each/.test(one[0])) { wrapLast(nodes, null, { kind: 'end', n: 0, open: true }); return e; }
        const r = times(src.slice(0, b), e);
        if (r) { nodes[nodes.length - 1].n = Math.min(r.times, 100000); e = r.end; }
        return e;
      }
      const tail = this.tail(src.slice(0, b), e, false);
      nodes.push(Object.assign({ t: 'rep', body, times: tail.to ? null : tail.times == null ? 1 : Math.min(tail.times + (tail.more ? 1 : 0), 100000), to: tail.to || null }, pos));
      return tail.end;
    },

    /** "*k2, p2; rep from * to last 3 sts", "*k1, p1* x4", "**", and stars that are never repeated */
    star(L, i, b, depth, out, say, nodes) {
      const src = L.low.slice(0, b);
      let w = 1; while (src[i + w] === '*') w++;
      if (depth >= MAX_DEPTH) { say('error', i, w, 'Repeats are nested too deeply to follow.'); return b; }
      let j = -1, d = 0;
      for (let k = i + w; k < b; k++) {
        const c = src[k];
        if (c === '(' || c === '[') d++; else if (c === ')' || c === ']') { if (d > 0) d--; } else if (c === '*') {
          let v = 1; while (src[k + v] === '*') v++;
          if (d === 0 && v === w) { j = k; break; }
          k += v - 1;
        }
      }
      let bodyEnd, tailAt, written = true, m;
      const before = j >= 0 ? REPSTAR_BEFORE.exec(src.slice(i + w, j)) : null;
      if (before) {                                             // *...; rep from * TAIL
        bodyEnd = i + w + before.index; tailAt = j + w;
        const m2 = sticky(/\s*(?:(?:to|and|-)\s*\*+)?s?(?=[\s,;.)]|\d|$)/y, src, tailAt); if (m2) tailAt += m2[0].length;
      } else if (j >= 0) {                                      // *...* TAIL
        bodyEnd = j; tailAt = j + w;
        const r = sticky(R.repstar, src, tailAt); if (r) tailAt += r[0].length; else written = false;
      } else {                                                  // no second star: "*k2, p2, repeat to end"
        m = /[\s,;.]+rep(?:eat)?\b/.exec(src.slice(i + w));
        if (m) { bodyEnd = i + w + m.index; tailAt = bodyEnd; const r = sticky(R.repstar, src, tailAt); if (r) tailAt += r[0].length; } else {
          bodyEnd = tailAt = b;
          say('warning', i, w, 'This * has no "rep from *", so it is repeated to the end of the row.', '*k2, p2; rep from * to end');
        }
      }
      const tail = this.tail(src, tailAt, true);
      const body = this.seq(L, i + w, bodyEnd, depth + 1, out, say);
      finishBare(body, 1);
      const at = this.at(L, i);
      if (!body.length) return Math.max(tail.end, i + w);
      const node = { t: 'rep', body, times: null, to: null, line: at.line, col: at.col, len: Math.max(1, tail.end - i) };
      if (tail.to) { node.to = tail.to; if (tail.times != null) node.times = null; } else if (tail.times != null) {
        // "rep from * 3 times" means three MORE in most books and three in all
        // in some; the machine picks whichever fits the stitches on the needle.
        node.times = Math.min(tail.times, 100000);
        if (before || written) { if (tail.more) node.times++; else if (!tail.total) node.fit = true; } else if (tail.more) node.times++;
      } else node.to = { kind: 'end', n: 0, open: true };
      nodes.push(node);
      return Math.max(tail.end, i + w);
    },
    tail(src, i, star) {
      let e = i;
      const lead = sticky(/[\s,;.]*(?:(?:rep(?:eat)?(?:ed)?|work(?:ed)?|for|over|all)\b\s*)?(?:from\s+)?(?:\(\s*)?/y, src, e);
      const tries = [e, e + (lead ? lead[0].length : 0)];
      const other = star && sticky(/[\s,;.]*(?:for|on|across|over|along|with)\s+(?:the\s+)?(?:second|2nd|other|next)\s+(?:needles?|half|set\s+of\s+(?:sts|stitches)|side)\b/y, src, i);
      if (other) return { times: 1, more: true, end: i + other[0].length };
      for (const p of tries) {
        if (!star && /^[\s]*[,;.]/.test(src.slice(i, p + 1)) && !/rep|work/.test(src.slice(i, p))) continue;
        const r = times(src, p), t = r ? null : target(src, p);
        if (r) {
          // "twice, k3": fine. "4 times to marker": the target wins
          const t2 = target(src, r.end);
          if (t2 && !/^\s*,/.test(src.slice(r.end)) && t2.to.kind !== 'end') return { to: t2.to, end: t2.end };
          return { times: r.times, more: r.more, total: r.total, end: r.end };
        }
        if (t && (star || !/^\s*,/.test(src.slice(p)))) return { to: t.to, end: t.end };
      }
      return { end: e };
    }
  });

  function wrapLast(nodes, n, to) {
    const x = nodes[nodes.length - 1];
    nodes[nodes.length - 1] = { t: 'rep', body: [x], times: n, to, line: x.line, col: x.col, len: x.len };
  }
  const DYO_AFTER = /\s*in(?:to)?\s+(?:(?:each|every|the|next|both)\s+)*(?:double\s+(?:yo|yarn\s*-?\s*over)|yo\s*2|dyo)s?\b/y;
  const USES = new Set(['st', 'cable', 'rep', 'est', 'fabric', 'bo', 'evenly', 'ends', 'chart']);
  /** A bare "knit" that closes a row means the whole row; a bare "k" between others means one stitch. */
  function finishBare(nodes, depth) {
    let later = false, turned = false;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const x = nodes[i];
      if (x.t === 'turn' || x.t === 'wt') { turned = true; later = false; continue; }
      if (x.t === 'needle') { later = false; continue; }
      if (x.t === 'st' && x.bare) {
        let lead = i; while (lead > 0 && nodes[lead - 1].t !== 'needle') lead--;
        const first = !nodes.slice(lead, i).some(y => USES.has(y.t));
        if (!later && ((depth === 0 && (x.bare === 2 || first)) || (depth > 0 && turned && x.bare === 2))) x.to = { kind: 'end', n: 0, open: true };
        x.bare = 0;
      }
      if (USES.has(x.t)) later = true;
    }
  }
  function isTurnNode(x) { return x.t === 'turn' || x.t === 'wt'; }
  function holderName(s, named) {
    if (!s) return null;
    const said = /^\s*(first|last|other|next|second|both|main)\s*$/i.exec(s);
    if (named && said) return said[1].toLowerCase();              // "holder First" is a name; "the first 10 sts" is not
    const n = s.toLowerCase().replace(/\b(?:sts?|stitch(?:es)?|the|for|later|a|held|live|on|holder|needles?|now|use|of|next|first|last|remaining|rem|both|all|leave|number|no)\b/g, ' ').replace(/[^a-z0-9]+/g, '');
    return n || null;
  }
  function pickupPlace(s, raw) {
    const p = /from\s+(?:the\s+)?([\w' -]+?)\s*\.\s*((?:left|right)\s+(?:armhole|shoulder)|left|right|top|bottom|neck|cap|armhole)/i.exec(raw);
    if (p) return { edge: p[2].toLowerCase(), piece: p[1].trim() };
    const edge = /\bleft|2nd side|second side/.test(s) ? 'left' : /\bright/.test(s) ? 'right' : /bottom|cast\s*-?\s*on|\bco\b|lower/.test(s) ? 'bottom' : /\btop\b|bound|bind|cast\s*-?\s*off|upper|\bneck\s*edge/.test(s) ? 'top' :
      /around|neck|armhole|armscye|opening/.test(s) ? 'around' : /underarm|gap|thumb|between|corner/.test(s) ? 'gap' : /other|opposite/.test(s) ? 'other' : /side|flap|edge|selvedge|selvage|gusset/.test(s) ? 'side' : null;
    return { edge, piece: null, what: /\bneck/.test(s) ? 'neck' : null, part: /\bback\b/.test(s) ? 'back' : /\bfront\b|\bleft\b|\bright\b/.test(s) ? (/\bleft\b/.test(s) ? 'left' : /\bright\b/.test(s) ? 'right' : 'front') : null };
  }

  // -------------------------------------------------------- loose sentences
  const PICK_MORE = new RegExp('[\\s,;]*(?:(?:and|then|another|also)\\s+)*(' + NUM + ')\\s*(?:more\\s+)?' + STS + '?\\s*((?:along|from|across|around|at|down|up|over)\\s+(?:the\\s+)?(?:(?:[^,;.()\\[\\]*]|\\.(?=[a-z]))(?!holder|needle)){1,60})', 'y');
  const FROM_HOLDER = new RegExp('[\\s,;]*(?:(?:and|then|knit|k)\\s+)*(' + NUM + ')\\s*' + STS + '?\\s*(?:from|off|across)\\s+(?:the\\s+)?((?:(?!holder)[a-z]+\\s+){0,3}?)(?:st(?:itch)?\\s+)?holder\\b(?:\\s+(?:at|of|on)\\s+(?:the\\s+)?(?:back|front)(?:\\s+(?:of\\s+)?(?:the\\s+)?neck)?)?', 'y');
  const REVERSE = '(?:(?:and\\s+)?revers\\w+\\s+(?:(?:all|the|any|neck|front|of)\\s+)*shap\\w*|(?:as\\s+)?(?:a\\s+)?mirror(?:ed)?(?:\\s+image)?)';
  const S = {};
  const sx = (name, src) => { S[name] = new RegExp('(?:' + src + ')', 'y'); };
  const NEXTROWS = '(?:at\\s+)?(?:the\\s+)?(beg(?:inning)?|start|end|each\\s+end|both\\s+ends)\\.?\\s*(?:of\\s+)?(?:the\\s+)?(?:next|foll(?:owing)?|each\\s+of\\s+(?:the\\s+)?next)\\s*(' + NUM + ')?\\s*' + ROWW + '\\b';
  const WHERE = '(?:each\\s+(?:neck\\s+|front\\s+|armhole\\s+)?(?:end|side|edge)|both\\s+(?:ends|sides|edges)|either\\s+(?:end|side)|(?:the\\s+)?' + EDGE + '|beg(?:inning)?|start|end)\\b\\.?';
  const NTHW = '(?:other|alt(?:ernate)?\\b\\.?|\\d+(?:st|nd|rd|th)|second|third|fourth|fifth|sixth|eighth|tenth|twelfth)';
  const NAMED = '(?:(?:ws|rs|plain|purl|knit|dec|inc|rib)\\s+)*';
  const yre = s => new RegExp('(?:' + s + ')', 'y');
  const SHAPE_HEAD = yre('(dec(?:reas(?:e|ing))?|inc(?:reas(?:e|ing))?|bind(?:ing)?\\s*-?\\s*off|cast(?:ing)?\\s*-?\\s*o(?:ff|n)|bo|co)(?![a-z])\\.?\\s*(' + NUM + '|an?(?=\\s+st))?\\s*(?:(?:new|more)\\s+)?(?:' + STS + ')?\\s*,?\\s*(?:(?:at|on|in|from)\\s+)?(?:the\\s+)?(' + WHERE + ')');
  const SHAPE_AGAIN = yre('\\s*,?\\s*(?:(?:and|then|also)\\s+)*(' + NUM + ')\\s*' + STS + '\\s*(?:(?:at|on|in|from)\\s+)?(?:the\\s+)?(' + WHERE + ')?');
  const SCHED_SEP = yre('[\\s,]*(?:(?:and|then|&|of|on|at|in|the|it|for|to)\\b[\\s,]*)*[\\[(]?\\s*');
  const SCHED_LAST = yre('last\\s+' + NAMED + ROWW + '\\b');
  const SCHED_NEXT = yre('next\\s*(?:(' + NUM + ')\\s+)?(?:(rs|ws)\\s+)?(?:' + ROWW + '\\b|(?=(?:and|&|,|then)))');
  const SCHED_FOLLN = yre('(?:foll(?:owing)?\\.?|next)\\s+(' + NUM + ')\\s+(' + NTHW + ')?\\s*(?:foll(?:owing)?\\.?\\s+)?(rs|ws)?\\s*' + ROWW + '\\b');
  const SCHED_NTH = yre('(\\d+(?:st|nd|rd|th))\\s*(?:' + ROWW + '\\b)?');
  const SCHED_TIMES = yre('(' + NUM + '(?=\\s*(?:times|x\\b))|once\\b|twice\\b)\\s*(?:times|x\\b)?(?:\\s*(?:on|at|in|,)?\\s*(?:every|each)\\s+(?:foll(?:owing)?\\.?\\s+)?(' + NTHW + '|\\d+(?=\\s+' + ROWW + '))?\\s*(?:foll\\w*\\.?\\s+)?(rs|ws)?\\s*' + ROWW + '\\b)?');
  const SCHED_EVERY = yre('(?:(?:every|each)\\s+(?:foll(?:owing)?\\.?\\s+)?|foll(?:owing)?\\.?\\s+)(' + NTHW + '|\\d+(?=\\s+' + ROWW + '))?\\s*(?:foll(?:owing)?\\.?\\s+)?(rs|ws)?\\s*(?:' + ROWW + '\\b)?');
  const SCHED_THIS = yre('(?:(?:this|same|that|each)\\s+)?' + ROWW + '\\b');
  const TIMES_AFTER = yre('[\\s,)\\]]*(?:(?:for\\s+)?(?:a\\s+total\\s+of\\s+)?(' + NUM + ')\\s*(?:(?:more|further)\\s+)?(?:times\\b|x\\b)|(once|twice)\\b)(?:\\s*(?:more|in\\s+all|in\\s+total|altogether)\\b)?');
  const REPFROM = /rep(?:eat)?(?:ing)?\.?\s+(?:(?:from|between)\s+)?\*+(?:\s*(?:to|-|and|until)\s*\*+)?/y;
  const NOTPIECE = /\bshap|^(?:to\s+fit|chest|bust|length|width|divide|turn|begin|work|next|start|note|notes|pattern|instructions|directions|to\s+finish|finishing|making\s+up|abbreviations|materials|decreases?|increases?|set-?\s*up)\b|\b(?:decreases|increases|opening)$/i;
  sx('caston', '(?:(?:using|with)\\s+(?:the\\s+)?[a-z -]{3,40}(?:method|cast\\s*-?on)\\s*,?\\s*)?(?:loosely\\s+)?(?:cast\\s*-?\\s*on|co)(?![a-z])\\s*(?:loosely\\s+)?(?:a\\s+(?:total\\s+)?(?:multiple\\s+)?of\\s+)?(' + NUM + ')\\s*(?:(?:new|more)\\s+)?(?:' + STS + ')?');
  sx('join', '(?:(?:pm|place\\s+(?:a\\s+)?marker)[^.;]*?(?:\\band|,)\\s+|taking\\s+care[^.;]*?,\\s*)?(?:re-?\\s*)?join(?:ing)?\\b(?!\\s+(?:in\\s+)?(?:the\\s+)?(?:new\\s+)?(?:yarn|colou?r|mc|cc\\d?|[a-h](?![a-z])))(?:\\s+(?:in|to|for|into|and|work|working)\\s+(?:(?:the|a|in|work|working|be|begin|knit|knitting|start|join|joining)\\s+)*(?:rounds?|rnds?|circle|ring|tube)\\b\\.?)?(?:\\s*,?\\s*(?:being|taking|be)\\s+care[^.;]*|\\s*,?\\s*(?:careful|without|making|do\\s+not)[^.;]*)?');
  sx('flat', '(?:(?:now|from here|continue|cont|work(?:ing|ed)?|begin|start|you will|is|are)\\s+)*(?:(?:work(?:ing|ed)?|knit(?:ting|ted)?)\\s+)?(?:(?:back\\s+and\\s+forth|flat)\\b[^.;]*|in\\s+rows\\b[^.;]*)');
  sx('rep', '(?:then\\s+)?(?:rep(?:eat)?(?:ing)?|work|cont(?:inue|inuing)?\\s+(?:to\\s+)?(?:rep(?:eat)?(?:ing)?|work(?:ing)?))\\b\\.?\\s*(?:the\\s+)?(?:(?:last|prev(?:ious)?|these|those|foregoing|above)\\s*(' + NUM + ')?\\s*(rows?|rounds?|rnds?)\\b|(?:rows?|rounds?|rnds?|r)\\s*(' + LIST + ')(?:\\s*\\([^)]*\\))?|(\\d+(?:st|nd|rd|th)(?:[\\s,&-]+(?:(?:and|to)\\s+)?\\d+(?:st|nd|rd|th))*)\\s+(?:rib(?:bing)?\\s+|patt(?:ern)?\\s+)?' + ROWW + '\\b)');
  sx('rep2', '(?:rows?|rounds?|rnds?)\\s*(' + LIST + ')(?=\\s*(?:once|twice|x\\s*\\d|' + NUM + '\\s+(?:more\\s+)?times))');
  sx('repNamed', '(?:then\\s+)?(?:rep(?:eat)?(?:ing)?|work)\\b\\.?\\s*(?:the\\s+|a\\s+)?((?:(?!rows?\\b|rounds?\\b|rnds?\\b|every|until)[a-z][a-z-]*\\s+){1,3}?)(row|round|rnd)s?(?:\\s*(' + LIST + '|[a-d])(?![a-z\\d]))?(?=\\s*(?:$|[.;,(]|on\\b|every|\\d|once|twice|until|till|a\\s+total|x\\s*\\d|' + NUM + '\\s))');
  sx('every', '\\s*,?\\s*(?:and\\s+|then\\s+)*(?:on\\s+|at\\s+)?(?:every|each)\\s+(?:foll(?:owing)?\\.?\\s+)?(?:(other|alt(?:ernate)?\\.?|\\d+(?:st|nd|rd|th)|second|third|fourth|fifth|sixth|eighth|tenth|twelfth)\\s*)?(?:foll(?:owing)?\\s+)?(rs|ws)?\\s*' + ROWW + '\\b');
  sx('nrows', '(?:work\\s+(?:in\\s+)?)?(knit(?:ting)?|purl(?:ing)?|work|k|p|rib)(?:\\s+|(?=\\d))(?:(even|straight|plain|in\\s+patt(?:ern)?)\\s+)?(?:for\\s+)?(?:(?:the\\s+)?next\\s+|another\\s+)?(' + NUM + ')\\s+(?:(more|further|additional)\\s+)?(?:(rs|ws)\\s+)?(?:plain\\s+)?(rows?|rounds?|rnds?)\\b');
  sx('nrows2', '(' + NUM + ')\\s+(?:more\\s+)?(rows?|rounds?|rnds?)\\s+(?:of\\s+|in\\s+)?(knit|purl|plain)?\\b');
  sx('icord', '(?:work|knit|make)?\\s*(?:(?:an?|the)\\s+)?(?:(?:length\\s+of\\s+)?[\\d.\\s\\/\\u00bc-\\u00be]+-?\\s*(?:cms?|ins?|inch(?:es)?|")\\s*(?:of\\s+|long\\s+)?)?(?:(\\d+)\\s*-?\\s*st(?:itch)?\\s+)?(?:applied\\s+|attached\\s+)?i\\s?-?\\s?cord\\b([^.;]*)');
  sx('lasteven', '(?:and\\s+)?(inc|dec)(?:reas(?:e|ing))?\\s*(' + NUM + ')\\s*(?:' + STS + ')?\\s*(?:evenly|spaced)?[^.;(]*?\\b(?:across|on|in|over|during|along)\\s+(?:the\\s+)?last\\s+' + NAMED + ROWW + '\\b');
  sx('together', '(?:and\\s+|but\\s+)?at\\s+the\\s+same\\s+time\\b\\s*,?(?:\\s*and\\b)?|(?:whilst|while)(?=\\s+(?:dec|inc|bind|cast|shap))');
  sx('match', '(?:complete|work|finish|knit|make|shape)\\s+(?:(?:the\\s+)?(?:second|other|2nd|left|right|this|opposite|rem(?:aining)?)\\s+(?:neck\\s+|front\\s+)?(?:side|half|shoulder|sts)\\s*(?:of\\s+(?:the\\s+)?(?:neck|front)\\s*)?)?(?:to\\s+(?:match|correspond(?:\\s+(?:with|to))?)|(?:(?:exactly\\s+)?as|the\\s+same\\s+as|same\\s+as|like)(?:\\s+(?:given|worked|written))?(?:\\s+for)?(?=\\s+(?:the\\s+)?(?:first|other|1st|(?:left|right)\\s+(?:side|half|shoulder|neck))\\b))(?:\\s+(?:the\\s+)?(?:first|other|1st|left|right)\\b(?:\\s+(?:neck\\s+|front\\s+)?(?:side|half|shoulder|one)\\b)?(?:\\s+of\\s+(?:the\\s+)?(?:neck|front))?)?(?:\\s*,?\\s*(?:but\\s+)?' + REVERSE + ')?');
  sx('only', '(?:(?:cont(?:inu(?:e|ing))?|work(?:ing)?|complet(?:e|ing)|proceed(?:ing)?)\\s+)*(?:on|with|over)\\s+(?:only\\s+)?(?:these|this|the\\s+(?:first|last|rem\\w*)|first|last|those)\\s+(?:set\\s+of\\s+)?(' + NUM + ')?\\s*(?:sts?|stitches|side)\\b(?:\\s+only)?(?:\\s*,?\\s*(?:for|to\\s+(?:complete|form))\\s+(?:the\\s+)?[^,;.]*)?');
  sx('mark', '(?:(?:place|put|pm|insert)\\s+(?:an?\\s+)?(?:markers?|coloured\\s+threads?|threads?)?|mark)\\s*(?:at|on)?\\s*(?:each|both)\\s+(?:ends?|sides?)\\b[^.;,]*|(?:place|put)\\s+(?:markers?)\\s+(?:for|to\\s+mark)\\s+(?:the\\s+)?(?:armholes?|underarms?|sleeves?)[^.;,]*');
  sx('taper', '(?:cont(?:inu(?:e|ing))?|keep)\\s+(?:to\\s+)?(?:dec(?:reas(?:e|ing))?|inc(?:reas(?:e|ing))?)\\s+(?:' + NUM + '\\s*)?(?:' + STS + '\\s+)?(?:(?:at|in|on|either\\s+side\\s+of|each\\s+side\\s+of|before\\s+and\\s+after)\\s+)(?:(?:the|each)\\s+)*(?:(?:same|centre|center|middle|central|marked)\\b\\s*(?:places?|positions?|points?|' + STS + ')?)[^.;]*|(?:cont(?:inu(?:e|ing))?|keep|proceed|dec(?:rease|reasing)?|rep(?:eat)?)\\s+(?:to\\s+)?(?:(?:dec(?:reas(?:e|ing))?|inc(?:reas(?:e|ing))?|work(?:ing)?|shap(?:e|ing))\\s+)*(?:(?:the\\s+)?crown\\s+)?(?:in\\s+)?(?:(?:this|that|the\\s+same)\\s+(?:way|manner|fashion)|like\\s+(?:this|that|so)|as\\s+(?:set|est(?:ablished|\\.)?|before))\\b[^.;]*');
  sx('whenmeas', 'when\\s+(?:the\\s+|your\\s+)?[a-z ]{2,30}?\\s+(?:measures?|is)\\s+[^,;:.]*(?:\\d\\.\\d[^,;:.]*)?\\s*[,:]');
  sx('chartrows', '(?:(?:work(?:ing)?|knit|follow(?:ing)?|cont(?:inue)?)\\s+)*(?:(?:from|in)\\s+)?(?:all\\s+)?(?:' + ROWW + '\\s*(' + LIST + ')\\s+(?:of|from)\\s+)?(?:the\\s+)?chart\\b(?:\\s+(?!rows?\\b|rnds?\\b|rounds?\\b|once|twice|for\\b|over|across|to\\b)([a-z0-9]{1,12})(?![a-z0-9]))?(?:\\s+(?:over|across)\\s+(?:all|the\\s+whole)\\s+(?:the\\s+)?(?:' + STS + '|row|rnd|round))?(?:\\s*,?\\s*(?:for\\s+)?' + ROWW + '\\s*(' + LIST + '))?(?:\\s*,?\\s*(?:(' + NUM + ')\\s+(?:more\\s+)?times|(once|twice))(?!\\s*(?:across|around)))?(?:\\s*(?:(?:' + NUM + '\\s+times\\s+)?(?:across|around|to\\s+(?:the\\s+)?end|repeating\\s+(?:it\\s+)?(?:across|around|to)\\b)[^.;,]*))?');
  sx('another', '(?:make|knit|work|repeat\\s+for)\\s+(?:a\\s+|the\\s+|your\\s+)?(?:second|another|other|2nd|one\\s+more)\\s+(?:([a-z]+)\\b\\s*)?(?:(?:in\\s+)?the\\s+same(?:\\s+(?:way|manner|as\\s+(?:the\\s+)?first(?:\\s+\\w+)?))?|to\\s+match(?:\\s+(?:the\\s+)?first)?|as\\s+(?:the\\s+|for\\s+(?:the\\s+)?)?first(?:\\s+\\w+)?|alike|exactly|like\\s+(?:the\\s+|this\\s+)?(?:first|one))?(?:\\s*,?\\s*(?:but\\s+)?' + REVERSE + ')?(?=\\s*(?:$|[.;,(]))');
  sx('evenrow', '(?:(?:knit|purl|work)\\s+(?:1|one)\\s+(?:row|round|rnd)\\s*,?\\s*)(inc|dec)(?:reas)?(?:e|ing)?\\s*(' + NUM + ')\\s*(?:' + STS + ')?\\s*(?:evenly|spaced)[^.;(]*');
  sx('evenrow2', '(inc|dec)(?:reas)?(?:e|ing)?\\s*(' + NUM + ')\\s*(?:' + STS + ')?\\s*(?:evenly|spaced)[^.;(]*\\b(?:row|round|rnd)\\b[^.;(]*');
  sx('draw', '(?:(?:break|cut)\\s+(?:off\\s+)?(?:the\\s+)?(?:working\\s+)?(?:yarns?|wool|[a-z]\\b)?[^.;]*?\\b(?:and|then|,)\\s*)?(?:using\\s+(?:a\\s+)?(?:tapestry|darning|yarn)[^,.;]*,?\\s*)?(?:(?:draw|pull|thread|run|pass|weave|slip|gather)\\s+[^.;]*?\\b(?:through|thru|thro)\\b[^.;]*|gather\\s+(?:up\\s+)?(?:the\\s+)?(?:rem(?:aining|\\.)?\\s+)?sti?t?c?h?e?s\\b[^.;]*)|gather\\s+(?:the\\s+)?(?:rem(?:aining)?\\s+)?sts[^.;]*|(?:close|cinch)\\s+(?:the\\s+)?(?:top|crown|hole|toe)[^.;]*');
  sx('brk', '(?:break|cut)\\s+(?:off\\s+)?(?:the\\s+)?(?:working\\s+)?(?:yarns?|wool|mc|cc\\d?|[a-h](?![a-z])|colou?r\\s+[a-z\\d]+)(?:\\s+and\\s+(?:mc|cc\\d?|[a-h](?![a-z])))?(?:[\\s,]*leaving[^.;]*)?');
  sx('rejoin', '(?:(?:with|w\\/)\\s+(?:the\\s+)?(rs|ws|right\\s+side|wrong\\s+side)\\s+(?:facing(?:\\s+you)?|of[^,;.]*facing)\\s*,?\\s*(?:and\\s+)?)?(?:re-?\\s*(?:attach|join)|join|attach)\\s+(?:the\\s+)?(?:new\\s+)?yarn\\b(?!\\s+[a-z]\\s*(?:[,;.]|$))(?:(?!\\b(?:and|then)\\s+(?:pick|k|p|work|cast|bind|bo\\b|dec|inc))[^.;,])*|return\\s+to\\s+(?:the\\s+)?(?:rem(?:aining)?|other|held)\\s+(?:\\d+\\s+)?(?:sts|stitches|side)[^.;,]*');
  sx('facing', '(?:with\\s+)?(?:the\\s+)?(rs|ws|right\\s+side|wrong\\s+side)\\s+(?:of\\s+[^,;.]*)?facing(?:\\s+you)?\\s*,?');
  sx('sew', '(?:sew|seam|join|close|stitch|mattress\\s+stitch)\\s+(?:up\\s+)?(?:the\\s+)?([^.;]*)');
  sx('assert', '(?:(?:you\\s+(?:should\\s+)?(?:will\\s+)?(?:now\\s+)?have|there\\s+(?:should\\s+(?:now\\s+)?be|are(?:\\s+now)?|will\\s+be)|total\\s*(?:of|:)?|=)\\s*)(?:a\\s+total\\s+of\\s+)?(\\d+)\\s*(?:sts?\\b\\.?|stitch(?:es)?\\b|in\\s+total\\b)[^.;]*|(\\d+)\\s*(?:sts?\\b\\.?|stitch(?:es)?\\b)(?:\\s*(?:rem(?:ain(?:ing)?)?|left|total|on\\s+(?:the\\s+)?needles?|now))*\\s*(?=[.;,)]|$)');
  const PROSE = new RegExp('(?:weave|fasten|block\\b|finishing|finish\\b|secure|enjoy|stuff|wash|steam|press\\b|leave\\s+(?:a\\s+)?(?:\\d+|long|tail)|turn\\s+(?:the\\s+)?(?:work\\s+)?(?:right|inside)|do\\s+not|don\'t|dont\\b|' +
    'worked|being|taking\\s+care|note|see\\b|divide|check|try\\b|you\\b|your\\b|this\\b|these\\b|it\\b|if\\b|when\\b|for\\s+(?:the\\s+)?[a-z]|shape\\b|shaping|make\\s+(?:a\\s+|the\\s+)?(?:second|another|other|same|\\d)|pull\\s+(?:tight|snug)|' +
    '(?:change|switch|return|go)(?:\\s+back)?\\s+to\\s+(?:the\\s+)?(?:larger|smaller|bigger|dpn|double|circular|straight|size|us\\b|[\\d.]+)|(?:using|with|on|use)\\s+(?:the\\s+|a\\s+|set\\s+of\\s+|your\\s+)?(?:larger|smaller|bigger|dpn|double|circular|straight|size|us\\b|[\\d.]+\\s*mm)[^,;.]*' +
    '|the\\b|all\\s+(?:sizes|other)|begin|beg\\b|at\\s+the\\s+same|repeat\\s+for|rep\\s+for|work\\s+(?:the\\s+)?(?:second|other|same|as\\s+for|right|left)|sizes?\\b|to\\s+(?:finish|make|fit)|arrange|distribute|divided?\\b|lay\\b|attach\\b|trim|sew\\b|remove\\s+waste|tie\\b|repeat\\s*$|heel\\b|toe\\b|foot\\b|crown\\b|body\\b|leg\\b|cuff\\b)', 'y');

  /** "until piece measures 10 cm", "for 5 cm", "until 8 sts remain", "to row 20" somewhere in s. */
  function untilOf(s) {
    let m;
    m = new RegExp('(?:until|till)\\s+(?:there\\s+(?:are|is)\\s+|you\\s+have\\s+)?(?:only\\s+)?(' + NUM + ')\\s*(?:[a-z]+\\s+)?' + STS + '\\s*(?:(?:rem(?:ain(?:ing|s)?)?|left|are)\\s*)?(between\\s+(?:the\\s+)?(?:gusset\\s+)?markers?|(?:in|for)\\s+(?:the\\s+)?(?:thumb|gusset)[a-z ]*|un-?wrapped[^,;.()]*|between\\s+(?:the\\s+)?(?:wraps?|wrapped)[^,;.()]*)').exec(s);
    if (m) return { kind: /marker|gusset|thumb/.test(m[2]) ? 'between' : 'unwrapped', n: num(m[1]), index: m.index, length: m[0].length };
    m = new RegExp('(?:until|till|to)\\s+(?:there\\s+(?:are|is)\\s+|you\\s+have\\s+)?(?:only\\s+)?(' + NUM + ')\\s*' + STS + '\\s*(?:(?:rem(?:ain(?:ing|s)?)?|left|on|in|are|total)\\b[^,;.]*)?').exec(s);
    if (m && /until|till/.test(m[0])) return { kind: 'sts', n: num(m[1]), index: m.index, length: m[0].length };
    m = /(?:until|till)\s+[^.;]*?\b(?:measures|matches|is|reaches|to\s+match)\s+(?:the\s+)?(?:same\s+(?:length\s+)?(?:as\s+)?)?(?:for\s+)?(?:the\s+)?([a-z][a-z ]*?)\s+(?:to|at|before)\s+(?:the\s+)?(?:(?:start|beg\w*|first\s+row)\s+of\s+)?(?:the\s+)?(armhole|underarm|shoulder|neck)s?(?:\s+shaping)?/.exec(s);
    if (m) return { kind: 'match', piece: m[1].trim(), at: /arm/.test(m[2]) ? 'armhole' : m[2], index: m.index, length: m[0].length };
    m = new RegExp('(until|till|to|for|when)\\s+(?:a\\s+length\\s+of\\s+)?((?:[a-z\'-]+\\s+){0,6}?)(?:(measures?|measuring|is|reaches|are|meas)\\s*)?((?:(?:about|approximately|approx\\.?|a\\s+total\\s+of|another|a\\s+further|an?|additional|further|at\\s+least|roughly)\\s+)*)' + LEN + '((?:\\s*(?:\\/|or|\\()\\s*' + LEN + '\\)?)?)(\\s*(?:more|longer|long|wide|in\\s+length|in\\s+total|less|shorter)\\b)?(?:\\s*(?:from|above|past|after|beyond)\\s+([^,;.()]*))?').exec(s);
    if (m) {
      const from = m[11] || '', suffix = m[10] || '';
      const more = /another|further|additional/.test(m[4]) || /more/.test(suffix) || (/^for/.test(m[1]) && !m[3]);
      return {
        kind: 'measure', cm: Math.min(toCm(m[5], m[6]), 1000), more, from: more ? 'here' : !from && /armhole|yoke|\bcap\b|neck|flap|heel|foot|thumb|gusset|hand|border|edging|strap/.test(m[2]) ? 'mark' : !from || /beg|cast|\bco\b|start|bottom|hem|edge/.test(from) ? 'start' : 'mark', what: /armhole/.test(m[2]) ? 'armhole' : undefined, index: m.index, length: m[0].length
      };
    }
    m = /(?:until|till)\s+(?:(?:all|each|every)\s+)?(?:of\s+)?(?:the\s+)?(?:wraps?|wrapped\s+(?:sts?|stitch(?:es)?)|double\s+(?:sts?|stitch(?:es)?)|ds)\s+(?:(?:have|has|are|is)\s+)?(?:all\s+)?(?:been\s+)?(?:worked|knit\w*|picked\s+up|resolved|used|closed|gone)\b[^,;.()]*/.exec(s);
    if (m) return { kind: 'wraps', index: m.index, length: m[0].length };
    m = /(?:until|till)\s+(?:all\s+(?:(?:of\s+)?(?:the\s+)?(?:heel|side|toe|remaining|rem|unworked)?\s*(?:sts?|stitches)\s+)?(?:(?:have|has|are|is)\s+)?(?:been\s+)?(?:worked|used(?:\s+up)?|consumed)|(?:no\s+(?:more\s+)?(?:unworked\s+)?(?:sts?|stitches)\s+(?:are\s+left|remain|left)|there\s+are\s+no\s+more\s+(?:unworked\s+)?(?:sts?|stitches)))[^,;.()]*/.exec(s);
    if (m) return { kind: 'worked', index: m.index, length: m[0].length };
    m = /(?:until|till)\s+(?:(?:the|your|it|piece|work|blanket|square|cloth|garment)\s+)*(?:is\s+|forms?\s+|makes?\s+)?(?:an?\s+)?(?:perfect\s+)?square\b/.exec(s);
    if (m) return { kind: 'square', index: m.index, length: m[0].length };
    m = new RegExp('(?:until|till)\\s+(?:(?:there\\s+are|(?:you|u)\\s*(?:\'ve|have|ve)?|a\\s+total\\s+of|(?:have\\s+)?(?:worked|knit(?:ted)?|completed|done|got))\\s+)*(' + NUM + ')\\s+(?:rows|rounds|rnds)\\b[^,;.()]*').exec(s);
    if (m) return { kind: 'row', n: num(m[1]), index: m.index, length: m[0].length };
    m = /(?:through|thru|to|until|up to)\s+(?:the\s+)?(?:end\s+of\s+)?(?:row|round|rnd)\s+(\d+)/.exec(s);
    if (m) return { kind: 'row', n: +m[1], index: m.index, length: m[0].length };
    return null;
  }
  function endingOf(s) {
    const m = /\b(?:end(?:ing)?|finish(?:ing)?)\s+(?:with|after|on|having\s+worked)?\s*(?:an?\s+|the\s+)?(?:(rs|ws|right\s+side|wrong\s+side|purl|knit)\s*)?(?:(?:row|round|rnd)?\s*(\d+)|(facing\s+for\s+(?:the\s+)?next\s+row)|row|round|rnd)?/.exec(s);
    if (!m) return null;
    let sd = m[1] ? (/^w|purl/.test(m[1]) ? 'WS' : 'RS') : null;
    if (m[3] && sd) sd = sd === 'WS' ? 'RS' : 'WS';
    return { side: sd, row: m[2] ? +m[2] : null, index: m.index, length: m[0].length };
  }

  Object.assign(Compiler.prototype, {
    /** Everything that is not a headed row. Works clause by clause so "CO 88, join, knit 4 rounds" is three steps. */
    sentence(L, a, b) {
      const low = L.low;
      let i = a, guard = 0;
      if (this.isHeading(L, a, b) || this.makingUp(L, a, b)) return;
      // the first line of a pattern is its name
      if (!this.piece && !this.titled && a === 0) {
        this.titled = true;
        const t = /^\s*([^.:;*()[\]\d]{3,60}?)\s*(?:\([^)]*\)\s*)?$/.exec(L.text);
        if (t && /^["']?[A-Z]/.test(t[1]) && !/^(?:cast|co|knit|purl|work|with|using|join|make|begin|start)\b/i.test(t[1])) { if (!this.prog.title) this.prog.title = t[1]; return; }
      }
      const stripes = this.stripes(L, a, b);
      if (stripes && stripes.done) return;
      if (stripes) {
        // "alternate A and B every row for 4 rows": what is left says how long
        const left = /^(\s*)(?:for|until|till)\b/.exec(L.low.slice(a, b));
        if (left && left[1].length > 5) L.low = L.low.slice(0, a) + ' work' + L.low.slice(a + 5);
        const from = (this.flushBlock(), this.piece ? this.piece.steps.length : 0), at = this.at(L, a);
        if (/[a-z]/.test(L.low.slice(a, b))) this.sentence(L, a, b);
        const made = this.piece ? this.piece.steps.slice(from).filter(x => /^(?:rows|cycle|loop|every|shape|together|chartrows)$/.test(x.op)) : [];
        if (made.length) for (const s of made) s.stripe = stripes;
        else if (this.piece) this.push({ op: 'stripe', stripe: stripes, line: at.line, col: at.col, len: b - a });
        else this.stripeSoon = stripes;
        return;
      }
      // "Thumb: place 13 held sts ..."
      const label = sticky(/\s*([a-z][a-z '&-]{2,30}?)\s*(\([^)]*\)\s*)?:\s+(?=\S)/y, low.slice(0, b), i);
      if (label && !/\bseparately\b|\bonly\b|\b(?:knit|purl|k|p|sts?|rep(?:eat)?|yo|turn)\b/.test(label[1])) {
        if (!NOTPIECE.test(label[1])) this.setHeading(cap(L.text.slice(a, a + label[0].length).replace(/\([^)]*\)/, '').replace(/[:\s]+$/, '').trim()), label[2] || '');
        i += label[0].length;
      } else {
        // "Heel flap is worked over 32 sts: K32, turn": what comes before the colon introduces the work
        const lead = sticky(/\s*([a-z][^:.;*]{8,120}?)\s*:\s+(?=(?:k|p|sl|yo|\*|\(|\[)[\d\s*(\[]|\*|knit|purl|slip)/y, low.slice(0, b), i);
        if (lead && !/\b[kp]\d|\b(?:to|last)\s*$/.test(lead[1]) && !/^(?:knit|purl|k|p|work|rep|cast|bind)\b/.test(lead[1].trim())) i += lead[0].length;
      }
      // seams are written with a full stop inside the names
      const start = this.steps0 = this.piece ? this.piece.steps.length : 0;
      let miss = -1, missEnd = 0;
      const tell = () => { if (miss >= 0) this.remark(this.at(L, miss), missEnd - miss, L.text.slice(miss, missEnd)); miss = -1; };
      while (i < b && guard++ < 400) {
        const sep = sticky(/(?:[\s,;.:]|(?:and|then|now|next(?!\s+(?:\d|row|round|rnd)))\b(?=\s*,?\s*[a-z(]))+/y, low.slice(0, b), i);
        if (sep) i += sep[0].length;
        if (i >= b) break;
        const j = this.clause(L, i, b);
        if (j > i) { tell(); i = j; continue; }
        if (miss < 0 && EXPLAINS.test(low.slice(i, b)) && !/\bmeasures?\b.*,/.test(low.slice(i, b))) { this.remark(this.at(L, i), b - i, L.text.slice(i, b)); return; }
        if (this.loose(L, i, b, miss >= 0 || i > a)) break;
        // Not understood as a whole: pass over the first part and try the rest.
        const cut = this.nextPart(low, i, b);
        if (miss < 0) miss = i;
        missEnd = cut;
        i = cut;
      }
      tell();
      void start;
    },
    /**
     * "in stripes of 2 rows A and 2 rows B", "alternating 4 rounds A, 2 rounds B", "changing colour every
     * 4 rows". Blanks the words and returns {seq:[yarn of each row]} or {every:n, ids:[yarns]}, or null.
     */
    stripes(L, a, b) {
      const low = L.low.slice(0, b);
      if (!/strip|alternat|chang|swap|switch/.test(low.slice(a))) return null;
      const wipe = (i, e) => { L.low = L.low.slice(0, i) + blank(L.low.slice(i, e)) + L.low.slice(e); };
      const at = m => a + m.index;
      let m = /(?:\b(?:in|working|work|with|using|foll\w*)\s+)*(?:\b(?:an?|the|this|foll\w*)\s+)*(?:\b(?:striped?s?)(?:\s+(?:patt(?:ern)?|seq(?:uence)?|rep(?:eat)?))*\s*(?:of\b\s*:?|as\s+foll\w*\s*:?|:|-|,|\(|=)?\s*|\balternat(?:e|ing)\s+(?:between\s+)?)\*?\s*(?=(?:\d+|one|two|three|four|five|six)\s*(?:rows?|rounds?|rnds?)\b)/.exec(low.slice(a));
      if (m) {
        const seq = [], unit = yre('\\s*(?:(?:,|and|&|then|\\/|\\+)\\s*)*(' + NUM + ')\\s*' + ROWW + '\\s*(?:of\\s+|in\\s+|with\\s+|each\\s+(?:of\\s+)?)?');
        let e = at(m) + m[0].length, u, units = 0;
        while (units < 40 && (u = sticky(unit, low, e))) { const y = this.yarnAt(L, e + u[0].length, b, true); if (!y) break; for (let k = Math.min(num(u[1]) || 1, 200); k--;) seq.push(y.yarn); e = y.end; units++; }
        if (units > 1) {
          const t = sticky(/\s*\)?\s*\*?\s*(?:[,;]?\s*rep(?:eat)?(?:ing)?\b\s*(?:from\s+)?(?:\*|these\s+(?:\d+\s+)?rows?|this|throughout|the\s+(?:sequence|pattern))?(?:\s+throughout|\s+for\s+(?:the\s+)?patt(?:ern)?)?)?/y, low, e); if (t) e += t[0].length;
          wipe(at(m), e);
          const def = { seq };
          if (/^\s*(?:the\s+)?strip/.test(m[0]) && /[:=]\s*\*?\s*$/.test(m[0]) && !low.slice(a, at(m)).trim()) { this.stripeDef = def; wipe(a, e); if (!/[a-z]/.test(L.low.slice(a, b))) return this.piece ? def : { done: true }; }
          return def;
        }
      }
      if ((m = /(?:\b(?:in|work\w*|foll\w*)\s+)+(?:the\s+|a\s+)?strip(?:e|ed|es)\s*(?:patt(?:ern)?|seq(?:uence)?|rep(?:eat)?)?\b(?:\s+(?:as\s+(?:set|above|est\w*|given|before)|above|throughout))?/.exec(low.slice(a))) && this.stripeDef) { wipe(at(m), at(m) + m[0].length); return this.stripeDef; }
      const list = s => { const out = []; let i = s; for (let g = 0; g < 8; g++) { const sep = sticky(/\s*(?:(?:,|and|&|\/)\s*)*/y, low, i), y = this.yarnAt(L, i + sep[0].length, b, true); if (!y || (g && !/[,&\/]|and/.test(sep[0]))) break; out.push(y.yarn); i = y.end; } return { out, end: i }; };
      if ((m = /(?:\b(?:in|work\w*|with)\s+)*(\d+|one|two|three|four|five|six)[\s-]*(?:row|round|rnd)\s+stripes?\b(?:\s+(?:of|in|with|using)\b)?/.exec(low.slice(a)))) {
        const q = list(at(m) + m[0].length); wipe(at(m), q.out.length > 1 ? q.end : at(m) + m[0].length);
        return { every: num(m[1]) || 1, ids: this.stripeYarns(q.out, L, at(m), m[0].length) };
      }
      if ((m = /(?:\b(?:and|by|while|whilst)\s+)?\b(?:chang|alternat|swapp|switch)(?:e|ing)\s+(?:(?:the|your|between)\s+)*(?:(?:yarns?|colou?rs?)\b\s*)?/.exec(low.slice(a)))) {
        const named = /yarn|colou?r/.test(m[0]), q = list(at(m) + m[0].length), end = q.out.length > 1 ? q.end : at(m) + m[0].length;
        const n = sticky(yre('\\s*(?:(?:on|at|after)\\s+)?every\\s+(?:(' + NUM + '|other|second|third|fourth|sixth|alternate|\\d+(?:nd|rd|th))\\s+)?' + ROWW + '\\b'), low, end);
        if ((named || q.out.length > 1) && n) { wipe(at(m), end + n[0].length); return { every: n[1] ? num(n[1]) || ord(n[1]) : 1, ids: this.stripeYarns(q.out, L, at(m), m[0].length) }; }
      }
      return null;
    },
    /** The yarns stripes alternate between; a second colour is added when the pattern names only one. */
    stripeYarns(ids, L, i, len) {
      if (ids.length > 1) return ids;
      const ys = this.prog.yarns;
      if (!ys.length) ys.push({ id: 'A', name: 'Yarn A', color: PALETTE[0] });
      if (ys.length < 2) { ys.push({ id: 'B', name: 'Yarn B', color: PALETTE[1] }); this.diag('info', this.at(L, i), len, 'The stripes need a second yarn, so yarn B was added.', 'yarn B: ' + PALETTE[1]); }
      return null;
    },
    /** Where the next clause may begin: after a comma, "and" or "then", outside brackets. */
    nextPart(low, i, b) {
      let d = 0;
      for (let k = i; k < b; k++) {
        const c = low[k];
        if (c === '(' || c === '[') d++; else if (c === ')' || c === ']') { if (d) d--; } else if (!d && k > i) {
          if (c === ',' || c === ';' || c === ':') return k;
          if (c === ' ' && /^ (?:and|then)\s+(?=(?:knit|purl|work|k\d?|p\d?|cast|bind|bo|co|join|dec|inc|graft|pick|rep|repeat|cont|continue|place|slip|turn|break|three|3)\b)/.test(low.slice(k, k + 24))) return k;
        }
      }
      return b;
    },
    setHeading(name, note) {
      this.flushBlock(); this.endSection();
      const make = /\bmake\s+(\w+)/.exec(note.toLowerCase()), n = make ? num(make[1]) || (make[1] === 'both' ? 2 : 1) : /\bboth\b|\balike\b/i.test(note) ? 2 : 1;
      this.heading = name; this.headMake = n > 1 ? ' (make ' + n + ')' : ''; this.headFresh = true;
      // where front and back are pieces of their own, a neckband is picked up from both and belongs to neither
      const P = this.prog.pieces, called = re => P.some(p => p.steps.length && re.test(p.name.toLowerCase()));
      if (/^(?:neck\s*-?band|neck\s+edging|collar)$/i.test(name) && called(/front/) && called(/back/)) { this.startPiece(name, this.cur ? this.cur.segs[0].line : 1); this.headFresh = false; }
      this.section = { make: n, piece: this.piece, at: this.piece ? this.piece.steps.length : 0 };
    },
    isHeading(L, a, b) {
      if (a !== 0 && low0(L, a).trim()) return false;
      const m = /^\s*([A-Za-z][A-Za-z0-9 '&\/-]{1,40}?)\s*(\(\s*(?:make|both|work\s+(?:both|the))\b[^)]*\))?\s*(:?)\s*$/i.exec(L.text.slice(a));
      if (!m || b < L.low.trimEnd().length) return false;
      const w = m[1].toLowerCase();
      { const st = STITCHES.exec(w); if (st && st.index === 0 && st[0].length === w.length) return true; }     // "Broken rib": the rows below it say how
      if (/\b(?:separately|knit|purl|turn|join|bind|cast|graft|break|cut|repeat|rep|yo|k\d*|p\d*|sts?|ssk|row|round|rnd|fasten|weave|draw|end|bo|co|patt|work|rib|garter)\b/.test(w)) return false;
      if (/^[A-Z][a-z]+(?:\s+[a-z]+){0,3}\s+(?:triangles?|rectangles?|squares?|sections?|panels?|blocks?|tiers?|borders?|edges?|edging|strips?|motifs?|bands?|ruffles?|frills?|hem|version|gusset|flap|shaping|increases|decreases|rounds|rows|pattern)$/.test(m[1])) return true;
      if (!m[3] && !m[2] && !/^[A-Z][A-Z0-9 '&\/-]*$/.test(m[1]) && !/^(?:[A-Z][\w'&-]*)(?:\s+(?:[A-Z&][\w'&-]*|of|and|the))*$/.test(m[1]) &&
        !/^(?:(?:left|right|upper|lower|first|second|back|front|and|the|&)\s+)*(?:body|sleeves?|fronts?|backs?|collar|neckband|crown|brim|heel|toe|foot|leg|cuffs?|thumb|hood|yoke|border|edging|straps?|ears?|gusset|sock|mitten|glove|pocket|button\s*band|buttonhole\s+band|heel\s+flap)$/.test(w)) return false;
      if (!m[3] && !m[2] && w.split(/\s+/).length === 1 && suggest(w) && !/^(?:body|sleeves?|front|back|collar|neckband|crown|brim|heel|toe|foot|leg|cuff|thumb|hood|yoke|border|edging|strap|ear|gusset|instructions|directions|pattern|hat|sock|scarf|mitten|glove|shawl|cowl)$/.test(w)) return false;
      if (!NOTPIECE.test(w)) this.setHeading(cap(m[1].trim()), m[2] || '');
      return true;
    },

    /**
     * "Dec 1 st at each end of next and every foll 4th row until 14 sts rem",
     * "cast off 9 sts at beg of next 4 rows, then 8 sts at beg of foll 2 rows",
     * "inc 1 st each side every 8 rows 10 times". Becomes shape steps with a
     * schedule: [{every, times|until, side}]. Returns the end, or i.
     */
    shapes(L, i, b, step) {
      const src = L.low.slice(0, b);
      const head = sticky(SHAPE_HEAD, src, i);
      if (!head) return i;
      const kind = /^(?:dec)/.test(head[1]) ? 'dec' : /^inc/.test(head[1]) ? 'inc' : /^(?:cast|co)/.test(head[1]) && !/off/.test(head[1]) ? 'co' : 'bo';
      if (head[2] == null && (kind === 'bo' || kind === 'co')) return i;
      const parts = [];
      let e = i, at = i + head[0].length, n = orOne(head[2]), where = whereOf(head[3]);
      for (let guard = 0; guard < 12; guard++) {
        const sc = this.schedule(src, at);
        if (!sc) break;
        parts.push({ op: 'shape', kind, n, where, sched: sc.list, onLast: sc.onLast });
        e = sc.end;
        const again = sticky(SHAPE_AGAIN, src, e);
        if (!again) break;
        at = e + again[0].length; n = orOne(again[1]); where = again[2] ? whereOf(again[2]) : where;
      }
      if (!parts.length) return i;
      for (const p of parts) {
        if (p.n === 0) continue;
        if (p.onLast) { if (!this.onLastRow({ kind: p.kind, n: p.n, where: p.where })) return i; continue; }
        step(p, e);
      }
      return e;
    },
    /** The rows a shaping falls on. -> {list, end, onLast} or null */
    schedule(src, i) {
      const list = []; let e = i, onLast = false, m;
      const again = s => {
        const to = sticky(/\s*,?\s*\(?\s*to\s+(\d+)\s*(?:sts?|stitches)\b\)?/y, src, s);          // "every foll 8th row to 68 sts"
        if (to) return { until: untilOf('until there are ' + to[1] + ' sts'), times: null, end: s + to[0].length, ending: null };
        const t = this.repeatTail(cutThen(src.slice(s)));
        const u = t.until && /^[\s,)\]]*(?:until|till)/.test(src.slice(s)) ? t.until : null;
        const c = u ? null : sticky(TIMES_AFTER, src, s);
        return { until: u, times: u ? null : c ? orOne(c[1] || c[2]) : null, end: u ? s + u.index + u.length : c ? s + c[0].length : s, ending: null };
      };
      for (let guard = 0; guard < 12; guard++) {
        const p = sticky(SCHED_SEP, src, e), s = e + (p ? p[0].length : 0);
        let got = null;
        if ((m = sticky(SCHED_LAST, src, s))) { onLast = true; got = { end: s + m[0].length }; } else if ((m = sticky(SCHED_NEXT, src, s))) {
          got = { every: 1, times: orOne(m[1]), side: m[2] || null, end: s + m[0].length };
        } else if ((m = sticky(SCHED_FOLLN, src, s))) {
          got = { every: m[2] ? ord(m[2]) : m[3] ? 2 : 1, times: orOne(m[1]), side: m[3] || null, end: s + m[0].length };
        } else if ((m = sticky(SCHED_NTH, src, s))) {
          // "5th and every foll 6th row": once on the 5th, then on
          got = { every: ord(m[1]), times: 1, side: null, end: s + m[0].length };
          if (this.within) this.within.hit = true;
        } else if ((m = sticky(SCHED_TIMES, src, s))) {
          got = { every: m[2] ? ord(m[2]) : m[3] ? 2 : 1, times: orOne(m[1]), side: m[3] || null, end: s + m[0].length };
        } else if ((m = sticky(SCHED_EVERY, src, s)) && (m[1] || m[2] || /r(?:ow|oun|nd)/.test(m[0]))) {
          const t = again(s + m[0].length);
          got = { every: m[1] ? ord(m[1]) : m[2] ? 2 : 1, times: t.times, until: t.until, side: m[2] || null, end: t.end };
          if (got.times == null && !got.until) got.times = /foll/.test(m[0]) && !/every|each/.test(m[0]) ? 1 : Infinity;
        } else if (!list.length && (m = sticky(SCHED_THIS, src, s))) got = { every: 1, times: 1, side: null, end: s + m[0].length };
        if (!got) break;
        if (got.every) list.push({ every: got.every, times: got.until ? null : got.times, until: got.until || null, side: got.side && got.side.toUpperCase() });
        e = got.end;
        if (onLast) break;
      }
      if (!list.length && !onLast) return null;
      // "every 4th row" with no end in sight cannot be knitted
      if (this.within && (this.within.ing || list.some(x => x.times === Infinity))) this.within.hit = true;
      if (list.some(x => x.times === Infinity) && !(this.within && this.within.hit)) return null;
      const close = sticky(/\s*[\])]/y, src, e);
      if (close && !/[([]/.test(src.slice(i, e).replace(/\[[^\]]*\]|\([^)]*\)/g, ''))) { /* a bracket of someone else's */ } else if (close) e += close[0].length;
      return { list, end: e, onLast };
    },
    /** "..., inc 6 sts evenly across last row": changes the last row of the step just written. */
    onLastRow(act) {
      this.flushBlock();
      const st = this.piece && this.piece.steps[this.piece.steps.length - 1];
      if (!st || !/^(?:rows|cycle|row)$/.test(st.op)) return false;
      st.lastActs = (st.lastActs || []).concat(act);
      return true;
    },

    repeatTail(s) {
      // s starts right after "repeat rows 1-8"
      const r = { times: null, until: null, end: null, more: false, total: false };
      const u = untilOf(s), e = endingOf(s), t = times(s.replace(/^\s*(?:for|a total of)?\s*/, x => blank(x)), 0) || times(s, (/^[\s,:]*/.exec(s) || [''])[0].length);
      if (t) { r.times = t.times; r.more = t.more; r.total = t.total && !/x/.test(s.slice(0, t.end)); if (/a total of/.test(s.slice(0, t.end))) r.total = true; }
      let used = t ? t.end : 0;
      if (u && (!t || u.index < 6)) { r.until = u; r.times = null; used = Math.max(used, u.index + u.length); }
      if (e && (e.side || e.row) && e.index <= used + 12) { r.end = e; used = Math.max(used, e.index + e.length); }
      r.used = used;
      return r;
    },

    /** Try to read one statement at i. Returns the position after it, or i. */
    clause(L, i, b) {
      const src = L.low.slice(0, b), rest = src.slice(i), at = this.at(L, i);
      const step = (o, e) => { this.flushBlock(); return this.push(Object.assign({ line: at.line, col: at.col, len: Math.max(1, e - i), text: L.text.slice(i, e).trim() }, o)); };
      const go = name => sticky(S[name], src, i);
      let m, y;

      if ((m = sticky(/(?:(?:now|working|work|continu(?:e|ing)|cont|knit|shape|finish|complet(?:e|ing))\s+)*(?:on\s+)?(?:each|both)\s+(?:sides?|shoulders?|hal(?:f|ves)|fronts?)\s*(?:of\s+(?:the\s+)?neck\s*)?(?:is\s+|are\s+)?(?:now\s+)?(?:worked\s+)?(?:separately|individually|on\s+its\s+own|by\s+itself)/y, src, i)) && this.piece) { step({ op: 'each' }, i + m[0].length); return i + m[0].length; }
      // "Rep from * to * 5 more times" after whole rows between stars
      if (this.openStar && this.openStar.piece === this.piece && (m = sticky(REPFROM, src, i))) {
        this.flushBlock();
        const o = this.openStar, steps = this.piece.steps.slice(o.from, o.end == null ? undefined : o.end).filter(x => x.op !== 'stars'), t = this.repeatTail(cutThen(src.slice(i + m[0].length))), e = i + m[0].length + t.used;
        if (o.end == null) o.end = this.piece.steps.length;
        if (steps.length) { step({ op: 'loop', steps, times: t.until ? null : Math.min(t.times == null ? 1 : t.total ? Math.max(0, t.times - 1) : t.times, 10000), until: t.until, ending: t.end }, e); return e; }
      }
      // "Shape armholes by binding off 4 sts at ...", "begin the crown by decreasing ..."
      if ((m = sticky(/(?:shape|begin|start|form|work)\s+(?:(?:the|to|shaping|shape)\s+)*(?:[a-z]+\s+){0,3}?by\s+(?=(?:bind|cast|dec|inc|work|knit|bo\b|co\b))/y, src, i))) {
        const e = this.clause(L, i + m[0].length, b);
        return e > i + m[0].length ? e : i;
      }
      if ((m = go('together'))) {
        // joins the shaping before it to the shaping after it
        this.flushBlock();
        const st = this.piece ? this.piece.steps : [], ok = x => x.op === 'shape' || x.op === 'rows' || x.op === 'together';
        let from = st.length;
        while (from > 0 && ok(st[from - 1]) && (from > this.steps0 || from === st.length)) from--;
        const rest = src.slice(i + m[0].length);
        if (from < st.length && sticky(SHAPE_HEAD, src, i + m[0].length + /^\s*/.exec(rest)[0].length)) { this.together = { piece: this.piece, from, till: st.length }; return i + m[0].length; }
        this.diag('warning', at, b - i, 'This shaping is not knitted, because the rows it goes with are not ones it can be combined with.', 'Write it into the rows it happens on, for example "Row 5: k1, k2tog, k to end."');
        return b;
      }
      {
        const s0 = this.together, st0 = this.piece ? this.piece.steps : [], till = st0.length, prev = st0[till - 1];
        // "work 20 rows in st st, decreasing 1 st at each end of every 4th row": one stretch of knitting, not two
        const inside = !s0 && !this.block && prev && prev.op === 'rows' && till > this.steps0 && /[,(]\s*(?:and\s+|but\s+|while\s+|whilst\s+)*$|\b(?:while|whilst|and)\s+$/.test(src.slice(Math.max(0, i - 24), i));
        this.within = inside ? { ing: /^(?:dec|inc)reasing\b/.test(rest) || /\b(?:while|whilst)\s+$/.test(src.slice(Math.max(0, i - 12), i)) } : null;
        const e = this.shapes(L, i, b, step), added = st0.slice(till);
        if (e > i && inside && this.within.hit && added.length && added.every(x => x.op === 'shape')) {
          st0.splice(till - 1);
          st0.push({ op: 'together', within: true, a: [prev], b: added, ending: prev.ending, line: prev.line, col: prev.col, len: Math.max(prev.len, e - i), text: (prev.text + ', ' + L.text.slice(i, e)).trim() });
          delete prev.ending; this.within = null; return e;
        }
        this.within = null;
        if (e > i) {
          if (s0) {
            const st = s0.piece.steps, second = st.splice(s0.till), first = st.splice(s0.from);
            st.push({ op: 'together', a: first, b: second, line: at.line, col: at.col, len: e - i, text: L.text.slice(i, e).trim() });
            this.together = null;
          }
          return e;
        }
        this.together = null;
      }
      if ((m = go('lasteven'))) {
        if (this.onLastRow({ kind: m[1], n: orOne(m[2]), where: 'evenly' })) return i + m[0].length;
      }
      if ((m = sticky(/\(?\s*(?:end|finish)(?:ing)?\s+(?:with|after|on|having\s+worked)\b/y, src, i))) {
        this.flushBlock();
        const e = endingOf(rest), st = this.piece && this.piece.steps[this.piece.steps.length - 1];
        if (e && (e.side || e.row) && e.index < 3 && st) { if (/^(?:rows|cycle|shape|every|same)$/.test(st.op) && !st.ending) st.ending = e; return i + e.index + e.length; }
      }
      // "Complete second side to match first, reversing all shaping"
      if ((m = go('match'))) {
        const e = i + m[0].length;
        if (this.piece) { step({ op: 'match', reverse: true }, e); this.piece.closed = true; return e; }
      }
      // "Work as given for Back until armhole measures 6 cm", "as for Left Front, reversing all shaping"
      if ((m = sticky(/(?:(?:work|knit|make|as|the|exactly|follow)\s+)*(?:(?:same\s+)?as\s+(?:given\s+|instructed\s+|written\s+)?(?:for\s+)?|to\s+match\s+)(?:the\s+)?([a-z][a-z -]*?)(?=\s*(?:$|[.,;(]|until|to\b|but|revers|and\b))/y, src, i)) || (m = sticky(/work\s+from\s+\*\*\s+to\s+\*\*\s+(?:as\s+)?(?:given\s+)?(?:for|of|from)\s+(?:the\s+)?([a-z][a-z -]*?)(?=\s*(?:$|[.,;(]))/y, src, i))) {
        const w = m[1].trim(), q = this.prog.pieces.find(p => p.name.toLowerCase() === w && p.steps.length) || this.prog.pieces.find(p => p.steps.length && p.name.toLowerCase().replace(/s$/, '') === w.replace(/s$/, ''));
        if (q && !(q === this.piece && !this.headFresh)) {
          let e = i + m[0].length, to = null, x;
          const u = untilOf(cutThen(src.slice(e)));
          if (u && /^\s*,?\s*(?:until|till)/.test(src.slice(e))) e += u.index + u.length;
          else if ((x = sticky(/\s*,?\s*(?:up\s+)?to\s+(?:(?:the\s+)?(?:start|beg\w*)\s+of\s+)?(?:the\s+)?(\*\*|(?:armhole|underarm|(?:front\s+)?neck|shoulder)s?\b(?:\s+shaping)?)/y, src, e))) { to = /\*/.test(x[1]) ? 'stars' : /arm/.test(x[1]) ? 'armhole' : /neck/.test(x[1]) ? 'neck' : 'shoulder'; e += x[0].length; }
          if (/^work\s+from/.test(m[0])) to = 'stars2';
          const rv = sticky(yre('\\s*,?\\s*(?:but\\s+)?' + REVERSE), src, e);
          if (rv) e += rv[0].length;
          if (to && /^stars/.test(to) && !q.steps.some(s => s.op === 'stars')) { this.diag('error', at, e - i, q.name + ' has no ** to work to.'); return e; }
          if (to === 'neck' || (to === 'armhole' && !q.steps.some(s => s.op === 'shape' && s.kind === 'bo')) || (to === 'shoulder' && q.steps.filter(s => s.op === 'shape' && s.kind === 'bo').length < 2)) {
            this.diag('warning', at, e - i, 'It is not clear where in ' + q.name + ' to stop, so it is knitted as far as it goes.', 'Say "until the piece measures 30 cm" instead.');
            to = null;
          }
          this.flushBlock();
          if (this.piece === q || this.piece.steps.length) this.startPiece((this.heading && this.heading !== q.name ? this.heading : q.name + ' 2') + (this.headMake || ''), at.line);
          this.headMake = ''; this.headFresh = false;
          step({ op: 'same', steps: q.steps, until: u, to, reverse: !!rv }, e);
          for (const [k, d] of q.rowDefs || []) this.rowDefs.set(k, d);
          for (const [k, d] of q.namedRows || []) this.named.set(k, d);
          this.piece.closed = !u && !to;
          return e;
        }
      }
      if ((m = sticky(/\*\*+(?=\s*(?:$|[.;,]))/y, src, i)) && this.piece) { step({ op: 'stars' }, i + m[0].length); return i + m[0].length; }
      // "Continue decreasing in this manner until 8 sts remain"
      if ((m = go('taper'))) {
        const t = this.repeatTail(m[0]), x = untilOf(m[0]), c = x ? null : /(\w+)\s+(?:more\s+)?times\b/.exec(m[0]), n = c && num(c[1]);
        if (/dec|inc|shap|less|fewer|more|between/.test(m[0]) || (x && /^(?:sts|unwrapped|wraps|worked)$/.test(x.kind))) {
          void t;
          if (x || n != null) { step({ op: 'taper', until: x, times: x ? null : n, ending: endingOf(m[0]) }, i + m[0].length); return i + m[0].length; }
          this.remark(at, m[0].length, 'dec 1 st'); return i + m[0].length;
        }
      }
      if ((m = sticky(/remov(?:e|ing)\s+(?:the\s+)?(?:waste|scrap)\s+yarn\b[^.;]*/y, src, i)) && this.piece) {
        const ns = (m[0].match(/\d+/g) || []).map(Number), total = ns.length ? ns.reduce((p, q) => p + q, 0) : null;
        step({ op: 'do', body: [{ t: 'resume', n: null, name: 'waste', line: at.line, col: at.col, len: m[0].length }, { t: 'pickup', n: null, total, edge: 'gap', piece: null, line: at.line, col: at.col, len: m[0].length }] }, i + m[0].length);
        return i + m[0].length;
      }
      if ((m = go('mark'))) { step({ op: 'mark', what: 'armhole' }, i + m[0].length); return i + m[0].length; }
      if ((m = go('whenmeas'))) {
        const u = untilOf(m[0].replace(/^when/, 'till'));
        if (u && u.kind === 'measure') { step({ op: 'rows', fabric: { name: 'est' }, count: null, until: u, kind: 'row', soft: true }, i + m[0].length); return i + m[0].length; }
      }
      // "work 8 rows of chart A", "work chart A over the next 12 sts for 4 rows"
      if (/chart/.test(rest.slice(0, 60)) && ((m = sticky(yre('(?:work|knit)\\s+(?:the\\s+)?(?:next\\s+|first\\s+)?(' + NUM + ')\\s+(?:more\\s+)?' + ROWW + '\\s+(?:in|of|from|foll\\w*)\\s+(?:the\\s+)?chart(?:\\s+(?!over|across|only)([a-z0-9]{1,12})\\b)?(?:\\s+(?:only|across))?(?=\\s*(?:$|[.;,(]))'), src, i)) || (y = sticky(yre('(?:work\\s+|knit\\s+|follow\\s+)*(?:the\\s+)?chart(?:\\s+(?!over|across|only|for)([a-z0-9]{1,12})\\b)?\\s+(?:(over|across)\\s+(?:the\\s+)?(?:next\\s+|first\\s+|cent\\w+\\s+)*(?:(' + NUM + ')\\s*|all\\s+(?:the\\s+)?)' + STS + '\\s*,?\\s*)?for\\s+(?:the\\s+)?(?:next\\s+|first\\s+)?(' + NUM + ')\\s+' + ROWW + '(?=\\s*(?:$|[.;,(]))'), src, i)))) {
        const e = i + (m || y)[0].length, c = this.chart(m ? m[2] : y[1]), n = Math.min(num(m ? m[1] : y[4]) || 1, 100000);
        if (!c) { this.diag('error', at, e - i, 'There is no chart' + ((m ? m[2] : y[1]) ? ' "' + (m ? m[2] : y[1]).toUpperCase() + '"' : '') + ' in this pattern, so its rows cannot be knitted.', 'Write it as text: a line "chart A:", then one line of symbols for each row, the first row at the bottom.'); return e; }
        step({ op: 'chartrows', chart: c, rows: null, count: n, times: null, until: null, over: y && y[3] ? num(y[3]) : null }, e);
        return e;
      }
      if (/chart/.test(rest.slice(0, 60)) && (m = go('chartrows')) && /^\s*(?:$|[.;,(]|and\b|then\b|until\b)/.test(src.slice(i + m[0].length))) {
        const c = this.chart(m[2]), e = i + m[0].length;
        if (!c) { this.diag('error', at, m[0].length, 'There is no chart' + (m[2] ? ' "' + m[2].toUpperCase() + '"' : '') + ' in this pattern, so its rows cannot be knitted.', 'Write it as text: a line "chart A:", then one line of symbols for each row, the first row at the bottom.'); return e; }
        const u = untilOf(src.slice(e)), ue = u && /^[\s,]*until/.test(src.slice(e)) ? e + u.index + u.length : e;
        step({ op: 'chartrows', chart: c, rows: m[1] || m[3] ? numList(m[1] || m[3]) : null, times: ue > e ? null : orOne(m[4] || m[5]), until: ue > e ? u : null }, ue);
        return ue;
      }
      // "Work on these 34 sts only for first side of neck"
      if ((m = go('only')) && /\bonly\b|side|neck|front|shoulder/.test(m[0]) && !(/^\s*(?:k|p|\*)/.test(src.slice(i + m[0].length)))) { step({ op: 'only', n: num(m[1]) }, i + m[0].length); return i + m[0].length; }
      if ((m = go('another')) && this.piece && this.piece.steps.length && !/side|half|row|front|back/.test(m[1] || '')) {
        this.flushBlock();
        const P = this.piece, rv = /revers|mirror/.test(m[0]), from = P.steps.map(x => !!(x.body && x.body.some(y => y.t === 'resume'))).lastIndexOf(true), cast = P.steps.map(x => x.op === 'caston' || x.op === 'same').lastIndexOf(true);
        if (from > cast) { P.steps.push(...P.steps.slice(from)); return i + m[0].length; }
        if (P.closed || /same|match|like|alike|exactly/.test(m[0])) {
          const again = { name: P.name + ' 2', line: P.line, steps: [{ op: 'same', steps: P.steps, until: null, to: null, reverse: rv, line: at.line, col: at.col, len: m[0].length, text: m[0] }], copies: 1 };
          if (!this.prog.pieces.some(p => p.name === again.name)) this.prog.pieces.push(again);
          return i + m[0].length;
        }
      }
      // "Bind off, break yarn" and "Cast off and weave in ends"
      if ((m = sticky(R.bo, src, i)) && m[1] == null && /^\s*(?:$|[,;.(]|and\b|then\b|with\b|leaving)/.test(src.slice(i + m[0].length))) {
        const stop = /[,;.(]|\b(?:and|then|leaving)\b/.exec(src.slice(i + m[0].length)), e = stop ? i + m[0].length + stop.index : b;
        const probe = [], r = this.parseBody(L, i, e, probe);
        if (!r.unknown && r.nodes.length === 1) { step({ op: 'do', body: r.nodes }, e); this.piece.closed = true; return e; }
      }
      // "Shape crown", "Turn the heel", "Top shaping": a title for what follows
      if ((m = sticky(/(?:the\s+)?(?:heel|toe|crown|top|gusset|thumb|neck|shoulder|sleeve|cap|armhole|raglan|body|foot|leg|cuff|yoke|flap|bust|waist|hand)\w*\s+(?:(?:gusset|flap|turn|cap)\s*)?(?:shaping|opening|decreases|increases|gusset|flap|turn|section|cuff)(?=\s*(?:$|[.:,;(]))/y, src, i))) return i + m[0].length;
      if ((m = sticky(/(?:turn(?:ing)?|shape|shaping|divide|work|begin|start|make|knit)\s+(?:for\s+)?(?:the\s+|a\s+)?(?:(?:heel|toe|crown|top|gusset|thumb|neck|shoulder|sleeve|cap|armhole|raglan|body|foot|leg|cuff|yoke|front|back|short row|flap|bust|waist|hip|hand)\w*\s*(?:and\s+)?)+(?:shaping|opening|decreases?|increases?)?(?=\s*(?:$|[.:,;(]))/y, src, i))) return i + m[0].length;
      // moving stitches to and from holders
      if ((m = sticky(R.hold, src, i) || sticky(R.resume, src, i) || sticky(R.resume2, src, i) || sticky(R.resume3, src, i)) && /^\s*(?:$|[,;.(]|and\b|then\b)/.test(src.slice(i + m[0].length))) {
        const e = i + m[0].length, r = this.parseBody(L, i, e);
        if (r.nodes.length) { step({ op: 'do', body: r.nodes }, e); if (r.nodes[0].t === 'hold' && r.nodes[0].n == null) this.piece.closed = true; return e; }
      }
      // "(88 sts)" after a statement
      if (/[([]/.test(src[i])) {
        const c = src.indexOf(src[i] === '(' ? ')' : ']', i);
        const x = c > 0 && ASSERT_PAREN.exec(src.slice(i + 1, c));
        if (x && (x[2] || /^[\s.;,]*$/.test(src.slice(c + 1)))) { step({ op: 'assert', n: Math.min(+x[1], 1e6) }, c + 1); return c + 1; }
        const sd = c > 0 && /^\s*(rs|ws|right side|wrong side)\b/.exec(src.slice(i + 1, c)), last = this.piece && this.piece.steps[this.piece.steps.length - 1];
        if (sd && last && last.op === 'rows' && last.count === 1) last.side = side(sd[1]);
        if (c > 0 && !this.looksLikeStitches(src.slice(i + 1, c))) return c + 1;
      }
      if ((m = go('assert'))) { step({ op: 'assert', n: Math.min(+(m[1] || m[2]), 1e6) }, i + m[0].length); return i + m[0].length; }

      if ((m = go('caston'))) {
        let e = i + m[0].length, yarn = null;
        const tail = sticky(/\s*(?:(?:loosely|onto\s+[^,;.]*|on\s+(?:to\s+)?[^,;.]*needles?[^,;.]*)\s*)?/y, src, e); if (tail) e += tail[0].length;
        for (let k = 0; k < 3; k++) {
          const w = sticky(/\s*,?\s*(?:with|using|in)\s+/y, src, e);
          if (!w) break;
          const q = this.yarnAt(L, e + w[0].length, b, true);
          if (q) { yarn = q.yarn; e = q.end; continue; }
          const how = sticky(/[^,;.(]*?(?=\s+(?:with|using)\s|[,;.(]|$)/y, src, e + w[0].length);
          e += w[0].length + (how ? how[0].length : 0);
        }
        const P = this.piece;
        if (P && P.steps.length && (P.closed || (this.headFresh && P.steps.some(x => x.op === 'caston' || x.op === 'same')))) this.startPiece((this.heading && this.heading !== P.name ? this.heading : 'Piece ' + (this.prog.pieces.length + 1)) + (this.headMake || ''), at.line);
        else if (!P) { this.startPiece((this.heading || this.prog.title || 'Piece 1') + (this.heading ? this.headMake || '' : ''), at.line); }
        this.headMake = '';
        this.headFresh = false;
        step({ op: 'caston', n: orOne(m[1]), yarn }, e);
        if (this.stripeSoon) { step({ op: 'stripe', stripe: this.stripeSoon }, e); this.stripeSoon = null; }
        return e;
      }
      if ((m = go('rejoin')) || ((m = go('facing')) && m[1])) {
        const sd = m[1] ? (/^w/.test(m[1]) ? 'WS' : 'RS') : null, e = i + m[0].length;
        const left = /\b(?:to|with)\s+(?:the\s+)?(?:next\s+|rem\w*\s+|other\s+|held\s+)*(\d+)\s*(?:sts|stitches)/.exec(m[0]);
        step({ op: 'rejoin', side: sd, fresh: /join|attach|return/.test(m[0]), left: left ? +left[1] : null }, e);
        return e;
      }
      if (/^(?:sew|seam|mattress|join\s+(?:the\s+)?(?:side|shoulder|back|under|cast|sleeve|cent))/.test(rest) && (m = go('sew'))) { this.sewn(m[1], at, m[0].length); return i + m[0].length; }
      if ((m = go('join')) && !/^join\s+[a-z\d]+/.test(m[0].replace(/join(?:ing)?\s+(?:in|to|for|into|and|work)\b.*/, 'join'))) {
        const e = i + m[0].length;
        step({ op: 'join', marker: /marker|\bpm\b/.test(m[0]) }, e);
        return e;
      }
      if ((m = sticky(/(?:pm|place\s+(?:a\s+)?marker)\s+(?:for|at|to\s+(?:mark|indicate))\s+(?:the\s+)?(?:beg(?:inning)?|start|bor|end)[^,;.]*/y, src, i))) { step({ op: 'bor' }, i + m[0].length); return i + m[0].length; }

      // "change colour": the next one in the list
      if ((m = sticky(/(?:change|switch|swap)\s+(?:over\s+)?(?:to\s+)?(?:(?:the|a|your)\s+)*(?:(?:other|next|second|new|different)\s+)*(?:yarns?|colou?rs?)\b(?!\s*(?:[a-h]|mc|cc\d?)\b)/y, src, i))) {
        this.stripeYarns([], L, i, m[0].length); step({ op: 'color', yarn: 'next' }, i + m[0].length); return i + m[0].length;
      }
      // "with C, repeat rows 1-4 six times" / "with C, knit 2 rounds"
      if ((m = sticky(/(?:(?:change|switch|return|go\s+back)\s+to|with|using|in|join(?:\s+in)?|attach)\s+(?:the\s+)?/y, src, i)) && (y = this.yarnAt(L, i + m[0].length, b, true))) {
        const after = src.slice(y.end);
        if (/^\s*(?:$|[,;.]|(?:and\s+)?(?:rep|knit|purl|work|cont|k\s*\d+\s+r|p\s*\d+\s+r))/.test(after)) {
          const rowish = /^[\s,;.]*(?:and\s+|then\s+)*(?:\*|\(|\[|k\d|p\d|knit\s*$|purl\s*$|k\s+to|p\s+to|sl)/.test(after);
          if (!rowish) { step({ op: 'color', yarn: y.yarn }, y.end); return y.end; }
        }
      }

      if ((m = go('evenrow')) || (m = go('evenrow2'))) {
        const e = i + m[0].length;
        const node = { t: 'evenly', kind: m[1], n: num(m[2]) || 1, purl: /^purl/.test(m[0]), line: at.line, col: at.col, len: e - i };
        step({ op: 'do', body: [node], label: null }, e);
        return e;
      }
      // "work rows A and B twice"
      if ((m = sticky(/(?:(?:then\s+)?(?:rep(?:eat)?(?:ing)?|work(?:ing)?)\s+)?(?:the\s+)?(?:rows?|rounds?|rnds?)\s+([a-h](?:\s*(?:,|and|&|then|-|to)+\s*(?:(?:rows?|rounds?|rnds?)\s+)?[a-h])*)(?![a-z\d])/y, src, i))) {
        const got = m[1].match(/\b[a-h]\b/g), upto = /-|to/.test(m[1]) && got.length === 2, list = [];
        for (let c = got[0].charCodeAt(0); upto && c <= got[1].charCodeAt(0); c++) list.push(String.fromCharCode(c));
        const defs = (upto ? list : got).map(c => this.named.get('row ' + c));
        if (defs.length && defs.every(Boolean)) return this.repeatRows(L, i, i + m[0].length, b, m, defs, step, at);
        if (/^(?:then|rep|work)/.test(m[0])) { this.diag('error', at, m[0].length, 'Row ' + m[1].toUpperCase() + ' has not been written yet, so there is nothing to repeat.'); return this.skipTail(src, i + m[0].length); }
      }
      if (((m = go('repNamed')) && !/^(?:last|prev\w*|these|those|this|next|above|foregoing)\b/.test(m[1])) || (m = go('rep'))) {
        // "rep 1st and 2nd rib rows"
        if (m.length > 4 && m[4]) { const k = m[4].replace(/(\d)(?:st|nd|rd|th)/g, '$1'); m = [Object.assign(m[0] + ' rows ' + k), undefined, undefined, k]; m.whole = m[0].length - k.length - 6; }
        const named = m[2] !== undefined && m[1] !== undefined && isNaN(m[1]) && !WORDS[m[1]] ? norm(m[1]) : null;
        let e = i + (m.whole || m[0].length), target0 = null;
        if (named && !/^(?:last|previous|these|this|next)$/.test(named)) {
          const keys = m[3] && /\d/.test(m[3]) ? numList(m[3]).slice(0, 500).map(k => ' ' + k) : [m[3] ? ' ' + m[3] : ''];
          target0 = keys.map(k => this.named.get(named + ' row' + k)).filter(Boolean);
          if (!target0.length) target0 = null;
          if (!target0) { this.diag('error', at, e - i, 'No row called "' + named + '" has been written yet, so there is nothing to repeat.'); return this.skipTail(src, e); }
        }
        const ev = sticky(S.every, src, e);
        if (!ev || ev[0].length === 0) return this.repeatRows(L, i, e, b, m, target0, step, at);
        this.flushBlock();
        // "every 4th row 5 times, then every other row 3 times"
        let x = ev, def = target0 && target0[0];
        if (!def) {
          const nums = m[3] ? numList(m[3]) : null;
          def = nums ? this.rowDefs.get(nums[0]) : null;
        }
        while (x && x[0].length) {
          e += x[0].length;
          const t = this.repeatTail(cutThen(src.slice(e)));
          step({ op: 'every', def, last: def ? null : orOne(m[1]), every: x[1] ? ord(x[1]) : x[2] ? 2 : 1, side: x[2] ? x[2].toUpperCase() : null, times: t.until ? null : t.times || 1, until: t.until }, e + t.used);
          e += t.used;
          x = sticky(S.every, src, e);
        }
        return e;
      }

      // "These 6 rows form patt. Rep them 5 times more."
      if ((m = sticky(/(?:then\s+)?rep(?:eat)?\s+(?:(?:them|these|it|this)(?:\s+patt(?:ern)?\b\.?)?|(?:the\s+)?patt(?:ern)?\b\.?)(?=\s*(?:$|[.,;(]|\d+\s*(?:more\s+)?times|(?:one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:more\s+)?times|once|twice|until|for\b))/y, src, i))) {
        this.flushBlock();
        if (this.lastBlock && this.lastBlock.length) return this.repeatRows(L, i, i + m[0].length, b, [m[0] + ' rows ' + this.lastBlock.join(','), undefined, undefined, this.lastBlock.join(',')], null, step, at);
      }
      if ((m = sticky(/(?:work\s+|then\s+)*(?:(?:an?|the|one|another|last)\s+)*(rs|ws|right\s+side|wrong\s+side)\s+row\s+(?:once\s+more|once|again|more)\b/y, src, i))) { step({ op: 'side', side: side(m[1]) }, i + m[0].length); return i + m[0].length; }
      if ((m = go('rep2'))) return this.repeatRows(L, i, i + m[0].length, b, [m[0], undefined, undefined, m[1]], null, step, at);

      if ((m = go('icord'))) {
        const t = m[2] || '', e = i + m[0].length, len0 = new RegExp(LEN).exec(m[0].slice(0, m[0].length - t.length)), u = len0 ? { kind: 'measure', cm: toCm(len0[1], len0[2]), more: true, from: 'here' } : untilOf(t);
        const rows = new RegExp('(' + NUM + ')\\s*' + ROWW).exec(t), over = /(?:over|on|with|of|using)\s+(?:the\s+)?(?:next\s+|rem\w*\s+)?(\d+)\s*sts?/.exec(t);
        const sts = m[1] || (over && over[1]);
        step({ op: 'icord', sts: sts ? Math.max(1, Math.min(+sts, 200)) : null, count: rows ? num(rows[1]) : null, until: rows ? null : u || (/rem|all/.test(t) || !t.trim() ? { kind: 'default' } : { kind: 'default' }) }, e);
        return e;
      }
      if ((m = go('draw')) && !/\bholder\b/.test(m[0])) { step({ op: 'draw' }, i + m[0].length); this.piece.closed = true; return i + m[0].length; }
      if ((m = go('brk'))) { step({ op: 'break' }, i + m[0].length); return i + m[0].length; }
      { const e = this.fabricRows(L, i, b, step); if (e > i) return e; }
      if ((m = go('flat')) && m[0].length) { step({ op: 'flat', n: (/(\d+)\s*(?:heel\s*)?sts/.exec(m[0]) || [])[1] | 0 }, i + m[0].length); return i + m[0].length; }
      m = sticky(PROSE, src, i);
      if (m) {
        const cut = /\band\s+(?=join\b)/.exec(src.slice(i));
        const stop = EXPLAINS.test(rest) && !cut ? b : Math.min(this.nextPart(src, i, b), cut ? i + cut.index : b);
        // Only a remark if it holds no work of its own.
        const probe = [], r = this.parseBody(L, i, stop, probe);
        if (r.unknown || !r.nodes.length) {
          if (!/^(?:weave|fasten|block|finish|secure|enjoy|change|switch|with|using|on|do not|don't|being|taking|pull|shape)/.test(rest)) this.remark(at, stop - i, src.slice(i, stop));
          return stop;
        }
      }
      return i;
    },
    /** A sentence left out of the knitting. Harmless when it is advice; a warning when it tells the hands to do something. */
    remark(at, len, text) {
      const t = text.toLowerCase(), shapes = /\bat\s+the\s+same\s+time\b|\brevers\w*\s+(?:all\s+|the\s+)?shap|\b(?:dec|inc)(?:reas\w+)?\s+\d+\s*st/.test(t);
      const rows = new RegExp('^\\s*(?:until|till)\\b|^\\s*\\d+\\s+(?!(?:sts?\\s+)?(?:on|per|for|in)\\s+(?:each|every|a|the)\\b|balls?|skeins?|hanks?|g\\b|gr?ams?|m\\b|met(?:er|re)s?|y(?:ar)?ds?|mm\\b|buttons?|markers?|needles?|years?|months?)[a-z]|\\b(?:' + NUM + ')\\s+(?:(?:more|alt\\w*|foll\\w*|other|rs|ws|further)\\.?\\s+)*(?:' + ROWW + '|times)\\b').test(t) && !EXPLAINS.test(t);
      if (shapes) this.diag('warning', at, len, 'This shaping is not knitted, because it is not tied to numbered rows.', 'Write it into the rows it happens on, for example "Row 5: k1, k2tog, k to end."');
      else if (this.piece && this.piece.steps.length && (rows || DOING.test(t)) && !FINISHING.test(t) && (!EXPLAINS.test(t) || /^\s*(?:every|each|when)\b/.test(t))) this.diag('warning', at, len, 'This was not understood, so nothing is knitted for it.', 'Say it as rows, for example "Row 5: k1, k2tog, k to end" or "Knit 4 rows".');
      else this.diag('info', at, len, 'Read as a remark, not an instruction.');
    },
    skipTail(s, e) { const t = this.repeatTail(cutThen(s.slice(e))); return e + t.used; },

    repeatRows(L, i, e, b, m, namedDef, step, at) {
      const src = L.low.slice(0, b), seg = cutThen(src.slice(e)), t = this.repeatTail(seg);
      this.flushBlock();
      const work = /^(?:then\s+)?work/.test(m[0]);
      let defs = null, last = 0, nums = null;
      if (namedDef) defs = namedDef;
      else if (m.length > 3 && m[3] && /\d/.test(m[3]) && /(?:rows?|rounds?|rnds?|r)\s*\d/.test(m[0]) && !/(?:last|prev|these|those|above|foregoing)/.test(m[0])) {
        nums = numList(m[3]); defs = nums.map(n => this.rowDefs.get(n)).filter(Boolean);
        if (!defs.length) {
          this.diag('error', at, e - i, 'Row' + (nums.length > 1 ? 's ' : ' ') + brief(nums) + ' ' + (nums.length > 1 ? 'have' : 'has') + ' not been written yet, so there is nothing to repeat.');
          return e + t.used;
        }
        if (defs.length < nums.length) this.diag('warning', at, e - i, 'Some of rows ' + brief(nums) + ' are not written; only the written ones are repeated.');
      } else last = num(m[1]) || 1;
      let n = t.until ? null : t.times == null ? 1 : t.times;
      // "work rows 1-8 three times" and "3 times in total" count the first pass
      if (n != null && t.times != null && !t.more && (t.total || work)) n = Math.max(0, n - 1);
      const end = e + t.used;
      step({ op: 'cycle', defs, nums, last, times: n == null ? null : Math.min(n, 100000), until: t.until, ending: t.end }, end);
      return end;
    },

    /** "Knit 4 rows", "Work in k2, p2 rib for 5 cm", "Continue in pattern until piece measures 30 cm" */
    fabricRows(L, i, b, step) {
      const src = L.low.slice(0, b);
      const lead0 = /^(?:(?:beg(?:inning)?|start(?:ing)?)\s+with\s+an?\s+(?:(rs|ws)\s+)?(knit|purl|k|p|rs|ws)\s+(?:row|round|rnd)\s*,?\s*(?:and\s+)?)/.exec(src.slice(i, i + 80)), l0 = lead0 ? lead0[0].length : 0;
      const seg = src.slice(i, i + l0) + cutThen(src.slice(i + l0)).replace(/\(\s*\d+\s*(?:sts?|stitches).*$/, ''), lead = lead0;
      const s = lead ? seg.slice(lead[0].length) : seg, off = i + (lead ? lead[0].length : 0);
      if (!/^(?:work|knit|purl|k\b|p\b|[kp]\d+\s+(?:rows?|rounds?|rnds?)\b|cont|keep|proceed|rib|now|even|straight|(?:in\s+)?(?:st\b|stst|ss\b|stoc|rev|g[\s-]?st\b|garter|moss|seed|double|\*?\s*k\s*\d+\s*,?\s*p\s*\d+\s*\*?\s*,?\s*rib|\d+\s*x\s*\d+\s*rib)|[\d.]+(?:\s*[\u00bc-\u00be]|[\s-]+\d\/\d)?\s*(?:cm|in|")|(?:\d+|one|two|three|four|five|six)\s+(?:more\s+)?(?:rows?|rounds?|rnds?))/.test(s)) return i;
      const n1 = sticky(S.nrows, s, 0) || null, n2 = n1 ? null : sticky(S.nrows2, s, 0);
      const cnt = new RegExp('(?:for\\s+(?:the\\s+)?(?:next\\s+)?|\\b|^[kp])(' + NUM + ')\\s+(?:(?:more|further|additional)\\s+)?(?:rs\\s+|ws\\s+)?(rows?|rounds?|rnds?)\\b').exec(s);
      let u = untilOf(s);
      const len1 = cnt || u ? null : sticky(yre('(?:(?:work|knit|rib|purl|cont\\w*|k|p)\\s+)?(?:(?:for|about|another|approx\\w*|a\\s+further|in|even)\\s+)*' + LEN + '(?=\\s*(?:$|[,;.(]|of\\b|in\\b|even|straight|more|k\\s*\\d|p\\s*\\d|\\d+\\s*x|st\\b|stst|stoc|rev|garter|moss|seed|rib|double))'), s, 0);
      if (len1) u = { kind: 'measure', cm: Math.min(toCm(len1[1], len1[2]), 1000), more: true, from: 'here', index: 0, length: len1[0].length };
      const every = /\b(?:every|each|all)\s+(?:rows?|rounds?|rnds?)\b/.test(s);
      let f = findFabric(s);
      const est = /\bpatt(?:ern)?\b|\best(?:ablished)?\b|\beven\b|\bstraight\b|\bas\s+set\b|\blace\b|\bcables?\b|\bas\s+before\b/.test(s);
      if (!cnt && !(u && u.kind !== 'row')) {
        // no length given: only accept a bare "work in stockinette stitch"
        if (f && !est && s.slice(f.index + f.length).trim().length < 3 && /^(?:work|cont|knit|keep|now|proceed|in|st|garter|moss|seed|rib|rev)/.test(s)) {
          step({ op: 'fabric', fabric: strip(f) }, i + seg.length); this.diag('info', this.at(L, i), seg.length, 'No length is given, so this only sets the pattern stitch for the rows that follow.');
          return i + seg.length;
        }
        return i;
      }
      // stitches mixed in ("k2, work 10 rows ...") belong to the row parser
      if (u && u.kind === 'sts' && !cnt && !every && !f && !est && !/^(?:work|cont)/.test(s)) return i;
      const odd = !f || f.vague ? namedStitch(s) : null;
      if (odd) {
        const key = odd.name.replace(/\s+(?:st(?:itch)?|patt(?:ern)?)\.?$/, ''), told = this.raw.slice(0, this.at(L, off).line - 1).some(l => l.trim().toLowerCase().startsWith(key));
        if (!told) this.diag('warning', this.at(L, off + odd.end - odd.name.length), odd.name.length, 'I do not know how "' + odd.name + '" is knitted, so these rows carry on in the stitch before.', 'Write out its rows, for example "Row 1: k1, sl1 wyif", and then "Repeat rows 1-4 until ...".');
        f = { name: 'est', index: 0, length: odd.end };
      }
      const verb = /^(?:work\s+)?(knit|k|purl|p)(?:\b|(?=\d+\s+r))(?!\s*\d+\s*,?\s*p\s*\d)/.exec(s);
      if (!f) f = est ? { name: 'est' } : verb ? { name: verb[1][0] === 'p' ? 'purl' : 'knit' } : n2 && n2[3] ? { name: n2[3] === 'purl' ? 'purl' : 'knit' } : { name: 'est', implied: true };
      else if (f.vague && (est || /\brib\s+as\b/.test(s))) f = { name: 'est' };
      if (lead && f.name === 'stockinette' && /^(?:p|ws)/.test(lead[2])) f.first = 'p';
      let used = Math.max(cnt ? cnt.index + cnt[0].length : 0, u ? u.index + u.length : 0, f.length ? f.index + f.length : 0);
      const word = cnt ? cnt[2] : /\b(rounds?|rnds?)\b/.test(s) ? 'round' : 'row';
      const o = { op: 'rows', fabric: strip(f), count: cnt && !(u && u.index < cnt.index) ? Math.min(num(cnt[1]), 100000) : null, until: null, kind: /^r(?:ound|nd)/.test(word) ? 'round' : 'row' };
      if (o.count == null) o.until = u;
      const en = endingOf(s);
      if (en && (en.side || en.row)) { o.ending = en; used = Math.max(used, en.index + en.length); }
      // colour, in any place: "with B, knit", "knit 2 rows in B"
      const ym = /\b(?:with|in|using)\s+(?:the\s+)?/g; let w;
      while ((w = ym.exec(s))) {
        const y = this.yarnAt(L, off + w.index + w[0].length, off + s.length, true);
        if (y && y.end - off > used - 60) { o.yarn = y.yarn; used = Math.max(used, y.end - off); break; }
      }
      // "purl 1 row on the right side": says which row that is
      const face = sticky(/\s*,?\s*(?:on|from)\s+(?:the\s+)?(rs|ws|right\s+side|wrong\s+side)\b(?:\s+of\s+(?:the\s+)?(?:work|fabric))?(?:\s*\(?\s*(?:to\s+(?:make|form|create|mark)|for)\s+(?:an?\s+|the\s+)?(?:fold\w*|turn\w*|hem\w*|ridge)[^,;.]*)?/y, s, used);
      if (face) { used += face[0].length; if (o.count === 1) o.side = side(face[1]); }
      // swallow the harmless rest: "in pattern", "even", "every row"
      const more = /^(?:\s*(?:in|as|of|more|further|again|every|each|all|rows?|rounds?|rnds?|patt(?:ern)?\b\.?|est(?:ablished)?\b\.?|set|even|straight|the|st(?:itch)?\b\.?|only|plain|stitches|sts|across|total|on|garment|piece|edge|over|remaining|rem|\d+(?=\s*sts)))+/.exec(s.slice(used));
      if (more) used += more[0].length;
      // stripes: "knit 2 rows A, 2 rows B"
      const bareY = o.yarn == null && sticky(/\s+/y, s, used);
      if (bareY) { const y = this.yarnAt(L, off + used + bareY[0].length, off + s.length, false); if (y && /^\s*(?:[,;.]|$)/.test(src.slice(y.end))) { o.yarn = y.yarn; used = y.end - off; } }
      step(o, off + used);
      return off + used;
    },

    /**
     * "Join shoulder seams, set in sleeves, sew side and sleeve seams": the end of nearly every garment knitted in pieces.
     * Says the same as the seam lines; those win when there are any.
     */
    makingUp(L, a, b) {
      const t = L.low.slice(a, b).trim(), P = this.prog.pieces, called = re => P.some(p => re.test(p.name.toLowerCase()));
      if (!/^(?:(?:and|then|now|finally|next)\s+)*(?:sew|seam|join|set|stitch|close|mattress|with|using)\b/.test(t) || !/\b(?:sew|seam|join|set|stitch|close)/.test(t) || !/shoulder|sleeve|\bsides?\b|under\s*-?arm|raglan/.test(t)) return false;
      if (!called(/front/) || !called(/back/) || /\d\s*(?:sts?|stitch|rows?|rounds?|rnds?)\b|\bk\d|\bp\d|\*|in\s+the\s+round|holder|needle|\bmarkers?\b/.test(t)) return false;
      const found = [], at = this.at(L, a), put = (kind, a, which) => found.push({ kind, a, b: null, which: which || null, implied: true, line: at.line, col: at.col, len: b - a > 0 ? t.length : 1 });
      let m = /(?:\b(left|right)\s+)?shoulders?/.exec(t); if (m) put('shoulders', null, /both|left\s+and\s+right|right\s+and\s+left/.test(t) ? null : m[1]);
      if (/raglan/.test(t)) put('raglan', null);
      else if (/\bset(?:ting)?\s+(?:\w+\s+)?in|armhole|sleeves?\s+(?:tops?\s+|caps?\s+)?(?:in|into|to)\b|\b(?:sew|join|stitch)\s+(?:on\s+|in\s+)?(?:the\s+)?sleeves?(?!\s*(?:and\s+\w+\s+)?(?:seams?|edges?))\b/.test(t)) put('armhole', null);
      if (/(?:sleeve|under\s*-?arm)s?(?:\s+and\s+(?:\w+\s+)?\w+)?\s+(?:seams?|edges?)|sides?\s*(?:seams?\s*)?(?:and|&|\+)\s*(?:the\s+)?(?:sleeve|under\s*-?arm)s?/.test(t) && called(/sleeve/)) put('sides', ['Sleeves']);
      if (/\bsides?\b(?!\s+(?:facing|out|together))|under\s*-?arm/.test(t)) put('sides', null);
      m = /neck\s*-?band|collar/.exec(t); const band = m && P.find(p => p.name.toLowerCase().replace(/[^a-z]/g, '').includes(m[0].replace(/[^a-z]/g, ''))); if (band && found.length) put('sides', [band.name]);
      if (!found.length) return false;
      this.flushBlock(); this.prog.seams.push(...found); return true;
    },

    sewn(what, at, len) {
      const P = this.piece && this.piece.name;
      if (!P) return;
      const has = e => /cast\s*-?\s*on|bottom|\bco\b/.test(e) && /bound|bind|cast\s*-?\s*off|top|\bbo\b/.test(e);
      if (has(what)) this.prog.seams.push({ a: { piece: P, edge: 'bottom' }, b: { piece: P, edge: 'top' }, line: at.line, col: at.col });
      else if (/side|back|cent|long|leg|row|sleeve|edges|seam|up/.test(what) && this.prog.pieces.length === 1) this.prog.seams.push({ a: { piece: P, edge: 'left' }, b: { piece: P, edge: 'right' }, line: at.line, col: at.col, implied: true });
      else this.diag('info', at, len, 'This seam does not say which edges meet.', 'seam: Front.left to Back.right');
    },

    /** A sentence that is a row without a heading. False when it cannot be read as one. */
    loose(L, a, b, part) {
      const over = this.overRows(L, a, b);
      if (over) {
        const was = this.piece && this.piece.steps.length, at = this.at(L, a), ok = this.loose(L, a, over.end, part), st = this.piece && this.piece.steps[this.piece.steps.length - 1];
        if (ok && st && st.op === 'do' && this.piece.steps.length > (was || 0)) this.push({ op: 'cycle', defs: null, nums: null, last: 1, times: over.count ? over.count - 1 : null, until: over.until || null, ending: null, line: at.line, col: at.col, len: b - a });
        return ok;
      }
      const sink = [], r = this.parseBody(L, a, b, sink), at = this.at(L, a), low = L.low.slice(a, b);
      if (!r.nodes.length || r.unknown > r.known || (r.unknown && !this.piece)) {
        const first = /[a-z&\d]+/.exec(low), hint = first && !/^(?:the|to|on|if|it|is|in|for|with|at|this|and|or|be|an|as)$/.test(first[0]) && first[0].length > 2 && !DOING.test(first[0]) ? suggest(first[0]) : null;
        const rowish = /\d+\s*(?:rows?|rounds?|rnds?|sts?)\b|\bk\d|\bp\d|\*/.test(low);
        if (hint && hint !== first[0] && !part && !FINISHING.test(low) && (rowish || b - a < 20)) {
          this.diag('error', at, first[0].length, '"' + L.text.slice(a + first.index, a + first.index + first[0].length) + '" is not an instruction I know, so this sentence was skipped.', 'Did you mean "' + hint + '"?');
          return true;
        }
        const lost = sink.find(d => /^There is no chart/.test(d.message));
        if (lost) { this.diag(lost.level, lost.at, lost.len, lost.message, lost.hint); return true; }
        if (r.nodes.length === 0 && r.assert != null && !r.unknown) { this.flushBlock(); this.push({ op: 'assert', n: r.assert, line: at.line, col: at.col, len: b - a }); return true; }
        if (!r.nodes.length || !rowish || r.unknown > 2 * r.known || !this.piece || FINISHING.test(low)) return false;
      } else if (r.unknown && FINISHING.test(low)) return false;
      for (const d of sink) this.diag(d.level, d.at, d.len, d.message, d.hint);
      this.flushBlock();
      this.push({ op: 'do', body: r.nodes, assert: r.assert, text: L.text.slice(a, b).trim(), line: at.line, col: at.col, len: b - a });
      if (r.nodes.some(x => x.t === 'graft' || (x.t === 'bo' && x.to && !x.to.n))) this.piece.closed = true;
      return true;
    }
  });
  const low0 = (L, a) => L.low.slice(0, a);
  const strip = f => { const o = Object.assign({}, f); delete o.index; delete o.length; return o; };
  /** Stop at "then", a semicolon, or a comma that starts the next instruction. */
  function cutThen(s) {
    const m = new RegExp('\\bthen\\b|;|,?\\s*\\b(?:whilst|while|at\\s+the\\s+same\\s+time)\\b|,\\s*(?=(?:and\\s+)?(?:knit|purl|work|rep|repeat|bind|cast|join|break|cut|turn|place|change|inc|dec|increas\\w+|decreas\\w+|shap\\w+|bo|co)\\b|(?:' + NUM + ')\\s+(?:rows|rounds|rnds)|with\\s+[a-z]{1,3}\\b)').exec(s);
    return m && m.index > 0 ? s.slice(0, m.index) : s;
  }

  KNIT.compile = compile;
  /** Shared with the machine and the editor: length units and fabric names. */
  KNIT.language = { suggest, findFabric, brief };
  if (typeof module !== 'undefined' && module.exports) module.exports = KNIT;
})();
