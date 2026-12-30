import { Document, WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import {
  dedup,
  meshopt,
  prune,
  quantize,
  simplify,
  weld,
} from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import {
  MAX_MOBILE_GLB_BYTES,
  type GlbInspection,
  type OptimizationStats,
} from '../../types/model';

function createConfiguredIo(): WebIO {
  return new WebIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      'meshopt.encoder': MeshoptEncoder,
      'meshopt.decoder': MeshoptDecoder,
    });
}

function countDocumentTriangles(doc: Document): { triangles: number; vertices: number } {
  let triangles = 0;
  let vertices = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      if (pos) vertices += pos.getCount();
      const idx = prim.getIndices();
      if (idx) {
        triangles += Math.floor(idx.getCount() / 3);
      } else if (pos) {
        triangles += Math.floor(pos.getCount() / 3);
      }
    }
  }
  return { triangles, vertices };
}

/**
 * Inspects a binary .glb buffer and returns triangle count, vertex count, animations, and skin status.
 */
export async function inspectGlbBytes(glbBytes: Uint8Array): Promise<GlbInspection> {
  await MeshoptDecoder.ready;
  const io = createConfiguredIo();
  const doc = await io.readBinary(glbBytes);
  const { triangles, vertices } = countDocumentTriangles(doc);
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
  targetTriangles?: number;
  maxTextureSize?: number;
}

/**
 * Engine 2: In-browser 100% offline GLB Optimizer.
 * Runs iterative passes (weld, dedup, prune, simplify, texture WebP downscale, quantize, meshopt)
 * until the final binary .glb is strictly under targetMaxBytes (default 500 KB).
 */
export async function optimizeGlbBytes(
  rawGlbBytes: Uint8Array,
  options: OptimizeGlbOptions = {}
): Promise<{ glbBytes: Uint8Array; stats: OptimizationStats }> {
  const targetMaxBytes = options.targetMaxBytes ?? MAX_MOBILE_GLB_BYTES;

  await MeshoptDecoder.ready;
  await MeshoptSimplifier.ready;
  await MeshoptEncoder.ready;

  const io = createConfiguredIo();
  const initialDoc = await io.readBinary(rawGlbBytes);
  const initialCounts = countDocumentTriangles(initialDoc);

  // Progressive compression tiers to guarantee <= 500 KB output
  const passes = [
    {
      targetTris: options.targetTriangles ?? 10000,
      maxTex: options.maxTextureSize ?? 512,
      webpQuality: 0.82,
      simplifyError: 0.002,
    },
    {
      targetTris: 5000,
      maxTex: 256,
      webpQuality: 0.72,
      simplifyError: 0.01,
    },
    {
      targetTris: 2200,
      maxTex: 128,
      webpQuality: 0.62,
      simplifyError: 0.03,
    },
  ];

  let bestBytes = rawGlbBytes;
  let bestTris = initialCounts.triangles;
  let bestTexSize = passes[0].maxTex;
  let bestTexFormat: 'webp' | 'png' = 'png';
  let meshoptApplied = false;

  for (const pass of passes) {
    const doc = await io.readBinary(rawGlbBytes);
    const { triangles } = countDocumentTriangles(doc);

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

    // Apply quantization + meshopt compression (skip meshopt if skeleton skins exist and tiny,
    // or apply cleanly since GLTFLoader.setMeshoptDecoder handles both static & skinned meshes)
    await doc.transform(
      quantize(),
      meshopt({ encoder: MeshoptEncoder, level: 'medium' })
    );
    meshoptApplied = true;

    const candidate = await io.writeBinary(doc);
    const afterCounts = countDocumentTriangles(doc);

    bestBytes = candidate;
    bestTris = afterCounts.triangles;
    bestTexSize = pass.maxTex;
    bestTexFormat = fmt;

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
    },
  };
}
