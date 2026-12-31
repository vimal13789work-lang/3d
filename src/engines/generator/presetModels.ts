import type { ModelRecord, ViewImageData, ViewSlot } from '../../types/model';
import { optimizeGlbBytes } from '../optimizer/glbOptimizer';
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

      // Head region (top)
      const inHead =
        ny >= 0.08 &&
        ny <= 0.42 &&
        (slot === 'left' || slot === 'right'
          ? nx >= 0.28 && nx <= 0.72
          : nx >= 0.24 && nx <= 0.76);

      // Torso region (middle)
      const inTorso =
        ny > 0.42 &&
        ny <= 0.76 &&
        (slot === 'left' || slot === 'right'
          ? nx >= 0.32 && nx <= 0.68
          : nx >= 0.22 && nx <= 0.78);

      // Legs region (bottom)
      const inLegs =
        ny > 0.76 &&
        ny <= 0.94 &&
        (slot === 'left' || slot === 'right'
          ? nx >= 0.35 && nx <= 0.65
          : (nx >= 0.28 && nx <= 0.45) || (nx >= 0.55 && nx <= 0.72));

      if (inHead) {
        // Visor / eyes on front
        if (slot === 'front' && ny >= 0.2 && ny <= 0.31 && nx >= 0.31 && nx <= 0.69) {
          const isEye =
            (nx >= 0.36 && nx <= 0.44 && ny >= 0.22 && ny <= 0.28) ||
            (nx >= 0.56 && nx <= 0.64 && ny >= 0.22 && ny <= 0.28);
          if (isEye) {
            setPx(x, y, 255, 255, 255);
          } else {
            setPx(x, y, 18, 24, 38);
          }
        } else {
          setPx(x, y, primary[0], primary[1], primary[2]);
        }
      } else if (inTorso) {
        const stripe = ny >= 0.54 && ny <= 0.62;
        if (stripe) {
          setPx(x, y, accent[0], accent[1], accent[2]);
        } else {
          setPx(
            x,
            y,
            Math.max(0, primary[0] - 28),
            Math.max(0, primary[1] - 28),
            Math.max(0, primary[2] - 28)
          );
        }
      } else if (inLegs) {
        setPx(x, y, 36, 44, 62);
      }
    }
  }

  return { slot, width: size, height: size, rgba };
}

export function createSampleViews(
  primary: [number, number, number] = [245, 158, 11],
  accent: [number, number, number] = [56, 189, 248]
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
  primary: [number, number, number] = [245, 158, 11],
  accent: [number, number, number] = [56, 189, 248]
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const sheetW = 480;
  const sheetH = 140;
  const rgba = new Uint8ClampedArray(sheetW * sheetH * 4);
  // Solid white sheet backdrop
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 248;
    rgba[i + 1] = 250;
    rgba[i + 2] = 252;
    rgba[i + 3] = 255;
  }

  const paintPanel = (
    ox: number,
    panelW: number,
    slot: ViewSlot
  ) => {
    const view = paintCharacterView(slot, primary, accent, 96);
    const oy = 18;
    const panelH = 104;

    for (let y = 0; y < panelH; y++) {
      const sy = Math.min(view.height - 1, Math.floor((y / panelH) * view.height));
      for (let x = 0; x < panelW; x++) {
        const sx = Math.min(view.width - 1, Math.floor((x / panelW) * view.width));
        const src = (sy * view.width + sx) * 4;
        if (view.rgba[src + 3] < 40) continue;

        // Add directional nose/visor protrusion on side profiles so left vs right is distinct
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

    // Add visor protrusion pixels on side profiles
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

  // Turnaround order: Front (wide), Left (narrow), Back (wide), Right (narrow)
  paintPanel(16, 92, 'front');
  paintPanel(142, 68, 'left');
  paintPanel(248, 92, 'back');
  paintPanel(378, 68, 'right');

  return { rgba, width: sheetW, height: sheetH };
}

/**
 * Generates two offline starter models on first launch so Playground and Mascot Demo
 * work immediately with zero network requests.
 */
export async function buildOfflineStarterModels(): Promise<ModelRecord[]> {
  const mascotViews = createSampleViews([245, 158, 11], [56, 189, 248]);
  const rawRigged = await generateRiggedTemplateGlb(mascotViews, {
    name: 'Amber Mascot',
    template: 'blocky',
    quadSize: 128,
  });
  const optRigged = await optimizeGlbBytes(rawRigged.glbBytes);

  const botViews = createSampleViews([56, 189, 248], [244, 114, 182]);
  const rawCarved = await generateSilhouetteGlb(botViews, {
    name: 'Carved Runner',
    resolution: 20,
    atlasQuadSize: 128,
  });
  const optCarved = await optimizeGlbBytes(rawCarved.glbBytes);

  const now = Date.now();
  return [
    {
      id: 'preset-amber-mascot',
      name: 'Amber Mascot (Rigged)',
      mode: 'preset',
      template: 'blocky',
      createdAt: now,
      rawBytes: optRigged.stats.rawBytes,
      optimizedBytes: optRigged.stats.optimizedBytes,
      rawTriangles: optRigged.stats.rawTriangles,
      optimizedTriangles: optRigged.stats.optimizedTriangles,
      hasSkeleton: true,
      animations: rawRigged.animations,
      glbBytes: optRigged.glbBytes,
      rawGlbBytes: rawRigged.glbBytes,
    },
    {
      id: 'preset-carved-runner',
      name: 'Carved Runner (Silhouette)',
      mode: 'preset',
      createdAt: now - 1000,
      rawBytes: optCarved.stats.rawBytes,
      optimizedBytes: optCarved.stats.optimizedBytes,
      rawTriangles: optCarved.stats.rawTriangles,
      optimizedTriangles: optCarved.stats.optimizedTriangles,
      hasSkeleton: false,
      animations: [],
      glbBytes: optCarved.glbBytes,
      rawGlbBytes: rawCarved.glbBytes,
    },
  ];
}
