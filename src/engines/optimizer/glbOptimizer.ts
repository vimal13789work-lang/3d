import { Document, WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import {
  dedup,
  meshopt,
  prune,
  quantize,
  resample,
  simplify,
  weld,
} from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import {
  MAX_MOBILE_GLB_BYTES,
  type BudgetPresetKb,
  type GlbInspection,
  type OptimizationStats,
} from '../../types/model';

export function createConfiguredIo(): WebIO {
  return new WebIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      'meshopt.encoder': MeshoptEncoder,
      'meshopt.decoder': MeshoptDecoder,
    });
}

function measureDocumentBreakdown(doc: Document): {
  triangles: number;
  vertices: number;
  textureBytes: number;
  geometryBytes: number;
  animationBytes: number;
} {
  let triangles = 0;
  let vertices = 0;
  let geometryBytes = 0;
  const seenAccessors = new Set<object>();

  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      for (const attr of prim.listAttributes()) {
        if (!seenAccessors.has(attr)) {
          seenAccessors.add(attr);
          const arr = attr.getArray();
          if (arr) geometryBytes += arr.byteLength;
        }
      }
      const pos = prim.getAttribute('POSITION');
      if (pos) vertices += pos.getCount();
      const idx = prim.getIndices();
      if (idx) {
        if (!seenAccessors.has(idx)) {
          seenAccessors.add(idx);
          const arr = idx.getArray();
          if (arr) geometryBytes += arr.byteLength;
        }
        triangles += Math.floor(idx.getCount() / 3);
      } else if (pos) {
        triangles += Math.floor(pos.getCount() / 3);
      }
    }
  }

  let textureBytes = 0;
  for (const tex of doc.getRoot().listTextures()) {
    textureBytes += tex.getImage()?.byteLength ?? 0;
  }

  let animationBytes = 0;
  for (const anim of doc.getRoot().listAnimations()) {
    for (const samp of anim.listSamplers()) {
      const inp = samp.getInput();
      const out = samp.getOutput();
      if (inp && !seenAccessors.has(inp)) {
        seenAccessors.add(inp);
        animationBytes += inp.getArray()?.byteLength ?? 0;
      }
      if (out && !seenAccessors.has(out)) {
        seenAccessors.add(out);
        animationBytes += out.getArray()?.byteLength ?? 0;
      }
    }
  }

  return { triangles, vertices, textureBytes, geometryBytes, animationBytes };
}

/**
 * Inspects a binary .glb buffer and returns triangle count, vertex count, animations, skin status, and byte breakdown (#36).
 */
export async function inspectGlbBytes(glbBytes: Uint8Array): Promise<GlbInspection> {
  await MeshoptDecoder.ready;
  const io = createConfiguredIo();
  const doc = await io.readBinary(glbBytes);
  const { triangles, vertices, textureBytes, geometryBytes } = measureDocumentBreakdown(doc);
  const animations = doc
    .getRoot()
    .listAnimations()
    .map((a, idx) => a.getName() || `Clip ${idx + 1}`);
  const hasSkeleton = doc.getRoot().listSkins().length > 0;
  const textureCount = doc.getRoot().listTextures().length;

  return {
    bytes: glbBytes.byteLength,
    triangles,
    vertices,
    animations,
    hasSkeleton,
    textureCount,
    textureBytes,
    geometryBytes,
  };
}

async function downscaleDocumentTextures(
  doc: Document,
  maxDim: number,
  quality: number
): Promise<'webp' | 'png'> {
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') {
    return 'png';
  }

  let usedFormat: 'webp' | 'png' = 'png';
  for (const tex of doc.getRoot().listTextures()) {
    const raw = tex.getImage();
    const mime = tex.getMimeType() || 'image/png';
    if (!raw || raw.byteLength === 0) continue;

    try {
      const blob = new Blob([new Uint8Array(raw)], { type: mime });
      const bmp = await createImageBitmap(blob);
      const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
      const outW = Math.max(16, Math.round(bmp.width * scale));
      const outH = Math.max(16, Math.round(bmp.height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        bmp.close();
        continue;
      }
      ctx.drawImage(bmp, 0, 0, outW, outH);
      bmp.close();

      const outBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/webp', quality)
      );
      if (outBlob && outBlob.type === 'image/webp') {
        tex.setImage(new Uint8Array(await outBlob.arrayBuffer()));
        tex.setMimeType('image/webp');
        usedFormat = 'webp';
      } else {
        const pngBlob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/png')
        );
        if (pngBlob) {
          tex.setImage(new Uint8Array(await pngBlob.arrayBuffer()));
          tex.setMimeType('image/png');
        }
      }
    } catch {
      // Keep original texture bytes if image decode fails
    }
  }
  return usedFormat;
}

export interface OptimizeGlbOptions {
  targetMaxBytes?: number;
  budgetKb?: BudgetPresetKb; // #35 (150 KB, 500 KB, 1.5 MB)
  targetTriangles?: number;
  maxTextureSize?: number;
  resampleAnimations?: boolean; // #38 keyframe cleanup
}

/**
 * Engine 2: In-browser 100% offline GLB Optimizer.
 * Runs iterative passes (weld, dedup, prune, resample animations, simplify, texture WebP downscale, quantize, meshopt)
 * until the final binary .glb is strictly under targetMaxBytes (default 500 KB).
 */
export async function optimizeGlbBytes(
  rawGlbBytes: Uint8Array,
  options: OptimizeGlbOptions = {}
): Promise<{ glbBytes: Uint8Array; stats: OptimizationStats }> {
  const targetMaxBytes =
    options.targetMaxBytes ??
    (options.budgetKb ? options.budgetKb * 1024 : MAX_MOBILE_GLB_BYTES);

  await MeshoptDecoder.ready;
  await MeshoptSimplifier.ready;
  await MeshoptEncoder.ready;

  const io = createConfiguredIo();
  const initialDoc = await io.readBinary(rawGlbBytes);
  const initialCounts = measureDocumentBreakdown(initialDoc);

  const passes =
    targetMaxBytes <= 180 * 1024
      ? [
          {
            targetTris: options.targetTriangles ?? 4500,
            maxTex: options.maxTextureSize ?? 256,
            webpQuality: 0.72,
            simplifyError: 0.008,
            dropExtraPbr: false,
          },
          {
            targetTris: 2600,
            maxTex: 160,
            webpQuality: 0.62,
            simplifyError: 0.02,
            dropExtraPbr: true,
          },
          {
            targetTris: 1400,
            maxTex: 128,
            webpQuality: 0.52,
            simplifyError: 0.04,
            dropExtraPbr: true,
          },
          {
            targetTris: 900,
            maxTex: 96,
            webpQuality: 0.45,
            simplifyError: 0.08,
            dropExtraPbr: true,
          },
          {
            targetTris: 650,
            maxTex: 64,
            webpQuality: 0.38,
            simplifyError: 0.14,
            dropExtraPbr: true,
          },
        ]
      : targetMaxBytes >= 1024 * 1024
      ? [
          {
            targetTris: options.targetTriangles ?? 18000,
            maxTex: options.maxTextureSize ?? 512,
            webpQuality: 0.9,
            simplifyError: 0.001,
            dropExtraPbr: false,
          },
          {
            targetTris: 10000,
            maxTex: 384,
            webpQuality: 0.82,
            simplifyError: 0.005,
            dropExtraPbr: false,
          },
        ]
      : [
          {
            targetTris: options.targetTriangles ?? 10000,
            maxTex: options.maxTextureSize ?? 512,
            webpQuality: 0.82,
            simplifyError: 0.002,
            dropExtraPbr: false,
          },
          {
            targetTris: 5000,
            maxTex: 256,
            webpQuality: 0.72,
            simplifyError: 0.01,
            dropExtraPbr: false,
          },
          {
            targetTris: 2200,
            maxTex: 128,
            webpQuality: 0.62,
            simplifyError: 0.03,
            dropExtraPbr: true,
          },
        ];

  let bestBytes = rawGlbBytes;
  let bestTris = initialCounts.triangles;
  let bestTexSize = passes[0].maxTex;
  let bestTexFormat: 'webp' | 'png' = 'png';
  let bestTexBytes = initialCounts.textureBytes;
  let bestGeoBytes = initialCounts.geometryBytes;
  let bestAnimBytes = initialCounts.animationBytes;
  let meshoptApplied = false;

  for (const pass of passes) {
    const doc = await io.readBinary(rawGlbBytes);
    const { triangles } = measureDocumentBreakdown(doc);

    if (pass.dropExtraPbr) {
      // Drop secondary normal/metallic/occlusion/emissive textures if compact budget requires it
      for (const mat of doc.getRoot().listMaterials()) {
        mat.setNormalTexture(null);
        mat.setMetallicRoughnessTexture(null);
        mat.setOcclusionTexture(null);
        mat.setEmissiveTexture(null);
      }
    }

    if (options.resampleAnimations !== false && doc.getRoot().listAnimations().length > 0) {
      await doc.transform(resample());
    }
    await doc.transform(dedup(), prune());

    const ratio = triangles > 0 ? Math.min(1, pass.targetTris / triangles) : 1;
    if (ratio < 0.98) {
      await doc.transform(
        weld(),
        simplify({
          simplifier: MeshoptSimplifier,
          ratio,
          error: pass.simplifyError,
          lockBorder: true,
        })
      );
    }

    const fmt = await downscaleDocumentTextures(doc, pass.maxTex, pass.webpQuality);

    await doc.transform(
      quantize(),
      meshopt({ encoder: MeshoptEncoder, level: 'medium' })
    );
    meshoptApplied = true;

    const candidate = await io.writeBinary(doc);
    const afterCounts = measureDocumentBreakdown(doc);

    bestBytes = candidate;
    bestTris = afterCounts.triangles;
    bestTexSize = pass.maxTex;
    bestTexFormat = fmt;
    bestTexBytes = afterCounts.textureBytes;
    bestGeoBytes = afterCounts.geometryBytes;
    bestAnimBytes = afterCounts.animationBytes;

    if (candidate.byteLength <= targetMaxBytes) {
      break;
    }
  }

  return {
    glbBytes: bestBytes,
    stats: {
      rawBytes: rawGlbBytes.byteLength,
      optimizedBytes: bestBytes.byteLength,
      rawTriangles: initialCounts.triangles,
      optimizedTriangles: bestTris,
      maxTextureSize: bestTexSize,
      textureFormat: bestTexFormat,
      underLimit: bestBytes.byteLength <= targetMaxBytes,
      meshoptApplied,
      textureBytes: bestTexBytes,
      geometryBytes: bestGeoBytes,
      animationBytes: bestAnimBytes,
    },
  };
}

/**
 * #41 Batch Multi-GLB Optimization:
 * Compresses multiple .glb assets sequentially under the shared budget offline.
 */
export async function optimizeBatchGlb(
  items: Array<{ name: string; bytes: Uint8Array }>,
  budgetKb: BudgetPresetKb = 500
): Promise<Array<{ name: string; glbBytes: Uint8Array; stats: OptimizationStats; info: GlbInspection }>> {
  const results: Array<{
    name: string;
    glbBytes: Uint8Array;
    stats: OptimizationStats;
    info: GlbInspection;
  }> = [];

  for (const item of items) {
    const info = await inspectGlbBytes(item.bytes);
    const opt = await optimizeGlbBytes(item.bytes, { budgetKb });
    results.push({
      name: item.name,
      glbBytes: opt.glbBytes,
      stats: opt.stats,
      info,
    });
  }
  return results;
}
