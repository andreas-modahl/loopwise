# Loopwise

A knitting simulator that runs in the browser. Paste a written pattern and watch it being knitted stitch by stitch in 3D yarn.

**Try it: https://andreas-modahl.github.io/loopwise/**

The shape is never faked per garment. A pattern is read into rows, a stitch machine works every loop on virtual needles, and cloth physics shapes the result, so decreases close a hat and short rows turn a heel.

## What it does

- Reads ordinary English patterns: repeats, cables, lace, colourwork, short rows, holders, picking up, grafting, charts, several sizes, and garments sewn from pieces
- Points out rows that do not add up, on the right line
- Plays the knitting back stitch by stitch, with needles, live loops and working yarn
- Shows a stitch chart, size and yarn estimates, and a knit-along mode that remembers your row
- Comes with 23 patterns

## Claude features

Reading patterns in other languages, photos and PDFs, designing from a description, and answering questions use Claude. Visitors need no account or key: the page asks a small server in [`server/`](server/README.md), which holds the API key and keeps to a spending limit. Without that server, or when the limit is reached, the page says so and everything else works.

## Run it

There is no build step. Serve the `app` folder with any static web server, for example:

    npx serve app

## Code

| File | Job |
|---|---|
| `app/js/language.js` | reads the pattern text |
| `app/js/machine.js` | works the stitches |
| `app/js/layout.js`, `worker.js` | cloth physics |
| `app/js/yarn.js`, `viewer.js` | yarn geometry and 3D view (three.js) |
| `app/js/chart.js`, `app.js` | chart and interface |
| `app/js/ai.js` | Claude features |
| `app/js/library.js` | the patterns |
| `server/` | holds the API key and passes requests to Claude |

`CONTRACT.md` describes how the parts fit together and the pattern language.

## Tests

    npm install --prefix test
    node test/machine.test.js

Each `test/*.test.js` file runs on its own. The `ui` and `viewer` tests need Google Chrome on Windows.

Pushing to `main` publishes the `app` folder to GitHub Pages.
