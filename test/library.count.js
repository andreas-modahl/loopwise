/*
 * A deliberately small, separate stitch counter for the library's own subset of
 * KnitScript. It shares no code with language.js / machine.js, so agreement
 * between the two is real evidence that a pattern's numbers work out.
 * count(text) -> { made, problems:[string], live, rows }
 */
'use strict';
const USE = { // token -> [stitches used, stitches made]
  k: [1, 1], p: [1, 1], kfb: [1, 2], pfb: [1, 2], yo: [0, 1], m1l: [0, 1], m1r: [0, 1], m1: [0, 1], m1p: [0, 1],
  k2tog: [2, 1], p2tog: [2, 1], ssk: [2, 1], ssp: [2, 1], k3tog: [3, 1], sk2p: [3, 1], s2kp: [3, 1], sl1: [1, 1, 0],
  mb: [1, 1], bobble: [1, 1], brk: [1, 1], brp: [1, 1], sl1yo: [1, 1],
};
function count(text) {
  const problems = []; let made = 0, rows = 0, line = 0;
  let L = [], R = [], round = false, rowMade = 0; // L[0] is the next stitch
  let hold = {}, defs = {}, lastDefs = null, turned = false;
  const n = (a) => a.filter((x) => x === 's').length;
  const bad = (m) => problems.push(`line ${line}: ${m}`);
  const passMarks = () => { while (L[0] === 'm') R.push(L.shift()); };
  const take = (k) => { for (let i = 0; i < k; i++) { passMarks(); if (!L.length) { bad('ran out of stitches'); return false; } L.shift(); } return true; };
  const give = (k, fresh = k) => { for (let i = 0; i < k; i++) R.push('s'); made += fresh; };
  const toMark = () => { const i = L.indexOf('m'); if (i < 0) { bad('no marker'); return 0; } return i; };
  function splitTop(s) { const out = []; let d = 0, cur = ''; for (const c of s) { if (c === '(') d++; if (c === ')') d--; if (c === ',' && !d) { out.push(cur); cur = ''; } else cur += c; } out.push(cur); return out.map((x) => x.trim()).filter(Boolean); }
  function run(s) {
    s = s.trim().replace(/^,|,$/g, '').trim(); if (!s) return;
    let m = s.match(/^([^*]*)\*([^*]*?); rep from \* ?(to end|to marker|to last (\d*) ?sts?|(\d+) more times)?(.*)$/);
    if (m) {
      run(m[1]);
      let guard = 0;
      if (m[5]) { for (let i = 0; i <= +m[5]; i++) run(m[2]); } else {
        const left = () => (m[3] === 'to marker' ? L.indexOf('m') : n(L) - (m[4] === undefined ? 0 : +m[4] || 1));
        while (left() > 0 && guard++ < 999 && problems.length < 5) { const b = n(L); run(m[2]); if (n(L) === b) break; }
        if (left() < 0) bad(`repeat overshoots by ${-left()}: ${s}`);
      }
      return run(m[6]);
    }
    for (const t of splitTop(s)) {
      const g = t.match(/^\((.*)\) x (\d+)$/);
      if (g) { for (let i = 0; i < +g[2]; i++) run(g[1]); } else tok(t);
      if (problems.length > 8) return;
    }
  }
  function tok(t) {
    t = t.replace(/ [A-E]$/, '').replace(/ wyi[bf]$/, '').toLowerCase(); let m;
    const work = (key, times) => { const u = USE[key]; for (let i = 0; i < times; i++) { if (!take(u[0])) return; give(u[1], u[2] === undefined ? u[1] : u[2]); } };
    if (t === 'turn' || t === 'w&t') {
      if (t === 'w&t' && !L.length) bad('nothing left to wrap');
      const l = L; L = R.reverse(); R = l.reverse(); turned = true; // unworked stitches wait on the far needle
      return;
    }
    if (t === 'pm') return void R.push('m');
    if (t === 'sm') { if (L[0] !== 'm') bad('sm but no marker here'); else R.push(L.shift()); return; }
    if (t === 'rm') { if (L[0] !== 'm') bad('rm but no marker here'); else L.shift(); return; }
    if ((m = t.match(/^c(\d+)[fb]$/))) { if (n(L) >= +m[1]) { take(+m[1]); give(+m[1]); } else bad('cable too wide'); return; }
    if ((m = t.match(/^(k|p|knit|purl) to end$/)) || (m = t.match(/^(k|p|knit|purl)$/) && n(L) && t.length > 1 ? [0, t[0]] : null)) return work(m[1][0], n(L));
    if ((m = t.match(/^(k|p) to last (\d* ?)sts?$/))) { const c = n(L) - (+m[2] || 1); if (c < 0) bad('to last overshoot'); return work(m[1], c); }
    if ((m = t.match(/^(k|p) to marker$/))) return work(m[1], toMark());
    if ((m = t.match(/^(k|p) to (\d+) sts before marker$/))) { const c = toMark() - m[2]; if (c < 0) bad('marker overshoot'); return work(m[1], c); }
    if (t === 'k2tog to end') { if (n(L) % 2) bad('odd count'); return work('k2tog', n(L) / 2); }
    if ((m = t.match(/^place next (\d+) sts on holder (\w+)$/))) { hold[m[2]] = 0; for (let i = 0; i < +m[1]; i++) if (take(1)) hold[m[2]]++; return; }
    if ((m = t.match(/^return (\d+) sts from holder (\w+) to needle$/))) { if (hold[m[2]] !== +m[1]) bad(`holder ${m[2]} has ${hold[m[2]]}`); delete hold[m[2]]; for (let i = 0; i < +m[1]; i++) L.push('s'); return; }
    if ((m = t.match(/^(?:cast on|pick up and knit) (\d+) sts?\b/))) return give(+m[1]);
    if ((m = t.match(/^bind off (\d+) sts$/))) { if (take(+m[1])) made += +m[1]; return; }
    if ((m = t.match(/^(k|p)(\d+)$/)) && !USE[t]) return work(m[1], +m[2]);
    if (USE[t]) return work(t, 1);
    bad(`unknown "${t}"`);
  }
  function endRow(check) {
    if (!turned) {
      if (n(L)) bad(`${n(L)} sts left over`);
      passMarks(); L = round ? R : R.reverse(); R = [];
    }
    turned = false; rows++;
    if (check !== undefined && n(L) + n(R) !== check) bad(`expected ${check} sts, have ${n(L) + n(R)}`);
  }
  function doRow(body) {
    const m = body.match(/\((\d+) sts\)$/); let s = m ? body.slice(0, m.index).trim() : body;
    s = s.replace(/^With [A-E], /, '').replace(/\.$/, '');
    run(s); endRow(m ? +m[1] : undefined);
  }
  const finish = (what) => { const c = n(L) + n(R); if (what === 'bo') made += c; if (what === 'graft' && c % 2) bad('odd graft'); L = []; R = []; };
  const RIB = { stockinette: ['Knit', 'Purl'], 'k1, p1 rib': ['*k1, p1; rep from * to end', '*k1, p1; rep from * to end'] };
  const expand = (s) => { const out = []; for (const x of s.split(/,| and /)) { const [a, b] = x.split('-').map(Number); for (let i = a; i <= (b || a); i++) out.push(i); } return out; };
  let lastN = 0, from = [0, 0, 1];
  const again = () => { made += (from[2] - 1) * (made - from[0]); rows += (from[2] - 1) * (rows - from[1]); from[2] = 1; }; // "(make 2)"
  text.split('\n').forEach((raw, i) => {
    line = i + 1; const s = raw.trim(); let m;
    if (!s || s[0] === '#' || /^(title|gauge|needles|yarn \w|notes|seam):/.test(s)) return;
    if (/^piece:/.test(s)) {
      if (n(L) + n(R)) bad('last piece still live');
      again(); defs = {}; from = [made, rows, +(s.match(/\(make (\d+)\)$/) || [0, 1])[1]]; return;
    }
    if ((m = s.match(/^(?:Rounds?|Rows?) ([\d\-, ]+?)(?: \((RS|WS)\))?: (.*)$/))) {
      for (const k of expand(m[1])) {
        defs[k] = [m[3], line]; doRow(m[3]); lastN = k;
      }
      return;
    }
    if ((m = s.match(/^(?:With [A-E], )?repeat (?:rounds?|rows?) (\d+)(?:-(\d+))? (?:(\d+)( more)? times?|until (\d+) sts remain)\.(?: \((\d+) sts\))?$/i))) {
      const a = +m[1], b = +(m[2] || a); let g = 0;
      const once = () => { for (let k = a; k <= b; k++) { if (!defs[k]) { bad(`row ${k} not defined`); return; } doRow(defs[k][0].replace(/ ?\(\d+ sts\)$/, '')); } };
      if (m[5]) while (n(L) > +m[5] && g++ < 500 && problems.length < 5) once(); else for (let k = 0; k < +m[3]; k++) once();
      if (m[6] && n(L) !== +m[6]) bad(`after repeats expected ${m[6]}, have ${n(L)}`);
      return;
    }
    for (const q of s.split(/\.(?:\s+|$)/).filter(Boolean)) {
      const z = q.replace(/^With [A-E], /, '');
      if ((m = z.match(/^Cast on (\d+) sts/))) { round = false; L = Array(+m[1]).fill('s'); R = []; made += +m[1]; defs = {}; } 
      else if (z === 'Join in the round') round = true;
      else if ((m = z.match(/^(knit|purl) (\d+) (rows?|rounds?)$/i))) for (let k = 0; k < +m[2]; k++) doRow(m[1]);
      else if ((m = z.match(/^Work (\d+) (rows|rounds) in (.*)$/i))) for (let k = 0; k < +m[1]; k++) doRow(RIB[m[3]][k % 2]);
      else if ((m = z.match(/^pick up and knit (\d+) sts from (\w+)\.neck, (\d+) sts from (\w+)\.neck$/))) { round = false; defs = {}; L = Array(+m[1] + +m[3]).fill('s'); R = []; made += L.length; rows++; }
      else if (/^Bind off all sts/.test(z)) finish('bo');
      else if (/^Break yarn and draw/.test(z)) finish();
      else if (/^Graft/.test(z)) finish('graft');
      else if ((m = z.match(/^Place next/))) { tok(z); round = false; }
      else if (/^Return/.test(z)) tok(z);
      else if ((m = z.match(/^i-cord (\d+) rows over (\d+) sts$/))) { if (n(L) !== +m[2]) bad('i-cord width'); made += m[1] * m[2]; rows += +m[1]; }
      else bad(`cannot read "${q}"`);
    }
  });
  again();
  if (n(L) + n(R)) bad(`${n(L) + n(R)} sts never bound off`);
  if (Object.keys(hold).length) bad('stitches still on a holder');
  return { made, rows, problems };
}
module.exports = count;
if (require.main === module) {
  require('../app/js/library.js');
  for (const p of globalThis.KNIT.library) { const r = count(p.text); console.log(p.id.padEnd(22), String(r.made).padStart(6), String(r.rows).padStart(4), r.problems.slice(0, 4).join(' | ') || 'ok'); }
}
