import { useState } from 'react';
import {
  Check,
  Download,
  Gamepad2,
  Grid,
  SlidersHorizontal,
  Sparkles,
  Upload,
} from 'lucide-react';
import MiniModelViewer from '../components/MiniModelViewer';
import {
  autoConfigureFromViews,
  deriveCharacterName,
  inferSlotFromFilename,
} from '../engines/generator/autoConfig';
import {
  splitCharacterSheetFile,
  splitCharacterSheetRgba,
  type DetectedSheetPanel,
  type SheetLayoutMode,
  type SheetSplitResult,
} from '../engines/generator/characterSheetSplitter';
import { fileToViewImage } from '../engines/generator/imageUtils';
import {
  createSampleCharacterSheetRgba,
  createSampleViews,
} from '../engines/generator/presetModels';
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

const LAYOUT_OPTIONS: Array<{ value: SheetLayoutMode; label: string }> = [
  { value: 'auto', label: 'Auto Detect' },
  { value: 'row-4', label: '4-Panel Row' },
  { value: 'row-3', label: '3-Panel Row' },
  { value: 'row-2', label: '2-Panel Row' },
  { value: 'grid-2x2', label: '2×2 Grid' },
];

const SLOT_ORDER: ViewSlot[] = ['front', 'back', 'left', 'right', 'threeQuarter'];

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

/**
 * Composites the upper face region from an expression panel onto the front body view
 * so users can switch facial expressions detected from a character sheet directly on the 3D rig.
 */
function blendExpressionOntoFront(
  baseFront: ViewImageData,
  exprView: ViewImageData
): ViewImageData {
  const size = baseFront.width;
  const out = new Uint8ClampedArray(baseFront.rgba);
  const headLimitY = Math.floor(size * 0.44);

  for (let y = 0; y < headLimitY; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const ea = exprView.rgba[idx + 3];
      if (ea >= 40) {
        out[idx] = exprView.rgba[idx];
        out[idx + 1] = exprView.rgba[idx + 1];
        out[idx + 2] = exprView.rgba[idx + 2];
        out[idx + 3] = ea;
      }
    }
  }
  const blended: ViewImageData = {
    ...baseFront,
    rgba: out,
    previewUrl: undefined,
  };
  blended.previewUrl = previewDataUrlFromView(blended);
  return blended;
}

export default function GeneratePage({ onSaveModel, onNavigate }: GeneratePageProps) {
  const [manualMode, setManualMode] = useState(false);

  const [name, setName] = useState('Custom Mascot');
  const [mode, setMode] = useState<GeneratorMode>('template');
  const [template, setTemplate] = useState<TemplateKind>('blocky');
  const [autoRemoveBg, setAutoRemoveBg] = useState(true);
  const [sheetLayout, setSheetLayout] = useState<SheetLayoutMode>('auto');
  const [sheetFile, setSheetFile] = useState<File | null>(null);
  const [sheetPreviewUrl, setSheetPreviewUrl] = useState<string | null>(null);
  const [sheetSummary, setSheetSummary] = useState<string | null>(null);
  const [sheetSplit, setSheetSplit] = useState<SheetSplitResult | null>(null);
  const [baseFrontView, setBaseFrontView] = useState<ViewImageData | null>(null);
  const [activeExpression, setActiveExpression] = useState<string>('Default');
  const [autoReason, setAutoReason] = useState<string | null>(null);
  const [views, setViews] = useState<Partial<Record<ViewSlot, ViewImageData>>>({});
  const [stage, setStage] = useState<PipelineStage>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [resultModel, setResultModel] = useState<ModelRecord | null>(null);

  const buildAndSaveFromViews = async (
    nextViews: Partial<Record<ViewSlot, ViewImageData>>,
    cfg: { name: string; mode: GeneratorMode; template: TemplateKind }
  ) => {
    setStage('generating');
    let rawGlb: Uint8Array;
    let animations: string[] = [];
    let hasSkeleton = false;

    if (cfg.mode === 'template') {
      const res = await generateRiggedTemplateGlb(nextViews, {
        name: cfg.name,
        template: cfg.template,
        quadSize: 128,
      });
      rawGlb = res.glbBytes;
      animations = res.animations;
      hasSkeleton = true;
    } else {
      const res = await generateSilhouetteGlb(nextViews, {
        name: cfg.name,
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
      name: cfg.name,
      mode: cfg.mode,
      template: cfg.mode === 'template' ? cfg.template : undefined,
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
  };

  const handleDirectGlbOptimize = async (file: File) => {
    setErrorMsg(null);
    setResultModel(null);
    setSheetSplit(null);
    try {
      setStage('preparing');
      const rawBytes = new Uint8Array(await file.arrayBuffer());
      const info = await inspectGlbBytes(rawBytes);

      setStage('optimizing');
      const { glbBytes, stats } = await optimizeGlbBytes(rawBytes, {
        targetMaxBytes: MAX_MOBILE_GLB_BYTES,
      });

      const cleanName = deriveCharacterName(file.name);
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

      setName(cleanName);
      setAutoReason('Uploaded .GLB auto-compressed below 500 KB');
      await onSaveModel(record);
      setResultModel(record);
      setStage('done');
    } catch (err) {
      setStage('error');
      setErrorMsg(err instanceof Error ? err.message : 'Could not optimize GLB file');
    }
  };

  const normalizeSplitPreviews = (split: SheetSplitResult): Partial<Record<ViewSlot, ViewImageData>> => {
    const preparedViews: Partial<Record<ViewSlot, ViewImageData>> = {};
    for (const panel of split.panels) {
      panel.view.previewUrl = previewDataUrlFromView(panel.view);
    }
    for (const slot of SLOT_ORDER) {
      const v = split.views[slot];
      if (v) {
        preparedViews[slot] = { ...v, previewUrl: previewDataUrlFromView(v) };
      }
    }
    return preparedViews;
  };

  /**
   * 1-drop Auto Pipeline: accepts 1 white-sheet grid, pose photo, multiple view photos, or a .glb file.
   * Slices white gutters at midpoints, runs offline caption OCR, auto-configures rig/style, builds, optimizes < 500 KB, and saves.
   */
  const handleAutoDropFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const glbFile = files.find((f) => f.name.toLowerCase().endsWith('.glb'));
    if (glbFile) {
      await handleDirectGlbOptimize(glbFile);
      return;
    }

    const imageFiles = files.filter(
      (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(f.name)
    );
    if (imageFiles.length === 0) {
      setErrorMsg('Drop PNG, JPG, WebP character images or a .glb model.');
      return;
    }

    setErrorMsg(null);
    setResultModel(null);
    setAutoReason(null);
    setActiveExpression('Default');

    try {
      setStage('preparing');
      let preparedViews: Partial<Record<ViewSlot, ViewImageData>> = {};
      let sourceLabel = '';
      let splitResult: SheetSplitResult | null = null;

      if (imageFiles.length === 1) {
        const file = imageFiles[0];
        setSheetFile(file);
        const previewUrl = URL.createObjectURL(file);
        setSheetPreviewUrl((prev) => {
          if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
          return previewUrl;
        });

        splitResult = await splitCharacterSheetFile(file, {
          layout: 'auto',
          autoRemoveBg: true,
          targetSize: 256,
        });
        preparedViews = normalizeSplitPreviews(splitResult);
        sourceLabel = splitResult.layoutDetected;
        setSheetSplit(splitResult);
        setSheetSummary(
          `Detected ${splitResult.layoutDetected}${
            splitResult.detectedTraits.length > 0
              ? ` · ${splitResult.detectedTraits.join(', ')}`
              : ''
          }`
        );
      } else {
        setSheetFile(null);
        setSheetPreviewUrl(null);
        setSheetSummary(null);
        setSheetSplit(null);

        const remaining: File[] = [];
        for (const file of imageFiles) {
          const guessed = inferSlotFromFilename(file.name);
          if (guessed && !preparedViews[guessed]) {
            preparedViews[guessed] = await fileToViewImage(file, guessed, true, 256);
          } else {
            remaining.push(file);
          }
        }
        for (const file of remaining) {
          const openSlot = SLOT_ORDER.find((s) => !preparedViews[s]);
          if (!openSlot) break;
          preparedViews[openSlot] = await fileToViewImage(file, openSlot, true, 256);
        }
        sourceLabel = `${Object.keys(preparedViews).length} view photos`;
      }

      if (Object.keys(preparedViews).length === 0) {
        throw new Error('Could not detect character foreground in uploaded image.');
      }

      const autoCfg = autoConfigureFromViews(
        preparedViews,
        imageFiles[0].name,
        splitResult
          ? {
              gridRows: splitResult.gridRows,
              gridCols: splitResult.gridCols,
              labels: splitResult.panels.map((p) => p.label),
              expressionCount: splitResult.expressions.length,
            }
          : undefined
      );
      setBaseFrontView(preparedViews.front ?? null);
      setViews(preparedViews);
      setName(autoCfg.name);
      setMode(autoCfg.mode);
      setTemplate(autoCfg.template);
      setAutoRemoveBg(autoCfg.autoRemoveBg);
      setAutoReason(`${sourceLabel} · ${autoCfg.reason}`);

      await buildAndSaveFromViews(preparedViews, autoCfg);
    } catch (err) {
      setStage('error');
      setErrorMsg(err instanceof Error ? err.message : 'Auto-generation failed');
    }
  };

  const handleApplyExpression = async (exprPanel: DetectedSheetPanel | null) => {
    if (!baseFrontView || busy) return;
    setErrorMsg(null);
    try {
      setStage('preparing');
      const nextFront = exprPanel
        ? blendExpressionOntoFront(baseFrontView, exprPanel.view)
        : baseFrontView;
      const nextViews = { ...views, front: nextFront };
      setViews(nextViews);
      setActiveExpression(exprPanel ? exprPanel.label : 'Default');

      await buildAndSaveFromViews(nextViews, {
        name: name.trim() || 'Auto Character',
        mode,
        template,
      });
    } catch (err) {
      setStage('error');
      setErrorMsg(err instanceof Error ? err.message : 'Failed to apply expression');
    }
  };

  const handleAutoSampleCharacter = async () => {
    setErrorMsg(null);
    setResultModel(null);
    setActiveExpression('Default');
    setStage('preparing');
    await new Promise((r) => setTimeout(r, 30));

    try {
      const sampleSheet = createSampleCharacterSheetRgba();
      const split = splitCharacterSheetRgba(
        sampleSheet.rgba,
        sampleSheet.width,
        sampleSheet.height,
        { layout: 'auto', autoRemoveBg: true, targetSize: 256 }
      );
      const nextViews = normalizeSplitPreviews(split);
      setSheetSplit(split);
      setBaseFrontView(nextViews.front ?? null);

      const autoCfg = autoConfigureFromViews(nextViews, 'Red Bot Sample');
      setViews(nextViews);
      setName(autoCfg.name);
      setMode(autoCfg.mode);
      setTemplate(autoCfg.template);
      setAutoRemoveBg(autoCfg.autoRemoveBg);
      setSheetSummary(`Detected ${split.layoutDetected}`);
      setAutoReason(`${split.layoutDetected} · ${autoCfg.reason}`);

      await buildAndSaveFromViews(nextViews, autoCfg);
    } catch (err) {
      setStage('error');
      setErrorMsg(err instanceof Error ? err.message : 'Sample build failed');
    }
  };

  const handleLoadBotDemoSheet = async () => {
    setErrorMsg(null);
    try {
      setStage('preparing');
      const res = await fetch('/assets/aistudio/image_1313938c__1__919d38aa.jpg');
      if (!res.ok) throw new Error('Demo bot sheet asset unavailable');
      const blob = await res.blob();
      const file = new File([blob], 'Red_Bot_Turnaround_Sheet.jpg', {
        type: blob.type || 'image/jpeg',
      });
      await handleAutoDropFiles([file]);
    } catch (err) {
      setStage('error');
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load demo bot sheet');
    }
  };

  // Manual mode handlers
  const handleFileSlot = async (slot: ViewSlot, file: File) => {
    setErrorMsg(null);
    try {
      const processed = await fileToViewImage(file, slot, autoRemoveBg, 256);
      setViews((prev) => ({ ...prev, [slot]: processed }));
      if (slot === 'front') setBaseFrontView(processed);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load image');
    }
  };

  const applySheetResult = (res: SheetSplitResult) => {
    const withPreviews = normalizeSplitPreviews(res);
    setSheetSplit(res);
    setBaseFrontView(withPreviews.front ?? null);
    setActiveExpression('Default');
    setViews(withPreviews);
    const assignedLabels = SLOT_ORDER.filter((s) => Boolean(withPreviews[s]));
    setSheetSummary(
      assignedLabels.length > 0
        ? `Detected ${res.layoutDetected} · Views: ${assignedLabels.join(', ')}${
            res.expressions.length > 0 ? ` · ${res.expressions.length} expressions` : ''
          }`
        : 'Could not detect distinct character panels — try choosing a manual grid layout.'
    );
  };

  const handleSheetUpload = async (file: File, layoutOverride?: SheetLayoutMode) => {
    setErrorMsg(null);
    setSheetFile(file);
    const previewUrl = URL.createObjectURL(file);
    setSheetPreviewUrl((prev) => {
      if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
      return previewUrl;
    });

    try {
      const res = await splitCharacterSheetFile(file, {
        layout: layoutOverride ?? sheetLayout,
        autoRemoveBg,
        targetSize: 256,
      });
      applySheetResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to split character sheet');
    }
  };

  const handleLayoutChange = async (nextLayout: SheetLayoutMode) => {
    setSheetLayout(nextLayout);
    if (sheetFile) {
      await handleSheetUpload(sheetFile, nextLayout);
    } else if (sheetPreviewUrl && !sheetPreviewUrl.startsWith('blob:')) {
      const sampleSheet = createSampleCharacterSheetRgba();
      const res = splitCharacterSheetRgba(sampleSheet.rgba, sampleSheet.width, sampleSheet.height, {
        layout: nextLayout,
        autoRemoveBg: true,
        targetSize: 256,
      });
      applySheetResult(res);
    }
  };

  const handleLoadSampleSheet = () => {
    setErrorMsg(null);
    setSheetFile(null);
    const sampleSheet = createSampleCharacterSheetRgba();

    if (typeof document !== 'undefined') {
      const c = document.createElement('canvas');
      c.width = sampleSheet.width;
      c.height = sampleSheet.height;
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.putImageData(
          new ImageData(
            new Uint8ClampedArray(sampleSheet.rgba),
            sampleSheet.width,
            sampleSheet.height
          ),
          0,
          0
        );
        setSheetPreviewUrl(c.toDataURL('image/png'));
      }
    }

    const res = splitCharacterSheetRgba(sampleSheet.rgba, sampleSheet.width, sampleSheet.height, {
      layout: sheetLayout,
      autoRemoveBg: true,
      targetSize: 256,
    });
    applySheetResult(res);
  };

  const handleReassignSlot = (fromSlot: ViewSlot, toSlot: ViewSlot) => {
    if (fromSlot === toSlot) return;
    setViews((prev) => {
      const next = { ...prev };
      const moving = next[fromSlot];
      const displaced = next[toSlot];
      if (!moving) return prev;
      next[toSlot] = { ...moving, slot: toSlot };
      if (displaced) {
        next[fromSlot] = { ...displaced, slot: fromSlot };
      } else {
        delete next[fromSlot];
      }
      return next;
    });
  };

  const handleLoadSamples = () => {
    setErrorMsg(null);
    setSheetFile(null);
    setSheetPreviewUrl(null);
    setSheetSummary(null);
    setSheetSplit(null);
    const samples = createSampleViews();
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
    setBaseFrontView(withPreviews.front ?? null);
    setViews(withPreviews);
  };

  const handleManualGenerate = async () => {
    if (!views.front && !views.back && !views.left && !views.right) {
      setErrorMsg('Upload a character sheet or at least a Front character image.');
      return;
    }

    setErrorMsg(null);
    setResultModel(null);
    setAutoReason(null);

    try {
      setStage('preparing');
      await new Promise((r) => setTimeout(r, 40));
      await buildAndSaveFromViews(views, {
        name: name.trim() || 'Custom Mascot',
        mode,
        template,
      });
    } catch (err) {
      setStage('error');
      setErrorMsg(err instanceof Error ? err.message : 'Generation failed');
    }
  };

  const steps: Array<{ key: PipelineStage; label: string }> = [
    { key: 'preparing', label: 'Slicing Grid & Reading Labels' },
    { key: 'generating', label: 'Auto-Rigging 3D Mesh' },
    { key: 'optimizing', label: 'Compressing < 500 KB' },
    { key: 'done', label: 'Ready Offline' },
  ];
  const stageIndex = steps.findIndex((s) => s.key === stage);
  const busy = stage === 'preparing' || stage === 'generating' || stage === 'optimizing';

  const slotLabelFor = (slot: ViewSlot): string | null => {
    const found = sheetSplit?.panels.find((p) => p.assignedSlot === slot);
    return found?.label ?? null;
  };

  return (
    <div className="mx-auto max-w-6xl px-6 py-10">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800 pb-6">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-white">
            {manualMode ? 'Manual 3D Studio' : 'Instant 3D Character Builder'}
          </h1>
          <p className="mt-1.5 text-sm text-slate-400">
            {manualMode
              ? 'Configure grid layout, rig body style, background removal, and individual view slots manually.'
              : 'Drop any white character sheet grid, pose photos, or a .glb—white gutters slice cleanly, labels read offline, and your 3D model builds under 500 KB automatically.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {!manualMode ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleLoadBotDemoSheet()}
                className="rounded-lg border border-slate-700 bg-[#121620] px-4 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/70 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                Try 4×5 Bot Sheet
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleAutoSampleCharacter()}
                className="rounded-lg border border-slate-700 bg-[#121620] px-4 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/70 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                Try Sample Character
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={handleLoadSampleSheet}
                className="rounded-lg border border-slate-700 bg-[#121620] px-4 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/70 whitespace-nowrap shrink-0"
              >
                Try Sample Sheet
              </button>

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
            </>
          )}

          <button
            type="button"
            onClick={() => setManualMode((m) => !m)}
            aria-pressed={manualMode}
            className={`inline-flex items-center gap-2 rounded-lg border px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              manualMode
                ? 'border-amber-500 bg-amber-500 text-slate-950 hover:bg-amber-400'
                : 'border-slate-700 bg-[#121620] text-slate-200 hover:border-amber-500/70'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>{manualMode ? 'Manual Mode (On)' : 'Manual Mode'}</span>
          </button>
        </div>
      </div>

      {!manualMode ? (
        /* AUTO MODE: Single-Drop + White-Grid Slicing + OCR Labels + Expressions */
        <div className="mt-8 grid gap-8 lg:grid-cols-5">
          <div className="space-y-6 lg:col-span-3">
            <label
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (e.dataTransfer.files?.length) {
                  void handleAutoDropFiles(e.dataTransfer.files);
                }
              }}
              className="flex min-h-[260px] cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-slate-700 bg-[#121620] p-8 text-center transition-colors hover:border-amber-500/80"
            >
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
                <Upload className="h-6 w-6" />
              </div>
              <h2 className="mt-4 text-lg font-semibold text-white">
                {busy
                  ? 'Slicing grid, reading labels & rigging...'
                  : 'Drop white character sheet, photos, or .GLB'}
              </h2>
              <p className="mt-2 max-w-md text-sm leading-relaxed text-slate-400">
                Automatically detects white gutters between character poses, reads captions below each pose (Front View, Right Profile, Left Profile, Back View, Expressions), and builds your 3D model.
              </p>
              <span className="mt-5 inline-flex items-center rounded-lg bg-amber-500 px-5 py-2.5 text-xs font-semibold text-slate-950 hover:bg-amber-400">
                Choose Files
              </span>
              <input
                type="file"
                multiple
                accept="image/png,image/jpeg,image/webp,.glb"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    void handleAutoDropFiles(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
            </label>

            {Object.keys(views).length > 0 && (
              <div className="space-y-4 rounded-xl border border-slate-800 bg-[#121620] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-white">
                    Extracted Core Views ({Object.keys(views).length})
                  </div>
                  {autoReason && (
                    <div className="text-xs text-emerald-400">{autoReason}</div>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-3 sm:grid-cols-5">
                  {SLOT_ORDER.map((slot) => {
                    const v = views[slot];
                    if (!v) return null;
                    const ocrLabel = slotLabelFor(slot);
                    return (
                      <div
                        key={slot}
                        className="flex flex-col items-center rounded-lg border border-slate-800 bg-[#0b0d12] p-2 text-center"
                      >
                        {v.previewUrl && (
                          <img
                            src={v.previewUrl}
                            alt={slot}
                            className="h-14 w-14 object-contain"
                          />
                        )}
                        <span className="mt-1.5 text-[11px] font-medium capitalize text-slate-200">
                          {slot === 'threeQuarter' ? '3/4' : slot}
                        </span>
                        {ocrLabel && (
                          <span className="mt-0.5 line-clamp-1 text-[10px] text-amber-400/90">
                            {ocrLabel}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Detected Facial Expressions from Sheet Captions */}
                {sheetSplit && sheetSplit.expressions.length > 0 && (
                  <div className="border-t border-slate-800 pt-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-slate-300">
                        Detected Expressions (click to apply onto 3D face)
                      </span>
                      <span className="text-[11px] text-slate-400">
                        Active: <span className="text-amber-400">{activeExpression}</span>
                      </span>
                    </div>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleApplyExpression(null)}
                        className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                          activeExpression === 'Default'
                            ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                            : 'border-slate-700 bg-[#0b0d12] text-slate-300 hover:border-slate-500'
                        }`}
                      >
                        Default
                      </button>
                      {sheetSplit.expressions.map((expr, idx) => (
                        <button
                          key={`${expr.label}-${idx}`}
                          type="button"
                          disabled={busy}
                          onClick={() => void handleApplyExpression(expr)}
                          className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                            activeExpression === expr.label
                              ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                              : 'border-slate-700 bg-[#0b0d12] text-slate-300 hover:border-slate-500'
                          }`}
                        >
                          {expr.view.previewUrl && (
                            <img
                              src={expr.view.previewUrl}
                              alt={expr.label}
                              className="h-5 w-5 rounded object-contain"
                            />
                          )}
                          <span>{expr.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Extra Camera Angles & Detail Crops */}
                {sheetSplit && sheetSplit.extraAngles.length > 0 && (
                  <div className="border-t border-slate-800 pt-3">
                    <div className="text-xs font-medium text-slate-300">
                      Extra Angles &amp; Detail Crops ({sheetSplit.extraAngles.length})
                    </div>
                    <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-6">
                      {sheetSplit.extraAngles.slice(0, 6).map((ang, idx) => (
                        <div
                          key={`${ang.label}-${idx}`}
                          className="flex flex-col items-center rounded-md border border-slate-800 bg-[#0b0d12] p-1.5 text-center"
                        >
                          {ang.view.previewUrl && (
                            <img
                              src={ang.view.previewUrl}
                              alt={ang.label}
                              className="h-10 w-10 object-contain"
                            />
                          )}
                          <span className="mt-1 line-clamp-2 text-[9px] leading-tight text-slate-400">
                            {ang.label}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <aside className="flex flex-col justify-between rounded-xl border border-slate-800 bg-[#121620] p-6 lg:col-span-2">
            <div>
              <h2 className="text-base font-semibold text-white">Auto Pipeline</h2>
              <ol className="mt-4 space-y-2.5 text-xs">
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

            {resultModel ? (
              <div className="mt-5 space-y-4 border-t border-slate-800 pt-5">
                <MiniModelViewer glbBytes={resultModel.glbBytes} />

                <div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-semibold text-white">
                      {resultModel.name}
                    </span>
                    <span className="font-mono text-xs font-semibold text-emerald-400 tabular-nums">
                      {formatBytes(resultModel.optimizedBytes)}
                    </span>
                  </div>
                  <div className="mt-1 text-xs text-slate-400 tabular-nums">
                    {formatBytes(resultModel.rawBytes)} → {formatBytes(resultModel.optimizedBytes)} ·{' '}
                    {resultModel.optimizedTriangles.toLocaleString()} tris
                  </div>
                </div>

                <div className="grid gap-2">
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
                  <button
                    type="button"
                    onClick={() => setManualMode(true)}
                    className="mt-1 text-center text-xs text-slate-400 underline-offset-4 hover:text-amber-400 hover:underline"
                  >
                    Want custom rig or view slots? Switch to Manual Mode
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-6 rounded-lg border border-slate-800/80 bg-[#0b0d12] p-4 text-xs leading-relaxed text-slate-400">
                Drop any white character sheet grid on the left, or click{' '}
                <span className="text-slate-200">Try 4×5 Bot Sheet</span> to test white-gutter splitting + caption recognition live.
              </div>
            )}
          </aside>
        </div>
      ) : (
        /* MANUAL MODE: Full granular control over layout, rig, style, and slots */
        <div className="mt-8 grid gap-8 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const file = e.dataTransfer.files?.[0];
                if (file) void handleSheetUpload(file);
              }}
              className="rounded-xl border border-slate-800 bg-[#121620] p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400">
                    <Grid className="h-4 w-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-white">
                      Single-Image Character Sheet Splitter
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-400">
                      Slices white grid gutters at midpoints, reads labels below poses, or override layout below.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <select
                    value={sheetLayout}
                    onChange={(e) => void handleLayoutChange(e.target.value as SheetLayoutMode)}
                    className="rounded-lg border border-slate-700 bg-[#0b0d12] px-3 py-2 text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
                  >
                    {LAYOUT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>

                  <label className="cursor-pointer rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 whitespace-nowrap shrink-0">
                    Upload Sheet
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void handleSheetUpload(file);
                      }}
                    />
                  </label>
                </div>
              </div>

              {sheetPreviewUrl && (
                <div className="mt-4 flex flex-col gap-3 border-t border-slate-800 pt-4 sm:flex-row sm:items-center">
                  <img
                    src={sheetPreviewUrl}
                    alt="Uploaded character sheet"
                    className="h-20 max-w-[260px] rounded-lg border border-slate-800 bg-[#0b0d12] object-contain"
                  />
                  <div className="text-xs text-slate-300">
                    <div className="font-medium text-emerald-400">{sheetSummary}</div>
                    <div className="mt-1 text-slate-400">
                      Use any slot&apos;s dropdown below to swap Front/Back or Left/Right.
                    </div>
                  </div>
                </div>
              )}
            </div>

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
                const ocrTag = slotLabelFor(slot);
                return (
                  <div
                    key={slot}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const file = e.dataTransfer.files?.[0];
                      if (file) void handleFileSlot(slot, file);
                    }}
                    className="flex min-h-[184px] flex-col justify-between rounded-xl border border-dashed border-slate-700 bg-[#121620] p-4 text-center transition-colors hover:border-amber-500/70"
                  >
                    <label className="flex flex-1 cursor-pointer flex-col items-center justify-center">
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
                          <span className="text-[11px] text-slate-400">
                            {ocrTag ? `Caption: ${ocrTag}` : 'Click to replace'}
                          </span>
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

                    {current && (
                      <div className="mt-2 border-t border-slate-800 pt-2">
                        <select
                          aria-label={`Reassign ${label}`}
                          value={slot}
                          onChange={(e) => handleReassignSlot(slot, e.target.value as ViewSlot)}
                          className="w-full rounded-md border border-slate-700 bg-[#0b0d12] px-2 py-1 text-[11px] text-slate-300 focus:border-amber-500 focus:outline-none"
                        >
                          {VIEW_SLOTS.map((opt) => (
                            <option key={opt.slot} value={opt.slot}>
                              Assign: {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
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
                onClick={() => void handleManualGenerate()}
                disabled={busy}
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
              <div className="mt-6 space-y-4 border-t border-slate-800 pt-5">
                <MiniModelViewer glbBytes={resultModel.glbBytes} />

                <div>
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
                </div>

                <div className="grid gap-2">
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
      )}
    </div>
  );
}
