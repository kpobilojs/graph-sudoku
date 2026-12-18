#!/usr/bin/env python3
"""Assemble the game from src/game.html + puzzles/*.json.

Outputs:
  docs/index.html      full HTML document (open locally / GitHub Pages; fonts from Google Fonts)
  dist/artifact.html   the same page as a fragment (no doctype/html/head/body) for Claude Artifact publishing
  with --itch also:
  dist/itch/index.html + dist/itch/fonts/*.woff2 and dist/edoku-itch.zip — the itch.io upload. Fully
                       offline: the <!--@@FONTS-BEGIN-->…<!--@@FONTS-END--> block is replaced by bundled
                       @font-face rules; each font is subset (Google Fonts &text=) to the glyphs the page uses.
                       Font files are cached in tools/.fontcache/ (first --itch build needs network).

src/game.html must contain the exact markers  /*@@CORE@@*/  and  /*@@PUZZLES@@*/  (each once, each inside
its own <script>). CORE is replaced by src/core.js (window.EdokuCore). PUZZLES is replaced by:
  window.EDOKU_DATA = {"categories":[{"id","title","subtitle","puzzles":[...]}]};
Each puzzle: {"id","title","w","h","palette":{key:"#rrggbb"},"art":[rows],"difficulty":1-5,"steps":N,"stars":S}
('.' = empty). difficulty/steps come from the human solver (tools/human.js). stars is the puzzle's reward for its
first solve: round(steps / 3) + 5 (the game adds a +25% no-hints bonus, rounded up, on top).

Category order and membership come from puzzles/order.json:
  {"categories":[{"id":"first","title":"Dawn","subtitle":"...","puzzles":["id1","id2"]}]}
Puzzles missing from order.json are appended to a final "More" category.
Usage: python3 tools/build.py [--allow-rejected]
"""
import json, os, sys, glob, subprocess, re, hashlib, math, zipfile, urllib.request, urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MARK = "/*@@PUZZLES@@*/"
CORE_MARK = "/*@@CORE@@*/"


def main():
    allow = "--allow-rejected" in sys.argv
    files = {os.path.basename(f)[:-5]: f for f in glob.glob(os.path.join(ROOT, "puzzles", "*.json"))
             if not f.endswith("order.json")}
    chk = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "nonogram.py"), "check", *files.values()],
                         capture_output=True, text=True)
    rejected = [l for l in chk.stdout.splitlines() if l.startswith("== ")]
    if chk.returncode != 0:
        print(chk.stdout[-4000:])
        if not allow:
            sys.exit("build aborted: some puzzles are rejected (use --allow-rejected to build anyway)")
    hum = {}
    out = subprocess.run(["node", os.path.join(ROOT, "tools", "human.js"), *files.values()], capture_output=True, text=True)
    for line in out.stdout.splitlines():
        try:
            h = json.loads(line); hum[h.get("id")] = h
        except Exception:
            pass

    def entry(p):
        h = hum.get(p["id"], {})
        return {"id": p["id"], "title": p["title"], "w": len(p["art"][0]), "h": len(p["art"]),
                "palette": p["palette"], "art": p["art"], "difficulty": h.get("difficulty"), "steps": h.get("steps"),
                "stars": stars_for(h.get("steps"))}
    order_path = os.path.join(ROOT, "puzzles", "order.json")
    order = json.load(open(order_path, encoding="utf-8")) if os.path.exists(order_path) else {"categories": []}
    used, cats = set(), []
    for cat in order["categories"]:
        ps = []
        for pid in cat["puzzles"]:
            if pid not in files:
                print(f"warning: order.json lists missing puzzle '{pid}'"); continue
            p = json.load(open(files[pid], encoding="utf-8"))
            ps.append(entry(p))
            used.add(pid)
        cats.append({"id": cat["id"], "title": cat["title"], "subtitle": cat.get("subtitle", ""), "puzzles": ps})
    rest = sorted(set(files) - used)
    if rest:
        ps = []
        for pid in rest:
            p = json.load(open(files[pid], encoding="utf-8"))
            ps.append(entry(p))
        ps.sort(key=lambda p: p["w"] * p["h"])
        cats.append({"id": "misc", "title": "More", "subtitle": "", "puzzles": ps})
    data = "window.EDOKU_DATA = " + json.dumps({"categories": cats}, ensure_ascii=False, separators=(",", ":")) + ";"
    src = open(os.path.join(ROOT, "src", "game.html"), encoding="utf-8").read()
    for m in (MARK, CORE_MARK):
        if src.count(m) != 1:
            sys.exit(f"src/game.html must contain the marker {m} exactly once")
    core = open(os.path.join(ROOT, "src", "core.js"), encoding="utf-8").read()
    out = src.replace(CORE_MARK, core).replace(MARK, data)
    for d in ("docs", "dist"):
        os.makedirs(os.path.join(ROOT, d), exist_ok=True)
    frag = os.path.join(ROOT, "dist", "artifact.html")
    open(frag, "w", encoding="utf-8").write(out)
    dst = os.path.join(ROOT, "docs", "index.html")
    open(dst, "w", encoding="utf-8").write(full_document(out))
    n = sum(len(c["puzzles"]) for c in cats)
    print(f"built {dst} and {frag}: {n} puzzles in {len(cats)} categories, {len(out)//1024} KB")
    if "--itch" in sys.argv:
        build_itch(out)


def stars_for(steps):
    """The reward for a puzzle's first solve: round(steps / 3) + 5, steps = the human solver's step count.
    Rounds half up like the game's Math.round (steps / 3 never ends in .5, but stay explicit)."""
    if not isinstance(steps, int) or steps < 0:
        return None
    return math.floor(steps / 3 + 0.5) + 5


FONTS_RE = re.compile(r"<!--@@FONTS-BEGIN-->.*?<!--@@FONTS-END-->", re.S)
SEARCH_META = ('<meta name="claude:search" content="Edoku is a free picture logic puzzle game (nonograms, also '
               'called Japanese crosswords, griddlers or paint by numbers). Fill grid cells to match the number clues and '
               'reveal a pixel picture; every puzzle is solvable by logic alone, with hints that explain the next step '
               'and a step-by-step walkthrough. Calm washi-paper look with sakura branches.">')
TITLE_RE = re.compile(r"^\s*<title>.*?</title>", re.S)


def full_document(fragment):
    """Wrap the fragment: <title> and the fonts block go into <head>, the rest into <body>."""
    head = []
    m = TITLE_RE.search(fragment)
    if m:
        head.append(m.group(0).strip()); fragment = fragment[:m.start()] + fragment[m.end():]
    m = FONTS_RE.search(fragment)
    if m:
        head.append(m.group(0)); fragment = fragment[:m.start()] + fragment[m.end():]
    return ('<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n'
            '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n'
            + "\n".join(head) + "\n" + SEARCH_META + '\n</head>\n<body>\n' + fragment.strip() + '\n</body>\n</html>\n')


UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/124.0.0.0 Safari/537.36")  # makes Google Fonts serve woff2 with unicode-range subsets


def fetch(url):
    cache = os.path.join(ROOT, "tools", ".fontcache")
    os.makedirs(cache, exist_ok=True)
    path = os.path.join(cache, hashlib.sha1(url.encode()).hexdigest())
    if not os.path.exists(path):
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=60) as r:
            data = r.read()
        open(path, "wb").write(data)
    return open(path, "rb").read()


def parse_ranges(spec):
    out = []
    for part in spec.split(","):
        part = part.strip().upper().replace("U+", "")
        if "?" in part:
            lo, hi = int(part.replace("?", "0"), 16), int(part.replace("?", "F"), 16)
        elif "-" in part:
            a, b = part.split("-"); lo, hi = int(a, 16), int(b, 16)
        else:
            lo = hi = int(part, 16)
        out.append((lo, hi))
    return out


def build_itch(fragment):
    m = FONTS_RE.search(fragment)
    if not m:
        sys.exit("--itch: src/game.html has no <!--@@FONTS-BEGIN-->...<!--@@FONTS-END--> block")
    urls = re.findall(r'<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"', m.group(0))
    used = {ord(ch) for ch in fragment}
    # Ask Google Fonts for exactly the glyphs the page can show (&text=): printable ASCII plus every other
    # non-ideograph char in the page. Stylesheets that already pass &text= (the seal glyphs) are kept as is.
    glyphs = {chr(c) for c in range(0x20, 0x7F)} | {chr(c) for c in used
                                                     if c > 0x7F and not (0x3000 <= c <= 0x9FFF or 0xF900 <= c <= 0xFAFF)}
    text = urllib.parse.quote("".join(sorted(glyphs)), safe="")
    urls = [u if "text=" in u else u.replace("&amp;", "&") + "&text=" + text for u in urls]
    outdir = os.path.join(ROOT, "dist", "itch")
    fontdir = os.path.join(outdir, "fonts")
    if os.path.isdir(outdir):
        for f in glob.glob(os.path.join(fontdir, "*")) + glob.glob(os.path.join(outdir, "*.html")):
            os.remove(f)
    os.makedirs(fontdir, exist_ok=True)
    css_out, files = [], 0
    for url in urls:
        css = fetch(url.replace("&amp;", "&")).decode("utf-8")
        for block in re.findall(r"@font-face\s*{[^}]*}", css):
            rng = re.search(r"unicode-range:\s*([^;]+);", block)
            if rng and not any(lo <= cp <= hi for lo, hi in parse_ranges(rng.group(1)) for cp in used):
                continue
            src = re.search(r"url\((https://[^)]+)\)", block)
            if not src:
                continue
            fam = re.search(r"font-family:\s*'([^']+)'", block).group(1)
            wt = (re.search(r"font-weight:\s*(\d+)", block) or [None, "400"])[1]
            name = f"{fam.replace(' ', '')}-{wt}-{hashlib.sha1(src.group(1).encode()).hexdigest()[:8]}.woff2"
            open(os.path.join(fontdir, name), "wb").write(fetch(src.group(1)))
            files += 1
            css_out.append(block.replace(src.group(1), "fonts/" + name))
    bundled = "<style>/* bundled fonts (SIL OFL, from Google Fonts) */\n" + "\n".join(css_out) + "\n</style>"
    page = full_document(fragment[:m.start()] + "<!--@@FONTS-BEGIN-->" + bundled + "<!--@@FONTS-END-->" + fragment[m.end():])
    if re.search(r"https?://fonts\.(googleapis|gstatic)\.com", page):
        sys.exit("--itch: page still references Google Fonts")
    open(os.path.join(outdir, "index.html"), "w", encoding="utf-8").write(page)
    zpath = os.path.join(ROOT, "dist", "edoku-itch.zip")
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
        z.write(os.path.join(outdir, "index.html"), "index.html")
        for f in sorted(glob.glob(os.path.join(fontdir, "*.woff2"))):
            z.write(f, "fonts/" + os.path.basename(f))
    size = sum(os.path.getsize(f) for f in glob.glob(os.path.join(fontdir, "*"))) // 1024
    print(f"itch: {outdir}/index.html + {files} font files ({size} KB) -> {zpath} ({os.path.getsize(zpath)//1024} KB)")


if __name__ == "__main__":
    main()
