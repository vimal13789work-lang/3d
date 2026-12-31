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

export type ResolutionGrid = 64 | 80 | 96 | 112;

export interface ReconstructionParams {
  mode: ReconstructionMode;
  views: PreparedView[];
  resolution: ResolutionGrid;
  alphaThreshold: number; // 0.1 .. 0.8
  minHits: number;        // 1 .. views.length
  isoLevel: number;       // e.g. 0.0 or 0.5
  smoothPasses: number;   // 0 .. 3
  triplaneModel?: ArrayBuffer;
  decoderModel?: ArrayBuffer;
}

export type WorkerRequest =
  | {
      type: 'reconstruct';
      params: {
        mode: ReconstructionMode;
        views: {
          id: ViewId;
          yaw: number;
          tensorCHW: Float32Array;
          alpha: Float32Array;
          rgb: Float32Array;
        }[];
        resolution: ResolutionGrid;
        alphaThreshold: number;
        minHits: number;
        isoLevel: number;
        smoothPasses: number;
      };
      triplaneBuffer?: ArrayBuffer;
      decoderBuffer?: ArrayBuffer;
    }
  | {
      type: 'cancel';
    };

export type WorkerResponse =
  | { type: 'progress'; stage: string; percent: number }
  | { type: 'device'; provider: 'webgpu' | 'wasm'; hasF16: boolean }
  | {
      type: 'result';
      density: Float32Array;
      resolution: number;
      halfExtent: number;
      activeVoxels: number;
      elapsedMs: number;
    }
  | { type: 'error'; message: string };
