import type { ViewId } from '../types';
import { buildSilhouette, inflate, rasterIndex, sampleRaster, Silhouette } from './silhouette';
import { ViewFrame } from './views';

export interface FieldOptions {
  resolution: number;
  halfExtent: number;
  alphaThreshold: number;
  /** 0 = automatic: every direction has to agree. Otherwise how many photos must agree. */
  minHits: number;
  /** 0.2 (boxy, for robots and block characters) to 1 (fully round). */
  roundness: number;
}

/** The three-quarter photo is never exactly 45 degrees, so it may only trim obvious excess. */
const DIAGONAL_SLACK = 0.03;

/**
 * Turns the photos into a signed distance-like grid: positive inside the character,
 * negative outside, zero on the surface. Grid index is (iz * M + iy) * M + ix.
 */
export function buildShapeField(frames: ViewFrame[], options: FieldOptions): Float32Array {
  const { resolution: M, halfExtent, alphaThreshold, minHits } = options;
  const evaluate = minHits > 0
    ? votingShape(frames, alphaThreshold, minHits)
    : roundedShape(frames, alphaThreshold, options.roundness);

  const step = (2 * halfExtent) / (M - 1);
  const limit = step * 4;
  const field = new Float32Array(M * M * M);
  for (let iz = 0; iz < M; iz++) {
    const z = iz * step - halfExtent;
    for (let iy = 0; iy < M; iy++) {
      const y = iy * step - halfExtent;
      for (let ix = 0; ix < M; ix++) {
        const x = ix * step - halfExtent;
        field[(iz * M + iy) * M + ix] = Math.min(limit, Math.max(-limit, evaluate(x, y, z)));
      }
    }
  }
  return field;
}

type Shape = (x: number, y: number, z: number) => number;

function votingShape(frames: ViewFrame[], threshold: number, minHits: number): Shape {
  const shapes = frames.map((f) => buildSilhouette(f, undefined, threshold));
  const needed = Math.min(minHits, frames.length);
  const values = new Float32Array(frames.length);
  return (x, y, z) => {
    for (let i = 0; i < frames.length; i++) {
      values[i] = sampleRaster(shapes[i].sdf, x * frames[i].cos - z * frames[i].sin, y);
    }
    values.sort();
    return values[frames.length - needed];
  };
}

function roundedShape(frames: ViewFrame[], threshold: number, roundness: number): Shape {
  const find = (id: ViewId) => frames.find((f) => f.view.id === id);
  const pair = (a?: ViewFrame, b?: ViewFrame) => {
    const main = a ?? b;
    return main && { frame: main, shape: buildSilhouette(main, a && b, threshold) };
  };
  const front = pair(find('front'), find('back'));
  const side = pair(find('right'), find('left'));
  const diagonal = pair(find('three_quarter'), undefined);

  const project = (f: ViewFrame, x: number, z: number) => x * f.cos - z * f.sin;
  const trim = (value: number, x: number, y: number, z: number) =>
    diagonal
      ? Math.min(value, sampleRaster(diagonal.shape.sdf, project(diagonal.frame, x, z), y) + DIAGONAL_SLACK)
      : value;

  if (front && side) {
    const exponent = 2 / Math.min(1, Math.max(0.2, roundness));
    return (x, y, z) => {
      const u = project(front.frame, x, z);
      const v = project(side.frame, x, z);
      const hull = Math.min(sampleRaster(front.shape.sdf, u, y), sampleRaster(side.shape.sdf, v, y));
      const value = Math.min(hull, crossSection(front.shape, side.shape, u, v, y, exponent));
      return trim(value, x, y, z);
    };
  }

  // Only one direction is known: guess the depth by inflating the outline.
  const only = front ?? side ?? diagonal;
  if (!only) throw new Error('Upload at least one photo.');
  const thickness = inflate(only.shape.mask);
  return (x, y, z) => {
    const u = project(only.frame, x, z);
    const depth = Math.abs(x * only.frame.sin + z * only.frame.cos);
    const half = sampleRaster(thickness, u, y) * 0.85;
    const balloon = (half * half - depth * depth) / (half + depth + 1e-4);
    const value = Math.min(sampleRaster(only.shape.sdf, u, y), balloon);
    return only === diagonal ? value : trim(value, x, y, z);
  };
}

/**
 * Two outlines alone only give a rectangular slice, which makes heads look like boxes.
 * This fits an ellipse into each slice instead.
 */
function crossSection(
  a: Silhouette,
  b: Silhouette,
  u: number,
  v: number,
  y: number,
  exponent: number
): number {
  const i = rasterIndex(u, y);
  const j = rasterIndex(v, y);
  if (!a.mask[i] || !b.mask[j]) return Infinity; // outside: the outline distance decides
  const body = a.isBump[i] || b.isBump[j] ? -0.02 : bodySection(a, b, i, j, u, v, exponent);
  return Math.max(body, bumpSection(a, b, i, j, u, y), bumpSection(b, a, j, i, v, y));
}

/** A bump seen in `b` at pixel j, given a width around the middle of the body seen in `a`. */
function bumpSection(a: Silhouette, b: Silhouette, i: number, j: number, u: number, y: number): number {
  const half = b.bumpHalf[j];
  if (half === 0 || a.isBump[i] || a.limb[i]) return -0.02;
  const halfU = Math.min(a.runHalf[i], half * 1.2);
  const radius = Math.hypot((u - a.runCenter[i]) / halfU, (y - b.bumpCenterY[j]) / half);
  return (1 - radius) * Math.min(halfU, half);
}

function bodySection(
  a: Silhouette,
  b: Silhouette,
  i: number,
  j: number,
  u: number,
  v: number,
  exponent: number
): number {
  // An arm seen from the front cannot also be a tail seen from the side.
  if (a.limb[i] && b.limb[j]) return -0.02;
  let halfU = a.runHalf[i];
  let halfV = b.runHalf[j];
  // Arms and tails would otherwise become as deep as the body next to them.
  if (a.limb[i]) halfV = Math.min(halfV, halfU * 1.3);
  if (b.limb[j]) halfU = Math.min(halfU, halfV * 1.3);
  const du = Math.abs(u - a.runCenter[i]) / halfU;
  const dv = Math.abs(v - b.runCenter[j]) / halfV;
  const radius = Math.pow(Math.pow(du, exponent) + Math.pow(dv, exponent), 1 / exponent);
  return (1 - radius) * Math.min(halfU, halfV);
}
