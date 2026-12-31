export type ViewSlot = 'front' | 'back' | 'left' | 'right' | 'threeQuarter' | 'top';

export type GeneratorMode = 'template' | 'silhouette';

export type TemplateKind = 'blocky' | 'chibi' | 'bot';

export type SculptStyle = 'contour' | 'toy';

export type CharacterArchetype = 'humanoid' | 'pet' | 'drone';

export type RigDensity = '7-bone' | '11-bone' | '13-bone';

export type ShaderStyle = 'pbr' | 'toon';

export type MattePreviewTheme = 'dark' | 'checker' | 'light';

export type AnimationName =
  | 'Idle'
  | 'Walk'
  | 'Run'
  | 'Jump'
  | 'Quirky'
  | 'Wave'
  | 'Dance'
  | 'Sit'
  | 'Sleep'
  | 'Victory'
  | 'Hurt'
  | 'Attack'
  | 'Crouch'
  | 'SpinDash';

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
  'Attack',
  'Crouch',
  'SpinDash',
];

export interface CharacterProportionSliders {
  headScale: number; // 0.6 .. 1.6
  torsoWidth: number; // 0.7 .. 1.5
  limbLength: number; // 0.7 .. 1.5
}

export type DetectedPartKind =
  | 'head'
  | 'torso'
  | 'armL'
  | 'armR'
  | 'legL'
  | 'legR'
  | 'antenna'
  | 'ears'
  | 'hat'
  | 'backpack'
  | 'cape'
  | 'pauldrons'
  | 'tail'
  | 'skirt'
  | 'prop';

export interface DetectedPartSummary {
  id: string;
  kind: DetectedPartKind;
  label: string;
  isExtra: boolean;
  boneName: string;
  widthFrac: number;
  heightFrac: number;
  depthFrac: number;
  aspectRatio: number;
  boundsUv: { u0: number; u1: number; v0: number; v1: number };
}

export interface EngineSculptOptions {
  voxelResolution?: number; // 18 .. 36 (default 28)
  taubinSmoothing?: boolean; // zero-shrinkage alternating lambda/mu passes
  holeFill?: boolean; // morphological closing on masks
  ellipticity?: number; // 0 .. 1 cross-section cylindrical rounding
  depthEmboss?: number; // 0 .. 1 diffuse-luminance relief embossing
  enforceSymmetry?: boolean; // bilateral X symmetry average
  flatFootSole?: boolean; // ground sole flattening
  trenchCarving?: boolean; // interior dark-stroke arm/leg separation carving
  partSegmentation?: boolean; // true modular part-wise miniature sculpting (default true)
  autoWhiteBalance?: boolean;
  defringeBorders?: boolean;
  removeEnclosedHoles?: boolean;
  sharpenAmount?: number; // 0 .. 1
  bakeOutlineInk?: boolean;
  bakeAmbientOcclusion?: boolean;
  packOrmTexture?: boolean;
  enableClearcoat?: boolean;
  doubleSided?: boolean;
  smoothSkinWeights?: boolean;
  squashStretch?: boolean;
  enableMorphTargets?: boolean;
  variantSeed?: number;
  partOverrides?: Record<string, { scale: number; enabled: boolean }>;
}

export interface ModelAuditReport {
  triangles: number;
  vertices: number;
  boneCount: number;
  hasSockets: boolean;
  weightCoveragePct: number;
  watertightScore: number;
  bounds: [number, number, number];
  animations: string[];
  budgetPass: boolean;
  notes: string[];
  detectedParts?: DetectedPartSummary[];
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
  palette?: string[];
  tags?: string[];
  favorite?: boolean;
  audit?: ModelAuditReport;
  detectedParts?: DetectedPartSummary[];
}

export const MAX_MOBILE_GLB_BYTES = 500 * 1024; // 512,000 bytes (500 KB)

export type BudgetPresetKb = 150 | 500 | 1536;
