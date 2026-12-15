// @ts-check
/**
 * Chat Metrics — highlighting via the CSS Custom Highlight API (::highlight).
 * No DOM mutation: ST's own re-renders, streaming and edit mode keep working,
 * and re-highlighting is a range rebuild rather than a full message reflow.
 */

import { ctx, settings, lastCharIndex, messageEl, termsRegex, hexToRgba, MAX_GROUPS } from './core.js';

/** Set by refresh.js at init: returns the message index the panel tracks. */
let trackedIndexFn = null;
export function setTrackedIndexProvider(fn) { trackedIndexFn = typeof fn === 'function' ? fn : null; }

const HL_PREFIX = 'cms-';
const SEARCH_COLOR = '#ffd54f';
const MAX_RANGES = 800;

/** @type {Set<string>} highlight names this extension registered */
const hlNames = new Set();
/** @type {CSSStyleSheet | null} adopted sheet holding the ::highlight rules */
let hlSheet = null;
/** @type {Range[]} search-term ranges of the last highlighted message, in
 *  document order — the Enter-navigation cursor walks this list. */
let searchRanges = [];

/** Search-term ranges of the currently highlighted message. */
export const getSearchRanges = () => searchRanges;

const supportsHighlights = () => Boolean(globalThis.CSS?.highlights) && typeof globalThis.Highlight === 'function';

export function clearHighlights() {
    if (!supportsHighlights()) return;
    for (const name of hlNames) CSS.highlights.delete(name);
    hlNames.clear();
    searchRanges = [];
}

export function rebuildHighlightStyles() {
    // One rule per group is reserved up front (index-stable group → highlight
    // name) and only the two color values are patched per change. The
    // Glosses extension stays smooth with the same kind of drag because it
    // never rewrites a <style> either — it flips CSS variables on :root.
    // Rewriting textContent (or replaceSync) invalidates document-wide
    // styles (~16 ms recalc on a loaded ST DOM) per drag tick.
    if (!hlSheet) {
        hlSheet = new CSSStyleSheet();
        const base = [];
        for (let i = 0; i < MAX_GROUPS; i++) base.push(`::highlight(${HL_PREFIX}g${i}) { }`);
        base.push(`::highlight(${HL_PREFIX}search) { }`);
        hlSheet.replaceSync(base.join('\n'));
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, hlSheet];
    }
    const rules = hlSheet.cssRules;
    // Patch rule styles in place: style-only mutation keeps the sheet object
    // and rule list identical, so the recalc is scoped to changed values.
    settings.groups.forEach((g, i) => {
        rules[i].style.backgroundColor = hexToRgba(g.color, settings.highlight.opacity);
    });
    for (let i = settings.groups.length; i < MAX_GROUPS; i++) {
        if (rules[i].style.backgroundColor) rules[i].style.backgroundColor = '';
    }
    rules[MAX_GROUPS].style.backgroundColor = hexToRgba(SEARCH_COLOR, settings.highlight.opacity);
}

/** Text nodes of a message body, minus script/style/our own skip zones. */
function textNodes(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            const parent = node.parentElement;
            if (!parent || parent.closest('script, style, .cms-skip')) return NodeFilter.FILTER_REJECT;
            return node.nodeValue && node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
        },
    });
    const nodes = [];
    let node;
    while ((node = walker.nextNode())) nodes.push(node);
    return nodes;
}

/** Build one Highlight object for a regex over the given text nodes. */
function buildHighlight(nodes, regex) {
    const ranges = [];
    for (const node of nodes) {
        const text = node.nodeValue || '';
        regex.lastIndex = 0;
        let match;
        while ((match = regex.exec(text)) !== null) {
            if (!match[0]) { regex.lastIndex++; continue; }
            const range = new Range();
            range.setStart(node, match.index);
            range.setEnd(node, match.index + match[0].length);
            ranges.push(range);
            if (ranges.length >= MAX_RANGES) {
                return ranges.length ? { highlight: new Highlight(...ranges), ranges } : null;
            }
        }
    }
    return ranges.length ? { highlight: new Highlight(...ranges), ranges } : null;
}

export function applyHighlights(mesEl) {
    clearHighlights();
    if (!mesEl || !settings.highlight.enabled || !supportsHighlights()) return;

    const nodes = textNodes(mesEl);
    if (!nodes.length) return;

    /** @type {Array<[string, RegExp]>} */
    const jobs = [];
    settings.groups.forEach((g, i) => {
        if (!g.enabled) return;
        const regex = termsRegex(g.terms);
        if (regex) jobs.push([`${HL_PREFIX}g${i}`, regex]);
    });
    if (settings.highlight.search && settings.search.trim()) {
        const regex = termsRegex(settings.search);
        if (regex) jobs.push([`${HL_PREFIX}search`, regex]);
    }

    for (const [name, regex] of jobs) {
        const built = buildHighlight(nodes, regex);
        if (!built) continue;
        CSS.highlights.set(name, built.highlight);
        hlNames.add(name);
        if (name === `${HL_PREFIX}search`) searchRanges = built.ranges;
    }
}

/**
 * Search-as-you-type highlights the message the panel currently tracks, not
 * always the last character one (stepping back keeps the marks useful).
 */
export function refreshMessageHighlights() {
    const body = trackedMessageBody();
    applyHighlights(body);
}

/** .mes_text of the message the panel follows: pinned → tracked → last char. */
export function trackedMessageBody() {
    const chat = Array.isArray(ctx().chat) ? ctx().chat : [];
    if (!chat.length) return null;
    let index = lastCharIndex(chat);
    const provided = trackedIndexFn?.(chat);
    if (Number.isSafeInteger(provided) && provided >= 0 && provided < chat.length) index = provided;
    if (index < 0) return null;
    return messageEl(index)?.querySelector('.mes_text') || null;
}

/** Full teardown: drop ranges and the adopted sheet (extension disable). */
export function clearHighlightStyles() {
    clearHighlights();
    if (hlSheet) {
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== hlSheet);
        hlSheet = null;
    }
}
