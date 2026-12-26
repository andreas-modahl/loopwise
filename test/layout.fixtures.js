// Hand-knitted Sim fixtures for the layout tests: a tiny two-needle knitting machine that follows the
// Sim contract, kept independent of app/js/machine.js so the cloth can be tested on its own.
(function () {
  'use strict';
  const T = { KNIT: 0, PURL: 1, CASTON: 2, YO: 3, DEC: 4, INC: 5, SLIP: 6, BINDOFF: 7, PICKUP: 8, BOBBLE: 9, WRAP: 10, KTBL: 11, BRIOCHE: 12 };
  const F = { TURN: 1, EDGE_L: 2, EDGE_R: 4, ROUND_START: 8, PURLISH: 16, SLIPPED_OVER: 32, JOIN: 64, DRAWN: 128, TWISTED: 256, CUT: 512, PASSED: 1024 };

  class Knitter {
    constructor(sts = 20, rows = 28) {
      this.gauge = { sts, rows };
      this.s = []; this.rows = []; this.pieces = []; this.links = []; this.held = {};
      this.L = []; this.R = [];           // left needle (next stitch first), right needle (newest last)
      this.dir = -1; this.last = -1; this.turned = false; this.round = false;
      this.piece('Piece');
    }
    piece(name) {
      if (this.pieces.length === 1 && !this.s.length) { this.pieces[0].name = name; return this; }
      this.pieces.push({ name, first: this.s.length, last: -1, round: false, edges: { left: [], right: [], top: [], bottom: [] } });
      this.L = []; this.R = []; this.dir = -1; this.last = -1; this.turned = false; this.round = false;
      return this;
    }
    make(type, face, parents, extra = {}) {
      const id = this.s.length;
      const st = Object.assign({ type, face, dir: this.dir, row: this.rows.length - 1, parents, prev: this.last, layer: 0, lean: 0, flags: 0, consumed: -1, piece: this.pieces.length - 1 }, extra);
      if (this.turned) { st.flags |= F.TURN; this.turned = false; }
      for (const p of parents) if (this.s[p].consumed < 0) this.s[p].consumed = id;
      this.s.push(st); this.last = id;
      return id;
    }
    begin(label) { this.rows.push({ piece: this.pieces.length - 1, label, first: this.s.length, last: -1, side: this.dir < 0 ? 'RS' : 'WS', round: this.round, line: 1, count: 0, text: '', shortRow: false }); }
    end() { const r = this.rows[this.rows.length - 1]; r.last = this.s.length - 1; r.count = this.L.length + this.R.length; if (r.last < r.first) this.rows.pop(); }
    castOn(n) { this.dir = 1; this.begin('Cast on'); for (let i = 0; i < n; i++) this.R.push(this.make(T.CASTON, 1, [])); this.end(); this.L = this.R.reverse(); this.R = []; this.dir = -1; this.turned = true; return this; }
    join() { this.round = true; this.pieces[this.pieces.length - 1].round = true; if (this.turned && this.s[this.last].type === T.CASTON) this.L.reverse(); this.turned = false; for (const id of this.L) if (this.s[id].type === T.CASTON) this.s[id].dir = -1; return this; }
    turn() { const l = this.R.reverse(); this.R = this.L.reverse(); this.L = l; this.dir = -this.dir; this.turned = true; return this; }
    op(o) {
      const L = this.L, R = this.R, rs = this.dir < 0, fk = rs ? 1 : -1;
      const take = k => { const a = L.splice(0, k); return rs ? a : a.slice().reverse(); };
      let m;
      if (o === 'k') R.push(this.make(rs ? T.KNIT : T.PURL, fk, take(1)));
      else if (o === 'p') R.push(this.make(rs ? T.PURL : T.KNIT, -fk, take(1)));
      else if (o === 'yo') R.push(this.make(T.YO, 1, []));
      else if (o === 'm1') R.push(this.make(T.INC, 1, []));
      else if (o === 'co') R.push(this.make(T.CASTON, 1, []));
      else if (o === 'kfb') { const p = L.shift(); R.push(this.make(T.INC, fk, [p])); R.push(this.make(T.INC, -fk, [p])); }
      else if (o === 'sl') R.push(L.shift());
      else if (o === 'k2tog' || o === 'ssk') R.push(this.make(T.DEC, fk, take(2), { lean: o === 'ssk' ? -1 : 1 }));
      else if (o === 'cdd') R.push(this.make(T.DEC, fk, take(3)));
      else if (o === 'bo') this.make(T.BINDOFF, fk, take(1));
      else if (o === 'w&t') { this.turn(); return false; }
      else if ((m = /^c(\d+)([fb])$/.exec(o))) {
        const c = Math.min(+m[1], L.length & ~1), half = c >> 1, p = L.splice(0, c), front = m[2] === 'f'; if (!c) return this.op('k');
        for (let i = 0; i < c; i++) { const first = i < half; R.push(this.make(T.KNIT, fk, [p[(i + half) % c]], { layer: first === front ? -1 : 1 })); }
      } else throw new Error('fixture op ' + o);
      return true;
    }
    /** Work a row: `body` is an op list repeated to the end, with optional fixed head and tail. */
    row(body, head = [], tail = []) {
      if (!this.L.length) { this.L = this.R; this.R = []; }
      this.begin((this.round ? 'Round ' : 'Row ') + this.rows.length);
      const go = list => { for (const o of list) { if (!this.L.length && !/^(yo|m1|co)$/.test(o)) return true; if (!this.op(o)) return false; } return true; };
      const need = tail.reduce((a, o) => a + (/k2tog|ssk/.test(o) ? 2 : o === 'cdd' ? 3 : /yo|m1|co/.test(o) ? 0 : 1), 0);
      let ok = go(head), guard = 0;
      if (ok && body.length) while (this.L.length > need && guard++ < 20000) if (!go(body)) { ok = false; break; }
      if (ok) go(tail);
      this.end();
      if (!this.round && ok && !this.L.length) this.turn();
      return this;
    }
    rowsOf(n, body, wsBody) { for (let i = 0; i < n; i++) this.row(this.dir < 0 || this.round ? body : (wsBody || body)); return this; }
    stockinette(n) { return this.rowsOf(n, ['k'], ['p']); }
    bindOff() { return this.row(['bo']); }
    hold(name, k) { this.held[name] = this.L.splice(0, k); return this; }
    resume(name) { this.L = this.held[name].slice(); this.R = []; this.last = -1; this.turned = false; this.dir = -1; return this; }
    pickUp(ids) { this.begin('Pick up'); for (const p of ids) this.R.push(this.make(T.PICKUP, 1, [p])); this.end(); return this; }
    draw() { for (const id of this.L.concat(this.R)) this.s[id].flags |= F.DRAWN; return this; }
    sim() {
      const n = this.s.length, S = this.s;
      const A = (C, f) => C.from(S, f);
      const col = new Int32Array(n);
      for (const r of this.rows) for (let i = r.first; i <= r.last; i++) col[i] = S[i].dir < 0 ? i - r.first : r.last - i;
      const parents = new Int32Array(5 * n).fill(-1);
      S.forEach((s, i) => s.parents.slice(0, 5).forEach((p, k) => { parents[5 * i + k] = p; }));
      this.pieces.forEach((p, k) => {
        p.last = (k + 1 < this.pieces.length ? this.pieces[k + 1].first : n) - 1;
        p.edges = { left: [], right: [], top: [], bottom: [] };
        for (const r of this.rows) if (r.piece === k) {
          const right = S[r.first].dir < 0 ? r.first : r.last, left = S[r.first].dir < 0 ? r.last : r.first;
          if (!r.round) { p.edges.left.push(left); p.edges.right.push(right); }
        }
        for (let i = p.first; i <= p.last; i++) { if (S[i].type === T.CASTON && !S[i].parents.length) p.edges.bottom.push(i); if (S[i].consumed < 0) p.edges.top.push(i); }
      });
      return {
        n, program: { title: 'fixture', gauge: this.gauge, yarns: [{ id: 'A', name: 'A', color: '#b5342c' }] },
        type: A(Uint8Array, s => s.type), face: A(Int8Array, s => s.face), dir: A(Int8Array, s => s.dir), row: A(Int32Array, s => s.row), col,
        piece: A(Uint16Array, s => s.piece), yarn: new Uint8Array(n), parents, prev: A(Int32Array, s => s.prev), consumedBy: A(Int32Array, s => s.consumed),
        layer: A(Int8Array, s => s.layer), lean: A(Int8Array, s => s.lean), flags: A(Uint16Array, s => s.flags), srcLine: new Int32Array(n),
        links: Int32Array.from(this.links.flat()), rows: this.rows, pieces: this.pieces, ops: S.map(() => 'k'), diagnostics: [], stats: {},
      };
    }
  }
  const rep = (a, n) => Array.from({ length: n }, () => a).flat();
  /** Sew edge a to edge b of (possibly different) pieces, spreading the shorter over the longer. */
  function sew(sim, a, b) { const n = Math.max(a.length, b.length), out = Array.from(sim.links); for (let i = 0; i < n; i++) out.push(a[Math.floor(i * a.length / n)], b[Math.floor(i * b.length / n)]); sim.links = Int32Array.from(out); return sim; }

  const fx = {
    stockinette: (c = 20, r = 28) => new Knitter().castOn(c).stockinette(r).sim(),
    rib22: () => new Knitter().castOn(40).rowsOf(28, ['k', 'k', 'p', 'p']).sim(),
    rib11: () => new Knitter().castOn(40).rowsOf(28, ['k', 'p']).sim(),
    garter: () => new Knitter().castOn(20).rowsOf(28, ['k']).sim(),
    seed: () => new Knitter().castOn(21).rowsOf(28, ['k', 'p']).sim(),
    bound: () => new Knitter().castOn(30).stockinette(30).bindOff().sim(),
    tiny: () => new Knitter().castOn(5).stockinette(4).sim(),
    one: () => new Knitter().castOn(1).stockinette(6).sim(),
    tube: (c = 60, r = 40) => new Knitter().castOn(c).join().rowsOf(r, ['k']).sim(),
    icord: () => new Knitter().castOn(4).join().rowsOf(50, ['k']).sim(),
    hat() {
      const k = new Knitter().castOn(88).join().rowsOf(10, ['k', 'k', 'p', 'p']).rowsOf(24, ['k']);
      for (let g = 9; g >= 0; g--) { k.row(rep(['k'], g).concat('k2tog')); if (g > 5) k.row(['k']); }
      return k.draw().sim();
    },
    heelCup() {               // a flat strip with a full short-row heel in the middle
      const k = new Knitter().castOn(30).stockinette(10);
      const sr = (n, st) => k.row([], rep([st], n).concat('w&t'));
      let len = 29; for (; len > 10; len--) sr(len, k.dir < 0 ? 'k' : 'p') && 0;
      for (; len < 30; len++) sr(len, k.dir < 0 ? 'k' : 'p');
      k.row([k.dir < 0 ? 'k' : 'p']);
      return k.stockinette(12).sim();
    },
    cable() {
      const k = new Knitter().castOn(24); const rs = [...rep(['p'], 6)], c = rep(['k'], 12), ws = [...rep(['k'], 6), ...rep(['p'], 12), ...rep(['k'], 6)];
      for (let i = 0; i < 4; i++) { k.row([], [...rs, ...c, ...rs]); k.row([], ws); k.row([], [...rs, ...c, ...rs]); k.row([], ws); k.row([], [...rs, 'c6f', 'c6b', ...rs]); k.row([], ws); k.row([], [...rs, ...c, ...rs]); k.row([], ws); }
      return k.sim();
    },
    triangle() { const k = new Knitter().castOn(5); for (let i = 0; i < 25; i++) { k.row(['k'], ['k', 'yo'], ['yo', 'k']); k.row(['p']); } return k.sim(); },
    shawl() { const k = new Knitter().castOn(5); for (let i = 0; i < 20; i++) { const half = (k.L.length - 5) / 2; k.row([], ['k', 'k', 'yo', ...rep(['k'], half), 'yo', 'k', 'yo', ...rep(['k'], half), 'yo', 'k', 'k']); k.row(['p']); } return k.sim(); },
    ruffle() { const k = new Knitter().castOn(24).stockinette(12); k.row(['kfb']); k.row(['p']); k.row(['kfb']); return k.stockinette(7).sim(); },
    lace() { const k = new Knitter().castOn(26); for (let i = 0; i < 14; i++) { k.row(['yo', 'k2tog'], ['k'], ['k']); k.row(['p']); } return k.sim(); },
    disc() { const k = new Knitter().castOn(8).join(); for (let g = 0; g < 14; g++) { k.row(rep(['k'], g).concat('kfb')); k.row(['k']); } return k.sim(); },
    panels() {
      const k = new Knitter().piece('Front').castOn(30).stockinette(40).bindOff(); k.piece('Back').castOn(30).stockinette(40).bindOff();
      const s = k.sim(), [f, b] = s.pieces; sew(s, f.edges.left, b.edges.right); sew(s, f.edges.right, b.edges.left); return s;
    },
    cushion() {
      const s = fx.panels(), [f, b] = s.pieces, top = e => e.edges.top.slice(), bot = e => e.edges.bottom.slice().reverse();
      sew(s, bot(f), bot(b).reverse()); return sew(s, top(f), top(b).reverse());
    },
    mitt() {                  // a hand with a thumb left on a holder
      const k = new Knitter(24, 32).castOn(44).join().rowsOf(14, ['k', 'k', 'p', 'p']).rowsOf(8, ['k']);
      for (let g = 1; g < 13; g += 2) { k.row([], [...rep(['k'], 22), 'm1', ...rep(['k'], g), 'm1', ...rep(['k'], 200)]); k.rowsOf(2, ['k']); }
      k.L = k.R; k.R = []; k.begin('Divide'); for (let i = 0; i < 22; i++) k.op('k'); k.hold('t', 13); k.op('co'); const u = k.last; while (k.L.length) k.op('k'); k.end();
      k.rowsOf(18, ['k']).bindOff(); k.resume('t'); k.begin('Thumb'); while (k.L.length) k.op('k'); k.end(); k.pickUp([u, u, u]); return k.rowsOf(9, ['k']).bindOff().sim();
    },
    threeNeedle() {           // two shoulders bound off together
      const k = new Knitter().piece('Front').castOn(16).stockinette(20), a = k.L.slice(); k.piece('Back').castOn(16).stockinette(20); const b = k.L.slice().reverse();
      k.begin('Three-needle bind-off'); k.turned = false; for (let i = 0; i < 16; i++) k.make(T.BINDOFF, 1, [b[15 - i], a[15 - i]].slice(0, 2)); k.end(); return k.sim();
    },
    sewnTube() { const s = new Knitter().castOn(44).stockinette(40).bindOff().sim(); return sew(s, s.pieces[0].edges.left, s.pieces[0].edges.right); },
    loose() { const k = new Knitter().piece('One').castOn(20).stockinette(20); k.piece('Two').castOn(12).stockinette(30); k.piece('Tube').castOn(30).join().rowsOf(16, ['k']); return k.sim(); },
    yoke() {                  // top-down round yoke -> body + two sleeves
      const k = new Knitter().castOn(64).join().rowsOf(6, ['k', 'k', 'p', 'p']);
      for (let g = 7; g < 21; g++) { k.row(rep(['k'], g).concat('m1', 'k')); k.row(['k']); k.row(['k']); }
      // 176 sts: back 52, sleeve 36, front 52, sleeve 36
      k.L = k.R; k.R = []; k.begin('Divide');
      const kn = n => { for (let i = 0; i < n; i++) k.op('k'); }, co = n => { for (let i = 0; i < n; i++) k.op('co'); };
      kn(26); k.hold('a', 36); co(8); const u1 = k.R.slice(-8); kn(52); k.hold('b', 36); co(8); const u2 = k.R.slice(-8); kn(26); k.end();
      k.rowsOf(50, ['k']).bindOff();
      for (const [h, u] of [['a', u1], ['b', u2]]) {
        k.resume(h); k.begin('Sleeve'); while (k.L.length) k.op('k'); k.end();
        k.pickUp(u.slice().reverse()); k.rowsOf(45, ['k']).bindOff();
      }
      return k.sim();
    },
    sock() {                  // cuff-down, flap and gusset
      const k = new Knitter(28, 38).castOn(56).join().rowsOf(12, ['k', 'p']).rowsOf(24, ['k']);
      k.L = k.R; k.R = []; const inst = k.L.splice(28); k.round = false;   // heel over the first 28
      for (let i = 0; i < 28; i++) k.dir < 0 ? k.row(['sl', 'k']) : k.row(['p'], ['sl']);
      const flapFirst = k.rows.length - 28;
      // heel turn
      const K = () => k.dir < 0 ? 'k' : 'p', D = () => k.dir < 0 ? 'ssk' : 'k2tog';
      k.row([], [...rep([K()], 16), D(), K(), 'w&t']); k.row([], [...rep([K()], 6), D(), K(), 'w&t']);
      for (let g = 7; k.L.length > g + 1; g++) k.row([], [...rep([K()], g), D(), ...(k.L.length > g + 2 ? [K()] : []), 'w&t']);
      if (k.dir > 0) k.row(['p']);
      k.row(['k']); if (k.dir > 0) { k.turn(); k.turned = false; } // back on the right side with the yarn at the left
      const flapRows = k.rows.slice(flapFirst, flapFirst + 28), left = [], right = [];
      for (const r of flapRows) (r.side === 'RS' ? left : right).push(r.last);
      const heel = k.L.length ? k.L : k.R; k.R = heel; k.L = [];
      k.round = true; k.turned = false; k.dir = -1;
      k.pickUp(left.slice().reverse()); k.L = inst; k.begin('Instep'); while (k.L.length) k.op('k'); k.end(); k.pickUp(right);
      const nHeel = heel.length, g = left.length; // needle: heel, gusset, instep, gusset
      let extra = k.R.length - 56;
      for (; extra > 0; extra -= 2) { k.row([], [...rep(['k'], nHeel + (extra >> 1) - 3), 'k2tog', 'k', ...rep(['k'], 28), 'k', 'ssk', ...rep(['k'], 200)]); k.row(['k']); }
      k.rowsOf(34, ['k']);
      while (k.R.length > 20) { const q = k.R.length / 2 - 3; k.row(['k', 'ssk', ...rep(['k'], q - 2 + 1 - 1), 'k2tog', 'k'].slice(0)); k.row(['k']); }
      const live = k.R; const s = k.sim(), links = Array.from(s.links); for (let i = 0; i < live.length >> 1; i++) links.push(live[i], live[live.length - 1 - i]); s.links = Int32Array.from(links); return s;
    },
    flatThenRound() { const k = new Knitter().castOn(50).stockinette(14); k.join(); return k.rowsOf(16, ['k']).sim(); },
    bottomUpYoke() {          // three tubes knitted apart, then joined in one round
      const k = new Knitter();
      const tube = (name, n, r) => { k.piece(name).castOn(n).join().rowsOf(r, ['k']); return k.R.slice(); };
      const s1 = tube('Sleeve 1', 40, 40), s2 = tube('Sleeve 2', 40, 40), body = tube('Body', 100, 45);
      k.L = [...body.slice(4, 46), ...s1.slice(4, 36), ...body.slice(54, 96), ...s2.slice(4, 36)]; k.R = []; k.row(['k']);
      for (let i = 0; i < 9; i++) { k.row(rep(['k'], 5).concat('k2tog')); k.row(['k']); k.row(['k']); }
      return k.bindOff().sim();
    },
    edgeBand() { const k = new Knitter().castOn(20).stockinette(40).bindOff(); const e = k.sim().pieces[0].edges.left.filter((_, i) => i % 4 !== 3); k.resume.call(Object.assign(k, { held: { x: [] } }), 'x'); k.pickUp(e); k.turn(); k.rowsOf(8, ['k', 'p']); return k.sim(); },
  };
  const out = { Knitter, fx, sew, rep, T, F };
  if (typeof module !== 'undefined' && module.exports) module.exports = out; else globalThis.FX = out;
})();
