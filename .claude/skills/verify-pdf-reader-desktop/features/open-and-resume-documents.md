# Open and resume a document

## Sub-features

- Empty-state open card: `Open PDF` button and "drop a `.pdf` file anywhere here".
- Native macOS file picker (`window.desktop.pickPdfFile`), which CDP cannot drive.
- Recent documents on the empty viewport and in the inspector's `Recent` tab.
- First-open ingestion and per-document storage under
  `docs/<documentHash>/` (`index.sqlite`, plus `canvases.json` and `tts-cache/`
  scaffolded at open).
- Reading progress persistence (`last_page`, debounced 600 ms).
- Resume of the last page on reopen.

## How to get to it (user POV)

Fresh launch with no document: the center panel shows the heading
"Open a document to begin", an `Open PDF` button, and no recent list. After one
document has been ingested, the same area lists it under "Recent Documents"; the
right inspector (`Document Outline & Notes` rail button) has an `Outline /
Notes / Recent` switcher, and `Recent` lists all known files with page counts and
progress bars.

Clicking a recent entry opens that file and replaces the empty state with the PDF
viewport, the top bar title, and the page/zoom controls.

## Driving it with verify.mjs

Use a real, multi-page PDF. The verification proof used
`/Users/parsa4523/Downloads/7244.pdf` (9 pages, embedded bookmarks). If that file
is gone, substitute another real paper and update every expected count and title
in this journey; do not weaken it to a one-page fixture.

```bash
V=".claude/skills/verify-pdf-reader-desktop/verify.mjs"
PROOF="/var/folders/hk/40n9g9fs6jdb5hjrgzn3_6gc0000gn/T/pdf-reader-verify/proof/open-proof"

# 1. Empty state, fresh profile.
node "$V" launch --run-id open-proof --cdp-port 9333
export PDF_READER_VERIFY_RUN_ID=open-proof
node "$V" state > "$PROOF/open-empty.json"
node "$V" shot open-empty.png

# 2. Ingest, then relaunch so the renderer sees the recent-document row.
node "$V" seed /Users/parsa4523/Downloads/7244.pdf
node "$V" stop
node "$V" launch --run-id open-proof --cdp-port 9333

# 3. Wait for the row, then click it as a user would.
node "$V" wait "[...document.querySelectorAll('.paper-scroll button')].some((b) => b.textContent.includes('7244'))"

cat > /tmp/open-7244.js <<'JS'
const entry = [...document.querySelectorAll('.paper-scroll button')]
  .find((button) => button.textContent.includes('7244'));
if (!entry) throw new Error('Recent-document entry not found');
entry.click();
return { clicked: entry.textContent.trim() };
JS
node "$V" eval /tmp/open-7244.js

# 4. Ready means the viewport controller is registered and page 1 exists.
node "$V" wait "document.querySelector('.paper-scroll[data-reader-ready=\"true\"]') && document.querySelector('[data-pdf-page-number=\"1\"]')"
node "$V" state > "$PROOF/open-after.json"
node "$V" shot open-after.png

# 5. Side effects: recent row plus the per-document index.
RUN_DIR=/var/folders/hk/40n9g9fs6jdb5hjrgzn3_6gc0000gn/T/pdf-reader-verify/open-proof
sqlite3 "$RUN_DIR/user-data/library.sqlite" \
  'select title, page_count, last_page from recent_documents;'
# Hash is for 7244.pdf; read documentHash from state for another file.
ls "$RUN_DIR/user-data/docs/98836e83e88fddee141c0267da7a1214d0e777ab6e2f4f7b449d225d3e501615/"
```

Expected after state: `hasDocument: true`, `title` matches the PDF,
`totalPages: 9`, `readerReady: true`, `pageInputValue: "1"`,
`pagesStartingInView: [1]`, `emptyStateHeading: null`. The SQLite row should
report `page_count = 9`; `docs/<hash>/` should contain `index.sqlite`,
`canvases.json`, and an empty `tts-cache/`.

Resume proof (expected to fail today; see Gotchas):

```bash
# Jump somewhere, let the debounced write land, then restart.
cat > /tmp/focus-page.js <<'JS'
const input = document.querySelector('[aria-label="Jump to page"]');
if (!input) throw new Error('Jump to page input not found');
input.focus();
input.select();
return { value: input.value };
JS
node "$V" eval /tmp/focus-page.js
node "$V" type 7
node "$V" key Enter
node "$V" wait "document.querySelector('[data-pdf-page-number=\"7\"]')?.getBoundingClientRect().top < 200"
sleep 1
sqlite3 "$RUN_DIR/user-data/library.sqlite" 'select last_page from recent_documents;'   # 7
node "$V" stop
node "$V" launch --run-id open-proof --cdp-port 9333
node "$V" wait "[...document.querySelectorAll('.paper-scroll button')].some((b) => b.textContent.includes('7244'))"
node "$V" eval /tmp/open-7244.js
node "$V" wait "document.querySelector('.paper-scroll[data-reader-ready=\"true\"]')"
sleep 2
node "$V" state > "$PROOF/resume-after-reopen.json"
node "$V" shot resume-after-reopen.png
```

The pass condition is `pagesStartingInView: [7]`. Today it reports `[1]` with
the input showing `7`; record that as a failed journey.

To prove the inspector's Recent tab:

```bash
node "$V" click 'nav[aria-label="Workspace navigation"] button[aria-label="Document Outline & Notes"]'
node "$V" click '[aria-label="Inspector sections"] button[data-value="recent"]'
node "$V" wait "document.querySelector('[aria-label=\"Inspector sections\"] button[data-value=\"recent\"]')?.getAttribute('aria-checked') === 'true'"
node "$V" state   # inspectorSubtitle becomes "1 recent file"
```

The sidebar title is the document title; `state.inspectorSubtitle` is the
header's count line, so it is the observable end state for the tab change.

## Gotchas

- The `Open PDF` control opens a native macOS dialog. CDP clicks it and then
  hangs on an OS window it cannot see. Always prime the library with `seed` and
  use the recent entry (or drag-and-drop, which also needs a real OS event).
- `seed` does not update the running renderer. It writes the database, so the
  recent list only appears after `stop` + relaunch on the same run id.
- Launch refuses an existing run directory without a state file. Use a new
  `--run-id` or run `cleanup`; never delete a profile by hand mid-run.
- **Resume is broken in this checkout.** Proof: with `last_page = 7` in
  `library.sqlite`, reopening `7244.pdf` from the recent entry produced
  `pageInputValue: "7"` but `pagesStartingInView: [1]`, `mountedPages:
  [1, 2, 3]`, and `scrollTop: 0`. `openDocumentByPath` copies `lastPage` into
  `currentPage` but never calls the viewport's `scrollToPage`; the
  virtualizer's observer then reconciles the input back toward the visible
  page. A "reopens at the last page" journey must assert
  `pagesStartingInView`/`[data-pdf-page-number="7"]` geometry after reopen and
  report failure; asserting only the top-bar number would falsely pass.
  Reading progress itself does persist: jump to a page, wait ~1 s, and check
  `last_page` in `library.sqlite` (verified `7`).
- The first launch from an empty profile runs migrations and can be slower than
  a relaunch. The driver's 180 s launch budget already covers the first Vite
  build; do not shorten it.
