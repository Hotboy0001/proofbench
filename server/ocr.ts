import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import cvModule from '@techstark/opencv-js';
import { cropIdCard } from '../src/card-crop.js';
import { binarizeTextRegion } from '../src/text-region.js';
import { createWorker, OEM, PSM } from 'tesseract.js';
import { recognizeDocument, type Regions } from '../src/document-ocr.js';

const require = createRequire(import.meta.url);
const langRoot = dirname(require.resolve('@tesseract.js-data/eng'));
const langPath = resolve(langRoot, '4.0.0_best_int');
let queue = Promise.resolve();

async function prepareCrop(image: Buffer) {
  const cv = await cvModule;
  const { data, info } = await sharp(image).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const crop = cropIdCard(cv, { width: info.width, height: info.height, data });
  if (!crop) return undefined;
  async function encode(pixels: { data: Uint8ClampedArray; width: number; height: number }) {
    return sharp(Buffer.from(pixels.data), {
      raw: { width: pixels.width, height: pixels.height, channels: 4 },
    }).png().toBuffer();
  }
  return {
    image: await encode(crop), size: crop,
    prepareRegion: (rectangle: { left: number; top: number; width: number; height: number }, threshold: number) =>
      encode(binarizeTextRegion(crop, rectangle, threshold)),
  };
}

export function readImage(photo: Uint8Array, details: {name: string; birth: string}, regions: Regions = {}) {
  async function read() {
    const image = Buffer.from(photo);
    const crop = regions.card ? undefined : prepareCrop(image).catch(() => undefined);
    const { width, height } = await sharp(image).metadata();
    const worker = await createWorker('eng', OEM.LSTM_ONLY, { langPath, cacheMethod: 'none' });
    try {
      return await recognizeDocument(worker, PSM, { image, size: { width, height } }, details, regions, await crop);
    } finally {
      await worker.terminate();
    }
  }
  const job = queue.then(read);
  queue = job.then(() => {}, () => {});
  return job;
}
