import type { CharacterData, RegexScript, TriggerScript } from './types';
import {
    applyDeterministicFixes,
    checkSkizoCompatibility,
    type CompatibilityIssue,
    type FixChangeRecord,
} from './skizoCompatChecker';
import {
    callByokChatCompletion,
    extractJsonObjectFromText,
    type ByokConfig,
} from './openaiByokClient';

export interface AiFixProgress {
    step: number;
    totalSteps: number;
    label: string;
}

const SKIZO_RUNTIME_RULES_PROMPT = `You are a SkizoAI Character Runtime Compatibility Engineer fixing a RisuAI character card so it runs cleanly in SkizoAI.

STRICT SKIZOAI RUNTIME RULES (GROUND TRUTH):
1. CBS & Templates:
   - Supported \${...} functions ONLY: char, user, persona, screenwidth, screenheight, getvar, setvar, settempvar, tempvar, addvar, equal/eq, notequal/neq, gt, lt, gte, lte, and, or, not, any, all, chatindex, lastmessageid, messagecount, lastmessage, lastusermsg, lastcharmsg, if, ifeq, when, each, slot, else, button, audio, bgm, video, image, img, source, asset, assetlist, raw, random, pick, roll('NdM'), rollp(N), time, date, datefull, weekday, isotime, calc, abs, min, max, floor, ceil, round, trim, lower, upper, reverse, length, replace, substr, contains, startswith, endswith, repeat, concat, br, nl, space, arraylength, arrayelement, split, filter, spread, join.
   - PHANTOM FUNCTIONS DO NOT EXIST: Never emit \${bg(...)}, \${randint(...)}, or \${capitalize(...)}. Use {{bg::key}} or CSS url('key'), \${rollp(N)} / \${calc(...)}, and CSS text-transform: capitalize.
   - Readable conditional blocks use \${if(cond)}...\${else}...\${/if}, \${when('var','vis',val)}...\${/when}, \${each(list,'item')}...\${slot('item')}...\${/each}. Every opener MUST have its matching closer, and all braces {{ }} and \${ } must be balanced.
   - Read-only prompt fields (personality, scenario, system_prompt, lore_entries, global_note_replacement, depth_prompt_text) execute with runVar: false, so setvar/addvar/settempvar inside them do nothing. Move initial values to default_variables.

2. Regex Scripts:
   - modificationType "modify_output" IS NEVER EXECUTED IN SKIZOAI! Use "modify_display" for HTML/CSS rendering, "modify_input" for user input, or "modify_request" for stripping/shaping AI-facing history.
   - Supported custom flags in flags string ONLY: <move_top>, <move_bottom>, <inject>, <repeat_back>, <order N>, <cbs>, <no_end_nl>. Native flags: g, i, m, s, u, y, d.
   - Avoid catastrophic backtracking like (.+)+; use negated character classes like [^<]+. Ensure $1..$N backreferences match actual capture groups in inPattern.

3. Background Embedding, HTML & CSS:
   - background_embedding renders inside a pointer-events-none container with NO click handler and strict DOMPurify (ALLOW_DATA_ATTR: false; allowed tags ONLY: div, span, style, skizo-style, img, video, audio, source, p, br, center, button, label, table, tr, td, th, thead, tbody, b, i, em, strong, u, small, ruby, rt, rp, input, details, summary).
   - NEVER keep interactive buttons (<button>, skizo-btn, skizo-trigger, \${button()}) inside background_embedding! Keep only <style> rules, ambient non-interactive layers, or <audio> BGM in background_embedding, and move interactive HUD buttons into initial_message or a modify_display regex.
   - Always use plain <style>...</style> with no attributes.
   - Do NOT style body or html selectors with background, display: flex, 100vh, padding, or margin (cssProcessor strips them); style a wrapper class instead.
   - Inside <style>, SkizoAI sets _cssMode: true where getvar('k') returns 'null' when unset OR '0', making <, >, <=, >= return false! Use lte(getvar('k'), 20) / gte(...) / equal(getvar('k'), 0) instead of raw < or <= operators on getvar() inside <style>.

4. Triggers & Lua 5.4 (wasmoon):
   - Never mix Lua and V2 visual triggers; consolidate into a single triggerlua script when Lua is used.
   - listenEdit ONLY supports 'editDisplay'! listenEdit('editInput'|'editOutput'|'editRequest', fn) are NOT called by SkizoAI. Convert editInput -> function onInput(id) (mutating chat via getChat(id, -1) / setChat(id, -1, newData)), editOutput -> function onOutput(id), editRequest -> modify_request regex.
   - Inside listenEdit('editDisplay', function(id, text) ... end), mutating/dialog/LLM APIs (addChat, setChat, alertInput, alertSelect, LLM, reloadDisplay, stopChat) are silently denied. Move those into onOutput(id) or onButtonClick(id, eventName).
   - Host APIs take access key id first: getChatVar(id, k), setChatVar(id, k, v), getState(id, k), setState(id, k, v) (pass bare key without __ or cv_ prefix), getChat(id, 0_based_idx), setChat(id, 0_based_idx, text), getFullChat(id) (1-based Lua array), setFullChatMain(id, json.encode(tbl)), addChat(id, role, val), reloadDisplay(id), alertInput(id, msg), alertSelect(id, opts), LLM(id, prompt).
   - Unavailable Lua libraries: io, os, package, debug, require, dofile, loadfile.
   - Preserve original story language, character voice, variable names, and asset keys! Only fix compatibility defects.`;

const TEXT_FIELD_KEYS = [
    'bio_character',
    'personality',
    'scenario',
    'initial_message',
    'message_example',
    'background_embedding',
    'global_note_replacement',
    'depth_prompt_text',
    'translator_note',
    'system_prompt',
    'additional_text',
] as const;

type RepairableTextFieldKey = (typeof TEXT_FIELD_KEYS)[number];

export async function runHybridSkizoAutoFix(options: {
    character: CharacterData;
    config: ByokConfig;
    onProgress?: (progress: AiFixProgress) => void;
    signal?: AbortSignal;
}): Promise<{
    fixed: CharacterData;
    changes: FixChangeRecord[];
}> {
    const { character, config, onProgress, signal } = options;

    onProgress?.({
        step: 1,
        totalSteps: 4,
        label: 'Menjalankan perbaikan deterministik (CBS, flags, atribut, lorebook, Lua)...',
    });
    const detResult = applyDeterministicFixes(character);
    const working: CharacterData = structuredClone(detResult.fixed);
    const allChanges: FixChangeRecord[] = [...detResult.changes];
    let aiSeq = 0;

    const pushAiChange = (fieldPath: string, summary: string, before: string, after: string) => {
        if (before === after) return;
        allChanges.push({
            id: `ai_${++aiSeq}`,
            fieldPath,
            summary,
            before,
            after,
            source: 'ai',
        });
    };

    const reportAfterDet = checkSkizoCompatibility(working);
    const remainingAiIssues = reportAfterDet.issues.filter((i) => i.fixStrategy === 'ai');

    if (remainingAiIssues.length === 0) {
        return { fixed: working, changes: allChanges };
    }

    // Group issues by subsystem so each LLM call receives only the fields it needs to touch.
    const textIssues = remainingAiIssues.filter(
        (i) =>
            TEXT_FIELD_KEYS.some((k) => i.fieldPath === k) ||
            i.fieldPath.startsWith('alternate_greetings[') ||
            i.fieldPath.startsWith('lore_entries[')
    );
    const regexIssues = remainingAiIssues.filter((i) => i.fieldPath.startsWith('regex_scripts['));
    const triggerIssues = remainingAiIssues.filter(
        (i) =>
            i.subsystem === 'lua' ||
            i.subsystem === 'triggers' ||
            i.fieldPath.startsWith('trigger_scripts')
    );

    const activeTasks: Array<'text' | 'regex' | 'triggers'> = [];
    if (textIssues.length > 0) activeTasks.push('text');
    if (regexIssues.length > 0) activeTasks.push('regex');
    if (triggerIssues.length > 0) activeTasks.push('triggers');

    const totalSteps = 1 + activeTasks.length;
    let currentStep = 1;

    if (textIssues.length > 0) {
        currentStep++;
        onProgress?.({
            step: currentStep,
            totalSteps,
            label: `Memperbaiki ${textIssues.length} masalah template, HTML/CSS, dan background embedding dengan AI...`,
        });

        const affectedFields: Record<string, string> = {};
        for (const key of TEXT_FIELD_KEYS) {
            if (textIssues.some((iss) => iss.fieldPath === key) || (key === 'initial_message' && textIssues.some((iss) => iss.code === 'BG_EMBED_INTERACTIVE_BUTTON'))) {
                const val = working[key];
                if (typeof val === 'string') affectedFields[key] = val;
            }
        }

        const affectedAltIndices = new Set<number>();
        const affectedLoreIndices = new Set<number>();
        for (const iss of textIssues) {
            const altMatch = /^alternate_greetings\[(\d+)\]/.exec(iss.fieldPath);
            if (altMatch?.[1]) affectedAltIndices.add(parseInt(altMatch[1], 10));
            const loreMatch = /^lore_entries\[(\d+)\]/.exec(iss.fieldPath);
            if (loreMatch?.[1]) affectedLoreIndices.add(parseInt(loreMatch[1], 10));
        }

        const affectedAltGreetings: Record<string, string> = {};
        for (const idx of affectedAltIndices) {
            const g = working.alternate_greetings?.[idx];
            if (typeof g === 'string') affectedAltGreetings[String(idx)] = g;
        }

        const affectedLore: Record<string, { activation_keys: string; use_regex: boolean; prompt: string }> = {};
        for (const idx of affectedLoreIndices) {
            const entry = working.lore_entries?.[idx];
            if (entry) {
                affectedLore[String(idx)] = {
                    activation_keys: entry.activation_keys,
                    use_regex: entry.use_regex,
                    prompt: entry.prompt,
                };
            }
        }

        const userPayload = {
            issues_to_fix: formatIssuesForPrompt(textIssues),
            default_variables: working.default_variables ?? '',
            fields: affectedFields,
            alternate_greetings: affectedAltGreetings,
            lore_entries: affectedLore,
        };

        const rawReply = await callByokChatCompletion({
            config,
            jsonMode: true,
            signal,
            messages: [
                {
                    role: 'system',
                    content: `${SKIZO_RUNTIME_RULES_PROMPT}

Return ONLY a valid JSON object matching this exact structure:
{
  "summary": "Ringkasan perbaikan dalam Bahasa Indonesia",
  "default_variables": "updated default_variables string",
  "fields": { "<fieldKey>": "<repaired string>" },
  "alternate_greetings": { "<index>": "<repaired greeting>" },
  "lore_entries": { "<index>": { "activation_keys": "...", "use_regex": false, "prompt": "..." } }
}`,
                },
                {
                    role: 'user',
                    content: JSON.stringify(userPayload, null, 2),
                },
            ],
        });

        const parsed = extractJsonObjectFromText<{
            summary?: string;
            default_variables?: string;
            fields?: Partial<Record<RepairableTextFieldKey, string>>;
            alternate_greetings?: Record<string, string>;
            lore_entries?: Record<string, { activation_keys?: string; use_regex?: boolean; prompt?: string }>;
        }>(rawReply);

        const note = parsed.summary || 'Perbaikan kompatibilitas template dan HTML/CSS SkizoAI.';

        if (typeof parsed.default_variables === 'string' && parsed.default_variables !== (working.default_variables ?? '')) {
            pushAiChange('default_variables', note, working.default_variables ?? '', parsed.default_variables);
            working.default_variables = parsed.default_variables;
        }

        if (parsed.fields && typeof parsed.fields === 'object') {
            for (const key of TEXT_FIELD_KEYS) {
                const updatedVal = parsed.fields[key];
                if (typeof updatedVal === 'string' && updatedVal !== (working[key] ?? '')) {
                    pushAiChange(key, note, String(working[key] ?? ''), updatedVal);
                    working[key] = updatedVal;
                }
            }
        }

        if (parsed.alternate_greetings && Array.isArray(working.alternate_greetings)) {
            for (const [idxStr, updatedGreeting] of Object.entries(parsed.alternate_greetings)) {
                const idx = parseInt(idxStr, 10);
                if (Number.isFinite(idx) && typeof updatedGreeting === 'string' && working.alternate_greetings[idx] !== undefined) {
                    const prev = working.alternate_greetings[idx]!;
                    if (updatedGreeting !== prev) {
                        pushAiChange(`alternate_greetings[${idx}]`, note, prev, updatedGreeting);
                        working.alternate_greetings[idx] = updatedGreeting;
                    }
                }
            }
        }

        if (parsed.lore_entries && Array.isArray(working.lore_entries)) {
            for (const [idxStr, updatedLore] of Object.entries(parsed.lore_entries)) {
                const idx = parseInt(idxStr, 10);
                const prev = working.lore_entries[idx];
                if (prev && updatedLore && typeof updatedLore === 'object') {
                    const beforeJson = JSON.stringify(
                        {
                            activation_keys: prev.activation_keys,
                            use_regex: prev.use_regex,
                            prompt: prev.prompt,
                        },
                        null,
                        2
                    );
                    const nextEntry = {
                        ...prev,
                        activation_keys:
                            typeof updatedLore.activation_keys === 'string'
                                ? updatedLore.activation_keys
                                : prev.activation_keys,
                        use_regex:
                            typeof updatedLore.use_regex === 'boolean'
                                ? updatedLore.use_regex
                                : prev.use_regex,
                        prompt: typeof updatedLore.prompt === 'string' ? updatedLore.prompt : prev.prompt,
                    };
                    const afterJson = JSON.stringify(
                        {
                            activation_keys: nextEntry.activation_keys,
                            use_regex: nextEntry.use_regex,
                            prompt: nextEntry.prompt,
                        },
                        null,
                        2
                    );
                    if (beforeJson !== afterJson) {
                        pushAiChange(`lore_entries[${idx}] ("${prev.name}")`, note, beforeJson, afterJson);
                        working.lore_entries[idx] = nextEntry;
                    }
                }
            }
        }
    }

    if (regexIssues.length > 0 && Array.isArray(working.regex_scripts)) {
        currentStep++;
        onProgress?.({
            step: currentStep,
            totalSteps,
            label: `Memperbaiki ${regexIssues.length} masalah pada Regex Scripts dengan AI...`,
        });

        const affectedIndices = new Set<number>();
        for (const iss of regexIssues) {
            const m = /^regex_scripts\[(\d+)\]/.exec(iss.fieldPath);
            if (m?.[1]) affectedIndices.add(parseInt(m[1], 10));
        }

        const scriptsPayload: Record<string, RegexScript> = {};
        for (const idx of affectedIndices) {
            const s = working.regex_scripts[idx];
            if (s) scriptsPayload[String(idx)] = s;
        }

        if (Object.keys(scriptsPayload).length > 0) {
            const rawReply = await callByokChatCompletion({
                config,
                jsonMode: true,
                signal,
                messages: [
                    {
                        role: 'system',
                        content: `${SKIZO_RUNTIME_RULES_PROMPT}

Return ONLY a valid JSON object matching this exact structure:
{
  "summary": "Ringkasan perbaikan regex dalam Bahasa Indonesia",
  "regex_scripts": {
    "<index>": {
      "id": "...",
      "name": "...",
      "modificationType": "modify_display | modify_input | modify_request | edit_translation | disabled",
      "inPattern": "...",
      "outPattern": "...",
      "flags": "...",
      "customFlag": true,
      "isEnabled": true
    }
  }
}`,
                    },
                    {
                        role: 'user',
                        content: JSON.stringify(
                            {
                                issues_to_fix: formatIssuesForPrompt(regexIssues),
                                regex_scripts: scriptsPayload,
                            },
                            null,
                            2
                        ),
                    },
                ],
            });

            const parsed = extractJsonObjectFromText<{
                summary?: string;
                regex_scripts?: Record<string, Partial<RegexScript>>;
            }>(rawReply);

            const note = parsed.summary || 'Perbaikan pola dan mode eksekusi Regex SkizoAI.';
            if (parsed.regex_scripts && typeof parsed.regex_scripts === 'object') {
                for (const [idxStr, patch] of Object.entries(parsed.regex_scripts)) {
                    const idx = parseInt(idxStr, 10);
                    const prev = working.regex_scripts[idx];
                    if (prev && patch && typeof patch === 'object') {
                        const nextScript: RegexScript = {
                            ...prev,
                            name: typeof patch.name === 'string' ? patch.name : prev.name,
                            modificationType:
                                typeof patch.modificationType === 'string'
                                    ? patch.modificationType
                                    : prev.modificationType,
                            inPattern: typeof patch.inPattern === 'string' ? patch.inPattern : prev.inPattern,
                            outPattern: typeof patch.outPattern === 'string' ? patch.outPattern : prev.outPattern,
                            flags: typeof patch.flags === 'string' ? patch.flags : prev.flags,
                            customFlag:
                                typeof patch.customFlag === 'boolean' ? patch.customFlag : prev.customFlag,
                            isEnabled:
                                typeof patch.isEnabled === 'boolean'
                                    ? patch.isEnabled
                                    : prev.isEnabled ?? true,
                        };
                        const beforeJson = JSON.stringify(prev, null, 2);
                        const afterJson = JSON.stringify(nextScript, null, 2);
                        if (beforeJson !== afterJson) {
                            pushAiChange(
                                `regex_scripts[${idx}] ("${nextScript.name}")`,
                                note,
                                beforeJson,
                                afterJson
                            );
                            working.regex_scripts[idx] = nextScript;
                        }
                    }
                }
            }
        }
    }

    if (triggerIssues.length > 0) {
        currentStep++;
        onProgress?.({
            step: currentStep,
            totalSteps,
            label: `Memperbaiki ${triggerIssues.length} masalah pada Lua / Trigger Scripts dengan AI...`,
        });

        const rawReply = await callByokChatCompletion({
            config,
            jsonMode: true,
            signal,
            messages: [
                {
                    role: 'system',
                    content: `${SKIZO_RUNTIME_RULES_PROMPT}

Return ONLY a valid JSON object matching this exact structure:
{
  "summary": "Ringkasan perbaikan trigger/Lua dalam Bahasa Indonesia",
  "default_variables": "optional updated default_variables string",
  "trigger_scripts": [
    {
      "comment": "Main Lua Trigger",
      "type": "start",
      "conditions": [],
      "lowLevelAccess": true,
      "effect": [
        {
          "type": "triggerlua",
          "code": "-- full valid Lua 5.4 code for SkizoAI"
        }
      ]
    }
  ]
}`,
                },
                {
                    role: 'user',
                    content: JSON.stringify(
                        {
                            issues_to_fix: formatIssuesForPrompt(triggerIssues),
                            default_variables: working.default_variables ?? '',
                            trigger_scripts: working.trigger_scripts ?? [],
                        },
                        null,
                        2
                    ),
                },
            ],
        });

        const parsed = extractJsonObjectFromText<{
            summary?: string;
            default_variables?: string;
            trigger_scripts?: TriggerScript[];
        }>(rawReply);

        const note = parsed.summary || 'Perbaikan kompatibilitas Trigger/Lua untuk runtime wasmoon SkizoAI.';

        if (
            typeof parsed.default_variables === 'string' &&
            parsed.default_variables.trim() &&
            parsed.default_variables !== (working.default_variables ?? '')
        ) {
            pushAiChange('default_variables', note, working.default_variables ?? '', parsed.default_variables);
            working.default_variables = parsed.default_variables;
        }

        if (Array.isArray(parsed.trigger_scripts) && parsed.trigger_scripts.length > 0) {
            const beforeTriggers = JSON.stringify(working.trigger_scripts ?? [], null, 2);
            const afterTriggers = JSON.stringify(parsed.trigger_scripts, null, 2);
            if (beforeTriggers !== afterTriggers) {
                pushAiChange('trigger_scripts', note, beforeTriggers, afterTriggers);
                working.trigger_scripts = parsed.trigger_scripts;
            }
        }
    }

    // Re-run deterministic normalization in case the model emitted <style type="text/css"> or risu-* attributes.
    const finalClean = applyDeterministicFixes(working);
    for (const extra of finalClean.changes) {
        allChanges.push(extra);
    }

    return {
        fixed: finalClean.fixed,
        changes: allChanges,
    };
}

function formatIssuesForPrompt(issues: CompatibilityIssue[]) {
    return issues.map((iss) => ({
        code: iss.code,
        severity: iss.severity,
        field: iss.fieldPath,
        line: iss.line,
        symbol: iss.symbol,
        problem: iss.message,
        how_to_fix: iss.suggestion,
    }));
}
