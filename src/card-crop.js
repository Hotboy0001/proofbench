const cardRatio = 1.59;
const pointDistance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function orderedCorners(polygon) {
  const points = Array.from({ length: 4 }, (_, index) => ({
    x: polygon.data32S[2 * index], y: polygon.data32S[2 * index + 1],
  }));
  const center = points.reduce((sum, point) => ({ x: sum.x + point.x / 4, y: sum.y + point.y / 4 }), { x: 0, y: 0 });
  points.sort((a, b) => Math.atan2(a.y - center.y, a.x - center.x) - Math.atan2(b.y - center.y, b.x - center.x));
  const start = points.findIndex((point) => point.x + point.y === Math.min(...points.map(({ x, y }) => x + y)));
  return [...points.slice(start), ...points.slice(0, start)];
}

function cardCandidate(cv, polygon, view) {
  const area = Math.abs(cv.contourArea(polygon)) / (view.cols * view.rows);
  if (area < 0.12 || area > 0.94 || !cv.isContourConvex(polygon)) return undefined;
  const points = orderedCorners(polygon);
  const [tl, tr, br, bl] = points;
  if (points.some(({ x, y }) => Math.min(x, y, view.cols - 1 - x, view.rows - 1 - y) < 2)) return undefined;
  const widths = [pointDistance(tl, tr), pointDistance(bl, br)];
  const heights = [pointDistance(tl, bl), pointDistance(tr, br)];
  const width = Math.max(...widths);
  const height = Math.max(...heights);
  const ratio = width / height;
  if (ratio < 1.26 || ratio > 2.1 || width < view.cols * 0.4
    || Math.min(...widths) < width * 0.7 || Math.min(...heights) < height * 0.7) return undefined;

  return { points, width, height, score: area / (1 + 1.8 * Math.abs(ratio - cardRatio)) };
}

/** Returns a perspective-corrected copy for OCR, or undefined when no plausible card is found. */
export function cropIdCard(cv, { width, height, data }) {
  const buffers = [];
  const own = (buffer) => { buffers.push(buffer); return buffer; };
  try {
    const source = own(cv.matFromArray(height, width, cv.CV_8UC4, data));
    const view = own(new cv.Mat());
    const gray = own(new cv.Mat());
    const edges = own(new cv.Mat());
    const hierarchy = own(new cv.Mat());
    const polygon = own(new cv.Mat());
    const kernel = own(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5)));
    const scale = Math.min(1, 760 / Math.max(width, height));
    cv.resize(source, view, new cv.Size(Math.round(width * scale), Math.round(height * scale)), 0, 0, cv.INTER_AREA);
    cv.cvtColor(view, gray, cv.COLOR_RGBA2GRAY);


    function findCard(masks) {
      let best;
      for (const mask of masks) {
        const contours = new cv.MatVector();
        try {
          mask();
          cv.morphologyEx(edges, edges, cv.MORPH_CLOSE, kernel);
          cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
          for (let index = 0; index < contours.size(); index += 1) {
            const contour = contours.get(index);
            try {
              if (Math.abs(cv.contourArea(contour)) < view.cols * view.rows * 0.12) continue;
              cv.approxPolyDP(contour, polygon, 0.021 * cv.arcLength(contour, true), true);
              if (polygon.rows !== 4) continue;
              const candidate = cardCandidate(cv, polygon, view);
              if (candidate && (!best || candidate.score > best.score)) best = candidate;
            } finally {
              contour.delete();
            }
          }
        } finally {
          contours.delete();
        }
      }
      return best;
    }

    cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
    let best = findCard([[25, 75], [50, 135]].map(([low, high]) => () => cv.Canny(gray, edges, low, high)));
    let padding = 1;
    if (!best) {
      // Color boundaries can persist when document and background have similar brightness.
      const rgb = own(new cv.Mat());
      const lab = own(new cv.Mat());
      const channels = own(new cv.MatVector());
      cv.cvtColor(view, rgb, cv.COLOR_RGBA2RGB);
      cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
      cv.split(lab, channels);
      const chroma = [own(channels.get(1)), own(channels.get(2))];
      for (const channel of chroma) cv.GaussianBlur(channel, channel, new cv.Size(5, 5), 0);
      best = findCard(chroma.map((channel) => () => cv.Canny(channel, edges, 8, 24)));
      if (!best) {
        // Group similar colors when JPEG compression has interrupted the chromatic edge.
        const cuts = [120, 123, 126, 130, 133, 136];
        best = findCard(chroma.flatMap((channel) => cuts.map((cut) => () =>
          cv.threshold(channel, edges, cut, 255, cv.THRESH_BINARY_INV))));
        padding = 1.05;
      }
    }
    if (!best) return undefined;

    const resultWidth = Math.round(best.width * padding / scale);
    const resultHeight = Math.round(best.height * padding / scale);
    const center = best.points.reduce((sum, point) => ({ x: sum.x + point.x / 4, y: sum.y + point.y / 4 }), { x: 0, y: 0 });
    const inputCorners = own(cv.matFromArray(4, 1, cv.CV_32FC2, best.points.flatMap(({ x, y }) => [
      (center.x + (x - center.x) * padding) * width / view.cols,
      (center.y + (y - center.y) * padding) * height / view.rows,
    ])));
    const outputCorners = own(cv.matFromArray(4, 1, cv.CV_32FC2, [
      0, 0, resultWidth - 1, 0, resultWidth - 1, resultHeight - 1, 0, resultHeight - 1,
    ]));
    const matrix = own(cv.getPerspectiveTransform(inputCorners, outputCorners));
    const corrected = own(new cv.Mat());
    cv.warpPerspective(source, corrected, matrix, new cv.Size(resultWidth, resultHeight), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
    return { width: resultWidth, height: resultHeight, data: new Uint8ClampedArray(corrected.data) };
  } finally {
    for (const buffer of buffers.reverse()) buffer.delete();
  }
}
