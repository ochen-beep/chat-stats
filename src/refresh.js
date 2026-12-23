// @ts-check
/**
 * Chat Metrics — the refresh path: decide which message the widget tracks,
 * recompute its stats and push them into the panel. Also owns search
 * navigation (Enter over all messages) and the track-step buttons.
 */

import {
    ctx, settings, saveSettings, lastCharIndex, lastUserIndex, countText,
    genSeconds, formatSeconds, messageTimestamp, messageEl, PANEL_ID, T, ROW_KEYS, reasoningTokens,
} from './core.js';
import {
    clearHighlights, rebuildHighlightStyles, applyHighlights,
    applyHighlightsToTracked, getSearchRanges, countGroupHits, textParts,
} from './highlights.js';
import {
    buildPanel, syncPanelChrome, setPanelValue, setTokensValue, renderGroups, hasPanel, setSearchCounter,
} from './panel.js';
import { syncLaunchers } from './launchers.js';

let refreshSeq = 0;
let refreshTimer = null;
/** Timer for throttled live updates while a reply is streaming in. */
let liveTimer = null;
/** Whether a generation is currently running (any message). */
let generating = false;
/** Snapshot of the message text the panel was last built from. When nothing
 *  changed, refresh() skips re-highlighting and panel writes entirely. */
let lastKey = '';

/** .mes_text of the tracked message — search typing/Enter re-highlight target. */
function trackedMessageBody() {
    const chat = Array.isArray(ctx().chat) ? ctx().chat : [];
    const index = getTrackedIndex(chat);
    if (index < 0) return null;
    return messageEl(index)?.querySelector('.mes_text') || null;
}

// Highlights follow the same message the panel shows; refresh.js owns the
// decision, so it passes the body in instead of a provider callback.

/** Message the panel currently shows, or null when following the mode default. */
let pinnedIndex = null;
/** The exact message object behind pinnedIndex. Deletions shift indices, so
 *  the pin follows the message itself rather than its number. */
let pinnedMsg = null;
/** Programmatic scrolls (track step, search jump) must not clear the pin. */
let suppressScrollUntil = 0;
/** Search navigation cursor: which message + occurrence index is shown. */
let searchPos = { index: -1, occ: -1 };

export function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
        refreshTimer = null;
        refresh();
    }, 80);
}

/** Second pass ~0.5s later. Other extensions' MESSAGE_DELETED handlers can
 *  delay the event chain past the first refresh; re-read once it settles. */
export function scheduleLateRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
        refreshTimer = null;
        refresh();
        setTimeout(() => { if (!refreshTimer) refresh(); }, 400);
    }, 80);
}

export function cancelRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = null;
    clearTimeout(liveTimer);
    liveTimer = null;
    generating = false;
    lastKey = '';
}

/** Settings changed in a way that alters highlight/panel output without
 *  touching the message — force the next refresh to do full work. */
export function invalidateRefresh() {
    lastKey = '';
}

/** Live stats while a reply streams in. ST mutates chat[i].mes and the DOM
 *  without emitting per-token events on its own path, so STREAM_TOKEN_RECEIVED
 *  is the only reliable tick; throttle to keep big chats cheap. */
function scheduleLive() {
    if (liveTimer) return;
    liveTimer = setTimeout(() => {
        liveTimer = null;
        if (generating) refresh();
    }, 300);
}

export function markGenerationStarted() { generating = true; }
export function markGenerationEnded() { generating = false; }
export const isGenerating = () => generating;
export { scheduleLive };

/** Avatar thumbnail URL as ST rendered it in the message itself. */
function avatarSrc(index) {
    return messageEl(index)?.querySelector('.avatar img')?.getAttribute('src') || '';
}

/**
 * Which message the widget tracks:
 *   pinned (manual step / search jump) → that message;
 *   track 'screen' → the message at the upper third of the chat viewport;
 *   track 'last' (default) → the last {{char}} message.
 */
export function getTrackedIndex(chat) {
    if (pinnedIndex != null) {
        // The pin follows the message object, not its number: a deletion before
        // it shifts every index, so re-anchor instead of trusting pinnedIndex.
        if (pinnedIndex >= 0 && pinnedIndex < chat.length && chat[pinnedIndex] === pinnedMsg) return pinnedIndex;
        const shifted = chat.indexOf(pinnedMsg);
        if (shifted >= 0) {
            pinnedIndex = shifted;
            return shifted;
        }
        pinnedIndex = null; // message gone (deleted / chat switch)
        pinnedMsg = null;
    }
    if (settings.track === 'screen') return onScreenIndex(chat);
    return lastCharIndex(chat);
}

/**
 * The message "on screen" at the reference line (upper third of the chat
 * viewport). Messages are stacked oldest→newest, so a binary search over
 * rect.top finds the one under the line in O(log n) rect reads — no
 * IntersectionObserver machinery, and cheap enough to run per scroll tick.
 */
function onScreenIndex(chat) {
    const chatEl = document.getElementById('chat');
    if (!chatEl || !chatEl.clientHeight) return lastCharIndex(chat);
    const cr = chatEl.getBoundingClientRect();
    const refY = cr.top + Math.min(cr.height * 0.3, window.innerHeight * 0.5);
    let lo = 0;
    let hi = chat.length - 1;
    let ans = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const el = messageEl(mid);
        if (!el) { ans = -1; break; }
        if (el.getBoundingClientRect().top <= refY) { ans = mid; lo = mid + 1; }
        else hi = mid - 1;
    }
    if (ans >= 0) return ans;
    // DOM doesn't map 1:1 onto chat indices (pruned history) — linear fallback.
    ans = -1;
    for (const el of chatEl.querySelectorAll('.mes[mesid]')) {
        if (el.getBoundingClientRect().top <= refY) ans = Number(el.getAttribute('mesid'));
        else break;
    }
    return Number.isSafeInteger(ans) && ans >= 0 ? ans : lastCharIndex(chat);
}

function pinTo(index) {
    const chat = Array.isArray(ctx().chat) ? ctx().chat : [];
    pinnedIndex = index;
    pinnedMsg = chat[index] ?? null;
    suppressScrollUntil = Date.now() + 400;
}

/** Chat switch makes the pin meaningless (indices belong to another chat). */
export function unpin() {
    pinnedIndex = null;
    pinnedMsg = null;
}

/** Head chevrons: step one message up/down. Stepping past the newest message
 *  releases the pin and returns the panel to its mode default. */
export function trackStep(delta) {
    const chat = Array.isArray(ctx().chat) ? ctx().chat : [];
    if (!chat.length) return;
    const base = getTrackedIndex(chat);
    const next = base + delta;
    if (next >= chat.length) unpin();
    else pinTo(Math.max(0, next));
    suppressScrollUntil = Date.now() + 400;
    const target = Math.min(Math.max(0, getTrackedIndex(chat)), chat.length - 1);
    messageEl(target)?.scrollIntoView({ block: 'center' });
    searchPos = { index: target, occ: -1 };
    setSearchCounter('');
    scheduleRefresh();
}

/** Chat scrolled (rAF-throttled, from the panel). In on-screen mode this
 *  releases the pin and re-reads the visible message. */
export function onChatScrolled() {
    if (settings.track !== 'screen') return;
    if (Date.now() < suppressScrollUntil) return;
    unpin();
    scheduleRefresh();
}

// ── Search navigation ──

/** Deletion shifts indices; the search cursor points at a message by index. */
export function resetSearchCursor() {
    searchPos = { index: -1, occ: -1 };
}

function countOccurrences(hay, needle) {
    if (!needle) return 0;
    let n = 0;
    let pos = 0;
    while ((pos = hay.indexOf(needle, pos)) !== -1) { n++; pos += needle.length; }
    return n;
}

/** Occurrence counts per message + total, for the counter and wrap-around. */
function scanMatches(chat, term) {
    const counts = [];
    let total = 0;
    for (const m of chat) {
        const c = countOccurrences(String(m?.mes ?? '').toLowerCase(), term);
        counts.push(c);
        total += c;
    }
    return { counts, total };
}

function updateSearchCounter(chat, term, counts, total) {
    if (!term) { setSearchCounter(''); return; }
    if (!total) { setSearchCounter(T('No matches')); return; }
    if (searchPos.occ < 0 || searchPos.index < 0) { setSearchCounter(String(total)); return; }
    let before = 0;
    for (let i = 0; i < searchPos.index; i++) before += counts[i] ?? 0;
    setSearchCounter(`${before + searchPos.occ + 1}/${total}`);
}

/** Search typing: re-highlight the tracked message, reset the cursor and show
 *  the match total across the whole chat. */
export function onSearchInput(text) {
    settings.search = String(text ?? '').slice(0, 200);
    saveSettings();
    searchPos = { index: -1, occ: -1 };
    invalidateRefresh();
    applyHighlightsToTracked(trackedMessageBody());
    const chat = Array.isArray(ctx().chat) ? ctx().chat : [];
    const term = settings.search.trim().toLowerCase();
    if (!term) { setSearchCounter(''); return; }
    const { total } = scanMatches(chat, term);
    setSearchCounter(total ? String(total) : T('No matches'));
}

/**
 * Enter over the search input: jump occurrence-by-occurrence through the
 * tracked message, then message-by-message across the whole chat (wrapping).
 * The matched message becomes the tracked one — the panel shows its stats and
 * the highlights (groups + search) move onto it.
 */
export function searchNavigate(dir) {
    const chat = Array.isArray(ctx().chat) ? ctx().chat : [];
    const term = settings.search.trim().toLowerCase();
    if (!term || !chat.length) return;
    const { counts, total } = scanMatches(chat, term);
    if (!total) { setSearchCounter(T('No matches')); return; }

    const tracked = getTrackedIndex(chat);
    if (searchPos.index < 0 || searchPos.index >= chat.length) searchPos = { index: tracked, occ: -1 };
    searchPos.occ += dir;
    if (searchPos.occ >= (counts[searchPos.index] ?? 0)) {
        // next message below with a match, wrapping to the top
        let j = searchPos.index + 1;
        while (j < chat.length && !counts[j]) j++;
        if (j >= chat.length) { j = 0; while (j < chat.length && !counts[j]) j++; }
        if (counts[j]) { searchPos = { index: j, occ: 0 }; }
    } else if (searchPos.occ < 0) {
        // previous message above with a match, wrapping from the bottom
        let j = searchPos.index - 1;
        while (j >= 0 && !counts[j]) j--;
        if (j < 0) { j = chat.length - 1; while (j >= 0 && !counts[j]) j--; }
        if (j >= 0 && counts[j]) { searchPos = { index: j, occ: counts[j] - 1 }; }
    }

    pinTo(searchPos.index);
    applyHighlightsToTracked(trackedMessageBody());
    const range = getSearchRanges()[Math.min(searchPos.occ, getSearchRanges().length - 1)];
    const node = range ? range.startContainer : null;
    const targetEl = node ? (node.nodeType === Node.TEXT_NODE ? node.parentElement : node) : messageEl(searchPos.index);
    targetEl?.scrollIntoView({ block: 'center' });
    updateSearchCounter(chat, term, counts, total);
    scheduleRefresh();
}

export async function refresh() {
    const seq = ++refreshSeq;
    const c = ctx();
    const chat = Array.isArray(c.chat) ? c.chat : [];

    if (!settings.enabled) {
        invalidateRefresh();
        clearHighlights();
        syncPanelChrome();
        syncLaunchers();
        return;
    }

    const index = getTrackedIndex(chat);
    if (index < 0) {
        invalidateRefresh();
        clearHighlights();
        for (const key of ROW_KEYS) setPanelValue(key, '—');
        renderGroups([], []);
        return;
    }
    // The cursor only makes sense while the panel shows the message it points at.
    if (searchPos.index !== index) searchPos = { index, occ: -1 };

    const msg = chat[index];
    const mesEl = messageEl(index);
    const body = mesEl?.querySelector('.mes_text') || null;
    const text = typeof msg.mes === 'string' ? msg.mes : '';

    // Nothing observable changed (same message, same text, same swipe, same
    // cached token count): skip the highlight rebuild and all panel writes.
    // This is what keeps event storms (many handlers per ST action, stream
    // bursts) from costing anything beyond a countText().
    const key = `${index}|${msg.swipe_id ?? 0}|${text}|${msg.extra?.token_count ?? ''}|${msg.extra?.reasoning?.length ?? 0}|${msg.gen_finished ?? ''}|${msg.send_date ?? ''}`;
    if (key === lastKey && hasPanel()) {
        if (mesEl && body) applyHighlights(body);
        return;
    }
    lastKey = key;

    const { words, letters } = countText(text);

    rebuildHighlightStyles();
    applyHighlights(body);

    // Skip building the panel DOM while the user keeps it closed.
    if (!hasPanel() && !settings.panelOpen) return;
    buildPanel();
    syncPanelChrome();

    const charImg = /** @type {HTMLImageElement | null} */ (document.querySelector(`#${PANEL_ID} .cms-avatar-char`));
    if (charImg) {
        const src = avatarSrc(index);
        // Skip identical src writes: each setAttribute('src') triggers an image
        // reload/re-decode on some browsers even for the same URL.
        if (charImg.getAttribute('src') !== src) charImg.setAttribute('src', src);
        const alt = msg.name || c.name2 || '';
        if (charImg.alt !== alt) charImg.alt = alt;
    }

    const userIdx = lastUserIndex(chat);
    const userImg = /** @type {HTMLImageElement | null} */ (document.querySelector(`#${PANEL_ID} .cms-avatar-user`));
    if (userImg) {
        userImg.classList.toggle('cms-hidden', userIdx < 0);
        if (userIdx >= 0) {
            const src = avatarSrc(userIdx);
            if (userImg.getAttribute('src') !== src) userImg.setAttribute('src', src);
            const alt = chat[userIdx].name || c.name1 || '';
            if (userImg.alt !== alt) userImg.alt = alt;
        }
    }

    setPanelValue('words', String(words));
    setPanelValue('letters', String(letters));
    setPanelValue('message', `#${index}`);
    const swipeTotal = Array.isArray(msg.swipes) ? msg.swipes.length : 0;
    setPanelValue('swipe', swipeTotal > 1 ? `${(msg.swipe_id ?? 0) + 1}/${swipeTotal}` : '1/1');
    setPanelValue('genTime', formatSeconds(genSeconds(msg)));
    setPanelValue('timestamp', messageTimestamp(msg) ?? '—');

    // Word-group counts for the tracked message. Counted over the same text
    // nodes the highlighter scans, so the numbers always match the markers.
    renderGroups(settings.groups, countGroupHits(body ? textParts(body) : [text], settings.groups));

    // Tokens: reasoning tokens as the main number, visible-text tokens in gray
    // parentheses (see setTokensValue). The host's stored count also includes
    // reasoning, but can be stale, so it is used only without reasoning.
    const reasoning = String(msg.extra?.reasoning || '');
    const cached = msg.extra?.token_count;
    if (!reasoning && Number.isFinite(cached) && cached > 0 && !generating) {
        setPanelValue('tokens', String(cached));
        return;
    }
    setPanelValue('tokens', '…');
    try {
        // Only ask the tokenizer when the panel is actually on screen.
        if (!hasPanel()) return;
        const tokens = await c.getTokenCountAsync(text, 0);
        if (seq !== refreshSeq) return;
        let reasoningCount = null;
        if (reasoning) {
            reasoningCount = await reasoningTokens(text, reasoning, (s) => c.getTokenCountAsync(s, 0));
            if (seq !== refreshSeq) return;
        }
        setTokensValue(tokens, reasoningCount);
    } catch (e) {
        if (seq !== refreshSeq) return;
        console.warn('[Chat Metrics] token count failed', e);
        setPanelValue('tokens', '—');
    }
}
