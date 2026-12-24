import { normalizeName, normalizeDate, readDocument } from './verification.js';
import { extractIdFields, formatIdFields } from './id-fields.js';

/** @typedef {{left: number, top: number, right: number, bottom: number}} Area */
/** @typedef {{card?: Area, name?: Area, birth?: Area, dateOrder?: 'auto' | 'mdy' | 'dmy'}} Regions */
/** @typedef {{image: import('tesseract.js').ImageLike, size: {width:number,height:number}, prepareRegion?: (rectangle: import('tesseract.js').Rectangle, cutoff: number) => import('tesseract.js').ImageLike | Promise<import('tesseract.js').ImageLike>}} Scan */

/** @type {readonly ['card','name','birth']} */
export const areaKeys = ['card', 'name', 'birth'];
export const edges = ['left', 'top', 'right', 'bottom'];

export function validArea(area) {
  return area && edges.every((edge) => Number.isFinite(area[edge]) && area[edge] >= 0 && area[edge] <= 100)
    && area.right - area.left >= 2 && area.bottom - area.top >= 2;
}

/** @type {Record<'name' | 'birth', Area>} */
const ohioFields = {
  name: { left: 30, top: 25, right: 66, bottom: 38 },
  birth: { left: 5, top: 90, right: 32, bottom: 99 },
};

/** @param {Area} area */
function toPixels(area, { width, height }) {
  const left = Math.floor(width * area.left / 100);
  const top = Math.floor(height * area.top / 100);
  const right = Math.ceil(width * area.right / 100);
  const bottom = Math.ceil(height * area.bottom / 100);
  return { left, top, width: right - left, height: bottom - top };
}

function within(area, outer) {
  if (!outer) return area;
  const width = outer.right - outer.left;
  const height = outer.bottom - outer.top;
  return {
    left: outer.left + width * area.left / 100, right: outer.left + width * area.right / 100,
    top: outer.top + height * area.top / 100, bottom: outer.top + height * area.bottom / 100,
  };
}

function ohioCard(text) {
  const joined = text.replace(/\s+/g, ' ');
  return (/\bOHIO\b/i.test(joined) && /\b(?:IDENTIFICATION CARD|NON[\s-]*DRIVER|FICTIONAL ID)\b/i.test(joined))
    || (/\bOH[,\s]+\d{5}\b/i.test(joined) && /\bNON[\s-]*DRIVER\b/i.test(joined));
}

const layoutHeader = { left: 23, top: 5, right: 64, bottom: 22 };
const layoutBadge = { left: 64, top: 43, right: 96, bottom: 59 };
const cleanLayoutName = { left: 33.5, top: 26.5, right: 62, bottom: 37.5 };
const cleanLayoutBirth = { left: 13, top: 92, right: 33, bottom: 100 };

function parseLayoutField(pass, key, details) {
  const isName = key === 'name';
  let value = pass.text.trim();
  if (!isName) {
    // The lower-left date strip can also contain a field number or fragments of the signature.
    const dates = new Set(value.match(/\b\d{1,2}[-/.]\d{1,2}[-/.]\d{4}\b/g) || []);
    value = dates.size === 1 ? [...dates][0] : '';
  }
  const field = readDocument('', details, { [key]: value, dateOrder: 'mdy' })[isName ? 0 : 1];
  if (isName && !normalizeName(field.extracted).includes(' ')) {
    return { ...field, state: 'unreadable', extracted: '' };
  }
  return field;
}

function reliableLayoutField(attempts, key, details, fallback) {
  const values = new Map();
  for (const pass of attempts) {
    const field = parseLayoutField(pass, key, details);
    if (field.state === 'unreadable') continue;
    const normalized = key === 'name' ? normalizeName(field.extracted) : normalizeDate(field.extracted, 'mdy');
    const previous = values.get(normalized);
    values.set(normalized, { field, count: (previous?.count || 0) + 1, confidence: Math.max(pass.confidence, previous?.confidence || 0) });
  }
  // Conflicting complete reads remain inconclusive, even when one agrees with the submitted details.
  if (values.size !== 1) return fallback;
  const [read] = values.values();
  return read.confidence >= 60 || read.count >= 2
    ? { ...read.field, confidence: Math.round(read.confidence), agreement: read.count }
    : fallback;
}

function ocrQuality(data, details) {
  const fields = readDocument(data.text || '', details);
  const readable = fields.filter((field) => field.state !== 'unreadable').length;
  const usefulText = Math.min(80, (data.text || '').replace(/\s+/g, ' ').trim().length);
  return readable * 100 + Math.max(0, Number(data.confidence) || 0) + usefulText;
}

function hasEvidence(page, field, name) {
  if (!field.extracted) return false;
  const lines = (page.blocks || []).flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines));
  const parts = name ? normalizeName(field.extracted).split(' ') : [field.extracted.replace(/\D/g, '')];
  const tokens = lines.flatMap((line) => line.words)
    .filter((word) => word.confidence >= 60)
    .flatMap((word) => name ? normalizeName(word.text).split(' ') : [word.text.replace(/\D/g, '')]);

  return parts.every((part) => tokens.includes(part))
    || (page.confidence >= 78 && parts.every((part) => part.length > 0));
}

function chooseField(existing, incoming, dateOrder, isName) {
  if (incoming.state === 'unreadable') return existing;
  if (existing.state === 'unreadable') return incoming;
  const normalize = isName ? normalizeName : (value) => normalizeDate(value, dateOrder);
  return normalize(existing.extracted) === normalize(incoming.extracted)
    ? incoming
    : { ...existing, state: 'unreadable', extracted: '' };
}

/**
 * @param {import('tesseract.js').Worker} worker
 * @param {typeof import('tesseract.js').PSM} psm
 * @param {Scan} source
 * @param {{name:string,birth:string}} details
 * @param {Regions} regions
 * @param {Scan | undefined} crop
 */
export async function recognizeDocument(worker, psm, source, details, regions = {}, crop = undefined) {
  async function recognize(scan, mode, area, blocks = false, whitelist = '') {
    await worker.setParameters({ tessedit_pageseg_mode: mode, tessedit_char_whitelist: whitelist });
    const options = area ? { rectangle: toPixels(area, scan.size) } : {};
    const { data } = await worker.recognize(scan.image, options, { text: true, blocks });
    return data;
  }

  async function recognizeClean(scan, mode, area, cutoff, whitelist = '') {
    const image = await scan.prepareRegion(toPixels(area, scan.size), cutoff);
    return recognize({ image }, mode, undefined, false, whitelist);
  }

  async function recognizeAnchor(mode, area, label) {
    for (const cutoff of [110, 120]) {
      const text = await recognizeClean(crop, mode, area, cutoff);
      if (label.test(text.text)) return true;
    }
    return false;
  }

  const corrected = !regions.card && crop;
  const card = corrected || source;
  const whole = await recognize(card, psm.SPARSE_TEXT, regions.card, true);
  let wholeBest = whole;
  // A binary pass is useful when glare or the card's security background
  // overwhelms the grayscale pass. Keep it as a candidate and select it only
  // when its OCR quality is measurably better.
  if (corrected?.prepareRegion) {
    const binary = await recognizeClean(corrected, psm.SPARSE_TEXT,
      { left: 0, top: 0, right: 100, bottom: 100 }, 128);
    if (ocrQuality(binary, details) > ocrQuality(whole, details)) wholeBest = binary;
  }
  const framedRatio = regions.card
    ? (card.size.width * (regions.card.right - regions.card.left)) / (card.size.height * (regions.card.bottom - regions.card.top))
    : card.size.width / card.size.height;
  const cardShape = framedRatio > 1.26 && framedRatio < 2.1;
  let profile = cardShape && ohioCard(wholeBest.text);
  if (corrected && cardShape && !profile && readDocument(wholeBest.text, details).some((field) => field.state === 'unreadable')) {
    const header = await recognize(card, psm.SPARSE_TEXT, { left: 3, top: 2, right: 96, bottom: 23 });
    profile = ohioCard(wholeBest.text + '\n' + header.text);
    if (!profile && corrected.prepareRegion) {
      // The title can lose thin strokes. Require the independent classification badge too.
      const titleFound = await recognizeAnchor(psm.SINGLE_LINE, layoutHeader, /\bI?[DG]?ENTI[A-Z]{0,3}CATION/i);
      profile = titleFound && await recognizeAnchor(psm.SINGLE_BLOCK, layoutBadge, /\b(?:[I1]\s*)?NON[\s-]*DRIVER\b/i);
    }
  }
  const dateOrder = profile ? 'mdy' : 'auto';
  const empty = readDocument('', details);
  const fields = readDocument(wholeBest.text, details, { dateOrder })
    .map((field, index) => hasEvidence(wholeBest, field, index === 0)
      ? { ...field, confidence: Math.round(Number(wholeBest.confidence) || 0) }
      : empty[index]);
  const text = [wholeBest.text.trim()];
  let autoCropped = Boolean(corrected);

  for (const [index, key] of ['name', 'birth'].entries()) {
    const area = regions[key];
    const profileArea = profile && within(ohioFields[key], regions.card);
    if (!area && !profileArea) continue;
    const pass = await recognize(area ? source : card, key === 'name' ? psm.SINGLE_BLOCK : psm.SINGLE_LINE, area || profileArea);
    const order = area ? regions.dateOrder : dateOrder;
    const recognized = pass.confidence >= 55 ? pass.text : '';
    let focused = readDocument('', details, { [key]: recognized, dateOrder: order })[index];
    if (focused.state !== 'unreadable') focused = { ...focused, confidence: Math.round(Number(pass.confidence) || 0) };
    if (!area && key === 'name' && !normalizeName(focused.extracted).includes(' ')) focused = empty[index];
    if (!area && corrected?.prepareRegion && focused.state === 'unreadable') {
      const bounds = key === 'name' ? cleanLayoutName : cleanLayoutBirth;
      const cutoffs = key === 'name' ? [120, 130] : [95, 105, 115];
      const mode = psm.SINGLE_BLOCK;
      const whitelist = key === 'birth' ? '0123456789-/.' : '';
      const attempts = [];
      for (const cutoff of cutoffs) {
        attempts.push(await recognizeClean(corrected, mode, bounds, cutoff, whitelist));
      }
      const recovered = reliableLayoutField(attempts, key, details, empty[index]);
      if (recovered.state !== 'unreadable') {
        focused = recovered;
        text.push('Enhanced ' + (key === 'name' ? 'name' : 'date of birth') + '\n' + recovered.extracted);
      }
    }
    fields[index] = area ? focused : chooseField(fields[index], focused, dateOrder, index === 0);
    text.push((area ? 'Marked ' : 'Detected ') + (key === 'name' ? 'name' : 'date of birth') + '\n' + (pass.text.trim() || '[Unreadable]'));
  }

  // Keep the engine's raw output for auditability, but also expose a compact,
  // machine-selected field block. The raw sparse-text pass can contain card
  // artwork, security text, and partial labels; consumers should use this
  // block for the values that were actually accepted by the field parser.
  const accepted = fields
    .filter((field) => field.state !== 'unreadable' && field.extracted)
    .map((field) => field.label + ': ' + field.extracted
      + (Number.isFinite(field.confidence) ? ' (' + field.confidence + '% OCR confidence)' : ''));
  if (accepted.length) text.push('Accepted fields\n' + accepted.join('\n'));
  const structured = extractIdFields(text.join('\n'));
  if (Object.keys(structured).length) text.push('Structured card fields\n' + formatIdFields(structured).join('\n'));

  // A questionable border can clip useful text. Try the original only for fields the crop could not establish.
  if (corrected && !profile && fields.some((field, index) => field.state === 'unreadable' && !regions[index === 0 ? 'name' : 'birth'])) {
    const original = await recognize(source, psm.SPARSE_TEXT, undefined, true);
    const fallback = readDocument(original.text, details);
    let usedOriginal = false;
    for (const [index, key] of ['name', 'birth'].entries()) {
      if (!regions[key] && fields[index].state === 'unreadable' && hasEvidence(original, fallback[index], index === 0)) {
        fields[index] = fallback[index];
        usedOriginal = true;
      }
    }
    if (usedOriginal) {
      autoCropped = false;
      text.push('Original photo text\n' + original.text.trim());
    }
  }

  return { text: text.filter(Boolean).join('\n\n'), fields, structured, autoCropped };
}
