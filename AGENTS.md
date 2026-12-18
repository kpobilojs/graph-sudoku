# Edoku: notes for coding agents (Codex, Claude, …)

Edoku (絵読, "reading a picture") is a browser nonogram game: picture logic puzzles. It will be released
first on itch.io as an HTML5 game. `SPEC.md` is the full product spec; read it before larger changes.

## Rules that must not break

1. **Every puzzle is solvable by human reasoning, never by guessing.** `src/core.js` is a *human-style*
   solver. It uses named techniques (Overlap, Out of reach, Anchored overlap, Finished block, …), applied one
   line at a time and each with a plain-English explanation. A puzzle ships only if
   `python3 tools/nonogram.py check-all` prints ACCEPTED for it, which means a unique solution AND the human
   solver finishes it from an empty grid. Do not "fix" a rejected puzzle by making the solver stronger than a
   careful person; change the picture instead.
2. **All solving logic lives in `src/core.js`** (`window.EdokuCore`). The UI never re-implements it. Hints,
   the Walkthrough and the Solver screen all call `EdokuCore`. Keep its exported API stable; adding fields is
   fine. Core changes need `npm run test:core` to stay green, including its soundness fuzz test.
3. **English only.** Every player-visible string is English.
4. **itch.io constraints.** The game runs inside an iframe.
   - Every `localStorage` key starts with `edoku.v1.`. itch shares one origin between all games, so never
     call `clear()` and never touch other keys. Storage access is always wrapped in try/catch.
   - No network in the itch build: fonts are bundled by `tools/build.py --itch` from the
     `<!--@@FONTS-BEGIN-->…<!--@@FONTS-END-->` block. No CDNs, no remote images.
   - The game screen fits the viewport with no page scroll: 960×640, 1280×800 and 390×844 phones.
5. **`src/game.html` is a fragment**: no doctype/html/head/body; the build wraps it. Keep the markers
   `/*@@CORE@@*/` and `/*@@PUZZLES@@*/` (each exactly once) and the FONTS block. No
   `alert/confirm/prompt`. Never edit `docs/index.html` by hand: it is build output.
6. **The game is free: every level ships to everyone.**

## Redesigning the look (the current look is a placeholder)

The visual design is expected to change completely. Everything is set up so a reskin touches only:
- **the THEME block** at the top of the `<style>` in `src/game.html`: colours (light and dark), fonts,
  radii, shadows, spacing and clue font sizes. Component CSS uses only these tokens. Canvas drawing reads
  them too (via `getComputedStyle`), so the board, thumbnails and clue numbers follow automatically.
- **the `decor` module** in the script: the sakura branches, falling petals, washi texture and hanko 完
  stamp. It is optional and removable. The game talks to it only through `Deco('<name>', …)`, which
  ignores a missing or failing module.
- **the fonts** in the FONTS block (Google Fonts links). The itch build subsets and bundles whatever is
  linked there.
- **markup and CSS layout**, as long as the stable hooks stay: `data-screen`, `data-act`, `data-tool`,
  `data-board`, `data-set` (the settings inputs), `data-sheet`, `data-count` (the filter counts), the `data-more`
  attribute the script sets on a sheet's panel or a chip row that can still scroll (the CSS fades that edge), element
  ids used by tests (e.g. `#wc-stars`, `#wc-bonus`, `#wc-bonus-n`, `#wc-note-n`, `#wc-clean`, `#g-filter`, `#g-none`,
  `#continue`, `#lsn-toc`), and `window.EdokuDebug`. The e2e and QA suites drive the game through these.

Keep it working in both light and dark themes (`prefers-color-scheme` plus `data-theme`), with
`prefers-reduced-motion`, and from 360px phones to desktop.

## Commands

```bash
npm install                 # once: playwright-core for the browser tests (uses Google Chrome if installed;
                            # otherwise: npx playwright-core install chromium)
npm run build               # docs/index.html (+ dist/artifact.html)
npm run build:itch          # + dist/itch/ and dist/edoku-itch.zip (needs network once for fonts)
npm run check               # validate all puzzles (unique + human-solvable), writes previews/<id>.png
npm run test:core           # solver tests (soundness fuzz, explanations, puzzles)
npm run test:e2e            # browser tests: desktop / 960×640 / phone × light / dark, ~2 min
npm run test:qa             # adversarial QA suites (qa-adversarial, qa-counter-caps, qa-adapt, qa-free), ~15 min
```

Before finishing any change, run `npm run build`, `npm run test:core` and `npm run test:e2e`. Also look at
the screenshots in `test-output/`.

## Layout

```
src/core.js         human-logic solver + clue utilities (node + browser)
src/game.html       the whole UI (fragment; CSS + JS inline)
puzzles/*.json      levels: {"id","title","palette":{char:"#rrggbb"},"art":[rows]}, '.' = empty
puzzles/order.json  packs (Dawn / Noon / Dusk) and order
tools/              nonogram.py (validator), human.js, build.py
tests/              core.test.js, e2e.test.js, qa-*.test.js, fixtures/ (test-only puzzles)
docs/index.html     build output
```

`tests/fixtures/t-paw.json` is someone else's puzzle, transcribed for testing. It must never ship as a
level.
