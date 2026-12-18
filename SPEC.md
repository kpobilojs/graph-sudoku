# Edoku — picture logic puzzles (nonograms)

**Name: Edoku** (絵読: *e* "picture" + *doku* "reading". The player reads a hidden picture from numbers, and the
name nods to sudoku). The user chose it. **The whole game is in ENGLISH**: every player-visible string, the
solver's explanations, puzzle titles and the help text. There is no Russian anywhere in the product.
Code identifiers: `EdokuCore`, `EDOKU_DATA`, `EdokuDebug`, storage prefix `edoku.v1.`.

The game is inspired by the classic "Japanese crossword" genre that the user played on a web portal, but it
has its own name, art and identity. Never reference other games by name, and never copy their pictures. All
puzzles in `puzzles/` are original.

**First release: itch.io** (HTML5), see "itch.io target". A Claude Artifact copy of the page is used for quick
previews. **The game is free: every level ships to everyone.**

**Version 1 scope (for play-testing):** 15 puzzles in 3 packs, plus the human-logic solver, which powers
hints, the step-by-step "Walkthrough" and the "Solver" screen.
NOT in v1: level editor, community. Keep the data model and code ready for them. Puzzles come in packs
(`categories[]`). All solving logic lives in the reusable `src/core.js`. Persistence is keyed by puzzle id, so
user-made puzzles can be added later.

The current visual identity below is a PLACEHOLDER; the user will bring a different design later. Keep all
styling in tokens so the game is easy to reskin.

**The most important product rule (from the user):** the solver reasons like a person, not like a machine,
and every puzzle is solvable by reasoning alone, never by guessing. `src/core.js` implements a *human*
solver. It applies named techniques one line at a time, easiest first, and explains each step in plain
English. `tools/nonogram.py` REJECTS any puzzle that this human solver cannot finish from an empty grid,
even if a machine line solver could. The game never re-implements solving logic; it always calls
`EdokuCore`.

## Repository layout

```
SPEC.md               this file
src/core.js           HUMAN-LOGIC SOLVER + clue utilities (pure JS, no DOM; node + browser) — window.EdokuCore
src/game.html         the whole game UI: one HTML *fragment* (see "Page contract"), CSS + JS inline
puzzles/<id>.json     one puzzle each (format in tools/nonogram.py docstring)
puzzles/order.json    packs and order
tools/nonogram.py     validator: unique (machine) + solvable by the HUMAN solver, ASCII + PNG preview (previews/)
tools/human.js        node wrapper: runs src/core.js solveHuman on puzzle files (used by nonogram.py, build.py)
tools/build.py        injects core + puzzles into src/game.html → docs/index.html, dist/artifact.html
                      (the lead adds the itch.io zip target with bundled fonts)
tests/                automated tests (node + playwright-core), see "Testing"
docs/index.html       BUILD OUTPUT. Never edit by hand; run `python3 tools/build.py`.
```

`src/game.html` contains `<script>/*@@CORE@@*/</script>`, which the build replaces with src/core.js. It also
contains the marker `/*@@PUZZLES@@*/` exactly once, inside another `<script>`. The build replaces that
marker with
`window.EDOKU_DATA = {categories:[{id,title,subtitle,puzzles:[{id,title,w,h,palette,art,difficulty,steps,stars}]}]};`
(`difficulty` 1–5 and `steps` come from the human solver; `stars` = round(steps / 3) + 5 is the puzzle's reward, see
"Stars"; the game works it out the same way when it is missing).
`art` is an array of `h` strings, each of length `w`. `'.'` is an empty cell. Any other char is a filled
cell whose colour in the solved reveal is `palette[char]`. The *player* only ever fills ink. Colours appear
when the puzzle is solved and on solved thumbnails. If `EDOKU_DATA` is missing, the game shows an
empty-state message instead of crashing.

## Page contract (both for itch.io and the Claude Artifact preview)

- `src/game.html` is a fragment, with **no** `<!doctype>`, `<html>`, `<head>` or `<body>` tags. It starts
  with `<title>Edoku</title>`. Next comes the font `<link>`, wrapped exactly like this:
  `<!--@@FONTS-BEGIN--> <link rel="stylesheet" href="https://fonts.googleapis.com/..."> <!--@@FONTS-END-->`.
  The itch build swaps it for bundled fonts. After that come `<style>`, the markup and the `<script>`s.
  The build wraps the fragment into a full document.
- Include your own minimal reset, because the fragment is used in both contexts: `body{margin:0}`,
  `[hidden]{display:none!important}` and `img{max-width:100%}`. Keep the `:root` padding for safe-area
  insets: `:root{padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}`.
- External resources: ONLY Google Fonts (fonts.googleapis.com / fonts.gstatic.com) and nothing else.
  No CDN libraries (use vanilla JS). No images from URLs; draw with CSS/SVG/canvas or inline data: URIs.
- No `alert()/confirm()/prompt()`. Build confirmations into the page, e.g. an inline "Reset this puzzle?
  Yes / No".
- No downloads, no `window.print()`, no `window.open`. Plain `<a href target="_blank" rel="noopener">`
  links are fine. Clipboard writes happen inside click handlers, with try/catch and a fallback that
  selects the text.
- Wrap `localStorage` in try/catch everywhere; the game must work with storage unavailable.
- `location.hash` may only carry a bare token (`[A-Za-z0-9._~-]`), never `#key=value`.
- Theme: define every colour as a CSS custom property on bare `:root` (light). Redefine it in
  `@media (prefers-color-scheme: dark){ :root:not([data-theme="light"]){…; color-scheme:dark} }` and again in
  `:root[data-theme="dark"]{…; color-scheme:dark}`. `body` sets `background: var(--paper)` explicitly.
  Component rules must not use literal colours that read well in only one theme. Canvas drawing reads the
  tokens via `getComputedStyle` and redraws on theme change, using
  `matchMedia(...).addEventListener('change')` and a `MutationObserver` on `documentElement[data-theme]`.
- Works from 360px phone width to wide desktop, and inside the itch.io iframe (see below). The page never
  scrolls horizontally; the side gutter is at least 16px. Big boards scroll or zoom inside their own
  container.
- Hot reload hook (optional): `window.claude?.hot?.snapshot(() => state)`, booting via
  `window.claude?.hot?.ready ? window.claude.hot.ready(start) : start(window.claude?.hot?.data ?? {})`.
- `prefers-reduced-motion` disables the petal fall and long transitions.
- Keyboard focus is visible everywhere. Buttons are real `<button>`s, and icon buttons have `aria-label`s.

## itch.io target

- itch.io serves the game in an iframe. The developer picks the embed size (we will use 1280×800 or
  960×720), and itch adds its own fullscreen button. Phones get a fullscreen launch.
  The game behaves like an app. `html, body` are `height:100%`. The game screen never scrolls the page:
  the board pans/scrolls inside its own container. The gallery scrolls vertically inside its own scroller.
  Design and test at 960×640, 1280×800 and 390×844.
- Add our own fullscreen toggle (`document.documentElement.requestFullscreen`). Hide it when the call is
  unsupported or rejected.
- **Shared storage:** every itch HTML game runs on the same origin (html-classic.itch.zone), so all games
  share one localStorage. Every key MUST start with `edoku.v1.`. Never call `localStorage.clear()`, and
  never read or remove other keys.
- The itch build must work offline from the zip: no network at all. That is why fonts go through the
  FONTS markers.

## Reskin-friendly structure (the real design will be done later in OpenAI Codex)

The user will redesign the game's look in Codex, so the code must make a full reskin easy and safe:
- **One place for the look.** The `<style>` starts with a clearly commented THEME block: every colour, font,
  radius, shadow, spacing and cell-size token. Component CSS below it uses only those tokens. JS never sets
  colours or fonts inline; canvas code reads the tokens.
- **Decor is a removable module.** The sakura branch, petals, washi texture and hanko stamp live in a separate
  `decor` section of the script, behind small functions (`decor.mount(screen)`, `decor.celebrate(boardEl)`,
  etc.). Removing or replacing them must not break the game; the game must also run with decor disabled.
- **Stable hooks.** Use semantic class names and `data-*` attributes (`data-screen="gallery|game|replay|solver"`,
  `data-tool`, `data-act`, `data-board` on the board canvases, …). The board is drawn on canvas, so cells have
  no DOM nodes; tests reach them through `EdokuDebug.cellCenter(r, c)`. Don't rename or restructure them casually; tests and the future designer rely
  on them.
- **No layout logic hidden in JS** beyond what is truly dynamic (cell-size fit, pan/zoom). Breakpoints live
  in CSS.

## Visual identity (PLACEHOLDER): "washi & sumi" (light) / "yozakura" (dark)

Layout concept: a quiet sheet of rice paper with the board as the hero. The tools sit beside it like brushes
on a rest: a right column on desktop, a bottom bar on phones.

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
--sakura-ink #a8405f  / #f3b9c9                  accent text/icons on paper, active tool (≥4.5:1 on --paper)
--hanko      #c23b2e  / #e2513f                  vermilion seal: logo & "solved" stamp ONLY
--cross      #9a8d7d  / #8a8296                  the × marks
```
Fonts (Google Fonts; Latin glyphs from Japanese foundries for a subtle Japanese feel):
- display: **Shippori Mincho B1** (600/700), for titles;
- clue numbers and UI labels: **Zen Maru Gothic** (500/700), very legible digits; use
  `font-variant-numeric: tabular-nums`;
- body: **Zen Kaku Gothic New** (400/500);
- seal glyphs: **Yuji Syuku**, loaded with `&text=絵読完` so only those glyphs download.

Give every family a real fallback stack (`"Shippori Mincho B1", Georgia, serif`, etc.).

Decor: a procedurally drawn sakura branch in one corner of the gallery and the game screen. It is canvas or
SVG paths generated in JS: a few ink strokes plus 5-petal blossoms. It must not overlap the board or the
controls, and it hides on narrow screens when it would. The logo is a small vermilion hanko square with 絵読
plus the word "Edoku". No emoji anywhere in the UI.

## Screens (all copy in English: short, friendly, plain)

### 1. Gallery (home)
- Header: hanko logo, "Edoku", tagline "picture logic puzzles", overall stat "3 of 15 solved" and, next to it, the
  total stars earned ("★ 112", a star icon plus the number; screen readers hear "112 stars earned"). On phones the
  fullscreen toggle sits beside the brand, so the stats, "How to play" and Settings keep one line even with a
  three-digit total (360 px included).
- The "Continue" chip (the last puzzle opened, while an attempt is underway on it) and, after it, the filters. On wide
  screens they share one row, so at 960×640 the first row of cards is whole in view; on phones they stack.
- Filters, above the packs: a segmented control "All · In progress · Solved", each with its count ("In progress 2").
  - All: every puzzle. In progress: the card shows an attempt underway ("42% filled" or "Started": the board has a
    fill or a cross and is not the finished picture), so a solved puzzle that was started again counts too, crosses
    only included. Solved: ever solved (the same number as "N of 15 solved"). The card's state, its thumbnail, the
    filter and the Continue chip all follow this one rule.
  - Packs with no matching puzzle are hidden. When nothing matches at all, a friendly line says so ("Nothing solved
    yet. Your finished pictures will gather here." / "Nothing in progress right now. Open any puzzle to start one.")
    with a "Show all puzzles" button.
  - It is a real radio group (`role="radiogroup"`, arrow keys move the choice), and the choice is remembered in the
    settings (`filter`: all | progress | solved). The chosen segment is an `--ink` chip with `--paper-2` text (≥3:1
    against the track in both themes); the others read at ≥4.5:1 on the track.
  - A keyboard player coming back from a puzzle lands on its card; when the filter now hides that card (solved or reset
    under "In progress"), focus goes to "Show all puzzles" in the empty state, else to the chosen filter, never to the
    page itself.
- One section per pack (title, subtitle, "2 of 5 solved"; phones show "2 of 5"). Under "In progress" the solved count
  is hidden. Cards sit in a responsive grid (2 columns on phones).
- Card: thumbnail canvas, title, size "15×15" and its state:
  - new: a blank paper grid with faint 5×5 subdivisions and a large "?";
  - in progress: the player's current fills in ink, plus "42% filled";
  - solved: the coloured art, a small hanko "完" and the best time; a gold seal if solved without hints.
- The card also shows difficulty as 1–5 small ink dots (from `difficulty`).
- A star tag, like a small paper luggage tag pinned to the card's top-left corner (over the thumbnail's margin, never
  over the picture, phones included): "★ 47", the puzzle's reward. Once solved it shows the stars earned (bonus
  included) and turns into a solid gold tag, clearly unlike a reward still to win. Its colours are THEME tokens (`--tag`,
  `--tag-edge`, `--star`; earned: `--gold` with `--on-gold` text). The card's accessible name includes "47 stars" /
  "59 stars earned".
- Clicking a card opens the game. Cards are keyboard accessible.
- A "How to play" button opens the help sheet. The footer has the links "Solver: walk through any puzzle" and
  "Techniques: learn to solve" (the Techniques sheet, see below).
- The page opens in a realistic working state: the gallery with real puzzles, no splash screen.

### 2. Game
- Top bar:
  - "← Puzzles" back button;
  - puzzle title and size;
  - "N% filled": filled cells divided by the cells the solution fills, capped at 100%. It counts what the
    player filled regardless of correctness;
  - timer (mm:ss), paused while the tab is hidden or the player is on another screen;
  - hint counter;
  - fullscreen toggle.
- The board:
  - column clues stack bottom-aligned above each column; row clues sit right-aligned to the left of each
    row;
  - a top-left corner cell shows the size or a mini-preview of the current fills;
  - thin lines between cells, bold lines every 5 cells and around the board;
  - a filled cell is a solid ink square, a crossed cell a small ×, an empty cell plain paper.
- Hover/cursor crosshair: the hovered row and column, clue strips included, get a soft sakura wash.
- Clue feedback: use `EdokuCore.clueStatus(clue, line)`, where the player line has fill = 1, cross = 0 and
  blank = -1.
  - Each clue number with `done[j]` is drawn as finished, the way the setting "Finished clues" says:
    - Fade (default): `--ink-soft` (faded);
    - Green: `--done`, and the whole clue strip of a line that matches its clue (its fills spell out the clue, as
      `EdokuCore.cluesOf` reads them; the "0" of an empty line matches while nothing in it is filled) gets the
      `--done-wash` background, like a finished row on paper. All are THEME tokens with light and dark values;
      `--done` reads at ≥4.5:1 on `--paper-2`, `--done-wash` and `--wash`, and differs from `--ink` in lightness too
      (≥2:1), so a partly finished clue does not rest on hue alone. On the hint's / Walkthrough step's `--wash-strong`
      strip the finished numbers use `--done-lit` (≥4.5:1 there). A hint's line and the hovered line keep their own
      wash over the green one.
  - When `error` is true, the line's clues show in `--sakura-ink` with a dotted underline. This only
    happens while the setting "Highlight line mistakes" is on (default on).
- Win: every row and every column matches its clue. The check runs against the clues, not the stored art.
- Tools sit in the right column at ≥900px and in a fixed bottom bar on phones, with safe-area padding. On
  landscape phones (≤899px wide and ≤560px tall) the bar becomes a right-hand rail and the hint card sits
  beside the board:
  - Fill, Cross, Erase;
  - Undo / Redo;
  - Hint and Check;
  - zoom − / +, plus Fit;
  - Reset, with inline confirmation;
  - Settings.
- Settings sheet, persisted:
  - "Highlight row & column";
  - "Cell counter", default on, described as "Counts the filled or empty cells in a run under your pointer, or along the line you paint.":
    - a run is the longest straight stretch of same-kind cells through a cell: dark = filled, light = empty or
      crossed. Its length is drawn as a bold number in one of its cells (THEME `--count-on-fill` on fills,
      `--count-ink` on light cells). No number for a run of one, or for a light run that is the whole line;
    - mouse hover: both runs of the hovered cell. While painting: only the run along the stroke's locked axis
      (both before it locks). Touch: only while a finger paints, gone on lift. Keyboard: the cursor's runs
      while the board has focus;
    - the number goes in the run's first cell in view (top for a column run, leftmost for a row run; cells
      scrolled away or under the sticky clue strips don't count), never in the cell under the pointer (then
      the run's last cell in view); a painting finger gets the end farther from it;
    - leaving the board, scrolling it under a hovering mouse, zooming, a sheet or the win clear the numbers;
  - "Highlight line mistakes";
  - "Auto-cross", default on, described as "Crosses both ends of a block once it is as long as the biggest number in its line, and the rest of a line once the line matches its clue.":
    - a filled run that the stroke filled into and that is as long as its line's biggest clue number is a
      whole block, so its open ends get crosses (`EdokuCore.blockCaps`); a shorter run is never capped (with
      "3 5" a run of 3 may still be the start of the 5);
    - a line whose fills changed and that now matches its clue gets crosses in all its empty cells;
    - only fills trigger it: never over fills or the player's crosses, never in a cell the same stroke cleared;
    - its crosses belong to the stroke's undo step. When a later stroke removes fills, the crosses Auto-cross
      placed in those rows and columns (and the player hasn't touched since) that no line justifies any more
      go again, in that stroke's step, so a mis-tap corrected by a second tap leaves nothing behind;
  - "Tap again to cross", default off, described as "With Fill, tapping a filled cell crosses it and tapping a cross
    clears it. Dragging still paints a line." (the original's "cross on second click", for touch players): see "Input
    model";
  - "Sound": a tiny WebAudio brush tick, default off. Every sound in Edoku is off by default;
  - "Ambient sound", default off, described as "A quiet breeze with a wind chime now and then.":
    - a slow generative WebAudio soundscape: looping pink noise through two slowly swept filters (a soft breeze or a far
      stream, swelling and settling) plus, every 8–22 s, a wind chime of 1–3 notes from a C major pentatonic scale
      (C5–E6), sines with two inharmonic partials, a long decay and a random pan. No audio files and no network;
    - its loudest moments sit at about −30 dBFS (the noise bed's RMS is around −45 dBFS), so it never intrudes;
    - it starts only after a user gesture once the setting is on (switching it on is one; after a reload with it on,
      it waits for the first click, tap or key), and fades in and out over about 1 s;
    - while the tab is hidden it fades out and its AudioContext is suspended; it resumes when the tab is shown;
    - when the context stops from outside while the tab stays visible (iOS: a call or Siri, `suspended` or the
      non-standard `interrupted`; another app's audio), no chime is scheduled on its frozen clock (they would all ring
      at once later); the next gesture resumes it;
    - switching it off fades it out and then tears it down completely: sources stopped, nodes disconnected, the
      AudioContext closed. The brush tick is independent of it;
  - "Finished clues": Fade (default) or Green, a segmented control, with the note "Finished numbers fade, or turn
    green. Green also tints the clues of a finished line." (see "Clue feedback"). The Walkthrough follows it too;
  - "Appearance": Auto, Light or Dark;
  - Layout: three groups with small headings, Board (the first five), Sound (Sound, Ambient sound) and Look (Finished
    clues, Appearance). Where the sheet is wide enough (≥720 px) Board sits in the left column and Sound and Look in the
    right, so every control is in view without scrolling at 1366×900 and 960×640. On phones it is one column that
    scrolls. Every sheet that can still scroll down shows a soft fade at its bottom edge (the script sets `data-more` on
    the panel), since overlay scrollbars give no hint.

### 3. Win overlay
- The board's ink cells change to their palette colours in a staggered diagonal sweep (≤1.2 s). The clue
  strips fade, and the hanko "完" stamp lands with a scale/rotate in.
- Sakura petals drift on a canvas: about 40 petals, stopping after 6 s, skipped with reduced motion.
- Card: "Solved!", the puzzle title, time, hints used, stars, and a "No hints" badge when 0 were used.
  - Stars (see "Stars"): on a first solve the "Stars" number counts up from 0 in about a second (at once with reduced
    motion); when no hint was used, the bonus shows in the badge, "完 No hints · +12 ★", once the base is counted, and
    the number ticks on to the total. The bonus keeps its room in the badge from the start (it fades in), so nothing on
    the card or the board moves while the stars count. A later solve ("Solve again") earns nothing: the Stars column
    gives way to the line "You earned ★ 59 on your first solve." A re-opened solved puzzle shows "Best time" and the
    stars it earned.
  - Buttons: "Next puzzle" (the next unsolved one in order), "How it's solved" (opens the Walkthrough) and
    "All puzzles". "Solve again" and "All puzzles" share a row while both labels fit, else take one row each (never
    clipped).
- Re-opening a solved puzzle shows the coloured picture plus "Solve again", which resets that puzzle after
  an inline confirmation. "Solve again" starts with an empty board, 0:00, 0 hints and no undo history; the solved
  flag, best time and stars are kept.

### Stars (rewards)
- A puzzle's reward is round(steps / 3) + 5, steps = the human solver's step count (`tools/build.py` writes it into
  `EDOKU_DATA` as `stars`).
- Solving it without a hint adds a 25% bonus, rounded up (47 → +12).
- Stars are earned once, on the first solve, and saved with the puzzle's record. "Solve again" never earns more, and a
  later hint-free solve does not add the bonus afterwards.
- Stars are not spent on anything: they are a quiet measure of progress. "How to play" explains them in a few words
  (the tag shows what a puzzle is worth, the 25% no-hints bonus, earned once, the tag turns gold).

## Input model (important: this is what makes it feel good)

- Mouse: the left button paints with the current tool. The right button always paints crosses; suppress
  the context menu on the board. Middle/aux buttons are ignored.
- Clicking a cell that already has the tool's state makes it empty (toggle). A stroke never overwrites the
  other mark, its first cell included: Fill on a cross and Cross on a fill do nothing to that cell.
- With "Tap again to cross" on, a single tap or click with the Fill tool cycles its cell: empty → filled → crossed →
  empty. It is one stroke (one undo step, Auto-cross included: the tap that turns a fill into a cross takes back the
  auto-crosses that fill had caused). A drag keeps the first-cell rules below as soon as it leaves its first cell; the
  Cross and Erase tools, right-click, long-press and the keyboard are unchanged.
- The **first cell of a stroke decides the stroke mode**:
  - if the first cell was filled and the tool is fill, the stroke erases fills only;
  - if the first cell was empty, the stroke fills only empty cells;
  - a drag never overwrites crosses with fills or fills with crosses;
  - the eraser clears both.
- A drag is constrained to a straight line. Once the pointer leaves the start cell, the stroke locks to the
  row or column it moved along. Cells are painted from the start cell to the current cell along that axis;
  fast drags must not skip cells, so fill the whole segment.
- Use Pointer Events with `setPointerCapture`, and `touch-action: none` on the board.
- Touch:
  - one finger paints with the current tool (a tap = a single cell);
  - two fingers pan and pinch-zoom the board viewport (a custom transform, or scroll plus cell-size
    change). A two-finger gesture cancels or undoes the stroke the first finger may have started;
  - a long-press (450 ms without movement) on a cell crosses it, so phone players can cross without
    switching tools. Vibrate 10 ms if `navigator.vibrate` exists.
- Keyboard:
  - a visible cursor cell; the arrows move it, Shift+arrows jump 5;
  - Space/Enter/F fills, X crosses, Backspace/Delete/0 clears;
  - holding the key while moving with the arrows paints the path;
  - 1/2/3 select tools;
  - Ctrl/Cmd+Z undoes; Ctrl/Cmd+Shift+Z or Ctrl+Y redoes;
  - H asks for a hint; Esc closes sheets or goes back.
- Undo/redo granularity is one stroke. A drag, tap, hint or reset is one stroke, and an auto-cross belongs
  to the stroke that triggered it. A reset also drops the history before it (it stays the only step, so Undo can still
  bring the board back). The history survives leaving the puzzle and reloading the page (see "Persistence").
- Zoom:
  - on open, the cell size auto-fits the available area (min 14 px on phones, max 34 px);
  - the zoom buttons change it in steps;
  - when the board is larger than the viewport, it scrolls/pans inside its own container;
  - the clue strips stay sticky: column clues stick to the top of the viewport and row clues to the left,
    so the player always sees the clues of what they are painting.

## Hints, Walkthrough and Solver: all powered by EdokuCore (the human solver)

Core API (see src/core.js; grids are arrays of rows with -1 unknown, 0 cross, 1 filled):
- `puzzleClues(art)`.
- `nextStep(rows, cols, grid, cache)` returns `{kind:'row'|'col', index, clue, tech, techName, level,
  cells, cellsRC:[{r,c,v}], text}`, or `{error:true,...}`, or `null`.
- `solveHuman(rows, cols, startGrid?)` returns `{status:'solved'|'stuck'|'contradiction', steps, grid,
  unknown}`.
- `clueStatus(clue, line)` returns `{done:[bool], error}`. A number is done when its block is closed (a cross
  or the edge on both sides) and is certainly that number: reached from a line end, or the only number that
  can sit on that run in any arrangement.
- `blockCaps(clue, line, touched?)` returns the unknown cells right before and after every filled run as long
  as the clue's biggest number (only runs containing a `touched` index, when given).
- `checkWin(rows, cols, grid)` and `parseClues(text)`.
- `TECHS`: id, English name, level. Levels: 1 Empty line, Whole line, All blocks placed, Overlap, Out of reach;
  2 Anchored overlap, Finished block, Grow from a wall; 3 Gap too small, Can't join; 4 Domino push (a chain of
  "this block must reach that filled cell" pulls, explained step by step).

**Hint**:
1. If the player has wrong cells (filled where the solution is empty, or crossed where it is filled),
   flash them for 2 s and toast "This cell doesn't fit the clues". This counts as a hint. Nothing is
   auto-fixed.
2. Otherwise call `nextStep` on the player's grid (fills = 1, crosses = 0, everything else -1).
   - Highlight the step's line with the sakura wash, plus its clue strip, and outline the deduced cells.
   - Show the step's `text` in a hint card, with the technique name as a small label.
   - The card has "Apply", which places the step's cells as one undoable stroke, and "I'll do it", which
     dismisses the card so the player does it.
   - One hint is used. Asking again is free only while the new step continues the pending one, and the card
     always shows `nextStep` for the board as it is now. Undo/redo or erasing a mark the step relied on
     clears a pending step, so an explanation is never shown for a board it no longer describes.
3. If `nextStep` returns null while the puzzle is unsolved (impossible for valid puzzles from a correct
   state), reveal one cell from the solution with an honest message.

**Check**: counts wrong cells without revealing which, and toasts "No mistakes so far" or "3 mistakes". It
is free, but counted in stats.

**Walkthrough (step-by-step replay)**: available from the win card ("How it's solved"), on solved puzzles,
and from the Solver.
- A read-only board (the same renderer) plus a step panel: "Step 12 of 157", the technique label and the
  explanation text. The line is highlighted and new cells animate in.
- Controls: ⏮ ◀ ▶ ⏭, play/pause autoplay with speed (0.5×/1×/2×/4×), and a slider to scrub.
- A list of the techniques used, with counts ("Overlap ×17 …"). Clicking a technique jumps to its next
  occurrence.
- The step's technique label is a small pill with a "?" icon: clicking it opens that technique's lesson in the
  Techniques sheet (autoplay pauses; closing the sheet returns to the Walkthrough).
- The clue strips follow "Finished clues" (Fade / Green) like the game's.
- On phones the panel sits under the board.

This is the visible proof that every level is solvable by thinking.

**Solver screen** (gallery footer link):
- Two textareas, "Rows (top to bottom)" and "Columns (left to right)", one line per row/column with numbers
  separated by spaces. Also accept `/` separators.
- Prefilled with a short example (a 10×10 from our set), so the screen opens in a working state.
- Live validation (row sum vs column sum, a clue too long for the size) with friendly errors.
- "Walk me through it" runs `solveHuman` and opens the Walkthrough.
- If the status is `stuck`, say so honestly: "Logic alone can't go further from here". Outline the
  undetermined cells. With zero steps: "Logic alone can't make a start: no line settles any cell on its own."
- If the status is `contradiction`, say "These clues contradict each other". Never guess.

## Techniques (lessons)

Our adaptation of the classic "How to solve" lessons, driven by our own solver, so a lesson can never disagree with a
hint.
- A sheet (`#sheet-lessons`, `data-sheet="lessons"`, wider than the others: THEME `--sheet-wide`), reachable from
  the help sheet ("Learn the techniques"), the gallery footer ("Techniques: learn to solve") and the Walkthrough's
  technique pill (it opens on that lesson, marks it, scrolls it into view and plays it). Its title, Close and the row of
  chips stay in view while it scrolls, so any lesson is one tap from any other. On phones and short screens the chips
  are a single row that scrolls sideways (the current one is brought into it).
- A short intro: "Every hint and every Walkthrough step uses one of these, easiest first. Each example is one row:
  press Show me to see which cells the step decides. The text is exactly what a hint would say."
- One lesson card per technique in `EdokuCore.TECHS`, in that (level) order, plus a row of chips that jump to each.
  Each card has:
  - the technique's name, its level and one plain sentence with the idea;
  - an example row of 8–12 cells with its clue and the cell numbers under it (the cells shrink to fit a 360 px phone;
    THEME `--lesson-cell` is their largest size);
  - "Show me": the cells the step settles grow in one after another (at once with reduced motion) and keep a dashed
    outline, like a hint's; then the button says "Show again" (it keeps its width);
  - "What a hint says": the explanation, made by the REAL core: `EdokuCore.lineDeductions` on the example row, that
    technique's deduction (most cells first, as a hint picks), worded by `EdokuCore.explain` for "Row 1".
- The example rows (`LESSON_EXAMPLES` in `src/game.html`, plain JSON) are crafted so that the technique is the step a
  hint would show for that row (the easiest one `lineDeductions` finds). Overlap is the classic first lesson: a block
  of 6 in a row of 8. `tests/core.test.js` checks every example; the e2e test checks that every card's words equal what
  EdokuCore says in the page.

## Persistence (`localStorage`, key prefix `edoku.v1.`; never touch other keys)

- Per puzzle (`edoku.v1.p.<id>`): a compact cell string (`.` empty, `#` filled, `x` cross), elapsed ms, hints used, a
  solved flag, best time, solvedWithoutHints, the stars earned (`stars`) and the undo history (`hist`).
  - `stars` only counts for a solved puzzle and never exceeds reward + bonus. A record solved before stars existed
    gets the reward its flags say it earned (plus the bonus when solvedWithoutHints).
- Undo history: Undo reaches back into earlier sessions.
  - `hist = {n, u, r, a}`: n = the board's cell count; u / r = the undo / redo stacks, one compact string per stroke
    (a kind letter, then each change as a fixed-width base-36 cell index plus one base-36 letter packing from, to and
    the Auto-cross flags af/at); a = the cells holding Auto-cross's own crosses, so taking a fill back still removes
    them after a reload.
  - Caps: the newest 300 strokes, and the whole record under about 60 KB; the oldest strokes are dropped first.
  - Restoring proves every stroke against the saved board (undo strokes must lead back from it, redo strokes forward)
    and keeps only the sound newest part; anything corrupt or mismatched is ignored, never applied, and never changes
    the board.
  - Reset keeps only itself; "Solve again" and a win clear the history (a solved puzzle saves none).
  - A stroke still being painted (a mouse button, finger or key held down) is not a step yet: saves leave its cells
    out, so the saved board and the saved history always agree. A reload in the middle of it drops it.
  - When the record does not fit in localStorage (another game on the shared origin filled it), the history gives
    way, never the board: the bare board is stored first, then as many of the newest strokes as fit (what fitted at the
    last save is tried first, then a binary search, at most 12 tries), so after a reload the board is always the latest
    and a record a few bytes too big loses only a stroke or two. The session keeps the full record in memory.
- Two tabs on the same puzzle: records are last-writer-wins for the board and the attempt (cells, time, hints, done),
  but what was achieved never goes back. Every save keeps the stored record's solved, solvedWithoutHints, stars (the
  larger) and best time (the shorter), so a tab that is behind can neither erase a solve made in another tab nor earn
  its stars a second time (its own solve then counts as a re-solve). A gallery on screen refreshes when another tab
  saves (the `storage` event).
- Also the settings (`edoku.v1.settings`: highlight, counter, errors, autocross, tapcross, sound, ambient, clues
  `fade|green`, theme, filter; anything missing or invalid falls back to its default) and the last opened puzzle.
- Debounce saves to at most every 500 ms, plus on `visibilitychange`/`pagehide`.
- Corrupt or mismatched-size data is ignored and never crashes the game.

## Help sheet ("How to play"), short

- What the numbers mean: each number is a run of consecutive filled cells, in order, with at least one
  empty cell between runs.
- The tools and gestures: right click or long-press makes a cross.
- Two settings in a line each: "Tap again to cross" (Fill cycles a cell with each tap: filled, crossed, empty; handy on
  a phone) and "Finished clues: Green" (finished numbers turn green, and so does the clue strip of a line that matches
  its clue).
- Stars: "Each puzzle's tag shows the stars it is worth. Solve it without a hint for a 25% bonus. Stars are earned
  once, on the first solve, and the tag turns gold. They simply measure your progress."
- A few techniques: Overlap, Whole line, Out of reach and Anchored overlap, then a "Learn the techniques" button that
  opens the Techniques sheet.
- Every Edoku puzzle has exactly one solution, reachable without guessing.

## Later (NOT in v1; just keep the door open)

A level editor (it would reuse `solveHuman` to certify "solvable by logic") and community sharing. Do not build UI
for these now.

## Code structure (single file but modular)

Plain ES2020, no frameworks. `src/core.js` is the only place with solving logic; extend it there, with
tests, if something is missing. In game.html, organise the script into clearly separated sections:
`store` (localStorage), `render` (board, thumbnails, canvas decor), `input`, `ui` (screens, sheets,
toasts) and `replay` (Walkthrough/Solver).

Expose a small test hook,
`window.EdokuDebug = {openPuzzle(id), getState(), setCells(str), solveCurrent()}`, used only by the
automated tests. `setCells` takes the compact `.#x` string; `solveCurrent` fills in the solution. It also offers
`clueLook(kind, i, 'game'|'replay')` (how a clue strip is drawn, as THEME colour names), `ambientState()`,
`ambientMeasure()` (an offline render's peak and RMS in dBFS) and `lessons()` (the Techniques cards as shown).

Performance: rendering the 30×25 board and repainting on every pointer move must stay smooth. Update only
the changed cells and clue strips; never rebuild the whole DOM per move. A CSS-grid DOM board with per-cell
updates or a canvas board is fine. With canvas, handle devicePixelRatio and keep lines crisp.

## Testing

- `node tests/core.test.js` uses `require('../src/core.js')` and checks:
  - cluesOf;
  - soundness of every human technique against the exhaustive `dpSolveLine`, on thousands of random lines
    with random knowledge;
  - clueStatus behaviour and parseClues;
  - explanation texts contain no `undefined` or `NaN`;
  - every puzzle in `puzzles/` is solved by `solveHuman`, with every step agreeing with the art;
  - every lesson example (read from `src/game.html`) is a consistent row of 8–12 cells for which the hint's step is
    exactly that technique, sound against `dpSolveLine`, with clean words.
- `node tests/e2e.test.js` uses playwright-core from `/edgar/autotests/node_modules/playwright-core`,
  `executablePath: '/usr/bin/google-chrome'`, headless:
  - opens `docs/index.html` via `file://`;
  - runs desktop (1366×900), itch-embed (960×640) and phone (390×844, `hasTouch`, `isMobile`) viewports,
    in light and dark `colorScheme`;
  - plays a 10×10 puzzle to the win with real mouse drags;
  - checks undo/redo, right-click cross and persistence after reload;
  - checks stars (tags, header total, the win card's count-up and bonus, no double award), the gallery filters
    (counts, filtering, empty state, keyboard, remembered) and the undo history across reloads (caps, corrupt data,
    Reset / Solve again, a reload mid-stroke, nearly full storage); `node tests/e2e.test.js rewards` runs only that
    part;
  - checks the settings, sounds and lessons (`node tests/e2e.test.js adapt`): every sound off by default and no
    AudioContext until asked; the Ambient sound's life cycle through `EdokuDebug.ambientState()` (gesture start, fade
    in to −30 dBFS, hidden tab → suspended, off → torn down and closed, waiting after a reload) and its level via an
    offline render (`EdokuDebug.ambientMeasure()`); Tap again to cross with the mouse and a finger (cycle, undo, drags,
    Cross, right-click, Auto-cross); Finished clues: Green in both themes (`EdokuDebug.clueLook(kind, i, 'game' |
    'replay')`, the canvas pixels, the contrast, the Walkthrough); the Techniques sheet on desktop and phone, light and
    dark (`EdokuDebug.lessons()`: order, words equal to EdokuCore's, the play animation, reduced motion, the
    Walkthrough's pill);
  - checks for no console errors and no horizontal scroll
    (`document.documentElement.scrollWidth <= innerWidth`);
  - saves screenshots to `test-output/` (gitignored).
- `npm run test:qa` runs the adversarial suites: `qa-adversarial`, `qa-counter-caps`, `qa-adapt` and `qa-free` (the free
  game: nothing for sale and no links out, English only, stars, filters, Tap again to cross, Green, the Ambient sound, lessons,
  the undo history under a full origin, two tabs, and the layout and contrast of the new UI: `node tests/qa-free.test.js
  [section …]`).
