import type { ViewImageData, ViewSlot } from '../../types/model';
import { removeSolidBackground } from './imageUtils';

export type SheetLayoutMode = 'auto' | 'row-2' | 'row-3' | 'row-4' | 'grid-2x2';

export interface DetectedSheetPanel {
  slot: ViewSlot;
  confidence: number;
  bbox: { x: number; y: number; width: number; height: number };
  aspectRatio: number;
  symmetryScore: number;
  detailScore: number;
  view: ViewImageData;
}

export interface SheetSplitResult {
  layoutDetected: string;
  panels: DetectedSheetPanel[];
  views: Partial<Record<ViewSlot, ViewImageData>>;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function findContiguousRuns(
  counts: Uint32Array,
  threshold: number,
  minLength: number,
  gapBridge: number
): Array<[number, number]> {
  const runs: Array<[number, number]> = [];
  let start = -1;
  let gap = 0;

  for (let i = 0; i < counts.length; i++) {
    if (counts[i] > threshold) {
      if (start === -1) start = i;
      gap = 0;
    } else if (start !== -1) {
      gap++;
      if (gap > gapBridge) {
        const end = i - gap;
        if (end - start + 1 >= minLength) {
          runs.push([start, end]);
        }
        start = -1;
        gap = 0;
      }
    }
  }

  if (start !== -1) {
    const end = counts.length - 1 - gap;
    if (end - start + 1 >= minLength) {
      runs.push([start, end]);
    }
  }

  return runs;
}

function tightCropRect(
  rgba: Uint8ClampedArray,
  imgW: number,
  rect: Rect,
  alphaThreshold = 35
): Rect | null {
  let minX = rect.x + rect.width;
  let minY = rect.y + rect.height;
  let maxX = rect.x - 1;
  let maxY = rect.y - 1;

  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      const a = rgba[(y * imgW + x) * 4 + 3];
      if (a >= alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;
  return {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };
}

function extractNormalizedSquareRgba(
  rgba: Uint8ClampedArray,
  imgW: number,
  rect: Rect,
  targetSize = 256
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(targetSize * targetSize * 4);
  const pad = Math.round(targetSize * 0.06);
  const inner = targetSize - pad * 2;
  const scale = Math.min(inner / rect.width, inner / rect.height);
  const drawW = Math.max(1, Math.round(rect.width * scale));
  const drawH = Math.max(1, Math.round(rect.height * scale));
  const ox = Math.floor((targetSize - drawW) / 2);
  const oy = Math.floor((targetSize - drawH) / 2);

  for (let y = 0; y < drawH; y++) {
    const sy = rect.y + Math.min(rect.height - 1, Math.floor((y / drawH) * rect.height));
    for (let x = 0; x < drawW; x++) {
      const sx = rect.x + Math.min(rect.width - 1, Math.floor((x / drawW) * rect.width));
      const srcIdx = (sy * imgW + sx) * 4;
      const dstIdx = ((oy + y) * targetSize + (ox + x)) * 4;
      out[dstIdx] = rgba[srcIdx];
      out[dstIdx + 1] = rgba[srcIdx + 1];
      out[dstIdx + 2] = rgba[srcIdx + 2];
      out[dstIdx + 3] = rgba[srcIdx + 3];
    }
  }
  return out;
}

function analyzePanelFeatures(
  rgba: Uint8ClampedArray,
  imgW: number,
  rect: Rect
): {
  aspectRatio: number;
  symmetryScore: number;
  detailScore: number;
  headShiftX: number;
} {
  const w = rect.width;
  const h = rect.height;
  const aspectRatio = w / Math.max(1, h);

  // 1. Horizontal silhouette & luma symmetry
  let unionCount = 0;
  let intersectCount = 0;
  for (let y = 0; y < h; y++) {
    const sy = rect.y + y;
    for (let x = 0; x < Math.floor(w / 2); x++) {
      const lx = rect.x + x;
      const rx = rect.x + (w - 1 - x);
      const la = rgba[(sy * imgW + lx) * 4 + 3] >= 40;
      const ra = rgba[(sy * imgW + rx) * 4 + 3] >= 40;
      if (la || ra) unionCount++;
      if (la && ra) intersectCount++;
    }
  }
  const symmetryScore = unionCount > 0 ? intersectCount / unionCount : 0.5;

  // 2. Upper-body / face contrast & edge energy (front faces have higher feature contrast)
  let detailAccum = 0;
  let detailSamples = 0;
  const headEndY = Math.max(2, Math.floor(h * 0.55));
  for (let y = 1; y < headEndY; y++) {
    const sy = rect.y + y;
    for (let x = 1; x < w - 1; x++) {
      const sx = rect.x + x;
      const idx = (sy * imgW + sx) * 4;
      if (rgba[idx + 3] < 40) continue;
      const rightIdx = (sy * imgW + sx + 1) * 4;
      const downIdx = ((sy + 1) * imgW + sx) * 4;
      const luma = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
      const lumaR =
        rgba[rightIdx + 3] >= 40
          ? 0.299 * rgba[rightIdx] + 0.587 * rgba[rightIdx + 1] + 0.114 * rgba[rightIdx + 2]
          : luma;
      const lumaD =
        rgba[downIdx + 3] >= 40
          ? 0.299 * rgba[downIdx] + 0.587 * rgba[downIdx + 1] + 0.114 * rgba[downIdx + 2]
          : luma;
      detailAccum += Math.abs(luma - lumaR) + Math.abs(luma - lumaD);
      detailSamples++;
    }
  }
  const detailScore = detailSamples > 0 ? detailAccum / detailSamples : 0;

  // 3. Head/upper protrusion centroid shift relative to body centroid (helps distinguish left vs right profile)
  let bodySumX = 0;
  let bodyCount = 0;
  let headSumX = 0;
  let headCount = 0;
  const upperCut = Math.floor(h * 0.42);

  for (let y = 0; y < h; y++) {
    const sy = rect.y + y;
    for (let x = 0; x < w; x++) {
      const sx = rect.x + x;
      if (rgba[(sy * imgW + sx) * 4 + 3] >= 40) {
        bodySumX += x / w;
        bodyCount++;
        if (y < upperCut) {
          headSumX += x / w;
          headCount++;
        }
      }
    }
  }
  const bodyCx = bodyCount > 0 ? bodySumX / bodyCount : 0.5;
  const headCx = headCount > 0 ? headSumX / headCount : 0.5;
  const headShiftX = headCx - bodyCx;

  return { aspectRatio, symmetryScore, detailScore, headShiftX };
}

function detectPanelsAuto(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): { rects: Rect[]; layoutLabel: string } {
  const rowCounts = new Uint32Array(height);
  for (let y = 0; y < height; y++) {
    let c = 0;
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] >= 40) c++;
    }
    rowCounts[y] = c;
  }

  const rowRuns = findContiguousRuns(
    rowCounts,
    Math.max(1, Math.floor(width * 0.005)),
    Math.max(12, Math.floor(height * 0.14)),
    Math.max(2, Math.floor(height * 0.02))
  );

  // Filter out very thin caption/label strips relative to the tallest row band
  const maxRowH = rowRuns.reduce((m, [a, b]) => Math.max(m, b - a + 1), 0);
  const validRows = rowRuns.filter(([a, b]) => b - a + 1 >= maxRowH * 0.35);
  const activeRows: Array<[number, number]> =
    validRows.length > 0 ? validRows : [[0, height - 1]];

  const panels: Rect[] = [];
  for (const [ry0, ry1] of activeRows) {
    const bandH = ry1 - ry0 + 1;
    const colCounts = new Uint32Array(width);
    for (let x = 0; x < width; x++) {
      let c = 0;
      for (let y = ry0; y <= ry1; y++) {
        if (rgba[(y * width + x) * 4 + 3] >= 40) c++;
      }
      colCounts[x] = c;
    }

    const colRuns = findContiguousRuns(
      colCounts,
      Math.max(1, Math.floor(bandH * 0.02)),
      Math.max(10, Math.floor(width * 0.05)),
      Math.max(2, Math.floor(width * 0.015))
    );

    for (const [cx0, cx1] of colRuns) {
      const tight = tightCropRect(rgba, width, {
        x: cx0,
        y: ry0,
        width: cx1 - cx0 + 1,
        height: bandH,
      });
      if (tight && tight.width * tight.height >= width * height * 0.012) {
        panels.push(tight);
      }
    }
  }

  if (panels.length <= 1) {
    // Fallback: if single wide landscape image has no clear empty gutter, check aspect ratio
    const whole = tightCropRect(rgba, width, { x: 0, y: 0, width, height });
    if (whole && whole.width / Math.max(1, whole.height) >= 1.9) {
      const approxCount = whole.width / whole.height >= 2.8 ? 4 : 3;
      return {
        rects: splitFixedGrid(rgba, width, height, approxCount, 1),
        layoutLabel: `${approxCount}-view turnaround strip`,
      };
    }
    return {
      rects: whole ? [whole] : [{ x: 0, y: 0, width, height }],
      layoutLabel: 'Single pose',
    };
  }

  const label =
    activeRows.length >= 2
      ? `${activeRows.length}x${Math.ceil(panels.length / activeRows.length)} character grid`
      : `${panels.length}-panel turnaround sheet`;
  return { rects: panels, layoutLabel: label };
}

function splitFixedGrid(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  cols: number,
  rows: number
): Rect[] {
  const rects: Rect[] = [];
  const cellW = Math.floor(width / cols);
  const cellH = Math.floor(height / rows);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const rawRect: Rect = {
        x: c * cellW,
        y: r * cellH,
        width: c === cols - 1 ? width - c * cellW : cellW,
        height: r === rows - 1 ? height - r * cellH : cellH,
      };
      const tight = tightCropRect(rgba, width, rawRect);
      if (tight) rects.push(tight);
    }
  }
  return rects;
}

function classifyPanels(
  analyzed: Array<{
    rect: Rect;
    aspectRatio: number;
    symmetryScore: number;
    detailScore: number;
    headShiftX: number;
  }>
): Array<{ slot: ViewSlot; confidence: number }> {
  const n = analyzed.length;
  if (n === 0) return [];
  if (n === 1) return [{ slot: 'front', confidence: 0.9 }];

  // Score each panel for "front/back-ness" (wider & more symmetric) vs "side profile-ness" (narrower & less symmetric)
  const maxAspect = Math.max(...analyzed.map((a) => a.aspectRatio), 0.01);
  const frontBackScores = analyzed.map(
    (a) => (a.aspectRatio / maxAspect) * 0.55 + a.symmetryScore * 0.45
  );

  // Sort indices by how wide/symmetric they are
  const byWideDesc = analyzed
    .map((_, idx) => idx)
    .sort((i, j) => frontBackScores[j] - frontBackScores[i]);

  const assignments: Array<{ slot: ViewSlot; confidence: number }> = new Array(n);

  if (n === 2) {
    const [a, b] = byWideDesc;
    const aspectDiff = Math.abs(analyzed[a].aspectRatio - analyzed[b].aspectRatio);
    if (aspectDiff > 0.18 || frontBackScores[b] < 0.65) {
      // One wide (front) + one narrow profile (left or right)
      assignments[a] = { slot: 'front', confidence: 0.86 };
      assignments[b] = {
        slot: analyzed[b].headShiftX >= 0 ? 'right' : 'left',
        confidence: 0.78,
      };
    } else {
      // Both wide -> Front (higher upper detail) & Back
      const frontIdx = analyzed[a].detailScore >= analyzed[b].detailScore ? a : b;
      const backIdx = frontIdx === a ? b : a;
      assignments[frontIdx] = { slot: 'front', confidence: 0.84 };
      assignments[backIdx] = { slot: 'back', confidence: 0.8 };
    }
    return assignments;
  }

  if (n === 3) {
    // Expect 2 wide/symmetric (Front, Back) + 1 narrow profile (Left/Right) OR Front + Left + Right
    const wideA = byWideDesc[0];
    const wideB = byWideDesc[1];
    const narrowC = byWideDesc[2];
    const frontIdx =
      analyzed[wideA].detailScore >= analyzed[wideB].detailScore ? wideA : wideB;
    const backIdx = frontIdx === wideA ? wideB : wideA;
    assignments[frontIdx] = { slot: 'front', confidence: 0.88 };
    assignments[backIdx] = { slot: 'back', confidence: 0.82 };
    assignments[narrowC] = {
      slot: analyzed[narrowC].headShiftX >= 0 ? 'right' : 'left',
      confidence: 0.8,
    };
    return assignments;
  }

  // 4+ panels: top 2 wide/symmetric -> Front & Back (Front has higher upper-body contrast/detail)
  const wide1 = byWideDesc[0];
  const wide2 = byWideDesc[1];
  const frontIdx =
    analyzed[wide1].detailScore >= analyzed[wide2].detailScore ? wide1 : wide2;
  const backIdx = frontIdx === wide1 ? wide2 : wide1;
  assignments[frontIdx] = { slot: 'front', confidence: 0.9 };
  assignments[backIdx] = { slot: 'back', confidence: 0.86 };

  // Remaining narrow/profile panels -> Left & Right based on facing / position
  const rest = byWideDesc.slice(2);
  if (rest.length >= 2) {
    const p1 = rest[0];
    const p2 = rest[1];
    // Compare headShiftX first; if similar, use left-to-right sheet turnaround order
    if (Math.abs(analyzed[p1].headShiftX - analyzed[p2].headShiftX) > 0.012) {
      const rightIdx = analyzed[p1].headShiftX > analyzed[p2].headShiftX ? p1 : p2;
      const leftIdx = rightIdx === p1 ? p2 : p1;
      assignments[leftIdx] = { slot: 'left', confidence: 0.82 };
      assignments[rightIdx] = { slot: 'right', confidence: 0.82 };
    } else {
      // Standard turnaround order: earlier profile = left, later profile = right
      const first = Math.min(p1, p2);
      const second = Math.max(p1, p2);
      assignments[first] = { slot: 'left', confidence: 0.76 };
      assignments[second] = { slot: 'right', confidence: 0.76 };
    }
    for (let k = 2; k < rest.length; k++) {
      assignments[rest[k]] = { slot: 'threeQuarter', confidence: 0.7 };
    }
  } else if (rest.length === 1) {
    assignments[rest[0]] = { slot: 'left', confidence: 0.78 };
  }

  return assignments;
}

/**
 * Splits a single character turnaround sheet image into multiple labeled views
 * (Front, Back, Left, Right, 3/4) completely offline in TypeScript.
 */
export function splitCharacterSheetRgba(
  rawRgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: {
    layout?: SheetLayoutMode;
    autoRemoveBg?: boolean;
    targetSize?: number;
  } = {}
): SheetSplitResult {
  const autoRemoveBg = options.autoRemoveBg ?? true;
  const targetSize = options.targetSize ?? 256;
  const cleaned = autoRemoveBg
    ? removeSolidBackground(rawRgba, width, height)
    : rawRgba;

  const layout = options.layout ?? 'auto';
  let rects: Rect[];
  let layoutDetected: string;

  if (layout === 'row-2') {
    rects = splitFixedGrid(cleaned, width, height, 2, 1);
    layoutDetected = '2-panel row';
  } else if (layout === 'row-3') {
    rects = splitFixedGrid(cleaned, width, height, 3, 1);
    layoutDetected = '3-panel row';
  } else if (layout === 'row-4') {
    rects = splitFixedGrid(cleaned, width, height, 4, 1);
    layoutDetected = '4-panel row';
  } else if (layout === 'grid-2x2') {
    rects = splitFixedGrid(cleaned, width, height, 2, 2);
    layoutDetected = '2x2 character grid';
  } else {
    const auto = detectPanelsAuto(cleaned, width, height);
    rects = auto.rects;
    layoutDetected = auto.layoutLabel;
  }

  const analyzed = rects.map((rect) => ({
    rect,
    ...analyzePanelFeatures(cleaned, width, rect),
  }));
  const classified = classifyPanels(analyzed);

  const panels: DetectedSheetPanel[] = [];
  const views: Partial<Record<ViewSlot, ViewImageData>> = {};

  for (let i = 0; i < analyzed.length; i++) {
    const item = analyzed[i];
    const { slot, confidence } = classified[i];
    const viewRgba = extractNormalizedSquareRgba(cleaned, width, item.rect, targetSize);
    const view: ViewImageData = {
      slot,
      width: targetSize,
      height: targetSize,
      rgba: viewRgba,
    };
    panels.push({
      slot,
      confidence,
      bbox: item.rect,
      aspectRatio: item.aspectRatio,
      symmetryScore: item.symmetryScore,
      detailScore: item.detailScore,
      view,
    });
    if (!views[slot]) {
      views[slot] = view;
    }
  }

  return { layoutDetected, panels, views };
}

/**
 * Browser helper: decodes an uploaded sheet File into RGBA pixels at full resolution (capped at 1600px)
 * and splits/classifies all detected character views with PNG preview URLs.
 */
export async function splitCharacterSheetFile(
  file: File,
  options: {
    layout?: SheetLayoutMode;
    autoRemoveBg?: boolean;
    targetSize?: number;
  } = {}
): Promise<SheetSplitResult> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode character sheet image'));
      el.src = url;
    });

    const maxEdge = 1400;
    const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable');
    ctx.drawImage(img, 0, 0, w, h);

    const imgData = ctx.getImageData(0, 0, w, h);
    const result = splitCharacterSheetRgba(imgData.data, w, h, options);

    // Attach dataURL previews for UI display
    const previewCanvas = document.createElement('canvas');
    previewCanvas.width = options.targetSize ?? 256;
    previewCanvas.height = options.targetSize ?? 256;
    const pCtx = previewCanvas.getContext('2d');

    if (pCtx) {
      for (const panel of result.panels) {
        pCtx.putImageData(
          new ImageData(
            new Uint8ClampedArray(panel.view.rgba),
            panel.view.width,
            panel.view.height
          ),
          0,
          0
        );
        panel.view.previewUrl = previewCanvas.toDataURL('image/png');
      }
    }

    return result;
  } finally {
    URL.revokeObjectURL(url);
  }
}
