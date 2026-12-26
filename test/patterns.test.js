/*
 * Whole patterns in published wording, read and knitted: counts, warnings on the
 * right line, sides, faces and the second half of split pieces.
 * Run: node test/patterns.test.js
 */
'use strict';
const assert = require('assert');
require('../app/js/language.js');
require('../app/js/machine.js');
require('../app/js/library.js');
const { T } = KNIT;

let tests = 0, checks = 0;
const eq = (a, b, m) => { checks++; assert.deepStrictEqual(a, b, m); };
const ok = (v, m) => { checks++; assert.ok(v, m || 'expected something true'); };
function test(name, fn) {
  try { fn(); tests++; } catch (e) { console.error('FAIL ' + name + '\n  ' + (e && e.stack || e)); process.exitCode = 1; }
}
const knit = text => KNIT.simulate(KNIT.compile(text), { debug: true });
const problems = s => s.diagnostics.filter(d => d.level !== 'info').map(d => d.line + ': ' + d.message);
const infos = s => s.diagnostics.filter(d => d.level === 'info').map(d => d.message).join('\n');
const counts = s => s.rows.map(r => r.count);
const runs = s => { const c = counts(s), o = []; for (let i = 0; i < c.length;) { let j = i; while (c[j] === c[i] && j < c.length) j++; o.push(c[i] + (j - i > 1 ? 'x' + (j - i) : '')); i = j; } return o.join(' '); };
const ids = r => Array.from({ length: Math.max(0, r.last - r.first + 1) }, (_, k) => r.first + k);
/** Row i as the right side shows it, from the right edge: K and P, o yarn over, / decrease. */
const look = (s, i) => ids(s.rows[i]).sort((a, b) => s.col[a] - s.col[b]).map(k => s.type[k] === T.YO ? 'o' : s.type[k] === T.DEC ? '/' : s.face[k] > 0 ? 'k' : 'p').join('');

/** Facts that hold for every stitch graph. */
function sound(s, name) {
  const bad = [];
  for (let i = 0; i < s.n; i++) {
    if (s.prev[i] >= i) bad.push('prev of ' + i);
    if (i && s.row[i] < s.row[i - 1]) bad.push('rows go backwards at ' + i);
    if ((s.dir[i] < 0) !== (s.rows[s.row[i]].side === 'RS')) bad.push('dir and side of ' + i);
    for (let k = 5 * i; k < 5 * i + 5; k++) { const p = s.parents[k]; if (p >= 0 && (p >= i || s.consumedBy[p] <= p)) bad.push('parent of ' + i); }
    if (s.consumedBy[i] >= 0 && s.consumedBy[i] <= i) bad.push('consumer of ' + i);
  }
  s.rows.forEach((r, i) => {
    // the caret is placed from first and last, on cast-on rows too
    if (r.count > 0 && (r.first < 0 || r.last < r.first || s.row[r.last] !== i)) bad.push('first and last of ' + r.label);
    if (r.last < r.first) return;
    const live = KNIT.liveAt(s, r.last);
    if (new Set(live).size !== live.length) bad.push('a loop twice on the needle after ' + r.label);
    if (live.length !== r.count) bad.push('live count after ' + r.label + ': ' + live.length + ' not ' + r.count);
  });
  ok(!bad.length, name + ': ' + bad.slice(0, 5).join('; '));
}

// ------------------------------------------------------------ whole patterns
for (const [name, raw] of require('./patterns.fixtures.js')) test(name, () => {
  const want = {}, bad = {};
  const lines = raw.split('\n').map((l, i) => {
    const m = /\s*#([=!])\s*(.*)$/.exec(l);
    if (!m) return l;
    (m[1] === '=' ? want : bad)[i + 1] = m[2]; return l.slice(0, m.index);
  });
  const s = knit(lines.join('\n')), last = {};
  sound(s, name);
  s.rows.forEach(r => { last[r.by] = r.count; });
  for (const k in want) {
    // a line that makes no row of its own is judged by what is on the needle after it
    const got = last[k] !== undefined ? last[k] : knit(lines.slice(0, +k).join('\n')).pieces.slice(-1)[0].live;
    eq(got, +want[k], name + ', line ' + k + ': ' + lines[k - 1]);
  }
  const ds = s.diagnostics.filter(d => d.level !== 'info');
  for (const k in bad) ok(ds.some(d => d.line === +k && new RegExp(bad[k], 'i').test(d.message)), name + ', line ' + k + ' must be reported (' + bad[k] + '), got ' + JSON.stringify(ds.filter(d => d.line === +k).map(d => d.message)));
  eq(ds.filter(d => !(d.line in bad)).map(d => d.line + ': ' + d.message), [], name);
});

test('short texts in many hands', () => {
  for (const [text, want, bad] of require('./patterns.cases.js')) {
    const s = knit(text), name = text.slice(0, 70).replace(/\n/g, ' / ');
    sound(s, name); eq(runs(s), want, name);
    eq([...new Set(s.diagnostics.filter(d => d.level !== 'info').map(d => d.line))].sort((a, b) => a - b), bad, name + ' ' + problems(s).join(' | '));
  }
});

test('sizes: first by default, or picked by place or by name', () => {
  const p = head => knit(head + 'CO 20 (24, 28) sts.\nK 2 rows.\nBO.');
  for (const [head, n, said] of [['Sizes S (M, L)\n', 20, 'first size, S,'], ['Sizes S (M, L)\nsize: 2\n', 24, 'Size 2, M,'], ['Sizes: S, M, L\nsize: L\n', 28, 'Size 3, L,'], ['size: 3\n', 28, 'Size 3 is used']]) {
    const s = p(head); eq(problems(s), []); eq(s.rows[0].count, n, head); ok(infos(s).includes(said), head + infos(s));
  }
  for (const head of ['Sizes S (M, L)\nsize: XXL\n', 'size: 7\n', 'size: M\n']) ok(problems(p(head)).length, head + ' must be reported');
});

test('charts: read from the right on RS, seen from the right side on WS', () => {
  const A = 'Chart A:\n2  | - | |\n1  | | o /\n';
  let s = knit(A + 'CO 8\nWork chart A twice.\nBO.');
  eq(problems(s), []); sound(s, 'chart flat'); eq(runs(s), '8x5 0');
  eq(look(s, 1), '/okk/okk'); eq(look(s, 2), 'kkpkkkpk'); eq(look(s, 3), look(s, 1));
  s = knit(A + 'CO 8, join.\nWork chart A twice.\nBO.');
  eq(problems(s), []); eq(look(s, 1), '/okk/okk'); eq(look(s, 2), 'kkpkkkpk'); eq(s.rows.every(r => r.side === 'RS'), true);
  s = knit(A + 'CO 10\nRow 1 (RS): K3, work row 1 of chart A over next 4 sts, k3.\nRow 2: P3, work row 2 of chart A over next 4 sts, p3.\nBO.');
  eq(problems(s), []); eq(look(s, 1), 'kkk/okkkkk'); eq(look(s, 2), 'kkkkkpkkkk');
  // the lines after a chart are the pattern again
  s = knit('Chart A:\n| - |\nCO 3\nWork chart A.\nBO.'); eq(problems(s), []); eq(runs(s), '3x2 0'); eq(look(s, 1), 'kpk');
});

test('charts: what cannot be read is said', () => {
  const at = (text, line, re) => ok(problems(knit(text)).some(x => x.startsWith(line + ': ') && re.test(x)), text + '\n' + problems(knit(text)).join('\n'));
  at('Chart A:\n1  . . @ .\nCO 4\nWork chart A.\nBO.', 2, /symbol/);
  at('Chart A:\n2  . - . .\n1  . . o /\nCO 8\nWork chart A.\nBO.', 1, /both/);
  at('CO 10\nWork chart C over next 10 sts.\nBO.', 2, /no chart "C"/);
  at('Chart A:\n1  | | o /\nCO 10\nWork chart A.\nBO.', 2, /2 sts left over/);
});

test('second front reversed: the same rows from the other side', () => {
  const s = knit('Left front\nCO 20\nSt st 4 rows.\nNext row: k2tog, k to end.\nP 1 row.\nBO.\nRight front\nWork as for left front, reversing shaping.');
  eq(problems(s), []); sound(s, 'mirror'); eq(s.pieces.length, 2); eq(runs(s), '20x5 19x2 0 20x5 19x2 0');
  const r = s.rows.findIndex((x, i) => x.piece === 1 && x.count === 19), l = s.rows.findIndex(x => x.count === 19);
  eq(look(s, l), '/' + 'k'.repeat(18)); eq(look(s, r), 'k'.repeat(18) + '/');
});

test('holders called First, Last and Other; stitches just worked go on hold', () => {
  const s = knit('CO 12\nRow 1: K4, place these 4 sts on holder First, k4, place these 4 sts on holder Other, k4.\nP 1 row.\nBO.\nReturn 4 sts from holder First to needle.\nK 2 rows.\nBO.\nReturn 4 sts from holder Other to needle.\nK 1 row.\nBO.');
  eq(problems(s), []); sound(s, 'holders'); eq(look(s, 1), 'k'.repeat(12)); eq(s.stats.liveAtEnd, 0);
});

test('stitches picked up from the right side are knit stitches', () => {
  const s = knit('CO 10\nK 10 rows.\nBO.\nWith RS facing, pick up and knit 10 sts along the top.\nBO.');
  eq(problems(s), []); eq(look(s, s.rows.length - 2), 'k'.repeat(10)); eq(s.rows[s.rows.length - 2].side, 'RS');
});

test('garter bands stay garter in "as established"', () => {
  const s = knit('CO 14\nRow 1 (RS): K.\nRow 2: K3, p to last 3 sts, k3.\nCont as established until piece measures 4 cm.\nBO.');
  eq(problems(s), []);
  for (let i = 1; i < s.rows.length - 1; i++) eq(look(s, i), i % 2 ? 'k'.repeat(14) : 'ppp' + 'k'.repeat(8) + 'ppp', 'row ' + i);
});

test('width around is that of the body, not of the yoke', () => {
  const p = KNIT.library.find(x => x.id === 'little-robin-jumper'), s = knit(p.text);
  ok(s.stats.widthCm > 43 && s.stats.widthCm < 49, 'raglan jumper: ' + s.stats.widthCm);
});

test('an instruction that is passed over is a warning', () => {
  for (const l of ['Attach the pocket lining to the 10 centre sts by knitting them together with the lining.', 'Work the hem as for the back hem.', 'Fold hem to WS and knit each st together with the corresponding cast-on loop.', 'Rep Rows 7 to 9, 2 more times.', 'K3, knti 3, k to end.', 'Dec 3 sts at the pocket.', 'K15, sl marker, k15.']) {
    const s = knit('CO 30\nK 2 rows.\n' + l + '\nBO.'); ok(problems(s).some(x => x.startsWith('3: ')), l + ' -> ' + JSON.stringify(s.diagnostics.map(d => d.level + d.line + d.message)));
  }
  for (const l of ['Weave in ends and block to size.', 'This is a very quick knit.']) eq(problems(knit('CO 30\nK 2 rows.\nBO.\n' + l)), [], l);
});

test('fabrics by their many names, and names nobody can know', () => {
  const rows = l => { const s = knit('CO 8\n' + l + '\nBO.'); return [problems(s).length, look(s, 1), look(s, 2)]; };
  for (const w of ['g-st', 'g st', 'garter stitch', 'garter st']) eq(rows('Work 4 rows in ' + w + '.'), [0, 'k'.repeat(8), 'p'.repeat(8)], w);
  for (const w of ['st-st', 'st st', 'ss', 'stocking stitch', 'stockinette']) eq(rows('Work 4 rows in ' + w + '.'), [0, 'k'.repeat(8), 'k'.repeat(8)], w);
  eq(rows('Work 4 rows in twisted rib.'), [0, 'kpkpkpkp', 'kpkpkpkp']);
  for (const w of ['linen stitch', 'frobnicate stitch', "fisherman's rib", 'basketweave', 'broken rib']) eq(problems(knit('CO 8\nWork 4 rows in ' + w + '.\nBO.')).map(x => x.slice(0, 16)), ['2: I do not know'], w);
  // unless the pattern says how it goes
  const s = knit('CO 9\nBroken rib\nRow 1 (RS): K.\nRow 2: P1, *k1, p1; rep from * to end.\nWork in broken rib until piece measures 4 cm.\nBO.');
  eq(problems(s), []); for (let i = 1; i < s.rows.length - 1; i++) eq(look(s, i), i % 2 ? 'kkkkkkkkk' : 'kpkpkpkpk');
});

test('stripes: which yarn each row is knitted with', () => {
  const Y = 'yarn A: teal\nyarn B: cream\n', of = s => s.rows.map(r => s.program.yarns[s.yarn[r.first]].id).join('');
  for (const [t, want] of [
    [Y + 'With A, CO 10 sts, join.\nK 1 rnd.\nWork 8 rnds in St st in stripes of 2 rnds B and 2 rnds A.\nWith A, k 2 rnds.', 'AABBAABBAAAA'],
    [Y + 'CO 10 sts with A.\nWork in garter st, alternating 2 rows A and 1 row B, for 8 rows.\nBO in A.', 'AAABAABAAA'],
    [Y + 'CO 10.\nRows 1-8: Knit, alternating A and B every 2 rows.\nRow 9: With A, knit.', 'AAABBAABBA'],
    ['CO 10 sts.\nRow 1: K.\nRow 2: P.\nRep these 2 rows, changing colour every 4 rows, until you have 12 rows.', 'AAAAABBBBAAAA'],
    [Y + 'yarn C: rust\nStripe sequence: 2 rows A, 1 row B, 1 row C.\nCO 10 sts with A.\nWork 8 rows in st st in stripe sequence.\nWith B, k 1 row.', 'AAABCAABCB']]) {
    const s = knit(t); eq(problems(s), [], t); eq(of(s), want, t);
  }
});

test('turned in the round without headings: the way back starts at the turn', () => {
  const s = knit('CO 56 sts, join.\nK 2 rnds.\nK14, turn. Sl 1, p27, turn.\nRow 1: Sl 1, k27, turn.\nRow 2: Sl 1, p27, turn.');
  eq(s.rows.map(r => r.side).join(' '), 'RS RS RS RS WS RS WS');
  for (let i = 3; i < s.rows.length; i++) ok(!/p/.test(look(s, i)), 'stocking stitch all the way: ' + look(s, i));
});

test('heel turn: a decrease beside the gap is reported', () => {
  const heel = k => 'CO 32 sts.\nRow 1 (RS): Sl 1, k17, ssk, k1, turn.\nRow 2: Sl 1, p5, p2tog, p1, turn.\nRow 3: Sl 1, k' + k + ', ssk, k1, turn.\nRow 4: Sl 1, p7, p2tog, p1, turn.';
  eq(problems(knit(heel(6))), []);
  for (const k of [5, 7]) ok(problems(knit(heel(k))).some(x => /^4: .*does not close the gap/.test(x)), 'k' + k);
});

test('junk neither throws nor hangs', () => {
  const words = 'k2 p2 * ( ) [ ] rep from to last end sts . , ; : - until 5 60 every foll alt row rows Row 3 dec inc 1 st each end of next and place on holder turn chart A . - o / size cast off beg working both sides same time join second ball reversing shaping rem cm at'.split(' ');
  let seed = 7; const rnd = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  // CPU time, not wall time: other programs on the machine must not decide the result
  const cpu = () => { const c = process.cpuUsage(); return Math.round((c.user + c.system) / 1000); };
  const t0 = cpu(); let worst = 0;
  for (let i = 0; i < 400; i++) {
    let t = i % 3 ? 'CO 20\n' : ''; for (let k = 10 + rnd(90); k--;) t += words[rnd(words.length)] + (rnd(9) ? ' ' : '\n');
    const a = cpu(); knit(t); worst = Math.max(worst, cpu() - a);
  }
  for (const w of ['k2, ', '*', '(', 'at the same time ', 'every foll ', 'rows 1-', '1 (2, ', 'for 3 ', 'sl1. ', '1. k3 ', 'until ', 'a ', '- ', '. ', '1 '])
    for (const pre of ['CO 20\n', 'CO 20\nRow 1: ', 'CO 20\nDec 1 st at each end of ', 'Chart A:\n']) { const a = cpu(); knit(pre + w.repeat(20000 / w.length | 0)); const d = cpu() - a; worst = Math.max(worst, d); ok(d < 4000, JSON.stringify(pre + w) + ' took ' + d + ' ms'); }
  if (process.argv.includes('-v')) console.log('  junk: ' + (cpu() - t0) + ' ms, worst ' + worst);
});

// ------------------------------------------------------------ found by the trials with real Claude answers
test('a # heading starts a new section when the numbering starts lower', () => {
  const order = s => s.rows.map(r => r.line).filter((l, i, a) => l !== a[i - 1]);
  eq(order(knit('Cast on 20 sts. Join in the round.\nRounds 1-3: Knit.\n# Foot\nRounds 2-5: Knit.\n# Toe\nRound 1: k2tog, k to end. (19 sts)\nBind off all sts.')), [1, 2, 4, 6, 7]);
  eq(order(knit('Cast on 20 sts.\nRow 2: Purl.\nRow 1: Knit.\nBind off all sts.')), [1, 3, 2, 4], 'without a heading the numbers decide');
  eq(order(knit('Cast on 20 sts.\nRow 1: Knit.\nRow 3: Knit.\n# wrong side rows\nRow 2: Purl.\nBind off all sts.')), [1, 2, 5, 3, 6], 'gaps are still filled');
});
test('the rest of the round after short rows is knitted once, and never silently', () => {
  const sock = x => knit('Cast on 24 sts. Join in the round.\nRound 1: Knit.\nRow 1: k10, turn.\nRow 2: p8, turn.\n' + x + '\nBind off all sts.');
  const full = sock('Round 1: Knit.'), rest = sock('Knit to end of round.');
  eq(full.n - rest.n, 24, 'one round fewer'); eq(problems(rest), []);
  ok(/rest of that round is knitted first/.test(infos(full))); ok(!/rest of that round/.test(infos(rest)));
});
test('yarn: 10 x 10 cm of stockinette at 22 x 30 takes about 12 m', () => {
  const s = knit('gauge: 22 sts 30 rows\nCast on 110 sts.\nWork 150 rows in stockinette.\nBind off all sts.');
  const per = s.stats.yarnMeters[0] / 25; ok(per > 11 && per < 13.5, 'got ' + per);
});

test('a pullover and a sock as Claude wrote them from a British and a German pattern', () => {
  const read = f => knit(require('fs').readFileSync(require('path').join(__dirname, 'fixtures', f), 'utf8'));
  const s = read('claude-pullover.txt'); eq(problems(s), []); eq(s.stats.liveAtEnd, 0); sound(s, 'pullover');
  // neckband: 14 down one slope, 10 held, 14 up the other, 22 held; no slope is walked twice
  const nb = s.pieces[s.pieces.length - 1], row = i => s.row[s.parents[5 * (nb.first + i)]];
  for (let i = 1; i < 14; i++) ok(row(i) < row(i - 1), 'down the first slope at ' + i);
  for (let i = 25; i < 38; i++) ok(row(i) > row(i - 1), 'up the second slope at ' + i);
  const k = read('claude-sock.txt'); eq(problems(k), []); eq(k.stats.liveAtEnd, 0); eq(k.n, 4012);
});

console.log(process.exitCode ? 'patterns: FAILED' : `patterns: ${tests} tests, ${checks} assertions passed`);
