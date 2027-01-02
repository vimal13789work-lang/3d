import type { EngineView } from '../types';

export const IMAGE_SIZE = 512;

/**
 * Maps world space (x right, y up, z towards the front camera) to pixels of one photo.
 *
 * Every photo is matched by the character's HEIGHT, the only measurement that stays the
 * same from all sides. Matching by the longest side would make a wide front view and a
 * narrow side view disagree about how big the character is.
 */
export interface ViewFrame {
  view: EngineView;
  cos: number;
  sin: number;
  centerX: number;
  centerY: number;
  pixelsPerUnit: number;
}

export function buildFrames(views: EngineView[], alphaThreshold: number): ViewFrame[] {
  const S = IMAGE_SIZE;
  const boxes = views.map((view) => {
    let x0 = S, x1 = -1, y0 = S, y1 = -1;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        if (view.alpha[y * S + x] < alphaThreshold) continue;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
    if (x1 < 0) throw new Error(`No character found in the ${view.id.replace('_', ' ')} photo.`);
    return { x0, y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  });

  const widest = Math.max(1, ...boxes.map((b) => b.w / b.h));
  const worldHeight = 0.94 / widest;

  return views.map((view, i) => ({
    view,
    cos: Math.cos(view.yaw),
    sin: Math.sin(view.yaw),
    centerX: boxes[i].x0 + boxes[i].w / 2 - 0.5,
    centerY: boxes[i].y0 + boxes[i].h / 2 - 0.5,
    pixelsPerUnit: boxes[i].h / worldHeight,
  }));
}

export function sampleBilinear(
  image: Float32Array,
  channels: number,
  channel: number,
  px: number,
  py: number
): number {
  const S = IMAGE_SIZE;
  const x = Math.min(S - 1, Math.max(0, px));
  const y = Math.min(S - 1, Math.max(0, py));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(S - 1, x0 + 1);
  const y1 = Math.min(S - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const at = (xx: number, yy: number) => image[(yy * S + xx) * channels + channel];
  return (
    (at(x0, y0) * (1 - fx) + at(x1, y0) * fx) * (1 - fy) +
    (at(x0, y1) * (1 - fx) + at(x1, y1) * fx) * fy
  );
}
