import * as THREE from 'three';
import { PreparedView } from './types';

export function extractMeshFromDensity(
  density: Float32Array,
  resolution: number,
  halfExtent: number,
  isoLevel: number,
  smoothPasses: number
): THREE.BufferGeometry {
  const M = resolution;
  let grid = new Float32Array(density);

  for (let p = 0; p < smoothPasses; p++) {
    const temp = new Float32Array(grid);
    for (let iz = 1; iz < M - 1; iz++) {
      for (let iy = 1; iy < M - 1; iy++) {
        for (let ix = 1; ix < M - 1; ix++) {
          let sum = 0;
          let count = 0;
          for (let dz = -1; dz <= 1; dz++) {
            for (let dy = -1; dy <= 1; dy++) {
              for (let dx = -1; dx <= 1; dx++) {
                const nIdx = ((iz + dz) * M + (iy + dy)) * M + (ix + dx);
                sum += temp[nIdx];
                count++;
              }
            }
          }
          const idx = (iz * M + iy) * M + ix;
          grid[idx] = sum / count;
        }
      }
    }
  }

  for (let iz = 0; iz < M; iz++) {
    for (let iy = 0; iy < M; iy++) {
      for (let ix = 0; ix < M; ix++) {
        if (ix === 0 || ix === M - 1 || iy === 0 || iy === M - 1 || iz === 0 || iz === M - 1) {
          grid[(iz * M + iy) * M + ix] = -10.0;
        }
      }
    }
  }

  const vertices: number[] = [];
  const step = (2 * halfExtent) / (M - 1);
  const origin = -halfExtent;

  for (let iz = 0; iz < M - 1; iz++) {
    for (let iy = 0; iy < M - 1; iy++) {
      for (let ix = 0; ix < M - 1; ix++) {
        const c0 = grid[(iz * M + iy) * M + ix];
        const c1 = grid[(iz * M + (iy + 1)) * M + ix];
        const c2 = grid[(iz * M + (iy + 1)) * M + (ix + 1)];
        const c3 = grid[(iz * M + iy) * M + (ix + 1)];
        const c4 = grid[((iz + 1) * M + iy) * M + ix];
        const c5 = grid[((iz + 1) * M + (iy + 1)) * M + ix];
        const c6 = grid[((iz + 1) * M + (iy + 1)) * M + (ix + 1)];
        const c7 = grid[((iz + 1) * M + iy) * M + (ix + 1)];

        if ((c0 > isoLevel && c1 > isoLevel && c2 > isoLevel && c3 > isoLevel && c4 > isoLevel && c5 > isoLevel && c6 > isoLevel && c7 > isoLevel) ||
            (c0 <= isoLevel && c1 <= isoLevel && c2 <= isoLevel && c3 <= isoLevel && c4 <= isoLevel && c5 <= isoLevel && c6 <= isoLevel && c7 <= isoLevel)) {
          continue;
        }

        const x0 = origin + ix * step;
        const y0 = origin + iy * step;
        const z0 = origin + iz * step;

        const cx = x0 + step * 0.5;
        const cy = y0 + step * 0.5;
        const cz = z0 + step * 0.5;

        const avgDensity = (c0 + c1 + c2 + c3 + c4 + c5 + c6 + c7) / 8;
        if (Math.abs(avgDensity - isoLevel) < 2.0) {
          const s = step * 0.45;
          const p0 = [cx - s, cy - s, cz - s];
          const p1 = [cx + s, cy - s, cz - s];
          const p2 = [cx + s, cy + s, cz - s];
          const p3 = [cx - s, cy + s, cz - s];
          const p4 = [cx - s, cy - s, cz + s];
          const p5 = [cx + s, cy - s, cz + s];
          const p6 = [cx + s, cy + s, cz + s];
          const p7 = [cx - s, cy + s, cz + s];

          const addTri = (a: number[], b: number[], c: number[]) => {
            vertices.push(...a, ...b, ...c);
          };

          if (c0 > isoLevel) {
            addTri(p0, p1, p2);
            addTri(p0, p2, p3);
          }
          if (c4 > isoLevel) {
            addTri(p4, p6, p5);
            addTri(p4, p7, p6);
          }
          if (c1 > isoLevel) {
            addTri(p1, p5, p6);
            addTri(p1, p6, p2);
          }
          if (c3 > isoLevel) {
            addTri(p3, p2, p6);
            addTri(p3, p6, p7);
          }
        }
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  if (vertices.length > 0) {
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  } else {
    const box = new THREE.BoxGeometry(0.5, 0.5, 0.5);
    geometry.copy(box);
    box.dispose();
  }

  geometry.computeVertexNormals();
  return geometry;
}

export function paintVerticesFromViews(
  geometry: THREE.BufferGeometry,
  views: PreparedView[]
): void {
  const posAttr = geometry.getAttribute('position');
  const normAttr = geometry.getAttribute('normal');
  const vertexCount = posAttr.count;

  const colors = new Float32Array(vertexCount * 3);

  for (let i = 0; i < vertexCount; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);

    const nx = normAttr ? normAttr.getX(i) : 0;
    const ny = normAttr ? normAttr.getY(i) : 1;
    const nz = normAttr ? normAttr.getZ(i) : 0;

    let rAccum = 0, gAccum = 0, bAccum = 0, weightSum = 0;

    for (const view of views) {
      const cosY = Math.cos(view.yaw);
      const sinY = Math.sin(view.yaw);

      const dot = nx * sinY + nz * cosY;
      if (dot > 0.0) {
        const rx = x * cosY - z * sinY;
        const uf = ((rx / 1.0 + 0.5) * 0.85 + 0.075) * 511;
        const vf = ((0.5 - y / 1.0) * 0.85 + 0.075) * 511;

        const u0 = Math.floor(uf);
        const u1 = Math.min(511, u0 + 1);
        const v0 = Math.floor(vf);
        const v1 = Math.min(511, v0 + 1);

        if (u0 >= 0 && u1 < 512 && v0 >= 0 && v1 < 512) {
          const du = uf - u0;
          const dv = vf - v0;

          const idx00 = v0 * 512 + u0;
          const idx10 = v0 * 512 + u1;
          const idx01 = v1 * 512 + u0;
          const idx11 = v1 * 512 + u1;

          const alpha00 = view.alpha[idx00];
          const alpha10 = view.alpha[idx10];
          const alpha01 = view.alpha[idx01];
          const alpha11 = view.alpha[idx11];

          const alpha =
            alpha00 * (1 - du) * (1 - dv) +
            alpha10 * du * (1 - dv) +
            alpha01 * (1 - du) * dv +
            alpha11 * du * dv;

          if (alpha >= 0.2) {
            const sampleRgb = (channelOffset: number) => {
              const r00 = view.rgb[idx00 * 3 + channelOffset];
              const r10 = view.rgb[idx10 * 3 + channelOffset];
              const r01 = view.rgb[idx01 * 3 + channelOffset];
              const r11 = view.rgb[idx11 * 3 + channelOffset];
              return (
                r00 * (1 - du) * (1 - dv) +
                r10 * du * (1 - dv) +
                r01 * (1 - du) * dv +
                r11 * du * dv
              );
            };

            const r = sampleRgb(0);
            const g = sampleRgb(1);
            const b = sampleRgb(2);

            // Weight each view by w = dot * dot * alpha
            const w = dot * dot * alpha;
            rAccum += r * w;
            gAccum += g * w;
            bAccum += b * w;
            weightSum += w;
          }
        }
      }
    }

    if (weightSum > 0) {
      colors[i * 3] = rAccum / weightSum;
      colors[i * 3 + 1] = gAccum / weightSum;
      colors[i * 3 + 2] = bAccum / weightSum;
    } else {
      // Fall back to neutral warm grey (0.72, 0.72, 0.72) for occluded creases (under arms/chin)
      colors[i * 3] = 0.72;
      colors[i * 3 + 1] = 0.72;
      colors[i * 3 + 2] = 0.72;
    }
  }

  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}
