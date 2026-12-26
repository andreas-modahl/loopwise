/* Loopwise: the app. Wires the pattern text, the simulator, the 3D viewer, the
 * chart and Claude together. All text that comes from patterns, files or Claude
 * is put on the page with textContent, never as markup. */
(function () {
  'use strict';
  const KNIT = globalThis.KNIT = globalThis.KNIT || {};
  if (typeof document === 'undefined') return; // loaded by a test under node

  /* ---------------------------------------------------------------- helpers */
  const $ = id => document.getElementById(id);
  const all = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const num = v => Math.round(v || 0).toLocaleString('en');
  const plural = (n, one, many) => num(n) + ' ' + (n === 1 ? one : many || one + 's');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const small = matchMedia('(max-width: 899px)');

  /** el('p', {class:'x', onclick:f}, 'text', child) with text always escaped. */
  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled') n[k] = v;
      else n.setAttribute(k, v === true ? '' : v);
    }
    n.append(...kids.flat().filter(k => k != null && k !== false));
    return n;
  }
  function icon(name) {
    const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), u = document.createElementNS(NS, 'use');
    s.setAttribute('class', 'i'); s.setAttribute('aria-hidden', 'true'); u.setAttribute('href', '#i-' + name);
    s.append(u); return s;
  }
  const setIcon = (btn, name) => btn.querySelector('use').setAttribute('href', '#i-' + name);
  const press = (btn, on) => btn.setAttribute('aria-pressed', String(!!on));
  const validHex = v => /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : /^#[0-9a-f]{3}$/i.test(v) ? '#' + v.slice(1).replace(/./g, '$&$&').toLowerCase() : '#b9a49a';

  /* ---------------------------------------------------------------- storage */
  const KEY = 'loopwise.v1';
  const store = { saved: [], places: {}, draft: null, speed: 'steady' };
  function takeSaved(old) {
    if (Array.isArray(old.saved)) store.saved = old.saved.filter(p => p && typeof p.text === 'string' && p.id).map(p => Object.assign(p, { name: String(p.name || 'Untitled pattern') }));
    if (old.places && typeof old.places === 'object') store.places = Object.assign({}, old.places);
  }
  try {
    const old = JSON.parse(localStorage.getItem(KEY) || '{}') || {};
    takeSaved(old);
    if (old.draft && typeof old.draft.text === 'string') store.draft = old.draft;
    if (typeof old.speed === 'string') store.speed = old.speed;
  } catch (e) { /* storage is blocked or damaged: start fresh */ }
  // Another tab saved something. Take it over, or the next save here would wipe it out.
  addEventListener('storage', e => {
    if (e.key !== KEY || !e.newValue) return;
    try { takeSaved(JSON.parse(e.newValue) || {}); } catch (err) { return; }
    if ($('library').open) showLibrary();
  });
  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(store)); return true; } catch (e) { return false; }
  }

  /* ------------------------------------------------------------------ state */
  const S = {
    doc: null,            // {id, name, saved?} which pattern is open
    sim: null, layout: null, diags: [],
    k: 0, playing: false, rate: 10,
    stage: '3d', colour: 'yarn', shape: 'relax', piece: 0, tug: false, view: 'fit',
    tab: 'pattern', place: 0, shown: -2, shownRow: -2,
    ai: null, chat: []
  };
  let viewer = null, engine = null, chart = null, viewerError = '', drawError = '', knitError = '', runId = 0, running = null;

  /** Call the viewer, but never let a drawing fault take the page down. */
  function V(method, ...args) {
    if (!viewer || typeof viewer[method] !== 'function') return undefined;
    try { return viewer[method](...args); } catch (e) { console.error('viewer.' + method, e); return undefined; }
  }

  /* ------------------------------------------------------- toast and popovers */
  let toastTimer = 0;
  function toast(text, label, action) {
    $('toast-text').textContent = text;
    const b = $('toast-act');
    b.hidden = !label; b.textContent = label || '';
    b.onclick = () => { $('toast').hidden = true; action(); };
    // A toast inside an open sheet has to live in that sheet to be visible.
    (document.querySelector('dialog[open]') || document.body).append($('toast'));
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, Math.max(label ? 7000 : 3000, text.length * 65));
  }

  /** Open a sheet with its heading in focus. Says no if it was open already. */
  function openSheet(id) {
    if ($(id).open) return false;
    $('toast').hidden = true; // it would be stuck behind the sheet
    $(id).showModal(); $(id + '-h').focus();
    return true;
  }

  function setupPopovers() {
    const buttons = all('.pop > button[aria-controls]');
    const close = except => buttons.forEach(b => { if (b !== except) { b.setAttribute('aria-expanded', 'false'); $(b.getAttribute('aria-controls')).hidden = true; } });
    for (const b of buttons) b.addEventListener('click', () => {
      const menu = $(b.getAttribute('aria-controls')), open = menu.hidden;
      close(b); menu.hidden = !open; b.setAttribute('aria-expanded', String(open));
      if (open) { // keep it on screen on narrow phones
        menu.style.transform = '';
        const r = menu.getBoundingClientRect();
        const dx = r.left < 8 ? 8 - r.left : r.right > innerWidth - 8 ? innerWidth - 8 - r.right : 0;
        if (dx) menu.style.transform = 'translateX(' + dx + 'px)';
      }
    });
    document.addEventListener('pointerdown', e => { if (!e.target.closest('.pop')) close(); });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      const open = buttons.find(b => b.getAttribute('aria-expanded') === 'true');
      if (open) { close(); open.focus(); }
    });
    for (const b of buttons) {
      const menu = $(b.getAttribute('aria-controls'));
      // Focus goes back to the button, or it would be lost with the menu.
      if (menu.classList.contains('list')) menu.addEventListener('click', e => { if (e.target.closest('button')) { close(); b.focus({ preventScroll: true }); } });
      b.parentElement.addEventListener('focusout', e => { if (e.relatedTarget && !b.parentElement.contains(e.relatedTarget)) close(); });
    }
  }

  /* ----------------------------------------------------------------- editor */
  const editor = (() => {
    const text = $('text'), lines = $('lines'), scroll = $('ed-scroll');
    let rows = [], diags = new Map(), current = 0, onChange = () => {}, onLine = () => {};
    // Own undo stack, so that colour changes, fixes and whole new patterns undo too.
    let past = [], future = [], last = { text: '', a: 0, b: 0 }, group = '', stamp = 0;

    function line(i) {
      const no = el('button', { class: 'no', type: 'button', tabindex: '-1' }, String(i + 1));
      no.setAttribute('aria-label', 'Go to line ' + (i + 1) + ' in the simulation');
      no.addEventListener('click', () => onLine(i + 1));
      const tx = el('div', { class: 'tx', 'aria-hidden': 'true' }), root = el('div', { class: 'ln' }, no, tx);
      return { root, tx, text: null, mark: '' };
    }
    function paint() {
      const src = text.value.split('\n');
      while (rows.length < src.length) { const r = line(rows.length); rows.push(r); lines.append(r.root); }
      while (rows.length > src.length) rows.pop().root.remove();
      src.forEach((s, i) => {
        const r = rows[i], ds = diags.get(i + 1) || [], key = ds.map(d => d.level + d.col + ':' + d.len).join();
        if (r.text === s && r.mark === key) return;
        r.text = s; r.mark = key;
        r.root.classList.toggle('error', ds.some(d => d.level === 'error'));
        r.root.classList.toggle('warning', !ds.some(d => d.level === 'error') && ds.some(d => d.level === 'warning'));
        r.tx.replaceChildren();
        let at = 0;
        for (const d of ds.filter(d => d.level !== 'info' && d.len > 0).sort((a, b) => a.col - b.col)) {
          const from = clamp((d.col || 1) - 1, at, s.length), to = clamp(from + d.len, from, s.length);
          if (to <= from) continue;
          r.tx.append(s.slice(at, from), el('mark', { class: d.level }, s.slice(from, to)));
          at = to;
        }
        r.tx.append(s.slice(at) || (at ? '' : '\u200b'));
      });
    }
    function buttons() { $('undo').disabled = !past.length; $('redo').disabled = !future.length; }
    const snap = () => ({ text: text.value, a: text.selectionStart, b: text.selectionEnd, doc: S.doc });
    function record(kind) {
      const now = Date.now();
      if (text.value === last.text) { last = snap(); return; }
      if (!(kind && kind === group && now - stamp < 900 && past.length)) { past.push(last); if (past.length > 300) past.shift(); }
      group = kind; stamp = now; future = []; last = snap(); buttons();
    }
    function restore(from, to) {
      if (!from.length) return;
      to.push(snap()); last = from.pop(); group = '';
      text.value = last.text;
      const other = !!last.doc && last.doc !== S.doc; // undone past opening another pattern
      if (other) setDoc(last.doc);
      text.setSelectionRange(last.a, last.b);
      paint(); buttons(); onChange('undo', other);
    }
    const undo = () => restore(past, future), redo = () => restore(future, past);

    text.addEventListener('input', e => {
      const kind = /^(insertText|deleteContentBackward)$/.test(e.inputType || '') && !/\s/.test(e.data || '') ? e.inputType : '';
      record(kind); paint(); onChange('type');
    });
    text.addEventListener('beforeinput', e => {
      if (e.inputType === 'historyUndo') { e.preventDefault(); undo(); }
      if (e.inputType === 'historyRedo') { e.preventDefault(); redo(); }
    });
    text.addEventListener('keydown', e => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.key === 'Enter') { e.preventDefault(); onLine(text.value.slice(0, text.selectionStart).split('\n').length); return; } // the line numbers, for the keyboard
      const key = e.key.toLowerCase();
      if (key === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      else if (key === 'y') { e.preventDefault(); redo(); }
    });
    $('undo').addEventListener('click', undo);
    $('redo').addEventListener('click', redo);

    function show(n, centre) {
      const r = rows[n - 1];
      if (!r) return;
      const top = r.root.offsetTop, h = r.root.offsetHeight, view = scroll.clientHeight;
      if (centre || top < scroll.scrollTop + 8 || top + h > scroll.scrollTop + view - 8) {
        scroll.scrollTo({ top: Math.max(0, top - view / 2 + h / 2), behavior: calm.matches ? 'auto' : 'smooth' });
      }
    }
    return {
      get value() { return text.value; },
      /** kind groups rapid programmatic edits (dragging in a colour picker). */
      set(v, kind) { text.value = v; record(kind || ''); paint(); },
      /** Load without leaving an undo step (start-up only). */
      load(v) { text.value = v; last = snap(); past = []; future = []; paint(); buttons(); },
      /** A pattern got a new identity by being saved; undoing must not bring the old one back. */
      renamed(from, to) { for (const q of [last, ...past, ...future]) if (q.doc === from) q.doc = to; },
      setDiags(list) {
        diags = new Map();
        for (const d of list) { if (!diags.has(d.line)) diags.set(d.line, []); diags.get(d.line).push(d); }
        paint();
      },
      setCurrent(n, follow) {
        if (n === current && rows[n - 1] && rows[n - 1].root.classList.contains('on')) return;
        if (rows[current - 1]) rows[current - 1].root.classList.remove('on');
        current = n;
        if (rows[n - 1]) { rows[n - 1].root.classList.add('on'); if (follow && document.activeElement !== text) show(n); }
      },
      jump(d) {
        const src = text.value.split('\n');
        let at = 0;
        for (let i = 0; i < d.line - 1 && i < src.length; i++) at += src[i].length + 1;
        const from = at + clamp((d.col || 1) - 1, 0, (src[d.line - 1] || '').length);
        text.focus({ preventScroll: true });
        text.setSelectionRange(from, from + (d.len || 0));
        show(d.line, true);
      },
      show, undo, redo,
      onChange(f) { onChange = f; }, onLine(f) { onLine = f; }
    };
  })();

  /* ------------------------------------------------------------ run pattern */
  let editTimer = 0;
  const STAGES = { reading: 'Reading the pattern', knitting: 'Knitting', shaping: 'Shaping the fabric' };

  function busy(stage, f) {
    $('busy').hidden = stage == null;
    if (stage == null) return;
    $('busy-text').textContent = STAGES[stage] || stage;
    $('busy-bar').style.width = Math.round(clamp(f || 0, 0, 1) * 100) + '%';
  }

  /** Read and knit the text. opts.at: 'keep' | 'end' | 'last-rows' | stitch number. */
  async function run(opts) {
    const o = opts || {}, text = editor.value, id = ++runId;
    clearTimeout(editTimer); editTimer = 0;
    running = o; knitError = '';
    if (o.at !== 'keep') pause();
    let slow = setTimeout(() => { if (id === runId) busy('reading', 0.05); }, 180);
    quickCheck(text);
    try {
      if (!engine) throw new Error(KNIT.compile ? 'The part that shapes the fabric did not load. Reload the page to try again.' : 'The pattern reader did not load. Reload the page to try again.');
      const res = await engine.run(text, { mode: S.shape }, (stage, f) => {
        if (id !== runId) return;
        // Engines may report (stage, f) or one object.
        const st = stage && stage.stage || stage, amount = stage && stage.f != null ? stage.f : f;
        clearTimeout(slow); slow = setTimeout(() => { if (id === runId) busy(st, amount); }, $('busy').hidden ? 180 : 0);
      });
      if (id !== runId) return;
      running = null;
      const wasEnd = !S.sim || S.k >= S.sim.n, toEnd = S.playing && stopAt >= S.sim.n; // as it is now, not when the run began
      S.sim = KNIT.rowSpans ? KNIT.rowSpans(res.sim) : res.sim; S.layout = res.layout; S.simText = text;
      S.diags = tidyDiags(res.sim);
      if (S.playing) stopAt = toEnd ? res.sim.n : Math.min(stopAt, res.sim.n);
      afterRun(o.at === 'keep' ? (wasEnd ? 'end' : S.k) : o.at || 'end', o.at === 'keep');
    } catch (e) {
      if (e && e.cancelled || id !== runId) return;
      console.error(e); running = null;
      S.diags = compileOnly(text);
      showDiags();
      knitError = e && e.message || 'Something went wrong while knitting it.'; stageNotes();
    } finally {
      clearTimeout(slow);
      if (id === runId) busy(null);
    }
  }

  /** Counting stitches takes milliseconds, shaping them takes seconds, so messages do not wait for the fabric. */
  function quickCheck(text) {
    if (!KNIT.compile || !KNIT.simulate) return;
    try {
      const program = KNIT.compile(text), sim = KNIT.simulate(program, { maxStitches: 20000 });
      showSizes(program.sizes);
      if (sim.n >= 20000) return;
      S.diags = tidyDiags(sim); showDiags(sim.n);
      $('sub').textContent = sim.n ? [sizeText(sim), plural(sim.n, 'stitch', 'stitches')].filter(Boolean).join(', ') : 'Nothing cast on yet';
    } catch (e) { console.warn(e); }
  }
  function compileOnly(text) {
    try { return KNIT.compile(text).diagnostics.slice().sort((a, b) => a.line - b.line); } catch (e) { return []; }
  }
  /** The machine repeats the reader's messages; show each one once, in line order. */
  function tidyDiags(sim) {
    const seen = new Set(), rank = { error: 0, warning: 1, info: 2 };
    return [...(sim.diagnostics || []), ...(sim.program && sim.program.diagnostics || [])].filter(d => {
      const key = d.line + '|' + d.message;
      return !seen.has(key) && seen.add(key);
    }).sort((a, b) => a.line - b.line || rank[a.level] - rank[b.level] || a.col - b.col);
  }

  function afterRun(at, sameDoc) {
    const sim = S.sim, n = sim.n;
    buildRowIndex();
    drawError = '';
    if (viewer) {
      try { viewer.setModel(sim, S.layout); } catch (e) { console.error(e); drawError = e && e.message || 'Drawing failed.'; }
      V('setMode', S.colour); V('setColors', yarnColours());
    }
    stageNotes();
    $('seek').max = n;
    S.piece = clamp(S.piece, 0, Math.max(0, sim.pieces.length - 1));
    S.shown = S.shownRow = -2;
    if (S.place > sim.rows.length) S.place = sim.rows.length;
    buildPieces(); buildChart(); drawTicks(); showDiags(); showTitle(); showYarns(); showDetails(); showLegend();
    holdPiece = !!sameDoc && !S.playing;
    if (at === 'last-rows') { // a pattern that was just opened
      if (S.view !== 'follow') { S.view = 'fit'; V('setView', 'fit', true); }
      const from = sim.rows.length > 3 ? startOf(sim.rows.length - 3) : 0;
      if (calm.matches || n < 4) seek(n);
      else { seek(from); play(clamp((n - from) / 9, 4, 160)); }
    } else if (S.playing) show(clamp(S.k, 0, n), true);
    else seek(at === 'end' ? n : at);
    holdPiece = false;
    showAlong();
  }

  /* Some rows make no stitch (all slipped), so row ends are carried forward. */
  let ends = [], starts = [];
  function buildRowIndex() {
    ends = []; starts = [];
    let e = 0;
    for (const r of S.sim.rows) {
      starts.push(e);
      if (r.last >= r.first && r.last >= 0) e = Math.max(e, r.last + 1);
      ends.push(e);
    }
  }
  const startOf = i => starts[clamp(i, 0, starts.length - 1)] || 0;
  const endOf = i => ends[clamp(i, 0, ends.length - 1)] || 0;
  /** Row being worked once k stitches are made (k may be fractional). */
  function rowAt(k) {
    if (!S.sim || !S.sim.n) return -1;
    return S.sim.row[clamp(Math.ceil(k) - 1, 0, S.sim.n - 1)];
  }

  function note(title, text, action) {
    const box = $('stage-note');
    box.hidden = !title;
    if (title) box.replaceChildren(el('strong', null, title), text || '', ...(action ? [el('br'), action] : []));
  }

  /** Whatever keeps the stage from showing the piece, or nothing. Worked out afresh, so no message outlives its cause. */
  function stageNotes() {
    const flat = viewerError || drawError, can = S.sim && S.sim.n;
    if (knitError) note('This pattern could not be knitted', knitError);
    else if (S.stage === '3d' && flat) note(viewerError ? '3D is not available in this browser' : 'This piece could not be drawn in 3D', 'The chart and the row by row text still work.', el('button', { class: 'btn main small', style: 'margin-top:12px', onclick: () => setStage('chart') }, 'Show the chart'));
    else if (S.sim && !can) note('Nothing on the needles yet', 'Start with a line such as: Cast on 20 sts.');
    else if (S.stage === 'chart' && !KNIT.createChart) note('The chart did not load', 'Reload the page to try again.');
    else note(null);
  }

  /* --------------------------------------------------------------- messages */
  function showDiags(stitches) {
    editor.setDiags(S.diags);
    const errors = S.diags.filter(d => d.level === 'error').length, warnings = S.diags.filter(d => d.level === 'warning').length;
    const notes = S.diags.length - errors - warnings, head = $('problems-toggle');
    const parts = [errors && plural(errors, 'problem'), warnings && plural(warnings, 'warning'), !errors && !warnings && notes && plural(notes, 'note')].filter(Boolean);
    $('problems-sum').textContent = parts.length ? parts.join(', ') : (stitches != null ? stitches : S.sim && S.sim.n) ? 'Every stitch adds up' : 'Nothing to check yet';
    head.className = errors ? 'bad' : warnings ? 'warn' : '';
    $('fix').hidden = !(errors || warnings);
    $('problem-list').replaceChildren(...S.diags.slice(0, 80).map(d => el('li', null,
      el('button', { class: d.level, type: 'button', onclick: () => { editor.jump(d); } },
        el('b', null, el('span', { class: 'sr' }, d.level === 'info' ? 'Note, line ' : d.level + ', line '), String(d.line || '')),
        el('span', null, d.message, d.hint ? el('em', null, d.hint) : null)))));
    // Notes alone stay folded; anything wrong opens by itself.
    const open = errors || warnings ? head.dataset.shut !== '1' : head.dataset.open === '1';
    foldDiags(open);
  }
  function foldDiags(open) {
    $('problem-list').hidden = !open || !S.diags.length;
    $('problems-toggle').setAttribute('aria-expanded', String(!!open && !!S.diags.length));
  }

  /* ----------------------------------------------------------- words for ops */
  const WORDS = {
    k: 'Knit', p: 'Purl', knit: 'Knit', purl: 'Purl', yo: 'Yarn over, makes a hole', yo2: 'Double yarn over',
    k2tog: 'Knit 2 together, leans right', p2tog: 'Purl 2 together', k3tog: 'Knit 3 together, leans right', p3tog: 'Purl 3 together',
    ssk: 'Slip, slip, knit together, leans left', ssp: 'Slip, slip, purl together', sssk: 'Slip 3, knit together, leans left',
    skp: 'Slip 1, knit 1, pass slipped stitch over', sk2p: 'Slip 1, knit 2 together, pass slipped stitch over', s2kp: 'Slip 2 together, knit 1, pass both over', cdd: 'Centred double decrease',
    kfb: 'Knit front and back, makes 1', pfb: 'Purl front and back, makes 1', kfbf: 'Knit front, back, front, makes 2',
    m1: 'Make 1 from the strand between', m1l: 'Make 1, leans left', m1r: 'Make 1, leans right', m1p: 'Make 1 purlwise',
    ktbl: 'Knit through the back loop', k1tbl: 'Knit through the back loop', ptbl: 'Purl through the back loop', p1tbl: 'Purl through the back loop',
    sl: 'Slip without working', sl1: 'Slip 1 without working', mb: 'Bobble', bobble: 'Bobble', co: 'Cast on', bo: 'Bind off', pu: 'Pick up and knit',
    brk: 'Brioche knit', brp: 'Brioche purl', sl1yo: 'Slip 1 with a yarn over', 'w&t': 'Wrap and turn', ds: 'Double stitch, German short row', mds: 'Double stitch, German short row',
    pm: 'Place marker', sm: 'Slip marker', rm: 'Remove marker', wyif: 'With yarn in front', wyib: 'With yarn in back'
  };
  function explain(op) {
    const s = String(op || '').toLowerCase().trim();
    if (WORDS[s]) return WORDS[s];
    let m = /^([kp])\s*(\d+)$/.exec(s);
    if (m) return WORDS[m[1]];
    if ((m = /^([kp])(\d+)tog(tbl)?$/.exec(s))) return (m[1] === 'k' ? 'Knit ' : 'Purl ') + m[2] + ' together' + (m[3] ? ' through the back' : '');
    if ((m = /^([ct])(\d+)([fb])$/.exec(s))) {
      const half = Math.floor(m[2] / 2);
      return (m[1] === 'c' ? 'Cable: hold ' : 'Travelling cable: hold ') + (m[1] === 'c' ? half : m[3] === 'f' ? m[2] - 1 : 1) + ' in ' + (m[3] === 'f' ? 'front, leans left' : 'back, leans right');
    }
    if ((m = /^(\d+)\/(\d+)(?:\/\d+)?\s*(lc|rc|lpc|rpc)$/.exec(s))) return 'Cable, ' + m[1] + ' over ' + m[2] + ', leans ' + (m[3][0] === 'l' ? 'left' : 'right');
    if (/^cast|^co\b/.test(s)) return 'Cast on';
    if (/^bind|^bo\b/.test(s)) return 'Bind off';
    if (/^pick|^pu\b/.test(s)) return 'Pick up and knit';
    if (/^sl/.test(s)) return 'Slip without working';
    if (/^bobble|^mb/.test(s)) return 'Bobble';
    return '';
  }

  /* --------------------------------------------------------------- playback */
  const RATES = { slow: 3, steady: 10, brisk: 36, fast: 140 };
  let raf = 0, lastT = 0, playRate = 0, stopAt = Infinity;

  function rate() {
    const v = $('speed').value;
    return v === 'whole' ? Math.max(20, S.sim.n / 24) : RATES[v] || 10;
  }
  /** Play from here. fixed: stitches per second; until: stop at this stitch. */
  function play(fixed, until) {
    if (!S.sim || !S.sim.n) return;
    if (S.k >= S.sim.n) seek(0);
    V('highlightRow', -1);
    S.playing = true; playRate = fixed || 0; stopAt = until || S.sim.n; lastT = 0;
    setIcon($('play'), 'pause'); $('play').setAttribute('aria-label', 'Pause'); speak();
    cancelAnimationFrame(raf); raf = requestAnimationFrame(tick);
  }
  function pause() {
    if (!S.playing) return;
    S.playing = false; cancelAnimationFrame(raf);
    setIcon($('play'), 'play'); $('play').setAttribute('aria-label', 'Play'); speak();
  }
  /** Screen readers hear where a step led, but not every stitch of a film, nor twice what the slider already says. */
  function speak() { $('now-row').setAttribute('aria-live', S.playing || document.activeElement === $('seek') ? 'off' : 'polite'); }
  function tick(t) {
    if (!S.playing) return;
    const dt = lastT ? Math.min(0.1, (t - lastT) / 1000) : 0;
    lastT = t;
    const k = Math.min(stopAt, S.k + dt * (playRate || rate()));
    show(k, true);
    if (k >= stopAt) { pause(); if (S.k >= S.sim.n) show(S.sim.n, true); return; }
    raf = requestAnimationFrame(tick);
  }
  function seek(k) { show(clamp(Math.round(k), 0, S.sim ? S.sim.n : 0), true); }

  /** Everything that depends on the position k. Text only changes per stitch. */
  function show(k, follow) {
    S.k = k;
    if (S.stage === '3d') V('setProgress', k); // no yarn is spun behind the chart
    $('seek').value = k;
    const sim = S.sim;
    if (!sim) return;
    const id = clamp(Math.ceil(k) - 1, 0, Math.max(0, sim.n - 1)), whole = Math.ceil(k);
    if (whole === S.shown) return;
    S.shown = whole;
    const ri = rowAt(k), r = sim.rows[ri];
    if (chart && S.stage === 'chart') showChartAt(follow);
    if (!r) { $('now-label').textContent = 'Ready'; $('now-count').textContent = $('now-text').textContent = $('now-op-name').textContent = $('now-op-words').textContent = ''; return; }
    const done = whole >= sim.n, of = r.last - r.first + 1;
    $('now-label').textContent = done ? 'Finished' : k <= 0 ? 'Before the cast on' : r.label || 'Row';
    $('now-count').textContent = done ? num(sim.n) + ' stitches in ' + plural(workedRows(sim), 'row') : k <= 0 ? '' : 'stitch ' + (id - r.first + 1) + ' of ' + of;
    const op = !done && k > 0 && sim.ops ? sim.ops[id] : '';
    $('now-op-name').textContent = op || '';
    $('now-op-words').textContent = op ? explain(op) : '';
    $('seek').setAttribute('aria-valuetext', $('now-label').textContent + ', ' + $('now-count').textContent);
    if (ri !== S.shownRow) {
      S.shownRow = ri;
      $('now-text').textContent = done ? 'Press play to watch it from the cast on.' : rowText(r);
      $('now-text').title = rowText(r);
      V('highlightRow', -1);
    }
    editor.setCurrent(done || k <= 0 ? 0 : (sim.srcLine && sim.srcLine[id]) || r.line || 0, follow && S.playing);
  }
  /** What to do in a row, without the "Rounds 2-12:" and "(88 sts)" that are shown elsewhere. */
  const rowText = r => {
    const whole = String(r && r.text || '').trim();
    const text = whole.replace(/^(all |every )?(even |odd |rs |ws )?(rows?|rounds?|rnds?|r)\b[^:]{0,60}:\s*/i, '').replace(/\s*[([]\s*\d+\s*(sts?|stitches)?\s*[)\]]\.?$/i, '');
    return text || whole;
  };
  const workedRows = sim => sim.rows.filter(r => !/^cast/i.test(r.label || '')).length;

  function stepRow(d) {
    if (!S.sim || !S.sim.n) return;
    pause();
    const ri = rowAt(S.k), k = Math.round(S.k);
    if (d > 0) {
      let i = Math.max(0, ri), to = endOf(i);
      while (to <= k && i < ends.length - 1) to = endOf(++i);
      seek(to);
    } else {
      let i = Math.max(0, ri), to = startOf(i);
      while (to >= k && i > 0) to = startOf(--i);
      seek(to);
    }
    highlight();
  }
  const stepStitch = d => { pause(); seek(Math.round(S.k) + d); };
  /** Pick out the current row. Only after a row step: it dims the rest, which would spoil plain looking around. */
  const highlight = () => V('highlightRow', S.sim && S.k < S.sim.n && S.k > 0 ? rowAt(S.k) : -1);

  /** Row ticks behind the scrubber: worked rows bright, piece starts taller. */
  function drawTicks() {
    const c = $('ticks'), w = c.clientWidth, h = c.clientHeight, dpr = Math.min(2, devicePixelRatio || 1);
    if (!w || !S.sim) return;
    c.width = w * dpr; c.height = h * dpr;
    const g = c.getContext('2d'), n = Math.max(1, S.sim.n), pad = 11, W = w - 2 * pad;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#fbe9e655'; g.beginPath(); g.roundRect ? g.roundRect(0, h / 2 - 2, w, 4, 2) : g.rect(0, h / 2 - 2, w, 4); g.fill();
    const every = Math.max(1, Math.ceil(S.sim.rows.length / (W / 5)));
    let piece = -1;
    S.sim.rows.forEach((r, i) => {
      const first = r.piece !== piece; piece = r.piece;
      if (i % every && !first) return;
      const tall = first ? 24 : i % 10 === 0 ? 15 : 9;
      g.fillStyle = first ? '#fbe9e6' : '#fbe9e680';
      g.fillRect(Math.round(pad + startOf(i) / n * W), (h - tall) / 2, first ? 2 : 1, tall);
    });
  }

  /* ------------------------------------------------------------------ stage */
  const THEMES = {
    light: { bg: '#ecb9b3', floor: '#e2a8a2', ink: '#2b1022' },
    dark: { bg: '#2c1424', floor: '#241019', ink: '#fbe9e6' }
  };
  function isDark() {
    const t = document.documentElement.dataset.theme;
    return t === 'dark' || t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches;
  }
  function applyTheme() {
    const dark = isDark(), th = THEMES[dark ? 'dark' : 'light'];
    V('setTheme', th);
    if (chart) chart.setTheme({
      gutter: th.bg, text: th.ink, accent: dark ? '#93a4ff' : '#2a45f0',
      paper: dark ? '#f6e4e0' : '#ffffff', line: '#d9bfc6', heavy: '#96707f'
    });
    pictures.forEach(p => { p.bitmap = null; }); // their ground is the old theme's colour
    drawTicks();
  }
  const yarnColours = () => (S.sim && S.sim.program.yarns || []).map(y => validHex(y.color));

  function setStage(which) {
    S.stage = which;
    const c = which === 'chart';
    press($('show-3d'), !c); press($('show-chart'), c);
    $('view3d').hidden = c; $('viewchart').hidden = !c;
    all('.for3d').forEach(n => { n.hidden = c; }); all('.forchart').forEach(n => { n.hidden = !c; });
    showLegend(); stageNotes();
    if (c && S.sim && S.k > 0 && S.k < S.sim.n) { S.piece = S.sim.rows[rowAt(S.k)].piece; $('piece').value = String(S.piece); } // the piece on the needles
    if (c) { buildChart(); if (chart) requestAnimationFrame(() => { chart.fit(); }); }
    else { V('setProgress', S.k); frameStage(); }
  }
  function buildPieces() {
    const names = S.sim.pieces.map((p, i) => p.name || 'Piece ' + (i + 1));
    $('piece-wrap').hidden = names.length < 2;
    $('piece').replaceChildren(...names.map((n, i) => el('option', { value: String(i) }, n)));
    $('piece').value = String(S.piece);
  }
  function buildChart() {
    if (!S.sim || S.stage !== 'chart') return;
    if (!KNIT.createChart) return;
    if (!chart) { chart = KNIT.createChart($('viewchart'), { onPick: id => { pause(); seek(id + 1); } }); applyTheme(); }
    const model = KNIT.chartModel(S.sim, S.piece);
    chart.setProgress(S.k, false);
    chart.setModel(model, true);
    chart.setColors(yarnColours());
    $('key').replaceChildren(...KNIT.chartKey(model).map(({ sym, label }) => {
      const c = el('canvas', { width: '68', height: '52' }), g = c.getContext('2d');
      g.scale(2, 2); g.fillStyle = '#ffffff'; g.fillRect(0, 0, 34, 26); g.strokeStyle = '#96707f'; g.strokeRect(0.5, 0.5, 33, 25);
      KNIT.drawSymbol(g, sym, /^cable/.test(sym) ? 3 : 4, 1, /^cable/.test(sym) ? 28 : 26, 24, '#2b1022', '#ffffff');
      return el('li', null, c, label);
    }));
  }
  let holdPiece = false; // an edit does not turn the chart to another piece than the one being looked at
  function showChartAt(follow) {
    const ri = rowAt(S.k), p = ri >= 0 ? S.sim.rows[ri].piece : 0;
    if (p !== S.piece && S.k > 0 && !holdPiece) { S.piece = p; $('piece').value = String(p); buildChart(); }
    chart.setProgress(S.k, follow);
  }

  /** What the colours mean. Stitch colours come from the viewer when it names them. */
  function showLegend() {
    const box = $('legend');
    let items = null;
    if (S.stage === '3d' && viewer && S.sim) {
      if (S.colour === 'tension') items = tensionLegend();
      if (S.colour === 'stitch') items = stitchLegend();
    }
    box.hidden = !items || !items.length;
    if (items) box.replaceChildren(...items);
    frameStage();
  }
  const swatch = (hex, label) => { const i = el('i'); i.style.background = hex; return el('span', null, i, label); };
  function tensionLegend() {
    const i = el('i', { class: 'ramp' }), stops = KNIT.TENSION_COLORS || ['#2a5bd7', '#f3ead8', '#d7263d'];
    i.style.background = 'linear-gradient(90deg,' + stops.map(validHex).join() + ')';
    return [el('span', null, 'Squeezed', i, 'Stretched')];
  }
  function stitchLegend() {
    const list = V('legend') || KNIT.STITCH_LEGEND || [];
    return list.map(q => swatch(validHex(q.color), q.label));
  }

  /* -------------------------------------------------------- title and yarns */
  function patternName(text) {
    const m = /^\s*(?:title|name|pattern(?: name)?)\s*:\s*(.+)$/im.exec(text || '');
    return m ? m[1].trim() : '';
  }
  /** Pasted patterns often begin with their name on a line of its own. */
  function firstLine(text) {
    const l = text.trim().split('\n')[0].trim();
    return l.length <= 60 && /[a-z\u00c0-\uffff]{3}/i.test(l) && !/[:*;]|^(co|cast|with|using|row|r(ou)?nds?|k|p|size|gauge|materials|page)\b|\bsts?\b/i.test(l) ? l : '';
  }
  const isTube = sim => sim.pieces.length === 1 && sim.pieces[0].round;
  function sizeText(sim) {
    const st = sim.stats;
    if (!st || !st.widthCm) return '';
    return isTube(sim) ? fmt(st.widthCm) + ' cm around, ' + fmt(st.heightCm) + ' cm tall' : fmt(st.widthCm) + ' \u00d7 ' + fmt(st.heightCm) + ' cm';
  }
  const fmt = v => v >= 100 ? String(Math.round(v)) : (Math.round(v * 10) / 10).toFixed(v < 10 ? 1 : 0);

  function showTitle() {
    const name = patternName(editor.value) || S.doc && S.doc.name || 'Untitled pattern';
    $('title').textContent = $('title').title = name;
    $('sub').textContent = !S.sim || !S.sim.n ? 'Nothing cast on yet' : [sizeText(S.sim), plural(S.sim.n, 'stitch', 'stitches')].filter(Boolean).join(', ');
  }

  function yarnRow(y, i) {
    const m = S.sim.stats && S.sim.stats.yarnMeters && S.sim.stats.yarnMeters[i], name = y.name || 'Yarn ' + (y.id || i + 1);
    return el('label', { class: 'yarn' },
      el('input', { type: 'color', value: validHex(y.color), 'data-yarn': i, 'aria-label': 'Colour of ' + name,
        oninput: e => recolour(i, e.target.value), onchange: () => { showYarns(); saveDraft(); } }),
      el('span', null, name, name === 'Yarn ' + (y.id || i + 1) ? null : el('small', null, 'Yarn ' + (y.id || i + 1))),
      el('output', null, m ? 'about ' + num(Math.ceil(m)) + ' m' : ''));
  }
  /** Both lists of yarns. Rows that stand for the same yarn stay where they are: replacing one closes its colour picker. */
  function showYarns() {
    const ys = S.sim && S.sim.program.yarns || [];
    for (const box of [$('colour-yarns'), $('d-yarns')]) {
      const rows = ys.map(yarnRow), old = Array.from(box.children), label = r => r.querySelector('span').textContent;
      if (old.length !== rows.length || rows.some((r, i) => label(r) !== label(old[i]))) { box.replaceChildren(...rows); continue; }
      rows.forEach((r, i) => {
        const was = old[i].querySelector('input'), is = r.querySelector('input');
        if (was.value !== is.value) was.value = is.value;
        old[i].querySelector('output').textContent = r.querySelector('output').textContent;
      });
    }
  }

  const HEADER = /^\s*(title|gauge|tension|needles?|yarn\b[^:]*|size|notes?|by|designer)\s*:/i;
  /** Replace the line that matches, or add one under the other headers. */
  function putHeader(match, make, kind, line, last) {
    const lines = editor.value.split('\n'), at = line && /[:=]/.test(lines[line - 1] || '') ? line - 1 : last ? lines.findLastIndex(l => match.test(l)) : lines.findIndex(l => match.test(l));
    if (at >= 0) lines[at] = make(lines[at]);
    else {
      let i = 0;
      while (i < lines.length && (HEADER.test(lines[i]) || /^\s*(#(?![0-9a-f]{3,8}\b)|\/\/)/i.test(lines[i]))) i++;
      lines.splice(i, 0, make(''));
    }
    editor.set(lines.join('\n'), kind);
    return at >= 0;
  }
  /** A pattern written for several sizes, "80 (90, 100) sts", gets a choice; it is kept in the text as "size: 2". */
  function showSizes(z) {
    const box = $('size-wrap'), pick = $('size'), many = z && z.count > 1;
    box.hidden = !many;
    if (!many) return;
    pick.replaceChildren(...Array.from({ length: z.count }, (_, i) => el('option', { value: String(i + 1) }, z.names && z.names[i] || 'Size ' + (i + 1))));
    pick.value = String(z.index + 1);
  }
  function setSize(n) {
    putHeader(/^\s*size\s*[:=]\s*[^,;/([{]+$/i, () => 'size: ' + n, '');
    edited(0);
  }
  /** New yarn colour: the text, the 3D yarn and the chart change together. */
  function recolour(i, hex) {
    const y = S.sim.program.yarns[i], id = String(y.id || 'A');
    const match = new RegExp('^\\s*(yarn|colou?r)\\s+' + id.replace(/[^\w]/g, '\\$&') + '\\s*[:=]', 'i');
    const inPlace = putHeader(match, l => !l ? 'yarn ' + id + ': ' + hex + (y.name && !/^yarn/i.test(y.name) ? ' ' + y.name : '')
      : /#[0-9a-f]{3,8}\b/i.test(l) ? l.replace(/#[0-9a-f]{3,8}\b/i, hex) : l.replace(/[:=]\s*/, ': ' + hex + ' '), 'colour' + i, editor.value === S.simText ? y.line : 0);
    y.color = hex;
    V('setColors', yarnColours());
    if (chart) chart.setColors(yarnColours());
    showYarns();
    if (inPlace && !editTimer && !running) S.simText = editor.value; else edited();
  }

  /* ---------------------------------------------------------------- details */
  function showDetails() {
    const sim = S.sim;
    if (!sim) return;
    const st = sim.stats || {};
    const fig = (label, value) => value ? el('div', null, el('dt', null, label), el('dd', null, value)) : null;
    const mins = st.minutes || 0, metres = (st.yarnMeters || []).reduce((a, b) => a + b, 0);
    const time = !mins ? '' : mins < 60 ? Math.max(1, Math.round(mins)) + ' min' : fmt(mins / 60) + ' h';
    const g = sim.program.gauge || { sts: 20, rows: 28 };
    $('d-figs').replaceChildren(...[fig(isTube(sim) ? 'Around' : 'Width', st.widthCm ? fmt(st.widthCm) + ' cm' : ''), fig('Height', st.heightCm ? fmt(st.heightCm) + ' cm' : ''),
      fig('Stitches', num(st.stitches || sim.n)), fig('Rows', num(workedRows(sim))), fig('Yarn', metres ? num(Math.ceil(metres)) + ' m' : ''), fig('Time', time)].filter(Boolean));
    showYarns();
    for (const [id, v] of [['g-sts', g.sts], ['g-rows', g.rows]]) if (document.activeElement !== $(id)) $(id).value = v; // never under the user's fingers
    $('d-gauge-hint').textContent = (sim.program.needles ? 'Needles: ' + needleText(sim.program.needles) + '. ' : '') + 'Swatch, count, and put your own numbers here to see your size.';
    $('d-pieces').hidden = sim.pieces.length < 2;
    $('d-pieces').querySelector('ul').replaceChildren(...sim.pieces.map((p, i) =>
      el('li', null, p.name || 'Piece ' + (i + 1), el('span', null, plural(sim.rows.filter(r => r.piece === i).length, 'row') + (p.round ? ', in the round' : ', flat')))));
    $('d-notes').hidden = !notesText(sim);
    $('d-notes').querySelector('p').textContent = notesText(sim);
  }
  const needleText = v => typeof v === 'object' ? (v.text || (v.mm ? v.mm + ' mm' : '')) : typeof v === 'number' ? v + ' mm' : String(v);
  const notesText = sim => { const n = sim.program.notes; return Array.isArray(n) ? n.join('\n') : String(n || ''); };
  function setGauge() {
    const s = parseFloat($('g-sts').value), r = parseFloat($('g-rows').value);
    if (!(s >= 4 && s <= 80 && r >= 4 && r <= 80)) { const g = S.sim.program.gauge; toast('Gauge has to be between 4 and 80'); $('g-sts').value = g.sts; $('g-rows').value = g.rows; return; }
    putHeader(/^\s*(gauge|tension)\b(\s*:|.*\d)/i, () => 'gauge: ' + s + ' sts ' + r + ' rows', '', 0, true); // the reader goes by the last one
    edited(0);
  }

  /* ------------------------------------------------------------- knit along */
  function words(text) {
    const out = new Map(), plain = /^(k|p|knit|purl|k\d+|p\d+)$/;
    for (const m of String(text).toLowerCase().matchAll(/\d+\/\d+(?:\/\d+)?\s*[lr]p?c|w&t|[a-z]+\d*[a-z]*/g)) {
      const w = m[0].replace(/\s+/g, ' ');
      if (plain.test(w) || out.has(w)) continue;
      const e = explain(w);
      if (e && e !== 'Knit' && e !== 'Purl') out.set(w, e);
    }
    return [...out].slice(0, 6);
  }
  /** Another pattern is open now: its own place in the rows and its own conversation. */
  function setDoc(doc) {
    if (asking) asking.abort();
    if (S.doc) chats.set(S.doc.id, S.chat);
    S.doc = doc; S.piece = 0; S.place = store.places[placeKey()] | 0;
    S.chat = chats.get(doc && doc.id) || [];
    if (S.tab === 'ask') showChat();
  }
  function placeKey() { return S.doc && S.doc.id || 'draft'; }
  function showAlong() {
    const sim = S.sim;
    if (!sim || !sim.rows.length) {
      $('along-where').textContent = ''; $('along-label').textContent = 'Nothing to knit yet';
      $('along-text').textContent = 'Add a pattern first.'; $('along-count').textContent = ''; $('along-words').replaceChildren(); $('along-next').textContent = '';
      $('along-done').disabled = $('along-back').disabled = true;
      return;
    }
    const total = sim.rows.length, i = clamp(S.place, 0, total), r = sim.rows[i], done = i >= total;
    const piece = r && sim.pieces.length > 1 ? sim.pieces[r.piece] : null;
    $('along-where').textContent = done ? 'All ' + num(total) + ' steps' : [piece && piece.name, 'Step ' + num(i + 1) + ' of ' + num(total), r.round || /^cast/i.test(r.label || '') ? '' : r.side === 'WS' ? 'wrong side' : 'right side'].filter(Boolean).join(', ');
    $('along-label').textContent = done ? 'Finished' : r.label || 'Row ' + (i + 1);
    $('along-text').textContent = done ? 'That was the last row. Weave in the ends and block it.' : rowText(r);
    $('along-count').textContent = done || r.count == null ? '' : r.count ? 'Then you have ' + plural(r.count, 'stitch', 'stitches') + ' on the needle' : 'Then the needle is empty';
    $('along-words').replaceChildren(...(done ? [] : words(rowText(r)).flatMap(([w, e]) => [el('dt', null, w), el('dd', null, e)])));
    const nx = sim.rows[i + 1];
    $('along-next').replaceChildren(...(nx && !done ? [el('b', null, 'Next, ' + (nx.label || 'row ' + (i + 2)) + '. '), rowText(nx)] : []));
    $('along-next').hidden = !nx || done;
    $('along-bar').style.width = i / total * 100 + '%';
    $('along-back').disabled = i <= 0; $('along-done').disabled = false;
    $('along-done').querySelector('span').textContent = done ? 'Start again' : 'Row done';
  }
  function savePlace() {
    store.places[placeKey()] = S.place;
    const keys = Object.keys(store.places);
    if (keys.length > 200) delete store.places[keys[0]];
    persist();
  }
  function moveTo(i, animate) {
    const from = S.place;
    S.place = clamp(i, 0, S.sim.rows.length); savePlace(); showAlong();
    $('p-knit').querySelector('.along').scrollTop = 0;
    const to = S.place ? endOf(S.place - 1) : 0;
    if (animate && !calm.matches && S.place === from + 1) {
      const begin = startOf(from);
      pause(); if (Math.abs(S.k - begin) > 0.5) seek(begin);
      if (to > begin) play(Math.max(6, (to - begin) / 2.2), to); else seek(to);
    } else { pause(); seek(to); highlight(); }
  }

  /* --------------------------------------------------------- opening, saving */
  function saveDraft() {
    store.draft = { id: S.doc && S.doc.id, name: S.doc && S.doc.name, saved: !!(S.doc && S.doc.saved), text: editor.value };
    persist();
  }
  /** The text changed: knit it again after a pause in typing. */
  function edited(wait) {
    showTitle();
    clearTimeout(editTimer);
    editTimer = setTimeout(() => { editTimer = 0; saveDraft(); if (running || knitError || editor.value !== S.simText || S.diags.length) run({ at: 'keep' }); }, wait == null ? 550 : wait);
  }
  function openDoc(doc, text, at) {
    const before = { doc: S.doc, text: editor.value };
    if (!S.doc || !doc || doc.id !== S.doc.id) setDoc(doc); else S.doc = doc;
    welcome(false);
    editor.set(text); editor.show(1, true);
    showTitle(); $('sub').textContent = 'Casting on';
    $('problems-toggle').dataset.shut = '';
    saveDraft();
    run({ at: at || 'last-rows' });
    return before;
  }
  /** Put new text in, with a way back. */
  function replaceWith(doc, text, message) {
    const before = openDoc(doc, text);
    toast(message, 'Undo', () => { openDoc(before.doc, before.text, 'end'); });
  }
  const freshId = () => 'mine-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  function savePattern() {
    const text = editor.value;
    if (!text.trim()) { toast('There is nothing to save yet'); return; }
    const name = patternName(text) || S.doc && S.doc.name || 'Untitled pattern';
    let item = S.doc && S.doc.saved && store.saved.find(p => p.id === S.doc.id);
    if (item) Object.assign(item, { name, text, at: Date.now() });
    else {
      item = { id: freshId(), name, text, at: Date.now() };
      store.saved.unshift(item);
      store.places[item.id] = S.place;
      const was = S.doc;
      S.doc = { id: item.id, name, saved: true };
      editor.renamed(was, S.doc); chats.set(item.id, S.chat);
    }
    const ok = persist(); saveDraft();
    toast(ok ? 'Saved in this browser' : 'This browser does not allow saving. Copy the text instead.');
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast('Pattern copied'); return; } catch (e) { /* try the old way */ }
    const had = document.activeElement, t = el('textarea', { style: 'position:fixed;opacity:0', readonly: true, 'aria-hidden': 'true' }); t.value = text;
    document.body.append(t); t.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    t.remove(); if (had && had.focus) had.focus({ preventScroll: true });
    toast(ok ? 'Pattern copied' : 'Copying is blocked here. Select the text and copy it yourself.');
  }

  /* ---------------------------------------------------------------- library */
  /* Each card first shows its stitches as a flat picture, which takes a moment,
   * then a real 3D one, shaped by a second engine while the sheet is open. */
  const pictures = new Map(); // text -> {sim, bitmap}, so reopening the sheet is instant
  let thumbSeen = null, thumbQueue = [], thumbBusy = false, thumbEngine = null;
  async function thumbNext() {
    if (thumbBusy) return;
    thumbBusy = true;
    const second = [];
    const flat = async c => {
      let p = pictures.get(c.patternText);
      if (!p) { p = { sim: KNIT.simulate(KNIT.compile(c.patternText), { maxStitches: 12000 }), bitmap: null }; pictures.set(c.patternText, p); }
      if (p.bitmap) { paintPicture(c, p.bitmap); return; }
      KNIT.drawThumb(c, p.sim); second.push(c);
    };
    const shaped = async c => {
      const p = pictures.get(c.patternText);
      if (!p.bitmap) {
        thumbEngine = thumbEngine || KNIT.createEngine('js/');
        const res = await thumbEngine.run(c.patternText, { mode: 'relax', quality: 0.5 });
        const blob = await KNIT.renderThumb(res.sim, res.layout, { width: (c.clientWidth || 200) * 2, height: (c.clientHeight || 130) * 2, theme: THEMES[isDark() ? 'dark' : 'light'], colors: res.sim.program.yarns.map(y => validHex(y.color)) });
        p.bitmap = await createImageBitmap(blob);
      }
      if (c.isConnected) paintPicture(c, p.bitmap);
    };
    while ((thumbQueue.length || second.length) && $('library').open) {
      const c = thumbQueue.length ? thumbQueue.shift() : second.shift(), is3d = c.seen;
      if (!c.isConnected) continue;
      c.seen = true;
      try {
        await new Promise(r => setTimeout(r, 10)); // let scrolling and typing through
        if (!is3d) await flat(c); else if (viewer && KNIT.renderThumb && KNIT.createEngine) await shaped(c);
      } catch (e) { console.warn('No picture for this pattern', e); }
    }
    thumbBusy = false;
  }
  function paintPicture(c, bitmap) {
    c.width = bitmap.width; c.height = bitmap.height;
    c.getContext('2d').drawImage(bitmap, 0, 0);
  }
  function card(p, mine) {
    const canvas = el('canvas', { 'aria-hidden': 'true' });
    canvas.patternText = p.text;
    if (thumbSeen) thumbSeen.observe(canvas);
    return el('div', { class: 'card' + (S.doc && S.doc.id === p.id ? ' now' : '') },
      el('button', { type: 'button', onclick: () => {
        $('library').close();
        replaceWith({ id: p.id, name: p.name, saved: mine }, p.text, 'Opened ' + p.name);
      } }, canvas, el('strong', null, p.name), el('span', null, p.blurb || (mine ? 'Saved ' + new Date(p.at || Date.now()).toLocaleDateString() : ''))),
      mine ? el('button', { type: 'button', class: 'icon bin', 'aria-label': 'Delete ' + p.name, onclick: () => {
        const at = store.saved.indexOf(p);
        store.saved.splice(at, 1); persist(); showLibrary(); $('library-find').focus();
        toast('Deleted ' + p.name, 'Undo', () => { store.saved.splice(at, 0, p); persist(); showLibrary(); });
      } }, icon('bin')) : null);
  }
  function showLibrary() {
    if (thumbSeen) thumbSeen.disconnect();
    thumbQueue = [];
    thumbSeen = typeof IntersectionObserver === 'function' && KNIT.simulate && KNIT.drawThumb ? new IntersectionObserver(es => {
      for (const e of es) if (e.isIntersecting) { thumbSeen.unobserve(e.target); thumbQueue.push(e.target); }
      thumbNext();
    }, { root: $('library-body'), rootMargin: '150px' }) : null;
    const q = $('library-find').value.trim().toLowerCase();
    const hit = p => !q || [p.name, p.blurb, (p.tags || []).join(' ')].join(' ').toLowerCase().includes(q);
    const mine = store.saved.filter(hit), ours = (KNIT.library || []).filter(hit), out = [];
    if (mine.length) out.push(el('h3', null, 'Yours'), el('div', { class: 'cards' }, mine.map(p => card(p, true))));
    if (ours.length) out.push(el('h3', null, 'Ready to knit'), el('div', { class: 'cards' }, ours.map(p => card(p, false))));
    if (!out.length) out.push(el('p', { class: 'note' }, q ? 'No pattern matches that. You can bring your own.' : 'The pattern library did not load. You can still bring your own.'));
    $('library-body').replaceChildren(...out);
  }

  /* ----------------------------------------------------------------- Claude */
  const noAi = () => S.ai && S.ai.reason || 'Claude is not available in this view.';
  const noAiShort = () => noAi().replace(/^([^.]+\.)[\s\S]*/, '$1');
  /** p, or a rejection as soon as Stop is pressed. Connecting can hang for a minute and does not listen to signals. */
  const orStop = (p, signal) => new Promise((ok, no) => {
    const stop = () => no(Object.assign(new Error('Stopped.'), { name: 'AbortError', cancelled: true }));
    if (signal.aborted) { stop(); return; }
    signal.addEventListener('abort', stop, { once: true });
    p.then(ok, no);
  });
  /** The connection to Claude, saying so when it takes its time. */
  async function connected(signal, say) {
    const slow = setTimeout(() => { if (!signal.aborted) say('Still connecting to Claude. This can take a minute'); }, 6000);
    try {
      const ai = await orStop(askReady(), signal);
      if (!ai.ok) throw new Error(noAi());
      return ai;
    } finally { clearTimeout(slow); }
  }
  /** Some refusals hold for as long as the page is open; then the buttons should not pretend otherwise. */
  async function recheckAi() {
    const r = KNIT.ai && S.ai && S.ai.ok ? await KNIT.ai.ready().catch(() => null) : null;
    if (r && !r.ok) { S.ai = r; aiReady = null; showAiState(); }
  }
  let aiReady = null;
  function askReady() {
    if (!aiReady) {
      aiReady = Promise.resolve().then(() => KNIT.ai ? KNIT.ai.ready() : { ok: false, images: false })
        .catch(() => ({ ok: false, images: false })).then(r => {
          S.ai = r || { ok: false };
          if (!S.ai.ok) aiReady = null; // it may be allowed later, so look again next time
          showAiState(); return S.ai;
        });
    }
    return aiReady;
  }
  function showAiState() {
    const off = S.ai && !S.ai.ok;
    $('ask-text').disabled = $('ask-send').disabled = !!off;
    $('ask-text').placeholder = off ? '' : 'Ask about this pattern';
    $('ask-form').hidden = !!off;
    if (S.tab === 'ask') showChat();
    if ($('bring').open) showBring(bringMode);
  }
  function aiMessage(e) {
    return e && e.message ? String(e.message) : 'Claude could not finish that. Try again.';
  }

  /* Bring a pattern: input, then waiting, then a preview to accept. */
  let bringMode = 'paste', files = [], working = null, result = null;
  const isPhoto = f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|bmp|avif|hei[cf]|tiff?)$/i.test(f.name || '');
  const isPdf = f => /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name || '');
  const phase = p => { for (const q of ['in', 'wait', 'out']) $('bring-' + q).hidden = q !== p; };
  function bringNote(text, bad) { const n = $('bring-note'); n.hidden = !text; n.textContent = text || ''; n.classList.toggle('bad', !!bad); }

  function showBring(mode) {
    bringMode = mode;
    all('[data-bring]').forEach(b => press(b, b.dataset.bring === mode));
    for (const m of ['paste', 'photo', 'idea']) $('bring-' + m).hidden = m !== mode;
    $('bring-go').textContent = mode === 'idea' ? 'Write it with Claude' : 'Read with Claude';
    const off = S.ai && !S.ai.ok, noPhoto = S.ai && S.ai.ok && !S.ai.images && mode === 'photo';
    $('bring-go').disabled = !!off;
    $('bring-raw').className = off ? 'btn main' : 'btn line';
    $('bring-raw').textContent = mode === 'photo' ? 'Take out the text' : 'Try it as written';
    $('bring-raw').hidden = !(mode === 'paste' || mode === 'photo' && off && files.some(f => !isPhoto(f)));
    if (off) bringNote(noAiShort() + (mode === 'paste' ? ' You can still try the text as written; the built-in reader knows standard abbreviations.'
      : mode === 'photo' ? ' Text can still be taken out of a PDF or text file. Photos need Claude.' : ' Paste a written pattern instead, or open one of the ready ones.'));
    else bringNote(noPhoto ? 'Pictures cannot be sent to Claude from this view. A PDF with real text, or pasted text, will work.'
      : S.ai && S.ai.server ? 'What you add is sent to Claude, made by Anthropic, to be read.' : '');
  }
  function openBring(mode) {
    phase('in'); $('bring-h').textContent = 'Bring a pattern'; showBring(mode || bringMode);
    if (!openSheet('bring')) $('bring-h').focus(); // what had the focus is hidden now
    askReady();
  }

  const toBlob = (c, type, q) => new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('The picture could not be made.')), type, q));

  function addFiles(list) {
    if (list && list.length) showBring(bringMode); // an earlier complaint is out of date
    for (const f of Array.from(list || [])) {
      if (files.length >= 8) { bringNote('Eight files is the most Claude can read at once.', true); break; }
      if (isPhoto(f) || isPdf(f) || /\.(txt|md)$/i.test(f.name || '') || /^text\//.test(f.type)) files.push(f);
      else bringNote('Loopwise can read photos, PDFs and text files.', true);
    }
    showFiles();
  }
  function showFiles() {
    all('#bring-files img').forEach(i => URL.revokeObjectURL(i.src));
    $('bring-files').replaceChildren(...files.map((f, i) => {
      const pic = isPhoto(f) ? el('img', { alt: '', onerror: () => pic.replaceWith(icon('file')) }) : icon('file');
      if (isPhoto(f)) pic.src = URL.createObjectURL(f);
      return el('li', null, pic, el('span', null, f.name || 'Pasted picture'), el('button', { type: 'button', class: 'icon', 'aria-label': 'Remove ' + (f.name || 'picture'), onclick: () => {
        files.splice(i, 1); showFiles();
        (all('#bring-files button')[Math.min(i, files.length - 1)] || $('bring-file')).focus();
      } }, icon('close')));
    }));
    if (S.ai && !S.ai.ok) $('bring-raw').hidden = bringMode === 'photo' && !files.some(f => !isPhoto(f));
  }

  /** Without Claude, the words in PDFs and text files can still go through the built-in reader. */
  async function takeText() {
    const picked = files.filter(f => !isPhoto(f)), parts = [];
    $('bring-raw').disabled = true;
    try {
      for (const f of picked) {
        bringNote('Opening ' + f.name);
        parts.push(isPdf(f) ? (await KNIT.ai.readPdf(f, { maxImages: 0 })).text : await f.text());
      }
      const text = parts.filter(t => t.trim()).join('\n\n');
      if (!text) { bringNote('There is no text in that, only pictures, and pictures need Claude.', true); return; }
      $('bring-text').value = text; showBring('paste');
      bringNote('This is the text from your file. Take out what is not knitting, then try it.');
      $('bring-text').focus();
    } catch (e) { bringNote(aiMessage(e), true); } finally { $('bring-raw').disabled = false; }
  }

  /** Run one Claude job with live status; resolves to the result or null. */
  async function job(title, start, onFail) {
    openSheet('bring');
    phase('wait'); $('bring-h').textContent = title;
    $('bring-status').textContent = 'Connecting to Claude'; $('bring-stream').textContent = ''; $('bring-stop').focus();
    if (working) working.abort();
    const ctl = working = new AbortController();
    const cb = {
      signal: ctl.signal,
      onStatus: s => { if (!ctl.signal.aborted) $('bring-status').textContent = String(s); },
      onText: s => { if (!ctl.signal.aborted) $('bring-stream').textContent = String(s).slice(-1200); }
    };
    try {
      await connected(ctl.signal, cb.onStatus);
      const r = await orStop(start(cb, ctl.signal), ctl.signal);
      if (ctl.signal.aborted) return null;
      if (!r || !String(r.text || '').trim()) throw new Error('Claude did not find a pattern in that.');
      return r;
    } catch (e) {
      if (ctl.signal.aborted || e && (e.cancelled || e.name === 'AbortError')) return null;
      console.warn(e);
      await recheckAi();
      if (onFail) onFail(aiMessage(e)); else { openBring(); bringNote(aiMessage(e), true); }
      return null;
    } finally { if (working === ctl) working = null; }
  }

  async function goBring() {
    const mode = bringMode, text = $('bring-text').value.trim(), brief = $('bring-brief').value.trim(), extra = $('bring-extra').value.trim();
    if (mode === 'paste' && !text) { bringNote('Paste a pattern first.', true); $('bring-text').focus(); return; }
    if (mode === 'idea' && !brief) { bringNote('Say what you would like first.', true); $('bring-brief').focus(); return; }
    if (mode === 'photo' && !files.length) { bringNote('Choose a photo or a PDF first.', true); return; }
    const base = mode === 'idea' && $('bring-base').checked ? editor.value : undefined, picked = files.slice();
    const r = await job(mode === 'idea' ? 'Writing your pattern' : 'Reading your pattern', async (cb, signal) => {
      if (mode === 'paste') return KNIT.ai.read({ text, images: [] }, cb);
      if (mode === 'idea') return KNIT.ai.design({ brief, base }, cb);
      const parts = [], images = [], room = S.ai.images ? S.ai.maxImages || 8 : 0;
      for (const f of picked) {
        if (signal.aborted) return null;
        cb.onStatus('Opening ' + (f.name || 'the picture'));
        if (isPdf(f)) {
          const p = await KNIT.ai.readPdf(f, { onStatus: cb.onStatus, maxImages: Math.max(0, room - images.length) });
          if (p.text) parts.push(p.text);
          images.push(...p.images);
        } else if (isPhoto(f)) images.push(await KNIT.ai.prepareImage(f));
        else parts.push(await f.text());
      }
      if (!S.ai.images && !parts.some(p => p.trim())) throw new Error('Pictures cannot be sent to Claude from this view. Paste the text of the pattern instead.');
      return KNIT.ai.read({ text: parts.join('\n\n'), images: images.slice(0, room), request: extra }, cb);
    });
    if (r) preview(r, { title: 'Check it over', use: 'Use this pattern', back: () => openBring(mode), fresh: true });
  }

  /** Show what Claude made before it replaces anything. */
  function preview(r, how) {
    if (how.base != null && how.base !== editor.value) { // written for something that is no longer open
      how = { title: how.title, use: 'Open it as a new pattern', back: how.back, fresh: true, base: how.base };
      r = Object.assign({}, r, { notes: (r.notes || []).concat('The pattern on the page has changed since Claude wrote this, so it opens by itself.') });
    }
    result = { r, how };
    openSheet('bring');
    phase('out'); $('bring-h').textContent = how.title; $('out-use').textContent = how.use;
    let sim = null;
    try { sim = KNIT.simulate(KNIT.compile(r.text)); } catch (e) { sim = null; }
    const ds = sim ? tidyDiags(sim) : [], bad = ds.filter(d => d.level === 'error').length, warn = ds.filter(d => d.level === 'warning').length;
    const name = patternName(r.text);
    $('out-sum').textContent = [name, sim && sim.n ? plural(sim.n, 'stitch', 'stitches') + ' in ' + plural(workedRows(sim), 'row') : ''].filter(Boolean).join(', ') + '. ' +
      (bad ? plural(bad, 'problem') + ' left to look at.' : warn ? 'It knits, with ' + plural(warn, 'warning') + '.' : 'Every stitch adds up.');
    $('out-notes').replaceChildren(...(r.notes || []).filter(Boolean).map(n => el('li', null, String(n))));
    const box = $('out-text');
    if (how.fresh) box.replaceChildren(...r.text.split('\n').map(l => el('div', null, l)));
    else box.replaceChildren(...diff(editor.value.split('\n'), r.text.split('\n')).map(([kind, l]) =>
      el('div', { class: kind }, kind ? el('span', { class: 'sr' }, kind === 'add' ? 'Added: ' : 'Removed: ') : null, l)));
    box.scrollTop = 0;
    const first = box.querySelector('.add, .del');
    if (first) requestAnimationFrame(() => { box.scrollTop = Math.max(0, first.offsetTop - box.offsetTop - 60); });
    $('out-use').focus();
  }

  /** Line by line difference, longest common subsequence. */
  function diff(a, b) {
    let s = 0;
    while (s < a.length && s < b.length && a[s] === b[s]) s++;
    let e = 0;
    while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
    const A = a.slice(s, a.length - e), B = b.slice(s, b.length - e), out = a.slice(0, s).map(l => ['', l]);
    if (A.length * B.length > 1e6) out.push(...A.map(l => ['del', l]), ...B.map(l => ['add', l]));
    else {
      const w = B.length + 1, t = new Uint32Array((A.length + 1) * w);
      for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) t[i * w + j] = A[i] === B[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
      let i = 0, j = 0;
      while (i < A.length || j < B.length) {
        if (i < A.length && j < B.length && A[i] === B[j]) { out.push(['', A[i]]); i++; j++; }
        else if (i < A.length && (j >= B.length || t[(i + 1) * w + j] >= t[i * w + j + 1])) out.push(['del', A[i++]]);
        else out.push(['add', B[j++]]);
      }
    }
    return out.concat(b.slice(b.length - e).map(l => ['', l]));
  }

  const FIXING = 'Fixing the pattern';
  async function fix() {
    const text = editor.value;
    const r = await job(FIXING, cb => KNIT.ai.repair({ text, diagnostics: S.diags }, cb),
      message => { $('bring').close(); toast(message); });
    if (r) preview(r, { title: 'Suggested fix', use: 'Apply fix', back: () => $('bring').close() });
  }

  /* Ask */
  const IDEAS = ['What is this row doing?', 'Make it one size bigger', 'What could go wrong here?', 'Which yarn would suit this?'];
  let asking = null;
  const chats = new Map(); // pattern id -> its conversation
  function showChat() {
    const box = $('chat'), off = S.ai && !S.ai.ok, near = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    if (off && !S.chat.length) box.replaceChildren(el('p', { class: 'msg hint' }, noAi()));
    else if (!S.chat.length) box.replaceChildren(el('p', { class: 'msg hint' }, 'Claude can see this pattern, the row you are on and what the simulator found. It can try a change and show it to you before anything is replaced.'));
    else {
      // Only what changed is drawn again: a screen reader would otherwise start over with every word that streams in.
      const nodes = S.chat.map(m => {
        const label = i => S.sim && S.sim.rows[i] ? S.sim.rows[i].label : 'that row';
        const key = JSON.stringify([m.text, m.status, (m.edits || []).map(e => e.text), (m.rows || []).map(label)]);
        if (m.node && m.key === key) return m.node;
        const node = m.role === 'user' ? el('div', { class: 'msg me' }, m.text)
          : el('div', { class: 'msg' }, m.text ? el('p', null, m.text) : null, m.status ? el('p', { class: 'status' }, m.status) : null,
            el('div', null,
              (m.edits || []).map(e => el('button', { type: 'button', class: 'btn main small', onclick: () => preview({ text: e.text, notes: e.notes }, { title: 'Suggested change', use: 'Apply change', back: () => $('bring').close(), base: e.base }) }, 'See the change')),
              (m.rows || []).map(i => el('button', { type: 'button', class: 'btn line small', onclick: () => gotoRow(i) }, 'Show ' + label(i)))));
        if (m.node && m.node.isConnected) m.node.replaceWith(node);
        m.key = key; return m.node = node;
      });
      if (nodes.length !== box.children.length || nodes.some((n, i) => n !== box.children[i])) {
        for (const c of Array.from(box.children)) if (!nodes.includes(c)) c.remove();
        nodes.forEach((n, i) => { if (box.children[i] !== n) box.insertBefore(n, box.children[i] || null); });
      }
    }
    box.setAttribute('aria-busy', String(!!asking));
    if (near) box.scrollTop = box.scrollHeight;
    $('ask-ideas').replaceChildren(...(S.chat.length ? [] : IDEAS.map(q => el('button', { type: 'button', onclick: () => { ask(q); $('ask-send').focus(); } }, q))));
    setIcon($('ask-send'), asking ? 'close' : 'send');
    $('ask-send').setAttribute('aria-label', asking ? 'Stop the answer' : 'Send');
  }
  function gotoRow(i) {
    if (!S.sim || !S.sim.rows[i]) return;
    pause(); seek(Math.max(startOf(i) + 1, endOf(i))); highlight();
  }
  /** The part of the simulation that Claude needs to answer with facts. */
  function summary() {
    const sim = S.sim;
    if (!sim) return null;
    return {
      title: patternName(editor.value), gauge: sim.program.gauge, stats: sim.stats, yarns: sim.program.yarns,
      pieces: sim.pieces.map(p => ({ name: p.name, round: p.round })), rows: sim.rows.length, diagnostics: S.diags.slice(0, 20)
    };
  }
  async function ask(question) {
    const q = String(question || '').trim();
    if (!q || asking) return;
    // What went wrong is for the reader, not something Claude said.
    const history = S.chat.filter((m, i) => m.text && !m.failed && !(S.chat[i + 1] && S.chat[i + 1].failed)).map(m => ({ role: m.role, text: m.text, content: m.text }));
    const me = { role: 'user', text: q }, answer = { role: 'assistant', text: '', status: 'Thinking', edits: [], rows: [] };
    S.chat.push(me, answer);
    const base = editor.value, live = f => v => { if (!ctl.signal.aborted) f(v); };
    const ctl = asking = new AbortController();
    showChat(); $('chat').scrollTop = 1e9;
    const propose = (e, notes) => {
      const t = typeof e === 'string' ? e : e && (e.text || e.pattern);
      if (!t) return;
      const why = typeof e === 'object' && (e.notes || e.reason || e.summary || e.why) || notes;
      answer.edits = [{ text: t, base, notes: [].concat(why || []) }]; showChat();
    };
    const goto = i => { const at = typeof i === 'object' && i ? i.index != null ? i.index : i.row : i; if (S.sim && S.sim.rows[at]) { gotoRow(at); if (!answer.rows.includes(at)) answer.rows.push(at); showChat(); } };
    try {
      answer.status = 'Connecting to Claude'; showChat();
      await connected(ctl.signal, live(s => { answer.status = s; showChat(); }));
      const ri = rowAt(S.k), r = S.sim && S.sim.rows[ri];
      const res = await orStop(KNIT.ai.ask({
        question: q, text: editor.value, sim: S.sim, summary: summary(), history,
        row: r ? { index: ri, label: r.label, text: rowText(r), line: r.line, count: r.count, side: r.side, stitch: Math.ceil(S.k) - r.first, op: S.sim.ops && S.sim.ops[clamp(Math.ceil(S.k) - 1, 0, S.sim.n - 1)] } : null
      }, {
        signal: ctl.signal,
        onStatus: live(s => { answer.status = String(s || ''); showChat(); }),
        onText: live(s => { answer.text = String(s); answer.status = ''; showChat(); }),
        onGotoRow: live(goto), onProposeEdit: live(propose)
      }), ctl.signal);
      const text = typeof res === 'string' ? res : res && res.text;
      if (text) answer.text = text;
      if (res && res.edit && !answer.edits.length) propose(res.edit);
    } catch (e) {
      if (!ctl.signal.aborted) { console.warn(e); if (e && e.code === 'refused') answer.text = ''; answer.failed = !answer.text; answer.text = (answer.text ? answer.text + '\n\n' : '') + aiMessage(e); recheckAi(); }
      else if (!answer.text) { answer.text = 'Stopped.'; answer.failed = true; }
    } finally {
      answer.status = ''; if (asking === ctl) asking = null;
      showChat();
    }
  }

  /* ------------------------------------------------------------------- tabs */
  const TABS = ['pattern', 'knit', 'ask', 'details'];
  function setTab(name, focus) {
    S.tab = name;
    $('app').dataset.tab = name;
    for (const t of TABS) {
      const b = $('tab-' + t), on = t === name;
      b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; $('p-' + t).hidden = !on;
      if (on && focus) b.focus();
    }
    if (name === 'ask') { showChat(); askReady(); }
    if (name === 'knit') showAlong();
    if (name === 'details') showDetails();
  }
  function setTall(on) {
    $('app').classList.toggle('tall', on);
    press($('grow'), on);
    $('grow').setAttribute('aria-label', on ? 'Make this panel shorter' : 'Make this panel taller');
    requestAnimationFrame(() => { frameStage(); if (chart) chart.redraw(); });
  }

  /* ---------------------------------------------------------------- set-up */
  function wire() {
    setupPopovers();
    editor.onChange((kind, other) => {
      welcome(false);
      if (!other) { edited(); return; }
      showTitle(); saveDraft(); run({ at: 'end' }); // undone past opening another pattern
    });
    editor.onLine(n => {
      const sim = S.sim;
      if (!sim || !sim.n) return;
      let at = -1;
      for (let i = 0; i < sim.n; i++) if (sim.srcLine[i] === n) { at = i; break; }
      if (at < 0) { const i = sim.rows.findIndex(r => r.line >= n); at = i < 0 ? -1 : startOf(i); if (at >= sim.n) at = -1; }
      if (at < 0) { toast('Line ' + n + ' makes no stitches'); return; }
      pause(); seek(at + 1); highlight();
    });

    $('play').addEventListener('click', () => { if (S.playing) pause(); else play(); });
    $('st-back').addEventListener('click', () => stepStitch(-1));
    $('st-on').addEventListener('click', () => stepStitch(1));
    $('row-back').addEventListener('click', () => stepRow(-1));
    $('row-on').addEventListener('click', () => stepRow(1));
    $('seek').addEventListener('input', e => { pause(); show(+e.target.value, true); });
    for (const t of ['focus', 'blur']) $('seek').addEventListener(t, speak);
    $('speed').value = store.speed in RATES || store.speed === 'whole' ? store.speed : 'steady';
    $('speed').addEventListener('change', () => { playRate = 0; stopAt = S.sim ? S.sim.n : 0; store.speed = $('speed').value; persist(); });

    $('show-3d').addEventListener('click', () => setStage('3d'));
    $('show-chart').addEventListener('click', () => setStage('chart'));
    all('[data-view]').forEach(b => b.addEventListener('click', () => {
      const v = b.dataset.view, off = v === 'follow' && S.view === 'follow';
      S.view = off ? 'fit' : v;
      V('setView', S.view);
      press(all('[data-view=follow]')[0], S.view === 'follow');
    }));
    all('[data-colour]').forEach(b => b.addEventListener('click', () => setColour(b.dataset.colour)));
    all('[data-shape]').forEach(b => b.addEventListener('click', () => setShape(b.dataset.shape)));
    $('tug').addEventListener('click', () => {
      S.tug = !S.tug; press($('tug'), S.tug);
      if (viewer) viewer.grabEnabled = S.tug;
      if (S.tug) toast('Drag the fabric to pull it');
    });
    $('size').addEventListener('change', e => setSize(e.target.value));
    $('piece').addEventListener('change', e => { S.piece = +e.target.value; buildChart(); if (chart) chart.fit(); });
    $('zoom-in').addEventListener('click', () => chart && chart.zoomIn());
    $('zoom-out').addEventListener('click', () => chart && chart.zoomOut());
    $('zoom-fit').addEventListener('click', () => chart && chart.fit());

    TABS.forEach((t, i) => {
      $('tab-' + t).addEventListener('click', () => setTab(t));
      $('tab-' + t).addEventListener('keydown', e => {
        const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : e.key === 'Home' ? -i : e.key === 'End' ? TABS.length - 1 - i : null;
        if (d != null) { e.preventDefault(); setTab(TABS[(i + d + TABS.length) % TABS.length], true); }
      });
    });
    $('grow').addEventListener('click', () => setTall(!$('app').classList.contains('tall')));
    // Typing on a phone leaves little room, so the panel takes over by itself.
    for (const id of ['text', 'ask-text']) $(id).addEventListener('focus', () => { if (small.matches && innerHeight < 900) setTall(true); });

    $('problems-toggle').addEventListener('click', () => {
      const open = $('problem-list').hidden, d = $('problems-toggle').dataset;
      d.shut = open ? '' : '1'; d.open = open ? '1' : '';
      foldDiags(open);
    });
    $('fix').addEventListener('click', fix);

    $('along-done').addEventListener('click', () => { if (S.place >= S.sim.rows.length) moveTo(0); else moveTo(S.place + 1, true); });
    $('along-back').addEventListener('click', () => moveTo(S.place - 1));
    $('along-here').addEventListener('click', () => { pause(); S.place = S.sim && S.k < S.sim.n ? Math.max(0, rowAt(S.k)) : S.sim ? S.sim.rows.length : 0; savePlace(); showAlong(); });

    $('ask-form').addEventListener('submit', e => { e.preventDefault(); if (asking) { asking.abort(); return; } const q = $('ask-text').value; $('ask-text').value = ''; ask(q); });
    $('ask-text').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!asking) $('ask-form').requestSubmit(); } });

    $('open-library').addEventListener('click', () => { pause(); openSheet('library'); showLibrary(); });
    $('library-find').addEventListener('input', showLibrary);
    $('open-bring').addEventListener('click', () => openBring());
    all('dialog').forEach(d => {
      // Only a press that also began outside counts, or selecting text and letting go beside the sheet would close it.
      let outside = false;
      d.addEventListener('pointerdown', e => { outside = e.target === d; });
      d.addEventListener('click', e => { if (e.target === d && outside || e.target.closest('[data-close]')) d.close(); });
      d.addEventListener('close', () => { if (d.contains($('toast'))) document.body.append($('toast')); });
    });
    $('bring').addEventListener('close', () => {
      if (working) working.abort();
      if (!result || $('bring-out').hidden) return;
      const { r, how } = result; result = null;
      if (how.fresh) toast('The new pattern was put aside', 'Show it', () => preview(r, how)); // it took a while to make
    });
    all('[data-open-bring]').forEach(b => b.addEventListener('click', () => openBring(b.dataset.openBring)));
    for (const id of ['g-sts', 'g-rows']) $(id).addEventListener('change', setGauge);
    all('[data-bring]').forEach(b => b.addEventListener('click', () => showBring(b.dataset.bring)));
    $('bring-go').addEventListener('click', goBring);
    $('bring-raw').addEventListener('click', () => {
      if (bringMode === 'photo') { takeText(); return; }
      const text = $('bring-text').value.trim();
      if (!text) { bringNote('Paste a pattern first.', true); return; }
      $('bring').close();
      replaceWith({ id: freshId(), name: patternName(text) || firstLine(text) || 'Pasted pattern' }, text, 'Opened the pasted pattern');
    });
    $('bring-stop').addEventListener('click', () => { if (working) working.abort(); if ($('bring-h').textContent === FIXING) $('bring').close(); else openBring(); });
    $('out-back').addEventListener('click', () => result && result.how.back());
    $('out-use').addEventListener('click', () => {
      const { r, how } = result;
      result = null; $('bring').close();
      if (how.fresh) replaceWith({ id: freshId(), name: patternName(r.text) || 'New pattern' }, r.text, 'New pattern opened');
      else { editor.set(r.text); saveDraft(); run({ at: 'keep' }); toast('Pattern changed', 'Undo', () => editor.undo()); }
    });
    $('bring-file').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
    const drop = $('drop');
    for (const t of ['dragenter', 'dragover']) drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files); });
    // Dropping a file anywhere opens the sheet with it, rather than leaving the page.
    document.addEventListener('dragover', e => { if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault(); });
    document.addEventListener('drop', e => { if (e.defaultPrevented || !e.dataTransfer || !e.dataTransfer.files.length) return; e.preventDefault(); openBring('photo'); addFiles(e.dataTransfer.files); });
    $('bring').addEventListener('paste', e => { const f = e.clipboardData && e.clipboardData.files; if (f && f.length) { e.preventDefault(); showBring('photo'); addFiles(f); } });

    $('do-save').addEventListener('click', savePattern);
    $('do-copy').addEventListener('click', () => copyText(editor.value));
    $('do-new').addEventListener('click', () => { replaceWith({ id: freshId(), name: 'My pattern' }, 'title: My pattern\ngauge: 20 sts 28 rows\nneedles: 4 mm\nyarn A: #2a6f97 Sea blue\n\nCast on 24 sts.\nRows 1-4: *k1, p1; rep from * to end.\nRow 5: k to end.\nRow 6: p to end.\nRepeat rows 5-6 8 more times.\nBind off all sts.', 'Blank pattern opened'); setTab('pattern'); });
    setupDownloads();

    addEventListener('pagehide', () => { if (editTimer) saveDraft(); }); // typed in the last half second
    document.addEventListener('keydown', e => {
      if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
      const t = e.target;
      if (t.closest && t.closest('input, textarea, select, [role=tab]')) return;
      if (e.key === ' ' && !(t.closest && t.closest('button'))) { e.preventDefault(); if (S.playing) pause(); else play(); }
      else if (e.key === ',') stepStitch(-1); else if (e.key === '.') stepStitch(1);
      else if (e.key === '[') stepRow(-1); else if (e.key === ']') stepRow(1);
    });

    new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
    let sizeRaf = 0;
    const stageSize = new ResizeObserver(() => { cancelAnimationFrame(sizeRaf); sizeRaf = requestAnimationFrame(() => { frameStage(); drawTicks(); }); });
    stageSize.observe($('stage')); stageSize.observe($('top')); stageSize.observe($('tools')); stageSize.observe($('ticks'));
  }

  function setColour(mode) {
    S.colour = mode;
    all('[data-colour]').forEach(b => press(b, b.dataset.colour === mode));
    V('setMode', mode); showLegend();
  }
  async function setShape(mode) {
    S.shape = mode;
    all('[data-shape]').forEach(b => press(b, b.dataset.shape === mode));
    if (running) { run(running); return; } // still knitting: start over with this shape
    if (!engine || !S.sim || !S.sim.n) return;
    const id = runId;
    busy('shaping', 0.05);
    try {
      const res = await engine.relayout({ mode }, (stage, f) => { if (id === runId) busy('shaping', stage && stage.f != null ? stage.f : f); });
      if (id !== runId || S.shape !== mode) return;
      S.layout = res.layout || res;
      V('setPose', S.layout);
      if (S.view !== 'follow') V('setView', S.view);
    } catch (e) {
      if (!(e && e.cancelled)) { console.error(e); toast('The fabric could not be reshaped'); }
    } finally { if (id === runId) busy(null); }
  }

  /** Saving files needs the host's help; without it the menu items stay hidden. */
  async function setupDownloads() {
    let dl = null;
    try { dl = await window.claude?.use("downloads"); } catch (e) { dl = null; }
    if (!dl) return;
    const name = () => (patternName(editor.value) || 'pattern').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'pattern';
    const save = async (filename, make) => {
      try { await dl.save({ filename, data: await make() }); } catch (e) { if (e && e.code !== 'cancelled') toast('The file was not saved'); }
    };
    $('do-image').hidden = $('do-text').hidden = false;
    $('do-text').addEventListener('click', () => save(name() + '.txt', () => editor.value));
    $('do-image').addEventListener('click', () => save(name() + (S.stage === 'chart' ? '-chart.png' : '.png'), () => S.stage === 'chart' || !viewer ? chartPicture() : viewer.snapshot()));
  }
  /** The whole chart of the current piece as one picture. */
  function chartPicture() {
    const m = KNIT.chartModel(S.sim, S.piece), c = document.createElement('canvas');
    const cell = clamp(Math.floor(Math.min(28, 4000 / (m.cols + 5), 4000 / (m.rows.length * m.ratio + 2))), 4, 28);
    const th = THEMES[isDark() ? 'dark' : 'light'];
    const width = m.cols * cell + m.gutterLeft + 48, height = m.rows.length * Math.round(cell * m.ratio) + 16;
    KNIT.drawChart(c, m, { width, height, cell, colors: yarnColours(), dpr: 1, theme: { gutter: th.bg, text: th.ink } });
    return toBlob(c, 'image/png');
  }

  function startViewer() {
    if (!KNIT.createViewer) { viewerError = 'The 3D view did not load.'; return; }
    if (typeof THREE === 'undefined') { viewerError = 'The 3D library did not load.'; return; }
    try {
      viewer = KNIT.createViewer($('view3d'));
      viewer.onPick = id => { if (id >= 0) { pause(); seek(id + 1); } };
      viewer.onGrabStart = (id, p) => { pause(); engine && engine.grab && engine.grab(id, p); };
      viewer.onGrabMove = p => engine && engine.move && engine.move(p);
      viewer.onGrabEnd = () => engine && engine.release && engine.release();
    } catch (e) { console.warn(e); viewer = null; viewerError = e && e.message || 'WebGL is turned off.'; }
  }
  /** The canvas fills the whole stage; the viewer is told how much of it the title and the tools cover. */
  function frameStage() {
    const box = $('stage').getBoundingClientRect(), tall = $('app').classList.contains('tall'), head = $('top').getBoundingClientRect(), tools = $('tools').getBoundingClientRect();
    // Long titles and a second row of tools must not lie on the chart.
    $('viewchart').style.top = Math.max(0, head.bottom - box.top) + 'px';
    $('viewchart').style.bottom = (tall ? 0 : Math.max(0, box.bottom - tools.top) + 6) + 'px';
    if (!viewer || S.stage !== '3d' || !box.width || !box.height) return;
    V('setInsets', { top: Math.max(0, head.bottom - box.top - (small.matches ? 8 : 26)), bottom: tall ? 6 : Math.max(0, box.bottom - tools.top) });
    V('resize');
  }
  function startEngine() {
    try {
      if (KNIT.createEngine) engine = KNIT.createEngine('js/');
    } catch (e) { console.warn(e); engine = null; }
    if (!engine && KNIT.compile && KNIT.simulate) { // no fabric shapes, but reading, counting and the chart go on
      engine = { run: async (text, opts) => { const sim = KNIT.simulate(KNIT.compile(text)); return { sim, layout: KNIT.layout ? KNIT.layout(sim, opts || {}) : null }; }, relayout: async opts => KNIT.layout(S.sim, opts) };
    }
    if (engine) engine.onPose = pose => {
      if (!S.layout || !pose || pose.pos && pose.pos.length !== S.sim.n * 3) return;
      S.layout = Object.assign({}, S.layout, pose); V('setPose', S.layout);
    };
  }

  /** Everything needed to come back exactly here after the page is replaced. */
  const snapshot = () => ({
    v: 1, doc: S.doc, text: editor.value, k: S.k, tab: S.tab, stage: S.stage, colour: S.colour, shape: S.shape, piece: S.piece,
    place: S.place, tall: $('app').classList.contains('tall'), chat: S.chat.map(m => ({ role: m.role, text: m.text, edits: m.edits, rows: m.rows, failed: m.failed })),
    bring: { mode: bringMode, text: $('bring-text').value, brief: $('bring-brief').value, extra: $('bring-extra').value, open: $('bring').open }, ask: $('ask-text').value
  });

  /** First visit: say what can be brought here, until something has been. */
  function welcome(on) { $('welcome').hidden = !on; }

  let started = false;
  function start(saved) {
    if (started) return;
    started = true;
    const back = saved && saved.v === 1 && typeof saved.text === 'string' ? saved : null;
    wire(); startEngine(); startViewer(); applyTheme(); frameStage();
    const first = (KNIT.library || [])[0];
    if (back) {
      S.doc = back.doc; S.shape = back.shape || 'relax'; S.piece = back.piece | 0; S.place = back.place | 0;
      S.chat = Array.isArray(back.chat) ? back.chat : [];
      editor.load(back.text);
      if (back.bring) { bringMode = back.bring.mode || 'paste'; $('bring-text').value = back.bring.text || ''; $('bring-brief').value = back.bring.brief || ''; $('bring-extra').value = back.bring.extra || ''; }
      $('ask-text').value = back.ask || '';
      setColour(back.colour || 'yarn'); all('[data-shape]').forEach(b => press(b, b.dataset.shape === S.shape));
      if (back.tall) setTall(true);
      setTab(TABS.includes(back.tab) ? back.tab : 'pattern');
      if (back.bring && back.bring.open) openBring(bringMode);
    } else if (store.draft && store.draft.text.trim()) {
      S.doc = { id: store.draft.id || freshId(), name: store.draft.name || '', saved: !!store.draft.saved };
      S.place = store.places[placeKey()] | 0;
      editor.load(store.draft.text);
    } else if (first) {
      S.doc = { id: first.id, name: first.name };
      S.place = store.places[first.id] | 0;
      editor.load(first.text);
    } else {
      S.doc = { id: 'draft', name: 'My pattern' };
      editor.load('title: First swatch\nyarn A: #b5342c Brick\n\nCast on 20 sts.\nRows 1-20: k to end.\nBind off all sts.');
    }
    welcome(!back && !store.draft && !store.saved.length);
    showTitle();
    if (back && back.stage === 'chart' || !viewer) setStage('chart');
    if (!viewer) toast('3D is not available in this browser, so here is the chart');
    run({ at: back ? back.k : 'last-rows' });
    window.claude?.hot?.snapshot(() => snapshot());
  }
  function boot(data) {
    try { start(data || {}); } catch (e) {
      console.error(e);
      note('Loopwise could not start', e && e.message || 'Reload the page to try again.');
    }
  }
  if (window.claude?.hot?.ready) window.claude.hot.ready(boot);
  else boot(window.claude?.hot?.data ?? {});
})();
