import type { EngineView, MeshData } from '../types';
import { buildShapeField, FieldOptions } from './field';
import { extractSurface } from './mesh';
import { paintSurface } from './paint';
import { buildFrames, ViewFrame } from './views';

export interface EngineOptions extends Omit<FieldOptions, 'halfExtent'> {
  smoothPasses: number;
}

export const HALF_EXTENT = 0.5;

/** Photos in, painted mesh out. `refine` may reshape the field before the surface is cut. */
export async function reconstruct(
  views: EngineView[],
  options: EngineOptions,
  onProgress: (stage: string, percent: number) => void = () => {},
  refine?: (field: Float32Array, frames: ViewFrame[]) => Promise<void>
): Promise<MeshData> {
  const M = options.resolution;
  onProgress('Matching photo sizes...', 10);
  const frames = buildFrames(views, options.alphaThreshold);
  onProgress('Shaping the body...', 20);
  const field = buildShapeField(frames, { ...options, halfExtent: HALF_EXTENT });
  if (refine) await refine(field, frames);
  onProgress('Building a smooth surface...', 85);
  const mesh = extractSurface(field, M, HALF_EXTENT, options.smoothPasses);
  onProgress('Painting colours...', 93);
  const colors = paintSurface(mesh, frames, (2 * HALF_EXTENT) / (M - 1));
  return { ...mesh, colors };
}
