import { Document, WebIO, type Accessor, type Buffer, type Node } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import type { TemplateKind, ViewImageData, ViewSlot } from '../../types/model';
import {
  buildViewAtlasRgba,
  encodeRgbaForBrowser,
  encodeRgbaToPng,
  extractDominantColor,
} from './imageUtils';

interface BoxDims {
  w: number;
  h: number;
  d: number;
  cx: number;
  cy: number;
  cz: number;
  jointIndex: number;
  useAtlas: boolean;
  tint: [number, number, number];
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

function appendBoxPart(
  part: BoxDims,
  positions: number[],
  normals: number[],
  uvs: number[],
  joints: number[],
  weights: number[],
  indices: number[]
) {
  const hw = part.w / 2;
  const hh = part.h / 2;
  const hd = part.d / 2;
  const { cx, cy, cz, jointIndex, useAtlas } = part;

  // Map each box face to a quadrant of the 2x2 atlas if useAtlas=true,
  // or a small solid pixel patch otherwise.
  const faces: Array<{
    verts: Array<[number, number, number]>;
    n: [number, number, number];
    uv: Array<[number, number]>;
  }> = [
    // +Z Front -> Top-Left (0..0.5, 0..0.5)
    {
      verts: [
        [cx - hw, cy - hh, cz + hd],
        [cx + hw, cy - hh, cz + hd],
        [cx + hw, cy + hh, cz + hd],
        [cx - hw, cy + hh, cz + hd],
      ],
      n: [0, 0, 1],
      uv: useAtlas
        ? [
            [0.04, 0.46],
            [0.46, 0.46],
            [0.46, 0.04],
            [0.04, 0.04],
          ]
        : [
            [0.24, 0.26],
            [0.26, 0.26],
            [0.26, 0.24],
            [0.24, 0.24],
          ],
    },
    // -Z Back -> Top-Right (0.5..1, 0..0.5)
    {
      verts: [
        [cx + hw, cy - hh, cz - hd],
        [cx - hw, cy - hh, cz - hd],
        [cx - hw, cy + hh, cz - hd],
        [cx + hw, cy + hh, cz - hd],
      ],
      n: [0, 0, -1],
      uv: useAtlas
        ? [
            [0.54, 0.46],
            [0.96, 0.46],
            [0.96, 0.04],
            [0.54, 0.04],
          ]
        : [
            [0.74, 0.26],
            [0.76, 0.26],
            [0.76, 0.24],
            [0.74, 0.24],
          ],
    },
    // -X Left -> Bottom-Left (0..0.5, 0.5..1)
    {
      verts: [
        [cx - hw, cy - hh, cz - hd],
        [cx - hw, cy - hh, cz + hd],
        [cx - hw, cy + hh, cz + hd],
        [cx - hw, cy + hh, cz - hd],
      ],
      n: [-1, 0, 0],
      uv: useAtlas
        ? [
            [0.04, 0.96],
            [0.46, 0.96],
            [0.46, 0.54],
            [0.04, 0.54],
          ]
        : [
            [0.24, 0.76],
            [0.26, 0.76],
            [0.26, 0.74],
            [0.24, 0.74],
          ],
    },
    // +X Right -> Bottom-Right (0.5..1, 0.5..1)
    {
      verts: [
        [cx + hw, cy - hh, cz + hd],
        [cx + hw, cy - hh, cz - hd],
        [cx + hw, cy + hh, cz - hd],
        [cx + hw, cy + hh, cz + hd],
      ],
      n: [1, 0, 0],
      uv: useAtlas
        ? [
            [0.54, 0.96],
            [0.96, 0.96],
            [0.96, 0.54],
            [0.54, 0.54],
          ]
        : [
            [0.74, 0.76],
            [0.76, 0.76],
            [0.76, 0.74],
            [0.74, 0.74],
          ],
    },
    // +Y Top
    {
      verts: [
        [cx - hw, cy + hh, cz + hd],
        [cx + hw, cy + hh, cz + hd],
        [cx + hw, cy + hh, cz - hd],
        [cx - hw, cy + hh, cz - hd],
      ],
      n: [0, 1, 0],
      uv: [
        [0.22, 0.08],
        [0.28, 0.08],
        [0.28, 0.12],
        [0.22, 0.12],
      ],
    },
    // -Y Bottom
    {
      verts: [
        [cx - hw, cy - hh, cz - hd],
        [cx + hw, cy - hh, cz - hd],
        [cx + hw, cy - hh, cz + hd],
        [cx - hw, cy - hh, cz + hd],
      ],
      n: [0, -1, 0],
      uv: [
        [0.22, 0.42],
        [0.28, 0.42],
        [0.28, 0.46],
        [0.22, 0.46],
      ],
    },
  ];

  for (const f of faces) {
    const base = positions.length / 3;
    for (let i = 0; i < 4; i++) {
      positions.push(f.verts[i][0], f.verts[i][1], f.verts[i][2]);
      normals.push(f.n[0], f.n[1], f.n[2]);
      uvs.push(f.uv[i][0], f.uv[i][1]);
      joints.push(jointIndex, 0, 0, 0);
      weights.push(1, 0, 0, 0);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

function getTemplateParts(
  template: TemplateKind,
  tint: [number, number, number]
): {
  parts: BoxDims[];
  jointPositions: Array<[number, number, number]>;
} {
  // Joint indices: 0=Hips, 1=Torso, 2=Head, 3=ArmL, 4=ArmR, 5=LegL, 6=LegR
  if (template === 'chibi') {
    return {
      jointPositions: [
        [0, 0.52, 0], // 0 Hips
        [0, 0.78, 0], // 1 Torso
        [0, 1.32, 0], // 2 Head
        [-0.36, 0.96, 0], // 3 ArmL
        [0.36, 0.96, 0], // 4 ArmR
        [-0.14, 0.46, 0], // 5 LegL
        [0.14, 0.46, 0], // 6 LegR
      ],
      parts: [
        { w: 0.48, h: 0.5, d: 0.34, cx: 0, cy: 0.78, cz: 0, jointIndex: 1, useAtlas: true, tint },
        { w: 0.68, h: 0.62, d: 0.58, cx: 0, cy: 1.36, cz: 0, jointIndex: 2, useAtlas: true, tint },
        { w: 0.16, h: 0.42, d: 0.16, cx: -0.36, cy: 0.78, cz: 0, jointIndex: 3, useAtlas: false, tint },
        { w: 0.16, h: 0.42, d: 0.16, cx: 0.36, cy: 0.78, cz: 0, jointIndex: 4, useAtlas: false, tint },
        { w: 0.18, h: 0.46, d: 0.22, cx: -0.14, cy: 0.23, cz: 0, jointIndex: 5, useAtlas: false, tint },
        { w: 0.18, h: 0.46, d: 0.22, cx: 0.14, cy: 0.23, cz: 0, jointIndex: 6, useAtlas: false, tint },
      ],
    };
  }

  if (template === 'bot') {
    return {
      jointPositions: [
        [0, 0.64, 0],
        [0, 0.95, 0],
        [0, 1.48, 0],
        [-0.44, 1.12, 0],
        [0.44, 1.12, 0],
        [-0.18, 0.58, 0],
        [0.18, 0.58, 0],
      ],
      parts: [
        { w: 0.62, h: 0.64, d: 0.42, cx: 0, cy: 0.94, cz: 0, jointIndex: 1, useAtlas: true, tint },
        { w: 0.46, h: 0.36, d: 0.4, cx: 0, cy: 1.5, cz: 0, jointIndex: 2, useAtlas: true, tint },
        { w: 0.16, h: 0.54, d: 0.18, cx: -0.44, cy: 0.88, cz: 0, jointIndex: 3, useAtlas: false, tint },
        { w: 0.16, h: 0.54, d: 0.18, cx: 0.44, cy: 0.88, cz: 0, jointIndex: 4, useAtlas: false, tint },
        { w: 0.2, h: 0.58, d: 0.24, cx: -0.18, cy: 0.29, cz: 0, jointIndex: 5, useAtlas: false, tint },
        { w: 0.2, h: 0.58, d: 0.24, cx: 0.18, cy: 0.29, cz: 0, jointIndex: 6, useAtlas: false, tint },
      ],
    };
  }

  // Default: 'blocky' mascot character
  return {
    jointPositions: [
      [0, 0.68, 0],
      [0, 0.98, 0],
      [0, 1.44, 0],
      [-0.4, 1.18, 0],
      [0.4, 1.18, 0],
      [-0.16, 0.62, 0],
      [0.16, 0.62, 0],
    ],
    parts: [
      { w: 0.54, h: 0.64, d: 0.34, cx: 0, cy: 0.98, cz: 0, jointIndex: 1, useAtlas: true, tint },
      { w: 0.44, h: 0.44, d: 0.44, cx: 0, cy: 1.54, cz: 0, jointIndex: 2, useAtlas: true, tint },
      { w: 0.18, h: 0.56, d: 0.18, cx: -0.4, cy: 0.94, cz: 0, jointIndex: 3, useAtlas: false, tint },
      { w: 0.18, h: 0.56, d: 0.18, cx: 0.4, cy: 0.94, cz: 0, jointIndex: 4, useAtlas: false, tint },
      { w: 0.2, h: 0.62, d: 0.22, cx: -0.16, cy: 0.31, cz: 0, jointIndex: 5, useAtlas: false, tint },
      { w: 0.2, h: 0.62, d: 0.22, cx: 0.16, cy: 0.31, cz: 0, jointIndex: 6, useAtlas: false, tint },
    ],
  };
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
 * Generates a real bone-rigged, animated <500 KB .glb character mapped with the user's
 * Front/Back/Left/Right views and 4 AnimationClips (Idle, Walk, Jump, Quirky).
 */
export async function generateRiggedTemplateGlb(
  views: Partial<Record<ViewSlot, ViewImageData>>,
  options: { name?: string; template?: TemplateKind; quadSize?: number } = {}
): Promise<{ glbBytes: Uint8Array; triangleCount: number; animations: string[] }> {
  const template = options.template ?? 'blocky';
  const leadView = views.front ?? views.back ?? views.left ?? views.right;
  const tint: [number, number, number] = leadView
    ? extractDominantColor(leadView.rgba)
    : [56, 189, 248];

  const { parts, jointPositions } = getTemplateParts(template, tint);

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const joints: number[] = [];
  const weights: number[] = [];
  const indices: number[] = [];

  for (const part of parts) {
    appendBoxPart(part, positions, normals, uvs, joints, weights, indices);
  }

  const doc = new Document();
  const buffer = doc.createBuffer('buffer');

  const atlas = buildViewAtlasRgba(views, options.quadSize ?? 128);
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
    .setRoughnessFactor(0.68)
    .setMetallicFactor(0.1);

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
      hipsPos[0], hipsPos[1] + 0.06, hipsPos[2],
      hipsPos[0], hipsPos[1], hipsPos[2],
      hipsPos[0], hipsPos[1] + 0.06, hipsPos[2],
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
      ...eulerToQuat(0.65, 0, 0),
      ...eulerToQuat(0, 0, 0),
      ...eulerToQuat(-0.65, 0, 0),
      ...eulerToQuat(0, 0, 0),
      ...eulerToQuat(0.65, 0, 0),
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
      ...eulerToQuat(-0.65, 0, 0),
      ...eulerToQuat(0, 0, 0),
      ...eulerToQuat(0.65, 0, 0),
      ...eulerToQuat(0, 0, 0),
      ...eulerToQuat(-0.65, 0, 0),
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
      ...eulerToQuat(-0.55, 0, 0),
      ...eulerToQuat(0, 0, 0),
      ...eulerToQuat(0.55, 0, 0),
      ...eulerToQuat(0, 0, 0),
      ...eulerToQuat(-0.55, 0, 0),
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
      ...eulerToQuat(0.55, 0, 0),
      ...eulerToQuat(0, 0, 0),
      ...eulerToQuat(-0.55, 0, 0),
      ...eulerToQuat(0, 0, 0),
      ...eulerToQuat(0.55, 0, 0),
    ]
  );

  // 3. Jump clip (arms raised, knees tucked, hip arc)
  const jumpTimes = [0, 0.35, 0.7];
  addKeyframeTrack(
    doc,
    buffer,
    'Jump',
    hips,
    'translation',
    jumpTimes,
    [
      hipsPos[0], hipsPos[1] - 0.06, hipsPos[2],
      hipsPos[0], hipsPos[1] + 0.36, hipsPos[2],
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
