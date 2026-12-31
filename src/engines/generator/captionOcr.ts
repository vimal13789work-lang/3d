import type { ViewSlot } from '../../types/model';

export type PanelCategory = 'core-view' | 'angle-view' | 'closeup' | 'expression' | 'other';

export interface CaptionParseResult {
  rawText: string;
  cleanLabel: string;
  category: PanelCategory;
  slot: ViewSlot | null;
  confidence: number;
}

const FONT_W = 5;
const FONT_H = 7;

// Compact 5x7 bitmap font fallback so OCR works in both Node/Vitest (headless) and Browser.
const BITMAP_5X7: Record<string, string[]> = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10011', '10101', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '&': ['01100', '10010', '10100', '01000', '10101', '10010', '01101'],
};

const TEMPLATE_W = 12;
const TEMPLATE_H = 16;

interface GlyphTemplate {
  char: string;
  aspect: number;
  vec: Float32Array;
}

const SHEET_VOCABULARY = [
  'FRONT',
  'BACK',
  'REAR',
  'LEFT',
  'RIGHT',
  'SIDE',
  'PROFILE',
  'VIEW',
  'ISOMETRIC',
  'THREE',
  'QUARTER',
  '3/4',
  'TOP',
  'DOWN',
  'TOP-DOWN',
  'HIGH',
  'LOW',
  'ANGLE',
  'HIGH-ANGLE',
  'LOW-ANGLE',
  'HERO',
  'OVER',
  'THE',
  'SHOULDER',
  'OVER-THE-SHOULDER',
  'CLOSE',
  'UP',
  'CLOSE-UP',
  'CHEST',
  'HEAD',
  'DETAIL',
  'FACE',
  'HAPPY',
  'SMILE',
  'SURPRISED',
  'CONFUSED',
  'EXCITED',
  'STAR',
  'EYES',
  'STAR-EYES',
  'DETERMINED',
  'ANGRY',
  'SAD',
  'IDLE',
  'NEUTRAL',
  'FRONT-RIGHT',
  'BACK-LEFT',
  'FRONT-LEFT',
  'BACK-RIGHT',
  // Spanish
  'FRENTE',
  'ESPALDA',
  'IZQUIERDA',
  'DERECHA',
  'PERFIL',
  // French
  'DEVANT',
  'DOS',
  'GAUCHE',
  'DROITE',
  // Romanized Hindi & Japanese turnaround tokens
  'SAMNE',
  'PICHE',
  'BAAYA',
  'DAAYA',
  'MAE',
  'USHIRO',
  'HIDARI',
  'MIGI',
  '&',
];

function resampleGrid(
  src: Float32Array,
  sw: number,
  sh: number,
  dw: number,
  dh: number
): Float32Array {
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const sy0 = (y / dh) * sh;
    const sy1 = ((y + 1) / dh) * sh;
    const iy0 = Math.floor(sy0);
    const iy1 = Math.min(sh - 1, Math.floor(Math.max(sy0, sy1 - 0.001)));
    for (let x = 0; x < dw; x++) {
      const sx0 = (x / dw) * sw;
      const sx1 = ((x + 1) / dw) * sw;
      const ix0 = Math.floor(sx0);
      const ix1 = Math.min(sw - 1, Math.floor(Math.max(sx0, sx1 - 0.001)));
      let sum = 0;
      let count = 0;
      for (let py = iy0; py <= iy1; py++) {
        for (let px = ix0; px <= ix1; px++) {
          sum += src[py * sw + px];
          count++;
        }
      }
      out[y * dw + x] = count > 0 ? sum / count : 0;
    }
  }
  return out;
}

function normalizeVec(v: Float32Array): Float32Array {
  let norm = 0;
  for (let i = 0; i < v.length; i++) norm += v[i] * v[i];
  const inv = norm > 1e-6 ? 1 / Math.sqrt(norm) : 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] * inv;
  return out;
}

let cachedTemplates: GlyphTemplate[] | null = null;

function buildGlyphTemplates(): GlyphTemplate[] {
  if (cachedTemplates) return cachedTemplates;
  const templates: GlyphTemplate[] = [];

  // 1. Always add built-in crisp 5x7 bitmap templates (Node + Browser safe)
  for (const [ch, rows] of Object.entries(BITMAP_5X7)) {
    const raw = new Float32Array(FONT_W * FONT_H);
    let minX = FONT_W;
    let maxX = -1;
    let minY = FONT_H;
    let maxY = -1;
    for (let y = 0; y < FONT_H; y++) {
      for (let x = 0; x < FONT_W; x++) {
        const on = rows[y][x] === '1' ? 1 : 0;
        raw[y * FONT_W + x] = on;
        if (on) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    const cw = Math.max(1, maxX - minX + 1);
    const chH = Math.max(1, maxY - minY + 1);
    const cropped = new Float32Array(cw * chH);
    for (let y = 0; y < chH; y++) {
      for (let x = 0; x < cw; x++) {
        cropped[y * cw + x] = raw[(minY + y) * FONT_W + (minX + x)];
      }
    }
    templates.push({
      char: ch,
      aspect: cw / chH,
      vec: normalizeVec(resampleGrid(cropped, cw, chH, TEMPLATE_W, TEMPLATE_H)),
    });
  }

  // 2. In browser, also render standard sans-serif glyphs onto canvas for crisp modern fonts
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = 48;
    c.height = 48;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      const fonts = [
        '500 28px Arial, Helvetica, sans-serif',
        '600 28px system-ui, -apple-system, sans-serif',
      ];
      for (const font of fonts) {
        for (const ch of Object.keys(BITMAP_5X7)) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, 48, 48);
          ctx.fillStyle = '#000000';
          ctx.font = font;
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'center';
          ctx.fillText(ch, 24, 24);

          const data = ctx.getImageData(0, 0, 48, 48).data;
          let minX = 48;
          let maxX = -1;
          let minY = 48;
          let maxY = -1;
          for (let y = 0; y < 48; y++) {
            for (let x = 0; x < 48; x++) {
              const luma = data[(y * 48 + x) * 4];
              if (luma < 200) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
              }
            }
          }
          if (maxX >= minX && maxY >= minY) {
            const cw = maxX - minX + 1;
            const chH = maxY - minY + 1;
            const buf = new Float32Array(cw * chH);
            for (let y = 0; y < chH; y++) {
              for (let x = 0; x < cw; x++) {
                const luma = data[((minY + y) * 48 + (minX + x)) * 4];
                buf[y * cw + x] = Math.max(0, (255 - luma) / 255);
              }
            }
            templates.push({
              char: ch,
              aspect: cw / chH,
              vec: normalizeVec(resampleGrid(buf, cw, chH, TEMPLATE_W, TEMPLATE_H)),
            });
          }
        }
      }
    }
  }

  cachedTemplates = templates;
  return templates;
}

function matchGlyph(ink: Float32Array, w: number, h: number): string {
  const aspect = w / Math.max(1, h);

  // Fast aspect checks for hyphen and narrow strokes
  if (aspect > 1.7 && h <= Math.max(4, w * 0.55)) {
    return '-';
  }

  const vec = normalizeVec(resampleGrid(ink, w, h, TEMPLATE_W, TEMPLATE_H));
  const templates = buildGlyphTemplates();

  let bestChar = 'I';
  let bestScore = -Infinity;

  for (const tpl of templates) {
    let dot = 0;
    for (let i = 0; i < vec.length; i++) {
      dot += vec[i] * tpl.vec[i];
    }
    const aspectPenalty = Math.abs(aspect - tpl.aspect) * 0.22;
    const score = dot - aspectPenalty;
    if (score > bestScore) {
      bestScore = score;
      bestChar = tpl.char;
    }
  }

  // Narrow vertical bar disambiguation ('I' vs '1' vs '/')
  if ((bestChar === 'I' || bestChar === '1') && aspect < 0.32) {
    return 'I';
  }
  return bestChar;
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp = new Uint16Array((m + 1) * (n + 1));
  for (let i = 0; i <= m; i++) dp[i * (n + 1)] = i;
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i * (n + 1) + j] = Math.min(
        dp[(i - 1) * (n + 1) + j] + 1,
        dp[i * (n + 1) + (j - 1)] + 1,
        dp[(i - 1) * (n + 1) + (j - 1)] + cost
      );
    }
  }
  return dp[m * (n + 1) + n];
}

function normalizeConfusables(token: string): string {
  if (/^\d+\/\d+$/.test(token) || token === '3I4' || token === '314' || token === '3L4') {
    return '3/4';
  }
  if (token === '8') return '&';
  return token;
}

function correctToken(rawToken: string): string {
  const clean = normalizeConfusables(rawToken.toUpperCase());
  if (!clean) return '';
  if (SHEET_VOCABULARY.includes(clean)) return clean;

  // Handle hyphenated compound tokens like "TOP-DOWN" or "STAR-EYES"
  if (clean.includes('-') && clean.length > 3) {
    const parts = clean.split('-').map((p) => correctSingleWord(p));
    const joined = parts.join('-');
    if (SHEET_VOCABULARY.includes(joined)) return joined;
    return joined;
  }
  return correctSingleWord(clean);
}

function correctSingleWord(word: string): string {
  if (!word) return '';
  if (SHEET_VOCABULARY.includes(word)) return word;
  if (word.length <= 1) return word;

  // Map common digit/letter OCR confusions inside alphabetic words
  const alphaMapped = word
    .replace(/0/g, 'O')
    .replace(/1/g, 'I')
    .replace(/5/g, 'S')
    .replace(/8/g, 'B');
  if (SHEET_VOCABULARY.includes(alphaMapped)) return alphaMapped;

  let best = word;
  let bestDist = Infinity;
  const maxAllowed = word.length <= 2 ? 0 : word.length <= 4 ? 1 : word.length <= 6 ? 2 : 3;
  if (maxAllowed === 0) return word;

  for (const dict of SHEET_VOCABULARY) {
    if (dict.length <= 1) continue;
    if (Math.abs(dict.length - word.length) > 2) continue;
    const d = Math.min(levenshtein(word, dict), levenshtein(alphaMapped, dict));
    if (d <= maxAllowed && d < bestDist) {
      bestDist = d;
      best = dict;
    }
  }
  return best;
}

/**
 * Renders text onto an RGBA caption buffer in pure TS using our 5x7 font (useful for testing & labels).
 */
export function paintBitmapCaptionRgba(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  text: string,
  centerX: number,
  topY: number,
  scale = 2,
  color: [number, number, number] = [24, 24, 28]
): void {
  const chars = text.toUpperCase().split('');
  const charAdvance = (FONT_W + 2) * scale;
  const totalW = chars.length * charAdvance - 2 * scale;
  let startX = Math.round(centerX - totalW / 2);

  for (const ch of chars) {
    const glyph = BITMAP_5X7[ch];
    if (glyph) {
      for (let gy = 0; gy < FONT_H; gy++) {
        for (let gx = 0; gx < FONT_W; gx++) {
          if (glyph[gy][gx] !== '1') continue;
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) {
              const px = startX + gx * scale + sx;
              const py = topY + gy * scale + sy;
              if (px >= 0 && px < imgW && py >= 0 && py < imgH) {
                const idx = (py * imgW + px) * 4;
                rgba[idx] = color[0];
                rgba[idx + 1] = color[1];
                rgba[idx + 2] = color[2];
                rgba[idx + 3] = 255;
              }
            }
          }
        }
      }
    }
    startX += charAdvance;
  }
}

/**
 * Reads a caption text line inside the given rectangle of an RGBA image completely offline.
 */
export function recognizeCaptionText(
  rgba: Uint8ClampedArray,
  imgW: number,
  rect: { x: number; y: number; width: number; height: number }
): string {
  const { x: rx, y: ry, width: rw, height: rh } = rect;
  if (rw < 4 || rh < 4) return '';

  // Estimate local background brightness (top 90th percentile of luma in rect)
  let bgLuma = 248;
  let minLuma = 255;
  for (let y = ry; y < ry + rh; y++) {
    for (let x = rx; x < rx + rw; x++) {
      const idx = (y * imgW + x) * 4;
      if (rgba[idx + 3] < 40) continue;
      const luma = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
      if (luma < minLuma) minLuma = luma;
    }
  }
  if (bgLuma - minLuma < 45) return '';
  const threshold = minLuma + (bgLuma - minLuma) * 0.55;

  // Tightly crop vertical text band
  let minY = ry + rh;
  let maxY = ry - 1;
  let minX = rx + rw;
  let maxX = rx - 1;
  for (let y = ry; y < ry + rh; y++) {
    for (let x = rx; x < rx + rw; x++) {
      const idx = (y * imgW + x) * 4;
      if (rgba[idx + 3] < 40) continue;
      const luma = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
      if (luma <= threshold) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
  }
  if (maxX < minX || maxY < minY) return '';
  const lineH = maxY - minY + 1;
  const lineW = maxX - minX + 1;
  if (lineH < 4 || lineW < 4) return '';

  // Column ink counts across the text band
  const colInk = new Uint16Array(lineW);
  for (let x = 0; x < lineW; x++) {
    let count = 0;
    for (let y = minY; y <= maxY; y++) {
      const idx = (y * imgW + (minX + x)) * 4;
      if (rgba[idx + 3] < 40) continue;
      const luma = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
      if (luma <= threshold) count++;
    }
    colInk[x] = count;
  }

  // Segment glyph runs separated by empty columns, and detect word gaps
  const glyphBoxes: Array<{ x0: number; x1: number; gapBefore: number }> = [];
  let gStart = -1;
  let lastEnd = -1;
  const widths: number[] = [];

  for (let x = 0; x < lineW; x++) {
    if (colInk[x] > 0) {
      if (gStart === -1) gStart = x;
    } else if (gStart !== -1) {
      const x1 = x - 1;
      const gap = lastEnd === -1 ? 0 : gStart - lastEnd - 1;
      glyphBoxes.push({ x0: gStart, x1, gapBefore: gap });
      widths.push(x1 - gStart + 1);
      lastEnd = x1;
      gStart = -1;
    }
  }
  if (gStart !== -1) {
    const x1 = lineW - 1;
    const gap = lastEnd === -1 ? 0 : gStart - lastEnd - 1;
    glyphBoxes.push({ x0: gStart, x1, gapBefore: gap });
    widths.push(x1 - gStart + 1);
  }

  if (glyphBoxes.length === 0) return '';

  // Split overly wide touching glyph pairs (e.g. > 1.35 * lineH) at lowest ink valley
  const splitBoxes: Array<{ x0: number; x1: number; gapBefore: number }> = [];
  for (const box of glyphBoxes) {
    const bw = box.x1 - box.x0 + 1;
    if (bw > lineH * 1.35 && bw >= 8) {
      const midStart = box.x0 + Math.floor(bw * 0.32);
      const midEnd = box.x0 + Math.floor(bw * 0.68);
      let splitX = Math.floor((box.x0 + box.x1) / 2);
      let minVal = Infinity;
      for (let x = midStart; x <= midEnd; x++) {
        if (colInk[x] < minVal) {
          minVal = colInk[x];
          splitX = x;
        }
      }
      if (splitX > box.x0 && splitX < box.x1) {
        splitBoxes.push({ x0: box.x0, x1: splitX - 1, gapBefore: box.gapBefore });
        splitBoxes.push({ x0: splitX + 1, x1: box.x1, gapBefore: 0 });
        continue;
      }
    }
    splitBoxes.push(box);
  }

  const positiveGaps = splitBoxes
    .slice(1)
    .map((b) => b.gapBefore)
    .filter((g) => g > 0)
    .sort((a, b) => a - b);
  const minGap = positiveGaps[0] ?? 1;
  const maxGap = positiveGaps[positiveGaps.length - 1] ?? minGap;
  const wordGapThreshold =
    maxGap >= minGap * 2.1 && maxGap >= 3
      ? Math.max(Math.round(lineH * 0.42), Math.round(minGap + (maxGap - minGap) * 0.48))
      : Math.max(3, Math.round(lineH * 0.48));
  const tokens: string[] = [];
  let currentToken = '';

  for (let idxBox = 0; idxBox < splitBoxes.length; idxBox++) {
    const box = splitBoxes[idxBox];
    if (idxBox > 0 && box.gapBefore >= wordGapThreshold && currentToken) {
      tokens.push(currentToken);
      currentToken = '';
    }

    // Tight crop glyph vertically inside [minY..maxY]
    let gy0 = maxY;
    let gy1 = minY;
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX + box.x0; x <= minX + box.x1; x++) {
        const idx = (y * imgW + x) * 4;
        if (rgba[idx + 3] < 40) continue;
        const luma = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
        if (luma <= threshold) {
          if (y < gy0) gy0 = y;
          if (y > gy1) gy1 = y;
        }
      }
    }
    const gw = box.x1 - box.x0 + 1;
    const gh = Math.max(1, gy1 - gy0 + 1);
    const ink = new Float32Array(gw * gh);
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        const idx = ((gy0 + y) * imgW + (minX + box.x0 + x)) * 4;
        if (rgba[idx + 3] < 40) continue;
        const luma = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
        ink[y * gw + x] = luma <= threshold ? Math.min(1, (bgLuma - luma) / (bgLuma - minLuma + 1)) : 0;
      }
    }

    currentToken += matchGlyph(ink, gw, gh);
  }
  if (currentToken) tokens.push(currentToken);

  return tokens
    .map(correctToken)
    .filter(Boolean)
    .join(' ');
}

/**
 * Classifies a recognized character-sheet caption into ViewSlot & semantic panel category.
 */
export function parseSheetCaption(rawText: string): CaptionParseResult {
  const cleanLabel = rawText.trim().replace(/\s+/g, ' ');
  const upper = cleanLabel.toUpperCase();

  if (!upper) {
    return {
      rawText,
      cleanLabel: '',
      category: 'other',
      slot: null,
      confidence: 0,
    };
  }

  // 1. Expressions / Moods
  if (
    /(HAPPY|SMILE|SURPRISED|CONFUSED|EXCITED|STAR|DETERMINED|ANGRY|SAD|WINK|BLINK|LAUGH)/.test(
      upper
    )
  ) {
    return {
      rawText,
      cleanLabel,
      category: 'expression',
      slot: null,
      confidence: 0.94,
    };
  }

  // 2. Close-up detail crops
  if (/(CLOSE-UP|CLOSE UP|CHEST|DETAIL)/.test(upper)) {
    return {
      rawText,
      cleanLabel,
      category: 'closeup',
      slot: null,
      confidence: 0.92,
    };
  }

  // 3. Auxiliary camera angles (Top-Down, High/Low Angle, Over-the-Shoulder)
  if (/(TOP-DOWN|TOP DOWN|HIGH-ANGLE|HIGH ANGLE|LOW-ANGLE|LOW ANGLE|OVER-THE-SHOULDER|SHOULDER|HERO)/.test(upper)) {
    const slot: ViewSlot | null = upper.includes('3/4') ? 'threeQuarter' : null;
    return {
      rawText,
      cleanLabel,
      category: 'angle-view',
      slot,
      confidence: 0.9,
    };
  }

  // 4. 3/4 or Isometric views
  if (/(3\/4|THREE QUARTER|THREE-QUARTER|ISOMETRIC)/.test(upper)) {
    return {
      rawText,
      cleanLabel,
      category: upper.includes('BACK') ? 'angle-view' : 'core-view',
      slot: 'threeQuarter',
      confidence: upper.includes('FRONT') ? 0.95 : 0.88,
    };
  }

  // 5. Core orthographic turnaround views (English + Spanish + French + Hindi + Japanese)
  if (/\b(FRONT|FRENTE|DEVANT|SAMNE|MAE)\b/.test(upper) || /(सामने|正面)/.test(rawText)) {
    return { rawText, cleanLabel, category: 'core-view', slot: 'front', confidence: 0.97 };
  }
  if (/\b(BACK|REAR|ESPALDA|DOS|PICHE|USHIRO)\b/.test(upper) || /(पीछे|背面)/.test(rawText)) {
    return { rawText, cleanLabel, category: 'core-view', slot: 'back', confidence: 0.96 };
  }
  if (/\b(LEFT|IZQUIERDA|GAUCHE|BAAYA|HIDARI)\b/.test(upper) || /(बायां|बायाँ|左)/.test(rawText)) {
    return { rawText, cleanLabel, category: 'core-view', slot: 'left', confidence: 0.96 };
  }
  if (/\b(RIGHT|DERECHA|DROITE|DAAYA|MIGI)\b/.test(upper) || /(दायां|दायाँ|右)/.test(rawText)) {
    return { rawText, cleanLabel, category: 'core-view', slot: 'right', confidence: 0.96 };
  }

  return {
    rawText,
    cleanLabel,
    category: 'other',
    slot: null,
    confidence: 0.5,
  };
}
