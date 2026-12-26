/* node test/yarn.test.js - geometry of the yarn: topology, continuity, clearance, buffers. */
'use strict';
const assert = require('assert');
require('../app/js/yarn.js'); require('./yarn.fixture.js');
const KNIT = globalThis.KNIT, FIX = globalThis.FIX;
let passed = 0; const test = (name, fn) => { fn(); passed++; console.log('ok  ' + name); };
const pt = (g, slot, j) => { const o = 3 * (slot * (g.pointsPerStitch + 1) + j); return [g.centre[o], g.centre[o + 1], g.centre[o + 2]]; };
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

for (const name of Object.keys(FIX.samples)) test('finite, unit normals, valid indices: ' + name, () => {
  const { sim, layout } = FIX.make(name), g = KNIT.buildYarn(sim, layout, {});
  const slots = sim.n + g.extras.count, V = slots * g.vertsPerStitch;
  assert.strictEqual(g.position.length, 3 * V); assert.strictEqual(g.index.length, slots * g.indexPerStitch);
  assert(V < 2.5e6, 'too many vertices: ' + V);
  for (let i = 0; i < g.position.length; i++) if (!isFinite(g.position[i]) || !isFinite(g.normal[i])) assert.fail('not finite at ' + i);
  for (let i = 0; i < V; i += 97) assert(Math.abs(Math.hypot(g.normal[3 * i], g.normal[3 * i + 1], g.normal[3 * i + 2]) - 1) < 1e-3);
  for (let s = 0; s < slots; s += 13) for (let q = 0; q < g.indexPerStitch; q++) { const v = g.index[s * g.indexPerStitch + q]; assert(v >= s * g.vertsPerStitch && v < (s + 1) * g.vertsPerStitch); }
  // no spikes: no sample step is long, compared with the stitch
  const w = 10 / sim.program.gauge.sts;
  for (let s = 0; s < sim.n; s++) for (let j = 1; j <= g.pointsPerStitch; j++) assert(dist(pt(g, s, j), pt(g, s, j - 1)) < (name === 'cable' || name === 'decs' ? 1.6 : 0.8) * w, `jump in ${name} stitch ${s}`);
  for (let s = 1; s < g.extras.count; s++) assert(g.extras.owner[s] >= g.extras.owner[s - 1]);
});
test('the strand is unbroken between neighbours, frames agree', () => {
  const { sim, layout } = FIX.make('stockinette'), g = KNIT.buildYarn(sim, layout, {}), P = g.pointsPerStitch;
  for (let i = 1; i < sim.n; i++) {
    assert(dist(pt(g, i - 1, P), pt(g, i, 0)) < 1e-5, 'gap at ' + i);
    const a = 3 * (g.vertsPerStitch * i - (g.radial + 1)), b = 3 * g.vertsPerStitch * i;
    for (let e = 0; e < 3; e++) assert(Math.abs(g.position[a + e] - g.position[b + e]) < 0.02, 'ring mismatch at ' + i);
  }
});
test('every loop is pulled through its parent: over the head, under the legs', () => {
  // Crossings of the two strands as seen from the right side: how often the child passes in front, and behind.
  const cross = (g, i, p) => {
    const P = g.pointsPerStitch; let over = 0, under = 0;
    for (let x = 0; x < P; x++) for (let y = 0; y < P; y++) {
      const a = pt(g, i, x), b = pt(g, i, x + 1), c = pt(g, p, y), d = pt(g, p, y + 1);
      const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1], q = rx * sy - ry * sx; if (!q) continue;
      const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / q, u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / q;
      if (t < 0 || t >= 1 || u < 0 || u >= 1) continue;
      if (a[2] + t * (b[2] - a[2]) > c[2] + u * (d[2] - c[2])) over++; else under++;
    } return [over, under]; };
  for (const [name, face] of [['stockinette', 1], ['purl', -1], ['garter', 0], ['rib', 0], ['moss', 0]]) {
    const { sim, layout } = FIX.make(name), g = KNIT.buildYarn(sim, layout, { pointsPerStitch: 48 }); let ok = 0, all = 0;
    for (let i = 200; i < 500; i++) { const c = cross(g, i, sim.parents[5 * i]); if (sim.parents[5 * i] < 0) continue; all++; if (c[0] === 2 && c[1] === 2) ok++; }
    assert.strictEqual(ok, all, `${name}: ${ok} of ${all} loops properly interlocked`);
  }
});
test('strands keep clear of each other: centrelines never much closer than a yarn', () => {
  for (const name of ['stockinette', 'garter', 'rib']) {
    const { sim, layout } = FIX.make(name), g = KNIT.buildYarn(sim, layout, {}), P = g.pointsPerStitch, r = g.radius;
    let min = 9;
    const mid = Math.floor(sim.n / 2);
    for (let i = mid; i < mid + 6; i++) for (let s = 0; s < sim.n; s++) { if (Math.abs(s - i) < 2) continue; if (dist(pt(g, i, 9), pt(g, s, 9)) > 2) continue; for (let a = 0; a <= P; a++) for (let b = 0; b <= P; b++) min = Math.min(min, dist(pt(g, i, a), pt(g, s, b))); }
    console.log(`    ${name}: closest approach ${(min / (2 * r)).toFixed(2)} yarn diameters`);
    assert(min > 0.22 * 2 * r, name + ' strands run through each other: ' + min / (2 * r));
  }
});
test('knit legs are in front, purl bumps in front on purl', () => {
  for (const [name, sign] of [['stockinette', 1], ['purl', -1]]) {
    const { sim, layout } = FIX.make(name), g = KNIT.buildYarn(sim, layout, {}), i = 400, P = g.pointsPerStitch;
    const leg = pt(g, i, Math.round(P * 0.27))[2], sinker = pt(g, i, 0)[2];
    assert(sign * (leg - sinker) > 0.1, name);
  }
});
test('floats carry the resting yarn behind the work', () => {
  const { sim, layout } = FIX.make('fairisle'), g = KNIT.buildYarn(sim, layout, {}), P = g.pointsPerStitch; let floats = 0;
  const plan = KNIT.createYarnPlan(sim, {});
  for (let e = 0; e < plan.extras; e++) if (plan.kind[e] === 0) { floats++; if (sim.row[plan.A[e]] === sim.row[plan.B[e]]) assert(pt(g, sim.n + e, P >> 1)[2] < -0.1); }
  assert(floats > 50);
});
test('hostile input does not throw or produce NaN', () => {
  const { sim, layout } = FIX.make('lace');
  sim.prev[50] = -1; sim.consumedBy[60] = -1; sim.parents[5 * 70] = -1; sim.links = Int32Array.from([3, 200, -1, 5, 9, 9]); sim.program.yarns = [];
  layout.up.fill(0, 300, 303); layout.pos.set(layout.pos.subarray(0, 3), 330);
  const g = KNIT.buildYarn(sim, layout, {}); assert(g.position.every(isFinite) && g.normal.every(isFinite));
  const empty = Object.assign({}, sim); for (const k of Object.keys(empty)) if (ArrayBuffer.isView(empty[k])) empty[k] = empty[k].slice(0, 0); empty.n = 0;
  assert.strictEqual(KNIT.buildYarn(empty, layout, {}).position.length, 0);
});
test('strands that lie to the side of their place in the fabric are drawn there', () => {
  const { sim, layout } = FIX.make('stockinette'), plan = KNIT.createYarnPlan(sim, {}), at = () => { KNIT.yarnPath(plan, layout); return Float32Array.from(plan.points); }, a = at(), before = Float32Array.from(layout.pos);
  layout.shift = new Float32Array(3 * sim.n); const id = sim.n >> 1; layout.shift[3 * id] = 0.4; const b = at(); let most = 0; for (let i = 0; i < a.length; i++) if (i % 12 < 3) most = Math.max(most, Math.abs(a[i] - b[i])); delete layout.shift;
  assert(most > 0.3 && most < 0.6, 'moved ' + most); assert.deepStrictEqual(Float32Array.from(layout.pos), before, 'the layout itself is left alone');
});
test('a bobble stands out of the fabric, brioche yarn is plump and lace yarn thin', () => {
  for (const f of ['language', 'machine', 'library', 'layout']) require('../app/js/' + f + '.js');
  const knit = id => KNIT.simulate(KNIT.compile(KNIT.library.find(p => p.id === id).text)), T = KNIT.T, sim = knit('bramble-square'), layout = KNIT.layout(sim), g = KNIT.buildYarn(sim, layout, {}), w = 10 / sim.program.gauge.sts;
  let sum = 0, knobs = 0; for (let i = 0; i < sim.n; i++) if (sim.type[i] === T.BOBBLE) {
    let top = -Infinity; for (let s = 0; s < g.extras.count; s++) if (g.extras.owner[s] === i) for (let j = 0; j <= g.pointsPerStitch; j++) { const p = pt(g, sim.n + s, j); top = Math.max(top, [0, 1, 2].reduce((t, e) => t + (p[e] - layout.pos[3 * i + e]) * layout.nrm[3 * i + e], 0)); }
    sum += top; knobs++;
  }
  assert(knobs > 5 && sum / knobs > 1.1 * w, 'height in stitches: ' + sum / knobs / w);
  // The strands of a bobble know which way its surface faces, or it is lit like the flat fabric and looks like a dent.
  const plan = KNIT.createYarnPlan(sim, {}); KNIT.yarnPath(plan, layout); let round = 0, all = 0;
  for (let s = 0; s < plan.extras; s++) { const i = plan.owner[sim.n + s]; if (sim.type[i] !== T.BOBBLE) continue; for (let j = 0; j <= plan.pps; j++) {
    const o = ((sim.n + s) * (plan.pps + 1) + j) * 12 + 8; let x = plan.points[o], y = plan.points[o + 1]; const z = 1 - Math.abs(x) - Math.abs(y), t = Math.max(-z, 0); x += x >= 0 ? -t : t; y += y >= 0 ? -t : t;
    const d = (x * layout.nrm[3 * i] + y * layout.nrm[3 * i + 1] + z * layout.nrm[3 * i + 2]) / Math.hypot(x, y, z); all++; if (d < 0.75) round++; } }
  assert(all > 1000 && round > 0.25 * all, 'faces of a ball: ' + round / all);
  const rel = id => { const s = knit(id); return KNIT.yarnRadius(s) * s.program.gauge.sts; }, cowl = knit('tidepool-cowl'); assert(KNIT.yarnRadius(cowl) > 1.4 * 0.35 * 10 / cowl.program.gauge.rows, 'brioche'); assert(rel('beech-leaf-scarf') < 0.8 * rel('nordlys-hat'), 'lace');
});
test('speed: a new pose of 5000 stitches', () => {
  const { sim, layout } = FIX.make('five'), plan = KNIT.createYarnPlan(sim, {}); KNIT.yarnPath(plan, layout);
  const t = process.hrtime.bigint(); for (let i = 0; i < 10; i++) KNIT.yarnPath(plan, layout);
  const ms = Number(process.hrtime.bigint() - t) / 1e7; console.log(`    ${sim.n} stitches x ${plan.pps}: ${ms.toFixed(1)} ms`); assert(ms < 60);
});
console.log(passed + ' passed');
