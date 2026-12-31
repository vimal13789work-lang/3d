import { describe, expect, it } from 'vitest';
import { OFFLINE_FEATURE_CATALOG } from '../config/offlineCatalog';
import {
  buildContourSculptedGeometry,
  morphCloseMask,
} from '../engines/generator/contourMeshBuilder';
import {
  exportGlbToGltfJson,
  exportLibraryBackupZip,
  importLibraryBackupZip,
  validateGlbIntegrity,
} from '../engines/generator/meshExporters';
import {
  PROCEDURAL_BLUEPRINTS,
  buildProceduralBlueprint,
} from '../engines/generator/proceduralBlueprints';
import { generateRiggedTemplateGlb } from '../engines/generator/riggedTemplateBuilder';
import {
  bakeOutlineInkRgba,
  buildAmbientOcclusionMapRgba,
  buildMetallicRoughnessMapRgba,
  defringeAlphaBordersRgba,
  extractPaletteClusters,
  normalizeWhiteBalanceRgba,
  removeEnclosedWhiteGapsRgba,
  sharpenViewRgba,
} from '../engines/generator/sheetEnhancements';
import { buildVueMascotSnippet } from '../engines/mascot/embedGenerator';
import { ALL_ANIMATION_NAMES, type ModelRecord, type ViewImageData } from '../types/model';

function makeSolidSquareView(
  slot: ViewImageData['slot'],
  size = 48,
  color: [number, number, number] = [210, 46, 54]
): ViewImageData {
  const rgba = new Uint8ClampedArray(size * size * 4);
  for (let y = 4; y < size - 4; y++) {
    for (let x = 8; x < size - 8; x++) {
      const i = (y * size + x) * 4;
      rgba[i] = color[0];
      rgba[i + 1] = color[1];
      rgba[i + 2] = color[2];
      rgba[i + 3] = 255;
    }
  }
  return { slot, width: size, height: size, rgba };
}

describe('Model Generation Engine (52+ Upgrades) & 112 Offline Features', () => {
  it('catalogs 110+ offline features including 50+ dedicated engine upgrades', () => {
    expect(OFFLINE_FEATURE_CATALOG.length).toBeGreaterThanOrEqual(112);
    const engineUpgrades = OFFLINE_FEATURE_CATALOG.filter((f) => f.isEngineUpgrade);
    expect(engineUpgrades.length).toBeGreaterThanOrEqual(52);
    const ids = new Set(OFFLINE_FEATURE_CATALOG.map((f) => f.id));
    expect(ids.size).toBe(OFFLINE_FEATURE_CATALOG.length);
  });

  it('morphCloseMask fills isolated single-pixel pinholes cleanly', () => {
    const mask = new Uint8Array([
      1, 1, 1, 1, 1,
      1, 1, 1, 1, 1,
      1, 1, 0, 1, 1,
      1, 1, 1, 1, 1,
      1, 1, 1, 1, 1,
    ]);
    const closed = morphCloseMask(mask, 5, 5);
    expect(closed[2 * 5 + 2]).toBe(1);
  });

  it('clears enclosed white gaps in lower torso/legs while preserving eye highlights', () => {
    const w = 40;
    const h = 40;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 2; y < h - 2; y++) {
      for (let x = 2; x < w - 2; x++) {
        const i = (y * w + x) * 4;
        rgba[i] = 180;
        rgba[i + 1] = 35;
        rgba[i + 2] = 45;
        rgba[i + 3] = 255;
      }
    }
    // Small white eye cluster in top half (y: 6..8, x: 14..16) -> should stay opaque
    for (let y = 6; y <= 8; y++) {
      for (let x = 14; x <= 16; x++) {
        const i = (y * w + x) * 4;
        rgba[i] = 250;
        rgba[i + 1] = 250;
        rgba[i + 2] = 250;
        rgba[i + 3] = 255;
      }
    }
    // Enclosed trapped white gap between legs in bottom half (y: 22..28, x: 17..22) -> should become alpha 0
    for (let y = 22; y <= 28; y++) {
      for (let x = 17; x <= 22; x++) {
        const i = (y * w + x) * 4;
        rgba[i] = 252;
        rgba[i + 1] = 252;
        rgba[i + 2] = 252;
        rgba[i + 3] = 255;
      }
    }

    const cleaned = removeEnclosedWhiteGapsRgba(rgba, w, h);
    expect(cleaned[(7 * w + 15) * 4 + 3]).toBe(255);
    expect(cleaned[(25 * w + 19) * 4 + 3]).toBe(0);
  });

  it('defringes semi-transparent paper border halos using solid neighbor RGB', () => {
    const w = 8;
    const h = 8;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 2; y <= 5; y++) {
      for (let x = 2; x <= 5; x++) {
        const i = (y * w + x) * 4;
        rgba[i] = 200;
        rgba[i + 1] = 40;
        rgba[i + 2] = 40;
        rgba[i + 3] = 255;
      }
    }
    // White semi-transparent fringe at (1, 3) next to solid (2, 3)
    const fringe = (3 * w + 1) * 4;
    rgba[fringe] = 255;
    rgba[fringe + 1] = 255;
    rgba[fringe + 2] = 255;
    rgba[fringe + 3] = 110;

    const defringed = defringeAlphaBordersRgba(rgba, w, h);
    expect(defringed[fringe]).toBeLessThan(215);
    expect(defringed[fringe + 1]).toBeLessThan(80);
    expect(defringed[fringe + 3]).toBe(255);
  });

  it('performs white balance, sharpen, outline ink, palette clustering, and ORM packing', () => {
    const v = makeSolidSquareView('front', 32, [215, 52, 60]);
    const wb = normalizeWhiteBalanceRgba(v.rgba, v.width, v.height);
    const sharp = sharpenViewRgba(wb, v.width, v.height, 0.35);
    const inked = bakeOutlineInkRgba(sharp, v.width, v.height);

    // Border foreground pixel should pick up dark cel ink
    const edgeIdx = (4 * v.width + 8) * 4;
    expect(inked[edgeIdx]).toBeLessThan(50);

    const palette = extractPaletteClusters(v.rgba, 5);
    expect(palette.length).toBeGreaterThanOrEqual(1);
    expect(palette[0]).toMatch(/^#[0-9a-f]{6}$/i);

    const ao = buildAmbientOcclusionMapRgba(v.rgba, v.width, v.height);
    const orm = buildMetallicRoughnessMapRgba(v.rgba, v.width, v.height, ao);
    expect(ao.length).toBe(v.width * v.height);
    // Packed ORM has AO in R channel, Roughness in G, Metallic in B
    const center = (16 * v.width + 16) * 4;
    expect(orm[center]).toBe(ao[16 * v.width + 16]);
    expect(orm[center + 3]).toBe(255);
  });

  it('synthesizes all 5 offline procedural character blueprints across 5 orthographic views', () => {
    expect(PROCEDURAL_BLUEPRINTS.length).toBe(5);
    for (const meta of PROCEDURAL_BLUEPRINTS) {
      const bp = buildProceduralBlueprint(meta.id, 3);
      expect(bp.meta.id).toBe(meta.id);
      expect(bp.views.front).toBeDefined();
      expect(bp.views.back).toBeDefined();
      expect(bp.views.left).toBeDefined();
      expect(bp.views.right).toBeDefined();
      expect(bp.views.top).toBeDefined();
    }
  });

  it('sculpts contour geometry using top-down + 3/4 views, Taubin smooth, ellipticity, and Z-relief', () => {
    const bp = buildProceduralBlueprint('knight', 1);
    const views = {
      ...bp.views,
      threeQuarter: makeSolidSquareView('threeQuarter', 64, [44, 88, 188]),
    };
    const res = buildContourSculptedGeometry(views, {
      cols: 24,
      sculptOptions: {
        voxelResolution: 24,
        taubinSmoothing: true,
        holeFill: true,
        ellipticity: 0.6,
        depthEmboss: 0.35,
        enforceSymmetry: true,
        flatFootSole: true,
        trenchCarving: true,
      },
    });
    expect(res.indices.length).toBeGreaterThan(100);
    expect(res.watertightScore).toBeGreaterThan(50);
    expect(res.weightHints.usedTopCarve).toBe(true);
    expect(res.weightHints.usedThreeQuarter).toBe(true);
  });

  it('builds a 13-bone rigged GLB with 14 animations, sockets, morph target, .gltf JSON, and integrity audit', async () => {
    const bp = buildProceduralBlueprint('mech', 2);
    const res = await generateRiggedTemplateGlb(bp.views, {
      name: 'Cyber Mech Test',
      sculptStyle: 'contour',
      archetype: 'humanoid',
      rigDensity: '13-bone',
      enablePbrMaps: true,
      clips: ALL_ANIMATION_NAMES,
      sculptOptions: {
        voxelResolution: 22,
        taubinSmoothing: true,
        holeFill: true,
        defringeBorders: true,
        removeEnclosedHoles: true,
        bakeAmbientOcclusion: true,
        packOrmTexture: true,
        smoothSkinWeights: true,
        squashStretch: true,
        enableMorphTargets: true,
        variantSeed: 2,
      },
    });

    expect(res.animations.length).toBe(14);
    expect(res.animations).toContain('Attack');
    expect(res.animations).toContain('Crouch');
    expect(res.animations).toContain('SpinDash');
    expect(res.palette.length).toBeGreaterThanOrEqual(1);
    expect(res.audit.boneCount).toBe(13);
    expect(res.audit.hasSockets).toBe(true);
    expect(res.audit.weightCoveragePct).toBeGreaterThan(95);

    const audit = await validateGlbIntegrity(res.glbBytes);
    expect(audit.validHeader).toBe(true);
    expect(audit.nanVertices).toBe(0);
    expect(audit.jointCount).toBe(13);
    expect(audit.socketNames).toEqual(
      expect.arrayContaining(['HeadSocket', 'BackSocket', 'HandRSocket'])
    );
    expect(audit.animationNames.length).toBe(14);

    const gltfJsonStr = await exportGlbToGltfJson(res.glbBytes);
    const parsed = JSON.parse(gltfJsonStr) as {
      asset?: { version?: string };
      buffers?: Array<{ uri?: string }>;
    };
    expect(parsed.asset?.version).toBe('2.0');
    expect(parsed.buffers?.[0]?.uri?.startsWith('data:')).toBe(true);

    // Backup round-trip preserves palette, favorite, tags, and audit metadata
    const modelRec: ModelRecord = {
      id: 'rec-mech-1',
      name: 'Cyber Mech Test',
      mode: 'template',
      template: 'bot',
      sculptStyle: 'contour',
      archetype: 'humanoid',
      rigDensity: '13-bone',
      createdAt: 1700000000000,
      rawBytes: res.glbBytes.byteLength,
      optimizedBytes: res.glbBytes.byteLength,
      rawTriangles: res.triangleCount,
      optimizedTriangles: res.triangleCount,
      hasSkeleton: true,
      animations: res.animations,
      palette: res.palette,
      tags: ['mech', '13-bone'],
      favorite: true,
      audit: res.audit,
      glbBytes: res.glbBytes,
    };
    const zipBytes = exportLibraryBackupZip([modelRec]);
    const restored = importLibraryBackupZip(zipBytes);
    expect(restored.length).toBe(1);
    expect(restored[0].favorite).toBe(true);
    expect(restored[0].tags).toEqual(['mech', '13-bone']);
    expect(restored[0].palette).toEqual(res.palette);
    expect(restored[0].audit?.boneCount).toBe(13);
  });

  it('generates offline Vue 3 SFC mascot embed snippet', () => {
    const snippet = buildVueMascotSnippet('Hero_Bot.glb');
    expect(snippet).toContain('<script setup');
    expect(snippet).toContain('Hero_Bot.glb');
    expect(snippet).toContain('MascotOverlay');
  });
});
