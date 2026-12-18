#!/usr/bin/env node
// Adversarial QA of the adaptations from the teardown, on the built game (docs/index.html) in headless Chrome: the
// persistent undo history (reloads mid-stroke, a differential fuzz with reloads, a huge history, hostile records) and
// storage that throws or is nearly full.
//   node tests/qa-adapt.test.js [section ...]      (build first: python3 tools/build.py)
// Sections: undo storage   (default: all)
// A FAIL line is a finding. Exit code 1 when any check fails.
'use strict';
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
const srcOf = m => { try { const l = m.location(); return l && l.url ? ' @ ' + l.url : ''; } catch (e) { return ''; } };
const PUZ = id => JSON.parse(fs.readFileSync(path.join(ROOT, 'puzzles', id + '.json'), 'utf8'));
const STEPS = {};
function rewardOf(id) {
  if (!(id in STEPS)) { const { rows, cols } = Core.puzzleClues(PUZ(id).art); STEPS[id] = Core.solveHuman(rows, cols).steps.length; }
  return Math.round(STEPS[id] / 3) + 5;
}
const bonusOf = id => Math.ceil(rewardOf(id) * 0.25);

// ---------- page instrumentation ----------
function audioSpy() {
  const AC = window.AudioContext || window.webkitAudioContext;
  window.__acs = [];
  if (!AC) return;
  const Wrapped = class extends AC { constructor(...a) { super(...a); window.__acs.push(this); } };
  window.AudioContext = Wrapped; window.webkitAudioContext = Wrapped;
}

let browser = null;
const VIEWPORTS = {
  desktop: { viewport: { width: 1366, height: 900 } },
  itch: { viewport: { width: 960, height: 640 } },
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
  phone360: { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
};
async function newPage(vp, opts) {
  opts = opts || {};
  const ctx = await browser.newContext(Object.assign({ colorScheme: opts.scheme || 'light', reducedMotion: opts.reduced ? 'reduce' : 'no-preference' }, VIEWPORTS[vp]));
  const page = await ctx.newPage();
  page.errors = [];
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') page.errors.push(m.type() + ': ' + m.text() + srcOf(m)); });
  page.on('pageerror', e => page.errors.push('pageerror: ' + e.message));
  await page.addInitScript(audioSpy);
  if (opts.init) await page.addInitScript(opts.init, opts.initArg);
  await page.goto(URL);
  await page.waitForFunction(() => window.EdokuDebug && document.querySelector('#gallery-list .card'));
  await settle(page, 100);
  return page;
}
async function closePage(page, tag) {
  const errs = page.errors.filter(e => !/favicon|fonts\.g(oogleapis|static)|ERR_INTERNET_DISCONNECTED|net::ERR_NAME|net::ERR_CONN|ERR_NETWORK_CHANGED/.test(e));
  check(errs.length === 0, `${tag}: no console errors or warnings`, errs.slice(0, 5));
  await page.context().close();
}
async function settle(page, ms) { await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); if (ms) await sleep(ms); }
const state = page => page.evaluate(() => window.EdokuDebug.getState());
const rec = (page, id) => page.evaluate(i => { try { return JSON.parse(localStorage.getItem('edoku.v1.p.' + i)); } catch (e) { return 'THROW'; } }, id);
async function wipe(page) { await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('edoku.v1.')) localStorage.removeItem(k); }); }
async function open(page, id) { await page.evaluate(id => window.EdokuDebug.openPuzzle(id), id); await settle(page, 120); }
async function setSetting(page, key, val) {
  await page.evaluate(([k, v]) => {
    const list = document.querySelectorAll(`[data-set="${k}"]`);
    for (const i of list) { if (i.type === 'checkbox') i.checked = v; else i.checked = i.value === v; if (i.type === 'checkbox' || i.checked) i.dispatchEvent(new Event('change')); }
  }, [key, val]);
  await settle(page);
}
async function setCells(page, s) { await page.evaluate(s => window.EdokuDebug.setCells(s), s); await settle(page); }
async function at(page, r, c) {
  return page.evaluate(([r, c]) => {
    const cv = document.querySelector('#vp [data-board="cells"]'), b = cv.getBoundingClientRect(), st = window.EdokuDebug.getState();
    return { x: b.left + (c + 0.5) * b.width / st.w, y: b.top + (r + 0.5) * b.height / st.h };
  }, [r, c]);
}
const center = (page, r, c) => page.evaluate(([r, c]) => window.EdokuDebug.cellCenter(r, c), [r, c]);
async function click(page, r, c, button) { const p = await center(page, r, c); await page.mouse.click(p.x, p.y, { button: button || 'left' }); await settle(page); }
async function drag(page, r0, c0, r1, c1, opts) {
  const a = await center(page, r0, c0), b = await at(page, r1, c1);
  await page.mouse.move(a.x, a.y); await page.mouse.down(opts && opts.button ? { button: opts.button } : undefined);
  await page.mouse.move(b.x, b.y, { steps: 6 });
  if (!(opts && opts.hold)) await page.mouse.up(opts && opts.button ? { button: opts.button } : undefined);
  await settle(page);
}
async function touch(cdp, type, pts) {
  await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, i) => ({ x: p.x, y: p.y, id: p.id != null ? p.id : i, radiusX: 4, radiusY: 4, force: 1 })) });
}
async function tap(page, cdp, r, c) { const p = await center(page, r, c); await touch(cdp, 'touchStart', [p]); await sleep(40); await touch(cdp, 'touchEnd', []); await settle(page); }
const cellOf = (s, st, r, c) => s.cells[r * st.w + c];
async function reload(page) {
  await page.reload();
  await page.waitForFunction(() => window.EdokuDebug && window.EdokuDebug.getState().screen !== 'none');
  await settle(page, 100);
}
const solStr = id => PUZ(id).art.map(r => Array.from(r, ch => (ch === '.' ? '.' : '#')).join('')).join('');
async function undoBtn(page) { await page.locator('[data-act="undo"]:visible').first().click(); await settle(page); }
async function redoBtn(page) { await page.locator('[data-act="redo"]:visible').first().click(); await settle(page); }
async function solveDebug(page) { await page.evaluate(() => window.EdokuDebug.solveCurrent()); await page.waitForSelector('#wincard:not([hidden])'); }
async function toGallery(page) { await page.evaluate(() => { location.hash = ''; }); await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'gallery'); await settle(page, 60); }
async function galleryStats(page) {
  return page.evaluate(() => ({
    total: +document.querySelector('#stat-stars b').textContent,
    counts: Object.fromEntries(Array.from(document.querySelectorAll('#g-filter [data-count]'), e => [e.dataset.count, +e.textContent])),
    tags: Object.fromEntries(Array.from(document.querySelectorAll('.card'), b => [b.dataset.id, { n: +b.querySelector('.c-tag-n').textContent, earned: b.querySelector('.c-tag').classList.contains('earned'), shown: !!b.offsetParent, label: b.getAttribute('aria-label') }])),
    none: !document.getElementById('g-none').hidden,
  }));
}


// =====================================================================================================
// UNDO: persistent history across reloads
// =====================================================================================================
async function sectionUndo() {
  console.log('\n== persistent undo');
  // --- 1. reload in the middle of a mouse stroke that started on a cell the previous stroke filled
  {
    const page = await newPage('desktop');
    await wipe(page); await open(page, 'turtle');
    await click(page, 2, 2); await click(page, 5, 5); await click(page, 7, 7);
    await sleep(700); // the debounced save has run: board + 3 strokes
    let s = await state(page);
    info(`before: undo ${s.undo}, (2,2)=${cellOf(s, s, 2, 2)}`);
    // press on (7,7) (filled, so the drag erases fills) and drag to (7,9); keep the button down and reload
    await drag(page, 7, 7, 7, 9, { hold: true });
    s = await state(page);
    info(`mid-stroke: (7,7)=${cellOf(s, s, 7, 7)}, undo ${s.undo}`);
    await reload(page);
    await page.mouse.up();
    await open(page, 'turtle');
    s = await state(page);
    const r = await rec(page, 'turtle');
    info(`after reload: cells row 7 = ${s.cells.slice(70, 80)}, undo ${s.undo}, saved hist.u = ${JSON.stringify(r.hist && r.hist.u)}`);
    const consistent = (cellOf(s, s, 7, 7) === '#' && s.undo === 3) || (cellOf(s, s, 7, 7) === '.' && s.undo === 4);
    check(consistent, `reload mid-stroke: the saved board and the saved history agree (either the stroke is kept as a step, or not saved at all)`,
      { cell77: cellOf(s, s, 7, 7), undo: s.undo, hist: r.hist });
    // and Undo can still take back every earlier stroke
    for (let k = 0; k < 4; k++) await page.keyboard.press('Control+z');
    await settle(page);
    s = await state(page);
    check(s.cells === '.'.repeat(100), `reload mid-stroke: undoing everything gives the empty board back`, s.cells.replace(/(.{10})/g, '$1|'));
    await closePage(page, 'undo mid-stroke');
  }
  // --- 1b. the same with the keyboard: Space held down on a filled cell, then reload
  {
    const page = await newPage('desktop');
    await wipe(page); await open(page, 'turtle');
    await click(page, 0, 3); await click(page, 0, 4);
    await sleep(700);
    // keyboard cursor onto (0,4): focus the board, arrows
    await page.focus('#vp');
    await page.keyboard.press('ArrowRight'); // shows the cursor (on 0,4 where the last click left it)
    let s = await state(page);
    await page.keyboard.down(' ');
    await settle(page);
    const mid = await state(page);
    info(`keyboard mid-stroke: (0,4)=${cellOf(mid, mid, 0, 4)} (0,3)=${cellOf(mid, mid, 0, 3)}`);
    await reload(page);
    await page.keyboard.up(' ');
    await open(page, 'turtle');
    s = await state(page);
    const r = await rec(page, 'turtle');
    // either the un-fill of (0,4) was kept as a third step, or it was not saved at all (the two fills, 2 steps)
    const row0 = s.cells.slice(0, 10);
    check((row0 === '...#......' && s.undo === 3) || (row0 === '...##.....' && s.undo === 2),
      `keyboard stroke held across a reload: the board and its history still agree`, { row0, undo: s.undo, hist: r.hist });
    await closePage(page, 'undo keyboard mid-stroke');
  }
  // --- 1c. an Erase drag over an auto-cross, reload mid-stroke: Auto-cross's memory (G.auto) must survive
  {
    const page = await newPage('desktop');
    await wipe(page); await open(page, 'turtle');
    // row 1 "....##....", clue 2: filling (1,4),(1,5) completes it → the rest of the row is auto-crossed
    await drag(page, 1, 4, 1, 5);
    let s = await state(page);
    info(`row 1 after the fill: ${s.cells.slice(10, 20)}, auto ${s.auto}`);
    await sleep(700);
    // Erase tool, press on (1,0) (an auto-cross) and drag onto (1,1): reload while held
    await page.keyboard.press('3');
    await drag(page, 1, 0, 1, 1, { hold: true });
    await reload(page);
    await page.mouse.up();
    await open(page, 'turtle');
    s = await state(page);
    info(`after reload: row 1 ${s.cells.slice(10, 20)}, auto ${s.auto}, undo ${s.undo}`);
    // take the fill back with the Fill tool: the rest of the auto-crosses should go with it
    await page.keyboard.press('1');
    await click(page, 1, 5);
    s = await state(page);
    const row = s.cells.slice(10, 20);
    check(!/x/.test(row.slice(2)) || row.slice(2).replace(/[^x]/g, '').length === 0, `after a reload mid-Erase-drag, un-filling the block still takes Auto-cross's crosses back (row 1: ${row})`, { auto: s.auto, row });
    await closePage(page, 'undo auto mid-stroke');
  }
  // --- 2. differential fuzz: the same random mouse play with and without reloads gives the same boards and walks
  {
    const A = await newPage('desktop'), B = await newPage('desktop');
    for (const p of [A, B]) { await wipe(p); await open(p, 'turtle'); }
    const R = (() => { let s = 4242; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
    const sol = solStr('turtle');
    const bad = [];
    let ops = 0;
    for (let k = 0; k < 70; k++) {
      const x = R(), r = (R() * 10) | 0, c = (R() * 10) | 0;
      let op;
      if (x < 0.42) { // mostly right cells, so lines complete and Auto-cross acts
        let rr = r, cc = c; for (let t = 0; t < 20 && sol[rr * 10 + cc] !== '#'; t++) { rr = (R() * 10) | 0; cc = (R() * 10) | 0; }
        op = ['click', rr, cc];
      } else if (x < 0.55) op = ['right', r, c];
      else if (x < 0.68) { const h = R() < 0.5, len = 1 + ((R() * 4) | 0); op = ['drag', r, c, h ? r : Math.min(9, r + len), h ? Math.min(9, c + len) : c]; }
      else if (x < 0.84) op = ['undo'];
      else op = ['redo'];
      for (const [pg, reloads] of [[A, false], [B, true]]) {
        if (op[0] === 'click') await click(pg, op[1], op[2]);
        else if (op[0] === 'right') await click(pg, op[1], op[2], 'right');
        else if (op[0] === 'drag') await drag(pg, op[1], op[2], op[3], op[4]);
        else if (op[0] === 'undo') { await pg.keyboard.press('Control+z'); await settle(pg); }
        else { await pg.keyboard.press('Control+y'); await settle(pg); }
        if (reloads && (k % 3 === 2)) { await reload(pg); await open(pg, 'turtle'); }
      }
      ops++;
      const a = await state(A), b = await state(B);
      if (a.mode !== 'play' || b.mode !== 'play') { info(`fuzz stopped at op ${k}: a puzzle got solved`); break; }
      if (a.cells !== b.cells || a.undo !== b.undo || a.redo !== b.redo || a.auto !== b.auto) {
        bad.push({ k, op, a: [a.cells, a.undo, a.redo, a.auto], b: [b.cells, b.undo, b.redo, b.auto] });
        break;
      }
    }
    check(bad.length === 0, `fuzz: ${ops} random clicks, right-clicks, drags, undos and redos give the same board, stacks and Auto-cross memory with a reload every 3rd move`, bad[0]);
    // now walk all the way back on both (B after one more reload)
    await reload(B); await open(B, 'turtle');
    const walkA = [], walkB = [];
    for (let k = 0; k < 80; k++) { const a = await state(A); walkA.push(a.cells); if (!a.undo) break; await A.keyboard.press('Control+z'); await settle(A); }
    for (let k = 0; k < 80; k++) { const b = await state(B); walkB.push(b.cells); if (!b.undo) break; await B.keyboard.press('Control+z'); await settle(B); }
    const diff = walkA.findIndex((x, i) => x !== walkB[i]);
    check(diff < 0 && walkA.length === walkB.length, `fuzz: Undo walks back through the same ${walkA.length} boards after the reloads`, diff >= 0 ? { at: diff, a: walkA[diff], b: walkB[diff] } : { lenA: walkA.length, lenB: walkB.length });
    await closePage(A, 'undo fuzz A'); await closePage(B, 'undo fuzz B');
  }
  // --- 3. huge history on the 30×25 board: time saves and the reload
  if (!process.env.QA_SKIP_HUGE) {
    const page = await newPage('desktop');
    await wipe(page); await open(page, 'cat-paw');
    await page.evaluate(() => {
      const o = Storage.prototype.setItem; window.__sets = [];
      Storage.prototype.setItem = function (k, v) { const t = performance.now(); try { return o.call(this, k, v); } finally { if (String(k).includes('cat-paw')) window.__sets.push([performance.now() - t, String(v).length]); } };
    });
    const st = await state(page);
    // 360 full-row / full-column drags (alternating fill and erase), plus a Reset in the middle
    const t0 = Date.now();
    for (let k = 0; k < 360; k++) {
      if (k % 2 === 0) { const r = (k / 2) % st.h; await drag(page, r, 0, r, st.w - 1); }
      else { const c = ((k - 1) / 2) % st.w; await drag(page, 0, c, st.h - 1, c); }
    }
    info(`360 drags in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    // the encode on each save (saveNow) — time it directly
    const enc = await page.evaluate(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      const t = []; for (let k = 0; k < 10; k++) { const a = performance.now(); document.dispatchEvent(new Event('visibilitychange')); t.push(performance.now() - a); }
      delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange'));
      return t.sort((a, b) => a - b)[5];
    });
    await sleep(700);
    const sets = await page.evaluate(() => window.__sets.slice(-5));
    const r = await rec(page, 'cat-paw');
    const size = JSON.stringify(r).length;
    info(`record ${size} chars, hist ${r.hist ? r.hist.u.length + ' undo' : 'none'}, a save takes ~${enc.toFixed(2)} ms (visibilitychange), setItem ${JSON.stringify(sets)}`);
    check(size < 61000 && r.hist && r.hist.u.length <= 300, `huge history: the record stays under ~60 KB and 300 strokes (${size} chars, ${r.hist && r.hist.u.length} strokes)`);
    check(enc < 12, `huge history: a save (encode + setItem) takes ${enc.toFixed(2)} ms (< 12 ms)`);
    const before = (await state(page)).cells;
    await reload(page);
    const t = await page.evaluate(() => { const a = performance.now(); window.EdokuDebug.openPuzzle('cat-paw'); return performance.now() - a; });
    const s = await state(page);
    info(`reopen after reload: ${t.toFixed(1)} ms, undo ${s.undo}`);
    check(s.cells === before && s.undo === r.hist.u.length, `huge history: after a reload the board and all ${r.hist.u.length} strokes are back (${s.undo})`);
    check(t < 150, `huge history: opening the 30×25 puzzle with it takes ${t.toFixed(1)} ms (< 150 ms)`);
    // undo all the way: every step valid
    const t1 = Date.now();
    for (let k = 0; k < s.undo; k++) await page.evaluate(() => document.querySelector('[data-act="undo"]').click());
    const e = await state(page);
    info(`undid ${s.undo} strokes in ${Date.now() - t1} ms`);
    check(e.undo === 0 && e.redo === s.undo, `huge history: every restored stroke undoes (${e.redo} redo)`);
    await closePage(page, 'undo huge');
  }
  // --- 4. corrupt / mismatched / hostile records never crash, never touch the board, never resurrect wrong state
  {
    const page = await newPage('desktop');
    const W = 10, n = 100;
    const base = { w: 10, h: 10, cells: '#' + '.'.repeat(99), ms: 1000, hints: 0, checks: 0, solved: false, done: false, best: 0, solvedWithoutHints: false, stars: 0 };
    const cases = {
      'hist for a 5x5 on a 10x10 record (n mismatch)': { n: 25, u: ['s001'], r: [], a: '' },
      'u is a string': { n, u: 's001', r: [], a: '' },
      'u holds numbers/objects/null': { n, u: [1, {}, null, 's001'], r: [], a: '' },
      'uppercase base36': { n, u: ['s0A1'.toUpperCase()], r: [], a: '' },
      'index past the board': { n, u: ['sz91'], r: [], a: '' },
      'huge u array (200k)': { n, u: new Array(200000).fill('s001'), r: [], a: '' },
      'a with odd length': { n, u: ['s001'], r: [], a: '0' },
      'a marks a filled cell': { n, u: [], r: [], a: '00' },
      'a is an array': { n, u: [], r: [], a: ['00'] },
      'redo leads nowhere': { n, u: [], r: ['s0011'], a: '' },
      'hist is null': null,
      'hist is a number': 5,
      '__proto__ hist': JSON.parse('{"__proto__": {"n": 100}, "u": ["s001"]}'),
    };
    // a valid single-stroke history: cell 0 from -1 to 1 → c = ((0)*3 + 2)*4 = 8 → '8'
    const good = { n, u: ['s008'], r: [], a: '' };
    await page.evaluate(([b, g]) => localStorage.setItem('edoku.v1.p.turtle', JSON.stringify(Object.assign({}, b, { hist: g }))), [base, good]);
    await open(page, 'turtle');
    let s = await state(page);
    check(s.cells[0] === '#' && s.undo === 1, `a hand-made valid history restores (undo ${s.undo})`);
    const bad = [];
    for (const [name, h] of Object.entries(cases)) {
      await open(page, 'tea-cup'); await toGallery(page); // (leaving / switching saves the open puzzle: inject after)
      await page.evaluate(([b, h]) => localStorage.setItem('edoku.v1.p.turtle', JSON.stringify(Object.assign({}, b, { hist: h }))), [base, h]);
      const t = Date.now();
      await open(page, 'turtle');
      s = await state(page);
      if (s.cells !== base.cells || s.mode !== 'play' || (name !== 'huge u array (200k)' && s.undo !== 0 && !/u holds|__proto__/.test(name)) || Date.now() - t > 1500) bad.push({ name, cells0: s.cells.slice(0, 5), undo: s.undo, redo: s.redo, auto: s.auto, ms: Date.now() - t });
      // a click and an undo must still work
      await click(page, 9, 9); await page.keyboard.press('Control+z'); await settle(page);
      const s2 = await state(page);
      if (s2.cells !== base.cells) bad.push({ name, after: 'click+undo', cells: s2.cells });
    }
    check(bad.length === 0, `${Object.keys(cases).length} hostile histories: the board is kept, nothing bogus is restored, play continues`, bad);
    // mismatched size: a 10×10 record (with history) for the 5×5 mushroom
    await open(page, 'tea-cup'); await toGallery(page);
    await page.evaluate(([b, g]) => localStorage.setItem('edoku.v1.p.mushroom', JSON.stringify(Object.assign({}, b, { hist: g }))), [base, good]);
    await open(page, 'mushroom');
    s = await state(page);
    check(s.cells === '.'.repeat(25) && s.undo === 0, `a 10×10 record with history on the 5×5 puzzle is ignored (${s.cells}, undo ${s.undo})`);
    await closePage(page, 'undo corrupt');
  }
}


// =====================================================================================================
// STORAGE: throwing or (nearly) full localStorage — itch.io shares ONE origin between all its HTML games
// =====================================================================================================
async function sectionStorage() {
  console.log('\n== storage throwing / full');
  // --- 1. every write throws: the game keeps working from memory for the session
  {
    const page = await newPage('desktop', { init: () => {
      const o = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) { if (String(k).startsWith('edoku.v1.')) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; } return o.call(this, k, v); };
    } });
    await open(page, 'turtle');
    await click(page, 0, 3); await click(page, 0, 4); await click(page, 5, 5, 'right');
    await toGallery(page); await open(page, 'mushroom'); await click(page, 0, 1); await toGallery(page); await open(page, 'turtle');
    let s = await state(page);
    check(s.cells.slice(0, 10) === '...##.....' && s.undo === 3, `writes throw: within the session the board and its 3 strokes survive a trip to another puzzle (undo ${s.undo})`);
    await page.keyboard.press('Control+z'); await settle(page);
    s = await state(page);
    check(s.undo === 2 && s.cells[55] === '.', 'writes throw: Undo still works');
    await solveDebug(page);
    s = await state(page);
    check(s.stars.earned === rewardOf('turtle') + bonusOf('turtle'), `writes throw: the solve still earns its stars in memory (${s.stars.earned})`);
    await closePage(page, 'storage throws');
  }
  // --- 2. nearly full: another itch game filled the shared origin; there is room for a board, not for 60 KB of history
  {
    const page = await newPage('desktop');
    await wipe(page);
    const free = await page.evaluate(() => {
      // fill with another game's keys, then free ~12 000 characters
      const big = 'x'.repeat(1 << 20); let i = 0;
      try { for (; i < 64; i++) localStorage.setItem('other-game.big.' + i, big); } catch (e) { /* full */ }
      let j = 0, chunk = 'y'.repeat(4096);
      try { for (; j < 4096; j++) localStorage.setItem('other-game.small.' + j, chunk); } catch (e) { /* full */ }
      let k = 0, tiny = 'z'.repeat(64);
      try { for (; k < 100000; k++) localStorage.setItem('other-game.tiny.' + k, tiny); } catch (e) { /* full */ }
      // free 3 small chunks: room for ~12 KB
      for (let q = 0; q < 2; q++) localStorage.removeItem('other-game.small.' + (j - 1 - q));
      return { big: i, small: j, tiny: k };
    });
    info(`filled the origin: ${JSON.stringify(free)}; ~12 KB left`);
    await open(page, 'cat-paw');
    const st = await state(page);
    // a few strokes: the record fits
    for (let k = 0; k < 4; k++) await drag(page, k, 0, k, 9);
    await sleep(700);
    let r = await rec(page, 'cat-paw');
    info(`after 4 strokes: saved record ${r ? JSON.stringify(r).length + ' chars' : 'none'}`);
    // keep painting (long drags) until the history no longer fits
    for (let k = 0; k < 130; k++) { const rr = 4 + (k % 20); await drag(page, rr, 0, rr, st.w - 1); }
    await sleep(700);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    const live = await state(page);
    r = await rec(page, 'cat-paw');
    const savedFilled = r && r.cells ? (r.cells.match(/#/g) || []).length : 0;
    info(`in memory: ${live.filled} filled, ${live.undo} strokes; in localStorage: ${savedFilled} filled, record ${r ? JSON.stringify(r).length : 0} chars`);
    await reload(page);
    await open(page, 'cat-paw');
    const after = await state(page);
    const fitsBare = await page.evaluate(() => {
      // would the same record WITHOUT its history have fitted? (probe key, removed at once)
      const r = JSON.parse(localStorage.getItem('edoku.v1.p.cat-paw')); r.cells = window.EdokuDebug.getState().cells; delete r.hist;
      try { localStorage.setItem('edoku.v1.qa-probe', JSON.stringify(r)); localStorage.removeItem('edoku.v1.qa-probe'); return JSON.stringify(r).length; } catch (e) { return -1; }
    });
    info(`the live record without its history (${fitsBare} chars) ${fitsBare > 0 ? 'DOES' : 'does not'} fit in the space left`);
    check(after.cells === live.cells, `nearly full storage: after a reload the board is still there (${after.filled} of ${live.filled} filled cells came back)`, { savedRecordChars: r ? JSON.stringify(r).length : 0 });
    await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('other-game.')) localStorage.removeItem(k); });
    await closePage(page, 'storage nearly full');
  }
}


// =====================================================================================================
const SECTIONS = { undo: sectionUndo, storage: sectionStorage };
async function main() {
  const want = process.argv.slice(2);
  browser = await launch();
  try {
    for (const [name, fn] of Object.entries(SECTIONS)) if (!want.length || want.includes(name)) {
      try { await fn(); } catch (e) { check(false, `section ${name} crashed: ${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e}`); }
    }
  } finally { await browser.close(); }
  console.log(`\n${passes} passed, ${failures} failed`);
  if (failed.length) console.log('Failed:\n  ' + failed.join('\n  '));
  process.exit(failures ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(2); });
