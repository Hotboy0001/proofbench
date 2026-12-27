import { normalizeDate } from './verification.js';

const linesOf = (text) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
const clean = (value) => value.replace(/[|<>]/g, ' ').replace(/\s+/g, ' ').trim();

function labeled(lines, pattern) {
  for (const [index, line] of lines.entries()) {
    const match = line.match(pattern);
    if (!match) continue;
    const value = clean(line.slice(match[0].length).replace(/^[\s:;,.\-]+/, '')) || clean(lines[index + 1] || '');
    if (value) return { value, confidence: 75, source: 'visual_ocr' };
  }
  return undefined;
}

function dateField(lines, pattern) {
  const found = labeled(lines, pattern);
  if (!found) return undefined;
  const date = normalizeDate(found.value, 'mdy');
  return date ? { ...found, value: date, normalized_value: date } : undefined;
}

export function extractIdFields(text) {
  const lines = linesOf(text);
  const joined = lines.join(' ');
  const result = {};
  const add = (key, field) => { if (field?.value) result[key] = field; };

  add('issuing_state', labeled(lines, /^(?:state|issuing state|jurisdiction)\b/i));
  add('country', labeled(lines, /^(?:country|issuing country)\b/i));
  add('address_line_1', lines.map((line) => clean(line).match(/^\d{1,6}\s+[A-Z][A-Z .'-]{2,}\s+(?:RD|ROAD|ST|STREET|AVE|AVENUE|BLVD|DR|DRIVE|LN|LANE|CT|COURT)\b/i)?.[0]).find(Boolean)
    ? { value: lines.map((line) => clean(line).match(/^\d{1,6}\s+[A-Z][A-Z .'-]{2,}\s+(?:RD|ROAD|ST|STREET|AVE|AVENUE|BLVD|DR|DRIVE|LN|LANE|CT|COURT)\b/i)?.[0]).find(Boolean), confidence: 65, source: 'visual_ocr' }
    : undefined);
  const postal = joined.match(/\b\d{5}(?:-\d{4})?\b/);
  add('postal_code', postal ? { value: postal[0], normalized_value: postal[0], confidence: 80, source: 'visual_ocr' } : undefined);
  add('document_number', labeled(lines, /^(?:document(?: number)?|doc(?:ument)?|id(?:entification)?|license|4dno|dl)\b/i));
  add('issue_date', dateField(lines, /^(?:issue(?:d)?|issued date|4d\|?98)\b/i));
  add('expiration_date', dateField(lines, /^(?:exp(?:iration)?|expires|expiration date)\b/i));

  // AAMVA cards commonly print the issuing state as a two-letter token even
  // when the label is damaged. Keep this as a low-confidence candidate.
  if (!result.issuing_state) {
    const state = joined.match(/\b(OH|NY|CA|TX|FL|PA|MI|IL|GA|NC|VA|WA|AZ|CO|MA|NJ|MD|OR|TN|IN|MO|WI|MN|AL|SC|KY|OK|CT|UT|IA|NV|AR|MS|KS|NM|NE|WV|ID|HI|NH|ME|RI|MT|DE|SD|ND|AK|VT|WY)\b/i);
    if (state) result.issuing_state = { value: state[1].toUpperCase(), normalized_value: state[1].toUpperCase(), confidence: 55, source: 'visual_ocr' };
  }
  if (!result.country && /\b(?:USA|UNITED STATES|UNITED STATES OF AMERICA)\b/i.test(joined)) {
    result.country = { value: 'United States', normalized_value: 'US', confidence: 70, source: 'visual_ocr' };
  }
  return result;
}

export function formatIdFields(fields) {
  return Object.entries(fields).map(([key, field]) => {
    const label = key.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
    return `${label}: ${field.value} (${field.confidence}% ${field.source.replace('_', ' ')})`;
  });
}

export function mergeIdFields(visual = {}, barcode = {}) {
  const merged = { ...visual };
  for (const [key, incoming] of Object.entries(barcode)) {
    const existing = merged[key];
    const prior = String(existing?.normalized_value || existing?.value || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
    const next = String(incoming?.normalized_value || incoming?.value || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
    if (prior && next && prior !== next) {
      merged[key] = { ...incoming, status: 'conflict', conflict_with: existing.value };
    } else {
      merged[key] = { ...existing, ...incoming, status: prior && next ? 'agreement' : 'barcode_only' };
    }
  }
  return merged;
}
