import { useEffect, useMemo, useRef, useState } from 'react';
import {
    AlertCircle,
    Check,
    Copy,
    Database,
    Download,
    FileJson,
    Info,
    Link as LinkIcon,
    Loader2,
    RotateCcw,
    Square,
    Trash2,
    Upload,
    X,
} from 'lucide-react';
import { setBlockOutputStyle } from '../utils/cbsConverter';
import { parseCharacterForRag } from '../utils/charxParser';
import {
    fetchRisuRealmCardForRag,
    parseRisuRealmInputs,
    type RisuRealmFormat,
} from '../utils/risuRealmFetcher';
import type { RagBatchBundle, RagBatchItem, RagCardPayload } from '../utils/types';

interface StagedRagEntry extends RagBatchItem {
    uid: string;
    featureSummary: string;
}

interface BatchFailure {
    id: string;
    label: string;
    reason: string;
    risuId?: string;
}

const DELAY_OPTIONS: Array<{ value: number; label: string }> = [
    { value: 1500, label: '1.5s delay' },
    { value: 2500, label: '2.5s delay' },
    { value: 4000, label: '4s delay' },
];

function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function summarizeRagCard(card: RagCardPayload): string {
    const parts: string[] = [];
    if (card.regex_scripts?.length) parts.push(`${card.regex_scripts.length} regex`);
    if (card.trigger_scripts?.length) parts.push(`${card.trigger_scripts.length} triggers`);
    if (card.lore_entries?.length) parts.push(`${card.lore_entries.length} lore`);
    if (card.background_embedding?.trim()) parts.push('bg');
    if (card.default_variables?.trim()) parts.push('vars');
    if (card.additional_assets?.length) parts.push(`${card.additional_assets.length} assets`);
    if (
        card.system_prompt?.trim() ||
        card.depth_prompt_text?.trim() ||
        card.additional_text?.trim() ||
        card.global_note_replacement?.trim()
    ) {
        parts.push('prompts');
    }
    return parts.length > 0 ? parts.join(', ') : 'No scripts detected';
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
        return Promise.reject(new DOMException('Aborted', 'AbortError'));
    }
    return new Promise((resolve, reject) => {
        const timer = window.setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
        }, ms);

        const onAbort = () => {
            window.clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
        };

        signal.addEventListener('abort', onAbort, { once: true });
    });
}

function entryDedupeKey(name: string, originalFilename: string): string {
    return `${name.trim().toLowerCase()}::${originalFilename.trim().toLowerCase()}`;
}

export default function RagBatchExporter() {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const abortRef = useRef<AbortController | null>(null);
    const copyTimerRef = useRef<number | null>(null);

    const [blockStyle, setBlockStyle] = useState<'block' | 'brace'>('block');
    const [risuFormat, setRisuFormat] = useState<RisuRealmFormat>('charx-v3');
    const [delayMs, setDelayMs] = useState<number>(2500);

    const [urlText, setUrlText] = useState('');
    const [dragActive, setDragActive] = useState(false);

    const [cards, setCards] = useState<StagedRagEntry[]>([]);
    const [failures, setFailures] = useState<BatchFailure[]>([]);
    const [notice, setNotice] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);

    const [runState, setRunState] = useState<{
        active: boolean;
        label: string;
        current: number;
        total: number;
    }>({ active: false, label: '', current: 0, total: 0 });

    useEffect(() => {
        return () => {
            abortRef.current?.abort();
            if (copyTimerRef.current !== null) {
                window.clearTimeout(copyTimerRef.current);
            }
        };
    }, []);

    const parsedInputs = useMemo(() => parseRisuRealmInputs(urlText), [urlText]);

    const bundleJson = useMemo(() => {
        if (cards.length === 0) return '';
        const bundle: RagBatchBundle = {
            format: 'skizoai-rag-batch',
            version: 1,
            generated_at: new Date().toISOString(),
            source: 'halu-converter',
            cards: cards.map(({ name, original_filename, card }) => ({
                name,
                original_filename,
                card,
            })),
        };
        return JSON.stringify(bundle, null, 2);
    }, [cards]);

    const bundleBytes = useMemo(() => {
        if (!bundleJson) return 0;
        return new Blob([bundleJson]).size;
    }, [bundleJson]);

    const appendUniqueCards = (incoming: StagedRagEntry[]) => {
        if (incoming.length === 0) return;
        let skippedCount = 0;

        setCards((prev) => {
            const existingKeys = new Set(
                prev.map((item) => entryDedupeKey(item.name, item.original_filename))
            );
            const next = [...prev];
            for (const entry of incoming) {
                const key = entryDedupeKey(entry.name, entry.original_filename);
                if (existingKeys.has(key)) {
                    skippedCount += 1;
                    continue;
                }
                existingKeys.add(key);
                next.push(entry);
            }
            return next;
        });

        if (skippedCount > 0) {
            setNotice(
                `Skipped ${skippedCount} duplicate card${skippedCount === 1 ? '' : 's'} already in the export list.`
            );
        }
    };

    const runRisuFetch = async (targets: Array<{ id: string; label: string }>) => {
        if (targets.length === 0 || runState.active) return;

        setBlockOutputStyle(blockStyle);
        setNotice(null);
        const controller = new AbortController();
        abortRef.current = controller;

        setRunState({
            active: true,
            label: `Fetching 1 of ${targets.length}: ${targets[0]!.id}`,
            current: 0,
            total: targets.length,
        });

        let duplicateSkipped = 0;
        const existingKeys = new Set(
            cards.map((item) => entryDedupeKey(item.name, item.original_filename))
        );

        try {
            for (let i = 0; i < targets.length; i++) {
                if (controller.signal.aborted) break;
                const target = targets[i]!;

                setRunState({
                    active: true,
                    label: `Fetching ${i + 1} of ${targets.length}: ${target.id}`,
                    current: i + 1,
                    total: targets.length,
                });

                try {
                    const result = await fetchRisuRealmCardForRag(target.id, {
                        format: risuFormat,
                        signal: controller.signal,
                    });

                    const name = result.payload.character_name || result.payload.name || target.id;
                    const dedupe = entryDedupeKey(name, result.filename);

                    if (existingKeys.has(dedupe)) {
                        duplicateSkipped += 1;
                    } else {
                        existingKeys.add(dedupe);
                        const entry: StagedRagEntry = {
                            uid: crypto.randomUUID(),
                            name,
                            original_filename: result.filename,
                            card: result.payload,
                            featureSummary: summarizeRagCard(result.payload),
                        };
                        setCards((prev) => [...prev, entry]);
                    }

                    // Remove previous failure entry for this ID on successful retry
                    setFailures((prev) => prev.filter((item) => item.risuId !== target.id));
                } catch (error) {
                    if (error instanceof DOMException && error.name === 'AbortError') {
                        setNotice(`Stopped after processing ${i} of ${targets.length} cards.`);
                        break;
                    }
                    const reason =
                        error instanceof Error ? error.message : 'Failed to fetch from RisuRealm';
                    setFailures((prev) => [
                        ...prev.filter((item) => item.risuId !== target.id),
                        {
                            id: crypto.randomUUID(),
                            label: target.label,
                            reason,
                            risuId: target.id,
                        },
                    ]);
                }

                if (i < targets.length - 1 && !controller.signal.aborted) {
                    try {
                        await abortableSleep(delayMs, controller.signal);
                    } catch {
                        setNotice(`Stopped after processing ${i + 1} of ${targets.length} cards.`);
                        break;
                    }
                }
            }
        } finally {
            if (duplicateSkipped > 0) {
                setNotice(
                    `Skipped ${duplicateSkipped} duplicate card${duplicateSkipped === 1 ? '' : 's'} already in the export list.`
                );
            }
            abortRef.current = null;
            setRunState({ active: false, label: '', current: 0, total: 0 });
        }
    };

    const handleFetchFromTextarea = () => {
        if (parsedInputs.targets.length === 0) return;
        void runRisuFetch(
            parsedInputs.targets.map((target) => ({ id: target.id, label: target.id }))
        );
    };

    const handleRetryFailedUrls = () => {
        const retryTargets = failures
            .filter((item): item is BatchFailure & { risuId: string } => Boolean(item.risuId))
            .map((item) => ({ id: item.risuId, label: item.label }));
        if (retryTargets.length === 0) return;
        void runRisuFetch(retryTargets);
    };

    const handleLocalFiles = async (fileList: File[]) => {
        if (fileList.length === 0 || runState.active) return;

        setBlockOutputStyle(blockStyle);
        setNotice(null);
        const controller = new AbortController();
        abortRef.current = controller;

        const batchEntries: StagedRagEntry[] = [];
        const batchFailures: BatchFailure[] = [];

        setRunState({
            active: true,
            label: `Parsing 1 of ${fileList.length}: ${fileList[0]!.name}`,
            current: 0,
            total: fileList.length,
        });

        try {
            for (let i = 0; i < fileList.length; i++) {
                if (controller.signal.aborted) {
                    setNotice(`Stopped after parsing ${i} of ${fileList.length} files.`);
                    break;
                }
                const file = fileList[i]!;
                setRunState({
                    active: true,
                    label: `Parsing ${i + 1} of ${fileList.length}: ${file.name}`,
                    current: i + 1,
                    total: fileList.length,
                });

                try {
                    const payload = await parseCharacterForRag(file);
                    if (!payload) {
                        batchFailures.push({
                            id: crypto.randomUUID(),
                            label: file.name,
                            reason: 'No valid character data found in file.',
                        });
                        continue;
                    }

                    const fallbackName = file.name.replace(/\.[^.]+$/, '') || 'Unnamed character';
                    const name = payload.character_name || payload.name || fallbackName;
                    batchEntries.push({
                        uid: crypto.randomUUID(),
                        name,
                        original_filename: file.name,
                        card: payload,
                        featureSummary: summarizeRagCard(payload),
                    });
                } catch (error) {
                    batchFailures.push({
                        id: crypto.randomUUID(),
                        label: file.name,
                        reason: error instanceof Error ? error.message : 'Failed to parse file',
                    });
                }
            }
        } finally {
            if (batchEntries.length > 0) {
                appendUniqueCards(batchEntries);
            }
            if (batchFailures.length > 0) {
                setFailures((prev) => [...prev, ...batchFailures]);
            }
            abortRef.current = null;
            setRunState({ active: false, label: '', current: 0, total: 0 });
        }
    };

    const handleStop = () => {
        abortRef.current?.abort();
    };

    const handleDownloadBundle = () => {
        if (!bundleJson) return;
        const blob = new Blob([bundleJson], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'skizoai-rag-batch.json';
        link.click();
        URL.revokeObjectURL(url);
    };

    const handleCopyBundle = async () => {
        if (!bundleJson) return;
        try {
            await navigator.clipboard.writeText(bundleJson);
            setCopied(true);
            if (copyTimerRef.current !== null) {
                window.clearTimeout(copyTimerRef.current);
            }
            copyTimerRef.current = window.setTimeout(() => {
                setCopied(false);
                copyTimerRef.current = null;
            }, 2000);
        } catch {
            setNotice('Clipboard access was denied. Use the Download button instead.');
        }
    };

    const failedUrlCount = failures.filter((item) => Boolean(item.risuId)).length;
    const progressPercent =
        runState.total > 0 ? Math.round((runState.current / runState.total) * 100) : 0;

    return (
        <div className="mx-auto max-w-6xl px-4 pb-16 pt-4 sm:px-6 space-y-6">
            {/* Header */}
            <section className="space-y-2">
                <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-purple-400/30 bg-purple-500/15 text-purple-200">
                        <Database className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                        <h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">
                            RAG Batch Exporter
                        </h1>
                        <p className="text-xs text-white/75 sm:text-sm">
                            Convert RisuRealm cards or local .charx, .png, and .json files into a
                            single asset-free skizoai-rag-batch.json bundle for SkizoAI RAG Studio.
                        </p>
                    </div>
                </div>
            </section>

            {/* Settings Bar */}
            <section className="rounded-2xl border border-white/15 bg-ink-900/90 p-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div className="space-y-1.5">
                        <p className="text-xs font-semibold text-white/90">CBS block syntax</p>
                        <div className="inline-flex w-full rounded-lg border border-white/15 bg-ink-950 p-1">
                            {(['block', 'brace'] as const).map((style) => (
                                <button
                                    key={style}
                                    type="button"
                                    disabled={runState.active}
                                    onClick={() => {
                                        setBlockStyle(style);
                                        setBlockOutputStyle(style);
                                    }}
                                    className={`flex-1 min-h-[36px] rounded-md px-3 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 disabled:opacity-50 ${
                                        blockStyle === style
                                            ? 'bg-purple-600 text-white'
                                            : 'text-white/70 hover:text-white'
                                    }`}
                                >
                                    {style === 'block' ? 'Readable' : 'Compact'}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="space-y-1.5">
                        <label
                            htmlFor="risu-format-select"
                            className="block text-xs font-semibold text-white/90"
                        >
                            RisuRealm download format
                        </label>
                        <select
                            id="risu-format-select"
                            value={risuFormat}
                            disabled={runState.active}
                            onChange={(event) =>
                                setRisuFormat(event.target.value as RisuRealmFormat)
                            }
                            className="h-10 w-full rounded-lg border border-white/15 bg-ink-950 px-3 text-xs text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 disabled:opacity-50"
                        >
                            <option value="charx-v3">
                                Full (.charx v3, includes module.risum)
                            </option>
                            <option value="json-v3">
                                Fast (.json v3, smallest download)
                            </option>
                        </select>
                    </div>

                    <div className="space-y-1.5">
                        <label
                            htmlFor="risu-delay-select"
                            className="block text-xs font-semibold text-white/90"
                        >
                            RisuRealm request interval
                        </label>
                        <select
                            id="risu-delay-select"
                            value={delayMs}
                            disabled={runState.active}
                            onChange={(event) => setDelayMs(Number(event.target.value))}
                            className="h-10 w-full rounded-lg border border-white/15 bg-ink-950 px-3 text-xs text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 disabled:opacity-50"
                        >
                            {DELAY_OPTIONS.map((option) => (
                                <option key={option.value} value={option.value}>
                                    {option.label}
                                </option>
                            ))}
                        </select>
                    </div>
                </div>
            </section>

            {/* Input Panels */}
            <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {/* RisuRealm URLs / IDs */}
                <div className="flex flex-col rounded-2xl border border-white/15 bg-ink-900/90 p-4 sm:p-5 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                        <div className="space-y-0.5">
                            <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                                <LinkIcon className="h-4 w-4 text-purple-300 shrink-0" />
                                Fetch from RisuRealm URLs or IDs
                            </h2>
                            <p className="text-xs text-white/70">
                                Paste character URLs or card IDs (one per line). Fetched sequentially
                                in your browser via CORS.
                            </p>
                        </div>
                    </div>

                    <label htmlFor="risu-urls-textarea" className="sr-only">
                        RisuRealm character URLs or IDs
                    </label>
                    <textarea
                        id="risu-urls-textarea"
                        value={urlText}
                        disabled={runState.active}
                        onChange={(event) => setUrlText(event.target.value)}
                        rows={6}
                        placeholder={
                            'https://realm.risuai.net/character/a1b2c3d4-...\n7f8e9d0c-...\n(one URL or ID per line)'
                        }
                        className="w-full rounded-xl border border-white/15 bg-ink-950 p-3 font-mono text-xs text-white placeholder:text-white/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 disabled:opacity-50"
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="min-w-0 space-y-0.5">
                            <p className="text-white/75 tabular-nums">
                                {parsedInputs.targets.length} valid ID
                                {parsedInputs.targets.length === 1 ? '' : 's'} detected
                            </p>
                            {parsedInputs.invalid.length > 0 && (
                                <p className="inline-flex items-center gap-1 text-amber-200">
                                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                                    <span>
                                        {parsedInputs.invalid.length} unrecognized line
                                        {parsedInputs.invalid.length === 1 ? '' : 's'} will be
                                        ignored
                                    </span>
                                </p>
                            )}
                        </div>

                        <div className="flex items-center gap-2">
                            {urlText.trim().length > 0 && !runState.active && (
                                <button
                                    type="button"
                                    onClick={() => setUrlText('')}
                                    className="min-h-[40px] rounded-lg border border-white/15 bg-white/5 px-3 text-xs font-medium text-white/80 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400"
                                >
                                    Clear text
                                </button>
                            )}
                            <button
                                type="button"
                                disabled={runState.active || parsedInputs.targets.length === 0}
                                onClick={handleFetchFromTextarea}
                                className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 px-4 text-xs font-semibold text-white transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 disabled:cursor-not-allowed disabled:opacity-45"
                            >
                                {runState.active ? (
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                ) : (
                                    <LinkIcon className="h-4 w-4" />
                                )}
                                Fetch cards
                            </button>
                        </div>
                    </div>
                </div>

                {/* Local Multi-file Dropzone */}
                <div className="flex flex-col rounded-2xl border border-white/15 bg-ink-900/90 p-4 sm:p-5 space-y-3">
                    <div className="space-y-0.5">
                        <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                            <Upload className="h-4 w-4 text-cyan-300 shrink-0" />
                            Local card files (multi-select)
                        </h2>
                        <p className="text-xs text-white/70">
                            Drop or pick multiple .charx, .png, or .json files. Image and audio
                            binaries are never extracted.
                        </p>
                    </div>

                    <input
                        ref={fileInputRef}
                        type="file"
                        multiple
                        accept=".charx,.png,.jpg,.jpeg,.json"
                        className="hidden"
                        aria-label="Select local character card files"
                        onChange={(event) => {
                            const files = event.target.files
                                ? Array.from(event.target.files)
                                : [];
                            event.target.value = '';
                            void handleLocalFiles(files);
                        }}
                    />

                    <div
                        onDragOver={(event) => {
                            event.preventDefault();
                            if (!runState.active) setDragActive(true);
                        }}
                        onDragLeave={() => setDragActive(false)}
                        onDrop={(event) => {
                            event.preventDefault();
                            setDragActive(false);
                            if (runState.active) return;
                            const files = Array.from(event.dataTransfer.files);
                            void handleLocalFiles(files);
                        }}
                        className={`flex flex-1 min-h-[176px] flex-col items-center justify-center rounded-xl border-2 border-dashed p-5 text-center transition ${
                            dragActive
                                ? 'border-purple-400 bg-purple-500/15'
                                : 'border-white/20 bg-ink-950/70'
                        }`}
                    >
                        <FileJson className="mb-2.5 h-8 w-8 text-purple-300" />
                        <p className="text-sm font-medium text-white">
                            {dragActive
                                ? 'Release files to parse'
                                : 'Drop .charx, .png, or .json files here'}
                        </p>
                        <p className="mt-1 text-xs text-white/70">
                            Only card scripts, lorebooks, modules, and asset names are kept.
                        </p>
                        <button
                            type="button"
                            disabled={runState.active}
                            onClick={() => fileInputRef.current?.click()}
                            className="mt-4 inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg border border-white/20 bg-white/10 px-4 text-xs font-semibold text-white transition hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 disabled:cursor-not-allowed disabled:opacity-45"
                        >
                            <Upload className="h-4 w-4" />
                            Select files
                        </button>
                    </div>
                </div>
            </section>

            {/* Running Progress */}
            {runState.active && (
                <section
                    aria-live="polite"
                    className="rounded-2xl border border-purple-400/35 bg-ink-900/95 p-4 space-y-2.5"
                >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-white">
                            <Loader2 className="h-4 w-4 animate-spin text-purple-300 shrink-0" />
                            <span className="truncate">{runState.label}</span>
                        </div>
                        <div className="flex items-center gap-3">
                            <span className="text-xs font-semibold text-white/85 tabular-nums">
                                {progressPercent}%
                            </span>
                            <button
                                type="button"
                                onClick={handleStop}
                                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-red-400/40 bg-red-500/15 px-3 text-xs font-semibold text-red-200 transition hover:bg-red-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400"
                            >
                                <Square className="h-3 w-3 fill-current" />
                                Stop
                            </button>
                        </div>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-white/10">
                        <div
                            className="h-full rounded-full bg-gradient-to-r from-purple-500 to-cyan-400 transition-[width] duration-300"
                            style={{ width: `${Math.max(4, progressPercent)}%` }}
                        />
                    </div>
                </section>
            )}

            {/* Info Notice */}
            {notice && (
                <div
                    role="status"
                    className="flex items-center justify-between gap-3 rounded-xl border border-sky-400/35 bg-sky-500/10 px-4 py-2.5 text-xs text-sky-100"
                >
                    <div className="flex min-w-0 items-center gap-2">
                        <Info className="h-4 w-4 shrink-0 text-sky-300" />
                        <span className="break-words">{notice}</span>
                    </div>
                    <button
                        type="button"
                        onClick={() => setNotice(null)}
                        aria-label="Dismiss notice"
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-sky-200 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400"
                    >
                        <X className="h-3.5 w-3.5" />
                    </button>
                </div>
            )}

            {/* Failures Panel */}
            {failures.length > 0 && (
                <section
                    role="alert"
                    className="rounded-2xl border border-red-400/35 bg-red-500/10 p-4 space-y-3"
                >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold text-red-200">
                            <AlertCircle className="h-4 w-4 shrink-0" />
                            <span>
                                {failures.length} item{failures.length === 1 ? '' : 's'} failed
                            </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                            {failedUrlCount > 0 && !runState.active && (
                                <button
                                    type="button"
                                    onClick={handleRetryFailedUrls}
                                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-red-300/40 bg-red-500/20 px-3 text-xs font-semibold text-red-100 transition hover:bg-red-500/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400"
                                >
                                    <RotateCcw className="h-3.5 w-3.5" />
                                    Retry failed URLs ({failedUrlCount})
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => setFailures([])}
                                className="inline-flex min-h-[36px] items-center rounded-lg border border-white/15 bg-white/5 px-3 text-xs font-medium text-white/85 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400"
                            >
                                Dismiss
                            </button>
                        </div>
                    </div>

                    <ul className="max-h-40 space-y-1.5 overflow-y-auto text-xs text-red-100">
                        {failures.map((item) => (
                            <li
                                key={item.id}
                                className="rounded-lg border border-red-400/20 bg-ink-950/60 px-3 py-2 break-words"
                            >
                                <span className="font-semibold">{item.label}:</span> {item.reason}
                            </li>
                        ))}
                    </ul>
                </section>
            )}

            {/* Empty State or Ready Export List */}
            {cards.length === 0 && !runState.active ? (
                <section className="rounded-2xl border border-dashed border-white/15 bg-ink-900/50 p-10 text-center space-y-2">
                    <Database className="mx-auto h-7 w-7 text-white/60" />
                    <p className="text-sm font-semibold text-white">No cards staged for export yet</p>
                    <p className="mx-auto max-w-md text-xs text-white/70">
                        Paste RisuRealm character URLs on the left or drop local .charx, .png, or
                        .json files on the right to build an asset-free RAG batch bundle.
                    </p>
                </section>
            ) : null}

            {cards.length > 0 && (
                <section className="rounded-2xl border border-white/15 bg-ink-900/90 p-4 sm:p-5 space-y-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="space-y-0.5">
                            <h2 className="text-base font-semibold text-white">
                                {cards.length} card{cards.length === 1 ? '' : 's'} ready
                            </h2>
                            <p className="text-xs text-white/75 tabular-nums">
                                Bundle size: {formatBytes(bundleBytes)} (format: skizoai-rag-batch v1)
                            </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                            <button
                                type="button"
                                onClick={handleCopyBundle}
                                className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg border border-white/20 bg-white/10 px-3.5 text-xs font-semibold text-white transition hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400"
                            >
                                {copied ? (
                                    <Check className="h-4 w-4 text-emerald-300" />
                                ) : (
                                    <Copy className="h-4 w-4" />
                                )}
                                {copied ? 'Copied' : 'Copy JSON'}
                            </button>

                            <button
                                type="button"
                                onClick={() => {
                                    setCards([]);
                                    setNotice(null);
                                }}
                                disabled={runState.active}
                                className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg border border-white/15 bg-white/5 px-3.5 text-xs font-semibold text-white/85 transition hover:bg-red-500/15 hover:text-red-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 disabled:opacity-45"
                            >
                                <Trash2 className="h-4 w-4" />
                                Clear all
                            </button>

                            <button
                                type="button"
                                onClick={handleDownloadBundle}
                                className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-emerald-500 to-cyan-500 px-4 text-xs font-semibold text-slate-950 transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
                            >
                                <Download className="h-4 w-4" />
                                Download skizoai-rag-batch.json
                            </button>
                        </div>
                    </div>

                    <ul className="max-h-96 divide-y divide-white/10 overflow-y-auto rounded-xl border border-white/15 bg-ink-950/80">
                        {cards.map((item) => (
                            <li
                                key={item.uid}
                                className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                            >
                                <div className="min-w-0 flex-1">
                                    <p className="truncate text-sm font-medium text-white">
                                        {item.name}
                                    </p>
                                    <p className="truncate text-xs text-white/70">
                                        {item.original_filename} ({item.featureSummary})
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() =>
                                        setCards((prev) =>
                                            prev.filter((entry) => entry.uid !== item.uid)
                                        )
                                    }
                                    aria-label={`Remove ${item.name}`}
                                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-white/70 transition hover:bg-red-500/15 hover:text-red-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400"
                                >
                                    <X className="h-4 w-4" />
                                </button>
                            </li>
                        ))}
                    </ul>
                </section>
            )}
        </div>
    );
}
