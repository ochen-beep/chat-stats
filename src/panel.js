// @ts-check
/**
 * Chat Metrics — the floating stats panel: markup, row order, window drag,
 * row drag-reorder, position persistence and the search row.
 */

import {
    PANEL_ID, FAB_ID, LS_PANEL, DRAG_THRESHOLD,
    T, settings, saveSettings, readStoredPos, writeStoredPos, termsOf,
} from './core.js';
// Cycle note: launchers.js imports this module (togglePanel/panelIsVisible) and
// this module calls back into syncLaunchers. Safe — every cross-call targets a
// hoisted function declaration and runs from event handlers, never at import.
import { syncLaunchers } from './launchers.js';

/** Row label i18n keys. Not "Tokens": ST's own ru-ru.json already owns that
 *  key ("токенов", genitive, used for "N tokens" sentences) and addLocaleData
 *  refuses extension overrides for keys the base locale has. */
const ROW_LABELS = {
    words: 'Words',
    letters: 'Letters',
    tokens: 'Token count',
    message: 'Message',
    swipe: 'Swipe',
    genTime: 'Generated in',
    timestamp: 'Timestamp',
};

/** @type {HTMLElement | null} */
let panelEl = null;

/**
 * Business-logic handlers registered from refresh.js (search typing/Enter,
 * track stepping, chat scroll ticks). The panel stays pure UI and knows
 * nothing about stats or highlighting.
 */
let panelCallbacks = null;

export function setPanelCallbacks(cb) {
    panelCallbacks = typeof cb === 'object' && cb ? cb : null;
}

export const hasPanel = () => Boolean(panelEl);

export function panelIsVisible() {
    return Boolean(panelEl?.classList.contains('cms-panel-visible'));
}

function buildStatRow(key) {
    const row = document.createElement('div');
    row.className = 'cms-row';
    row.dataset.k = key;
    const name = document.createElement('span');
    name.className = 'cms-label';
    name.textContent = T(ROW_LABELS[key] ?? key);
    const value = document.createElement('b');
    value.className = 'cms-value';
    value.textContent = '—';
    row.append(name, value);
    return row;
}

/** Search is pinned to the bottom of the panel: not part of panelOrder and
 *  never drag-reorderable. */
function buildSearchRow() {
    const row = document.createElement('div');
    row.className = 'cms-row cms-row-search';
    row.dataset.k = 'search';
    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'text_pole cms-search-input';
    input.placeholder = T('word, phrase, …');
    input.maxLength = 200;
    input.value = settings.search;
    input.addEventListener('input', () => panelCallbacks?.onSearchInput?.(input.value));
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            panelCallbacks?.onSearchNavigate?.(e.shiftKey ? -1 : 1);
        } else if (e.key === 'Escape') {
            e.preventDefault();
            input.value = '';
            panelCallbacks?.onSearchInput?.('');
            input.blur();
        }
    });
    const counter = document.createElement('span');
    counter.className = 'cms-search-count cms-hidden';
    row.append(input, counter);
    return row;
}

export function buildPanel() {
    if (panelEl) return panelEl;
    const root = document.createElement('div');
    root.id = PANEL_ID;
    root.className = 'cms-panel';
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');

    const head = document.createElement('div');
    head.className = 'cms-head';
    head.title = T('Drag to move');

    const charImg = document.createElement('img');
    charImg.className = 'cms-avatar cms-avatar-char';
    charImg.alt = '';
    charImg.title = T('View avatar');
    charImg.addEventListener('click', () => panelCallbacks?.onAvatarClick?.('char'));

    const userImg = document.createElement('img');
    userImg.className = 'cms-avatar cms-avatar-user';
    userImg.alt = '';
    userImg.title = T('View avatar');
    userImg.addEventListener('click', () => panelCallbacks?.onAvatarClick?.('user'));

    const stepBtn = (cls, icon, title, delta) => {
        const btn = document.createElement('div');
        btn.className = `cms-track-btn ${cls} fa-solid ${icon}`;
        btn.setAttribute('role', 'button');
        btn.tabIndex = 0;
        btn.title = T(title);
        btn.addEventListener('click', () => panelCallbacks?.onTrackStep?.(delta));
        btn.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); panelCallbacks?.onTrackStep?.(delta); }
        });
        return btn;
    };

    const close = document.createElement('div');
    close.className = 'cms-close fa-solid fa-xmark';
    close.setAttribute('role', 'button');
    close.tabIndex = 0;
    close.title = T('Hide panel');
    close.addEventListener('click', () => setPanelVisible(false));
    close.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPanelVisible(false); }
    });

    head.append(charImg, userImg, stepBtn('cms-track-prev', 'fa-chevron-up', 'Previous message', -1), stepBtn('cms-track-next', 'fa-chevron-down', 'Next message', 1), close);
    makeWindowDraggable(head);

    const stats = document.createElement('div');
    stats.className = 'cms-stats';
    for (const key of settings.panelOrder) {
        stats.append(buildStatRow(key));
    }
    // Word-group counts: filled by renderGroups(); hidden until groups exist.
    const groups = document.createElement('div');
    groups.id = 'cms_groups_panel';
    groups.className = 'cms-groups cms-hidden';
    groups.dataset.empty = '1';
    const groupsHead = document.createElement('div');
    groupsHead.className = 'cms-groups-head';
    groupsHead.setAttribute('role', 'button');
    groupsHead.tabIndex = 0;
    const groupsTitle = document.createElement('span');
    groupsTitle.className = 'cms-groups-title';
    groupsTitle.textContent = T('Word groups');
    const groupsMeta = document.createElement('span');
    groupsMeta.className = 'cms-groups-meta';
    const groupsSum = document.createElement('b');
    groupsSum.className = 'cms-groups-sum';
    const groupsChev = document.createElement('i');
    groupsChev.className = 'fa-solid fa-chevron-down cms-groups-chev';
    groupsMeta.append(groupsSum, groupsChev);
    groupsHead.append(groupsTitle, groupsMeta);
    const toggleGroups = () => {
        settings.groupsOpen = !settings.groupsOpen;
        saveSettings();
        renderGroups(lastGroups, lastHits);
    };
    groupsHead.addEventListener('click', toggleGroups);
    groupsHead.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleGroups(); }
    });
    const groupsList = document.createElement('div');
    groupsList.className = 'cms-groups-list';
    groups.append(groupsHead, groupsList);
    stats.append(groups);
    stats.append(buildSearchRow());

    root.append(head, stats);
    document.body.append(root);
    panelEl = root;
    makeRowsDraggable(stats);
    attachScrollFollow();
    syncPanelChrome();
    return root;
}

/** Chat scroll ticks for the on-screen tracking mode. #chat is the scroll
 *  container (ST scrolls the chat inside #chat itself); rAF-throttled. */
function attachScrollFollow() {
    const chatEl = document.getElementById('chat');
    if (!chatEl) return;
    let raf = 0;
    chatEl.addEventListener('scroll', () => {
        if (raf) return;
        raf = requestAnimationFrame(() => {
            raf = 0;
            panelCallbacks?.onChatScrolled?.();
        });
    }, { passive: true });
}

export function syncPanelChrome() {
    if (!panelEl) return;
    // Visibility is derived here rather than only in setPanelVisible so that
    // disabling the extension hides the panel too — otherwise it would be left
    // on screen with stale numbers and no launcher to close it.
    const wasVisible = panelIsVisible();
    panelEl.classList.toggle('cms-panel-visible', settings.enabled && settings.panelOpen);
    panelEl.classList.toggle('cms-no-avatars', !settings.panel.avatars);
    for (const row of panelEl.querySelectorAll('.cms-row')) {
        const key = /** @type {HTMLElement} */ (row).dataset.k;
        row.classList.toggle('cms-hidden', !settings.panel[key]);
    }
    const groupsEl = panelEl.querySelector('#cms_groups_panel');
    if (groupsEl) {
        groupsEl.classList.toggle('cms-hidden', !settings.panel.groups || groupsEl.dataset.empty === '1');
    }
    // During a window drag placePanel() is driven by pointermove; re-anchoring
    // here from the saved position would snap the panel back under the cursor.
    positionPanel(!wasVisible || !panelEl.classList.contains('cms-dragging'));
}

export function setPanelValue(key, value) {
    const el = panelEl?.querySelector(`.cms-row[data-k="${key}"] .cms-value`);
    // Cheap write-skip: identical text keeps layout/paint quiet, which matters
    // on every refresh tick during streaming.
    if (el && el.textContent !== value) el.textContent = value;
}

/** Group ids whose word rows are open in the panel. */
const expandedGroups = new Set();
/** Inputs of the last renderGroups() call, so a click can redraw the list. */
let lastGroups = [];
let lastHits = [];

function buildGroup(group, hitMap, index) {
    const wrap = document.createElement('div');
    wrap.className = 'cms-group';
    const matched = [...hitMap.entries()].sort((a, b) => b[1] - a[1]);
    const total = matched.reduce((sum, [, n]) => sum + n, 0);
    const key = group.id || String(index);

    const row = document.createElement('div');
    row.className = 'cms-group-row';
    if (!total) row.classList.add('cms-group-zero');
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    const label = document.createElement('span');
    label.className = 'cms-group-label';
    const dot = document.createElement('span');
    dot.className = 'cms-group-dot';
    dot.style.background = group.color;
    const name = document.createElement('span');
    name.className = 'cms-group-name';
    name.textContent = group.name || `${T('Group')} ${index + 1}`;
    label.append(dot, name);
    const count = document.createElement('b');
    count.className = 'cms-group-total';
    count.textContent = String(total);
    row.append(label, count);

    const toggle = () => {
        if (expandedGroups.has(key)) expandedGroups.delete(key);
        else expandedGroups.add(key);
        renderGroups(lastGroups, lastHits);
    };
    row.addEventListener('click', toggle);
    row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
    });
    wrap.append(row);

    if (expandedGroups.has(key)) {
        const list = document.createElement('div');
        list.className = 'cms-group-terms';
        for (const [term, n] of matched) {
            const trow = document.createElement('div');
            trow.className = 'cms-group-term';
            const tname = document.createElement('span');
            tname.className = 'cms-group-term-name';
            tname.textContent = term;
            const tnum = document.createElement('span');
            tnum.className = 'cms-group-term-count';
            tnum.textContent = String(n);
            trow.append(tname, tnum);
            list.append(trow);
        }
        const missing = termsOf(group.terms).filter((t) => !hitMap.has(t));
        if (missing.length) {
            const miss = document.createElement('div');
            miss.className = 'cms-group-missing';
            miss.textContent = `${T('No matches:')} ${missing.join(', ')}`;
            miss.title = missing.join(', ');
            list.append(miss);
        }
        wrap.append(list);
    }
    return wrap;
}

/**
 * Fill the group block with one row per enabled group: colour dot, name and
 * match count in the tracked message. Clicking a row shows its words. The
 * block stays hidden while the "Word groups" toggle is off or no enabled
 * group exists.
 */
export function renderGroups(groups, hits) {
    lastGroups = Array.isArray(groups) ? groups : [];
    lastHits = Array.isArray(hits) ? hits : [];
    const host = panelEl?.querySelector('#cms_groups_panel');
    if (!host) return;
    const visible = lastGroups.map((group, index) => ({ group, index })).filter(({ group }) => group.enabled);
    host.dataset.empty = visible.length ? '' : '1';
    host.classList.toggle('cms-hidden', !settings.panel.groups || !visible.length);
    host.classList.toggle('cms-groups-closed', !settings.groupsOpen);
    const list = host.querySelector('.cms-groups-list');
    const sumEl = host.querySelector('.cms-groups-sum');
    if (!list || !sumEl) return;
    let sum = 0;
    list.replaceChildren();
    for (const { group, index } of visible) {
        const hitMap = lastHits[index] ?? new Map();
        for (const n of hitMap.values()) sum += n;
        list.append(buildGroup(group, hitMap, index));
    }
    const sumText = String(sum);
    if (sumEl.textContent !== sumText) sumEl.textContent = sumText;
}

/**
 * Token row value: reasoning tokens as the main number, the visible-text
 * tokens in gray parentheses when the message has a reasoning block. Without
 * reasoning it is just the visible-text count.
 */
export function setTokensValue(visible, reasoning) {
    const el = panelEl?.querySelector('.cms-row[data-k="tokens"] .cms-value');
    if (!el) return;
    const full = reasoning == null ? String(visible) : `${reasoning} (${visible})`;
    // Cheap write-skip: identical text keeps layout/paint quiet during streaming.
    if (el.textContent === full) return;
    if (reasoning == null) {
        el.textContent = full;
        return;
    }
    const note = document.createElement('span');
    note.className = 'cms-token-reason';
    note.textContent = ` (${visible})`;
    note.title = T('Text tokens');
    el.replaceChildren(String(reasoning), note);
}

export function setPanelVisible(visible) {
    if (!panelEl) return;
    settings.panelOpen = visible;
    saveSettings();
    syncPanelChrome();
    syncLaunchers();
}

/**
 * Place the panel in px. A saved drag position wins when it still fits the
 * viewport (persists across chats and reloads); otherwise anchor above the FAB.
 * ST puts a transform on <html>, so it becomes the containing block for fixed
 * elements and bottom/right anchors resolve against its (zero-height) box —
 * anchoring in px from the measured viewport sidesteps that entirely.
 * position:false skips placement (drag/update path already set the coords).
 */
export function positionPanel(position = true) {
    if (!panelEl || !panelIsVisible()) return;
    const width = panelEl.offsetWidth || 260;
    const height = panelEl.offsetHeight || 200;
    const saved = readStoredPos(LS_PANEL);
    const fits = saved
        && saved.left >= 0 && saved.top >= 0
        && saved.left + width <= window.innerWidth
        && saved.top + height <= window.innerHeight;
    const pos = fits ? saved : defaultPanelPosition(width, height);
    if (position) placePanel(clampPanelPosition(pos));
}

function defaultPanelPosition(width, height) {
    const margin = 12;
    const gap = 12;
    const fab = document.getElementById(FAB_ID);
    const fabRect = fab?.getBoundingClientRect();
    const left = Math.max(margin, window.innerWidth - width - margin);
    const anchorTop = fabRect && fabRect.top > height + gap * 2
        ? fabRect.top - gap
        : window.innerHeight - margin;
    const top = Math.max(margin, Math.min(anchorTop - height, window.innerHeight - height - margin));
    return { left, top };
}

function clampPanelPosition(pos) {
    const width = panelEl?.offsetWidth || 260;
    const height = panelEl?.offsetHeight || 200;
    return {
        left: Math.min(Math.max(0, pos.left), Math.max(0, window.innerWidth - width)),
        top: Math.min(Math.max(0, pos.top), Math.max(0, window.innerHeight - height)),
    };
}

function placePanel(pos) {
    panelEl.style.left = `${pos.left}px`;
    panelEl.style.top = `${pos.top}px`;
}

function savePanelPosition() {
    if (!panelEl) return;
    writeStoredPos(LS_PANEL, parseFloat(panelEl.style.left), parseFloat(panelEl.style.top));
}

/**
 * Window drag: the head strip (avatars row) moves the whole panel. Avatars, the
 * track chevrons and the close button are excluded — they carry their own click
 * behavior; capturing the pointer here would retarget their browser-generated
 * click to the head strip, where nothing listens.
 */
function makeWindowDraggable(head) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    head.addEventListener('pointerdown', (e) => {
        if (e.target.closest('img, .cms-close, .cms-track-btn, input, select, textarea, button')) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const rect = panelEl.getBoundingClientRect();
        startX = e.clientX;
        startY = e.clientY;
        origLeft = rect.left;
        origTop = rect.top;
        dragging = true;
        panelEl.classList.add('cms-dragging');
        try { head.setPointerCapture(e.pointerId); } catch { /* pointer already released */ }
        e.preventDefault();
    });
    head.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        placePanel(clampPanelPosition({
            left: origLeft + (e.clientX - startX),
            top: origTop + (e.clientY - startY),
        }));
    });
    const end = (e) => {
        if (!dragging) return;
        dragging = false;
        panelEl.classList.remove('cms-dragging');
        try { head.releasePointerCapture?.(e.pointerId); } catch { /* pointer already released */ }
        savePanelPosition();
        positionPanel();
    };
    head.addEventListener('pointerup', end);
    head.addEventListener('pointercancel', end);
}

/**
 * Row reorder: dragging a row past a neighbor's midpoint swaps them live.
 * The pointer capture lives on the row, so the events retarget to it and
 * bubble up to the stats container where these listeners sit. The search row
 * is pinned to the bottom and never participates.
 */
function makeRowsDraggable(stats) {
    let row = null;
    let dragging = false;
    let startY = 0;

    const isSearchRow = (el) => el?.dataset?.k === 'search';
    const visibleRows = () => [...stats.querySelectorAll('.cms-row')]
        .filter(r => !isSearchRow(r) && r.getBoundingClientRect().height > 0);

    stats.addEventListener('pointerdown', (e) => {
        if (row) return;
        const target = e.target.closest('.cms-row');
        if (!target || isSearchRow(target)) return;
        if (e.target.closest('input, textarea, select, button')) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        row = target;
        dragging = false;
        startY = e.clientY;
        try { row.setPointerCapture(e.pointerId); } catch { /* pointer already released */ }
    });
    stats.addEventListener('pointermove', (e) => {
        if (!row) return;
        if (!dragging) {
            if (Math.abs(e.clientY - startY) <= DRAG_THRESHOLD) return;
            dragging = true;
            row.classList.add('cms-row-dragging');
        }
        const rows = visibleRows();
        const idx = rows.indexOf(row);
        if (idx < 0) return;
        if (idx > 0) {
            const prev = rows[idx - 1];
            const rect = prev.getBoundingClientRect();
            if (e.clientY < rect.top + rect.height / 2) { prev.before(row); return; }
        }
        if (idx < rows.length - 1) {
            const next = rows[idx + 1];
            const rect = next.getBoundingClientRect();
            if (e.clientY > rect.top + rect.height / 2) next.after(row);
        }
    });
    const end = (e) => {
        if (!row) return;
        try { row.releasePointerCapture?.(e.pointerId); } catch { /* pointer already released */ }
        if (dragging) {
            row.classList.remove('cms-row-dragging');
            saveRowOrder();
        }
        row = null;
        dragging = false;
    };
    stats.addEventListener('pointerup', end);
    stats.addEventListener('pointercancel', end);
}

/** Serialize the DOM row order back into settings, keeping hidden rows anchored
 *  to the visible row they used to precede so toggles don't shuffle the layout. */
function saveRowOrder() {
    if (!panelEl) return;
    const keys = [...panelEl.querySelectorAll('.cms-row')]
        .filter(r => r.dataset.k !== 'search' && r.getBoundingClientRect().height > 0)
        .map(r => r.dataset.k);
    const old = settings.panelOrder;
    const hidden = old.filter(k => !keys.includes(k));
    const out = [];
    for (const key of keys) {
        while (hidden.length && old.indexOf(hidden[0]) < old.indexOf(key)) out.push(hidden.shift());
        out.push(key);
    }
    out.push(...hidden);
    settings.panelOrder = out;
    saveSettings();
}

/** Match counter next to the search input ("k/n" after Enter, total on typing). */
export function setSearchCounter(text) {
    const el = panelEl?.querySelector('.cms-search-count');
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('cms-hidden', !text);
}

export function togglePanel() {
    if (!settings.enabled) return;
    const showing = !panelIsVisible();
    buildPanel();
    setPanelVisible(showing);
    // A freshly shown panel has blank rows (lazy build + refresh skip): fill it now.
    if (showing) panelCallbacks?.onPanelShown?.();
}

export function buildPanelIfOpen() {
    // Lazy build: init() must not create the panel DOM for users who keep the
    // panel closed. The first refresh() does it when it is open.
    if (settings.enabled && settings.panelOpen) {
        buildPanel();
        // On enable the rows are blank until the next event fires — fill now.
        panelCallbacks?.onPanelShown?.();
    }
}

export function destroyPanel() {
    panelEl?.remove();
    panelEl = null;
}
