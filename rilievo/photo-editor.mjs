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
const photoMeasure = { edge: '#153147', mark: '#d4f4ff' };
const activePhotoMeasure = { edge: '#6944ac', mark: '#eee7fa' };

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

function dimensionLabel(ctx, canvas, stroke, a, b, unit) {
  const text = Number.isFinite(stroke.meters) ? formatMetres(stroke.meters) : 'A–B';
  ctx.font = '600 ' + (11 * unit) + 'px system-ui, sans-serif';
  const width = ctx.measureText(text).width + 8 * unit;
  const height = 15 * unit;
  const x = Math.max(width / 2, Math.min(canvas.width - width / 2, (a.x + b.x) / 2));
  const y = Math.max(height / 2, Math.min(canvas.height - height / 2, (a.y + b.y) / 2 - 12 * unit));
  return { text, x, y, width, height };
}

function composite(canvas, ink, image, strokes, activeDimension = null, unit = Math.max(.65, Math.min(canvas.width, canvas.height) / 650)) {
  paintInk(ink, strokes);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  ctx.drawImage(ink, 0, 0);
  for (const [index, stroke] of strokes.entries()) {
    if (stroke.tool !== 'dimension' || stroke.points.length < 2) continue;
    const palette = index === activeDimension ? activePhotoMeasure : photoMeasure;
    const [a, b] = [stroke.points[0], stroke.points.at(-1)].map(point =>
      ({ x: point.x * canvas.width, y: point.y * canvas.height }));
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (!length) continue;
    const tx = (a.y - b.y) / length * 3 * unit;
    const ty = (b.x - a.x) / length * 3 * unit;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    for (const point of [a, b]) {
      ctx.moveTo(point.x - tx, point.y - ty);
      ctx.lineTo(point.x + tx, point.y + ty);
    }
    ctx.strokeStyle = palette.edge;
    ctx.globalAlpha = .78;
    ctx.lineWidth = 2.5 * unit;
    ctx.stroke();
    ctx.strokeStyle = palette.mark;
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1 * unit;
    ctx.stroke();
    const label = dimensionLabel(ctx, canvas, stroke, a, b, unit);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = palette.edge;
    ctx.globalAlpha = .82;
    const box = [label.x - label.width / 2, label.y - label.height / 2, label.width, label.height];
    if (ctx.roundRect) {
      ctx.beginPath();
      ctx.roundRect(...box, 4 * unit);
      ctx.fill();
    } else ctx.fillRect(...box);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#fff';
    ctx.fillText(label.text, label.x, label.y);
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
  const placement = { side: palette.dataset.style === 'studio' ? 'bottom' : 'right', along: 0.5, corner: null };
  const brushes = [...palette.querySelectorAll('[data-brush]')];
  let drag;
  let animation;
  let suppressClick;

  const clamp = (value, limit) => Math.max(0, Math.min(Math.max(0, limit), value));
  const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const compact = () => palette.dataset.compact === 'true';
  const translate = (x, y) => `translate3d(${x}px, ${y}px, 0)`;
  const bounded = (value, limit) => Math.max(-limit, Math.min(limit, value));

  function cancelAnimation() {
    animation?.cancel();
    animation = null;
  }

  function spring(frameAt, duration, finish = () => {}) {
    if (!palette.animate || reducedMotion()) {
      finish();
      return;
    }
    const frames = Array.from({ length: 49 }, (_, index) => {
      const t = index / 48;
      const elapsed = t * duration / 1000;
      const travel = index === 48 ? 1 :
        1 - Math.exp(-13 * elapsed) * (Math.cos(15 * elapsed) + 13 / 15 * Math.sin(15 * elapsed));
      return { ...frameAt(t, travel), offset: t };
    });
    const current = palette.animate(frames, { duration, fill: 'both' });
    animation = current;
    current.finished.then(() => {
      if (animation !== current) return;
      cancelAnimation();
      finish();
    }, () => {});
  }

  function place() {
    palette.dataset.side = placement.side;
    const width = palette.offsetWidth;
    const height = palette.offsetHeight;
    const travelX = stage.clientWidth - width - 2 * margin;
    const travelY = stage.clientHeight - height - 2 * margin;
    const x = placement.side === 'bottom'
      ? clamp(placement.along * stage.clientWidth - width / 2 - margin, travelX)
      : placement.side === 'right' ? clamp(travelX, travelX) : 0;
    const y = placement.side === 'bottom' || placement.corner === 'bottom' ? clamp(travelY, travelY) : placement.corner === 'top' ? 0
      : clamp(placement.along * stage.clientHeight - height / 2 - margin, travelY);
    palette.style.left = (margin + x) + 'px';
    palette.style.top = (margin + y) + 'px';
    palette.style.right = 'auto';
  }

  function showCompact(value, expandable = false) {
    const restoreFocus = document.activeElement === grip;
    palette.dataset.compact = String(value);
    for (const button of brushes) {
      if (expandable && button.getAttribute('aria-pressed') === 'true') {
        button.setAttribute('aria-label', 'Espandi palette · ' + button.textContent.trim());
        if (restoreFocus) button.focus({ preventScroll: true });
      } else {
        button.removeAttribute('aria-label');
      }
    }
  }

  function expand(before, animate, origin = before, velocity = { x: 0, y: 0 }) {
    showCompact(false);
    place();
    if (!before || !animate) return;
    const after = palette.getBoundingClientRect();
    const cut = [
      clamp(before.top - after.top, after.height),
      clamp(after.left + after.width - before.left - before.width, after.width),
      clamp(after.top + after.height - before.top - before.height, after.height),
      clamp(before.left - after.left, after.width)
    ];
    const dx = origin.left - before.left;
    const dy = origin.top - before.top;
    const revealDelay = Math.min(.25, Math.hypot(dx, dy) / 650);
    spring((t, travel) => {
      const reveal = clamp((travel - revealDelay) / (1 - revealDelay), 1);
      const carry = t === 1 ? 0 : t * .46 * Math.exp(-10 * t);
      return {
        transform: translate(bounded(dx * (1 - travel) + velocity.x * carry, Math.abs(dx) + 7),
          bounded(dy * (1 - travel) + velocity.y * carry, Math.abs(dy) + 7)),
        clipPath: `inset(${cut.map(amount => amount * (1 - reveal) + 'px').join(' ')} round ${18 + 7 * reveal}px)`
      };
    }, 460);
  }

  function reopen(animate = true) {
    const before = compact() ? palette.getBoundingClientRect() : null;
    cancelAnimation();
    expand(before, animate);
  }

  function setDock(side, along) {
    placement.side = side;
    placement.along = along;
    placement.corner = null;
  }

  function foldStudio() {
    if (compact() || palette.dataset.style !== 'studio') return;
    cancelAnimation();
    const box = palette.getBoundingClientRect();
    const bounds = stage.getBoundingClientRect();
    const size = 56;
    const left = placement.side === 'left';
    const x = left ? 7 : Math.max(0, box.width - size - 7);
    const y = Math.max(0, (box.height - size) / 2);
    const destinationX = left ? bounds.left + margin : bounds.right - margin - size;
    const destinationY = bounds.bottom - margin - size;
    const close = () => {
      placement.side = left ? 'left' : 'right';
      placement.corner = 'bottom';
      showCompact(true, true);
      place();
    };
    spring((_, travel) => {
      const progress = Math.min(1, travel);
      const cut = [y, Math.max(0, box.width - size - x), y, x].map(value => value * progress);
      return {
        clipPath: `inset(${cut.map(value => value + 'px').join(' ')} round 42px)`,
        transform: translate((destinationX - box.left - x) * progress, (destinationY - box.top - y) * progress)
      };
    }, 350, close);
  }

  function settle(before, velocity) {
    place();
    const after = palette.getBoundingClientRect();
    if (!placement.corner) {
      expand(after, true, before, velocity);
      return;
    }
    const dx = before.left - after.left;
    const dy = before.top - after.top;
    const bounce = (offset, t) => t <= 1 ? offset * (1 - t) : -Math.sign(offset) * Math.min(5, Math.abs(offset) * (t - 1));
    showCompact(true, true);
    if (Math.hypot(dx, dy) >= 2) {
      spring((_, travel) => ({ transform: translate(bounce(dx, travel), bounce(dy, travel)) }), 460);
    }
  }

  function dragPosition(event, current) {
    const { bounds, pointer, size } = current;
    return {
      x: clamp(event.clientX - bounds.left - pointer.x - margin, bounds.width - size.width - 2 * margin),
      y: clamp(event.clientY - bounds.top - pointer.y - margin, bounds.height - size.height - 2 * margin)
    };
  }

  function paintFlight(current, point) {
    const { x, y } = current.clipOrigin;
    palette.style.transform = translate(point.x - x, point.y - y);
  }

  function compactFlight(event, current) {
    const before = palette.getBoundingClientRect();
    cancelAnimation();
    palette.dataset.dragging = 'true';
    showCompact(true);
    palette.style.left = margin + 'px';
    palette.style.top = margin + 'px';
    palette.style.right = 'auto';
    current.size = { width: palette.offsetWidth, height: palette.offsetHeight };
    const { width, height } = current.size;
    const grab = { x: current.start.x - before.left, y: current.start.y - before.top };
    current.pointer = current.control === grip
      ? { x: width / 2, y: height / 2 }
      : { x: clamp(grab.x, width), y: clamp(grab.y, height) };
    current.clipOrigin = { x: 0, y: 0 };
    current.flying = true;
    current.next = dragPosition(event, current);
    if (current.control === grip && palette.animate && !reducedMotion()) {
      showCompact(false);
      const x = clamp(grab.x - width / 2, before.width - width);
      const y = clamp(grab.y - height / 2, before.height - height);
      current.clipOrigin = { x, y };
      const insets = [y, before.width - x - width, before.height - y - height, x];
      const closing = palette.animate([
        { clipPath: 'inset(0px round 28px)' },
        { clipPath: `inset(${insets.map(inset => Math.max(0, inset) + 'px').join(' ')} round 18px)` }
      ], { duration: 230, easing: 'cubic-bezier(.26,.65,.25,1)', fill: 'both' });
      current.closing = closing;
      closing.finished.then(() => {
        showCompact(true);
        current.clipOrigin = { x: 0, y: 0 };
        current.closing = null;
        paintFlight(current, current.next);
        closing.cancel();
        current.drop?.();
      }, () => {});
    }
    paintFlight(current, current.next);
  }

  function pointerDown(event) {
    const control = event.currentTarget;
    if (drag || event.button > 0 || (control !== grip && !compact())) return;
    if (control === grip) event.preventDefault();
    suppressClick = null;
    drag = {
      id: event.pointerId,
      control,
      start: { x: event.clientX, y: event.clientY },
      bounds: stage.getBoundingClientRect(),
      velocity: { x: 0, y: 0 }
    };
    control.setPointerCapture(event.pointerId);
  }

  function pointerMove(event) {
    if (drag?.id !== event.pointerId) return;
    const current = drag;
    if (!current.flying) {
      if (Math.hypot(event.clientX - current.start.x, event.clientY - current.start.y) < 8) return;
      compactFlight(event, current);
    }
    const next = dragPosition(event, current);
    const dt = event.timeStamp - current.lastMove;
    if (current.next && dt > 0) {
      const weight = 1 - Math.exp(-dt / 34);
      for (const axis of ['x', 'y']) {
        const speed = bounded((next[axis] - current.next[axis]) * 1000 / dt, 950);
        current.velocity[axis] += (speed - current.velocity[axis]) * weight;
      }
    }
    current.next = next;
    current.lastMove = event.timeStamp;
    if (current.frame) return;
    current.frame = requestAnimationFrame(() => {
      if (drag !== current) return;
      current.frame = null;
      paintFlight(current, current.next);
    });
  }

  function pointerEnd(event) {
    const type = event.type;
    if (drag?.id !== event.pointerId) return;
    const current = drag;
    if (!current.flying && type === 'pointerup' &&
        Math.hypot(event.clientX - current.start.x, event.clientY - current.start.y) >= 8) {
      compactFlight(event, current);
    }
    if (!current.flying) {
      drag = null;
      if (type === 'pointerup' && current.control === grip) foldStudio();
      return;
    }
    if (current.drop) return;
    if (current.control !== grip && type === 'pointerup') {
      suppressClick = current.control;
      event.stopImmediatePropagation();
    }
    if (type === 'pointerup') {
      const rect = stage.getBoundingClientRect();
      const x = clamp(event.clientX - rect.left, rect.width);
      const y = clamp(event.clientY - rect.top, rect.height);
      current.bounds = rect;
      current.next = dragPosition(event, current);
      paintFlight(current, current.next);
      const left = x < rect.width / 2;
      const top = y < rect.height / 2;
      if (Math.min(x, rect.width - x) <= Math.min(120, rect.width / 4) &&
          Math.min(y, rect.height - y) <= Math.min(84, rect.height / 4)) {
        placement.side = left ? 'left' : 'right';
        placement.corner = top ? 'top' : 'bottom';
      } else {
        const bottom = rect.height - y;
        if (bottom < Math.min(x, rect.width - x)) setDock('bottom', x / rect.width);
        else setDock(left ? 'left' : 'right', y / rect.height);
      }
    }
    const recent = type === 'pointerup' && event.timeStamp - current.lastMove < 80;
    current.drop = () => {
      drag = null;
      const before = palette.getBoundingClientRect();
      palette.style.transform = '';
      delete palette.dataset.dragging;
      settle(before, recent ? current.velocity : undefined);
    };
    if (!current.closing) current.drop();
  }

  for (const control of [grip, ...brushes]) {
    control.addEventListener('pointerdown', pointerDown, true);
    control.addEventListener('pointermove', pointerMove, true);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      control.addEventListener(type, pointerEnd, true);
    }
    control.addEventListener('click', event => {
      if (suppressClick !== control || (!event.detail && !event.pointerType)) return;
      suppressClick = null;
      event.stopImmediatePropagation();
    }, true);
  }

  grip.addEventListener('keydown', event => {
    if (palette.dataset.style === 'studio' && ['Enter', ' '].includes(event.key)) {
      event.preventDefault();
      foldStudio();
      return;
    }
    const sides = { ArrowLeft: 'left', ArrowRight: 'right', ArrowDown: 'bottom' };
    if (!sides[event.key] && event.key !== 'ArrowUp') return;
    event.preventDefault();
    cancelAnimation();
    if (sides[event.key]) setDock(sides[event.key], 0.5);
    else if (placement.side === 'bottom') setDock('right', 0.5);
    else placement.along = clamp(placement.along - 24 / stage.clientHeight, 1);
    place();
  });
  const observer = new ResizeObserver(() => { if (!drag) place(); });
  observer.observe(stage);
  observer.observe(palette);
  return {
    place, reopen, isCompact: compact,
    dockStudio() {
      cancelAnimation();
      setDock('bottom', 0.5);
      reopen(false);
    }
  };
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
  const colorControl = get('photo-color-control');
  const adjustToggle = get('photo-adjust-toggle');
  const brushSettings = get('photo-brush-settings');
  const strokeSample = get('photo-stroke-sample');
  const status = get('photo-status');
  const laserButton = get('photo-laser');
  const manualButton = get('photo-manual-quote');
  const closeButton = get('photo-close');
  const styleToggle = get('photo-style');
  const studioColors = get('photo-studio-colors');
  const palettePanel = get('photo-palette');
  const styleKey = 'borin-photo-palette-style';
  let studio = false;
  try { studio = localStorage.getItem(styleKey) === 'studio'; } catch { /* The switch still works for this session. */ }
  function applyPaletteStyle() {
    palettePanel.dataset.style = studio ? 'studio' : 'borin';
    styleToggle.setAttribute('aria-pressed', String(studio));
    studioColors.setAttribute('aria-expanded', 'false');
    delete palettePanel.dataset.colors;
  }
  applyPaletteStyle();
  bindAction(styleToggle, () => {
    studio = !studio;
    applyPaletteStyle();
    if (studio) palette.dockStudio();
    try { localStorage.setItem(styleKey, studio ? 'studio' : 'borin'); } catch { /* Keep the current choice in memory. */ }
  });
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
  const colorChosen = new Set();
  const palette = bindPhotoPalette(get, stage);
  bindAction(studioColors, () => {
    const open = studioColors.getAttribute('aria-expanded') !== 'true';
    studioColors.setAttribute('aria-expanded', String(open));
    palettePanel.dataset.colors = String(open);
  });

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
    studioColors.style.setProperty('--studio-ink', color.value);
    strokeSample.style.setProperty('--sample-height', Math.max(2, Math.min(12, Number(width.value) * brush.width / 2)) + 'px');
    strokeSample.style.opacity = String(tool === 'eraser' ? 1 : brush.opacity * Number(opacity.value) / 100);
  }

  function updateSwatches() {
    colorControl.dataset.chosen = String(colorChosen.has(tool));
    colorControl.style.setProperty('--chosen-ink', color.value);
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
      const active = draft?.tool === 'dimension' && !heldDimension ? strokes.length : editingDimension ?? armedDimension;
      const density = canvas.width / Math.max(1, canvas.getBoundingClientRect().width);
      composite(canvas, ink, image, draft && !heldDimension ? [...strokes, draft] : strokes, active, density);
      if (dimensionStart) {
        const ctx = canvas.getContext('2d');
        const x = dimensionStart.x * canvas.width;
        const y = dimensionStart.y * canvas.height;
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, 2 * Math.PI);
        ctx.fillStyle = activePhotoMeasure.mark;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = activePhotoMeasure.edge;
        ctx.stroke();
      }
      const handled = editingDimension ?? armedDimension;
      if (strokes[handled]?.tool === 'dimension' && !draft) {
        const ctx = canvas.getContext('2d');
        const radius = 5.5 * density;
        strokes[handled].points.forEach((point, index) => {
          const x = point.x * canvas.width;
          const y = point.y * canvas.height;
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, 2 * Math.PI);
          ctx.fillStyle = activePhotoMeasure.mark;
          ctx.fill();
          ctx.lineWidth = 1.5 * density;
          ctx.strokeStyle = activePhotoMeasure.edge;
          ctx.stroke();
          ctx.fillStyle = activePhotoMeasure.edge;
          ctx.font = '700 ' + (8 * density) + 'px system-ui, sans-serif';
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
    const density = canvas.width / Math.max(1, w);
    return photo.strokes.findLastIndex(stroke => {
      if (stroke.tool !== 'dimension') return false;
      const [a, b] = stroke.points;
      const dx = (b.x - a.x) * w;
      const dy = (b.y - a.y) * h;
      const x = (point.x - a.x) * w;
      const y = (point.y - a.y) * h;
      const lengthSquared = dx * dx + dy * dy;
      if (!lengthSquared) return false;
      const t = Math.max(0, Math.min(1, (x * dx + y * dy) / lengthSquared));
      if (Math.hypot(x - dx * t, y - dy * t) < 14) return true;
      const scale = p => ({ x: p.x * canvas.width, y: p.y * canvas.height });
      const ctx = canvas.getContext('2d');
      ctx.save();
      const label = dimensionLabel(ctx, canvas, stroke, scale(a), scale(b), density);
      ctx.restore();
      return Math.abs(point.x * canvas.width - label.x) <= label.width / 2 + 5 * density &&
        Math.abs(point.y * canvas.height - label.y) <= label.height / 2 + 5 * density;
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
    const selected = editingDimension ?? armedDimension;
    const editing = photo.strokes[selected];
    const handle = editing?.points.reduce((best, endpoint, index) =>
      separation(endpoint, start) < best.distance ? { index, distance: separation(endpoint, start) } : best,
    { index: -1, distance: 23 }).index ?? -1;
    if (handle >= 0) {
      editingDimension = selected;
      handleDrag = { index: selected, handle, start, endpoint: editing.points[handle], points: [...editing.points] };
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
  function dragEndpoint(edit, event) {
    const position = point(event);
    if (separation(edit.start, position) < 2) {
      edit.points[edit.handle] = edit.endpoint;
      return;
    }
    if (armedDimension !== null) {
      armedDimension = null;
      updateLaser();
    }
    const clamp = value => Math.max(0, Math.min(1, value));
    edit.points[edit.handle] = {
      x: clamp(edit.endpoint.x + position.x - edit.start.x),
      y: clamp(edit.endpoint.y + position.y - edit.start.y)
    };
  }
  canvas.addEventListener('pointermove', event => {
    if (event.pointerId !== activePointer) return;
    if (handleDrag) {
      dragEndpoint(handleDrag, event);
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
        dragEndpoint(edit, event);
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
            const stroke = { tool: 'dimension', points: [a, last], meters: null, color: photoMeasure.mark, width: 0.01, opacity: 1 };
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
      palette.reopen();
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
    colorChosen.add(tool);
    updateSwatches();
    refreshStrokeSample();
  });
  color.addEventListener('input', () => {
    colorChosen.add(tool);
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
        palette.reopen(false);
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
