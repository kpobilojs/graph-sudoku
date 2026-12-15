#!/usr/bin/env node
// Adversarial QA of the run counter (labels on hover / strokes / keyboard cursor) and the finished-block caps of
// Auto-cross, on the built game (docs/index.html) in headless Chrome.
//   node tests/qa-counter-caps.test.js [section ...]      (build first: python3 tools/build.py)
// Sections: labels touch caps reach perf   (default: all)
// What is checked is what the board canvas SHOWS: an init script keeps a shadow model of the digits drawn on the
// cells canvas (fillText) and of what later paint covers them (opaque fillRect/clearRect), so stale or missing
// labels show up even when EdokuDebug.counterLabels() (computed fresh) looks right. Caps are checked against an
// independent model of a stroke + Auto-cross, and for soundness against EdokuCore.dpSolveLine.
// A FAIL line is a finding. Exit code 1 when any check fails.
'use strict';
// where a console message comes from (" @ url"): a failed font request's text alone may not name it
const srcOf = m => { try { const l = m.location(); return l && l.url ? ' @ ' + l.url : ''; } catch (e) { return ''; } };

const fs = require('fs');
const path = require('path');
const { launch } = require('./browser');
const Core = require('../src/core.js');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'test-output');
const URL = 'file://' + path.join(ROOT, 'docs', 'index.html');
fs.mkdirSync(OUT, { recursive: true });

let failures = 0, passes = 0;
const failed = [];
function check(cond, msg, detail) {
  if (cond) { passes++; console.log('  ok   ' + msg); }
  else { failures++; failed.push(msg); console.log('  FAIL ' + msg + (detail !== undefined ? '\n         ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : '')); }
}
const info = msg => console.log('  info ' + msg);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const put = (s, W, list) => { const a = s.split(''); for (const [r, c, ch] of list) a[r * W + c] = ch; return a.join(''); };
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
function puzzle(id) { const p = JSON.parse(fs.readFileSync(path.join(ROOT, 'puzzles', id + '.json'), 'utf8')); return Core.puzzleClues(p.art); }

// ---------- page instrumentation (init script) ----------
function shadowInit() {
  const P = CanvasRenderingContext2D.prototype;
  const ofr = P.fillRect, oft = P.fillText, ocr = P.clearRect;
  const S = window.__shadow = { labels: new Map(), fills: 0, fullClears: 0, texts: 0 };
  const isBoard = ctx => { const cv = ctx.canvas; return !!(cv && cv.dataset && cv.dataset.board === 'cells' && cv.closest && cv.closest('#vp')); };
  const erase = (ctx, x, y, w, h) => {
    const t = ctx.getTransform(), X = t.a * x + t.e, Y = t.d * y + t.f, Wd = t.a * w, Hd = t.d * h;
    if (Wd >= ctx.canvas.width - 1 && Hd >= ctx.canvas.height - 1) { S.fullClears++; S.labels.clear(); return; }
    for (const [k, l] of S.labels) if (l.x >= X && l.x < X + Wd && l.y >= Y && l.y < Y + Hd) S.labels.delete(k);
  };
  P.fillRect = function (x, y, w, h) { if (isBoard(this)) { S.fills++; if (this.globalAlpha >= 0.999) erase(this, x, y, w, h); } return ofr.apply(this, arguments); };
  P.clearRect = function (x, y, w, h) { if (isBoard(this)) erase(this, x, y, w, h); return ocr.apply(this, arguments); };
  P.fillText = function (text, x, y) {
    if (isBoard(this)) { const t = this.getTransform(), X = t.a * x + t.e, Y = t.d * y + t.f; S.labels.set(X.toFixed(1) + ',' + Y.toFixed(1), { text: String(text), x: X, y: Y, fill: String(this.fillStyle) }); S.texts++; }
    return oft.apply(this, arguments);
  };
  const oraf = window.requestAnimationFrame.bind(window);
  window.__raf = { n: 0, ms: 0, max: 0, on: false };
  window.requestAnimationFrame = cb => oraf(ts => { const t0 = performance.now(); try { cb(ts); } finally { const R = window.__raf; if (R.on) { const d = performance.now() - t0; R.n++; R.ms += d; R.max = Math.max(R.max, d); } } });
}

// ---------- harness ----------
let browser = null;
const VIEWPORTS = {
  desktop: { viewport: { width: 1366, height: 900 } },
  itch: { viewport: { width: 960, height: 640 } },
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
};
async function newPage(vp, scheme) {
  const ctx = await browser.newContext(Object.assign({ colorScheme: scheme || 'light' }, VIEWPORTS[vp]));
  const page = await ctx.newPage();
  page.errors = [];
  page.on('console', m => { if (m.type() === 'error') page.errors.push('console: ' + m.text() + srcOf(m)); });
  page.on('pageerror', e => page.errors.push('pageerror: ' + e.message));
  await page.addInitScript(shadowInit);
  await page.goto(URL);
  await page.waitForFunction(() => window.EdokuDebug && document.querySelector('#gallery-list .card'));
  await settle(page, 100);
  return page;
}
async function closePage(page, tag) {
  const errs = page.errors.filter(e => !/favicon|fonts\.g(oogleapis|static)|ERR_INTERNET_DISCONNECTED|net::ERR_NAME|net::ERR_CONN/.test(e));
  check(errs.length === 0, `${tag}: no console errors`, errs.slice(0, 5));
  await page.context().close();
}
async function settle(page, ms) { await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); if (ms) await sleep(ms); }
const state = page => page.evaluate(() => window.EdokuDebug.getState());
async function openP(page, id) {
  await page.evaluate(id => { try { for (const k of Object.keys(localStorage)) if (k.startsWith('edoku.v1.p.') && k.endsWith(id)) localStorage.removeItem(k); } catch (e) { /* ignore */ } }, id);
  await page.evaluate(id => window.EdokuDebug.openPuzzle(id), id); await settle(page, 150);
}
async function setSetting(page, key, on) {
  await page.evaluate(([k, on]) => { const i = document.querySelector(`[data-set="${k}"]`); i.checked = on; i.dispatchEvent(new Event('change')); }, [key, on]);
  await settle(page);
}
async function setCells(page, s) { await page.evaluate(s => window.EdokuDebug.setCells(s), s); await settle(page); }
// a cell's client centre WITHOUT the reveal-scroll of EdokuDebug.cellCenter (that would move the board under the pointer)
async function at(page, r, c) {
  return page.evaluate(([r, c]) => {
    const cv = document.querySelector('#vp [data-board="cells"]'), b = cv.getBoundingClientRect(), st = window.EdokuDebug.getState();
    return { x: b.left + (c + 0.5) * b.width / st.w, y: b.top + (r + 0.5) * b.height / st.h };
  }, [r, c]);
}
async function hover(page, r, c) { const p = await at(page, r, c); await page.mouse.move(p.x, p.y); await settle(page); }
async function touch(cdp, type, pts) {
  await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, i) => ({ x: p.x, y: p.y, id: p.id != null ? p.id : i, radiusX: 4, radiusY: 4, force: 1 })) });
}
// the labels the board canvas shows now → sorted "r,c=n"
async function drawn(page) {
  return page.evaluate(() => {
    const cv = document.querySelector('#vp [data-board="cells"]'), st = window.EdokuDebug.getState(), out = [];
    for (const l of window.__shadow.labels.values()) out.push(`${Math.floor(l.y / (cv.height / st.h))},${Math.floor(l.x / (cv.width / st.w))}=${l.text}`);
    return out.sort();
  });
}
const debugLabels = async page => (await page.evaluate(() => window.EdokuDebug.counterLabels())).map(l => `${l.r},${l.c}=${l.n}`).sort();
// the cells in view, worked out from the DOM: inside #vp, not under the sticky clue strips; a cell counts when no more
// than a quarter of it is hidden → {r0, r1, c0, c1} or null
async function viewRange(page) {
  return page.evaluate(() => {
    const vp = document.getElementById('vp'), b = vp.querySelector('[data-board="cells"]').getBoundingClientRect(), st = window.EdokuDebug.getState();
    const vr = vp.getBoundingClientRect(), rows = vp.querySelector('[data-board="row-clues"]').getBoundingClientRect(), cols = vp.querySelector('[data-board="col-clues"]').getBoundingClientRect();
    const cw = b.width / st.w, ch = b.height / st.h;
    const left = Math.max(vr.left + vp.clientLeft, rows.right), top = Math.max(vr.top + vp.clientTop, cols.bottom);
    const right = vr.left + vp.clientLeft + vp.clientWidth, bottom = vr.top + vp.clientTop + vp.clientHeight;
    let c0 = st.w, c1 = -1, r0 = st.h, r1 = -1;
    for (let c = 0; c < st.w; c++) { const x0 = b.left + c * cw, x1 = x0 + cw; if (x0 >= left - cw / 4 && x1 <= right + cw / 4) { c0 = Math.min(c0, c); c1 = c; } }
    for (let r = 0; r < st.h; r++) { const y0 = b.top + r * ch, y1 = y0 + ch; if (y0 >= top - ch / 4 && y1 <= bottom + ch / 4) { r0 = Math.min(r0, r); r1 = r; } }
    return c0 <= c1 && r0 <= r1 ? { r0, r1, c0, c1 } : null;
  });
}
// the expected labels for a probe cell (independent of the game): runs of same-kind cells (filled / not filled), no
// label for a run of one or for a light run that is the whole line. Each number goes in the run's first cell in view
// (top / leftmost), or its last one in view when that is the probe cell; a painting finger (touch) gets the end in
// view farther from it; the row run's number is dropped when both still share a cell.
function expectLabels(cells, W, H, r, c, axis, vis, touch) {
  if (r == null) return [];
  const dark = cells[r * W + c] === '#', same = i => (cells[i] === '#') === dark, out = [];
  const spot = (a, b, at, lo, hi) => {
    let s = Math.max(a, lo), e = Math.min(b, hi);
    if (s > e) { s = a; e = b; }
    const pref = touch && e - at > at - s ? [e, s] : [s, e];
    return pref[0] !== at ? pref[0] : pref[1];
  };
  let vCell = null;
  if (axis !== 'h') {
    let a = r, b = r;
    while (a > 0 && same((a - 1) * W + c)) a--;
    while (b < H - 1 && same((b + 1) * W + c)) b++;
    if (b > a && (dark || b - a + 1 < H)) { vCell = spot(a, b, r, vis ? vis.r0 : 0, vis ? vis.r1 : H - 1); out.push(`${vCell},${c}=${b - a + 1}`); }
  }
  if (axis !== 'v') {
    let a = c, b = c;
    while (a > 0 && same(r * W + a - 1)) a--;
    while (b < W - 1 && same(r * W + b + 1)) b++;
    if (b > a && (dark || b - a + 1 < W)) { const hc = spot(a, b, c, vis ? vis.c0 : 0, vis ? vis.c1 : W - 1); if (!(vCell === r && hc === c)) out.push(`${r},${hc}=${b - a + 1}`); }
  }
  return out.sort();
}
async function expectNow(page, tag, msg, probe, axis, touch) {
  const st = await state(page);
  const want = probe ? expectLabels(st.cells, st.w, st.h, probe[0], probe[1], axis || null, await viewRange(page), touch) : [];
  const got = await drawn(page), dbg = await debugLabels(page);
  check(got.join() === want.join() && dbg.join() === want.join(), `${tag}: ${msg} [${got.join(' ')}]`, { want, drawn: got, debug: dbg });
}
const cursorCell = async page => { const m = /Row (\d+).*column (\d+)/.exec(await page.evaluate(() => document.getElementById('sr-cursor').textContent)); return [+m[1] - 1, +m[2] - 1]; };

// =====================================================================================================
// LABELS: drawn digits on every kind of cell, edges and corners; stale labels; drags; keyboard; the win
// =====================================================================================================
async function sectionLabels() {
  for (const [vp, scheme] of [['desktop', 'light'], ['itch', 'dark']]) {
    const tag = `${vp}-${scheme}`;
    console.log(`\n== labels (${tag})`);
    const page = await newPage(vp, scheme);
    // hover sweep on random boards (fills, crosses, a few wrong fills): corners and edges first
    for (const [id, seed, n] of [['tea-cup', 7, 50], ['mushroom', 9, 25], ['cat-paw', 11, 100]]) {
      await openP(page, id);
      await setSetting(page, 'autocross', false);
      const sol = await page.evaluate(() => window.EdokuDebug.solution()), R = rng(seed);
      await setCells(page, Array.from(sol, ch => (ch === '#' ? (R() < 0.6 ? '#' : R() < 0.3 ? 'x' : '.') : (R() < 0.35 ? 'x' : R() < 0.04 ? '#' : '.'))).join(''));
      const st = await state(page), W = st.w, H = st.h, pts = [[0, 0], [0, W - 1], [H - 1, 0], [H - 1, W - 1], [0, W >> 1], [H - 1, W >> 1], [H >> 1, 0], [H >> 1, W - 1]];
      while (pts.length < n) pts.push([(R() * H) | 0, (R() * W) | 0]);
      const bad = [], vis = await viewRange(page);
      for (const [r, c] of pts) {
        await hover(page, r, c);
        const got = await drawn(page), want = expectLabels(st.cells, W, H, r, c, null, vis);
        if (got.join() !== want.join() && bad.length < 4) bad.push({ r, c, got, want });
      }
      check(!bad.length, `${tag}: ${id}: the digits drawn match both runs of ${pts.length} hovered cells (edges and corners included)`, bad);
    }
    // stale: the board changes under a still pointer
    await openP(page, 'tea-cup');
    await setSetting(page, 'autocross', false);
    let st = await state(page); const W = st.w, H = st.h, blank = '.'.repeat(W * H);
    await setCells(page, blank);
    const a = await at(page, 4, 1), b = await at(page, 4, 6);
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 6 }); await page.mouse.up();
    await hover(page, 4, 3);
    await expectNow(page, tag, 'after a drag the hovered cell shows both runs', [4, 3]);
    await page.keyboard.press('Control+z'); await settle(page);
    await expectNow(page, tag, 'Ctrl+Z under a still pointer: the digits follow the board', [4, 3]);
    await page.keyboard.press('Control+y'); await settle(page);
    await expectNow(page, tag, 'Ctrl+Y under a still pointer: the digits follow the board', [4, 3]);
    // leaving and reopening under a still pointer
    await page.keyboard.press('Escape'); await settle(page, 100);
    check((await drawn(page)).length === 0, `${tag}: leaving for the gallery leaves no digits behind`);
    await page.evaluate(() => window.EdokuDebug.openPuzzle('tea-cup')); await settle(page, 150);
    await expectNow(page, tag, 'a reopened puzzle shows nothing until the pointer moves', null);
    // zoom under the pointer
    await hover(page, 4, 3);
    await page.keyboard.down('Control'); await page.mouse.wheel(0, -200); await page.keyboard.up('Control'); await settle(page, 50);
    await expectNow(page, tag, 'ctrl+wheel zoom drops the pointer\'s digits', null);
    await page.keyboard.press('Escape'); await settle(page, 80);
    await openP(page, 'tea-cup');
    await setSetting(page, 'autocross', false);
    // a drag: both runs, then the locked axis only (also back on the start cell, perpendicular, past the edge)
    await setCells(page, put(blank, W, [[5, 5, '#'], [6, 5, '#'], [5, 0, 'x'], [2, 3, '#'], [3, 3, '#']]));
    const s0 = await at(page, 5, 3);
    await page.mouse.move(s0.x, s0.y); await page.mouse.down(); await settle(page);
    await expectNow(page, tag, 'mouse down: both runs of the painted cell', [5, 3], null);
    for (const cc of [4, 2]) { const q = await at(page, 5, cc); await page.mouse.move(q.x, q.y); await settle(page); await expectNow(page, tag, `dragging along the row to column ${cc}: only the row run`, [5, cc], 'h'); }
    await page.mouse.move(s0.x, s0.y); await settle(page);
    await expectNow(page, tag, 'back on the start cell: still only the row run', [5, 3], 'h');
    const pp = await at(page, 8, 3); await page.mouse.move(pp.x, pp.y); await settle(page);
    await expectNow(page, tag, 'moving across the locked axis: still only the row run', [5, 3], 'h');
    const far = await at(page, 5, -4); await page.mouse.move(far.x, far.y); await settle(page);
    await expectNow(page, tag, 'past the board edge: the clamped cell\'s row run', [5, 0], 'h');
    const t = await page.locator('#g-title').boundingBox();
    await page.mouse.move(t.x + 5, t.y + 5); await page.mouse.up(); await settle(page, 50);
    await expectNow(page, tag, 'released off the board: nothing', null);
    // a right-drag down a column (crosses are light)
    const v0 = await at(page, 5, 7), v1 = await at(page, 7, 7);
    await page.mouse.move(v0.x, v0.y); await page.mouse.down({ button: 'right' }); await page.mouse.move(v1.x, v1.y, { steps: 3 }); await settle(page);
    await expectNow(page, tag, 'a right-drag down a column: only the column run', [7, 7], 'v');
    await page.mouse.up({ button: 'right' }); await settle(page);
    await expectNow(page, tag, 'after the right-drag: both runs of the hovered cell', [7, 7]);
    // keyboard
    await page.locator('#vp').focus();
    await page.keyboard.press('ArrowLeft'); await settle(page);
    await expectNow(page, tag, 'an arrow key while the mouse rests on the board: the cursor\'s runs', await cursorCell(page));
    await page.keyboard.down(' '); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft'); await settle(page);
    await expectNow(page, tag, 'Space held + arrows: the cursor\'s runs', await cursorCell(page));
    await page.keyboard.up(' '); await settle(page);
    await page.mouse.move(t.x + 5, t.y + 5); await settle(page);
    await expectNow(page, tag, 'the mouse leaves while the board has focus: the cursor\'s runs', await cursorCell(page));
    await page.keyboard.press('Control+z'); await settle(page);
    await expectNow(page, tag, 'Ctrl+Z with the cursor\'s digits shown: they follow', await cursorCell(page));
    await page.keyboard.press('Tab'); await settle(page);
    await expectNow(page, tag, 'Tab away from the board: nothing', null);
    // the win under the pointer (animated and reduced motion)
    for (const reduced of [false, true]) {
      await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
      await page.keyboard.press('Escape'); await settle(page, 80);
      await openP(page, 'tea-cup');
      const sol = await page.evaluate(() => window.EdokuDebug.solution()), last = sol.indexOf('#'), lr = (last / W) | 0, lc = last % W;
      await setCells(page, put(sol, W, [[lr, lc, '.']]));
      await hover(page, lr, lc);
      const pre = await drawn(page);
      await page.mouse.down(); await page.mouse.up(); await settle(page, 30);
      const mid = await drawn(page);
      await sleep(1600); await settle(page);
      const end = await drawn(page);
      const q = await at(page, 2, 2); await page.mouse.move(q.x, q.y); await settle(page);
      const pic = await drawn(page);
      st = await state(page);
      check(st.mode !== 'play' && pre.length > 0 && !mid.length && !end.length && !pic.length, `${tag}: a winning click clears the digits, and the picture never gets any (reduced motion ${reduced}; ${pre.length}/${mid.length}/${end.length}/${pic.length})`);
    }
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await closePage(page, tag);
  }
}

// =====================================================================================================
// TOUCH: nothing while a finger rests or after it lifts; the stroke's run while it paints
// =====================================================================================================
async function sectionTouch() {
  for (const scheme of ['light', 'dark']) {
    const tag = 'phone-' + scheme;
    console.log(`\n== touch (${tag})`);
    const page = await newPage('phone', scheme);
    const cdp = await page.context().newCDPSession(page);
    for (const id of ['tea-cup', 'cat-paw']) {
      await openP(page, id);
      await setSetting(page, 'autocross', false);
      const st = await state(page), W = st.w, H = st.h;
      const R0 = id === 'cat-paw' ? 12 : 4, C0 = id === 'cat-paw' ? 10 : 3;
      await setCells(page, put('.'.repeat(W * H), W, [[R0, C0 + 2, '#'], [R0 + 1, C0 + 2, '#'], [R0, C0 - 1, 'x']]));
      let a = await at(page, R0, C0);
      await touch(cdp, 'touchStart', [a]); await settle(page);
      await expectNow(page, tag, `${id}: a resting finger shows nothing`, null);
      await touch(cdp, 'touchEnd', []); await settle(page, 400);
      await expectNow(page, tag, `${id}: after a tap nothing (no compatibility hover)`, null);
      a = await at(page, R0, C0 + 1); const b = await at(page, R0, C0 + 5);
      await touch(cdp, 'touchStart', [a]);
      for (let k = 1; k <= 4; k++) await touch(cdp, 'touchMove', [{ x: a.x + (b.x - a.x) * k / 4, y: a.y }]);
      await settle(page);
      await expectNow(page, tag, `${id}: painting along the row: only the row run`, [R0, C0 + 5], 'h', true);
      await touch(cdp, 'touchEnd', []); await settle(page, 300);
      await expectNow(page, tag, `${id}: the lift clears the digits`, null);
      a = await at(page, R0 + 3, C0);
      await touch(cdp, 'touchStart', [a]); await sleep(650); await settle(page);
      await expectNow(page, tag, `${id}: a long-press (cross) shows both runs`, [R0 + 3, C0], null, true);
      const rEnd = Math.min(H - 1, R0 + 6), c2 = await at(page, rEnd, C0);
      for (let k = 1; k <= 3; k++) await touch(cdp, 'touchMove', [{ x: a.x, y: a.y + (c2.y - a.y) * k / 3 }]);
      await settle(page);
      await expectNow(page, tag, `${id}: the long-press dragged down: only the column run`, [rEnd, C0], 'v', true);
      await touch(cdp, 'touchEnd', []); await settle(page, 50);
      await expectNow(page, tag, `${id}: lift after the long-press drag: nothing`, null);
      a = await at(page, R0 + 2, C0 + 1); const d = await at(page, R0 + 2, C0 + 4);
      await touch(cdp, 'touchStart', [a]);
      for (let k = 1; k <= 3; k++) await touch(cdp, 'touchMove', [{ x: a.x + (d.x - a.x) * k / 3, y: a.y }]);
      await touch(cdp, 'touchStart', [{ x: d.x, y: d.y, id: 0 }, { x: d.x - 60, y: d.y + 40, id: 1 }]); await settle(page);
      await expectNow(page, tag, `${id}: a second finger (pinch) clears the digits`, null);
      await touch(cdp, 'touchEnd', [{ x: d.x - 60, y: d.y + 40, id: 1 }]); await touch(cdp, 'touchEnd', []); await settle(page, 50);
      await expectNow(page, tag, `${id}: all fingers lifted: nothing`, null);
    }
    await cdp.detach();
    await closePage(page, tag);
  }
}

// =====================================================================================================
// CAPS: a model of stroke + Auto-cross, soundness vs dpSolveLine, undo granularity, never fighting the player
// =====================================================================================================
const V = ch => (ch === '#' ? 1 : ch === 'x' ? 0 : -1);
function lineAt(g, W, H, kind, k) { const o = []; if (kind === 'row') for (let c = 0; c < W; c++) o.push(V(g[k * W + c])); else for (let r = 0; r < H; r++) o.push(V(g[r * W + k])); return o; }
function runs(line) { const o = []; let s = -1; for (let i = 0; i <= line.length; i++) { if (i < line.length && line[i] === 1) { if (s < 0) s = i; } else if (s >= 0) { o.push([s, i - 1]); s = -1; } } return o; }
// auto: the cells holding a cross Auto-cross placed that the player hasn't changed since (updated in place)
function model(before, W, H, rows, cols, seg, tool, auto) {
  const g = before.split(''), v0 = before[seg[0]];
  const mode = tool === 'erase' ? 'erase' : tool === 'fill' ? (v0 === '#' ? 'unfill' : 'fill') : (v0 === 'x' ? 'uncross' : 'cross');
  const startVal = tool === 'erase' ? '.' : tool === 'fill' ? (v0 === '#' ? '.' : v0 === 'x' ? 'x' : '#') : (v0 === 'x' ? '.' : v0 === '#' ? '#' : 'x');
  const target = o => (mode === 'fill' ? (o === '.' ? '#' : o) : mode === 'cross' ? (o === '.' ? 'x' : o) : mode === 'unfill' ? (o === '#' ? '.' : o) : mode === 'uncross' ? (o === 'x' ? '.' : o) : '.');
  const changes = [];
  for (const i of seg) { const nv = i === seg[0] ? startVal : target(before[i]); if (nv !== g[i]) { changes.push({ i, from: before[i], to: nv }); g[i] = nv; } }
  const post = g.join(''), caps = new Set(), whole = new Set();
  const cleared = new Set(changes.filter(ch => ch.from === 'x' && ch.to !== 'x').map(ch => ch.i));
  const grewR = new Map(), grewC = new Map(), rs = new Set(), cs = new Set();
  for (const ch of changes) {
    const r = (ch.i / W) | 0, c = ch.i % W;
    if ((ch.from === '#') !== (ch.to === '#')) { rs.add(r); cs.add(c); }
    if (ch.to === '#' && ch.from !== '#') { (grewR.get(r) || grewR.set(r, []).get(r)).push(c); (grewC.get(c) || grewC.set(c, []).get(c)).push(r); }
  }
  const capLine = (kind, k, touched) => {
    const clue = kind === 'row' ? rows[k] : cols[k]; if (!clue.length) return;
    const max = Math.max(...clue), line = lineAt(post, W, H, kind, k);
    for (const [a, b] of runs(line)) {
      if (b - a + 1 !== max || !touched.some(t => t >= a && t <= b)) continue;
      for (const p of [a - 1, b + 1]) if (p >= 0 && p < line.length && line[p] === -1) { const i = kind === 'row' ? k * W + p : p * W + k; if (!cleared.has(i)) caps.add(i); }
    }
  };
  for (const [r, t] of grewR) capLine('row', r, t);
  for (const [c, t] of grewC) capLine('col', c, t);
  const exact = (kind, k) => Core.cluesOf(lineAt(post, W, H, kind, k).map(v => (v === 1 ? 1 : 0))).join() === (kind === 'row' ? rows[k] : cols[k]).join();
  for (const r of rs) if (exact('row', r)) for (let c = 0; c < W; c++) { const i = r * W + c; if (post[i] === '.' && !cleared.has(i)) whole.add(i); }
  for (const c of cs) if (exact('col', c)) for (let r = 0; r < H; r++) { const i = r * W + c; if (post[i] === '.' && !cleared.has(i)) whole.add(i); }
  // taking it back: a stroke that removes fills drops the auto-crosses of those rows / columns that neither line
  // still justifies (a finished line, or a neighbouring filled run as long as the biggest number)
  for (const ch of changes) auto.delete(ch.i);
  const shrunkR = new Set(), shrunkC = new Set(), drops = new Set();
  for (const ch of changes) if (ch.from === '#' && ch.to !== '#') { shrunkR.add((ch.i / W) | 0); shrunkC.add(ch.i % W); }
  const kept = (kind, k, p) => {
    if (exact(kind, k)) return true;
    const clue = kind === 'row' ? rows[k] : cols[k], line = lineAt(post, W, H, kind, k);
    if (!clue.length) return false;
    const max = Math.max(...clue);
    let n1 = 0, n2 = 0;
    for (let q = p - 1; q >= 0 && line[q] === 1; q--) n1++;
    for (let q = p + 1; q < line.length && line[q] === 1; q++) n2++;
    return n1 === max || n2 === max;
  };
  for (const i of auto) {
    const r = (i / W) | 0, c = i % W;
    if (post[i] === 'x' && (shrunkR.has(r) || shrunkC.has(c)) && !kept('row', r, c) && !kept('col', c, r)) drops.add(i);
  }
  for (const i of caps) { g[i] = 'x'; auto.add(i); }
  for (const i of whole) { g[i] = 'x'; auto.add(i); }
  for (const i of drops) { g[i] = '.'; auto.delete(i); }
  return { post, caps, drops, expected: g.join('') };
}
async function strokeCells(page, cells, button) {
  const pts = []; for (const [r, c] of cells) pts.push(await at(page, r, c));
  await page.mouse.move(pts[0].x, pts[0].y); await page.mouse.down({ button: button || 'left' });
  for (let k = 1; k < pts.length; k++) await page.mouse.move(pts[k].x, pts[k].y, { steps: 1 });
  await page.mouse.up({ button: button || 'left' }); await settle(page);
}
const colStr = (s, W, H, c) => { let o = ''; for (let r = 0; r < H; r++) o += s[r * W + c]; return o; };

async function sectionCaps() {
  console.log('\n== caps (desktop mouse, real puzzles)');
  const page = await newPage('desktop');
  const T = { strokes: 0, caps: 0, drops: 0, consistent: 0, unsound: 0, mismatch: 0, undoBad: 0 };
  const ex = [];
  for (const id of ['tea-cup', 'lantern', 'panda', 'cat-paw']) {
    const { rows, cols, W, H } = puzzle(id);
    for (const [seedK, dens] of [[1, 0.3], [2, 0.6], [3, 0.85]]) {
      await page.keyboard.press('Escape').catch(() => {});
      await openP(page, id);
      await setSetting(page, 'autocross', false); // the start board holds no auto-crosses
      const sol = await page.evaluate(() => window.EdokuDebug.solution()), R = rng(id.length * 1000 + seedK * 77);
      // Auto-cross's bookkeeping now survives re-opening the puzzle (it is saved with the undo history), so the
      // previous round's auto-crosses would still count as such; an empty board first makes every cell the player's
      await setCells(page, '.'.repeat(sol.length));
      await setCells(page, Array.from(sol, ch => (ch === '#' ? (R() < dens ? '#' : R() < 0.15 ? 'x' : '.') : (R() < dens * 0.6 ? 'x' : R() < 0.05 ? '#' : '.'))).join(''));
      await setSetting(page, 'autocross', true);
      let cur = (await state(page)).cells, tool = 'fill';
      const auto = new Set();
      await page.keyboard.press('1');
      for (let n = 0; n < 40; n++) {
        const tr = R(), want = tr < 0.72 ? 'fill' : tr < 0.88 ? 'erase' : 'cross';
        if (want !== tool) { await page.keyboard.press(want === 'fill' ? '1' : want === 'cross' ? '2' : '3'); tool = want; }
        const kind = R() < 0.5 ? 'row' : 'col', k = (R() * (kind === 'row' ? H : W)) | 0, len = kind === 'row' ? W : H, sr = runs(lineAt(sol, W, H, kind, k));
        let a, b;
        if (tool === 'fill' && sr.length && R() < 0.6) { [a, b] = sr[(R() * sr.length) | 0]; if (R() < 0.3) { if (R() < 0.5 && a > 0) a--; else if (b < len - 1) b++; } if (R() < 0.5) [a, b] = [b, a]; }
        else { a = (R() * len) | 0; b = Math.max(0, Math.min(len - 1, a + ((R() * 9) | 0) - 4)); }
        const pos = []; for (let x = a, s = b >= a ? 1 : -1; ; x += s) { pos.push(x); if (x === b) break; }
        const rc = pos.map(p => (kind === 'row' ? [k, p] : [p, k])), before = cur;
        const m = model(before, W, H, rows, cols, rc.map(([r, c]) => r * W + c), tool, auto);
        T.drops += m.drops.size;
        await strokeCells(page, rc);
        const st = await state(page); cur = st.cells; T.strokes++;
        if (cur !== m.expected) {
          T.mismatch++;
          if (ex.length < 6) { const d = []; for (let i = 0; i < cur.length; i++) if (cur[i] !== m.expected[i]) d.push(`(${(i / W) | 0},${i % W}) ${before[i]}→${cur[i]} want ${m.expected[i]}`); ex.push({ id, tool, kind, k, a, b, d: d.slice(0, 5) }); }
        }
        for (const i of m.caps) {
          T.caps++;
          const r = (i / W) | 0, c = i % W;
          for (const [kd, kk, p] of [['row', r, c], ['col', c, r]]) {
            const line = lineAt(m.post, W, H, kd, kk), clue = kd === 'row' ? rows[kk] : cols[kk], max = clue.length ? Math.max(...clue) : 0;
            if (!runs(line).some(([x, y]) => y - x + 1 === max && (x - 1 === p || y + 1 === p))) continue;
            const dp = Core.dpSolveLine(clue, line);
            if (dp) { T.consistent++; if (dp[p] !== 0) { T.unsound++; if (ex.length < 10) ex.push({ unsound: { id, kd, kk, p, clue, line: line.join(',') } }); } }
          }
        }
        if (st.mode !== 'play') break;
        if (R() < 0.15 && cur !== before) {
          await page.keyboard.press('Control+z'); await settle(page);
          const u = (await state(page)).cells;
          await page.keyboard.press('Control+y'); await settle(page);
          if (u !== before || (await state(page)).cells !== cur) T.undoBad++;
        }
      }
    }
  }
  info(JSON.stringify(T));
  check(T.mismatch === 0 && T.drops > 0, `${T.strokes} random strokes on real puzzles match an independent model of stroke + Auto-cross (${T.drops} auto-crosses taken back)`, ex);
  check(T.unsound === 0 && T.consistent > 30, `no cap contradicts a consistent line (dpSolveLine; ${T.consistent} checks)`);
  check(T.undoBad === 0, 'one Ctrl+Z takes back a stroke with its auto-crosses; Ctrl+Y puts both back');

  // specific cases on Teacup (column 2 is "1 5 1": the 5 is rows 3..7; column 5 is "1 7"; column 8 is "1 1 1")
  await openP(page, 'tea-cup');
  await setSetting(page, 'autocross', true);
  let st = await state(page); const W = st.w, H = st.h, blank = '.'.repeat(W * H);
  await setCells(page, blank);
  await page.keyboard.press('1');
  const colCells = (c, r0, r1) => { const o = []; for (let r = r0; r <= r1; r++) o.push([r, c]); return o; };
  await strokeCells(page, colCells(5, 3, 9).reverse());
  st = await state(page);
  let cs = await page.evaluate(() => window.EdokuDebug.clueStatus('col', 5));
  check(colStr(st.cells, W, H, 5) === '..x#######' && cs.done.join() === 'false,true', `the user's Teacup case: column "1 7", the 7 painted upwards to the bottom edge is capped above and its 7 fades (${colStr(st.cells, W, H, 5)}; ${cs.done})`);
  await strokeCells(page, colCells(2, 3, 7));
  st = await state(page);
  cs = await page.evaluate(() => window.EdokuDebug.clueStatus('col', 2));
  check(colStr(st.cells, W, H, 2) === '..x#####x.', `column "1 5 1": the 5 in mid-column is capped above and below (${colStr(st.cells, W, H, 2)})`);
  check(cs.done[1] === true, `column "1 5 1": the capped 5 fades like the user's 7 does (clueStatus.done ${cs.done})`);
  // never fight: erase a cap, then fill elsewhere in the same line (another run): the cap stays away
  await page.keyboard.press('3'); await strokeCells(page, [[2, 2]]); await page.keyboard.press('1');
  await strokeCells(page, [[9, 2]]);
  st = await state(page);
  check(st.cells[2 * W + 2] === '.', `an erased cap does not come back when another run of its line is filled (${colStr(st.cells, W, H, 2)})`);
  // a mis-tap in a "1 1 1" column, corrected by tapping it again with Fill (or erasing it): no crosses may be left
  // behind that the player never placed (here they land on cells of two "9" rows)
  await setCells(page, blank);
  await strokeCells(page, [[5, 8]]);
  const after1 = colStr((await state(page)).cells, W, H, 8);
  await strokeCells(page, [[5, 8]]);
  st = await state(page);
  const sol = await page.evaluate(() => window.EdokuDebug.solution()), orphans = [];
  for (let i = 0; i < sol.length; i++) if (st.cells[i] === 'x' && sol[i] === '#') orphans.push(`(${(i / W) | 0},${i % W})`);
  check(orphans.length === 0, `a mis-tap corrected by a second tap leaves no auto-crosses behind (column 8: ${after1} → ${colStr(st.cells, W, H, 8)}; wrong crosses ${orphans.join(' ') || 'none'})`);
  await page.screenshot({ path: path.join(OUT, 'qa-caps-mistap.png') });
  const u1 = st.undo;
  await page.keyboard.press('Control+z'); await settle(page);
  check(colStr((await state(page)).cells, W, H, 8) === after1, `Undo of the correction brings the fill back with its crosses (${colStr((await state(page)).cells, W, H, 8)})`);
  await page.keyboard.press('Control+y'); await settle(page);
  st = await state(page);
  check(colStr(st.cells, W, H, 8) === '..........' && st.undo === u1, `Redo takes them away again, as one step (${colStr(st.cells, W, H, 8)})`);
  // the same with the eraser
  await strokeCells(page, [[5, 8]]);
  await page.keyboard.press('3'); await strokeCells(page, [[5, 8]]); await page.keyboard.press('1');
  st = await state(page);
  check(colStr(st.cells, W, H, 8) === '..........', `a mis-tap erased with the eraser leaves no auto-crosses behind (${colStr(st.cells, W, H, 8)})`);
  // a cross the player placed (or touched) is theirs: taking back the fill leaves it alone
  await strokeCells(page, [[5, 8]]); // ....x#x...
  await strokeCells(page, [[4, 8]], 'right'); await strokeCells(page, [[4, 8]], 'right'); // the player clears and re-crosses (4,8)
  await strokeCells(page, [[5, 8]]); // un-fill
  st = await state(page);
  check(colStr(st.cells, W, H, 8) === '....x.....', `after an un-fill, a cross the player re-made stays and the untouched auto-cross goes (${colStr(st.cells, W, H, 8)})`);
  // a cap still justified by its other line stays: row 0 is "1 1", so a fill at (0,3) is capped at (0,2) and (0,4);
  // column 4 is "7": its 7 in rows 1..7 also closes at (0,4). Un-filling (0,3) takes back (0,2) only.
  await setCells(page, blank);
  await strokeCells(page, [[0, 3]]);
  await strokeCells(page, colCells(4, 1, 7));
  const two = (await state(page)).cells;
  await strokeCells(page, [[0, 3]]);
  st = await state(page);
  check(two.slice(0, 5) === '..x#x' && st.cells === put(two, W, [[0, 2, '.'], [0, 3, '.']]), `un-filling takes back only the crosses no line justifies any more (row 0: ${two.slice(0, 10)} → ${st.cells.slice(0, 10)})`);
  // off: no caps
  await setSetting(page, 'autocross', false);
  await setCells(page, blank);
  await strokeCells(page, colCells(2, 3, 7));
  st = await state(page);
  check(colStr(st.cells, W, H, 2) === '...#####..', 'Auto-cross off: no caps');
  await setSetting(page, 'autocross', true);
  await closePage(page, 'caps');
}

// =====================================================================================================
// REACH: can the player actually see the number? (scrolled boards, the finger)
// =====================================================================================================
async function sectionReach() {
  console.log('\n== reach (phone)');
  const page = await newPage('phone');
  const cdp = await page.context().newCDPSession(page);
  await openP(page, 'tea-cup');
  await setSetting(page, 'autocross', false);
  let st = await state(page);
  await setCells(page, '.'.repeat(st.w * st.h));
  for (const [name, from, to] of [['leftwards along row 4', [4, 7], [4, 2]], ['upwards along column 6', [8, 6], [3, 6]]]) {
    const a = await at(page, ...from), b = await at(page, ...to);
    await touch(cdp, 'touchStart', [a]);
    for (let k = 1; k <= 5; k++) await touch(cdp, 'touchMove', [{ x: a.x + (b.x - a.x) * k / 5, y: a.y + (b.y - a.y) * k / 5 }]);
    await settle(page);
    const got = await drawn(page);
    check(got.length && !got.some(s => s.startsWith(`${to[0]},${to[1]}=`)), `painting ${name}: the number is not under the finger (digits ${got.join(' ')}, finger on ${to})`);
    await touch(cdp, 'touchEnd', []); await settle(page);
    await page.keyboard.press('Control+z'); await settle(page);
  }
  // Cat's Paw (30×25) is wider than a phone: the board is panned; the run's first cell sits under the row clues
  await openP(page, 'cat-paw');
  await setSetting(page, 'autocross', false);
  st = await state(page);
  await setCells(page, put('.'.repeat(st.w * st.h), st.w, Array.from({ length: 16 }, (_, k) => [12, 5 + k, '#'])));
  await page.evaluate(() => { const v = document.getElementById('vp'); v.scrollLeft = v.scrollWidth; });
  await settle(page, 100);
  const a = await at(page, 12, 21), b = await at(page, 12, 24);
  await touch(cdp, 'touchStart', [a]);
  for (let k = 1; k <= 4; k++) await touch(cdp, 'touchMove', [{ x: a.x + (b.x - a.x) * k / 4, y: a.y }]);
  await settle(page);
  const got = await drawn(page);
  const lc = got.length === 1 ? +/^12,(\d+)=20$/.exec(got[0])?.[1] : NaN;
  const vis = await page.evaluate(lc => {
    const rows = document.querySelector('#vp [data-board="row-clues"]').getBoundingClientRect(), cv = document.querySelector('#vp [data-board="cells"]').getBoundingClientRect(), st = window.EdokuDebug.getState();
    return { x0: Math.round(cv.left + lc * cv.width / st.w), x1: Math.round(cv.left + (lc + 1) * cv.width / st.w), strip: Math.round(rows.right), right: Math.round(document.getElementById('vp').getBoundingClientRect().right) };
  }, lc);
  check(lc >= 5 && lc <= 21 && vis.x0 >= vis.strip - 2 && vis.x1 <= vis.right, `30×25 on a phone, board panned right, painting row 12 onto a run that starts at column 5: its number is in view, away from the finger (digits ${got.join(' ')} at x ${vis.x0}..${vis.x1}; the sticky row clues end at x ${vis.strip})`);
  await page.screenshot({ path: path.join(OUT, 'qa-counter-offscreen.png') });
  await touch(cdp, 'touchEnd', []);
  await cdp.detach();
  await closePage(page, 'reach');
}

// =====================================================================================================
// PERF: hover and drag on the 30×25 (counter on vs off), no full redraws
// =====================================================================================================
async function sectionPerf() {
  console.log('\n== perf (desktop, 30×25, CPU ×4)');
  const page = await newPage('desktop');
  const cdp = await page.context().newCDPSession(page);
  await openP(page, 'cat-paw');
  await setSetting(page, 'autocross', false);
  const st = await state(page), W = st.w, H = st.h, sol = await page.evaluate(() => window.EdokuDebug.solution()), R = rng(5);
  await setCells(page, Array.from(sol, ch => (ch === '#' ? (R() < 0.7 ? '#' : '.') : (R() < 0.4 ? 'x' : '.'))).join(''));
  const pts = []; for (let r = 2; r < H; r += 3) for (let c = 0; c < W; c++) pts.push(await at(page, r, (r % 2) ? W - 1 - c : c));
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const res = {};
  for (const on of [true, false]) {
    await setSetting(page, 'counter', on);
    await page.evaluate(() => { const R = window.__raf; R.n = 0; R.ms = 0; R.max = 0; R.on = true; window.__shadow.fullClears = 0; window.__shadow.fills = 0; });
    for (const p of pts) await page.mouse.move(p.x, p.y);
    await settle(page);
    res[on ? 'on' : 'off'] = await page.evaluate(() => { const R = window.__raf; R.on = false; return { frames: R.n, avg: R.ms / Math.max(1, R.n), max: R.max, full: window.__shadow.fullClears, fills: window.__shadow.fills }; });
  }
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  info(`hover ${pts.length} cells: counter on avg ${res.on.avg.toFixed(2)} ms/frame (max ${res.on.max.toFixed(1)}), off ${res.off.avg.toFixed(2)} (max ${res.off.max.toFixed(1)}); board fillRect/move on ${(res.on.fills / pts.length).toFixed(1)} off ${(res.off.fills / pts.length).toFixed(1)}`);
  check(res.on.full === 0, 'hovering never repaints the whole board');
  check(res.on.avg < 4 && res.on.avg - res.off.avg < 1, `the counter adds little per frame at CPU ×4 (${res.on.avg.toFixed(2)} vs ${res.off.avg.toFixed(2)} ms)`);
  check(res.on.fills - res.off.fills < pts.length * 6, 'the counter repaints only a few cells per move');
  await setSetting(page, 'counter', true);
  await cdp.detach();
  await closePage(page, 'perf');
}

async function main() {
  const want = process.argv.slice(2);
  const all = { labels: sectionLabels, touch: sectionTouch, caps: sectionCaps, reach: sectionReach, perf: sectionPerf };
  browser = await launch();
  try {
    for (const [name, fn] of Object.entries(all)) if (!want.length || want.includes(name)) await fn();
  } finally { await browser.close(); }
  console.log(`\n${passes} passed, ${failures} failed.`);
  if (failures) { console.log('Findings:'); for (const f of failed) console.log('  - ' + f); }
  process.exit(failures ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(2); });
