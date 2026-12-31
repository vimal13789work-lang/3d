import type {
  CharacterArchetype,
  CharacterProportionSliders,
  DetectedPartKind,
  DetectedPartSummary,
  EngineSculptOptions,
  RigDensity,
  ViewImageData,
  ViewSlot,
} from '../../types/model';
import {
  measureTightForeground,
  morphCloseMask,
  type TightFgBounds,
} from './contourMeshBuilder';
import { removeHorizontalGuideLines } from './imageUtils';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export interface SegmentedRegionMask {
  id: string;
  kind: DetectedPartKind;
  label: string;
  isExtra: boolean;
  boneName: string;
  /** Mask over grid (gw x gh) representing tight frontFg */
  mask: Uint8Array;
  gw: number;
  gh: number;
  /** Cell bounding box within (gw x gh) */
  minGx: number;
  maxGx: number;
  minGy: number;
  maxGy: number;
  /** Normalized world bounds relative to unit character [x: -aspect/2..+aspect/2, y: 0..1] */
  uvRect: { u0: number; u1: number; v0: number; v1: number };
  /** Depth multiplier & Z center relative to side worldD */
  depthScale: number;
  zCenterFrac: number;
  /** Smoothstep bone split Y boundaries in normalized height [0=bottom .. 1=top] */
  secondaryBone?: string;
  splitNormY?: number;
}

export interface CharacterSegmentationResult {
  gw: number;
  gh: number;
  frontFg: TightFgBounds;
  sideFg: TightFgBounds | null;
  worldW: number;
  worldH: number;
  worldD: number;
  neckY: number;
  waistY: number;
  torsoHalfW: number;
  armCenterX: number;
  hipCenterX: number;
  hasSeparatedLimbs: boolean;
  regions: SegmentedRegionMask[];
  summaries: DetectedPartSummary[];
}

interface PixelSampleGrid {
  gw: number;
  gh: number;
  alpha: Uint8Array;
  luma: Float32Array;
  r: Float32Array;
  g: Float32Array;
  b: Float32Array;
}

function sampleViewToGrid(
  view: ViewImageData,
  fg: TightFgBounds,
  gw: number,
  gh: number,
  flipX = false
): PixelSampleGrid {
  const alpha = new Uint8Array(gw * gh);
  const luma = new Float32Array(gw * gh);
  const r = new Float32Array(gw * gh);
  const g = new Float32Array(gw * gh);
  const b = new Float32Array(gw * gh);

  for (let gy = 0; gy < gh; gy++) {
    const sy = clamp(Math.floor(fg.minY + ((gy + 0.5) / gh) * fg.spanY), 0, view.height - 1);
    for (let gx = 0; gx < gw; gx++) {
      const tx = flipX ? (gw - 1 - gx + 0.5) / gw : (gx + 0.5) / gw;
      const sx = clamp(Math.floor(fg.minX + tx * fg.spanX), 0, view.width - 1);
      const i = (sy * view.width + sx) * 4;
      const p = gy * gw + gx;
      const a = view.rgba[i + 3];
      alpha[p] = a >= 36 ? 1 : 0;
      const rv = view.rgba[i];
      const gv = view.rgba[i + 1];
      const bv = view.rgba[i + 2];
      r[p] = rv;
      g[p] = gv;
      b[p] = bv;
      luma[p] = (0.299 * rv + 0.587 * gv + 0.114 * bv) / 255;
    }
  }

  return { gw, gh, alpha, luma, r, g, b };
}

function findHorizontalRuns(mask: Uint8Array, gw: number, y: number): Array<[number, number]> {
  const runs: Array<[number, number]> = [];
  let inRun = false;
  let start = 0;
  for (let x = 0; x < gw; x++) {
    const on = mask[y * gw + x] === 1;
    if (on && !inRun) {
      inRun = true;
      start = x;
    } else if (!on && inRun) {
      inRun = false;
      runs.push([start, x - 1]);
    }
  }
  if (inRun) runs.push([start, gw - 1]);
  return runs;
}

function extractConnectedComponents(
  mask: Uint8Array,
  gw: number,
  gh: number,
  yMin: number,
  yMax: number
): Array<{ cells: number[]; minX: number; maxX: number; minY: number; maxY: number }> {
  const visited = new Uint8Array(gw * gh);
  const comps: Array<{ cells: number[]; minX: number; maxX: number; minY: number; maxY: number }> = [];
  const queue = new Int32Array(gw * gh);

  for (let y = Math.max(0, yMin); y <= Math.min(gh - 1, yMax); y++) {
    for (let x = 0; x < gw; x++) {
      const start = y * gw + x;
      if (!mask[start] || visited[start]) continue;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;
      const cells: number[] = [];
      let minX = gw,
        maxX = -1,
        minY = gh,
        maxY = -1;

      while (head < tail) {
        const p = queue[head++];
        cells.push(p);
        const cx = p % gw;
        const cy = (p - cx) / gw;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        const push = (nx: number, ny: number) => {
          if (nx < 0 || nx >= gw || ny < yMin || ny > yMax) return;
          const np = ny * gw + nx;
          if (!visited[np] && mask[np]) {
            visited[np] = 1;
            queue[tail++] = np;
          }
        };
        push(cx - 1, cy);
        push(cx + 1, cy);
        push(cx, cy - 1);
        push(cx, cy + 1);
      }
      comps.push({ cells, minX, maxX, minY, maxY });
    }
  }
  return comps;
}

function finalizeRegion(
  id: string,
  kind: DetectedPartKind,
  label: string,
  isExtra: boolean,
  boneName: string,
  mask: Uint8Array,
  gw: number,
  gh: number,
  frontFg: TightFgBounds,
  depthScale: number,
  zCenterFrac = 0,
  secondaryBone?: string,
  splitNormY?: number
): SegmentedRegionMask | null {
  let minGx = gw;
  let maxGx = -1;
  let minGy = gh;
  let maxGy = -1;
  let count = 0;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      if (mask[y * gw + x]) {
        count++;
        if (x < minGx) minGx = x;
        if (x > maxGx) maxGx = x;
        if (y < minGy) minGy = y;
        if (y > maxGy) maxGy = y;
      }
    }
  }
  if (count < 4 || maxGx < minGx || maxGy < minGy) return null;

  const u0 = frontFg.u0 + (minGx / gw) * (frontFg.u1 - frontFg.u0);
  const u1 = frontFg.u0 + ((maxGx + 1) / gw) * (frontFg.u1 - frontFg.u0);
  const v0 = frontFg.v0 + (minGy / gh) * (frontFg.v1 - frontFg.v0);
  const v1 = frontFg.v0 + ((maxGy + 1) / gh) * (frontFg.v1 - frontFg.v0);

  return {
    id,
    kind,
    label,
    isExtra,
    boneName,
    mask,
    gw,
    gh,
    minGx,
    maxGx,
    minGy,
    maxGy,
    uvRect: { u0, u1, v0, v1 },
    depthScale,
    zCenterFrac,
    secondaryBone,
    splitNormY,
  };
}

/**
 * Semantic 2D Multi-View Part & Extra-Accessory Segmenter:
 * Isolates Head, Torso, Left/Right Arms, Left/Right Legs, and protruding Extras
 * (Antenna, Ears, Hat/Crown, Backpack/Jetpack, Cape, Tail, Skirt, Held Prop)
 * with each component's real aspect ratio before 3D miniature sculpting.
 */
export function segmentCharacterViews(
  views: Partial<Record<ViewSlot, ViewImageData>>,
  options: {
    archetype?: CharacterArchetype;
    rigDensity?: RigDensity;
    proportions?: Partial<CharacterProportionSliders>;
    holeFill?: boolean;
    sculptOptions?: EngineSculptOptions;
  } = {}
): CharacterSegmentationResult {
  const gw = 56;
  const gh = 84;
  const archetype = options.archetype ?? 'humanoid';
  const rigDensity = options.rigDensity ?? '11-bone';
  const holeFill = options.holeFill ?? true;
  const torsoWidth = options.proportions?.torsoWidth ?? 1.0;

  const rawFront = views.front ?? views.back ?? views.left ?? views.right;
  const frontView = rawFront
    ? {
        ...rawFront,
        rgba: removeHorizontalGuideLines(rawFront.rgba, rawFront.width, rawFront.height),
      }
    : undefined;
  const backView = views.back
    ? { ...views.back, rgba: removeHorizontalGuideLines(views.back.rgba, views.back.width, views.back.height) }
    : frontView;
  const leftView = views.left
    ? { ...views.left, rgba: removeHorizontalGuideLines(views.left.rgba, views.left.width, views.left.height) }
    : undefined;
  const rightView = views.right
    ? { ...views.right, rgba: removeHorizontalGuideLines(views.right.rgba, views.right.width, views.right.height) }
    : undefined;

  const frontFg = measureTightForeground(frontView);
  const leftFg = leftView ? measureTightForeground(leftView) : null;
  const rightFg = rightView ? measureTightForeground(rightView) : null;
  const sideFg = leftFg ?? rightFg;

  const frontAspect = clamp(frontFg.aspect, 0.2, 1.45);
  const sideAspect = sideFg
    ? clamp(sideFg.aspect, 0.16, 1.2)
    : clamp(frontAspect * 0.58, 0.18, 0.65);

  const worldH = 1.6;
  const worldW = worldH * frontAspect * torsoWidth;
  const worldD = worldH * sideAspect;

  const emptySample = (): PixelSampleGrid => ({
    gw,
    gh,
    alpha: new Uint8Array(gw * gh).fill(1),
    luma: new Float32Array(gw * gh).fill(0.5),
    r: new Float32Array(gw * gh).fill(180),
    g: new Float32Array(gw * gh).fill(180),
    b: new Float32Array(gw * gh).fill(180),
  });

  const frontGrid = frontView ? sampleViewToGrid(frontView, frontFg, gw, gh, false) : emptySample();
  let solidMask: Uint8Array = new Uint8Array(frontGrid.alpha);
  if (holeFill) {
    solidMask = morphCloseMask(solidMask, gw, gh);
  }
  const hasAny = solidMask.some((v) => v === 1);
  if (!hasAny) solidMask.fill(1);

  const rowMinX = new Int32Array(gh).fill(gw);
  const rowMaxX = new Int32Array(gh).fill(-1);
  const rowCounts = new Int32Array(gh);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      if (solidMask[y * gw + x]) {
        rowCounts[y]++;
        if (x < rowMinX[y]) rowMinX[y] = x;
        if (x > rowMaxX[y]) rowMaxX[y] = x;
      }
    }
  }

  // 1. Crown / Head Protrusion Detection (Antenna, Ears, Horns, Hat/Plume)
  const skullSampleY0 = Math.floor(gh * 0.18);
  const skullSampleY1 = Math.floor(gh * 0.32);
  let skullMaxW = 0;
  for (let y = skullSampleY0; y <= skullSampleY1; y++) {
    if (rowMaxX[y] >= rowMinX[y]) {
      skullMaxW = Math.max(skullMaxW, rowMaxX[y] - rowMinX[y] + 1);
    }
  }
  let crownCutY = 0;
  for (let y = 0; y < Math.floor(gh * 0.18); y++) {
    const span = rowMaxX[y] >= rowMinX[y] ? rowMaxX[y] - rowMinX[y] + 1 : 0;
    const runs = findHorizontalRuns(solidMask, gw, y);
    if (skullMaxW > 6 && (span < skullMaxW * 0.44 || runs.length >= 2)) {
      crownCutY = y + 1;
    } else if (y > 2) {
      break;
    }
  }

  const headStartY = crownCutY;

  // 2. Locate Neck Pinch Row
  const neckSearch0 = Math.max(headStartY + 5, Math.floor(gh * 0.24));
  const neckSearch1 = Math.floor(gh * 0.52);
  let neckRow = Math.floor(gh * 0.4);
  let bestNeckScore = Infinity;
  const idealNeck = gh * 0.4;
  for (let y = neckSearch0; y <= neckSearch1; y++) {
    const span = rowMaxX[y] >= rowMinX[y] ? rowMaxX[y] - rowMinX[y] + 1 : gw;
    const gapPenalty = findHorizontalRuns(solidMask, gw, y).length > 1 ? 6 : 0;
    const score = span + gapPenalty + Math.abs(y - idealNeck) * 0.22;
    if (score < bestNeckScore) {
      bestNeckScore = score;
      neckRow = y;
    }
  }

  // Estimate true anatomical centerline spineX from skull & upper chest rows (robust to held props)
  let spineSum = 0;
  let spineCnt = 0;
  for (let y = skullSampleY0; y <= skullSampleY1; y++) {
    if (rowMaxX[y] >= rowMinX[y]) {
      spineSum += (rowMinX[y] + rowMaxX[y]) * 0.5;
      spineCnt++;
    }
  }
  const midX =
    spineCnt > 0
      ? clamp(Math.round(spineSum / spineCnt), Math.floor(gw * 0.25), Math.floor(gw * 0.75))
      : Math.floor(gw * 0.5);

  // 3. Locate Leg Split Row (True Crotch air-gap with NO center run spanning midX, OR dark crotch seam)
  const legSearch0 = Math.max(neckRow + 6, Math.floor(gh * 0.56));
  const legSearch1 = Math.floor(gh * 0.92);
  let firstAirGapLegY = -1;
  let airGapLegRows = 0;
  for (let y = legSearch0; y <= legSearch1; y++) {
    const runs = findHorizontalRuns(solidMask, gw, y);
    const hasCenterCrossingRun = runs.some((r) => r[0] < midX - 1 && r[1] > midX + 1);
    const hasLeftRun = runs.some((r) => r[0] < midX - 2 && r[1] <= midX + 1);
    const hasRightRun = runs.some((r) => r[0] >= midX - 1 && r[1] > midX + 2);
    if (!hasCenterCrossingRun && runs.length >= 2 && hasLeftRun && hasRightRun) {
      if (firstAirGapLegY === -1) firstAirGapLegY = y;
      airGapLegRows++;
    }
  }

  let inkSplitLegRows = 0;
  let firstInkLegY = -1;
  const legSeamXByRow = new Int32Array(gh).fill(midX);
  for (let y = legSearch0; y <= legSearch1; y++) {
    let bestC = midX;
    let bestDark = Infinity;
    for (let cx = Math.max(1, midX - 4); cx <= Math.min(gw - 2, midX + 4); cx++) {
      const p = y * gw + cx;
      if (!solidMask[p]) continue;
      const l = frontGrid.luma[p];
      if (l < bestDark) {
        bestDark = l;
        bestC = cx;
      }
    }
    if (bestDark < 0.22) {
      legSeamXByRow[y] = bestC;
      if (firstInkLegY === -1) firstInkLegY = y;
      inkSplitLegRows++;
    }
  }

  const hasSeparatedLegs =
    archetype !== 'drone' && (airGapLegRows >= 3 || inkSplitLegRows >= 5);

  const waistRow =
    airGapLegRows >= 3
      ? Math.max(neckRow + 6, firstAirGapLegY - 1)
      : inkSplitLegRows >= 5
      ? Math.max(neckRow + 6, firstInkLegY)
      : Math.floor(gh * 0.72);

  // 4. Separate Left Arm, Torso, and Right Arm across [neckRow .. waistRow + 6%]
  const armEndY = Math.min(gh - 4, waistRow + Math.floor(gh * 0.08));
  const torsoLeftCol = new Int32Array(gh).fill(0);
  const torsoRightCol = new Int32Array(gh).fill(gw - 1);

  // Measure median torso core RGB inside [midX - 5 .. midX + 5]
  let coreRSum = 0,
    coreGSum = 0,
    coreBSum = 0,
    coreCnt = 0;
  for (let y = neckRow + 2; y <= Math.min(waistRow, armEndY); y++) {
    for (let x = Math.max(0, midX - 5); x <= Math.min(gw - 1, midX + 5); x++) {
      const p = y * gw + x;
      if (solidMask[p]) {
        coreRSum += frontGrid.r[p];
        coreGSum += frontGrid.g[p];
        coreBSum += frontGrid.b[p];
        coreCnt++;
      }
    }
  }
  const coreR = coreCnt > 0 ? coreRSum / coreCnt : 128;
  const coreG = coreCnt > 0 ? coreGSum / coreCnt : 128;
  const coreB = coreCnt > 0 ? coreBSum / coreCnt : 128;

  let airArmRows = 0;
  let seamArmRows = 0;
  const rowHasArmSplit = new Uint8Array(gh);

  for (let y = neckRow; y <= armEndY; y++) {
    const runs = findHorizontalRuns(solidMask, gw, y);
    if (runs.length === 0) continue;

    // Locate center torso run containing midX (or closest to midX)
    const centerRun =
      runs.find((r) => r[0] <= midX && r[1] >= midX) ??
      runs.slice().sort((a, b) => Math.abs((a[0] + a[1]) / 2 - midX) - Math.abs((b[0] + b[1]) / 2 - midX))[0];

    const hasOuterLeftAirArm = runs.some((r) => r[1] < centerRun[0] - 1);
    const hasOuterRightAirArm = runs.some((r) => r[0] > centerRun[1] + 1);

    if (hasOuterLeftAirArm || hasOuterRightAirArm) {
      torsoLeftCol[y] = centerRun[0];
      torsoRightCol[y] = centerRun[1];
      airArmRows++;
      rowHasArmSplit[y] = 1;
      continue;
    }

    // Check if arms press tightly against ribs with dark outline seam or color change
    const runSpan = centerRun[1] - centerRun[0] + 1;
    if (runSpan >= Math.floor(gw * 0.54)) {
      const scanMinL = Math.max(centerRun[0] + 2, midX - Math.floor(gw * 0.34));
      const scanMaxL = Math.max(scanMinL, midX - Math.max(4, Math.floor(gw * 0.17)));
      let cutL = -1;
      let bestScoreL = 0;
      for (let x = scanMaxL; x >= scanMinL; x--) {
        const p = y * gw + x;
        const seamScore =
          (frontGrid.luma[p] < 0.24 ? 1.4 : 0) +
          Math.abs(frontGrid.luma[p - 1] - frontGrid.luma[p + 1]) * 1.2 +
          (Math.hypot(frontGrid.r[p] - coreR, frontGrid.g[p] - coreG, frontGrid.b[p] - coreB) > 65 ? 0.65 : 0);
        if (seamScore > 1.05 && seamScore > bestScoreL) {
          bestScoreL = seamScore;
          cutL = x;
        }
      }

      const scanMinR = midX + Math.max(4, Math.floor(gw * 0.17));
      const scanMaxR = Math.min(centerRun[1] - 2, midX + Math.floor(gw * 0.34));
      let cutR = -1;
      let bestScoreR = 0;
      for (let x = scanMinR; x <= scanMaxR; x++) {
        const p = y * gw + x;
        const seamScore =
          (frontGrid.luma[p] < 0.24 ? 1.4 : 0) +
          Math.abs(frontGrid.luma[p - 1] - frontGrid.luma[p + 1]) * 1.2 +
          (Math.hypot(frontGrid.r[p] - coreR, frontGrid.g[p] - coreG, frontGrid.b[p] - coreB) > 65 ? 0.65 : 0);
        if (seamScore > 1.05 && seamScore > bestScoreR) {
          bestScoreR = seamScore;
          cutR = x;
        }
      }

      if (cutL !== -1 && cutR !== -1) {
        torsoLeftCol[y] = cutL + 1;
        torsoRightCol[y] = cutR - 1;
        seamArmRows++;
        rowHasArmSplit[y] = 1;
      } else {
        torsoLeftCol[y] = centerRun[0];
        torsoRightCol[y] = centerRun[1];
      }
    } else {
      torsoLeftCol[y] = centerRun[0];
      torsoRightCol[y] = centerRun[1];
    }
  }

  const hasSeparatedArms =
    archetype !== 'drone' && (airArmRows >= 3 || seamArmRows >= 4);

  // Fill smooth fallback columns on shoulder/torso rows without explicit arm gaps when arms ARE separated
  if (hasSeparatedArms) {
    const lVals: number[] = [];
    const rVals: number[] = [];
    for (let y = neckRow + 1; y <= armEndY; y++) {
      if (rowHasArmSplit[y]) {
        lVals.push(torsoLeftCol[y]);
        rVals.push(torsoRightCol[y]);
      }
    }
    lVals.sort((a, b) => a - b);
    rVals.sort((a, b) => a - b);
    const medL = lVals.length > 0 ? lVals[Math.floor(lVals.length * 0.5)] : Math.floor(gw * 0.28);
    const medR = rVals.length > 0 ? rVals[Math.floor(rVals.length * 0.5)] : Math.floor(gw * 0.72);
    for (let y = neckRow; y <= armEndY; y++) {
      if (!rowHasArmSplit[y]) {
        torsoLeftCol[y] = Math.max(torsoLeftCol[y], medL);
        torsoRightCol[y] = Math.min(torsoRightCol[y], medR);
      }
    }
  }

  // 5. Build Exclusive Per-Part Binary Masks
  const headMask = new Uint8Array(gw * gh);
  const torsoMask = new Uint8Array(gw * gh);
  const armLMask = new Uint8Array(gw * gh);
  const armRMask = new Uint8Array(gw * gh);
  const legLMask = new Uint8Array(gw * gh);
  const legRMask = new Uint8Array(gw * gh);

  for (let y = headStartY; y < neckRow; y++) {
    for (let x = 0; x < gw; x++) {
      if (solidMask[y * gw + x]) headMask[y * gw + x] = 1;
    }
  }

  const legStartY = hasSeparatedLegs ? waistRow : armEndY + 1;
  for (let y = neckRow; y < legStartY; y++) {
    for (let x = 0; x < gw; x++) {
      const p = y * gw + x;
      if (!solidMask[p]) continue;
      if (hasSeparatedArms && y <= armEndY) {
        if (x < torsoLeftCol[y]) {
          armLMask[p] = 1;
        } else if (x > torsoRightCol[y]) {
          armRMask[p] = 1;
        } else {
          torsoMask[p] = 1;
        }
      } else {
        torsoMask[p] = 1;
      }
    }
  }

  for (let y = legStartY; y < gh; y++) {
    const splitC = legSeamXByRow[y] || midX;
    for (let x = 0; x < gw; x++) {
      const p = y * gw + x;
      if (!solidMask[p]) continue;
      if (hasSeparatedLegs) {
        if (x < splitC) legLMask[p] = 1;
        else if (x > splitC || !inkSplitLegRows) legRMask[p] = 1;
      } else {
        torsoMask[p] = 1;
      }
    }
  }

  const regions: SegmentedRegionMask[] = [];

  // Core anatomical parts
  const headReg = finalizeRegion(
    'head',
    'head',
    'Head',
    false,
    'Head',
    headMask,
    gw,
    gh,
    frontFg,
    0.92,
    0
  );
  if (headReg) regions.push(headReg);

  const torsoReg = finalizeRegion(
    'torso',
    'torso',
    'Torso',
    false,
    'Torso',
    torsoMask,
    gw,
    gh,
    frontFg,
    0.94,
    0,
    'Hips',
    1 - waistRow / gh
  );
  if (torsoReg) regions.push(torsoReg);

  const armUpperJointL = 'ArmL';
  const armLowerJointL = rigDensity === '7-bone' || archetype !== 'humanoid' ? 'ArmL' : 'ForearmL';
  const armUpperJointR = archetype !== 'humanoid' || rigDensity === '7-bone' ? 'ArmR' : 'ArmR';
  const armLowerJointR = rigDensity === '7-bone' || archetype !== 'humanoid' ? 'ArmR' : 'ForearmR';

  const armMidNormY = 1 - ((neckRow + armEndY) * 0.5) / gh;
  const kneeNormY = 1 - ((waistRow + gh) * 0.5) / gh;

  if (hasSeparatedArms) {
    const rArmL = finalizeRegion(
      'armL',
      'armL',
      'Left Arm',
      false,
      armUpperJointL,
      armLMask,
      gw,
      gh,
      frontFg,
      0.46,
      0,
      armLowerJointL,
      armMidNormY
    );
    const rArmR = finalizeRegion(
      'armR',
      'armR',
      'Right Arm',
      false,
      armUpperJointR,
      armRMask,
      gw,
      gh,
      frontFg,
      0.46,
      0,
      armLowerJointR,
      armMidNormY
    );
    if (rArmL) regions.push(rArmL);
    if (rArmR) regions.push(rArmR);
  }

  if (hasSeparatedLegs) {
    const rLegL = finalizeRegion(
      'legL',
      'legL',
      'Left Leg',
      false,
      'LegL',
      legLMask,
      gw,
      gh,
      frontFg,
      0.66,
      0.04,
      rigDensity === '7-bone' ? 'LegL' : 'ShinL',
      kneeNormY
    );
    const rLegR = finalizeRegion(
      'legR',
      'legR',
      'Right Leg',
      false,
      'LegR',
      legRMask,
      gw,
      gh,
      frontFg,
      0.66,
      0.04,
      rigDensity === '7-bone' ? 'LegR' : 'ShinR',
      kneeNormY
    );
    if (rLegL) regions.push(rLegL);
    if (rLegR) regions.push(rLegR);
  }

  // 6. Extra Parts & Accessories Detector
  // A) Crown extras (Antenna, Ears, Hat)
  if (crownCutY > 0) {
    const crownComps = extractConnectedComponents(solidMask, gw, gh, 0, crownCutY - 1);
    const leftComp = crownComps.filter((c) => (c.minX + c.maxX) * 0.5 < midX - 2);
    const rightComp = crownComps.filter((c) => (c.minX + c.maxX) * 0.5 > midX + 2);

    if (leftComp.length > 0 && rightComp.length > 0) {
      const earMask = new Uint8Array(gw * gh);
      for (const c of crownComps) for (const p of c.cells) earMask[p] = 1;
      const earReg = finalizeRegion(
        'extra-ears',
        'ears',
        'Ears / Horns',
        true,
        'Head',
        earMask,
        gw,
        gh,
        frontFg,
        0.38,
        0
      );
      if (earReg) regions.push(earReg);
    } else if (crownComps.length >= 1) {
      const topMask = new Uint8Array(gw * gh);
      let minX = gw,
        maxX = -1;
      for (const c of crownComps) {
        for (const p of c.cells) topMask[p] = 1;
        minX = Math.min(minX, c.minX);
        maxX = Math.max(maxX, c.maxX);
      }
      const span = maxX - minX + 1;
      const isNarrowAntenna = span <= Math.max(5, skullMaxW * 0.24);
      const topReg = finalizeRegion(
        isNarrowAntenna ? 'extra-antenna' : 'extra-hat',
        isNarrowAntenna ? 'antenna' : 'hat',
        isNarrowAntenna ? 'Antenna / Spire' : 'Hat / Crest',
        true,
        'Head',
        topMask,
        gw,
        gh,
        frontFg,
        isNarrowAntenna ? 0.28 : 0.72,
        0
      );
      if (topReg) regions.push(topReg);
    }
  }

  // B) Side-profile rear extras (Backpack / Jetpack / Cape / Tail)
  const sideView = leftView ?? rightView;
  if (sideView && sideFg) {
    const sGrid = sampleViewToGrid(sideView, sideFg, gw, gh, sideFg.facingSign < 0);
    // Measure torso spine front-to-back X centroid in side view (remember facing +X = right, rear = -X left!)
    let headCenterSideX = 0;
    let headCntSide = 0;
    for (let y = headStartY; y < neckRow; y++) {
      for (let x = 0; x < gw; x++) {
        if (sGrid.alpha[y * gw + x]) {
          headCenterSideX += x;
          headCntSide++;
        }
      }
    }
    const headMidSide = headCntSide > 0 ? headCenterSideX / headCntSide : gw * 0.52;
    const rearThresholdX = Math.max(2, Math.floor(headMidSide - gw * 0.22));
    let rearChestCells = 0;
    let rearLowCells = 0;
    let rearCapeRows = 0;

    for (let y = neckRow; y < Math.floor(gh * 0.88); y++) {
      let rowRear = 0;
      for (let x = 0; x < rearThresholdX; x++) {
        if (sGrid.alpha[y * gw + x]) rowRear++;
      }
      if (rowRear >= 2) {
        if (y <= waistRow) rearChestCells += rowRear;
        else rearLowCells += rowRear;
        if (y > neckRow + 2 && y < Math.floor(gh * 0.84)) rearCapeRows++;
      }
    }

    if (archetype === 'pet' && rearLowCells >= 6) {
      const tailMask = new Uint8Array(gw * gh);
      const tY0 = Math.max(neckRow + 2, waistRow - 4);
      const tY1 = Math.min(gh - 4, waistRow + 10);
      for (let y = tY0; y <= tY1; y++) {
        for (let x = Math.max(1, midX - 4); x <= Math.min(gw - 2, midX + 4); x++) {
          tailMask[y * gw + x] = 1;
        }
      }
      const tailReg = finalizeRegion(
        'extra-tail',
        'tail',
        'Tail',
        true,
        'Torso',
        tailMask,
        gw,
        gh,
        frontFg,
        0.34,
        -0.46
      );
      if (tailReg) regions.push(tailReg);
    } else if (rearCapeRows >= Math.floor((waistRow - neckRow) * 1.15) && rearLowCells >= 8) {
      const capeMask = new Uint8Array(gw * gh);
      for (let y = neckRow + 2; y <= Math.min(gh - 6, waistRow + 14); y++) {
        const l = Math.max(2, torsoLeftCol[Math.min(y, armEndY)] || Math.floor(gw * 0.24));
        const r = Math.min(gw - 3, torsoRightCol[Math.min(y, armEndY)] || Math.floor(gw * 0.76));
        for (let x = l; x <= r; x++) capeMask[y * gw + x] = 1;
      }
      const capeReg = finalizeRegion(
        'extra-cape',
        'cape',
        'Cape / Cloak',
        true,
        'Torso',
        capeMask,
        gw,
        gh,
        frontFg,
        0.18,
        -0.45
      );
      if (capeReg) regions.push(capeReg);
    } else if (rearChestCells >= 12) {
      const packMask = new Uint8Array(gw * gh);
      for (let y = neckRow + 2; y <= Math.min(waistRow, neckRow + Math.floor((waistRow - neckRow) * 0.72)); y++) {
        const l = Math.max(4, Math.floor(gw * 0.34));
        const r = Math.min(gw - 5, Math.floor(gw * 0.66));
        for (let x = l; x <= r; x++) packMask[y * gw + x] = 1;
      }
      const packReg = finalizeRegion(
        'extra-backpack',
        'backpack',
        'Backpack / Jetpack',
        true,
        'Torso',
        packMask,
        gw,
        gh,
        frontFg,
        0.32,
        -0.44
      );
      if (packReg) regions.push(packReg);
    }
  }

  // C) Asymmetric Held Prop / Weapon check beyond hand span
  if (hasSeparatedArms) {
    let minArmLX = gw,
      maxArmRX = -1;
    for (let y = neckRow; y <= armEndY; y++) {
      for (let x = 0; x < gw; x++) {
        if (armLMask[y * gw + x] && x < minArmLX) minArmLX = x;
        if (armRMask[y * gw + x] && x > maxArmRX) maxArmRX = x;
      }
    }
    const leftExt = midX - minArmLX;
    const rightExt = maxArmRX - midX;
    if (rightExt > leftExt + Math.max(5, gw * 0.14)) {
      const propMask = new Uint8Array(gw * gh);
      const cutX = Math.min(gw - 3, midX + leftExt + 2);
      for (let y = neckRow; y <= Math.min(gh - 2, armEndY + 6); y++) {
        for (let x = cutX; x < gw; x++) {
          if (armRMask[y * gw + x]) {
            armRMask[y * gw + x] = 0;
            propMask[y * gw + x] = 1;
          }
        }
      }
      const propReg = finalizeRegion(
        'extra-prop',
        'prop',
        'Held Prop / Gear',
        true,
        armLowerJointR,
        propMask,
        gw,
        gh,
        frontFg,
        0.24,
        0.18
      );
      if (propReg) {
        regions.push(propReg);
        const armRIdx = regions.findIndex((r) => r.kind === 'armR');
        if (armRIdx !== -1) {
          const refreshed = finalizeRegion(
            'armR',
            'armR',
            'Right Arm',
            false,
            armUpperJointR,
            armRMask,
            gw,
            gh,
            frontFg,
            0.46,
            0,
            armLowerJointR,
            armMidNormY
          );
          if (refreshed) regions[armRIdx] = refreshed;
          else regions.splice(armRIdx, 1);
        }
      }
    }
  }

  // D) Tabletop Miniature Podium Base Detector (Circular base stand at bottom)
  let baseRows = 0;
  let bMinX = gw,
    bMaxX = -1;
  for (let y = Math.floor(gh * 0.90); y < gh; y++) {
    let rowOn = 0;
    for (let x = 0; x < gw; x++) {
      if (solidMask[y * gw + x]) {
        rowOn++;
        if (x < bMinX) bMinX = x;
        if (x > bMaxX) bMaxX = x;
      }
    }
    if (rowOn >= Math.floor(gw * 0.35)) baseRows++;
  }
  if (baseRows >= 2 && bMaxX > bMinX) {
    const baseMask = new Uint8Array(gw * gh);
    const by0 = Math.floor(gh * 0.90);
    for (let y = by0; y < gh; y++) {
      for (let x = bMinX; x <= bMaxX; x++) {
        baseMask[y * gw + x] = 1;
      }
    }
    const baseReg = finalizeRegion(
      'extra-base',
      'prop',
      'Miniature Base Stand',
      true,
      'Hips',
      baseMask,
      gw,
      gh,
      frontFg,
      0.98,
      0
    );
    if (baseReg) regions.push(baseReg);
  }

  const overrides = options.sculptOptions?.partOverrides;
  let finalRegions = regions;
  if (overrides) {
    finalRegions = regions.filter((r) => {
      let key = 'extras';
      if (r.kind === 'head') key = 'head';
      else if (r.kind === 'torso') key = 'torso';
      else if (r.kind === 'armL' || r.kind === 'armR') key = 'arms';
      else if (r.kind === 'legL' || r.kind === 'legR') key = 'legs';
      else if (r.id === 'extra-base') key = 'base';
      const ov = overrides[key];
      if (ov && ov.enabled === false) return false;
      return true;
    }).map((r) => {
      let key = 'extras';
      if (r.kind === 'head') key = 'head';
      else if (r.kind === 'torso') key = 'torso';
      else if (r.kind === 'armL' || r.kind === 'armR') key = 'arms';
      else if (r.kind === 'legL' || r.kind === 'legR') key = 'legs';
      else if (r.id === 'extra-base') key = 'base';
      const ov = overrides[key];
      if (ov && ov.scale !== undefined) {
        return { ...r, depthScale: r.depthScale * ov.scale };
      }
      return r;
    });
  }

  // Estimate structural measurements for skeleton placement
  const torsoBounds = finalRegions.find((r) => r.kind === 'torso') ?? finalRegions[0];
  const torsoCols = torsoBounds ? torsoBounds.maxGx - torsoBounds.minGx + 1 : gw * 0.45;
  const torsoHalfW = clamp((torsoCols / gw) * worldW * 0.5, worldW * 0.14, worldW * 0.46);

  const armLReg = finalRegions.find((r) => r.kind === 'armL');
  const armRReg = finalRegions.find((r) => r.kind === 'armR');
  const armCenterX = armLReg && armRReg
    ? Math.max(
        torsoHalfW * 0.9,
        (((armRReg.minGx + armRReg.maxGx) * 0.5) / gw - 0.5) * worldW
      )
    : Math.min(worldW * 0.42, torsoHalfW * 1.08);

  const legLReg = finalRegions.find((r) => r.kind === 'legL');
  const legRReg = finalRegions.find((r) => r.kind === 'legR');
  const hipCenterX = legLReg && legRReg
    ? Math.max(
        worldW * 0.08,
        (((legRReg.minGx + legRReg.maxGx) * 0.5) / gw - 0.5) * worldW
      )
    : Math.min(worldW * 0.26, torsoHalfW * 0.52);

  const summaries: DetectedPartSummary[] = finalRegions.map((r) => {
    const wFrac = Number(((r.maxGx - r.minGx + 1) / gw).toFixed(3));
    const hFrac = Number(((r.maxGy - r.minGy + 1) / gh).toFixed(3));
    const dFrac = Number(r.depthScale.toFixed(2));
    const partWorldW = wFrac * worldW;
    const partWorldH = hFrac * worldH;
    return {
      id: r.id,
      kind: r.kind,
      label: r.label,
      isExtra: r.isExtra,
      boneName: r.boneName,
      widthFrac: wFrac,
      heightFrac: hFrac,
      depthFrac: dFrac,
      aspectRatio: Number((partWorldW / Math.max(0.02, partWorldH)).toFixed(2)),
      boundsUv: {
        u0: Number(r.uvRect.u0.toFixed(3)),
        u1: Number(r.uvRect.u1.toFixed(3)),
        v0: Number(r.uvRect.v0.toFixed(3)),
        v1: Number(r.uvRect.v1.toFixed(3)),
      },
    };
  });

  // Reference backView to preserve clean TypeScript strict check
  void backView;

  return {
    gw,
    gh,
    frontFg,
    sideFg,
    worldW,
    worldH,
    worldD,
    neckY: (1 - neckRow / gh) * worldH,
    waistY: (1 - waistRow / gh) * worldH,
    torsoHalfW,
    armCenterX,
    hipCenterX,
    hasSeparatedLimbs: hasSeparatedArms || hasSeparatedLegs,
    regions,
    summaries,
  };
}

/**
 * Sculpts all segmented body parts & extras as independent watertight 3D sub-meshes
 * (zero cross-part vertex welding) locked to each component's exact pixel aspect ratio,
 * and emits pure 100%-isolated joint weights onto the character skeleton.
 */
export function buildPartSegmentedMiniatureMesh(
  views: Partial<Record<ViewSlot, ViewImageData>>,
  seg: CharacterSegmentationResult,
  options: {
    jointNames: string[];
    proportions?: Partial<CharacterProportionSliders>;
    sculptOptions?: EngineSculptOptions;
  }
): {
  positions: number[];
  normals: number[];
  uvs: number[];
  joints: number[];
  weights: number[];
  indices: number[];
  watertightScore: number;
} {
  const so = options.sculptOptions ?? {};
  const taubin = so.taubinSmoothing ?? true;
  const ellipticity = so.ellipticity ?? 0.52;
  const flatFootSole = so.flatFootSole ?? true;
  const headScale = options.proportions?.headScale ?? 1.0;
  const limbLength = options.proportions?.limbLength ?? 1.0;

  // Measure bounds on the same guide-line-cleaned pixels the segmenter used
  const clean = (v: ViewImageData | undefined): ViewImageData | undefined =>
    v ? { ...v, rgba: removeHorizontalGuideLines(v.rgba, v.width, v.height) } : undefined;
  const frontView = views.front ?? views.back ?? views.left ?? views.right;
  const backView = clean(views.back ?? frontView);
  const leftView = clean(views.left);
  const rightView = clean(views.right);

  const frontFg = seg.frontFg;
  const backFg = measureTightForeground(backView);
  const leftFg = leftView ? measureTightForeground(leftView) : null;
  const rightFg = rightView ? measureTightForeground(rightView) : null;

  const jointIndexMap = new Map<string, number>();
  options.jointNames.forEach((n, idx) => jointIndexMap.set(n, idx));
  const resolveJoint = (name: string): number => jointIndexMap.get(name) ?? 0;

  const outPos: number[] = [];
  const outNorm: number[] = [];
  const outUv: number[] = [];
  const outJoints: number[] = [];
  const outWeights: number[] = [];
  const outIndices: number[] = [];

  let totalEdges = 0;
  let totalManifold = 0;

  const smoothstep = (e0: number, e1: number, x: number) => {
    const t = clamp((x - e0) / Math.max(0.0001, e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  };

  for (const reg of seg.regions) {
    const spanGx = reg.maxGx - reg.minGx + 1;
    const spanGy = reg.maxGy - reg.minGy + 1;

    // Adaptive voxel resolution per part so arms/legs stay crisp & limbs stay lightweight
    const pCols = clamp(Math.round(spanGx * 0.52), 7, 22);
    const pRows = clamp(Math.round(spanGy * 0.52), 8, 28);
    const isLimb = reg.kind === 'armL' || reg.kind === 'armR' || reg.kind === 'legL' || reg.kind === 'legR';
    const isFlatExtra = reg.kind === 'cape' || reg.kind === 'antenna' || reg.kind === 'ears' || reg.kind === 'prop';
    const pDepth = clamp(Math.round((isLimb ? 10 : isFlatExtra ? 6 : 14) * Math.max(0.35, reg.depthScale)), 4, 16);

    const x0Frac = reg.minGx / seg.gw - 0.5;
    const x1Frac = (reg.maxGx + 1) / seg.gw - 0.5;
    const y0Frac = 1 - (reg.maxGy + 1) / seg.gh;
    const y1Frac = 1 - reg.minGy / seg.gh;

    let minWX = x0Frac * seg.worldW;
    let maxWX = x1Frac * seg.worldW;
    let minWY = y0Frac * seg.worldH;
    let maxWY = y1Frac * seg.worldH;

    // Apply proportion sliders harmoniously per segmented part
    if (reg.kind === 'head' || reg.kind === 'antenna' || reg.kind === 'ears' || reg.kind === 'hat') {
      const cx = (minWX + maxWX) * 0.5;
      const hw = (maxWX - minWX) * 0.5 * headScale;
      const baseH = maxWY - minWY;
      minWX = cx - hw;
      maxWX = cx + hw;
      maxWY = seg.neckY + (maxWY - seg.neckY) * headScale;
      if (reg.kind === 'head') minWY = seg.neckY - 0.015;
      else minWY = maxWY - baseH * headScale;
    } else if (reg.kind === 'legL' || reg.kind === 'legR') {
      maxWY = minWY + (maxWY - minWY) * limbLength;
    } else if (reg.kind === 'armL' || reg.kind === 'armR') {
      // Slightly extend shoulder cap into torso socket (+0.025m) & scale length cleanly
      const armH = (maxWY - minWY) * limbLength;
      minWY = maxWY - armH;
      if (reg.kind === 'armL') maxWX += 0.024;
      else minWX -= 0.024;
    }

    const partW = Math.max(0.04, maxWX - minWX);
    const partH = Math.max(0.04, maxWY - minWY);
    const rawD = Math.max(0.04, seg.worldD * reg.depthScale);
    const partD = isLimb && (reg.kind === 'armL' || reg.kind === 'armR')
      ? Math.min(rawD, partW * 1.12)
      : rawD;
    const centerWZ = reg.zCenterFrac * seg.worldD;
    const minWZ = centerWZ - partD * 0.5;
    const maxWZ = centerWZ + partD * 0.5;

    // Carve local voxel mask sampled strictly from this region's 2D mask
    const voxels = new Uint8Array(pCols * pRows * pDepth);
    const idx3 = (x: number, y: number, z: number) => (y * pDepth + z) * pCols + x;

    let anyVoxel = false;
    for (let py = 0; py < pRows; py++) {
      const gy = clamp(reg.minGy + Math.floor(((py + 0.5) / pRows) * spanGy), 0, seg.gh - 1);
      let rMinX = pCols;
      let rMaxX = -1;
      for (let px = 0; px < pCols; px++) {
        const gx = clamp(reg.minGx + Math.floor(((px + 0.5) / pCols) * spanGx), 0, seg.gw - 1);
        if (reg.mask[gy * seg.gw + gx]) {
          if (px < rMinX) rMinX = px;
          if (px > rMaxX) rMaxX = px;
        }
      }
      if (rMaxX < rMinX) continue;
      const rCx = (rMinX + rMaxX) * 0.5;
      const rRx = Math.max(0.7, (rMaxX - rMinX) * 0.5 + 0.42);
      const rCz = (pDepth - 1) * 0.5;
      const rRz = Math.max(0.7, (pDepth - 1) * 0.5 + 0.35);

      for (let pz = 0; pz < pDepth; pz++) {
        for (let px = rMinX; px <= rMaxX; px++) {
          const gx = clamp(reg.minGx + Math.floor(((px + 0.5) / pCols) * spanGx), 0, seg.gw - 1);
          if (!reg.mask[gy * seg.gw + gx]) continue;

          // Cylindrical/super-quadric rounding per component
          const partEllip = isLimb ? Math.max(0.72, ellipticity) : ellipticity;
          const dx = Math.abs(px - rCx) / rRx;
          const dz = Math.abs(pz - rCz) / rRz;
          const exp = 2.0 + (1 - clamp(partEllip, 0, 1)) * 3.0;
          if (pCols >= 4 && pDepth >= 4 && Math.pow(dx, exp) + Math.pow(dz, exp) > 1.08) {
            continue;
          }
          voxels[idx3(px, py, pz)] = 1;
          anyVoxel = true;
        }
      }
    }

    if (!anyVoxel) {
      for (let py = 0; py < pRows; py++) {
        for (let pz = 0; pz < pDepth; pz++) {
          for (let px = 0; px < pCols; px++) voxels[idx3(px, py, pz)] = 1;
        }
      }
    }

    const isSolid = (x: number, y: number, z: number) => {
      if (x < 0 || x >= pCols || y < 0 || y >= pRows || z < 0 || z >= pDepth) return false;
      return voxels[idx3(x, y, z)] === 1;
    };

    const gMap = new Int32Array((pCols + 1) * (pRows + 1) * (pDepth + 1)).fill(-1);
    const gPos: number[] = [];
    const rawQuads: Array<{ v: [number, number, number, number] }> = [];

    const gVert = (gx: number, gy: number, gz: number): number => {
      const k = (gy * (pDepth + 1) + gz) * (pCols + 1) + gx;
      if (gMap[k] !== -1) return gMap[k];
      const id = gPos.length / 3;
      gMap[k] = id;
      gPos.push(
        minWX + (gx / pCols) * partW,
        maxWY - (gy / pRows) * partH,
        minWZ + (gz / pDepth) * partD
      );
      return id;
    };

    for (let y = 0; y < pRows; y++) {
      for (let z = 0; z < pDepth; z++) {
        for (let x = 0; x < pCols; x++) {
          if (!isSolid(x, y, z)) continue;
          if (!isSolid(x, y, z + 1)) rawQuads.push({ v: [gVert(x, y + 1, z + 1), gVert(x + 1, y + 1, z + 1), gVert(x + 1, y, z + 1), gVert(x, y, z + 1)] });
          if (!isSolid(x, y, z - 1)) rawQuads.push({ v: [gVert(x + 1, y + 1, z), gVert(x, y + 1, z), gVert(x, y, z), gVert(x + 1, y, z)] });
          if (!isSolid(x - 1, y, z)) rawQuads.push({ v: [gVert(x, y + 1, z), gVert(x, y + 1, z + 1), gVert(x, y, z + 1), gVert(x, y, z)] });
          if (!isSolid(x + 1, y, z)) rawQuads.push({ v: [gVert(x + 1, y + 1, z + 1), gVert(x + 1, y + 1, z), gVert(x + 1, y, z), gVert(x + 1, y, z + 1)] });
          if (!isSolid(x, y - 1, z)) rawQuads.push({ v: [gVert(x, y, z + 1), gVert(x + 1, y, z + 1), gVert(x + 1, y, z), gVert(x, y, z)] });
          if (!isSolid(x, y + 1, z)) rawQuads.push({ v: [gVert(x, y + 1, z), gVert(x + 1, y + 1, z), gVert(x + 1, y + 1, z + 1), gVert(x, y + 1, z + 1)] });
        }
      }
    }

    const gCount = gPos.length / 3;
    const adj: Array<Set<number>> = Array.from({ length: gCount }, () => new Set<number>());
    const edgeCounts = new Map<string, number>();
    for (const q of rawQuads) {
      for (let i = 0; i < 4; i++) {
        const a = q.v[i];
        const b = q.v[(i + 1) % 4];
        adj[a].add(b);
        adj[b].add(a);
        const ek = a < b ? `${a}_${b}` : `${b}_${a}`;
        edgeCounts.set(ek, (edgeCounts.get(ek) ?? 0) + 1);
      }
    }
    totalEdges += edgeCounts.size;
    for (const c of edgeCounts.values()) if (c === 2) totalManifold++;

    // Taubin λ/μ zero-shrinkage smoothing isolated to THIS part
    const smoothed = new Float32Array(gPos);
    const nextBuf = new Float32Array(gCount * 3);
    const runSmooth = (factor: number) => {
      for (let g = 0; g < gCount; g++) {
        const nbs = adj[g];
        if (nbs.size === 0) {
          nextBuf[g * 3] = smoothed[g * 3];
          nextBuf[g * 3 + 1] = smoothed[g * 3 + 1];
          nextBuf[g * 3 + 2] = smoothed[g * 3 + 2];
          continue;
        }
        let sx = 0,
          sy = 0,
          sz = 0;
        for (const nb of nbs) {
          sx += smoothed[nb * 3];
          sy += smoothed[nb * 3 + 1];
          sz += smoothed[nb * 3 + 2];
        }
        const inv = 1 / nbs.size;
        nextBuf[g * 3] = smoothed[g * 3] * (1 - factor) + sx * inv * factor;
        nextBuf[g * 3 + 1] = smoothed[g * 3 + 1] * (1 - factor) + sy * inv * factor;
        nextBuf[g * 3 + 2] = smoothed[g * 3 + 2] * (1 - factor) + sz * inv * factor;
      }
      smoothed.set(nextBuf);
    };

    for (let it = 0; it < 2; it++) {
      runSmooth(0.42);
      if (taubin) runSmooth(-0.44);
    }

    // Re-fit local part bounds strictly onto [minWX..maxWX, minWY..maxWY, minWZ..maxWZ]
    let pMinX = Infinity,
      pMaxX = -Infinity,
      pMinY = Infinity,
      pMaxY = -Infinity,
      pMinZ = Infinity,
      pMaxZ = -Infinity;
    for (let g = 0; g < gCount; g++) {
      const x = smoothed[g * 3],
        y = smoothed[g * 3 + 1],
        z = smoothed[g * 3 + 2];
      if (x < pMinX) pMinX = x;
      if (x > pMaxX) pMaxX = x;
      if (y < pMinY) pMinY = y;
      if (y > pMaxY) pMaxY = y;
      if (z < pMinZ) pMinZ = z;
      if (z > pMaxZ) pMaxZ = z;
    }
    const sxSpan = Math.max(0.005, pMaxX - pMinX);
    const sySpan = Math.max(0.005, pMaxY - pMinY);
    const szSpan = Math.max(0.005, pMaxZ - pMinZ);
    for (let g = 0; g < gCount; g++) {
      smoothed[g * 3] = minWX + ((smoothed[g * 3] - pMinX) / sxSpan) * partW;
      smoothed[g * 3 + 1] = minWY + ((smoothed[g * 3 + 1] - pMinY) / sySpan) * partH;
      smoothed[g * 3 + 2] = minWZ + ((smoothed[g * 3 + 2] - pMinZ) / szSpan) * partD;
    }

    if (flatFootSole && (reg.kind === 'legL' || reg.kind === 'legR' || minWY <= 0.04)) {
      const soleLimit = minWY + 0.032;
      for (let g = 0; g < gCount; g++) {
        if (smoothed[g * 3 + 1] <= soleLimit && minWY <= 0.04) {
          smoothed[g * 3 + 1] = 0;
        }
      }
    }

    const gNorm = new Float32Array(gCount * 3);
    const accumFace = (ia: number, ib: number, ic: number) => {
      const ax = smoothed[ia * 3],
        ay = smoothed[ia * 3 + 1],
        az = smoothed[ia * 3 + 2];
      const abx = smoothed[ib * 3] - ax,
        aby = smoothed[ib * 3 + 1] - ay,
        abz = smoothed[ib * 3 + 2] - az;
      const acx = smoothed[ic * 3] - ax,
        acy = smoothed[ic * 3 + 1] - ay,
        acz = smoothed[ic * 3 + 2] - az;
      const fx = aby * acz - abz * acy;
      const fy = abz * acx - abx * acz;
      const fz = abx * acy - aby * acx;
      for (const id of [ia, ib, ic]) {
        gNorm[id * 3] += fx;
        gNorm[id * 3 + 1] += fy;
        gNorm[id * 3 + 2] += fz;
      }
    };
    for (const q of rawQuads) {
      accumFace(q.v[0], q.v[1], q.v[2]);
      accumFace(q.v[0], q.v[2], q.v[3]);
    }
    for (let g = 0; g < gCount; g++) {
      const len = Math.hypot(gNorm[g * 3], gNorm[g * 3 + 1], gNorm[g * 3 + 2]) || 1;
      gNorm[g * 3] /= len;
      gNorm[g * 3 + 1] /= len;
      gNorm[g * 3 + 2] /= len;
    }

    type QuadKey = 'front' | 'back' | 'left' | 'right';
    const buckets: Record<QuadKey, Map<number, number>> = {
      front: new Map(),
      back: new Map(),
      left: new Map(),
      right: new Map(),
    };

    const partV0 = reg.uvRect.v0;
    const partV1 = reg.uvRect.v1;
    const primaryJ = resolveJoint(reg.boneName);
    const secondaryJ = reg.secondaryBone ? resolveJoint(reg.secondaryBone) : primaryJ;

    // Part rects are in front-view coordinates. Each view is framed differently
    // (e.g. a wide arms-out front is scaled down more than a profile), so convert to
    // a fraction of the front figure, then place that fraction in the target view.
    const frontSpanU = Math.max(1e-6, frontFg.u1 - frontFg.u0);
    const frontSpanV = Math.max(1e-6, frontFg.v1 - frontFg.v0);

    const projectPartUv = (q: QuadKey, px: number, py: number, pz: number): [number, number] => {
      const localX = clamp((px - minWX) / partW, 0, 1);
      const localY = clamp(1 - (py - minWY) / partH, 0, 1);
      const localZ = clamp((pz - minWZ) / partD, 0, 1);

      // Must pick the same image buildViewAtlasRgba puts in this quadrant
      const fg =
        q === 'front'
          ? frontFg
          : q === 'back'
          ? backFg
          : q === 'left'
          ? leftFg ?? frontFg
          : rightFg ?? leftFg ?? frontFg;

      const figureV = (partV0 + localY * (partV1 - partV0) - frontFg.v0) / frontSpanV;
      const v = fg.v0 + figureV * (fg.v1 - fg.v0);

      let u: number;
      if (q === 'front' || q === 'back') {
        const frontU = reg.uvRect.u0 + localX * (reg.uvRect.u1 - reg.uvRect.u0);
        const figureU = (frontU - frontFg.u0) / frontSpanU;
        // The back view is seen from behind, so X is mirrored
        u = fg.u0 + (q === 'back' ? 1 - figureU : figureU) * (fg.u1 - fg.u0);
      } else {
        const uT = fg.facingSign < 0 ? 1 - localZ : localZ;
        u = fg.u0 + uT * (fg.u1 - fg.u0);
      }

      const qOffU = q === 'back' || q === 'right' ? 0.5 : 0;
      const qOffV = q === 'left' || q === 'right' ? 0.5 : 0;

      const pad = 0.006;
      return [
        qOffU + clamp(u * 0.5, pad, 0.5 - pad),
        qOffV + clamp(v * 0.5, pad, 0.5 - pad),
      ];
    };

    const emitVert = (gId: number, q: QuadKey): number => {
      const cache = buckets[q];
      const hit = cache.get(gId);
      if (hit !== undefined) return hit;

      const idx = outPos.length / 3;
      cache.set(gId, idx);

      const px = smoothed[gId * 3];
      const py = smoothed[gId * 3 + 1];
      const pz = smoothed[gId * 3 + 2];
      const [u, v] = projectPartUv(q, px, py, pz);

      outPos.push(px, py, pz);
      outNorm.push(gNorm[gId * 3], gNorm[gId * 3 + 1], gNorm[gId * 3 + 2]);
      outUv.push(u, v);

      // 100% Isolated Per-Part Skinning (zero cross-part vertex leakage!)
      let jA = primaryJ;
      let jB = secondaryJ;
      let wB = 0;

      if (reg.secondaryBone && primaryJ !== secondaryJ) {
        const normY = clamp(py / seg.worldH, 0, 1);
        const split = reg.splitNormY ?? 0.5;
        if (reg.kind === 'torso') {
          jA = secondaryJ; // Hips
          jB = primaryJ; // Torso
          wB = smoothstep(split - 0.04, split + 0.1, normY);
        } else if (reg.kind === 'legL' || reg.kind === 'legR') {
          const hasFoot = options.jointNames.includes('FootL');
          const ankleNormY = 0.1;
          if (hasFoot && normY < ankleNormY + 0.03) {
            const footJ = resolveJoint(reg.kind === 'legL' ? 'FootL' : 'FootR');
            jA = secondaryJ; // Shin
            jB = footJ;
            wB = smoothstep(ankleNormY + 0.03, ankleNormY - 0.03, normY);
          } else {
            jA = primaryJ; // Thigh
            jB = secondaryJ; // Shin
            wB = smoothstep(split + 0.04, split - 0.06, normY);
          }
        } else {
          // Arm upper -> Forearm smoothstep across elbow
          jA = primaryJ;
          jB = secondaryJ;
          wB = smoothstep(split + 0.05, split - 0.05, normY);
        }
      }

      outJoints.push(jA, jB, 0, 0);
      outWeights.push(1 - wB, wB, 0, 0);
      return idx;
    };

    const emitTri = (ga: number, gb: number, gc: number) => {
      const ax = smoothed[ga * 3],
        ay = smoothed[ga * 3 + 1],
        az = smoothed[ga * 3 + 2];
      const abx = smoothed[gb * 3] - ax,
        aby = smoothed[gb * 3 + 1] - ay,
        abz = smoothed[gb * 3 + 2] - az;
      const acx = smoothed[gc * 3] - ax,
        acy = smoothed[gc * 3 + 1] - ay,
        acz = smoothed[gc * 3 + 2] - az;
      const fnx = aby * acz - abz * acy;
      const fny = abz * acx - abx * acz;
      const fnz = abx * acy - aby * acx;
      if (fnx * fnx + fny * fny + fnz * fnz < 1e-10) return;

      const q: QuadKey =
        Math.abs(fnz) >= Math.abs(fnx) * 0.92
          ? fnz >= 0
            ? 'front'
            : 'back'
          : fnx < 0
          ? 'left'
          : 'right';

      outIndices.push(emitVert(ga, q), emitVert(gb, q), emitVert(gc, q));
    };

    for (const q of rawQuads) {
      emitTri(q.v[0], q.v[1], q.v[2]);
      emitTri(q.v[0], q.v[2], q.v[3]);
    }
  }

  return {
    positions: outPos,
    normals: outNorm,
    uvs: outUv,
    joints: outJoints,
    weights: outWeights,
    indices: outIndices,
    watertightScore: totalEdges > 0 ? Math.round((totalManifold / totalEdges) * 100) : 100,
  };
}
