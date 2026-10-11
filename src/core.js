// Hanami core: clue utilities and a human-style nonogram solver.
// Pure functions, no DOM. Loaded by the game (inlined by tools/build.py) and by node tools/tests.
// Cell values: -1 unknown, 0 empty (cross), 1 filled.
(function (root) {
  'use strict';

  // ---------- basics ----------

  function cluesOf(bits) {
    const out = [];
    let run = 0;
    for (const v of bits) {
      if (v === 1) run++;
      else if (run) { out.push(run); run = 0; }
    }
    if (run) out.push(run);
    return out;
  }

  function puzzleClues(art) {
    const H = art.length, W = art[0].length;
    const bits = art.map(row => Array.from(row, ch => (ch === '.' ? 0 : 1)));
    const rows = bits.map(cluesOf);
    const cols = [];
    for (let c = 0; c < W; c++) cols.push(cluesOf(bits.map(r => r[c])));
    return { rows, cols, bits, W, H };
  }

  function sum(a) { let s = 0; for (const x of a) s += x; return s; }

  function clueText(clue) { return clue.length ? clue.join(' ') : '0'; }

  // ---------- extreme placements ----------

  // Leftmost valid arrangement of all blocks given known cells. Returns start index per block or null.
  function leftmost(clue, line) {
    const n = line.length, k = clue.length;
    const starts = new Array(k);
    const failed = new Set();
    function place(j, from) {
      if (j === k) {
        for (let t = from; t < n; t++) if (line[t] === 1) return false;
        return true;
      }
      const key = j * (n + 2) + from;
      if (failed.has(key)) return false;
      const L = clue[j];
      for (let s = from; s + L <= n; s++) {
        let ok = true;
        for (let t = s; t < s + L; t++) if (line[t] === 0) { ok = false; break; }
        if (ok && s + L < n && line[s + L] === 1) ok = false;
        if (ok) {
          starts[j] = s;
          if (place(j + 1, s + L + 1)) return true;
        }
        if (line[s] === 1) break; // cannot leave a filled cell uncovered behind block j
      }
      failed.add(key);
      return false;
    }
    return place(0, 0) ? starts : null;
  }

  function rightmost(clue, line) {
    const n = line.length;
    const rs = leftmost(clue.slice().reverse(), line.slice().reverse());
    if (!rs) return null;
    const k = clue.length;
    const starts = new Array(k);
    for (let j = 0; j < k; j++) {
      const rj = k - 1 - j; // block j is reversed block rj
      starts[j] = n - (rs[rj] + clue[j]);
    }
    return starts;
  }

  // Exact range of every block: [minStart, maxEnd] over all arrangements consistent with the line.
  function blockRanges(clue, line) {
    const L = leftmost(clue, line);
    if (!L) return null;
    const R = rightmost(clue, line);
    if (!R) return null;
    return clue.map((len, j) => ({ len, minStart: L[j], maxStart: R[j], maxEnd: R[j] + len - 1 }));
  }

  // Maximal runs of a given value in the line.
  function runsOf(line, value) {
    const out = [];
    let s = -1;
    for (let i = 0; i <= line.length; i++) {
      if (i < line.length && line[i] === value) { if (s < 0) s = i; }
      else if (s >= 0) { out.push([s, i - 1]); s = -1; }
    }
    return out;
  }

  // ---------- human techniques on one line ----------
  // Each technique returns null or {tech, cells:[{i,v}], info:{...}} with only NEW cells (line[i] === -1).
  // `info` carries what the explanation needs. Techniques are listed from easiest to hardest.

  const TECHS = [
    { id: 'empty-line', name: 'Пустая линия', level: 1 },
    { id: 'full-line', name: 'Линия целиком', level: 1 },
    { id: 'line-complete', name: 'Все блоки на месте', level: 1 },
    { id: 'overlap', name: 'Перекрытие', level: 1 },
    { id: 'unreachable', name: 'Недосягаемые клетки', level: 1 },
    { id: 'complete-block', name: 'Готовый блок', level: 3 },
    { id: 'small-gap', name: 'Узкий промежуток', level: 3 },
    { id: 'no-merge', name: 'Нельзя соединить', level: 4 },
    { id: 'edge-overlap', name: 'Перекрытие с опорой', level: 2 },
  ];
  const TECH_BY_ID = Object.fromEntries(TECHS.map(t => [t.id, t]));

  function hasUnknown(line) { return line.indexOf(-1) >= 0; }
  function isBlankLine(line) { return line.every(v => v === -1); }

  function tEmptyLine(clue, line) {
    if (clue.length) return null;
    const cells = [];
    line.forEach((v, i) => { if (v === -1) cells.push({ i, v: 0 }); });
    return cells.length ? { tech: 'empty-line', cells, info: {} } : null;
  }

  function tFullLine(clue, line) {
    if (!clue.length || !isBlankLine(line)) return null;
    const need = sum(clue) + clue.length - 1;
    if (need !== line.length) return null;
    const cells = [];
    let p = 0;
    clue.forEach((L, j) => {
      for (let t = 0; t < L; t++) cells.push({ i: p++, v: 1 });
      if (j < clue.length - 1) cells.push({ i: p++, v: 0 });
    });
    return { tech: 'full-line', cells, info: { need } };
  }

  function tLineComplete(clue, line) {
    // All blocks are visibly in place: the filled runs, read in order, equal the clue.
    const filled = runsOf(line, 1);
    if (filled.length !== clue.length) return null;
    for (let j = 0; j < clue.length; j++) if (filled[j][1] - filled[j][0] + 1 !== clue[j]) return null;
    const cells = [];
    line.forEach((v, i) => { if (v === -1) cells.push({ i, v: 0 }); });
    return cells.length ? { tech: 'line-complete', cells, info: {} } : null;
  }

  // Overlap of each block's leftmost and rightmost position.
  // 'overlap' when the line has no known cells yet (pure counting), 'edge-overlap' when existing marks shift
  // the extreme positions (crosses or filled cells act as walls and anchors).
  function tOverlap(clue, line, ranges) {
    if (!ranges) return null;
    const cells = [], blocks = [];
    const seen = new Set();
    ranges.forEach((r, j) => {
      const from = r.maxStart, to = r.minStart + r.len - 1;
      if (from > to) return;
      const fresh = [];
      for (let i = from; i <= to; i++) if (line[i] === -1 && !seen.has(i)) { fresh.push(i); seen.add(i); }
      if (fresh.length) {
        blocks.push({ j, len: r.len, left: [r.minStart, r.minStart + r.len - 1], right: [r.maxStart, r.maxEnd], from, to });
        for (const i of fresh) cells.push({ i, v: 1 });
      }
    });
    if (!cells.length) return null;
    // 'overlap' = the same result you get by counting on an empty line; otherwise marks shifted the blocks
    const n = line.length, total = sum(clue) + clue.length - 1;
    const simple = blocks.every(b => {
      let pre = 0;
      for (let q = 0; q < b.j; q++) pre += clue[q] + 1;
      const blankMin = pre, blankMax = n - total + pre;
      return b.left[0] === blankMin && b.right[0] === blankMax;
    });
    return { tech: simple ? 'overlap' : 'edge-overlap', cells, info: { blocks } };
  }

  function tUnreachable(clue, line, ranges) {
    if (!ranges || !clue.length) return null;
    const cover = new Array(line.length).fill(false);
    for (const r of ranges) for (let i = r.minStart; i <= r.maxEnd; i++) cover[i] = true;
    const cells = [];
    line.forEach((v, i) => { if (v === -1 && !cover[i]) cells.push({ i, v: 0 }); });
    return cells.length ? { tech: 'unreachable', cells, info: { ranges } } : null;
  }

  // Blocks that could contain the run [a,b] (range covers it and the block is long enough).
  function candidatesFor(ranges, a, b) {
    const out = [];
    ranges.forEach((r, j) => {
      if (r.minStart <= a && r.maxEnd >= b && r.len >= b - a + 1) out.push(j);
    });
    return out;
  }

  function tCompleteBlock(clue, line, ranges) {
    if (!ranges) return null;
    const cells = [], runs = [];
    for (const [a, b] of runsOf(line, 1)) {
      const cand = candidatesFor(ranges, a, b);
      if (!cand.length) continue;
      const maxLen = Math.max(...cand.map(j => ranges[j].len));
      if (maxLen !== b - a + 1) continue;
      const fresh = [];
      if (a - 1 >= 0 && line[a - 1] === -1) fresh.push(a - 1);
      if (b + 1 < line.length && line[b + 1] === -1) fresh.push(b + 1);
      if (!fresh.length) continue;
      runs.push({ a, b, len: b - a + 1, cand: cand.map(j => ranges[j].len) });
      for (const i of fresh) cells.push({ i, v: 0 });
    }
    return cells.length ? { tech: 'complete-block', cells, info: { runs } } : null;
  }

  function tSmallGap(clue, line, ranges) {
    if (!ranges) return null;
    const cells = [], gaps = [];
    // maximal segments without crosses
    const segs = [];
    let s = -1;
    for (let i = 0; i <= line.length; i++) {
      if (i < line.length && line[i] !== 0) { if (s < 0) s = i; }
      else if (s >= 0) { segs.push([s, i - 1]); s = -1; }
    }
    for (const [a, b] of segs) {
      let anyFilled = false, anyUnknown = false;
      for (let i = a; i <= b; i++) { if (line[i] === 1) anyFilled = true; if (line[i] === -1) anyUnknown = true; }
      if (anyFilled || !anyUnknown) continue;
      // does any block fit inside [a,b] within its own range?
      let fits = false;
      const near = [];
      ranges.forEach(r => {
        const lo = Math.max(a, r.minStart), hi = Math.min(b, r.maxEnd);
        if (hi >= lo) near.push(r.len);
        if (hi - lo + 1 >= r.len) fits = true;
      });
      if (fits) continue;
      gaps.push({ a, b, size: b - a + 1, near: [...new Set(near)].sort((x, y) => x - y) });
      for (let i = a; i <= b; i++) cells.push({ i, v: 0 });
    }
    return cells.length ? { tech: 'small-gap', cells, info: { gaps } } : null;
  }

  function tNoMerge(clue, line, ranges) {
    if (!ranges) return null;
    const cells = [], joins = [];
    const runs = runsOf(line, 1);
    for (let q = 0; q + 1 < runs.length; q++) {
      const [a1, b1] = runs[q], [a2, b2] = runs[q + 1];
      if (a2 - b1 !== 2 || line[b1 + 1] !== -1) continue;
      const merged = b2 - a1 + 1;
      const cand = candidatesFor(ranges, a1, b2);
      const maxLen = cand.length ? Math.max(...cand.map(j => ranges[j].len)) : 0;
      if (merged <= maxLen) continue;
      joins.push({ i: b1 + 1, merged, maxLen });
      cells.push({ i: b1 + 1, v: 0 });
    }
    return cells.length ? { tech: 'no-merge', cells, info: { joins } } : null;
  }

  const LINE_TECHS = [
    ['empty-line', (c, l) => tEmptyLine(c, l)],
    ['full-line', (c, l) => tFullLine(c, l)],
    ['line-complete', (c, l) => tLineComplete(c, l)],
    ['overlap', (c, l, r) => tOverlap(c, l, r)],
    ['unreachable', (c, l, r) => tUnreachable(c, l, r)],
    ['complete-block', (c, l, r) => tCompleteBlock(c, l, r)],
    ['small-gap', (c, l, r) => tSmallGap(c, l, r)],
    ['no-merge', (c, l, r) => tNoMerge(c, l, r)],
  ];

  // All deductions available on one line, grouped by technique (easiest first).
  // Returns {error:true} if the line contradicts its clue.
  function lineDeductions(clue, line) {
    if (!hasUnknown(line)) return { list: [] };
    const ranges = clue.length ? blockRanges(clue, line) : [];
    if (clue.length && !ranges) return { error: true, list: [] };
    if (!clue.length && line.some(v => v === 1)) return { error: true, list: [] };
    const list = [];
    for (const [, fn] of LINE_TECHS) {
      const d = fn(clue, line, ranges);
      if (d) list.push(d);
    }
    return { list };
  }

  // ---------- explanations (Russian) ----------

  function plural(n, one, few, many) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }

  // 0-based indices -> "3–7, 9" (1-based ranges)
  function rangesText(idxs) {
    const s = [...new Set(idxs)].sort((a, b) => a - b);
    const parts = [];
    for (let p = 0; p < s.length;) {
      let q = p;
      while (q + 1 < s.length && s[q + 1] === s[q] + 1) q++;
      parts.push(q > p ? `${s[p] + 1}–${s[q] + 1}` : `${s[p] + 1}`);
      p = q + 1;
    }
    return { text: parts.join(', '), single: s.length === 1 };
  }

  // grammatical case: 'nom' (клетка/клетки), 'acc' (клетку/клетки), 'gen' (клетки/клеток)
  function cellsText(idxs, gcase) {
    const { text, single } = rangesText(idxs);
    const word = { nom: ['клетка', 'клетки'], acc: ['клетку', 'клетки'], gen: ['клетки', 'клеток'] }[gcase || 'nom'];
    return (single ? word[0] : word[1]) + ' ' + text;
  }

  function span(a, b) { return a === b ? `${a + 1}` : `${a + 1}–${b + 1}`; }

  function lineName(kind, index, cap) {
    const w = kind === 'row' ? 'строка' : 'столбец';
    return (cap ? w[0].toUpperCase() + w.slice(1) : w) + ' ' + (index + 1);
  }

  function explain(step) {
    const { kind, index, clue, tech, info, cells } = step;
    const head = `${lineName(kind, index, true)}, подсказка «${clueText(clue)}»`;
    const empty = cells.filter(c => c.v === 0).map(c => c.i);
    const lo = kind === 'row' ? 'левее' : 'выше';
    const hi = kind === 'row' ? 'правее' : 'ниже';
    switch (tech) {
      case 'empty-line':
        return `${head}: в этой линии нет ни одной закрашенной клетки — ставим крестики везде.`;
      case 'full-line':
        return `${head}: блоки вместе с обязательными промежутками по одной клетке занимают ровно ${info.need} ${plural(info.need, 'клетку', 'клетки', 'клеток')} — всю длину линии. Она определяется целиком.`;
      case 'line-complete':
        return `${head}: все блоки уже закрашены, значит остальные клетки пустые (${rangesText(empty).text}).`;
      case 'overlap':
      case 'edge-overlap': {
        const parts = info.blocks.map(b => {
          const cover = b.from === b.to ? `клетку ${b.from + 1}` : `клетки ${b.from + 1}–${b.to + 1}`;
          if (b.left[0] === b.right[0]) return `блок ${b.len} может стоять только в клетках ${span(b.left[0], b.left[1])}`;
          return `блок ${b.len} стоит ${lo} всего в клетках ${span(b.left[0], b.left[1])}, ${hi} всего — в ${span(b.right[0], b.right[1])}; при любом положении он покрывает ${cover}`;
        });
        const why = tech === 'edge-overlap' ? ' Сдвинуть блоки дальше не дают крестики и уже закрашенные клетки.' : '';
        return `${head}: ${parts.join('. А ')}. Закрашиваем.${why}`;
      }
      case 'unreachable':
        return `${head}: ни один блок не дотягивается до ${cellsText(empty, 'gen')} — там пусто.`;
      case 'complete-block': {
        const r = info.runs[0];
        return `${head}: закрашенный отрезок ${span(r.a, r.b)} длиной ${r.len} уже равен самому длинному блоку, который может здесь стоять. Блок готов — по краям ставим крестики.`;
      }
      case 'small-gap': {
        const g = info.gaps[0];
        const near = g.near.length ? `сюда дотягиваются только блоки ${g.near.join(', ')}` : 'сюда не дотягивается ни один блок';
        return `${head}: промежуток ${span(g.a, g.b)} (${g.size} ${plural(g.size, 'клетка', 'клетки', 'клеток')}) слишком мал — ${near}. Ставим крестики.`;
      }
      case 'no-merge': {
        const j = info.joins[0];
        return `${head}: если закрасить клетку ${j.i + 1}, два отрезка сольются в блок длиной ${j.merged}, а самый длинный блок, который может здесь стоять, — ${j.maxLen}. Значит, клетка ${j.i + 1} пустая.`;
      }
      default:
        return `${head}: ${TECH_BY_ID[tech] ? TECH_BY_ID[tech].name : tech}.`;
    }
  }

  // ---------- board solver ----------

  function getLine(grid, kind, index) {
    return kind === 'row' ? grid[index].slice() : grid.map(r => r[index]);
  }

  function techOrder(tech) {
    const order = ['empty-line', 'full-line', 'line-complete', 'overlap', 'unreachable', 'complete-block', 'small-gap', 'edge-overlap', 'no-merge'];
    return order.indexOf(tech);
  }

  // Find the next human step on a grid (2D array of -1/0/1). Returns step, {error}, or null when stuck/solved.
  // A step: {kind, index, clue, tech, cells:[{i,v}], info, text, cellsRC:[{r,c,v}]}
  function nextStep(rows, cols, grid, cache) {
    let best = null;
    const lines = [];
    rows.forEach((clue, r) => lines.push(['row', r, clue]));
    cols.forEach((clue, c) => lines.push(['col', c, clue]));
    for (const [kind, index, clue] of lines) {
      const line = getLine(grid, kind, index);
      const key = kind + index + ':' + line.join(',');
      let res = cache && cache.get(key);
      if (!res) { res = lineDeductions(clue, line); if (cache) cache.set(key, res); }
      if (res.error) return { error: true, kind, index, clue };
      for (const d of res.list) {
        const ord = techOrder(d.tech);
        // easiest technique first; among equals prefer more new cells, then earlier lines
        if (!best || ord < best.ord || (ord === best.ord && d.cells.length > best.d.cells.length)) {
          best = { ord, d, kind, index, clue };
        }
      }
    }
    if (!best) return null;
    const { d, kind, index, clue } = best;
    const step = { kind, index, clue, tech: d.tech, cells: d.cells, info: d.info };
    step.cellsRC = d.cells.map(({ i, v }) => (kind === 'row' ? { r: index, c: i, v } : { r: i, c: index, v }));
    step.text = explain(step);
    step.techName = TECH_BY_ID[d.tech].name;
    step.level = TECH_BY_ID[d.tech].level;
    return step;
  }

  function applyStep(grid, step) {
    for (const { r, c, v } of step.cellsRC) grid[r][c] = v;
  }

  // Solve with human techniques only. Never guesses.
  // Returns {status:'solved'|'stuck'|'contradiction', steps, grid, unknown, maxLevel, techCounts}
  function solveHuman(rows, cols, startGrid, opts) {
    const H = rows.length, W = cols.length;
    const grid = startGrid ? startGrid.map(r => r.slice()) : Array.from({ length: H }, () => new Array(W).fill(-1));
    const steps = [];
    const cache = new Map();
    const limit = (opts && opts.maxSteps) || 100000;
    let status = 'stuck';
    if (sum(rows.map(sum)) !== sum(cols.map(sum))) return { status: 'contradiction', steps, grid, unknown: H * W, reason: 'sums' };
    for (let n = 0; n < limit; n++) {
      const st = nextStep(rows, cols, grid, cache);
      if (st && st.error) { status = 'contradiction'; break; }
      if (!st) break;
      applyStep(grid, st);
      steps.push(st);
    }
    let unknown = 0;
    for (const row of grid) for (const v of row) if (v === -1) unknown++;
    if (status !== 'contradiction') status = unknown === 0 ? 'solved' : 'stuck';
    if (status === 'solved') {
      // a fully determined grid must satisfy every clue
      for (let r = 0; r < H; r++) if (cluesOf(grid[r]).join() !== rows[r].join()) status = 'contradiction';
      for (let c = 0; c < W; c++) if (cluesOf(grid.map(x => x[c])).join() !== cols[c].join()) status = 'contradiction';
    }
    const techCounts = {};
    let maxLevel = 0;
    for (const s of steps) { techCounts[s.tech] = (techCounts[s.tech] || 0) + 1; maxLevel = Math.max(maxLevel, s.level); }
    return { status, steps, grid, unknown, maxLevel, techCounts };
  }

  // Difficulty 1..5 from size, hardest technique and how often harder techniques were needed.
  function difficulty(result, W, H) {
    if (result.status !== 'solved') return null;
    const area = W * H;
    let score = area <= 25 ? 0.5 : area <= 100 ? 1 : area <= 225 ? 2 : area <= 400 ? 3 : 3.5;
    const hard = (result.techCounts['no-merge'] || 0) + (result.techCounts['edge-overlap'] || 0) * 0.15 +
      (result.techCounts['small-gap'] || 0) * 0.5 + (result.techCounts['complete-block'] || 0) * 0.2;
    score += Math.min(1.5, hard / 12) + (result.maxLevel >= 4 ? 0.5 : 0);
    return Math.max(1, Math.min(5, Math.round(score)));
  }

  // ---------- machine reference (exhaustive line solver), used only by tests/tools ----------

  function dpSolveLine(clue, line) {
    const n = line.length, k = clue.length;
    const memo = new Map();
    function can(i, j) {
      if (i > n) i = n;
      const key = i * 64 + j;
      if (memo.has(key)) return memo.get(key);
      let r = false;
      if (j === k) { r = true; for (let t = i; t < n; t++) if (line[t] === 1) { r = false; break; } }
      else {
        const L = clue[j];
        for (let s = i; s + L <= n; s++) {
          let ok = true;
          for (let t = s; t < s + L; t++) if (line[t] === 0) { ok = false; break; }
          if (ok && (s + L === n || line[s + L] !== 1) && can(s + L + 1, j + 1)) { r = true; break; }
          if (line[s] === 1) break;
        }
      }
      memo.set(key, r);
      return r;
    }
    if (!can(0, 0)) return null;
    const cf = new Array(n).fill(false), ce = new Array(n).fill(false);
    const seen = new Set();
    const stack = [[0, 0]];
    while (stack.length) {
      let [i, j] = stack.pop();
      if (i > n) i = n;
      const key = i * 64 + j;
      if (seen.has(key)) continue;
      seen.add(key);
      if (j === k) { for (let t = i; t < n; t++) ce[t] = true; continue; }
      const L = clue[j];
      for (let s = i; s + L <= n; s++) {
        let ok = true;
        for (let t = s; t < s + L; t++) if (line[t] === 0) { ok = false; break; }
        if (ok && (s + L === n || line[s + L] !== 1) && can(s + L + 1, j + 1)) {
          for (let t = i; t < s; t++) ce[t] = true;
          for (let t = s; t < s + L; t++) cf[t] = true;
          if (s + L < n) ce[s + L] = true;
          stack.push([s + L + 1, j + 1]);
        }
        if (line[s] === 1) break;
      }
    }
    return line.map((v, t) => (cf[t] && ce[t] ? -1 : cf[t] ? 1 : 0));
  }

  // ---------- player-facing helpers ----------

  // Which clue numbers of a line are satisfied (for fading them). line uses -1/0/1 where the player's
  // "empty but not crossed" is -1. Returns {done:[bool per clue], error:bool}.
  function clueStatus(clue, line) {
    const n = line.length;
    const done = clue.map(() => false);
    const filledRuns = runsOf(line, 1);
    // exact match: all done
    if (filledRuns.length === clue.length && filledRuns.every(([a, b], j) => b - a + 1 === clue[j])) {
      return { done: done.map(() => true), error: false };
    }
    let error = false;
    if (!clue.length) error = filledRuns.length > 0;
    else {
      const maxL = Math.max(...clue);
      if (filledRuns.some(([a, b]) => b - a + 1 > maxL)) error = true;
      if (!error && dpSolveLine(clue, line) === null) error = true;
    }
    // from the start
    let j = 0, i = 0;
    while (i < n && j < clue.length) {
      if (line[i] === 0) { i++; continue; }
      if (line[i] === -1) break;
      let b = i;
      while (b < n && line[b] === 1) b++;
      if (b < n && line[b] === -1) break; // block not closed
      if (b - i !== clue[j]) break;
      done[j] = true; j++; i = b;
    }
    // from the end
    j = clue.length - 1; i = n - 1;
    while (i >= 0 && j >= 0) {
      if (line[i] === 0) { i--; continue; }
      if (line[i] === -1) break;
      let a = i;
      while (a >= 0 && line[a] === 1) a--;
      if (a >= 0 && line[a] === -1) break;
      if (i - a !== clue[j]) break;
      done[j] = true; j--; i = a;
    }
    return { done, error };
  }

  function checkWin(rows, cols, grid) {
    // grid cells: 1 filled, anything else empty
    for (let r = 0; r < rows.length; r++) if (cluesOf(grid[r].map(v => (v === 1 ? 1 : 0))).join() !== rows[r].join()) return false;
    for (let c = 0; c < cols.length; c++) if (cluesOf(grid.map(x => (x[c] === 1 ? 1 : 0))).join() !== cols[c].join()) return false;
    return true;
  }

  // Parse clue text typed by a person: lines separated by newlines or '/', numbers by spaces/commas.
  function parseClues(text) {
    const lines = String(text).split(/\n|\//).map(s => s.trim()).filter(s => s.length);
    return lines.map(s => s.split(/[\s,;.]+/).filter(Boolean).map(Number).filter(x => x > 0));
  }

  const api = {
    cluesOf, puzzleClues, clueText, leftmost, rightmost, blockRanges, lineDeductions, explain,
    nextStep, applyStep, solveHuman, difficulty, dpSolveLine, clueStatus, checkWin, parseClues,
    TECHS, TECH_BY_ID,
  };
  root.HanamiCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
