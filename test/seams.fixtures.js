// Garments knitted in pieces, for the seam tests (machine, layout). Sets globalThis.PATS and exports it.
(function(){
const H=(t,c)=>`title: ${t}\ngauge: 20 sts 28 rows\nyarn A: ${c||'#4a7a8c'} Teal\nyarn B: #f0e4cc Cream\n\n`;
const back=`piece: Back
Cast on 60 sts with B.
Work 8 rows in k2p2 rib.
With A, work 46 rows in stockinette.
# Armholes
Bind off 3 sts at the beginning of the next 2 rows.
Dec 1 st at each end of the next and every other row 3 times.
Work 24 rows in stockinette.
Bind off 12 sts, k24, bind off 12 sts.
`;
const setin=H('Four pieces')+`piece: Back
Cast on 60 sts with B.
Work 8 rows in k2p2 rib.
With A, work 46 rows in stockinette. (60 sts)
Row 55 (RS): bind off 3 sts, k to end.
Row 56: bind off 3 sts, p to end. (54 sts)
Row 57: k1, ssk, k to last 3 sts, k2tog, k1.
Row 58: Purl.
Repeat rows 57-58 2 more times. (48 sts)
Work 26 rows in stockinette.
Row 89: bind off 7 sts, k to end.
Row 90: bind off 7 sts, p to end.
Row 91: bind off 6 sts, k to end.
Row 92: bind off 6 sts, p to end. (22 sts)
Bind off all sts.

piece: Front
Cast on 60 sts with B.
Work 8 rows in k2p2 rib.
With A, work 46 rows in stockinette. (60 sts)
Row 55 (RS): bind off 3 sts, k to end.
Row 56: bind off 3 sts, p to end. (54 sts)
Row 57: k1, ssk, k to last 3 sts, k2tog, k1.
Row 58: Purl.
Repeat rows 57-58 2 more times. (48 sts)
Work 12 rows in stockinette.
# Neck: the two halves are worked one after the other
Row 75 (RS): k19, place next 29 sts on holder Right.
Row 76: p2tog, p to end.
Row 77: k to last 2 sts, k2tog.
Row 78: p2tog, p to end.
Row 79: k to last 2 sts, k2tog.
Row 80: p2tog, p to end.
Row 81: k to last 2 sts, k2tog. (13 sts)
Work 7 rows in stockinette.
Row 89: bind off 7 sts, k to end.
Row 90: Purl.
Bind off all sts.
Return 29 sts from holder Right to needle.
Row 75 (RS): bind off 10 sts, k to end. (19 sts)
Row 76: p to last 2 sts, p2tog.
Row 77: ssk, k to end.
Row 78: p to last 2 sts, p2tog.
Row 79: ssk, k to end.
Row 80: p to last 2 sts, p2tog.
Row 81: ssk, k to end. (13 sts)
Work 8 rows in stockinette.
Row 90 (WS): bind off 7 sts, p to end.
Row 91: Knit.
Bind off all sts.

piece: Sleeve (make 2)
Cast on 32 sts with B.
Work 8 rows in k2p2 rib.
With A, work 4 rows in stockinette.
Row 13: k1, m1, k to last st, m1, k1.
Rows 14-18: Work in stockinette.
Repeat rows 13-18 5 more times. (44 sts)
Work 4 rows in stockinette.
Row 53 (RS): bind off 3 sts, k to end.
Row 54: bind off 3 sts, p to end. (38 sts)
Row 55: k1, ssk, k to last 3 sts, k2tog, k1.
Row 56: Purl.
Repeat rows 55-56 9 more times. (18 sts)
Row 75: bind off 3 sts, k to end.
Row 76: bind off 3 sts, p to end. (12 sts)
Bind off all sts.
`;
const P={};
P.setin=setin+`
seam: shoulders of Front to Back
seam: Sleeve into armhole of Front and Back
seam: sides of Front to Back
seam: Sleeve sides
`;
P.explicit=setin+`
seam: Front.right shoulder to Back.left shoulder
seam: Front.top last 13 sts to Back.top first 13 sts
seam: Sleeve.top to Front.left rows 55-92 + Back.right rows 55-92
seam: Sleeve 2.top to Front.right rows 55-92 + Back.left rows 55-92
seam: Front.left rows 1-54 to Back.right rows 1-54
seam: Front.right rows 1-54 to Back.left rows 1-54
seam: Sleeve.left rows 1-52 to Sleeve.right rows 1-52
seam: Sleeve 2.left rows 1-52 to Sleeve 2.right rows 1-52
`;
P.naive=setin+`
seam: Front.top to Back.top
seam: Front.left to Back.right
seam: Front.right to Back.left
seam: Sleeve.left to Sleeve.right
seam: Sleeve.top to Front.left + Back.right
seam: Sleeve 2.top to Front.right + Back.left
`;
P.drop=H('Drop shoulder','#a8563c')+`piece: Back
Cast on 56 sts with B.
Work 8 rows in k2p2 rib.
With A, work 80 rows in stockinette.
Bind off all sts.

piece: Front
Cast on 56 sts with B.
Work 8 rows in k2p2 rib.
With A, work 68 rows in stockinette.
Row 77 (RS): k22, place next 34 sts on holder.
Row 78: p2tog, p to end.
Row 79: k to last 2 sts, k2tog.
Row 80: p2tog, p to end.
Row 81: k to last 2 sts, k2tog. (18 sts)
Work 7 rows in stockinette.
Bind off all sts.
Return held 34 sts to needle, rejoin yarn.
Row 77 (RS): bind off 12 sts, k to end. (22 sts)
Row 78: p to last 2 sts, p2tog.
Row 79: k2tog, k to end.
Row 80: p to last 2 sts, p2tog.
Row 81: k2tog, k to end. (18 sts)
Work 7 rows in stockinette.
Bind off all sts.

piece: Sleeve (make 2)
Cast on 32 sts with B.
Work 8 rows in k2p2 rib.
With A, work 2 rows in stockinette.
Row 11: k1, m1, k to last st, m1, k1.
Rows 12-14: Work in stockinette.
Repeat rows 11-14 8 more times. (50 sts)
Work 6 rows in stockinette.
Bind off all sts.

seam: shoulders of Front to Back
seam: Sleeve into armhole of Front and Back
seam: sides of Front to Back
seam: Sleeve sides
`;
P.raglan=H('Raglan in pieces','#7a5a8c')+['Back','Front'].map(n=>`piece: ${n}
Cast on 60 sts with B.
Work 8 rows in k2p2 rib.
With A, work 44 rows in stockinette. (60 sts)
Row 53 (RS): bind off 2 sts, k to end.
Row 54: bind off 2 sts, p to end. (56 sts)
Row 55: k1, ssk, k to last 3 sts, k2tog, k1.
Row 56: Purl.
Repeat rows 55-56 16 more times. (22 sts)
With B, work 4 rows in k1p1 rib.
Bind off all sts.
`).join('\n')+`
piece: Sleeve (make 2)
Cast on 32 sts with B.
Work 8 rows in k2p2 rib.
With A, work 4 rows in stockinette.
Row 13: k1, m1, k to last st, m1, k1.
Rows 14-18: Work in stockinette.
Repeat rows 13-18 5 more times. (44 sts)
Work 4 rows in stockinette.
Row 53 (RS): bind off 2 sts, k to end.
Row 54: bind off 2 sts, p to end. (40 sts)
Row 55: k1, ssk, k to last 3 sts, k2tog, k1.
Row 56: Purl.
Repeat rows 55-56 16 more times. (6 sts)
With B, work 4 rows in k1p1 rib.
Bind off all sts.

seam: raglans of Sleeve to Front and Back
seam: sides of Front to Back
seam: Sleeve sides
`;
const half=(n,l)=>`piece: ${n} Front
Cast on 30 sts with B.
Work 8 rows in k2p2 rib.
With A, work 46 rows in stockinette. (30 sts)
${l?`Row 55 (RS): bind off 3 sts, k to end.
Row 56: Purl.
Row 57: k1, ssk, k to end.
Row 58: Purl.
Row 59: k1, ssk, k to end.
Row 60: Purl.
Row 61: k1, ssk, k to end.
Row 62: Purl. (24 sts)
Work 12 rows in stockinette.
Row 75 (RS): Knit.
Row 76 (WS): bind off 5 sts, p to end.
Row 77: k to last 2 sts, k2tog.
Row 78: p2tog, p to end.
Repeat rows 77-78 2 more times. (13 sts)
Work 6 rows in stockinette.
Bind off all sts.`:`Row 55 (RS): Knit.
Row 56: bind off 3 sts, p to end.
Row 57: k to last 3 sts, k2tog, k1.
Row 58: Purl.
Row 59: k to last 3 sts, k2tog, k1.
Row 60: Purl.
Row 61: k to last 3 sts, k2tog, k1.
Row 62: Purl. (24 sts)
Work 12 rows in stockinette.
Row 75 (RS): bind off 5 sts, k to end.
Row 76: Purl.
Row 77: k2tog, k to end.
Row 78: p to last 2 sts, p2tog.
Repeat rows 77-78 2 more times. (13 sts)
Work 6 rows in stockinette.
Bind off all sts.`}
`;
P.cardigan=H('Cardigan','#5c7a4a')+setin.slice(setin.indexOf('piece: Back'),setin.indexOf('piece: Front'))+half('Left',true)+'\n'+half('Right',false)+'\n'+setin.slice(setin.indexOf('piece: Sleeve'))+`
seam: shoulders of Left Front and Right Front to Back
seam: Sleeves into armholes
seam: sides
seam: Sleeve sides
`;
P.band=P.setin.replace('\nseam:',`
piece: Neckband
Cast on 64 sts with B.
Work 6 rows in k2p2 rib.
Bind off all sts.

seam:`)+`seam: Neckband.bottom to Front.neck + Back.neck
seam: Neckband.left to Neckband.right
`;
P.picked=P.setin.replace('\nseam:',`
piece: Neckband
With B, pick up and knit 42 sts from Front.neck, 22 sts from Back.neck. Join in the round.
Work 6 rounds in k2p2 rib.
Bind off all sts.

seam:`);
P.around=P.picked.replace(/pick up and knit 42.*neck\./,'pick up and knit 64 sts around neck.');
P.vest=setin.slice(0,setin.indexOf('piece: Sleeve'))+`seam: shoulders\nseam: sides\n`;
P.round = "title: Four pieces\ngauge: 20 sts 28 rows\nyarn A: #4a7a8c Teal\nyarn B: #f0e4cc Cream\n\npiece: Back\nCast on 60 sts with B.\nWork 8 rows in k2p2 rib.\nWith A, work 46 rows in stockinette. (60 sts)\nRow 55 (RS): bind off 3 sts, k to end.\nRow 56: bind off 3 sts, p to end. (54 sts)\nRow 57: k1, ssk, k to last 3 sts, k2tog, k1.\nRow 58: Purl.\nRepeat rows 57-58 2 more times. (48 sts)\nWork 26 rows in stockinette.\nRow 89: bind off 7 sts, k to end.\nRow 90: bind off 7 sts, p to end.\nRow 91: bind off 6 sts, k to end.\nRow 92: bind off 6 sts, p to end. (22 sts)\nBind off all sts.\n\npiece: Front\nCast on 60 sts with B.\nWork 8 rows in k2p2 rib.\nWith A, work 46 rows in stockinette. (60 sts)\nRow 55 (RS): bind off 3 sts, k to end.\nRow 56: bind off 3 sts, p to end. (54 sts)\nRow 57: k1, ssk, k to last 3 sts, k2tog, k1.\nRow 58: Purl.\nRepeat rows 57-58 2 more times. (48 sts)\nWork 12 rows in stockinette.\n# Neck: the two halves are worked one after the other\nRow 75 (RS): k19, place next 29 sts on holder Right.\nRow 76: p2tog, p to end.\nRow 77: k to last 2 sts, k2tog.\nRow 78: p2tog, p to end.\nRow 79: k to last 2 sts, k2tog.\nRow 80: p2tog, p to end.\nRow 81: k to last 2 sts, k2tog. (13 sts)\nWork 7 rows in stockinette.\nRow 89: bind off 7 sts, k to end.\nRow 90: Purl.\nBind off all sts.\nReturn 29 sts from holder Right to needle.\nRow 75 (RS): bind off 10 sts, k to end. (19 sts)\nRow 76: p to last 2 sts, p2tog.\nRow 77: ssk, k to end.\nRow 78: p to last 2 sts, p2tog.\nRow 79: ssk, k to end.\nRow 80: p to last 2 sts, p2tog.\nRow 81: ssk, k to end. (13 sts)\nWork 8 rows in stockinette.\nRow 90 (WS): bind off 7 sts, p to end.\nRow 91: Knit.\nBind off all sts.\n\npiece: Sleeve (make 2)\nCast on 32 sts with B. Join in the round.\nWork 8 rounds in k2p2 rib.\nWith A, knit 4 rounds.\nRound 13: k1, m1, k to last st, m1, k1.\nRounds 14-18: Knit.\nRepeat rounds 13-18 9 more times. (52 sts)\nBind off all sts.\n\nseam: shoulders of Front to Back\nseam: Sleeves into armholes\nseam: sides\n";
P.bodyround = "title: Four pieces\ngauge: 20 sts 28 rows\nyarn A: #4a7a8c Teal\nyarn B: #f0e4cc Cream\n\npiece: Body\nCast on 120 sts with B. Join in the round.\nWork 8 rounds in k2p2 rib.\nWith A, knit 46 rounds.\nNext round: k60, place next 60 sts on holder Back.\nWork 34 rows in stockinette.\nBind off all sts.\nReturn 60 sts from holder Back to needle.\nWork 34 rows in stockinette.\nBind off all sts.\n\npiece: Sleeve (make 2)\nCast on 32 sts with B.\nWork 8 rows in k2p2 rib.\nWith A, work 4 rows in stockinette.\nRow 13: k1, m1, k to last st, m1, k1.\nRows 14-18: Work in stockinette.\nRepeat rows 13-18 5 more times. (44 sts)\nWork 4 rows in stockinette.\nRow 53 (RS): bind off 3 sts, k to end.\nRow 54: bind off 3 sts, p to end. (38 sts)\nRow 55: k1, ssk, k to last 3 sts, k2tog, k1.\nRow 56: Purl.\nRepeat rows 55-56 9 more times. (18 sts)\nRow 75: bind off 3 sts, k to end.\nRow 76: bind off 3 sts, p to end. (12 sts)\nBind off all sts.\n\nseam: Sleeves into armholes\nseam: shoulders\n";
P.prosepattern = "title: Child's pullover\ngauge: 22 sts 30 rows\nBACK\nUsing 3 1/4mm needles cast on 66 (72: 78) sts. Work 5cm in K1, P1 rib. Change to 4mm needles and st st until work measures 21 (24: 27) cm, ending with a WS row.\nShape armholes: Cast off 4 sts at beg of next 2 rows. Dec 1 st at each end of next and foll 3 alt rows. 50 (56: 62) sts. Cont straight until armholes measure 13 (14: 15) cm ending WS.\nShape shoulders: cast off 7 sts at beg of next 4 rows. Leave rem 22 sts on a holder.\nFRONT\nWork as for back until armhole measures 8 cm. Shape neck: next row K20, turn, leave rem sts on spare needle. Dec 1 st at neck edge on next 6 rows. Work straight to match back shoulder, cast off 7 sts at beg of next RS row and foll alt row. With RS facing slip centre 10 sts to holder, rejoin yarn, work to match reversing shapings.\nSLEEVES (make 2)\nCast on 36 sts. Rib 4 cm. St st, inc 1 st each end of 5th and every foll 6th row until 50 sts. Cont until sleeve measures 22 cm. Shape top: cast off 4 sts at beg next 2 rows, dec 1 st each end of every alt row until 24 sts rem. Cast off 3 sts at beg of next 4 rows. Cast off rem 12.\nNECKBAND\nJoin right shoulder. Pick up and K 14 down left front neck, 10 from holder, 14 up right front neck, 22 from back holder. 60 sts. Work 6 rows K1 P1 rib, cast off in rib.\nJoin left shoulder and neckband, set in sleeves, join side and sleeve seams.\n";
globalThis.PATS=P;if(typeof module!=='undefined')module.exports=P;
})();
