# Ханами — японские кроссворды (nonograms)

A browser clone of the classic "японские кроссворды" game genre (inspired by the Yandex Games title the
user was playing), with its **own** name, art and identity. Never use the names "Ямабуси"/"Yamabusi",
"Яндекс", or copy that game's artwork/pictures. All puzzles in `puzzles/` are original.

UI language: **Russian**. Code comments/identifiers: English.

**Version 1 scope (for play-testing):** a limited set of FREE levels (15 puzzles in 3 packs), the human-logic
solver (hints, step-by-step «Разбор», «Решатель» screen). NOT in v1: paid packs, level editor, community.
Keep the data model and code ready for them: puzzles come in packs (`categories[].free`), all solving logic
lives in the reusable `src/core.js`, persistence is keyed by puzzle id so user-made puzzles can be added later.

**The most important product rule (from the user):** the solver must reason like a person, not like a
machine, and every puzzle must be solvable by reasoning alone — no guessing, ever. `src/core.js` implements
a *human* solver: named techniques (Линия целиком, Все блоки на месте, Перекрытие, Недосягаемые клетки,
Перекрытие с опорой, Готовый блок, Узкий промежуток, Нельзя соединить) applied one line at a time, easiest
first, each step with a Russian explanation. `tools/nonogram.py` REJECTS any puzzle that this human solver
cannot finish from an empty grid (even if a machine line solver could). Do not re-implement solving logic in
the game — always call `HanamiCore`.

## Repository layout

```
SPEC.md               this file
src/core.js           HUMAN-LOGIC SOLVER + clue utilities (pure JS, no DOM; node + browser) — window.HanamiCore
src/game.html         the whole game UI: one HTML *fragment* (see "Page contract"), CSS + JS inline
puzzles/<id>.json     one puzzle each (format in tools/nonogram.py docstring)
puzzles/order.json    categories and order
tools/nonogram.py     validator: unique (machine) + solvable by the HUMAN solver, ASCII + PNG preview (previews/)
tools/human.js        node wrapper: runs src/core.js solveHuman on puzzle files (used by nonogram.py, build.py)
tools/build.py        injects puzzles into src/game.html → docs/index.html (+ dist/artifact.html)
tests/                automated tests (node + playwright-core), see "Testing"
docs/index.html       BUILD OUTPUT (GitHub Pages). Never edit by hand; run `python3 tools/build.py`.
```

`src/game.html` contains `<script>/*@@CORE@@*/</script>` (replaced by src/core.js) and the marker
`/*@@PUZZLES@@*/` exactly once inside another `<script>`; the build replaces it with
`window.HANAMI_DATA = {categories:[{id,title,subtitle,free,puzzles:[{id,title,w,h,palette,art,difficulty,steps}]}]};`
(`difficulty` 1–5 and `steps` come from the human solver).
`art` is an array of `h` strings of length `w`; `'.'` = empty cell, any other char = filled cell whose
colour (for the solved reveal) is `palette[char]`. The *player* only ever fills black/white; colours appear
when the puzzle is solved and on solved thumbnails. Game code must also work if `HANAMI_DATA` is missing
(show an empty-state message instead of crashing).

## Page contract (the page is also published as a Claude Artifact)

- `src/game.html` is a fragment: **no** `<!doctype>`, `<html>`, `<head>`, `<body>` tags. Start with
  `<title>Ханами</title>`, then `<link>` to Google Fonts, then `<style>`, then markup, then `<script>`.
  The build wraps it into a full document for `docs/index.html`.
- Include your own minimal reset because the fragment is used in both contexts: `body{margin:0}`,
  `[hidden]{display:none!important}`, `img{max-width:100%}`, keep `:root` padding for safe-area insets:
  `:root{padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}`.
- External resources: ONLY Google Fonts stylesheets (fonts.googleapis.com / fonts.gstatic.com). No other
  network, no CDN libraries needed (vanilla JS). No images from URLs — draw with CSS/SVG/canvas or inline
  data: URIs.
- No `alert()/confirm()/prompt()` (they are no-ops in the viewer). Build confirmations into the page
  (e.g. an inline "Точно сбросить? Да / Нет").
- No downloads, no `window.print()`, no `window.open`. Clipboard writes inside click handlers with
  try/catch + fallback to selecting the text in a readonly textarea.
- `localStorage` wrapped in try/catch everywhere; the game must work with storage unavailable.
- `location.hash` may only carry a bare token (`[A-Za-z0-9._~-]`), never `#key=value`.
- Theme: every colour is a CSS custom property defined on bare `:root` (light), redefined in
  `@media (prefers-color-scheme: dark){ :root:not([data-theme="light"]){…; color-scheme:dark} }` and again in
  `:root[data-theme="dark"]{…; color-scheme:dark}`. `body` sets `background: var(--paper)` explicitly.
  No literal colours in component rules that only read well in one theme. Canvas drawing reads the tokens
  via `getComputedStyle` and redraws on theme change (`matchMedia(...).addEventListener('change')` and a
  `MutationObserver` on `documentElement[data-theme]`).
- Works from 360px phone width to wide desktop. The page body never scrolls horizontally; side gutter
  ≥16px. Big boards scroll/zoom inside their own container.
- Hot reload hook (optional but nice): `window.claude?.hot?.snapshot(() => state)` and boot via
  `window.claude?.hot?.ready ? window.claude.hot.ready(start) : start(window.claude?.hot?.data ?? {})`.
- `prefers-reduced-motion`: disable petal fall, long transitions.
- Visible keyboard focus everywhere; buttons are real `<button>`s with `aria-label`s for icon buttons.

## Visual identity — "washi & sumi" (morning) / "yozakura" (night)

Layout concept: a quiet sheet of rice paper; the board is the hero; tools sit like brushes on a rest beside it
(right column on desktop, bottom bar on phones).

Tokens (adjust values if needed, keep the roles):
```
--paper      #efe9dc  (light) / #17161d (dark)   page background: washi; add a subtle fibre texture
                                                  (generated once on a canvas → data URL, or SVG turbulence)
--paper-2    #f7f3ea  / #201f28                  board and card surface
--ink        #23201d  / #ece5d6                  text and FILLED cells (sumi ink; moonlight in dark)
--ink-soft   #6f665c  / #a59c8e                  secondary text, done clues
--grid       #c8bba7  / #3a3845                  thin grid lines
--grid-bold  #8c7a64  / #6b6578                  every-5th line and board border
--sakura     #e7a1b4  / #f0a8bc                  accent wash: row/column highlight, hover, progress
--sakura-ink #b84a6e  / #f3b9c9                  accent text/icons on paper, active tool
--hanko      #c23b2e  / #e2513f                  vermilion seal: logo & "solved" stamp ONLY
--cross      #9a8d7d  / #8a8296                  the × marks
```
Fonts (Google Fonts, Cyrillic): display **Kurale** (titles), **Neucha** (clue numbers and UI labels — a
hand-lettered feel like ink on paper; use `font-variant-numeric: tabular-nums` where it helps), body
**PT Sans**. Seal glyphs: **Yuji Syuku** loaded with `&text=花見完` so only those glyphs download. Every family
has a real fallback stack (`Kurale, Georgia, serif` etc.).

Decor: a procedurally drawn sakura branch (canvas or SVG paths generated in JS: a few ink strokes + 5-petal
blossoms) in one corner of the gallery and the game screen; must not overlap the board or controls, and
hides on narrow screens if it would. The logo is a small vermilion hanko square with 花見 + the word «Ханами».
No emoji anywhere in the UI.

## Screens

### 1. Gallery (home)
- Header: hanko logo, «Ханами», tagline «японские кроссворды», overall stat «Решено 3 из 15».
- One section per category (title, subtitle). Cards in a responsive grid (2 columns on phones).
- Card: thumbnail canvas + title + size «15×15» + state:
  - new: blank paper grid with faint 5×5 subdivisions and a large «?»;
  - in progress: the player's current fills in ink + «заполнено 42%»;
  - solved: coloured art + small hanko «完» + best time; gold seal if solved without hints.
- Clicking a card opens the game. Keyboard accessible.
- «Как играть» button opens the help sheet; footer link to «Решатель».
- Card also shows difficulty as 1–5 small ink brush dots (from `difficulty`).
- Open the page in a realistic working state: the gallery with real puzzles (no splash screen).

### 2. Game
- Top bar: back «← Галерея», puzzle title, size, «заполнено N%» (filled cells / cells the solution fills,
  capped at 100%, counts what the player filled regardless of correctness — like the original), timer
  (mm:ss, pauses when the tab is hidden or the screen is left), hint counter.
- The board: column clues stacked bottom-aligned above each column, row clues right-aligned left of each
  row; a top-left corner cell (show the size or a mini-preview of the current fills). Thin lines between
  cells, bold every 5 cells and around the board, like the original. Filled cell = solid ink square;
  crossed cell = small ×; empty = paper.
- Hover/cursor crosshair: the hovered row and column (including their clue strips) get a soft sakura wash.
- Clue feedback: use `HanamiCore.clueStatus(clue, line)` (player line: fill = 1, cross = 0, blank = -1).
  Each clue number with `done[j]` turns `--ink-soft` (faded); when `error` is true the line's clues show in
  `--sakura-ink` with a dotted underline (gentle error hint) — only if the setting «Подсвечивать ошибки в
  строках» is on (default on).
- Win: when every row and every column matches its clue (checked against clues, not the stored art).
- Tools (right column on ≥900px; fixed bottom bar on phones with safe-area padding):
  Кисть (fill), Крестик (cross), Ластик (erase); Отменить / Повторить; Подсказка; Проверить; zoom − / +
  (and «вписать» fit); Сброс (with inline confirmation); Настройки.
- Settings sheet: «Подсветка строки и столбца», «Подсвечивать ошибки в строках», «Автокрестики: заполнять
  пустые клетки решённой строки крестиками», «Звук» (tiny WebAudio brush tick, default off).
  Persist settings.

### 3. Win overlay
- The board's ink cells transition to their palette colours (staggered diagonal sweep ≤1.2s), clue strips
  fade, the hanko «完» stamp lands (scale/rotate in), sakura petals drift (canvas, ~40 petals, stops after
  6 s; skipped with reduced motion).
- Card: «Готово!», the puzzle title, time, hints used, «Без подсказок» badge if 0; buttons
  «Следующий кроссворд» (next unsolved in order) and «В галерею». Re-opening a solved puzzle shows the
  coloured picture with «Решить заново» (resets that puzzle) — clearing it must be confirmed inline.

## Input model (important — this is what makes it feel good)

- Mouse: left button paints with the current tool; right button always paints crosses (suppress the
  context menu on the board). Middle/aux ignored.
- Click on a cell that already has the tool's state → it becomes empty (toggle). The **first cell of a
  stroke decides the stroke mode**: e.g. first cell was filled and tool=fill → stroke erases fills only;
  first cell empty → stroke fills only empty cells (never overwrites crosses with fills or vice versa
  during a drag; the eraser clears both).
- Drag is constrained to a straight line: after the pointer leaves the start cell, lock to the row or
  column it moved along; cells are painted from the start cell to the current cell along that axis
  (fast drags must not skip cells — fill the whole segment).
- Pointer Events with `setPointerCapture`; `touch-action: none` on the board.
- Touch: one finger paints with the current tool (tap = single cell). Two fingers = pan + pinch-zoom of the
  board viewport (custom transform or scroll + cell-size change); a two-finger gesture cancels/undoes the
  stroke the first finger may have started. Long-press (450 ms without movement) on a cell = cross (so phone
  players can cross without switching tools); vibrate 10 ms if `navigator.vibrate` exists.
- Keyboard: a visible cursor cell; arrows move it (Shift+arrows jump 5); Space/Enter/F = fill, X = cross,
  Backspace/Delete/0 = clear; holding the key while moving with arrows paints the path; 1/2/3 select tools;
  Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl+Y redo; H hint; Esc closes sheets / goes back.
- Undo/redo granularity = one stroke (drag/tap/hint/reset/auto-cross is part of its triggering stroke).
- Zoom: cell size auto-fits the available area on open (min 14 px on phones, max 34 px); the zoom buttons
  change it in steps; when the board is larger than the viewport it scrolls/pans inside its own container
  and the clue strips stay sticky (column clues stick to the top of the viewport, row clues to the left) so
  you always see the clues of what you're painting.

## Hints, «Разбор» and «Решатель» — all powered by HanamiCore (the human solver)

Core API (see src/core.js): `puzzleClues(art)`, `nextStep(rows, cols, grid, cache)` → `{kind:'row'|'col',
index, clue, tech, techName, level, cells, cellsRC:[{r,c,v}], text}` or `{error:true,...}` or `null`;
`solveHuman(rows, cols, startGrid?)` → `{status:'solved'|'stuck'|'contradiction', steps, grid, unknown}`;
`clueStatus(clue, line)` → `{done:[bool], error}`; `checkWin(rows, cols, grid)`; `parseClues(text)`;
`TECHS` (id, Russian name, level). Grids are arrays of rows with -1 unknown, 0 cross, 1 filled.

**Подсказка (hint)**:
1. If the player has wrong cells (filled where the solution is empty, or crossed where it is filled):
   flash them for 2 s, toast «Здесь ошибка — клетка не сходится с подсказками» (counts as a hint). Nothing
   is auto-fixed.
2. Otherwise call `nextStep` on the player's grid (their fills = 1, crosses = 0, everything else -1).
   Highlight the step's line (sakura wash) and its clue strip, outline the deduced cells, and show the
   step's `text` in a hint card (technique name as a small label). The card has «Поставить» (apply the
   step's cells as one undoable stroke) and «Сам» (dismiss, the player does it). One hint used.
3. If `nextStep` returns null while unsolved (cannot happen for valid puzzles from a correct state) —
   reveal one cell from the solution with an honest message.
**Проверить**: count wrong cells without revealing which; toast «Ошибок нет» / «Ошибок: 3». Free, but
counted in stats.

**Разбор (step-by-step replay)**: available from the win card («Как это решается»), on solved puzzles,
and in the Решатель. A board (read-only, same renderer) + a step panel: step number «Шаг 12 из 157»,
technique label, the explanation text, the line highlighted, new cells animated in. Controls: ⏮ ◀ ▶ ⏭,
play/pause autoplay with speed (0.5×/1×/2×/4×), a slider to scrub, list of techniques used with counts
(«Перекрытие ×17 …») — clicking a technique jumps to its next occurrence. On phones the panel sits under
the board. This is the visible proof that every level is solvable by thinking.

**Решатель screen** (gallery footer link «Решатель: разобрать любой кроссворд»): two textareas — «Строки
(сверху вниз)» and «Столбцы (слева направо)», one line per row/column, numbers separated by spaces
(also accept `/` separators); prefilled with a short example (a 10×10 from our set) so it opens in a working
state; live validation (row-sum vs column-sum, too-long clue for the size) with friendly Russian errors;
«Разобрать» runs `solveHuman` and opens Разбор. If the status is `stuck`, say so honestly: «Дальше без
перебора не продвинуться» and outline the undetermined cells; if `contradiction` — «Подсказки
противоречат друг другу». Never guess.

## Persistence (`localStorage`, key prefix `hanami.v1.`)

Per puzzle: compact cell string (`.` empty, `#` filled, `x` cross), elapsed ms, hints used, solved flag,
best time, solvedWithoutHints. Settings. Last opened puzzle. Debounce saves (≤ every 500 ms and on
`visibilitychange`/`pagehide`). Corrupt or mismatched-size data is ignored, never crashes.

## Help sheet («Как играть»), Russian, short

What the numbers mean (each number = a run of consecutive filled cells, in order, separated by ≥1 empty
cell), the tools and gestures (right click / long-press = крестик), two classic techniques (overlap of the
leftmost and rightmost placement; lines with a single big clue), and that each puzzle has exactly one
solution reachable without guessing.

## Later (NOT in v1, just keep the door open)

Paid puzzle packs (`free:false` packs shown locked), a level editor (would reuse `solveHuman` to certify
«решается логикой»), community sharing. Do not build UI for these now.

## Code structure (single file but modular)

Plain ES2020, no frameworks. `src/core.js` is the only place with solving logic (extend it there, with
tests, if something is missing). In game.html organise the script into clearly separated sections:
`store` (localStorage), `render` (board, thumbnails, canvas decor), `input`, `ui` (screens, sheets, toasts),
`replay` (Разбор/Решатель). Expose a small test hook
`window.HanamiDebug = {openPuzzle(id), getState(), setCells(str), solveCurrent()}` used only by the
automated tests (`setCells` takes the compact `.#x` string; `solveCurrent` fills the solution).

Performance: rendering the 30×25 board and repainting on every pointer move must stay smooth — update only
the changed cells/clue strips, never rebuild the whole DOM per move. Either a CSS-grid DOM board with
per-cell updates or a canvas board is fine; if canvas, handle devicePixelRatio and crisp lines.

## Testing

- `node tests/core.test.js` — `require('../src/core.js')`; checks cluesOf, soundness of every human
  technique against the exhaustive `dpSolveLine` on thousands of random lines with random knowledge,
  clueStatus behaviour, parseClues, explanation texts have no `undefined`/`NaN`, and that every puzzle in
  `puzzles/` is solved by `solveHuman` with every step agreeing with the art.
- `node tests/e2e.test.js` — playwright-core from `/edgar/autotests/node_modules/playwright-core`,
  `executablePath: '/usr/bin/google-chrome'`, headless; opens `docs/index.html` via `file://`, desktop
  (1366×900) and phone (390×844, `hasTouch`, `isMobile`) viewports, light and dark `colorScheme`; plays a
  10×10 puzzle to the win via real mouse drags, checks undo/redo, cross with right click, persistence after
  reload, no console errors, no horizontal scroll (`document.documentElement.scrollWidth <= innerWidth`);
  saves screenshots to `test-output/` (gitignored).
