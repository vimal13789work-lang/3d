import type { ViewImageData, ViewSlot } from '../../types/model';

/**
 * Removes a uniform/solid background by comparing border-sampled RGB color
 * against each pixel within the given Euclidean RGB tolerance.
 */
export function removeSolidBackground(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  tolerance = 42
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  if (width === 0 || height === 0) return out;

  // Check if image already carries meaningful transparency.
  let transparentCount = 0;
  const totalPixels = width * height;
  for (let i = 3; i < out.length; i += 4) {
    if (out[i] < 245) transparentCount++;
  }
  if (transparentCount > totalPixels * 0.04) {
    return out;
  }

  // Sample 4 corners to estimate solid background color.
  const corners = [
    0,
    (width - 1) * 4,
    (height - 1) * width * 4,
    ((height - 1) * width + (width - 1)) * 4,
  ];
  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  for (const idx of corners) {
    bgR += out[idx];
    bgG += out[idx + 1];
    bgB += out[idx + 2];
  }
  bgR /= corners.length;
  bgG /= corners.length;
  bgB /= corners.length;

  const tolSq = tolerance * tolerance;
  for (let i = 0; i < out.length; i += 4) {
    const dr = out[i] - bgR;
    const dg = out[i + 1] - bgG;
    const db = out[i + 2] - bgB;
    const distSq = dr * dr + dg * dg + db * db;
    if (distSq <= tolSq) {
      out[i + 3] = 0;
    }
  }
  return out;
}

/**
 * Extracts a binary foreground silhouette grid (cols x rows) from an RGBA buffer.
 */
export function extractSilhouetteMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  cols: number,
  rows: number,
  alphaThreshold = 40
): Uint8Array {
  const mask = new Uint8Array(cols * rows);
  if (width === 0 || height === 0) return mask;

  for (let gy = 0; gy < rows; gy++) {
    const sy = Math.min(height - 1, Math.floor(((gy + 0.5) / rows) * height));
    for (let gx = 0; gx < cols; gx++) {
      const sx = Math.min(width - 1, Math.floor(((gx + 0.5) / cols) * width));
      const alpha = rgba[(sy * width + sx) * 4 + 3];
      mask[gy * cols + gx] = alpha >= alphaThreshold ? 1 : 0;
    }
  }
  return mask;
}

/**
 * Samples dominant foreground RGB color from an RGBA image.
 */
export function extractDominantColor(rgba: Uint8ClampedArray): [number, number, number] {
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;

  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] >= 128) {
      rSum += rgba[i];
      gSum += rgba[i + 1];
      bSum += rgba[i + 2];
      count++;
    }
  }

  if (count === 0) return [96, 165, 250];
  return [
    Math.round(rSum / count),
    Math.round(gSum / count),
    Math.round(bSum / count),
  ];
}

/**
 * Composites up to 4 views (front, back, left, right) into a single RGBA atlas
 * arranged in a 2x2 grid:
 * - Top-Left (0,0): front
 * - Top-Right (1,0): back
 * - Bottom-Left (0,1): left
 * - Bottom-Right (1,1): right
 */
export function buildViewAtlasRgba(
  views: Partial<Record<ViewSlot, ViewImageData>>,
  quadSize = 128
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const width = quadSize * 2;
  const height = quadSize * 2;
  const out = new Uint8ClampedArray(width * height * 4);

  const fallback = views.front ?? views.back ?? views.left ?? views.right;
  const slots: Array<{ view: ViewImageData | undefined; ox: number; oy: number }> = [
    { view: views.front ?? fallback, ox: 0, oy: 0 },
    { view: views.back ?? views.front ?? fallback, ox: quadSize, oy: 0 },
    { view: views.left ?? views.front ?? fallback, ox: 0, oy: quadSize },
    { view: views.right ?? views.left ?? views.front ?? fallback, ox: quadSize, oy: quadSize },
  ];

  for (const { view, ox, oy } of slots) {
    for (let y = 0; y < quadSize; y++) {
      for (let x = 0; x < quadSize; x++) {
        const dstIdx = ((oy + y) * width + (ox + x)) * 4;
        if (!view || view.width === 0 || view.height === 0) {
          out[dstIdx] = 56;
          out[dstIdx + 1] = 189;
          out[dstIdx + 2] = 248;
          out[dstIdx + 3] = 255;
          continue;
        }
        const sx = Math.min(view.width - 1, Math.floor((x / quadSize) * view.width));
        const sy = Math.min(view.height - 1, Math.floor((y / quadSize) * view.height));
        const srcIdx = (sy * view.width + sx) * 4;
        const a = view.rgba[srcIdx + 3];
        if (a < 20) {
          // Neutral fill behind transparent areas so edges never bleed black
          out[dstIdx] = 42;
          out[dstIdx + 1] = 48;
          out[dstIdx + 2] = 60;
          out[dstIdx + 3] = 255;
        } else {
          out[dstIdx] = view.rgba[srcIdx];
          out[dstIdx + 1] = view.rgba[srcIdx + 1];
          out[dstIdx + 2] = view.rgba[srcIdx + 2];
          out[dstIdx + 3] = 255;
        }
      }
    }
  }

  return { rgba: out, width, height };
}

/**
 * Encodes an RGBA pixel buffer into an uncompressed valid PNG (pure JS, no DOM required).
 * Allows headless tests and Node/browser workers to embed textures into GLB directly.
 */
export function encodeRgbaToPng(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Uint8Array {
  // Pure JS minimal uncompressed DEFLATE stored-blocks PNG encoder
  const rawScanlines = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    rawScanlines[rowStart] = 0; // filter type None
    rawScanlines.set(
      rgba.subarray(y * width * 4, (y + 1) * width * 4),
      rowStart + 1
    );
  }

  const zlibBlocks: Uint8Array[] = [];
  zlibBlocks.push(new Uint8Array([0x78, 0x01])); // Zlib header

  let offset = 0;
  const maxBlock = 65535;
  while (offset < rawScanlines.length) {
    const chunkLen = Math.min(maxBlock, rawScanlines.length - offset);
    const isFinal = offset + chunkLen >= rawScanlines.length ? 1 : 0;
    const header = new Uint8Array(5);
    header[0] = isFinal;
    header[1] = chunkLen & 0xff;
    header[2] = (chunkLen >> 8) & 0xff;
    const nlen = ~chunkLen & 0xffff;
    header[3] = nlen & 0xff;
    header[4] = (nlen >> 8) & 0xff;
    zlibBlocks.push(header);
    zlibBlocks.push(rawScanlines.subarray(offset, offset + chunkLen));
    offset += chunkLen;
  }

  // Adler-32 checksum
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < rawScanlines.length; i++) {
    s1 = (s1 + rawScanlines[i]) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  const adler = new Uint8Array(4);
  new DataView(adler.buffer).setUint32(0, ((s2 << 16) | s1) >>> 0, false);
  zlibBlocks.push(adler);

  let idatLen = 0;
  for (const b of zlibBlocks) idatLen += b.length;
  const idatData = new Uint8Array(idatLen);
  let p = 0;
  for (const b of zlibBlocks) {
    idatData.set(b, p);
    p += b.length;
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', idatData);
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const png = new Uint8Array(
    signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length
  );
  let cursor = 0;
  for (const part of [signature, ihdrChunk, idatChunk, iendChunk]) {
    png.set(part, cursor);
    cursor += part.length;
  }
  return png;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return chunk;
}

/**
 * Browser helper: loads an image File into a resized RGBA ViewImageData and removes solid background if enabled.
 */
export async function fileToViewImage(
  file: File,
  slot: ViewSlot,
  autoRemoveBg = true,
  targetSize = 256
): Promise<ViewImageData> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`Failed to decode image for ${slot}`));
      el.src = url;
    });

    const canvas = document.createElement('canvas');
    canvas.width = targetSize;
    canvas.height = targetSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable');

    ctx.clearRect(0, 0, targetSize, targetSize);
    const scale = Math.min(targetSize / img.width, targetSize / img.height);
    const drawW = img.width * scale;
    const drawH = img.height * scale;
    const dx = (targetSize - drawW) / 2;
    const dy = (targetSize - drawH) / 2;
    ctx.drawImage(img, dx, dy, drawW, drawH);

    const imgData = ctx.getImageData(0, 0, targetSize, targetSize);
    const rgba = autoRemoveBg
      ? removeSolidBackground(imgData.data, targetSize, targetSize)
      : imgData.data;

    ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), targetSize, targetSize), 0, 0);
    const previewUrl = canvas.toDataURL('image/png');

    return {
      slot,
      width: targetSize,
      height: targetSize,
      rgba,
      previewUrl,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Browser helper: compresses an RGBA buffer into WebP (with PNG fallback) at the requested max dimension.
 */
export async function encodeRgbaForBrowser(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  maxDim: number,
  quality = 0.8
): Promise<{ bytes: Uint8Array; mimeType: 'image/webp' | 'image/png' }> {
  if (typeof document === 'undefined') {
    return { bytes: encodeRgbaToPng(rgba, width, height), mimeType: 'image/png' };
  }

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = width;
  srcCanvas.height = height;
  const srcCtx = srcCanvas.getContext('2d');
  if (!srcCtx) {
    return { bytes: encodeRgbaToPng(rgba, width, height), mimeType: 'image/png' };
  }
  srcCtx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);

  const scale = Math.min(1, maxDim / Math.max(width, height));
  const outW = Math.max(16, Math.round(width * scale));
  const outH = Math.max(16, Math.round(height * scale));

  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = outW;
  dstCanvas.height = outH;
  const dstCtx = dstCanvas.getContext('2d');
  if (!dstCtx) {
    return { bytes: encodeRgbaToPng(rgba, width, height), mimeType: 'image/png' };
  }
  dstCtx.drawImage(srcCanvas, 0, 0, outW, outH);

  const blob = await new Promise<Blob | null>((resolve) =>
    dstCanvas.toBlob(resolve, 'image/webp', quality)
  );
  if (blob && blob.type === 'image/webp') {
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mimeType: 'image/webp' };
  }

  const pngBlob = await new Promise<Blob | null>((resolve) =>
    dstCanvas.toBlob(resolve, 'image/png')
  );
  if (pngBlob) {
    return { bytes: new Uint8Array(await pngBlob.arrayBuffer()), mimeType: 'image/png' };
  }
  return { bytes: encodeRgbaToPng(rgba, width, height), mimeType: 'image/png' };
}
