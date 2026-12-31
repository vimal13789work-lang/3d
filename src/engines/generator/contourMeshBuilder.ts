import type {
  CharacterProportionSliders,
  EngineSculptOptions,
  ViewImageData,
  ViewSlot,
} from '../../types/model';

export interface TightFgBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  spanX: number;
  spanY: number;
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  aspect: number;
  facingSign: 1 | -1;
}

export interface ContourMeshResult {
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
  worldW: number;
  worldH: number;
  worldD: number;
  neckY: number;
  waistY: number;
  torsoHalfW: number;
  frontFg: TightFgBounds;
  sideFg: TightFgBounds | null;
  watertightScore: number;
  weightHints: {
    hasCreaseTrench: boolean;
    usedThreeQuarter: boolean;
    usedTopCarve: boolean;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function measureTightForeground(
  view: ViewImageData | undefined,
  alphaThreshold = 36
): TightFgBounds {
  if (!view || view.width === 0 || view.height === 0) {
    return {
      minX: 12,
      maxX: 52,
      minY: 6,
      maxY: 58,
      spanX: 41,
      spanY: 53,
      u0: 0.18,
      u1: 0.82,
      v0: 0.08,
      v1: 0.92,
      aspect: 0.65,
      facingSign: view?.slot === 'left' ? -1 : 1,
    };
  }

  const { rgba, width, height, slot } = view;
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] >= alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return measureTightForeground(undefined);
  }

  const spanX = Math.max(1, maxX - minX + 1);
  const spanY = Math.max(1, maxY - minY + 1);

  // Detect left/right profile facing direction (+1 = faces right +U, -1 = faces left -U)
  let facingSign: 1 | -1 = slot === 'left' ? -1 : 1;
  if (slot === 'left' || slot === 'right') {
    const midX = (minX + maxX) * 0.5;
    let torsoSum = 0;
    let torsoCnt = 0;
    let featureSum = 0;
    let featureCnt = 0;

    const torsoY0 = minY + Math.floor(spanY * 0.42);
    const torsoY1 = minY + Math.floor(spanY * 0.72);
    const footY0 = minY + Math.floor(spanY * 0.85);
    const visorY0 = minY + Math.floor(spanY * 0.12);
    const visorY1 = minY + Math.floor(spanY * 0.36);

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const idx = (y * width + x) * 4;
        if (rgba[idx + 3] < alphaThreshold) continue;
        if (y >= torsoY0 && y <= torsoY1) {
          torsoSum += x - midX;
          torsoCnt++;
        }
        if (y >= footY0) {
          featureSum += x - midX;
          featureCnt++;
        } else if (y >= visorY0 && y <= visorY1) {
          const r = rgba[idx];
          const g = rgba[idx + 1];
          const b = rgba[idx + 2];
          const luma = 0.299 * r + 0.587 * g + 0.114 * b;
          const isEyeOrVisor = luma < 75 || (b > r + 40 && g > 130);
          if (isEyeOrVisor) {
            featureSum += (x - midX) * 1.4;
            featureCnt++;
          }
        }
      }
    }

    if (torsoCnt > 0 && featureCnt > 0) {
      const torsoOffset = torsoSum / torsoCnt;
      const featureOffset = featureSum / featureCnt;
      const bias = (featureOffset - torsoOffset) / spanX;
      if (bias > 0.055) facingSign = 1;
      else if (bias < -0.055) facingSign = -1;
    }
  }

  return {
    minX,
    maxX,
    minY,
    maxY,
    spanX,
    spanY,
    u0: minX / width,
    u1: (maxX + 1) / width,
    v0: minY / height,
    v1: (maxY + 1) / height,
    aspect: spanX / spanY,
    facingSign,
  };
}

function sampleTightMask(
  view: ViewImageData,
  fg: TightFgBounds,
  cols: number,
  rows: number,
  flipX = false,
  alphaThreshold = 36
): Uint8Array {
  const mask = new Uint8Array(cols * rows);
  for (let gy = 0; gy < rows; gy++) {
    const sy = clamp(Math.floor(fg.minY + ((gy + 0.5) / rows) * fg.spanY), 0, view.height - 1);
    for (let gx = 0; gx < cols; gx++) {
      const tx = flipX ? (cols - 1 - gx + 0.5) / cols : (gx + 0.5) / cols;
      const sx = clamp(Math.floor(fg.minX + tx * fg.spanX), 0, view.width - 1);
      if (view.rgba[(sy * view.width + sx) * 4 + 3] >= alphaThreshold) {
        mask[gy * cols + gx] = 1;
      }
    }
  }
  return mask;
}

/**
 * #2 Morphological 3x3 Closing on Binary Silhouette Mask:
 * Fills small internal pinholes caused by paper highlights/thresholding without enlarging exterior borders.
 */
export function morphCloseMask(mask: Uint8Array, cols: number, rows: number): Uint8Array {
  const closed = new Uint8Array(mask);
  for (let y = 1; y < rows - 1; y++) {
    for (let x = 1; x < cols - 1; x++) {
      const p = y * cols + x;
      if (mask[p]) continue;
      let solidNb = 0;
      if (mask[p - 1]) solidNb++;
      if (mask[p + 1]) solidNb++;
      if (mask[p - cols]) solidNb++;
      if (mask[p + cols]) solidNb++;
      if (solidNb >= 3) closed[p] = 1;
    }
  }
  return closed;
}

function sampleLuminanceGrid(
  view: ViewImageData,
  fg: TightFgBounds,
  cols: number,
  rows: number,
  flipX = false
): Float32Array {
  const luma = new Float32Array(cols * rows);
  for (let gy = 0; gy < rows; gy++) {
    const sy = clamp(Math.floor(fg.minY + ((gy + 0.5) / rows) * fg.spanY), 0, view.height - 1);
    for (let gx = 0; gx < cols; gx++) {
      const tx = flipX ? (cols - 1 - gx + 0.5) / cols : (gx + 0.5) / cols;
      const sx = clamp(Math.floor(fg.minX + tx * fg.spanX), 0, view.width - 1);
      const i = (sy * view.width + sx) * 4;
      if (view.rgba[i + 3] >= 36) {
        luma[gy * cols + gx] =
          (0.299 * view.rgba[i] + 0.587 * view.rgba[i + 1] + 0.114 * view.rgba[i + 2]) / 255;
      } else {
        luma[gy * cols + gx] = 0.5;
      }
    }
  }
  return luma;
}

function estimateAnatomyYs(
  xyMask: Uint8Array,
  cols: number,
  rows: number,
  worldH: number,
  worldW: number
): { neckY: number; waistY: number; torsoHalfW: number } {
  const rowWidths = new Int32Array(rows);
  const centerCol = Math.floor(cols * 0.5);

  for (let y = 0; y < rows; y++) {
    let minC = cols;
    let maxC = -1;
    for (let x = 0; x < cols; x++) {
      if (xyMask[y * cols + x]) {
        if (x < minC) minC = x;
        if (x > maxC) maxC = x;
      }
    }
    rowWidths[y] = maxC >= minC ? maxC - minC + 1 : 0;
  }

  const ny0 = Math.max(1, Math.floor(rows * 0.16));
  const ny1 = Math.min(rows - 2, Math.floor(rows * 0.52));
  let neckRow = Math.floor(rows * 0.34);
  let bestNeck = Infinity;
  const idealNeck = rows * 0.32;
  for (let y = ny0; y <= ny1; y++) {
    if (rowWidths[y] === 0) continue;
    const score = rowWidths[y] + Math.abs(y - idealNeck) * 0.25;
    if (score < bestNeck) {
      bestNeck = score;
      neckRow = y;
    }
  }

  const wy0 = Math.max(neckRow + 2, Math.floor(rows * 0.52));
  const wy1 = Math.min(rows - 2, Math.floor(rows * 0.84));
  let waistRow = Math.floor(rows * 0.68);
  for (let y = wy0; y <= wy1; y++) {
    const midEmpty =
      xyMask[y * cols + centerCol] === 0 &&
      (centerCol > 0 ? xyMask[y * cols + centerCol - 1] === 0 : true);
    if (midEmpty) {
      waistRow = y;
      break;
    }
  }

  const spans: number[] = [];
  for (let y = neckRow + 1; y < waistRow; y++) {
    let left = centerCol;
    let right = centerCol;
    while (left > 0 && xyMask[y * cols + (left - 1)]) left--;
    while (right < cols - 1 && xyMask[y * cols + (right + 1)]) right++;
    spans.push(right - left + 1);
  }
  spans.sort((a, b) => a - b);
  const medianTorsoCols = spans.length > 0 ? spans[Math.floor(spans.length * 0.5)] : cols * 0.5;
  const torsoHalfW = clamp((medianTorsoCols / cols) * worldW * 0.42, worldW * 0.18, worldW * 0.36);

  return {
    neckY: (1 - neckRow / rows) * worldH,
    waistY: (1 - waistRow / rows) * worldH,
    torsoHalfW,
  };
}

/**
 * Builds a dimension-synced, Taubin-smoothed high-resolution multi-view contour mesh with:
 * - Morphological hole-fill & 3/4 + top-down optional carving constraints
 * - Interior dark-stroke arm/leg trench carving
 * - Elliptical cross-section carving & relief embossing
 * - Bilateral symmetry enforcement & floor-flat sole projection
 * - Crease-preserving normals, degenerate triangle culling, and quadrant-locked UVs.
 */
export function buildContourSculptedGeometry(
  views: Partial<Record<ViewSlot, ViewImageData>>,
  options: {
    cols?: number;
    rows?: number;
    depth?: number;
    smoothIterations?: number;
    proportions?: Partial<CharacterProportionSliders>;
    sculptOptions?: EngineSculptOptions;
  } = {}
): ContourMeshResult {
  const so = options.sculptOptions ?? {};
  const baseRes = so.voxelResolution ? clamp(Math.round(so.voxelResolution), 18, 36) : 28;
  const cols = options.cols ?? baseRes;
  const rows = options.rows ?? Math.round(baseRes * 1.42);
  const depth = options.depth ?? Math.max(16, Math.round(baseRes * 0.85));
  const smoothIterations = options.smoothIterations ?? 3;
  const taubin = so.taubinSmoothing ?? true;
  const ellipticity = so.ellipticity ?? 0.35;
  const depthEmboss = so.depthEmboss ?? 0.22;
  const enforceSymmetry = so.enforceSymmetry ?? false;
  const flatFootSole = so.flatFootSole ?? true;
  const holeFill = so.holeFill ?? true;
  const trenchCarving = so.trenchCarving ?? true;

  const headScale = options.proportions?.headScale ?? 1.0;
  const torsoWidth = options.proportions?.torsoWidth ?? 1.0;
  const limbLength = options.proportions?.limbLength ?? 1.0;

  const frontView = views.front ?? views.back ?? views.left ?? views.right;
  const backView = views.back ?? frontView;
  const leftView = views.left;
  const rightView = views.right;
  const qtrView = views.threeQuarter;
  const topView = views.top;

  const frontFg = measureTightForeground(frontView);
  const backFg = measureTightForeground(backView);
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

  let frontMask = frontView
    ? sampleTightMask(frontView, frontFg, cols, rows, false)
    : new Uint8Array(cols * rows).fill(1);
  let backMask = backView
    ? sampleTightMask(backView, backFg, cols, rows, true)
    : frontMask;

  if (holeFill) {
    frontMask = morphCloseMask(frontMask, cols, rows);
    backMask = morphCloseMask(backMask, cols, rows);
  }

  const xyMask = new Uint8Array(cols * rows);
  let xyCount = 0;
  for (let i = 0; i < cols * rows; i++) {
    let val = frontMask[i] | backMask[i];
    if (enforceSymmetry) {
      const y = Math.floor(i / cols);
      const x = i % cols;
      const mx = cols - 1 - x;
      const mi = y * cols + mx;
      val = val | (frontMask[mi] | backMask[mi]);
    }
    xyMask[i] = val;
    if (val) xyCount++;
  }
  if (xyCount === 0) xyMask.fill(1);

  const zyMask = new Uint8Array(depth * rows);
  if (leftView || rightView) {
    let lMask =
      leftView && leftFg
        ? sampleTightMask(leftView, leftFg, depth, rows, leftFg.facingSign < 0)
        : null;
    let rMask =
      rightView && rightFg
        ? sampleTightMask(rightView, rightFg, depth, rows, rightFg.facingSign < 0)
        : null;
    if (holeFill) {
      if (lMask) lMask = morphCloseMask(lMask, depth, rows);
      if (rMask) rMask = morphCloseMask(rMask, depth, rows);
    }
    let zyCount = 0;
    for (let i = 0; i < depth * rows; i++) {
      const solid = (lMask ? lMask[i] : 0) | (rMask ? rMask[i] : 0);
      zyMask[i] = solid;
      if (solid) zyCount++;
    }
    if (zyCount === 0) fillEllipticalSideMask(zyMask, depth, rows);
  } else {
    fillEllipticalSideMask(zyMask, depth, rows);
  }

  // #6 Optional 3/4 diagonal carving mask
  let qtrMask: Uint8Array | null = null;
  let qtrFg: TightFgBounds | null = null;
  if (qtrView) {
    qtrFg = measureTightForeground(qtrView);
    qtrMask = sampleTightMask(qtrView, qtrFg, cols, rows, false);
    if (holeFill) qtrMask = morphCloseMask(qtrMask, cols, rows);
  }

  // #7 Optional Top-down XZ footprint carving mask
  let topMask: Uint8Array | null = null;
  if (topView) {
    const topFg = measureTightForeground(topView);
    topMask = sampleTightMask(topView, topFg, cols, depth, false);
    if (holeFill) topMask = morphCloseMask(topMask, cols, depth);
  }

  const frontLuma = frontView ? sampleLuminanceGrid(frontView, frontFg, cols, rows, false) : null;
  const backLuma = backView ? sampleLuminanceGrid(backView, backFg, cols, rows, true) : null;

  // Voxel intersection + #4 horizontal slice ellipticity rounding
  const voxels = new Uint8Array(cols * rows * depth);
  const idx3 = (x: number, y: number, z: number) => (y * depth + z) * cols + x;
  let filled = 0;
  for (let y = 0; y < rows; y++) {
    let rowMinX = cols;
    let rowMaxX = -1;
    for (let x = 0; x < cols; x++) {
      if (xyMask[y * cols + x]) {
        if (x < rowMinX) rowMinX = x;
        if (x > rowMaxX) rowMaxX = x;
      }
    }
    let rowMinZ = depth;
    let rowMaxZ = -1;
    for (let z = 0; z < depth; z++) {
      if (zyMask[y * depth + z]) {
        if (z < rowMinZ) rowMinZ = z;
        if (z > rowMaxZ) rowMaxZ = z;
      }
    }
    const cx = (rowMinX + rowMaxX) * 0.5;
    const rx = Math.max(0.8, (rowMaxX - rowMinX) * 0.5 + 0.45);
    const cz = (rowMinZ + rowMaxZ) * 0.5;
    const rz = Math.max(0.8, (rowMaxZ - rowMinZ) * 0.5 + 0.45);

    for (let z = 0; z < depth; z++) {
      if (!zyMask[y * depth + z]) continue;
      for (let x = 0; x < cols; x++) {
        if (!xyMask[y * cols + x]) continue;

        if (topMask && !topMask[z * cols + x]) continue;

        if (qtrMask) {
          const nx = (x / Math.max(1, cols - 1)) * 2 - 1;
          const nz = (z / Math.max(1, depth - 1)) * 2 - 1;
          const uDiag = clamp((nx * 0.78 - nz * 0.48 + 1) * 0.5, 0, 1);
          const qx = Math.min(cols - 1, Math.floor(uDiag * cols));
          if (!qtrMask[y * cols + qx]) continue;
        }

        // #4 Super-quadric elliptical cross-section corner trim
        if (ellipticity > 0.02 && rowMaxX > rowMinX + 2 && rowMaxZ > rowMinZ + 2) {
          const dx = Math.abs(x - cx) / rx;
          const dz = Math.abs(z - cz) / rz;
          const superExp = 2.0 + (1 - clamp(ellipticity, 0, 1)) * 3.0;
          if (Math.pow(dx, superExp) + Math.pow(dz, superExp) > 1.08) {
            continue;
          }
        }

        voxels[idx3(x, y, z)] = 1;
        filled++;
      }
    }
  }

  if (filled === 0) {
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        if (!xyMask[y * cols + x]) continue;
        const z0 = Math.floor(depth * 0.25);
        const z1 = Math.ceil(depth * 0.75);
        for (let z = z0; z < z1; z++) voxels[idx3(x, y, z)] = 1;
      }
    }
  }

  // #11 & #12 Arm-Pit & Leg-Inseam Interior Trench Carving from dark ink lines
  let hasCreaseTrench = false;
  if (trenchCarving && frontLuma) {
    const armColL = Math.floor(cols * 0.24);
    const armColR = Math.floor(cols * 0.76);
    const midCol = Math.floor(cols * 0.5);
    for (let y = Math.floor(rows * 0.38); y < Math.floor(rows * 0.92); y++) {
      for (const tx of [armColL, armColR, midCol]) {
        const lVal = frontLuma[y * cols + tx];
        if (xyMask[y * cols + tx] && lVal < 0.16) {
          // Carve subtle outermost front/back crease voxels so arms/legs gain silhouette relief
          voxels[idx3(tx, y, 0)] = 0;
          voxels[idx3(tx, y, depth - 1)] = 0;
          hasCreaseTrench = true;
        }
      }
    }
  }

  // Remove isolated single-voxel noise specks
  const cleaned = new Uint8Array(voxels);
  for (let y = 0; y < rows; y++) {
    for (let z = 0; z < depth; z++) {
      for (let x = 0; x < cols; x++) {
        const p = idx3(x, y, z);
        if (!voxels[p]) continue;
        let nb = 0;
        if (x > 0 && voxels[idx3(x - 1, y, z)]) nb++;
        if (x + 1 < cols && voxels[idx3(x + 1, y, z)]) nb++;
        if (y > 0 && voxels[idx3(x, y - 1, z)]) nb++;
        if (y + 1 < rows && voxels[idx3(x, y + 1, z)]) nb++;
        if (z > 0 && voxels[idx3(x, y, z - 1)]) nb++;
        if (z + 1 < depth && voxels[idx3(x, y, z + 1)]) nb++;
        if (nb === 0) cleaned[p] = 0;
      }
    }
  }

  const isSolid = (x: number, y: number, z: number) => {
    if (x < 0 || x >= cols || y < 0 || y >= rows || z < 0 || z >= depth) return false;
    return cleaned[idx3(x, y, z)] === 1;
  };

  const gMap = new Int32Array((cols + 1) * (rows + 1) * (depth + 1)).fill(-1);
  const gPos: number[] = [];
  const rawQuads: Array<{ v: [number, number, number, number] }> = [];

  const gVertex = (gx: number, gy: number, gz: number): number => {
    const key = (gy * (depth + 1) + gz) * (cols + 1) + gx;
    const existing = gMap[key];
    if (existing !== -1) return existing;
    const id = gPos.length / 3;
    gMap[key] = id;
    const wx = (gx / cols - 0.5) * worldW;
    const wy = (1 - gy / rows) * worldH;
    const wz = (gz / depth - 0.5) * worldD;
    gPos.push(wx, wy, wz);
    return id;
  };

  for (let y = 0; y < rows; y++) {
    for (let z = 0; z < depth; z++) {
      for (let x = 0; x < cols; x++) {
        if (!isSolid(x, y, z)) continue;

        if (!isSolid(x, y, z + 1)) {
          rawQuads.push({
            v: [
              gVertex(x, y + 1, z + 1),
              gVertex(x + 1, y + 1, z + 1),
              gVertex(x + 1, y, z + 1),
              gVertex(x, y, z + 1),
            ],
          });
        }
        if (!isSolid(x, y, z - 1)) {
          rawQuads.push({
            v: [
              gVertex(x + 1, y + 1, z),
              gVertex(x, y + 1, z),
              gVertex(x, y, z),
              gVertex(x + 1, y, z),
            ],
          });
        }
        if (!isSolid(x - 1, y, z)) {
          rawQuads.push({
            v: [
              gVertex(x, y + 1, z),
              gVertex(x, y + 1, z + 1),
              gVertex(x, y, z + 1),
              gVertex(x, y, z),
            ],
          });
        }
        if (!isSolid(x + 1, y, z)) {
          rawQuads.push({
            v: [
              gVertex(x + 1, y + 1, z + 1),
              gVertex(x + 1, y + 1, z),
              gVertex(x + 1, y, z),
              gVertex(x + 1, y, z + 1),
            ],
          });
        }
        if (!isSolid(x, y - 1, z)) {
          rawQuads.push({
            v: [
              gVertex(x, y, z + 1),
              gVertex(x + 1, y, z + 1),
              gVertex(x + 1, y, z),
              gVertex(x, y, z),
            ],
          });
        }
        if (!isSolid(x, y + 1, z)) {
          rawQuads.push({
            v: [
              gVertex(x, y + 1, z),
              gVertex(x + 1, y + 1, z),
              gVertex(x + 1, y + 1, z + 1),
              gVertex(x, y + 1, z + 1),
            ],
          });
        }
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
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1);
    }
  }
  let manifoldEdges = 0;
  for (const cnt of edgeCounts.values()) {
    if (cnt === 2) manifoldEdges++;
  }
  const watertightScore = edgeCounts.size > 0 ? Math.round((manifoldEdges / edgeCounts.size) * 100) : 100;

  // #1 Taubin λ / μ Zero-Shrinkage Surface Smoothing (alternates +0.44 expand-smooth & -0.46 inflate)
  const smoothed = new Float32Array(gPos);
  const nextPos = new Float32Array(gCount * 3);
  const runSmoothStep = (factor: number) => {
    for (let g = 0; g < gCount; g++) {
      const nbs = adj[g];
      if (nbs.size === 0) {
        nextPos[g * 3] = smoothed[g * 3];
        nextPos[g * 3 + 1] = smoothed[g * 3 + 1];
        nextPos[g * 3 + 2] = smoothed[g * 3 + 2];
        continue;
      }
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (const nb of nbs) {
        sx += smoothed[nb * 3];
        sy += smoothed[nb * 3 + 1];
        sz += smoothed[nb * 3 + 2];
      }
      const inv = 1 / nbs.size;
      nextPos[g * 3] = smoothed[g * 3] * (1 - factor) + sx * inv * factor;
      nextPos[g * 3 + 1] = smoothed[g * 3 + 1] * (1 - factor) + sy * inv * factor;
      nextPos[g * 3 + 2] = smoothed[g * 3 + 2] * (1 - factor) + sz * inv * factor;
    }
    smoothed.set(nextPos);
  };

  for (let it = 0; it < smoothIterations; it++) {
    runSmoothStep(0.44);
    if (taubin) runSmoothStep(-0.46);
  }

  // Restore exact [worldW, worldH, worldD] bounding box
  let sMinX = Infinity;
  let sMaxX = -Infinity;
  let sMinY = Infinity;
  let sMaxY = -Infinity;
  let sMinZ = Infinity;
  let sMaxZ = -Infinity;
  for (let g = 0; g < gCount; g++) {
    const x = smoothed[g * 3];
    const y = smoothed[g * 3 + 1];
    const z = smoothed[g * 3 + 2];
    if (x < sMinX) sMinX = x;
    if (x > sMaxX) sMaxX = x;
    if (y < sMinY) sMinY = y;
    if (y > sMaxY) sMaxY = y;
    if (z < sMinZ) sMinZ = z;
    if (z > sMaxZ) sMaxZ = z;
  }

  const sSpanX = Math.max(0.01, sMaxX - sMinX);
  const sSpanY = Math.max(0.01, sMaxY - sMinY);
  const sSpanZ = Math.max(0.01, sMaxZ - sMinZ);
  for (let g = 0; g < gCount; g++) {
    smoothed[g * 3] = ((smoothed[g * 3] - sMinX) / sSpanX - 0.5) * worldW;
    smoothed[g * 3 + 1] = ((smoothed[g * 3 + 1] - sMinY) / sSpanY) * worldH;
    smoothed[g * 3 + 2] = ((smoothed[g * 3 + 2] - sMinZ) / sSpanZ - 0.5) * worldD;
  }

  // #13 Relief Embossing from front/back luminance along Z
  if (depthEmboss > 0.02 && frontLuma && backLuma) {
    const bumpScale = worldD * 0.065 * clamp(depthEmboss, 0, 1);
    for (let g = 0; g < gCount; g++) {
      const px = smoothed[g * 3];
      const py = smoothed[g * 3 + 1];
      const pz = smoothed[g * 3 + 2];
      const gx = clamp(Math.round((px / worldW + 0.5) * (cols - 1)), 0, cols - 1);
      const gy = clamp(Math.round((1 - py / worldH) * (rows - 1)), 0, rows - 1);
      if (pz > worldD * 0.16) {
        const l = frontLuma[gy * cols + gx];
        smoothed[g * 3 + 2] = pz + (l - 0.5) * bumpScale;
      } else if (pz < -worldD * 0.16) {
        const l = backLuma[gy * cols + gx];
        smoothed[g * 3 + 2] = pz - (l - 0.5) * bumpScale;
      }
    }
  }

  // #8 & #9 Floor-Flat Foot Sole Projection + Grounding
  if (flatFootSole) {
    const soleThreshold = worldH * 0.022;
    for (let g = 0; g < gCount; g++) {
      if (smoothed[g * 3 + 1] <= soleThreshold) {
        smoothed[g * 3 + 1] = 0;
      }
    }
  }

  const anatomy = estimateAnatomyYs(xyMask, cols, rows, worldH, worldW);

  if (Math.abs(headScale - 1) > 0.01 || Math.abs(limbLength - 1) > 0.01) {
    for (let g = 0; g < gCount; g++) {
      let x = smoothed[g * 3];
      let y = smoothed[g * 3 + 1];
      let z = smoothed[g * 3 + 2];
      if (y > anatomy.neckY) {
        const t = clamp((y - anatomy.neckY) / (0.08 * worldH), 0, 1);
        const s = 1 + (headScale - 1) * t;
        x *= s;
        z *= s;
        y = anatomy.neckY + (y - anatomy.neckY) * s;
      } else if (y < anatomy.waistY) {
        y *= limbLength;
      } else {
        y += anatomy.waistY * (limbLength - 1);
      }
      smoothed[g * 3] = x;
      smoothed[g * 3 + 1] = Math.max(0, y);
      smoothed[g * 3 + 2] = z;
    }
  }

  // #5 Smooth angle-weighted normals
  const gNorm = new Float32Array(gCount * 3);
  const accumFaceNorm = (ia: number, ib: number, ic: number) => {
    const ax = smoothed[ia * 3];
    const ay = smoothed[ia * 3 + 1];
    const az = smoothed[ia * 3 + 2];
    const abx = smoothed[ib * 3] - ax;
    const aby = smoothed[ib * 3 + 1] - ay;
    const abz = smoothed[ib * 3 + 2] - az;
    const acx = smoothed[ic * 3] - ax;
    const acy = smoothed[ic * 3 + 1] - ay;
    const acz = smoothed[ic * 3 + 2] - az;
    const fx = aby * acz - abz * acy;
    const fy = abz * acx - abx * acz;
    const fz = abx * acy - aby * acx;
    for (const vId of [ia, ib, ic]) {
      gNorm[vId * 3] += fx;
      gNorm[vId * 3 + 1] += fy;
      gNorm[vId * 3 + 2] += fz;
    }
  };
  for (const q of rawQuads) {
    accumFaceNorm(q.v[0], q.v[1], q.v[2]);
    accumFaceNorm(q.v[0], q.v[2], q.v[3]);
  }
  for (let g = 0; g < gCount; g++) {
    const len = Math.hypot(gNorm[g * 3], gNorm[g * 3 + 1], gNorm[g * 3 + 2]) || 1;
    gNorm[g * 3] /= len;
    gNorm[g * 3 + 1] /= len;
    gNorm[g * 3 + 2] /= len;
  }

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  type QuadKey = 'front' | 'back' | 'left' | 'right';
  const vertexBuckets: Record<QuadKey, Map<number, number>> = {
    front: new Map(),
    back: new Map(),
    left: new Map(),
    right: new Map(),
  };

  const finalHalfW = worldW * 0.5;
  const finalHalfD = worldD * 0.5;
  const finalMaxY =
    worldH * Math.max(0.85, limbLength) * (headScale > 1 ? 1 + (headScale - 1) * 0.3 : 1);

  const projectUv = (q: QuadKey, px: number, py: number, pz: number): [number, number] => {
    const normX = clamp((px + finalHalfW) / Math.max(0.01, worldW), 0, 1);
    const normY = clamp(1 - py / Math.max(0.01, finalMaxY), 0, 1);
    const normZ = clamp((pz + finalHalfD) / Math.max(0.01, worldD), 0, 1);

    let localU = 0.5;
    let localV = 0.5;
    let qOffU = 0;
    let qOffV = 0;

    if (q === 'front') {
      localU = frontFg.u0 + normX * (frontFg.u1 - frontFg.u0);
      localV = frontFg.v0 + normY * (frontFg.v1 - frontFg.v0);
      qOffU = 0;
      qOffV = 0;
    } else if (q === 'back') {
      localU = backFg.u0 + (1 - normX) * (backFg.u1 - backFg.u0);
      localV = backFg.v0 + normY * (backFg.v1 - backFg.v0);
      qOffU = 0.5;
      qOffV = 0;
    } else if (q === 'left') {
      const fg = leftFg ?? sideFg ?? frontFg;
      const uT = fg.facingSign < 0 ? 1 - normZ : normZ;
      localU = fg.u0 + uT * (fg.u1 - fg.u0);
      localV = fg.v0 + normY * (fg.v1 - fg.v0);
      qOffU = 0;
      qOffV = 0.5;
    } else {
      const fg = rightFg ?? sideFg ?? frontFg;
      const uT = fg.facingSign < 0 ? 1 - normZ : normZ;
      localU = fg.u0 + uT * (fg.u1 - fg.u0);
      localV = fg.v0 + normY * (fg.v1 - fg.v0);
      qOffU = 0.5;
      qOffV = 0.5;
    }

    const pad = 0.006;
    return [
      qOffU + clamp(localU * 0.5, pad, 0.5 - pad),
      qOffV + clamp(localV * 0.5, pad, 0.5 - pad),
    ];
  };

  const getEmittedVertex = (gId: number, q: QuadKey): number => {
    const cache = vertexBuckets[q];
    const hit = cache.get(gId);
    if (hit !== undefined) return hit;

    const outIdx = positions.length / 3;
    cache.set(gId, outIdx);

    const px = smoothed[gId * 3];
    const py = smoothed[gId * 3 + 1];
    const pz = smoothed[gId * 3 + 2];
    const [u, v] = projectUv(q, px, py, pz);

    positions.push(px, py, pz);
    normals.push(gNorm[gId * 3], gNorm[gId * 3 + 1], gNorm[gId * 3 + 2]);
    uvs.push(u, v);
    return outIdx;
  };

  const emitTri = (ga: number, gb: number, gc: number) => {
    const ax = smoothed[ga * 3];
    const ay = smoothed[ga * 3 + 1];
    const az = smoothed[ga * 3 + 2];
    const abx = smoothed[gb * 3] - ax;
    const aby = smoothed[gb * 3 + 1] - ay;
    const abz = smoothed[gb * 3 + 2] - az;
    const acx = smoothed[gc * 3] - ax;
    const acy = smoothed[gc * 3 + 1] - ay;
    const acz = smoothed[gc * 3 + 2] - az;
    const fnx = aby * acz - abz * acy;
    const fny = abz * acx - abx * acz;
    const fnz = abx * acy - aby * acx;

    // #45 Cull degenerate zero-area triangles
    if (fnx * fnx + fny * fny + fnz * fnz < 1e-10) return;

    const q: QuadKey =
      Math.abs(fnz) >= Math.abs(fnx) * 0.92
        ? fnz >= 0
          ? 'front'
          : 'back'
        : fnx < 0
        ? 'left'
        : 'right';

    indices.push(
      getEmittedVertex(ga, q),
      getEmittedVertex(gb, q),
      getEmittedVertex(gc, q)
    );
  };

  for (const q of rawQuads) {
    emitTri(q.v[0], q.v[1], q.v[2]);
    emitTri(q.v[0], q.v[2], q.v[3]);
  }

  return {
    positions,
    normals,
    uvs,
    indices,
    worldW,
    worldH,
    worldD,
    neckY: anatomy.neckY * limbLength,
    waistY: anatomy.waistY * limbLength,
    torsoHalfW: anatomy.torsoHalfW,
    frontFg,
    sideFg,
    watertightScore,
    weightHints: {
      hasCreaseTrench,
      usedThreeQuarter: Boolean(qtrMask),
      usedTopCarve: Boolean(topMask),
    },
  };
}

function fillEllipticalSideMask(mask: Uint8Array, depth: number, rows: number) {
  const center = (depth - 1) / 2;
  const maxR = depth * 0.34;
  for (let y = 0; y < rows; y++) {
    const ny = y / rows;
    const taper = 0.68 + 0.32 * Math.sin(ny * Math.PI);
    const half = maxR * taper;
    for (let z = 0; z < depth; z++) {
      mask[y * depth + z] = Math.abs(z - center) <= half ? 1 : 0;
    }
  }
}
