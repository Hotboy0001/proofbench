/** Produces a padded, double-resolution text crop for the OCR engine. */
export function binarizeTextRegion({ data, width }, rectangle, cutoff) {
  const padding = 10;
  const scale = 2;
  const { left, top, width: columns, height: rows } = rectangle;
  const outputWidth = columns * scale + padding * 2;
  const outputHeight = rows * scale + padding * 2;
  const output = new Uint8ClampedArray(outputWidth * outputHeight * 4).fill(255);
  const gray = new Float32Array(columns * rows);

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const index = ((top + row) * width + left + column) * 4;
      gray[row * columns + column] = data[index] * 0.2126 + data[index + 1] * 0.7152 + data[index + 2] * 0.0722;
    }
  }

  for (let y = 0; y < rows * scale; y += 1) {
    const sy = Math.max(0, (y + 0.5) / scale - 0.5);
    const y0 = Math.floor(sy);
    const y1 = Math.min(rows - 1, y0 + 1);
    for (let x = 0; x < columns * scale; x += 1) {
      const sx = Math.max(0, (x + 0.5) / scale - 0.5);
      const x0 = Math.floor(sx);
      const x1 = Math.min(columns - 1, x0 + 1);
      const upper = gray[y0 * columns + x0] * (1 - (sx - x0)) + gray[y0 * columns + x1] * (sx - x0);
      const lower = gray[y1 * columns + x0] * (1 - (sx - x0)) + gray[y1 * columns + x1] * (sx - x0);
      const luma = upper * (1 - (sy - y0)) + lower * (sy - y0);
      if (luma >= cutoff) continue;
      const index = ((y + padding) * outputWidth + x + padding) * 4;
      output[index] = output[index + 1] = output[index + 2] = 0;
    }
  }

  return { data: output, width: outputWidth, height: outputHeight };
}

