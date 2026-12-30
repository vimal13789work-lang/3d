import { describe, expect, it } from 'vitest';
import {
  buildViewAtlasRgba,
  encodeRgbaToPng,
  extractDominantColor,
  extractSilhouetteMask,
  removeSolidBackground,
} from '../engines/generator/imageUtils';
import { deleteModel, getModelById, listModels, saveModel } from '../storage/modelDb';
import type { ModelRecord } from '../types/model';

describe('Image Processing & Offline Storage', () => {
  it('removes solid corner background while preserving center subject', () => {
    const w = 8;
    const h = 8;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const isCenter = x >= 2 && x <= 5 && y >= 2 && y <= 5;
        rgba[i] = isCenter ? 240 : 255;
        rgba[i + 1] = isCenter ? 120 : 255;
        rgba[i + 2] = isCenter ? 40 : 255;
        rgba[i + 3] = 255;
      }
    }

    const cleaned = removeSolidBackground(rgba, w, h, 35);
    expect(cleaned[3]).toBe(0); // Top-left corner cleared
    const centerIdx = (3 * w + 3) * 4;
    expect(cleaned[centerIdx + 3]).toBe(255); // Center kept opaque
  });

  it('extracts binary silhouette mask and dominant color', () => {
    const w = 16;
    const h = 16;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 4; y < 12; y++) {
      for (let x = 4; x < 12; x++) {
        const i = (y * w + x) * 4;
        rgba[i] = 50;
        rgba[i + 1] = 150;
        rgba[i + 2] = 250;
        rgba[i + 3] = 255;
      }
    }

    const mask = extractSilhouetteMask(rgba, w, h, 8, 8);
    expect(mask.length).toBe(64);
    expect(mask[0]).toBe(0);
    expect(mask[3 * 8 + 3]).toBe(1);

    const dom = extractDominantColor(rgba);
    expect(dom).toEqual([50, 150, 250]);
  });

  it('builds a 2x2 view atlas and valid PNG signature', () => {
    const rgba = new Uint8ClampedArray(16 * 16 * 4).fill(200);
    const atlas = buildViewAtlasRgba(
      { front: { slot: 'front', width: 16, height: 16, rgba } },
      32
    );
    expect(atlas.width).toBe(64);
    expect(atlas.height).toBe(64);

    const png = encodeRgbaToPng(atlas.rgba, atlas.width, atlas.height);
    expect(Array.from(png.slice(0, 4))).toEqual([137, 80, 78, 71]);
  });

  it('saves, lists, fetches, and deletes models in offline storage', async () => {
    const rec: ModelRecord = {
      id: 'test-model-1',
      name: 'Test Character',
      mode: 'template',
      template: 'blocky',
      createdAt: Date.now(),
      rawBytes: 120000,
      optimizedBytes: 42000,
      rawTriangles: 1200,
      optimizedTriangles: 800,
      hasSkeleton: true,
      animations: ['Idle', 'Walk', 'Jump', 'Quirky'],
      glbBytes: new Uint8Array([0x67, 0x6c, 0x54, 0x46]),
    };

    await saveModel(rec);
    const found = await getModelById('test-model-1');
    expect(found?.name).toBe('Test Character');
    expect((await listModels()).some((m) => m.id === 'test-model-1')).toBe(true);

    await deleteModel('test-model-1');
    expect(await getModelById('test-model-1')).toBeUndefined();
  });
});
