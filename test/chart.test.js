/* Chart geometry: row alignment, slips, cable grouping, and the key.
 * Uses a hand-made sim, then every library pattern when the real reader and machine are there. */
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path');
const js = f => path.join(__dirname, '../app/js', f);
require(js('chart.js'));
const KNIT = globalThis.KNIT;

/** rows: arrays of {op,type,parents(cols of row below),face,layer,lean,col} */
function make(rows, extra) {
  const s = { type: [], face: [], row: [], col: [], yarn: [], parents: [], layer: [], lean: [], ops: [], rows: [], pieces: [{ name: 'P' }], program: { gauge: { sts: 20, rows: 28 }, yarns: [{ color: '#fff' }] } };
  let below = [];
  rows.forEach((cells, r) => {
    const first = s.type.length, now = [];
    cells.forEach((c, i) => {
      const id = s.type.length, col = c.col == null ? i : c.col;
      s.type.push(c.type || 0); s.face.push(c.face || 1); s.row.push(r); s.col.push(col); s.yarn.push(0);
      for (let j = 0; j < 5; j++) s.parents.push(c.parents && c.parents[j] != null ? below[c.parents[j]] : -1);
      s.layer.push(c.layer || 0); s.lean.push(c.lean || 0); s.ops.push(c.op || 'k'); now[col] = id;
    });
    below = now.map((id, i) => id == null ? below[i] : id);
    s.rows.push(Object.assign({ piece: 0, label: 'Row ' + (r + 1), first, last: s.type.length - 1, side: r % 2 ? 'WS' : 'RS', round: false, line: r + 1, count: below.length, text: '' }, extra && extra[r]));
  });
  s.n = s.type.length;
  return s;
}
const co = n => Array.from({ length: n }, () => ({ type: 2, op: 'co' }));
const knit = n => Array.from({ length: n }, (_, i) => ({ parents: [i] }));

{ // a decrease at the right edge must not push the other columns sideways
  const s = make([co(10), [{ type: 4, op: 'ssk', lean: -1, parents: [1, 0] }, ...Array.from({ length: 8 }, (_, i) => ({ parents: [i + 2] }))]]);
  const m = KNIT.chartModel(s, 0), top = m.rows[1];
  assert.strictEqual(top.byX.get(m.rows[0].hi).sym, 'k', 'left edge stays over the left edge');
  assert.strictEqual(top.lo, m.rows[0].lo + 1);
  assert.strictEqual(top.byX.get(top.lo).sym, 'ssk');
}
{ // a slipped stitch makes nothing, and shows as a slip symbol in its column
  const row = knit(6).map((c, i) => Object.assign(c, { col: i })).filter((_, i) => i !== 0 && i !== 3);
  const m = KNIT.chartModel(make([co(6), row], { 1: { count: 6 } }), 0), top = m.rows[1];
  assert.deepStrictEqual(top.cells.map(c => c.sym), ['sl', 'k', 'k', 'sl', 'k', 'k']);
}
{ // C4F is one symbol over four cells; the direction comes from the front strand
  const row = knit(8);
  for (let i = 2; i < 6; i++) Object.assign(row[i], { op: 'C4F', layer: i < 4 ? -1 : 1 });
  const m = KNIT.chartModel(make([co(8), row]), 0), cable = m.rows[1].cells.filter(c => c.n > 1);
  assert.strictEqual(cable.length, 4); assert(cable.every(c => c.n === 4 && c.sym === 'cableF'));
  assert(KNIT.chartKey(m).some(k => k.sym === 'cableF'));
}
{ // empty input is not an error
  const m = KNIT.chartModel({ n: 0, rows: [], pieces: [], program: {}, parents: [], type: [], row: [], col: [] }, 0);
  assert.strictEqual(m.rows.length, 0); assert.deepStrictEqual(KNIT.chartKey(m), []);
}
let note = 'synthetic only';
if (['language.js', 'machine.js', 'library.js'].every(f => fs.existsSync(js(f)))) {
  ['language.js', 'machine.js', 'library.js'].forEach(f => require(js(f)));
  for (const p of KNIT.library) {
    const sim = KNIT.simulate(KNIT.compile(p.text)), t0 = Date.now();
    sim.pieces.forEach((piece, i) => {
      const m = KNIT.chartModel(sim, i), widest = Math.max(1, ...m.rows.map(r => r.cells.length));
      for (const r of m.rows) assert.strictEqual(new Set(r.cells.map(c => c.x)).size, r.cells.length, p.name + ' ' + r.label + ': two cells in one place');
      if (process.argv.includes('-v')) console.log(p.name.padEnd(28), String(piece.name).padEnd(16), m.cols + 'x' + m.rows.length, 'widest row', widest, 'symbols', KNIT.chartKey(m).map(k => k.sym).join(' '));
    });
    assert(Date.now() - t0 < 1500, p.name + ' chart is slow');
  }
  note = KNIT.library.length + ' library patterns';
}
console.log('chart ok, ' + note);
