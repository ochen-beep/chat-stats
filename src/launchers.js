// @ts-check
/**
 * Chat Metrics — launchers: the quick-reply bar button and the draggable
 * floating button (FAB). Both toggle the stats panel.
 */

import { BAR_ID, FAB_ID, LS_FAB, DRAG_THRESHOLD, ctx, T, settings } from './core.js';
import { panelIsVisible, togglePanel } from './panel.js';

/** @type {MutationObserver | null} */
let qrObserver = null;
let qrDebounce = null;
let barRetry = null;
let barRetryLeft = 40;

const FAB_SIZE = 36;

function qrHost() {
    const bar = document.querySelector('#send_form #qr--bar') || document.getElementById('qr--bar');
    if (!bar) return null;
    return bar.querySelector('.qr--buttons') || bar;
}

function makeLauncherButton(id, className, iconClass) {
    const btn = document.createElement('div');
    btn.id = id;
    btn.className = className;
    btn.tabIndex = 0;
    btn.setAttribute('role', 'button');
    btn.title = T('Chat metrics');
    btn.setAttribute('aria-label', T('Chat metrics'));
    const icon = document.createElement('i');
    icon.className = `fa-solid ${iconClass}`;
    icon.setAttribute('aria-hidden', 'true');
    btn.append(icon);
    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        togglePanel();
        syncLaunchers();
    });
    btn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); togglePanel(); syncLaunchers(); }
    });
    return btn;
}

function ensureBarButton() {
    const wantBar = settings.launcherMode === 'bar' || settings.launcherMode === 'both';
    const existing = document.getElementById(BAR_ID);
    if (!settings.enabled || !wantBar) {
        existing?.remove();
        clearTimeout(barRetry);
        barRetry = null;
        return;
    }
    const host = qrHost();
    if (!host) {
        // The bar is still being built — keep trying for a while in case mutations stay quiet.
        if (!barRetry && barRetryLeft > 0) {
            barRetryLeft--;
            barRetry = setTimeout(() => { barRetry = null; ensureBarButton(); }, 500);
        }
        return;
    }
    barRetryLeft = 40;
    const btn = existing || makeLauncherButton(BAR_ID, 'qr--button menu_button interactable cms-launcher', 'fa-chart-simple');
    if (btn.parentElement !== host) host.append(btn);
}

/**
 * ST builds the quick-reply bar several seconds after #send_form exists, and rebuilds it on
 * chat switches. Watching the whole body guarantees we catch it either way; the throttle keeps
 * streaming mutations from starving the retry.
 */
export function observeQrBar() {
    if (qrObserver) return;
    const attach = () => {
        if (qrObserver || !document.body) return;
        qrObserver = new MutationObserver(() => {
            if (qrDebounce) return;
            qrDebounce = setTimeout(() => { qrDebounce = null; ensureBarButton(); }, 150);
        });
        qrObserver.observe(document.body, { childList: true, subtree: true });
    };
    if (document.body) { attach(); return; }
    const c = ctx();
    if (c.eventSource && c.eventTypes?.APP_READY) {
        c.eventSource.once?.(c.eventTypes.APP_READY, attach);
    }
    document.addEventListener('DOMContentLoaded', attach, { once: true });
}

// ── Floating button ──

function readFabPosition() {
    try {
        const raw = localStorage.getItem(LS_FAB);
        const pos = raw ? JSON.parse(raw) : null;
        return pos && Number.isFinite(pos.left) && Number.isFinite(pos.top) ? pos : null;
    } catch { return null; }
}

function clampFab(left, top) {
    const maxLeft = Math.max(0, window.innerWidth - FAB_SIZE);
    const maxTop = Math.max(0, window.innerHeight - FAB_SIZE);
    return { left: Math.min(Math.max(0, left), maxLeft), top: Math.min(Math.max(0, top), maxTop) };
}

function placeFab(el, left, top) {
    const pos = clampFab(left, top);
    el.style.left = `${pos.left}px`;
    el.style.top = `${pos.top}px`;
    return pos;
}

function ensureFab() {
    const wantFab = settings.launcherMode === 'floating' || settings.launcherMode === 'both';
    const existing = document.getElementById(FAB_ID);
    if (!settings.enabled || !wantFab) {
        existing?.remove();
        return;
    }
    if (existing) return;
    const fab = makeLauncherButton(FAB_ID, 'cms-fab', 'fa-chart-simple');
    const saved = readFabPosition();
    const fallback = {
        left: window.innerWidth - FAB_SIZE - (window.innerWidth < 768 ? 16 : 20),
        top: window.innerHeight - FAB_SIZE - (window.innerWidth < 768 ? 120 : 84),
    };
    placeFab(fab, saved?.left ?? fallback.left, saved?.top ?? fallback.top);

    let dragging = false;
    let moved = false;
    let offsetX = 0;
    let offsetY = 0;

    fab.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const rect = fab.getBoundingClientRect();
        offsetX = e.clientX - rect.left;
        offsetY = e.clientY - rect.top;
        dragging = true;
        moved = false;
        try { fab.setPointerCapture(e.pointerId); } catch { /* pointer already released */ }
    });
    fab.addEventListener('pointermove', (e) => {
        if (!dragging || !fab.hasPointerCapture?.(e.pointerId)) return;
        const left = e.clientX - offsetX;
        const top = e.clientY - offsetY;
        if (!moved && Math.hypot(left - parseFloat(fab.style.left), top - parseFloat(fab.style.top)) > DRAG_THRESHOLD) {
            moved = true;
            fab.classList.add('cms-fab-dragging');
        }
        if (moved) { placeFab(fab, left, top); e.preventDefault(); }
    });
    fab.addEventListener('pointerup', (e) => {
        if (fab.hasPointerCapture?.(e.pointerId)) fab.releasePointerCapture(e.pointerId);
        dragging = false;
        fab.classList.remove('cms-fab-dragging');
        if (moved) {
            try {
                localStorage.setItem(LS_FAB, JSON.stringify({
                    left: parseFloat(fab.style.left),
                    top: parseFloat(fab.style.top),
                }));
            } catch { /* private mode — position just won't survive a restart */ }
        }
    });
    fab.addEventListener('pointercancel', () => {
        dragging = false;
        fab.classList.remove('cms-fab-dragging');
    });
    document.body.append(fab);
}

export function syncLaunchers() {
    ensureBarButton();
    ensureFab();
    const active = panelIsVisible();
    document.getElementById(BAR_ID)?.classList.toggle('cms-launcher-active', active);
    document.getElementById(FAB_ID)?.classList.toggle('cms-fab-active', active);
}

/** Keep the FAB inside the viewport after a resize, rotation or keyboard open. */
export function clampFabToViewport() {
    const fab = document.getElementById(FAB_ID);
    if (!fab) return;
    const left = parseFloat(fab.style.left);
    const top = parseFloat(fab.style.top);
    if (Number.isFinite(left) && Number.isFinite(top)) placeFab(fab, left, top);
}

/** Full teardown (extension disable): timers, observer and both buttons. */
export function shutdownLaunchers() {
    clearTimeout(qrDebounce);
    qrDebounce = null;
    clearTimeout(barRetry);
    barRetry = null;
    barRetryLeft = 40;
    qrObserver?.disconnect();
    qrObserver = null;
    document.getElementById(FAB_ID)?.remove();
    document.getElementById(BAR_ID)?.remove();
}
