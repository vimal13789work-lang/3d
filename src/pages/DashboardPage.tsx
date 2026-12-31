import { Download, Gamepad2, Layers, Sparkles, Trash2 } from 'lucide-react';
import { MAX_MOBILE_GLB_BYTES, type ModelRecord } from '../types/model';
import { formatBytes, triggerGlbDownload } from '../utils/format';

export type AppRoute = '/' | '/generate' | '/playground' | '/mascot-demo';

interface DashboardPageProps {
  models: ModelRecord[];
  loading: boolean;
  onNavigate: (route: AppRoute, modelId?: string) => void;
  onDeleteModel: (id: string) => void;
}

export default function DashboardPage({
  models,
  loading,
  onNavigate,
  onDeleteModel,
}: DashboardPageProps) {
  const totalBytes = models.reduce((sum, m) => sum + m.optimizedBytes, 0);
  const underBudgetCount = models.filter(
    (m) => m.optimizedBytes <= MAX_MOBILE_GLB_BYTES
  ).length;

  return (
    <div className="mx-auto max-w-6xl px-6 py-10">
      <section className="flex flex-col justify-between gap-6 border-b border-slate-800/80 pb-8 md:flex-row md:items-end">
        <div className="max-w-2xl">
          <p className="text-sm text-amber-400">Offline Browser Studio</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-white [text-wrap:balance] sm:text-4xl">
            Build, compress, and test lightweight 3D characters
          </h1>
          <p className="mt-3 text-base leading-relaxed text-slate-400">
            Generate low-poly characters from multi-view images, keep every export under 500 KB for fast browser loading, test movement in the playground, and preview transparent website mascot overlays completely offline.
          </p>
        </div>

        <div className="flex items-center gap-6 text-sm text-slate-400 tabular-nums">
          <div>
            <div className="text-xs text-slate-500">Saved models</div>
            <div className="mt-0.5 text-lg font-semibold text-white">{models.length}</div>
          </div>
          <div className="h-8 w-px bg-slate-800" />
          <div>
            <div className="text-xs text-slate-500">Under 500 KB</div>
            <div className="mt-0.5 text-lg font-semibold text-white">
              {underBudgetCount}/{models.length}
            </div>
          </div>
          <div className="h-8 w-px bg-slate-800" />
          <div>
            <div className="text-xs text-slate-500">Storage used</div>
            <div className="mt-0.5 text-lg font-semibold text-white">
              {formatBytes(totalBytes)}
            </div>
          </div>
        </div>
      </section>

      <section className="mt-8 grid gap-5 md:grid-cols-3">
        <button
          type="button"
          onClick={() => onNavigate('/generate')}
          className="group flex flex-col justify-between rounded-xl border border-slate-800 bg-[#121620] p-6 text-left transition-colors hover:border-amber-500/60"
        >
          <div>
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400">
              <Layers className="h-5 w-5" />
            </div>
            <h2 className="mt-4 text-lg font-semibold text-white">
              Auto 3D Generator
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
              Drop a character sheet, pose photo(s), or .glb to automatically rig, compress below 500 KB, and preview in 3D—with optional Manual Mode.
            </p>
          </div>
          <span className="mt-5 text-sm font-medium text-amber-400 group-hover:text-amber-300">
            Open generator →
          </span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('/playground')}
          className="group flex flex-col justify-between rounded-xl border border-slate-800 bg-[#121620] p-6 text-left transition-colors hover:border-amber-500/60"
        >
          <div>
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-sky-500/15 text-sky-400">
              <Gamepad2 className="h-5 w-5" />
            </div>
            <h2 className="mt-4 text-lg font-semibold text-white">
              3D Game Playground
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
              Test WASD and touch movement, jump physics, scale, wireframe inspection, and rigged or procedural animations.
            </p>
          </div>
          <span className="mt-5 text-sm font-medium text-amber-400 group-hover:text-amber-300">
            Launch arena →
          </span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('/mascot-demo')}
          className="group flex flex-col justify-between rounded-xl border border-slate-800 bg-[#121620] p-6 text-left transition-colors hover:border-amber-500/60"
        >
          <div>
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
              <Sparkles className="h-5 w-5" />
            </div>
            <h2 className="mt-4 text-lg font-semibold text-white">
              Website Mascot Sandbox
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
              Preview a transparent overlay mascot walking along headers, jumping on scroll, and reacting to page clicks.
            </p>
          </div>
          <span className="mt-5 text-sm font-medium text-amber-400 group-hover:text-amber-300">
            Preview mascot →
          </span>
        </button>
      </section>

      <section className="mt-10">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold text-white">Offline Model Library</h2>
            <p className="mt-1 text-sm text-slate-400">
              Stored locally in browser IndexedDB with raw and optimized sizes.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('/generate')}
            className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 whitespace-nowrap shrink-0"
          >
            Create or Optimize GLB
          </button>
        </div>

        {loading ? (
          <div className="mt-6 rounded-xl border border-slate-800 bg-[#121620] p-8 text-center text-sm text-slate-400">
            Loading offline model library...
          </div>
        ) : models.length === 0 ? (
          <div className="mt-6 rounded-xl border border-slate-800 bg-[#121620] p-8 text-center">
            <p className="text-sm text-slate-300">No models stored yet.</p>
            <button
              type="button"
              onClick={() => onNavigate('/generate')}
              className="mt-4 rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-amber-400"
            >
              Generate your first 3D model
            </button>
          </div>
        ) : (
          <div className="mt-5 overflow-x-auto rounded-xl border border-slate-800 bg-[#121620]">
            <table className="w-full min-w-[720px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-800 text-xs text-slate-400">
                  <th className="px-5 py-3.5 font-medium">Character</th>
                  <th className="px-5 py-3.5 font-medium">Pipeline</th>
                  <th className="px-5 py-3.5 font-medium">Raw → Optimized</th>
                  <th className="px-5 py-3.5 font-medium">Triangles</th>
                  <th className="px-5 py-3.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {models.map((m) => {
                  const underBudget = m.optimizedBytes <= MAX_MOBILE_GLB_BYTES;
                  return (
                    <tr key={m.id} className="hover:bg-slate-900/40">
                      <td className="px-5 py-4">
                        <div className="font-medium text-white">{m.name}</div>
                        <div className="mt-0.5 text-xs text-slate-400">
                          {m.hasSkeleton
                            ? `Rigged (${m.animations.length} clips)`
                            : 'Static mesh (procedural motion)'}
                        </div>
                      </td>
                      <td className="px-5 py-4 text-xs text-slate-300">
                        {m.mode === 'template'
                          ? `Template · ${m.template ?? 'blocky'}`
                          : m.mode === 'silhouette'
                          ? 'Silhouette carved'
                          : m.mode === 'uploaded'
                          ? 'Uploaded GLB'
                          : 'Built-in starter'}
                      </td>
                      <td className="px-5 py-4 font-mono text-xs tabular-nums">
                        <span className="text-slate-400">{formatBytes(m.rawBytes)}</span>
                        <span className="mx-1.5 text-slate-600">→</span>
                        <span className={underBudget ? 'font-semibold text-emerald-400' : 'text-amber-400'}>
                          {formatBytes(m.optimizedBytes)}
                        </span>
                      </td>
                      <td className="px-5 py-4 font-mono text-xs text-slate-300 tabular-nums">
                        {m.rawTriangles.toLocaleString()} → {m.optimizedTriangles.toLocaleString()}
                      </td>
                      <td className="px-5 py-4">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => onNavigate('/playground', m.id)}
                            className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-500 whitespace-nowrap shrink-0"
                          >
                            Test
                          </button>
                          <button
                            type="button"
                            onClick={() => onNavigate('/mascot-demo', m.id)}
                            className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-500 whitespace-nowrap shrink-0"
                          >
                            Mascot
                          </button>
                          <button
                            type="button"
                            onClick={() => triggerGlbDownload(m.glbBytes, m.name)}
                            title="Download .glb"
                            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-amber-500/70 whitespace-nowrap shrink-0"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>GLB</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteModel(m.id)}
                            title="Remove model"
                            className="rounded-md border border-slate-800 p-1.5 text-slate-400 hover:border-rose-500/50 hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
