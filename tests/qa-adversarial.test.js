#!/usr/bin/env node
// Adversarial QA / play-test of the built game (docs/index.html) in headless Chrome.
//   node tests/qa-adversarial.test.js [section ...]      (build first: python3 tools/build.py)
// Sections: input touch keys undo clues timer win hints solver persist embed perf text extras review  (default: all)
// Every check states the expected behaviour from SPEC.md; a FAIL line is a finding. Screenshots and the
// frame-time numbers go to test-output/qa-*. Exit code 1 when any check fails.
'use strict';
// where a console message comes from (" @ url"): a failed font request's text alone may not name it
const srcOf = m => { try { const l = m.location(); return l && l.url ? ' @ ' + l.url : ''; } catch (e) { return ''; } };

const fs = require('fs');
const path = require('path');
const http = require('http');
const { launch } = require('./browser');
const Core = require('../src/core.js');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'test-output');
const PAGE = path.join(ROOT, 'docs', 'index.html');
const URL = 'file://' + PAGE;
fs.mkdirSync(OUT, { recursive: true });

// ---------- fixtures → an injected test pack (never shipped) ----------
function fixture(id) {
  const p = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', id + '.json'), 'utf8'));
  const { W, H } = Core.puzzleClues(p.art);
  return { id: p.id, title: p.title || p.id, w: W, h: H, palette: p.palette, art: p.art, difficulty: 1, steps: 0 };
}
// a 5×5 with TWO solutions (the top-left 2×2 diagonal or anti-diagonal): win must follow the clues, not the art
const AMBIG = { id: 't-ambig', title: 'Ambiguous (test)', w: 5, h: 5, palette: { k: '#333333' }, difficulty: 1, steps: 0,
  art: ['k....', '.k...', '.....', '.....', '.....'] };
const FIX = ['t-heart', 't-cup', 't-boat', 't-paw'].map(fixture).concat([AMBIG]);
const BY = Object.fromEntries(FIX.map(p => [p.id, p]));
const TEST_PACK = { id: 'test', title: 'Test pack', subtitle: 'fixtures for automated tests', free: true, puzzles: FIX };

const PAW_ROWS = '5 2 2 5/4 4 4 2 4/3 6 4 4 3/2 6 4 4 2 2/1 4 2 2 4 1/1 2 4 1/1 8 2 1/1 14 2 1/1 16 2 1/1 19 1 1/1 19 1/1 20 1/1 21 1/1 21 1/1 21 1/1 21 1/1 7 11 1/1 5 12 1/1 12 1/1 15 1/2 15 1/2 14 2/3 14 3/4 13 4/5 13 5';
const PAW_COLS = '25/4 5/3 3/2 2/1 1/2 7/4 9/6 11/6 11/4 11 4/2 12 6/12 6/3 11 7/5 10 8/5 19/3 19/19/2 19/4 18/4 18/2 18/2 17/4 16/4 12/2 7/1 3 4 1/2 2 2/3 3/4 4/25';

function inject(pack) {
  let data;
  Object.defineProperty(window, 'EDOKU_DATA', {
    configurable: true,
    get() { return data; },
    set(v) { data = v; try { if (v && Array.isArray(v.categories)) v.categories.push(pack); } catch (e) { /* ignore */ } },
  });
}

// ---------- harness ----------
let failures = 0, passes = 0;
const failed = [];
function check(cond, msg, detail) {
  if (cond) { passes++; console.log('  ok   ' + msg); }
  else { failures++; failed.push(msg); console.log('  FAIL ' + msg + (detail !== undefined ? '\n         ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : '')); }
}
const info = msg => console.log('  info ' + msg);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const solutionStr = p => p.art.join('').replace(/[^.]/g, '#');
const filledOnly = s => s.replace(/x/g, '.');
function gridOf(cells, W, H) {
  const out = [];
  for (let r = 0; r < H; r++) out.push(Array.from(cells.slice(r * W, r * W + W), ch => (ch === '#' ? 1 : ch === 'x' ? 0 : -1)));
  return out;
}
const textOf = async (page, sel) => ((await page.locator(sel).first().textContent()) || '').trim();
async function state(page) { return page.evaluate(() => window.EdokuDebug.getState()); }
async function center(page, r, c) { return page.evaluate(([r, c]) => window.EdokuDebug.cellCenter(r, c), [r, c]); }
async function settle(page, ms) { await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); if (ms) await sleep(ms); }
async function shot(page, name) { const f = path.join(OUT, 'qa-' + name + '.png'); await page.screenshot({ path: f }); return f; }
async function setCells(page, str) { return page.evaluate(s => window.EdokuDebug.setCells(s), str); }
async function openP(page, id) { await page.evaluate(id => window.EdokuDebug.openPuzzle(id), id); await settle(page, 120); }
const blank = p => '.'.repeat(p.w * p.h);
async function setSetting(page, key, on) {
  await page.evaluate(([k, on]) => { const i = document.querySelector(`[data-set="${k}"]`); i.checked = on; i.dispatchEvent(new Event('change')); }, [key, on]);
}
function put(str, W, list) { const a = str.split(''); for (const [r, c, ch] of list) a[r * W + c] = ch; return a.join(''); }

let browser = null;
const VIEWPORTS = {
  desktop: { viewport: { width: 1366, height: 900 } },
  itch: { viewport: { width: 960, height: 640 } },
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
};
// a fresh context + page with the test pack injected; errors are collected on page.errors
async function newPage(vp, opts) {
  opts = opts || {};
  const ctx = await browser.newContext(Object.assign({ colorScheme: opts.scheme || 'light', reducedMotion: opts.reduced ? 'reduce' : 'no-preference' }, VIEWPORTS[vp] || VIEWPORTS.desktop));
  const page = await ctx.newPage();
  page.errors = [];
  page.on('console', m => { if (m.type() === 'error') page.errors.push('console: ' + m.text() + srcOf(m)); });
  page.on('pageerror', e => page.errors.push('pageerror: ' + e.message));
  if (opts.init) for (const f of [].concat(opts.init)) await page.addInitScript(f.fn || f, f.arg);
  if (!opts.noPack) await page.addInitScript(inject, TEST_PACK);
  await page.goto(opts.url || URL);
  if (!opts.noWait) await page.waitForFunction(() => window.EdokuDebug && document.querySelector('#gallery-list .card'));
  await settle(page, 100);
  return page;
}
async function closePage(page, tag) {
  const errs = page.errors.filter(e => !/favicon|fonts\.g(oogleapis|static)|ERR_INTERNET_DISCONNECTED|net::ERR_NAME|net::ERR_CONN/.test(e));
  check(errs.length === 0, `${tag}: no console errors`, errs.slice(0, 5));
  await page.context().close();
}

// ---------- mouse helpers (CDP mouse for exact control of every pointer move) ----------
async function mouseDrag(page, pts, button) {
  button = button || 'left';
  await page.mouse.move(pts[0].x, pts[0].y);
  await page.mouse.down({ button });
  for (let k = 1; k < pts.length; k++) await page.mouse.move(pts[k].x, pts[k].y, { steps: 1 });
  await page.mouse.up({ button });
}
async function dragCells(page, cells, button) {
  const pts = [];
  for (const [r, c] of cells) pts.push(await center(page, r, c));
  await mouseDrag(page, pts, button);
}
async function touch(cdp, type, pts) {
  await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, i) => ({ x: p.x, y: p.y, id: p.id != null ? p.id : i, radiusX: 4, radiusY: 4, force: 1 })) });
}

// =====================================================================================================
// INPUT: stroke mode, axis lock, fast drags, right/middle click, eraser, toggle
// =====================================================================================================
async function sectionInput() {
  console.log('\n== input (desktop mouse)');
  const page = await newPage('desktop');
  const p = BY['t-boat'], W = p.w;
  await openP(page, p.id);
  await setSetting(page, 'autocross', false); // auto-cross is tested in the undo section
  // --- stroke from an EMPTY cell with Fill fills only empty cells (crosses and fills stay)
  let base = put(blank(p), W, [[2, 2, 'x'], [2, 4, '#'], [2, 6, 'x']]);
  await setCells(page, base);
  await dragCells(page, [[2, 0], [2, 8]]);
  let s = await state(page);
  check(s.cells.slice(2 * W, 2 * W + 9) === '##x###x##', 'fill stroke from an empty cell fills only empty cells; crosses and fills are kept', s.cells.slice(2 * W, 3 * W));
  // --- stroke from a FILLED cell with Fill erases fills only (crosses stay, empties stay empty)
  base = put(blank(p), W, [[3, 0, '#'], [3, 1, '#'], [3, 2, 'x'], [3, 3, '.'], [3, 4, '#']]);
  await setCells(page, base);
  await dragCells(page, [[3, 0], [3, 5]]);
  s = await state(page);
  check(s.cells.slice(3 * W, 3 * W + 6) === '..x...', 'fill stroke from a filled cell erases fills only', s.cells.slice(3 * W, 4 * W));
  // --- Cross tool from an empty cell never overwrites fills
  await page.keyboard.press('Digit2');
  base = put(blank(p), W, [[4, 2, '#'], [4, 3, '#']]);
  await setCells(page, base);
  await dragCells(page, [[4, 0], [4, 5]]);
  s = await state(page);
  check(s.cells.slice(4 * W, 4 * W + 6) === 'xx##xx', 'cross stroke from an empty cell never overwrites fills', s.cells.slice(4 * W, 5 * W));
  // --- Eraser clears both
  await page.keyboard.press('Digit3');
  base = put(blank(p), W, [[5, 0, '#'], [5, 1, 'x'], [5, 2, '#'], [5, 3, 'x']]);
  await setCells(page, base);
  await dragCells(page, [[5, 1], [5, 3]]);
  s = await state(page);
  check(s.cells.slice(5 * W, 5 * W + 4) === '#...', 'eraser drag clears fills and crosses along the segment only', s.cells.slice(5 * W, 6 * W));
  await page.keyboard.press('Digit1');
  // --- toggle: click a filled cell with Fill → empty; right-click a cross → empty
  await setCells(page, put(blank(p), W, [[6, 6, '#'], [6, 7, 'x']]));
  let a = await center(page, 6, 6); await page.mouse.click(a.x, a.y);
  a = await center(page, 6, 7); await page.mouse.click(a.x, a.y, { button: 'right' });
  s = await state(page);
  check(s.cells[6 * W + 6] === '.' && s.cells[6 * W + 7] === '.', 'click on the tool\'s own state toggles it off (fill and right-click cross)');
  // --- start cell holding the OTHER mark: the stroke never overwrites it, the first cell included
  //     (SPEC: a drag never overwrites crosses with fills or fills with crosses)
  await setCells(page, put(blank(p), W, [[7, 0, 'x'], [7, 2, 'x']]));
  await dragCells(page, [[7, 0], [7, 3]]);
  s = await state(page);
  check(s.cells.slice(7 * W, 7 * W + 4) === 'x#x#', 'a Fill drag that starts ON a cross keeps every cross (the first one too) and fills the empty cells', s.cells.slice(7 * W, 7 * W + 4));
  await setCells(page, put(blank(p), W, [[8, 0, '#'], [8, 1, '#']]));
  await dragCells(page, [[8, 0], [8, 3]], 'right');
  s = await state(page);
  check(s.cells.slice(8 * W, 8 * W + 4) === '##xx', 'a right-button drag that starts ON a fill keeps every fill (the first one too) and crosses the empty cells', s.cells.slice(8 * W, 8 * W + 4));
  { const u = s.undo, a8 = await center(page, 8, 0); await page.mouse.click(a8.x, a8.y, { button: 'right' }); s = await state(page);
    check(s.cells[8 * W] === '#' && s.undo === u, 'a stray right-click on a filled cell leaves it filled (no undo step)'); }

  // --- axis lock: once the pointer leaves the start cell the stroke locks to that row
  await setCells(page, blank(p));
  const c33 = await center(page, 3, 3), c35 = await center(page, 3, 5), c65 = await center(page, 6, 5), c63 = await center(page, 6, 3);
  await mouseDrag(page, [c33, c35, c65]); // right then down: stays on row 3 (cells 3..5)
  s = await state(page);
  check(s.cells.slice(3 * W + 3, 3 * W + 6) === '###' && s.cells.split('#').length - 1 === 3, 'axis lock: after moving right, moving down keeps painting row 3 only', s.cells.match(/.{10}/g).join('|'));
  // diagonal first move picks the dominant axis
  await setCells(page, blank(p));
  const c11 = await center(page, 1, 1), c24 = await center(page, 2, 4), c27 = await center(page, 2, 7);
  await mouseDrag(page, [c11, c24, c27]);
  s = await state(page);
  check(s.cells.slice(W + 1, W + 8) === '#######' && (s.cells.match(/#/g) || []).length === 7, 'axis lock: a mostly-horizontal diagonal drag paints only the start row', s.cells.match(/.{10}/g).join('|'));
  // back through the start cell, then down: SPEC says the axis is locked once the pointer left the start cell
  await setCells(page, blank(p));
  await mouseDrag(page, [c33, c35, c33, c63]);
  s = await state(page);
  const rowPart = s.cells.slice(3 * W + 3, 3 * W + 6), colPart = [3, 4, 5, 6].map(r => s.cells[r * W + 3]).join('');
  check(rowPart.slice(1) === '##' || colPart === '#...' || colPart === '#',
    'axis lock survives returning to the start cell (SPEC: "Once the pointer leaves the start cell, the stroke locks")',
    `drag (3,3)→(3,5)→(3,3)→(6,3) painted row "${rowPart}" and column "${colPart}" (the axis was re-chosen)`);
  // --- fast drags skip no cells: on the 30×25 paw, one jump from column 0 to 29
  const paw = BY['t-paw'];
  await openP(page, paw.id);
  await page.locator('[data-act="fit"]').first().click();
  await settle(page, 50);
  const f0 = await center(page, 12, 0), f29 = await center(page, 12, 29);
  await mouseDrag(page, [f0, f29]);
  s = await state(page);
  check(s.cells.slice(12 * 30, 13 * 30).replace(/x/g, '.') === '#'.repeat(30), 'a one-event drag across 30 cells fills all of them', s.cells.slice(12 * 30, 13 * 30));
  await page.keyboard.press('Control+z');
  // overshoot: drag far beyond the board (outside the viewport) clamps to the last cell
  const vpBox = await page.locator('#vp').boundingBox();
  const g0 = await center(page, 5, 25);
  await mouseDrag(page, [g0, { x: vpBox.x + vpBox.width + 300, y: g0.y + 3 }]);
  s = await state(page);
  check(s.cells.slice(5 * 30 + 25, 6 * 30) === '#####', 'a drag that leaves the board clamps to the edge (cells 25..29 filled)', s.cells.slice(5 * 30, 6 * 30));
  await page.keyboard.press('Control+z');
  // vertical fast drag
  const v0 = await center(page, 0, 7), v24 = await center(page, 24, 7);
  await mouseDrag(page, [v0, v24]);
  s = await state(page);
  check(Array.from({ length: 25 }, (_, r) => s.cells[r * 30 + 7]).join('') === '#'.repeat(25), 'a one-event vertical drag fills all 25 cells');
  await page.keyboard.press('Control+z');

  // --- right click: no context menu anywhere on the board (cells, clue strips, corner)
  await openP(page, p.id);
  const cm = await page.evaluate(() => {
    const out = [];
    document.addEventListener('contextmenu', e => out.push(e.defaultPrevented), { once: false });
    window.__cm = out; return true;
  });
  for (const sel of ['[data-board="cells"]', '[data-board="col-clues"]', '[data-board="row-clues"]', '[data-board="corner"]']) {
    const b = await page.locator('#vp ' + sel).boundingBox();
    await page.mouse.click(b.x + Math.min(10, b.width / 2), b.y + Math.min(10, b.height / 2), { button: 'right' });
  }
  const cms = await page.evaluate(() => window.__cm);
  check(cms.length === 4 && cms.every(Boolean), 'right-click on cells, clue strips and corner never opens the context menu', cms);
  // middle button is ignored
  await setCells(page, blank(p));
  const um = (await state(page)).undo;
  a = await center(page, 0, 0);
  await page.mouse.move(a.x, a.y); await page.mouse.down({ button: 'middle' }); await page.mouse.up({ button: 'middle' });
  s = await state(page);
  check(s.cells === blank(p) && s.undo === um, 'middle button paints nothing');
  // a left drag starting on the clue strip doesn't paint
  const cl = await page.locator('#vp [data-board="row-clues"]').boundingBox();
  const b5 = await center(page, 4, 5);
  await mouseDrag(page, [{ x: cl.x + cl.width - 6, y: b5.y }, b5]);
  s = await state(page);
  check(s.cells === blank(p), 'a drag that starts on the clue strip never paints');
  await shot(page, 'input-desktop');
  await closePage(page, 'input');
}

// =====================================================================================================
// TOUCH: tap, long-press cross, two-finger pan never paints, lifting fingers in any order
// =====================================================================================================
async function sectionTouch() {
  console.log('\n== touch (phone 390×844)');
  const page = await newPage('phone');
  const cdp = await page.context().newCDPSession(page);
  const p = BY['t-boat'], W = p.w;
  await openP(page, p.id);
  await setSetting(page, 'autocross', false);
  await setCells(page, blank(p));
  // tap fills one cell
  let a = await center(page, 0, 0);
  await touch(cdp, 'touchStart', [a]); await sleep(40); await touch(cdp, 'touchEnd', []);
  let s = await state(page);
  check(s.cells[0] === '#' && (s.cells.match(/[#x]/g) || []).length === 1, 'tap fills exactly one cell', s.cells.match(/.{10}/g).join('|'));
  // tap again toggles it off
  await touch(cdp, 'touchStart', [a]); await sleep(40); await touch(cdp, 'touchEnd', []);
  s = await state(page);
  check(s.cells[0] === '.', 'a second tap on the filled cell clears it');
  // long-press crosses; vibrate is called
  await page.evaluate(() => { window.__vib = []; navigator.vibrate = x => { window.__vib.push(x); return true; }; });
  a = await center(page, 1, 1);
  await touch(cdp, 'touchStart', [a]); await sleep(600); await touch(cdp, 'touchEnd', []);
  s = await state(page);
  const vib = await page.evaluate(() => window.__vib);
  check(s.cells[W + 1] === 'x', 'long-press (600 ms) crosses the cell');
  check(vib.length === 1 && vib[0] === 10, 'long-press vibrates 10 ms', vib);
  // a short hold (300 ms) is still a tap = fill
  a = await center(page, 1, 3);
  await touch(cdp, 'touchStart', [a]); await sleep(300); await touch(cdp, 'touchEnd', []);
  s = await state(page);
  check(s.cells[W + 3] === '#', 'a 300 ms hold is a tap (fill), not a long-press');
  // long-press then drag crosses a stretch
  const b0 = await center(page, 2, 0), b4 = await center(page, 2, 4);
  await touch(cdp, 'touchStart', [b0]); await sleep(600);
  for (let k = 1; k <= 4; k++) await touch(cdp, 'touchMove', [{ x: b0.x + (b4.x - b0.x) * k / 4, y: b0.y }]);
  await touch(cdp, 'touchEnd', []);
  s = await state(page);
  check(s.cells.slice(2 * W, 2 * W + 5) === 'xxxxx', 'long-press then drag crosses the whole stretch', s.cells.slice(2 * W, 3 * W));
  // tiny finger jitter (3px) within a cell stays a tap
  a = await center(page, 3, 3);
  await touch(cdp, 'touchStart', [a]); await touch(cdp, 'touchMove', [{ x: a.x + 3, y: a.y + 2 }]); await touch(cdp, 'touchEnd', []);
  s = await state(page);
  check(s.cells[3 * W + 3] === '#', 'a tap with 3 px jitter still fills the cell');

  // two fingers landing together pan/zoom and never paint
  const before = (await state(page)).cells, undo0 = (await state(page)).undo;
  const m1 = await center(page, 5, 3), m2 = await center(page, 5, 6);
  await touch(cdp, 'touchStart', [{ x: m1.x, y: m1.y, id: 0 }, { x: m2.x, y: m2.y, id: 1 }]);
  for (let k = 1; k <= 5; k++) await touch(cdp, 'touchMove', [{ x: m1.x, y: m1.y + k * 10, id: 0 }, { x: m2.x, y: m2.y + k * 10, id: 1 }]);
  await touch(cdp, 'touchEnd', []);
  s = await state(page);
  check(s.cells === before && s.undo === undo0, 'two fingers down together then moving: nothing painted');
  // finger 1 down, finger 2 down later (pending tap state), lift finger 2 first, then finger 1 moves along a row
  const n0 = await center(page, 6, 0), n4 = await center(page, 6, 4);
  await touch(cdp, 'touchStart', [{ x: n0.x, y: n0.y, id: 0 }]);
  await sleep(60);
  await touch(cdp, 'touchStart', [{ x: n0.x, y: n0.y, id: 0 }, { x: n4.x, y: n4.y - 60, id: 1 }]);
  await touch(cdp, 'touchMove', [{ x: n0.x, y: n0.y, id: 0 }, { x: n4.x + 20, y: n4.y - 60, id: 1 }]);
  await touch(cdp, 'touchEnd', [{ x: n4.x + 20, y: n4.y - 60, id: 1 }]); // finger 2 lifts (CDP releases the listed points)
  for (let k = 1; k <= 4; k++) await touch(cdp, 'touchMove', [{ x: n0.x + (n4.x - n0.x) * k / 4, y: n0.y, id: 0 }]);
  await touch(cdp, 'touchEnd', []);
  s = await state(page);
  check(s.cells === before && s.undo === undo0, 'after a two-finger gesture, the finger left on the glass does not paint', s.cells.slice(6 * W, 7 * W));
  info(`cell size after the gestures: ${s.cs}px`);
  // finger 1 drags (stroke painting), finger 2 lands: the stroke is cancelled, nothing stays, no undo entry
  const d0 = await center(page, 7, 0), d5 = await center(page, 7, 5);
  await touch(cdp, 'touchStart', [{ x: d0.x, y: d0.y, id: 0 }]);
  for (let k = 1; k <= 5; k++) await touch(cdp, 'touchMove', [{ x: d0.x + (d5.x - d0.x) * k / 5, y: d0.y, id: 0 }]);
  const mid = (await state(page)).cells;
  await touch(cdp, 'touchStart', [{ x: d5.x, y: d5.y, id: 0 }, { x: d5.x, y: d5.y - 90, id: 1 }]);
  await touch(cdp, 'touchMove', [{ x: d5.x - 20, y: d5.y, id: 0 }, { x: d5.x - 20, y: d5.y - 90, id: 1 }]);
  await touch(cdp, 'touchEnd', [{ x: d5.x - 20, y: d5.y - 90, id: 1 }]);
  await touch(cdp, 'touchEnd', []);
  s = await state(page);
  check(mid !== before && s.cells === before && s.undo === undo0, 'a second finger cancels the first finger\'s stroke (no cells, no undo step)');
  // long-press timer must not fire when a second finger lands during the hold
  const l0 = await center(page, 8, 8);
  await touch(cdp, 'touchStart', [{ x: l0.x, y: l0.y, id: 0 }]);
  await sleep(150);
  await touch(cdp, 'touchStart', [{ x: l0.x, y: l0.y, id: 0 }, { x: l0.x - 80, y: l0.y - 80, id: 1 }]);
  await sleep(600);
  await touch(cdp, 'touchEnd', []);
  s = await state(page);
  check(s.cells === before, 'a second finger during a long-press hold: no cross appears');
  // the board is still paintable afterwards (no stuck "block" or stale pointer)
  const t0 = await center(page, 9, 9);
  await touch(cdp, 'touchStart', [t0]); await sleep(40); await touch(cdp, 'touchEnd', []);
  s = await state(page);
  check(s.cells[9 * W + 9] === '#', 'after all gestures, a plain tap paints again');
  // the browser context menu (touch long-press) must not show: contextmenu is prevented on the board
  const cmPrevented = await page.evaluate(() => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); document.querySelector('#vp [data-board="cells"]').dispatchEvent(e); return e.defaultPrevented; });
  check(cmPrevented, 'contextmenu (touch long-press menu) is suppressed on the board');
  const css = await page.evaluate(() => { const c = getComputedStyle(document.getElementById('vp')); const b = getComputedStyle(document.querySelector('#vp [data-board="cells"]')); return { vp: c.touchAction, cells: b.touchAction, sel: b.webkitUserSelect || b.userSelect, callout: b.webkitTouchCallout }; });
  check(/none/.test(css.vp) || /none/.test(css.cells), 'touch-action: none on the board', css);
  await shot(page, 'touch-phone');
  await closePage(page, 'touch');
}

// =====================================================================================================
// KEYBOARD: cursor painting, Shift jumps, key repeat, tools, undo granularity
// =====================================================================================================
async function sectionKeys() {
  console.log('\n== keyboard');
  const page = await newPage('desktop');
  const p = BY['t-boat'], W = p.w;
  await openP(page, p.id);
  await setSetting(page, 'autocross', false);
  await setCells(page, blank(p));
  const u0 = (await state(page)).undo;
  await page.locator('#vp').focus();
  await page.keyboard.press('ArrowDown'); // shows the cursor at (0,0)
  // hold Space and move right with Shift (jump 5): all 6 cells painted, one undo step
  await page.keyboard.down('Space');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.up('Space');
  let s = await state(page);
  check(s.cells.slice(0, 6) === '######' && s.cells.slice(6, 10) === '....', 'holding Space + Shift+→ paints the 6 cells of the jump', s.cells.slice(0, 10));
  check(s.undo === u0 + 1, 'the whole key stroke is one undo step');
  // auto-repeat keydown of Space must not toggle the cell back
  await page.keyboard.press('ArrowDown');
  await page.evaluate(() => {
    const fire = (type, repeat) => document.getElementById('vp').dispatchEvent(new KeyboardEvent(type, { key: ' ', code: 'Space', repeat, bubbles: true, cancelable: true }));
    fire('keydown', false); fire('keydown', true); fire('keydown', true); fire('keyup', false);
  });
  s = await state(page);
  check(s.cells[W + 5] === '#', 'Space with auto-repeat fills the cursor cell once (no flicker toggling)', s.cells.slice(W, 2 * W));
  // X, Backspace, 0, F, Enter
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('KeyX');
  s = await state(page); check(s.cells[W + 6] === 'x', 'X crosses the cursor cell');
  await page.keyboard.press('Backspace');
  s = await state(page); check(s.cells[W + 6] === '.', 'Backspace clears it');
  await page.keyboard.press('KeyF');
  s = await state(page); check(s.cells[W + 6] === '#', 'F fills');
  await page.keyboard.press('Digit0');
  s = await state(page); check(s.cells[W + 6] === '.', '0 clears');
  await page.keyboard.press('Enter');
  s = await state(page); check(s.cells[W + 6] === '#', 'Enter fills');
  await page.keyboard.press('Delete');
  s = await state(page); check(s.cells[W + 6] === '.', 'Delete clears');
  // Shift+arrows at the edge clamp
  for (let k = 0; k < 4; k++) await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('KeyX');
  s = await state(page); check(s.cells[W + 9] === 'x', 'Shift+→ clamps at the last column', s.cells.match(/.{10}/g).join('|'));
  // tools 1/2/3
  await page.keyboard.press('Digit3'); s = await state(page); const t3 = s.tool;
  await page.keyboard.press('Digit2'); s = await state(page); const t2 = s.tool;
  await page.keyboard.press('Digit1'); s = await state(page); const t1 = s.tool;
  check(t3 === 'erase' && t2 === 'cross' && t1 === 'fill', '1/2/3 select Fill/Cross/Erase');
  // undo / redo keys
  const u1 = (await state(page)).undo;
  await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z');
  s = await state(page); check(s.undo === u1 - 2 && s.redo === 2, 'Ctrl+Z twice undoes two strokes');
  await page.keyboard.press('Control+y');
  s = await state(page); check(s.redo === 1, 'Ctrl+Y redoes');
  await page.keyboard.press('Control+Shift+Z');
  s = await state(page); check(s.redo === 0, 'Ctrl+Shift+Z redoes');
  // a new stroke clears the redo stack
  await page.keyboard.press('Control+z');
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Space');
  s = await state(page); check(s.redo === 0, 'a new stroke clears the redo stack');
  // keyboard focus on a toolbar button: Space activates the button, not a fill
  const cells0 = (await state(page)).cells;
  await page.locator('#tools [data-tool="cross"]').focus();
  await page.keyboard.press('Space');
  s = await state(page);
  check(s.cells === cells0 && s.tool === 'cross', 'Space on a focused tool button presses the button and paints nothing');
  await page.keyboard.press('Digit1');
  // H then Esc closes the card first, then the second Esc goes back
  await page.locator('#vp').focus();
  await closePage(page, 'keys');
}

// =====================================================================================================
// UNDO granularity: drag, tap, hint, reset, auto-cross
// =====================================================================================================
async function sectionUndo() {
  console.log('\n== undo granularity & auto-cross');
  const page = await newPage('desktop');
  const p = BY['t-boat'], W = p.w;
  await openP(page, p.id);
  // pick a solution row with a single run; finish it with a drag → auto-cross fills the rest of that row
  const sol = solutionStr(p);
  let row = -1, c0 = -1, c1 = -1;
  for (let r = 0; r < p.h && row < 0; r++) {
    const runs = p.art[r].replace(/[^.]/g, '#').match(/#+/g) || [];
    if (runs.length === 1 && runs[0].length >= 2) { row = r; c0 = p.art[r].replace(/[^.]/g, '#').indexOf('#'); c1 = c0 + runs[0].length - 1; }
  }
  await setCells(page, blank(p));
  const u0 = (await state(page)).undo;
  await dragCells(page, [[row, c0], [row, c1]]);
  let s = await state(page);
  const rowStr = s.cells.slice(row * W, row * W + W);
  check(rowStr === p.art[row].replace(/[^.]/g, '#').replace(/\./g, 'x'), `finishing row ${row + 1} auto-crosses its empty cells`, rowStr);
  check(s.undo === u0 + 1, 'the drag and its auto-cross are one undo step');
  await page.keyboard.press('Control+z');
  s = await state(page);
  check(s.cells === blank(p), 'one Undo removes the fills and the auto-crosses', s.cells.slice(row * W, row * W + W));
  await page.keyboard.press('Control+Shift+z');
  s = await state(page);
  check(s.cells.slice(row * W, row * W + W) === rowStr, 'Redo brings back fills and auto-crosses together');
  // removing an auto-cross from a finished line must not put it straight back
  const xi = rowStr.indexOf('x');
  let a = await center(page, row, xi);
  await page.locator('[data-tool="cross"]').first().click();
  await page.mouse.click(a.x, a.y);
  await page.locator('[data-tool="fill"]').first().click();
  s = await state(page);
  check(s.cells[row * W + xi] === '.', 'a player can remove an auto-cross (it does not come back)');
  // auto-cross OFF: no crosses
  await page.evaluate(() => { const i = document.querySelector('[data-set="autocross"]'); i.checked = false; i.dispatchEvent(new Event('change')); });
  await setCells(page, blank(p));
  await dragCells(page, [[row, c0], [row, c1]]);
  s = await state(page);
  check(s.cells.indexOf('x') < 0, 'with auto-cross off, finishing a line adds no crosses');
  await page.evaluate(() => { const i = document.querySelector('[data-set="autocross"]'); i.checked = true; i.dispatchEvent(new Event('change')); });
  // reset: one undo step, empty board message
  await setCells(page, put(blank(p), W, [[0, 0, '#'], [1, 1, 'x']]));
  const u1 = (await state(page)).undo;
  await page.locator('#tools [data-act="reset"]').click();
  await page.locator('#tools .confirm .btn.danger').click();
  s = await state(page);
  // (behaviour change with the persistent history: Reset also drops the strokes before it, so it is the only step left)
  check(s.cells === blank(p) && u1 > 1 && s.undo === 1 && s.redo === 0, `Reset clears the board as one undo step and drops the history before it (undo ${u1} → ${s.undo})`);
  await page.keyboard.press('Control+z');
  s = await state(page);
  check(s.cells[0] === '#' && s.cells[W + 1] === 'x', 'Undo after Reset brings the board back');
  // the reset confirmation times out and restores the button
  await page.locator('#tools [data-act="reset"]').click();
  await sleep(7400);
  check(await page.locator('#tools [data-act="reset"]').isVisible() && !(await page.locator('#tools .confirm').count()), 'the inline reset question goes away after 7 s');
  // undo during a mouse drag: the drag in progress is committed then undone; nothing half-painted remains
  await setCells(page, blank(p));
  const uu = (await state(page)).undo;
  const g0 = await center(page, 9, 0), g5 = await center(page, 9, 5);
  await page.mouse.move(g0.x, g0.y); await page.mouse.down(); await page.mouse.move(g5.x, g5.y, { steps: 2 });
  await page.keyboard.press('Control+z');
  await page.mouse.move(g5.x + 40, g5.y, { steps: 2 });
  await page.mouse.up();
  s = await state(page);
  check(s.cells.slice(9 * W, 10 * W) === '..........' || s.cells.slice(9 * W, 10 * W).indexOf('#') === 0,
    'Ctrl+Z in the middle of a drag leaves a consistent board', s.cells.slice(9 * W, 10 * W));
  info(`Ctrl+Z mid-drag: row 10 is "${s.cells.slice(9 * W, 10 * W)}", undo ${uu}→${s.undo}, redo ${s.redo}`);
  await closePage(page, 'undo');
}


// =====================================================================================================
// CLUES: the drawn clue numbers (faded / normal / error) agree with EdokuCore.clueStatus — read from pixels
// =====================================================================================================
// In the page: for every row/column clue strip, find the glyph clusters (one per clue number) and classify each
// as 'ink' (not done), 'soft' (done, faded) or 'err' (sakura-ink error styling).
function readClues() {
  const tok = n => { const c = document.createElement('canvas').getContext('2d'); c.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(n).trim(); const s = c.fillStyle; return [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)]; };
  const ink = tok('--ink'), soft = tok('--ink-soft'), sak = tok('--sakura-ink'), bg = tok('--paper-2');
  const softC = soft; // finished numbers: --ink-soft at full strength (readable, still visibly lighter than --ink)
  const d2 = (p, q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
  const W = window.EdokuDebug.getState().w, H = window.EdokuDebug.getState().h;
  const out = { row: [], col: [] };
  const classify = (px) => { const c = [[ 'ink', d2(px, ink)], ['soft', d2(px, softC)], ['err', d2(px, sak)]]; c.sort((a, b) => a[1] - b[1]); return c[0][1] < 900 ? c[0][0] : null; };
  for (const kind of ['row', 'col']) {
    const cv = document.querySelector(kind === 'row' ? '#vp [data-board="row-clues"]' : '#vp [data-board="col-clues"]');
    const rect = cv.getBoundingClientRect(), k = cv.width / rect.width;
    const data = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    const n = kind === 'row' ? H : W;
    for (let idx = 0; idx < n; idx++) {
      const cc = kind === 'row' ? window.EdokuDebug.cellCenter(idx, 0) : window.EdokuDebug.cellCenter(0, idx);
      const cr = kind === 'row' ? window.EdokuDebug.cellCenter(Math.min(idx + 1, H - 1), 0) : window.EdokuDebug.cellCenter(0, Math.min(idx + 1, W - 1));
      const pitch = Math.abs(kind === 'row' ? cr.y - cc.y : cr.x - cc.x) || 20;
      const mid = Math.round(((kind === 'row' ? cc.y - rect.top : cc.x - rect.left)) * k), half = Math.round(pitch * k * 0.36);
      // project along the clue axis (x for rows, y for cols): the strongest glyph pixel at each position
      const len = kind === 'row' ? cv.width : cv.height, best = new Array(len).fill(null);
      for (let t = 0; t < len; t++) {
        for (let u = mid - half; u <= mid + half; u++) {
          const x = kind === 'row' ? t : u, y = kind === 'row' ? u : t;
          if (x < 0 || y < 0 || x >= cv.width || y >= cv.height) continue;
          const o = (y * cv.width + x) * 4, px = [data[o], data[o + 1], data[o + 2]], dist = d2(px, bg);
          if (dist > 2500 && (!best[t] || dist > best[t].dist)) best[t] = { dist, px };
        }
      }
      // clusters separated by >= gap empty positions; each cluster is classified by its strongest pixel
      const gap = Math.round(4 * k), clusters = [];
      let cur = null, empty = 0;
      for (let t = 0; t < len; t++) {
        if (best[t]) { if (!cur || empty >= gap) { cur = { top: null }; clusters.push(cur); } if (!cur.top || best[t].dist > cur.top.dist) cur.top = best[t]; empty = 0; }
        else empty++;
      }
      const near = px => [['ink', d2(px, ink)], ['soft', d2(px, softC)], ['err', d2(px, sak)]].sort((a, b) => a[1] - b[1])[0][0];
      out[kind].push(clusters.map(c => near(c.top.px)));
    }
  }
  return out;
}
function expectClues(p, cells, showErrors) {
  const { rows, cols } = Core.puzzleClues(p.art), g = gridOf(cells, p.w, p.h);
  const exp = { row: [], col: [] };
  rows.forEach((clue, r) => exp.row.push(lineExp(clue, g[r], showErrors)));
  cols.forEach((clue, c) => exp.col.push(lineExp(clue, g.map(x => x[c]), showErrors)));
  return exp;
}
function lineExp(clue, line, showErrors) {
  const st = Core.clueStatus(clue, line);
  if (!clue.length) return [st.error && showErrors ? 'err' : 'soft'];
  return clue.map((_, j) => (st.error && showErrors ? 'err' : st.done[j] ? 'soft' : 'ink'));
}
async function compareClues(page, p, tag, showErrors) {
  await page.mouse.move(2, 2); // no hover wash
  await settle(page, 60);
  const s = await state(page);
  const got = await page.evaluate(readClues), exp = expectClues(p, s.cells, showErrors);
  const bad = [];
  for (const kind of ['row', 'col']) exp[kind].forEach((e, i) => {
    const g = got[kind][i];
    // a two-digit number may show as two glyph clusters: then compare the set of styles only
    const same = g.length === e.length ? g.join() === e.join() : [...new Set(g)].sort().join() === [...new Set(e)].sort().join();
    if (!same) bad.push(`${kind} ${i + 1}: drawn [${g}] expected [${e}]`);
  });
  check(bad.length === 0, `${tag}: every drawn clue number matches clueStatus (faded/normal/error)`, bad.slice(0, 6).join('; '));
  return bad.length;
}
function randomStates(p, n, seed) {
  // partial boards: a prefix of the human solve, plus random correct marks, plus sometimes wrong marks
  let a = seed >>> 0;
  const rnd = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const sol = solutionStr(p), out = [];
  for (let k = 0; k < n; k++) {
    const arr = sol.split('').map(ch => (rnd() < 0.5 ? (ch === '#' ? '#' : 'x') : '.'));
    const wrong = k % 3 === 2 ? 1 + Math.floor(rnd() * 3) : 0;
    for (let w = 0; w < wrong; w++) { const i = Math.floor(rnd() * arr.length); arr[i] = sol[i] === '#' ? 'x' : '#'; }
    out.push(arr.join(''));
  }
  return out;
}
async function sectionClues() {
  console.log('\n== clue fading & error styling vs EdokuCore.clueStatus (pixels)');
  for (const scheme of ['light', 'dark']) {
    const page = await newPage('desktop', { scheme });
    await page.setViewportSize({ width: 1366, height: 900 });
    for (const id of ['t-cup', 't-paw']) {
      const p = BY[id];
      await openP(page, id);
      await setSetting(page, 'autocross', false);
      let bad = 0;
      const states = randomStates(p, id === 't-paw' ? 4 : 6, id.length * 7 + (scheme === 'dark' ? 1 : 0));
      for (const st of states) { await setCells(page, st); bad += await compareClues(page, p, `${scheme} ${id} state`, true); if (bad) break; }
      // the solution with crosses: everything faded
      { const sx = solutionStr(p).replace(/\./g, 'x'), li = sx.lastIndexOf('#'); await setCells(page, sx.slice(0, li) + '.' + sx.slice(li + 1)); } // one cell short of the win
      await compareClues(page, p, `${scheme} ${id} nearly solved`, true);
      if (id === 't-cup') {
        // switch "Highlight line mistakes" off: no error styling anywhere
        await setCells(page, states[2]);
        await setSetting(page, 'errors', false);
        await compareClues(page, p, `${scheme} ${id} with "Highlight line mistakes" off`, false);
        await setSetting(page, 'errors', true);
        await compareClues(page, p, `${scheme} ${id} mistakes on again`, true);
        // undo / redo keep the strips in sync
        await page.keyboard.press('Control+z');
        await compareClues(page, p, `${scheme} ${id} after Undo`, true);
        await page.keyboard.press('Control+Shift+z');
        await compareClues(page, p, `${scheme} ${id} after Redo`, true);
        await page.locator('#tools [data-act="zoom-in"]').click();
        await page.locator('#tools [data-act="zoom-in"]').click();
        await page.locator('#tools [data-act="fit"]').click();
        await compareClues(page, p, `${scheme} ${id} after zoom in/out`, true);
        await shot(page, `clues-${scheme}`);
      }
    }
    // theme switch at runtime repaints strips with the new tokens
    await setSetting(page, 'autocross', true);
    await closePage(page, `clues ${scheme}`);
  }
  // progress %: filled / solution cells, floor, capped at 100, counts wrong fills too
  const page = await newPage('desktop');
  const p = BY['t-cup'], tot = solutionStr(p).split('#').length - 1;
  await openP(page, p.id);
  await setSetting(page, 'autocross', false);
  const pct = async () => (await textOf(page, '#g-progress b'));
  await setCells(page, blank(p));
  const e0 = await pct();
  await setCells(page, put(blank(p), p.w, [[0, 0, '#']]));
  const e1 = await pct();
  await setCells(page, '#'.repeat(p.w * p.h - 1) + '.');
  const eAll = await pct();
  check(e0 === '0%' && e1 === `${Math.max(1, Math.floor(100 / tot))}%` && eAll === '100%', `progress: 0% → ${e1} for one cell of ${tot} → capped 100% when over-filled`, [e0, e1, eAll]);
  await closePage(page, 'progress');
}

// =====================================================================================================
// TIMER: runs while playing, pauses on a hidden tab, on other screens and after the win
// =====================================================================================================
async function sectionTimer() {
  console.log('\n== timer');
  const page = await newPage('desktop', { init: () => {
    let vis = 'visible';
    Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get() { return vis; } });
    Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get() { return vis === 'hidden'; } });
    window.__setVis = v => { vis = v; document.dispatchEvent(new Event('visibilitychange')); };
  } });
  const p = BY['t-cup'];
  await openP(page, p.id);
  await sleep(1600);
  const t1 = (await state(page)).ms;
  await page.evaluate(() => window.__setVis('hidden'));
  const disp1 = await textOf(page, '#g-timer');
  const h0 = (await state(page)).ms;
  await sleep(2200);
  const h1 = (await state(page)).ms, disp2 = await textOf(page, '#g-timer');
  check(t1 >= 1400 && Math.abs(h1 - h0) < 30 && disp1 === disp2, `timer pauses while the tab is hidden (${h0} → ${h1} ms, display ${disp1} → ${disp2})`);
  const saved = await page.evaluate(id => JSON.parse(localStorage.getItem('edoku.v1.p.' + id)), p.id);
  check(saved && Math.abs(saved.ms - h0) < 600, 'hiding the tab saves the elapsed time', saved && saved.ms);
  await page.evaluate(() => window.__setVis('visible'));
  await sleep(1200);
  const v1 = (await state(page)).ms;
  check(v1 - h1 >= 1000 && v1 - h1 < 1600, `timer resumes when visible again (+${v1 - h1} ms)`);
  // gallery and walkthrough screens pause it
  await page.locator('#screen-game .topbar [data-act="gallery"]').click();
  await sleep(1500);
  await openP(page, p.id);
  const g1 = (await state(page)).ms;
  check(g1 - v1 < 400, `timer is paused while on the gallery (${v1} → ${g1})`);
  // hidden while a stroke... the timer display after reload keeps the time
  await sleep(600);
  await page.reload(); await page.waitForFunction(() => window.EdokuDebug);
  await openP(page, p.id);
  const r1 = (await state(page)).ms;
  check(r1 >= g1, `elapsed time survives a reload (${g1} → ${r1})`);
  // after the win the timer stops
  await page.evaluate(() => window.EdokuDebug.solveCurrent());
  const w0 = (await state(page)).ms; await sleep(1200); const w1 = (await state(page)).ms;
  check(w0 === w1, 'timer stops at the win');
  const wc = await textOf(page, '#wc-time');
  info(`win card time "${wc}" for ${w0} ms`);
  await closePage(page, 'timer');
}

// =====================================================================================================
// WIN: any grid that satisfies the clues; overlay flow; next; re-open; solve again; reset
// =====================================================================================================
async function sectionWin() {
  console.log('\n== win flow');
  const page = await newPage('desktop');
  // 1. the ambiguous 5×5: the anti-diagonal also satisfies every clue → a win
  const am = BY['t-ambig'];
  await openP(page, am.id);
  await setCells(page, put(blank(am), 5, [[0, 1, '#'], [1, 0, '#']]));
  let s = await state(page);
  check(s.mode === 'won', 'a grid that satisfies the clues but differs from the art wins (checked against clues)', s.mode);
  await sleep(1500);
  await shot(page, 'win-ambiguous');
  // 2. extra crosses never block a win; a won puzzle ignores input
  const p = BY['t-heart'];
  await openP(page, p.id);
  await setCells(page, solutionStr(p).replace(/\./g, 'x'));
  s = await state(page);
  check(s.mode === 'won', 'filled picture + crosses everywhere else = win');
  const cellsWon = s.cells;
  const a = await center(page, 0, 0).catch(() => null);
  if (a) { await page.mouse.click(a.x, a.y); await page.keyboard.press('Control+z'); }
  s = await state(page);
  check(s.cells === cellsWon && s.mode === 'won', 'after the win, clicks and Ctrl+Z change nothing');
  await page.waitForSelector('#wincard:not([hidden])');
  const card = { title: await textOf(page, '#wc-title'), hints: await textOf(page, '#wc-hints'), clean: await page.locator('#wc-clean').isVisible(), next: await page.locator('#wc-next').isVisible(), restart: await page.locator('#wc-restart').isVisible() };
  check(card.title === 'Solved!' && card.hints === '0' && card.clean && card.next && !card.restart, 'win card: "Solved!", 0 hints, "No hints" badge, Next shown, no "Solve again"', card);
  // 3. Next puzzle = the next unsolved one in order (wrapping)
  const order = await page.evaluate(() => window.EdokuDebug.puzzles().map(q => q.id));
  const solved = new Set(['t-heart', 't-ambig']);
  const at = order.indexOf('t-heart');
  let want = null; for (let k = 1; k <= order.length; k++) { const id = order[(at + k) % order.length]; if (!solved.has(id)) { want = id; break; } }
  await page.locator('#wc-next').click();
  await settle(page, 100);
  s = await state(page);
  check(s.puzzleId === want && s.mode === 'play', `"Next puzzle" opens the next unsolved one (${want})`, s.puzzleId);
  // 4. re-open the solved heart: coloured picture, "Solved", best time, "Solve again"
  await openP(page, 't-heart');
  s = await state(page);
  const v = { mode: s.mode, title: await textOf(page, '#wc-title'), tl: await textOf(page, '#wc-time-l'), restart: await page.locator('#wc-restart').isVisible(), tools: await page.locator('#tools').isVisible() };
  check(v.mode === 'view' && v.title === 'Solved' && v.tl === 'Best time' && v.restart && !v.tools, 're-opened solved puzzle: picture, "Solved", best time, "Solve again", no tools', v);
  await shot(page, 'win-reopen');
  // 5. Walkthrough from the solved puzzle and back
  await page.locator('#wc-replay').click();
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay');
  await page.keyboard.press('Escape');
  await settle(page, 80);
  s = await state(page);
  check(s.screen === 'game' && s.mode === 'view' && s.puzzleId === 't-heart', 'Esc in the Walkthrough returns to the solved puzzle');
  // 6. Solve again → confirm → empty board, timer and hints 0, still counted as solved
  await page.locator('#wc-restart [data-act="restart"]').click();
  await page.locator('#wc-restart .btn.danger').click();
  await settle(page, 80);
  s = await state(page);
  check(s.mode === 'play' && s.cells === blank(p) && s.hints === 0 && s.ms < 500 && s.solved, '"Solve again" gives an empty board, 0:00, 0 hints, solved flag kept', { mode: s.mode, ms: s.ms, hints: s.hints, solved: s.solved });
  // the gallery card after "Solve again"
  await page.locator('#screen-game .topbar [data-act="gallery"]').click();
  await settle(page, 100);
  const st = await textOf(page, '.card[data-id="t-heart"] .c-state');
  check(/^Solved/.test(st), `gallery card of a solved-then-restarted puzzle still reads solved ("${st}")`);
  // 7. solve again, slower: best time stays the faster one
  const best0 = await page.evaluate(() => JSON.parse(localStorage.getItem('edoku.v1.p.t-heart')).best);
  await openP(page, 't-heart');
  await sleep(1300);
  await page.evaluate(() => window.EdokuDebug.solveCurrent());
  const best1 = await page.evaluate(() => JSON.parse(localStorage.getItem('edoku.v1.p.t-heart')).best);
  check(best1 === best0, `best time keeps the faster solve (${best0} → ${best1})`);
  // 8. click "Next puzzle" during the reveal animation, then "All puzzles"
  await openP(page, 't-boat');
  await page.evaluate(() => window.EdokuDebug.solveCurrent());
  await sleep(150);
  await page.locator('#wc-next').click();
  await settle(page, 300);
  s = await state(page);
  const pix = await page.evaluate(() => { const c = document.querySelector('#vp [data-board="cells"]'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 200) n++; return n; });
  check(s.mode === 'play' && pix < 2000, `"Next puzzle" mid-reveal opens a clean board (dark pixels: ${pix})`);
  await shot(page, 'win-next-midreveal');
  // 9. win → gallery stat counts it
  await page.locator('#screen-game .topbar [data-act="gallery"]').click();
  await settle(page, 80);
  const stat = await textOf(page, '#stat-solved');
  check(/^3 of \d+ solved$/.test(stat), `gallery stat counts solved puzzles ("${stat}")`);
  // 10. reset on an empty board says so
  await openP(page, 't-cup');
  await setCells(page, blank(BY['t-cup']));
  await page.locator('#tools [data-act="reset"]').click();
  await page.locator('#tools .confirm .btn.danger').click();
  check((await textOf(page, '#toast')) === 'The board is already empty', 'Reset on an empty board toasts "The board is already empty"');
  // 11. win via Redo
  await setCells(page, solutionStr(BY['t-cup']));
  s = await state(page);
  check(s.mode === 'won', 'win via setCells');
  await closePage(page, 'win');
  // 12. win via redo: a fresh page
  const pg = await newPage('desktop');
  await openP(pg, 't-cup');
  await setSetting(pg, 'autocross', false);
  const cup = BY['t-cup'];
  const sol = solutionStr(cup), last = sol.lastIndexOf('#');
  await setCells(pg, sol.slice(0, last) + '.' + sol.slice(last + 1));
  const c = await center(pg, Math.floor(last / cup.w), last % cup.w);
  await pg.mouse.click(c.x, c.y);
  let s2 = await state(pg);
  check(s2.mode === 'won', 'the last click wins');
  await closePage(pg, 'win redo');
}

// =====================================================================================================
// HINTS: error-first; the card equals EdokuCore.nextStep; Apply is one undo step
// =====================================================================================================
async function sectionHints() {
  console.log('\n== hints');
  const page = await newPage('desktop');
  for (const id of ['t-boat', 't-paw']) {
    const p = BY[id], W = p.w, { rows, cols } = Core.puzzleClues(p.art), res = Core.solveHuman(rows, cols);
    await openP(page, id);
    await setSetting(page, 'autocross', true);
    let mism = 0, applied = 0, tries = 0;
    for (const k of [0, 1, 3, Math.floor(res.steps.length / 3), Math.floor(res.steps.length / 2), res.steps.length - 2, res.steps.length - 1]) {
      // board after k human steps
      const g = new Array(W * p.h).fill('.');
      for (const st of res.steps.slice(0, k)) for (const { r, c, v } of st.cellsRC) g[r * W + c] = v === 1 ? '#' : 'x';
      await setCells(page, g.join(''));
      let s = await state(page);
      if (s.mode !== 'play') continue;
      const boardBefore = s.cells; // (setCells is a stroke, so auto-cross may have added crosses)
      tries++;
      const exp = Core.nextStep(rows, cols, gridOf(s.cells, W, p.h));
      const h0 = s.hints, u0 = s.undo;
      await page.locator('#tools [data-act="hint"]').click();
      await settle(page, 30);
      s = await state(page);
      const card = { text: await textOf(page, '#hb-text'), tech: await textOf(page, '#hb-tech') };
      if (!exp || card.text !== exp.text || card.tech !== exp.techName || s.hints !== h0 + 1) { mism++; info(`k=${k}: card "${card.text.slice(0, 80)}" vs core "${exp && exp.text.slice(0, 80)}"`); continue; }
      await page.locator('[data-act="hint-apply"]').click();
      s = await state(page);
      const ok = exp.cellsRC.every(({ r, c, v }) => s.cells[r * W + c] === (v === 1 ? '#' : 'x'));
      if (ok && (s.undo === u0 + 1 || s.mode === 'won')) applied++;
      if (s.mode === 'play') {
        await page.keyboard.press('Control+z');
        const s3 = await state(page);
        if (s3.cells !== boardBefore) { mism++; info(`k=${k}: one Undo does not restore the board`); }
      }
    }
    check(mism === 0 && applied === tries, `${id}: hint card text/technique equal EdokuCore.nextStep and Apply is one undo step (${applied}/${tries})`);
  }
  // a chain of hint → Apply on the 30×25 (the game reuses one nextStep cache): every card equals a fresh core call
  {
    const p = BY['t-paw'], W = p.w, { rows, cols } = Core.puzzleClues(p.art);
    await page.locator('#screen-game .topbar [data-act="gallery"]').click();
    await page.evaluate(() => localStorage.removeItem('edoku.v1.p.t-paw')); // it was solved above; start fresh
    await openP(page, p.id);
    await setCells(page, blank(p));
    let bad = 0, n = 0;
    for (; n < 40; n++) {
      const s0 = await state(page);
      if (s0.mode !== 'play') break;
      const exp = Core.nextStep(rows, cols, gridOf(s0.cells, W, p.h));
      await page.keyboard.press('h');
      await settle(page, 10);
      const txt = await textOf(page, '#hb-text');
      if (!exp || txt !== exp.text) { bad++; info(`chain step ${n}: card "${txt.slice(0, 70)}" vs core "${exp && exp.text.slice(0, 70)}"`); }
      await page.locator('[data-act="hint-apply"]').click();
    }
    check(bad === 0 && n === 40, `30×25: ${n} hints in a row (shared cache) each equal a fresh EdokuCore.nextStep`);
    // random CORRECT partial boards (not solve prefixes)
    let a = 99, bad2 = 0, tried = 0;
    const rnd = () => { a = (a * 1103515245 + 12345) & 0x7fffffff; return a / 0x7fffffff; };
    const sol = solutionStr(p);
    for (let t = 0; t < 12; t++) {
      const st = sol.split('').map(ch => (rnd() < 0.35 ? (ch === '#' ? '#' : 'x') : '.')).join('');
      await setCells(page, st);
      await openP(page, p.id); // re-open: no pending hint step from the previous board
      const s0 = await state(page);
      if (s0.mode !== 'play') continue;
      tried++;
      const exp = Core.nextStep(rows, cols, gridOf(s0.cells, W, p.h));
      await page.keyboard.press('h');
      await settle(page, 10);
      const txt = await textOf(page, '#hb-text');
      if (!exp || txt !== exp.text) { bad2++; info(`random board ${t}: card "${txt.slice(0, 70)}" vs core "${exp && exp.text.slice(0, 70)}"`); }
      await page.keyboard.press('Escape');
    }
    check(bad2 === 0 && tried >= 10, `30×25: on ${tried} random correct partial boards the card equals EdokuCore.nextStep`);
  }
  // the free re-show of a dismissed step after the board changed under it ("I'll do it" → Undo → H)
  {
    const p = BY['t-cup'], W = p.w, { rows, cols } = Core.puzzleClues(p.art), res = Core.solveHuman(rows, cols);
    await openP(page, p.id);
    await setCells(page, blank(p));
    const g = new Array(W * p.h).fill('.');
    for (const st of res.steps.slice(0, 6)) for (const { r, c, v } of st.cellsRC) g[r * W + c] = v === 1 ? '#' : 'x';
    await setCells(page, g.join(''));
    await page.keyboard.press('h'); await settle(page, 20);
    const first = await textOf(page, '#hb-text'), h1 = (await state(page)).hints;
    await page.locator('[data-act="hint-dismiss"]').click();
    await page.keyboard.press('Control+z'); // the board goes back to empty
    await page.keyboard.press('h'); await settle(page, 20);
    const again = await textOf(page, '#hb-text'), s2 = await state(page);
    const exp = Core.nextStep(rows, cols, gridOf(s2.cells, W, p.h));
    check(again === exp.text, `"I'll do it" → Undo → H: the card explains the current board (it shows "${again.slice(0, 80)}…", hints ${h1}→${s2.hints}; core: "${exp.text.slice(0, 60)}…")`);
    await shot(page, 'hint-stale-pending');
    await page.keyboard.press('Escape');
  }
  // error first: one wrong fill, one wrong cross
  const p = BY['t-cup'], W = p.w, sol = solutionStr(p);
  await openP(page, p.id);
  const wf = sol.indexOf('.'), wx = sol.indexOf('#');
  const bad = put(blank(p), W, [[Math.floor(wf / W), wf % W, '#']]);
  await setCells(page, bad);
  let s = await state(page); const h0 = s.hints, board0 = s.cells; // (auto-cross may close the wrong fill as a block)
  await page.locator('#tools [data-act="hint"]').click();
  await settle(page, 30);
  s = await state(page);
  const t1 = await textOf(page, '#toast');
  check(s.cells === board0 && s.cells[wf] === '#' && s.hints === h0 + 1 && t1 === "This cell doesn't fit the clues" && await page.locator('#hintbar').isHidden(), 'a wrong fill: hint toasts "This cell doesn\'t fit the clues", counts a hint, fixes nothing', { t1, hints: s.hints });
  const bad2 = put(bad, W, [[Math.floor(wx / W), wx % W, 'x']]);
  await setCells(page, bad2);
  await page.locator('#tools [data-act="hint"]').click();
  await settle(page, 30);
  s = await state(page);
  check(s.cells === bad2 && (await textOf(page, '#toast')) === "These cells don't fit the clues", 'a wrong fill + a wrong cross: both flagged ("These cells don\'t fit the clues")');
  // Check counts mistakes without revealing them
  await page.locator('#tools [data-act="check"]').click();
  check((await textOf(page, '#toast')) === '2 mistakes', 'Check toasts "2 mistakes"');
  // the hint card is stale after an Undo? (it explains a board that no longer exists)
  await setCells(page, blank(p));
  const { rows, cols } = Core.puzzleClues(p.art), res = Core.solveHuman(rows, cols);
  const g = new Array(W * p.h).fill('.');
  for (const st of res.steps.slice(0, 6)) for (const { r, c, v } of st.cellsRC) g[r * W + c] = v === 1 ? '#' : 'x';
  await setCells(page, g.join(''));
  await page.locator('#tools [data-act="hint"]').click();
  await settle(page, 30);
  const cardBefore = await textOf(page, '#hb-text');
  await page.locator('#tools [data-act="undo"]').click(); // takes the 6 steps back off the board
  await settle(page, 30);
  const vis = await page.locator('#hintbar').isVisible();
  s = await state(page);
  const expNow = Core.nextStep(rows, cols, gridOf(s.cells, W, p.h));
  await shot(page, 'hint-stale-after-undo');
  check(!vis || (expNow && cardBefore === expNow.text), 'after Undo, the hint card does not keep explaining a board that no longer exists',
    vis ? `card still open: "${cardBefore.slice(0, 90)}…"; the board was undone to ${s.cells.replace(/[^#x]/g, '').length} marks` : '');
  if (vis) {
    await page.locator('[data-act="hint-apply"]').click();
    s = await state(page);
    const wrong = s.cells.split('').filter((ch, i) => (ch === '#' && sol[i] !== '#') || (ch === 'x' && sol[i] === '#')).length;
    info(`Apply of the stale card placed cells; wrong cells now: ${wrong}`);
  }
  await shot(page, 'hint-stale');
  // "I'll do it": card hides, outline stays until the cells are placed; then H gives the next step
  await closePage(page, 'hints');
}

// =====================================================================================================
// SOLVER & WALKTHROUGH: bad input, stuck, contradiction, paw, controls, scrubbing
// =====================================================================================================
function cellsAfter(res, k, W, H) {
  const g = new Array(W * H).fill('.');
  for (const st of res.steps.slice(0, k)) for (const { r, c, v } of st.cellsRC) g[r * W + c] = v === 1 ? '#' : 'x';
  return g.join('');
}
async function solverInput(page, rows, cols) {
  await page.fill('#sv-rows', rows); await page.fill('#sv-cols', cols);
  await sleep(250);
  return { msg: await textOf(page, '#sv-msg'), run: await page.locator('#sv-run').isEnabled() };
}
async function sectionSolver() {
  console.log('\n== solver & walkthrough');
  const page = await newPage('desktop');
  await page.locator('.g-foot [data-act="solver"]').click();
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'solver');
  const cases = [
    ['a letter', '1 a/2', '1/2', /Row 1: "a" isn't a number/, false],
    ['a negative number', '-1/2', '1/2', /"-1" isn't a number/, false],
    ['1e3', '1e3/1', '1/1', /"1e3" isn't a number/, false],
    ['a non-ASCII digit', '١/1', '1/1', /isn't a number/, false],
    ['empty rows', '', '1/1', /Type the row clues/, false],
    ['empty both', '', '', /Type the row clues[\s\S]*Type the column clues/, false],
    ['61 rows', Array(61).fill('0').join('/'), '1', /That's 61 rows\. The solver takes up to 60/, false],
    ['a huge number', '99999999999999999999/1', '1/1', /needs .* cells, but the grid is only 2 wide/, false],
    ['all zero', '0/0', '0/0', /Every line is empty/, false],
    ['different sums', '1/1', '1/0', /The rows fill 2 cells but the columns fill 1/, false],
    ['commas, tabs, CRLF, spaces around slashes', '1,1\r\n 3 / 1\t1', '3/1/3', /^3×3 grid/, true],
    ['blank lines and a trailing slash', '1\n\n1/', '1/1', /^2×2 grid/, true],
  ];
  for (const [name, r, c, re, run] of cases) {
    const o = await solverInput(page, r, c);
    check(re.test(o.msg) && o.run === run, `Solver input with ${name}: "${o.msg.slice(0, 90)}" (Walk me through it ${o.run ? 'enabled' : 'disabled'})`);
  }
  const dec = await solverInput(page, '1.5', '1/1/1/1/1/1');
  info(`"1.5" as a row clue is read as: "${dec.msg}" (the dot is a separator)`);
  // 1×1
  await solverInput(page, '1', '1');
  await page.locator('#sv-run').click();
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay');
  let r = (await state(page)).replay;
  check(r.status === 'solved' && r.steps === 1, `1×1 "1" solves in 1 step (${r.status}, ${r.steps})`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'solver');
  // ambiguous: rows 1/1, cols 1/1 → stuck, honest
  await solverInput(page, '1/1', '1/1');
  await page.locator('#sv-run').click();
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay');
  await settle(page, 80);
  r = (await state(page)).replay;
  const note = await textOf(page, '#rp-note-t'), start = await textOf(page, '#rp-text');
  check(r.status === 'stuck' && /^Logic alone can't make a start/.test(note) && /nowhere to start/.test(start), `ambiguous 2×2: stuck, "${note}" / "${start.slice(0, 70)}"`);
  await page.locator('#rp-note [data-act="rp-last"]').click();
  r = (await state(page)).replay;
  check(r.outlined === 4 && /Logic alone can't go further/.test(r.text) && (await textOf(page, '#rp-tech')) === 'Stuck', `"Show me" outlines the 4 open cells and explains (${r.outlined})`);
  await shot(page, 'solver-stuck');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'solver');
  // contradiction with equal sums
  await solverInput(page, '2/0', '2/0');
  await page.locator('#sv-run').click();
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay');
  await settle(page, 80);
  await page.locator('.rp-ctl [data-act="rp-last"]').click();
  r = (await state(page)).replay;
  check(r.status === 'contradiction' && /^These clues contradict each other/.test(r.text) && !/undefined|NaN/.test(r.text), `contradictory clues with equal sums: "${r.text.slice(0, 140)}"`);
  await shot(page, 'solver-contradiction');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'solver');
  // a contradiction that shows only after some steps: take the boat clues and swap two columns
  const boat = Core.puzzleClues(BY['t-boat'].art);
  let found = null;
  for (let i = 0; i < boat.cols.length && !found; i++) for (let j = i + 1; j < boat.cols.length && !found; j++) {
    const cols = boat.cols.slice(); [cols[i], cols[j]] = [cols[j], cols[i]];
    const res = Core.solveHuman(boat.rows, cols);
    if (res.status === 'contradiction' && res.steps.length > 3) found = { cols, res };
  }
  if (found) {
    await solverInput(page, boat.rows.map(c => c.join(' ') || '0').join('\n'), found.cols.map(c => c.join(' ') || '0').join('\n'));
    await page.locator('#sv-run').click();
    await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay');
    await page.keyboard.press('End');
    r = (await state(page)).replay;
    const nt = await textOf(page, '#rp-note-t');
    check(r.status === 'contradiction' && r.k === r.steps + 1 && /contradict/.test(r.text) && r.focus, `a contradiction found after ${found.res.steps.length} steps: end position names the line (${r.focus}); note "${nt}"`);
    info(`late contradiction text: "${r.text}"`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'solver');
  }
  // the paw clues
  await solverInput(page, PAW_ROWS, PAW_COLS);
  const t0 = Date.now();
  await page.locator('#sv-run').click();
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay');
  const dt = Date.now() - t0;
  r = (await state(page)).replay;
  const paw = Core.solveHuman(Core.parseClues(PAW_ROWS), Core.parseClues(PAW_COLS));
  check(r.status === 'solved' && r.steps === paw.steps.length && r.w === 30 && r.h === 25, `paw clues: ${r.status} in ${r.steps} steps (core: ${paw.steps.length}); opened in ${dt} ms`);
  // controls at the ends
  const dis = async () => page.evaluate(() => ['rp-first', 'rp-prev', 'rp-play', 'rp-next', 'rp-last'].map(a => document.querySelector(`.rp-ctl [data-act="${a}"]`).disabled));
  let d = await dis();
  check(d.join() === 'true,true,false,false,false', 'at step 0: ⏮ ◀ disabled, ▶ ⏭ enabled', d);
  await page.keyboard.press('End');
  d = await dis();
  r = (await state(page)).replay;
  check(d.join() === 'false,false,false,true,true' && r.k === r.total, 'at the end: ▶ ⏭ disabled', d);
  // scrub through random positions with the slider (keyboard on the slider + input events)
  let badScrub = 0;
  for (const k of [7, 150, 3, 195, 0, 98, 99, 100, 1]) {
    await page.evaluate(k => { const sc = document.getElementById('rp-scrub'); sc.value = String(k); sc.dispatchEvent(new Event('input', { bubbles: true })); }, k);
    r = (await state(page)).replay;
    const kk = Math.min(k, paw.steps.length);
    if (r.k !== kk || r.cells !== cellsAfter(paw, kk, 30, 25) || (kk > 0 && r.text !== paw.steps[kk - 1].text)) badScrub++;
  }
  check(badScrub === 0, 'scrubbing to any position shows exactly the board and text of that step', badScrub);
  // slider keyboard: focus it, arrows move one step, Esc goes back to the Solver
  await page.locator('#rp-scrub').focus();
  await page.keyboard.press('ArrowRight');
  r = (await state(page)).replay;
  check(r.k === 2, `arrow key on the focused slider steps once (now ${r.k})`);
  // play from the end restarts; speed persists across reload
  await page.keyboard.press('End');
  await page.locator('#rp-play').click();
  await sleep(150);
  r = (await state(page)).replay;
  check(r.playing && r.k <= 2, `▶ at the end starts over (k=${r.k})`);
  await page.locator('.rp-speed label', { hasText: '2×' }).click();
  await page.locator('#rp-play').click();
  check((await page.evaluate(() => localStorage.getItem('edoku.v1.speed'))) === '2', 'autoplay speed is saved under edoku.v1.speed');
  // jump chips wrap around
  const chips = await page.locator('.rp-chip').count();
  check(chips === Object.keys(paw.techCounts).length, `technique chips: ${chips} (core: ${Object.keys(paw.techCounts).length})`);
  await shot(page, 'walkthrough-paw');
  // Space toggles play when the focus is on the board area (not a button)
  await page.locator('#rp-vp').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press('Space');
  r = (await state(page)).replay;
  check(r.playing, 'Space plays');
  await page.keyboard.press('Space');
  // Back from the Walkthrough keeps the clues
  await page.locator('[data-act="replay-back"]').click();
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'solver');
  check((await page.inputValue('#sv-rows')) === PAW_ROWS, 'Back returns to the Solver with the clues kept');
  // a 60×60 random board: the UI stays usable
  let a = 12345;
  const rnd = () => { a = (a * 1103515245 + 12345) & 0x7fffffff; return a / 0x7fffffff; };
  const art = Array.from({ length: 60 }, () => Array.from({ length: 60 }, () => (rnd() < 0.6 ? '#' : '.')).join(''));
  const big = Core.puzzleClues(art);
  await solverInput(page, big.rows.map(c => c.join(' ') || '0').join('\n'), big.cols.map(c => c.join(' ') || '0').join('\n'));
  const t1 = Date.now();
  await page.locator('#sv-run').click();
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay', null, { timeout: 60000 });
  const dt60 = Date.now() - t1;
  r = (await state(page)).replay;
  const nh = await page.evaluate(() => { const d = document.documentElement; return d.scrollWidth <= innerWidth && document.scrollingElement.scrollTop === 0; });
  check(dt60 < 3000 && nh, `60×60 random clues: ${r.status} after ${r.steps} steps, opened in ${dt60} ms, no page scroll`);
  await page.keyboard.press('End');
  await shot(page, 'solver-60x60');
  await closePage(page, 'solver');
}

// =====================================================================================================
// PERSISTENCE: reload mid-puzzle, storage throwing, corrupt data, foreign keys
// =====================================================================================================
async function sectionPersist() {
  console.log('\n== persistence');
  // 1. reload 50 ms after a stroke (before the debounced save) keeps the stroke
  let page = await newPage('desktop');
  const p = BY['t-boat'], W = p.w;
  await openP(page, p.id);
  await dragCells(page, [[7, 0], [7, 4]]);
  await page.locator('#tools [data-act="hint"]').click();
  await sleep(50);
  const s0 = await state(page);
  await page.reload();
  await page.waitForFunction(() => window.EdokuDebug && window.EdokuDebug.getState().screen === 'game');
  await settle(page, 80);
  let s = await state(page);
  check(s.puzzleId === p.id && s.cells === s0.cells && s.hints === s0.hints, 'a reload 50 ms after a stroke keeps it (hash reopens the puzzle, cells and hints restored)', { before: s0.cells.slice(70, 80), after: s.cells.slice(70, 80), h: [s0.hints, s.hints] });
  // the walkthrough hash on reload
  await page.evaluate(() => { location.hash = 'walkthrough'; });
  await page.reload();
  await page.waitForFunction(() => window.EdokuDebug);
  await settle(page, 80);
  s = await state(page);
  info(`reload on #walkthrough lands on: ${s.screen}`);
  await page.evaluate(() => { location.hash = 'no-such-puzzle'; });
  await page.reload();
  await page.waitForFunction(() => window.EdokuDebug);
  s = await state(page);
  check(s.screen === 'gallery', `reload on #no-such-puzzle shows the gallery (${s.screen})`);
  await closePage(page, 'persist reload');

  // 2. setItem throws (quota exceeded), getItem works: the game still plays and wins
  page = await newPage('desktop', { init: () => {
    Storage.prototype.setItem = function () { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; };
  } });
  await openP(page, 't-heart');
  await dragCells(page, [[0, 0], [0, 1]]);
  await page.evaluate(() => window.EdokuDebug.solveCurrent());
  s = await state(page);
  check(s.mode === 'won', 'storage full (setItem throws): the game still plays to the win');
  await page.locator('#wincard [data-act="gallery"]').click();
  await settle(page, 60);
  check((await textOf(page, '#stat-solved')).startsWith('1 of'), 'storage full: the gallery still counts the puzzle solved a moment ago in this session (' + (await textOf(page, '#stat-solved')) + ')');
  // progress in a long puzzle survives leaving it with Esc and coming back (same session, storage failing)
  await openP(page, 't-paw');
  await dragCells(page, [[12, 0], [12, 20]]);
  await dragCells(page, [[13, 0], [13, 20]]);
  const before = (await state(page)).cells;
  await page.keyboard.press('Escape');
  await settle(page, 60);
  const card = await textOf(page, '.card[data-id="t-paw"] .c-state');
  await page.locator('.card[data-id="t-paw"]').click();
  await settle(page, 100);
  const after = (await state(page)).cells;
  check(after === before, `storage full: a 30×25 in progress survives Esc → gallery → reopen in the same session (card said "${card}")`, { filledBefore: before.split('#').length - 1, filledAfter: after.split('#').length - 1 });
  await shot(page, 'storage-full-reopen');
  await closePage(page, 'persist quota');

  // 3. localStorage itself throws on access (blocked cookies)
  page = await newPage('desktop', { init: () => { Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('denied', 'SecurityError'); } }); } });
  await openP(page, 't-cup');
  await page.evaluate(() => window.EdokuDebug.solveCurrent());
  check((await state(page)).mode === 'won', 'localStorage access throws: the game still wins');
  await page.locator('#wincard [data-act="replay"]').click();
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay');
  await page.locator('.rp-speed label', { hasText: '4×' }).click();
  check((await state(page)).replay.speed === 4, 'localStorage throws: changing the Walkthrough speed still works');
  await closePage(page, 'persist blocked');

  // 4. corrupt data of every kind
  const seed = () => {
    const S = (k, v) => localStorage.setItem(k, v);
    S('edoku.v1.settings', '{"highlight":"yes","errors":0,"autocross":null,"sound":"loud","theme":"purple","__proto__":{"x":1}}');
    S('edoku.v1.p.t-boat', '{"w":10,"h":10,"cells":"' + '#'.repeat(50) + 'Z'.repeat(50) + '","ms":-5,"hints":"7","solved":"true","done":1}');
    S('edoku.v1.p.t-cup', '{"cells":');
    S('edoku.v1.p.t-heart', '[1,2,3]');
    S('edoku.v1.p.t-paw', 'null');
    S('edoku.v1.p.t-ambig', '{"w":5,"h":5,"cells":"#........................","ms":1e300,"hints":1e12,"best":"fast","solved":true,"done":false}');
    S('edoku.v1.last', '{"id":"t-boat"}');
    S('edoku.v1.tool', '"brush"');
    S('edoku.v1.speed', '"warp"');
  };
  page = await newPage('desktop', { init: seed });
  check(await page.locator('.card[data-id="t-boat"]').isVisible(), 'corrupt records: the gallery renders');
  for (const id of ['t-boat', 't-cup', 't-heart', 't-paw', 't-ambig']) {
    await openP(page, id);
    s = await state(page);
    if (s.screen !== 'game') check(false, `corrupt record ${id}: opens`, s.screen);
  }
  await openP(page, 't-boat');
  s = await state(page);
  check(s.cells === blank(p) && s.hints === 0 && s.mode === 'play', 'record with invalid cell chars and wrong types: ignored cleanly', { hints: s.hints, mode: s.mode });
  await openP(page, 't-ambig');
  s = await state(page);
  const tm = await textOf(page, '#g-timer'), hn = await textOf(page, '#g-hints b');
  check(tm.length <= 8 && hn.length <= 4, `absurd but finite numbers in a record (ms 1e300, hints 1e12) are shown as timer "${tm.slice(0, 40)}" and hints "${hn}"`);
  await shot(page, 'corrupt-huge-numbers');
  check(s.settings.theme === 'auto' && s.settings.highlight === true && s.tool === 'fill', 'corrupt settings / tool fall back to defaults');
  await closePage(page, 'persist corrupt');

  // 5. foreign keys survive; only edoku.v1.* keys are touched; no clear()/key()/length enumeration
  page = await newPage('desktop', { init: () => {
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem('other-game.save', 'KEEP-1');
      localStorage.setItem('edoku.v2.future', 'KEEP-2');
      localStorage.setItem('edoku.v1', 'KEEP-3');
      localStorage.setItem('Edoku.v1.p.t-boat', 'KEEP-4');
      localStorage.setItem('edoku.v1x.p', 'KEEP-5');
    }
    window.__ls = [];
    const P = Storage.prototype;
    for (const m of ['getItem', 'setItem', 'removeItem', 'clear', 'key']) { const o = P[m]; P[m] = function (...a) { window.__ls.push(m + ':' + (a[0] === undefined ? '' : a[0])); return o.apply(this, a); }; }
    const ld = Object.getOwnPropertyDescriptor(P, 'length');
    Object.defineProperty(P, 'length', { configurable: true, get() { window.__ls.push('length'); return ld.get.call(this); } });
  } });
  await openP(page, 't-heart');
  await dragCells(page, [[1, 0], [1, 4]]);
  await page.evaluate(() => window.EdokuDebug.solveCurrent());
  await page.locator('#wincard [data-act="restart"]').click().catch(() => {});
  await page.locator('#wincard [data-act="gallery"]').click();
  await page.locator('[data-act="settings"]').first().click();
  await page.locator('#sheet-settings label:has([data-set="sound"])').click(); // ("Ambient sound" also says "sound")
  await page.keyboard.press('Escape');
  await page.reload(); await page.waitForFunction(() => window.EdokuDebug);
  const st = await page.evaluate(() => {
    const calls = window.__ls.slice();
    const keys = []; for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
    return { keys, vals: ['other-game.save', 'edoku.v2.future', 'edoku.v1', 'Edoku.v1.p.t-boat', 'edoku.v1x.p'].map(k => localStorage.getItem(k)), calls };
  });
  check(st.vals.join() === 'KEEP-1,KEEP-2,KEEP-3,KEEP-4,KEEP-5', 'foreign keys (incl. look-alikes edoku.v1, Edoku.v1.*, edoku.v1x.*, edoku.v2.*) survive untouched', st.vals);
  const ours = st.keys.filter(k => !['other-game.save', 'edoku.v2.future', 'edoku.v1', 'Edoku.v1.p.t-boat', 'edoku.v1x.p'].includes(k));
  check(ours.length > 0 && ours.every(k => k.startsWith('edoku.v1.')), `every key the game wrote starts with "edoku.v1." (${ours.join(', ')})`);
  const badCalls = st.calls.filter(c => !/^(getItem|setItem|removeItem):edoku\.v1\./.test(c));
  check(badCalls.length === 0, 'the game never calls clear(), key(), length or touches other keys', badCalls.slice(0, 8));
  await closePage(page, 'persist keys');
}

// =====================================================================================================
// EMBEDDING: a cross-origin <iframe> of 960×640, like itch.io
// =====================================================================================================
function serve() {
  return new Promise(res => {
    const srv = http.createServer((req, rsp) => {
      const u = new globalThis.URL(req.url, 'http://x');
      if (u.pathname === '/embed') {
        const port = srv.address().port, fs1 = u.searchParams.get('fs') === '1';
        rsp.writeHead(200, { 'content-type': 'text/html' });
        rsp.end(`<!doctype html><meta charset=utf-8><title>embed</title><style>body{margin:0;background:#333;height:3000px}iframe{border:0;display:block;margin:40px auto 0}</style>
<p style="color:#fff;margin:0;padding:8px">itch-like page</p><iframe id=f src="http://127.0.0.1:${port}/docs/index.html" width=960 height=640 ${fs1 ? 'allowfullscreen allow="fullscreen"' : ''}></iframe>`);
        return;
      }
      if (u.pathname === '/favicon.ico') { rsp.writeHead(204); rsp.end(); return; }
      const f = path.join(ROOT, decodeURIComponent(u.pathname));
      if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rsp.writeHead(404); rsp.end(); return; }
      rsp.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html' : 'application/octet-stream' });
      fs.createReadStream(f).pipe(rsp);
    });
    srv.listen(0, '127.0.0.1', () => res(srv));
  });
}
async function sectionEmbed() {
  console.log('\n== embedding in a 960×640 cross-origin iframe');
  const srv = await serve(), port = srv.address().port;
  try {
    for (const fsOn of [false, true]) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      page.errors = [];
      page.on('console', m => { if (m.type() === 'error') page.errors.push('console: ' + m.text() + srcOf(m)); });
      page.on('pageerror', e => page.errors.push('pageerror: ' + e.message));
      page.on('response', r => { if (r.status() >= 400) page.errors.push('http ' + r.status() + ' ' + r.url()); });
      await page.addInitScript(inject, TEST_PACK); // runs in the iframe too
      await page.goto(`http://localhost:${port}/embed?fs=${fsOn ? 1 : 0}`);
      const frame = await (await page.waitForSelector('#f')).contentFrame();
      await frame.waitForFunction(() => window.EdokuDebug && document.querySelector('#gallery-list .card'));
      await sleep(300);
      const tag = fsOn ? 'iframe allowfullscreen' : 'iframe (no allowfullscreen)';
      const fsBtn = await frame.evaluate(() => Array.from(document.querySelectorAll('[data-act="fullscreen"]')).map(b => !b.hidden));
      check(fsOn ? fsBtn.some(Boolean) : fsBtn.every(v => !v), `${tag}: fullscreen buttons ${fsOn ? 'shown' : 'hidden'} (${fsBtn})`);
      const lay = await frame.evaluate(() => { const d = document.documentElement, s = document.scrollingElement; return { sw: d.scrollWidth, iw: innerWidth, sh: s.scrollHeight, ih: innerHeight }; });
      check(lay.sw <= lay.iw && lay.sh <= lay.ih + 1, `${tag}: the gallery does not scroll the document (${lay.sw}×${lay.sh} in ${lay.iw}×${lay.ih})`);
      await page.screenshot({ path: path.join(OUT, `qa-embed-gallery${fsOn ? '-fs' : ''}.png`) });
      // keyboard on the gallery must not scroll the itch page
      await frame.locator('.card').first().focus();
      for (const k of ['ArrowDown', 'ArrowDown', 'PageDown', 'End']) await page.keyboard.press(k);
      await sleep(200);
      const py = await page.evaluate(() => scrollY);
      info(`${tag}: keys on the gallery scrolled the parent page to y=${py}`);
      // the game: input inside the iframe
      await frame.evaluate(() => window.EdokuDebug.openPuzzle('t-boat'));
      await sleep(250);
      await page.evaluate(() => scrollTo(0, 0));
      const fbox = await (await page.$('#f')).boundingBox();
      const cc = async (r, c) => { const p = await frame.evaluate(([r, c]) => window.EdokuDebug.cellCenter(r, c), [r, c]); return { x: fbox.x + p.x, y: fbox.y + p.y }; };
      const a = await cc(9, 0), b = await cc(9, 4);
      await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 3 }); await page.mouse.up();
      let s = await frame.evaluate(() => window.EdokuDebug.getState());
      check(s.cells.slice(90, 95) === '#.#.#' || /^[#x.]{5}$/.test(s.cells.slice(90, 95)) && s.cells.slice(90, 95).includes('#'), `${tag}: a mouse drag inside the iframe paints (${s.cells.slice(90, 100)})`);
      const r1 = await cc(7, 0); // (8,0) is already crossed: column 0 is "1 1 1", so auto-cross closed the fill at (9,0)
      await page.mouse.click(r1.x, r1.y, { button: 'right' });
      s = await frame.evaluate(() => window.EdokuDebug.getState());
      check(s.cells[70] === 'x', `${tag}: right-click crosses inside the iframe`);
      await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); await page.keyboard.press('Space');
      await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
      const py2 = await page.evaluate(() => scrollY);
      check(py2 === 0, `${tag}: arrows/Space on the board never scroll the itch page (parent y=${py2})`);
      // wheel over the board when the board fits: does the itch page scroll?
      const mid = await cc(5, 5);
      await page.mouse.move(mid.x, mid.y); await page.mouse.wheel(0, 400); await sleep(300);
      const py3 = await page.evaluate(() => scrollY);
      info(`${tag}: a plain mouse wheel over the board scrolled the itch page to y=${py3}`);
      await page.evaluate(() => scrollTo(0, 0));
      const lay2 = await frame.evaluate(() => {
        const vis = sel => { const e = document.querySelector(sel); if (!e) return null; const r = e.getBoundingClientRect(); return r.width > 0 && r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight + 0.5 && r.right <= innerWidth + 0.5; };
        const d = document.documentElement, sc = document.scrollingElement;
        return { tools: vis('#tools'), board: vis('#vp [data-board="cells"]'), top: vis('.topbar'), noScroll: d.scrollWidth <= innerWidth && sc.scrollHeight <= innerHeight + 1, cs: window.EdokuDebug.getState().cs };
      });
      check(lay2.tools && lay2.board && lay2.top && lay2.noScroll, `${tag}: 10×10 game fits the iframe (board ${lay2.cs}px cells, tools and top bar visible, no scroll)`, lay2);
      await page.screenshot({ path: path.join(OUT, `qa-embed-game${fsOn ? '-fs' : ''}.png`) });
      await frame.evaluate(() => window.EdokuDebug.openPuzzle('t-paw'));
      await sleep(300);
      const lay3 = await frame.evaluate(() => ({ cs: window.EdokuDebug.getState().cs, vp: (() => { const v = document.getElementById('vp'); return { sw: v.scrollWidth, cw: v.clientWidth, sh: v.scrollHeight, ch: v.clientHeight }; })() }));
      info(`${tag}: the 30×25 opens at ${lay3.cs}px cells; viewport scroll ${JSON.stringify(lay3.vp)}`);
      await page.screenshot({ path: path.join(OUT, `qa-embed-paw${fsOn ? '-fs' : ''}.png`) });
      if (fsOn) {
        const btn = frame.locator('#screen-game .topbar [data-act="fullscreen"]');
        await btn.click();
        await sleep(500);
        const fsEl = await frame.evaluate(() => !!document.fullscreenElement);
        const lbl = await btn.getAttribute('aria-label');
        check(fsEl && lbl === 'Exit fullscreen', `${tag}: the fullscreen button enters fullscreen (${fsEl}, "${lbl}")`);
        await page.screenshot({ path: path.join(OUT, 'qa-embed-fullscreen.png') });
        await btn.click();
        await sleep(400);
        check(!(await frame.evaluate(() => !!document.fullscreenElement)), `${tag}: clicking it again leaves fullscreen`);
      } else {
        // the hidden button: calling requestFullscreen would reject — make sure the UI never offers it
        const hidden = await frame.evaluate(() => Array.from(document.querySelectorAll('[data-act="fullscreen"]')).every(b => b.hidden || !b.offsetParent));
        check(hidden, `${tag}: no fullscreen button is visible anywhere`);
      }
      await frame.evaluate(() => { location.hash = ''; });
      const errs = page.errors.filter(e => !/favicon\.ico/.test(e) && !(/404 \(Not Found\)/.test(e) && page.errors.some(x => /favicon\.ico/.test(x))));
      check(errs.length === 0, `${tag}: no console errors (favicon 404 of the test server ignored)`, page.errors.slice(0, 4));
      await ctx.close();
    }
  } finally { srv.close(); }
}

// =====================================================================================================
// PERFORMANCE on the 30×25 board
// =====================================================================================================
async function perfDrag(page, cdp, rr, steps, mode) {
  // the visible stretch of row rr (big boards scroll on phones): cell centres from the board canvas geometry
  const geo = await page.evaluate(rr => {
    window.EdokuDebug.cellCenter(rr, 0); // scroll row rr and column 0 into view
    const b = document.querySelector('#vp [data-board="cells"]').getBoundingClientRect(), v = document.getElementById('vp').getBoundingClientRect();
    const W = window.EdokuDebug.getState().w, pitch = b.width / W, y = window.EdokuDebug.cellCenter(rr, 0).y;
    const xs = []; for (let c = 0; c < W; c++) { const x = b.left + (c + 0.5) * pitch; if (x > v.left + 4 && x < v.right - 4) xs.push([c, x]); }
    return { y, xs };
  }, rr);
  const [c0, x0] = geo.xs[0], [c1, x1] = geo.xs[geo.xs.length - 1], y = geo.y;
  await page.evaluate(() => {
    window.__pm = []; window.__fr = []; window.__lt = [];
    let last = performance.now(), on = true;
    const loop = t => { window.__fr.push(t - last); last = t; if (on) requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
    window.__stop = () => { on = false; };
    window.addEventListener('pointermove', () => { window.__t0 = performance.now(); }, true);
    document.addEventListener('pointermove', () => { window.__pm.push(performance.now() - window.__t0); }, false);
    try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__lt.push(e.duration); }).observe({ entryTypes: ['longtask'] }); } catch (e) { /* ignore */ }
  });
  if (mode === 'touch') {
    await touch(cdp, 'touchStart', [{ x: x0, y }]);
    for (let k = 1; k <= steps; k++) { await touch(cdp, 'touchMove', [{ x: x0 + (x1 - x0) * k / steps, y: y + ((k % 3) - 1) * 2 }]); await sleep(8); }
    await touch(cdp, 'touchEnd', []);
  } else {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y, button: 'left', buttons: 1, clickCount: 1 });
    for (let k = 1; k <= steps; k++) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + (x1 - x0) * k / steps, y: y + ((k % 3) - 1) * 2, button: 'left', buttons: 1 });
      await sleep(8);
    }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y, button: 'left', buttons: 0, clickCount: 1 });
  }
  await sleep(120);
  const r = await page.evaluate(() => { window.__stop(); const q = a => a.slice().sort((x, y) => x - y); const pm = q(window.__pm), fr = q(window.__fr.slice(2));
    return { moves: pm.length, pmMed: pm[pm.length >> 1], pmMax: pm[pm.length - 1], frMed: fr[fr.length >> 1], frMax: fr[fr.length - 1], fr95: fr[Math.floor(fr.length * 0.95)], long: window.__lt.slice() }; });
  return Object.assign(r, { c0, c1 });
}
async function sectionPerf() {
  console.log('\n== performance on 30×25');
  for (const [vp, throttle] of [['desktop', 1], ['itch', 1], ['phone', 4]]) {
    const page = await newPage(vp);
    const cdp = await page.context().newCDPSession(page);
    await openP(page, 't-paw');
    if (throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
    const r = await perfDrag(page, cdp, 12, 60, vp === 'phone' ? 'touch' : 'mouse');
    const s = await state(page);
    const row = s.cells.slice(360 + r.c0, 360 + r.c1 + 1).replace(/x/g, '.');
    check(row === '#'.repeat(r.c1 - r.c0 + 1), `${vp}${throttle > 1 ? ` (CPU ×${throttle})` : ''}: a 60-move ${vp === 'phone' ? 'touch' : 'mouse'} drag over the ${r.c1 - r.c0 + 1} visible cells (${r.c0 + 1}–${r.c1 + 1}) paints them all`, s.cells.slice(360, 390));
    const fine = r.pmMax < 16 && r.fr95 < 34;
    check(fine, `${vp}${throttle > 1 ? ` (CPU ×${throttle})` : ''}: pointermove handler median ${r.pmMed.toFixed(2)} ms / max ${r.pmMax.toFixed(2)} ms; frame median ${r.frMed.toFixed(1)} / p95 ${r.fr95.toFixed(1)} / max ${r.frMax.toFixed(1)} ms; long tasks ${r.long.map(x => Math.round(x)).join(',') || 'none'}`);
    // hint (nextStep) latency on the big board
    const th = await page.evaluate(async () => { const t = performance.now(); document.querySelector('[data-act="hint"]:not([hidden])').click(); return performance.now() - t; }).catch(() => -1);
    info(`${vp}: Hint click handler ${th.toFixed ? th.toFixed(1) : th} ms`);
    // the win reveal on 30×25: frame times
    await page.keyboard.press('Escape');
    await openP(page, 't-paw');
    await page.evaluate(() => { window.__fr = []; let last = performance.now(), n = 0; const loop = t => { window.__fr.push(t - last); last = t; if (++n < 120) requestAnimationFrame(loop); }; requestAnimationFrame(loop); });
    await page.evaluate(() => window.EdokuDebug.solveCurrent());
    await sleep(1800);
    const rv = await page.evaluate(() => { const f = window.__fr.slice(2).sort((a, b) => a - b); return { med: f[f.length >> 1], p95: f[Math.floor(f.length * 0.95)], max: f[f.length - 1] }; });
    info(`${vp}${throttle > 1 ? ` (CPU ×${throttle})` : ''}: win reveal frames median ${rv.med.toFixed(1)} / p95 ${rv.p95.toFixed(1)} / max ${rv.max.toFixed(1)} ms`);
    if (throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await closePage(page, `perf ${vp}`);
  }
}

// =====================================================================================================
// TEXT: nothing non-English is visible to the player
// =====================================================================================================
async function collectText(page) {
  return page.evaluate(() => {
    const out = new Set();
    const walk = n => {
      if (n.nodeType === 3) { const t = n.textContent.trim(); if (t) { const el = n.parentElement; if (el && el.closest('[aria-hidden="true"]')) out.add('[aria-hidden] ' + t); else out.add(t); } return; }
      if (n.nodeType !== 1) return;
      if (n.tagName === 'SCRIPT' || n.tagName === 'STYLE') return;
      for (const a of ['aria-label', 'title', 'placeholder', 'alt', 'aria-valuetext', 'aria-roledescription']) if (n.getAttribute && n.getAttribute(a)) out.add(`@${a} ` + n.getAttribute(a));
      for (const c of n.childNodes) walk(c);
    };
    walk(document.documentElement);
    out.add('@title ' + document.title);
    return Array.from(out);
  });
}
async function sectionText() {
  console.log('\n== non-English text');
  const page = await newPage('desktop', { noPack: true });
  const all = new Set();
  const add = async () => (await collectText(page)).forEach(t => all.add(t));
  await add();
  const ids = await page.evaluate(() => window.EdokuDebug.puzzles().map(q => q.id));
  for (const id of ids) {
    await openP(page, id); await add();
    await page.locator('[data-act="hint"]:visible').first().click(); await settle(page, 30); await add();
    await page.locator('[data-act="check"]:visible').first().click(); await add();
    await page.evaluate(() => window.EdokuDebug.solveCurrent()); await sleep(200); await add();
  }
  await page.locator('#wincard [data-act="replay"]').click();
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay');
  await add();
  for (let k = 0; k < 40; k++) { await page.keyboard.press('ArrowRight'); if (k % 5 === 0) await add(); }
  await page.keyboard.press('Escape');
  for (const sh of ['settings', 'help']) { await page.evaluate(sh => document.querySelector(`#screen-game [data-act="${sh}"]`).click(), sh).catch(() => {}); await add(); await page.keyboard.press('Escape'); }
  await page.evaluate(() => { location.hash = 'solver'; });
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'solver');
  await add();
  await solverInput(page, '1/1', '1/1'); await add();
  await solverInput(page, 'x', ''); await add();
  await page.locator('#sv-example').click(); await add();
  const lang = await page.evaluate(() => document.documentElement.lang);
  const allowed = /^[\x20-\x7E\u00D7\u2013\u2014\u2026\u00B7\u2018\u2019\u201C\u201D\u2190\u2192\u00BD\u00A0\u2212]*$/;
  const odd = Array.from(all).filter(t => !allowed.test(t.replace(/^\[aria-hidden\] /, '').replace(/^@[\w-]+ /, '')));
  const visibleOdd = odd.filter(t => !t.startsWith('[aria-hidden] '));
  check(lang === 'en', `<html lang="${lang}">`);
  check(visibleOdd.length === 0, 'no non-English characters in visible text or accessible names', visibleOdd.slice(0, 10));
  info(`decorative (aria-hidden) non-ASCII strings: ${[...new Set(odd.filter(t => t.startsWith('[aria-hidden] ')).map(t => t.slice(14)))].join(' ')}`);
  // every human-solve explanation of every shipped puzzle
  const data = await page.evaluate(() => window.EDOKU_DATA);
  const chars = new Set(), titles = [];
  for (const cat of data.categories) {
    titles.push(cat.title, cat.subtitle);
    for (const p of cat.puzzles) {
      titles.push(p.title);
      const { rows, cols } = Core.puzzleClues(p.art);
      for (const st of Core.solveHuman(rows, cols).steps) for (const ch of st.text + st.techName) if (!/[\x20-\x7E]/.test(ch)) chars.add(ch);
    }
  }
  check([...chars].every(ch => '×–—…·’‘“”'.includes(ch)), `explanations of all shipped puzzles use only English + typographic characters (${[...chars].join(' ') || 'none'})`);
  const badTitles = titles.filter(t => !allowed.test(t));
  check(badTitles.length === 0, `pack and puzzle titles are English (${titles.length} strings)`, badTitles);
  await closePage(page, 'text');
}

// =====================================================================================================
// EXTRAS: findings from exploratory play, kept as regression checks
// =====================================================================================================
async function sectionExtras() {
  console.log('\n== extras');
  let page = await newPage('desktop');
  // switching puzzles while the timer runs (here via the URL hash) must not carry the running time over
  await page.evaluate(() => { location.hash = 't-boat'; });
  await page.waitForFunction(() => window.EdokuDebug.getState().puzzleId === 't-boat');
  await sleep(2500);
  await page.evaluate(() => { location.hash = 't-cup'; });
  await page.waitForFunction(() => window.EdokuDebug.getState().puzzleId === 't-cup');
  const cupMs = (await state(page)).ms;
  check(cupMs < 600, `opening another puzzle while one is being played starts its timer at its own time (cup shows ${cupMs} ms after 2.5 s on the boat)`);
  // gallery card, Continue chip and the game agree on "% filled"
  await openP(page, 't-paw');
  await setCells(page, '#' + '.'.repeat(30 * 25 - 1));
  const g = await textOf(page, '#g-progress b');
  await page.keyboard.press('Escape'); await settle(page, 80);
  const card = await textOf(page, '.card[data-id="t-paw"] .c-state'), chip = await textOf(page, '#continue .ct-p');
  check(card.startsWith(g + ' ') && chip === g, `one fill on the 30×25: game "${g}", gallery card "${card}", Continue chip "${chip}" agree`);
  // keyboard: Enter on a focused gallery card opens that card
  await page.locator('.card[data-id="t-heart"]').focus();
  await page.keyboard.press('Enter');
  await settle(page, 80);
  check((await state(page)).puzzleId === 't-heart', 'Enter on a focused gallery card opens it');
  // a double-click on the inline "Yes" of Reset must not trigger a second control
  await openP(page, 't-cup');
  await setCells(page, '##' + '.'.repeat(98));
  await page.locator('#tools [data-act="reset"]').click();
  const yes = await page.locator('#tools .confirm .btn.danger').boundingBox();
  await page.mouse.dblclick(yes.x + yes.width / 2, yes.y + yes.height / 2);
  await settle(page, 100);
  const sheet = (await state(page)).sheet;
  check(sheet === null, `double-clicking "Yes" on Reset does only the reset (it opened: ${sheet})`);
  await page.keyboard.press('Escape');
  // hint card after Redo: the explanation must still describe the board
  await setCells(page, blank(BY['t-cup']));
  await closePage(page, 'extras desktop');

  page = await newPage('phone');
  const cdp = await page.context().newCDPSession(page);
  await openP(page, 't-boat');
  await setSetting(page, 'autocross', false);
  await setCells(page, blank(BY['t-boat']));
  const u0 = (await state(page)).undo;
  // long-press fires (cross placed), THEN a second finger lands: the cross is taken back
  const c = await center(page, 4, 4);
  await touch(cdp, 'touchStart', [{ x: c.x, y: c.y, id: 0 }]);
  await sleep(600);
  const mid = (await state(page)).cells[44];
  await touch(cdp, 'touchStart', [{ x: c.x, y: c.y, id: 0 }, { x: c.x + 70, y: c.y - 70, id: 1 }]);
  await touch(cdp, 'touchMove', [{ x: c.x - 5, y: c.y, id: 0 }, { x: c.x + 60, y: c.y - 70, id: 1 }]);
  await touch(cdp, 'touchEnd', []);
  let s = await state(page);
  check(mid === 'x' && s.cells[44] === '.' && s.undo === u0, `a second finger after the long-press fired takes the cross back (during: "${mid}", after: "${s.cells[44]}", undo ${u0}→${s.undo})`);
  // a one-finger drag on the row clues pans a zoomed board and never paints
  for (let k = 0; k < 4; k++) await page.keyboard.press('+');
  const rc = await page.locator('#vp [data-board="row-clues"]').boundingBox();
  const sl0 = await page.evaluate(() => [document.getElementById('vp').scrollLeft, document.getElementById('vp').scrollTop]);
  await touch(cdp, 'touchStart', [{ x: rc.x + 10, y: rc.y + 200 }]);
  for (let k = 1; k <= 5; k++) await touch(cdp, 'touchMove', [{ x: rc.x + 10, y: rc.y + 200 - k * 25 }]);
  await touch(cdp, 'touchEnd', []);
  const sl1 = await page.evaluate(() => [document.getElementById('vp').scrollLeft, document.getElementById('vp').scrollTop]);
  s = await state(page);
  check(s.cells === blank(BY['t-boat']), `a one-finger drag on the row clues paints nothing (scroll ${sl0} → ${sl1})`);
  await closePage(page, 'extras phone');

  // dark theme: the wrong-cell flash of a hint must be clearly visible on a (moonlight) filled cell
  for (const scheme of ['light', 'dark']) {
    page = await newPage('desktop', { scheme });
    await openP(page, 't-cup');
    await setSetting(page, 'autocross', false);
    await setCells(page, '#' + '.'.repeat(99)); // (1,1) is empty in the solution
    await page.mouse.move(2, 2);
    const px = () => page.evaluate(() => { const cv = document.querySelector('#vp [data-board="cells"]'); const b = cv.getBoundingClientRect(); const k = cv.width / b.width; const p = window.EdokuDebug.cellCenter(0, 0); return Array.from(cv.getContext('2d').getImageData(Math.round((p.x - b.left) * k) + 3, Math.round((p.y - b.top) * k) + 3, 1, 1).data).slice(0, 3); });
    const p0 = await px();
    await page.locator('#tools [data-act="hint"]').click();
    let best = 0;
    for (let t = 0; t < 14; t++) { await sleep(60); const p = await px(); best = Math.max(best, Math.hypot(p[0] - p0[0], p[1] - p0[1], p[2] - p0[2])); }
    check(best >= 60, `${scheme}: the wrong-fill flash changes the cell colour clearly (max RGB distance ${best.toFixed(0)})`);
    await closePage(page, `flash ${scheme}`);
  }
}

// =====================================================================================================
// REVIEW: regression checks for the fixes of the two review rounds (a11y, contrast, layout, hints, copy)
// =====================================================================================================
function contrast(a, b) {
  const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const x = lum(a), y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
async function tokens(page, names) {
  return page.evaluate(names => {
    const c = document.createElement('canvas').getContext('2d'), cs = getComputedStyle(document.documentElement), out = {};
    for (const n of names) { c.fillStyle = '#000'; c.fillStyle = cs.getPropertyValue(n).trim(); const s = c.fillStyle; out[n] = [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16)); }
    return out;
  }, names);
}
async function sectionReview() {
  console.log('\n== review fixes');
  // --- contrast of the board colours in both themes (WCAG ratios from the THEME tokens)
  for (const scheme of ['light', 'dark']) {
    const page = await newPage('desktop', { scheme });
    const T = await tokens(page, ['--paper-2', '--wash', '--wash-strong', '--cross-lit', '--ink-soft', '--ink', '--sakura-ink', '--flash', '--paper']);
    const r = (a, b) => +contrast(T[a], T[b]).toFixed(2);
    const got = { crossOnWash: r('--cross-lit', '--wash'), crossOnStrong: r('--cross-lit', '--wash-strong'), fadedOnPaper: r('--ink-soft', '--paper-2'),
      fadedOnStrong: r('--ink-soft', '--wash-strong'), errOnStrong: r('--sakura-ink', '--wash-strong'), errOnPaper: r('--sakura-ink', '--paper-2'),
      inkSoftOnPaper: r('--ink-soft', '--paper') };
    check(got.crossOnWash >= 3 && got.crossOnStrong >= 3, `${scheme}: crosses on a washed line reach 3:1 (${got.crossOnWash}, ${got.crossOnStrong})`);
    check(got.fadedOnPaper >= 4.5 && got.fadedOnStrong >= 3, `${scheme}: finished clue numbers read at 4.5:1 on paper, 3:1 on the strong wash (${got.fadedOnPaper}, ${got.fadedOnStrong})`);
    check(got.errOnStrong >= 3 && got.errOnPaper >= 3, `${scheme}: error clue numbers reach 3:1 on paper and on the strong wash (${got.errOnPaper}, ${got.errOnStrong})`);
    check(got.inkSoftOnPaper >= 4.5, `${scheme}: secondary text (kbd hints, footnote, hint count) reaches 4.5:1 (${got.inkSoftOnPaper})`);
    const faint = await page.evaluate(() => ['kbd', '.g-foot small', '.hb-count'].map(s => getComputedStyle(document.querySelector(s)).color));
    const soft = await page.evaluate(() => { const d = document.createElement('i'); d.style.color = 'var(--ink-soft)'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; });
    check(faint.every(c => c === soft), `${scheme}: small text uses --ink-soft, not --ink-faint`, faint);
    await closePage(page, `contrast ${scheme}`);
  }

  // --- keyboard: Settings traps Tab, the screens behind are inert; focus lands sensibly on screen changes
  {
    const page = await newPage('desktop');
    await page.keyboard.press('Tab'); // keyboard mode
    await page.locator('#screen-gallery [data-act="settings"]').focus();
    await page.keyboard.press('Enter');
    await settle(page, 60);
    const trail = [];
    for (let k = 0; k < 14; k++) { await page.keyboard.press('Tab'); trail.push(await page.evaluate(() => { const a = document.activeElement; return !!a.closest('#sheet-settings') + ':' + (a.dataset.set || a.dataset.act || a.tagName) + (a.type === 'radio' ? '=' + a.value : ''); })); }
    for (let k = 0; k < 6; k++) { await page.keyboard.press('Shift+Tab'); trail.push(await page.evaluate(() => !!document.activeElement.closest('#sheet-settings') + ':' + (document.activeElement.dataset.set || document.activeElement.dataset.act || ''))); }
    check(trail.every(t => t.startsWith('true')), 'Settings sheet: Tab and Shift+Tab never leave the sheet (radio group = one stop)', trail.join(' > '));
    const inert = await page.evaluate(() => Array.from(document.querySelectorAll('.screen')).map(s => s.inert));
    await page.keyboard.press('Escape');
    const inertAfter = await page.evaluate(() => Array.from(document.querySelectorAll('.screen')).some(s => s.inert));
    check(inert.every(Boolean) && !inertAfter, 'while a sheet is open the screens behind it are inert; closing it restores them');
    // Enter on a card → focus on the board; arrows announce the clues too; Esc → back on that card
    await page.locator('.card[data-id="onigiri"]').focus();
    await page.keyboard.press('Enter');
    await settle(page, 80);
    const act = await page.evaluate(() => document.activeElement.id);
    check(act === 'vp', `opening a puzzle with Enter puts focus on the board (${act})`);
    await page.keyboard.press('ArrowRight');
    const sr = await textOf(page, '#sr-cursor');
    check(/^Row 1 \(clue [\d ]+\), column 1 \(clue [\d ]+\): empty$/.test(sr), `the cursor announcement names the clues ("${sr}")`);
    await page.keyboard.press('Escape'); await settle(page, 80);
    const back = await page.evaluate(() => document.activeElement.dataset.id || document.activeElement.tagName);
    check(back === 'onigiri', `Esc back to the gallery focuses the card that was open (${back})`);
    // the meters have names even where their words are hidden
    const meters = await page.evaluate(() => Array.from(document.querySelectorAll('#screen-game .meter')).map(m => m.textContent.replace(/\s+/g, ' ').trim()));
    check(/filled/.test(meters[0]) && /^Time/.test(meters[1]) && /^Hints used/.test(meters[2]), 'top-bar meters carry text labels for assistive tech', meters);
    // Walkthrough and Solver take focus for keyboard players
    await page.locator('.g-foot [data-act="solver"]').focus(); await page.keyboard.press('Enter'); await settle(page, 80);
    check(await page.evaluate(() => document.activeElement.id) === 'sv-rows', 'the Solver opened from the keyboard focuses the row clues');
    await page.locator('#sv-run').focus(); await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay'); await settle(page, 60);
    check(await page.evaluate(() => document.activeElement.id) === 'rp-play', 'the Walkthrough opened from the keyboard focuses Play');
    await closePage(page, 'keyboard focus');
  }

  // --- stuck after some steps keeps the plain "can't go further from here" wording; 0 steps says it can't start
  {
    const page = await newPage('itch');
    await page.evaluate(() => { location.hash = 'solver'; });
    await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'solver');
    await solverInput(page, '1/2/2', '1/2/2');
    await page.locator('#sv-run').click();
    await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay');
    const note = await textOf(page, '#rp-note-t');
    check(/^Logic alone can't go further from here: after 5 steps, 4 cells stay open\.$/.test(note), `stuck after 5 steps: "${note}"`);
    check(await page.locator('#rp-note [data-act="rp-last"]').isVisible(), '"Show me" is offered before the end');
    await page.locator('#rp-note [data-act="rp-last"]').click();
    check(await page.locator('#rp-note [data-act="rp-last"]').isHidden() && (await textOf(page, '#rp-count')) === 'After 5 steps', '…and hidden once at the end ("After 5 steps")');
    await closePage(page, 'stuck wording');
  }

  // --- hints: a dismissed step survives an Undo that only takes back its own cells, and asking again is free
  {
    const page = await newPage('desktop');
    const p = BY['t-cup'], W = p.w;
    await openP(page, p.id);
    await setSetting(page, 'autocross', false);
    await setCells(page, blank(p));
    await page.keyboard.press('h'); await settle(page, 30);
    let s = await state(page);
    const h1 = s.hints, tgt = await page.evaluate(() => window.EdokuDebug.getState().hint);
    const { rows, cols } = Core.puzzleClues(p.art), exp = Core.nextStep(rows, cols, gridOf(s.cells, W, p.h));
    await page.locator('[data-act="hint-dismiss"]').click();
    const cell = exp.cellsRC[0], ch = cell.v === 1 ? '#' : 'x';
    await setCells(page, put(blank(p), W, [[cell.r, cell.c, ch]])); // the player places one of its cells
    await page.keyboard.press('Control+z');                          // …and takes it back
    s = await state(page);
    check(!!s.hint && s.hint.text === tgt.text, 'Undo of the player\'s own placement keeps the dismissed step (it is still true)');
    await page.keyboard.press('h'); await settle(page, 30);
    s = await state(page);
    check(s.hints === h1 && (await textOf(page, '#hb-text')) === exp.text, `asking again for that step is free (hints ${h1} → ${s.hints})`);
    // Redo with the card open: the card stays only while it is still exactly the next step
    await page.keyboard.press('Control+Shift+z'); await settle(page, 20);
    s = await state(page);
    const now2 = Core.nextStep(rows, cols, gridOf(s.cells, W, p.h));
    const vis = await page.locator('#hintbar').isVisible();
    check(!vis || (now2 && (await textOf(page, '#hb-text')) === now2.text), 'after Redo an open card still equals EdokuCore.nextStep for the board (or is closed)');
    // Apply never places a stale step
    await closePage(page, 'hint survival');
  }

  // --- gallery: a crosses-only board reads "Started"; the Continue chip shows it too
  {
    const page = await newPage('desktop');
    await openP(page, 't-cup');
    await setCells(page, 'x' + '.'.repeat(99));
    await page.keyboard.press('Escape'); await settle(page, 80);
    const card = await textOf(page, '.card[data-id="t-cup"] .c-state'), chip = await textOf(page, '#continue');
    check(card === 'Started' && /Cup \(test\)\s*started$/.test(chip), `a board with only crosses: card "${card}", chip "${chip}"`);
    await closePage(page, 'crosses only');
  }

  // --- clue numbers stay legible on big boards (itch embed and phone): ≥ 11 px, bold below 13 px
  for (const vp of ['itch', 'phone']) {
    const page = await newPage(vp);
    await openP(page, 't-paw');
    const s = await state(page);
    check(s.clueFont >= 11 && (s.clueFont >= 13 || s.clueWeight >= 700), `${vp}: 30×25 clue numbers ${s.clueFont}px at weight ${s.clueWeight} (cells ${s.cs}px)`);
    await closePage(page, `clue size ${vp}`);
  }

  // --- phones in landscape: the tools are a side rail, the hint card sits beside the board, nothing scrolls the page
  for (const scheme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, colorScheme: scheme });
    const page = await ctx.newPage(); page.errors = [];
    page.on('pageerror', e => page.errors.push('pageerror: ' + e.message));
    await page.addInitScript(inject, TEST_PACK);
    await page.goto(URL); await page.waitForFunction(() => window.EdokuDebug && document.querySelector('#gallery-list .card'));
    await openP(page, 't-boat');
    const g = await page.evaluate(() => { const r = e => document.querySelector(e).getBoundingClientRect(); return { bar: r('#bbar'), stage: r('#stage'), top: r('#screen-game .topbar') }; });
    check(g.bar.height > g.bar.width * 3 && g.bar.left >= g.stage.right - 1 && g.bar.top <= g.top.top + 1, `${scheme} landscape: the tools are a right-hand rail (${Math.round(g.bar.width)}×${Math.round(g.bar.height)})`);
    await page.locator('#bbar [data-act="hint"]').click(); await settle(page, 60);
    const h = await page.evaluate(() => { const r = e => document.querySelector(e).getBoundingClientRect(); return { card: r('#hintbar'), stage: r('#stage'), sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight }; });
    check(h.card.left >= h.stage.right - 1 && h.stage.height >= 300 && h.sw <= 844 && h.sh <= 390, `${scheme} landscape: the hint card sits beside the board (board area ${Math.round(h.stage.width)}×${Math.round(h.stage.height)}), no page scroll`);
    await shot(page, `landscape-hint-${scheme}`);
    await closePage(page, `landscape ${scheme}`);
  }

  // --- phone portrait: the safe-area strip under the bottom bar has the bar's colour; the copy fixes are in place
  {
    const page = await newPage('phone');
    await openP(page, 't-boat');
    const bg = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundImage);
    check(/linear-gradient/.test(bg), 'phone game: the root background paints the bottom safe-area strip in the bar colour', bg.slice(0, 80));
    const copy = await page.evaluate(() => ({
      help: Array.from(document.querySelectorAll('#sheet-help h4')).map(h => h.textContent),
      auto: document.querySelector('[data-set="autocross"]').closest('label').textContent.trim(),
      chips: document.querySelector('#rp-techs .tlabel').textContent,
    }));
    check(copy.help.includes('Whole line') && copy.help.includes('Out of reach') && copy.help.includes('Anchored overlap') && !copy.help.includes('One big clue'),
      'help: technique headings match the Walkthrough chips (Whole line, Out of reach, Anchored overlap)', copy.help);
    check(/^Auto-cross\s*Crosses both ends of a block once it is as long as the biggest number in its line, and the rest of a line once the line matches its clue\.$/.test(copy.auto), `Auto-cross reads as a name plus a description ("${copy.auto}")`);
    check(!/tap/.test(copy.chips), `the technique list says "jump to one", not "tap" ("${copy.chips}")`);
    await closePage(page, 'phone strip + copy');
  }
}

module.exports = { sectionInput, sectionTouch, sectionKeys, sectionUndo };

// =====================================================================================================
async function main() {
  const want = process.argv.slice(2);
  const all = { input: sectionInput, touch: sectionTouch, keys: sectionKeys, undo: sectionUndo, clues: sectionClues, timer: sectionTimer, win: sectionWin, hints: sectionHints, solver: sectionSolver, persist: sectionPersist, embed: sectionEmbed, perf: sectionPerf, text: sectionText, extras: sectionExtras, review: sectionReview };
  Object.assign(all, global.__qaMore || {});
  browser = await launch();
  try {
    for (const [name, fn] of Object.entries(all)) {
      if (want.length && !want.includes(name)) continue;
      try { await fn(); } catch (e) { check(false, `${name}: section crashed`, e.stack.split('\n').slice(0, 4).join(' | ')); }
    }
  } finally { await browser.close(); }
  console.log(`\n${passes} passed, ${failures} failed.`);
  if (failed.length) console.log('Failed:\n - ' + failed.join('\n - '));
  process.exit(failures ? 1 : 0);
}
if (require.main === module) main();
