// node test/layout.test.js  - shape, size and behaviour checks for the cloth (app/js/layout.js) on hand-made graphs,
// and on every library pattern once the language and the machine are present.
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path');
const { fx, Knitter } = require('./layout.fixtures.js');
require('../app/js/layout.js');
const KNIT = globalThis.KNIT;
let passed = 0; const queue = [];
const test = (name, f) => queue.push([name, f]);
const near = (a, b, tol, what) => assert(Math.abs(a - b) <= tol, `${what}: ${a.toFixed(3)} should be ${b} +- ${tol}`);
const P = (L, i) => [L.pos[3 * i], L.pos[3 * i + 1], L.pos[3 * i + 2]];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const mean = (L, ids) => ids.reduce((s, i) => { const p = P(L, i); return [s[0] + p[0] / ids.length, s[1] + p[1] / ids.length, s[2] + p[2] / ids.length]; }, [0, 0, 0]);
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, k) => a + k);
const rowIds = (sim, r) => { const R = sim.rows.at(r); return range(R.first, R.last); };
/** Fraction of stitches whose stated normal agrees with right x up measured from their actual neighbours. */
function sane(sim, L, name) {
  const { n } = sim; let long = 0, edges = 0, flipped = 0, seen = 0;
  for (const A of [L.pos, L.nrm, L.up, L.right, L.strain]) for (const v of A) assert(Number.isFinite(v), name + ' has a non-finite value');
  const w = 10 / sim.program.gauge.sts;
  for (let i = 0; i < n; i++) {
    for (const A of [L.nrm, L.up, L.right]) near(Math.hypot(A[3 * i], A[3 * i + 1], A[3 * i + 2]), 1, 1e-3, name + ' unit frame');
    near(L.nrm[3 * i] * L.up[3 * i] + L.nrm[3 * i + 1] * L.up[3 * i + 1] + L.nrm[3 * i + 2] * L.up[3 * i + 2], 0, 1e-3, name + ' up is square to normal');
    const p = sim.prev[i];
    if (p >= 0 && !(sim.flags[i] & 1) && sim.row[p] === sim.row[i]) {
      edges++; if (dist(P(L, i), P(L, p)) > 2.6 * w) long++;
      // neighbours lie on the proper side
      const s = sim.dir[i] < 0 ? 1 : -1, d = [0, 1, 2].reduce((t, k) => t + (L.pos[3 * p + k] - L.pos[3 * i + k]) * L.right[3 * i + k], 0) * s; seen++; if (d < 0) flipped++;
    }
  }
  assert(long <= 0.004 * edges, `${name}: ${long} of ${edges} course gaps are torn open`);
  assert(flipped <= 0.02 * seen, `${name}: ${flipped} of ${seen} stitches are folded over`);
}
const lay = (name, opts) => { const sim = typeof name === 'string' ? fx[name]() : name; const L = KNIT.layout(sim, opts); sane(sim, L, typeof name === 'string' ? name : 'sim'); return { sim, L }; };

for (const mode of ['relax', 'hang', 'stretch']) for (const name of Object.keys(fx)) test(`${name} is sane in ${mode} mode`, () => lay(name, { mode, quality: 0.3 }));

test('stockinette 20 x 28 at gauge 20/28 is about 10 x 10 cm and flat', () => {
  const { L } = lay('stockinette'); near(L.size.w, 9.7, 0.5, 'width'); near(L.size.h, 10, 0.4, 'height'); assert(L.size.d < 1);
  for (let i = 0; i < 580; i++) { assert(L.nrm[3 * i + 2] > 0.8, 'right side faces +z'); assert(L.up[3 * i + 1] > 0.9, 'grows upward'); }
  near(L.bounds.min[0] + L.bounds.max[0], 0, 0.1, 'centred in x');
});
test('textures: ribs draw in, garter and seed are short', () => {
  const flat = new Knitter().castOn(40).stockinette(28).sim(), W = KNIT.layout(flat).size;
  const r2 = lay('rib22').L.size, r1 = lay('rib11').L.size, g = lay('garter').L.size, s = lay('seed').L.size;
  assert(r2.w / W.w > 0.5 && r2.w / W.w < 0.75, '2x2 rib ' + r2.w / W.w); assert(r1.w / W.w > 0.5 && r1.w / W.w < 0.75, '1x1 rib ' + r1.w / W.w);
  near(g.h / W.h, 0.7, 0.06, 'garter height'); near(s.h / W.h, 0.88, 0.05, 'seed height'); near(s.w, 10, 0.5, 'seed keeps its width');
});
test('rib relief: knit columns forward, purl columns back; garter purl ridges forward', () => {
  const { sim, L } = lay('rib22'); let k = 0, p = 0, a = 0, b = 0; for (const i of rowIds(sim, 14)) if (sim.face[i] > 0) { k += L.pos[3 * i + 2]; a++; } else { p += L.pos[3 * i + 2]; b++; }
  assert(k / a - p / b > 0.15, 'depth ' + (k / a - p / b));
  const g = lay('garter'), z = r => mean(g.L, rowIds(g.sim, r))[2], purl = g.sim.face[g.sim.rows[14].first] < 0 ? 14 : 15; assert(z(purl) - z(purl === 14 ? 15 : 14) > 0.05, 'garter ridges');
});
test('a tube is round, upright and faces outward', () => {
  const { sim, L } = lay('tube'), R = 60 * 0.5 / (2 * Math.PI);
  for (const r of [5, 20, 38]) { const ids = rowIds(sim, r), c = mean(L, ids), q = ids.map(i => Math.hypot(P(L, i)[0] - c[0], P(L, i)[2] - c[2])); assert(Math.max(...q) / Math.min(...q) < 1.06, 'round'); near(q.reduce((x, y) => x + y) / q.length, R, 0.15 * R, 'radius');
    for (const i of ids) assert((P(L, i)[0] - c[0]) * L.nrm[3 * i] + (P(L, i)[2] - c[2]) * L.nrm[3 * i + 2] > 0.8 * R, 'outward normal'); }
  near(L.size.h, 14.6, 0.6, 'height');
});
test('an i-cord is a thin straight cord', () => { const { L } = lay('icord'); assert(L.size.h > 16 && L.size.w < 2 && L.size.d < 2, JSON.stringify(L.size)); });
test('hat: ribbed cuff narrower than the body, crown closed on top', () => {
  const { sim, L } = lay('hat'), rad = r => { const ids = rowIds(sim, r), c = mean(L, ids); return ids.reduce((s, i) => s + Math.hypot(P(L, i)[0] - c[0], P(L, i)[2] - c[2]), 0) / ids.length; };
  assert(rad(-1) < 0.8, 'crown closed: ' + rad(-1)); assert(rad(4) < 0.85 * rad(24), 'cuff draws in');
  const top = mean(L, rowIds(sim, -1)); assert(top[1] > 0.9 * L.size.h, 'crown is the top'); assert(!L.flipped, 'a hat stands on its brim'); near(L.size.w, L.size.d, 1, 'round');
});
test('short rows make a cup, not a fold', () => { const { L } = lay('heelCup'); assert(L.size.d > 4, 'depth ' + L.size.d); });
test('cables pull in and the strands pass in front of each other', () => {
  const { sim, L } = lay('cable'); const plain = lay(new Knitter().castOn(24).stockinette(32).sim()).L; assert(L.size.w < 0.94 * plain.size.w, L.size.w + ' vs ' + plain.size.w);
  let f = 0, b = 0, m = 0, q = 0; for (let i = 0; i < sim.n; i++) { if (sim.layer[i] > 0) { f += P(L, i)[2]; m++; } if (sim.layer[i] < 0) { b += P(L, i)[2]; q++; } } assert(f / m - b / q > 0.3, 'strand depth ' + (f / m - b / q));
});
test('increases: a triangle widens flat, a ruffle leaves the plane', () => {
  const t = lay('triangle').L.size; assert(t.w > 22 && t.d < 1.5, JSON.stringify(t)); const r = lay('ruffle').L.size; assert(r.d > 2, 'ruffle depth ' + r.d);
});
test('seamed panels close into a tube with the wrong sides inside', () => {
  const { sim, L } = lay('panels'); let worst = 0; for (let k = 0; k < sim.links.length; k += 2) worst = Math.max(worst, dist(P(L, sim.links[k]), P(L, sim.links[k + 1]))); assert(worst < 1, 'seam gap ' + worst);
  near(L.size.w / L.size.d, 1, 0.25, 'round'); const f = mean(L, range(sim.pieces[0].first, sim.pieces[0].last)), b = mean(L, range(sim.pieces[1].first, sim.pieces[1].last)); assert(dist(f, b) > 3, 'facing each other');
  const c = [(f[0] + b[0]) / 2, 0, (f[2] + b[2]) / 2]; let out = 0; for (let i = 0; i < sim.n; i++) if ((P(L, i)[0] - c[0]) * L.nrm[3 * i] + (P(L, i)[2] - c[2]) * L.nrm[3 * i + 2] > 0) out++; assert(out > 0.98 * sim.n, 'right sides outward');
});
test('a strip sewn to itself is a tube', () => { const { L } = lay('sewnTube'); near(L.size.w / L.size.d, 1, 0.15, 'round'); near(L.size.w, 44 * 0.5 / Math.PI, 1.2, 'diameter'); });
test('a cushion sewn all round is a pillow', () => { const { sim, L } = lay('cushion'); assert(L.size.d > 4 && L.size.d < 8.5, 'puffed ' + L.size.d); assert(L.size.w > 12.5 && L.size.h > 12.5, 'still square'); let worst = 0; for (let k = 0; k < sim.links.length; k += 2) worst = Math.max(worst, dist(P(L, sim.links[k]), P(L, sim.links[k + 1]))); assert(worst < 1.2, 'seam gap ' + worst); });
test('a mitt grows its thumb out of the side of the hand', () => {
  const { sim, L } = lay('mitt'), hand = mean(L, rowIds(sim, 52)), thumb = mean(L, rowIds(sim, -1)); assert(Math.hypot(hand[0] - thumb[0], hand[2] - thumb[2]) > 3, "thumb stands clear"); assert(thumb[1] > hand[1] * 0.6, 'and points up');
});
test('three-needle bind-off stands two pieces face to face', () => { const { sim, L } = lay('threeNeedle'), a = mean(L, rowIds(sim, 10)), b = mean(L, rowIds(sim, 31)); assert(dist(a, b) < 3, 'layers ' + dist(a, b)); near(L.size.w, 7.6, 0.7, 'width'); let s = 0; for (const i of rowIds(sim, 10)) s += L.nrm[3 * i + 2]; let t = 0; for (const i of rowIds(sim, 31)) t += L.nrm[3 * i + 2]; assert(s * t < 0, 'right sides look away from each other'); });
test('loose pieces lie side by side without touching', () => {
  const { sim, L } = lay('loose'), box = p => { let a = 1e9, b = -1e9; for (let i = p.first; i <= p.last; i++) { a = Math.min(a, L.pos[3 * i]); b = Math.max(b, L.pos[3 * i]); } return [a, b]; }; const b = sim.pieces.map(box); assert(b[0][1] < b[1][0] - 1 && b[1][1] < b[2][0] - 1);
});
for (const name of ['yoke', 'bottomUpYoke']) test(name + ': sleeves branch off either side, neck on top', () => {
  const { sim, L } = lay(name); assert(L.size.w > 1.35 * L.size.d, 'sleeves spread sideways ' + JSON.stringify(L.size));
  const neck = name === 'yoke' ? rowIds(sim, 0) : rowIds(sim, -1); assert(mean(L, neck)[1] > 0.9 * L.size.h, 'neck on top');
});
test('a cuff-down sock turns its heel and stands cuff up', () => {
  const { sim, L } = lay('sock'); assert(L.flipped); assert(mean(L, rowIds(sim, 0))[1] > 0.9 * L.size.h, 'cuff up');
  const toe = mean(L, rowIds(sim, -1)), cuff = mean(L, rowIds(sim, 0)); assert(Math.hypot(toe[0] - cuff[0], toe[2] - cuff[2]) > 7, 'the foot points forward');
});
test('flat rows joined into a round close up', () => { const { L } = lay('flatThenRound'); near(L.size.w / L.size.d, 1, 0.12, 'round'); near(L.size.h, 10.7, 0.7, 'height'); });
test('stretch widens and opens rib, hang lengthens', () => {
  const a = lay('rib22').L, b = lay('rib22', { mode: 'stretch' }).L, c = lay('tube').L, d = lay('tube', { mode: 'hang' }).L; assert(b.size.w > 1.35 * a.size.w); assert(b.strain.reduce((x, y) => x + y) / b.strain.length > 0.05, 'stretch shows as tension'); assert(d.size.h > 1.02 * c.size.h && d.size.w < c.size.w);
});
test('deterministic, and quality changes effort, not shape', () => {
  const a = KNIT.layout(fx.hat()), b = KNIT.layout(fx.hat()), c = KNIT.layout(fx.hat(), { quality: 1 }); assert.deepStrictEqual(a.pos, b.pos); near(c.size.h, a.size.h, 0.4, 'height'); near(c.size.w, a.size.w, 0.4, 'width');
});
test('messy graphs never break it', () => {
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let t = 0; t < 40; t++) {
    const k = new Knitter(8 + Math.floor(rnd() * 40), 10 + Math.floor(rnd() * 50)).castOn(1 + Math.floor(rnd() * 40)); if (rnd() < 0.5) k.join();
    const ops = ['k', 'k', 'k', 'p', 'yo', 'k2tog', 'kfb', 'sl', 'cdd', 'm1', 'bo', 'w&t', 'c4f', 'co'];
    for (let r = 0; r < 25; r++) k.row(Array.from({ length: 1 + Math.floor(rnd() * 7) }, () => ops[Math.floor(rnd() * ops.length)]).concat('k'), [], []);
    const sim = k.sim(); if (rnd() < 0.5) sim.links = Int32Array.from({ length: 20 }, () => Math.floor(rnd() * sim.n));
    if (t % 5 === 0) for (let q = 0; q < 10; q++) sim.parents[Math.floor(rnd() * sim.parents.length)] = Math.floor(rnd() * sim.n * 1.2) - 2;
    const L = KNIT.layout(sim, { mode: ['relax', 'hang', 'stretch'][t % 3], quality: 0.2 }); for (const A of [L.pos, L.nrm, L.up, L.right, L.strain]) for (const v of A) assert(Number.isFinite(v), 'finite, case ' + t);
    const reach = sim.n * 10 / sim.program.gauge.sts + 60; assert(L.size.w < reach && L.size.h < reach && L.size.d < reach, 'no explosion, case ' + t);
  }
  assert.strictEqual(KNIT.layout({ n: 0 }).pos.length, 0);
});
test('20k stitches in under 6 seconds', () => { const sim = fx.tube(200, 100), t = Date.now(); KNIT.layout(sim); const ms = Date.now() - t; assert(ms < 6000, ms + ' ms'); });
test('tugging: the stitch follows the hand, the far side stays, and it springs back', () => {
  const sim = fx.stockinette(30, 40), r = KNIT.createRelaxer(sim), a = r.layout(), id = sim.rows[20].first + 15, p = P(a, id);
  r.grab(id, p); r.move([p[0] + 1, p[1], p[2] + 4]); for (let k = 0; k < 40; k++) r.step(4); const b = r.layout(); sane(sim, b, 'tugged');
  assert(P(b, id)[2] - p[2] > 1.5, 'follows ' + (P(b, id)[2] - p[2])); assert(dist(P(a, 0), P(b, 0)) < 1.5, 'corner stays'); assert(!r.settled);
  r.release(); let k = 0; for (; k < 400 && !r.settled; k++) r.step(4); assert(r.settled, 'comes to rest'); assert(dist(P(r.layout(), id), p) < 0.4, 'springs back');
  r.grab(3, [1e9, NaN, 0]); r.step(5); r.move([1e6, 1e6, 1e6]); for (let q = 0; q < 60; q++) r.step(4); for (const v of r.layout().pos) assert(Math.abs(v) < 200, 'even a wild pull is bounded');
});

// ---- engine, on this thread, with a stand-in for the language and the machine when they are not there yet
const real = ['language.js', 'machine.js'].every(f => fs.existsSync(path.join(__dirname, '../app/js', f)));
if (real) { require('../app/js/language.js'); require('../app/js/machine.js'); }
test('a slow page sets the pace of the poses, and a page that never answers does not stop them', async () => {
  const keep = [KNIT.compile, KNIT.simulate]; KNIT.compile = t => t; KNIT.simulate = t => fx[t]();
  try {
    let poses = 0, ready = null, answer = 150; const host = KNIT._createHost(m => { if (m.type === 'done') ready(); if (m.type === 'pose') { poses++; if (answer) setTimeout(() => host({ cmd: 'drawn' }), answer); } }, 14);
    const done = new Promise(r => { ready = r; }); host({ id: 1, cmd: 'run', text: 'tiny' }); await done;
    host({ cmd: 'grab', stitch: 12, p: null }); await new Promise(r => setTimeout(r, 1000)); assert(poses >= 3 && poses <= 9, poses + ' poses in a second at 150 ms each');
    answer = 0; poses = 0; await new Promise(r => setTimeout(r, 1400)); assert(poses >= 2 && poses <= 5, poses + ' poses without an answer'); host({ cmd: 'release' }); host({ cmd: 'drawn' }); answer = 1; await new Promise(r => setTimeout(r, 2500)); const n = poses; await new Promise(r => setTimeout(r, 500)); assert.strictEqual(poses, n, 'and it ends');
  } finally { [KNIT.compile, KNIT.simulate] = keep; }
});
test('engine: progress, cancellation, relayout, live poses, errors', async () => {
  const keep = [KNIT.compile, KNIT.simulate]; KNIT.compile = t => { if (t === 'boom') throw new Error('bad wool'); return t; }; KNIT.simulate = t => fx[t]();
  try {
    const e = KNIT.createEngine(); assert.strictEqual(e.kind, 'main'); const seen = [];
    const first = e.run('yoke', {}).then(() => 'done', x => x); await new Promise(r => setTimeout(r, 30));
    const out = await e.run('hat', {}, p => seen.push(p)); const x = await first; assert(x.cancelled === true, 'older run is cancelled');
    assert.strictEqual(out.sim.n, fx.hat().n); assert(out.layout.size.h > 10); assert(seen.some(p => p.stage === 'reading') && seen.some(p => p.stage === 'knitting') && seen.some(p => p.stage === 'shaping' && p.f > 0));
    const s = await e.relayout({ mode: 'stretch' }); assert(s.layout.size.w > out.layout.size.w); assert(s.sim.n === out.sim.n);
    let poses = 0, last = null; e.onPose = m => { poses++; last = m; }; const p = P(s.layout, 1500); e.grab(1500, p); e.move([p[0] * 1.4, p[1], p[2] * 1.4]); await new Promise(r => setTimeout(r, 500)); e.release(); assert(poses > 3, poses + ' poses'); assert(last.pos.length === 3 * s.sim.n);
    await new Promise(r => setTimeout(r, 4000)); const n = poses; await new Promise(r => setTimeout(r, 300)); assert.strictEqual(poses, n, 'the stream stops when the fabric rests');
    await assert.rejects(e.run('boom'), /bad wool/); await assert.rejects(e.relayout({}), /nothing on the needles/); assert((await e.run('tiny')).sim.n === 25);
    e.dispose();
  } finally { [KNIT.compile, KNIT.simulate] = keep; }
});
if (real) { require('../app/js/library.js'); for (const p of KNIT.library) test('library: ' + p.id, () => { const sim = KNIT.simulate(KNIT.compile(p.text)); sane(sim, KNIT.layout(sim), p.id); }); }

const TOE_UP = `title: Toe-up sock
gauge: 26 sts 36 rows
needles: 4 mm
yarn A: #8aa7c4 Sky
yarn B: #c8553d Rust

piece: Sock
Cast on 16 sts with B. Join in the round.
Round 1: Knit.
Round 2: *k1, m1l, k6, m1r, k1; rep from * to end. (20 sts)
Round 3: Knit.
Round 4: *k1, m1l, k8, m1r, k1; rep from * to end. (24 sts)
Round 5: Knit.
Round 6: *k1, m1l, k10, m1r, k1; rep from * to end. (28 sts)
Round 7: Knit.
Round 8: *k1, m1l, k12, m1r, k1; rep from * to end. (32 sts)
Round 9: Knit.
Round 10: *k1, m1l, k14, m1r, k1; rep from * to end. (36 sts)
Round 11: Knit.
Round 12: *k1, m1l, k16, m1r, k1; rep from * to end. (40 sts)
Round 13: Knit.
Round 14: *k1, m1l, k18, m1r, k1; rep from * to end. (44 sts)
Round 15: Knit.
Round 16: *k1, m1l, k20, m1r, k1; rep from * to end. (48 sts)
Round 17: Knit.
With A, knit 30 rounds.
Row 1 (RS): With B, k23, w&t.
Row 2: p22, w&t.
Row 3: k21, w&t.
Row 4: p20, w&t.
Row 5: k19, w&t.
Row 6: p18, w&t.
Row 7: k17, w&t.
Row 8: p16, w&t.
Row 9: k15, w&t.
Row 10: p14, w&t.
Row 11: k13, w&t.
Row 12: p12, w&t.
Row 13: k11, w&t.
Row 14: p10, w&t.
Row 15: k9, w&t.
Row 16: p8, w&t.
Row 17: k9, w&t.
Row 18: p10, w&t.
Row 19: k11, w&t.
Row 20: p12, w&t.
Row 21: k13, w&t.
Row 22: p14, w&t.
Row 23: k15, w&t.
Row 24: p16, w&t.
Row 25: k17, w&t.
Row 26: p18, w&t.
Row 27: k19, w&t.
Row 28: p20, w&t.
Row 29: k21, w&t.
Row 30: p22, w&t.
With A, knit 30 rounds.
With B, work 10 rounds in k2p2 rib.
Bind off all sts.`;
// ---- shapes of real garments, knitted by the real machine (library patterns, so they are skipped until it exists)
if (real) {
  const cache = new Map(), knit = id => {
    if (!cache.has(id)) { const p = KNIT.library.find(x => x.id === id); assert(p, 'no pattern ' + id); const sim = KNIT.simulate(KNIT.compile(p.text)); cache.set(id, { sim, L: KNIT.layout(sim) }); }
    return cache.get(id);
  };
  const box = (L, ids, k) => { let a = Infinity, b = -Infinity; for (const i of ids) { a = Math.min(a, L.pos[3 * i + k]); b = Math.max(b, L.pos[3 * i + k]); } return [a, b]; }, wide = ([a, b]) => b - a;
  const has = id => KNIT.library.some(x => x.id === id), shape = (id, name, f) => { if (has(id)) test(name, () => f(knit(id))); };
  shape('little-robin-jumper', 'a top-down jumper stands neck up, sleeves out, without a fold at the underarm', ({ sim, L }) => {
    assert(L.flipped, 'turned neck up'); const neck = mean(L, rowIds(sim, 0)); assert(neck[1] > 0.9 * L.size.h, 'the neck is on top');
    assert(L.size.w > 2.2 * L.size.d, 'sleeves to the sides');
    // Body rounds follow each other downward all the way from the divide.
    const body = sim.rows.map((r, k) => k).filter(k => sim.rows[k].last - sim.rows[k].first + 1 === 102).slice(0, 30), y = body.map(k => mean(L, rowIds(sim, k))[1]);
    assert(body.length > 20); for (let k = 1; k < y.length; k++) assert(y[k] < y[k - 1] - 0.1, `body round ${k} hangs below the one before`);
    const z = body.map(k => wide(box(L, rowIds(sim, k), 2))); assert(Math.max(...z) < 1.2 * Math.min(...z), 'the yoke does not overhang the body');
  });
  test('a top-down raglan whose sleeves begin with picked up stitches stands neck up too', () => {
    const sleeve = q => `Return 38 sts from holder ${q} to needle.\nPick up and knit 4 sts.\nJoin in the round.\nKnit 30 rounds.\nBind off all sts.\n`;
    const sim = KNIT.simulate(KNIT.compile(`gauge: 18 sts 24 rows
piece: Jumper
Cast on 64 sts. Join in the round.
Round 1: Knit.
Round 2: k22, pm, k10, pm, k22, pm, k10, pm.
Round 3: *k1, m1l, k to 1 st before marker, m1r, k1, sm; rep from * to end.
Round 4: Knit.
Repeat rounds 3-4 13 more times.
Round 31: k50, place next 38 sts on holder Left, co 4, k50, place next 38 sts on holder Right, co 4.
Rounds 32-70: Knit.
Bind off all sts.
${sleeve('Left')}${sleeve('Right')}`)); assert.deepStrictEqual(sim.diagnostics.filter(d => d.level === 'error'), []);
    const L = KNIT.layout(sim); sane(sim, L, 'raglan'); assert(mean(L, rowIds(sim, 0))[1] > 0.9 * L.size.h, 'neck on top'); assert(L.size.w > 2 * L.size.d, 'sleeves out');
  });
  for (const id of ['harbour-sock', 'duckling-sock']) shape(id, id + ' stands cuff up with the toe at the bottom', ({ sim, L }) => { const cuff = mean(L, rowIds(sim, 0))[1], toe = mean(L, rowIds(sim, -1))[1]; assert(cuff > 0.85 * L.size.h && toe < 0.3 * L.size.h, `cuff ${cuff} toe ${toe} of ${L.size.h}`); });
  const axisUp = (L, sim, k) => { // which way a round looks: its area vector, as an upright share 0..1
    const ids = rowIds(sim, k), c = mean(L, ids); let v = [0, 0, 0]; ids.forEach((i, q) => { const a = P(L, i).map((x, e) => x - c[e]), b = P(L, ids[(q + 1) % ids.length]).map((x, e) => x - c[e]); v = [v[0] + a[1] * b[2] - a[2] * b[1], v[1] + a[2] * b[0] - a[0] * b[2], v[2] + a[0] * b[1] - a[1] * b[0]]; });
    return v.map(x => x / Math.hypot(...v));
  };
  for (const id of ['harbour-sock', 'duckling-sock']) shape(id, id + ' has a real heel: leg and foot are at an angle', ({ sim, L }) => {
    const a = axisUp(L, sim, 6), b = axisUp(L, sim, -14), bend = Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180 / Math.PI;
    assert(Math.abs(a[1]) > 0.93, 'the leg stands upright ' + a); assert(bend > 40, 'bend ' + bend); assert(L.size.w > 0.5 * L.size.h, 'the foot sticks out');
  });
  test('a toe-up sock stands cuff up however it is worn', () => {
    const sim = KNIT.simulate(KNIT.compile(TOE_UP)); for (const mode of ['relax', 'stretch']) { const L = KNIT.layout(sim, { mode }); sane(sim, L, 'toe-up ' + mode); assert(mean(L, rowIds(sim, -1))[1] > 0.9 * L.size.h, 'cuff on top, ' + mode); assert(Math.abs(axisUp(L, sim, -3)[1]) > 0.9, 'and level, ' + mode); }
  });
  shape('friendship-cord', 'a cord sewn end to end is an open ring', ({ sim, L }) => {
    const c = mean(L, range(0, sim.n - 1)); let near0 = Infinity; for (let i = 0; i < sim.n; i++) near0 = Math.min(near0, dist(P(L, i), c));
    assert(near0 > 0.25 * L.size.h, 'open in the middle: ' + near0); assert(L.size.w > 0.6 * L.size.h && L.size.d < 0.4 * L.size.w, JSON.stringify(L.size)); assert(dist(mean(L, rowIds(sim, 0)), mean(L, rowIds(sim, -1))) < 1.2, 'the ends meet');
    const R = sim.rows.map((r, q) => dist(mean(L, rowIds(sim, q)), c)); assert(Math.max(...R) < 1.13 * Math.min(...R), 'a circle, not a drop with a point at the seam: ' + Math.min(...R) + ' to ' + Math.max(...R));
  });
  shape('skerry-scarf', 'cable strands travel sideways, the fabric under them does not', ({ sim, L }) => {
    const w = 10 / sim.program.gauge.sts; let most = 0; for (let i = 0; i < sim.n; i++) most = Math.max(most, Math.hypot(L.shift[3 * i], L.shift[3 * i + 1], L.shift[3 * i + 2])); assert(most > 0.6 * w && most < 6 * w, 'shift ' + most / w);
  });
  for (const id of ['nordlys-hat', 'skerry-scarf', 'sweetheart-cushion', 'friendship-cord', 'little-robin-jumper']) shape(id, 'tugging hard never folds or tears: ' + id, ({ sim }) => {
    const r = KNIT.createRelaxer(sim), a = r.layout(); for (const at of [0.5, 0.02]) {
      const id0 = Math.floor(at * sim.n), p = P(a, id0), far = 0.4 * Math.max(a.size.w, a.size.h); r.grab(id0, p);
      for (const d of [[far, 0.3 * far, 0], [-far, 0, far]]) { r.move(p.map((v, e) => v + d[e])); for (let q = 0; q < 14; q++) r.step(3); const b = r.layout(); sane(sim, b, id + ' tugged'); assert(dist(P(b, id0), p) > 0.45 * Math.hypot(...d), 'comes along'); }
      r.release(); for (let q = 0; q < 200 && !r.settled; q++) r.step(4); assert(r.settled && dist(P(r.layout(), id0), p) < 0.5, 'springs back');
    }
  });
  shape('plaited-headband', 'a strip sewn end to end is a hoop, right side out', ({ sim, L }) => {
    near(L.size.w / L.size.d, 1, 0.12, 'round'); assert(L.size.h < 0.75 * L.size.w); const c = mean(L, range(0, sim.n - 1)); let out = 0;
    for (let i = 0; i < sim.n; i++) if ((L.pos[3 * i] - c[0]) * L.nrm[3 * i] + (L.pos[3 * i + 2] - c[2]) * L.nrm[3 * i + 2] > 0) out++; assert(out > 0.97 * sim.n, 'right side out: ' + out / sim.n);
  });
  shape('tidepool-cowl', 'brioche keeps its stitch count: the cowl is an upright tube', ({ L }) => { near(L.size.w / L.size.d, 1, 0.1, 'round'); assert(L.size.w > 14 && L.size.w < 19, 'width ' + L.size.w); assert(L.size.h > 9 && L.size.h < 16, 'height ' + L.size.h); });
  shape('corner-dishcloth', 'a cloth from corner to corner is a square standing on its tip', ({ L }) => { near(L.size.w / L.size.h, 1, 0.2, 'square'); assert(L.size.d < 1, 'flat'); });
  shape('old-shale-scarf', 'feather and fan lies flat with straight sides', ({ sim, L }) => {
    assert(L.size.d < 1); const mid = [10, 30, 50, 70, 90].map(r => mean(L, rowIds(sim, r))[0]); assert(Math.max(...mid) - Math.min(...mid) < 2, 'runs straight up');
  });
  shape('stitch-sampler', 'slip stitch does not strangle a sampler', ({ L }) => { assert(L.size.d < 3 && L.size.w > 15 && L.size.h > 26, JSON.stringify(L.size)); });
  // ---- garments sewn from flat pieces
  const GARMENT = require('./seams.fixtures.js'), sewnUp = new Map(), made = k => { if (!sewnUp.has(k)) { const lib = KNIT.library.find(x => x.id === k), sim = KNIT.simulate(KNIT.compile(lib ? lib.text : GARMENT[k])); assert.deepStrictEqual(sim.diagnostics.filter(d => d.level === 'error'), []); sewnUp.set(k, { sim, L: KNIT.layout(sim, { quality: 0.6 }) }); } return sewnUp.get(k); };
  const idsOf = (sim, p) => range(sim.pieces[p].first, sim.pieces[p].last), called = (sim, re) => sim.pieces.map((p, k) => k).filter(k => re.test(sim.pieces[k].name));
  const gaps = (sim, L) => { const g = []; for (let k = 0; k < sim.links.length; k += 2) g.push(dist(P(L, sim.links[k]), P(L, sim.links[k + 1]))); return g; };
  for (const k of ['piecework-jumper', 'setin', 'explicit', 'drop', 'raglan', 'cardigan', 'vest', 'round', 'band', 'around']) test('sewn from pieces, looks like a garment: ' + k, () => {
    const { sim, L } = made(k), g = gaps(sim, L), front = called(sim, /front/i), back = called(sim, /back/i)[0], sleeves = called(sim, /sleeve/i), H = L.size.h; sane(sim, L, k);
    assert(g.length > 90, 'sewn'); assert(Math.max(...g) < 0.7 && g.reduce((a, b) => a + b) / g.length < 0.3, 'seams are closed: ' + Math.max(...g)); let tight = 0; for (const v of L.strain) if (v > 1.6) tight++; assert(tight < 0.01 * sim.n, 'nothing strains: ' + tight);
    // body: hem down, neck up, front before the back, room for a body inside, right side out
    const hem = [], F = [], B = idsOf(sim, back); for (const p of front) F.push(...idsOf(sim, p));
    for (const p of [...front, back]) hem.push(...range(sim.rows.find(r => r.piece === p).first, sim.rows.find(r => r.piece === p).last));
    assert(wide(box(L, hem, 1)) < 2, 'the hem is level'); assert(mean(L, hem)[1] < 0.1 * H, 'the hem is at the bottom'); const f = mean(L, F)[2], b = mean(L, B)[2]; assert(f - b > 4, 'the body is hollow: ' + (f - b));
    // (the side seam may dent in below the arm, so the six stitches next to an edge are held to less)
    const faces = (p, s, rim) => { let good = 0, n = 0; sim.rows.forEach((r, q) => { if (r.piece !== p || r.last - r.first < 24) return; for (let i = r.first + rim; i <= r.last - rim; i++) { n++; if (s * L.nrm[3 * i + 2] > 0) good++; } }); return good / n; };
    for (const [p, s] of [[back, -1], ...front.map(p => [p, 1])]) { assert(faces(p, s, 6) > 0.98, sim.pieces[p].name + ' faces its side: ' + faces(p, s, 6)); assert(faces(p, s, 0) > 0.85, sim.pieces[p].name + ' to its edges: ' + faces(p, s, 0)); }
    near(mean(L, B)[0], 0, 1.5, 'straight');
    // sleeves: one on each side, level with each other, cuffs open and below the shoulder, right side out
    if (sleeves.length) {
      assert.strictEqual(sleeves.length, 2); const c = sleeves.map(p => mean(L, idsOf(sim, p))); assert(c[0][0] * c[1][0] < 0, 'one on each side'); near(c[0][0], -c[1][0], 1.5, 'alike'); near(c[0][1], c[1][1], 1.5, 'level');
      const half = Math.max(...hem.map(i => Math.abs(L.pos[3 * i])));
      for (const p of sleeves) {
        const cuff = rowIds(sim, sim.rows.findIndex(r => r.piece === p)), m = mean(L, cuff), all = mean(L, idsOf(sim, p)); assert(Math.abs(m[0]) > half + 3, 'the cuff is out to the side'); assert(m[1] < 0.8 * H && m[1] < all[1], 'the arm hangs from the shoulder');
        const r = cuff.map(i => dist(P(L, i), m)); assert(Math.min(...r) > 1 && Math.max(...r) < 4 * Math.min(...r), 'the cuff is open: ' + Math.min(...r) + ' to ' + Math.max(...r));
        const tube = sim.rows.map((x, q) => q).filter(q => sim.rows[q].piece === p).slice(4, 40); let o = 0, n = 0; for (const q of tube) { const l = rowIds(sim, q), z = mean(L, l); for (const i of l) { n++; if (P(L, i).reduce((s, v, e) => s + (v - z[e]) * L.nrm[3 * i + e], 0) > 0) o++; } } assert(o > 0.95 * n, 'sleeve right side out: ' + o / n);
      }
    }
    // the neck is a hole: nothing of the cloth lies near its middle, on top
    const top = range(0, sim.n - 1).filter(i => L.pos[3 * i + 1] > 0.8 * H && Math.abs(L.pos[3 * i]) < 1.5); const zs = top.map(i => L.pos[3 * i + 2]); assert(Math.max(...zs) - Math.min(...zs) > 2, 'front and back of the neck stand apart');
    if (k === 'cardigan') { const [p, q] = front.map(p => box(L, range(sim.pieces[p].first, sim.pieces[p].last), 0)); const gap = Math.max(p[0], q[0]) - Math.min(p[1], q[1]); assert(gap > -1 && gap < 8, 'open in front: ' + gap); }
  });
  test('a sewn jumper survives hanging, stretching and tugging', () => {
    const { sim } = made('piecework-jumper'); for (const mode of ['hang', 'stretch']) { const L = KNIT.layout(sim, { mode, quality: 0.4 }); sane(sim, L, mode); assert(Math.max(...gaps(sim, L)) < 1, mode); }
    const r = KNIT.createRelaxer(sim, { quality: 0.4 }), a = r.layout(), id = sim.n >> 1, p = P(a, id), far = 0.35 * a.size.h; r.grab(id, p); r.move([p[0] + far, p[1], p[2] + far]); for (let q = 0; q < 14; q++) r.step(3);
    const b = r.layout(); sane(sim, b, 'tugged'); assert(Math.max(...gaps(sim, b)) < 1.2, 'the seams hold'); r.release(); for (let q = 0; q < 200 && !r.settled; q++) r.step(4); assert(r.settled && dist(P(r.layout(), id), p) < 0.5, 'springs back');
  });
  test('a long strip with slipped edges takes time in proportion to its length', () => {
    const cpu = () => { const c = process.cpuUsage(); return (c.user + c.system) / 1000; }, take = rows => { const sim = KNIT.simulate(KNIT.compile('Cast on 10 sts.\nRow 1: sl1, k to end.\nRow 2: sl1, p to end.\nRepeat rows 1-2 ' + (rows / 2 - 1) + ' more times.\nBind off.')); assert(sim.rows.length >= rows && !sim.diagnostics.some(d => d.level !== 'info')); let t = Infinity; for (let k = 0; k < 2; k++) { const a = cpu(); KNIT.layout(sim, { quality: 0.2 }); t = Math.min(t, cpu() - a); } return t; };
    const a = take(400), b = take(2000); assert(b < 11 * a + 150, 'five times as long took ' + a.toFixed(0) + ' -> ' + b.toFixed(0) + ' ms');
  });
}

(async () => {
  let failed = 0;
  for (const [name, f] of queue) { try { await f(); passed++; } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e.stack || e).split('\n').slice(0, 3).join('\n     ')); } }
  console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
})();
