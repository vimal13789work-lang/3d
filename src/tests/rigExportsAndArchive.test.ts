import { describe, expect, it } from 'vitest';
import { MeshoptDecoder } from 'meshoptimizer';
import {
  buildZipArchive,
  exportGlbToObjMtlZip,
  exportGlbToUsdz,
  exportLibraryBackupZip,
  exportMultiLodZip,
  importLibraryBackupZip,
  readZipEntries,
} from '../engines/generator/meshExporters';
import { createSampleViews } from '../engines/generator/presetModels';
import { generateRiggedTemplateGlb } from '../engines/generator/riggedTemplateBuilder';
import { generateSilhouetteGlb } from '../engines/generator/silhouetteCarver';
import {
  createConfiguredIo,
  inspectGlbBytes,
  optimizeBatchGlb,
  optimizeGlbBytes,
} from '../engines/optimizer/glbOptimizer';
import {
  deleteModel,
  getModelById,
  restoreModelVersion,
  saveModel,
} from '../storage/modelDb';
import { ALL_ANIMATION_NAMES, type ModelRecord } from '../types/model';

describe('Advanced 3D Rigs, Archetypes, Budget Optimizer, Exporters & Version History', () => {
  it('builds 11-bone humanoid rig with proportions, PBR textures, and all 11 animations', async () => {
    const views = createSampleViews([215, 42, 42], [56, 210, 250]);
    const built = await generateRiggedTemplateGlb(views, {
      name: 'RedBot11',
      template: 'bot',
      archetype: 'humanoid',
      rigDensity: '11-bone',
      quadSize: 64,
      enablePbrMaps: true,
      hueShiftDeg: 90,
      proportions: { headScale: 1.2, torsoWidth: 1.1, limbLength: 1.15 },
    });

    await MeshoptDecoder.ready;
    const io = createConfiguredIo();
    const doc = await io.readBinary(built.glbBytes);

    const joints = doc.getRoot().listSkins()[0]?.listJoints() ?? [];
    expect(joints.length).toBeGreaterThanOrEqual(11);
    expect(built.animations).toEqual(ALL_ANIMATION_NAMES);
    // PBR material includes baseColor + normal + metallicRoughness + emissive textures
    expect(doc.getRoot().listTextures().length).toBeGreaterThanOrEqual(3);
  });

  it('builds quadruped pet & floating drone skeleton archetypes cleanly', async () => {
    const views = createSampleViews([245, 158, 11], [56, 189, 248]);
    for (const archetype of ['pet', 'drone'] as const) {
      const built = await generateRiggedTemplateGlb(views, {
        name: `Arch-${archetype}`,
        archetype,
        quadSize: 64,
        enablePbrMaps: false,
      });
      const info = await inspectGlbBytes(built.glbBytes);
      expect(info.hasSkeleton).toBe(true);
      expect(info.animations.length).toBe(14);
      expect(info.triangles).toBeGreaterThan(20);
    }
  });

  it('carves a Laplacian-smoothed silhouette with optional Sobel normal map', async () => {
    const views = createSampleViews([90, 200, 255], [240, 120, 60]);
    const carved = await generateSilhouetteGlb(views, {
      name: 'SmoothSculpt',
      resolution: 12,
      atlasQuadSize: 64,
      smoothIterations: 3,
      enableNormalMap: true,
    });
    const info = await inspectGlbBytes(carved.glbBytes);
    expect(info.triangles).toBeGreaterThan(40);
    expect(info.textureCount).toBe(2); // Albedo + Sobel Normal
  });

  it('enforces 150 KB / 500 KB / 1.5 MB budgets, exposes byte breakdown, and batch optimizes GLBs', async () => {
    const views = createSampleViews([215, 42, 42], [56, 210, 250]);
    const raw = await generateRiggedTemplateGlb(views, {
      name: 'BudgetBot',
      quadSize: 64,
      enablePbrMaps: true,
    });

    const low = await optimizeGlbBytes(raw.glbBytes, { budgetKb: 150 });
    expect(low.glbBytes.byteLength).toBeLessThanOrEqual(150 * 1024);
    expect(low.stats.textureBytes).toBeGreaterThan(0);
    expect(low.stats.geometryBytes).toBeGreaterThan(0);

    const high = await optimizeGlbBytes(raw.glbBytes, { budgetKb: 1536 });
    expect(high.glbBytes.byteLength).toBeLessThanOrEqual(1536 * 1024);

    const batch = await optimizeBatchGlb(
      [
        { name: 'BotA', bytes: raw.glbBytes },
        { name: 'BotB', bytes: raw.glbBytes },
      ],
      500
    );
    expect(batch.length).toBe(2);
    expect(batch[0].stats.underLimit).toBe(true);
    expect(batch[1].stats.underLimit).toBe(true);
  });

  it('exports Multi-LOD ZIP, OBJ+MTL ZIP, 64-byte aligned Apple USDZ, and full backup archive', async () => {
    const views = createSampleViews([215, 42, 42], [56, 210, 250]);
    const raw = await generateRiggedTemplateGlb(views, {
      name: 'ExportHero',
      quadSize: 64,
      enablePbrMaps: false,
    });
    const opt = await optimizeGlbBytes(raw.glbBytes, { budgetKb: 500 });

    // Pure-TS Store ZIP round-trip
    const sampleZip = buildZipArchive([
      { name: 'hello.txt', data: new TextEncoder().encode('3D-Labs offline') },
    ]);
    const sampleEntries = readZipEntries(sampleZip);
    expect(new TextDecoder().decode(sampleEntries.get('hello.txt'))).toBe('3D-Labs offline');

    // Multi-LOD ZIP
    const lodZip = await exportMultiLodZip('ExportHero', raw.glbBytes);
    const lodMap = readZipEntries(lodZip);
    expect(lodMap.has('ExportHero_LOD0_high.glb')).toBe(true);
    expect(lodMap.has('ExportHero_LOD1_medium.glb')).toBe(true);
    expect(lodMap.has('ExportHero_LOD2_mobile.glb')).toBe(true);

    // OBJ + MTL ZIP
    const objZip = await exportGlbToObjMtlZip('ExportHero', opt.glbBytes);
    const objMap = readZipEntries(objZip);
    expect(objMap.has('ExportHero.obj')).toBe(true);
    expect(objMap.has('ExportHero.mtl')).toBe(true);
    const objText = new TextDecoder().decode(objMap.get('ExportHero.obj'));
    expect(objText).toContain('mtllib ExportHero.mtl');
    expect(objText).toContain('v ');

    // Apple USDZ with 64-byte aligned data offsets
    const usdzBytes = await exportGlbToUsdz('ExportHero', opt.glbBytes);
    const usdzMap = readZipEntries(usdzBytes);
    expect(usdzMap.has('ExportHero.usda')).toBe(true);
    const usdaText = new TextDecoder().decode(usdzMap.get('ExportHero.usda'));
    expect(usdaText).toContain('#usda 1.0');
    // Check first ZIP local file data offset is divisible by 64
    const dv = new DataView(usdzBytes.buffer, usdzBytes.byteOffset, usdzBytes.byteLength);
    const nameLen = dv.getUint16(26, true);
    const extraLen = dv.getUint16(28, true);
    expect((30 + nameLen + extraLen) % 64).toBe(0);

    // Backup ZIP round-trip
    const rec: ModelRecord = {
      id: 'backup-hero-1',
      name: 'ExportHero',
      mode: 'template',
      template: 'bot',
      createdAt: Date.now(),
      rawBytes: raw.glbBytes.byteLength,
      optimizedBytes: opt.glbBytes.byteLength,
      rawTriangles: opt.stats.rawTriangles,
      optimizedTriangles: opt.stats.optimizedTriangles,
      hasSkeleton: true,
      animations: ALL_ANIMATION_NAMES,
      glbBytes: opt.glbBytes,
    };
    const backupZip = exportLibraryBackupZip([rec]);
    const restored = importLibraryBackupZip(backupZip);
    expect(restored.length).toBe(1);
    expect(restored[0].id).toBe('backup-hero-1');
    expect(restored[0].glbBytes.byteLength).toBe(opt.glbBytes.byteLength);
  });

  it('retains model version snapshots and restores prior versions cleanly', async () => {
    const id = `version-test-${Date.now()}`;
    const v1Bytes = new Uint8Array([1, 2, 3, 4]);
    const v2Bytes = new Uint8Array([5, 6, 7, 8, 9]);

    await saveModel({
      id,
      name: 'VersionBot',
      mode: 'template',
      createdAt: Date.now(),
      rawBytes: 100,
      optimizedBytes: 4,
      rawTriangles: 10,
      optimizedTriangles: 10,
      hasSkeleton: true,
      animations: ['Idle'],
      glbBytes: v1Bytes,
    });

    await saveModel({
      id,
      name: 'VersionBot',
      mode: 'template',
      createdAt: Date.now(),
      rawBytes: 100,
      optimizedBytes: 5,
      rawTriangles: 12,
      optimizedTriangles: 12,
      hasSkeleton: true,
      animations: ['Idle'],
      glbBytes: v2Bytes,
    });

    const latest = await getModelById(id);
    expect(latest?.versions?.length).toBe(2);
    expect(latest?.glbBytes.byteLength).toBe(5);

    const oldVersionId = latest!.versions![1].versionId;
    const rolledBack = await restoreModelVersion(id, oldVersionId);
    expect(rolledBack?.glbBytes.byteLength).toBe(4);

    await deleteModel(id);
  });
});
