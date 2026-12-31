import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Check,
  Copy,
  Download,
  Edit3,
  Gamepad2,
  History,
  Layers,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  exportGlbToGltfJson,
  exportGlbToObjMtlZip,
  exportGlbToUsdz,
  exportLibraryBackupZip,
  exportMultiLodZip,
  importLibraryBackupZip,
  validateGlbIntegrity,
  type GlbIntegrityAudit,
} from '../engines/generator/meshExporters';
import { optimizeBatchGlb } from '../engines/optimizer/glbOptimizer';
import { MAX_MOBILE_GLB_BYTES, type ModelRecord } from '../types/model';
import {
  formatBytes,
  triggerBinaryDownload,
  triggerGlbDownload,
  triggerTextDownload,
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

type FilterChip = 'all' | 'rigged' | 'static' | 'favorites';
type SortOption = 'newest' | 'smallest' | 'triangles' | 'name';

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
  const [searchQuery, setSearchQuery] = useState('');
  const [filterChip, setFilterChip] = useState<FilterChip>('all');
  const [sortBy, setSortBy] = useState<SortOption>('newest');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editTags, setEditTags] = useState('');
  const [storageQuota, setStorageQuota] = useState<{ used: number; quota: number } | null>(null);
  const [auditTarget, setAuditTarget] = useState<{ model: ModelRecord; report: GlbIntegrityAudit } | null>(
    null
  );

  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const batchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      void navigator.storage
        .estimate()
        .then((est) => {
          if (est.quota) {
            setStorageQuota({ used: est.usage ?? 0, quota: est.quota });
          }
        })
        .catch(() => {});
    }
  }, [models.length]);

  const totalBytes = models.reduce((sum, m) => sum + m.optimizedBytes, 0);
  const underBudgetCount = models.filter(
    (m) => m.optimizedBytes <= MAX_MOBILE_GLB_BYTES
  ).length;

  const filteredModels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return models
      .filter((m) => {
        if (filterChip === 'rigged' && !m.hasSkeleton) return false;
        if (filterChip === 'static' && m.hasSkeleton) return false;
        if (filterChip === 'favorites' && !m.favorite) return false;
        if (q) {
          const inName = m.name.toLowerCase().includes(q);
          const inTags = (m.tags ?? []).some((t) => t.toLowerCase().includes(q));
          if (!inName && !inTags) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.favorite && !b.favorite && sortBy === 'newest') return -1;
        if (!a.favorite && b.favorite && sortBy === 'newest') return 1;
        if (sortBy === 'smallest') return a.optimizedBytes - b.optimizedBytes;
        if (sortBy === 'triangles') return a.optimizedTriangles - b.optimizedTriangles;
        if (sortBy === 'name') return a.name.localeCompare(b.name);
        return b.createdAt - a.createdAt;
      });
  }, [models, searchQuery, filterChip, sortBy]);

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
    format: 'lod' | 'obj' | 'usdz' | 'gltf'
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
      } else if (format === 'gltf') {
        const json = await exportGlbToGltfJson(model.glbBytes);
        triggerTextDownload(json, `${safe}.gltf`);
      } else {
        const usdz = await exportGlbToUsdz(model.name, model.glbBytes);
        triggerBinaryDownload(usdz, `${safe}.usdz`, 'model/vnd.usdz+zip');
      }
    } finally {
      setBusyExport(false);
    }
  };

  const handleToggleFavorite = async (m: ModelRecord) => {
    await onSaveModel({ ...m, favorite: !m.favorite });
  };

  const handleDuplicate = async (m: ModelRecord) => {
    const clone: ModelRecord = {
      ...m,
      id: `clone-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      name: `${m.name} Copy`,
      createdAt: Date.now(),
      versions: undefined,
    };
    await onSaveModel(clone);
    setStatusMsg(`Duplicated "${m.name}" to library.`);
  };

  const startEdit = (m: ModelRecord) => {
    setEditingId(m.id);
    setEditName(m.name);
    setEditTags((m.tags ?? []).join(', '));
  };

  const saveEdit = async (m: ModelRecord) => {
    const nextName = editName.trim() || m.name;
    const nextTags = editTags
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    await onSaveModel({ ...m, name: nextName, tags: nextTags });
    setEditingId(null);
    setStatusMsg(`Updated metadata for "${nextName}".`);
  };

  const handleInspectGlb = async (m: ModelRecord) => {
    const report = await validateGlbIntegrity(m.glbBytes);
    setAuditTarget({ model: m, report });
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
            Generate low-poly characters from character sheets or blueprints, keep exports under 500 KB, play inside the physics arena, and preview transparent website mascot overlays completely offline.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-6 text-sm text-slate-400 tabular-nums">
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
            <div className="text-xs text-slate-500">Library / Quota</div>
            <div className="mt-0.5 text-lg font-semibold text-white">
              {formatBytes(totalBytes)}
              {storageQuota && (
                <span className="ml-1.5 text-xs font-normal text-slate-500">
                  / {formatBytes(storageQuota.quota)}
                </span>
              )}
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
              Drop a character sheet, pick a procedural blueprint, or compress .glb files with Taubin smoothing &amp; 13-bone auto-rigging.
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
              Explore 3 worlds, socket gear, 60s Coin Rush, AI rival bot, bounce pads, slow-mo scrubber, BGM &amp; PNG/WebM captures.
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
              Preview 4 patrol behaviors, confetti reactions, sleep idle timers, host theme switch &amp; HTML/React/Vue 3 embeds.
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
              Stored locally in IndexedDB with tags, favorites, version snapshots, integrity audit &amp; ZIP backups.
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

        {/* Search, Filter Chips, Sort Bar */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#121620] px-4 py-3">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search models by name or tag..."
              className="w-full rounded-lg border border-slate-700 bg-[#0b0d12] py-1.5 pl-9 pr-3 text-xs text-white focus:border-amber-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['all', 'All'],
                ['rigged', 'Rigged'],
                ['static', 'Static'],
                ['favorites', 'Favorites'],
              ] as Array<[FilterChip, string]>
            ).map(([chip, label]) => (
              <button
                key={chip}
                type="button"
                onClick={() => setFilterChip(chip)}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                  filterChip === chip
                    ? 'border-amber-500 bg-amber-500/20 text-amber-300'
                    : 'border-slate-700 bg-[#0b0d12] text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              className="ml-1 rounded-md border border-slate-700 bg-[#0b0d12] px-2.5 py-1 text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
            >
              <option value="newest">Sort: Newest</option>
              <option value="smallest">Sort: Lightest KB</option>
              <option value="triangles">Sort: Fewest Tris</option>
              <option value="name">Sort: Name</option>
            </select>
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
        ) : filteredModels.length === 0 ? (
          <div className="mt-6 rounded-xl border border-slate-800 bg-[#121620] p-8 text-center">
            <p className="text-sm text-slate-300">
              {models.length === 0 ? 'No models stored yet.' : 'No models match your search or filter.'}
            </p>
            <button
              type="button"
              onClick={() => (models.length === 0 ? onNavigate('/generate') : (setSearchQuery(''), setFilterChip('all')))}
              className="mt-4 rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-amber-400"
            >
              {models.length === 0 ? 'Generate your first 3D model' : 'Reset Filters'}
            </button>
          </div>
        ) : (
          <div className="mt-5 overflow-x-auto rounded-xl border border-slate-800 bg-[#121620]">
            <table className="w-full min-w-[820px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-800 text-xs text-slate-400">
                  <th className="px-5 py-3.5 font-medium">Character &amp; Palette</th>
                  <th className="px-5 py-3.5 font-medium">Pipeline &amp; Versions</th>
                  <th className="px-5 py-3.5 font-medium">Raw → Optimized</th>
                  <th className="px-5 py-3.5 font-medium">Triangles</th>
                  <th className="px-5 py-3.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {filteredModels.map((m) => {
                  const underBudget = m.optimizedBytes <= MAX_MOBILE_GLB_BYTES;
                  const isEditing = editingId === m.id;
                  return (
                    <tr key={m.id} className="hover:bg-slate-900/40">
                      <td className="px-5 py-4">
                        {isEditing ? (
                          <div className="space-y-1.5">
                            <input
                              type="text"
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              className="w-full rounded border border-slate-700 bg-[#0b0d12] px-2 py-1 text-xs text-white"
                            />
                            <input
                              type="text"
                              value={editTags}
                              onChange={(e) => setEditTags(e.target.value)}
                              placeholder="tags comma-separated"
                              className="w-full rounded border border-slate-700 bg-[#0b0d12] px-2 py-1 text-[11px] text-slate-300"
                            />
                            <div className="flex gap-1.5">
                              <button
                                type="button"
                                onClick={() => void saveEdit(m)}
                                className="inline-flex items-center gap-1 rounded bg-emerald-500 px-2 py-0.5 text-[11px] font-semibold text-slate-950"
                              >
                                <Check className="h-3 w-3" /> Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingId(null)}
                                className="rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => void handleToggleFavorite(m)}
                                title={m.favorite ? 'Unpin favorite' : 'Pin favorite'}
                                className={m.favorite ? 'text-amber-400' : 'text-slate-600 hover:text-slate-300'}
                              >
                                <Star className="h-3.5 w-3.5" fill={m.favorite ? 'currentColor' : 'none'} />
                              </button>
                              <span className="font-medium text-white">{m.name}</span>
                              <button
                                type="button"
                                onClick={() => startEdit(m)}
                                title="Rename or edit tags"
                                className="text-slate-500 hover:text-amber-400"
                              >
                                <Edit3 className="h-3 w-3" />
                              </button>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                              <span>
                                {m.hasSkeleton
                                  ? `Rigged ${m.rigDensity ?? '7-bone'} (${m.animations.length} clips)`
                                  : 'Static mesh'}
                              </span>
                              {m.palette && m.palette.length > 0 && (
                                <span className="inline-flex items-center gap-1">
                                  {m.palette.slice(0, 5).map((hex) => (
                                    <span
                                      key={hex}
                                      title={hex}
                                      style={{ backgroundColor: hex }}
                                      className="inline-block h-2.5 w-2.5 rounded-full border border-white/20"
                                    />
                                  ))}
                                </span>
                              )}
                            </div>
                            {m.tags && m.tags.length > 0 && (
                              <div className="mt-1 flex flex-wrap gap-1">
                                {m.tags.map((t) => (
                                  <span
                                    key={t}
                                    className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300"
                                  >
                                    {t}
                                  </span>
                                ))}
                              </div>
                            )}
                          </>
                        )}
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
                              const fmt = e.target.value as 'lod' | 'obj' | 'usdz' | 'gltf' | '';
                              if (fmt) {
                                void handleSpecialExport(m, fmt);
                                e.target.value = '';
                              }
                            }}
                            className="rounded-md border border-slate-700 bg-[#0b0d12] px-2 py-1.5 text-[11px] text-slate-300"
                          >
                            <option value="">Export...</option>
                            <option value="gltf">.GLTF JSON</option>
                            <option value="lod">Multi-LOD ZIP</option>
                            <option value="obj">OBJ + MTL ZIP</option>
                            <option value="usdz">Apple USDZ</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => void handleInspectGlb(m)}
                            title="Inspect GLB integrity audit"
                            className="rounded-md border border-slate-800 p-1.5 text-slate-400 hover:border-sky-500/60 hover:text-sky-300"
                          >
                            <ShieldCheck className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDuplicate(m)}
                            title="Duplicate model"
                            className="rounded-md border border-slate-800 p-1.5 text-slate-400 hover:border-amber-500/60 hover:text-amber-300"
                          >
                            <Copy className="h-3.5 w-3.5" />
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

      {/* Offline GLB Integrity Inspector Modal */}
      {auditTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => setAuditTarget(null)}
        >
          <div
            className="w-full max-w-lg rounded-2xl border border-slate-700 bg-[#121620] p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-semibold text-white">
                  GLB Integrity Audit · {auditTarget.model.name}
                </h3>
                <p className="text-xs text-slate-400">
                  Pure offline glTF 2.0 container &amp; geometry verification
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAuditTarget(null)}
                className="rounded-lg border border-slate-700 bg-[#0b0d12] p-1.5 text-slate-300"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-lg border border-slate-800 bg-[#0b0d12] p-3">
                <div className="text-slate-400">Header Magic</div>
                <div className={auditTarget.report.validHeader ? 'mt-0.5 font-semibold text-emerald-400' : 'mt-0.5 text-rose-400'}>
                  {auditTarget.report.validHeader ? 'Valid glTF Binary' : 'Invalid'}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#0b0d12] p-3">
                <div className="text-slate-400">Meshes / Prims</div>
                <div className="mt-0.5 font-mono text-white">
                  {auditTarget.report.meshCount} / {auditTarget.report.primitiveCount}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#0b0d12] p-3">
                <div className="text-slate-400">Vertices / Triangles</div>
                <div className="mt-0.5 font-mono text-white">
                  {auditTarget.report.vertexCount.toLocaleString()} / {auditTarget.report.triangleCount.toLocaleString()}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#0b0d12] p-3">
                <div className="text-slate-400">Rig Joints &amp; Textures</div>
                <div className="mt-0.5 font-mono text-white">
                  {auditTarget.report.jointCount} bones · {auditTarget.report.textureCount} tex
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#0b0d12] p-3">
                <div className="text-slate-400">Bounds (W × H × D)</div>
                <div className="mt-0.5 font-mono text-white">
                  {auditTarget.report.bounds.join(' × ')} m
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#0b0d12] p-3">
                <div className="text-slate-400">Attachment Sockets</div>
                <div className="mt-0.5 font-mono text-sky-300">
                  {auditTarget.report.socketNames.length > 0
                    ? auditTarget.report.socketNames.join(', ')
                    : 'None'}
                </div>
              </div>
            </div>

            <div className="mt-4 rounded-lg border border-slate-800 bg-[#0b0d12] p-3 text-xs">
              <div className="text-slate-400">
                Animations ({auditTarget.report.animationNames.length}):
              </div>
              <div className="mt-1 text-slate-200">
                {auditTarget.report.animationNames.length > 0
                  ? auditTarget.report.animationNames.join(', ')
                  : 'Static mesh'}
              </div>
              {auditTarget.report.warnings.length > 0 ? (
                <div className="mt-2 text-amber-300">
                  Warnings: {auditTarget.report.warnings.join('; ')}
                </div>
              ) : (
                <div className="mt-2 text-emerald-400">
                  Zero NaN vertices, clean geometry &amp; mobile budget OK.
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
