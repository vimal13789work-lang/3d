import type { ViewImageData, ViewSlot } from '../../types/model';

/**
 * Removes faint horizontal guide lines (proportion grid lines on character sheets).
 * A row is a candidate when most of it is low-saturation near-white. Only thin bands
 * of candidate rows are lines: thick bands are white/silver artwork and are kept.
 * Where a line crosses the figure (opaque pixels both above and below), the pixel is
 * kept so the silhouette is not cut in two.
 */
export function removeHorizontalGuideLines(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  if (width < 20 || height < 20) return out;

  const isGuidePixel = (i: number): boolean => {
    if (rgba[i + 3] < 30) return false;
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    return luma >= 185 && chroma <= 28;
  };

  const minGuidePixels = Math.floor(width * 0.55);
  const isCandidateRow = (y: number): boolean => {
    let count = 0;
    for (let x = 0; x < width; x++) {
      if (isGuidePixel((y * width + x) * 4)) count++;
    }
    return count >= minGuidePixels;
  };

  const maxLineThickness = Math.max(3, Math.round(height * 0.015));
  const isOpaque = (x: number, y: number): boolean =>
    y >= 0 && y < height && rgba[(y * width + x) * 4 + 3] >= 30;

  let y = 0;
  while (y < height) {
    if (!isCandidateRow(y)) {
      y++;
      continue;
    }
    let end = y;
    while (end + 1 < height && isCandidateRow(end + 1)) end++;

    if (end - y + 1 <= maxLineThickness) {
      for (let x = 0; x < width; x++) {
        if (isOpaque(x, y - 1) && isOpaque(x, end + 1)) continue;
        for (let row = y; row <= end; row++) {
          const i = (row * width + x) * 4;
          if (isGuidePixel(i)) out[i + 3] = 0;
        }
      }
    }
    y = end + 1;
  }
  return out;
}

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
 * Flood-fills from all 4 outer edges to remove white/solid sheet backgrounds and faint gray guide lines
 * while keeping bright interior details (white eyes, visor highlights, silver trim) intact.
 */
export function removeBorderBackgroundAndGuides(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  tolerance = 44
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  if (width === 0 || height === 0) return out;

  let transparentCount = 0;
  for (let i = 3; i < out.length; i += 4) {
    if (out[i] < 245) transparentCount++;
  }
  if (transparentCount > width * height * 0.04) {
    return out;
  }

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

  const bgLuma = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;
  const bgChroma = Math.max(bgR, bgG, bgB) - Math.min(bgR, bgG, bgB);
  const isLightSheet = bgLuma >= 205 && bgChroma <= 34;
  const tolSq = tolerance * tolerance;

  const isBgPixel = (pixelIdx: number): boolean => {
    const i = pixelIdx * 4;
    if (out[i + 3] < 35) return true;
    const r = out[i];
    const g = out[i + 1];
    const b = out[i + 2];
    const dr = r - bgR;
    const dg = g - bgG;
    const db = b - bgB;
    if (dr * dr + dg * dg + db * db <= tolSq) return true;
    if (isLightSheet) {
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      // Faint gray horizontal guide lines or soft drop shadows connected to the sheet
      if (luma >= 195 && chroma <= 22) return true;
    }
    return false;
  };

  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;

  const enqueue = (px: number, py: number) => {
    const p = py * width + px;
    if (visited[p]) return;
    if (!isBgPixel(p)) return;
    visited[p] = 1;
    queue[tail++] = p;
  };

  for (let x = 0; x < width; x++) {
    enqueue(x, 0);
    enqueue(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    enqueue(0, y);
    enqueue(width - 1, y);
  }

  while (head < tail) {
    const p = queue[head++];
    out[p * 4 + 3] = 0;
    const x = p % width;
    const y = (p - x) / width;
    if (x > 0) enqueue(x - 1, y);
    if (x + 1 < width) enqueue(x + 1, y);
    if (y > 0) enqueue(x, y - 1);
    if (y + 1 < height) enqueue(x, y + 1);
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
  quadSize = 128,
  pixelArt = false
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
    const qRgb = new Uint8Array(quadSize * quadSize * 3);
    const qFilled = new Uint8Array(quadSize * quadSize);
    const dom = view ? extractDominantColor(view.rgba) : [56, 189, 248];

    for (let y = 0; y < quadSize; y++) {
      for (let x = 0; x < quadSize; x++) {
        const qIdx = y * quadSize + x;
        if (!view || view.width === 0 || view.height === 0) {
          qRgb[qIdx * 3] = dom[0];
          qRgb[qIdx * 3 + 1] = dom[1];
          qRgb[qIdx * 3 + 2] = dom[2];
          qFilled[qIdx] = 1;
          continue;
        }
        if (pixelArt) {
          const sx = Math.min(view.width - 1, Math.floor((x / quadSize) * view.width));
          const sy = Math.min(view.height - 1, Math.floor((y / quadSize) * view.height));
          const srcIdx = (sy * view.width + sx) * 4;
          if (view.rgba[srcIdx + 3] >= 40) {
            qRgb[qIdx * 3] = view.rgba[srcIdx];
            qRgb[qIdx * 3 + 1] = view.rgba[srcIdx + 1];
            qRgb[qIdx * 3 + 2] = view.rgba[srcIdx + 2];
            qFilled[qIdx] = 1;
          }
        } else {
          // Bilinear sample for crisp painted character textures without block aliasing
          const fx = (x / Math.max(1, quadSize - 1)) * (view.width - 1);
          const fy = (y / Math.max(1, quadSize - 1)) * (view.height - 1);
          const x0 = Math.floor(fx);
          const y0 = Math.floor(fy);
          const x1 = Math.min(view.width - 1, x0 + 1);
          const y1 = Math.min(view.height - 1, y0 + 1);
          const tx = fx - x0;
          const ty = fy - y0;
          const c00 = (y0 * view.width + x0) * 4;
          const c10 = (y0 * view.width + x1) * 4;
          const c01 = (y1 * view.width + x0) * 4;
          const c11 = (y1 * view.width + x1) * 4;
          const w00 = (1 - tx) * (1 - ty) * (view.rgba[c00 + 3] >= 40 ? 1 : 0);
          const w10 = tx * (1 - ty) * (view.rgba[c10 + 3] >= 40 ? 1 : 0);
          const w01 = (1 - tx) * ty * (view.rgba[c01 + 3] >= 40 ? 1 : 0);
          const w11 = tx * ty * (view.rgba[c11 + 3] >= 40 ? 1 : 0);
          const wSum = w00 + w10 + w01 + w11;
          if (wSum > 0.25) {
            qRgb[qIdx * 3] = Math.round(
              (view.rgba[c00] * w00 +
                view.rgba[c10] * w10 +
                view.rgba[c01] * w01 +
                view.rgba[c11] * w11) /
                wSum
            );
            qRgb[qIdx * 3 + 1] = Math.round(
              (view.rgba[c00 + 1] * w00 +
                view.rgba[c10 + 1] * w10 +
                view.rgba[c01 + 1] * w01 +
                view.rgba[c11 + 1] * w11) /
                wSum
            );
            qRgb[qIdx * 3 + 2] = Math.round(
              (view.rgba[c00 + 2] * w00 +
                view.rgba[c10 + 2] * w10 +
                view.rgba[c01 + 2] * w01 +
                view.rgba[c11 + 2] * w11) /
                wSum
            );
            qFilled[qIdx] = 1;
          }
        }
      }
    }

    // Dilate opaque character colors outward so curved 3D UVs never bleed dark seams
    const passes = Math.max(8, Math.round(quadSize * 0.08));
    const nextRgb = new Uint8Array(qRgb);
    const nextFilled = new Uint8Array(qFilled);
    for (let pass = 0; pass < passes; pass++) {
      let changed = false;
      for (let y = 0; y < quadSize; y++) {
        for (let x = 0; x < quadSize; x++) {
          const qIdx = y * quadSize + x;
          if (qFilled[qIdx]) continue;
          let r = 0;
          let g = 0;
          let b = 0;
          let n = 0;
          const neighbors = [
            x > 0 ? qIdx - 1 : -1,
            x + 1 < quadSize ? qIdx + 1 : -1,
            y > 0 ? qIdx - quadSize : -1,
            y + 1 < quadSize ? qIdx + quadSize : -1,
          ];
          for (const nb of neighbors) {
            if (nb >= 0 && qFilled[nb]) {
              r += qRgb[nb * 3];
              g += qRgb[nb * 3 + 1];
              b += qRgb[nb * 3 + 2];
              n++;
            }
          }
          if (n > 0) {
            nextRgb[qIdx * 3] = Math.round(r / n);
            nextRgb[qIdx * 3 + 1] = Math.round(g / n);
            nextRgb[qIdx * 3 + 2] = Math.round(b / n);
            nextFilled[qIdx] = 1;
            changed = true;
          }
        }
      }
      qRgb.set(nextRgb);
      qFilled.set(nextFilled);
      if (!changed) break;
    }

    for (let y = 0; y < quadSize; y++) {
      for (let x = 0; x < quadSize; x++) {
        const qIdx = y * quadSize + x;
        const dstIdx = ((oy + y) * width + (ox + x)) * 4;
        if (qFilled[qIdx]) {
          out[dstIdx] = qRgb[qIdx * 3];
          out[dstIdx + 1] = qRgb[qIdx * 3 + 1];
          out[dstIdx + 2] = qRgb[qIdx * 3 + 2];
        } else {
          out[dstIdx] = dom[0];
          out[dstIdx + 1] = dom[1];
          out[dstIdx + 2] = dom[2];
        }
        out[dstIdx + 3] = 255;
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
