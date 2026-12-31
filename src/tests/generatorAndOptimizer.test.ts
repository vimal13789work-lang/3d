import { Document, WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { describe, expect, it } from 'vitest';
import { createSampleViews } from '../engines/generator/presetModels';
import { generateRiggedTemplateGlb } from '../engines/generator/riggedTemplateBuilder';
import { generateSilhouetteGlb } from '../engines/generator/silhouetteCarver';
import { inspectGlbBytes, optimizeGlbBytes } from '../engines/optimizer/glbOptimizer';
import { ALL_ANIMATION_NAMES, MAX_MOBILE_GLB_BYTES } from '../types/model';

function assertValidGlbHeader(bytes: Uint8Array) {
  expect(bytes.byteLength).toBeGreaterThan(20);
  const magic = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
  expect(magic).toBe(0x46546c67); // 'glTF'
}

describe('Engine 1 & Engine 2: Generators and <500 KB Optimizer', () => {
  it('generates rigged templates with skeleton, 4 animations, and <500 KB size', async () => {
    const views = createSampleViews([245, 158, 11], [56, 189, 248]);
    for (const template of ['blocky', 'chibi', 'bot'] as const) {
      const generated = await generateRiggedTemplateGlb(views, {
        name: `Test-${template}`,
        template,
        quadSize: 64,
      });
      assertValidGlbHeader(generated.glbBytes);

      const { glbBytes, stats } = await optimizeGlbBytes(generated.glbBytes);
      assertValidGlbHeader(glbBytes);
      expect(stats.underLimit).toBe(true);
      expect(glbBytes.byteLength).toBeLessThanOrEqual(MAX_MOBILE_GLB_BYTES);

      const info = await inspectGlbBytes(glbBytes);
      expect(info.hasSkeleton).toBe(true);
      expect(info.animations).toEqual(ALL_ANIMATION_NAMES);
    }
  });

  it('carves a multi-view silhouette mesh into a valid <500 KB .glb', async () => {
    const views = createSampleViews([56, 189, 248], [244, 114, 182]);
    const raw = await generateSilhouetteGlb(views, {
      name: 'CarvedTest',
      resolution: 14,
      atlasQuadSize: 64,
    });
    assertValidGlbHeader(raw.glbBytes);
    expect(raw.triangleCount).toBeGreaterThan(50);

    const { glbBytes, stats } = await optimizeGlbBytes(raw.glbBytes);
    assertValidGlbHeader(glbBytes);
    expect(stats.underLimit).toBe(true);
    expect(glbBytes.byteLength).toBeLessThanOrEqual(MAX_MOBILE_GLB_BYTES);
  });

  it('compresses an oversized high-poly >600 KB .glb strictly below 500 KB', async () => {
    // Build an oversized 30,000-triangle grid mesh (> 600 KB raw)
    const segs = 122; // 122 * 122 * 2 = 29,768 triangles
    const cols = segs + 1;
    const positions = new Float32Array(cols * cols * 3);
    const normals = new Float32Array(cols * cols * 3);
    const indices = new Uint32Array(segs * segs * 6);

    let p = 0;
    for (let z = 0; z < cols; z++) {
      for (let x = 0; x < cols; x++) {
        positions[p] = (x / segs) * 2 - 1;
        positions[p + 1] = Math.sin(x * 0.2) * Math.cos(z * 0.2) * 0.2;
        positions[p + 2] = (z / segs) * 2 - 1;
        normals[p] = 0;
        normals[p + 1] = 1;
        normals[p + 2] = 0;
        p += 3;
      }
    }

    let idx = 0;
    for (let z = 0; z < segs; z++) {
      for (let x = 0; x < segs; x++) {
        const a = z * cols + x;
        const b = a + 1;
        const c = a + cols;
        const d = c + 1;
        indices[idx++] = a;
        indices[idx++] = c;
        indices[idx++] = b;
        indices[idx++] = b;
        indices[idx++] = c;
        indices[idx++] = d;
      }
    }

    const doc = new Document();
    const buf = doc.createBuffer();
    const prim = doc
      .createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setArray(positions).setType('VEC3').setBuffer(buf))
      .setAttribute('NORMAL', doc.createAccessor().setArray(normals).setType('VEC3').setBuffer(buf))
      .setIndices(doc.createAccessor().setArray(indices).setType('SCALAR').setBuffer(buf));
    const mesh = doc.createMesh('HighPoly').addPrimitive(prim);
    doc.createScene('Scene').addChild(doc.createNode('HighPolyNode').setMesh(mesh));

    const io = new WebIO().registerExtensions(ALL_EXTENSIONS);
    const rawBytes = await io.writeBinary(doc);
    expect(rawBytes.byteLength).toBeGreaterThan(MAX_MOBILE_GLB_BYTES);

    const { glbBytes, stats } = await optimizeGlbBytes(rawBytes, {
      targetMaxBytes: MAX_MOBILE_GLB_BYTES,
    });

    assertValidGlbHeader(glbBytes);
    expect(stats.underLimit).toBe(true);
    expect(glbBytes.byteLength).toBeLessThanOrEqual(MAX_MOBILE_GLB_BYTES);
    expect(stats.optimizedTriangles).toBeLessThan(stats.rawTriangles);
  });
});
