import { recognizeDocument } from './document-ocr.js';
import { prepareBrowserCrop } from './browser-crop.js';

const vendor = new URL('./vendor/', import.meta.url);
const matchThreshold = 0.65;
let faceModel;

export async function checkDocument(image, details, onProgress, regions = {}) {
  const crop = regions.card ? undefined : prepareBrowserCrop(image).catch(() => undefined);
  const { default: { createWorker, OEM, PSM } } = await import('./vendor/tesseract.esm.min.js');
  let rejectStartup;
  const startupFailure = new Promise((_, reject) => { rejectStartup = reject; });
  const startWorker = createWorker('eng', OEM.LSTM_ONLY, {
    workerPath: new URL('worker.min.js', vendor).href,
    corePath: new URL('core/', vendor).href,
    langPath: new URL('lang/', vendor).href,
    workerBlobURL: false,
    cacheMethod: 'none',
    logger: ({ status, progress }) => {
      if (status === 'recognizing text') onProgress('Reading ID text… ' + Math.round(progress * 100) + '%');
    },
    errorHandler: (error) => rejectStartup(new Error(String(error))),
  });

  const worker = await Promise.race([startWorker, startupFailure]);

  try {
    const prepared = await crop;
    const result = await recognizeDocument(worker, PSM, { image, size: image }, details, regions, prepared);
    return { ...result, preview: result.autoCropped ? prepared.image : undefined };
  } finally {
    await worker.terminate();
  }
}

async function getFaceModel() {
  if (faceModel) return faceModel;
  const { Human } = await import('./vendor/human.esm.js');
  const model = new Human({
    backend: 'cpu',
    modelBasePath: new URL('models/', vendor).href,
    cacheModels: false,
    warmup: 'none',
    skipAllowed: false,
    gesture: { enabled: false },
    face: {
      enabled: true,
      detector: { maxDetected: 3, minConfidence: 0.45, rotation: true },
      description: { enabled: true },
      mesh: { enabled: true, keepInvalid: true },
      iris: { enabled: false },
      emotion: { enabled: false },
    },
    body: { enabled: false },
    hand: { enabled: false },
    object: { enabled: false },
  });
  await model.load();
  faceModel = model;
  return model;
}

export async function compareFaces(documentImage, selfieImage, onProgress) {
  const model = await getFaceModel();
  onProgress('Finding the face in the ID…');
  const { face: documentFaces } = await model.detect(documentImage);
  if (documentFaces.length !== 1 || !documentFaces[0].embedding) {
    return { state: 'unreadable', detail: documentFaces.length > 1
      ? 'More than one face was detected in the ID image.'
      : 'No usable portrait was detected on the ID.' };
  }

  onProgress('Comparing the selfie with the ID…');
  const { face: selfieFaces } = await model.detect(selfieImage);
  if (selfieFaces.length !== 1 || !selfieFaces[0].embedding) {
    return { state: 'unreadable', detail: selfieFaces.length > 1
      ? 'More than one face was detected in the selfie.'
      : 'No usable face was detected in the selfie.' };
  }

  const similarity = model.match.similarity(documentFaces[0].embedding, selfieFaces[0].embedding);
  if (!Number.isFinite(similarity)) return { state: 'unreadable', detail: 'The model could not compare the two faces.' };

  return {
    state: similarity >= matchThreshold ? 'match' : 'different',
    detail: Math.round(similarity * 100) + '% model similarity. Demo threshold ' + Math.round(matchThreshold * 100) + '%.',
  };
}
