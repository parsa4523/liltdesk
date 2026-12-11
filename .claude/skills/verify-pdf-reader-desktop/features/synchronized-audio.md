# Synchronized audio reading

## Sub-features

- Audio dock (`[aria-label="Audio playback controls"]`): Start/Pause, previous
  and next sentence, speed popover, voice picker, skip-rule popover, Listen Mode.
- Sentence-level highlight on the PDF, with word-level highlighting for providers
  that report timestamps (`word`, `aligned`, or accepted `predicted`).
- "Now reading" ticker (`p.<n> "…"`) and page/section context.
- Smart auto-follow with the `Follow Audio` pill; manual scroll disables it.
- Lookahead synthesis and on-disk cache under `docs/<documentHash>/tts-cache/`
  for providers that go through `synthesizeSpeech` (cloud/audio.cpp). The macOS
  `live-range` path streams directly and leaves that directory empty.
- Provider selection in `Settings → TTS & Speech`: macOS native, audio.cpp
  (Kokoro + MMS aligner), ElevenLabs, Cartesia, OpenAI, OpenAI-compatible,
  Edge TTS.

## How to get to it (user POV)

Open a PDF. The audio dock is visible at the bottom of the paper panel (the
headphone rail button toggles it: `Show Audio Dock` / `Hide Audio Dock`). Press
the circular play button, or click a sentence / use `Listen` mode. While audio
plays, the active sentence is highlighted on the page and the dock's left side
shows the page and quoted sentence; the play button becomes Pause. Changing the
voice, speed, or skip rules applies to the next sentence.

Defaults in this repo: provider `macos-native`, voice
`com.apple.voice.compact.en-US.Samantha`, speed `1`.

## Driving it with verify.mjs

Audio output cannot be asserted from a screenshot. Prove the state transition
and (when synthesis works) the cache side effect; never proxy "audio played" with
a click that only changed a button label.

```bash
V=".claude/skills/verify-pdf-reader-desktop/verify.mjs"
PROOF="/var/folders/hk/40n9g9fs6jdb5hjrgzn3_6gc0000gn/T/pdf-reader-verify/proof/audio-proof"

# Document open and reader ready.
node "$V" wait "document.querySelector('.paper-scroll[data-reader-ready=\"true\"]')"
node "$V" state > "$PROOF/audio-before.json"
node "$V" shot audio-idle.png

# Start reading from the current page.
node "$V" click '[aria-label="Audio playback controls"] button[aria-label="Start reading"]'

# First synthesis may compile the macOS helper or download a model: allow 60 s.
# Success and failure are both observable; wait for either one explicitly.
# Playback errors render inline in the dock's "now reading" pill (a [title]
# element), NOT as a sonner toast. Waiting on [data-sonner-toast] never matches.
node "$V" wait "document.querySelector('[aria-label=\"Audio playback controls\"] button[aria-label=\"Pause reading\"]') !== null || [...document.querySelectorAll('[aria-label=\"Audio playback controls\"] [title]')].some((el) => el.title.includes('Error invoking remote method'))" --timeout 60000

cat > /tmp/audio-probe.js <<'JS'
const dock = document.querySelector('[aria-label="Audio playback controls"]');
return {
  buttonLabels: [...dock.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')),
  errorTitles: [...dock.querySelectorAll('[title]')]
    .map((el) => el.title)
    .filter((title) => title.includes('Error invoking remote method')),
  toasts: [...document.querySelectorAll('[data-sonner-toast]')].map((t) => t.textContent.trim()),
  ticker: dock.textContent.replace(/\s+/g, ' ').trim(),
};
JS
node "$V" eval /tmp/audio-probe.js
node "$V" state > "$PROOF/audio-after.json"
node "$V" shot audio-after-start.png
```

Pass condition: the probe reports a `Pause reading` button and the dock ticker
names a page and a quoted sentence; the page shows the active sentence highlight.
A non-empty `errorTitles` is a failure of that journey, not a pass — record the
exact text and see Gotchas. Then pause and prove it returns:

```bash
node "$V" click '[aria-label="Audio playback controls"] button[aria-label="Pause reading"]'
node "$V" wait "document.querySelector('[aria-label=\"Audio playback controls\"] button[aria-label=\"Start reading\"]') !== null"
```

The idempotent cleanup for either outcome is that same `Start reading` click
target; a failed journey should still restore the idle button before you stop.

When playback is working, verify the side effect that matches the provider:

```bash
RUN=/var/folders/hk/40n9g9fs6jdb5hjrgzn3_6gc0000gn/T/pdf-reader-verify/audio-proof
# macOS native: the helper is compiled into the profile on first use.
ls -la "$RUN/user-data/models/tts/"
# Synthesis providers only (cloud/audio.cpp): cached audio files.
ls "$RUN/user-data/docs/"*/tts-cache/ | head
```

For macOS native, a `106 KB`-ish `avspeech-helper` binary plus the `Pause
reading` state is the real proof; `tts-cache/` staying empty is expected because
`speakLive` bypasses the synthesis cache. Do not assert cache files on the
default provider.

## Gotchas

- **Fixed in this tree: the macOS helper source was missing from the Vite
  build, not from the toolchain.** Before the fix, Start reading showed
  `Error invoking remote method 'tts:speak-live': Error: Failed to compile macOS AVSpeechSynthesizer helper (ensure Xcode Command Line Tools / swiftc is installed).`
  even though `/usr/bin/swiftc` and Command Line Tools were installed.
  `resolveDefaultSwiftSourcePath` joined `import.meta.dirname` (`.vite/build` in
  the main bundle) with `avspeech-helper.swift` and never probed the real source
  tree, so `compileHelper` returned null before invoking `swiftc`. The resolver
  now checks `cwd/src/main/tts/providers/avspeech-helper.swift`,
  `cwd/apps/desktop/...`, then the bundle path. If the error returns, inspect the
  resolved source path and the bundle layout before blaming Xcode.
- Playback errors never become `[data-sonner-toast]` elements here; they render
  in `NowReadingTicker` as a `[title]` pill inside the audio dock. A wait that
  only looks for a toast times out at 60 s while the dock visibly shows the
  error. Check both the Pause button and the dock's `[title]` values.
- A failed start leaves the button on `Start reading`, so the dock looks idle
  apart from the red error pill. Do not infer "nothing happened" from the play
  icon; read the ticker text.
- Cloud providers (ElevenLabs, Cartesia, OpenAI, Edge) need keys in
  `Settings → AI & Keys` / TTS settings; missing keys fail at synthesis, not at
  app launch. `local-onnx`/audio.cpp need downloaded models and checksums, and
  the sidecar binary; none are bundled with this checkout.
- The first playback can take tens of seconds while the helper compiles or the
  model downloads. Use `--timeout 60000` and inspect the dock error pill; a 3 s
  wait will look like a hang.
- Audio is system output. There is no capture in this harness. If the task
  requires audible proof, record the OS output separately and name that artifact
  in the proof; the screenshots only prove UI state.
- `Space` toggles play/pause in the app, but the driver only sends `Enter` and
  `Escape`. Use the dock button in drive scripts.
- Manual scrolling, TOC clicks, and pointer-down on the paper set
  `autoFollow = false`. If a journey asserts "follow audio" scrolling, re-enable
  it via the Follow Audio pill and do not scroll by hand during the assertion.
- Word-level highlights are provider-dependent. Do not assert word pills for
  macOS native (`live-range`) or plain OpenAI speech (`none`); sentence-level is
  the universal baseline.
