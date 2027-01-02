export interface SurfaceMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

/** Blurs the grid slightly, then extracts one closed, smooth, indexed surface. */
export function extractSurface(
  source: Float32Array,
  M: number,
  halfExtent: number,
  smoothPasses: number
): SurfaceMesh {
  let field = Float32Array.from(source);
  for (let p = 0; p < smoothPasses; p++) field = blurGrid(field, M);

  const step = (2 * halfExtent) / (M - 1);
  // Nothing may touch the border of the grid, otherwise the surface would have a hole there.
  for (let iz = 0; iz < M; iz++) {
    for (let iy = 0; iy < M; iy++) {
      for (let ix = 0; ix < M; ix++) {
        if (ix % (M - 1) === 0 || iy % (M - 1) === 0 || iz % (M - 1) === 0) {
          field[(iz * M + iy) * M + ix] = -step;
        }
      }
    }
  }

  const raw = surfaceNets(field, M, halfExtent, step);
  const mesh = dropSmallParts(raw.positions, raw.indices);
  if (mesh.indices.length === 0) {
    throw new Error('The photos do not overlap into a shape. Check that each photo is in the right slot.');
  }
  relax(mesh.positions, mesh.indices, 2 + smoothPasses * 4);
  return { ...mesh, normals: computeNormals(mesh.positions, mesh.indices) };
}

/** Naive Surface Nets: one vertex per crossed cell, one quad per crossed grid edge. */
function surfaceNets(field: Float32Array, M: number, halfExtent: number, step: number) {
  const cellVertex = new Int32Array(M * M * M).fill(-1);
  const positions: number[] = [];
  const indices: number[] = [];
  const axis = [1, M, M * M];
  const corner = [0, 1, M, M + 1, M * M, M * M + 1, M * M + M, M * M + M + 1];
  const edges = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];

  for (let iz = 0; iz < M - 1; iz++) {
    for (let iy = 0; iy < M - 1; iy++) {
      for (let ix = 0; ix < M - 1; ix++) {
        const base = (iz * M + iy) * M + ix;
        let bits = 0;
        for (let k = 0; k < 8; k++) if (field[base + corner[k]] > 0) bits |= 1 << k;
        if (bits === 0 || bits === 255) continue;

        let x = 0, y = 0, z = 0, count = 0;
        for (let e = 0; e < 24; e += 2) {
          const a = edges[e];
          const b = edges[e + 1];
          if (((bits >> a) & 1) === ((bits >> b) & 1)) continue;
          const va = field[base + corner[a]];
          const t = va / (va - field[base + corner[b]]);
          x += (a & 1) + t * ((b & 1) - (a & 1));
          y += ((a >> 1) & 1) + t * (((b >> 1) & 1) - ((a >> 1) & 1));
          z += (a >> 2) + t * ((b >> 2) - (a >> 2));
          count++;
        }
        cellVertex[base] = positions.length / 3;
        positions.push(
          (ix + x / count) * step - halfExtent,
          (iy + y / count) * step - halfExtent,
          (iz + z / count) * step - halfExtent
        );
      }
    }
  }

  for (let iz = 1; iz < M - 1; iz++) {
    for (let iy = 1; iy < M - 1; iy++) {
      for (let ix = 1; ix < M - 1; ix++) {
        const i = (iz * M + iy) * M + ix;
        const inside = field[i] > 0;
        for (let d = 0; d < 3; d++) {
          if (inside === field[i + axis[d]] > 0) continue;
          const du = axis[(d + 1) % 3];
          const dv = axis[(d + 2) % 3];
          const a = cellVertex[i - du - dv];
          const b = cellVertex[i - dv];
          const c = cellVertex[i];
          const e = cellVertex[i - du];
          if (inside) indices.push(a, b, c, a, c, e);
          else indices.push(a, c, b, a, e, c);
        }
      }
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** Removes floating crumbs: parts with under 1% of the vertices of the largest part. */
function dropSmallParts(positions: Float32Array, indices: Uint32Array) {
  const n = positions.length / 3;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const root = (i: number) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  for (let t = 0; t < indices.length; t += 3) {
    const a = root(indices[t]);
    parent[root(indices[t + 1])] = a;
    parent[root(indices[t + 2])] = a;
  }
  const size = new Int32Array(n);
  let largest = 0;
  for (let i = 0; i < n; i++) largest = Math.max(largest, ++size[root(i)]);

  const remap = new Int32Array(n).fill(-1);
  const keptPositions: number[] = [];
  for (let i = 0; i < n; i++) {
    if (size[root(i)] < largest * 0.01) continue;
    remap[i] = keptPositions.length / 3;
    keptPositions.push(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
  }
  return {
    positions: Float32Array.from(keptPositions),
    indices: indices.filter((v) => remap[v] >= 0).map((v) => remap[v]),
  };
}

/** Taubin smoothing: removes grid steps without shrinking the character. */
function relax(positions: Float32Array, indices: Uint32Array, rounds: number): void {
  const n = positions.length / 3;
  const sum = new Float32Array(n * 3);
  const count = new Uint16Array(n);
  for (let round = 0; round < rounds * 2; round++) {
    const amount = round % 2 === 0 ? 0.5 : -0.53;
    sum.fill(0);
    count.fill(0);
    for (let t = 0; t < indices.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        // Each edge is shared by two triangles, so one direction per triangle is enough.
        const a = indices[t + k];
        const b = indices[t + ((k + 1) % 3)];
        sum[a * 3] += positions[b * 3];
        sum[a * 3 + 1] += positions[b * 3 + 1];
        sum[a * 3 + 2] += positions[b * 3 + 2];
        count[a]++;
      }
    }
    for (let i = 0; i < n; i++) {
      if (!count[i]) continue;
      for (let c = 0; c < 3; c++) {
        const p = i * 3 + c;
        positions[p] += amount * (sum[p] / count[i] - positions[p]);
      }
    }
  }
}

function computeNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3;
    const b = indices[t + 1] * 3;
    const c = indices[t + 2] * 3;
    const ux = positions[b] - positions[a];
    const uy = positions[b + 1] - positions[a + 1];
    const uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a];
    const vy = positions[c + 1] - positions[a + 1];
    const vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const p of [a, b, c]) {
      normals[p] += nx;
      normals[p + 1] += ny;
      normals[p + 2] += nz;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    normals[i] /= length;
    normals[i + 1] /= length;
    normals[i + 2] /= length;
  }
  return normals;
}

/** One [1 2 1] blur along each axis. */
function blurGrid(src: Float32Array, M: number): Float32Array<ArrayBuffer> {
  let from = Float32Array.from(src);
  for (const stride of [1, M, M * M]) {
    const to = Float32Array.from(from);
    for (let i = 0; i < from.length; i++) {
      const along = Math.floor(i / stride) % M;
      if (along === 0 || along === M - 1) continue;
      to[i] = (from[i - stride] + 2 * from[i] + from[i + stride]) / 4;
    }
    from = to;
  }
  return from;
}
