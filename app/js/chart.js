/* Loopwise: the 2D stitch chart.
 *
 * Charts are drawn the way knitting books draw them: seen from the right side,
 * first row at the bottom, stitch 1 at the right. Row numbers sit at the edge
 * the row starts from (right for RS rows and rounds, left for WS rows).
 *
 *   KNIT.rowSpans(sim)                   -> sim, with first/last of every row filled in
 *   KNIT.chartModel(sim, pieceIndex)      -> grid positions for one piece
 *   KNIT.drawChart(canvas, model, opts)   -> paints the visible window only
 *   KNIT.createChart(host, {onPick})      -> scrolling, zooming chart widget
 *   KNIT.chartKey(model)                  -> [{sym, label}] symbols in use
 *   KNIT.drawSymbol(ctx, sym, x, y, w, h, ink, back)
 *   KNIT.drawThumb(canvas, sim, opts)     -> one small picture of a pattern
 */
(function () {
  'use strict';
  const KNIT = globalThis.KNIT = globalThis.KNIT || {};

  // Same numbers as KNIT.T in the contract; read from there when it is loaded.
  const T = () => KNIT.T || {
    KNIT: 0, PURL: 1, CASTON: 2, YO: 3, DEC: 4, INC: 5, SLIP: 6, BINDOFF: 7,
    PICKUP: 8, BOBBLE: 9, WRAP: 10, KTBL: 11, BRIOCHE: 12
  };

  const LABELS = {
    k: 'Knit on the right side, purl on the wrong side',
    p: 'Purl on the right side, knit on the wrong side',
    co: 'Cast on', yo: 'Yarn over', k2tog: 'Knit 2 together, leans right',
    ssk: 'Slip, slip, knit, leans left', p2tog: 'Purl 2 together', ssp: 'Slip, slip, purl',
    cdd: 'Centred double decrease', k3tog: 'Knit 3 together, leans right',
    sssk: 'Double decrease, leans left', dec: 'Several stitches together',
    m1l: 'Make 1, leans left', m1r: 'Make 1, leans right', m1: 'Make 1',
    kfb: 'Increase in one stitch', sl: 'Slipped stitch', bo: 'Bind off',
    pu: 'Pick up and knit', mb: 'Bobble', w: 'Wrapped stitch', tbl: 'Through the back loop',
    ptbl: 'Purl through the back loop', brk: 'Brioche stitch',
    cableF: 'Cable, front strand leans left', cableB: 'Cable, front strand leans right'
  };

  /** The chart symbol for one stitch. */
  function symbolOf(sim, id) {
    const t = T(), type = sim.type[id], face = sim.face[id], op = String((sim.ops && sim.ops[id]) || '').toLowerCase();
    if (sim.layer && sim.layer[id] && type !== t.DEC) return 'cable';
    switch (type) {
      case t.CASTON: return 'co';
      case t.YO: return 'yo';
      case t.BINDOFF: return 'bo';
      case t.PICKUP: return 'pu';
      case t.BOBBLE: return 'mb';
      case t.WRAP: return 'w';
      case t.SLIP: return 'sl';
      case t.BRIOCHE: return 'brk';
      case t.KTBL: return face < 0 ? 'ptbl' : 'tbl';
      case t.INC:
        if (/m1|make/.test(op)) return sim.lean[id] < 0 ? 'm1l' : sim.lean[id] > 0 ? 'm1r' : 'm1';
        return 'kfb';
      case t.DEC: {
        let parents = 0;
        for (let j = 0; j < 5; j++) if (sim.parents[5 * id + j] >= 0) parents++;
        const lean = sim.lean[id];
        if (parents > 3) return 'dec';
        if (parents === 3) return lean > 0 ? 'k3tog' : lean < 0 ? 'sssk' : 'cdd';
        if (face < 0) return lean < 0 ? 'ssp' : 'p2tog';
        return lean < 0 ? 'ssk' : 'k2tog';
      }
      default: return face < 0 ? 'p' : 'k';
    }
  }

  /** How many stitches one cable crossing spans, read from its written name. */
  function cableSpan(op) {
    const s = String(op || '');
    let m = /(\d+)\s*\/\s*(\d+)(?:\s*\/\s*(\d+))?/.exec(s);
    if (m) return +m[1] + +m[2] + (m[3] ? +m[3] : 0);
    m = /[ct]\s*(\d+)/i.exec(s);
    return m ? +m[1] : 0;
  }

  /**
   * Make sure every row knows its first and last stitch. The stitches are the
   * authority (sim.row); a row that made none, all slipped, keeps last < first.
   */
  function rowSpans(sim) {
    const first = new Int32Array(sim.rows.length).fill(-1), last = new Int32Array(sim.rows.length).fill(-1);
    for (let id = 0; id < sim.n; id++) { const r = sim.row[id]; if (first[r] < 0) first[r] = id; last[r] = id; }
    let at = 0;
    sim.rows.forEach((r, i) => {
      r.first = first[i] < 0 ? at : first[i];
      r.last = first[i] < 0 ? at - 1 : last[i];
      at = r.last + 1;
    });
    return sim;
  }

  /**
   * Lay one piece out on an integer grid. `col` counts from the right edge, so
   * a decrease at the right edge would shift every later row; each row is slid
   * sideways by the median distance to the stitches it was worked into, which
   * keeps columns of stitches standing above each other.
   */
  function chartModel(sim, piece) {
    piece = piece || 0;
    const t = T(), X = new Map(), rows = [];
    rowSpans(sim);
    let minX = Infinity, maxX = -Infinity, prevRow = null;
    sim.rows.forEach((r, index) => {
      if (r.piece !== piece || r.last < r.first || r.first < 0) return;
      const ids = [], diffs = [];
      for (let id = r.first; id <= r.last && id < sim.n; id++) {
        if (sim.row[id] !== index) continue;
        ids.push(id);
        if (sim.type[id] === t.PICKUP) continue;
        let sum = 0, c = 0;
        for (let j = 0; j < 5; j++) {
          const p = sim.parents[5 * id + j];
          if (p >= 0 && X.has(p)) { sum += X.get(p); c++; }
        }
        if (c) diffs.push(sum / c - sim.col[id]);
      }
      if (!ids.length) return;
      let lo = Infinity, hi = -Infinity;
      for (const id of ids) { const c = sim.col[id]; if (c < lo) lo = c; if (c > hi) hi = c; }
      let shift = 0;
      if (diffs.length) {
        diffs.sort((a, b) => a - b);
        shift = Math.round(diffs[diffs.length >> 1]);
      } else if (prevRow) {
        shift = Math.round((prevRow.lo + prevRow.hi) / 2 - (lo + hi) / 2);
      }
      const cells = [], seen = new Set();
      for (const id of ids) {
        const c = sim.col[id], x = c + shift;
        X.set(id, x);
        // Two stitches can share a column after a mid-row turn; keep the later one.
        if (seen.has(c)) { const at = cells.findIndex(q => q.x === x); if (at >= 0) cells.splice(at, 1); }
        seen.add(c);
        cells.push({ id, x, sym: symbolOf(sim, id), yarn: sim.yarn[id], n: 1, at: 0 });
      }
      // A slip makes no new stitch, so it shows up as a hole in the columns.
      const from = r.shortRow ? lo : 0;
      const to = r.shortRow || sim.type[ids[ids.length - 1]] === t.BINDOFF ? hi : Math.max(hi, (r.count || 0) - 1);
      if (to - from < 4000) for (let c = from; c <= to; c++) {
        if (seen.has(c)) continue;
        const x = c + shift, below = prevRow && prevRow.byX.get(x);
        cells.push({ id: -1, x, sym: 'sl', yarn: below ? below.yarn : sim.yarn[ids[0]], n: 1, at: 0 });
      }
      cells.sort((a, b) => a.x - b.x);
      groupCables(sim, cells);
      const byX = new Map(cells.map(c => [c.x, c]));
      const row = {
        index, cells, byX, first: r.first, last: r.last, label: r.label, side: r.side, round: !!r.round,
        number: numberOf(r.label), lo: cells[0].x, hi: cells[cells.length - 1].x
      };
      if (row.lo < minX) minX = row.lo;
      if (row.hi > maxX) maxX = row.hi;
      rows.push(row);
      prevRow = row;
    });
    if (!rows.length) { minX = 0; maxX = 0; }
    const rowAt = new Map(rows.map((r, i) => [r.index, i]));
    const g = (sim.program && sim.program.gauge) || {};
    const ratio = Math.max(0.68, Math.min(1, (g.sts || 20) / (g.rows || 28)));
    // Only flat knitting has row numbers on the left, so rounds get that room back.
    const gutterLeft = rows.some(r => r.side === 'WS' && !r.round) ? 48 : 18;
    return { sim, piece, rows, rowAt, minX, maxX, cols: maxX - minX + 1, ratio, gutterLeft };
  }

  function numberOf(label) {
    const m = /(\d+)/.exec(label || '');
    return m ? m[1] : '';
  }

  /** Mark runs of crossed stitches as one symbol that spans several cells. */
  function groupCables(sim, cells) {
    for (let i = 0; i < cells.length; i++) {
      if (cells[i].sym !== 'cable') continue;
      const op = sim.ops && sim.ops[cells[i].id];
      let end = i + 1;
      const want = cableSpan(op) || 99;
      while (end < cells.length && end - i < want && cells[end].sym === 'cable' &&
        cells[end].x === cells[end - 1].x + 1 && (sim.ops && sim.ops[cells[end].id]) === op) end++;
      const group = cells.slice(i, end), n = group.length;
      // Cells run right to left, so a front strand at the high end leans left.
      const front = group.map(c => sim.layer[c.id] > 0);
      const nf = front.filter(Boolean).length;
      let at = 0;
      for (let j = 0; j < n; j++) if (front[j]) at += j;
      const leansLeft = nf ? at / nf > (n - 1) / 2 : true;
      group.forEach((c, j) => {
        c.n = n; c.at = j; c.front = front[j]; c.sym = leansLeft ? 'cableF' : 'cableB';
        c.purl = sim.face[c.id] < 0; c.nf = nf;
      });
      i = end - 1;
    }
  }

  /* ---------------------------------------------------------------- drawing */

  function drawSymbol(ctx, sym, x, y, w, h, ink, back) {
    const cx = x + w / 2, cy = y + h / 2, r = Math.min(w, h) * 0.3;
    ctx.strokeStyle = ink; ctx.fillStyle = ink;
    ctx.lineWidth = Math.max(1.2, Math.min(w, h) * 0.09);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const line = (...p) => {
      ctx.beginPath(); ctx.moveTo(cx + p[0] * r, cy + p[1] * r);
      for (let i = 2; i < p.length; i += 2) ctx.lineTo(cx + p[i] * r, cy + p[i + 1] * r);
      ctx.stroke();
    };
    const ring = (rx, ry, ox, oy) => { ctx.beginPath(); ctx.ellipse(cx + (ox || 0) * r, cy + (oy || 0) * r, rx * r, ry * r, 0, 0, 7); ctx.stroke(); };
    const dot = (s, ox, oy) => { ctx.beginPath(); ctx.arc(cx + (ox || 0) * r, cy + (oy || 0) * r, s * r, 0, 7); ctx.fill(); };
    switch (sym) {
      case 'k': break;
      case 'p': dot(0.36); break;
      case 'co': line(-1, 0.75, 1, 0.75); break;
      case 'yo': ring(0.85, 0.85); break;
      case 'k2tog': line(-0.85, 1, 0.85, -1); break;
      case 'ssk': line(0.85, 1, -0.85, -1); break;
      case 'p2tog': line(-0.85, 1, 0.85, -1); dot(0.26, -0.55, -0.5); break;
      case 'ssp': line(0.85, 1, -0.85, -1); dot(0.26, 0.55, -0.5); break;
      case 'cdd': line(-0.95, 1, 0, -1, 0.95, 1); line(0, -1, 0, 1); break;
      case 'k3tog': line(-0.95, 1, 0.7, -1, 0.95, 1); line(0.7, -1, 0, 1); break;
      case 'sssk': line(-0.95, 1, -0.7, -1, 0.95, 1); line(-0.7, -1, 0, 1); break;
      case 'dec': line(-1, 1, 0, -1, 1, 1, -1, 1); break;
      case 'm1l': line(0.2, 1, 0.2, -0.9); line(0.2, 0.4, -0.85, -0.5); break;
      case 'm1r': line(-0.2, 1, -0.2, -0.9); line(-0.2, 0.4, 0.85, -0.5); break;
      case 'm1': line(-0.85, 1, -0.85, -0.9, 0, 0.3, 0.85, -0.9, 0.85, 1); break;
      case 'kfb': line(-0.75, -0.9, 0, 0.1, 0.75, -0.9); line(0, 0.1, 0, 1); break;
      case 'sl': line(-0.8, -0.85, 0, 0.95, 0.8, -0.85); break;
      case 'bo': ctx.fillRect(x + w * 0.16, cy - r * 0.28, w * 0.68, r * 0.56); break;
      case 'pu': line(-0.8, 0.8, 0.8, 0.8); line(0, 0.8, 0, -0.9); line(-0.5, -0.35, 0, -0.9, 0.5, -0.35); break;
      case 'mb': dot(0.9); break;
      case 'w': line(-0.9, -0.7, -0.45, 0.9, 0, -0.3, 0.45, 0.9, 0.9, -0.7); break;
      case 'ptbl':
      case 'tbl': ring(0.5, 0.55, 0, -0.45); line(-0.3, 0.05, 0.7, 1); line(0.3, 0.05, -0.7, 1); if (sym === 'ptbl') dot(0.2, 0, 0.9); break;
      case 'brk': line(0, -1, 0, 1); line(-0.75, -0.2, 0, -1, 0.75, -0.2); break;
      case 'cableF': case 'cableB': drawCable(ctx, x, y, w, h, { n: 2, nf: 1, left: sym === 'cableF' }, ink, back); break;
      default: line(-1, 0, 1, 0);
    }
  }

  /** One crossing over n cells: the back strand first, then the front strand over a halo. */
  function drawCable(ctx, x, y, w, h, c, ink, back) {
    const cw = w / c.n, nf = Math.max(1, Math.min(c.n - 1, c.nf)), nb = c.n - nf;
    const top = y + h * 0.1, bot = y + h * 0.9;
    ctx.lineCap = 'butt';
    const strand = (count, fromCell, toCell, front) => {
      for (const edge of count > 1 ? [0.25, count - 0.25] : [0.5]) {
        const x0 = x + (fromCell + edge) * cw, x1 = x + (toCell + edge) * cw;
        const path = () => { ctx.beginPath(); ctx.moveTo(x0, bot); ctx.lineTo(x1, top); ctx.stroke(); };
        if (front && back) { ctx.strokeStyle = back; ctx.lineWidth = Math.max(5, h * 0.34); path(); }
      }
      for (const edge of count > 1 ? [0.25, count - 0.25] : [0.5]) {
        ctx.strokeStyle = ink; ctx.lineWidth = Math.max(1.3, h * 0.09);
        ctx.beginPath(); ctx.moveTo(x + (fromCell + edge) * cw, bot); ctx.lineTo(x + (toCell + edge) * cw, top); ctx.stroke();
      }
    };
    if (c.left) { strand(nb, 0, nf, false); strand(nf, nb, 0, true); }
    else { strand(nb, nf, 0, false); strand(nf, 0, nb, true); }
  }

  function rgb(hex) {
    let s = String(hex || '#ffffff').replace('#', '');
    if (s.length === 3) s = s.replace(/./g, '$&$&');
    const v = parseInt(s, 16) || 0;
    return [v >> 16 & 255, v >> 8 & 255, v & 255];
  }
  function luminance(hex) {
    const [r, g, b] = rgb(hex).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  const DEFAULT_THEME = { paper: '#ffffff', ink: '#2b1022', line: '#d9bfc6', heavy: '#a5808f', accent: '#2a45f0', text: '#2b1022', gutter: '#ecb9b3' };

  /**
   * Paint the part of the chart that is visible.
   * opts: {width, height, scrollX, scrollY, cell, k, colors:[hex], theme, dpr}
   */
  function drawChart(canvas, model, opts) {
    const o = opts || {}, W = o.width || canvas.clientWidth || 300, H = o.height || canvas.clientHeight || 200;
    const dpr = o.dpr || Math.min(2, globalThis.devicePixelRatio || 1);
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    }
    const ctx = canvas.getContext('2d'), th = Object.assign({}, DEFAULT_THEME, o.theme);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!model || !model.rows.length) return;
    const cw = o.cell || 24, ch = Math.round(cw * model.ratio), gut = 48, gutL = model.gutterLeft;
    const sx = o.scrollX || 0, sy = o.scrollY || 0, k = o.k == null ? Infinity : o.k;
    const R = model.rows.length, colors = o.colors || [], tinted = new Set(colors.map(String)).size > 1;
    const left = gutL - sx, rowY = i => 8 + (R - 1 - i) * ch - sy;
    const iTop = Math.min(R - 1, Math.floor(R - 1 - (sy - 8 - ch) / ch)), iBot = Math.max(0, Math.ceil(R - 1 - (sy + H) / ch) - 1);
    const colX = x => left + (model.maxX - x) * cw;
    const detail = cw >= 11, current = currentRow(model, k);

    for (let i = iBot; i <= iTop; i++) {
      const row = model.rows[i], y = rowY(i);
      for (const c of row.cells) {
        const x = colX(c.x);
        if (x > W || x + cw < 0) continue;
        const done = c.id >= 0 ? c.id < k : row.first < k;
        const hex = tinted && colors[c.yarn] ? colors[c.yarn] : th.paper;
        ctx.globalAlpha = done ? 1 : 0.42;
        ctx.fillStyle = hex;
        ctx.fillRect(x, y, cw, ch);
        if (!detail) { // too small for symbols: shade purl bumps and holes instead
          if (c.sym === 'p' || c.sym === 'yo' || c.n > 1) { ctx.fillStyle = luminance(hex) > 0.4 ? 'rgba(43,16,34,.28)' : 'rgba(255,255,255,.3)'; ctx.fillRect(x, y, cw, ch); }
          continue;
        }
        ctx.strokeStyle = th.line; ctx.lineWidth = 1;
        ctx.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, cw, ch);
        const ink = luminance(hex) > 0.36 ? '#2b1022' : '#ffffff';
        if (c.n > 1) {
          if (c.at === c.n - 1) { // leftmost cell on screen: paint the whole crossing once
            ctx.fillStyle = hex; ctx.fillRect(x + 1, y + 1, cw * c.n - 1, ch - 1);
            drawCable(ctx, x, y, cw * c.n, ch, { n: c.n, nf: c.nf, left: c.sym === 'cableF' }, ink, hex);
          }
        } else drawSymbol(ctx, c.sym, x, y, cw, ch, ink, hex);
      }
    }
    ctx.globalAlpha = 1;

    // A heavier line every ten stitches, counted from the right.
    if (detail) {
      ctx.strokeStyle = th.heavy; ctx.lineWidth = 1.5;
      for (let c = 10; c < model.cols; c += 10) {
        const x = colX(model.minX + c - 1);
        if (x < 0 || x > W) continue;
        for (let i = iBot; i <= iTop; i++) {
          const row = model.rows[i];
          if (row.lo > model.minX + c || row.hi < model.minX + c - 1) continue;
          ctx.beginPath(); ctx.moveTo(x, rowY(i)); ctx.lineTo(x, rowY(i) + ch); ctx.stroke();
        }
      }
    }

    if (current >= 0) {
      const row = model.rows[current], y = rowY(current), x0 = colX(row.hi), x1 = colX(row.lo) + cw;
      ctx.strokeStyle = th.accent; ctx.lineWidth = 3;
      ctx.strokeRect(x0 - 1.5, y - 1.5, x1 - x0 + 3, ch + 3);
      const id = Math.min(row.last, Math.max(row.first, Math.ceil(k) - 1));
      const cell = row.cells.find(c => c.id === id);
      if (cell && k <= row.last) { ctx.fillStyle = th.accent; ctx.globalAlpha = 0.28; ctx.fillRect(colX(cell.x), y, cw, ch); ctx.globalAlpha = 1; }
    }

    // Row numbers stay in view at both edges.
    const gl = Math.max(gutL - 4, colX(model.maxX) - 6), gr = Math.min(W - gut + 4, colX(model.minX) + cw + 6);
    ctx.fillStyle = th.gutter;
    ctx.fillRect(0, 0, gl, H); ctx.fillRect(gr, 0, W - gr, H);
    // In flat knitting the numbers alternate between the edges, so each side has twice the room.
    const flat = model.gutterLeft > 20 ? 1 : 0, every = Math.max(1, Math.ceil(17 / (ch << flat)));
    ctx.textBaseline = 'middle';
    for (let i = iBot; i <= iTop; i++) {
      const row = model.rows[i], on = i === current;
      if (!on && ((i >> flat) % every || current >= 0 && Math.abs(i - current) < every << flat && (!flat || (i - current) % 2 === 0))) continue;
      const wrong = row.side === 'WS' && !row.round;
      const text = row.number || (i === 0 ? 'CO' : '');
      if (!text) continue;
      ctx.font = (on ? '700 ' : '500 ') + '13px Figtree, system-ui, sans-serif';
      ctx.fillStyle = on ? th.accent : th.text;
      ctx.textAlign = wrong ? 'right' : 'left';
      ctx.fillText(text, wrong ? gl - 6 : gr + 6, rowY(i) + ch / 2 + 0.5);
    }
  }

  /** Index into model.rows of the row being worked after k stitches, or -1. */
  function currentRow(model, k) {
    if (!isFinite(k) || k <= 0) return -1;
    const id = Math.ceil(k) - 1;
    let lo = 0, hi = model.rows.length - 1;
    while (lo <= hi) {
      const m = lo + hi >> 1, r = model.rows[m];
      if (id < r.first) hi = m - 1; else if (id > r.last) lo = m + 1; else return m;
    }
    return -1;
  }

  function chartKey(model) {
    const used = new Set();
    for (const r of model.rows) for (const c of r.cells) used.add(c.sym);
    return Object.keys(LABELS).filter(s => used.has(s)).map(sym => ({ sym, label: LABELS[sym] }));
  }

  /* ----------------------------------------------------------------- widget */

  /**
   * A scrolling chart. The scroller holds an empty spacer of the full size and
   * the canvas only ever covers the visible window, so size does not matter.
   */
  function createChart(host, options) {
    const opt = options || {}, doc = host.ownerDocument;
    const canvas = doc.createElement('canvas'), scroller = doc.createElement('div'), spacer = doc.createElement('div');
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    scroller.style.cssText = 'position:absolute;inset:0;overflow:auto;overscroll-behavior:contain';
    canvas.style.cssText = 'position:absolute;inset:0;pointer-events:none';
    scroller.tabIndex = 0;
    scroller.setAttribute('role', 'group');
    scroller.append(spacer); host.append(scroller, canvas);
    const GUT = 48;
    let model = null, cell = 24, k = Infinity, theme = {}, colors = [], raf = 0, fitted = true, dead = false;

    const draw = () => {
      raf = 0;
      if (dead || !scroller.clientWidth) return;
      const w = scroller.clientWidth, h = scroller.clientHeight;
      canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
      const wide = contentWidth(), inset = Math.max(0, (w - wide) / 2);
      drawChart(canvas, model, {
        width: w, height: h, cell, k, theme, colors,
        scrollX: scroller.scrollLeft - inset, scrollY: scroller.scrollTop - insetY()
      });
    };
    const queue = () => { if (!raf) raf = requestAnimationFrame(draw); };
    const rowH = () => Math.round(cell * (model ? model.ratio : 1));
    const contentWidth = () => (model ? model.cols * cell + model.gutterLeft : 0) + GUT;
    const contentHeight = () => (model ? model.rows.length * rowH() : 0) + 16;
    const insetY = () => Math.max(0, (scroller.clientHeight - contentHeight()) / 2);
    const size = () => { spacer.style.width = contentWidth() + 'px'; spacer.style.height = contentHeight() + 'px'; queue(); };

    function fit() {
      if (!model || !scroller.clientWidth) return;
      const byW = (scroller.clientWidth - GUT - model.gutterLeft) / model.cols, byH = (scroller.clientHeight - 16) / (model.rows.length * model.ratio);
      // Small swatches are shown whole; big pieces open at a size you can read.
      cell = Math.max(18, Math.min(34, Math.floor(Math.min(byW, byH))));
      fitted = true; size(); reveal(true);
    }
    function zoom(f, px, py) {
      if (!model) return;
      const next = Math.max(4, Math.min(56, Math.round(cell * f) === cell ? cell + (f > 1 ? 1 : -1) : Math.round(cell * f)));
      if (next === cell) return;
      const x = px == null ? scroller.clientWidth / 2 : px, y = py == null ? scroller.clientHeight / 2 : py, s = next / cell;
      const X = (scroller.scrollLeft + x - model.gutterLeft) * s + model.gutterLeft - x, Y = (scroller.scrollTop + y) * s - y;
      cell = next; fitted = false; size();
      scroller.scrollLeft = X; scroller.scrollTop = Y;
    }
    /** Bring the current row (and stitch) into view. */
    function reveal(centre) {
      if (!model || !model.rows.length) return;
      let i = currentRow(model, k);
      if (i < 0) { if (!centre) return; i = isFinite(k) && k <= 0 ? 0 : model.rows.length - 1; }
      const h = rowH(), y = 8 + (model.rows.length - 1 - i) * h, view = scroller.clientHeight;
      if (centre || y < scroller.scrollTop + h || y + 2 * h > scroller.scrollTop + view) scroller.scrollTop = y - view / 2;
      const row = model.rows[i], c = row.cells.find(q => q.id === Math.ceil(k) - 1) || row.cells[row.cells.length >> 1];
      const x = model.gutterLeft + (model.maxX - c.x) * cell, w = scroller.clientWidth;
      if (centre || x < scroller.scrollLeft + model.gutterLeft + cell || x + cell > scroller.scrollLeft + w - GUT) scroller.scrollLeft = x - w / 2;
      queue();
    }
    function hit(ev) {
      if (!model) return null;
      const b = scroller.getBoundingClientRect(), inset = Math.max(0, (scroller.clientWidth - contentWidth()) / 2);
      const x = ev.clientX - b.left + scroller.scrollLeft - inset - model.gutterLeft, y = ev.clientY - b.top + scroller.scrollTop - insetY() - 8;
      const i = model.rows.length - 1 - Math.floor(y / rowH()), row = model.rows[i];
      return row ? { row, cell: row.byX.get(model.maxX - Math.floor(x / cell)) || null } : null;
    }
    const onClick = ev => { const at = hit(ev); if (at && opt.onPick) opt.onPick(at.cell && at.cell.id >= 0 ? at.cell.id : at.row.last, at.row.index); };
    const onWheel = ev => {
      if (!ev.ctrlKey && !ev.metaKey) return;
      ev.preventDefault();
      const b = scroller.getBoundingClientRect();
      zoom(Math.exp(-ev.deltaY * 0.004), ev.clientX - b.left, ev.clientY - b.top);
    };
    // Two-finger pinch; one finger keeps the browser's own scrolling.
    let pinch = 0;
    const spread = e => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    const onTouch = ev => {
      if (ev.touches.length !== 2) { pinch = 0; return; }
      ev.preventDefault();
      const d = spread(ev);
      if (!pinch) { pinch = d; return; }
      if (Math.abs(d / pinch - 1) < 0.06) return;
      const b = scroller.getBoundingClientRect();
      zoom(d / pinch, (ev.touches[0].clientX + ev.touches[1].clientX) / 2 - b.left, (ev.touches[0].clientY + ev.touches[1].clientY) / 2 - b.top);
      pinch = d;
    };
    const onKey = ev => {
      if (ev.key === '+' || ev.key === '=') { zoom(1.25); ev.preventDefault(); }
      else if (ev.key === '-') { zoom(0.8); ev.preventDefault(); }
      else if (ev.key === '0') { fit(); ev.preventDefault(); }
    };
    scroller.addEventListener('scroll', queue, { passive: true });
    scroller.addEventListener('click', onClick);
    scroller.addEventListener('wheel', onWheel, { passive: false });
    scroller.addEventListener('touchstart', onTouch, { passive: false });
    scroller.addEventListener('touchmove', onTouch, { passive: false });
    scroller.addEventListener('keydown', onKey);
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (fitted) fit(); else queue(); }) : null;
    if (ro) ro.observe(scroller);

    return {
      setModel(m, keepView) {
        model = m;
        scroller.setAttribute('aria-label', m && m.rows.length
          ? 'Stitch chart, ' + m.cols + ' stitches wide and ' + m.rows.length + ' rows tall. Plus and minus zoom, arrow keys scroll.' : 'Stitch chart, empty');
        if (keepView && !fitted) size(); else fit();
      },
      setProgress(v, follow) { k = v; if (follow) reveal(false); else queue(); },
      setTheme(t) { theme = t || {}; queue(); },
      setColors(c) { colors = c || []; queue(); },
      zoomIn() { zoom(1.25); }, zoomOut() { zoom(0.8); }, fit, reveal, redraw: queue,
      get model() { return model; },
      dispose() { dead = true; if (ro) ro.disconnect(); if (raf) cancelAnimationFrame(raf); scroller.remove(); canvas.remove(); }
    };
  }

  /** A small picture of a whole pattern: every stitch one block of its yarn colour. */
  function drawThumb(canvas, sim, opts) {
    const o = opts || {}, dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    const W = o.width || canvas.clientWidth || 160, H = o.height || canvas.clientHeight || 120;
    canvas.width = W * dpr; canvas.height = H * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const colors = ((sim.program && sim.program.yarns) || []).map(y => y.color);
    const models = sim.pieces.slice(0, 4).map((_, i) => chartModel(sim, i)).filter(m => m.rows.length);
    if (!models.length) return;
    const gap = 3, cols = models.reduce((s, m) => s + m.cols + gap, -gap), rows = Math.max(...models.map(m => m.rows.length * m.ratio));
    const s = Math.min((W - 16) / cols, (H - 16) / rows, 14);
    let x0 = (W - cols * s) / 2;
    for (const m of models) {
      const ch = s * m.ratio, y0 = (H + m.rows.length * ch) / 2;
      m.rows.forEach((row, i) => {
        for (const c of row.cells) {
          const hex = colors[c.yarn] || '#f3ead8', x = x0 + (m.maxX - c.x) * s, y = y0 - (i + 1) * ch;
          ctx.fillStyle = hex; ctx.fillRect(x, y, s + 0.4, ch + 0.4);
          const dark = luminance(hex) < 0.12;
          let a = 0;
          if (c.sym === 'p') a = 0.26; else if (c.sym === 'yo') a = 0.6; else if (c.n > 1) a = c.front ? -0.3 : 0.32;
          if (a) { ctx.fillStyle = (a > 0) !== dark ? 'rgba(43,16,34,' + Math.abs(a) + ')' : 'rgba(255,255,255,' + Math.abs(a) + ')'; ctx.fillRect(x, y, s + 0.4, ch + 0.4); }
        }
      });
      x0 += (m.cols + gap) * s;
    }
  }

  Object.assign(KNIT, { rowSpans, chartModel, drawChart, createChart, chartKey, drawSymbol, drawThumb });
})();
