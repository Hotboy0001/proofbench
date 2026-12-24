const aamvaLabels = {
  DCS: 'full_name', DCT: 'full_name', DAC: 'full_name', DBB: 'date_of_birth', DAQ: 'document_number',
  DAG: 'address_line_1', DAI: 'city', DAJ: 'issuing_state', DAK: 'postal_code',
  DCG: 'country', DBA: 'expiration_date', DBD: 'issue_date',
};

function normalizeAamvaDate(value) {
  const raw = String(value || '').replace(/\D/g, '');
  if (raw.length !== 8) return '';
  const year = raw.slice(4, 8);
  const month = raw.slice(0, 2);
  const day = raw.slice(2, 4);
  return `${year}-${month}-${day}`;
}

export function parseAamva(rawValue) {
  const text = String(rawValue || '');
  const structured = {};
  let familyName = '';
  let givenName = '';
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([A-Z]{3})(.*)$/);
    if (!match || !aamvaLabels[match[1]]) continue;
    const key = aamvaLabels[match[1]];
    if (match[1] === 'DCS') familyName = match[2].trim();
    if (match[1] === 'DAC') givenName = match[2].trim();
    const value = match[1] === 'DBB' || match[1] === 'DBA' || match[1] === 'DBD'
      ? normalizeAamvaDate(match[2]) : match[2].trim();
    if (!value || structured[key]) continue;
    structured[key] = { value, normalized_value: value, confidence: 99, source: 'barcode' };
  }
  if (familyName && givenName) {
    const value = givenName + ' ' + familyName;
    structured.full_name = { value, normalized_value: value, confidence: 99, source: 'barcode' };
  }
  return structured;
}

export async function scanIdBarcode(image) {
  if (!globalThis.BarcodeDetector) return { state: 'unavailable', structured: {}, detail: 'Barcode scanning is not available in this browser.' };
  try {
    const detector = new globalThis.BarcodeDetector({ formats: ['pdf417', 'code_128', 'qr_code'] });
    const codes = await detector.detect(image);
    const barcode = codes.find((code) => code.format === 'pdf417') || codes[0];
    if (!barcode?.rawValue) return { state: 'unreadable', structured: {}, detail: 'No readable barcode was found on the back of the ID.' };
    return { state: 'read', structured: parseAamva(barcode.rawValue), detail: barcode.format + ' barcode read.' };
  } catch {
    return { state: 'unreadable', structured: {}, detail: 'The barcode could not be decoded.' };
  }
}
