/*
 * yarn.js - turns a stitch graph plus a layout into yarn.
 *
 * Every stitch is one loop of a continuous strand:
 *
 *            7            head: held by the loops pulled through it
 *         6     8
 *        5       9        shoulders
 *         4     10        legs: these are the "V" on the knit side
 *          3   11
 *          2   12         feet: come up through the parent's head
 *   0 -- 1       13 -- 14 sinker: the bump on the purl side, shared with the neighbours
 *
 * Points 0..3 and 11..14 are placed in the frame of the parent loop (the "base"), points 5..9 in the
 * frame of the stitch itself (the "head"), 4 and 10 half way. So a loop bends, leans and stretches
 * with the fabric and always stays threaded through its parent.
 *
 * Depth is what makes it knitting. Seen from the right side of a knit stitch the sinkers and the
 * heads lie at the back and the legs at the front; a purl is the mirror image through the plane of the
 * fabric. Which side a HEAD lies on is decided by the stitch worked into it, not by its own face:
 * that alone gives garter ridges, rib and moss their look.
 *
 * Three stages, so that a new pose of the same knitting is cheap:
 *   createYarnPlan(sim)          who is joined to whom (once per simulation)
 *   yarnPath(plan, layout)       centreline with frames (per pose, reuses its buffers)
 *   buildYarn(sim, layout, opts) a triangle mesh (pure data, no THREE)
 *
 * The strand also has parts that are not stitches: floats behind colourwork, the twisted cast-on edge,
 * the little loops of a bobble, seam and draw-through strands. They are "extras": slots after the
 * n stitches, each owned by a stitch id so that playback knows when they appear.
 */
(function () {
  'use strict';
  const KNIT = globalThis.KNIT = globalThis.KNIT || {};

  const T = { KNIT: 0, PURL: 1, CASTON: 2, YO: 3, DEC: 4, INC: 5, SLIP: 6, BINDOFF: 7, PICKUP: 8, BOBBLE: 9, WRAP: 10, KTBL: 11, BRIOCHE: 12 };
  const F = { TURN: 1, EDGE_L: 2, EDGE_R: 4, ROUND_START: 8, PURLISH: 16, SLIPPED_OVER: 32, JOIN: 64, DRAWN: 128, TWISTED: 256, CUT: 512, PASSED: 1024 };
  const X = { FLOAT: 0, EDGE: 1, BOBBLE: 2, LINK: 3, DRAW: 4 };   // kinds of extra slot

  const K = 14;                 // control spans per slot
  const CP = (K + 1) * 4;       // floats per slot: x, y, z, depth
  const STRIDE = 12;            // floats per centreline sample, see yarnPath
  const HEAD_Y = 0.57;          // top of a head above its node, in row heights
  
  /* ------------------------------------------------------------------ small helpers */

  function hash01(i) {                       // cheap, well mixed, deterministic
    let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  function gaugeOf(sim) {
    const g = (sim.program && sim.program.gauge) || {};
    const sts = g.sts > 0 ? g.sts : 20, rows = g.rows > 0 ? g.rows : 28;
    return { w: 10 / sts, h: 10 / rows };
  }
  // Thick enough that neighbouring strands touch: two strands per stitch across, two per row up the back.
  // Brioche counts two rows for every one that shows. Lace is knitted with a thinner yarn, or its holes would close.
  function yarnRadius(sim) {
    const g = gaugeOf(sim), n = sim.n | 0; let brioche = 0, holes = 0;
    if (sim.type) for (let i = 0; i < n; i++) { if (sim.type[i] === T.BRIOCHE) brioche++; else if (sim.type[i] === T.YO && !briocheYo(sim, i)) holes++; }
    const tall = 1 + 0.75 * Math.min(1, 3 * brioche / Math.max(1, n)), thin = 1 - Math.min(0.28, 4.5 * holes / Math.max(1, n));
    return 0.5 * Math.min(0.50 * g.w, 0.70 * g.h * tall) * thin;
  }
  // A yarn over that lies on top of a slipped loop and is worked together with it.
  function briocheYo(sim, i) { const c = sim.consumedBy ? sim.consumedBy[i] : -1; return c >= 0 && c < sim.n && sim.type[c] === T.BRIOCHE; }
  function hexToLinear(hex, out, o) {
    let s = String(hex || '#cccccc').replace('#', '');
    if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
    const v = parseInt(s, 16);
    const ok = s.length >= 6 && isFinite(v);
    for (let c = 0; c < 3; c++) {
      const b = (ok ? parseInt(s.substr(c * 2, 2), 16) : 204) / 255;
      out[o + c] = b <= 0.04045 ? b / 12.92 : Math.pow((b + 0.055) / 1.055, 2.4);
    }
  }

  /* ------------------------------------------------------------------ the ideal loop */

  // x in stitch widths, y in row heights, z in yarn diameters towards the face of the stitch.
  // y of 0..3 is measured from the parent's node, y of 4..7 from the stitch's own. Tuned by a search that maximises the
  // clearance between strands in stockinette, garter and moss at once while keeping a plump, even V.
  const LX = [0.50, 0.330, 0.190, 0.118, 0.275, 0.345, 0.260, 0];
  const LY = [-0.30, -0.235, -0.04, 0.17, -0.356, 0.03, 0.47, 0.64];
  const LZ = [-0.86, -0.86, -0.66, 0.56, 0.46, 0, 0, 0];         // times the face of the stitch
  const LZC = [0, 0, 0, 0, 0.22, -0.08, -0.62, -0.74];           // times the face of the stitch worked into it

  // Sample positions along the K spans, evenly spaced by arc length of a plain stitch whose legs and sinkers are drawn out
  // by these factors: slipped stitches and cable crossings have long legs, the yarn between a knit and a purl is long too,
  // and the samples have to go where the yarn is. One table per combination, picked per stitch.
  const LEG = [1, 2, 4, 8], SINK = [1, 2.2, 4.5];
  function sampleTable(pps, leg, sink) {
    const N = 40 * K, len = new Float64Array(N + 1), p = [], aspect = 0.714, d = 0.45;
    const cp = i => {
      const k = i <= 7 ? i : 14 - i, s = i <= 7 ? 1 : -1;
      if (i < 0) return [1 - cp(-i)[0] + 0, cp(-i)[1], cp(-i)[2]];
      if (i > 14) return [-1 - cp(28 - i)[0], cp(28 - i)[1], cp(28 - i)[2]];
      return [s * LX[k], (k < 4 ? LY[k] - 1 : LY[k]) * aspect, (LZ[k] + LZC[k]) * d];
    };
    for (let i = 0; i <= N; i++) {
      const t = Math.min(i / 40, K - 1e-9), s = Math.floor(t), u = t - s, w = basis(u);
      const q = [0, 0, 0];
      for (let a = 0; a < 4; a++) { const c = cp(s - 1 + a); for (let e = 0; e < 3; e++) q[e] += c[e] * w[a]; }
      p.push(q);
      if (i) len[i] = len[i - 1] + (s < 2 || s > 11 ? sink : (s >= 3 && s <= 4) || (s >= 9 && s <= 10) ? leg : 1) * Math.hypot(q[0] - p[i - 1][0], q[1] - p[i - 1][1], q[2] - p[i - 1][2]);
    }
    const seg = new Uint8Array(pps + 1), W = new Float32Array((pps + 1) * 4), D = new Float32Array((pps + 1) * 4), at = new Float32Array(pps + 1);
    for (let j = 0, i = 0; j <= pps; j++) {
      const want = len[N] * j / pps;
      while (i < N - 1 && len[i + 1] < want) i++;
      let t = (i + (want - len[i]) / Math.max(1e-9, len[i + 1] - len[i])) / 40;
      if (j === 0) t = 0; if (j === pps) t = K;
      const s = Math.min(K - 1, Math.floor(t)), u = t - s;
      seg[j] = s; at[j] = t;
      W.set(basis(u), j * 4); D.set(slope(u), j * 4);
    }
    return { seg, W, D, at };
  }
  function basis(u) {             // Catmull-Rom
    const u2 = u * u, u3 = u2 * u;
    return [-0.5 * u + u2 - 0.5 * u3, 1 - 2.5 * u2 + 1.5 * u3, 0.5 * u + 2 * u2 - 1.5 * u3, -0.5 * u2 + 0.5 * u3];
  }
  function slope(u) {
    const u2 = u * u;
    return [-0.5 + 2 * u - 1.5 * u2, -5 * u + 4.5 * u2, 0.5 + 4 * u - 4.5 * u2, -u + 1.5 * u2];
  }

  /* ------------------------------------------------------------------ plan: topology */

  function defaultPoints(n) { return n <= 6000 ? 36 : n <= 14000 ? 28 : n <= 28000 ? 20 : 14; }

  function createYarnPlan(sim, opts) {
    opts = opts || {};
    const n = sim.n | 0, pps = opts.pointsPerStitch || defaultPoints(n);
    const g = gaugeOf(sim), D = 2 * (opts.radius > 0 ? opts.radius : yarnRadius(sim));
    const { type, face, dir, row, piece, yarn, parents, prev, consumedBy, flags } = sim;
    const xKind = [], xA = [], xB = [], xOwner = [], xSub = [], before = new Int32Array(n).fill(-1);

    // How many loops are pulled through each stitch, and which one of them each child is.
    const kids = new Uint8Array(n), kidNo = new Uint8Array(n), nPar = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      for (let q = 0; q < 5; q++) {
        const p = parents[5 * i + q];
        if (p < 0 || p >= n) continue;
        nPar[i]++;
        if (q === 0) kidNo[i] = kids[p];
        if (kids[p] < 255) kids[p]++;
      }
    }
    // Order of a loop inside the stack of a decrease: 0 is nearest the viewer on the right side.
    const stack = new Uint8Array(n), stackOf = new Uint8Array(n).fill(1);
    for (let i = 0; i < n; i++) if (nPar[i] > 1) for (let q = 0; q < 5; q++) {
      const p = parents[5 * i + q];
      if (p >= 0 && p < n && consumedBy[p] === i) { stack[p] = q; stackOf[p] = nPar[i]; }
    }

    // Join the strand up. A yarn that rests while another one works is carried behind as a float.
    const last = new Map();
    for (let i = 0; i < n; i++) {
      const key = piece[i] * 256 + yarn[i], j = last.has(key) ? last.get(key) : -1;
      last.set(key, i);
      if (j < 0 || (flags[j] & F.CUT)) continue;
      const near = i > 0 && yarn[i - 1] === yarn[i] && piece[i - 1] === piece[i];
      if (near) { if (prev[i] >= 0) before[i] = i - 1; continue; }
      const rows = row[i] - row[j];
      if (rows > 4 || (rows <= 1 && i - j > 24)) continue;
      before[i] = n + xKind.length;
      xKind.push(X.FLOAT); xA.push(j); xB.push(i); xOwner.push(i); xSub.push(0);
    }
    // Cast-on edge: a second strand twisted round the bottom of the loops, as in a long-tail cast-on.
    for (let i = 0; i < n; i++) {
      if (type[i] !== T.CASTON) continue;
      xKind.push(X.EDGE); xA.push(i); xB.push(i > 0 && type[i - 1] === T.CASTON && prev[i] === i - 1 ? i - 1 : -1); xOwner.push(i); xSub.push(0);
    }
    // A bobble is a little piece of knitting of its own: a few short rows of small loops on a ball. (Many bobbles: fewer loops.)
    let knobs = 0; for (let i = 0; i < n; i++) if (type[i] === T.BOBBLE) knobs++;
    const knobW = knobs > 700 ? 4 : 5, knobH = knobs > 700 ? 3 : 4;
    for (let i = 0; i < n; i++) if (type[i] === T.BOBBLE) for (let s = 0; s < knobW * knobH; s++) {
      xKind.push(X.BOBBLE); xA.push(i); xB.push(-1); xOwner.push(i); xSub.push(s);
    }
    const links = sim.links || [];
    for (let l = 0; l + 1 < links.length; l += 2) {
      const a = links[l], b = links[l + 1];
      if (a < 0 || b < 0 || a >= n || b >= n || a === b) continue;
      xKind.push(X.LINK); xA.push(a); xB.push(b); xOwner.push(Math.max(a, b)); xSub.push(l >> 1);
    }
    // "Break yarn and draw through": one strand threaded through all the loops that were left.
    const drawn = new Map();
    for (let i = 0; i < n; i++) if (flags[i] & F.DRAWN) {
      if (!drawn.has(piece[i])) drawn.set(piece[i], []);
      drawn.get(piece[i]).push(i);
    }
    drawn.forEach(ids => {
      const owner = Math.max.apply(null, ids.slice(-1));
      if (ids.length > 1) ids.forEach((a, q) => { xKind.push(X.DRAW); xA.push(a); xB.push(ids[(q + 1) % ids.length]); xOwner.push(owner); xSub.push(q); });
    });

    // Extras in order of appearance, so that playback can simply draw the first m of them.
    const nx = xKind.length, idx = Array.from({ length: nx }, (_, q) => q).sort((a, b) => xOwner[a] - xOwner[b] || a - b);
    const at = new Int32Array(nx); idx.forEach((o, s) => { at[o] = s; });
    const slots = n + nx, bef = new Int32Array(slots).fill(-1), aft = new Int32Array(slots).fill(-1);
    const kind = new Uint8Array(nx), A = new Int32Array(nx), B = new Int32Array(nx), sub = new Int32Array(nx), owner = new Int32Array(slots);
    idx.forEach((o, s) => { kind[s] = xKind[o]; A[s] = xA[o]; B[s] = xB[o]; sub[s] = xSub[o]; owner[n + s] = xOwner[o]; });
    const edgeOf = new Map();
    for (let i = 0; i < n; i++) {
      owner[i] = i;
      const b = before[i];
      bef[i] = b >= n ? n + at[b - n] : b;
    }
    for (let s = 0; s < nx; s++) {
      if (kind[s] === X.FLOAT) bef[n + s] = A[s];
      else if (kind[s] === X.EDGE) edgeOf.set(A[s], n + s);
      else if (kind[s] === X.DRAW && sub[s] > 0) bef[n + s] = n + s - 1;
      else if (kind[s] === X.BOBBLE && sub[s] % knobW) bef[n + s] = n + s - 1;
    }
    for (let s = 0; s < nx; s++) if (kind[s] === X.EDGE && B[s] >= 0) bef[n + s] = edgeOf.get(B[s]);
    for (let s = 0; s < slots; s++) if (bef[s] >= 0) aft[bef[s]] = s;

    // Walk every strand from its start: frames and lengths are carried along in this order.
    const order = new Int32Array(slots); let m = 0;
    for (let s = 0; s < slots; s++) if (bef[s] < 0) for (let q = s; q >= 0 && m < slots; q = aft[q]) order[m++] = q;

    // Edge partner for the local stitch width.
    const near = new Int32Array(n).fill(-1);
    for (let i = 1; i < n; i++) if (prev[i] >= 0 && row[prev[i]] === row[i] && piece[prev[i]] === piece[i]) near[i] = prev[i];

    return {
      sim, n, slots, extras: nx, pps, w: g.w, h: g.h, D, radius: D / 2, kids, kidNo, nPar, stack, stackOf, near, knobW, knobH,
      kind, A, B, sub, owner, bef, aft, order, tables: [].concat(...LEG.map(l => SINK.map(q => sampleTable(pps, l, q)))),
      cp: new Float32Array(slots * CP), points: new Float32Array(Math.ceil(slots * (pps + 1) * STRIDE / 8192) * 8192),   // padded: uploads as a 2048 wide RGBA texture
      joined: new Uint8Array(slots), hold: new Float32Array(n * 12), stride: STRIDE,
    };
  }

  /* ------------------------------------------------------------------ pose: control points */

  // Scratch frames: position, right, up, normal.
  const fb = new Float64Array(12), fh = new Float64Array(12), fp = new Float64Array(12);

  function put(cp, o, f, x, y, z, depth) {
    cp[o] = f[0] + f[3] * x + f[6] * y + f[9] * z;
    cp[o + 1] = f[1] + f[4] * x + f[7] * y + f[10] * z;
    cp[o + 2] = f[2] + f[5] * x + f[8] * y + f[11] * z;
    cp[o + 3] = depth;
  }

  /*
   * One loop. side: +1 when the yarn arrives at its right foot. f: face. fc: face of the stitch
   * worked into it (0 = none, the loop is open). wl: stitch width here. hb, hh: row height below and here. Adjustments in O.
   */
  const O = { twist: false, lift: 0, footX: 0, footSpread: 1, gatherX: 0, gatherY: 0, gatherZ: 0, headZ: 0, legZ: 0, shift: 0, wide: 1, open: 0, jx: 0, jy: 0 };
  function resetO() { O.twist = false; O.lift = O.footX = O.gatherX = O.gatherY = O.gatherZ = O.headZ = O.legZ = O.shift = O.open = O.jx = O.jy = 0; O.footSpread = O.wide = 1; }
  const SHIFT = [1, 0.6, 0.18, 0];             // how far the sinkers stay in the stitch's own column when its feet are far away
  const GATHER = [0, 0, 0, 0, 0.22, 0.62, 0.93, 1];

  function emitLoop(cp, o, side, f, fc, wl, hb, hh, D) {
    for (let i = 0; i <= K; i++) {
      const k = i <= 7 ? i : 14 - i, s = i <= 7 ? side : -side, q = o + i * 4;
      let x = LX[k] * s * wl, z = (LZ[k] * f + LZC[k] * fc) * D;
      if (O.twist) {                                   // feet cross in front of each other
        const over = i <= 7 ? 1 : -1;
        if (k === 2) { x = 0.05 * s * wl; z += 0.16 * over * D; }
        else if (k === 3) { x = -0.13 * s * wl; z += 0.34 * over * D; }
        else if (k === 4) x *= 0.75;
      }
      if (k <= 3) {
        if (k >= 2) x = x * O.footSpread;
        x += O.footX * (k === 0 ? 0 : k === 1 ? 0.5 : 1) + O.shift * SHIFT[k];
        if (k === 3) z += O.legZ * D;
        put(cp, q, fb, x, LY[k] * hb + (k >= 2 ? O.lift : 0), z, z / D);
      } else if (k === 4) {
        z += O.legZ * D;
        const xh = x + O.gatherX * GATHER[4];
        put(cp, q, fb, x + O.footX * 0.6, (LY[4] + 1) * hb, z, z / D);
        const px = cp[q], py = cp[q + 1], pz = cp[q + 2];
        put(cp, q, fh, xh + O.jx, LY[4] * hh, z, z / D);
        cp[q] = (cp[q] + px) * 0.5; cp[q + 1] = (cp[q + 1] + py) * 0.5; cp[q + 2] = (cp[q + 2] + pz) * 0.5;
      } else {
        const g = GATHER[k];
        x = x * O.wide + O.gatherX * g + O.jx;
        z += (O.gatherZ + O.headZ * D) * g + O.legZ * D * (k === 5 ? 0.5 : 0);
        const y = (LY[k] + (O.open ? (k === 7 ? 0.16 : k === 6 ? 0.10 : 0.02) * O.open : 0)) * hh + O.gatherY * g + O.jy;
        put(cp, q, fh, x, y, z, z / D);
      }
    }
  }

  function loadFrame(f, L, i) {
    const a = 3 * i;
    for (let e = 0; e < 3; e++) { f[e] = L.pos[a + e]; f[3 + e] = L.right[a + e]; f[6 + e] = L.up[a + e]; f[9 + e] = L.nrm[a + e]; }
  }
  function dot3(a, i, b, j) { return a[i] * b[j] + a[i + 1] * b[j + 1] + a[i + 2] * b[j + 2]; }

  /*
   * Where the head of every stitch really is. Usually its own node; a slipped stitch that is worked again some
   * rows later is pulled up to just under the stitch that finally consumes it, and where a cable crosses both the old
   * loop and the new one go half of the way.
   */
  function placeHeads(plan, L) {
    const { sim, n, hold, h } = plan, { consumedBy, row, layer } = sim, pos = L.pos;
    for (let i = 0; i < n; i++) {
      const o = 12 * i, a = 3 * i;
      for (let e = 0; e < 3; e++) { hold[o + e] = pos[a + e]; hold[o + 3 + e] = L.right[a + e]; hold[o + 6 + e] = L.up[a + e]; hold[o + 9 + e] = L.nrm[a + e]; }
      const c = consumedBy[i];
      if (c < 0 || c >= n) continue;
      if (layer[c]) {
        const b = 3 * c, lat = (pos[b] - pos[a]) * hold[o + 3] + (pos[b + 1] - pos[a + 1]) * hold[o + 4] + (pos[b + 2] - pos[a + 2]) * hold[o + 5];
        for (let e = 0; e < 3; e++) hold[o + e] += hold[o + 3 + e] * 0.45 * lat;
      }
      if (row[c] - row[i] < 2) continue;
      const b = 3 * c, dx = pos[b] - pos[a], dy = pos[b + 1] - pos[a + 1], dz = pos[b + 2] - pos[a + 2], d = Math.hypot(dx, dy, dz);
      if (!(d > 1.45 * h) || d > 14 * h) continue;
      const t = (d - h) / d;
      hold[o] += dx * t; hold[o + 1] += dy * t; hold[o + 2] += dz * t;
      for (let e = 0; e < 3; e++) {
        hold[o + 3 + e] = 0.5 * (L.right[a + e] + L.right[b + e]); hold[o + 6 + e] = 0.5 * (L.up[a + e] + L.up[b + e]); hold[o + 9 + e] = 0.5 * (L.nrm[a + e] + L.nrm[b + e]);
      }
      for (let v = 3; v < 12; v += 3) {
        const l = Math.hypot(hold[o + v], hold[o + v + 1], hold[o + v + 2]) || 1;
        hold[o + v] /= l; hold[o + v + 1] /= l; hold[o + v + 2] /= l;
      }
    }
  }

  function stitchPoints(plan, L, i) {
    const { sim, n, w, h, D, cp, hold, kids, kidNo, nPar, stack, stackOf, near } = plan;
    const { type, parents, consumedBy, flags, layer, face } = sim, pos = L.pos;
    const o = i * CP, ty = type[i], f = face[i] < 0 ? -1 : 1, side = sim.dir[i] > 0 ? -1 : 1;
    resetO();
    for (let e = 0; e < 12; e++) fh[e] = hold[12 * i + e];

    // Stitch width here: distance to the neighbours along the course.
    let wl = w, ws = 0, wc = 0;
    const l1 = near[i], l2 = i + 1 < n && near[i + 1] === i ? i + 1 : -1;
    for (let q = 0; q < 2; q++) {
      const j = q ? l2 : l1; if (j < 0) continue;
      ws += Math.hypot(pos[3 * i] - pos[3 * j], pos[3 * i + 1] - pos[3 * j + 1], pos[3 * i + 2] - pos[3 * j + 2]); wc++;
    }
    if (wc) wl = Math.min(1.3 * w, Math.max(0.72 * w, ws / wc));

    // The base: the head(s) this loop comes up through.
    const p0 = parents[5 * i]; let hb = h, m = nPar[i], lateral = 0;
    if (p0 >= 0 && p0 < n) {
      for (let e = 0; e < 12; e++) fb[e] = hold[12 * p0 + e];
      if (m > 1) {                                      // a decrease gathers its parents towards the topmost one
        const c = gatherPoint(plan, i);
        fb[0] = c[0]; fb[1] = c[1]; fb[2] = c[2];
        O.legZ = 0.16 * (m - 1) * f;
      }
      const dx = fh[0] - fb[0], dy = fh[1] - fb[1], dz = fh[2] - fb[2];
      const rise = dx * fb[6] + dy * fb[7] + dz * fb[8];
      lateral = dx * fb[3] + dy * fb[4] + dz * fb[5];
      hb = Math.min(1.15 * h, Math.max(0.62 * h, Math.hypot(rise, Math.min(Math.abs(lateral), 0.5 * h))));
      if (kids[p0] > 1 && m === 1) {                    // several loops out of one: share its head
        const c = (kidNo[i] - (kids[p0] - 1) / 2) * side * -1;
        O.footX = c * Math.min(0.30, 0.55 / kids[p0]) * w; O.footSpread = 0.75;
      }
    } else {
      for (let e = 0; e < 12; e++) fb[e] = fh[e];
      const drop = ty === T.YO ? 0.62 : ty === T.INC ? 0.8 : 1;
      for (let e = 0; e < 3; e++) fb[e] -= fh[6 + e] * h * drop;
    }
    const hh = Math.min(1.1 * h, Math.max(0.7 * h, hb));

    // The head: laid to one side by whatever was worked into it.
    const c = consumedBy[i]; let hang = 0;
    if (c >= 0 && c < n) {
      const fc = face[c] < 0 ? -1 : 1;
      hang = fc;
      if (stackOf[i] > 1) {
        const g = gatherPoint(plan, c), gx = g[0] - fh[0], gy = g[1] - fh[1], gz = g[2] - fh[2];
        O.gatherX = 0.86 * (gx * fh[3] + gy * fh[4] + gz * fh[5]);
        O.gatherY = 0.86 * (gx * fh[6] + gy * fh[7] + gz * fh[8]);
        O.gatherZ = 0.86 * (gx * fh[9] + gy * fh[10] + gz * fh[11]);
        O.headZ = fc > 0 ? -0.62 * stack[i] : 0.62 * (stackOf[i] - 1 - stack[i]);
        O.legZ += 0.30 * ((stackOf[i] - 1) / 2 - stack[i]);
        O.wide = 0.86;
      } else if (kids[i] > 1) O.wide = 1.12;
    } else { O.open = 1; O.wide = 0.9; }

    // Feet far to one side (cables, strained fabric): the yarn between neighbours still runs along the row.
    if (p0 >= 0) O.shift = lateral * Math.min(1, Math.max(0, (Math.abs(lateral) - 0.7 * w) / w));
    // Cables: the layout already lifts the strand in front; its long legs arch a little more over the one behind.
    if (layer[i]) O.legZ += 0.22 * layer[i];
    O.twist = ty === T.KTBL || (flags[i] & F.TWISTED) !== 0 || (ty === T.INC && p0 < 0);

    // Hands are not machines.
    O.jx = (hash01(3 * i) - 0.5) * 0.045 * w; O.jy = (hash01(3 * i + 1) - 0.5) * 0.05 * h;

    if (ty === T.BINDOFF) chainPoints(cp, o, side, f, wl, w, h, D);
    else {
      emitLoop(cp, o, side, f, hang, wl, hb, hh, D);
      if (ty === T.YO || ty === T.WRAP) openFeet(cp, o, side, f, wl, h, D);
    }
  }

  // Where the loops of a decrease meet: nearer to the topmost one, which hides the others.
  const gp = new Float64Array(3);
  function gatherPoint(plan, i) {
    const { sim, hold, n } = plan; let m = 0;
    gp[0] = gp[1] = gp[2] = 0;
    for (let q = 0; q < 5; q++) {
      const p = sim.parents[5 * i + q]; if (p < 0 || p >= n) continue;
      const u = q === 0 ? 1.5 : 1;
      gp[0] += hold[12 * p] * u; gp[1] += hold[12 * p + 1] * u; gp[2] += hold[12 * p + 2] * u; m += u;
    }
    gp[0] /= m; gp[1] /= m; gp[2] /= m;
    return gp;
  }

  // A yarn over never passes through anything: it is a strand laid over the needle, so its feet stay wide.
  function openFeet(cp, o, side, f, wl, h, D) {
    const x = [0.50, 0.47, 0.44, 0.40, 0.37], y = [-0.50, -0.40, -0.26, -0.10, 0.02], z = [-0.4, -0.38, -0.3, -0.15, 0];
    for (let i = 0; i <= K; i++) {
      const k = i <= 7 ? i : 14 - i, s = i <= 7 ? side : -side; if (k > 4) continue;
      put(cp, o + 4 * i, fh, x[k] * s * wl, y[k] * h, z[k] * f * D, z[k] * f);
    }
  }

  /*
   * Bind-off: the loop comes up through its parent and through the previous chain loop, then lies down along the
   * edge in the direction of work, where the next one comes up through it: a chain of Vs on top of the edge.
   */
  const CHX = [-0.50, -0.34, -0.17, -0.10, 0.06, 0.42, 0.84, 1.06, 0.84, 0.42, 0.10, 0.10, 0.17, 0.34, 0.50];
  const CHY = [-0.23, -0.18, 0.06, 0.40, 0.62, 0.70, 0.72, 0.70, 0.62, 0.56, 0.44, 0.24, 0.02, -0.18, -0.23];
  const CHZ = [-0.46, -0.47, -0.25, -0.05, -0.30, -0.52, -0.42, 0.05, 0.52, 0.66, 0.62, 0.38, -0.12, -0.47, -0.46];
  function chainPoints(cp, o, side, f, wl, w, h, D) {
    // Sit right on the edge even when the layout gives the chain a full row of its own.
    for (let i = 0; i <= K; i++) {
      const x = CHX[i] * -side * wl, z = CHZ[i] * f * D, q = o + 4 * i, y = CHY[i] * h;
      put(cp, q, fb, x, y, z, z / D);
      if (i >= 4 && i <= 10) {                // follow the edge where it bends
        const a = cp[q], b = cp[q + 1], c = cp[q + 2], drop = 0.62 * h;
        put(cp, q, fh, x, y - drop - 0.1 * h, z, CHZ[i] * 1.3 * f);
        cp[q] = (cp[q] + a) / 2; cp[q + 1] = (cp[q + 1] + b) / 2; cp[q + 2] = (cp[q + 2] + c) / 2;
      }
    }
  }

  /* ------------------------------------------------------------------ pose: extras */

  function extraPoints(plan, L, s) {
    const { sim, n, w, h, D, cp, hold, A, B, sub } = plan, kind = plan.kind[s], a = A[s], b = B[s], o = (n + s) * CP;
    if (kind === X.FLOAT) {
      // Behind the work, following the stitches it passes.
      const span = b - a, same = sim.row[b] - sim.row[a] <= 1 && span > 1, ia = a * CP + 4 * K, ib = b * CP;
      for (let i = 0; i <= K; i++) {
        const t = i / K, q = o + 4 * i, sag = Math.sin(Math.PI * t), g = Math.min(1, 4 * Math.min(t, 1 - t));
        let x, y, z, nx, ny, nz;
        if (same) {
          const u = a + span * t, j = Math.min(b - 1, Math.floor(u)), v = u - j, j1 = j + 1;
          const lerp = (arr, e) => arr[3 * j + e] * (1 - v) + arr[3 * j1 + e] * v;
          nx = lerp(L.nrm, 0); ny = lerp(L.nrm, 1); nz = lerp(L.nrm, 2);
          x = lerp(L.pos, 0) - lerp(L.up, 0) * 0.7 * h; y = lerp(L.pos, 1) - lerp(L.up, 1) * 0.7 * h; z = lerp(L.pos, 2) - lerp(L.up, 2) * 0.7 * h;
          const e0 = 1 - g;
          const lx = cp[ia] * (1 - t) + cp[ib] * t, ly = cp[ia + 1] * (1 - t) + cp[ib + 1] * t, lz = cp[ia + 2] * (1 - t) + cp[ib + 2] * t;
          x = x * g + lx * e0; y = y * g + ly * e0; z = z * g + lz * e0;
        } else {
          x = cp[ia] * (1 - t) + cp[ib] * t; y = cp[ia + 1] * (1 - t) + cp[ib + 1] * t; z = cp[ia + 2] * (1 - t) + cp[ib + 2] * t;
          nx = L.nrm[3 * b]; ny = L.nrm[3 * b + 1]; nz = L.nrm[3 * b + 2];
        }
        const back = -(0.95 * g + 0.25 * sag) * D;
        cp[q] = x + nx * back; cp[q + 1] = y + ny * back; cp[q + 2] = z + nz * back; cp[q + 3] = -0.5 - 0.8 * g;
      }
      return;
    }
    if (kind === X.EDGE) {
      // One turn round the sinkers per stitch, in the direction of work.
      loadFrame(fh, L, a);
      const side = sim.dir[a] > 0 ? -1 : 1;
      for (let i = 0; i <= K; i++) {
        const t = i / K, an = 2 * Math.PI * (t - 0.04), x = side * (0.5 - t) * w, y = -1.24 * h + 0.50 * D * Math.cos(an), z = 0.62 * D * Math.sin(an) - 0.05 * D;
        put(cp, o + 4 * i, fh, x, y, z, z / D * 1.4);
      }
      return;
    }
    if (kind === X.BOBBLE) {
      // Short rows of knit loops round a ball that stands on the fabric, closing towards its top and bottom.
      loadFrame(fp, L, a);
      const { knobW, knobH } = plan, r = Math.floor(sub[s] / knobW), dirRow = r & 1 ? -1 : 1, R = KNOB_R * w, step = KNOB_LAT / knobH;
      const slim = q => 0.35 + 0.65 * Math.cos((q - knobH / 2) * step * 0.92);
      knobFrames(plan, s);
      resetO();
      const wide = KNOB_LON / knobW * R, tall = step * R; emitLoop(cp, o, dirRow, 1, 1, wide * Math.max(0.55, slim(r + 0.5)), tall, tall, D * 0.85);
      for (let i = 0; i <= K; i++) cp[o + 4 * i + 3] = cp[o + 4 * i + 3] * 0.7 + 1.5;   // proud of the fabric: see the light in viewer.js
      return;
    }
    // Strands that hold two places together.
    const fa = 12 * a, fc = 12 * b;
    for (let i = 0; i <= K; i++) {
      const t = i / K, q = o + 4 * i, e = kind === X.DRAW ? HEAD_Y * 0.4 : 0, z = kind === X.DRAW ? 0.35 * Math.cos(2 * Math.PI * t) : -0.35 - 0.35 * Math.cos(2 * Math.PI * t);
      for (let v = 0; v < 3; v++) {
        const A0 = hold[fa + v] + hold[fa + 6 + v] * e * h + hold[fa + 9 + v] * z * D, B0 = hold[fc + v] + hold[fc + 6 + v] * e * h + hold[fc + 9 + v] * z * D;
        cp[q + v] = A0 * (1 - t) + B0 * t;
      }
      cp[q + 3] = z;
    }
  }
  const KNOB_R = 0.86, KNOB_LAT = 2.55, KNOB_LON = 2.75;       // radius in stitches, how far round the ball the loops go
  // Base and head frames (fb, fh) of one little loop of a bobble that stands on frame fp.
  function knobFrames(plan, s) {
    const { knobW, knobH, sub, w, h, D } = plan, r = Math.floor(sub[s] / knobW), c = sub[s] % knobW, m = (knobW - 1) / 2;
    const lat = q => (q - knobH / 2) * KNOB_LAT / knobH, lon = (r & 1 ? c - m : m - c) * KNOB_LON / knobW;
    dome(fb, fp, lon, lat(r), KNOB_R * w, h, D); dome(fh, fp, lon, lat(r + 1), KNOB_R * w, h, D);
  }
  // Frame at longitude/latitude (radians) of a slightly flattened ball sitting on the fabric.
  function dome(f, p, lon, lat, R, h, D) {
    const cl = Math.cos(lat), sl = Math.sin(lat), co = Math.cos(lon), so = Math.sin(lon);
    const nx = so * cl, ny = sl, nz = co * cl;
    for (let e = 0; e < 3; e++) {
      const r = p[3 + e], u = p[6 + e], z = p[9 + e];
      f[e] = p[e] + (r * nx + u * ny * 0.92 + z * (nz * 0.95 + 0.42)) * R - u * 0.1 * h;
      f[3 + e] = r * co - z * so;
      f[6 + e] = -r * so * sl + u * cl - z * co * sl;
      f[9 + e] = r * nx + u * ny + z * nz;
    }
  }

  /* ------------------------------------------------------------------ pose: smooth centreline */

  // Unit vector -> two numbers (octahedral map); decoded in the viewer's vertex shader and in octDecode.
  function oct(x, y, z, out, o) {
    const s = 1 / (Math.abs(x) + Math.abs(y) + Math.abs(z) || 1); let a = x * s, b = y * s;
    if (z < 0) { const t = (1 - Math.abs(b)) * (a >= 0 ? 1 : -1); b = (1 - Math.abs(a)) * (b >= 0 ? 1 : -1); a = t; }
    out[o] = a; out[o + 1] = b;
  }
  function octDecode(a, b, v) {
    let x = a, y = b; const z = 1 - Math.abs(a) - Math.abs(b), t = Math.max(-z, 0);
    x += x >= 0 ? -t : t; y += y >= 0 ? -t : t;
    const l = Math.hypot(x, y, z) || 1;
    v[0] = x / l; v[1] = y / l; v[2] = z / l;
  }

  // How much the fabric normal of the stitch (rather than of its parent) counts at each control point.
  const OWN = [0, 0, 0.1, 0.25, 0.5, 0.85, 1, 1, 1, 0.85, 0.5, 0.25, 0.1, 0, 0];
  const RAD = [0.92, 0.92, 0.92, 0.98, 1.06, 1.04, 0.95, 0.92, 0.95, 1.04, 1.06, 0.98, 0.92, 0.92, 0.92];
  const ext = new Float64Array((K + 3) * 4), v3 = new Float64Array(3), nBase = new Float64Array(3), nOwn = new Float64Array(3);

  /*
   * Samples one slot into out[at...]. Per sample 12 floats:
   *   0-2 position, 3 radius, 4-5 tangent (oct), 6-7 ring reference vector (oct), 8-9 fabric normal (oct),
   *   10 depth in the fabric in yarn diameters (+ = right side), 11 cm along the yarn
   * from: index in the main buffer of the slot before (frame and length carry on), or -1.
   */
  function sampleSlot(plan, cp, co, slot, out, at) {
    const { pps, radius, points, joined, bef, aft } = plan, S = STRIDE;
    for (let q = 0; q < CP; q++) ext[4 + q] = cp[co + q];
    const span = (p, q) => Math.hypot(ext[p] - ext[q], ext[p + 1] - ext[q + 1], ext[p + 2] - ext[q + 2]);
    const leg = (span(16, 24) + span(40, 48)) / (1.6 * plan.h), sink = (span(4, 12) + span(52, 60)) / (0.82 * plan.w);
    const table = plan.tables[slot >= plan.n ? 0 : (leg < 1.5 ? 0 : leg < 3 ? 3 : leg < 6 ? 6 : 9) + (sink < 1.2 ? 0 : sink < 3 ? 1 : 2)], seg = table.seg, W = table.W, DW = table.D, T0 = table.at;
    const b = joined[slot] ? bef[slot] : -1, a = aft[slot] >= 0 && joined[aft[slot]] ? aft[slot] : -1, main = plan.cp;
    for (let e = 0; e < 4; e++) {
      ext[e] = b >= 0 ? main[b * CP + 4 * (K - 1) + e] : 2 * ext[4 + e] - ext[8 + e];
      ext[(K + 2) * 4 + e] = a >= 0 ? main[a * CP + 4 + e] : 2 * ext[(K + 1) * 4 + e] - ext[K * 4 + e];
    }
    let fx = 0, fy = 0, fz = 0, len = 0, px = 0, py = 0, pz = 0;
    if (b >= 0) {
      const e = (b * (pps + 1) + pps) * S; octDecode(points[e + 6], points[e + 7], v3);
      fx = v3[0]; fy = v3[1]; fz = v3[2]; len = points[e + 11];
    } else { fx = nOwn[0]; fy = nOwn[1]; fz = nOwn[2]; }
    const r0 = radius * (1 + 0.07 * (hash01(slot * 2 + 11) - 0.5)), r1 = radius * (1 + 0.07 * (hash01((aft[slot] < 0 ? slot + 1 : aft[slot]) * 2 + 11) - 0.5));
    for (let j = 0; j <= pps; j++) {
      const s = seg[j] * 4, w = j * 4, a0 = W[w], a1 = W[w + 1], a2 = W[w + 2], a3 = W[w + 3], d0 = DW[w], d1 = DW[w + 1], d2 = DW[w + 2], d3 = DW[w + 3];
      const x = ext[s] * a0 + ext[s + 4] * a1 + ext[s + 8] * a2 + ext[s + 12] * a3;
      const y = ext[s + 1] * a0 + ext[s + 5] * a1 + ext[s + 9] * a2 + ext[s + 13] * a3;
      const z = ext[s + 2] * a0 + ext[s + 6] * a1 + ext[s + 10] * a2 + ext[s + 14] * a3;
      let tx = ext[s] * d0 + ext[s + 4] * d1 + ext[s + 8] * d2 + ext[s + 12] * d3;
      let ty = ext[s + 1] * d0 + ext[s + 5] * d1 + ext[s + 9] * d2 + ext[s + 13] * d3;
      let tz = ext[s + 2] * d0 + ext[s + 6] * d1 + ext[s + 10] * d2 + ext[s + 14] * d3;
      let l = Math.sqrt(tx * tx + ty * ty + tz * tz);
      if (l < 1e-9) { tx = 0; ty = 1; tz = 0; } else { tx /= l; ty /= l; tz /= l; }
      if (j) len += Math.sqrt((x - px) * (x - px) + (y - py) * (y - py) + (z - pz) * (z - pz));
      px = x; py = y; pz = z;
      // Carry the ring frame along without twisting it.
      let d = fx * tx + fy * ty + fz * tz; fx -= d * tx; fy -= d * ty; fz -= d * tz;
      l = Math.sqrt(fx * fx + fy * fy + fz * fz);
      if (l < 1e-6) {
        if (Math.abs(ty) < 0.9) { fx = -ty * tx; fy = 1 - ty * ty; fz = -ty * tz; } else { fx = 1 - tx * tx; fy = -tx * ty; fz = -tx * tz; }
        l = Math.sqrt(fx * fx + fy * fy + fz * fz);
      }
      fx /= l; fy /= l; fz /= l;
      const t = T0[j], k = Math.min(K - 1, t | 0), u = t - k, own = OWN[k] * (1 - u) + OWN[k + 1] * u;
      const o = at + j * S;
      out[o] = x; out[o + 1] = y; out[o + 2] = z;
      out[o + 3] = (r0 + (r1 - r0) * j / pps) * (slot < plan.n ? RAD[k] * (1 - u) + RAD[k + 1] * u : 0.95);
      oct(tx, ty, tz, out, o + 4); oct(fx, fy, fz, out, o + 6);
      oct(nBase[0] + (nOwn[0] - nBase[0]) * own, nBase[1] + (nOwn[1] - nBase[1]) * own, nBase[2] + (nOwn[2] - nBase[2]) * own, out, o + 8);
      out[o + 10] = ext[s + 3] * a0 + ext[s + 7] * a1 + ext[s + 11] * a2 + ext[s + 15] * a3;
      out[o + 11] = len;
    }
    // Round the cut ends off.
    if (b < 0) cap(out, at, S, pps, radius); if (a < 0) cap(out, at + pps * S, -S, pps, radius);
  }
  function cap(out, o, step, pps, radius) {
    const v0 = out[o + 11];
    for (let j = 0; j < pps; j++) {
      const q = o + j * step, d = Math.abs(out[q + 11] - v0) / radius;
      if (d >= 1) break;
      out[q + 3] *= Math.sqrt(Math.max(0, 1 - (1 - d) * (1 - d)));
    }
  }

  function loadNormals(plan, L, slot) {
    const { n, sim, hold } = plan, i = slot < n ? slot : plan.A[slot - n];
    const p = slot < n ? sim.parents[5 * i] : -1, a = 3 * i;
    nOwn[0] = L.nrm[a]; nOwn[1] = L.nrm[a + 1]; nOwn[2] = L.nrm[a + 2];
    if (slot >= n && plan.kind[slot - n] === X.BOBBLE) {      // a ball has its own idea of outwards
      loadFrame(fp, L, i); knobFrames(plan, slot - n); for (let e = 0; e < 3; e++) { nBase[e] = fb[9 + e]; nOwn[e] = fh[9 + e]; }
      return;
    }
    if (p >= 0 && p < n) { nBase[0] = hold[12 * p + 9]; nBase[1] = hold[12 * p + 10]; nBase[2] = hold[12 * p + 11]; } else nBase.set(nOwn);
  }

  /* The centreline for a layout. Reuses the plan's buffers; returns the plan with .points filled. */
  function yarnPath(plan, L) {
    const { n, slots, cp, bef, joined, order, pps, points, w } = plan;
    if (L.shift && L.shift.length >= 3 * n) {           // strands that lie to the side of their place in the fabric
      const at = plan.at || (plan.at = new Float32Array(3 * n)); for (let q = 0; q < 3 * n; q++) at[q] = L.pos[q] + L.shift[q];
      L = { pos: at, nrm: L.nrm, up: L.up, right: L.right };
    }
    placeHeads(plan, L);
    for (let i = 0; i < n; i++) stitchPoints(plan, L, i);
    // Neighbours agree on the middle of the sinker between them (floats start exactly where the stitch ends).
    for (let s = 0; s < n; s++) {
      const b = bef[s]; joined[s] = 0;
      if (b < 0 || b >= n) continue;
      const p = s * CP, q = b * CP + 4 * K, d = Math.hypot(cp[p] - cp[q], cp[p + 1] - cp[q + 1], cp[p + 2] - cp[q + 2]);
      if (d > 7 * w) continue;                          // not one strand after all: end it tidily
      joined[s] = 1;
      for (let e = 0; e < 4; e++) cp[p + e] = cp[q + e] = 0.5 * (cp[p + e] + cp[q + e]);
      if (plan.sim.flags[s] & F.TURN) bulge(plan, L, s, b, p, q);
    }
    for (let s = n; s < slots; s++) {
      extraPoints(plan, L, s - n);
      const b = bef[s]; joined[s] = b >= 0 ? 1 : 0;
      if (plan.kind[s - n] === X.FLOAT) {
        const a = plan.A[s - n], c = plan.B[s - n], p = a * CP + 4 * K, q = c * CP;
        const far = Math.hypot(cp[p] - cp[q], cp[p + 1] - cp[q + 1], cp[p + 2] - cp[q + 2]) > 14 * w;
        joined[s] = joined[c] = far ? 0 : 1;
        if (far) for (let i = 1; i <= K; i++) for (let e = 0; e < 3; e++) cp[s * CP + 4 * i + e] = cp[s * CP + e];
      } else if (b >= 0) {
        const p = s * CP, q = b * CP + 4 * K;
        for (let e = 0; e < 4; e++) cp[p + e] = cp[q + e] = 0.5 * (cp[p + e] + cp[q + e]);
      }
    }
    for (let m = 0; m < slots; m++) {
      const s = order[m];
      loadNormals(plan, L, s);
      sampleSlot(plan, cp, s * CP, s, points, s * (pps + 1) * STRIDE);
    }
    return plan;
  }
  const clampLen = (x, w) => x < -0.3 * w ? -0.3 * w : x > 0.6 * w ? 0.6 * w : x;
  // At a turn the yarn goes round the outside of the edge stitch: open the bend up so that the strand does not fold.
  function bulge(plan, L, s, b, p, q) {
    const cp = plan.cp, side = plan.sim.dir[s] > 0 ? -1 : 1, a = 3 * s, w = plan.w;
    // A wide U: only sideways, so that the two arms keep their distance and the yarn has room to bend.
    let u = 0, v = 0; for (let e = 0; e < 3; e++) { const x = side * L.right[a + e]; u += (cp[p + e] - cp[p + 4 + e]) * x; v += (cp[q + e] - cp[q - 4 + e]) * x; }
    for (let e = 0; e < 3; e++) {
      const out = side * L.right[a + e];
      cp[p + e] = cp[q + e] = cp[p + e] + 0.06 * w * out;
      cp[p + 4 + e] += (0.72 * clampLen(u, w) + 0.05 * w) * out; cp[q - 4 + e] += (0.72 * clampLen(v, w) + 0.05 * w) * out;
    }
    for (const o of [p, q, p + 4, q - 4]) cp[o + 3] *= 0.35;      // the edge lies open to the light
  }

  /*
   * Loops on a needle. For count stitches ids[], bends each loop from its place in the finished fabric (amount 0) to
   * hang over a needle (amount 1): right leg in front, left leg behind, as they sit on a real needle.
   * axis: per loop 7 floats, a point on the needle's axis, the axis direction towards RS-right, the needle's radius there.
   * Writes samples to out in the same format as yarnPath.
   */
  const NX = [0, 0, 0, 0.13, 0.22, 0.20, 0.12, 0.0], NYZ = [0, 0, 0, 0, 0.62, 0.98, 0.80, 0], live = new Float32Array(CP), side3 = new Float64Array(9);
  function yarnOnNeedle(plan, L, ids, count, axis, amount, out) {
    const { cp, pps, radius, D } = plan;
    for (let c = 0; c < count; c++) {
      const i = ids[c], o = i * CP, g = amount[c], a = 7 * c, side = plan.sim.dir[i] > 0 ? -1 : 1, rr = axis[a + 6] + radius * 0.92;
      for (let q = 0; q < CP; q++) live[q] = cp[o + q];
      if (g > 0) {
        // needle frame: along, up (loop's up made square to the needle), front
        let ax = axis[a + 3], ay = axis[a + 4], az = axis[a + 5], ux = L.up[3 * i], uy = L.up[3 * i + 1], uz = L.up[3 * i + 2];
        const d = ax * ux + ay * uy + az * uz; ux -= d * ax; uy -= d * ay; uz -= d * az;
        const l = Math.hypot(ux, uy, uz) || 1; ux /= l; uy /= l; uz /= l;
        side3[0] = ay * uz - az * uy; side3[1] = az * ux - ax * uz; side3[2] = ax * uy - ay * ux;
        // the foot of the leg that has to change sides on its way up starts a little nearer to that side
        const f = plan.sim.face[i] < 0 ? -1 : 1, foot = (side === f ? 11 : 3) * 4;
        for (let e = 0; e < 3; e++) live[foot + e] -= side3[e] * f * 0.75 * D * g;
        for (let k = 4; k <= 10; k++) {
          const m = k <= 7 ? k : 14 - k, s = k <= 7 ? side : -side;       // s=+1: right leg, in front
          const x = NX[m] * s * plan.w, z = s * NYZ[m] * rr, y = m === 7 ? rr : m === 6 ? 0.62 * rr : m === 5 ? -0.25 * rr : -1.05 * rr;
          const t = g * (m === 4 ? 0.55 : 1), q = 4 * k;
          live[q] += (axis[a] + ax * x + ux * y + side3[0] * z - live[q]) * t;
          live[q + 1] += (axis[a + 1] + ay * x + uy * y + side3[1] * z - live[q + 1]) * t;
          live[q + 2] += (axis[a + 2] + az * x + uz * y + side3[2] * z - live[q + 2]) * t;
          live[q + 3] += (z / D * 1.2 - live[q + 3]) * t;
        }
      }
      loadNormals(plan, L, i);
      sampleSlot(plan, live, 0, i, out, c * (pps + 1) * STRIDE);
    }
    return out;
  }

  /* ------------------------------------------------------------------ mesh */

  /*
   * The whole piece as one indexed triangle mesh. Stitch i owns vertices [i*vertsPerStitch, (i+1)*vertsPerStitch) and
   * indices [i*indexPerStitch, (i+1)*indexPerStitch): setDrawRange(0, k*indexPerStitch) shows the work after k
   * stitches. The extras (floats, cast-on edge, ...) follow after the n stitches, sorted by the stitch they belong to:
   * extras.owner[e], in slots n..n+extras.count-1.
   */
  function buildYarn(sim, layout, opts) {
    opts = opts || {};
    const n = sim.n | 0;
    let radial = opts.radial || (n <= 4000 ? 9 : n <= 12000 ? 7 : 5), pps = opts.pointsPerStitch || 0;
    if (!pps) { pps = defaultPoints(n); while (pps > 8 && n * 1.15 * (pps + 1) * (radial + 1) > 2.4e6) pps -= 2; }
    const plan = createYarnPlan(sim, { pointsPerStitch: pps, radius: opts.radius });
    yarnPath(plan, layout);
    const { slots, points, owner } = plan, rings = pps + 1, R1 = radial + 1, vps = rings * R1, ips = pps * radial * 6;
    const position = new Float32Array(slots * vps * 3), normal = new Float32Array(slots * vps * 3), uv = new Float32Array(slots * vps * 2);
    const color = new Float32Array(slots * vps * 3), stitch = new Float32Array(slots * vps), index = new Uint32Array(slots * ips), centre = new Float32Array(slots * rings * 3);
    const cs = new Float64Array(R1), sn = new Float64Array(R1), t = new Float64Array(3), f = new Float64Array(3);
    for (let a = 0; a < R1; a++) { cs[a] = Math.cos(2 * Math.PI * a / radial); sn[a] = Math.sin(2 * Math.PI * a / radial); }
    const yarns = (sim.program && sim.program.yarns) || [], pal = new Float32Array(3 * 256);
    for (let y = 0; y < 256; y++) hexToLinear(yarns[y] ? yarns[y].color : '#cccccc', pal, 3 * y);
    let vi = 0, ii = 0;
    for (let s = 0; s < slots; s++) {
      const own = owner[s], y = 3 * sim.yarn[own], base = s * vps;
      for (let j = 0; j < rings; j++) {
        const o = (s * rings + j) * STRIDE, r = points[o + 3], x0 = points[o], y0 = points[o + 1], z0 = points[o + 2], ce = 3 * (s * rings + j);
        centre[ce] = x0; centre[ce + 1] = y0; centre[ce + 2] = z0;
        octDecode(points[o + 4], points[o + 5], t); octDecode(points[o + 6], points[o + 7], f);
        const bx = t[1] * f[2] - t[2] * f[1], by = t[2] * f[0] - t[0] * f[2], bz = t[0] * f[1] - t[1] * f[0];
        for (let a = 0; a < R1; a++, vi++) {
          const nx = f[0] * cs[a] + bx * sn[a], ny = f[1] * cs[a] + by * sn[a], nz = f[2] * cs[a] + bz * sn[a], q = 3 * vi;
          position[q] = x0 + nx * r; position[q + 1] = y0 + ny * r; position[q + 2] = z0 + nz * r;
          normal[q] = nx; normal[q + 1] = ny; normal[q + 2] = nz;
          uv[2 * vi] = a / radial; uv[2 * vi + 1] = points[o + 11];
          color[q] = pal[y]; color[q + 1] = pal[y + 1]; color[q + 2] = pal[y + 2]; stitch[vi] = own;
        }
      }
      for (let j = 0; j < pps; j++) for (let a = 0; a < radial; a++) {
        const p = base + j * R1 + a, q = p + R1;
        index[ii++] = p; index[ii++] = p + 1; index[ii++] = q; index[ii++] = q; index[ii++] = p + 1; index[ii++] = q + 1;
      }
    }
    return {
      position, normal, uv, color, stitch, index, indexPerStitch: ips, vertsPerStitch: vps, centre, pointsPerStitch: pps, radial,
      radius: plan.radius, extras: { count: plan.extras, owner: owner.subarray(n) },
    };
  }

  KNIT.T = KNIT.T || T;
  KNIT.F = KNIT.F || F;
  KNIT.createYarnPlan = createYarnPlan;
  KNIT.yarnPath = yarnPath;
  KNIT.yarnOnNeedle = yarnOnNeedle;
  KNIT.yarnRadius = yarnRadius;
  KNIT.buildYarn = buildYarn;
  KNIT.hexToLinear = hexToLinear;
})();
