import { Document, WebIO, type Accessor, type Buffer, type Node } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import type { TemplateKind, ViewImageData, ViewSlot } from '../../types/model';
import {
  buildViewAtlasRgba,
  encodeRgbaForBrowser,
  encodeRgbaToPng,
  extractDominantColor,
} from './imageUtils';

interface RegionUVRect {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

interface ViewAnatomy {
  fgMinX: number;
  fgMaxX: number;
  fgMinY: number;
  fgMaxY: number;
  neckY: number;
  waistY: number;
  headRect: RegionUVRect;
  torsoRect: RegionUVRect;
  legLRect: RegionUVRect;
  legRRect: RegionUVRect;
  armPointUV: [number, number];
}

interface SculptPart {
  rx: number;
  ry: number;
  rz: number;
  cx: number;
  cy: number;
  cz: number;
  power: number;
  jointIndex: number;
  quads: {
    front: RegionUVRect;
    back: RegionUVRect;
    left: RegionUVRect;
    right: RegionUVRect;
  };
  solidPoint?: boolean;
}

function eulerToQuat(rx: number, ry: number, rz: number): [number, number, number, number] {
  const c1 = Math.cos(rx / 2);
  const c2 = Math.cos(ry / 2);
  const c3 = Math.cos(rz / 2);
  const s1 = Math.sin(rx / 2);
  const s2 = Math.sin(ry / 2);
  const s3 = Math.sin(rz / 2);
  return [
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 + s1 * s2 * c3,
    c1 * c2 * c3 - s1 * s2 * s3,
  ];
}

function signedPow(v: number, p: number): number {
  if (v === 0) return 0;
  return (v < 0 ? -1 : 1) * Math.pow(Math.abs(v), p);
}

function toAtlasRect(
  quadrant: 'front' | 'back' | 'left' | 'right',
  local: RegionUVRect
): RegionUVRect {
  const qOffU = quadrant === 'back' || quadrant === 'right' ? 0.5 : 0;
  const qOffV = quadrant === 'left' || quadrant === 'right' ? 0.5 : 0;
  const pad = 0.008;
  const u0 = qOffU + Math.max(pad, Math.min(0.5 - pad, local.u0 * 0.5));
  const u1 = qOffU + Math.max(pad, Math.min(0.5 - pad, local.u1 * 0.5));
  const v0 = qOffV + Math.max(pad, Math.min(0.5 - pad, local.v0 * 0.5));
  const v1 = qOffV + Math.max(pad, Math.min(0.5 - pad, local.v1 * 0.5));
  return { u0, u1, v0, v1 };
}

/**
 * Measures normalized head, torso, arm, and leg bounding regions directly from an uploaded view
 * so the sculpted 3D rig matches the character's real silhouette and maps each body part cleanly.
 */
function measureViewAnatomy(view?: ViewImageData): ViewAnatomy {
  if (!view || view.width === 0 || view.height === 0) {
    return {
      fgMinX: 0.2,
      fgMaxX: 0.8,
      fgMinY: 0.08,
      fgMaxY: 0.94,
      neckY: 0.44,
      waistY: 0.76,
      headRect: { u0: 0.22, u1: 0.78, v0: 0.08, v1: 0.44 },
      torsoRect: { u0: 0.24, u1: 0.76, v0: 0.44, v1: 0.76 },
      legLRect: { u0: 0.26, u1: 0.48, v0: 0.76, v1: 0.94 },
      legRRect: { u0: 0.52, u1: 0.74, v0: 0.76, v1: 0.94 },
      armPointUV: [0.22, 0.56],
    };
  }

  const { rgba, width, height } = view;
  const rowMinX = new Int32Array(height).fill(width);
  const rowMaxX = new Int32Array(height).fill(-1);
  let fgMinX = width;
  let fgMaxX = -1;
  let fgMinY = height;
  let fgMaxY = -1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] >= 40) {
        if (x < rowMinX[y]) rowMinX[y] = x;
        if (x > rowMaxX[y]) rowMaxX[y] = x;
        if (x < fgMinX) fgMinX = x;
        if (x > fgMaxX) fgMaxX = x;
        if (y < fgMinY) fgMinY = y;
        if (y > fgMaxY) fgMaxY = y;
      }
    }
  }

  if (fgMaxX < fgMinX || fgMaxY < fgMinY) {
    return measureViewAnatomy(undefined);
  }

  const fgW = Math.max(1, fgMaxX - fgMinX + 1);
  const fgH = Math.max(1, fgMaxY - fgMinY + 1);

  // Locate neck pinch row between 32% and 56% of character height
  const neckSearch0 = fgMinY + Math.floor(fgH * 0.32);
  const neckSearch1 = fgMinY + Math.floor(fgH * 0.56);
  let neckRow = fgMinY + Math.floor(fgH * 0.44);
  let bestNeckScore = Infinity;
  const idealNeckRow = fgMinY + fgH * 0.45;
  for (let y = neckSearch0; y <= neckSearch1; y++) {
    if (rowMaxX[y] < rowMinX[y]) continue;
    const span = rowMaxX[y] - rowMinX[y] + 1;
    const score = span + Math.abs(y - idealNeckRow) * 0.35;
    if (score < bestNeckScore) {
      bestNeckScore = score;
      neckRow = y;
    }
  }

  // Locate waist / leg split between 68% and 84% of character height
  const waistSearch0 = fgMinY + Math.floor(fgH * 0.68);
  const waistSearch1 = fgMinY + Math.floor(fgH * 0.84);
  let waistRow = fgMinY + Math.floor(fgH * 0.76);
  const centerX = Math.round((fgMinX + fgMaxX) / 2);
  for (let y = waistSearch0; y <= waistSearch1; y++) {
    // Prefer first row where center gap opens between legs
    if (rgba[(y * width + centerX) * 4 + 3] < 40) {
      waistRow = y;
      break;
    }
  }

  const bandBounds = (y0: number, y1: number, xClamp0 = 0, xClamp1 = width - 1): RegionUVRect => {
    let bMinX = xClamp1;
    let bMaxX = xClamp0;
    let found = false;
    for (let y = Math.max(0, y0); y <= Math.min(height - 1, y1); y++) {
      for (let x = Math.max(0, xClamp0); x <= Math.min(width - 1, xClamp1); x++) {
        if (rgba[(y * width + x) * 4 + 3] >= 40) {
          if (x < bMinX) bMinX = x;
          if (x > bMaxX) bMaxX = x;
          found = true;
        }
      }
    }
    if (!found || bMaxX <= bMinX) {
      return {
        u0: fgMinX / width,
        u1: (fgMaxX + 1) / width,
        v0: y0 / height,
        v1: Math.min(1, (y1 + 1) / height),
      };
    }
    return {
      u0: bMinX / width,
      u1: (bMaxX + 1) / width,
      v0: y0 / height,
      v1: Math.min(1, (y1 + 1) / height),
    };
  };

  // For torso, exclude wide out-stretched arms so torso UV maps cleanly onto chest core/armor
  const torsoFull = bandBounds(neckRow, waistRow);
  const torsoInnerPad = (torsoFull.u1 - torsoFull.u0) * 0.14;
  const torsoRect: RegionUVRect = {
    u0: torsoFull.u0 + torsoInnerPad,
    u1: torsoFull.u1 - torsoInnerPad,
    v0: torsoFull.v0,
    v1: torsoFull.v1,
  };

  const headRect = bandBounds(fgMinY, neckRow);
  const legLRect = bandBounds(waistRow, fgMaxY, 0, centerX);
  const legRRect = bandBounds(waistRow, fgMaxY, centerX, width - 1);

  // Sample an opaque pixel near the outer arm/shoulder region
  let armU = Math.min(0.95, fgMinX / width + (fgW / width) * 0.16);
  let armV = (neckRow + waistRow) / (2 * height);
  const midArmY = Math.min(height - 1, Math.round((neckRow + waistRow) * 0.5));
  for (let x = fgMinX; x <= fgMaxX; x++) {
    if (rgba[(midArmY * width + x) * 4 + 3] >= 120) {
      armU = (x + 2) / width;
      armV = midArmY / height;
      break;
    }
  }

  return {
    fgMinX: fgMinX / width,
    fgMaxX: (fgMaxX + 1) / width,
    fgMinY: fgMinY / height,
    fgMaxY: (fgMaxY + 1) / height,
    neckY: neckRow / height,
    waistY: waistRow / height,
    headRect,
    torsoRect,
    legLRect,
    legRRect,
    armPointUV: [armU, armV],
  };
}

/**
 * Generates a sculpted low-poly rounded superellipsoid split into 4 cleanly separated
 * UV projection quadrants (Front, Right, Back, Left) so zero UV seam stretching occurs.
 */
function appendSculptedSuperellipsoid(
  part: SculptPart,
  positions: number[],
  normals: number[],
  uvs: number[],
  joints: number[],
  weights: number[],
  indices: number[]
) {
  const { rx, ry, rz, cx, cy, cz, power, jointIndex, quads, solidPoint } = part;
  const segU = 4; // 4 quads per side (16 around Y)
  const segV = 7; // 7 rings from bottom pole to top pole

  const quadDefs: Array<{
    angleStart: number;
    angleEnd: number;
    rect: RegionUVRect;
  }> = [
    { angleStart: -Math.PI * 0.25, angleEnd: Math.PI * 0.25, rect: quads.front },
    { angleStart: Math.PI * 0.25, angleEnd: Math.PI * 0.75, rect: quads.right },
    { angleStart: Math.PI * 0.75, angleEnd: Math.PI * 1.25, rect: quads.back },
    { angleStart: Math.PI * 1.25, angleEnd: Math.PI * 1.75, rect: quads.left },
  ];

  for (const q of quadDefs) {
    const baseVertex = positions.length / 3;
    const stride = segU + 1;

    for (let iv = 0; iv <= segV; iv++) {
      const vNorm = iv / segV; // 0 = bottom, 1 = top
      const vAngle = -Math.PI * 0.5 + vNorm * Math.PI;
      const cosV = Math.cos(vAngle);
      const sinV = Math.sin(vAngle);

      for (let iu = 0; iu <= segU; iu++) {
        const uNorm = iu / segU; // 0..1 left-to-right across this side
        const uAngle = q.angleStart + uNorm * (q.angleEnd - q.angleStart);

        const nx0 = cosV * Math.sin(uAngle);
        const ny0 = sinV;
        const nz0 = cosV * Math.cos(uAngle);

        const px = cx + rx * signedPow(nx0, power);
        const py = cy + ry * signedPow(ny0, power);
        const pz = cz + rz * signedPow(nz0, power);

        // Analytic outward normal
        const len = Math.hypot(nx0 / Math.max(0.05, rx), ny0 / Math.max(0.05, ry), nz0 / Math.max(0.05, rz)) || 1;
        const nx = (nx0 / Math.max(0.05, rx)) / len;
        const ny = (ny0 / Math.max(0.05, ry)) / len;
        const nz = (nz0 / Math.max(0.05, rz)) / len;

        let u: number;
        let v: number;
        if (solidPoint) {
          u = q.rect.u0 + 0.5 * (q.rect.u1 - q.rect.u0);
          v = q.rect.v0 + (1 - vNorm) * (q.rect.v1 - q.rect.v0);
        } else {
          // Slight horizontal inset at extreme side edges avoids sampling empty side margins
          const easedU = 0.06 + uNorm * 0.88;
          const easedV = 1 - vNorm;
          u = q.rect.u0 + easedU * (q.rect.u1 - q.rect.u0);
          v = q.rect.v0 + easedV * (q.rect.v1 - q.rect.v0);
        }

        positions.push(px, py, pz);
        normals.push(nx, ny, nz);
        uvs.push(u, v);
        joints.push(jointIndex, 0, 0, 0);
        weights.push(1, 0, 0, 0);
      }
    }

    for (let iv = 0; iv < segV; iv++) {
      for (let iu = 0; iu < segU; iu++) {
        const i00 = baseVertex + iv * stride + iu;
        const i10 = i00 + 1;
        const i01 = i00 + stride;
        const i11 = i01 + 1;
        if (iv > 0) {
          indices.push(i00, i10, i11);
        }
        if (iv < segV - 1) {
          indices.push(i00, i11, i01);
        }
      }
    }
  }
}

function buildSilhouetteSyncedRig(
  views: Partial<Record<ViewSlot, ViewImageData>>,
  template: TemplateKind
): {
  parts: SculptPart[];
  jointPositions: Array<[number, number, number]>;
} {
  const frontView = views.front ?? views.back ?? views.left ?? views.right;
  const backView = views.back ?? frontView;
  const leftView = views.left ?? views.right ?? frontView;
  const rightView = views.right ?? views.left ?? frontView;

  const frontA = measureViewAnatomy(frontView);
  const backA = measureViewAnatomy(backView);
  const leftA = measureViewAnatomy(leftView);
  const rightA = measureViewAnatomy(rightView);

  // Compute physical character height ~ 1.62 units, scaled from real character proportions
  const totalH = 1.62;
  const fgSpanH = Math.max(0.2, frontA.fgMaxY - frontA.fgMinY);
  const headFrac = Math.max(0.28, Math.min(0.56, (frontA.neckY - frontA.fgMinY) / fgSpanH));
  const torsoFrac = Math.max(0.22, Math.min(0.45, (frontA.waistY - frontA.neckY) / fgSpanH));
  const legFrac = Math.max(0.16, 1 - headFrac - torsoFrac);

  const legH = totalH * legFrac;
  const torsoH = totalH * torsoFrac;
  const headH = totalH * headFrac;

  const headImgW = Math.max(0.14, frontA.headRect.u1 - frontA.headRect.u0);
  const headImgH = Math.max(0.14, frontA.headRect.v1 - frontA.headRect.v0);
  const headAspect = headImgW / headImgH;

  const sideHeadW = Math.max(0.14, leftA.headRect.u1 - leftA.headRect.u0);
  const sideHeadH = Math.max(0.14, leftA.headRect.v1 - leftA.headRect.v0);
  const headDepthAspect = sideHeadW / sideHeadH;

  const torsoImgW = Math.max(0.14, frontA.torsoRect.u1 - frontA.torsoRect.u0);
  const torsoImgH = Math.max(0.14, frontA.torsoRect.v1 - frontA.torsoRect.v0);
  const torsoAspect = torsoImgW / torsoImgH;

  const sideTorsoW = Math.max(0.14, leftA.torsoRect.u1 - leftA.torsoRect.u0);
  const sideTorsoH = Math.max(0.14, leftA.torsoRect.v1 - leftA.torsoRect.v0);
  const torsoDepthAspect = sideTorsoW / sideTorsoH;

  // Slightly soften/normalize extremes while staying faithful to character sheet proportions
  const headRy = headH * 0.52;
  const headRx = Math.max(0.18, Math.min(0.44, headRy * headAspect * 0.92));
  const headRz = Math.max(0.18, Math.min(0.42, headRy * headDepthAspect * 0.88));

  const torsoRy = torsoH * 0.52;
  const torsoRx = Math.max(0.18, Math.min(0.36, torsoRy * torsoAspect * 0.92));
  const torsoRz = Math.max(0.15, Math.min(0.32, torsoRy * torsoDepthAspect * 0.85));

  const legRy = legH * 0.52;
  const legRx = Math.max(0.08, Math.min(0.14, torsoRx * 0.42));
  const legRz = Math.max(0.09, Math.min(0.16, torsoRz * 0.52));

  const armRy = torsoRy * 0.86;
  const armRx = Math.max(0.065, Math.min(0.11, torsoRx * 0.34));
  const armRz = armRx;

  const legCenterY = legRy;
  const torsoCenterY = legH + torsoRy * 0.92;
  const headCenterY = legH + torsoH * 0.92 + headRy * 0.95;

  const hipX = Math.max(legRx * 1.15, torsoRx * 0.48);
  const shoulderX = torsoRx + armRx * 0.88;
  const shoulderY = torsoCenterY + torsoRy * 0.48;
  const armCenterY = torsoCenterY + torsoRy * 0.04;

  // Power controls roundness: chibi/bot are cute rounded squircles, blocky slightly firmer
  const bodyPower = template === 'blocky' ? 0.56 : 0.78;
  const limbPower = template === 'blocky' ? 0.72 : 0.88;

  const makeArmPointRect = (
    q: 'front' | 'back' | 'left' | 'right',
    anat: ViewAnatomy
  ): RegionUVRect => {
    const [au, av] = anat.armPointUV;
    return toAtlasRect(q, {
      u0: Math.max(0.02, au - 0.015),
      u1: Math.min(0.98, au + 0.015),
      v0: Math.max(0.02, av - 0.08),
      v1: Math.min(0.98, av + 0.08),
    });
  };

  const armQuads = {
    front: makeArmPointRect('front', frontA),
    back: makeArmPointRect('back', backA),
    left: makeArmPointRect('left', leftA),
    right: makeArmPointRect('right', rightA),
  };

  const legLQuads = {
    front: toAtlasRect('front', frontA.legLRect),
    back: toAtlasRect('back', backA.legRRect),
    left: toAtlasRect('left', leftA.legLRect),
    right: toAtlasRect('right', rightA.legLRect),
  };

  const legRQuads = {
    front: toAtlasRect('front', frontA.legRRect),
    back: toAtlasRect('back', backA.legLRect),
    left: toAtlasRect('left', leftA.legRRect),
    right: toAtlasRect('right', rightA.legRRect),
  };

  // Joint indices: 0=Hips, 1=Torso, 2=Head, 3=ArmL, 4=ArmR, 5=LegL, 6=LegR
  const jointPositions: Array<[number, number, number]> = [
    [0, legH * 1.02, 0], // 0 Hips
    [0, torsoCenterY, 0], // 1 Torso
    [0, legH + torsoH * 0.92, 0], // 2 Head pivot at neck
    [-shoulderX, shoulderY, 0], // 3 ArmL pivot at shoulder
    [shoulderX, shoulderY, 0], // 4 ArmR pivot at shoulder
    [-hipX, legH, 0], // 5 LegL pivot at hip
    [hipX, legH, 0], // 6 LegR pivot at hip
  ];

  const parts: SculptPart[] = [
    // 1. Torso
    {
      rx: torsoRx,
      ry: torsoRy,
      rz: torsoRz,
      cx: 0,
      cy: torsoCenterY,
      cz: 0,
      power: bodyPower,
      jointIndex: 1,
      quads: {
        front: toAtlasRect('front', frontA.torsoRect),
        back: toAtlasRect('back', backA.torsoRect),
        left: toAtlasRect('left', leftA.torsoRect),
        right: toAtlasRect('right', rightA.torsoRect),
      },
    },
    // 2. Head
    {
      rx: headRx,
      ry: headRy,
      rz: headRz,
      cx: 0,
      cy: headCenterY,
      cz: 0,
      power: bodyPower,
      jointIndex: 2,
      quads: {
        front: toAtlasRect('front', frontA.headRect),
        back: toAtlasRect('back', backA.headRect),
        left: toAtlasRect('left', leftA.headRect),
        right: toAtlasRect('right', rightA.headRect),
      },
    },
    // 3. Left Arm
    {
      rx: armRx,
      ry: armRy,
      rz: armRz,
      cx: -shoulderX,
      cy: armCenterY,
      cz: 0,
      power: limbPower,
      jointIndex: 3,
      quads: armQuads,
      solidPoint: true,
    },
    // 4. Right Arm
    {
      rx: armRx,
      ry: armRy,
      rz: armRz,
      cx: shoulderX,
      cy: armCenterY,
      cz: 0,
      power: limbPower,
      jointIndex: 4,
      quads: armQuads,
      solidPoint: true,
    },
    // 5. Left Leg
    {
      rx: legRx,
      ry: legRy,
      rz: legRz,
      cx: -hipX,
      cy: legCenterY,
      cz: 0,
      power: limbPower,
      jointIndex: 5,
      quads: legLQuads,
    },
    // 6. Right Leg
    {
      rx: legRx,
      ry: legRy,
      rz: legRz,
      cx: hipX,
      cy: legCenterY,
      cz: 0,
      power: limbPower,
      jointIndex: 6,
      quads: legRQuads,
    },
  ];

  return { parts, jointPositions };
}

function addKeyframeTrack(
  doc: Document,
  buffer: Buffer,
  animName: string,
  targetNode: Node,
  path: 'translation' | 'rotation',
  times: number[],
  values: number[]
) {
  const anim =
    doc.getRoot().listAnimations().find((a) => a.getName() === animName) ??
    doc.createAnimation(animName);

  const input = doc
    .createAccessor()
    .setArray(new Float32Array(times))
    .setType('SCALAR')
    .setBuffer(buffer);
  const output = doc
    .createAccessor()
    .setArray(new Float32Array(values))
    .setType(path === 'translation' ? 'VEC3' : 'VEC4')
    .setBuffer(buffer);

  const sampler = doc
    .createAnimationSampler()
    .setInput(input)
    .setOutput(output)
    .setInterpolation('LINEAR');

  const channel = doc
    .createAnimationChannel()
    .setTargetNode(targetNode)
    .setTargetPath(path)
    .setSampler(sampler);

  anim.addSampler(sampler).addChannel(channel);
}

/**
 * Generates a silhouette-synced, sculpted, bone-rigged <500 KB .glb character mapped cleanly
 * with the user's Front/Back/Left/Right views and 4 AnimationClips (Idle, Walk, Jump, Quirky).
 */
export async function generateRiggedTemplateGlb(
  views: Partial<Record<ViewSlot, ViewImageData>>,
  options: { name?: string; template?: TemplateKind; quadSize?: number } = {}
): Promise<{ glbBytes: Uint8Array; triangleCount: number; animations: string[] }> {
  const template = options.template ?? 'bot';
  const leadView = views.front ?? views.back ?? views.left ?? views.right;
  if (leadView) {
    extractDominantColor(leadView.rgba);
  }

  const { parts, jointPositions } = buildSilhouetteSyncedRig(views, template);

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const joints: number[] = [];
  const weights: number[] = [];
  const indices: number[] = [];

  for (const part of parts) {
    appendSculptedSuperellipsoid(part, positions, normals, uvs, joints, weights, indices);
  }

  const doc = new Document();
  const buffer = doc.createBuffer('buffer');

  const atlas = buildViewAtlasRgba(views, options.quadSize ?? 128);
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
    .setRoughnessFactor(0.45)
    .setMetallicFactor(0.18);

  const posAcc = doc.createAccessor('POSITION').setArray(new Float32Array(positions)).setType('VEC3').setBuffer(buffer);
  const normAcc = doc.createAccessor('NORMAL').setArray(new Float32Array(normals)).setType('VEC3').setBuffer(buffer);
  const uvAcc = doc.createAccessor('TEXCOORD_0').setArray(new Float32Array(uvs)).setType('VEC2').setBuffer(buffer);
  const jointsAcc = doc.createAccessor('JOINTS_0').setArray(new Uint16Array(joints)).setType('VEC4').setBuffer(buffer);
  const weightsAcc = doc.createAccessor('WEIGHTS_0').setArray(new Float32Array(weights)).setType('VEC4').setBuffer(buffer);
  const idxAcc = doc.createAccessor('INDICES').setArray(new Uint16Array(indices)).setType('SCALAR').setBuffer(buffer);

  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', posAcc)
    .setAttribute('NORMAL', normAcc)
    .setAttribute('TEXCOORD_0', uvAcc)
    .setAttribute('JOINTS_0', jointsAcc)
    .setAttribute('WEIGHTS_0', weightsAcc)
    .setIndices(idxAcc)
    .setMaterial(material);

  const mesh = doc.createMesh(options.name ?? 'MascotMesh').addPrimitive(prim);

  // Build skeleton hierarchy (relative translations)
  const hipsPos = jointPositions[0];
  const rel = (i: number): [number, number, number] => [
    jointPositions[i][0] - hipsPos[0],
    jointPositions[i][1] - hipsPos[1],
    jointPositions[i][2] - hipsPos[2],
  ];

  const hips = doc.createNode('Hips').setTranslation(hipsPos);
  const torso = doc.createNode('Torso').setTranslation(rel(1));
  const head = doc.createNode('Head').setTranslation([
    jointPositions[2][0] - jointPositions[1][0],
    jointPositions[2][1] - jointPositions[1][1],
    jointPositions[2][2] - jointPositions[1][2],
  ]);
  const armL = doc.createNode('ArmL').setTranslation([
    jointPositions[3][0] - jointPositions[1][0],
    jointPositions[3][1] - jointPositions[1][1],
    jointPositions[3][2] - jointPositions[1][2],
  ]);
  const armR = doc.createNode('ArmR').setTranslation([
    jointPositions[4][0] - jointPositions[1][0],
    jointPositions[4][1] - jointPositions[1][1],
    jointPositions[4][2] - jointPositions[1][2],
  ]);
  const legL = doc.createNode('LegL').setTranslation(rel(5));
  const legR = doc.createNode('LegR').setTranslation(rel(6));

  torso.addChild(head).addChild(armL).addChild(armR);
  hips.addChild(torso).addChild(legL).addChild(legR);

  const jointNodes = [hips, torso, head, armL, armR, legL, legR];

  // Inverse bind matrices (column-major 4x4 translation = -worldPos)
  const ibmData = new Float32Array(jointNodes.length * 16);
  for (let i = 0; i < jointNodes.length; i++) {
    const base = i * 16;
    ibmData[base] = 1;
    ibmData[base + 5] = 1;
    ibmData[base + 10] = 1;
    ibmData[base + 15] = 1;
    ibmData[base + 12] = -jointPositions[i][0];
    ibmData[base + 13] = -jointPositions[i][1];
    ibmData[base + 14] = -jointPositions[i][2];
  }
  const ibmAcc: Accessor = doc
    .createAccessor('IBM')
    .setArray(ibmData)
    .setType('MAT4')
    .setBuffer(buffer);

  const skin = doc
    .createSkin('CharacterSkin')
    .setSkeleton(hips)
    .setInverseBindMatrices(ibmAcc);
  for (const jn of jointNodes) {
    skin.addJoint(jn);
  }

  const meshNode = doc.createNode('CharacterMesh').setMesh(mesh).setSkin(skin);
  const root = doc.createNode(options.name ?? 'CharacterRoot').addChild(hips).addChild(meshNode);
  doc.createScene('Scene').addChild(root);

  // 1. Idle clip (subtle breathing + head scan)
  addKeyframeTrack(
    doc,
    buffer,
    'Idle',
    hips,
    'translation',
    [0, 0.8, 1.6],
    [
      hipsPos[0], hipsPos[1], hipsPos[2],
      hipsPos[0], hipsPos[1] + 0.03, hipsPos[2],
      hipsPos[0], hipsPos[1], hipsPos[2],
    ]
  );
  addKeyframeTrack(
    doc,
    buffer,
    'Idle',
    head,
    'rotation',
    [0, 0.8, 1.6],
    [...eulerToQuat(0, -0.1, 0), ...eulerToQuat(0.05, 0.1, 0), ...eulerToQuat(0, -0.1, 0)]
  );

  // 2. Walk clip (opposite arm/leg swing + hip bounce)
  const walkTimes = [0, 0.25, 0.5, 0.75, 1.0];
  addKeyframeTrack(
    doc,
    buffer,
    'Walk',
    hips,
    'translation',
    walkTimes,
    [
      hipsPos[0], hipsPos[1], hipsPos[2],
      hipsPos[0], hipsPos[1] + 0.05, hipsPos[2],
      hipsPos[0], hipsPos[1], hipsPos[2],
      hipsPos[0], hipsPos[1] + 0.05, hipsPos[2],
      hipsPos[0], hipsPos[1], hipsPos[2],
    ]
  );
  addKeyframeTrack(
    doc,
    buffer,
    'Walk',
    legL,
    'rotation',
    walkTimes,
    [
      ...eulerToQuat(0.6, 0, 0),
      ...eulerToQuat(0, 0, 0),
      ...eulerToQuat(-0.6, 0, 0),
      ...eulerToQuat(0, 0, 0),
      ...eulerToQuat(0.6, 0, 0),
    ]
  );
  addKeyframeTrack(
    doc,
    buffer,
    'Walk',
    legR,
    'rotation',
    walkTimes,
    [
      ...eulerToQuat(-0.6, 0, 0),
      ...eulerToQuat(0, 0, 0),
      ...eulerToQuat(0.6, 0, 0),
      ...eulerToQuat(0, 0, 0),
      ...eulerToQuat(-0.6, 0, 0),
    ]
  );
  addKeyframeTrack(
    doc,
    buffer,
    'Walk',
    armL,
    'rotation',
    walkTimes,
    [
      ...eulerToQuat(-0.5, 0, 0),
      ...eulerToQuat(0, 0, 0),
      ...eulerToQuat(0.5, 0, 0),
      ...eulerToQuat(0, 0, 0),
      ...eulerToQuat(-0.5, 0, 0),
    ]
  );
  addKeyframeTrack(
    doc,
    buffer,
    'Walk',
    armR,
    'rotation',
    walkTimes,
    [
      ...eulerToQuat(0.5, 0, 0),
      ...eulerToQuat(0, 0, 0),
      ...eulerToQuat(-0.5, 0, 0),
      ...eulerToQuat(0, 0, 0),
      ...eulerToQuat(0.5, 0, 0),
    ]
  );

  // 3. Jump clip (arms raised, hip arc)
  const jumpTimes = [0, 0.35, 0.7];
  addKeyframeTrack(
    doc,
    buffer,
    'Jump',
    hips,
    'translation',
    jumpTimes,
    [
      hipsPos[0], hipsPos[1] - 0.05, hipsPos[2],
      hipsPos[0], hipsPos[1] + 0.34, hipsPos[2],
      hipsPos[0], hipsPos[1], hipsPos[2],
    ]
  );
  addKeyframeTrack(
    doc,
    buffer,
    'Jump',
    armL,
    'rotation',
    jumpTimes,
    [...eulerToQuat(0, 0, 0.2), ...eulerToQuat(-2.2, 0, 0.4), ...eulerToQuat(0, 0, 0)]
  );
  addKeyframeTrack(
    doc,
    buffer,
    'Jump',
    armR,
    'rotation',
    jumpTimes,
    [...eulerToQuat(0, 0, -0.2), ...eulerToQuat(-2.2, 0, -0.4), ...eulerToQuat(0, 0, 0)]
  );

  // 4. Quirky clip (playful torso twist + wave + spin)
  const quirkyTimes = [0, 0.25, 0.5, 0.75, 1.0];
  addKeyframeTrack(
    doc,
    buffer,
    'Quirky',
    hips,
    'rotation',
    quirkyTimes,
    [
      ...eulerToQuat(0, 0, 0),
      ...eulerToQuat(0, Math.PI * 0.5, 0.16),
      ...eulerToQuat(0, Math.PI, -0.16),
      ...eulerToQuat(0, Math.PI * 1.5, 0.16),
      ...eulerToQuat(0, Math.PI * 2, 0),
    ]
  );
  addKeyframeTrack(
    doc,
    buffer,
    'Quirky',
    armL,
    'rotation',
    quirkyTimes,
    [
      ...eulerToQuat(0, 0, 0.3),
      ...eulerToQuat(0, 0, 2.3),
      ...eulerToQuat(0, 0, 1.4),
      ...eulerToQuat(0, 0, 2.3),
      ...eulerToQuat(0, 0, 0.3),
    ]
  );
  addKeyframeTrack(
    doc,
    buffer,
    'Quirky',
    armR,
    'rotation',
    quirkyTimes,
    [
      ...eulerToQuat(0, 0, -0.3),
      ...eulerToQuat(0, 0, -2.3),
      ...eulerToQuat(0, 0, -1.4),
      ...eulerToQuat(0, 0, -2.3),
      ...eulerToQuat(0, 0, -0.3),
    ]
  );

  const io = new WebIO().registerExtensions(ALL_EXTENSIONS);
  const glbBytes = await io.writeBinary(doc);

  return {
    glbBytes,
    triangleCount: indices.length / 3,
    animations: ['Idle', 'Walk', 'Jump', 'Quirky'],
  };
}
