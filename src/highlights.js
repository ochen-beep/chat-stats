// @ts-check
/**
 * Chat Metrics — highlighting via the CSS Custom Highlight API (::highlight).
 * No DOM mutation: ST's own re-renders, streaming and edit mode keep working,
 * and re-highlighting is a range rebuild rather than a full message reflow.
 */

import { settings, termsRegex, termsOf, hexToRgba, searchRegex, MAX_GROUPS } from './core.js';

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
    // name); only the color values are patched in place. Rewriting the sheet
    // would invalidate document-wide styles on every opacity/color change.
    if (!hlSheet) {
        hlSheet = new CSSStyleSheet();
        const base = [];
        for (let i = 0; i < MAX_GROUPS; i++) base.push(`::highlight(${HL_PREFIX}g${i}) { }`);
        base.push(`::highlight(${HL_PREFIX}search) { }`);
        hlSheet.replaceSync(base.join('\n'));
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, hlSheet];
    }
    const rules = hlSheet.cssRules;
    // style-only mutation keeps the recalc scoped to changed values.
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

/**
 * Match count per term for each group, for the panel's group rows. One Map per
 * group: term → count, holding only terms that matched. Each match goes to the
 * longest-fitting term so the counts add up to the painted highlights.
 * `parts` is the text as the highlighter scans it (one string per text node),
 * so a phrase split by inline formatting matches neither, and markup
 * characters never reach the count.
 */
export function countGroupHits(parts, groups) {
    const chunks = Array.isArray(parts) ? parts : [String(parts ?? '')];
    return groups.map((g) => {
        const terms = termsOf(g.terms);
        const tally = new Map();
        const regex = termsRegex(g.terms);
        if (!regex) return tally;
        for (const chunk of chunks) {
            for (const m of chunk.matchAll(regex)) {
                const term = terms.find((t) => t.toLowerCase() === m[0].toLowerCase()) ?? m[0];
                tally.set(term, (tally.get(term) || 0) + 1);
            }
        }
        return tally;
    });
}

/** Text of a message body as the highlighter scans it: one string per text
 *  node, in document order, minus script/style/our own skip zones. */
export function textParts(root) {
    return textNodes(root).map((node) => node.nodeValue || '');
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
    const search = settings.highlight.search ? searchRegex(settings.search) : null;
    if (search) jobs.push([`${HL_PREFIX}search`, search]);

    for (const [name, regex] of jobs) {
        const built = buildHighlight(nodes, regex);
        if (!built) continue;
        CSS.highlights.set(name, built.highlight);
        hlNames.add(name);
        if (name === `${HL_PREFIX}search`) searchRanges = built.ranges;
    }
}

/** Full teardown: drop ranges and the adopted sheet (extension disable). */
export function clearHighlightStyles() {
    clearHighlights();
    if (hlSheet) {
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== hlSheet);
        hlSheet = null;
    }
}
