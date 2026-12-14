# Chat Metrics

A tiny floating stats widget for [SillyTavern](https://docs.sillytavern.pro/): live word/letter/token counts for the message you care about, plus word highlighting without touching the chat DOM.

![widget](mockup/desktop-widget.png)

## Features

- Floating panel (or Quick-bar button): words, letters, tokens, message number, swipe, generation time.
- Tracks the last character message, the message on screen, or a pinned one (▲/▼ steppers in the header).
- Search across the whole chat: live highlighting, `k/n` counter, Enter to jump.
- Word groups with per-group marker colors — highlights via the CSS Custom Highlight API, so streaming and edits keep working.
- Draggable, position remembered; row order drag-reorderable; rows toggleable.
- Russian translation included.

## Install

1. In SillyTavern: **Extensions → Install extension**, paste the repo URL:
   `https://github.com/ochen-beep/chat-stats`
2. Enable **Chat Metrics** in the extensions list. Full guide (in Russian): [USER_GUIDE.md](USER_GUIDE.md).

Requires SillyTavern 1.18.0 or newer. Screenshots: [desktop](mockup/desktop-full.png) · [mobile](mockup/mobile-full.png).

## License

GNU AGPL-3.0 — same as SillyTavern. See [LICENSE](LICENSE).
