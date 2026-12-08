const brushes = {
  pen: { width: 1, opacity: 1 },
  pencil: { width: 0.65, opacity: 0.55 },
  marker: { width: 2, opacity: 0.78 },
  fountain: { width: 1.3, opacity: 0.94 },
  highlight: { width: 3.5, opacity: 0.35 },
  line: { width: 1, opacity: 1 },
  eraser: { width: 3, opacity: 1 }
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
    if (!brush || !stroke.points.length) continue;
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
}

export async function renderAnnotatedPhoto(photo) {
  const image = await loadPhoto(photo.original);
  const canvas = document.createElement('canvas');
  const ink = document.createElement('canvas');
  const scale = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = ink.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = ink.height = Math.max(1, Math.round(image.naturalHeight * scale));
  composite(canvas, ink, image, photo.strokes);
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (blob) resolve(blob);
    else reject(new Error('Impossibile esportare la foto annotata.'));
  }, 'image/jpeg', 0.9));
}

function bindPhotoPalette(get, stage, bindAction) {
  const palette = get('photo-palette');
  const panel = get('photo-palette-body');
  const toggle = get('photo-palette-toggle');
  const shortcut = get('photo-palette-shortcut');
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
  }

  function move(x, y, bounds) {
    const fit = (value, limit, fallback) => limit ? Math.max(0, Math.min(1, value / limit)) : fallback;
    placement.x = fit(x, bounds.x, placement.x);
    placement.y = fit(y, bounds.y, placement.y);
    place();
  }

  function animateChange(before, resize = false) {
    if (!palette.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const after = palette.getBoundingClientRect();
    if (!before.width || !after.width || !before.height || !after.height) return;
    const scale = resize ? ' scale(' + before.width / after.width + ', ' + before.height / after.height + ')' : '';
    animation = palette.animate([
      { transform: 'translate(' + (before.left - after.left) + 'px, ' + (before.top - after.top) + 'px)' + scale },
      { transform: 'none' }
    ], { duration: resize ? 185 : 215, easing: 'cubic-bezier(.16,.78,.26,1)' });
  }

  function setExpanded(expanded) {
    animation?.cancel();
    const changed = panel.hidden === expanded;
    const before = palette.getBoundingClientRect();
    panel.hidden = !expanded;
    for (const control of [toggle, shortcut]) control.setAttribute('aria-expanded', String(expanded));
    toggle.textContent = expanded ? 'Riduci' : 'Strumenti';
    place();
    if (changed) animateChange(before, true);
  }
  const togglePanel = () => setExpanded(panel.hidden);
  bindAction(toggle, togglePanel);
  bindAction(shortcut, togglePanel);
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
      if (event.type !== 'pointerup') return;
      const bounds = span();
      const { x, y } = position(bounds);
      const edges = [
        { distance: x, x: 0, y }, { distance: bounds.x - x, x: bounds.x, y },
        { distance: y, x, y: 0 }, { distance: bounds.y - y, x, y: bounds.y }
      ].filter(edge => edge.distance > 0 && edge.distance <= 36);
      const nearest = edges.sort((a, b) => a.distance - b.distance)[0];
      if (!nearest) return;
      const before = palette.getBoundingClientRect();
      move(nearest.x, nearest.y, bounds);
      animateChange(before);
    });
  }
  grip.addEventListener('keydown', event => {
    const shifts = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] };
    const delta = shifts[event.key];
    if (!delta) return;
    event.preventDefault();
    const bounds = span();
    const { x, y } = position(bounds);
    move(x + delta[0], y + delta[1], bounds);
  });
  const observer = new ResizeObserver(place);
  observer.observe(stage);
  observer.observe(palette);
  return () => setExpanded(true);
}

export function createPhotoEditor({ bindAction, persist, share }) {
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
  let photo;
  let image;
  let draft;
  let activePointer;
  let tool = 'pen';
  let redo = [];
  let frame;
  const settings = new Map();
  const openPalette = bindPhotoPalette(get, stage, bindAction);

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
      button.disabled = tool === 'eraser';
      button.setAttribute('aria-pressed', String(!button.disabled && button.dataset.swatch === color.value));
    }
  }

  function choose(next) {
    if (tool && width.value) settings.set(tool, [width.value, opacity.value, color.value]);
    tool = next;
    const [w, alpha, tint] = settings.get(tool) ?? (tool === 'highlight' ? ['7', '90', '#f4d231'] : ['4', '100', '#ef3434']);
    width.value = w;
    opacity.value = alpha;
    color.value = tint;
    opacity.disabled = color.disabled = tool === 'eraser';
    for (const button of tools) {
      const active = button.dataset.brush === tool;
      button.setAttribute('aria-pressed', String(active));
      if (active) get('photo-active-brush').textContent = button.textContent.trim();
    }
    updateSwatches();
    refreshStrokeSample();
  }

  function draw() {
    if (!image || frame) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      if (!image) return;
      composite(canvas, ink, image, draft ? [...photo.strokes, draft] : photo.strokes);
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

  function save() {
    persist(photo).then(() => { status.textContent = 'Annotazioni salvate su questo iPad.'; },
      error => { status.textContent = 'Salvataggio non riuscito. ' + error.message; });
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
  dialog.addEventListener('close', () => {
    image = null;
    activePointer = undefined;
    draft = null;
  });
  bindAction(get('photo-save'), () => {
    share(photo.original, photo.name, 'Nel menu Apple scegli “Salva immagine” se disponibile.', status);
  });

  return {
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
      openPalette();
    }
  };
}
