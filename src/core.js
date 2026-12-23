// @ts-check
/**
 * Chat Metrics — shared constants, settings state and pure helpers.
 * The leaf module of the extension: every other module imports from here,
 * this file imports nothing.
 */

export const MODULE = 'chat-stats';
export const PANEL_ID = 'cms-panel';
export const FAB_ID = 'cms_fab';
export const BAR_ID = 'cms_launcher';
export const SETTINGS_ID = 'cms_settings_container';
export const LS_FAB = 'cms_fab_position';
export const LS_PANEL = 'cms_panel_position';
export const HEX_COLOR = /^#[0-9a-f]{6}$/i;
export const DEFAULT_GROUP_COLOR = '#ffb300';
export const MAX_GROUPS = 24;
/** Pointer travel (px) that separates a click from a drag. */
export const DRAG_THRESHOLD = 6;

/** Stat-row keys in their default display order (the order the user can rearrange).
 *  The search row is not part of this list: it is pinned to the bottom of the
 *  panel and is not drag-reorderable. */
export const ROW_KEYS = ['words', 'letters', 'tokens', 'message', 'swipe', 'genTime', 'timestamp'];

/** @type {Record<string, any>} */
export const DEFAULTS = {
    enabled: true,
    launcherMode: 'both',      // 'bar' | 'floating' | 'both'
    panelOpen: true,
    groupsOpen: true,          // word-group block in the panel: list expanded
    track: 'last',             // 'last' | 'screen' — which message the widget follows
    panel: {
        avatars: true,
        words: true,
        letters: true,
        tokens: true,
        message: true,
        swipe: true,
        genTime: true,
        timestamp: true,
        search: true,
        groups: true,
    },
    panelOrder: [...ROW_KEYS],
    highlight: {
        enabled: true,
        search: true,
        opacity: 0.45,
    },
    search: '',
    groups: [],                // { id, name, terms, color, enabled }
};

export const ctx = () => SillyTavern.getContext();

/** Translate `text`, optionally via a namespaced `key` (text stays the fallback). */
export const T = (text, key = null) => {
    try { return ctx().translate(text, key) || text; } catch { return text; }
};

// Live binding: loadSettings() reassigns this and every importer sees the new
// object without any accessor plumbing.
export let settings = /** @type {typeof DEFAULTS} */ (structuredClone(DEFAULTS));

export const clampNum = (v, lo, hi, dflt) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= lo && n <= hi ? n : dflt;
};

function normalizeGroup(raw, index) {
    if (!raw || typeof raw !== 'object') return null;
    const terms = typeof raw.terms === 'string' ? raw.terms.slice(0, 400) : '';
    if (!terms.trim()) return null;
    return {
        id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 40) : `g${index}-${Date.now()}`,
        name: typeof raw.name === 'string' ? raw.name.slice(0, 40) : '',
        terms,
        color: HEX_COLOR.test(raw.color) ? raw.color : DEFAULT_GROUP_COLOR,
        enabled: raw.enabled !== false,
    };
}

export function normalize(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const p = r.panel && typeof r.panel === 'object' ? r.panel : {};
    const h = r.highlight && typeof r.highlight === 'object' ? r.highlight : {};
    const groups = Array.isArray(r.groups)
        ? r.groups.map(normalizeGroup).filter(Boolean).slice(0, MAX_GROUPS)
        : [];
    const order = Array.isArray(r.panelOrder)
        ? [...new Set(r.panelOrder.filter(k => ROW_KEYS.includes(k)))]
        : [];
    return {
        enabled: r.enabled !== false,
        launcherMode: ['bar', 'floating', 'both'].includes(r.launcherMode) ? r.launcherMode : DEFAULTS.launcherMode,
        panelOpen: r.panelOpen !== false,
        groupsOpen: r.groupsOpen !== false,
        track: ['last', 'screen'].includes(r.track) ? r.track : DEFAULTS.track,
        // One boolean per panel row, defaulting to shown; the key set follows
        // DEFAULTS.panel so a new row needs no second hand-written list here.
        panel: Object.fromEntries(Object.keys(DEFAULTS.panel).map(k => [k, p[k] !== false])),
        // Stored order first, then any keys the stored blob lacks (e.g. search
        // after an update) in their default position at the end.
        panelOrder: [...order, ...ROW_KEYS.filter(k => !order.includes(k))],
        highlight: {
            enabled: h.enabled !== false,
            search: h.search !== false,
            opacity: clampNum(h.opacity, 0.1, 1, DEFAULTS.highlight.opacity),
        },
        search: typeof r.search === 'string' ? r.search.slice(0, 200) : '',
        groups,
    };
}

export function loadSettings() {
    const c = ctx();
    settings = normalize(c.extensionSettings?.[MODULE]);
    c.extensionSettings[MODULE] = settings;
}

export function saveSettings() {
    const c = ctx();
    c.extensionSettings[MODULE] = settings;
    c.saveSettingsDebounced();
}

/** {left, top} from localStorage, or null when missing/corrupt (private mode). */
export function readStoredPos(key) {
    try {
        const pos = JSON.parse(localStorage.getItem(key) || 'null');
        return pos && Number.isFinite(pos.left) && Number.isFinite(pos.top) ? pos : null;
    } catch { return null; }
}

export function writeStoredPos(key, left, top) {
    try { localStorage.setItem(key, JSON.stringify({ left, top })); }
    catch { /* private mode — position just won't survive a restart */ }
}

/** Index of the last message authored by the character, or -1. */
export function lastCharIndex(chat) {
    for (let i = chat.length - 1; i >= 0; i--) {
        const m = chat[i];
        if (m && !m.is_user && !m.is_system) return i;
    }
    return -1;
}

/** Index of the last message authored by the user, or -1. */
export function lastUserIndex(chat) {
    for (let i = chat.length - 1; i >= 0; i--) {
        if (chat[i]?.is_user) return i;
    }
    return -1;
}

/** Chat message element by its index, or null when it is not rendered. */
export function messageEl(index) {
    return document.querySelector(`.mes[mesid="${index}"]`);
}

/** Word and letter counts. Letters are letters only — no digits, spaces or punctuation. */
export function countText(text) {
    const str = typeof text === 'string' ? text : '';
    const words = str.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu);
    const letters = str.match(/\p{L}/gu);
    return { words: words ? words.length : 0, letters: letters ? letters.length : 0 };
}

/** Generation duration in seconds, from the message or its active swipe slot. */
export function genSeconds(msg) {
    const slot = Array.isArray(msg?.swipe_info) ? msg.swipe_info[msg.swipe_id ?? 0] : null;
    const started = msg?.gen_started ?? slot?.gen_started;
    const finished = msg?.gen_finished ?? slot?.gen_finished;
    if (!started || !finished) return null;
    const seconds = (new Date(finished).getTime() - new Date(started).getTime()) / 1000;
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

export function formatSeconds(seconds) {
    if (seconds == null) return '—';
    // Unit suffixes use namespaced keys: the "text" argument is the English
    // fallback, the key is what the locale file may override. Keeps "s"/"m"
    // out of the shared global locale namespace.
    const sec = T('s', 'cms-seconds');
    // Round to the displayed precision before splitting into minutes, otherwise
    // 119.6s renders as "1m 60s" and 59.96s as "60.0s".
    const rounded = Math.round(seconds * 10) / 10;
    if (rounded < 60) return `${rounded.toFixed(1)}${sec}`;
    const total = Math.round(seconds);
    const m = Math.floor(total / 60);
    return `${m}${T('m', 'cms-minutes')} ${total - m * 60}${sec}`;
}

/**
 * Message send time in moment's short form ("lll"): the month is abbreviated
 * the way the current locale prefers, keeping the fit-content panel narrow.
 */
export function messageTimestamp(msg) {
    if (!msg?.send_date) return null;
    try {
        const moment = ctx().timestampToMoment(msg.send_date);
        return moment?.isValid?.() ? moment.format('lll') : null;
    } catch { return null; }
}

/**
 * Tokens taken by the model's reasoning alone, or null when the message has
 * no reasoning block. The host counts the reasoning and the visible text
 * together, so the reasoning part is that total minus the visible text.
 */
export async function reasoningTokens(text, reasoning, count) {
    if (!reasoning) return null;
    const combined = await count(reasoning + text);
    const visible = await count(text);
    return combined > visible ? combined - visible : null;
}

export function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Case-insensitive literal-phrase regex for the search query, or null when blank. */
export function searchRegex(query) {
    const term = String(query ?? '').trim();
    return term ? new RegExp(escapeRegExp(term), 'giu') : null;
}

/** Total matches of a global regex across text chunks (one per rendered text node). */
export function countTextMatches(parts, regex) {
    let total = 0;
    for (const part of parts) {
        for (const _ of String(part ?? '').matchAll(regex)) total++;
    }
    return total;
}

/** Comma/newline separated terms in the order typed, trimmed and deduplicated. */
export function termsOf(raw) {
    return [...new Set(String(raw || '').split(/[,;\n]+/).map(t => t.trim()).filter(Boolean))];
}

/** Comma/newline separated terms → one case-insensitive regex, longest first. */
export function termsRegex(raw) {
    const terms = termsOf(raw).sort((a, b) => b.length - a.length);
    if (!terms.length) return null;
    return new RegExp(terms.map(escapeRegExp).join('|'), 'giu');
}

/** #rrggbb → rgba() with the given alpha (invalid input falls back to amber). */
export function hexToRgba(hex, alpha) {
    const value = HEX_COLOR.test(hex) ? hex : DEFAULT_GROUP_COLOR;
    const [r, g, b] = [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16));
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
