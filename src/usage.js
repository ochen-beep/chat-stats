// @ts-check
/**
 * Chat Metrics — real token usage from API responses (sniffed fetch), replacing
 * ST's local tokenizer estimate in the Tokens row, plus generation speed (tok/s).
 *
 * ST never reads the `usage` block the backend returns with each response; for
 * OpenAI-compatible streams the usage chunk only arrives when the request asks
 * for it (stream_options.include_usage), which ST never sends either. This
 * module patches window.fetch to observe responses to ST's generate endpoints,
 * extracts Gemini (usageMetadata) / OpenAI (usage) / Claude (message_*) usage
 * numbers, and injects include_usage for the configured custom sources via the
 * CHAT_COMPLETION_SETTINGS_READY event. No core files are modified.
 */

import {
    ctx, settings, saveSettings,
} from './core.js';

const GENERATE_PATTERNS = [
    '/api/backends/chat-completions/generate',
    '/api/backends/textgenerationwebui/generate',
];

/** Default sources for the include_usage injection: OpenAI-compatible backends
 *  omit the usage chunk unless asked, native Google/Claude always report it. */
const DEFAULT_USAGE_SOURCES = ['custom'];

const num = (v) => (typeof v === 'number' && Number.isFinite(v)) ? v : null;

/** @type {{prompt: number|null, cached: number|null, content: number|null, thoughts: number|null, total: number|null}} */
let lastUsage = null;
/** Speed metrics of the last completed request: output tokens per second. */
let lastSpeed = null;
/** True while a tracked generation runs; guards panel placeholders. */
let capturing = false;

export function usageCapturing() { return capturing; }

/** Usage numbers for the tracked message, or null when nothing captured. */
export function getLastUsage() { return lastUsage; }

/** tok/s label of the last generation, or null. */
export function getLastSpeed() { return lastSpeed; }

// ── Usage extraction ─────────────────────────────────────────────────────────

/** Usage numbers from one streamed chunk / response body, or null.
 *  Thoughts derive from the total when the backend omits the breakdown:
 *  unknown stays null (not 0) so the UI can say "n/a". */
function extractUsage(chunk) {
    const gm = chunk?.usageMetadata;
    if (gm && typeof gm === 'object') {
        const prompt = num(gm.promptTokenCount);
        const content = num(gm.candidatesTokenCount);
        const total = num(gm.totalTokenCount);
        let thoughts = num(gm.thoughtsTokenCount);
        if (thoughts === null && total !== null && prompt !== null && content !== null) {
            const derived = total - prompt - content;
            if (derived > 0) thoughts = derived;
        }
        return { prompt, cached: num(gm.cachedContentTokenCount), content, thoughts, total };
    }
    const oa = chunk?.usage;
    if (oa && typeof oa === 'object' && (num(oa.prompt_tokens) !== null || num(oa.completion_tokens) !== null)) {
        const reasoning = num(oa.completion_tokens_details?.reasoning_tokens);
        const completion = num(oa.completion_tokens);
        return {
            prompt: num(oa.prompt_tokens),
            cached: num(oa.prompt_tokens_details?.cached_tokens),
            content: completion === null ? null : completion - (reasoning ?? 0),
            thoughts: reasoning,
            total: num(oa.total_tokens),
        };
    }
    // Claude: input in message_start, output in message_delta.
    if (chunk?.type === 'message_start' && chunk?.message?.usage) {
        return { prompt: num(chunk.message.usage.input_tokens), cached: null, content: null, thoughts: null, total: null };
    }
    if (chunk?.type === 'message_delta' && chunk?.usage) {
        return { prompt: null, cached: null, content: num(chunk.usage.output_tokens), thoughts: null, total: null };
    }
    return null;
}

/** Non-null fields overwrite; Claude streams need the accumulation. */
function mergeUsage(prev, next) {
    if (!next) return prev;
    const out = { ...prev };
    for (const k of ['prompt', 'cached', 'content', 'thoughts', 'total']) {
        if (next[k] !== null && next[k] !== undefined) out[k] = next[k];
    }
    return out;
}

const emptyUsage = () => ({ prompt: null, cached: null, content: null, thoughts: null, total: null });

// ── fetch sniffing ───────────────────────────────────────────────────────────

function matchesGenerate(url) {
    return GENERATE_PATTERNS.some(p => url.includes(p));
}

/** @type {((this: Window, ...args: any[]) => Promise<Response>) | null} */
const nativeFetch = window.fetch;

/** Observe every streamed chunk before handing it to the original consumer. */
function wrapResponse(response, startedAt) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let lastChunkAt = null;
    let usage = emptyUsage();
    let seen = false;

    const feed = (text) => {
        lastChunkAt = performance.now();
        buffer += text;
        let boundary;
        // SSE events are separated by a blank line; keep the tail in the buffer.
        while ((boundary = buffer.search(/\r?\n\r?\n/)) !== -1) {
            const raw = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary).replace(/^\r?\n\r?\n/, '');
            for (const line of raw.split(/\r?\n/)) {
                if (!line.startsWith('data:')) continue;
                const payload = line.slice(5).trim();
                if (!payload || payload === '[DONE]') continue;
                try {
                    const partial = extractUsage(JSON.parse(payload));
                    if (partial) { usage = mergeUsage(usage, partial); seen = true; }
                } catch { /* non-JSON line — ignore */ }
            }
        }
    };

    const finalize = () => {
        // Flush the tail: non-SSE JSON bodies, missing trailing newline.
        const rest = buffer.trim();
        buffer = '';
        if (rest) {
            try {
                const partial = extractUsage(JSON.parse(rest.startsWith('data:') ? rest.slice(5).trim() : rest));
                if (partial) { usage = mergeUsage(usage, partial); seen = true; }
            } catch { /* ignore */ }
        }
        capturing = false;
        if (seen) {
            lastUsage = usage;
            const seconds = lastChunkAt !== null ? (lastChunkAt - startedAt) / 1000 : null;
            const out = (usage.content ?? 0) + (usage.thoughts ?? 0);
            lastSpeed = seconds && out > 0 ? { tps: out / seconds, seconds, tokens: out } : null;
        }
    };

    const inspected = new ReadableStream({
        async pull(controller) {
            try {
                const { done, value } = await reader.read();
                if (done) { finalize(); controller.close(); return; }
                feed(decoder.decode(value, { stream: true }));
                controller.enqueue(value);
            } catch (e) {
                finalize();
                controller.error(e);
            }
        },
        cancel(reason) { finalize(); return reader.cancel(reason); },
    });

    return new Response(inspected, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
    });
}

async function patchedFetch(input, init) {
    const response = await nativeFetch.call(this, input, init);
    try {
        if (!settings.usage.enabled || !response.ok || !response.body) return response;
        const url = typeof input === 'string' ? input : (input?.url ?? String(input));
        if (!matchesGenerate(url)) return response;
        capturing = true;
        return wrapResponse(response, performance.now());
    } catch { return response; }
}

export function installFetchSniffer() {
    // Other extensions patch window.fetch too, and some (ST-Copilot) save the
    // current fetch and restore it verbatim after a generation — silently
    // dropping any wrapper installed after theirs. Re-install on top when our
    // wrapper vanished: cheap idempotence, the tag marks our own wrapper.
    if (window.fetch === patchedFetch) return;
    patchedFetch.__cmsOriginal = window.fetch;
    window.fetch = patchedFetch;
}

/** New generation started: captured numbers no longer describe the tracked message. */
export function markCaptureStarted() {
    capturing = true;
    lastUsage = null;
    lastSpeed = null;
}

// ── include_usage injection ──────────────────────────────────────────────────

/** OpenAI-compatible streams omit the usage chunk unless stream_options
 *  .include_usage is requested and ST never sends it. The server merges
 *  custom_include_body into the request, so inject the option there for the
 *  sources the user listed (custom by default). */
export function onCompletionSettingsReady(generateData) {
    if (!settings.usage.enabled || !settings.usage.includeUsage) return;
    if (generateData?.stream !== true) return;
    const source = String(generateData?.chat_completion_source ?? '').toLowerCase();
    const allowed = Array.isArray(settings.usage.sources) && settings.usage.sources.length
        ? settings.usage.sources.map(s => String(s).trim().toLowerCase()).filter(Boolean)
        : DEFAULT_USAGE_SOURCES;
    if (!allowed.includes(source)) return;
    const existing = typeof generateData.custom_include_body === 'string' ? generateData.custom_include_body.trim() : '';
    if (/stream_options\s*:/.test(existing)) return; // the user already configured it
    const injection = 'stream_options:\n  include_usage: true';
    generateData.custom_include_body = existing ? `${existing}\n${injection}` : injection;
}

// ── Panel helpers ────────────────────────────────────────────────────────────

/** Value for the tok/s row: "12.3 t/s" or null when unknown. */
export function speedLabel() {
    if (!lastSpeed) return null;
    return `${lastSpeed.tps.toFixed(1)} t/s`;
}

/** True when the usage capture is available for the given message: usage is
 *  tied to whatever generated last, so it only decorates a char message and
 *  only while no newer generation is in flight. Exported for refresh.js. */
export function usageAppliesTo(chat, index) {
    if (!lastUsage || capturing) return false;
    const msg = chat[index];
    return Boolean(msg) && !msg.is_user && !msg.is_system;
}

export function resetCapture() {
    lastUsage = null;
    lastSpeed = null;
    capturing = false;
}

/** Persisted state lives under settings.usage; keep saveSettings import used. */
export function commitUsageSettings() { saveSettings(); }
