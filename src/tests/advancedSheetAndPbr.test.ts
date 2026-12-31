import { describe, expect, it } from 'vitest';
import {
  paintBitmapCaptionRgba,
  parseSheetCaption,
} from '../engines/generator/captionOcr';
import {
  extractMultiCharacterSetsFromSheet,
  splitCharacterSheetRgba,
} from '../engines/generator/characterSheetSplitter';
import {
  blendCloseupDetailIntoFront,
  blendTopDownCrownIntoViews,
  buildEmissiveGlowMapRgba,
  buildMetallicRoughnessMapRgba,
  buildSobelNormalMapRgba,
  deskewSheetRgba,
  detectPixelArtStyle,
  magicWandEraseRgba,
  mirrorViewRgba,
  recolorViewRgba,
  reKeyViewBackground,
  stripFloorContactShadow,
  synthesizeMissingViews,
  trimAndCenterViewRgba,
} from '../engines/generator/sheetEnhancements';
import type { ViewImageData } from '../types/model';

function makeSolidView(
  w: number,
  h: number,
  fill: [number, number, number, number] = [0, 0, 0, 0]
): ViewImageData {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = fill[0];
    rgba[i + 1] = fill[1];
    rgba[i + 2] = fill[2];
    rgba[i + 3] = fill[3];
  }
  return { slot: 'front', width: w, height: h, rgba };
}

describe('Advanced Sheet Splitting, Multilingual OCR & PBR Enhancements', () => {
  it('classifies Spanish, French, Hindi, and Japanese character sheet captions', () => {
    expect(parseSheetCaption('FRENTE').slot).toBe('front');
    expect(parseSheetCaption('ESPALDA').slot).toBe('back');
    expect(parseSheetCaption('IZQUIERDA').slot).toBe('left');
    expect(parseSheetCaption('DERECHA').slot).toBe('right');

    expect(parseSheetCaption('DEVANT').slot).toBe('front');
    expect(parseSheetCaption('DOS').slot).toBe('back');
    expect(parseSheetCaption('GAUCHE').slot).toBe('left');
    expect(parseSheetCaption('DROITE').slot).toBe('right');

    expect(parseSheetCaption('सामने').slot).toBe('front');
    expect(parseSheetCaption('पीछे').slot).toBe('back');
    expect(parseSheetCaption('बायां').slot).toBe('left');
    expect(parseSheetCaption('दायां').slot).toBe('right');
    expect(parseSheetCaption('SAMNE').slot).toBe('front');

    expect(parseSheetCaption('正面').slot).toBe('front');
    expect(parseSheetCaption('背面').slot).toBe('back');
    expect(parseSheetCaption('左').slot).toBe('left');
    expect(parseSheetCaption('右').slot).toBe('right');
    expect(parseSheetCaption('SHOMEN').category).toBe('other');
    expect(parseSheetCaption('MAE').slot).toBe('front');
  });

  it('strips bottom contact shadows while preserving opaque colored boots', () => {
    const view = makeSolidView(40, 40, [0, 0, 0, 0]);
    // Opaque red boots near y=32..36
    for (let y = 32; y <= 35; y++) {
      for (let x = 14; x <= 26; x++) {
        const idx = (y * 40 + x) * 4;
        view.rgba[idx] = 205;
        view.rgba[idx + 1] = 30;
        view.rgba[idx + 2] = 30;
        view.rgba[idx + 3] = 255;
      }
    }
    // Semi-transparent gray floor puddle shadow at y=37..39
    for (let y = 37; y <= 39; y++) {
      for (let x = 10; x <= 30; x++) {
        const idx = (y * 40 + x) * 4;
        view.rgba[idx] = 175;
        view.rgba[idx + 1] = 175;
        view.rgba[idx + 2] = 178;
        view.rgba[idx + 3] = 140;
      }
    }

    const stripped = stripFloorContactShadow(view.rgba, 40, 40);
    // Boot stays intact
    expect(stripped[(33 * 40 + 20) * 4 + 3]).toBe(255);
    // Shadow pixel cleared
    expect(stripped[(38 * 40 + 20) * 4 + 3]).toBe(0);
  });

  it('trims/centers foreground, magic-wand erases, and re-keys white backgrounds', () => {
    const view = makeSolidView(64, 64, [250, 250, 250, 255]);
    // Character block offset top-left
    for (let y = 4; y < 28; y++) {
      for (let x = 4; x < 24; x++) {
        const idx = (y * 64 + x) * 4;
        view.rgba[idx] = 210;
        view.rgba[idx + 1] = 45;
        view.rgba[idx + 2] = 40;
        view.rgba[idx + 3] = 255;
      }
    }

    // Re-key border background -> transparent around white pixels
    const keyed = reKeyViewBackground(view, 40);
    expect(keyed.rgba[3]).toBe(0);
    expect(keyed.rgba[(15 * 64 + 14) * 4 + 3]).toBe(255);

    // Center & trim
    const centered = trimAndCenterViewRgba(keyed.rgba, 64, 64, 0.08);
    expect(centered[(32 * 64 + 32) * 4 + 3]).toBe(255);

    // Magic-wand erase from center removes red region, leaves empty border untouched
    const erased = magicWandEraseRgba(centered, 64, 64, 32, 32, 30);
    expect(erased[(32 * 64 + 32) * 4 + 3]).toBe(0);
  });

  it('synthesizes missing opposite profile and estimated back view from front/right', () => {
    const front = makeSolidView(48, 48, [0, 0, 0, 0]);
    for (let y = 6; y < 42; y++) {
      for (let x = 14; x < 34; x++) {
        const i = (y * 48 + x) * 4;
        front.rgba[i] = 190;
        front.rgba[i + 1] = 36;
        front.rgba[i + 2] = 36;
        front.rgba[i + 3] = 255;
      }
    }
    // Glowing cyan eyes inside dark visor on front head
    for (let y = 10; y < 16; y++) {
      for (let x = 18; x < 30; x++) {
        const i = (y * 48 + x) * 4;
        front.rgba[i] = 30;
        front.rgba[i + 1] = 20;
        front.rgba[i + 2] = 25;
      }
    }

    const right = makeSolidView(48, 48, [0, 0, 0, 0]);
    right.slot = 'right';
    for (let y = 10; y < 40; y++) {
      for (let x = 28; x < 40; x++) {
        const i = (y * 48 + x) * 4;
        right.rgba[i] = 220;
        right.rgba[i + 1] = 165;
        right.rgba[i + 2] = 40;
        right.rgba[i + 3] = 255;
      }
    }

    const mirrored = mirrorViewRgba(right, 'left');
    // Pixel shifted from right x=35 -> left x=12
    expect(mirrored.rgba[(20 * 48 + 12) * 4 + 3]).toBe(255);

    const { views, synthesizedSlots } = synthesizeMissingViews({ front, right });
    expect(synthesizedSlots).toContain('left');
    expect(synthesizedSlots).toContain('back');
    expect(views.left).toBeDefined();
    expect(views.back).toBeDefined();
    // Visor dark band replaced with red back-of-helmet armor
    const helmetBackIdx = (12 * 48 + 24) * 4;
    expect(views.back!.rgba[helmetBackIdx]).toBeGreaterThan(100);
  });

  it('blends closeup details & top-down crown color and detects pixel-art sprites', () => {
    const front = makeSolidView(64, 64, [0, 0, 0, 0]);
    for (let y = 4; y < 60; y++) {
      for (let x = 14; x < 50; x++) {
        const i = (y * 64 + x) * 4;
        front.rgba[i] = 160;
        front.rgba[i + 1] = 30;
        front.rgba[i + 2] = 30;
        front.rgba[i + 3] = 255;
      }
    }

    const closeup = makeSolidView(64, 64, [0, 220, 255, 255]);
    const enhancedFront = blendCloseupDetailIntoFront(front, closeup);
    const chestIdx = (32 * 64 + 32) * 4;
    expect(enhancedFront.rgba[chestIdx + 2]).toBeGreaterThan(100);

    const topDown = makeSolidView(64, 64, [240, 200, 30, 255]);
    const withCrown = blendTopDownCrownIntoViews({ front }, topDown);
    const crownIdx = (5 * 64 + 32) * 4;
    expect(withCrown.front!.rgba[crownIdx + 1]).toBeGreaterThan(70);

    // Blocky 2-color pixel art sprite -> detected as pixel art
    const pixelSprite = makeSolidView(64, 64, [32, 32, 180, 255]);
    for (let y = 16; y < 48; y++) {
      for (let x = 16; x < 48; x++) {
        const i = (y * 64 + x) * 4;
        pixelSprite.rgba[i] = 240;
        pixelSprite.rgba[i + 1] = 60;
        pixelSprite.rgba[i + 2] = 40;
      }
    }
    expect(detectPixelArtStyle(pixelSprite)).toBe(true);

    // Smooth continuous gradient -> not pixel art
    const smoothGrad = makeSolidView(64, 64, [0, 0, 0, 255]);
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const i = (y * 64 + x) * 4;
        smoothGrad.rgba[i] = x * 4;
        smoothGrad.rgba[i + 1] = y * 4;
        smoothGrad.rgba[i + 2] = ((x + y) * 2) & 255;
        smoothGrad.rgba[i + 3] = 255;
      }
    }
    expect(detectPixelArtStyle(smoothGrad)).toBe(false);
  });

  it('auto-deskews a tilted white sheet and supports manual cut lines + multi-row character sets', () => {
    // 1. Deskew tilted horizontal bars
    const w = 240;
    const h = 160;
    const tilted = new Uint8ClampedArray(w * h * 4).fill(255);
    const tiltRad = (3.5 * Math.PI) / 180;
    for (const baseY of [40, 80, 120]) {
      for (let x = 20; x < w - 20; x++) {
        const y = Math.round(baseY + (x - w / 2) * Math.tan(tiltRad));
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy >= 0 && yy < h) {
            const idx = (yy * w + x) * 4;
            tilted[idx] = 25;
            tilted[idx + 1] = 25;
            tilted[idx + 2] = 25;
            tilted[idx + 3] = 255;
          }
        }
      }
    }
    const deskewed = deskewSheetRgba(tilted, w, h);
    expect(Math.abs(deskewed.appliedAngleDeg)).toBeGreaterThanOrEqual(1.2);

    // 2. Two independent character rows (4 cols x 2 rows) -> extractMultiCharacterSetsFromSheet
    const sw = 640;
    const sh = 340;
    const sheet = new Uint8ClampedArray(sw * sh * 4).fill(255);
    const labels = ['FRONT', 'BACK', 'LEFT', 'RIGHT'];
    for (let r = 0; r < 2; r++) {
      const topY = r * 170 + 18;
      for (let c = 0; c < 4; c++) {
        const cx = c * 160 + 80;
        const x0 = cx - 26;
        const x1 = cx + 26;
        for (let y = topY; y < topY + 100; y++) {
          for (let x = x0; x < x1; x++) {
            const idx = (y * sw + x) * 4;
            sheet[idx] = r === 0 ? 210 : 40;
            sheet[idx + 1] = r === 0 ? 45 : 130;
            sheet[idx + 2] = r === 0 ? 45 : 220;
            sheet[idx + 3] = 255;
          }
        }
        paintBitmapCaptionRgba(sheet, sw, sh, labels[c], cx, topY + 114, 2);
      }
    }

    const split = splitCharacterSheetRgba(sheet, sw, sh, {
      manualCutLines: {
        rowCutsFrac: [0.5],
        colCutsFrac: [0.25, 0.5, 0.75],
      },
      targetSize: 64,
    });
    expect(split.gridRows).toBe(2);
    expect(split.gridCols).toBe(4);
    const sets = extractMultiCharacterSetsFromSheet(split);
    expect(sets.length).toBe(2);
    expect(sets[0].views.front).toBeDefined();
    expect(sets[1].views.front).toBeDefined();
  });

  it('generates Sobel normal, emissive glow, metallic-roughness maps, and preserves cyan visor during hue shift', () => {
    const view = makeSolidView(32, 32, [200, 35, 35, 255]);
    // Put bright cyan visor pixel + white/gold metal highlight pixel
    const visorIdx = (10 * 32 + 16) * 4;
    view.rgba[visorIdx] = 40;
    view.rgba[visorIdx + 1] = 215;
    view.rgba[visorIdx + 2] = 250;

    const goldIdx = (20 * 32 + 16) * 4;
    view.rgba[goldIdx] = 225;
    view.rgba[goldIdx + 1] = 185;
    view.rgba[goldIdx + 2] = 60;

    const normal = buildSobelNormalMapRgba(view.rgba, 32, 32);
    expect(normal.length).toBe(32 * 32 * 4);
    // Flat region tangent normal Z channel ~255
    expect(normal[2]).toBeGreaterThan(220);

    const glow = buildEmissiveGlowMapRgba(view.rgba, 32, 32);
    expect(glow.emissivePixels).toBeGreaterThan(0);
    expect(glow.rgba[visorIdx + 2]).toBeGreaterThan(200);

    const mr = buildMetallicRoughnessMapRgba(view.rgba, 32, 32);
    // Gold highlight -> metallic B > 150
    expect(mr[goldIdx + 2]).toBeGreaterThan(150);

    // Hue-shift red armor by 120° -> red turns green, cyan visor stays intact
    const recolored = recolorViewRgba(view, 120, 1.0, true);
    expect(recolored.rgba[1]).toBeGreaterThan(recolored.rgba[0]); // green > red
    expect(recolored.rgba[visorIdx + 2]).toBe(250); // cyan preserved
  });
});
