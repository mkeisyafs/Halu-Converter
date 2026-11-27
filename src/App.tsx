import { useState } from 'react';
import CompatibilityStudio from './pages/CompatibilityStudio';
import Converter from './pages/Converter';
import JanitorSplitter from './pages/JanitorSplitter';
import RagBatchExporter from './pages/RagBatchExporter';

type ActiveTab = 'compat' | 'janitor' | 'converter' | 'rag';

const NAV_TABS: Array<{ id: ActiveTab; label: string }> = [
  { id: 'compat', label: 'Skizo Compat & Translate' },
  { id: 'converter', label: 'RPack / CHARX' },
  { id: 'janitor', label: 'Janitor Splitter' },
  { id: 'rag', label: 'RAG Batch' },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('compat');

  return (
    <div className="min-h-screen bg-ink-950 text-zinc-100 selection:bg-violet-500/30 selection:text-violet-100">
      <header className="sticky top-0 z-50 border-b border-zinc-700 bg-ink-950/95">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-3 sm:px-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-violet-400 bg-violet-600 font-mono text-sm font-bold text-white">
                HC
              </div>
              <div>
                <span className="font-bold tracking-tight text-zinc-100 text-base">
                  Halu Converter
                </span>
                <span className="ml-2 rounded border border-zinc-600 bg-ink-900 px-2 py-0.5 text-xs text-zinc-300 font-mono">
                  v1.2
                </span>
              </div>
            </div>
          </div>

          <nav
            aria-label="Navigasi fitur utama"
            className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 lg:flex lg:flex-wrap lg:items-center rounded-xl border border-zinc-600 bg-ink-900 p-1.5"
          >
            {NAV_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                aria-current={activeTab === tab.id ? 'page' : undefined}
                className={`flex min-h-[44px] items-center justify-center rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 ${
                  activeTab === tab.id
                    ? 'bg-violet-600 text-white'
                    : 'text-zinc-200 hover:bg-ink-800 hover:text-white'
                }`}
              >
                <span>{tab.label}</span>
              </button>
            ))}
          </nav>
        </div>
      </header>

      <main className="py-4">
        {activeTab === 'compat' ? (
          <CompatibilityStudio />
        ) : activeTab === 'janitor' ? (
          <JanitorSplitter />
        ) : activeTab === 'rag' ? (
          <RagBatchExporter />
        ) : (
          <Converter />
        )}
      </main>
    </div>
  );
}
