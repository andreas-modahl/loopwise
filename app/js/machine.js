/*
 * Loopwise stitch machine: Program (AST) -> Sim (every loop, who made it, who
 * holds it, where it went).
 *
 *   KNIT.simulate(program, {maxStitches}) -> Sim     never throws, always ends
 *   KNIT.liveAt(sim, k) -> Int32Array                loops on the needle after stitch k
 *
 * The machine keeps real needle state. A piece's needle is an array of loops
 * read from the RIGHT edge as seen from the right side, plus the position of
 * the working yarn in it. A right side row walks up the array, a wrong side
 * row walks down it, and a round walks up and wraps. Turning early just leaves
 * the position in the middle, so short rows, heels and gussets need no special
 * cases: the stitches that were not reached are simply still there.
 *
 * While a row is being worked:
 *   A  loops ahead, in working order (A[ai] is the next one on the left needle)
 *   D  loops done, in working order (the right needle)
 *   d  +1 working toward the left edge (RS), -1 working toward the right (WS)
 * Needle arrays hold loop ids (numbers) and small marker objects.
 */
(function () {
  'use strict';
  const KNIT = globalThis.KNIT = globalThis.KNIT || {};
  const T = KNIT.T = {
    KNIT: 0, PURL: 1, CASTON: 2, YO: 3, DEC: 4, INC: 5, SLIP: 6, BINDOFF: 7, PICKUP: 8, BOBBLE: 9, WRAP: 10, KTBL: 11, BRIOCHE: 12
  };
  const F = KNIT.F = {
    TURN: 1, EDGE_L: 2, EDGE_R: 4, ROUND_START: 8, PURLISH: 16, SLIPPED_OVER: 32, JOIN: 64, DRAWN: 128, TWISTED: 256, CUT: 512, PASSED: 1024
  };
  /** The start of the round, as an element of a needle. */
  const BOR = { bor: true };
  /** Thrown between rows to leave a borrowed list of steps early; see same(). */
  const HALT = { halt: true };
  const isLoop = x => typeof x === 'number';
  const loopsOf = a => a.filter(isLoop);
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  const sts = n => plural(n, 'st');

  /** A growing Int32 list for the per-row needle snapshots. */
  class Ints {
    constructor(n) { this.a = new Int32Array(n || 1024); this.n = 0; }
    push(v) { if (this.n === this.a.length) { const b = new Int32Array(this.n * 2); b.set(this.a); this.a = b; } this.a[this.n++] = v; }
    done() { return this.a.slice(0, this.n); }
  }

  // ---------------------------------------------------------------- stitches
  /*
   * take = loops used, out = loops made. f is the face and lean the slant as the
   * knitter sees them on the side being worked; the machine turns both to the
   * right side view. p = index of the parent loop, or absent for all / none.
   */
  const K = 1, P = -1;
  const made = (ty, f, o) => Object.assign({ ty, f, lean: 0, fl: 0 }, o);
  const TABLE = {
    k: { take: 1, out: [made(T.KNIT, K)] }, p: { take: 1, out: [made(T.PURL, P)] },
    ktbl: { take: 1, out: [made(T.KTBL, K, { fl: F.TWISTED })] }, ptbl: { take: 1, out: [made(T.KTBL, P, { fl: F.TWISTED })] },
    ssk: { take: 2, out: [made(T.DEC, K, { lean: -1 })] }, ssp: { take: 2, out: [made(T.DEC, P, { lean: 1 })] },
    skp: { take: 2, over: 1, out: [made(T.DEC, K, { lean: -1 })] },
    sssk: { take: 3, out: [made(T.DEC, K, { lean: -1 })] }, sssp: { take: 3, out: [made(T.DEC, P, { lean: 1 })] },
    sk2p: { take: 3, over: 1, out: [made(T.DEC, K, { lean: -1, stack: [0, 2, 1] })] },
    s2kp: { take: 3, over: 2, out: [made(T.DEC, K, { stack: [1, 0, 2] })] },
    kfb: { take: 1, out: [made(T.INC, K, { p: 0 }), made(T.INC, P, { p: 0 })] },
    pfb: { take: 1, out: [made(T.INC, P, { p: 0 }), made(T.INC, K, { p: 0 })] },
    kfbf: { take: 1, out: [made(T.INC, K, { p: 0 }), made(T.INC, P, { p: 0 }), made(T.INC, K, { p: 0 })] },
    m1: { take: 0, out: [made(T.INC, K, { lean: -1, fl: F.TWISTED })] }, m1l: { take: 0, out: [made(T.INC, K, { lean: -1, fl: F.TWISTED })] },
    m1r: { take: 0, out: [made(T.INC, K, { lean: 1, fl: F.TWISTED })] }, m1p: { take: 0, out: [made(T.INC, P, { lean: -1, fl: F.TWISTED })] },
    m1pl: { take: 0, out: [made(T.INC, P, { lean: -1, fl: F.TWISTED })] }, m1pr: { take: 0, out: [made(T.INC, P, { lean: 1, fl: F.TWISTED })] },
    lli: { take: 0, out: [made(T.INC, K, { lean: -1 })] }, rli: { take: 0, out: [made(T.INC, K, { lean: 1 })] },
    yo: { take: 0, out: [made(T.YO, K)] },
    mb: { take: 1, out: [made(T.BOBBLE, K)] }, mbp: { take: 1, out: [made(T.BOBBLE, P)] },
    s2pp: { take: 3, over: 2, out: [made(T.DEC, P, { stack: [1, 0, 2] })] },
    brk: { take: 1, out: [made(T.BRIOCHE, K)] }, brp: { take: 1, out: [made(T.BRIOCHE, P)] },
    brkyobrk: { take: 1, out: [made(T.BRIOCHE, K, { p: 0 }), made(T.YO, K, { none: true }), made(T.BRIOCHE, K, { p: 0 })] },
    brlsldec: { take: 3, out: [made(T.DEC, K, { lean: -1 })] }, brrsldec: { take: 3, out: [made(T.DEC, K, { lean: 1 })] },
    sl: { take: 1, out: [] }, sl1yo: { take: 1, out: [] }, drop: { take: 1, out: [] }
  };
  const cache = new Map();
  function stitch(name) {
    let s = Object.prototype.hasOwnProperty.call(TABLE, name) ? TABLE[name] : cache.get(name);
    if (s) return s;
    const m = /^([kp])(\d+)tog(tbl)?$/.exec(name);
    if (m) {
      const purl = m[1] === 'p';
      s = { take: +m[2], out: [made(T.DEC, purl ? P : K, { lean: (purl ? -1 : 1) * (m[3] ? -1 : 1) })] };
    } else s = TABLE.k;
    cache.set(name, s);
    return s;
  }
  const SHOW = { m1: 'M1', m1l: 'M1L', m1r: 'M1R', m1p: 'M1P', m1pl: 'M1PL', m1pr: 'M1PR', mb: 'MB', mbp: 'MB', lli: 'LLI', rli: 'RLI' };
  function show(node) {
    if (node.t === 'cable') return /^[ct]\d/.test(node.s) ? node.s.toUpperCase() : node.s.replace(/[a-z]+$/, x => x.toUpperCase());
    return SHOW[node.s] || node.s;
  }

  /** Loops a node takes from the left needle: a number, or null when it depends on what is there. */
  function makeUse() {
    const memo = new Map();
    const use = node => {
      let v = memo.get(node);
      if (v !== undefined) return v;
      v = calc(node); memo.set(node, v);
      return v;
    };
    const calc = x => {
      switch (x.t) {
        case 'st':
          if (x.heldFrom) return 0;
          return x.to ? null : x.n * (x.s === 'multi' ? 1 : stitch(x.s).take);
        case 'cable': return x.a + x.b;
        case 'rep': { if (x.to) return null; const c = list(x.body); return c == null ? null : c * x.times; }
        case 'est': case 'fabric': return x.heldFrom ? 0 : x.to ? null : x.n || 0;
        case 'bo': return x.to ? null : x.n;
        case 'hold': return x.n == null ? null : x.which === 'last' ? 0 : x.n;
        case 'chart': return x.n;
        case 'waste': return x.n;
        case 'evenly': case 'ends': case 'graft': return null;
        case 'ds': return 1;
        default: return 0;
      }
    };
    /** Sum over a list; stops at a turn, because later nodes work the other way. */
    const list = (nodes, from) => {
      let s = 0;
      for (let i = from || 0; i < nodes.length; i++) {
        if (nodes[i].t === 'turn' || nodes[i].t === 'wt') return from == null ? null : s;
        const u = use(nodes[i]);
        if (u == null) return null;
        s += u;
      }
      return s;
    };
    return { use, list };
  }
  /** Loops a list leaves on the needle for the ones it takes, or null when that depends. */
  function gives(nodes) {
    let s = 0;
    for (const x of nodes) {
      if (x.t === 'st' && !x.to) s += x.n * (x.s === 'multi' ? x.made.length : x.s === 'sl' || x.s === 'sl1yo' ? 1 : stitch(x.s).out.length);
      else if (x.t === 'cable') s += x.a + x.b; else if (x.t === 'rep' && x.times != null) { const c = gives(x.body); if (c == null) return null; s += c * x.times; } else if (!/^(?:color|pm|sm|rm)$/.test(x.t)) return null;
    }
    return s;
  }

  /*
   * Turning the work round. OTHER_SIDE keeps the stitch and works it from the
   * back (a chart read on a wrong side row). MIRROR also swaps left for right
   * (the second side of a neck, a right front after a left front): the same
   * instructions in the same order, from the other side of the fabric.
   */
  const OTHER_SIDE = {
    k: 'p', ktbl: 'ptbl', k2tog: 'p2tog', k3tog: 'p3tog', ssk: 'ssp', sssk: 'sssp', skp: 'ssp', s2kp: 's2pp', m1: 'm1p', m1l: 'm1pr', m1r: 'm1pl', mb: 'mbp', kfb: 'pfb', brk: 'brp'
  };
  const MIRROR = Object.assign({}, OTHER_SIDE, { k2tog: 'ssp', k3tog: 'sssp', ssk: 'p2tog', skp: 'p2tog', sssk: 'p3tog', sk2p: 'p3tog', m1l: 'm1pl', m1r: 'm1pr', lli: 'm1pl', rli: 'm1pr' });
  const flip = map => { const o = Object.assign({}, map); for (const k in map) if (!(map[k] in o)) o[map[k]] = k; return o; };
  const fromBack = flip(OTHER_SIDE), mirrored = flip(MIRROR);
  Object.assign(mirrored, { p2tog: 'ssk', ssp: 'k2tog', p3tog: 'sssk', sssp: 'k3tog' });
  const twin = new WeakMap();
  const swapSide = s => s === 'RS' ? 'WS' : s === 'WS' ? 'RS' : s;
  const swapEdge = e => e === 'left' ? 'right' : e === 'right' ? 'left' : e;
  /** A step, a row or a stitch as it is worked on the mirrored side. */
  function mirror(x) {
    if (Array.isArray(x)) return x.map(mirror);
    if (!x || typeof x !== 'object') return x;
    if (twin.has(x)) return twin.get(x);
    const y = Object.assign({}, x);
    twin.set(x, y); twin.set(y, x);
    if (x.t === 'st') {
      if (x.s === 'multi') y.made = x.made.map(m => mirrored[m] || m); else y.s = mirrored[x.s] || (/^k\d+tog$/.test(x.s) ? x.s.replace('k', 'p') + 'tbl' : /^p\d+tog/.test(x.s) ? x.s.replace('p', 'k').replace(/(?:tbl)?$/, m => m ? '' : 'tbl') : x.s);
      if (x.s === 'sl') y.wyif = !x.wyif;
    } else if (x.t === 'cable') { y.front = !x.front; y.fa = x.fa === 'k' ? 'p' : 'k'; y.fb = x.fb === 'k' ? 'p' : 'k'; } else if (x.t === 'bo') { if (!x.patt) y.purl = !x.purl; } else if (x.t === 'evenly' && x.purl !== undefined) y.purl = !x.purl;
    else if (x.t === 'pickup') { y.edge = swapEdge(x.edge); y.purl = !x.purl; }
    if (x.body) y.body = mirror(x.body);
    if (x.alt) y.alt = mirror(x.alt);
    if (x.def) y.def = mirror(x.def);
    if (x.defs) y.defs = mirror(x.defs);
    if (x.a && Array.isArray(x.a)) { y.a = mirror(x.a); y.b = mirror(x.b); }
    if (x.steps) y.steps = mirror(x.steps);
    if (x.side) y.side = swapSide(x.side);
    if (x.ending) y.ending = Object.assign({}, x.ending, { side: swapSide(x.ending.side) });
    if (x.sched) y.sched = x.sched.map(g => Object.assign({}, g, { side: swapSide(g.side) }));
    if (x.op === 'rows' && /^(?:knit|purl)$/.test(x.fabric.name)) y.fabric = { name: x.fabric.name === 'knit' ? 'purl' : 'knit' };
    if (x.op === 'caston') y.mirror = !x.mirror;
    return y;
  }
  const has = (nodes, test) => nodes.some(x => test(x) || (x.body && has(x.body, test)));
  const USES = new Set(['st', 'cable', 'rep', 'est', 'fabric', 'bo', 'evenly', 'ends', 'chart', 'waste']);
  const isTurn = x => x.t === 'turn' || x.t === 'wt';

  // ----------------------------------------------------------------- machine
  class Machine {
    constructor(prog, opts) {
      this.prog = prog;
      this.max = Math.max(100, Math.min((opts && opts.maxStitches) || 60000, 2000000));
      this.maxRows = 60000;
      this.cap = 4096;
      this.n = 0;
      this.f = {
        type: new Uint8Array(4096), face: new Int8Array(4096), dir: new Int8Array(4096), row: new Int32Array(4096), col: new Int32Array(4096),
        piece: new Uint16Array(4096), yarn: new Uint8Array(4096), parents: new Int32Array(5 * 4096), prev: new Int32Array(4096), consumedBy: new Int32Array(4096),
        layer: new Int8Array(4096), lean: new Int8Array(4096), flags: new Uint16Array(4096), srcLine: new Int32Array(4096)
      };
      this.ops = []; this.rows = []; this.pieces = []; this.worn = new Map(); this.links = []; this.rowEnds = [];
      this.diags = (prog.diagnostics || []).slice();
      this.said = new Map();
      this.holders = new Map(); this.lastHolder = null;
      this.wrapped = new Set(); this.doubled = new Set();
      this.att = new Map();                    // loop -> yarn overs lying on it (brioche)
      this.snap = { ids: new Ints(16384), at: new Ints(1024) };   // per row: behind, ahead, done
      this.away = new Ints(64);                // pairs (loop, next stitch id) for loops taken off the needle
      this.full = false; this.maxLive = 0;
      const u = makeUse(); this.use = u.use; this.useList = u.list;
      this.gauge = prog.gauge || { sts: 20, rows: 28 };
      this.r = null;                           // open row
      this.P = null;                           // current piece
      this.yarn = 0; this.last = -1;
    }

    // ---- reporting
    diag(level, at, message, hint) {
      if (this.hush) return;
      const line = (at && at.line) || this.line || 1, key = line + '|' + level;
      const c = this.said.get(key) || [];
      if (c.length >= 3 || c.includes(message) || this.diags.length > 600) return;
      c.push(message); this.said.set(key, c);
      const d = { level, line, col: (at && at.col) || 1, len: (at && at.len) || 1, message };
      if (hint) d.hint = hint;
      this.diags.push(d);
    }

    // ---- storage
    grow() {
      const c = Math.min(this.cap * 2, this.max + 64);
      for (const k in this.f) { const o = this.f[k], b = new o.constructor(k === 'parents' ? 5 * c : c); b.set(o); this.f[k] = b; }
      this.cap = c;
    }
    /** Make one loop. par: parent ids, topmost first. Returns its id, or -1 when the limit is reached. */
    make(type, face, par, o) {
      if (this.n >= this.max) {
        if (!this.full) { this.full = true; this.diag('warning', null, 'The simulation stops here: it has reached its limit of ' + this.max + ' stitches.'); }
        return -1;
      }
      if (this.n >= this.cap) this.grow();
      this.ensureRow();
      const f = this.f, i = this.n++, r = this.r, Q = this.P;
      if ((type === T.KNIT || type === T.PURL)) type = face > 0 ? T.KNIT : T.PURL;   // named as seen from the right side
      f.type[i] = type; f.face[i] = face; f.dir[i] = -r.d; f.row[i] = r.index; f.col[i] = r.wi; f.piece[i] = Q.index;
      f.yarn[i] = o && o.yarn != null ? o.yarn : this.yarn;
      f.prev[i] = this.last; f.consumedBy[i] = -1; f.layer[i] = (o && o.layer) || 0; f.lean[i] = (o && o.lean) || 0;
      f.srcLine[i] = (o && o.line) || this.line || 1;
      let fl = (o && o.fl) || 0;
      if (face < 0) fl |= F.PURLISH;
      if (Q.turned) { fl |= F.TURN; Q.turned = false; }
      if (Q.joining) { fl |= F.JOIN; Q.joining = false; }
      if (r.first < 0) { r.first = i; if (r.round && r.fromStart) fl |= F.ROUND_START; }
      r.last = i;
      f.flags[i] = fl;
      const base = 5 * i;
      let k = 0;
      if (par) for (const p of par) {
        if (k < 5) f.parents[base + k++] = p;
        if (f.consumedBy[p] < 0) f.consumedBy[p] = i;
      }
      for (; k < 5; k++) f.parents[base + k] = -1;
      this.ops.push((o && o.op) || 'k');
      this.last = i; r.wi++;
      if (r.yarnUsed == null) r.yarnUsed = f.yarn[i]; else if (r.yarnUsed !== f.yarn[i]) r.yarnUsed = -1;
      return i;
    }

    // ---- pieces
    startPiece(name, line) {
      this.closeRow();
      const p = {
        index: this.pieces.length, name, line, needle: [], pos: 0, nextD: 1, ring: false, flat: false, soft: false, turned: false, joining: false,
        first: this.n, last: this.n - 1, left: [], right: [], bottom: [], chunks: [], flap: null, gap: null,
        height: 0, startH: 0, mark: 0, courses: 0, rowNo: 0, hist: [], block: [], cycle: null, fab: null, uni: [], roundSts: 0, castRow: -1, emptySaid: false,
        maxH: 0, arm: null, shoulder: null, neck: null,           // heights and the side the neck is on
        log: [], splitAt: null, side: null, sideD: 0, restKey: null, both: null, divide: -1, charts: new Map(), stripe: null
      };
      this.pieces.push(p); this.P = p; this.last = -1; this.yarn = 0;
      return p;
    }
    live() { return this.r ? this.countAhead() + loopsOf(this.r.D).length + this.r.behindN : loopsOf(this.P.needle).length; }

    /** Cast on for an empty needle. The tail is at the start, so the yarn ends where row 1 begins. */
    castOn(n, at) {
      const Q = this.P;
      this.closeRow();
      Q.ring = Q.flat = Q.soft = false; Q.needle = []; Q.pos = 0; Q.nextD = -1; Q.turned = false; this.last = -1; Q.fab = null; Q.uni = [];
      this.line = at.line;
      this.openRow({ label: 'Cast on', text: at.text || 'Cast on ' + n, line: at.line, d: -1, silent: true });
      const ids = [];
      for (let i = 0; i < n; i++) { const id = this.make(T.CASTON, 1, null, { op: 'co', line: at.line }); if (id < 0) break; ids.push(id); }
      const r = this.r;
      if (r && r.first >= 0) this.snapshot(r, [], [], ids);
      this.r = null;
      Q.needle = ids.slice().reverse(); Q.pos = 0; Q.nextD = 1; Q.turned = true; Q.castRow = this.rows.length - 1;
      ids.forEach((id, i) => { this.f.col[id] = ids.length - 1 - i; });
      if (!Q.bottom.length) Q.bottom = Q.needle.slice();
      if (ids.length) Object.assign(this.rows[this.rows.length - 1], { first: ids[0], last: ids[ids.length - 1], count: ids.length });
      this.maxLive = Math.max(this.maxLive, ids.length);
      Q.startH = Q.mark = Q.height;
    }
    /** Joined knitting, or a first row on the wrong side, starts at the other end of the cast-on. */
    flipCastOn() {
      const Q = this.P, row = this.rows[Q.castRow], f = this.f;
      if (!row) return;
      for (let i = row.first; i <= row.last; i++) { f.dir[i] = -1; f.col[i] = i - row.first; }
      row.side = 'RS';
      Q.needle.reverse(); Q.bottom = Q.needle.slice();
    }
    freshCastOn() { const Q = this.P; return Q.castRow >= 0 && Q.castRow === this.rows.length - 1 && !this.r; }

    join(at) {
      this.closeRow();
      const Q = this.P;
      if (Q.ring) { Q.soft = false; return; }
      if (!Q.needle.length) { this.diag('warning', at, 'There is nothing on the needle to join.'); return; }
      if (this.freshCastOn()) { this.flipCastOn(); Q.turned = false; } else Q.needle = Q.needle.slice(Q.pos).concat(Q.needle.slice(0, Q.pos));
      Q.pos = 0; Q.nextD = 1; Q.ring = true; Q.flat = Q.soft = false; Q.joining = true;
      if (!this.freshCastOn()) Q.turned = false;
    }
    /** Cut the round open where the yarn is; from here it is worked back and forth. */
    unjoin() {
      const Q = this.P;
      Q.needle = Q.needle.slice(Q.pos).concat(Q.needle.slice(0, Q.pos)).filter(x => isLoop(x) || x.m !== undefined);
      Q.pos = 0; Q.ring = Q.flat = Q.soft = false; Q.nextD = 1;
    }

    // ---- rows
    /**
     * Open a row. Nothing is recorded until a stitch is made or slipped, so a
     * statement that only moves loops to a holder leaves no course behind.
     */
    openRow(o) {
      const Q = this.P, d = o.d || (Q.ring && !Q.flat ? 1 : Q.nextD), N = Q.needle, r = {
        label: o.label, text: o.text || '', line: o.line, d, D: [], A: null, ai: 0, wi: 0, first: -1, last: -1, index: -1, round: Q.ring && !Q.flat, flatRing: Q.ring && Q.flat,
        fromStart: Q.pos === 0, behind: null, behindN: 0, turnedEnd: false, started: false, def: o.def || null, nextDef: o.nextDef || null, fabKey: null, short: false,
        yarnUsed: null, moved: 0, silent: !!o.silent, uni: null, excused: false, dry: false, newBor: false, chunk: null, lp: 0, startPos: Q.pos, awayFrom: this.away.n
      };
      if (Q.ring) {
        if (!Q.flat) { r.A = N.slice(Q.pos); r.behind = N.slice(0, Q.pos); } else if (d > 0) { r.A = N.slice(Q.pos).concat([BOR], N.slice(0, Q.pos)); r.behind = []; } else { r.A = N.slice(0, Q.pos).reverse().concat([BOR], N.slice(Q.pos).reverse()); r.behind = []; }
      } else if (d > 0) { r.A = N.slice(Q.pos); r.behind = N.slice(0, Q.pos); } else { r.A = N.slice(0, Q.pos).reverse(); r.behind = N.slice(Q.pos); }
      r.behindN = loopsOf(r.behind).length;
      r.startAtEdge = !r.flatRing || !!(N.length && (d > 0 ? N[(Q.pos - 1 + N.length) % N.length] : N[Q.pos % N.length]).seg) || !N.some(x => x.seg);
      r.A0 = loopsOf(r.A);
      r.total = r.A0.length + r.behindN;
      this.r = r;
      if (o.line) this.line = o.line;
      return r;
    }
    ensureRow() {
      if (!this.r) this.openRow({ label: null, line: this.line, text: this.text });
      const r = this.r, Q = this.P;
      if (r.index >= 0) return r;
      if (r.label == null) r.label = (r.round ? 'Round ' : 'Row ') + ++Q.rowNo;
      r.index = this.rows.length;
      if (Q.stripe && !r.silent) { const S = Q.stripe, y = S.seq[S.i++ % S.seq.length]; if (!r.colorSet) this.yarn = y; }
      this.rows.push({ piece: Q.index, label: r.label, first: this.n, last: this.n - 1, side: r.d > 0 ? 'RS' : 'WS', round: r.round, line: r.line || this.line || 1, by: this.stepLine || r.line || this.line || 1, count: 0, text: r.text, shortRow: false });
      if (this.rows.length >= this.maxRows && !this.full) { this.full = true; this.diag('warning', null, 'The simulation stops here: it has reached its limit of ' + this.maxRows + ' rows.'); }
      return r;
    }
    snapshot(r, behind, ahead, done) {
      const s = this.snap;
      while (s.at.n < 3 * r.index) s.at.push(s.ids.n);
      s.at.push(s.ids.n); for (const x of behind) if (isLoop(x)) s.ids.push(x);
      s.at.push(s.ids.n); for (const x of ahead) if (isLoop(x)) s.ids.push(x);
      s.at.push(s.ids.n); for (const x of done) if (isLoop(x)) s.ids.push(x);
    }

    countAhead() { const r = this.r; let c = 0; for (let i = r.ai; i < r.A.length; i++) if (isLoop(r.A[i])) c++; return c; }

    /** Finish the row: check it, put the needle back together, decide where the yarn is. */
    closeRow(o) {
      const r = this.r;
      if (!r) return;
      const Q = this.P;
      Q.faced = 0;
      if (r.index < 0 && !r.moved) {                      // nothing happened: put everything back
        this.r = null;
        const rest = r.D.concat(r.A.slice(r.ai));
        if (rest.length !== r.A.length) this.reassemble(r, rest, 0);
        else if (r.D.length) this.reassemble(r, rest, r.D.length);
        return;
      }
      if (!r.turnedEnd && r.index >= 0 && !this.full) this.finishRow(r, o);
      const rest = r.A.slice(r.ai), restN = this.restToLimit(r, rest), D = r.D;
      if (r.index >= 0) this.edges(r, rest);
      const row = r.index >= 0 ? this.rows[r.index] : null;
      this.r = null;
      this.reassemble(r, D.concat(rest), D.length, rest);
      const f = this.f, live = loopsOf(Q.needle).length;
      if (r.ball && row) Q.both = Object.assign({ d: r.d }, r.ball);
      if (row) {
        row.first = r.first >= 0 ? r.first : this.n; row.last = r.first >= 0 ? r.last : this.n - 1;
        row.count = live;
        // loops set aside after the last stitch of the row are gone when that stitch is made
        for (let k = this.away.n - 1; k > r.awayFrom && this.away.a[k] === this.n; k -= 2) if (this.n > row.first) this.away.a[k] = this.n - 1;
        if (r.round && r.turnedEnd) row.round = false;
        row.shortRow = r.short = restN > 0 || (r.round && r.turnedEnd) || (!r.round && r.behindN > 0) || r.flatRing;
        // positions, counted from the right edge as seen from the right side
        if (r.first >= 0) {
          const worked = r.wi, right = r.d > 0 ? (r.flatRing ? this.ringRight(r) : r.behindN) : (r.flatRing ? this.ringRight(r, worked) : loopsOf(rest).length);
          for (let i = r.first; i <= r.last; i++) f.col[i] = right + (r.d > 0 ? f.col[i] : worked - 1 - f.col[i]);
        }
        this.snapshot(r, r.behind, r.A0, D);
        if (r.chunk) Q.chunks.push({ ids: r.d > 0 ? r.chunk : r.chunk.slice().reverse(), d: r.d, h: Q.height });
        if (r.wi >= 0.6 * Math.max(1, r.total) || r.round) { Q.height++; if (Q.height > Q.maxH) Q.maxH = Q.height; }
        Q.courses++; Q.lastWorked = r.wi;
        if (r.round) Q.roundSts += Math.max(0, row.last - row.first + 1);
        Q.fab = r.fabKey ? { key: r.fabKey, i: r.fabI } : null;
        Q.uni.push(r.uni || 'mix'); if (Q.uni.length > 6) Q.uni.shift();
        if (r.yarnUsed != null && r.yarnUsed >= 0) this.yarn = r.yarnUsed;
        this.maxLive = Math.max(this.maxLive, live);
        this.last = r.last >= 0 ? r.last : this.last;
      }
      if (!live) { Q.ring = Q.flat = Q.soft = false; Q.needle = []; Q.pos = 0; Q.nextD = 1; Q.turned = false; }
    }
    ringRight(r, worked) { const L = loopsOf(this.P.needle).length || 1, at = loopsOf(this.P.needle.slice(0, this.P.pos)).length; return r.d > 0 ? Math.max(0, at - r.wi) : at % L; }
    /** A flap that lies on both sides of the start of the round: its rows run on past that point to their own end. */
    astride(r) {
      if (!r.flatRing || r.d < 0 || !r.def || r.def.kind !== 'row') return false;
      const b = r.A.indexOf(BOR), hi = r.A.findIndex(x => x.seg === 'hi'), lo = r.A.findIndex(x => x.seg === 'lo');
      return b >= 0 && hi > b && (lo < 0 || lo > hi);
    }
    /** Loops between here and the point this row is expected to reach. */
    restToLimit(r, rest) {
      let c = 0; const astride = this.astride(r);
      for (const x of rest) {
        if (r.flatRing && (x === BOR && r.d > 0 && !astride || x.seg === (r.d > 0 ? 'hi' : 'lo'))) break;
        if (isLoop(x)) c++;
      }
      return c;
    }

    /** End of row without a turn: anything not reached is either meant (a flap), or a mistake to report and repair. */
    finishRow(r, o) {
      const Q = this.P;
      let left = this.countTo({ kind: 'end', n: 0 }) || 0;
      if (!left) return;
      const nx = r.nextDef, rowish = r.def && r.def.kind === 'row';
      const closed = r.def && this.useList(r.def.body) != null;
      if (r.newBor || r.stay) return;
      if (Q.ring && rowish && nx && nx.kind === 'row' && nx.side !== r.def.side && (closed || Q.flat) && (Q.flat || nx.side === 'WS')) { r.turnedEnd = true; return; }
      if (r.dry) left = 0;
      if (!r.excused && left) {
        const name = r.def ? r.label : r.label && r.label !== 'null' ? r.label : 'This row';
        this.diag('error', (r.def && { line: r.line, col: r.def.col, len: Math.min(r.def.text.length, 80) }) || { line: r.line }, name + ' leaves ' + sts(left) + ' unworked: ' + r.total + ' on the needle, ' + (r.total - r.behindN - left) + ' used.',
          'End with "k to end", or add "turn" if this is meant to be a short row.');
      }
      let guard = this.max;
      while (left-- > 0 && guard-- > 0 && !this.full) this.est();
    }

    /** Note the selvedge loops of a flat row, and the flap edges of short rows in the round. */
    edges(r, rest) {
      const Q = this.P, f = this.f;
      if (r.round && !r.turnedEnd) return;
      const ring = r.flatRing || r.round, D = loopsOf(r.D);
      const first = D.length ? D[0] : r.first, last = D.length ? D[D.length - 1] : r.last;
      if (first < 0 || first == null) return;
      // the turns of a heel are not the edge of the flap: only full-width rows count
      const atStart = !ring ? r.behindN === 0 : r.startAtEdge, atEnd = r.round || (!ring ? !rest.some(isLoop) : this.restToLimit(r, rest) === 0);
      const store = ring ? (Q.flap || (Q.flap = { left: [], right: [] })) : Q;
      const add = (side, id) => { const a = store[side]; if (a[a.length - 1] !== id) a.push(id); };
      if (ring && !(atStart && atEnd)) return;
      if (!ring && r.index >= 0) { const e = [-1, -1]; if (atStart) e[r.d > 0 ? 0 : 1] = first; if (atEnd) e[r.d > 0 ? 1 : 0] = last; this.rowEnds[r.index] = e; }
      if (atStart) { add(r.d > 0 ? 'right' : 'left', first); if (!ring && f.row[first] === r.index) f.flags[first] |= r.d > 0 ? F.EDGE_R : F.EDGE_L; }
      if (atEnd) { add(r.d > 0 ? 'left' : 'right', last); if (!ring && f.row[last] === r.index) f.flags[last] |= r.d > 0 ? F.EDGE_L : F.EDGE_R; }
    }

    /** Turn the working-order list back into the needle array and place the yarn in it. */
    reassemble(r, list, t, rest) {
      const Q = this.P, worked = r.index >= 0;
      if (Q.ring) {
        const turned = r.turnedEnd;
        if (!Q.flat && !turned) {
          Q.needle = r.behind.concat(list); Q.pos = r.behind.length + t;
          if (r.newBor && t < list.length) { Q.needle = Q.needle.slice(Q.pos).concat(Q.needle.slice(0, Q.pos)); Q.pos = 0; }
          if (!list.slice(t).some(isLoop)) Q.pos = 0;
          return;
        }
        // short rows in the round: keep the start of the round and both ends of the worked part marked
        let full = Q.flat ? list : r.behind.concat(list, [BOR]);
        let p = Q.flat ? t : r.behind.length + t;
        const start = Q.flat ? 0 : r.behind.length;
        const near = r.d > 0 ? 'lo' : 'hi', far = r.d > 0 ? 'hi' : 'lo';
        const out = [];
        let np = 0;
        const doneHasFar = Q.flat ? list.slice(0, t).some(x => x.seg === far) : true, noNear = !Q.flat || !full.some(x => x.seg === near);
        for (let i = 0; i <= full.length; i++) {
          if (i === start && noNear && worked) out.push({ seg: near });
          if (i === p) {
            np = out.length;
            if (worked) {
              if (doneHasFar || !full.some(x => x.seg === far)) out.push({ seg: far });
              const next = full.slice(p).find(x => isLoop(x) || x.seg === far);
              if (turned && next !== undefined && (isLoop(next) || doneHasFar)) out.push({ gap: true });
            }
          }
          if (i < full.length && !(doneHasFar && worked && full[i].seg === far)) out.push(full[i]);
        }
        full = out; p = np;
        if (r.d < 0) { full.reverse(); p = full.length - p; }
        const b = full.indexOf(BOR);
        const reachedStart = r.d > 0 && !turned && b >= 0 && !full.slice(Math.min(p, b), Math.max(p, b)).some(isLoop);
        Q.needle = full.slice(b + 1).concat(full.slice(0, b));
        const L = Math.max(1, Q.needle.length);
        Q.pos = p <= b ? (full.length - b - 1 + p) % L : (p - b - 1) % L;
        if (reachedStart) { this.leaveFlat(); Q.pos = 0; Q.nextD = 1; return; }
        Q.flat = true;
        if (worked) { Q.nextD = -r.d; Q.turned = true; }
        return;
      }
      const gap = r.turnedEnd && worked && list.slice(t).some(isLoop) ? [{ gap: true }] : [];
      const w = list.slice(0, t).concat(gap, list.slice(t));
      if (r.d > 0) { Q.needle = r.behind.concat(w); Q.pos = r.behind.length + t; } else { Q.needle = w.slice().reverse().concat(r.behind); Q.pos = w.length - t; }
      if (worked && r.stay) return;                                     // "do not turn": the next row goes on along the needle
      if (worked) { Q.nextD = -r.d; Q.turned = true; }
      if (worked && r.slide) { Q.nextD = r.d; Q.pos = r.d > 0 ? 0 : Q.needle.length; Q.turned = false; }
    }
    /** Short rows are over: forget their end marks. */
    leaveFlat() {
      const Q = this.P, before = Q.needle.slice(0, Q.pos), keep = x => !x.seg;
      Q.pos = before.filter(keep).length; Q.needle = Q.needle.filter(keep); Q.flat = false; Q.nextD = 1; Q.turned = false;
    }

    // ---- moving along the row
    /** Next loop from the left needle; markers met on the way go across. null when there is none. */
    shift() {
      const r = this.r;
      if (!r) return null;
      r.heldNow = false;
      const end = r.A.length;
      let i = r.ai;
      while (i < end && !isLoop(r.A[i])) i++;
      if (i >= end) return null;
      for (let k = r.ai; k < i; k++) if (!r.A[k].gap) r.D.push(r.A[k]); else if (r.lp) r.gapAt = r.lp;
      r.ai = i + 1; r.lp++;
      const id = r.A[i];
      if (this.wrapped.size) this.wrapped.delete(id);
      if (this.doubled.size) this.doubled.delete(id);
      return id;
    }
    peek() { const r = this.r; for (let i = r.ai; i < r.A.length; i++) if (isLoop(r.A[i])) return r.A[i]; return null; }

    /** How many loops lie before a target, less the ones it says to leave. null = no such place ahead. */
    countTo(to) {
      const r = this.r;
      let c = 0, lastMarker = -1;
      if (to.kind === 'right') { const n = to.n - loopsOf(r.D).length; return n > this.countAhead() ? null : n; }
      if (to.kind === 'centre') return r.A0.length % 2 ? ((r.A0.length - 1) >> 1) - r.lp - (to.n || 0) : null;
      if (r.stop != null && (to.kind === 'needle' || (to.kind === 'end' && to.open))) return r.stop - r.lp - (to.n || 0);
      if (to.kind === 'needle') to = Object.assign({}, to, { kind: 'end' });
      const minus = to.n || 0, far = r.d > 0 ? 'hi' : 'lo';
      const pastSeg = r.flatRing && r.d > 0 && !(r.willTurn || (r.nextDef && r.nextDef.kind === 'row')), astride = !pastSeg && this.astride(r);
      for (let i = r.ai; i < r.A.length; i++) {
        const x = r.A[i];
        if (isLoop(x)) {
          if (to.kind === 'wrap' && this.wrapped.has(x)) return c - minus;
          if (to.kind === 'ds' && this.doubled.has(x)) return c - minus;
          c++; continue;
        }
        // markers left bare by stitches going to a holder do not count
        if (to.kind === 'marker' && x.m !== undefined && !(r.heldNow && !c) && (to.name == null || x.m === to.name)) return c - minus;
        if (to.kind === 'lastmarker' && x.m !== undefined) lastMarker = c;
        if (to.kind === 'gap' && x.gap) return c - minus;
        if (to.kind === 'end' && r.flatRing && ((x.seg === far && !pastSeg) || (x === BOR && r.d > 0 && !astride))) return c - minus;
      }
      if (to.kind === 'lastmarker') return lastMarker < 0 ? null : lastMarker - minus;
      // the start of the round carries a marker too
      if (to.kind === 'marker' && to.name == null && r.round && c && (r.D.some(x => x.m !== undefined) || (r.def && has(r.def.body, x => x.t === 'sm')))) return c - minus;
      return to.kind === 'end' ? c - minus : null;
    }
    /** Resolve a target for a node: complains once and falls back to the end of the row. */
    reach(to, node, reserve) {
      let c = this.countTo(to);
      if (c == null) {
        const what = { marker: 'marker' + (to.name ? ' ' + to.name.toUpperCase() : ''), lastmarker: 'marker', centre: 'centre stitch', right: 'way to have ' + to.n + ' sts on the right needle', gap: 'gap', wrap: 'wrapped stitch', ds: 'double stitch' }[to.kind] || 'place';
        this.diag('error', node, 'There is no ' + what + (to.kind === 'right' ? '' : ' ahead on the needle') + ' in ' + this.where() + '.', to.kind === 'marker' ? 'Place one first with "pm".' : null);
        c = this.countTo({ kind: 'end', n: 0 }) || 0; reserve = reserve || 0;
        return Math.max(0, c - reserve);
      }
      if (to.kind === 'needle' && this.r.stop == null && this.P.ring && !this.needleSaid) {
        this.needleSaid = true;
        this.diag('warning', node, 'It is not clear how many stitches are on each needle, so "needle" is read as the whole round.', 'Write "Needle 1: ..., Needle 2: ..." or repeat the part between stars once for each needle.');
      }
      if ((to.kind === 'end' || to.kind === 'needle') && to.open && reserve) c -= reserve;
      if (c < 0) {
        const n = (to.n || 0) + (to.open ? reserve || 0 : 0);
        this.diag('error', node, this.where() + ' needs ' + sts(n) + ' here but only ' + (c + n) + ' ' + (c + n === 1 ? 'is' : 'are') + ' left.');
        c = 0;
      }
      return c;
    }
    where() { const r = this.r; return r && r.label ? r.label : 'this row'; }

    short(node, need, got) {
      const r = this.r;
      if (r.dry) return;
      r.dry = true;
      if (!r.total && !this.P.emptySaid) { this.P.emptySaid = true; this.diag('error', node, 'There are no stitches on the needle.', 'Start with "Cast on 40 sts."'); return; }
      if (!r.total) return;
      const want = r.def ? this.useList(r.def.body) : null;
      this.diag('error', node, cap(this.where()) + ' runs out of stitches' + (want != null && want > r.total - r.behindN ? ': it uses ' + want + ' but there are ' + (r.total - r.behindN) + ' on the needle.' : ' at "' + show(node.s ? node : { s: 'k' }) + '": it needs ' + sts(need) + ' and ' + got + (got === 1 ? ' is' : ' are') + ' left.'));
    }

    // ---- stitches
    expand(par) {
      if (!this.att.size) return par;
      const out = [];
      for (const p of par) { out.push(p); const a = this.att.get(p); if (a) { out.push(...a); this.att.delete(p); } }
      return out;
    }
    note(kind) { const r = this.r; r.uni = r.uni == null || r.uni === kind ? kind : 'mix'; }

    doStitch(node, name) {
      const s = stitch(name || node.s);
      if (this.full || (s.take && this.r && this.r.dry)) return false;
      this.ensureRow();
      if (s.take) this.wrapRound();
      const r = this.r, d = r.d;
      const loops = [];
      for (let i = 0; i < s.take; i++) { const x = this.shift(); if (x == null) break; loops.push(x); }
      if (loops.length < s.take) {
        this.short(node, s.take, loops.length);
        if (loops.length) for (const x of loops) this.plain(x, node);
        return false;
      }
      const nm = name || node.s, op = show({ s: nm }), f = this.f;
      if (s.take > 1) r.closed = r.gapAt != null && r.gapAt > r.lp - s.take && r.gapAt < r.lp;
      if (nm === 'sl' || nm === 'sl1yo') {
        this.ensureRow();
        const id = loops[0];
        f.flags[id] |= F.PASSED;
        if (nm === 'sl1yo') { const y = this.make(T.YO, 1, null, { op: 'sl1yo', yarn: node.yarn, line: node.line }); if (y >= 0) { const a = this.att.get(id) || []; a.push(y); this.att.set(id, a); } } else r.wi++;
        r.D.push(id);
        return true;
      }
      if (nm === 'drop') { r.moved++; this.away.push(loops[0]); this.away.push(this.n); return true; }
      if (nm === 'k' || nm === 'ktbl') this.note('k'); else if (nm === 'p' || nm === 'ptbl') this.note('p'); else if (s.take) this.note(s.out[0].f > 0 ? 'k' : 'p');
      if (s.over) for (let i = 0; i < s.over; i++) f.flags[loops[i]] |= F.SLIPPED_OVER;
      for (const o of s.out) {
        const face = o.ty === T.YO ? 1 : o.f * d, lean = o.lean * d;
        let par = null;
        if (s.take && !o.none) {
          if (o.p != null) par = this.expand([loops[o.p]]);
          else if (loops.length === 1) par = this.expand(loops);
          else {
            // Topmost loop on the right side first. On the knit side the loop that
            // leans is on top; seen from its back the pile is the other way up.
            let q = o.stack ? o.stack.map(i => loops[i]) : (o.lean > 0) === (o.f > 0) ? loops.slice().reverse() : loops;
            if (o.f * d < 0 && !o.stack) q = q.slice();
            if (d < 0 && o.stack) q = q.slice().reverse();
            par = this.expand(q);
          }
        }
        const id = this.make(o.ty, face, par, { op, yarn: node.yarn, lean, fl: o.fl, line: node.line });
        if (id < 0) return false;
        r.D.push(id);
      }
      return true;
    }
    /**
     * Sock patterns pick up the second side of the flap and knit on past the old
     * start of the round to a new one. That is a new round, begun in the middle
     * of a sentence.
     */
    wrapRound() {
      const r = this.r;
      if (!r.round || !r.def || r.dry || r.again || this.peek() != null || !has(r.def.body, x => (x.t === 'pm' && x.bor) || x.t === 'pickup')) return;
      const { label, line, text, def } = r;
      r.nextDef = null;
      this.closeRow();
      if (!this.P.needle.some(isLoop) || !this.P.ring) return;
      const q = this.openRow({ label, line, text, def });
      q.again = q.newBor = true;
      this.ensureRow();
    }
    /** Knit a loop plainly, used to recover. */
    plain(x, node) { const id = this.make(T.KNIT, this.r.d, this.expand([x]), { op: 'k', line: node && node.line }); if (id >= 0) this.r.D.push(id); }

    multi(node) {
      if (this.full || (this.r && this.r.dry)) return false;
      this.ensureRow();
      const r = this.r, x = this.shift();
      if (x == null) { this.short(node, 1, 0); return false; }
      const par = this.expand([x]);
      this.note('mix');
      for (const m of node.made) {
        const yo = m === 'yo', id = this.make(yo ? T.YO : T.INC, yo ? 1 : (m[0] === 'p' ? -1 : 1) * r.d, yo ? null : par, { op: node.made.join('-'), yarn: node.yarn, line: node.line });
        if (id < 0) return false;
        r.D.push(id);
      }
      return true;
    }

    cable(node) {
      if (this.full || (this.r && this.r.dry)) return false;
      this.ensureRow();
      const r = this.r, need = node.a + node.b, L = [];
      for (let i = 0; i < need; i++) { const x = this.shift(); if (x == null) break; L.push(x); }
      if (L.length < need) { this.short(node, need, L.length); L.forEach(x => this.plain(x, node)); return false; }
      this.note('mix');
      const op = show(node), one = (x, f, layer) => { const id = this.make(f === 'p' ? T.PURL : T.KNIT, (f === 'p' ? -1 : 1) * r.d, this.expand([x]), { op, yarn: node.yarn, layer: layer * r.d, line: node.line }); if (id >= 0) r.D.push(id); return id >= 0; };
      // a waits on the cable needle: in front of the work it crosses over, behind it goes under
      const aLayer = node.front ? 1 : -1;
      for (let i = node.a; i < need; i++) if (!one(L[i], node.fb, -aLayer)) return false;
      for (let i = 0; i < node.a; i++) if (!one(L[i], node.fa, aLayer)) return false;
      return true;
    }

    /** What "as established" means over this row: 'k', 'p', or null for "read each stitch". */
    estMode() {
      const Q = this.P, u = Q.uni, n = u.length, a = u[n - 1], b = u[n - 2], c = u[n - 3], d = this.r.d;
      if (this.r.round) {
        if (a === 'k') return b === 'p' && c === 'k' && u[n - 4] === 'p' ? 'p' : 'k';
        if (a === 'p') return b === 'p' ? 'p' : 'k';
        return null;
      }
      if (this.r.flatRing) return null;
      if (a !== 'mix' && a === b) {                                 // garter, or a single ridge on stockinette
        return c === undefined || c === a || c === 'mix' ? a : d > 0 ? 'k' : 'p';
      }
      if ((a === 'k' || a === 'p') && n) {
        if (b === undefined) return a === 'k' && d < 0 ? 'p' : null;
        const rsKnit = (a === 'k') === (d < 0);                     // the row just done, seen from the right side
        const before = b === 'mix' ? rsKnit : (b === 'k') === (d > 0);
        return rsKnit === before ? null : (before ? d > 0 : d < 0) ? 'k' : 'p';
      }
      return null;
    }
    /** One stitch as established. */
    est(node) {
      if (this.full || (node && this.r && this.r.dry)) return false;
      this.ensureRow();
      const r = this.r;
      if (r.estM === undefined) r.estM = r.uni == null || r.uni !== 'mix' ? this.estMode() : null;
      const x = this.peek();
      if (x == null) { if (node) this.short(node, 1, 0); return false; }
      const f = this.f, br = f.type[x] === T.BRIOCHE;
      const knit = r.estM && !(node && node.strict) ? r.estM === 'k' : (node && node.strict ? f.face[x] : this.grain(x)) * r.d > 0;
      const wasDry = r.dry; r.dry = false;
      const ok = this.doStitch(node || { line: r.line }, br ? (knit ? 'k' : 'p') : f.type[x] === T.KTBL && !r.estM && !(f.flags[x] & F.PASSED) && r.round ? (knit ? 'ktbl' : 'ptbl') : knit ? 'k' : 'p');
      r.dry = wasDry;
      return ok;
    }

    /**
     * The face the pattern wants above loop x. Columns that changed face on each
     * of the last rows (garter bands, moss stitch) go on changing; others stay.
     */
    grain(x) {
      const f = this.f, a = f.face[x], p = f.parents[5 * x], old = i => i >= 0 && f.type[i] !== T.CASTON && f.type[i] !== T.PICKUP && f.type[i] !== T.YO;
      if (!old(p) || f.face[p] === a || !old(x)) return a;
      const g = f.parents[5 * p];
      if (old(g)) return f.face[g] === a ? -a : a;
      return this.bands().has(x) ? -a : a;
    }
    /** Two rows after the cast-on: edge stitches that changed face beside a middle that did not are garter bands. */
    bands() {
      const r = this.r, f = this.f;
      if (r.bands) return r.bands;
      const out = r.bands = new Set(), L = r.A0, n = L.length, turned = x => { const p = f.parents[5 * x]; return p >= 0 && f.face[p] !== f.face[x]; };
      let i = 0, j = n; while (i < n && turned(L[i])) i++; while (j > i && turned(L[j - 1])) j--;
      let odd = 0; for (let k = i; k < j; k++) if (turned(L[k])) odd++;
      if (r.round || i + n - j > 0.5 * n || odd > 0.1 * (j - i)) return out;
      for (let k = 0; k < n; k++) if (k < i || k >= j) out.add(L[k]);
      return out;
    }

    /** One stitch of a named fabric. */
    fabric(fab, node) {
      this.ensureRow();
      const r = this.r, Q = this.P, d = r.d, x = this.peek();
      if (x == null) { this.short(node || { line: r.line }, 1, 0); return false; }
      const key = fab.name + (fab.k ? fab.k + ',' + fab.p : '');
      if (r.fabKey !== key) { r.fabKey = key; r.fabI = Q.fab && Q.fab.key === key ? Q.fab.i + 1 : 0; r.fabStart = null; }
      const i = r.fabI, face = this.f.face[x];
      // column from the right edge, so that both sides of flat work agree
      const col = d > 0 ? r.behindN + r.lp : r.total - 1 - r.lp - (r.flatRing ? 0 : r.behindN);
      let want;                                                      // +1 knit as seen from the right side
      switch (fab.name) {
        case 'knit': want = d; break;
        case 'purl': want = -d; break;
        case 'stockinette': want = 1; break;
        case 'revstockinette': want = -1; break;
        case 'garter':
          if (r.round) { if (r.gart == null) { const u = Q.uni[Q.uni.length - 1]; r.gart = u === 'k' ? -1 : 1; } want = r.gart; } else want = d;
          break;
        case 'rib': {
          if (r.ribEst == null) r.ribEst = i > 0 || (fab.vague && this.isRibbed(r));
          want = r.ribEst && this.f.type[x] !== T.YO && this.f.type[x] !== T.CASTON ? face : (col % (fab.k + fab.p)) < fab.k ? 1 : -1;
          break;
        }
        case 'seed': {
          // knit the purls and purl the knits once the stitches below alternate, also when only an edge is in seed stitch
          const next = r.A.slice(r.ai).find(y => isLoop(y) && y !== x), prev = r.D.length && isLoop(r.D[r.D.length - 1]) ? this.f.parents[5 * r.D[r.D.length - 1]] : -1;
          const alt = y => y != null && y >= 0 && this.f.face[y] === -face;
          want = this.f.type[x] !== T.CASTON && (i > 0 || alt(next) || (prev >= 0 && alt(prev))) ? -face : col % 2 ? -1 : 1; break;
        }
        case 'doublemoss': want = ((i >> 1) + col) % 2 ? -1 : 1; break;
        default: return this.est(node);
      }
      const knit = want * d > 0;
      return this.doStitch(node || { line: r.line }, fab.tbl && want > 0 ? (knit ? 'ktbl' : 'ptbl') : knit ? 'k' : 'p');
    }
    isRibbed(r) { let k = 0, p = 0; for (let i = r.ai; i < r.A.length; i++) if (isLoop(r.A[i])) { if (this.f.face[r.A[i]] > 0) k++; else p++; } return k > 0 && p > 0 && Math.min(k, p) * 6 >= k + p; }

    // ---- running a row's instructions
    /** Loops used by the nodes after i in this list, for "k to end, then these". */
    after(nodes, i, outer) {
      const u = this.useList(nodes, i + 1);
      if (u == null) {
        // count what is certain up to the first open node
        let s = 0;
        for (let k = i + 1; k < nodes.length; k++) { if (isTurn(nodes[k])) return s; const v = this.use(nodes[k]); if (v == null) return s; s += v; }
        return s;
      }
      for (let k = i + 1; k < nodes.length; k++) if (isTurn(nodes[k])) return u;
      return u + (outer || 0);
    }
    run(nodes, outer) {
      for (let i = 0; i < nodes.length && !this.full; i++) this.node(nodes[i], nodes, i, outer || 0);
    }
    node(x, nodes, i, outer) {
      const keep = this.line;
      switch (x.t) {
        case 'st': {
          if (x.heldFrom) {
            const n = x.heldFrom.n || x.heldFrom.got || 0;
            for (let k = 0; k < n && !this.full; k++) if (!this.doStitch(x)) break;
            break;
          }
          if (!this.r) this.ensureOpen();
          let n = x.to ? this.reach(x.to, x, this.after(nodes, i, outer)) : x.n;
          if (this.r.owed && !x.to && x.s === 'k' && n > this.countAhead()) { n -= this.r.owed; this.r.owed = 0; }
          if (x.dyo) { this.overDouble(x, n); break; }
          if (x.s === 'multi') { for (let k = 0; k < n; k++) if (!this.multi(x)) break; } else for (let k = 0; k < n; k++) if (!this.doStitch(x)) break;
          break;
        }
        case 'cable': this.ensureOpen(); this.cable(x); break;
        case 'rep': this.ensureOpen(); this.repeat(x, this.after(nodes, i, outer)); break;
        case 'est': case 'fabric': {
          this.ensureOpen();
          let n = x.heldFrom ? x.heldFrom.n || x.heldFrom.got || 0 : x.to ? this.reach(x.to, x, this.after(nodes, i, outer)) : x.n || 0;
          while (n-- > 0 && !this.full) if (!(x.t === 'est' ? this.est(x) : this.fabric(x.fabric, x))) break;
          break;
        }
        case 'color': this.yarn = x.yarn; if (this.r) this.r.colorSet = true; break;
        case 'turn': case 'wt': this.turn(x, nodes.slice(i + 1)); break;
        case 'ds': {
          if (!this.r && !nodes.slice(i + 1).some(y => USES.has(y.t))) { this.doubleAtTurn(); break; }
          this.ensureOpen();
          const id = this.shift();
          if (id == null) break;
          this.ensureRow(); this.f.flags[id] |= F.PASSED; this.r.D.push(id); this.r.wi++; this.doubled.add(id);
          break;
        }
        case 'pm': {
          this.ensureOpen();
          if (x.bor && this.r.round) { this.r.newBor = this.countAhead() > 0; this.r.moved++; break; }
          if (!x.bor) this.r.D.push({ m: x.name });
          this.r.moved++;
          break;
        }
        case 'sm': case 'rm': {
          this.ensureOpen();
          const r = this.r; let met = false;
          while (r.ai < r.A.length && !isLoop(r.A[r.ai])) {
            const m = r.A[r.ai]; if (m === BOR || m.seg) { met = true; break; }
            r.ai++;
            if (m.m !== undefined) { met = true; if (x.t === 'sm') r.D.push(m); r.moved++; break; }
          }
          for (let k = r.D.length - 1; !met && k >= 0 && !isLoop(r.D[k]); k--) met = true;
          // the start of a round has a marker as well, and at the edge of a row nobody minds
          if (!met && x.t === 'sm' && r.D.some(isLoop) && this.peek() != null && !(this.told || (this.told = new Set())).has(x)) {
            this.told.add(x);
            this.diag('warning', x, 'There is no marker here to slip in ' + this.where() + ', after ' + sts(loopsOf(r.D).length) + '.', 'Check the count before it, or place the marker first with "pm".');
          }
          break;
        }
        case 'bo': this.bindOff(x, this.after(nodes, i, outer)); break;
        case 'co': this.castOnMore(x); break;
        case 'hold': this.hold(x); break;
        case 'resume': this.resume(x); break;
        case 'fetch': this.fetch(x); break;
        case 'pickup': this.pickUp(x); break;
        case 'graft': this.graft(x); break;
        case 'chart': this.ensureOpen(); this.chart(x, this.after(nodes, i, outer)); break;
        case 'waste': this.waste(x, nodes[i + 1]); break;
        case 'needle': this.ensureOpen(); this.needle(x, nodes); break;
        case 'ball2': this.ball2(x); break;
        case 'stay': if (this.r && !this.r.round) this.r.stay = this.countAhead() > 0; break;
        case 'slide':
          if (this.r) this.r.slide = true;
          else if (!this.P.ring && this.P.needle.length) { const Q = this.P; Q.nextD = -Q.nextD; Q.pos = Q.nextD > 0 ? 0 : Q.needle.length; Q.turned = false; }
          break;
        case 'evenly': this.evenly(x); break;
        case 'ends': this.ends(x.kind, x.n, x.where); break;
        default: break;
      }
      this.line = keep;
    }
    /** Purl a row, but work each pair of yarn overs k1, p1 so that the second does not slip off. */
    overDouble(x, n) {
      const f = this.f; let run = 0;
      for (let k = 0; k < n; k++) {
        const r = this.r, y = this.peek(); let next = null;
        for (let j = r.ai + 1; j < r.A.length && next == null; j++) if (isLoop(r.A[j]) && r.A[j] !== y) next = r.A[j];
        const yo = y != null && f.type[y] === T.YO, pair = run === 1 || (yo && next != null && f.type[next] === T.YO);
        run = yo && pair ? run + 1 : 0;
        if (!this.doStitch(x, run ? ((run === 1) === (x.dyo === 1) ? 'k' : 'p') : x.s)) break;
        if (run === 2) run = 0;
      }
    }
    /** "Needle 1: ... Needle 2: ...": how the round is shared out, read from the shaping when it is a sock toe. */
    needle(x, nodes) {
      const r = this.r;
      if (!r.shares) {
        const last = Math.max(...nodes.filter(y => y.t === 'needle').map(y => y.k)), total = r.A0.length, decs = new Array(last + 1).fill(0); let at = 0;
        for (const y of nodes) if (y.t === 'needle') at = y.k; else if (y.t === 'st' && stitch(y.s).take > 1) decs[at]++;
        const w = last === 3 && (decs[2] >= 2 * Math.max(1, decs[1]) || total % 3) && total % 4 === 0 ? [1, 2, 1] : new Array(last).fill(1), sum = w.reduce((a, b) => a + b, 0);
        let c = 0; r.shares = w.map(v => Math.round((c += v) * total / sum));
      }
      const from = x.k > 1 ? r.shares[x.k - 2] : 0;
      if (r.lp < from && !r.dry) {
        this.diag('error', x, 'Needle ' + (x.k - 1) + ' leaves ' + sts(from - r.lp) + ' unworked in ' + this.where() + '.');
        while (r.lp < from && this.est());
      }
      r.stop = x.k < r.shares.length ? r.shares[x.k - 1] : null;
    }
    /** Stitches knitted with waste yarn: the old loops wait, new ones stand over the slit. */
    waste(x, next) {
      this.ensureOpen(); this.ensureRow();
      const r = this.r, ids = [];
      while (ids.length < x.n) { const id = this.shift(); if (id == null) break; ids.push(id); }
      if (ids.length < x.n) this.short({ s: 'k', line: x.line, col: x.col, len: x.len }, x.n, ids.length);
      if (!ids.length) return;
      for (const id of ids) { this.away.push(id); this.away.push(this.n); }
      if (r.d < 0) ids.reverse();
      const gap = [];
      for (let k = 0; k < ids.length && !this.full; k++) { const id = this.make(T.CASTON, 1, null, { op: 'waste', line: x.line }); if (id < 0) break; r.D.push(id); gap.push(id); }
      let name = 'waste', k = 2; while (this.holders.has(name)) name = 'waste' + k++;
      this.holders.set(name, { ids, piece: this.P.index, gap: r.d > 0 ? gap : gap.slice().reverse(), rows: this.rows.length, line: x.line, h: this.P.height });
      if (!x.again) r.owed = ids.length;
      void next;
    }
    /** One row of a text chart, read right to left on the right side and in rounds, left to right on the back. */
    chart(x, reserve) {
      const C = x.chart, Q = this.P, r = this.r, top = Math.max(...C.rows.map(q => q.num));
      let at = Q.charts.get(C.name);
      if (x.row != null) { at = { no: x.row, open: r }; Q.charts.set(C.name, at); } else if (!at || at.open !== r) { at = { no: at ? at.no + 1 : 1, open: r }; Q.charts.set(C.name, at); }
      const no = (at.no - 1) % top + 1, row = C.rows.find(q => q.num === no), n0 = x.n != null ? x.n : null;
      const work = n => { while (n-- > 0 && !this.full) if (!this.est(x)) break; };
      const name = c => { const s = c.s || 'k'; return r.d > 0 ? s : fromBack[s] || s; };
      const take = c => c.s === 'none' ? 0 : stitch(name(c)).take;
      const cells = row ? (r.d > 0 ? row.cells.slice().reverse() : row.cells) : null, c = cells ? cells.reduce((s, q) => s + take(q), 0) : 0;
      const avail = n0 != null ? n0 : x.reps != null && c ? x.reps * c : this.reach(x.to || { kind: 'end', n: 0, open: true }, x, reserve);
      if (!row) {
        // printed charts often leave out the wrong side rows: they are worked as the stitches appear
        if (x.row != null && no % 2) this.diag('error', x, 'Chart ' + C.name.toUpperCase() + ' has no row ' + x.row + '.');
        const strict = { t: 'est', strict: true, line: x.line }; let n = avail; while (n-- > 0 && !this.full) if (!this.est(strict)) break; return;
      }
      if (!c) return;
      const keep = this.yarn, times = Math.floor(avail / c);
      if (avail - times * c > 0) this.diag('error', x, 'Row ' + no + ' of chart ' + C.name.toUpperCase() + ' takes ' + sts(c) + '; after ' + plural(times, 'time') + ' there ' + (avail - times * c === 1 ? 'is ' : 'are ') + sts(avail - times * c) + ' left over (' + avail + ' to fill).');
      for (let k = 0; k < times && !this.full && !r.dry; k++) for (const q of cells) {
        if (q.s === 'none') continue;
        if (!this.doStitch({ t: 'st', s: 'k', line: x.line, col: x.col, len: x.len, yarn: q.y }, name(q))) break;
      }
      this.yarn = keep; work(avail - times * c);
    }
    /** "Join a second ball of yarn": what is on the right needle so far is one side, the rest the other. */
    ball2(x) {
      this.ensureOpen();
      const r = this.r, Q = this.P;
      if (Q.ring || !r.D.some(isLoop)) return;                      // only a new ball, not a new side
      r.ball = { ids: loopsOf(r.D), last: this.last, line: x.line };
      this.last = -1;
    }
    ensureOpen() { if (!this.r) this.openRow(this.pending ? Object.assign({}, this.pending) : { label: null, line: this.line, text: this.text }); return this.r; }

    /** "turn, mds": the first stitch of the way back is pulled over the needle and counts as worked. */
    doubleAtTurn() {
      const Q = this.P, N = Q.needle;
      let j = Q.nextD > 0 ? Q.pos : Q.pos - 1;
      while (j >= 0 && j < N.length && !isLoop(N[j])) j += Q.nextD;
      if (j < 0 || j >= N.length) return;
      this.doubled.add(N[j]); this.f.flags[N[j]] |= F.PASSED;
      Q.pos = Q.nextD > 0 ? j + 1 : j;
    }
    turn(x, later) {
      if (!this.r) return;
      const r = this.r;
      if (r.index < 0 && !r.D.length) return;                       // "turn" straight after a finished row
      if (x.t === 'wt') {
        const next = this.peek();
        if (next == null) this.diag('warning', x, 'There is no stitch left to wrap at the end of ' + this.where() + '.'); else this.wrapped.add(next);
      }
      // turning a heel: each decrease takes one stitch from before the last turn and one from after it
      const heel = def => { const b = def ? def.body : [], z = b.length; return z > 3 && b[z - 1].t === 'turn' && b[z - 2].t === 'st' && /^[kp]$/.test(b[z - 2].s) && b[z - 3].t === 'st' && /^(?:ssk|skp|k2tog|p2tog|ssp)/.test(b[z - 3].s); };
      if (x.t === 'turn' && heel(r.def) && !r.closed) {
        const H = this.P.hist, was = H[H.length - 1], was2 = H[H.length - 2], ahead = r.A.slice(r.ai), g = ahead.findIndex(y => y && y.gap);
        if (was && was2 && heel(was.def) && heel(was2.def) && (r.gapAt != null || (g >= 0 && ahead.slice(g).some(isLoop)))) this.diag('warning', r.def, 'The decrease in ' + this.where() + ' does not close the gap left by an earlier turn.', 'Check the number of stitches before the decrease.');
      }
      r.turnedEnd = true;
      const label = r.label, line = r.line, text = r.text;
      this.closeRow();
      // more stitches after the turn: the same sentence goes on with the way back
      if (later.some(n => USES.has(n.t))) {
        this.openRow({ label, line, text });
        this.r.willTurn = later.some(isTurn);
      }
    }

    repeat(x, reserve) {
      const body = x.body, c = this.useList(body);
      if (!x.to) {
        let n = x.times;
        if (x.fit) {
          // "rep from * 3 times": three more, unless exactly three fit
          const avail = this.countTo({ kind: 'end', n: 0 }) || 0;
          const r = this.r, way = r.willTurn ? r.nextDef && this.useList(r.nextDef.body, 0) : null;
          if (c == null) n++; else if (r.willTurn) {
            // a short row: the way back says how many stitches this row covers
            if (way != null && r.lp + (n + 1) * c + reserve === way && r.lp + n * c + reserve !== way) n++;
          } else if (n * c + reserve === avail && c > 0) { /* in all */ } else if ((n + 1) * c + reserve <= avail || c === 0) n++;
        }
        const seg = this.r && has(body, y => y.to && y.to.kind === 'needle') ? { from: this.r.lp, size: Math.max(0, (this.countTo({ kind: 'end', n: 0 }) || 0) - reserve) } : null;
        for (let k = 0; k < n && !this.full; k++) {
          if (seg && this.r) this.r.stop = seg.from + Math.floor((k + 1) * seg.size / n);
          const before = this.n + (this.r ? this.r.lp : 0), rows = this.rows.length;
          this.run(body, k < n - 1 ? 0 : reserve);
          if ((this.r && this.r.dry) || (this.n + (this.r ? this.r.lp : 0) === before && this.rows.length === rows)) break;
        }
        if (seg && this.r) this.r.stop = null;
        return;
      }
      if (c === 0) {
        this.diag('error', x, 'The part between the stars uses no stitches, so it can never reach the end of the row.');
        this.run(body, reserve); return;
      }
      if (c != null) {
        const avail = this.reach(x.to, x, reserve), n = Math.floor(avail / c), left = avail - n * c;
        for (let k = 0; k < n && !this.full && !(this.r && this.r.dry); k++) this.run(body, 0);
        if (left > 0 && !this.full && this.r && !this.r.dry) {
          this.diag('error', x, 'The repeat in ' + this.where() + ' takes ' + sts(c) + '; after ' + plural(n, 'time') + ' there ' + (left === 1 ? 'is ' : 'are ') + sts(left) + ' left over (' + avail + ' to fill).',
            'Use a stitch count that is a multiple of ' + c + (reserve || x.to.n ? ' plus the edge stitches' : '') + '.');
          for (let k = 0; k < left; k++) if (!this.est()) break;
        }
        return;
      }
      let guard = 0;
      while (!this.full && guard++ < 100000) {
        const r = this.r; if (!r || r.dry) break;
        const left = this.countTo(x.to), res = x.to.kind === 'end' && x.to.open ? reserve : 0;
        if (left == null || left - res <= 0) break;
        const before = r.lp;
        this.run(body, res);
        if (!this.r || (this.r === r && r.lp === before)) break;
      }
    }

    bindOff(x, reserve) {
      this.ensureOpen();
      const n0 = x.to ? this.reach(x.to, x, reserve) : x.n;
      if (this.r.dry) return;
      this.ensureRow();
      const r = this.r, f = this.f;
      const mode = x.patt ? this.estMode() : null;
      let over = false;
      for (let k = 0; k < n0 && !this.full; k++) {
        let id = this.shift();
        if (id == null && !x.to && k > 0 && r.round && loopsOf(r.D).length > n0 - k + (over ? -1 : 0)) {
          // "k to last 4 sts, BO 8 sts": an underarm on both sides of the start of the round takes the first stitches too
          if (!over) this.diag('info', x, 'These ' + sts(n0) + ' lie on both sides of the start of the round, so the first ' + (n0 - k) + ' of it are bound off as well.');
          over = true;
          while (r.D.length && !isLoop(r.D[0])) r.D.shift();
          id = r.D.shift();
        }
        if (id == null) { this.short(Object.assign({ s: 'bind off' }, x), n0, k); break; }
        const face = x.patt ? (mode ? (mode === 'k' ? r.d : -r.d) : f.face[id]) : x.purl ? -r.d : r.d;
        const b = this.make(T.BINDOFF, face, this.expand([id]), { op: 'bo', yarn: x.yarn, line: x.line });
        if (b < 0) break;
        (r.chunk || (r.chunk = [])).push(b);
      }
      if (r.D.some(isLoop) && this.peek() != null) r.D.push({ gap: true });      // "to the gap" on the way back
      r.uni = 'mix';
      if (x.to && x.to.n) r.excused = true;                          // "bind off to last st"
    }
    castOnMore(x) {
      if (!this.r && !this.P.needle.length) { this.castOn(x.n, { line: x.line, text: this.text }); return; }
      this.ensureOpen(); this.ensureRow();
      const r = this.r, ids = [];
      for (let k = 0; k < x.n && !this.full; k++) {
        const id = this.make(T.CASTON, 1, null, { op: 'co', line: x.line });
        if (id < 0) break;
        r.D.push(id); ids.push(id);
      }
      const rs = r.d > 0 ? ids : ids.slice().reverse();
      this.P.gap = rs;
      for (const h of this.holders.values()) if (!h.gap && h.rows >= this.rows.length - 1) h.gap = rs;
      this.P.mark = this.P.height;
    }

    // ---- holders
    /** The far part of a needle that was turned in the middle: "leave the remaining sts on a holder". */
    beyond(split) {
      const Q = this.P;
      if (this.r || Q.ring) return null;
      if (!(Q.pos > 0 && Q.pos < Q.needle.length)) {
        // the row was finished: the middle stitches that were bound off part the two sides
        if (!split) return null;
        const g = Q.needle.map((y, i) => y && y.gap ? i : -1).filter(i => i > 0 && i < Q.needle.length - 1), k = Q.nextD < 0 ? g[g.length - 1] : g[0];
        if (k == null) return null;
        const lo = loopsOf(Q.needle.slice(0, k)), hi = loopsOf(Q.needle.slice(k));
        return lo.length && hi.length ? Q.nextD < 0 ? { near: hi, far: lo } : { near: lo, far: hi } : null;
      }
      const near = loopsOf(Q.nextD < 0 ? Q.needle.slice(0, Q.pos) : Q.needle.slice(Q.pos)), far = loopsOf(Q.nextD < 0 ? Q.needle.slice(Q.pos) : Q.needle.slice(0, Q.pos));
      return near.length && far.length ? { near, far } : null;
    }
    setAside(x) {
      const Q = this.P, b = this.beyond(x.split);
      if (!b) return false;
      if (x.n != null && x.n !== b.far.length) this.diag('warning', x, sts(b.far.length) + (b.far.length === 1 ? ' is' : ' are') + ' left on the other side, not ' + x.n + '.');
      const keep = new Set(b.near);
      Q.needle = Q.needle.filter(y => !isLoop(y) || keep.has(y)).filter(y => !y.gap);
      Q.pos = Q.nextD < 0 ? Q.needle.length : 0;
      for (const id of b.far) { this.away.push(id); this.away.push(this.n); }
      this.split(this.store(x.name, b.far, x.line), Q.nextD);
      return true;
    }
    store(want, ids, line) {
      const Q = this.P; let name = want || 'held', k = 2;
      const base = name; while (this.holders.has(name)) name = base + k++;
      this.holders.set(name, { ids, piece: Q.index, gap: null, rows: this.rows.length, line, h: Q.height, mark: Q.mark, startH: Q.startH });
      this.lastHolder = name;
      return name;
    }
    /** From here one side is worked alone; the other waits under this name. d = way of its first row. */
    split(key, d) {
      const Q = this.P;
      Q.mark = Q.height; Q.restKey = key; Q.splitAt = Q.log.length; Q.side = null; Q.sideD = d; Q.neck = d < 0 ? 'left' : 'right';
    }
    /** "Rejoin yarn to remaining sts": the side that waits comes back when the first is finished. */
    autoResume() {
      const Q = this.P, h = Q.restKey && this.holders.get(Q.restKey);
      if (!h || !h.ids.length) return false;
      this.resume({ t: 'resume', n: null, name: Q.restKey });
      return true;
    }
    hold(x) {
      if (x.rest && !this.r && this.setAside(x)) return;
      const Q = this.P, free = !this.r || (this.r.index < 0 && !this.r.D.some(isLoop));
      this.ensureOpen();
      // "k4, place these 4 sts on a holder": the ones just knitted
      if (x.these && x.n != null && loopsOf(this.r.D).length >= x.n) x = Object.assign({}, x, { which: 'last', worked: true });
      const r = this.r, have = this.countAhead() + (x.worked ? loopsOf(r.D).length : x.which === 'wrap' ? Math.min(x.first, loopsOf(r.D).length) : 0);
      let n = x.n == null ? have : x.n;
      if (n > have) { this.diag('error', x, 'Only ' + sts(have) + (have === 1 ? ' is' : ' are') + ' left to put on hold, not ' + n + '.'); n = have; }
      if (!n) return;
      const ids = [];
      if (x.which === 'wrap') {                                      // the end of this round and the start of it
        while (r.ai < r.A.length && ids.length < n - x.first) { const m = r.A[r.ai++]; if (isLoop(m)) ids.push(m); else r.D.push(m); }
        for (let i = 0; i < r.D.length && ids.length < n;) if (isLoop(r.D[i])) { ids.push(r.D[i]); r.D.splice(i, 1); } else i++;
      } else if (x.which === 'last' && x.worked) {                           // the ones just knitted, and before the start of the round the end of the last
        for (let i = r.D.length - 1; i >= 0 && ids.length < n; i--) if (isLoop(r.D[i])) { ids.push(r.D[i]); r.D.splice(i, 1); }
        for (let i = r.A.length - 1; i >= r.ai && ids.length < n && Q.ring; i--) if (isLoop(r.A[i])) { ids.push(r.A[i]); r.A.splice(i, 1); }
        ids.reverse();
      } else if (x.which === 'last') {
        for (let i = r.A.length - 1; i >= r.ai && ids.length < n; i--) if (isLoop(r.A[i])) { ids.push(r.A[i]); r.A.splice(i, 1); }
        ids.reverse();
      } else {
        while (ids.length < n) {
          const m = r.A[r.ai++];
          if (isLoop(m)) ids.push(m); else if (m === BOR || m.seg) r.D.push(m); else if (m.m !== undefined && !ids.length) r.D.push(m);
        }
      }
      r.moved++; r.heldNow = true;
      if (Q.ring) Q.divide = r.index >= 0 ? r.index : this.rows.length;
      for (const id of ids) { this.away.push(id); this.away.push(this.n); }
      if (r.d < 0) ids.reverse();
      let name = x.name || 'held';
      if (this.holders.has(name) && this.holders.get(name).ids.length) {
        const old = this.holders.get(name);
        if (x.name && old.piece === Q.index && old.rows !== this.rows.length) { old.ids = old.ids.concat(ids); this.lastHolder = name; return; }
        let k = 2; while (this.holders.has(name + k)) k++; name += k;
      }
      this.holders.set(name, { ids, piece: Q.index, gap: null, rows: this.rows.length, line: x.line, h: Q.height, mark: Q.mark, startH: Q.startH });
      this.lastHolder = name;
      if ((x.which === 'all' || ids.length === have) && !Q.ring && (x.half || x.rest) && r.D.some(isLoop) && r.index >= 0) this.split(name, -r.d);
      Q.mark = Q.height;
      if (free && Q.ring && !Q.flat) Q.soft = true;                  // open the round unless the next row says "Round"
    }
    findHolder(x) {
      const H = this.holders, open = [...H.keys()].filter(k => H.get(k).ids.length);
      if (!open.length) return null;
      if (x.exact) {                                              // "22 from back holder": by its piece, or by its number
        const l = x.name ? open.filter(k => k.includes(x.name) || this.pieces[H.get(k).piece].name.toLowerCase().replace(/[^a-z0-9]/g, '').includes(x.name)) : [], w = (l.length ? l : open).filter(k => H.get(k).ids.length === x.n)[0] || l[0]; if (w) return w;
      }
      if (!x.name) return open.includes(this.lastHolder) ? this.lastHolder : open[open.length - 1];
      if (open.includes(x.name)) return x.name;
      // "the first holder", "the other side" when nothing was given that name
      if (x.name === 'first') return open[0];
      if (/^(?:last|other|second|next)$/.test(x.name)) return open.length > 1 && x.name !== 'next' ? open[open.length - 1] : open[0];
      const near = open.filter(k => k.includes(x.name) || x.name.includes(k));
      if (near.length === 1) return near[0];
      if (open.length === 1) return open[0];
      return null;
    }
    resume(x) {
      const Q = this.P, key = this.findHolder(x), empty = !Q.needle.some(isLoop) && !(this.r && this.r.D.some(isLoop));
      if (!key) {
        const open = [...this.holders.entries()].filter(e => e[1].ids.length).map(e => e[0]);
        this.diag('error', x, open.length ? 'There is no holder called "' + (x.name || '') + '".' : 'There are no stitches on hold.', open.length ? 'On hold now: ' + open.join(', ') + '.' : null);
        x.got = 0; return;
      }
      const h = this.holders.get(key);
      let n = x.n == null ? h.ids.length : x.n;
      if (n > h.ids.length) { this.diag('error', x, 'That holder has ' + sts(h.ids.length) + ', not ' + n + '.'); n = h.ids.length; }
      const ids = h.ids.splice(0, n);
      x.got = ids.length;
      if (!h.ids.length) this.holders.delete(key);
      const other = key === Q.restKey;
      if (other) { Q.restKey = null; Q.neck = Q.neck === 'left' ? 'right' : 'left'; }
      if (empty && h.h != null && h.piece === Q.index) Q.height = h.h;                 // it goes on from the height it was left at
      if (h.gap && h.gap.length) Q.gap = h.gap;
      if (this.r && (this.r.index >= 0 || this.pending)) {
        const r = this.r;
        if (!Q.needle.some(isLoop) && !r.D.some(isLoop)) { this.cutYarn(); Q.turned = false; if (!other) { Q.startH = Q.mark = Q.height; Q.left = []; Q.right = []; Q.reset = Q.bottom.length > 0; } else { Q.mark = Q.height; Q.startH = h.startH; } }
        r.A.splice(r.ai, 0, ...(r.d > 0 ? ids : ids.slice().reverse()));
        r.A0 = r.A0.concat(ids); r.total += ids.length; r.moved++;
        return;
      }
      this.closeRow();
      if (!Q.needle.some(isLoop)) {
        this.cutYarn();
        Q.needle = ids; Q.pos = 0; Q.nextD = 1; Q.ring = Q.flat = Q.soft = false; Q.turned = false; Q.fab = null; Q.uni = [];
        if (other) { Q.mark = Q.height; Q.startH = h.startH; } else { Q.startH = Q.mark = Q.height; Q.left = []; Q.right = []; Q.reset = Q.bottom.length > 0; }
        Q.flap = null;
        if (!Q.bottom.length) Q.bottom = ids.slice();
        return;
      }
      // beyond the far end of what is on the needle
      if (Q.ring) Q.needle.splice(Q.pos, 0, ...ids); else if (Q.nextD > 0) Q.needle = Q.needle.concat(ids); else { Q.needle = ids.concat(Q.needle); Q.pos += ids.length; }
      Q.mark = Q.height;
    }
    /** "K 40 sleeve sts": from a holder or a finished piece of that name; otherwise they are simply the next ones. */
    fetch(x) {
      const words = x.name.split(' '), noun = words[words.length - 1];
      const open = [...this.holders.keys()].filter(k => k.includes(words.join('')) || k.includes(noun));
      x.got = x.n != null ? x.n : null;
      if (open.length && !(this.countAhead() && x.n == null && noun !== 'sleeve' && noun !== 'thumb')) {
        const y = { t: 'resume', n: x.n, name: open[0], line: x.line, col: x.col, len: x.len }; this.resume(y); x.got = y.got; return;
      }
      const q = this.pieces.find(p => p !== this.P && p.name.toLowerCase().includes(noun) && loopsOf(p.needle).length);
      this.ensureOpen();
      if (!q) { if (x.got == null) x.got = this.countAhead(); return; }
      const all = loopsOf(q.needle), n = x.n == null ? all.length : Math.min(x.n, all.length), r = this.r;
      if (x.n != null && x.n > all.length) this.diag('error', x, q.name + ' has ' + sts(all.length) + ' on its needle, not ' + x.n + '.');
      const ids = all.slice(0, n); q.needle = all.slice(n); q.pos = 0; q.ring = q.flat = q.soft = false;
      for (const id of ids) { this.away.push(id); this.away.push(this.n); }
      r.A.splice(r.ai, 0, ...(r.d > 0 ? ids : ids.slice().reverse()));
      r.A0 = r.A0.concat(ids); r.total += ids.length; r.moved++;
      x.got = ids.length;
    }
    cutYarn() { if (this.last >= 0) this.f.flags[this.last] |= F.CUT; this.last = -1; }

    // ---- picking up
    pickUp(x) {
      const Q = this.P;
      const wasOpen = !!this.r;
      if (!wasOpen) {
        // after a finished row the yarn sits at its end: carry on round the corner
        if (Q.needle.some(isLoop) && !Q.ring && !this.pending && !(Q.pos > 0 && Q.pos < Q.needle.length)) {
          // with a new yarn the stitches on the needle are passed over and the right side faces, unless told otherwise
          const face = Q.faced || (this.last < 0 ? 1 : 0);
          if (face) {
            // along the edge where the row begins the new stitches come first, along the other after the ones on the needle
            const first = x.edge === (face > 0 ? 'right' : 'left');
            if (Q.faced && face === Q.nextD && !first) this.cutYarn();
            Q.nextD = first ? face : -face; Q.pos = face > 0 === first ? 0 : Q.needle.length;
            this.openRow({ label: null, line: x.line, text: this.text, d: face });
          } else this.openRow({ label: null, line: x.line, text: this.text, d: -Q.nextD });
          Q.turned = false; } else this.ensureOpen();
      }
      const d = this.r.d, list = this.shareOf(x, this.edgeList(x, d));
      if (!list.length) { this.diag('error', x, 'There is no such edge to pick up from yet.'); return; }
      const n = x.total != null ? Math.max(0, x.total - this.live()) : x.n || list.length;
      this.ensureRow();
      const r = this.r;
      for (let i = 0; i < n && !this.full; i++) {
        const e = list[Math.min(list.length - 1, Math.floor((i + 0.5) * list.length / n))];
        const id = this.make(T.PICKUP, (x.purl ? -1 : 1) * d, [e], { op: 'pu', line: x.line });
        if (id < 0) break;
        r.D.push(id);
      }
      r.uni = 'mix'; r.excused = r.excused || !this.pending;
      Q.mark = Q.height;
    }
    /**
     * "14 sts from Front.neck, k10 from holder Throat, 14 sts from Front.neck": the same edge named
     * more than once in a row is walked along once, each pick-up taking the part it comes to.
     * With held stitches between two of them, those two are the slopes on either side.
     */
    shareOf(x, list) {
      const body = this.rowBody;
      if (!x.piece || !body || list.length < 2) return list;
      const key = q => String(q.piece).toLowerCase() + '.' + q.edge, all = body.filter(q => q.t === 'pickup' && q.piece && key(q) === key(x)), k = all.indexOf(x);
      if (all.length < 2 || k < 0) return list;
      const apart = body.slice(body.indexOf(all[0]), body.indexOf(all[1])).some(q => q.t !== 'pickup');
      if (all.length === 2 && apart && x.edge === 'neck') {
        const row = this.f.row, low = Math.min(...list.map(id => row[id])), flat = id => row[id] <= low + 1;
        const a = list.findIndex(flat), b = list.length - 1 - list.slice().reverse().findIndex(flat);
        if (a > 0 && b < list.length - 1) return k ? list.slice(b + 1) : list.slice(0, a);
      }
      const size = q => q.n || 1, sum = all.reduce((t, q) => t + size(q), 0), at = m => Math.round(list.length * all.slice(0, m).reduce((t, q) => t + size(q), 0) / sum);
      const part = list.slice(at(k), at(k + 1));
      return part.length ? part : list;
    }
    /** Edge stitches in the order the needle meets them, with the side being worked facing. */
    edgeList(x, d) {
      let Q = this.P, edge = x.edge;
      if (x.piece) {
        const q = this.findPiece(x.piece);
        if (!q) { this.diag('error', x, 'There is no piece called "' + x.piece + '" to pick up from.'); return []; }
        Q = q;
        if (/neck|cap|armhole|shoulder/.test(edge) || (q.reset && /left|right|top/.test(edge))) { const l = this.edgeItems(q, edge, x) || []; return (d > 0 ? l : l.slice().reverse()).map(z => z.id); }
      }
      // "pick up 64 sts around the neck" for a band of its own: the necks of front and back in turn
      if (!x.piece && x.what === 'neck' && !Q.bottom.length && !Q.left.length) {
        const body = this.pieces.filter(q => q !== Q && /front|back/i.test(q.name)), rank = q => this.wornSide(q) === 'right' ? 0 : /front/i.test(q.name) && !this.wornSide(q) ? 1 : /back/i.test(q.name) ? 2 : 3;
        const neck = q => {
          const l = this.edgeItems(q, 'neck', x, true) || [], part = x.part, front = /front/i.test(q.name); if (!part) return l;
          if (part === 'back' || !front) return part === 'back' && !front ? l : []; if (part === 'front') return l;
          const w = this.wornSide(q); if (w) return w === part ? l : [];
          // the wearer's left half of the front neck comes first, then the middle, then the right half
          const low = Math.min(...l.map(z => z.y)), i = l.findIndex(z => z.y <= low && z.s === 'T'), j = l.length - 1 - l.slice().reverse().findIndex(z => z.y <= low && z.s === 'T'); if (i < 0) return part === 'left' ? l.slice(0, l.length >> 1) : l.slice(l.length >> 1);
          return part === 'left' ? l.slice(0, i) : l.slice(j + 1);
        };
        const l = [].concat(...body.sort((a, b) => rank(a) - rank(b)).map(neck));
        if (l.length) return (d > 0 ? l : l.reverse()).map(z => z.id);
      }
      const flap = !x.piece && Q.flap, src = flap || Q;
      // left and right are the knitter's: on a wrong side row they swap
      const get = side => {
        const s = d > 0 ? side : side === 'left' ? 'right' : 'left', a = src[s];
        return side === 'left' ? a.slice().reverse() : a.slice();
      };
      const onNeedle = new Set(this.r ? loopsOf(this.r.D).concat(loopsOf(this.r.A.slice(this.r.ai)), loopsOf(this.r.behind)) : []);
      const clean = a => { const b = a.filter(id => !onNeedle.has(id)); return b.length ? b : a; };
      const gap = !x.piece && Q.gap && Q.gap.length ? Q.gap : null;
      if (gap && edge !== 'left' && edge !== 'right' && edge !== 'top') { Q.gap = null; return gap.slice().reverse(); }
      if (edge === 'gap') edge = null;
      if (edge === null || edge === undefined || edge === 'side' || edge === 'other') {
        const usedLeft = Q.pickedLeft === src;
        edge = edge === 'other' || usedLeft ? 'right' : 'left';
        if (!src.left.length && !src.right.length) edge = 'bottom';
      }
      if (edge === 'left') { Q.pickedLeft = src; return clean(get('left')); }
      if (edge === 'right') return clean(get('right'));
      if (edge === 'bottom') return (d > 0 ? Q.bottom.slice().reverse() : Q.bottom.slice());
      if (edge === 'top') return this.topEdge(Q);
      return clean(get('right')).concat(this.topEdge(Q), clean(get('left')));          // around
    }
    findPiece(name) {
      const c = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, ''), w = c(name);
      return this.pieces.find(p => c(p.name) === w) || this.pieces.find(p => c(p.name).includes(w) || w.includes(c(p.name))) || null;
    }
    /** Bound off and live stitches along the top, right to left as seen from the right side. */
    topEdge(Q) {
      const right = [], left = [], top = Math.max(Q.maxH, Q.height), cut = top - Math.max(10, 0.15 * top);
      for (const c of Q.chunks) { if (c.h < cut) continue; if (c.d > 0) right.push(c); else left.unshift(c); }
      const live = loopsOf(Q.needle);
      // a last full bind-off worked on the wrong side sits in the middle, not at the left
      return [].concat(...right.map(c => c.ids), live, ...left.map(c => c.ids));
    }

    // ---- shaping helpers
    evenly(x) {
      this.ensureOpen();
      const n = this.countTo({ kind: 'end', n: 0 }) || 0;
      if (x.goal) {
        const diff = x.goal - this.live();
        if (!diff || (diff > 0) !== (x.kind === 'inc')) this.diag('warning', x, 'There are ' + sts(this.live()) + ' here, so ' + (x.kind === 'inc' ? 'increasing' : 'decreasing') + ' to ' + x.goal + ' changes nothing.');
        x = Object.assign({}, x, { n: (diff > 0) === (x.kind === 'inc') ? Math.abs(diff) : 0 });
      }
      const k = x.n;
      const plain = m => { for (let i = 0; i < m && !this.full; i++) if (!(x.purl === undefined ? this.est(x) : this.doStitch(x, x.purl ? 'p' : 'k'))) return; };
      const d = this.r.d, onP = x.purl === true || (x.purl === undefined && d < 0);
      if (x.kind === 'dec') {
        if (!k) { plain(n); return; }
        if (k * 2 > n) { this.diag('error', x, 'There are not enough stitches (' + n + ') to decrease ' + k + ' evenly.'); plain(n); return; }
        for (let j = 0; j < k; j++) {
          const seg = Math.floor((j + 1) * n / k) - Math.floor(j * n / k), a = (seg - 2) >> 1;
          plain(a); this.doStitch(x, onP ? 'p2tog' : 'k2tog'); plain(seg - 2 - a);
        }
      } else {
        if (!k) plain(n);
        for (let j = 0; j < k; j++) {
          const seg = Math.floor((j + 1) * n / k) - Math.floor(j * n / k), a = (seg + 1) >> 1;
          plain(a); this.doStitch(x, onP ? 'm1p' : 'm1'); plain(seg - a);
        }
      }
    }
    /** "dec 1 at each end": one plain edge stitch, then a decrease that leans with the edge. */
    ends(kind, n, where) {
      const side = this.sideOf(where, this.r ? this.r.d : this.P.nextD);
      if (!side) { while (this.est()); return; }
      this.shapeEnds(side !== 'end' ? { kind, n } : null, side !== 'beg' ? { kind, n } : null, 0);
    }
    /** b and e shape the beginning and the end of the row; the last "leave" stitches are left for a bind-off. */
    shapeEnds(b, e, leave) {
      this.ensureOpen();
      const at = { line: this.line }, have = (this.countTo({ kind: 'end', n: 0 }) || 0) - leave, ws = this.r.d < 0;
      const uses = x => !x ? 0 : x.kind === 'dec' ? 2 * x.n : 0, plain = m => { while (m-- > 0 && !this.full) if (!this.est()) break; };
      let need = uses(b) + uses(e) + (b ? 1 : 0) + (e ? 1 : 0), edge = 1;
      if (have < need) { edge = 0; need = uses(b) + uses(e); }
      if (have < need && have === 3 && need === 4) { this.doStitch(at, ws ? 's2pp' : 's2kp'); return; }   // the point of a triangle
      if (have < need || (have === 0 && (b || e))) {
        this.diag('error', at, 'There are not enough stitches (' + have + ') to shape ' + (b && e ? 'both ends' : 'this end') + ' of ' + this.where() + '.'); plain(have); return;
      }
      if (b) { plain(edge); for (let i = 0; i < b.n; i++) this.doStitch(at, b.kind === 'dec' ? (ws ? 'p2tog' : 'ssk') : ws ? 'm1pr' : 'm1l'); }
      plain(have - need);
      if (e) { for (let i = 0; i < e.n; i++) this.doStitch(at, e.kind === 'dec' ? (ws ? 'ssp' : 'k2tog') : ws ? 'm1pl' : 'm1r'); plain(edge); }
    }
    /** Where a named edge lies in a row worked in direction d: 'beg', 'end', 'both', or null when it is not known. */
    sideOf(where, d) {
      if (where !== 'neck' && where !== 'armhole') return where;
      const Q = this.P, name = /\bleft\b/i.test(Q.name) ? 'left' : /\bright\b/i.test(Q.name) ? 'right' : null;
      const neck = Q.neck || (Q.ring ? null : name);
      if (!neck) return null;
      const edge = where === 'neck' ? neck : neck === 'left' ? 'right' : 'left';
      return (edge === 'right') === (d > 0) ? 'beg' : 'end';
    }
    /** One row in the established fabric with bind-offs, cast-ons, decreases and increases at its ends. */
    shapeRow(s, acts, fab) {
      this.closeRow(); this.gate();
      if (this.full) return;
      const Q = this.P, kind = Q.ring && !Q.flat ? 'round' : 'row';
      if (kind === 'round') this.readyRound(null); else this.readyRow(null);
      if (!Q.needle.some(isLoop)) return;
      this.line = s.line; this.text = s.text;
      Q.rowNo++;
      const before = this.count(), r = this.openRow({ label: (kind === 'round' ? 'Round ' : 'Row ') + Q.rowNo, line: s.line, text: s.text }), at = { line: s.line, col: s.col, len: s.len };
      const sum = { beg: { bo: 0, co: 0, dec: 0, inc: 0 }, end: { bo: 0, co: 0, dec: 0, inc: 0 } }; let even = null;
      for (const a of acts) {
        if (a.where === 'evenly') { even = a; continue; }
        const w = this.sideOf(a.where, r.d);
        if (w === 'beg' || w === 'both') sum.beg[a.kind] += a.n;
        if (w === 'end' || w === 'both') sum.end[a.kind] += a.n;
      }
      const B = sum.beg, E = sum.end, pick = q => q.dec ? { kind: 'dec', n: q.dec } : q.inc ? { kind: 'inc', n: q.inc } : null;
      if (B.bo) this.bindOff(Object.assign({ n: B.bo }, at), 0);
      if (B.co) this.castOnMore(Object.assign({ n: B.co }, at));
      if (even) this.evenly(Object.assign({ t: 'evenly', kind: even.kind, n: even.n }, at));
      else if (pick(B) || pick(E)) this.shapeEnds(pick(B), pick(E), E.bo);
      let n = this.countAhead() - E.bo;
      while (n-- > 0 && !this.full) if (!(fab ? this.fabric(fab, { t: 'est', line: s.line, col: 1, len: 1 }) : this.est())) break;
      if (E.bo) this.bindOff(Object.assign({ n: E.bo }, at), 0);
      if (E.co) this.castOnMore(Object.assign({ n: E.co }, at));
      if (B.bo || E.bo || B.co || E.co) r.excused = true;
      this.closeRow();
      if (this.rows.length) Q.hist.push({ fab: { name: 'est' }, kind, before, after: this.count(), acts, step: s, side: r.d > 0 ? 'RS' : 'WS' });
    }

    // ---- closing
    /** All live loops of the piece in needle order, taken off the needle. */
    takeAll() {
      this.closeRow();
      const Q = this.P, ids = loopsOf(Q.needle);
      Q.needle = []; Q.pos = 0; Q.ring = Q.flat = Q.soft = false; Q.nextD = 1; Q.turned = false;
      return ids;
    }
    draw(at) {
      const ids = this.takeAll(), n = ids.length;
      if (!n) { this.diag('warning', at, 'There are no stitches left to draw the yarn through.'); return; }
      for (const id of ids) this.f.flags[id] |= F.DRAWN;
      for (let i = 0; i + 1 < n; i++) this.links.push(ids[i], ids[i + 1]);
      if (n > 2) this.links.push(ids[n - 1], ids[0]);
      if (n > 5) for (let i = 0; i < n >> 1; i++) this.links.push(ids[i], ids[i + (n >> 1)]);
      this.cutYarn();
    }
    graft(x) {
      const Q = this.P, d = this.r ? this.r.d : Q.nextD;
      if (this.r) { this.closeRow(); }
      const sides = this.fold(loopsOf(Q.needle), Q);
      let a, b;
      const key = x.name || (this.holders.size && loopsOf(Q.needle).length && [...this.holders.values()].some(h => h.ids.length === loopsOf(Q.needle).length) ? this.lastHolder : null);
      const hk = key && this.findHolder({ name: key });
      if (hk) { a = loopsOf(Q.needle); b = this.holders.get(hk).ids.slice().reverse(); this.holders.delete(hk); } else [a, b] = sides;
      if (!a.length || !b.length) { this.diag('warning', x, 'There are no two sets of stitches to join here.'); return; }
      if (a.length !== b.length) this.diag('warning', x, 'The two sides have ' + a.length + ' and ' + b.length + ' stitches; they are eased together.');
      const m = Math.max(a.length, b.length), pairs = [];
      for (let i = 0; i < m; i++) pairs.push([a[Math.floor(i * a.length / m)], b[Math.floor(i * b.length / m)]]);
      if (x.bindoff) {
        this.openRow({ label: 'Three-needle bind-off', line: x.line, text: this.text, d: d || 1 });
        const r = this.r; this.ensureRow();
        r.chunk = [];
        for (const p of pairs) { const id = this.make(T.BINDOFF, r.d, p[0] === p[1] ? [p[0]] : p, { op: '3nbo', line: x.line }); if (id < 0) break; r.chunk.push(id); }
        r.A = []; r.ai = 0; r.behind = []; r.behindN = 0; r.excused = true;
        this.closeRow();
      }
      for (const p of pairs) if (p[0] !== p[1]) this.links.push(p[0], p[1]);
      this.takeAll(); this.cutYarn();
    }
    /**
     * Fold a needle of loops in half for grafting. In the round the fold sits
     * between the toe decreases, wherever the round happens to start.
     */
    fold(ids, Q) {
      const n = ids.length, half = Math.floor(n / 2);
      let shift = 0;
      if (Q.ring && n >= 4 && n % 2 === 0) {
        const f = this.f, dec = ids.map(id => { let q = id; for (let k = 0; k < 3 && q >= 0; k++) { if (f.type[q] === T.DEC) return 1; q = f.parents[5 * q]; } return 0; });
        let best = Infinity;
        for (let s = 0; s < half; s++) {
          let e = 0;
          for (let i = 0; i < n; i++) if (dec[i]) { const p = ((i - s) % half + half) % half; e += Math.min(p, half - 1 - p); }
          if (e < best - 1e-9) { best = e; shift = s; }
        }
      }
      const c = ids.slice(shift).concat(ids.slice(0, shift));
      return [c.slice(0, half), c.slice(n - half).reverse()].map((s, i) => i === 0 && n % 2 ? c.slice(0, half + 1) : s);
    }

    // ---- whole rows
    /** The yarn stands somewhere in the ring and a full round is about to start: where does it begin? */
    readyRound(body, step) {
      const Q = this.P;
      if (!Q.ring) {
        if (!Q.needle.some(isLoop)) return;
        this.join({ line: this.line });
      }
      Q.soft = false;
      if (Q.flat) this.leaveFlat();
      const before = loopsOf(Q.needle.slice(0, Q.pos)).length, total = loopsOf(Q.needle).length;
      if (!before || before === total) { if (before === total) Q.pos = 0; return; }
      const use = body ? this.useList(body) : null;
      const rotates = body && (use === total || has(body, x => x.t === 'pickup' || x.t === 'resume' || x.t === 'hold'));
      if (rotates) { Q.needle = Q.needle.slice(Q.pos).concat(Q.needle.slice(0, Q.pos)); Q.pos = 0; return; }
      if (use === total - before) return;
      // "Knit to end of round" straight after short rows means what is left of this round
      const only = body || (step && step.body);
      if (only && only.length === 1 && /\bto (?:the )?(?:end|start|beginning|beg) of (?:the |this )?(?:round|rnd)\b/i.test((step ? step.text : this.text) || '')) return;
      this.diag('info', { line: this.line }, 'The short rows ended part-way round, so the rest of that round is knitted first and this round comes after it.');
      // short rows ended part-way round: knit on to the start of the round first
      const r = this.openRow({ label: 'To start of round', line: this.line, text: 'Work to the start of the round.' });
      while (!this.full && this.countAhead() > 0 && this.est());
      r.excused = true; r.short = true;
      this.closeRow();
      if (this.rows.length) this.rows[this.rows.length - 1].shortRow = true;
    }
    /** The next row is flat: settle which side faces. */
    readyRow(def) {
      const Q = this.P, sd = def && def.side;
      if (Q.soft) {
        // "worked back and forth": over all of it, unless the row covers only a part
        const use = def ? this.useList(def.body) : null;
        if (use != null && use < loopsOf(Q.needle).length) Q.soft = false; else this.unjoin();
      }
      if (Q.ring) {
        if (!Q.flat && sd === 'WS') {
          const use = this.useList(def.body), total = loopsOf(Q.needle).length;
          if (has(def.body, isTurn) || (use != null && use < total)) { Q.flat = true; Q.nextD = -1; Q.turned = true; } else { this.unjoin(); Q.pos = Q.needle.length; Q.nextD = -1; Q.turned = true; }
        }
        return;
      }
      if (!sd || !Q.needle.some(isLoop)) return;
      const want = sd === 'WS' ? -1 : 1;
      if (Q.nextD === want) return;
      if (this.freshCastOn()) { this.flipCastOn(); Q.pos = Q.needle.length; Q.nextD = want; Q.turned = true; return; }
      if (this.last < 0) { Q.nextD = want; Q.pos = want > 0 ? 0 : Q.needle.length; Q.turned = false; return; }
      if (!Q.sideSaid) {
        Q.sideSaid = true;
        this.diag('warning', { line: def.line, col: def.col, len: def.label.length }, def.label + ' is marked ' + sd + ', but the ' + (want > 0 ? 'wrong' : 'right') + ' side is facing at this point.', 'Check for a missing or extra row before it.');
      }
    }
    count() { return loopsOf(this.P.needle).length; }

    runDef(def, o) {
      this.closeRow(); this.gate();
      if (this.full) return;
      const Q = this.P;
      this.line = def.line; this.text = def.text;
      if (!Q.needle.some(isLoop) && !has(def.body, x => x.t === 'co' || x.t === 'resume' || x.t === 'pickup')) {
        if (!Q.emptySaid) { Q.emptySaid = true; this.diag('error', { line: def.line, col: def.col, len: def.label.length }, def.label + ' has nothing to work: there are no stitches on the needle.', Q.courses ? null : 'Start with "Cast on 40 sts."'); }
        return;
      }
      if (def.kind === 'round') this.readyRound(def.body); else this.readyRow(def);
      if (this.full) return;
      if (o.num != null) Q.rowNo = o.num; else Q.rowNo++;
      const word = Q.ring && !Q.flat && def.kind === 'round' ? 'Round ' : def.kind === 'round' ? 'Round ' : 'Row ';
      const label = def.num == null && !/^next/i.test(def.label) ? def.label : word + Q.rowNo, before = this.count(), firstRow = this.rows.length;
      const r = this.openRow({ label, line: def.line, text: def.text, def, nextDef: o.next });
      r.willTurn = def.body.some(isTurn);
      if (!r.round && !r.flatRing && !Q.ring) { /* flat: nothing more to settle */ }
      this.pending = true;
      const body = def.alt && this.other(def, o) ? def.alt : def.body;
      this.rowBody = body;
      if (body.length) this.run(body, 0); else while (this.countAhead() > 0 && this.est());
      this.rowBody = null;
      this.pending = false;
      this.closeRow();
      const after = this.count(), as = o.assert != null ? o.assert : o.last !== false ? def.assert : null;
      if (as != null && as !== after && !this.full) {
        this.diag('warning', { line: def.line, col: def.col, len: Math.min(def.text.length, 120) }, label + ' should end with ' + sts(as) + ', but there are ' + after + '.');
      }
      if (this.rows.length > firstRow) Q.hist.push({ def, num: o.num, before, after, side: r.d > 0 ? 'RS' : 'WS' });
      if (Q.hist.length > 400) Q.hist.splice(0, 200);
    }
    /** "k7, k2tog around (64)" can mean two things; take the one that fits the needle and the count. */
    other(def, o) {
      const N = this.r.A0.length, z = def.body[def.body.length - 1], lead = this.useList(def.body.slice(0, -1)), c = this.useList(def.alt[0].body), t = this.useList(z.body);
      if (!c || !t || lead == null) return false;
      const fitA = N % c === 0, fitP = N >= lead && (N - lead) % t === 0, as = o.assert != null ? o.assert : def.assert;
      if (as == null) return fitA && !fitP;
      const outA = fitA ? N / c * gives(def.alt[0].body) : -1, outP = fitP ? gives(def.body.slice(0, -1)) + (N - lead) / t * gives(z.body) : -1;
      return outA === as && outP !== as;
    }
    /** A row of a fabric, or "as established". */
    runFabric(fab, kind, o) {
      this.closeRow(); this.gate();
      if (this.full) return;
      const Q = this.P;
      if (!Q.needle.some(isLoop)) {
        if (!Q.emptySaid) { Q.emptySaid = true; this.diag('error', { line: this.line }, 'There are no stitches on the needle.', Q.courses ? null : 'Start with "Cast on 40 sts."'); }
        return;
      }
      if (kind === 'round') this.readyRound(null); else this.readyRow(o && o.side ? { side: o.side, line: this.line, col: 1, label: 'This row', body: [] } : null);
      if (this.full) return;
      const before = this.count(), node = { line: this.line, col: 1, len: 1 };
      Q.rowNo++;
      const r = this.openRow({ label: (Q.ring && !Q.flat ? 'Round ' : 'Row ') + Q.rowNo, line: this.line, text: this.text, nextDef: (o && o.next) || null });
      let n = this.countTo({ kind: 'end', n: 0 }) || 0;
      while (n-- > 0 && !this.full) if (!(fab.name === 'est' ? this.est(node) : this.fabric(fab, node))) break;
      if (r.flatRing) r.turnedEnd = true;
      this.closeRow();
      Q.hist.push({ fab, kind, before, after: this.count(), side: r.d > 0 ? 'RS' : 'WS' });
      if (Q.hist.length > 400) Q.hist.splice(0, 200);
    }
    replay(e, o) { if (e.acts) this.shapeRow(e.step, e.acts); else if (e.def) this.runDef(e.def, Object.assign({ num: null }, o)); else { this.runFabric(e.fab, e.kind, o); } }

    // ---- conditions
    measured(u, here) {
      const Q = this.P, from = u.from === 'here' ? here : u.what === 'armhole' && Q.arm != null ? Q.arm : u.from === 'mark' ? Q.mark : Q.startH;
      return Q.height - from;
    }
    /** A stopping test for "until ..." clauses, with a guard against patterns that never get there. */
    stopper(u, at) {
      const Q = this.P, here = Q.height, start = this.count();
      if (u.kind === 'measure') {
        const goal = Math.max(0, Math.round(u.cm * this.gauge.rows / 10) - (u.less && u.more ? u.less : 0));
        if (this.measured(u, here) >= goal && goal > 0) this.diag('info', at, 'The piece already measures ' + (this.measured(u, here) * 10 / this.gauge.rows).toFixed(1) + ' cm here, so nothing is added.');
        const test = () => this.measured(u, here) >= goal;
        test.nearly = () => this.measured(u, here) >= goal - 1;
        return test;
      }
      if (u.kind === 'match') {
        const q = this.findPiece(u.piece);
        if (!q || q === Q) { this.diag('error', at, 'There is no piece called "' + u.piece + '" to measure against.'); return () => true; }
        const goal = u.at === 'armhole' ? (q.arm != null ? q.arm : q.maxH) : u.at === 'shoulder' ? (q.shoulder != null ? q.shoulder : q.maxH) : q.neckH != null ? q.neckH : q.maxH, test = () => Q.height >= goal;
        test.nearly = () => Q.height >= goal - 1;
        return test;
      }
      if (u.kind === 'row') return () => Q.rowNo >= u.n;
      if (u.kind === 'wraps') return () => !this.wrapped.size && !this.doubled.size;
      if (u.kind === 'worked') return () => !Q.needle.some((x, i) => x && x.gap && i > 0 && i < Q.needle.length - 1);
      if (u.kind === 'square') return () => Q.height / this.gauge.rows >= this.count() / this.gauge.sts;
      if (u.kind === 'between' || u.kind === 'unwrapped') {
        // the thumb gusset between its markers, or the middle of a short row heel
        const size = () => {
          if (u.kind === 'unwrapped') return Q.lastWorked;
          let c = 0, inside = false;
          for (const x of Q.needle) { if (x.m !== undefined) { if (inside) return c; inside = true; } else if (inside && isLoop(x)) c++; }
          return inside ? c : 0;
        };
        const first = size(), up = first < u.n;
        let tries = 0;
        return () => {
          const c = size();
          if (up ? c >= u.n : c <= u.n) return true;
          if (++tries > 40 && c === first) { this.diag('error', at, 'These rows never reach ' + sts(u.n) + (u.kind === 'between' ? ' between the markers.' : ' between the wraps.')); return true; }
          return false;
        };
      }
      if (u.kind === 'sts') {
        const down = start >= u.n;
        let last = start, still = 0;
        return () => {
          const c = this.count();
          if (down ? c <= u.n : c >= u.n) {
            if (c !== u.n) this.diag('warning', at, 'The stitch count goes past ' + u.n + ': it is ' + c + ' now.');
            return true;
          }
          if (c === last) { if (++still > 60) { this.diag('error', at, 'These rows never reach ' + sts(u.n) + '; the count stays at ' + c + '.'); return true; } } else { still = 0; last = c; }
          return false;
        };
      }
      return () => true;
    }
    lastSide() { const x = this.rows[this.rows.length - 1]; return x ? x.side : null; }

    // ---- steps
    steps(list) {
      for (let i = 0; i < list.length && !this.full; i++) {
        const s = list[i], Q = this.P;
        this.line = s.line || (s.def && s.def.line) || this.line; this.text = s.text || '';
        if (!this.depth) this.stepLine = this.line;
        if (this.haltAt && this.haltAt(s)) { this.closeRow(); throw HALT; }
        if (!this.depth || s.stripe || (s.def && s.def.stripe)) this.stripes(s);
        if (!/^(?:same|match|loop)$/.test(s.op)) Q.log.push(s);
        // the first side is finished and there is more to do: the other side comes back
        if (Q.restKey && GOES_ON.test(s.op) && !this.r && !Q.needle.some(isLoop) && !(s.body && has(s.body, x => /^(?:resume|co|pickup|waste)$/.test(x.t))) && !(s.def && has(s.def.body, x => /^(?:resume|co|pickup)$/.test(x.t)))) this.autoResume();
        if (s.op === 'caston' && !this.r && !Q.needle.some(isLoop)) this.firstSide = this.lookAhead(list, i + 1);
        this.step(s, this.nextDef(list, i));
        if (Q.splitAt != null && !Q.side && !this.r && !Q.needle.some(isLoop)) Q.side = Q.log.slice(Q.splitAt);
        if (Q.both && Q === this.P) i = this.bothSides(list, i);
      }
    }
    /** Stripes belong to the stretch of rows they are written with, or go on until a yarn is named. */
    stripes(s) {
      const Q = this.P, S = s.stripe || (s.op === 'row' && s.def.stripe) || null;
      if (!S) { if (Q.stripe && (Q.stripe.bound ? !/^(?:assert|mark|stars)$/.test(s.op) : s.op === 'color' || s.op === 'caston' || s.yarn != null)) { this.closeRow(); Q.stripe = null; } return; }
      if (Q.stripe && Q.stripe.def === S) return;
      this.closeRow();
      let seq = S.seq, i = 0;
      if (!seq) {
        const ids = S.ids || (this.prog.yarns || []).map((y, k) => k), at = S.ids ? 0 : Math.max(0, ids.indexOf(this.yarn)); seq = [];
        for (let k = 0; k < ids.length; k++) for (let j = 0; j < S.every; j++) seq.push(ids[(at + k) % ids.length]);
        // "rep these 2 rows, changing colour every 4": the two that are there count
        if (s.op === 'cycle') i = (s.defs ? s.defs.length : s.last || 1) % seq.length;
      }
      Q.stripe = { def: S, seq, i, bound: s.op !== 'stripe' };
    }
    /** Which side the first row after a cast-on has to be, so that a later "Row 1 (RS)" comes out right. */
    lookAhead(list, i) {
      let k = 0;
      const known = sd => (sd === 'WS') === (k % 2 === 0) ? 'WS' : 'RS';
      for (; i < list.length && k < 400; i++) {
        const s = list[i];
        if (/^(?:color|assert|fabric|break|mark|stars|stripe)$/.test(s.op)) continue;
        if (s.op === 'row') { if (s.def.kind === 'round') return null; if (s.def.side) return known(s.def.side); if (has(s.def.body, isTurn)) return null; k++; } else if (s.op === 'rows') { if (s.kind === 'round') return null; if (s.side) return known(s.side); if (s.count == null) return null; k += s.count; } else if (s.op === 'do') {
          if (has(s.body, x => isTurn(x) || x.t === 'graft')) return null;
          if (has(s.body, x => x.t === 'pickup')) continue;
          if (has(s.body, x => USES.has(x.t))) k++;
        } else return null;
      }
      return null;
    }
    /**
     * Both sides of a neck at once with two balls of yarn. Every row crosses both
     * sides, so each side on its own gets the same rows: they are knitted one after
     * the other, the side that holds the working yarn first.
     */
    bothSides(list, i) {
      const Q = this.P, b = Q.both; Q.both = null;
      let j = i + 1;
      const from = j, ends = s => s.op === 'caston' || s.op === 'same' || (s.body && has(s.body, x => /^(?:resume|pickup|graft)$/.test(x.t)));
      const one = s => {
        const x = Object.assign({}, s, { halves: true });
        if (s.op === 'shape' && /^(?:beg|both|end)$/.test(s.where)) {
          // "at the beginning of the next 4 rows" is twice at each outer edge
          x.where = 'armhole';
          if (s.where !== 'both') x.sched = s.sched.map(g => g.every === 1 && g.times ? Object.assign({}, g, { every: 2, times: Math.ceil(g.times / 2) }) : g);
        }
        return x;
      };
      const side = (neck, till) => {
        Q.neck = neck; let k = from;
        for (; till == null ? k < list.length && !ends(list[k]) : k < till; k++) {
          if (this.full) break;
          const s = one(list[k]); this.line = s.line || this.line; this.text = s.text || '';
          if (!this.depth) this.stepLine = this.line;
          this.step(s, this.nextDef(list, k));
          if (!this.r && !Q.needle.some(isLoop)) { k++; break; }
        }
        this.closeRow();
        return k;
      };
      const h = Q.height, mark = Q.mark = Q.height, near = { needle: Q.needle.slice(), d: Q.nextD }, far = new Set(b.ids);
      Q.needle = near.needle.filter(x => isLoop(x) && !far.has(x)); Q.pos = near.d < 0 ? Q.needle.length : 0;
      j = side(b.d > 0 ? 'right' : 'left', null);
      const restB = Q.needle.slice(), lastB = this.last;
      Q.needle = near.needle.filter(x => far.has(x)); Q.nextD = near.d; Q.pos = near.d < 0 ? Q.needle.length : 0; Q.ring = Q.flat = Q.soft = false; Q.turned = true;
      Q.height = h; Q.mark = mark; Q.fab = null; Q.uni = []; this.last = b.last;
      side(b.d > 0 ? 'left' : 'right', j);
      if (restB.length) {                                            // still on the needle: side by side again
        const A = Q.needle; Q.needle = b.d > 0 ? A.concat([{ gap: true }], restB) : restB.concat([{ gap: true }], A);
        Q.pos = Q.nextD > 0 ? 0 : Q.needle.length; this.last = lastB;
      }
      return j - 1;
    }
    /** "Complete to match the first side, reversing shaping": its steps again, seen in a mirror. */
    match(s, at) {
      const Q = this.P, side = Q.side;
      if (!side || !side.length) { this.diag('warning', at, 'This shaping is not knitted, because it is not clear which rows it should mirror.', 'Write out the rows of the second side.'); return; }
      this.closeRow();
      if (!Q.needle.some(isLoop) && !this.autoResume()) { this.diag('error', at, 'There are no stitches on the needle for the second side.'); return; }
      Q.side = null; Q.splitAt = null;
      this.diag('info', at, 'The second side is knitted as a mirror image of the first: the same rows, each worked from the other side of the fabric.');
      if (Q.nextD === Q.sideD) {
        if (this.last < 0) { Q.nextD = -Q.sideD; Q.pos = Q.nextD > 0 ? 0 : Q.needle.length; } else this.runFabric({ name: 'est' }, 'row');
      }
      this.depth = (this.depth || 0) + 1;
      if (this.depth < 12) this.steps(mirror(side));
      this.depth--;
    }
    nextDef(list, i) {
      const n = list[i + 1];
      if (!n) return null;
      if (n.op === 'row') return n.def;
      if (n.op === 'cycle') return n.defs ? n.defs[0] : { kind: (list[i].def && list[i].def.kind) || 'row', side: list[i].def && list[i].def.side === 'WS' ? 'RS' : list[i].def && list[i].def.side === 'RS' ? 'WS' : null, body: [] };
      return null;
    }
    step(s, next) {
      const Q = this.P, at = { line: s.line, col: s.col, len: s.len };
      switch (s.op) {
        case 'color': if (this.r) this.closeRow(); this.yarn = s.yarn === 'next' ? (this.yarn + 1) % Math.max(1, (this.prog.yarns || []).length) : s.yarn; return;
        case 'match': this.match(s, at); return;
        case 'side': {
          this.closeRow();
          const e = Q.hist.slice().reverse().find(x => x.side === s.side);
          if (!e) this.diag('warning', at, 'There is no earlier ' + s.side + ' row to work again.'); else this.replay(e, { last: false, next });
          return;
        }
        case 'stars': case 'stripe': return;
        case 'mark': this.closeRow(); Q.arm = Q.mark = Q.height; return;
        case 'each': {
          this.closeRow();
          if (!this.setAside({ n: null, name: null, line: s.line, split: true }) && !Q.restKey) this.diag('warning', at, 'It is not clear where the two sides part, so the rows go on over all stitches.', 'Bind off the middle stitches first, or write "place the first 20 sts on a holder".');
          return;
        }
        case 'only': {
          this.closeRow();
          if (Q.ring) return;
          this.setAside({ n: null, name: null, line: s.line, split: true });
          if (s.n && s.n !== this.count()) this.diag('warning', at, 'There should be ' + sts(s.n) + ' here, but there are ' + this.count() + '.');
          return;
        }
        case 'taper': this.taper(s, at); return;
        case 'chartrows': this.chartRows(s, at, next); return;
        case 'caston': {
          if (s.yarn != null) this.yarn = s.yarn;
          if (Q.needle.some(isLoop) || (this.r && this.r.D.length)) {
            if (!this.r && !Q.ring && !(Q.pos > 0 && Q.pos < Q.needle.length)) { this.openRow({ label: null, line: s.line, text: s.text, d: -Q.nextD }); Q.turned = false; }
            this.castOnMore({ n: s.n, line: s.line });
            this.r.excused = this.r.round;
            if (!this.countAhead()) this.closeRow();
          } else { const y = this.yarn; if (!s.n) return; this.castOn(s.n, at); this.yarn = y;
            const first = s.mirror ? (this.firstSide === 'RS' ? 'RS' : 'WS') : this.firstSide;
            if (first === 'WS' && Q.needle.length) { this.flipCastOn(); Q.pos = Q.needle.length; Q.nextD = -1; Q.turned = true; }
          }
          return;
        }
        case 'join': this.join(at); return;
        case 'bor': if (Q.ring && Q.pos) { this.closeRow(); Q.needle = Q.needle.slice(Q.pos).concat(Q.needle.slice(0, Q.pos)); Q.pos = 0; } return;
        case 'flat': this.closeRow(); if (Q.ring && !Q.flat && !s.n) Q.soft = true; return;
        case 'fabric': Q.estFab = s.fabric; return;
        case 'break': this.closeRow(); if (this.last >= 0) this.f.flags[this.last] |= F.CUT; return;
        case 'rejoin': {
          this.closeRow();
          if (Q.ring || !Q.needle.some(isLoop) || !(s.fresh || s.side)) return;
          const d = s.side === 'WS' ? -1 : s.side === 'RS' ? 1 : Q.nextD;
          Q.faced = s.side ? d : 0;
          if (d !== Q.nextD || s.fresh) { if (d !== Q.nextD || this.last < 0) { this.cutYarn(); Q.turned = false; } Q.nextD = d; Q.pos = d > 0 ? 0 : Q.needle.length; }
          if (s.left && s.left !== this.count()) this.diag('warning', at, 'There should be ' + sts(s.left) + ' to go on with, but there are ' + this.count() + '.');
          return;
        }
        case 'assert': {
          const c = this.r ? this.live() : this.count();
          if (c !== s.n && !(s.halves && 2 * c === s.n) && !this.full) this.diag('warning', at, 'There should be ' + sts(s.n) + ' here, but there are ' + c + '.');
          return;
        }
        case 'loop': {
          this.closeRow();
          const stop = s.until ? this.stopper(s.until, at) : null;
          if ((this.depth = (this.depth || 0) + 1) < 12) for (let k = 0; k < 20000 && (stop ? !stop() : k < s.times) && !this.full && Q === this.P; k++) {
            const n = this.rows.length;
            this.steps(s.steps); this.closeRow();
            if (this.rows.length === n) break;
          }
          this.depth--;
          this.ending(s.ending, () => this.runFabric({ name: 'est' }, Q.ring ? 'round' : 'row'));
          return;
        }
        case 'row': {
          this.runDef(s.def.taper ? this.tapered(s.def, at) : s.def, { num: s.num, last: s.last, assert: s.assert, next });
          Q.estFab = null;
          if (s.num != null) { if (Q.block.length && s.num <= Q.block[Q.block.length - 1].num) Q.block = []; Q.block.push({ num: s.num, def: s.def, before: Q.hist.length ? Q.hist[Q.hist.length - 1].before : 0 }); Q.cycle = null; }
          return;
        }
        case 'rows': this.fabricRows(s, at, next); return;
        case 'cycle': this.cycle(s, at, next); return;
        case 'every': this.every(s, at); return;
        case 'shape': case 'together': this.shape(s, at); return;
        case 'icord': this.icord(s, at); return;
        case 'same': this.same(s, at); return;
        case 'draw': this.draw(at); return;
        case 'do': this.loose(s, at); return;
        default: return;
      }
    }

    /** "Work as for Back until armhole measures 6 cm": another piece's steps, left at the moment the condition holds. */
    same(s, at) {
      const outer = this.gateTest, halt = this.haltAt;
      let list = s.steps;
      if (s.to === 'stars2') { const a = list.findIndex(x => x.op === 'stars'), z = list.findIndex((x, i) => i > a && x.op === 'stars'); list = list.slice(a + 1, z > 0 ? z : undefined); }
      if (s.reverse) { list = mirror(list); this.diag('info', at, 'This piece is knitted as a mirror image: the same rows, each worked from the other side of the fabric.'); }
      if (s.until) {
        const stop = this.stopper(s.until, at), marked = s.until.kind === 'measure' && s.until.from === 'mark', arm = s.until.what === 'armhole';
        this.gateTest = () => this.P.needle.some(isLoop) && !(marked && (arm ? this.P.arm == null : this.P.mark === this.P.startH)) && stop();
      }
      if (s.to === 'stars') this.haltAt = x => x.op === 'stars';
      else if (s.to === 'armhole') this.haltAt = x => x.op === 'shape' && x.kind === 'bo';
      else if (s.to === 'shoulder') this.haltAt = x => x.op === 'shape' && x.kind === 'bo' && this.P.arm != null && this.P.height > this.P.arm + 8;
      if ((this.depth = (this.depth || 0) + 1) < 12) {
        try { this.steps(list); this.gate(); } catch (e) { if (e !== HALT) throw e; }
      }
      this.depth--; this.gateTest = outer; this.haltAt = halt; this.pending = false; this.r = null;
      if (s.until && s.until.kind === 'measure' && this.P.needle.some(isLoop)) { /* stopped in time */ } else if (s.until && !this.full) this.diag('warning', at, 'The rows of the other piece end before this point is reached.');
      this.ending(s.ending, () => this.fabricRows({ fabric: { name: 'est' }, kind: this.P.ring ? 'round' : 'row', count: 1, line: s.line, text: s.text }, at, null));
    }
    /** Called between rows, when the needle is in order. */
    gate() { if (this.gateTest && !this.r && this.gateTest()) throw HALT; }

    /** Instructions without a row heading go on where the yarn is, and may share one row between them. */
    loose(s, at) {
      const Q = this.P;
      const works = has(s.body, x => USES.has(x.t));
      if (!this.r) this.part = { body: [], before: this.count(), rows: this.rows.length };
      const part = this.part;
      if (this.r && !works && !has(s.body, x => ['co', 'pickup', 'hold', 'resume', 'turn', 'wt'].includes(x.t))) return;
      if (!this.r && Q.soft && works) this.unjoin();
      if (!this.r && !works && has(s.body, x => x.t === 'co') && Q.needle.some(isLoop) && !Q.ring && !(Q.pos > 0 && Q.pos < Q.needle.length)) { this.openRow({ label: null, line: s.line, text: s.text, d: -Q.nextD }); Q.turned = false; }
      if (!this.r && works) {
        const all = s.body.length === 1 && s.body[0].t === 'bo' && s.body[0].to && !s.body[0].to.n;
        // "K14, turn. Sl 1, p27, turn.": the way back goes on from the turn, not from the start of the round
        if (Q.ring && Q.flat && Q.nextD > 0 && !has(s.body, isTurn)) this.readyRound(null, s);
        this.openRow({ label: all ? 'Bind off' : null, line: s.line, text: s.text });
      }
      if (works && !Q.needle.some(isLoop) && !(this.r && this.r.total) && !has(s.body, x => x.t === 'resume' || x.t === 'co' || x.t === 'pickup')) {
        this.r = null;
        if (!Q.emptySaid) { Q.emptySaid = true; this.diag('error', at, 'There are no stitches on the needle.', Q.courses ? null : 'Start with "Cast on 40 sts."'); }
        return;
      }
      this.rowBody = s.body; this.run(s.body, 0); this.rowBody = null;
      if (part) part.body = part.body.concat(s.body);
      if (this.r && !(this.countTo({ kind: 'end', n: 0 }) > 0 && this.r.index >= 0)) this.closeRow();
      else if (this.r && this.r.index < 0) this.closeRow();
      if (!this.r && part) {
        // a row without a heading can be repeated like any other
        this.part = null;
        if (this.rows.length === part.rows + 1 && this.count() && !has(part.body, x => /^(?:co|pickup|hold|resume|graft|waste|ball2|fetch)$/.test(x.t))) {
          const last = this.rows[this.rows.length - 1];
          Q.hist.push({ def: { label: 'Next row', kind: last.round ? 'round' : 'row', side: null, assert: null, num: null, text: s.text, line: s.line, col: s.col, body: part.body }, before: part.before, after: this.count(), side: last.side });
        }
      }
      if (s.assert != null) { const c = this.r ? this.live() : this.count(); if (c !== s.assert && !this.full) this.diag('warning', at, 'There should be ' + sts(s.assert) + ' here, but there are ' + c + '.'); }
    }

    fabricRows(s, at, next) {
      this.closeRow();
      const Q = this.P;
      if (s.yarn != null) this.yarn = s.yarn;
      if (!Q.needle.some(isLoop)) { this.runFabric(s.fabric, s.kind); return; }
      const last = () => this.shapeRow(s, s.lastActs, s.fabric.name === 'est' ? null : s.fabric);
      let one = k => this.runFabric(s.fabric, s.kind, { side: s.side, next: k ? { kind: 'row', side: null, body: [] } : next });
      if (s.fabric.name === 'est') {
        if (Q.estFab) one = () => this.runFabric(Q.estFab, s.kind);
        else {
          const c = this.pattern(/\bpatt/i.test(s.text || ''));
          if (c) { let i = c.at; one = () => { const d = c.defs[i++ % c.defs.length]; this.runDef(d, { num: null, last: false }); }; }
        }
      }
      if (s.count != null) { for (let k = 0; k < s.count && !this.full; k++) if (k === s.count - 1 && s.lastActs) last(); else one(k < s.count - 1); return this.ending(s.ending, one); }
      if (!s.until) return;
      const stop = this.stopper(s.until, at);
      let guard = 0, acts = s.lastActs;
      while (!this.full && !stop() && guard++ < 20000 && Q.needle.some(isLoop)) { if (acts && this.isLast(stop, s.ending)) { last(); acts = null; } else one(true); }
      this.ending(s.ending, acts ? () => { last(); acts = null; } : one);
      if (acts) last();
    }
    /** Will the row about to be worked be the last one before "until" is satisfied? */
    isLast(stop, ending) { return !!stop.nearly && stop.nearly() && !(ending && ending.side && !this.P.ring && (this.P.nextD > 0 ? 'RS' : 'WS') !== ending.side); }
    ending(e, one) { if (e && e.side && !this.full && !this.P.ring && this.lastSide() !== e.side && this.rows.length) one(); }
    /** The row repeat that "continue in pattern" refers to, if there is one that keeps the stitch count. */
    pattern(named) {
      const Q = this.P, now = this.count();
      // the row after the one that was worked last, however far into the repeat that was
      const from = defs => {
        let i = Q.hist.length - 1, other = 0;
        while (i >= 0 && !defs.includes(Q.hist[i].def)) { const f = Q.hist[i].fab; if (f && f.name !== 'est') other++; i--; }
        // stockinette after a ribbed welt is what goes on, not the welt
        if (i < 0 || (other && !named)) return null;
        return { defs, at: (defs.lastIndexOf(Q.hist[i].def) + 1) % defs.length };
      };
      const plain = d => d.body.every(x => x.t === 'st' && (x.s === 'k' || x.s === 'p') && x.to && !x.to.n);
      const ok = defs => {
        if (defs.length < 2 || defs.every(plain)) return false;
        const seen = new Map(); for (const h of Q.hist) if (h.def) seen.set(h.def, h);
        const a = seen.get(defs[0]), z = seen.get(defs[defs.length - 1]);
        return !!a && !!z && a.before === z.after && z.after === now;
      };
      if (Q.cycle && ok(Q.cycle)) return from(Q.cycle);
      const b = Q.block.map(x => x.def);
      // a cuff of identical ribbing rows is read from the stitches instead
      if (new Set(b).size >= 2 && ok(b) && Q.block.length <= 60 && !b.every(d => d.body.length === 1 && d.body[0].t === 'rep')) return from(b);
      return null;
    }

    cycle(s, at, next) {
      this.closeRow();
      const Q = this.P;
      const list = s.defs ? s.defs.map(def => ({ def })) : Q.hist.slice(-Math.max(1, s.last));
      if (!list.length) { this.diag('error', at, 'There is no earlier row to repeat.'); return; }
      if (s.last > Q.hist.length && !s.defs) this.diag('warning', at, 'Only ' + plural(list.length, 'row') + ' came before this, so only ' + (list.length === 1 ? 'that one is' : 'those are') + ' repeated.');
      const go = i => {
        const e = list[i % list.length], n = list[(i + 1) % list.length];
        this.line = s.line;
        this.replay(e, { last: false, next: n.def || { kind: n.kind || 'row', side: null, body: [] } });
      };
      let i = 0, acts = s.lastActs;
      const last = () => { this.shapeRow(s, acts, null); acts = null; i++; };
      if (s.until) {
        const stop = this.stopper(s.until, at);
        let guard = 0;
        while (!this.full && Q.needle.some(isLoop) && guard++ < 20000) {
          const want = s.ending && s.ending.row != null ? list.findIndex((e, k) => e.num != null || s.nums ? (s.nums && s.nums.length === list.length ? s.nums[k] : e.num) === s.ending.row : e.def && e.def.num <= s.ending.row && (e.def.last || e.def.num) >= s.ending.row) : -1;
          if (stop() && (want < 0 || i % list.length === (want + 1) % list.length)) break;
          if (acts && this.isLast(stop, s.ending)) { last(); continue; }
          go(i++);
        }
      } else {
        const total = s.times * list.length;
        for (; i < total && !this.full && Q.needle.some(isLoop); i++) {
          if (i === total - 1 && acts) { last(); break; }
          if (i === total - 1) { const e = list[i % list.length]; this.line = s.line; this.replay(e, { last: false, next }); } else go(i);
        }
      }
      if (s.ending && s.ending.side) this.ending(s.ending, () => { if (acts) last(); else go(i++); });
      if (acts && !this.full && Q.needle.some(isLoop)) last();
      if (s.defs && s.defs.length > 1) Q.cycle = s.defs;
    }

    /** "Dec round every 4th round 5 times" and "dec 1 at each end of every 4th row". */
    every(s, at) {
      this.closeRow();
      const Q = this.P, kind = Q.ring && !Q.flat ? 'round' : 'row';
      const def = s.def || (s.op === 'every' && Q.hist.length ? (Q.hist[Q.hist.length - 1].def || null) : null);
      if (s.op === 'every' && !def) { this.diag('error', at, 'There is no row to repeat here.'); return; }
      const shape = () => {
        if (def) { this.runDef(def, { num: null, last: false }); return; }
        this.line = s.line; this.text = s.text;
        if (kind === 'round') this.readyRound(null);
        if (!Q.needle.some(isLoop)) return;
        Q.rowNo++;
        const before = this.count();
        this.openRow({ label: (kind === 'round' ? 'Round ' : 'Row ') + Q.rowNo, line: s.line, text: s.text });
        this.ends(s.kind, s.n, s.where);
        this.closeRow();
        void before;
      };
      const between = () => { this.line = s.line; this.text = s.text; this.runFabric(Q.estFab || { name: 'est' }, kind); };
      const stop = s.until ? this.stopper(s.until, at) : null;
      for (let k = 0; !this.full && Q.needle.some(isLoop) && k < 20000; k++) {
        if (stop ? stop() : k >= s.times) break;
        if (s.side && !Q.ring) { let g = 0; while (!this.full && g++ < 2 && (Q.nextD > 0 ? 'RS' : 'WS') !== s.side) between(); } else for (let j = 1; j < s.every && !this.full; j++) between();
        const c = this.count(); shape();
        if (stop && this.count() === c && k > 2 && s.until.kind === 'sts') { this.diag('error', at, 'This shaping never reaches ' + sts(s.until.n) + '.'); break; }
      }
    }
    /** Shaping spread over rows: "dec 1 at each end of next and every foll 4th row", "cast off 5 at beg of next 2 rows". */
    shape(s, at) {
      this.closeRow();
      const Q = this.P;
      if (!Q.needle.some(isLoop)) { this.diag('error', at, 'There are no stitches on the needle.'); return; }
      const lace = Q.estFab ? null : this.pattern(false);
      if (lace && !Q.laceSaid && lace.defs.some(d => has(d.body, x => x.t === 'cable' || x.t === 'chart' || (x.t === 'st' && (x.s === 'yo' || /tog|ssk|skp/.test(x.s)))))) {
        Q.laceSaid = true;
        this.diag('warning', at, 'The pattern rows are not carried on while the edges are shaped: these rows are knitted as the stitches appear.', 'Write the shaped rows out to keep the pattern in them.');
      }
      const kind = Q.ring && !Q.flat ? 'round' : 'row', fabric = Q.estFab && /^(?:stockinette|revstockinette|garter)$/.test(Q.estFab.name) ? Q.estFab : null;
      for (const p of this.plan(s, at)) {
        if (this.full || !Q.needle.some(isLoop)) break;
        const from = p.step || s, fab = p.fab || null;
        this.line = from.line; this.text = from.text;
        if (p.acts.length) this.shapeRow(from, p.acts, fab || fabric); else this.runFabric(fab || Q.estFab || { name: 'est' }, kind);
      }
      this.ending(s.ending, () => this.runFabric(Q.estFab || { name: 'est' }, kind));
    }
    /** The rows of a shaping, one at a time: {acts:[{kind, n, where}], fab, step}. */
    * plan(s, at) {
      const Q = this.P;
      if (s.op === 'together') {
        const chain = function* (m, list) { for (const x of list) yield* m.plan(x, at); };
        const a = chain(this, s.a), b = chain(this, s.b); let p = a.next(), q = b.next();
        while (!p.done || (!q.done && !s.within)) {
          const x = p.done ? null : p.value, y = q.done ? null : q.value;
          yield { acts: (x ? x.acts : []).concat(y ? y.acts : []), fab: (x && x.fab) || (y && y.fab) || null, step: x && x.acts.length ? x.step : y && y.acts.length ? y.step : (x || y).step };
          if (!p.done) p = a.next();
          if (!q.done) q = b.next();
        }
        if (!q.done && s.b.every(x => x.sched.every(g => g.times !== Infinity))) this.diag('warning', at, 'The rows end before all of the shaping is worked.', 'Give more rows, or fewer times.');
        return;
      }
      if (s.op === 'rows') {
        const stop = s.until ? this.stopper(s.until, at) : null, fab = s.fabric.name === 'est' ? null : s.fabric;
        for (let k = 0; k < 20000 && (stop ? !stop() : k < s.count); k++) yield { acts: [], fab, step: s };
        return;
      }
      if (/^(?:neck|armhole)$/.test(s.where) && !this.sideOf(s.where, 1)) {
        this.diag('warning', at, 'This shaping is not knitted, because it is not clear which edge of ' + Q.name + ' is the ' + s.where + ' edge.', 'Say "at the beginning of the next row" or "at the end of every RS row", or write the rows out.');
        return;
      }
      const act = { kind: s.kind, n: s.n, where: s.where }, none = { acts: [], fab: null, step: s }, flat = () => !Q.ring || Q.flat;
      if (s.kind === 'bo') { if (Q.arm == null) Q.arm = Q.height; else if (Q.shoulder == null && Q.height > Q.arm + 8) Q.shoulder = Q.height; Q.mark = Q.height; }
      for (const g of s.sched) {
        const stop = g.until ? this.stopper(g.until, at) : null;
        for (let k = 0; k < 20000 && (stop ? !stop() : k < g.times); k++) {
          if (g.side && flat()) { while ((Q.nextD > 0 ? 'RS' : 'WS') !== g.side) yield none; if (g.every > 2) for (let j = 0; j < 2 * g.every - 2; j++) yield none; } else for (let j = 1; j < g.every; j++) { yield none; if (stop && stop()) break; }
          // stitches can only be bound off where a row begins
          if ((s.kind === 'bo' || s.kind === 'co') && /^(?:neck|armhole)$/.test(s.where) && this.sideOf(s.where, Q.nextD) !== 'beg') yield none;
          yield { acts: [act], fab: null, step: s };
        }
      }
    }
    /** "Round 5: continue to decrease as established": the row that follows from the last two shaping rows. */
    tapered(def, at) {
      this.closeRow();
      const shaped = this.P.hist.filter(e => e.def && e.after !== e.before), B = shaped.pop(), A = B && shaped.reverse().find(e => (e.after < e.before) === (B.after < B.before));
      const next = B && (A ? follow(A.def, B.def) : B.def.body.some(x => x.t === 'st' && x.to) ? B.def : follow(null, B.def));
      if (!next) { this.diag('error', at, 'There is no shaping row before this to go on from.'); return def; }
      return Object.assign({}, def, { body: next.body, taper: false });
    }
    /** "Continue decreasing in this way": the next rows follow from the difference between the last two. */
    taper(s, at) {
      this.closeRow();
      const Q = this.P, H = Q.hist, z = H.length;
      if (z > 1 && H[z - 1].def && H[z - 2].def && has(H[z - 1].def.body, isTurn) && has(H[z - 2].def.body, isTurn)) { this.taperTurns(s, at); return; }
      const shaped = []; H.forEach((e, i) => { if (e.def && e.after !== e.before) shaped.push(i); });
      const b = shaped[shaped.length - 1], a = shaped[shaped.length - 2];
      if (b == null) { this.diag('error', at, 'There is no shaping row before this to go on from.'); return; }
      let A = a != null ? H[a].def : null, B = H[b].def, done = H.length - 1 - b;
      const plain = H.slice(a != null ? a + 1 : b + 1, a != null ? b : H.length), stop = s.until ? this.stopper(s.until, at) : null;
      for (let k = 0; k < 2000 && !this.full && Q.needle.some(isLoop) && !(stop ? stop() : k >= s.times); k++) {
        for (; done < plain.length && !this.full; done++) this.replay(plain[done], { last: false });
        done = 0;
        const next = A && A !== B ? follow(A, B) : has(B.body, x => x.t === 'st' && x.to && x.to.kind !== 'end') || B.body.some(x => x.t === 'st' && x.to) ? B : follow(null, B), c = this.count();
        if (!next) { this.diag('error', at, 'The decreases cannot go on in this way beyond ' + sts(c) + '.'); return; }
        this.runDef(Object.assign({}, next, { text: s.text, line: s.line, col: s.col, assert: null, num: null, label: 'Next', side: next.side }), { num: null, last: false });
        const now = this.count(), goal = s.until && s.until.kind === 'sts' ? s.until.n : null;
        if (now === c) return;
        if (s.until && (goal == null || Math.abs(now - goal) > Math.abs(c - goal)) && s.until.kind !== 'measure' && s.until.kind !== 'between') { this.diag('error', at, 'Going on in this way never gets there: the count goes from ' + c + ' to ' + now + '.', 'Write the next rows out.'); return; }
        A = A && A !== B ? B : A ? B : null; B = next; if (!A) A = null;
      }
    }
    /** Short rows that "continue in this manner": each row covers as many more or fewer stitches as the last two differ by. */
    taperTurns(s, at) {
      const Q = this.P, H = Q.hist, u = s.until && s.until.kind === 'sts' ? Object.assign({}, s.until, { kind: 'unwrapped' }) : s.until, stop = u ? this.stopper(u, at) : null;
      const wide = b => b.reduce((m, x, i) => x.t === 'st' && !x.to && (x.s === 'k' || x.s === 'p') && x.n > (m < 0 ? 1 : b[m].n) ? i : m, -1);
      const more = () => {
        const a = H[H.length - 2].def, b = H[H.length - 1].def, i = wide(a.body), j = wide(b.body), body = a.body.slice();
        if (i >= 0 && j >= 0) body[i] = Object.assign({}, body[i], { n: body[i].n + 2 * (b.body[j].n - a.body[i].n) });
        // the first row of the way back starts at the middle, the ones after it at a turn: they slip a stitch first like their neighbours
        if (b.body[0].s === 'sl' && a.body[0].s !== 'sl' && i === 0) body.unshift(Object.assign({}, b.body[0], { wyif: !b.body[0].wyif }));
        if (i >= 0 && body.some(x => x.n < 1)) return false;
        const rows = this.rows.length;
        this.runDef(Object.assign({}, a, { body, alt: null, text: s.text, line: s.line, col: s.col, assert: null, num: null, label: 'Next' }), { num: null, last: false, next: b });
        return this.rows.length > rows;
      };
      let k = 0, faults = this.diags.length;
      for (; k < 1000 && !this.full && !(stop ? stop() : k >= s.times); k++) {
        if (!more() || this.diags.length > faults) { if (stop && !stop()) this.diag('error', at, 'These short rows end before this point is reached.'); break; }
      }
      if (s.ending && s.ending.side && this.lastSide() !== s.ending.side && !this.full) more();
    }
    /** "Work chart A": its rows from the bottom up. */
    chartRows(s, at, next) {
      this.closeRow();
      const C = s.chart, Q = this.P, kind = Q.ring ? 'round' : 'row', top = Math.max(...C.rows.map(r => r.num)), nums = s.rows || Array.from({ length: top }, (_, i) => i + 1);
      const defs = nums.map(k => {
        const key = kind + k + (s.over ? '/' + s.over : ''); C.defs = C.defs || {};
        const row = C.rows.find(r => r.num === k);
        return C.defs[key] || (C.defs[key] = { label: 'Row', num: null, kind, side: null, assert: null, text: 'Row ' + k + ' of chart ' + C.name.toUpperCase(), line: row ? row.line : s.line, col: 1, body: [{ t: 'chart', chart: C, row: k, n: s.over || null, reps: null, to: { kind: 'end', n: 0, open: true }, line: row ? row.line : s.line, col: 1, len: 1 }] });
      });
      const stop = s.until ? this.stopper(s.until, at) : null, total = s.until ? Infinity : s.count || s.times * defs.length;
      for (let i = 0; i < total && i < 20000 && !this.full && Q.needle.some(isLoop) && !(stop && stop()); i++) this.runDef(Object.assign(defs[i % defs.length], { label: kind === 'round' ? 'Next round' : 'Next row' }), { num: null, last: false, next: i + 1 < total ? defs[(i + 1) % defs.length] : next });
      if (defs.length > 1) Q.cycle = defs;
    }
    icord(s, at) {
      this.closeRow();
      const Q = this.P;
      if (!Q.needle.some(isLoop)) this.castOn(s.sts || 4, at);
      const have = this.count();
      if (s.sts && s.sts !== have) this.diag('warning', at, 'The i-cord is written for ' + sts(s.sts) + ', but ' + have + ' are on the needle.');
      // Worked from the same side every time: the yarn jumps back behind the cord
      // and closes it into a tube, which is exactly what a tiny round does.
      if (!Q.ring) { this.join(at); Q.joining = false; }
      let stop, k = 0;
      if (s.count != null) stop = () => k >= s.count;
      else if (s.until && s.until.kind !== 'default') stop = this.stopper(Object.assign({}, s.until, s.until.kind === 'measure' ? { from: 'here' } : {}), at);
      else { this.diag('info', at, 'No length is given for the i-cord, so 20 rows are worked.'); stop = () => k >= 20; }
      while (!this.full && k < 20000 && !stop()) {
        Q.rowNo++;
        this.openRow({ label: 'I-cord row ' + (k + 1), line: s.line, text: s.text });
        let n = have; while (n-- > 0) if (!this.doStitch({ s: 'k', line: s.line })) break;
        this.closeRow(); k++;
      }
    }

    // ---- result
    // ---- outlines
    /**
     * Once round a finished piece, the right side facing: up the right edge, over the top from right to left and down
     * the left edge. Every item is {id, s, y, x}: s = 'R' or 'L' for the end of a row on that side, 'T' for a stitch with
     * nothing above it (bound off, live or on hold); y counts rows from the cast-on, x stitches from its right end.
     * The walk follows the loops, so stepped armholes, a neck that splits the work in two and holders all come out in place.
     * Also: `bottom` (the cast-on, right to left), `lo` and `hi` (where the top begins and ends in items).
     */
    outline(p) {
      if (p.out !== undefined) return p.out;
      p.out = null;
      const f = this.f, a = p.first; if (p !== this.P) { const q = this.pieces[p.index + 1]; if (q) p.last = q.first - 1; } const N = p.last - a + 1; if (N < 1) return null;
      const X = new Float32Array(N), Y = new Int32Array(N), nodes = new Map(), used = f.consumedBy;
      const own = i => i >= a && i <= p.last, above = i => { const c = used[i]; return c >= 0 && own(c) && f.type[c] !== T.PICKUP ? c : -1; };
      const mid = l => l.sort((q, w) => q - w)[l.length >> 1];
      for (let i = a; i <= p.last; i++) { const r = f.row[i]; if (!nodes.has(r)) nodes.set(r, { row: r, ids: [], kids: 0, up: null, root: null, y: 0, n: 0 }); nodes.get(r).ids.push(i); }
      const open = new Set(loopsOf(p.needle)); for (const h of this.holders.values()) for (const i of h.ids) open.add(i);
      for (const V of nodes.values()) {
        V.ids.sort((q, w) => f.col[q] - f.col[w]);
        const ds = [], ys = []; let late = -1;
        V.ids.forEach((i, k) => {
          let x = 0, y = 0, c = 0; if (f.type[i] !== T.PICKUP) for (let q = 5 * i; q < 5 * i + 5; q++) { const u = f.parents[q]; if (u >= a && u < i) { x += X[u - a]; y = Math.max(y, Y[u - a]); c++; if (f.row[u] !== V.row) late = Math.max(late, f.row[u]); } }
          if (c) { ds.push(x / c - k); ys.push(y); }
        });
        const off = ds.length ? mid(ds) : 0; V.y = ys.length ? mid(ys) + 1 : 0;
        V.ids.forEach((i, k) => { X[i - a] = k + off; Y[i - a] = V.y; });
        V.up = late >= 0 ? nodes.get(late) : null; V.root = V.up ? V.up.root : V; V.root.n += V.ids.length;
      }
      let root = null; for (const V of nodes.values()) if (V.root === V && (!root || V.n > root.n)) root = V;
      const items = [], put = (id, s, y) => items.push({ id, s, y, x: X[id - a] }), stack = [root], added = i => f.type[i] === T.CASTON && f.parents[5 * i] < 0;
      while (stack.length) {
        const V = stack.pop(); if (V.s) { put(V.id, V.s, V.y); continue; }
        const next = [], ids = V.ids, end = this.rowEnds[V.row] || [-1, -1], m = ids.length, side = (id, s) => { if (own(id) && above(id) >= 0) next.push({ id, s, y: V.y }); };
        if (V !== root) { let k = 0; while (k < m && added(ids[k])) k++; if (k < m) while (k-- > 0) next.push({ id: ids[k], s: 'R', y: V.y }); }    // stitches cast on at the side
        // a row that begins with stitches bound off has its end after them
        const inR = ids.includes(end[0]), inL = ids.includes(end[1]); if (!inR) side(end[0], 'R'); let last = null;
        for (const i of ids) {
          const c = above(i); if (inR && i === end[0]) side(i, 'R');
          if (c >= 0) { const W = nodes.get(f.row[c]); if (W !== last && W.up === V && !W.seen) { W.seen = true; next.push(W); } last = W; } else if (f.type[i] === T.BINDOFF || used[i] >= 0 || open.has(i)) { next.push({ id: i, s: 'T', y: V.y }); last = null; }
          if (inL && i === end[1]) side(i, 'L');
        }
        if (!inL) side(end[1], 'L');
        if (V !== root) { let k = m - 1; while (k >= 0 && added(ids[k])) k--; if (k >= 0) for (let q = m - 1; q > k; q--) next.push({ id: ids[q], s: 'L', y: V.y }); }
        while (next.length) stack.push(next.pop());
      }
      const w = 10 / this.gauge.sts, h = 10 / this.gauge.rows, t = items.length;
      items.forEach((q, i) => { q.i = i; if (q.s === 'T') { q.len = w; return; } const v = items[i + (q.s === 'R' ? -1 : 1)]; q.len = Math.max(0.2 * h, v && v.s === q.s ? Math.hypot((q.x - v.x) * w, Math.min(2, q.y - v.y) * h) : h); });
      let tall = 0; for (const q of items) tall = Math.max(tall, q.y);
      const cut = tall - Math.max(10, 0.15 * tall), high = q => q.s === 'T' && q.y >= cut; let lo = 0, hi = t - 1;
      while (lo < t && !high(items[lo])) lo++; while (hi >= 0 && !high(items[hi])) hi--;
      if (lo > hi) { lo = 0; while (lo < t && items[lo].s === 'R') lo++; hi = lo - 1; }
      return p.out = { items, bottom: root.ids.slice(), lo, hi, cut, tall, plain: !p.reset && !items.some((q, i) => (i < lo || i > hi) && q.s === 'T') };
    }
    /** What a knitter calls the parts of a piece: the armhole begins where the side turns in, the neck lies between the shoulders. */
    parts(p) {
      if (p.parts !== undefined) return p.parts;
      p.parts = null; const O = this.outline(p); if (!O) return null;
      const { items, lo, hi } = O, right = items.slice(0, lo), left = items.slice(hi + 1).reverse();                        // both from the bottom up
      const turn = (side, s) => {                                // index where the edge begins to go inwards for good
        const out = q => q.x * s, step = side.findIndex((q, i) => q.s === 'T' && side[i + 1] && side[i + 1].s === 'T'); let at = step;
        const moves = []; side.forEach((q, i) => { if (i && q.s !== 'T' && out(side[i - 1]) - out(q) >= 0.4) moves.push(i); });
        let k = moves.length - 1; if (step >= 0) while (k >= 0 && moves[k] >= step) k--;
        let from = -1, total = 0, count = 0, y = step >= 0 ? side[step].y : null;
        for (; k >= 0; k--) { const q = side[moves[k]]; if (y != null && y - q.y > (step >= 0 ? 3 : 6)) break; y = q.y; from = moves[k]; total += out(side[from - 1]) - out(q); count++; }
        if (from >= 0 && total >= 2 && count >= (step >= 0 ? 3 : 2)) at = from;
        return at >= 0 && O.tall - side[at].y >= 3 ? at : -1;
      };
      const uR = turn(right, -1), uL = turn(left, 1), slope = (side, u, s) => {
        if (u < 0) return 0; const run = side.slice(u).filter(q => q.s !== 'T'), t = run[run.length - 1]; if (!t) return 0;
        const b = run.find(q => q.y >= t.y - (t.y - run[0].y) / 3 - 1); return t.y > b.y ? (b.x - t.x) * s / (t.y - b.y) : 0;
      };
      const P = { O, right, left, uR, uL, slopeR: slope(right, uR, -1), slopeL: slope(left, uL, 1) };
      // shoulders and neck, along the top from right to left
      const top = items.slice(lo, hi + 1), T1 = top.filter(q => q.s === 'T'), a = top.findIndex(q => q.s === 'L'); let b = -1; top.forEach((q, i) => { if (q.s === 'R') b = i; });
      const flat = l => l.filter(q => q.s === 'T'); P.top = T1; P.section = top; P.known = false;
      if (T1.length) {
        const runs = []; for (const q of top) { if (q.s !== 'T') continue; const key = this.f.row[q.id] + (this.f.type[q.id] === T.BINDOFF ? 'b' : 'l'), l = runs[runs.length - 1]; if (l && l.key === key) l.list.push(q); else runs.push({ key, list: [q] }); }
        let cR = -1, cL = -1;                                    // first and last item of the neck, as places in top
        if (a >= 0 && b > a) { cR = a; cL = b; } else if (runs.length >= 3) { const m = (T1[0].x + T1[T1.length - 1].x) / 2, c = runs.find((r, i) => i && i < runs.length - 1 && r.list[r.list.length - 1].x >= m) || runs[runs.length >> 1]; cR = top.indexOf(c.list[0]); cL = top.indexOf(c.list[c.list.length - 1]); }
        if (cR > 0) { const sR = flat(top.slice(0, cR)), sL = flat(top.slice(cL + 1)); if (sR.length && sL.length) { P.known = true; P.sR = sR; P.sL = sL; P.neck = top.slice(top.indexOf(sR[sR.length - 1]) + 1, top.indexOf(sL[0])); } }
      }
      return p.parts = P;
    }

    // ---- sewing up
    /**
     * Pieces lie with their right sides out, so walking one edge anticlockwise means walking its partner clockwise: that
     * decides which end meets which. Edges are matched by length, so that a slope and a step meet evenly.
     */
    sew() {
      this.sewn = []; this.taken = new Map();
      const all = (this.prog.seams || []).slice(), jobs = [];
      const order = s => !s.kind ? 6 : s.kind === 'edges' ? this.runKind(s) : s.kind === 'armhole' || s.kind === 'raglan' ? 1 : s.kind === 'shoulders' ? 2 : 3;
      all.forEach((s, i) => jobs.push([order(s), i, s])); jobs.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
      // pieces named in a seam of their own, and in a seam with others
      this.named = { own: new Set(), with: new Set() }; for (const s of all) { const l = [].concat(s.a || [], s.b || []).map(q => String(typeof q === 'string' ? q : q.piece).toLowerCase()); for (const q of l) this.named[l.every(x => x === q) ? 'own' : 'with'].add(q); }
      this.partial = jobs.some(j => j[0] < 6);
      for (const [k, , s] of jobs) { if (k === 6) this.sewPlain(s); else if (s.kind === 'edges') this.sewRuns(s); else if (!s.implied) this.sewNamed(s); else {
          // said in passing: no complaints beyond one remark
          const n = this.links.length; this.hush = true; try { this.sewNamed(s); } finally { this.hush = false; }
          if (this.links.length === n) this.diag('info', s, 'This is not sewn up, because the pieces do not show where.', 'Say it with a seam line: seam: ' + { armhole: 'Sleeve into armhole of Front and Back', raglan: 'raglans of Sleeve to Front and Back', shoulders: 'Front.top first 14 sts to Back.top last 14 sts', sides: 'sides of Front to Back' }[s.kind]);
        } }
      // the second sleeve forgotten?
      const touched = new Set(); for (const s of this.sewn) { touched.add(s.a); touched.add(s.b); }
      (this.prog.pieces || []).forEach((p, i) => { const q = this.pieces[i], o = p.copyOf && this.pieces.find(x => x.name === p.copyOf); if (o && q && this.partial && touched.has(o.index) && !touched.has(q.index)) this.diag('warning', { line: all[all.length - 1].line }, q.name + ' is not sewn to anything.', 'Give it a seam of its own, for example "seam: ' + q.name + ' into armhole of Front and Back".'); });
    }
    runKind(s) { return s.a.concat(s.b).some(r => r.part) ? 0 : s.a.length + s.b.length > 2 ? 1 : 4; }
    findPieces(name) {
      const c = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, ''), w = c(name), one = w.replace(/s$/, ''), L = this.pieces;
      let r = L.filter(p => c(p.name) === w); if (r.length) return r;
      r = one !== w ? L.filter(p => c(p.name).includes(one)) : []; if (r.length) return r;
      r = L.filter(p => c(p.name).includes(w)); return r.length ? r : L.filter(p => c(p.name).length > 2 && w.includes(c(p.name)) && !/\d/.test(w.replace(c(p.name), ''))).slice(0, 1);
    }
    noPiece(s, name) { this.diag('error', s, 'There is no piece called "' + name + '" to seam.', 'Pieces: ' + this.pieces.map(p => p.name).join(', ')); }
    /** One whole edge to another. */
    sewPlain(s) {
      const A = this.findPiece(s.a.piece || ''), B = this.findPiece(s.b.piece || '');
      const miss = !A ? s.a.piece : !B ? s.b.piece : null;
      if (!A || !B) { this.noPiece(s, miss); return; }
      const fine = (p, e) => /left|right/.test(e) ? !p.shaped : e !== 'top' || !(this.parts(p) && this.parts(p).known);
      const across = x => x === 'top' || x === 'bottom', from = this.links.length;
      if ((!this.partial && fine(A, s.a.edge) && fine(B, s.b.edge) && across(s.a.edge) === across(s.b.edge)) || (A === B && s.a.edge === s.b.edge) || A.round || B.round) {
        const a = A.edges[s.a.edge], b = B.edges[s.b.edge];
        if (!a.length || !b.length) {
          const e = !a.length ? [A, s.a.edge] : [B, s.b.edge];
          if (!s.implied) this.diag('warning', s, e[0].name + ' has no ' + e[1] + ' edge to seam' + (e[0].round && /left|right/.test(e[1]) ? ' (it is knitted in the round).' : '.'));
          return;
        }
        if (A === B && s.a.edge === s.b.edge) { const n = a.length; for (let i = 0; i < n >> 1; i++) this.links.push(a[i], a[n - 1 - i]); return; }
        // Two pieces sewn top to top face each other, so the right of one meets the left of the other.
        const flip = s.a.edge === s.b.edge && across(s.a.edge), m = Math.max(a.length, b.length);
        for (let i = 0; i < m; i++) {
          const x = a[Math.floor((i + 0.5) * a.length / m)], j = Math.floor((i + 0.5) * b.length / m);
          const y = b[flip ? b.length - 1 - j : j];
          if (x !== y) this.links.push(x, y);
        }
        if (this.links.length > from) this.sewn.push({ kind: this.kindOf(A, s.a.edge, B, s.b.edge), a: A.index, b: B.index, ea: s.a.edge, eb: s.b.edge, from, to: this.links.length, whole: true });
        return;
      }
      this.sewRuns(Object.assign({}, s, { kind: 'edges', a: [s.a], b: [s.b], whole: true }));
    }
    kindOf(A, e, B, g) {
      if (/shoulder/.test(e + g)) return 'shoulder';
      const up = x => /^(?:left|right|armhole)/.test(x), top = x => /^(?:top|cap)/.test(x);
      if (up(e) && up(g)) return A === B ? 'tube' : 'side';
      if (up(e) !== up(g) && (top(e) || top(g))) return 'armhole';
      return top(e) && top(g) ? 'shoulder' : 'edge';
    }
    /** The items of one edge, anticlockwise. what: left, right, top, bottom, cap, neck, "left armhole", "right shoulder" ... */
    edgeItems(p, what, s, quiet) {
      const no = (text, hint) => { if (!quiet) this.diag('error', s, text, hint); return null; }, P = this.parts(p), w = 10 / this.gauge.sts;
      if (!P) return no(p.name + ' has no edges to sew.');
      const { O } = P, down = l => l.slice().reverse(), side = /^left/.test(what) ? 'left' : /^right/.test(what) ? 'right' : null, list = side && P[side], u = side === 'left' ? P.uL : P.uR;
      if (what === 'bottom') return O.bottom.slice().reverse().map((id, k) => ({ id, s: 'B', x: O.bottom.length - 1 - k, y: 0, len: w }));
      if (what === 'top') return P.top.length ? P.top : no(p.name + ' has no top edge to sew.');
      if (what === 'cap') return this.capOf(p);
      if (what === 'neck') return P.known ? P.neck : this.neckOf(p) || no('It is not clear where the neck of ' + p.name + ' is.', 'Count the stitches: ' + p.name + '.top middle 20 sts');
      if (what === 'armhole' || what === 'shoulder') {
        const e = this.wornSide(p); return e ? this.edgeItems(p, (e === 'left' ? 'right ' : 'left ') + what, s, quiet) : no('Which ' + what + ' of ' + p.name + ' is meant?', p.name + '.left ' + what + ' or ' + p.name + '.right ' + what + ', as seen from the right side.');
      }
      if (/shoulder$/.test(what)) { const h = this.shoulderOf(p, side); return h && h.length ? h : no('It is not clear how wide the shoulders of ' + p.name + ' are.', 'Count the stitches: ' + p.name + '.top first 14 sts'); }
      if (!list || !list.length) return no(p.name + ' has no ' + side + ' edge to seam' + (p.round ? ' (it is knitted in the round).' : '.'));
      const run = /armhole$/.test(what) ? (u >= 0 ? list.slice(u) : null) : list;
      if (!run) return no('No armhole is shaped on the ' + side + ' edge of ' + p.name + '.', 'Give the rows: ' + p.name + '.' + side + ' rows 61-100');
      return side === 'left' ? down(run) : run.slice();
    }
    /** The top of a sleeve with its shaped sides: from one underarm over the top to the other. */
    capOf(p) { const P = this.parts(p), { items, hi } = P.O, a = P.uR >= 0 ? P.right[P.uR].i : P.O.lo, b = P.uL >= 0 ? P.left[P.uL].i : hi; return p.round ? P.top : items.slice(a, b + 1); }
    /** Which side of the wearer a front that is only half a front covers. */
    wornSide(p) {
      if (this.worn.has(p)) return this.worn.get(p);
      const P = this.parts(p), n = p.name.toLowerCase(); let r = null;
      if (P && /front/.test(n) && !P.known) {
        const y = (l, u) => u < 0 ? 1e6 : l[u].y, a = y(P.right, P.uR), b = y(P.left, P.uL), step = (l, u) => u >= 0 && l[u].s === 'T';
        if (/\bleft\b/.test(n)) r = 'left'; else if (/\bright\b/.test(n)) r = 'right';
        if (Math.abs(a - b) >= 8 && (a < b ? step(P.right, P.uR) : step(P.left, P.uL)) && (!r || Math.min(a, b) < 1e6)) r = a < b ? 'left' : 'right';
      }
      this.worn.set(p, r); return r;
    }
    /** Shoulder stitches at one end of the top, anticlockwise. A plain top takes its shoulder width from the other half of the garment. */
    shoulderOf(p, side, count) {
      const P = this.parts(p); if (!P) return null;
      if (P.known && !count) return side === 'right' ? P.sR : P.sL;
      const half = this.wornSide(p); if (half) {                 // half a front: from the armhole to the neck
        const l = P.section.slice(), a = side === 'right'; if ((half === 'left') !== a) return null; if (!a) l.reverse();
        const at = l.findIndex(q => q.s === (a ? 'L' : 'R')), r = (at > 0 ? l.slice(0, at) : l).filter(q => q.s === 'T'); return a ? r : r.reverse();
      }
      const n = count || this.shoulderSts; if (!n || 2 * n > P.top.length) return null;
      return side === 'right' ? P.top.slice(0, n) : P.top.slice(-n);
    }
    neckOf(p) {
      const half = this.wornSide(p), P = this.parts(p); if (!P) return null;
      if (half) { const { items } = P.O, e = this.shoulderOf(p, half === 'left' ? 'right' : 'left'), u = half === 'left' ? P.uL : P.uR; if (!e || !e.length || u < 0) return null; return half === 'left' ? items.slice(e[e.length - 1].i + 1, P.left[u].i + 1) : items.slice(P.right[u].i, e[0].i); }
      let n = this.shoulderSts; if (!n) for (const q of this.pieces) if (q !== p && q !== this.P) { const S = this.parts(q); if (S && S.known && !/sleeve/i.test(q.name)) n = Math.max(n || 0, S.sR.length, S.sL.length); }
      return n && 2 * n < P.top.length ? P.top.slice(n, P.top.length - n) : null;
    }
    /** Cut "rows 61-100" or "first 14 sts" out of an edge. */
    cutPart(p, r, l, s) {
      const q = r.part, name = p.name + '.' + r.edge; if (!q) return l;
      const vertical = /^(?:left|right)$/.test(r.edge), bad = (text, hint) => { this.diag('error', s, text, hint); return null; };
      if (vertical !== (q.unit === 'rows')) return bad(vertical ? 'The ' + r.edge + ' edge of ' + p.name + ' is counted in rows, not in stitches.' : 'The ' + r.edge + ' edge of ' + p.name + ' is counted in stitches, not in rows.', vertical ? name + ' rows 1-60' : name + ' first 14 sts');
      let have = 0; if (vertical) for (const x of l) { if (x.s !== 'T') have = Math.max(have, x.y); } else have = l.length;
      let a = q.from, b = q.to; const say = vertical ? 'rows' : 'stitches';
      if (q.at) { const n = q.n; if (n > have) return bad(name + ' has only ' + have + ' ' + say + ', not ' + n + '.'); if (q.at === 'first') { a = 1; b = n; } else if (q.at === 'last') { a = have - n + 1; b = have; } else { a = Math.floor((have - n) / 2) + 1; b = a + n - 1; } }
      if (a > b) [a, b] = [b, a]; if (b === Infinity) b = vertical ? 1e9 : have;
      if (a > have + (vertical ? 1 : 0) || a < 1 && b < 1) return bad(name + ' has only ' + have + ' ' + say + ', so there are no ' + say + ' ' + a + '-' + (b > 1e8 ? 'end' : b) + '.', name + ' ' + (vertical ? 'rows' : 'sts') + ' 1-' + have);
      if (b < 1e9 && b > (vertical ? this.outline(p).tall + 1 : have)) this.diag('warning', s, name + ' has only ' + have + ' ' + say + ', so the seam ends there and not at ' + b + '.');
      if (!vertical) { const u = r.edge === 'bottom' ? l.slice().reverse() : l, c = u.slice(Math.max(0, a - 1), b); return r.edge === 'bottom' ? c.reverse() : c; }      // stitches count from the right, as on a chart
      return l.filter(x => x.y >= a && x.y <= b);
    }
    sewRuns(s) {
      const VERT = /^(?:left|right)$/, across = r => /^(?:top|cap)$/.test(r.edge);
      const load = runs => {
        const out = [];
        for (const r of runs) { const l = this.findPieces(r.piece || ''); if (!l.length) { this.noPiece(s, r.piece || ''); return null; } const exact = l.length === 1 ? l[0] : l.find(p => p.name.toLowerCase() === String(r.piece).toLowerCase()) || l[0]; if (l.length > 1 && !/s$/i.test(r.piece) && l[0].name.toLowerCase() !== String(r.piece).toLowerCase()) this.diag('warning', s, '"' + r.piece + '" could be ' + l.map(p => p.name).join(' or ') + '; ' + exact.name + ' is used.'); out.push({ p: exact, r }); }
        return out;
      };
      const A = load(s.a), B = A && load(s.b); if (!B) return;
      let sides = [A, B];
      for (const [x, y] of [[A, B], [B, A]]) {
        if (!x.length || !x.every(z => across(z.r)) || !y.every(z => /^(?:left|right)/.test(z.r.edge))) continue;
        for (const z of x) if (z.r.edge === 'top' && !z.r.part) z.r = Object.assign({}, z.r, { edge: 'cap' });               // the top of a sleeve goes into an armhole with its shaped sides
      }
      const list = z => { const l = this.edgeItems(z.p, z.r.edge, s); return l && this.cutPart(z.p, z.r, l, s); };
      for (const z of A.concat(B)) { z.l = list(z); if (!z.l) return; if (!z.l.length) { this.diag('error', s, 'There is nothing to sew at ' + z.p.name + '.' + z.r.edge + '.'); return; } }
      const size = l => l.reduce((t, q) => t + q.len, 0);
      // the tops of a front and a back meet at the shoulders only: the neck stays open
      if (s.whole && A[0].p !== B[0].p && A[0].r.edge === 'top' && B[0].r.edge === 'top') { const n = Math.max(0, ...[A, B].map(z => { const P = this.parts(z[0].p); return P.known ? Math.max(P.sR.length, P.sL.length) : 0; })); if (n) { this.shoulderSts = n; for (const [e, g] of [['right', 'left'], ['left', 'right']]) { const a = this.shoulderOf(A[0].p, e), b = this.shoulderOf(B[0].p, g); if (a && b) this.sewUp([{ p: A[0].p, r: { edge: e + ' shoulder' }, l: a }], [{ p: B[0].p, r: { edge: g + ' shoulder' }, l: b }], 'shoulder', s); } return; } }
      for (const [x, y] of [[A, B], [B, A]]) if (x.length === 1 && x[0].r.edge === 'cap') {
        // A whole side was named: only the armhole can be meant, unless the lengths really fit.
        const L = size(x[0].l), all = y.reduce((t, z) => t + size(z.l), 0);
        for (const z of y) if (VERT.test(z.r.edge) && !z.r.part && !(L > 0.7 * all && L < 1.4 * all)) { const P = this.parts(z.p), u = z.r.edge === 'left' ? P.uL : P.uR; if (u >= 0) z.l = this.edgeItems(z.p, z.r.edge + ' armhole', s); else if (y.length === 2) z.l = this.fromTop(z.p, z.r.edge, L / 2); }
      }
      const whole = !s.a.concat(s.b).some(r => r.part), kind = this.kindOf(A[0].p, A[0].r.edge, B[0].p, B[0].r.edge), same = kind === 'side' && A.length + B.length === 2 && A[0].r.edge === B[0].r.edge;
      if (same) this.diag('warning', s, 'Left and right are the edges you see with the right side of each piece facing you, so ' + A[0].p.name + '.' + A[0].r.edge + ' meets ' + B[0].p.name + '.' + (A[0].r.edge === 'left' ? 'right' : 'left') + ' in a garment.', 'seam: ' + A[0].p.name + '.left to ' + B[0].p.name + '.right');
      for (const x of [A, B]) if (kind === 'armhole' && x.length === 2 && x[0].p !== x[1].p && x[0].r.edge === x[1].r.edge && VERT.test(x[0].r.edge)) { this.diag('error', s, 'These two edges do not form one armhole: the ' + x[0].r.edge + ' edge of ' + x[0].p.name + ' lies next to the ' + (x[0].r.edge === 'left' ? 'right' : 'left') + ' edge of ' + x[1].p.name + '.', x[0].p.name + '.left + ' + x[1].p.name + '.right'); return; }
      if (whole && (kind === 'side' || kind === 'tube')) for (const z of A.concat(B)) z.l = this.untaken(z.p, z.r.edge, z.l);
      else if (!whole) for (const z of A.concat(B)) if (VERT.test(z.r.edge)) { const n = z.l.length, first = z.l.map(q => this.taken.get(q.id)).find(Boolean), free = z.l.filter(q => !this.taken.has(q.id)); if (free.length < n - 2 && first) { this.diag('warning', s, 'Part of ' + z.p.name + '.' + z.r.edge + ' is already sewn in line ' + first + ', so this seam covers the rest only.'); z.l = free; } }
      if (A.concat(B).some(z => !z.l.length)) { this.diag('warning', s, 'These edges are already sewn.'); return; }
      if (whole && kind === 'side' && VERT.test(A[0].r.edge) && VERT.test(B[0].r.edge)) { const z = A.concat(B).find(v => { const P = this.parts(v.p), u = v.r.edge === 'left' ? P.uL : P.uR; return u >= 0 && P[v.r.edge][u].s === 'T' && v.l.some(q => q.i === P[v.r.edge][u].i); }); if (z) this.diag('warning', s, 'This seam also closes the armhole of ' + z.p.name + '.', 'seam: sides of ' + A[0].p.name + ' to ' + B[0].p.name + ' stops at the underarm.'); }
      this.sewUp(A, B, kind, s, same);
      if (kind === 'tube') this.copies(A[0].p, 'own', q => { const C = { p: q, r: A[0].r }, D = { p: q, r: B[0].r }; C.l = list(C); D.l = list(D); if (C.l && D.l) { if (whole) { C.l = this.untaken(q, C.r.edge, C.l); D.l = this.untaken(q, D.r.edge, D.l); } this.sewUp([C], [D], kind, s); } });
    }
    /** "make 2": what is said of the first piece holds for its copies when they are never mentioned. */
    copies(p, how, fn) { (this.prog.pieces || []).forEach((x, i) => { const q = this.pieces[i]; if (x.copyOf === p.name && q && !this.named[how].has(q.name.toLowerCase())) fn(q); }); }
    untaken(p, side, l) {                                      // from the hem up to the first stitch that belongs to another seam
      const up = /^left/.test(side) ? l.slice().reverse() : l, k = up.findIndex(q => this.taken.has(q.id)), r = k < 0 ? up : up.slice(0, k);
      return /^left/.test(side) ? r.slice().reverse() : r;
    }
    /** The uppermost part of a straight side, `cm` long: the armhole of a drop shoulder. */
    fromTop(p, side, cm) { const l = this.parts(p)[side]; let k = l.length, t = 0; while (k > 0 && t < cm) t += l[--k].len; const r = l.slice(k); return side === 'left' ? r.reverse() : r; }
    /** Sew a run of edges to another. Both come anticlockwise; the second is walked the other way round. */
    sewUp(A, B, kind, s, same) {
      const end = (z, ccw, first) => { const e = z.r.edge; if (/^(?:top|cap|neck|bottom)/.test(e) || /shoulder/.test(e)) return e === 'bottom' ? 'low' : 'high'; return (/^right/.test(e) === ccw) === first ? 'low' : 'high'; };
      const fits = (l, ccw) => { let t = 0; for (let i = 0; i + 1 < l.length; i++) { const x = end(l[i], ccw, false); if (x === end(l[i + 1], ccw, true)) t += x === 'high' ? 2 : 1; } return t; };
      const ccw = fits(A, true) + fits(B, false) >= fits(A, false) + fits(B, true), flat = (l, way) => { const o = []; for (const z of l) for (const q of way ? z.l : z.l.slice().reverse()) o.push([q, z.p, z]); return o; };
      let a = flat(A, ccw), b = flat(B, same ? ccw : !ccw);
      const place = l => { let t = 0; const at = l.map(([q]) => { t += q.len; return t - q.len / 2; }); return { at, L: t }; }, pa = place(a), pb = place(b);
      const big = Math.max(pa.L, pb.L), small = Math.min(pa.L, pb.L); if (big > 1.5 * small && big - small > 3) this.diag('warning', s, 'These edges are of very different length: ' + pa.L.toFixed(0) + ' cm and ' + pb.L.toFixed(0) + ' cm. They are eased together.', kind === 'armhole' ? 'The sleeve cap and the armhole should be about equally long.' : null);
      const swap = b.length > a.length, x = swap ? b : a, y = swap ? a : b, px = swap ? pb : pa, py = swap ? pa : pb; let j = 0, open = null;
      for (let i = 0; i < x.length; i++) {
        const t = px.at[i] / px.L * py.L; while (j + 1 < y.length && Math.abs(py.at[j + 1] - t) <= Math.abs(py.at[j] - t)) j++;
        const u = swap ? y[j] : x[i], v = swap ? x[i] : y[j]; if (u[0].id === v[0].id) continue;
        if (!open || open.a !== u[1].index || open.b !== v[1].index) this.sewn.push(open = { kind, a: u[1].index, b: v[1].index, ea: u[2].r.edge, eb: v[2].r.edge, from: this.links.length, to: 0 });
        this.links.push(u[0].id, v[0].id); open.to = this.links.length; if (s.whole) open.whole = true;
      }
      for (const [q] of a.concat(b)) if (!this.taken.has(q.id)) this.taken.set(q.id, s.line);
    }
    /** Seams by name. */
    sewNamed(s) {
      const get = l => { if (!l) return null; const out = []; for (const n of l) { const r = this.findPieces(n); if (!r.length) { this.noPiece(s, n); return undefined; } for (const p of r) if (!out.includes(p)) out.push(p); } return out; };
      let A = get(s.a), B = get(s.b); if (A === undefined || B === undefined) return;
      const is = (p, re) => re.test(p.name.toLowerCase()), sleeve = p => is(p, /sleeve|\barm\b/), WHAT = { armhole: 'Sleeve into armhole of Front and Back', raglan: 'raglans of Sleeve to Front and Back', shoulders: 'shoulders of Front to Back', sides: 'sides of Front to Back' };
      const list = (A || []).concat(B || []), ask = text => this.diag('error', s, text, 'seam: ' + WHAT[s.kind]);
      if (s.kind === 'sides') {
        // one piece on its own closes into a tube
        const alone = (list.length === 1 && !(is(list[0], /front|back/) && this.pieces.some(q => is(q, is(list[0], /front/) ? /back/ : /front/)))) || (list.length && !B && list.every(p => sleeve(p) || this.pieces.filter(q => q.name === (this.prog.pieces[p.index] || {}).copyOf).length));
        if (alone || (!list.length && this.pieces.length === 1)) {
          const l = list.length ? list : this.pieces.slice(), done = p => { if (p.round) { this.diag('info', s, p.name + ' is knitted in the round, so it has no side seam.'); return; } this.tube(p, s); };
          for (const p of l) { done(p); if (l.length === 1) this.copies(p, 'own', done); } return;
        }
      }
      let body = list.filter(p => !sleeve(p)), arms = list.filter(sleeve);
      if ((s.kind === 'armhole' || s.kind === 'raglan') && !arms.length && A && B) { arms = A.length <= B.length ? A : B; body = arms === A ? B : A; }
      if (!body.length) body = this.pieces.filter(p => is(p, /front|back/) && !sleeve(p));
      let backs = body.filter(p => is(p, /back/) && !is(p, /front/)), fronts = body.filter(p => !backs.includes(p));
      if (!backs.length && body.length > 1) { backs = [body[body.length - 1]]; fronts = body.slice(0, -1); }
      if (backs.length !== 1 || !fronts.length || fronts.length > 2) { ask(body.length ? 'This seam needs a front (or two) and a back; found: ' + body.map(p => p.name).join(', ') + '.' : 'It is not clear which pieces are the front and the back.'); return; }
      const back = backs[0]; if (!this.parts(back) || !fronts.every(p => this.parts(p))) { ask('There is nothing to sew here yet.'); return; }
      // half fronts: which one is on the wearer's left?
      if (fronts.length === 2 && !fronts.every(p => this.wornSide(p)) || fronts.length === 2 && this.wornSide(fronts[0]) === this.wornSide(fronts[1])) { ask('It is not clear which of ' + fronts.map(p => p.name).join(' and ') + ' is the left front.'); return; }
      const half = fronts.length === 2 || (fronts.length === 1 && /\b(?:left|right)\b/.test(fronts[0].name.toLowerCase()) && this.wornSide(fronts[0])), front = w => half ? fronts.find(p => this.wornSide(p) === w) : fronts[0];
      const sides = (s.which ? [s.which] : ['left', 'right']).filter(front), F = w => w === 'left' ? 'right' : 'left', other = { left: 'right', right: 'left' };     // on the wearer's left lies the right edge of the front
      if (s.kind === 'shoulders') {
        const n = Math.max(0, ...fronts.concat(back).map(p => { const P = this.parts(p); return P.known ? Math.max(P.sR.length, P.sL.length) : half && fronts.includes(p) ? (this.shoulderOf(p, F(this.wornSide(p))) || []).length : 0; }));
        if (!n) { this.diag('error', s, 'It is not clear how wide the shoulders of ' + fronts[0].name + ' are, because no neck is shaped.', 'Count the stitches: seam: ' + fronts[0].name + '.top first 14 sts to ' + back.name + '.top last 14 sts'); return; }
        this.shoulderSts = n;
        for (const w of sides) { const f = front(w), a = this.shoulderOf(f, F(w)), b = this.shoulderOf(back, other[F(w)]); if (!a || !b || !a.length || !b.length) { ask('The shoulders of ' + f.name + ' and ' + back.name + ' do not match: they need ' + 2 * n + ' stitches and a neck.'); return; } this.sewUp([{ p: f, r: { edge: F(w) + ' shoulder' }, l: a }], [{ p: back, r: { edge: other[F(w)] + ' shoulder' }, l: b }], 'shoulder', s); }
        return;
      }
      if (s.kind === 'sides') {
        for (const w of sides) {
          const cut = (p, e) => { const P = this.parts(p), u = e === 'left' ? P.uL : P.uR, l = (u >= 0 ? P[e].slice(0, u) : P[e]).slice(); return this.untaken(p, e, e === 'left' ? l.reverse() : l); };
          const f = front(w), a = cut(f, F(w)), b = cut(back, other[F(w)]); if (!a.length || !b.length) { const p = a.length ? back : f; this.diag('error', s, p.name + ' has no side edge to sew' + (p.round ? ' (it is knitted in the round).' : '.')); continue; }
          this.sewUp([{ p: f, r: { edge: F(w) }, l: a }], [{ p: back, r: { edge: other[F(w)] }, l: b }], 'side', s);
        }
        return;
      }
      if (!arms.length) arms = this.pieces.filter(sleeve);
      if (!arms.length) { ask('It is not clear which piece is the sleeve.'); return; }
      if (arms.length === 1) this.copies(arms[0], 'with', q => { if (!arms.includes(q)) arms.push(q); });
      this.holes = this.holes || new Set();
      for (const p of arms) {
        const w = arms.length === 1 && s.which || ['left', 'right'].find(x => front(x) && !this.holes.has(back.index + x)); if (!w || this.holes.has(back.index + w)) { this.diag('error', s, (S0 => S0 && S0.top.some(q => this.taken.has(q.id)))(this.parts(p)) ? p.name + ' is already sewn in.' : 'There is no armhole left for ' + p.name + '.'); continue; }
        const f = front(w), e = F(w), g = other[e], S = this.parts(p); if (!S || !S.top.length) { this.diag('error', s, p.name + ' has no top edge to sew in.'); continue; }
        this.holes.add(back.index + w);
        const PF = this.parts(f), PB = this.parts(back), us = PF[e === 'left' ? 'uL' : 'uR'], ub = PB[g === 'left' ? 'uL' : 'uR'], cap = this.capOf(p), L = cap.reduce((t, q) => t + q.len, 0);
        if (!PF[e].length || !PB[g].length) { this.diag('error', s, (PF[e].length ? back : f).name + ' has no side edges for an armhole' + ((PF[e].length ? back : f).round ? ' (it is knitted in the round).' : '.')); continue; }
        const steep = (P, x) => P[x === 'left' ? 'slopeL' : 'slopeR'] > 0.12, raglan = s.kind === 'raglan' || (us >= 0 && ub >= 0 && steep(PF, e) && steep(PB, g) && S.uR >= 0 && S.uL >= 0 && steep(S, 'left') && steep(S, 'right') && !PF.known);
        const hole = (q, x, u) => u >= 0 ? this.edgeItems(q, x + ' armhole', s) : this.fromTop(q, x, L / 2), fl = hole(f, e, us), bl = hole(back, g, ub);
        if (raglan) {
          if (S.uR < 0 || S.uL < 0) { this.diag('error', s, 'The sides of ' + p.name + ' are not shaped, so it has no raglan edges.', 'seam: ' + p.name + ' into armhole of ' + f.name + ' and ' + back.name); continue; }
          // the sleeve lies between front and back: each of its slopes meets one of them
          const near = w === 'left' ? 'left' : 'right';
          for (const [q, x, l, y] of [[f, e, fl, near], [back, g, bl, other[near]]]) this.sewUp([{ p, r: { edge: y }, l: this.edgeItems(p, y + ' armhole', s) }], [{ p: q, r: { edge: x }, l }], 'raglan', s);
        } else this.sewUp([{ p, r: { edge: 'cap' }, l: cap }], w === 'right' ? [{ p: f, r: { edge: e }, l: fl }, { p: back, r: { edge: g }, l: bl }] : [{ p: back, r: { edge: g }, l: bl }, { p: f, r: { edge: e }, l: fl }], 'armhole', s);
      }
    }
    /** The two sides of one piece, up to where its cap begins. */
    tube(p, s) {
      const P = this.parts(p); if (!P || !P.right.length || !P.left.length) { this.diag('error', s, p.name + ' has no side edges to sew.'); return; }
      const a = this.untaken(p, 'left', (P.uL >= 0 ? P.left.slice(0, P.uL) : P.left).slice().reverse()), b = this.untaken(p, 'right', P.uR >= 0 ? P.right.slice(0, P.uR) : P.right);
      if (a.length && b.length) this.sewUp([{ p, r: { edge: 'left' }, l: a }], [{ p, r: { edge: 'right' }, l: b }], 'tube', s);
    }
    finish() {
      this.closeRow();
      const n = this.n, f = {}, P = this.prog;
      const at = this.snap.at; while (at.n <= 3 * this.rows.length) at.push(this.snap.ids.n);
      for (const k in this.f) f[k] = this.f[k].slice(0, k === 'parents' ? 5 * n : n);
      this.pieces.forEach((p, i) => { p.last = (i + 1 < this.pieces.length ? this.pieces[i + 1].first : n) - 1; });
      const pieces = this.pieces.map(p => {
        const round = p.roundSts * 2 > p.last - p.first + 1;
        p.edges = { left: p.left, right: p.right, top: this.topEdge(p), bottom: p.bottom.slice() };
        p.round = round;
        // edges that the row ends alone do not tell: work split in halves, steps at an armhole
        const O = round ? null : this.outline(p); p.shaped = !!O && !O.plain;
        if (O && p.reset) p.edges.top = this.parts(p).top.map(q => q.id);
        if (p.shaped) { const e = l => l.map(q => q.id); p.edges.right = e(O.items.slice(0, O.lo)); p.edges.left = e(O.items.slice(O.hi + 1)).reverse(); }
        return { name: p.name, first: p.first, last: p.last, round, live: loopsOf(p.needle).length, edges: p.edges };
      });
      this.sew();
      const yarns = P.yarns && P.yarns.length ? P.yarns : [{ id: 'A', name: 'Yarn A', color: '#b5342c' }];
      // yarn: Munden's relation for relaxed plain knitting, stitches per area = 21.6 / loop length squared
      const w = 10 / this.gauge.sts, h = 10 / this.gauge.rows, cm = new Float64Array(Math.max(1, yarns.length));
      const loop = Math.sqrt(21.6 * w * h);
      const len = t => t === T.CASTON ? 2.6 * w : t === T.BINDOFF ? 3 * w : t === T.YO ? 1.8 * w : t === T.BOBBLE ? 6 * loop : t === T.BRIOCHE ? 1.3 * loop : loop;
      const seen = new Int32Array(yarns.length).fill(-1);
      for (let i = 0; i < n; i++) {
        const y = f.yarn[i] < yarns.length ? f.yarn[i] : 0;
        cm[y] += len(f.type[i]);
        const p = seen[y]; if (p >= 0 && f.row[p] === f.row[i] && i - p > 1) cm[y] += (i - p - 1) * w;   // stranded float
        seen[y] = i;
      }
      let widthCm = 0, heightCm = 0, onNeedle = 0;
      this.pieces.forEach(p => { heightCm = Math.max(heightCm, Math.max(p.maxH, p.height) * h); });
      // One tube: how far it is around. A yoke counts from the round where its sleeves
      // leave, because the garment is as wide as its body. Beside flat pieces a tube
      // counts as it lies, folded in half.
      const tube = pieces.length === 1 && pieces[0].round;
      this.rows.forEach((r, i) => {
        const Q = this.pieces[r.piece], round = r.round || (pieces[r.piece].round && i === Q.castRow);
        if (i < Q.divide) return;
        widthCm = Math.max(widthCm, r.count * w * (tube || !round ? 1 : 0.5));
      });
      for (const p of this.pieces) onNeedle += loopsOf(p.needle).length;
      for (const x of this.holders.values()) onNeedle += x.ids.length;
      for (const [k, x] of this.holders) if (x.ids.length) this.diag('info', { line: x.line }, sts(x.ids.length) + (x.ids.length === 1 ? ' is' : ' are') + ' still on hold' + (k.startsWith('held') ? '' : ' ("' + k + '")') + ' at the end.');
      const r2 = v => Math.round(v * 100) / 100;
      return Object.assign({
        n, program: { title: P.title || '', gauge: this.gauge, yarns, needles: P.needles || '', notes: P.notes || '' }
      }, f, {
        links: Int32Array.from(this.links), sewn: this.sewn, rows: this.rows, pieces, ops: this.ops, needles: { ids: this.snap.ids.done(), at: at.done(), away: this.away.done() },
        diagnostics: this.diags.sort((a, b) => a.line - b.line || a.col - b.col),
        stats: {
          stitches: n, rows: this.rows.length, maxLive: this.maxLive, liveAtEnd: onNeedle, yarnMeters: Array.from(cm.subarray(0, yarns.length), v => r2(v / 100)),
          widthCm: r2(widthCm), heightCm: r2(heightCm), minutes: Math.round(n / 22 + this.rows.length * 0.15)
        }
      });
    }

    runAll() {
      const list = this.prog.pieces || [];
      for (const p of list) {
        if (this.full) break;
        this.startPiece(p.name, p.line);
        this.steps(p.steps);
        this.closeRow();
        this.P.endLine = this.line;
      }
      for (const p of this.pieces) {
        const left = loopsOf(p.needle).length;
        if (left && !this.full) this.diag('info', { line: p.endLine }, p.name + ' ends with ' + sts(left) + ' still on the needle.', 'Finish with "Bind off all sts."');
      }
    }
  }
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  const GOES_ON = /^(?:row|rows|do|shape|together|every|cycle|rejoin|only|icord|draw)$/;
  /**
   * The row that comes after a and b in a series: counts move on by the same
   * difference. With only b, the plain stitches between decreases go down by one.
   */
  function follow(a, b) {
    let ok = true;
    const flat = n => n.filter(x => x.t !== 'sm' && x.t !== 'color');
    const walk = (p, q) => {
      const P0 = p && flat(p), out = []; let k = 0;
      if (p && P0.length !== flat(q).length) { ok = false; return q; }
      const wide = !p ? Math.max(0, ...q.filter(x => x.t === 'st' && (x.s === 'k' || x.s === 'p') && !x.to).map(x => x.n)) : 0;
      for (const y of q) {
        const x = p && y.t !== 'sm' && y.t !== 'color' ? P0[k++] : null, z = Object.assign({}, y);
        if (x && (x.t !== y.t || x.s !== y.s)) { ok = false; return q; }
        if (y.t === 'st' && !y.to) {
          const step = x ? (x.to ? 0 : y.n - x.n) : (y.s === 'k' || y.s === 'p') && y.n === wide ? -1 : 0;
          z.n = y.n + step; if (z.n < 0) ok = false; if (z.n === 0) continue;
        } else if (y.body) z.body = walk(x ? x.body : null, y.body);
        out.push(z);
      }
      return out;
    };
    let body = walk(a && a.body, b.body);
    if (!ok && a) { ok = true; body = walk(null, b.body); }
    return ok && body.length ? Object.assign({}, b, { body, alt: null }) : null;
  }

  function simulate(program, opts) {
    const prog = program && typeof program === 'object' ? program : { pieces: [], yarns: [], seams: [], diagnostics: [] };
    const m = new Machine(prog, opts);
    try { m.runAll(); } catch (e) {
      m.diags.push({ level: 'error', line: m.line || 1, col: 1, len: 1, message: 'The machine could not go on from here (' + (e && e.message || e) + ').' });
      m.crash = e; m.r = null;
    }
    const sim = m.finish();
    if (m.crash && opts && opts.debug) throw m.crash;
    return sim;
  }

  /**
   * Loops on the needle just after stitch k was made, right edge to left as seen
   * from the right side (or once round, from where the row started).
   */
  function liveAt(sim, k) {
    if (!sim || !(k >= 0) || !sim.n) return new Int32Array(0);
    k = Math.min(Math.floor(k), sim.n - 1);
    const ri = sim.row[k], row = sim.rows[ri], by = sim.consumedBy, N = sim.needles;
    if (!row || !N) return new Int32Array(0);
    const at = N.at, ids = N.ids, part = j => ids.subarray(at[3 * ri + j], at[3 * ri + j + 1]);
    const behind = part(0), ahead = part(1), done = part(2), D = [], inD = new Set();
    let upTo = -1;
    for (let i = 0; i < done.length; i++) if (done[i] >= row.first && done[i] <= k) upTo = i;
    for (let i = 0; i <= upTo; i++) if (done[i] <= k) { D.push(done[i]); inD.add(done[i]); }
    // loops that went to a holder, or were dropped, earlier in this row
    const away = N.away; let lo = 0, hi = away.length >> 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (away[2 * m + 1] < row.first) lo = m + 1; else hi = m; }
    const gone = new Set();
    for (; 2 * lo < away.length && away[2 * lo + 1] <= k; lo++) gone.add(away[2 * lo]);
    for (let i = 0; i < ahead.length; i++) {
      const x = ahead[i];
      if (inD.has(x) || (by[x] >= 0 && by[x] <= k)) continue;
      if (gone.has(x)) continue;
      D.push(x);
    }
    const rs = sim.dir[k] <= 0;
    return Int32Array.from(rs ? Array.from(behind).concat(D) : D.reverse().concat(Array.from(behind)));
  }

  KNIT.simulate = simulate;
  KNIT.liveAt = liveAt;
  if (typeof module !== 'undefined' && module.exports) module.exports = KNIT;
})();
