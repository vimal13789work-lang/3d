export function sampleTriplaneBilinear(
  triplanes: Float32Array, // shape [1, 3, C, H, W] flattened, or [3, C, H, W]
  C: number,
  H: number,
  W: number,
  x: number,
  y: number,
  z: number,
  halfExtent: number,
  outBuffer: Float32Array,
  outOffset: number
): void {
  const nx = Math.min(1, Math.max(0, (x / (2 * halfExtent) + 0.5)));
  const ny = Math.min(1, Math.max(0, (y / (2 * halfExtent) + 0.5)));
  const nz = Math.min(1, Math.max(0, (z / (2 * halfExtent) + 0.5)));

  const planeSize = C * H * W;

  const samplePlane = (planeIdx: number, uCoord: number, vCoord: number) => {
    const planeOffset = planeIdx * planeSize;
    const uf = uCoord * (W - 1);
    const vf = vCoord * (H - 1);

    const u0 = Math.floor(uf);
    const u1 = Math.min(W - 1, u0 + 1);
    const v0 = Math.floor(vf);
    const v1 = Math.min(H - 1, v0 + 1);

    const du = uf - u0;
    const dv = vf - v0;

    const w00 = (1 - du) * (1 - dv);
    const w10 = du * (1 - dv);
    const w01 = (1 - du) * dv;
    const w11 = du * dv;

    for (let c = 0; c < C; c++) {
      const channelBase = planeOffset + c * H * W;
      const val00 = triplanes[channelBase + v0 * W + u0];
      const val10 = triplanes[channelBase + v0 * W + u1];
      const val01 = triplanes[channelBase + v1 * W + u0];
      const val11 = triplanes[channelBase + v1 * W + u1];

      const val = val00 * w00 + val10 * w10 + val01 * w01 + val11 * w11;
      outBuffer[outOffset + planeIdx * C + c] = val;
    }
  };

  samplePlane(0, nx, ny); // XY plane
  samplePlane(1, nx, nz); // XZ plane
  samplePlane(2, ny, nz); // YZ plane
}
