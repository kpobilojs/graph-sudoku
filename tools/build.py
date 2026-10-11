#!/usr/bin/env python3
"""Assemble the game from src/game.html + puzzles/*.json.

Outputs:
  docs/index.html      full HTML document (GitHub Pages / open locally)
  dist/artifact.html   the same page as a fragment (no doctype/html/head/body) for Claude Artifact publishing

src/game.html must contain the exact markers  /*@@CORE@@*/  and  /*@@PUZZLES@@*/  (each once, each inside
its own <script>). CORE is replaced by src/core.js (window.HanamiCore). PUZZLES is replaced by:
  window.HANAMI_DATA = {"categories":[{"id","title","subtitle","free":true,"puzzles":[...]}]};
Each puzzle: {"id","title","w","h","palette":{key:"#rrggbb"},"art":[rows],"difficulty":1-5,"steps":N}
('.' = empty). difficulty/steps come from the human solver (tools/human.js).

Category order and membership come from puzzles/order.json:
  {"categories":[{"id":"first","title":"Первые шаги","subtitle":"...","puzzles":["id1","id2"]}]}
Puzzles missing from order.json are appended to a final "Разное" category.
Usage: python3 tools/build.py [--allow-rejected]
"""
import json, os, sys, glob, subprocess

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
                "palette": p["palette"], "art": p["art"], "difficulty": h.get("difficulty"), "steps": h.get("steps")}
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
        cats.append({"id": cat["id"], "title": cat["title"], "subtitle": cat.get("subtitle", ""),
                     "free": cat.get("free", True), "puzzles": ps})
    rest = sorted(set(files) - used)
    if rest:
        ps = []
        for pid in rest:
            p = json.load(open(files[pid], encoding="utf-8"))
            ps.append(entry(p))
        ps.sort(key=lambda p: p["w"] * p["h"])
        cats.append({"id": "misc", "title": "Разное", "subtitle": "", "free": True, "puzzles": ps})
    data = "window.HANAMI_DATA = " + json.dumps({"categories": cats}, ensure_ascii=False, separators=(",", ":")) + ";"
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
    full = ('<!doctype html>\n<html lang="ru">\n<head>\n<meta charset="utf-8">\n'
            '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n'
            '</head>\n<body>\n' + out + '\n</body>\n</html>\n')
    dst = os.path.join(ROOT, "docs", "index.html")
    open(dst, "w", encoding="utf-8").write(full)
    n = sum(len(c["puzzles"]) for c in cats)
    print(f"built {dst} and {frag}: {n} puzzles in {len(cats)} categories, {len(out)//1024} KB")


if __name__ == "__main__":
    main()
