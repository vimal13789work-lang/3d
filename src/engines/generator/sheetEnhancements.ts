import type { ViewImageData, ViewSlot } from '../../types/model';
import { removeBorderBackgroundAndGuides } from './imageUtils';

/**
 * #8 Ground Shadow Stripper:
 * Removes neutral gray/low-chroma floor shadows concentrated under the bottom 14% of the silhouette
 * so 3D boots/feet do not pick up floating dark puddles on textures.
 */
export function stripFloorContactShadow(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  if (width === 0 || height === 0) return out;

  let maxY = -1;
  for (let y = height - 1; y >= 0; y--) {
    for (let x = 0; x < width; x++) {
      if (out[(y * width + x) * 4 + 3] >= 40) {
        maxY = y;
        break;
      }
    }
    if (maxY !== -1) break;
  }
  if (maxY < 0) return out;

  const bandStartY = Math.max(0, maxY - Math.max(3, Math.round(height * 0.14)));
  for (let y = bandStartY; y <= maxY; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const a = out[idx + 3];
      if (a < 15) continue;
      const r = out[idx];
      const g = out[idx + 1];
      const b = out[idx + 2];
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      // Semi-transparent or mid-bright neutral gray floor shadow (distinct from dark boots)
      const isSoftShadow = a < 210 && chroma <= 20;
      const isLightGrayShadow = luma >= 120 && luma <= 232 && chroma <= 18;
      if (isSoftShadow || isLightGrayShadow) {
        out[idx + 3] = 0;
      }
    }
  }
  return out;
}

/**
 * #1 Smart Auto-Crop & Proportional Padding:
 * Tightly crops non-transparent foreground and re-centers inside square canvas with fixed margin.
 */
export function trimAndCenterViewRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  padFraction = 0.06
): Uint8ClampedArray {
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] >= 40) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return new Uint8ClampedArray(rgba);

  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  const out = new Uint8ClampedArray(width * height * 4);
  const pad = Math.round(Math.min(width, height) * padFraction);
  const innerW = Math.max(1, width - pad * 2);
  const innerH = Math.max(1, height - pad * 2);
  const scale = Math.min(innerW / cw, innerH / ch);
  const dw = Math.max(1, Math.round(cw * scale));
  const dh = Math.max(1, Math.round(ch * scale));
  const ox = Math.floor((width - dw) / 2);
  const oy = Math.floor((height - dh) / 2);

  for (let y = 0; y < dh; y++) {
    const sy = minY + Math.min(ch - 1, Math.floor((y / dh) * ch));
    for (let x = 0; x < dw; x++) {
      const sx = minX + Math.min(cw - 1, Math.floor((x / dw) * cw));
      const src = (sy * width + sx) * 4;
      const dst = ((oy + y) * width + (ox + x)) * 4;
      out[dst] = rgba[src];
      out[dst + 1] = rgba[src + 1];
      out[dst + 2] = rgba[src + 2];
      out[dst + 3] = rgba[src + 3];
    }
  }
  return out;
}

/**
 * #2 Magic-Wand / Interactive Cutout Eraser:
 * Flood-fills from a clicked pixel (x, y) erasing contiguous pixels within Euclidean RGB tolerance.
 */
export function magicWandEraseRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  startX: number,
  startY: number,
  tolerance = 36
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  const sx = Math.max(0, Math.min(width - 1, Math.round(startX)));
  const sy = Math.max(0, Math.min(height - 1, Math.round(startY)));
  const startIdx = (sy * width + sx) * 4;
  if (out[startIdx + 3] < 20) return out;

  const refR = out[startIdx];
  const refG = out[startIdx + 1];
  const refB = out[startIdx + 2];
  const tolSq = tolerance * tolerance;

  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;

  const tryPush = (px: number, py: number) => {
    const p = py * width + px;
    if (visited[p]) return;
    const i = p * 4;
    if (out[i + 3] < 20) return;
    const dr = out[i] - refR;
    const dg = out[i + 1] - refG;
    const db = out[i + 2] - refB;
    if (dr * dr + dg * dg + db * db <= tolSq) {
      visited[p] = 1;
      queue[tail++] = p;
    }
  };

  tryPush(sx, sy);
  while (head < tail) {
    const p = queue[head++];
    out[p * 4 + 3] = 0;
    const x = p % width;
    const y = (p - x) / width;
    if (x > 0) tryPush(x - 1, y);
    if (x + 1 < width) tryPush(x + 1, y);
    if (y > 0) tryPush(x, y - 1);
    if (y + 1 < height) tryPush(x, y + 1);
  }
  return out;
}

/**
 * Re-keys border background with a custom Manual Mode tolerance slider.
 */
export function reKeyViewBackground(
  view: ViewImageData,
  tolerance: number
): ViewImageData {
  const cleaned = removeBorderBackgroundAndGuides(
    view.rgba,
    view.width,
    view.height,
    tolerance
  );
  return {
    ...view,
    rgba: cleaned,
    previewUrl: undefined,
  };
}

/**
 * #3 Symmetry Mirror Synthesis:
 * Mirrors a view horizontally (e.g. Right Profile -> missing Left Profile)
 * and synthesizes an estimated Back view if only Front/Side are uploaded.
 */
export function mirrorViewRgba(view: ViewImageData, targetSlot: ViewSlot): ViewImageData {
  const { width, height, rgba } = view;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const mx = width - 1 - x;
      const src = (y * width + x) * 4;
      const dst = (y * width + mx) * 4;
      out[dst] = rgba[src];
      out[dst + 1] = rgba[src + 1];
      out[dst + 2] = rgba[src + 2];
      out[dst + 3] = rgba[src + 3];
    }
  }
  return { slot: targetSlot, width, height, rgba: out };
}

export function synthesizeMissingViews(
  views: Partial<Record<ViewSlot, ViewImageData>>
): { views: Partial<Record<ViewSlot, ViewImageData>>; synthesizedSlots: ViewSlot[] } {
  const next = { ...views };
  const synthesizedSlots: ViewSlot[] = [];

  if (!next.left && next.right) {
    next.left = mirrorViewRgba(next.right, 'left');
    synthesizedSlots.push('left');
  } else if (!next.right && next.left) {
    next.right = mirrorViewRgba(next.left, 'right');
    synthesizedSlots.push('right');
  }

  if (!next.back && next.front) {
    const f = next.front;
    const backOut = new Uint8ClampedArray(f.rgba);
    // Estimate armor back by gently masking bright facial visor highlights in upper 38%
    const headEnd = Math.floor(f.height * 0.38);
    let armorR = 0;
    let armorG = 0;
    let armorB = 0;
    let count = 0;
    for (let y = headEnd; y < Math.floor(f.height * 0.72); y++) {
      for (let x = 0; x < f.width; x++) {
        const idx = (y * f.width + x) * 4;
        if (backOut[idx + 3] >= 120) {
          armorR += backOut[idx];
          armorG += backOut[idx + 1];
          armorB += backOut[idx + 2];
          count++;
        }
      }
    }
    const rFill = count > 0 ? Math.round((armorR / count) * 0.92) : 140;
    const gFill = count > 0 ? Math.round((armorG / count) * 0.92) : 50;
    const bFill = count > 0 ? Math.round((armorB / count) * 0.92) : 50;

    for (let y = 0; y < headEnd; y++) {
      for (let x = Math.floor(f.width * 0.28); x < Math.floor(f.width * 0.72); x++) {
        const idx = (y * f.width + x) * 4;
        if (backOut[idx + 3] < 40) continue;
        const r = backOut[idx];
        const g = backOut[idx + 1];
        const b = backOut[idx + 2];
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        // Replace dark visor + bright glowing eyes with back-of-helmet armor
        if (luma < 58 || (b > r + 40 && luma > 120)) {
          backOut[idx] = rFill;
          backOut[idx + 1] = gFill;
          backOut[idx + 2] = bFill;
        }
      }
    }
    next.back = {
      slot: 'back',
      width: f.width,
      height: f.height,
      rgba: backOut,
    };
    synthesizedSlots.push('back');
  }

  return { views: next, synthesizedSlots };
}

/**
 * #4 Top-Down Crown Mapping & #5 Close-Up Detail Booster:
 * Blends close-up chest/head details or top-down crown colors into core views cleanly.
 */
export function blendCloseupDetailIntoFront(
  front: ViewImageData,
  closeup: ViewImageData
): ViewImageData {
  const w = front.width;
  const h = front.height;
  const out = new Uint8ClampedArray(front.rgba);
  const yStart = Math.floor(h * 0.12);
  const yEnd = Math.floor(h * 0.68);
  const xStart = Math.floor(w * 0.24);
  const xEnd = Math.floor(w * 0.76);

  for (let y = yStart; y < yEnd; y++) {
    const cy = Math.min(closeup.height - 1, Math.floor(((y - yStart) / (yEnd - yStart)) * closeup.height));
    for (let x = xStart; x < xEnd; x++) {
      const cx = Math.min(closeup.width - 1, Math.floor(((x - xStart) / (xEnd - xStart)) * closeup.width));
      const cIdx = (cy * closeup.width + cx) * 4;
      const fIdx = (y * w + x) * 4;
      if (out[fIdx + 3] >= 80 && closeup.rgba[cIdx + 3] >= 160) {
        // Sharp detail blend weighted 45% closeup detail onto existing silhouette
        out[fIdx] = Math.round(out[fIdx] * 0.55 + closeup.rgba[cIdx] * 0.45);
        out[fIdx + 1] = Math.round(out[fIdx + 1] * 0.55 + closeup.rgba[cIdx + 1] * 0.45);
        out[fIdx + 2] = Math.round(out[fIdx + 2] * 0.55 + closeup.rgba[cIdx + 2] * 0.45);
      }
    }
  }
  return { ...front, rgba: out, previewUrl: undefined };
}

export function blendTopDownCrownIntoViews(
  views: Partial<Record<ViewSlot, ViewImageData>>,
  topView: ViewImageData
): Partial<Record<ViewSlot, ViewImageData>> {
  if (!views.front) return views;
  const front = views.front;
  const out = new Uint8ClampedArray(front.rgba);
  const crownRows = Math.max(4, Math.floor(front.height * 0.12));

  // Sample average crown center color from top-down view
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let cnt = 0;
  const c0 = Math.floor(topView.width * 0.35);
  const c1 = Math.floor(topView.width * 0.65);
  for (let y = c0; y < c1; y++) {
    for (let x = c0; x < c1; x++) {
      const idx = (y * topView.width + x) * 4;
      if (topView.rgba[idx + 3] >= 80) {
        rSum += topView.rgba[idx];
        gSum += topView.rgba[idx + 1];
        bSum += topView.rgba[idx + 2];
        cnt++;
      }
    }
  }
  if (cnt === 0) return views;
  const cr = rSum / cnt;
  const cg = gSum / cnt;
  const cb = bSum / cnt;

  for (let y = 0; y < crownRows; y++) {
    for (let x = 0; x < front.width; x++) {
      const idx = (y * front.width + x) * 4;
      if (out[idx + 3] >= 80) {
        out[idx] = Math.round(out[idx] * 0.7 + cr * 0.3);
        out[idx + 1] = Math.round(out[idx + 1] * 0.7 + cg * 0.3);
        out[idx + 2] = Math.round(out[idx + 2] * 0.7 + cb * 0.3);
      }
    }
  }
  return { ...views, front: { ...front, rgba: out, previewUrl: undefined } };
}

/**
 * #7 Pixel-Art Sharp Mode Detector:
 * Detects retro pixel sprites by counting low unique palette density and step-function hard edges.
 */
export function detectPixelArtStyle(view: ViewImageData): boolean {
  const { rgba, width, height } = view;
  const quantizedPalette = new Set<number>();
  let sharpTransitions = 0;
  let gradSamples = 0;

  for (let y = 0; y < height - 1; y += 2) {
    for (let x = 0; x < width - 1; x += 2) {
      const i = (y * width + x) * 4;
      if (rgba[i + 3] < 128) continue;
      const qr = rgba[i] >> 4;
      const qg = rgba[i + 1] >> 4;
      const qb = rgba[i + 2] >> 4;
      quantizedPalette.add((qr << 8) | (qg << 4) | qb);

      const ri = (y * width + (x + 1)) * 4;
      if (rgba[ri + 3] >= 128) {
        const diff =
          Math.abs(rgba[i] - rgba[ri]) +
          Math.abs(rgba[i + 1] - rgba[ri + 1]) +
          Math.abs(rgba[i + 2] - rgba[ri + 2]);
        gradSamples++;
        if (diff === 0 || diff > 90) sharpTransitions++;
      }
    }
  }

  if (gradSamples < 20) return false;
  const sharpRatio = sharpTransitions / gradSamples;
  return quantizedPalette.size <= 38 && sharpRatio > 0.86;
}

/**
 * #10 Auto Deskew / Rotation Alignment:
 * Estimates small document tilt (-6..+6 deg) by maximizing crispness of horizontal ink projections,
 * then rotates the sheet cleanly around center using bilinear interpolation.
 */
export function estimateSheetSkewRadians(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): number {
  if (width < 40 || height < 40) return 0;
  const step = Math.max(2, Math.floor(Math.max(width, height) / 140));
  const cx = width * 0.5;
  const cy = height * 0.5;

  // Sample edge/ink points
  const ptsX: number[] = [];
  const ptsY: number[] = [];
  for (let y = 4; y < height - 4; y += step) {
    for (let x = 4; x < width - 4; x += step) {
      const idx = (y * width + x) * 4;
      if (rgba[idx + 3] < 40) continue;
      const luma = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
      const chroma = Math.max(rgba[idx], rgba[idx + 1], rgba[idx + 2]) - Math.min(rgba[idx], rgba[idx + 1], rgba[idx + 2]);
      if (luma < 175 || chroma > 30) {
        ptsX.push(x - cx);
        ptsY.push(y - cy);
      }
    }
  }
  if (ptsX.length < 30) return 0;

  let bestAngle = 0;
  let bestScore = -1;
  const bins = 64;
  const hist = new Float32Array(bins);

  for (let deg = -5; deg <= 5; deg += 0.5) {
    const rad = (deg * Math.PI) / 180;
    const s = Math.sin(rad);
    const c = Math.cos(rad);
    hist.fill(0);
    for (let i = 0; i < ptsX.length; i++) {
      const ry = ptsX[i] * s + ptsY[i] * c + cy;
      const bin = Math.max(0, Math.min(bins - 1, Math.floor((ry / height) * bins)));
      hist[bin]++;
    }
    let variance = 0;
    for (let b = 0; b < bins; b++) variance += hist[b] * hist[b];
    if (variance > bestScore) {
      bestScore = variance;
      bestAngle = rad;
    }
  }

  return Math.abs((bestAngle * 180) / Math.PI) >= 1.2 ? bestAngle : 0;
}

export function deskewSheetRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): { rgba: Uint8ClampedArray; appliedAngleDeg: number } {
  const rad = estimateSheetSkewRadians(rgba, width, height);
  if (Math.abs(rad) < 0.015) {
    return { rgba, appliedAngleDeg: 0 };
  }

  const out = new Uint8ClampedArray(width * height * 4);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const cosA = Math.cos(-rad);
  const sinA = Math.sin(-rad);
  const bgR = rgba[0];
  const bgG = rgba[1];
  const bgB = rgba[2];
  const bgA = rgba[3];

  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const sx = Math.round(dx * cosA - dy * sinA + cx);
      const sy = Math.round(dx * sinA + dy * cosA + cy);
      const dst = (y * width + x) * 4;
      if (sx >= 0 && sx < width && sy >= 0 && sy < height) {
        const src = (sy * width + sx) * 4;
        out[dst] = rgba[src];
        out[dst + 1] = rgba[src + 1];
        out[dst + 2] = rgba[src + 2];
        out[dst + 3] = rgba[src + 3];
      } else {
        out[dst] = bgR;
        out[dst + 1] = bgG;
        out[dst + 2] = bgB;
        out[dst + 3] = bgA;
      }
    }
  }
  return {
    rgba: out,
    appliedAngleDeg: Number(((rad * 180) / Math.PI).toFixed(1)),
  };
}

/**
 * #17 Tangent-Space Normal Map Synthesis (Sobel on Diffuse Luminance):
 */
export function buildSobelNormalMapRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  strength = 1.6
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const lumaAt = (x: number, y: number): number => {
    const cx = Math.max(0, Math.min(width - 1, x));
    const cy = Math.max(0, Math.min(height - 1, y));
    const i = (cy * width + cx) * 4;
    return (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) / 255;
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const tl = lumaAt(x - 1, y - 1);
      const tc = lumaAt(x, y - 1);
      const tr = lumaAt(x + 1, y - 1);
      const ml = lumaAt(x - 1, y);
      const mr = lumaAt(x + 1, y);
      const bl = lumaAt(x - 1, y + 1);
      const bc = lumaAt(x, y + 1);
      const br = lumaAt(x + 1, y + 1);

      const dx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * strength;
      const dy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * strength;
      const nx = -dx;
      const ny = -dy;
      const nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;

      const idx = (y * width + x) * 4;
      out[idx] = Math.round(((nx / len) * 0.5 + 0.5) * 255);
      out[idx + 1] = Math.round(((ny / len) * 0.5 + 0.5) * 255);
      out[idx + 2] = Math.round(((nz / len) * 0.5 + 0.5) * 255);
      out[idx + 3] = 255;
    }
  }
  return out;
}

/**
 * #18 Auto-Emissive Visor/Eye/Chest Core Map:
 * Isolates bright neon eyes, cyan visors, and chest reactors so they glow in WebGL.
 */
export function buildEmissiveGlowMapRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): { rgba: Uint8ClampedArray; emissivePixels: number } {
  const out = new Uint8ClampedArray(width * height * 4);
  let emissivePixels = 0;

  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    const a = rgba[p + 3];
    if (a < 40) {
      out[p + 3] = 255;
      continue;
    }
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const chroma = maxC - minC;
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    // Glowing cyan/blue visor eyes or intense neon accents
    const isNeonGlow =
      (b >= 180 && g >= 145 && r <= 170) ||
      (luma >= 175 && chroma >= 65 && b >= r);

    if (isNeonGlow) {
      out[p] = r;
      out[p + 1] = g;
      out[p + 2] = b;
      emissivePixels++;
    }
    out[p + 3] = 255;
  }
  return { rgba: out, emissivePixels };
}

/**
 * #19 & #21+#23 Metallic / Roughness (+ optional R-channel Cavity AO -> glTF ORM) Auto-Detection:
 * Classifies specular armor, warm organic skin/fur, glowing cyan visors, and matte cloth/boots cleanly.
 */
export function buildMetallicRoughnessMapRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  aoChannel?: Uint8ClampedArray
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const chroma = maxC - minC;
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;

    const isSkinLike = r > g + 16 && g > b + 12 && luma >= 115 && luma <= 228 && chroma <= 95;
    const isVisorLike = b >= 180 && g >= 145 && r <= 170;
    const isSpecArmor =
      !isSkinLike &&
      !isVisorLike &&
      luma >= 142 &&
      (chroma <= 48 || (r > 168 && g > 126 && b < 115));

    let roughness = 160;
    let metallic = 24;
    if (isVisorLike) {
      roughness = 42;
      metallic = 40;
    } else if (isSpecArmor) {
      roughness = 66;
      metallic = 192;
    } else if (isSkinLike) {
      roughness = 205;
      metallic = 0;
    }

    out[p] = aoChannel ? aoChannel[i] : 255; // R = Ambient Occlusion (glTF ORM)
    out[p + 1] = roughness; // G = Roughness
    out[p + 2] = metallic;  // B = Metallic
    out[p + 3] = 255;
  }
  return out;
}

/**
 * #22 (ORM AO Synthesis) Cavity Ambient Occlusion Map:
 * Darkens deep luminance crevices and high-gradient corners to give characters crisp sculpted depth.
 */
export function buildAmbientOcclusionMapRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height);
  const lumaAt = (x: number, y: number) => {
    const cx = Math.max(0, Math.min(width - 1, x));
    const cy = Math.max(0, Math.min(height - 1, y));
    const i = (cy * width + cx) * 4;
    return 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const center = lumaAt(x, y);
      let avg = 0;
      for (let dy = -2; dy <= 2; dy += 2) {
        for (let dx = -2; dx <= 2; dx += 2) {
          avg += lumaAt(x + dx, y + dy);
        }
      }
      avg /= 9;
      // If pixel is darker than its local 5x5 neighborhood, deepen AO slightly
      const cavity = Math.max(0, avg - center) / 140;
      const ao = Math.round(Math.max(132, Math.min(255, 255 - cavity * 118)));
      out[y * width + x] = ao;
    }
  }
  return out;
}

/**
 * #27 White-Balance & Exposure Normalization for camera/phone character sheet scans:
 * Samples border sheet tint and gently scales RGB gains so cream/yellowed paper turns crisp neutral white.
 */
export function normalizeWhiteBalanceRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  if (width < 4 || height < 4) return out;

  const samples = [
    0,
    (width - 1) * 4,
    (height - 1) * width * 4,
    ((height - 1) * width + width - 1) * 4,
  ];
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let cnt = 0;
  for (const idx of samples) {
    if (out[idx + 3] < 200) continue;
    const l = 0.299 * out[idx] + 0.587 * out[idx + 1] + 0.114 * out[idx + 2];
    if (l >= 165) {
      rSum += out[idx];
      gSum += out[idx + 1];
      bSum += out[idx + 2];
      cnt++;
    }
  }
  if (cnt === 0) return out;

  const bgR = rSum / cnt;
  const bgG = gSum / cnt;
  const bgB = bSum / cnt;
  if (bgR >= 246 && bgG >= 246 && bgB >= 246) return out;

  const gainR = Math.min(1.32, 252 / Math.max(120, bgR));
  const gainG = Math.min(1.32, 252 / Math.max(120, bgG));
  const gainB = Math.min(1.32, 252 / Math.max(120, bgB));

  for (let i = 0; i < out.length; i += 4) {
    out[i] = Math.min(255, Math.round(out[i] * gainR));
    out[i + 1] = Math.min(255, Math.round(out[i + 1] * gainG));
    out[i + 2] = Math.min(255, Math.round(out[i + 2] * gainB));
  }
  return out;
}

/**
 * #17 Enclosed White Hole Remover:
 * Clears trapped bright white sheet areas between legs or under arms (that border-flood can't reach)
 * while preserving small bright facial eyes in the upper head zone.
 */
export function removeEnclosedWhiteGapsRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);

  const isBrightNeutral = (p: number) => {
    const i = p * 4;
    if (out[i + 3] < 40) return false;
    const r = out[i];
    const g = out[i + 1];
    const b = out[i + 2];
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    return luma >= 232 && chroma <= 18;
  };

  for (let start = 0; start < width * height; start++) {
    if (visited[start] || !isBrightNeutral(start)) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    let touchesEdge = false;
    let minY = height;
    let maxY = 0;
    const comp: number[] = [];

    while (head < tail) {
      const p = queue[head++];
      comp.push(p);
      const x = p % width;
      const y = (p - x) / width;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x === 0 || x === width - 1 || y === 0 || y === height - 1) touchesEdge = true;

      const pushNb = (nx: number, ny: number) => {
        const np = ny * width + nx;
        if (!visited[np] && isBrightNeutral(np)) {
          visited[np] = 1;
          queue[tail++] = np;
        }
      };
      if (x > 0) pushNb(x - 1, y);
      if (x + 1 < width) pushNb(x + 1, y);
      if (y > 0) pushNb(x, y - 1);
      if (y + 1 < height) pushNb(x, y + 1);
    }

    const totalArea = width * height;
    // Remove medium trapped gaps located mostly in torso/leg region (y > 36% of image) or large bright pockets
    if (
      !touchesEdge &&
      comp.length >= Math.max(12, Math.floor(totalArea * 0.002)) &&
      (minY > height * 0.36 || comp.length >= Math.floor(totalArea * 0.015))
    ) {
      for (const p of comp) {
        out[p * 4 + 3] = 0;
      }
    }
  }
  return out;
}

/**
 * #18 Alpha Border De-Fringing:
 * Replaces pale/white anti-aliased edge pixels around the cutout with the color of their solid interior neighbor.
 */
export function defringeAlphaBordersRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = (y * width + x) * 4;
      const a = rgba[idx + 3];
      if (a < 20 || a >= 225) continue;

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let cnt = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const ni = ((y + dy) * width + (x + dx)) * 4;
          if (rgba[ni + 3] >= 225) {
            rSum += rgba[ni];
            gSum += rgba[ni + 1];
            bSum += rgba[ni + 2];
            cnt++;
          }
        }
      }
      if (cnt > 0) {
        out[idx] = Math.round(rSum / cnt);
        out[idx + 1] = Math.round(gSum / cnt);
        out[idx + 2] = Math.round(bSum / cnt);
        out[idx + 3] = 255;
      }
    }
  }
  return out;
}

/**
 * #26 Unsharp Mask Clarifier:
 * Sharpens fine details (emblems, visor rims, belt lines) cleanly on opaque pixels.
 */
export function sharpenViewRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  amount = 0.45
): Uint8ClampedArray {
  if (amount <= 0.02 || width < 4 || height < 4) return rgba;
  const out = new Uint8ClampedArray(rgba);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = (y * width + x) * 4;
      if (rgba[idx + 3] < 120) continue;
      for (let c = 0; c < 3; c++) {
        const center = rgba[idx + c];
        const blur =
          (rgba[((y - 1) * width + x) * 4 + c] +
            rgba[((y + 1) * width + x) * 4 + c] +
            rgba[(y * width + x - 1) * 4 + c] +
            rgba[(y * width + x + 1) * 4 + c]) *
          0.25;
        const val = Math.round(center + (center - blur) * amount);
        out[idx + c] = Math.max(0, Math.min(255, val));
      }
    }
  }
  return out;
}

/**
 * #33 Toon Cel-Ink Outline Bake:
 * Draws a crisp 1px dark silhouette ink stroke around opaque foreground borders.
 */
export function bakeOutlineInkRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = (y * width + x) * 4;
      if (rgba[idx + 3] < 100) continue;
      const onEdge =
        rgba[(y * width + x - 1) * 4 + 3] < 100 ||
        rgba[(y * width + x + 1) * 4 + 3] < 100 ||
        rgba[((y - 1) * width + x) * 4 + 3] < 100 ||
        rgba[((y + 1) * width + x) * 4 + 3] < 100;
      if (onEdge) {
        out[idx] = 24;
        out[idx + 1] = 26;
        out[idx + 2] = 36;
      }
    }
  }
  return out;
}

/**
 * #24 Quantized Color Palette Cluster Extraction:
 * Extracts up to 5 distinct hex color swatches directly from character pixels.
 */
export function extractPaletteClusters(
  rgba: Uint8ClampedArray,
  maxColors = 5
): string[] {
  const buckets = new Map<number, { count: number; rSum: number; gSum: number; bSum: number }>();
  const step = Math.max(1, Math.floor(rgba.length / 4 / 2000));

  for (let p = 0; p < rgba.length / 4; p += step) {
    const i = p * 4;
    if (rgba[i + 3] < 140) continue;
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    const entry = buckets.get(key) ?? { count: 0, rSum: 0, gSum: 0, bSum: 0 };
    entry.count++;
    entry.rSum += r;
    entry.gSum += g;
    entry.bSum += b;
    buckets.set(key, entry);
  }

  const sorted = Array.from(buckets.values()).sort((a, b) => b.count - a.count);
  const picked: Array<[number, number, number]> = [];
  for (const b of sorted) {
    const rgb: [number, number, number] = [
      Math.round(b.rSum / b.count),
      Math.round(b.gSum / b.count),
      Math.round(b.bSum / b.count),
    ];
    const tooClose = picked.some(
      (p) => Math.hypot(p[0] - rgb[0], p[1] - rgb[1], p[2] - rgb[2]) < 48
    );
    if (!tooClose) {
      picked.push(rgb);
      if (picked.length >= maxColors) break;
    }
  }

  return picked.map(
    ([r, g, b]) =>
      `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b
        .toString(16)
        .padStart(2, '0')}`
  );
}

/**
 * #22 Hue / Saturation / Armor Palette Recoloring:
 * Rotates RGB hue on chromatic pixels while preserving neutral blacks, whites, and cyan visor eyes.
 */
function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

export function recolorViewRgba(
  view: ViewImageData,
  hueShiftDeg: number,
  saturationScale = 1.0,
  preserveCyanVisor = true
): ViewImageData {
  if (Math.abs(hueShiftDeg) < 0.5 && Math.abs(saturationScale - 1) < 0.02) {
    return view;
  }
  const out = new Uint8ClampedArray(view.rgba);
  const shift = (((hueShiftDeg % 360) + 360) % 360) / 360;

  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 3] < 40) continue;
    const r = out[i];
    const g = out[i + 1];
    const b = out[i + 2];
    if (preserveCyanVisor && b >= 180 && g >= 145 && r <= 165) {
      continue;
    }
    const [h, s, l] = rgbToHsl(r, g, b);
    if (s < 0.16) continue;
    const nextH = (h + shift) % 1;
    const nextS = Math.max(0, Math.min(1, s * saturationScale));
    const [nr, ng, nb] = hslToRgb(nextH, nextS, l);
    out[i] = nr;
    out[i + 1] = ng;
    out[i + 2] = nb;
  }
  return { ...view, rgba: out, previewUrl: undefined };
}

export function recolorViewsMap(
  views: Partial<Record<ViewSlot, ViewImageData>>,
  hueShiftDeg: number,
  saturationScale = 1.0
): Partial<Record<ViewSlot, ViewImageData>> {
  const next: Partial<Record<ViewSlot, ViewImageData>> = {};
  for (const [k, v] of Object.entries(views) as Array<[ViewSlot, ViewImageData]>) {
    if (v) next[k] = recolorViewRgba(v, hueShiftDeg, saturationScale);
  }
  return next;
}
