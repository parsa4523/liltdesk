# Feature map — PDF Reader desktop

This folder is the maintained verification source for the app. Each feature file
answers, from the user's point of view: what the feature is, how to reach it,
how to drive it with `.claude/skills/verify-pdf-reader-desktop/verify.mjs`, and
what observable end state proves it works.

## Sub-features

| Feature | File | User surface |
| --- | --- | --- |
| Open and resume a document | [open-and-resume-documents.md](open-and-resume-documents.md) | Empty state, recent list, inspector Recent tab, ingestion, reading progress |
| Reader navigation | [reader-navigation.md](reader-navigation.md) | Page jump, zoom, continuous scroll, outline jump |
| Command palette and settings | [command-palette-and-settings.md](command-palette-and-settings.md) | Palette search/commands, page jump, settings tabs |
| Concept canvas | [concept-canvas.md](concept-canvas.md) | Reveal/hide, display modes, boards, persistence |
| Synchronized audio reading | [synchronized-audio.md](synchronized-audio.md) | Audio dock, helper compile, sentence highlight, voices, speed |

### Not yet mapped

These are user-facing but have no journey file yet. Add a file in this folder
when you need to prove them; do not pretend another journey covers them.

- AI Companion chat, RAG indexing/search, citations, and page inspection (needs
  a configured model/provider).
- Export Notes & Canvas (native save dialog, outside CDP).
- OCR retry on scanned pages (no journey file yet).
- Detached canvas window (`Pop Out` uses a second CDP target that the current
  driver does not attach to).
- Settings mutations that persist secrets or download models.

## How to get to it (user POV)

Start from [`../SKILL.md`](../SKILL.md): it owns launch, doctor, the drive
commands, evidence rules, and cleanup. Come back here once the app is running
and you know which user surface changed.

The map is not a list of suggestions. If a change touches a feature listed here,
the proof must drive that feature's entry point as written. Driving one
convenient entry point (for example, a seeded recent document) does not cover a
feature whose file lists two entry points.

## Driving it with verify.mjs

Open the feature file for the surface you changed and run its `Driving it with
verify.mjs` block in order. One proof per feature is enough for a single change,
but do not replace a user path with an internal setter or a test-only endpoint.

Each journey names the selectors, observable end state, and at least one
non-UI side effect when the feature writes state (`library.sqlite`,
`docs/<hash>/index.sqlite`, `canvases.json`, the compiled TTS helper, or
`tts-cache/`).

## Gotchas

### Adding or changing a feature journey

1. Use the four H2s in every feature file: `Sub-features`,
   `How to get to it (user POV)`, `Driving it with verify.mjs`, `Gotchas`.
2. Name real selectors, labels, titles, and expected values from this repo. No
   placeholder selectors or "assert it works" steps.
3. Put known failures and preconditions in `Gotchas` with the exact error text.
   Report a failed journey; never delete the assertion to make it green.
4. When a route, label, or expected end state changes, update the map in the
   same change; the map is the source of truth for what "verified" means.
