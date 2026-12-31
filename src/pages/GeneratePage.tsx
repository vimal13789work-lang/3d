import { useState, type MouseEvent } from 'react';
import {
  Check,
  Dna,
  Download,
  Eraser,
  Gamepad2,
  Grid,
  Layers,
  Scissors,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Upload,
  Wand2,
} from 'lucide-react';
import MiniModelViewer from '../components/MiniModelViewer';
import {
  autoConfigureFromViews,
  deriveCharacterName,
  inferSlotFromFilename,
} from '../engines/generator/autoConfig';
import {
  extractMultiCharacterSetsFromSheet,
  splitCharacterSheetFile,
  splitCharacterSheetRgba,
  type DetectedSheetPanel,
  type SheetLayoutMode,
  type SheetSplitResult,
} from '../engines/generator/characterSheetSplitter';
import { fileToViewImage } from '../engines/generator/imageUtils';
import {
  exportGlbToGltfJson,
  exportGlbToObjMtlZip,
  exportGlbToUsdz,
  exportMultiLodZip,
  renderEightAngleSpriteSheetPng,
} from '../engines/generator/meshExporters';
import {
  createSampleCharacterSheetRgba,
  createSampleViews,
} from '../engines/generator/presetModels';
import {
  PROCEDURAL_BLUEPRINTS,
  buildProceduralBlueprint,
  type ProceduralBlueprintId,
} from '../engines/generator/proceduralBlueprints';
import { generateRiggedTemplateGlb } from '../engines/generator/riggedTemplateBuilder';
import {
  magicWandEraseRgba,
  reKeyViewBackground,
} from '../engines/generator/sheetEnhancements';
import { generateSilhouetteGlb } from '../engines/generator/silhouetteCarver';
import {
  inspectGlbBytes,
  optimizeBatchGlb,
  optimizeGlbBytes,
} from '../engines/optimizer/glbOptimizer';
import {
  ALL_ANIMATION_NAMES,
  type AnimationName,
  type BudgetPresetKb,
  type CharacterArchetype,
  type CharacterProportionSliders,
  type EngineSculptOptions,
  type GeneratorMode,
  type MattePreviewTheme,
  type ModelAuditReport,
  type ModelRecord,
  type OptimizationStats,
  type RigDensity,
  type SculptStyle,
  type TemplateKind,
  type ViewImageData,
  type ViewSlot,
} from '../types/model';
import { formatBytes, triggerBinaryDownload, triggerGlbDownload } from '../utils/format';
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
  { slot: 'top', label: 'Top-Down (Optional)' },
];

const LAYOUT_OPTIONS: Array<{ value: SheetLayoutMode; label: string }> = [
  { value: 'auto', label: 'Auto Detect' },
  { value: 'row-4', label: '4-Panel Row' },
  { value: 'row-3', label: '3-Panel Row' },
  { value: 'row-2', label: '2-Panel Row' },
  { value: 'grid-2x2', label: '2×2 Grid' },
];

const BUDGET_OPTIONS: Array<{ value: BudgetPresetKb; label: string }> = [
  { value: 150, label: '150 KB (Ultra)' },
  { value: 500, label: '500 KB (Mobile)' },
  { value: 1536, label: '1.5 MB (HD)' },
];

const SLOT_ORDER: ViewSlot[] = ['front', 'back', 'left', 'right', 'threeQuarter', 'top'];

type PipelineStage = 'idle' | 'preparing' | 'generating' | 'optimizing' | 'done' | 'error';

function matteBackgroundClass(theme: MattePreviewTheme): string {
  if (theme === 'light') return 'bg-slate-100';
  if (theme === 'checker') {
    return 'bg-[radial-gradient(#475569_1px,transparent_1px)] [background-size:10px_10px] bg-slate-800';
  }
  return 'bg-[#0b0d12]';
}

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
  const [sculptStyle, setSculptStyle] = useState<SculptStyle>('contour');
  const [archetype, setArchetype] = useState<CharacterArchetype>('humanoid');
  const [rigDensity, setRigDensity] = useState<RigDensity>('11-bone');
  const [proportions, setProportions] = useState<CharacterProportionSliders>({
    headScale: 1,
    torsoWidth: 1,
    limbLength: 1,
  });
  const [partOverrides, setPartOverrides] = useState<Record<string, { scale: number; enabled: boolean }>>({
    head: { scale: 1.0, enabled: true },
    torso: { scale: 1.0, enabled: true },
    arms: { scale: 1.0, enabled: true },
    legs: { scale: 1.0, enabled: true },
    base: { scale: 1.0, enabled: true },
    extras: { scale: 1.0, enabled: true },
  });
  const [hueShiftDeg, setHueShiftDeg] = useState(0);
  const [enablePbrMaps, setEnablePbrMaps] = useState(true);
  const [smoothIterations, setSmoothIterations] = useState(2);
  const [budgetKb, setBudgetKb] = useState<BudgetPresetKb>(500);

  const [autoRemoveBg, setAutoRemoveBg] = useState(true);
  const [stripShadows, setStripShadows] = useState(true);
  const [autoDeskew, setAutoDeskew] = useState(true);
  const [bgTolerance, setBgTolerance] = useState(38);
  const [matteTheme, setMatteTheme] = useState<MattePreviewTheme>('dark');
  const [eraserSlot, setEraserSlot] = useState<ViewSlot | null>(null);

  const [sheetLayout, setSheetLayout] = useState<SheetLayoutMode>('auto');
  const [rowCutInput, setRowCutInput] = useState('');
  const [colCutInput, setColCutInput] = useState('');
  const [sheetFile, setSheetFile] = useState<File | null>(null);
  const [sheetPreviewUrl, setSheetPreviewUrl] = useState<string | null>(null);
  const [sheetSummary, setSheetSummary] = useState<string | null>(null);
  const [sheetSplit, setSheetSplit] = useState<SheetSplitResult | null>(null);
  const [baseFrontView, setBaseFrontView] = useState<ViewImageData | null>(null);
  const [activeExpression, setActiveExpression] = useState<string>('Default');
  const [autoReason, setAutoReason] = useState<string | null>(null);
  const [batchNotice, setBatchNotice] = useState<string | null>(null);
  const [views, setViews] = useState<Partial<Record<ViewSlot, ViewImageData>>>({});
  const [stage, setStage] = useState<PipelineStage>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [resultModel, setResultModel] = useState<ModelRecord | null>(null);
  const [lastOptStats, setLastOptStats] = useState<OptimizationStats | null>(null);
  const [exportBusy, setExportBusy] = useState<string | null>(null);
  const [showMoreExports, setShowMoreExports] = useState(false);
  const [showEngineTuning, setShowEngineTuning] = useState(false);
  const [copiedHex, setCopiedHex] = useState<string | null>(null);
  const [blueprintSeed, setBlueprintSeed] = useState(1);
  const [selectedClips, setSelectedClips] = useState<AnimationName[]>(ALL_ANIMATION_NAMES);
  const [sculptOptions, setSculptOptions] = useState<EngineSculptOptions>({
    voxelResolution: 28,
    taubinSmoothing: true,
    holeFill: true,
    ellipticity: 0.45,
    depthEmboss: 0.25,
    enforceSymmetry: false,
    flatFootSole: true,
    trenchCarving: true,
    autoWhiteBalance: false,
    defringeBorders: true,
    removeEnclosedHoles: true,
    sharpenAmount: 0.15,
    bakeOutlineInk: false,
    bakeAmbientOcclusion: true,
    packOrmTexture: true,
    doubleSided: false,
    smoothSkinWeights: true,
    squashStretch: true,
    enableMorphTargets: false,
    partSegmentation: true,
    variantSeed: 1,
  });

  const buildAndSaveFromViews = async (
    nextViews: Partial<Record<ViewSlot, ViewImageData>>,
    cfg: {
      name: string;
      mode: GeneratorMode;
      template: TemplateKind;
      sculptStyle?: SculptStyle;
      archetype?: CharacterArchetype;
      rigDensity?: RigDensity;
      budgetKb?: BudgetPresetKb;
      enablePbrMaps?: boolean;
      hueShiftDeg?: number;
      proportions?: CharacterProportionSliders;
      smoothIterations?: number;
      clips?: AnimationName[];
      sculptOptions?: EngineSculptOptions;
    }
  ): Promise<ModelRecord> => {
    setStage('generating');
    let rawGlb: Uint8Array;
    let animations: string[] = [];
    let hasSkeleton = false;
    let palette: string[] | undefined;
    let audit: ModelAuditReport | undefined;
    let detectedParts: ModelRecord['detectedParts'];

    if (cfg.mode === 'template') {
      const finalSculptOptions = {
        ...(cfg.sculptOptions ?? sculptOptions),
        partOverrides,
      };
      const res = await generateRiggedTemplateGlb(nextViews, {
        name: cfg.name,
        template: cfg.template,
        sculptStyle: cfg.sculptStyle ?? sculptStyle,
        archetype: cfg.archetype ?? archetype,
        rigDensity: cfg.rigDensity ?? rigDensity,
        quadSize: 128,
        enablePbrMaps: cfg.enablePbrMaps ?? enablePbrMaps,
        hueShiftDeg: cfg.hueShiftDeg ?? hueShiftDeg,
        proportions: cfg.proportions ?? proportions,
        clips: cfg.clips ?? selectedClips,
        sculptOptions: finalSculptOptions,
      });
      rawGlb = res.glbBytes;
      animations = res.animations;
      palette = res.palette;
      audit = res.audit;
      detectedParts = res.detectedParts;
      hasSkeleton = true;
    } else {
      const res = await generateSilhouetteGlb(nextViews, {
        name: cfg.name,
        resolution: 26,
        atlasQuadSize: 128,
        smoothIterations: cfg.smoothIterations ?? smoothIterations,
        enableNormalMap: cfg.enablePbrMaps ?? enablePbrMaps,
        sculptOptions: { ...(cfg.sculptOptions ?? sculptOptions), partOverrides },
      });
      rawGlb = res.glbBytes;
    }

    setStage('optimizing');
    const targetKb = cfg.budgetKb ?? budgetKb;
    const { glbBytes, stats } = await optimizeGlbBytes(rawGlb, {
      budgetKb: targetKb,
    });

    const record: ModelRecord = {
      id: `model-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      name: cfg.name,
      mode: cfg.mode,
      template: cfg.mode === 'template' ? cfg.template : undefined,
      sculptStyle: cfg.mode === 'template' ? (cfg.sculptStyle ?? sculptStyle) : undefined,
      archetype: cfg.mode === 'template' ? (cfg.archetype ?? archetype) : undefined,
      rigDensity: cfg.mode === 'template' ? (cfg.rigDensity ?? rigDensity) : undefined,
      isPixelArt: sheetSplit?.isPixelArt,
      createdAt: Date.now(),
      rawBytes: stats.rawBytes,
      optimizedBytes: stats.optimizedBytes,
      rawTriangles: stats.rawTriangles,
      optimizedTriangles: stats.optimizedTriangles,
      hasSkeleton,
      animations,
      palette,
      audit: audit ? { ...audit, budgetPass: stats.underLimit } : undefined,
      detectedParts,
      tags: [
        cfg.archetype ?? archetype,
        cfg.sculptStyle ?? sculptStyle,
        cfg.mode === 'template' ? (cfg.rigDensity ?? rigDensity) : 'silhouette',
      ],
      glbBytes,
      rawGlbBytes: rawGlb,
    };

    await onSaveModel(record);
    setResultModel(record);
    setLastOptStats(stats);
    setStage('done');
    return record;
  };

  const handleDirectGlbOptimize = async (files: File[]) => {
    setErrorMsg(null);
    setResultModel(null);
    setLastOptStats(null);
    setSheetSplit(null);
    setBatchNotice(null);
    try {
      setStage('optimizing');
      if (files.length === 1) {
        const file = files[0];
        const rawBytes = new Uint8Array(await file.arrayBuffer());
        const info = await inspectGlbBytes(rawBytes);
        const { glbBytes, stats } = await optimizeGlbBytes(rawBytes, { budgetKb });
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
          rawGlbBytes: rawBytes,
        };
        setName(cleanName);
        setAutoReason(`Uploaded .GLB compressed under ${budgetKb} KB budget`);
        await onSaveModel(record);
        setResultModel(record);
        setLastOptStats(stats);
        setStage('done');
      } else {
        // #41 Batch Multi-GLB Optimizer
        const items = await Promise.all(
          files.map(async (f) => ({
            name: deriveCharacterName(f.name),
            bytes: new Uint8Array(await f.arrayBuffer()),
          }))
        );
        const batchResults = await optimizeBatchGlb(items, budgetKb);
        let lastSaved: ModelRecord | null = null;
        for (const item of batchResults) {
          const rec: ModelRecord = {
            id: `glb-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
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
          };
          await onSaveModel(rec);
          lastSaved = rec;
        }
        if (lastSaved) {
          setResultModel(lastSaved);
          setLastOptStats(batchResults[batchResults.length - 1].stats);
          setAutoReason(`Batch optimized ${batchResults.length} .GLB files under ${budgetKb} KB`);
        }
        setStage('done');
      }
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
    if (split.rowCutsFrac.length > 0) {
      setRowCutInput(split.rowCutsFrac.map((v) => Math.round(v * 100)).join(', '));
    }
    if (split.colCutsFrac.length > 0) {
      setColCutInput(split.colCutsFrac.map((v) => Math.round(v * 100)).join(', '));
    }
    return preparedViews;
  };

  const handleAutoDropFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const glbFiles = files.filter((f) => f.name.toLowerCase().endsWith('.glb'));
    if (glbFiles.length > 0) {
      await handleDirectGlbOptimize(glbFiles);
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
    setLastOptStats(null);
    setAutoReason(null);
    setBatchNotice(null);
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
          stripShadows: true,
          autoDeskew: true,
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
      setSculptStyle(autoCfg.sculptStyle);
      setAutoRemoveBg(autoCfg.autoRemoveBg);
      setAutoReason(`${sourceLabel} · ${autoCfg.reason}`);

      await buildAndSaveFromViews(preparedViews, autoCfg);
    } catch (err) {
      setStage('error');
      setErrorMsg(err instanceof Error ? err.message : 'Auto-generation failed');
    }
  };

  const handleBuildAllSheetCharacters = async () => {
    if (!sheetSplit || busy) return;
    const sets = extractMultiCharacterSetsFromSheet(sheetSplit);
    if (sets.length < 2) return;
    setErrorMsg(null);
    setBatchNotice(null);
    try {
      let last: ModelRecord | null = null;
      for (const set of sets) {
        const cfg = autoConfigureFromViews(set.views, `${name}_${set.title}`);
        last = await buildAndSaveFromViews(set.views, cfg);
      }
      if (last) setResultModel(last);
      setBatchNotice(`Built & saved ${sets.length} separate 3D characters to your library.`);
    } catch (err) {
      setStage('error');
      setErrorMsg(err instanceof Error ? err.message : 'Batch character extraction failed');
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
        sculptStyle,
      });
    } catch (err) {
      setStage('error');
      setErrorMsg(err instanceof Error ? err.message : 'Failed to apply expression');
    }
  };

  const handleAutoSampleCharacter = async () => {
    setErrorMsg(null);
    setResultModel(null);
    setLastOptStats(null);
    setBatchNotice(null);
    setActiveExpression('Default');
    setStage('preparing');
    await new Promise((r) => setTimeout(r, 30));

    try {
      const sampleSheet = createSampleCharacterSheetRgba();
      const split = splitCharacterSheetRgba(
        sampleSheet.rgba,
        sampleSheet.width,
        sampleSheet.height,
        { layout: 'auto', autoRemoveBg: true, stripShadows: true, targetSize: 256 }
      );
      const nextViews = normalizeSplitPreviews(split);
      setSheetSplit(split);
      setBaseFrontView(nextViews.front ?? null);

      const autoCfg = autoConfigureFromViews(nextViews, 'Red Bot Sample');
      setViews(nextViews);
      setName(autoCfg.name);
      setMode(autoCfg.mode);
      setTemplate(autoCfg.template);
      setSculptStyle(autoCfg.sculptStyle);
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

  const parseCutPercentList = (txt: string): number[] | undefined => {
    const nums = txt
      .split(/[,\s]+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 1 && n < 99)
      .map((n) => n / 100);
    return nums.length > 0 ? nums : undefined;
  };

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

  const handleSheetUpload = async (
    file: File,
    layoutOverride?: SheetLayoutMode,
    useManualCuts = false
  ) => {
    setErrorMsg(null);
    setSheetFile(file);
    const previewUrl = URL.createObjectURL(file);
    setSheetPreviewUrl((prev) => {
      if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
      return previewUrl;
    });

    try {
      const manualCutLines = useManualCuts
        ? {
            rowCutsFrac: parseCutPercentList(rowCutInput),
            colCutsFrac: parseCutPercentList(colCutInput),
          }
        : undefined;
      const res = await splitCharacterSheetFile(file, {
        layout: layoutOverride ?? sheetLayout,
        autoRemoveBg,
        stripShadows,
        autoDeskew,
        targetSize: 256,
        manualCutLines,
      });
      applySheetResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to split character sheet');
    }
  };

  const handleResliceManualGrid = async () => {
    if (sheetFile) {
      await handleSheetUpload(sheetFile, sheetLayout, true);
    } else if (sheetPreviewUrl && !sheetPreviewUrl.startsWith('blob:')) {
      const sampleSheet = createSampleCharacterSheetRgba();
      const res = splitCharacterSheetRgba(
        sampleSheet.rgba,
        sampleSheet.width,
        sampleSheet.height,
        {
          layout: sheetLayout,
          autoRemoveBg,
          stripShadows,
          autoDeskew,
          targetSize: 256,
          manualCutLines: {
            rowCutsFrac: parseCutPercentList(rowCutInput),
            colCutsFrac: parseCutPercentList(colCutInput),
          },
        }
      );
      applySheetResult(res);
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
        autoRemoveBg,
        stripShadows,
        autoDeskew,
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
      autoRemoveBg,
      stripShadows,
      autoDeskew,
      targetSize: 256,
    });
    applySheetResult(res);
  };

  const handleMagicWandClick = (slot: ViewSlot, e: MouseEvent<HTMLImageElement>) => {
    if (eraserSlot !== slot) return;
    e.preventDefault();
    e.stopPropagation();
    const current = views[slot];
    if (!current) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
    const px = Math.floor(nx * current.width);
    const py = Math.floor(ny * current.height);

    const erased = magicWandEraseRgba(
      current.rgba,
      current.width,
      current.height,
      px,
      py,
      bgTolerance
    );
    const updated: ViewImageData = { ...current, rgba: erased, previewUrl: undefined };
    updated.previewUrl = previewDataUrlFromView(updated);
    setViews((prev) => ({ ...prev, [slot]: updated }));
    if (slot === 'front') setBaseFrontView(updated);
  };

  const handleReKeyAllViews = () => {
    setViews((prev) => {
      const next: Partial<Record<ViewSlot, ViewImageData>> = {};
      for (const slot of SLOT_ORDER) {
        const v = prev[slot];
        if (!v) continue;
        const rekeyed = reKeyViewBackground(v, bgTolerance);
        rekeyed.previewUrl = previewDataUrlFromView(rekeyed);
        next[slot] = rekeyed;
      }
      if (next.front) setBaseFrontView(next.front);
      return next;
    });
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

  const handleLoadProceduralBlueprint = async (
    id: ProceduralBlueprintId,
    autoBuild: boolean
  ) => {
    setErrorMsg(null);
    setResultModel(null);
    setLastOptStats(null);
    setSheetSplit(null);
    setSheetPreviewUrl(null);
    setSheetSummary(null);
    setBatchNotice(null);
    setActiveExpression('Default');

    const bp = buildProceduralBlueprint(id, blueprintSeed);
    const withPreviews: Partial<Record<ViewSlot, ViewImageData>> = {};
    for (const key of Object.keys(bp.views) as ViewSlot[]) {
      const v = bp.views[key];
      if (v) {
        withPreviews[key] = { ...v, previewUrl: previewDataUrlFromView(v) };
      }
    }

    setViews(withPreviews);
    setBaseFrontView(withPreviews.front ?? null);
    setName(bp.name);
    setMode('template');
    setSculptStyle('contour');
    setTemplate(bp.meta.template);
    setArchetype(bp.meta.archetype);
    setRigDensity(bp.meta.rigDensity);
    setAutoReason(`Procedural Blueprint (${bp.meta.label}) · ${bp.meta.rigDensity} ${bp.meta.archetype}`);

    if (autoBuild) {
      try {
        setStage('preparing');
        await new Promise((r) => setTimeout(r, 30));
        await buildAndSaveFromViews(withPreviews, {
          name: bp.name,
          mode: 'template',
          template: bp.meta.template,
          sculptStyle: 'contour',
          archetype: bp.meta.archetype,
          rigDensity: bp.meta.rigDensity,
          budgetKb,
          enablePbrMaps,
          hueShiftDeg,
          proportions,
        });
      } catch (err) {
        setStage('error');
        setErrorMsg(err instanceof Error ? err.message : 'Procedural blueprint build failed');
      }
    }
  };

  const handleManualGenerate = async () => {
    if (!views.front && !views.back && !views.left && !views.right) {
      setErrorMsg('Upload a character sheet or at least a Front character image.');
      return;
    }

    setErrorMsg(null);
    setResultModel(null);
    setLastOptStats(null);
    setAutoReason(null);

    try {
      setStage('preparing');
      await new Promise((r) => setTimeout(r, 40));
      await buildAndSaveFromViews(views, {
        name: name.trim() || 'Custom Mascot',
        mode,
        template,
        sculptStyle,
        archetype,
        rigDensity,
        budgetKb,
        enablePbrMaps,
        hueShiftDeg,
        proportions,
        smoothIterations,
        clips: selectedClips,
        sculptOptions,
      });
    } catch (err) {
      setStage('error');
      setErrorMsg(err instanceof Error ? err.message : 'Generation failed');
    }
  };

  const handleSecondaryExport = async (kind: 'lod' | 'obj' | 'usdz' | 'sprites' | 'gltf') => {
    if (!resultModel || exportBusy) return;
    setExportBusy(kind);
    setErrorMsg(null);
    try {
      const safe = resultModel.name.replace(/[^a-zA-Z0-9_-]/g, '_') || 'character';
      const src = resultModel.rawGlbBytes ?? resultModel.glbBytes;
      if (kind === 'lod') {
        const zip = await exportMultiLodZip(resultModel.name, src);
        triggerBinaryDownload(zip, `${safe}_multi_lod.zip`, 'application/zip');
      } else if (kind === 'obj') {
        const zip = await exportGlbToObjMtlZip(resultModel.name, resultModel.glbBytes);
        triggerBinaryDownload(zip, `${safe}_obj_mtl.zip`, 'application/zip');
      } else if (kind === 'usdz') {
        const usdz = await exportGlbToUsdz(resultModel.name, resultModel.glbBytes);
        triggerBinaryDownload(usdz, `${safe}.usdz`, 'model/vnd.usdz+zip');
      } else if (kind === 'gltf') {
        const gltfJson = await exportGlbToGltfJson(resultModel.glbBytes);
        triggerBinaryDownload(
          new TextEncoder().encode(gltfJson),
          `${safe}.gltf`,
          'model/gltf+json'
        );
      } else if (kind === 'sprites') {
        const png = await renderEightAngleSpriteSheetPng(resultModel.glbBytes, 128);
        triggerBinaryDownload(png, `${safe}_8angle_sprites.png`, 'image/png');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setExportBusy(null);
    }
  };

  const steps: Array<{ key: PipelineStage; label: string }> = [
    { key: 'preparing', label: 'Slicing Grid & Reading Labels' },
    { key: 'generating', label: 'Auto-Rigging 3D Mesh' },
    { key: 'optimizing', label: `Compressing < ${budgetKb === 1536 ? '1.5 MB' : `${budgetKb} KB`}` },
    { key: 'done', label: 'Ready Offline' },
  ];
  const stageIndex = steps.findIndex((s) => s.key === stage);
  const busy = stage === 'preparing' || stage === 'generating' || stage === 'optimizing';
  const multiSets = sheetSplit ? extractMultiCharacterSetsFromSheet(sheetSplit) : [];

  const slotLabelFor = (slot: ViewSlot): string | null => {
    const found = sheetSplit?.panels.find((p) => p.assignedSlot === slot);
    return found?.label ?? null;
  };

  const copyPaletteHex = (hex: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(hex);
    }
    setCopiedHex(hex);
    window.setTimeout(() => setCopiedHex((c) => (c === hex ? null : c)), 1400);
  };

  const renderResultDiagnostics = () => {
    if (!resultModel) return null;
    const { palette, audit } = resultModel;
    const detectedParts = resultModel.detectedParts ?? audit?.detectedParts;
    if (!palette?.length && !audit && !detectedParts?.length) return null;
    const coreCount = detectedParts ? detectedParts.filter((p) => !p.isExtra).length : 0;
    const extraCount = detectedParts ? detectedParts.filter((p) => p.isExtra).length : 0;
    return (
      <div className="space-y-2.5 rounded-lg border border-slate-800 bg-[#0b0d12] p-3 text-[11px]">
        {palette && palette.length > 0 && (
          <div>
            <div className="mb-1.5 flex items-center justify-between text-slate-400">
              <span>Extracted Swatches</span>
              {copiedHex && <span className="text-emerald-400">Copied {copiedHex}</span>}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {palette.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => copyPaletteHex(hex)}
                  title={`Copy ${hex}`}
                  className="inline-flex items-center gap-1.5 rounded border border-slate-800 bg-[#121620] px-2 py-0.5 font-mono text-[10px] text-slate-300 hover:border-amber-500/60"
                >
                  <span
                    className="h-2.5 w-2.5 rounded-full border border-white/20"
                    style={{ backgroundColor: hex }}
                  />
                  <span>{hex}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {detectedParts && detectedParts.length > 0 && (
          <div className="border-t border-slate-800/80 pt-2">
            <div className="mb-1 flex items-center justify-between text-[10px] text-slate-400">
              <span className="font-medium text-slate-300">Detected Parts &amp; Extras</span>
              <span className="tabular-nums">
                {coreCount} body · {extraCount} extra
              </span>
            </div>
            <div className="divide-y divide-slate-800/60 text-[10px]">
              {detectedParts.map((part) => (
                <div
                  key={part.id}
                  className="flex items-center justify-between gap-2 py-1"
                >
                  <span className="truncate text-slate-200">
                    {part.label}
                    {part.isExtra && (
                      <span className="ml-1.5 text-amber-400">· Extra</span>
                    )}
                  </span>
                  <span className="shrink-0 font-mono text-slate-400 tabular-nums">
                    {part.boneName} · {Math.round(part.widthFrac * 100)}×{Math.round(part.heightFrac * 100)}% · {part.aspectRatio.toFixed(2)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
        {audit && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-slate-800/80 pt-2 text-[10px] text-slate-400 tabular-nums">
            <span className="inline-flex items-center gap-1 text-emerald-400">
              <ShieldCheck className="h-3 w-3" />
              {audit.watertightScore}% solid
            </span>
            <span>{audit.boneCount} bones</span>
            <span>{audit.weightCoveragePct}% weighted</span>
            {audit.hasSockets && <span className="text-amber-300">Sockets Ready</span>}
          </div>
        )}
      </div>
    );
  };

  const renderExportActions = () => {
    if (!resultModel) return null;
    return (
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
          onClick={() => setShowMoreExports((v) => !v)}
          className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-800 bg-[#0b0d12] px-3 py-1.5 text-[11px] font-medium text-slate-300 hover:border-slate-600"
        >
          <Layers className="h-3 w-3" />
          <span>{showMoreExports ? 'Hide Pro Exports' : 'GLTF, USDZ, OBJ, LOD ZIP & Sprites'}</span>
        </button>

        {showMoreExports && (
          <div className="grid grid-cols-2 gap-1.5 pt-0.5">
            <button
              type="button"
              disabled={exportBusy !== null}
              onClick={() => void handleSecondaryExport('gltf')}
              className="rounded-md border border-slate-700 bg-[#0b0d12] px-2.5 py-1.5 text-[11px] text-slate-200 hover:border-amber-500/70 disabled:opacity-50"
            >
              {exportBusy === 'gltf' ? 'Writing…' : 'Std .GLTF JSON'}
            </button>
            <button
              type="button"
              disabled={exportBusy !== null}
              onClick={() => void handleSecondaryExport('lod')}
              className="rounded-md border border-slate-700 bg-[#0b0d12] px-2.5 py-1.5 text-[11px] text-slate-200 hover:border-amber-500/70 disabled:opacity-50"
            >
              {exportBusy === 'lod' ? 'Packing…' : 'Multi-LOD ZIP'}
            </button>
            <button
              type="button"
              disabled={exportBusy !== null}
              onClick={() => void handleSecondaryExport('obj')}
              className="rounded-md border border-slate-700 bg-[#0b0d12] px-2.5 py-1.5 text-[11px] text-slate-200 hover:border-amber-500/70 disabled:opacity-50"
            >
              {exportBusy === 'obj' ? 'Exporting…' : 'OBJ + MTL ZIP'}
            </button>
            <button
              type="button"
              disabled={exportBusy !== null}
              onClick={() => void handleSecondaryExport('usdz')}
              className="rounded-md border border-slate-700 bg-[#0b0d12] px-2.5 py-1.5 text-[11px] text-slate-200 hover:border-amber-500/70 disabled:opacity-50"
            >
              {exportBusy === 'usdz' ? 'Packing…' : 'Apple .USDZ'}
            </button>
            <button
              type="button"
              disabled={exportBusy !== null}
              onClick={() => void handleSecondaryExport('sprites')}
              className="col-span-2 rounded-md border border-slate-700 bg-[#0b0d12] px-2.5 py-1.5 text-[11px] text-slate-200 hover:border-amber-500/70 disabled:opacity-50"
            >
              {exportBusy === 'sprites' ? 'Rendering…' : '8-Angle Sprite Sheet (.PNG)'}
            </button>
          </div>
        )}
      </div>
    );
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
              ? 'Fine-tune cut lines, magic-wand cleanup, rig archetype, proportions, armor hue, PBR maps, and size budget.'
              : 'Drop any white character sheet grid, pose photos, or .glb files—white gutters slice cleanly, labels read offline, and your rigged 3D model builds automatically.'}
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
                Optimize .GLB(s)
                <input
                  type="file"
                  multiple
                  accept=".glb"
                  className="hidden"
                  onChange={(e) => {
                    const list = e.target.files;
                    if (list?.length) void handleDirectGlbOptimize(Array.from(list));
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
                  : 'Drop white character sheet, photos, or .GLB(s)'}
              </h2>
              <p className="mt-2 max-w-md text-sm leading-relaxed text-slate-400">
                Auto-deskews tilted scans, strips floor shadows, slices white gutters cleanly, reads multilingual pose labels offline, synthesizes missing angles, and compresses under 500 KB.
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

            {/* Offline Procedural Blueprints Quick-Forge */}
            <div className="rounded-xl border border-slate-800 bg-[#121620] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-white">
                  <Dna className="h-4 w-4 text-amber-400" />
                  <span>Instant Procedural Blueprints (100% Offline)</span>
                </div>
                <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
                  <span>Seed</span>
                  <input
                    type="number"
                    min={1}
                    max={999}
                    value={blueprintSeed}
                    onChange={(e) => setBlueprintSeed(Math.max(1, Number(e.target.value) || 1))}
                    className="w-14 rounded border border-slate-700 bg-[#0b0d12] px-2 py-0.5 text-center font-mono text-xs text-white"
                  />
                </label>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
                {PROCEDURAL_BLUEPRINTS.map((bp) => (
                  <button
                    key={bp.id}
                    type="button"
                    disabled={busy}
                    onClick={() => void handleLoadProceduralBlueprint(bp.id, true)}
                    className="flex flex-col items-start rounded-lg border border-slate-800 bg-[#0b0d12] p-2.5 text-left transition-colors hover:border-amber-500/70 disabled:opacity-50"
                  >
                    <div className="flex w-full items-center justify-between">
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: bp.accentHex }}
                      />
                      <span className="text-[10px] text-slate-500">{bp.rigDensity}</span>
                    </div>
                    <span className="mt-1.5 text-xs font-semibold text-slate-100">{bp.label}</span>
                    <span className="mt-0.5 line-clamp-2 text-[10px] text-slate-500">
                      {bp.tagline}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {multiSets.length >= 2 && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs">
                <div className="text-amber-200">
                  Multi-character sheet detected ({multiSets.length} rows)
                  {batchNotice ? ` · ${batchNotice}` : ''}
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleBuildAllSheetCharacters()}
                  className="rounded-lg bg-amber-500 px-3.5 py-1.5 font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                >
                  Build All {multiSets.length} Characters
                </button>
              </div>
            )}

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

                <div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
                  {SLOT_ORDER.map((slot) => {
                    const v = views[slot];
                    if (!v) return null;
                    const ocrLabel = slotLabelFor(slot);
                    const wasSynthesized = sheetSplit?.synthesizedSlots.includes(slot);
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
                          {slot === 'threeQuarter' ? '3/4' : slot === 'top' ? 'Top' : slot}
                        </span>
                        {(ocrLabel || wasSynthesized) && (
                          <span className="mt-0.5 line-clamp-1 text-[10px] text-amber-400/90">
                            {wasSynthesized ? 'Auto-Mirrored' : ocrLabel}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>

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
                <MiniModelViewer
                  glbBytes={resultModel.glbBytes}
                  rawGlbBytes={resultModel.rawGlbBytes}
                />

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
                  {lastOptStats?.textureBytes !== undefined && (
                    <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                      Tex {formatBytes(lastOptStats.textureBytes)} · Geo{' '}
                      {formatBytes(lastOptStats.geometryBytes ?? 0)}
                      {lastOptStats.animationBytes
                        ? ` · Anim ${formatBytes(lastOptStats.animationBytes)}`
                        : ''}
                    </div>
                  )}
                </div>

                {renderResultDiagnostics()}

                {renderExportActions()}

                <button
                  type="button"
                  onClick={() => setManualMode(true)}
                  className="w-full text-center text-xs text-slate-400 underline-offset-4 hover:text-amber-400 hover:underline"
                >
                  Want custom rig, hue, or cut lines? Switch to Manual Mode
                </button>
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
        /* MANUAL MODE: Full granular control over layout, cut-lines, wand eraser, rig, archetype, proportions, hue, PBR, budget */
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
                      Slices white grid gutters, deskews tilted scans, strips shadows, or adjust cut lines below.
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
                <div className="mt-4 space-y-3 border-t border-slate-800 pt-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                    <img
                      src={sheetPreviewUrl}
                      alt="Uploaded character sheet"
                      className="h-20 max-w-[260px] rounded-lg border border-slate-800 bg-[#0b0d12] object-contain"
                    />
                    <div className="text-xs text-slate-300">
                      <div className="font-medium text-emerald-400">{sheetSummary}</div>
                      <div className="mt-1 text-slate-400">
                        Use Cut-Line % overrides below if any border split needs nudging.
                      </div>
                    </div>
                  </div>

                  {/* #9 Manual Grid Cut-Line Override Controls */}
                  <div className="grid gap-3 rounded-lg border border-slate-800 bg-[#0b0d12] p-3 sm:grid-cols-3">
                    <div>
                      <label className="block text-[11px] text-slate-400">
                        Row Split % (comma separated)
                      </label>
                      <input
                        type="text"
                        value={rowCutInput}
                        onChange={(e) => setRowCutInput(e.target.value)}
                        placeholder="e.g. 25, 50, 75"
                        className="mt-1 w-full rounded border border-slate-700 bg-[#121620] px-2 py-1 text-xs text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-400">
                        Col Split % (comma separated)
                      </label>
                      <input
                        type="text"
                        value={colCutInput}
                        onChange={(e) => setColCutInput(e.target.value)}
                        placeholder="e.g. 20, 40, 60, 80"
                        className="mt-1 w-full rounded border border-slate-700 bg-[#121620] px-2 py-1 text-xs text-white"
                      />
                    </div>
                    <div className="flex items-end">
                      <button
                        type="button"
                        onClick={() => void handleResliceManualGrid()}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded border border-amber-500/60 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/25"
                      >
                        <Scissors className="h-3.5 w-3.5" />
                        <span>Re-Slice Grid</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Rig, Sculpt, Proportions, Palette, PBR & Optimization Budget */}
            <div className="space-y-4 rounded-xl border border-slate-800 bg-[#121620] p-5">
              <div className="grid gap-4 sm:grid-cols-2">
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

                {mode === 'template' ? (
                  <>
                    <div>
                      <label className="block text-xs font-medium text-slate-400">
                        Mesh Sculpt Style
                      </label>
                      <div className="mt-1.5 flex gap-2">
                        <button
                          type="button"
                          onClick={() => setSculptStyle('contour')}
                          className={`flex-1 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${
                            sculptStyle === 'contour'
                              ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                              : 'border-slate-700 bg-[#0b0d12] text-slate-300 hover:border-slate-500'
                          }`}
                        >
                          Contour (Exact Match)
                        </button>
                        <button
                          type="button"
                          onClick={() => setSculptStyle('toy')}
                          className={`flex-1 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${
                            sculptStyle === 'toy'
                              ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                              : 'border-slate-700 bg-[#0b0d12] text-slate-300 hover:border-slate-500'
                          }`}
                        >
                          Toy Makeover
                        </button>
                      </div>
                    </div>

                    {sculptStyle === 'toy' && (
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

                    <div>
                      <label className="block text-xs font-medium text-slate-400">
                        Skeleton Archetype &amp; Rig (#21 / #15)
                      </label>
                      <div className="mt-1.5 flex gap-2">
                        {(['humanoid', 'pet', 'drone'] as CharacterArchetype[]).map((a) => (
                          <button
                            key={a}
                            type="button"
                            onClick={() => setArchetype(a)}
                            className={`flex-1 rounded-lg border px-2 py-2 text-xs font-medium capitalize transition-colors ${
                              archetype === a
                                ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                                : 'border-slate-700 bg-[#0b0d12] text-slate-300 hover:border-slate-500'
                            }`}
                          >
                            {a}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() =>
                            setRigDensity((d) =>
                              d === '7-bone'
                                ? '11-bone'
                                : d === '11-bone'
                                ? '13-bone'
                                : '7-bone'
                            )
                          }
                          className="rounded-lg border border-slate-700 bg-[#0b0d12] px-2.5 py-2 text-xs font-medium text-amber-300 hover:border-amber-500/70 whitespace-nowrap"
                        >
                          {rigDensity}
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  <div>
                    <label className="flex justify-between text-xs font-medium text-slate-400">
                      <span>Laplacian Mesh Smoothing (#14)</span>
                      <span className="tabular-nums text-slate-200">{smoothIterations} passes</span>
                    </label>
                    <input
                      type="range"
                      min={0}
                      max={4}
                      step={1}
                      value={smoothIterations}
                      onChange={(e) => setSmoothIterations(Number(e.target.value))}
                      className="mt-2 w-full accent-amber-500"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-400">
                    Compression Budget (#35)
                  </label>
                  <select
                    value={budgetKb}
                    onChange={(e) => setBudgetKb(Number(e.target.value) as BudgetPresetKb)}
                    className="mt-1.5 w-full rounded-lg border border-slate-700 bg-[#0b0d12] px-3 py-2 text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
                  >
                    {BUDGET_OPTIONS.map((b) => (
                      <option key={b.value} value={b.value}>
                        {b.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="flex justify-between text-xs font-medium text-slate-400">
                    <span>Armor Hue Shift (#22)</span>
                    <span className="tabular-nums text-slate-200">{hueShiftDeg}°</span>
                  </label>
                  <input
                    type="range"
                    min={-180}
                    max={180}
                    step={5}
                    value={hueShiftDeg}
                    onChange={(e) => setHueShiftDeg(Number(e.target.value))}
                    className="mt-2 w-full accent-amber-500"
                  />
                </div>
              </div>

              {mode === 'template' && (
                <div className="grid gap-4 border-t border-slate-800 pt-4 sm:grid-cols-3">
                  <div>
                    <label className="flex justify-between text-xs text-slate-400">
                      <span>Head Scale (#24)</span>
                      <span className="tabular-nums text-slate-200">
                        {proportions.headScale.toFixed(2)}×
                      </span>
                    </label>
                    <input
                      type="range"
                      min={0.65}
                      max={1.5}
                      step={0.05}
                      value={proportions.headScale}
                      onChange={(e) =>
                        setProportions((p) => ({ ...p, headScale: Number(e.target.value) }))
                      }
                      className="mt-1.5 w-full accent-amber-500"
                    />
                  </div>
                  <div>
                    <label className="flex justify-between text-xs text-slate-400">
                      <span>Torso Width</span>
                      <span className="tabular-nums text-slate-200">
                        {proportions.torsoWidth.toFixed(2)}×
                      </span>
                    </label>
                    <input
                      type="range"
                      min={0.7}
                      max={1.45}
                      step={0.05}
                      value={proportions.torsoWidth}
                      onChange={(e) =>
                        setProportions((p) => ({ ...p, torsoWidth: Number(e.target.value) }))
                      }
                      className="mt-1.5 w-full accent-amber-500"
                    />
                  </div>
                  <div>
                    <label className="flex justify-between text-xs text-slate-400">
                      <span>Limb Length</span>
                      <span className="tabular-nums text-slate-200">
                        {proportions.limbLength.toFixed(2)}×
                      </span>
                    </label>
                    <input
                      type="range"
                      min={0.7}
                      max={1.45}
                      step={0.05}
                      value={proportions.limbLength}
                      onChange={(e) =>
                        setProportions((p) => ({ ...p, limbLength: Number(e.target.value) }))
                      }
                      className="mt-1.5 w-full accent-amber-500"
                    />
                  </div>
                </div>
              )}

              {/* Manual Part Selection & Proportion Overrides (Head, Torso, Arms, Legs, Base) */}
              <div className="border-t border-slate-800 pt-4">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold text-white">
                    Manual Part Selection &amp; Proportion Overrides (Head, Torso, Arms, Legs, Base)
                  </span>
                  <span className="text-[10px] text-slate-400">
                    Fine-tune individual parts if auto-segmentation needs adjustment
                  </span>
                </div>
                <div className="grid gap-2.5 sm:grid-cols-3 md:grid-cols-6 text-[11px]">
                  {(
                    [
                      ['head', 'Head'],
                      ['torso', 'Torso'],
                      ['arms', 'Arms'],
                      ['legs', 'Legs'],
                      ['base', 'Base Stand'],
                      ['extras', 'Extras'],
                    ] as Array<[string, string]>
                  ).map(([key, label]) => {
                    const override = partOverrides[key] ?? { scale: 1.0, enabled: true };
                    return (
                      <div
                        key={key}
                        className={`rounded-lg border p-2.5 bg-[#0b0d12] ${
                          override.enabled ? 'border-slate-700' : 'border-slate-800 opacity-50'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span className="font-medium text-slate-200">{label}</span>
                          <input
                            type="checkbox"
                            checked={override.enabled}
                            onChange={(e) =>
                              setPartOverrides((prev) => ({
                                ...prev,
                                [key]: { ...override, enabled: e.target.checked },
                              }))
                            }
                            className="h-3 w-3 accent-amber-500"
                          />
                        </div>
                        <div className="flex items-center gap-1">
                          <input
                            type="range"
                            min={0.5}
                            max={1.6}
                            step={0.05}
                            disabled={!override.enabled}
                            value={override.scale}
                            onChange={(e) =>
                              setPartOverrides((prev) => ({
                                ...prev,
                                [key]: { ...override, scale: Number(e.target.value) },
                              }))
                            }
                            className="w-full accent-amber-500 disabled:opacity-40"
                          />
                          <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                            {override.scale.toFixed(1)}×
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-5 border-t border-slate-800 pt-3 text-xs text-slate-300">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={autoRemoveBg}
                    onChange={(e) => setAutoRemoveBg(e.target.checked)}
                    className="h-3.5 w-3.5 accent-amber-500"
                  />
                  <span>Auto-remove BG</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={stripShadows}
                    onChange={(e) => setStripShadows(e.target.checked)}
                    className="h-3.5 w-3.5 accent-amber-500"
                  />
                  <span>Strip Ground Shadow (#8)</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={autoDeskew}
                    onChange={(e) => setAutoDeskew(e.target.checked)}
                    className="h-3.5 w-3.5 accent-amber-500"
                  />
                  <span>Auto-Deskew Scan (#10)</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={enablePbrMaps}
                    onChange={(e) => setEnablePbrMaps(e.target.checked)}
                    className="h-3.5 w-3.5 accent-amber-500"
                  />
                  <span>PBR Normal + Glow + ORM (#17–24)</span>
                </label>

                <button
                  type="button"
                  onClick={() => setShowEngineTuning((v) => !v)}
                  className="ml-auto rounded-md border border-slate-700 bg-[#0b0d12] px-3 py-1 text-[11px] font-medium text-amber-300 hover:border-amber-500/70"
                >
                  {showEngineTuning ? 'Hide Engine Sculpt Tuning' : 'Engine & Clip Tuning (52+)'}
                </button>
              </div>

              {showEngineTuning && (
                <div className="space-y-4 border-t border-slate-800 pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-white">
                      Procedural Blueprint Presets
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {PROCEDURAL_BLUEPRINTS.map((bp) => (
                        <button
                          key={bp.id}
                          type="button"
                          onClick={() => void handleLoadProceduralBlueprint(bp.id, false)}
                          className="rounded border border-slate-700 bg-[#0b0d12] px-2 py-1 text-[11px] text-slate-200 hover:border-amber-500/70"
                        >
                          Load {bp.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid gap-4 sm:grid-cols-4">
                    <div>
                      <label className="flex justify-between text-[11px] text-slate-400">
                        <span>Voxel Detail</span>
                        <span className="text-slate-200">{sculptOptions.voxelResolution ?? 28}</span>
                      </label>
                      <input
                        type="range"
                        min={18}
                        max={36}
                        step={2}
                        value={sculptOptions.voxelResolution ?? 28}
                        onChange={(e) =>
                          setSculptOptions((s) => ({ ...s, voxelResolution: Number(e.target.value) }))
                        }
                        className="mt-1 w-full accent-amber-500"
                      />
                    </div>
                    <div>
                      <label className="flex justify-between text-[11px] text-slate-400">
                        <span>Ellipticity</span>
                        <span className="text-slate-200">
                          {(sculptOptions.ellipticity ?? 0.45).toFixed(2)}
                        </span>
                      </label>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={sculptOptions.ellipticity ?? 0.45}
                        onChange={(e) =>
                          setSculptOptions((s) => ({ ...s, ellipticity: Number(e.target.value) }))
                        }
                        className="mt-1 w-full accent-amber-500"
                      />
                    </div>
                    <div>
                      <label className="flex justify-between text-[11px] text-slate-400">
                        <span>Z-Relief Emboss</span>
                        <span className="text-slate-200">
                          {(sculptOptions.depthEmboss ?? 0.25).toFixed(2)}
                        </span>
                      </label>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={sculptOptions.depthEmboss ?? 0.25}
                        onChange={(e) =>
                          setSculptOptions((s) => ({ ...s, depthEmboss: Number(e.target.value) }))
                        }
                        className="mt-1 w-full accent-amber-500"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-400">Variant Seed</label>
                      <input
                        type="number"
                        min={1}
                        max={999}
                        value={sculptOptions.variantSeed ?? 1}
                        onChange={(e) =>
                          setSculptOptions((s) => ({
                            ...s,
                            variantSeed: Math.max(1, Number(e.target.value) || 1),
                          }))
                        }
                        className="mt-1 w-full rounded border border-slate-700 bg-[#0b0d12] px-2 py-1 text-xs text-white"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-4 text-[11px] text-slate-300">
                    {(
                      [
                        ['partSegmentation', 'Part-Segmented Limbs & Extras'],
                        ['taubinSmoothing', 'Taubin Smooth'],
                        ['holeFill', 'Hole-Fill Closing'],
                        ['enforceSymmetry', 'Bilateral Symmetry'],
                        ['defringeBorders', 'Defringe Borders'],
                        ['autoWhiteBalance', 'Auto White Balance'],
                        ['bakeOutlineInk', 'Cel Outline Ink'],
                        ['enableMorphTargets', 'Emote Morph Target'],
                        ['doubleSided', 'Double-Sided'],
                      ] as Array<[keyof EngineSculptOptions, string]>
                    ).map(([key, label]) => (
                      <label key={key} className="flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={Boolean(sculptOptions[key])}
                          onChange={(e) =>
                            setSculptOptions((s) => ({ ...s, [key]: e.target.checked }))
                          }
                          className="h-3.5 w-3.5 accent-amber-500"
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>

                  {mode === 'template' && (
                    <div>
                      <div className="mb-1.5 flex items-center justify-between text-[11px] text-slate-400">
                        <span>
                          Exported Animation Clips ({selectedClips.length}/{ALL_ANIMATION_NAMES.length})
                        </span>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedClips(ALL_ANIMATION_NAMES)}
                            className="text-amber-400 hover:underline"
                          >
                            All 14
                          </button>
                          <button
                            type="button"
                            onClick={() => setSelectedClips(['Idle', 'Walk', 'Run', 'Jump'])}
                            className="text-slate-300 hover:underline"
                          >
                            Core 4
                          </button>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {ALL_ANIMATION_NAMES.map((clip) => {
                          const active = selectedClips.includes(clip);
                          return (
                            <button
                              key={clip}
                              type="button"
                              onClick={() =>
                                setSelectedClips((prev) =>
                                  prev.includes(clip)
                                    ? prev.length > 1
                                      ? prev.filter((c) => c !== clip)
                                      : prev
                                    : [...prev, clip]
                                )
                              }
                              className={`rounded border px-2 py-0.5 text-[10px] font-medium ${
                                active
                                  ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                                  : 'border-slate-700 bg-[#0b0d12] text-slate-500'
                              }`}
                            >
                              {clip}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Matte Theme + BG Tolerance + Magic Wand Cleanup Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-[#121620] px-4 py-3">
              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-400">Preview Matte (#12):</span>
                {(['dark', 'checker', 'light'] as MattePreviewTheme[]).map((theme) => (
                  <button
                    key={theme}
                    type="button"
                    onClick={() => setMatteTheme(theme)}
                    className={`rounded-md border px-2.5 py-1 capitalize ${
                      matteTheme === theme
                        ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                        : 'border-slate-700 bg-[#0b0d12] text-slate-300'
                    }`}
                  >
                    {theme}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-3 text-xs">
                <label className="flex items-center gap-2 text-slate-400">
                  <span>Tol ({bgTolerance})</span>
                  <input
                    type="range"
                    min={15}
                    max={90}
                    value={bgTolerance}
                    onChange={(e) => setBgTolerance(Number(e.target.value))}
                    className="w-24 accent-amber-500"
                  />
                </label>
                <button
                  type="button"
                  onClick={handleReKeyAllViews}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-[#0b0d12] px-2.5 py-1 text-slate-200 hover:border-amber-500/70"
                >
                  <Wand2 className="h-3.5 w-3.5 text-amber-400" />
                  <span>Re-Key BG</span>
                </button>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 md:grid-cols-3">
              {VIEW_SLOTS.map(({ slot, label, required }) => {
                const current = views[slot];
                const ocrTag = slotLabelFor(slot);
                const wandActive = eraserSlot === slot;
                return (
                  <div
                    key={slot}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const file = e.dataTransfer.files?.[0];
                      if (file) void handleFileSlot(slot, file);
                    }}
                    className="flex min-h-[196px] flex-col justify-between rounded-xl border border-dashed border-slate-700 bg-[#121620] p-4 text-center transition-colors hover:border-amber-500/70"
                  >
                    {current?.previewUrl ? (
                      <div className="flex flex-1 flex-col items-center justify-center">
                        <div className="relative">
                          <img
                            src={current.previewUrl}
                            alt={label}
                            onClick={(e) => handleMagicWandClick(slot, e)}
                            title={
                              wandActive
                                ? 'Click pixel region to Magic-Wand erase'
                                : undefined
                            }
                            className={`h-24 w-24 rounded-lg object-contain ${matteBackgroundClass(
                              matteTheme
                            )} ${wandActive ? 'cursor-crosshair ring-2 ring-amber-400' : ''}`}
                          />
                        </div>
                        <span className="mt-2 text-xs font-medium text-white">{label}</span>
                        <span className="text-[11px] text-slate-400">
                          {wandActive
                            ? 'Click image background to erase'
                            : ocrTag
                            ? `Caption: ${ocrTag}`
                            : 'Ready'}
                        </span>
                      </div>
                    ) : (
                      <label className="flex flex-1 cursor-pointer flex-col items-center justify-center">
                        <Upload className="h-6 w-6 text-slate-500" />
                        <span className="mt-2.5 text-sm font-medium text-slate-200">{label}</span>
                        <span className="mt-1 text-xs text-slate-500">
                          {required ? 'Required · Drop PNG/JPG' : 'Optional · Drop PNG/JPG'}
                        </span>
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
                    )}

                    {current && (
                      <div className="mt-2 flex items-center gap-1.5 border-t border-slate-800 pt-2">
                        <select
                          aria-label={`Reassign ${label}`}
                          value={slot}
                          onChange={(e) => handleReassignSlot(slot, e.target.value as ViewSlot)}
                          className="min-w-0 flex-1 rounded-md border border-slate-700 bg-[#0b0d12] px-2 py-1 text-[11px] text-slate-300 focus:border-amber-500 focus:outline-none"
                        >
                          {VIEW_SLOTS.map((opt) => (
                            <option key={opt.slot} value={opt.slot}>
                              Assign: {opt.label}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => setEraserSlot((prev) => (prev === slot ? null : slot))}
                          title="Magic Wand Erase"
                          className={`rounded-md border p-1.5 ${
                            wandActive
                              ? 'border-amber-500 bg-amber-500 text-slate-950'
                              : 'border-slate-700 bg-[#0b0d12] text-slate-300 hover:border-amber-500/70'
                          }`}
                        >
                          <Eraser className="h-3.5 w-3.5" />
                        </button>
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
                  ? `Wraps your views onto a ${rigDensity} ${archetype} skeleton with ${selectedClips.length} motion clips.`
                  : 'Carves a Taubin/Laplacian-smoothed 3D mesh from your silhouettes with optional PBR normals.'}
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
                <MiniModelViewer
                  glbBytes={resultModel.glbBytes}
                  rawGlbBytes={resultModel.rawGlbBytes}
                />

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
                    {resultModel.optimizedBytes <= budgetKb * 1024
                      ? `Under ${budgetKb === 1536 ? '1.5 MB' : `${budgetKb} KB`} target`
                      : 'Best effort'}
                  </div>
                  {lastOptStats?.textureBytes !== undefined && (
                    <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                      Tex {formatBytes(lastOptStats.textureBytes)} · Geo{' '}
                      {formatBytes(lastOptStats.geometryBytes ?? 0)}
                    </div>
                  )}
                </div>

                {renderResultDiagnostics()}

                {renderExportActions()}
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
