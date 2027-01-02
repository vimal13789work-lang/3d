import type { BodyShape, ViewId } from '../types';
import {
  Block, buildMask, buildSilhouette, findBlock, fromMask, inflate, RASTER, rasterIndex, sampleRaster, Silhouette,
} from './silhouette';
import { ViewFrame } from './views';

export interface FieldOptions {
  resolution: number;
  halfExtent: number;
  alphaThreshold: number;
  /** 0 = automatic: every direction has to agree. Otherwise how many photos must agree. */
  minHits: number;
  shape: BodyShape;
}

/**
 * Turns the photos into a signed distance-like grid: positive inside the character,
 * negative outside, zero on the surface. Grid index is (iz * M + iy) * M + ix.
 */
export function buildShapeField(frames: ViewFrame[], options: FieldOptions): Float32Array {
  const { resolution: M, halfExtent, alphaThreshold, minHits } = options;
  const evaluate = minHits > 0
    ? votingShape(frames, alphaThreshold, minHits)
    : roundedShape(frames, alphaThreshold, options.shape);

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

function roundedShape(frames: ViewFrame[], threshold: number, bodyShape: BodyShape): Shape {
  const find = (id: ViewId) => frames.find((f) => f.view.id === id);
  const project = (f: ViewFrame, x: number, z: number) => x * f.cos - z * f.sin;
  const frontFrame = find('front') ?? find('back');
  const sideFrame = find('right') ?? find('left');

  if (frontFrame && sideFrame) {
    const frontMask = buildMask(frontFrame, find('front') && find('back'), threshold);
    const sideMask = buildMask(sideFrame, find('right') && find('left'), threshold, true);
    let frontBlock = findBlock(frontMask);
    let sideBlock = findBlock(sideMask);
    // Only a block when both directions agree on where it ends.
    if (frontBlock && sideBlock && Math.abs(frontBlock.bottom - sideBlock.bottom) < RASTER * 0.06) {
      const bottom = Math.max(frontBlock.bottom, sideBlock.bottom);
      const top = Math.max(frontBlock.top, sideBlock.top);
      frontBlock = { ...frontBlock, bottom, top };
      sideBlock = { ...sideBlock, bottom, top };
    } else {
      frontBlock = sideBlock = null;
    }
    const front = fromMask(frontMask, frontBlock, 'limbs');
    const side = fromMask(sideMask, sideBlock, 'bumps');
    const box = frontBlock && sideBlock && blockShape(frontBlock, sideBlock, bodyShape === 'round' ? 0.6 : 0.04);
    // With a clear block only that block is boxy; arms and legs stay natural.
    const exponent = bodyShape === 'box' && !box ? 8 : 2.2;
    return (x, y, z) => {
      const u = project(frontFrame, x, z);
      const v = project(sideFrame, x, z);
      const hull = Math.min(sampleRaster(front.sdf, u, y), sampleRaster(side.sdf, v, y));
      const value = Math.min(hull, crossSection(front, side, u, v, y, exponent));
      return box ? Math.max(value, box(u, v, y)) : value;
    };
  }

  // Only one direction is known: guess the depth by inflating the outline.
  const frame = frontFrame ?? sideFrame ?? find('three_quarter');
  if (!frame) throw new Error('Upload at least one photo.');
  const opposite = frontFrame ? find('front') && find('back') : find('right') && find('left');
  const shape = buildSilhouette(frame, opposite, threshold);
  const thickness = inflate(shape.mask);
  return (x, y, z) => {
    const u = project(frame, x, z);
    const depth = Math.abs(x * frame.sin + z * frame.cos);
    const half = sampleRaster(thickness, u, y) * 0.85;
    const balloon = (half * half - depth * depth) / (half + depth + 1e-4);
    return Math.min(sampleRaster(shape.sdf, u, y), balloon);
  };
}

/** `rounding` is the corner radius as a share of the block's smallest half size. */
function blockShape(front: Block, side: Block, rounding: number) {
  const middle = (a: number, b: number) => (a + b) / 2 / RASTER - 0.5;
  const half = (a: number, b: number) => (b - a) / 2 / RASTER;
  const [cu, hu] = [middle(front.left, front.right), half(front.left, front.right)];
  const [cv, hv] = [middle(side.left, side.right), half(side.left, side.right)];
  const [cy, hy] = [middle(front.bottom, front.top), half(front.bottom, front.top)];
  const radius = Math.min(hu, hv, hy) * rounding;
  return (u: number, v: number, y: number) => {
    const a = Math.abs(u - cu) - hu + radius;
    const b = Math.abs(v - cv) - hv + radius;
    const c = Math.abs(y - cy) - hy + radius;
    const outside = Math.hypot(Math.max(a, 0), Math.max(b, 0), Math.max(c, 0));
    return radius - outside - Math.min(0, Math.max(a, b, c));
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
  const body = a.isBump[i] || b.isBump[j] ? -0.02 : bodySection(a, b, i, j, u, v, y, exponent);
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
  y: number,
  exponent: number
): number {
  if (a.inBlock[i] && b.inBlock[j]) {
    // The block has its own shape, so only the hidden join with the waist is added here.
    if (!a.waist || !b.waist || y > a.waist.top) return -0.02;
    const radius = Math.hypot((u - a.waist.center) / a.waist.half, (v - b.waist.center) / b.waist.half);
    return (1 - radius) * Math.min(a.waist.half, b.waist.half);
  }
  // An arm seen from the front cannot also be a tail seen from the side.
  if (a.limb[i] && b.limb[j]) return -0.02;
  let halfU = a.runHalf[i];
  let halfV = b.runHalf[j];
  // Arms and tails would otherwise become as deep as the body next to them.
  if (a.limb[i]) halfV = Math.min(halfV, halfU * 1.3);
  if (b.limb[j]) halfU = Math.min(halfU, halfV * 1.3);
  const du = Math.abs(u - a.runCenter[i]) / halfU;
  const dv = Math.abs(v - b.runCenter[j]) / halfV;
  const power = a.limb[i] || b.limb[j] ? 2.2 : exponent;
  const radius = Math.pow(Math.pow(du, power) + Math.pow(dv, power), 1 / power);
  return (1 - radius) * Math.min(halfU, halfV);
}
