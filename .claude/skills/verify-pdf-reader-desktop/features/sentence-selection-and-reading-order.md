# Sentence selection and reading order

## Sub-features

- Click a sentence to read from it. Three user paths, all hit-testing the same sentence rectangles: **Listen Mode** then a plain click (`[aria-label="Toggle Listen Mode"]`, `aria-pressed`), **Option+click** on a sentence, and the hover button `[aria-label="Play from here"]`.
- Selecting text with the pointer opens `[aria-label="Selection actions"]`, whose `Read` button starts at the first overlapping sentence.
- The active sentence is highlighted on the page and quoted in the audio dock's "Now reading" ticker (`p.<n> · <section> "<sentence>"`).
- Reading order. A PDF is a page of positioned glyphs with no order in it, so the app decides what "the next sentence" means. On a two-column page it must finish the left column before starting the right one, including on a title page whose centred title block crosses the column gutter.

## How to get to it (user POV)

Open a PDF. The audio dock sits at the bottom of the paper panel; its `Listen` toggle turns on Listen Mode. With Listen Mode on, clicking any sentence starts reading there. With it off, Option+click does the same, or hover a sentence and click the small play button that appears in the margin. The clicked sentence lights up, the dock quotes it, and playback continues with the sentence after it.

Reading order is not a control; it is what "the sentence after it" means. On a two-column paper, clicking the last sentence of the left column should continue at the top of the right column, never with the line beside it.

## Driving it with verify.mjs

Use a real **two-column** paper whose first page has a centred title block. The proof used `/Users/parsa4523/Downloads/07301-AAAI24.LiuY.pdf` (8 pages, AAAI two-column layout). Substituting another paper is allowed; change every sentence id and the column side below. Do not substitute a single-column PDF: it cannot show the failure this journey exists to catch.

Assumes the document is already open (see `open-and-resume-documents.md`).

```bash
V=".claude/skills/verify-pdf-reader-desktop/verify.mjs"
PROOF="/var/folders/hk/40n9g9fs6jdb5hjrgzn3_6gc0000gn/T/pdf-reader-verify/proof/sentence-proof"

node "$V" wait "document.querySelector('.paper-scroll[data-reader-ready=\"true\"]')"
node "$V" state > "$PROOF/sentence-before.json"
node "$V" shot sentence-before.png

# 1. The stored reading order. This is the claim under test, so read it from the
#    document the app actually parsed, not from a guess about the page.
cat > /tmp/sentence-order.js <<'JS'
// Read-only. The stored document is what the overlay hit-tests against, so its
// rects are the right source for both the order and the click point.
const parsed = await window.desktop.openDocument(process.argv[2]);
const side = (r) => (r.w > 0.52 ? "W" : r.x + r.w / 2 < 0.5 ? "L" : "R");
const page = 1;
const list = parsed.sentences
  .filter((s) => s.pageNumber === page && s.rawText.length > 60)
  .toSorted((a, b) => a.orderIndex - b.orderIndex);
return list.map((s) => ({ id: s.id, order: s.orderIndex, sides: [...new Set(s.rects.map(side))].join(""), text: s.rawText.slice(0, 50), rects: s.rects }));
JS
node "$V" eval /tmp/sentence-order.js > /tmp/sentence-order.out 2>&1 || true
```

`eval` takes a file, not an argument, so hard-code the PDF path in the script instead of `process.argv[2]` (the renderer has no argv). Then assert the order from the saved JSON. Pass condition, on every two-column page:

- no sentence has narrow line fragments on **both** sides of the page middle (a full-width line, `w > 0.52`, is legitimate and not a splice);
- once the order moves from `L` to `R` on a page it never returns to `L`.

```bash
cat > /tmp/sentence-assert.js <<'JS'
const list = JSON.parse(require("node:fs").readFileSync("/tmp/sentence-order.out", "utf8")).value;
const byPage = {};
for (const s of list) {
  const sides = [...new Set(s.rects.filter((r) => r.w <= 0.52).map((r) => (r.x + r.w / 2 < 0.5 ? "L" : "R")))];
  (byPage[s.page] ??= []).push({ id: s.id, sides: sides.sort().join(""), side: sides[0] });
}
let spliced = 0, reversed = 0;
for (const [page, items] of Object.entries(byPage)) {
  for (const it of items) if (it.sides === "LR") { spliced += 1; console.log(`SPLICED page ${page} ${it.id}`); }
  const seq = items.map((it) => it.side).join("");
  if (/RL/.test(seq)) { reversed += 1; console.log(`REVERSED page ${page}: ${seq}`); }
}
console.log(JSON.stringify({ pages: Object.keys(byPage).length, spliced, reversed }));
JS
```

2. Click a sentence in the **right** column of page 1, where the title block sits above both columns. `click-at` takes a CSS selector and fractions of that element's box, so compute the point from the first rect of a stored sentence:

```bash
# x = rect.x + rect.w / 2, y = rect.y + rect.h / 2, for a sentence whose rects
# are all on the right (every rect.x > 0.5). In the proof PDF that is s_26,
# "Query-aware summarization has crucial application ...", first rect
# x=0.538 y=0.302 w=0.373 h=0.013.
node "$V" click '[aria-label="Audio playback controls"] button[aria-label="Toggle Listen Mode"]'
node "$V" wait "document.querySelector('[aria-label=\"Audio playback controls\"] button[aria-label=\"Toggle Listen Mode\"]')?.getAttribute('aria-pressed') === 'true'"
node "$V" click-at '[data-pdf-page-number="1"]' 0.725 0.309

# The first playback may compile the macOS speech helper: allow 60 s. Wait for
# the clicked sentence OR for an error pill, whichever comes first.
node "$V" wait "document.querySelector('[data-pdf-overlay-page=\"1\"]')?.getAttribute('data-active-sentence-id') === 's_26' || [...document.querySelectorAll('[aria-label=\"Audio playback controls\"] [title]')].some((el) => el.title.includes('Error invoking remote method'))" --timeout 60000
```

Playback advances on its own, so read the highlight and the ticker right away, then pause. The screenshot must show one sentence lit up in a single column.

```bash
cat > /tmp/sentence-probe.js <<'JS'
const overlay = document.querySelector('[data-pdf-overlay-page="1"]');
const pageBox = document.querySelector('[data-pdf-page-number="1"]').getBoundingClientRect();
const dock = document.querySelector('[aria-label="Audio playback controls"]');
return {
  activeSentenceId: overlay.getAttribute('data-active-sentence-id'),
  errorTitles: [...dock.querySelectorAll('[title]')].map((el) => el.title).filter((t) => t.includes('Error invoking remote method')),
  highlights: [...overlay.querySelectorAll('[data-tts-sentence-highlight]')].map((el) => {
    const r = el.getBoundingClientRect();
    return { x: (r.left - pageBox.left) / pageBox.width, w: r.width / pageBox.width, y: (r.top - pageBox.top) / pageBox.height };
  }),
  ticker: dock.textContent.replace(/\s+/g, ' ').trim(),
};
JS
node "$V" eval /tmp/sentence-probe.js > "$PROOF/sentence-after.json"
node "$V" shot sentence-after-right-column.png

node "$V" click '[aria-label="Audio playback controls"] button[aria-label="Pause reading"]'
node "$V" wait "document.querySelector('[aria-label=\"Audio playback controls\"] button[aria-label=\"Start reading\"]') !== null"
node "$V" click '[aria-label="Audio playback controls"] button[aria-label="Toggle Listen Mode"]'   # leave Listen Mode off
```

Pass conditions:

- `activeSentenceId` is the clicked sentence (or the one straight after it, when playback has already advanced) and `errorTitles` is empty.
- Every entry in `highlights` lies in one column: all `x >= 0.5`, or all `x + w <= 0.5`. A highlight that spans the middle is the failure.
- The sentence after the clicked one, in the stored order, is in the **same** column. Reading continues down the column instead of jumping beside it.

3. Side effect that proves which reading order was used. The completion event of an ingest names its source: `reading order from the layout model (N regions)` when Docling's layout model ran, `geometric reading order (…)` with the reason when it fell back. The model itself lands at `models/layout/.models/layout_heron.onnx` under the run's `userDataDir`, SHA-256 `387be1f67bd58ec7fc575c53966492890d91af0810866bb383af45a18cc66161` (68,695,321 bytes). A document parsed without it is in the geometric order.

```bash
shasum -a 256 "$USER_DATA/models/layout/.models/layout_heron.onnx"
```

## Gotchas

- **Do not assert the active sentence by a fixed id after a delay.** Playback advances: in the proof the click selected `s_26` and a probe taken a moment later already showed `s_27`. Wait for the clicked id (or the error pill), and treat "the clicked sentence or its immediate successor" as the pass.
- **Do not click PDF canvas coordinates by pixel.** Zoom and window size move them. Use `click-at <page-selector> <fraction-x> <fraction-y>`, whose fractions are of the page element's own box, and derive the fractions from a stored sentence rect.
- **The recent-document entry shows the document title, not the file name.** A PDF with title metadata renders `doc.title` over `doc.author ?? fileName`, so a wait on the file name never matches. Match on a distinctive word of the title (`QuerySum` in the proof PDF).
- **"Spliced" must exclude full-width lines.** A sentence whose narrow fragments sit on both sides of the middle is two columns read as one. A caption, a footnote or a title line wider than half the page legitimately spans both; count a side only for rects with `w <= 0.52`, or a full-width footnote reads as a failure.
- **A sentence's rects are not in the DOM until it is active.** The overlay draws only the hovered, flashed and active sentence. To read the whole page's order, load the stored document (`window.desktop.openDocument`) and use its `sentences[].rects`.
- **`openDocument` serves a cached parse.** After the first ingest the parse is read from the library, so a change to reading order needs a document that has not been ingested in that profile, or a cleared `docs/<hash>/` directory.
- **The layout model is fetched on first ingest, not at launch.** The first ingest of a profile needs network access and takes about a minute (about 4 s of that is the conversion). With the model missing and the download failing, ingestion still succeeds in the geometric order; check the completion message before claiming the model ran.
- **Listen Mode is sticky.** It persists across documents in a session. Turn it off at the end of the journey, or a later click on the page starts playback.
- **Audio is shared system state.** Run this journey on one run at a time.
- **Known cosmetic issue: author lines can appear as outline sections.** The layout model labels a centred author line `section_header`, so the inspector outline of the proof PDF lists `Yushan Liu 1, Zili Wang 2*, ...` as a section. Reading order and selection are unaffected. If that is fixed, add an assertion here that no outline row starts with an author name.
