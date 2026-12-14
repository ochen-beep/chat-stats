// @ts-check
/**
 * Chat Metrics — the refresh path: decide which message the widget tracks,
 * recompute its stats and push them into the panel. Also owns search
 * navigation (Enter over all messages) and the track-step buttons.
 */

import {
    ctx, settings, saveSettings, lastCharIndex, lastUserIndex, countText,
    genSeconds, formatSeconds, messageEl, PANEL_ID, T,
} from './core.js';
import {
    clearHighlights, rebuildHighlightStyles, applyHighlights,
    refreshMessageHighlights, getSearchRanges,
} from './highlights.js';
import { buildPanel, syncPanelChrome, setPanelValue, hasPanel, setSearchCounter } from './panel.js';
import { syncLaunchers } from './launchers.js';

let refreshSeq = 0;
let refreshTimer = null;

/** Message the panel currently shows, or null when following the mode default. */
let pinnedIndex = null;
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

export function cancelRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = null;
}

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
        if (pinnedIndex >= 0 && pinnedIndex < chat.length) return pinnedIndex;
        pinnedIndex = null; // chat shrank past the pin (deletion / chat switch)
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
    pinnedIndex = index;
    suppressScrollUntil = Date.now() + 400;
}

/** Chat switch makes the pin meaningless (indices belong to another chat). */
export function unpin() {
    pinnedIndex = null;
}

/** Head chevrons: step one message up/down. Stepping past the newest message
 *  releases the pin and returns the panel to its mode default. */
export function trackStep(delta) {
    const chat = Array.isArray(ctx().chat) ? ctx().chat : [];
    if (!chat.length) return;
    const base = getTrackedIndex(chat);
    const next = base + delta;
    if (next >= chat.length) pinnedIndex = null;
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
    pinnedIndex = null;
    scheduleRefresh();
}

// ── Search navigation ──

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
    refreshMessageHighlights();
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
    refreshMessageHighlights();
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
        clearHighlights();
        syncPanelChrome();
        syncLaunchers();
        return;
    }

    const index = getTrackedIndex(chat);
    if (index < 0) {
        clearHighlights();
        for (const key of ['words', 'letters', 'tokens', 'message', 'swipe', 'genTime']) setPanelValue(key, '—');
        return;
    }
    // The cursor only makes sense while the panel shows the message it points at.
    if (searchPos.index !== index) searchPos = { index, occ: -1 };

    const msg = chat[index];
    const mesEl = messageEl(index);
    const body = mesEl?.querySelector('.mes_text') || null;
    const text = typeof msg.mes === 'string' ? msg.mes : '';
    const { words, letters } = countText(text);

    rebuildHighlightStyles();
    applyHighlights(body);

    // Skip building the panel DOM while the user keeps it closed.
    if (!hasPanel() && !settings.panelOpen) return;
    buildPanel();
    syncPanelChrome();

    const charImg = document.querySelector(`#${PANEL_ID} .cms-avatar-char`);
    if (charImg) {
        charImg.setAttribute('src', avatarSrc(index));
        // The visible name labels are gone; the name lives in the tooltip/alt.
        charImg.alt = msg.name || c.name2 || '';
    }

    const userIdx = lastUserIndex(chat);
    const userImg = document.querySelector(`#${PANEL_ID} .cms-avatar-user`);
    if (userImg) {
        userImg.classList.toggle('cms-hidden', userIdx < 0);
        if (userIdx >= 0) {
            userImg.setAttribute('src', avatarSrc(userIdx));
            userImg.alt = chat[userIdx].name || c.name1 || '';
        }
    }

    setPanelValue('words', String(words));
    setPanelValue('letters', String(letters));
    setPanelValue('message', `#${index}`);
    const swipeTotal = Array.isArray(msg.swipes) ? msg.swipes.length : 0;
    setPanelValue('swipe', swipeTotal > 1 ? `${(msg.swipe_id ?? 0) + 1}/${swipeTotal}` : '1/1');
    setPanelValue('genTime', formatSeconds(genSeconds(msg)));

    // Tokens: ST stores the count when "Show token counts" is on; otherwise ask
    // the active tokenizer. getTokenCountAsync is cached per string by the host.
    const cached = msg.extra?.token_count;
    if (Number.isFinite(cached) && cached > 0) {
        setPanelValue('tokens', String(cached));
        return;
    }
    setPanelValue('tokens', '…');
    try {
        const tokens = await c.getTokenCountAsync(text, 0);
        if (seq !== refreshSeq) return;
        setPanelValue('tokens', String(tokens));
    } catch (e) {
        if (seq !== refreshSeq) return;
        console.warn('[Chat Metrics] token count failed', e);
        setPanelValue('tokens', '—');
    }
}
