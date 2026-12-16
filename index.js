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
 *   usage.js      — real token usage sniffed from API responses + tok/s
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
    refresh, scheduleRefresh, scheduleLateRefresh, cancelRefresh, unpin,
    trackStep, onChatScrolled, onSearchInput, searchNavigate,
    markGenerationStarted, markGenerationEnded, isGenerating, scheduleLive,
    resetSearchCursor,
} from './src/refresh.js';
import { mountSettings, unmountSettings } from './src/settings.js';
import { installFetchSniffer, onCompletionSettingsReady, markCaptureStarted } from './src/usage.js';

// Patch fetch at import time, not in init(): other extensions wrap window.fetch
// too (and ST-Copilot restores its saved copy after each generation, dropping
// anything installed after it), so the sniffer re-installs itself on top —
// at import, on every generation start and on enable.
installFetchSniffer();

// ══════════════════════════════════════════════════════════════════════════════
// LIFECYCLE
// ══════════════════════════════════════════════════════════════════════════════

/** @type {Array<[string, Function]>} */
let boundEvents = [];
let active = false;

function bindEvents() {
    const c = ctx();
    const ev = c.eventTypes;
    // Chat switches invalidate the tracked-message pin. Rendering events keep
    // the pin: the panel should follow the pinned message, not the newest one.
    const unpinEvents = new Set([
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
        ev.GENERATION_STARTED,
        ev.STREAM_TOKEN_RECEIVED,
        ev.GENERATION_ENDED,
        ev.CHAT_COMPLETION_SETTINGS_READY,
    ].filter(Boolean);

    for (const name of names) {
        const handler = (...args) => {
            if (unpinEvents.has(name)) unpin();
            // Track the generation window and throttle refreshes to stream ticks:
            // ST rewrites chat[i].mes/DOM during streaming without per-token events.
            if (name === ev.GENERATION_STARTED) markGenerationStarted();
            else if (name === ev.STREAM_TOKEN_RECEIVED) { if (isGenerating()) scheduleLive(); }
            else if (name === ev.GENERATION_ENDED) markGenerationEnded();
            // Ask OpenAI-compatible backends for the usage chunk (the event
            // carries the generate_data object ST is about to send).
            if (name === ev.CHAT_COMPLETION_SETTINGS_READY) onCompletionSettingsReady(args[0]);
            if (name === ev.GENERATION_STARTED) { installFetchSniffer(); markCaptureStarted(); }
            // Deletion shifts every index past the deleted message.
            if (name === ev.MESSAGE_DELETED) {
                resetSearchCursor();
                scheduleLateRefresh();
            } else {
                scheduleRefresh();
            }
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
    installFetchSniffer();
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
