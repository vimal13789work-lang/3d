import * as ort from 'onnxruntime-web';
import { sampleTriplaneBilinear } from '../triplane';

// Force single-threaded WASM (~6 MB) to stay well under Cloudflare Workers 25 MiB asset limit
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/';

self.onmessage = async (event: MessageEvent) => {
  const msg = event.data;
  if (!msg || msg.type !== 'reconstruct') return;

  const startTime = performance.now();
  const { mode, views, resolution, alphaThreshold, minHits, isoLevel } = msg.params;
  const triplaneBuffer = msg.triplaneBuffer;
  const decoderBuffer = msg.decoderBuffer;

  const M = resolution;
  const halfExtent = 0.5;
  const totalVoxels = M * M * M;
  const density = new Float32Array(totalVoxels);
  density.fill(-10.0);

  try {
    postMessage({ type: 'progress', stage: 'Detecting execution provider...', percent: 5 });

    let provider: 'webgpu' | 'wasm' = 'wasm';
    let hasF16 = false;

    if ('gpu' in navigator && (navigator as any).gpu) {
      try {
        const adapter = await (navigator as any).gpu.requestAdapter();
        if (adapter) {
          hasF16 = adapter.features.has('shader-f16');
          provider = 'webgpu';
        }
      } catch {
        provider = 'wasm';
      }
    }

    postMessage({ type: 'device', provider, hasF16 });
    postMessage({ type: 'progress', stage: 'Running visual hull voxel gating...', percent: 15 });

    const hullAlpha = new Float32Array(totalVoxels);
    let activeCount = 0;

    for (let iz = 0; iz < M; iz++) {
      const z = -halfExtent + (iz / (M - 1)) * (2 * halfExtent);
      for (let iy = 0; iy < M; iy++) {
        const y = -halfExtent + (iy / (M - 1)) * (2 * halfExtent);
        for (let ix = 0; ix < M; ix++) {
          const x = -halfExtent + (ix / (M - 1)) * (2 * halfExtent);
          const idx = (iz * M + iy) * M + ix;

          let hits = 0;
          let alphaSum = 0;

          for (const view of views) {
            const cosY = Math.cos(view.yaw);
            const sinY = Math.sin(view.yaw);
            const rx = x * cosY - z * sinY;

            const u = Math.round(((rx / (2 * halfExtent) + 0.5) * 0.85 + 0.075) * 511);
            const v = Math.round(((0.5 - y / (2 * halfExtent)) * 0.85 + 0.075) * 511);

            if (u >= 0 && u < 512 && v >= 0 && v < 512) {
              const a = view.alpha[v * 512 + u];
              if (a >= alphaThreshold) {
                hits++;
                alphaSum += a;
              }
            }
          }

          if (hits >= minHits) {
            hullAlpha[idx] = alphaSum / hits;
            activeCount++;
          } else {
            hullAlpha[idx] = 0;
          }
        }
      }
    }

    if (mode === 'visual_hull') {
      postMessage({ type: 'progress', stage: 'Finalizing visual hull mesh grid...', percent: 85 });
      for (let i = 0; i < totalVoxels; i++) {
        if (hullAlpha[i] > 0) {
          density[i] = hullAlpha[i] - isoLevel;
        } else {
          density[i] = -10.0;
        }
      }

      const elapsedMs = performance.now() - startTime;
      postMessage({
        type: 'result',
        density,
        resolution: M,
        halfExtent,
        activeVoxels: activeCount,
        elapsedMs,
      });
      return;
    }

    if (!triplaneBuffer || !decoderBuffer) {
      throw new Error('Triplane and decoder ONNX model buffers are required for hybrid_triposr mode.');
    }

    postMessage({ type: 'progress', stage: 'Loading ONNX inference sessions...', percent: 30 });

    const executionProviders = provider === 'webgpu' ? ['webgpu', 'wasm'] : ['wasm'];
    const sessionOptions: ort.InferenceSession.SessionOptions = {
      executionProviders: executionProviders as any,
      graphOptimizationLevel: 'all',
    };

    const triplaneSession = await ort.InferenceSession.create(triplaneBuffer, sessionOptions);
    const decoderSession = await ort.InferenceSession.create(decoderBuffer, sessionOptions);

    postMessage({ type: 'progress', stage: 'Running TripoSR encoder on front view...', percent: 45 });

    const frontView = views.find((v: any) => v.id === 'front') || views[0];
    const inputTensorName = triplaneSession.inputNames[0] || 'input';
    
    const tensorData = frontView.tensorCHW;
    const inputTensor = new ort.Tensor('float32', tensorData, [1, 3, 512, 512]);

    const triplaneResults = await triplaneSession.run({ [inputTensorName]: inputTensor });
    const triplaneOutputName = triplaneSession.outputNames[0];
    const triplaneTensor = triplaneResults[triplaneOutputName];
    const triplanes = triplaneTensor.data as Float32Array;

    const triplaneDims = triplaneTensor.dims;
    const C = triplaneDims[2] || 40;
    const H = triplaneDims[3] || 64;
    const W = triplaneDims[4] || 64;

    postMessage({ type: 'progress', stage: 'Evaluating batched TripoSR decoder on active voxels...', percent: 60 });

    const activeIndices: number[] = [];
    for (let i = 0; i < totalVoxels; i++) {
      if (hullAlpha[i] > 0) {
        activeIndices.push(i);
      }
    }

    const batchSize = 16384;
    const numBatches = Math.ceil(activeIndices.length / batchSize);
    const decoderInputName = decoderSession.inputNames[0];
    const densityOutputIdx = decoderSession.outputNames.findIndex((n: string) => n.toLowerCase().includes('density') || n.toLowerCase().includes('sigma')) !== -1 
      ? decoderSession.outputNames.findIndex((n: string) => n.toLowerCase().includes('density') || n.toLowerCase().includes('sigma'))
      : 0;
    const densityOutputName = decoderSession.outputNames[densityOutputIdx] || decoderSession.outputNames[0];

    for (let b = 0; b < numBatches; b++) {
      const start = b * batchSize;
      const end = Math.min(activeIndices.length, start + batchSize);
      const currentBatchSize = end - start;

      const batchFeatures = new Float32Array(currentBatchSize * 3 * C);

      for (let j = 0; j < currentBatchSize; j++) {
        const idx = activeIndices[start + j];
        const iz = Math.floor(idx / (M * M));
        const rem = idx % (M * M);
        const iy = Math.floor(rem / M);
        const ix = rem % M;

        const x = -halfExtent + (ix / (M - 1)) * (2 * halfExtent);
        const y = -halfExtent + (iy / (M - 1)) * (2 * halfExtent);
        const z = -halfExtent + (iz / (M - 1)) * (2 * halfExtent);

        sampleTriplaneBilinear(triplanes, C, H, W, x, y, z, halfExtent, batchFeatures, j * 3 * C);
      }

      const queryTensor = new ort.Tensor('float32', batchFeatures, [currentBatchSize, 3 * C]);
      const decoderResults = await decoderSession.run({ [decoderInputName]: queryTensor });
      const densityTensor = decoderResults[densityOutputName];
      const densityValues = densityTensor.data as Float32Array;

      for (let j = 0; j < currentBatchSize; j++) {
        const idx = activeIndices[start + j];
        const rawDensity = densityValues[j];
        density[idx] = hullAlpha[idx] > 0 ? (rawDensity - isoLevel) : -10.0;
      }

      const pct = 60 + Math.round((b / numBatches) * 25);
      postMessage({ type: 'progress', stage: `Decoding batch ${b + 1}/${numBatches}...`, percent: pct });
    }

    const elapsedMs = performance.now() - startTime;
    postMessage({
      type: 'result',
      density,
      resolution: M,
      halfExtent,
      activeVoxels: activeIndices.length,
      elapsedMs,
    });
  } catch (err: any) {
    postMessage({ type: 'error', message: err.message || String(err) });
  }
};
