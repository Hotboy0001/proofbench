import { mergeIdFields } from '../id-fields.js';

export function mergeBarcodeResult(documentResult, barcodeResult) {
  if (!barcodeResult?.structured || !Object.keys(barcodeResult.structured).length) return documentResult;
  const structured = mergeIdFields(documentResult.structured || {}, barcodeResult.structured);
  const barcodeText = Object.entries(barcodeResult.structured)
    .map(([key, field]) => key.replaceAll('_', ' ') + ': ' + field.value + ' (barcode)');
  const conflicts = Object.entries(structured)
    .filter(([, field]) => field.status === 'conflict')
    .map(([key, field]) => key.replaceAll('_', ' ') + ': barcode ' + field.value + ' vs OCR ' + field.conflict_with);
  const text = documentResult.text + '\n\nBarcode fields\n' + barcodeText.join('\n')
    + (conflicts.length ? '\n\nCross-source conflicts\n' + conflicts.join('\n') : '');
  return { ...documentResult, structured, text };
}
