/*
 * Short pieces of published wording for patterns.test.js: [text, stitch counts, problems].
 * Counts are run lengths over all rows, cast-on first: "20x3 18 0". Each was checked by hand.
 * Problems are the lines on which a warning or an error must be reported; there may be no others.
 */
module.exports = [
[`Chart A:
1  | o / -
2  | | | -
CO 12
With RS facing work chart A over all sts twice.
Next row: k4, work chart A over next 4 sts, k4.
K4, work row 2 of chart A over next 4 sts, k4.
Work 8 rows in chart A.
Work chart A over next 12 sts for 4 rows.
BO`,
  "12x19 0", []],
[`CO 30 sts.
Work in stocking stitch for 8 rows, decreasing 1 st at each end of the 5th row.
Cast off.`,
  "30x5 28x4 0", []],
[`CO 30 sts.
Knit 6 rows, increasing 6 sts evenly across the last row.
Next row: (k5, inc) to end.
Cast off.`,
  "30x6 36 42 0", []],
[`CO 40. K1 row, P1 row. K2tog, k to last 2 sts, k2tog. P 1 row. Repeat these 2 rows until 30 sts remain. Cast off.`,
  "40x3 38x2 36x2 34x2 32x2 30 0", []],
[`CO 24, join. Rib 5 rnds. K 10 rnds. *K2, k2tog* to end of rnd. K 1 rnd. *K1, K2tog* to end. K2tog all round. Cut yarn and draw through sts.`,
  "24x16 18x2 12 6", []],
[`Cast on 60 sts. Work 2" of 1x1 rib. Switch to stockinette and work 3 more inches. Shape armholes by binding off 4 sts at the beginning of the next 2 rows. Then decrease 1 stitch at each edge every other row 3 times. Work even until armhole measures 6". Bind off 10 sts at beg of next 4 rows. Bind off remaining sts.`,
  "60x15 56 52x2 50x2 48x2 46x36 36 26 16 6 0", []],
[`CO 50 sts
Work garter st for 10 rows
Next Row (buttonhole): K4, bind off 2 sts, k to end.
Next Row: K to bound off sts, CO 2 sts, k to end.
Knit 6 rows.
Next row: K2, *yo, k2tog, rep from * across.
BO loosely.`,
  "50x11 48 50x8 0", []],
[`CO 20.
Row 1: K10, M1, K10. 21 sts
Row 2: P
Row 3: K10, M1, K1, M1, K10. (23)
Row 4: P
Row 5: K10, M1, K3, M1, K10 [25 sts]
Row 6: P
Continue in this manner, increasing 2 sts every RS row until there are 31 sts.
BO.`,
  "20 21x2 23x2 25x2 27x2 29x2 31 0", []],
[`CO 8 sts onto one dpn. Knit front and back of each st. 16 sts. Divide onto 4 needles and join. Rnd 1: knit. Rnd 2: *k1, kfb; rep from * around. 24 sts. Rnd 3: k. Rnd 4: *k2, kfb* around — 32 sts. Knit 5 rnds. BO.`,
  "8 16x2 24x2 32x6 0", []],
[`CO 40 sts
Row 1-10: Knit
Row 11: K5, *P5, K5* repeat to last 5 sts, K5
BO`,
  "40x12 0", []],
[`CO 21 sts
R1: k3 *k2tog, yo, k1, yo, ssk, k1* repeat 2x, k to end
R2 and all even rows: p
R3: k2 (k2tog yo k3 yo ssk k1) x 2, k3
R5: knit
R6: purl
BO`,
  "21x7 0", []],
[`CO 8 sts onto one dpn. Knit front and back of each st. 16 sts. Knit into the front and back of next st, k to end. (17 sts) K1, kfb each st to end.`,
  "8 16 17 33", []],
[`Cast on 100 sts. Work in K2, P2 rib for 5cm. Change to larger needles and stocking st. Continue until work measures 30cm. Shape raglan: Cast off 3 sts at the beginning of next 2 rows. Next row: K2, SKPO, knit to last 4 sts, K2tog, K2. Next row: Purl. Repeat these 2 rows until 34 sts remain, ending with a purl row. Leave these sts on a holder.`,
  "100x85 97 94 92x2 90x2 88x2 86x2 84x2 82x2 80x2 78x2 76x2 74x2 72x2 70x2 68x2 66x2 64x2 62x2 60x2 58x2 56x2 54x2 52x2 50x2 48x2 46x2 44x2 42x2 40x2 38x2 36x2 34x2", []],
[`CO 60. Work St st 10 rows. Buttonhole row: k3, yo, k2tog, k to end. Work 5 more rows. Rep buttonhole row. Purl 1 row. Rep last 6 rows 3 times. BO.`,
  "60x37 0", []],
[`CO 80 sts, pm, join.
Rnd 1: *k2, p2; rep from * to end.
Rep Rnd 1 for 1.5 inches.
Next rnd: Knit, dec 8 sts evenly. (72 sts)
Knit every rnd until piece measures 6 inches.
Crown: Rnd 1: *k7, k2tog; rep from * to end. 64 sts.
Rnd 2 and all even rnds: knit.
Rnd 3: *k6, k2tog; rep from * to end. 56 sts.
Rnds 5, 7, 9, 11, 13: Continue to dec 8 sts per rnd as established, working 1 less st between decreases. 16 sts.
Rnd 14: k2tog around. 8 sts.
Cut yarn, thread through rem sts.`,
  "80x13 72x31 64x2 56x2 48x2 40x2 32x2 24x2 16 8", []],
[`CO 80 sts, join.
Knit 10 rnds.
Next rnd: *k8, k2tog; rep from * to end. (72 sts)
Next rnd: knit.
Next rnd: *k7, k2tog; rep from * to end. (64 sts)
Next rnd: knit.
Cont to dec in this way every other rnd until 8 sts rem.`,
  "80x11 72x2 64x2 56x2 48x2 40x2 32x2 24x2 16x2 8", []],
[`CO 36 sts.
*Row 1 (RS): K.
Row 2: P.
Row 3: K2, *yo, k2tog; rep from * to end.
Row 4: P.*
Rep from * to * 5 more times.
BO.`,
  "36x25 0", []],
[`CO 36 sts.
**Knit 2 rows.
Next row: K2tog across.
Next row: kfb across.**
Rep from ** to ** twice more.
BO`,
  "36x3 18 36x3 18 36x3 18 36 0", []],
[`Cast on 31 sts
Row 1 (WS): *P1, K1; rep from * to last st, P1
Row 2: *K1, P1; rep from * to last st, K1
Rows 3-8: Rep Rows 1 & 2 three more times
Row 9: P7, (pfb, p3) 4 times, pfb, p to end - 36 sts
BO`,
  "31x9 36 0", []],
[`CO 5 sts
Row 1: (K1, yo, k1, yo, k1) all in the first st, turn, p5, turn, k5tog, k4
Row 2: K
BO`,
  "5 9x2 5x2 0", []],
[`CO 34
Knit 2 rows.
Leave these sts on a holder.`,
  "34x3", []],
[`CO 20
**Knit 2 rows.
Purl 2 rows.
Rep from ** until piece measures 3 cm, ending with a WS row.
BO`,
  "20x9 0", []],
[`CO 40, pm, join. K 4 rnds. BO`,
  "40x5 0", []],
[`Cast on 48 sts.
Work 6 rows k1, p1 rib.
Row 7: Knit across, increasing 6 stitches evenly. (54 sts)
Beginning with a purl row, work 9 rows in stockinette.
Next row (RS): K2, ssk, k to last 4 sts, k2tog, k2.
Work 3 rows even.
Rep last 4 rows 4 more times — 44 sts.
Next Row: K14, bind off next 16 sts, k to end. 14 sts each side.
Working each side separately:
Next row: P to end.
Dec 1 st at neck edge every row 4 times. 10 sts.
Work 6 rows even. BO.
Rejoin yarn at neck edge and work second side to match, reversing shaping.`,
  "48x7 54x10 52x4 50x4 48x4 46x4 44x4 28 14 13 12 11 10x7 0 14 13 12 11 10x7 0", []],
[`CO 24 sts. Join to knit in the round, pm.
Rounds 1-10: (K1, P1) around.
Round 11: K12, place next 6 sts on scrap yarn, CO 6 sts, k to end.
Rounds 12-20: Knit.
Round 21: K12, k2tog 6 times.
Round 22: *k1, k2tog; rep from *.
Bind off.
Thumb: Return 6 held sts to needle, pick up and knit 6 sts along the cast on edge. 12 sts. Knit 6 rounds. K2tog around. Break yarn, pull through 6 sts.`,
  "24x21 18 12 0 12x7 6", []],
[`CO 3 sts.
Row 1: kfb, k1, kfb. (5 sts)
Row 2 and all WS rows: Purl.
Row 3: K1, yo, k to last st, yo, k1. (7 sts)
Rep Rows 2 and 3 until you have 21 sts, ending with Row 2.
Next row: bind off knitwise.`,
  "3 5x2 7x3 9x2 11x2 13x2 15x2 17x2 19x2 21x2 0", []],
[`Cast on 72 stitches. Knit in stockinette for 3 inches. On the next row, decrease 4 stitches evenly across. Continue in stockinette for another 2 inches, then bind off.`,
  "72x22 68x15 0", []],
[`CO 40
Row 1: sl1 wyif, k to last st, k1tbl
Row 2: sl 1 pwise wyib, p38, k1
Rep these 2 rows 3x
Row 9: sl1, *k2tog, yo* 19 times, k1
Row 10: sl1, purl
BO in pattern`,
  "40x11 0", []],
[`CO 30 sts
Row 1 (RS): knit
Row 2 (WS): k3, p24, k3
Repeat rows 1-2 for 4", ending after a WS row.
Row A: k3, (k2tog, yo) 12 times, k3.
Row B: k3, p to last 3, k3.
Work rows A and B twice.
Bind off all stitches loosely in knit.`,
  "30x35 0", []],
[`CO 88 sts. K 1 rnd. *K2, P2* rib for 14 rnds. Next rnd *k9, k2tog* 8 times. 80 sts. K 20 rnds. BO.`,
  "88x16 80x21 0", []],
[`CO 44 sts
Rows 1-4: garter stitch
Row 5: K4, p36, k4
Row 6: knit
Repeat rows 5&6 until square
Rows 7-10: garter stitch
BO`,
  "44x67 0", []],
[`Women's Vest
Sizes XS, S, M, L
CO 70 (78, 86, 94) sts.
Rib row: *K1, p1* across.
Rep rib row 9 times more.
Work St st 40 (42, 44, 46) rows.
Shape armholes: BO 4 (5, 6, 7) sts beg next 2 rows, then dec 1 st each end every RS row 4 (5, 6, 7) times. 54 sts.
Work even 20 rows.
BO all.`,
  "70x51 66 62 60x2 58x2 56x2 54x21 0", []],
[`CO 28 sts, divide on 3 needles (9-10-9), join.
Knit 5 rounds.
Decrease as follows:
Round 1: *k5, k2tog* rep around. (24 sts)
Round 2 and all even rounds: knit
Round 3: *k4, k2tog*, rep around. (20 sts)
Round 5: *k3, k2tog*, rep around. (16 sts)
Round 7: *k2, k2tog*, rep around. (12 sts)
Cut yarn.`,
  "28x6 24x2 20x2 16x2 12x2", []],
[`Cast on 20 sts.
Row 1 (RS): Sl 1 purlwise with yarn in back, k to end.
Row 2: Sl 1 purlwise with yarn in front, p to last st, k1.
Repeat these two rows until heel measures 2 inches, ending with a WS row (approximately 16 rows).
Row 1: K 12, SSK, K 1, turn.
Row 2: Sl 1, P 5, P2tog, P 1, turn.
Row 3: Sl 1, K to 1 st before the gap, SSK, K 1, turn.
Row 4: Sl 1, P to 1 st before gap, P2tog, P 1, turn.
Repeat Rows 3 and 4 until all sts have been worked. 12 sts.
BO`,
  "20x15 19 18 17 16 15 14 13 12 0", [7,8]],
[`CO 5 sts.
Row 1 (WS): K2, P1, K2
Row 2: K2, YO, K1, YO, K2 (7 sts)
Row 3: K2, P across to last 2 sts, K2.
Row 4: K2, YO, K across to last 2 sts, YO, K2. 9 sts
Repeat Rows 3 & 4 until there are 25 sts.
Then knit 4 rows even.
Bind off very loosely.`,
  "5x2 7x2 9x2 11x2 13x2 15x2 17x2 19x2 21x2 23x2 25x5 0", []],
[`CO 40 sts with B
Knit 2 rows.
Change to A. Knit 2 rows. Change to B, knit 2 rows.
*With A, K 2 rows. With B, K 2 rows. Repeat from * 3 times.
BO with A.`,
  "40x23 0", []],
[`CO 30
Row 1: K
Row 2: P
Rows 3-6: as rows 1-2
Row 7: K 10, (YO, K2TOG) 5x, K 10
Row 8: P all sts
Work rows 1 through 8 three times total.
Work rows 1-4 once more
Bind off.`,
  "30x29 0", []],
[`CO 100 sts, join, pm for beg of rnd.
Rnds 1-8: k1, p1 rib
Rnd 9: purl
Purl 1 rnd, dec 10 sts evenly spaced. 90 sts.
Work in St st until hat measures 14 cm.
Dec rnd 1: *k7, k2tog, pm; rep from * around. 80 sts
Knit 1 rnd.
Dec rnd: *k to 2 sts before m, k2tog, sm; rep from * around.
Rep last 2 rnds 6 more times.
Break yarn and draw tail through rem sts.`,
  "100x10 90x30 80x2 70x2 60x2 50x2 40x2 30x2 20x2 10", []],
[`Cast on 9 sts
Set-up row: purl
Row 1: K4, yo, k1 (centre st), yo, k4
Row 2: Purl
Row 3: K4, yo, k to centre st, yo, k centre st, yo, k to last 4 sts, yo, k4
BO`,
  "9x2 11x2 15 0", []],
[`Cast on 18 sts.
Row 1: K 11, SSK, K 1, turn.
Row 2: Sl 1, P 5, P2tog, P 1, turn.
Row 3: Sl 1, K to 1 st before the gap, SSK, K 1, turn.
Row 4: Sl 1, P to 1 st before gap, P2tog, P 1, turn.
Repeat Rows 3 and 4 until all sts have been worked. 12 sts.
BO`,
  "18 17 16 15 14 13 12 0", []],
[`Sizes XS (S, M, L)
size: M
CO 20 (24, 28, 32) sts.
Rep last row until piece measures 1".
BO`,
  "28 0", [4]],
[`CO 28 sts, divide on 3 needles (9-10-9), join. Knit 2 rounds.`,
  "28x3", []],
[`CO 28 sts, arrange over 4 dpns (7 sts each). Join. K 1 rnd.`,
  "28x2", []],
[`CO 28 sts and distribute evenly on 4 needles. Join. K 1 rnd.`,
  "28x2", []],
[`CO 28 sts. Divide sts evenly between 4 needles, 7 on each. Join. K 1 rnd.`,
  "28x2", []],
[`SLEEVE
With smaller needles cast on 42 sts.
Work in k1, p1 rib for 6 cm, inc 6 sts evenly on last row. 48 sts
Change to larger needles and st st.
Inc 1 st at each end of 5th row and every foll 6th row until there are 64 sts.
Work straight until sleeve measures 40 cm from beg.
Shape cap
Cast off 4 sts at beg of next 2 rows.
Dec 1 st at each end of next 3 rows, then every other row 6 times, then every row 5 times.
Cast off rem 28 sts.`,
  "42x17 48x5 50x6 52x6 54x6 56x6 58x6 60x6 62x6 64x49 60 56 54 52 50x2 48x2 46x2 44x2 42x2 40x2 38 36 34 32 30 28 0", []],
[`BACK
Cast on 90 sts. Work 4 rows garter st.
Next row: K.
Next row: K4, p to last 4 sts, k4.
Rep last 2 rows until work measures 20 cm, ending with a WS row.
Shape neck and shoulders:
Next row: K30, cast off centre 30 sts, k to end.
Working on last 30 sts only:
P 1 row.
Dec 1 st at neck edge on next 3 rows. 27 sts.
Cast off.
With WS facing, rejoin yarn to rem 30 sts at neck edge.
P 1 row.
Dec 1 st at neck edge on next 3 rows. 27 sts.
Cast off.`,
  "90x57 60 30 29 28 27 0 30 29 28 27 0", []],
[`CO 60 sts.
Work 4 rows in seed stitch.
Next row: seed 4, k to last 4 sts, seed 4.
Next row: seed 4, p to last 4, seed 4.
Repeat these 2 rows until piece measures 8 cm.
Work 4 rows in seed stitch.
BO in seed.`,
  "60x27 0", []],
[`CO 50 sts.
Row 1 (RS): K.
Row 2 (WS): K5, P40, K5.
Rows 3 - 20: Rep Rows 1 and 2.
Row 21: K5, (YO, K2tog)x20, K5.
Row 22: Rep Row 2.
Rep Rows 1 to 22, 2 more times.
BO.`,
  "50x67 0", []],
[`CO 4 sts
Work I-cord for 3 inches.
Next rnd: kfb in each st - 8 sts. Divide on 4 dpns and join.
Knit 1 round
*K1, kfb* around - 12 sts
Knit 1 rnd
*K2, kfb* around - 16 sts
Continue increasing in this manner until there are 40 sts.
Knit 10 rnds
BO`,
  "4x22 8x2 12x2 16x2 20x2 24x2 28x2 32x2 36x2 40x11 0", []],
[`Cast on 45 sts loosely.
1st Row: (Right Side). K1. *yfwd. K2togtbl. K1. K2tog. yfwd. K1. Rep from * to last 2 sts. K2.
2nd and alt rows: Purl.
3rd Row: K2. *yfwd. Sl1. K2tog. psso. yfwd. K3. Rep from * to last st. K1.
4th Row: As 2nd row.
Rep these 4 rows 5 times more.
Cast off.`,
  "45x25 0", []],
[`CO 14
Row 1 (RS): *k2, yo, k2tog; rep from * to last 2 sts, k2
Row 2 and every foll WS row: p
Row 3: k1, *yo, ssk, k2; rep from * to last st, k1
Row 5: k
Row 7: k2tog, k to end, yo. 
Row 9: K 14 (14 sts)
Row 10: BO purlwise`,
  "14x10 0", []],
[`Cast on 120 sts using German Twisted method. Join, being careful not to twist, placing marker.
Rib: *K1 tbl, p1* around for 12 rounds.
Increase Rnd: *K10, m1; rep from * around — 132 sts.
Body: Work even in St st until body measures 38 cm from CO edge or desired length to underarm.
Divide for armholes: Next rnd: K 60, place next 12 sts on holder, k 54, place next 6 sts and first 6 sts of rnd on holder.
Set body aside.`,
  "120x13 132x94 108", []],
[`CO 10. Row 1: K1, m1, k to last st, m1, k1. Rep row 1 until 20 sts. BO.`,
  "10 12 14 16 18 20 0", []],
[`CO 24 sts.
Row 1: * K3 P3; rep from * to end
Row 2: as Row 1
Rows 3 & 4: as Rows 1 & 2
Row 5: *P3, K3, repeat from * to end
Rows 6-8 as Row 5
Repeat these 8 rows for pattern until piece measures 10cm, end with row 8.
Cast off in patt.`,
  "24x33 0", []],
[`CO 32. K 4 rows. Row 5: K4, *yo, k2tog; rep from * to last 4 sts, k4. Row 6: K4, P to last 4 sts, K4. Row 7: K. Row 8: as row 6. Rep rows 5-8 until piece is 5 inches long. K 4 rows. BO.`,
  "32x41 0", []],
[`Cast on 15 sts
1. k3, yo, k9, yo, k3
2. k3, p11, k3
3. k3, yo, k11, yo, k3
4. k3, p13, k3
BO`,
  "15 17x2 19x2 0", []],
[`CO 21
R1 - knit
R2 - purl
R3 - *k1, yo, k2tog* 7x
R4 - purl
R5-R8 - repeat R1-R4
bind off`,
  "21x9 0", []],
[`Using US 8 needles, CO 20 stitches
Round 1 – Knit all
BO`,
  "20x2 0", []],
[`CO 64 sts. Join in the round.
Work 10 rnds k2, p2 rib.
Rnd 1: With A, knit.
Rnd 2: *k1 B, k3 A; rep from * around.
Rnd 3: *k2 B, k1 A, k1 B; rep from * around.
Rep rnds 1-3 four times.
Dec rnd: *k6, k2tog; rep from * around. 56 sts
BO.`,
  "64x26 56 0", []],
[`CO 40 sts.
Row 1 (RS): *sl1yo, brk1; rep from * to end.
Row 2: *sl1yo, brk1; rep from * to end.
Rep row 2 until piece measures 5 cm.
BO.`,
  "40x15 0", []],
[`Cast on 21 sts in MC.
Row 1 (RS): With MC, k.
Row 2: With MC, k.
Row 3: With CC, k1, *sl 1 wyib, k3; rep from * to end.
Row 4: With CC, p3, *sl 1 wyif, p3; rep from * to last 2 sts, sl 1 wyif, p1.
Rep rows 1-4 five times.
BO in MC.`,
  "21x25 0", []],
[`CO 60
Work in st st until piece measures 10 cm, ending with a WS row.
Shape neck
Next row (RS): K25, bind off 10 sts, k to end.
Working on last 25 sts only, dec 1 st at neck edge every RS row 5 times. 20 sts
Work 3 rows even.
BO.
Rejoin yarn to rem 25 sts with WS facing. Work as for first side, reversing shaping.`,
  "60x29 50 25 24x2 23x2 22x2 21x2 20x4 0 25 24x2 23x2 22x2 21x2 20x4 0", []],
[`CO 50 sts.
Work in st st, dec 1 st at beg of every row until 40 sts rem.
Dec 1 st at each end of every other row 5 times, then every row 5 times. 20 sts.
BO rem sts.`,
  "50 49 48 47 46 45 44 43 42 41 40x2 38x2 36x2 34x2 32x2 30 28 26 24 22 20 0", []],
[`CO 17 sts
Row 1: K1, *yo twice, k2tog, k2; rep from * to end.
Row 2: K across, working (k1, p1) into each double yo.
BO.`,
  "17 21x2 0", []],
[`CO 24.
Row 1: C4F, k4, C4B, k to end.
Row 2 and all even rows: P.
Row 3: K.
Row 5: C4F, k4, C4B, k to end.
Row 6: Purl.
Rep rows 1-6 twice more.
BO.`,
  "24x19 0", []],
[`Using 3.25mm needles, cast on 58 (62, 66, 70) sts.
Work 7 rows in g-st.
Beg with a p row, work in st-st, inc 1 st at each end of 5th and every foll 8th row to 68 (74, 80, 86) sts.
Cont without shaping until work measures 20 (22, 24, 26) cm from beg, ending with a p row.
Shape top: Cast off 6 sts at beg of next 8 rows. 20 sts.
Cast off.`,
  "58x12 60x8 62x8 64x8 66x8 68x14 62 56 50 44 38 32 26 20 0", []],
[`CO 40 sts.
Row 1: K10, p10, k10.
Row 2: P to end.
BO.`,
  "40x3 0", [2]],
[`CO 40 sts.
Row 1: *K3, p2; rep from * to last 4 sts, k4.
BO.`,
  "40x2 0", [2]],
[`CO 80 sts.
K 6 rows.
Next row: K10, *k2tog, k18; rep from * twice more, k2tog, k8.
Next row and foll 3 alt rows: P.
BO.`,
  "80x7 76x2 0", [4]],
[`CO 33 sts.
Row 1 and all RS rows: Knit.
Row 2: K1, *p1, k1; rep from * to end.
Row 4: P1, *k1, p1; rep from * to end.
Rep these 4 rows 3 times, then work Rows 1 and 2 once more.
BO.`,
  "33x20 0", []],
[`CO 120 sts and join in the round, taking care not to twist.
K 5 rnds.
P 1 rnd (turning ridge).
K 5 rnds.
Next rnd: *K13, k2tog; rep from * around. (112 sts)
Next rnd: K56, pm, k56.
Dec rnd: *K1, ssk, k to 3 sts before marker, k2tog, k1, sm; rep from * once more.
Rep dec rnd every 4th rnd 6 times more.
BO.`,
  "120x12 112x2 108x4 104x4 100x4 96x4 92x4 88x4 84 0", []],
[`CO 5 sts.
Row 1: K2, yo, k to end.
Rep Row 1 until there are 45 sts on needle.
Next row: K1, k2tog, yo, k2tog, k to end.
Rep last row until 7 sts remain.
K1, k2tog, k1, k2tog, k1.
BO.`,
  "5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31 32 33 34 35 36 37 38 39 40 41 42 43 44 45 44 43 42 41 40 39 38 37 36 35 34 33 32 31 30 29 28 27 26 25 24 23 22 21 20 19 18 17 16 15 14 13 12 11 10 9 8 7 5 0", []],
[`CO 20 sts.
K every row for 12 rows.
Inc 1 st at each side on next row, then every 3rd row until 30 sts.
Dec 1 st at beg of next 10 rows.
BO.`,
  "20x13 22x3 24x3 26x3 28x3 30 29 28 27 26 25 24 23 22 21 20 0", []],
[`CO 48 sts (12 sts on each of 4 needles).
Rnd 1: *K2, P2* to end.
Repeat Rnd 1 fourteen more times.
Heel flap: Work back and forth on 24 sts only.
Row 1: *Sl 1, k1; rep from * across, turn.
Row 2: Sl 1, p to end, turn.
Rep Rows 1 and 2 eleven more times.
Turn heel:
Row 1: K14, ssk, k1, turn.
Row 2: Sl 1, p5, p2tog, p1, turn.
Row 3: Sl 1, k6, ssk, k1, turn.
Row 4: Sl 1, p7, p2tog, p1, turn.
Row 5: Sl 1, k8, ssk, k1, turn.
Row 6: Sl 1, p9, p2tog, p1, turn.
Row 7: Sl 1, k10, ssk, k1, turn.
Row 8: Sl 1, p11, p2tog, p1, turn.
Row 9: Sl 1, k12, ssk, turn.
Row 10: Sl 1, p12, p2tog, turn.
Gusset: K14, pick up and k 12 sts along side of heel flap, k across 24 instep sts, pick up and k 12 sts along other side of heel flap, k7. 62 sts`,
  "48x40 47 46 45 44 43 42 41 40 39 38 62", [19]],
[`CO 24 sts.
Row 1: K to last 2 sts, w&t.
Row 2: P to last 2 sts, w&t.
Row 3: K to 1 st before wrapped st, w&t.
Row 4: P to 1 st before wrapped st, w&t.
Rep rows 3-4 until 8 sts rem unwrapped.
K 2 rows.
BO.`,
  "24x17 0", []],
[`CO 36 sts.
Row 1 (RS): K3, p2, C6B, p2, k to last 13 sts, p2, C6F, p2, k3.
Row 2: P3, k2, p6, k2, p to last 13 sts, k2, p6, k2, p3.
Rows 3, 5, 7: K3, p2, k6, p2, k10, p2, k6, p2, k3.
Rows 4, 6, 8: Rep Row 2.
Rep Rows 1-8 until piece measures 12 cm.
BO.`,
  "36x35 0", []],
[`CO 80 sts.
Next row and foll 3 alt rows: P.
BO.`,
  "80x2 0", [2]],
[`Cast on 100 sts. Work 6 rows garter stitch.
Row 1 (RS): Knit.
Row 2 (WS): Purl.
Continue in st st as set until work measures 8 cm, ending with a WS row.
Eyelet row (RS): K2, *yo, k2tog, k4; repeat from * to last 2 sts, k2.
Purl 1 row, knit 1 row, purl 1 row.
Bind off all sts loosely.`,
  "100x27 0", []],
[`CO 26 sts.
K 2 rows.
Foundation row (WS): K2, p to last 2 sts, k2.
Row 1: K2, *yo, sl 1, k1, psso, k3; rep from * to last 4 sts, yo, ssk, k2.
Row 2 and every alternate row: K2, p to last 2 sts, k2.
Row 3: K3, *yo, ssk, k3; rep from * to last 3 sts, k3.
Repeat rows 1 to 4, 6 times in all.
Cast off.`,
  "26x28 0", []],
[`CO 7 sts.
Row 1 (RS): K1, m1, k to end.
Row 2: K.
Rep rows 1-2 until there are 30 sts, ending with a RS row.
Next row (WS): K1, k2tog, k to end.
K 1 row.
Rep last 2 rows until 7 sts rem.
Bind off knitwise.`,
  "7 8x2 9x2 10x2 11x2 12x2 13x2 14x2 15x2 16x2 17x2 18x2 19x2 20x2 21x2 22x2 23x2 24x2 25x2 26x2 27x2 28x2 29x2 30 29x2 28x2 27x2 26x2 25x2 24x2 23x2 22x2 21x2 20x2 19x2 18x2 17x2 16x2 15x2 14x2 13x2 12x2 11x2 10x2 9x2 8x2 7 0", []],
[`CO 8 sts, join, pm.
Rnd 1: K.
Rnd 2: *K1, yo; rep from * to end. 16 sts
Rnd 3 and all odd rnds: K.
Rnd 4: *K2, yo; rep from * to end. (24)
Rnd 6: *K3, yo; rep from * to end. (32)
Cont in this way, inc 8 sts every other rnd, until there are 80 sts.
P 2 rnds.
BO.`,
  "8x2 16x2 24x2 32x2 40x2 48x2 56x2 64x2 72x2 80x3 0", []],
[`Hat
CO 96 sts, join.
*K3, p1; rep from * for 2 in.
Inc rnd: *K12, M1; rep from * 7 more times. (104 sts)
Work even in St st until hat measures 6 in from CO edge.
Shape crown:
Rnd 1: *K11, k2tog; rep from * around - 96 sts.
Rnd 2 and all even rnds: Knit.
Rnd 3: *K10, k2tog; rep from * around - 88 sts.
Rnd 5: *K9, k2tog; rep from * around - 80 sts.
Continue in this manner, working 1 fewer st between decs, until 8 sts rem.
Break yarn, draw tail through rem sts.`,
  "96x15 104x29 96x2 88x2 80x2 72x2 64x2 56x2 48x2 40x2 32x2 24x2 16x2 8", []],
[`CO 100 (110, 120) sts.
Work 5 cm in K2, P2 rib.
Change to larger needles.
Work in St st, inc 6 (6, 8) sts evenly across first row. 106 (116, 128) sts.
Work straight until piece measures 30 cm.
Armholes: BO 5 sts at beg of next 2 rows, then 2 sts at beg of next 4 rows - 88 (98, 110) sts.
BO.`,
  "100x15 106x70 101 96 94 92 90 88 0", []],
[`CO 30
Work 7 rows in g-st.
BO.`,
  "30x8 0", []],
[`CO 30
Work 7 rows in g st.
BO.`,
  "30x8 0", []],
[`CO 30
Work 7 rows in frobnicate stitch.
BO.`,
  "30x8 0", [2]],
[`CO 30
Beg with a p row, work in st-st for 6 rows.
BO.`,
  "30x7 0", []],
[`CO 30
Work 6 rows st-st.
Work 6 rows of g-st.
G-st 4 rows.
BO.`,
  "30x17 0", []],
[`CO 30
Work in linen stitch for 8 rows.
BO.`,
  "30x9 0", [2]],
[`CO 30
Work 8 rows in basketweave.
BO.`,
  "30x9 0", [2]],
[`CO 30
Linen stitch:
Row 1: *k1, sl 1 wyif; rep from * to end.
Row 2: *p1, sl 1 wyib; rep from * to end.
Work in linen stitch for 8 rows.
BO.`,
  "30x11 0", []],
[`CO 31
Broken rib
Row 1 (RS): K.
Row 2: P1, *k1, p1; rep from * to end.
Work in broken rib until piece measures 5 cm.
BO.`,
  "31x15 0", []],
[`CO 30
Work 8 rows in fisherman's rib.
Work 4 rows in ss.
Work 4 rows in twisted rib.
Work in pattern stitch for 4 rows.
Work 4 rows in the established stitch pattern.
BO.`,
  "30x25 0", [2]],
[`CO 58 (62, 66, 70) sts.
Work 7 rows in g-st.
Beg with a p row, work in st-st, inc 1 st at each end of 5th and every foll 8th row to 68 (74, 80, 86) sts.
Cont without shaping until work measures 20 (22, 24, 26) cm from beg, ending with a p row.
Shape top: Cast off 6 sts at beg of next 8 rows. 20 sts.
Cast off.`,
  "58x12 60x8 62x8 64x8 66x8 68x14 62 56 50 44 38 32 26 20 0", []],
[`CO 30
G-st 4 rows.
Work 4 rows in twisted rib.
BO.`,
  "30x9 0", []],
[`CO 58 sts.
Beg with a p row, work in st st, inc 1 st at each end of 5th and every foll 8th row to 68 sts.
BO.`,
  "58x5 60x8 62x8 64x8 66x8 68 0", []],
[`CO 58 sts.
Work in st st, inc 1 st at each end of 5th and every foll 8th row to 68 sts.
BO.`,
  "58x5 60x8 62x8 64x8 66x8 68 0", []],
[`CO 58 sts.
Work in st st, inc 1 st at each end of 5th and every foll 8th row until there are 68 sts.
BO.`,
  "58x5 60x8 62x8 64x8 66x8 68 0", []],
[`CO 58 sts.
Beg with a k row, cont in st st, inc 1 st at each end of 3rd row and foll 4th rows until there are 68 sts.
BO.`,
  "58x3 60x4 62x4 64x4 66x4 68 0", []],
[`CO 58 sts.
Cont in st st, inc 1 st each end of next and every foll 6th row to 68 sts, then every foll 8th row to 72 sts.
BO.`,
  "58 60x6 62x6 64x6 66x6 68x8 70x8 72 0", []],
[`CO 58 (62) sts.
Work 7 rows in g-st.
Beg with a p row, work in st-st, inc 1 st at each end of 5th and every foll 8th row to 68 (74) sts.
Cont without shaping until work measures 20 (22) cm from beg, ending with a p row.
Shape top: Cast off 6 sts at beg of next 8 rows. 20 sts.
Cast off.`,
  "58x12 60x8 62x8 64x8 66x8 68x14 62 56 50 44 38 32 26 20 0", []],
[`CO 50
Work 2 rows st st.
Dec 1 st at each end of next and foll alt rows to 40 sts, then every row to 30 sts.
BO.`,
  "50x3 48x2 46x2 44x2 42x2 40 38 36 34 32 30 0", []],
  // ---- second review: every count worked out by hand
  ["CO 56 sts, join.\nK 2 rnds.\nK14, turn. Sl 1, p27, turn.\nRow 1: Sl 1, k27, turn.\nRow 2: Sl 1, p27, turn.", "56x7", []],
  ["CO 65 sts.\n1st rib row: K1, [p1, k1] to end.\n2nd rib row: P1, [k1, p1] to end.\nRep 1st and 2nd rib rows 4 times more, inc 2 sts evenly across last row. 67 sts\nBO.", "65x10 67 0", []],
  ["CO 51 sts.\nNext row (RS): Cast off 7 sts, k until there are 11 sts on right-hand needle, turn, leaving rem sts on a holder.\nNext row: Cast off 4 sts, p to end.\nCast off rem 7 sts.", "51 11 7 0", []],
  ["CO 24 sts, join.\nRnd 1: K.\nRnd 2: *K1, M1R, k to last st on needle, M1L, k1; rep from * for second needle. 28 sts\nBO.", "24x2 28 0", []],
  ["CO 56 sts, join.\nRow 1 (RS): K27, w&t.\nRow 2: P26, w&t.\nRow 3: K25, w&t.\nRow 4: P24, w&t.\nCont in this manner, working 1 fewer st before each wrap, until 10 sts rem unwrapped, ending with a WS row.", "56x19", []],
  ["CO 3 sts.\nKnit 6 rows, do not turn after last row.\nPick up and knit 3 sts along the garter edge, then 3 sts from the cast-on edge. (9 sts)\nNext row (WS): K3, p3, k3.\nBO.", "3x7 9x2 0", []],
  ["CO 3 sts.\nRow 1: K3. Do not turn. Slide sts to right end of needle.\nRep Row 1 5 times.\nBO.", "3x7 0", []],
  ["CO 36 sts, join.\nK 2 rnds.\nNext rnd: K to last 4 sts, BO 8 sts. 28 sts", "36x3 28", []],
  ["CO 15 sts.\nRow 1 (WS): Knit.\nRow 2: K6, sl 1, k2tog, psso, k6. 13 sts\nRow 3 and every WS row: Knit.\nRow 4: K5, sk2p, k5.\nCont to dec 2 sts at centre every RS row until 3 sts rem.\nBO.", "15x2 13x2 11x2 9x2 7x2 5x2 3 0", []],
  ["CO 20\nrow 1 knit\nrow 2 purl\nrepeat row 1 and 2 till you have 10 rows\ncast off", "20x11 0", []],
  ["CO 8.\nDecrease rows: K1, K2tog, K across\nRepeat Decrease row till 4 sts remain\nBO", "8 7 6 5 4 0", []],
  ["CO 72, join.\n*K10, K2TOG* repeat 6 times (66)\nKnit one round\n*K9, K2tog* 6x (60)\nKnit 1 round\nContinue decreasing like this until you have 48 stitches\nBO", "72 66x2 60x2 54x2 48 0", []],
  ["CO 5\nBind off using a stretchy method.", "5 0", []],
  ["CO 40 sts.\nNext row: Increase to 46 sts.\nNext row: Decrease evenly to 40 sts.\nBO.", "40 46 40 0", []],
  ["CO 48.\nDecrease 4.\nBO.", "48 44 0", []],
  ["CO 40 sts.\nKnit 10 rows, then purl one row on the right side to make a fold line.\nBO.", "40x12 0", []],
  ["CO 21 sts.\nSlip 3, knit 4, repeat across.\nBO.", "21x2 0", []],
  ["CO 20 sts.\nRow 1: P5, slip next 3 sts onto cable needle and hold at back, k3, k4 from cable needle, p9.\nBO.", "20x2 0", [2]],
  ["CO 40 sts.\nKnit 2 rows.\nCross the 3rd and 4th stitches.\nWrap yarn around needle twice for each stitch.\nHalve the number of stitches on the next row.\nBO.", "40x3 0", [3,4,5]],
];
