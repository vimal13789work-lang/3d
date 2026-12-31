import { describe, expect, it } from 'vitest';
import {
  autoConfigureFromViews,
  deriveCharacterName,
  inferSlotFromFilename,
} from '../engines/generator/autoConfig';
import { splitCharacterSheetRgba } from '../engines/generator/characterSheetSplitter';
import { createSampleCharacterSheetRgba } from '../engines/generator/presetModels';
import { generateRiggedTemplateGlb } from '../engines/generator/riggedTemplateBuilder';
import { optimizeGlbBytes } from '../engines/optimizer/glbOptimizer';
import { MAX_MOBILE_GLB_BYTES, type ViewImageData } from '../types/model';

function makeBoxView(
  w: number,
  h: number,
  headRect: { x: number; y: number; w: number; h: number },
  torsoRect: { x: number; y: number; w: number; h: number },
  opaqueBg = false
): ViewImageData {
  const rgba = new Uint8ClampedArray(w * h * 4);
  if (opaqueBg) {
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 240;
      rgba[i + 1] = 240;
      rgba[i + 2] = 240;
      rgba[i + 3] = 255;
    }
  }
  const fill = (r: { x: number; y: number; w: number; h: number }) => {
    for (let y = r.y; y < r.y + r.h; y++) {
      for (let x = r.x; x < r.x + r.w; x++) {
        const i = (y * w + x) * 4;
        rgba[i] = 245;
        rgba[i + 1] = 158;
        rgba[i + 2] = 11;
        rgba[i + 3] = 255;
      }
    }
  };
  fill(headRect);
  fill(torsoRect);
  return { slot: 'front', width: w, height: h, rgba };
}

describe('Automatic Configuration Engine', () => {
  it('infers view slots from filenames', () => {
    expect(inferSlotFromFilename('cyber_hero_front.png')).toBe('front');
    expect(inferSlotFromFilename('knight-back.jpg')).toBe('back');
    expect(inferSlotFromFilename('bot_left_view.webp')).toBe('left');
    expect(inferSlotFromFilename('mascot-right.png')).toBe('right');
    expect(inferSlotFromFilename('fox_3_4_angle.png')).toBe('threeQuarter');
    expect(inferSlotFromFilename('random_image_01.png')).toBeNull();
  });

  it('derives clean character names from filenames or color fallback', () => {
    expect(deriveCharacterName('astro_fox_sheet.png')).toBe('Astro Fox');
    expect(deriveCharacterName('hero-front.jpg')).toBe('Hero');

    const amberPixels = new Uint8ClampedArray(16 * 16 * 4);
    for (let i = 0; i < amberPixels.length; i += 4) {
      amberPixels[i] = 240;
      amberPixels[i + 1] = 150;
      amberPixels[i + 2] = 20;
      amberPixels[i + 3] = 255;
    }
    expect(deriveCharacterName('x.png', amberPixels)).toBe('Amber Character');
  });

  it('selects silhouette carving for wide non-humanoid shapes and rigged chibi/bot/blocky for characters', () => {
    const wideProp = makeBoxView(
      64,
      64,
      { x: 6, y: 20, w: 52, h: 12 },
      { x: 6, y: 32, w: 52, h: 14 }
    );
    const wideCfg = autoConfigureFromViews({ front: wideProp }, 'hoverboard.png');
    expect(wideCfg.mode).toBe('silhouette');
    expect(wideCfg.autoRemoveBg).toBe(false);

    const chibiView = makeBoxView(
      64,
      64,
      { x: 14, y: 4, w: 36, h: 20 },
      { x: 22, y: 24, w: 20, h: 32 }
    );
    const chibiCfg = autoConfigureFromViews({ front: chibiView }, 'tiny_fox.png');
    expect(chibiCfg.mode).toBe('template');
    expect(chibiCfg.template).toBe('chibi');

    const tallBotView = makeBoxView(
      64,
      64,
      { x: 24, y: 4, w: 16, h: 16 },
      { x: 22, y: 20, w: 20, h: 38 }
    );
    const botCfg = autoConfigureFromViews({ front: tallBotView }, 'tall_bot.png');
    expect(botCfg.mode).toBe('template');
    expect(botCfg.template).toBe('bot');
  });

  it('runs complete zero-config sheet -> autoConfigure -> generate -> <500KB pipeline', async () => {
    const sheet = createSampleCharacterSheetRgba([245, 158, 11], [56, 189, 248]);
    const split = splitCharacterSheetRgba(sheet.rgba, sheet.width, sheet.height, {
      layout: 'auto',
      autoRemoveBg: true,
      targetSize: 128,
    });

    const cfg = autoConfigureFromViews(split.views, 'amber_explorer_sheet.png');
    expect(cfg.name).toBe('Amber Explorer');
    expect(cfg.mode).toBe('template');

    const raw = await generateRiggedTemplateGlb(split.views, {
      name: cfg.name,
      template: cfg.template,
      quadSize: 64,
    });
    const opt = await optimizeGlbBytes(raw.glbBytes, {
      targetMaxBytes: MAX_MOBILE_GLB_BYTES,
    });
    expect(opt.glbBytes.byteLength).toBeLessThanOrEqual(MAX_MOBILE_GLB_BYTES);
    expect(opt.stats.underLimit).toBe(true);
  });
});
