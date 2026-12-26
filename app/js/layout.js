/*
 * Loopwise cloth: turns a stitch graph (Sim) into a believable garment.
 *
 * How it works
 *  1. TOPOLOGY  The stitches are cut into "chains": a chain is one course, i.e. a run of yarn-connected
 *     stitches that ends at a turn or when the yarn starts to climb on top of itself. A chain that
 *     climbs onto its own beginning is a round, so a hat, an i-cord and a sock foot are all recognised
 *     from the loops alone, whatever the rows are called.
 *  2. REST LENGTHS  Every course and wale gap gets its relaxed size from the gauge and the knit/purl
 *     texture around it (rib draws in, garter is short, slipped stitches tug ...).
 *  3. GROWTH  Chains are placed one after the other on top of their parents. Rounds become rings whose
 *     radius follows the live stitch count and whose axis follows the opening they grow from, so
 *     sleeves branch and heels turn. A little local relaxation follows each course.
 *  4. RELAXATION  Position based dynamics over the whole graph: course, wale, shear and bending
 *     constraints, preferred curvature and a whisper of inflation for tubes.
 *  5. RELIEF  Small out-of-plane offsets (rib, garter ridges, cable strands, curling edges) are added on
 *     output only, so that they can never destabilise the solver.
 *
 * Everything is deterministic. Units are centimetres, y is up, RS faces +z (flat) or outward (tubes).
 */
(function () {
  'use strict';
  const KNIT = globalThis.KNIT = globalThis.KNIT || {};

  const T = KNIT.T || { KNIT: 0, PURL: 1, CASTON: 2, YO: 3, DEC: 4, INC: 5, SLIP: 6, BINDOFF: 7, PICKUP: 8, BOBBLE: 9, WRAP: 10, KTBL: 11, BRIOCHE: 12 };
  const F = KNIT.F || { TURN: 1, EDGE_L: 2, EDGE_R: 4, ROUND_START: 8, PURLISH: 16, SLIPPED_OVER: 32, JOIN: 64, DRAWN: 128, TWISTED: 256, CUT: 512, PASSED: 1024 };
  const TAU = Math.PI * 2;
  const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
  const finitePos = (x, d) => Number.isFinite(+x) && +x > 0 ? +x : d;

  // Small vector helpers for the (cold) growth code. The solver itself works on flat arrays.
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const add = (a, b, k) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
  const len = a => Math.sqrt(dot(a, a));
  function unit(a, fallback) { const l = len(a); return l > 1e-9 && Number.isFinite(l) ? [a[0] / l, a[1] / l, a[2] / l] : (fallback || [0, 1, 0]).slice(); }
  /** Any unit vector orthogonal to a, preferring the given hint. */
  function orth(a, hint) {
    let v = add(hint, a, -dot(hint, a));
    if (len(v) < 1e-3) { const h2 = Math.abs(a[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]; v = add(h2, a, -dot(h2, a)); }
    return unit(v, [1, 0, 0]);
  }

  // Constraint kinds: BOTH pushes and pulls, PUSH only resists getting shorter, PULL only getting longer.
  const PUSH = 1, PULL = 2, BOTH = 3;

  // Knitting gives way when squeezed far more readily than when pulled.
  const SOFT = 0.3;

  class Cloth {
    constructor(sim, opts) {
      opts = opts || {};
      this.sim = sim;
      this.mode = opts.mode === 'hang' || opts.mode === 'stretch' ? opts.mode : 'relax';
      this.quality = clamp(opts.quality == null || !Number.isFinite(+opts.quality) ? 0.6 : +opts.quality, 0, 1);
      this.seed = (Number.isFinite(+opts.seed) ? Math.abs(+opts.seed) : 0) % 1000;
      this.orient = opts.orient || 'auto';
      const g = (sim.program && sim.program.gauge) || {};
      this.w = 10 / clamp(finitePos(g.sts, 20), 2, 120);
      this.h = 10 / clamp(finitePos(g.rows, 28), 2, 160);
      const n = this.n = Math.max(0, sim.n | 0);
      this.X = new Float64Array(3 * n);        // base surface positions
      this.N = new Float64Array(3 * n);        // unit normals, RS outward
      this.U = new Float64Array(3 * n);        // unit wale direction
      this.Q = new Float64Array(3 * n);        // unit direction toward the RS right
      this.pinned = null;                      // Uint8Array when hanging
      this.gravity = 0;
      this.flipped = false;
      if (n) { this._topology(); this._restLengths(); this._curvature(); this._constraints(); }
    }

    // ------------------------------------------------------------------ 1. topology

    /**
     * Direction of travel as seen from the right side. A cast-on edge has no right side of its own until it is
     * knitted, so it takes its direction from the order in which its loops are used (a round uses them first to last).
     */
    _directions() {
      const { sim, n } = this, d = this.dir = Int8Array.from({ length: n }, (_, i) => sim.dir[i] > 0 ? 1 : -1), used = sim.consumedBy;
      for (let i = 0; i < n;) {
        let e = i; const isEdge = q => sim.type[q] === T.CASTON && !(sim.parents[5 * q] >= 0);
        if (!isEdge(i)) { i++; continue; }
        while (e + 1 < n && isEdge(e + 1) && sim.row[e + 1] === sim.row[i] && sim.prev[e + 1] === e) e++;
        let vote = 0;
        if (i === 0 || sim.row[i - 1] !== sim.row[i]) for (let q = i; q < e; q++) { const a = used[q], b = used[q + 1]; if (a > q && b > q && a < n && b < n && a !== b && sim.row[a] === sim.row[b]) vote += (b > a ? 1 : -1) * (sim.dir[a] > 0 ? 1 : -1); }
        if (vote) for (let q = i; q <= e; q++) d[q] = vote > 0 ? 1 : -1;
        i = e + 1;
      }
      return d;
    }

    _topology() {
      const { sim, n } = this, flags = sim.flags, prev = sim.prev, row = sim.row, type = sim.type, dir = this._directions();
      const cp = this.cp = new Int32Array(n).fill(-1);          // neighbour made just before, same course
      const cn = this.cn = new Int32Array(n).fill(-1);          // neighbour made just after
      const par = this.par = new Int32Array(5 * n).fill(-1);    // real parents, cleaned
      const np = this.np = new Uint8Array(n);
      for (let i = 0; i < n; i++) for (let k = 0; k < 5; k++) {
        const p = sim.parents[5 * i + k];
        if (p >= 0 && p < i) { let dup = false; for (let q = 0; q < np[i]; q++) if (par[5 * i + q] === p) dup = true; if (!dup) par[5 * i + np[i]++] = p; }
      }
      // Chains. ids inside a chain are contiguous.
      const chains = this.chains = [], chainOf = this.chainOf = new Int32Array(n);
      const rows = sim.rows || [];
      let c = null;
      const open = i => { c = { a: i, b: i, dir: dir[i] > 0 ? 1 : -1, closed: false, id: chains.length }; chains.push(c); };
      for (let i = 0; i < n; i++) {
        let j = -1;
        if (i > 0 && !(flags[i] & F.TURN) && sim.piece[i] === sim.piece[i - 1]) {
          if (prev[i] === i - 1) j = i - 1;
          else if (prev[i] < 0 && type[i] !== T.CASTON) {
            // A fresh ball of yarn. It is still the next stitch of the same course if it sits beside the last one
            // (colour work) or starts the next round of the same tube (stripes).
            if (row[i] === row[i - 1] && this._adjacent(i - 1, i)) j = i - 1;
            else if (rows[row[i]] && rows[row[i]].round && rows[row[i - 1]] && rows[row[i - 1]].round && np[i] && par[5 * i] >= c.a && par[5 * i] - c.a <= 3) j = i - 1;
          } else if (prev[i] >= 0 && row[i] === row[i - 1]) j = i - 1;
        }
        if (j >= 0 && c && (dir[i] > 0 ? 1 : -1) !== c.dir) j = -1;
        let climbs = -1;                                         // does this stitch sit on its own chain?
        if (c) for (let k = 0; k < np[i]; k++) if (par[5 * i + k] >= c.a) { climbs = par[5 * i + k]; break; }
        if (!c || j < 0 || climbs >= 0) {
          const L = c ? c.b - c.a + 1 : 0;
          if (c && j >= 0 && climbs >= 0 && L >= 3 && climbs - c.a <= Math.max(2, 0.34 * L)) c.closed = true;
          else if (climbs >= 0) j = -1;                          // too narrow to be a tube: the yarn just runs back
          open(i);
        }
        if (j >= 0) { cp[i] = j; if (cn[j] < 0) cn[j] = i; }
        chainOf[i] = c.id; c.b = i;
      }
      // The last round of a tube has nothing on top to prove that it closes; it inherits that from the round below.
      for (let k = 1; k < chains.length; k++) {
        const C = chains[k], P = chains[k - 1];
        if (C.closed || !P.closed || cp[C.a] !== P.b || C.b - C.a < 2) continue;
        const p = this._lastParent(C.b);
        if (p >= P.b - Math.max(2, 0.12 * (P.b - P.a))) C.closed = true;
      }
      // Structural parents: ordered along the course, with cable crossings undone so that the surface stays a surface.
      const sp = this.sp = new Int32Array(par);
      const key = i => { const C = chains[chainOf[i]]; return C.dir < 0 ? i - C.a : C.b - i; };
      for (let i = 0; i < n; i++) if (np[i] > 1) {
        const a = []; for (let k = 0; k < np[i]; k++) a.push(par[5 * i + k]);
        if (a.every(p => chainOf[p] === chainOf[a[0]])) { a.sort((x, y) => dir[i] < 0 ? key(x) - key(y) : key(y) - key(x)); a.forEach((p, k) => { sp[5 * i + k] = p; }); }
      }
      this.cross = new Float32Array(n);                          // sideways travel of cable stitches, in stitches
      for (let i = 0; i < n;) {
        if (!sim.layer[i] || !np[i]) { i++; continue; }
        let e = i; while (e + 1 < n && sim.layer[e + 1] && np[e + 1] && cp[e + 1] === e && row[e + 1] === row[i]) e++;
        const list = []; for (let k = i; k <= e; k++) list.push(sp[5 * k]);
        const sorted = list.slice().sort((x, y) => dir[i] < 0 ? key(x) - key(y) : key(y) - key(x));
        if (list.every(p => chainOf[p] === chainOf[list[0]])) for (let k = i; k <= e; k++) { sp[5 * k] = sorted[k - i]; this.cross[k] = sorted.indexOf(list[k - i]) - (k - i); }
        i = e + 1;
      }
      // First structural child and number of children.
      const ch = this.ch = new Int32Array(n).fill(-1), ch2 = this.ch2 = new Int32Array(n).fill(-1);
      for (let i = 0; i < n; i++) for (let k = 0; k < np[i]; k++) { const p = sp[5 * i + k]; if (ch[p] < 0) ch[p] = i; ch2[p] = i; }
      // Lineage: the chain that most parents of a chain belong to.
      for (const C of chains) {
        const votes = new Map(); let total = 0;
        for (let i = C.a; i <= C.b; i++) for (let k = 0; k < np[i]; k++) { const q = chainOf[sp[5 * i + k]]; votes.set(q, (votes.get(q) || 0) + 1); total++; }
        C.par = -1; let best = 0; for (const [q, v] of votes) if (v > best || (v === best && q > C.par)) { best = v; C.par = q; }
        C.share = total ? best / total : 0; C.parents = total; C.votes = best;
        C.pick = type[C.a] === T.PICKUP && type[C.b] === T.PICKUP;
      }
      for (const C of chains) {
        const P = C.par >= 0 ? chains[C.par] : null;
        C.regular = !!(C.closed && P && P.closed && C.share > 0.999 && C.votes >= 0.85 * (P.b - P.a + 1) && !C.pick);
        // Slipped stitches and brioche reach a few rounds down, but it is still the same tube carrying on.
        const Q = C.id ? chains[C.id - 1] : null;
        if (!C.regular && C.closed && Q && Q.closed && cp[C.a] === Q.b && !C.pick && C.parents) {
          let ok = true, left = 0;
          for (let i = C.a; i <= C.b && ok; i++) for (let k = 0; k < np[i]; k++) { const D = chainOf[sp[5 * i + k]]; if (D < C.id - 5 || !chains[D].closed) ok = false; }
          for (let q = Q.a; q <= Q.b; q++) { const u = sim.consumedBy[q]; if (u < 0 || u >= n || chainOf[u] > C.id + 4) left++; }
          if (ok && left <= 0.12 * (Q.b - Q.a + 1)) { C.par = Q.id; C.regular = true; }
        }
      }
      // Short rows: a row that turns early leaves loops waiting; later rows pick them up again. The fabric in between
      // has more length than its surroundings and has to bulge: `wedge` is where that group of rows began.
      for (const C of chains) {
        C.wedge = -1; const P = C.par >= 0 ? chains[C.par] : null; if (!P || C.closed || C.pick || P.pick) continue;
        let waiting = 0; for (let q = P.a; q <= P.b; q++) if (sim.consumedBy[q] > C.b) waiting++;
        const w0 = P.wedge >= 0 && !P.closed ? P.wedge : -1;
        if (waiting && !P.closed) C.wedge = w0 >= 0 ? w0 : C.id;
        else if (w0 >= 0 && C.share < 0.999) C.wedge = w0;
      }
    }
    _lastParent(i) { for (let k = 0; k < 6 && i >= 0; k++, i--) if (this.np[i]) { let m = -1; for (let q = 0; q < this.np[i]; q++) m = Math.max(m, this.par[5 * i + q]); return m; } return -1; }
    /** Are two stitches side by side, judged by the loops below them? */
    _adjacent(a, b) {
      const { np, par, cp, cn } = this;
      if (!np[a] || !np[b]) return true;
      for (let k = 0; k < np[a]; k++) for (let q = 0; q < np[b]; q++) {
        const x = par[5 * a + k], y = par[5 * b + q]; let l = x, r = x;
        for (let s = 0; s < 7; s++) { if (l === y || r === y) return true; if (l >= 0) l = cp[l]; if (r >= 0) r = cn[r]; }
      }
      return false;
    }

    // ------------------------------------------------------------------ 2. rest lengths

    _restLengths() {
      const { sim, n, w, h, cp, cn, sp, np, ch } = this, face = sim.face, type = sim.type;
      const smooth = i => { const t = type[i]; return t !== T.CASTON && t !== T.BINDOFF && t !== T.YO && t !== T.WRAP; };
      // How steady is the knit/purl face up the wale (V) and along the course (H)? 0 = alternates, 1 = steady.
      const V = this.V = new Float32Array(n), H = this.H = new Float32Array(n);
      const walk = (i, next, k) => { let s = 0, t = 0; for (let q = next(i); k-- > 0 && q >= 0; q = next(q)) { if (!smooth(q)) continue; t++; if (face[q] === face[i]) s++; } return [s, t]; };
      const down = q => np[q] ? sp[5 * q] : -1, up = q => ch[q], left = q => cp[q], right = q => cn[q];
      for (let i = 0; i < n; i++) {
        const a = walk(i, down, 3), b = walk(i, up, 3), c = walk(i, left, 3), d = walk(i, right, 3);
        const vt = a[1] + b[1], ht = c[1] + d[1];
        V[i] = vt ? clamp(((a[0] + b[0]) / vt - 0.35) / 0.6, 0, 1) * Math.min(1, vt / 3) : 0;
        H[i] = ht ? clamp(((c[0] + d[0]) / ht - 0.35) / 0.6, 0, 1) : 0;
      }
      // Rib: where a knit wale meets a purl wale the fabric folds, and the wales next to the fold close up a little.
      const fold = this.fold = new Float32Array(n);             // strength of the fold between i and cp[i]
      for (let i = 0; i < n; i++) { const j = cp[i]; if (j >= 0 && smooth(i) && smooth(j) && face[i] !== face[j]) fold[i] = Math.min(V[i], V[j]); }
      this._slips(); const gap = this.gap, passed = this.passed;
      const rc = this.rc = new Float64Array(n), rc0 = this.rc0 = new Float64Array(n);
      const stretch = this.mode === 'stretch', hang = this.mode === 'hang';
      // On the blocking board most fabric gives sideways. A piece that fans out (a shawl) is pinned out evenly
      // instead, or its edge would be far too long to lie flat.
      const wide = new Map(), fan = p => {
        if (!wide.has(p)) {
          let first = null, most = null, k = 0, at = 0; for (const C of this.chains) if (sim.piece[C.a] === p && !C.closed) { const m = C.b - C.a; if (!first) first = m; if (most === null || m > most) { most = m; at = k; } k++; }
          wide.set(p, at > 8 && (most - first) / at * w / h > 1.1);
        }
        return wide.get(p);
      };
      const xc = new Float32Array(n);                            // texture factor of each course gap
      for (let i = 0; i < n; i++) {
        const j = cp[i]; xc[i] = 1; if (j < 0) continue;
        const near = Math.max(fold[j], cn[i] >= 0 ? fold[cn[i]] : 0);
        let f = (1 - 0.4 * fold[i]) * (1 - 0.16 * near * (1 - fold[i]));
        if (sim.layer[i] && sim.layer[j]) f *= 0.84;
        else if (this._cableNear(i) && this._cableNear(j)) f *= 0.92;
        const t = type[i], u = type[j];
        if (t === T.CASTON || u === T.CASTON) f *= 0.98;
        if (t === T.BINDOFF || u === T.BINDOFF) f *= 0.95;
        if (t === T.YO || u === T.YO) f *= 1.04;
        if (t === T.BRIOCHE || u === T.BRIOCHE) f *= clamp(1.22 - 0.4 * (w / h - 1.6), 1, 1.22);
        if (t === T.BOBBLE || u === T.BOBBLE) f *= 1.12;
        if (t === T.KTBL && u === T.KTBL) f *= 0.95;
        if (t === T.WRAP || u === T.WRAP) f *= 0.5;
        if ((sim.flags[i] & F.DRAWN) && (sim.flags[j] & F.DRAWN)) f *= 0.22;
        xc[i] = f;
      }
      // Cast-on and bind-off edges follow the texture of the course they belong to.
      for (let i = 0; i < n; i++) {
        const j = cp[i]; if (j < 0) continue;
        const a = type[i] === T.CASTON ? ch[i] : type[i] === T.BINDOFF && np[i] ? sp[5 * i] : -1, b = type[j] === T.CASTON ? ch[j] : type[j] === T.BINDOFF && np[j] ? sp[5 * j] : -1;
        if (a >= 0 && b >= 0) { const e = cp[a] === b ? a : cp[b] === a ? b : -1; if (e >= 0) xc[i] *= clamp(1.04 * xc[e], 0.5, 1); }
      }
      for (let i = 0; i < n; i++) {
        const j = cp[i]; if (j < 0) { rc[i] = rc0[i] = w; continue; }
        rc0[i] = w * xc[i] * gap[i];
        // On the blocking board ribs open almost to stockinette and everything gains width.
        rc[i] = stretch ? w * gap[i] * (sim.flags[i] & F.DRAWN ? xc[i] : (0.25 * xc[i] + 0.75 * Math.max(1, xc[i])) * (fan(sim.piece[i]) ? 1.08 : 1.2)) : hang ? rc0[i] * 0.965 : rc0[i];
      }
      // Wales. A pattern in garter stitch or brioche states its gauge over that fabric, which shows in the many rows
      // per stitch, so textures only shrink as far as their own natural proportions: garter rows are half a stitch tall.
      const garter = clamp(0.5 * w / h, 0.62, 1), seed = 1 - 0.4 * (1 - garter);
      const rw = this.rw = new Float64Array(5 * n), rw0 = this.rw0 = new Float64Array(5 * n), rh = this.rh = new Float64Array(n), ru = this.ru = new Float64Array(n), chainOf = this.chainOf;
      for (let i = 0; i < n; i++) {
        const mw = stretch ? (fan(sim.piece[i]) ? 1.08 : 0.94) : hang ? 1.03 : 1;
        rh[i] = ru[i] = h;
        const t = type[i], m = np[i];
        for (let k = 0; k < m; k++) {
          const p = sp[5 * i + k]; let f = 1;
          if (smooth(i) && smooth(p) && face[i] !== face[p]) f = seed + (garter - seed) * Math.min(H[i], H[p]);   // garter ridges, seed
          if (t === T.BINDOFF) f = 0.55; else if (t === T.WRAP) f = 0.35; else if (t === T.KTBL) f *= 1.02;
          const s = t === T.BRIOCHE ? clamp(sim.row[i] - sim.row[p], 1, 4) : 1 + Math.min(passed[p], 7);
          if (t === T.BRIOCHE) f = s; else if (s > 1) f = 1 + 0.62 * (s - 1);                                                           // a slipped loop reaches up, and tugs
          let off = 0;
          if (m > 1 && chainOf[sp[5 * i]] === chainOf[sp[5 * i + m - 1]]) off = (k - (m - 1) / 2) * w * (m > 2 ? 0.7 : 0.9);
          else if (ch[p] !== this.ch2[p]) off = w * 0.45;
          rh[i] = h * f / s; ru[i] = h * f; rw0[5 * i + k] = Math.hypot(h * f, off); rw[5 * i + k] = Math.hypot(h * f * mw, off);
        }
      }
      this._shapedEdges(); this._lace();
      // Course lengths, and the smooth target radius of every round.
      for (const C of this.chains) {
        let L = 0, hs = 0; for (let i = C.a; i <= C.b; i++) { if (i > C.a) L += rc[i]; hs += rh[i]; }
        C.n = C.b - C.a + 1;
        C.closeRest = C.n > 1 ? (sim.flags[C.a] & F.DRAWN ? 0.22 * w : L / (C.n - 1)) : w;
        C.L = L + (C.closed ? C.closeRest : 0); C.h = hs / C.n * (stretch ? (fan(sim.piece[C.a]) ? 1.08 : 0.94) : hang ? 1.03 : 1); C.R0 = C.L / TAU; C.R = C.R0;
      }
      const reg = this.chains.filter(C => C.regular);
      for (const C of reg) { const P = this.chains[C.par]; C.dR = (C.n - P.n) * 0.5 * (C.L / C.n + P.L / P.n) / TAU; P.next = C; }
      for (let it = 0; it < 60; it++) for (let k = 0; k < reg.length; k++) {
        const C = reg[it & 1 ? reg.length - 1 - k : k], P = this.chains[C.par], q = C.next;
        // Radius wants its own stitch count, but may only drift gently where just the texture changes.
        let s = 0.06 * C.R0 + (P.R + C.dR), t = 1.06; if (q && q.regular) { s += q.R - q.dR; t++; }
        C.R = s / t;
        if (!P.regular) { const u = P.next === C ? (0.06 * P.R0 + C.R - C.dR) / 1.06 : P.R; if (P.closed) P.R = Math.max(u, 0.2 * P.R0); }
      }
      for (const C of reg) C.R = clamp(C.R, 0.5 * C.R0, 1.8 * C.R0 + w * 0.3);
    }
    /**
     * Increases or decreases worked a few stitches in from the edge of a flat piece make the edge run diagonally,
     * while the rows in between stay straight. The few wales outside them therefore have further to go per row.
     */
    _shapedEdges() {
      const { sim, chains, np, sp, rw, rw0, rh, w } = this, type = sim.type, EDGE = 5;
      const flat = chains.filter(C => !C.closed && C.par >= 0 && !C.pick && C.b - C.a >= 11);
      for (const C of flat) C.edge = [0, 1].map(e => {
        let net = 0, out = 0;
        for (let k = 0; k < EDGE; k++) {
          const i = e ? C.b - k : C.a + k, t = type[i]; let g = 0;
          if (t === T.YO || t === T.INC && (!np[i] || (this.cp[i] >= 0 && np[this.cp[i]] && sp[5 * this.cp[i]] === sp[5 * i]))) g = 1; else if (np[i] > 1 && t !== T.BINDOFF) g = 1 - np[i];
          if (g) { net += g; if (!out) out = k; }
        }
        return [net, out];
      });
      for (const C of flat) for (const e of [0, 1]) {
        // The shaping usually sits on every second row, and the needle comes back the other way.
        let net = 0, out = 0, t = 0;
        for (const D of [chains[C.par], C, chains[C.id + 1], chains[C.id + 2]]) if (D && D.edge) { const [a, b] = D.edge[this._sameWay(C, D) ? e : 1 - e]; net += a; if (a) out = Math.max(out, b); t++; }
        const slope = Math.abs(net / Math.max(t, 1)) * w; if (!slope || !out) continue;
        for (let k = 0; k < out; k++) { const i = e ? C.b - k : C.a + k; for (let q = 0; q < np[i]; q++) { const f = Math.hypot(1, 0.9 * slope / rh[i]); rw[5 * i + q] *= f; rw0[5 * i + q] *= f; } }
      }
    }
    /**
     * Lace courses that pile up decreases in one place and yarn overs in another push the wales sideways within a
     * single row. Those wales get part of the extra length they travel; the rest shows as scallops.
     */
    _lace() {
      const { sim, chains, np, sp, rc, rw, rw0, ru, chainOf } = this, type = sim.type;
      for (const C of chains) {
        let dec = 0, inc = 0;
        for (let i = C.a; i <= C.b; i++) { if (type[i] === T.YO || (type[i] === T.INC && !np[i])) inc++; else if (np[i] > 1 && type[i] === T.DEC) dec += np[i] - 1; }
        C.lace = dec >= 2 && inc >= 2 && Math.abs(inc - dec) <= 0.2 * (inc + dec) && C.par >= 0; if (!C.lace) continue;
        const P = chains[C.par], s = C.dir === P.dir ? 1 : -1, at = new Map(); let u = 0;
        for (let q = s > 0 ? P.a : P.b; q >= P.a && q <= P.b; q += s) { at.set(q, u); u += rc[s > 0 ? q + 1 : q] || this.w; }
        const off = []; let v = 0, mean = 0;
        for (let i = C.a; i <= C.b; i++) { if (i > C.a) v += rc[i]; if (np[i] && chainOf[sp[5 * i]] === C.par) { const d = v - (at.get(sp[5 * i]) + (at.has(sp[5 * i + np[i] - 1]) ? at.get(sp[5 * i + np[i] - 1]) : at.get(sp[5 * i]))) / 2; off.push([i, d]); mean += d; } }
        if (!off.length) continue; mean /= off.length;
        for (const [i, d] of off) { const f = Math.hypot(1, 0.5 * (d - mean) / ru[i]); for (let k = 0; k < np[i]; k++) { rw[5 * i + k] *= f; rw0[5 * i + k] *= f; } }
      }
    }
    _sameWay(C, D) { return C.dir === D.dir; }

    /**
     * Replay the needle as a linked list of loops from right to left to find out which loops each course passes
     * without working them. Gives `gap` (stitch widths spanned by the yarn between cp[i] and i) and `passed`
     * (how many courses went by a loop before it was finally worked).
     */
    _slips() {
      const { sim, n, np, sp, cp, dir } = this, used = sim.consumedBy, row = sim.row;
      const L = new Int32Array(n).fill(-1), R = new Int32Array(n).fill(-1), on = new Uint8Array(n);      // left and right neighbour on the needle
      const gap = this.gap = new Float32Array(n).fill(1), passed = this.passed = new Uint8Array(n);
      const drop = q => { const a = R[q], b = L[q]; if (a >= 0) L[a] = b; if (b >= 0) R[b] = a; on[q] = 0; };
      const waits = (q, i) => used[q] > i && used[q] < n && row[used[q]] - row[i] <= 8;                  // not put on a holder
      for (let i = 0; i < n; i++) {
        let seat = -1; for (let k = 0; k < np[i]; k++) if (on[sp[5 * i + k]]) { seat = sp[5 * i + k]; break; }
        if (seat >= 0) { const a = R[seat], b = L[seat]; R[i] = a; L[i] = b; if (a >= 0) L[a] = i; if (b >= 0) R[b] = i; on[seat] = 0; on[i] = 1; }
        else {
          const j = cp[i]; on[i] = 1;
          if (j >= 0 && on[j]) { if (dir[i] < 0) { const b = L[j]; L[j] = i; R[i] = j; L[i] = b; if (b >= 0) R[b] = i; } else { const a = R[j]; R[j] = i; L[i] = j; R[i] = a; if (a >= 0) L[a] = i; } }
        }
        for (let k = 0; k < np[i]; k++) if (on[sp[5 * i + k]]) drop(sp[5 * i + k]);
        const j = cp[i], ahead = dir[i] < 0 ? L : R;
        if (j >= 0) {
          let q = ahead[j], count = 0, ok = true; while (q >= 0 && q !== i && count < 7) { if (!waits(q, i)) ok = false; q = ahead[q]; count++; }
          if (count && q === i && ok && count < 7) for (q = ahead[j]; q !== i; q = ahead[q]) {
            if (passed[q] < 9) passed[q]++;
            if (used[q] !== used[j] && used[q] !== used[i]) gap[i]++;                                     // a brioche yarn over shares the column of its slipped loop
          }
        } else {                                                                                          // slipped selvedge: the row starts past the loop made last
          const q = sim.prev[i]; if (q >= 0 && q < n && on[q] && ahead[q] === i && waits(q, i)) passed[q]++;
        }
      }
    }
    _cableNear(i) {
      const { np, sp, ch } = this, layer = this.sim.layer; let a = i, b = i;
      for (let k = 0; k < 4; k++) { if (a >= 0 && layer[a]) return true; if (b >= 0 && layer[b]) return true; a = a >= 0 && np[a] ? sp[5 * a] : -1; b = b >= 0 ? ch[b] : -1; }
      return false;
    }

    // ------------------------------------------------------------------ preferred curvature

    /** Decide which courses want to curl into a circle: rounds, flat pieces sewn or joined into tubes. */
    _curvature() {
      const { sim, chains, n } = this;
      for (const C of chains) { C.theta = 0; C.kw = 0; C.k = 0; }
      // Flat rows that are later joined into a round curl up to meet.
      for (let k = chains.length - 1; k >= 0; k--) {
        const C = chains[k]; if (C.par < 0 || C.pick) continue;
        const P = chains[C.par]; if (P.closed || P.theta) continue;
        if (C.closed && C.share > 0.7) P.theta = TAU * clamp(P.L / C.L, 0.3, 1);
        else if (!C.closed && C.theta && C.share > 0.7) P.theta = clamp(C.theta * P.L / Math.max(C.L, 1e-6), 0, TAU);
      }
      // Seams that close a ring of pieces side to side (front + back, or a sleeve onto itself).
      const pieces = sim.pieces || [], links = sim.links || [], side = new Uint8Array(n), LEFT = 1, RIGHT = 2, TOP = 4, BOT = 8;
      this.seamSide = side; const made = this.garment = this._garment();
      pieces.forEach(p => { const e = p.edges || {}; for (const [ids, bit] of [[e.left, LEFT], [e.right, RIGHT], [e.top, TOP], [e.bottom, BOT]]) for (const i of ids || []) if (i >= 0 && i < n) side[i] |= bit; });
      const leftTo = new Map(), foldTo = new Map(), tally = new Map(), ends = new Map();
      for (let k = 0; k + 1 < links.length; k += 2) {
        const a = links[k], b = links[k + 1]; if (!(a >= 0 && b >= 0 && a < n && b < n)) continue;
        const pa = sim.piece[a], pb = sim.piece[b], put = (key) => tally.set(key, (tally.get(key) || 0) + 1);
        if (side[a] & LEFT && side[b] & RIGHT) put(pa + '>' + pb); if (side[b] & LEFT && side[a] & RIGHT) put(pb + '>' + pa);
        if (pa !== pb && ((side[a] & TOP && side[b] & TOP) || (side[a] & BOT && side[b] & BOT)) && !(side[a] & 3 && side[b] & 3)) { ends.set(pa, (ends.get(pa) || 0) + 1); ends.set(pb, (ends.get(pb) || 0) + 1); }
        if (pa === pb && ((side[a] & TOP && side[b] & BOT) || (side[b] & TOP && side[a] & BOT))) foldTo.set(pa, (foldTo.get(pa) || 0) + 1);
      }
      for (const [k, v] of tally) if (v >= 4) { const [a, b] = k.split('>').map(Number); if (!leftTo.has(a) || leftTo.get(a)[1] < v) leftTo.set(a, [b, v]); }
      const width = p => { let m = 0; for (const C of chains) if (sim.piece[C.a] === p && !C.closed && !C.pick) m = Math.max(m, C.L); return m; };
      this.pieceRing = new Map(); this.puffy = new Set();
      for (const p of leftTo.keys()) {
        if (this.pieceRing.has(p) || (made && made.all.has(p))) continue;
        const ring = [p]; let q = leftTo.get(p)[0], ok = q === p;
        while (!ok && leftTo.has(q) && !ring.includes(q)) { ring.push(q); q = leftTo.get(q)[0]; ok = q === p; }
        if (!ok) continue;
        // Two panels also sewn along the top or bottom (cushion, simple jumper) lie on each other and puff up instead.
        if (ring.length === 2 && ring.some(r => (ends.get(r) || 0) >= 4)) { ring.forEach(r => this.puffy.add(r)); continue; }
        const W = ring.reduce((s, r) => s + width(r), 0); if (!(W > 0)) continue;
        ring.forEach((r, i) => this.pieceRing.set(r, { k: TAU / W, id: p, order: i }));
      }
      for (const [p, v] of foldTo) if (v >= 4 && !this.pieceRing.has(p) && !(made && made.all.has(p))) {
        let H = 0; for (const C of chains) if (sim.piece[C.a] === p && !C.closed) H += C.par >= 0 ? C.h : 0;
        if (H > 0) for (const C of chains) if (sim.piece[C.a] === p && !C.closed) C.kw = TAU / H;
      }
      for (const C of chains) {
        if (C.closed) { C.k = 1 / Math.max(C.R, 0.25 * this.w); continue; }
        const P = C.par >= 0 ? chains[C.par] : null, ring = this.pieceRing.get(sim.piece[C.a]);
        if (C.theta) C.k = C.theta / Math.max(C.L, 1e-6);
        else if (ring && !C.pick) C.k = ring.k;
        else if (P && !C.pick && !C.kw) C.k = P.k;
      }
    }

    // ------------------------------------------------------------------ constraints

    /** Constraints are stored in order of their newest stitch, so "the last k stitches" is always one slice. */
    _constraints() {
      const { sim, n, w, cp, sp, np, rc, rc0, rw, rw0, rh, chains, chainOf } = this;
      const A = [], B = [], R = [], R0 = [], K = [], M = [], S = [];
      const put = (a, b, r, k, m, s, r0) => { if (a === b || a < 0 || b < 0 || !(r > 0)) return; A.push(a); B.push(b); R.push(r); R0.push(r0 || r); K.push(k); M.push(m); S.push(s ? 1 : 0); };
      const start = this.cs = new Int32Array(n + 1);
      const chord = (s, k) => k > 0 ? 2 / k * Math.sin(Math.min(k * s / 2, Math.PI / 2)) : s;
      for (let i = 0; i < n; i++) {
        start[i] = A.length;
        const C = chains[chainOf[i]], j = cp[i], prev = sim.prev[i];
        if (j >= 0) put(i, j, rc[i], 0.9, BOTH, true, rc0[i]);
        else if (prev >= 0 && prev < i && !(np[i] && sp[5 * i] === prev)) put(i, prev, w * 1.6 + rh[i], 0.5, PULL);        // selvedge loop around a turn
        for (let k = 0; k < np[i]; k++) put(i, sp[5 * i + k], rw[5 * i + k], 0.9, BOTH, true, rw0[5 * i + k]);
        if (this.cross[i]) put(i, this.par[5 * i], Math.hypot(this.cross[i] * rc[i] * 0.6, rh[i]), 0.06, PULL);                 // the crossing strands pull the cable in
        if (j >= 0 && chainOf[j] === chainOf[i]) {                                                                         // shear
          const a = np[j] ? sp[5 * j + np[j] - 1] : -1, b = np[i] ? sp[5 * i] : -1;
          if (a >= 0 && b >= 0) { if (a !== b && (cp[a] === b || cp[b] === a) && this.gap[i] === 1) { const r = Math.hypot(rc[i], rh[i]); put(i, a, r, 0.2, BOTH); put(j, b, r, 0.2, BOTH); } }
          else if (a >= 0) put(i, a, Math.hypot(0.55 * w, rh[i]), 0.16, BOTH);
          else if (b >= 0) put(j, b, Math.hypot(0.55 * w, rh[i]), 0.16, BOTH);
        }
        const jj = j >= 0 ? cp[j] : -1;                                                                                    // keep courses and wales from folding on themselves
        if (jj >= 0 && C.n > 4) put(i, jj, 0.93 * chord(rc[i] + rc[j], C.k), 0.2, PUSH);
        const p = np[i] ? sp[5 * i + (np[i] >> 1)] : -1, g = p >= 0 && np[p] ? sp[5 * p + (np[p] >> 1)] : -1;
        if (g >= 0) put(i, g, 0.86 * (rh[i] + rh[p]), 0.2, PUSH);
        if (i === C.b && C.closed) {
          if (this.cn[i] < 0 || chainOf[this.cn[i]] === C.id) {                                                            // last round: meet its own start, a step lower
            const drawn = sim.flags[i] & F.DRAWN; put(i, C.a, drawn ? C.closeRest : Math.hypot(C.closeRest, C.h * 0.8), drawn ? 0.9 : 0.5, BOTH);
          }
          if (sim.flags[i] & F.DRAWN) for (let q = C.a; q < C.a + (C.n >> 1); q++) put(q + (C.n - (C.n >> 1)), q, Math.max(0.3 * w, C.L / Math.PI), 0.7, PULL);
        }
      }
      start[n] = A.length;
      this.links0 = A.length;
      const links = sim.links || [];
      for (let k = 0; k + 1 < links.length; k += 2) { const a = links[k], b = links[k + 1]; if (a >= 0 && b >= 0 && a < n && b < n) put(a, b, 0.35 * w, 0.6, PULL); }
      this.ca = Int32Array.from(A); this.cb = Int32Array.from(B); this.cr = Float64Array.from(R); this.cr0 = Float64Array.from(R0);
      this.ck = Float64Array.from(K); this.cm = Uint8Array.from(M); this.cstruct = Uint8Array.from(S);
      // Per stitch curvature targets: sag of a circle between two neighbours.
      const sagC = this.sagC = new Float64Array(n), sagW = this.sagW = new Float64Array(n), press = this.press = new Float64Array(n);
      for (const C of chains) for (let i = C.a; i <= C.b; i++) {
        const k = Math.min(C.k, 2 / w), s = i + 1 <= C.b ? rc[i + 1] : C.closeRest;
        sagC[i] = k > 0 ? (1 - Math.cos(Math.min(k * s, Math.PI))) / k : 0;
        press[i] = 0.012 * w * w * Math.min(C.k, 0.8 / w) + (C.wedge >= 0 ? 0.012 * w : 0) + (this.puffy.has(sim.piece[C.a]) ? 0.0035 * w : 0);
      }
    }

    // ------------------------------------------------------------------ solver

    /** One pass over constraints [c0,c1). Stitches below `fixed` do not move. */
    _project(c0, c1, fixed, reverse) {
      const soft = SOFT, { X, ca, cb, cr, ck, cm, pinned } = this;
      const step = reverse ? -1 : 1, end = reverse ? c0 - 1 : c1;
      for (let c = reverse ? c1 - 1 : c0; c !== end; c += step) {
        const i = ca[c], j = cb[c], a = 3 * i, b = 3 * j;
        const dx = X[b] - X[a], dy = X[b + 1] - X[a + 1], dz = X[b + 2] - X[a + 2];
        const l = Math.sqrt(dx * dx + dy * dy + dz * dz), r = cr[c], e = l - r;
        if (e > 0 ? !(cm[c] & PULL) : !(cm[c] & PUSH)) continue;
        if (l < 1e-9) continue;
        let wa = i < fixed ? 0 : 1, wb = j < fixed ? 0 : 1;
        if (pinned) { if (pinned[i]) wa = 0; if (pinned[j]) wb = 0; }
        if (wa + wb === 0) continue;
        const s = (e < 0 ? soft : 1) * ck[c] * e / (l * (wa + wb)), sa = s * wa, sb = s * wb;
        X[a] += dx * sa; X[a + 1] += dy * sa; X[a + 2] += dz * sa;
        X[b] -= dx * sb; X[b + 1] -= dy * sb; X[b + 2] -= dz * sb;
      }
    }

    /** Sew: draw linked stitches together at a gentle, limited pace, so that a seam that starts wide open never yanks. */
    _sew(lim) {
      const { X, ca, cb, cr, pinned, links0 } = this, pace = 0.25 * this.w;
      for (let c = links0; c < ca.length; c++) {
        const i = ca[c], j = cb[c], a = 3 * i, b = 3 * j, dx = X[b] - X[a], dy = X[b + 1] - X[a + 1], dz = X[b + 2] - X[a + 2]; if (i >= lim || j >= lim) continue;
        const l = Math.sqrt(dx * dx + dy * dy + dz * dz), e = l - cr[c]; if (!(e > 0)) continue;
        const s = Math.min(0.3 * e, pace) / l, sa = pinned && pinned[i] ? 0 : s, sb = pinned && pinned[j] ? 0 : s;
        X[a] += dx * sa; X[a + 1] += dy * sa; X[a + 2] += dz * sa; X[b] -= dx * sb; X[b + 1] -= dy * sb; X[b + 2] -= dz * sb;
      }
    }

    /** Bending toward the preferred curvature, inflation and gravity for stitches [i0,i1). */
    _bend(i0, i1, k, puff) {
      const { X, N, cp, cn, sp, np, ch, sagC, sagW, press, w, pinned, gravity } = this, lim = 0.4 * w;
      const nudge = (i, d, n3) => { if (i < i0 || (pinned && pinned[i])) return; const a = 3 * i; X[a] += N[n3] * d; X[a + 1] += N[n3 + 1] * d; X[a + 2] += N[n3 + 2] * d; };
      for (let i = i0; i < i1; i++) {
        const a = 3 * i, nx = N[a], ny = N[a + 1], nz = N[a + 2];
        const p = cp[i], q = cn[i];
        if (p >= 0 && q >= 0 && q < i1) {
          let d = ((X[3 * p] + X[3 * q]) * 0.5 - X[a]) * nx + ((X[3 * p + 1] + X[3 * q + 1]) * 0.5 - X[a + 1]) * ny + ((X[3 * p + 2] + X[3 * q + 2]) * 0.5 - X[a + 2]) * nz;
          d = clamp((d + sagC[i]) * k, -lim, lim);
          nudge(i, d * 0.5, a); nudge(p, -d * 0.25, a); nudge(q, -d * 0.25, a);
        }
        const u = np[i] ? sp[5 * i] : -1, v = ch[i];
        if (u >= 0 && v >= 0 && v < i1) {
          let d = ((X[3 * u] + X[3 * v]) * 0.5 - X[a]) * nx + ((X[3 * u + 1] + X[3 * v + 1]) * 0.5 - X[a + 1]) * ny + ((X[3 * u + 2] + X[3 * v + 2]) * 0.5 - X[a + 2]) * nz;
          d = clamp((d + sagW[i]) * k, -lim, lim);
          nudge(i, d * 0.5, a); nudge(u, -d * 0.25, a); nudge(v, -d * 0.25, a);
        }
        if (puff && press[i]) nudge(i, press[i] * puff, a);
        if (gravity && !(pinned && pinned[i])) X[a + 1] -= gravity;
      }
    }

    /** Keep every stitch the right way up: a stitch that slides over its neighbour or its parent is pushed back. */
    _untangle(i0, i1) {
      const { X, N, cp, sp, np, w, pinned } = this, dir = this.dir, want = 0.3 * w * this.h;
      for (let i = i0; i < i1; i++) {
        const j = cp[i]; if (j < i0 || !np[i]) continue;
        const p = sp[5 * i + (np[i] >> 1)], a = 3 * i, b = 3 * j, c = 3 * p, s = dir[i] > 0 ? -1 : 1, nx = N[a], ny = N[a + 1], nz = N[a + 2];
        const rx = (X[b] - X[a]) * s, ry = (X[b + 1] - X[a + 1]) * s, rz = (X[b + 2] - X[a + 2]) * s, ux = X[a] - X[c], uy = X[a + 1] - X[c + 1], uz = X[a + 2] - X[c + 2];
        const area = nx * (ry * uz - rz * uy) + ny * (rz * ux - rx * uz) + nz * (rx * uy - ry * ux);
        if (area >= want || (pinned && (pinned[i] || pinned[j] || pinned[p]))) continue;
        // Gradients of the signed area with respect to the course and the wale vector.
        const gx = uy * nz - uz * ny, gy = uz * nx - ux * nz, gz = ux * ny - uy * nx, hx = ny * rz - nz * ry, hy = nz * rx - nx * rz, hz = nx * ry - ny * rx;
        const l = Math.min(0.8 * (want - area) / (gx * gx + gy * gy + gz * gz + hx * hx + hy * hy + hz * hz + 1e-9), 0.6);
        X[b] += gx * l * s; X[b + 1] += gy * l * s; X[b + 2] += gz * l * s;
        X[a] += (hx - gx * s) * l; X[a + 1] += (hy - gy * s) * l; X[a + 2] += (hz - gz * s) * l;
        if (p >= i0) { X[c] -= hx * l; X[c + 1] -= hy * l; X[c + 2] -= hz * l; }
      }
    }

    /** Recompute normal, wale and course directions for stitches [i0,i1) from the current positions. */
    _frames(i0, i1, X) {
      X = X || this.X;
      const { N, U, Q, cp, cn, sp, np, ch, ch2 } = this, dir = this.dir;
      for (let i = i0; i < i1; i++) {
        const a = 3 * i, s = dir[i] > 0 ? -1 : 1;
        const p = cp[i] >= 0 ? cp[i] : i, q = cn[i] >= 0 && cn[i] < i1 ? cn[i] : i;
        let rx = (X[3 * p] - X[3 * q]) * s, ry = (X[3 * p + 1] - X[3 * q + 1]) * s, rz = (X[3 * p + 2] - X[3 * q + 2]) * s;
        let dx = X[a], dy = X[a + 1], dz = X[a + 2], ux = dx, uy = dy, uz = dz;
        if (np[i]) { const f = 3 * sp[5 * i], g = 3 * sp[5 * i + np[i] - 1]; dx = (X[f] + X[g]) * 0.5; dy = (X[f + 1] + X[g + 1]) * 0.5; dz = (X[f + 2] + X[g + 2]) * 0.5; }
        if (ch[i] >= 0 && ch[i] < i1) { const f = 3 * ch[i], g = ch2[i] < i1 ? 3 * ch2[i] : f; ux = (X[f] + X[g]) * 0.5; uy = (X[f + 1] + X[g + 1]) * 0.5; uz = (X[f + 2] + X[g + 2]) * 0.5; }
        ux -= dx; uy -= dy; uz -= dz;
        const rl = Math.sqrt(rx * rx + ry * ry + rz * rz), ul = Math.sqrt(ux * ux + uy * uy + uz * uz);
        if (rl > 1e-7) { rx /= rl; ry /= rl; rz /= rl; } else { rx = Q[a]; ry = Q[a + 1]; rz = Q[a + 2]; }
        if (ul > 1e-7) { ux /= ul; uy /= ul; uz /= ul; } else { ux = U[a]; uy = U[a + 1]; uz = U[a + 2]; }
        const nx = ry * uz - rz * uy, ny = rz * ux - rx * uz, nz = rx * uy - ry * ux, nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (nl > 0.12) { N[a] = nx / nl; N[a + 1] = ny / nl; N[a + 2] = nz / nl; }
        Q[a] = rx; Q[a + 1] = ry; Q[a + 2] = rz; U[a] = ux; U[a + 1] = uy; U[a + 2] = uz;
      }
      // One in-place smoothing pass over the normals keeps single odd stitches from pointing the wrong way.
      for (let i = i0; i < i1; i++) {
        const a = 3 * i; let x = N[a] * 1.5, y = N[a + 1] * 1.5, z = N[a + 2] * 1.5;
        for (let k = 0; k < 4; k++) { const j = k === 0 ? cp[i] : k === 1 ? cn[i] : k === 2 ? (np[i] ? sp[5 * i] : -1) : ch[i]; if (j >= 0 && j < i1) { x += N[3 * j]; y += N[3 * j + 1]; z += N[3 * j + 2]; } }
        const l = Math.sqrt(x * x + y * y + z * z); if (l > 0.3) { N[a] = x / l; N[a + 1] = y / l; N[a + 2] = z / l; }
      }
    }

    /** Relax stitches [i0,i1); everything older stays put. */
    _relax(i0, i1, iterations, bend, puff) {
      const c0 = this.cs[i0], c1 = this.cs[i1], sew = this.linksOn && (i1 >= this.n || (this.garment && !i0)) && this.links0 < this.ca.length;
      for (let k = 0; k < iterations; k++) {
        if (k % 3 === 0) this._frames(i0, i1);
        this._bend(i0, i1, bend, puff);
        this._untangle(i0, i1);
        if (sew) this._sew(i1);
        this._project(c0, c1, i0, (k & 1) === 1);
      }
      this._untangle(i0, i1); this._frames(i0, i1);
    }

    // ------------------------------------------------------------------ 3. growth

    _get(A, i) { return [A[3 * i], A[3 * i + 1], A[3 * i + 2]]; }
    _set(A, i, v) { A[3 * i] = v[0]; A[3 * i + 1] = v[1]; A[3 * i + 2] = v[2]; }

    /** Generator: places every chain. Yields the fraction done. */
    * _grow() {
      const { chains, n, np, sp, chainOf } = this;
      const comp = this.comp = chains.map((_, i) => i), members = this.members = chains.map(C => [C]);
      let lastBig = 0, work = 0; this.drops = [];
      const made = this.garment; let sewn = false;
      for (const C of chains) {
        // A neckband is picked up from the finished garment, so that has to be made up first.
        if (made && !sewn && C.parents) { const own = this.sim.piece[C.a]; let far = false; for (let i = C.a; i <= C.b && !far; i++) for (let k = 0; k < np[i]; k++) { const p = this.sim.piece[sp[5 * i + k]]; if (p !== own && made.all.has(p)) { far = true; break; } } if (far) { const d = this._makeUp(C.a); work += d; sewn = d > 0; } }
        // Which already placed parts does this chain grow from?
        const parts = new Map();
        for (let i = C.a; i <= C.b; i++) for (let k = 0; k < np[i]; k++) { const q = comp[chainOf[sp[5 * i + k]]]; parts.set(q, (parts.get(q) || 0) + 1); }
        const pv = this.sim.prev[C.a];
        if (!parts.size && pv >= 0 && pv < C.a) parts.set(comp[chainOf[pv]], 1);
        let event = C.closed && !C.regular && parts.size > 0;
        if (parts.size > 1) { this._assemble(C, parts); event = true; }
        if (parts.size) {
          const main = [...parts].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0][0];
          for (const q of parts.keys()) if (q !== main) { for (const D of members[q]) { comp[D.id] = main; members[main].push(D); } members[q] = []; }
          comp[C.id] = main; members[C.id] = []; members[main].push(C);
        }
        if (!C.parents) this._castOn(C, pv >= 0 && pv < C.a ? pv : -1);
        else if (C.closed) { this._growRing(C); if (!C.regular) work += this._turnHeel(C); }
        else this._growRow(C);
        const size = C.n, over = C.par >= 0 ? chains[C.par] : null;
        // A yoke divides for body and sleeves: the body keeps the larger part of a much wider round.
        if (event && over && over.closed && C.closed && !C.pick && C.votes > 0.45 * over.n && C.votes < 0.8 * over.n && C.R < 0.85 * over.R) work += this._drop(C);
        if (C.parents) {
          // Settle the newest few courses on top of the finished fabric; settle everything after a change of shape.
          // (a slipped selvedge looks like short rows without end: no heel is deeper than 64 rows, and the work must not grow with the square of the length)
          const back = chains[C.wedge >= 0 && C.share < 0.999 ? Math.max(C.wedge, C.id - 64) : Math.max(0, C.id - (C.closed ? 2 : 4))].a, few = C.regular ? 2 : C.wedge >= 0 ? 12 : 6;
          this._relax(back, C.b + 1, few, 0.5, C.wedge >= 0 ? 1 : 0.3);
          work += (C.b + 1 - back) * few;
          const grown = C.b - lastBig;
          if ((event && grown > 0.04 * C.b) || (grown > 0.2 * C.b + 150 && !C.regular) || grown > 0.6 * C.b + 1500) {
            const its = event ? 60 : 24; this._relax(0, C.b + 1, its, 0.5, 0.6); lastBig = C.b; work += its * C.b;
          }
        }
        work += size;
        if (work > 30000) { work = 0; yield (C.b + 1) / n; }
      }
    }

    /**
     * Rows worked to and fro over part of a round make one side of the tube longer than the other: a heel. The next
     * round is then not on top of the last one but swung round it, by exactly the angle that uses up the extra length.
     * Swings the new round C over, with the heel following, so that the foot sets off at a right angle to the leg.
     */
    _turnHeel(C) {
      const { chains, chainOf, comp, np, sp, rw0, rc, X } = this;
      let q = C.id - 1; while (q >= 0 && !chains[q].closed) q--;
      const B = chains[q]; if (!B || C.id - B.id < 5 || comp[B.id] !== comp[C.id] || C.n < 12 || !B.A) return 0;
      // Fabric between the last full round and this one, wale by wale; its first harmonic round the tube is the bend.
      const lo = B.a, way = new Float64Array(C.b + 1 - lo).fill(-1); for (let i = B.a; i <= B.b; i++) way[i - lo] = 0;
      for (let i = B.b + 1; i <= C.b; i++) { let s = 0, t = 0; for (let k = 0; k < np[i]; k++) { const p = sp[5 * i + k]; if (p >= lo && way[p - lo] >= 0) { s += way[p - lo] + (rw0[5 * i + k] || 0); t++; } } if (t) way[i - lo] = s / t; }
      const m = C.n, at = new Float64Array(m), D = new Float64Array(m); let L = 0, mean = 0, known = 0, own = 0, low = Infinity;
      for (let k = 0; k < m; k++) { if (k) L += rc[C.a + k]; at[k] = L; const v = way[C.a + k - lo]; if (v < 0) { D[k] = k ? D[k - 1] : 0; continue; } D[k] = v; known++; low = Math.min(low, v); if (np[C.a + k] && chainOf[sp[5 * (C.a + k)]] === B.id) own++; }
      if (known < 0.8 * m || own < 0.2 * m) return 0;               // the front of the tube has to go straight on
      L += C.closeRest; for (const v of D) mean += v / m;
      let bc = 0, bs = 0; for (let k = 0; k < m; k++) { const f = TAU * at[k] / L; bc += 2 / m * (D[k] - mean) * Math.cos(f); bs += 2 / m * (D[k] - mean) * Math.sin(f); }
      const R = Math.max(C.R, 1e-3), bend = Math.min(1.45, 1.08 * Math.hypot(bc, bs) / R); if (bend < 0.3) return 0;
      const phase = Math.atan2(bs, bc), A = unit(B.A);
      const mid = [0, 0, 0]; for (let i = B.a; i <= B.b; i++) for (let k = 0; k < 3; k++) mid[k] += X[3 * i + k] / B.n;
      let back = [0, 0, 0]; for (let k = 0; k < m; k++) if (np[C.a + k]) { let p = sp[5 * (C.a + k)]; back = add(back, add(this._get(X, p), mid, -1), Math.cos(TAU * at[k] / L - phase)); }
      back = unit(add(back, A, -dot(back, A)), orth(A, [0, 0, 1]));
      const front = back.map(v => -v), side = cross(A, back); let RB = 0; for (let i = B.a; i <= B.b; i++) { const d = add(this._get(X, i), mid, -1); RB += len(add(d, A, -dot(d, A))) / B.n; }
      const pivot = add(add(mid, A, low), front, RB), i0 = chains[Math.max(0, B.id - 12)].a, steps = 60, few = 5;
      this.pinned = this.pinned || new Uint8Array(this.n); this.pinned.fill(1, C.a, C.b + 1);
      let axis = A;
      for (let t = 1; t <= steps; t++) {
        const f = bend * Math.min(1, 1.25 * t / steps), c = Math.cos(f), s = Math.sin(f), fr = add(front.map(v => v * c), A, -s); axis = add(A.map(v => v * c), front, s);
        for (let k = 0; k < m; k++) {
          const g = C.dir * (TAU * at[k] / L - phase), sn = Math.sin(g), cs = Math.cos(g), rad = add(side.map(v => v * sn), fr, -cs), i = C.a + k;
          this._set(X, i, add(add(pivot, fr, -R), rad, R)); this._set(this.N, i, rad); this._set(this.U, i, axis); this._set(this.Q, i, cross(axis, rad));
        }
        this._relax(i0, C.b + 1, few, 0.5, 1);
      }
      this.pinned = null; this._relax(i0, C.b + 1, 12, 0.5, 1);
      C.A = axis; C.settle = 0; this.heels = (this.heels || 0) + 1;
      return steps * few * (C.b - i0);
    }

    /**
     * The rounds of a yoke grow into a wide, shallow disc. Once the body leaves it, front and back have to hang down
     * from the neck while the sleeve tops run on outward; left alone they would fold over the narrower body.
     * Draws the fabric above the body along the axis of the body, each round in proportion to its depth.
     */
    _drop(C) {
      const { X, U, np, sp, chains, chainOf, w } = this, rounds = [];
      for (let D = chains[C.par]; D && D.closed; D = D.par >= 0 ? chains[D.par] : null) rounds.push(D);
      const top = rounds[rounds.length - 1], depth = rounds.length;
      if (depth < 4 || chains[C.par].n < 1.7 * top.n) return 0;     // a thumb gusset is not a yoke
      // Which share of every stitch ends up in the body?
      const lo = top.a, share = new Float32Array(C.b + 1 - lo), heirs = new Float32Array(C.b + 1 - lo);
      const level = new Map(rounds.map((D, k) => [D.id, (depth - k) / (depth + 1)])); level.set(C.id, 1);
      for (let i = C.b; i >= lo; i--) {
        if (!level.has(chainOf[i])) continue;
        const v = i >= C.a ? 1 : heirs[i - lo] ? share[i - lo] / heirs[i - lo] : 0; share[i - lo] = v;
        for (let k = 0; k < np[i]; k++) { const q = sp[5 * i + k]; if (q >= lo) { share[q - lo] += v; heirs[q - lo]++; } }
      }
      this._flatten(C, rounds);
      const A = C.A, way = rounds.reduce((t, D) => t + D.h, 0), its = 160, step = Math.min(way / its, 0.2 * w);
      for (let t = 0; t < its; t += 4) {
        for (let i = lo; i <= C.b; i++) {
          const f = level.get(chainOf[i]); if (!f) continue;
          const d = 4 * step * f * share[i - lo]; X[3 * i] += A[0] * d; X[3 * i + 1] += A[1] * d; X[3 * i + 2] += A[2] * d;
        }
        this._squash({ C }, lo, C.b, i => level.has(chainOf[i]) ? share[i - lo] : 0, 0.985);
        this._relax(lo, C.b + 1, 4, 0.4, 1);
      }
      this._relax(lo, C.b + 1, 60, 0.5, 1);
      this.drops.push({ C, top, share, lo });
      // Worn fabric lies on the chest: without this the yoke would balloon out over the body like a mushroom.
      for (const D of rounds) for (let i = D.a; i <= D.b; i++) this.press[i] *= 1 - 0.9 * share[i - lo];
      return (its + 60) * (C.b + 1 - lo);
    }

    /**
     * A body is wider than it is deep. The sides are where the sleeves left the round; there the fabric bends more, and
     * front and back are nearly flat. Handed on from the first round of the body up into the yoke and down to the hem.
     */
    _flatten(C, rounds) {
      const { np, sp, chains, sagC, press } = this, P = chains[C.par], m = C.n, jumps = [];
      let last = -1; for (let k = 0; k < 2 * m; k++) { const i = C.a + k % m, p = np[i] ? sp[5 * i] : -1; if (p < P.a || p > P.b) continue; const d = last >= 0 ? (p - last + P.n) % P.n : 0; if (k >= m && d > 0.08 * P.n) jumps.push([d, k % m]); last = p; }
      if (jumps.length !== 2) return; const [a, b] = jumps.map(j => j[1]).sort((x, y) => x - y); if (Math.min(b - a, m - b + a) < 0.3 * m) return;
      const bow = this.bow = this.bow || new Float32Array(this.n).fill(1), wide = 1.24, deep = 0.74;
      for (let k = 0; k < m; k++) {
        const u = k >= a && k < b ? (k - a) / (b - a) : ((k - b + m) % m) / (m - b + a), s = Math.sin(Math.PI * u), c = Math.cos(Math.PI * u);
        bow[C.a + k] = wide * deep / Math.pow(wide * wide * s * s + deep * deep * c * c, 1.5);
      }
      for (const D of rounds) for (let i = D.b; i >= D.a; i--) { const c = this.ch[i]; if (c >= 0 && c <= C.b && bow[c] !== 1) bow[i] = bow[c]; }
      const body = new Set([C.id]); for (const D of chains) if (D.id > C.id && D.regular && body.has(D.par)) { body.add(D.id); for (let i = D.a; i <= D.b; i++) if (np[i]) bow[i] = bow[sp[5 * i]]; else if (i > D.a) bow[i] = bow[i - 1]; }
      for (const D of chains) if (body.has(D.id)) { D.oval = true; for (let i = D.a; i <= D.b; i++) { sagC[i] *= bow[i]; press[i] *= 0.15; } }
      for (const D of rounds) for (let i = D.a; i <= D.b; i++) sagC[i] *= bow[i];
      C.sides = [C.a + a, C.a + b];
    }
    /**
     * Presses the fabric towards the plane through both sides of the body, by 1 - f, until the body is as deep as DEEP
     * times its width. Course lengths do not change, so it gets wider instead. Bending alone would take ages to do this.
     */
    _squash(d, from, to, weight, f) {
      const { C } = d, { X } = this; if (!C.sides) return; const DEEP = 0.66, D = d.last || C, A = d.A || C.A;
      let E = add(this._get(X, C.sides[0]), this._get(X, C.sides[1]), -1); E = unit(add(E, A, -dot(E, A)), [1, 0, 0]); const Z = cross(E, A);
      let m = 0, a = 1e9, b = -1e9, p = 1e9, q = -1e9; for (let i = C.a; i <= C.b; i++) { const v = this._get(X, i), z = dot(v, Z), x = dot(v, E); m += z / C.n; a = Math.min(a, z); b = Math.max(b, z); p = Math.min(p, x); q = Math.max(q, x); }
      if (b - a <= DEEP * (q - p) || D.id < C.id) return;
      for (let i = from; i <= to; i++) { const g = weight(i); if (!g) continue; const z = (X[3 * i] * Z[0] + X[3 * i + 1] * Z[1] + X[3 * i + 2] * Z[2] - m) * (1 - f) * -g; X[3 * i] += Z[0] * z; X[3 * i + 1] += Z[1] * z; X[3 * i + 2] += Z[2] * z; }
    }

    /** Draw a divided yoke and the body below it out lengthwise for `iterations`, so that no fold stays at the underarm. */
    _drawOut(iterations) {
      const { X, chains, chainOf } = this;
      for (const d of this.drops) {
        if (!d.body) { const own = new Set([d.C.id]); for (const D of chains) if (D.closed && D.regular && own.has(D.par)) own.add(D.id); d.body = own; d.last = chains[Math.max(...own)]; d.level = new Map([...own].map((id, k) => [id, 0.3 + 1.7 * k / own.size])); }
        const mid = D => { let c = [0, 0, 0]; for (let i = D.a; i <= D.b; i++) c = add(c, this._get(X, i), 1 / D.n); return c; };
        const A = unit(add(mid(d.last), mid(d.top), -1), d.C.A), long = [...d.body].reduce((t, id) => t + chains[id].h, 0), now = dot(add(mid(d.last), mid(d.C), -1), A);
        const f = now < 1.02 * long ? iterations * 2 * this.h / Math.max(8, d.body.size) : 0;                    // until it hangs straight
        d.A = A; this._squash(d, d.lo, d.last.b, i => i <= d.C.b ? d.share[i - d.lo] : d.body.has(chainOf[i]) ? 1 : 0, Math.pow(0.994, iterations));
        for (let i = d.C.a; i <= d.last.b; i++) {
          const v = d.level.get(chainOf[i]); if (!v) continue;   // the hem goes furthest, or a fold could stay further down
          X[3 * i] += A[0] * f * v; X[3 * i + 1] += A[1] * f * v; X[3 * i + 2] += A[2] * f * v;
        }
      }
    }

    /** A chain with nothing below it: a straight line, an arc, or a ring. */
    _castOn(C, from) {
      const { rc, h } = this, up = [0, 1, 0];
      if (from >= 0) {                                         // extra stitches cast on after a turn: carry on sideways
        const r = this._get(this.Q, from), p = this._get(this.X, from); let s = 0;
        for (let i = C.a; i <= C.b; i++) { s += rc[i] || this.w; this._set(this.X, i, add(add(p, r, C.dir * s), this._get(this.U, from), h)); for (const V of [this.N, this.U, this.Q]) this._set(V, i, this._get(V, from)); }
        C.A = this._get(this.U, from); C.Reff = C.R; return;
      }
      const k = C.closed ? 1 / Math.max(C.R, 1e-3) : C.k, scale = C.closed ? TAU * C.R / Math.max(C.L, 1e-6) : 1; let s = 0;
      for (let i = C.a; i <= C.b; i++) {
        if (i > C.a) s += rc[i] * scale;
        // Rounds begin at the back; flat rows are centred on the front.
        const x = C.closed ? Math.PI * C.R + C.dir * s : C.dir * (s - 0.5 * C.L), f = x * k;
        if (k > 0) { this._set(this.X, i, [Math.sin(f) / k, C.closed ? h * s / C.L : 0, Math.cos(f) / k]); this._set(this.N, i, [Math.sin(f), 0, Math.cos(f)]); this._set(this.Q, i, [Math.cos(f), 0, -Math.sin(f)]); }
        else { this._set(this.X, i, [x, 0, 0]); this._set(this.N, i, [0, 0, 1]); this._set(this.Q, i, [1, 0, 0]); }
        this._set(this.U, i, up);
      }
      C.A = up; C.Reff = C.R;
    }

    /** Foot points of a chain on the fabric below: mean of the parents, filled in where there are none. */
    _feet(C) {
      const { np, sp, X, rc } = this, m = C.n, P = new Array(m).fill(null), Nn = new Array(m).fill(null);
      for (let k = 0; k < m; k++) {
        const i = C.a + k; if (!np[i]) continue;
        let p = [0, 0, 0], q = [0, 0, 0];
        for (let t = 0; t < np[i]; t++) { p = add(p, this._get(X, sp[5 * i + t]), 1 / np[i]); q = add(q, this._get(this.N, sp[5 * i + t]), 1); }
        P[k] = p; Nn[k] = unit(q, [0, 0, 1]);
      }
      const known = []; for (let k = 0; k < m; k++) if (P[k]) known.push(k);
      const f = known[0], l = known[known.length - 1];
      for (let q = 0; q + 1 < known.length; q++) { const a = known[q], b = known[q + 1]; for (let k = a + 1; k < b; k++) { const t = (k - a) / (b - a); P[k] = add(add([0, 0, 0], P[a], 1 - t), P[b], t); Nn[k] = unit(add(add([0, 0, 0], Nn[a], 1 - t), Nn[b], t), Nn[a]); } }
      if (C.closed) {                                          // fill across the start of the round
        const g = m - l + f; for (let s = 1; s < g; s++) { const k = (l + s) % m, t = s / g; P[k] = add(add([0, 0, 0], P[l], 1 - t), P[f], t); Nn[k] = unit(add(add([0, 0, 0], Nn[l], 1 - t), Nn[f], t), Nn[l]); }
      } else {
        const run = (from, to, step) => {                      // cast-on stitches at the end of a row stick straight out
          const s = known[step > 0 ? Math.max(0, known.length - 4) : Math.min(known.length - 1, 3)];
          const t = s !== from ? unit(add(P[from], P[s], -1), [1, 0, 0]) : add([0, 0, 0], this._get(this.Q, sp[5 * (C.a + from)]), C.dir * step);
          for (let k = from + step, d = 0; k !== to; k += step) { d += rc[C.a + (step > 0 ? k : k + 1)]; P[k] = add(P[from], t, d); Nn[k] = Nn[from]; }
        };
        if (l < m - 1) run(l, m, 1); if (f > 0) run(f, -1, -1);
      }
      return { P, Nn };
    }

    /** The way fabric grows out of a picked-up edge stitch: in the surface, square to the edge. */
    _pickUpWay(i, C) {
      const p = this.sp[5 * i], a = i > C.a && this.np[i - 1] ? this.sp[5 * (i - 1)] : p, b = i < C.b && this.np[i + 1] ? this.sp[5 * (i + 1)] : p;
      const t = add(this._get(this.X, b), this._get(this.X, a), -1); return len(t) > 1e-6 && len(t) < 4 * this.w ? unit(cross(this._get(this.N, p), unit(t).map(v => v * C.dir)), this._get(this.U, p)) : [0, 0, 0];
    }

    _growRing(C) {
      const { rc, h, w } = this, m = C.n, { P } = this._feet(C), par = this.chains[C.par];
      const Aprev = par.A || [0, 1, 0];
      // Centre: weighted by the yarn each foot stands for.
      let c = [0, 0, 0];
      if (C.regular) { for (let i = par.a; i <= par.b; i++) c = add(c, this._get(this.X, i), 1 / par.n); }
      else {
        let per = 0; for (let k = 0; k < m; k++) { const a = P[k], b = P[(k + 1) % m], l = len(add(a, b, -1)) + 1e-6; c = add(add(c, a, l / 2), b, l / 2); per += l; } c = [c[0] / per, c[1] / per, c[2] / per];
      }
      // Axis: the opening we grow from decides where the tube is heading.
      C.settle = C.regular ? Math.max(0, (par.settle || 0) - 1) : 8;
      let A = Aprev;
      if (C.settle) {
        let N = [0, 0, 0], per = 0;
        for (let k = 0; k < m; k++) { const a = add(P[k], c, -1), b = add(P[(k + 1) % m], c, -1); N = add(N, cross(a, b), 0.5 * C.dir); per += len(add(a, b, -1)); }
        const round = clamp(4 * Math.PI * len(N) / Math.max(per * per, 1e-9), 0, 1), t = C.regular ? 0.5 * round : clamp((round - 0.12) / 0.3, 0, 1);
        const Nh = unit(N, Aprev);
        if (!C.regular) {                                      // ... tempered by where the loops themselves point
          let u = [0, 0, 0]; for (let i = C.a; i <= C.b; i++) if (this.np[i]) u = add(u, this.sim.type[i] === T.PICKUP ? this._pickUpWay(i, C) : this._get(this.U, this.sp[5 * i]), 1);
          N = add(Nh, unit(u, Nh), dot(unit(u, Nh), Nh) > 0 ? 0.8 : 0); for (let k = 0; k < 3; k++) Nh[k] = N[k]; const l = len(Nh); for (let k = 0; k < 3; k++) Nh[k] /= l;
        }
        A = unit(add(add([0, 0, 0], Aprev, 1 - t), Nh, t), Nh);
        // A branch (sleeve, thumb): grows from one side of a bigger tube, so it leans away from it.
        if (!C.regular && par.closed && C.share > 0.6 && C.votes < 0.75 * par.n && !C.pick) {
          let o = [0, 0, 0]; for (let i = par.a; i <= par.b; i++) o = add(o, this._get(this.X, i), 1 / par.n);
          let off = add(c, o, -1); off = add(off, A, -dot(off, A)); const t2 = len(off) / Math.max(par.Reff || par.R, 1e-6);
          if (t2 > 0.3) A = unit(add(A, unit(off), 0.85 * Math.min(1, t2)), A);
        }
      }
      // Radius and rise: the profile has arc length one row, so steep decreases give a flat disc top.
      const flat = P.map(p => { const d = add(p, c, -1), ax = dot(d, A); return { ax, v: add(d, A, -ax) }; });
      let Rp = 0; for (const q of flat) Rp += len(q.v) / m;
      const rise = C.h, R1 = C.regular ? (par.Reff || Rp) : Rp;
      const R = C.Reff = clamp(C.R, Math.max(R1 - 0.985 * rise, 0.12 * w), R1 + 0.985 * rise);
      const dR = R - R1, adv = Math.sqrt(Math.max(rise * rise - dR * dR, 0.01 * rise * rise));
      // More stitches than the slope can swallow must ruffle; seed the frill so that it is even.
      const excess = C.R / R - 1, lobes = clamp(Math.round(4 + 10 * excess), 4, Math.max(4, m >> 3)), wave = excess > 0.03 && m > 24 && C.R > 2 * w ? Math.min(0.5 * R, 2 * R * Math.sqrt(excess) / lobes) : 0;
      // Turn the ring so that every stitch sits over its foot.
      const ex = orth(A, Math.abs(A[1]) > 0.5 ? [1, 0, 0] : [0, 1, 0]), ez = cross(ex, A);
      const arc = new Float64Array(m); let L = 0; for (let k = 1; k < m; k++) { L += rc[C.a + k]; arc[k] = L; } L += C.closeRest;
      let S1 = 0, C1 = 0;
      for (let k = 0; k < m; k++) { const f = C.dir * TAU * arc[k] / L, px = dot(flat[k].v, ex), pz = dot(flat[k].v, ez), cs = Math.cos(f), sn = Math.sin(f); S1 += px * cs - pz * sn; C1 += px * sn + pz * cs; }
      const f0 = Math.atan2(S1, C1), mix = C.oval ? 0.05 : C.settle ? 0.35 : 1, grow = clamp(R / Math.max(Rp, 1e-6), 0.5, 1.6);
      for (let k = 0; k < m; k++) {
        const f = f0 + C.dir * TAU * arc[k] / L, i = C.a + k, rad = add(add([0, 0, 0], ex, Math.sin(f)), ez, Math.cos(f));
        const v = add(add([0, 0, 0], flat[k].v, grow * (1 - mix)), rad, R * mix), ax = flat[k].ax * (1 - mix) + mix * h * (arc[k] / L - 0.5) + adv + (wave ? wave * 0.35 * Math.sin(lobes * f + this.seed) : 0);
        this._set(this.X, i, add(add(c, v, 1), A, ax));
        this._set(this.N, i, unit(add(add([0, 0, 0], rad, adv), A, -dR), rad));
        this._set(this.U, i, unit(add(add([0, 0, 0], A, adv), rad, dR), A));
        this._set(this.Q, i, unit(cross(this._get(this.U, i), this._get(this.N, i)), ex));
      }
      C.A = A;
    }

    _growRow(C) {
      const { ru, w } = this, m = C.n, { P, Nn } = this._feet(C);
      for (let it = 0; it < 2; it++) for (let k = 1; k + 1 < m; k++) Nn[k] = unit(add(add(Nn[k], Nn[k - 1], 0.5), Nn[k + 1], 0.5), Nn[k]);
      // Stitches sharing a foot (kfb) start side by side.
      const S = P.map(p => p.slice());
      if (C.lace) {                                            // spread lace out evenly along the row below before knitting it
        const at = [0]; for (let k = 1; k < m; k++) at.push(at[k - 1] + len(add(P[k], P[k - 1], -1)));
        let total = 0; for (let k = 1; k < m; k++) total += this.rc[C.a + k];
        for (let k = 1, q = 0, u = 0; k < m - 1; k++) { u += this.rc[C.a + k] * at[m - 1] / total; while (q < m - 2 && at[q + 1] < u) q++; const t = clamp((u - at[q]) / Math.max(at[q + 1] - at[q], 1e-9), 0, 1); S[k] = add(add(P[k].map(x => 0.2 * x), P[q], 0.8 * (1 - t)), P[q + 1], 0.8 * t); }
      }
      for (let k = 0; k < m;) { let e = k; while (e + 1 < m && len(add(P[e + 1], P[k], -1)) < 1e-6) e++; if (e > k) { const a = P[Math.max(0, k - 1)], b = P[Math.min(m - 1, e + 1)], t = unit(add(b, a, -1), add([0, 0, 0], this._get(this.Q, this.sp[5 * (C.a + k)] >= 0 ? this.sp[5 * (C.a + k)] : 0), C.dir)); for (let q = k; q <= e; q++) S[q] = add(P[q], t, (q - (k + e) / 2) * 0.6 * w); } k = e + 1; }
      const ups = []; let mean = [0, 0, 0];
      for (let k = 0; k < m; k++) {
        const a = S[Math.max(0, k - 2)], b = S[Math.min(m - 1, k + 2)], i = C.a + k, q = this.np[i] ? this.sp[5 * i] : -1;
        const r0 = q >= 0 ? this._get(this.Q, q) : [1, 0, 0]; let r = unit(add([0, 0, 0], add(b, a, -1), C.dir), r0);
        let u = cross(Nn[k], r);
        // On ordinary rows the wale below knows best where up is; along a picked-up edge only the edge does.
        if (q >= 0 && this.sim.type[i] !== T.PICKUP) u = add(unit(u, this._get(this.U, q)), this._get(this.U, q), 1);
        ups.push(unit(u, q >= 0 ? this._get(this.U, q) : [0, 1, 0]));
      }
      for (let it = 0; it < 3; it++) for (let k = 0; k < m; k++) ups[k] = unit(add(add(ups[k], ups[Math.max(0, k - 1)], 0.5), ups[Math.min(m - 1, k + 1)], 0.5), ups[k]);
      // A row that gathers up the loops left waiting by short rows is much shorter than the path along its feet:
      // it leans to the back, so that the wedge below it cups outward instead of folding over.
      let path = 0, rest = 0; for (let k = 1; k < m; k++) { path += len(add(S[k], S[k - 1], -1)); rest += this.rc[C.a + k]; }
      const lean = C.wedge >= 0 && C.share < 0.999 ? Math.min(1.1, 2 * Math.acos(clamp(rest / Math.max(path, 1e-6), 0.3, 1))) : 0;
      if (lean) for (let k = 0; k < m; k++) ups[k] = add(ups[k].map(v => v * Math.cos(lean)), Nn[k], -Math.sin(lean));
      // Extra stitches need room: fan the wales out in the plane of the fabric, and let what is left over ruffle.
      const turn = new Float64Array(m); let total = 0;
      for (let k = 1; k < m; k++) { const d = this.rc[C.a + k] - len(add(S[k], S[k - 1], -1)); turn[k] = turn[k - 1] + clamp(0.35 * d / this.h, -0.9, 0.9); total += turn[k]; }
      const swing = turn.reduce((q, v) => Math.max(q, Math.abs(v - total / m)), 0), ease = Math.min(1, 0.6 / Math.max(swing, 1e-6)), spill = rest / Math.max(path, 1e-6) - 1;
      if (!lean) for (let k = 0; k < m; k++) { const f = clamp((turn[k] - total / m) * ease, -0.7, 0.7) * C.dir, rt = cross(ups[k], Nn[k]); ups[k] = add(ups[k].map(v => v * Math.cos(f)), rt, Math.sin(f)); }
      const frill = spill > 0.3 && m > 16 ? Math.min(1.2 * w, 1.3 * w * Math.sqrt(spill)) : 0, waves = Math.max(2, Math.round(m / 9));
      C.frill = frill > 0;
      if (frill) for (let k = 0; k < m; k++) S[k] = add(S[k], Nn[k], frill * Math.sin(TAU * waves * (k + 0.5) / m + this.seed));
      for (let k = 0; k < m; k++) {
        const i = C.a + k; this._set(this.X, i, add(S[k], ups[k], ru[i])); this._set(this.N, i, Nn[k]); this._set(this.U, i, ups[k]); this._set(this.Q, i, unit(cross(ups[k], Nn[k]), [1, 0, 0])); mean = add(mean, ups[k], 1);
      }
      C.A = unit(mean, [0, 1, 0]); C.Reff = C.R;
    }

    /** Move a finished part rigidly: x -> M(x - from) + to. M is given by its action on an orthonormal frame. */
    _moveMembers(list, src, dst, from, to) {
      const map = v => { const a = dot(v, src[0]), b = dot(v, src[1]), c = dot(v, src[2]); return [dst[0][0] * a + dst[1][0] * b + dst[2][0] * c, dst[0][1] * a + dst[1][1] * b + dst[2][1] * c, dst[0][2] * a + dst[1][2] * b + dst[2][2] * c]; };
      for (const C of list) {
        for (let i = C.a; i <= C.b; i++) { this._set(this.X, i, add(map(add(this._get(this.X, i), from, -1)), to, 1)); for (const V of [this.N, this.U, this.Q]) this._set(V, i, map(this._get(V, i))); }
        if (C.A) C.A = map(C.A);
      }
    }
    _frame(up, n) { const u = unit(up), f = orth(u, n); return [cross(u, f), u, f]; }    // [right, up, normal]

    /** Several separately knitted parts meet in one course: bring them together before knitting on. */
    _assemble(C, parts) {
      const { np, sp, chainOf, comp, members, w } = this;
      const main = [...parts].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0][0], placed = new Set([main]);
      const foot = i => { for (let k = 0; k < np[i]; k++) { const p = sp[5 * i + k]; return p; } return -1; };
      const who = i => { const p = foot(i); return p < 0 ? -1 : comp[chainOf[p]]; };
      // Two parts worked together stitch by stitch (three-needle bind-off): stand them face to face.
      for (let i = C.a; i <= C.b; i++) for (let k = 1; k < np[i]; k++) {
        const a = sp[5 * i], b = sp[5 * i + k], ca = comp[chainOf[a]], cb = comp[chainOf[b]]; if (ca === cb) continue;
        const [x, y] = placed.has(ca) ? [a, b] : placed.has(cb) ? [b, a] : [-1, -1]; if (x < 0 || placed.has(comp[chainOf[y]])) continue;
        const f = this._frame(this._get(this.U, x), this._get(this.N, x)), g = this._frame(this._get(this.U, y), this._get(this.N, y));
        this._moveMembers(members[comp[chainOf[y]]], g, [f[0].map(v => -v), f[1], f[2].map(v => -v)], this._get(this.X, y), add(this._get(this.X, x), f[2], -1.8 * w)); placed.add(comp[chainOf[y]]); this.layered = true;
      }
      if (C.closed && C.L > 0) {
        // Yoke: the biggest part stays, the others hang from the new ring at their own angle, leaning outward.
        let A = [0, 0, 0], c = [0, 0, 0], cnt = 0; const pc = this.chains[chainOf[foot([...Array(C.n)].map((_, k) => C.a + k).find(i => who(i) === main))]];
        for (let i = pc.a; i <= pc.b; i++) { A = add(A, this._get(this.U, i), 1); c = add(c, this._get(this.X, i), 1); cnt++; }
        A = unit(A); c = c.map(v => v / cnt);
        const ex = orth(A, [1, 0, 0]), ez = cross(ex, A), ang = k => C.dir * TAU * k / C.n; let S1 = 0, C1 = 0;
        for (let k = 0; k < C.n; k++) if (who(C.a + k) === main) { const d = add(this._get(this.X, foot(C.a + k)), c, -1), px = dot(d, ex), pz = dot(d, ez), cs = Math.cos(ang(k)), sn = Math.sin(ang(k)); S1 += px * cs - pz * sn; C1 += px * sn + pz * cs; }
        const f0 = Math.atan2(S1, C1);
        for (const q of parts.keys()) if (!placed.has(q)) {
          let sx = 0, sy = 0, g = [0, 0, 0], u = [0, 0, 0], nn = [0, 0, 0], t = 0;
          for (let k = 0; k < C.n; k++) if (who(C.a + k) === q) { const p = foot(C.a + k); sx += Math.sin(f0 + ang(k)); sy += Math.cos(f0 + ang(k)); g = add(g, this._get(this.X, p), 1); u = add(u, this._get(this.U, p), 1); nn = add(nn, this._get(this.N, p), 1); t++; }
          if (!t) continue;
          const e = unit(add(add([0, 0, 0], ex, sx), ez, sy), ex), up = unit(add(add([0, 0, 0], A, 0.86), e, -0.5));
          this._moveMembers(members[q], this._frame(u, nn), this._frame(up, e), g.map(v => v / t), add(c, e, Math.max(C.R, pc.R) * 1.12)); placed.add(q);
        }
        return;
      }
      // Flat: line the parts up along the row, each beside its neighbour.
      for (let pass = 0; pass < parts.size; pass++) for (let i = C.a; i < C.b; i++) {
        let j = i + 1; const a = who(i); if (a < 0) continue; while (j <= C.b && who(j) < 0) j++; if (j > C.b) break;
        const b = who(j); if (a === b || placed.has(a) === placed.has(b)) continue;
        const [x, y, s] = placed.has(a) ? [foot(i), foot(j), 1] : [foot(j), foot(i), -1], q = placed.has(a) ? b : a;
        const f = this._frame(this._get(this.U, x), this._get(this.N, x)), g = this._frame(this._get(this.U, y), this._get(this.N, y));
        this._moveMembers(members[q], g, f, this._get(this.X, y), add(this._get(this.X, x), f[0], s * C.dir * w * (j - i))); placed.add(q);
      }
    }

    // ------------------------------------------------------------------ garments made up from flat pieces

    /**
     * Are there pieces here that make up into a garment: a front and a back side by side, sleeves between them? Then
     * `body` lists them in order round the wearer (going to the right as seen from outside) and `tubes` the pieces that
     * close onto themselves. Read from the seams alone; null for everything else.
     */
    _garment() {
      const { sim } = this, sewn = (sim.sewn || []).filter(s => s.to > s.from); if (!sewn.length) return null;
      const sides = sewn.filter(s => s.kind === 'side'), arms = new Map(), right = new Map(), left = new Map();
      for (const s of sewn) if (s.kind === 'armhole' || s.kind === 'raglan') for (const [arm, q, e] of [[s.a, s.b, s.eb], [s.b, s.a, s.ea]]) if (/^(?:left|right)/.test(e) && (s.kind === 'armhole' ? !/^(?:left|right)/.test(q === s.b ? s.ea : s.eb) : arm === s.a)) { if (!arms.has(arm)) arms.set(arm, {}); arms.get(arm)[e.split(' ')[0]] = q; }
      const next = (l, r) => { if (l === r || l === undefined || r === undefined) return; if (!right.has(r)) right.set(r, l); if (!left.has(l)) left.set(l, r); };     // the left edge of l meets the right edge of r: l lies to the right of r
      for (const s of sides) if (s.a !== s.b && s.ea !== s.eb) next(s.ea === 'left' ? s.a : s.b, s.ea === 'left' ? s.b : s.a);
      const set = [...arms].filter(([, e]) => e.left !== undefined && e.right !== undefined && e.left !== e.right);
      for (const [, e] of set) next(e.left, e.right);
      if (!set.length && !(sides.some(s => !s.whole) && sewn.some(s => s.kind === 'shoulder' && !s.whole))) return null;
      const from = set.length ? set[0][1].left : sides.length ? sides[0].a : -1; if (from < 0) return null;
      let p = from; const seen = new Set([p]); while (left.has(p) && !seen.has(left.get(p))) { p = left.get(p); seen.add(p); }
      const name = q => String((sim.pieces[q] || {}).name).toLowerCase(), ring = [p]; let q = p; while (right.has(q) && !ring.includes(right.get(q))) { q = right.get(q); ring.push(q); }
      if (ring.length < 2 || ring.some(r => !sim.pieces[r] || sim.pieces[r].round)) return null;
      const open = !(left.has(ring[0]) && left.get(ring[0]) === ring[ring.length - 1]) && ring.length > 2;
      if (!open) { const f = Math.max(0, ring.findIndex(r => /front/.test(name(r)))); ring.push(...ring.splice(0, f)); }                                                       // the front faces the viewer
      const tubes = new Set(sewn.filter(s => s.kind === 'tube' && !ring.includes(s.a)).map(s => s.a)), all = new Set(ring.concat([...tubes]));
      for (const s of sewn) { if (all.has(s.a) || all.has(s.b)) { all.add(s.a); all.add(s.b); } }
      return { body: ring, open, arms: new Set(set.map(x => x[0])), tubes, all, sewn, raglan: sewn.some(s => s.kind === 'raglan'), placed: new Set() };
    }

    /** An ellipse with perimeter W and half depth b: position, normal and curvature at arc length s from the front middle. */
    _oval(W, b) {
      const P = a => Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b))); let lo = 0, hi = W; for (let k = 0; k < 50; k++) { const m = (lo + hi) / 2; if (P(m) < W) lo = m; else hi = m; }
      const a = lo, M = 360, at = new Float64Array(M + 1); for (let k = 1; k <= M; k++) { const f = TAU * (k - 0.5) / M; at[k] = at[k - 1] + TAU / M * Math.hypot(a * Math.cos(f), b * Math.sin(f)); }
      const L = at[M]; return s => {
        s = ((s / W) % 1 + 1) % 1 * L; let i = 0, j = M; while (j - i > 1) { const m = (i + j) >> 1; if (at[m] <= s) i = m; else j = m; }
        const f = TAU * (i + (s - at[i]) / Math.max(at[j] - at[i], 1e-9)) / M, c = Math.cos(f), n = Math.sin(f), l = Math.hypot(b * n, a * c);
        return { x: a * n, z: b * c, nx: b * n / l, nz: a * c / l, k: a * b / Math.pow(a * a * c * c + b * b * n * n, 1.5) };
      };
    }
    /** Make up what is knitted so far (stitches below `upto`): the body round an oval, sleeves and bands as tubes set where they are sewn on. */
    _makeUp(upto) {
      const G = this.garment, { X, N, U, Q, sim, w, h, chains, chainOf, comp, members, sagC, press, rc } = this, links = sim.links, whole = p => sim.pieces[p].last < upto;
      // (with what was already picked up from that piece alone)
      const of = p => { const own = new Set(chains.filter(C => sim.piece[C.a] === p).map(C => comp[C.id])); return chains.filter(C => C.b < upto && (sim.piece[C.a] === p || (!G.all.has(sim.piece[C.a]) && !G.placed.size && own.has(comp[C.id])))); }, span = C => { let a = 1e9, b = -1e9; for (let i = C.a; i <= C.b; i++) { a = Math.min(a, X[3 * i]); b = Math.max(b, X[3 * i]); } return [a, b]; };
      const tops = (p, kind) => { let y = -1e9; for (const s of G.sewn) if (s.kind === kind) for (let k = s.from; k < s.to; k++) { const i = links[k]; if (sim.piece[i] === p) y = Math.max(y, X[3 * i + 1]); } return y; };
      const group = []; const take = p => { G.placed.add(p); for (const C of of(p)) group.push(C); };
      if (G.body.every(whole) && !G.placed.size) {
        const B = G.body.map(p => {
          const list = of(p), y1 = tops(p, 'side'); let top = -1e9, wide = [0, 0], at = null; for (const C of list) for (let i = C.a; i <= C.b; i++) top = Math.max(top, X[3 * i + 1]);
          for (const C of list) { const s = span(C); if (s[1] - s[0] > wide[1] - wide[0]) wide = s; const y = X[3 * C.a + 1]; if (y1 > -1e8 && Math.abs(y - y1) < 3 * h && C.n > 0.5 * (list[0].n)) at = s; }
          if (!at) at = wide; return { p, list, y1: y1 > -1e8 ? y1 : 0.6 * top, top, lo: at[0] - w / 2, W: at[1] - at[0] + w, dy: 0 };
        });
        // the pieces need not start at the same height: line them up along their side seams
        const by = new Map(B.map(b => [b.p, b])); for (let it = 0; it < 8; it++) for (const s of G.sewn) if (s.kind === 'side' && by.has(s.a) && by.has(s.b)) { let d = 0; for (let k = s.from; k < s.to; k += 2) d += X[3 * links[k] + 1] - X[3 * links[k + 1] + 1]; d = d / ((s.to - s.from) / 2) + by.get(s.a).dy - by.get(s.b).dy; by.get(s.a).dy -= d / 2; by.get(s.b).dy += d / 2; }
        const gap = G.open ? 2 * w : 0, W = B.reduce((t, b) => t + b.W, 0) + gap; let s = G.open ? gap / 2 : -B[0].W / 2;
        const deep = 0.095 * W, under = Math.max(...B.map(b => b.y1 + b.dy)), crest = Math.max(...B.map(b => b.top + b.dy)), flat = deep * (G.raglan ? 0.55 : 0.12), slack = 0.35 * (crest - under), ovals = [];
        G.deep = deep;
        for (const b of B) {
          for (const C of b.list) for (let i = C.a; i <= C.b; i++) {
            const a = 3 * i, y = X[a + 1] + b.dy, u = clamp((y - under + slack) / Math.max(crest - under + slack, h), 0, 1), q = Math.round(40 * u * u * (3 - 2 * u)), at = s + X[a] - b.lo, z = X[a + 2];
            const o = (ovals[q] || (ovals[q] = this._oval(W, deep + (flat - deep) * q / 40)))(at); X[a] = o.x + o.nx * z; X[a + 1] = y; X[a + 2] = o.z + o.nz * z;
            this._set(N, i, [o.nx, 0, o.nz]); this._set(U, i, [0, 1, 0]); this._set(Q, i, [o.nz, 0, -o.nx]);
            const k = Math.min(o.k, 1 / (2 * w)), d = i < C.b ? rc[i + 1] : w; sagC[i] = (1 - Math.cos(k * d)) / k * (1 - 0.6 * u); press[i] = 0.02 * w * w * TAU / W + 0.0015 * w;
          }
          s += b.W; take(b.p);
        }
      }
      if (!G.placed.size) return 0;
      // sleeves, bands: closed to a tube, then carried to where they are sewn on
      for (;;) {
        let best = -1, pairs = null;
        for (const p of G.all) if (!G.placed.has(p) && whole(p)) { const l = []; for (const s of G.sewn) if ((s.a === p && G.placed.has(s.b)) || (s.b === p && G.placed.has(s.a))) for (let k = s.from; k < s.to; k += 2) { const a = links[k], b = links[k + 1]; l.push(sim.piece[a] === p ? [a, b] : [b, a]); } if (l.length > (pairs ? pairs.length : 0)) { best = p; pairs = l; } }
        if (best < 0) break;
        const list = of(best); let r0 = 2 * w;
        if (G.tubes.has(best)) {
          const y1 = tops(best, 'tube'), W = list.map(C => { const s = span(C); return [s[1] - s[0] + w, (s[0] + s[1]) / 2, X[3 * C.a + 1]]; }); let last = W[0][0], mid = 0;
          W.forEach((q, k) => { if (q[2] <= y1 + h) { last = q[0]; mid = q[1]; } else { q[0] = last; q[1] = mid; } });
          list.forEach((C, k) => {
            let t = 0, c = 0; for (let q = Math.max(0, k - 3); q <= Math.min(W.length - 1, k + 3); q++) { t += W[q][0]; c++; } const R = Math.max(t / c / TAU, w), m = W[k][1]; r0 = R;
            for (let i = C.a; i <= C.b; i++) { const a = 3 * i, f = (X[a] - m) / R, z = X[a + 2], sn = Math.sin(f), cs = Math.cos(f); X[a] = (R + z) * sn; X[a + 2] = (R + z) * cs; this._set(N, i, [sn, 0, cs]); this._set(U, i, [0, 1, 0]); this._set(Q, i, [cs, 0, -sn]); const k2 = Math.min(1 / R, 1 / (2 * w)); sagC[i] = (1 - Math.cos(k2 * w)) / k2; press[i] = 0.012 * w * w / R; }
          });
        } else if (list.every(C => !C.closed)) for (const C of list) r0 = Math.max(r0, 0.3 * C.L);
        // Front and back lie close together; for finding the direction the opening is held a little wider.
        const goal = pairs.map(([, b]) => { const v = this._get(X, b), n = this._get(N, b), D = Math.min(0.6 * r0, 1.2 * G.deep); v[2] = 0.4 * v[2] + (n[2] >= 0 ? D : -D); return v; }), src = pairs.map(([a]) => this._get(X, a));
        const { M, from, to } = this._fit(src, goal);
        if (G.arms.has(best) && Math.abs(M[1][2]) < 0.7 && Math.hypot(M[2][0], M[2][1]) > 0.3) {
          // A sleeve lies between front and back and points to neither; both sleeves hang alike.
          const s = M[1][0] < 0 ? 1 : -1; let f = Math.atan2(M[1][1], Math.abs(M[1][0])); if (G.hang !== undefined && Math.abs(G.hang - f) < 0.4) f = G.hang; else G.hang = f;
          M[1] = [-s * Math.cos(f), Math.sin(f), 0]; const o = [s * Math.sin(f), Math.cos(f), 0], t = dot(o, M[2]) < 0 ? -1 : 1; M[2] = o.map(v => v * t); M[0] = cross(M[1], M[2]);
        }
        this._moveMembers(list, [[1, 0, 0], [0, 1, 0], [0, 0, 1]], M, from, to); take(best);
      }
      // from now on it is one piece of work
      const main = comp[(group[0] || {}).id === undefined ? 0 : group[0].id]; if (G.main === undefined) G.main = main;
      for (const C of group) { const c = comp[C.id]; if (c === G.main) continue; for (const D of members[c]) { comp[D.id] = G.main; members[G.main].push(D); } members[c] = []; }
      this.linksOn = true; this.layered = true;
      const its = Math.round(clamp(2e6 / upto, 60, 240)); for (let k = 0; k < its; k += 10) this._relax(0, upto, 10, 0.5, 1);
      return its * upto;
    }
    /** The rotation and shift that carry one cloud of points best onto another (Horn's quaternions). */
    _fit(A, B) {
      const n = A.length, a = [0, 0, 0], b = [0, 0, 0]; for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { a[k] += A[i][k] / n; b[k] += B[i][k] / n; }
      const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; let size = 1e-9; for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) for (let q = 0; q < 3; q++) { const v = (A[i][k] - a[k]) * (B[i][q] - b[q]); S[k][q] += v; size += Math.abs(v); }
      const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = S, K = [[xx + yy + zz, yz - zy, zx - xz, xy - yx], [yz - zy, xx - yy - zz, xy + yx, zx + xz], [zx - xz, xy + yx, yy - xx - zz, yz + zy], [xy - yx, zx + xz, yz + zy, zz - xx - yy]];
      let q = [1, 0.01, 0.02, 0.03]; for (let it = 0; it < 400; it++) { const v = K.map((r, i) => r[0] * q[0] + r[1] * q[1] + r[2] * q[2] + r[3] * q[3] + size * q[i]), l = Math.hypot(...v); q = v.map(x => x / l); }
      const [s, x, y, z] = q, turn = v => { const c = cross([x, y, z], v), d = cross([x, y, z], c); return [0, 1, 2].map(k => v[k] + 2 * s * c[k] + 2 * d[k]); };
      return { M: [turn([1, 0, 0]), turn([0, 1, 0]), turn([0, 0, 1])], from: a, to: b };
    }

    // ------------------------------------------------------------------ seams and arrangement

    _bounds(list) {
      const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9], { X } = this;
      for (const C of list) for (let i = C.a; i <= C.b; i++) for (let k = 0; k < 3; k++) { const v = X[3 * i + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
      return { lo, hi };
    }

    /**
     * A strip whose cast-on edge is sewn to its bind-off (headband, cowl knitted sideways) is knitted flat and then
     * bent round into a hoop in one go: right side out, standing the way it is worn, seam at the back.
     */
    _rollUp() {
      const { X, N, U, Q, h, w } = this, I = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      for (const g of this.members) {
        if (!g.length || !g.every(C => C.kw > 0)) continue;
        let u = [0, 0, 0], f = [0, 0, 0]; for (const C of g) for (let i = C.a; i <= C.b; i++) { u = add(u, this._get(U, i), 1); f = add(f, this._get(N, i), 1); }
        this._moveMembers(g, this._frame(unit(u, [0, 1, 0]), unit(f, [0, 0, 1])), I, [0, 0, 0], [0, 0, 0]);
        const b = this._bounds(g), around = b.hi[1] - b.lo[1] + h, R = Math.max(around / TAU, 0.5 * w), z0 = (b.lo[2] + b.hi[2]) / 2;
        for (const C of g) for (let i = C.a; i <= C.b; i++) {
          const a = 3 * i, t = (X[a + 1] - b.lo[1]) / R, c = Math.cos(t), s = Math.sin(t), q = Math.max(0.2 * R, R + X[a + 2] - z0);
          X[a + 1] = X[a]; X[a] = q * s; X[a + 2] = -q * c;
          for (const A of [N, U, Q]) { const x = A[a], y = A[a + 1], z = A[a + 2]; A[a] = y * c + z * s; A[a + 1] = x; A[a + 2] = y * s - z * c; }
          this.sagW[i] = (1 - Math.cos(C.kw * C.h)) / C.kw;
        }
      }
    }

    /** A long tube whose two ends are sewn together (a bracelet, an infinity cowl) is bent round into a ring, seam at the bottom. */
    _ringUp() {
      const { X, N, U, Q, sim, n, chainOf, comp } = this, links = sim.links || [];
      for (const g of this.members) {
        if (g.length < 8 || !g.every(C => C.closed)) continue;
        const line = g.slice().sort((a, b) => a.id - b.id), A = line[0], B = line[line.length - 1]; let tied = 0, R = 0;
        for (let k = 0; k + 1 < links.length; k += 2) { const a = links[k], b = links[k + 1]; if (!(a >= 0 && b >= 0 && a < n && b < n)) continue; const p = chainOf[a], q = chainOf[b]; if (comp[p] === comp[A.id] && comp[q] === comp[A.id] && Math.min(p, q) <= A.id + 1 && Math.max(p, q) >= B.id - 1) tied++; }
        if (tied < 0.5 * Math.min(A.n, B.n)) continue;
        for (const C of line) R = Math.max(R, C.R);
        let L = 0; const mid = [], at = []; for (const C of line) { const c = [0, 0, 0]; for (let i = C.a; i <= C.b; i++) for (let k = 0; k < 3; k++) c[k] += X[3 * i + k] / C.n; if (mid.length) L += len(add(c, mid[mid.length - 1], -1)); mid.push(c); at.push(L); }
        const big = (L + this.h) / TAU; if (big < 1.25 * R) continue;                            // too stout to bend
        (this.rings || (this.rings = [])).push(line);
        line.forEach((C, k) => {
          // Frame of the tube here, carried over to the same place on the ring.
          const t = unit(add(mid[Math.min(line.length - 1, k + 2)], mid[Math.max(0, k - 2)], -1), C.A), r = orth(t, [1, 0, 0]), s = cross(r, t);
          const f = at[k] / big, out = [-Math.sin(f), -Math.cos(f), 0], fwd = [-Math.cos(f), Math.sin(f), 0], z = cross(out, fwd);
          const turn = v => { const a = dot(v, r), b = dot(v, t), c = dot(v, s); return [0, 1, 2].map(e => out[e] * a + fwd[e] * b + z[e] * c); };
          for (let i = C.a; i <= C.b; i++) {
            this._set(X, i, add(out.map(v => v * big), turn(add(this._get(X, i), mid[k], -1)), 1)); for (const V of [N, U, Q]) this._set(V, i, turn(this._get(V, i)));
            this.sagW[i] = dot(this._get(N, i), out) * (1 - Math.cos(C.h / big)) * big;
          }
          C.A = fwd;
        });
      }
    }

    /** An even cord whose ends are sewn together settles as a circle; the seam must not become a hinge. */
    _roundRings() {
      const { X } = this;
      for (const line of this.rings || []) {
        const m = line.length, mid = line.map(C => { const c = [0, 0, 0]; for (let i = C.a; i <= C.b; i++) for (let k = 0; k < 3; k++) c[k] += X[3 * i + k] / C.n; return c; });
        const c = [0, 1, 2].map(k => mid.reduce((s, p) => s + p[k], 0) / m), R = mid.reduce((s, p) => s + Math.hypot(p[0] - c[0], p[1] - c[1]), 0) / m;
        line.forEach((C, q) => {
          const x = mid[q][0] - c[0], y = mid[q][1] - c[1], f = 0.35 * (R / Math.max(Math.hypot(x, y), 1e-6) - 1), z = 0.35 * (c[2] - mid[q][2]);
          for (let i = C.a; i <= C.b; i++) { X[3 * i] += x * f; X[3 * i + 1] += y * f; X[3 * i + 2] += z; }
        });
      }
    }

    /** Pieces joined only by seams are carried to each other as rigid bodies, in the orientation that fits best. */
    _placeSeamed() {
      const { sim, chainOf, comp, members, n } = this, links = sim.links || [], pairs = new Map();
      for (let k = 0; k + 1 < links.length; k += 2) {
        const a = links[k], b = links[k + 1]; if (!(a >= 0 && b >= 0 && a < n && b < n)) continue;
        const x = comp[chainOf[a]], y = comp[chainOf[b]]; if (x === y) continue;
        const key = x < y ? x + ',' + y : y + ',' + x; if (!pairs.has(key)) pairs.set(key, []); pairs.get(key).push(x < y ? [a, b] : [b, a]);
      }
      this.groups = [];
      const alive = members.map((m, i) => i).filter(i => members[i].length), size = i => members[i].reduce((s, C) => s + C.n, 0);
      const done = new Set(), order = alive.slice().sort((a, b) => size(b) - size(a) || a - b);
      const cube = []; // the 24 axis-aligned rotations, plainest first
      for (let a = 0; a < 3; a++) for (const s of [1, -1]) for (let b = 0; b < 3; b++) for (const t of [1, -1]) if (a !== b) { const r = [0, 0, 0], u = [0, 0, 0]; r[a] = s; u[b] = t; cube.push([r, u, cross(r, u)]); }
      cube.sort((p, q) => (q[1][1] - p[1][1]) || (q[0][0] - p[0][0]) || (q[2][2] - p[2][2]));
      const I = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      for (const root of order) {
        if (done.has(root)) continue;
        const group = [root]; done.add(root);
        for (;;) {
          // Next: the part with the most stitches sewn to what is already in place.
          let best = -1, bestPairs = null;
          for (const q of alive) if (!done.has(q)) { let l = []; for (const g of group) { const key = g < q ? g + ',' + q : q + ',' + g, p = pairs.get(key); if (p) l = l.concat(g < q ? p : p.map(z => [z[1], z[0]])); } if (l.length && (!bestPairs || l.length > bestPairs.length)) { best = q; bestPairs = l; } }
          if (best < 0) break;
          const ma = [0, 0, 0], mb = [0, 0, 0], N1 = bestPairs.length;
          for (const [a, b] of bestPairs) for (let k = 0; k < 3; k++) { ma[k] += this.X[3 * a + k] / N1; mb[k] += this.X[3 * b + k] / N1; }
          const box = this._bounds(members[best]), cb = box.lo.map((v, k) => (v + box.hi[k]) / 2 - mb[k]), G = this._bounds(group.flatMap(g => members[g])), cg = G.lo.map((v, k) => (v + G.hi[k]) / 2 - ma[k]);
          const span = len(add(G.hi, G.lo, -1)) + len(add(box.hi, box.lo, -1)) + 1e-6;
          let tops = 0; const TOP = 4; for (const [a, b] of bestPairs) if (this.seamSide[a] & TOP && this.seamSide[b] & TOP) tops++;
          let score = Infinity, pick = I;
          cube.forEach((M, idx) => {
            let e = 0, face = 0;
            for (const [a, b] of bestPairs) {
              const v = [this.X[3 * b] - mb[0], this.X[3 * b + 1] - mb[1], this.X[3 * b + 2] - mb[2]]; let nn = 0;
              for (let k = 0; k < 3; k++) { const q = M[0][k] * v[0] + M[1][k] * v[1] + M[2][k] * v[2], d = q - (this.X[3 * a + k] - ma[k]); e += d * d; nn += (M[0][k] * this.N[3 * b] + M[1][k] * this.N[3 * b + 1] + M[2][k] * this.N[3 * b + 2]) * this.N[3 * a + k]; }
              face += nn;
            }
            e = Math.sqrt(e / N1) / span; face /= N1;
            const c2 = [0, 1, 2].map(k => M[0][k] * cb[0] + M[1][k] * cb[1] + M[2][k] * cb[2]), apart = len(add(c2, cg, -1)) / span;
            // Shoulders (top to top) hang back to back; anything else opens out flat, away from its neighbour.
            const s = e + (tops > 0.5 * N1 ? 0.12 * (1 + face) + 0.02 * (1 - M[1][1]) : -0.12 * apart) + idx * 1e-6;
            if (s < score) { score = s; pick = M; }
          });
          // A hair of depth so that facing layers start on their own side.
          const z = add([0, 0, 0], ma, 1); if (pick[2][2] < 0) { z[2] -= 1.8 * this.w; this.layered = true; }
          this._moveMembers(members[best], I, pick, mb, z); done.add(best); group.push(best);
        }
        this.groups.push(group.flatMap(g => members[g]));
      }
    }

    /** Stand every finished group upright, centred, on y = 0, side by side in the order they were knitted. */
    _arrange() {
      const groups = this.groups.slice().sort((a, b) => Math.min(...a.map(C => C.a)) - Math.min(...b.map(C => C.a))), I = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      const boxes = [];
      for (const g of groups) { this._turnGroup(g); boxes.push(this._bounds(g)); }
      const pad = 3, total = boxes.reduce((s, b) => s + b.hi[0] - b.lo[0], 0) + pad * (groups.length - 1); let x = -total / 2;
      groups.forEach((g, k) => { const b = boxes[k]; this._moveMembers(g, I, I, [b.lo[0], b.lo[1], (b.lo[2] + b.hi[2]) / 2], [x, 0, 0]); x += b.hi[0] - b.lo[0] + pad; });
      this.groups = groups;
    }

    /** Turn a group the way it is worn: sock foot down, sleeves to the sides, neck up. */
    _turnGroup(g) {
      const I = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], { X } = this;
      if (this.garment && g.some(C => this.garment.placed.has(this.sim.piece[C.a]))) return;     // made up the way it is worn
      if (!g.some(C => C.closed)) {
        // Flat work: right side to the front, wales upright on average.
        let u = [0, 0, 0], f = [0, 0, 0], t = 0; for (const C of g) for (let i = C.a; i <= C.b; i++) { u = add(u, this._get(this.U, i), 1); f = add(f, this._get(this.N, i), 1); t++; }
        if (len(u) > 0.25 * t && len(f) > 0.4 * t) this._moveMembers(g, this._frame(u, f), I, [0, 0, 0], [0, 0, 0]);
        return;
      }
      // Which openings are there? A free round that is still open, at the start or the end of a tube.
      // (A tube that began with a few picked up stitches ends with as many beyond its last full round: they are part of the rim.)
      const kids = new Set(g.map(C => C.par)), isParent = new Set();
      for (const C of g) if (C.par >= 0 && (C.closed || kids.has(C.id) || C.n > 0.34 * this.chains[C.par].n)) isParent.add(C.par);
      const ends = [];
      for (const C of g) if (C.closed) {
        const start = !C.parents, end = !isParent.has(C.id); if (!start && !end) continue;
        let c = [0, 0, 0], u = [0, 0, 0]; for (let i = C.a; i <= C.b; i++) c = add(c, this._get(X, i), 1 / C.n);
        for (let i = C.a; i <= C.b; i++) u = add(u, cross(add(this._get(X, i), c, -1), add(this._get(X, i < C.b ? i + 1 : C.a), c, -1)), 0.5 * C.dir);
        ends.push({ start, out: unit(u.map(v => start ? -v : v)), R: C.R, C });
      }
      const open = ends.filter(e => e.R > 3 * this.w && !this._closedOff(e.C));
      const widest = open.reduce((t, e) => Math.max(t, e.R), 0), wide = open.filter(e => e.R > 0.45 * widest);      // the few stitches a toe begins with are no opening
      if (this.orient === 'auto') {
        let up = null;
        const starts = open.filter(e => e.start), stops = open.filter(e => !e.start);
        if (starts.length === 1 && stops.length >= 3) up = starts[0].out;                         // top-down sweater: neck up
        else if (wide.length === 1 && this._bent(g)) up = wide[0].out;                            // sock: cuff up
        if (up && up[1] < 0.985) {
          const u = unit(up), side = Math.abs(u[1]) > 0.95 ? [1, 0, 0] : orth(u, cross(u, [0, 1, 0])), f = cross(side, u);
          const to = Math.abs(u[1]) > 0.95 ? [[1, 0, 0], [0, 1, 0], [0, 0, 1]] : [[0, 0, 1], [0, 1, 0], [-1, 0, 0]];
          this._moveMembers(g, [side, u, f], to, [0, 0, 0], [0, 0, 0]); this.flipped = true;
        }
      }
      if (!this.flipped) {                                     // the wales as a whole point up
        let u = [0, 0, 0], t = 0; for (const C of g) for (let i = C.a; i <= C.b; i++) { u = add(u, this._get(this.U, i), 1); t++; }
        if (len(u) > 0.4 * t && unit(u)[1] < 0.9999) { const v = unit(u); this._moveMembers(g, this._frame(v, [0, 0, 1]), I, [0, 0, 0], [0, 0, 0]); }
      }
      // Look along the short side: sleeves and feet spread left and right.
      let mx = 0, mz = 0, t = 0; for (const C of g) for (let i = C.a; i <= C.b; i++) { mx += X[3 * i]; mz += X[3 * i + 2]; t++; } mx /= t; mz /= t;
      let xx = 0, zz = 0, xz = 0; for (const C of g) for (let i = C.a; i <= C.b; i++) { const a = X[3 * i] - mx, b = X[3 * i + 2] - mz; xx += a * a; zz += b * b; xz += a * b; }
      const spread = Math.hypot(xx - zz, 2 * xz) / Math.max(xx + zz, 1e-9);
      if (spread > 0.12) { const f = 0.5 * Math.atan2(2 * xz, xx - zz), c = Math.cos(f), s = Math.sin(f); this._moveMembers(g, [[c, 0, s], [0, 1, 0], [-s, 0, c]], I, [0, 0, 0], [0, 0, 0]); }
    }
    /** Does the longest tube of the group turn a corner, the way a sock does at the heel? */
    _bent(g) {
      const cl = g.filter(C => C.closed); if (cl.length < 24) return false;
      const mid = C => { let c = [0, 0, 0]; for (let i = C.a; i <= C.b; i++) c = add(c, this._get(this.X, i), 1 / C.n); return c; };
      const line = []; for (let C = cl[cl.length - 1]; C; C = C.par >= 0 ? this.chains[C.par] : null) if (C.closed) line.push(C);
      if (line.length < 24) return false;
      // A block of rows worked to and fro over part of the round, rounds before and after it: a heel.
      const first0 = line[line.length - 1], last0 = line[0], round = Math.max(...line.map(C => C.n));
      const heel = g.filter(C => !C.closed && C.id > first0.id && C.id < last0.id && C.n < 0.7 * round);
      if (heel.length >= 10 && Math.max(...heel.map(C => C.n)) > 0.25 * round) return true;
      const q = line.length >> 2, first = add(mid(line[line.length - 1 - q]), mid(line[line.length - 1]), -1), last = add(mid(line[0]), mid(line[q]), -1);
      return len(first) > 0.8 * this.w && len(last) > 0.8 * this.w && dot(unit(first), unit(last)) < 0.87;
    }
    /** Is this end round pulled shut or grafted together? */
    _closedOff(C) {
      if (this.sim.flags[C.a] & F.DRAWN) return true;
      if (!this.linked) { this.linked = new Uint8Array(this.n); for (const i of this.sim.links || []) if (i >= 0 && i < this.n) this.linked[i] = 1; }
      let k = 0; for (let i = C.a; i <= C.b; i++) k += this.linked[i]; return k > 0.5 * C.n;
    }

    // ------------------------------------------------------------------ 4. relaxation

    /** Generator: the whole layout, yielding progress 0..1 often enough for a UI to breathe. */
    * run() {
      const { n } = this; if (!n) return;
      for (const f of this._grow()) yield 0.45 * f;
      if (this.garment) this._makeUp(n);
      this._rollUp(); this._ringUp();
      this._placeSeamed();
      yield 0.46;
      this.linksOn = true;
      const seams = this.ca.length > this.links0;
      let its = Math.round(clamp(5e6 / n, 180, 900) * (0.35 + 1.1 * this.quality)); if (seams) its = Math.round(its * 1.4) + 60;
      const chunk = Math.max(2, Math.floor(40000 / n));
      for (let k = 0; k < its; k += chunk) {
        const t = k / its; if (t < 0.62 && this.drops.length) this._drawOut(chunk);
        this._relax(0, n, Math.min(chunk, its - k), 0.6 - 0.1 * t, 1.6 - 0.4 * t); if (this.mode === 'stretch') this._press(chunk); if (this.rings) this._roundRings(); yield 0.46 + 0.4 * t;
      }
      this._arrange();
      if (this.mode === 'hang') {
        this._hang(); const more = Math.round(its * 0.8);
        for (let k = 0; k < more; k += chunk) { this._relax(0, n, Math.min(chunk, more - k), 0.25, 0.8); yield 0.86 + 0.12 * k / more; }
        this._recentre();
      }
      this._heal();
      yield 1;
    }

    /** The blocking board: flat pieces are smoothed down onto their plane. */
    _press(iterations) {
      const f = Math.pow(0.985, iterations);
      for (const g of this.groups) {
        if (g.some(C => C.closed || (this.garment && this.garment.placed.has(this.sim.piece[C.a])) || C.k || C.kw || C.frill || C.wedge >= 0)) continue;
        let z = 0, t = 0; for (const C of g) for (let i = C.a; i <= C.b; i++) { z += this.X[3 * i + 2]; t++; } z /= t;
        for (const C of g) for (let i = C.a; i <= C.b; i++) this.X[3 * i + 2] = z + (this.X[3 * i + 2] - z) * f;
      }
    }

    /** Pin the top edge like washing on a line and let the weight of the fabric draw it down. */
    _hang() {
      const { n, X, h } = this; this.pinned = new Uint8Array(n); let tall = 0;
      for (const g of this.groups) {
        const b = this._bounds(g), top = b.hi[1], tol = 1.3 * h; tall = Math.max(tall, top - b.lo[1]);
        const near = []; for (const C of g) for (let i = C.a; i <= C.b; i++) if (X[3 * i + 1] > top - tol) near.push(i);
        const lo = Math.min(...near.map(i => X[3 * i])), hi = Math.max(...near.map(i => X[3 * i])), pegs = Math.max(1, Math.round((hi - lo) / 9));
        for (let p = 0; p <= pegs; p++) { const x = lo + (hi - lo) * p / pegs; for (const i of near) if (Math.abs(X[3 * i] - x) < 0.8 * this.w) this.pinned[i] = 1; }
      }
      // Top wales carry about 10% of stretch, fading to nothing at the hem.
      this.gravity = 0.09 * h * 0.45 / Math.max(8, tall / h);
    }
    _recentre() { const I = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], b = this._bounds(this.chains); this._moveMembers(this.chains, I, I, [(b.lo[0] + b.hi[0]) / 2, b.lo[1], (b.lo[2] + b.hi[2]) / 2], [0, 0, 0]); }

    /** Last line of defence: a stitch that is not finite takes the place of its neighbours. */
    _heal() {
      const { X, n } = this;
      for (let i = 0; i < n; i++) if (!Number.isFinite(X[3 * i] + X[3 * i + 1] + X[3 * i + 2])) {
        const j = [this.cp[i], this.np[i] ? this.sp[5 * i] : -1, i - 1].find(q => q >= 0 && Number.isFinite(X[3 * q] + X[3 * q + 1] + X[3 * q + 2]));
        for (let k = 0; k < 3; k++) X[3 * i + k] = j >= 0 ? X[3 * j + k] + (k === 1 ? 0.1 * this.h : 0) : 0;
      }
    }

    // ------------------------------------------------------------------ 5. relief and output

    /** Out-of-plane offset of every stitch along its normal, in cm. Depends only on the pattern. */
    _relief() {
      if (this.relief) return this.relief;
      const { sim, n, w, h, cp, cn, sp, np, ch, V, H, chainOf, chains } = this, face = sim.face, layer = sim.layer, type = sim.type, out = new Float64Array(n);
      const depth = this.mode === 'stretch' ? 0.45 : 1;
      const mean = (i, prev, next, k) => { let s = face[i], t = 1, a = i, b = i; while (k-- > 0) { a = a >= 0 ? prev(a) : -1; b = b >= 0 ? next(b) : -1; if (a >= 0) { s += face[a]; t++; } if (b >= 0) { s += face[b]; t++; } } return s / t; };
      const L = q => cp[q], R = q => cn[q], D = q => np[q] ? sp[5 * q] : -1, U = q => ch[q];
      for (let i = 0; i < n; i++) {
        const mc = mean(i, L, R, 6), mw = mean(i, D, U, 2);
        out[i] += depth * w * (0.3 * V[i] * (face[i] - mc) * (Math.abs(mc) < 0.999 ? 1 : 0) - 0.15 * (1 - V[i]) * H[i] * (face[i] - mw));
        if (type[i] === T.BOBBLE) out[i] += 0.45 * w;
      }
      const rope = this._cables(); if (rope) for (let i = 0; i < n; i++) out[i] += rope.lift[i];
      // Free stockinette edges curl: the sides to the back, top and bottom to the front.
      const free = i => !this._isLinked(i) && this.mode === 'relax' && !this.layered;   // layers lie flat on each other
      for (const C of chains) {
        if (!C.closed && C.n >= 12 && !C.k) for (const [end, step] of [[C.a, 1], [C.b, -1]]) if (free(end)) for (let k = 0; k < 4; k++) { const i = end + step * k; out[i] -= face[i] * 0.55 * w * V[i] * H[i] * Math.pow(1 - k / 4, 2); }
        const freeBottom = !C.parents && C.n >= 10, freeTop = type[C.a] === T.BINDOFF && C.n >= 10;
        if (freeBottom || freeTop) for (let i = C.a; i <= C.b; i++) if (free(i)) {
          let q = i, f = 0; const step = freeBottom ? U : D, s = step(i); if (s >= 0) f = V[s] * H[s] * face[s];
          for (let k = 0; k < 4 && q >= 0; k++) { out[q] += f * 0.5 * w * Math.pow(1 - k / 4, 2); q = step(q); }
        }
      }
      const lim = 0.9 * w; for (let i = 0; i < n; i++) out[i] = clamp(out[i], -lim, lim);
      return this.relief = out;
    }
    /**
     * A cable is crossed in a single row, but the strands take several rows to get to their new places: the wales run
     * slantwise from well below the crossing to well above it, and pass over each other in the middle. The solver knows
     * only the undisturbed surface; here each strand gets its sideways shift (side), its slant and its height (lift).
     */
    _cables() {
      if (this.rope !== undefined) return this.rope; this.rope = null;
      const { sim, n, w, h, np, sp, par, ch, rc, dir, cross: cr } = this, layer = sim.layer;
      const type = sim.type, used = sim.consumedBy, hole = i => type[i] === T.YO && !(used[i] >= 0 && used[i] < n && type[used[i]] === T.BRIOCHE);
      let any = false; for (let i = 0; i < n && !any; i++) any = layer[i] !== 0 || hole(i); if (!any) return null;
      const side = new Float32Array(n), slant = new Float32Array(n), lift = new Float32Array(n), FAR = 4;
      const below = i => np[i] ? (layer[i] ? par[5 * i] : sp[5 * i]) : -1;
      const count = (i, next) => { let k = 0; while (i >= 0 && k <= 2 * FAR && !layer[i]) { k++; i = next(i); } return i >= 0 && layer[i] ? Math.max(1, k / 2) : Math.min(FAR, k); };
      for (let i = 0; i < n; i++) if (layer[i] && np[i]) {
        const off = cr[i] * (rc[i] || w) * (dir[i] < 0 ? -1 : 1) * 0.84, p = par[5 * i];
        const up = Math.min(FAR, 1 + count(ch[i], q => ch[q])), down = Math.min(FAR, count(p, below)), top = (layer[i] > 0 ? 0.62 : -0.42) * w;
        const put = (q, r) => {                                  // r: rows above the middle of the crossing
          const W = r > 0 ? up : down, u = clamp(r / W, -1, 1), S = 0.5 + 0.75 * (u - u * u * u / 3), dS = 0.75 * (1 - u * u) / W;
          side[q] += off * (r > 0 ? 1 - S : -S); slant[q] -= off * dS / h; const b = 1 - u * u; lift[q] += top * b;
        };
        let q = i; for (let r = 0.5; q >= 0 && r < up; r++) { put(q, r); q = ch[q]; if (q >= 0 && layer[q]) break; }
        q = p; for (let r = -0.5; q >= 0 && -r < down; r--) { put(q, r); if (layer[q]) break; q = below(q); }
      }
      // The stitches next to a crossing are drawn in where the strands leave their outer places.
      for (let i = 0; i < n;) {
        if (!layer[i]) { i++; continue; } let e = i; while (e + 1 < n && layer[e + 1] && this.cp[e + 1] === e) e++;
        for (const [from, next, s] of [[this.cp[i], this.cp, dir[i] < 0 ? -1 : 1], [this.cn[e], this.cn, dir[i] < 0 ? 1 : -1]]) for (let k = 0, q = from; k < 3 && q >= 0 && !layer[q]; k++, q = next[q]) {
          const d = s * w * [0.34, 0.2, 0.09][k]; side[q] += d; const p = np[q] ? sp[5 * q] : -1, c = ch[q];
          if (p >= 0 && !layer[p]) { side[p] += 0.95 * d; const g = np[p] ? sp[5 * p] : -1; if (g >= 0 && !layer[g]) side[g] += 0.5 * d; } if (c >= 0 && !layer[c]) side[c] += 0.55 * d;
        }
        i = e + 1;
      }
      // Strands that part company would leave a ladder between them; neighbours never get further apart than the yarn allows.
      const cp = this.cp, near = []; for (let i = 0; i < n; i++) if (cp[i] >= 0 && (lift[i] || lift[cp[i]] || side[i])) near.push(i);
      for (let it = 0; it < 6; it++) for (const i of near) {
        const j = cp[i], s = dir[i] < 0 ? 1 : -1, d = rc[i] + s * (side[j] - side[i]), mates = lift[i] * lift[j] > 0, most = (mates ? 1.2 : 1.12) * w, least = mates ? 0.68 * w : -9;
        const e = d > most ? d - most : d < least ? d - least : 0; if (e) { side[i] += 0.4 * e * s; side[j] -= 0.4 * e * s; }
      }
      // A yarn over stands open: the stitches on either side of it, and those above them, are drawn back a little.
      const back = (q, d) => { if (q >= 0 && !hole(q)) { side[q] += d * w; const c = ch[q]; if (c >= 0) side[c] += 0.45 * d * w; } };
      for (let i = 0; i < n; i++) if (hole(i)) {
        const s = dir[i] < 0 ? 1 : -1, a = this.cp[i], b = this.cn[i];      // s: cp[i] is to the right of i
        back(a, 0.34 * s); back(b, -0.34 * s); if (a >= 0) back(this.cp[a], 0.18 * s); if (b >= 0) back(this.cn[b], -0.18 * s);
      }
      for (let i = 0; i < n; i++) if (!layer[i]) side[i] = clamp(side[i], -2.5 * w, 2.5 * w);
      return this.rope = { side, slant, lift };
    }
    _isLinked(i) { if (!this.linked) { this.linked = new Uint8Array(this.n); for (const k of this.sim.links || []) if (k >= 0 && k < this.n) this.linked[k] = 1; } return !!this.linked[i]; }

    /**
     * Build the public Layout from the current state. pos is the surface of the fabric; shift is how far the yarn of a
     * stitch lies to the side of it in that surface (cable strands on their way across, edges of yarn over holes).
     */
    layout() {
      const { n, X } = this, pos = new Float32Array(3 * n), nrm = new Float32Array(3 * n), up = new Float32Array(3 * n), right = new Float32Array(3 * n), strain = new Float32Array(n), shift = new Float32Array(3 * n);
      const out = { pos, nrm, up, right, strain, shift, bounds: { min: [0, 0, 0], max: [0, 0, 0] }, size: { w: 0, h: 0, d: 0 }, flipped: this.flipped, mode: this.mode };
      if (!n) return out;
      const { N, U, Q } = this, relief = this._relief(), rope = this._cables();
      this._frames(0, n); this._frames(0, n);
      for (let i = 0; i < n; i++) {
        const a = 3 * i; let nx = N[a], ny = N[a + 1], nz = N[a + 2], l = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (!(l > 1e-6)) { nx = 0; ny = 0; nz = 1; l = 1; } nx /= l; ny /= l; nz /= l;
        pos[a] = X[a] + nx * relief[i]; pos[a + 1] = X[a + 1] + ny * relief[i]; pos[a + 2] = X[a + 2] + nz * relief[i];
        nrm[a] = nx; nrm[a + 1] = ny; nrm[a + 2] = nz;
        let ux = U[a], uy = U[a + 1], uz = U[a + 2];
        if (rope && (rope.slant[i] || rope.side[i])) {             // the strands of a cable, the edges of a hole
          const t = clamp(rope.slant[i], -1.2, 1.2), s = rope.side[i];
          ux += Q[a] * t; uy += Q[a + 1] * t; uz += Q[a + 2] * t; shift[a] = Q[a] * s; shift[a + 1] = Q[a + 1] * s; shift[a + 2] = Q[a + 2] * s;
        }
        let d = ux * nx + uy * ny + uz * nz; ux -= d * nx; uy -= d * ny; uz -= d * nz; l = Math.sqrt(ux * ux + uy * uy + uz * uz);
        if (!(l > 1e-4)) { const o = orth([nx, ny, nz], [0, 1, 0]); ux = o[0]; uy = o[1]; uz = o[2]; l = 1; }
        ux /= l; uy /= l; uz /= l; up[a] = ux; up[a + 1] = uy; up[a + 2] = uz;
        right[a] = uy * nz - uz * ny; right[a + 1] = uz * nx - ux * nz; right[a + 2] = ux * ny - uy * nx;
      }
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { const v = pos[3 * i + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
      out.bounds = { min: lo, max: hi }; out.size = { w: hi[0] - lo[0], h: hi[1] - lo[1], d: hi[2] - lo[2] };
      // Strain: mean relative stretch of the yarn paths meeting in a stitch.
      const cnt = new Float32Array(n), { ca, cb, cr0, cstruct } = this;
      for (let c = 0; c < this.links0; c++) if (cstruct[c]) {
        const a = 3 * ca[c], b = 3 * cb[c], e = Math.sqrt((X[a] - X[b]) ** 2 + (X[a + 1] - X[b + 1]) ** 2 + (X[a + 2] - X[b + 2]) ** 2) / cr0[c] - 1;
        strain[ca[c]] += e; strain[cb[c]] += e; cnt[ca[c]]++; cnt[cb[c]]++;
      }
      for (let i = 0; i < n; i++) strain[i] = cnt[i] ? clamp(strain[i] / cnt[i], -1, 3) : 0;
      return out;
    }
  }

  // -------------------------------------------------------------------- live tugging

  /**
   * A settled cloth that can be pulled about. The fabric remembers its resting shape (weak springs to `home`). The
   * grabbed stitch follows the hand and the resting shape round it comes along, less and less with the distance along
   * the fabric. The harder the pull, the wider the part that comes along, so that the cloth gives way like cloth and is
   * never folded over or torn; the stitches in between settle by the same physics as always.
   */
  class Relaxer {
    constructor(cloth) {
      this.cloth = cloth; const n = cloth.n;
      this.home = Float64Array.from(cloth.X); this.old = Float64Array.from(cloth.X); this.vel = new Float64Array(3 * n); this.mark = new Float64Array(3 * n);
      this.dist = new Float64Array(n); this.cool = 1;   // way from the hand along the fabric; 0..1 how far a released fabric has calmed down
      this.id = -1; this.pull = [0, 0, 0]; this.want = [0, 0, 0]; this.from = [0, 0, 0]; this.patch = null; this.moving = 0;
      const b = n ? cloth._bounds(cloth.chains) : { lo: [0, 0, 0], hi: [0, 0, 0] };
      this.reach = Math.max(2, 0.55 * len(add(b.hi, b.lo, -1)));
      this.gravity = cloth.gravity;
    }
    /** Take hold of stitch `id`. A point close to the stitch is where the hand is; a distant one is where it should go. */
    grab(id, p) {
      const c = this.cloth; id |= 0; if (!(id >= 0 && id < c.n)) return;
      if (c.pinned) c.gravity = this.gravity;
      this.id = id;
      const now = c._get(c.X, id), hand = this._point(p, now), far = len(add(hand, now, -1)) > 2.5 * c.w;
      this.from = far ? now : hand; this.want = [0, 0, 0]; this.pull = [0, 0, 0];
      // The patch under the fingers: stitches within three steps, fading outward.
      const seen = new Map([[id, 0]]); let ring = [id];
      for (let d = 1; d <= 3; d++) { const next = []; for (const i of ring) for (const j of [c.cp[i], c.cn[i], c.ch[i], c.np[i] ? c.sp[5 * i] : -1]) if (j >= 0 && !seen.has(j)) { seen.set(j, d); next.push(j); } ring = next; }
      this.patch = [...seen].map(([i, d]) => ({ i, k: [0.9, 0.5, 0.2, 0.07][d], x: c._get(c.X, i) }));
      this._measure(id);
      this.cool = 0; this.moving = 1; if (far) this.move(hand);
    }
    /** How far is every stitch from the hand? Straight through the air, or along the fabric if that is much further. */
    _measure(id) {
      const { cloth: c, dist, home } = this, { n, cp, cn, sp, np, ch, w } = c, links = c.sim.links || [];
      if (!this.sewn) { this.sewn = new Map(); for (let k = 0; k + 1 < links.length; k += 2) { const a = links[k], b = links[k + 1]; if (!(a >= 0 && b >= 0 && a < n && b < n)) continue; for (const [x, y] of [[a, b], [b, a]]) { if (!this.sewn.has(x)) this.sewn.set(x, []); this.sewn.get(x).push(y); } } }
      // Buckets of a quarter stitch: every stitch is settled in order of its distance.
      dist.fill(Infinity); dist[id] = 0; const buckets = [[id]], cell = 0.25 * w;
      for (let k = 0; k < buckets.length; k++) for (const i of buckets[k] || []) {
        const d = dist[i]; if (Math.floor(d / cell) !== k) continue;
        const go = j => { if (j < 0) return; const e = d + Math.max(1.01 * cell, Math.hypot(home[3 * i] - home[3 * j], home[3 * i + 1] - home[3 * j + 1], home[3 * i + 2] - home[3 * j + 2])); if (e < dist[j]) { dist[j] = e; const q = Math.floor(e / cell); (buckets[q] || (buckets[q] = [])).push(j); } };
        go(cp[i]); go(cn[i]); go(ch[i]); go(c.ch2[i]); for (let q = 0; q < np[i]; q++) go(sp[5 * i + q]); for (const j of this.sewn.get(i) || []) go(j);
      }
      const a = 3 * id; for (let i = 0; i < n; i++) dist[i] = Math.max(0.72 * dist[i], Math.hypot(home[3 * i] - home[a], home[3 * i + 1] - home[a + 1], home[3 * i + 2] - home[a + 2]));
    }
    move(p) {
      if (this.id < 0) return;
      const d = add(this._point(p, this.from), this.from, -1), l = len(d), r = this.reach, a = 0.6 * r;
      this.want = l > 1e-9 ? d.map(v => v / l * (l < a ? l : a + (r - a) * (1 - Math.exp((a - l) / (r - a))))) : [0, 0, 0];       // stays under the hand, then gets ever harder to pull
      this.moving = 1;
    }
    release() { if (this.id < 0) return; this.id = -1; this.patch = null; this.moving = 1; }
    _point(p, d) { return p && Number.isFinite(p[0] + p[1] + p[2]) ? [+p[0], +p[1], +p[2]] : d.slice(); }
    /** Advance the physics. Returns the largest net movement of a stitch per iteration, in cm. */
    step(iterations) {
      const c = this.cloth, { X, n } = c, { home, old, vel, mark } = this; if (!n) return 0;
      const count = Math.max(2, (iterations | 0) + (iterations & 1)), loose = this.id < 0, { dist } = this, lim = 0.5 * c.w;
      mark.set(X);
      for (let it = 0; it < count; it++) {
        if (loose) this.cool = Math.min(1, this.cool + 1 / 150);
        const cool = loose ? Math.pow(this.cool, 3) : 0;
        if (!loose) {
          // 1.54 pull / wide is the steepest gradient of the falloff: well below 1, so neighbours can never change places.
          const p = this.pull, wide = Math.max(5 * c.w, 0.32 * this.reach, 2.4 * len(p)), hold = 0.09;
          for (let i = 0; i < n; i++) {
            const t = dist[i] / wide, g = t < 1 ? (1 - t * t) * (1 - t * t) : 0;
            for (let k = 0; k < 3; k++) { const a = 3 * i + k, x = X[a]; let v = 0.6 * vel[a] + 0.25 * (x - old[a]); if (v > lim) v = lim; else if (v < -lim) v = -lim; vel[a] = v; old[a] = x; X[a] = x + v + (home[a] + p[k] * g - x - v) * hold; }
          }
        } else for (let a = 0; a < 3 * n; a++) {               // a little momentum gives the spring back its life
          const x = X[a]; let v = 0.6 * vel[a] + 0.25 * (x - old[a]); if (v > lim) v = lim; else if (v < -lim) v = -lim;
          vel[a] = v; old[a] = x; const hold = 0.04 + 0.96 * cool; X[a] = x + v * (1 - cool) + (home[a] - x - v * (1 - cool)) * hold;
        }
        if (it % 3 === 0) c._frames(0, n);
        c._bend(0, n, 0.3, 1); c._untangle(0, n);
        c._sew(n); c._project(0, c.links0, 0, (it & 1) === 1);
        if (this.patch) {
          const d = add(this.want, this.pull, -1), l = len(d), most = Math.max(0.8 * c.w, 0.12 * l); this.pull = add(this.pull, d, l > most ? most / l : 1);
          for (const q of this.patch) for (let k = 0; k < 3; k++) { const a = 3 * q.i + k; X[a] += (q.x[k] + this.pull[k] - X[a]) * q.k; }
        }
      }
      // Sweeps alternate in direction, so only the net travel over an even number of them means anything.
      let far = 0; for (let a = 0; a < 3 * n; a++) { const m = Math.abs(X[a] - mark[a]); if (m > far) far = m; }
      this.moving = far / count;
      if (loose && this.cool >= 1) { X.set(home); old.set(home); vel.fill(0); this.moving = 0; }      // exactly as it was
      return this.moving;
    }
    /** True when nothing visible is going to happen any more. */
    get settled() { return this.id < 0 && this.cool >= 1 && this.moving < 1e-3 * this.cloth.w; }
    layout() { return this.cloth.layout(); }
  }

  // -------------------------------------------------------------------- job host (runs in the worker, or on the page)

  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  /**
   * Executes the worker protocol against a `post` function. Work is cut into slices so that newer messages
   * (and, on the page, the UI) get their turn; a newer job silently replaces the one in progress.
   */
  function createHost(post, slice) {
    let job = 0, sim = null, relaxer = null, looping = false, seen = null, drawn = true;
    // MessageChannel is not throttled the way nested timers are.
    let wake = null; const chan = typeof MessageChannel !== 'undefined' && typeof window !== 'undefined' ? new MessageChannel() : null;
    if (chan) chan.port1.onmessage = () => { const w = wake; wake = null; if (w) w(); };
    const breathe = () => new Promise(r => { if (chan && !wake) { wake = r; chan.port2.postMessage(0); } else setTimeout(r, 0); });

    async function lay(id, mine, opts) {
      const cloth = new Cloth(sim, opts); let t = now();
      for (const f of cloth.run()) {
        if (now() - t > slice) { post({ id, type: 'progress', stage: 'shaping', f }); await breathe(); if (mine !== job) return; t = now(); }
      }
      const layout = cloth.layout(); relaxer = new Relaxer(cloth);
      post({ id, type: 'done', sim, layout }, [layout.pos.buffer, layout.nrm.buffer, layout.up.buffer, layout.right.buffer, layout.strain.buffer, layout.shift.buffer]);
    }
    async function run(m) {
      const mine = ++job; relaxer = null;
      try {
        if (m.cmd === 'run') {
          sim = null;
          post({ id: m.id, type: 'progress', stage: 'reading', f: 0 }); await breathe(); if (mine !== job) return;
          const program = KNIT.compile(String(m.text == null ? '' : m.text));
          post({ id: m.id, type: 'progress', stage: 'knitting', f: 0 }); await breathe(); if (mine !== job) return;
          sim = KNIT.simulate(program, m.opts || {});
          post({ id: m.id, type: 'progress', stage: 'shaping', f: 0 }); await breathe(); if (mine !== job) return;
        }
        if (!sim) throw new Error('There is nothing on the needles yet.');
        await lay(m.id, mine, m.opts);
      } catch (e) { if (mine === job) post({ id: m.id, type: 'error', message: String((e && e.message) || e) }); }
    }
    /** Stream poses at about 30 Hz until the fabric has come to rest. */
    async function loop() {
      if (looping) return; looping = true;
      try {
        while (relaxer) {
          const r = relaxer, t = now(); let k = 0;
          do { r.step(3); k++; } while (k < 4 && now() - t < slice);
          const l = r.layout(); drawn = false;
          post({ type: 'pose', pos: l.pos, nrm: l.nrm, up: l.up, right: l.right, strain: l.strain, shift: l.shift, bounds: l.bounds, size: l.size }, [l.pos.buffer, l.nrm.buffer, l.up.buffer, l.right.buffer, l.strain.buffer, l.shift.buffer]);
          if (r.settled) break;
          await new Promise(d => setTimeout(d, Math.max(4, 33 - (now() - t))));
          // A page that is slow to draw sets the pace: poses that pile up would leave the fabric trailing behind the hand.
          if (!drawn) await new Promise(d => { const late = setTimeout(d, 400); seen = () => { clearTimeout(late); d(); }; }); seen = null;
          if (r !== relaxer) continue;
        }
      } finally { looping = false; }
    }
    return function handle(m) {
      if (!m) return;
      if (m.cmd === 'run' || m.cmd === 'relayout') run(m);
      else if (m.cmd === 'cancel') job++;
      else if (m.cmd === 'drawn') { drawn = true; if (seen) seen(); }
      else if (relaxer && m.cmd === 'grab') { relaxer.grab(m.stitch, m.p); loop(); }
      else if (relaxer && m.cmd === 'move') { relaxer.move(m.p); loop(); }
      else if (relaxer && m.cmd === 'release') { relaxer.release(); loop(); }
    };
  }

  // -------------------------------------------------------------------- engine

  const HERE = typeof document !== 'undefined' && document.currentScript && document.currentScript.src ? document.currentScript.src.replace(/[^/]*$/, '') : '';

  /**
   * The whole text -> sim -> layout pipeline behind one promise API. It works in a web worker when the page is
   * allowed to start one and quietly moves to the main thread (in short slices) when it is not.
   * `baseUrl` is the folder that holds worker.js; by default the folder this script came from.
   */
  function createEngine(baseUrl) {
    let base = baseUrl == null ? HERE : String(baseUrl); if (base && !/\/$/.test(base)) base += '/';
    if (typeof location !== 'undefined') { try { base = new URL(base || './', typeof document !== 'undefined' ? document.baseURI : location.href).href; } catch (e) { /* keep as given */ } }
    const engine = { onPose: null, kind: 'starting' };
    let send = null, worker = null, queue = [], pending = null, nextId = 1, lastText = null, dead = false;

    const cancelled = () => Object.assign(new Error('Replaced by a newer request.'), { cancelled: true });
    function receive(m) {
      if (!m) return;
      if (m.type === 'pose') {
        const next = () => { if (send) send({ cmd: 'drawn' }); };
        try { if (engine.onPose && !pending) engine.onPose(m); } finally { if (typeof requestAnimationFrame === 'function' && !document.hidden) requestAnimationFrame(() => setTimeout(next, 0)); else next(); }
        return;
      }
      if (!pending || m.id !== pending.msg.id) return;
      if (m.type === 'progress') { if (pending.onProgress) pending.onProgress({ stage: m.stage, f: m.f }); return; }
      const p = pending; pending = null;
      if (m.type === 'done') p.resolve({ sim: m.sim, layout: m.layout }); else p.reject(new Error(m.message || 'The simulation stopped unexpectedly.'));
    }
    function useMain() {
      if (engine.kind === 'main' || dead) return;
      if (worker) { try { worker.terminate(); } catch (e) { /* already gone */ } worker = null; }
      engine.kind = 'main';
      const host = createHost(m => receive(m), 14); send = m => host(m);
      queue = []; if (pending) send(pending.msg);               // start the interrupted job over
    }
    /** Try the plain worker, then one started from a blob (pages with an opaque origin), then give up. */
    function start(attempt) {
      const canWork = typeof Worker !== 'undefined' && typeof location !== 'undefined' && location.protocol !== 'file:';
      if (!canWork || attempt > 1) return useMain();
      let w, done = false, timer = 0;
      const fail = () => { if (done) return; done = true; clearTimeout(timer); if (w) { w.onmessage = w.onerror = null; try { w.terminate(); } catch (e) { /* never started */ } } if (!dead) start(attempt + 1); };
      try {
        w = attempt === 0 ? new Worker(base + 'worker.js')
          : new Worker(URL.createObjectURL(new Blob(['self.KNIT_BASE=' + JSON.stringify(base) + ';importScripts(self.KNIT_BASE+"worker.js");'], { type: 'text/javascript' })));
      } catch (e) { return fail(); }
      timer = setTimeout(fail, 8000);
      w.onerror = e => { if (e && e.preventDefault) e.preventDefault(); if (done) useMain(); else fail(); };
      w.onmessage = e => {
        if (!done && e.data && e.data.type === 'ready') {
          done = true; clearTimeout(timer); if (dead) return w.terminate();
          worker = w; engine.kind = 'worker'; send = m => w.postMessage(m); const q = queue; queue = []; q.forEach(send); return;
        }
        receive(e.data);
      };
    }
    function request(msg, onProgress) {
      if (dead) return Promise.reject(new Error('The engine has been closed.'));
      if (pending) { const p = pending; pending = null; p.reject(cancelled()); }
      return new Promise((resolve, reject) => {
        pending = { msg, onProgress, resolve, reject };
        if (send) send(msg); else queue = [msg];
      });
    }
    engine.run = (text, opts, onProgress) => { lastText = text; return request({ id: nextId++, cmd: 'run', text, opts: opts || {} }, onProgress); };
    // Asking for another layout while the knitting is still under way simply starts over with the new options.
    engine.relayout = (opts, onProgress) => pending && pending.msg.cmd === 'run' ? engine.run(lastText, Object.assign({}, pending.msg.opts, opts), onProgress) : request({ id: nextId++, cmd: 'relayout', opts: opts || {} }, onProgress);
    engine.grab = (stitch, p) => { if (send && !pending) send({ cmd: 'grab', stitch, p: p && Array.from(p) }); };
    engine.move = p => { if (send && !pending) send({ cmd: 'move', p: p && Array.from(p) }); };
    engine.release = () => { if (send && !pending) send({ cmd: 'release' }); };
    engine.dispose = () => { dead = true; if (pending) { const p = pending; pending = null; p.reject(cancelled()); } if (worker) worker.terminate(); worker = null; send = null; };
    start(0);
    return engine;
  }

  // -------------------------------------------------------------------- public API

  /** Lay a finished Sim out in space. onProgress receives 0..1. */
  KNIT.layout = function layout(sim, opts, onProgress) {
    const cloth = new Cloth(sim, opts);
    for (const f of cloth.run()) if (onProgress) onProgress(f);
    return cloth.layout();
  };
  /** A settled cloth for live tugging: step(iterations), layout(), grab(id,p), move(p), release(). */
  KNIT.createRelaxer = function createRelaxer(sim, opts) {
    const cloth = new Cloth(sim, opts); for (const f of cloth.run()) void f;
    return new Relaxer(cloth);
  };
  KNIT.createEngine = createEngine;
  KNIT._createHost = createHost;   // used by worker.js
  KNIT._Cloth = Cloth;             // used by the tests
  if (typeof module !== 'undefined' && module.exports) module.exports = KNIT;
})();
