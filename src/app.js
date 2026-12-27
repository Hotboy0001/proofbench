import { checkDocument, compareFaces } from './models.js';
import { normalizeName, readDocument } from './verification.js';
import { createRegionPicker } from './region-picker.js';
import { scanIdBarcode } from './barcode.js';
import { mergeIdFields } from './id-fields.js';
import { requestApi } from './shared/api.js';

const sample = { name: 'Avery Morgan', birth: '1995-06-18' };
const detailsForm = document.querySelector('#details-form');
const nameInput = document.querySelector('#name');
const birthInput = document.querySelector('#birth-date');
const idSummary = document.querySelector('#id-summary');
const stages = [...document.querySelectorAll('[data-stage]')];
const indicators = [...document.querySelectorAll('[data-indicator]')];
const captured = { document: null, selfie: null };
const fileTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const captures = Object.fromEntries([...document.querySelectorAll('[data-capture]')].map((root) => [root.dataset.capture, {
  root,
  camera: root.querySelector('[data-camera]'),
  snap: root.querySelector('[data-snap]'),
  file: root.querySelector('input[type=file]'),
  upload: root.querySelector('[data-upload]'),
  sample: root.querySelector('[data-sample]'),
  other: root.querySelector('[data-other]'),
  video: root.querySelector('video'),
  preview: root.querySelector('img'),
  empty: root.querySelector('.capture-empty'),
  feedback: root.querySelector('.feedback'),
}]));
const readButton = document.querySelector('#read-id');
const continueId = document.querySelector('#continue-id');
const regionPicker = createRegionPicker(document.querySelector('#ocr-region-picker'));
const compareButton = document.querySelector('#compare');

let stage = 0;
let details;
let documentResult;
let barcodeResult;
let busy = false;
let stream;
let cameraKind;
let cameraRequest = 0;

const sharedCheck = location.pathname === '/apply';
const sessionPanel = document.querySelector('#applicant-session');
const savedNote = document.querySelector('#saved-note');
const consent = document.querySelector('#synthetic-consent');
const workspace = document.querySelector('.workspace');
const steps = document.querySelector('.steps');
let applicationEndpoint;

async function applicantApi(suffix = '', data) {
  return requestApi(applicationEndpoint + suffix, data === undefined ? {} : {
    method: 'POST', body: data, timeoutMs: suffix === '/submission' ? 120_000 : 15_000,
  });
}

async function resumeApplication() {
  workspace.hidden = true;
  steps.hidden = true;
  sessionPanel.hidden = false;
  sessionPanel.textContent = 'Opening your invitation…';
  const id = new URLSearchParams(location.search).get('check');
  const invitation = location.hash.slice(1);
  if (invitation) history.replaceState(null,'',location.pathname + location.search);
  if (!id || !/^[a-f0-9-]{36}$/.test(id)) {
    sessionPanel.textContent = 'Open the one-time link from the business to begin.';
    return;
  }
  applicationEndpoint = '/api/applicant/' + id;
  try {
    if (invitation) await applicantApi('/exchange',{token:invitation});
    const saved = await applicantApi();
    sessionPanel.hidden = true;
    workspace.hidden = false;
    steps.hidden = false;
    savedNote.textContent = 'Use synthetic evidence only. Your details, submitted images, and results will be saved for an operator to review.';
    consent.closest('label').hidden = false;
    consent.required = true;
    document.querySelector('.sandbox-footer p').textContent = 'Your submitted evidence is saved for secondary verification.';
    document.querySelector('footer').textContent = 'Prototype for synthetic data. Your submission can be reviewed by the business.';
    compareButton.textContent = 'Submit for verification';
    if (saved.submitted_at) {
      documentResult = { text: saved.extracted_text || '', fields: saved.fields || [] };
      renderResults(saved.client_face, true);
    }
  } catch (error) {
    sessionPanel.textContent = error.message;
  }
}


function refreshControls() {
  document.querySelectorAll('[data-back]').forEach((button) => { button.disabled = busy; });
  for (const [kind, ui] of Object.entries(captures)) {
    for (const button of [ui.camera, ui.upload, ui.sample, ui.other].filter(Boolean)) button.disabled = busy;
    const live = cameraKind === kind && stream;
    const cameraLabel = kind === 'document-back' ? ' back camera' : ' camera';
    ui.camera.textContent = cameraKind === kind ? 'Close' + cameraLabel : 'Open' + cameraLabel;
    ui.snap.hidden = !live;
    ui.snap.disabled = busy || !ui.video.videoWidth;
    ui.video.hidden = !live;
    ui.preview.hidden = Boolean(live) || !captured[kind];
    ui.empty.hidden = Boolean(live) || Boolean(captured[kind]);
  }
  const hasIdResult = Boolean(documentResult && captured.document && cameraKind !== 'document');
  const needsHelp = hasIdResult && documentResult.fields.some((field) => field.state === 'unreadable');
  regionPicker.setHidden(busy || !needsHelp);
  readButton.hidden = !needsHelp;
  readButton.disabled = busy;
  continueId.hidden = !hasIdResult;
  continueId.disabled = busy;
  continueId.textContent = needsHelp ? 'Continue for review' : 'Continue to selfie';
  compareButton.disabled = busy || !captured.selfie || cameraKind === 'selfie';
}

function stopCamera() {
  cameraRequest += 1;
  stream?.getTracks().forEach((track) => track.stop());
  if (cameraKind) captures[cameraKind].video.srcObject = null;
  stream = undefined;
  cameraKind = undefined;
  refreshControls();
}

function openStage(next, focus = true) {
  stopCamera();
  stage = next;
  stages.forEach((section, index) => { section.hidden = index !== stage; });
  indicators.forEach((indicator, index) => {
    indicator.classList.toggle('complete', index < stage);
    if (index === stage) indicator.setAttribute('aria-current', 'step');
    else indicator.removeAttribute('aria-current');
  });
  if (focus) stages[stage].querySelector('h2').focus();
}

function setMessage(kind, message) {
  captures[kind].feedback.textContent = message;
}

function run(kind, task, message, failure) {
  if (busy) return;
  stopCamera();
  busy = true;
  refreshControls();
  setMessage(kind, message);
  return Promise.resolve().then(task).catch(() => {
    setMessage(kind, failure);
  }).finally(() => {
    busy = false;
    refreshControls();
  });
}

async function loadImage(url) {
  const image = new Image();
  image.src = url;
  await image.decode();
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('Empty image');
  return image;
}

function toCanvas(source, width, height, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function imageQuality(canvas) {
  if (canvas.width < 600 || canvas.height < 400) return 'Image is too small. Use a higher-resolution photo.';
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  let sum = 0;
  let sumSquares = 0;
  const step = Math.max(4, Math.floor(data.length / 400_000) * 4);
  let samples = 0;
  for (let index = 0; index < data.length; index += step) {
    const luminance = data[index] * 0.2126 + data[index + 1] * 0.7152 + data[index + 2] * 0.0722;
    sum += luminance;
    sumSquares += luminance * luminance;
    samples += 1;
  }
  const mean = sum / samples;
  const deviation = Math.sqrt(Math.max(0, sumSquares / samples - mean * mean));
  if (mean < 35 || mean > 225) return 'Image lighting is extreme. Retake it with even light.';
  if (deviation < 18) return 'Image has too little contrast. Retake it with the ID against a plain background.';
  return '';
}

async function savePhoto(kind, canvas) {
  const qualityWarning = imageQuality(canvas);
  if (qualityWarning && kind === 'document-back') {
    setMessage(kind, qualityWarning);
    return;
  }
  captured[kind] = canvas;
  captures[kind].preview.src = canvas.toDataURL('image/jpeg', 0.87);
  setMessage(kind, 'Photo ready.');
  if (kind === 'document') {
    documentResult = undefined;
    barcodeResult = undefined;
    regionPicker.setPhoto(canvas);
    await readId();
  } else if (kind === 'document-back') {
    setMessage(kind, 'Reading the ID barcode…');
    barcodeResult = await scanIdBarcode(canvas);
    if (documentResult && Object.keys(barcodeResult.structured).length) {
      const structured = mergeIdFields(documentResult.structured || {}, barcodeResult.structured);
      const barcodeText = 'Barcode fields\n' + Object.entries(barcodeResult.structured)
        .map(([key, field]) => key.replaceAll('_', ' ') + ': ' + field.value + ' (barcode)')
        .join('\n');
      const conflicts = Object.entries(structured).filter(([, field]) => field.status === 'conflict');
      const conflictText = conflicts.length
        ? '\n\nCross-source conflicts\n' + conflicts.map(([key, field]) => key.replaceAll('_', ' ') + ': barcode ' + field.value + ' vs OCR ' + field.conflict_with).join('\n')
        : '';
      documentResult = { ...documentResult, structured, text: documentResult.text + '\n\n' + barcodeText + conflictText };
    }
    setMessage(kind, barcodeResult.detail);
  }
  refreshControls();
}

async function loadFile(kind, file) {
  if (!fileTypes.has(file.type) || file.size > 12 * 1024 * 1024) {
    setMessage(kind, 'Choose a JPG, PNG, or WebP image up to 12 MB.');
    return;
  }

  await run(kind, async () => {
    const url = URL.createObjectURL(file);
    try {
      const image = await loadImage(url);
      await savePhoto(kind, toCanvas(image, image.naturalWidth, image.naturalHeight, 1600));
    } finally {
      URL.revokeObjectURL(url);
    }
  }, 'Opening image…', 'This image could not be read. Choose a different file.');
}

async function sampleId() {
  const portrait = await loadImage('samples/avery-id.jpg');
  const canvas = document.createElement('canvas');
  canvas.width = 1140;
  canvas.height = 704;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#eff5e3';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#274737';
  ctx.lineWidth = 5;
  ctx.strokeRect(17, 17, 1106, 670);
  ctx.fillStyle = '#1a2b21';
  ctx.font = 'bold 46px Arial';
  ctx.fillText('PROOFBENCH SAMPLE ID', 65, 107);
  ctx.fillRect(65, 133, 1010, 3);
  ctx.drawImage(portrait, 65, 182, 360, 360);
  ctx.font = 'bold 27px Arial';
  ctx.fillText('FULL NAME', 488, 255);
  ctx.fillText('DATE OF BIRTH', 488, 414);
  ctx.font = 'bold 51px Arial';
  ctx.fillText(sample.name, 488, 322);
  ctx.fillText(sample.birth, 488, 481);
  ctx.font = 'bold 24px Arial';
  ctx.fillText('FICTIONAL RECORD', 65, 624);
  return canvas;
}

function useSample(kind, different = false) {
  return run(kind, async () => {
    if (kind === 'document') {
      await savePhoto(kind, await sampleId());
      return;
    }
    const portrait = await loadImage(different ? 'samples/different-selfie.jpg' : 'samples/avery-selfie-v2.jpg');
    await savePhoto(kind, toCanvas(portrait, portrait.naturalWidth, portrait.naturalHeight, 1600));
  }, 'Opening sample…', 'The sample image could not be loaded.');
}

async function toggleCamera(kind) {
  if (busy) return;
  if (cameraKind === kind) {
    stopCamera();
    setMessage(kind, '');
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    setMessage(kind, 'Camera access needs localhost or HTTPS. You can also choose a photo file.');
    return;
  }

  stopCamera();
  cameraKind = kind;
  const request = cameraRequest;
  refreshControls();
  setMessage(kind, 'Waiting for camera access…');
  try {
    const nextStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: kind === 'document' ? 'environment' : 'user' }, width: { ideal: 1600 } },
    });
    if (request !== cameraRequest) {
      nextStream.getTracks().forEach((track) => track.stop());
      return;
    }
    stream = nextStream;
    captures[kind].video.srcObject = stream;
    refreshControls();
    await captures[kind].video.play();
    if (request === cameraRequest) setMessage(kind, 'Camera ready.');
  } catch {
    if (request !== cameraRequest) return;
    stopCamera();
    setMessage(kind, 'Camera access failed. Check permissions or choose a photo file.');
  }
}

for (const [kind, ui] of Object.entries(captures)) {
  ui.camera.addEventListener('click', () => toggleCamera(kind));
  ui.video.addEventListener('loadeddata', refreshControls);
  ui.snap.addEventListener('click', () => {
    if (!stream || !ui.video.videoWidth) return;
    const canvas = toCanvas(ui.video, ui.video.videoWidth, ui.video.videoHeight, 1600);
    void run(kind, () => savePhoto(kind, canvas), 'Opening photo…', 'This photo could not be read. Try taking it again.');
  });
  ui.upload.addEventListener('click', () => ui.file.click());
  ui.file.addEventListener('change', () => {
    const [file] = ui.file.files;
    ui.file.value = '';
    if (file && !busy) void loadFile(kind, file);
  });
  ui.sample?.addEventListener('click', () => useSample(kind));
  ui.other?.addEventListener('click', () => useSample(kind, true));
}

birthInput.max = new Date().toISOString().slice(0, 10);
nameInput.addEventListener('input', () => nameInput.setCustomValidity(''));
document.querySelector('#fill-sample').addEventListener('click', () => {
  nameInput.value = sample.name;
  birthInput.value = sample.birth;
  nameInput.setCustomValidity('');
});
detailsForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!normalizeName(nameInput.value)) {
    nameInput.setCustomValidity('Enter a name with at least one letter.');
    nameInput.reportValidity();
    return;
  }
  details = { name: nameInput.value.trim(), birth: birthInput.value };
  openStage(1);
  if (captured.document) void run('document', readId, 'Reading the ID…', 'OCR could not run. Try a different ID photo.');
});

async function readId() {
  const fallback = readDocument('', details);
  setMessage('document', 'Finding the card and reading the name and date of birth…');
  try {
    documentResult = await checkDocument(captured.document, details, (message) => {
      setMessage('document', message);
    }, regionPicker.selections());
    if (barcodeResult?.structured && Object.keys(barcodeResult.structured).length) {
      const structured = mergeIdFields(documentResult.structured || {}, barcodeResult.structured);
      const conflicts = Object.entries(structured).filter(([, field]) => field.status === 'conflict');
      documentResult = {
        ...documentResult,
        structured,
        text: documentResult.text + '\n\nBarcode fields\n' + Object.entries(barcodeResult.structured)
          .map(([key, field]) => key.replaceAll('_', ' ') + ': ' + field.value + ' (barcode)').join('\n')
          + (conflicts.length ? '\n\nCross-source conflicts\n' + conflicts.map(([key, field]) => key.replaceAll('_', ' ') + ': barcode ' + field.value + ' vs OCR ' + field.conflict_with).join('\n') : ''),
      };
    }
  } catch {
    documentResult = { text: '', fields: fallback };
  }
  const missing = documentResult.fields.flatMap((field, index) => (
    field.state === 'unreadable' ? [index === 0 ? 'name' : 'birth'] : []
  ));
  regionPicker.offer(missing);
  captures.document.preview.src = (documentResult.preview || captured.document).toDataURL('image/jpeg', 0.87);

  if (!missing.length) {
    setMessage('document', documentResult.autoCropped
      ? 'Card cropped automatically. Name and date of birth read.'
      : 'Name and date of birth read.');
  } else {
    const label = missing.length === 2 ? 'the name or date of birth' : (missing[0] === 'name' ? 'the name' : 'the date of birth');
    setMessage('document', 'Could not read ' + label + '. Retake the photo, mark the unreadable field, or continue for review.');
  }
}

readButton.addEventListener('click', () => run('document', readId, 'Reading the ID again…', 'OCR could not run. Try a different ID photo.'));
continueId.addEventListener('click', () => {
  if (busy || !documentResult) return;
  idSummary.textContent = documentResult.fields.every((field) => field.state === 'match')
    ? 'ID text matched both details.'
    : 'ID text needs review. You can continue with the selfie.';
  openStage(2);
});


function renderResults(face, persisted = false) {
  const comparison = document.querySelector('#comparison');
  const flags = { match: 'Match', different: 'Difference', unreadable: 'Could not read' };
  const fields = documentResult.fields.map((field) => ({
    ...field,
    detail: 'Entered ' + field.entered + ' · Read from ID ' + (field.extracted || 'Unavailable')
      + (Number.isFinite(field.confidence) ? ' · OCR confidence ' + field.confidence + '%' : ''),
  }));
  const rows = [...fields, { label: 'Face comparison', ...(face || { state: 'unreadable', detail: 'No browser face result was available.' }) }];
  comparison.replaceChildren(...rows.map(({ label, state, detail }) => {
    const row = document.createElement('div');
    row.className = 'result';
    const title = document.createElement('strong');
    title.textContent = label;
    const flag = document.createElement('span');
    flag.className = state === 'match' ? 'flag' : 'flag review';
    flag.textContent = flags[state];
    if (label === 'Face comparison' && state === 'unreadable') flag.textContent = 'Could not compare';
    const description = document.createElement('p');
    description.textContent = detail;
    row.append(title, flag, description);
    return row;
  }));
  const passed = rows.every(({ state }) => state === 'match');
  const outcome = document.querySelector('#outcome');
  outcome.textContent = persisted ? 'Submission saved for secondary verification.' : (passed ? 'All prototype checks matched.' : 'Needs review. See the checks below.');
  document.querySelectorAll('[data-stage="3"] .controls button').forEach((button) => { button.hidden = persisted; });
  outcome.classList.toggle('review', !passed);
  document.querySelector('.ocr').open = false;
  document.querySelector('#ocr-text').textContent = documentResult.text.trim() || 'No text was extracted.';
  openStage(3);
}

function encodeSubmissionPhoto(canvas) {
  const limit = 4 * 1024 * 1024;
  for (const quality of [0.94, 0.85, 0.75, 0.65]) {
    const encoded = canvas.toDataURL('image/jpeg', quality);
    const bytes = Math.floor((encoded.length - encoded.indexOf(',') - 1) * 3 / 4);
    if (bytes <= limit) return encoded;
  }
  throw new Error('Photo too large. Choose a smaller image or retake it.');
}

compareButton.addEventListener('click', () => run('selfie', async () => {
  if (sharedCheck) {
    let encoded;
    try {
      encoded = {
        document: encodeSubmissionPhoto(captured.document),
        document_back: captured['document-back'] ? encodeSubmissionPhoto(captured['document-back']) : undefined,
        selfie: encodeSubmissionPhoto(captured.selfie),
      };
      if (JSON.stringify({ ...details, ...encoded }).length > 11 * 1024 * 1024) {
        throw new Error('Photos too large together. Retake them at a lower resolution.');
      }
    } catch (error) {
      setMessage('selfie', error.message);
      return;
    }
    let face;
    try {
      face = await compareFaces(captured.document, captured.selfie, (message) => setMessage('selfie', message));
    } catch {
      face = { state: 'unreadable', detail: 'Browser face comparison was unavailable.' };
    }
    setMessage('selfie', 'Saving evidence and reading the ID…');
    try {
      const saved = await applicantApi('/submission', {
        ...details, syntheticAcknowledged: consent.checked, face,
        regions: regionPicker.selections(),
        barcode: barcodeResult?.structured || {},
        ...encoded,
      });
      documentResult = saved;
      for (const [kind, ui] of Object.entries(captures)) {
        captured[kind] = null;
        ui.preview.removeAttribute('src');
      }
      regionPicker.setPhoto(null);
      detailsForm.reset();
      details = undefined;
      renderResults(saved.face, true);
    } catch (error) {
      setMessage('selfie', error.message);
    }
    return;
  }
  const face = await compareFaces(captured.document, captured.selfie, (message) => setMessage('selfie', message));
  setMessage('selfie', 'Comparison complete.');
  renderResults(face);
}, 'Loading the face comparison model…', 'Face comparison could not run. Try again or choose a different selfie.'));

document.querySelectorAll('[data-back]').forEach((button) => button.addEventListener('click', () => openStage(Number(button.dataset.back))));
document.querySelector('#restart').addEventListener('click', () => {
  detailsForm.reset();
  details = undefined;
  documentResult = undefined;
  barcodeResult = undefined;
  regionPicker.setPhoto(null);
  idSummary.textContent = '';
  document.querySelector('#comparison').replaceChildren();
  document.querySelector('#ocr-text').replaceChildren();
  document.querySelector('#outcome').replaceChildren();
  for (const [kind, ui] of Object.entries(captures)) {
    captured[kind] = null;
    ui.preview.removeAttribute('src');
    setMessage(kind, '');
  }
  openStage(0);
});

window.addEventListener('pagehide', stopCamera);
openStage(0, false);
if (sharedCheck) void resumeApplication();
