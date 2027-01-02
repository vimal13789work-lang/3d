import type { MeshData } from '../types';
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

const CHART = 512;
/** One white pixel, used by triangles that no photo can see. */
const WHITE = 1;

/**
 * Paints the surface with a texture that has one tile ("chart") per photo direction.
 * Every texel mixes all photos that see its 3D point, so neighbouring tiles agree and
 * no seams show, while the detail stays as sharp as the photos.
 */
export function paintSurface(mesh: SurfaceMesh, frames: ViewFrame[], step: number): MeshData {
  const { positions, normals, indices } = mesh;
  const n = positions.length / 3;
  const projectors = buildProjectors(mesh, frames);
  const mix = createMixer(projectors, step);
  const colour = new Float32Array(3);

  const vertexColors = new Float32Array(n * 3);
  const filled = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 3;
    if (!mix(positions[p], positions[p + 1], positions[p + 2], normals[p], normals[p + 2], colour)) continue;
    vertexColors.set(colour, p);
    filled[i] = 1;
  }
  spreadColours(vertexColors, filled, indices);

  const charts = projectors.filter((p) => p.weight > FALLBACK_WEIGHT);
  const chartOf = chooseCharts(mesh, charts, step);
  const width = CHART * charts.length;
  const height = CHART + WHITE;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  charts.forEach((chart, k) => {
    drawChart(mesh, chart, k, chartOf, vertexColors, mix, data, width);
  });

  // Split vertices that are used by more than one chart.
  const slots = charts.length + 1;
  const copies = new Int32Array(n * slots).fill(-1);
  const source: number[] = [];
  const uvs: number[] = [];
  const outIndices = new Uint32Array(indices.length);
  for (let t = 0; t < indices.length; t++) {
    const v = indices[t];
    const k = chartOf[Math.floor(t / 3)];
    const key = v * slots + k + 1;
    if (copies[key] < 0) {
      copies[key] = source.length;
      source.push(v);
      if (k < 0) {
        uvs.push(0.5 / width, (CHART + 0.5) / height);
      } else {
        const { u, row } = toChart(charts[k], positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
        uvs.push((k * CHART + u) / width, row / height);
      }
    }
    outIndices[t] = copies[key];
  }
  const pick = (from: Float32Array) => {
    const to = new Float32Array(source.length * 3);
    source.forEach((v, i) => to.set(from.subarray(v * 3, v * 3 + 3), i * 3));
    return to;
  };
  const colors = pick(vertexColors);
  const white = new Uint8Array(source.length).fill(1);
  for (let t = 0; t < outIndices.length; t++) if (chartOf[Math.floor(t / 3)] < 0) white[outIndices[t]] = 0;
  for (let i = 0; i < source.length; i++) {
    for (let c = i * 3; c < i * 3 + 3; c++) colors[c] = white[i] ? 1 : toLinear(colors[c]);
  }
  return {
    positions: pick(positions),
    normals: pick(normals),
    colors,
    uvs: Float32Array.from(uvs),
    indices: outIndices,
    texture: { data, width, height },
  };
}

/** glTF and three.js expect vertex colours in linear light; photos and textures are sRGB. */
function toLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

type Mixer = (x: number, y: number, z: number, nx: number, nz: number, out: Float32Array) => boolean;

/** Mixes the photos that can see a surface point. Returns false when none can. */
function createMixer(projectors: Projector[], step: number): Mixer {
  return (x, y, z, nx, nz, out) => {
    let r = 0, g = 0, b = 0, total = 0;
    for (const p of projectors) {
      const facing = nx * p.sin + nz * p.cos;
      if (facing < 0.08) continue;
      const u = x * p.cos - z * p.sin;
      // Something else (an arm, for example) is in front of this point.
      if (x * p.sin + z * p.cos < p.depth[depthIndex(u, y)] - step * 3) continue;
      // A high power lets the best-facing photo win, so photos do not ghost into each other.
      const w = Math.pow(facing, 6) * p.weight;
      const px = p.frame.centerX + u * p.flip * p.frame.pixelsPerUnit;
      const py = p.frame.centerY - y * p.frame.pixelsPerUnit;
      r += w * sampleBilinear(p.rgb, 3, 0, px, py);
      g += w * sampleBilinear(p.rgb, 3, 1, px, py);
      b += w * sampleBilinear(p.rgb, 3, 2, px, py);
      total += w;
    }
    if (total === 0) return false;
    out[0] = r / total;
    out[1] = g / total;
    out[2] = b / total;
    return true;
  };
}

function toChart(p: Projector, x: number, y: number, z: number) {
  return {
    u: (x * p.cos - z * p.sin + 0.5) * CHART,
    row: (0.5 - y) * CHART,
    depth: x * p.sin + z * p.cos,
  };
}

/** Best direction for every triangle, or -1 when it is hidden from all of them. */
function chooseCharts(mesh: SurfaceMesh, charts: Projector[], step: number): Int8Array {
  const { positions, normals, indices } = mesh;
  const result = new Int8Array(indices.length / 3).fill(-1);
  for (let t = 0; t < result.length; t++) {
    let best = 0;
    charts.forEach((p, k) => {
      let worst = Infinity;
      for (let c = 0; c < 3; c++) {
        const v = indices[t * 3 + c] * 3;
        const u = positions[v] * p.cos - positions[v + 2] * p.sin;
        const depth = positions[v] * p.sin + positions[v + 2] * p.cos;
        const hidden = depth < p.depth[depthIndex(u, positions[v + 1])] - step * 1.5;
        worst = Math.min(worst, hidden ? 0 : normals[v] * p.sin + normals[v + 2] * p.cos);
      }
      if (worst > Math.max(best, 0.1)) {
        best = worst;
        result[t] = k;
      }
    });
  }
  return result;
}

function drawChart(
  mesh: SurfaceMesh,
  chart: Projector,
  k: number,
  chartOf: Int8Array,
  vertexColors: Float32Array,
  mix: Mixer,
  data: Uint8ClampedArray,
  width: number
): void {
  const { positions, normals, indices } = mesh;
  const known = new Uint8Array(CHART * CHART);
  const depth = new Float32Array(CHART * CHART).fill(-Infinity);
  const colour = new Float32Array(3);
  const at = (array: Float32Array, v: number[], w: number[], c: number) =>
    array[v[0] * 3 + c] * w[0] + array[v[1] * 3 + c] * w[1] + array[v[2] * 3 + c] * w[2];

  for (let t = 0; t < chartOf.length; t++) {
    if (chartOf[t] !== k) continue;
    const v = [indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2]];
    const q = v.map((i) => toChart(chart, positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]));
    const area = (q[1].u - q[0].u) * (q[2].row - q[0].row) - (q[2].u - q[0].u) * (q[1].row - q[0].row);
    if (Math.abs(area) < 1e-9) continue;
    const from = (a: number, b: number, c: number) => Math.max(0, Math.floor(Math.min(a, b, c) - 0.5));
    const to = (a: number, b: number, c: number) => Math.min(CHART - 1, Math.ceil(Math.max(a, b, c) - 0.5));
    for (let y = from(q[0].row, q[1].row, q[2].row); y <= to(q[0].row, q[1].row, q[2].row); y++) {
      for (let x = from(q[0].u, q[1].u, q[2].u); x <= to(q[0].u, q[1].u, q[2].u); x++) {
        const dx = x + 0.5 - q[0].u;
        const dy = y + 0.5 - q[0].row;
        const b = (dx * (q[2].row - q[0].row) - (q[2].u - q[0].u) * dy) / area;
        const c = ((q[1].u - q[0].u) * dy - dx * (q[1].row - q[0].row)) / area;
        const w = [1 - b - c, b, c];
        if (Math.min(...w) < -0.001) continue;
        const i = y * CHART + x;
        const d = q[0].depth * w[0] + q[1].depth * w[1] + q[2].depth * w[2];
        if (d <= depth[i]) continue;
        depth[i] = d;
        known[i] = 1;
        const length = Math.hypot(at(normals, v, w, 0), at(normals, v, w, 1), at(normals, v, w, 2)) || 1;
        const seen = mix(
          at(positions, v, w, 0), at(positions, v, w, 1), at(positions, v, w, 2),
          at(normals, v, w, 0) / length, at(normals, v, w, 2) / length, colour
        );
        if (!seen) for (let ch = 0; ch < 3; ch++) colour[ch] = at(vertexColors, v, w, ch);
        const o = (y * width + k * CHART + x) * 4;
        for (let ch = 0; ch < 3; ch++) data[o + ch] = colour[ch] * 255;
      }
    }
  }
  spreadOutwards(known, CHART, (i, j) => {
    const a = (Math.floor(i / CHART) * width + k * CHART + (i % CHART)) * 4;
    const b = (Math.floor(j / CHART) * width + k * CHART + (j % CHART)) * 4;
    data.copyWithin(b, a, a + 4);
  });
}

/** Visits every unknown pixel once, copying from an already known neighbour. */
function spreadOutwards(known: Uint8Array, size: number, copy: (from: number, to: number) => void): void {
  const queue = new Int32Array(size * size);
  let tail = 0;
  for (let i = 0; i < known.length; i++) if (known[i]) queue[tail++] = i;
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    const x = i % size;
    const visit = (j: number) => {
      if (known[j]) return;
      known[j] = 1;
      copy(i, j);
      queue[tail++] = j;
    };
    if (x > 0) visit(i - 1);
    if (x < size - 1) visit(i + 1);
    if (i >= size) visit(i - size);
    if (i < size * (size - 1)) visit(i + size);
  }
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
  for (let y = 2; y < S - 2; y++) {
    for (let x = 2; x < S - 2; x++) {
      const i = y * S + x;
      if (alpha[i] > 0.98 && alpha[i - 2] > 0.98 && alpha[i + 2] > 0.98 &&
          alpha[i - 2 * S] > 0.98 && alpha[i + 2 * S] > 0.98) {
        known[i] = 1;
      }
    }
  }
  spreadOutwards(known, S, (i, j) => out.copyWithin(j * 3, i * 3, i * 3 + 3));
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
