import { ViewId, VIEW_CONFIGS, PreparedView } from './types';
import { computeAlpha } from './engine/cutout';
import { IMAGE_SIZE } from './engine/views';

/** Phone photos are far larger than needed; this keeps memory use low. */
const MAX_SOURCE = 1280;

export async function preprocessImage(
  source: File | HTMLCanvasElement,
  id: ViewId,
  bgTolerance = 0.12
): Promise<PreparedView> {
  const img = source instanceof File ? await loadImage(source) : source;
  const shrink = Math.min(1, MAX_SOURCE / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * shrink));
  const h = Math.max(1, Math.round(img.height * shrink));

  const work = createCanvas(w, h);
  work.drawImage(img, 0, 0, w, h);
  const pixels = work.getImageData(0, 0, w, h);
  const cutout = computeAlpha(pixels.data, w, h, bgTolerance);

  let x0 = w, x1 = -1, y0 = h, y1 = -1;
  for (let i = 0; i < w * h; i++) {
    pixels.data[i * 4 + 3] = Math.round(cutout[i] * 255);
    if (cutout[i] <= 0.15) continue;
    const x = i % w;
    const y = Math.floor(i / w);
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (x1 < 0) {
    throw new Error('No character found. Try a lower Background Tolerance or a plainer background.');
  }
  work.putImageData(pixels, 0, 0);

  const S = IMAGE_SIZE;
  const boxW = x1 - x0 + 1;
  const boxH = y1 - y0 + 1;
  const scale = (0.85 * S) / Math.max(boxW, boxH);
  const output = createCanvas(S, S);
  output.imageSmoothingQuality = 'high';
  output.drawImage(
    work.canvas,
    x0, y0, boxW, boxH,
    (S - boxW * scale) / 2, (S - boxH * scale) / 2, boxW * scale, boxH * scale
  );
  const final = output.getImageData(0, 0, S, S).data;

  const tensorCHW = new Float32Array(3 * S * S);
  const rgb = new Float32Array(3 * S * S);
  const alpha = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++) {
    const a = final[i * 4 + 3] / 255;
    alpha[i] = a;
    for (let c = 0; c < 3; c++) {
      const value = final[i * 4 + c] / 255;
      rgb[i * 3 + c] = value;
      tensorCHW[c * S * S + i] = value * a + 0.5 * (1 - a); // the AI expects a grey background
    }
  }

  return {
    id,
    yaw: VIEW_CONFIGS[id].defaultYaw,
    tensorCHW,
    rgb,
    alpha,
    previewUrl: output.canvas.toDataURL('image/png'),
  };
}

export async function loadImage(file: File): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } catch {
    throw new Error('This file could not be opened as a picture.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function createCanvas(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas is not available in this browser.');
  return ctx;
}
