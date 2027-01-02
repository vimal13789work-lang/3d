import { IMAGE_SIZE, ViewFrame } from './views';

// Constants from the reference TripoSR code and its published config.
const RADIUS = 0.87;
const VISIBLE_HEIGHT = 2 * 1.9 * Math.tan((20 * Math.PI) / 180); // camera 1.9 away, 40 degree fov
const DENSITY_THRESHOLD = 25;
const DENSITY_BIAS = -1;

/**
 * Converts our axes (x right, y up, z to the viewer) into TripoSR's normalised plane
 * coordinates. TripoSR uses x to the viewer, y right, z up.
 */
export function createTripoMapper(front: ViewFrame) {
  const scale = ((front.pixelsPerUnit / IMAGE_SIZE) * VISIBLE_HEIGHT) / RADIUS;
  return (x: number, y: number, z: number, out: Float32Array): void => {
    const right = x * front.cos - z * front.sin;
    const towards = x * front.sin + z * front.cos;
    out[0] = towards * scale;
    out[1] = right * scale;
    out[2] = y * scale;
  };
}

/** Samples the XY, XZ and YZ planes at a point in [-1, 1]^3 and joins the features. */
export function sampleTriplane(
  planes: Float32Array,
  C: number,
  H: number,
  W: number,
  point: Float32Array,
  out: Float32Array,
  outOffset: number
): void {
  samplePlane(planes, 0, C, H, W, point[0], point[1], out, outOffset);
  samplePlane(planes, 1, C, H, W, point[0], point[2], out, outOffset);
  samplePlane(planes, 2, C, H, W, point[1], point[2], out, outOffset);
}

/** Same as PyTorch grid_sample with align_corners=False and zero padding. */
function samplePlane(
  planes: Float32Array,
  plane: number,
  C: number,
  H: number,
  W: number,
  a: number,
  b: number,
  out: Float32Array,
  outOffset: number
): void {
  const u = ((a + 1) * W - 1) / 2;
  const v = ((b + 1) * H - 1) / 2;
  const u0 = Math.floor(u);
  const v0 = Math.floor(v);
  const fu = u - u0;
  const fv = v - v0;
  const base = plane * C * H * W;
  const target = outOffset + plane * C;
  for (let c = 0; c < C; c++) out[target + c] = 0;
  for (let k = 0; k < 4; k++) {
    const x = u0 + (k & 1);
    const y = v0 + (k >> 1);
    if (x < 0 || y < 0 || x >= W || y >= H) continue;
    const weight = (k & 1 ? fu : 1 - fu) * (k >> 1 ? fv : 1 - fv);
    for (let c = 0; c < C; c++) {
      out[target + c] += weight * planes[base + (c * H + y) * W + x];
    }
  }
}

/**
 * Turns decoder output into "positive inside" values. Exports differ: some already apply
 * exp(), which can never be negative, others give the raw value.
 */
export function normaliseDensity(values: Float32Array): void {
  let activated = true;
  for (let i = 0; i < values.length; i++) {
    if (values[i] < 0) {
      activated = false;
      break;
    }
  }
  const surface = Math.log(DENSITY_THRESHOLD);
  for (let i = 0; i < values.length; i++) {
    values[i] = (activated ? Math.log(Math.max(1e-6, values[i])) : values[i] + DENSITY_BIAS) - surface;
  }
}
