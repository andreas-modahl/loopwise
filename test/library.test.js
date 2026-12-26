/*
 * Every library pattern must be well formed, add up when counted by hand (the
 * separate counter in library.count.js) and, when the real compiler and machine
 * are present, knit with no errors and no warnings and end with empty needles.
 * Run: node test/library.test.js [-v]
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const count = require('./library.count.js');
require('../app/js/library.js');
const KNIT = globalThis.KNIT;
const TAGS = new Set(['hat', 'sock', 'lace', 'cable', 'colour', 'flat', 'round', 'beginner', 'garment', 'toy', 'shape']);

/* The counter itself must notice mistakes, or its approval means nothing. */
const wrong = (t, re) => assert(count(t).problems.some((p) => re.test(p)), 'counter missed: ' + t);
wrong('piece: A\nCast on 10 sts with A.\nRow 1: k9.\nBind off all sts.', /1 sts left over/);
wrong('piece: A\nCast on 10 sts with A.\nRow 1: *k2, k2tog; rep from * to end.\nBind off all sts.', /ran out/);
wrong('piece: A\nCast on 10 sts with A.\nRow 1: k8, k2tog. (10 sts)\nBind off all sts.', /expected 10 sts, have 9/);
wrong('piece: A\nCast on 10 sts with A.\nRow 1: Knit.', /never bound off/);

assert(KNIT.library.length >= 14);
const ids = new Set(), used = new Set();
for (const p of KNIT.library) {
  assert(/^[a-z0-9-]+$/.test(p.id) && !ids.has(p.id), 'id ' + p.id); ids.add(p.id);
  assert(p.name && /^[A-Z][^\n]{30,140}\.$/.test(p.blurb), 'blurb of ' + p.id);
  assert(p.tags.length && p.tags.every((t) => TAGS.has(t)), 'tags of ' + p.id); p.tags.forEach((t) => used.add(t));
  assert(!/[^\x00-\x7f]/.test(p.text), 'plain ASCII in ' + p.id); assert(!/undefined|NaN|\$\{/.test(p.text), p.id);
  const yarns = [...p.text.matchAll(/^yarn ([A-Z]): (#[0-9a-f]{6}) (\S.*)$/gm)].map((m) => m[1]);
  assert(yarns.length, 'yarns of ' + p.id);
  const body = p.text.slice(p.text.indexOf('piece:'));
  for (const y of yarns) assert(new RegExp(`(?:with| ) ?${y}\\b`, 'i').test(body), `${p.id}: yarn ${y} is never used`);
  for (const m of body.matchAll(/(?:[Ww]ith |[kp]\d+ |k2tog |kfb )([A-Z])\b/g)) assert(yarns.includes(m[1]), `${p.id}: no yarn ${m[1]}`);
  const c = count(p.text);
  assert.deepStrictEqual(c.problems, [], p.id); assert(c.made <= 20000, `${p.id} has ${c.made} stitches`);
}
for (const t of TAGS) assert(used.has(t), 'nothing is tagged ' + t);

let extra = 'real machine not present';
const js = path.join(__dirname, '../app/js');
if (fs.existsSync(path.join(js, 'language.js')) && fs.existsSync(path.join(js, 'machine.js'))) {
  require(path.join(js, 'language.js')); require(path.join(js, 'machine.js'));
  let bad = 0;
  for (const p of KNIT.library) {
    const t0 = Date.now(), prog = KNIT.compile(p.text), sim = KNIT.simulate(prog), ms = Date.now() - t0;
    const seen = new Set(), d = [...prog.diagnostics, ...sim.diagnostics].filter((x) => x.level !== 'info' && !seen.has(x.line + x.message) && seen.add(x.line + x.message));
    const c = count(p.text), off = sim.stats.liveAtEnd;
    if (process.argv.includes('-v')) console.log(p.id.padEnd(22), String(sim.n).padStart(6), 'counted', String(c.made).padStart(6), 'rows', sim.rows.length, 'live', off, ms + 'ms', sim.pieces.map((x) => x.name).join('/'));
    if (d.length || off) { bad++; console.log('PROBLEM', p.id, 'live', off, d.slice(0, 6).map((x) => `\n   ${x.level} line ${x.line}: ${x.message}`).join('')); }
    // The two countings may differ only in how finishing rows and double loops are booked.
    if (Math.abs(sim.n - c.made) > Math.max(12, 0.03 * c.made)) { bad++; console.log('COUNT DIFFERS', p.id, sim.n, c.made); }
  }
  assert.strictEqual(bad, 0, `${bad} patterns have problems on the real machine`);
  extra = 'all knit clean on the real machine';
}
console.log(`library: ${KNIT.library.length} patterns ok; ${extra}`);
