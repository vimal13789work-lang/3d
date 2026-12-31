import type { ModelRecord } from '../types/model';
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

function normalizeRecord(raw: ModelRecord): ModelRecord {
  return {
    ...raw,
    glbBytes:
      raw.glbBytes instanceof Uint8Array
        ? raw.glbBytes
        : new Uint8Array(raw.glbBytes as unknown as ArrayBuffer),
    rawGlbBytes:
      raw.rawGlbBytes == null
        ? undefined
        : raw.rawGlbBytes instanceof Uint8Array
        ? raw.rawGlbBytes
        : new Uint8Array(raw.rawGlbBytes as unknown as ArrayBuffer),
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
  memoryFallback.set(record.id, record);
  if (!hasIndexedDb()) return;

  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(record);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
    db.close();
  } catch {
    // Keep memoryFallback intact if IndexedDB write fails
  }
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

const SEED_VERSION = '2';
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
