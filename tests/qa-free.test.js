#!/usr/bin/env node
// Adversarial QA of the free version (monetization removed) and of the adaptation on the built game
// (docs/index.html) in headless Chrome: no monetization left anywhere, English-only copy, stars, gallery filters,
// "Tap again to cross", "Finished clues: Green", the Ambient sound, the Techniques lessons and the persistent undo
// history under stress (nearly full storage + a huge history, concurrent strokes).
//   node tests/qa-free.test.js [section ...]      (build first: python3 tools/build.py)
// Sections: money english stars filters tap green ambient lessons undo layout   (default: all)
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
const solStr = id => PUZ(id).art.map(r => Array.from(r, ch => (ch === '.' ? '.' : '#')).join('')).join('');

// ---------- page instrumentation ----------
function audioSpy() {
  const AC = window.AudioContext || window.webkitAudioContext;
  window.__acs = []; window.__oscStarts = [];
  if (!AC) return;
  const Wrapped = class extends AC { constructor(...a) { super(...a); window.__acs.push(this); } };
  window.AudioContext = Wrapped; window.webkitAudioContext = Wrapped;
  const os = OscillatorNode.prototype.start;
  OscillatorNode.prototype.start = function (w) { window.__oscStarts.push({ when: +(w || 0), now: this.context.currentTime, hz: this.frequency.value }); return os.apply(this, arguments); };
}

let browser = null;
const VIEWPORTS = {
  desktop: { viewport: { width: 1366, height: 900 } },
  itch: { viewport: { width: 960, height: 640 } },
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
  phone360: { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
  phoneLand: { viewport: { width: 740, height: 360 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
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
  const errs = page.errors.filter(e => !/favicon|fonts\.g(oogleapis|static)|ERR_INTERNET_DISCONNECTED|net::ERR_NAME|net::ERR_CONN|ERR_NETWORK_CHANGED|willReadFrequently/.test(e)); // (willReadFrequently: our own getImageData readbacks)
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
async function longPress(page, cdp, r, c, ms) { const p = await center(page, r, c); await touch(cdp, 'touchStart', [p]); await sleep(ms || 650); await touch(cdp, 'touchEnd', []); await settle(page); }
const cellOf = (s, r, c) => s.cells[r * s.w + c];
async function reload(page) {
  await page.reload();
  await page.waitForFunction(() => window.EdokuDebug && window.EdokuDebug.getState().screen !== 'none');
  await settle(page, 100);
}
async function solveDebug(page) { await page.evaluate(() => window.EdokuDebug.solveCurrent()); await page.waitForSelector('#wincard:not([hidden])'); }
async function toGallery(page) { await page.evaluate(() => { location.hash = ''; }); await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'gallery'); await settle(page, 60); }
async function galleryStats(page) {
  return page.evaluate(() => ({
    total: document.querySelector('#stat-stars b').textContent,
    solvedStat: document.querySelector('#stat-solved').textContent,
    counts: Object.fromEntries(Array.from(document.querySelectorAll('#g-filter [data-count]'), e => [e.dataset.count, +e.textContent])),
    tags: Object.fromEntries(Array.from(document.querySelectorAll('.card'), b => [b.dataset.id, { n: b.querySelector('.c-tag-n').textContent, earned: b.querySelector('.c-tag').classList.contains('earned'), shown: !!b.offsetParent, state: b.querySelector('.c-state').textContent, progress: b.dataset.progress, solved: b.dataset.solved }])),
    none: !document.getElementById('g-none').hidden,
    cont: document.getElementById('continue').hidden ? null : document.getElementById('continue').textContent.replace(/\s+/g, ' ').trim(),
  }));
}
// "Solve again" through the real UI (the inline confirmation)
async function solveAgainUI(page) {
  await page.locator('[data-act="restart"]:visible').first().click();
  await page.locator('.confirm-slot[data-asking] button', { hasText: 'Yes' }).first().click();
  await settle(page, 120);
}


// =====================================================================================================
// MONEY: no monetization anywhere (copy, links, flags, data, docs, builds)
// =====================================================================================================
const MONEY_RE = /donat|support edoku|support it\b|itch_url|paid pack|paid level|paywall|monetiz|purchas|\bshop\b|premium|\bunlock|tip jar|ko-?fi|patreon|buy me|in-app|\bpay what|pricing|монетиз|донат|платн|покупк|магазин|реклам|сундук/i;
async function sectionMoney() {
  console.log('\n== monetization removed');
  const files = ['src/game.html', 'docs/index.html', 'dist/artifact.html', 'dist/itch/index.html', 'SPEC.md', 'AGENTS.md', 'tools/build.py',
    'puzzles/order.json', 'package.json', 'tests/e2e.test.js', 'tests/qa-adapt.test.js', 'tests/qa-adversarial.test.js', 'tests/qa-counter-caps.test.js']
    .concat(fs.readdirSync(path.join(ROOT, 'notes')).map(f => 'notes/' + f));
  const hits = [];
  for (const f of files) {
    const p = path.join(ROOT, f);
    if (!fs.existsSync(p)) { info(`${f}: not there (skipped)`); continue; }
    fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => { if (MONEY_RE.test(line)) hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 140)}`); });
  }
  check(hits.length === 0, `no monetization words in ${files.length} source, build, doc and test files`, hits.slice(0, 12));
  // the pack flag is gone from the data, the build and the game
  const order = JSON.parse(fs.readFileSync(path.join(ROOT, 'puzzles', 'order.json'), 'utf8'));
  check(order.categories.every(c => !('free' in c)), 'puzzles/order.json: no `free` flag on any pack');
  const game = fs.readFileSync(path.join(ROOT, 'src', 'game.html'), 'utf8');
  check(!/\.free\b|free\s*===|free\s*!==|['"]free['"]/.test(game), 'src/game.html never reads a `free` flag');
  check(!/["']free["']/.test(fs.readFileSync(path.join(ROOT, 'tools', 'build.py'), 'utf8')), 'tools/build.py writes no `free` flag');
  // the itch zip carries the same game
  const zip = path.join(ROOT, 'dist', 'edoku-itch.zip');
  if (fs.existsSync(zip)) {
    const z = fs.readFileSync(zip);
    // the zip stores index.html deflated; the build's stamp: compare its mtime with docs/index.html's source
    const zt = fs.statSync(zip).mtimeMs, st = fs.statSync(path.join(ROOT, 'src', 'game.html')).mtimeMs;
    check(zt >= st, `dist/edoku-itch.zip is not older than src/game.html (zip ${new Date(zt).toISOString()}, src ${new Date(st).toISOString()})`);
    info(`itch zip: ${z.length} bytes`);
  }
  // runtime: no links out, no pack flag in EDOKU_DATA, every pack shows (a pack marked free:false by old data too)
  const page = await newPage('desktop', { init: () => {
    let v;
    Object.defineProperty(window, 'EDOKU_DATA', { configurable: true, get: () => v, set: x => { try { x.categories[2].free = false; x.categories[1].locked = true; } catch (e) { /* ignore */ } v = x; } });
  } });
  const r = await page.evaluate(() => ({
    links: Array.from(document.querySelectorAll('a')).map(a => a.outerHTML.slice(0, 120)),
    ext: Array.from(document.querySelectorAll('[href],[src]')).map(e => e.getAttribute('href') || e.getAttribute('src')).filter(u => /^https?:/.test(u) && !/fonts\.g/.test(u)),
    packs: Array.from(document.querySelectorAll('#gallery-list .cat-title')).map(h => h.textContent),
    cards: document.querySelectorAll('.card').length, list: window.EdokuDebug.puzzles().length,
    body: document.body.innerText,
  }));
  check(r.links.length === 0 && r.ext.length === 0, `the page has no links out (anchors ${r.links.length}, external href/src ${r.ext.length})`, r);
  check(r.packs.length === 3 && r.cards === 15 && r.list === 15, `every pack and level is shown, even one that old data marks free:false (${r.packs.join(', ')}; ${r.cards} cards)`);
  // every screen and sheet: no money copy
  await open(page, 'mushroom'); await solveDebug(page); await sleep(1400);
  const texts = [await page.evaluate(() => document.body.innerText)];
  for (const id of ['settings', 'help', 'lessons']) { await page.evaluate(id => { const ov = document.getElementById('sheet-' + id); return ov; }, id); }
  texts.push(await page.evaluate(() => Array.from(document.querySelectorAll('.overlay, #wincard, .g-foot')).map(e => e.textContent).join('\n')));
  const bad = texts.join('\n').split('\n').filter(l => MONEY_RE.test(l) || /\bsupport\b|\bdonat|\bfree\b/i.test(l));
  check(bad.length === 0, 'no money copy on the gallery, the game, the win card or any sheet (incl. hidden ones)', bad.slice(0, 6));
  await closePage(page, 'money');
}


// =====================================================================================================
// ENGLISH: every player-visible string is English (CJK only in the aria-hidden decorative hanko)
// =====================================================================================================
async function sectionEnglish() {
  console.log('\n== English only');
  const built = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
  const cyr = built.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => /[Ѐ-ӿ]/.test(l));
  check(cyr.length === 0, `docs/index.html has no Cyrillic at all (${cyr.length} lines)`, cyr.slice(0, 5).map(([i, l]) => i + ': ' + l.trim().slice(0, 100)));
  const page = await newPage('desktop');
  const ALLOWED = /[\x20-\x7e ×·−–—…’“”★←→  \n\t]/;
  const scan = () => page.evaluate(allowedSrc => {
    const allowed = new RegExp(allowedSrc), out = [];
    const isHidden = el => !!el.closest('[aria-hidden="true"]');
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      if (n.parentElement.closest('script,style,svg')) continue;
      for (const ch of n.textContent) if (!allowed.test(ch)) { if (!(/[぀-鿿]/.test(ch) && isHidden(n.parentElement))) out.push({ ch, text: n.textContent.trim().slice(0, 50), hidden: isHidden(n.parentElement) }); break; }
    }
    for (const el of document.querySelectorAll('[aria-label],[title],[placeholder],[alt],[aria-description]')) for (const a of ['aria-label', 'title', 'placeholder', 'alt', 'aria-description']) {
      const v = el.getAttribute(a); if (v) for (const ch of v) if (!allowed.test(ch)) { out.push({ attr: a, v: v.slice(0, 60) }); break; }
    }
    return out;
  }, ALLOWED.source);
  const all = [];
  all.push(...await scan());
  // build everything dynamic: lessons, a game, a hint, a win, the Walkthrough, the Solver
  await page.evaluate(() => window.EdokuDebug.lessons());
  await open(page, 'turtle'); await page.focus('#vp'); await page.keyboard.press('KeyH'); await settle(page, 100);
  all.push(...await scan());
  await solveDebug(page); await sleep(1400); all.push(...await scan());
  await page.locator('#wc-replay').click(); await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay'); await settle(page, 200);
  all.push(...await scan());
  await page.goto(URL + '#solver'); await page.waitForFunction(() => window.EdokuDebug && window.EdokuDebug.getState().screen === 'solver'); await settle(page, 200);
  all.push(...await scan());
  const uniq = Array.from(new Map(all.map(x => [JSON.stringify(x), x])).values());
  check(uniq.length === 0, `no non-English characters in visible text or labels on any screen (${uniq.length})`, uniq.slice(0, 8));
  await closePage(page, 'english');
}


// =====================================================================================================
// STARS: no double award, totals after reset / "Solve again", the bonus after hints, corrupt records
// =====================================================================================================
async function sectionStars() {
  console.log('\n== stars');
  const R = id => rewardOf(id), B = id => bonusOf(id);
  // --- 1. first solve, reload during the count-up, then "Solve again" three times (with and without hints)
  {
    const page = await newPage('desktop');
    await wipe(page); await reload(page);
    await open(page, 'mushroom');
    await solveDebug(page);
    await sleep(200); // mid count-up
    let s = await state(page);
    check(s.stars.earned === R('mushroom') + B('mushroom') && s.win.first, `first solve: ${s.stars.earned} = ${R('mushroom')} + ${B('mushroom')}`);
    await reload(page);
    await toGallery(page);
    s = await state(page);
    let g = await galleryStats(page);
    info(`after a reload mid count-up: header ${g.total}`);
    check(g.total === String(R('mushroom') + B('mushroom')) && s.stars.total === R('mushroom') + B('mushroom'), `a reload during the count-up keeps exactly one award (${g.total})`);
    for (let k = 0; k < 3; k++) {
      await open(page, 'mushroom');
      await solveAgainUI(page);
      s = await state(page);
      if (k === 1) { await page.focus('#vp'); await page.keyboard.press('KeyH'); await settle(page, 60); } // a hint on the 2nd re-solve
      await solveDebug(page); await sleep(150);
      s = await state(page);
      check(s.stars.earned === R('mushroom') + B('mushroom') && s.stars.total === R('mushroom') + B('mushroom') && s.win && !s.win.first && s.win.base === 0 && s.win.bonus === 0,
        `"Solve again" #${k + 1}${k === 1 ? ' (with a hint)' : ''}: earns nothing (earned ${s.stars.earned}, total ${s.stars.total}, win ${JSON.stringify(s.win)})`);
      const note = await page.evaluate(() => [document.getElementById('wc-stars-box').hidden, document.getElementById('wc-stars-note').hidden, document.getElementById('wc-stars-note').textContent]);
      check(note[0] === true && note[1] === false && note[2] === `You earned ${R('mushroom') + B('mushroom')} stars on your first solve.`, `"Solve again" #${k + 1}: the win card says "${note[2]}"`);
    }
    await toGallery(page);
    g = await galleryStats(page);
    check(g.total === String(R('mushroom') + B('mushroom')) && g.tags.mushroom.n === String(R('mushroom') + B('mushroom')) && g.tags.mushroom.earned, `gallery after the re-solves: header ${g.total}, tag ${g.tags.mushroom.n}`);
    await closePage(page, 'stars re-solve');
  }
  // --- 2. the bonus after hints: a hint, then Reset, then a hint-free finish → no bonus; a reload right after the
  //        hint (before the debounced save) must not forget it; a later hint-free re-solve never adds it
  {
    const page = await newPage('desktop');
    await wipe(page); await reload(page);
    await open(page, 'turtle');
    await page.focus('#vp'); await page.keyboard.press('KeyH'); await settle(page, 30);
    let s = await state(page);
    check(s.hints === 1, `a hint is counted (${s.hints})`);
    await reload(page); // within the 500 ms debounce: pagehide must save it
    await open(page, 'turtle');
    s = await state(page);
    check(s.hints === 1, `a reload right after a hint keeps the hint count (${s.hints})`);
    await page.locator('[data-act="reset"]:visible').first().click().catch(() => {});
    await settle(page, 60);
    await solveDebug(page); await sleep(150);
    s = await state(page);
    check(s.stars.earned === R('turtle') && s.win.bonus === 0, `solved after a hint: ${s.stars.earned} stars, no bonus (${R('turtle')} + 0)`);
    await open(page, 'turtle'); await solveAgainUI(page); await solveDebug(page); await sleep(150);
    s = await state(page);
    check(s.stars.earned === R('turtle') && s.solved, `a later hint-free re-solve does not add the bonus (${s.stars.earned})`);
    await toGallery(page);
    const g = await galleryStats(page);
    check(g.total === String(R('turtle')) && g.tags.turtle.n === String(R('turtle')), `gallery: header ${g.total}, tag ${g.tags.turtle.n}, state "${g.tags.turtle.state}"`);
    await closePage(page, 'stars hints');
  }
  // --- 3. a hint that only flashes wrong cells also costs the bonus; Check never does
  {
    const page = await newPage('desktop');
    await wipe(page); await reload(page);
    await open(page, 'onigiri');
    await page.focus('#vp');
    for (let k = 0; k < 3; k++) { await page.locator('[data-act="check"]:visible').first().click(); await settle(page, 30); }
    await solveDebug(page); await sleep(150);
    const s = await state(page);
    check(s.stars.earned === R('onigiri') + B('onigiri'), `Check ×3 keeps the no-hints bonus (${s.stars.earned})`);
    await closePage(page, 'stars check');
  }
  // --- 4. corrupt records: never NaN, never above reward + bonus, never stars for an unsolved puzzle
  {
    const page = await newPage('desktop');
    const base = { w: 5, h: 5, cells: '', ms: 0, hints: 0, checks: 0, solved: true, done: true, best: 1000, solvedWithoutHints: false };
    const max = R('mushroom') + B('mushroom');
    const cases = [
      ['stars as a string', { stars: '59' }, R('mushroom')],
      ['stars negative', { stars: -40 }, R('mushroom')],
      ['stars huge', { stars: 1e300 }, max],
      ['stars 0.4', { stars: 0.4 }, R('mushroom')],
      ['stars 0.6 (below 1: worked out from the flags)', { stars: 0.6 }, R('mushroom')],
      ['stars null', { stars: null }, R('mushroom')],
      ['stars as an object', { stars: { valueOf: 3 } }, R('mushroom')],
      ['stars on an unsolved record', { stars: 50, solved: false, done: false }, 0],
      ['solved as a string', { stars: 5, solved: 'true' }, 0],
      ['solved as 1', { stars: 5, solved: 1 }, 0],
      ['solvedWithoutHints only', { solvedWithoutHints: true }, max],
      ['legacy record (no stars)', {}, R('mushroom')],
      ['record is an array', null, 0],
    ];
    const bad = [];
    for (const [name, patch, want] of cases) {
      await page.evaluate(([b, p]) => localStorage.setItem('edoku.v1.p.mushroom', JSON.stringify(p === null ? [1, 2, 3] : Object.assign({}, b, p))), [base, patch]);
      await reload(page);
      const g = await galleryStats(page), s = await state(page);
      const tag = g.tags.mushroom.n;
      if (s.stars.total !== want || g.total !== String(want) || !/^\d+$/.test(tag)) bad.push({ name, want, total: s.stars.total, header: g.total, tag });
    }
    check(bad.length === 0, `${cases.length} corrupt star records: the header total and the tag are sane numbers`, bad);
    await closePage(page, 'stars corrupt');
  }
  // --- 5. two tabs on the same puzzle: the tab that is behind must not wipe the other's solve (and its stars)
  {
    const ctx = await browser.newContext(VIEWPORTS.desktop);
    const A = await ctx.newPage(), Bp = await ctx.newPage();
    for (const p of [A, Bp]) { p.errors = []; await p.goto(URL); await p.waitForFunction(() => window.EdokuDebug && document.querySelector('#gallery-list .card')); }
    await wipe(A); await reload(A); await reload(Bp);
    await open(A, 'mushroom'); await open(Bp, 'mushroom');
    await click(Bp, 0, 1); // B has started an attempt
    await solveDebug(A); await sleep(200);
    const afterA = await rec(A, 'mushroom');
    await click(Bp, 0, 2); await sleep(700); // B keeps playing: its debounced save runs
    const afterB = await rec(A, 'mushroom');
    info(`after A's solve: solved ${afterA.solved}, stars ${afterA.stars}; after B kept playing: solved ${afterB.solved}, stars ${afterB.stars}`);
    check(afterB.solved === true && afterB.stars === afterA.stars, `a second tab that keeps playing the same puzzle does not wipe the first tab's solve and stars (solved ${afterB.solved}, stars ${afterB.stars})`);
    // ...and when B (which never saw A's win) solves it too, that is a re-solve: no second award, no count-up
    await solveDebug(Bp); await sleep(200);
    const winB = (await state(Bp)).win, afterB2 = await rec(A, 'mushroom');
    check(winB && !winB.first && winB.base === 0 && winB.bonus === 0 && afterB2.solved === true && afterB2.stars === afterA.stars,
      `the tab that was behind then solves it: a re-solve (win ${JSON.stringify(winB)}), stars stay ${afterB2.stars}`);
    // a gallery on screen in A shows B's writes at once (the storage event)
    await toGallery(A);
    await open(Bp, 'turtle'); await click(Bp, 0, 3); await sleep(700);
    const gA = await galleryStats(A);
    check(gA.tags.turtle.progress === 'true' && gA.counts.progress === 1, `the other tab's new attempt shows in this tab's gallery without a reload (turtle ${gA.tags.turtle.state})`);
    await ctx.close();
  }
}


// =====================================================================================================
// FILTERS: counts after solve, Reset and progress changes; keyboard; empty states
// =====================================================================================================
async function sectionFilters() {
  console.log('\n== gallery filters');
  let page = await newPage('desktop');
  await wipe(page); await reload(page);
  let g = await galleryStats(page);
  check(g.counts.all === 15 && g.counts.progress === 0 && g.counts.solved === 0 && g.cont === null, `fresh: All ${g.counts.all}, In progress ${g.counts.progress}, Solved ${g.counts.solved}`);
  // progress: a fill, then a Reset through the real UI (inline confirmation)
  await open(page, 'turtle'); await click(page, 0, 3); await toGallery(page);
  g = await galleryStats(page);
  check(g.counts.progress === 1 && g.tags.turtle.progress === 'true' && /Continue: Turtle/.test(g.cont || ''), `one fill: In progress ${g.counts.progress}, Continue "${g.cont}"`);
  await open(page, 'turtle');
  await page.locator('[data-act="reset"]:visible').first().click();
  await page.locator('.confirm-slot[data-asking] button', { hasText: 'Yes' }).first().click();
  await settle(page, 60);
  await toGallery(page);
  g = await galleryStats(page);
  check(g.counts.progress === 0 && g.cont === null && g.tags.turtle.state === 'New', `after Reset: In progress ${g.counts.progress}, Continue ${g.cont}, card "${g.tags.turtle.state}"`);
  // crosses only count as started
  await open(page, 'torii'); await click(page, 0, 4, 'right'); await toGallery(page);
  g = await galleryStats(page);
  check(g.counts.progress === 1 && g.tags.torii.state === 'Started', `crosses only: "${g.tags.torii.state}", In progress ${g.counts.progress}`);
  // solve one in progress: it moves from In progress to Solved
  await open(page, 'torii'); await solveDebug(page); await toGallery(page);
  g = await galleryStats(page);
  check(g.counts.progress === 0 && g.counts.solved === 1 && /\b1\b.*of.*15/.test(g.solvedStat), `solved: In progress ${g.counts.progress}, Solved ${g.counts.solved} ("${g.solvedStat}")`);
  // "Solve again" with only crosses: the card, the filter and the Continue chip must agree
  await open(page, 'torii'); await solveAgainUI(page);
  await click(page, 0, 4, 'right');
  await toGallery(page);
  g = await galleryStats(page);
  info(`solved, started again with a cross: card "${g.tags.torii.state}", progress ${g.tags.torii.progress}, Continue "${g.cont}"`);
  check((g.cont === null) === (g.tags.torii.progress === 'false'),
    `a solved puzzle started again with crosses only: the Continue chip ("${g.cont}") and the In progress filter (${g.tags.torii.progress}) agree`);
  // ...and with a fill: in both
  await open(page, 'torii'); await click(page, 1, 0); await toGallery(page);
  g = await galleryStats(page);
  check(g.counts.progress === 1 && g.counts.solved === 1 && g.tags.torii.progress === 'true' && g.tags.torii.solved === 'true', `a solved puzzle with a new fill counts in both In progress and Solved (${JSON.stringify(g.counts)})`);
  // keyboard: Tab to the group, arrows move the choice, the hidden cards are out of the Tab order
  await page.evaluate(() => document.querySelector('#g-filter input[value="all"]').focus());
  await page.keyboard.press('ArrowRight'); await settle(page, 60);
  let s = await state(page);
  const focus = await page.evaluate(() => document.activeElement && document.activeElement.value);
  const shown = await page.evaluate(() => Array.from(document.querySelectorAll('.card')).filter(b => b.offsetParent).map(b => b.dataset.id));
  check(s.filter === 'progress' && focus === 'progress' && shown.join() === 'torii', `ArrowRight: In progress (${s.filter}), focus on ${focus}, shows ${shown.join()}`);
  const tabs = [];
  for (let k = 0; k < 6; k++) { await page.keyboard.press('Tab'); tabs.push(await page.evaluate(() => { const a = document.activeElement; return a ? (a.dataset.id || a.dataset.act || a.id || a.tagName) : null; })); }
  check(tabs.filter(t => Model_ids.includes(t)).every(t => t === 'torii'), `Tab after the filter reaches only the shown card (${tabs.join(' → ')})`);
  await page.evaluate(() => document.querySelector('#g-filter input[value="progress"]').focus());
  await page.keyboard.press('ArrowRight'); await settle(page, 60);
  s = await state(page);
  check(s.filter === 'solved', `ArrowRight again: Solved (${s.filter})`);
  await closePage(page, 'filters');
  // empty state: the remembered filter is Solved, and nothing is solved (a fresh page with the progress wiped)
  page = await newPage('desktop');
  await wipe(page);
  await page.evaluate(() => localStorage.setItem('edoku.v1.settings', JSON.stringify({ filter: 'solved' })));
  await reload(page);
  g = await galleryStats(page);
  const noneText = await page.evaluate(() => document.getElementById('g-none-t').textContent);
  check(g.none && g.counts.solved === 0 && Object.values(g.tags).every(t => !t.shown) && /Nothing solved yet/.test(noneText), `nothing solved: the empty state "${noneText}"`);
  await page.locator('#g-none [data-act="filter-all"]').focus();
  await page.keyboard.press('Enter'); await settle(page, 60);
  s = await state(page);
  const f2 = await page.evaluate(() => document.activeElement && document.activeElement.value);
  check(s.filter === 'all' && f2 === 'all' && !(await galleryStats(page)).none, `Enter on "Show all puzzles": All, focus on the All radio (${f2})`);
  // the filter is a setting: corrupt values fall back to All
  for (const bad of ['SOLVED', 3, null, '__proto__']) {
    await page.evaluate(b => localStorage.setItem('edoku.v1.settings', JSON.stringify({ filter: b })), bad);
    await reload(page);
    s = await state(page);
    if (s.filter !== 'all') check(false, `a corrupt filter setting (${JSON.stringify(bad)}) falls back to All (${s.filter})`);
  }
  check(true, 'corrupt filter settings fall back to All');
  await closePage(page, 'filters empty state');
  // keyboard: back in the gallery after the puzzle left the filter (In progress → solved), focus must land on
  // something in view (the empty state's button, the filter), not on a hidden card, so the next Tab stays on the page
  page = await newPage('desktop');
  await wipe(page); await reload(page);
  await page.evaluate(() => { window.EdokuDebug.openPuzzle('turtle'); window.EdokuDebug.setCells('#' + '.'.repeat(99)); });
  await toGallery(page);
  await page.evaluate(() => document.querySelector('#g-filter input[value="all"]').focus());
  await page.keyboard.press('ArrowRight'); await settle(page, 60); // In progress, by keyboard
  await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'game');
  await solveDebug(page); await sleep(1300);
  await page.keyboard.press('Escape'); await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'gallery'); await settle(page, 80);
  const where = async () => page.evaluate(() => { const a = document.activeElement; return !a || a === document.body ? 'BODY' : (a.dataset.id || a.dataset.act || a.value || a.id || a.tagName) + (a.offsetParent ? '' : ' (hidden)'); });
  const f0 = await where();
  await page.keyboard.press('Tab'); await settle(page);
  const f1 = await where();
  check(f0 !== 'BODY' && !/hidden/.test(f0) && f1 !== 'BODY', `keyboard: back in the gallery with the puzzle filtered out, focus is on "${f0}" and Tab goes to "${f1}"`);
  await closePage(page, 'filters keyboard focus');
}
const Model_ids = ['mushroom', 'turtle', 'onigiri', 'torii', 'tea-cup', 'lantern', 'butterfly', 'carp-streamers', 'cat', 'bonsai', 'panda', 'fuji', 'crane', 'pagoda', 'cat-paw'];


// =====================================================================================================
// TAP AGAIN TO CROSS: drags, long-press, right-click, caps (Auto-cross), undo; mouse, touch and keyboard
// =====================================================================================================
async function sectionTap() {
  console.log('\n== tap again to cross');
  // ----- mouse (turtle: row 1 is "....##....", clue 2; row 2 "##.####.##", clue 2 4 2)
  {
    const page = await newPage('desktop');
    await wipe(page); await reload(page);
    await setSetting(page, 'tapcross', true);
    await open(page, 'turtle');
    const row = (s, r) => s.cells.slice(r * 10, r * 10 + 10);
    // a press that leaves its cell and comes back is a drag: from a fill it erases, it never crosses
    await click(page, 5, 5);
    const a = await center(page, 5, 5), b = await center(page, 5, 7);
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await settle(page);
    const mid = cellOf(await state(page), 5, 5);
    await page.mouse.move(b.x, b.y, { steps: 5 }); await page.mouse.move(a.x, a.y, { steps: 5 }); await page.mouse.up(); await settle(page);
    let s = await state(page);
    check(mid === 'x' && cellOf(s, 5, 5) === '.' && row(s, 5) === '..........', `press on a fill shows the cross (${mid}); out and back is a drag that erases (${row(s, 5)})`);
    // a long mouse press that never moves is still a click
    await click(page, 6, 6);
    const c = await center(page, 6, 6);
    await page.mouse.move(c.x, c.y); await page.mouse.down(); await sleep(900); await page.mouse.up(); await settle(page);
    s = await state(page);
    check(cellOf(s, 6, 6) === 'x', `a long mouse press without moving cycles like a click (${cellOf(s, 6, 6)})`);
    // right-click never crosses a fill, the Cross tool never cycles, the keyboard never cycles
    await click(page, 7, 3);
    await click(page, 7, 3, 'right');
    s = await state(page);
    check(cellOf(s, 7, 3) === '#', `right-click on a fill: unchanged (${cellOf(s, 7, 3)})`);
    await page.keyboard.press('2'); await click(page, 8, 0); await click(page, 8, 0); await page.keyboard.press('1');
    s = await state(page);
    check(cellOf(s, 8, 0) === '.', `the Cross tool toggles its cross, no cycle (${cellOf(s, 8, 0)})`);
    await page.focus('#vp');
    await click(page, 9, 5); // filled, cursor there
    await page.keyboard.press('ArrowRight'); // (the first arrow only shows the cursor, on the clicked cell)
    await page.keyboard.press(' '); await settle(page);
    s = await state(page);
    check(cellOf(s, 9, 5) === '.', `Space on a fill un-fills it (the keyboard does not cycle) (${cellOf(s, 9, 5)})`);
    // a double click: two taps, two steps
    const u0 = s.undo;
    const d = await center(page, 4, 4); await page.mouse.dblclick(d.x, d.y); await settle(page);
    s = await state(page);
    check(cellOf(s, 4, 4) === 'x' && s.undo === u0 + 2, `a double click: filled then crossed, two steps (${cellOf(s, 4, 4)}, +${s.undo - u0})`);
    // ----- caps: row 2 clue 2 4 2. Fill (2,3)..(2,6): a run as long as the biggest number → caps at (2,2) and (2,7)
    await page.evaluate(() => window.EdokuDebug.openPuzzle('turtle'));
    await setCells(page, '.'.repeat(100)); // one step back to empty
    await drag(page, 2, 3, 2, 6);
    s = await state(page);
    const capped = row(s, 2), autoN = s.auto;
    check(capped === '..x####x..', `four fills in "2 4 2": capped at both ends (${capped}, auto ${autoN})`);
    // tap a cell of the run: it turns into a cross, the run splits, the caps lose their reason and go
    const u1 = s.undo;
    await click(page, 2, 4);
    s = await state(page);
    check(row(s, 2) === '...#x##...' && s.undo === u1 + 1, `tapping a cell of the capped run crosses it and takes the caps back in one step (${row(s, 2)})`);
    // tap the cap position, now empty: fills, then a cross, then empty
    const seq = [];
    for (let k = 0; k < 3; k++) { await click(page, 2, 7); seq.push(cellOf(await state(page), 2, 7)); }
    check(seq.join('') === '#x.', `the old cap cell cycles # x . (${seq.join('')})`);
    for (let k = 0; k < 4; k++) await page.keyboard.press('Control+z');
    await settle(page);
    s = await state(page);
    check(row(s, 2) === '..x####x..' && s.auto === autoN, `Undo ×4 brings the capped run and Auto-cross's memory back (${row(s, 2)}, auto ${s.auto})`);
    // tapping a cap (an auto-cross) clears it; Undo makes it an auto-cross again, so un-filling the run still takes it
    await click(page, 2, 2);
    s = await state(page);
    check(cellOf(s, 2, 2) === '.' && s.auto === autoN - 1, `tapping a cap clears it (${cellOf(s, 2, 2)}, auto ${s.auto})`);
    await page.keyboard.press('Control+z'); await settle(page);
    s = await state(page);
    check(cellOf(s, 2, 2) === 'x' && s.auto === autoN, `Undo: the cap is back as Auto-cross's (auto ${s.auto})`);
    await page.keyboard.press('3'); await drag(page, 2, 3, 2, 6); await page.keyboard.press('1');
    s = await state(page);
    check(row(s, 2) === '..........', `erasing the run takes both caps away (${row(s, 2)})`);
    await closePage(page, 'tap mouse');
  }
  // ----- touch
  {
    const page = await newPage('phone');
    const cdp = await page.context().newCDPSession(page);
    await wipe(page); await reload(page);
    await setSetting(page, 'tapcross', true);
    await open(page, 'turtle');
    const row = (s, r) => s.cells.slice(r * 10, r * 10 + 10);
    await tap(page, cdp, 5, 5);
    await longPress(page, cdp, 5, 5);
    let s = await state(page);
    check(cellOf(s, 5, 5) === '#', `long-press on a fill: unchanged (Cross never over a fill) (${cellOf(s, 5, 5)})`);
    await longPress(page, cdp, 5, 6);
    s = await state(page);
    check(cellOf(s, 5, 6) === 'x', `long-press on an empty cell crosses it (${cellOf(s, 5, 6)})`);
    await longPress(page, cdp, 5, 6);
    s = await state(page);
    check(cellOf(s, 5, 6) === '.', `long-press on a cross clears it (${cellOf(s, 5, 6)})`);
    // a finger that wobbles a little inside its cell still taps
    const p = await center(page, 6, 6);
    await touch(cdp, 'touchStart', [p]); await touch(cdp, 'touchMove', [{ x: p.x + 3, y: p.y + 2 }]); await touch(cdp, 'touchMove', [{ x: p.x - 2, y: p.y + 3 }]); await sleep(60); await touch(cdp, 'touchEnd', []); await settle(page);
    s = await state(page);
    check(cellOf(s, 6, 6) === '#', `a wobbling tap still taps (${cellOf(s, 6, 6)})`);
    await tap(page, cdp, 6, 6);
    s = await state(page);
    check(cellOf(s, 6, 6) === 'x', `tap again: crossed (${cellOf(s, 6, 6)})`);
    // a drag from a fill erases fills; a drag from a cross keeps the cross and fills only empty cells
    await tap(page, cdp, 7, 2); await tap(page, cdp, 7, 3);
    const a = await center(page, 7, 2), b = await center(page, 7, 5);
    await touch(cdp, 'touchStart', [a]); for (let k = 1; k <= 6; k++) await touch(cdp, 'touchMove', [{ x: a.x + (b.x - a.x) * k / 6, y: a.y }]); await touch(cdp, 'touchEnd', []); await settle(page);
    s = await state(page);
    check(row(s, 7) === '..........', `a finger drag from a fill erases the fills, no cross (${row(s, 7)})`);
    const c0 = await center(page, 6, 6), c1 = await center(page, 6, 8);
    await touch(cdp, 'touchStart', [c0]); for (let k = 1; k <= 6; k++) await touch(cdp, 'touchMove', [{ x: c0.x + (c1.x - c0.x) * k / 6, y: c0.y }]); await touch(cdp, 'touchEnd', []); await settle(page);
    s = await state(page);
    check(row(s, 6).slice(6, 9) === 'x##', `a finger drag from a cross keeps it and fills the rest (${row(s, 6).slice(6, 9)})`);
    // two fingers during a press cancel it
    const before = (await state(page)).cells;
    const q = await center(page, 3, 3), q2 = await center(page, 3, 7);
    await touch(cdp, 'touchStart', [{ x: q.x, y: q.y, id: 0 }]); await sleep(30); await touch(cdp, 'touchStart', [{ x: q.x, y: q.y, id: 0 }, { x: q2.x, y: q2.y, id: 1 }]); await sleep(30); await touch(cdp, 'touchEnd', []); await settle(page);
    s = await state(page);
    check(s.cells === before, `a second finger turns the tap into a pinch: nothing painted`);
    await closePage(page, 'tap touch');
  }
}


// =====================================================================================================
// GREEN: "Finished clues: Green" — completion and un-completion, as the canvas paints it
// =====================================================================================================
// the strip's background as painted: a row strip at its left edge, a column strip at its top; → {px, token name}
async function stripBg(page, kind, i) {
  return page.evaluate(([kind, i]) => {
    const cv = document.querySelector('#vp [data-board="' + (kind === 'row' ? 'row-clues' : 'col-clues') + '"]'), b = cv.getBoundingClientRect(), k = cv.width / b.width;
    const p = window.EdokuDebug.cellCenter(kind === 'row' ? i : 0, kind === 'row' ? 0 : i);
    const x = kind === 'row' ? 2 : Math.round((p.x - b.left) * k), y = kind === 'row' ? Math.round((p.y - b.top) * k) : 2;
    const d = cv.getContext('2d').getImageData(x, y, 1, 1).data, px = [d[0], d[1], d[2]];
    const cs = getComputedStyle(document.documentElement), t = document.createElement('canvas').getContext('2d');
    const rgb = tok => { t.fillStyle = '#000'; t.fillStyle = cs.getPropertyValue(tok).trim(); const f = t.fillStyle; return f.startsWith('#') ? [1, 3, 5].map(j => parseInt(f.slice(j, j + 2), 16)) : f.match(/\d+/g).slice(0, 3).map(Number); };
    let best = null, bd = 1e9;
    for (const [name, tok] of [['paper2', '--paper-2'], ['doneWash', '--done-wash'], ['wash', '--wash'], ['washStrong', '--wash-strong']]) {
      const c = rgb(tok), dd = Math.abs(c[0] - px[0]) + Math.abs(c[1] - px[1]) + Math.abs(c[2] - px[2]);
      if (dd < bd) { bd = dd; best = name; }
    }
    return { px, is: bd <= 14 ? best : '?' + best + bd };
  }, [kind, i]);
}
async function sectionGreen() {
  console.log('\n== finished clues: Green');
  for (const scheme of ['light', 'dark']) {
    const page = await newPage('desktop', { scheme });
    await wipe(page); await reload(page);
    await setSetting(page, 'clues', 'green');
    await open(page, 'turtle');
    await page.mouse.move(3, 3); await settle(page, 30);
    const look = async (k, i) => { await settle(page, 30); return (await stripBg(page, k, i)).is; };
    // row 1 (clue 2) completed with a real drag; the strip turns green; Undo / Redo / Erase follow
    await drag(page, 1, 4, 1, 5); await page.mouse.move(3, 3);
    const seq = [await look('row', 1)];
    await page.keyboard.press('Control+z'); seq.push(await look('row', 1));
    await page.keyboard.press('Control+y'); seq.push(await look('row', 1));
    await page.keyboard.press('3'); await click(page, 1, 5); await page.keyboard.press('1'); await page.mouse.move(3, 3); seq.push(await look('row', 1));
    await click(page, 1, 5); await page.mouse.move(3, 3); seq.push(await look('row', 1));
    check(seq.join() === 'doneWash,paper2,doneWash,paper2,doneWash', `${scheme}: row 2's strip: complete → Undo → Redo → Erase a cell → fill it again: ${seq.join(' → ')}`);
    // the hover wash goes over it and gives way again
    const p = await center(page, 1, 1); await page.mouse.move(p.x, p.y); const hov = await look('row', 1);
    await page.mouse.move(3, 3); const after = await look('row', 1);
    check(hov === 'wash' && after === 'doneWash', `${scheme}: hovering the row: ${hov}; leaving: ${after}`);
    // a column: col 5 (clue 10) in one drag
    await drag(page, 0, 5, 9, 5); await page.mouse.move(3, 3);
    const col = await look('col', 5), col4 = await look('col', 4);
    check(col === 'doneWash' && col4 === 'paper2', `${scheme}: column 6 complete: ${col}; column 5 open: ${col4}`);
    // switching to Fade and back repaints at once
    await setSetting(page, 'clues', 'fade'); const fade = [await look('row', 1), await look('col', 5)];
    await setSetting(page, 'clues', 'green'); const green = [await look('row', 1), await look('col', 5)];
    check(fade.join() === 'paper2,paper2' && green.join() === 'doneWash,doneWash', `${scheme}: Fade → ${fade.join()}, Green → ${green.join()}`);
    // the theme switched under it: the strip follows the new THEME colours
    await page.evaluate(sc => document.documentElement.setAttribute('data-theme', sc === 'light' ? 'dark' : 'light'), scheme);
    await settle(page, 120);
    const flipped = await look('row', 1);
    check(flipped === 'doneWash', `${scheme}: after flipping the theme the green strip uses the other theme's --done-wash (${flipped})`);
    await page.evaluate(() => document.documentElement.removeAttribute('data-theme')); await settle(page, 80);
    // a hint's line keeps its own wash over the green one, and gives it back
    await page.focus('#vp'); await page.keyboard.press('KeyH'); await settle(page, 80);
    const hs = (await state(page)).hint;
    info(`${scheme}: hint on screen: ${hs && hs.text.slice(0, 60)}`);
    await page.keyboard.press('Escape'); await settle(page, 30);
    // win and re-open: every number done, nothing errors
    await solveDebug(page); await sleep(1500);
    const won = await page.evaluate(() => [window.EdokuDebug.clueLook('row', 0), window.EdokuDebug.clueLook('col', 0)]);
    info(`${scheme}: after the win: row 1 ${JSON.stringify(won[0])}, col 1 ${JSON.stringify(won[1])}`);
    check(won.every(l => l.numbers.every(k => k === 'done')), `${scheme}: after the win every number is drawn finished (--done)`);
    await page.screenshot({ path: path.join(OUT, `qa-free-green-win-${scheme}.png`) });
    await closePage(page, `green ${scheme}`);
  }
  // a line that spells its clue in the wrong place still turns green (the setting is about the clue, not the answer);
  // with "Highlight line mistakes" off a broken line's numbers are never green
  {
    const page = await newPage('desktop');
    await wipe(page); await reload(page);
    await setSetting(page, 'clues', 'green'); await setSetting(page, 'errors', false);
    await open(page, 'turtle');
    await drag(page, 1, 4, 1, 7); await page.mouse.move(3, 3); await settle(page, 30); // 4 fills for a "2"
    const l = await page.evaluate(() => window.EdokuDebug.clueLook('row', 1));
    check(!l.full && l.numbers.every(k => k !== 'done') && (await stripBg(page, 'row', 1)).is === 'paper2', `errors off: a row of 4 fills for "2" is not green (${JSON.stringify(l)})`);
    await closePage(page, 'green errors off');
  }
}


// =====================================================================================================
// AMBIENT: never without the setting; stops on hide; no AudioContext leaks; no chime pile-up
// =====================================================================================================
const amb = page => page.evaluate(() => window.EdokuDebug.ambientState());
async function setHidden(page, hidden) {
  await page.evaluate(h => {
    if (h) { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); }
    else { delete document.visibilityState; delete document.hidden; }
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}
const openCtx = page => page.evaluate(() => window.__acs.filter(c => c.state !== 'closed').length);
async function sectionAmbient() {
  console.log('\n== ambient sound');
  // --- 1. off (default, or a corrupt value): a whole session of play makes no AudioContext
  for (const raw of [undefined, 'true', 1, 'on']) {
    const page = await newPage('desktop', { init: r => { if (r !== undefined) localStorage.setItem('edoku.v1.settings', JSON.stringify({ ambient: r })); }, initArg: raw });
    await open(page, 'turtle');
    await click(page, 0, 3); await drag(page, 2, 0, 2, 4); await click(page, 5, 5, 'right');
    await page.keyboard.press('ArrowRight'); await page.keyboard.press(' ');
    await setSetting(page, 'highlight', false); await setSetting(page, 'clues', 'green'); await setSetting(page, 'tapcross', true);
    await setHidden(page, true); await setHidden(page, false);
    await page.locator('[data-act="settings"]:visible').first().click(); await page.keyboard.press('Escape');
    await toGallery(page); await page.mouse.click(10, 10);
    const a = await amb(page), n = await page.evaluate(() => window.__acs.length);
    check(n === 0 && a.state === 'off' && !a.on, `ambient ${raw === undefined ? 'unset' : 'stored as ' + JSON.stringify(raw)}: a whole session of play makes no AudioContext (${n}, ${a.state})`);
    await closePage(page, `ambient off (${JSON.stringify(raw)})`);
  }
  // --- 2. 41 fast real clicks on the switch: every context but the live one is closed soon after
  {
    const page = await newPage('desktop');
    await page.locator('[data-act="settings"]:visible').first().click();
    await page.waitForSelector('#sheet-settings:not([hidden])');
    const lab = page.locator('#sheet-settings label:has(input[data-set="ambient"])');
    for (let k = 0; k < 41; k++) await lab.click();
    await sleep(1800);
    let a = await amb(page);
    const made = await page.evaluate(() => window.__acs.length);
    check(a.on && a.state === 'playing' && await openCtx(page) === 1 && a.fading === 0, `41 toggles (${made} contexts made): ${await openCtx(page)} left open, ${a.fading} fading, state ${a.state}`);
    // hidden: paused and suspended; switched off while hidden: torn down; shown: stays off
    await setHidden(page, true); await sleep(1400);
    a = await amb(page);
    check(a.state === 'paused' && a.ctx === 'suspended', `hidden: ${a.state}, context ${a.ctx}`);
    await page.evaluate(() => { const i = document.querySelector('#sheet-settings input[data-set="ambient"]'); i.checked = false; i.dispatchEvent(new Event('change')); });
    await sleep(300);
    await setHidden(page, false); await page.mouse.click(10, 10); await sleep(300);
    a = await amb(page);
    check(a.state === 'off' && await openCtx(page) === 0, `switched off while hidden, then shown and clicked: ${a.state}, ${await openCtx(page)} open`);
    // on → hide → show quickly, ten times: one context, playing
    if (!await lab.isVisible()) { await page.locator('[data-act="settings"]:visible').first().click(); await page.waitForSelector('#sheet-settings:not([hidden])'); }
    await lab.click(); await sleep(400);
    for (let k = 0; k < 10; k++) { await setHidden(page, true); await sleep(120); await setHidden(page, false); await sleep(120); }
    await sleep(1400);
    a = await amb(page);
    check(a.state === 'playing' && a.ctx === 'running' && await openCtx(page) === 1 && Math.abs(a.gain - a.target) < 0.002, `ten quick hide/show cycles: ${a.state}, context ${a.ctx}, gain ${a.gain}, ${await openCtx(page)} open`);
    // screens: gallery, game, Walkthrough, Solver — still the one context
    await page.keyboard.press('Escape');
    await open(page, 'mushroom'); await solveDebug(page); await sleep(1300);
    await page.locator('#wc-replay').click(); await page.waitForFunction(() => window.EdokuDebug.getState().screen === 'replay');
    await page.evaluate(() => { location.hash = 'solver'; }); await sleep(300);
    await toGallery(page);
    check(await page.evaluate(() => window.__acs.length) === made + 1 && await openCtx(page) === 1, `every screen shares the one context (${await openCtx(page)} open)`);
    await closePage(page, 'ambient toggles');
  }
  // --- 3. the context is suspended from outside while the tab stays visible (iOS "interrupted", another app took
  //        the audio): no chime may queue up on the frozen clock, or they all ring at once when it resumes
  {
    const page = await newPage('desktop', { init: () => {
      localStorage.setItem('edoku.v1.settings', JSON.stringify({ ambient: true }));
      const st = window.setTimeout; window.setTimeout = function (f, ms, ...a) { if (ms >= 2000) ms = ms / 20; return st.call(this, f, ms, ...a); }; // chimes 20× sooner
    } });
    await page.mouse.click(10, 10); await sleep(800);
    let a = await amb(page);
    check(a.state === 'playing', `on after a reload: the first click starts it (${a.state})`);
    await page.evaluate(() => window.__acs[0].suspend()); await sleep(200);
    const n0 = await page.evaluate(() => window.__oscStarts.length);
    await sleep(5000); // ≈ 100 s of chime timers
    const r = await page.evaluate(n0 => {
      const ch = window.__oscStarts.slice(n0).filter(x => x.hz > 500 && x.hz < 1400); // the chimes' fundamentals
      return { ctx: window.__acs[0].state, notes: ch.length, span: ch.length ? +(Math.max(...ch.map(x => x.when)) - Math.min(...ch.map(x => x.when))).toFixed(2) : 0 };
    }, n0);
    a = await amb(page);
    info(`suspended from outside for ≈100 s (timers ×20): state ${a.state}, context ${r.ctx}, ${r.notes} chime notes scheduled within ${r.span} s of context time`);
    check(r.notes <= 3, `no chimes pile up while the context is suspended (${r.notes} notes queued for the moment it resumes)`, r);
    // the next gesture resumes it, and the chimes come back
    await page.mouse.click(10, 10); await sleep(400);
    const n1 = await page.evaluate(() => window.__oscStarts.length);
    await sleep(2500);
    const back = await page.evaluate(n1 => ({ ctx: window.__acs[0].state, notes: window.__oscStarts.slice(n1).filter(x => x.hz > 500 && x.hz < 1400).length }), n1);
    check(back.ctx === 'running' && back.notes >= 1, `a click resumes it, and the chimes ring again (${back.ctx}, ${back.notes} notes)`);
    // iOS Safari's non-standard 'interrupted' state (a call, Siri): the next gesture asks it to resume as well
    const rs = await page.evaluate(() => {
      const c = window.__acs[0]; let n = 0;
      Object.defineProperty(c, 'state', { configurable: true, get: () => 'interrupted' });
      c.resume = function () { n++; return Promise.resolve(); };
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      return n;
    });
    check(rs >= 1, `an 'interrupted' context (iOS) is resumed by the next gesture (${rs} resume calls)`);
    await page.evaluate(() => { delete window.__acs[0].state; delete window.__acs[0].resume; });
    await closePage(page, 'ambient suspended');
  }
}


// =====================================================================================================
// LESSONS: words equal the core's (worked out in node), small and landscape phones, keyboard, reduced motion
// =====================================================================================================
function lessonExamples() {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'game.html'), 'utf8');
  return JSON.parse(src.match(/const LESSON_EXAMPLES = (\{[\s\S]*?\n  \});/)[1]);
}
async function lessonFit(page) {
  return page.evaluate(() => {
    const panel = document.querySelector('#sheet-lessons .panel'), pr = panel.getBoundingClientRect(), out = { over: [], min: 1e9, sw: panel.scrollWidth <= panel.clientWidth + 1, page: document.documentElement.scrollWidth <= innerWidth + 1 };
    for (const card of document.querySelectorAll('#lsn-list .lesson')) {
      const cr = card.getBoundingClientRect(), g = card.querySelector('.lsn-grid').getBoundingClientRect(), play = card.querySelector('.lsn-play').getBoundingClientRect();
      if (g.right > cr.right + 0.5 || g.left < cr.left - 0.5 || play.right > cr.right + 0.5) out.over.push(card.dataset.tech);
      for (const c of card.querySelectorAll('.lsn-grid i')) out.min = Math.min(out.min, c.getBoundingClientRect().width);
    }
    const head = panel.querySelector('.panel-head'), close = panel.querySelector('[data-act="close"]');
    const cb = close ? close.getBoundingClientRect() : null;
    out.close = !!cb && cb.width > 0 && cb.top >= pr.top - 1 && cb.bottom <= pr.bottom + 1 && cb.right <= innerWidth + 1;
    panel.scrollTop = panel.scrollHeight; // the close button stays reachable at the bottom too (sticky head)
    const cb2 = close ? close.getBoundingClientRect() : null;
    out.closeAfterScroll = !!cb2 && cb2.top >= 0 && cb2.bottom <= innerHeight;
    panel.scrollTop = 0;
    out.panelW = Math.round(pr.width); out.vw = innerWidth;
    return out;
  });
}
async function sectionLessons() {
  console.log('\n== Techniques lessons');
  // the words, worked out in node from the examples in src/game.html, equal the cards' and are each row's easiest step
  {
    const EX = lessonExamples(), page = await newPage('desktop');
    const L = await page.evaluate(() => window.EdokuDebug.lessons());
    const bad = [];
    for (const t of Core.TECHS) {
      const ex = EX[t.id], card = L.find(l => l.tech === t.id);
      if (!ex || !card) { bad.push({ tech: t.id, missing: true }); continue; }
      const line = Array.from(ex.line, ch => (ch === '#' ? 1 : ch === 'x' ? 0 : -1));
      const res = Core.lineDeductions(ex.clue, line);
      const d = res.list.filter(x => x.tech === t.id).sort((a, b) => b.cells.length - a.cells.length)[0];
      const text = Core.explain({ kind: 'row', index: 0, clue: ex.clue, tech: t.id, info: d.info, cells: d.cells });
      if (text !== card.text) bad.push({ tech: t.id, node: text, page: card.text });
      if (res.list[0].tech !== t.id) bad.push({ tech: t.id, easiest: res.list[0].tech });
    }
    check(bad.length === 0 && L.length === Core.TECHS.length, `all ${L.length} lessons: the words equal EdokuCore's in node, and each example's easiest step is its own technique`, bad);
    await closePage(page, 'lessons words');
  }
  // small and landscape phones, light and dark
  for (const [vp, scheme] of [['phone360', 'light'], ['phone360', 'dark'], ['phoneLand', 'light'], ['itch', 'dark']]) {
    const page = await newPage(vp, { scheme });
    await page.locator('.g-foot [data-act="lessons"]').click();
    await page.waitForSelector('#sheet-lessons:not([hidden])'); await settle(page, 200);
    const f = await lessonFit(page);
    check(f.over.length === 0 && f.sw && f.page && f.min >= 14 && f.close && f.closeAfterScroll,
      `${vp} ${scheme}: every lesson row fits its card, no sideways scroll, cells ≥ 14 px (${f.min.toFixed(1)}), Close in view (panel ${f.panelW} of ${f.vw} px)`, f);
    await page.locator('#lesson-deep-push .lsn-play').click(); await sleep(1600);
    const l = (await page.evaluate(() => window.EdokuDebug.lessons())).find(x => x.tech === 'deep-push');
    check(l.state === 'after' && l.shown !== l.line, `${vp} ${scheme}: Show me plays (${l.line} → ${l.shown})`);
    await page.screenshot({ path: path.join(OUT, `qa-free-lessons-${vp}-${scheme}.png`) });
    await closePage(page, `lessons ${vp} ${scheme}`);
  }
  // keyboard: Enter on the footer link opens it with focus inside, Tab stays inside, Esc gives focus back
  {
    const page = await newPage('desktop');
    await page.locator('.g-foot [data-act="lessons"]').focus();
    await page.keyboard.press('Enter'); await page.waitForSelector('#sheet-lessons:not([hidden])'); await settle(page, 100);
    const inside = [];
    for (let k = 0; k < 40; k++) { await page.keyboard.press('Tab'); inside.push(await page.evaluate(() => !!document.activeElement.closest('#sheet-lessons'))); }
    check(inside.every(Boolean), `Tab ×40 stays inside the Techniques sheet (${inside.filter(Boolean).length}/40)`);
    await page.locator('#lsn-toc [data-tech="small-gap"]').focus(); await page.keyboard.press('Enter'); await sleep(1200);
    const L = await page.evaluate(() => window.EdokuDebug.lessons()), cur = L.filter(l => l.current);
    const fo = await page.evaluate(() => document.activeElement.closest('.lesson') && document.activeElement.closest('.lesson').dataset.tech);
    check(cur.length === 1 && cur[0].tech === 'small-gap' && cur[0].state === 'after' && fo === 'small-gap', `Enter on a chip: that lesson is current, played, and focused (${fo})`);
    await page.keyboard.press('Escape'); await settle(page, 60);
    const back = await page.evaluate(() => document.activeElement && document.activeElement.dataset.act);
    check((await state(page)).sheet === null && back === 'lessons', `Esc closes it and gives focus back to the link (${back})`);
    await closePage(page, 'lessons keyboard');
  }
  // reduced motion: no animation runs at all on any cell
  {
    const page = await newPage('phone', { reduced: true, scheme: 'dark' });
    await page.locator('.g-foot [data-act="lessons"]').click(); await page.waitForSelector('#sheet-lessons:not([hidden])');
    for (const t of ['overlap', 'deep-push', 'full-line']) await page.locator(`#lesson-${t} .lsn-play`).click();
    const r = await page.evaluate(() => ({ anims: Array.from(document.querySelectorAll('#lsn-list .lsn-grid i')).reduce((n, c) => n + c.getAnimations().filter(a => a.playState === 'running').length, 0), L: window.EdokuDebug.lessons().filter(l => ['overlap', 'deep-push', 'full-line'].includes(l.tech)).map(l => l.state) }));
    check(r.anims === 0 && r.L.every(x => x === 'after'), `reduced motion: three lessons shown at once with no running animation (${r.anims} running, ${r.L.join()})`);
    await closePage(page, 'lessons reduced');
  }
}


// =====================================================================================================
// UNDO under stress: a huge history with the shared origin nearly full; a reload during a long-press stroke
// =====================================================================================================
async function fillOrigin(page, leaveChars) {
  return page.evaluate(leave => {
    const big = 'x'.repeat(1 << 20); let i = 0;
    try { for (; i < 64; i++) localStorage.setItem('other-game.big.' + i, big); } catch (e) { /* full */ }
    let j = 0; const chunk = 'y'.repeat(4096);
    try { for (; j < 4096; j++) localStorage.setItem('other-game.small.' + j, chunk); } catch (e) { /* full */ }
    let k = 0; const tiny = 'z'.repeat(64);
    try { for (; k < 100000; k++) localStorage.setItem('other-game.tiny.' + k, tiny); } catch (e) { /* full */ }
    for (let q = 0; q < Math.ceil(leave / 4096); q++) localStorage.removeItem('other-game.small.' + (j - 1 - q));
    return { big: i, small: j, tiny: k };
  }, leaveChars);
}
const unfillOrigin = page => page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('other-game.')) localStorage.removeItem(k); });
async function saveCost(page) {
  return page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    const t = []; for (let k = 0; k < 9; k++) { const a = performance.now(); document.dispatchEvent(new Event('visibilitychange')); t.push(performance.now() - a); }
    delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange'));
    t.sort((a, b) => a - b); return { median: +t[4].toFixed(2), max: +t[8].toFixed(2) };
  });
}
// one save as the tab going hidden triggers it: its time, and the setItem tries / refusals for the record's key
async function saveTries(page, id) {
  return page.evaluate(id => {
    const key = 'edoku.v1.p.' + id, o = Storage.prototype.setItem; let n = 0, fails = 0;
    Storage.prototype.setItem = function (k, v) { if (String(k) === key) n++; try { return o.call(this, k, v); } catch (e) { if (String(k) === key) fails++; throw e; } };
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    const a = performance.now(); document.dispatchEvent(new Event('visibilitychange')); const ms = performance.now() - a;
    delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange'));
    Storage.prototype.setItem = o;
    return { ms, n, fails };
  }, id);
}
// a whole row (even k) or column (odd k) toggled as one step, the way the game stores any stroke
const bigStroke = (page, k) => page.evaluate(k => {
  const s = window.EdokuDebug.getState(), a = s.cells.split('');
  if (k % 2) { const c = (k >> 1) % s.w; for (let r = 0; r < s.h; r++) a[r * s.w + c] = a[r * s.w + c] === '#' ? '.' : '#'; }
  else { const r = (k >> 1) % s.h; for (let c = 0; c < s.w; c++) a[r * s.w + c] = a[r * s.w + c] === '#' ? '.' : '#'; }
  window.EdokuDebug.setCells(a.join(''));
}, k);
async function sectionUndo() {
  console.log('\n== persistent undo under stress');
  // --- 1. 30×25 with a growing history (under the 300-stroke cap, so every stroke makes the record longer), then
  //        another game fills the shared origin to the last byte and play goes on: the save cost, what is stored,
  //        and what a reload brings back. SPEC: the board always wins; the history is kept whole, or as many of its
  //        newest strokes as fit (not half of them because the record is a few bytes too big)
  {
    const page = await newPage('desktop');
    await wipe(page); await unfillOrigin(page); await reload(page);
    await open(page, 'cat-paw');
    for (let k = 0; k < 120; k++) await bigStroke(page, k);
    const roomy = await saveTries(page, 'cat-paw');
    const full0 = await rec(page, 'cat-paw');
    info(`room to spare: a save takes ${roomy.ms.toFixed(2)} ms; record ${JSON.stringify(full0).length} chars, ${full0.hist.u.length} strokes`);
    const f = await fillOrigin(page, 0);
    info(`origin filled by another game (no room left): ${JSON.stringify(f)}`);
    const tries = [];
    await bigStroke(page, 120); tries.push(await saveTries(page, 'cat-paw'));
    const first = await rec(page, 'cat-paw'), firstKept = first && first.hist ? first.hist.u.length : 0;
    info(`one stroke (about ${Math.round((JSON.stringify(full0).length - 800) / 120)} chars) over the room left: ${firstKept} of 121 strokes stored, in ${tries[0].n} setItem tries`);
    check(first.cells === (await state(page)).cells && firstKept >= 115, `a record just a stroke too big keeps nearly all its history (${firstKept} of 121 strokes, not half)`);
    for (let k = 121; k < 200; k++) { await bigStroke(page, k); tries.push(await saveTries(page, 'cat-paw')); }
    const ms = tries.map(t => t.ms).sort((a, b) => a - b), refused = tries.reduce((n, t) => n + t.fails, 0);
    info(`80 more strokes with no room: a save takes ${ms[40].toFixed(2)} ms median (max ${ms[79].toFixed(2)}), setItem tries per save ${[...new Set(tries.map(t => t.n))].join('/')}, ${refused} refused in all`);
    check(refused > 0, 'the full record really was refused (the fallback ran)');
    check(ms[40] < 40, `no room: a save stays cheap (${ms[40].toFixed(2)} ms median, < 40 ms)`);
    const live = await state(page), saved = await rec(page, 'cat-paw');
    const kept = saved && saved.hist ? saved.hist.u.length : 0;
    info(`stored: ${JSON.stringify(saved).length} chars, ${kept} of ${live.undo} live strokes`);
    const room = JSON.stringify(full0).length, used = JSON.stringify(saved).length;
    check(saved.cells === live.cells && kept >= 1 && kept <= live.undo && used >= room - 250,
      `no room: the latest board is stored, with the newest ${kept} of ${live.undo} strokes, as many as fit (${used} of about ${room} chars of room used)`);
    const t0 = Date.now();
    await reload(page);
    const t1 = await page.evaluate(() => { const a = performance.now(); window.EdokuDebug.openPuzzle('cat-paw'); return performance.now() - a; });
    const s = await state(page);
    info(`reload ${Date.now() - t0} ms; reopening the 30×25 with its history ${t1.toFixed(1)} ms`);
    check(s.cells === live.cells && s.undo === kept, `after a reload: the latest board, with the ${s.undo} stored strokes`);
    // every restored stroke undoes to a real earlier board
    for (let k = 0; k < s.undo; k++) await page.evaluate(() => document.querySelector('[data-act="undo"]').click());
    const e = await state(page);
    check(e.undo === 0 && e.redo === s.undo, `all ${s.undo} restored strokes undo (redo ${e.redo})`);
    await unfillOrigin(page);
    await closePage(page, 'undo full huge');
  }
  // --- 2. a reload during a long-press (cross) drag on a phone: the open stroke is dropped, board and history agree
  {
    const page = await newPage('phone');
    const cdp = await page.context().newCDPSession(page);
    await wipe(page); await reload(page);
    await open(page, 'turtle');
    await tap(page, cdp, 0, 3); await tap(page, cdp, 0, 4);
    await sleep(700);
    const a = await center(page, 5, 0), b = await center(page, 5, 4);
    await touch(cdp, 'touchStart', [a]); await sleep(650); // long-press: Cross
    for (let k = 1; k <= 4; k++) await touch(cdp, 'touchMove', [{ x: a.x + (b.x - a.x) * k / 4, y: a.y }]);
    await settle(page);
    const mid = await state(page);
    info(`mid long-press drag: row 6 ${mid.cells.slice(50, 60)}`);
    await reload(page);
    await touch(cdp, 'touchEnd', []).catch(() => {});
    await open(page, 'turtle');
    const s = await state(page);
    check(mid.cells.slice(50, 55) === 'xxxxx' && s.cells.slice(50, 60) === '..........' && s.cells.slice(0, 10) === '...##.....' && s.undo === 2,
      `a reload mid long-press drag: the open crosses are dropped, the two taps and their 2 steps are kept (${s.cells.slice(0, 10)} / ${s.cells.slice(50, 60)}, undo ${s.undo})`);
    await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z'); await settle(page);
    check((await state(page)).cells === '.'.repeat(100), 'and Undo ×2 empties the board');
    await closePage(page, 'undo long-press reload');
  }
}


// =====================================================================================================
// LAYOUT: the review's layout and contrast findings — Settings in view at 960×640, the gallery header and first cards,
// the phone star tag, the win card (no shift, no clipped button), the Techniques chips, the segmented control, contrast
// =====================================================================================================
// any CSS colour (rgb(), color(srgb …), color-mix results) → [r, g, b] as painted
const RGB_IN_PAGE = `window.__rgb = c => { const cv = document.createElement('canvas'); cv.width = cv.height = 1; const x = cv.getContext('2d', { willReadFrequently: true }); x.clearRect(0, 0, 1, 1); x.fillStyle = c; x.fillRect(0, 0, 1, 1); return Array.from(x.getImageData(0, 0, 1, 1).data.slice(0, 3)); };
window.__cr = (a, b) => { const L = c => { const [r, g, bl] = c.map(v => v / 255).map(x => (x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4))); return 0.2126 * r + 0.7152 * g + 0.0722 * bl; }; const x = L(a), y = L(b); return +((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)).toFixed(2); };
window.__tok = t => window.__rgb(getComputedStyle(document.documentElement).getPropertyValue(t).trim());`;
const SEED_ALL = ids => { for (const id of ids) localStorage.setItem('edoku.v1.p.' + id, JSON.stringify({ w: 0, h: 0, cells: '', ms: 0, hints: 0, checks: 0, solved: true, done: true, best: 60000, solvedWithoutHints: true, stars: 9999 })); };
async function sectionLayout() {
  console.log('\n== layout and contrast (review findings)');
  // --- Settings: every control in view without scrolling at 1366×900 and 960×640; on phones it scrolls, with a fade
  for (const vp of ['desktop', 'itch', 'phone', 'phone360']) for (const scheme of ['light', 'dark']) {
    const page = await newPage(vp, { scheme });
    await page.locator('#screen-gallery [data-act="settings"]').click(); await settle(page, 350);
    const r = await page.evaluate(() => {
      const pn = document.querySelector('#sheet-settings .panel'), pb = pn.getBoundingClientRect();
      const out = Array.from(document.querySelectorAll('#sheet-settings [data-set]')).filter(i => { const l = i.closest('label').getBoundingClientRect(); return l.top < pb.top || l.bottom > pb.bottom - 4; }).map(i => i.dataset.set + (i.type === 'radio' ? '=' + i.value : ''));
      return { out, scrolls: pn.scrollHeight > pn.clientHeight + 1, more: pn.hasAttribute('data-more') };
    });
    if (vp === 'desktop' || vp === 'itch') check(r.out.length === 0 && !r.scrolls && !r.more, `${vp} ${scheme}: every Settings control is in view, no scrolling (${r.out.join(', ') || 'all shown'})`);
    else {
      await page.evaluate(() => { const pn = document.querySelector('#sheet-settings .panel'); pn.scrollTop = pn.scrollHeight; }); await settle(page, 400);
      const end = await page.evaluate(() => document.querySelector('#sheet-settings .panel').hasAttribute('data-more'));
      const fade = await page.evaluate(() => getComputedStyle(document.querySelector('#sheet-settings .panel'), '::after').opacity);
      check(!r.scrolls || (r.more && !end && fade === '0'), `${vp} ${scheme}: Settings scrolls with a fade at the bottom edge while more follows (more ${r.more} → at the end ${end})`);
    }
    await closePage(page, `settings ${vp} ${scheme}`);
  }
  // --- gallery at 960×640 with a Continue chip: the whole first row of cards is in view; phones keep one stats line
  {
    const page = await newPage('itch');
    await wipe(page);
    await page.evaluate(() => { localStorage.setItem('edoku.v1.p.lantern', JSON.stringify({ w: 15, h: 15, cells: '#####' + '.'.repeat(220), ms: 1, hints: 0, checks: 0, solved: false, done: false, best: 0 })); localStorage.setItem('edoku.v1.last', '"lantern"'); });
    await reload(page);
    const g = await page.evaluate(() => { const c = document.querySelector('.card').getBoundingClientRect(); return { bottom: Math.round(c.bottom), h: innerHeight, cont: !document.getElementById('continue').hidden }; });
    check(g.cont && g.bottom <= g.h, `960×640 with a Continue chip: the first row of cards is whole in view (bottom ${g.bottom} ≤ ${g.h})`);
    await closePage(page, 'gallery itch');
  }
  for (const vp of ['phone', 'phone360']) {
    const page = await newPage(vp);
    await page.evaluate(SEED_ALL, Model_ids); await reload(page);
    const h = await page.evaluate(() => {
      const mid = e => { const b = e.getBoundingClientRect(); return (b.top + b.bottom) / 2; };
      const items = ['#stat-solved', '#stat-stars', '.g-sub [data-act="help"]', '.g-sub [data-act="settings"]'].map(s => mid(document.querySelector(s)));
      const fs = document.querySelector('.g-sub [data-act="fullscreen"]'), fb = fs.getBoundingClientRect();
      return { total: document.querySelector('#stat-stars b').textContent, spread: Math.round(Math.max(...items) - Math.min(...items)), fs: fs.hidden || (fb.right <= innerWidth && fb.top >= 0 && fb.bottom <= document.querySelector('.g-sub').getBoundingClientRect().top), sw: document.documentElement.scrollWidth <= innerWidth };
    });
    check(h.spread <= 8 && h.fs && h.sw, `${vp}: with ★ ${h.total} the stats, How to play and Settings share one line (spread ${h.spread} px), fullscreen beside the brand`);
    // the star tag stays in the thumbnail's margin: it never covers the picture
    const t = await page.evaluate(() => Array.from(document.querySelectorAll('.card')).slice(0, 4).map(b => {
      const tag = b.querySelector('.c-tag').getBoundingClientRect(), cv = b.querySelector('.thumb canvas').getBoundingClientRect(), p = window.EdokuDebug.puzzles().find(x => x.id === b.dataset.id);
      const N = cv.width, pad = N * 0.09, k = Math.min((N - 2 * pad) / p.w, (N - 2 * pad) / p.h), top = cv.top + (N - k * p.h) / 2, left = cv.left + (N - k * p.w) / 2;
      return { id: b.dataset.id, over: tag.bottom > top + 0.5 && tag.right > left + 0.5 ? +(tag.bottom - top).toFixed(1) : 0 };
    }));
    check(t.every(x => x.over === 0), `${vp}: the star tags stay off the pictures (${t.map(x => x.id + ' ' + x.over).join(', ')})`);
    await closePage(page, `gallery head ${vp}`);
  }
  // --- the win card: nothing moves while the stars count up (phone: the board keeps its height); "Solve again" fits
  for (const vp of ['desktop', 'itch', 'phone']) {
    const page = await newPage(vp);
    await wipe(page); await reload(page);
    await open(page, 'mushroom');
    await page.evaluate(() => window.EdokuDebug.solveCurrent());
    const smp = [];
    for (let k = 0; k < 36; k++) { smp.push(await page.evaluate(() => [document.getElementById('wc-next').offsetTop, Math.round(document.getElementById('vp').getBoundingClientRect().height), document.getElementById('wincard').offsetHeight])); await sleep(50); }
    const uniq = i => [...new Set(smp.map(x => x[i]))];
    check(uniq(0).length === 1 && uniq(1).length === 1 && uniq(2).length === 1, `${vp}: the win card does not shift during the count-up (Next at ${uniq(0)}, board ${uniq(1)} px, card ${uniq(2)} px)`);
    await open(page, 'turtle'); await open(page, 'mushroom'); await settle(page, 900);
    const b = await page.evaluate(() => { const x = document.querySelector('#wc-restart .btn'); return { sw: x.scrollWidth, cw: x.clientWidth }; });
    check(b.sw <= b.cw, `${vp}: "Solve again" fits its button (${b.sw} ≤ ${b.cw})`);
    await closePage(page, `win card ${vp}`);
  }
  // --- Techniques: jumping to a lesson keeps the chips in view (sticky head); on phones the row scrolls to the chip
  for (const vp of ['desktop', 'itch', 'phone']) {
    const page = await newPage(vp);
    await page.locator('#screen-gallery [data-act="lessons"]').click(); await settle(page, 300);
    const last = await page.evaluate(() => { const c = document.querySelectorAll('#lsn-toc .lsn-chip'); return c[c.length - 1].dataset.tech; });
    await page.evaluate(t => document.querySelector(`#lsn-toc [data-tech="${t}"]`).click(), last); await settle(page, 400);
    const r = await page.evaluate(t => {
      const pn = document.querySelector('#sheet-lessons .panel').getBoundingClientRect(), toc = document.getElementById('lsn-toc').getBoundingClientRect();
      const chip = document.querySelector(`#lsn-toc [data-tech="${t}"]`).getBoundingClientRect(), head = document.querySelector('#sheet-lessons .panel-head').getBoundingClientRect();
      const card = document.getElementById('lesson-' + t).getBoundingClientRect();
      return { toc: toc.top >= pn.top - 1 && toc.bottom <= pn.bottom, chip: chip.left >= toc.left - 1 && chip.right <= toc.right + 1, card: card.top >= head.bottom - 1 && card.top < pn.bottom };
    }, last);
    check(r.toc && r.chip && r.card, `${vp}: after jumping to "${last}" the chips stay in view (${r.toc}), its chip too (${r.chip}), the lesson right under them (${r.card})`);
    await closePage(page, `lessons ${vp}`);
  }
  // --- contrast of the new UI text, and the segmented control's choice against its track
  for (const scheme of ['light', 'dark']) {
    const page = await newPage('desktop', { scheme, init: SEED_ALL, initArg: ['mushroom'] });
    await page.addScriptTag({ content: RGB_IN_PAGE });
    const c = await page.evaluate(() => {
      const T = window.__tok, cr = window.__cr, col = s => window.__rgb(getComputedStyle(document.querySelector(s)).color), bg = s => window.__rgb(getComputedStyle(document.querySelector(s)).backgroundColor);
      return {
        goldOnSoft: cr(T('--gold'), T('--gold-soft')), goldOnPaper2: cr(T('--gold'), T('--paper-2')), sakuraOnPaper: cr(T('--sakura-ink'), T('--paper')), sakuraOnPaper2: cr(T('--sakura-ink'), T('--paper-2')),
        segText: cr(col('#g-filter label:nth-child(2) span'), bg('#g-filter .seg')), segCount: cr(col('#g-filter label:nth-child(2) .n'), bg('#g-filter .seg')),
        segChosen: cr(bg('#g-filter input:checked + span'), bg('#g-filter .seg')), segChosenText: cr(col('#g-filter input:checked + span'), bg('#g-filter input:checked + span')),
        earnedTag: cr(col('.card[data-id="mushroom"] .c-tag'), bg('.card[data-id="mushroom"] .c-tag')), earnedVsTag: cr(bg('.card[data-id="mushroom"] .c-tag'), bg('.card[data-id="turtle"] .c-tag')),
      };
    });
    const bad = Object.entries(c).filter(([k, v]) => v < (k === 'segChosen' || k === 'earnedVsTag' ? 3 : 4.5));
    check(bad.length === 0, `${scheme}: new UI text reaches 4.5:1, the chosen segment and an earned tag stand out at 3:1 (${JSON.stringify(c)})`);
    await closePage(page, `contrast ${scheme}`);
  }
}

// =====================================================================================================
const SECTIONS = { money: sectionMoney, english: sectionEnglish, stars: sectionStars, filters: sectionFilters, tap: sectionTap, green: sectionGreen, ambient: sectionAmbient, lessons: sectionLessons, undo: sectionUndo, layout: sectionLayout };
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
