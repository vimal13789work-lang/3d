import { describe, expect, it } from 'vitest';
import { VIEW_CONFIGS, EngineView, ViewId } from '../types';
import { computeAlpha } from './cutout';
import { buildShapeField } from './field';
import { reconstruct } from './reconstruct';
import { buildMask, rasterIndex } from './silhouette';
import { assignViews, findPanels, readCaption } from './sheet';
import { normaliseDensity, sampleTriplane } from './triplane';
import { buildFrames } from './views';

type Part = { at: number[]; size: number[]; rgb: number[] };

const RED = [0.9, 0.1, 0.1], BLUE = [0.1, 0.2, 0.9], YELLOW = [0.95, 0.8, 0.1];
const character: Part[] = [
  { at: [0, 0.27, 0], size: [0.19, 0.19, 0.17], rgb: RED },
  { at: [0, -0.1, 0], size: [0.13, 0.22, 0.1], rgb: BLUE },
  { at: [-0.21, -0.05, 0], size: [0.045, 0.17, 0.045], rgb: YELLOW },
  { at: [0.21, -0.05, 0], size: [0.045, 0.17, 0.045], rgb: YELLOW },
  { at: [-0.06, -0.33, 0], size: [0.05, 0.13, 0.05], rgb: BLUE },
  { at: [0.06, -0.33, 0], size: [0.05, 0.13, 0.05], rgb: BLUE },
];

/** Renders ellipsoids orthographically, like a photo after background removal. */
function photo(id: ViewId, parts = character, zoom = 400): EngineView {
  const S = 512;
  const yaw = VIEW_CONFIGS[id].defaultYaw;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const rgb = new Float32Array(S * S * 3).fill(0.5);
  const alpha = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++) {
    const u = ((i % S) - 255.5) / zoom;
    const y = (255.5 - Math.floor(i / S)) / zoom;
    let nearest = -Infinity;
    for (const { at, size, rgb: colour } of parts) {
      const o = [u * c - at[0], y - at[1], -u * s - at[2]];
      const d = [s, 0, c];
      let A = 0, B = 0, C = -1;
      for (let k = 0; k < 3; k++) {
        A += (d[k] / size[k]) ** 2;
        B += (o[k] * d[k]) / size[k] ** 2;
        C += (o[k] / size[k]) ** 2;
      }
      if (B * B < A * C) continue;
      const t = (-B + Math.sqrt(B * B - A * C)) / A;
      if (t <= nearest) continue;
      nearest = t;
      alpha[i] = 1;
      rgb.set(colour, i * 3);
    }
  }
  return { id, yaw, rgb, alpha, tensorCHW: new Float32Array(0) };
}

const options = { resolution: 64, alphaThreshold: 0.35, minHits: 0, shape: 'auto' as const, smoothPasses: 1 };
const four: ViewId[] = ['front', 'right', 'back', 'left'];

/** Overlap with the true shape: 1 is perfect. */
function overlap(ids: ViewId[], minHits = 0): number {
  const frames = buildFrames(ids.map((id) => photo(id)), 0.35);
  const M = 64;
  const field = buildShapeField(frames, { ...options, minHits, halfExtent: 0.5 });
  const scale = frames[0].pixelsPerUnit / 400;
  const middle = (255.5 - frames[0].centerY) / 400;
  let both = 0, either = 0;
  for (let i = 0; i < field.length; i++) {
    const p = [i % M, Math.floor(i / M) % M, Math.floor(i / M / M)].map((v) => (v / (M - 1) - 0.5) * scale);
    p[1] += middle;
    const truth = character.some(({ at, size }) => p.reduce((t, v, k) => t + ((v - at[k]) / size[k]) ** 2, 0) < 1);
    if (truth && field[i] > 0) both++;
    if (truth || field[i] > 0) either++;
  }
  return both / either;
}

describe('shape', () => {
  it('matches the real character from four photos', () => {
    expect(overlap(four)).toBeGreaterThan(0.85);
  });
  it('beats the old two-votes rule by far', () => {
    expect(overlap(four)).toBeGreaterThan(overlap(four, 2) * 1.5);
  });
  it('gives a sensible body from a front and back photo only', () => {
    expect(overlap(['front', 'back'])).toBeGreaterThan(0.65);
  });
  it('accepts a three-quarter photo without losing the shape', () => {
    expect(overlap([...four, 'three_quarter'])).toBeGreaterThan(0.85);
  });
  it('ignores different zoom levels between photos', () => {
    const scales = buildFrames([photo('front'), photo('right', character, 250)], 0.35);
    expect(scales[0].pixelsPerUnit / scales[1].pixelsPerUnit).toBeCloseTo(400 / 250, 1);
  });
  it('keeps a nose narrow instead of making it as wide as the head', () => {
    const parts = [
      { at: [0, 0, 0], size: [0.3, 0.4, 0.3], rgb: RED },
      { at: [0, 0, 0.31], size: [0.04, 0.04, 0.08], rgb: YELLOW },
    ];
    const frames = buildFrames(four.map((id) => photo(id, parts)), 0.35);
    const M = 64;
    const field = buildShapeField(frames, { ...options, halfExtent: 0.5 });
    const k = 400 / frames[0].pixelsPerUnit;
    const center = (frames[1].centerX - 255.5) / 400;
    const at = (x: number, z: number) => {
      const g = (v: number) => Math.round((v + 0.5) * (M - 1));
      return field[(g((z - center) * k) * M + g(0)) * M + g(x * k)];
    };
    expect(at(0, 0.35)).toBeGreaterThan(0);
    expect(at(0.1, 0.35)).toBeLessThan(0);
  });
});

describe('mesh', () => {
  it('is closed, points outwards and carries the right colours', async () => {
    const mesh = await reconstruct(four.map((id) => photo(id)), options);
    // Vertices are split between texture tiles, so join them again by position.
    const first = new Map<string, number>();
    const weld = (v: number) => {
      const key = mesh.positions.subarray(v * 3, v * 3 + 3).join();
      if (!first.has(key)) first.set(key, v);
      return first.get(key)!;
    };
    const edges = new Map<string, number>();
    let volume = 0;
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const [a, b, c] = [...mesh.indices.subarray(t, t + 3)].map(weld);
      for (const [p, q] of [[a, b], [b, c], [c, a]]) {
        const key = p < q ? `${p},${q}` : `${q},${p}`;
        edges.set(key, (edges.get(key) ?? 0) + (p < q ? 1 : -1));
      }
      const [A, B, C] = [a, b, c].map((v) => mesh.positions.subarray(v * 3, v * 3 + 3));
      volume += (A[0] * (B[1] * C[2] - B[2] * C[1]) + A[1] * (B[2] * C[0] - B[0] * C[2]) + A[2] * (B[0] * C[1] - B[1] * C[0])) / 6;
    }
    expect([...edges.values()].every((v) => v === 0)).toBe(true);
    expect(volume).toBeGreaterThan(0);

    // The torso side is hidden behind the arm in the side photo and must not turn yellow.
    let torso = 0, yellow = 0;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const [x, y] = [mesh.positions[i], mesh.positions[i + 1]];
      if (Math.abs(x) > 0.15 || y > 0 || y < -0.15) continue;
      torso++;
      const v = i / 3;
      const { data, width, height } = mesh.texture;
      const texel = (Math.floor(mesh.uvs[v * 2 + 1] * height) * width + Math.floor(mesh.uvs[v * 2] * width)) * 4;
      if (data[texel] * mesh.colors[i] > data[texel + 2] * mesh.colors[i + 2]) yellow++;
    }
    expect(torso).toBeGreaterThan(50);
    expect(yellow / torso).toBeLessThan(0.05);
  });
});

describe('cutout', () => {
  it('does not leak into a pale character and drops specks', () => {
    const w = 60, h = 60;
    const data = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let y = 15; y < 45; y++) for (let x = 15; x < 45; x++) data.set([205, 205, 205, 255], (y * w + x) * 4);
    data.set([0, 0, 0, 255], (5 * w + 5) * 4);
    const alpha = computeAlpha(data, w, h, 0.12);
    expect(alpha[30 * w + 30]).toBe(1);
    expect(alpha[2 * w + 30]).toBe(0);
    expect(alpha[5 * w + 5]).toBe(0);
  });
});

describe('TripoSR helpers', () => {
  it('samples the three planes in XY, XZ, YZ order', () => {
    const planes = new Float32Array(3 * 2 * 2);
    for (let p = 0; p < 3; p++) planes.set([0, 1, 10, 11].map((v) => v + p * 100), p * 4);
    const out = new Float32Array(3);
    sampleTriplane(planes, 1, 2, 2, Float32Array.from([0.5, -0.5, 0.5]), out, 0);
    expect([...out]).toEqual([1, 111, 210]);
  });
  it('puts the surface at the same place for both kinds of export', () => {
    const activated = Float32Array.from([25, 50]);
    const raw = Float32Array.from([Math.log(25) + 1, -3]);
    normaliseDensity(activated);
    normaliseDensity(raw);
    expect(activated[0]).toBeCloseTo(0);
    expect(raw[0]).toBeCloseTo(0);
    expect(raw[1]).toBeLessThan(0);
  });
});

describe('character sheets', () => {
  it('understands captions', () => {
    const cases: [string, ReturnType<typeof readCaption>][] = [
      ['FRONT VIEW', 'front'], ['BACK VIEW', 'back'], ['RIGHT PROFILE VIEW', 'right'], ['Left side', 'left'],
      ['FRONT-LEFT 3/4 VIEW', 'three_quarter'], ['FRONT-RIGHT 3/4 VIEW', 'unused'], ['REAR-LEFT 3/4 VIEW', 'unused'],
      ['LOW-ANGLE FRONT VIEW', 'unused'], ['TOP-DOWN OVERHEAD VIEW', 'unused'], ['side view', 'side'],
      ['IMG_2041', null], ['my_front', 'front'], ['', null],
    ];
    for (const [text, meaning] of cases) expect([text, readCaption(text)]).toEqual([text, meaning]);
  });

  it('separates figures, keeps loose pieces and finds captions', () => {
    const w = 200, h = 120;
    const alpha = new Float32Array(w * h);
    const fill = (x: number, y: number, fw: number, fh: number) => {
      for (let j = y; j < y + fh; j++) alpha.fill(1, j * w + x, j * w + x + fw);
    };
    fill(20, 10, 30, 70);
    fill(52, 30, 5, 10); // a hand floating beside the first figure
    fill(120, 12, 30, 68);
    fill(25, 86, 8, 6); // caption letters
    fill(36, 86, 8, 6);
    const panels = findPanels(alpha, w, h);
    expect(panels.length).toBe(2);
    expect(panels[0].figure).toEqual({ x: 20, y: 10, w: 37, h: 70 });
    expect(panels[0].caption).toEqual({ x: 25, y: 86, w: 19, h: 6 });
    expect(panels[1].caption).toBeNull();
  });

  it('recognises unlabelled views in any order', () => {
    const parts: Part[] = [
      ...character,
      { at: [-0.07, 0.3, 0.15], size: [0.03, 0.04, 0.04], rgb: [0.05, 0.05, 0.05] },
      { at: [0.07, 0.3, 0.15], size: [0.03, 0.04, 0.04], rgb: [0.05, 0.05, 0.05] },
      { at: [-0.06, -0.45, 0.05], size: [0.05, 0.03, 0.1], rgb: BLUE },
      { at: [0.06, -0.45, 0.05], size: [0.05, 0.03, 0.1], rgb: BLUE },
    ];
    const look = (id: ViewId) => {
      const p = photo(id, parts);
      const rgba = new Uint8ClampedArray(512 * 512 * 4);
      for (let i = 0; i < 512 * 512; i++) {
        for (let c = 0; c < 3; c++) rgba[i * 4 + c] = p.rgb[i * 3 + c] * 255;
        rgba[i * 4 + 3] = p.alpha[i] * 255;
      }
      return { rgba, size: 512, height: 1 };
    };
    for (const order of [four, ['back', 'left', 'front', 'right'], ['right', 'back', 'left', 'front']] as ViewId[][]) {
      expect(assignViews(order.map(look), order.map(() => null))).toEqual(order);
    }
  });
});

describe('box-shaped characters', () => {
  it('keeps the corners of a box head but still rounds the legs', () => {
    const S = 512;
    const boxPhoto = (id: ViewId): EngineView => {
      const front = id === 'front' || id === 'back';
      const alpha = new Float32Array(S * S);
      const fill = (x0: number, x1: number, y0: number, y1: number) => {
        for (let y = y0; y < y1; y++) alpha.fill(1, y * S + x0, y * S + x1);
      };
      fill(front ? 156 : 206, front ? 356 : 306, 40, 240);
      fill(front ? 196 : 226, front ? 316 : 286, 240, 470);
      return { id, yaw: VIEW_CONFIGS[id].defaultYaw, alpha, rgb: new Float32Array(S * S * 3), tensorCHW: new Float32Array(0) };
    };
    const frames = buildFrames(four.map(boxPhoto), 0.35);
    const M = 96;
    const field = buildShapeField(frames, { ...options, resolution: M, halfExtent: 0.5 });
    const k = 1 / frames[0].pixelsPerUnit;
    const g = (v: number) => Math.round((v + 0.5) * (M - 1));
    const at = (x: number, y: number, z: number) => field[(g(z * k) * M + g(y * k)) * M + g(x * k)];
    expect(at(90, 120, 40)).toBeGreaterThan(0);
    expect(at(54, -100, 24)).toBeLessThan(0);

    const rounded = buildShapeField(frames, { ...options, shape: 'round', resolution: M, halfExtent: 0.5 });
    const corner = (f: Float32Array) => f[(g(46 * k) * M + g(120 * k)) * M + g(96 * k)];
    expect(corner(field)).toBeGreaterThan(0);
    expect(corner(rounded)).toBeLessThan(0);
  });
});

describe('arms beside a box', () => {
  it('keeps the shoulders over the whole height of the box', () => {
    const S = 512;
    const boxPhoto = (id: ViewId): EngineView => {
      const front = id === 'front' || id === 'back';
      const alpha = new Float32Array(S * S);
      const fill = (x0: number, x1: number, y0: number, y1: number) => {
        for (let y = y0; y < y1; y++) alpha.fill(1, y * S + x0, y * S + x1);
      };
      fill(front ? 156 : 206, front ? 356 : 306, 40, 240);
      fill(front ? 196 : 226, front ? 316 : 286, 240, 470);
      if (front) {
        fill(110, 156, 90, 280);
        fill(356, 402, 90, 280);
      }
      return { id, yaw: VIEW_CONFIGS[id].defaultYaw, alpha, rgb: new Float32Array(S * S * 3), tensorCHW: new Float32Array(0) };
    };
    const M = 96;
    for (const shape of ['auto', 'round', 'box'] as const) {
      const frames = buildFrames(four.map(boxPhoto), 0.35);
      const field = buildShapeField(frames, { ...options, shape, resolution: M, halfExtent: 0.5 });
      const k = 1 / frames[0].pixelsPerUnit;
      const g = (v: number) => Math.round((v + 0.5) * (M - 1));
      for (const row of [100, 130, 200, 260]) {
        expect(field[(g(0) * M + g((255 - row) * k)) * M + g(123 * k)]).toBeGreaterThan(0);
      }
    }
  });
});

describe('feet', () => {
  it('ignores the far foot that a side photo shows above the near one', () => {
    const S = 512;
    const alpha = new Float32Array(S * S);
    const fill = (x0: number, x1: number, y0: number, y1: number) => {
      for (let y = y0; y < y1; y++) alpha.fill(1, y * S + x0, y * S + x1);
    };
    fill(200, 280, 40, 470); // body and near leg
    fill(200, 350, 455, 470); // near foot
    fill(280, 352, 428, 442); // far foot
    const view: EngineView = { id: 'right', yaw: 0, alpha, rgb: new Float32Array(0), tensorCHW: new Float32Array(0) };
    const [frame] = buildFrames([view], 0.35);
    const mask = buildMask(frame, undefined, 0.35, true);
    const at = (px: number, py: number) =>
      mask[rasterIndex((px - frame.centerX) / frame.pixelsPerUnit, (frame.centerY - py) / frame.pixelsPerUnit)];
    expect(at(320, 435)).toBe(0);
    expect(at(320, 462)).toBe(1);
    expect(at(240, 435)).toBe(1);
  });
});
