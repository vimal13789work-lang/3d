import type {
  GeneratorMode,
  SculptStyle,
  TemplateKind,
  ViewImageData,
  ViewSlot,
} from '../../types/model';
import { extractDominantColor } from './imageUtils';

export interface AutoPipelineConfig {
  name: string;
  mode: GeneratorMode;
  template: TemplateKind;
  sculptStyle: SculptStyle;
  autoRemoveBg: boolean;
  reason: string;
}

const SLOT_KEYWORDS: Array<{ slot: ViewSlot; pattern: RegExp }> = [
  { slot: 'front', pattern: /(^|[-_\s])(front|fwd|face|f)([-_.\s]|$)/i },
  { slot: 'back', pattern: /(^|[-_\s])(back|rear|behind|b)([-_.\s]|$)/i },
  { slot: 'left', pattern: /(^|[-_\s])(left|side[-_]?l|l)([-_.\s]|$)/i },
  { slot: 'right', pattern: /(^|[-_\s])(right|side[-_]?r|r)([-_.\s]|$)/i },
  { slot: 'threeQuarter', pattern: /(3[_-]?4|three|quarter|iso|angle)/i },
];

/**
 * Infers a target ViewSlot from an uploaded filename (e.g., "hero_back.png" -> "back").
 */
export function inferSlotFromFilename(filename: string): ViewSlot | null {
  for (const { slot, pattern } of SLOT_KEYWORDS) {
    if (pattern.test(filename)) return slot;
  }
  return null;
}

/**
 * Generates a clean display name from an uploaded filename or dominant character color.
 */
export function deriveCharacterName(
  filename?: string,
  fallbackRgba?: Uint8ClampedArray
): string {
  if (filename) {
    const base = filename
      .replace(/\.[^.]+$/, '')
      .replace(/[-_]+(sheet|turnaround|views?|front|back|left|right|3d|model)$/i, '')
      .replace(/[-_]+/g, ' ')
      .trim();
    if (base.length >= 2) {
      return base
        .split(/\s+/)
        .slice(0, 4)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
    }
  }

  if (fallbackRgba) {
    const [r, g, b] = extractDominantColor(fallbackRgba);
    if (r > 190 && g > 120 && b < 110) return 'Amber Character';
    if (b > 170 && r < 110) return 'Cobalt Character';
    if (g > 165 && r < 120) return 'Emerald Character';
    if (r > 180 && b > 140) return 'Crimson Character';
  }
  return 'Auto Character';
}

function measureForegroundProportions(view: ViewImageData): {
  aspectRatio: number;
  headToBodyWidthRatio: number;
  hasTransparency: boolean;
} {
  const { rgba, width, height } = view;
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  let transparentCount = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = rgba[(y * width + x) * 4 + 3];
      if (a < 245) transparentCount++;
      if (a >= 40) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const hasTransparency = transparentCount > width * height * 0.04;
  if (maxX < minX || maxY < minY) {
    return { aspectRatio: 0.75, headToBodyWidthRatio: 1, hasTransparency };
  }

  const boxW = maxX - minX + 1;
  const boxH = maxY - minY + 1;
  const aspectRatio = boxW / Math.max(1, boxH);

  // Measure horizontal width in upper head band (0..32%) vs mid-torso band (45%..75%)
  const headYEnd = minY + Math.floor(boxH * 0.32);
  const torsoYStart = minY + Math.floor(boxH * 0.45);
  const torsoYEnd = minY + Math.floor(boxH * 0.75);
  let headMinX = width;
  let headMaxX = -1;
  let torsoMinX = width;
  let torsoMaxX = -1;

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (rgba[(y * width + x) * 4 + 3] < 40) continue;
      if (y <= headYEnd) {
        if (x < headMinX) headMinX = x;
        if (x > headMaxX) headMaxX = x;
      } else if (y >= torsoYStart && y <= torsoYEnd) {
        if (x < torsoMinX) torsoMinX = x;
        if (x > torsoMaxX) torsoMaxX = x;
      }
    }
  }

  const headW = Math.max(1, headMaxX - headMinX + 1);
  const torsoW = Math.max(1, torsoMaxX - torsoMinX + 1);
  return {
    aspectRatio,
    headToBodyWidthRatio: headW / torsoW,
    hasTransparency,
  };
}

export interface SheetAutoMeta {
  gridRows?: number;
  gridCols?: number;
  labels?: string[];
  expressionCount?: number;
}

/**
 * Automatically selects generation mode, rigged body style, background removal,
 * and character name from the uploaded views and OCR sheet metadata so the user needs zero manual configuration.
 */
export function autoConfigureFromViews(
  views: Partial<Record<ViewSlot, ViewImageData>>,
  sourceFilename?: string,
  sheetMeta?: SheetAutoMeta
): AutoPipelineConfig {
  const lead = views.front ?? views.back ?? views.left ?? views.right ?? views.threeQuarter;
  const name = deriveCharacterName(sourceFilename, lead?.rgba);

  if (!lead) {
    return {
      name,
      mode: 'template',
      template: 'blocky',
      sculptStyle: 'contour',
      autoRemoveBg: true,
      reason: 'Default contour auto-rig setup',
    };
  }

  const props = measureForegroundProportions(lead);
  const viewCount = Object.keys(views).length;
  const joinedLabels = (sheetMeta?.labels ?? []).join(' ').toUpperCase();

  // Very wide/flat silhouettes (props, logos, vehicles) fit static silhouette carving
  if (props.aspectRatio > 1.32) {
    return {
      name,
      mode: 'silhouette',
      template: 'blocky',
      sculptStyle: 'contour',
      autoRemoveBg: !props.hasTransparency,
      reason: `Wide silhouette (${props.aspectRatio.toFixed(2)} ratio) → Silhouette Carve`,
    };
  }

  let template: TemplateKind = 'blocky';
  if (props.headToBodyWidthRatio >= 1.08) {
    template = 'chibi';
  } else if (props.aspectRatio < 0.62 || /\b(BOT|MECH|DROID|CHEST)\b/.test(joinedLabels)) {
    template = 'bot';
  }

  const exprNote =
    sheetMeta?.expressionCount && sheetMeta.expressionCount > 0
      ? ` + ${sheetMeta.expressionCount} expressions`
      : '';

  return {
    name,
    mode: 'template',
    template,
    sculptStyle: 'contour',
    autoRemoveBg: !props.hasTransparency,
    reason: `Contour-sculpted rig (${viewCount} ${viewCount === 1 ? 'view' : 'views'}${exprNote})`,
  };
}
