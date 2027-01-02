/** Background removal working on raw RGBA pixels. Returns alpha 0..1 per pixel. */
export function computeAlpha(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  tolerance: number
): Float32Array {
  const n = w * h;
  const alpha = new Float32Array(n);

  // A photo only counts as "already cut out" when a real share of it is see-through.
  let clear = 0;
  for (let i = 0; i < n; i++) if (data[i * 4 + 3] < 128) clear++;
  if (clear > n * 0.01) {
    for (let i = 0; i < n; i++) alpha[i] = data[i * 4 + 3] / 255;
    return keepMainParts(alpha, w, h);
  }

  const corners = cornerColours(data, w, h);
  const feather = 0.08;

  // Distance from the background colour, blended between the four corners so that
  // soft gradients and vignettes are followed.
  const distance = (i: number): number => {
    const fx = (i % w) / Math.max(1, w - 1);
    const fy = Math.floor(i / w) / Math.max(1, h - 1);
    let sum = 0;
    for (let c = 0; c < 3; c++) {
      const top = corners[0][c] * (1 - fx) + corners[1][c] * fx;
      const bottom = corners[2][c] * (1 - fx) + corners[3][c] * fx;
      const d = (data[i * 4 + c] - (top * (1 - fy) + bottom * fy)) / 255;
      sum += d * d;
    }
    return Math.sqrt(sum);
  };

  alpha.fill(1);
  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);
  let tail = 0;
  const push = (i: number) => {
    if (!visited[i]) {
      visited[i] = 1;
      queue[tail++] = i;
    }
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }

  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    const d = distance(i);
    if (d > tolerance) {
      // Soft edge pixel: partly transparent, but the fill must not travel through it,
      // otherwise it leaks into characters whose colours are close to the background.
      alpha[i] = Math.min(1, (d - tolerance) / feather);
      continue;
    }
    alpha[i] = 0;
    const x = i % w;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (i >= w) push(i - w);
    if (i < n - w) push(i + w);
  }

  return keepMainParts(alpha, w, h);
}

function cornerColours(data: Uint8ClampedArray, w: number, h: number): number[][] {
  const size = Math.max(1, Math.min(8, Math.floor(w / 4), Math.floor(h / 4)));
  const mean = (sx: number, sy: number): number[] => {
    const sum = [0, 0, 0];
    for (let y = sy; y < sy + size; y++) {
      for (let x = sx; x < sx + size; x++) {
        for (let c = 0; c < 3; c++) sum[c] += data[(y * w + x) * 4 + c];
      }
    }
    return sum.map((v) => v / (size * size));
  };
  const corners = [mean(0, 0), mean(w - size, 0), mean(0, h - size), mean(w - size, h - size)];

  // A corner far from the median is probably covered by the character: ignore it.
  const median = [0, 1, 2].map((c) => {
    const s = corners.map((k) => k[c]).sort((a, b) => a - b);
    return (s[1] + s[2]) / 2;
  });
  return corners.map((k) =>
    Math.hypot(k[0] - median[0], k[1] - median[1], k[2] - median[2]) > 50 ? median : k
  );
}

/** Drops specks, stray text and watermarks: parts under 2% of the largest one. */
function keepMainParts(alpha: Float32Array, w: number, h: number): Float32Array {
  const n = w * h;
  const label = new Int32Array(n);
  const stack = new Int32Array(n);
  const sizes = [0];
  for (let s = 0; s < n; s++) {
    if (label[s] || alpha[s] <= 0.5) continue;
    const id = sizes.length;
    let top = 0;
    let size = 0;
    stack[top++] = s;
    label[s] = id;
    while (top > 0) {
      const i = stack[--top];
      size++;
      const x = i % w;
      const visit = (j: number) => {
        if (!label[j] && alpha[j] > 0.5) {
          label[j] = id;
          stack[top++] = j;
        }
      };
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (i >= w) visit(i - w);
      if (i < n - w) visit(i + w);
    }
    sizes.push(size);
  }
  let largest = 0;
  for (const s of sizes) largest = Math.max(largest, s);
  for (let i = 0; i < n; i++) {
    if (label[i] && sizes[label[i]] < largest * 0.02) alpha[i] = 0;
  }
  return alpha;
}
