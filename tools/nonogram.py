#!/usr/bin/env python3
"""Nonogram puzzle validator for Edoku.

Usage:
  python3 tools/nonogram.py check puzzles/<id>.json [...]   # validate, solve, render preview
  python3 tools/nonogram.py check-all                       # every puzzles/*.json
  python3 tools/nonogram.py clues "5 2 2 5/4 4..." "25/4 5/..."  # solve from raw clues (rows / cols)

Puzzle file format (puzzles/<id>.json):
{
  "id": "koi",                      # kebab-case, equals file name
  "title": "Koi",                     # English title shown in game
  "palette": {"k": "#1d1d1f", "o": "#e8692c", "w": "#f6f1e7"},
  "art": ["..kk..", ".kook.", ...]  # '.' = empty cell; any palette key = filled cell
}
All rows of "art" must have equal length. Every non-'.' char must be a palette key.
A puzzle is ACCEPTED only when it has exactly one solution AND the HUMAN solver
(src/core.js via tools/human.js: overlap, unreachable cells, complete block, small gap,
no-merge, ...) solves it from an empty grid without guessing. Pure machine line logic is
not enough — players must be able to think their way through every cell. The tool prints an ASCII render and
writes previews/<id>.png (left: coloured art, right: what the player draws).
Exit code 0 = all accepted, 1 = something failed.
"""
import json, os, sys, glob, subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def clues_of(line):
    out, run = [], 0
    for v in line:
        if v:
            run += 1
        elif run:
            out.append(run); run = 0
    if run:
        out.append(run)
    return out


def solve_line(clue, line):
    """line: list of -1 (unknown) / 0 (empty) / 1 (filled). Returns refined list or None."""
    n, k = len(line), len(clue)
    # suffix check: no forced-filled cell from i to end
    filled_from = [False] * (n + 1)
    for i in range(n - 1, -1, -1):
        filled_from[i] = filled_from[i + 1] or line[i] == 1
    # prefix count of zeros for quick block validity
    zeros = [0] * (n + 1)
    for i in range(n):
        zeros[i + 1] = zeros[i] + (line[i] == 0)
    memo = {}

    def can(i, j):
        if i > n:
            i = n
        key = (i, j)
        if key in memo:
            return memo[key]
        if j == k:
            r = not filled_from[i]
        else:
            b = clue[j]; r = False
            s = i
            while s + b <= n:
                if zeros[s + b] - zeros[s] == 0 and (s + b == n or line[s + b] != 1):
                    if can(s + b + 1, j + 1):
                        r = True; break
                if line[s] == 1:
                    break
                s += 1
        memo[key] = r
        return r

    if not can(0, 0):
        return None
    can_fill = [False] * n
    can_empty = [False] * n
    seen = set()
    stack = [(0, 0)]
    while stack:
        i, j = stack.pop()
        if i > n:
            i = n
        if (i, j) in seen:
            continue
        seen.add((i, j))
        if j == k:
            for t in range(i, n):
                can_empty[t] = True
            continue
        b = clue[j]
        s = i
        while s + b <= n:
            if zeros[s + b] - zeros[s] == 0 and (s + b == n or line[s + b] != 1) and can(s + b + 1, j + 1):
                for t in range(i, s):
                    can_empty[t] = True
                for t in range(s, s + b):
                    can_fill[t] = True
                if s + b < n:
                    can_empty[s + b] = True
                stack.append((s + b + 1, j + 1))
            if line[s] == 1:
                break
            s += 1
    out = []
    for t in range(n):
        if can_fill[t] and can_empty[t]:
            out.append(-1)
        elif can_fill[t]:
            out.append(1)
        else:
            out.append(0)
    return out


def propagate(R, C, g):
    """In-place line-logic propagation. Returns (grid or None, sweeps)."""
    H, W = len(R), len(C)
    dirty_r, dirty_c = set(range(H)), set(range(W))
    sweeps = 0
    while dirty_r or dirty_c:
        sweeps += 1
        for r in sorted(dirty_r):
            nl = solve_line(R[r], g[r])
            if nl is None:
                return None, sweeps
            for c in range(W):
                if g[r][c] == -1 and nl[c] != -1:
                    g[r][c] = nl[c]; dirty_c.add(c)
        dirty_r = set()
        for c in sorted(dirty_c):
            col = [g[r][c] for r in range(H)]
            nl = solve_line(C[c], col)
            if nl is None:
                return None, sweeps
            for r in range(H):
                if g[r][c] == -1 and nl[r] != -1:
                    g[r][c] = nl[r]; dirty_r.add(r)
        dirty_c = set()
    return g, sweeps


def count_solutions(R, C, limit=2, max_nodes=20000):
    H, W = len(R), len(C)
    sols, nodes = [], [0]

    def rec(g):
        if len(sols) >= limit or nodes[0] > max_nodes:
            return
        nodes[0] += 1
        g, _ = propagate(R, C, g)
        if g is None:
            return
        for r in range(H):
            for c in range(W):
                if g[r][c] == -1:
                    for v in (1, 0):
                        g2 = [row[:] for row in g]; g2[r][c] = v
                        rec(g2)
                    return
        sols.append(g)
    rec([[-1] * W for _ in range(H)])
    return sols, nodes[0] > max_nodes


def analyse(R, C):
    H, W = len(R), len(C)
    if sum(map(sum, R)) != sum(map(sum, C)):
        return {"ok": False, "error": "row clue sum != column clue sum"}
    g, sweeps = propagate(R, C, [[-1] * W for _ in range(H)])
    if g is None:
        return {"ok": False, "error": "contradiction: no solution"}
    unknown = sum(v == -1 for row in g for v in row)
    res = {"line_solvable": unknown == 0, "unknown_after_logic": unknown, "sweeps": sweeps,
           "logic_grid": g}
    sols, aborted = count_solutions(R, C)
    res["solutions"] = len(sols) if not aborted else f">= {len(sols)} (search aborted)"
    res["unique"] = len(sols) == 1 and not aborted
    res["ok"] = res["unique"] and res["line_solvable"]
    res["solution"] = sols[0] if sols else None
    res["alt_solution"] = sols[1] if len(sols) > 1 else None
    return res


def render_png(path, art, palette, solution_bits):
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        return False
    H, W = len(art), len(art[0])
    cs = max(8, min(24, 480 // max(W, H)))
    gap = cs * 2
    img = Image.new("RGB", (W * cs * 2 + gap, H * cs), (247, 242, 232))
    d = ImageDraw.Draw(img)

    def hexrgb(h):
        h = h.lstrip('#')
        return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))
    for r in range(H):
        for c in range(W):
            ch = art[r][c]
            if ch != '.':
                d.rectangle([c * cs, r * cs, c * cs + cs - 1, r * cs + cs - 1], fill=hexrgb(palette[ch]))
            ox = W * cs + gap
            if solution_bits[r][c]:
                d.rectangle([ox + c * cs, r * cs, ox + c * cs + cs - 1, r * cs + cs - 1], fill=(30, 30, 34))
            else:
                d.rectangle([ox + c * cs, r * cs, ox + c * cs + cs - 1, r * cs + cs - 1], outline=(222, 214, 200))
    img.save(path)
    return True


def ascii_art(bits):
    return "\n".join("".join("██" if v == 1 else ("??" if v == -1 else "· ") for v in row) for row in bits)


def check_file(path):
    name = os.path.basename(path)
    errs = []
    try:
        p = json.load(open(path, encoding="utf-8"))
    except Exception as e:
        return False, f"{name}: invalid JSON: {e}"
    for key in ("id", "title", "palette", "art"):
        if key not in p:
            errs.append(f"missing key '{key}'")
    if errs:
        return False, f"{name}: " + "; ".join(errs)
    art, pal = p["art"], p["palette"]
    if p["id"] + ".json" != name:
        errs.append(f"id '{p['id']}' does not match file name")
    if not art or any(len(row) != len(art[0]) for row in art):
        errs.append("art rows have unequal lengths: " + str(sorted({len(r) for r in art})))
        return False, f"{name}: " + "; ".join(errs)
    if '.' in pal:
        errs.append("'.' must not be a palette key")
    bad = sorted({ch for row in art for ch in row if ch != '.' and ch not in pal})
    if bad:
        errs.append(f"chars not in palette: {bad}")
    for k, v in pal.items():
        if not (isinstance(v, str) and v.startswith('#') and len(v) == 7):
            errs.append(f"palette '{k}' must be #rrggbb, got {v!r}")
    if errs:
        return False, f"{name}: " + "; ".join(errs)
    bits = [[0 if ch == '.' else 1 for ch in row] for row in art]
    H, W = len(bits), len(bits[0])
    R = [clues_of(row) for row in bits]
    C = [clues_of([bits[r][c] for r in range(H)]) for c in range(W)]
    empty_lines = sum(1 for x in R + C if not x)
    res = analyse(R, C)
    hum = None
    try:
        out = subprocess.run(["node", os.path.join(ROOT, "tools", "human.js"), path], capture_output=True, text=True, timeout=120)
        hum = json.loads(out.stdout.strip().splitlines()[-1])
    except Exception as e:
        hum = {"status": "error", "error": str(e)}
    filled = sum(map(sum, bits))
    lines = [f"== {name}: \"{p['title']}\" {W}x{H}, filled {filled}/{W*H} ({100*filled//(W*H)}%), empty lines {empty_lines}"]
    if "error" in res:
        lines.append("   ERROR: " + res["error"])
        return False, "\n".join(lines)
    lines.append(f"   machine: line_solvable={res['line_solvable']} (unknown after logic: {res['unknown_after_logic']}), solutions={res['solutions']}")
    human_ok = hum.get("status") == "solved" and not hum.get("unsound")
    lines.append(f"   human: status={hum.get('status')} steps={hum.get('steps')} unknown={hum.get('unknown')} "
                 f"difficulty={hum.get('difficulty')} techniques={hum.get('techCounts')}")
    if hum.get("unsound"):
        lines.append(f"   !! UNSOUND human deductions (solver bug, report it): {hum['unsound']}")
    ok = res["ok"] and human_ok
    lines.append(f"   {'ACCEPTED' if ok else 'REJECTED'}")
    if res["ok"] and not human_ok and hum.get("stuck"):
        lines.append("   Human solver got stuck here ('?' = cells a person cannot deduce yet — change the art near them):")
        lines.append("\n".join("   " + row for row in hum["stuck"]))
    if not res["ok"]:
        lines.append("   State after pure line logic ('??' = undetermined cells — change the art around them):")
        lines.append(ascii_art(res["logic_grid"]))
        if res["alt_solution"]:
            diff = [(r, c) for r in range(H) for c in range(W) if res["alt_solution"][r][c] != bits[r][c]]
            lines.append(f"   An alternative solution differs from the art at (row,col) 0-based: {diff[:40]}")
    else:
        lines.append(ascii_art(bits))
    prev = os.path.join(ROOT, "previews", p["id"] + ".png")
    os.makedirs(os.path.dirname(prev), exist_ok=True)
    if render_png(prev, art, pal, bits):
        lines.append(f"   preview: {prev}  (Read it to look at the picture)")
    return ok, "\n".join(lines)


def main():
    if len(sys.argv) < 2:
        print(__doc__); sys.exit(2)
    cmd = sys.argv[1]
    if cmd == "clues":
        R = [list(map(int, x.split())) for x in sys.argv[2].split("/")]
        C = [list(map(int, x.split())) for x in sys.argv[3].split("/")]
        res = analyse(R, C)
        print({k: v for k, v in res.items() if k not in ("logic_grid", "solution", "alt_solution")})
        if res.get("solution"):
            print(ascii_art(res["solution"]))
        sys.exit(0 if res.get("ok") else 1)
    files = sys.argv[2:] if cmd == "check" else sorted(glob.glob(os.path.join(ROOT, "puzzles", "*.json")))
    files = [f for f in files if not f.endswith("order.json")]
    all_ok = True
    for f in files:
        ok, report = check_file(f)
        all_ok &= ok
        print(report)
    print(f"\n{sum(1 for _ in files)} file(s), {'ALL ACCEPTED' if all_ok else 'SOME REJECTED'}")
    sys.exit(0 if all_ok else 1)


if __name__ == "__main__":
    main()
