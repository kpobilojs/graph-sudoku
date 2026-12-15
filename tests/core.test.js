#!/usr/bin/env node
// Tests for src/core.js (the human-logic solver). Plain node, no dependencies.
// Run: node tests/core.test.js        (exits non-zero on any failure)
// Env: FUZZ=<lines> to change the size of the soundness fuzz (default 60000).
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const C = require('../src/core.js');

const ROOT = path.join(__dirname, '..');
const FUZZ = +process.env.FUZZ || 60000;

let passed = 0, failed = 0;
function test(name, fn) {
  const t0 = Date.now();
  try {
    fn();
    passed++;
    console.log(`ok    ${name}  (${Date.now() - t0} ms)`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${String(e && e.stack || e).split('\n').slice(0, 8).join('\n      ')}`);
  }
}

// deterministic PRNG (mulberry32)
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const ri = (rand, n) => Math.floor(rand() * n);
const show = line => line.map(v => (v === 1 ? '#' : v === 0 ? 'x' : '.')).join('');

// A random solution line and a random partial knowledge of it (always consistent).
function randomLine(rand) {
  const n = 1 + ri(rand, 30);
  const dens = 0.15 + rand() * 0.7;
  const sol = Array.from({ length: n }, () => (rand() < dens ? 1 : 0));
  const clue = C.cluesOf(sol);
  let line;
  const style = ri(rand, 4);
  if (style === 0) { // uniform random knowledge
    const p = rand();
    line = sol.map(v => (rand() < p ? v : -1));
  } else if (style === 1) { // sparse knowledge: a few marks only
    line = sol.map(v => (rand() < 0.12 ? v : -1));
  } else if (style === 2) { // known stretches (what crossing lines tend to give)
    line = new Array(n).fill(-1);
    for (let q = ri(rand, 4); q >= 0; q--) { const a = ri(rand, n), b = Math.min(n - 1, a + ri(rand, 6)); for (let i = a; i <= b; i++) line[i] = sol[i]; }
  } else { // only filled cells known, or only crosses known
    const which = ri(rand, 2);
    line = sol.map(v => (v === which && rand() < 0.5 ? v : -1));
  }
  return { n, sol, clue, line };
}

function randomArt(rand, W, H, dens) {
  return Array.from({ length: H }, () => Array.from({ length: W }, () => (rand() < dens ? 'k' : '.')).join(''));
}

// ---------- text checks shared by several tests ----------

const LIST_RE = /\bcells? (\d+(?:–\d+)?(?:(?:, | and )\d+(?:–\d+)?)*)/g;
function mentionedCells(text) {
  const out = new Set();
  for (const m of text.matchAll(LIST_RE)) {
    for (const item of m[1].split(/, | and /)) {
      const [a, b] = item.split('–').map(Number);
      for (let x = a; x <= (b || a); x++) out.add(x);
    }
  }
  return out;
}

// Checks one step's explanation; returns a list of problems (empty when fine).
function textProblems(step, n) {
  const t = step.text, bad = [];
  const where = `${step.kind} ${step.index + 1} ${step.tech}: ${t}`;
  if (typeof t !== 'string' || !t.length) return [`no text (${step.tech})`];
  if (/undefined|NaN|null|\[object/.test(t)) bad.push('undefined/NaN/null in ' + where);
  for (const m of t.matchAll(/(\d+)–(\d+)/g)) if (+m[1] >= +m[2]) bad.push(`degenerate range ${m[0]} in ${where}`);
  const head = `${step.kind === 'row' ? 'Row' : 'Column'} ${step.index + 1} (clue ${C.clueText(step.clue)}): `;
  if (!t.startsWith(head)) bad.push('wrong head in ' + where);
  // direction words
  if (step.kind === 'row' && /\b(up|down|above|below)\b/.test(t)) bad.push('column words in a row: ' + where);
  if (step.kind === 'col' && /\b(left|right)\b/.test(t)) bad.push('row words in a column: ' + where);
  if (step.tech === 'edge-overlap' && /can't go further/.test(t)) {
    const want = step.kind === 'row' ? /further left .*further right/ : /further up .*further down/;
    if (!want.test(t)) bad.push('missing direction words: ' + where);
  }
  // singular / plural
  if (/\bcell \d+(?:–\d+|(?:, | and )\d)/.test(t)) bad.push('"cell" with several cells: ' + where);
  if (/\bcells \d+(?![\d–]|(?:, | and )\d)/.test(t)) bad.push('"cells" with one cell: ' + where);
  if (/\bcell \d+ (are|stay|get)\b/.test(t)) bad.push('singular subject, plural verb: ' + where);
  if (/\bcells \d+(?:–\d+)?(?:(?:, | and )\d+(?:–\d+)?)* (is|stays|gets)\b/.test(t)) bad.push('plural subject, singular verb: ' + where);
  if (/\b(1 cells|cells of 1)\b/.test(t)) bad.push('"1 cells": ' + where);
  // every cell number is inside the line, and every deduced cell is named in the text
  const named = mentionedCells(t);
  for (const x of named) if (x < 1 || x > n) bad.push(`cell ${x} outside 1..${n}: ${where}`);
  if (!['empty-line', 'full-line'].includes(step.tech)) {
    for (const { i } of step.cells) if (!named.has(i + 1)) { bad.push(`deduced cell ${i + 1} not named: ${where}`); break; }
  }
  // short: at most 2 sentences (3 for the rare chain explanations)
  const sentences = t.split(/[.!?](?:\s|$)/).filter(s => s.trim()).length;
  if (sentences > (step.tech === 'deep-push' ? 3 : 2)) bad.push(`${sentences} sentences: ${where}`);
  if (t.length > (step.tech === 'deep-push' ? 480 : 360)) bad.push(`too long (${t.length}): ${where}`);
  return bad;
}

// Replays a solve and checks every step against the art. Returns problems.
function replayProblems(res, bits, rows, cols) {
  const H = rows.length, W = cols.length, bad = [];
  const grid = Array.from({ length: H }, () => new Array(W).fill(-1));
  res.steps.forEach((s, k) => {
    if (!s.cells.length) bad.push(`step ${k + 1} has no cells`);
    if (!C.TECH_BY_ID[s.tech]) bad.push(`step ${k + 1}: unknown tech ${s.tech}`);
    if (s.techName !== C.TECH_BY_ID[s.tech].name || s.level !== C.TECH_BY_ID[s.tech].level) bad.push(`step ${k + 1}: techName/level`);
    for (const { r, c, v } of s.cellsRC) {
      if (grid[r][c] !== -1) bad.push(`step ${k + 1} (${s.tech}) sets a known cell r${r + 1}c${c + 1}`);
      if (bits[r][c] !== v) bad.push(`step ${k + 1} (${s.tech}) is WRONG at r${r + 1}c${c + 1}: ${s.text}`);
      grid[r][c] = v;
    }
    for (const p of textProblems(s, s.kind === 'row' ? W : H)) bad.push(`step ${k + 1}: ${p}`);
  });
  return bad;
}

function loadPuzzle(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
const PAW = loadPuzzle(path.join(__dirname, 'fixtures', 't-paw.json'));
const PAW_ROWS = '5 2 2 5/4 4 4 2 4/3 6 4 4 3/2 6 4 4 2 2/1 4 2 2 4 1/1 2 4 1/1 8 2 1/1 14 2 1/1 16 2 1/1 19 1 1/1 19 1/1 20 1/1 21 1/1 21 1/1 21 1/1 21 1/1 7 11 1/1 5 12 1/1 12 1/1 15 1/2 15 1/2 14 2/3 14 3/4 13 4/5 13 5';
const PAW_COLS = '25/4 5/3 3/2 2/1 1/2 7/4 9/6 11/6 11/4 11 4/2 12 6/12 6/3 11 7/5 10 8/5 19/3 19/19/2 19/4 18/4 18/2 18/2 17/4 16/4 12/2 7/1 3 4 1/2 2 2/3 3/4 4/25';

// ======================================================================

test('cluesOf and puzzleClues', () => {
  assert.deepStrictEqual(C.cluesOf([]), []);
  assert.deepStrictEqual(C.cluesOf([0, 0]), []);
  assert.deepStrictEqual(C.cluesOf([1, 1, 0, 1, 0, 0, 1, 1, 1]), [2, 1, 3]);
  assert.deepStrictEqual(C.cluesOf([1]), [1]);
  const p = C.puzzleClues(['.k.', 'kkk', '.k.']);
  assert.deepStrictEqual(p.rows, [[1], [3], [1]]);
  assert.deepStrictEqual(p.cols, [[1], [3], [1]]);
  assert.strictEqual(p.W, 3); assert.strictEqual(p.H, 3);
  assert.strictEqual(C.clueText([]), '0');
  assert.strictEqual(C.clueText([3, 1]), '3 1');
});

test('TECHS: unique ids, English names, levels 1-4, ordered by level', () => {
  const ids = new Set();
  let last = 0;
  for (const t of C.TECHS) {
    assert.ok(!ids.has(t.id), 'duplicate ' + t.id); ids.add(t.id);
    assert.ok(/^[A-Z][A-Za-z' ]+$/.test(t.name), 'name ' + t.name);
    assert.ok(t.level >= 1 && t.level <= 4, 'level ' + t.id);
    assert.ok(t.level >= last, 'TECHS must be ordered easiest first: ' + t.id); last = t.level;
    assert.strictEqual(C.TECH_BY_ID[t.id], t);
  }
  for (const id of ['empty-line', 'full-line', 'line-complete', 'overlap', 'unreachable', 'complete-block', 'small-gap', 'no-merge', 'edge-overlap', 'deep-push', 'wall-extend']) {
    assert.ok(ids.has(id), 'missing technique ' + id);
  }
});

test(`soundness fuzz: ${FUZZ} random lines, every deduction agrees with dpSolveLine`, () => {
  const rand = rng(20261012);
  const seen = {};
  let deductions = 0, deep = 0;
  for (let it = 0; it < FUZZ; it++) {
    const { clue, line } = randomLine(rand);
    if (line.indexOf(-1) < 0) continue;
    const dp = C.dpSolveLine(clue, line);
    assert.ok(dp, 'reference says inconsistent?! ' + clue + ' ' + show(line));
    const res = C.lineDeductions(clue, line);
    assert.ok(!res.error, `false error on a consistent line: clue ${clue} line ${show(line)}`);
    for (const d of res.list) {
      deductions++;
      seen[d.tech] = (seen[d.tech] || 0) + 1;
      assert.ok(C.TECH_BY_ID[d.tech], 'unknown tech ' + d.tech);
      assert.ok(d.cells.length > 0, 'empty deduction ' + d.tech);
      const idx = new Set();
      for (const { i, v } of d.cells) {
        assert.ok(!idx.has(i), `${d.tech} lists cell ${i} twice`); idx.add(i);
        assert.strictEqual(line[i], -1, `${d.tech} re-deduces known cell ${i}`);
        assert.ok(v === 0 || v === 1);
        assert.strictEqual(dp[i], v, `UNSOUND ${d.tech}: clue ${clue} line ${show(line)} cell ${i} -> ${v}, truth ${show(dp)}`);
      }
      if (d.tech === 'deep-push') deep++;
    }
    // the human push gives exactly the machine's extreme positions
    if (clue.length && it % 3 === 0) {
      const ex = C.pushRanges(clue, line, Infinity), br = C.blockRanges(clue, line);
      for (let j = 0; j < clue.length; j++) {
        assert.strictEqual(ex.ranges[j].minStart, br[j].minStart, `pushLeft != leftmost: ${clue} ${show(line)}`);
        assert.strictEqual(ex.ranges[j].maxStart, br[j].maxStart, `pushRight != rightmost: ${clue} ${show(line)}`);
      }
    }
  }
  for (const id of ['overlap', 'edge-overlap', 'unreachable', 'complete-block', 'small-gap', 'no-merge', 'wall-extend', 'deep-push', 'line-complete', 'full-line', 'empty-line']) {
    assert.ok(seen[id] > 0, 'the fuzz never exercised ' + id);
  }
  console.log(`      ${deductions} deductions checked (${deep} deep-push); per technique: ${JSON.stringify(seen)}`);
});

test('contradictions: lineDeductions reports an error exactly when no arrangement fits', () => {
  const rand = rng(7);
  let errors = 0;
  for (let it = 0; it < 20000; it++) {
    const n = 1 + ri(rand, 20);
    const clue = C.cluesOf(Array.from({ length: n }, () => (rand() < 0.5 ? 1 : 0)));
    const line = Array.from({ length: n }, () => { const x = rand(); return x < 0.25 ? 1 : x < 0.45 ? 0 : -1; });
    if (line.indexOf(-1) < 0) continue;
    const dp = C.dpSolveLine(clue, line);
    const res = C.lineDeductions(clue, line);
    assert.strictEqual(!!res.error, dp === null, `error flag wrong: clue ${clue} line ${show(line)}`);
    if (res.error) errors++;
  }
  assert.ok(errors > 1000, 'too few contradictions generated');
});

test('push reasons are true statements about the line (simple and exact extremes)', () => {
  const rand = rng(99);
  const blankL = (clue, j) => { let p = 0; for (let q = 0; q < j; q++) p += clue[q] + 1; return p; };
  const blankR = (clue, j, n) => { let p = n; for (let q = clue.length - 1; q > j; q--) p -= clue[q] + 1; return p - clue[j]; };
  for (let it = 0; it < 20000; it++) {
    const { n, clue, line } = randomLine(rand);
    if (!clue.length || line.indexOf(-1) < 0) continue;
    const exact = C.pushRanges(clue, line, Infinity);
    for (const depth of [1, Infinity]) {
      const pr = depth === Infinity ? exact : C.pushRanges(clue, line, depth);
      const R = pr.ranges, k = clue.length;
      R.forEach((r, j) => {
        const len = clue[j], ctx = `clue ${clue} line ${show(line)} block ${j} depth ${depth}`;
        // simple extremes are safe bounds of the exact ones
        assert.ok(r.minStart <= exact.ranges[j].minStart && r.maxStart >= exact.ranges[j].maxStart, 'not a bound: ' + ctx);
        // left side
        const L = r.whyL;
        if (L.type === 'edge') assert.strictEqual(r.minStart, blankL(clue, j), 'L edge ' + ctx);
        if (L.type === 'cross') assert.ok(line[L.cell] === 0 && L.cell === r.minStart - 1, 'L cross ' + ctx);
        if (L.type === 'touch') assert.ok(line[L.cell] === 1 && L.cell === r.minStart + len - 1, 'L touch ' + ctx);
        // "it's the last block, so it must reach the filled cell c": c filled and the block ends at or after it
        if (j === k - 1 && (L.type === 'touch' || L.type === 'pull')) assert.ok(r.minStart + len - 1 >= L.cell, 'L last ' + ctx);
        if (L.type === 'after') assert.ok(j > 0 && r.minStart === R[j - 1].minStart + clue[j - 1] + 1, 'L after ' + ctx);
        if (L.type === 'pull') {
          assert.ok(line[L.cell] === 1 && L.cell >= r.minStart && L.cell <= r.minStart + len - 1, 'L pull cell ' + ctx);
          if (L.pull.end) assert.strictEqual(j, k - 1, 'L pull end ' + ctx);
          else assert.ok(R[j + 1].minStart > L.cell, 'L pull: next block could reach ' + ctx);
          if (L.wall !== undefined) assert.ok(line[L.wall] === 0 && L.wall === r.minStart - 1, 'L wall ' + ctx);
        }
        assert.ok(L.depth <= depth, 'L depth ' + ctx);
        // right side
        const Q = r.whyR, end = r.maxEnd;
        if (Q.type === 'edge') assert.strictEqual(r.maxStart, blankR(clue, j, n), 'R edge ' + ctx);
        if (Q.type === 'cross') assert.ok(line[Q.cell] === 0 && Q.cell === end + 1, 'R cross ' + ctx);
        if (Q.type === 'touch') assert.ok(line[Q.cell] === 1 && Q.cell === r.maxStart, 'R touch ' + ctx);
        if (Q.type === 'after') assert.ok(j + 1 < k && end === R[j + 1].maxStart - 2, 'R after ' + ctx);
        if (Q.type === 'pull') {
          assert.ok(line[Q.cell] === 1 && Q.cell >= r.maxStart && Q.cell <= end, 'R pull cell ' + ctx);
          if (Q.pull.end) assert.strictEqual(j, 0, 'R pull end ' + ctx);
          else assert.ok(R[j - 1].maxEnd < Q.cell, 'R pull: previous block could reach ' + ctx);
          if (Q.wall !== undefined) assert.ok(line[Q.wall] === 0 && Q.wall === end + 1, 'R wall ' + ctx);
        }
        assert.ok(Q.depth <= depth, 'R depth ' + ctx);
      });
    }
  }
});

test('leftmost/rightmost retreat counter', () => {
  const st = {};
  // "3 1" with a filled cell that only the first block can take: block 1 must back off once
  assert.deepStrictEqual(C.leftmost([1, 3], [-1, -1, 1, 0, -1, -1, -1, -1], st), [2, 4]);
  assert.ok(st.retreats >= 1);
  const st2 = {};
  assert.deepStrictEqual(C.leftmost([2, 2], [-1, -1, -1, -1, -1, -1], st2), [0, 3]);
  assert.strictEqual(st2.retreats || 0, 0);
  assert.deepStrictEqual(C.rightmost([2, 2], [-1, -1, -1, -1, -1, -1]), [1, 4]);
  // the human push sees the same thing as one pull
  const L = C.pushLeft([1, 3], [-1, -1, 1, 0, -1, -1, -1, -1], Infinity);
  assert.deepStrictEqual(L.pos, [2, 4]);
  assert.strictEqual(L.why[0].type, 'pull');
  assert.strictEqual(L.maxPull, 1);
});

test('deep-push: chains of pulls are a separate level-4 technique', () => {
  // "2 2" on ...#.....# : the last 2 must reach cell 10, which leaves cell 4 to the first 2 (two pulls deep)
  const line = [-1, -1, -1, 1, -1, -1, -1, -1, -1, 1];
  const ex = C.pushRanges([2, 2], line, Infinity);
  assert.strictEqual(ex.maxPull, 2);
  assert.deepStrictEqual(ex.ranges.map(r => r.minStart), [2, 8]);
  const res = C.lineDeductions([2, 2], line);
  const deep = res.list.filter(d => d.tech === 'deep-push');
  assert.ok(deep.length > 0, 'expected a deep-push deduction');
  assert.strictEqual(C.TECH_BY_ID['deep-push'].level, 4);
  const st = { kind: 'row', index: 0, clue: [2, 2], tech: 'deep-push', cells: deep[0].cells, info: deep[0].info };
  st.text = C.explain(st);
  assert.ok(/pushing the blocks left/.test(st.text) && /must reach the filled cell 10/.test(st.text) && /must reach the filled cell 4/.test(st.text), st.text);
  assert.deepStrictEqual(textProblems(st, 10), []);
});

test('edge-overlap explanations state the concrete reason', () => {
  const mk = (clue, line, kind, j) => {
    const res = C.lineDeductions(clue, line);
    const d = res.list.find(x => x.tech === 'edge-overlap' && (j === undefined || x.info.block.j === j));
    assert.ok(d, 'no edge-overlap for ' + clue + ' ' + show(line));
    const st = { kind, index: 2, clue, tech: d.tech, cells: d.cells, info: d.info };
    st.text = C.explain(st);
    assert.deepStrictEqual(textProblems(st, line.length), []);
    return st.text;
  };
  // a cross stops the block on the left
  let t = mk([4], [-1, -1, 0, -1, -1, -1, -1, -1, -1, -1], 'row');
  assert.ok(/it doesn't fit left of the cross in cell 3/.test(t), t);
  // the last block has to cover a filled cell
  t = mk([4], [-1, -1, -1, -1, -1, -1, -1, 1, -1, -1], 'col');
  assert.ok(/it's the last block, so it must reach the filled cell 8/.test(t) && /further up/.test(t), t);
  // a block that would end next to a filled cell
  t = mk([4, 1], [-1, -1, -1, -1, 1, -1, -1, -1, -1], 'row', 0);
  assert.ok(/can't end directly next to the filled cell 5/.test(t), t);
  // the block after it was pushed by a cross
  t = mk([2, 3], [-1, -1, 0, -1, -1, -1, -1, -1], 'col', 0);
  assert.ok(/the block of 2 fits only in cells 1–2 \(it doesn't fit below the cross in cell 3\)/.test(t), t);
  t = mk([2, 3], [-1, 0, -1, -1, -1, -1, -1, -1, -1], 'col', 1);
  assert.ok(/further up than cells 6–8 \(the block of 2 above it ends at cell 4 at the earliest\), or further down than cells 7–9/.test(t), t);
});

test('solveHuman solves the paw reference; every step agrees with the art', () => {
  const rows = C.parseClues(PAW_ROWS), cols = C.parseClues(PAW_COLS);
  const p = C.puzzleClues(PAW.art);
  assert.deepStrictEqual(rows, p.rows, 'fixture rows differ from the transcribed clues');
  assert.deepStrictEqual(cols, p.cols, 'fixture cols differ from the transcribed clues');
  const res = C.solveHuman(rows, cols);
  assert.strictEqual(res.status, 'solved');
  assert.strictEqual(res.unknown, 0);
  const bad = replayProblems(res, p.bits, rows, cols);
  assert.deepStrictEqual(bad.slice(0, 10), []);
  assert.ok(C.checkWin(rows, cols, res.grid));
  const d = C.difficulty(res, 30, 25);
  assert.ok(d >= 4 && d <= 5, 'paw difficulty ' + d);
  console.log(`      ${res.steps.length} steps, difficulty ${d}, ${JSON.stringify(res.techCounts)}`);
});

test('test fixtures (tests/fixtures/*.json) solve cleanly', () => {
  const dir = path.join(__dirname, 'fixtures');
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
    const p = loadPuzzle(path.join(dir, f));
    const { rows, cols, bits, W, H } = C.puzzleClues(p.art);
    const res = C.solveHuman(rows, cols);
    assert.strictEqual(res.status, 'solved', f);
    assert.deepStrictEqual(replayProblems(res, bits, rows, cols).slice(0, 5), [], f);
    const d = C.difficulty(res, W, H);
    if (W * H <= 25) assert.strictEqual(d, 1, `${f}: a 5x5 must be difficulty 1`);
    if (W * H <= 100) assert.ok(d <= 2, `${f}: a 10x10 must be difficulty 1-2, got ${d}`);
  }
});

test('every puzzles/*.json is solved by the human solver, every step matching the art', () => {
  const dir = path.join(ROOT, 'puzzles');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.json') && f !== 'order.json') : [];
  const problems = [];
  for (const f of files) {
    let p;
    try { p = loadPuzzle(path.join(dir, f)); } catch (e) { problems.push(`${f}: bad JSON`); continue; }
    if (!Array.isArray(p.art) || !p.art.length) { problems.push(`${f}: no art`); continue; }
    const { rows, cols, bits, W, H } = C.puzzleClues(p.art);
    const res = C.solveHuman(rows, cols);
    if (res.status !== 'solved') { problems.push(`${f}: ${res.status} with ${res.unknown} unknown cells`); continue; }
    for (const b of replayProblems(res, bits, rows, cols).slice(0, 3)) problems.push(`${f}: ${b}`);
    const d = C.difficulty(res, W, H);
    if (!(d >= 1 && d <= 5)) problems.push(`${f}: difficulty ${d}`);
  }
  console.log(`      ${files.length} puzzle file(s) checked`);
  assert.deepStrictEqual(problems, []);
});

test('random solvable boards: steps sound, explanations clean', () => {
  const rand = rng(4242);
  let boards = 0, steps = 0;
  const techs = {};
  const sizes = [[5, 5], [8, 6], [10, 10], [15, 15], [20, 15], [25, 20]];
  for (let it = 0; boards < 60 && it < 400; it++) {
    const [W, H] = sizes[it % sizes.length];
    const art = randomArt(rand, W, H, 0.45 + rand() * 0.25);
    const { rows, cols, bits } = C.puzzleClues(art);
    const res = C.solveHuman(rows, cols);
    // sound even when stuck: every step must match the (one) art it came from... unless the clues allow
    // another picture. Only solved boards have a unique answer, so check those.
    if (res.status !== 'solved') { assert.notStrictEqual(res.status, 'contradiction', 'contradiction on real clues'); continue; }
    boards++; steps += res.steps.length;
    for (const s of res.steps) techs[s.tech] = (techs[s.tech] || 0) + 1;
    assert.deepStrictEqual(replayProblems(res, bits, rows, cols).slice(0, 5), [], art.join('/'));
  }
  assert.ok(boards >= 40, 'too few solvable boards: ' + boards);
  console.log(`      ${boards} boards, ${steps} steps: ${JSON.stringify(techs)}`);
});

test('explanation texts for every technique on random lines', () => {
  const rand = rng(31337);
  const count = {};
  for (let it = 0; it < 30000; it++) {
    const { n, clue, line } = randomLine(rand);
    if (line.indexOf(-1) < 0) continue;
    const res = C.lineDeductions(clue, line);
    for (const d of res.list) {
      const kind = rand() < 0.5 ? 'row' : 'col';
      const st = { kind, index: ri(rand, 30), clue, tech: d.tech, cells: d.cells, info: d.info };
      st.text = C.explain(st);
      const bad = textProblems(st, n);
      assert.deepStrictEqual(bad, [], `clue ${clue} line ${show(line)}`);
      count[d.tech] = (count[d.tech] || 0) + 1;
    }
  }
  for (const t of C.TECHS) assert.ok(count[t.id] > 0, 'no text checked for ' + t.id);
});

test('nextStep: error on a broken line, null when solved, cache gives the same step', () => {
  const rows = [[1], [3], [1]], cols = [[1], [3], [1]];
  const blank = [[-1, -1, -1], [-1, -1, -1], [-1, -1, -1]];
  const cache = new Map();
  const a = C.nextStep(rows, cols, blank, cache), b = C.nextStep(rows, cols, blank, cache), c = C.nextStep(rows, cols, blank);
  assert.ok(a && !a.error);
  assert.deepStrictEqual([a.kind, a.index, a.tech, a.text], [b.kind, b.index, b.tech, b.text]);
  assert.deepStrictEqual([a.kind, a.index, a.tech, a.text], [c.kind, c.index, c.tech, c.text]);
  for (const key of ['kind', 'index', 'clue', 'tech', 'techName', 'level', 'cells', 'cellsRC', 'text']) assert.ok(key in a, 'step lacks ' + key);
  const wrong = [[1, 1, -1], [-1, -1, -1], [-1, -1, -1]]; // row 1 has a run of 2, clue says 1
  const e = C.nextStep(rows, cols, wrong);
  assert.ok(e && e.error && e.kind === 'row' && e.index === 0, JSON.stringify(e));
  const solved = [[0, 1, 0], [1, 1, 1], [0, 1, 0]];
  assert.strictEqual(C.nextStep(rows, cols, solved), null);
  assert.ok(C.checkWin(rows, cols, solved));
  assert.ok(!C.checkWin(rows, cols, wrong));
  // solveHuman from a start grid, and status for impossible clues
  const r2 = C.solveHuman(rows, cols, [[0, 1, 0], [-1, -1, -1], [-1, -1, -1]]);
  assert.strictEqual(r2.status, 'solved');
  assert.strictEqual(C.solveHuman([[2], [1]], [[1], [1]]).status, 'contradiction');
  // ambiguous clues: logic gets stuck, never guesses
  const r3 = C.solveHuman([[1], [1]], [[1], [1]]);
  assert.strictEqual(r3.status, 'stuck');
  assert.strictEqual(r3.unknown, 4);
});

test('solveHuman takes exactly the steps that repeated nextStep calls give (the hint path)', () => {
  const rand = rng(77);
  const boards = [C.puzzleClues(PAW.art)];
  for (let it = 0; boards.length < 8 && it < 100; it++) {
    const q = C.puzzleClues(randomArt(rand, 12 + ri(rand, 8), 10 + ri(rand, 8), 0.55));
    boards.push(q);
  }
  for (const { rows, cols } of boards) {
    const res = C.solveHuman(rows, cols);
    const grid = rows.map(() => new Array(cols.length).fill(-1));
    const cache = new Map();
    for (let k = 0; k <= res.steps.length; k++) {
      const st = C.nextStep(rows, cols, grid, k % 2 ? cache : undefined);
      if (k === res.steps.length) { assert.strictEqual(st, null); break; }
      const want = res.steps[k];
      assert.deepStrictEqual([st.kind, st.index, st.tech, st.text, st.cellsRC], [want.kind, want.index, want.tech, want.text, want.cellsRC], 'step ' + (k + 1));
      C.applyStep(grid, st);
    }
  }
});

test('clueStatus: done flags and errors', () => {
  const S = (clue, s) => C.clueStatus(clue, Array.from(s, ch => (ch === '#' ? 1 : ch === 'x' ? 0 : -1)));
  // exact match marks everything done, even with blanks left
  assert.deepStrictEqual(S([2, 1], '.##..#.'), { done: [true, true], error: false });
  assert.deepStrictEqual(S([], '....'), { done: [], error: false });
  assert.deepStrictEqual(S([], 'xx..'), { done: [], error: false });
  // closed prefix / suffix blocks
  assert.deepStrictEqual(S([2, 1, 3], '##x.......'), { done: [true, false, false], error: false });
  assert.deepStrictEqual(S([2, 1, 3], 'x##x......'), { done: [true, false, false], error: false });
  assert.deepStrictEqual(S([2, 1, 3], '##.......'), { done: [false, false, false], error: false }, 'open block is not done');
  assert.deepStrictEqual(S([2, 1, 3], '......x###'), { done: [false, false, true], error: false });
  assert.deepStrictEqual(S([2, 1, 3], '##x#x.x###').done, [true, true, true]);
  assert.deepStrictEqual(S([2, 1, 3], '##x...x###'), { done: [true, false, true], error: false });
  // a closed run of the wrong size is not done
  assert.deepStrictEqual(S([2, 1], '#x.....').done, [false, false]);
  // errors
  assert.strictEqual(S([2], '###..').error, true, 'run too long');
  assert.strictEqual(S([], '..#.').error, true, 'fill in an empty line');
  assert.strictEqual(S([3], '#x#....').error, true, 'two runs for one block');
  assert.strictEqual(S([3], 'xx...x.').error, false);
  assert.strictEqual(S([3], 'xx.xx..').error, true, 'no room left');
  assert.strictEqual(S([1, 1], '#.#.#').error, true, 'too many runs');
  assert.strictEqual(S([2, 2], '##.##').error, false);
  // fuzz: error exactly when the line can't be completed
  const rand = rng(5);
  for (let it = 0; it < 30000; it++) {
    const n = 1 + ri(rand, 25);
    const clue = C.cluesOf(Array.from({ length: n }, () => (rand() < 0.55 ? 1 : 0)));
    const line = Array.from({ length: n }, () => { const x = rand(); return x < 0.3 ? 1 : x < 0.5 ? 0 : -1; });
    const st = C.clueStatus(clue, line);
    assert.strictEqual(st.done.length, clue.length);
    assert.strictEqual(st.error, C.dpSolveLine(clue, line) === null, `clue ${clue} line ${show(line)}`);
  }
  // fuzz on consistent partial lines: never an error, and a fully filled solution is all done
  for (let it = 0; it < 20000; it++) {
    const { sol, clue, line } = randomLine(rand);
    const st = C.clueStatus(clue, line);
    assert.strictEqual(st.error, false, `false error: clue ${clue} line ${show(line)}`);
    assert.ok(C.clueStatus(clue, sol).done.every(Boolean));
    assert.ok(C.clueStatus(clue, sol.map(v => (v ? 1 : -1))).done.every(Boolean));
  }
});

// every arrangement of the clue's blocks that agrees with the line (start per block); null when there are too many
function arrangements(clue, line, cap) {
  const n = line.length, k = clue.length, out = [], starts = new Array(k);
  let over = false;
  (function place(j, from) {
    if (over) return;
    if (j === k) {
      for (let t = from; t < n; t++) if (line[t] === 1) return;
      if (out.length >= cap) { over = true; return; }
      out.push(starts.slice()); return;
    }
    for (let s = from; s + clue[j] <= n; s++) {
      let ok = true;
      for (let t = s; t < s + clue[j]; t++) if (line[t] === 0) { ok = false; break; }
      if (ok && s + clue[j] < n && line[s + clue[j]] === 1) ok = false;
      if (ok) { starts[j] = s; place(j + 1, s + clue[j] + 1); }
      if (line[s] === 1) break;
    }
  })(0, 0);
  return over ? null : out;
}

test('clueStatus: a closed block in mid-line is done when only one number can be it', () => {
  const S = (clue, s) => C.clueStatus(clue, Array.from(s, ch => (ch === '#' ? 1 : ch === 'x' ? 0 : -1))).done.join();
  // the 30×25's "1 19 1 1": a capped 19 in the middle (its caps are the only marks)
  const mid19 = '....x' + '#'.repeat(19) + 'x.....';
  assert.strictEqual(S([1, 19, 1, 1], mid19), 'false,true,false,false');
  // Teacup column "1 5 1" capped in mid-column
  assert.strictEqual(S([1, 5, 1], '..x#####x.'), 'false,true,false');
  // "5 5": the same capped run is either 5 unless placement decides it
  assert.strictEqual(S([5, 5], '......x#####x.....'), 'false,false', 'room for a 5 on both sides: ambiguous');
  assert.strictEqual(S([5, 5], '....x#####x.....'), 'true,false', 'only 4 cells before it: it must be the first 5');
  assert.strictEqual(S([5, 5], '.....x#####x....'), 'false,true', 'only 4 cells after it: it must be the second 5');
  // a run that is not closed on both sides is not done; neither is a run whose length is in no clue number
  assert.strictEqual(S([1, 5, 1], '...#####x.'), 'false,false,false');
  assert.strictEqual(S([1, 5, 1], '..x####x..'), 'false,false,false');
  // a broken line keeps only the plain end scans (no arrangement to reason from)
  assert.strictEqual(S([1, 5, 1], '#x#####x##'), 'true,true,false');
  // soundness fuzz: a number marked done is a block that sits on the same filled run in EVERY arrangement
  const rand = rng(91);
  let marked = 0, mid = 0;
  for (let it = 0; it < 25000; it++) {
    const { n, sol, clue, line } = randomLine(rand);
    if (n > 22 || !clue.length) continue;
    // often reveal a block exactly with crosses around it (what auto-cross caps give)
    if (rand() < 0.6) {
      const runs = []; for (let i = 0, s = -1; i <= n; i++) { if (i < n && sol[i] === 1) { if (s < 0) s = i; } else if (s >= 0) { runs.push([s, i - 1]); s = -1; } }
      const [a, b] = runs[ri(rand, runs.length)];
      for (let i = a; i <= b; i++) line[i] = 1;
      if (a > 0) line[a - 1] = 0;
      if (b < n - 1) line[b + 1] = 0;
    }
    const all = arrangements(clue, line, 4000);
    if (!all) continue;
    assert.ok(all.length > 0, `consistent line has no arrangement?! ${clue} ${show(line)}`);
    const st = C.clueStatus(clue, line);
    assert.strictEqual(st.error, false);
    st.done.forEach((d, j) => {
      if (!d) return;
      marked++;
      const s0 = all[0][j];
      for (const arr of all) assert.strictEqual(arr[j], s0, `UNSOUND done[${j}]: clue ${clue} line ${show(line)}`);
      for (let t = s0; t < s0 + clue[j]; t++) assert.strictEqual(line[t], 1, `done[${j}] on a block that is not filled in yet: ${clue} ${show(line)}`);
      const a = s0, b = s0 + clue[j] - 1;
      if (a > 0 && b < n - 1 && line.slice(0, a).includes(-1) && line.slice(b + 1).includes(-1)) mid++;
    });
  }
  assert.ok(marked > 5000 && mid > 500, `the fuzz marked too few numbers (${marked}, ${mid} in mid-line)`);
  console.log(`      ${marked} done numbers checked (${mid} closed in mid-line, away from decided ends)`);
});

test('blockCaps: edges, ambiguous runs and the touched filter', () => {
  const L = s => Array.from(s, ch => (ch === '#' ? 1 : ch === 'x' ? 0 : -1));
  const B = (clue, s, touched) => C.blockCaps(clue, L(s), touched);
  // no clue, no caps (even with fills: that line is an error, not a block)
  assert.deepStrictEqual(B([], '....'), []);
  assert.deepStrictEqual(B([], '.#..'), []);
  // the biggest block, anywhere in the line: both open ends
  assert.deepStrictEqual(B([3, 5], '..#####...'), [1, 7]);
  assert.deepStrictEqual(B([1, 7], '...#######'), [2], 'the run at the end of the line: only its open end');
  assert.deepStrictEqual(B([7, 1], '#######...'), [7], 'the run at the start of the line');
  assert.deepStrictEqual(B([4], '####'), [], 'a run that fills the line has no neighbours');
  assert.deepStrictEqual(B([3], 'x###.'), [4], 'an end already crossed stays as it is');
  assert.deepStrictEqual(B([3], 'x###x'), [], 'both ends already crossed');
  assert.deepStrictEqual(B([1, 1, 1], '.#.....'), [0, 2], 'clues of 1s: every single fill is a whole block');
  assert.deepStrictEqual(B([1], '#'), []);
  assert.deepStrictEqual(B([1], '.'), []);
  // ambiguous or wrong runs are left alone
  assert.deepStrictEqual(B([3, 5], '...###....'), [], 'a run of 3 may still be the start of the 5');
  assert.deepStrictEqual(B([2, 4], '.#.......'), []);
  assert.deepStrictEqual(B([2], '.###.'), [], 'a run longer than any block is an error, not a block');
  // two biggest blocks share the cell between them: listed once, in order
  assert.deepStrictEqual(B([2, 2], '.##.##.'), [0, 3, 6]);
  assert.deepStrictEqual(B([2, 1, 2], '##.....##'), [2, 6]);
  // touched: only runs that contain a touched index
  assert.deepStrictEqual(B([2, 2], '.##.##.', [1]), [0, 3]);
  assert.deepStrictEqual(B([2, 2], '.##.##.', [5]), [3, 6]);
  assert.deepStrictEqual(B([2, 2], '.##.##.', [2, 4]), [0, 3, 6]);
  assert.deepStrictEqual(B([2, 2], '.##.##.', [0, 3, 6]), [], 'touching only the neighbours does not count');
  assert.deepStrictEqual(B([3, 5], '..#####...', []), [], 'an empty touched list means no run counts');
  assert.deepStrictEqual(B([3, 5], '..#####...', [6]), [1, 7]);
  // the input is not changed
  const line = L('..#####...'), copy = line.slice();
  C.blockCaps([3, 5], line, [4]);
  assert.deepStrictEqual(line, copy);
});

test('blockCaps soundness fuzz: on consistent lines every cap is empty in every arrangement (dpSolveLine)', () => {
  const rand = rng(77);
  let caps = 0, lines = 0, filtered = 0;
  for (let it = 0; it < 40000; it++) {
    const { n, sol, clue, line } = randomLine(rand);
    if (!clue.length) { assert.deepStrictEqual(C.blockCaps(clue, line), []); continue; }
    // half the time, reveal one of the biggest blocks exactly, with unknown neighbours (what a finished drag gives)
    if (it % 2) {
      const max = Math.max(...clue), blocks = [];
      for (let i = 0, s = -1; i <= n; i++) {
        if (i < n && sol[i] === 1) { if (s < 0) s = i; } else if (s >= 0) { if (i - s === max) blocks.push(s); s = -1; }
      }
      const s = blocks[ri(rand, blocks.length)];
      for (let i = s; i < s + max; i++) line[i] = 1;
      if (s > 0) line[s - 1] = -1;
      if (s + max < n) line[s + max] = -1;
    }
    const dp = C.dpSolveLine(clue, line);
    assert.ok(dp, `reference says inconsistent?! ${clue} ${show(line)}`);
    const all = C.blockCaps(clue, line);
    lines++;
    for (let k = 0; k < all.length; k++) {
      const i = all[k];
      caps++;
      assert.strictEqual(line[i], -1, `cap on a known cell ${i}: ${clue} ${show(line)}`);
      assert.strictEqual(dp[i], 0, `UNSOUND cap ${i}: clue ${clue} line ${show(line)}, truth ${show(dp)}`);
      if (k) assert.ok(all[k - 1] < i, `caps not in order / repeated: ${all}`);
    }
    // touched: a subset of the unfiltered caps, each next to a run that contains a touched index
    const touched = [];
    for (let i = 0; i < n; i++) if (rand() < 0.15) touched.push(i);
    const some = C.blockCaps(clue, line, touched), max = Math.max(...clue);
    const runAt = j => { let a = j, b = j; while (a > 0 && line[a - 1] === 1) a--; while (b < n - 1 && line[b + 1] === 1) b++; return [a, b]; };
    for (const i of all) {
      // the cap belongs to a touched run exactly when one of its biggest-block neighbours contains a touched index
      const want = [i - 1, i + 1].filter(j => j >= 0 && j < n && line[j] === 1).map(runAt)
        .some(([a, b]) => b - a + 1 === max && touched.some(t => t >= a && t <= b));
      assert.strictEqual(some.includes(i), want, `touched filter wrong for cap ${i}: ${clue} ${show(line)} touched ${touched} → ${some}`);
    }
    for (const i of some) assert.ok(all.includes(i), `touched result ${i} not among all caps ${all}`);
    filtered += all.length - some.length;
  }
  assert.ok(caps > 5000 && filtered > 500, `the fuzz exercised too few caps (${caps}, ${filtered} filtered)`);
  console.log(`      ${caps} caps checked on ${lines} lines (${filtered} left out by the touched filter)`);
});

test('parseClues: separators, commas, blank lines, zero lines', () => {
  assert.deepStrictEqual(C.parseClues('1 2\n3'), [[1, 2], [3]]);
  assert.deepStrictEqual(C.parseClues('1 2/3/0/4'), [[1, 2], [3], [], [4]]);
  assert.deepStrictEqual(C.parseClues('1,2, 3\n4 ,5'), [[1, 2, 3], [4, 5]]);
  assert.deepStrictEqual(C.parseClues('1 1\n\n  \n2\n'), [[1, 1], [2]]);
  assert.deepStrictEqual(C.parseClues('0\n5'), [[], [5]]);
  assert.deepStrictEqual(C.parseClues('3\r\n1 1\r\n'), [[3], [1, 1]]);
  assert.deepStrictEqual(C.parseClues('  7   2  '), [[7, 2]]);
  assert.deepStrictEqual(C.parseClues(''), []);
  assert.deepStrictEqual(C.parseClues(PAW_ROWS).length, 25);
  assert.deepStrictEqual(C.parseClues(PAW_COLS).length, 30);
});

test('difficulty calibration: 5x5 is 1, unsolved is null, range 1..5', () => {
  const rand = rng(11);
  for (let it = 0; it < 40; it++) {
    const art = randomArt(rand, 5, 5, 0.6);
    const { rows, cols } = C.puzzleClues(art);
    const res = C.solveHuman(rows, cols);
    if (res.status === 'solved') assert.strictEqual(C.difficulty(res, 5, 5), 1);
    else assert.strictEqual(C.difficulty(res, 5, 5), null);
  }
});

// The Techniques lessons in src/game.html: one example row per technique (LESSON_EXAMPLES, plain JSON). A lesson shows
// EdokuCore's own deduction and words for its row, so each example must make that technique the step a hint would pick.
test('lesson examples: each technique\'s row yields exactly that technique as the hint step, with clean words', () => {
  const html = fs.readFileSync(path.join(ROOT, 'src', 'game.html'), 'utf8');
  const m = html.match(/const LESSON_EXAMPLES = (\{[\s\S]*?\n {2}\});/);
  assert.ok(m, 'LESSON_EXAMPLES block not found in src/game.html');
  const EX = JSON.parse(m[1]);
  const order = Object.fromEntries(C.TECHS.map((t, i) => [t.id, i]));
  assert.deepStrictEqual(Object.keys(EX).sort(), C.TECHS.map(t => t.id).sort(), 'one example per technique, no extras');
  // the classic first lesson: Overlap is a block of 6 in a row of 8
  assert.deepStrictEqual([EX.overlap.clue, EX.overlap.line.length], [[6], 8]);
  for (const t of C.TECHS) {
    const ex = EX[t.id], where = `${t.id} (clue ${C.clueText(ex.clue)}, ${ex.line})`;
    assert.ok(/^[.#x]{8,12}$/.test(ex.line), 'a row of 8 to 12 cells: ' + where);
    const line = Array.from(ex.line, ch => (ch === '#' ? 1 : ch === 'x' ? 0 : -1));
    const dp = C.dpSolveLine(ex.clue, line);
    assert.ok(dp, 'the example contradicts its clue: ' + where);
    const res = C.lineDeductions(ex.clue, line);
    assert.ok(!res.error && res.list.length, 'no deduction: ' + where);
    assert.ok(res.list.some(d => d.tech === t.id), `${t.id} is not among the results (${res.list.map(d => d.tech)}): ${where}`);
    // the step a hint shows for this row (pickStep: easiest technique first, then more cells)
    const pick = res.list.slice().sort((a, b) => order[a.tech] - order[b.tech] || b.cells.length - a.cells.length)[0];
    assert.strictEqual(pick.tech, t.id, `a hint would show ${pick.tech}, not ${t.id}: ${where}`);
    const mine = res.list.filter(d => d.tech === t.id).sort((a, b) => b.cells.length - a.cells.length)[0];
    assert.strictEqual(mine, pick, 'the lesson\'s deduction is the hint\'s: ' + where);
    for (const { i, v } of mine.cells) assert.strictEqual(dp[i], v, `unsound cell ${i + 1}: ${where}`);
    const step = { kind: 'row', index: 0, clue: ex.clue, tech: t.id, info: mine.info, cells: mine.cells };
    step.text = C.explain(step);
    const bad = textProblems(step, line.length);
    assert.deepStrictEqual(bad, [], where);
    assert.ok(!/undefined|NaN/.test(step.text), 'undefined/NaN in ' + step.text);
  }
});

test('performance: paw solve and nextStep with a cache', () => {
  const rows = C.parseClues(PAW_ROWS), cols = C.parseClues(PAW_COLS);
  const times = [];
  let res;
  for (let k = 0; k < 5; k++) { const t0 = process.hrtime.bigint(); res = C.solveHuman(rows, cols); times.push(Number(process.hrtime.bigint() - t0) / 1e6); }
  times.sort((a, b) => a - b);
  // nextStep on mid-solve grids, as a hint would: first call (cold) and with a warm cache
  const cache = new Map(), cold = [], warm = [];
  const grid = rows.map(() => new Array(cols.length).fill(-1));
  for (let k = 0; k < res.steps.length; k += 7) {
    let t0 = process.hrtime.bigint();
    C.nextStep(rows, cols, grid);
    cold.push(Number(process.hrtime.bigint() - t0) / 1e6);
    t0 = process.hrtime.bigint();
    const st = C.nextStep(rows, cols, grid, cache);
    warm.push(Number(process.hrtime.bigint() - t0) / 1e6);
    for (let q = k; q < Math.min(k + 7, res.steps.length); q++) C.applyStep(grid, res.steps[q]);
    void st;
  }
  const med = a => a.slice().sort((x, y) => x - y)[a.length >> 1];
  const max = a => Math.max(...a);
  console.log(`      solveHuman 30x25: median ${times[2].toFixed(1)} ms (min ${times[0].toFixed(1)}); ` +
    `nextStep no cache: median ${med(cold).toFixed(1)} ms, max ${max(cold).toFixed(1)}; ` +
    `with cache: median ${med(warm).toFixed(1)} ms, max ${max(warm).toFixed(1)}`);
  // generous limits so a busy machine doesn't fail the build; the targets are 300 ms and 30 ms
  assert.ok(times[0] < 600, 'solveHuman too slow: ' + times[0]);
  assert.ok(med(warm) < 60, 'nextStep too slow: ' + med(warm));
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
