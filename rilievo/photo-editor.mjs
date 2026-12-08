import { formatMetres } from './plan-view.mjs';

const brushes = {
  pen: { width: 1, opacity: 1 },
  pencil: { width: 0.65, opacity: 0.55 },
  marker: { width: 2, opacity: 0.78 },
  fountain: { width: 1.3, opacity: 0.94 },
  highlight: { width: 3.5, opacity: 0.35 },
  line: { width: 1, opacity: 1 },
  eraser: { width: 3, opacity: 1 },
  dimension: { width: 1, opacity: 1 }
};

async function loadPhoto(blob) {
  const url = URL.createObjectURL(blob);
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function paintInk(canvas, strokes) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const size = Math.min(canvas.width, canvas.height);
  for (const stroke of strokes) {
    const brush = brushes[stroke.tool];
    if (!brush || !stroke.points.length || stroke.tool === 'dimension') continue;
    ctx.globalCompositeOperation = stroke.tool === 'eraser' ? 'destination-out' : 'source-over';
    ctx.globalAlpha = stroke.opacity * brush.opacity;
    ctx.strokeStyle = ctx.fillStyle = stroke.color;
    ctx.lineCap = stroke.tool === 'highlight' ? 'butt' : 'round';
    ctx.lineJoin = 'round';
    const points = stroke.tool === 'line' ? [stroke.points[0], stroke.points.at(-1)] : stroke.points;
    const width = stroke.width * brush.width * size;
    const pressure = point => stroke.tool === 'pencil' || stroke.tool === 'fountain' ? 0.45 + point.pressure : 1;
    const first = points[0];
    if (points.length === 1 || first === points.at(-1)) {
      ctx.beginPath();
      ctx.arc(first.x * canvas.width, first.y * canvas.height, width * pressure(first) / 2, 0, Math.PI * 2);
      ctx.fill();
    } else if (stroke.tool === 'pencil' || stroke.tool === 'fountain') {
      for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]];
        ctx.lineWidth = width * (pressure(a) + pressure(b)) / 2;
        ctx.beginPath();
        ctx.moveTo(a.x * canvas.width, a.y * canvas.height);
        ctx.lineTo(b.x * canvas.width, b.y * canvas.height);
        ctx.stroke();
      }
    } else {
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(first.x * canvas.width, first.y * canvas.height);
      for (const point of points.slice(1)) ctx.lineTo(point.x * canvas.width, point.y * canvas.height);
      ctx.stroke();
    }
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
}

function composite(canvas, ink, image, strokes) {
  paintInk(ink, strokes);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  ctx.drawImage(ink, 0, 0);
  for (const stroke of strokes) {
    if (stroke.tool !== 'dimension' || stroke.points.length < 2) continue;
    const [a, b] = [stroke.points[0], stroke.points.at(-1)].map(point =>
      ({ x: point.x * canvas.width, y: point.y * canvas.height }));
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (!length) continue;
    const unit = Math.max(1, Math.min(canvas.width, canvas.height) / 420);
    const tx = (a.y - b.y) / length * 5 * unit;
    const ty = (b.x - a.x) / length * 5 * unit;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    for (const point of [a, b]) {
      ctx.moveTo(point.x - tx, point.y - ty);
      ctx.lineTo(point.x + tx, point.y + ty);
    }
    ctx.strokeStyle = '#153147';
    ctx.lineWidth = 4 * unit;
    ctx.stroke();
    ctx.strokeStyle = '#d4f4ff';
    ctx.lineWidth = 1.8 * unit;
    ctx.stroke();
    const label = Number.isFinite(stroke.meters) ? formatMetres(stroke.meters) : 'A–B · —';
    ctx.font = '600 ' + (13 * unit) + 'px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const textWidth = ctx.measureText(label).width + 10 * unit;
    const x = Math.max(textWidth / 2, Math.min(canvas.width - textWidth / 2, (a.x + b.x) / 2));
    const y = Math.max(10 * unit, Math.min(canvas.height - 10 * unit, (a.y + b.y) / 2 - 13 * unit));
    ctx.fillStyle = '#153147';
    ctx.fillRect(x - textWidth / 2, y - 9 * unit, textWidth, 18 * unit);
    ctx.fillStyle = '#fff';
    ctx.fillText(label, x, y);
    ctx.restore();
  }
}

export async function renderAnnotatedPhoto(photo, maxDimension = 2400) {
  const image = await loadPhoto(photo.original);
  const canvas = document.createElement('canvas');
  const ink = document.createElement('canvas');
  const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = ink.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = ink.height = Math.max(1, Math.round(image.naturalHeight * scale));
  composite(canvas, ink, image, photo.strokes);
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (blob) resolve(blob);
    else reject(new Error('Impossibile esportare la foto annotata.'));
  }, 'image/jpeg', 0.9));
}

function bindPhotoPalette(get, stage) {
  const palette = get('photo-palette');
  const grip = get('photo-palette-grip');
  const margin = 8;
  const placement = { x: 1, y: 0.45 };
  let drag;
  let animation;
  const span = () => ({
    x: Math.max(0, stage.clientWidth - palette.offsetWidth - 2 * margin),
    y: Math.max(0, stage.clientHeight - palette.offsetHeight - 2 * margin)
  });
  const position = bounds => ({ x: placement.x * bounds.x, y: placement.y * bounds.y });

  function place() {
    const { x, y } = position(span());
    palette.style.left = (margin + x) + 'px';
    palette.style.top = (margin + y) + 'px';
    palette.style.right = 'auto';
    palette.dataset.side = placement.x < 0.5 ? 'left' : 'right';
  }

  function move(x, y, bounds) {
    const fit = (value, limit, fallback) => limit ? Math.max(0, Math.min(1, value / limit)) : fallback;
    placement.x = fit(x, bounds.x, placement.x);
    placement.y = fit(y, bounds.y, placement.y);
    place();
  }

  function dock() {
    const before = palette.getBoundingClientRect();
    placement.x = placement.x < 0.5 ? 0 : 1;
    place();
    if (!palette.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const after = palette.getBoundingClientRect();
    animation = palette.animate([
      { transform: 'translateX(' + (before.left - after.left) + 'px)' },
      { transform: 'none' }
    ], { duration: 230, easing: 'cubic-bezier(.16,.78,.26,1)' });
  }
  function setCompact(compact) {
    palette.dataset.compact = String(compact);
    for (const button of palette.querySelectorAll('[data-brush]')) {
      if (compact && button.getAttribute('aria-pressed') === 'true') {
        button.setAttribute('aria-label', 'Espandi palette · ' + button.textContent.trim());
      } else {
        button.removeAttribute('aria-label');
      }
    }
    if (compact) {
      placement.x = 1;
      placement.y = 0;
    }
    place();
  }
  grip.addEventListener('pointerdown', event => {
    if (drag || event.button > 0) return;
    event.preventDefault();
    animation?.cancel();
    const start = position(span());
    drag = { id: event.pointerId, x: start.x - event.clientX, y: start.y - event.clientY };
    grip.setPointerCapture(event.pointerId);
  });
  grip.addEventListener('pointermove', event => {
    if (drag?.id === event.pointerId) move(drag.x + event.clientX, drag.y + event.clientY, span());
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    grip.addEventListener(type, event => {
      if (drag?.id !== event.pointerId) return;
      drag = null;
      const rect = stage.getBoundingClientRect();
      if (event.type === 'pointerup' && event.clientX >= rect.right - 120 && event.clientY <= rect.top + 84) {
        setCompact(true);
        return;
      }
      dock();
    });
  }
  grip.addEventListener('keydown', event => {
    const shifts = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] };
    const delta = shifts[event.key];
    if (!delta) return;
    event.preventDefault();
    const bounds = span();
    const { x, y } = position(bounds);
    if (delta[0]) {
      placement.x = delta[0] < 0 ? 0 : 1;
      place();
    } else {
      move(x, y + delta[1], bounds);
    }
  });
  const observer = new ResizeObserver(place);
  observer.observe(stage);
  observer.observe(palette);
  return { place, setCompact, isCompact: () => palette.dataset.compact === 'true' };
}

export function createPhotoEditor({ bindAction, persist, share, laserState, connectLaser, onClose }) {
  const get = id => document.getElementById(id);
  const dialog = get('photo-editor');
  const canvas = get('photo-canvas');
  const stage = get('photo-stage');
  const ink = document.createElement('canvas');
  const tools = [...get('photo-tools').querySelectorAll('[data-brush]')];
  const swatches = [...get('photo-swatches').querySelectorAll('[data-swatch]')];
  const width = get('photo-width');
  const opacity = get('photo-opacity');
  const color = get('photo-color');
  const adjustToggle = get('photo-adjust-toggle');
  const brushSettings = get('photo-brush-settings');
  const strokeSample = get('photo-stroke-sample');
  const status = get('photo-status');
  const laserButton = get('photo-laser');
  let photo;
  let image;
  let draft;
  let activePointer;
  let dimensionStart;
  let armedDimension = null;
  let tool = 'pen';
  let redo = [];
  let frame;
  const settings = new Map();
  const palette = bindPhotoPalette(get, stage);

  function updateLaser() {
    if (!dialog.open) return;
    const phase = laserState();
    laserButton.hidden = tool !== 'dimension' || phase === 'listening';
    laserButton.disabled = ['unavailable', 'connecting', 'enabling'].includes(phase);
    laserButton.textContent = phase === 'ready' ? 'Attiva invio misure' :
      phase === 'connecting' ? 'Connessione Bosch…' : 'Connetti Bosch';
    if (armedDimension !== null) status.textContent = phase === 'listening' ? 'Misura A–B con il Bosch.' :
      'Collega il Bosch per misurare la quota A–B.';
  }

  function showSettings(visible) {
    brushSettings.hidden = !visible;
    adjustToggle.setAttribute('aria-expanded', String(visible));
  }

  function refreshStrokeSample() {
    const brush = brushes[tool];
    strokeSample.style.setProperty('--sample-color', tool === 'eraser' ? 'var(--muted)' : color.value);
    strokeSample.style.setProperty('--sample-height', Math.max(2, Math.min(12, Number(width.value) * brush.width / 2)) + 'px');
    strokeSample.style.opacity = String(tool === 'eraser' ? 1 : brush.opacity * Number(opacity.value) / 100);
  }

  function updateSwatches() {
    for (const button of swatches) {
      button.disabled = tool === 'eraser' || tool === 'dimension';
      button.setAttribute('aria-pressed', String(!button.disabled && button.dataset.swatch === color.value));
    }
  }

  function choose(next) {
    if (tool && width.value) settings.set(tool, [width.value, opacity.value, color.value]);
    tool = next;
    dimensionStart = undefined;
    armedDimension = null;
    const [w, alpha, tint] = settings.get(tool) ?? (tool === 'highlight' ? ['7', '90', '#f4d231'] : ['4', '100', '#ef3434']);
    width.value = w;
    opacity.value = alpha;
    color.value = tint;
    opacity.disabled = color.disabled = tool === 'eraser' || tool === 'dimension';
    adjustToggle.disabled = tool === 'dimension';
    for (const button of tools) {
      const active = button.dataset.brush === tool;
      button.setAttribute('aria-pressed', String(active));
      if (active) get('photo-active-brush').textContent = button.textContent.trim();
    }
    updateSwatches();
    refreshStrokeSample();
    updateLaser();
    if (tool === 'dimension') status.textContent = 'Tocca A e B oppure trascina una linea. Poi misura col Bosch.';
  }

  function draw() {
    if (!image || frame) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      if (!image) return;
      composite(canvas, ink, image, draft ? [...photo.strokes, draft] : photo.strokes);
      if (dimensionStart) {
        const ctx = canvas.getContext('2d');
        const x = dimensionStart.x * canvas.width;
        const y = dimensionStart.y * canvas.height;
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, 2 * Math.PI);
        ctx.fillStyle = '#d4f4ff';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#153147';
        ctx.stroke();
      }
      get('photo-undo').disabled = !photo.strokes.length;
      get('photo-redo').disabled = !redo.length;
    });
  }

  function fit() {
    if (!image || !stage.clientWidth || !stage.clientHeight) return;
    const scale = Math.min(stage.clientWidth / image.naturalWidth, stage.clientHeight / image.naturalHeight);
    const w = Math.max(1, Math.floor(image.naturalWidth * scale));
    const h = Math.max(1, Math.floor(image.naturalHeight * scale));
    const density = Math.min(window.devicePixelRatio || 1, 2);
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    canvas.width = ink.width = Math.round(w * density);
    canvas.height = ink.height = Math.round(h * density);
    draw();
  }
  new ResizeObserver(fit).observe(stage);

  function point(event) {
    const box = canvas.getBoundingClientRect();
    const limit = value => Math.min(1, Math.max(0, value));
    return { x: limit((event.clientX - box.left) / box.width), y: limit((event.clientY - box.top) / box.height),
      pressure: event.pointerType === 'pen' && event.pressure ? event.pressure : 0.5 };
  }

  function save(message = 'Annotazioni salvate su questo iPad.') {
    const id = photo.id;
    persist(photo).then(() => {
      if (photo?.id === id && dialog.open && message && armedDimension === null) status.textContent = message;
    },
      error => { status.textContent = 'Salvataggio non riuscito. ' + error.message; });
  }

  function armDimension(index) {
    armedDimension = index;
    status.textContent = laserState() === 'listening' ? 'Misura A–B con il Bosch.' :
      'Collega il Bosch per misurare la quota A–B.';
    updateLaser();
  }

  function nearestDimension(point) {
    const rect = canvas.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    return photo.strokes.findLastIndex(stroke => {
      if (stroke.tool !== 'dimension') return false;
      const [a, b] = stroke.points;
      const dx = (b.x - a.x) * w;
      const dy = (b.y - a.y) * h;
      const x = (point.x - a.x) * w;
      const y = (point.y - a.y) * h;
      const t = Math.max(0, Math.min(1, (x * dx + y * dy) / (dx * dx + dy * dy)));
      return Math.hypot(x - dx * t, y - dy * t) < 14;
    });
  }

  canvas.addEventListener('pointerdown', event => {
    if (!image || event.button > 0) return;
    if (activePointer !== undefined && event.pointerType !== 'pen') return;
    event.preventDefault();
    activePointer = event.pointerId;
    canvas.setPointerCapture(activePointer);
    draft = { tool, width: Number(width.value) / 650, opacity: tool === 'eraser' ? 1 : Number(opacity.value) / 100,
      color: color.value, points: [point(event)] };
    draw();
  });
  canvas.addEventListener('pointermove', event => {
    if (event.pointerId !== activePointer || !draft) return;
    const events = event.getCoalescedEvents?.();
    for (const sample of events?.length ? events : [event]) draft.points.push(point(sample));
    draw();
  });
  function endStroke(event) {
    if (event.pointerId !== activePointer || !draft) return;
    if (event.type === 'pointerup') {
      const last = point(event);
      const previous = draft.points.at(-1);
      if (last.x !== previous.x || last.y !== previous.y) draft.points.push(last);
    }
    if (draft.tool === 'dimension') {
      const first = draft.points[0];
      const last = draft.points.at(-1);
      activePointer = undefined;
      draft = null;
      if (event.type === 'pointerup') {
        const rect = canvas.getBoundingClientRect();
        const dragged = Math.hypot((last.x - first.x) * rect.width, (last.y - first.y) * rect.height) >= 8;
        const existing = dragged || dimensionStart ? -1 : nearestDimension(last);
        if (existing >= 0) armDimension(existing);
        else if (dragged || dimensionStart) {
          const a = dragged ? first : dimensionStart;
          if (a.x !== last.x || a.y !== last.y) {
            const stroke = { tool: 'dimension', points: [a, last], meters: null, color: '#d4f4ff', width: 0.01, opacity: 1 };
            photo.strokes = [...photo.strokes, stroke];
            redo = [];
            armDimension(photo.strokes.length - 1);
            save('');
          }
          dimensionStart = undefined;
        } else {
          dimensionStart = last;
          armedDimension = null;
          status.textContent = 'Punto A segnato. Tocca il punto B.';
        }
      }
      draw();
      return;
    }
    photo.strokes = [...photo.strokes, draft];
    activePointer = undefined;
    draft = null;
    redo = [];
    save();
    draw();
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, endStroke);
  canvas.addEventListener('contextmenu', event => event.preventDefault());
  for (const slider of [width, opacity]) {
    function adjust(event) {
      const rect = slider.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
      slider.value = Math.round(Number(slider.min) + ratio * (Number(slider.max) - Number(slider.min)));
      refreshStrokeSample();
    }
    slider.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'pen' || slider.disabled) return;
      event.preventDefault();
      slider.setPointerCapture(event.pointerId);
      adjust(event);
    });
    slider.addEventListener('pointermove', event => {
      if (event.pointerType === 'pen' && slider.hasPointerCapture(event.pointerId)) adjust(event);
    });
  }
  color.addEventListener('pointerup', event => {
    if (event.pointerType === 'pen' && !color.disabled && color.showPicker) {
      try { color.showPicker(); } catch { /* The native click remains available. */ }
    }
  });
  for (const slider of [width, opacity]) slider.addEventListener('input', refreshStrokeSample);
  bindAction(adjustToggle, () => showSettings(brushSettings.hidden));
  for (const button of tools) bindAction(button, () => {
    if (palette.isCompact()) {
      palette.setCompact(false);
      return;
    }
    if (tool === 'dimension' && button.dataset.brush === tool) {
      status.textContent = 'Tocca A e B oppure tocca una quota già tracciata per rimisurarla.';
      return;
    }
    if (button.dataset.brush === tool) showSettings(brushSettings.hidden);
    else {
      choose(button.dataset.brush);
      showSettings(false);
    }
  });
  for (const button of swatches) bindAction(button, () => {
    color.value = button.dataset.swatch;
    updateSwatches();
    refreshStrokeSample();
  });
  color.addEventListener('input', () => {
    updateSwatches();
    refreshStrokeSample();
  });
  bindAction(get('photo-undo'), () => {
    if (!photo.strokes.length) return;
    redo.push(photo.strokes.at(-1));
    photo.strokes = photo.strokes.slice(0, -1);
    armedDimension = null;
    dimensionStart = undefined;
    save();
    draw();
  });
  bindAction(get('photo-redo'), () => {
    if (!redo.length) return;
    photo.strokes = [...photo.strokes, redo.pop()];
    save();
    draw();
  });
  bindAction(get('photo-close'), () => dialog.close());
  bindAction(laserButton, connectLaser);
  dialog.addEventListener('close', () => {
    image = null;
    activePointer = undefined;
    draft = null;
    dimensionStart = undefined;
    armedDimension = null;
    onClose?.();
  });
  bindAction(get('photo-save'), () => {
    share(photo.original, photo.name, 'Nel menu Apple scegli “Salva immagine” se disponibile.', status);
  });

  return {
    updateLaser,
    receiveMeasurement(meters) {
      if (!dialog.open || armedDimension === null || !Number.isFinite(meters) || meters <= 0) return false;
      photo.strokes = photo.strokes.map((stroke, index) => index === armedDimension ? { ...stroke, meters } : stroke);
      armedDimension = null;
      save('Quota salvata · ' + formatMetres(meters));
      draw();
      return true;
    },
    async open(record) {
      const decoded = await loadPhoto(record.original);
      photo = record;
      image = decoded;
      redo = [];
      status.textContent = '';
      choose(tool);
      showSettings(false);
      dialog.showModal();
      fit();
      palette.setCompact(false);
      updateLaser();
    }
  };
}
