import type { ModelRecord, ViewImageData, ViewSlot } from '../../types/model';
import { optimizeGlbBytes } from '../optimizer/glbOptimizer';
import { splitCharacterSheetFile } from './characterSheetSplitter';
import { generateRiggedTemplateGlb } from './riggedTemplateBuilder';
import { generateSilhouetteGlb } from './silhouetteCarver';

function paintCharacterView(
  slot: ViewSlot,
  primary: [number, number, number],
  accent: [number, number, number],
  size = 64
): ViewImageData {
  const rgba = new Uint8ClampedArray(size * size * 4);
  const setPx = (x: number, y: number, r: number, g: number, b: number, a = 255) => {
    if (x < 0 || x >= size || y < 0 || y >= size) return;
    const i = (y * size + x) * 4;
    rgba[i] = r;
    rgba[i + 1] = g;
    rgba[i + 2] = b;
    rgba[i + 3] = a;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = x / size;
      const ny = y / size;

      // Rounded oval head
      const hRx = slot === 'left' || slot === 'right' ? 0.22 : 0.27;
      const hDx = (nx - 0.5) / hRx;
      const hDy = (ny - 0.26) / 0.17;
      const inHead = hDx * hDx + hDy * hDy <= 1.0;

      // Rounded chest/torso oval
      const tRx = slot === 'left' || slot === 'right' ? 0.18 : 0.24;
      const tDx = (nx - 0.5) / tRx;
      const tDy = (ny - 0.6) / 0.17;
      const inTorso = tDx * tDx + tDy * tDy <= 1.0;

      // Rounded arms on left/right sides (front/back)
      const inArm =
        (slot === 'front' || slot === 'back') &&
        ny >= 0.48 &&
        ny <= 0.72 &&
        (Math.abs(nx - 0.22) <= 0.06 || Math.abs(nx - 0.78) <= 0.06);

      // Rounded boots/legs
      const inLeg =
        ny >= 0.74 &&
        ny <= 0.93 &&
        (slot === 'left' || slot === 'right'
          ? Math.abs(nx - 0.5) <= 0.12
          : Math.abs(nx - 0.37) <= 0.08 || Math.abs(nx - 0.63) <= 0.08);

      if (inHead) {
        if (slot === 'front' && ny >= 0.2 && ny <= 0.33 && nx >= 0.32 && nx <= 0.68) {
          const isEye =
            (nx >= 0.37 && nx <= 0.44 && ny >= 0.23 && ny <= 0.29) ||
            (nx >= 0.56 && nx <= 0.63 && ny >= 0.23 && ny <= 0.29);
          if (isEye) {
            setPx(x, y, 125, 240, 255);
          } else {
            setPx(x, y, 16, 24, 38);
          }
        } else {
          setPx(x, y, primary[0], primary[1], primary[2]);
        }
      } else if (inTorso || inArm) {
        const chestCore =
          slot === 'front' &&
          Math.abs(nx - 0.5) <= 0.09 &&
          ny >= 0.53 &&
          ny <= 0.63;
        if (chestCore) {
          setPx(x, y, accent[0], accent[1], accent[2]);
        } else {
          setPx(
            x,
            y,
            Math.max(0, primary[0] - 24),
            Math.max(0, primary[1] - 24),
            Math.max(0, primary[2] - 24)
          );
        }
      } else if (inLeg) {
        if (ny >= 0.86) {
          setPx(x, y, 212, 168, 72); // gold boot trim
        } else {
          setPx(x, y, Math.max(0, primary[0] - 40), 34, 44);
        }
      }
    }
  }

  return { slot, width: size, height: size, rgba };
}

export function createSampleViews(
  primary: [number, number, number] = [205, 42, 42],
  accent: [number, number, number] = [125, 240, 255]
): Partial<Record<ViewSlot, ViewImageData>> {
  return {
    front: paintCharacterView('front', primary, accent),
    back: paintCharacterView('back', primary, accent),
    left: paintCharacterView('left', primary, accent),
    right: paintCharacterView('right', primary, accent),
  };
}

/**
 * Creates a single composite 4-panel character turnaround sheet RGBA buffer
 * ([Front | Left | Back | Right] on a solid white backdrop) for offline sheet detection.
 */
export function createSampleCharacterSheetRgba(
  primary: [number, number, number] = [205, 42, 42],
  accent: [number, number, number] = [125, 240, 255]
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const sheetW = 480;
  const sheetH = 140;
  const rgba = new Uint8ClampedArray(sheetW * sheetH * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 248;
    rgba[i + 1] = 250;
    rgba[i + 2] = 252;
    rgba[i + 3] = 255;
  }

  const paintPanel = (ox: number, panelW: number, slot: ViewSlot) => {
    const view = paintCharacterView(slot, primary, accent, 96);
    const oy = 18;
    const panelH = 104;

    for (let y = 0; y < panelH; y++) {
      const sy = Math.min(view.height - 1, Math.floor((y / panelH) * view.height));
      for (let x = 0; x < panelW; x++) {
        const sx = Math.min(view.width - 1, Math.floor((x / panelW) * view.width));
        const src = (sy * view.width + sx) * 4;
        if (view.rgba[src + 3] < 40) continue;

        let drawX = ox + x;
        if (slot === 'left' && y < 38) drawX -= 4;
        if (slot === 'right' && y < 38) drawX += 4;
        if (drawX < 0 || drawX >= sheetW) continue;

        const dst = ((oy + y) * sheetW + drawX) * 4;
        rgba[dst] = view.rgba[src];
        rgba[dst + 1] = view.rgba[src + 1];
        rgba[dst + 2] = view.rgba[src + 2];
        rgba[dst + 3] = 255;
      }
    }

    if (slot === 'left' || slot === 'right') {
      const visorX = slot === 'left' ? ox + 12 : ox + panelW - 22;
      for (let y = 26; y < 38; y++) {
        for (let x = 0; x < 10; x++) {
          const px = visorX + x;
          if (px < 0 || px >= sheetW) continue;
          const dst = ((oy + y) * sheetW + px) * 4;
          rgba[dst] = 20;
          rgba[dst + 1] = 28;
          rgba[dst + 2] = 44;
          rgba[dst + 3] = 255;
        }
      }
    }
  };

  paintPanel(16, 92, 'front');
  paintPanel(142, 68, 'left');
  paintPanel(248, 92, 'back');
  paintPanel(378, 68, 'right');

  return { rgba, width: sheetW, height: sheetH };
}

async function loadCharacterSheetPresetViews(): Promise<{
  views: Partial<Record<ViewSlot, ViewImageData>>;
  name: string;
}> {
  if (typeof window !== 'undefined' && typeof fetch !== 'undefined' && typeof document !== 'undefined') {
    try {
      const res = await fetch('/assets/aistudio/image_1313938c__1__919d38aa.jpg');
      if (res.ok) {
        const blob = await res.blob();
        const file = new File([blob], 'Red_Bot_Sheet.jpg', {
          type: blob.type || 'image/jpeg',
        });
        const split = await splitCharacterSheetFile(file, {
          layout: 'auto',
          autoRemoveBg: true,
          stripShadows: true,
          autoDeskew: true,
          targetSize: 256,
        });
        if (split.views.front) {
          return { views: split.views, name: 'Red Bot (Character Sheet)' };
        }
      }
    } catch {
      // Fallback cleanly to procedural rounded character views
    }
  }
  return {
    views: createSampleViews([205, 42, 42], [125, 240, 255]),
    name: 'Red Bot (Rigged Sample)',
  };
}

/**
 * Generates starter models directly from the contour-synced character sheet pipeline so Playground and
 * Mascot Demo start synced with the uploaded character sheet proportions.
 */
export async function buildOfflineStarterModels(): Promise<ModelRecord[]> {
  const { views: starterViews, name: starterName } = await loadCharacterSheetPresetViews();

  const rawRigged = await generateRiggedTemplateGlb(starterViews, {
    name: starterName,
    template: 'bot',
    sculptStyle: 'contour',
    quadSize: 128,
    enablePbrMaps: true,
  });
  const optRigged = await optimizeGlbBytes(rawRigged.glbBytes);

  const rawCarved = await generateSilhouetteGlb(starterViews, {
    name: 'Red Bot (Sculpted Silhouette)',
    resolution: 26,
    atlasQuadSize: 128,
  });
  const optCarved = await optimizeGlbBytes(rawCarved.glbBytes);

  const now = Date.now();
  return [
    {
      id: 'preset-amber-mascot',
      name: starterName,
      mode: 'preset',
      template: 'bot',
      sculptStyle: 'contour',
      createdAt: now,
      rawBytes: optRigged.stats.rawBytes,
      optimizedBytes: optRigged.stats.optimizedBytes,
      rawTriangles: optRigged.stats.rawTriangles,
      optimizedTriangles: optRigged.stats.optimizedTriangles,
      hasSkeleton: true,
      animations: rawRigged.animations,
      glbBytes: optRigged.glbBytes,
      rawGlbBytes: rawRigged.glbBytes,
      palette: rawRigged.palette,
      tags: ['starter', 'hero', 'rigged'],
      favorite: true,
      audit: rawRigged.audit,
    },
    {
      id: 'preset-carved-runner',
      name: 'Red Bot (Silhouette)',
      mode: 'preset',
      sculptStyle: 'contour',
      createdAt: now - 1000,
      rawBytes: optCarved.stats.rawBytes,
      optimizedBytes: optCarved.stats.optimizedBytes,
      rawTriangles: optCarved.stats.rawTriangles,
      optimizedTriangles: optCarved.stats.optimizedTriangles,
      hasSkeleton: false,
      animations: [],
      glbBytes: optCarved.glbBytes,
      rawGlbBytes: rawCarved.glbBytes,
      palette: rawRigged.palette,
      tags: ['starter', 'silhouette'],
    },
  ];
}
