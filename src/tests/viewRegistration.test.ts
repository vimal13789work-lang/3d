import { describe, expect, it } from 'vitest';
import { removeHorizontalGuideLines } from '../engines/generator/imageUtils';
import {
  buildPartSegmentedMiniatureMesh,
  segmentCharacterViews,
} from '../engines/generator/partSegmenter';
import type { ViewImageData, ViewSlot } from '../types/model';

const SIZE = 100;

function view(slot: ViewSlot): ViewImageData {
  return { slot, width: SIZE, height: SIZE, rgba: new Uint8ClampedArray(SIZE * SIZE * 4) };
}

/** Fills [x0, x1) x [y0, y1). */
function rect(v: ViewImageData, x0: number, x1: number, y0: number, y1: number, c: number[]) {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) v.rgba.set([c[0], c[1], c[2], 255], (y * SIZE + x) * 4);
  }
}

const alphaAt = (rgba: Uint8ClampedArray, x: number, y: number) => rgba[(y * SIZE + x) * 4 + 3];

/** Range of source-image coordinates a quadrant's vertices sample, as 0..1. */
function sampledRange(uvs: number[], right: boolean, bottom: boolean) {
  const u: number[] = [];
  const v: number[] = [];
  for (let i = 0; i < uvs.length; i += 2) {
    if (uvs[i] >= 0.5 !== right || uvs[i + 1] >= 0.5 !== bottom) continue;
    u.push(uvs[i] * 2 - (right ? 1 : 0));
    v.push(uvs[i + 1] * 2 - (bottom ? 1 : 0));
  }
  return { u0: Math.min(...u), u1: Math.max(...u), v0: Math.min(...v), v1: Math.max(...v) };
}

describe('guide line removal', () => {
  const GREY = [220, 220, 222];

  it('keeps a wide white torso', () => {
    const v = view('front');
    rect(v, 15, 85, 30, 70, GREY);
    const out = removeHorizontalGuideLines(v.rgba, SIZE, SIZE);
    expect(alphaAt(out, 50, 50)).toBe(255);
    expect(alphaAt(out, 50, 30)).toBe(255);
  });

  it('removes a thin line without cutting the figure it crosses', () => {
    const v = view('front');
    rect(v, 40, 60, 20, 80, [200, 40, 40]);
    rect(v, 0, SIZE, 50, 52, GREY);
    const out = removeHorizontalGuideLines(v.rgba, SIZE, SIZE);
    expect(alphaAt(out, 5, 50)).toBe(0);
    expect(alphaAt(out, 90, 51)).toBe(0);
    expect(alphaAt(out, 50, 50)).toBe(255);
    expect(alphaAt(out, 50, 51)).toBe(255);
  });
});

describe('texture registration across differently framed views', () => {
  it('samples each view inside its own figure bounds', () => {
    const front = view('front');
    rect(front, 5, 95, 25, 75, [200, 40, 40]);
    const back = view('back');
    rect(back, 20, 60, 10, 90, [40, 200, 40]);
    const left = view('left');
    rect(left, 35, 65, 5, 95, [40, 40, 200]);
    const views = { front, back, left };
    const { uvs } = buildPartSegmentedMiniatureMesh(views, segmentCharacterViews(views), {
      jointNames: ['Hips', 'Torso', 'Head'],
    });

    const b = sampledRange(uvs, true, false);
    expect(b.u0).toBeCloseTo(0.2, 1);
    expect(b.u1).toBeCloseTo(0.6, 1);
    expect(b.v0).toBeCloseTo(0.1, 1);
    expect(b.v1).toBeCloseTo(0.9, 1);

    const l = sampledRange(uvs, false, true);
    expect(l.v0).toBeCloseTo(0.05, 1);
    expect(l.v1).toBeCloseTo(0.95, 1);
  });
});
