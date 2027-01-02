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
}

const BUMP_RADIUS = 0.06;
const BUMP_MIN_LENGTH = 0.02;
const BUMP_MAX_HEIGHT = 0.17;

/** Builds one silhouette from a photo, plus optionally the photo from the opposite side. */
export function buildSilhouette(
  frame: ViewFrame,
  opposite: ViewFrame | undefined,
  alphaThreshold: number
): Silhouette {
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
      let a = read(frame, h, y);
      // Seen from behind, left and right are swapped.
      if (opposite) a = Math.max(a, read(opposite, -h, y));
      mask[r * R + c] = a >= alphaThreshold ? 1 : 0;
    }
  }
  return fromMask(mask);
}

export function rasterToWorld(i: number): number {
  return (i + 0.5) / RASTER - 0.5;
}

function fromMask(mask: Uint8Array): Silhouette {
  const R = RASTER;
  const inside = squaredDistance(mask, 0);
  const outside = squaredDistance(mask, 1);
  const raw = new Float32Array(R * R);
  for (let i = 0; i < raw.length; i++) {
    raw[i] = (mask[i] ? Math.sqrt(inside[i]) - 0.5 : 0.5 - Math.sqrt(outside[i])) / R;
  }

  const sdf = blur3(raw);

  const isBump = findBumps(mask, inside);
  const runCenter = new Float32Array(R * R);
  const runHalf = new Float32Array(R * R);
  const limb = new Uint8Array(R * R);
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
      while (isBody(c)) c++;
      runs.push([start, c, edge(start, -1), edge(c - 1, 1)]);
    }
    const widest = Math.max(0, ...runs.map(([a, b]) => b - a));
    for (const [a, b, left, right] of runs) {
      for (let c = a; c < b; c++) {
        const i = r * R + c;
        runCenter[i] = (left + right) / 2 / R - 0.5;
        runHalf[i] = Math.max(0.5, (right - left) / 2) / R;
        limb[i] = b - a < widest * 0.6 ? 1 : 0;
      }
    }
  }
  return { sdf, runCenter, runHalf, limb, mask, isBump, ...measureBumps(mask, isBump) };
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
