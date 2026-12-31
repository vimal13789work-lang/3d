import { useRef, useState } from 'react';
import {
  Archive,
  Download,
  Gamepad2,
  History,
  Layers,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  exportGlbToObjMtlZip,
  exportGlbToUsdz,
  exportLibraryBackupZip,
  exportMultiLodZip,
  importLibraryBackupZip,
} from '../engines/generator/meshExporters';
import { optimizeBatchGlb } from '../engines/optimizer/glbOptimizer';
import { MAX_MOBILE_GLB_BYTES, type ModelRecord } from '../types/model';
import {
  formatBytes,
  triggerBinaryDownload,
  triggerGlbDownload,
} from '../utils/format';

export type AppRoute = '/' | '/generate' | '/playground' | '/mascot-demo';

interface DashboardPageProps {
  models: ModelRecord[];
  loading: boolean;
  onNavigate: (route: AppRoute, modelId?: string) => void;
  onDeleteModel: (id: string) => void;
  onImportModels: (models: ModelRecord[]) => Promise<void>;
  onRestoreVersion: (modelId: string, versionId: string) => Promise<void>;
  onSaveModel: (model: ModelRecord) => Promise<void>;
}

export default function DashboardPage({
  models,
  loading,
  onNavigate,
  onDeleteModel,
  onImportModels,
  onRestoreVersion,
  onSaveModel,
}: DashboardPageProps) {
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busyExport, setBusyExport] = useState(false);
  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const batchInputRef = useRef<HTMLInputElement | null>(null);

  const totalBytes = models.reduce((sum, m) => sum + m.optimizedBytes, 0);
  const underBudgetCount = models.filter(
    (m) => m.optimizedBytes <= MAX_MOBILE_GLB_BYTES
  ).length;

  const handleExportAllBackup = () => {
    const zipBytes = exportLibraryBackupZip(models);
    triggerBinaryDownload(zipBytes, '3d-labs-library-backup.zip', 'application/zip');
    setStatusMsg(`Exported ${models.length} models into offline backup archive.`);
  };

  const handleRestoreBackupFile = async (file: File) => {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const restored = importLibraryBackupZip(bytes);
      await onImportModels(restored);
      setStatusMsg(`Restored ${restored.length} models from archive.`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Backup restore failed');
    }
  };

  const handleBatchGlbUpload = async (fileList: FileList) => {
    const files = Array.from(fileList).filter((f) => f.name.toLowerCase().endsWith('.glb'));
    if (files.length === 0) return;
    setBusyExport(true);
    try {
      const items = await Promise.all(
        files.map(async (f) => ({
          name: f.name.replace(/\.glb$/i, ''),
          bytes: new Uint8Array(await f.arrayBuffer()),
        }))
      );
      const optimized = await optimizeBatchGlb(items, 500);
      for (const item of optimized) {
        await onSaveModel({
          id: `batch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: item.name,
          mode: 'uploaded',
          createdAt: Date.now(),
          rawBytes: item.stats.rawBytes,
          optimizedBytes: item.stats.optimizedBytes,
          rawTriangles: item.stats.rawTriangles,
          optimizedTriangles: item.stats.optimizedTriangles,
          hasSkeleton: item.info.hasSkeleton,
          animations: item.info.animations,
          glbBytes: item.glbBytes,
        });
      }
      setStatusMsg(`Batch-compressed ${optimized.length} .glb files below 500 KB.`);
    } finally {
      setBusyExport(false);
    }
  };

  const handleSpecialExport = async (
    model: ModelRecord,
    format: 'lod' | 'obj' | 'usdz'
  ) => {
    setBusyExport(true);
    try {
      const safe = model.name.replace(/[^a-zA-Z0-9_-]/g, '_');
      if (format === 'lod') {
        const zip = await exportMultiLodZip(
          model.name,
          model.rawGlbBytes ?? model.glbBytes
        );
        triggerBinaryDownload(zip, `${safe}-multi-lod.zip`, 'application/zip');
      } else if (format === 'obj') {
        const zip = await exportGlbToObjMtlZip(model.name, model.glbBytes);
        triggerBinaryDownload(zip, `${safe}-obj-mtl.zip`, 'application/zip');
      } else {
        const usdz = await exportGlbToUsdz(model.name, model.glbBytes);
        triggerBinaryDownload(usdz, `${safe}.usdz`, 'model/vnd.usdz+zip');
      }
    } finally {
      setBusyExport(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-6 py-10">
      <section className="flex flex-col justify-between gap-6 border-b border-slate-800/80 pb-8 md:flex-row md:items-end">
        <div className="max-w-2xl">
          <p className="text-sm text-amber-400">Offline Browser Studio</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-white [text-wrap:balance] sm:text-4xl">
            Build, compress, and test lightweight 3D characters
          </h1>
          <p className="mt-3 text-base leading-relaxed text-slate-400">
            Generate low-poly characters from character sheets, keep exports under 500 KB, play inside the physics arena, and preview transparent website mascot overlays completely offline.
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
              Drop a character sheet, pose photos, or .glb to auto-rig, generate PBR maps, and compress below budget—with optional Manual Mode.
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
              Test double-jump, dash, obstacle coins, toon shader, 4 cameras, Web Audio FX, Gamepad, and 2× PNG sticker captures.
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
              Preview cursor head tracking, speech bubbles, section anchor jumps, drag-and-toss physics, and Web Component embeds.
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
              Stored locally in IndexedDB with version history, multi-LOD export, and full ZIP archive backup.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyExport}
              onClick={() => batchInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#121620] px-3 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/70 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Batch Compress GLBs</span>
            </button>
            <input
              ref={batchInputRef}
              type="file"
              multiple
              accept=".glb"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void handleBatchGlbUpload(e.target.files);
                  e.target.value = '';
                }
              }}
            />

            <button
              type="button"
              onClick={handleExportAllBackup}
              disabled={models.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#121620] px-3 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/70 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Archive className="h-3.5 w-3.5" />
              <span>Backup ZIP</span>
            </button>

            <button
              type="button"
              onClick={() => backupInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#121620] px-3 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/70 whitespace-nowrap shrink-0"
            >
              <History className="h-3.5 w-3.5" />
              <span>Restore ZIP</span>
            </button>
            <input
              ref={backupInputRef}
              type="file"
              accept=".zip"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  void handleRestoreBackupFile(file);
                  e.target.value = '';
                }
              }}
            />

            <button
              type="button"
              onClick={() => onNavigate('/generate')}
              className="rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-400 whitespace-nowrap shrink-0"
            >
              Create or Optimize GLB
            </button>
          </div>
        </div>

        {statusMsg && (
          <div className="mt-4 rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-4 py-2 text-xs text-emerald-300">
            {statusMsg}
          </div>
        )}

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
            <table className="w-full min-w-[780px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-800 text-xs text-slate-400">
                  <th className="px-5 py-3.5 font-medium">Character</th>
                  <th className="px-5 py-3.5 font-medium">Pipeline &amp; Versions</th>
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
                            ? `Rigged ${m.rigDensity ?? '7-bone'} (${m.animations.length} clips)`
                            : 'Static mesh (procedural motion)'}
                        </div>
                      </td>
                      <td className="px-5 py-4 text-xs text-slate-300">
                        <div>
                          {m.mode === 'template'
                            ? `${m.sculptStyle === 'toy' ? `Toy · ${m.template ?? 'blocky'}` : 'Contour rig'}${m.archetype && m.archetype !== 'humanoid' ? ` · ${m.archetype}` : ''}`
                            : m.mode === 'silhouette'
                            ? 'Silhouette carved'
                            : m.mode === 'uploaded'
                            ? 'Uploaded GLB'
                            : 'Built-in starter'}
                        </div>
                        {m.versions && m.versions.length > 1 && (
                          <select
                            defaultValue=""
                            onChange={(e) => {
                              if (e.target.value) {
                                void onRestoreVersion(m.id, e.target.value);
                                e.target.value = '';
                              }
                            }}
                            className="mt-1 rounded border border-slate-700 bg-[#0b0d12] px-2 py-0.5 text-[11px] text-slate-300"
                          >
                            <option value="">Restore snapshot ({m.versions.length})...</option>
                            {m.versions.map((v) => (
                              <option key={v.versionId} value={v.versionId}>
                                {v.label}
                              </option>
                            ))}
                          </select>
                        )}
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
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => onNavigate('/playground', m.id)}
                            className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-500 whitespace-nowrap shrink-0"
                          >
                            Test
                          </button>
                          <button
                            type="button"
                            onClick={() => onNavigate('/mascot-demo', m.id)}
                            className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-500 whitespace-nowrap shrink-0"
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
                          <select
                            disabled={busyExport}
                            defaultValue=""
                            aria-label="More export formats"
                            onChange={(e) => {
                              const fmt = e.target.value as 'lod' | 'obj' | 'usdz' | '';
                              if (fmt) {
                                void handleSpecialExport(m, fmt);
                                e.target.value = '';
                              }
                            }}
                            className="rounded-md border border-slate-700 bg-[#0b0d12] px-2 py-1.5 text-[11px] text-slate-300"
                          >
                            <option value="">Export...</option>
                            <option value="lod">Multi-LOD ZIP</option>
                            <option value="obj">OBJ + MTL ZIP</option>
                            <option value="usdz">Apple USDZ</option>
                          </select>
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
