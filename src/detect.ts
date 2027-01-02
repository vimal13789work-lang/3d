import { computeAlpha } from './engine/cutout';
import { assignViews, CaptionMeaning, findPanels, Look, readCaption, Rect } from './engine/sheet';
import { createCanvas, loadImage } from './preprocess';
import { readTexts } from './ocr';
import type { ViewId } from './types';

export interface DetectedView {
  image: HTMLCanvasElement;
  thumbnail: string;
  caption: string;
  view: ViewId | null;
}

const SCAN_SIZE = 1600;
const LOOK_SIZE = 256;

/** Takes any mix of single photos and character sheets, and labels every figure found. */
export async function detectViews(
  files: File[],
  tolerance: number,
  onProgress: (text: string) => void
): Promise<DetectedView[]> {
  const found: { image: HTMLCanvasElement; look: Look; thumbnail: string; fileName: string | null; caption: HTMLCanvasElement | null }[] = [];

  for (const [index, file] of files.entries()) {
    onProgress(`Finding characters (${index + 1}/${files.length})...`);
    const img = await loadImage(file);
    const scale = Math.min(1, SCAN_SIZE / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * scale);
    const h = Math.round(img.naturalHeight * scale);
    const scan = createCanvas(w, h);
    scan.drawImage(img, 0, 0, w, h);
    const panels = findPanels(computeAlpha(scan.getImageData(0, 0, w, h).data, w, h, tolerance, 0), w, h);

    for (const { figure, caption } of panels) {
      const image = crop(img, figure, scale, figure.h * 0.02, 1).canvas;
      const look = createCanvas(LOOK_SIZE, LOOK_SIZE);
      const fit = (LOOK_SIZE * 0.96) / Math.max(image.width, image.height);
      const size = [image.width * fit, image.height * fit];
      look.drawImage(image, (LOOK_SIZE - size[0]) / 2, (LOOK_SIZE - size[1]) / 2, size[0], size[1]);
      const thumbnail = look.canvas.toDataURL('image/png');

      const cut = createCanvas(image.width, image.height);
      cut.drawImage(image, 0, 0);
      const pixels = cut.getImageData(0, 0, image.width, image.height);
      const alpha = computeAlpha(pixels.data, image.width, image.height, tolerance);
      for (let i = 0; i < alpha.length; i++) pixels.data[i * 4 + 3] = alpha[i] * 255;
      cut.putImageData(pixels, 0, 0);
      look.clearRect(0, 0, LOOK_SIZE, LOOK_SIZE);
      look.drawImage(cut.canvas, (LOOK_SIZE - size[0]) / 2, (LOOK_SIZE - size[1]) / 2, size[0], size[1]);

      found.push({
        image,
        thumbnail,
        look: { rgba: look.getImageData(0, 0, LOOK_SIZE, LOOK_SIZE).data, size: LOOK_SIZE, height: figure.h / Math.max(...panels.map((p) => p.figure.h)) },
        fileName: panels.length === 1 ? file.name.replace(/\.\w+$/, '') : null,
        caption: caption && crop(img, caption, scale, caption.h * 0.6, 48 / (caption.h / scale)).canvas,
      });
    }
  }
  if (found.length === 0) throw new Error('No character found. Use a picture with a plain background.');

  const captioned = found.filter((f) => f.caption);
  let texts: string[] = [];
  if (captioned.length > 0) {
    onProgress('Reading the captions...');
    // Without captions the figures are judged by their looks, so a failure here is not fatal.
    texts = await readTexts(captioned.map((f) => f.caption!)).catch((err) => {
      console.warn('Caption reading failed', err);
      return [];
    });
  }
  const labels = found.map((f) => (f.caption ? texts[captioned.indexOf(f)] : f.fileName) ?? '');
  const meanings: CaptionMeaning[] = labels.map(readCaption);
  const views = assignViews(found.map((f) => f.look), meanings);
  return found.map((f, i) => ({
    image: f.image,
    thumbnail: f.thumbnail,
    caption: f.caption ? labels[i] : '',
    view: views[i],
  }));
}

/** Cuts a part out of the full-size picture, on a canvas filled with the picture's own edges. */
function crop(img: HTMLImageElement, area: Rect, scale: number, margin: number, zoom: number) {
  const x = Math.max(0, (area.x - margin) / scale);
  const y = Math.max(0, (area.y - margin) / scale);
  const w = Math.min(img.naturalWidth - x, (area.w + margin * 2) / scale);
  const h = Math.min(img.naturalHeight - y, (area.h + margin * 2) / scale);
  const ctx = createCanvas(Math.round(w * zoom), Math.round(h * zoom));
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, x, y, w, h, 0, 0, ctx.canvas.width, ctx.canvas.height);
  return ctx;
}
