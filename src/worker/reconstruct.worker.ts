import * as ort from 'onnxruntime-web';
import { HALF_EXTENT, reconstruct } from '../engine/reconstruct';
import { createTripoMapper, normaliseDensity, sampleTriplane } from '../engine/triplane';
import type { ViewFrame } from '../engine/views';
import { IMAGE_SIZE } from '../engine/views';
import type { WorkerRequest, WorkerResponse } from '../types';

// The WebGPU runtime is about 29 MB, over Cloudflare's 25 MiB per-file limit, so it is loaded
// from a CDN on first use. The version must always match the installed package.
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ort.env.versions.web}/dist/`;

const send = (message: WorkerResponse, transfer: Transferable[] = []) =>
  (self as unknown as Worker).postMessage(message, transfer);
const progress = (stage: string, percent: number) => send({ type: 'progress', stage, percent });

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const { params, triplaneBuffer, decoderBuffer } = event.data;
  const startTime = performance.now();
  try {
    const hybrid = params.mode === 'hybrid_triposr';
    if (hybrid && (!triplaneBuffer || !decoderBuffer)) {
      throw new Error('Hybrid mode needs both triplane.onnx and decoder.onnx.');
    }
    const mesh = await reconstruct(
      params.views,
      params,
      progress,
      hybrid
        ? (field, frames) => refineWithTripo(field, frames, params.resolution, triplaneBuffer!, decoderBuffer!)
        : undefined
    );
    send({ type: 'result', mesh, elapsedMs: performance.now() - startTime }, [
      mesh.positions.buffer,
      mesh.normals.buffer,
      mesh.colors.buffer,
      mesh.indices.buffer,
      mesh.uvs.buffer,
      mesh.texture.data.buffer,
    ]);
  } catch (err) {
    send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};

async function detectProvider(): Promise<'webgpu' | 'wasm'> {
  try {
    const adapter = await (navigator as any).gpu?.requestAdapter();
    send({ type: 'device', provider: adapter ? 'webgpu' : 'wasm', hasF16: !!adapter?.features.has('shader-f16') });
    return adapter ? 'webgpu' : 'wasm';
  } catch {
    send({ type: 'device', provider: 'wasm', hasF16: false });
    return 'wasm';
  }
}

/** Lets the AI carve details inside the shape that the photos allow. */
async function refineWithTripo(
  field: Float32Array,
  frames: ViewFrame[],
  M: number,
  triplaneBuffer: ArrayBuffer,
  decoderBuffer: ArrayBuffer
): Promise<void> {
  const front = frames.find((f) => f.view.id === 'front') ?? frames[0];
  const provider = await detectProvider();
  const options: ort.InferenceSession.SessionOptions = {
    executionProviders: provider === 'webgpu' ? ['webgpu', 'wasm'] : ['wasm'],
    graphOptimizationLevel: 'all',
  };

  progress('Loading AI models...', 30);
  const encoder = await ort.InferenceSession.create(triplaneBuffer, options);
  const decoder = await ort.InferenceSession.create(decoderBuffer, options);

  progress('AI is studying the front photo...', 45);
  const input = new ort.Tensor('float32', front.view.tensorCHW, [1, 3, IMAGE_SIZE, IMAGE_SIZE]);
  const encoded = (await encoder.run({ [encoder.inputNames[0]]: input }))[encoder.outputNames[0]];
  const planes = encoded.data as Float32Array;
  const [C, H, W] = encoded.dims.slice(-3);

  const active: number[] = [];
  for (let i = 0; i < field.length; i++) if (field[i] > 0) active.push(i);

  const outputName =
    decoder.outputNames.find((n: string) => /density|sigma/i.test(n)) ?? decoder.outputNames[0];
  const density = new Float32Array(active.length);
  const toTripo = createTripoMapper(front);
  const point = new Float32Array(3);
  const step = (2 * HALF_EXTENT) / (M - 1);
  const batch = 16384;

  for (let start = 0; start < active.length; start += batch) {
    const size = Math.min(batch, active.length - start);
    const features = new Float32Array(size * 3 * C);
    for (let j = 0; j < size; j++) {
      const i = active[start + j];
      toTripo(
        (i % M) * step - HALF_EXTENT,
        (Math.floor(i / M) % M) * step - HALF_EXTENT,
        Math.floor(i / (M * M)) * step - HALF_EXTENT,
        point
      );
      sampleTriplane(planes, C, H, W, point, features, j * 3 * C);
    }
    const query = new ort.Tensor('float32', features, [size, 3 * C]);
    const output = (await decoder.run({ [decoder.inputNames[0]]: query }))[outputName];
    const values = output.data as Float32Array;
    const width = values.length / size; // some exports return density and colour together
    for (let j = 0; j < size; j++) density[start + j] = values[j * width];
    progress('AI is carving the shape...', 55 + Math.round(((start + size) / active.length) * 28));
  }

  normaliseDensity(density);
  for (let j = 0; j < active.length; j++) {
    const i = active[j];
    field[i] = Math.min(field[i], Math.max(-4, Math.min(4, density[j])) * step);
  }
  await encoder.release();
  await decoder.release();
}
