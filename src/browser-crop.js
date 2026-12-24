import { binarizeTextRegion } from './text-region.js';

let worker;
let sequence = 0;
const requests = new Map();

function cropWorker() {
  if (!worker) {
    worker = new Worker(new URL('./card-crop-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: { id, crop, error } }) => {
      const finish = requests.get(id);
      if (finish) finish(error ? undefined : crop);
    };
    worker.onerror = () => {
      worker.terminate();
      worker = undefined;
      for (const finish of requests.values()) finish(undefined);
    };
  }
  return worker;
}

export async function prepareBrowserCrop(image) {
  const scanner = cropWorker();
  const { width, height, data } = image.getContext('2d').getImageData(0, 0, image.width, image.height);
  const id = ++sequence;
  const crop = await new Promise((resolve) => {
    const finish = (result) => {
      clearTimeout(timeout);
      requests.delete(id);
      resolve(result);
    };
    const timeout = setTimeout(() => finish(undefined), 20_000);
    requests.set(id, finish);
    try {
      scanner.postMessage({ id, pixels: { width, height, data } }, [data.buffer]);
    } catch {
      finish(undefined);
    }
  });
  if (!crop) return undefined;

  const canvas = pixelsToCanvas(crop);
  return {
    image: canvas, size: canvas,
    prepareRegion: (rectangle, threshold) => pixelsToCanvas(binarizeTextRegion(crop, rectangle, threshold)),
  };
}

function pixelsToCanvas({ data, width, height }) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').putImageData(new ImageData(data, width, height), 0, 0);
  return canvas;
}
