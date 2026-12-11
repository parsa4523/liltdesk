# Reader navigation

## Sub-features

- Continuous, virtualized PDF scrolling with mounted-page tracking.
- Top-bar page jump: `[aria-label="Jump to page"]` plus a `/ <total>` readout.
- Zoom out / reset / in (`50%`–`300%`, default `115%`).
- Current-page tracking driven by the virtualizer; the top bar reports the
  closest page, the bottom-left pill reports visible pages (`pp. 4–5`).
- Outline jump from the inspector: clicking a TOC row calls
  `navigateToLocation(pageNumber)`.
- Reading progress write-back (`updateReadingProgress`, 600 ms debounce).

## How to get to it (user POV)

Open any PDF. The paper panel is the center column. The top bar center shows
`<input> / 9` and `115%` with `−` and `+` buttons. Scroll the paper, type a page
number and press Enter, or open the right inspector and click a section such as
`Results` to jump there. The current page updates in the top bar and in the
inspector's highlighted outline row.

## Driving it with verify.mjs

Assumes the document is already open (see
`open-and-resume-documents.md`). The critical precondition is
`.paper-scroll[data-reader-ready="true"]`: the viewport registers its scroll
controller after the document mounts, and a jump issued before that is a no-op.

```bash
V=".claude/skills/verify-pdf-reader-desktop/verify.mjs"
PROOF="/var/folders/hk/40n9g9fs6jdb5hjrgzn3_6gc0000gn/T/pdf-reader-verify/proof/nav-proof"

node "$V" wait "document.querySelector('.paper-scroll[data-reader-ready=\"true\"]')"
node "$V" state > "$PROOF/nav-before.json"

# Return to page 1 first so the jump below has a definite direction.
cat > /tmp/focus-page.js <<'JS'
const input = document.querySelector('[aria-label="Jump to page"]');
if (!input) throw new Error('Jump to page input not found');
input.focus();
input.select();
return { value: input.value };
JS
node "$V" eval /tmp/focus-page.js
node "$V" type 1
node "$V" key Enter
node "$V" wait "document.querySelector('[data-pdf-page-number=\"1\"]')?.getBoundingClientRect().top < 200"

# Focus the real input, replace its value, and submit the form with Enter.
node "$V" eval /tmp/focus-page.js
node "$V" type 5
node "$V" key Enter

# Wait for page 5 to be mounted near the top. Do not wait on the input text:
# the top bar reports the virtualizer's closest page, which can be 4.
node "$V" wait "document.querySelector('[data-pdf-page-number=\"5\"]')?.getBoundingClientRect().top < 200"
sleep 1
node "$V" state > "$PROOF/nav-after-page5.json"
node "$V" shot reader-page-5.png

# Zoom: one click changes the readout; reset returns to 115%.
node "$V" click '[aria-label="Zoom in"]'
node "$V" wait "document.querySelector('[aria-label=\"Reset zoom\"]')?.textContent.trim() !== '115%'"
sleep 1
node "$V" state > "$PROOF/nav-after-zoom.json"
node "$V" shot reader-zoom-in.png
node "$V" click '[aria-label="Reset zoom"]'
node "$V" wait "document.querySelector('[aria-label=\"Reset zoom\"]')?.textContent.trim() === '115%'"

# Outline jump: pick a section on a page you are NOT already on.
node "$V" click '[aria-label="Document outline"] button[title="6. Conclusions and Future Work"]'
node "$V" wait "document.querySelector('[data-pdf-page-number=\"7\"]')?.getBoundingClientRect().top < 200"
sleep 1
node "$V" state > "$PROOF/nav-after-outline.json"
node "$V" shot reader-outline-conclusions.png
```

Expected after the page jump: `pagesStartingInView: [5]` and
`mountedPages` contains 2–7. `pageInputValue` is **not** a reliable assertion:
the app sets it from the virtualizer's closest page, so it can read `"4"` while
page 5 is at the top of the viewport. The screenshot must show page-5 content.
After the outline jump, `pagesStartingInView: [7]` and `pageInputValue: "7"`.

Persisted side effect:

```bash
sqlite3 /var/folders/hk/40n9g9fs6jdb5hjrgzn3_6gc0000gn/T/pdf-reader-verify/nav-proof/user-data/library.sqlite \
  'select last_page from recent_documents;'
```

Run it at least 1 s after navigation; the write is debounced 600 ms.

## Gotchas

- The page input updates before the smooth scroll and virtualizer settle. A
  `state` call immediately after Enter can show `pageInputValue: "5"` (or `"4"`)
  while `pagesStartingInView` is still `[1]`; this is not a pass. Wait on
  `[data-pdf-page-number="5"]` geometry, then let the state settle for a moment.
- The top-bar page input is a controlled draft synced to `currentPage`, and
  `currentPage` is the virtualizer's closest page (35% focus line), not the page
  you requested. Jumping to 5 can settle with `pageInputValue: "4"` while page 5
  is at the top. Assert the page geometry, not the input text.
- `key Enter` must carry text (`\r`) for an input's form to submit; the driver
  does that. If you replace the driver's `KEYS` table with a bare keydown, the
  page-jump form receives the key event but never submits.
- Smooth scrolling is suspended while the Electron window is in the background.
  The driver activates the run's process through System Events and calls
  `Page.bringToFront`; without Accessibility permission for your terminal, a
  jump can update state without moving the viewport. Grant it once, or expect
  the geometry wait to time out even though the page number changed.
- Issuing a jump before `data-reader-ready="true"` silently does nothing:
  `navigateToLocation` calls an optional `viewportController` and the page
  input keeps the typed value while `currentPage` stays at 1. Always wait for
  the ready attribute after opening a document.
- Smooth scrolling plus virtualization makes "page N is visible" distinct from
  "the top bar says N". When pages straddle the viewport, the top bar reports
  the page closest to the 35% focus line, not the first visible page.
- `pagesStartingInView` in `state` counts only pages whose top edge is inside
  the scroll area. A page partially visible from the bottom is mounted but not
  listed.
- Zoom changes every page offset. Re-assert page geometry after zoom; do not
  reuse a screenshot or scroll position from the previous zoom level.
- The outline comes from embedded PDF bookmarks or fallback heading detection.
  A PDF without either shows "No outline available"; the `6. Conclusions and
  Future Work` row in this journey exists in the proof PDF (7 sections). If you
  substitute a different PDF, change the row title and page; do not delete the
  outline assertion.
