export type ViewSlot = 'front' | 'back' | 'left' | 'right' | 'threeQuarter';

export type GeneratorMode = 'template' | 'silhouette';

export type TemplateKind = 'blocky' | 'chibi' | 'bot';

export type AnimationName = 'Idle' | 'Walk' | 'Jump' | 'Quirky';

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
}

export interface GlbInspection {
  bytes: number;
  triangles: number;
  vertices: number;
  animations: string[];
  hasSkeleton: boolean;
  textureCount: number;
}

export interface ModelRecord {
  id: string;
  name: string;
  mode: GeneratorMode | 'uploaded' | 'preset';
  template?: TemplateKind;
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
}

export const MAX_MOBILE_GLB_BYTES = 500 * 1024; // 512,000 bytes (500 KB)
