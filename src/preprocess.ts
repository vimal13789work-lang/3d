import { ViewId, VIEW_CONFIGS, PreparedView } from './types';

export async function preprocessImage(
  fileOrUrl: File | string,
  id: ViewId,
  bgTolerance = 0.12
): Promise<PreparedView> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const natW = img.width;
        const natH = img.height;

        const canvas = document.createElement('canvas');
        canvas.width = natW;
        canvas.height = natH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Failed to get 2D context'));
          return;
        }

        ctx.drawImage(img, 0, 0);
        const imgData = ctx.getImageData(0, 0, natW, natH);
        const data = imgData.data;

        let hasTransparency = false;
        for (let i = 3; i < data.length; i += 4) {
          if (data[i] < 250) {
            hasTransparency = true;
            break;
          }
        }

        const alphaChannel = new Float32Array(natW * natH);

        if (hasTransparency) {
          for (let i = 0; i < data.length; i += 4) {
            alphaChannel[i / 4] = data[i + 3] / 255;
          }
        } else {
          const cornerSize = Math.min(8, Math.floor(natW / 4), Math.floor(natH / 4));
          let rSum = 0, gSum = 0, bSum = 0, count = 0;

          const sampleCorner = (startX: number, startY: number) => {
            for (let y = startY; y < startY + cornerSize; y++) {
              for (let x = startX; x < startX + cornerSize; x++) {
                const idx = (y * natW + x) * 4;
                rSum += data[idx];
                gSum += data[idx + 1];
                bSum += data[idx + 2];
                count++;
              }
            }
          };

          sampleCorner(0, 0);
          sampleCorner(natW - cornerSize, 0);
          sampleCorner(0, natH - cornerSize);
          sampleCorner(natW - cornerSize, natH - cornerSize);

          const bgR = rSum / (count || 1);
          const bgG = gSum / (count || 1);
          const bgB = bSum / (count || 1);

          const visited = new Uint8Array(natW * natH);
          const queue: number[] = [];

          const pushQueue = (x: number, y: number) => {
            const pIdx = y * natW + x;
            if (!visited[pIdx]) {
              visited[pIdx] = 1;
              queue.push(pIdx);
            }
          };

          for (let x = 0; x < natW; x++) {
            pushQueue(x, 0);
            pushQueue(x, natH - 1);
          }
          for (let y = 0; y < natH; y++) {
            pushQueue(0, y);
            pushQueue(natW - 1, y);
          }

          const tolSq = bgTolerance * bgTolerance;
          const featherRange = 0.08;
          const alphaMap = new Float32Array(natW * natH);
          alphaMap.fill(1.0);

          let head = 0;
          while (head < queue.length) {
            const pIdx = queue[head++];
            const px = pIdx % natW;
            const py = Math.floor(pIdx / natW);

            const dIdx = pIdx * 4;
            const dr = (data[dIdx] - bgR) / 255;
            const dg = (data[dIdx + 1] - bgG) / 255;
            const db = (data[dIdx + 2] - bgB) / 255;
            const distSq = dr * dr + dg * dg + db * db;

            if (distSq <= tolSq + featherRange) {
              if (distSq <= tolSq) {
                alphaMap[pIdx] = 0;
              } else {
                const alphaVal = (Math.sqrt(distSq) - bgTolerance) / featherRange;
                alphaMap[pIdx] = Math.min(1, Math.max(0, alphaVal));
              }

              if (px > 0) {
                const nIdx = pIdx - 1;
                if (!visited[nIdx]) { visited[nIdx] = 1; queue.push(nIdx); }
              }
              if (px < natW - 1) {
                const nIdx = pIdx + 1;
                if (!visited[nIdx]) { visited[nIdx] = 1; queue.push(nIdx); }
              }
              if (py > 0) {
                const nIdx = pIdx - natW;
                if (!visited[nIdx]) { visited[nIdx] = 1; queue.push(nIdx); }
              }
              if (py < natH - 1) {
                const nIdx = pIdx + natW;
                if (!visited[nIdx]) { visited[nIdx] = 1; queue.push(nIdx); }
              }
            }
          }

          for (let i = 0; i < natW * natH; i++) {
            alphaChannel[i] = alphaMap[i];
          }
        }

        let minX = natW, maxX = 0, minY = natH, maxY = 0;
        let countOpaque = 0;
        for (let y = 0; y < natH; y++) {
          for (let x = 0; x < natW; x++) {
            if (alphaChannel[y * natW + x] > 0.15) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
              countOpaque++;
            }
          }
        }

        if (countOpaque === 0 || minX >= maxX || minY >= maxY) {
          minX = 0; maxX = natW - 1; minY = 0; maxY = natH - 1;
        }

        const bboxW = maxX - minX + 1;
        const bboxH = maxY - minY + 1;
        const maxDim = Math.max(bboxW, bboxH);

        const targetSize = 512;
        const scale = (0.85 * targetSize) / maxDim;
        const scaledW = bboxW * scale;
        const scaledH = bboxH * scale;
        const offsetX = (targetSize - scaledW) / 2;
        const offsetY = (targetSize - scaledH) / 2;

        const outCanvas = document.createElement('canvas');
        outCanvas.width = targetSize;
        outCanvas.height = targetSize;
        const outCtx = outCanvas.getContext('2d');
        if (!outCtx) {
          reject(new Error('Failed to get 512x512 canvas context'));
          return;
        }

        outCtx.fillStyle = 'rgb(128, 128, 128)';
        outCtx.fillRect(0, 0, targetSize, targetSize);

        const tempCanvas = document.createElement('canvas');
        tempCanvas.width = natW;
        tempCanvas.height = natH;
        const tempCtx = tempCanvas.getContext('2d');
        if (!tempCtx) {
          reject(new Error('Failed temp canvas'));
          return;
        }

        const newImgData = tempCtx.createImageData(natW, natH);
        for (let i = 0; i < natW * natH; i++) {
          const srcIdx = i * 4;
          const a = alphaChannel[i];
          newImgData.data[srcIdx] = Math.round(data[srcIdx] * a + 128 * (1 - a));
          newImgData.data[srcIdx + 1] = Math.round(data[srcIdx + 1] * a + 128 * (1 - a));
          newImgData.data[srcIdx + 2] = Math.round(data[srcIdx + 2] * a + 128 * (1 - a));
          newImgData.data[srcIdx + 3] = 255;
        }
        tempCtx.putImageData(newImgData, 0, 0);

        outCtx.drawImage(
          tempCanvas,
          minX, minY, bboxW, bboxH,
          offsetX, offsetY, scaledW, scaledH
        );

        const finalImgData = outCtx.getImageData(0, 0, targetSize, targetSize);
        const finalData = finalImgData.data;

        const tensorCHW = new Float32Array(3 * targetSize * targetSize);
        const rgb = new Float32Array(targetSize * targetSize * 3);
        const alpha512 = new Float32Array(targetSize * targetSize);

        const alphaCanvas = document.createElement('canvas');
        alphaCanvas.width = targetSize;
        alphaCanvas.height = targetSize;
        const alphaCtx = alphaCanvas.getContext('2d');
        const alphaDataImg = alphaCtx ? alphaCtx.createImageData(natW, natH) : null;
        if (alphaDataImg && alphaCtx) {
          for (let i = 0; i < natW * natH; i++) {
            const a255 = Math.round(alphaChannel[i] * 255);
            alphaDataImg.data[i * 4] = a255;
            alphaDataImg.data[i * 4 + 1] = a255;
            alphaDataImg.data[i * 4 + 2] = a255;
            alphaDataImg.data[i * 4 + 3] = 255;
          }
          alphaCtx.putImageData(alphaDataImg, 0, 0);
          
          const alphaDrawCanvas = document.createElement('canvas');
          alphaDrawCanvas.width = targetSize;
          alphaDrawCanvas.height = targetSize;
          const alphaDrawCtx = alphaDrawCanvas.getContext('2d');
          if (alphaDrawCtx) {
            alphaDrawCtx.fillStyle = 'black';
            alphaDrawCtx.fillRect(0, 0, targetSize, targetSize);
            alphaDrawCtx.drawImage(
              alphaCanvas,
              minX, minY, bboxW, bboxH,
              offsetX, offsetY, scaledW, scaledH
            );
          }
          const finalAlphaData = alphaDrawCtx ? alphaDrawCtx.getImageData(0, 0, targetSize, targetSize).data : null;

          for (let i = 0; i < targetSize * targetSize; i++) {
            const r = finalData[i * 4] / 255;
            const g = finalData[i * 4 + 1] / 255;
            const b = finalData[i * 4 + 2] / 255;

            rgb[i * 3] = r;
            rgb[i * 3 + 1] = g;
            rgb[i * 3 + 2] = b;

            tensorCHW[i] = r;
            tensorCHW[targetSize * targetSize + i] = g;
            tensorCHW[2 * targetSize * targetSize + i] = b;

            alpha512[i] = finalAlphaData ? finalAlphaData[i * 4] / 255 : 1.0;
          }
        }

        const previewUrl = outCanvas.toDataURL('image/png');
        const viewConfig = VIEW_CONFIGS[id];

        resolve({
          id,
          yaw: viewConfig.defaultYaw,
          tensorCHW,
          rgb,
          alpha: alpha512,
          previewUrl,
        });
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = (err) => reject(err);

    if (typeof fileOrUrl === 'string') {
      img.src = fileOrUrl;
    } else {
      img.src = URL.createObjectURL(fileOrUrl);
    }
  });
}
