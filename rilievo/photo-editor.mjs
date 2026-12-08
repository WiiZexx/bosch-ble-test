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
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('Bluefy non riesce a leggere questa immagine.'));
      image.src = url;
    });
    return { image, release: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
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
  const { image, release } = await loadPhoto(photo.original);
  const canvas = document.createElement('canvas');
  const ink = document.createElement('canvas');
  try {
    const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = ink.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = ink.height = Math.max(1, Math.round(image.naturalHeight * scale));
    composite(canvas, ink, image, photo.strokes);
  } finally {
    release();
  }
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
  function spring(frameAt, duration = 440) {
    if (!palette.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
    const frames = Array.from({ length: 31 }, (_, index) => {
      const t = index / 30;
      const elapsed = t * duration / 1000;
      const travel = index === 30 ? 1 :
        1 - Math.exp(-13 * elapsed) * (Math.cos(22 * elapsed) + 13 / 22 * Math.sin(22 * elapsed));
      return { ...frameAt(t, travel), offset: t };
    });
    animation = palette.animate(frames, { duration, fill: 'both', easing: 'linear' });
    const current = animation;
    current.finished.then(() => {
      if (animation === current) current.cancel();
    }, () => {});
    return current;
  }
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
    const after = palette.getBoundingClientRect();
    const dx = before.left - after.left;
    if (Math.abs(dx) >= 1) spring((_, travel) => {
      const shift = travel <= 1 ? dx * (1 - travel) : -Math.sign(dx) * Math.min(7, Math.abs(dx) * (travel - 1));
      return { transform: `translate3d(${shift}px, 0, 0)` };
    });
  }
  function applyCompact(compact) {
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
  function setCompact(compact, animate = true) {
    animation?.cancel();
    const changed = (palette.dataset.compact === 'true') !== compact;
    if (!changed || !animate) return applyCompact(compact);
    const before = palette.getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    if (compact) {
      const dx = stageRect.right - margin - before.right;
      const dy = stageRect.top + margin - before.top;
      const bottom = Math.max(0, before.height - 52);
      const left = Math.max(0, before.width - 57);
      const current = spring((time, travel) => {
        const reveal = Math.min(1, travel);
        return {
          transform: `translate3d(${dx * travel}px, ${dy * travel}px, 0)`,
          clipPath: `inset(0 0 ${bottom * reveal}px ${left * reveal}px round ${26 - 9 * reveal}px)`,
          opacity: 1 - Math.max(0, (time - .8) * 2)
        };
      }, 380);
      if (current) {
        current.finished.then(() => applyCompact(true), () => {});
        return;
      }
      applyCompact(true);
      return;
    }
    applyCompact(false);
    const after = palette.getBoundingClientRect();
    const bottom = Math.max(0, after.height - before.height);
    const left = Math.max(0, after.width - before.width);
    spring((_, travel) => {
      const hidden = Math.max(0, 1 - travel);
      return {
        clipPath: `inset(0 0 ${bottom * hidden}px ${left * hidden}px round ${26 - 8 * hidden}px)`,
        transform: `scale(${1 + (travel - 1) * .10})`
      };
    });
  }
  function dragPosition(event, current) {
    const clamp = (value, limit) => Math.max(0, Math.min(limit, value));
    return {
      x: clamp(current.start.x + event.clientX - current.pointer.x, current.bounds.x),
      y: clamp(current.start.y + event.clientY - current.pointer.y, current.bounds.y)
    };
  }
  grip.addEventListener('pointerdown', event => {
    if (drag || event.button > 0) return;
    event.preventDefault();
    const visual = palette.getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    animation?.cancel();
    const bounds = span();
    const start = { x: visual.left - stageRect.left - margin, y: visual.top - stageRect.top - margin };
    drag = { id: event.pointerId, bounds, start, base: position(bounds), pointer: { x: event.clientX, y: event.clientY }, next: start };
    palette.dataset.dragging = 'true';
    grip.setPointerCapture(event.pointerId);
  });
  grip.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const current = drag;
    current.next = dragPosition(event, current);
    if (current.frame) return;
    current.frame = requestAnimationFrame(() => {
      if (drag !== current) return;
      current.frame = null;
      const { x, y } = current.next;
      palette.style.transform = `translate3d(${x - current.base.x}px, ${y - current.base.y}px, 0)`;
      palette.dataset.side = x < current.bounds.x / 2 ? 'left' : 'right';
    });
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    grip.addEventListener(type, event => {
      if (drag?.id !== event.pointerId) return;
      const current = drag;
      const point = type === 'pointerup' ? dragPosition(event, current) : current.next;
      drag = null;
      palette.style.transform = '';
      delete palette.dataset.dragging;
      move(point.x, point.y, current.bounds);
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
  const observer = new ResizeObserver(() => { if (!drag) place(); });
  observer.observe(stage);
  observer.observe(palette);
  return { place, setCompact, isCompact: () => palette.dataset.compact === 'true' };
}

export function createPhotoEditor({ bindAction, persist, share, laserState, connectLaser, openManualQuote, onClose }) {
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
  const manualButton = get('photo-manual-quote');
  const closeButton = get('photo-close');
  let photo;
  let image;
  let releaseImage;
  let opening = false;
  let closing = false;
  let pendingSave = Promise.resolve(true);
  let draft;
  let activePointer;
  let dimensionStart;
  let armedDimension = null;
  let editingDimension = null;
  let heldDimension;
  let holdTimer;
  let handleDrag;
  let tool = 'pen';
  let redo = [];
  let frame;
  const settings = new Map();
  const palette = bindPhotoPalette(get, stage);

  function updateLaser() {
    if (!dialog.open) return;
    const phase = laserState();
    manualButton.hidden = armedDimension === null;
    const wantsLaser = tool === 'dimension' || armedDimension !== null;
    laserButton.hidden = !wantsLaser || phase === 'listening';
    laserButton.disabled = ['unavailable', 'connecting', 'enabling'].includes(phase);
    laserButton.textContent = phase === 'ready' ? 'Attiva invio misure' :
      phase === 'connecting' ? 'Connessione Bosch…' : 'Connetti Bosch';
    if (armedDimension !== null) {
      status.textContent = phase === 'listening' ? 'Quota in attesa. Premi il tasto misura sul Bosch.' :
        phase === 'ready' ? 'Tocca Attiva invio misure, poi misura A–B col Bosch.' :
        'Collega il Bosch per misurare la quota A–B.';
    }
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
    editingDimension = null;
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
      const strokes = handleDrag ? photo.strokes.map((stroke, index) => index === handleDrag.index ?
        { ...stroke, points: handleDrag.points } : stroke) : photo.strokes;
      composite(canvas, ink, image, draft && !heldDimension ? [...strokes, draft] : strokes);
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
      if (editingDimension !== null && strokes[editingDimension]?.tool === 'dimension') {
        const ctx = canvas.getContext('2d');
        const radius = Math.max(8, canvas.width / canvas.getBoundingClientRect().width * 7);
        strokes[editingDimension].points.forEach((point, index) => {
          const x = point.x * canvas.width;
          const y = point.y * canvas.height;
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, 2 * Math.PI);
          ctx.fillStyle = '#d4f4ff';
          ctx.fill();
          ctx.lineWidth = radius / 5;
          ctx.strokeStyle = '#153147';
          ctx.stroke();
          ctx.fillStyle = '#153147';
          ctx.font = '700 ' + (radius * 1.15) + 'px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(index ? 'B' : 'A', x, y);
        });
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
    const snapshot = { ...photo };
    const task = pendingSave.then(() => persist(snapshot)).then(() => {
      if (pendingSave === task && photo?.id === snapshot.id && dialog.open && !closing && message && armedDimension === null) {
        status.textContent = message;
      }
      return true;
    }, error => {
      if (photo?.id === snapshot.id && dialog.open) status.textContent = 'Salvataggio non riuscito. ' + error.message;
      return false;
    });
    pendingSave = task;
    return task;
  }

  async function closePhoto() {
    if (!dialog.open || closing) return;
    closing = true;
    closeButton.disabled = true;
    status.textContent = 'Salvataggio delle annotazioni…';
    const saved = await pendingSave || await save('');
    if (saved) {
      dialog.close();
    } else {
      closing = false;
      closeButton.disabled = false;
    }
  }

  function armDimension(index) {
    armedDimension = index;
    status.textContent = laserState() === 'listening' ? 'Misura A–B con il Bosch.' :
      'Collega il Bosch per misurare la quota A–B.';
    updateLaser();
  }

  function setDimensionValue(index, meters) {
    photo.strokes = photo.strokes.map((stroke, i) => i === index ? { ...stroke, meters } : stroke);
    armedDimension = null;
    updateLaser();
    save('Quota salvata · ' + formatMetres(meters));
    draw();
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

  function separation(a, b) {
    const rect = canvas.getBoundingClientRect();
    return Math.hypot((a.x - b.x) * rect.width, (a.y - b.y) * rect.height);
  }

  function cancelHold() {
    clearTimeout(holdTimer);
    heldDimension = null;
  }

  canvas.addEventListener('pointerdown', event => {
    if (!image || closing || event.button > 0) return;
    if (activePointer !== undefined && event.pointerType !== 'pen') return;
    event.preventDefault();
    cancelHold();
    activePointer = event.pointerId;
    canvas.setPointerCapture(activePointer);
    const start = point(event);
    const editing = photo.strokes[editingDimension];
    const handle = editing?.points.findIndex(endpoint => separation(endpoint, start) <= 21) ?? -1;
    if (handle >= 0) {
      armedDimension = null;
      updateLaser();
      handleDrag = { index: editingDimension, handle, points: [...editing.points] };
      return;
    }
    editingDimension = null;
    const index = dimensionStart ? -1 : nearestDimension(start);
    draft = { tool, width: Number(width.value) / 650, opacity: tool === 'eraser' ? 1 : Number(opacity.value) / 100,
      color: color.value, points: [start] };
    if (index >= 0) {
      heldDimension = { index };
      const held = heldDimension;
      holdTimer = setTimeout(() => {
        if (heldDimension !== held) return;
        held.editing = true;
        editingDimension = index;
        armedDimension = null;
        updateLaser();
        status.textContent = 'Trascina A o B per modificare la quota.';
        draw();
      }, 450);
    }
    draw();
  });
  canvas.addEventListener('pointermove', event => {
    if (event.pointerId !== activePointer) return;
    if (handleDrag) {
      handleDrag.points[handleDrag.handle] = point(event);
      draw();
      return;
    }
    if (!draft || heldDimension?.editing) return;
    if (heldDimension && separation(draft.points[0], point(event)) >= 8) cancelHold();
    const events = event.getCoalescedEvents?.();
    for (const sample of events?.length ? events : [event]) draft.points.push(point(sample));
    draw();
  });
  function endStroke(event) {
    if (event.pointerId !== activePointer) return;
    const released = event.type === 'pointerup';
    if (handleDrag) {
      const edit = handleDrag;
      handleDrag = null;
      activePointer = undefined;
      if (released) {
        const original = photo.strokes[edit.index];
        edit.points[edit.handle] = point(event);
        if (separation(edit.points[edit.handle], original.points[edit.handle]) < 2) {
          armDimension(edit.index);
        } else if (separation(...edit.points) >= 8) {
          photo.strokes = photo.strokes.map((stroke, index) => index === edit.index ?
            { ...stroke, points: edit.points, meters: null } : stroke);
          redo = [];
          armDimension(edit.index);
          save('');
        }
      }
      draw();
      return;
    }
    if (!draft) return;
    const held = heldDimension;
    cancelHold();
    if (held?.editing || (held && released && separation(draft.points[0], point(event)) < 14)) {
      activePointer = undefined;
      draft = null;
      if (!held.editing) armDimension(held.index);
      draw();
      return;
    }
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
          updateLaser();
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
    if (closing || !photo.strokes.length) return;
    redo.push(photo.strokes.at(-1));
    photo.strokes = photo.strokes.slice(0, -1);
    armedDimension = null;
    editingDimension = null;
    dimensionStart = undefined;
    updateLaser();
    save();
    draw();
  });
  bindAction(get('photo-redo'), () => {
    if (closing || !redo.length) return;
    photo.strokes = [...photo.strokes, redo.pop()];
    save();
    draw();
  });
  bindAction(closeButton, closePhoto);
  dialog.addEventListener('cancel', event => { event.preventDefault(); closePhoto(); });
  bindAction(laserButton, connectLaser);
  bindAction(manualButton, () => {
    const index = armedDimension;
    if (index === null || closing) return;
    const value = photo.strokes[index].meters;
    armedDimension = null;
    updateLaser();
    openManualQuote(value, meters => setDimensionValue(index, meters), () => armDimension(index));
  });
  dialog.addEventListener('close', () => {
    cancelHold();
    releaseImage?.();
    releaseImage = null;
    image = null;
    activePointer = undefined;
    draft = null;
    dimensionStart = undefined;
    armedDimension = null;
    editingDimension = null;
    handleDrag = null;
    closing = false;
    closeButton.disabled = false;
    onClose?.();
  });
  bindAction(get('photo-save'), () => {
    share(photo.original, photo.name, 'Nel menu Apple scegli “Salva immagine” se disponibile.', status);
  });

  return {
    updateLaser,
    receiveMeasurement(meters) {
      if (!dialog.open || closing || armedDimension === null || laserState() !== 'listening' || !Number.isFinite(meters) || meters <= 0) return false;
      setDimensionValue(armedDimension, meters);
      return true;
    },
    async open(record) {
      if (dialog.open || opening || closing) return;
      opening = true;
      try {
        const loaded = await loadPhoto(record.original);
        photo = record;
        image = loaded.image;
        releaseImage = loaded.release;
        pendingSave = Promise.resolve(true);
        redo = [];
        status.textContent = '';
        choose(tool);
        showSettings(false);
        dialog.showModal();
        fit();
        palette.setCompact(false, false);
        updateLaser();
      } catch (error) {
        releaseImage?.();
        releaseImage = null;
        image = null;
        throw error;
      } finally {
        opening = false;
      }
    }
  };
}
