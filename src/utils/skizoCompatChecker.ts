import type {
    CharacterData,
    LoreEntry,
    RegexScript,
    TriggerEffect,
    TriggerScript,
} from './types';
import { convertCBSInLuaCode, convertCBStoTemplate } from './cbsConverter';

export type CompatSeverity = 'error' | 'warning' | 'info';

export type CompatSubsystem =
    | 'cbs'
    | 'regex'
    | 'lua'
    | 'triggers'
    | 'html_css'
    | 'lorebook'
    | 'variables'
    | 'assets';

export type FixStrategy = 'deterministic' | 'ai' | 'manual';

export interface CompatibilityIssue {
    id: string;
    code: string;
    severity: CompatSeverity;
    subsystem: CompatSubsystem;
    fieldPath: string;
    line?: number;
    symbol?: string;
    message: string;
    suggestion: string;
    fixStrategy: FixStrategy;
}

export interface CompatibilityStats {
    totalPromptTokens: number;
    alwaysActiveLoreTokens: number;
    trackedVariables: number;
    regexCount: number;
    triggerCount: number;
    loreCount: number;
    assetCount: number;
    missingAssetCount: number;
    interactiveButtonCount: number;
}

export interface CompatibilityReport {
    score: number;
    compatible: boolean;
    errorCount: number;
    warningCount: number;
    infoCount: number;
    deterministicFixableCount: number;
    aiFixableCount: number;
    issues: CompatibilityIssue[];
    stats: CompatibilityStats;
}

export interface FixChangeRecord {
    id: string;
    fieldPath: string;
    summary: string;
    before: string;
    after: string;
    source: 'deterministic' | 'ai' | 'translate';
}

const PHANTOM_FUNCTIONS: Record<string, string> = {
    bg: "Gunakan {{bg::namaAsset}} atau CSS background-image: url('namaAsset'), karena ${bg()} tidak ada di runtime SkizoAI.",
    randint:
        "Gunakan ${rollp(N)}, ${roll('1d100')}, atau Lua math.random(min, max), karena ${randint()} tidak ada di runtime SkizoAI.",
    capitalize:
        "Gunakan CSS text-transform: capitalize atau ${upper()}/${lower()}, karena ${capitalize()} tidak ada di runtime SkizoAI.",
};

const SUPPORTED_FUNC_EXPR_NAMES = new Set<string>([
    'char', 'user', 'persona',
    'screenwidth', 'screenheight',
    'getvar', 'get', 'setvar', 'set', 'settempvar', 'tempvar', 'addvar', 'getglobalvar',
    'equal', 'equals', 'is', 'eq', 'notequal', 'notequals', 'differs', 'neq',
    'gt', 'greater', 'greaterthan', 'lt', 'less', 'lessthan',
    'gte', 'greaterequal', 'greaterorequal', 'ge', 'lte', 'lessequal', 'lessorequal', 'le',
    'and', 'or', 'not', 'any', 'all',
    'chatindex', 'currentchat', 'lastmessageid', 'maxchat', 'messagecount', 'msgcount',
    'lastmessage', 'lastusermsg', 'lastcharmsg',
    'if', 'ifeq', 'when', 'each', 'slot', 'else',
    'button',
    'audio', 'bgm', 'video', 'image', 'img', 'source', 'asset', 'assetlist',
    'raw',
    'random', 'pick', 'rand', 'roll', 'rollp',
    'time', 'date', 'datefull', 'weekday', 'isotime',
    'calc', 'abs', 'min', 'max', 'floor', 'ceil', 'round',
    'trim', 'lower', 'upper', 'reverse', 'length', 'replace', 'substr', 'substring',
    'contains', 'includes', 'startswith', 'endswith', 'repeat', 'concat',
    'br', 'nl', 'space',
    'arraylength', 'arrayelement', 'split', 'filter', 'spread', 'join',
]);

const SUPPORTED_DOUBLE_BRACE_MACROS = new Set<string>([
    'char', 'user', 'persona', 'original',
    'getvar', 'setvar', 'addvar', 'var',
    'random', 'pick', 'roll', 'calc',
    'time', 'date', 'datefull', 'weekday', 'isotime',
    'trim', 'lower', 'upper', 'reverse', 'length', 'replace', 'substr', 'repeat',
    'if', 'ifeq', 'ifgt', 'iflt', 'ifcontains',
    'br', 'nl', 'space', 'tab',
    'lastmessage', 'lastusermsg', 'lastusermessage', 'lastcharmsg', 'lastcharmessage',
    'messagecount', 'msgcount', 'idle_duration',
    'asset', 'img', 'image', 'raw', 'path', 'bg', 'audio', 'video', 'emotion',
]);

const CSS_FUNCTION_NAMES = new Set<string>([
    'url', 'var', 'attr', 'rgb', 'rgba', 'hsl', 'hsla', 'oklch', 'oklab', 'lab', 'lch',
    'color-mix', 'linear-gradient', 'radial-gradient', 'conic-gradient',
    'repeating-linear-gradient', 'repeating-radial-gradient', 'clamp', 'minmax',
    'fit-content', 'env', 'translate', 'translatex', 'translatey', 'translatez', 'translate3d',
    'rotate', 'rotatex', 'rotatey', 'rotatez', 'scale', 'scalex', 'scaley',
    'skew', 'skewx', 'skewy', 'matrix', 'matrix3d', 'perspective', 'cubic-bezier', 'steps',
    'counter', 'counters', 'grayscale', 'blur', 'brightness', 'contrast', 'drop-shadow',
    'hue-rotate', 'invert', 'opacity', 'saturate', 'sepia', 'inset', 'polygon', 'circle',
    'ellipse', 'path',
]);

const BG_EMBED_ALLOWED_TAGS = new Set<string>([
    'div', 'span', 'style', 'skizo-style', 'img', 'video', 'audio', 'source',
    'p', 'br', 'center', 'button', 'label', 'table', 'tr', 'td', 'th', 'thead', 'tbody',
    'b', 'i', 'em', 'strong', 'u', 'small', 'ruby', 'rt', 'rp', 'input', 'details', 'summary',
]);

const SAFE_ONLY_LUA_APIS = [
    'addChat', 'insertChat', 'removeChat', 'cutChat',
    'setChat', 'writeChat', 'setChatRole', 'writeChatRole',
    'setFullChatMain', 'writeFullChatMain', 'setCharacterFirstMessage', 'writeFirstMessage',
    'stopChat', 'sleep', 'reloadDisplay', 'reloadChat',
    'alertNormal', 'promptNormal', 'alertError', 'promptError',
    'alertInput', 'promptInput', 'alertSelect', 'promptSelect', 'alertConfirm', 'promptConfirm',
    'LLM', 'axLLM', 'secLLM', 'callLLM',
];

const SUPPORTED_V2_EFFECTS = new Set<string>([
    'SetVar', 'AssignVar', 'DeclareLocalVar', 'DeclareLocal', 'Calculate', 'Compute',
    'Random', 'RandomPick', 'If', 'IfAdvanced', 'Else', 'EndIndent', 'Loop', 'LoopNTimes',
    'BreakLoop', 'StopTrigger', 'Header', 'Comment',
    'ConsoleLog', 'DebugLog', 'Wait', 'Delay', 'SystemPrompt', 'InjectSystemPrompt',
    'Impersonate', 'ImpersonateUser', 'Command', 'RunCommand', 'SendAIprompt', 'TriggerAI',
    'StopPromptSending', 'BlockPrompt', 'RunTrigger', 'CallTrigger', 'Tokenize', 'CountTokens',
    'UpdateGUI', 'RefreshGUI', 'stop', 'systemprompt', 'impersonate', 'command', 'sendAIprompt', 'runtrigger',
    'MakeArrayVar', 'CreateArray', 'GetArrayVarLength', 'GetArrayLength', 'GetArrayVar', 'GetArray',
    'SetArrayVar', 'AssignArray', 'PushArrayVar', 'ArrayPush', 'PopArrayVar', 'ArrayPop',
    'ShiftArrayVar', 'ArrayShift', 'UnshiftArrayVar', 'ArrayUnshift', 'SpliceArrayVar', 'ArraySplice',
    'SliceArrayVar', 'ArraySlice', 'GetIndexOfValueInArrayVar', 'ArrayIndexOf',
    'RemoveIndexFromArrayVar', 'ArrayRemoveAt',
    'ExtractRegex', 'RegexExtract', 'RegexTest', 'RegexMatch', 'GetCharAt', 'CharAt',
    'GetCharCount', 'StringLength', 'ToLowerCase', 'LowerCase', 'ToUpperCase', 'UpperCase',
    'SetCharAt', 'ReplaceCharAt', 'SplitString', 'StringSplit', 'JoinArrayVar', 'ArrayJoin',
    'ConcatString', 'StringConcat', 'ReplaceString', 'StringReplace',
    'MakeDictVar', 'CreateDict', 'GetDictVar', 'GetDict', 'SetDictVar', 'AssignDict',
    'DeleteDictKey', 'DictDelete', 'HasDictKey', 'DictHas', 'ClearDict', 'DictClear',
    'GetDictSize', 'DictSize', 'GetDictKeys', 'DictKeys', 'GetDictValues', 'DictValues',
    'GetLorebook', 'LoreGet', 'ModifyLorebook', 'LoreModify', 'GetLorebookCount', 'LoreCount',
    'GetLorebookEntry', 'LoreEntry', 'SetLorebookActivation', 'LoreSetActive',
    'GetLorebookIndexViaName', 'LoreIndexOfName', 'GetAllLorebooks', 'LoreAll',
    'GetLorebookByName', 'LoreByName', 'GetLorebookByIndex', 'LoreByIndex',
    'CreateLorebook', 'LoreCreate', 'ModifyLorebookByIndex', 'LoreModifyAt',
    'DeleteLorebookByIndex', 'LoreDeleteAt', 'GetLorebookCountNew', 'LoreCountNew',
    'SetLorebookAlwaysActive', 'LoreSetAlwaysActive',
    'ShowAlert', 'AlertError', 'GetAlertInput', 'GetAlertSelect', 'AlertConfirm',
    'GetDisplayState', 'SetDisplayState', 'GetRequestState', 'SetRequestState',
    'GetRequestStateRole', 'SetRequestStateRole', 'GetRequestStateLength',
    'GetCharacterDesc', 'SetCharacterDesc', 'GetPersonaDesc', 'RunLLM', 'CheckSimilarity',
    'JsonParse', 'JsonStringify', 'FormatDate', 'StringTemplate', 'ArraySort', 'ArrayFilter',
    'ArrayMap', 'MathRound', 'StringPad', 'TypeOf', 'TryCatch',
    'triggerlua', 'triggercode',
]);

const VALID_CUSTOM_REGEX_FLAGS = new Set<string>([
    'move_top', 'move_bottom', 'inject', 'repeat_back', 'cbs', 'no_end_nl',
]);

const VALID_NATIVE_REGEX_FLAGS = new Set<string>(['g', 'i', 'm', 's', 'u', 'y', 'd']);

const KNOWN_MEDIA_EXT_REGEX =
    /\.(png|jpe?g|gif|webp|avif|svg|mp4|webm|mkv|mov|mp3|wav|ogg|flac)$/i;

function estimateTokens(text: string | undefined): number {
    if (!text) return 0;
    return Math.ceil(text.length / 4);
}

function lineAt(text: string, index: number): number {
    let line = 1;
    const limit = Math.min(index, text.length);
    for (let i = 0; i < limit; i++) {
        if (text[i] === '\n') line += 1;
    }
    return line;
}

function blankPreserveLines(text: string): string {
    return text.replace(/[^\n]/g, ' ');
}

function stripStyleBlocks(html: string): string {
    return html.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (m) => blankPreserveLines(m));
}

function stripLuaComments(code: string): string {
    let out = '';
    let i = 0;
    const len = code.length;

    while (i < len) {
        const ch = code[i]!;
        if (ch === '-' && code[i + 1] === '-') {
            if (code[i + 2] === '[') {
                let eq = 0;
                let k = i + 3;
                while (k < len && code[k] === '=') {
                    eq++;
                    k++;
                }
                if (code[k] === '[') {
                    const close = `]${'='.repeat(eq)}]`;
                    const end = code.indexOf(close, k + 1);
                    const stop = end === -1 ? len : end + close.length;
                    out += blankPreserveLines(code.slice(i, stop));
                    i = stop;
                    continue;
                }
            }
            const nl = code.indexOf('\n', i + 2);
            const stop = nl === -1 ? len : nl;
            out += blankPreserveLines(code.slice(i, stop));
            i = stop;
            continue;
        }
        if (ch === '"' || ch === "'") {
            const q = ch;
            out += ch;
            i++;
            while (i < len && code[i] !== q) {
                if (code[i] === '\\' && i + 1 < len) {
                    out += code[i]! + code[i + 1]!;
                    i += 2;
                } else {
                    out += code[i]!;
                    i++;
                }
            }
            if (i < len) {
                out += code[i]!;
                i++;
            }
            continue;
        }
        out += ch;
        i++;
    }
    return out;
}

function parseDefaultVars(raw: string | undefined): Map<string, string> {
    const map = new Map<string, string>();
    if (!raw || !raw.trim()) return map;
    const trimmed = raw.trim();
    if (trimmed.startsWith('{')) {
        try {
            const parsed: unknown = JSON.parse(trimmed);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
                    if (k.trim()) map.set(k.trim(), v == null ? '' : String(v));
                }
                return map;
            }
        } catch {
            // Fall through to line-by-line format.
        }
    }
    for (const rawLine of trimmed.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq > 0) {
            map.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
            continue;
        }
        const col = line.indexOf(':');
        if (col > 0) {
            map.set(line.slice(0, col).trim(), line.slice(col + 1).trim());
        }
    }
    return map;
}

function serializeDefaultVars(existingRaw: string | undefined, additions: Map<string, string>): string {
    if (additions.size === 0) return existingRaw ?? '';
    const trimmed = (existingRaw ?? '').trim();
    if (trimmed.startsWith('{')) {
        try {
            const parsed: unknown = JSON.parse(trimmed);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                const copy = { ...(parsed as Record<string, unknown>) };
                for (const [k, v] of additions.entries()) {
                    if (!(k in copy)) copy[k] = v;
                }
                return JSON.stringify(copy, null, 2);
            }
        } catch {
            // Fall through to key=value lines.
        }
    }
    const lines = trimmed ? [trimmed] : [];
    for (const [k, v] of additions.entries()) {
        lines.push(`${k}=${v}`);
    }
    return lines.join('\n');
}

function splitTopLevelArgs(argsStr: string): string[] {
    const out: string[] = [];
    let cur = '';
    let pDepth = 0;
    let bDepth = 0;
    let inStr = false;
    let quote = '';

    for (let i = 0; i < argsStr.length; i++) {
        const ch = argsStr[i]!;
        if (inStr) {
            cur += ch;
            if (ch === quote && argsStr[i - 1] !== '\\') inStr = false;
            continue;
        }
        if (ch === "'" || ch === '"') {
            inStr = true;
            quote = ch;
            cur += ch;
            continue;
        }
        if (ch === '(') pDepth++;
        else if (ch === ')') pDepth = Math.max(0, pDepth - 1);
        else if (ch === '[') bDepth++;
        else if (ch === ']') bDepth = Math.max(0, bDepth - 1);

        if (ch === ',' && pDepth === 0 && bDepth === 0) {
            out.push(cur.trim());
            cur = '';
            continue;
        }
        cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}

function unquote(s: string): string {
    const t = s.trim();
    if (
        t.length >= 2 &&
        ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"')))
    ) {
        return t.slice(1, -1);
    }
    return t;
}

function isDynamicValue(val: string): boolean {
    const v = val.trim();
    if (!v) return true;
    return v.includes('${') || v.includes('{{') || /\$\d+/.test(v) || /\.\./.test(v);
}

function isSupportedLoreDecorator(trimmedLine: string): boolean {
    if (/^@@depth\s+\d+$/i.test(trimmedLine)) return true;
    if (trimmedLine.toLowerCase() === '@@end') return true;
    if (/^@@role\s+(system|user|assistant)$/i.test(trimmedLine)) return true;
    const lower = trimmedLine.toLowerCase();
    return lower === '@@system' || lower === '@@user' || lower === '@@assistant';
}

function countRegexCaptureGroups(pattern: string): number {
    try {
        return new RegExp(`${pattern}|`).exec('')!.length - 1;
    } catch {
        return 0;
    }
}

function hasSingleQuoteApostropheEscape(luaCode: string): boolean {
    const cleaned = stripLuaComments(luaCode);
    let i = 0;
    while (i < cleaned.length) {
        const ch = cleaned[i]!;
        if (ch === '"') {
            i++;
            while (i < cleaned.length && cleaned[i] !== '"') {
                i += cleaned[i] === '\\' ? 2 : 1;
            }
            i++;
            continue;
        }
        if (ch === "'") {
            i++;
            while (i < cleaned.length && cleaned[i] !== "'") {
                if (cleaned[i] === '\\' && cleaned[i + 1] === "'") return true;
                i += cleaned[i] === '\\' ? 2 : 1;
            }
            i++;
            continue;
        }
        i++;
    }
    return false;
}

function normaliseLuaSingleQuoteEscapes(src: string): string {
    let out = '';
    let i = 0;
    const len = src.length;

    while (i < len) {
        const ch = src[i]!;
        if (ch === '-' && i + 1 < len && src[i + 1] === '-') {
            out += '--';
            i += 2;
            if (/^\[=*\[/.test(src.slice(i, i + 64))) continue;
            while (i < len && src[i] !== '\n') {
                out += src[i]!;
                i++;
            }
            continue;
        }
        if (ch === '[' && i + 1 < len && (src[i + 1] === '[' || src[i + 1] === '=')) {
            out += ch;
            i++;
            let level = 0;
            while (i < len && src[i] === '=') {
                level++;
                out += src[i]!;
                i++;
            }
            if (i < len && src[i] === '[') {
                out += src[i]!;
                i++;
            } else {
                continue;
            }
            while (i < len) {
                if (src[i] === ']') {
                    let m = 0;
                    let k = i + 1;
                    while (k < len && src[k] === '=') {
                        m++;
                        k++;
                    }
                    if (m === level && k < len && src[k] === ']') {
                        for (let p = i; p <= k; p++) out += src[p]!;
                        i = k + 1;
                        break;
                    }
                }
                out += src[i]!;
                i++;
            }
            continue;
        }
        if (ch === '"') {
            out += ch;
            i++;
            while (i < len && src[i] !== '"') {
                if (src[i] === '\\' && i + 1 < len) {
                    out += src[i]! + src[i + 1]!;
                    i += 2;
                } else {
                    out += src[i]!;
                    i++;
                }
            }
            if (i < len) {
                out += src[i]!;
                i++;
            }
            continue;
        }
        if (ch === "'") {
            let j = i + 1;
            let hasApostropheEscape = false;
            while (j < len && src[j] !== "'") {
                if (src[j] === '\\' && j + 1 < len) {
                    if (src[j + 1] === "'") hasApostropheEscape = true;
                    j += 2;
                } else {
                    j++;
                }
            }
            if (!hasApostropheEscape || j >= len) {
                for (; i <= j && i < len; i++) out += src[i]!;
                continue;
            }
            out += '"';
            i++;
            while (i < j) {
                if (src[i] === '\\' && i + 1 < len) {
                    if (src[i + 1] === "'") {
                        out += "'";
                    } else {
                        out += src[i]! + src[i + 1]!;
                    }
                    i += 2;
                } else if (src[i] === '"') {
                    out += '\\"';
                    i++;
                } else {
                    out += src[i]!;
                    i++;
                }
            }
            out += '"';
            if (i < len) i++;
            continue;
        }
        out += ch;
        i++;
    }
    return out;
}

function matchesCardAssets(rawRef: string, assets: CharacterData['additional_assets']): boolean {
    if (!assets || assets.length === 0) return false;
    const clean = rawRef.trim().replace(/\s+/g, ' ').toLowerCase();
    if (!clean) return true;

    const tryCandidate = (cand: string): boolean => {
        for (const asset of assets) {
            const val = (asset.value || '').trim().toLowerCase();
            if (!val) continue;
            if (val === cand || val.endsWith(`/${cand}`)) return true;
            const valNoExt = val.replace(/\.[^.]+$/, '');
            const candNoExt = KNOWN_MEDIA_EXT_REGEX.test(cand) ? cand.replace(/\.[^.]+$/, '') : cand;
            if (valNoExt === candNoExt) return true;
            const candNoDigits = candNoExt.replace(/\d+$/, '');
            if (candNoDigits.length >= 3 && (valNoExt === candNoDigits || val === candNoDigits)) {
                return true;
            }
            if (!cand.includes('.')) {
                const segments = valNoExt.split(/[./\\]/);
                if (segments.includes(cand)) return true;
            }
        }
        return false;
    };

    if (tryCandidate(clean)) return true;
    const fixedDot = clean.replace(/\s+\./g, '.');
    return fixedDot !== clean ? tryCandidate(fixedDot) : false;
}

function replaceRemainingRisuAttrs(text: string): string {
    if (!text) return text;
    return text
        .replace(/\bx-risu-/gi, 'skizo-')
        .replace(/\brisu-trigger\b/gi, 'skizo-trigger')
        .replace(/\brisu-btn\b/gi, 'skizo-btn')
        .replace(/\brisu-ctrl\b/gi, 'skizo-ctrl')
        .replace(/\brisu-mark\b/gi, 'skizo-mark')
        .replace(/\brisu-id\b/gi, 'skizo-id')
        .replace(/\brisu-inlay-image\b/gi, 'skizo-inlay-image')
        .replace(/\brisu-file\b/gi, 'skizo-file')
        .replace(/<risu-style\b/gi, '<skizo-style')
        .replace(/<\/risu-style>/gi, '</skizo-style>');
}

function fixPhantomAndRollExpressions(text: string): string {
    if (!text || !text.includes('${')) return text;
    let out = text;
    out = out.replace(
        /\$\{\s*bg\s*\(\s*(?:'([^']+)'|"([^"]+)")\s*\)\s*\}/gi,
        (_m, a?: string, b?: string) => `{{bg::${(a ?? b ?? '').trim()}}}`
    );
    out = out.replace(
        /\$\{\s*roll\s*\(\s*['"]?(\d+)['"]?\s*\)\s*\}/gi,
        (_m, maxStr: string) => `\${rollp(${maxStr})}`
    );
    out = out.replace(
        /\$\{\s*randint\s*\(\s*(\d+)\s*,\s*(\d+)\s*\)\s*\}/gi,
        (_m, minStr: string, maxStr: string) => {
            const min = parseInt(minStr, 10);
            const max = parseInt(maxStr, 10);
            if (min === 1 && max >= 1) return `\${rollp(${max})}`;
            if (max > min) return `\${calc(${min} + rollp(${max - min + 1}) - 1)}`;
            return String(min);
        }
    );
    return out;
}

function normalizePlainStyleTags(html: string): string {
    if (!html || !/<style\s+[^>]+>/i.test(html)) return html;
    return html.replace(/<style\s+[^>]*>/gi, '<style>');
}

export function checkSkizoCompatibility(char: CharacterData): CompatibilityReport {
    const issues: CompatibilityIssue[] = [];
    let issueSeq = 0;
    const pushIssue = (item: Omit<CompatibilityIssue, 'id'>) => {
        issues.push({ id: `compat_${++issueSeq}`, ...item });
    };

    const defaultVars = parseDefaultVars(char.default_variables);
    const writtenVars = new Set<string>(defaultVars.keys());
    const readVars = new Map<string, { fieldPath: string; line: number; inCssRange?: boolean }>();

    const recordRead = (key: string, fieldPath: string, line: number, inCssRange = false) => {
        const clean = key.trim();
        if (!clean || isDynamicValue(clean)) return;
        const prev = readVars.get(clean);
        if (!prev) {
            readVars.set(clean, { fieldPath, line, inCssRange });
        } else if (inCssRange && !prev.inCssRange) {
            prev.inCssRange = true;
        }
    };

    const recordWrite = (key: string) => {
        const clean = key.trim();
        if (clean && !isDynamicValue(clean)) writtenVars.add(clean);
    };

    interface TextTarget {
        fieldPath: string;
        text: string;
        readOnlyPrompt?: boolean;
        isEmbedding?: boolean;
    }

    const textTargets: TextTarget[] = [];
    if (char.bio_character) textTargets.push({ fieldPath: 'bio_character', text: char.bio_character });
    if (char.personality) textTargets.push({ fieldPath: 'personality', text: char.personality, readOnlyPrompt: true });
    if (char.scenario) textTargets.push({ fieldPath: 'scenario', text: char.scenario, readOnlyPrompt: true });
    if (char.initial_message) textTargets.push({ fieldPath: 'initial_message', text: char.initial_message });
    if (char.message_example) textTargets.push({ fieldPath: 'message_example', text: char.message_example, readOnlyPrompt: true });
    if (char.system_prompt) textTargets.push({ fieldPath: 'system_prompt', text: char.system_prompt, readOnlyPrompt: true });
    if (char.depth_prompt_text) textTargets.push({ fieldPath: 'depth_prompt_text', text: char.depth_prompt_text, readOnlyPrompt: true });
    if (char.global_note_replacement) textTargets.push({ fieldPath: 'global_note_replacement', text: char.global_note_replacement, readOnlyPrompt: true });
    if (char.additional_text) textTargets.push({ fieldPath: 'additional_text', text: char.additional_text, readOnlyPrompt: true });
    if (char.translator_note) textTargets.push({ fieldPath: 'translator_note', text: char.translator_note, readOnlyPrompt: true });
    if (char.background_embedding) {
        textTargets.push({
            fieldPath: 'background_embedding',
            text: char.background_embedding,
            isEmbedding: true,
        });
    }
    (char.alternate_greetings || []).forEach((g, idx) => {
        if (g) textTargets.push({ fieldPath: `alternate_greetings[${idx}]`, text: g });
    });
    (char.lore_entries || []).forEach((le, idx) => {
        if (le.prompt) {
            textTargets.push({
                fieldPath: `lore_entries[${idx}] ("${le.name || `Lore ${idx + 1}`}")`,
                text: le.prompt,
                readOnlyPrompt: true,
            });
        }
    });
    (char.regex_scripts || []).forEach((rs, idx) => {
        if (rs.modificationType === 'disabled' || rs.isEnabled === false) return;
        if (rs.outPattern) {
            textTargets.push({
                fieldPath: `regex_scripts[${idx}] ("${rs.name || `Script ${idx + 1}`}").outPattern`,
                text: rs.outPattern,
            });
        }
    });

    for (const target of textTargets) {
        const { fieldPath, text, readOnlyPrompt, isEmbedding } = target;

        const risuAttrMatch = /\b(?:x-risu-[\w-]+|risu-(?:btn|trigger|ctrl|mark|id|inlay-image|file))\b|<risu-style\b/i.exec(text);
        if (risuAttrMatch) {
            pushIssue({
                code: 'RISU_ATTR_LEFTOVER',
                severity: 'warning',
                subsystem: 'html_css',
                fieldPath,
                line: lineAt(text, risuAttrMatch.index),
                symbol: risuAttrMatch[0],
                message: `Atribut RisuAI "${risuAttrMatch[0]}" belum terkonversi ke namespace "skizo-*".`,
                suggestion: 'Konversi atribut risu-* / x-risu-* menjadi skizo-* agar dikenali DOMPurify dan event handler SkizoAI.',
                fixStrategy: 'deterministic',
            });
        }

        const styleAttrMatch = /<style\s+([^>]+)>/i.exec(text);
        if (styleAttrMatch) {
            pushIssue({
                code: 'STYLE_TAG_WITH_ATTRS',
                severity: 'error',
                subsystem: 'html_css',
                fieldPath,
                line: lineAt(text, styleAttrMatch.index),
                symbol: styleAttrMatch[0],
                message: `Tag "${styleAttrMatch[0]}" memiliki atribut, sehingga dilewati encoder CSS SkizoAI (<style> tanpa atribut wajib digunakan).`,
                suggestion: 'Ubah menjadi tag <style> polos tanpa atribut.',
                fixStrategy: 'deterministic',
            });
        }

        const braceStack: Array<{ kind: '{{' | '${' | '{'; line: number }> = [];
        for (let i = 0; i < text.length; i++) {
            const ch = text[i]!;
            const next = text[i + 1];
            if (ch === '{' && next === '{') {
                braceStack.push({ kind: '{{', line: lineAt(text, i) });
                i++;
                continue;
            }
            if (ch === '$' && next === '{') {
                braceStack.push({ kind: '${', line: lineAt(text, i) });
                i++;
                continue;
            }
            if (ch === '{') {
                braceStack.push({ kind: '{', line: lineAt(text, i) });
                continue;
            }
            if (ch === '}' && next === '}') {
                const top = braceStack[braceStack.length - 1];
                if (top?.kind === '{{') {
                    braceStack.pop();
                    i++;
                    continue;
                }
                if (top?.kind === '{' || top?.kind === '${') {
                    braceStack.pop();
                    continue;
                }
            }
            if (ch === '}') {
                const top = braceStack[braceStack.length - 1];
                if (top?.kind === '{' || top?.kind === '${') {
                    braceStack.pop();
                } else if (top?.kind === '{{') {
                    pushIssue({
                        code: 'CBS_UNBALANCED_BRACES',
                        severity: 'error',
                        subsystem: 'cbs',
                        fieldPath,
                        line: lineAt(text, i),
                        message: `Macro "{{" pada baris ${top.line} ditutup dengan satu "}" bukan "}}".`,
                        suggestion: 'Perbaiki pasangan kurung kurawal ganda "{{...}}".',
                        fixStrategy: 'ai',
                    });
                    braceStack.pop();
                }
            }
        }
        for (const leftover of braceStack) {
            if (leftover.kind === '{{' || leftover.kind === '${') {
                pushIssue({
                    code: 'CBS_UNBALANCED_BRACES',
                    severity: 'error',
                    subsystem: 'cbs',
                    fieldPath,
                    line: leftover.line,
                    symbol: leftover.kind,
                    message: `Ekspresi "${leftover.kind}" pada baris ${leftover.line} tidak memiliki kurung penutup.`,
                    suggestion: 'Tutup ekspresi macro/template agar tidak merusak evaluasi template SkizoAI.',
                    fixStrategy: 'ai',
                });
            }
        }

        for (const m of text.matchAll(/\{\{\s*([#/]?[A-Za-z_?][\w-]*)(?:::|:|\s|\}\})/g)) {
            const rawKw = (m[1] ?? '').trim();
            if (!rawKw) continue;
            const lowerKw = rawKw.toLowerCase();
            if (lowerKw.startsWith('#')) {
                const isConvertibleBlock =
                    lowerKw === '#if' ||
                    lowerKw === '#when' ||
                    lowerKw === '#each' ||
                    lowerKw === '#pure' ||
                    lowerKw === '#puredisplay' ||
                    lowerKw === '#escape';
                pushIssue({
                    code: isConvertibleBlock ? 'CBS_RAW_BLOCK_LEFTOVER' : 'CBS_UNSUPPORTED_BLOCK',
                    severity: isConvertibleBlock ? 'warning' : 'error',
                    subsystem: 'cbs',
                    fieldPath,
                    line: lineAt(text, m.index ?? 0),
                    symbol: `{{${rawKw}}}`,
                    message: isConvertibleBlock
                        ? `Blok CBS RisuAI "{{${rawKw}}}" belum dikonversi ke sintaks blok SkizoAI.`
                        : `Blok CBS RisuAI "{{${rawKw}}}" (seperti #func) tidak didukung di runtime SkizoAI.`,
                    suggestion: isConvertibleBlock
                        ? 'Jalankan konversi CBS ke template ${if}/${when}/${each} SkizoAI.'
                        : 'Tulis ulang logika blok RisuAI tersebut menggunakan fungsi template SkizoAI atau Lua.',
                    fixStrategy: isConvertibleBlock ? 'deterministic' : 'ai',
                });
                continue;
            }
            if (lowerKw.startsWith('/') || lowerKw === 'else' || lowerKw === ':else') continue;
            if (!SUPPORTED_DOUBLE_BRACE_MACROS.has(lowerKw)) {
                pushIssue({
                    code: 'CBS_RAW_MACRO_UNSUPPORTED',
                    severity: 'warning',
                    subsystem: 'cbs',
                    fieldPath,
                    line: lineAt(text, m.index ?? 0),
                    symbol: `{{${rawKw}}}`,
                    message: `Macro "{{${rawKw}}}" tidak dikenali templateParser.ts SkizoAI bila dibiarkan dalam kurung ganda.`,
                    suggestion: 'Konversi ke sintaks ${...} SkizoAI atau ganti dengan fungsi yang didukung.',
                    fixStrategy: 'deterministic',
                });
            }
        }

        const seenFnAtField = new Set<string>();
        for (const m of text.matchAll(/\$\{\s*([A-Za-z_][\w]*)\s*\(([^}]*)\)/g)) {
            const fnName = m[1] ?? '';
            const lowerFn = fnName.toLowerCase();
            const argsRaw = (m[2] ?? '').trim();
            const ln = lineAt(text, m.index ?? 0);

            if (lowerFn === 'roll' && /^['"]?\d+['"]?$/.test(argsRaw)) {
                pushIssue({
                    code: 'CBS_ROLL_NOTATION_TRAP',
                    severity: 'error',
                    subsystem: 'cbs',
                    fieldPath,
                    line: ln,
                    symbol: `\${roll(${argsRaw})}`,
                    message: `\${roll(${argsRaw})} selalu menghasilkan 0 di SkizoAI karena roll() mewajibkan format NdM (misal '1d20').`,
                    suggestion: `Ubah menjadi \${rollp(${argsRaw.replace(/['"]/g, '')})} atau \${roll('1d${argsRaw.replace(/['"]/g, '')}')}.`,
                    fixStrategy: 'deterministic',
                });
                continue;
            }

            if (lowerFn in PHANTOM_FUNCTIONS) {
                const fixStrat: FixStrategy =
                    lowerFn === 'bg' || (lowerFn === 'randint' && /^\d+\s*,\s*\d+$/.test(argsRaw))
                        ? 'deterministic'
                        : 'ai';
                pushIssue({
                    code: 'CBS_PHANTOM_FUNCTION',
                    severity: 'error',
                    subsystem: 'cbs',
                    fieldPath,
                    line: ln,
                    symbol: `\${${fnName}()}`,
                    message: `Fungsi phantom "\${${fnName}(...)}" tidak ada di funcExprParser.ts SkizoAI dan akan tampil sebagai teks mentah.`,
                    suggestion: PHANTOM_FUNCTIONS[lowerFn]!,
                    fixStrategy: fixStrat,
                });
                continue;
            }

            if (
                !SUPPORTED_FUNC_EXPR_NAMES.has(lowerFn) &&
                !CSS_FUNCTION_NAMES.has(lowerFn) &&
                !seenFnAtField.has(lowerFn)
            ) {
                seenFnAtField.add(lowerFn);
                pushIssue({
                    code: 'CBS_UNSUPPORTED_FUNCTION',
                    severity: 'error',
                    subsystem: 'cbs',
                    fieldPath,
                    line: ln,
                    symbol: `\${${fnName}()}`,
                    message: `Fungsi RisuAI "\${${fnName}(...)}" tidak diimplementasikan di runtime template SkizoAI.`,
                    suggestion: 'Ganti dengan kombinasi fungsi template SkizoAI yang valid atau pindahkan kalkulasinya ke Lua trigger.',
                    fixStrategy: 'ai',
                });
            }
        }

        const openBlocks: Array<{ name: string; line: number }> = [];
        let cursor = 0;
        while (cursor < text.length) {
            if (text[cursor] === '$' && text[cursor + 1] === '{') {
                let depth = 1;
                let j = cursor + 2;
                while (j < text.length && depth > 0) {
                    if (text[j] === '{') depth++;
                    else if (text[j] === '}') depth--;
                    if (depth > 0) j++;
                }
                if (depth === 0) {
                    const inner = text.slice(cursor + 2, j).trim();
                    const closeMatch = /^\/\s*(if|when|each)\s*(?:\(\s*\))?$/i.exec(inner);
                    if (closeMatch?.[1]) {
                        const closeName = closeMatch[1].toLowerCase();
                        const top = openBlocks[openBlocks.length - 1];
                        if (!top || top.name !== closeName) {
                            pushIssue({
                                code: 'CBS_UNCLOSED_BLOCK',
                                severity: 'error',
                                subsystem: 'cbs',
                                fieldPath,
                                line: lineAt(text, cursor),
                                symbol: `\${/${closeName}}`,
                                message: `Penutup blok "\${/${closeName}}" tidak cocok dengan pembuka blok sebelumnya.`,
                                suggestion: 'Pastikan setiap ${if}, ${when}, dan ${each} ditutup secara berurutan.',
                                fixStrategy: 'ai',
                            });
                        } else {
                            openBlocks.pop();
                        }
                    } else {
                        const openMatch = /^(if|when|each)\s*\(/i.exec(inner);
                        if (openMatch?.[1] && !/\)\s*\{[\s\S]*\}$/.test(inner)) {
                            const bName = openMatch[1].toLowerCase();
                            const parenEnd = inner.lastIndexOf(')');
                            const argsInside = parenEnd > 0 ? inner.slice(inner.indexOf('(') + 1, parenEnd) : '';
                            const topArgs = splitTopLevelArgs(argsInside);
                            const isInlineIf = bName === 'if' && topArgs.length >= 2;
                            const isInlineEach = bName === 'each' && topArgs.length >= 3;
                            if (!isInlineIf && !isInlineEach) {
                                openBlocks.push({ name: bName, line: lineAt(text, cursor) });
                            }
                        }
                    }
                    cursor = j + 1;
                    continue;
                }
            }
            cursor++;
        }
        for (const unclosed of openBlocks) {
            pushIssue({
                code: 'CBS_UNCLOSED_BLOCK',
                severity: 'error',
                subsystem: 'cbs',
                fieldPath,
                line: unclosed.line,
                symbol: `\${${unclosed.name}(...)}`,
                message: `Blok "\${${unclosed.name}(...)}" pada baris ${unclosed.line} belum memiliki penutup "\${/${unclosed.name}}".`,
                suggestion: `Tambahkan "\${/${unclosed.name}}" pada akhir konten kondisional/loop.`,
                fixStrategy: 'ai',
            });
        }

        if (readOnlyPrompt) {
            const mutMatch = /(?:\{\{\s*(?:setvar|addvar|settempvar)::|(?:\$\{\s*|\b)(?:setvar|addvar|settempvar)\s*\()/i.exec(text);
            if (mutMatch) {
                pushIssue({
                    code: 'CBS_READONLY_MUTATION',
                    severity: 'warning',
                    subsystem: 'cbs',
                    fieldPath,
                    line: lineAt(text, mutMatch.index),
                    symbol: mutMatch[0].trim(),
                    message: 'Mutasi variabel (setvar/addvar/settempvar) di dalam field prompt bersifat read-only (runVar: false) di SkizoAI sehingga diabaikan.',
                    suggestion: 'Pindahkan inisialisasi variabel ke default_variables atau ke trigger start/output/display.',
                    fixStrategy: 'ai',
                });
            }
        }

        for (const wm of text.matchAll(/\{\{\s*(?:setvar|addvar|settempvar)::?([^:}]+)/gi)) {
            if (wm[1] && !readOnlyPrompt) recordWrite(wm[1]);
        }
        for (const wm of text.matchAll(/\$\{\s*(?:setvar|addvar|settempvar|set)\s*\(\s*(?:'([^']+)'|"([^"]+)")/gi)) {
            const key = wm[1] ?? wm[2];
            if (key && !readOnlyPrompt) recordWrite(key);
        }
        for (const rm of text.matchAll(/\{\{\s*(?:getvar|var|tempvar)::?([^}:]+)\s*\}\}/gi)) {
            if (rm[1]) recordRead(rm[1], fieldPath, lineAt(text, rm.index ?? 0));
        }
        for (const rm of text.matchAll(/(?:getvar|tempvar)\s*\(\s*(?:'([^']+)'|"([^"]+)")\s*\)/gi)) {
            const key = rm[1] ?? rm[2];
            if (key) recordRead(key, fieldPath, lineAt(text, rm.index ?? 0));
        }

        for (const sm of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
            const css = sm[1] ?? '';
            const styleStart = sm.index ?? 0;

            if (/(?:^|\}|\s)(?:body|html)\s*\{[^}]*\b(?:background|display\s*:\s*flex|justify-content|align-items|(?:min-)?height\s*:\s*100vh|padding|margin)\b/i.test(css)) {
                pushIssue({
                    code: 'CSS_STRIPPED_BODY_PROP',
                    severity: 'warning',
                    subsystem: 'html_css',
                    fieldPath,
                    line: lineAt(text, styleStart),
                    symbol: 'body / html',
                    message: 'CSS menargetkan selector body/html dengan properti layout/background yang otomatis dihapus oleh cssProcessor.ts SkizoAI.',
                    suggestion: 'Pindahkan styling background, flex, padding, dan margin dari body/html ke wrapper class seperti .hud-root.',
                    fixStrategy: 'ai',
                });
            }

            const rangeRe = /(?:getvar|get)\s*\(\s*(?:'([^']+)'|"([^"]+)")\s*\)\s*(<=|>=|<|>)|(<=|>=|<|>)\s*(?:getvar|get)\s*\(\s*(?:'([^']+)'|"([^"]+)")\s*\)/gi;
            for (const cm of css.matchAll(rangeRe)) {
                const varKey = (cm[1] ?? cm[2] ?? cm[5] ?? cm[6] ?? '').trim();
                const op = cm[3] ?? cm[4] ?? '<=';
                if (!varKey) continue;
                recordRead(varKey, fieldPath, lineAt(text, styleStart + (cm.index ?? 0)), true);
                const defVal = defaultVars.get(varKey);
                if (defVal === undefined || defVal === '' || defVal === '0') {
                    pushIssue({
                        code: 'CSS_MODE_ZERO_TRAP',
                        severity: 'error',
                        subsystem: 'html_css',
                        fieldPath,
                        line: lineAt(text, styleStart + (cm.index ?? 0)),
                        symbol: varKey,
                        message: `Variabel "${varKey}" dibandingkan dengan "${op}" di dalam <style> saat nilainya kosong atau "0". Di SkizoAI (_cssMode: true), nilai "0"/kosong diubah menjadi "null" sehingga perbandingan range selalu bernilai false.`,
                        suggestion: `Gunakan fungsi lt/lte/gt/gte(getvar('${varKey}'), ...), tambahkan pengecekan equal(getvar('${varKey}'), 0), atau beri nilai awal non-nol di default_variables.`,
                        fixStrategy: 'ai',
                    });
                }
            }
        }

        if (isEmbedding) {
            const noStyle = stripStyleBlocks(text);
            const btnInBg = /<button\b|\b(?:risu|skizo|halu)-(?:btn|trigger)\s*=|\$\{\s*button\s*\(/i.exec(noStyle);
            if (btnInBg) {
                pushIssue({
                    code: 'BG_EMBED_INTERACTIVE_BUTTON',
                    severity: 'error',
                    subsystem: 'html_css',
                    fieldPath,
                    line: lineAt(noStyle, btnInBg.index),
                    symbol: btnInBg[0],
                    message: 'Tombol interaktif di dalam background_embedding tidak bisa diklik di SkizoAI karena dirender di dalam container pointer-events-none tanpa click listener.',
                    suggestion: 'Pindahkan HTML tombol/HUD interaktif ke greeting, outPattern regex modify_display, atau Lua editDisplay.',
                    fixStrategy: 'ai',
                });
            }

            const dataAttrMatch = /\bdata-(?!skizo-style)[a-zA-Z0-9_-]+\s*=/i.exec(noStyle);
            if (dataAttrMatch) {
                pushIssue({
                    code: 'BG_EMBED_DISALLOWED_HTML',
                    severity: 'warning',
                    subsystem: 'html_css',
                    fieldPath,
                    line: lineAt(noStyle, dataAttrMatch.index),
                    symbol: dataAttrMatch[0],
                    message: `Atribut "${dataAttrMatch[0]}" di background_embedding akan dihapus DOMPurify SkizoAI (ALLOW_DATA_ATTR: false).`,
                    suggestion: 'Gunakan class atau id biasa untuk styling di background_embedding, atau pindahkan elemen ke pesan chat.',
                    fixStrategy: 'ai',
                });
            }

            const strippedTags = new Set<string>();
            for (const tm of noStyle.matchAll(/<([a-zA-Z][a-zA-Z0-9-]*)\b/g)) {
                const tagName = (tm[1] ?? '').toLowerCase();
                if (!BG_EMBED_ALLOWED_TAGS.has(tagName) && !strippedTags.has(tagName)) {
                    strippedTags.add(tagName);
                    pushIssue({
                        code: 'BG_EMBED_DISALLOWED_HTML',
                        severity: 'warning',
                        subsystem: 'html_css',
                        fieldPath,
                        line: lineAt(noStyle, tm.index ?? 0),
                        symbol: `<${tagName}>`,
                        message: `Tag HTML "<${tagName}>" di background_embedding tidak masuk allowlist DOMPurify background SkizoAI dan akan dihapus saat render.`,
                        suggestion: 'Ganti dengan <div>/<span> di background_embedding atau pindahkan komponen ke pesan chat (modify_display).',
                        fixStrategy: 'ai',
                    });
                }
            }
        }
    }

    (char.regex_scripts || []).forEach((rs, idx) => {
        const label = `regex_scripts[${idx}] ("${rs.name || `Script ${idx + 1}`}")`;
        if (rs.modificationType === 'disabled' || rs.isEnabled === false) return;

        if (rs.modificationType === 'modify_output') {
            const looksVisualHtml = /<(?:div|span|style|table|img|details|section|button|svg)\b|\bskizo-|\bclass\s*=/i.test(
                rs.outPattern || ''
            );
            pushIssue({
                code: 'REGEX_MODIFY_OUTPUT_UNUSED',
                severity: looksVisualHtml ? 'error' : 'warning',
                subsystem: 'regex',
                fieldPath: label,
                symbol: 'modify_output',
                message: `Script memakai modificationType "modify_output" yang TIDAK dieksekusi di SkizoAI (chat.service.ts menyimpan respons mentah AI).`,
                suggestion: looksVisualHtml
                    ? 'Ubah modificationType menjadi "modify_display" agar HTML/CSS tetap dirender di pesan chat.'
                    : 'Ubah ke "modify_display" untuk tampilan UI, "modify_request" untuk memfilter konteks AI, atau pindahkan ekstraksi state ke Lua onOutput.',
                fixStrategy: looksVisualHtml ? 'deterministic' : 'ai',
            });
        }

        const outMarker = /^\s*@@\s*(move_top|move_bottom|inject|repeat_back)\b/.exec(rs.outPattern || '');
        if (outMarker) {
            pushIssue({
                code: 'REGEX_RISU_POSITION_MARKER',
                severity: 'info',
                subsystem: 'regex',
                fieldPath: label,
                symbol: `@@${outMarker[1]}`,
                message: `Prefix RisuAI "@@${outMarker[1]}" ditemukan di outPattern.`,
                suggestion: `Pindahkan ke field flags sebagai "<${outMarker[1]}>" agar format bersih.`,
                fixStrategy: 'deterministic',
            });
        }

        const flagStr = rs.flags || '';
        const hasCbsFlag = /<\s*cbs\s*>/i.test(flagStr);
        if (!hasCbsFlag && (/\{\{[^{}]+\}\}/.test(rs.inPattern || '') || /\$\{[^{}]+\}/.test(rs.inPattern || ''))) {
            pushIssue({
                code: 'REGEX_MISSING_CBS_FLAG',
                severity: 'warning',
                subsystem: 'regex',
                fieldPath: label,
                symbol: '<cbs>',
                message: 'inPattern menggunakan ekspresi CBS/template tanpa flag "<cbs>", sehingga dicocokkan sebagai teks literal.',
                suggestion: 'Tambahkan "<cbs>" pada flags script regex ini.',
                fixStrategy: 'deterministic',
            });
        }

        for (const cm of flagStr.matchAll(/<([^>]+)>/g)) {
            const tag = (cm[1] ?? '').trim().toLowerCase();
            if (!VALID_CUSTOM_REGEX_FLAGS.has(tag) && !/^order\s+-?\d+$/.test(tag)) {
                pushIssue({
                    code: 'REGEX_UNKNOWN_CUSTOM_FLAG',
                    severity: 'warning',
                    subsystem: 'regex',
                    fieldPath: label,
                    symbol: `<${tag}>`,
                    message: `Custom flag "<${tag}>" tidak dikenali oleh regexProcessor.ts SkizoAI.`,
                    suggestion: 'Gunakan hanya <move_top>, <move_bottom>, <inject>, <repeat_back>, <order N>, <cbs>, atau <no_end_nl>.',
                    fixStrategy: 'deterministic',
                });
            }
        }

        const nativePart = flagStr.replace(/<[^>]*>/g, '');
        const invalidNative = [...nativePart].filter((c) => !VALID_NATIVE_REGEX_FLAGS.has(c) && !/\s/.test(c));
        if (invalidNative.length > 0) {
            pushIssue({
                code: 'REGEX_INVALID_FLAGS',
                severity: 'warning',
                subsystem: 'regex',
                fieldPath: label,
                symbol: invalidNative.join(''),
                message: `Karakter flag regex "${invalidNative.join('')}" tidak valid di JavaScript RegExp.`,
                suggestion: 'Bersihkan flag menjadi kombinasi g, i, m, s, u, y, d.',
                fixStrategy: 'deterministic',
            });
        }

        if (rs.inPattern && rs.inPattern.trim()) {
            const cleanFlags = [...new Set([...nativePart].filter((c) => VALID_NATIVE_REGEX_FLAGS.has(c)))].join('') || 'g';
            try {
                new RegExp(rs.inPattern, cleanFlags);
                const groupCount = countRegexCaptureGroups(rs.inPattern);
                for (const bm of (rs.outPattern || '').matchAll(/(?<!\$)\$(\d{1,2})/g)) {
                    const refNum = parseInt(bm[1] ?? '0', 10);
                    if (refNum > groupCount && !(refNum >= 10 && Math.floor(refNum / 10) <= groupCount)) {
                        pushIssue({
                            code: 'REGEX_OUT_OF_RANGE_BACKREF',
                            severity: 'warning',
                            subsystem: 'regex',
                            fieldPath: label,
                            symbol: `$${refNum}`,
                            message: `outPattern memanggil capture group "$${refNum}", tetapi inPattern hanya memiliki ${groupCount} capture group.`,
                            suggestion: 'Sesuaikan nomor capture group ($1, $2, ...) atau escape tanda dolar sebagai "$$".',
                            fixStrategy: 'ai',
                        });
                        break;
                    }
                }
            } catch (err) {
                pushIssue({
                    code: 'REGEX_COMPILE_ERROR',
                    severity: 'error',
                    subsystem: 'regex',
                    fieldPath: label,
                    message: `inPattern gagal dikompilasi sebagai JS RegExp: ${err instanceof Error ? err.message : 'invalid pattern'}.`,
                    suggestion: 'Perbaiki sintaks regular expression agar valid di engine JavaScript.',
                    fixStrategy: 'ai',
                });
            }

            if (/\([^()]*[+*][^()]*\)[+*]/.test(rs.inPattern)) {
                pushIssue({
                    code: 'REGEX_REDOS_RISK',
                    severity: 'warning',
                    subsystem: 'regex',
                    fieldPath: label,
                    message: 'inPattern memiliki nested quantifier berisiko catastrophic backtracking (ReDoS) saat merender pesan.',
                    suggestion: 'Ganti wildcard bersarang dengan karakter kelas spesifik seperti [^<]+.',
                    fixStrategy: 'ai',
                });
            }
        }
    });

    const triggers = char.trigger_scripts || [];
    const luaTriggers: Array<{ index: number; script: TriggerScript; code: string }> = [];
    const v2Triggers: Array<{ index: number; script: TriggerScript }> = [];

    triggers.forEach((ts, idx) => {
        const effects = ts.effect || [];
        const luaEff = effects.find((e) => e.type === 'triggerlua' || e.type === 'triggercode');
        if (luaEff) {
            luaTriggers.push({ index: idx, script: ts, code: luaEff.code || '' });
        } else if (effects.length > 0) {
            v2Triggers.push({ index: idx, script: ts });
        }
    });

    if (luaTriggers.length > 0 && v2Triggers.length > 0) {
        pushIssue({
            code: 'TRIGGER_MIXED_MODES',
            severity: 'error',
            subsystem: 'triggers',
            fieldPath: 'trigger_scripts',
            message: `Karakter mencampur ${luaTriggers.length} script Lua dan ${v2Triggers.length} trigger V2. SkizoAI mewajibkan satu mode eksklusif (Lua saja atau V2 saja).`,
            suggestion: 'Konversi seluruh trigger V2 ke dalam satu script Lua terpadu.',
            fixStrategy: 'ai',
        });
    }

    if (luaTriggers.length > 1) {
        pushIssue({
            code: 'LUA_MULTIPLE_SCRIPTS',
            severity: 'warning',
            subsystem: 'lua',
            fieldPath: 'trigger_scripts',
            message: `Terdapat ${luaTriggers.length} script triggerlua terpisah. Di SkizoAI, runLuaButtonTrigger hanya mengeksekusi script Lua pertama yang mendefinisikan onButtonClick.`,
            suggestion: 'Gabungkan semua blok kode Lua menjadi satu script triggerlua tunggal.',
            fixStrategy: 'deterministic',
        });
    }

    const combinedLuaCode = luaTriggers.map((l) => l.code).join('\n\n');
    const strippedLua = combinedLuaCode ? stripLuaComments(combinedLuaCode) : '';
    const luaGlobalFns = new Set<string>();

    if (combinedLuaCode) {
        const luaLabel = luaTriggers.length === 1 ? `trigger_scripts[${luaTriggers[0]!.index}] (Lua)` : 'trigger_scripts (Lua)';

        for (const fm of strippedLua.matchAll(/(?:^|[\n;])[ \t]*function[ \t]+([A-Za-z_]\w*)[ \t]*\(/g)) {
            if (fm[1]) luaGlobalFns.add(fm[1]);
        }
        for (const fm of strippedLua.matchAll(/(?:^|[\n;])[ \t]*([A-Za-z_]\w*)[ \t]*=[ \t]*(?:async[ \t]*\([ \t]*)?function\b/g)) {
            if (fm[1]) luaGlobalFns.add(fm[1]);
        }

        for (const wm of strippedLua.matchAll(/\b(?:setChatVar|writeChatVar|setState|writeState)\s*\(\s*[^,)]+,\s*(?:'([^']+)'|"([^"]+)")/g)) {
            const k = wm[1] ?? wm[2];
            if (k) recordWrite(k);
        }
        for (const wm of strippedLua.matchAll(/\bctx\.(?:set|setVar)\s*\(\s*(?:'([^']+)'|"([^"]+)")/g)) {
            const k = wm[1] ?? wm[2];
            if (k) recordWrite(k);
        }
        for (const rm of strippedLua.matchAll(/\b(?:getChatVar|readChatVar|getState|readState)\s*\(\s*[^,)]+,\s*(?:'([^']+)'|"([^"]+)")/g)) {
            const k = rm[1] ?? rm[2];
            if (k) recordRead(k, luaLabel, lineAt(strippedLua, rm.index ?? 0));
        }

        for (const sm of strippedLua.matchAll(/\b(getState|readState|setState|writeState)\s*\(\s*[^,)]+,\s*(?:'([^']+)'|"([^"]+)")/g)) {
            const api = sm[1]!;
            const key = (sm[2] ?? sm[3] ?? '').trim();
            if (key.startsWith('__') || key.startsWith('cv_')) {
                pushIssue({
                    code: 'VAR_STATE_PREFIX_TRAP',
                    severity: 'warning',
                    subsystem: 'variables',
                    fieldPath: luaLabel,
                    line: lineAt(strippedLua, sm.index ?? 0),
                    symbol: key,
                    message: `${api}() dipanggil dengan key berprefix "${key}", padahal SkizoAI otomatis menambahkan prefix "__" dan "cv_".`,
                    suggestion: `Gunakan nama key dasar tanpa prefix pada ${api}(), atau gunakan getChatVar/setChatVar untuk key eksak.`,
                    fixStrategy: 'ai',
                });
            }
        }

        for (const lm of strippedLua.matchAll(/\blistenEdit\s*\(\s*['"]([^'"]+)['"]/g)) {
            const mode = lm[1] ?? '';
            if (mode === 'editInput' || mode === 'editOutput' || mode === 'editRequest') {
                pushIssue({
                    code: 'LUA_UNWIRED_LISTEN_EDIT',
                    severity: 'error',
                    subsystem: 'lua',
                    fieldPath: luaLabel,
                    line: lineAt(strippedLua, lm.index ?? 0),
                    symbol: `listenEdit('${mode}')`,
                    message: `listenEdit('${mode}', ...) tidak dipanggil oleh pipeline chat SkizoAI (hanya 'editDisplay' yang aktif).`,
                    suggestion:
                        mode === 'editInput'
                            ? 'Ubah menjadi global function onInput(id) dan mutasi pesan terakhir via getChat/setChat.'
                            : mode === 'editOutput'
                              ? 'Ubah menjadi global function onOutput(id) atau gunakan regex modify_display.'
                              : 'Pindahkan transformasi konteks request ke regex modify_request atau lorebook.',
                    fixStrategy: 'ai',
                });
            }
        }

        const editDisplayMatch = /\blistenEdit\s*\(\s*['"]editDisplay['"]/.exec(strippedLua);
        if (editDisplayMatch) {
            const safeApiRegex = new RegExp(`\\b(${SAFE_ONLY_LUA_APIS.join('|')})\\s*\\(|\\bctx\\.send\\s*\\(`, 'g');
            const afterEditDisplay = strippedLua.slice(editDisplayMatch.index, Math.min(strippedLua.length, editDisplayMatch.index + 3000));
            const hit = safeApiRegex.exec(afterEditDisplay);
            if (hit) {
                pushIssue({
                    code: 'LUA_SAFE_API_IN_DISPLAY',
                    severity: 'warning',
                    subsystem: 'lua',
                    fieldPath: luaLabel,
                    line: lineAt(strippedLua, editDisplayMatch.index + hit.index),
                    symbol: hit[1] ?? 'ctx.send',
                    message: `API "${hit[1] ?? 'ctx.send'}()" terdeteksi di area editDisplay; SkizoAI memblokir mutasi chat, dialog, dan LLM selama fase render display.`,
                    suggestion: 'Pindahkan mutasi chat/alert/LLM ke onOutput atau onButtonClick; di editDisplay hanya gunakan pembacaan state, setChatVar/setState, atau setBackgroundEmbedding.',
                    fixStrategy: 'ai',
                });
            }
        }

        const definesSetFullChat = /\bfunction\s+setFullChat\s*\(|\bsetFullChat\s*=\s*function\b/.test(strippedLua);
        if (!definesSetFullChat) {
            const sfcMatch = /\bsetFullChat\s*\(/.exec(strippedLua);
            if (sfcMatch) {
                pushIssue({
                    code: 'LUA_SET_FULL_CHAT_UNDEFINED',
                    severity: 'error',
                    subsystem: 'lua',
                    fieldPath: luaLabel,
                    line: lineAt(strippedLua, sfcMatch.index),
                    symbol: 'setFullChat',
                    message: 'Fungsi host setFullChat() tidak ada di Lua engine SkizoAI (hanya setFullChatMain(id, jsonStr) yang tersedia).',
                    suggestion: 'Ganti setFullChat(id, tbl) menjadi setFullChatMain(id, json.encode(tbl)).',
                    fixStrategy: 'deterministic',
                });
            }
        }

        const stdMatch = /\b(io|os|package|debug)\s*\.\s*[A-Za-z_]\w*|\b(dofile|loadfile|require)\s*\(/.exec(strippedLua);
        if (stdMatch) {
            const libName = stdMatch[1] ?? stdMatch[2] ?? 'stdlib';
            pushIssue({
                code: 'LUA_BANNED_STDLIB',
                severity: 'error',
                subsystem: 'lua',
                fieldPath: luaLabel,
                line: lineAt(strippedLua, stdMatch.index),
                symbol: libName,
                message: `Library Lua "${libName}" dinonaktifkan pada sandbox wasmoon SkizoAI.`,
                suggestion: 'Gunakan hanya library standar aman (base, string, table, math, utf8, coroutine, json) dan fungsi host SkizoAI.',
                fixStrategy: 'ai',
            });
        }

        if (hasSingleQuoteApostropheEscape(combinedLuaCode)) {
            pushIssue({
                code: 'LUA_SINGLE_QUOTE_ESCAPE',
                severity: 'warning',
                subsystem: 'lua',
                fieldPath: luaLabel,
                symbol: "\\'",
                message: "Terdapat escape apostrof (\\') di dalam string kutip tunggal Lua yang dapat gagal di parser wasmoon 5.4.",
                suggestion: 'Ubah string kutip tunggal yang memuat apostrof menjadi string kutip ganda ("...").',
                fixStrategy: 'deterministic',
            });
        }
    }

    const v2ManualNames = new Set<string>();
    for (const { index, script } of v2Triggers) {
        const label = `trigger_scripts[${index}] ("${script.comment || 'V2 Trigger'}")`;
        if (script.type === 'manual' && script.comment) {
            v2ManualNames.add(script.comment);
        }
        for (const cond of script.conditions || []) {
            if ((cond.type === 'var' || cond.type === 'exists') && cond.var) {
                recordRead(cond.var, label, 1);
            }
        }
        for (const eff of script.effect || []) {
            const rawType = eff.type || '';
            const strippedType = rawType.startsWith('v2') ? rawType.slice(2) : rawType;
            if (eff.var) recordWrite(eff.var);
            if (eff.outputVar) recordWrite(eff.outputVar);
            if (!SUPPORTED_V2_EFFECTS.has(rawType) && !SUPPORTED_V2_EFFECTS.has(strippedType)) {
                pushIssue({
                    code: 'V2_UNSUPPORTED_EFFECT',
                    severity: 'error',
                    subsystem: 'triggers',
                    fieldPath: label,
                    symbol: rawType,
                    message: `Efek trigger V2 "${rawType}" tidak terdaftar di EffectDispatcher SkizoAI.`,
                    suggestion: 'Ganti dengan efek V2 yang didukung SkizoAI atau konversi ke fungsi Lua.',
                    fixStrategy: 'ai',
                });
            }
        }
    }

    let interactiveButtonCount = 0;
    const buttonScanSources: Array<{ fieldPath: string; text: string }> = [
        { fieldPath: 'initial_message', text: stripStyleBlocks(char.initial_message || '') },
        ...(char.alternate_greetings || []).map((g, i) => ({
            fieldPath: `alternate_greetings[${i}]`,
            text: stripStyleBlocks(g || ''),
        })),
        ...(char.regex_scripts || [])
            .filter((r) => r.modificationType !== 'disabled' && r.isEnabled !== false)
            .map((r, i) => ({
                fieldPath: `regex_scripts[${i}] ("${r.name}")`,
                text: stripStyleBlocks(r.outPattern || ''),
            })),
    ];

    const hasOnButtonClick = luaGlobalFns.has('onButtonClick');
    const seenButtons = new Set<string>();

    for (const src of buttonScanSources) {
        for (const bm of src.text.matchAll(/\b(?:risu|skizo|halu)-(btn|trigger)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
            const kind = (bm[1] ?? 'btn').toLowerCase();
            const targetName = (bm[2] ?? bm[3] ?? '').trim();
            if (!targetName || isDynamicValue(targetName)) continue;
            interactiveButtonCount++;
            const key = `${kind}:${targetName}`;
            if (seenButtons.has(key)) continue;
            seenButtons.add(key);

            if (kind === 'btn') {
                const handled =
                    luaTriggers.length > 0 &&
                    (luaGlobalFns.has(targetName) || (hasOnButtonClick && strippedLua.includes(targetName)));
                if (!handled && luaTriggers.length === 0) {
                    pushIssue({
                        code: 'BUTTON_UNHANDLED',
                        severity: 'error',
                        subsystem: 'triggers',
                        fieldPath: src.fieldPath,
                        line: lineAt(src.text, bm.index ?? 0),
                        symbol: targetName,
                        message: `Tombol skizo-btn="${targetName}" tidak memiliki script Lua handler (onButtonClick / fungsi global).`,
                        suggestion: `Tambahkan handler untuk "${targetName}" di Lua trigger atau ubah ke skizo-trigger manual.`,
                        fixStrategy: 'ai',
                    });
                }
            } else {
                const handledV2 = v2ManualNames.has(targetName);
                const handledLua =
                    luaTriggers.length > 0 &&
                    (luaGlobalFns.has(targetName) || (hasOnButtonClick && strippedLua.includes(targetName)));
                if (!handledV2 && !handledLua) {
                    pushIssue({
                        code: 'TRIGGER_UNHANDLED',
                        severity: 'warning',
                        subsystem: 'triggers',
                        fieldPath: src.fieldPath,
                        line: lineAt(src.text, bm.index ?? 0),
                        symbol: targetName,
                        message: `Tombol trigger "${targetName}" tidak cocok dengan nama V2 manual trigger maupun fungsi Lua mana pun.`,
                        suggestion: `Buat trigger manual bernama "${targetName}" atau tambahkan cabang "${targetName}" pada onButtonClick Lua.`,
                        fixStrategy: 'ai',
                    });
                }
            }
        }

        for (const bm of src.text.matchAll(/\$\{\s*button\s*\(([^)]+)\)\s*\}/gi)) {
            const args = splitTopLevelArgs(bm[1] ?? '');
            const targetName = unquote(args[1] ?? '');
            if (!targetName || isDynamicValue(targetName)) continue;
            interactiveButtonCount++;
            const key = `trigger:${targetName}`;
            if (seenButtons.has(key)) continue;
            seenButtons.add(key);
            const handled =
                v2ManualNames.has(targetName) ||
                (luaTriggers.length > 0 &&
                    (luaGlobalFns.has(targetName) || (hasOnButtonClick && strippedLua.includes(targetName))));
            if (!handled) {
                pushIssue({
                    code: 'TRIGGER_UNHANDLED',
                    severity: 'warning',
                    subsystem: 'triggers',
                    fieldPath: src.fieldPath,
                    line: lineAt(src.text, bm.index ?? 0),
                    symbol: targetName,
                    message: `Ekspresi \${button(..., '${targetName}')} memanggil trigger "${targetName}" yang belum memiliki handler Lua/V2.`,
                    suggestion: `Tambahkan fungsi Lua "${targetName}(id)" atau V2 manual trigger dengan nama "${targetName}".`,
                    fixStrategy: 'ai',
                });
            }
        }
    }

    let alwaysActiveLoreTokens = 0;
    (char.lore_entries || []).forEach((entry, idx) => {
        const label = `lore_entries[${idx}] ("${entry.name || `Lore ${idx + 1}`}")`;
        if (entry.always_active) {
            alwaysActiveLoreTokens += estimateTokens(entry.prompt);
        }
        if (entry.selective) {
            pushIssue({
                code: 'LORE_SELECTIVE_UNSUPPORTED',
                severity: 'warning',
                subsystem: 'lorebook',
                fieldPath: label,
                symbol: 'selective: true',
                message: 'Mode selective (secondary key AND) tidak diimplementasikan di SkizoAI; semua activation_keys dievaluasi sebagai OR.',
                suggestion: 'Nonaktifkan selective (false) atau gabungkan kata kunci spesifik menggunakan use_regex: true.',
                fixStrategy: 'deterministic',
            });
        }
        if (entry.use_regex && entry.activation_keys.trim()) {
            for (const rawKey of entry.activation_keys.split(',').map((k) => k.trim()).filter(Boolean)) {
                try {
                    new RegExp(rawKey, 'i');
                } catch {
                    pushIssue({
                        code: 'LORE_INVALID_REGEX',
                        severity: 'error',
                        subsystem: 'lorebook',
                        fieldPath: label,
                        symbol: rawKey,
                        message: `Regex activation_keys "${rawKey}" tidak valid dan akan dilewati saat pencocokan lorebook.`,
                        suggestion: 'Perbaiki pola regex atau matikan use_regex untuk pencocokan kata biasa.',
                        fixStrategy: 'ai',
                    });
                }
            }
        }
        const lines = (entry.prompt || '').split(/\r?\n/);
        lines.forEach((lnText, li) => {
            const trimmed = lnText.trim();
            if (trimmed.startsWith('@@') && !isSupportedLoreDecorator(trimmed)) {
                pushIssue({
                    code: 'LORE_UNSUPPORTED_DECORATOR',
                    severity: 'warning',
                    subsystem: 'lorebook',
                    fieldPath: label,
                    line: li + 1,
                    symbol: trimmed.split(/\s+/)[0] ?? trimmed,
                    message: `Decorator RisuAI "${trimmed}" tidak didukung SkizoAI dan akan bocor mentah ke dalam prompt AI.`,
                    suggestion: 'Hapus decorator tersebut (SkizoAI hanya mendukung @@depth N, @@end, @@role, @@system, @@user, @@assistant).',
                    fixStrategy: 'deterministic',
                });
            }
        });
    });

    let missingAssetCount = 0;
    const seenMissingAssets = new Set<string>();
    const assetScanTargets: Array<{ fieldPath: string; text: string }> = [
        { fieldPath: 'initial_message', text: char.initial_message || '' },
        { fieldPath: 'background_embedding', text: char.background_embedding || '' },
        ...(char.alternate_greetings || []).map((g, i) => ({ fieldPath: `alternate_greetings[${i}]`, text: g || '' })),
        ...(char.regex_scripts || [])
            .filter((r) => r.modificationType !== 'disabled' && r.isEnabled !== false)
            .map((r, i) => ({ fieldPath: `regex_scripts[${i}] ("${r.name}")`, text: r.outPattern || '' })),
    ];

    for (const src of assetScanTargets) {
        if (!src.text) continue;
        const candidates: Array<{ ref: string; index: number }> = [];
        for (const m of src.text.matchAll(/\{\{\s*(?:img|image|raw|path|asset|bg|audio|video|emotion)::([^}]+?)\s*\}\}/gi)) {
            if (m[1]) candidates.push({ ref: m[1], index: m.index ?? 0 });
        }
        for (const m of src.text.matchAll(/<img\b[^>]*\b(?:src|cmd)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
            const r = m[1] ?? m[2];
            if (r) candidates.push({ ref: r, index: m.index ?? 0 });
        }
        for (const m of src.text.matchAll(/\$\{\s*(?:image|img|audio|bgm|video|asset)\s*\(\s*(?:'([^']+)'|"([^"]+)")\s*\)\s*\}/gi)) {
            const r = m[1] ?? m[2];
            if (r) candidates.push({ ref: r, index: m.index ?? 0 });
        }
        for (const cand of candidates) {
            const cleanRef = cand.ref.trim();
            if (
                !cleanRef ||
                isDynamicValue(cleanRef) ||
                /^(?:https?:\/\/|\/\/|\/|data:|blob:|#|javascript:)/i.test(cleanRef)
            ) {
                continue;
            }
            if (!matchesCardAssets(cleanRef, char.additional_assets)) {
                const dedupe = cleanRef.toLowerCase();
                if (seenMissingAssets.has(dedupe)) continue;
                seenMissingAssets.add(dedupe);
                missingAssetCount++;
                pushIssue({
                    code: 'ASSET_MISSING',
                    severity: 'warning',
                    subsystem: 'assets',
                    fieldPath: src.fieldPath,
                    line: lineAt(src.text, cand.index),
                    symbol: cleanRef,
                    message: `Referensi asset "${cleanRef}" tidak ditemukan di daftar additional_assets kartu.`,
                    suggestion: 'Pastikan file asli (.charx / .png) menyertakan asset tersebut atau sesuaikan nama key asset.',
                    fixStrategy: 'manual',
                });
            }
        }
    }

    for (const [varName, info] of readVars.entries()) {
        if (writtenVars.has(varName)) continue;
        if (varName.startsWith('_tv_')) continue;
        pushIssue({
            code: 'VAR_UNINITIALIZED',
            severity: 'warning',
            subsystem: 'variables',
            fieldPath: info.fieldPath,
            line: info.line,
            symbol: varName,
            message: `Variabel "${varName}" dibaca pada ${info.fieldPath} tetapi belum memiliki nilai awal di default_variables maupun penulisan trigger.`,
            suggestion: `Tambahkan inisialisasi "${varName}=${info.inCssRange ? '1' : '0'}" ke default_variables.`,
            fixStrategy: 'deterministic',
        });
    }

    const basePromptTokens =
        estimateTokens(char.personality) +
        estimateTokens(char.scenario) +
        estimateTokens(char.message_example) +
        estimateTokens(char.system_prompt) +
        estimateTokens(char.depth_prompt_text) +
        estimateTokens(char.global_note_replacement) +
        estimateTokens(char.additional_text) +
        estimateTokens(char.translator_note);
    const totalPromptTokens = basePromptTokens + alwaysActiveLoreTokens;

    if (totalPromptTokens > 4000) {
        pushIssue({
            code: 'PROMPT_BUDGET_HIGH',
            severity: 'info',
            subsystem: 'lorebook',
            fieldPath: 'personality / lore_entries',
            symbol: `~${totalPromptTokens} tokens`,
            message: `Estimasi konsumsi konteks awal mencapai ~${totalPromptTokens} token (prompt dasar: ${basePromptTokens}, lore selalu aktif: ${alwaysActiveLoreTokens}).`,
            suggestion: 'Ubah lore situasional menjadi keyword-triggered (always_active: false) agar ruang memori percakapan tetap lega.',
            fixStrategy: 'manual',
        });
    }

    const errorCount = issues.filter((i) => i.severity === 'error').length;
    const warningCount = issues.filter((i) => i.severity === 'warning').length;
    const infoCount = issues.filter((i) => i.severity === 'info').length;
    const deterministicFixableCount = issues.filter((i) => i.fixStrategy === 'deterministic').length;
    const aiFixableCount = issues.filter((i) => i.fixStrategy === 'ai').length;

    // Formula skor: 100 dikurangi 12 poin per error dan 4 poin per warning, dibatasi 0..100.
    const rawScore = 100 - errorCount * 12 - warningCount * 4;
    const score = Math.max(0, Math.min(100, rawScore));

    return {
        score,
        compatible: errorCount === 0,
        errorCount,
        warningCount,
        infoCount,
        deterministicFixableCount,
        aiFixableCount,
        issues,
        stats: {
            totalPromptTokens,
            alwaysActiveLoreTokens,
            trackedVariables: new Set([...writtenVars, ...readVars.keys()]).size,
            regexCount: char.regex_scripts?.length ?? 0,
            triggerCount: char.trigger_scripts?.length ?? 0,
            loreCount: char.lore_entries?.length ?? 0,
            assetCount: char.additional_assets?.length ?? 0,
            missingAssetCount,
            interactiveButtonCount,
        },
    };
}

function cleanFieldDeterministically(text: string): string {
    if (!text) return text;
    let next = convertCBStoTemplate(text);
    next = replaceRemainingRisuAttrs(next);
    next = fixPhantomAndRollExpressions(next);
    next = normalizePlainStyleTags(next);
    return next;
}

export function applyDeterministicFixes(char: CharacterData): {
    fixed: CharacterData;
    changes: FixChangeRecord[];
} {
    const changes: FixChangeRecord[] = [];
    let changeSeq = 0;

    const recordChange = (fieldPath: string, summary: string, before: string, after: string) => {
        if (before === after) return;
        changes.push({
            id: `det_${++changeSeq}`,
            fieldPath,
            summary,
            before,
            after,
            source: 'deterministic',
        });
    };

    const nextChar: CharacterData = structuredClone(char);

    const stringKeys: Array<keyof CharacterData> = [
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
    ];

    for (const key of stringKeys) {
        const val = nextChar[key];
        if (typeof val === 'string' && val.length > 0) {
            const updated = cleanFieldDeterministically(val);
            if (updated !== val) {
                recordChange(
                    String(key),
                    'Normalisasi sintaks CBS, atribut skizo-*, fungsi roll/bg, dan tag <style>.',
                    val,
                    updated
                );
                (nextChar as unknown as Record<string, unknown>)[key] = updated;
            }
        }
    }

    if (Array.isArray(nextChar.alternate_greetings)) {
        nextChar.alternate_greetings = nextChar.alternate_greetings.map((greeting, idx) => {
            const updated = cleanFieldDeterministically(greeting);
            if (updated !== greeting) {
                recordChange(
                    `alternate_greetings[${idx}]`,
                    'Normalisasi sintaks CBS, atribut skizo-*, dan tag <style> pada alternate greeting.',
                    greeting,
                    updated
                );
            }
            return updated;
        });
    }

    if (Array.isArray(nextChar.lore_entries)) {
        nextChar.lore_entries = nextChar.lore_entries.map((entry, idx): LoreEntry => {
            const beforeJson = JSON.stringify(
                { selective: entry.selective, prompt: entry.prompt },
                null,
                2
            );
            const cleanedLines = (entry.prompt || '')
                .split(/\r?\n/)
                .filter((ln) => {
                    const t = ln.trim();
                    return !t.startsWith('@@') || isSupportedLoreDecorator(t);
                });
            const updatedPrompt = cleanFieldDeterministically(cleanedLines.join('\n'));
            const updatedEntry: LoreEntry = {
                ...entry,
                selective: false,
                prompt: updatedPrompt,
            };
            const afterJson = JSON.stringify(
                { selective: updatedEntry.selective, prompt: updatedEntry.prompt },
                null,
                2
            );
            if (beforeJson !== afterJson) {
                recordChange(
                    `lore_entries[${idx}] ("${entry.name || `Lore ${idx + 1}`}")`,
                    'Nonaktifkan selective dan bersihkan decorator @@ RisuAI yang tidak didukung.',
                    beforeJson,
                    afterJson
                );
            }
            return updatedEntry;
        });
    }

    if (Array.isArray(nextChar.regex_scripts)) {
        nextChar.regex_scripts = nextChar.regex_scripts.map((script, idx): RegexScript => {
            const beforeStr = JSON.stringify(script, null, 2);
            let modType = script.modificationType || 'modify_display';
            let inPat = replaceRemainingRisuAttrs(script.inPattern || '');
            let outPat = cleanFieldDeterministically(script.outPattern || '');
            let flags = script.flags || '';

            const posMarker = /^\s*@@\s*(move_top|move_bottom|inject|repeat_back)\b[ \t]*/.exec(outPat);
            if (posMarker?.[1]) {
                outPat = outPat.slice(posMarker[0].length);
                const flagToken = `<${posMarker[1]}>`;
                if (!flags.toLowerCase().includes(flagToken)) {
                    flags += flagToken;
                }
            }

            if (
                modType === 'modify_output' &&
                /<(?:div|span|style|table|img|details|section|button|svg)\b|\bskizo-|\bclass\s*=/i.test(outPat)
            ) {
                modType = 'modify_display';
            }

            const customTags: string[] = [];
            for (const cm of flags.matchAll(/<([^>]+)>/g)) {
                const tag = (cm[1] ?? '').trim().toLowerCase();
                if (VALID_CUSTOM_REGEX_FLAGS.has(tag) || /^order\s+-?\d+$/.test(tag)) {
                    if (!customTags.includes(`<${tag}>`)) customTags.push(`<${tag}>`);
                }
            }

            if (
                !customTags.includes('<cbs>') &&
                (/\{\{[^{}]+\}\}/.test(inPat) || /\$\{[^{}]+\}/.test(inPat))
            ) {
                customTags.push('<cbs>');
            }

            const nativePart = flags.replace(/<[^>]*>/g, '');
            const cleanNative = [...new Set([...nativePart].filter((c) => VALID_NATIVE_REGEX_FLAGS.has(c)))].join('');
            const rebuiltFlags = `${cleanNative}${customTags.join('')}`;

            if (inPat) {
                try {
                    new RegExp(inPat, cleanNative || 'g');
                } catch {
                    const repaired = inPat
                        .replace(/\((\+|\*)\|/g, '(\\$1|')
                        .replace(/\|(\+|\*)\)/g, '|\\$1)')
                        .replace(/\((\+|\*)\)/g, '(\\$1)')
                        .replace(/\\</g, '<')
                        .replace(/\\>/g, '>');
                    try {
                        new RegExp(repaired, cleanNative || 'g');
                        inPat = repaired;
                    } catch {
                        // Leave for AI fixer when JS RegExp still rejects the pattern.
                    }
                }
            }

            const updated: RegexScript = {
                ...script,
                modificationType: modType,
                inPattern: inPat,
                outPattern: outPat,
                flags: rebuiltFlags || undefined,
                customFlag: Boolean(rebuiltFlags) || script.customFlag,
                isEnabled: script.isEnabled ?? modType !== 'disabled',
            };

            const afterStr = JSON.stringify(updated, null, 2);
            if (beforeStr !== afterStr) {
                recordChange(
                    `regex_scripts[${idx}] ("${script.name || `Script ${idx + 1}`}")`,
                    'Perbaiki modificationType, flags (<cbs>/native), posisi marker, dan sintaks template.',
                    beforeStr,
                    afterStr
                );
            }
            return updated;
        });
    }

    if (Array.isArray(nextChar.trigger_scripts) && nextChar.trigger_scripts.length > 0) {
        const luaItems: TriggerScript[] = [];
        const otherItems: TriggerScript[] = [];

        for (const ts of nextChar.trigger_scripts) {
            const isLua = (ts.effect || []).some((e) => e.type === 'triggerlua' || e.type === 'triggercode');
            if (isLua) luaItems.push(ts);
            else otherItems.push(ts);
        }

        if (luaItems.length > 0) {
            const rawCodes = luaItems
                .map((item) => {
                    const eff = (item.effect || []).find((e) => e.type === 'triggerlua' || e.type === 'triggercode');
                    return eff?.code?.trim() || '';
                })
                .filter(Boolean);

            const beforeLuaCombined = rawCodes.join('\n\n');
            let fixedLua = beforeLuaCombined;
            fixedLua = convertCBSInLuaCode(fixedLua);
            fixedLua = replaceRemainingRisuAttrs(fixedLua);
            fixedLua = normaliseLuaSingleQuoteEscapes(fixedLua);

            const definesOwnSetFullChat = /\bfunction\s+setFullChat\s*\(|\bsetFullChat\s*=\s*function\b/.test(
                stripLuaComments(fixedLua)
            );
            if (!definesOwnSetFullChat) {
                fixedLua = fixedLua.replace(
                    /\bsetFullChat\s*\(\s*([^,]+)\s*,\s*([^)]+)\)/g,
                    'setFullChatMain($1, json.encode($2))'
                );
            }

            const mergedTrigger: TriggerScript = {
                comment: luaItems.map((l) => l.comment).filter(Boolean).join(' + ') || 'Main Lua Trigger',
                type: luaItems[0]!.type || 'start',
                conditions: luaItems[0]!.conditions || [],
                lowLevelAccess: luaItems.some((l) => l.lowLevelAccess),
                effect: [
                    {
                        type: 'triggerlua',
                        code: fixedLua,
                    } as TriggerEffect,
                ],
            };

            if (luaItems.length > 1 || fixedLua !== beforeLuaCombined) {
                recordChange(
                    'trigger_scripts (Lua)',
                    luaItems.length > 1
                        ? `Gabungkan ${luaItems.length} script Lua menjadi satu dan normalisasi kompatibilitas wasmoon/SkizoAI.`
                        : 'Normalisasi escape kutip tunggal Lua, atribut skizo-*, dan API setFullChatMain.',
                    beforeLuaCombined,
                    fixedLua
                );
            }

            nextChar.trigger_scripts = [mergedTrigger, ...otherItems];
        }
    }

    const postReport = checkSkizoCompatibility(nextChar);
    const missingVarEntries = new Map<string, string>();
    const hasCssTrapVars = new Set(
        postReport.issues.filter((i) => i.code === 'CSS_MODE_ZERO_TRAP' && i.symbol).map((i) => i.symbol!)
    );
    for (const issue of postReport.issues) {
        if (issue.code === 'VAR_UNINITIALIZED' && issue.symbol) {
            missingVarEntries.set(issue.symbol, hasCssTrapVars.has(issue.symbol) ? '1' : '0');
        }
    }
    if (missingVarEntries.size > 0) {
        const beforeVars = nextChar.default_variables ?? '';
        const afterVars = serializeDefaultVars(beforeVars, missingVarEntries);
        if (afterVars !== beforeVars) {
            recordChange(
                'default_variables',
                `Tambahkan nilai awal untuk ${missingVarEntries.size} variabel yang belum terinisialisasi.`,
                beforeVars,
                afterVars
            );
            nextChar.default_variables = afterVars;
        }
    }

    return { fixed: nextChar, changes };
}
