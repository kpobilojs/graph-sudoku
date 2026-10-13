#!/usr/bin/env node
// End-to-end test of the built game (docs/index.html) in headless Chrome.
//   node tests/e2e.test.js            (build first: python3 tools/build.py [--allow-rejected])
// Runs desktop 1366×900, itch embed 960×640 and phone 390×844 (touch) in light and dark colour schemes:
// the gallery and its packs, real mouse / touch play to the win, undo/redo, persistence, the hint card against
// EdokuCore.nextStep, the Walkthrough (step, jump, scrub, autoplay, end), the Solver with the 30×25 "paw"
// reference clues, page-scroll and console checks; then contract and robustness extras.
// The test fixtures in tests/fixtures/ are injected as an extra "Test" pack (they are never shipped):
// whatever the build contains, the test always has a 5×5, two 10×10 and the 30×25 reference board.
// Screenshots go to test-output/ (gitignored). Exit code 1 when any check fails.
'use strict';
const fs = require('fs');
const path = require('path');
const { launch } = require('./browser');
const Core = require('../src/core.js');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'test-output');
const URL = 'file://' + path.join(ROOT, 'docs', 'index.html');
fs.mkdirSync(OUT, { recursive: true });

// ---------- fixtures → an injected test pack ----------
function fixture(id) {
  const p = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', id + '.json'), 'utf8'));
  const { rows, cols, W, H } = Core.puzzleClues(p.art);
  const res = Core.solveHuman(rows, cols);
  return { id: p.id, title: p.title || p.id, w: W, h: H, palette: p.palette, art: p.art,
    difficulty: Core.difficulty(res, W, H) || 1, steps: res.steps.length };
}
const FIX = ['t-heart', 't-cup', 't-boat', 't-paw'].map(fixture);
const BY = Object.fromEntries(FIX.map(p => [p.id, p]));
const TEST_PACK = { id: 'test', title: 'Test pack', subtitle: 'fixtures for automated tests', free: true, puzzles: FIX };

// the "paw" reference clues (30 columns × 25 rows), typed into the Solver exactly as given (slash-separated)
const PAW_ROWS = '5 2 2 5/4 4 4 2 4/3 6 4 4 3/2 6 4 4 2 2/1 4 2 2 4 1/1 2 4 1/1 8 2 1/1 14 2 1/1 16 2 1/1 19 1 1/1 19 1/1 20 1/1 21 1/1 21 1/1 21 1/1 21 1/1 7 11 1/1 5 12 1/1 12 1/1 15 1/2 15 1/2 14 2/3 14 3/4 13 4/5 13 5';
const PAW_COLS = '25/4 5/3 3/2 2/1 1/2 7/4 9/6 11/6 11/4 11 4/2 12 6/12 6/3 11 7/5 10 8/5 19/3 19/19/2 19/4 18/4 18/2 18/2 17/4 16/4 12/2 7/1 3 4 1/2 2 2/3 3/4 4/25';

// the human solve of a puzzle, and the board (as a '#x.' string) after the first k steps
function humanOf(p) { const { rows, cols } = Core.puzzleClues(p.art); return { rows, cols, res: Core.solveHuman(rows, cols) }; }
function cellsAfter(res, k, W, H) {
  const g = new Array(W * H).fill('.');
  for (const st of res.steps.slice(0, k)) for (const { r, c, v } of st.cellsRC) g[r * W + c] = v === 1 ? '#' : 'x';
  return g.join('');
}
function gridOf(cells, W, H) {
  const out = [];
  for (let r = 0; r < H; r++) out.push(Array.from(cells.slice(r * W, r * W + W), ch => (ch === '#' ? 1 : ch === 'x' ? 0 : -1)));
  return out;
}
const textOf = async (page, sel) => ((await page.locator(sel).textContent()) || '').trim();

function inject(pack) {
  let data;
  Object.defineProperty(window, 'EDOKU_DATA', {
    configurable: true,
    get() { return data; },
    set(v) { data = v; try { if (v && Array.isArray(v.categories)) v.categories.push(pack); } catch (e) { /* ignore */ } },
  });
}

// ---------- tiny test harness ----------
let failures = 0, passes = 0;
function check(cond, msg) {
  if (cond) { passes++; console.log('  ok   ' + msg); }
  else { failures++; console.log('  FAIL ' + msg); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// row runs of the solution: [{r, c0, c1}]
function runs(p) {
  const out = [];
  p.art.forEach((row, r) => {
    let c0 = -1;
    for (let c = 0; c <= row.length; c++) {
      const on = c < row.length && row[c] !== '.';
      if (on && c0 < 0) c0 = c;
      if (!on && c0 >= 0) { out.push({ r, c0, c1: c - 1 }); c0 = -1; }
    }
  });
  return out;
}
const solutionStr = p => p.art.join('').replace(/[^.]/g, '#');
const filledOnly = s => s.replace(/x/g, '.');

async function state(page) { return page.evaluate(() => window.EdokuDebug.getState()); }
async function center(page, r, c) { return page.evaluate(([r, c]) => window.EdokuDebug.cellCenter(r, c), [r, c]); }
async function settle(page, ms) { await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); if (ms) await sleep(ms); }
// the page itself never scrolls (no horizontal scroll anywhere, no vertical page scroll); the visible screen
// never scrolls sideways, and the game and Walkthrough screens never scroll at all (the board pans inside)
async function noHScroll(page) {
  return page.evaluate(() => {
    const d = document.documentElement, s = document.scrollingElement;
    if (d.scrollWidth > innerWidth || s.scrollHeight > innerHeight + 1 || s.scrollTop !== 0) return false;
    const sc = document.querySelector('[data-screen]:not([hidden])');
    if (!sc) return false;
    if (sc.scrollWidth > sc.clientWidth + 1) return false;
    const fixed = sc.dataset.screen === 'game' || sc.dataset.screen === 'replay';
    return !fixed || sc.scrollHeight <= sc.clientHeight + 1;
  });
}
async function shot(page, name) { await page.screenshot({ path: path.join(OUT, name + '.png') }); }

async function openCard(page, id) {
  const card = page.locator(`.card[data-id="${id}"]`);
  await card.scrollIntoViewIfNeeded();
  await card.click();
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'game');
  await settle(page, 150);
}

// ---------- mouse play ----------
async function mouseStroke(page, r, c0, r1, c1, button) {
  const a = await center(page, r, c0);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down({ button: button || 'left' });
  const b = await page.evaluate(([r, c]) => window.EdokuDebug.cellCenter(r, c), [r1, c1]);
  if (r1 !== r || c1 !== c0) await page.mouse.move(b.x, b.y, { steps: 2 }); // few steps: fast drags must not skip cells
  await page.mouse.up({ button: button || 'left' });
}

async function playMouse(page, p, tag) {
  const W = p.w, rs = runs(p);
  // 1. a real drag (the first run of 3+ cells) + undo / redo
  const fi = Math.max(0, rs.findIndex(q => q.c1 - q.c0 >= 2));
  const f = rs[fi], all = [f, ...rs.filter((_, k) => k !== fi)];
  await mouseStroke(page, f.r, f.c0, f.r, f.c1);
  let s = await state(page);
  const seg = s.cells.slice(f.r * W + f.c0, f.r * W + f.c1 + 1);
  check(/^#+$/.test(seg), `${tag}: drag fills the whole segment (${seg})`);
  const undoBtn = page.locator('[data-act="undo"]:visible').first();
  await undoBtn.click();
  s = await state(page);
  check(s.cells.slice(f.r * W + f.c0, f.r * W + f.c1 + 1).indexOf('#') < 0 && s.redo === 1, `${tag}: undo removes the stroke`);
  await page.locator('[data-act="redo"]:visible').first().click();
  s = await state(page);
  check(/^#+$/.test(s.cells.slice(f.r * W + f.c0, f.r * W + f.c1 + 1)), `${tag}: redo restores the stroke`);
  // 2. right click = cross, toggle off again (on a cell that is blank now: auto-cross may have crossed others)
  const sol = p.art.join('');
  let emptyIdx = -1;
  for (let i = 0; i < sol.length && emptyIdx < 0; i++) if (sol[i] === '.' && s.cells[i] === '.') emptyIdx = i;
  const er = Math.floor(emptyIdx / W), ec = emptyIdx % W;
  const e = await center(page, er, ec);
  await page.mouse.click(e.x, e.y, { button: 'right' });
  s = await state(page);
  check(s.cells[emptyIdx] === 'x', `${tag}: right click makes a cross`);
  await page.mouse.click(e.x, e.y, { button: 'right' });
  s = await state(page);
  check(s.cells[emptyIdx] === '.', `${tag}: right click on a cross clears it (toggle)`);
  // a right-button drag along empty cells crosses them all (and the crosses stay for the rest of the game)
  let xr = -1, xc = -1;
  for (let r = 0; r < p.h && xr < 0; r++) for (let c = 0; c + 2 < W; c++) {
    const ok = [0, 1, 2].every(d => sol[r * W + c + d] === '.' && s.cells[r * W + c + d] === '.');
    if (ok) { xr = r; xc = c; break; }
  }
  if (xr >= 0) {
    await mouseStroke(page, xr, xc, xr, xc + 2, 'right');
    s = await state(page);
    check(s.cells.slice(xr * W + xc, xr * W + xc + 3) === 'xxx', `${tag}: a right-button drag crosses a stretch of cells`);
  }
  // 3. play half of the runs, then reload to test persistence
  const half = Math.ceil(all.length / 2);
  for (let k = 1; k < half; k++) { const q = all[k]; await mouseStroke(page, q.r, q.c0, q.r, q.c1); }
  s = await state(page);
  await sleep(700); // saves are debounced (500 ms)
  await page.reload();
  await page.waitForFunction(() => window.EdokuDebug && window.EdokuDebug.getState().screen === 'game');
  await settle(page, 200);
  const s2 = await state(page);
  check(s2.puzzleId === p.id && s2.cells === s.cells, `${tag}: progress survives a reload`);
  // 4. the rest of the runs → win
  for (let k = half; k < all.length; k++) { const q = all[k]; await mouseStroke(page, q.r, q.c0, q.r, q.c1); }
  s = await state(page);
  check(filledOnly(s.cells) === solutionStr(p), `${tag}: board matches the picture`);
  check(s.mode === 'won' && s.solved, `${tag}: win detected (mode ${s.mode})`);
  await page.waitForSelector('#wincard:not([hidden])');
  await sleep(1500);
  check(await page.locator('.stamp').isVisible(), `${tag}: hanko stamp shown`);
}

// ---------- touch play (CDP touch events → pointer events with pointerType "touch") ----------
async function touch(cdp, type, pts) {
  await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, i) => ({ x: p.x, y: p.y, id: p.id != null ? p.id : i, radiusX: 4, radiusY: 4, force: 1 })) });
}
async function touchDrag(page, cdp, r, c0, c1) {
  const a = await center(page, r, c0), b = await center(page, r, c1);
  await touch(cdp, 'touchStart', [a]);
  const n = 4;
  for (let k = 1; k <= n; k++) { await touch(cdp, 'touchMove', [{ x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n }]); }
  await touch(cdp, 'touchEnd', []);
}
async function touchTap(page, cdp, r, c) {
  const a = await center(page, r, c);
  await touch(cdp, 'touchStart', [a]); await sleep(40); await touch(cdp, 'touchEnd', []);
}
async function playTouch(page, cdp, p, tag) {
  const all = runs(p), W = p.w;
  // long-press = cross
  const emptyIdx = p.art.join('').indexOf('.');
  const lp = await center(page, Math.floor(emptyIdx / W), emptyIdx % W);
  await touch(cdp, 'touchStart', [lp]); await sleep(650); await touch(cdp, 'touchEnd', []);
  let s = await state(page);
  check(s.cells[emptyIdx] === 'x', `${tag}: long-press makes a cross`);
  // a second finger cancels the stroke the first finger started
  const before = s.cells;
  const r0 = await center(page, p.h - 1, 0), r3 = await center(page, p.h - 1, 3);
  await touch(cdp, 'touchStart', [{ x: r0.x, y: r0.y, id: 0 }]);
  for (let k = 1; k <= 3; k++) await touch(cdp, 'touchMove', [{ x: r0.x + (r3.x - r0.x) * k / 3, y: r0.y, id: 0 }]);
  const mid = (await state(page)).cells;
  await touch(cdp, 'touchStart', [{ x: r3.x, y: r3.y, id: 0 }, { x: r3.x, y: r3.y - 80, id: 1 }]);
  await touch(cdp, 'touchEnd', []);
  s = await state(page);
  check(mid !== before && s.cells === before && s.undo === 1, `${tag}: a second finger cancels the stroke in progress`);
  // two-finger pinch zooms and does not paint
  const cs0 = s.cs;
  const m = await center(page, Math.floor(p.h / 2), Math.floor(p.w / 2));
  await touch(cdp, 'touchStart', [{ x: m.x - 30, y: m.y, id: 0 }]);
  await touch(cdp, 'touchStart', [{ x: m.x - 30, y: m.y, id: 0 }, { x: m.x + 30, y: m.y, id: 1 }]);
  for (let k = 1; k <= 5; k++) await touch(cdp, 'touchMove', [{ x: m.x - 30 - k * 12, y: m.y, id: 0 }, { x: m.x + 30 + k * 12, y: m.y, id: 1 }]);
  await touch(cdp, 'touchEnd', []);
  await settle(page, 50);
  s = await state(page);
  check(s.cs > cs0 && s.cells === before, `${tag}: pinch zooms (${cs0} → ${s.cs}px) without painting`);
  // two fingers moving together pan the zoomed board
  const sl0 = await page.evaluate(() => document.getElementById('vp').scrollLeft);
  const q = { x: 195, y: 420 };
  await touch(cdp, 'touchStart', [{ x: q.x - 40, y: q.y, id: 0 }]);
  await touch(cdp, 'touchStart', [{ x: q.x - 40, y: q.y, id: 0 }, { x: q.x + 40, y: q.y, id: 1 }]);
  for (let k = 1; k <= 6; k++) await touch(cdp, 'touchMove', [{ x: q.x - 40 - k * 15, y: q.y, id: 0 }, { x: q.x + 40 - k * 15, y: q.y, id: 1 }]);
  await touch(cdp, 'touchEnd', []);
  await settle(page, 50);
  const sl1 = await page.evaluate(() => document.getElementById('vp').scrollLeft);
  s = await state(page);
  check(sl1 - sl0 > 60 && s.cells === before, `${tag}: two-finger drag pans the board (${Math.round(sl1 - sl0)}px) without painting`);
  await page.locator('[data-act="more"]').click();
  await page.locator('#sheet-more [data-act="fit"]').click();
  await settle(page, 50);
  // play: taps for single cells, drags for runs
  for (const q of all) {
    if (q.c0 === q.c1) await touchTap(page, cdp, q.r, q.c0);
    else await touchDrag(page, cdp, q.r, q.c0, q.c1);
  }
  s = await state(page);
  check(filledOnly(s.cells) === solutionStr(p), `${tag}: touch play fills the picture`);
  check(s.mode === 'won', `${tag}: win detected on touch (mode ${s.mode})`);
  await page.waitForSelector('#wincard:not([hidden])');
  await sleep(1500);
}

// ---------- keyboard ----------
async function keyboard(page, tag) {
  await page.locator('#vp').focus();
  await page.keyboard.press('ArrowRight'); // first arrow shows the cursor at (0,0)
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  let s = await state(page);
  check(s.cells[1] === '#', `${tag}: arrow + Space fills the cursor cell`);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.down('KeyX');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.up('KeyX');
  s = await state(page);
  check(s.cells[s.w + 1] === 'x' && s.cells[2 * s.w + 1] === 'x', `${tag}: holding X while moving crosses the path`);
  await page.keyboard.press('Control+z');
  s = await state(page);
  check(s.cells[s.w + 1] === '.' && s.cells[1] === '#', `${tag}: Ctrl+Z undoes the last key stroke only`);
  await page.keyboard.press('Control+Shift+z');
  s = await state(page);
  check(s.cells[s.w + 1] === 'x', `${tag}: Ctrl+Shift+Z redoes`);
  await page.keyboard.press('Digit2');
  s = await state(page);
  check(s.tool === 'cross', `${tag}: key 2 selects Cross`);
  await page.keyboard.press('Digit1');
}

// ---------- gallery: every free pack with all its puzzles, in order, each with a drawn thumbnail ----------
async function galleryPacks(page, tag) {
  const g = await page.evaluate(() => {
    const cats = ((window.EDOKU_DATA && window.EDOKU_DATA.categories) || []).filter(c => c.free !== false && c.puzzles && c.puzzles.length);
    const want = cats.map(c => c.title + ': ' + c.puzzles.map(p => p.id).join(','));
    const secs = Array.from(document.querySelectorAll('#gallery-list .cat'));
    const got = secs.map(s => s.querySelector('.cat-title').textContent + ': ' + Array.from(s.querySelectorAll('.card'), c => c.dataset.id).join(','));
    // drawn, square and backed at the displayed size (a fresh canvas is 300x150: a 150px thumb at dpr 2 once
    // kept that 150 height and showed a cropped picture)
    const blank = Array.from(document.querySelectorAll('.card canvas')).filter(cv =>
      !cv.width || cv.width !== cv.height || Math.abs(cv.width / Math.max(1, cv.clientWidth) - cv.height / Math.max(1, cv.clientHeight)) > 0.01).length;
    return { want, got, blank, cards: document.querySelectorAll('.card').length, stat: document.getElementById('stat-solved').textContent };
  });
  check(g.want.length >= 2 && JSON.stringify(g.want) === JSON.stringify(g.got),
    `${tag}: the gallery renders all ${g.want.length} packs with their puzzles in order (${g.got.map(s => s.split(':')[0]).join(', ')})`);
  check(g.blank === 0 && new RegExp(`^0 of ${g.cards} solved$`).test(g.stat), `${tag}: every card has a square, correctly sized thumbnail; stat "${g.stat}"`);
}

// ---------- hint: the card shows exactly EdokuCore.nextStep for the player's grid; Apply is one stroke ----------
async function hintCheck(page, p, tag) {
  const { rows, cols } = Core.puzzleClues(p.art);
  let s = await state(page);
  const hints0 = s.hints, undo0 = s.undo;
  const exp = Core.nextStep(rows, cols, gridOf(s.cells, p.w, p.h));
  await page.locator('[data-act="hint"]:visible').first().click();
  await settle(page, 80);
  s = await state(page);
  const card = { vis: await page.locator('#hintbar').isVisible(), tech: await textOf(page, '#hb-tech'), text: await textOf(page, '#hb-text') };
  check(card.vis && exp && card.text === exp.text && card.tech === exp.techName && s.hints === hints0 + 1,
    `${tag}: Hint shows the card of EdokuCore.nextStep ("${card.tech}": ${card.text.slice(0, 60)}…)`);
  await shot(page, `${tag}-hint`);
  await page.keyboard.press('h'); // asking again for the step that is still waiting costs nothing
  await settle(page, 30);
  check((await state(page)).hints === hints0 + 1, `${tag}: asking again for the same step uses no extra hint`);
  await page.locator('[data-act="hint-apply"]').click();
  s = await state(page);
  const placed = exp.cellsRC.every(({ r, c, v }) => s.cells[r * p.w + c] === (v === 1 ? '#' : 'x'));
  check(placed && !s.hint && s.undo === undo0 + 1 && await page.locator('#hintbar').isHidden(), `${tag}: Apply places the step's ${exp.cellsRC.length} cells as one stroke`);
  await page.locator('[data-act="undo"]:visible').first().click();
  s = await state(page);
  check(exp.cellsRC.every(({ r, c }) => s.cells[r * p.w + c] === '.'), `${tag}: one Undo takes the whole hint back`);
}

// ---------- Walkthrough of a solved puzzle, opened from the win card ----------
async function walkthrough(page, p, tag, opts) {
  const { res } = humanOf(p), M = res.steps.length, W = p.w, H = p.h;
  await page.locator('#wc-replay').click();
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay');
  await settle(page, 120);
  let r = (await state(page)).replay;
  check(r && r.k === 0 && r.steps === M && r.status === 'solved' && r.cells === '.'.repeat(W * H) && r.from === 'game',
    `${tag}: "How it's solved" opens the Walkthrough on an empty grid (${M} steps)`);
  check(await textOf(page, '#rp-count') === `Step 0 of ${M}`, `${tag}: the step panel reads "Step 0 of ${M}"`);
  check(await noHScroll(page), `${tag}: the Walkthrough does not scroll the page`);
  // one step forward: the first technique, its explanation, its cells
  await page.locator('.rp-ctl [data-act="rp-next"]').click();
  r = (await state(page)).replay;
  check(r.k === 1 && r.text === res.steps[0].text && await textOf(page, '#rp-tech') === res.steps[0].techName && r.cells === cellsAfter(res, 1, W, H),
    `${tag}: ▶ shows step 1 (${res.steps[0].techName}) with its cells`);
  if (opts.keys) {
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    r = (await state(page)).replay;
    check(r.k === 2 && r.cells === cellsAfter(res, 2, W, H), `${tag}: arrow keys step forward and back`);
  }
  // a technique chip jumps to the next step that uses it
  const k0 = r.k, techs = [...new Set(res.steps.map(s => s.tech))];
  const tech = techs.find(t => res.steps.findIndex((s, i) => i >= k0 + 1 && s.tech === t) >= 0) || techs[0];
  const want = res.steps.findIndex((s, i) => i >= k0 && s.tech === tech) + 1;
  await page.locator(`.rp-chip[data-tech="${tech}"]`).click();
  r = (await state(page)).replay;
  check(r.k === want && r.tech === tech && await page.locator(`.rp-chip[data-tech="${tech}"][aria-current="true"]`).count() === 1,
    `${tag}: the "${Core.TECH_BY_ID[tech].name}" chip jumps to its next step (${want})`);
  // the slider scrubs (a real click in its middle)
  await page.locator('#rp-scrub').click();
  r = (await state(page)).replay;
  check(Math.abs(r.k - M / 2) <= Math.max(2, M * 0.06) && r.cells === cellsAfter(res, r.k, W, H), `${tag}: the slider scrubs to step ${r.k} of ${M}`);
  await settle(page, 450);
  await shot(page, `${tag}-walkthrough`);
  // autoplay at 4×
  await page.locator('.rp-speed label', { hasText: '4×' }).click();
  const kp = r.k;
  await page.locator('#rp-play').click();
  await sleep(900);
  r = (await state(page)).replay;
  check(r.playing && r.speed === 4 && r.k >= kp + 3, `${tag}: autoplay at 4× moves on (${kp} → ${r.k})`);
  await page.locator('#rp-play').click();
  check(!(await state(page)).replay.playing, `${tag}: pause stops autoplay`);
  // the end
  await page.locator('.rp-ctl [data-act="rp-last"]').click();
  r = (await state(page)).replay;
  check(r.k === M && filledOnly(r.cells) === solutionStr(p) && r.cells.indexOf('.') < 0 && await page.locator('#rp-done').isVisible(),
    `${tag}: ⏭ shows the last step: the whole picture, every cell settled`);
  // back to the solved puzzle
  await page.locator('[data-act="replay-back"]').click();
  await settle(page, 100);
  const s = await state(page);
  check(s.screen === 'game' && s.puzzleId === p.id && s.mode === 'view' && await page.locator('#wincard').isVisible(), `${tag}: Back returns to the solved puzzle`);
}

// ---------- Solver: the prefilled example, live validation, then the paw reference clues ----------
async function solverCheck(page, tag, full) { // starts and ends on the gallery
  const link = page.locator('.g-foot [data-act="solver"]');
  await link.scrollIntoViewIfNeeded();
  await link.click();
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'solver');
  await settle(page, 100);
  const ex = await page.evaluate(() => {
    for (const c of window.EDOKU_DATA.categories) for (const p of c.puzzles) if (p.w === 10 && p.h === 10) return p;
    return null;
  });
  const exClues = Core.puzzleClues(ex.art), asText = cl => cl.map(c => (c.length ? c.join(' ') : '0')).join('\n');
  check(await page.inputValue('#sv-rows') === asText(exClues.rows) && await page.inputValue('#sv-cols') === asText(exClues.cols),
    `${tag}: the Solver opens prefilled with a shipped 10×10 (${ex.title})`);
  check(/^10×10 grid, \d+ filled cells\. Ready/.test(await textOf(page, '#sv-msg')) && await page.locator('#sv-run').isEnabled(), `${tag}: the example validates ("${await textOf(page, '#sv-msg')}")`);
  check(await noHScroll(page), `${tag}: the Solver has no horizontal/page scroll`);
  await shot(page, `${tag}-solver`);
  if (full) {
    // live validation: friendly errors, the button waits
    await page.fill('#sv-cols', '3\n6\n8\nnine\n10\n10\n9\n8\n6\n3');
    await sleep(300);
    check(/Column 4: "nine" isn't a number/.test(await textOf(page, '#sv-msg')) && await page.locator('#sv-run').isDisabled(), `${tag}: a word in the clues gets a friendly error`);
    await page.fill('#sv-cols', '3 9\n6\n8\n9\n10\n10\n9\n8\n6\n3');
    await sleep(300);
    const msg = await textOf(page, '#sv-msg');
    check(/Column 1 \(3 9\) needs 13 cells, but the grid is only 10 tall/.test(msg), `${tag}: a clue too long for the grid is explained`);
    await page.fill('#sv-cols', '3\n6\n8\n9\n10\n10\n9\n8\n6\n2');
    await sleep(300);
    check(/The rows fill \d+ cells but the columns fill \d+/.test(await textOf(page, '#sv-msg')), `${tag}: different row and column sums are explained`);
    await shot(page, `${tag}-solver-errors`);
  }
  // the paw reference clues
  await page.fill('#sv-rows', PAW_ROWS);
  await page.fill('#sv-cols', PAW_COLS);
  await sleep(300);
  check(/^30×25 grid/.test(await textOf(page, '#sv-msg')) && await textOf(page, '#sv-rows-n') === '25 rows' && await textOf(page, '#sv-cols-n') === '30 columns',
    `${tag}: the paw clues validate (30×25, slash-separated)`);
  await page.locator('#sv-run').click();
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay');
  await settle(page, 150);
  let r = (await state(page)).replay;
  const paw = BY['t-paw'];
  check(r.status === 'solved' && r.steps >= 160 && r.w === 30 && r.h === 25 && r.from === 'solver', `${tag}: "Walk me through it" solves the paw by logic: ${r.status} in ${r.steps} steps`);
  check(await noHScroll(page), `${tag}: the 30×25 Walkthrough does not scroll the page`);
  // smooth: scrubbing through every step, and the frame after it
  const perf = await page.evaluate(async () => {
    const sc = document.getElementById('rp-scrub'), n = +sc.max;
    const t0 = performance.now();
    for (let k = 1; k <= n; k++) { sc.value = String(k); sc.dispatchEvent(new Event('input', { bubbles: true })); }
    const per = (performance.now() - t0) / n;
    const f0 = performance.now();
    await new Promise(res => requestAnimationFrame(() => res()));
    return { per, frame: performance.now() - f0, n };
  });
  r = (await state(page)).replay;
  check(perf.per < 6 && r.k === perf.n && filledOnly(r.cells) === solutionStr(paw) && r.cells.indexOf('.') < 0,
    `${tag}: scrubbing all ${perf.n} steps is smooth (${perf.per.toFixed(2)} ms per step, next frame ${perf.frame.toFixed(1)} ms) and ends on the paw`);
  await shot(page, `${tag}-walkthrough-paw-end`);
  // autoplay restarts from the beginning when it is at the end
  await page.locator('.rp-speed label', { hasText: '4×' }).click();
  await page.locator('#rp-play').click();
  await sleep(1000);
  r = (await state(page)).replay;
  check(r.playing && r.k >= 3 && r.k <= 8, `${tag}: autoplay starts over from the beginning (now at step ${r.k})`);
  await page.locator('#rp-play').click();
  await page.evaluate(() => { const sc = document.getElementById('rp-scrub'); sc.value = '97'; sc.dispatchEvent(new Event('input', { bubbles: true })); });
  await settle(page, 450);
  await shot(page, `${tag}-walkthrough-paw`);
  await page.locator('[data-act="replay-back"]').click();
  await settle(page, 80);
  check((await state(page)).screen === 'solver' && await page.inputValue('#sv-rows') === PAW_ROWS, `${tag}: Back returns to the Solver with the clues kept`);
  await page.locator('#screen-solver [data-act="gallery"]').click();
  await settle(page, 80);
}

// ---------- the run counter (labels on hover / during strokes / at the keyboard cursor) and finished-block caps ----------
const put = (str, W, list) => { const a = str.split(''); for (const [r, c, ch] of list) a[r * W + c] = ch; return a.join(''); };
const span = (r0, c0, r1, c1, ch) => { const out = []; for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push([r, c, ch]); return out; };
async function setSetting(page, key, on) {
  await page.evaluate(([k, on]) => { const i = document.querySelector(`[data-set="${k}"]`); i.checked = on; i.dispatchEvent(new Event('change')); }, [key, on]);
}
async function labels(page) { return page.evaluate(() => window.EdokuDebug.counterLabels()); }
const lkey = ls => ls.map(l => `${l.axis}:${l.r},${l.c}=${l.n}`).sort().join(' ');
async function hoverCell(page, r, c) {
  const a = await center(page, r, c);
  await settle(page); // a reveal-scroll (if any) lands before the pointer arrives
  await page.mouse.move(a.x, a.y);
  await settle(page);
}
// how many pixels of a THEME colour the board canvas shows in the middle of a cell (where a label's digits go)
async function inkIn(page, r, c, token) {
  return page.evaluate(([r, c, token]) => {
    const cv = document.querySelector('#vp [data-board="cells"]'), b = cv.getBoundingClientRect(), k = cv.width / b.width;
    const p = window.EdokuDebug.cellCenter(r, c), h = Math.max(3, Math.round(window.EdokuDebug.getState().cs * k * 0.3));
    const d = cv.getContext('2d').getImageData(Math.round((p.x - b.left) * k) - h, Math.round((p.y - b.top) * k) - h, 2 * h, 2 * h).data;
    const t = document.createElement('canvas').getContext('2d');
    t.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
    const col = [1, 3, 5].map(i => parseInt(t.fillStyle.slice(i, i + 2), 16));
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - col[0]) + Math.abs(d[i + 1] - col[1]) + Math.abs(d[i + 2] - col[2]) < 30) n++;
    return n;
  }, [r, c, token]);
}
// a straight drag from cell to cell: the mouse (desktop) or one finger (phone)
async function dragLine(page, cdp, r0, c0, r1, c1) {
  if (!cdp) return mouseStroke(page, r0, c0, r1, c1);
  const a = await center(page, r0, c0), b = await center(page, r1, c1);
  await touch(cdp, 'touchStart', [a]);
  for (let k = 1; k <= 4; k++) await touch(cdp, 'touchMove', [{ x: a.x + (b.x - a.x) * k / 4, y: a.y + (b.y - a.y) * k / 4 }]);
  await touch(cdp, 'touchEnd', []);
}
async function counterAndCaps(page, ctx, v, tag) {
  const p = BY['t-boat'], W = p.w, blank = '.'.repeat(W * p.h), phone = v.name === 'phone';
  const cdp = phone ? await ctx.newCDPSession(page) : null;
  await openCard(page, p.id);
  await setSetting(page, 'autocross', false);
  // a known board: row 5 cols 1–6, column 4 rows 2–7 and column 1 rows 5–8 filled; a cross at (0,6)
  const board = put(blank, W, [...span(5, 1, 5, 6, '#'), ...span(2, 4, 7, 4, '#'), ...span(5, 1, 8, 1, '#'), [0, 6, 'x']]);
  await page.evaluate(s => window.EdokuDebug.setCells(s), board);
  await settle(page, 50);
  const expect = async (want, msg) => { const got = await labels(page); check(lkey(got) === lkey(want), `${tag}: ${msg} (${lkey(got) || 'none'})`); };
  // (A) hover: both runs through the cell, each labelled in its first cell (top / leftmost)
  await hoverCell(page, 5, 4);
  await expect([{ r: 2, c: 4, n: 6, axis: 'v' }, { r: 5, c: 1, n: 6, axis: 'h' }], 'hovering a filled cell labels its column run (6, top cell) and row run (6, leftmost cell)');
  const onFill = await inkIn(page, 2, 4, '--count-on-fill'), onFill2 = await inkIn(page, 5, 1, '--count-on-fill'), bare = await inkIn(page, 6, 4, '--count-on-fill');
  check(onFill > 3 && onFill2 > 3 && bare === 0, `${tag}: the dark-run numbers are drawn in --count-on-fill on their cells (${onFill}, ${onFill2} px; ${bare} on an unlabelled fill)`);
  await shot(page, `${tag}-counter-dark`);
  await hoverCell(page, 3, 2);
  await expect([{ r: 0, c: 2, n: 5, axis: 'v' }, { r: 3, c: 0, n: 4, axis: 'h' }], 'an empty cell labels its light runs');
  const onLight = await inkIn(page, 0, 2, '--count-ink'), bareL = await inkIn(page, 9, 9, '--count-ink');
  check(onLight > 3 && bareL === 0, `${tag}: the light-run numbers are drawn in --count-ink (${onLight} px; ${bareL} on an unlabelled cell)`);
  await hoverCell(page, 5, 1);
  await expect([{ r: 8, c: 1, n: 4, axis: 'v' }, { r: 5, c: 6, n: 6, axis: 'h' }], 'on the first cell of both runs, each number goes to its run\'s other end (never under the pointer)');
  await hoverCell(page, 2, 4);
  await expect([{ r: 7, c: 4, n: 6, axis: 'v' }], 'a run of one cell gets no label');
  await hoverCell(page, 1, 7);
  await expect([], 'an empty row and an empty column get no number (the run is the whole line)');
  await hoverCell(page, 3, 6);
  await expect([{ r: 0, c: 6, n: 5, axis: 'v' }, { r: 3, c: 5, n: 5, axis: 'h' }], 'a light column run is labelled on its top cell even when that cell holds a cross');
  const tips = await inkIn(page, 0, 6, '--count-ink');
  check(tips > 3, `${tag}: the number on a crossed cell is drawn (${tips} px)`);
  await shot(page, `${tag}-counter-light`);
  // a sheet clears the labels; so does switching the setting off
  await page.evaluate(() => document.querySelector('#screen-game [data-act="help"]').click());
  await settle(page);
  await expect([], 'opening a sheet clears the labels');
  await page.keyboard.press('Escape');
  await setSetting(page, 'counter', false);
  await hoverCell(page, 5, 4);
  await expect([], 'with "Cell counter" off there are no labels');
  await setSetting(page, 'counter', true);
  await hoverCell(page, 5, 4);
  if (!phone) {
    // a drag: both runs until the stroke locks to an axis, then only the run along it; back to both on release
    const a = await center(page, 4, 5), b = await center(page, 4, 6);
    await page.mouse.move(a.x, a.y); await page.mouse.down();
    await expect([{ r: 5, c: 5, n: 2, axis: 'v' }, { r: 4, c: 4, n: 2, axis: 'h' }], 'mouse down: both runs of the painted cell');
    await page.mouse.move(b.x, b.y, { steps: 2 });
    await expect([{ r: 4, c: 4, n: 3, axis: 'h' }], 'dragging along the row: only the row run, through the current cell');
    await shot(page, `${tag}-counter-drag`);
    await page.mouse.up();
    await expect([{ r: 5, c: 6, n: 2, axis: 'v' }, { r: 4, c: 4, n: 3, axis: 'h' }], 'after the drag the hovered cell shows both runs again');
    await page.keyboard.press('Control+z');
    await expect([{ r: 0, c: 6, n: 5, axis: 'v' }, { r: 4, c: 5, n: 5, axis: 'h' }], 'Undo under the pointer: the labels follow the board');
    // pointer off the board: no labels
    const t = await page.locator('#g-title').boundingBox();
    await page.mouse.move(t.x + 5, t.y + 5);
    await settle(page);
    await expect([], 'moving the pointer off the board clears the labels');
    // the keyboard cursor gets the labels while the board has focus
    await page.locator('#vp').focus();
    await page.keyboard.press('ArrowRight'); // shows the cursor (at the last stroke cell, 4,6)
    for (let k = 0; k < 4; k++) await page.keyboard.press('ArrowUp');
    await expect([{ r: 4, c: 6, n: 5, axis: 'v' }], 'the keyboard cursor on the top of a run: its number goes to the run\'s other end; the empty row gets none');
    for (let k = 0; k < 3; k++) await page.keyboard.press('ArrowDown');
    await expect([{ r: 0, c: 6, n: 5, axis: 'v' }, { r: 3, c: 5, n: 5, axis: 'h' }], 'the keyboard cursor labels both its runs');
    await page.evaluate(() => document.activeElement.blur());
    await expect([], 'the cursor\'s labels go when the board loses focus');
  } else {
    // touch: nothing while the finger only rests; the run along the stroke while it paints; nothing after the lift
    const a = await center(page, 4, 5), b = await center(page, 4, 6);
    await touch(cdp, 'touchStart', [a]);
    await expect([], 'touch: a resting finger shows no labels');
    for (let k = 1; k <= 3; k++) await touch(cdp, 'touchMove', [{ x: a.x + (b.x - a.x) * k / 3, y: a.y }]);
    await expect([{ r: 4, c: 4, n: 3, axis: 'h' }], 'touch: painting along the row shows only the row run');
    await shot(page, `${tag}-counter-drag`);
    await touch(cdp, 'touchEnd', []);
    await expect([], 'touch: the labels go when the finger lifts');
    await page.locator('[data-act="undo"]:visible').first().click();
    // painting up a column: the finger sits on the run's top cell, so the number goes to the far (bottom) end
    const u = await center(page, 6, 7), w = await center(page, 3, 7);
    await touch(cdp, 'touchStart', [u]);
    for (let k = 1; k <= 3; k++) await touch(cdp, 'touchMove', [{ x: u.x, y: u.y + (w.y - u.y) * k / 3 }]);
    await settle(page);
    await expect([{ r: 6, c: 7, n: 4, axis: 'v' }], 'touch: painting up a column puts the number at the run\'s far end, not under the finger');
    await touch(cdp, 'touchEnd', []);
    await page.locator('[data-act="undo"]:visible').first().click();
  }
  // (B) finished blocks get crosses at their open ends (auto-cross on)
  await setSetting(page, 'autocross', true);
  await page.evaluate(s => window.EdokuDebug.setCells(s), blank);
  let s = await state(page);
  const u0 = s.undo;
  await dragLine(page, cdp, 5, 4, 5, 8); // row 5 is "3 5": the 5
  s = await state(page);
  let want = put(blank, W, [...span(5, 4, 5, 8, '#'), [5, 3, 'x'], [5, 9, 'x']]);
  check(s.cells === want && s.undo === u0 + 1, `${tag}: a run as long as the row's biggest number (5 of "3 5") gets crosses at both ends, nothing else (row 5: ${s.cells.slice(50, 60)})`);
  const st = await page.evaluate(() => window.EdokuDebug.clueStatus('row', 5));
  check(st && st.done.join() === 'false,true' && !st.error, `${tag}: the capped block's number fades in the row clue (${st && st.done})`);
  await page.locator('[data-act="undo"]:visible').first().click();
  s = await state(page);
  check(s.cells === blank && s.undo === u0, `${tag}: one Undo takes back the run and its end crosses`);
  await dragLine(page, cdp, 1, 5, 5, 5); // column 5 is "5 2": the 5, downwards
  s = await state(page);
  want = put(blank, W, [...span(1, 5, 5, 5, '#'), [0, 5, 'x'], [6, 5, 'x']]);
  const cst = await page.evaluate(() => window.EdokuDebug.clueStatus('col', 5));
  check(s.cells === want && cst && cst.done.join() === 'true,false', `${tag}: a column run of 5 in "5 2" is closed above and below, and its 5 fades`);
  await page.locator('[data-act="undo"]:visible').first().click();
  await dragLine(page, cdp, 3, 6, 5, 6); // column 6 is "3 2": its 3 in mid-column, with nothing decided around it
  s = await state(page);
  want = put(blank, W, [...span(3, 6, 5, 6, '#'), [2, 6, 'x'], [6, 6, 'x']]);
  const mst = await page.evaluate(() => window.EdokuDebug.clueStatus('col', 6));
  check(s.cells === want && mst && mst.done.join() === 'true,false', `${tag}: a 3 capped in mid-column ("3 2") is closed above and below, and its 3 fades (${mst && mst.done})`);
  await page.locator('[data-act="undo"]:visible').first().click();
  // a mis-tap corrected by tapping it again: its crosses go with it (row 9 is "1 1 1 1 1": a lone fill is a block)
  await dragLine(page, cdp, 9, 4, 9, 4);
  s = await state(page);
  const tapped = s.cells.slice(90, 100), u1 = s.undo;
  await dragLine(page, cdp, 9, 4, 9, 4);
  s = await state(page);
  check(tapped === '...x#x....' && s.cells === blank && s.undo === u1 + 1, `${tag}: tapping a lone fill again takes back the crosses Auto-cross put around it (${tapped} → ${s.cells.slice(90, 100)})`);
  await dragLine(page, cdp, 5, 0, 5, 2); // the 3 of "3 5": it could still be the start of the 5 → no row caps
  s = await state(page);
  want = put(blank, W, [...span(5, 0, 5, 2, '#'), [4, 0, 'x'], [6, 0, 'x']]); // column 0 is "1 1 1": that single cell is a whole block
  check(s.cells === want && s.cells[5 * W + 3] === '.', `${tag}: a run shorter than the biggest number (3 of "3 5") gets no crosses; column "1 1 1" closes its block (${s.cells.slice(40, 70)})`);
  await page.locator('[data-act="undo"]:visible').first().click();
  await setSetting(page, 'autocross', false);
  await dragLine(page, cdp, 5, 4, 5, 8);
  s = await state(page);
  check(s.cells === put(blank, W, span(5, 4, 5, 8, '#')), `${tag}: with Auto-cross off a finished block gets no crosses`);
  // leave the puzzle as found: empty, settings on
  await setSetting(page, 'autocross', true);
  await page.evaluate(s => window.EdokuDebug.setCells(s), blank);
  await page.mouse.move(1, 1);
  await page.locator('#screen-game .topbar [data-act="gallery"]').click();
  await settle(page, 150);
  if (cdp) await cdp.detach();
}

// ---------- runs ----------
const VIEWS = [
  { name: 'desktop', viewport: { width: 1366, height: 900 } },
  { name: 'itch', viewport: { width: 960, height: 640 } },
  { name: 'phone', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 },
];

async function run(browser, v, scheme) {
  const tag = `${v.name}-${scheme}`;
  console.log(`\n== ${tag}`);
  const ctx = await browser.newContext({ viewport: v.viewport, colorScheme: scheme, hasTouch: !!v.hasTouch, isMobile: !!v.isMobile, deviceScaleFactor: v.deviceScaleFactor || 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.addInitScript(inject, TEST_PACK);
  await page.goto(URL);
  await page.waitForFunction(() => window.EdokuDebug && document.fonts && document.fonts.status === 'loaded');
  await settle(page, 300);

  check(await page.locator('#screen-gallery').isVisible(), `${tag}: opens on the gallery`);
  check(await noHScroll(page), `${tag}: gallery has no horizontal/page scroll`);
  await galleryPacks(page, tag);
  await shot(page, `${tag}-gallery`);
  await counterAndCaps(page, ctx, v, tag);

  const ten = v.name === 'itch' ? 't-boat' : 't-cup';
  await openCard(page, ten);
  check(await noHScroll(page), `${tag}: game screen does not scroll the page`);
  await shot(page, `${tag}-game-10x10`);

  if (scheme === 'light') {
    if (v.name === 'phone') {
      const cdp = await ctx.newCDPSession(page);
      await playTouch(page, cdp, BY[ten], tag);
    } else {
      await playMouse(page, BY[ten], tag);
    }
    await shot(page, `${tag}-win-10x10`);
    check(await noHScroll(page), `${tag}: win screen does not scroll the page`);
    await walkthrough(page, BY[ten], tag, { keys: v.name !== 'phone' });
    // back to the gallery: the card shows solved
    await page.locator('#wincard [data-act="gallery"]').click();
    await settle(page, 200);
    const st = await page.locator(`.card[data-id="${ten}"] .c-state`).textContent();
    check(/^Solved/.test(st), `${tag}: gallery card shows "${st}"`);
    // reopen the solved puzzle → picture + "Solve again"
    await openCard(page, ten);
    check(await page.locator('#wc-restart').isVisible(), `${tag}: re-opened solved puzzle offers "Solve again"`);
    await page.locator('#wc-restart [data-act="restart"]').click();
    check(await page.locator('#wc-restart .confirm').isVisible(), `${tag}: "Solve again" asks inline`);
    await page.locator('#wc-restart .confirm .btn.danger').click();
    await settle(page, 100);
    let s = await state(page);
    check(s.mode === 'play' && s.cells.indexOf('#') < 0, `${tag}: "Solve again" resets the board`);
    if (v.name !== 'phone') await keyboard(page, tag);
    // inline reset confirmation
    const resetBtn = v.name === 'phone' ? null : page.locator('#tools [data-act="reset"]');
    if (resetBtn) {
      await resetBtn.click();
      check(await page.locator('#tools .confirm').isVisible(), `${tag}: Reset asks "Reset this puzzle?" inline`);
      await shot(page, `${tag}-reset-confirm`);
      await page.locator('#tools .confirm .btn.danger').click();
      s = await state(page);
      check(s.cells.indexOf('#') < 0 && s.cells.indexOf('x') < 0, `${tag}: Reset clears the board`);
    }
    // hint: the card of EdokuCore.nextStep, Apply, Undo
    await hintCheck(page, BY[ten], tag);
  } else {
    // dark: solve through the debug hook, look at the reveal and at the Walkthrough
    await page.evaluate(() => window.EdokuDebug.solveCurrent());
    await page.waitForSelector('#wincard:not([hidden])');
    await sleep(1600);
    await shot(page, `${tag}-win-10x10`);
    await walkthrough(page, BY[ten], tag, { keys: false });
  }

  // the 30×25 reference board: layout, sticky clues, smooth drags, debug solve
  await page.evaluate(() => window.EdokuDebug.openPuzzle('t-paw'));
  await settle(page, 200);
  check(await noHScroll(page), `${tag}: 30×25 board does not scroll the page`);
  await shot(page, `${tag}-game-30x25`);
  const s0 = await state(page);
  check(s0.cs >= 14, `${tag}: 30×25 auto-fit cell size ${s0.cs}px (min 14)`);
  if (v.name !== 'phone' && scheme === 'light') {
    // a fast diagonal-ish drag across the board: locked to the row, no skipped cells
    const a = await center(page, 9, 2), b = await center(page, 11, 27);
    const t0 = Date.now();
    await page.mouse.move(a.x, a.y); await page.mouse.down();
    for (let k = 1; k <= 60; k++) await page.mouse.move(a.x + (b.x - a.x) * k / 60, a.y + (b.y - a.y) * k / 60);
    await page.mouse.up();
    const ms = Date.now() - t0;
    const s1 = await state(page);
    const row = s1.cells.slice(9 * 30, 10 * 30);
    check(/^..#{26}..$/.test(row) && s1.cells.replace(/[.x]/g, '').length === 26, `${tag}: drag stays in its row and fills 26 cells (${ms} ms for 60 moves)`);
    await page.locator('[data-act="undo"]:visible').first().click();
    // scrolled board keeps the clue strips in view (sticky)
    await page.locator('[data-act="zoom-in"]:visible').first().click();
    await page.locator('[data-act="zoom-in"]:visible').first().click();
    await page.locator('[data-act="zoom-in"]:visible').first().click();
    await page.evaluate(() => { const vp = document.getElementById('vp'); vp.scrollTop = vp.scrollHeight; vp.scrollLeft = vp.scrollWidth; });
    await settle(page, 100);
    const sticky = await page.evaluate(() => {
      const vp = document.getElementById('vp').getBoundingClientRect();
      const cols = document.querySelector('.bc-cols').getBoundingClientRect(), rows = document.querySelector('.bc-rows').getBoundingClientRect();
      return Math.abs(cols.top - vp.top) < 2 && Math.abs(rows.left - vp.left) < 2;
    });
    check(sticky, `${tag}: clue strips stick to the viewport edges when the board scrolls`);
    await shot(page, `${tag}-game-30x25-scrolled`);
    await page.locator('[data-act="fit"]:visible').first().click();
    await settle(page, 50);
    // performance: 400 synthetic pointer moves over the 30×25 board (handler time, then one repaint)
    const perf = await page.evaluate(async () => {
      const vp = document.getElementById('vp');
      const A = window.EdokuDebug.cellCenter(3, 1), B = window.EdokuDebug.cellCenter(3, 28), C = window.EdokuDebug.cellCenter(20, 5);
      const ev = (type, x, y, buttons) => vp.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse', button: 0, buttons, clientX: x, clientY: y }));
      let t0 = performance.now();
      for (let k = 0; k < 200; k++) ev('pointermove', A.x + (C.x - A.x) * k / 199, A.y + (C.y - A.y) * k / 199, 0); // hover sweep
      const hover = (performance.now() - t0) / 200;
      ev('pointerdown', A.x, A.y, 1);
      t0 = performance.now();
      for (let k = 0; k < 200; k++) ev('pointermove', A.x + (B.x - A.x) * (k % 50) / 49, A.y, 1); // paint back and forth
      const paint = (performance.now() - t0) / 200;
      ev('pointerup', B.x, B.y, 0);
      const f0 = performance.now();
      await new Promise(r => requestAnimationFrame(() => r()));
      return { hover, paint, frame: performance.now() - f0 };
    });
    check(perf.hover < 4 && perf.paint < 4, `${tag}: 30×25 pointer moves are cheap (hover ${perf.hover.toFixed(2)} ms, paint ${perf.paint.toFixed(2)} ms per move, next frame ${perf.frame.toFixed(1)} ms)`);
    await page.locator('[data-act="undo"]:visible').first().click();
  }
  if (v.name === 'phone' && scheme === 'light') {
    // the "More" sheet and the help sheet
    await page.locator('[data-act="more"]').click();
    await settle(page, 250);
    await shot(page, `${tag}-more-sheet`);
    await page.locator('#sheet-more [data-act="help"]').click();
    await settle(page, 250);
    await shot(page, `${tag}-help-sheet`);
    await page.keyboard.press('Escape');
  }
  if (v.name === 'desktop' && scheme === 'dark') {
    await page.locator('#tools [data-act="settings"]').click();
    await settle(page, 250);
    await shot(page, `${tag}-settings-sheet`);
    await page.keyboard.press('Escape');
  }
  const s30 = await state(page); // a short run under the pointer, so it has a number to clear
  await page.evaluate(s => window.EdokuDebug.setCells(s), put(s30.cells, s30.w, span(12, 10, 12, 14, '#')));
  await hoverCell(page, 12, 12);
  const before = await labels(page);
  const solved = await page.evaluate(() => window.EdokuDebug.solveCurrent());
  check(solved, `${tag}: EdokuDebug.solveCurrent() wins the 30×25`);
  check(before.length > 0 && (await labels(page)).length === 0, `${tag}: the win clears the run counter's labels (${before.length} before)`);
  await sleep(250);
  await shot(page, `${tag}-win-30x25-sweep`);
  await sleep(1400);
  await shot(page, `${tag}-win-30x25`);
  check(await noHScroll(page), `${tag}: 30×25 win screen does not scroll the page`);

  // gallery after play
  await page.locator('#wincard [data-act="gallery"]').click();
  await settle(page, 300);
  await page.evaluate(() => { const g = document.getElementById('screen-gallery'); g.scrollTop = g.scrollHeight; });
  await settle(page, 150);
  await shot(page, `${tag}-gallery-after`);
  check(await noHScroll(page), `${tag}: gallery after play has no horizontal scroll`);

  await solverCheck(page, tag, scheme === 'light');

  const real = errors.filter(e => !/fonts\.(googleapis|gstatic)\.com/.test(e));
  check(real.length === 0, `${tag}: no console errors` + (real.length ? ' — ' + real.join(' | ') : ''));
  await ctx.close();
}

// ---------- page contract & robustness (desktop, light) ----------
async function newPage(browser, opts, pack) {
  const ctx = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 800 } }, opts || {}));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/fonts\.(googleapis|gstatic)\.com/.test(m.text())) errors.push('console: ' + m.text()); });
  if (pack !== false) await page.addInitScript(inject, pack || TEST_PACK);
  return { ctx, page, errors };
}
async function extras(browser) {
  console.log('\n== extras');
  // Check toast, Esc, next-puzzle flow, continue chip
  {
    const { ctx, page, errors } = await newPage(browser);
    await page.goto(URL);
    await page.waitForFunction(() => window.EdokuDebug);
    await openCard(page, 't-cup');
    const wrong = BY['t-cup'].art.join('').indexOf('.');
    const a = await center(page, Math.floor(wrong / 10), wrong % 10);
    await page.mouse.click(a.x, a.y);
    await page.locator('#tools [data-act="check"]').click();
    check((await page.locator('#toast').textContent()) === '1 mistake', 'Check toasts "1 mistake"');
    await page.locator('[data-act="undo"]:visible').first().click();
    await page.locator('#tools [data-act="check"]').click();
    check((await page.locator('#toast').textContent()) === 'No mistakes so far', 'Check toasts "No mistakes so far"');
    await page.keyboard.press('h');
    await settle(page, 50);
    check(!!(await state(page)).hint, 'H asks for a hint');
    await page.keyboard.press('Escape');
    check(await page.locator('#hintbar').isHidden() && (await state(page)).screen === 'game', 'Esc closes the hint card first (like "I\'ll do it")');
    await page.locator('#tools [data-act="help"]').click();
    check((await state(page)).sheet === 'sheet-help', 'How to play opens the help sheet');
    await page.keyboard.press('Escape');
    check((await state(page)).sheet === null && (await state(page)).screen === 'game', 'Esc closes the sheet');
    const c = await center(page, 4, 0);
    await page.mouse.click(c.x, c.y);
    await sleep(650);
    await page.keyboard.press('Escape');
    check((await state(page)).screen === 'gallery', 'Esc in the game goes back to the gallery');
    check(await page.locator('#continue').isVisible() && /Cup/.test(await page.locator('#continue').textContent()), 'gallery offers "Continue: Cup (test)"');
    const hash = await page.evaluate(() => location.hash);
    check(hash === '', 'gallery clears the hash');
    await page.locator('#continue').click();
    await page.evaluate(() => window.EdokuDebug.solveCurrent());
    await page.waitForSelector('#wincard:not([hidden])');
    check(/^#[A-Za-z0-9._~-]+$/.test(await page.evaluate(() => location.hash)), 'hash carries a bare token only');
    await page.locator('#wc-next').click();
    await settle(page, 100);
    const s = await state(page);
    check(s.puzzleId === 't-boat' && s.mode === 'play', `"Next puzzle" opens the next unsolved one (${s.puzzleId})`);
    check(errors.length === 0, 'extras: no console errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  }
  // hints: wrong cells flash first (a hint is used, nothing is fixed, no card)
  {
    const { ctx, page, errors } = await newPage(browser);
    await page.goto(URL + '#t-cup');
    await page.waitForFunction(() => window.EdokuDebug && window.EdokuDebug.getState().screen === 'game');
    await settle(page, 100);
    const sol = BY['t-cup'].art.join('');
    const wrong = sol.indexOf('.'), a = await center(page, Math.floor(wrong / 10), wrong % 10);
    await page.mouse.click(a.x, a.y);
    await page.locator('#tools [data-act="hint"]').click();
    await settle(page, 60);
    let s = await state(page);
    check(s.hints === 1 && !s.hint && await page.locator('#hintbar').isHidden() && (await textOf(page, '#toast')) === "This cell doesn't fit the clues" && s.cells[wrong] === '#',
      'Hint with a wrong cell: it flashes, "This cell doesn\'t fit the clues", nothing is fixed');
    await shot(page, 'extras-hint-wrong-cell');
    await page.locator('#tools [data-act="check"]').click();
    check((await textOf(page, '#toast')) === '1 mistake', 'Check counts the wrong cell without showing it');
    await page.locator('[data-act="undo"]:visible').first().click();
    await page.locator('#tools [data-act="hint"]').click();
    s = await state(page);
    check(s.hints === 2 && !!s.hint, 'after fixing it, the next hint is a logical step');
    await page.locator('[data-act="hint-dismiss"]').click();
    s = await state(page);
    check(await page.locator('#hintbar').isHidden() && !!s.hint && s.hints === 2, '"I\'ll do it" hides the card and keeps the outlined step');
    check(errors.length === 0, 'hints: no console errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  }
  // Walkthrough: autoplay at 4× runs to the very end, one step at a time; from a re-opened solved puzzle
  {
    const { ctx, page, errors } = await newPage(browser);
    await page.goto(URL + '#t-heart');
    await page.waitForFunction(() => window.EdokuDebug && window.EdokuDebug.getState().screen === 'game');
    await page.evaluate(() => window.EdokuDebug.solveCurrent());
    await page.evaluate(() => window.EdokuDebug.openPuzzle('t-heart')); // re-open: the solved picture with its win card
    await settle(page, 100);
    check((await state(page)).mode === 'view' && await page.locator('#wc-replay').isVisible(), 'a re-opened solved puzzle offers "How it\'s solved"');
    await page.locator('#wc-replay').click();
    await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay');
    await page.locator('.rp-speed label', { hasText: '4×' }).click();
    const { res } = humanOf(BY['t-heart']);
    await page.locator('#rp-play').click();
    const seen = [];
    const t0 = Date.now();
    while (Date.now() - t0 < 12000) {
      const r = (await state(page)).replay;
      if (seen[seen.length - 1] !== r.k) seen.push(r.k);
      if (!r.playing) break;
      await sleep(60);
    }
    const r = (await state(page)).replay;
    const oneByOne = seen.every((k, i) => i === 0 || k === seen[i - 1] + 1);
    check(!r.playing && r.k === res.steps.length && oneByOne && filledOnly(r.cells) === solutionStr(BY['t-heart']) && await page.locator('#rp-done').isVisible(),
      `Walkthrough autoplay plays all ${res.steps.length} steps one by one to the end (${seen.length} positions seen, ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    check(await textOf(page, '#rp-text') === res.steps[res.steps.length - 1].text, 'the last position explains the last step');
    await page.keyboard.press('Home');
    check((await state(page)).replay.k === 0, 'Home goes back to the empty grid');
    await page.keyboard.press('Escape');
    await settle(page, 60);
    check((await state(page)).screen === 'game', 'Esc leaves the Walkthrough');
    check(errors.length === 0, 'walkthrough autoplay: no console errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  }
  // Solver: honest messages when logic stops ('stuck') and when the clues contradict each other
  {
    const { ctx, page, errors } = await newPage(browser, { viewport: { width: 960, height: 640 } });
    await page.goto(URL + '#solver');
    await page.waitForFunction(() => window.EdokuDebug && window.EdokuDebug.getState().screen === 'solver');
    check(true, 'a #solver link opens the Solver');
    // two 1s in a 2×2: two pictures fit, so logic alone can't decide
    await page.fill('#sv-rows', '1\n1'); await page.fill('#sv-cols', '1\n1');
    await sleep(250);
    await page.locator('#sv-run').click();
    await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay');
    let r = (await state(page)).replay;
    // no step at all here, so the note says logic can't even start (later stops say "can't go further from here")
    check(r.status === 'stuck' && await page.locator('#rp-note').isVisible() && /^Logic alone can't make a start: no line settles any cell on its own\./.test(await textOf(page, '#rp-note-t')),
      `stuck clues: an honest note ("${await textOf(page, '#rp-note-t')}")`);
    await page.locator('#rp-note [data-act="rp-last"]').click();
    r = (await state(page)).replay;
    check(r.k === r.total && r.unknown === 4 && r.outlined === 4 && /^Logic alone can't go further from here\./.test(r.text) && await textOf(page, '#rp-tech') === 'Stuck',
      'stuck: the end says so and outlines the 4 undetermined cells');
    check(await page.locator('#rp-note [data-act="rp-last"]').isHidden() && await textOf(page, '#rp-count') === 'No logical steps',
      `stuck at the start: at the end the redundant "Show me" is hidden and the count reads "${await textOf(page, '#rp-count')}"`);
    await shot(page, 'extras-solver-stuck');
    await page.keyboard.press('Escape');
    await settle(page, 50);
    // a full first row, but column 1 asks for 2 and the other rows are empty: a contradiction
    await page.fill('#sv-rows', '3\n0\n0'); await page.fill('#sv-cols', '2\n1\n0');
    await sleep(250);
    await page.locator('#sv-run').click();
    await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay');
    await page.locator('.rp-ctl [data-act="rp-last"]').click();
    r = (await state(page)).replay;
    check(r.status === 'contradiction' && r.focus === 'col 0' && /^These clues contradict each other\./.test(r.text) && /These clues contradict each other/.test(await textOf(page, '#rp-note')),
      `contradiction: "${r.text.slice(0, 90)}…"`);
    await shot(page, 'extras-solver-contradiction');
    check(errors.length === 0, 'solver messages: no console errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  }
  // English only: no Cyrillic anywhere in the game source or the build
  {
    const cyr = f => (fs.readFileSync(path.join(ROOT, f), 'utf8').match(/[Ѐ-ӿ]+/g) || []);
    const a = cyr('src/game.html'), b = cyr('docs/index.html');
    check(a.length === 0 && b.length === 0, 'no Russian text in src/game.html or docs/index.html' + (a.length + b.length ? ' — ' + a.concat(b).slice(0, 5).join(' ') : ''));
  }
  // reduced motion: no petals, no sweep; the picture and the stamp appear at once
  {
    const { ctx, page, errors } = await newPage(browser, { reducedMotion: 'reduce' });
    await page.goto(URL + '#t-heart');
    await page.waitForFunction(() => window.EdokuDebug && window.EdokuDebug.getState().screen === 'game');
    await page.evaluate(() => window.EdokuDebug.solveCurrent());
    await sleep(120);
    const r = await page.evaluate(() => { const p = document.querySelector('canvas.petals'), st = document.querySelector('.stamp'); return { petals: !!(p && !p.hidden), stamp: !!(st && !st.hidden), land: !!(st && st.classList.contains('land')) }; });
    check(!r.petals && r.stamp && !r.land, 'reduced motion: no petals, stamp shown without animation');
    check(errors.length === 0, 'reduced motion: no console errors');
    await ctx.close();
  }
  // the decor module switched off: the game still plays and wins, and no decor element is left
  {
    const { ctx, page, errors } = await newPage(browser);
    await page.goto(URL);
    await page.waitForFunction(() => window.EdokuDebug);
    check(await page.locator('canvas.decor-g').count() === 1, 'decor: the gallery branch is drawn by the decor module');
    const off = await page.evaluate(() => window.EdokuDebug.decor(false));
    check(off === false && await page.locator('canvas.decor').count() === 0, 'decor: switched off, its canvases are gone');
    await openCard(page, 't-cup');
    for (const q of runs(BY['t-cup'])) await mouseStroke(page, q.r, q.c0, q.r, q.c1);
    const s = await state(page);
    await sleep(900);
    const left = await page.evaluate(() => document.querySelectorAll('.stamp, canvas.petals, canvas.decor').length);
    check(s.mode === 'won' && left === 0, `decor off: the puzzle is won with no stamp, petals or branches (${left} left)`);
    await page.locator('#wincard [data-act="gallery"]').click();
    check(errors.length === 0, 'decor off: no console errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  }
  // storage unavailable: everything still works
  {
    const { ctx, page, errors } = await newPage(browser);
    await page.addInitScript(() => { Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new Error('storage blocked'); } }); });
    await page.goto(URL);
    await page.waitForFunction(() => window.EdokuDebug);
    await openCard(page, 't-heart');
    const a = await center(page, 1, 0), b = await center(page, 1, 4);
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 3 }); await page.mouse.up();
    const s = await state(page);
    check(s.cells.slice(5, 10) === '#####', 'storage blocked: the game still plays');
    await page.evaluate(() => window.EdokuDebug.solveCurrent());
    check((await state(page)).mode === 'won', 'storage blocked: win still works');
    check(errors.length === 0, 'storage blocked: no console errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  }
  // corrupt or mismatched saved data is ignored; only edoku.v1.* keys are touched
  {
    const { ctx, page, errors } = await newPage(browser);
    await page.addInitScript(() => {
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem('edoku.v1.p.t-cup', '{"w":10,"h":10,"cells":"zz#","ms":-5,"solved":"yes"}');
      localStorage.setItem('edoku.v1.p.t-heart', '{"w":7,"h":5,"cells":"###################################"}');
      localStorage.setItem('edoku.v1.settings', 'not json');
      localStorage.setItem('edoku.v1.last', '{"x":1}');
      localStorage.setItem('other.game.key', 'keep me');
    });
    await page.goto(URL);
    await page.waitForFunction(() => window.EdokuDebug);
    await openCard(page, 't-cup');
    let s = await state(page);
    check(s.cells === '.'.repeat(100) && !s.solved && s.ms < 5000, 'corrupt record ignored');
    await page.evaluate(() => window.EdokuDebug.openPuzzle('t-heart'));
    s = await state(page);
    check(s.cells === '.'.repeat(25), 'mismatched-size record ignored');
    const keys = await page.evaluate(() => { const out = []; for (let i = 0; i < localStorage.length; i++) out.push(localStorage.key(i)); return out; });
    check(keys.includes('other.game.key') && keys.every(k => k === 'other.game.key' || k.startsWith('edoku.v1.')), 'only edoku.v1.* keys are written, others are kept');
    check(errors.length === 0, 'corrupt data: no console errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  }
  // no puzzle data at all: a calm empty state instead of a crash
  {
    const { ctx, page, errors } = await newPage(browser, null, false);
    await page.addInitScript(() => { Object.defineProperty(window, 'EDOKU_DATA', { configurable: true, get() { return undefined; }, set() {} }); });
    await page.goto(URL);
    await page.waitForFunction(() => window.EdokuDebug);
    check(await page.locator('#gallery-list .empty').isVisible(), 'missing EDOKU_DATA shows an empty-state message');
    check(errors.length === 0, 'missing data: no console errors');
    await ctx.close();
  }
  // ITCH_URL: the support links appear only when it is set (gallery footer; win card from the 3rd solve)
  {
    const html = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
    check(/const ITCH_URL = '';/.test(html), "ITCH_URL is declared empty in the build");
    const variant = path.join(OUT, 'itch-url-variant.html');
    fs.writeFileSync(variant, html.replace("const ITCH_URL = '';", "const ITCH_URL = 'https://example.itch.io/edoku';"));
    const { ctx, page, errors } = await newPage(browser);
    await page.goto('file://' + variant);
    await page.waitForFunction(() => window.EdokuDebug);
    const g = page.locator('.g-foot a.support-link');
    check(await g.isVisible() && (await g.getAttribute('href')) === 'https://example.itch.io/edoku' && (await g.getAttribute('target')) === '_blank', 'gallery footer shows "Support Edoku" (new tab)');
    const seen = [];
    for (const id of ['t-heart', 't-cup', 't-boat']) {
      await page.evaluate(i => window.EdokuDebug.openPuzzle(i), id);
      await page.evaluate(() => window.EdokuDebug.solveCurrent());
      seen.push(await page.locator('#wc-support').isVisible());
    }
    check(seen.join() === 'false,false,true', `win card support line from the 3rd solved puzzle on (${seen.join()})`);
    check(errors.length === 0, 'ITCH_URL variant: no console errors');
    await ctx.close();
    const plain = await newPage(browser);
    await plain.page.goto(URL);
    await plain.page.waitForFunction(() => window.EdokuDebug);
    check(!(await plain.page.locator('.g-foot a.support-link').isVisible()), 'with ITCH_URL empty the support link is hidden');
    await plain.ctx.close();
  }
}

// ---------- thumbnails on common phone widths / pixel ratios (canvas backing store must match its box) ----------
async function thumbSweep(browser) {
  for (const [w, dpr] of [[360, 2], [375, 2], [390, 3], [414, 2], [768, 2]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 800 }, deviceScaleFactor: dpr, isMobile: w < 768, hasTouch: w < 768 });
    const page = await ctx.newPage();
    await page.addInitScript(inject, TEST_PACK);
    await page.goto(URL);
    await page.waitForFunction(() => window.EdokuDebug && document.querySelectorAll('.card canvas').length > 0);
    await settle(page, 300);
    const bad = await page.evaluate(() => Array.from(document.querySelectorAll('.card canvas')).filter(cv =>
      !cv.width || cv.width !== cv.height || Math.abs(cv.width / Math.max(1, cv.clientWidth) - cv.height / Math.max(1, cv.clientHeight)) > 0.01).length);
    check(bad === 0, `thumbs ${w}px @${dpr}x: every thumbnail canvas is square and sized to its box (${bad} bad)`);
    await ctx.close();
  }
}

(async () => {
  const browser = await launch();
  try {
    for (const v of VIEWS) for (const scheme of ['light', 'dark']) await run(browser, v, scheme);
    await thumbSweep(browser);
    await extras(browser);
  } catch (e) {
    failures++; console.log('  FAIL exception: ' + (e && e.stack || e));
  } finally {
    await browser.close();
  }
  console.log(`\n${passes} passed, ${failures} failed. Screenshots in ${path.relative(process.cwd(), OUT) || OUT}/`);
  process.exit(failures ? 1 : 0);
})();
