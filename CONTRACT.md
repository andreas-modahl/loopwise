# Loopwise: contract

A knitting simulator web app. Text pattern -> compiled program -> stitch machine (real needle state) -> stitch graph -> cloth physics -> real yarn geometry in 3D, played back stitch by stitch. Claude (in-page `sample` capability) turns ANY written pattern, photo or idea into our pattern language, and the machine checks Claude's work.

Everything is derived from the stitch graph. Nothing is faked per garment: a hat is a hat because its decreases pull it closed.

## Files (all under `app/`, plain scripts, no bundler, no minifying)

| file | owner | exports on `globalThis.KNIT` |
|---|---|---|
| js/language.js | A | `KNIT.compile(text) -> Program` |
| js/machine.js | A | `KNIT.simulate(program, opts?) -> Sim` |
| js/layout.js | B | `KNIT.layout(sim, opts?, onProgress?) -> Layout`, `KNIT.createRelaxer(sim, opts)` |
| js/worker.js | B | web worker: importScripts language, machine, layout |
| js/yarn.js | C | `KNIT.buildYarn(sim, layout, opts) -> YarnGeom` (pure, no THREE) |
| js/viewer.js | C | `KNIT.createViewer(canvasHost) -> Viewer` (uses global THREE r159 UMD) |
| js/library.js | D | `KNIT.library = [{id,name,blurb,tags,text}]` |
| js/ai.js | D | `KNIT.ai` |
| js/chart.js | E | `KNIT.drawChart(...)` |
| js/app.js, index.html, css/app.css | E | the app |

Each file: `(function(){ 'use strict'; const KNIT = globalThis.KNIT = globalThis.KNIT || {}; ... })();`. No imports/exports. Must load under node (`require('./app/js/x.js')`), in a page and in a worker (except viewer/app/chart/ai, which may touch DOM only inside functions). Tests go in `test/<name>.test.js`, run with plain `node` and `assert`. Only touch files you own. ASCII-safe source where possible. Page CSP: scripts only from cdnjs/jsdelivr/unpkg, no fetch to other hosts, no alert/confirm/prompt, no window.open, no native downloads.

## Pattern language ("KnitScript")

Deliberately = ordinary English written patterns, so pasted patterns mostly just work. Case-insensitive, forgiving punctuation, unicode dashes/quotes/× normalised. `#` or `//` at line start = comment (but not hex colours). Example:

```
title: Ribbed beanie
gauge: 20 sts 28 rows
needles: 4 mm
yarn A: #b5342c Brick
yarn B: #f3ead8 Oat

piece: Hat
Cast on 88 sts with A. Join in the round.
Rounds 1-10: *k2, p2; rep from * to end.
Rounds 11-30: Knit.
Round 31: *k9, k2tog; rep from * to end.
Round 32: Knit.
...
Break yarn and draw through remaining sts.

seam: Front.left to Back.right
```

Must support:
- Headers: title, gauge (per 10 cm; also accept `/ 4in`, `per 10 cm`), needles, `yarn X: #hex Name`, notes.
- `piece: Name` starts a new piece (implicit first piece if absent). `Cast on N [sts] [with B]` (also `CO N`). `Join in the round` / `join`. Multiple sentences on one line, separated by `.`.
- `Row|Round|Rnd|R n[-m][, n...] [(RS)|(WS)]: instructions`, `Rows 3 and 5:`, `All even rows:`/`Every WS row:` when a range is being defined or repeated, unnumbered lines `Knit 4 rows`, `Purl 1 round`, `Work 10 rows in stockinette|garter|k1p1 rib|k2p2 rib|seed`, `Repeat rows a-b N [more] times`, `Repeat rows a-b until piece measures X cm|in`, `until N sts remain`, `Knit until piece measures X cm`. Parenthesised stitch counts such as `(88 sts)`, `- 88 sts`, `[88]` at the end of a row are ASSERTIONS: mismatch -> warning with both numbers.
- Within rows: `k`, `p`, `kN`, `pN`, `knit`, `purl`, `k to end`, `k to last N sts`, `k to marker`, `k to N sts before marker`, `*...; rep from * [to end | to last N sts | N times | N more times]`, `*...* x4`, `(...) x N`, `[...] N times`, nesting; `with B` / `k3 A, k2 B` / `A: k3` colour changes; `pm`, `sm`, `rm`, `slip marker`; `turn`; `w&t`, `wrap and turn`; German short rows `ds`/`mds`; `k the knits and p the purls` / `work in pattern as established` / `rib as set`.
- Stitches: k, p, ktbl/k1tbl, ptbl, yo (`yo2` / double yo), kfb, pfb, kfbf, k1-yo-k1 in one st, M1/M1L/M1R/M1P, k2tog, p2tog, k3tog, p3tog, ssk, ssp, sssk, skp / `sl1, k1, psso`, sk2p / `sl1, k2tog, psso`, s2kp / cdd, `kNtog`, sl1 (purlwise default; kwise; wyif/wyib), cables `CnF/CnB` for every even n (C4F..C12B), `n/m LC|RC`, `TnF/TnB` (travelling with purls), `C3F` etc., `mb` / `bobble`, brioche `brk`, `brp`, `sl1yo`, `drop st`, `bo N` / `bind off N` mid row (then continue), `co N` / `cast on N` mid/end row (backward loop).
- Shaping: `place next N sts on holder NAME` / `put ... on hold`, `return N sts from holder NAME to needle` / `resume NAME`, `pick up and knit N sts [along left|right edge | bottom | top | from PIECE.edge | around]`, `Bind off [all sts] [in pattern]`, `three-needle bind off`, `graft` (kitchener) remaining live stitches, `break yarn and draw through`, `i-cord N rows over M sts`.
- `seam: Piece.edge to Piece.edge` with edge = left|right|top|bottom (as seen from RS); may give the same piece twice (tube by seaming).
- An unknown token gives an `error` diagnostic with line/col and a close-match suggestion, then is skipped; never throw.

Program is an AST; the machine expands repeats at run time since they depend on needle state.
`Program = { title, gauge:{sts,rows}, needles, yarns:[{id,name,color}], pieces:[...], seams:[...], notes, diagnostics:[Diag] }`, `Diag = {level:'error'|'warning'|'info', line (1-based), col, len, message, hint?}`. Defaults: gauge 20/28, one yarn A.

## Sim (output of the machine). Struct of arrays, plain typed arrays, transferable.

Stitch ids are in knitting order: id = order in which the loop is made = order along the working yarn. n = count.

```
Sim = {
  n, program: {title,gauge,yarns,...},
  type:   Uint8Array     // KNIT.T enum below
  face:   Int8Array      // +1 knit as seen from RS, -1 purl as seen from RS (a purl worked on WS is +1)
  dir:    Int8Array      // yarn travel seen from RS: -1 right-to-left (RS rows, rounds), +1 left-to-right (WS rows)
  row:    Int32Array     // global course index -> index into rows[]
  col:    Int32Array     // position in course counted from the RIGHT edge as seen from RS
  piece:  Uint16Array
  yarn:   Uint8Array     // index into yarns
  parents: Int32Array(5*n) // -1 padded; loops this stitch was pulled through, topmost (nearest the viewer on RS) first
  prev:   Int32Array     // course neighbour made just before it in the same course (yarn-connected), -1 at a fresh yarn/cast-on start. The first stitch of a round has prev = last stitch of the previous round. After a turn, prev = last stitch before the turn, and TURN flag is set on the new stitch
  consumedBy: Int32Array // id of the stitch that pulled a loop through it, or that bound it off; -1 = still live at the end
  layer:  Int8Array      // cable crossing: +1 passes in front (RS view), -1 passes behind, 0 none
  lean:   Int8Array      // decreases/increases: -1 leans left, +1 leans right (RS view), 0 none
  flags:  Uint16Array    // KNIT.F bits
  srcLine: Int32Array    // 1-based source line
  links:  Int32Array     // pairs (a,b): seams, grafts, joins -> held together. 
  rows: [{piece, label:'Round 12', first, last (stitch ids), side:'RS'|'WS', round:bool, line, count (live sts after), text, shortRow:bool}],
  pieces: [{name, first, last, round:bool, edges:{left:[ids],right:[ids],top:[ids],bottom:[ids]}}],
  ops: Array(n) of short strings as written ('k2tog'), for display,
  diagnostics:[Diag],
  stats:{stitches, rows, maxLive, liveAtEnd, yarnMeters:[per yarn], widthCm, heightCm, minutes}
}
KNIT.T = { KNIT:0, PURL:1, CASTON:2, YO:3, DEC:4, INC:5, SLIP:6, BINDOFF:7, PICKUP:8, BOBBLE:9, WRAP:10, KTBL:11, BRIOCHE:12 }
KNIT.F = { TURN:1, EDGE_L:2, EDGE_R:4, ROUND_START:8, PURLISH:16, SLIPPED_OVER:32, JOIN:64, DRAWN:128, TWISTED:256, CUT:512, PASSED:1024 }
```
- A SLIP does not make a new loop: it keeps the old loop live; it creates NO stitch id, but the loop's consumedBy will simply be a later row. (`stats` and rows still count it.) The working yarn float passes it: next stitch's prev = last actually made stitch. Slipped wraps (w&t) likewise.
- INC such as kfb: two stitches sharing one parent. M1: parent none but flags; parents may list the two neighbours' none -> leave -1 and layout uses prev. YO: no parents.
- DEC: one stitch with 2+ parents. consumedBy set on all.
- BINDOFF: the last loop passed over: the chain stitch lies on top of the edge: a bind-off stitch b has parents [the live stitch it was knit from]; consecutive bind-off stitches are chained through prev.
- Errors in the pattern (not enough stitches, stitches left over in the row, stitches never bound off = info only) -> Diag at that line, then recover sensibly (knit what is there / stop repeat). Never throw, never loop forever; cap at opts.maxStitches (default 60000) with a warning.
- `KNIT.liveAt(sim, k) -> Int32Array`: ids of live loops after stitch k is made, in needle order (from the RS right edge to left; round order for rounds), per active piece.

## Layout

```
KNIT.layout(sim, opts, onProgress(fraction)) -> Layout
Layout = { pos: Float32Array(3n), nrm: Float32Array(3n) (unit, RS outward), up: Float32Array(3n) (unit, wale direction), right: Float32Array(3n) (unit, toward RS-right),
  strain: Float32Array(n) (0 = relaxed, + stretched, - compressed), bounds:{min:[3],max:[3]}, size:{w,h,d} in cm }
```
Units cm, y up, fabric grows +y, RS faces +z for flat pieces; for tubes RS faces outward. Centred on the origin in x/z. Course spacing 10/gauge.sts, wale spacing 10/gauge.rows.
opts: `{mode:'relax'|'hang'|'stretch', quality:0..1, seed}`. Deterministic.
`createRelaxer(sim,opts) -> {step(iterations), layout(), grab(id,[x,y,z]), move([x,y,z]), release()}` for live tugging of the fabric.

Physics: position based dynamics on the stitch graph. Springs: course (prev neighbours in the same course), wale (parent->child), shear, bending along both, links (near zero length). Row by row growth of the initial shape (each new course is placed from its parents), then global relaxation, light inflation for tubes so hats, socks and sleeves are round and closed crowns are domes, self-collision only if cheap. Behaviour to reproduce: 1x1 and 2x2 rib draws in (knit columns forward, purl columns back); garter is short and ridged; stockinette edges curl a little; cables pull in and crossing strands pass over each other using `layer`; slipped stitches tug; yo opens holes; decreases lean; short rows give a heel cup; increases ruffle. Multi piece: unseamed pieces lie side by side; seamed ones start facing each other and get pulled together. 20k stitches in < 6 s in a worker.

## Worker protocol (js/worker.js)
in: `{id, cmd:'run', text, opts}` -> out `{id, type:'progress', stage:'reading'|'knitting'|'shaping', f}`, then `{id, type:'done', sim, layout}`; a second `{id,cmd:'relayout',opts}` re-lays the last sim. `{cmd:'grab',stitch,p}`, `{cmd:'move',p}`, `{cmd:'release'}` stream `{type:'pose', pos, nrm, up, right}` at ~30 Hz until settled. Errors: `{id,type:'error',message}`. Provide `KNIT.createEngine(baseUrl)` in layout.js: uses the Worker when it can, otherwise the main thread (file://), with the same promise API: `engine.run(text, opts, onProgress) -> Promise<{sim,layout}>` (a newer run cancels the older, whose promise rejects with {cancelled:true}), `engine.relayout(opts,onProgress)`, `engine.grab/move/release`, `engine.onPose = fn`.

## YarnGeom
```
KNIT.buildYarn(sim, layout, {pointsPerStitch, radial, radius?}) ->
 { position:Float32Array, normal:Float32Array, uv:Float32Array (u around, v = cm along yarn), color:Float32Array(rgb linear), stitch:Float32Array (id per vertex), index:Uint32Array, indexPerStitch, centre:Float32Array(centreline points), pointsPerStitch }
```
A genuine knitted topology: every stitch is a loop whose legs come up through its parent loop's head and whose head is held by its child. Smooth centreline (Catmull-Rom) through the stitches in yarn order; consecutive stitches joined by the sinker/ connecting strand; a new yarn (prev=-1 or colour change) breaks the tube with tidy caps. Vertices for stitch i are contiguous, constant index count per stitch, so `geometry.setDrawRange(0, k*indexPerStitch)` shows the work after k stitches. Knit face shows Vs, purl face shows bumps; yarn radius from gauge so that the fabric looks full (neighbouring strands almost touch, never a see-through net except at yo).
LOD: choose pointsPerStitch/radial by n so total vertices stay < ~2.5M.

## Viewer
```
v = KNIT.createViewer(hostEl)
v.setModel(sim, layout)   v.setPose(layout)  // same sim, new positions, updates fast
v.setProgress(k)          // fractional: k=12.5 draws half of stitch 12; shows live loops on the needle(s) + needle tips at the working stitch when k<n
v.setColors([hex per yarn]) v.setMode('yarn'|'stitch'|'tension')  v.setView('fit'|'front'|'back'|'top'|'close'|'follow')
v.setTheme({bg, floor, ink})  v.highlightRow(rowIndex|-1)  v.pick(clientX,clientY)->stitch id|-1  v.snapshot()->Promise<Blob png>
v.onPick, v.onGrabStart(id,p), v.onGrabMove(p), v.onGrabEnd ; v.grabEnabled bool   v.resize()  v.dispose()
```
Own orbit controls (mouse, wheel, touch pinch, keyboard). Render on demand, not a constant loop, unless animating. Yarn material: physically plausible wool: plied twist (from uv) as normal/ao perturbation, soft fuzz/sheen rim, contact shadow, soft key light. Needles: wood/metal with tapered tips and knobs (flat) or circular cable (round). WebGL missing -> throws an Error with a plain message.

## AI
`KNIT.ai = { ready():Promise<{ok,images}>, read({text, images}, cb), design({brief, base?}, cb), repair({text, diagnostics}, cb), ask({question, text, sim summary, row, history}, cb) }`; cb `{onStatus(str), onText(str), signal}`.
`read/design/repair` resolve `{text, notes:[string], checks:{errors,warnings,rounds}}` and internally loop: get KnitScript from Claude -> `KNIT.compile` + `KNIT.simulate` -> send diagnostics back (max 3 rounds) -> keep the best version. `ask` streams a plain-text answer and can use tools (get_row, simulate_text, goto_row, propose_edit). Uses `await claude.use("sample")`; absent -> ready().ok false and the UI says so plainly.

## Later additions
Seams by name or part of an edge (`seam: shoulders of Front to Back`, `seam: Sleeve into armhole of Front and Back`, `rows a-b`, `first n sts`); `size:` header; text charts; `viewer.setInsets`; optional `shift` on layouts; worker `{cmd:'drawn'}`.

- **Claude outside claude.ai:** when `window.claude` is absent, `ai.js` uses the server named in `<meta name="loopwise-server">`. `serverSample` gives it the same shape as `sample`, so read, design, repair and ask are unchanged. The protocol is at the top of `server/src/index.js`.
