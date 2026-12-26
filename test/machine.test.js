/*
 * Tests for app/js/language.js (parser) and app/js/machine.js (needle state).
 * Run: node test/machine.test.js
 */
'use strict';
const assert = require('assert');
require('../app/js/language.js');
require('../app/js/machine.js');
const { T, F } = KNIT;

let tests = 0, checks = 0;
const eq = (a, b, m) => { checks++; assert.deepStrictEqual(a, b, m); };
const ok = (v, m) => { checks++; assert.ok(v, m || 'expected something true'); };
function test(name, fn) {
  try { fn(); tests++; } catch (e) { console.error('FAIL ' + name + '\n  ' + (e && e.stack || e)); process.exitCode = 1; }
}

const knit = (text, opts) => KNIT.simulate(KNIT.compile(text), Object.assign({ debug: true }, opts));
const problems = s => s.diagnostics.filter(d => d.level !== 'info').map(d => d.line + ': ' + d.message);
const counts = s => s.rows.map(r => r.count);
const rowIds = (s, i) => { const r = s.rows[i]; return Array.from({ length: Math.max(0, r.last - r.first + 1) }, (_, k) => r.first + k); };
const of = (s, f, ids) => ids.map(i => s[f][i]);
const ops = (s, i) => rowIds(s, i).map(k => s.ops[k]).join(' ');
const par = (s, i) => Array.from(s.parents.subarray(5 * i, 5 * i + 5)).filter(x => x >= 0);
const rowOf = (s, label) => s.rows.findIndex(r => r.label === label);
/** Faces of a row read from the right edge, as K and P seen from the right side. */
const look = (s, i) => rowIds(s, i).sort((a, b) => s.col[a] - s.col[b]).map(k => s.face[k] > 0 ? 'k' : 'p').join('');

/** Facts that hold for every stitch graph, whatever was knitted. */
function sound(s, name) {
  const bad = [];
  for (const k of ['type', 'face', 'dir', 'row', 'col', 'piece', 'yarn', 'prev', 'consumedBy', 'layer', 'lean', 'flags', 'srcLine']) if (s[k].length !== s.n) bad.push('length of ' + k);
  if (s.parents.length !== 5 * s.n || s.ops.length !== s.n) bad.push('length of parents or ops');
  for (let i = 0; i < s.n; i++) {
    if (s.prev[i] >= i) bad.push('prev of ' + i);
    if (i && s.row[i] < s.row[i - 1]) bad.push('rows go backwards at ' + i);
    if (s.dir[i] !== -1 && s.dir[i] !== 1) bad.push('dir of ' + i);
    if ((s.dir[i] < 0) !== (s.rows[s.row[i]].side === 'RS')) bad.push('dir and side of ' + i);
    for (const p of par(s, i)) if (p >= i || s.consumedBy[p] <= p) bad.push('parent of ' + i);
    if (s.consumedBy[i] >= 0 && s.consumedBy[i] <= i) bad.push('consumer of ' + i);
    if (s.srcLine[i] < 1) bad.push('source line of ' + i);
  }
  s.rows.forEach((r, i) => {
    if (r.last < r.first) return;
    const c = rowIds(s, i).map(k => s.col[k]);
    if (new Set(c).size !== c.length || Math.min(...c) < 0) bad.push('columns of ' + r.label);
    for (const k of [r.first, (r.first + r.last) >> 1, r.last]) {
      const live = KNIT.liveAt(s, k);
      if (new Set(live).size !== live.length) bad.push('a loop twice on the needle at ' + k);
      for (const x of live) if (x > k || (s.consumedBy[x] >= 0 && s.consumedBy[x] <= k)) bad.push('a dead loop on the needle at ' + k);
      if (k === r.last && live.length !== r.count) bad.push('live count after ' + r.label + ': ' + live.length + ' not ' + r.count);
    }
  });
  for (const x of s.links) if (!(x >= 0 && x < s.n)) bad.push('link');
  ok(!bad.length, (name || '') + ' ' + bad.slice(0, 5).join('; '));
}

// ================================================================== language
test('headers', () => {
  const p = KNIT.compile('title: Test\ngauge: 22 sts and 30 rows = 4 in\nneedles: 4 mm\nyarn A: #B5342C Brick\nyarn B: cream\nnotes: hello\ncast on 4 sts');
  eq(p.title, 'Test'); eq(p.gauge, { sts: 22, rows: 30 }); eq(p.needles, '4 mm'); eq(p.notes, 'hello');
  eq(p.yarns.map(y => [y.id, y.name, y.color]), [['A', 'Brick', '#b5342c'], ['B', 'cream', '#f3ead8']]);
  eq(KNIT.compile('').gauge, { sts: 20, rows: 28 }); eq(KNIT.compile('').yarns.length, 1);
  eq(KNIT.compile('gauge: 5 sts / 7 rows per inch').gauge, { sts: 19.69, rows: 27.56 });
  eq(KNIT.compile('Tension: 24 sts x 32 rows to 10cm').gauge, { sts: 24, rows: 32 });
});

test('unknown words get a place and a suggestion', () => {
  const p = KNIT.compile('Cast on 20 sts.\nRow 1: k5, sskk, k to end.');
  const d = p.diagnostics[0];
  eq([d.level, d.line, d.col, d.len], ['error', 2, 12, 4]); ok(/ssk/.test(d.hint));
  ok(/knit/.test(KNIT.compile('co 5\nKint 4 rows').diagnostics[0].hint));
});

test('columns survive unicode and continuation lines', () => {
  const p = KNIT.compile('Cast on 20 sts.\nRow 1 \u2013 \u201cknit\u201d\nRow 2: k2,\n  p2, wibble, k to end');
  const d = p.diagnostics.find(x => /wibble/.test(x.message));
  eq([d.line, d.col], [4, 7]);
});

// Each must read and knit without one error or warning: [stitches, text, stitches at the end]
const FLAT = [
  [20, 'Row 1: K2, *P2, K2; rep from * across, ending with K2', 20],
  [21, 'Row 1: K1, *P1, K1; rep from * to end', 21],
  [23, 'Row 1: *k2, p2; rep from * to last 3 sts, k3', 23],
  [20, '1st row: K.\n2nd row: P.\nRepeat these 2 rows 4 times.', 20],
  [20, 'Row 1 K2, p2, k to last 4 sts, p2, k2', 20],
  [20, 'Row 1: K2tog across row.', 10],
  [20, 'Next row: Inc in first st, k to last st, inc in last st. 22 sts.', 22],
  [12, 'Row 1: (k1, yo, k1) in next st, k to last st, (k1, p1, k1) into last st', 16],
  [20, 'Work even in stockinette stitch for 4", ending with a WS row.', 20],
  [20, 'Work 10 rows in k1, p1 rib.\nChange to 5 mm needles.\nWork in St st, beg with a K row, for 10 rows.', 20],
  [20, 'Rows 1, 3 and 5 (RS): Knit.\nRows 2 & 4: Purl.', 20],
  [20, 'Decrease row: k1, k2tog, k to last 3 sts, ssk, k1.\nRepeat decrease row every RS row 3 more times.', 12],
  [20, 'Inc 1 st at each end of every 4th row until there are 26 sts.', 26],
  [20, 'Dec 1 st at each end of next and every foll 4th row until 14 sts rem.', 14],
  [20, 'BO 3 sts at the beginning of the next 2 rows.', 14],
  [20, 'Row 1: k5, bo 3 sts, k to end.\nRow 2: p to gap, co 3 sts, p to end.', 20],
  [20, 'Knit 2 rows A, 2 rows B, 2 rows A.', 20],
  [20, 'Break A. Join B.\nKnit 1 row.', 20],
  [20, 'Row 1: B: k5, A: k15', 20],
  [20, 'Row 1: k1, yfwd, sl 1, k1, psso, k to end', 20],
  [20, 'Row 1: k1, yo twice, k2tog, k to end.\nRow 2: k to end', 21],
  [20, 'Row 1: k2 tog, k 5, p 3, k to last 2 sts, k2tog tbl', 18],
  [20, 'Row 1: sl 1 pw wyib, k to last st, sl 1 purlwise with yarn in front', 20],
  [20, 'Row 1: k3, work in pattern as established to last 3 sts, k3', 20],
  [20, 'Row 1: *k1, **p1, k1; rep from ** 3 times; rep from * once more, k to end', 20],
  [20, 'Row 1: Knit, decreasing 4 sts evenly across. (16 sts)', 16],
  [20, '**Row 1:** Knit\n**Row 2:** Purl\n- Row 3: Knit', 20],
  [20, 'Rows 1 and 2: Knit.\nRow 3: Rep row 1.\nRows 4-6: As row 2', 20],
  [20, 'With RS facing, knit 2 rows. Cast off all sts loosely in patt.', 0],
  [88, 'Row 1: *k9, k2tog; rep from * to end \u2014 80 sts', 80]
];
test('published wording', () => {
  for (const [n, t, want] of FLAT) {
    const s = knit('yarn A: #aa0000\nyarn B: #00aa00\nCast on ' + n + ' sts.\n' + t);
    eq(problems(s), [], t); eq(s.rows[s.rows.length - 1].count, want, t);
  }
});

test('several sizes: the first is used, and said once', () => {
  const s = knit('CO 88 (96, 104) sts, join.\nRnd 1: *k9 (10, 11), k2tog; rep from * to end. 80 (88, 96) sts');
  eq(s.rows[1].count, 80); eq(s.diagnostics.filter(d => /several sizes/.test(d.message)).length, 1); eq(problems(s), []);
});

test('"rep from * 3 times" takes the reading that fits', () => {
  eq(problems(knit('co 12\nRow 1: *k2, p2; rep from * 3 times')), []);
  eq(problems(knit('co 16\nRow 1: *k2, p2; rep from * 3 times')), []);
  eq(problems(knit('co 16\nRow 1: *k2, p2; rep from * 3 more times')), []);
});

// ============================================================== flat fabrics
test('stockinette: faces, directions, turns, edges', () => {
  const s = knit('Cast on 5 sts.\nRow 1: Knit.\nRow 2: Purl.\nBind off all sts.');
  sound(s); eq(problems(s), []); eq(s.n, 20); eq(counts(s), [5, 5, 5, 0]);
  eq(of(s, 'dir', [0, 5, 10, 15]), [1, -1, 1, -1]);
  eq(of(s, 'col', [0, 4, 5, 9, 10, 14]), [4, 0, 0, 4, 4, 0]);
  eq(look(s, 1) + look(s, 2), 'kkkkkkkkkk', 'a purl on the wrong side is a knit from the front');
  eq(of(s, 'type', [5, 10, 15]), [T.KNIT, T.KNIT, T.BINDOFF]);
  eq(of(s, 'prev', [0, 5, 6, 10]), [-1, 4, 5, 9]);
  ok(s.flags[5] & F.TURN && s.flags[10] & F.TURN && !(s.flags[6] & F.TURN));
  eq(par(s, 5), [4]); eq(par(s, 10), [9]);
  ok(s.flags[5] & F.EDGE_R && s.flags[9] & F.EDGE_L && s.flags[10] & F.EDGE_L);
  eq(s.pieces[0].edges.right, [5, 14, 15]); eq(s.pieces[0].edges.left, [9, 10, 19]);
  eq(s.pieces[0].edges.bottom, [4, 3, 2, 1, 0]); eq(s.pieces[0].edges.top, [15, 16, 17, 18, 19]);
  eq(s.consumedBy[15], -1); eq(s.consumedBy[10], 19);
  eq(s.rows.map(r => r.side), ['WS', 'RS', 'WS', 'RS']); eq(s.rows[1].label, 'Row 1'); eq(s.stats.liveAtEnd, 0);
});
test('garter shows ridges, also in the round', () => {
  const s = knit('Cast on 6 sts.\nKnit 4 rows.');
  eq([1, 2, 3, 4].map(i => look(s, i)[0]).join(''), 'kpkp');
  const r = knit('Cast on 6 sts. Join.\nWork 4 rounds in garter stitch.');
  eq([1, 2, 3, 4].map(i => look(r, i)[0]).join(''), 'kpkp');
  const e = knit('Cast on 6 sts.\nKnit 4 rows. Work even for 4 rows.');
  eq([5, 6, 7, 8].map(i => look(e, i)[0]).join(''), 'kpkp', 'as established continues garter');
});
test('rib stacks up on both sides, seed alternates', () => {
  const s = knit('Cast on 10 sts.\nWork 4 rows in k2, p2 rib.\nWork 2 rows as established.');
  for (let i = 1; i <= 6; i++) eq(look(s, i), 'kkppkkppkk');
  const m = knit('Cast on 5 sts.\nWork 4 rows in moss stitch.');
  eq([1, 2, 3, 4].map(i => look(m, i)), ['kpkpk', 'pkpkp', 'kpkpk', 'pkpkp']);
  const w = knit('Cast on 7 sts.\nRow 1 (RS): K1, *P1, K1; rep from * to end.\nRow 2: P1, *K1, P1; rep from * to end.');
  eq(look(w, 1), 'kpkpkpk'); eq(look(w, 2), 'kpkpkpk');
});
test('a first row on the wrong side starts at the other end', () => {
  const s = knit('Cast on 4 sts.\nRow 1 (WS): Purl.\nRow 2 (RS): Knit.');
  eq(problems(s), []); sound(s);
  eq(of(s, 'dir', [0, 4, 8]), [-1, 1, -1]); eq(par(s, 4), [3]); eq(s.col[3], 3); eq(s.rows[1].side, 'WS');
});
test('row gauge decides lengths', () => {
  const s = knit('gauge: 20 sts 28 rows\nCast on 10 sts.\nWork in stockinette until piece measures 10 cm.\nKnit for 5 cm.');
  eq(s.rows.length - 1, 28 + 14); eq(s.stats.heightCm, 15);
});

// ==================================================================== shaping
test('decreases: lean and pile on both sides', () => {
  const s = knit('Cast on 10 sts.\nRow 1: k2tog, ssk, sk2p, cdd.\nRow 2: p4.');
  const [a, b, c, d] = rowIds(s, 1), L = [9, 8, 7, 6, 5, 4, 3, 2, 1, 0];         // needle, right to left
  eq(of(s, 'lean', [a, b, c, d]), [1, -1, -1, 0]);
  eq(par(s, a), [L[1], L[0]], 'k2tog: the left stitch lies on top');
  eq(par(s, b), [L[2], L[3]], 'ssk: the right stitch lies on top');
  eq(par(s, d), [L[8], L[7], L[9]], 'the centre stitch lies on top');
  ok([a, b, c, d].every(i => s.type[i] === T.DEC)); eq(s.consumedBy[L[0]], a); eq(s.consumedBy[L[1]], a);
  const w = knit('Cast on 6 sts.\nRow 1: knit.\nRow 2: p2tog, p2, ssp.'), [x, , , y] = rowIds(w, 2);
  eq(of(w, 'lean', [x, y]), [1, -1], 'p2tog on the back is a k2tog from the front');
  eq(of(w, 'face', [x, y]), [1, 1]);
});
test('increases', () => {
  const s = knit('Cast on 4 sts.\nRow 1: kfb, m1l, k1, yo, m1r, k2. (8 sts)');
  const r = rowIds(s, 1); eq(problems(s), []); sound(s);
  eq(ops(s, 1), 'kfb kfb M1L k yo M1R k k');
  eq(par(s, r[0]), par(s, r[1])); eq(of(s, 'type', r.slice(0, 6)), [T.INC, T.INC, T.INC, T.KNIT, T.YO, T.INC]);
  eq([par(s, r[2]), par(s, r[4])], [[], []]); eq(of(s, 'lean', [r[2], r[5]]), [-1, 1]);
});
test('slipped stitches keep their loop and make no new one', () => {
  const s = knit('Cast on 4 sts.\nRow 1: k1, sl1, k2.\nRow 2: purl.');
  sound(s); eq(rowIds(s, 1).length, 3); eq(s.rows[1].count, 4);
  const [a, b] = rowIds(s, 1); eq(s.prev[b], a, 'the yarn floats past'); eq([s.col[a], s.col[b]], [0, 2]);
  eq(s.consumedBy[2], rowIds(s, 2)[2]); ok(s.flags[2] & F.PASSED);
});
test('cables cross', () => {
  const s = knit('Cast on 8 sts.\nRow 1: C4F, C4B.\nRow 2: purl.\nRow 3: T3F, 2/1 RPC, k2.');
  eq(problems(s), []); sound(s);
  const L = [7, 6, 5, 4, 3, 2, 1, 0], r = rowIds(s, 1);
  eq(r.map(i => par(s, i)[0]), [L[2], L[3], L[0], L[1], L[6], L[7], L[4], L[5]]);
  eq(of(s, 'layer', r), [-1, -1, 1, 1, 1, 1, -1, -1]); eq(ops(s, 1).split(' ')[0], 'C4F');
  const q = rowIds(s, 3); eq(look(s, 3), 'pkkkkpkk'); eq(of(s, 'layer', q), [-1, 1, 1, 1, 1, -1, 0, 0]);
  const w = knit('Cast on 4 sts.\nRow 1: purl.\nRow 2: C4F.');
  eq(of(w, 'layer', rowIds(w, 2)), [1, 1, -1, -1], 'in front on the back is behind from the front');
  eq(ops(knit('Cast on 4 sts.\nRow 1: slip next 2 sts to cable needle and hold in front, k2, k2 from cn'), 1), 'C4F C4F C4F C4F');
});
test('brioche works the slipped loop with its yarn over', () => {
  const s = knit('Cast on 4 sts. Join.\nRound 1: *k1, sl1yo; rep from * to end.\nRound 2: *sl1yo, brp; rep from * to end.');
  eq(problems(s), []); sound(s); eq(counts(s), [4, 4, 4]);
  const b = rowIds(s, 2).find(i => s.type[i] === T.BRIOCHE); eq(par(s, b).length, 2); eq(s.type[par(s, b)[1]], T.YO); eq(s.face[b], -1);
});

// ================================================================ whole things
test('hat with a crown', () => {
  const s = knit(`gauge: 20 sts 28 rows
yarn A: #b5342c Brick
yarn B: #f3ead8 Oat
piece: Hat
Cast on 88 sts with A. Join in the round.
Rounds 1-10: *k2, p2; rep from * to end.
Rounds 11-30: With B, knit.
Round 31: *k9, k2tog; rep from * to end. (80 sts)
Round 32 and all even rounds: Knit.
Round 33: *k8, k2tog; rep from * to end. (72 sts)
Round 35: *k7, k2tog; rep from * to end. (64 sts)
Round 37: *k6, k2tog; rep from * to end. (56 sts)
Round 39: k2tog to end. (28 sts)
Round 41: k2tog around. (14 sts)
Break yarn and draw through remaining sts.`);
  eq(problems(s), []); sound(s); eq(s.pieces[0].round, true); eq(s.rows.length, 1 + 42);
  ok(s.dir.every(d => d === -1), 'rounds, and the joined cast-on, always run the same way');
  const r1 = s.rows[1].first; eq(s.prev[r1], 87); eq(par(s, r1), [0]);
  ok(s.flags[r1] & F.JOIN && s.flags[r1] & F.ROUND_START); ok(!(s.flags[r1] & F.TURN));
  eq(s.prev[s.rows[2].first], s.rows[1].last, 'one long spiral');
  const last = rowIds(s, 42); eq(last.length, 14); ok(last.every(i => s.flags[i] & F.DRAWN)); ok(s.links.length >= 28);
  eq(s.yarn[r1], 0); eq(s.yarn[s.rows[11].first], 1); eq(s.yarn[s.n - 1], 1); eq(s.stats.maxLive, 88); eq(s.stats.liveAtEnd, 0); eq(s.stats.widthCm, 44);
  ok(s.stats.yarnMeters[1] > s.stats.yarnMeters[0]); eq(s.pieces[0].edges.left, []);
});
test('triangular lace shawl', () => {
  const s = knit(`Cast on 3 sts.
Knit 6 rows. Do not turn; pick up and knit 3 sts along left edge, pick up and knit 3 sts along bottom. (9 sts)
Row 1 (WS): k3, p3, k3.
Row 2 (RS): k3, yo, k1, yo, pm, k1, yo, k1, yo, k3. (13 sts)
Row 3: k3, p to last 3 sts, k3.
Row 4: k3, yo, k to marker, yo, sm, k1, yo, k to last 3 sts, yo, k3. (17 sts)
Repeat rows 3-4 until 49 sts remain.
Bind off loosely.`.replace('until 49 sts remain', 'until you have 49 sts'));
  eq(s.rows[s.rows.length - 2].count, 49); eq(s.diagnostics.filter(d => d.level === 'error'), []); sound(s);
  const pu = [...s.type].filter(t => t === T.PICKUP).length; eq(pu, 6); eq(s.pieces[0].round, false);
  ok([...s.type].filter(t => t === T.YO).length >= 36);
});
test('cable panel with a filler for the wrong side rows', () => {
  const s = knit('Cast on 16 sts.\nAll WS rows: k2, p to last 2 sts, k2.\nRow 1 (RS): p2, k12, p2.\nRow 3: p2, C6F, C6B, p2.\nRow 5: p2, k12, p2.\nRepeat rows 1-6 3 more times.\nBind off all sts.');
  eq(problems(s), []); sound(s); eq(s.rows.length, 1 + 24 + 1);
  eq([...s.layer].filter(Boolean).length, 4 * 12); eq(look(s, 2), 'pp' + 'k'.repeat(12) + 'pp');
  eq(s.rows[24].label, 'Row 24'); ok(/^Row 3/.test(s.rows[9].text));
});
const SOCK = `Cast on 64 sts; join.
Work 10 rnds in 2x2 rib.
Heel flap, worked back and forth on 32 sts:
Row 1 (RS): *Sl 1, k1; rep from * 16 times, turn.
Row 2 (WS): Sl 1, p31, turn.
Rep Rows 1-2 15 more times.
Turn heel:
Row 1: Sl 1, k18, ssk, k1, turn.
Row 2: Sl 1, p7, p2tog, p1, turn.
Row 3: Sl 1, k to 1 st before gap, ssk, k1, turn.
Row 4: Sl 1, p to 1 st before gap, p2tog, p1, turn.
Repeat rows 3-4 until 52 sts remain.
Next round: k20, pick up and knit 16 sts along side of flap, pm, k32, pm, pick up and knit 16 sts along other side of flap, k10, pm for new beg of rnd. (84 sts)
Rnd 1: Knit.
Rnd 2: k to 3 sts before marker, k2tog, k1, sm, k to marker, sm, k1, ssk, k to end.
Rep rnds 1-2 until 64 sts rem.
Knit 20 rounds.
Rnd 1: *k to 3 sts before marker, k2tog, k1, sm, k1, ssk; rep from * once more, k to end.
Rnd 2: Knit
Rep rnds 1-2 until 24 sts remain.
Graft toe using Kitchener stitch.`;
test('sock: flap, turned heel, gusset, toe, graft', () => {
  const s = knit(SOCK);
  eq(problems(s), []); sound(s); eq(s.pieces[0].round, true);
  const flap = s.rows.slice(11, 43); ok(flap.every(r => r.shortRow && !r.round)); eq(flap.map(r => r.count).every(c => c === 64), true);
  eq(flap[0].side + flap[1].side, 'RSWS');
  const g = s.rows.findIndex(r => r.count === 84), pu = rowIds(s, g).filter(i => s.type[i] === T.PICKUP);
  eq(pu.length, 32);
  // the first side is met from the heel down, the second from the instep up
  const p = pu.map(i => s.row[par(s, i)[0]]);
  ok(p[0] > p[15] && p[16] < p[31], 'down one side of the flap and up the other: ' + p);
  ok(p.every(r => r >= 10 && r <= 54)); ok(new Set(pu.map(i => par(s, i)[0])).size >= 16);
  eq(s.links.length, 24); eq(s.stats.liveAtEnd, 0);
  // the fold falls between the paired toe decreases: partners are mirror images
  const live = KNIT.liveAt(s, s.n - 1); eq(live.length, 24);
  for (let k = 0; k < 24; k += 2) ok(live.includes(s.links[k]) && live.includes(s.links[k + 1]));
});
test('short row heel resumes at the right place in the round', () => {
  const s = knit(`Cast on 40 sts. Join.
Knit 4 rounds.
Row 1 (RS): k19, w&t.
Row 2 (WS): p18, w&t.
Row 3: k17, w&t.
Row 4: p16, w&t.
Row 5: k17, w&t.
Row 6: p18, w&t.
Rounds 7-10: Knit.`);
  eq(problems(s), []); sound(s); const i = rowOf(s, 'Row 1');
  eq(s.rows.slice(i, i + 6).map(r => r.last - r.first + 1), [19, 18, 17, 16, 17, 18]);
  eq(of(s, 'col', [s.rows[i].first, s.rows[i + 1].first, s.rows[i + 1].last]), [0, 18, 1]);
  eq(par(s, s.rows[i + 1].first), [s.rows[i].last], 'the wrapped stitch stays where it is');
  eq(s.rows[i + 6].label, 'To start of round'); eq(rowIds(s, i + 6).length, 39);
  eq(rowIds(s, i + 7).length, 40); ok(s.flags[s.rows[i + 7].first] & F.ROUND_START);
  ok([...s.consumedBy.subarray(0, s.rows[s.rows.length - 1].first)].every(c => c >= 0), 'no loop is lost');
});
test('German short rows and flat short rows', () => {
  const s = knit('Cast on 20 sts.\nRow 1: k to last 4 sts, turn.\nRow 2: mds, p to last 4 sts, turn.\nRow 3: mds, k to end.\nRow 4: Purl.');
  eq(problems(s), []); sound(s); eq(s.rows.map(r => r.shortRow), [false, true, true, true, false]);
  eq(rowIds(s, 1).length, 16); eq(rowIds(s, 2).length, 11); eq(rowIds(s, 3).length, 15); eq(rowIds(s, 4).length, 20);
  ok(problems(knit('Cast on 20 sts.\nRow 1: k to last 6 sts, w&t, p to last 6 sts, w&t.\nRow 2: k to 2 sts before wrapped st, w&t.\nRow 3: p to end.\nRow 4: knit.')).length === 0);
});
test('top-down raglan with sleeves on holders', () => {
  const s = knit(`Cast on 60 sts. Join.
Rnd 1: k20, pm, k10, pm, k20, pm, k10, pm.
Rnd 2: *k1, m1l, k to 1 st before marker, m1r, k1, sm; rep from * 3 more times. (68 sts)
Rnd 3: Knit.
Rep rnds 2-3 5 more times.
Next rnd: knit to marker, remove marker, place next 22 sts on waste yarn for left sleeve, cast on 6 sts at underarm, knit to next marker, rm, put next 22 sts on hold (right sleeve), CO 6 sts using backward loop method. (76 sts)
Work even until body measures 5 cm from underarm.
Bind off in pattern.
Sleeve:
Return 22 left sleeve sts to needles, rejoin yarn and pick up and knit 6 sts along underarm. Join in the round. (28 sts)
Knit 10 rounds.
Dec rnd: k1, k2tog, k to last 3 sts, ssk, k1.
Rep dec rnd every 6th rnd 3 times, then every other round twice.
Bind off.`);
  eq(problems(s), []); sound(s); eq(s.rows[13].count, 108); eq(s.rows[14].count, 76);
  eq([...s.type].filter(t => t === T.CASTON).length, 60 + 12); eq(s.stats.liveAtEnd, 22); ok(s.diagnostics.some(d => d.level === 'info' && /on hold/.test(d.message)));
  const pu = [...s.type.keys()].filter(i => s.type[i] === T.PICKUP); eq(pu.length, 6);
  ok(pu.every(i => s.type[par(s, i)[0]] === T.CASTON && s.row[par(s, i)[0]] === 14), 'picked up from the underarm cast-on'); eq(new Set(pu.map(i => par(s, i)[0])).size, 6);
  const mid = KNIT.liveAt(s, s.rows[14].last); eq(mid.length, 76);
});
test('stranded colourwork', () => {
  const s = knit('yarn A: #111111\nyarn B: #eeeeee\nCast on 12 sts with A. Join.\nRnds 1-4: *k2 A, k1 B; rep from * to end.\nRnd 5: With B, knit.\nRnd 6: Knit.');
  eq(problems(s), []); sound(s); eq(of(s, 'yarn', rowIds(s, 1)).join(''), '001001001001'); eq(s.yarn[s.n - 1], 1, 'the last colour stays on the needle');
  eq(s.prev[14], 13, 'neighbours in the course stay neighbours across colours');
  eq(s.program.yarns.length, 2);
});
test('i-cord always runs the same way', () => {
  const s = knit('Cast on 4 sts.\nWork i-cord for 10 rows.\nBreak yarn and thread through remaining sts.');
  eq(problems(s), []); sound(s); eq(s.rows.length, 11); ok(s.dir.every(d => d === -1));
  eq(par(s, 4), [0]); eq(s.prev[8], 7, 'the yarn jumps back behind'); ok([...s.flags].every(f => !(f & F.TURN))); eq(s.pieces[0].round, true);
});
test('holders on flat work, three-needle bind-off, picking up edges', () => {
  const s = knit('Cast on 20 sts.\nKnit 2 rows.\nPlace first 10 sts on holder Left.\nKnit 4 rows. Bind off.\nReturn 10 sts from holder Left to needle.\nKnit 4 rows. Bind off.');
  eq(problems(s), []); sound(s); eq(counts(s), [20, 20, 20, 10, 10, 10, 10, 0, 10, 10, 10, 10, 0]);
  const t = knit('Cast on 20 sts.\nWork 4 rows in stockinette.\nThree-needle bind off.');
  const r = rowIds(t, 5); eq(r.length, 10); ok(r.every(i => t.type[i] === T.BINDOFF && par(t, i).length === 2)); eq(t.links.length, 20); eq(t.stats.liveAtEnd, 0);
  const e = knit('Cast on 10 sts.\nKnit 20 rows. Bind off.\nWith RS facing, pick up and knit 15 sts along left edge.\nKnit 2 rows.');
  eq(problems(e), []); sound(e); const pu = rowIds(e, 22).map(i => par(e, i)[0]); eq(pu.length, 15);
  ok(pu.every((x, i) => !i || e.row[x] <= e.row[pu[i - 1]]), 'the left edge is met from the top'); ok(e.row[pu[0]] >= 20 && e.row[pu[14]] <= 2);
  ok(pu.every(x => e.pieces[0].edges.left.includes(x))); eq(e.rows[23].side, 'WS');
});
test('pieces and seams', () => {
  const s = knit(`piece: Front
Cast on 20 sts.
Work 10 rows in St st.
BO 4 sts at beg of next 2 rows.
Bind off.
piece: Back
Cast on 20 sts.
Work 10 rows in St st.
BO 4 sts at beg of next 2 rows.
Bind off.
seam: Front.left to Back.right
seam: Front.top to Back.top
seam: Front.left to Nothing.right`);
  eq(s.pieces.map(p => p.name), ['Front', 'Back']); eq(s.pieces[1].first, s.pieces[0].last + 1); sound(s);
  const [f, b] = s.pieces; eq(f.edges.top.length, 20); eq(s.prev[b.first], -1);
  const xs = f.edges.top.map(i => s.col[i]); ok(s.col[f.edges.top[0]] === 0 && xs[19] >= 11, 'top edge runs right to left: ' + xs);
  const L = Array.from(s.links), pairs = L.filter((_, i) => i % 2 === 0).map((a, i) => [a, L[2 * i + 1]]);
  ok(pairs.some(([x, y]) => x === f.edges.top[0] && y === b.edges.top[19]), 'shoulders face each other');
  eq(problems(s).length, 1); ok(/Nothing/.test(problems(s)[0]));
  const two = knit('piece: Sleeve (make 2)\nCast on 5 sts.\nKnit 2 rows.\nBind off.'); eq(two.pieces.map(p => p.name), ['Sleeve', 'Sleeve 2']);
  const tube = knit('piece: Tube\nCast on 8 sts.\nKnit 8 rows.\nBind off.\nseam: Tube.left to Tube.right'); ok(tube.links.length >= 16);
});

test('whole patterns in the wording they are published in', () => {
  const clean = (s, m) => { eq(problems(s), [], m); sound(s, m); };
  const a = knit(`BABY JUMPER
Tension: 22 sts and 28 rows to 10 cm (4 in) over st st on 4mm needles.
BACK
With 3.25mm needles, cast on 62 sts.
Row 1 (RS): K2, *P2, K2; rep from * to end.
Row 2: P2, *K2, P2; rep from * to end.
Rep these 2 rows until rib measures 4cm, ending with a WS row, dec 2 sts evenly across last row. 60 sts.
Change to 4mm needles.
Beg with a K row, cont in st st until back measures 15 cm from cast-on edge, ending with a WS row.
Shape armholes
Cast off 3 sts at beg of next 2 rows. 54 sts.
Dec 1 st at each end of next 3 rows, then on every foll alt row twice. (44 sts)
Work straight until armhole measures 11 cm, ending after a WS row.
Shape shoulders
Cast off 6 sts at beg of next 4 rows.
Leave rem 20 sts on a holder.

FRONT
Work as given for Back until armhole measures 6 cm.
SLEEVES (make 2)
Cast on 36 sts.
Work 10 rows in k2, p2 rib.
Inc 1 st at each end of 5th and every foll 6th row until there are 48 sts.
Work straight until sleeve measures 18 cm.
Cast off loosely.`);
  clean(a, 'jumper'); eq(a.pieces.map(p => p.name), ['BACK', 'FRONT', 'SLEEVES', 'SLEEVES 2']);
  eq(a.rows.filter(r => r.piece === 1).pop().count, 44); eq(a.stats.liveAtEnd, 64);
  const b = knit(`CO 40 sts, divide evenly over 4 dpns and join for working in the round.
Work k1, p1 ribbing for 2".
Thumb gusset:
Rnd 1: K20, pm, m1, pm, k20. (41 sts)
Rnd 2 and all even rnds: Knit.
Rnd 3: K to marker, sm, m1L, k to marker, m1R, sm, k to end (43 sts).
Rnd 5: Rep Rnd 3. (45 sts)
Repeat rnds 2-3 until there are 13 sts between markers.
Next rnd: K to marker, remove marker, slip 13 thumb sts to waste yarn, remove marker, CO 1 st over gap, k to end. (41 sts)
Knit every round until mitten measures 7 inches from beginning.
Next rnd: k2tog, k to end. 40 sts.
Top shaping
Rnd 1: *K8, k2tog* 4 times.
Rnd 2: K.
Rnd 3: *K7, k2tog; rep from * around.
Rnd 4: K.
Rnd 5: [K2tog] around.
Cut yarn and run through remaining sts; pull up tight and secure.
Thumb: Place 13 held sts on needles; join yarn and pick up and k 3 sts across gap. 16 sts.
Rnds 1-14: Knit.
Next rnd: K2tog around.
Break yarn, draw through sts.`);
  clean(b, 'mitten'); eq(b.stats.liveAtEnd, 0); eq(b.rows.filter(r => r.count === 16).length > 14, true);
  const c = knit(`Cast on 4 stitches.
Row 1: Knit 4.
Row 2: Knit 2, yarn over, knit across the row.
Repeat Row 2 until 45 stitches are on the needle.
Next Row (Decrease): Knit 1, knit 2 together, yarn over, knit 2 together, knit across the row.
Repeat decrease row until 4 stitches remain.
Cast off and weave in ends.`);
  clean(c, 'dishcloth'); eq(c.stats.maxLive, 45); eq(c.rows[c.rows.length - 1].count, 0);
  const d = knit(`co 60, join in the round
k 5 rnds
Short row heel (worked over 30 sts):
Row 1: Knit 29, wrap and turn (W&T).
Row 2: Purl 28, W&T.
Row 3: Knit to 1 st before wrapped st, W&T.
Row 4: Purl to 1 st before wrapped st, W&T.
Repeat rows 3 and 4 until 10 sts remain unwrapped in center.
Next row: Knit to first wrapped st, knit wrapped st together with its wrap, turn.
Knit 10 rounds. Kitchener stitch toe closed.`);
  clean(d, 'heel'); ok(Math.min(...d.rows.filter(r => r.shortRow).map(r => r.last - r.first + 1)) === 10); eq(d.links.length, 60);
});

// ==================================================================== mistakes
test('counts are checked with both numbers', () => {
  const s = knit('Cast on 88 sts. Join.\nRound 1: *k9, k2tog; rep from * to end. (84 sts)');
  const d = s.diagnostics.filter(x => x.level === 'warning'); eq(d.length, 1); eq(d[0].line, 2); ok(/84/.test(d[0].message) && /80/.test(d[0].message));
});
test('a repeat that does not fit says how many were left', () => {
  const s = knit('Cast on 30 sts. Join.\nRound 1: *k3, p1; rep from * to end.\nRound 2: knit');
  const d = s.diagnostics.find(x => x.level === 'error'); ok(/takes 4 sts/.test(d.message) && /2 sts left over/.test(d.message)); eq(counts(s), [30, 30, 30]); sound(s);
});
test('too many, too few, no marker, no stitches', () => {
  ok(/uses 25 but there are 20/.test(problems(knit('Cast on 20 sts.\nRow 1: k25'))[0]));
  const s = knit('Cast on 20 sts.\nRow 1: k15.\nRow 2: purl.'); ok(/leaves 5 sts unworked/.test(problems(s)[0])); eq(counts(s), [20, 20, 20]);
  ok(/no marker/.test(problems(knit('Cast on 9 sts.\nRow 1: k to marker, k2'))[0]));
  ok(/no stitches on the needle/.test(problems(knit('Row 1: knit'))[0]));
  ok(/not been written/.test(problems(knit('co 5\nRepeat rows 3-4 5 times'))[0]));
  ok(/never reach/.test(problems(knit('co 20\nRow 1: k\nRow 2: p\nRepeat rows 1-2 until 5 sts remain'))[0]));
  ok(/marked RS/.test(problems(knit('co 5\nRow 1 (RS): k\nRow 2 (RS): k'))[0]));
  ok(problems(knit('co 5\nRow 1: *yo; rep from * to end')).some(m => /uses no stitches/.test(m)));
  const e = knit('co 5\nknit 2 rows'); eq(problems(e), []); ok(e.diagnostics.some(d => d.level === 'info' && /still on the needle/.test(d.message)));
});
test('shaping that cannot be knitted is a warning, advice is not', () => {
  for (const t of ['AT THE SAME TIME, dec 1 st at neck edge every row 3 times', 'Reverse shaping for the other side']) {
    const m = problems(knit('co 20\nRow 1: k\n' + t)); eq(m.length, 1, t); ok(/^3: .*not knitted/.test(m[0]), m[0]);
  }
  eq(problems(knit('co 20\nRow 1: k\nStuff firmly.\nWeave in ends.')), []);
});
test('the stitch limit stops cleanly', () => {
  const s = knit('Cast on 50 sts.\nKnit 5000 rows.', { maxStitches: 3000 });
  eq(s.n, 3000); ok(problems(s).some(m => /limit of 3000/.test(m))); eq(knit('co 1000000').n, 60000);
});

test('garbage never throws or hangs', () => {
  let seed = 20260101; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648, pick = a => a[Math.floor(rnd() * a.length)];
  const words = 'k p k2 p2 knit purl * * ( ) [ ] , ; . : x 3 times rep repeat from to end last sts Row 1 2-4 Round until 5 cm marker pm sm rm turn w&t ds place next on holder return hold cast bind off all in pattern pick up and knit along left edge graft draw through yarn with A B join piece: seam: every 4th more once yo ssk k2tog c4f t3b sl1 psso even garter rib dec inc each evenly i-cord gap \n \n \n 99999999 -1 & \u2014 \u00d7'.split(' ');
  for (let i = 0; i < 400; i++) {
    let t = i % 5 ? 'Cast on 20 sts.' + (i % 2 ? ' Join.' : '') + '\n' : '';
    if (i % 4) for (let k = 0; k < 60; k++) t += pick(words) + ' '; else for (let k = 0; k < 300; k++) t += String.fromCharCode(rnd() < 0.1 ? 10 : rnd() < 0.9 ? 32 + rnd() * 95 : rnd() * 65000);
    const p = KNIT.compile(t); assert.ok(!p.diagnostics.some(d => /could not be read/.test(d.message)), t);
    const s = KNIT.simulate(p, { debug: true, maxStitches: 4000 }); KNIT.liveAt(s, s.n - 1);
    for (let j = 0; j < s.n; j++) assert.ok(s.prev[j] < j && s.parents[5 * j] < j);
  }
  for (const t of ['*'.repeat(9000), '('.repeat(9000), 'row 1: ' + '(k '.repeat(3000), '1'.repeat(20000), 'co 9\nrow 1: ((((k x 99999) x 99999) x 99999) x 99999)', 'co 5\nrow 1: [sl5, turn] x 99999', 'rep from * '.repeat(2000)]) KNIT.simulate(KNIT.compile(t));
  for (const p of [null, undefined, 42, {}, { pieces: [{ name: 'x', steps: [{ op: 'nonsense' }] }] }]) KNIT.simulate(p);
  for (const t of [null, undefined, 42, {}, []]) KNIT.compile(t);
  checks++;
});

test('40 000 stitches well under 1.5 s', () => {
  const text = 'Cast on 200 sts. Join.\nRounds 1-198: *k2, p2, C4F, k2tog, yo, k2; rep from * to last 8 sts, k8.\nBind off.';
  let best = Infinity, s;
  for (let k = 0; k < 3; k++) { const t0 = process.hrtime.bigint(); s = knit(text); best = Math.min(best, Number(process.hrtime.bigint() - t0) / 1e6); }
  eq(problems(s), []); eq(s.n, 40000); console.log('  40 000 stitches: ' + best.toFixed(0) + ' ms'); ok(best < 1500);
});

test('the library knits clean and sound', () => {
  let lib; try { require('../app/js/library.js'); lib = KNIT.library; } catch (e) { console.log('  (no library yet)'); return; }
  for (const p of lib) { const s = knit(p.text); eq(problems(s), [], p.id); sound(s, p.id); }
  console.log('  ' + lib.length + ' library patterns');
});

// ---- seams between parts of edges
const GARMENT = require('./seams.fixtures.js'), PIECES = GARMENT.setin.slice(0, GARMENT.setin.indexOf('\nseam:'));
const seams = (lines, pieces) => knit((pieces || PIECES) + lines.split(';').map(l => '\nseam: ' + l.trim()).join('') + '\n');
const sewn = s => s.sewn.map(q => q.kind + ' ' + s.pieces[q.a].name + '/' + s.pieces[q.b].name + ' ' + q.ea + '/' + q.eb);
const firstRow = (s, piece) => s.rows.findIndex(r => r.piece === piece), lastRow = (s, piece) => s.rows.findLastIndex(r => r.piece === piece);
const rowsOf = (s, piece, ids) => { const l = ids.filter(i => s.piece[i] === piece).map(i => s.row[i] - firstRow(s, piece)); return [Math.min(...l), Math.max(...l)]; };
const pairs = s => Array.from({ length: s.links.length / 2 }, (_, k) => [s.links[2 * k], s.links[2 * k + 1]]);

test('seams: how they are read', () => {
  const read = l => { const p = KNIT.compile('piece: Front\nCast on 9 sts.\nKnit 9 rows.\nBind off.\npiece: Back\nCast on 9 sts.\nKnit 9 rows.\nBind off.\nseam: ' + l); return p.seams.map(q => { const r = Object.assign({}, q); for (const k of ['line', 'col', 'len']) delete r[k]; return JSON.parse(JSON.stringify(r)); }); };
  eq(read('Front.left to Back.right'), [{ a: { piece: 'Front', edge: 'left' }, b: { piece: 'Back', edge: 'right' } }], 'the plain form is what it always was');
  const part = l => read(l).map(q => [q.kind, [].concat(q.a, q.b).map(e => e.piece + '.' + e.edge + ' ' + JSON.stringify(e.part || null))]);
  eq(part('Front.left rows 1-6 to Back.right rows 1-6'), [['edges', ['Front.left {"unit":"rows","from":1,"to":6}', 'Back.right {"unit":"rows","from":1,"to":6}']]]);
  eq(part('Front.top first 4 sts to Back.top last 4 sts'), [['edges', ['Front.top {"unit":"sts","n":4,"at":"first"}', 'Back.top {"unit":"sts","n":4,"at":"last"}']]]);
  eq(read('Front.top to Front.left rows 1-3 + Back.right rows 1-3')[0].b.length, 2, 'a run of edges');
  const named = l => read(l).map(q => [q.kind, q.a, q.b, q.which || null]);
  eq(named('shoulders of Front to Back'), [['shoulders', ['Front'], ['Back'], null]]);
  eq(named('sides of Front to Back')[0][0], 'sides'); eq(named('Sleeve sides')[0].slice(0, 2), ['sides', ['Sleeve']]);
  eq(named('Sleeve into armhole of Front and Back'), [['armhole', ['Sleeve'], ['Front', 'Back'], null]]);
  eq(named('Sleeve into left armhole of Front and Back')[0][3], 'left');
});

test('seams: a jumper in four pieces, by name', () => {
  const s = knit(GARMENT.setin); eq(problems(s), []); sound(s, 'set-in');
  eq(sewn(s), ['armhole Sleeve/Back cap/left', 'armhole Sleeve/Front cap/right', 'armhole Sleeve 2/Front cap/left', 'armhole Sleeve 2/Back cap/right',
    'shoulder Front/Back right shoulder/left shoulder', 'shoulder Front/Back left shoulder/right shoulder', 'side Front/Back right/left', 'side Front/Back left/right', 'tube Sleeve/Sleeve left/right', 'tube Sleeve 2/Sleeve 2 left/right']);
  const p = pairs(s), front = 1, back = 0;
  for (const q of s.sewn) {
    const ids = p.slice(q.from / 2, q.to / 2).flat();
    if (q.kind === 'side') { for (const k of [front, back]) { const [a, b] = rowsOf(s, k, ids); ok(a <= 1); ok(b >= 53 && b <= 55, 'the side seam ends at the underarm: ' + b); } }
    if (q.kind === 'armhole') { const [a, b] = rowsOf(s, q.b, ids); ok(a >= 54 && a <= 57 && b >= 86, 'the armhole runs from underarm to shoulder: ' + a + '-' + b); ok(rowsOf(s, q.a, ids)[0] >= 51, 'only the cap goes in'); }
    if (q.kind === 'shoulder') for (const k of [front, back]) ok(rowsOf(s, k, ids)[0] >= 85, 'shoulders are at the top');
  }
  // the neck stays open: no bound-off stitch of the middle of the back is sewn
  const top = rowIds(s, lastRow(s, back)), used = new Set(p.flat()); ok(top.length >= 20); eq(top.slice(2, -2).filter(i => used.has(i)), []);
});

test('seams: the same jumper by rows and stitches, and by whole edges', () => {
  const kinds = s => s.sewn.map(q => q.kind).sort().join(' '), want = kinds(knit(GARMENT.setin));
  for (const k of ['explicit', 'naive']) { const s = knit(GARMENT[k]); eq(problems(s), [], k); sound(s, k); ok(s.links.length > 0.95 * knit(GARMENT.setin).links.length, k); const n = s.sewn.length; ok(n >= 8, k + ' ' + n); }
  ok(/armhole.*shoulder.*side.*tube/.test(want));
  const s = seams('Front.left rows 1-20 to Back.right rows 11-30'), ids = pairs(s).flat(); eq(problems(s), []); eq(rowsOf(s, 1, ids), [1, 20], 'row 0 is the cast-on'); eq(rowsOf(s, 0, ids), [11, 30]);
  // stitches are counted from the right edge, like a chart: the first of the front meet the last of the back
  const t = seams('Front.top first 13 sts to Back.top last 13 sts'); eq(problems(t), []); ok(t.links.length >= 2 * 13);
});

test('seams: other garments', () => {
  const kinds = k => { const s = knit(GARMENT[k]); eq(problems(s), [], k); sound(s, k); return s.sewn.map(q => q.kind).filter((x, i, a) => a.indexOf(x) === i).sort(); };
  eq(kinds('drop'), ['armhole', 'shoulder', 'side', 'tube']); ok(kinds('raglan').includes('raglan')); eq(kinds('cardigan'), ['armhole', 'shoulder', 'side', 'tube']);
  eq(kinds('vest'), ['shoulder', 'side']); for (const k of ['band', 'picked', 'around']) ok(kinds(k).length >= 4, k);
  // a neckband picked up from the finished neck hangs on both pieces
  const s = knit(GARMENT.picked), band = s.pieces.length - 1, on = new Set(rowIds(s, firstRow(s, band)).map(i => par(s, i)[0]).filter(i => i >= 0).map(i => s.piece[i])); eq([...on].sort(), [0, 1]);
});

test('seams: wrong names and ranges are told, with the place', () => {
  const last = PIECES.split('\n').length + 1;
  const say = (l, re, level) => { const s = seams(l), d = s.diagnostics.filter(q => re.test(q.message)); ok(d.length, l + ' gave ' + JSON.stringify(s.diagnostics.map(q => q.message))); eq(d[0].level, level || 'error', l); ok(d[0].line >= last - 1, 'line ' + d[0].line); return s; };
  eq(say('Front.left rows 1-54 to Bakc.right rows 1-54', /no piece called "Bakc"/).links.length, 0);
  eq(say('Front.left rows 200-250 to Back.right rows 1-54', /only \d+ rows, so there are no rows 200-250/).links.length, 0);
  say('Front.left rows 1-300 to Back.right rows 1-88', /the seam ends there and not at 300/, 'warning');
  say('Front.top first 60 sts to Back.top last 14 sts', /only 36 stitches, not 60/);
  say('Front.left first 14 sts to Back.right', /counted in rows, not in stitches/); say('Front.top rows 1-4 to Back.top', /counted in stitches, not in rows/);
  say('shoulders of Front to Bck', /no piece called "Bck"/); eq(say('Sleeve 3 into armhole of Front and Back', /no piece called "Sleeve 3"/).links.length, 0); say('Slevee sides', /no piece called "Slevee"/);
  say('Front.left to Back.left', /Front.left meets Back.right/, 'warning'); say('Front.left to Back.right', /also closes the armhole/, 'warning');
  say('Sleeve into armhole of Front and Back; Sleeve into armhole of Front and Back', /already sewn in/); say('Sleeve.cap to Front.left + Back.left', /do not form one armhole/);
  say('Front.waist to Back.waist', /names no two edges/); say('Front to Back', /names no two edges/);
  say('Front.left rows 1-60 to Back.right rows 1-60; Front.left rows 40-80 to Back.right rows 40-80', /already sewn/, 'warning');
});

test('seams: said in prose', () => {
  const s = knit(PIECES + '\nSew shoulder seams. Set in sleeves. Sew side and sleeve seams.\n'); eq(problems(s), []); eq(sewn(s).sort(), sewn(knit(GARMENT.setin)).sort());
  // seam lines win over the prose
  const t = knit(GARMENT.vest + '\nSew side seams.\n'); eq(sewn(t), sewn(knit(GARMENT.vest)));
  // a published wording, with a picked up neckband and stitches on holders
  const u = knit(GARMENT.prosepattern); eq(u.diagnostics.filter(d => d.level === 'error').map(d => d.message), []); eq(u.pieces.map(p => p.name), ['BACK', 'FRONT', 'SLEEVES', 'SLEEVES 2', 'NECKBAND']);
  for (const k of ['armhole', 'shoulder', 'side', 'tube']) ok(u.sewn.some(q => q.kind === k), k); eq(u.rows.filter(r => r.piece === 4)[0].count, 60);
});

test('a count for every size is no open bracket', () => {
  const row = (t, head) => problems(knit((head || '') + 'Cast on 70 sts.\nRow 1: ' + t + '\nBind off.'));
  eq(row('k to end. (70, 77, 84 sts)'), []); eq(row('k to end. [70, 77, 84 sts]'), []); eq(row('k to end (70 sts).'), []); ok(/never closed/.test(row('k to end. (k2, p2').join()));
  const S = 'sizes: S (M, L)\nsize: M\nCast on 70 (77, 84) sts.\nRow 1: '; eq(problems(knit(S + 'k to end. (70, 77, 84 sts)\nBind off.')), []);
  eq(problems(knit(S + 'k to last 2 sts, k2tog. (70, 77, 84 sts)\nBind off.')), ['4: Row 1 should end with 77 sts, but there are 76.'], 'the chosen size is still checked');
});

test('a yarn named twice points at the line that counts', () => {
  const y = KNIT.compile('yarn A: #ff0000 Red\nyarn B: #0000ff Blue\nyarn A: #00ff00 Green\nCast on 5 sts.').yarns.find(q => q.id === 'A'); eq([y.color, y.name, y.line], ['#00ff00', 'Green', 3]);
});

console.log(process.exitCode ? 'machine: FAILED' : 'machine: ' + tests + ' tests, ' + checks + ' assertions passed');
