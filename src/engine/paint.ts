import type { SurfaceMesh } from './mesh';
import { IMAGE_SIZE, sampleBilinear, ViewFrame } from './views';

const DEPTH_SIZE = 384;
/** The three-quarter photo lines up only roughly, so it just fills spots no other photo sees. */
const FALLBACK_WEIGHT = 1e-7;

interface Projector {
  frame: ViewFrame;
  rgb: Float32Array;
  depth: Float32Array;
  cos: number;
  sin: number;
  /** -1 when the photo stands in for the missing opposite side. */
  flip: 1 | -1;
  weight: number;
}

/** Colours every vertex from the photos that can really see it. Returns linear RGB. */
export function paintSurface(
  mesh: SurfaceMesh,
  frames: ViewFrame[],
  step: number
): Float32Array {
  const { positions, normals, indices } = mesh;
  const n = positions.length / 3;
  const projectors = buildProjectors(mesh, frames);
  const colors = new Float32Array(n * 3);
  const filled = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    let r = 0, g = 0, b = 0, total = 0;
    for (const p of projectors) {
      const facing = normals[i * 3] * p.sin + normals[i * 3 + 2] * p.cos;
      if (facing < 0.08) continue;
      const u = x * p.cos - z * p.sin;
      // Something else (an arm, for example) is in front of this point.
      if (x * p.sin + z * p.cos < p.depth[depthIndex(u, y)] - step * 3) continue;
      // A high power lets the best-facing photo win, so photos do not ghost into each other.
      const w = Math.pow(facing, 5) * p.weight;
      const px = p.frame.centerX + u * p.flip * p.frame.pixelsPerUnit;
      const py = p.frame.centerY - y * p.frame.pixelsPerUnit;
      r += w * sampleBilinear(p.rgb, 3, 0, px, py);
      g += w * sampleBilinear(p.rgb, 3, 1, px, py);
      b += w * sampleBilinear(p.rgb, 3, 2, px, py);
      total += w;
    }
    if (total > 0) {
      colors[i * 3] = r / total;
      colors[i * 3 + 1] = g / total;
      colors[i * 3 + 2] = b / total;
      filled[i] = 1;
    }
  }

  spreadColours(colors, filled, indices);
  // Photos are sRGB, but glTF and three.js expect vertex colours in linear light.
  for (let i = 0; i < colors.length; i++) {
    const c = colors[i];
    colors[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  return colors;
}

function buildProjectors(mesh: SurfaceMesh, frames: ViewFrame[]): Projector[] {
  const list: Projector[] = [];
  const has = (id: string) => frames.some((f) => f.view.id === id);
  for (const frame of frames) {
    const rgb = padColours(frame.view.rgb, frame.view.alpha);
    const add = (cos: number, sin: number, flip: 1 | -1) =>
      list.push({
        frame, rgb, cos, sin, flip,
        depth: renderDepth(mesh, cos, sin),
        weight: frame.view.id === 'front' ? 1.5 : frame.view.id === 'three_quarter' ? FALLBACK_WEIGHT : 1,
      });
    add(frame.cos, frame.sin, 1);
    // Characters are nearly symmetric: mirror one side onto the other if it has no photo.
    const missing = frame.view.id === 'right' ? 'left' : frame.view.id === 'left' ? 'right' : null;
    if (missing && !has(missing)) add(-frame.cos, -frame.sin, -1);
  }
  return list;
}

function depthIndex(u: number, y: number): number {
  const c = Math.min(DEPTH_SIZE - 1, Math.max(0, Math.floor((u + 0.5) * DEPTH_SIZE)));
  const r = Math.min(DEPTH_SIZE - 1, Math.max(0, Math.floor((y + 0.5) * DEPTH_SIZE)));
  return r * DEPTH_SIZE + c;
}

/** Nearest surface towards the camera, for every pixel. */
function renderDepth(mesh: SurfaceMesh, cos: number, sin: number): Float32Array {
  const D = DEPTH_SIZE;
  const { positions: p, indices } = mesh;
  const depth = new Float32Array(D * D).fill(-Infinity);
  const sx = [0, 0, 0], sy = [0, 0, 0], sz = [0, 0, 0];
  for (let t = 0; t < indices.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const v = indices[t + k] * 3;
      sx[k] = (p[v] * cos - p[v + 2] * sin + 0.5) * D - 0.5;
      sy[k] = (p[v + 1] + 0.5) * D - 0.5;
      sz[k] = p[v] * sin + p[v + 2] * cos;
    }
    const area = (sx[1] - sx[0]) * (sy[2] - sy[0]) - (sx[2] - sx[0]) * (sy[1] - sy[0]);
    if (Math.abs(area) < 1e-9) continue;
    const x0 = Math.max(0, Math.ceil(Math.min(sx[0], sx[1], sx[2])));
    const x1 = Math.min(D - 1, Math.floor(Math.max(sx[0], sx[1], sx[2])));
    const y0 = Math.max(0, Math.ceil(Math.min(sy[0], sy[1], sy[2])));
    const y1 = Math.min(D - 1, Math.floor(Math.max(sy[0], sy[1], sy[2])));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const b = ((x - sx[0]) * (sy[2] - sy[0]) - (sx[2] - sx[0]) * (y - sy[0])) / area;
        const c = ((sx[1] - sx[0]) * (y - sy[0]) - (x - sx[0]) * (sy[1] - sy[0])) / area;
        if (b < 0 || c < 0 || b + c > 1) continue;
        const d = sz[0] + b * (sz[1] - sz[0]) + c * (sz[2] - sz[0]);
        if (d > depth[y * D + x]) depth[y * D + x] = d;
      }
    }
  }
  return depth;
}

/**
 * Edge pixels of a photo are mixed with its background. This replaces them, and
 * everything outside the character, with the nearest clean colour.
 */
function padColours(rgb: Float32Array, alpha: Float32Array): Float32Array {
  const S = IMAGE_SIZE;
  const out = Float32Array.from(rgb);
  const known = new Uint8Array(S * S);
  const queue = new Int32Array(S * S);
  let tail = 0;
  for (let y = 2; y < S - 2; y++) {
    for (let x = 2; x < S - 2; x++) {
      const i = y * S + x;
      if (alpha[i] > 0.98 && alpha[i - 2] > 0.98 && alpha[i + 2] > 0.98 &&
          alpha[i - 2 * S] > 0.98 && alpha[i + 2 * S] > 0.98) {
        known[i] = 1;
        queue[tail++] = i;
      }
    }
  }
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    const x = i % S;
    const visit = (j: number) => {
      if (known[j]) return;
      known[j] = 1;
      out.copyWithin(j * 3, i * 3, i * 3 + 3);
      queue[tail++] = j;
    };
    if (x > 0) visit(i - 1);
    if (x < S - 1) visit(i + 1);
    if (i >= S) visit(i - S);
    if (i < S * (S - 1)) visit(i + S);
  }
  return out;
}

/** Hidden spots (under arms, soles) take the colour of their painted neighbours. */
function spreadColours(colors: Float32Array, filled: Uint8Array, indices: Uint32Array): void {
  const n = filled.length;
  const sum = new Float32Array(n * 3);
  const count = new Uint16Array(n);
  let missing = 0;
  for (let i = 0; i < n; i++) if (!filled[i]) missing++;
  while (missing > 0) {
    sum.fill(0);
    count.fill(0);
    for (let t = 0; t < indices.length; t++) {
      const a = indices[t];
      if (filled[a]) continue;
      const first = t - (t % 3);
      for (let k = first; k < first + 3; k++) {
        const b = indices[k];
        if (!filled[b]) continue;
        for (let c = 0; c < 3; c++) sum[a * 3 + c] += colors[b * 3 + c];
        count[a]++;
      }
    }
    let done = 0;
    for (let i = 0; i < n; i++) {
      if (filled[i] || !count[i]) continue;
      for (let c = 0; c < 3; c++) colors[i * 3 + c] = sum[i * 3 + c] / count[i];
      filled[i] = 1;
      done++;
    }
    if (done === 0) break;
    missing -= done;
  }
  for (let i = 0; i < n; i++) if (!filled[i]) colors.fill(0.72, i * 3, i * 3 + 3);
}
