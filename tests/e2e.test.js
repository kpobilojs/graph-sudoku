#!/usr/bin/env node
// End-to-end test of the built game (docs/index.html) in headless Chrome.
//   node tests/e2e.test.js [views|thumbs|extras|rewards|adapt ...]   (build first: python3 tools/build.py [--allow-rejected])
// Runs desktop 1366×900, itch embed 960×640 and phone 390×844 (touch) in light and dark colour schemes:
// the gallery and its packs, real mouse / touch play to the win, undo/redo, persistence, the hint card against
// EdokuCore.nextStep, the Walkthrough (step, jump, scrub, autoplay, end), the Solver with the 30×25 "paw"
// reference clues, page-scroll and console checks; then contract and robustness extras; then stars (tags, header
// total, the win card's count-up and bonus, no double award), the gallery filters and the undo history that survives
// a reload (caps, corrupt data, Reset / Solve again); then the settings, sounds and lessons (adapt): Tap again to cross,
// Finished clues (Fade / Green, the Walkthrough too), the Ambient sound's life cycle, every sound off by default, and the
// Techniques lessons worded by EdokuCore.
// The test fixtures in tests/fixtures/ are injected as an extra "Test" pack (they are never shipped):
// whatever the build contains, the test always has a 5×5, two 10×10 and the 30×25 reference board.
// Screenshots go to test-output/ (gitignored). Exit code 1 when any check fails.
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
const TEST_PACK = { id: 'test', title: 'Test pack', subtitle: 'fixtures for automated tests', puzzles: FIX };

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
// stars: a puzzle's reward for its first solve, and the +25% (rounded up) bonus for solving it without hints
const rewardOf = p => (typeof p.stars === 'number' ? p.stars : Math.round(p.steps / 3) + 5);
const bonusOf = p => Math.ceil(rewardOf(p) * 0.25);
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

// ---------- gallery: every pack with all its puzzles, in order, each with a drawn thumbnail ----------
async function galleryPacks(page, tag) {
  const g = await page.evaluate(() => {
    const cats = ((window.EDOKU_DATA && window.EDOKU_DATA.categories) || []).filter(c => c.puzzles && c.puzzles.length);
    const want = cats.map(c => c.title + ': ' + c.puzzles.map(p => p.id).join(','));
    const secs = Array.from(document.querySelectorAll('#gallery-list .cat'));
    const got = secs.map(s => s.querySelector('.cat-title').textContent + ': ' + Array.from(s.querySelectorAll('.card'), c => c.dataset.id).join(','));
    // drawn, square and backed at the displayed size (a fresh canvas is 300x150: a 150px thumb at dpr 2 once
    // kept that 150 height and showed a cropped picture)
    const blank = Array.from(document.querySelectorAll('.card canvas')).filter(cv =>
      !cv.width || cv.width !== cv.height || Math.abs(cv.width / Math.max(1, cv.clientWidth) - cv.height / Math.max(1, cv.clientHeight)) > 0.01).length;
    // star tags: every card shows its puzzle's reward, round(steps / 3) + 5 (built data carries it as `stars`)
    const reward = p => (typeof p.stars === 'number' ? p.stars : Math.round(p.steps / 3) + 5);
    const byId = new Map(cats.flatMap(c => c.puzzles).map(p => [p.id, p]));
    const badTags = Array.from(document.querySelectorAll('.card')).filter(b => {
      const t = b.querySelector('.c-tag'), p = byId.get(b.dataset.id);
      return !t || !t.offsetParent || t.textContent.trim() !== String(reward(p)) || t.classList.contains('earned') || !b.getAttribute('aria-label').includes(`, ${reward(p)} stars,`);
    }).map(b => b.dataset.id);
    const fil = document.getElementById('g-filter');
    return { want, got, blank, cards: document.querySelectorAll('.card').length, stat: document.getElementById('stat-solved').textContent, badTags,
      stars: document.querySelector('#stat-stars b').textContent, starsShown: !!document.getElementById('stat-stars').offsetParent,
      filter: fil && fil.offsetParent ? Array.from(fil.querySelectorAll('label'), l => l.textContent.trim().replace(/\s+/g, ' ') + (l.querySelector('input').checked ? '*' : '')).join(' | ') : '' };
  });
  check(g.want.length >= 2 && JSON.stringify(g.want) === JSON.stringify(g.got),
    `${tag}: the gallery renders all ${g.want.length} packs with their puzzles in order (${g.got.map(s => s.split(':')[0]).join(', ')})`);
  check(g.blank === 0 && new RegExp(`^0 of ${g.cards} solved$`).test(g.stat), `${tag}: every card has a square, correctly sized thumbnail; stat "${g.stat}"`);
  check(g.badTags.length === 0, `${tag}: every card has a star tag with its reward, round(steps / 3) + 5` + (g.badTags.length ? ` — wrong: ${g.badTags.join(', ')}` : ''));
  check(g.starsShown && g.stars === '0', `${tag}: the header shows the stars earned next to the solved count (${g.stars})`);
  check(g.filter === `All ${g.cards}* | In progress 0 | Solved 0`, `${tag}: the filter reads "${g.filter}"`);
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
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text() + srcOf(m)); });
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
  {
    const s = await state(page), shown = await textOf(page, '#stat-stars b');
    const want = rewardOf(BY['t-paw']) + (scheme === 'light' ? rewardOf(BY[ten]) : rewardOf(BY[ten]) + bonusOf(BY[ten]));
    check(shown === String(s.stars.total) && s.stars.total >= want, `${tag}: the header total adds up the stars earned (${shown}, at least ${want})`);
  }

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
  page.on('console', m => { if (m.type() === 'error' && !/fonts\.(googleapis|gstatic)\.com/.test(m.text() + srcOf(m))) errors.push('console: ' + m.text() + srcOf(m)); });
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
}

// ---------- stars, gallery filters and the persistent undo history ----------
async function filterCounts(page) { return page.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll('#g-filter [data-count]'), e => [e.dataset.count, +e.textContent]))); }
async function shownCards(page) { return page.evaluate(() => Array.from(document.querySelectorAll('.card')).filter(b => b.offsetParent).map(b => b.dataset.id)); }
async function shownPacks(page) { return page.evaluate(() => Array.from(document.querySelectorAll('#gallery-list .cat')).filter(c => c.offsetParent).map(c => c.querySelector('.cat-title').textContent)); }
async function pickFilter(page, name) { await page.locator('#g-filter label', { hasText: name }).click(); await settle(page, 50); }
async function record(page, id) { return page.evaluate(i => JSON.parse(localStorage.getItem('edoku.v1.p.' + i) || 'null'), id); }
async function reloadGame(page) {
  await sleep(600); // past the 500 ms save debounce: the state is in storage before the reload (not only via pagehide)
  await page.reload();
  await page.waitForFunction(() => window.EdokuDebug && window.EdokuDebug.getState().screen === 'game');
  await settle(page, 60);
}
async function ctrlZ(page, n, shift) { for (let k = 0; k < (n || 1); k++) await page.keyboard.press(shift ? 'Control+Shift+z' : 'Control+z'); }
// win-card stars sampled every ~40 ms for ms: [{t, n, bonus}] (t from the call)
async function sampleStars(page, ms) {
  return page.evaluate(ms => new Promise(res => {
    const out = [], t0 = performance.now();
    const tick = () => {
      const b = document.getElementById('wc-bonus'), nx = document.getElementById('wc-next');
      out.push({ t: Math.round(performance.now() - t0), n: +document.getElementById('wc-stars').textContent, bonus: !b.hidden && getComputedStyle(b).visibility === 'visible',
        nextY: nx.offsetTop, badgeW: document.getElementById('wc-clean').offsetWidth });
      if (performance.now() - t0 < ms) setTimeout(tick, 40); else res(out);
    };
    tick();
  }), ms);
}

async function rewards(browser) {
  console.log('\n== stars, gallery filters, persistent undo history');
  // the build gives every shipped puzzle its reward: stars = round(steps / 3) + 5
  {
    const html = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
    const m = html.match(/window\.EDOKU_DATA = (\{.*?\});<\/script>/s), data = m ? JSON.parse(m[1]) : { categories: [] };
    const ps = data.categories.flatMap(c => c.puzzles);
    const bad = ps.filter(p => !Number.isInteger(p.steps) || p.stars !== Math.round(p.steps / 3) + 5).map(p => p.id);
    check(ps.length > 0 && bad.length === 0, `tools/build.py gives all ${ps.length} puzzles stars = round(steps / 3) + 5 (e.g. ${ps.slice(0, 3).map(p => `${p.id} ${p.steps} steps → ${p.stars}`).join(', ')})` + (bad.length ? ` — wrong: ${bad.join(', ')}` : ''));
  }
  // stars: count-up, bonus, header total, tags, no double award; then the filters
  {
    const { ctx, page, errors } = await newPage(browser);
    await page.goto(URL);
    await page.waitForFunction(() => window.EdokuDebug);
    await settle(page, 100);
    const heart = BY['t-heart'], boat = BY['t-boat'], cup = BY['t-cup'];
    const hb = rewardOf(heart), hx = bonusOf(heart);
    check(await textOf(page, '#stat-stars b') === '0', 'a fresh gallery has earned 0 stars');
    // a first solve without hints: the stars count up in about a second, then the bonus line
    await openCard(page, heart.id);
    await page.evaluate(() => window.EdokuDebug.solveCurrent());
    const smp = await sampleStars(page, 2000);
    const fin = smp[smp.length - 1], reach = smp.find(q => q.n === hb + hx);
    const rising = smp.every((q, i) => i === 0 || q.n >= smp[i - 1].n), mid = smp.filter(q => q.n > 0 && q.n < hb).length;
    const bonusLate = smp.every(q => !q.bonus || q.n >= hb);
    check(smp[0].n < hb && rising && mid >= 3 && reach && reach.t >= 700 && reach.t <= 1900,
      `win card: the stars count up from ${smp[0].n} to ${hb + hx} in about a second (reached at ${reach ? reach.t : '-'} ms, ${mid} steps in between)`);
    const badge = (await textOf(page, '#wc-clean')).replace(/\s+/g, ' ').trim();
    check(fin.bonus && bonusLate && await textOf(page, '#wc-bonus-n') === String(hx) && badge === `完No hints·+${hx} bonus stars`,
      `win card: the bonus "+${hx}" appears in the No hints badge once the base ${hb} is counted ("${badge}")`);
    // nothing on the card moves while the stars count up: the bonus keeps its room in the badge from the start
    const ys = [...new Set(smp.map(q => q.nextY))], ws = [...new Set(smp.map(q => q.badgeW))];
    check(ys.length === 1 && ws.length === 1, `win card: no layout shift during the count-up ("Next puzzle" at ${ys.join(' / ')} px, badge ${ws.join(' / ')} px wide)`);
    let s = await state(page);
    check(s.stars.earned === hb + hx && s.stars.total === hb + hx && (await record(page, heart.id)).stars === hb + hx, `the first solve earns ${hb} + ${hx} stars and saves them with the record`);
    await shot(page, 'rewards-win-stars');
    // a first solve with a hint: the reward, no bonus
    await page.evaluate(id => window.EdokuDebug.openPuzzle(id), boat.id);
    await page.locator('#tools [data-act="hint"]').click();
    await page.evaluate(() => window.EdokuDebug.solveCurrent());
    await sleep(1700);
    s = await state(page);
    check(s.stars.earned === rewardOf(boat) && await textOf(page, '#wc-stars') === String(rewardOf(boat)) && await page.locator('#wc-bonus').isHidden(),
      `a solve that used a hint earns the reward only (${s.stars.earned}), no bonus line`);
    // the gallery: header total and earned (gold) tags
    await page.locator('#wincard [data-act="gallery"]').click();
    await settle(page, 100);
    const tags = await page.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll('.card'), b => [b.dataset.id, (b.querySelector('.c-tag.earned') ? 'earned ' : '') + b.querySelector('.c-tag').textContent.trim()])));
    const total = hb + hx + rewardOf(boat);
    check(await textOf(page, '#stat-stars b') === String(total), `the gallery header totals the stars earned (${await textOf(page, '#stat-stars b')} = ${hb + hx} + ${rewardOf(boat)})`);
    check(tags[heart.id] === `earned ${hb + hx}` && tags[boat.id] === `earned ${rewardOf(boat)}` && tags[cup.id] === String(rewardOf(cup)),
      `solved cards' tags show the stars earned, in gold (${tags[heart.id]}, ${tags[boat.id]}; unsolved ${tags[cup.id]})`);
    // no double award: a re-opened solved puzzle shows what it earned; "Solve again" and a new solve earn nothing
    await openCard(page, heart.id);
    check(await page.locator('#wc-stars-box').isVisible() && await textOf(page, '#wc-stars') === String(hb + hx) && await page.locator('#wc-bonus').isHidden(),
      'a re-opened solved puzzle shows the stars it earned');
    await page.locator('#wc-restart [data-act="restart"]').click();
    await page.locator('#wc-restart .confirm .btn.danger').click();
    await settle(page, 80);
    await page.evaluate(() => window.EdokuDebug.solveCurrent());
    await sleep(1600);
    s = await state(page);
    const note = await textOf(page, '#wc-stars-note');
    check(s.stars.earned === hb + hx && s.stars.total === total && s.win && !s.win.first && await page.locator('#wc-stars-box').isHidden()
      && await page.locator('#wc-bonus').isHidden() && note === `You earned ${hb + hx} stars on your first solve.`,
      `"Solve again" never earns stars twice: the card says "${note}", the total stays ${s.stars.total}`);
    await shot(page, 'rewards-win-again');
    // filters: All / In progress / Solved with counts
    await page.evaluate(id => window.EdokuDebug.openPuzzle(id), cup.id);
    await mouseStroke(page, 4, 0, 4, 3);
    await page.locator('#screen-game .topbar [data-act="gallery"]').click();
    await settle(page, 100);
    const n = (await page.evaluate(() => window.EdokuDebug.puzzles().length));
    let c = await filterCounts(page);
    check(c.all === n && c.progress === 1 && c.solved === 2, `filter counts: All ${c.all}, In progress ${c.progress}, Solved ${c.solved}`);
    await pickFilter(page, 'In progress');
    check(JSON.stringify(await shownCards(page)) === JSON.stringify([cup.id]) && JSON.stringify(await shownPacks(page)) === '["Test pack"]' && await page.locator('#g-none').isHidden(),
      `"In progress" shows only ${cup.id}, and only its pack (${(await shownPacks(page)).join(', ')})`);
    await shot(page, 'rewards-filter-progress');
    await pickFilter(page, 'Solved');
    check(JSON.stringify((await shownCards(page)).sort()) === JSON.stringify([boat.id, heart.id].sort()), `"Solved" shows the solved puzzles (${(await shownCards(page)).join(', ')})`);
    check(await noHScroll(page), 'a filtered gallery has no horizontal scroll');
    // keyboard: the filter is a radio group, arrows move the choice
    await page.focus('#g-filter input:checked');
    await page.keyboard.press('ArrowLeft');
    await settle(page, 50);
    s = await state(page);
    check(s.filter === 'progress' && JSON.stringify(await shownCards(page)) === JSON.stringify([cup.id]) && await page.evaluate(() => document.activeElement.value) === 'progress',
      `keyboard: an arrow key in the radio group picks "In progress" (${s.filter})`);
    const role = await page.evaluate(() => document.querySelector('#g-filter [role="radiogroup"]').getAttribute('aria-label'));
    check(role === 'Show puzzles', 'the filter is a labelled radiogroup');
    // remembered in settings
    await page.reload(); await page.waitForFunction(() => window.EdokuDebug); await settle(page, 100);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('edoku.v1.settings')).filter);
    check(saved === 'progress' && JSON.stringify(await shownCards(page)) === JSON.stringify([cup.id]), `the filter is remembered in settings across a reload (${saved})`);
    await pickFilter(page, 'All');
    check((await shownCards(page)).length === n && (await state(page)).filter === 'all', '"All" shows every puzzle again');
    check(errors.length === 0, 'stars & filters: no console errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  }
  // empty states: nothing solved / nothing in progress (light desktop and dark phone)
  for (const [vname, opts] of [['desktop-light', {}], ['phone-dark', { viewport: { width: 390, height: 844 }, colorScheme: 'dark', isMobile: true, hasTouch: true, deviceScaleFactor: 2 }]]) {
    const { ctx, page, errors } = await newPage(browser, opts);
    await page.goto(URL);
    await page.waitForFunction(() => window.EdokuDebug);
    await settle(page, 200);
    await pickFilter(page, vname === 'phone-dark' ? 'In progress' : 'Solved');
    const t = await textOf(page, '#g-none-t');
    check((await shownCards(page)).length === 0 && (await shownPacks(page)).length === 0 && await page.locator('#g-none').isVisible() && t.length > 10,
      `${vname}: a filter with no match hides every pack and says "${t}"`);
    await shot(page, `rewards-${vname}-empty-filter`);
    check(await noHScroll(page), `${vname}: the empty state has no horizontal scroll`);
    await page.locator('#g-none [data-act="filter-all"]').click();
    await settle(page, 80);
    const s = await state(page), n = await page.evaluate(() => window.EdokuDebug.puzzles().length);
    check(s.filter === 'all' && (await shownCards(page)).length === n && await page.locator('#g-none').isHidden(), `${vname}: "Show all puzzles" goes back to All`);
    check(errors.length === 0, `${vname} empty state: no console errors` + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  }
  // undo survives a reload: the same strokes undo the same way, auto-crosses and their bookkeeping included
  {
    const p = BY['t-boat'], W = p.w;
    const rs = runs(p), long = rs.find(q => q.c1 - q.c0 >= 2);
    let row = -1, c0 = -1, c1 = -1; // a row with a single run: finishing it auto-crosses the rest of the row
    for (let r = 0; r < p.h && row < 0; r++) {
      const m = p.art[r].replace(/[^.]/g, '#').match(/#+/g) || [];
      if (m.length === 1 && m[0].length >= 2 && r !== long.r) { row = r; c0 = p.art[r].replace(/[^.]/g, '#').indexOf('#'); c1 = c0 + m[0].length - 1; }
    }
    const play = async (page, reloadBetween) => {
      await page.goto(URL + '#' + p.id);
      await page.waitForFunction(() => window.EdokuDebug && window.EdokuDebug.getState().screen === 'game');
      await settle(page, 60);
      const b0 = (await state(page)).cells;
      await mouseStroke(page, long.r, long.c0, long.r, long.c0 + 1);
      const b1 = (await state(page)).cells;
      await mouseStroke(page, row, c0, row, c1);
      const s2 = await state(page);
      if (reloadBetween) await reloadGame(page);
      const r = await state(page);
      // take back the first cell of the finished row: Auto-cross's crosses in it go too (it remembers which it placed)
      const a = await center(page, row, c0);
      await page.mouse.click(a.x, a.y);
      const after = (await state(page)).cells;
      return { b0, b1, b2: s2.cells, auto2: s2.auto, r, after };
    };
    const A = await newPage(browser), B = await newPage(browser);
    const ra = await play(A.page, true), rb = await play(B.page, false);
    check(ra.b2.slice(row * W, row * W + W).includes('x') && ra.r.cells === ra.b2 && ra.r.undo === 2 && ra.r.redo === 0 && ra.r.auto === ra.auto2 && ra.auto2 > 0,
      `after a reload the board, both strokes and Auto-cross's ${ra.auto2} crosses are back (undo ${ra.r.undo}, auto ${ra.r.auto})`);
    check(ra.after === rb.after && ra.after.slice(row * W, row * W + W).split('x').length < ra.b2.slice(row * W, row * W + W).split('x').length,
      'taking a fill back after the reload removes the auto-crosses exactly as without a reload (their af/at bookkeeping survived)');
    const page = A.page;
    await ctrlZ(page); // the tap
    let s = await state(page);
    check(s.cells === ra.b2, 'Undo takes back the tap');
    await ctrlZ(page);
    s = await state(page);
    check(s.cells === ra.b1, 'Undo after a reload takes back the row and its auto-crosses (the previous board)');
    await ctrlZ(page);
    s = await state(page);
    check(s.cells === ra.b0 && s.undo === 0 && s.redo === 3 && await page.locator('#tools [data-act="undo"]').isDisabled(), 'Undo reaches back to the empty board of the earlier session');
    await reloadGame(page); // the redo stack is kept too
    s = await state(page);
    check(s.cells === ra.b0 && s.redo === 3, `the redo stack survives a reload as well (redo ${s.redo})`);
    await ctrlZ(page, 2, true);
    s = await state(page);
    check(s.cells === ra.b2 && s.undo === 2 && s.redo === 1, 'Redo after a reload replays the strokes');
    await shot(page, 'rewards-undo-after-reload');
    const errs = A.errors.concat(B.errors);
    check(errs.length === 0, 'undo across reloads: no console errors' + (errs.length ? ' — ' + errs.join(' | ') : ''));
    // corrupt or mismatched history: ignored (or only its sound newest part kept); never crashes, never touches the board
    await page.waitForTimeout(600);
    const good = await record(page, p.id);
    // a page saves its own state on its way out (pagehide), possibly after the next page has started: so the seeded
    // record is written first, and then this page's storage writes are switched off (the next page gets fresh ones)
    const seed = async (rec) => {
      await page.evaluate(([id, r]) => {
        localStorage.setItem('edoku.v1.p.' + id, typeof r === 'string' ? r : JSON.stringify(r));
        Storage.prototype.setItem = function () {}; Storage.prototype.removeItem = function () {};
      }, [p.id, rec]);
      await reloadGame(page);
      return state(page);
    };
    const clone = () => JSON.parse(JSON.stringify(good));
    check(good.hist && good.hist.n === 100 && good.hist.u.length === 2 && good.hist.r.length === 1, `the record carries its history (${JSON.stringify(good.hist).length} characters)`);
    const cases = [
      ['history that is not an object', r => { r.hist = 'garbage'; }, { undo: 0, redo: 0 }],
      ['stacks that are not arrays', r => { r.hist = { n: 100, u: 5, r: null, a: 7 }; }, { undo: 0, redo: 0, auto: 0 }],
      ['history for another board size', r => { r.hist.n = 99; }, { undo: 0, redo: 0, auto: 0 }],
      ['an oldest stroke with bad characters', r => { r.hist.u[0] = 's!!?'; }, { undo: 1, redo: 1 }],
      ['a stroke with a cell out of range', r => { r.hist.u[1] = 'szz4'; }, { undo: 0, redo: 1 }],
      ['impossible change codes', r => { r.hist.r[0] = 's000'; }, { undo: 2, redo: 0 }],
      ['a board the history does not lead from', r => { r.cells = '.'.repeat(100); }, { undo: 0, redo: 0, cells: '.'.repeat(100) }],
      ['auto-cross cells out of range', r => { r.hist.a = 'zzzz'; }, { undo: 2, redo: 1, auto: 0 }],
      ['a record of another size', r => { r.w = 7; }, { undo: 0, redo: 0, cells: '.'.repeat(100) }],
      ['an unparsable record', () => '{"w":10,"h":10,"cells":', { undo: 0, redo: 0, cells: '.'.repeat(100) }],
    ];
    for (const [name, f, want] of cases) {
      const rec = clone(), out = f(rec);
      s = await seed(out === undefined ? rec : out);
      const cells = want.cells || good.cells;
      let ok = s.screen === 'game' && s.cells === cells && s.undo === want.undo && s.redo === want.redo && (want.auto === undefined || s.auto === want.auto);
      // whatever was kept undoes and redoes to boards the real strokes made
      await ctrlZ(page, s.undo);
      const back = (await state(page)).cells;
      await ctrlZ(page, s.undo + s.redo, true);
      const fwd = await state(page);
      const real = [ra.b0, ra.b1, ra.b2, ra.after, cells];
      ok = ok && real.includes(back) && real.includes(fwd.cells);
      check(ok, `corrupt history (${name}): the board stays as saved, undo ${s.undo} / redo ${s.redo} kept, and they lead only to real boards`);
    }
    check(A.errors.length === 0, 'corrupt history: no console errors' + (A.errors.length ? ' — ' + A.errors.join(' | ') : ''));
    await A.ctx.close(); await B.ctx.close();
  }
  // caps: at most 300 strokes, and under ~60 KB per puzzle; the oldest strokes go first
  {
    const { ctx, page, errors } = await newPage(browser);
    await page.goto(URL + '#t-cup');
    await page.waitForFunction(() => window.EdokuDebug && window.EdokuDebug.getState().screen === 'game');
    const boards = await page.evaluate(() => {
      const out = [window.EdokuDebug.getState().cells];
      for (let k = 0; k < 320; k++) {
        const a = '.'.repeat(100).split(''); a[(k * 7) % 100] = '#'; a[(k * 13 + 50) % 100] = 'x';
        window.EdokuDebug.setCells(a.join(''));
        out.push(window.EdokuDebug.getState().cells);
      }
      return out;
    });
    let s = await state(page);
    await reloadGame(page);
    const rec = await record(page, 't-cup');
    const s2 = await state(page);
    check(s.undo === 300 && rec.hist.u.length === 300 && s2.undo === 300 && s2.cells === boards[320], `320 strokes keep the newest 300 (in play ${s.undo}, saved ${rec.hist.u.length}, after a reload ${s2.undo})`);
    await page.evaluate(() => { for (let k = 0; k < 300; k++) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true })); });
    s = await state(page);
    check(s.cells === boards[20] && s.undo === 0, 'undoing all 300 lands on the board after stroke 20 (the oldest 20 were dropped)');
    // a big board with big strokes: the size cap
    await page.evaluate(() => window.EdokuDebug.openPuzzle('t-paw'));
    const pb = await page.evaluate(() => {
      const out = [window.EdokuDebug.getState().cells];
      for (let k = 0; k < 60; k++) {
        const a = []; for (let i = 0; i < 750; i++) a.push((i + k) % 2 ? '#' : (i % 3 ? '.' : 'x'));
        window.EdokuDebug.setCells(a.join(''));
        out.push(window.EdokuDebug.getState().cells);
      }
      return out;
    });
    await reloadGame(page);
    const big = await page.evaluate(() => localStorage.getItem('edoku.v1.p.t-paw'));
    const bh = JSON.parse(big).hist;
    s = await state(page);
    check(big.length <= 60000 && bh.u.length > 5 && bh.u.length < 60 && s.undo === bh.u.length && s.cells === pb[60],
      `big strokes on the 30×25: the record stays under 60 KB (${big.length} characters, the newest ${bh.u.length} of 60 strokes)`);
    await ctrlZ(page);
    s = await state(page);
    check(s.cells === pb[59], 'and its newest stroke still undoes to the board before it');
    // Reset clears the history (it stays one step, so Undo can bring the board back); Solve again clears it all
    await page.locator('#tools [data-act="reset"]').click();
    await page.locator('#tools .confirm .btn.danger').click();
    s = await state(page);
    check(s.undo === 1 && s.redo === 0 && s.cells === '.'.repeat(750), `Reset clears the history before it (undo ${s.undo}, redo ${s.redo})`);
    await reloadGame(page);
    await ctrlZ(page);
    s = await state(page);
    check(s.cells === pb[59] && s.undo === 0, 'after a reload, Undo still brings the board from before the Reset back, and no further');
    await page.evaluate(() => window.EdokuDebug.solveCurrent());
    await page.waitForTimeout(100);
    const won = await record(page, 't-paw');
    check(won.done && !('hist' in won), 'a solved puzzle keeps no history');
    await page.evaluate(() => window.EdokuDebug.openPuzzle('t-paw'));
    await page.locator('#wc-restart [data-act="restart"]').click();
    await page.locator('#wc-restart .confirm .btn.danger').click();
    await settle(page, 60);
    s = await state(page);
    const again = await record(page, 't-paw');
    check(s.mode === 'play' && s.undo === 0 && s.redo === 0 && !('hist' in again), '"Solve again" starts with no history');
    check(errors.length === 0, 'history caps: no console errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  }
  // a stroke still being painted is not a step yet: a save in its middle leaves it out of the board as well, so a
  // reload mid-stroke brings back a board and a history that agree (and Undo walks back to the empty board)
  {
    const { ctx, page, errors } = await newPage(browser);
    await page.goto(URL + '#t-cup');
    await page.waitForFunction(() => window.EdokuDebug && window.EdokuDebug.getState().screen === 'game');
    await settle(page, 60);
    await mouseStroke(page, 2, 2, 2, 2); await mouseStroke(page, 4, 4, 4, 6);
    await settle(page);
    const before = await state(page);
    // press on (4,4), which is filled (so the drag clears fills), drag to (4,6) and keep the button down
    const a = await center(page, 4, 4), b = await center(page, 4, 6);
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 3 });
    await settle(page);
    const mid = await state(page);
    await setVisibility(page, true); await setVisibility(page, false); // a save (the tab was hidden) mid-stroke
    const rec = await record(page, 't-cup');
    check(mid.cells !== before.cells && rec && rec.cells === before.cells && rec.hist && rec.hist.u.length === before.undo,
      `a save in the middle of a stroke stores the board without it (${rec && rec.hist ? rec.hist.u.length : 0} of ${before.undo} strokes, board as before the press)`);
    await page.reload(); // pagehide saves with the button still down
    await page.mouse.up();
    await page.waitForFunction(() => window.EdokuDebug && window.EdokuDebug.getState().screen === 'game');
    await settle(page, 60);
    let s = await state(page);
    check(s.cells === before.cells && s.undo === before.undo, `a reload mid-stroke: the board and its ${s.undo} strokes agree (the open stroke is dropped)`);
    await ctrlZ(page, s.undo);
    s = await state(page);
    check(s.cells === '.'.repeat(100) && s.undo === 0, 'and Undo walks back to the empty board');
    check(errors.length === 0, 'reload mid-stroke: no console errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  }
  // nearly full storage (on itch.io every game shares one origin): a record too big for the room left gives up its
  // oldest strokes, never its board. Here writes of the 30×25 record over 6 000 characters fail.
  {
    const { ctx, page, errors } = await newPage(browser);
    await page.addInitScript(() => {
      const o = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (String(k) === 'edoku.v1.p.t-paw' && String(v).length > 6000) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; }
        return o.call(this, k, v);
      };
    });
    await page.goto(URL + '#t-paw');
    await page.waitForFunction(() => window.EdokuDebug && window.EdokuDebug.getState().screen === 'game');
    const boards = await page.evaluate(() => {
      const out = [window.EdokuDebug.getState().cells];
      for (let k = 0; k < 12; k++) {
        const a = []; for (let i = 0; i < 750; i++) a.push((i + k) % 2 ? '#' : (i % 3 ? '.' : 'x'));
        window.EdokuDebug.setCells(a.join(''));
        out.push(window.EdokuDebug.getState().cells);
      }
      return out;
    });
    await sleep(600);
    const live = await state(page);
    const rec = await record(page, 't-paw');
    const kept = rec && rec.hist ? rec.hist.u.length : 0;
    check(rec && rec.cells === boards[12] && kept >= 1 && kept < 12, `too big for the room left: the latest board is stored, with the newest ${kept} of 12 strokes`);
    // within the session every stroke is still there (leave the puzzle and come back)
    await page.evaluate(() => { window.EdokuDebug.openPuzzle('t-cup'); window.EdokuDebug.openPuzzle('t-paw'); });
    let s = await state(page);
    check(s.cells === boards[12] && s.undo === live.undo && live.undo === 12, `in this session all ${s.undo} strokes are kept`);
    await reloadGame(page);
    s = await state(page);
    check(s.cells === boards[12] && s.undo === kept, `after a reload: the latest board, and the strokes that were stored (${s.undo})`);
    await ctrlZ(page);
    s = await state(page);
    check(s.cells === boards[11], 'and the newest stroke undoes to the board before it');
    check(errors.length === 0, 'nearly full storage: no console errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  }
  // reduced motion: the stars appear at once, bonus included
  {
    const { ctx, page, errors } = await newPage(browser, { reducedMotion: 'reduce' });
    await page.goto(URL + '#t-heart');
    await page.waitForFunction(() => window.EdokuDebug && window.EdokuDebug.getState().screen === 'game');
    await page.evaluate(() => window.EdokuDebug.solveCurrent());
    const n = await textOf(page, '#wc-stars'), b = await page.locator('#wc-bonus').isVisible();
    check(n === String(rewardOf(BY['t-heart']) + bonusOf(BY['t-heart'])) && b, `reduced motion: the stars show their final ${n} at once, with the bonus line`);
    check(errors.length === 0, 'reduced motion stars: no console errors');
    await ctx.close();
  }
}

// ---------- settings, sounds and lessons: "Tap again to cross", "Finished clues", "Ambient sound", Techniques ----------
// counts every AudioContext the page makes (window.__acs), so "no sound unless asked" is checked, not assumed
function countAudio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  window.__acs = [];
  if (!AC) return;
  const Wrapped = class extends AC { constructor(...a) { super(...a); window.__acs.push(this); } };
  window.AudioContext = Wrapped; window.webkitAudioContext = Wrapped;
}
const amb = page => page.evaluate(() => window.EdokuDebug.ambientState());
const audioCount = page => page.evaluate(() => window.__acs.length);
async function setVisibility(page, hidden) {
  await page.evaluate(h => {
    if (h) { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); }
    else { delete document.visibilityState; delete document.hidden; }
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}
async function openSettings(page) {
  await page.locator('[data-act="settings"]:visible').first().click();
  await page.waitForSelector('#sheet-settings:not([hidden])');
}
const cellAt = async (page, r, c) => (await state(page)).cells[r * (await state(page)).w + c];
// a row of the puzzle whose clue is one block of 2+ (r, its last cell c), where column c's biggest number is above 1
function tapCase(p) {
  const { rows, cols } = Core.puzzleClues(p.art);
  for (let r = 0; r < p.h; r++) {
    if (rows[r].length !== 1 || rows[r][0] < 2) continue;
    const c0 = Array.from(p.art[r]).findIndex(ch => ch !== '.'), c = c0 + rows[r][0] - 1;
    if (Math.max(...cols[c]) > 1) return { r, c0, c, len: rows[r][0] };
  }
  return null;
}
// one row's clue strip on the game board's canvas: {bg: [r,g,b] at its left edge, n: pixels of a THEME colour around its middle}
async function stripPixels(page, sel, r, token) {
  return page.evaluate(([sel, r, token]) => {
    const cv = document.querySelector(sel + ' [data-board="row-clues"]'), cvr = cv.getBoundingClientRect(), k = cv.width / cvr.width;
    const p = window.EdokuDebug.cellCenter(r, 0), y = Math.round((p.y - cvr.top) * k);
    const ctx = cv.getContext('2d'), px = ctx.getImageData(2, y, 1, 1).data;
    const t = document.createElement('canvas').getContext('2d');
    t.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
    const col = [1, 3, 5].map(i => parseInt(t.fillStyle.slice(i, i + 2), 16));
    const h = Math.round(4 * k), d = ctx.getImageData(0, y - h, cv.width, 2 * h).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - col[0]) + Math.abs(d[i + 1] - col[1]) + Math.abs(d[i + 2] - col[2]) < 60) n++; // digit cores (anti-aliased edges left out)
    return { bg: [px[0], px[1], px[2]], n };
  }, [sel, r, token]);
}
async function tokenRGB(page, token) {
  return page.evaluate(token => {
    const t = document.createElement('canvas').getContext('2d');
    t.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
    return [1, 3, 5].map(i => parseInt(t.fillStyle.slice(i, i + 2), 16));
  }, token);
}
const near = (a, b, tol) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) <= (tol || 12);
// WCAG contrast of two THEME colours, worked out in the page
async function contrast(page, a, b) {
  return page.evaluate(([a, b]) => {
    const rgb = tok => { const t = document.createElement('canvas').getContext('2d'); t.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(tok).trim(); return [1, 3, 5].map(i => parseInt(t.fillStyle.slice(i, i + 2), 16) / 255); };
    const L = c => { const [r, g, bl] = c.map(x => (x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4))); return 0.2126 * r + 0.7152 * g + 0.0722 * bl; };
    const x = L(rgb(a)), y = L(rgb(b));
    return +((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)).toFixed(2);
  }, [a, b]);
}
// every lesson's words, worked out again in the page with EdokuCore (lineDeductions + explain) from the card's row
async function lessonTruth(page) {
  return page.evaluate(() => window.EdokuDebug.lessons().map(l => {
    const line = Array.from(l.line, ch => (ch === '#' ? 1 : ch === 'x' ? 0 : -1));
    const d = window.EdokuCore.lineDeductions(l.clue, line).list.filter(x => x.tech === l.tech).sort((a, b) => b.cells.length - a.cells.length)[0];
    const text = d ? window.EdokuCore.explain({ kind: 'row', index: 0, clue: l.clue, tech: l.tech, info: d.info, cells: d.cells }) : null;
    const after = Array.from(l.line); if (d) for (const { i, v } of d.cells) after[i] = v ? '#' : 'x';
    return { tech: l.tech, text, shown: l.text, after: after.join('') };
  }));
}

async function adapt(browser) {
  console.log('\n== settings, sounds and lessons');
  const cup = BY['t-cup'], W = cup.w;

  // --- every sound is off by default, and no audio is made until asked for
  {
    const { ctx, page, errors } = await newPage(browser);
    await page.addInitScript(countAudio);
    await page.goto(URL);
    await page.waitForFunction(() => window.EdokuDebug);
    let s = await state(page);
    check(s.settings.sound === false && s.settings.ambient === false && s.settings.tapcross === false && s.settings.clues === 'fade',
      `defaults: Sound off, Ambient sound off, Tap again to cross off, Finished clues = Fade (${JSON.stringify({ sound: s.settings.sound, ambient: s.settings.ambient, tapcross: s.settings.tapcross, clues: s.settings.clues })})`);
    await openCard(page, 't-cup');
    await mouseStroke(page, 0, 0, 0, 3); await mouseStroke(page, 2, 1, 2, 1); await mouseStroke(page, 4, 4, 4, 4, 'right');
    let a = await amb(page);
    check(await audioCount(page) === 0 && a.state === 'off' && !a.tick && a.ctx === null, `painting with the defaults makes no sound at all: no AudioContext (${await audioCount(page)}), ambient "${a.state}"`);
    await openSettings(page);
    const sw = await page.evaluate(() => ['sound', 'ambient', 'tapcross'].map(k => document.querySelector(`[data-set="${k}"]`).checked));
    check(sw.every(x => x === false) && await page.locator('#sheet-settings input[name="clues"][value="fade"]').isChecked(), 'the Settings sheet shows Sound, Ambient sound and Tap again to cross off, Finished clues on Fade');
    await settle(page, 300);
    await shot(page, 'adapt-settings-sheet');

    // --- Ambient sound: a real click switches it on (the gesture), it fades in to about -30 dBFS
    await page.locator('#sheet-settings label:has([data-set="ambient"])').click();
    await settle(page, 80);
    a = await amb(page);
    check(a.on && a.state === 'playing' && a.ctx !== null && await audioCount(page) === 1 && a.nodes > 0, `Ambient sound on: it starts at once from the click (${a.state}, context ${a.ctx}, ${a.nodes} nodes)`);
    check(a.gain < a.target * 0.9, `…and fades in rather than starting loud (gain ${a.gain} of ${a.target} after 80 ms)`);
    await sleep(1300);
    a = await amb(page);
    check(a.db === -30 && Math.abs(a.target - 0.0316) < 0.0005 && Math.abs(a.gain - a.target) < 0.002 && a.ctx === 'running', `…in about a second it reaches its level (gain ${a.gain} = ${a.db} dBFS, context ${a.ctx})`);
    const lv = await page.evaluate(() => window.EdokuDebug.ambientMeasure());
    check(lv && lv.peakDb <= -27 && lv.peakDb >= -34 && lv.rmsDb <= -36 && lv.bedRmsDb <= -38,
      `the soundscape is quiet: peak ${lv && lv.peakDb} dBFS, RMS ${lv && lv.rmsDb} dBFS (wind alone ${lv && lv.bedRmsDb} dBFS RMS)`);
    s = await state(page);
    check(s.settings.sound === false && !a.tick, 'the brush tick stays off while the ambient sound plays');
    // the tab goes hidden: it fades out and suspends; back: it resumes and fades in
    await page.keyboard.press('Escape');
    await setVisibility(page, true);
    await sleep(1300);
    a = await amb(page);
    check(a.state === 'paused' && a.ctx === 'suspended', `a hidden tab pauses it (${a.state}, context ${a.ctx})`);
    await setVisibility(page, false);
    await sleep(250);
    a = await amb(page);
    check(a.state === 'playing' && a.ctx === 'running', `showing the tab again resumes it (${a.state}, context ${a.ctx})`);
    await sleep(1100);
    // off: it fades out, then everything is torn down and the context closed
    await openSettings(page);
    await page.locator('#sheet-settings label:has([data-set="ambient"])').click();
    a = await amb(page);
    check(!a.on && a.state === 'off' && a.ctx === null && a.fading === 1, `Ambient sound off: it fades out (${a.fading} graph fading)`);
    await sleep(1400);
    a = await amb(page);
    const closed = await page.evaluate(() => window.__acs.map(c => c.state));
    check(a.fading === 0 && closed.join() === 'closed', `…then it is torn down completely: its AudioContext is ${closed.join()}`);
    // on again, then a reload: it waits for a gesture before making any sound
    await page.locator('#sheet-settings label:has([data-set="ambient"])').click();
    await page.keyboard.press('Escape');
    await page.locator('[data-act="gallery"]:visible').first().click();
    await sleep(700);
    await page.reload();
    await page.waitForFunction(() => window.EdokuDebug);
    await settle(page, 100);
    a = await amb(page);
    check(a.on && a.state === 'waiting' && a.ctx === null && await audioCount(page) === 0, `after a reload with it on, it waits for a gesture (${a.state}, ${await audioCount(page)} contexts)`);
    await page.locator('#brand-name').click();
    await settle(page, 100);
    a = await amb(page);
    check(a.state === 'playing' && await audioCount(page) === 1, `…and the first click starts it (${a.state}, context ${a.ctx})`);
    await openSettings(page);
    await page.locator('#sheet-settings label:has([data-set="ambient"])').click();
    await page.keyboard.press('Escape');
    check(errors.length === 0, 'sounds: no console errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  }

  // --- Tap again to cross: mouse clicks with Fill cycle a cell; drags, Cross, right-click and Auto-cross as before
  {
    const { ctx, page, errors } = await newPage(browser);
    await page.goto(URL);
    await page.waitForFunction(() => window.EdokuDebug);
    await openCard(page, 't-cup');
    const click = async (r, c, button) => { const p = await center(page, r, c); await page.mouse.click(p.x, p.y, { button: button || 'left' }); };
    // off (default): a click toggles a fill; Fill on a cross does nothing
    const seqOff = [];
    for (let k = 0; k < 3; k++) { await click(5, 5); seqOff.push(await cellAt(page, 5, 5)); }
    await click(5, 6, 'right'); await click(5, 6); seqOff.push(await cellAt(page, 5, 6));
    check(seqOff.join('') === '#.#x', `off: clicks with Fill toggle a fill and never touch a cross (${seqOff.join('')})`);
    await page.evaluate(n => window.EdokuDebug.setCells('.'.repeat(n)), W * cup.h);
    await setSetting(page, 'tapcross', true);
    const u0 = (await state(page)).undo, seq = [];
    for (let k = 0; k < 3; k++) { await click(5, 5); seq.push(await cellAt(page, 5, 5)); }
    let s = await state(page);
    check(seq.join('') === '#x.' && s.undo === u0 + 3, `on: three clicks cycle the cell filled → crossed → empty, one undo step each (${seq.join('')}, ${s.undo - u0} steps)`);
    const back = [];
    for (let k = 0; k < 3; k++) { await page.locator('[data-act="undo"]:visible').first().click(); back.push(await cellAt(page, 5, 5)); }
    for (let k = 0; k < 3; k++) await page.locator('[data-act="redo"]:visible').first().click();
    check(back.join('') === 'x#.' && await cellAt(page, 5, 5) === '.', `Undo walks the cycle back one tap at a time (${back.join('')}), Redo forward again`);
    // a drag keeps the first-cell rules: from a fill it erases fills (no cross), from an empty cell it fills
    await page.evaluate(([n, W]) => { const a = '.'.repeat(n).split(''); for (let c = 0; c < 4; c++) a[6 * W + c] = '#'; window.EdokuDebug.setCells(a.join('')); }, [W * cup.h, W]);
    await mouseStroke(page, 6, 0, 6, 3);
    s = await state(page);
    check(s.cells.slice(6 * W, 6 * W + 4) === '....', `on: a drag from a filled cell still erases the fills, with no cross (${s.cells.slice(6 * W, 6 * W + 4)})`);
    await mouseStroke(page, 7, 0, 7, 2);
    s = await state(page);
    check(s.cells.slice(7 * W, 7 * W + 3) === '###', `on: a drag from an empty cell fills, its first cell too (${s.cells.slice(7 * W, 7 * W + 3)})`);
    // Cross and right-click are unchanged
    await page.locator('[data-act="tool"][data-tool="cross"]:visible').first().click();
    const xs = [];
    for (let k = 0; k < 2; k++) { await click(8, 8); xs.push(await cellAt(page, 8, 8)); }
    await page.locator('[data-act="tool"][data-tool="fill"]:visible').first().click();
    await click(7, 0, 'right');
    check(xs.join('') === 'x.' && await cellAt(page, 7, 0) === '#', `Cross toggles a cross as before, and right-click never crosses a fill (${xs.join('')})`);
    // Auto-cross: the tap that completes a line crosses the rest; the next tap (fill → cross) takes those crosses back
    const tc = tapCase(cup);
    check(!!tc, `t-cup has a one-block row for the Auto-cross check (${JSON.stringify(tc)})`);
    if (tc) {
      const sol = solutionStr(cup), n = W * cup.h;
      const before = await page.evaluate(([n, W, tc]) => {
        const a = '.'.repeat(n).split(''); for (let c = tc.c0; c < tc.c; c++) a[tc.r * W + c] = '#';
        window.EdokuDebug.setCells(a.join('')); return window.EdokuDebug.getState().cells;
      }, [n, W, tc]);
      const u1 = (await state(page)).undo;
      await click(tc.r, tc.c);
      s = await state(page);
      const want1 = Array.from(sol.slice(tc.r * W, tc.r * W + W), ch => (ch === '#' ? '#' : 'x')).join('');
      check(s.cells.slice(tc.r * W, tc.r * W + W) === want1 && s.undo === u1 + 1, `the tap that completes row ${tc.r + 1} auto-crosses the rest of it, in the same step (${s.cells.slice(tc.r * W, tc.r * W + W)})`);
      await click(tc.r, tc.c);
      s = await state(page);
      const want2 = before.slice(0, tc.r * W + tc.c) + 'x' + before.slice(tc.r * W + tc.c + 1);
      check(s.cells === want2 && s.undo === u1 + 2, `tapping it again crosses it and takes the auto-crosses back (${s.cells.slice(tc.r * W, tc.r * W + W)})`);
      await page.locator('[data-act="undo"]:visible').first().click();
      const mid = (await state(page)).cells;
      await page.locator('[data-act="undo"]:visible').first().click();
      check(mid.slice(tc.r * W, tc.r * W + W) === want1 && (await state(page)).cells === before, 'Undo restores both steps exactly, auto-crosses included');
    }
    await setSetting(page, 'tapcross', false);
    check(errors.length === 0, 'tap to cross (mouse): no console errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  }
  // the same with a finger: taps cycle, a drag fills, a long-press still crosses
  {
    const { ctx, page, errors } = await newPage(browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 });
    await page.goto(URL);
    await page.waitForFunction(() => window.EdokuDebug);
    await openCard(page, 't-cup');
    const cdp = await ctx.newCDPSession(page);
    await setSetting(page, 'tapcross', true);
    const seq = [];
    for (let k = 0; k < 3; k++) { await touchTap(page, cdp, 3, 3); seq.push(await cellAt(page, 3, 3)); }
    await touchDrag(page, cdp, 4, 0, 4, 3);
    const a = await center(page, 6, 6);
    await touch(cdp, 'touchStart', [a]); await sleep(650); await touch(cdp, 'touchEnd', []);
    const s = await state(page);
    check(seq.join('') === '#x.' && s.cells.slice(4 * W, 4 * W + 4) === '####' && s.cells[6 * W + 6] === 'x',
      `phone: taps cycle filled → crossed → empty (${seq.join('')}), a finger drag fills (${s.cells.slice(4 * W, 4 * W + 4)}), a long-press crosses (${s.cells[6 * W + 6]})`);
    check(errors.length === 0, 'tap to cross (touch): no console errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  }

  // --- Finished clues: Green numbers and a green strip for a line that matches its clue; the Walkthrough follows
  for (const scheme of ['light', 'dark']) {
    const { ctx, page, errors } = await newPage(browser, { colorScheme: scheme });
    await page.goto(URL);
    await page.waitForFunction(() => window.EdokuDebug);
    const cr = {};
    for (const bg of ['--paper-2', '--done-wash', '--wash']) cr[bg] = await contrast(page, '--done', bg);
    cr['--done-lit on --wash-strong'] = await contrast(page, '--done-lit', '--wash-strong');
    check(Object.values(cr).every(x => x >= 4.5), `${scheme}: finished numbers read at ≥4.5:1 on every clue-strip background (${JSON.stringify(cr)})`);
    // a partly finished clue must not rest on hue alone: --done stands apart from --ink in lightness too (≥2:1)
    const dv = await contrast(page, '--done', '--ink');
    check(dv >= 2, `${scheme}: --done differs from --ink in lightness, not only in hue (${dv}:1)`);
    await openSettings(page);
    await page.locator('#sheet-settings .seg label', { hasText: 'Green' }).click();
    await page.keyboard.press('Escape');
    check((await state(page)).settings.clues === 'green', `${scheme}: Finished clues → Green is saved in the settings`);
    await openCard(page, 't-cup');
    const sol = solutionStr(cup), n = W * cup.h;
    // rows 1-5 as in the solution (fills plus crosses): they match their clues; row 10 stays open
    await page.evaluate(([sol, n, W]) => { const a = '.'.repeat(n).split(''); for (let i = 0; i < 5 * W; i++) a[i] = sol[i] === '#' ? '#' : 'x'; window.EdokuDebug.setCells(a.join('')); }, [sol, n, W]);
    await page.mouse.move(5, 5); // no hover wash on the strips
    await settle(page, 60);
    const done = await page.evaluate(() => window.EdokuDebug.clueLook('row', 4)), open = await page.evaluate(() => window.EdokuDebug.clueLook('row', 9));
    check(done.full && done.strip === 'doneWash' && done.numbers.every(k => k === 'done'), `${scheme}: a row that matches its clue gets the --done-wash strip and --done numbers (${JSON.stringify(done)})`);
    check(!open.full && open.strip === 'paper2' && open.numbers.every(k => k === 'ink'), `${scheme}: an open row keeps the plain strip and --ink numbers (${JSON.stringify(open)})`);
    const px1 = await stripPixels(page, '#vp', 4, '--done'), px9 = await stripPixels(page, '#vp', 9, '--done');
    const dw = await tokenRGB(page, '--done-wash'), p2 = await tokenRGB(page, '--paper-2');
    check(near(px1.bg, dw) && px1.n > 8 && near(px9.bg, p2) && px9.n === 0, `${scheme}: the canvas paints it: row 5's strip is --done-wash with --done digits (${px1.bg} vs ${dw}, ${px1.n} px), row 10's is --paper-2 (${px9.bg})`);
    await shot(page, `adapt-green-board-${scheme}`);
    // Fade (the default look) again
    await page.evaluate(() => { const i = document.querySelector('[data-set="clues"][value="fade"]'); i.checked = true; i.dispatchEvent(new Event('change')); });
    await settle(page, 40);
    const fade = await page.evaluate(() => window.EdokuDebug.clueLook('row', 4));
    check(fade.strip === 'paper2' && fade.numbers.every(k => k === 'inkSoft'), `${scheme}: Fade: the same row has a plain strip and --ink-soft numbers (${JSON.stringify(fade)})`);
    await page.evaluate(() => { const i = document.querySelector('[data-set="clues"][value="green"]'); i.checked = true; i.dispatchEvent(new Event('change')); });
    // the Walkthrough follows the setting
    await page.evaluate(() => window.EdokuDebug.solveCurrent());
    await page.waitForSelector('#wincard:not([hidden])');
    await sleep(1300);
    await page.locator('#wc-replay').click();
    await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay');
    await settle(page, 100);
    const r0 = await page.evaluate(() => window.EdokuDebug.clueLook('row', 1, 'replay'));
    await page.locator('.rp-ctl [data-act="rp-last"]').click();
    await settle(page, 450);
    const rEnd = await page.evaluate(() => window.EdokuDebug.clueLook('row', 1, 'replay'));
    check(r0.strip === 'paper2' && r0.numbers.every(k => k === 'ink') && rEnd.full && ['doneWash', 'washStrong'].includes(rEnd.strip) && rEnd.numbers.every(k => k === (rEnd.strip === 'washStrong' ? 'doneLit' : 'done')),
      `${scheme}: the Walkthrough uses Green too: row 2 plain at the start, green once settled (${JSON.stringify(r0)} → ${JSON.stringify(rEnd)})`);
    await shot(page, `adapt-green-walkthrough-${scheme}`);
    // the step's technique pill opens that technique's lesson
    await page.locator('.rp-ctl [data-act="rp-first"]').click();
    await page.locator('.rp-ctl [data-act="rp-next"]').click();
    const st1 = (await state(page)).replay;
    await page.locator('#rp-tech').click();
    await page.waitForSelector('#sheet-lessons:not([hidden])');
    await sleep(300);
    const cur = (await page.evaluate(() => window.EdokuDebug.lessons())).filter(l => l.current);
    const inView = await page.evaluate(t => { const c = document.getElementById('lesson-' + t).getBoundingClientRect(), p = document.querySelector('#sheet-lessons .panel').getBoundingClientRect(); return c.top >= p.top - 1 && c.top < p.bottom - 60; }, st1.tech);
    check(cur.length === 1 && cur[0].tech === st1.tech && cur[0].state !== 'before' && inView && !(await state(page)).replay.playing,
      `${scheme}: the Walkthrough's "${cur[0] && cur[0].name}" pill opens that lesson, in view and playing`);
    await page.keyboard.press('Escape');
    check((await state(page)).screen === 'replay' && (await state(page)).sheet === null, `${scheme}: closing the lesson returns to the Walkthrough`);
    check(errors.length === 0, `${scheme} green: no console errors` + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  }

  // --- Techniques: one lesson per technique, in level order, worded by EdokuCore; desktop and phone, light and dark
  for (const v of [{ name: 'desktop', viewport: { width: 1280, height: 800 } }, { name: 'phone', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 }]) {
    for (const scheme of ['light', 'dark']) {
      const tag = `lessons ${v.name}-${scheme}`;
      const { ctx, page, errors } = await newPage(browser, { viewport: v.viewport, hasTouch: !!v.hasTouch, isMobile: !!v.isMobile, deviceScaleFactor: v.deviceScaleFactor || 1, colorScheme: scheme });
      await page.goto(URL);
      await page.waitForFunction(() => window.EdokuDebug && document.fonts.status === 'loaded');
      if (v.name === 'desktop' && scheme === 'light') {
        // from the help sheet: it mentions the new settings and links to the lessons
        await page.locator('#screen-gallery [data-act="help"]').click();
        const help = await textOf(page, '#sheet-help');
        check(/Tap again to cross/.test(help) && /Finished clues: Green/.test(help), 'the help sheet mentions Tap again to cross and Finished clues: Green');
        await page.locator('#sheet-help [data-act="lessons"]').click();
      } else {
        const link = page.locator('.g-foot [data-act="lessons"]');
        await link.scrollIntoViewIfNeeded();
        await link.click();
      }
      await page.waitForSelector('#sheet-lessons:not([hidden])');
      await settle(page, 250);
      const L = await page.evaluate(() => window.EdokuDebug.lessons());
      check(L.map(l => l.tech).join() === Core.TECHS.map(t => t.id).join() && L.map(l => l.level).join() === Core.TECHS.map(t => t.level).join(),
        `${tag}: one lesson per technique, in level order (${L.length})`);
      const truth = await lessonTruth(page);
      const wrong = truth.filter(t => !t.text || t.text !== t.shown || /undefined|NaN/.test(t.shown));
      check(wrong.length === 0, `${tag}: every lesson's words are EdokuCore's own (lineDeductions + explain)` + (wrong.length ? ' — ' + wrong.map(w => w.tech).join(', ') : ''));
      check(L.every(l => l.line.length >= 8 && l.line.length <= 12 && l.state === 'before' && l.shown === l.line), `${tag}: each card shows its 8-12 cell row before the step`);
      const ov = L.find(l => l.tech === 'overlap');
      check(ov && ov.clue.join() === '6' && ov.line === '........' && /^Row 1 \(clue 6\): the block of 6 leaves 2 of the 8 cells spare/.test(ov.text), `${tag}: Overlap is the classic first lesson: a block of 6 in a row of 8 ("${ov && ov.text.slice(0, 60)}…")`);
      const fit = await page.evaluate(() => {
        const p = document.querySelector('#sheet-lessons .panel');
        const over = Array.from(document.querySelectorAll('#lsn-list .lesson')).filter(c => { const g = c.querySelector('.lsn-grid').getBoundingClientRect(), r = c.getBoundingClientRect(); return g.right > r.right + 0.5 || g.width < 100; }).map(c => c.dataset.tech);
        const cells = Array.from(document.querySelectorAll('#lsn-list .lsn-grid i')).map(i => i.getBoundingClientRect().width);
        return { over, sw: p.scrollWidth <= p.clientWidth, min: Math.min(...cells), page: document.documentElement.scrollWidth <= innerWidth };
      });
      check(fit.over.length === 0 && fit.sw && fit.page && fit.min >= 16, `${tag}: every row fits its card, no sideways scroll, cells ≥ 16 px (smallest ${fit.min.toFixed(1)} px)`);
      await shot(page, `adapt-lessons-${v.name}-${scheme}`);
      // play: the settled cells grow in one after another, then the card reads "after"
      const tech = v.name === 'phone' ? 'edge-overlap' : 'overlap';
      await page.locator(`#lsn-toc [data-tech="${tech}"]`).click();
      const t0 = (await page.evaluate(() => window.EdokuDebug.lessons())).find(l => l.tech === tech);
      const anim = await page.evaluate(t => Array.from(document.querySelectorAll(`#lesson-${t} .lsn-grid i.new`)).map(i => { const cs = getComputedStyle(i, '::before'); return cs.animationName + '@' + cs.animationDelay; }), tech);
      check(t0.state === 'playing' && t0.current && anim.length === t0.cells.length && anim.every(x => /^lsn-in@/.test(x)) && anim[anim.length - 1] !== anim[0],
        `${tag}: "${t0.name}" plays: its ${anim.length} cells grow in one after another (${anim[0]} … ${anim[anim.length - 1]})`);
      await sleep(1000);
      const t1 = (await page.evaluate(() => window.EdokuDebug.lessons())).find(l => l.tech === tech), want = truth.find(t => t.tech === tech).after;
      check(t1.state === 'after' && t1.shown === want && await textOf(page, `#lesson-${tech} .lsn-play span`) === 'Show again', `${tag}: …and ends showing the step (${t1.shown}), with "Show again"`);
      await shot(page, `adapt-lessons-${v.name}-${scheme}-played`);
      await page.keyboard.press('Escape');
      check((await state(page)).sheet === null, `${tag}: Esc closes the sheet`);
      check(errors.length === 0, `${tag}: no console errors` + (errors.length ? ' — ' + errors.join(' | ') : ''));
      await ctx.close();
    }
  }
  // reduced motion: Show me shows the step at once
  {
    const { ctx, page, errors } = await newPage(browser, { reducedMotion: 'reduce' });
    await page.goto(URL);
    await page.waitForFunction(() => window.EdokuDebug);
    await page.locator('.g-foot [data-act="lessons"]').click();
    await page.locator('#lesson-deep-push .lsn-play').click();
    const l = (await page.evaluate(() => window.EdokuDebug.lessons())).find(x => x.tech === 'deep-push');
    check(l.state === 'after' && l.shown !== l.line, `reduced motion: Show me shows the step at once (${l.line} → ${l.shown})`);
    check(errors.length === 0, 'reduced motion lessons: no console errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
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
  const only = process.argv.slice(2);
  const browser = await launch();
  try {
    const want = name => !only.length || only.includes(name);
    if (want('views')) for (const v of VIEWS) for (const scheme of ['light', 'dark']) await run(browser, v, scheme);
    if (want('thumbs')) await thumbSweep(browser);
    if (want('extras')) await extras(browser);
    if (want('rewards')) await rewards(browser);
    if (want('adapt')) await adapt(browser);
  } catch (e) {
    failures++; console.log('  FAIL exception: ' + (e && e.stack || e));
  } finally {
    await browser.close();
  }
  console.log(`\n${passes} passed, ${failures} failed. Screenshots in ${path.relative(process.cwd(), OUT) || OUT}/`);
  process.exit(failures ? 1 : 0);
})();
