import { useMemo, useState } from 'react';
import { Cpu, Search, Sparkles, X } from 'lucide-react';
import {
  OFFLINE_FEATURE_CATALOG,
  type OfflineFeatureCategory,
} from '../config/offlineCatalog';

interface OfflineAtlasModalProps {
  open: boolean;
  onClose: () => void;
}

const CATEGORIES: Array<'All' | OfflineFeatureCategory> = [
  'All',
  'Engine: Geometry',
  'Engine: Texture & PBR',
  'Engine: Auto-Rig & Motion',
  'Generator Studio',
  'Asset Library & Export',
  'Playground Arena',
  'Mascot Sandbox & Core',
];

export function OfflineAtlasModal({ open, onClose }: OfflineAtlasModalProps) {
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState<'All' | OfflineFeatureCategory>('All');
  const [engineOnly, setEngineOnly] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return OFFLINE_FEATURE_CATALOG.filter((f) => {
      if (engineOnly && !f.isEngineUpgrade) return false;
      if (cat !== 'All' && f.category !== cat) return false;
      if (
        q &&
        !f.title.toLowerCase().includes(q) &&
        !f.description.toLowerCase().includes(q) &&
        !f.category.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [query, cat, engineOnly]);

  if (!open) return null;

  const engineCount = OFFLINE_FEATURE_CATALOG.filter((f) => f.isEngineUpgrade).length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[86dvh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-[#121620] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-6 py-4">
          <div>
            <h2 className="text-lg font-semibold text-white">
              Offline Feature Atlas ({OFFLINE_FEATURE_CATALOG.length} Capabilities · {engineCount} Engine Upgrades)
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              100% browser-native TypeScript, WebGL &amp; Web Audio architecture — zero cloud APIs or telemetry.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Atlas"
            className="rounded-lg border border-slate-700 bg-[#0b0d12] p-2 text-slate-300 hover:border-amber-500 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 border-b border-slate-800 bg-[#0e121b] px-6 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search geometry smoothing, sockets, PBR, arena, mascot..."
                className="w-full rounded-lg border border-slate-700 bg-[#0b0d12] py-1.5 pl-9 pr-3 text-xs text-white focus:border-amber-500 focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => setEngineOnly((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                engineOnly
                  ? 'border-amber-500 bg-amber-500 text-slate-950 font-semibold'
                  : 'border-slate-700 bg-[#0b0d12] text-slate-300 hover:border-amber-500/70'
              }`}
            >
              <Cpu className="h-3.5 w-3.5" />
              <span>Engine Upgrades Only ({engineCount})</span>
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {CATEGORIES.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCat(c)}
                className={`rounded-md border px-2.5 py-1 text-[11px] font-medium ${
                  cat === c
                    ? 'border-amber-500 bg-amber-500/20 text-amber-300'
                    : 'border-slate-800 bg-[#0b0d12] text-slate-400 hover:text-slate-200'
                }`}
              >
                {c}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-3 overflow-y-auto p-6 sm:grid-cols-2">
          {filtered.map((item) => (
            <div
              key={item.id}
              className="rounded-xl border border-slate-800 bg-[#0b0d12] p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
                  {item.isEngineUpgrade ? (
                    <Cpu className="h-3.5 w-3.5 text-amber-400" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 text-sky-400" />
                  )}
                  <span>
                    #{item.id} {item.title}
                  </span>
                </span>
                <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300">
                  {item.category}
                </span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                {item.description}
              </p>
            </div>
          ))}
          {filtered.length === 0 && (
            <div className="col-span-full py-12 text-center text-xs text-slate-500">
              No matching offline features found.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
