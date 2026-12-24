import './vendor/opencv.js';
import { cropIdCard } from './card-crop.js';

self.onmessage = async ({ data: { id, pixels } }) => {
  try {
    const crop = cropIdCard(await self.cv, pixels);
    self.postMessage({ id, crop }, crop ? [crop.data.buffer] : []);
  } catch {
    self.postMessage({ id, error: true });
  }
};

