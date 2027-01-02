import { IMAGE_SIZE, sampleBilinear, ViewFrame } from './views';

/** Silhouettes are resampled to this many pixels across the whole [-0.5, 0.5] world. */
export const RASTER = 256;

export interface Silhouette {
  /** Signed distance to the outline in world units, positive inside. */
  sdf: Float32Array;
  /** For each inside pixel: centre and half width of its horizontal run (world units). */
  runCenter: Float32Array;
  runHalf: Float32Array;
  /** 1 when the run is a narrow part (arm, tail) beside something much wider. */
  limb: Uint8Array;
  mask: Uint8Array;
  /**
   * Small parts sticking out sideways (nose, ear, toe). Their width is unknown from this
   * side, so it is guessed from their height. Zero where there is no such part.
   */
  bumpHalf: Float32Array;
  bumpCenterY: Float32Array;
  isBump: Uint8Array;
  inBlock: Uint8Array;
  /** The body just below the block. It continues inside, up to `top`, to join the two. */
  waist: { center: number; half: number; top: number } | null;
}

const BUMP_RADIUS = 0.06;
const BUMP_MIN_LENGTH = 0.02;
const BUMP_MAX_HEIGHT = 0.17;

/** A flat-topped block (box head, robot body) in raster pixels; ends are exclusive. */
export interface Block {
  left: number;
  right: number;
  bottom: number;
  top: number;
}

/**
 * Finds a block at the top of an outline: a flat top edge whose full width continues
 * straight down. Round heads and hair never have one.
 */
export function findBlock(mask: Uint8Array): Block | null {
  const R = RASTER;
  const longestRun = (r: number): [number, number] => {
    let best: [number, number] = [0, 0];
    for (let c = 0; c < R; c++) {
      const start = c;
      while (c < R && mask[r * R + c]) c++;
      if (c - start > best[1] - best[0]) best = [start, c];
    }
    return best;
  };
  const width = ([a, b]: [number, number]) => b - a;
  let top = R - 1;
  while (top > 0 && width(longestRun(top)) === 0) top--;
  const peak = top;
  let bottomRow = 0;
  while (bottomRow < top && width(longestRun(bottomRow)) === 0) bottomRow++;
  const height = top - bottomRow + 1;

  // Skip a small ornament on top of the block.
  const reference = longestRun(Math.round(peak - height * 0.08));
  while (top > peak - height * 0.05 && width(longestRun(top)) < width(reference) * 0.8) top--;
  const edge = longestRun(Math.round(top - height * 0.01));
  const [left, right] = reference;
  if (width(edge) < width(reference) * 0.93 || width(reference) < height * 0.12) return null;

  let bottom = top;
  const inset = Math.max(1, Math.round((right - left) * 0.03));
  while (bottom > 0) {
    let covered = true;
    for (const c of [left + inset, right - 1 - inset]) covered &&= mask[(bottom - 1) * R + c] === 1;
    if (!covered) break;
    bottom--;
  }
  // It has to be a distinct block, not simply the whole figure.
  const tall = top - bottom;
  return tall > height * 0.15 && tall < height * 0.95 ? { left, right, bottom, top: top + 1 } : null;
}

/** Builds one silhouette from a photo, plus optionally the photo from the opposite side. */
export function buildSilhouette(
  frame: ViewFrame,
  opposite: ViewFrame | undefined,
  alphaThreshold: number
): Silhouette {
  return fromMask(buildMask(frame, opposite, alphaThreshold));
}

export function buildMask(
  frame: ViewFrame,
  opposite: ViewFrame | undefined,
  alphaThreshold: number,
  sideways = false
): Uint8Array {
  const R = RASTER;
  const mask = readMask(frame, 1, alphaThreshold);
  if (sideways) keepNearFoot(mask);
  if (opposite) {
    // Seen from behind, left and right are swapped.
    const other = readMask(opposite, -1, alphaThreshold);
    if (sideways) keepNearFoot(other);
    for (let i = 0; i < R * R; i++) mask[i] |= other[i];
  }
  return mask;
}

/**
 * In a side photo the far foot appears above the near one. Both stand on the same floor,
 * so the upper copy is removed; otherwise every foot would get a second set of toes.
 */
function keepNearFoot(mask: Uint8Array): void {
  const R = RASTER;
  const first = mask.indexOf(1);
  if (first < 0) return;
  const floor = Math.floor(first / R);
  const zone = floor + Math.round((Math.floor(mask.lastIndexOf(1) / R) - floor) * 0.14);
  const near: number[] = [];
  const gapTop: number[] = [];
  for (let c = 0; c < R; c++) {
    let r = floor;
    while (r < zone && !mask[r * R + c]) r++;
    if (r === zone) continue;
    let end = r;
    while (end < zone && mask[end * R + c]) end++;
    let next = end;
    while (next < zone && !mask[next * R + c]) next++;
    if (r - floor < (zone - floor) * 0.35) near.push(c);
    if (next < zone) gapTop[c] = end;
  }
  const split = Object.keys(gapTop).map(Number);
  if (split.length < 3) return; // the feet are not stacked
  for (const c of split) for (let r = gapTop[c]; r < zone; r++) mask[r * R + c] = 0;
  // Toes of the far foot that reach past the near foot have nothing under them.
  const [low, high] = [near[0], near[near.length - 1]];
  for (let r = floor; r < zone; r++) {
    for (let c = 0; c < R; c++) if (c < low || c > high) mask[r * R + c] = 0;
  }
}

function readMask(frame: ViewFrame, direction: 1 | -1, alphaThreshold: number): Uint8Array {
  const R = RASTER;
  const mask = new Uint8Array(R * R);
  const read = (f: ViewFrame, h: number, y: number): number => {
    const px = f.centerX + h * f.pixelsPerUnit;
    const py = f.centerY - y * f.pixelsPerUnit;
    if (px < 0 || py < 0 || px > IMAGE_SIZE - 1 || py > IMAGE_SIZE - 1) return 0;
    return sampleBilinear(f.view.alpha, 1, 0, px, py);
  };
  for (let r = 0; r < R; r++) {
    const y = rasterToWorld(r);
    for (let c = 0; c < R; c++) {
      const h = rasterToWorld(c);
      mask[r * R + c] = read(frame, h * direction, y) >= alphaThreshold ? 1 : 0;
    }
  }
  return mask;
}

export function rasterToWorld(i: number): number {
  return (i + 0.5) / RASTER - 0.5;
}

/**
 * With a block, whatever sticks out beside it is either an arm (`limbs`, for the front
 * outline) or something on its surface such as a face (`bumps`, for the side outline).
 */
export function fromMask(
  mask: Uint8Array,
  block: Block | null = null,
  beside: 'limbs' | 'bumps' = 'limbs'
): Silhouette {
  const R = RASTER;
  // The block has a clean top; an ornament there would become a plate across its full width.
  if (block) mask = Uint8Array.from(mask, (m, i) => (i >= block.top * R ? 0 : m));
  const inside = squaredDistance(mask, 0);
  const outside = squaredDistance(mask, 1);
  const raw = new Float32Array(R * R);
  for (let i = 0; i < raw.length; i++) {
    raw[i] = (mask[i] ? Math.sqrt(inside[i]) - 0.5 : 0.5 - Math.sqrt(outside[i])) / R;
  }

  const sdf = blur3(raw);

  const isBump = findBumps(mask, inside);
  if (block) {
    for (let r = block.bottom; r < block.top; r++) {
      for (let c = 0; c < R; c++) {
        const outsideBlock = c < block.left || c >= block.right;
        isBump[r * R + c] = mask[r * R + c] && outsideBlock && beside === 'bumps' ? 1 : 0;
      }
    }
  }
  const runCenter = new Float32Array(R * R);
  const runHalf = new Float32Array(R * R);
  const limb = new Uint8Array(R * R);
  const inBlock = (r: number) => block !== null && r >= block.bottom && r < block.top;
  for (let r = 0; r < R; r++) {
    const isBody = (c: number) => c >= 0 && c < R && mask[r * R + c] === 1 && !isBump[r * R + c];
    // Sub-pixel position of the outline, so that slices do not change in visible steps.
    const edge = (c: number, outward: number): number => {
      const i = r * R + c;
      const o = c + outward;
      if (o < 0 || o >= R || mask[r * R + o]) return c + 0.5 + outward * 0.5;
      const t = sdf[i] / (sdf[i] - sdf[i + outward]);
      return c + 0.5 + outward * (t >= 0 && t <= 1 ? t : 0.5);
    };
    const runs: [number, number, number, number][] = [];
    for (let c = 0; c < R; c++) {
      if (!isBody(c)) continue;
      const start = c;
      while (isBody(c)) {
        c++;
        if (inBlock(r) && (c === block!.left || c === block!.right)) break;
      }
      runs.push([start, c, edge(start, -1), edge(c - 1, 1)]);
      c--;
    }
    const widest = Math.max(0, ...runs.map(([a, b]) => b - a));
    for (const [a, b, left, right] of runs) {
      for (let c = a; c < b; c++) {
        const i = r * R + c;
        runCenter[i] = (left + right) / 2 / R - 0.5;
        runHalf[i] = Math.max(0.5, (right - left) / 2) / R;
        limb[i] = (inBlock(r) ? b <= block!.left || a >= block!.right : b - a < widest * 0.6) ? 1 : 0;
      }
    }
  }
  const blockArea = new Uint8Array(R * R);
  let waist: Silhouette['waist'] = null;
  if (block) {
    for (let r = block.bottom; r < block.top; r++) blockArea.fill(1, r * R + block.left, r * R + block.right);
    const row = Math.max(0, block.bottom - 2) * R;
    for (let i = row + block.left; i < row + block.right; i++) {
      if (!mask[i] || isBump[i] || (waist && runHalf[i] <= waist.half)) continue;
      waist = { center: runCenter[i], half: runHalf[i], top: (block.bottom + block.top) / 2 / R - 0.5 };
    }
  }
  return { sdf, runCenter, runHalf, limb, mask, isBump, inBlock: blockArea, waist, ...measureBumps(mask, isBump) };
}

/** Parts that vanish when the outline is opened with a disc, and that stick out sideways. */
function findBumps(mask: Uint8Array, inside: Float64Array): Uint8Array {
  const R = RASTER;
  const radius = BUMP_RADIUS * R;
  const core = new Uint8Array(R * R);
  for (let i = 0; i < core.length; i++) core[i] = mask[i] && inside[i] > radius * radius ? 1 : 0;
  const isBump = new Uint8Array(R * R);
  if (!core.includes(1)) return isBump;
  const toCore = squaredDistance(core, 1);

  const rowHasBody = new Uint8Array(R);
  const loose = new Uint8Array(R * R);
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    if (Math.sqrt(toCore[i]) <= radius + 1) rowHasBody[Math.floor(i / R)] = 1;
    else loose[i] = 1;
  }

  for (let s = 0; s < loose.length; s++) {
    if (loose[s] !== 1) continue;
    const part = [s];
    loose[s] = 2;
    let low = R, high = 0, left = R, right = 0, rowsBeside = 0;
    for (let k = 0; k < part.length; k++) {
      const i = part[k];
      const row = Math.floor(i / R);
      low = Math.min(low, row);
      high = Math.max(high, row);
      left = Math.min(left, i % R);
      right = Math.max(right, i % R);
      if (rowHasBody[row]) rowsBeside++;
      for (const j of [i - 1, i + 1, i - R, i + R]) {
        if (loose[j] === 1) {
          loose[j] = 2;
          part.push(j);
        }
      }
    }
    const sticksOut = right - left + 1 >= BUMP_MIN_LENGTH * R;
    const flat = high - low + 1 <= BUMP_MAX_HEIGHT * R;
    if (sticksOut && flat && rowsBeside > part.length * 0.6) for (const i of part) isBump[i] = 1;
  }
  return isBump;
}

function measureBumps(mask: Uint8Array, isBump: Uint8Array) {
  const R = RASTER;
  const bumpHalf = new Float32Array(R * R);
  const bumpCenterY = new Float32Array(R * R);
  for (let c = 0; c < R; c++) {
    for (let r = 0; r < R; r++) {
      if (!isBump[r * R + c]) continue;
      const start = r;
      while (r < R && isBump[r * R + c]) r++;
      for (let k = start; k < r; k++) {
        bumpHalf[k * R + c] = (r - start) / 2 / R;
        bumpCenterY[k * R + c] = (start + r) / 2 / R - 0.5;
      }
    }
  }
  // Continue each bump into the body, so that the two are firmly joined.
  const reach = Math.round(BUMP_RADIUS * R);
  for (let r = 0; r < R; r++) {
    for (let c = 1; c < R - 1; c++) {
      const i = r * R + c;
      if (!isBump[i]) continue;
      for (const d of [-1, 1]) {
        for (let k = 1; k <= reach; k++) {
          const j = i + d * k;
          if (Math.floor(j / R) !== r || !mask[j] || isBump[j]) break;
          bumpHalf[j] = bumpHalf[i];
          bumpCenterY[j] = bumpCenterY[i];
        }
      }
    }
  }
  return { bumpHalf, bumpCenterY };
}

export function sampleRaster(grid: Float32Array, h: number, y: number): number {
  const R = RASTER;
  const x = Math.min(R - 1, Math.max(0, (h + 0.5) * R - 0.5));
  const v = Math.min(R - 1, Math.max(0, (y + 0.5) * R - 0.5));
  const x0 = Math.floor(x);
  const y0 = Math.floor(v);
  const x1 = Math.min(R - 1, x0 + 1);
  const y1 = Math.min(R - 1, y0 + 1);
  const fx = x - x0;
  const fy = v - y0;
  return (
    (grid[y0 * R + x0] * (1 - fx) + grid[y0 * R + x1] * fx) * (1 - fy) +
    (grid[y1 * R + x0] * (1 - fx) + grid[y1 * R + x1] * fx) * fy
  );
}

export function rasterIndex(h: number, y: number): number {
  const R = RASTER;
  const c = Math.min(R - 1, Math.max(0, Math.floor((h + 0.5) * R)));
  const r = Math.min(R - 1, Math.max(0, Math.floor((y + 0.5) * R)));
  return r * R + c;
}

/**
 * Inflates a silhouette like a balloon and returns half the thickness at each pixel.
 * Used when no photo shows the depth. Solves laplacian(h) = -4, for which a disc
 * inflates to an exact sphere.
 */
export function inflate(mask: Uint8Array): Float32Array {
  const R = RASTER;
  const h = new Float32Array(R * R);
  const source = 4 / (R * R);
  const omega = 1.95;
  for (let pass = 0; pass < 400; pass++) {
    for (let r = 1; r < R - 1; r++) {
      for (let c = 1; c < R - 1; c++) {
        const i = r * R + c;
        if (!mask[i]) continue;
        const next = (h[i - 1] + h[i + 1] + h[i - R] + h[i + R] + source) / 4;
        h[i] += omega * (next - h[i]);
      }
    }
  }
  for (let i = 0; i < h.length; i++) h[i] = Math.sqrt(Math.max(0, h[i]));
  return h;
}

/** Exact squared distance to the nearest pixel whose value equals `target`. */
function squaredDistance(mask: Uint8Array, target: number): Float64Array {
  const R = RASTER;
  const FAR = 1e9;
  const d = new Float64Array(R * R);
  for (let i = 0; i < d.length; i++) d[i] = mask[i] === target ? 0 : FAR;
  const f = new Float64Array(R);
  const v = new Int32Array(R);
  const z = new Float64Array(R + 1);
  const pass = (start: number, stride: number) => {
    for (let q = 0; q < R; q++) f[q] = d[start + q * stride];
    let k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    for (let q = 1; q < R; q++) {
      let s = (f[q] + q * q - f[v[k]] - v[k] * v[k]) / (2 * (q - v[k]));
      while (s <= z[k]) {
        k--;
        s = (f[q] + q * q - f[v[k]] - v[k] * v[k]) / (2 * (q - v[k]));
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < R; q++) {
      while (z[k + 1] < q) k++;
      d[start + q * stride] = (q - v[k]) ** 2 + f[v[k]];
    }
  };
  for (let c = 0; c < R; c++) pass(c, R);
  for (let r = 0; r < R; r++) pass(r * R, 1);
  return d;
}

function blur3(src: Float32Array): Float32Array {
  const R = RASTER;
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const clamp = (i: number) => Math.min(R - 1, Math.max(0, i));
  for (let r = 0; r < R; r++) {
    for (let c = 0; c < R; c++) {
      tmp[r * R + c] =
        (src[r * R + clamp(c - 1)] + 2 * src[r * R + c] + src[r * R + clamp(c + 1)]) / 4;
    }
  }
  for (let r = 0; r < R; r++) {
    for (let c = 0; c < R; c++) {
      out[r * R + c] =
        (tmp[clamp(r - 1) * R + c] + 2 * tmp[r * R + c] + tmp[clamp(r + 1) * R + c]) / 4;
    }
  }
  return out;
}
