import workerPath from 'tesseract.js/dist/worker.min.js?url';
import corePath from 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url';
import languageUrl from '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url';

const TIMEOUT_MS = 45_000;

/** Reads short printed captions. Everything is served by this site, so it works offline. */
export async function readTexts(images: HTMLCanvasElement[]): Promise<string[]> {
  // The library can hang instead of failing when a file does not load.
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error('Caption reading took too long.')), TIMEOUT_MS)
  );
  return Promise.race([read(images), timeout]);
}

async function read(images: HTMLCanvasElement[]): Promise<string[]> {
  const { createWorker, PSM } = await import('tesseract.js');
  const absolute = (url: string) => new URL(url, location.href).href;
  const worker = await createWorker('eng', 1, {
    workerPath: absolute(workerPath),
    corePath: absolute(corePath),
    langPath: absolute(languageUrl).replace(/\/[^/]*$/, ''), // the file must be called eng.traineddata.gz
    workerBlobURL: false,
    cacheMethod: 'none',
  });
  try {
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
    const texts: string[] = [];
    for (const image of images) texts.push((await worker.recognize(image)).data.text.trim());
    return texts;
  } finally {
    await worker.terminate();
  }
}
