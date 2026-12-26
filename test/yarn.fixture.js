/* Test fixture: a tiny stitch machine and an analytic layout, enough to exercise yarn.js and viewer.js on their own.
   FIX.knit({sts, round, colors, rows:[ 'k2 p2 ...' | fn(row, n) ], end}) -> Sim ; FIX.lay(sim, {garter}) -> Layout */
(function () {
  const FIX = globalThis.FIX = {};
  const T = { KNIT: 0, PURL: 1, CASTON: 2, YO: 3, DEC: 4, INC: 5, SLIP: 6, BINDOFF: 7, PICKUP: 8, BOBBLE: 9, WRAP: 10, KTBL: 11, BRIOCHE: 12 };
  // Rows are written as seen from the right side, from the RIGHT edge to the left. Tokens: k p tbl yo mb sl, k2tog ssk k3tog cdd p2tog, kfb, m1, cNf cNb, bo; suffix :B = colour index 1.
  FIX.knit = function (o) {
    const S = []; const rows = [], ops = []; let live = [];
    const add = (r, s) => { s.id = S.length; s.row = r; S.push(s); ops.push(s.op || 'k'); return s; };
    const round = !!o.round, piece = 0;
    let prev = -1;
    rows.push({ piece, label: 'Cast on', first: 0, side: 'RS', round, line: 1, text: 'cast on' });
    for (let i = 0; i < o.sts; i++) { live.push(add(0, { type: T.CASTON, face: 1, dir: round ? -1 : 1, parents: [], prev, flags: 0, x: round ? i : o.sts - 1 - i, op: 'co', yarn: 0 })); prev = S.length - 1; }
    if (!round) live.reverse();
    rows[0].last = S.length - 1; rows[0].count = live.length;
    o.rows.forEach((spec, ri) => {
      const r = rows.length, rs = round || ri % 2 === (o.ws ? 1 : 0);
      let toks = (typeof spec === 'function' ? spec(ri, live.length) : spec);
      if (typeof toks === 'string') { const base = toks.trim().split(/\s+/); toks = []; let need = live.length, q = 0; while (need > 0) { const t = base[q++ % base.length], u = uses(t); if (u > need) { toks.push('k'); need--; continue; } toks.push(t); need -= u; } }
      const list = [];   // built right to left: {parents, type...}
      let p = 0;
      for (let tk of toks) {
        let yarn = 0; const m = tk.split(':'); if (m[1]) yarn = m[1].charCodeAt(0) - 65; else if (o.yarnOf) yarn = o.yarnOf(ri); tk = m[0];
        const cable = /^c(\d+)([fb])$/.exec(tk);
        if (cable) {
          const N = +cable[1], h = N / 2, src = live.slice(p, p + N); p += N;
          for (let i = 0; i < N; i++) { const j = (i + h) % N; // stitches i of the result come from src j (crossed)
            // front cable: first h (right) stitches held in front, move left
            const fromRight = j < h; const front = cable[2] === 'f' ? fromRight : !fromRight;
            list.push({ type: T.KNIT, face: 1, parents: [src[j].id], layer: front ? 1 : -1, op: tk, yarn }); }
          continue;
        }
        const D = { k2tog: [2, 1, 1], ssk: [2, 1, -1], k3tog: [3, 1, 1], cdd: [3, 1, 0], p2tog: [2, -1, 1] }[tk];
        if (D) { let ps = live.slice(p, p + D[0]).map(s => s.id); p += D[0]; if (tk === 'k2tog' || tk === 'k3tog' || tk === 'p2tog') ps.reverse(); if (tk === 'cdd') ps = [ps[1], ps[0], ps[2]]; list.push({ type: T.DEC, face: D[1], lean: D[2], parents: ps, op: tk, yarn }); continue; }
        if (tk === 'yo') { list.push({ type: T.YO, face: 1, parents: [], op: tk, yarn }); continue; }
        if (tk === 'm1') { list.push({ type: T.INC, face: 1, parents: [], flags: 256, op: tk, yarn }); continue; }
        if (tk === 'sl') { list.push({ slip: live[p++] }); continue; }
        const s = live[p++]; if (!s) break;
        if (tk === 'kfb') { list.push({ type: T.KNIT, face: 1, parents: [s.id], op: tk, yarn }); list.push({ type: T.INC, face: 1, parents: [s.id], op: tk, yarn }); continue; }
        list.push({ type: { p: T.PURL, tbl: T.KTBL, mb: T.BOBBLE, bo: T.BINDOFF }[tk] || T.KNIT, face: tk === 'p' ? -1 : 1, parents: [s.id], op: tk, yarn });
      }
      rows.push({ piece, label: (round ? 'Round ' : 'Row ') + (ri + 1), first: S.length, side: rs ? 'RS' : 'WS', round, line: ri + 2, text: toks.slice(0, 12).join(' ') });
      const seq = rs ? list.map((s, i) => i) : list.map((s, i) => list.length - 1 - i); let first = true;
      for (const i of seq) {
        const s = list[i]; if (s.slip) { s.keep = s.slip; continue; }
        s.dir = rs ? -1 : 1; s.prev = S.length - 1; s.x = i; s.flags = (s.flags || 0) | (first && !round ? 1 : 0) | (first && round ? 8 : 0); first = false;
        add(r, s); s.parents.forEach(q => { S[q].cons = s.id; });
      }
      live = list.map(s => s.keep || s); live.forEach((s, i) => { s.xr = i; });
      rows[r].last = S.length - 1; rows[r].count = live.length;
      rows[r].order = live.map(s => s.id);
    });
    const n = S.length, sim = {
      n, program: { title: 'fixture', gauge: o.gauge || { sts: 20, rows: 28 }, yarns: (o.colors || ['#b5342c', '#f3ead8']).map((c, i) => ({ id: 'AB'[i], name: 'AB'[i], color: c })) },
      type: new Uint8Array(n), face: new Int8Array(n), dir: new Int8Array(n), row: new Int32Array(n), col: new Int32Array(n), piece: new Uint16Array(n), yarn: new Uint8Array(n),
      parents: new Int32Array(5 * n).fill(-1), prev: new Int32Array(n), consumedBy: new Int32Array(n).fill(-1), layer: new Int8Array(n), lean: new Int8Array(n), flags: new Uint16Array(n), srcLine: new Int32Array(n),
      links: new Int32Array(o.links || 0), rows, pieces: [{ name: 'Fixture', first: 0, last: n - 1, round, edges: { left: [], right: [], top: [], bottom: [] } }], ops, diagnostics: [], stats: { stitches: n }, _s: S, _o: o,
    };
    S.forEach((s, i) => {
      sim.type[i] = s.type; sim.face[i] = s.face; sim.dir[i] = s.dir; sim.row[i] = s.row; sim.col[i] = s.x; sim.yarn[i] = s.yarn || 0; s.parents.forEach((p, q) => { sim.parents[5 * i + q] = p; });
      sim.prev[i] = s.prev; sim.consumedBy[i] = s.cons === undefined ? -1 : s.cons; sim.layer[i] = s.layer || 0; sim.lean[i] = s.lean || 0; sim.flags[i] = s.flags || 0; sim.srcLine[i] = s.row + 1;
    });
    if (o.drawn) live.forEach(s => { sim.flags[s.id] |= 128; });
    return sim;
  };
  function uses(t) { t = t.split(':')[0]; const c = /^c(\d+)/.exec(t); if (c) return +c[1]; return { k2tog: 2, ssk: 2, p2tog: 2, k3tog: 3, cdd: 3, yo: 0, m1: 0 }[t] === undefined ? 1 : { k2tog: 2, ssk: 2, p2tog: 2, k3tog: 3, cdd: 3, yo: 0, m1: 0 }[t]; }

  FIX.lay = function (sim, o) {
    o = o || {};
    const n = sim.n, w = 10 / sim.program.gauge.sts, h = (10 / sim.program.gauge.rows) * (o.hk || 1), L = { pos: new Float32Array(3 * n), nrm: new Float32Array(3 * n), up: new Float32Array(3 * n), right: new Float32Array(3 * n), strain: new Float32Array(n), bounds: { min: [1e9, 1e9, 1e9], max: [-1e9, -1e9, -1e9] } };
    const round = sim.rows[0].round, widest = Math.max.apply(null, sim.rows.map(r => r.count));
    let ys = [0]; const R = sim.rows.map(r => r.count * w / (2 * Math.PI)), Rm = [];
    for (let r = 0; r < R.length; r++) { let s = 0, c = 0; for (let q = Math.max(0, r - 2); q <= Math.min(R.length - 1, r + 2); q++) { s += R[q]; c++; } Rm[r] = Math.min(R[r] * 1.0, s / c) || 0.1; }
    for (let r = 1; r < R.length; r++) { const d = Rm[r - 1] - Rm[r]; ys[r] = ys[r - 1] + Math.sqrt(Math.max(0.01 * h * h, h * h - d * d)); }
    for (let i = 0; i < n; i++) {
      const r = sim.row[i], c = sim.rows[r].count, x = sim.col[i];
      const S = sim._s[i], cnt = c || 1;
      if (round) {
        const a = -(x + 0.5 + (sim._o.spiral ? r * 0.0 : 0)) / cnt * 2 * Math.PI, rad = Rm[r];
        // angle 0 faces +z; walking right to left as seen from outside
        const sx = Math.sin(-a) * -1, cz = Math.cos(a);
        L.pos.set([sx * rad, ys[r], cz * rad], 3 * i);
        const dy = r ? ys[r] - ys[r - 1] : h, dr = r ? Rm[r] - Rm[r - 1] : 0, l = Math.hypot(dy, dr);
        const u = [sx * dr / l, dy / l, cz * dr / l], nn = [sx * dy / l, -dr / l, cz * dy / l];
        L.up.set(u, 3 * i); L.nrm.set(nn, 3 * i); L.right.set([u[1] * nn[2] - u[2] * nn[1], u[2] * nn[0] - u[0] * nn[2], u[0] * nn[1] - u[1] * nn[0]], 3 * i);
      } else {
        const wave = o.wave ? o.wave : 0, px = (cnt / 2 - 0.5 - x) * w, z = wave * Math.sin(px * 0.5) + (o.rib ? 0.16 * w * sim.face[i] : 0);
        L.pos.set([px, r * h, z], 3 * i);
        const sl = wave * 0.5 * Math.cos(px * 0.5), l = Math.hypot(1, sl);
        L.right.set([1 / l, 0, sl / l], 3 * i); L.up.set([0, 1, 0], 3 * i); L.nrm.set([-sl / l, 0, 1 / l], 3 * i);
      }
      if (sim.type[i] === 7) L.pos[3 * i + 1] -= 0.0;
      L.strain[i] = 0.5 * Math.sin(L.pos[3 * i]) * Math.cos(L.pos[3 * i + 1] * 0.7);
      for (let e = 0; e < 3; e++) { L.bounds.min[e] = Math.min(L.bounds.min[e], L.pos[3 * i + e]); L.bounds.max[e] = Math.max(L.bounds.max[e], L.pos[3 * i + e]); }
    }
    const b = L.bounds; L.size = { w: b.max[0] - b.min[0], h: b.max[1] - b.min[1], d: b.max[2] - b.min[2] };
    return L;
  };
  const rep = (s, n) => Array(n).fill(s);
  FIX.samples = {
    stockinette: () => [FIX.knit({ sts: 30, rows: rep('k', 38).concat(['bo']) }), {}],
    purl: () => [FIX.knit({ sts: 30, rows: rep('p', 38).concat(['bo']) }), {}],
    garter: () => [FIX.knit({ sts: 24, colors: ['#4d7c74'], rows: Array.from({ length: 40 }, (_, r) => r % 2 ? 'p' : 'k').concat(['bo']) }), { hk: 0.62 }],
    rib: () => [FIX.knit({ sts: 30, colors: ['#d9a441'], rows: rep('k k p p', 34).concat(['bo']) }), { rib: 1 }],
    moss: () => [FIX.knit({ sts: 25, colors: ['#8a9a5b'], rows: Array.from({ length: 34 }, (_, r) => r % 2 ? 'k p' : 'p k') }), {}],
    cable: () => [FIX.knit({ sts: 28, colors: ['#e9dfca'], rows: Array.from({ length: 37 }, (_, r) => r % 6 === 5 ? 'p p p p c6f p p p p p p c8b p p p p' : 'p p p p k k k k k k p p p p p p k k k k k k k k p p p p') }), { rib: 0.6 }],
    lace: () => [FIX.knit({ sts: 29, colors: ['#9db8d9'], rows: Array.from({ length: 32 }, (_, r) => r % 4 === 2 ? 'k k k k2tog yo k yo ssk' : r % 4 === 0 ? 'k k k k tbl k mb k ' : 'k') }), {}],
    decs: () => [FIX.knit({ sts: 29, colors: ['#c06c84'], rows: Array.from({ length: 20 }, (_, r) => r % 2 || r > 10 ? 'k' : (q, n) => ['k', 'k', 'ssk'].concat(rep('k', Math.floor((n - 9) / 2)), ['cdd'], rep('k', n - 9 - Math.floor((n - 9) / 2)), ['k2tog', 'k', 'k'])) }), {}],
    fairisle: () => [FIX.knit({ sts: 24, colors: ['#23395b', '#f3ead8'], round: false, rows: Array.from({ length: 30 }, (_, r) => ['k k k k', 'k:B k k k', 'k:B k:B k k:B', 'k:B k k k', 'k', 'k k k:B k', 'k k:B k:B k:B', 'k k k:B k'][r % 8]) }), {}],
    slip: () => [FIX.knit({ sts: 24, colors: ['#6d597a', '#eaac8b'], rows: Array.from({ length: 30 }, (_, r) => r % 4 === 1 || r % 4 === 2 ? 'k:B sl k:B k:B' : 'k') }), {}],
    incs: () => [FIX.knit({ sts: 9, colors: ['#5b8e7d'], rows: Array.from({ length: 20 }, (_, r) => r % 2 ? 'k' : (q, n) => ['k', 'k', 'kfb'].concat(rep('k', Math.floor((n - 7) / 2)), ['m1', 'k', 'm1'], rep('k', n - 7 - Math.floor((n - 7) / 2)), ['kfb', 'k', 'k'])).concat(['bo']) }), {}],
    hat: () => [FIX.knit({ sts: 88, round: true, colors: ['#b5342c'], drawn: true, rows: rep('k k p p', 10).concat(rep('k', 24), Array.from({ length: 16 }, (_, r) => r % 2 ? 'k' : (q, n) => { const m = n / 8, o = []; for (let i = 0; i < 8; i++) o.push.apply(o, rep('k', m - 2).concat(['k2tog'])); return o; })) }), {}],
    big: () => [FIX.knit({ sts: 100, rows: rep('k', 200) }), {}],
    five: () => [FIX.knit({ sts: 70, rows: rep('k k p p', 71) }), { rib: 1 }],
  };
  FIX.make = name => { const [sim, o] = FIX.samples[name](); return { sim, layout: FIX.lay(sim, o), opts: o }; };
})();
