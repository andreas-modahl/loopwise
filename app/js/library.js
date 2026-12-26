/*
 * Loopwise pattern library.
 *
 * Every entry is an original pattern written in KnitScript (ordinary written
 * knitting English, see CONTRACT.md). test/library.test.js checks each one
 * twice: with a separate stitch counter, and with the real compiler and
 * machine. Both must finish without a single error or warning.
 *
 * Colourwork is kept as character charts, because a chart can be proof-read by
 * eye and forty lines of "k3 A, k1 B" cannot. The helpers below turn a chart
 * into the written rows a knitter would follow.
 */
(function () {
  'use strict';
  const KNIT = globalThis.KNIT = globalThis.KNIT || {};

  /* ---------------------------------------------------------------- charts */

  /** 'AAABBA' -> [['A',3],['B',2],['A',1]] */
  function runs(cells) {
    const out = [];
    for (const c of cells) {
      const last = out[out.length - 1];
      if (last && last[0] === c) last[1]++; else out.push([c, 1]);
    }
    return out;
  }

  /**
   * Written rounds for a colour chart. Charts are drawn as you see the finished
   * fabric: top row first, one letter per stitch, the letter being the yarn.
   * Knitting starts at the bottom right corner, so rows are taken from the
   * bottom and read right to left.
   */
  function chartRounds(first, chart) {
    return chart.slice().reverse().map((row, i) => {
      const r = runs(row.split('').reverse());
      if (r.length === 1) return `Round ${first + i}: With ${r[0][0]}, knit.`;
      return `Round ${first + i}: *${r.map(([c, n]) => `k${n} ${c}`).join(', ')}; rep from * to end.`;
    }).join('\n');
  }

  /** The same for flat stockinette over the full width: RS rows are knit right to left, WS rows purled left to right. */
  function chartRows(first, chart) {
    return chart.slice().reverse().map((row, i) => {
      const n = first + i, rs = n % 2 === 1;
      const cells = rs ? row.split('').reverse() : row.split('');
      const st = rs ? 'k' : 'p';
      return `Row ${n} (${rs ? 'RS' : 'WS'}): ${runs(cells).map(([c, k]) => `${st}${k} ${c}`).join(', ')}.`;
    }).join('\n');
  }

  /** Crown rounds: `sections` wedges, each losing one stitch per decrease round, with a plain round between while the wedge is wide. */
  function crown(first, width, stop, plainAbove, dec, plain) {
    const out = [];
    let r = first;
    for (let w = width; w > stop; w--) {
      out.push(`Round ${r++}: ${dec(w)}`);
      if (w - 1 > plainAbove) out.push(`Round ${r++}: ${plain(w - 1)}`);
    }
    return out.join('\n');
  }

  /* Eight-petalled rose with a little diamond between repeats, 20 stitches x 15 rounds. */
  const ROSE = [
    'AAAABAAAAABAAAABBBBB',
    'AAAABBAAABBAAAAABBBA',
    'AAAABBBABBBAAAAAABAA',
    'AAAABBBABBBAAAAAAAAA',
    'BBBBABBABBABBBBAAAAA',
    'ABBBBABABABBBBAAABAA',
    'AABBBBAAABBBBAAABBBA',
    'AAAAAAABAAAAAAABBABB',
    'AABBBBAAABBBBAAABBBA',
    'ABBBBABABABBBBAAABAA',
    'BBBBABBABBABBBBAAAAA',
    'AAAABBBABBBAAAAAAAAA',
    'AAAABBBABBBAAAAAABAA',
    'AAAABBAAABBAAAAABBBA',
    'AAAABAAAAABAAAABBBBB',
  ];
  const CROSSES = ['ADAA', 'DDDA', 'ADAA'];
  const DOTS = ['CA'];

  /* Bands for the cowl; every width divides 120. */
  const COWL_CROSS = ['ADAA', 'DDDA', 'ADAA'];
  const COWL_WAVE = ['BAAAAA', 'BBAAAB', 'ABBABB', 'AABBBA', 'AAABAA'];
  const COWL_OXO = [
    'AADDDAADAAAD',
    'ABBABBAABABA',
    'BBAAABBAABAA',
    'CEECEECEECEE',
    'BBAAABBAABAA',
    'ABBABBAABABA',
    'AADDDAADAAAD',
  ];

  /* Heart for the cushion front, 25 x 31, set into a 45-stitch panel. */
  const HEART = [
    'AAAAABBBBAAAAAAABBBBAAAAA',
    'AAABBBBBBBBAAABBBBBBBBAAA',
    'AABBBBBBBBBBABBBBBBBBBBAA',
    'AABBBBBBBBBBBBBBBBBBBBBAA',
    'ABBBBBBBBBBBBBBBBBBBBBBBA',
    'ABBBBBBBBBBBBBBBBBBBBBBBA',
    'ABBBBBBBBBBBBBBBBBBBBBBBA',
    'BBBBBBBBBBBBBBBBBBBBBBBBB',
    'BBBBBBBBBBBBBBBBBBBBBBBBB',
    'BBBBBBBBBBBBBBBBBBBBBBBBB',
    'BBBBBBBBBBBBBBBBBBBBBBBBB',
    'BBBBBBBBBBBBBBBBBBBBBBBBB',
    'BBBBBBBBBBBBBBBBBBBBBBBBB',
    'ABBBBBBBBBBBBBBBBBBBBBBBA',
    'ABBBBBBBBBBBBBBBBBBBBBBBA',
    'ABBBBBBBBBBBBBBBBBBBBBBBA',
    'ABBBBBBBBBBBBBBBBBBBBBBBA',
    'AABBBBBBBBBBBBBBBBBBBBBAA',
    'AABBBBBBBBBBBBBBBBBBBBBAA',
    'AAABBBBBBBBBBBBBBBBBBBAAA',
    'AAABBBBBBBBBBBBBBBBBBBAAA',
    'AAAABBBBBBBBBBBBBBBBBAAAA',
    'AAAABBBBBBBBBBBBBBBBBAAAA',
    'AAAAABBBBBBBBBBBBBBBAAAAA',
    'AAAAAABBBBBBBBBBBBBAAAAAA',
    'AAAAAAABBBBBBBBBBBAAAAAAA',
    'AAAAAAAABBBBBBBBBAAAAAAAA',
    'AAAAAAAAABBBBBBBAAAAAAAAA',
    'AAAAAAAAAABBBBBAAAAAAAAAA',
    'AAAAAAAAAAABBBAAAAAAAAAAA',
    'AAAAAAAAAAAABAAAAAAAAAAAA',
  ].map((r) => 'A'.repeat(10) + r + 'A'.repeat(10));

  /**
   * Beach ball: eight colour wedges whose width follows a sine, so the tube
   * opens and closes into a sphere. A wedge grows by kfb and shrinks by k2tog.
   */
  function ballRounds(rounds, widest) {
    const yarns = 'ABACADAE'.split('');
    const out = [];
    let w = 1, plainFrom = 0;
    const plain = (to) => {
      if (!plainFrom) return;
      const label = plainFrom === to ? `Round ${to}` : `Rounds ${plainFrom}-${to}`;
      out.push(`${label}: ${yarns.map((y) => `k${w} ${y}`).join(', ')}.`);
      plainFrom = 0;
    };
    for (let i = 1; i <= rounds; i++) {
      const target = Math.max(1, Math.round(widest * Math.sin(Math.PI * (i + 0.5) / (rounds + 1))));
      const grow = Math.sign(target - w);
      if (!grow) { plainFrom = plainFrom || i; continue; }
      plain(i - 1);
      const shape = grow > 0 ? 'kfb' : 'k2tog', before = grow > 0 ? w - 1 : w - 2;
      const wedge = yarns.map((y) => (before > 0 ? `k${before} ${y}, ` : '') + `${shape} ${y}`);
      w += grow;
      out.push(`Round ${i}: ${wedge.join(', ')}. (${8 * w} sts)`);
    }
    plain(rounds);
    return out.join('\n');
  }

  /** Chevron stripes: one letter per right side row, the plain wrong side row follows in the same yarn. */
  function chevronRows(stripes) {
    return stripes.split('').map((y, i) => {
      const colour = y === stripes[i - 1] ? '' : `With ${y}, `;
      const back = i === stripes.length - 1 ? 'Knit.' : 'k2, p to last 2 sts, k2.';
      return `Row ${2 * i + 1} (RS): ${colour}k2, *k1, M1L, k5, s2kp, k5, M1R; rep from * to last 3 sts, k3.\n`
        + `Row ${2 * i + 2} (WS): ${back}`;
    }).join('\n');
  }

  /* -------------------------------------------------------------- patterns */

  const library = [];
  const add = (id, name, tags, blurb, text) => library.push({ id, name, blurb, tags, text: text.trim() + '\n' });

  add('nordlys-hat', 'Nordlys rose hat', ['hat', 'colour', 'round'],
    'A stranded hat with a band of eight-petalled roses and fine lines of cream that spiral into the crown.', `
title: Nordlys rose hat
gauge: 22 sts 28 rows
needles: 4 mm circular
yarn A: #1d3b5c Midnight fjord
yarn B: #f5ead6 Undyed fleece
yarn C: #b8364a Lingonberry
yarn D: #dca13f Lamplight
notes: Adult medium, about 45 cm around and 21 cm deep. Carry the resting yarn loosely across the back.

piece: Hat
Cast on 100 sts with C. Join in the round.
Round 1: *k2, p2; rep from * to end.
Rounds 2-12: With A, *k2, p2; rep from * to end.
Rounds 13-14: Knit.
${chartRounds(15, CROSSES)}
Round 18: With A, knit.
${chartRounds(19, DOTS)}
Round 20: With A, knit.
${chartRounds(21, ROSE)}
Round 36: With A, knit.
${chartRounds(37, DOTS)}
Round 38: With A, knit.
${chartRounds(39, CROSSES)}
Round 42: With A, knit.

# Crown: ten wedges, one stitch lost in each
${crown(43, 10, 1, 4,
    (w) => (w > 2 ? `*k${w - 2} A, k2tog B; rep from * to end. (${10 * (w - 1)} sts)` : 'With A, k2tog to end. (10 sts)'),
    (w) => `*k${w - 1} A, k1 B; rep from * to end.`)}
Break yarn and draw through remaining sts.
`);

  add('toadstool', 'Fly agaric toadstool', ['toy', 'shape', 'round', 'colour'],
    'A plump toadstool worked in one piece from the foot up, with a frilled underside and white spots.', `
title: Fly agaric toadstool
gauge: 22 sts 30 rows
needles: 3.5 mm double-pointed
yarn A: #f4ecdc Birch bark
yarn B: #c62f2b Fly agaric
notes: About 12 cm tall. Stuff the stem firmly and the cap lightly before closing the top.

piece: Toadstool
# Foot
Cast on 8 sts with A. Join in the round.
Round 1: *kfb; rep from * to end. (16 sts)
Round 2: Knit.
Round 3: *k1, kfb; rep from * to end. (24 sts)
Round 4: Knit.
Round 5: *k2, kfb; rep from * to end. (32 sts)
Round 6: Purl.

# Stem
Rounds 7-12: Knit.
Round 13: *k6, k2tog; rep from * to end. (28 sts)
Rounds 14-18: Knit.
Round 19: *k5, k2tog; rep from * to end. (24 sts)
Rounds 20-26: Knit.

# Gills
Round 27: *k1, kfb; rep from * to end. (36 sts)
Round 28: *k1, p1; rep from * to end.
Round 29: *k2, kfb; rep from * to end. (48 sts)
Round 30: *k1, p1; rep from * to end.
Round 31: *k3, kfb; rep from * to end. (60 sts)
Round 32: *k1, p1; rep from * to end.
Round 33: *k4, kfb; rep from * to end. (72 sts)
Round 34: Purl.

# Cap
Rounds 35-37: With B, knit.
Round 38: *k4 B, k2 A, k3 B; rep from * to end.
Rounds 39-40: *k3 B, k4 A, k2 B; rep from * to end.
Round 41: *k4 B, k2 A, k3 B; rep from * to end.
Rounds 42-43: With B, knit.
Round 44: *k7, k2tog; rep from * to end. (64 sts)
Round 45: Knit.
Round 46: *k6, k2tog; rep from * to end. (56 sts)
Rounds 47-48: *k5 B, k2 A; rep from * to end.
Round 49: With B, *k5, k2tog; rep from * to end. (48 sts)
Round 50: Knit.
Round 51: *k4, k2tog; rep from * to end. (40 sts)
Round 52: *k2 B, k2 A, k1 B; rep from * to end.
Round 53: With B, *k3, k2tog; rep from * to end. (32 sts)
Round 54: *k2, k2tog; rep from * to end. (24 sts)
Round 55: *k1, k2tog; rep from * to end. (16 sts)
Round 56: *k2tog; rep from * to end. (8 sts)
Break yarn and draw through remaining sts.
`);

  add('little-robin-jumper', 'Little Robin jumper', ['garment', 'round', 'shape', 'colour'],
    'A baby jumper in one seamless piece from the neck down, with raglan shoulders and striped cuffs.', `
title: Little Robin raglan jumper
gauge: 22 sts 30 rows
needles: 4 mm circular and double-pointed
yarn A: #7fa7a3 Duck egg
yarn B: #c8553d Robin breast
yarn C: #f3e6cf Cream
notes: To fit 0 to 3 months, chest 46 cm. Both sleeves are knitted out from the underarm.

piece: Jumper
# Neckband
Cast on 64 sts with B. Join in the round.
Rounds 1-4: *k1, p1; rep from * to end.

# Yoke: two increases at each of four raglan lines
Round 5: With A, k23, pm, k9, pm, k23, pm, k9, pm.
Round 6: *k1, M1L, k to marker, M1R, sm; rep from * 3 more times. (72 sts)
Round 7: Knit.
Repeat rounds 6-7 11 more times. (160 sts)

# Divide for body and sleeves
Round 30: k47, rm, place next 33 sts on holder SleeveOne, rm, cast on 4 sts, k47, rm, place next 33 sts on holder SleeveTwo, rm, cast on 4 sts. (102 sts)

# Body
Knit 24 rounds.
With C, knit 2 rounds.
With B, knit 2 rounds.
With C, knit 2 rounds.
With A, knit 2 rounds.
Work 6 rounds in k1, p1 rib.
Bind off all sts.

# First sleeve
Return 33 sts from holder SleeveOne to needle.
Join in the round.
Round 1: With A, k33, pick up and knit 5 sts along underarm. (38 sts)
Rounds 2-5: Knit.
Round 6: k1, ssk, k to last 3 sts, k2tog, k1. (36 sts)
Repeat rounds 2-6 3 more times. (30 sts)
With C, knit 2 rounds.
With B, knit 2 rounds.
With C, knit 2 rounds.
With A, knit 1 round.
Work 5 rounds in k1, p1 rib.
Bind off all sts.

# Second sleeve
Return 33 sts from holder SleeveTwo to needle.
Join in the round.
Round 1: With A, k33, pick up and knit 5 sts along underarm. (38 sts)
Rounds 2-5: Knit.
Round 6: k1, ssk, k to last 3 sts, k2tog, k1. (36 sts)
Repeat rounds 2-6 3 more times. (30 sts)
With C, knit 2 rounds.
With B, knit 2 rounds.
With C, knit 2 rounds.
With A, knit 1 round.
Work 5 rounds in k1, p1 rib.
Bind off all sts.
`);

  add('harbour-sock', 'Harbour sock', ['sock', 'round', 'shape', 'garment'],
    'A classic cuff-down sock with a slip-stitch heel flap, a gusset and a grafted toe.', `
title: Harbour sock
gauge: 28 sts 38 rows
needles: 2.5 mm double-pointed
yarn A: #2f6f73 Harbour teal
yarn B: #e8a24a Buoy orange
notes: Woman's small, about 20 cm around the foot. Make two. The first 28 stitches of the round are the instep.

piece: Sock
# Cuff and leg
Cast on 56 sts with B. Join in the round.
Rounds 1-3: *k2, p2; rep from * to end.
Rounds 4-14: With A, *k2, p2; rep from * to end.
Rounds 15-48: Knit.

# Heel flap, back and forth on 28 sts
Place next 28 sts on holder Instep.
Row 1 (RS): With B, *sl1, k1; rep from * to end.
Row 2 (WS): sl1, p to end.
Repeat rows 1-2 13 more times.

# Turn the heel
Row 1 (RS): k15, ssk, k1, turn.
Row 2 (WS): sl1, p3, p2tog, p1, turn.
Row 3: sl1, k4, ssk, k1, turn.
Row 4: sl1, p5, p2tog, p1, turn.
Row 5: sl1, k6, ssk, k1, turn.
Row 6: sl1, p7, p2tog, p1, turn.
Row 7: sl1, k8, ssk, k1, turn.
Row 8: sl1, p9, p2tog, p1, turn.
Row 9: sl1, k10, ssk, k1, turn.
Row 10: sl1, p11, p2tog, p1, turn.
Row 11: sl1, k12, ssk, k1, turn.
Row 12: sl1, p13, p2tog, p1. (16 sts)

# Gusset
Row 13 (RS): With A, k16, pick up and knit 14 sts along left edge.
Return 28 sts from holder Instep to needle.
Join in the round.
Round 1: k28, pm, pick up and knit 14 sts along right edge, k30. (72 sts)
Round 2: k28, sm, k1, ssk, k to last 3 sts, k2tog, k1. (70 sts)
Round 3: Knit.
Repeat rounds 2-3 7 more times. (56 sts)

# Foot
Knit 34 rounds.

# Toe
Round 1: With B, k1, ssk, k to 3 sts before marker, k2tog, k1, sm, k1, ssk, k to last 3 sts, k2tog, k1. (52 sts)
Round 2: Knit.
Repeat rounds 1-2 5 more times. (32 sts)
Repeat round 1 4 more times. (16 sts)
Graft remaining sts.
`);

  add('piecework-jumper', 'Piecework jumper', ['garment', 'flat', 'shape', 'colour'],
    'A classic child\'s jumper in four flat pieces, with set-in sleeves, chest stripes and a ribbed neckband.', `
title: Piecework jumper
gauge: 22 sts 30 rows
needles: 4 mm
yarn A: #e3d3b4 Oatmeal
yarn B: #41665c Pine
yarn C: #c8663f Rust
notes: To fit about 1 to 2 years, chest 58 cm. Back, front and two sleeves are knitted flat and sewn together.

piece: Back
Cast on 64 sts with B.
Work 8 rows in k1, p1 rib.
With A, work 34 rows in stockinette.
With C, work 2 rows in stockinette.
With A, work 2 rows in stockinette.
With B, work 2 rows in stockinette.
With A, work 2 rows in stockinette.
With C, work 2 rows in stockinette.
With A, work 4 rows in stockinette.
# Armholes
Row 57 (RS): bind off 4 sts, k to end.
Row 58: bind off 4 sts, p to end. (56 sts)
Row 59: k1, ssk, k to last 3 sts, k2tog, k1.
Row 60: Purl.
Repeat rows 59-60 2 more times. (50 sts)
Work 28 rows in stockinette.
# Shoulders, in two steps
Row 93: bind off 7 sts, k to end.
Row 94: bind off 7 sts, p to end.
Row 95: bind off 7 sts, k to end.
Row 96: bind off 7 sts, p to end. (22 sts)
Bind off all sts.

piece: Front
Cast on 64 sts with B.
Work 8 rows in k1, p1 rib.
With A, work 34 rows in stockinette.
With C, work 2 rows in stockinette.
With A, work 2 rows in stockinette.
With B, work 2 rows in stockinette.
With A, work 2 rows in stockinette.
With C, work 2 rows in stockinette.
With A, work 4 rows in stockinette.
# Armholes
Row 57 (RS): bind off 4 sts, k to end.
Row 58: bind off 4 sts, p to end. (56 sts)
Row 59: k1, ssk, k to last 3 sts, k2tog, k1.
Row 60: Purl.
Repeat rows 59-60 2 more times. (50 sts)
Work 14 rows in stockinette.
# Neck: first one half, then the other
Row 79 (RS): k20, place next 30 sts on holder Right.
Row 80: p2tog, p to end.
Row 81: k to last 2 sts, k2tog.
Repeat rows 80-81 2 more times. (14 sts)
Work 7 rows in stockinette.
Row 93 (RS): bind off 7 sts, k to end.
Row 94: Purl.
Bind off all sts.
Return 30 sts from holder Right to needle.
Row 79 (RS): bind off 10 sts, k to end. (20 sts)
Row 80: p to last 2 sts, p2tog.
Row 81: ssk, k to end.
Repeat rows 80-81 2 more times. (14 sts)
Work 8 rows in stockinette.
Row 94 (WS): bind off 7 sts, p to end.
Row 95: Knit.
Bind off all sts.

piece: Sleeve (make 2)
Cast on 38 sts with B.
Work 8 rows in k1, p1 rib.
With A, work 4 rows in stockinette.
Row 13 (RS): k1, m1, k to last st, m1, k1.
Row 14: Purl.
Row 15: Knit.
Row 16: Purl.
Row 17: Knit.
Row 18: Purl.
Repeat rows 13-18 3 more times. (46 sts)
Work 2 rows in stockinette.
With C, work 2 rows in stockinette.
With A, work 2 rows in stockinette.
With B, work 2 rows in stockinette.
With A, work 2 rows in stockinette.
With C, work 2 rows in stockinette.
With A, work 4 rows in stockinette.
# Sleeve cap
Row 53 (RS): bind off 4 sts, k to end.
Row 54: bind off 4 sts, p to end. (38 sts)
Row 55: k1, ssk, k to last 3 sts, k2tog, k1.
Row 56: Purl.
Repeat rows 55-56 10 more times. (16 sts)
Row 77: bind off 3 sts, k to end.
Row 78: bind off 3 sts, p to end. (10 sts)
Bind off all sts.

piece: Neckband
With B, pick up and knit 42 sts from Front.neck, 22 sts from Back.neck. Join in the round.
Work 6 rounds in k1, p1 rib.
Bind off all sts.

seam: shoulders of Front to Back
seam: Sleeve into armhole of Front and Back
seam: sides of Front to Back
seam: Sleeve sides
`);

  add('skerry-scarf', 'Skerry cable scarf', ['cable', 'flat', 'garment'],
    'An Aran scarf with a horseshoe cable between two ropes that twist in opposite directions.', `
title: Skerry cable scarf
gauge: 22 sts 28 rows
needles: 4.5 mm, cable needle
yarn A: #d9c7a3 Oatmeal tweed
notes: Repeat the eight cable rows for as long as you have yarn. The garter borders stop the edges curling.

piece: Scarf
Cast on 40 sts with A.
Rows 1-4: Knit.
Row 5 (RS): k4, p2, k6, p2, k12, p2, k6, p2, k4.
Row 6 (WS): k6, p6, k2, p12, k2, p6, k6.
Row 7: k4, p2, C6F, p2, C6B, C6F, p2, C6B, p2, k4.
Row 8: k6, p6, k2, p12, k2, p6, k6.
Row 9: k4, p2, k6, p2, k12, p2, k6, p2, k4.
Row 10: k6, p6, k2, p12, k2, p6, k6.
Row 11: k4, p2, k6, p2, k12, p2, k6, p2, k4.
Row 12: k6, p6, k2, p12, k2, p6, k6.
Repeat rows 5-12 13 more times.
Knit 4 rows.
Bind off all sts.
`);

  add('peerie-cowl', 'Peerie band cowl', ['colour', 'round', 'garment'],
    'Bands of small Shetland-style motifs in five heathery colours, stacked into a snug cowl.', `
title: Peerie band cowl
gauge: 24 sts 28 rows
needles: 3.75 mm circular
yarn A: #efe3cb Sheepfold
yarn B: #6b4a78 Heather
yarn C: #55733f Moss
yarn D: #b8482f Rowan
yarn E: #8fb4c4 Rainwashed sky
notes: 50 cm around. No round uses more than two colours.

piece: Cowl
Cast on 120 sts with B. Join in the round.
Round 1: Purl.
Round 2: Knit.
Round 3: Purl.
Rounds 4-5: With A, knit.
${chartRounds(6, COWL_CROSS)}
Rounds 9-10: With A, knit.
${chartRounds(11, COWL_WAVE)}
Rounds 16-17: With A, knit.
${chartRounds(18, COWL_OXO)}
Rounds 25-26: With A, knit.
${chartRounds(27, COWL_WAVE.slice().reverse())}
Rounds 32-33: With A, knit.
${chartRounds(34, COWL_CROSS)}
Rounds 37-38: With A, knit.
Round 39: With B, knit.
Round 40: Purl.
Round 41: Knit.
Round 42: Purl.
Bind off all sts.
`);

  add('spiral-beanie', 'Spiral crown beanie', ['hat', 'round', 'beginner'],
    'A deep ribbed beanie whose crown decreases line up and swirl to the top.', `
title: Spiral crown beanie
gauge: 20 sts 28 rows
needles: 4.5 mm circular
yarn A: #c9772c Burnt sugar
notes: Adult medium. The rib pulls in a good deal, so it looks small on the needles.

piece: Hat
Cast on 88 sts with A. Join in the round.
Rounds 1-30: *k2, p2; rep from * to end.
Rounds 31-32: Knit.

# Crown: eight wedges
${crown(33, 11, 1, 4,
    (w) => (w > 2 ? `*k${w - 2}, k2tog; rep from * to end. (${8 * (w - 1)} sts)` : '*k2tog; rep from * to end. (8 sts)'),
    () => 'Knit.')}
Break yarn and draw through remaining sts.
`);

  add('beech-leaf-scarf', 'Falling beech scarf', ['lace', 'flat', 'garment'],
    'Lace leaves that drift down a light scarf, shaped by yarn overs and double decreases.', `
title: Falling beech scarf
gauge: 20 sts 28 rows
needles: 4.5 mm
yarn A: #b9592b Copper beech
notes: Block it firmly so that the yarn overs open. Every wrong side row is purled between garter edges.

piece: Scarf
Cast on 47 sts with A.
Knit 4 rows.
Row 1 (RS): k4, *yo, k3, sk2p, k3, yo, k1; rep from * to last 3 sts, k3.
Row 2 (WS): k3, p to last 3 sts, k3.
Row 3: k4, *k1, yo, k2, sk2p, k2, yo, k2; rep from * to last 3 sts, k3.
Row 4: k3, p to last 3 sts, k3.
Row 5: k4, *k2, yo, k1, sk2p, k1, yo, k3; rep from * to last 3 sts, k3.
Row 6: k3, p to last 3 sts, k3.
Row 7: k4, *k3, yo, sk2p, yo, k4; rep from * to last 3 sts, k3.
Row 8: k3, p to last 3 sts, k3.
Row 9: k3, k2tog, *k3, yo, k1, yo, k3, sk2p; rep from * to last 12 sts, k3, yo, k1, yo, k3, ssk, k3.
Row 10: k3, p to last 3 sts, k3.
Row 11: k3, k2tog, *k2, yo, k3, yo, k2, sk2p; rep from * to last 12 sts, k2, yo, k3, yo, k2, ssk, k3.
Row 12: k3, p to last 3 sts, k3.
Row 13: k3, k2tog, *k1, yo, k5, yo, k1, sk2p; rep from * to last 12 sts, k1, yo, k5, yo, k1, ssk, k3.
Row 14: k3, p to last 3 sts, k3.
Row 15: k3, k2tog, *yo, k7, yo, sk2p; rep from * to last 12 sts, yo, k7, yo, ssk, k3.
Row 16: k3, p to last 3 sts, k3. (47 sts)
Repeat rows 1-16 5 more times.
Knit 4 rows.
Bind off all sts.
`);

  add('tern-shawl', 'Arctic tern shawl', ['lace', 'flat', 'shape', 'garment'],
    'A triangular shawl that grows from the middle of the neck, with four new stitches on every right side row.', `
title: Arctic tern shawl
gauge: 18 sts 26 rows
needles: 5 mm circular
yarn A: #5b7690 Slate sea
yarn B: #e9e4da Tern white
yarn C: #c4452f Red bill
notes: Begins with a garter tab, so the top edge runs on without a break. Block it to open the eyelet lines.

piece: Shawl
# Garter tab
Cast on 3 sts with A.
Knit 7 rows.
Row 8 (WS): k3, pick up and knit 3 sts along left edge, pick up and knit 3 sts along bottom. (9 sts)

# Set up the spine
Row 9 (RS): k3, yo, k1, yo, pm, k1, yo, k1, yo, k3. (13 sts)
Row 10 (WS): k3, p to last 3 sts, k3.

# Body
Row 11 (RS): k3, yo, k to marker, yo, sm, k1, yo, k to last 3 sts, yo, k3. (17 sts)
Row 12 (WS): k3, p to last 3 sts, k3.
Repeat rows 11-12 14 more times. (73 sts)

# Eyelet band
Row 41: With B, k3, yo, k to marker, yo, sm, k1, yo, k to last 3 sts, yo, k3. (77 sts)
Row 42: Knit.
Row 43: k3, yo, k1, *yo, k2tog; rep from * to marker, yo, sm, k1, yo, *k2tog, yo; rep from * to last 4 sts, k1, yo, k3. (81 sts)
Row 44: Knit.
Row 45: With A, k3, yo, k to marker, yo, sm, k1, yo, k to last 3 sts, yo, k3. (85 sts)
Row 46: k3, p to last 3 sts, k3.
Repeat rows 45-46 11 more times. (129 sts)

# Border
Row 69: With B, k3, yo, k to marker, yo, sm, k1, yo, k to last 3 sts, yo, k3. (133 sts)
Row 70: Knit.
Repeat rows 69-70 2 more times. (141 sts)
Row 75: With C, k3, yo, k to marker, yo, sm, k1, yo, k to last 3 sts, yo, k3. (145 sts)
Row 76: Knit.
Bind off all sts.
`);

  add('woodsmoke-mitt', 'Woodsmoke mitt', ['cable', 'round', 'shape', 'garment'],
    'A fingerless mitt with two rope cables on the back of the hand and a proper thumb gusset.', `
title: Woodsmoke fingerless mitt
gauge: 24 sts 32 rows
needles: 3.5 mm double-pointed
yarn A: #6d6a75 Woodsmoke
notes: Woman's medium, right hand. For the left hand work the palm stitches first.

piece: Mitt
Cast on 44 sts with A. Join in the round.
Rounds 1-14: *k2, p2; rep from * to end.

# Cables settle in: 22 sts for the back of the hand, 22 for the palm
Rounds 15-17: k2, p2, k6, p2, k6, p2, k2, k22.
Round 18: k2, p2, C6B, p2, C6F, p2, k24.
Rounds 19-23: k2, p2, k6, p2, k6, p2, k24.
Round 24: k2, p2, C6B, p2, C6F, p2, k2, pm, k1, pm, k21.

# Thumb gusset
Round 25: k2, p2, k6, p2, k6, p2, k2, sm, M1L, k to marker, M1R, sm, k21. (46 sts)
Rounds 26-27: k2, p2, k6, p2, k6, p2, k to end.
Round 28: k2, p2, k6, p2, k6, p2, k2, sm, M1L, k to marker, M1R, sm, k21. (48 sts)
Round 29: k2, p2, k6, p2, k6, p2, k to end.
Round 30: k2, p2, C6B, p2, C6F, p2, k to end.
Repeat rounds 25-30 2 more times. (56 sts)

# Hand: rest the 13 thumb stitches
Round 43: k2, p2, k6, p2, k6, p2, k2, rm, place next 13 sts on holder Thumb, rm, cast on 1 st, k21. (44 sts)
Rounds 44-47: k2, p2, k6, p2, k6, p2, k24.
Round 48: k2, p2, C6B, p2, C6F, p2, k24.
Rounds 49-53: k2, p2, k6, p2, k6, p2, k24.
Round 54: k2, p2, C6B, p2, C6F, p2, k24.
Round 55: k2, p2, k6, p2, k6, p2, k24.
Rounds 56-61: *k2, p2; rep from * to end.
Bind off all sts in pattern.

# Thumb
Return 13 sts from holder Thumb to needle.
Join in the round.
Round 1: k13, pick up and knit 3 sts along bottom. (16 sts)
Rounds 2-6: Knit.
Rounds 7-9: *k2, p2; rep from * to end.
Bind off all sts in pattern.
`);

  add('tidepool-cowl', 'Tidepool brioche cowl', ['colour', 'round', 'garment'],
    'Deep two-colour brioche rib, plush on both faces, with one colour rising and the other sinking.', `
title: Tidepool brioche cowl
gauge: 14 sts 36 rows
needles: 5 mm circular
yarn A: #1f6f78 Deep water
yarn B: #f2c14e Sea squirt
notes: Each stitch is worked only every second round, so fifty rounds make about twenty-five visible rows.

piece: Cowl
Cast on 72 sts with A. Join in the round.
Round 1: *k1, p1; rep from * to end.
Round 2: *k1, sl1yo; rep from * to end.
Round 3: With B, *sl1yo, brp; rep from * to end.
Round 4: With A, *brk, sl1yo; rep from * to end.
Repeat rounds 3-4 23 more times.
Round 51: With B, *sl1yo, brp; rep from * to end.
Round 52: With A, *brk, p1; rep from * to end.
Bind off all sts in pattern.
`);

  add('seaside-chevron', 'Seaside chevron blanket', ['colour', 'flat', 'beginner'],
    'A small pram blanket where paired increases and double decreases bend the stripes into waves.', `
title: Seaside chevron blanket
gauge: 20 sts 28 rows
needles: 4.5 mm
yarn A: #274b63 Deep sea
yarn B: #7fb3b5 Shallows
yarn C: #f1e4c8 Sand
yarn D: #e07a5f Coral
notes: A doll or pram size. Cast on another 14 sts for each extra wave.

piece: Blanket
Cast on 61 sts with A.
Knit 4 rows.
${chevronRows('AAABBBCCD')}
Repeat rows 1-18 3 more times.
With A, knit 4 rows.
Bind off all sts.
`);

  add('plaited-headband', 'Plaited headband', ['cable', 'flat', 'garment'],
    'A five-strand plait that weaves over and under, sewn into a ring.', `
title: Plaited headband
gauge: 24 sts 30 rows
needles: 4 mm, cable needle
yarn A: #8c3b57 Mulberry
notes: The plait pulls in, so 25 stitches make a band about 8 cm wide. 45 cm long before sewing.

piece: Headband
Cast on 25 sts with A.
Row 1 (RS): k3, p2, k15, p2, k3.
Row 2 (WS): k5, p15, k5.
Row 3: k3, p2, C6F, C6F, k3, p2, k3.
Row 4: k5, p15, k5.
Row 5: k3, p2, k15, p2, k3.
Row 6: k5, p15, k5.
Row 7: k3, p2, k3, C6B, C6B, p2, k3.
Row 8: k5, p15, k5.
Repeat rows 1-8 16 more times.
Bind off all sts.

seam: Headband.top to Headband.bottom
`);

  add('old-shale-scarf', 'Old shale scarf', ['lace', 'colour', 'flat', 'beginner'],
    'The easiest lace there is: one row of yarn overs in every four sets the whole scarf rippling.', `
title: Old shale scarf
gauge: 20 sts 28 rows
needles: 5 mm
yarn A: #35506b Dusk
yarn B: #6f8fa6 Mist
yarn C: #c9a9b8 Shell
yarn D: #f0dcc8 First light
notes: The old Shetland feather and fan repeat over 18 stitches, with a three-stitch garter edge.

piece: Scarf
Cast on 60 sts with A.
Knit 2 rows.
Row 1 (RS): Knit.
Row 2 (WS): k3, p to last 3 sts, k3.
Row 3: k3, *(k2tog) x 3, (yo, k1) x 6, (k2tog) x 3; rep from * to last 3 sts, k3.
Row 4: Knit.
Repeat rows 1-4 5 more times. (60 sts)
With B, repeat rows 1-4 6 times.
With C, repeat rows 1-4 6 times.
With D, repeat rows 1-4 6 times.
Knit 1 row.
Bind off all sts.
`);

  add('sweetheart-cushion', 'Sweetheart cushion', ['colour', 'flat', 'shape', 'beginner'],
    'Two squares, one with a big heart, seamed on all four sides into a small cushion.', `
title: Sweetheart cushion
gauge: 22 sts 30 rows
needles: 4 mm
yarn A: #ecd9c6 Biscuit
yarn B: #b5293f Rosehip
notes: 20 cm square. Use a separate ball for the heart and twist the yarns where the colours meet.

piece: Front
Cast on 45 sts with A.
Work 14 rows in stockinette.
${chartRows(15, HEART)}
Row 46 (WS): With A, purl.
Row 47 (RS): Knit.
Row 48 (WS): Purl.
Work 12 rows in stockinette.
Bind off all sts.

piece: Back
Cast on 45 sts with B.
Work 60 rows in stockinette.
Bind off all sts.

seam: Front.bottom to Back.bottom
seam: Front.left to Back.right
seam: Front.right to Back.left
seam: Front.top to Back.top
`);

  add('beach-ball', 'Pier beach ball', ['toy', 'shape', 'round', 'colour'],
    'A knitted ball in bright wedges; the stitch counts follow the curve of a sphere.', `
title: Pier beach ball
gauge: 22 sts 30 rows
needles: 3.5 mm double-pointed
yarn A: #f7f1e3 Whitewash
yarn B: #d8432f Lifebuoy
yarn C: #f0b429 Ice cream
yarn D: #2f7fb5 Pier blue
yarn E: #3f9e6b Seagrass
notes: About 9 cm across. Stuff it before the last few rounds. Use a separate length of yarn for every wedge.

piece: Ball
Cast on 8 sts with A. Join in the round.
${ballRounds(43, 8)}
Break yarn and draw through remaining sts.
`);

  add('duckling-sock', 'Duckling baby sock', ['sock', 'round', 'shape'],
    'A tiny sock with a short-row heel: the cup forms from turning early, with nothing to pick up.', `
title: Duckling baby sock
gauge: 28 sts 36 rows
needles: 2.75 mm double-pointed
yarn A: #f2c84b Duckling
yarn B: #fdf6e6 Down
notes: Fits about 3 to 6 months. When you knit a wrapped stitch on the second half of the heel, knit its wrap with it.

piece: Sock
Cast on 40 sts with B. Join in the round.
Rounds 1-10: *k1, p1; rep from * to end.
Rounds 11-20: With A, knit.

# Short-row heel over the first 20 sts
Row 1 (RS): With B, k19, w&t.
Row 2 (WS): p18, w&t.
Row 3: k17, w&t.
Row 4: p16, w&t.
Row 5: k15, w&t.
Row 6: p14, w&t.
Row 7: k13, w&t.
Row 8: p12, w&t.
Row 9: k11, w&t.
Row 10: p10, w&t.
Row 11: k9, w&t.
Row 12: p8, w&t.
Row 13: k7, w&t.
Row 14: p6, w&t.
Row 15: k7, w&t.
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
Row 27 (RS): With A, k to end.

# Foot
Rounds 28-47: Knit.

# Toe
Round 48: With B, *k1, ssk, k14, k2tog, k1; rep from * to end. (36 sts)
Round 49: Knit.
Round 50: *k1, ssk, k12, k2tog, k1; rep from * to end. (32 sts)
Round 51: Knit.
Round 52: *k1, ssk, k10, k2tog, k1; rep from * to end. (28 sts)
Round 53: Knit.
Round 54: *k1, ssk, k8, k2tog, k1; rep from * to end. (24 sts)
Round 55: *k1, ssk, k6, k2tog, k1; rep from * to end. (20 sts)
Round 56: *k1, ssk, k4, k2tog, k1; rep from * to end. (16 sts)
Graft remaining sts.
`);

  add('corner-dishcloth', 'Corner-to-corner dishcloth', ['flat', 'beginner', 'shape'],
    'The garter stitch cloth everyone starts with: grow from one corner, shrink to the other, eyelets all round.', `
title: Corner-to-corner dishcloth
gauge: 18 sts 34 rows
needles: 4.5 mm
yarn A: #5f9ea0 Washday blue
notes: Good first project. Cotton washes best.

piece: Cloth
Cast on 4 sts with A.
Row 1: Knit.
Row 2: k2, yo, k to end. (5 sts)
Repeat row 2 39 more times. (44 sts)
Row 42: Knit.
Row 43: k1, k2tog, yo, k2tog, k to end. (43 sts)
Repeat row 43 until 4 sts remain.
Bind off all sts.
`);

  add('bramble-square', 'Bramble bobble square', ['flat', 'cable'],
    'A trivet covered in fat bobbles, each one five stitches knitted into a single loop.', `
title: Bramble bobble square
gauge: 20 sts 28 rows
needles: 4.5 mm
yarn A: #6a2c50 Bramble
notes: Push each bobble through to the right side as you go.

piece: Square
Cast on 35 sts with A.
Knit 4 rows.
Row 1 (RS): Knit.
Row 2 (WS): k3, p to last 3 sts, k3.
Row 3: k5, *mb, k5; rep from * to end.
Row 4: k3, p to last 3 sts, k3.
Row 5: Knit.
Row 6: k3, p to last 3 sts, k3.
Row 7: k8, *mb, k5; rep from * to last 9 sts, mb, k8.
Row 8: k3, p to last 3 sts, k3.
Repeat rows 1-8 4 more times.
Knit 5 rows.
Bind off all sts.
`);

  add('stitch-sampler', 'Stitch sampler', ['flat', 'cable', 'lace', 'beginner'],
    'Nine classic fabrics on one strip, so you can see how each one pulls, ripples or lies flat.', `
title: Stitch sampler
gauge: 20 sts 28 rows
needles: 4.5 mm, cable needle
yarn A: #4f7a5b Sage
yarn B: #f0e2c4 Straw
notes: From the bottom: garter, stockinette, single rib, basketweave, seed stitch, eyelets, cables, two-colour slip stitch and bobbles.

piece: Sampler
Cast on 36 sts with A.
# Garter
Knit 8 rows.
# Stockinette
Row 9 (RS): Knit.
Row 10 (WS): k3, p to last 3 sts, k3.
Repeat rows 9-10 3 more times.
Knit 2 rows.
# Single rib
Row 19: k3, *k1, p1; rep from * to last 3 sts, k3.
Repeat row 19 7 more times.
Knit 2 rows.
# Basketweave
Row 29: k3, *k5, p5; rep from * to last 3 sts, k3.
Repeat row 29 5 more times.
Row 35: k3, *p5, k5; rep from * to last 3 sts, k3.
Repeat row 35 5 more times.
Knit 2 rows.
# Seed stitch
Row 43 (RS): k3, *k1, p1; rep from * to last 3 sts, k3.
Row 44 (WS): k3, *p1, k1; rep from * to last 3 sts, k3.
Repeat rows 43-44 3 more times.
Knit 2 rows.
# Eyelets
Row 53 (RS): Knit.
Row 54 (WS): k3, p to last 3 sts, k3.
Row 55: k3, *k1, yo, k2tog; rep from * to last 3 sts, k3.
Row 56: k3, p to last 3 sts, k3.
Row 57: Knit.
Row 58: k3, p to last 3 sts, k3.
Row 59: k3, *yo, k2tog, k1; rep from * to last 3 sts, k3.
Row 60: k3, p to last 3 sts, k3.
Knit 2 rows.
# Cables
Row 63 (RS): k3, p3, *k6, p3; rep from * to last 3 sts, k3.
Row 64 (WS): k3, k3, *p6, k3; rep from * to last 3 sts, k3.
Row 65: k3, p3, C6F, p3, C6B, p3, C6F, p3, k3.
Row 66: k3, k3, *p6, k3; rep from * to last 3 sts, k3.
Row 67: k3, p3, *k6, p3; rep from * to last 3 sts, k3.
Row 68: k3, k3, *p6, k3; rep from * to last 3 sts, k3.
Repeat rows 63-68 1 more time.
Knit 2 rows.
# Two-colour slip stitch
Row 77 (RS): With B, k3, *sl1 wyib, k1; rep from * to last 3 sts, k3.
Row 78 (WS): k3, *p1, sl1 wyif; rep from * to last 3 sts, k3.
Row 79: With A, k3, *k1, sl1 wyib; rep from * to last 3 sts, k3.
Row 80: k3, *sl1 wyif, p1; rep from * to last 3 sts, k3.
Repeat rows 77-80 2 more times.
Knit 2 rows.
# Bobbles
Row 91 (RS): Knit.
Row 92 (WS): k3, p to last 3 sts, k3.
Row 93: k5, *mb, k4; rep from * to last st, k1.
Row 94: k3, p to last 3 sts, k3.
Knit 6 rows.
Bind off all sts.
`);

  add('friendship-cord', 'Friendship cord', ['round', 'beginner', 'toy'],
    'Four stitches, never turned: the yarn pulls across the back and closes the strip into a cord.', `
title: Friendship cord
gauge: 22 sts 30 rows
needles: 3.5 mm double-pointed
yarn A: #e4572e Tangerine
yarn B: #2e86ab Lagoon
notes: A bracelet about 18 cm around. Work on two double-pointed needles and sew the ends together.

piece: Cord
Cast on 4 sts with A.
With A, i-cord 18 rows over 4 sts.
With B, i-cord 18 rows over 4 sts.
With A, i-cord 18 rows over 4 sts.
Bind off all sts.

seam: Cord.top to Cord.bottom
`);

  add('coral-ruffle', 'Coral ruffle', ['shape', 'round', 'beginner'],
    'Doubling the stitches every few rounds leaves the edge nowhere to go but into waves, like coral.', `
title: Coral ruffle
gauge: 20 sts 28 rows
needles: 4.5 mm circular
yarn A: #ef8376 Coral
yarn B: #fbe9dc Reef foam
notes: Wear it as a scrunchie or pin it on as a flower. This is hyperbolic geometry made with one increase.

piece: Ruffle
Cast on 24 sts with A. Join in the round.
Rounds 1-4: Knit.
Round 5: *kfb; rep from * to end. (48 sts)
Rounds 6-9: Knit.
Round 10: *kfb; rep from * to end. (96 sts)
Rounds 11-15: Knit.
Round 16: *k1, kfb; rep from * to end. (144 sts)
Rounds 17-19: Knit.
Round 20: With B, knit.
Bind off all sts.
`);

  KNIT.library = library;
})();
