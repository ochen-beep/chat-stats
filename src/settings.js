// @ts-check
/**
 * Chat Metrics — the extension settings drawer: template mounting, control
 * bindings and the word-group editor.
 */

import {
    SETTINGS_ID, DEFAULTS, MAX_GROUPS, HEX_COLOR,
    ctx, T, settings, saveSettings, clampNum,
} from './core.js';
import { rebuildHighlightStyles, clearHighlights } from './highlights.js';
import { syncPanelChrome } from './panel.js';
import { syncLaunchers } from './launchers.js';
import { scheduleRefresh } from './refresh.js';

/** @type {AbortController | null} */
let settingsAbort = null;

/** Marker color presets. Picking a color is a click, not a drag — keeps the
 *  settings UI free of any live-drag cost. */
const SWATCH_COLORS = [
    '#ffb300', '#ff7043', '#e53935', '#d81b60', '#8e24aa',
    '#5e35b1', '#3949ab', '#1e88e5', '#00acc1', '#1d525d',
    '#43a047', '#7cb342', '#c0ca33', '#ff8f00', '#6d4c41',
    '#546e7a', '#78909c', '#90a4ae',
];

/**
 * Extension folder relative to scripts/extensions/, derived from this module's
 * own URL (…/chat-stats/src/settings.js → third-party/chat-stats).
 */
function modulePath() {
    const path = decodeURIComponent(new URL(import.meta.url).pathname);
    return path.substring(1)
        .replace(/\/src\/[a-z-]+\.js$/, '')
        .replace(/^scripts\/extensions\//, '');
}

function renderGroupList() {
    const list = document.getElementById('cms_groups');
    if (!list) return;
    list.textContent = '';

    if (!settings.groups.length) {
        const empty = document.createElement('div');
        empty.className = 'cms-empty';
        empty.textContent = T('No word groups yet. Add one to start highlighting.');
        list.append(empty);
        return;
    }

    settings.groups.forEach((group, index) => {
        const row = document.createElement('div');
        row.className = 'cms-group';

        const toggle = document.createElement('input');
        toggle.type = 'checkbox';
        toggle.checked = group.enabled;
        toggle.title = T('Enable group');
        toggle.addEventListener('change', () => { group.enabled = toggle.checked; commitSettings(); });

        // Marker color: preset swatch row + free hex field. The native color
        // dialog is deliberately avoided: its drag fires an 'input' per
        // pointermove, and each one costs ~6-8 ms of event delivery through
        // ST's crowded DOM — enough to make the dialog itself stutter.
        // Clicking a swatch or committing a hex string is one-shot work.
        const color = document.createElement('input');
        color.type = 'text';
        color.className = 'text_pole cms-group-color';
        color.value = group.color;
        color.title = T('Marker color (hex, e.g. #ffb300)');
        color.placeholder = '#RRGGBB';
        color.maxLength = 7;
        color.spellcheck = false;
        color.addEventListener('change', () => {
            const v = color.value.trim();
            if (HEX_COLOR.test(v)) {
                group.color = v.toLowerCase();
                renderSwatches();
            } else {
                color.value = group.color;
            }
            commitSettings();
        });
        const swatches = document.createElement('div');
        swatches.className = 'cms-swatches';
        const renderSwatches = () => {
            swatches.textContent = '';
            for (const c of SWATCH_COLORS) {
                const sw = document.createElement('div');
                sw.className = 'cms-swatch';
                sw.style.backgroundColor = c;
                sw.title = c;
                if (c === group.color) sw.classList.add('cms-swatch-active');
                sw.addEventListener('click', () => {
                    group.color = c;
                    color.value = c;
                    renderSwatches();
                    commitSettings();
                });
                swatches.append(sw);
            }
        };
        renderSwatches();

        const name = document.createElement('input');
        name.type = 'text';
        name.className = 'text_pole cms-group-name';
        name.value = group.name;
        name.placeholder = T('Group name');
        name.maxLength = 40;
        name.addEventListener('change', () => { group.name = name.value.slice(0, 40); commitSettings(); });

        const terms = document.createElement('input');
        terms.type = 'text';
        terms.className = 'text_pole cms-group-terms';
        terms.value = group.terms;
        terms.placeholder = T('Words, comma separated');
        terms.maxLength = 400;
        terms.addEventListener('change', () => {
            group.terms = terms.value.slice(0, 400);
            if (!group.terms.trim()) {
                settings.groups.splice(index, 1);
                renderGroupList();
            }
            commitSettings();
        });

        const remove = document.createElement('div');
        remove.className = 'cms-group-remove fa-solid fa-trash-can';
        remove.setAttribute('role', 'button');
        remove.tabIndex = 0;
        remove.title = T('Delete group');
        const drop = () => { settings.groups.splice(index, 1); commitSettings(); renderGroupList(); };
        remove.addEventListener('click', drop);
        remove.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); drop(); }
        });

        row.append(toggle, swatches, color, name, terms, remove);
        list.append(row);
    });
}

function commitSettings() {
    saveSettings();
    rebuildHighlightStyles();
    syncPanelChrome();
    syncLaunchers();
    scheduleRefresh();
}

function bindSettings() {
    const root = document.getElementById(SETTINGS_ID);
    if (!root) return;
    settingsAbort?.abort();
    settingsAbort = new AbortController();
    const { signal } = settingsAbort;

    const bindCheckbox = (id, get, set) => {
        const el = root.querySelector(`#${id}`);
        if (!el) return;
        el.checked = Boolean(get());
        el.addEventListener('change', () => { set(el.checked); commitSettings(); }, { signal });
    };

    bindCheckbox('cms_enabled', () => settings.enabled, (v) => {
        settings.enabled = v;
        if (!v) clearHighlights();
    });
    bindCheckbox('cms_hl_enabled', () => settings.highlight.enabled, (v) => { settings.highlight.enabled = v; });
    bindCheckbox('cms_hl_search', () => settings.highlight.search, (v) => { settings.highlight.search = v; });
    bindCheckbox('cms_show_avatars', () => settings.panel.avatars, (v) => { settings.panel.avatars = v; });
    bindCheckbox('cms_show_words', () => settings.panel.words, (v) => { settings.panel.words = v; });
    bindCheckbox('cms_show_letters', () => settings.panel.letters, (v) => { settings.panel.letters = v; });
    bindCheckbox('cms_show_tokens', () => settings.panel.tokens, (v) => { settings.panel.tokens = v; });
    bindCheckbox('cms_show_message', () => settings.panel.message, (v) => { settings.panel.message = v; });
    bindCheckbox('cms_show_swipe', () => settings.panel.swipe, (v) => { settings.panel.swipe = v; });
    bindCheckbox('cms_show_gentime', () => settings.panel.genTime, (v) => { settings.panel.genTime = v; });
    bindCheckbox('cms_show_timestamp', () => settings.panel.timestamp, (v) => { settings.panel.timestamp = v; });
    bindCheckbox('cms_show_speed', () => settings.panel.speed, (v) => { settings.panel.speed = v; });
    bindCheckbox('cms_show_search', () => settings.panel.search, (v) => { settings.panel.search = v; });
    bindCheckbox('cms_usage_enabled', () => settings.usage.enabled, (v) => { settings.usage.enabled = v; });
    bindCheckbox('cms_usage_inject', () => settings.usage.includeUsage, (v) => { settings.usage.includeUsage = v; });

    const usageSources = /** @type {HTMLInputElement | null} */ (root.querySelector('#cms_usage_sources'));
    if (usageSources) {
        usageSources.value = settings.usage.sources.join(', ');
        usageSources.spellcheck = false;
        usageSources.addEventListener('change', () => {
            settings.usage.sources = usageSources.value.split(',')
                .map(s => s.trim().toLowerCase())
                .filter(Boolean)
                .slice(0, 20);
            usageSources.value = settings.usage.sources.join(', ');
            commitSettings();
        }, { signal });
    }
    bindCheckbox('cms_show_search', () => settings.panel.search, (v) => { settings.panel.search = v; });

    const track = /** @type {HTMLSelectElement | null} */ (root.querySelector('#cms_track'));
    if (track) {
        track.value = settings.track;
        track.addEventListener('change', () => {
            settings.track = ['last', 'screen'].includes(track.value) ? track.value : DEFAULTS.track;
            commitSettings();
        }, { signal });
    }

    const mode = /** @type {HTMLSelectElement | null} */ (root.querySelector('#cms_launcher_mode'));
    if (mode) {
        mode.value = settings.launcherMode;
        mode.addEventListener('change', () => {
            settings.launcherMode = ['bar', 'floating', 'both'].includes(mode.value) ? mode.value : DEFAULTS.launcherMode;
            commitSettings();
        }, { signal });
    }

    const opacity = /** @type {HTMLInputElement | null} */ (root.querySelector('#cms_hl_opacity'));
    if (opacity) {
        opacity.value = String(settings.highlight.opacity);
        // Opacity is the only remaining live-drag control; rAF-throttle it so
        // the slider can't cost more than one CSS patch per frame.
        let opacityRaf = 0;
        opacity.addEventListener('input', () => {
            settings.highlight.opacity = clampNum(opacity.value, 0.1, 1, DEFAULTS.highlight.opacity);
            if (opacityRaf) return;
            opacityRaf = requestAnimationFrame(() => {
                opacityRaf = 0;
                saveSettings();
                rebuildHighlightStyles();
            });
        }, { signal });
        opacity.addEventListener('change', () => {
            if (opacityRaf) { cancelAnimationFrame(opacityRaf); opacityRaf = 0; }
            commitSettings();
        }, { signal });
    }

    root.querySelector('#cms_add_group')?.addEventListener('click', () => {
        if (settings.groups.length >= MAX_GROUPS) return;
        settings.groups.push({
            id: `g${Date.now()}`,
            name: '',
            terms: '',
            color: '#ffb300',
            enabled: true,
        });
        saveSettings();
        renderGroupList();
    }, { signal });

    renderGroupList();
}

export async function mountSettings() {
    if (document.getElementById(SETTINGS_ID)) return;
    const c = ctx();
    if (typeof c.renderExtensionTemplateAsync !== 'function') return;
    try {
        const inner = await c.renderExtensionTemplateAsync(modulePath(), 'settings');
        const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
        if (!host) return;
        const container = document.createElement('div');
        container.id = SETTINGS_ID;
        container.className = 'extension_block';
        container.innerHTML = `<div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>${T('Chat Metrics')}</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">${inner}</div>
        </div>`;
        host.append(container);
        bindSettings();
    } catch (e) {
        console.warn('[Chat Metrics] settings template failed to load', e);
    }
}

export function unmountSettings() {
    settingsAbort?.abort();
    settingsAbort = null;
    document.getElementById(SETTINGS_ID)?.remove();
}
