# Concept canvas

## Sub-features

- Reveal/hide from the rail button, `⌘⇧C`, the palette (`cmd-toggle-canvas`), or
  the `Canvas` top-bar button; hidden by default on document open.
- Three display modes: `Floating` overlay (default), `Docked` split pane, and
  `Pop Out` into a second Electron window.
- Board management: `Select canvas board`, create, rename, delete (at least one
  board is kept).
- Excalidraw drawing surface (shapes, text, arrows, freehand, Mermaid imports)
  with PDF passage anchors in a side list.
- AI write path (`canvas_upsert_elements`, `canvas_create_from_mermaid`) with an
  "Updated by AI" dot and one-click hide.
- Persistence to `docs/<documentHash>/canvases.json` through `saveCanvas`.

## How to get to it (user POV)

Open a PDF. The `Concept Canvas` rail button becomes enabled (it is disabled
without a document). Click it: a floating panel appears over the paper with a
board select (`Main Concept Map`), `+`, rename and delete buttons, an
`Ask AI about board` button, `Floating / Docked / Pop Out`, and `Hide`. Clicking a
PDF anchor in the right-side list jumps the reader to that page. `Esc` or `Hide`
closes the panel without losing the drawing.

## Driving it with verify.mjs

```bash
V=".claude/skills/verify-pdf-reader-desktop/verify.mjs"
PROOF="/var/folders/hk/40n9g9fs6jdb5hjrgzn3_6gc0000gn/T/pdf-reader-verify/proof/canvas-proof"

# A document must be open and the reader controller ready first.
node "$V" wait "document.querySelector('.paper-scroll[data-reader-ready=\"true\"]')"
node "$V" click 'nav[aria-label="Workspace navigation"] button[aria-label="Concept Canvas"]'
node "$V" wait "document.querySelector('[aria-label=\"Canvas display modes\"]') !== null"
node "$V" state > "$PROOF/canvas-open.json"   # canvas.open: true, boardOptions: [{Main Concept Map, selected}]
node "$V" shot canvas-open.png

# User switches to the docked split pane.
node "$V" click '[aria-label="Canvas display modes"] button[title="Dock split pane"]'
node "$V" wait "document.querySelector('[aria-label=\"Canvas display modes\"] button[title=\"Dock split pane\"]')?.getAttribute('aria-pressed') === 'true'"
node "$V" shot canvas-docked.png

# Create a named board (real user path, no internal setter).
node "$V" click '[aria-label="Create new canvas board"]'
cat > /tmp/focus-board-name.js <<'JS'
const input = document.querySelector('[aria-label="New board name"]');
if (!input) throw new Error('New board name input not found');
input.focus();
return { focused: true };
JS
node "$V" eval /tmp/focus-board-name.js
node "$V" type 'Verification Board'
node "$V" click '[aria-label="Confirm create board"]'
node "$V" wait "[...document.querySelectorAll('[aria-label=\"Select canvas board\"] option')].some((option) => option.textContent === 'Verification Board')"
node "$V" state > "$PROOF/canvas-new-board.json"
node "$V" shot canvas-new-board.png

# Hide without losing the board.
node "$V" click '[aria-label="Hide concept canvas"]'
node "$V" wait "document.querySelector('[aria-label=\"Canvas display modes\"]') === null"
node "$V" state > "$PROOF/canvas-hidden.json" # canvas.open: false
```

Expected end states: `state.canvas.open === true` with the mode control visible;
`state.canvas.boardOptions` contains `Main Concept Map` and, after creation,
`Verification Board`; after hide, `state.canvas.open === false`. The screenshot
must show the Excalidraw toolbar and the board name, not just a dark rectangle.

Persisted side effect:

```bash
python3 - <<'PY'
import json, pathlib
path = next(pathlib.Path("/var/folders/hk/40n9g9fs6jdb5hjrgzn3_6gc0000gn/T/pdf-reader-verify/canvas-proof/user-data/docs").glob("*/canvases.json"))
data = json.loads(path.read_text())
print(path)
print([board["name"] for board in data["boards"]])
PY
```

The file should list `Verification Board` after the create action. Canvas saves
are asynchronous; wait for the board to appear in the DOM before reading it.

## Gotchas

- The rail button is disabled until a document is open. A click before that is
  a no-op; check `aria-disabled`/the disabled attribute rather than assuming.
- Excalidraw needs a few seconds to mount. The mode/board chrome can exist while
  the drawing surface is still initializing; wait for the specific control you
  are about to use, then take the screenshot.
- Do not drive the drawing surface with coordinates or synthetic pointer events.
  Text selection and Excalidraw need real pointer geometry, and screenshots are
  the only reliable proof of drawing. Verify board operations through the
  select/form controls and `canvases.json` instead.
- `Pop Out` opens a **second** BrowserWindow with a different CDP page target.
  `verify.mjs` always drives the first page target, so pop-out behavior cannot be
  proven with this harness as written; state that limitation rather than
  screenshotting the main window and calling it pop-out.
- The detached canvas window and the main window synchronize through
  `BroadcastChannel` + IPC. Two verification runs do not share state, but a
  pop-out window inside one run does; close it before cleanup if you open it.
- `Hide` keeps the scene. Do not expect `canvases.json` to be deleted; it is the
  persistence file, and it is also why a hidden canvas can be reopened.
