import type { CharacterData, LoreEntry } from './types';
import type { FixChangeRecord } from './skizoCompatChecker';
import {
    callByokChatCompletion,
    extractJsonObjectFromText,
    type ByokConfig,
} from './openaiByokClient';

export type LoreKeyTranslateMode = 'append' | 'replace' | 'keep';

export interface TranslationOptions {
    targetLanguage: string;
    translateName: boolean;
    translateBasicPrompts: boolean;
    translateGreetings: boolean;
    translateLorebook: boolean;
    loreKeyMode: LoreKeyTranslateMode;
    translateUiHtmlAndRegex: boolean;
    customGlossary: string;
}

export interface TranslationProgress {
    step: number;
    totalSteps: number;
    label: string;
}

export const TARGET_LANGUAGE_PRESETS = [
    'Bahasa Indonesia',
    'English',
    '日本語 (Japanese)',
    '한국어 (Korean)',
    '简体中文 (Simplified Chinese)',
    'Español (Spanish)',
    'Português (Portuguese)',
];

function buildTranslatorSystemPrompt(targetLanguage: string, customGlossary: string): string {
    const glossarySection = customGlossary.trim()
        ? `\nUSER GLOSSARY / TERMINOLOGY RULES:\n${customGlossary.trim()}\n`
        : '';

    return `You are a specialist Character Card Translator for RisuAI and SkizoAI roleplay cards.
Translate all human-readable narrative, dialogue, descriptions, and visible UI labels into ${targetLanguage} while keeping every technical token 100% intact.

NON-NEGOTIABLE SYNTAX PRESERVATION RULES:
1. NEVER alter or translate template/CBS function names, variable names, or asset keys:
   - Keep {{char}}, {{user}}, {{persona}}, {{original}}, {{img::...}}, {{bg::...}}, {{raw::...}}, {{asset::...}} untouched.
   - Keep \${getvar('varName')}, \${setvar('varName', 'val')}, \${when('varName', ...)}...\${/when}, \${if(...)}...\${else}...\${/if}, \${each(...)}...\${/each} syntax and variable identifiers untouched!
   - In \${button('Visible Label', 'TriggerTargetName')}, translate ONLY the first argument ('Visible Label') and NEVER modify 'TriggerTargetName'!
2. NEVER alter HTML tag names, CSS selectors, CSS properties, class="...", id="...", skizo-btn="...", skizo-trigger="...", src="...", or regex capture group backreferences ($1, $2, $&).
3. NEVER alter lorebook @@decorators (such as @@depth 0, @@end, @@role system, @@system).
4. Maintain the character's exact tone, register, formatting, markdown styling, and roleplay nuances (including mature/edgy fiction nuances if present in source) naturally in ${targetLanguage}.
5. Do not use em dashes (\u2014); prefer commas, colons, periods, or parentheses.${glossarySection}`;
}

function chunkArray<T>(items: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
        chunks.push(items.slice(i, i + size));
    }
    return chunks;
}

export async function translateCharacterWithByok(params: {
    character: CharacterData;
    config: ByokConfig;
    options: TranslationOptions;
    onProgress?: (progress: TranslationProgress) => void;
    signal?: AbortSignal;
}): Promise<{
    translated: CharacterData;
    changes: FixChangeRecord[];
}> {
    const { character, config, options, onProgress, signal } = params;
    const nextChar: CharacterData = structuredClone(character);
    const changes: FixChangeRecord[] = [];
    let seq = 0;

    const record = (fieldPath: string, summary: string, before: string, after: string) => {
        if (!after || before === after) return;
        changes.push({
            id: `tr_${++seq}`,
            fieldPath,
            summary,
            before,
            after,
            source: 'translate',
        });
    };

    const sysPrompt = buildTranslatorSystemPrompt(options.targetLanguage, options.customGlossary);

    type WorkUnit = () => Promise<void>;
    const units: Array<{ label: string; run: WorkUnit }> = [];

    if (options.translateBasicPrompts || options.translateName) {
        const promptFields: Record<string, string> = {};
        if (options.translateName && nextChar.name?.trim()) {
            promptFields.name = nextChar.name;
        }
        if (options.translateBasicPrompts) {
            const keys = [
                'bio_character',
                'personality',
                'scenario',
                'system_prompt',
                'depth_prompt_text',
                'global_note_replacement',
                'additional_text',
                'translator_note',
            ] as const;
            for (const k of keys) {
                const val = nextChar[k];
                if (typeof val === 'string' && val.trim().length > 0) {
                    promptFields[k] = val;
                }
            }
        }

        const entries = Object.entries(promptFields);
        // Send prompts >3500 chars in dedicated requests so model output limits do not truncate JSON.
        const smallBatch: Record<string, string> = {};
        for (const [key, value] of entries) {
            if (value.length > 3500) {
                units.push({
                    label: `Menerjemahkan field ${key} ke ${options.targetLanguage}...`,
                    run: async () => {
                        const raw = await callByokChatCompletion({
                            config,
                            jsonMode: true,
                            signal,
                            messages: [
                                {
                                    role: 'system',
                                    content: `${sysPrompt}\nReturn ONLY valid JSON: { "translated": "<translated text>" }`,
                                },
                                {
                                    role: 'user',
                                    content: JSON.stringify({ field: key, source: value }),
                                },
                            ],
                        });
                        const parsed = extractJsonObjectFromText<{ translated?: string }>(raw);
                        if (typeof parsed.translated === 'string' && parsed.translated.trim()) {
                            record(key, `Terjemahan ${key} ke ${options.targetLanguage}.`, value, parsed.translated);
                            (nextChar as unknown as Record<string, unknown>)[key] = parsed.translated;
                        }
                    },
                });
            } else {
                smallBatch[key] = value;
            }
        }

        if (Object.keys(smallBatch).length > 0) {
            units.push({
                label: `Menerjemahkan profil & prompt utama ke ${options.targetLanguage}...`,
                run: async () => {
                    const raw = await callByokChatCompletion({
                        config,
                        jsonMode: true,
                        signal,
                        messages: [
                            {
                                role: 'system',
                                content: `${sysPrompt}\nReturn ONLY valid JSON: { "fields": { "<key>": "<translated text>" } }`,
                            },
                            {
                                role: 'user',
                                content: JSON.stringify({ fields: smallBatch }),
                            },
                        ],
                    });
                    const parsed = extractJsonObjectFromText<{ fields?: Record<string, string> }>(raw);
                    if (parsed.fields && typeof parsed.fields === 'object') {
                        for (const [k, v] of Object.entries(parsed.fields)) {
                            if (typeof v === 'string' && v.trim() && k in smallBatch) {
                                record(k, `Terjemahan ${k} ke ${options.targetLanguage}.`, smallBatch[k]!, v);
                                (nextChar as unknown as Record<string, unknown>)[k] = v;
                            }
                        }
                    }
                },
            });
        }
    }

    if (options.translateGreetings) {
        if (nextChar.initial_message?.trim()) {
            const orig = nextChar.initial_message;
            units.push({
                label: `Menerjemahkan Initial Message ke ${options.targetLanguage}...`,
                run: async () => {
                    const raw = await callByokChatCompletion({
                        config,
                        jsonMode: true,
                        signal,
                        messages: [
                            {
                                role: 'system',
                                content: `${sysPrompt}\nReturn ONLY valid JSON: { "translated": "<translated greeting preserving all HTML, CSS, and CBS/SkizoAI macros>" }`,
                            },
                            {
                                role: 'user',
                                content: JSON.stringify({ field: 'initial_message', source: orig }),
                            },
                        ],
                    });
                    const parsed = extractJsonObjectFromText<{ translated?: string }>(raw);
                    if (typeof parsed.translated === 'string' && parsed.translated.trim()) {
                        record(
                            'initial_message',
                            `Terjemahan Initial Message ke ${options.targetLanguage}.`,
                            orig,
                            parsed.translated
                        );
                        nextChar.initial_message = parsed.translated;
                    }
                },
            });
        }

        if (nextChar.message_example?.trim()) {
            const orig = nextChar.message_example;
            units.push({
                label: `Menerjemahkan Message Example ke ${options.targetLanguage}...`,
                run: async () => {
                    const raw = await callByokChatCompletion({
                        config,
                        jsonMode: true,
                        signal,
                        messages: [
                            {
                                role: 'system',
                                content: `${sysPrompt}\nKeep <START> markers intact. Return ONLY valid JSON: { "translated": "<translated example dialogues>" }`,
                            },
                            {
                                role: 'user',
                                content: JSON.stringify({ field: 'message_example', source: orig }),
                            },
                        ],
                    });
                    const parsed = extractJsonObjectFromText<{ translated?: string }>(raw);
                    if (typeof parsed.translated === 'string' && parsed.translated.trim()) {
                        record(
                            'message_example',
                            `Terjemahan contoh dialog ke ${options.targetLanguage}.`,
                            orig,
                            parsed.translated
                        );
                        nextChar.message_example = parsed.translated;
                    }
                },
            });
        }

        if (Array.isArray(nextChar.alternate_greetings) && nextChar.alternate_greetings.length > 0) {
            nextChar.alternate_greetings.forEach((greeting, idx) => {
                if (!greeting?.trim()) return;
                units.push({
                    label: `Menerjemahkan Alternate Greeting ${idx + 1}/${nextChar.alternate_greetings!.length}...`,
                    run: async () => {
                        const raw = await callByokChatCompletion({
                            config,
                            jsonMode: true,
                            signal,
                            messages: [
                                {
                                    role: 'system',
                                    content: `${sysPrompt}\nReturn ONLY valid JSON: { "translated": "<translated alternate greeting>" }`,
                                },
                                {
                                    role: 'user',
                                    content: JSON.stringify({
                                        field: `alternate_greetings[${idx}]`,
                                        source: greeting,
                                    }),
                                },
                            ],
                        });
                        const parsed = extractJsonObjectFromText<{ translated?: string }>(raw);
                        if (typeof parsed.translated === 'string' && parsed.translated.trim()) {
                            record(
                                `alternate_greetings[${idx}]`,
                                `Terjemahan Alternate Greeting #${idx + 1} ke ${options.targetLanguage}.`,
                                greeting,
                                parsed.translated
                            );
                            nextChar.alternate_greetings![idx] = parsed.translated;
                        }
                    },
                });
            });
        }
    }

    if (options.translateLorebook && Array.isArray(nextChar.lore_entries) && nextChar.lore_entries.length > 0) {
        const indexedEntries = nextChar.lore_entries.map((entry, index) => ({ index, entry }));
        const batches = chunkArray(indexedEntries, 5);

        batches.forEach((batch, batchIdx) => {
            units.push({
                label: `Menerjemahkan Lorebook paket ${batchIdx + 1}/${batches.length} (${batch.length} entri)...`,
                run: async () => {
                    const inputItems = batch.map(({ index, entry }) => ({
                        index,
                        name: entry.name,
                        activation_keys: entry.activation_keys,
                        use_regex: entry.use_regex,
                        prompt: entry.prompt,
                    }));

                    const keyInstruction =
                        options.loreKeyMode === 'keep' || batch.every((b) => b.entry.use_regex)
                            ? 'Do NOT modify activation_keys; return the exact original activation_keys.'
                            : options.loreKeyMode === 'append'
                              ? `For entries where use_regex is false, translate each keyword into ${options.targetLanguage} and APPEND the translated keywords (comma-separated) after the original activation_keys so both original and translated keywords trigger the lore entry.`
                              : `For entries where use_regex is false, translate the comma-separated activation_keys into ${options.targetLanguage}.`;

                    const raw = await callByokChatCompletion({
                        config,
                        jsonMode: true,
                        signal,
                        messages: [
                            {
                                role: 'system',
                                content: `${sysPrompt}
${keyInstruction}
Return ONLY valid JSON:
{
  "entries": [
    { "index": 0, "name": "...", "activation_keys": "...", "prompt": "..." }
  ]
}`,
                            },
                            {
                                role: 'user',
                                content: JSON.stringify({ entries: inputItems }),
                            },
                        ],
                    });

                    const parsed = extractJsonObjectFromText<{
                        entries?: Array<{
                            index: number;
                            name?: string;
                            activation_keys?: string;
                            prompt?: string;
                        }>;
                    }>(raw);

                    if (Array.isArray(parsed.entries)) {
                        for (const item of parsed.entries) {
                            const prev = nextChar.lore_entries?.[item.index];
                            if (!prev) continue;
                            const updatedEntry: LoreEntry = {
                                ...prev,
                                name: typeof item.name === 'string' && item.name.trim() ? item.name : prev.name,
                                activation_keys:
                                    !prev.use_regex &&
                                    options.loreKeyMode !== 'keep' &&
                                    typeof item.activation_keys === 'string' &&
                                    item.activation_keys.trim()
                                        ? item.activation_keys
                                        : prev.activation_keys,
                                prompt:
                                    typeof item.prompt === 'string' && item.prompt.trim()
                                        ? item.prompt
                                        : prev.prompt,
                            };

                            const beforeStr = JSON.stringify(
                                {
                                    name: prev.name,
                                    activation_keys: prev.activation_keys,
                                    prompt: prev.prompt,
                                },
                                null,
                                2
                            );
                            const afterStr = JSON.stringify(
                                {
                                    name: updatedEntry.name,
                                    activation_keys: updatedEntry.activation_keys,
                                    prompt: updatedEntry.prompt,
                                },
                                null,
                                2
                            );
                            if (beforeStr !== afterStr) {
                                record(
                                    `lore_entries[${item.index}] ("${updatedEntry.name}")`,
                                    `Terjemahan entri lorebook ke ${options.targetLanguage}.`,
                                    beforeStr,
                                    afterStr
                                );
                                nextChar.lore_entries![item.index] = updatedEntry;
                            }
                        }
                    }
                },
            });
        });
    }

    if (options.translateUiHtmlAndRegex) {
        if (nextChar.background_embedding?.trim()) {
            const origBg = nextChar.background_embedding;
            units.push({
                label: `Menerjemahkan label teks UI pada background_embedding...`,
                run: async () => {
                    const raw = await callByokChatCompletion({
                        config,
                        jsonMode: true,
                        signal,
                        messages: [
                            {
                                role: 'system',
                                content: `${sysPrompt}
Translate ONLY visible human-facing UI labels/headings inside the HTML. Leave ALL <style>...</style> blocks, CSS class/id names, asset URLs, and macros completely untouched.
Return ONLY valid JSON: { "translated": "<updated HTML>" }`,
                            },
                            {
                                role: 'user',
                                content: JSON.stringify({ source: origBg }),
                            },
                        ],
                    });
                    const parsed = extractJsonObjectFromText<{ translated?: string }>(raw);
                    if (typeof parsed.translated === 'string' && parsed.translated.trim()) {
                        record(
                            'background_embedding',
                            `Terjemahan label UI pada background_embedding ke ${options.targetLanguage}.`,
                            origBg,
                            parsed.translated
                        );
                        nextChar.background_embedding = parsed.translated;
                    }
                },
            });
        }

        if (Array.isArray(nextChar.regex_scripts) && nextChar.regex_scripts.length > 0) {
            const visualScripts = nextChar.regex_scripts
                .map((s, index) => ({ index, script: s }))
                .filter(
                    ({ script }) =>
                        script.isEnabled !== false &&
                        script.modificationType !== 'disabled' &&
                        Boolean(script.outPattern?.trim())
                );

            const batches = chunkArray(visualScripts, 6);
            batches.forEach((batch, bIdx) => {
                units.push({
                    label: `Menerjemahkan label UI Regex paket ${bIdx + 1}/${batches.length}...`,
                    run: async () => {
                        const raw = await callByokChatCompletion({
                            config,
                            jsonMode: true,
                            signal,
                            messages: [
                                {
                                    role: 'system',
                                    content: `${sysPrompt}
Translate ONLY static human-facing UI labels inside each regex outPattern (such as Status headers, button labels, HUD titles) and script name.
CRITICAL: NEVER modify inPattern, capture groups ($1, $2, $&), HTML tags, CSS selectors/classes, variable keys, skizo-btn/skizo-trigger event IDs, or asset names!
Return ONLY valid JSON:
{
  "scripts": [
    { "index": 0, "name": "...", "outPattern": "..." }
  ]
}`,
                                },
                                {
                                    role: 'user',
                                    content: JSON.stringify({
                                        scripts: batch.map(({ index, script }) => ({
                                            index,
                                            name: script.name,
                                            inPattern: script.inPattern,
                                            outPattern: script.outPattern,
                                        })),
                                    }),
                                },
                            ],
                        });

                        const parsed = extractJsonObjectFromText<{
                            scripts?: Array<{ index: number; name?: string; outPattern?: string }>;
                        }>(raw);

                        if (Array.isArray(parsed.scripts)) {
                            for (const item of parsed.scripts) {
                                const prev = nextChar.regex_scripts?.[item.index];
                                if (!prev) continue;
                                const nextOut =
                                    typeof item.outPattern === 'string' && item.outPattern.length > 0
                                        ? item.outPattern
                                        : prev.outPattern;
                                const nextName =
                                    typeof item.name === 'string' && item.name.trim()
                                        ? item.name
                                        : prev.name;
                                if (nextOut !== prev.outPattern || nextName !== prev.name) {
                                    record(
                                        `regex_scripts[${item.index}] ("${nextName}")`,
                                        `Terjemahan teks tampilan UI pada Regex Script ke ${options.targetLanguage}.`,
                                        prev.outPattern,
                                        nextOut
                                    );
                                    nextChar.regex_scripts![item.index] = {
                                        ...prev,
                                        name: nextName,
                                        outPattern: nextOut,
                                    };
                                }
                            }
                        }
                    },
                });
            });
        }
    }

    if (units.length === 0) {
        throw new Error('Tidak ada bagian teks karakter yang dipilih atau berisi teks untuk diterjemahkan.');
    }

    for (let i = 0; i < units.length; i++) {
        if (signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError');
        }
        onProgress?.({
            step: i + 1,
            totalSteps: units.length,
            label: units[i]!.label,
        });
        await units[i]!.run();
    }

    return {
        translated: nextChar,
        changes,
    };
}
