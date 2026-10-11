#!/usr/bin/env node
// Human-logic check for puzzle files. Usage: node tools/human.js puzzles/a.json [...]  (prints one JSON per line)
// For each puzzle: solve from an empty grid with human techniques only (src/core.js), verify that every
// deduction agrees with the art (soundness), report status, step count, techniques and difficulty.
'use strict';
const fs = require('fs');
const path = require('path');
const C = require(path.join(__dirname, '..', 'src', 'core.js'));

for (const file of process.argv.slice(2)) {
  let p;
  try { p = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { console.log(JSON.stringify({ file, error: 'bad json: ' + e.message })); continue; }
  const { rows, cols, bits, W, H } = C.puzzleClues(p.art);
  const t0 = Date.now();
  const res = C.solveHuman(rows, cols);
  const ms = Date.now() - t0;
  const unsound = [];
  for (const s of res.steps) for (const { r, c, v } of s.cellsRC) if (bits[r][c] !== v) unsound.push({ step: s.text, r, c, v });
  const stuck = res.status === 'solved' ? null : res.grid.map(row => row.map(v => (v === 1 ? '#' : v === 0 ? '.' : '?')).join(''));
  console.log(JSON.stringify({
    file, id: p.id, W, H, status: res.status, steps: res.steps.length, unknown: res.unknown, ms,
    techCounts: res.techCounts, maxLevel: res.maxLevel, difficulty: C.difficulty(res, W, H),
    unsound: unsound.slice(0, 5), stuck,
  }));
}
