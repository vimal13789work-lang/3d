import { describe, expect, it } from 'vitest';
import {
  paintBitmapCaptionRgba,
  parseSheetCaption,
  recognizeCaptionText,
} from '../engines/generator/captionOcr';
import { splitCharacterSheetRgba } from '../engines/generator/characterSheetSplitter';
import { removeBorderBackgroundAndGuides } from '../engines/generator/imageUtils';

function createWhiteGridSheetWithCaptions(): {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
} {
  // 2 rows x 4 columns white sheet (960 x 440) with faint gray horizontal guide lines and printed labels
  const width = 960;
  const height = 440;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 255;
    rgba[i + 1] = 255;
    rgba[i + 2] = 255;
    rgba[i + 3] = 255;
  }

  // Faint horizontal guide lines across the full sheet width behind Row 1 & Row 2
  const guideYs = [36, 74, 118, 152, 246, 284, 330, 366];
  for (const gy of guideYs) {
    for (let x = 20; x < width - 20; x++) {
      for (let dy = 0; dy < 2; dy++) {
        const idx = ((gy + dy) * width + x) * 4;
        rgba[idx] = 224;
        rgba[idx + 1] = 224;
        rgba[idx + 2] = 226;
        rgba[idx + 3] = 255;
      }
    }
  }

  const paintChar = (
    cx: number,
    topY: number,
    bodyW: number,
    bodyH: number,
    withWhiteEyes = false
  ) => {
    const x0 = Math.round(cx - bodyW / 2);
    for (let y = topY; y < topY + bodyH; y++) {
      for (let x = x0; x < x0 + bodyW; x++) {
        const idx = (y * width + x) * 4;
        rgba[idx] = 185;
        rgba[idx + 1] = 28;
        rgba[idx + 2] = 28;
        rgba[idx + 3] = 255;
      }
    }
    if (withWhiteEyes) {
      // Dark visor with white eyes inside
      for (let y = topY + 14; y < topY + 34; y++) {
        for (let x = cx - 18; x < cx + 18; x++) {
          const idx = (y * width + x) * 4;
          rgba[idx] = 15;
          rgba[idx + 1] = 23;
          rgba[idx + 2] = 42;
        }
      }
      for (let y = topY + 20; y < topY + 28; y++) {
        for (let x = cx - 11; x < cx - 5; x++) {
          const idx = (y * width + x) * 4;
          rgba[idx] = 248;
          rgba[idx + 1] = 252;
          rgba[idx + 2] = 255;
        }
        for (let x = cx + 5; x < cx + 11; x++) {
          const idx = (y * width + x) * 4;
          rgba[idx] = 248;
          rgba[idx + 1] = 252;
          rgba[idx + 2] = 255;
        }
      }
    }
  };

  const colCenters = [120, 360, 600, 840];
  // Row 1: deliberate order FRONT, RIGHT, LEFT, BACK
  const row1Labels = ['FRONT VIEW', 'RIGHT PROFILE', 'LEFT PROFILE', 'BACK VIEW'];
  for (let c = 0; c < 4; c++) {
    const narrow = c === 1 || c === 2;
    paintChar(colCenters[c], 30, narrow ? 46 : 74, 128, c === 0);
    paintBitmapCaptionRgba(rgba, width, height, row1Labels[c], colCenters[c], 174, 2);
  }

  // Row 2: extra angle + 3 facial expressions
  const row2Labels = ['TOP-DOWN VIEW', 'HAPPY SMILE', 'SURPRISED', 'CONFUSED'];
  for (let c = 0; c < 4; c++) {
    paintChar(colCenters[c], 240, 74, 128, c >= 1);
    paintBitmapCaptionRgba(rgba, width, height, row2Labels[c], colCenters[c], 386, 2);
  }

  return { rgba, width, height };
}

describe('White-Sheet Grid Slicing & Offline Caption OCR', () => {
  it('reads caption text offline and classifies views, angles, and expressions', () => {
    const w = 300;
    const h = 40;
    const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
    paintBitmapCaptionRgba(rgba, w, h, 'RIGHT PROFILE', 150, 10, 2);

    const text = recognizeCaptionText(rgba, w, { x: 0, y: 0, width: w, height: h });
    expect(text).toBe('RIGHT PROFILE');
    const parsed = parseSheetCaption(text);
    expect(parsed.slot).toBe('right');
    expect(parsed.category).toBe('core-view');

    const exprParsed = parseSheetCaption('HAPPY SMILE');
    expect(exprParsed.category).toBe('expression');
    expect(exprParsed.slot).toBeNull();
  });

  it('ignores faint gray horizontal guide lines, slices white gutters at midpoints, and extracts all 8 grid cells + OCR labels', () => {
    const sheet = createWhiteGridSheetWithCaptions();
    const res = splitCharacterSheetRgba(sheet.rgba, sheet.width, sheet.height, {
      layout: 'auto',
      autoRemoveBg: true,
      targetSize: 128,
    });

    expect(res.gridRows).toBe(2);
    expect(res.gridCols).toBe(4);
    expect(res.panels.length).toBe(8);

    // Core views match exact OCR labels (FRONT, RIGHT, LEFT, BACK) in Row 1
    const row0Panels = res.panels.filter((p) => p.row === 0);
    expect(row0Panels.map((p) => p.assignedSlot)).toEqual([
      'front',
      'right',
      'left',
      'back',
    ]);
    expect(row0Panels.map((p) => p.label)).toEqual([
      'FRONT VIEW',
      'RIGHT PROFILE',
      'LEFT PROFILE',
      'BACK VIEW',
    ]);

    expect(res.views.front).toBeDefined();
    expect(res.views.right).toBeDefined();
    expect(res.views.left).toBeDefined();
    expect(res.views.back).toBeDefined();

    // Expressions and extra angles extracted cleanly from Row 2
    expect(res.expressions.map((e) => e.label)).toEqual([
      'HAPPY SMILE',
      'SURPRISED',
      'CONFUSED',
    ]);
    expect(res.extraAngles.map((a) => a.label)).toEqual(['TOP-DOWN VIEW']);
  });

  it('removes outer white sheet and faint gray guide lines while keeping white eye highlights inside dark outlines', () => {
    const w = 40;
    const h = 40;
    const rgba = new Uint8ClampedArray(w * h * 4);
    // White background + faint horizontal gray line
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const gray = y === 12 ? 225 : 255;
        rgba[i] = gray;
        rgba[i + 1] = gray;
        rgba[i + 2] = gray;
        rgba[i + 3] = 255;
      }
    }
    // Dark outline box (10..30) with bright white eye pixel at center (20,20)
    for (let y = 10; y <= 30; y++) {
      for (let x = 10; x <= 30; x++) {
        const i = (y * w + x) * 4;
        const isInteriorEye = x >= 17 && x <= 23 && y >= 17 && y <= 23;
        rgba[i] = isInteriorEye ? 255 : 20;
        rgba[i + 1] = isInteriorEye ? 255 : 20;
        rgba[i + 2] = isInteriorEye ? 255 : 30;
        rgba[i + 3] = 255;
      }
    }

    const cleaned = removeBorderBackgroundAndGuides(rgba, w, h);
    // Outer guide line pixel (2, 12) must become transparent
    expect(cleaned[(12 * w + 2) * 4 + 3]).toBe(0);
    // Interior white eye pixel (20, 20) must remain opaque!
    expect(cleaned[(20 * w + 20) * 4 + 3]).toBe(255);
  });
});
