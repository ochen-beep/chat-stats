// @ts-check
/**
 * Chat Metrics — a small stats widget for SillyTavern.
 *
 * Counts words/letters/tokens of the LAST {{char}} message, highlights word
 * groups (marker-style) and a search string inside that message, and shows a
 * floating stats panel reachable from the quick-reply bar and a floating button.
 *
 * Thin orchestrator: manifest- hooks, init order and full cleanup. All logic
 * lives in src/:
 *   core.js       — constants, settings state, pure helpers
 *   highlights.js — CSS Custom Highlight API (::highlight), no DOM mutation
 *   panel.js      — floating window, drag, row order, search row
 *   launchers.js  — quick-reply bar button + draggable FAB
 *   refresh.js    — stats recomputation → panel
 *   settings.js   — settings drawer bindings + group editor
 *
 * Lifecycle hooks (manifest.json): activate/enable → init, disable → cleanup,
 * clean → cleanup + wipe settings.
 */

import {
    MODULE, ctx, settings, loadSettings, lastCharIndex, lastUserIndex, messageEl,
} from './src/core.js';
import { rebuildHighlightStyles, clearHighlightStyles } from './src/highlights.js';
import {
    buildPanel, setPanelVisible, positionPanel, destroyPanel, setPanelCallbacks,
} from './src/panel.js';
import { observeQrBar, syncLaunchers, clampFabToViewport, shutdownLaunchers } from './src/launchers.js';
import {
    refresh, scheduleRefresh, cancelRefresh, unpin,
    trackStep, onChatScrolled, onSearchInput, searchNavigate,
} from './src/refresh.js';
import { mountSettings, unmountSettings } from './src/settings.js';

// ══════════════════════════════════════════════════════════════════════════════
// LIFECYCLE
// ══════════════════════════════════════════════════════════════════════════════

/** @type {Array<[string, Function]>} */
let boundEvents = [];
let active = false;

function bindEvents() {
    const c = ctx();
    const ev = c.eventTypes;
    // New messages and chat switches invalidate the tracked-message pin.
    const unpinEvents = new Set([
        ev.CHARACTER_MESSAGE_RENDERED,
        ev.USER_MESSAGE_RENDERED,
        ev.CHAT_CHANGED,
    ]);
    const names = [
        ev.CHARACTER_MESSAGE_RENDERED,
        ev.USER_MESSAGE_RENDERED,
        ev.MESSAGE_SWIPED,
        ev.MESSAGE_EDITED,
        ev.MESSAGE_UPDATED,
        ev.MESSAGE_DELETED,
        ev.CHAT_CHANGED,
        ev.GENERATION_ENDED,
    ].filter(Boolean);

    for (const name of names) {
        const handler = () => {
            if (unpinEvents.has(name)) unpin();
            scheduleRefresh();
        };
        c.eventSource.on(name, handler);
        boundEvents.push([name, handler]);
    }
}

function unbindEvents() {
    const c = ctx();
    for (const [name, handler] of boundEvents) c.eventSource.removeListener(name, handler);
    boundEvents = [];
}

/** Live mobile↔desktop reflow: FAB and panel stay in the viewport. */
function onViewportResize() {
    clampFabToViewport();
    positionPanel();
}

/** Avatar click mirrors ST's own behavior: a chat-message avatar click opens
 *  the zoomed avatar for that message's author. */
function onAvatarClick(role) {
    const chat = Array.isArray(ctx().chat) ? ctx().chat : [];
    const index = role === 'user' ? lastUserIndex(chat) : lastCharIndex(chat);
    if (index < 0) return;
    messageEl(index)?.querySelector('.avatar')?.click();
}

async function init() {
    if (active) return;
    active = true;
    loadSettings();
    rebuildHighlightStyles();
    buildPanel();
    setPanelCallbacks({
        onSearchInput,
        onSearchNavigate: searchNavigate,
        onTrackStep: trackStep,
        onChatScrolled,
        onAvatarClick,
    });
    setPanelVisible(settings.panelOpen);
    await mountSettings();
    bindEvents();
    observeQrBar();
    syncLaunchers();
    window.addEventListener('resize', onViewportResize);
    await refresh();
}

function cleanup() {
    active = false;
    cancelRefresh();
    window.removeEventListener('resize', onViewportResize);
    unbindEvents();
    shutdownLaunchers();
    unmountSettings();
    clearHighlightStyles();
    destroyPanel();
}

export async function onActivate() {
    try { await init(); } catch (e) { console.error('[Chat Metrics] init failed', e); }
}

export async function onEnable() {
    try { await init(); } catch (e) { console.error('[Chat Metrics] enable failed', e); }
}

export function onDisable() {
    try { cleanup(); } catch (e) { console.error('[Chat Metrics] cleanup failed', e); }
}

export function onClean() {
    onDisable();
    try {
        delete ctx().extensionSettings[MODULE];
        ctx().saveSettingsDebounced();
    } catch (e) { console.warn('[Chat Metrics] clean failed', e); }
}
