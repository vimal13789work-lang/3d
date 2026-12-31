export async function saveModelToOPFS(filename: string, data: ArrayBuffer): Promise<void> {
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle(filename, { create: true });
  const writable = await handle.createWritable();
  await writable.write(data);
  await writable.close();
}

export async function loadModelFromOPFS(filename: string): Promise<ArrayBuffer | null> {
  try {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(filename, { create: false });
    const file = await handle.getFile();
    return await file.arrayBuffer();
  } catch {
    return null;
  }
}

export async function deleteModelFromOPFS(filename: string): Promise<void> {
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(filename);
  } catch {
    // Ignore if not exists
  }
}

export async function getStoredModelStatus(): Promise<{
  triplaneBytes: number | null;
  decoderBytes: number | null;
}> {
  const triplane = await loadModelFromOPFS('triplane.onnx');
  const decoder = await loadModelFromOPFS('decoder.onnx');
  return {
    triplaneBytes: triplane ? triplane.byteLength : null,
    decoderBytes: decoder ? decoder.byteLength : null,
  };
}

export async function getStorageEstimate(): Promise<{ usage: number; quota: number }> {
  if (navigator.storage && navigator.storage.estimate) {
    const est = await navigator.storage.estimate();
    return {
      usage: est.usage || 0,
      quota: est.quota || 0,
    };
  }
  return { usage: 0, quota: 0 };
}
