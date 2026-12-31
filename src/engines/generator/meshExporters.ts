import * as THREE from 'three';
import { MeshoptDecoder } from 'meshoptimizer/decoder';
import type { ModelRecord } from '../../types/model';
import { createConfiguredIo, optimizeGlbBytes } from '../optimizer/glbOptimizer';
import { uint8ToBase64 } from '../mascot/embedGenerator';

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Pure-TS Store ZIP Builder (zero dependencies).
 * Supports optional 64-byte data alignment required by Apple AR QuickLook (.usdz).
 */
export function buildZipArchive(
  entries: ZipEntryInput[],
  options: { align64?: boolean } = {}
): Uint8Array {
  const encoder = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);

    // Optional Apple USDZ extra alignment padding so file data starts on a 64-byte boundary
    let extraLen = 0;
    let extraBytes = new Uint8Array(0);
    if (options.align64) {
      const headerEnd = offset + 30 + nameBytes.length;
      const mod = headerEnd % 64;
      if (mod !== 0) {
        const padNeeded = (64 - mod + 60) % 64 + 4;
        extraLen = padNeeded;
        extraBytes = new Uint8Array(extraLen);
        const ev = new DataView(extraBytes.buffer);
        ev.setUint16(0, 0x1986, true);
        ev.setUint16(2, extraLen - 4, true);
      }
    }

    const localHeader = new Uint8Array(30 + nameBytes.length + extraLen);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true); // store (no compression, mandatory for .usdz)
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, extraLen, true);
    localHeader.set(nameBytes, 30);
    if (extraLen > 0) localHeader.set(extraBytes, 30 + nameBytes.length);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    localChunks.push(localHeader, data);
    centralChunks.push(central);
    offset += localHeader.length + data.length;
  }

  let cdSize = 0;
  for (const c of centralChunks) cdSize += c.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const total = offset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of localChunks) {
    out.set(c, pos);
    pos += c.length;
  }
  for (const c of centralChunks) {
    out.set(c, pos);
    pos += c.length;
  }
  out.set(eocd, pos);
  return out;
}

/**
 * Pure-TS ZIP reader for store-mode archives created by buildZipArchive.
 */
export function readZipEntries(zipBytes: Uint8Array): Map<string, Uint8Array> {
  const decoder = new TextDecoder();
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const entries = new Map<string, Uint8Array>();

  let pos = 0;
  while (pos + 30 <= zipBytes.length) {
    const sig = view.getUint32(pos, true);
    if (sig !== 0x04034b50) break;
    const compSize = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const name = decoder.decode(zipBytes.subarray(pos + 30, pos + 30 + nameLen));
    const dataStart = pos + 30 + nameLen + extraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > zipBytes.length) break;
    entries.set(name, new Uint8Array(zipBytes.subarray(dataStart, dataEnd)));
    pos = dataEnd;
  }
  return entries;
}

/**
 * #39 Multi-LOD Package Exporter:
 * Compresses raw/optimized .glb into 3 tiers (LOD0 High, LOD1 Web, LOD2 Mobile <150 KB) inside a single ZIP.
 */
export async function exportMultiLodZip(
  modelName: string,
  sourceGlbBytes: Uint8Array
): Promise<Uint8Array> {
  const base = modelName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'character';
  const lod0 = await optimizeGlbBytes(sourceGlbBytes, { budgetKb: 1536 });
  const lod1 = await optimizeGlbBytes(sourceGlbBytes, { budgetKb: 500 });
  const lod2 = await optimizeGlbBytes(sourceGlbBytes, { budgetKb: 150 });

  return buildZipArchive([
    { name: `${base}_LOD0_high.glb`, data: lod0.glbBytes },
    { name: `${base}_LOD1_medium.glb`, data: lod1.glbBytes },
    { name: `${base}_LOD2_mobile.glb`, data: lod2.glbBytes },
  ]);
}

async function extractMeshGeometryFromGlb(glbBytes: Uint8Array): Promise<{
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: number[];
  textureBytes: Uint8Array | null;
  textureExt: string;
}> {
  await MeshoptDecoder.ready;
  const io = createConfiguredIo();
  const doc = await io.readBinary(glbBytes);

  const posOut: number[] = [];
  const normOut: number[] = [];
  const uvOut: number[] = [];
  const idxOut: number[] = [];
  let vertexBase = 0;

  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const posAcc = prim.getAttribute('POSITION');
      if (!posAcc) continue;
      const normAcc = prim.getAttribute('NORMAL');
      const uvAcc = prim.getAttribute('TEXCOORD_0');
      const count = posAcc.getCount();

      for (let i = 0; i < count; i++) {
        const p = posAcc.getElement(i, [0, 0, 0]);
        posOut.push(p[0], p[1], p[2]);
        const n = normAcc ? normAcc.getElement(i, [0, 1, 0]) : [0, 1, 0];
        normOut.push(n[0], n[1], n[2]);
        const u = uvAcc ? uvAcc.getElement(i, [0, 0]) : [0, 0];
        uvOut.push(u[0], u[1]);
      }

      const ind = prim.getIndices();
      if (ind) {
        for (let i = 0; i < ind.getCount(); i++) {
          idxOut.push(vertexBase + ind.getScalar(i));
        }
      } else {
        for (let i = 0; i < count; i++) {
          idxOut.push(vertexBase + i);
        }
      }
      vertexBase += count;
    }
  }

  const firstTex = doc.getRoot().listTextures()[0];
  const textureBytes = firstTex?.getImage() ?? null;
  const mime = firstTex?.getMimeType() ?? 'image/png';
  const textureExt = mime.includes('webp') ? 'webp' : 'png';

  return {
    positions: new Float32Array(posOut),
    normals: new Float32Array(normOut),
    uvs: new Float32Array(uvOut),
    indices: idxOut,
    textureBytes,
    textureExt,
  };
}

/**
 * #40 Wavefront .OBJ + .MTL Zip Exporter (completely offline).
 */
export async function exportGlbToObjMtlZip(
  modelName: string,
  glbBytes: Uint8Array
): Promise<Uint8Array> {
  const safe = modelName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'character';
  const geo = await extractMeshGeometryFromGlb(glbBytes);
  const enc = new TextEncoder();

  const lines: string[] = [
    `# Exported offline by 3D-Labs`,
    `mtllib ${safe}.mtl`,
    `o ${safe}`,
    `usemtl ${safe}_mat`,
  ];

  const vCount = geo.positions.length / 3;
  for (let i = 0; i < vCount; i++) {
    lines.push(
      `v ${geo.positions[i * 3].toFixed(5)} ${geo.positions[i * 3 + 1].toFixed(5)} ${geo.positions[i * 3 + 2].toFixed(5)}`
    );
  }
  for (let i = 0; i < vCount; i++) {
    lines.push(
      `vt ${geo.uvs[i * 2].toFixed(5)} ${(1 - geo.uvs[i * 2 + 1]).toFixed(5)}`
    );
  }
  for (let i = 0; i < vCount; i++) {
    lines.push(
      `vn ${geo.normals[i * 3].toFixed(5)} ${geo.normals[i * 3 + 1].toFixed(5)} ${geo.normals[i * 3 + 2].toFixed(5)}`
    );
  }
  for (let i = 0; i < geo.indices.length; i += 3) {
    const a = geo.indices[i] + 1;
    const b = geo.indices[i + 1] + 1;
    const c = geo.indices[i + 2] + 1;
    lines.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}`);
  }

  const texFilename = `${safe}_albedo.${geo.textureExt}`;
  const mtlText = [
    `newmtl ${safe}_mat`,
    `Kd 1.000 1.000 1.000`,
    `Ka 0.150 0.150 0.150`,
    `Ks 0.250 0.250 0.250`,
    `Ns 40.0`,
    geo.textureBytes ? `map_Kd ${texFilename}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const entries: ZipEntryInput[] = [
    { name: `${safe}.obj`, data: enc.encode(lines.join('\n')) },
    { name: `${safe}.mtl`, data: enc.encode(mtlText) },
  ];
  if (geo.textureBytes) {
    entries.push({ name: texFilename, data: geo.textureBytes });
  }
  return buildZipArchive(entries);
}

/**
 * #40 Apple AR QuickLook .USDZ Exporter (64-byte aligned Store ZIP with .usda + texture).
 */
export async function exportGlbToUsdz(
  modelName: string,
  glbBytes: Uint8Array
): Promise<Uint8Array> {
  const safe = modelName.replace(/[^a-zA-Z0-9_]/g, '_') || 'character';
  const geo = await extractMeshGeometryFromGlb(glbBytes);
  const enc = new TextEncoder();

  const vCount = geo.positions.length / 3;
  const pts: string[] = [];
  const norms: string[] = [];
  const uvs: string[] = [];
  for (let i = 0; i < vCount; i++) {
    pts.push(
      `(${geo.positions[i * 3].toFixed(4)}, ${geo.positions[i * 3 + 1].toFixed(4)}, ${geo.positions[i * 3 + 2].toFixed(4)})`
    );
    norms.push(
      `(${geo.normals[i * 3].toFixed(4)}, ${geo.normals[i * 3 + 1].toFixed(4)}, ${geo.normals[i * 3 + 2].toFixed(4)})`
    );
    uvs.push(
      `(${geo.uvs[i * 2].toFixed(4)}, ${(1 - geo.uvs[i * 2 + 1]).toFixed(4)})`
    );
  }

  const triCounts = new Array<number>(Math.floor(geo.indices.length / 3)).fill(3);
  const texFile = `tex_albedo.${geo.textureExt}`;

  const usda = `#usda 1.0
(
    defaultPrim = "${safe}"
    metersPerUnit = 1
    upAxis = "Y"
)

def Xform "${safe}"
{
    def Mesh "Body"
    {
        int[] faceVertexCounts = [${triCounts.join(', ')}]
        int[] faceVertexIndices = [${geo.indices.join(', ')}]
        point3f[] points = [${pts.join(', ')}]
        normal3f[] normals = [${norms.join(', ')}] (interpolation = "vertex")
        texCoord2f[] primvars:st = [${uvs.join(', ')}] (interpolation = "vertex")
        rel material:binding = </${safe}/Mat>
    }

    def Material "Mat"
    {
        token outputs:surface.connect = </${safe}/Mat/PreviewSurface.outputs:surface>
        def Shader "PreviewSurface"
        {
            uniform token info:id = "UsdPreviewSurface"
            color3f inputs:diffuseColor.connect = </${safe}/Mat/AlbedoTex.outputs:rgb>
            float inputs:roughness = 0.45
            float inputs:metallic = 0.15
            token outputs:surface
        }
        def Shader "AlbedoTex"
        {
            uniform token info:id = "UsdUVTexture"
            asset inputs:file = @./${texFile}@
            token outputs:rgb
        }
    }
}
`;

  const entries: ZipEntryInput[] = [
    { name: `${safe}.usda`, data: enc.encode(usda) },
  ];
  if (geo.textureBytes) {
    entries.push({ name: texFile, data: geo.textureBytes });
  }
  return buildZipArchive(entries, { align64: true });
}

/**
 * #58 Full Offline Archive Backup & Restore (.3dlabs.zip):
 * Serializes all ModelRecord metadata + binary .glb payloads into a single ZIP file.
 */
export function exportLibraryBackupZip(models: ModelRecord[]): Uint8Array {
  const enc = new TextEncoder();
  const manifest = models.map((m) => ({
    id: m.id,
    name: m.name,
    mode: m.mode,
    template: m.template,
    sculptStyle: m.sculptStyle,
    archetype: m.archetype,
    rigDensity: m.rigDensity,
    isPixelArt: m.isPixelArt,
    createdAt: m.createdAt,
    rawBytes: m.rawBytes,
    optimizedBytes: m.optimizedBytes,
    rawTriangles: m.rawTriangles,
    optimizedTriangles: m.optimizedTriangles,
    hasSkeleton: m.hasSkeleton,
    animations: m.animations,
    palette: m.palette,
    tags: m.tags,
    favorite: m.favorite,
    audit: m.audit,
    detectedParts: m.detectedParts,
    glbFile: `models/${m.id}.glb`,
  }));

  const entries: ZipEntryInput[] = [
    {
      name: 'manifest.json',
      data: enc.encode(
        JSON.stringify({ app: '3D-Labs', version: 2, exportedAt: Date.now(), models: manifest }, null, 2)
      ),
    },
    ...models.map((m) => ({
      name: `models/${m.id}.glb`,
      data: m.glbBytes,
    })),
  ];

  return buildZipArchive(entries);
}

export function importLibraryBackupZip(zipBytes: Uint8Array): ModelRecord[] {
  const entries = readZipEntries(zipBytes);
  const manifestBytes = entries.get('manifest.json');
  if (!manifestBytes) {
    throw new Error('Invalid backup archive: missing manifest.json');
  }
  const parsed = JSON.parse(new TextDecoder().decode(manifestBytes)) as {
    models?: Array<
      Omit<ModelRecord, 'glbBytes'> & { glbFile?: string; glbBase64?: string }
    >;
  };

  if (!Array.isArray(parsed.models)) {
    throw new Error('Invalid backup archive: malformed model manifest');
  }

  const restored: ModelRecord[] = [];
  for (const item of parsed.models) {
    const fileData = item.glbFile ? entries.get(item.glbFile) : undefined;
    if (!fileData) continue;
    restored.push({
      id: item.id,
      name: item.name,
      mode: item.mode,
      template: item.template,
      sculptStyle: item.sculptStyle,
      archetype: item.archetype,
      rigDensity: item.rigDensity,
      isPixelArt: item.isPixelArt,
      createdAt: item.createdAt || Date.now(),
      rawBytes: item.rawBytes || fileData.byteLength,
      optimizedBytes: item.optimizedBytes || fileData.byteLength,
      rawTriangles: item.rawTriangles || 0,
      optimizedTriangles: item.optimizedTriangles || 0,
      hasSkeleton: Boolean(item.hasSkeleton),
      animations: Array.isArray(item.animations) ? item.animations : [],
      palette: Array.isArray(item.palette) ? item.palette : undefined,
      tags: Array.isArray(item.tags) ? item.tags : undefined,
      favorite: Boolean(item.favorite),
      audit: item.audit,
      detectedParts: Array.isArray(item.detectedParts) ? item.detectedParts : undefined,
      glbBytes: fileData,
    });
  }
  return restored;
}

/**
 * Standard self-contained .gltf (JSON + embedded base64 buffer/images) exporter.
 */
export async function exportGlbToGltfJson(glbBytes: Uint8Array): Promise<string> {
  await MeshoptDecoder.ready;
  const io = createConfiguredIo();
  const doc = await io.readBinary(glbBytes);
  const { json, resources } = await io.writeJSON(doc);
  if (json.buffers) {
    for (const buf of json.buffers) {
      if (buf.uri && resources[buf.uri]) {
        buf.uri = `data:application/octet-stream;base64,${uint8ToBase64(resources[buf.uri])}`;
      }
    }
  }
  if (json.images) {
    for (const img of json.images) {
      if (img.uri && resources[img.uri]) {
        const mime = img.mimeType || 'image/png';
        img.uri = `data:${mime};base64,${uint8ToBase64(resources[img.uri])}`;
      }
    }
  }
  return JSON.stringify(json, null, 2);
}

export interface GlbIntegrityAudit {
  validHeader: boolean;
  meshCount: number;
  primitiveCount: number;
  triangleCount: number;
  vertexCount: number;
  jointCount: number;
  socketNames: string[];
  animationNames: string[];
  textureCount: number;
  nanVertices: number;
  bounds: [number, number, number];
  warnings: string[];
}

/**
 * Pure-TS offline GLB structural integrity validator for Inspector Drawer & unit tests.
 */
export async function validateGlbIntegrity(glbBytes: Uint8Array): Promise<GlbIntegrityAudit> {
  const validHeader =
    glbBytes.byteLength >= 12 &&
    glbBytes[0] === 0x67 &&
    glbBytes[1] === 0x6c &&
    glbBytes[2] === 0x54 &&
    glbBytes[3] === 0x46;

  await MeshoptDecoder.ready;
  const io = createConfiguredIo();
  const doc = await io.readBinary(glbBytes);
  const root = doc.getRoot();

  let primitiveCount = 0;
  let triangleCount = 0;
  let vertexCount = 0;
  let nanVertices = 0;
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;

  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      primitiveCount++;
      const pos = prim.getAttribute('POSITION');
      if (pos) {
        const cnt = pos.getCount();
        vertexCount += cnt;
        for (let i = 0; i < cnt; i++) {
          const p = pos.getElement(i, [0, 0, 0]);
          if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
            nanVertices++;
          } else {
            if (p[0] < minX) minX = p[0];
            if (p[1] < minY) minY = p[1];
            if (p[2] < minZ) minZ = p[2];
            if (p[0] > maxX) maxX = p[0];
            if (p[1] > maxY) maxY = p[1];
            if (p[2] > maxZ) maxZ = p[2];
          }
        }
      }
      const idx = prim.getIndices();
      triangleCount += idx ? Math.floor(idx.getCount() / 3) : pos ? Math.floor(pos.getCount() / 3) : 0;
    }
  }

  const jointCount = root.listSkins().reduce((acc, s) => acc + s.listJoints().length, 0);
  const socketNames = root
    .listNodes()
    .map((n) => n.getName())
    .filter((n) => n.endsWith('Socket'));
  const animationNames = root.listAnimations().map((a) => a.getName());
  const bounds: [number, number, number] =
    Number.isFinite(maxX) && Number.isFinite(minX)
      ? [
          Number((maxX - minX).toFixed(3)),
          Number((maxY - minY).toFixed(3)),
          Number((maxZ - minZ).toFixed(3)),
        ]
      : [0, 0, 0];

  const warnings: string[] = [];
  if (!validHeader) warnings.push('Invalid glTF binary magic header');
  if (nanVertices > 0) warnings.push(`${nanVertices} non-finite vertex coordinates detected`);
  if (triangleCount === 0) warnings.push('Zero triangles present in mesh');
  if (glbBytes.byteLength > 500 * 1024) warnings.push('Exceeds 500 KB mobile size target');

  return {
    validHeader,
    meshCount: root.listMeshes().length,
    primitiveCount,
    triangleCount,
    vertexCount,
    jointCount,
    socketNames,
    animationNames,
    textureCount: root.listTextures().length,
    nanVertices,
    bounds,
    warnings,
  };
}

/**
 * #31 360° Turntable Video Capture (WebM) from a live WebGL canvas.
 */
export async function recordCanvasTurntableWebm(
  canvas: HTMLCanvasElement,
  durationMs = 3000
): Promise<Uint8Array> {
  if (typeof MediaRecorder === 'undefined' || typeof canvas.captureStream !== 'function') {
    throw new Error('MediaRecorder / captureStream unavailable in this browser');
  }
  const stream = canvas.captureStream(30);
  const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
    ? 'video/webm;codecs=vp9'
    : 'video/webm';
  const recorder = new MediaRecorder(stream, { mimeType: mime });
  const chunks: Blob[] = [];

  return new Promise<Uint8Array>((resolve, reject) => {
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };
    recorder.onerror = () => reject(new Error('Failed recording WebM turntable'));
    recorder.onstop = async () => {
      const blob = new Blob(chunks, { type: 'video/webm' });
      resolve(new Uint8Array(await blob.arrayBuffer()));
    };
    recorder.start();
    window.setTimeout(() => {
      if (recorder.state !== 'inactive') recorder.stop();
    }, durationMs);
  });
}

/**
 * #32 8-Angle 2D Game Sprite Sheet PNG Generator (0°..315° orthogonal angles).
 */
export async function renderEightAngleSpriteSheetPng(
  glbBytes: Uint8Array,
  frameSize = 128
): Promise<Uint8Array> {
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const { RoomEnvironment } = await import('three/examples/jsm/environments/RoomEnvironment.js');
  await MeshoptDecoder.ready;

  const renderer = new THREE.WebGLRenderer({
    alpha: true,
    antialias: true,
    preserveDrawingBuffer: true,
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.setClearColor(0x000000, 0);
  renderer.setSize(frameSize, frameSize);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTex;
  pmrem.dispose();

  const hemi = new THREE.HemisphereLight(0xe0f2fe, 0x1e293b, 0.9);
  const key = new THREE.DirectionalLight(0xfff1d6, 1.45);
  key.position.set(3, 5, 4);
  scene.add(hemi, key);

  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const buf = glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength) as ArrayBuffer;
  const gltf = await loader.parseAsync(buf, '');

  const pivot = new THREE.Group();
  const model = gltf.scene;
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  const scale = 1.6 / Math.max(size.x, size.y, size.z, 0.01);
  model.scale.setScalar(scale);
  model.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
  pivot.add(model);
  scene.add(pivot);

  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 30);
  camera.position.set(0, 1.0, 3.2);
  camera.lookAt(0, 0.85, 0);

  const sheet = document.createElement('canvas');
  sheet.width = frameSize * 8;
  sheet.height = frameSize;
  const ctx = sheet.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable for sprite sheet');

  for (let i = 0; i < 8; i++) {
    pivot.rotation.y = (i * Math.PI * 2) / 8;
    renderer.render(scene, camera);
    ctx.drawImage(renderer.domElement, i * frameSize, 0, frameSize, frameSize);
  }

  envTex.dispose();
  renderer.dispose();

  const blob = await new Promise<Blob | null>((res) => sheet.toBlob(res, 'image/png'));
  if (!blob) throw new Error('Failed to encode sprite sheet PNG');
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Helper: converts base64 into Uint8Array safely in browser or Node.
 */
export function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export { uint8ToBase64 };
