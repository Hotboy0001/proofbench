import { areaKeys, edges, validArea } from './document-ocr.js';

const wholePhoto = { left: 0, top: 0, right: 100, bottom: 100 };

export function createRegionPicker(root) {
  const canvas = root.querySelector('canvas');
  const ctx = canvas.getContext('2d');
  const area = root.querySelector('#ocr-area');
  const order = root.querySelector('#ocr-date-order');
  const status = root.querySelector('#ocr-area-status');
  const inputs = Object.fromEntries(edges.map((edge) => [edge, root.querySelector('[data-edge="' + edge + '"]')]));
  let photo;
  let regions = {};
  let start;

  function draw(box = regions[area.value]) {
    if (!photo) return;
    const { width, height } = canvas;
    ctx.drawImage(photo, 0, 0, width, height);
    if (!box) return;
    const left = width * box.left / 100;
    const right = width * box.right / 100;
    const top = height * box.top / 100;
    const bottom = height * box.bottom / 100;
    ctx.fillStyle = '#11201fb8';
    ctx.fillRect(0, 0, width, top);
    ctx.fillRect(0, bottom, width, height - bottom);
    ctx.fillRect(0, top, left, bottom - top);
    ctx.fillRect(right, top, width - right, bottom - top);
    ctx.strokeStyle = '#dfff81';
    ctx.lineWidth = Math.max(2, width / 200);
    ctx.strokeRect(left, top, right - left, bottom - top);
  }

  function sync() {
    const box = regions[area.value] || wholePhoto;
    for (const edge of edges) inputs[edge].value = box[edge];
    order.closest('label').hidden = area.value !== 'birth';
    const marked = areaKeys.filter((key) => regions[key]).map((key) => ({card:'card',name:'name',birth:'date of birth'})[key]);
    status.textContent = marked.length ? 'Marked areas · ' + marked.join(', ') : 'No areas marked. OCR will read the whole photo.';
    draw();
  }

  function save(box) {
    if (!validArea(box)) {
      status.textContent = 'Draw a larger area or check the edge values. Right and bottom must be at least 2 points past left and top.';
      draw();
      return;
    }
    regions[area.value] = box;
    sync();
  }

  function point(event) {
    const rect = canvas.getBoundingClientRect();
    const percent = (pixel, dimension) => Math.round(Math.max(0, Math.min(100, pixel * 100 / dimension)) * 10) / 10;
    return { x: percent(event.clientX - rect.left, rect.width), y: percent(event.clientY - rect.top, rect.height) };
  }

  function boxFrom(event) {
    const end = point(event);
    return {
      left: Math.min(start.x, end.x), top: Math.min(start.y, end.y),
      right: Math.max(start.x, end.x), bottom: Math.max(start.y, end.y),
    };
  }

  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    start = point(event);
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', (event) => { if (start && event.isPrimary) draw(boxFrom(event)); });
  canvas.addEventListener('pointerup', (event) => {
    if (!start || !event.isPrimary) return;
    const box = boxFrom(event);
    start = undefined;
    save(box);
  });
  canvas.addEventListener('pointercancel', () => { start = undefined; draw(); });
  area.addEventListener('change', sync);
  root.querySelector('#ocr-set-area').addEventListener('click', () => {
    save(Object.fromEntries(edges.map((edge) => [edge, inputs[edge].valueAsNumber])));
  });
  root.querySelector('#ocr-clear-area').addEventListener('click', () => {
    delete regions[area.value];
    sync();
  });

  return {
    setPhoto(source) {
      photo = source;
      regions = {};
      start = undefined;
      root.open = false;
      root.hidden = !source;
      for (const option of area.options) option.hidden = false;
      area.value = 'card';
      order.value = 'auto';
      if (!source) {
        canvas.width = 0;
        canvas.height = 0;
        return;
      }
      canvas.width = source.width;
      canvas.height = source.height;
      sync();
    },
    setHidden(hidden) { root.hidden = hidden; },
    offer(missing) {
      for (const option of area.options) option.hidden = option.value !== 'card' && !missing.includes(option.value);
      if (missing.length && !missing.includes(area.value)) area.value = missing[0];
      if (!missing.length) root.open = false;
      sync();
    },
    selections() {
      return regions.birth ? { ...regions, dateOrder: order.value } : { ...regions };
    },
  };
}
