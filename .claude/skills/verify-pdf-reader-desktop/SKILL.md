---
name: verify-pdf-reader-desktop
description: Launch and drive the real PDF Reader macOS desktop app (apps/desktop, Electron + Vite) over Chrome DevTools Protocol to prove UI behavior. Use when a change touches opening PDFs, reader navigation, the command palette, settings, the concept canvas, or the audio dock and you need screenshots, DOM state, and persisted side effects as evidence.
---

# Verify PDF Reader (desktop)

This skill drives the Electron app itself, not unit tests and not a mock. One
run gets its own Electron profile, SQLite library, caches, CDP port, and proof
directory, so it is safe to use while a normal `bun run dev` app is open.

Run every command from the repo root.

```
node .claude/skills/verify-pdf-reader-desktop/verify.mjs <command> [args]
```

The driver prints one JSON object per command. It exits 1 on a driver error and
2 when `doctor` reports `ok: false`. Read the object, not just the exit code.

## Launch

```bash
export PDF_READER_VERIFY_RUN_ID=verify-1
node .claude/skills/verify-pdf-reader-desktop/verify.mjs launch \
  --run-id verify-1 --cdp-port 9333
```

- The command runs `bun run dev` in `apps/desktop` (`electron-forge start`) and
  passes `--user-data-dir=$TMPDIR/pdf-reader-verify/verify-1/user-data` plus
  `--remote-debugging-port=9333` through to Electron. Bun swallows the first
  `--`; Forge forwards the second one.
- `--run-id` must match `[a-zA-Z0-9_-]{1,40}`. Each id owns:
  `$TMPDIR/pdf-reader-verify/<id>/user-data` (Electron profile, `library.sqlite`,
  `docs/<hash>/`, `config/`) and `$TMPDIR/pdf-reader-verify/proof/<id>/`
  (evidence, never deleted by cleanup).
- An empty data directory is a supported start: Electron runs the Drizzle
  migrations from `apps/desktop/drizzle` into `library.sqlite` and creates the
  storage directories before the window loads. No API key, account, or seed
  data is required to reach the workspace shell.
- Launch exits 0 when the CDP page target exists, the debug port is owned by
  **this run's** Electron main process (`--user-data-dir` matches the run), and
  the workspace rail renders its `Open PDF` button. `doctor` additionally proves
  `window.desktop.getAppInfo` is exposed and the renderer URL is the Vite dev
  server. The first Vite build can take up to three minutes; the driver waits
  180 s and prints the Forge log tail on failure.
- Two runs may coexist with different run ids **and** different CDP ports. Do
  not share a port. AUDIO is shared system state, so test audio one run at a
  time.
- Export `PDF_READER_VERIFY_RUN_ID=<id>` after launch so later commands find
  the run. Every command also accepts `--run-id <id>`.

### Starting from no document

The repo does not ship a sample PDF and the `Open PDF` button opens a native
macOS file dialog, which CDP cannot drive. Prime one real PDF instead:

```bash
# 1. Ingest a real multi-page PDF through the main process.
node .claude/skills/verify-pdf-reader-desktop/verify.mjs seed \
  /absolute/path/to/paper.pdf --run-id verify-1

# 2. Restart with the same run id, port, and data directory.
node .claude/skills/verify-pdf-reader-desktop/verify.mjs stop --run-id verify-1
node .claude/skills/verify-pdf-reader-desktop/verify.mjs launch \
  --run-id verify-1 --cdp-port 9333

# 3. Open it the way a user would: click the recent-document entry, then wait
#    for the reader controller. See features/open-and-resume-documents.md.
```

`seed` exercises ingestion and writes the recent-documents row, but it does not
push state into the open renderer. The UI still shows the empty state until the
relaunch. Do not count `seed` itself as the "open a PDF" proof.

### Teardown

```bash
node .claude/skills/verify-pdf-reader-desktop/verify.mjs stop --run-id verify-1
node .claude/skills/verify-pdf-reader-desktop/verify.mjs cleanup --run-id verify-1
```

`stop` ends this run's processes and keeps its data and state so you can
relaunch onto the same library. `cleanup` ends the processes, removes the
scratch run directory, and keeps the proof directory. On macOS, closing the
window does not quit Electron; always use these commands.

## Doctor

```bash
export PDF_READER_VERIFY_RUN_ID=verify-1
node .claude/skills/verify-pdf-reader-desktop/verify.mjs doctor
```

Read-only. Run it first whenever anything looks off, after a failed drive, or
before trusting a port that another process might own. It checks:

- the recorded process is alive;
- `userDataDir` is inside `$TMPDIR/pdf-reader-verify` and is not the real
  `~/Library/Application Support/PDF Reader` profile;
- the listener on the CDP port is this run's Electron main process, identified
  from `lsof` + `ps --user-data-dir`;
- `window.desktop` preload bridge exists, the workspace rail rendered, and the
  renderer URL is the Vite dev server.

`ok: false` means do not drive that instance. A port answered by another
process is reported as a problem, not silently used. If the app is gone, relaunch
or clean up instead of pointing commands at a stale state file.

## Drive

`verify.mjs` commands, all acting on the live renderer:

| Command | What it does |
| --- | --- |
| `state` | Returns the current workspace snapshot (see fields below). |
| `eval <file.js>` | Runs the file body as an async function inside the page and returns `{ value, pageErrors }`. |
| `wait '<expr>' [--timeout ms]` | Polls a page expression, coercing it with `Boolean(...)` until true, then returns it. Default 30 s. |
| `click <css>` | `querySelector(selector).click()`; throws if nothing matches. |
| `type <text>` | CDP `Input.insertText` into the focused element. Focus it first with `eval`. |
| `key <Enter\|Escape>` | Sends one key pair. `Enter` carries `text: "\r"` so form submit fires; only those two names exist. |
| `shot <name.png>` | Captures a PNG. Relative names go to the run's proof directory. |
| `seed <file.pdf>` | Main-process ingest + recent-document row (see Launch). |
| `stop` / `cleanup` | See Launch/Teardown. |

`state` returns: `title`, `hasDocument`, `totalPages`, `pageInputValue`,
`readerReady`, `mountedPages`, `pagesStartingInView`, `emptyStateHeading`,
`inspectorSubtitle`, `canvas.{open,boardOptions}`, `dialogs` (dialog titles),
`paletteItems`, `paletteSelectedItem`, `recentEntries`, `toasts`.

Stable handles from this repo:

| Target | Selector |
| --- | --- |
| App rail | `nav[aria-label="Workspace navigation"]` |
| Open control (native dialog) | `nav[aria-label="Workspace navigation"] button[aria-label="Open PDF"]` |
| AI panel toggle | `nav[aria-label="Workspace navigation"] button[aria-label="AI Companion"]` |
| Inspector toggle | `nav[aria-label="Workspace navigation"] button[aria-label="Document Outline & Notes"]` |
| Canvas toggle | `nav[aria-label="Workspace navigation"] button[aria-label="Concept Canvas"]` |
| Command palette | `nav[aria-label="Workspace navigation"] button[aria-label="Search & Commands"]` |
| Settings | `nav[aria-label="Workspace navigation"] button[aria-label="Settings"]` |
| Page jump | `[aria-label="Jump to page"]` |
| Zoom | `[aria-label="Zoom in"]`, `[aria-label="Zoom out"]`, `[aria-label="Reset zoom"]` |
| Reader scroll area | `.paper-scroll[data-reader-ready="true"]` |
| PDF page element | `[data-pdf-page-number="N"]` |
| Inspector | `aside[aria-label="Document inspector sidebar"]` |
| Inspector tabs | `[aria-label="Inspector sections"] button[data-value="outline\|notes\|recent"]` |
| Outline row | `[aria-label="Document outline"] button[title="<section title>"]` |
| Palette item | `[cmdk-item]` with `data-value` (`cmd-open-settings`, `cmd-toggle-toc`, …) |
| Settings dialog | `[role="dialog"]` whose title is `Settings` |
| Canvas board select | `[aria-label="Select canvas board"]` |
| Canvas modes | `[aria-label="Canvas display modes"]` (`button` titles: `Floating overlay`, `Dock split pane`, `Pop out`) |
| Hide canvas | `[aria-label="Hide concept canvas"]` |
| Audio dock | `[aria-label="Audio playback controls"]` |
| Play/pause | `[aria-label="Audio playback controls"] button[aria-label="Start reading"\|"Pause reading"]` |
| Audio error | `[aria-label="Audio playback controls"] [title]` whose title contains `Error invoking remote method` |
| Close a dialog | `[aria-label="Close dialog"]` or `key Escape` |

Rules that keep the drive honest:

- Wait on observable state, never a guessed sleep. `wait` is for page state;
  `readerReady` (`.paper-scroll[data-reader-ready="true"]`) exists because the
  PDF viewport registers its scroll controller one effect after the document
  mounts. Opening a document and jumping immediately can leave the page number
  changed while the scroll is a no-op.
- Chromium suspends smooth scrolling and throttles rendering while the Electron
  window is in the background. Before driving, the driver activates the run's
  process through `osascript`/System Events and calls `Page.bringToFront`. macOS
  needs Accessibility permission for the terminal hosting the agent; without it
  the app may stay backgrounded and a jump will update state without moving the
  viewport. The window will come to the front on each command.
- The top-bar page input reflects the virtualizer's closest page, not the page
  you requested. Jumping to 5 can settle with `pageInputValue: "4"` while page 5
  is visible at the top. Assert page geometry (`[data-pdf-page-number="5"]`), not
  the input value.
- Focus before typing. `type` inserts into the active element, and a native
  `select`/`contenteditable` may not accept `Input.insertText` the way a text
  input does.
- Prefer ARIA labels, `data-value`, route/title strings, and `data-*` handles.
  Do not click PDF canvas coordinates: text selection and Excalidraw require
  pointer geometry and are not stable.
- `eval` returns `pageErrors` from `Runtime.exceptionThrown`; non-empty means
  the page threw while you drove it, even when the visible UI looks fine.
- Native dialogs (file picker, save/export) block the run outside the DOM. Treat
  export-to-disk as not driveable with this harness unless you add a separate
  OS-level helper.

Each feature's concrete sequence lives in `features/`. Read the file for the
feature you are proving; one proof per feature is enough, but do not substitute
a convenient entry point for the user path listed there.

## Evidence

Evidence goes to `$TMPDIR/pdf-reader-verify/proof/<run-id>/` (also returned as
`proofDir` by launch/doctor). Cleanup never deletes it.

Save the machine-readable result next to the image:

```bash
PROOF=/var/folders/hk/40n9g9fs6jdb5hjrgzn3_6gc0000gn/T/pdf-reader-verify/proof/verify-1
node .claude/skills/verify-pdf-reader-desktop/verify.mjs state > "$PROOF/navigation-after.json"
node .claude/skills/verify-pdf-reader-desktop/verify.mjs shot navigation-after.png
```

Proof standards:

- Exercise the user path. Opening from `seed`/`window.desktop.openDocument` is
  setup, not proof; open through the visible recent-document entry. Do not call
  internal setters or test-only endpoints to fake a result.
- Capture the action and the resulting state: a "before" state/screenshot, the
  click/type/key that a user would perform, then an "after" state/screenshot
  taken after the observable end state arrives.
- Verify side effects alongside pixels. The run's `userDataDir` contains
  `library.sqlite` and `docs/<documentHash>/`. Real examples:

  ```bash
  sqlite3 "$USER_DATA/library.sqlite" \
    'select title, page_count, last_page from recent_documents;'
  ls "$USER_DATA/docs/<documentHash>/"
  ```

  A page jump persists `last_page`; opening a document writes
  `docs/<hash>/index.sqlite` and scaffolds `canvases.json` plus `tts-cache/`;
  creating a canvas board updates `canvases.json`. Reading progress is debounced
  600 ms, so wait before reading `last_page`.
- Do not let pixels stand in for a state you can read. Assert DOM/DB values
  (`state`, `pageErrors`, SQLite, JSON files) and use screenshots to show the
  user-visible result. When the two disagree, the machine-readable one wins.
- A failure with the app's real error is valid evidence. Record the exact DOM
  text (`pageErrors`, a toast, or an inline error pill such as the audio dock's
  `[title]`), mark the journey failed, and put the reason in that feature's
  Gotchas. Never weaken the journey to make it pass.
- If you must use a stand-in (for example, a different PDF than the one named
  in the feature file), record every difference in both the proof and that
  feature file.

## Cleanup

```bash
node .claude/skills/verify-pdf-reader-desktop/verify.mjs cleanup --run-id verify-1
```

- Kills the PIDs recorded at launch **and** any process whose command line
  contains this run's `--user-data-dir=<run>/user-data`. SIGTERM first, then
  SIGKILL after 10 s. It never kills by app name, so a developer's own PDF
  Reader instance is untouched.
- Removes `$TMPDIR/pdf-reader-verify/<id>` (profile, DB, caches, logs, state)
  and keeps `$TMPDIR/pdf-reader-verify/proof/<id>/`.
- Reports `killed`, `stillAlive`, `portStillOpen`, `removedWorkDir`, and
  `proofKeptAt`. If `stillAlive` is non-empty or the port is still open, stop
  and inspect before launching again; do not start a second run on that port.
- After every failed drive, run cleanup before the next attempt so a broken
  launch cannot strand a process, port, or half-written profile.
- Confirm the proof survived: `ls "$PROOF"` must still list the captures.

## Helpers

Only one helper ships with this skill:

- `.claude/skills/verify-pdf-reader-desktop/verify.mjs` — executable Node 22+
  script (this repo runs Node 24), no npm dependencies; uses the built-in
  `fetch` and `WebSocket` for CDP. Invoke it as shown above. It refuses to
  launch onto a busy port, reuses a run id only after `stop`, derives process
  ownership from `--user-data-dir`, and will not drive the user's real profile.

`features/` holds the maintained feature map. Update the map when a route,
label, or expected end state changes; the map is the source of truth for what
"verified" means.
