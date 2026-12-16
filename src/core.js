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
export const MAX_GROUPS = 24;
/** Pointer travel (px) that separates a click from a drag. */
export const DRAG_THRESHOLD = 6;

/** Stat-row keys in their default display order (the order the user can rearrange).
 *  The search row is not part of this list: it is pinned to the bottom of the
 *  panel and is not drag-reorderable. */
export const ROW_KEYS = ['words', 'letters', 'tokens', 'message', 'swipe', 'genTime', 'timestamp', 'speed'];

/** @type {Record<string, any>} */
export const DEFAULTS = {
    enabled: true,
    launcherMode: 'both',      // 'bar' | 'floating' | 'both'
    panelOpen: true,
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
        speed: true,
        search: true,
    },
    panelOrder: [...ROW_KEYS],
    usage: {
        enabled: true,
        includeUsage: true,
        sources: ['custom'],
    },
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
        color: HEX_COLOR.test(raw.color) ? raw.color : '#ffb300',
        enabled: raw.enabled !== false,
    };
}

function normalize(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const p = r.panel && typeof r.panel === 'object' ? r.panel : {};
    const h = r.highlight && typeof r.highlight === 'object' ? r.highlight : {};
    const groups = Array.isArray(r.groups)
        ? r.groups.map(normalizeGroup).filter(Boolean).slice(0, MAX_GROUPS)
        : [];
    const order = Array.isArray(r.panelOrder)
        ? [...new Set(r.panelOrder.filter(k => ROW_KEYS.includes(k)))]
        : [];
    const u = r.usage && typeof r.usage === 'object' ? r.usage : {};
    return {
        enabled: r.enabled !== false,
        launcherMode: ['bar', 'floating', 'both'].includes(r.launcherMode) ? r.launcherMode : DEFAULTS.launcherMode,
        panelOpen: r.panelOpen !== false,
        track: ['last', 'screen'].includes(r.track) ? r.track : DEFAULTS.track,
        panel: {
            avatars: p.avatars !== false,
            words: p.words !== false,
            letters: p.letters !== false,
            tokens: p.tokens !== false,
            message: p.message !== false,
            swipe: p.swipe !== false,
            genTime: p.genTime !== false,
            timestamp: p.timestamp !== false,
            speed: p.speed !== false,
            search: p.search !== false,
        },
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
        usage: {
            enabled: u.enabled !== false,
            includeUsage: u.includeUsage !== false,
            sources: Array.isArray(u.sources)
                ? u.sources.map(s => String(s).trim().toLowerCase()).filter(Boolean).slice(0, 20)
                : [...DEFAULTS.usage.sources],
        },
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

/** Message send time, formatted like ST's own timestamps ("LL LT"). */
export function messageTimestamp(msg) {
    if (!msg?.send_date) return null;
    try {
        const moment = ctx().timestampToMoment(msg.send_date);
        return moment?.isValid?.() ? moment.format('LL LT') : null;
    } catch { return null; }
}

export function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Comma/newline separated terms → one case-insensitive regex, longest first. */
export function termsRegex(raw) {
    const terms = String(raw || '')
        .split(/[,;\n]+/)
        .map(t => t.trim())
        .filter(Boolean)
        .sort((a, b) => b.length - a.length);
    if (!terms.length) return null;
    try {
        return new RegExp(terms.map(escapeRegExp).join('|'), 'giu');
    } catch {
        return null;
    }
}

/** #rrggbb → rgba() with the given alpha (invalid input falls back to amber). */
export function hexToRgba(hex, alpha) {
    const value = HEX_COLOR.test(hex) ? hex : '#ffb300';
    const r = parseInt(value.slice(1, 3), 16);
    const g = parseInt(value.slice(3, 5), 16);
    const b = parseInt(value.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
