// Edoku core: clue utilities and a human-style nonogram solver.
// Pure functions, no DOM. Loaded by the game (inlined by tools/build.py) and by node tools/tests.
// Cell values: -1 unknown, 0 empty (cross), 1 filled.
//
// The solver reasons like a person: it looks at one line at a time, applies the easiest named technique
// that gives something new, and explains it in plain English. It never guesses.
//
// How a person finds where a block can be: push all blocks as far left as they go (each one right after the
// previous, skipping crosses and never ending directly next to a filled cell). If a filled cell is left
// uncovered, the nearest block on its left has to stretch to reach it ("pull"), and the blocks after it are
// pushed along. Same thing to the right. One pull is easy to follow. A pull that only happens because of
// another pull (a chain of pushes) is harder, so those deductions get their own level-4 technique,
// 'deep-push'. Everything else works with the "simple" extremes (at most one pull deep).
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

  // ---------- exact extreme placements (machine reference) ----------

  // Leftmost valid arrangement of all blocks given known cells. Returns start index per block or null.
  // stats (optional): {retreats} counts how often a block that fit had to move on because the blocks after it
  // could not be placed (backtracking a person would have to do in their head).
  function leftmost(clue, line, stats) {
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
          if (stats) stats.retreats = (stats.retreats || 0) + 1;
        }
        if (line[s] === 1) break; // cannot leave a filled cell uncovered behind block j
      }
      failed.add(key);
      return false;
    }
    return place(0, 0) ? starts : null;
  }

  function rightmost(clue, line, stats) {
    const n = line.length;
    const rs = leftmost(clue.slice().reverse(), line.slice().reverse(), stats);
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

  // ---------- human extreme placements ("push the blocks") ----------

  // Push every block as far left as it can go, the way a person does it (see the header comment).
  // Returns {pos, why, pulls, maxPull} or null if the blocks can't be placed at all.
  // why[j] says why block j can't go further left:
  //   {type:'edge'}              it is simply packed against the start (pure counting, no marks involved)
  //   {type:'after'}             it sits right after block j-1, which was pushed
  //   {type:'cross', cell}       it doesn't fit before the cross in `cell`
  //   {type:'touch', cell}       one cell further left it would end directly next to the filled `cell`
  //   {type:'pull', cell, pull}  it has to reach the filled `cell`, because no later block can (`wall`: a cross
  //                              that keeps it from starting further left while it does)
  // and carries {depth, pull}: depth = how many pulls this position relies on (0 = plain packing), pull = the
  // latest pull record {block, cell, reach, passed, depth, prev, end} behind it (prev = the pull it relied on,
  // end = it was the last block, so nothing else could take the cell, passed = it couldn't cover the cell and
  // had to go beyond it).
  // Compared with leftmost(): one pull can cost the backtracking dozens of retreats (it slides the block one
  // cell at a time), so the pull depth, not the retreat count, is what measures how hard it is for a person.
  // maxDepth: skip pulls deeper than this. The positions are then still safe lower bounds, just not exact.
  function pushLeft(clue, line, maxDepth) {
    const n = line.length, k = clue.length;
    const pos = new Array(k), why = new Array(k);
    let pulls = 0, maxPull = 0;
    // Place block j at the first start >= s with no cross inside that doesn't end directly next to a filled
    // cell. r is the reason for starting at s; the last thing that moved the block becomes its reason.
    // A pulled block keeps its 'pull' reason while it still covers the cell it was pulled to (`reach` is then
    // the last filled cell it must reach, `wall` a cross that stopped it); if it had to slide past that cell,
    // the pull is marked `passed` and the block's own reason is the cross or filled cell that moved it.
    function fit(j, s, r) {
      const len = clue[j];
      let ev = null, evCell = -1;
      for (;;) {
        if (s + len > n) return false;
        let x = -1;
        for (let t = s + len - 1; t >= s; t--) if (line[t] === 0) { x = t; break; }
        if (x >= 0) { s = x + 1; ev = 'cross'; evCell = x; continue; }
        if (s + len < n && line[s + len] === 1) { s++; ev = 'touch'; evCell = s + len - 1; continue; }
        break;
      }
      pos[j] = s;
      if (r.type === 'pull') {
        const p = r.pull, t = p.cell;
        if (s <= t) {
          let reach = t;
          for (let q = t; q < s + len; q++) if (line[q] === 1) reach = q;
          p.reach = reach;
          r = { type: 'pull', cell: reach, depth: r.depth, pull: p };
          if (ev === 'cross' && evCell + 1 > reach - len + 1) r.wall = evCell; // the cross, not the cell, set the start
        } else {
          p.passed = true;
          r = { type: ev, cell: evCell, depth: r.depth, pull: p };
        }
      } else if (ev) {
        r = { type: ev, cell: evCell, depth: r.depth, pull: r.pull };
      }
      why[j] = r;
      return true;
    }
    const after = j => ({ type: 'after', depth: why[j - 1].depth, pull: why[j - 1].pull });
    for (let j = 0; j < k; j++) {
      if (!fit(j, j ? pos[j - 1] + clue[j - 1] + 1 : 0, j ? after(j) : { type: 'edge', depth: 0, pull: null })) return null;
    }
    for (;;) {
      let moved = false, b = 0;
      for (let t = 0; t < n && !moved; t++) {
        if (line[t] !== 1) continue;
        while (b < k && pos[b] + clue[b] <= t) b++;
        if (b < k && pos[b] <= t) continue; // covered
        if (b === 0) return null;          // a filled cell before the first block: nothing can cover it
        const nx = b < k ? why[b] : null;
        const depth = (nx ? nx.depth : 0) + 1;
        if (depth > maxDepth) continue;
        const i = b - 1;
        const pull = { block: i, cell: t, depth, prev: nx ? nx.pull : null, end: b === k };
        pulls++; if (depth > maxPull) maxPull = depth;
        if (!fit(i, t - clue[i] + 1, { type: 'pull', cell: t, depth, pull })) return null;
        for (let j = i + 1; j < k; j++) {
          if (pos[j] >= pos[j - 1] + clue[j - 1] + 1) break;
          if (!fit(j, pos[j - 1] + clue[j - 1] + 1, after(j))) return null;
        }
        moved = true;
      }
      if (!moved) break;
    }
    // a block that ended up where plain counting puts it needs no reason at all
    let pre = 0;
    for (let j = 0; j < k; j++) {
      if (pos[j] === pre) why[j] = { type: 'edge', depth: 0, pull: null };
      pre += clue[j] + 1;
    }
    return { pos, why, pulls, maxPull };
  }

  // The same, pushing right. Cells, blocks and pulls are mapped back to the original order.
  function pushRight(clue, line, maxDepth) {
    const n = line.length, k = clue.length;
    const res = pushLeft(clue.slice().reverse(), line.slice().reverse(), maxDepth);
    if (!res) return null;
    const seen = new Map();
    const mapPull = p => {
      if (!p) return null;
      if (!seen.has(p)) {
        seen.set(p, {
          block: k - 1 - p.block, cell: n - 1 - p.cell, reach: p.reach === undefined ? undefined : n - 1 - p.reach,
          passed: !!p.passed, depth: p.depth, prev: mapPull(p.prev), end: p.end,
        });
      }
      return seen.get(p);
    };
    const pos = new Array(k), why = new Array(k);
    for (let j = 0; j < k; j++) {
      const q = k - 1 - j, r = res.why[q];
      pos[j] = n - (res.pos[q] + clue[j]);
      why[j] = { type: r.type, depth: r.depth, pull: mapPull(r.pull) };
      if (r.cell !== undefined) why[j].cell = n - 1 - r.cell;
      if (r.wall !== undefined) why[j].wall = n - 1 - r.wall;
    }
    return { pos, why, pulls: res.pulls, maxPull: res.maxPull };
  }

  // Block ranges from human pushes: [{len, minStart, maxStart, maxEnd, whyL, whyR}] plus stats, or null.
  // With maxDepth = Infinity the ranges are exact (equal to blockRanges).
  function pushRanges(clue, line, maxDepth) {
    const L = pushLeft(clue, line, maxDepth);
    if (!L) return null;
    const R = pushRight(clue, line, maxDepth);
    if (!R) return null;
    const ranges = clue.map((len, j) => ({
      len, minStart: L.pos[j], maxStart: R.pos[j], maxEnd: R.pos[j] + len - 1, whyL: L.why[j], whyR: R.why[j],
    }));
    return { ranges, pulls: L.pulls + R.pulls, maxPull: Math.max(L.maxPull, R.maxPull) };
  }

  // Pulls deeper than this become the separate level-4 technique 'deep-push'.
  const SIMPLE_DEPTH = 1;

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
  // Each technique returns a list of {tech, cells:[{i,v}], info:{...}} with only NEW cells (line[i] === -1),
  // or null. `info` carries what the explanation needs. Ordered from easiest to hardest.

  const TECHS = [
    { id: 'empty-line', name: 'Empty line', level: 1 },
    { id: 'full-line', name: 'Whole line', level: 1 },
    { id: 'line-complete', name: 'All blocks placed', level: 1 },
    { id: 'overlap', name: 'Overlap', level: 1 },
    { id: 'unreachable', name: 'Out of reach', level: 1 },
    { id: 'edge-overlap', name: 'Anchored overlap', level: 2 },
    { id: 'complete-block', name: 'Finished block', level: 2 },
    { id: 'wall-extend', name: 'Grow from a wall', level: 2 },
    { id: 'small-gap', name: 'Gap too small', level: 3 },
    { id: 'no-merge', name: "Can't join", level: 3 },
    { id: 'deep-push', name: 'Domino push', level: 4 },
  ];
  const TECH_BY_ID = Object.fromEntries(TECHS.map(t => [t.id, t]));
  const TECH_ORDER = Object.fromEntries(TECHS.map((t, i) => [t.id, i]));

  function hasUnknown(line) { return line.indexOf(-1) >= 0; }
  function isBlankLine(line) { return line.every(v => v === -1); }
  function freshIn(line, a, b) { const out = []; for (let i = a; i <= b; i++) if (line[i] === -1) out.push(i); return out; }
  const fills = idxs => idxs.map(i => ({ i, v: 1 }));
  const crosses = idxs => idxs.map(i => ({ i, v: 0 }));

  function tEmptyLine(clue, line) {
    if (clue.length) return null;
    const cells = crosses(freshIn(line, 0, line.length - 1));
    return cells.length ? [{ tech: 'empty-line', cells, info: {} }] : null;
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
    return [{ tech: 'full-line', cells, info: { need } }];
  }

  function tLineComplete(clue, line) {
    // All blocks are visibly in place: the filled runs, read in order, equal the clue.
    const filled = runsOf(line, 1);
    if (filled.length !== clue.length) return null;
    for (let j = 0; j < clue.length; j++) if (filled[j][1] - filled[j][0] + 1 !== clue[j]) return null;
    const cells = crosses(freshIn(line, 0, line.length - 1));
    return cells.length ? [{ tech: 'line-complete', cells, info: {} }] : null;
  }

  // Overlap of each block's leftmost and rightmost position.
  // 'overlap': the extremes are the ones plain counting gives (one step for all such blocks);
  // 'edge-overlap': marks moved an extreme (one step per block, with the reason).
  function tOverlap(clue, line, ranges) {
    const n = line.length, need = sum(clue) + clue.length - 1, spare = n - need;
    const plain = { tech: 'overlap', cells: [], info: { n, need, spare, blocks: [] } };
    const out = [];
    let pre = 0;
    ranges.forEach((r, j) => {
      const blankL = pre;
      pre += r.len + 1;
      const from = r.maxStart, to = r.minStart + r.len - 1;
      if (from > to) return;
      const fresh = freshIn(line, from, to);
      if (!fresh.length) return;
      const b = { j, len: r.len, left: [r.minStart, r.minStart + r.len - 1], right: [r.maxStart, r.maxEnd], from, to };
      if (r.minStart === blankL && r.maxStart === blankL + spare) {
        plain.cells.push(...fills(fresh));
        plain.info.blocks.push(b);
      } else {
        Object.assign(b, { whyL: r.whyL, whyR: r.whyR });
        out.push({ tech: 'edge-overlap', cells: fills(fresh), info: { blocks: [b], block: b, ranges } });
      }
    });
    if (plain.cells.length) out.unshift(plain);
    return out.length ? out : null;
  }

  // Cells no block can reach, grouped into gaps (each gap knows the blocks on either side).
  function gapsOf(line, ranges) {
    const n = line.length, k = ranges.length;
    const cover = new Array(n).fill(false);
    for (const r of ranges) for (let i = r.minStart; i <= r.maxEnd; i++) cover[i] = true;
    const gaps = [];
    for (let i = 0; i < n;) {
      if (cover[i]) { i++; continue; }
      let b = i;
      while (b + 1 < n && !cover[b + 1]) b++;
      const fresh = freshIn(line, i, b);
      if (fresh.length) {
        let jr = 0;
        while (jr < k && ranges[jr].minStart <= b) jr++;
        gaps.push({ a: i, b, fresh, jl: jr - 1, jr });
      }
      i = b + 1;
    }
    return gaps;
  }

  function tUnreachable(clue, line, ranges) {
    if (!clue.length) return null;
    const gaps = gapsOf(line, ranges);
    if (!gaps.length) return null;
    const cells = crosses([].concat(...gaps.map(g => g.fresh)));
    return [{ tech: 'unreachable', cells, info: { gaps, ranges } }];
  }

  // Blocks whose range covers the run [a,b] (ignoring length).
  function blocksOver(ranges, a, b) {
    const out = [];
    ranges.forEach((r, j) => { if (r.minStart <= a && r.maxEnd >= b) out.push(j); });
    return out;
  }
  // Blocks that could contain the run [a,b] (range covers it and the block is long enough).
  function candidatesFor(ranges, a, b) {
    return blocksOver(ranges, a, b).filter(j => ranges[j].len >= b - a + 1);
  }

  function tCompleteBlock(clue, line, ranges) {
    const cells = [], runs = [];
    for (const [a, b] of runsOf(line, 1)) {
      const cand = candidatesFor(ranges, a, b);
      if (!cand.length) continue;
      const maxLen = Math.max(...cand.map(j => ranges[j].len));
      if (maxLen !== b - a + 1) continue;
      const ends = [];
      if (a - 1 >= 0 && line[a - 1] === -1) ends.push(a - 1);
      if (b + 1 < line.length && line[b + 1] === -1) ends.push(b + 1);
      if (!ends.length) continue;
      runs.push({ a, b, len: b - a + 1, ends });
      for (const i of ends) if (!cells.some(c => c.i === i)) cells.push({ i, v: 0 }); // two runs can share an end
    }
    return cells.length ? [{ tech: 'complete-block', cells, info: { runs } }] : null;
  }

  // A filled run near a wall (a cross or the end of the line): the block through it can't start before the
  // wall, and every block that can be there is at least m long, so it reaches at least m cells from the wall.
  function tWallExtend(clue, line, ranges) {
    const n = line.length, out = [];
    for (const [a, b] of runsOf(line, 1)) {
      const cand = candidatesFor(ranges, a, b);
      if (!cand.length) continue;
      const m = Math.min(...cand.map(j => ranges[j].len));
      let w = a - 1;
      while (w >= 0 && line[w] !== 0) w--;
      const reach = w + m; // the block starts at w+1 or later, so it ends at w+m or later
      if (reach > b) {
        const fresh = freshIn(line, b + 1, reach);
        if (fresh.length) out.push({ tech: 'wall-extend', cells: fills(fresh), info: { side: 'L', a, b, wall: w, n, m, reach, cand } });
      }
      let e = b + 1;
      while (e < n && line[e] !== 0) e++;
      const startBy = e - m; // the block ends at e-1 or earlier, so it starts at e-m or earlier
      if (startBy < a) {
        const fresh = freshIn(line, startBy, a - 1);
        if (fresh.length) out.push({ tech: 'wall-extend', cells: fills(fresh), info: { side: 'R', a, b, wall: e, n, m, reach: startBy, cand } });
      }
    }
    return out.length ? out : null;
  }

  function tSmallGap(clue, line, ranges) {
    const cells = [], gaps = [];
    for (const [a, b] of runsOf(line.map(v => (v === 0 ? 0 : 1)), 1)) { // maximal segments without crosses
      let anyFilled = false;
      for (let i = a; i <= b; i++) if (line[i] === 1) anyFilled = true;
      const fresh = freshIn(line, a, b);
      if (anyFilled || !fresh.length) continue;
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
      cells.push(...crosses(fresh));
    }
    return cells.length ? [{ tech: 'small-gap', cells, info: { gaps } }] : null;
  }

  function tNoMerge(clue, line, ranges) {
    const cells = [], joins = [];
    const runs = runsOf(line, 1);
    for (let q = 0; q + 1 < runs.length; q++) {
      const [a1, b1] = runs[q], [a2, b2] = runs[q + 1];
      if (a2 - b1 !== 2 || line[b1 + 1] !== -1) continue;
      const merged = b2 - a1 + 1;
      const over = blocksOver(ranges, a1, b2);
      const maxLen = over.length ? Math.max(...over.map(j => ranges[j].len)) : 0;
      if (merged <= maxLen) continue;
      joins.push({ i: b1 + 1, left: [a1, b1], right: [a2, b2], merged, maxLen });
      cells.push({ i: b1 + 1, v: 0 });
    }
    return cells.length ? [{ tech: 'no-merge', cells, info: { joins } }] : null;
  }

  // What the exact extremes add on top of the simple ones: overlaps and gaps that need a chain of pulls.
  function tDeepPush(clue, line, exact, taken) {
    const out = [];
    exact.forEach((r, j) => {
      const from = r.maxStart, to = r.minStart + r.len - 1;
      if (from > to) return;
      const fresh = freshIn(line, from, to).filter(i => !taken.has(i));
      if (!fresh.length) return;
      const b = { j, len: r.len, left: [r.minStart, r.minStart + r.len - 1], right: [r.maxStart, r.maxEnd], from, to, whyL: r.whyL, whyR: r.whyR };
      out.push({ tech: 'deep-push', cells: fills(fresh), info: { mode: 'overlap', block: b, ranges: exact } });
    });
    for (const g of gapsOf(line, exact)) {
      const fresh = g.fresh.filter(i => !taken.has(i));
      if (fresh.length) out.push({ tech: 'deep-push', cells: crosses(fresh), info: { mode: 'gap', gap: Object.assign({}, g, { fresh }), ranges: exact } });
    }
    return out.length ? out : null;
  }

  const RANGE_TECHS = [tOverlap, tUnreachable, tCompleteBlock, tWallExtend, tSmallGap, tNoMerge];

  // All deductions available on one line (each technique may give several).
  // Returns {list} or {error:true, list:[]} if the line contradicts its clue.
  function lineDeductions(clue, line) {
    if (!hasUnknown(line)) return { list: [] };
    if (!clue.length) {
      if (line.some(v => v === 1)) return { error: true, list: [] };
      return { list: tEmptyLine(clue, line) || [] };
    }
    const exact = pushRanges(clue, line, Infinity);
    if (!exact) return { error: true, list: [] };
    const simple = exact.maxPull <= SIMPLE_DEPTH ? exact : pushRanges(clue, line, SIMPLE_DEPTH);
    const list = [];
    const add = ds => { if (ds) list.push(...ds); };
    add(tFullLine(clue, line));
    add(tLineComplete(clue, line));
    for (const t of RANGE_TECHS) add(t(clue, line, simple.ranges));
    if (simple !== exact) {
      const taken = new Set();
      for (const d of list) for (const c of d.cells) taken.add(c.i);
      add(tDeepPush(clue, line, exact.ranges, taken));
    }
    return { list, pulls: exact.pulls, maxPull: exact.maxPull };
  }

  // ---------- explanations (English) ----------
  // Cells are 1-based within the line ("cell 4" of a row is its 4th cell from the left, of a column the 4th
  // from the top). Rows talk about left/right, columns about up/down.

  function listText(parts) {
    return parts.length <= 1 ? parts.join('') : parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
  }

  // 0-based indices -> "3–7, 9 and 12" (1-based ranges)
  function rangesText(idxs) {
    const s = [...new Set(idxs)].sort((a, b) => a - b);
    const parts = [];
    for (let p = 0; p < s.length;) {
      let q = p;
      while (q + 1 < s.length && s[q + 1] === s[q] + 1) q++;
      parts.push(q > p ? `${s[p] + 1}–${s[q] + 1}` : `${s[p] + 1}`);
      p = q + 1;
    }
    return { text: listText(parts), count: s.length };
  }

  function cellsText(idxs) {
    const { text, count } = rangesText(idxs);
    return (count === 1 ? 'cell ' : 'cells ') + text;
  }
  function spanCells(a, b) { return a === b ? `cell ${a + 1}` : `cells ${a + 1}–${b + 1}`; }
  function spanCount(spans) { return sum(spans.map(([a, b]) => b - a + 1)); }
  // [[a,b],...] -> "cells 3, 7–9 and 12" (or "cell 3")
  function spansText(spans) {
    return (spanCount(spans) === 1 ? 'cell ' : 'cells ') + listText(spans.map(([a, b]) => (a === b ? `${a + 1}` : `${a + 1}–${b + 1}`)));
  }
  const plural = (count, one, many) => (count === 1 ? one : many);
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  const paren = s => (s ? ` (${s})` : '');

  function lineName(kind, index) { return (kind === 'row' ? 'Row ' : 'Column ') + (index + 1); }

  const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
  function ordinal(n) {
    if (n <= ORDINALS.length) return ORDINALS[n - 1];
    const t = n % 100, u = n % 10;
    return n + (t >= 11 && t <= 13 ? 'th' : u === 1 ? 'st' : u === 2 ? 'nd' : u === 3 ? 'rd' : 'th');
  }
  function sameLen(clue, j) { let c = 0; for (const x of clue) if (x === clue[j]) c++; return c; }
  // "the block of 7", or "the second block of 2" when the clue has several 2s.
  function blockName(clue, j) {
    const len = clue[j];
    if (sameLen(clue, j) === 1) return `the block of ${len}`;
    let idx = 0;
    for (let q = 0; q < j; q++) if (clue[q] === len) idx++;
    return `the ${ordinal(idx + 1)} block of ${len}`;
  }
  // "the block of 7", "the blocks of 3, 11 and 7", or a list of full names when lengths repeat.
  function blocksName(clue, js) {
    if (js.length === 1) return blockName(clue, js[0]);
    if (js.every(j => sameLen(clue, j) === 1)) return `the blocks of ${listText(js.map(j => String(clue[j])))}`;
    return listText(js.map(j => blockName(clue, j)));
  }

  function dirWords(kind) {
    return kind === 'row'
      ? { lo: 'left', hi: 'right', before: 'to its left', after: 'to its right', loOf: 'left of', hiOf: 'right of' }
      : { lo: 'up', hi: 'down', before: 'above it', after: 'below it', loOf: 'above', hiOf: 'below' };
  }

  // Why block j can't go further towards side 'L' (left/up) or 'R' (right/down); '' for plain counting.
  function reasonText(r, side, clue, j, ranges, D) {
    if (!r) return '';
    const L = side === 'L';
    switch (r.type) {
      case 'cross':
        return `it doesn't fit ${L ? D.loOf : D.hiOf} the cross in cell ${r.cell + 1}`;
      case 'touch':
        // for the end block "it must reach it" is the same fact and easier to see
        if (j === (L ? clue.length - 1 : 0)) return `it's the ${L ? 'last' : 'first'} block, so it must reach the filled cell ${r.cell + 1}`;
        return `it can't ${L ? 'end' : 'start'} directly next to the filled cell ${r.cell + 1}`;
      case 'pull': {
        const wall = r.wall !== undefined ? `; the cross in cell ${r.wall + 1} is in the way` : '';
        if (r.pull.end) return `it's the ${L ? 'last' : 'first'} block, so it must reach the filled cell ${r.cell + 1}${wall}`;
        return `it must reach the filled cell ${r.cell + 1}, which the block ${L ? D.after : D.before} can't${wall}`;
      }
      case 'after':
        if (L && j > 0) return `${blockName(clue, j - 1)} ${D.before} ends at cell ${ranges[j - 1].minStart + clue[j - 1]} at the earliest`;
        if (!L && j + 1 < clue.length) return `${blockName(clue, j + 1)} ${D.after} starts at cell ${ranges[j + 1].maxStart + 1} at the latest`;
        return '';
      default:
        return '';
    }
  }

  // "pushing the blocks left, the block of 3 must reach the filled cell 9, so the block of 2 must ..."
  function chainText(r, side, clue, D) {
    const pulls = [];
    for (let p = r && r.pull; p; p = p.prev) pulls.unshift(p);
    if (!pulls.length) return '';
    const one = p => (p.passed
      ? `${blockName(clue, p.block)} must get past the filled cell ${p.cell + 1}`
      : `${blockName(clue, p.block)} must reach the filled cell ${(p.reach === undefined ? p.cell : p.reach) + 1}`);
    const more = pulls.length - 2;
    const parts = more > 0
      ? [one(pulls[0]), `after ${more} more ${plural(more, 'push', 'pushes')} like that ${one(pulls[pulls.length - 1])}`]
      : pulls.map(one);
    return `pushing the blocks ${side === 'L' ? D.lo : D.hi}, ${parts.join(', so ')}`;
  }

  function explain(step) {
    const { kind, index, clue, tech, info, cells } = step;
    const head = `${lineName(kind, index)} (clue ${clueText(clue)})`;
    const D = dirWords(kind);
    const idxs = cells.map(c => c.i);
    const n1 = idxs.length;
    const fillAll = (a, b) => (b - a + 1 === n1 ? '' : `, so fill ${cellsText(idxs)}`);
    switch (tech) {
      case 'empty-line':
        return `${head}: this line has no filled cells at all, so every cell gets a cross.`;
      case 'full-line':
        if (clue.length === 1) return `${head}: the block of ${clue[0]} takes the whole line, so every cell is filled.`;
        return `${head}: the blocks with one-cell gaps between them take exactly ${info.need} cells, the whole line. So every cell is known: fill the blocks and cross the gaps.`;
      case 'line-complete':
        return `${head}: every block is already filled in, so ${cellsText(idxs)} ${plural(n1, 'is', 'are')} empty.`;
      case 'overlap': {
        const bs = info.blocks, spans = bs.map(b => [b.from, b.to]), many = bs.length > 1, nc = spanCount(spans);
        const names = blocksName(clue, bs.map(b => b.j));
        if (info.spare === 0) {
          return `${head}: ${clue.length === 1 ? `the block of ${clue[0]} takes` : 'the blocks with one-cell gaps take'} the whole line, so nothing can move. Fill ${cellsText(idxs)}.`;
        }
        const room = clue.length === 1
          ? `the block of ${clue[0]} leaves ${info.spare} of the ${info.n} cells spare`
          : `the blocks with one-cell gaps need ${info.need} of the ${info.n} cells, leaving ${info.spare} spare`;
        return `${head}: ${room}. ${cap(clue.length === 1 ? 'it' : names)} ${many ? 'are' : 'is'} longer than ${info.spare}, ` +
          `so ${spansText(spans)} ${plural(nc, 'is', 'are')} filled however ${many ? 'they slide' : 'it slides'}.`;
      }
      case 'edge-overlap': {
        const b = info.block || info.blocks[0];
        const B = blockName(clue, b.j);
        if (b.left[0] === b.right[0]) {
          if (b.whyL && b.whyR && b.whyL.type === 'cross' && b.whyR.type === 'cross') {
            return `${head}: ${B} exactly fills the space between the crosses in cells ${b.whyL.cell + 1} and ${b.whyR.cell + 1}, so fill ${cellsText(idxs)}.`;
          }
          const why = [reasonText(b.whyL, 'L', clue, b.j, info.ranges, D), reasonText(b.whyR, 'R', clue, b.j, info.ranges, D)].filter(Boolean);
          return `${head}: ${B} fits only in ${spanCells(b.left[0], b.left[1])}${paren(why.join('; '))}, so fill ${cellsText(idxs)}.`;
        }
        const rl = reasonText(b.whyL, 'L', clue, b.j, info.ranges, D), rr = reasonText(b.whyR, 'R', clue, b.j, info.ranges, D);
        return `${head}: ${B} can't go further ${D.lo} than ${spanCells(b.left[0], b.left[1])}${paren(rl)}, ` +
          `or further ${D.hi} than ${spanCells(b.right[0], b.right[1])}${paren(rr)}. Either way it covers ${spanCells(b.from, b.to)}${fillAll(b.from, b.to)}.`;
      }
      case 'unreachable': {
        const gaps = info.gaps;
        if (gaps.length === 1) {
          const g = gaps[0], R = info.ranges, k = clue.length, parts = [];
          if (g.jl >= 0) parts.push(`${blockName(clue, g.jl)} can't end after cell ${R[g.jl].maxEnd + 1}${paren(reasonText(R[g.jl].whyR, 'R', clue, g.jl, R, D))}`);
          if (g.jr < k) parts.push(`${blockName(clue, g.jr)} can't start before cell ${R[g.jr].minStart + 1}${paren(reasonText(R[g.jr].whyL, 'L', clue, g.jr, R, D))}`);
          return `${head}: ${parts.join(' and ')}, so ${cellsText(g.fresh)} ${plural(g.fresh.length, 'stays', 'stay')} empty.`;
        }
        return `${head}: no block can reach ${cellsText(idxs)}, so ${n1 === 1 ? 'it stays' : 'they stay'} empty.`;
      }
      case 'complete-block': {
        const runs = info.runs;
        if (runs.length === 1) {
          const r = runs[0];
          return `${head}: no block longer than ${r.len} can reach the filled ${spanCells(r.a, r.b)}, so ${r.len === 1 ? 'it is a finished block' : 'they form a finished block'}: ` +
            `${cellsText(r.ends)} ${plural(r.ends.length, 'gets a cross', 'get crosses')}.`;
        }
        return `${head}: the filled runs in ${spansText(runs.map(r => [r.a, r.b])).replace(/^cells? /, 'cells ')} are each as long as the longest block that can reach them, ` +
          `so they are finished blocks: ${cellsText(idxs)} ${plural(n1, 'gets a cross', 'get crosses')}.`;
      }
      case 'wall-extend': {
        const { side, a, b, wall, m, n } = info;
        const run = spanCells(a, b);
        const who = info.cand.length === 1
          ? `it can only be ${blockName(clue, info.cand[0])}`
          : `every block that could be there is ${info.cand.every(j => clue[j] === m) ? '' : 'at least '}${m} long`;
        if (side === 'L') {
          const start = wall + 1 === a
            ? (wall >= 0 ? `starts just after the cross in cell ${wall + 1}` : 'starts at cell 1')
            : `starts within ${spanCells(wall + 1, a)}${wall >= 0 ? ` (there's a cross in cell ${wall + 1})` : ''}`;
          return `${head}: the block through ${run} ${start}, and ${who}. So it runs on to at least cell ${info.reach + 1}: fill ${cellsText(idxs)}.`;
        }
        const end = wall - 1 === b
          ? (wall < n ? `ends just before the cross in cell ${wall + 1}` : `ends at cell ${n}`)
          : `ends within ${spanCells(b, wall - 1)}${wall < n ? ` (there's a cross in cell ${wall + 1})` : ''}`;
        return `${head}: the block through ${run} ${end}, and ${who}. So it starts at cell ${info.reach + 1} or earlier: fill ${cellsText(idxs)}.`;
      }
      case 'small-gap': {
        const gaps = info.gaps;
        if (gaps.length === 1) {
          const g = gaps[0];
          if (!g.near.length) return `${head}: no block can reach the gap in ${spanCells(g.a, g.b)}, so it stays empty.`;
          if (g.near.every(x => x > g.size)) {
            const gap = g.size === 1 ? `cell ${g.a + 1} is a gap of one cell` : `the gap in ${spanCells(g.a, g.b)} has only ${g.size} cells`;
            const who = g.near.length === 1 ? `the only block that can reach it is ${g.near[0]} long` : `the blocks that can reach it are ${listText(g.near.map(String))} long`;
            return `${head}: ${gap}, but ${who}. So it stays empty.`;
          }
          return `${head}: none of the blocks that can reach the gap in ${spanCells(g.a, g.b)} fit inside it, so it stays empty.`;
        }
        return `${head}: the gaps in ${spansText(gaps.map(g => [g.a, g.b])).replace(/^cells? /, 'cells ')} are too small for the blocks that can reach them, so they stay empty.`;
      }
      case 'no-merge': {
        if (info.joins.length > 1) {
          return `${head}: filling any of ${cellsText(idxs)} would join two filled runs into one longer than any block that can be there. So they stay empty.`;
        }
        const parts = info.joins.map(j => {
          const limit = j.maxLen ? `no block that can be here is longer than ${j.maxLen}` : 'no single block can cover both';
          return `filling cell ${j.i + 1} would join ${spanCells(j.left[0], j.left[1])} to ${spanCells(j.right[0], j.right[1])}, making a run of ${j.merged}, but ${limit}`;
        });
        return `${head}: ${parts.join('; ')}. So ${cellsText(idxs)} ${plural(n1, 'stays', 'stay')} empty.`;
      }
      case 'deep-push': {
        // explain the longest chain of pulls; the other side is stated as a plain fact
        const R = info.ranges, k = clue.length;
        let sides, consequence;
        if (info.mode === 'overlap') {
          const b = info.block;
          sides = [[b.whyL, 'L'], [b.whyR, 'R']];
          const fill = b.to - b.from + 1 === n1 ? '' : `: fill ${cellsText(idxs)}`;
          consequence = b.left[0] === b.right[0]
            ? `${blockName(clue, b.j)} can only be in ${spanCells(b.left[0], b.left[1])}${fill}`
            : `${blockName(clue, b.j)} stays within ${spanCells(b.left[0], b.right[1])} and always covers ${spanCells(b.from, b.to)}${fill}`;
        } else {
          const g = info.gap, bounds = [];
          sides = [];
          if (g.jl >= 0) { sides.push([R[g.jl].whyR, 'R']); bounds.push(`${blockName(clue, g.jl)} can't end after cell ${R[g.jl].maxEnd + 1}`); }
          if (g.jr < k) { sides.push([R[g.jr].whyL, 'L']); bounds.push(`${blockName(clue, g.jr)} can't start before cell ${R[g.jr].minStart + 1}`); }
          consequence = `${bounds.join(' and ')}: ${cellsText(g.fresh)} ${plural(g.fresh.length, 'stays', 'stay')} empty`;
        }
        const depthOf = r => (r && r.pull ? r.pull.depth : 0);
        sides.sort((x, y) => depthOf(y[0]) - depthOf(x[0]));
        const chain = sides.length ? chainText(sides[0][0], sides[0][1], clue, D) : '';
        return `${head}: ${chain ? chain + '. So ' : ''}${consequence}.`;
      }
      default:
        return `${head}: ${TECH_BY_ID[tech] ? TECH_BY_ID[tech].name : tech}.`;
    }
  }

  // ---------- board solver ----------

  function getLine(grid, kind, index) {
    return kind === 'row' ? grid[index].slice() : grid.map(r => r[index]);
  }

  function techOrder(tech) { return tech in TECH_ORDER ? TECH_ORDER[tech] : TECHS.length; }

  // Deductions for one line of the grid, through the cache (keyed by line contents).
  function lineResult(kind, index, clue, grid, cache) {
    const line = getLine(grid, kind, index);
    const key = kind + index + '/' + clue.join(',') + ':' + line.join(''); // safe even if a cache is shared between puzzles
    let res = cache && cache.get(key);
    if (!res) { res = lineDeductions(clue, line); if (cache) cache.set(key, res); }
    return res;
  }

  // Pick the step to show: easiest technique first; among equals more new cells, then earlier lines (rows
  // before columns). `results` holds one lineDeductions result per line in that order.
  function pickStep(rows, cols, results) {
    let best = null, bestLine = -1;
    for (let li = 0; li < results.length; li++) {
      const res = results[li];
      const kind = li < rows.length ? 'row' : 'col', index = li < rows.length ? li : li - rows.length;
      const clue = kind === 'row' ? rows[index] : cols[index];
      if (res.error) return { error: true, kind, index, clue, text: `${lineName(kind, index)} (clue ${clueText(clue)}): the marks in this line don't fit its clue.` };
      for (const d of res.list) {
        const ord = techOrder(d.tech);
        if (!best || ord < best.ord || (ord === best.ord && d.cells.length > best.d.cells.length)) { best = { ord, d }; bestLine = li; }
      }
    }
    if (!best) return null;
    const kind = bestLine < rows.length ? 'row' : 'col', index = bestLine < rows.length ? bestLine : bestLine - rows.length;
    const clue = kind === 'row' ? rows[index] : cols[index], d = best.d;
    const step = { kind, index, clue, tech: d.tech, cells: d.cells, info: d.info };
    step.cellsRC = d.cells.map(({ i, v }) => (kind === 'row' ? { r: index, c: i, v } : { r: i, c: index, v }));
    step.text = explain(step);
    step.techName = TECH_BY_ID[d.tech].name;
    step.level = TECH_BY_ID[d.tech].level;
    return step;
  }

  // Find the next human step on a grid (2D array of -1/0/1). Returns step, {error}, or null when stuck/solved.
  // A step: {kind, index, clue, tech, techName, level, cells:[{i,v}], cellsRC:[{r,c,v}], info, text}
  // cache: optional Map reused between calls (results are keyed by line contents).
  function nextStep(rows, cols, grid, cache) {
    const results = [];
    for (let r = 0; r < rows.length; r++) {
      const res = lineResult('row', r, rows[r], grid, cache);
      results.push(res);
      if (res.error) return pickStep(rows, cols, results);
    }
    for (let c = 0; c < cols.length; c++) {
      const res = lineResult('col', c, cols[c], grid, cache);
      results.push(res);
      if (res.error) return pickStep(rows, cols, results);
    }
    return pickStep(rows, cols, results);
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
    const cache = (opts && opts.cache) || new Map();
    const limit = (opts && opts.maxSteps) || 100000;
    let status = 'stuck';
    const techCounts = {};
    if (sum(rows.map(sum)) !== sum(cols.map(sum))) return { status: 'contradiction', steps, grid, unknown: H * W, reason: 'sums', maxLevel: 0, techCounts };
    // same steps as calling nextStep() each time, but only the lines a step touched are read again
    const results = [];
    for (let r = 0; r < H; r++) results.push(lineResult('row', r, rows[r], grid, cache));
    for (let c = 0; c < W; c++) results.push(lineResult('col', c, cols[c], grid, cache));
    for (let n = 0; n < limit; n++) {
      const st = pickStep(rows, cols, results);
      if (st && st.error) { status = 'contradiction'; break; }
      if (!st) break;
      applyStep(grid, st);
      steps.push(st);
      const li = st.kind === 'row' ? st.index : H + st.index;
      results[li] = lineResult(st.kind, st.index, st.clue, grid, cache);
      for (const { r, c } of st.cellsRC) {
        if (st.kind === 'row') results[H + c] = lineResult('col', c, cols[c], grid, cache);
        else results[r] = lineResult('row', r, rows[r], grid, cache);
      }
    }
    let unknown = 0;
    for (const row of grid) for (const v of row) if (v === -1) unknown++;
    if (status !== 'contradiction') status = unknown === 0 ? 'solved' : 'stuck';
    if (status === 'solved') {
      // a fully determined grid must satisfy every clue
      for (let r = 0; r < H; r++) if (cluesOf(grid[r]).join() !== rows[r].join()) status = 'contradiction';
      for (let c = 0; c < W; c++) if (cluesOf(grid.map(x => x[c])).join() !== cols[c].join()) status = 'contradiction';
    }
    let maxLevel = 0;
    for (const s of steps) { techCounts[s.tech] = (techCounts[s.tech] || 0) + 1; maxLevel = Math.max(maxLevel, s.level); }
    return { status, steps, grid, unknown, maxLevel, techCounts };
  }

  // Difficulty 1..5 for a solved result. Size sets the base; on top of that: how many passes over the lines
  // the solve needs (steps per line), how much of it is level-2 reasoning, and any level-3/4 steps.
  // Calibrated on art-like and random boards: 5x5 -> 1, 10x10 -> 1-2, 15x15 -> 2-3, 30x25 -> 4-5.
  // A board can't be rated above 1 + area/100 (so a 5x5 is always 1 and a 10x10 at most 2).
  const SIZE_BASE = [[25, 0.6], [100, 1.3], [225, 2.2], [400, 3.0], [750, 3.8], [1200, 4.3]];
  function difficulty(result, W, H) {
    if (!result || result.status !== 'solved') return null;
    const area = W * H;
    let base = SIZE_BASE[SIZE_BASE.length - 1][1];
    if (area <= SIZE_BASE[0][0]) base = SIZE_BASE[0][1];
    else {
      for (let q = 1; q < SIZE_BASE.length; q++) {
        const [a0, b0] = SIZE_BASE[q - 1], [a1, b1] = SIZE_BASE[q];
        if (area <= a1) { base = b0 + (b1 - b0) * (area - a0) / (a1 - a0); break; }
      }
    }
    const steps = result.steps || [];
    const lv = [0, 0, 0, 0, 0];
    for (const s of steps) lv[Math.min(4, s.level || 1)]++;
    const clamp = (x, hi) => Math.max(0, Math.min(hi, x));
    const passes = steps.length / Math.max(1, W + H);
    const share2 = steps.length ? lv[2] / steps.length : 0;
    const bonus = clamp((passes - 2) * 0.25, 0.8) + clamp((share2 - 0.3) * 1.5, 0.4) +
      Math.min(0.6, 0.2 * lv[3]) + (lv[4] ? 0.6 + Math.min(0.4, 0.1 * (lv[4] - 1)) : 0);
    const cap = 1 + Math.floor(area / 100);
    return Math.max(1, Math.min(5, cap, Math.round(base + bonus)));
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
    // closed runs anywhere (e.g. a block the game's auto-cross capped in mid-line): a filled run with a cross or
    // the edge on both sides is one whole block. If only one clue number can be that block (it has the run's
    // length and its exact start range, leftmost to rightmost arrangement, contains the run's start), it is done.
    if (!error && clue.length) {
      let L = null, R = null;
      for (const [a, b] of filledRuns) {
        if ((a > 0 && line[a - 1] !== 0) || (b < n - 1 && line[b + 1] !== 0)) continue;
        if (!L) { L = leftmost(clue, line); R = rightmost(clue, line); if (!L || !R) break; }
        let only = -1;
        for (let k = 0; k < clue.length; k++) {
          if (clue[k] !== b - a + 1 || L[k] > a || R[k] < a) continue;
          if (only >= 0) { only = -1; break; }
          only = k;
        }
        if (only >= 0) done[only] = true;
      }
    }
    return { done, error };
  }

  // Cells that close finished blocks (the game's auto-cross). A filled run as long as the clue's biggest number
  // is certainly one whole block: no block is longer, so it can't grow, and both of its neighbours are empty.
  // Returns, in order and without repeats, the unknown (-1) cells right before and after every such run. With
  // `touched` (an array of indices), only runs that contain at least one of them count. Shorter runs are left
  // alone on purpose: with clue "3 5" a run of 3 may still be the start of the 5. line uses -1/0/1.
  function blockCaps(clue, line, touched) {
    if (!clue || !clue.length) return [];
    const max = Math.max(...clue), n = line.length, out = [];
    for (const [a, b] of runsOf(line, 1)) {
      if (b - a + 1 !== max) continue;
      if (touched && !touched.some(t => t >= a && t <= b)) continue;
      if (a > 0 && line[a - 1] === -1 && out[out.length - 1] !== a - 1) out.push(a - 1);
      if (b < n - 1 && line[b + 1] === -1) out.push(b + 1);
    }
    return out;
  }

  function checkWin(rows, cols, grid) {
    // grid cells: 1 filled, anything else empty
    for (let r = 0; r < rows.length; r++) if (cluesOf(grid[r].map(v => (v === 1 ? 1 : 0))).join() !== rows[r].join()) return false;
    for (let c = 0; c < cols.length; c++) if (cluesOf(grid.map(x => (x[c] === 1 ? 1 : 0))).join() !== cols[c].join()) return false;
    return true;
  }

  // Parse clue text typed by a person: lines separated by newlines or '/', numbers by spaces/commas.
  // Blank lines are skipped; a line "0" (or with no positive numbers) is an empty clue [].
  function parseClues(text) {
    const lines = String(text).split(/\r?\n|\//).map(s => s.trim()).filter(s => s.length);
    return lines.map(s => s.split(/[\s,;.]+/).filter(Boolean).map(Number).filter(x => x > 0));
  }

  const api = {
    cluesOf, puzzleClues, clueText, leftmost, rightmost, blockRanges, pushLeft, pushRight, pushRanges,
    lineDeductions, explain, nextStep, applyStep, solveHuman, difficulty, dpSolveLine, clueStatus, blockCaps, checkWin,
    parseClues, TECHS, TECH_BY_ID,
  };
  root.EdokuCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
