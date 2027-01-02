export type ViewId = 'front' | 'right' | 'back' | 'left' | 'three_quarter';

export interface ViewConfig {
  id: ViewId;
  label: string;
  defaultYaw: number;
}

export const VIEW_CONFIGS: Record<ViewId, ViewConfig> = {
  front: { id: 'front', label: 'Front', defaultYaw: 0 },
  right: { id: 'right', label: 'Right Side', defaultYaw: Math.PI / 2 },
  back: { id: 'back', label: 'Back', defaultYaw: Math.PI },
  left: { id: 'left', label: 'Left Side', defaultYaw: (3 * Math.PI) / 2 },
  three_quarter: { id: 'three_quarter', label: 'Three Quarter', defaultYaw: Math.PI / 4 },
};

export interface PreparedView {
  id: ViewId;
  yaw: number;
  tensorCHW: Float32Array; // length 3 * 512 * 512
  rgb: Float32Array;       // length 512 * 512 * 3
  alpha: Float32Array;     // length 512 * 512
  previewUrl: string;
}

export type ReconstructionMode = 'visual_hull' | 'hybrid_triposr';

export type ResolutionGrid = 64 | 96 | 128 | 160;

/** The part of a prepared photo that the engine needs. */
export type EngineView = Pick<PreparedView, 'id' | 'yaw' | 'rgb' | 'alpha' | 'tensorCHW'>;

export interface ReconstructionParams {
  mode: ReconstructionMode;
  views: EngineView[];
  resolution: ResolutionGrid;
  alphaThreshold: number; // 0.1 .. 0.8
  minHits: number;        // 0 = automatic, otherwise 1 .. 5
  roundness: number;      // 0.2 (boxy) .. 1 (round)
  smoothPasses: number;   // 0 .. 2
}

export interface MeshData {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array; // linear RGB
  indices: Uint32Array;
}

export interface WorkerRequest {
  type: 'reconstruct';
  params: ReconstructionParams;
  triplaneBuffer?: ArrayBuffer;
  decoderBuffer?: ArrayBuffer;
}

export type WorkerResponse =
  | { type: 'progress'; stage: string; percent: number }
  | { type: 'device'; provider: 'webgpu' | 'wasm'; hasF16: boolean }
  | { type: 'result'; mesh: MeshData; elapsedMs: number }
  | { type: 'error'; message: string };
