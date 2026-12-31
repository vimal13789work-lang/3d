import { describe, expect, it } from 'vitest';
import { splitCharacterSheetRgba } from '../engines/generator/characterSheetSplitter';
import { createSampleCharacterSheetRgba } from '../engines/generator/presetModels';
import { generateRiggedTemplateGlb } from '../engines/generator/riggedTemplateBuilder';
import { optimizeGlbBytes } from '../engines/optimizer/glbOptimizer';
import { MAX_MOBILE_GLB_BYTES } from '../types/model';

describe('Single-Image Character Sheet Splitter & Classifier', () => {
  it('auto-detects 4 turnaround panels and identifies front, left, back, and right views', () => {
    const sheet = createSampleCharacterSheetRgba([245, 158, 11], [56, 189, 248]);
    const res = splitCharacterSheetRgba(sheet.rgba, sheet.width, sheet.height, {
      layout: 'auto',
      autoRemoveBg: true,
      targetSize: 128,
    });

    expect(res.panels.length).toBe(4);
    expect(res.panels.map((p) => p.slot)).toEqual(['front', 'left', 'back', 'right']);
    expect(res.views.front?.width).toBe(128);
    expect(res.views.back?.width).toBe(128);
    expect(res.views.left?.width).toBe(128);
    expect(res.views.right?.width).toBe(128);
  });

  it('auto-detects a 2x2 grid character sheet', () => {
    const w = 240;
    const h = 240;
    const rgba = new Uint8ClampedArray(w * h * 4);
    // Solid light background
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 250;
      rgba[i + 1] = 250;
      rgba[i + 2] = 250;
      rgba[i + 3] = 255;
    }

    const paintBox = (
      x0: number,
      y0: number,
      bw: number,
      bh: number,
      color: [number, number, number],
      withEyes = false
    ) => {
      for (let y = y0; y < y0 + bh; y++) {
        for (let x = x0; x < x0 + bw; x++) {
          const i = (y * w + x) * 4;
          rgba[i] = color[0];
          rgba[i + 1] = color[1];
          rgba[i + 2] = color[2];
          rgba[i + 3] = 255;
        }
      }
      if (withEyes) {
        for (let y = y0 + 12; y < y0 + 22; y++) {
          for (let x = x0 + 16; x < x0 + 26; x++) {
            const i = (y * w + x) * 4;
            rgba[i] = 15;
            rgba[i + 1] = 23;
            rgba[i + 2] = 42;
          }
          for (let x = x0 + bw - 26; x < x0 + bw - 16; x++) {
            const i = (y * w + x) * 4;
            rgba[i] = 15;
            rgba[i + 1] = 23;
            rgba[i + 2] = 42;
          }
        }
      }
    };

    paintBox(25, 16, 68, 88, [245, 158, 11], true); // Top-left: wide front with eyes
    paintBox(145, 16, 68, 88, [245, 158, 11], false); // Top-right: wide back
    paintBox(38, 136, 42, 88, [56, 189, 248], false); // Bottom-left: narrow profile
    paintBox(158, 136, 42, 88, [56, 189, 248], false); // Bottom-right: narrow profile

    const res = splitCharacterSheetRgba(rgba, w, h, { layout: 'auto', targetSize: 64 });
    expect(res.panels.length).toBe(4);
    expect(res.layoutDetected).toContain('2x2');
    expect(res.views.front).toBeDefined();
    expect(res.views.back).toBeDefined();
    expect(res.views.left).toBeDefined();
    expect(res.views.right).toBeDefined();
  });

  it('builds and optimizes a <500 KB rigged .glb directly from a split single sheet', async () => {
    const sheet = createSampleCharacterSheetRgba([56, 189, 248], [245, 158, 11]);
    const split = splitCharacterSheetRgba(sheet.rgba, sheet.width, sheet.height, {
      layout: 'row-4',
      targetSize: 128,
    });

    const raw = await generateRiggedTemplateGlb(split.views, {
      name: 'SheetMascot',
      template: 'chibi',
      quadSize: 64,
    });
    const opt = await optimizeGlbBytes(raw.glbBytes);
    expect(opt.stats.underLimit).toBe(true);
    expect(opt.glbBytes.byteLength).toBeLessThanOrEqual(MAX_MOBILE_GLB_BYTES);
  });
});
