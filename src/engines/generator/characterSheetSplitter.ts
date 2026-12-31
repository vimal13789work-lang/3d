import type { ViewImageData, ViewSlot } from '../../types/model';
import {
  parseSheetCaption,
  recognizeCaptionText,
  type PanelCategory,
} from './captionOcr';
import { removeBorderBackgroundAndGuides, removeSolidBackground } from './imageUtils';
import {
  blendCloseupDetailIntoFront,
  blendTopDownCrownIntoViews,
  defringeAlphaBordersRgba,
  deskewSheetRgba,
  detectPixelArtStyle,
  removeEnclosedWhiteGapsRgba,
  stripFloorContactShadow,
  synthesizeMissingViews,
} from './sheetEnhancements';

export type SheetLayoutMode = 'auto' | 'row-2' | 'row-3' | 'row-4' | 'grid-2x2';

export interface DetectedSheetPanel {
  slot: ViewSlot;
  assignedSlot: ViewSlot | null;
  category: PanelCategory;
  label: string;
  row: number;
  col: number;
  confidence: number;
  bbox: { x: number; y: number; width: number; height: number };
  aspectRatio: number;
  symmetryScore: number;
  detailScore: number;
  view: ViewImageData;
}

export interface SheetSplitResult {
  layoutDetected: string;
  gridRows: number;
  gridCols: number;
  panels: DetectedSheetPanel[];
  views: Partial<Record<ViewSlot, ViewImageData>>;
  expressions: DetectedSheetPanel[];
  extraAngles: DetectedSheetPanel[];
  detectedTraits: string[];
  rowCutsFrac: number[];
  colCutsFrac: number[];
  deskewAngleDeg: number;
  isPixelArt: boolean;
  synthesizedSlots: ViewSlot[];
}

export interface MultiCharacterSheetSet {
  title: string;
  rowIndex: number;
  views: Partial<Record<ViewSlot, ViewImageData>>;
  panels: DetectedSheetPanel[];
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function isLightWhiteSheet(rgba: Uint8ClampedArray, width: number, height: number): boolean {
  if (width === 0 || height === 0) return false;
  const corners = [
    0,
    (width - 1) * 4,
    (height - 1) * width * 4,
    ((height - 1) * width + (width - 1)) * 4,
  ];
  let r = 0;
  let g = 0;
  let b = 0;
  for (const idx of corners) {
    if (rgba[idx + 3] < 245) return false;
    r += rgba[idx];
    g += rgba[idx + 1];
    b += rgba[idx + 2];
  }
  r /= 4;
  g /= 4;
  b /= 4;
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  const chroma = Math.max(r, g, b) - Math.min(r, g, b);
  return luma >= 205 && chroma <= 35;
}

/**
 * Builds a foreground mask that marks real character colors + dark ink text
 * while ignoring white sheet background AND faint gray horizontal guide lines.
 */
function buildSheetForegroundMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  lightSheet: boolean
): Uint8Array {
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    const a = rgba[p + 3];
    if (a < 40) continue;
    if (!lightSheet) {
      mask[i] = 1;
      continue;
    }
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const chroma = maxC - minC;
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    // Character artwork has color saturation OR dark ink/shading;
    // white paper & faint gray guide lines (luma >= 188, chroma < 22) are excluded.
    if (chroma >= 20 || luma < 186) {
      mask[i] = 1;
    }
  }
  return mask;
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

interface RowGroup {
  artY0: number;
  artY1: number;
  captionY0: number | null;
  captionY1: number | null;
  totalTop: number;
  totalBottom: number;
}

/**
 * Finds horizontal grid rows by locating artwork bands + their attached caption strips underneath,
 * then slicing between rows at the exact midpoint of each horizontal white gutter.
 */
function detectGridRows(
  fgMask: Uint8Array,
  width: number,
  height: number
): { rowGroups: RowGroup[]; rowCuts: Array<[number, number]> } {
  const rowCounts = new Uint32Array(height);
  for (let y = 0; y < height; y++) {
    let c = 0;
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      c += fgMask[rowOff + x];
    }
    rowCounts[y] = c;
  }

  const runs = findContiguousRuns(
    rowCounts,
    Math.max(1, Math.floor(width * 0.004)),
    Math.max(4, Math.floor(height * 0.006)),
    Math.max(1, Math.floor(height * 0.004))
  );

  if (runs.length === 0) {
    return {
      rowGroups: [
        {
          artY0: 0,
          artY1: height - 1,
          captionY0: null,
          captionY1: null,
          totalTop: 0,
          totalBottom: height - 1,
        },
      ],
      rowCuts: [[0, height - 1]],
    };
  }

  const maxRunH = runs.reduce((m, [a, b]) => Math.max(m, b - a + 1), 0);
  const artworkThresholdH = Math.max(18, Math.floor(maxRunH * 0.42));

  const rowGroups: RowGroup[] = [];
  for (let i = 0; i < runs.length; i++) {
    const [y0, y1] = runs[i];
    const h = y1 - y0 + 1;
    if (h >= artworkThresholdH) {
      const group: RowGroup = {
        artY0: y0,
        artY1: y1,
        captionY0: null,
        captionY1: null,
        totalTop: y0,
        totalBottom: y1,
      };
      // Attach immediate short caption strip below this artwork band if present
      if (i + 1 < runs.length) {
        const [ny0, ny1] = runs[i + 1];
        const nh = ny1 - ny0 + 1;
        const gap = ny0 - y1;
        if (nh < artworkThresholdH && gap <= Math.max(36, Math.floor(h * 0.42))) {
          group.captionY0 = ny0;
          group.captionY1 = ny1;
          group.totalBottom = ny1;
          i++;
        }
      }
      rowGroups.push(group);
    }
  }

  if (rowGroups.length === 0) {
    rowGroups.push({
      artY0: runs[0][0],
      artY1: runs[runs.length - 1][1],
      captionY0: null,
      captionY1: null,
      totalTop: runs[0][0],
      totalBottom: runs[runs.length - 1][1],
    });
  }

  // Slice between rows at the exact midpoint of each horizontal white gutter
  const rowCuts: Array<[number, number]> = [];
  for (let r = 0; r < rowGroups.length; r++) {
    const yStart =
      r === 0
        ? 0
        : Math.floor((rowGroups[r - 1].totalBottom + rowGroups[r].totalTop) / 2);
    const yEnd =
      r === rowGroups.length - 1
        ? height - 1
        : Math.floor((rowGroups[r].totalBottom + rowGroups[r + 1].totalTop) / 2) - 1;
    rowCuts.push([yStart, Math.max(yStart, yEnd)]);
  }

  return { rowGroups, rowCuts };
}

/**
 * Slices columns along vertical white gutter midpoints using artwork pixels
 * (ignoring caption widths and faint horizontal guide lines).
 */
function detectGridColumnCuts(
  fgMask: Uint8Array,
  width: number,
  rowGroups: RowGroup[]
): Array<Array<[number, number]>> {
  const globalColCounts = new Uint32Array(width);
  for (const rg of rowGroups) {
    for (let y = rg.artY0; y <= rg.artY1; y++) {
      const off = y * width;
      for (let x = 0; x < width; x++) {
        globalColCounts[x] += fgMask[off + x];
      }
    }
  }

  const globalRuns = findContiguousRuns(
    globalColCounts,
    0,
    Math.max(8, Math.floor(width * 0.03)),
    Math.max(2, Math.floor(width * 0.012))
  );

  const toMidpointCuts = (runs: Array<[number, number]>): Array<[number, number]> => {
    if (runs.length <= 1) return [[0, width - 1]];
    const cuts: Array<[number, number]> = [];
    for (let c = 0; c < runs.length; c++) {
      const xStart = c === 0 ? 0 : Math.floor((runs[c - 1][1] + runs[c][0]) / 2);
      const xEnd =
        c === runs.length - 1
          ? width - 1
          : Math.floor((runs[c][1] + runs[c + 1][0]) / 2) - 1;
      cuts.push([xStart, Math.max(xStart, xEnd)]);
    }
    return cuts;
  };

  const globalCuts = toMidpointCuts(globalRuns);
  if (globalRuns.length >= 2) {
    return rowGroups.map(() => globalCuts);
  }

  // Fallback: detect columns per row independently (helps when rows stagger)
  return rowGroups.map((rg) => {
    const colCounts = new Uint32Array(width);
    for (let y = rg.artY0; y <= rg.artY1; y++) {
      const off = y * width;
      for (let x = 0; x < width; x++) {
        colCounts[x] += fgMask[off + x];
      }
    }
    const runs = findContiguousRuns(
      colCounts,
      0,
      Math.max(8, Math.floor(width * 0.03)),
      Math.max(2, Math.floor(width * 0.012))
    );
    return toMidpointCuts(runs);
  });
}

function tightCropMaskRect(
  fgMask: Uint8Array,
  imgW: number,
  rect: Rect
): Rect | null {
  let minX = rect.x + rect.width;
  let minY = rect.y + rect.height;
  let maxX = rect.x - 1;
  let maxY = rect.y - 1;

  for (let y = rect.y; y < rect.y + rect.height; y++) {
    const rowOff = y * imgW;
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      if (fgMask[rowOff + x]) {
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

function extractCleanedSquareView(
  rawRgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  artRect: Rect,
  autoRemoveBg: boolean,
  targetSize: number
): Uint8ClampedArray {
  // Crop raw artwork with 2px margin so border flood-fill can walk cleanly around all 4 edges
  const padPx = 2;
  const rx0 = Math.max(0, artRect.x - padPx);
  const ry0 = Math.max(0, artRect.y - padPx);
  const rx1 = Math.min(imgW - 1, artRect.x + artRect.width - 1 + padPx);
  const ry1 = Math.min(imgH - 1, artRect.y + artRect.height - 1 + padPx);
  const cw = rx1 - rx0 + 1;
  const ch = ry1 - ry0 + 1;

  const rawCrop = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    const srcStart = ((ry0 + y) * imgW + rx0) * 4;
    rawCrop.set(rawRgba.subarray(srcStart, srcStart + cw * 4), y * cw * 4);
  }

  const cropRgba = autoRemoveBg
    ? removeBorderBackgroundAndGuides(rawCrop, cw, ch, 44)
    : rawCrop;

  // Fit centered inside targetSize x targetSize square
  const out = new Uint8ClampedArray(targetSize * targetSize * 4);
  const pad = Math.round(targetSize * 0.06);
  const inner = targetSize - pad * 2;
  const scale = Math.min(inner / Math.max(1, artRect.width), inner / Math.max(1, artRect.height));
  const drawW = Math.max(1, Math.round(artRect.width * scale));
  const drawH = Math.max(1, Math.round(artRect.height * scale));
  const ox = Math.floor((targetSize - drawW) / 2);
  const oy = Math.floor((targetSize - drawH) / 2);

  const innerOffsetX = artRect.x - rx0;
  const innerOffsetY = artRect.y - ry0;

  for (let y = 0; y < drawH; y++) {
    const sy =
      innerOffsetY + Math.min(artRect.height - 1, Math.floor((y / drawH) * artRect.height));
    for (let x = 0; x < drawW; x++) {
      const sx =
        innerOffsetX + Math.min(artRect.width - 1, Math.floor((x / drawW) * artRect.width));
      const srcIdx = (sy * cw + sx) * 4;
      const dstIdx = ((oy + y) * targetSize + (ox + x)) * 4;
      out[dstIdx] = cropRgba[srcIdx];
      out[dstIdx + 1] = cropRgba[srcIdx + 1];
      out[dstIdx + 2] = cropRgba[srcIdx + 2];
      out[dstIdx + 3] = cropRgba[srcIdx + 3];
    }
  }
  return out;
}

function analyzePanelFeatures(
  viewRgba: Uint8ClampedArray,
  size: number
): {
  aspectRatio: number;
  symmetryScore: number;
  detailScore: number;
  headShiftX: number;
} {
  let minX = size;
  let maxX = -1;
  let minY = size;
  let maxY = -1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (viewRgba[(y * size + x) * 4 + 3] >= 40) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    return { aspectRatio: 0.75, symmetryScore: 0.5, detailScore: 0, headShiftX: 0 };
  }

  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const aspectRatio = w / Math.max(1, h);

  let unionCount = 0;
  let intersectCount = 0;
  for (let y = 0; y < h; y++) {
    const sy = minY + y;
    for (let x = 0; x < Math.floor(w / 2); x++) {
      const lx = minX + x;
      const rx = minX + (w - 1 - x);
      const la = viewRgba[(sy * size + lx) * 4 + 3] >= 40;
      const ra = viewRgba[(sy * size + rx) * 4 + 3] >= 40;
      if (la || ra) unionCount++;
      if (la && ra) intersectCount++;
    }
  }
  const symmetryScore = unionCount > 0 ? intersectCount / unionCount : 0.5;

  let detailAccum = 0;
  let detailSamples = 0;
  const headEndY = Math.max(2, Math.floor(h * 0.55));
  for (let y = 1; y < headEndY; y++) {
    const sy = minY + y;
    for (let x = 1; x < w - 1; x++) {
      const sx = minX + x;
      const idx = (sy * size + sx) * 4;
      if (viewRgba[idx + 3] < 40) continue;
      const rightIdx = (sy * size + sx + 1) * 4;
      const downIdx = ((sy + 1) * size + sx) * 4;
      const luma =
        0.299 * viewRgba[idx] + 0.587 * viewRgba[idx + 1] + 0.114 * viewRgba[idx + 2];
      const lumaR =
        viewRgba[rightIdx + 3] >= 40
          ? 0.299 * viewRgba[rightIdx] +
            0.587 * viewRgba[rightIdx + 1] +
            0.114 * viewRgba[rightIdx + 2]
          : luma;
      const lumaD =
        viewRgba[downIdx + 3] >= 40
          ? 0.299 * viewRgba[downIdx] +
            0.587 * viewRgba[downIdx + 1] +
            0.114 * viewRgba[downIdx + 2]
          : luma;
      detailAccum += Math.abs(luma - lumaR) + Math.abs(luma - lumaD);
      detailSamples++;
    }
  }
  const detailScore = detailSamples > 0 ? detailAccum / detailSamples : 0;

  let bodySumX = 0;
  let bodyCount = 0;
  let headSumX = 0;
  let headCount = 0;
  const upperCut = Math.floor(h * 0.42);
  for (let y = 0; y < h; y++) {
    const sy = minY + y;
    for (let x = 0; x < w; x++) {
      const sx = minX + x;
      if (viewRgba[(sy * size + sx) * 4 + 3] >= 40) {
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

  return { aspectRatio, symmetryScore, detailScore, headShiftX: headCx - bodyCx };
}

function classifyPanelsByGeometry(
  analyzed: Array<{
    aspectRatio: number;
    symmetryScore: number;
    detailScore: number;
    headShiftX: number;
  }>
): Array<{ slot: ViewSlot; confidence: number }> {
  const n = analyzed.length;
  if (n === 0) return [];
  if (n === 1) return [{ slot: 'front', confidence: 0.9 }];

  const maxAspect = Math.max(...analyzed.map((a) => a.aspectRatio), 0.01);
  const frontBackScores = analyzed.map(
    (a) => (a.aspectRatio / maxAspect) * 0.55 + a.symmetryScore * 0.45
  );
  const byWideDesc = analyzed
    .map((_, idx) => idx)
    .sort((i, j) => frontBackScores[j] - frontBackScores[i]);

  const assignments: Array<{ slot: ViewSlot; confidence: number }> = new Array(n);

  if (n === 2) {
    const [a, b] = byWideDesc;
    const aspectDiff = Math.abs(analyzed[a].aspectRatio - analyzed[b].aspectRatio);
    if (aspectDiff > 0.18 || frontBackScores[b] < 0.65) {
      assignments[a] = { slot: 'front', confidence: 0.86 };
      assignments[b] = {
        slot: analyzed[b].headShiftX >= 0 ? 'right' : 'left',
        confidence: 0.78,
      };
    } else {
      const frontIdx = analyzed[a].detailScore >= analyzed[b].detailScore ? a : b;
      const backIdx = frontIdx === a ? b : a;
      assignments[frontIdx] = { slot: 'front', confidence: 0.84 };
      assignments[backIdx] = { slot: 'back', confidence: 0.8 };
    }
    return assignments;
  }

  if (n === 3) {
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

  const wide1 = byWideDesc[0];
  const wide2 = byWideDesc[1];
  const frontIdx =
    analyzed[wide1].detailScore >= analyzed[wide2].detailScore ? wide1 : wide2;
  const backIdx = frontIdx === wide1 ? wide2 : wide1;
  assignments[frontIdx] = { slot: 'front', confidence: 0.9 };
  assignments[backIdx] = { slot: 'back', confidence: 0.86 };

  const rest = byWideDesc.slice(2);
  if (rest.length >= 2) {
    const p1 = rest[0];
    const p2 = rest[1];
    if (Math.abs(analyzed[p1].headShiftX - analyzed[p2].headShiftX) > 0.012) {
      const rightIdx = analyzed[p1].headShiftX > analyzed[p2].headShiftX ? p1 : p2;
      const leftIdx = rightIdx === p1 ? p2 : p1;
      assignments[leftIdx] = { slot: 'left', confidence: 0.82 };
      assignments[rightIdx] = { slot: 'right', confidence: 0.82 };
    } else {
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

function splitFixedGridCells(
  fgMask: Uint8Array,
  width: number,
  height: number,
  cols: number,
  rows: number
): Array<{ row: number; col: number; cellRect: Rect; artRect: Rect; captionRect: Rect | null }> {
  const cells: Array<{
    row: number;
    col: number;
    cellRect: Rect;
    artRect: Rect;
    captionRect: Rect | null;
  }> = [];
  const cellW = Math.floor(width / cols);
  const cellH = Math.floor(height / rows);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cellRect: Rect = {
        x: c * cellW,
        y: r * cellH,
        width: c === cols - 1 ? width - c * cellW : cellW,
        height: r === rows - 1 ? height - r * cellH : cellH,
      };
      const extracted = splitCellArtworkAndCaption(fgMask, width, cellRect, null, null);
      if (extracted.artRect) {
        cells.push({
          row: r,
          col: c,
          cellRect,
          artRect: extracted.artRect,
          captionRect: extracted.captionRect,
        });
      }
    }
  }
  return cells;
}

/**
 * Separates character artwork (top) and text caption strip (bottom) inside one grid cell.
 */
function splitCellArtworkAndCaption(
  fgMask: Uint8Array,
  imgW: number,
  cellRect: Rect,
  hintCaptionY0: number | null,
  hintCaptionY1: number | null
): { artRect: Rect | null; captionRect: Rect | null } {
  const rowCounts = new Uint32Array(cellRect.height);
  for (let y = 0; y < cellRect.height; y++) {
    const off = (cellRect.y + y) * imgW + cellRect.x;
    let c = 0;
    for (let x = 0; x < cellRect.width; x++) {
      c += fgMask[off + x];
    }
    rowCounts[y] = c;
  }

  const runs = findContiguousRuns(rowCounts, 0, 3, 2);
  if (runs.length === 0) {
    return { artRect: null, captionRect: null };
  }

  if (runs.length >= 2) {
    const last = runs[runs.length - 1];
    const prev = runs[runs.length - 2];
    const lastH = last[1] - last[0] + 1;
    const prevH = prev[1] - prev[0] + 1;
    // Detect bottom caption line if clearly shorter than artwork above
    if (lastH <= Math.max(32, Math.floor(cellRect.height * 0.22)) && prevH > lastH * 1.3) {
      const artRegion: Rect = {
        x: cellRect.x,
        y: cellRect.y + runs[0][0],
        width: cellRect.width,
        height: prev[1] - runs[0][0] + 1,
      };
      const capRegion: Rect = {
        x: cellRect.x,
        y: cellRect.y + last[0],
        width: cellRect.width,
        height: lastH,
      };
      return {
        artRect: tightCropMaskRect(fgMask, imgW, artRegion),
        captionRect: tightCropMaskRect(fgMask, imgW, capRegion),
      };
    }
  }

  // Fallback to row-level caption bounds if cell's own runs merged or lacked gap
  if (hintCaptionY0 !== null && hintCaptionY1 !== null && hintCaptionY0 > cellRect.y) {
    const artH = Math.max(1, hintCaptionY0 - cellRect.y - 1);
    const artRect = tightCropMaskRect(fgMask, imgW, {
      x: cellRect.x,
      y: cellRect.y,
      width: cellRect.width,
      height: artH,
    });
    const capRect = tightCropMaskRect(fgMask, imgW, {
      x: cellRect.x,
      y: hintCaptionY0,
      width: cellRect.width,
      height: Math.max(1, hintCaptionY1 - hintCaptionY0 + 1),
    });
    if (artRect) return { artRect, captionRect: capRect };
  }

  return {
    artRect: tightCropMaskRect(fgMask, imgW, cellRect),
    captionRect: null,
  };
}

/**
 * Splits a character turnaround sheet (single row, 2x2, or full multi-row grid like 4x5)
 * by finding white gutters between columns/rows, ignoring faint gray alignment guide lines,
 * slicing at white-gutter midpoints, and reading caption labels below each pose offline.
 */
export function splitCharacterSheetRgba(
  rawRgbaInput: Uint8ClampedArray,
  width: number,
  height: number,
  options: {
    layout?: SheetLayoutMode;
    autoRemoveBg?: boolean;
    targetSize?: number;
    stripShadows?: boolean;
    autoDeskew?: boolean;
    manualCutLines?: {
      rowCutsFrac?: number[];
      colCutsFrac?: number[];
    };
  } = {}
): SheetSplitResult {
  const autoRemoveBg = options.autoRemoveBg ?? true;
  const targetSize = options.targetSize ?? 256;
  const stripShadows = options.stripShadows ?? true;
  const { rgba: rawRgba, appliedAngleDeg: deskewAngleDeg } =
    options.autoDeskew !== false
      ? deskewSheetRgba(rawRgbaInput, width, height)
      : { rgba: rawRgbaInput, appliedAngleDeg: 0 };

  const lightSheet = isLightWhiteSheet(rawRgba, width, height);
  const fgMask = buildSheetForegroundMask(rawRgba, width, height, lightSheet);
  const layout = options.layout ?? 'auto';

  let rawCells: Array<{
    row: number;
    col: number;
    cellRect: Rect;
    artRect: Rect;
    captionRect: Rect | null;
  }> = [];
  let gridRows = 1;
  let gridCols = 1;
  let layoutDetected = 'Single pose';

  let detectedRowCutsFrac: number[] = [];
  let detectedColCutsFrac: number[] = [];

  if (
    options.manualCutLines?.rowCutsFrac?.length ||
    options.manualCutLines?.colCutsFrac?.length
  ) {
    const rBounds = [
      0,
      ...(options.manualCutLines.rowCutsFrac ?? [])
        .map((f) => Math.max(0.02, Math.min(0.98, f)))
        .sort((a, b) => a - b),
      1,
    ];
    const cBounds = [
      0,
      ...(options.manualCutLines.colCutsFrac ?? [])
        .map((f) => Math.max(0.02, Math.min(0.98, f)))
        .sort((a, b) => a - b),
      1,
    ];
    gridRows = rBounds.length - 1;
    gridCols = cBounds.length - 1;
    detectedRowCutsFrac = rBounds.slice(1, -1);
    detectedColCutsFrac = cBounds.slice(1, -1);

    for (let r = 0; r < gridRows; r++) {
      const y0 = Math.round(rBounds[r] * height);
      const y1 = Math.max(y0, Math.round(rBounds[r + 1] * height) - 1);
      for (let c = 0; c < gridCols; c++) {
        const x0 = Math.round(cBounds[c] * width);
        const x1 = Math.max(x0, Math.round(cBounds[c + 1] * width) - 1);
        const cellRect: Rect = {
          x: x0,
          y: y0,
          width: Math.max(1, x1 - x0 + 1),
          height: Math.max(1, y1 - y0 + 1),
        };
        const { artRect, captionRect } = splitCellArtworkAndCaption(
          fgMask,
          width,
          cellRect,
          null,
          null
        );
        if (artRect) {
          rawCells.push({ row: r, col: c, cellRect, artRect, captionRect });
        }
      }
    }
    layoutDetected = `Custom ${gridRows}x${gridCols} cut grid`;
  } else if (layout === 'row-2' || layout === 'row-3' || layout === 'row-4' || layout === 'grid-2x2') {
    gridCols = layout === 'row-2' || layout === 'grid-2x2' ? 2 : layout === 'row-3' ? 3 : 4;
    gridRows = layout === 'grid-2x2' ? 2 : 1;
    rawCells = splitFixedGridCells(fgMask, width, height, gridCols, gridRows);
    detectedRowCutsFrac = Array.from({ length: gridRows - 1 }, (_, i) => (i + 1) / gridRows);
    detectedColCutsFrac = Array.from({ length: gridCols - 1 }, (_, i) => (i + 1) / gridCols);
    layoutDetected =
      layout === 'grid-2x2' ? '2x2 character grid' : `${gridCols}-panel row`;
  } else {
    const { rowGroups, rowCuts } = detectGridRows(fgMask, width, height);
    const colCutsPerRow = detectGridColumnCuts(fgMask, width, rowGroups);
    gridRows = rowCuts.length;
    gridCols = Math.max(...colCutsPerRow.map((cols) => cols.length), 1);
    detectedRowCutsFrac = rowCuts.slice(1).map(([y0]) => Number((y0 / height).toFixed(4)));
    detectedColCutsFrac = (colCutsPerRow[0] ?? [])
      .slice(1)
      .map(([x0]) => Number((x0 / width).toFixed(4)));

    for (let r = 0; r < rowCuts.length; r++) {
      const [y0, y1] = rowCuts[r];
      const rg = rowGroups[r];
      const cols = colCutsPerRow[r];
      for (let c = 0; c < cols.length; c++) {
        const [x0, x1] = cols[c];
        const cellRect: Rect = {
          x: x0,
          y: y0,
          width: x1 - x0 + 1,
          height: y1 - y0 + 1,
        };
        const { artRect, captionRect } = splitCellArtworkAndCaption(
          fgMask,
          width,
          cellRect,
          rg.captionY0,
          rg.captionY1
        );
        if (artRect && artRect.width * artRect.height >= width * height * 0.002) {
          rawCells.push({ row: r, col: c, cellRect, artRect, captionRect });
        }
      }
    }

    // Fallback for seamless horizontal strips without empty vertical gaps
    if (rawCells.length <= 1) {
      const whole = tightCropMaskRect(fgMask, width, { x: 0, y: 0, width, height });
      if (whole && whole.width / Math.max(1, whole.height) >= 1.9) {
        const approxCount = whole.width / whole.height >= 2.8 ? 4 : 3;
        gridRows = 1;
        gridCols = approxCount;
        rawCells = splitFixedGridCells(fgMask, width, height, approxCount, 1);
        detectedColCutsFrac = Array.from({ length: approxCount - 1 }, (_, i) => (i + 1) / approxCount);
        layoutDetected = `${approxCount}-view turnaround strip`;
      } else {
        layoutDetected = 'Single pose';
      }
    } else {
      layoutDetected =
        gridRows >= 2
          ? `${gridRows}x${gridCols} grid (${rawCells.length} poses)`
          : `${rawCells.length}-panel turnaround sheet`;
    }
  }

  // Fallback cleaning if non-light background uses removeSolidBackground cleanly
  const preppedPanels = rawCells.map((cell) => {
    let viewRgba = lightSheet
      ? extractCleanedSquareView(
          rawRgba,
          width,
          height,
          cell.artRect,
          autoRemoveBg,
          targetSize
        )
      : (() => {
          const base = extractCleanedSquareView(
            rawRgba,
            width,
            height,
            cell.artRect,
            false,
            targetSize
          );
          return autoRemoveBg
            ? removeSolidBackground(base, targetSize, targetSize)
            : base;
        })();

    if (autoRemoveBg) {
      if (stripShadows) {
        viewRgba = stripFloorContactShadow(viewRgba, targetSize, targetSize);
      }
      viewRgba = removeEnclosedWhiteGapsRgba(viewRgba, targetSize, targetSize);
      viewRgba = defringeAlphaBordersRgba(viewRgba, targetSize, targetSize);
    }

    const features = analyzePanelFeatures(viewRgba, targetSize);
    const ocrText = cell.captionRect
      ? recognizeCaptionText(rawRgba, width, cell.captionRect)
      : '';
    const parsedCaption = parseSheetCaption(ocrText);

    return { cell, viewRgba, features, parsedCaption };
  });

  const hasOcrViews = preppedPanels.some(
    (p) => p.parsedCaption.slot !== null || p.parsedCaption.cleanLabel.length > 0
  );

  // Geometry fallback for captionless sheets
  const geoAssignments = classifyPanelsByGeometry(preppedPanels.map((p) => p.features));

  const panels: DetectedSheetPanel[] = [];
  const views: Partial<Record<ViewSlot, ViewImageData>> = {};
  const viewPriorities: Partial<Record<ViewSlot, number>> = {};
  const expressions: DetectedSheetPanel[] = [];
  const extraAngles: DetectedSheetPanel[] = [];

  for (let i = 0; i < preppedPanels.length; i++) {
    const { cell, viewRgba, features, parsedCaption } = preppedPanels[i];

    let assignedSlot: ViewSlot | null = parsedCaption.slot;
    let category: PanelCategory = parsedCaption.category;
    let confidence = parsedCaption.confidence;
    let label = parsedCaption.cleanLabel;

    if (!hasOcrViews || (!assignedSlot && category === 'other')) {
      // Only fall back to geometry slot if sheet has no captions OR this is an unlabeled view
      if (!parsedCaption.cleanLabel) {
        assignedSlot = geoAssignments[i]?.slot ?? 'front';
        category = 'core-view';
        confidence = geoAssignments[i]?.confidence ?? 0.75;
        label = assignedSlot.toUpperCase();
      }
    }

    const effectiveSlot: ViewSlot = assignedSlot ?? 'threeQuarter';
    const view: ViewImageData = {
      slot: effectiveSlot,
      width: targetSize,
      height: targetSize,
      rgba: viewRgba,
    };

    const panel: DetectedSheetPanel = {
      slot: effectiveSlot,
      assignedSlot,
      category,
      label: label || effectiveSlot.toUpperCase(),
      row: cell.row,
      col: cell.col,
      confidence,
      bbox: cell.artRect,
      aspectRatio: features.aspectRatio,
      symmetryScore: features.symmetryScore,
      detailScore: features.detailScore,
      view,
    };
    panels.push(panel);

    if (assignedSlot) {
      const priority =
        category === 'core-view' ? confidence + 1 : confidence;
      if ((viewPriorities[assignedSlot] ?? -1) < priority) {
        views[assignedSlot] = view;
        viewPriorities[assignedSlot] = priority;
      }
    }

    if (category === 'expression') {
      expressions.push(panel);
    } else if (category === 'angle-view' || category === 'closeup') {
      extraAngles.push(panel);
    }
  }

  // Ensure at least front exists if sheet only had unlabeled/angle panels
  if (!views.front && panels.length > 0) {
    views.front = panels[0].view;
  }

  // #4 & #5: Enrich front texture using detected CLOSE-UP and TOP-DOWN panels
  const closeupPanel = extraAngles.find((p) => p.category === 'closeup');
  if (closeupPanel && views.front) {
    views.front = blendCloseupDetailIntoFront(views.front, closeupPanel.view);
  }
  const topDownPanel = extraAngles.find((p) => /TOP[- ]DOWN/i.test(p.label));
  let enhancedViews: Partial<Record<ViewSlot, ViewImageData>> = views;
  if (topDownPanel) {
    enhancedViews = blendTopDownCrownIntoViews(enhancedViews, topDownPanel.view);
    enhancedViews = { ...enhancedViews, top: { ...topDownPanel.view, slot: 'top' } };
  }

  // #3: Mirror symmetry synthesis when one profile or back is missing
  const { views: completeViews, synthesizedSlots } = synthesizeMissingViews(enhancedViews);

  // #7: Detect crisp pixel-art sprite styling
  const leadView = completeViews.front ?? panels[0]?.view;
  const isPixelArt = leadView ? detectPixelArtStyle(leadView) : false;

  const detectedTraits: string[] = [];
  if (hasOcrViews) {
    layoutDetected = `${layoutDetected} · OCR labels`;
  }
  const coreCount = (['front', 'back', 'left', 'right'] as ViewSlot[]).filter(
    (s) => Boolean(completeViews[s])
  ).length;
  if (coreCount > 0) detectedTraits.push(`${coreCount} core views`);
  if (expressions.length > 0) detectedTraits.push(`${expressions.length} expressions`);
  if (extraAngles.length > 0) detectedTraits.push(`${extraAngles.length} extra angles`);
  if (synthesizedSlots.length > 0) detectedTraits.push(`mirrored ${synthesizedSlots.join('/')}`);
  if (isPixelArt) detectedTraits.push('Pixel-art sharp');
  if (deskewAngleDeg !== 0) detectedTraits.push(`deskewed ${deskewAngleDeg}°`);

  return {
    layoutDetected,
    gridRows,
    gridCols,
    panels,
    views: completeViews,
    expressions,
    extraAngles,
    detectedTraits,
    rowCutsFrac: detectedRowCutsFrac,
    colCutsFrac: detectedColCutsFrac,
    deskewAngleDeg,
    isPixelArt,
    synthesizedSlots,
  };
}

/**
 * #6 Multi-Character Sheet Batch Splitter:
 * When a multi-row sheet contains independent character turnarounds (each row having its own Front pose),
 * splits them into separate ready-to-rig character bundles.
 */
export function extractMultiCharacterSetsFromSheet(
  split: SheetSplitResult
): MultiCharacterSheetSet[] {
  const rowsMap = new Map<number, DetectedSheetPanel[]>();
  for (const p of split.panels) {
    const arr = rowsMap.get(p.row) ?? [];
    arr.push(p);
    rowsMap.set(p.row, arr);
  }

  const candidateRows: MultiCharacterSheetSet[] = [];
  for (const [rowIndex, rowPanels] of Array.from(rowsMap.entries()).sort((a, b) => a[0] - b[0])) {
    const rowViews: Partial<Record<ViewSlot, ViewImageData>> = {};
    for (const p of rowPanels) {
      if (p.assignedSlot && !rowViews[p.assignedSlot]) {
        rowViews[p.assignedSlot] = p.view;
      }
    }
    const coreKeys = (['front', 'back', 'left', 'right'] as ViewSlot[]).filter(
      (s) => Boolean(rowViews[s])
    );
    if (coreKeys.length >= 2 && rowViews.front) {
      const { views: filled } = synthesizeMissingViews(rowViews);
      candidateRows.push({
        title: `Character Row ${rowIndex + 1}`,
        rowIndex,
        views: filled,
        panels: rowPanels,
      });
    }
  }
  return candidateRows;
}

/**
 * Browser helper: decodes an uploaded sheet File into RGBA pixels (up to 1800px edge so caption text stays crisp)
 * and slices/classifies every grid pose + caption offline.
 */
export async function splitCharacterSheetFile(
  file: File,
  options: {
    layout?: SheetLayoutMode;
    autoRemoveBg?: boolean;
    targetSize?: number;
    stripShadows?: boolean;
    autoDeskew?: boolean;
    manualCutLines?: {
      rowCutsFrac?: number[];
      colCutsFrac?: number[];
    };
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

    const maxEdge = 1800;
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
