import { WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { describe, expect, it } from 'vitest';
import {
  buildPartSegmentedMiniatureMesh,
  segmentCharacterViews,
} from '../engines/generator/partSegmenter';
import { createSampleViews } from '../engines/generator/presetModels';
import { generateRiggedTemplateGlb } from '../engines/generator/riggedTemplateBuilder';
import { optimizeGlbBytes } from '../engines/optimizer/glbOptimizer';
import {
  ALL_ANIMATION_NAMES,
  MAX_MOBILE_GLB_BYTES,
  type ViewImageData,
  type ViewSlot,
} from '../types/model';

function createBlankView(slot: ViewSlot, size = 96): ViewImageData {
  return {
    slot,
    width: size,
    height: size,
    rgba: new Uint8ClampedArray(size * size * 4),
  };
}

function fillRect(
  view: ViewImageData,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  r: number,
  g: number,
  b: number
) {
  for (let y = Math.max(0, y0); y <= Math.min(view.height - 1, y1); y++) {
    for (let x = Math.max(0, x0); x <= Math.min(view.width - 1, x1); x++) {
      const i = (y * view.width + x) * 4;
      view.rgba[i] = r;
      view.rgba[i + 1] = g;
      view.rgba[i + 2] = b;
      view.rgba[i + 3] = 255;
    }
  }
}

function makeSegmentedBotFront(options: {
  withAntenna?: boolean;
  withEars?: boolean;
  withRightProp?: boolean;
  armsTouchingTorsoWithDarkSeam?: boolean;
} = {}): ViewImageData {
  const v = createBlankView('front', 96);

  // Antenna or twin ears above head
  if (options.withAntenna) {
    fillRect(v, 46, 3, 49, 13, 120, 230, 255);
  }
  if (options.withEars) {
    fillRect(v, 28, 3, 35, 14, 240, 140, 60);
    fillRect(v, 60, 3, 67, 14, 240, 140, 60);
  }

  // Head
  const headTop = options.withAntenna || options.withEars ? 14 : 6;
  fillRect(v, 30, headTop, 65, 37, 210, 48, 48);
  // Dark visor inside head
  fillRect(v, 36, headTop + 6, 59, headTop + 15, 22, 32, 48);

  // Narrow neck
  fillRect(v, 43, 38, 52, 41, 90, 96, 110);

  // Torso
  fillRect(v, 34, 42, 61, 66, 195, 42, 42);

  if (options.armsTouchingTorsoWithDarkSeam) {
    // Arms touch torso sides directly, separated by a 2px dark ink seam (no transparent gap)
    fillRect(v, 31, 42, 33, 65, 18, 20, 26); // left dark seam
    fillRect(v, 18, 42, 30, 66, 150, 160, 175); // left arm
    fillRect(v, 62, 42, 64, 65, 18, 20, 26); // right dark seam
    fillRect(v, 65, 42, 77, 66, 150, 160, 175); // right arm
  } else {
    // Arms clearly separated by 4px transparent air gaps
    fillRect(v, 18, 43, 29, 65, 180, 52, 52); // ArmL
    fillRect(v, 66, 43, 77, 65, 180, 52, 52); // ArmR
  }

  if (options.withRightProp) {
    // Held sword / staff extending laterally past right hand
    fillRect(v, 77, 46, 94, 52, 220, 235, 245);
  }

  // Separated Legs (with wide air gap between thighs)
  fillRect(v, 34, 67, 44, 92, 145, 36, 44);
  fillRect(v, 51, 67, 61, 92, 145, 36, 44);

  return v;
}

function makeSideViewWithRearExtra(mode: 'backpack' | 'tail' | 'plain'): ViewImageData {
  const v = createBlankView('right', 96);
  // Head (facing +X = right)
  fillRect(v, 38, 10, 62, 36, 210, 48, 48);
  fillRect(v, 54, 16, 64, 26, 24, 34, 52); // visor facing right
  // Torso & legs
  fillRect(v, 40, 37, 58, 66, 195, 42, 42);
  fillRect(v, 42, 67, 56, 92, 145, 36, 44);
  fillRect(v, 54, 86, 64, 92, 212, 168, 72); // right-facing toe

  if (mode === 'backpack') {
    // Compact bulky pack behind upper chest
    fillRect(v, 22, 40, 38, 58, 70, 82, 105);
  } else if (mode === 'tail') {
    // Rear tail behind lower waist/legs
    fillRect(v, 14, 60, 38, 74, 235, 130, 50);
  }
  return v;
}

/**
 * Counts physically disconnected triangle islands in a GLB by welding coincident 3D positions
 * and running BFS across triangle connectivity.
 */
async function countPhysicalMeshIslandsAndWeightLeakage(glbBytes: Uint8Array): Promise<{
  islands: number;
  leakedVertices: number;
  jointNames: string[];
}> {
  const io = new WebIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.readBinary(glbBytes);
  const skin = doc.getRoot().listSkins()[0];
  const jointsList = skin ? skin.listJoints() : [];
  const jointNames = jointsList.map((j) => j.getName());
  const torsoIndices = new Set<number>();
  const limbIndices = new Set<number>();

  jointNames.forEach((n, idx) => {
    if (n === 'Torso' || n === 'Hips') torsoIndices.add(idx);
    if (
      n === 'ArmL' ||
      n === 'ForearmL' ||
      n === 'ArmR' ||
      n === 'ForearmR' ||
      n === 'LegL' ||
      n === 'ShinL' ||
      n === 'FootL' ||
      n === 'LegR' ||
      n === 'ShinR' ||
      n === 'FootR'
    ) {
      limbIndices.add(idx);
    }
  });

  const posToVerts = new Map<string, number[]>();
  const adj = new Map<number, Set<number>>();
  let leakedVertices = 0;

  let globalVertBase = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION')?.getArray();
      const jointsAttr = prim.getAttribute('JOINTS_0')?.getArray();
      const weightsAttr = prim.getAttribute('WEIGHTS_0')?.getArray();
      const indices = prim.getIndices()?.getArray();
      if (!pos || !indices) continue;

      const vCount = pos.length / 3;
      const localToCanonical: number[] = new Array(vCount);

      for (let v = 0; v < vCount; v++) {
        const key = `${Math.round(pos[v * 3] * 2000)}_${Math.round(pos[v * 3 + 1] * 2000)}_${Math.round(pos[v * 3 + 2] * 2000)}`;
        let group = posToVerts.get(key);
        if (!group) {
          group = [globalVertBase + v];
          posToVerts.set(key, group);
        }
        localToCanonical[v] = group[0];
        if (!adj.has(group[0])) adj.set(group[0], new Set());

        if (jointsAttr && weightsAttr) {
          let hasTorso = false;
          let hasLimb = false;
          for (let k = 0; k < 4; k++) {
            const w = weightsAttr[v * 4 + k];
            const j = jointsAttr[v * 4 + k];
            if (w > 0.01) {
              if (torsoIndices.has(j)) hasTorso = true;
              if (limbIndices.has(j)) hasLimb = true;
            }
          }
          if (hasTorso && hasLimb) leakedVertices++;
        }
      }

      for (let i = 0; i < indices.length; i += 3) {
        const a = localToCanonical[indices[i]];
        const b = localToCanonical[indices[i + 1]];
        const c = localToCanonical[indices[i + 2]];
        adj.get(a)?.add(b);
        adj.get(a)?.add(c);
        adj.get(b)?.add(a);
        adj.get(b)?.add(c);
        adj.get(c)?.add(a);
        adj.get(c)?.add(b);
      }

      globalVertBase += vCount;
    }
  }

  const visited = new Set<number>();
  let islands = 0;
  for (const node of adj.keys()) {
    if (visited.has(node)) continue;
    islands++;
    const queue = [node];
    visited.add(node);
    while (queue.length > 0) {
      const cur = queue.pop()!;
      for (const nb of adj.get(cur) ?? []) {
        if (!visited.has(nb)) {
          visited.add(nb);
          queue.push(nb);
        }
      }
    }
  }

  return { islands, leakedVertices, jointNames };
}

describe('Part-Segmented Miniature 3D Engine & Extra-Accessory Detection', () => {
  it('separates head, torso, left/right arms, left/right legs, and crown antenna with independent part ratios', () => {
    const front = makeSegmentedBotFront({ withAntenna: true });
    const right = makeSideViewWithRearExtra('plain');

    const seg = segmentCharacterViews({ front, right }, { rigDensity: '13-bone' });
    expect(seg.hasSeparatedLimbs).toBe(true);

    const kinds = seg.summaries.map((s) => s.kind);
    expect(kinds).toContain('head');
    expect(kinds).toContain('torso');
    expect(kinds).toContain('armL');
    expect(kinds).toContain('armR');
    expect(kinds).toContain('legL');
    expect(kinds).toContain('legR');
    expect(kinds).toContain('antenna');

    const antenna = seg.summaries.find((s) => s.kind === 'antenna');
    expect(antenna?.isExtra).toBe(true);
    expect(antenna?.boneName).toBe('Head');

    const torso = seg.summaries.find((s) => s.kind === 'torso');
    const armL = seg.summaries.find((s) => s.kind === 'armL');
    expect(torso).toBeDefined();
    expect(armL).toBeDefined();
    expect(armL!.widthFrac).toBeLessThan(torso!.widthFrac * 0.7);
  });

  it('detects extra ears, rear backpack/tail, held props, and splits ink-seam touching arms', () => {
    // 1. Twin ears + rear backpack + held prop
    const frontEarsProp = makeSegmentedBotFront({ withEars: true, withRightProp: true });
    const sidePack = makeSideViewWithRearExtra('backpack');
    const segPack = segmentCharacterViews(
      { front: frontEarsProp, right: sidePack },
      { rigDensity: '13-bone' }
    );
    const packKinds = segPack.summaries.map((s) => s.kind);
    expect(packKinds).toContain('ears');
    expect(packKinds).toContain('backpack');
    expect(packKinds).toContain('prop');

    const prop = segPack.summaries.find((s) => s.kind === 'prop');
    const armR = segPack.summaries.find((s) => s.kind === 'armR');
    expect(prop?.isExtra).toBe(true);
    expect(prop?.boneName).toBe('ForearmR');
    expect(armR).toBeDefined();
    expect(armR!.widthFrac).toBeLessThan(0.24);

    // 2. Pet rear tail detection
    const frontEars = makeSegmentedBotFront({ withEars: true });
    const sideTail = makeSideViewWithRearExtra('tail');
    const segPet = segmentCharacterViews(
      { front: frontEars, right: sideTail },
      { archetype: 'pet', rigDensity: '11-bone' }
    );
    expect(segPet.summaries.some((s) => s.kind === 'tail' && s.isExtra)).toBe(true);

    // 3. Arms touching torso ribs with dark ink seam (zero air gap)
    const frontInkArms = makeSegmentedBotFront({ armsTouchingTorsoWithDarkSeam: true });
    const segInk = segmentCharacterViews({ front: frontInkArms });
    expect(segInk.hasSeparatedLimbs).toBe(true);
    expect(segInk.summaries.some((s) => s.kind === 'armL')).toBe(true);
    expect(segInk.summaries.some((s) => s.kind === 'armR')).toBe(true);
  });

  it('builds physically disconnected 3D miniature limb & extra islands with zero torso-to-limb weight leakage and stays under 500 KB', async () => {
    const front = makeSegmentedBotFront({ withAntenna: true });
    const right = makeSideViewWithRearExtra('backpack');
    const views = { front, right };

    // Verify sample character views also isolate cleanly
    const sampleSeg = segmentCharacterViews(createSampleViews());
    expect(sampleSeg.summaries.length).toBeGreaterThanOrEqual(4);

    const meshData = buildPartSegmentedMiniatureMesh(views, segmentCharacterViews(views), {
      jointNames: ['Hips', 'Torso', 'Head', 'ArmL', 'ForearmL', 'ArmR', 'ForearmR', 'LegL', 'ShinL', 'FootL', 'LegR', 'ShinR', 'FootR'],
    });
    expect(meshData.watertightScore).toBeGreaterThanOrEqual(98);

    const generated = await generateRiggedTemplateGlb(views, {
      name: 'ModularBot',
      sculptStyle: 'contour',
      rigDensity: '13-bone',
      quadSize: 64,
      enablePbrMaps: true,
      sculptOptions: { partSegmentation: true },
    });

    expect(generated.detectedParts?.length).toBeGreaterThanOrEqual(7);
    expect(generated.audit?.detectedParts?.length).toBeGreaterThanOrEqual(7);

    const opt = await optimizeGlbBytes(generated.glbBytes, { budgetKb: 500 });
    expect(opt.glbBytes.byteLength).toBeLessThanOrEqual(MAX_MOBILE_GLB_BYTES);
    expect(opt.stats.underLimit).toBe(true);

    const { islands, leakedVertices, jointNames } =
      await countPhysicalMeshIslandsAndWeightLeakage(generated.glbBytes);

    // Expect Head + Torso + ArmL + ArmR + LegL + LegR + Extras as physically separate sub-meshes
    expect(islands).toBeGreaterThanOrEqual(6);
    expect(leakedVertices).toBe(0);
    expect(jointNames).toContain('ForearmL');
    expect(generated.animations).toEqual(ALL_ANIMATION_NAMES);
  });
});
