import type { ModelRecord, ModelVersionEntry } from '../types/model';
import { buildOfflineStarterModels } from '../engines/generator/presetModels';

const DB_NAME = 'kinetiglb_offline_db';
const DB_VERSION = 1;
const STORE_NAME = 'models';

const memoryFallback = new Map<string, ModelRecord>();

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

function toUint8(val: unknown): Uint8Array {
  return val instanceof Uint8Array ? val : new Uint8Array(val as ArrayBuffer);
}

function normalizeRecord(raw: ModelRecord): ModelRecord {
  return {
    ...raw,
    glbBytes: toUint8(raw.glbBytes),
    rawGlbBytes: raw.rawGlbBytes == null ? undefined : toUint8(raw.rawGlbBytes),
    versions: Array.isArray(raw.versions)
      ? raw.versions.map((v) => ({
          ...v,
          glbBytes: toUint8(v.glbBytes),
        }))
      : undefined,
  };
}

export async function listModels(): Promise<ModelRecord[]> {
  if (!hasIndexedDb()) {
    return Array.from(memoryFallback.values()).sort((a, b) => b.createdAt - a.createdAt);
  }

  try {
    const db = await openDb();
    const records = await new Promise<ModelRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as ModelRecord[]).map(normalizeRecord));
      req.onerror = () => reject(req.error);
    });
    db.close();
    return records.sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return Array.from(memoryFallback.values()).sort((a, b) => b.createdAt - a.createdAt);
  }
}

export async function saveModel(record: ModelRecord): Promise<void> {
  // #60 Preserve existing version history & cap at 6 snapshots per model
  const existing = await getModelById(record.id);
  const prevVersions = record.versions ?? existing?.versions ?? [];
  const nextSnapshot: ModelVersionEntry = {
    versionId: `ver-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    label: `v${prevVersions.length + 1} · ${(record.optimizedBytes / 1024).toFixed(1)} KB`,
    createdAt: Date.now(),
    optimizedBytes: record.optimizedBytes,
    optimizedTriangles: record.optimizedTriangles,
    glbBytes: record.glbBytes,
  };
  const updatedRecord: ModelRecord = {
    ...record,
    versions: [nextSnapshot, ...prevVersions].slice(0, 6),
  };

  memoryFallback.set(updatedRecord.id, updatedRecord);
  if (!hasIndexedDb()) return;

  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(updatedRecord);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
    db.close();
  } catch {
    // Keep memoryFallback intact if IndexedDB write fails
  }
}

/**
 * #60 Rollback / Restore a previous snapshot version of a model in IndexedDB.
 */
export async function restoreModelVersion(
  modelId: string,
  versionId: string
): Promise<ModelRecord | undefined> {
  const model = await getModelById(modelId);
  if (!model || !model.versions) return undefined;
  const target = model.versions.find((v) => v.versionId === versionId);
  if (!target) return undefined;

  const restored: ModelRecord = {
    ...model,
    optimizedBytes: target.optimizedBytes,
    optimizedTriangles: target.optimizedTriangles,
    glbBytes: target.glbBytes,
  };
  memoryFallback.set(restored.id, restored);
  if (hasIndexedDb()) {
    try {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const req = tx.objectStore(STORE_NAME).put(restored);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
      db.close();
    } catch {
      // Ignore
    }
  }
  return restored;
}

export async function getModelById(id: string): Promise<ModelRecord | undefined> {
  if (!hasIndexedDb()) {
    return memoryFallback.get(id);
  }

  try {
    const db = await openDb();
    const rec = await new Promise<ModelRecord | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () =>
        resolve(req.result ? normalizeRecord(req.result as ModelRecord) : undefined);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rec ?? memoryFallback.get(id);
  } catch {
    return memoryFallback.get(id);
  }
}

export async function deleteModel(id: string): Promise<void> {
  memoryFallback.delete(id);
  if (!hasIndexedDb()) return;

  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const req = tx.objectStore(STORE_NAME).delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
    db.close();
  } catch {
    // Ignore
  }
}

const SEED_VERSION = '3';
const SEED_VERSION_KEY = 'kinetiglb_seed_version';

export async function ensureSeedModels(): Promise<ModelRecord[]> {
  const existing = await listModels();
  const storedVer =
    typeof localStorage !== 'undefined'
      ? localStorage.getItem(SEED_VERSION_KEY)
      : SEED_VERSION;

  if (existing.length > 0 && storedVer === SEED_VERSION) {
    return existing;
  }

  const starters = await buildOfflineStarterModels();
  for (const m of starters) {
    await saveModel(m);
  }
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(SEED_VERSION_KEY, SEED_VERSION);
  }
  return listModels();
}
