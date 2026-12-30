import { useState } from 'react';
import { Check, Download, Gamepad2, Sparkles, Upload } from 'lucide-react';
import { fileToViewImage } from '../engines/generator/imageUtils';
import { createSampleViews } from '../engines/generator/presetModels';
import { generateRiggedTemplateGlb } from '../engines/generator/riggedTemplateBuilder';
import { generateSilhouetteGlb } from '../engines/generator/silhouetteCarver';
import { inspectGlbBytes, optimizeGlbBytes } from '../engines/optimizer/glbOptimizer';
import {
  MAX_MOBILE_GLB_BYTES,
  type GeneratorMode,
  type ModelRecord,
  type TemplateKind,
  type ViewImageData,
  type ViewSlot,
} from '../types/model';
import { formatBytes, triggerGlbDownload } from '../utils/format';
import type { AppRoute } from './DashboardPage';

interface GeneratePageProps {
  onSaveModel: (model: ModelRecord) => Promise<void>;
  onNavigate: (route: AppRoute, modelId?: string) => void;
}

const VIEW_SLOTS: Array<{ slot: ViewSlot; label: string; required?: boolean }> = [
  { slot: 'front', label: 'Front View', required: true },
  { slot: 'back', label: 'Back View' },
  { slot: 'left', label: 'Left Profile' },
  { slot: 'right', label: 'Right Profile' },
  { slot: 'threeQuarter', label: '3/4 View (Optional)' },
];

type PipelineStage = 'idle' | 'preparing' | 'generating' | 'optimizing' | 'done' | 'error';

function previewDataUrlFromView(view: ViewImageData): string {
  if (view.previewUrl) return view.previewUrl;
  if (typeof document === 'undefined') return '';
  const c = document.createElement('canvas');
  c.width = view.width;
  c.height = view.height;
  const ctx = c.getContext('2d');
  if (!ctx) return '';
  ctx.putImageData(
    new ImageData(new Uint8ClampedArray(view.rgba), view.width, view.height),
    0,
    0
  );
  return c.toDataURL('image/png');
}

export default function GeneratePage({ onSaveModel, onNavigate }: GeneratePageProps) {
  const [name, setName] = useState('Custom Mascot');
  const [mode, setMode] = useState<GeneratorMode>('template');
  const [template, setTemplate] = useState<TemplateKind>('blocky');
  const [autoRemoveBg, setAutoRemoveBg] = useState(true);
  const [views, setViews] = useState<Partial<Record<ViewSlot, ViewImageData>>>({});
  const [stage, setStage] = useState<PipelineStage>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [resultModel, setResultModel] = useState<ModelRecord | null>(null);

  const handleFileSlot = async (slot: ViewSlot, file: File) => {
    setErrorMsg(null);
    try {
      const processed = await fileToViewImage(file, slot, autoRemoveBg, 256);
      setViews((prev) => ({ ...prev, [slot]: processed }));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load image');
    }
  };

  const handleLoadSamples = () => {
    setErrorMsg(null);
    const samples = createSampleViews([245, 158, 11], [56, 189, 248]);
    const withPreviews: Partial<Record<ViewSlot, ViewImageData>> = {};
    for (const key of Object.keys(samples) as ViewSlot[]) {
      const v = samples[key];
      if (v) {
        withPreviews[key] = {
          ...v,
          previewUrl: previewDataUrlFromView(v),
        };
      }
    }
    setViews(withPreviews);
  };

  const handleGenerate = async () => {
    if (!views.front && !views.back && !views.left && !views.right) {
      setErrorMsg('Upload at least a Front character image (or click Load Sample Views).');
      return;
    }

    setErrorMsg(null);
    setResultModel(null);

    try {
      setStage('preparing');
      await new Promise((r) => setTimeout(r, 40));

      setStage('generating');
      let rawGlb: Uint8Array;
      let animations: string[] = [];
      let hasSkeleton = false;

      if (mode === 'template') {
        const res = await generateRiggedTemplateGlb(views, {
          name: name.trim() || 'Custom Mascot',
          template,
          quadSize: 128,
        });
        rawGlb = res.glbBytes;
        animations = res.animations;
        hasSkeleton = true;
      } else {
        const res = await generateSilhouetteGlb(views, {
          name: name.trim() || 'Carved Character',
          resolution: 20,
          atlasQuadSize: 128,
        });
        rawGlb = res.glbBytes;
      }

      setStage('optimizing');
      const { glbBytes, stats } = await optimizeGlbBytes(rawGlb, {
        targetMaxBytes: MAX_MOBILE_GLB_BYTES,
      });

      const record: ModelRecord = {
        id: `model-${Date.now()}`,
        name: name.trim() || 'Custom Mascot',
        mode,
        template: mode === 'template' ? template : undefined,
        createdAt: Date.now(),
        rawBytes: stats.rawBytes,
        optimizedBytes: stats.optimizedBytes,
        rawTriangles: stats.rawTriangles,
        optimizedTriangles: stats.optimizedTriangles,
        hasSkeleton,
        animations,
        glbBytes,
        rawGlbBytes: rawGlb,
      };

      await onSaveModel(record);
      setResultModel(record);
      setStage('done');
    } catch (err) {
      setStage('error');
      setErrorMsg(err instanceof Error ? err.message : 'Generation failed');
    }
  };

  const handleDirectGlbOptimize = async (file: File) => {
    setErrorMsg(null);
    setResultModel(null);
    try {
      setStage('preparing');
      const rawBytes = new Uint8Array(await file.arrayBuffer());
      const info = await inspectGlbBytes(rawBytes);

      setStage('optimizing');
      const { glbBytes, stats } = await optimizeGlbBytes(rawBytes, {
        targetMaxBytes: MAX_MOBILE_GLB_BYTES,
      });

      const cleanName = file.name.replace(/\.glb$/i, '');
      const record: ModelRecord = {
        id: `glb-${Date.now()}`,
        name: cleanName,
        mode: 'uploaded',
        createdAt: Date.now(),
        rawBytes: stats.rawBytes,
        optimizedBytes: stats.optimizedBytes,
        rawTriangles: stats.rawTriangles,
        optimizedTriangles: stats.optimizedTriangles,
        hasSkeleton: info.hasSkeleton,
        animations: info.animations,
        glbBytes,
      };

      await onSaveModel(record);
      setResultModel(record);
      setStage('done');
    } catch (err) {
      setStage('error');
      setErrorMsg(err instanceof Error ? err.message : 'Could not optimize GLB file');
    }
  };

  const steps: Array<{ key: PipelineStage; label: string }> = [
    { key: 'preparing', label: 'Preparing Views' },
    { key: 'generating', label: 'Building 3D Mesh' },
    { key: 'optimizing', label: 'Compressing < 500 KB' },
    { key: 'done', label: 'Saved Offline' },
  ];
  const stageIndex = steps.findIndex((s) => s.key === stage);

  return (
    <div className="mx-auto max-w-6xl px-6 py-10">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800 pb-6">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-white">
            Multi-View 3D Generator &amp; Optimizer
          </h1>
          <p className="mt-1.5 text-sm text-slate-400">
            Runs 100% offline in your browser and automatically caps exports below 500 KB.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={handleLoadSamples}
            className="rounded-lg border border-slate-700 bg-[#121620] px-4 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/70 whitespace-nowrap shrink-0"
          >
            Load Sample Views
          </button>

          <label className="cursor-pointer rounded-lg border border-slate-700 bg-[#121620] px-4 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/70 whitespace-nowrap shrink-0">
            Optimize Existing .GLB
            <input
              type="file"
              accept=".glb"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleDirectGlbOptimize(file);
              }}
            />
          </label>
        </div>
      </div>

      <div className="mt-8 grid gap-8 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <div className="grid gap-4 rounded-xl border border-slate-800 bg-[#121620] p-5 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-400">
                Character Name
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-700 bg-[#0b0d12] px-3 py-2 text-sm text-white focus:border-amber-500 focus:outline-none"
                placeholder="Character name"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-400">
                Generation Method
              </label>
              <div className="mt-1.5 flex rounded-lg border border-slate-700 bg-[#0b0d12] p-1">
                <button
                  type="button"
                  onClick={() => setMode('template')}
                  className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    mode === 'template'
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  Rigged Template
                </button>
                <button
                  type="button"
                  onClick={() => setMode('silhouette')}
                  className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    mode === 'silhouette'
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  Silhouette Carve
                </button>
              </div>
            </div>

            {mode === 'template' && (
              <div>
                <label className="block text-xs font-medium text-slate-400">
                  Character Body Style
                </label>
                <div className="mt-1.5 flex gap-2">
                  {(['blocky', 'chibi', 'bot'] as TemplateKind[]).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTemplate(t)}
                      className={`flex-1 rounded-lg border px-3 py-2 text-xs font-medium capitalize transition-colors ${
                        template === t
                          ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                          : 'border-slate-700 bg-[#0b0d12] text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="flex items-end pb-1">
              <label className="flex cursor-pointer items-center gap-2.5 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={autoRemoveBg}
                  onChange={(e) => setAutoRemoveBg(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-600 accent-amber-500"
                />
                <span>Auto-remove solid background</span>
              </label>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 md:grid-cols-3">
            {VIEW_SLOTS.map(({ slot, label, required }) => {
              const current = views[slot];
              return (
                <label
                  key={slot}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const file = e.dataTransfer.files?.[0];
                    if (file) void handleFileSlot(slot, file);
                  }}
                  className="flex min-h-[168px] cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-slate-700 bg-[#121620] p-4 text-center transition-colors hover:border-amber-500/70"
                >
                  {current?.previewUrl ? (
                    <div className="flex flex-col items-center">
                      <img
                        src={current.previewUrl}
                        alt={label}
                        className="h-24 w-24 rounded-lg bg-[#0b0d12] object-contain"
                      />
                      <span className="mt-2 text-xs font-medium text-white">
                        {label}
                      </span>
                      <span className="text-[11px] text-slate-400">Click to replace</span>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center">
                      <Upload className="h-6 w-6 text-slate-500" />
                      <span className="mt-2.5 text-sm font-medium text-slate-200">
                        {label}
                      </span>
                      <span className="mt-1 text-xs text-slate-500">
                        {required ? 'Required · Drop PNG/JPG' : 'Optional · Drop PNG/JPG'}
                      </span>
                    </div>
                  )}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleFileSlot(slot, file);
                    }}
                  />
                </label>
              );
            })}
          </div>
        </div>

        <aside className="flex flex-col justify-between rounded-xl border border-slate-800 bg-[#121620] p-6">
          <div>
            <h2 className="text-lg font-semibold text-white">Build Pipeline</h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              {mode === 'template'
                ? 'Wraps your character views onto a pre-rigged 3D skeleton with Idle, Walk, Jump, and Quirky clips.'
                : 'Carves a low-poly 3D mesh from your silhouettes and projects each view onto its side.'}
            </p>

            <button
              type="button"
              onClick={() => void handleGenerate()}
              disabled={stage === 'preparing' || stage === 'generating' || stage === 'optimizing'}
              className="mt-5 w-full rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 disabled:opacity-50"
            >
              Generate &amp; Optimize 3D Model
            </button>

            <ol className="mt-6 space-y-3 border-t border-slate-800 pt-5 text-xs">
              {steps.map((s, idx) => {
                const completed = stage === 'done' || (stageIndex > idx && stage !== 'error');
                const active = stage === s.key && stage !== 'done';
                return (
                  <li key={s.key} className="flex items-center justify-between">
                    <span
                      className={
                        completed
                          ? 'text-emerald-400'
                          : active
                          ? 'font-semibold text-amber-400'
                          : 'text-slate-500'
                      }
                    >
                      {idx + 1}. {s.label}
                    </span>
                    {completed && <Check className="h-4 w-4 text-emerald-400" />}
                  </li>
                );
              })}
            </ol>

            {errorMsg && (
              <div className="mt-4 rounded-lg border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-300">
                {errorMsg}
              </div>
            )}
          </div>

          {resultModel && (
            <div className="mt-6 border-t border-slate-800 pt-5">
              <div className="text-xs text-slate-400">Size Comparison</div>
              <div className="mt-1 flex items-baseline gap-2 font-mono text-base font-semibold tabular-nums">
                <span className="text-slate-400">{formatBytes(resultModel.rawBytes)}</span>
                <span className="text-slate-600">→</span>
                <span className="text-emerald-400">
                  {formatBytes(resultModel.optimizedBytes)}
                </span>
              </div>
              <div className="mt-1 text-xs text-slate-400 tabular-nums">
                {resultModel.rawTriangles.toLocaleString()} →{' '}
                {resultModel.optimizedTriangles.toLocaleString()} tris ·{' '}
                {resultModel.optimizedBytes <= MAX_MOBILE_GLB_BYTES
                  ? 'Under 500 KB target'
                  : 'Best effort'}
              </div>

              <div className="mt-4 grid gap-2">
                <button
                  type="button"
                  onClick={() => triggerGlbDownload(resultModel.glbBytes, resultModel.name)}
                  className="flex items-center justify-center gap-2 rounded-lg bg-white px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-slate-200"
                >
                  <Download className="h-4 w-4" />
                  <span>Download .GLB</span>
                </button>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => onNavigate('/playground', resultModel.id)}
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-[#0b0d12] px-3 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/70"
                  >
                    <Gamepad2 className="h-3.5 w-3.5" />
                    <span>Playground</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('/mascot-demo', resultModel.id)}
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-[#0b0d12] px-3 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/70"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>Mascot</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
