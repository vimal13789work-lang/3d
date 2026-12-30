import { Document, WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import type { ViewImageData, ViewSlot } from '../../types/model';
import {
  buildViewAtlasRgba,
  encodeRgbaForBrowser,
  encodeRgbaToPng,
  extractSilhouetteMask,
} from './imageUtils';

export interface SilhouetteBuildOptions {
  name?: string;
  resolution?: number;
  atlasQuadSize?: number;
}

/**
 * Carves a stylized low-poly 3D mesh from multi-view alpha silhouettes (Front/Back + Left/Right)
 * and maps each face to the corresponding quadrant in a 2x2 texture atlas.
 * Runs 100% offline in TypeScript.
 */
export async function generateSilhouetteGlb(
  views: Partial<Record<ViewSlot, ViewImageData>>,
  options: SilhouetteBuildOptions = {}
): Promise<{ glbBytes: Uint8Array; triangleCount: number }> {
  const resolution = options.resolution ?? 18;
  const cols = resolution;
  const rows = Math.round(resolution * 1.2);
  const depth = resolution;

  const frontView = views.front ?? views.back ?? views.left ?? views.right;
  const backView = views.back ?? frontView;
  const leftView = views.left ?? views.right;
  const rightView = views.right ?? views.left;

  const frontMask = frontView
    ? extractSilhouetteMask(frontView.rgba, frontView.width, frontView.height, cols, rows)
    : createFallbackMask(cols, rows);
  const backMask = backView
    ? extractSilhouetteMask(backView.rgba, backView.width, backView.height, cols, rows)
    : frontMask;

  // Combine front/back horizontal silhouette (flip X on back view)
  const xyMask = new Uint8Array(cols * rows);
  let xyCount = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const f = frontMask[y * cols + x];
      const b = backMask[y * cols + (cols - 1 - x)];
      const solid = f | b;
      xyMask[y * cols + x] = solid;
      if (solid) xyCount++;
    }
  }
  if (xyCount === 0) {
    xyMask.set(createFallbackMask(cols, rows));
  }

  // Side silhouette mask (Z-Y plane). If no side views uploaded, sculpt a rounded thickness profile.
  const zyMask = new Uint8Array(depth * rows);
  if (leftView || rightView) {
    const lMask = leftView
      ? extractSilhouetteMask(leftView.rgba, leftView.width, leftView.height, depth, rows)
      : null;
    const rMask = rightView
      ? extractSilhouetteMask(rightView.rgba, rightView.width, rightView.height, depth, rows)
      : null;
    let zyCount = 0;
    for (let y = 0; y < rows; y++) {
      for (let z = 0; z < depth; z++) {
        const lv = lMask ? lMask[y * depth + z] : 0;
        const rv = rMask ? rMask[y * depth + (depth - 1 - z)] : 0;
        const solid = lv | rv;
        zyMask[y * depth + z] = solid;
        if (solid) zyCount++;
      }
    }
    if (zyCount === 0) {
      fillRoundedProfile(zyMask, depth, rows);
    }
  } else {
    fillRoundedProfile(zyMask, depth, rows);
  }

  // Populate 3D voxel grid via visual-hull intersection
  const voxels = new Uint8Array(cols * rows * depth);
  const idx3 = (x: number, y: number, z: number) => (y * depth + z) * cols + x;
  let filledVoxels = 0;
  for (let y = 0; y < rows; y++) {
    for (let z = 0; z < depth; z++) {
      if (!zyMask[y * depth + z]) continue;
      for (let x = 0; x < cols; x++) {
        if (xyMask[y * cols + x]) {
          voxels[idx3(x, y, z)] = 1;
          filledVoxels++;
        }
      }
    }
  }

  // Fallback if intersection was empty (e.g. disjoint front/side outlines): use front extrusion
  if (filledVoxels === 0) {
    const zMin = Math.floor(depth * 0.3);
    const zMax = Math.ceil(depth * 0.7);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        if (!xyMask[y * cols + x]) continue;
        for (let z = zMin; z < zMax; z++) {
          voxels[idx3(x, y, z)] = 1;
        }
      }
    }
  }

  const isSolid = (x: number, y: number, z: number) => {
    if (x < 0 || x >= cols || y < 0 || y >= rows || z < 0 || z >= depth) return false;
    return voxels[idx3(x, y, z)] === 1;
  };

  // Extract exposed faces with quadrant-mapped UVs
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const voxelScale = 1.6 / rows;
  const xOff = -cols * 0.5;
  const zOff = -depth * 0.5;

  // Atlas quadrants:
  // Front (top-left): u [0..0.5], v [0..0.5] (glTF UV top=0)
  // Back (top-right): u [0.5..1], v [0..0.5]
  // Left (bottom-left): u [0..0.5], v [0.5..1]
  // Right (bottom-right): u [0.5..1], v [0.5..1]
  const pushQuad = (
    verts: Array<[number, number, number]>,
    norm: [number, number, number],
    uvQuad: Array<[number, number]>
  ) => {
    const base = positions.length / 3;
    for (let i = 0; i < 4; i++) {
      positions.push(verts[i][0], verts[i][1], verts[i][2]);
      normals.push(norm[0], norm[1], norm[2]);
      uvs.push(uvQuad[i][0], uvQuad[i][1]);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  for (let y = 0; y < rows; y++) {
    // Flip Y so image row 0 is at the top of the 3D character
    const wy0 = (rows - 1 - y) * voxelScale;
    const wy1 = (rows - y) * voxelScale;
    const vTop = (y / rows) * 0.48 + 0.01;
    const vBot = ((y + 1) / rows) * 0.48 + 0.01;

    for (let z = 0; z < depth; z++) {
      const wz0 = (z + zOff) * voxelScale;
      const wz1 = (z + 1 + zOff) * voxelScale;
      const uSide0 = (z / depth) * 0.48 + 0.01;
      const uSide1 = ((z + 1) / depth) * 0.48 + 0.01;

      for (let x = 0; x < cols; x++) {
        if (!isSolid(x, y, z)) continue;

        const wx0 = (x + xOff) * voxelScale;
        const wx1 = (x + 1 + xOff) * voxelScale;
        const uFront0 = (x / cols) * 0.48 + 0.01;
        const uFront1 = ((x + 1) / cols) * 0.48 + 0.01;

        // +Z (Front) -> Top-Left quadrant
        if (!isSolid(x, y, z + 1)) {
          pushQuad(
            [
              [wx0, wy0, wz1],
              [wx1, wy0, wz1],
              [wx1, wy1, wz1],
              [wx0, wy1, wz1],
            ],
            [0, 0, 1],
            [
              [uFront0, vBot],
              [uFront1, vBot],
              [uFront1, vTop],
              [uFront0, vTop],
            ]
          );
        }

        // -Z (Back) -> Top-Right quadrant
        if (!isSolid(x, y, z - 1)) {
          const ub0 = 0.5 + ((cols - 1 - x) / cols) * 0.48 + 0.01;
          const ub1 = 0.5 + ((cols - x) / cols) * 0.48 + 0.01;
          pushQuad(
            [
              [wx1, wy0, wz0],
              [wx0, wy0, wz0],
              [wx0, wy1, wz0],
              [wx1, wy1, wz0],
            ],
            [0, 0, -1],
            [
              [ub0, vBot],
              [ub1, vBot],
              [ub1, vTop],
              [ub0, vTop],
            ]
          );
        }

        // -X (Left) -> Bottom-Left quadrant
        if (!isSolid(x - 1, y, z)) {
          pushQuad(
            [
              [wx0, wy0, wz0],
              [wx0, wy0, wz1],
              [wx0, wy1, wz1],
              [wx0, wy1, wz0],
            ],
            [-1, 0, 0],
            [
              [uSide0, 0.5 + vBot],
              [uSide1, 0.5 + vBot],
              [uSide1, 0.5 + vTop],
              [uSide0, 0.5 + vTop],
            ]
          );
        }

        // +X (Right) -> Bottom-Right quadrant
        if (!isSolid(x + 1, y, z)) {
          const ur0 = 0.5 + ((depth - 1 - z) / depth) * 0.48 + 0.01;
          const ur1 = 0.5 + ((depth - z) / depth) * 0.48 + 0.01;
          pushQuad(
            [
              [wx1, wy0, wz1],
              [wx1, wy0, wz0],
              [wx1, wy1, wz0],
              [wx1, wy1, wz1],
            ],
            [1, 0, 0],
            [
              [ur0, 0.5 + vBot],
              [ur1, 0.5 + vBot],
              [ur1, 0.5 + vTop],
              [ur0, 0.5 + vTop],
            ]
          );
        }

        // +Y (Top) -> sample top edge of Front
        if (!isSolid(x, y - 1, z)) {
          pushQuad(
            [
              [wx0, wy1, wz1],
              [wx1, wy1, wz1],
              [wx1, wy1, wz0],
              [wx0, wy1, wz0],
            ],
            [0, 1, 0],
            [
              [uFront0, vTop],
              [uFront1, vTop],
              [uFront1, vTop],
              [uFront0, vTop],
            ]
          );
        }

        // -Y (Bottom) -> sample bottom edge of Front
        if (!isSolid(x, y + 1, z)) {
          pushQuad(
            [
              [wx0, wy0, wz0],
              [wx1, wy0, wz0],
              [wx1, wy0, wz1],
              [wx0, wy0, wz1],
            ],
            [0, -1, 0],
            [
              [uFront0, vBot],
              [uFront1, vBot],
              [uFront1, vBot],
              [uFront0, vBot],
            ]
          );
        }
      }
    }
  }

  // Build glTF Document
  const doc = new Document();
  const buffer = doc.createBuffer('buffer');
  const atlas = buildViewAtlasRgba(views, options.atlasQuadSize ?? 128);
  const encodedTex =
    typeof document !== 'undefined'
      ? await encodeRgbaForBrowser(atlas.rgba, atlas.width, atlas.height, 256, 0.82)
      : { bytes: encodeRgbaToPng(atlas.rgba, atlas.width, atlas.height), mimeType: 'image/png' as const };

  const texture = doc
    .createTexture('CharacterAtlas')
    .setImage(encodedTex.bytes)
    .setMimeType(encodedTex.mimeType);

  const material = doc
    .createMaterial('CharacterMaterial')
    .setBaseColorTexture(texture)
    .setRoughnessFactor(0.75)
    .setMetallicFactor(0.08);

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

function createFallbackMask(cols: number, rows: number): Uint8Array {
  const mask = new Uint8Array(cols * rows);
  for (let y = 1; y < rows - 1; y++) {
    for (let x = Math.floor(cols * 0.2); x < Math.ceil(cols * 0.8); x++) {
      mask[y * cols + x] = 1;
    }
  }
  return mask;
}

function fillRoundedProfile(mask: Uint8Array, depth: number, rows: number) {
  const center = (depth - 1) / 2;
  const maxR = depth * 0.28;
  for (let y = 0; y < rows; y++) {
    const ny = y / rows;
    const taper = 0.72 + 0.28 * Math.sin(ny * Math.PI);
    const half = maxR * taper;
    for (let z = 0; z < depth; z++) {
      mask[y * depth + z] = Math.abs(z - center) <= half ? 1 : 0;
    }
  }
}
