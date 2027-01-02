import type { ViewId } from '../types';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Panel {
  figure: Rect;
  /** Area below the figure where a caption would be. Null when nothing is written there. */
  caption: Rect | null;
}

/**
 * Finds every separate figure in a picture, in reading order. An ordinary photo gives one
 * panel, a character sheet gives one per pose.
 */
export function findPanels(alpha: Float32Array, w: number, h: number): Panel[] {
  const parts = components(alpha, w, h);
  if (parts.length === 0) return [];
  const tallest = Math.max(...parts.map((p) => p.h));
  const figures = parts.filter((p) => p.h >= tallest * 0.45);
  const small = parts.filter((p) => p.h < tallest * 0.45);

  // Loose pieces (a hand, a hat) belong to the figure whose box they touch.
  const near = tallest * 0.03;
  const captions: Rect[] = [];
  for (const piece of small) {
    const owner = figures.find(
      (f) =>
        piece.x < f.x + f.w + near && piece.x + piece.w > f.x - near &&
        piece.y + piece.h / 2 > f.y - near && piece.y + piece.h / 2 < f.y + f.h
    );
    if (owner) Object.assign(owner, union(owner, piece));
    else captions.push(piece);
  }
  // Two big pieces that overlap are one character, for example a body and a separate head.
  for (let i = 0; i < figures.length; i++) {
    for (let j = figures.length - 1; j > i; j--) {
      const a = figures[i], b = figures[j];
      const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (overlapX > 0 && overlapY > 0) {
        figures[i] = union(a, b);
        figures.splice(j, 1);
      }
    }
  }

  const panels = figures.map((figure) => {
    let caption: Rect | null = null;
    for (const c of captions) {
      const below = c.y - (figure.y + figure.h);
      const middle = c.x + c.w / 2;
      const reach = Math.max(figure.w, figure.h * 0.6);
      const nearest = figures.every(
        (f) =>
          Math.abs(f.y - figure.y) > figure.h * 0.5 ||
          Math.abs(f.x + f.w / 2 - middle) >= Math.abs(figure.x + figure.w / 2 - middle)
      );
      if (below >= -near && below < figure.h * 0.25 && Math.abs(middle - (figure.x + figure.w / 2)) < reach && nearest) {
        caption = caption ? union(caption, c) : c;
      }
    }
    return { figure, caption };
  });
  return readingOrder(panels);
}

function readingOrder(panels: Panel[]): Panel[] {
  const rows: Panel[][] = [];
  const bottom = (p: Panel) => p.figure.y + p.figure.h;
  for (const p of [...panels].sort((a, b) => bottom(a) - bottom(b))) {
    const row = rows.find((r) => Math.abs(bottom(r[0]) - bottom(p)) < p.figure.h * 0.4);
    if (row) row.push(p);
    else rows.push([p]);
  }
  return rows.flatMap((r) => r.sort((a, b) => a.figure.x - b.figure.x));
}

function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

function components(alpha: Float32Array, w: number, h: number): Rect[] {
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const found: Rect[] = [];
  for (let s = 0; s < alpha.length; s++) {
    if (seen[s] || alpha[s] < 0.5) continue;
    let top = 0, size = 0;
    let x0 = w, x1 = 0, y0 = h, y1 = 0;
    stack[top++] = s;
    seen[s] = 1;
    while (top > 0) {
      const i = stack[--top];
      const x = i % w;
      const y = (i - x) / w;
      size++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (x + dx < 0 || x + dx >= w || y + dy < 0 || y + dy >= h) continue;
          const j = i + dy * w + dx;
          if (!seen[j] && alpha[j] >= 0.5) {
            seen[j] = 1;
            stack[top++] = j;
          }
        }
      }
    }
    if (size >= 6) found.push({ x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 });
  }
  return found;
}

export type CaptionMeaning = ViewId | 'side' | 'unused' | null;

/** Understands captions and file names such as "FRONT-LEFT 3/4 VIEW". Null = no idea. */
export function readCaption(text: string): CaptionMeaning {
  const t = ` ${text.toUpperCase().replace(/[^A-Z0-9/]+/g, ' ')} `;
  const has = (pattern: string) => new RegExp(`(?<![A-Z])(?:${pattern})(?![A-Z])`).test(t);
  const front = has('FRONT');
  const back = has('BACK|REAR|BEHIND');
  const left = has('LEFT|LEET|LEFI');
  const right = has('RIGHT');
  const quarter = has('3/4|3 4|34|QUARTER|THREE|ISOMETRIC|DIAGONAL');
  if (has('LOW|HIGH|TOP|DOWN|OVERHEAD|BOTTOM|BIRD|WORM|ABOVE|BELOW|CLOSE|CLOSEUP|DETAIL|EXPRESSION|HEAD|FACE')) return 'unused';
  if (back && (quarter || left || right)) return 'unused';
  if ((front && (left || right)) || quarter) return right ? 'unused' : 'three_quarter';
  if (front) return 'front';
  if (back) return 'back';
  if (left) return 'left';
  if (right) return 'right';
  return has('SIDE|PROFILE') ? 'side' : null;
}

/** One cut-out figure, scaled to LOOK_SIZE, used for judging which side it shows. */
export interface Look {
  rgba: Uint8ClampedArray;
  size: number;
  /** Height in the original picture. Figures seen from above look shorter than the rest. */
  height: number;
}

interface Traits {
  width: number;
  symmetry: number;
  eyes: number;
  /** Positive when the feet point to the right of the picture. */
  facing: number;
}

/**
 * Decides which view each figure shows. Captions win; figures without one are judged by
 * outline width, symmetry, eyes and the direction of the feet.
 */
export function assignViews(looks: Look[], captions: CaptionMeaning[]): (ViewId | null)[] {
  const result: (ViewId | null)[] = looks.map(() => null);
  const taken = new Set<ViewId>();
  const give = (i: number, id: ViewId) => {
    if (result[i] || taken.has(id)) return;
    result[i] = id;
    taken.add(id);
  };
  captions.forEach((c, i) => {
    if (c && c !== 'side' && c !== 'unused') give(i, c);
  });

  const open = looks.map((_, i) => i).filter((i) => !captions[i] || captions[i] === 'side');
  if (open.length === 0) return result;
  const traits = new Map(open.map((i) => [i, measure(looks[i])]));
  const get = (i: number) => traits.get(i)!;
  const side = (i: number) => give(i, get(i).facing >= 0 ? 'right' : 'left');
  const otherSide = (i: number) => give(i, taken.has('right') ? 'left' : 'right');

  for (const i of open) if (captions[i] === 'side') { side(i); otherSide(i); }
  const unknown = open.filter((i) => !captions[i]);
  if (unknown.length === 0) return result;
  if (looks.length === 1) {
    give(0, 'front');
    return result;
  }

  // Front and back are the wide, symmetric ones.
  const tallest = Math.max(...looks.map((l) => l.height));
  const upright = (i: number) => looks.length <= 5 || looks[i].height > tallest * 0.95;
  const balanced = unknown.filter((i) => get(i).symmetry > 0.8 && upright(i));
  const widest = Math.max(0, ...balanced.map((i) => get(i).width));
  const facingUs = balanced
    .filter((i) => get(i).width > widest * 0.85)
    .sort((a, b) => get(b).symmetry - get(a).symmetry)
    .slice(0, looks.length > 5 ? undefined : 2)
    .sort((a, b) => a - b);
  if (facingUs.length > 0) {
    // The first picture with good eyes is the front one. Sheets show the plain views first.
    const bestEyes = Math.max(...facingUs.map((i) => get(i).eyes));
    give(facingUs.find((i) => get(i).eyes >= bestEyes - 0.15)!, 'front');
    const eyeless = facingUs.filter((i) => !result[i] && get(i).eyes < 0.5);
    const straightest = Math.max(0, ...eyeless.map((i) => get(i).symmetry));
    for (const i of eyeless) if (get(i).symmetry > straightest - 0.03) give(i, 'back');
    if (facingUs.length === 2) for (const i of facingUs) give(i, 'back');
  }
  const rest = unknown
    .filter((i) => !result[i] && !facingUs.includes(i))
    .sort((a, b) => get(a).width - get(b).width);
  // The narrowest remaining figure is a profile, and so is anything about equally narrow.
  for (const i of rest) {
    if (get(i).width > get(rest[0]).width * 1.15) break;
    side(i);
    otherSide(i);
  }
  for (const i of rest) if (get(i).facing < 0 && get(i).eyes > 0) give(i, 'three_quarter');
  if (!taken.has('front')) for (const i of unknown) give(i, 'front');
  return result;
}

function measure({ rgba, size: S }: Look): Traits {
  const solid = (x: number, y: number) => x >= 0 && x < S && rgba[(y * S + x) * 4 + 3] > 127;
  let x0 = S, x1 = 0, y0 = S, y1 = 0;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      if (!solid(x, y)) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;

  let both = 0, either = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const a = solid(x, y), b = solid(x0 + x1 - x, y);
      if (a && b) both++;
      if (a || b) either++;
    }
  }

  // Toes reach forward: compare the middle of the feet with the middle of the ankles.
  const middle = (from: number, to: number) => {
    let sum = 0, count = 0;
    for (let y = Math.round(y0 + h * from); y < y0 + h * to; y++) {
      for (let x = x0; x <= x1; x++) if (solid(x, y)) { sum += x; count++; }
    }
    return count ? sum / count : (x0 + x1) / 2;
  };
  const facing = (middle(0.95, 1) - middle(0.84, 0.92)) / h;
  return { width: w / h, symmetry: both / Math.max(1, either), facing, eyes: eyeScore(rgba, S, x0, y0, w, h) };
}

/** Looks for two similar dark spots at the same height in the upper half. 0 = none, 1 = perfect. */
function eyeScore(rgba: Uint8ClampedArray, S: number, x0: number, y0: number, w: number, h: number): number {
  const dark = new Float32Array(S * S);
  for (let y = y0; y < y0 + h * 0.6; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const p = (y * S + x) * 4;
      if (rgba[p + 3] > 200 && rgba[p] * 0.3 + rgba[p + 1] * 0.59 + rgba[p + 2] * 0.11 < 75) dark[y * S + x] = 1;
    }
  }
  const spots = components(dark, S, S).filter(
    (s) => s.w < w * 0.3 && s.h < h * 0.2 && s.w * s.h > w * h * 0.0002 && s.w < s.h * 5 && s.h < s.w * 4
  );
  let best = 0;
  for (const a of spots) {
    for (const b of spots) {
      const gap = (b.x + b.w / 2 - a.x - a.w / 2) / w;
      if (gap < 0.08 || gap > 0.6) continue;
      const level = Math.abs(a.y + a.h / 2 - b.y - b.h / 2) / h;
      const center = Math.abs((a.x + a.w / 2 + b.x + b.w / 2) / 2 - x0 - w / 2) / w;
      const alike = Math.min(a.w * a.h, b.w * b.h) / Math.max(a.w * a.h, b.w * b.h);
      best = Math.max(best, alike * Math.max(0, 1 - level * 25) * Math.max(0, 1 - center * 5));
    }
  }
  return best;
}
