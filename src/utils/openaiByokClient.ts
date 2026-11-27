export interface ByokConfig {
    baseUrl: string;
    apiKey: string;
    model: string;
    temperature: number;
}

export interface ChatMessageInput {
    role: 'system' | 'user' | 'assistant';
    content: string;
}

export interface ChatCompletionOptions {
    config: ByokConfig;
    messages: ChatMessageInput[];
    jsonMode?: boolean;
    maxTokens?: number;
    signal?: AbortSignal;
}

export interface FetchedModelItem {
    id: string;
    ownedBy?: string;
}

const STORAGE_KEY = 'halu_converter_byok_v1';

export const BYOK_PRESETS: Array<{ label: string; baseUrl: string; placeholderModel: string }> = [
    {
        label: 'OpenRouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        placeholderModel: 'openai/gpt-4o-mini',
    },
    {
        label: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        placeholderModel: 'gpt-4o-mini',
    },
    {
        label: 'Google Gemini (OpenAI Endpoint)',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        placeholderModel: 'gemini-2.5-flash',
    },
    {
        label: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com/v1',
        placeholderModel: 'deepseek-chat',
    },
    {
        label: 'Groq',
        baseUrl: 'https://api.groq.com/openai/v1',
        placeholderModel: 'llama-3.3-70b-versatile',
    },
    {
        label: 'Local (Ollama / LM Studio)',
        baseUrl: 'http://localhost:11434/v1',
        placeholderModel: 'qwen2.5:14b',
    },
];

export const DEFAULT_BYOK_CONFIG: ByokConfig = {
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKey: '',
    model: 'openai/gpt-4o-mini',
    temperature: 0.2,
};

export function loadByokConfig(): ByokConfig {
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (!raw) return { ...DEFAULT_BYOK_CONFIG };
        const parsed = JSON.parse(raw) as Partial<ByokConfig>;
        return {
            baseUrl: typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim()
                ? parsed.baseUrl.trim()
                : DEFAULT_BYOK_CONFIG.baseUrl,
            apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
            model: typeof parsed.model === 'string' && parsed.model.trim()
                ? parsed.model.trim()
                : DEFAULT_BYOK_CONFIG.model,
            temperature:
                typeof parsed.temperature === 'number' && Number.isFinite(parsed.temperature)
                    ? Math.max(0, Math.min(1.5, parsed.temperature))
                    : DEFAULT_BYOK_CONFIG.temperature,
        };
    } catch {
        return { ...DEFAULT_BYOK_CONFIG };
    }
}

export function saveByokConfig(config: ByokConfig): void {
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    } catch {
        return;
    }
}

export function clearByokConfig(): ByokConfig {
    try {
        window.localStorage.removeItem(STORAGE_KEY);
    } catch {
        // Storage may throw in restricted browsing contexts.
    }
    return { ...DEFAULT_BYOK_CONFIG };
}

function normalizeEndpointBase(baseUrl: string): string {
    return baseUrl.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
}

function buildAuthHeaders(apiKey: string): Record<string, string> {
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
    };
    const trimmedKey = apiKey.trim();
    if (trimmedKey) {
        headers['Authorization'] = `Bearer ${trimmedKey}`;
    }
    return headers;
}

export async function fetchByokModels(
    config: Pick<ByokConfig, 'baseUrl' | 'apiKey'>,
    signal?: AbortSignal
): Promise<FetchedModelItem[]> {
    const base = normalizeEndpointBase(config.baseUrl);
    if (!base) {
        throw new Error('Base URL belum diisi.');
    }

    const res = await fetch(`${base}/models`, {
        method: 'GET',
        headers: buildAuthHeaders(config.apiKey),
        signal,
    });

    if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        throw new Error(
            `Gagal mengambil daftar model (HTTP ${res.status})${bodyText ? `: ${bodyText.slice(0, 180)}` : ''}`
        );
    }

    const data: unknown = await res.json();
    const rawList =
        data && typeof data === 'object' && Array.isArray((data as { data?: unknown }).data)
            ? ((data as { data: unknown[] }).data)
            : Array.isArray(data)
              ? data
              : [];

    const out: FetchedModelItem[] = [];
    for (const item of rawList) {
        if (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') {
            out.push({
                id: (item as { id: string }).id,
                ownedBy:
                    typeof (item as { owned_by?: unknown }).owned_by === 'string'
                        ? (item as { owned_by: string }).owned_by
                        : undefined,
            });
        }
    }

    out.sort((a, b) => a.id.localeCompare(b.id));
    return out;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
        return Promise.reject(new DOMException('Aborted', 'AbortError'));
    }
    return new Promise((resolve, reject) => {
        const timer = window.setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            window.clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

export async function callByokChatCompletion(options: ChatCompletionOptions): Promise<string> {
    const { config, messages, jsonMode = false, maxTokens, signal } = options;
    const base = normalizeEndpointBase(config.baseUrl);
    if (!base) {
        throw new Error('Base URL OpenAI-compatible belum diisi.');
    }
    if (!config.model.trim()) {
        throw new Error('Nama model belum diisi.');
    }

    const endpoint = `${base}/chat/completions`;
    const headers = buildAuthHeaders(config.apiKey);

    let useResponseFormat = jsonMode;
    let lastError = 'Permintaan ke endpoint AI gagal.';

    for (let attempt = 0; attempt < 3; attempt++) {
        if (signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError');
        }

        const payload: Record<string, unknown> = {
            model: config.model.trim(),
            messages,
            temperature: config.temperature,
        };
        if (typeof maxTokens === 'number' && maxTokens > 0) {
            payload.max_tokens = maxTokens;
        }
        if (useResponseFormat) {
            payload.response_format = { type: 'json_object' };
        }

        try {
            const response = await fetch(endpoint, {
                method: 'POST',
                headers,
                body: JSON.stringify(payload),
                signal,
            });

            if (response.status === 400 && useResponseFormat) {
                // Several OpenAI-compatible providers reject response_format; retry once without it.
                useResponseFormat = false;
                continue;
            }

            if (response.status === 429 || response.status >= 500) {
                const errText = await response.text().catch(() => '');
                lastError = `HTTP ${response.status}${errText ? `: ${errText.slice(0, 200)}` : ''}`;
                if (attempt < 2) {
                    await sleepWithAbort(1200 * (attempt + 1), signal);
                    continue;
                }
                throw new Error(lastError);
            }

            if (!response.ok) {
                const errText = await response.text().catch(() => '');
                throw new Error(
                    `Endpoint mengembalikan HTTP ${response.status}${errText ? `: ${errText.slice(0, 240)}` : ''}`
                );
            }

            const json: unknown = await response.json();
            const content = extractMessageContent(json);
            if (!content) {
                throw new Error('Respons model kosong atau format choices[0].message.content tidak ditemukan.');
            }
            return content;
        } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError') {
                throw err;
            }
            lastError = err instanceof Error ? err.message : String(err);
            if (attempt < 2 && /network|fetch/i.test(lastError)) {
                await sleepWithAbort(1000 * (attempt + 1), signal);
                continue;
            }
            throw new Error(lastError);
        }
    }

    throw new Error(lastError);
}

function extractMessageContent(data: unknown): string {
    if (!data || typeof data !== 'object') return '';
    const choices = (data as { choices?: unknown }).choices;
    if (!Array.isArray(choices) || choices.length === 0) return '';
    const first = choices[0] as { message?: { content?: unknown }; text?: unknown };
    const msgContent = first?.message?.content;
    if (typeof msgContent === 'string') return msgContent.trim();
    if (Array.isArray(msgContent)) {
        return msgContent
            .map((part) => {
                if (typeof part === 'string') return part;
                if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
                    return (part as { text: string }).text;
                }
                return '';
            })
            .join('')
            .trim();
    }
    if (typeof first?.text === 'string') return first.text.trim();
    return '';
}

export function extractJsonObjectFromText<T>(rawText: string): T {
    const trimmed = rawText.trim();
    const fenceStripped = trimmed
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

    try {
        return JSON.parse(fenceStripped) as T;
    } catch {
        const start = fenceStripped.indexOf('{');
        const end = fenceStripped.lastIndexOf('}');
        if (start >= 0 && end > start) {
            return JSON.parse(fenceStripped.slice(start, end + 1)) as T;
        }
        throw new Error('Output AI bukan objek JSON yang valid.');
    }
}

export async function testByokConnection(
    config: ByokConfig,
    signal?: AbortSignal
): Promise<{ ok: boolean; reply: string }> {
    const reply = await callByokChatCompletion({
        config,
        messages: [
            { role: 'system', content: 'Reply with OK.' },
            { role: 'user', content: 'Ping' },
        ],
        maxTokens: 16,
        signal,
    });
    return { ok: true, reply };
}
