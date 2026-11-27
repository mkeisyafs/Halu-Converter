// Design Read: developer & creator character compatibility workbench for RisuAI-to-SkizoAI card porters, in Halu Converter's dark ink workspace visual language, dial ENERGY 1 / RHYTHM 2 / MOTION 1.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { setBlockOutputStyle, type BlockOutputStyle } from '../utils/cbsConverter';
import { parseCharacterFile } from '../utils/charxParser';
import { buildCharaCardV2 } from '../utils/janitorSplitter';
import {
    BYOK_PRESETS,
    clearByokConfig,
    fetchByokModels,
    loadByokConfig,
    saveByokConfig,
    testByokConnection,
    type ByokConfig,
    type FetchedModelItem,
} from '../utils/openaiByokClient';
import { createBlankPng, dataUrlToUint8Array, writePngWithChara } from '../utils/pngWriter';
import {
    fetchRisuRealmCharacter,
    parseRisuRealmInputs,
    type RisuRealmFormat,
} from '../utils/risuRealmFetcher';
import { runHybridSkizoAutoFix } from '../utils/skizoAiFixer';
import {
    applyDeterministicFixes,
    checkSkizoCompatibility,
    type CompatSeverity,
    type CompatSubsystem,
    type FixChangeRecord,
} from '../utils/skizoCompatChecker';
import {
    TARGET_LANGUAGE_PRESETS,
    translateCharacterWithByok,
    type LoreKeyTranslateMode,
    type TranslationOptions,
} from '../utils/skizoTranslator';
import type { CharacterData } from '../utils/types';
import { buildZipFile } from '../utils/zipWriter';

type WorkspaceSection = 'audit' | 'translate' | 'diff';

const SUBSYSTEM_LABELS: Record<CompatSubsystem | 'all', string> = {
    all: 'Semua Sistem',
    cbs: 'CBS & Template',
    regex: 'Regex Scripts',
    lua: 'Lua 5.4 Engine',
    triggers: 'Triggers & Tombol',
    html_css: 'HTML, CSS & Embed',
    lorebook: 'Lorebook & Token',
    variables: 'Variabel',
    assets: 'Assets',
};

const SEVERITY_LABELS: Record<CompatSeverity | 'all', string> = {
    all: 'Semua Tingkat',
    error: 'Error',
    warning: 'Peringatan',
    info: 'Info',
};

function formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function downloadBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
}

export default function CompatibilityStudio() {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const abortRef = useRef<AbortController | null>(null);

    const [byok, setByok] = useState<ByokConfig>(() => loadByokConfig());
    const [showByokPanel, setShowByokPanel] = useState(false);
    const [showApiKey, setShowApiKey] = useState(false);
    const [fetchedModels, setFetchedModels] = useState<FetchedModelItem[]>([]);
    const [byokStatus, setByokStatus] = useState<{
        kind: 'idle' | 'loading' | 'ok' | 'error';
        message: string;
    }>({ kind: 'idle', message: '' });

    const [blockStyle, setBlockStyle] = useState<BlockOutputStyle>('block');
    const [risuInput, setRisuInput] = useState('');
    const [risuFormat, setRisuFormat] = useState<RisuRealmFormat>('charx-v3');
    const [dragActive, setDragActive] = useState(false);

    const [sourceLabel, setSourceLabel] = useState('');
    const [sourceSizeBytes, setSourceSizeBytes] = useState(0);
    const [originalCard, setOriginalCard] = useState<CharacterData | null>(null);
    const [workingCard, setWorkingCard] = useState<CharacterData | null>(null);
    const [changeLog, setChangeLog] = useState<FixChangeRecord[]>([]);

    const [section, setSection] = useState<WorkspaceSection>('audit');
    const [severityFilter, setSeverityFilter] = useState<CompatSeverity | 'all'>('all');
    const [subsystemFilter, setSubsystemFilter] = useState<CompatSubsystem | 'all'>('all');

    const [translateOpts, setTranslateOpts] = useState<TranslationOptions>({
        targetLanguage: 'Bahasa Indonesia',
        translateName: false,
        translateBasicPrompts: true,
        translateGreetings: true,
        translateLorebook: true,
        loreKeyMode: 'append',
        translateUiHtmlAndRegex: true,
        customGlossary: '',
    });

    const [busyState, setBusyState] = useState<{
        active: boolean;
        kind: 'load' | 'fix' | 'translate' | 'export';
        step: number;
        total: number;
        label: string;
        cancellable?: boolean;
    } | null>(null);
    const [banner, setBanner] = useState<{
        tone: 'error' | 'success' | 'info';
        message: string;
    } | null>(null);

    useEffect(() => {
        return () => {
            abortRef.current?.abort();
        };
    }, []);

    const updateByokField = <K extends keyof ByokConfig>(key: K, value: ByokConfig[K]) => {
        setByok((prev) => {
            const next = { ...prev, [key]: value };
            saveByokConfig(next);
            return next;
        });
    };

    const parsedRisuInput = useMemo(() => parseRisuRealmInputs(risuInput), [risuInput]);

    const report = useMemo(
        () => (workingCard ? checkSkizoCompatibility(workingCard) : null),
        [workingCard]
    );

    const filteredIssues = useMemo(() => {
        if (!report) return [];
        return report.issues.filter((item) => {
            if (severityFilter !== 'all' && item.severity !== severityFilter) return false;
            if (subsystemFilter !== 'all' && item.subsystem !== subsystemFilter) return false;
            return true;
        });
    }, [report, severityFilter, subsystemFilter]);

    const hasByokReady = Boolean(byok.baseUrl.trim() && byok.model.trim());

    const handleStopTask = useCallback(() => {
        abortRef.current?.abort();
    }, []);

    const handleTestByok = async () => {
        setByokStatus({ kind: 'loading', message: 'Menguji koneksi ke endpoint...' });
        try {
            const res = await testByokConnection(byok);
            setByokStatus({
                kind: 'ok',
                message: `Koneksi berhasil (${byok.model}): "${res.reply.slice(0, 40)}"`,
            });
        } catch (err) {
            setByokStatus({
                kind: 'error',
                message: err instanceof Error ? err.message : 'Gagal menghubungi endpoint.',
            });
        }
    };

    const handleFetchModels = async () => {
        setByokStatus({ kind: 'loading', message: 'Mengambil daftar model dari /models...' });
        try {
            const list = await fetchByokModels(byok);
            setFetchedModels(list);
            if (list.length > 0 && !list.some((m) => m.id === byok.model)) {
                updateByokField('model', list[0]!.id);
            }
            setByokStatus({
                kind: 'ok',
                message: `${list.length} model ditemukan dari endpoint.`,
            });
        } catch (err) {
            setByokStatus({
                kind: 'error',
                message: err instanceof Error ? err.message : 'Gagal memuat daftar model.',
            });
        }
    };

    const handleClearByok = () => {
        const reset = clearByokConfig();
        setByok(reset);
        setFetchedModels([]);
        setByokStatus({ kind: 'idle', message: 'Konfigurasi BYOK dihapus dari browser ini.' });
    };

    const handleFileUpload = async (file: File) => {
        const supported = /\.(charx|png|jpe?g|gif|webp|json|zip)$/i.test(file.name) || file.type.startsWith('image/');
        if (!supported) {
            setBanner({
                tone: 'error',
                message: 'Format file tidak didukung. Gunakan file .charx, .png, .json, atau .zip.',
            });
            return;
        }

        setBanner(null);
        setBlockOutputStyle(blockStyle);
        setBusyState({
            active: true,
            kind: 'load',
            step: 1,
            total: 2,
            label: `Membaca file ${file.name}...`,
        });

        try {
            const parsed = await parseCharacterFile(file);
            if (!parsed) {
                setBanner({
                    tone: 'error',
                    message: `Data karakter tidak ditemukan di dalam "${file.name}". Pastikan file berisi kartu RisuAI/CharaCard yang valid.`,
                });
                return;
            }
            setOriginalCard(structuredClone(parsed));
            setWorkingCard(parsed);
            setSourceLabel(file.name);
            setSourceSizeBytes(file.size);
            setChangeLog([]);
            setSection('audit');
        } catch (err) {
            setBanner({
                tone: 'error',
                message: err instanceof Error ? err.message : 'Gagal membaca file karakter.',
            });
        } finally {
            setBusyState(null);
        }
    };

    const handleFetchRisuRealm = async () => {
        const target = parsedRisuInput.targets[0];
        if (!target || busyState?.active) return;

        setBanner(null);
        setBlockOutputStyle(blockStyle);
        const controller = new AbortController();
        abortRef.current = controller;

        setBusyState({
            active: true,
            kind: 'load',
            step: 1,
            total: 2,
            label: `Mengunduh karakter ${target.id} dari RisuRealm...`,
            cancellable: true,
        });

        try {
            const result = await fetchRisuRealmCharacter(target.id, {
                format: risuFormat,
                signal: controller.signal,
            });
            setOriginalCard(structuredClone(result.character));
            setWorkingCard(result.character);
            setSourceLabel(`${result.filename} (RisuRealm ${result.usedFormat})`);
            setSourceSizeBytes(0);
            setChangeLog([]);
            setSection('audit');
        } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError') {
                setBanner({ tone: 'info', message: 'Pengunduhan RisuRealm dibatalkan.' });
            } else {
                setBanner({
                    tone: 'error',
                    message: err instanceof Error ? err.message : 'Gagal mengunduh dari RisuRealm.',
                });
            }
        } finally {
            abortRef.current = null;
            setBusyState(null);
        }
    };

    const handleRunDeterministicFix = () => {
        if (!workingCard || busyState?.active) return;
        setBanner(null);
        const { fixed, changes } = applyDeterministicFixes(workingCard);
        if (changes.length === 0) {
            setBanner({
                tone: 'info',
                message: 'Tidak ada item deterministik tambahan yang perlu diubah.',
            });
            return;
        }
        setWorkingCard(fixed);
        setChangeLog((prev) => [...changes, ...prev]);
        setBanner({
            tone: 'success',
            message: `${changes.length} perbaikan deterministik diterapkan. Lihat tab Riwayat & Diff untuk meninjau perubahan.`,
        });
    };

    const handleRunHybridAiFix = async () => {
        if (!workingCard || busyState?.active) return;
        if (!hasByokReady) {
            setShowByokPanel(true);
            setBanner({
                tone: 'error',
                message: 'Isi Base URL dan nama Model pada pengaturan BYOK terlebih dahulu sebelum menjalankan Auto-Fix AI.',
            });
            return;
        }

        setBanner(null);
        const controller = new AbortController();
        abortRef.current = controller;

        setBusyState({
            active: true,
            kind: 'fix',
            step: 1,
            total: 4,
            label: 'Memulai perbaikan kompatibilitas SkizoAI...',
            cancellable: true,
        });

        try {
            const { fixed, changes } = await runHybridSkizoAutoFix({
                character: workingCard,
                config: byok,
                signal: controller.signal,
                onProgress: (p) => {
                    setBusyState({
                        active: true,
                        kind: 'fix',
                        step: p.step,
                        total: p.totalSteps,
                        label: p.label,
                        cancellable: true,
                    });
                },
            });

            setWorkingCard(fixed);
            if (changes.length > 0) {
                setChangeLog((prev) => [...changes, ...prev]);
                setBanner({
                    tone: 'success',
                    message: `Auto-Fix selesai: ${changes.length} bagian diperbarui dan diaudit ulang terhadap aturan SkizoAI.`,
                });
            } else {
                setBanner({
                    tone: 'info',
                    message: 'Kartu sudah bersih dari masalah yang dapat diperbaiki otomatis.',
                });
            }
        } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError') {
                setBanner({ tone: 'info', message: 'Proses Auto-Fix AI dihentikan oleh pengguna.' });
            } else {
                setBanner({
                    tone: 'error',
                    message: err instanceof Error ? err.message : 'Auto-Fix AI gagal dijalankan.',
                });
            }
        } finally {
            abortRef.current = null;
            setBusyState(null);
        }
    };

    const handleRunTranslate = async () => {
        if (!workingCard || busyState?.active) return;
        if (!hasByokReady) {
            setShowByokPanel(true);
            setBanner({
                tone: 'error',
                message: 'Isi Base URL dan nama Model pada pengaturan BYOK terlebih dahulu sebelum menerjemahkan karakter.',
            });
            return;
        }
        if (!translateOpts.targetLanguage.trim()) {
            setBanner({
                tone: 'error',
                message: 'Tentukan bahasa tujuan terlebih dahulu.',
            });
            return;
        }

        setBanner(null);
        const controller = new AbortController();
        abortRef.current = controller;

        setBusyState({
            active: true,
            kind: 'translate',
            step: 1,
            total: 1,
            label: `Menyiapkan paket terjemahan ke ${translateOpts.targetLanguage}...`,
            cancellable: true,
        });

        try {
            const { translated, changes } = await translateCharacterWithByok({
                character: workingCard,
                config: byok,
                options: translateOpts,
                signal: controller.signal,
                onProgress: (p) => {
                    setBusyState({
                        active: true,
                        kind: 'translate',
                        step: p.step,
                        total: p.totalSteps,
                        label: p.label,
                        cancellable: true,
                    });
                },
            });

            setWorkingCard(translated);
            setChangeLog((prev) => [...changes, ...prev]);
            setBanner({
                tone: 'success',
                message: `Terjemahan ke ${translateOpts.targetLanguage} selesai (${changes.length} bagian diterjemahkan). Skor kompatibilitas otomatis diperiksa ulang.`,
            });
            setSection('diff');
        } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError') {
                setBanner({ tone: 'info', message: 'Proses penerjemahan dihentikan oleh pengguna.' });
            } else {
                setBanner({
                    tone: 'error',
                    message: err instanceof Error ? err.message : 'Gagal menerjemahkan karakter.',
                });
            }
        } finally {
            abortRef.current = null;
            setBusyState(null);
        }
    };

    const handleResetToOriginal = () => {
        if (!originalCard || busyState?.active) return;
        setWorkingCard(structuredClone(originalCard));
        setChangeLog([]);
        setBanner({
            tone: 'info',
            message: 'Kartu dikembalikan ke kondisi awal saat pertama dimuat.',
        });
    };

    const handleClearCard = () => {
        if (busyState?.active) return;
        setOriginalCard(null);
        setWorkingCard(null);
        setSourceLabel('');
        setSourceSizeBytes(0);
        setChangeLog([]);
        setBanner(null);
    };

    const handleExportZip = async () => {
        if (!workingCard || busyState?.active) return;
        setBusyState({
            active: true,
            kind: 'export',
            step: 1,
            total: 1,
            label: 'Membungkus arsip .zip SkizoAI...',
        });
        try {
            const zipBytes = await buildZipFile(workingCard);
            const safeName = (workingCard.name || 'character').replace(/[^\w.-]+/g, '_');
            downloadBlob(new Blob([new Uint8Array(zipBytes)], { type: 'application/zip' }), `${safeName}_skizo.zip`);
        } catch (err) {
            setBanner({
                tone: 'error',
                message: err instanceof Error ? err.message : 'Gagal membuat file .zip.',
            });
        } finally {
            setBusyState(null);
        }
    };

    const handleExportPng = () => {
        if (!workingCard || busyState?.active) return;
        try {
            const v2Payload = buildCharaCardV2(workingCard);
            let pngBytes: Uint8Array;
            if (workingCard.character_image_base64 && workingCard.character_image_base64.startsWith('data:image/png')) {
                pngBytes = dataUrlToUint8Array(workingCard.character_image_base64);
            } else {
                pngBytes = createBlankPng();
            }
            const outBytes = writePngWithChara(pngBytes, v2Payload);
            const safeName = (workingCard.name || 'character').replace(/[^\w.-]+/g, '_');
            downloadBlob(new Blob([new Uint8Array(outBytes)], { type: 'image/png' }), `${safeName}_skizo.card.png`);
        } catch (err) {
            setBanner({
                tone: 'error',
                message: err instanceof Error ? err.message : 'Gagal mengekspor .card.png.',
            });
        }
    };

    const handleExportJson = () => {
        if (!workingCard || busyState?.active) return;
        const v2Payload = buildCharaCardV2(workingCard);
        const safeName = (workingCard.name || 'character').replace(/[^\w.-]+/g, '_');
        downloadBlob(
            new Blob([JSON.stringify(v2Payload, null, 2)], { type: 'application/json' }),
            `${safeName}_skizo.json`
        );
    };

    const progressPct =
        busyState && busyState.total > 0
            ? Math.round((busyState.step / busyState.total) * 100)
            : 0;

    return (
        <div className="mx-auto max-w-6xl px-4 pb-16 pt-4 sm:px-6 space-y-6 text-zinc-100">
            <section className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between border-b border-zinc-700 pb-5">
                <div className="space-y-1.5 min-w-0">
                    <h1 className="text-xl font-bold tracking-tight text-zinc-100 sm:text-2xl">
                        SkizoAI Compatibility, Auto-Fix &amp; Translator
                    </h1>
                    <p className="text-sm text-zinc-300 max-w-2xl">
                        Periksa kompatibilitas kartu RisuAI terhadap engine SkizoAI (CBS, Regex, Lua 5.4, Background Embed, Lorebook, dan Variabel), perbaiki masalah secara deterministik atau dengan AI BYOK, lalu terjemahkan tanpa merusak macro.
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    <button
                        type="button"
                        onClick={() => setShowByokPanel((prev) => !prev)}
                        aria-expanded={showByokPanel}
                        className="inline-flex min-h-[44px] items-center gap-2.5 rounded-lg border border-zinc-500 bg-ink-900 px-4 py-2 text-xs font-semibold text-zinc-100 transition-colors hover:bg-ink-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                    >
                        <span>Pengaturan AI BYOK</span>
                        <span
                            className={`rounded px-2 py-0.5 font-mono text-[11px] border ${
                                byok.apiKey.trim()
                                    ? 'border-emerald-400 bg-emerald-950/80 text-emerald-300'
                                    : 'border-amber-400 bg-amber-950/80 text-amber-200'
                            }`}
                        >
                            {byok.apiKey.trim() ? byok.model || 'Siap' : 'Key Kosong'}
                        </span>
                    </button>
                </div>
            </section>

            {showByokPanel && (
                <section
                    aria-label="Konfigurasi Endpoint OpenAI-Compatible BYOK"
                    className="rounded-xl border border-zinc-500 bg-ink-900 p-4 sm:p-5 space-y-4"
                >
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                            <h2 className="text-sm font-semibold text-zinc-100">
                                Koneksi BYOK (OpenAI-Compatible Endpoint)
                            </h2>
                            <p className="text-xs text-zinc-300">
                                Kredensial disimpan lokal di browser Anda (localStorage) dan dikirim langsung dari browser ke provider pilihan Anda.
                            </p>
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                            {BYOK_PRESETS.map((preset) => (
                                <button
                                    key={preset.label}
                                    type="button"
                                    onClick={() => {
                                        updateByokField('baseUrl', preset.baseUrl);
                                        if (!byok.model.trim()) {
                                            updateByokField('model', preset.placeholderModel);
                                        }
                                    }}
                                    className="min-h-[36px] rounded-md border border-zinc-500 bg-ink-800 px-2.5 py-1 text-xs font-medium text-zinc-200 transition-colors hover:bg-ink-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                                >
                                    {preset.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
                        <div className="space-y-1.5 lg:col-span-2">
                            <label htmlFor="byok-base-url" className="block text-xs font-semibold text-zinc-200">
                                Base URL
                            </label>
                            <input
                                id="byok-base-url"
                                type="url"
                                value={byok.baseUrl}
                                onChange={(e) => updateByokField('baseUrl', e.target.value)}
                                placeholder="https://openrouter.ai/api/v1"
                                className="min-h-[44px] w-full rounded-lg border border-zinc-500 bg-ink-950 px-3 text-xs font-mono text-zinc-100 placeholder:text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                            />
                        </div>

                        <div className="space-y-1.5 lg:col-span-2">
                            <label htmlFor="byok-api-key" className="block text-xs font-semibold text-zinc-200">
                                API Key (opsional untuk Ollama/lokal)
                            </label>
                            <div className="flex gap-2">
                                <input
                                    id="byok-api-key"
                                    type={showApiKey ? 'text' : 'password'}
                                    value={byok.apiKey}
                                    onChange={(e) => updateByokField('apiKey', e.target.value)}
                                    placeholder="sk-... (disimpan lokal di browser ini)"
                                    className="min-h-[44px] flex-1 min-w-0 rounded-lg border border-zinc-500 bg-ink-950 px-3 text-xs font-mono text-zinc-100 placeholder:text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                                />
                                <button
                                    type="button"
                                    onClick={() => setShowApiKey((s) => !s)}
                                    className="min-h-[44px] rounded-lg border border-zinc-500 bg-ink-800 px-3 text-xs font-medium text-zinc-200 hover:bg-ink-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                                >
                                    {showApiKey ? 'Sembunyikan' : 'Lihat'}
                                </button>
                            </div>
                        </div>

                        <div className="space-y-1.5 md:col-span-2">
                            <label htmlFor="byok-model" className="block text-xs font-semibold text-zinc-200">
                                Nama Model
                            </label>
                            <div className="flex flex-col gap-2 sm:flex-row">
                                <input
                                    id="byok-model"
                                    type="text"
                                    value={byok.model}
                                    onChange={(e) => updateByokField('model', e.target.value)}
                                    placeholder="openai/gpt-4o-mini"
                                    className="min-h-[44px] flex-1 min-w-0 rounded-lg border border-zinc-500 bg-ink-950 px-3 text-xs font-mono text-zinc-100 placeholder:text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                                />
                                {fetchedModels.length > 0 && (
                                    <select
                                        aria-label="Pilih model dari daftar endpoint"
                                        value={fetchedModels.some((m) => m.id === byok.model) ? byok.model : ''}
                                        onChange={(e) => {
                                            if (e.target.value) updateByokField('model', e.target.value);
                                        }}
                                        className="min-h-[44px] sm:max-w-[220px] rounded-lg border border-zinc-500 bg-ink-950 px-2.5 text-xs text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                                    >
                                        <option value="">Pilih dari {fetchedModels.length} model...</option>
                                        {fetchedModels.map((m) => (
                                            <option key={m.id} value={m.id}>
                                                {m.id}
                                            </option>
                                        ))}
                                    </select>
                                )}
                            </div>
                        </div>

                        <div className="space-y-1.5">
                            <label htmlFor="byok-temperature" className="block text-xs font-semibold text-zinc-200">
                                Temperature ({byok.temperature.toFixed(1)})
                            </label>
                            <input
                                id="byok-temperature"
                                type="number"
                                min={0}
                                max={1.5}
                                step={0.1}
                                value={byok.temperature}
                                onChange={(e) => updateByokField('temperature', Number(e.target.value))}
                                className="min-h-[44px] w-full rounded-lg border border-zinc-500 bg-ink-950 px-3 text-xs font-mono text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                            />
                        </div>

                        <div className="space-y-1.5">
                            <span className="block text-xs font-semibold text-zinc-200">Notasi Blok CBS</span>
                            <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-500 bg-ink-950 p-1">
                                {(['block', 'brace'] as const).map((style) => (
                                    <button
                                        key={style}
                                        type="button"
                                        onClick={() => {
                                            setBlockStyle(style);
                                            setBlockOutputStyle(style);
                                        }}
                                        className={`min-h-[34px] rounded px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 ${
                                            blockStyle === style
                                                ? 'bg-violet-600 text-white'
                                                : 'text-zinc-300 hover:text-zinc-100'
                                        }`}
                                    >
                                        {style === 'block' ? 'Readable' : 'Brace'}
                                    </button>
                                ))}
                            </div>
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-zinc-700">
                        <div className="flex flex-wrap items-center gap-2">
                            <button
                                type="button"
                                disabled={byokStatus.kind === 'loading'}
                                onClick={handleFetchModels}
                                className="min-h-[44px] rounded-lg border border-zinc-500 bg-ink-800 px-3.5 text-xs font-semibold text-zinc-100 transition-colors hover:bg-ink-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                            >
                                Ambil Daftar Model
                            </button>
                            <button
                                type="button"
                                disabled={byokStatus.kind === 'loading'}
                                onClick={handleTestByok}
                                className="min-h-[44px] rounded-lg bg-violet-600 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-violet-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                            >
                                Uji Koneksi Endpoint
                            </button>
                            <button
                                type="button"
                                onClick={handleClearByok}
                                className="min-h-[44px] rounded-lg border border-zinc-500 bg-ink-950 px-3.5 text-xs font-medium text-zinc-300 transition-colors hover:border-red-400 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                            >
                                Reset BYOK
                            </button>
                        </div>

                        {byokStatus.message && (
                            <p
                                role="status"
                                className={`text-xs font-medium ${
                                    byokStatus.kind === 'error'
                                        ? 'text-red-300'
                                        : byokStatus.kind === 'ok'
                                          ? 'text-emerald-300'
                                          : 'text-zinc-300'
                                }`}
                            >
                                {byokStatus.message}
                            </p>
                        )}
                    </div>
                </section>
            )}

            <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-zinc-600 bg-ink-900 p-4 sm:p-5 flex flex-col justify-between space-y-3">
                    <div className="space-y-1">
                        <h2 className="text-sm font-semibold text-zinc-100">
                            Unggah Kartu Karakter Lokal
                        </h2>
                        <p className="text-xs text-zinc-300">
                            Mendukung arsip RisuAI (.charx), gambar kartu (.png), JSON karakter (.json), maupun arsip SkizoAI (.zip).
                        </p>
                    </div>

                    <input
                        ref={fileInputRef}
                        type="file"
                        accept=".charx,.png,.jpg,.jpeg,.json,.zip"
                        className="hidden"
                        aria-label="Pilih file kartu karakter lokal"
                        onChange={(e) => {
                            const f = e.target.files?.[0];
                            e.target.value = '';
                            if (f) void handleFileUpload(f);
                        }}
                    />

                    <div
                        onDragOver={(e) => {
                            e.preventDefault();
                            if (!busyState?.active) setDragActive(true);
                        }}
                        onDragLeave={() => setDragActive(false)}
                        onDrop={(e) => {
                            e.preventDefault();
                            setDragActive(false);
                            if (busyState?.active) return;
                            const f = e.dataTransfer.files?.[0];
                            if (f) void handleFileUpload(f);
                        }}
                        className={`rounded-lg border-2 border-dashed p-5 text-center transition-colors ${
                            dragActive
                                ? 'border-violet-400 bg-violet-950/30'
                                : 'border-zinc-500 bg-ink-950'
                        }`}
                    >
                        <p className="text-sm font-medium text-zinc-100">
                            {dragActive ? 'Lepaskan file untuk memuat kartu' : 'Tarik file kartu ke area ini'}
                        </p>
                        <p className="mt-1 text-xs text-zinc-400 font-mono">
                            .charx, .png, .json, .zip
                        </p>
                        <button
                            type="button"
                            disabled={Boolean(busyState?.active)}
                            onClick={() => fileInputRef.current?.click()}
                            className="mt-3 inline-flex min-h-[44px] items-center justify-center rounded-lg border border-zinc-500 bg-ink-800 px-4 text-xs font-semibold text-zinc-100 transition-colors hover:bg-ink-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                        >
                            Pilih File Kartu
                        </button>
                    </div>
                </div>

                <div className="rounded-xl border border-zinc-600 bg-ink-900 p-4 sm:p-5 flex flex-col justify-between space-y-3">
                    <div className="space-y-1">
                        <h2 className="text-sm font-semibold text-zinc-100">
                            Ambil Langsung dari RisuRealm
                        </h2>
                        <p className="text-xs text-zinc-300">
                            Tempel URL halaman karakter RisuRealm atau ID kartu untuk mengunduh paket .charx v3 beserta module.risum dan gambar.
                        </p>
                    </div>

                    <div className="space-y-3">
                        <div className="space-y-1.5">
                            <label htmlFor="risu-compat-input" className="block text-xs font-semibold text-zinc-200">
                                URL atau ID RisuRealm
                            </label>
                            <input
                                id="risu-compat-input"
                                type="text"
                                value={risuInput}
                                disabled={Boolean(busyState?.active)}
                                onChange={(e) => setRisuInput(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') void handleFetchRisuRealm();
                                }}
                                placeholder="Tempel URL atau ID karakter RisuRealm"
                                className="min-h-[44px] w-full rounded-lg border border-zinc-500 bg-ink-950 px-3 text-xs font-mono text-zinc-100 placeholder:text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 disabled:opacity-50"
                            />
                        </div>

                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                            <select
                                aria-label="Format unduhan RisuRealm"
                                value={risuFormat}
                                disabled={Boolean(busyState?.active)}
                                onChange={(e) => setRisuFormat(e.target.value as RisuRealmFormat)}
                                className="min-h-[44px] flex-1 rounded-lg border border-zinc-500 bg-ink-950 px-3 text-xs text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 disabled:opacity-50"
                            >
                                <option value="charx-v3">Arsip Penuh (.charx v3 + assets)</option>
                                <option value="json-v3">JSON Ringan (.json v3 tanpa binary)</option>
                            </select>

                            <button
                                type="button"
                                disabled={Boolean(busyState?.active) || parsedRisuInput.targets.length === 0}
                                onClick={() => void handleFetchRisuRealm()}
                                className="min-h-[44px] rounded-lg bg-violet-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-violet-700 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                            >
                                Muat dari RisuRealm
                            </button>
                        </div>
                    </div>
                </div>
            </section>

            {busyState?.active && (
                <section
                    role="status"
                    aria-live="polite"
                    className="rounded-xl border border-violet-400 bg-ink-900 p-4 space-y-3"
                >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                            <span
                                aria-hidden="true"
                                className="inline-block h-4 w-4 shrink-0 rounded-full border-2 border-zinc-400 border-t-violet-400 animate-spin"
                            />
                            <span className="text-xs font-semibold text-zinc-100 break-words">
                                {busyState.label}
                            </span>
                        </div>
                        <div className="flex items-center gap-3">
                            <span className="font-mono text-xs text-zinc-200 tabular-nums">
                                {busyState.step}/{busyState.total} ({progressPct}%)
                            </span>
                            {busyState.cancellable && (
                                <button
                                    type="button"
                                    onClick={handleStopTask}
                                    className="min-h-[44px] rounded-lg border border-red-400 bg-red-950/60 px-3.5 text-xs font-semibold text-red-200 transition-colors hover:bg-red-900/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                                >
                                    Hentikan Proses
                                </button>
                            )}
                        </div>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-ink-950 border border-zinc-700">
                        <div
                            className="h-full bg-violet-500 transition-[width] duration-200"
                            style={{ width: `${Math.max(6, progressPct)}%` }}
                        />
                    </div>
                </section>
            )}

            {banner && (
                <section
                    role={banner.tone === 'error' ? 'alert' : 'status'}
                    className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5 text-xs ${
                        banner.tone === 'error'
                            ? 'border-red-400 bg-red-950/50 text-red-200'
                            : banner.tone === 'success'
                              ? 'border-emerald-400 bg-emerald-950/50 text-emerald-200'
                              : 'border-zinc-500 bg-ink-900 text-zinc-200'
                    }`}
                >
                    <p className="font-medium break-words flex-1 min-w-[200px]">
                        <span className="font-bold mr-1.5">
                            {banner.tone === 'error' ? '[GAGAL]' : banner.tone === 'success' ? '[SELESAI]' : '[INFO]'}
                        </span>
                        {banner.message}
                    </p>
                    <button
                        type="button"
                        onClick={() => setBanner(null)}
                        className="min-h-[36px] rounded-md border border-current px-2.5 py-1 text-xs font-semibold hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                    >
                        Tutup
                    </button>
                </section>
            )}

            {!workingCard && !busyState?.active && (
                <section className="rounded-xl border border-dashed border-zinc-500 bg-ink-900/70 p-8 sm:p-10 text-center space-y-2.5">
                    <h2 className="text-base font-semibold text-zinc-100">
                        Belum ada kartu karakter yang dimuat
                    </h2>
                    <p className="mx-auto max-w-lg text-xs text-zinc-300">
                        Pilih file .charx, .png, .json, atau .zip di panel kiri, atau masukkan ID RisuRealm di panel kanan untuk memulai pemeriksaan kompatibilitas SkizoAI, Auto-Fix, dan penerjemahan bahasa.
                    </p>
                </section>
            )}

            {workingCard && report && (
                <div className="space-y-6">
                    <section className="rounded-xl border border-zinc-600 bg-ink-900 p-4 sm:p-5 space-y-4">
                        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                            <div className="flex items-start gap-3.5 min-w-0">
                                {workingCard.character_image_base64 ? (
                                    <img
                                        src={workingCard.character_image_base64}
                                        alt={`Avatar ${workingCard.name || 'karakter'}`}
                                        className="h-16 w-16 shrink-0 rounded-lg object-cover border border-zinc-600"
                                    />
                                ) : (
                                    <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg border border-zinc-600 bg-ink-800 font-mono text-sm font-bold text-zinc-200">
                                        {(workingCard.name || 'CH').slice(0, 2).toUpperCase()}
                                    </div>
                                )}

                                <div className="min-w-0 space-y-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <h2 className="text-base sm:text-lg font-bold text-zinc-100 truncate">
                                            {workingCard.name || 'Karakter Tanpa Nama'}
                                        </h2>
                                        {workingCard.creator && (
                                            <span className="rounded border border-zinc-600 bg-ink-800 px-2 py-0.5 text-xs text-zinc-300">
                                                oleh {workingCard.creator}
                                            </span>
                                        )}
                                    </div>
                                    <p className="text-xs text-zinc-300 break-words">
                                        Sumber: <span className="font-mono">{sourceLabel}</span>
                                        {sourceSizeBytes > 0 ? ` (${formatFileSize(sourceSizeBytes)})` : ''}
                                    </p>
                                    <div className="flex flex-wrap gap-2 pt-1 text-xs font-mono text-zinc-300">
                                        <span className="rounded bg-ink-800 border border-zinc-700 px-2 py-0.5">
                                            {report.stats.loreCount} lore
                                        </span>
                                        <span className="rounded bg-ink-800 border border-zinc-700 px-2 py-0.5">
                                            {report.stats.regexCount} regex
                                        </span>
                                        <span className="rounded bg-ink-800 border border-zinc-700 px-2 py-0.5">
                                            {report.stats.triggerCount} triggers
                                        </span>
                                        <span className="rounded bg-ink-800 border border-zinc-700 px-2 py-0.5">
                                            {report.stats.assetCount} assets
                                        </span>
                                        <span className="rounded bg-ink-800 border border-zinc-700 px-2 py-0.5">
                                            {report.stats.trackedVariables} vars
                                        </span>
                                        <span className="rounded bg-ink-800 border border-zinc-700 px-2 py-0.5">
                                            ~{report.stats.totalPromptTokens} prompt tokens
                                        </span>
                                    </div>
                                </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-3 lg:justify-end">
                                <div
                                    className={`rounded-lg border px-4 py-2.5 ${
                                        report.errorCount === 0 && report.warningCount === 0
                                            ? 'border-emerald-400 bg-emerald-950/50 text-emerald-200'
                                            : report.errorCount === 0
                                              ? 'border-amber-400 bg-amber-950/50 text-amber-200'
                                              : 'border-red-400 bg-red-950/50 text-red-200'
                                    }`}
                                >
                                    <div className="text-[11px] font-semibold uppercase tracking-wide">
                                        {report.compatible ? 'Kompatibel (0 Error)' : 'Butuh Perbaikan'}
                                    </div>
                                    <div className="mt-0.5 flex items-baseline gap-2">
                                        <span className="text-2xl font-bold font-mono tabular-nums">
                                            {report.score}/100
                                        </span>
                                        <span className="text-xs">
                                            ({report.errorCount} error, {report.warningCount} peringatan)
                                        </span>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-zinc-700 pt-4">
                            <div className="flex flex-wrap items-center gap-2">
                                <button
                                    type="button"
                                    disabled={Boolean(busyState?.active)}
                                    onClick={() => void handleExportZip()}
                                    className="min-h-[44px] rounded-lg bg-violet-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-violet-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                                >
                                    Unduh .zip (SkizoAI)
                                </button>
                                <button
                                    type="button"
                                    disabled={Boolean(busyState?.active)}
                                    onClick={handleExportPng}
                                    className="min-h-[44px] rounded-lg border border-zinc-500 bg-ink-800 px-3.5 text-xs font-semibold text-zinc-100 transition-colors hover:bg-ink-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                                >
                                    Unduh .card.png
                                </button>
                                <button
                                    type="button"
                                    disabled={Boolean(busyState?.active)}
                                    onClick={handleExportJson}
                                    className="min-h-[44px] rounded-lg border border-zinc-500 bg-ink-800 px-3.5 text-xs font-semibold text-zinc-100 transition-colors hover:bg-ink-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                                >
                                    Unduh .json (V2)
                                </button>
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                                {changeLog.length > 0 && (
                                    <button
                                        type="button"
                                        disabled={Boolean(busyState?.active)}
                                        onClick={handleResetToOriginal}
                                        className="min-h-[44px] rounded-lg border border-zinc-500 bg-ink-950 px-3.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-ink-800 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                                    >
                                        Kembalikan ke Asli
                                    </button>
                                )}
                                <button
                                    type="button"
                                    disabled={Boolean(busyState?.active)}
                                    onClick={handleClearCard}
                                    className="min-h-[44px] rounded-lg border border-zinc-500 bg-ink-950 px-3.5 text-xs font-medium text-zinc-300 transition-colors hover:border-red-400 hover:text-red-300 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                                >
                                    Tutup Kartu
                                </button>
                            </div>
                        </div>
                    </section>

                    <nav
                        aria-label="Mode kerja kartu karakter"
                        className="grid grid-cols-1 gap-2 sm:grid-cols-3 rounded-xl border border-zinc-600 bg-ink-900 p-1.5"
                    >
                        <button
                            type="button"
                            onClick={() => setSection('audit')}
                            aria-current={section === 'audit' ? 'page' : undefined}
                            className={`min-h-[44px] rounded-lg px-4 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 ${
                                section === 'audit'
                                    ? 'bg-violet-600 text-white'
                                    : 'text-zinc-200 hover:bg-ink-800'
                            }`}
                        >
                            Audit &amp; Auto-Fix ({report.issues.length} temuan)
                        </button>
                        <button
                            type="button"
                            onClick={() => setSection('translate')}
                            aria-current={section === 'translate' ? 'page' : undefined}
                            className={`min-h-[44px] rounded-lg px-4 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 ${
                                section === 'translate'
                                    ? 'bg-violet-600 text-white'
                                    : 'text-zinc-200 hover:bg-ink-800'
                            }`}
                        >
                            Translate Bahasa (BYOK)
                        </button>
                        <button
                            type="button"
                            onClick={() => setSection('diff')}
                            aria-current={section === 'diff' ? 'page' : undefined}
                            className={`min-h-[44px] rounded-lg px-4 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 ${
                                section === 'diff'
                                    ? 'bg-violet-600 text-white'
                                    : 'text-zinc-200 hover:bg-ink-800'
                            }`}
                        >
                            Riwayat &amp; Diff ({changeLog.length})
                        </button>
                    </nav>

                    {section === 'audit' && (
                        <section className="space-y-4">
                            <div className="rounded-xl border border-zinc-600 bg-ink-900 p-4 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                                <div className="space-y-1">
                                    <h3 className="text-sm font-semibold text-zinc-100">
                                        Perbaikan Otomatis Kompatibilitas SkizoAI
                                    </h3>
                                    <p className="text-xs text-zinc-300">
                                        Tersedia {report.deterministicFixableCount} perbaikan deterministik instan (tanpa AI) dan {report.aiFixableCount} perbaikan struktural melalui AI BYOK. Rumus skor: 100 dikurangi 12 per error dan 4 per peringatan.
                                    </p>
                                </div>

                                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                                    <button
                                        type="button"
                                        disabled={Boolean(busyState?.active) || report.deterministicFixableCount === 0}
                                        onClick={handleRunDeterministicFix}
                                        className="min-h-[44px] rounded-lg border border-zinc-500 bg-ink-800 px-4 text-xs font-semibold text-zinc-100 transition-colors hover:bg-ink-700 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                                    >
                                        Jalankan Perbaikan Instan ({report.deterministicFixableCount})
                                    </button>
                                    <button
                                        type="button"
                                        disabled={
                                            Boolean(busyState?.active) ||
                                            (report.deterministicFixableCount === 0 && report.aiFixableCount === 0)
                                        }
                                        onClick={() => void handleRunHybridAiFix()}
                                        className="min-h-[44px] rounded-lg bg-violet-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-violet-700 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                                    >
                                        Jalankan Auto-Fix Lengkap + AI ({report.deterministicFixableCount + report.aiFixableCount})
                                    </button>
                                </div>
                            </div>

                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <div className="space-y-1">
                                    <label htmlFor="filter-severity" className="block text-xs font-semibold text-zinc-200">
                                        Filter Tingkat Keparahan
                                    </label>
                                    <select
                                        id="filter-severity"
                                        value={severityFilter}
                                        onChange={(e) => setSeverityFilter(e.target.value as CompatSeverity | 'all')}
                                        className="min-h-[44px] w-full rounded-lg border border-zinc-500 bg-ink-900 px-3 text-xs text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                                    >
                                        {(Object.keys(SEVERITY_LABELS) as Array<CompatSeverity | 'all'>).map((key) => (
                                            <option key={key} value={key}>
                                                {SEVERITY_LABELS[key]}
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                <div className="space-y-1">
                                    <label htmlFor="filter-subsystem" className="block text-xs font-semibold text-zinc-200">
                                        Filter Subsistem SkizoAI
                                    </label>
                                    <select
                                        id="filter-subsystem"
                                        value={subsystemFilter}
                                        onChange={(e) => setSubsystemFilter(e.target.value as CompatSubsystem | 'all')}
                                        className="min-h-[44px] w-full rounded-lg border border-zinc-500 bg-ink-900 px-3 text-xs text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                                    >
                                        {(Object.keys(SUBSYSTEM_LABELS) as Array<CompatSubsystem | 'all'>).map((key) => (
                                            <option key={key} value={key}>
                                                {SUBSYSTEM_LABELS[key]}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            </div>

                            {filteredIssues.length === 0 ? (
                                <div className="rounded-xl border border-emerald-400/60 bg-emerald-950/30 p-6 text-center space-y-1.5">
                                    <p className="text-sm font-semibold text-emerald-200">
                                        {report.issues.length === 0
                                            ? 'Seluruh pemeriksaan kompatibilitas SkizoAI lulus tanpa temuan.'
                                            : 'Tidak ada temuan yang cocok dengan filter saat ini.'}
                                    </p>
                                    <p className="text-xs text-zinc-300">
                                        {report.issues.length === 0
                                            ? 'Kartu siap diunduh sebagai .zip SkizoAI atau diterjemahkan pada tab Translate Bahasa.'
                                            : 'Ubah pilihan filter tingkat keparahan atau subsistem untuk melihat temuan lainnya.'}
                                    </p>
                                </div>
                            ) : (
                                <ul className="space-y-3">
                                    {filteredIssues.map((issue) => (
                                        <li
                                            key={issue.id}
                                            className="rounded-xl border border-zinc-600 bg-ink-900 p-4 space-y-2"
                                        >
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <span
                                                        className={`rounded border px-2 py-0.5 font-mono text-[11px] font-bold ${
                                                            issue.severity === 'error'
                                                                ? 'border-red-400 bg-red-950/80 text-red-200'
                                                                : issue.severity === 'warning'
                                                                  ? 'border-amber-400 bg-amber-950/80 text-amber-200'
                                                                  : 'border-zinc-400 bg-ink-800 text-zinc-200'
                                                        }`}
                                                    >
                                                        {issue.severity === 'error'
                                                            ? 'ERROR'
                                                            : issue.severity === 'warning'
                                                              ? 'PERINGATAN'
                                                              : 'INFO'}
                                                    </span>
                                                    <span className="font-mono text-xs font-semibold text-zinc-100">
                                                        {issue.code}
                                                    </span>
                                                    <span className="rounded bg-ink-800 border border-zinc-700 px-2 py-0.5 text-[11px] text-zinc-300">
                                                        {SUBSYSTEM_LABELS[issue.subsystem]}
                                                    </span>
                                                </div>

                                                <span className="rounded border border-zinc-600 bg-ink-950 px-2 py-0.5 text-[11px] font-medium text-zinc-300">
                                                    {issue.fixStrategy === 'deterministic'
                                                        ? 'Bisa Perbaikan Instan'
                                                        : issue.fixStrategy === 'ai'
                                                          ? 'Bisa Auto-Fix AI'
                                                          : 'Tinjau Manual'}
                                                </span>
                                            </div>

                                            <p className="font-mono text-xs text-violet-300 break-all">
                                                Lokasi: {issue.fieldPath}
                                                {issue.line ? ` (baris ${issue.line})` : ''}
                                                {issue.symbol ? ` | Simbol: ${issue.symbol}` : ''}
                                            </p>

                                            <p className="text-xs text-zinc-100 leading-relaxed">
                                                {issue.message}
                                            </p>

                                            <p className="text-xs text-zinc-300 leading-relaxed">
                                                <span className="font-semibold text-zinc-200">Solusi: </span>
                                                {issue.suggestion}
                                            </p>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </section>
                    )}

                    {section === 'translate' && (
                        <section className="rounded-xl border border-zinc-600 bg-ink-900 p-4 sm:p-5 space-y-5">
                            <div className="space-y-1">
                                <h3 className="text-sm font-semibold text-zinc-100">
                                    Terjemahkan Kartu Karakter dengan Proteksi Sintaks SkizoAI
                                </h3>
                                <p className="text-xs text-zinc-300">
                                    Menerjemahkan narasi, dialog, lorebook, dan teks UI sambil menjaga macro {'{{char}}'}, {'{{user}}'}, ekspresi {'${...}'}, nama variabel, key asset, serta struktur HTML/CSS tetap utuh.
                                </p>
                            </div>

                            <div className="space-y-2">
                                <label htmlFor="target-lang-input" className="block text-xs font-semibold text-zinc-200">
                                    Bahasa Tujuan
                                </label>
                                <div className="flex flex-wrap gap-2">
                                    {TARGET_LANGUAGE_PRESETS.map((lang) => (
                                        <button
                                            key={lang}
                                            type="button"
                                            onClick={() =>
                                                setTranslateOpts((prev) => ({ ...prev, targetLanguage: lang }))
                                            }
                                            className={`min-h-[40px] rounded-lg border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 ${
                                                translateOpts.targetLanguage === lang
                                                    ? 'border-violet-400 bg-violet-600 text-white'
                                                    : 'border-zinc-500 bg-ink-800 text-zinc-200 hover:bg-ink-700'
                                            }`}
                                        >
                                            {lang}
                                        </button>
                                    ))}
                                </div>
                                <input
                                    id="target-lang-input"
                                    type="text"
                                    value={translateOpts.targetLanguage}
                                    onChange={(e) =>
                                        setTranslateOpts((prev) => ({ ...prev, targetLanguage: e.target.value }))
                                    }
                                    placeholder="Ketik bahasa tujuan (contoh: Bahasa Indonesia)"
                                    className="min-h-[44px] w-full sm:max-w-md rounded-lg border border-zinc-500 bg-ink-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                                />
                            </div>

                            <fieldset className="space-y-2.5">
                                <legend className="text-xs font-semibold text-zinc-200">
                                    Bagian Kartu yang Diterjemahkan
                                </legend>
                                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                                    <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border border-zinc-600 bg-ink-950 px-3.5 py-2 text-xs text-zinc-100">
                                        <input
                                            type="checkbox"
                                            checked={translateOpts.translateBasicPrompts}
                                            onChange={(e) =>
                                                setTranslateOpts((prev) => ({
                                                    ...prev,
                                                    translateBasicPrompts: e.target.checked,
                                                }))
                                            }
                                            className="h-4 w-4 accent-violet-500"
                                        />
                                        <span>Profil, Personality, Scenario, dan System Prompts</span>
                                    </label>

                                    <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border border-zinc-600 bg-ink-950 px-3.5 py-2 text-xs text-zinc-100">
                                        <input
                                            type="checkbox"
                                            checked={translateOpts.translateGreetings}
                                            onChange={(e) =>
                                                setTranslateOpts((prev) => ({
                                                    ...prev,
                                                    translateGreetings: e.target.checked,
                                                }))
                                            }
                                            className="h-4 w-4 accent-violet-500"
                                        />
                                        <span>
                                            Initial Message, Alternate Greetings ({workingCard.alternate_greetings?.length ?? 0}), dan Contoh Dialog
                                        </span>
                                    </label>

                                    <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border border-zinc-600 bg-ink-950 px-3.5 py-2 text-xs text-zinc-100">
                                        <input
                                            type="checkbox"
                                            checked={translateOpts.translateLorebook}
                                            onChange={(e) =>
                                                setTranslateOpts((prev) => ({
                                                    ...prev,
                                                    translateLorebook: e.target.checked,
                                                }))
                                            }
                                            className="h-4 w-4 accent-violet-500"
                                        />
                                        <span>Lorebook Entries ({workingCard.lore_entries?.length ?? 0} entri)</span>
                                    </label>

                                    <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border border-zinc-600 bg-ink-950 px-3.5 py-2 text-xs text-zinc-100">
                                        <input
                                            type="checkbox"
                                            checked={translateOpts.translateUiHtmlAndRegex}
                                            onChange={(e) =>
                                                setTranslateOpts((prev) => ({
                                                    ...prev,
                                                    translateUiHtmlAndRegex: e.target.checked,
                                                }))
                                            }
                                            className="h-4 w-4 accent-violet-500"
                                        />
                                        <span>Label Teks UI pada Background HTML &amp; Regex outPattern</span>
                                    </label>

                                    <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border border-zinc-600 bg-ink-950 px-3.5 py-2 text-xs text-zinc-100">
                                        <input
                                            type="checkbox"
                                            checked={translateOpts.translateName}
                                            onChange={(e) =>
                                                setTranslateOpts((prev) => ({
                                                    ...prev,
                                                    translateName: e.target.checked,
                                                }))
                                            }
                                            className="h-4 w-4 accent-violet-500"
                                        />
                                        <span>Terjemahkan Nama Karakter ({workingCard.name || 'Tanpa Nama'})</span>
                                    </label>
                                </div>
                            </fieldset>

                            {translateOpts.translateLorebook && (
                                <div className="space-y-1.5">
                                    <label htmlFor="lore-key-mode" className="block text-xs font-semibold text-zinc-200">
                                        Perlakuan Kata Kunci Aktivasi Lorebook (activation_keys)
                                    </label>
                                    <select
                                        id="lore-key-mode"
                                        value={translateOpts.loreKeyMode}
                                        onChange={(e) =>
                                            setTranslateOpts((prev) => ({
                                                ...prev,
                                                loreKeyMode: e.target.value as LoreKeyTranslateMode,
                                            }))
                                        }
                                        className="min-h-[44px] w-full sm:max-w-lg rounded-lg border border-zinc-500 bg-ink-950 px-3 text-xs text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                                    >
                                        <option value="append">
                                            Tambahkan kata kunci terjemahan setelah kata kunci asli (Direkomendasikan)
                                        </option>
                                        <option value="replace">
                                            Ganti kata kunci non-regex ke bahasa tujuan
                                        </option>
                                        <option value="keep">
                                            Biarkan activation_keys asli tanpa perubahan
                                        </option>
                                    </select>
                                </div>
                            )}

                            <div className="space-y-1.5">
                                <label htmlFor="custom-glossary" className="block text-xs font-semibold text-zinc-200">
                                    Glosarium / Aturan Istilah Khusus (Opsional)
                                </label>
                                <textarea
                                    id="custom-glossary"
                                    rows={3}
                                    value={translateOpts.customGlossary}
                                    onChange={(e) =>
                                        setTranslateOpts((prev) => ({
                                            ...prev,
                                            customGlossary: e.target.value,
                                        }))
                                    }
                                    placeholder="Contoh: Biarkan nama jurus dalam bahasa Inggris, terjemahkan 'Master' menjadi 'Tuan'."
                                    className="w-full rounded-lg border border-zinc-500 bg-ink-950 p-3 text-xs text-zinc-100 placeholder:text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                                />
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-700 pt-4">
                                <p className="text-xs text-zinc-300">
                                    Model aktif: <span className="font-mono text-zinc-100">{byok.model || '(belum diatur)'}</span>
                                </p>
                                <button
                                    type="button"
                                    disabled={Boolean(busyState?.active)}
                                    onClick={() => void handleRunTranslate()}
                                    className="min-h-[44px] rounded-lg bg-violet-600 px-5 text-xs font-semibold text-white transition-colors hover:bg-violet-700 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                                >
                                    Terjemahkan Karakter ke {translateOpts.targetLanguage || '...'}
                                </button>
                            </div>
                        </section>
                    )}

                    {section === 'diff' && (
                        <section className="space-y-4">
                            {changeLog.length === 0 ? (
                                <div className="rounded-xl border border-dashed border-zinc-500 bg-ink-900 p-8 text-center space-y-1.5">
                                    <p className="text-sm font-semibold text-zinc-100">
                                        Belum ada riwayat perubahan pada sesi ini
                                    </p>
                                    <p className="text-xs text-zinc-300">
                                        Jalankan Perbaikan Instan, Auto-Fix AI, atau Translate Bahasa untuk melihat perbandingan teks sebelum dan sesudah di sini.
                                    </p>
                                </div>
                            ) : (
                                <ul className="space-y-4">
                                    {changeLog.map((item) => (
                                        <li
                                            key={item.id}
                                            className="rounded-xl border border-zinc-600 bg-ink-900 p-4 space-y-3"
                                        >
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <span className="rounded border border-zinc-500 bg-ink-800 px-2 py-0.5 font-mono text-[11px] font-semibold text-zinc-200">
                                                        {item.source === 'deterministic'
                                                            ? 'DETERMINISTIK'
                                                            : item.source === 'ai'
                                                              ? 'AI AUTO-FIX'
                                                              : 'TRANSLATE'}
                                                    </span>
                                                    <span className="font-mono text-xs font-bold text-violet-300 break-all">
                                                        {item.fieldPath}
                                                    </span>
                                                </div>
                                            </div>

                                            <p className="text-xs text-zinc-200">{item.summary}</p>

                                            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                                                <div className="space-y-1 min-w-0">
                                                    <p className="text-[11px] font-semibold text-red-300">
                                                        Sebelum
                                                    </p>
                                                    <pre className="max-h-60 overflow-auto rounded-lg border border-zinc-700 bg-ink-950 p-3 font-mono text-[11px] text-zinc-300 whitespace-pre-wrap break-words">
                                                        {item.before || '(kosong)'}
                                                    </pre>
                                                </div>

                                                <div className="space-y-1 min-w-0">
                                                    <p className="text-[11px] font-semibold text-emerald-300">
                                                        Sesudah
                                                    </p>
                                                    <pre className="max-h-60 overflow-auto rounded-lg border border-zinc-700 bg-ink-950 p-3 font-mono text-[11px] text-zinc-100 whitespace-pre-wrap break-words">
                                                        {item.after || '(kosong)'}
                                                    </pre>
                                                </div>
                                            </div>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </section>
                    )}
                </div>
            )}
        </div>
    );
}
