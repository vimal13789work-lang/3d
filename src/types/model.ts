export type ViewSlot = 'front' | 'back' | 'left' | 'right' | 'threeQuarter';

export type GeneratorMode = 'template' | 'silhouette';

export type TemplateKind = 'blocky' | 'chibi' | 'bot';

export type SculptStyle = 'contour' | 'toy';

export type CharacterArchetype = 'humanoid' | 'pet' | 'drone';

export type RigDensity = '7-bone' | '11-bone';

export type ShaderStyle = 'pbr' | 'toon';

export type MattePreviewTheme = 'dark' | 'checker' | 'light';

export type AnimationName =
  | 'Idle'
  | 'Walk'
  | 'Jump'
  | 'Quirky'
  | 'Run'
  | 'Wave'
  | 'Dance'
  | 'Sit'
  | 'Sleep'
  | 'Victory'
  | 'Hurt';

export const ALL_ANIMATION_NAMES: AnimationName[] = [
  'Idle',
  'Walk',
  'Run',
  'Jump',
  'Quirky',
  'Wave',
  'Dance',
  'Sit',
  'Sleep',
  'Victory',
  'Hurt',
];

export interface CharacterProportionSliders {
  headScale: number; // 0.6 .. 1.6
  torsoWidth: number; // 0.7 .. 1.5
  limbLength: number; // 0.7 .. 1.5
}

export interface ViewImageData {
  slot: ViewSlot;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  previewUrl?: string;
}

export interface OptimizationStats {
  rawBytes: number;
  optimizedBytes: number;
  rawTriangles: number;
  optimizedTriangles: number;
  maxTextureSize: number;
  textureFormat: 'webp' | 'png';
  underLimit: boolean;
  meshoptApplied: boolean;
  textureBytes?: number;
  geometryBytes?: number;
  animationBytes?: number;
}

export interface GlbInspection {
  bytes: number;
  triangles: number;
  vertices: number;
  animations: string[];
  hasSkeleton: boolean;
  textureCount: number;
  textureBytes: number;
  geometryBytes: number;
}

export interface ModelVersionEntry {
  versionId: string;
  label: string;
  createdAt: number;
  optimizedBytes: number;
  optimizedTriangles: number;
  glbBytes: Uint8Array;
}

export interface ModelRecord {
  id: string;
  name: string;
  mode: GeneratorMode | 'uploaded' | 'preset';
  template?: TemplateKind;
  sculptStyle?: SculptStyle;
  archetype?: CharacterArchetype;
  rigDensity?: RigDensity;
  isPixelArt?: boolean;
  createdAt: number;
  rawBytes: number;
  optimizedBytes: number;
  rawTriangles: number;
  optimizedTriangles: number;
  hasSkeleton: boolean;
  animations: string[];
  glbBytes: Uint8Array;
  rawGlbBytes?: Uint8Array;
  previewDataUrl?: string;
  versions?: ModelVersionEntry[];
}

export const MAX_MOBILE_GLB_BYTES = 500 * 1024; // 512,000 bytes (500 KB)

export type BudgetPresetKb = 150 | 500 | 1536;
