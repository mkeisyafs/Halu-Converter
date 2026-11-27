import {
    parseCharacterCHARX,
    parseCharacterCharXForRag,
    parseCharacterJSONObject,
    parseCharacterJsonObjectForRag,
} from './charxParser';
import type { CharacterData, RagCardPayload } from './types';

export type RisuRealmFormat = 'charx-v3' | 'json-v3';

export interface ParsedRisuTarget {
    id: string;
    sourceInput: string;
}

const BARE_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const URL_ID_PATTERN = /^[A-Za-z0-9_-]{4,128}$/;

function extractRisuId(token: string): string | null {
    const trimmed = token.trim();
    if (!trimmed) return null;

    if (BARE_ID_PATTERN.test(trimmed)) {
        return trimmed;
    }

    const withProtocol = /^https?:\/\//i.test(trimmed)
        ? trimmed
        : trimmed.startsWith('realm.risuai.net/')
          ? `https://${trimmed}`
          : null;

    if (withProtocol) {
        try {
            const parsed = new URL(withProtocol);
            if (!parsed.hostname.toLowerCase().endsWith('risuai.net')) {
                return null;
            }
            const charMatch = /^\/character\/([^/?#]+)/i.exec(parsed.pathname);
            if (charMatch?.[1] && URL_ID_PATTERN.test(charMatch[1])) {
                return charMatch[1];
            }
            const dlMatch = /^\/api\/v1\/download\/[^/]+\/([^/?#]+)/i.exec(parsed.pathname);
            if (dlMatch?.[1] && URL_ID_PATTERN.test(dlMatch[1])) {
                return dlMatch[1];
            }
        } catch {
            return null;
        }
    }

    return null;
}

export function parseRisuRealmInputs(rawText: string): {
    targets: ParsedRisuTarget[];
    invalid: string[];
} {
    const tokens = rawText
        .split(/[\r\n,\s]+/)
        .map((part) => part.trim())
        .filter(Boolean);

    const targets: ParsedRisuTarget[] = [];
    const invalid: string[] = [];
    const seen = new Set<string>();

    for (const token of tokens) {
        const id = extractRisuId(token);
        if (!id) {
            invalid.push(token);
            continue;
        }
        if (seen.has(id)) continue;
        seen.add(id);
        targets.push({ id, sourceInput: token });
    }

    return { targets, invalid };
}

class TerminalFetchError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'TerminalFetchError';
    }
}

export async function fetchRisuRealmCardForRag(
    id: string,
    options: { format: RisuRealmFormat; signal?: AbortSignal }
): Promise<{ payload: RagCardPayload; filename: string; usedFormat: string }> {
    const formatsToTry: string[] =
        options.format === 'charx-v3'
            ? ['charx-v3', 'json-v3', 'json-v2']
            : ['json-v3', 'json-v2'];

    let lastError = `Failed to download card ${id} from RisuRealm.`;

    for (const fmt of formatsToTry) {
        if (options.signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError');
        }

        const url = `https://realm.risuai.net/api/v1/download/${fmt}/${encodeURIComponent(id)}?cors=true`;

        try {
            const response = await fetch(url, { signal: options.signal });

            if (response.status === 429) {
                throw new TerminalFetchError(
                    'Rate limited by RisuRealm (HTTP 429). Increase delay or retry later.'
                );
            }

            if (response.status === 401 || response.status === 403) {
                throw new TerminalFetchError(
                    `Card is private, restricted, or requires authentication (HTTP ${response.status}).`
                );
            }

            if (!response.ok) {
                lastError = `HTTP ${response.status} from ${fmt}`;
                continue;
            }

            if (fmt === 'charx-v3') {
                const contentType = response.headers.get('content-type')?.toLowerCase() || '';
                if (contentType.includes('application/json')) {
                    const text = await response.text();
                    const parsed: unknown = JSON.parse(text);
                    const payload = parseCharacterJsonObjectForRag(parsed);
                    if (payload) {
                        return { payload, filename: `${id}.json`, usedFormat: 'json' };
                    }
                    lastError = 'Invalid JSON returned by charx-v3 endpoint';
                    continue;
                }

                const blob = await response.blob();
                const payload = await parseCharacterCharXForRag(blob);
                if (payload) {
                    return { payload, filename: `${id}.charx`, usedFormat: 'charx-v3' };
                }
                lastError = 'Could not read character data from charx-v3 archive';
                continue;
            }

            const text = await response.text();
            let parsedJson: unknown;
            try {
                parsedJson = JSON.parse(text);
            } catch {
                lastError = `Invalid JSON response from ${fmt}`;
                continue;
            }

            const payload = parseCharacterJsonObjectForRag(parsedJson);
            if (payload) {
                return { payload, filename: `${id}.json`, usedFormat: fmt };
            }
            lastError = `Unsupported card format from ${fmt}`;
        } catch (error) {
            if (error instanceof DOMException && error.name === 'AbortError') {
                throw error;
            }
            if (error instanceof TerminalFetchError) {
                throw new Error(error.message);
            }
            lastError = error instanceof Error ? error.message : 'Network error';
        }
    }

    throw new Error(lastError);
}

export async function fetchRisuRealmCharacter(
    id: string,
    options: { format?: RisuRealmFormat; signal?: AbortSignal } = {}
): Promise<{ character: CharacterData; filename: string; usedFormat: string }> {
    const preferred = options.format ?? 'charx-v3';
    const formatsToTry: string[] =
        preferred === 'charx-v3' ? ['charx-v3', 'json-v3', 'json-v2'] : ['json-v3', 'json-v2'];

    let lastError = `Gagal mengunduh karakter ${id} dari RisuRealm.`;

    for (const fmt of formatsToTry) {
        if (options.signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError');
        }

        const url = `https://realm.risuai.net/api/v1/download/${fmt}/${encodeURIComponent(id)}?cors=true`;

        try {
            const response = await fetch(url, { signal: options.signal });

            if (response.status === 429) {
                throw new TerminalFetchError('Terkena batas rate-limit RisuRealm (HTTP 429). Coba lagi beberapa saat.');
            }
            if (response.status === 401 || response.status === 403) {
                throw new TerminalFetchError(`Karakter bersifat privat atau dibatasi (HTTP ${response.status}).`);
            }
            if (!response.ok) {
                lastError = `HTTP ${response.status} dari endpoint ${fmt}`;
                continue;
            }

            if (fmt === 'charx-v3') {
                const contentType = response.headers.get('content-type')?.toLowerCase() || '';
                if (contentType.includes('application/json')) {
                    const text = await response.text();
                    const parsedJson: unknown = JSON.parse(text);
                    const character = parseCharacterJSONObject(parsedJson);
                    if (character) {
                        return { character, filename: `${id}.json`, usedFormat: 'json' };
                    }
                    lastError = 'JSON dari endpoint charx-v3 tidak valid.';
                    continue;
                }

                const blob = await response.blob();
                const character = await parseCharacterCHARX(blob);
                if (character) {
                    return { character, filename: `${id}.charx`, usedFormat: 'charx-v3' };
                }
                lastError = 'Gagal mengekstrak data karakter dari arsip charx-v3.';
                continue;
            }

            const text = await response.text();
            let parsedJson: unknown;
            try {
                parsedJson = JSON.parse(text);
            } catch {
                lastError = `Respons JSON dari ${fmt} rusak.`;
                continue;
            }

            const character = parseCharacterJSONObject(parsedJson);
            if (character) {
                return { character, filename: `${id}.json`, usedFormat: fmt };
            }
            lastError = `Format kartu dari ${fmt} tidak dikenali.`;
        } catch (error) {
            if (error instanceof DOMException && error.name === 'AbortError') {
                throw error;
            }
            if (error instanceof TerminalFetchError) {
                throw new Error(error.message);
            }
            lastError = error instanceof Error ? error.message : 'Kesalahan jaringan saat menghubungi RisuRealm.';
        }
    }

    throw new Error(lastError);
}
