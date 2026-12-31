import { Document, WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import type { EngineSculptOptions, ViewImageData, ViewSlot } from '../../types/model';
import { buildContourSculptedGeometry } from './contourMeshBuilder';
import {
  buildViewAtlasRgba,
  encodeRgbaForBrowser,
  encodeRgbaToPng,
} from './imageUtils';
import { buildSobelNormalMapRgba, detectPixelArtStyle } from './sheetEnhancements';

export interface SilhouetteBuildOptions {
  name?: string;
  resolution?: number;
  atlasQuadSize?: number;
  smoothIterations?: number; // #14 Laplacian surface smoothing
  enableNormalMap?: boolean; // #17 Sobel normal map
  sculptOptions?: EngineSculptOptions;
}

/**
 * Carves a dimension-synced, stylized low-poly 3D mesh from multi-view silhouettes
 * with Taubin/Laplacian smoothing and directional quadrant-locked UVs onto a 2x2 texture atlas.
 * Runs 100% offline in TypeScript.
 */
export async function generateSilhouetteGlb(
  views: Partial<Record<ViewSlot, ViewImageData>>,
  options: SilhouetteBuildOptions = {}
): Promise<{ glbBytes: Uint8Array; triangleCount: number }> {
  const sculpt = options.sculptOptions ?? {};
  const resolution = sculpt.voxelResolution ?? options.resolution ?? 22;
  const smoothIter = options.smoothIterations ?? 3;
  const leadView = views.front ?? views.back ?? views.left ?? views.right;
  const isPixelArt = leadView ? detectPixelArtStyle(leadView) : false;

  const contour = buildContourSculptedGeometry(views, {
    cols: resolution,
    rows: Math.round(resolution * 1.35),
    depth: Math.max(12, Math.round(resolution * 0.9)),
    smoothIterations: smoothIter,
    sculptOptions: sculpt,
  });

  const { positions, normals, uvs, indices } = contour;

  const doc = new Document();
  const buffer = doc.createBuffer('buffer');
  const atlas = buildViewAtlasRgba(views, options.atlasQuadSize ?? 128, isPixelArt);
  const encodedTex =
    typeof document !== 'undefined'
      ? await encodeRgbaForBrowser(atlas.rgba, atlas.width, atlas.height, 256, 0.85)
      : { bytes: encodeRgbaToPng(atlas.rgba, atlas.width, atlas.height), mimeType: 'image/png' as const };

  const texture = doc
    .createTexture('CharacterAtlas')
    .setImage(encodedTex.bytes)
    .setMimeType(encodedTex.mimeType);

  const material = doc
    .createMaterial('CharacterMaterial')
    .setBaseColorTexture(texture)
    .setRoughnessFactor(0.62)
    .setMetallicFactor(0.14);

  if (options.enableNormalMap) {
    const normalRgba = buildSobelNormalMapRgba(atlas.rgba, atlas.width, atlas.height);
    const encNorm =
      typeof document !== 'undefined'
        ? await encodeRgbaForBrowser(normalRgba, atlas.width, atlas.height, 256, 0.85)
        : { bytes: encodeRgbaToPng(normalRgba, atlas.width, atlas.height), mimeType: 'image/png' as const };
    const normTex = doc
      .createTexture('CharacterNormal')
      .setImage(encNorm.bytes)
      .setMimeType(encNorm.mimeType);
    material.setNormalTexture(normTex);
  }

  const posAcc = doc
    .createAccessor('POSITION')
    .setArray(new Float32Array(positions))
    .setType('VEC3')
    .setBuffer(buffer);
  const normAcc = doc
    .createAccessor('NORMAL')
    .setArray(new Float32Array(normals))
    .setType('VEC3')
    .setBuffer(buffer);
  const uvAcc = doc
    .createAccessor('TEXCOORD_0')
    .setArray(new Float32Array(uvs))
    .setType('VEC2')
    .setBuffer(buffer);
  const idxAcc = doc
    .createAccessor('INDICES')
    .setArray(
      positions.length / 3 > 65535 ? new Uint32Array(indices) : new Uint16Array(indices)
    )
    .setType('SCALAR')
    .setBuffer(buffer);

  const primitive = doc
    .createPrimitive()
    .setAttribute('POSITION', posAcc)
    .setAttribute('NORMAL', normAcc)
    .setAttribute('TEXCOORD_0', uvAcc)
    .setIndices(idxAcc)
    .setMaterial(material);

  const mesh = doc.createMesh(options.name ?? 'CarvedCharacter').addPrimitive(primitive);
  const node = doc.createNode(options.name ?? 'CarvedCharacter').setMesh(mesh);
  doc.createScene('Scene').addChild(node);

  const io = new WebIO().registerExtensions(ALL_EXTENSIONS);
  const glbBytes = await io.writeBinary(doc);

  return {
    glbBytes,
    triangleCount: indices.length / 3,
  };
}
