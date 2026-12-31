import { Document, WebIO, type Accessor, type Buffer, type Node } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import {
  ALL_ANIMATION_NAMES,
  type AnimationName,
  type CharacterArchetype,
  type CharacterProportionSliders,
  type DetectedPartSummary,
  type EngineSculptOptions,
  type ModelAuditReport,
  type RigDensity,
  type SculptStyle,
  type TemplateKind,
  type ViewImageData,
  type ViewSlot,
} from '../../types/model';
import { buildContourSculptedGeometry } from './contourMeshBuilder';
import {
  buildPartSegmentedMiniatureMesh,
  segmentCharacterViews,
} from './partSegmenter';
import {
  buildViewAtlasRgba,
  encodeRgbaForBrowser,
  encodeRgbaToPng,
  extractDominantColor,
} from './imageUtils';
import {
  bakeOutlineInkRgba,
  buildAmbientOcclusionMapRgba,
  buildEmissiveGlowMapRgba,
  buildMetallicRoughnessMapRgba,
  buildSobelNormalMapRgba,
  defringeAlphaBordersRgba,
  detectPixelArtStyle,
  extractPaletteClusters,
  normalizeWhiteBalanceRgba,
  recolorViewsMap,
  removeEnclosedWhiteGapsRgba,
  sharpenViewRgba,
} from './sheetEnhancements';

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
  hasTopAntenna: boolean;
  antennaPointUV: [number, number];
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

export interface RigBuildOptions {
  name?: string;
  template?: TemplateKind;
  sculptStyle?: SculptStyle; // 'contour' (default synced match) | 'toy' (stylized capsule makeover)
  archetype?: CharacterArchetype;
  rigDensity?: RigDensity;
  quadSize?: number;
  enablePbrMaps?: boolean;
  hueShiftDeg?: number;
  saturationScale?: number;
  proportions?: Partial<CharacterProportionSliders>;
  clips?: AnimationName[];
  sculptOptions?: EngineSculptOptions;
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
 * Measures normalized head, torso, arm, leg, and protruding antenna/ear regions directly from an uploaded view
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
      hasTopAntenna: false,
      antennaPointUV: [0.5, 0.08],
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

  // #13 Detect thin top protrusion (antenna, stem, ears) vs skull dome
  const crownProbeY = fgMinY + Math.floor(fgH * 0.06);
  const skullProbeY = fgMinY + Math.floor(fgH * 0.22);
  const crownSpan = rowMaxX[crownProbeY] >= rowMinX[crownProbeY]
    ? rowMaxX[crownProbeY] - rowMinX[crownProbeY] + 1
    : 0;
  const skullSpan = rowMaxX[skullProbeY] >= rowMinX[skullProbeY]
    ? rowMaxX[skullProbeY] - rowMinX[skullProbeY] + 1
    : fgW;
  const hasTopAntenna = crownSpan > 0 && skullSpan > 0 && crownSpan < skullSpan * 0.34;
  const effectiveHeadTop = hasTopAntenna ? fgMinY + Math.floor(fgH * 0.07) : fgMinY;
  const antennaPointUV: [number, number] = [
    rowMaxX[crownProbeY] >= rowMinX[crownProbeY]
      ? (rowMinX[crownProbeY] + rowMaxX[crownProbeY]) / (2 * width)
      : 0.5,
    (fgMinY + crownProbeY) / (2 * height),
  ];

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

  const torsoFull = bandBounds(neckRow, waistRow);
  const torsoInnerPad = (torsoFull.u1 - torsoFull.u0) * 0.14;
  const torsoRect: RegionUVRect = {
    u0: torsoFull.u0 + torsoInnerPad,
    u1: torsoFull.u1 - torsoInnerPad,
    v0: torsoFull.v0,
    v1: torsoFull.v1,
  };

  const headRect = bandBounds(effectiveHeadTop, neckRow);
  const legLRect = bandBounds(waistRow, fgMaxY, 0, centerX);
  const legRRect = bandBounds(waistRow, fgMaxY, centerX, width - 1);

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
    fgMinY: effectiveHeadTop / height,
    fgMaxY: (fgMaxY + 1) / height,
    neckY: neckRow / height,
    waistY: waistRow / height,
    headRect,
    torsoRect,
    legLRect,
    legRRect,
    armPointUV: [armU, armV],
    hasTopAntenna,
    antennaPointUV,
  };
}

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
  const segU = 4;
  const segV = 7;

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
      const vNorm = iv / segV;
      const vAngle = -Math.PI * 0.5 + vNorm * Math.PI;
      const cosV = Math.cos(vAngle);
      const sinV = Math.sin(vAngle);

      for (let iu = 0; iu <= segU; iu++) {
        const uNorm = iu / segU;
        const uAngle = q.angleStart + uNorm * (q.angleEnd - q.angleStart);

        const nx0 = cosV * Math.sin(uAngle);
        const ny0 = sinV;
        const nz0 = cosV * Math.cos(uAngle);

        const px = cx + rx * signedPow(nx0, power);
        const py = cy + ry * signedPow(ny0, power);
        const pz = cz + rz * signedPow(nz0, power);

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
        if (iv > 0) indices.push(i00, i10, i11);
        if (iv < segV - 1) indices.push(i00, i11, i01);
      }
    }
  }
}

interface RigStructure {
  parts: SculptPart[];
  jointNames: string[];
  jointParents: number[]; // -1 for root
  jointPositions: Array<[number, number, number]>;
  rigDensity: RigDensity;
  archetype: CharacterArchetype;
}

function buildSilhouetteSyncedRig(
  views: Partial<Record<ViewSlot, ViewImageData>>,
  options: {
    template: TemplateKind;
    archetype: CharacterArchetype;
    rigDensity: RigDensity;
    proportions: CharacterProportionSliders;
  }
): RigStructure {
  const { template, archetype, rigDensity, proportions } = options;
  const frontView = views.front ?? views.back ?? views.left ?? views.right;
  const backView = views.back ?? frontView;
  const leftView = views.left ?? views.right ?? frontView;
  const rightView = views.right ?? views.left ?? frontView;

  const frontA = measureViewAnatomy(frontView);
  const backA = measureViewAnatomy(backView);
  const leftA = measureViewAnatomy(leftView);
  const rightA = measureViewAnatomy(rightView);

  // #20 If 3/4 view exists, calibrate diagonal thickness blend slightly fuller
  const qtrView = views.threeQuarter;
  const qtrA = qtrView ? measureViewAnatomy(qtrView) : null;
  const depthBoost = qtrA ? 0.94 + Math.min(0.14, (qtrA.headRect.u1 - qtrA.headRect.u0) * 0.15) : 1.0;

  const totalH = 1.6;
  const fgSpanH = Math.max(0.2, frontA.fgMaxY - frontA.fgMinY);
  const headFrac = Math.max(0.14, Math.min(0.52, (frontA.neckY - frontA.fgMinY) / fgSpanH));
  const torsoFrac = Math.max(0.2, Math.min(0.5, (frontA.waistY - frontA.neckY) / fgSpanH));
  const legFrac = Math.max(0.14, 1 - headFrac - torsoFrac);

  const legH = totalH * legFrac * proportions.limbLength;
  const torsoH = totalH * torsoFrac;
  const headH = totalH * headFrac * proportions.headScale;

  const headImgW = Math.max(0.08, frontA.headRect.u1 - frontA.headRect.u0);
  const headImgH = Math.max(0.08, frontA.headRect.v1 - frontA.headRect.v0);
  const headAspect = headImgW / headImgH;
  const sideHeadW = Math.max(0.08, leftA.headRect.u1 - leftA.headRect.u0);
  const sideHeadH = Math.max(0.08, leftA.headRect.v1 - leftA.headRect.v0);
  const headDepthAspect = sideHeadW / sideHeadH;

  const torsoImgW = Math.max(0.08, frontA.torsoRect.u1 - frontA.torsoRect.u0);
  const torsoImgH = Math.max(0.08, frontA.torsoRect.v1 - frontA.torsoRect.v0);
  const torsoAspect = torsoImgW / torsoImgH;
  const sideTorsoW = Math.max(0.08, leftA.torsoRect.u1 - leftA.torsoRect.u0);
  const sideTorsoH = Math.max(0.08, leftA.torsoRect.v1 - leftA.torsoRect.v0);
  const torsoDepthAspect = sideTorsoW / sideTorsoH;

  const headRy = headH * 0.52;
  const headRx = Math.max(0.09, Math.min(0.42, headRy * headAspect * 0.9 * proportions.headScale));
  const headRz = Math.max(0.09, Math.min(0.4, headRy * headDepthAspect * 0.85 * depthBoost * proportions.headScale));

  const torsoRy = torsoH * 0.52;
  const torsoRx = Math.max(0.09, Math.min(0.38, torsoRy * torsoAspect * 0.9 * proportions.torsoWidth));
  const torsoRz = Math.max(0.08, Math.min(0.34, torsoRy * torsoDepthAspect * 0.82 * depthBoost * proportions.torsoWidth));

  const legRy = legH * 0.52;
  const legRx = Math.max(0.045, Math.min(0.14, torsoRx * 0.4));
  const legRz = Math.max(0.055, Math.min(0.16, torsoRz * 0.48));

  const armRy = torsoRy * 0.86 * proportions.limbLength;
  const armRx = Math.max(0.04, Math.min(0.1, torsoRx * 0.32));
  const armRz = armRx;

  const legCenterY = legRy;
  const torsoCenterY = legH + torsoRy * 0.92;
  const headCenterY = legH + torsoH * 0.92 + headRy * 0.95;

  const hipX = Math.max(legRx * 1.15, torsoRx * 0.46);
  const shoulderX = torsoRx + armRx * 0.72;
  const shoulderY = torsoCenterY + torsoRy * 0.48;
  const armCenterY = torsoCenterY + torsoRy * 0.04;

  const bodyPower = template === 'blocky' ? 0.56 : 0.78;
  const limbPower = template === 'blocky' ? 0.72 : 0.88;

  const makePointRect = (
    q: 'front' | 'back' | 'left' | 'right',
    uv: [number, number],
    padU = 0.015,
    padV = 0.08
  ): RegionUVRect =>
    toAtlasRect(q, {
      u0: Math.max(0.02, uv[0] - padU),
      u1: Math.min(0.98, uv[0] + padU),
      v0: Math.max(0.02, uv[1] - padV),
      v1: Math.min(0.98, uv[1] + padV),
    });

  const armQuads = {
    front: makePointRect('front', frontA.armPointUV),
    back: makePointRect('back', backA.armPointUV),
    left: makePointRect('left', leftA.armPointUV),
    right: makePointRect('right', rightA.armPointUV),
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

  const torsoQuads = {
    front: toAtlasRect('front', frontA.torsoRect),
    back: toAtlasRect('back', backA.torsoRect),
    left: toAtlasRect('left', leftA.torsoRect),
    right: toAtlasRect('right', rightA.torsoRect),
  };

  const headQuads = {
    front: toAtlasRect('front', frontA.headRect),
    back: toAtlasRect('back', backA.headRect),
    left: toAtlasRect('left', leftA.headRect),
    right: toAtlasRect('right', rightA.headRect),
  };

  const antennaQuads = {
    front: makePointRect('front', frontA.antennaPointUV, 0.02, 0.02),
    back: makePointRect('back', backA.antennaPointUV, 0.02, 0.02),
    left: makePointRect('left', leftA.antennaPointUV, 0.02, 0.02),
    right: makePointRect('right', rightA.antennaPointUV, 0.02, 0.02),
  };

  // #21 Drone archetype (hovering core + thrusters)
  if (archetype === 'drone') {
    const hoverY = 0.72;
    const jointNames = ['Hips', 'Torso', 'Head', 'ArmL', 'ArmR', 'LegL', 'LegR'];
    const jointParents = [-1, 0, 1, 1, 1, 0, 0];
    const jointPositions: Array<[number, number, number]> = [
      [0, hoverY, 0],
      [0, hoverY + 0.22, 0],
      [0, hoverY + 0.36, 0],
      [-torsoRx * 1.35, hoverY + 0.26, 0],
      [torsoRx * 1.35, hoverY + 0.26, 0],
      [-torsoRx * 0.65, hoverY - 0.16, 0],
      [torsoRx * 0.65, hoverY - 0.16, 0],
    ];
    const parts: SculptPart[] = [
      { rx: torsoRx * 1.15, ry: torsoRy * 0.9, rz: torsoRz * 1.1, cx: 0, cy: hoverY + 0.22, cz: 0, power: 0.85, jointIndex: 1, quads: torsoQuads },
      { rx: headRx * 0.95, ry: headRy * 0.9, rz: headRz * 0.95, cx: 0, cy: hoverY + 0.56, cz: 0.06, power: 0.82, jointIndex: 2, quads: headQuads },
      { rx: armRx * 1.5, ry: armRy * 0.38, rz: torsoRz * 0.7, cx: -torsoRx * 1.4, cy: hoverY + 0.26, cz: 0, power: 0.7, jointIndex: 3, quads: armQuads, solidPoint: true },
      { rx: armRx * 1.5, ry: armRy * 0.38, rz: torsoRz * 0.7, cx: torsoRx * 1.4, cy: hoverY + 0.26, cz: 0, power: 0.7, jointIndex: 4, quads: armQuads, solidPoint: true },
      { rx: legRx * 0.85, ry: legRy * 0.45, rz: legRz * 0.9, cx: -torsoRx * 0.65, cy: hoverY - 0.14, cz: 0, power: 0.8, jointIndex: 5, quads: legLQuads },
      { rx: legRx * 0.85, ry: legRy * 0.45, rz: legRz * 0.9, cx: torsoRx * 0.65, cy: hoverY - 0.14, cz: 0, power: 0.8, jointIndex: 6, quads: legRQuads },
      { rx: 0.032, ry: 0.14, rz: 0.032, cx: 0, cy: hoverY + 0.56 + headRy * 0.95, cz: 0, power: 0.9, jointIndex: 2, quads: antennaQuads, solidPoint: true },
    ];
    return { parts, jointNames, jointParents, jointPositions, rigDensity: '7-bone', archetype };
  }

  // #21 Pet / Quadruped archetype
  if (archetype === 'pet') {
    const pawH = Math.max(0.28, legH * 0.85);
    const bodyY = pawH + torsoRy * 0.72;
    const jointNames = ['Hips', 'Torso', 'Head', 'ArmL', 'ArmR', 'LegL', 'LegR'];
    const jointParents = [-1, 0, 1, 1, 1, 0, 0];
    const jointPositions: Array<[number, number, number]> = [
      [0, pawH, -0.22],
      [0, bodyY, 0.04],
      [0, bodyY + torsoRy * 0.6, 0.36],
      [-hipX, pawH, 0.24], // Front left paw
      [hipX, pawH, 0.24],  // Front right paw
      [-hipX, pawH, -0.24], // Rear left paw
      [hipX, pawH, -0.24],  // Rear right paw
    ];
    const parts: SculptPart[] = [
      { rx: torsoRx * 0.95, ry: torsoRy * 0.78, rz: torsoRz * 1.65, cx: 0, cy: bodyY, cz: 0, power: 0.82, jointIndex: 1, quads: torsoQuads },
      { rx: headRx * 0.85, ry: headRy * 0.82, rz: headRz * 0.9, cx: 0, cy: bodyY + torsoRy * 0.75, cz: 0.42, power: 0.84, jointIndex: 2, quads: headQuads },
      { rx: legRx * 0.85, ry: pawH * 0.52, rz: legRx * 0.85, cx: -hipX, cy: pawH * 0.5, cz: 0.24, power: 0.88, jointIndex: 3, quads: legLQuads },
      { rx: legRx * 0.85, ry: pawH * 0.52, rz: legRx * 0.85, cx: hipX, cy: pawH * 0.5, cz: 0.24, power: 0.88, jointIndex: 4, quads: legRQuads },
      { rx: legRx * 0.85, ry: pawH * 0.52, rz: legRx * 0.85, cx: -hipX, cy: pawH * 0.5, cz: -0.24, power: 0.88, jointIndex: 5, quads: legLQuads },
      { rx: legRx * 0.85, ry: pawH * 0.52, rz: legRx * 0.85, cx: hipX, cy: pawH * 0.5, cz: -0.24, power: 0.88, jointIndex: 6, quads: legRQuads },
      // Tail on torso
      { rx: 0.055, ry: 0.06, rz: 0.18, cx: 0, cy: bodyY + 0.08, cz: -torsoRz * 1.85, power: 0.88, jointIndex: 1, quads: antennaQuads, solidPoint: true },
    ];
    return { parts, jointNames, jointParents, jointPositions, rigDensity: '7-bone', archetype };
  }

  // Humanoid 11-bone full rig (#15) vs 7-bone compact rig
  if (rigDensity === '11-bone') {
    const elbowY = armCenterY;
    const kneeY = legH * 0.5;
    // Joint indices:
    // 0:Hips, 1:Torso, 2:Head,
    // 3:UpperArmL, 4:ForearmL, 5:UpperArmR, 6:ForearmR,
    // 7:ThighL, 8:ShinL, 9:ThighR, 10:ShinR
    const jointNames = [
      'Hips',
      'Torso',
      'Head',
      'ArmL',
      'ForearmL',
      'ArmR',
      'ForearmR',
      'LegL',
      'ShinL',
      'LegR',
      'ShinR',
    ];
    const jointParents = [-1, 0, 1, 1, 3, 1, 5, 0, 7, 0, 9];
    const jointPositions: Array<[number, number, number]> = [
      [0, legH * 1.02, 0],            // 0 Hips
      [0, torsoCenterY, 0],           // 1 Torso
      [0, legH + torsoH * 0.92, 0],   // 2 Head
      [-shoulderX, shoulderY, 0],     // 3 UpperArmL
      [-shoulderX, elbowY, 0],        // 4 ForearmL
      [shoulderX, shoulderY, 0],      // 5 UpperArmR
      [shoulderX, elbowY, 0],         // 6 ForearmR
      [-hipX, legH, 0],               // 7 ThighL
      [-hipX, kneeY, 0],              // 8 ShinL
      [hipX, legH, 0],                // 9 ThighR
      [hipX, kneeY, 0],               // 10 ShinR
    ];

    const parts: SculptPart[] = [
      { rx: torsoRx, ry: torsoRy, rz: torsoRz, cx: 0, cy: torsoCenterY, cz: 0, power: bodyPower, jointIndex: 1, quads: torsoQuads },
      { rx: headRx, ry: headRy, rz: headRz, cx: 0, cy: headCenterY, cz: 0, power: bodyPower, jointIndex: 2, quads: headQuads },
      // Upper + Forearms + #16 Rounded Hand Caps
      { rx: armRx, ry: armRy * 0.56, rz: armRz, cx: -shoulderX, cy: shoulderY - armRy * 0.45, cz: 0, power: limbPower, jointIndex: 3, quads: armQuads, solidPoint: true },
      { rx: armRx * 0.95, ry: armRy * 0.54, rz: armRz * 0.95, cx: -shoulderX, cy: elbowY - armRy * 0.48, cz: 0, power: limbPower, jointIndex: 4, quads: armQuads, solidPoint: true },
      { rx: armRx * 1.08, ry: armRx * 1.08, rz: armRx * 1.08, cx: -shoulderX, cy: elbowY - armRy * 0.96, cz: 0.02, power: 0.92, jointIndex: 4, quads: armQuads, solidPoint: true },
      { rx: armRx, ry: armRy * 0.56, rz: armRz, cx: shoulderX, cy: shoulderY - armRy * 0.45, cz: 0, power: limbPower, jointIndex: 5, quads: armQuads, solidPoint: true },
      { rx: armRx * 0.95, ry: armRy * 0.54, rz: armRz * 0.95, cx: shoulderX, cy: elbowY - armRy * 0.48, cz: 0, power: limbPower, jointIndex: 6, quads: armQuads, solidPoint: true },
      { rx: armRx * 1.08, ry: armRx * 1.08, rz: armRx * 1.08, cx: shoulderX, cy: elbowY - armRy * 0.96, cz: 0.02, power: 0.92, jointIndex: 6, quads: armQuads, solidPoint: true },
      // Thighs + Shins + #16 Boot Toe Caps
      { rx: legRx, ry: legRy * 0.56, rz: legRz, cx: -hipX, cy: legH * 0.74, cz: 0, power: limbPower, jointIndex: 7, quads: legLQuads },
      { rx: legRx * 0.96, ry: legRy * 0.54, rz: legRz * 0.96, cx: -hipX, cy: legH * 0.27, cz: 0, power: limbPower, jointIndex: 8, quads: legLQuads },
      { rx: legRx * 1.06, ry: legRy * 0.24, rz: legRz * 1.38, cx: -hipX, cy: legRy * 0.22, cz: legRz * 0.34, power: 0.75, jointIndex: 8, quads: legLQuads },
      { rx: legRx, ry: legRy * 0.56, rz: legRz, cx: hipX, cy: legH * 0.74, cz: 0, power: limbPower, jointIndex: 9, quads: legRQuads },
      { rx: legRx * 0.96, ry: legRy * 0.54, rz: legRz * 0.96, cx: hipX, cy: legH * 0.27, cz: 0, power: limbPower, jointIndex: 10, quads: legRQuads },
      { rx: legRx * 1.06, ry: legRy * 0.24, rz: legRz * 1.38, cx: hipX, cy: legRy * 0.22, cz: legRz * 0.34, power: 0.75, jointIndex: 10, quads: legRQuads },
    ];

    if (frontA.hasTopAntenna || template === 'bot') {
      // #13 Sculpted antenna stem + bulb tip attached to head bone
      parts.push(
        { rx: 0.022, ry: 0.085, rz: 0.022, cx: 0, cy: headCenterY + headRy + 0.06, cz: 0, power: 0.9, jointIndex: 2, quads: antennaQuads, solidPoint: true },
        { rx: 0.044, ry: 0.044, rz: 0.044, cx: 0, cy: headCenterY + headRy + 0.14, cz: 0, power: 0.96, jointIndex: 2, quads: antennaQuads, solidPoint: true }
      );
    }

    return { parts, jointNames, jointParents, jointPositions, rigDensity: '11-bone', archetype: 'humanoid' };
  }

  // Standard 7-bone sculpted rig + #16 hand/boot caps + #13 top antenna
  const jointNames = ['Hips', 'Torso', 'Head', 'ArmL', 'ArmR', 'LegL', 'LegR'];
  const jointParents = [-1, 0, 1, 1, 1, 0, 0];
  const jointPositions: Array<[number, number, number]> = [
    [0, legH * 1.02, 0],
    [0, torsoCenterY, 0],
    [0, legH + torsoH * 0.92, 0],
    [-shoulderX, shoulderY, 0],
    [shoulderX, shoulderY, 0],
    [-hipX, legH, 0],
    [hipX, legH, 0],
  ];

  const parts: SculptPart[] = [
    { rx: torsoRx, ry: torsoRy, rz: torsoRz, cx: 0, cy: torsoCenterY, cz: 0, power: bodyPower, jointIndex: 1, quads: torsoQuads },
    { rx: headRx, ry: headRy, rz: headRz, cx: 0, cy: headCenterY, cz: 0, power: bodyPower, jointIndex: 2, quads: headQuads },
    { rx: armRx, ry: armRy, rz: armRz, cx: -shoulderX, cy: armCenterY, cz: 0, power: limbPower, jointIndex: 3, quads: armQuads, solidPoint: true },
    { rx: armRx * 1.08, ry: armRx * 1.08, rz: armRx * 1.08, cx: -shoulderX, cy: armCenterY - armRy * 0.95, cz: 0.02, power: 0.94, jointIndex: 3, quads: armQuads, solidPoint: true },
    { rx: armRx, ry: armRy, rz: armRz, cx: shoulderX, cy: armCenterY, cz: 0, power: limbPower, jointIndex: 4, quads: armQuads, solidPoint: true },
    { rx: armRx * 1.08, ry: armRx * 1.08, rz: armRx * 1.08, cx: shoulderX, cy: armCenterY - armRy * 0.95, cz: 0.02, power: 0.94, jointIndex: 4, quads: armQuads, solidPoint: true },
    { rx: legRx, ry: legRy, rz: legRz, cx: -hipX, cy: legCenterY, cz: 0, power: limbPower, jointIndex: 5, quads: legLQuads },
    { rx: legRx * 1.08, ry: legRy * 0.25, rz: legRz * 1.35, cx: -hipX, cy: legRy * 0.22, cz: legRz * 0.34, power: 0.76, jointIndex: 5, quads: legLQuads },
    { rx: legRx, ry: legRy, rz: legRz, cx: hipX, cy: legCenterY, cz: 0, power: limbPower, jointIndex: 6, quads: legRQuads },
    { rx: legRx * 1.08, ry: legRy * 0.25, rz: legRz * 1.35, cx: hipX, cy: legRy * 0.22, cz: legRz * 0.34, power: 0.76, jointIndex: 6, quads: legRQuads },
  ];

  if (frontA.hasTopAntenna || template === 'bot') {
    parts.push(
      { rx: 0.022, ry: 0.085, rz: 0.022, cx: 0, cy: headCenterY + headRy + 0.06, cz: 0, power: 0.9, jointIndex: 2, quads: antennaQuads, solidPoint: true },
      { rx: 0.044, ry: 0.044, rz: 0.044, cx: 0, cy: headCenterY + headRy + 0.14, cz: 0, power: 0.96, jointIndex: 2, quads: antennaQuads, solidPoint: true }
    );
  }

  return { parts, jointNames, jointParents, jointPositions, rigDensity: '7-bone', archetype: 'humanoid' };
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
 * #29 Pose Mirror Helper:
 * Flips Y and Z quaternion signs cleanly so users can mirror symmetric keyframe poses.
 */
export function mirrorQuatPose(q: [number, number, number, number]): [number, number, number, number] {
  return [q[0], -q[1], -q[2], q[3]];
}

function smoothSkinWeightsAlongNeighbors(
  vCount: number,
  indices: number[],
  joints: number[],
  weights: number[],
  iterations = 1
) {
  if (iterations <= 0 || vCount === 0) return;
  const neighbors: Array<Set<number>> = Array.from({ length: vCount }, () => new Set<number>());
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    neighbors[a].add(b).add(c);
    neighbors[b].add(a).add(c);
    neighbors[c].add(a).add(b);
  }

  for (let pass = 0; pass < iterations; pass++) {
    const nextWeights = new Float32Array(weights);
    for (let v = 0; v < vCount; v++) {
      const nb = neighbors[v];
      if (nb.size === 0) continue;
      const primaryJoint = joints[v * 4];
      const secondaryJoint = joints[v * 4 + 1];
      let sumA = weights[v * 4] * 1.4;
      let sumB = weights[v * 4 + 1] * 1.4;
      let denom = 1.4;
      for (const n of nb) {
        if (joints[n * 4] === primaryJoint && joints[n * 4 + 1] === secondaryJoint) {
          sumA += weights[n * 4];
          sumB += weights[n * 4 + 1];
          denom += 1;
        }
      }
      const nSum = Math.max(1e-5, sumA + sumB);
      nextWeights[v * 4] = sumA / nSum;
      nextWeights[v * 4 + 1] = sumB / nSum;
    }
    for (let i = 0; i < weights.length; i++) weights[i] = nextWeights[i];
  }
}

function buildContourAutoRig(
  views: Partial<Record<ViewSlot, ViewImageData>>,
  options: {
    archetype: CharacterArchetype;
    rigDensity: RigDensity;
    proportions: CharacterProportionSliders;
    sculptOptions?: EngineSculptOptions;
  }
): {
  positions: number[];
  normals: number[];
  uvs: number[];
  joints: number[];
  weights: number[];
  indices: number[];
  jointNames: string[];
  jointParents: number[];
  jointPositions: Array<[number, number, number]>;
  bounds: [number, number, number];
  watertightScore: number;
  neckY: number;
  detectedParts: DetectedPartSummary[];
} {
  const { archetype, rigDensity, proportions, sculptOptions } = options;
  const useModularParts = sculptOptions?.partSegmentation !== false;
  const limbLength = proportions.limbLength ?? 1.0;

  // Run semantic 2D body-part + extra-accessory segmentation
  const seg = segmentCharacterViews(views, {
    archetype,
    rigDensity,
    proportions,
    holeFill: sculptOptions?.holeFill ?? true,
    sculptOptions,
  });

  if (useModularParts && seg.regions.length > 0) {
    const worldW = seg.worldW;
    const worldH = seg.worldH;
    const worldD = seg.worldD;
    const neckY = seg.neckY;
    const waistY = seg.waistY * limbLength;
    const armX = seg.armCenterX;
    const hipX = seg.hipCenterX;
    const torsoMidY = (waistY + neckY) * 0.5;

    const armReg = seg.regions.find((r) => r.kind === 'armL' || r.kind === 'armR');
    const armTopY = armReg ? (1 - armReg.minGy / seg.gh) * worldH : waistY + (neckY - waistY) * 0.84;
    const armRawBotY = armReg ? (1 - (armReg.maxGy + 1) / seg.gh) * worldH : torsoMidY - 0.12;
    const armBotY = armTopY - (armTopY - armRawBotY) * limbLength;
    const shoulderY = armTopY - (armTopY - armBotY) * 0.14;
    const elbowY = (armTopY + armBotY) * 0.5;
    const kneeY = waistY * 0.5;
    const ankleY = waistY * 0.14;
    const headPivotY = Math.max(waistY + 0.08, neckY - worldH * 0.015);

    let jointNames: string[];
    let jointParents: number[];
    let jointPositions: Array<[number, number, number]>;

    if (archetype === 'pet') {
      jointNames = ['Hips', 'Torso', 'Head', 'ArmL', 'ArmR', 'LegL', 'LegR'];
      jointParents = [-1, 0, 1, 1, 1, 0, 0];
      jointPositions = [
        [0, waistY, -0.14],
        [0, torsoMidY, 0],
        [0, headPivotY, 0.12],
        [-hipX, waistY, 0.18],
        [hipX, waistY, 0.18],
        [-hipX, waistY, -0.18],
        [hipX, waistY, -0.18],
      ];
    } else if (archetype === 'drone') {
      jointNames = ['Hips', 'Torso', 'Head', 'ArmL', 'ArmR', 'LegL', 'LegR'];
      jointParents = [-1, 0, 1, 1, 1, 0, 0];
      jointPositions = [
        [0, worldH * 0.42, 0],
        [0, torsoMidY, 0],
        [0, headPivotY, 0],
        [-armX, shoulderY, 0],
        [armX, shoulderY, 0],
        [-hipX, waistY * 0.65, 0],
        [hipX, waistY * 0.65, 0],
      ];
    } else if (rigDensity === '13-bone') {
      jointNames = [
        'Hips',
        'Torso',
        'Head',
        'ArmL',
        'ForearmL',
        'ArmR',
        'ForearmR',
        'LegL',
        'ShinL',
        'FootL',
        'LegR',
        'ShinR',
        'FootR',
      ];
      jointParents = [-1, 0, 1, 1, 3, 1, 5, 0, 7, 8, 0, 10, 11];
      jointPositions = [
        [0, waistY, 0],
        [0, torsoMidY, 0],
        [0, headPivotY, 0],
        [-armX, shoulderY, 0],
        [-armX, elbowY, 0],
        [armX, shoulderY, 0],
        [armX, elbowY, 0],
        [-hipX, waistY, 0],
        [-hipX, kneeY, 0],
        [-hipX, ankleY, 0.04],
        [hipX, waistY, 0],
        [hipX, kneeY, 0],
        [hipX, ankleY, 0.04],
      ];
    } else if (rigDensity === '11-bone') {
      jointNames = [
        'Hips',
        'Torso',
        'Head',
        'ArmL',
        'ForearmL',
        'ArmR',
        'ForearmR',
        'LegL',
        'ShinL',
        'LegR',
        'ShinR',
      ];
      jointParents = [-1, 0, 1, 1, 3, 1, 5, 0, 7, 0, 9];
      jointPositions = [
        [0, waistY, 0],
        [0, torsoMidY, 0],
        [0, headPivotY, 0],
        [-armX, shoulderY, 0],
        [-armX, elbowY, 0],
        [armX, shoulderY, 0],
        [armX, elbowY, 0],
        [-hipX, waistY, 0],
        [-hipX, kneeY, 0],
        [hipX, waistY, 0],
        [hipX, kneeY, 0],
      ];
    } else {
      jointNames = ['Hips', 'Torso', 'Head', 'ArmL', 'ArmR', 'LegL', 'LegR'];
      jointParents = [-1, 0, 1, 1, 1, 0, 0];
      jointPositions = [
        [0, waistY, 0],
        [0, torsoMidY, 0],
        [0, headPivotY, 0],
        [-armX, shoulderY, 0],
        [armX, shoulderY, 0],
        [-hipX, waistY, 0],
        [hipX, waistY, 0],
      ];
    }

    const sculpted = buildPartSegmentedMiniatureMesh(views, seg, {
      jointNames,
      proportions,
      sculptOptions,
    });

    const vCount = sculpted.positions.length / 3;
    if (sculptOptions?.smoothSkinWeights !== false) {
      smoothSkinWeightsAlongNeighbors(vCount, sculpted.indices, sculpted.joints, sculpted.weights, 1);
    }

    return {
      positions: sculpted.positions,
      normals: sculpted.normals,
      uvs: sculpted.uvs,
      joints: sculpted.joints,
      weights: sculpted.weights,
      indices: sculpted.indices,
      jointNames,
      jointParents,
      jointPositions,
      bounds: [Number(worldW.toFixed(2)), Number(worldH.toFixed(2)), Number(worldD.toFixed(2))],
      watertightScore: sculpted.watertightScore,
      neckY,
      detectedParts: seg.summaries,
    };
  }

  // Fallback unified voxel carve when partSegmentation is explicitly disabled
  const seedShift = sculptOptions?.variantSeed ? (sculptOptions.variantSeed % 5) - 2 : 0;
  const meshData = buildContourSculptedGeometry(views, {
    cols: (sculptOptions?.voxelResolution ?? 26) + seedShift,
    smoothIterations: 3,
    proportions,
    sculptOptions,
  });

  const {
    positions,
    normals,
    uvs,
    indices,
    worldW,
    worldH,
    worldD,
    neckY,
    waistY,
    torsoHalfW,
    watertightScore,
  } = meshData;
  const armX = Math.min(worldW * 0.42, torsoHalfW * 1.12);
  const hipX = Math.min(worldW * 0.28, torsoHalfW * 0.56);
  const torsoMidY = (waistY + neckY) * 0.5;
  const shoulderY = waistY + (neckY - waistY) * 0.78;
  const elbowY = torsoMidY;
  const kneeY = waistY * 0.5;
  const ankleY = waistY * 0.14;

  // #36 & #37 Mass-centroid X/Z refinement for torso and chin-cleared head pivot
  let headSumZ = 0;
  let headCnt = 0;
  let torsoSumZ = 0;
  let torsoCnt = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const py = positions[i + 1];
    const pz = positions[i + 2];
    if (py >= neckY) {
      headSumZ += pz;
      headCnt++;
    } else if (py >= waistY) {
      torsoSumZ += pz;
      torsoCnt++;
    }
  }
  const headZ = headCnt > 0 ? (headSumZ / headCnt) * 0.35 : 0;
  const torsoZ = torsoCnt > 0 ? (torsoSumZ / torsoCnt) * 0.35 : 0;
  const headPivotY = Math.max(waistY + 0.08, neckY - worldH * 0.015);

  let jointNames: string[];
  let jointParents: number[];
  let jointPositions: Array<[number, number, number]>;

  if (archetype === 'pet') {
    jointNames = ['Hips', 'Torso', 'Head', 'ArmL', 'ArmR', 'LegL', 'LegR'];
    jointParents = [-1, 0, 1, 1, 1, 0, 0];
    jointPositions = [
      [0, waistY, -0.14],
      [0, torsoMidY, torsoZ],
      [0, headPivotY, Math.max(0.12, headZ)],
      [-hipX, waistY, 0.18],
      [hipX, waistY, 0.18],
      [-hipX, waistY, -0.18],
      [hipX, waistY, -0.18],
    ];
  } else if (archetype === 'drone') {
    jointNames = ['Hips', 'Torso', 'Head', 'ArmL', 'ArmR', 'LegL', 'LegR'];
    jointParents = [-1, 0, 1, 1, 1, 0, 0];
    jointPositions = [
      [0, worldH * 0.42, 0],
      [0, torsoMidY, torsoZ],
      [0, headPivotY, headZ],
      [-armX, shoulderY, 0],
      [armX, shoulderY, 0],
      [-hipX, waistY * 0.65, 0],
      [hipX, waistY * 0.65, 0],
    ];
  } else if (rigDensity === '13-bone') {
    jointNames = [
      'Hips',
      'Torso',
      'Head',
      'ArmL',
      'ForearmL',
      'ArmR',
      'ForearmR',
      'LegL',
      'ShinL',
      'FootL',
      'LegR',
      'ShinR',
      'FootR',
    ];
    jointParents = [-1, 0, 1, 1, 3, 1, 5, 0, 7, 8, 0, 10, 11];
    jointPositions = [
      [0, waistY, 0],
      [0, torsoMidY, torsoZ],
      [0, headPivotY, headZ],
      [-armX, shoulderY, 0],
      [-armX, elbowY, 0],
      [armX, shoulderY, 0],
      [armX, elbowY, 0],
      [-hipX, waistY, 0],
      [-hipX, kneeY, 0],
      [-hipX, ankleY, 0.04],
      [hipX, waistY, 0],
      [hipX, kneeY, 0],
      [hipX, ankleY, 0.04],
    ];
  } else if (rigDensity === '11-bone') {
    jointNames = [
      'Hips',
      'Torso',
      'Head',
      'ArmL',
      'ForearmL',
      'ArmR',
      'ForearmR',
      'LegL',
      'ShinL',
      'LegR',
      'ShinR',
    ];
    jointParents = [-1, 0, 1, 1, 3, 1, 5, 0, 7, 0, 9];
    jointPositions = [
      [0, waistY, 0],
      [0, torsoMidY, torsoZ],
      [0, headPivotY, headZ],
      [-armX, shoulderY, 0],
      [-armX, elbowY, 0],
      [armX, shoulderY, 0],
      [armX, elbowY, 0],
      [-hipX, waistY, 0],
      [-hipX, kneeY, 0],
      [hipX, waistY, 0],
      [hipX, kneeY, 0],
    ];
  } else {
    jointNames = ['Hips', 'Torso', 'Head', 'ArmL', 'ArmR', 'LegL', 'LegR'];
    jointParents = [-1, 0, 1, 1, 1, 0, 0];
    jointPositions = [
      [0, waistY, 0],
      [0, torsoMidY, torsoZ],
      [0, headPivotY, headZ],
      [-armX, shoulderY, 0],
      [armX, shoulderY, 0],
      [-hipX, waistY, 0],
      [hipX, waistY, 0],
    ];
  }

  const vCount = positions.length / 3;
  const joints: number[] = new Array(vCount * 4).fill(0);
  const weights: number[] = new Array(vCount * 4).fill(0);

  const smoothstep = (edge0: number, edge1: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(0.0001, edge1 - edge0)));
    return t * t * (3 - 2 * t);
  };

  const hasLowerLimbJoints =
    (rigDensity === '11-bone' || rigDensity === '13-bone') && archetype === 'humanoid';

  for (let i = 0; i < vCount; i++) {
    const px = positions[i * 3];
    const py = positions[i * 3 + 1];
    const pz = positions[i * 3 + 2];

    let jA = 1;
    let jB = 1;
    let wB = 0;

    if (py >= neckY - 0.04) {
      jA = 1;
      jB = 2;
      wB = smoothstep(neckY - 0.04, neckY + 0.05, py);
    } else if (py <= waistY + 0.04) {
      if (archetype === 'pet') {
        const isFront = pz >= 0;
        const isLeft = px < 0;
        jA = 0;
        jB = isFront ? (isLeft ? 3 : 4) : (isLeft ? 5 : 6);
        wB = smoothstep(waistY + 0.04, waistY - 0.06, py);
      } else if (rigDensity === '13-bone' && archetype === 'humanoid') {
        const hipJoint = px < 0 ? 7 : 10;
        const shinJoint = px < 0 ? 8 : 11;
        const footJoint = px < 0 ? 9 : 12;
        if (py < ankleY + 0.03) {
          jA = shinJoint;
          jB = footJoint;
          wB = smoothstep(ankleY + 0.03, ankleY - 0.03, py);
        } else if (py < kneeY + 0.04) {
          jA = hipJoint;
          jB = shinJoint;
          wB = smoothstep(kneeY + 0.04, kneeY - 0.06, py);
        } else {
          jA = 0;
          jB = hipJoint;
          wB = smoothstep(waistY + 0.04, waistY - 0.06, py);
        }
      } else if (rigDensity === '11-bone' && archetype === 'humanoid') {
        const hipJoint = px < 0 ? 7 : 9;
        const shinJoint = px < 0 ? 8 : 10;
        if (py < kneeY + 0.04) {
          jA = hipJoint;
          jB = shinJoint;
          wB = smoothstep(kneeY + 0.04, kneeY - 0.06, py);
        } else {
          jA = 0;
          jB = hipJoint;
          wB = smoothstep(waistY + 0.04, waistY - 0.06, py);
        }
      } else {
        jA = 0;
        jB = px < 0 ? 5 : 6;
        wB = smoothstep(waistY + 0.04, waistY - 0.06, py);
      }
    } else if (Math.abs(px) >= torsoHalfW * 0.94 && archetype !== 'pet') {
      const wArm = smoothstep(torsoHalfW * 0.94, torsoHalfW * 1.18, Math.abs(px));
      if (hasLowerLimbJoints && py < elbowY + 0.03) {
        const upperArm = px < 0 ? 3 : 5;
        const forearm = px < 0 ? 4 : 6;
        jA = upperArm;
        jB = forearm;
        wB = Math.max(0.15, wArm * smoothstep(elbowY + 0.03, elbowY - 0.06, py));
      } else {
        jA = 1;
        jB = hasLowerLimbJoints ? (px < 0 ? 3 : 5) : px < 0 ? 3 : 4;
        wB = wArm;
      }
    } else {
      jA = 0;
      jB = 1;
      wB = smoothstep(waistY - 0.02, waistY + 0.14, py);
    }

    joints[i * 4] = jA;
    joints[i * 4 + 1] = jB;
    weights[i * 4] = 1 - wB;
    weights[i * 4 + 1] = wB;
  }

  // #34 Smooth Skin Weight Relaxation across mesh edge neighbors
  if (sculptOptions?.smoothSkinWeights !== false) {
    smoothSkinWeightsAlongNeighbors(vCount, indices, joints, weights, 2);
  }

  return {
    positions,
    normals,
    uvs,
    joints,
    weights,
    indices,
    jointNames,
    jointParents,
    jointPositions,
    bounds: [Number(worldW.toFixed(2)), Number(worldH.toFixed(2)), Number(worldD.toFixed(2))],
    watertightScore,
    neckY,
    detectedParts: seg.summaries,
  };
}

/**
 * Generates a silhouette-synced, sculpted, bone-rigged .glb character mapped cleanly
 * with Front/Back/Left/Right views, PBR ORM/Normal/Emissive textures, sockets, morph targets,
 * 14 procedural AnimationClips, extracted color swatches, and an integrity audit report.
 */
export async function generateRiggedTemplateGlb(
  rawViews: Partial<Record<ViewSlot, ViewImageData>>,
  options: RigBuildOptions = {}
): Promise<{
  glbBytes: Uint8Array;
  triangleCount: number;
  animations: string[];
  palette: string[];
  audit: ModelAuditReport;
  detectedParts: DetectedPartSummary[];
}> {
  const template = options.template ?? 'blocky';
  const sculptStyle: SculptStyle = options.sculptStyle ?? 'contour';
  const archetype = options.archetype ?? 'humanoid';
  const rigDensity = options.rigDensity ?? '7-bone';
  const so = options.sculptOptions ?? {};
  const proportions: CharacterProportionSliders = {
    headScale: options.proportions?.headScale ?? 1.0,
    torsoWidth: options.proportions?.torsoWidth ?? 1.0,
    limbLength: options.proportions?.limbLength ?? 1.0,
  };

  // Preprocess views (optional white-balance, enclosed gap removal, border defringe, sharpen, cel-ink, recolor)
  let views: Partial<Record<ViewSlot, ViewImageData>> = {};
  for (const [k, v] of Object.entries(rawViews) as Array<[ViewSlot, ViewImageData]>) {
    if (!v) continue;
    let rgba = v.rgba;
    if (so.autoWhiteBalance) rgba = normalizeWhiteBalanceRgba(rgba, v.width, v.height);
    if (so.removeEnclosedHoles) rgba = removeEnclosedWhiteGapsRgba(rgba, v.width, v.height);
    if (so.defringeBorders) rgba = defringeAlphaBordersRgba(rgba, v.width, v.height);
    if (so.sharpenAmount && so.sharpenAmount > 0.05) rgba = sharpenViewRgba(rgba, v.width, v.height, so.sharpenAmount);
    if (so.bakeOutlineInk) rgba = bakeOutlineInkRgba(rgba, v.width, v.height);
    views[k] = { ...v, rgba };
  }

  if (options.hueShiftDeg || (options.saturationScale && options.saturationScale !== 1)) {
    views = recolorViewsMap(views, options.hueShiftDeg ?? 0, options.saturationScale ?? 1);
  }

  const leadView = views.front ?? views.back ?? views.left ?? views.right;
  const palette = leadView ? extractPaletteClusters(leadView.rgba, 5) : ['#e11d48', '#38bdf8'];
  const isPixelArt = leadView ? detectPixelArtStyle(leadView) : false;
  if (leadView) {
    extractDominantColor(leadView.rgba);
  }

  let positions: number[] = [];
  let normals: number[] = [];
  let uvs: number[] = [];
  let joints: number[] = [];
  let weights: number[] = [];
  let indices: number[] = [];
  let rigJointNames: string[] = [];
  let rigJointParents: number[] = [];
  let rigJointPositions: Array<[number, number, number]> = [];
  let bounds: [number, number, number] = [0.85, 1.6, 0.55];
  let watertightScore = 98;
  let headPivotY = 1.05;
  let detectedParts: DetectedPartSummary[] = [];

  if (sculptStyle === 'contour') {
    const built = buildContourAutoRig(views, {
      archetype,
      rigDensity,
      proportions,
      sculptOptions: so,
    });
    positions = built.positions;
    normals = built.normals;
    uvs = built.uvs;
    joints = built.joints;
    weights = built.weights;
    indices = built.indices;
    rigJointNames = built.jointNames;
    rigJointParents = built.jointParents;
    rigJointPositions = built.jointPositions;
    bounds = built.bounds;
    watertightScore = built.watertightScore;
    headPivotY = built.neckY;
    detectedParts = built.detectedParts;
  } else {
    const rig = buildSilhouetteSyncedRig(views, {
      template,
      archetype,
      rigDensity: rigDensity === '13-bone' ? '11-bone' : rigDensity,
      proportions,
    });
    for (const part of rig.parts) {
      appendSculptedSuperellipsoid(part, positions, normals, uvs, joints, weights, indices);
    }
    rigJointNames = rig.jointNames;
    rigJointParents = rig.jointParents;
    rigJointPositions = rig.jointPositions;
  }

  const doc = new Document();
  const buffer = doc.createBuffer('buffer');

  const atlas = buildViewAtlasRgba(views, options.quadSize ?? 256, isPixelArt);
  const encodedTex =
    typeof document !== 'undefined'
      ? await encodeRgbaForBrowser(atlas.rgba, atlas.width, atlas.height, 512, 0.88)
      : { bytes: encodeRgbaToPng(atlas.rgba, atlas.width, atlas.height), mimeType: 'image/png' as const };

  const texture = doc
    .createTexture('CharacterAtlas')
    .setImage(encodedTex.bytes)
    .setMimeType(encodedTex.mimeType);

  const material = doc
    .createMaterial('CharacterMaterial')
    .setBaseColorTexture(texture)
    .setRoughnessFactor(0.45)
    .setMetallicFactor(0.18)
    .setDoubleSided(Boolean(so.doubleSided));

  if (options.enablePbrMaps) {
    const normRgba = buildSobelNormalMapRgba(atlas.rgba, atlas.width, atlas.height);
    const encNorm =
      typeof document !== 'undefined'
        ? await encodeRgbaForBrowser(normRgba, atlas.width, atlas.height, 256, 0.85)
        : { bytes: encodeRgbaToPng(normRgba, atlas.width, atlas.height), mimeType: 'image/png' as const };
    material.setNormalTexture(
      doc.createTexture('CharacterNormal').setImage(encNorm.bytes).setMimeType(encNorm.mimeType)
    );

    const { rgba: emissiveRgba, emissivePixels } = buildEmissiveGlowMapRgba(
      atlas.rgba,
      atlas.width,
      atlas.height
    );
    if (emissivePixels > 8) {
      const encEmissive =
        typeof document !== 'undefined'
          ? await encodeRgbaForBrowser(emissiveRgba, atlas.width, atlas.height, 256, 0.85)
          : { bytes: encodeRgbaToPng(emissiveRgba, atlas.width, atlas.height), mimeType: 'image/png' as const };
      material
        .setEmissiveTexture(
          doc.createTexture('CharacterEmissive').setImage(encEmissive.bytes).setMimeType(encEmissive.mimeType)
        )
        .setEmissiveFactor([0.85, 0.95, 1.0]);
    }

    const aoChan =
      so.bakeAmbientOcclusion !== false
        ? buildAmbientOcclusionMapRgba(atlas.rgba, atlas.width, atlas.height)
        : undefined;
    const mrRgba = buildMetallicRoughnessMapRgba(atlas.rgba, atlas.width, atlas.height, aoChan);
    const encMr =
      typeof document !== 'undefined'
        ? await encodeRgbaForBrowser(mrRgba, atlas.width, atlas.height, 256, 0.85)
        : { bytes: encodeRgbaToPng(mrRgba, atlas.width, atlas.height), mimeType: 'image/png' as const };
    const ormTex = doc
      .createTexture('CharacterORM')
      .setImage(encMr.bytes)
      .setMimeType(encMr.mimeType);
    material
      .setMetallicRoughnessTexture(ormTex)
      .setRoughnessFactor(1.0)
      .setMetallicFactor(1.0);
    if (aoChan && so.packOrmTexture !== false) {
      material.setOcclusionTexture(ormTex).setOcclusionStrength(0.65);
    }
  }

  const posAcc = doc.createAccessor('POSITION').setArray(new Float32Array(positions)).setType('VEC3').setBuffer(buffer);
  const normAcc = doc.createAccessor('NORMAL').setArray(new Float32Array(normals)).setType('VEC3').setBuffer(buffer);
  const uvAcc = doc.createAccessor('TEXCOORD_0').setArray(new Float32Array(uvs)).setType('VEC2').setBuffer(buffer);
  const jointsAcc = doc.createAccessor('JOINTS_0').setArray(new Uint16Array(joints)).setType('VEC4').setBuffer(buffer);
  const weightsAcc = doc.createAccessor('WEIGHTS_0').setArray(new Float32Array(weights)).setType('VEC4').setBuffer(buffer);
  const idxArray =
    positions.length / 3 > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
  const idxAcc = doc.createAccessor('INDICES').setArray(idxArray).setType('SCALAR').setBuffer(buffer);

  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', posAcc)
    .setAttribute('NORMAL', normAcc)
    .setAttribute('TEXCOORD_0', uvAcc)
    .setAttribute('JOINTS_0', jointsAcc)
    .setAttribute('WEIGHTS_0', weightsAcc)
    .setIndices(idxAcc)
    .setMaterial(material);

  // #52 Optional Facial Squint/Smile Morph Target
  if (so.enableMorphTargets) {
    const morphPos = new Float32Array(positions.length);
    for (let i = 0; i < positions.length; i += 3) {
      const py = positions[i + 1];
      const pz = positions[i + 2];
      if (py > headPivotY && pz > 0.04) {
        morphPos[i] = positions[i] * 0.04;
        morphPos[i + 1] = -0.025;
        morphPos[i + 2] = 0.015;
      }
    }
    const morphTarget = doc
      .createPrimitiveTarget()
      .setAttribute(
        'POSITION',
        doc.createAccessor('MORPH_EMOTE_POS').setArray(morphPos).setType('VEC3').setBuffer(buffer)
      );
    prim.addTarget(morphTarget);
  }

  const mesh = doc.createMesh(options.name ?? 'MascotMesh').addPrimitive(prim);

  // Build skeleton hierarchy dynamically from rigJointParents
  const jointNodes: Node[] = rigJointNames.map((jName, idx) => {
    const pIdx = rigJointParents[idx];
    const pos = rigJointPositions[idx];
    const rel: [number, number, number] =
      pIdx >= 0
        ? [
            pos[0] - rigJointPositions[pIdx][0],
            pos[1] - rigJointPositions[pIdx][1],
            pos[2] - rigJointPositions[pIdx][2],
          ]
        : pos;
    return doc.createNode(jName).setTranslation(rel);
  });

  for (let i = 0; i < jointNodes.length; i++) {
    const pIdx = rigJointParents[i];
    if (pIdx >= 0) {
      jointNodes[pIdx].addChild(jointNodes[i]);
    }
  }

  const nodeByName = new Map<string, Node>();
  rigJointNames.forEach((n, idx) => nodeByName.set(n, jointNodes[idx]));

  const hips = jointNodes[0];
  const hipsPos = rigJointPositions[0];
  const head = nodeByName.get('Head')!;
  const torso = nodeByName.get('Torso')!;
  const armL = nodeByName.get('ArmL')!;
  const armR = nodeByName.get('ArmR')!;
  const forearmL = nodeByName.get('ForearmL');
  const forearmR = nodeByName.get('ForearmR');
  const legL = nodeByName.get('LegL')!;
  const legR = nodeByName.get('LegR')!;
  const shinL = nodeByName.get('ShinL');
  const shinR = nodeByName.get('ShinR');
  const footL = nodeByName.get('FootL');
  const footR = nodeByName.get('FootR');

  // #51 Embed zero-weight accessory attachment sockets (HeadSocket, BackSocket, HandRSocket)
  const headSocket = doc.createNode('HeadSocket').setTranslation([0, bounds[1] * 0.28, 0]);
  const backSocket = doc.createNode('BackSocket').setTranslation([0, 0.04, -bounds[2] * 0.48]);
  const handRSocket = doc.createNode('HandRSocket').setTranslation([0, -0.18, 0.06]);
  head.addChild(headSocket);
  torso.addChild(backSocket);
  (forearmR ?? armR).addChild(handRSocket);

  const ibmData = new Float32Array(jointNodes.length * 16);
  for (let i = 0; i < jointNodes.length; i++) {
    const base = i * 16;
    ibmData[base] = 1;
    ibmData[base + 5] = 1;
    ibmData[base + 10] = 1;
    ibmData[base + 15] = 1;
    ibmData[base + 12] = -rigJointPositions[i][0];
    ibmData[base + 13] = -rigJointPositions[i][1];
    ibmData[base + 14] = -rigJointPositions[i][2];
  }
  const ibmAcc: Accessor = doc.createAccessor('IBM').setArray(ibmData).setType('MAT4').setBuffer(buffer);

  const skin = doc.createSkin('CharacterSkin').setSkeleton(hips).setInverseBindMatrices(ibmAcc);
  for (const jn of jointNodes) skin.addJoint(jn);

  const meshNode = doc.createNode('CharacterMesh').setMesh(mesh).setSkin(skin);
  const root = doc.createNode(options.name ?? 'CharacterRoot').addChild(hips).addChild(meshNode);
  doc.createScene('Scene').addChild(root);

  const clipList = options.clips ?? ALL_ANIMATION_NAMES;
  const want = (c: AnimationName) => clipList.includes(c);

  // 1. Idle (subtle breathing + #34 slight secondary head spring tilt)
  if (want('Idle')) {
    addKeyframeTrack(doc, buffer, 'Idle', hips, 'translation', [0, 0.8, 1.6], [
      hipsPos[0], hipsPos[1], hipsPos[2],
      hipsPos[0], hipsPos[1] + 0.032, hipsPos[2],
      hipsPos[0], hipsPos[1], hipsPos[2],
    ]);
    addKeyframeTrack(doc, buffer, 'Idle', head, 'rotation', [0, 0.8, 1.6], [
      ...eulerToQuat(0, -0.1, 0),
      ...eulerToQuat(0.05, 0.1, 0.04),
      ...eulerToQuat(0, -0.1, 0),
    ]);
  }

  // 2. Walk
  if (want('Walk')) {
    const wt = [0, 0.25, 0.5, 0.75, 1.0];
    addKeyframeTrack(doc, buffer, 'Walk', hips, 'translation', wt, [
      hipsPos[0], hipsPos[1], hipsPos[2],
      hipsPos[0], hipsPos[1] + 0.05, hipsPos[2],
      hipsPos[0], hipsPos[1], hipsPos[2],
      hipsPos[0], hipsPos[1] + 0.05, hipsPos[2],
      hipsPos[0], hipsPos[1], hipsPos[2],
    ]);
    addKeyframeTrack(doc, buffer, 'Walk', legL, 'rotation', wt, [
      ...eulerToQuat(0.58, 0, 0), ...eulerToQuat(0, 0, 0), ...eulerToQuat(-0.58, 0, 0), ...eulerToQuat(0, 0, 0), ...eulerToQuat(0.58, 0, 0),
    ]);
    addKeyframeTrack(doc, buffer, 'Walk', legR, 'rotation', wt, [
      ...eulerToQuat(-0.58, 0, 0), ...eulerToQuat(0, 0, 0), ...eulerToQuat(0.58, 0, 0), ...eulerToQuat(0, 0, 0), ...eulerToQuat(-0.58, 0, 0),
    ]);
    addKeyframeTrack(doc, buffer, 'Walk', armL, 'rotation', wt, [
      ...eulerToQuat(-0.48, 0, 0), ...eulerToQuat(0, 0, 0), ...eulerToQuat(0.48, 0, 0), ...eulerToQuat(0, 0, 0), ...eulerToQuat(-0.48, 0, 0),
    ]);
    addKeyframeTrack(doc, buffer, 'Walk', armR, 'rotation', wt, [
      ...eulerToQuat(0.48, 0, 0), ...eulerToQuat(0, 0, 0), ...eulerToQuat(-0.48, 0, 0), ...eulerToQuat(0, 0, 0), ...eulerToQuat(0.48, 0, 0),
    ]);
    if (shinL && shinR && forearmL && forearmR) {
      addKeyframeTrack(doc, buffer, 'Walk', shinL, 'rotation', wt, [
        ...eulerToQuat(0.1, 0, 0), ...eulerToQuat(0.42, 0, 0), ...eulerToQuat(0.05, 0, 0), ...eulerToQuat(0.15, 0, 0), ...eulerToQuat(0.1, 0, 0),
      ]);
      addKeyframeTrack(doc, buffer, 'Walk', shinR, 'rotation', wt, [
        ...eulerToQuat(0.05, 0, 0), ...eulerToQuat(0.15, 0, 0), ...eulerToQuat(0.1, 0, 0), ...eulerToQuat(0.42, 0, 0), ...eulerToQuat(0.05, 0, 0),
      ]);
      addKeyframeTrack(doc, buffer, 'Walk', forearmL, 'rotation', wt, [
        ...eulerToQuat(-0.35, 0, 0), ...eulerToQuat(-0.25, 0, 0), ...eulerToQuat(-0.15, 0, 0), ...eulerToQuat(-0.25, 0, 0), ...eulerToQuat(-0.35, 0, 0),
      ]);
      addKeyframeTrack(doc, buffer, 'Walk', forearmR, 'rotation', wt, [
        ...eulerToQuat(-0.15, 0, 0), ...eulerToQuat(-0.25, 0, 0), ...eulerToQuat(-0.35, 0, 0), ...eulerToQuat(-0.25, 0, 0), ...eulerToQuat(-0.15, 0, 0),
      ]);
    }
  }

  // 3. Run (#25 athletic sprint + torso lean)
  if (want('Run')) {
    const rt = [0, 0.16, 0.32, 0.48, 0.64];
    addKeyframeTrack(doc, buffer, 'Run', hips, 'translation', rt, [
      hipsPos[0], hipsPos[1], hipsPos[2],
      hipsPos[0], hipsPos[1] + 0.09, hipsPos[2],
      hipsPos[0], hipsPos[1], hipsPos[2],
      hipsPos[0], hipsPos[1] + 0.09, hipsPos[2],
      hipsPos[0], hipsPos[1], hipsPos[2],
    ]);
    addKeyframeTrack(doc, buffer, 'Run', torso, 'rotation', rt, [
      ...eulerToQuat(0.2, 0, 0), ...eulerToQuat(0.24, 0, 0), ...eulerToQuat(0.2, 0, 0), ...eulerToQuat(0.24, 0, 0), ...eulerToQuat(0.2, 0, 0),
    ]);
    addKeyframeTrack(doc, buffer, 'Run', legL, 'rotation', rt, [
      ...eulerToQuat(0.95, 0, 0), ...eulerToQuat(0, 0, 0), ...eulerToQuat(-0.95, 0, 0), ...eulerToQuat(0, 0, 0), ...eulerToQuat(0.95, 0, 0),
    ]);
    addKeyframeTrack(doc, buffer, 'Run', legR, 'rotation', rt, [
      ...eulerToQuat(-0.95, 0, 0), ...eulerToQuat(0, 0, 0), ...eulerToQuat(0.95, 0, 0), ...eulerToQuat(0, 0, 0), ...eulerToQuat(-0.95, 0, 0),
    ]);
    addKeyframeTrack(doc, buffer, 'Run', armL, 'rotation', rt, [
      ...eulerToQuat(-0.9, 0, 0), ...eulerToQuat(0, 0, 0), ...eulerToQuat(0.9, 0, 0), ...eulerToQuat(0, 0, 0), ...eulerToQuat(-0.9, 0, 0),
    ]);
    addKeyframeTrack(doc, buffer, 'Run', armR, 'rotation', rt, [
      ...eulerToQuat(0.9, 0, 0), ...eulerToQuat(0, 0, 0), ...eulerToQuat(-0.9, 0, 0), ...eulerToQuat(0, 0, 0), ...eulerToQuat(0.9, 0, 0),
    ]);
  }

  // 4. Jump
  if (want('Jump')) {
    const jt = [0, 0.35, 0.7];
    addKeyframeTrack(doc, buffer, 'Jump', hips, 'translation', jt, [
      hipsPos[0], hipsPos[1] - 0.05, hipsPos[2],
      hipsPos[0], hipsPos[1] + 0.34, hipsPos[2],
      hipsPos[0], hipsPos[1], hipsPos[2],
    ]);
    addKeyframeTrack(doc, buffer, 'Jump', armL, 'rotation', jt, [
      ...eulerToQuat(0, 0, 0.2), ...eulerToQuat(-2.2, 0, 0.4), ...eulerToQuat(0, 0, 0),
    ]);
    addKeyframeTrack(doc, buffer, 'Jump', armR, 'rotation', jt, [
      ...eulerToQuat(0, 0, -0.2), ...eulerToQuat(-2.2, 0, -0.4), ...eulerToQuat(0, 0, 0),
    ]);
  }

  // 5. Quirky
  if (want('Quirky')) {
    const qt = [0, 0.25, 0.5, 0.75, 1.0];
    addKeyframeTrack(doc, buffer, 'Quirky', hips, 'rotation', qt, [
      ...eulerToQuat(0, 0, 0),
      ...eulerToQuat(0, Math.PI * 0.5, 0.16),
      ...eulerToQuat(0, Math.PI, -0.16),
      ...eulerToQuat(0, Math.PI * 1.5, 0.16),
      ...eulerToQuat(0, Math.PI * 2, 0),
    ]);
    addKeyframeTrack(doc, buffer, 'Quirky', armL, 'rotation', qt, [
      ...eulerToQuat(0, 0, 0.3), ...eulerToQuat(0, 0, 2.3), ...eulerToQuat(0, 0, 1.4), ...eulerToQuat(0, 0, 2.3), ...eulerToQuat(0, 0, 0.3),
    ]);
    addKeyframeTrack(doc, buffer, 'Quirky', armR, 'rotation', qt, [
      ...eulerToQuat(0, 0, -0.3), ...eulerToQuat(0, 0, -2.3), ...eulerToQuat(0, 0, -1.4), ...eulerToQuat(0, 0, -2.3), ...eulerToQuat(0, 0, -0.3),
    ]);
  }

  // 6. Wave (#25 friendly wave)
  if (want('Wave')) {
    const wvt = [0, 0.25, 0.5, 0.75, 1.0];
    addKeyframeTrack(doc, buffer, 'Wave', armR, 'rotation', wvt, [
      ...eulerToQuat(0, 0, -0.4), ...eulerToQuat(0, 0, -2.55), ...eulerToQuat(0, 0, -2.1), ...eulerToQuat(0, 0, -2.55), ...eulerToQuat(0, 0, -0.4),
    ]);
    addKeyframeTrack(doc, buffer, 'Wave', head, 'rotation', wvt, [
      ...eulerToQuat(0, 0, 0), ...eulerToQuat(0, 0.18, -0.12), ...eulerToQuat(0, 0.18, -0.12), ...eulerToQuat(0, 0.18, -0.12), ...eulerToQuat(0, 0, 0),
    ]);
  }

  // 7. Dance (#25 bouncy disco groove)
  if (want('Dance')) {
    const dt = [0, 0.25, 0.5, 0.75, 1.0];
    addKeyframeTrack(doc, buffer, 'Dance', hips, 'translation', dt, [
      hipsPos[0], hipsPos[1], hipsPos[2],
      hipsPos[0] - 0.08, hipsPos[1] + 0.06, hipsPos[2],
      hipsPos[0], hipsPos[1], hipsPos[2],
      hipsPos[0] + 0.08, hipsPos[1] + 0.06, hipsPos[2],
      hipsPos[0], hipsPos[1], hipsPos[2],
    ]);
    addKeyframeTrack(doc, buffer, 'Dance', torso, 'rotation', dt, [
      ...eulerToQuat(0, -0.25, -0.14), ...eulerToQuat(0.1, 0.25, 0.14), ...eulerToQuat(0, -0.25, -0.14), ...eulerToQuat(0.1, 0.25, 0.14), ...eulerToQuat(0, -0.25, -0.14),
    ]);
    addKeyframeTrack(doc, buffer, 'Dance', armL, 'rotation', dt, [
      ...eulerToQuat(-0.6, 0, 0.9), ...eulerToQuat(-1.8, 0, 0.3), ...eulerToQuat(-0.6, 0, 0.9), ...eulerToQuat(-1.8, 0, 0.3), ...eulerToQuat(-0.6, 0, 0.9),
    ]);
    addKeyframeTrack(doc, buffer, 'Dance', armR, 'rotation', dt, [
      ...eulerToQuat(-1.8, 0, -0.3), ...eulerToQuat(-0.6, 0, -0.9), ...eulerToQuat(-1.8, 0, -0.3), ...eulerToQuat(-0.6, 0, -0.9), ...eulerToQuat(-1.8, 0, -0.3),
    ]);
  }

  // 8. Sit (#25 lowered seat pose)
  if (want('Sit')) {
    const st = [0, 0.5, 1.0];
    addKeyframeTrack(doc, buffer, 'Sit', hips, 'translation', st, [
      hipsPos[0], hipsPos[1] * 0.55, hipsPos[2],
      hipsPos[0], hipsPos[1] * 0.54, hipsPos[2],
      hipsPos[0], hipsPos[1] * 0.55, hipsPos[2],
    ]);
    addKeyframeTrack(doc, buffer, 'Sit', legL, 'rotation', st, [
      ...eulerToQuat(-1.35, 0, 0), ...eulerToQuat(-1.35, 0, 0), ...eulerToQuat(-1.35, 0, 0),
    ]);
    addKeyframeTrack(doc, buffer, 'Sit', legR, 'rotation', st, [
      ...eulerToQuat(-1.35, 0, 0), ...eulerToQuat(-1.35, 0, 0), ...eulerToQuat(-1.35, 0, 0),
    ]);
  }

  // 9. Sleep (#25 slow rhythmic head nod & drooped arms)
  if (want('Sleep')) {
    const slt = [0, 1.0, 2.0];
    addKeyframeTrack(doc, buffer, 'Sleep', hips, 'translation', slt, [
      hipsPos[0], hipsPos[1] * 0.72, hipsPos[2],
      hipsPos[0], hipsPos[1] * 0.74, hipsPos[2],
      hipsPos[0], hipsPos[1] * 0.72, hipsPos[2],
    ]);
    addKeyframeTrack(doc, buffer, 'Sleep', head, 'rotation', slt, [
      ...eulerToQuat(0.32, 0, 0.08), ...eulerToQuat(0.42, 0, -0.06), ...eulerToQuat(0.32, 0, 0.08),
    ]);
  }

  // 10. Victory (#25 celebratory raised arms + hop)
  if (want('Victory')) {
    const vt = [0, 0.35, 0.7, 1.0];
    addKeyframeTrack(doc, buffer, 'Victory', hips, 'translation', vt, [
      hipsPos[0], hipsPos[1], hipsPos[2],
      hipsPos[0], hipsPos[1] + 0.24, hipsPos[2],
      hipsPos[0], hipsPos[1] + 0.04, hipsPos[2],
      hipsPos[0], hipsPos[1], hipsPos[2],
    ]);
    addKeyframeTrack(doc, buffer, 'Victory', armL, 'rotation', vt, [
      ...eulerToQuat(0, 0, 0.6), ...eulerToQuat(0, 0, 2.7), ...eulerToQuat(0, 0, 2.4), ...eulerToQuat(0, 0, 0.6),
    ]);
    addKeyframeTrack(doc, buffer, 'Victory', armR, 'rotation', vt, [
      ...eulerToQuat(0, 0, -0.6), ...eulerToQuat(0, 0, -2.7), ...eulerToQuat(0, 0, -2.4), ...eulerToQuat(0, 0, -0.6),
    ]);
  }

  // 11. Hurt
  if (want('Hurt')) {
    const ht = [0, 0.2, 0.5];
    addKeyframeTrack(doc, buffer, 'Hurt', torso, 'rotation', ht, [
      ...eulerToQuat(0, 0, 0), ...eulerToQuat(-0.38, 0.15, -0.2), ...eulerToQuat(0, 0, 0),
    ]);
    addKeyframeTrack(doc, buffer, 'Hurt', head, 'rotation', ht, [
      ...eulerToQuat(0, 0, 0), ...eulerToQuat(-0.3, -0.2, 0), ...eulerToQuat(0, 0, 0),
    ]);
  }

  // 12. Attack (#42 Melee Slash / Punch)
  if (want('Attack')) {
    const at = [0, 0.18, 0.36, 0.6];
    addKeyframeTrack(doc, buffer, 'Attack', torso, 'rotation', at, [
      ...eulerToQuat(0, 0.25, 0), ...eulerToQuat(0.18, -0.55, 0), ...eulerToQuat(0.12, -0.45, 0), ...eulerToQuat(0, 0, 0),
    ]);
    addKeyframeTrack(doc, buffer, 'Attack', armR, 'rotation', at, [
      ...eulerToQuat(-0.4, 0, -0.3), ...eulerToQuat(-2.1, -0.3, -0.2), ...eulerToQuat(-1.2, 0.2, -0.5), ...eulerToQuat(0, 0, 0),
    ]);
    if (forearmR) {
      addKeyframeTrack(doc, buffer, 'Attack', forearmR, 'rotation', at, [
        ...eulerToQuat(-0.6, 0, 0), ...eulerToQuat(-0.1, 0, 0), ...eulerToQuat(-0.4, 0, 0), ...eulerToQuat(0, 0, 0),
      ]);
    }
  }

  // 13. Crouch (#42 Stealth Duck)
  if (want('Crouch')) {
    const ct = [0, 0.45, 0.9];
    addKeyframeTrack(doc, buffer, 'Crouch', hips, 'translation', ct, [
      hipsPos[0], hipsPos[1] * 0.66, hipsPos[2],
      hipsPos[0], hipsPos[1] * 0.64, hipsPos[2],
      hipsPos[0], hipsPos[1] * 0.66, hipsPos[2],
    ]);
    addKeyframeTrack(doc, buffer, 'Crouch', torso, 'rotation', ct, [
      ...eulerToQuat(0.38, 0, 0), ...eulerToQuat(0.42, 0, 0), ...eulerToQuat(0.38, 0, 0),
    ]);
    addKeyframeTrack(doc, buffer, 'Crouch', legL, 'rotation', ct, [
      ...eulerToQuat(-0.65, 0, 0), ...eulerToQuat(-0.7, 0, 0), ...eulerToQuat(-0.65, 0, 0),
    ]);
    addKeyframeTrack(doc, buffer, 'Crouch', legR, 'rotation', ct, [
      ...eulerToQuat(-0.65, 0, 0), ...eulerToQuat(-0.7, 0, 0), ...eulerToQuat(-0.65, 0, 0),
    ]);
  }

  // 14. SpinDash (#42 Aerial 360 Whirlwind)
  if (want('SpinDash')) {
    const sdt = [0, 0.18, 0.36, 0.54, 0.72];
    addKeyframeTrack(doc, buffer, 'SpinDash', hips, 'rotation', sdt, [
      ...eulerToQuat(0.15, 0, 0),
      ...eulerToQuat(0.15, Math.PI * 0.5, 0),
      ...eulerToQuat(0.15, Math.PI, 0),
      ...eulerToQuat(0.15, Math.PI * 1.5, 0),
      ...eulerToQuat(0, Math.PI * 2, 0),
    ]);
    addKeyframeTrack(doc, buffer, 'SpinDash', armL, 'rotation', sdt, [
      ...eulerToQuat(0, 0, 1.4), ...eulerToQuat(0, 0, 1.45), ...eulerToQuat(0, 0, 1.4), ...eulerToQuat(0, 0, 1.45), ...eulerToQuat(0, 0, 1.4),
    ]);
    addKeyframeTrack(doc, buffer, 'SpinDash', armR, 'rotation', sdt, [
      ...eulerToQuat(0, 0, -1.4), ...eulerToQuat(0, 0, -1.45), ...eulerToQuat(0, 0, -1.4), ...eulerToQuat(0, 0, -1.45), ...eulerToQuat(0, 0, -1.4),
    ]);
  }

  // #38 Heel-toe ankle roll on Walk/Run for 13-bone rigs
  if (footL && footR && want('Walk')) {
    const wt = [0, 0.25, 0.5, 0.75, 1.0];
    addKeyframeTrack(doc, buffer, 'Walk', footL, 'rotation', wt, [
      ...eulerToQuat(0.25, 0, 0), ...eulerToQuat(-0.22, 0, 0), ...eulerToQuat(-0.1, 0, 0), ...eulerToQuat(0.15, 0, 0), ...eulerToQuat(0.25, 0, 0),
    ]);
    addKeyframeTrack(doc, buffer, 'Walk', footR, 'rotation', wt, [
      ...eulerToQuat(-0.1, 0, 0), ...eulerToQuat(0.15, 0, 0), ...eulerToQuat(0.25, 0, 0), ...eulerToQuat(-0.22, 0, 0), ...eulerToQuat(-0.1, 0, 0),
    ]);
  }

  const io = new WebIO().registerExtensions(ALL_EXTENSIONS);
  const glbBytes = await io.writeBinary(doc);

  let nonZeroWeights = 0;
  const vCount = positions.length / 3;
  for (let i = 0; i < vCount; i++) {
    const wSum = weights[i * 4] + weights[i * 4 + 1] + weights[i * 4 + 2] + weights[i * 4 + 3];
    if (wSum > 0.99 && wSum < 1.01) nonZeroWeights++;
  }
  const weightCoveragePct = vCount > 0 ? Math.round((nonZeroWeights / vCount) * 100) : 100;
  const animations = doc.getRoot().listAnimations().map((a) => a.getName());

  const audit: ModelAuditReport = {
    triangles: indices.length / 3,
    vertices: vCount,
    boneCount: rigJointNames.length,
    hasSockets: true,
    weightCoveragePct,
    watertightScore,
    bounds,
    animations,
    budgetPass: glbBytes.byteLength <= 500 * 1024,
    detectedParts,
    notes: [
      sculptStyle === 'contour'
        ? `Modular miniature parts (${detectedParts.length} isolated regions)`
        : `Toy template (${template})`,
      `${rigJointNames.length}-bone rig + 3 sockets`,
      isPixelArt ? 'Crisp pixel-art atlas' : 'Bilinear atlas + PBR ORM',
    ],
  };

  return {
    glbBytes,
    triangleCount: indices.length / 3,
    animations,
    palette,
    audit,
    detectedParts,
  };
}
