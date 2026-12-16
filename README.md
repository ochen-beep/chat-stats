# Chat Metrics

Stats widget for SillyTavern: word, letter and token counts for the tracked message, chat-wide search and word highlighting.

## Features

- Panel with words, letters, tokens, message number, swipe, generation time, timestamp and tok/s speed.
- Tokens come from the API's own usage report when available (not the local estimate), including reasoning tokens.
- Tracks the last character message, the one on screen, or any pinned one (▲/▼ in the header).
- Search across the whole chat with a match counter; Enter jumps to the next match.
- Word groups: each highlights its own words in its own color, even while a reply is streaming.
- Rows can be reordered by drag and toggled off; the panel can be dragged anywhere.

## Install

1. SillyTavern → **Extensions → Install extension**, paste: `https://github.com/ochen-beep/chat-stats`
2. Enable **Chat Metrics** in the extensions list. Guide in Russian: [USER_GUIDE.md](USER_GUIDE.md).

Works on SillyTavern 1.18.0+. Highlighting needs Chrome/Edge 105+ or Safari 17.2+.

## License

[AGPL-3.0](LICENSE).
