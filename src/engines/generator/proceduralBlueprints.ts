import type {
  CharacterArchetype,
  RigDensity,
  TemplateKind,
  ViewImageData,
  ViewSlot,
} from '../../types/model';

export type ProceduralBlueprintId = 'mech' | 'fox' | 'slime' | 'knight' | 'ghost';

export interface ProceduralBlueprintMeta {
  id: ProceduralBlueprintId;
  label: string;
  tagline: string;
  archetype: CharacterArchetype;
  template: TemplateKind;
  rigDensity: RigDensity;
  accentHex: string;
}

export const PROCEDURAL_BLUEPRINTS: ProceduralBlueprintMeta[] = [
  {
    id: 'mech',
    label: 'Cyber Mech',
    tagline: 'armored visor bot with chest reactor & heavy boots',
    archetype: 'humanoid',
    template: 'bot',
    rigDensity: '13-bone',
    accentHex: '#38bdf8',
  },
  {
    id: 'fox',
    label: 'Pixel Fox',
    tagline: 'orange voxel creature with pointed ears & bushy tail',
    archetype: 'pet',
    template: 'chibi',
    rigDensity: '11-bone',
    accentHex: '#f97316',
  },
  {
    id: 'slime',
    label: 'Emerald Slime',
    tagline: 'translucent crystal-core blob drifter with twin eyes',
    archetype: 'drone',
    template: 'chibi',
    rigDensity: '7-bone',
    accentHex: '#10b981',
  },
  {
    id: 'knight',
    label: 'Royal Knight',
    tagline: 'azure plumed helm, gold pauldrons & cape silhouette',
    archetype: 'humanoid',
    template: 'blocky',
    rigDensity: '13-bone',
    accentHex: '#eab308',
  },
  {
    id: 'ghost',
    label: 'Neon Ghost',
    tagline: 'violet spectral drifter with glowing cyan eyes',
    archetype: 'drone',
    template: 'chibi',
    rigDensity: '7-bone',
    accentHex: '#a855f7',
  },
];

function paintBlueprintSlot(
  id: ProceduralBlueprintId,
  slot: ViewSlot,
  size = 96,
  seed = 1
): ViewImageData {
  const rgba = new Uint8ClampedArray(size * size * 4);
  const hueOffset = ((seed % 7) - 3) * 8;
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

  const setPx = (x: number, y: number, r: number, g: number, b: number, a = 255) => {
    if (x < 0 || x >= size || y < 0 || y >= size) return;
    const i = (y * size + x) * 4;
    rgba[i] = clamp(r + hueOffset);
    rgba[i + 1] = clamp(g);
    rgba[i + 2] = clamp(b - hueOffset * 0.5);
    rgba[i + 3] = a;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = x / size;
      const ny = y / size;

      if (id === 'mech') {
        const isSide = slot === 'left' || slot === 'right';
        const isTop = slot === 'top';
        if (isTop) {
          const dx = (nx - 0.5) / 0.34;
          const dy = (ny - 0.5) / 0.28;
          if (dx * dx + dy * dy <= 1) {
            setPx(x, y, 220, 48, 54);
          }
          continue;
        }
        const hRx = isSide ? 0.23 : 0.28;
        const inHead = Math.pow((nx - 0.5) / hRx, 2) + Math.pow((ny - 0.27) / 0.17, 2) <= 1;
        const inAntenna = Math.abs(nx - 0.5) <= 0.025 && ny >= 0.06 && ny <= 0.12;
        const tRx = isSide ? 0.19 : 0.25;
        const inTorso = Math.pow((nx - 0.5) / tRx, 2) + Math.pow((ny - 0.59) / 0.16, 2) <= 1;
        const inArm =
          !isSide &&
          ny >= 0.48 &&
          ny <= 0.72 &&
          (Math.abs(nx - 0.2) <= 0.06 || Math.abs(nx - 0.8) <= 0.06);
        const inLeg =
          ny >= 0.74 &&
          ny <= 0.93 &&
          (isSide ? Math.abs(nx - 0.5) <= 0.12 : Math.abs(nx - 0.37) <= 0.08 || Math.abs(nx - 0.63) <= 0.08);

        if (inAntenna) {
          setPx(x, y, 120, 235, 255);
        } else if (inHead) {
          if (slot === 'front' && ny >= 0.22 && ny <= 0.33 && nx >= 0.33 && nx <= 0.67) {
            const isEye =
              (nx >= 0.38 && nx <= 0.44 && ny >= 0.25 && ny <= 0.3) ||
              (nx >= 0.56 && nx <= 0.62 && ny >= 0.25 && ny <= 0.3);
            setPx(x, y, isEye ? 110 : 18, isEye ? 240 : 26, isEye ? 255 : 42);
          } else {
            setPx(x, y, 205, 42, 48);
          }
        } else if (inTorso || inArm) {
          const core = slot === 'front' && Math.hypot(nx - 0.5, ny - 0.58) <= 0.07;
          setPx(x, y, core ? 120 : 178, core ? 242 : 34, core ? 255 : 40);
        } else if (inLeg) {
          setPx(x, y, ny >= 0.86 ? 218 : 72, ny >= 0.86 ? 172 : 76, ny >= 0.86 ? 68 : 92);
        }
      } else if (id === 'fox') {
        const isSide = slot === 'left' || slot === 'right';
        if (slot === 'top') {
          if (Math.hypot((nx - 0.5) / 0.28, (ny - 0.5) / 0.36) <= 1) setPx(x, y, 242, 122, 34);
          continue;
        }
        const inEarL = !isSide && nx >= 0.24 && nx <= 0.38 && ny >= 0.12 && ny <= 0.28 && ny >= 0.12 + Math.abs(nx - 0.31) * 1.1;
        const inEarR = !isSide && nx >= 0.62 && nx <= 0.76 && ny >= 0.12 && ny <= 0.28 && ny >= 0.12 + Math.abs(nx - 0.69) * 1.1;
        const inHead = Math.pow((nx - 0.5) / (isSide ? 0.24 : 0.27), 2) + Math.pow((ny - 0.34) / 0.17, 2) <= 1;
        const inBody = Math.pow((nx - 0.5) / (isSide ? 0.22 : 0.21), 2) + Math.pow((ny - 0.64) / 0.18, 2) <= 1;
        const inTail =
          (slot === 'back' || isSide) &&
          Math.pow((nx - (slot === 'left' ? 0.74 : slot === 'right' ? 0.26 : 0.68)) / 0.16, 2) +
            Math.pow((ny - 0.68) / 0.15, 2) <=
            1;
        const inLegs = ny >= 0.78 && ny <= 0.93 && (isSide ? Math.abs(nx - 0.5) <= 0.11 : Math.abs(nx - 0.39) <= 0.07 || Math.abs(nx - 0.61) <= 0.07);

        if (inEarL || inEarR) {
          setPx(x, y, 52, 34, 28);
        } else if (inHead) {
          const isEye =
            slot === 'front' &&
            ((Math.hypot(nx - 0.4, ny - 0.33) <= 0.032) || (Math.hypot(nx - 0.6, ny - 0.33) <= 0.032));
          const isCheek = slot === 'front' && ny >= 0.38;
          if (isEye) setPx(x, y, 22, 24, 30);
          else if (isCheek) setPx(x, y, 250, 244, 232);
          else setPx(x, y, 242, 120, 32);
        } else if (inBody) {
          const belly = slot === 'front' && Math.abs(nx - 0.5) <= 0.1;
          setPx(x, y, belly ? 250 : 230, belly ? 242 : 108, belly ? 230 : 28);
        } else if (inTail) {
          const tip = ny <= 0.58;
          setPx(x, y, tip ? 252 : 236, tip ? 248 : 114, tip ? 242 : 34);
        } else if (inLegs) {
          setPx(x, y, 48, 36, 36);
        }
      } else if (id === 'slime') {
        if (slot === 'top') {
          if (Math.hypot(nx - 0.5, ny - 0.5) <= 0.33) setPx(x, y, 26, 208, 132);
          continue;
        }
        const blob =
          Math.pow((nx - 0.5) / 0.34, 2) + Math.pow((ny - 0.56) / 0.32, 2) <= 1 &&
          ny <= 0.88;
        if (blob) {
          const eye =
            slot === 'front' &&
            (Math.hypot(nx - 0.41, ny - 0.5) <= 0.04 || Math.hypot(nx - 0.59, ny - 0.5) <= 0.04);
          const core = Math.hypot(nx - 0.5, ny - 0.62) <= 0.11;
          if (eye) setPx(x, y, 16, 28, 32);
          else if (core) setPx(x, y, 110, 255, 210);
          else setPx(x, y, 22, 188, 118);
        }
      } else if (id === 'knight') {
        const isSide = slot === 'left' || slot === 'right';
        if (slot === 'top') {
          if (Math.hypot(nx - 0.5, ny - 0.5) <= 0.32) setPx(x, y, 228, 178, 54);
          continue;
        }
        const inPlume = Math.abs(nx - 0.5) <= 0.07 && ny >= 0.05 && ny <= 0.16;
        const inHelm = Math.pow((nx - 0.5) / (isSide ? 0.21 : 0.23), 2) + Math.pow((ny - 0.27) / 0.15, 2) <= 1;
        const inArmor = Math.abs(nx - 0.5) <= (isSide ? 0.17 : 0.24) && ny >= 0.43 && ny <= 0.72;
        const inPauldrons = !isSide && ny >= 0.43 && ny <= 0.56 && (Math.abs(nx - 0.21) <= 0.08 || Math.abs(nx - 0.79) <= 0.08);
        const inArms = !isSide && ny >= 0.55 && ny <= 0.74 && (Math.abs(nx - 0.19) <= 0.05 || Math.abs(nx - 0.81) <= 0.05);
        const inGreaves = ny >= 0.73 && ny <= 0.93 && (isSide ? Math.abs(nx - 0.5) <= 0.11 : Math.abs(nx - 0.37) <= 0.08 || Math.abs(nx - 0.63) <= 0.08);

        if (inPlume) setPx(x, y, 224, 52, 68);
        else if (inHelm) {
          const slit = slot === 'front' && ny >= 0.25 && ny <= 0.29 && Math.abs(nx - 0.5) <= 0.14;
          setPx(x, y, slit ? 24 : 185, slit ? 225 : 196, slit ? 255 : 212);
        } else if (inPauldrons) {
          setPx(x, y, 228, 178, 54);
        } else if (inArmor) {
          const crest = slot === 'front' && Math.abs(nx - 0.5) <= 0.09 && ny >= 0.48 && ny <= 0.63;
          setPx(x, y, crest ? 235 : 44, crest ? 185 : 88, crest ? 64 : 188);
        } else if (inArms || inGreaves) {
          setPx(x, y, 148, 160, 178);
        }
      } else if (id === 'ghost') {
        if (slot === 'top') {
          if (Math.hypot(nx - 0.5, ny - 0.5) <= 0.3) setPx(x, y, 162, 92, 248);
          continue;
        }
        const wave = 0.84 + Math.sin(nx * Math.PI * 6) * 0.05;
        const hood = Math.hypot((nx - 0.5) / 0.27, (ny - 0.38) / 0.24) <= 1;
        const skirt = Math.abs(nx - 0.5) <= 0.27 && ny >= 0.38 && ny <= wave;
        if (hood || skirt) {
          const eye =
            slot === 'front' &&
            (Math.hypot(nx - 0.42, ny - 0.36) <= 0.042 || Math.hypot(nx - 0.58, ny - 0.36) <= 0.042);
          if (eye) setPx(x, y, 102, 248, 255);
          else setPx(x, y, 148, 82, 242);
        }
      }
    }
  }

  return { slot, width: size, height: size, rgba };
}

export function buildProceduralBlueprint(
  id: ProceduralBlueprintId,
  seed = 1
): {
  meta: ProceduralBlueprintMeta;
  name: string;
  views: Partial<Record<ViewSlot, ViewImageData>>;
} {
  const meta = PROCEDURAL_BLUEPRINTS.find((b) => b.id === id) ?? PROCEDURAL_BLUEPRINTS[0];
  const slots: ViewSlot[] = ['front', 'back', 'left', 'right', 'top'];
  const views: Partial<Record<ViewSlot, ViewImageData>> = {};
  for (const slot of slots) {
    views[slot] = paintBlueprintSlot(meta.id, slot, 96, seed);
  }
  return {
    meta,
    name: seed > 1 ? `${meta.label} #${seed}` : meta.label,
    views,
  };
}
