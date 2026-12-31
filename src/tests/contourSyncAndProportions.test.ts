import { WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { describe, expect, it } from 'vitest';
import { autoConfigureFromViews } from '../engines/generator/autoConfig';
import {
  buildContourSculptedGeometry,
  measureTightForeground,
} from '../engines/generator/contourMeshBuilder';
import { createSampleViews } from '../engines/generator/presetModels';
import { generateRiggedTemplateGlb } from '../engines/generator/riggedTemplateBuilder';
import { inspectGlbBytes, optimizeGlbBytes } from '../engines/optimizer/glbOptimizer';
import {
  ALL_ANIMATION_NAMES,
  MAX_MOBILE_GLB_BYTES,
  type ViewImageData,
  type ViewSlot,
} from '../types/model';

function makePaddedView(
  slot: ViewSlot,
  canvasSize: number,
  fgW: number,
  fgH: number,
  withLeftProtrusion = false,
  withRightProtrusion = false
): ViewImageData {
  const rgba = new Uint8ClampedArray(canvasSize * canvasSize * 4);
  const x0 = Math.floor((canvasSize - fgW) / 2);
  const y0 = Math.floor((canvasSize - fgH) / 2);
  const x1 = x0 + fgW - 1;
  const y1 = y0 + fgH - 1;

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = (y * canvasSize + x) * 4;
      rgba[i] = 220;
      rgba[i + 1] = 64;
      rgba[i + 2] = 64;
      rgba[i + 3] = 255;
    }
  }

  // Paint dark visor / protruding toe to simulate left-facing vs right-facing profile
  if (withLeftProtrusion || withRightProtrusion) {
    const dir = withLeftProtrusion ? -1 : 1;
    const vx = dir < 0 ? Math.max(0, x0 - 4) : Math.min(canvasSize - 5, x1 - 2);
    const vy0 = y0 + Math.floor(fgH * 0.16);
    const vy1 = y0 + Math.floor(fgH * 0.34);
    for (let y = vy0; y <= vy1; y++) {
      for (let dx = 0; dx < 5; dx++) {
        const px = vx + dx;
        if (px < 0 || px >= canvasSize) continue;
        const i = (y * canvasSize + px) * 4;
        rgba[i] = 18;
        rgba[i + 1] = 24;
        rgba[i + 2] = 40;
        rgba[i + 3] = 255;
      }
    }
    const toeX = dir < 0 ? Math.max(0, x0 - 4) : Math.min(canvasSize - 5, x1 - 1);
    const toeY0 = y1 - Math.max(2, Math.floor(fgH * 0.12));
    for (let y = toeY0; y <= y1; y++) {
      for (let dx = 0; dx < 5; dx++) {
        const px = toeX + dx;
        if (px < 0 || px >= canvasSize) continue;
        const i = (y * canvasSize + px) * 4;
        rgba[i] = 212;
        rgba[i + 1] = 168;
        rgba[i + 2] = 72;
        rgba[i + 3] = 255;
      }
    }
  }

  return { slot, width: canvasSize, height: canvasSize, rgba };
}

async function measureGlbMeshBounds(glbBytes: Uint8Array): Promise<{
  width: number;
  height: number;
  depth: number;
}> {
  const io = new WebIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.readBinary(glbBytes);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION')?.getArray();
      if (!pos) continue;
      for (let i = 0; i < pos.length; i += 3) {
        if (pos[i] < minX) minX = pos[i];
        if (pos[i] > maxX) maxX = pos[i];
        if (pos[i + 1] < minY) minY = pos[i + 1];
        if (pos[i + 1] > maxY) maxY = pos[i + 1];
        if (pos[i + 2] < minZ) minZ = pos[i + 2];
        if (pos[i + 2] > maxZ) maxZ = pos[i + 2];
      }
    }
  }

  return {
    width: maxX - minX,
    height: maxY - minY,
    depth: maxZ - minZ,
  };
}

describe('Contour Sync, Bounding-Box Proportions & Profile Orientation', () => {
  it('locks generated 3D bounding-box width/depth strictly to tight foreground proportions (thin vs wide)', async () => {
    // 1. Slim tall character (22x64 => aspect ~0.34) inside 64x64 transparent padding
    const slimFront = makePaddedView('front', 64, 22, 62);
    const slimSide = makePaddedView('right', 64, 16, 62, false, true);
    const slimGeo = buildContourSculptedGeometry({ front: slimFront, right: slimSide });
    expect(slimGeo.worldW / slimGeo.worldH).toBeGreaterThan(0.28);
    expect(slimGeo.worldW / slimGeo.worldH).toBeLessThan(0.42);
    expect(slimGeo.worldD / slimGeo.worldH).toBeLessThan(0.42);

    const slimRaw = await generateRiggedTemplateGlb(
      { front: slimFront, right: slimSide },
      { name: 'SlimHero', sculptStyle: 'contour', quadSize: 64 }
    );
    const slimBounds = await measureGlbMeshBounds(slimRaw.glbBytes);
    const slimRatio = slimBounds.width / slimBounds.height;
    expect(slimRatio).toBeGreaterThan(0.26);
    expect(slimRatio).toBeLessThan(0.44);

    // 2. Wide chunky character (52x60 => aspect ~0.87)
    const wideFront = makePaddedView('front', 64, 52, 60);
    const wideSide = makePaddedView('left', 64, 34, 60, true, false);
    const wideRaw = await generateRiggedTemplateGlb(
      { front: wideFront, left: wideSide },
      { name: 'WideGolem', sculptStyle: 'contour', quadSize: 64 }
    );
    const wideBounds = await measureGlbMeshBounds(wideRaw.glbBytes);
    const wideRatio = wideBounds.width / wideBounds.height;
    expect(wideRatio).toBeGreaterThan(0.75);
    expect(wideRatio).toBeLessThan(0.98);
    expect(wideBounds.width).toBeGreaterThan(slimBounds.width * 1.9);
  });

  it('auto-detects profile facingSign (-1 left-facing vs +1 right-facing) from visor/toe asymmetry', () => {
    const facingLeft = makePaddedView('left', 64, 24, 56, true, false);
    const facingRight = makePaddedView('right', 64, 24, 56, false, true);

    expect(measureTightForeground(facingLeft).facingSign).toBe(-1);
    expect(measureTightForeground(facingRight).facingSign).toBe(1);
  });

  it('generates valid skinned 11-animation contour rigs and toy rigs under 500 KB and defaults Auto Mode to contour', async () => {
    const views = createSampleViews([205, 42, 42], [125, 240, 255]);
    const autoCfg = autoConfigureFromViews(views, 'hero_turnaround.png');
    expect(autoCfg.sculptStyle).toBe('contour');
    expect(autoCfg.mode).toBe('template');

    for (const sculptStyle of ['contour', 'toy'] as const) {
      const generated = await generateRiggedTemplateGlb(views, {
        name: `Bot-${sculptStyle}`,
        template: 'bot',
        sculptStyle,
        rigDensity: '11-bone',
        quadSize: 64,
        enablePbrMaps: true,
      });
      const opt = await optimizeGlbBytes(generated.glbBytes, { budgetKb: 500 });
      expect(opt.glbBytes.byteLength).toBeLessThanOrEqual(MAX_MOBILE_GLB_BYTES);
      expect(opt.stats.underLimit).toBe(true);

      const info = await inspectGlbBytes(opt.glbBytes);
      expect(info.hasSkeleton).toBe(true);
      expect(info.animations).toEqual(ALL_ANIMATION_NAMES);
    }
  });
});
