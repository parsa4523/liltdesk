# Command palette and settings

## Sub-features

- Command palette (`⌘K` / the `Search & Commands` rail button): fuzzy search
  across workspace commands, document outline, recent documents, and — with a
  document open — live document passages (Hybrid/Lexical mode).
- Numeric page jump from the palette (`PAGE_NUMBER_REGEX = /^\d+$/`).
- Stable command ids: `cmd-toggle-canvas`, `cmd-toggle-toc`, `cmd-toggle-ai`,
  `cmd-toggle-tts`, `cmd-open-settings`, `cmd-open-export`.
- Settings dialog with four sections: `AI & Keys`, `TTS & Speech`,
  `Model Manager`, `Canvas & RAG`.
- Encrypted provider-key entry/removal, model selection, TTS voice/speed and
  skip rules, canvas reveal preferences, RAG/OCR controls.
- Palette and settings close with `Escape` or the dialog's `Close dialog` button.

## How to get to it (user POV)

Open the app (a document is not required for commands; document-specific
commands are hidden until one is open). Click `Search & Commands` in the far-left
rail, or press `⌘K`. Type a word such as `settings`, `canvas`, `outline`, or a page
number. Arrow keys move the highlighted result, Enter runs it, Escape closes.
Selecting `Open Settings` opens the centered `Settings` dialog with the tab
switcher under the title. `⌘,` and the rail's gear button open the same dialog.

## Driving it with verify.mjs

The driver can open the palette from the rail, type into its autofocused input,
and press Enter/Escape. It cannot send `⌘K` (only `Enter` and `Escape` exist), so
use the rail button for the proof.

```bash
V=".claude/skills/verify-pdf-reader-desktop/verify.mjs"
PROOF="/var/folders/hk/40n9g9fs6jdb5hjrgzn3_6gc0000gn/T/pdf-reader-verify/proof/palette-proof"

# Open the palette.
node "$V" click 'nav[aria-label="Workspace navigation"] button[aria-label="Search & Commands"]'
node "$V" wait "document.querySelectorAll('[cmdk-item]').length > 0"
node "$V" state > "$PROOF/palette-open.json"   # dialogs: ["Command Palette and Document Search"]
node "$V" shot command-palette.png

# Filter to one command. The input has autoFocus, so type goes straight in.
node "$V" type 'open settings'
node "$V" wait "document.querySelectorAll('[cmdk-item]').length === 1 && document.querySelector('[cmdk-item]')?.getAttribute('data-value') === 'cmd-open-settings'"
node "$V" state > "$PROOF/palette-filtered.json"

# Run the selected command.
node "$V" key Enter
node "$V" wait "document.querySelector('[role=\"dialog\"] h2')?.textContent.trim() === 'Settings'"
node "$V" state > "$PROOF/settings-open.json"  # dialogs: ["Settings"]
node "$V" shot settings-dialog.png

# Switch a settings section and prove the segmented control changed.
node "$V" click '[aria-label="Settings sections"] button[data-value="tts"]'
node "$V" wait "document.querySelector('[aria-label=\"Settings sections\"] button[data-value=\"tts\"]')?.getAttribute('aria-checked') === 'true'"
node "$V" state > "$PROOF/settings-tts.json"
node "$V" shot settings-tts-tab.png

# Close and prove the dialog is gone.
node "$V" key Escape
node "$V" wait "document.querySelectorAll('[role=\"dialog\"]').length === 0"
```

Expected: palette `state.paletteItems` initially contains outline rows
(`outline-sec_0`…), all six commands, and document matches when a document is
open. After typing `open settings`, `paletteItems` is exactly
`["cmd-open-settings"]` and `paletteSelectedItem` is `cmd-open-settings`. After
Enter, `state.dialogs` is `["Settings"]`. After Escape, it is `[]`.

To prove the outline/notes/recent entries and document search are live, open a
document first (the palette's placeholder changes to "Search document, jump to
page #, outline, or run command…" and the Hybrid/Lexical switcher appears).

## Gotchas

- Do not target palette rows by text or coordinates. `cmdk` assigns `data-value`
  on `[cmdk-item]`; assert on that id (`cmd-open-settings`) and on
  `[cmdk-item][data-selected="true"]`.
- `type` inserts into whatever is focused. The palette input autofocuses on open;
  if you opened a different dialog first, focus is elsewhere. Use `eval` to
  focus an explicit element when in doubt.
- `type` appends. The palette resets its query when it opens, but if you type
  twice in the same open palette the second string is concatenated.
- Opening the palette while a document is open performs live document search
  (debounced network/embedding work) and adds hits; a strict
  `paletteItems.length` assertion can be affected by those hits. Filter by
  command keyword or assert `some(item => item === 'cmd-open-settings')` when
  the document state matters.
- The Settings dialog title is an `h2` inside `[role="dialog"]`; there is also a
  hidden `Dialog.Title` in the palette ("Command Palette and Document Search"),
  which is why `state.dialogs` reports that string as well.
- Native file/save dialogs from `Export Notes & Canvas` are outside the DOM. The
  palette command is driveable, the save confirmation is not; do not claim a
  file was exported without checking the filesystem or adding an OS-level helper.
