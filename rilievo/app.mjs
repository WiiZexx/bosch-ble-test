import {
  addObstacle, addOpening, addWall, createProject, measureObstacle, measureOpening, measureWall,
  removeEntity, roomArea, setRoomHeight, snapPoint, validateProject, wallLength
} from './geometry.mjs';
import { createBoschConnection } from './ble.mjs';
import { createPlanView, formatMetres, hitPlan, hitWall, projectSvg } from './plan-view.mjs';

const $ = id => document.getElementById(id);
const STORAGE_KEY = 'borin-rilievo-bosch-v1';
const canvas = $('plan-canvas');
const quoteDialog = $('quote-dialog');
const quoteValue = $('quote-value');
const quoteKeypad = $('quote-keypad');
const keypadToggle = $('quote-keypad-toggle');
const useTouchKeypad = window.matchMedia?.('(any-pointer: coarse)').matches ?? false;
const projectMenu = $('project-menu');
const toolButtons = [...document.querySelectorAll('[data-tool]')];
const tools = {
  select: 'Tocca un muro per quotarlo con il Bosch, o un elemento per vederne le quote.',
  pan: 'Trascina per spostare la pianta. Usa due dita per lo zoom.',
  wall: 'Traccia un muro. Avvicinati a un estremo per agganciarlo.',
  rectangle: 'Trascina da un angolo a quello opposto.',
  square: 'Trascina da un angolo per definire il lato.',
  circle: 'Trascina dal centro fino al bordo.',
  'obstacle-line': 'Traccia la linea dell’ingombro.',
  door: 'Tocca un punto di un muro già quotato per inserire una porta.',
  window: 'Tocca un punto di un muro già quotato per inserire una finestra.'
};
const obstacleKinds = { rect: 'Rettangolo', square: 'Quadrato', circle: 'Cerchio', line: 'Ingombro lineare' };
const openingKinds = { door: 'Porta', window: 'Finestra' };
const pointers = new Map();
const undoStack = [];
const redoStack = [];
let project = createProject();
let projectName = 'Nuovo rilievo';
let settings = { ortho: true, grid: true, theme: 'dark' };
let tool = 'wall';
let selection = null;
let draft = null;
let marker = null;
let gesture = null;
let quote = null;
let armed = false;
let replaceQuoteDigits = false;
let phase = 'idle';
let restoreMessage = '';

function documentFrom(data) {
  if (!data || typeof data !== 'object') throw new Error('Il file non contiene un rilievo.');
  const project = validateProject(data.project);
  const name = typeof data.name === 'string' ? data.name.trim().slice(0, 100) : '';
  return {
    project,
    name: name || 'Nuovo rilievo',
    settings: { ortho: data.settings?.ortho !== false, grid: data.settings?.grid !== false,
      theme: data.settings?.theme === 'light' ? 'light' : 'dark' }
  };
}

try {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) {
    const restored = documentFrom(JSON.parse(saved));
    project = restored.project;
    projectName = restored.name;
    settings = restored.settings;
  }
} catch {
  restoreMessage = 'Il rilievo salvato non è stato caricato. Puoi importare una copia dal menu Progetto.';
}

const view = createPlanView(canvas, () => project);

function announce(message) {
  $('app-status').textContent = message;
}

function envelope() {
  return { name: projectName, project, settings };
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(envelope()));
    return true;
  } catch {
    announce('Salvataggio locale non disponibile. Esporta una copia dal menu Progetto.');
    return false;
  }
}

function commit(operation, message) {
  const next = JSON.parse(JSON.stringify(project));
  const result = operation(next);
  undoStack.push(project);
  if (undoStack.length > 50) undoStack.shift();
  redoStack.length = 0;
  project = next;
  if (save() && message) announce(message);
  return result;
}

function refreshPlan() {
  view.render({ selection, draft, snap: marker, grid: settings.grid, light: settings.theme === 'light' });
}

function chooseTool(next) {
  tool = next;
  draft = null;
  marker = null;
  for (const button of toolButtons) button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
  $('tool-hint').textContent = tools[tool];
  refreshPlan();
}

function itemFor(target) {
  if (!target || target.kind === 'room') return null;
  const group = target.kind === 'wall' ? project.walls : target.kind === 'obstacle' ? project.obstacles : project.openings;
  return group.find(item => item.id === target.id) ?? null;
}

function dimensionsOf(target, item) {
  if (target.kind === 'wall') return [{ field: 'length', label: 'Lunghezza', value: wallLength(project, item), measured: item.measured }];
  const values = (field, label) => ({ field, label, value: item[field], measured: Boolean(item.measured?.[field]) });
  if (target.kind === 'opening') {
    const fields = [values('width', 'Larghezza'), values('height', 'Altezza'), values('offset', 'Posizione al centro')];
    if (item.kind === 'window') fields.splice(2, 0, values('sill', 'Davanzale da terra'));
    return fields;
  }
  if (item.kind === 'circle') return [values('diameter', 'Diametro')];
  if (item.kind === 'line') return [values('length', 'Lunghezza')];
  if (item.kind === 'square') return [values('width', 'Lato')];
  return [values('width', 'Larghezza'), values('depth', 'Profondità')];
}

function render() {
  const item = itemFor(selection);
  if (!item) selection = null;
  const list = $('dimension-list');
  list.replaceChildren();
  let title = 'Nessuna selezione';
  let detail = 'Tocca un elemento nella pianta per quotarlo.';
  if (item) {
    if (selection.kind === 'wall') {
      title = 'Muro';
      detail = item.measured ? 'Lunghezza quotata' : 'Lunghezza stimata dal disegno';
    } else if (selection.kind === 'opening') {
      title = openingKinds[item.kind];
      detail = 'La posizione si misura dall’inizio del muro al centro dell’apertura.';
    } else {
      title = obstacleKinds[item.kind];
      detail = 'Seleziona la dimensione da misurare.';
    }
    for (const dimension of dimensionsOf(selection, item)) {
      const target = { ...selection, ...dimension, title };
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'dimension-button';
      const field = document.createElement('span');
      field.textContent = dimension.label;
      const value = document.createElement('strong');
      value.textContent = Number.isFinite(dimension.value) ? formatMetres(dimension.value) : '—';
      button.append(field, value);
      if (dimension.measured) button.dataset.measured = 'true';
      button.addEventListener('click', () => openQuote(target));
      list.append(button);
    }
  }
  $('selection-label').textContent = title;
  $('selection-detail').textContent = detail;
  $('delete-selection').disabled = !item;
  $('room-height').textContent = project.height === null ? 'H stanza  —' : 'H stanza  ' + formatMetres(project.height);
  const area = roomArea(project);
  $('room-area').textContent = area === null ? 'Superficie —' :
    'Superficie ' + new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(area) + ' m²';
  $('undo').disabled = !undoStack.length;
  $('redo').disabled = !redoStack.length;
  $('toggle-ortho').setAttribute('aria-pressed', String(settings.ortho));
  $('toggle-grid').setAttribute('aria-pressed', String(settings.grid));
  $('theme-toggle')?.setAttribute('aria-pressed', String(settings.theme === 'dark'));
  document.documentElement.dataset.theme = settings.theme;
  refreshPlan();
}

function openQuote(target, armOnOpen = false) {
  quote = target;
  armed = armOnOpen && phase === 'listening';
  $('quote-title').textContent = target.title;
  $('quote-label').textContent = target.label + ' (m)';
  quoteValue.value = Number.isFinite(target.value)
    ? new Intl.NumberFormat('it-IT', { useGrouping: false, maximumFractionDigits: 5 }).format(target.value)
    : '';
  $('quote-status').textContent = armed ? 'Prendi una nuova misura sul Bosch. Sarà applicata a questo muro.' : '';
  setQuoteKeypad(false);
  replaceQuoteDigits = true;
  quoteDialog.showModal();
  updateArmButton();
}

function setQuoteKeypad(visible) {
  if (visible) disarmForManualEntry();
  quoteKeypad.hidden = !visible;
  keypadToggle.setAttribute('aria-expanded', String(visible));
}

function disarmForManualEntry() {
  if (armed) {
    armed = false;
    $('quote-status').textContent = '';
    updateArmButton();
  }
}

function enterQuoteKey(key) {
  disarmForManualEntry();
  let value = replaceQuoteDigits && key !== 'back' ? '' : quoteValue.value;
  replaceQuoteDigits = false;
  if (key === 'back') value = value.slice(0, -1);
  else if (key === ',') {
    if (!value.includes(',')) value = (value || '0') + ',';
  } else if (value.length < 16) {
    value = value === '0' ? key : value + key;
  }
  quoteValue.value = value;
}

function updateArmButton() {
  $('quote-arm').disabled = phase !== 'listening';
  $('quote-arm').textContent = armed ? 'Annulla attesa' : 'Usa prossima misura Bosch';
  if (quote && !armed && !['listening', 'enabling'].includes(phase) && !$('quote-status').textContent) {
    $('quote-status').textContent = 'Per usare il laser, connetti il Bosch e attiva l’invio misure.';
  }
}

function applyQuote(value, laser) {
  if (!quote || !Number.isFinite(value) || value <= 0 && !(value === 0 && quote.field === 'sill')) {
    throw new Error('Inserisci una misura valida in metri.');
  }
  const { kind, id, field, label } = quote;
  commit(next => {
    if (kind === 'room') return setRoomHeight(next, value);
    if (kind === 'wall') return measureWall(next, id, value);
    if (kind === 'obstacle') return measureObstacle(next, id, field, value);
    return measureOpening(next, id, field, value);
  }, label + ': ' + formatMetres(value) + (laser ? ' dal Bosch.' : '.'));
  if (kind !== 'room') selection = { kind, id };
  armed = false;
  quoteDialog.close();
  render();
}

function updateBluetooth(state) {
  phase = state.phase;
  $('ble-status').textContent = state.message;
  $('ble-connect').disabled = ['unavailable', 'connecting'].includes(phase);
  $('ble-connect').textContent = ['ready', 'enabling', 'listening'].includes(phase) ? 'Disconnetti' : 'Connetti Bosch';
  $('ble-sync').disabled = phase !== 'ready';
  if (armed && phase !== 'listening') {
    armed = false;
    $('quote-status').textContent = 'Attesa interrotta. Riconnetti il laser oppure applica una quota manuale.';
  }
  updateArmButton();
}

const bosch = createBoschConnection({
  onState: updateBluetooth,
  onMeasurement({ meters }) {
    $('ble-last').textContent = 'Ultima misura ' + formatMetres(meters);
    if (!armed || !quote || !quoteDialog.open) return;
    armed = false;
    try {
      applyQuote(meters, true);
    } catch (error) {
      $('quote-status').textContent = error.message;
      updateArmButton();
    }
  }
});
updateBluetooth(bosch.state);

for (const button of toolButtons) button.addEventListener('click', () => chooseTool(button.dataset.tool));
$('ble-connect').addEventListener('click', () => {
  if (['ready', 'enabling', 'listening'].includes(phase)) bosch.disconnect();
  else bosch.connect();
});
$('ble-sync').addEventListener('click', () => bosch.enableSync());
$('room-height').addEventListener('click', () => openQuote({
  kind: 'room', field: 'height', title: 'Altezza stanza', label: 'Altezza', value: project.height
}));
$('quote-arm').addEventListener('click', () => {
  if (phase !== 'listening') return;
  armed = !armed;
  $('quote-status').textContent = armed
    ? 'Prendi una nuova misura sul Bosch. Sarà applicata a questa quota.'
    : 'Attesa annullata.';
  updateArmButton();
});
$('quote-cancel').addEventListener('click', () => quoteDialog.close());
quoteDialog.addEventListener('close', () => {
  quote = null;
  armed = false;
  updateArmButton();
});
function manualQuote(event) {
  event.preventDefault();
  const input = quoteValue.value.trim().replace(',', '.');
  try {
    if (!/^\d+(?:\.\d+)?$/.test(input)) throw new Error('Inserisci una misura in metri, per esempio 2,45.');
    applyQuote(Number(input), false);
  } catch (error) {
    $('quote-status').textContent = error.message;
  }
}
$('quote-apply').addEventListener('click', manualQuote);
quoteValue.addEventListener('input', disarmForManualEntry);
quoteValue.addEventListener('keydown', event => {
  if (event.key === 'Enter') manualQuote(event);
  if (!useTouchKeypad || event.ctrlKey || event.metaKey || event.altKey) return;
  const keys = { Backspace: 'back', Delete: 'back', '.': ',' };
  const key = keys[event.key] ?? event.key;
  if (key === 'back' || key === ',' || /^\d$/.test(key)) {
    event.preventDefault();
    enterQuoteKey(key);
  }
});
if (useTouchKeypad) {
  quoteValue.readOnly = true;
  quoteValue.inputMode = 'none';
  keypadToggle.hidden = false;
  keypadToggle.addEventListener('click', () => setQuoteKeypad(quoteKeypad.hidden));
  quoteValue.addEventListener('click', () => setQuoteKeypad(true));
  quoteKeypad.addEventListener('click', event => {
    const key = event.target.closest('[data-quote-key]')?.dataset.quoteKey;
    if (key) enterQuoteKey(key);
  });
}

function midpoint(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
function separation(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
function touchPoints() {
  return [...pointers].filter(([, pointer]) => pointer.type === 'touch').slice(0, 2);
}
function pinchFrom(touches) {
  const [[first, a], [second, b]] = touches;
  return { mode: 'pinch', first, second, origin: midpoint(a.point, b.point), span: separation(a.point, b.point) };
}
function tolerance() { return Math.min(0.35, 18 / view.scale); }

function pointForStroke(screen, start = null) {
  const point = view.toWorld(screen);
  if (tool !== 'wall' && tool !== 'obstacle-line') return point;
  if (tool === 'wall') return snapPoint(project, point, tolerance(), {
    anchor: start || undefined, excludeId: start?.vertexId, orthogonal: settings.ortho
  });
  return snapPoint({ vertices: [] }, point, tolerance(), { anchor: start || undefined, orthogonal: settings.ortho });
}

canvas.addEventListener('pointerdown', event => {
  if (event.button !== 0 && event.button !== 1) return;
  if (event.pointerType === 'touch' && [...pointers.values()].some(pointer => pointer.type === 'pen')) return;
  event.preventDefault();
  const point = view.screenPoint(event);
  if (event.pointerType === 'pen') pointers.clear();
  pointers.set(event.pointerId, { type: event.pointerType, point });
  canvas.setPointerCapture(event.pointerId);
  const touches = touchPoints();
  if (touches.length === 2) {
    if (gesture?.mode === 'pinch' && pointers.has(gesture.first) && pointers.has(gesture.second)) return;
    draft = null;
    marker = null;
    gesture = pinchFrom(touches);
    refreshPlan();
    return;
  }
  if (gesture && gesture.mode === 'pinch' && event.pointerType !== 'pen') return;
  const mode = event.button === 1 || tool === 'pan' ? 'pan' :
    ['select', 'door', 'window'].includes(tool) ? 'tap' : 'draw';
  gesture = { id: event.pointerId, mode, origin: point, previous: point };
  if (mode === 'draw') {
    const start = pointForStroke(point);
    draft = { tool, start, end: start };
    marker = start.vertexId ? start : null;
    refreshPlan();
  }
});

canvas.addEventListener('pointermove', event => {
  const point = view.screenPoint(event);
  const pointer = pointers.get(event.pointerId);
  if (!pointer) {
    if (!gesture && tool === 'wall' && event.pointerType !== 'touch') {
      const target = pointForStroke(point);
      marker = target.vertexId ? target : null;
      refreshPlan();
    }
    return;
  }
  pointer.point = point;
  if (gesture?.mode === 'pinch') {
    if (event.pointerId !== gesture.first && event.pointerId !== gesture.second) return;
    const touches = touchPoints();
    if (touches.length !== 2) return;
    const next = pinchFrom(touches);
    view.pan(next.origin.x - gesture.origin.x, next.origin.y - gesture.origin.y);
    if (gesture.span > 0 && next.span > 0) view.zoom(next.span / gesture.span, next.origin);
    gesture = next;
  } else if (gesture?.id === event.pointerId) {
    if (gesture.mode === 'pan') view.pan(point.x - gesture.previous.x, point.y - gesture.previous.y);
    if (draft && gesture.mode === 'draw') {
      draft.end = pointForStroke(point, draft.start);
      marker = draft.end.vertexId ? draft.end : null;
      refreshPlan();
    }
    gesture.previous = point;
  }
});

function selectOnPlan(point) {
  selection = hitPlan(project, view.toWorld(point), tolerance());
  if (!selection) return;
  if (selection.kind === 'wall' && phase === 'listening') {
    const wall = itemFor(selection);
    openQuote({ ...selection, ...dimensionsOf(selection, wall)[0], title: 'Muro' }, true);
  } else {
    announce('Elemento selezionato. Tocca la quota nel pannello.');
  }
}

function tapOnPlan(point) {
  const world = view.toWorld(point);
  if (tool === 'select') {
    selectOnPlan(point);
    return;
  }
  const wall = hitWall(project, world, tolerance());
  if (!wall) throw new Error('Tocca un punto su un muro già quotato.');
  const opening = commit(next => addOpening(next, tool, wall.id, world), openingKinds[tool] + ' inserita. Seleziona una quota nel pannello.');
  selection = { kind: 'opening', id: opening.id };
  chooseTool('select');
}

function finishPointer(event, cancelled) {
  if (!pointers.has(event.pointerId)) return;
  pointers.delete(event.pointerId);
  if (gesture?.mode === 'pinch') {
    const touches = touchPoints();
    if (!touches.length) gesture = null;
    else if (touches.length === 2 && (event.pointerId === gesture.first || event.pointerId === gesture.second)) {
      gesture = pinchFrom(touches);
    }
    return;
  }
  if (gesture?.id !== event.pointerId) return;
  const ended = gesture;
  const stroke = draft;
  const screen = view.screenPoint(event);
  gesture = null;
  draft = null;
  marker = null;
  try {
    if (!cancelled && ended.mode === 'tap' && separation(screen, ended.origin) < 14) tapOnPlan(screen);
    if (!cancelled && ended.mode === 'draw' && separation(screen, ended.origin) < 10) {
      selectOnPlan(screen);
      if (selection) chooseTool('select');
    }
    if (!cancelled && ended.mode === 'draw' && stroke && separation(screen, ended.origin) >= 10) {
      const end = pointForStroke(screen, stroke.start);
      if (stroke.tool === 'wall') {
        const wall = commit(next => addWall(next, stroke.start, end), 'Muro tracciato. Puoi continuare dal suo estremo.');
        selection = { kind: 'wall', id: wall.id };
      } else {
        const kind = stroke.tool === 'obstacle-line' ? 'line' : stroke.tool;
        const obstacle = commit(next => addObstacle(next, kind, stroke.start, end), 'Ingombro inserito.');
        selection = { kind: 'obstacle', id: obstacle.id };
      }
    }
  } catch (error) {
    announce(error.message);
  }
  render();
}

canvas.addEventListener('pointerup', event => finishPointer(event, false));
canvas.addEventListener('pointercancel', event => finishPointer(event, true));
canvas.addEventListener('lostpointercapture', event => finishPointer(event, true));
canvas.addEventListener('pointerleave', () => { if (!gesture) { marker = null; refreshPlan(); } });
canvas.addEventListener('contextmenu', event => event.preventDefault());
canvas.addEventListener('wheel', event => {
  event.preventDefault();
  view.zoom(Math.exp(-event.deltaY * 0.0015), view.screenPoint(event));
}, { passive: false });
for (const type of ['touchmove', 'gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(type, event => { if (event.cancelable) event.preventDefault(); }, { passive: false });
}
window.addEventListener('scroll', () => { if (window.scrollX || window.scrollY) window.scrollTo(0, 0); });

function restoreHistory(from, to) {
  if (!from.length) return;
  to.push(project);
  project = from.pop();
  save();
  render();
}
$('undo').addEventListener('click', () => restoreHistory(undoStack, redoStack));
$('redo').addEventListener('click', () => restoreHistory(redoStack, undoStack));
$('fit').addEventListener('click', () => view.fit(project));
$('zoom-in').addEventListener('click', () => view.zoom(1.25));
$('zoom-out').addEventListener('click', () => view.zoom(0.8));
$('delete-selection').addEventListener('click', () => {
  if (!selection) return;
  try {
    commit(next => removeEntity(next, selection.kind, selection.id), 'Elemento eliminato. Puoi annullare la modifica.');
    selection = null;
    render();
  } catch (error) {
    announce(error.message);
  }
});

function setPreference(key, value) {
  settings[key] = value;
  save();
  render();
}
$('toggle-ortho').addEventListener('click', () => setPreference('ortho', !settings.ortho));
$('toggle-grid').addEventListener('click', () => setPreference('grid', !settings.grid));
$('theme-toggle')?.addEventListener('click', () => setPreference('theme', settings.theme === 'dark' ? 'light' : 'dark'));
$('room-name').value = projectName;
$('room-name').addEventListener('change', () => {
  projectName = $('room-name').value.trim().slice(0, 100) || 'Nuovo rilievo';
  $('room-name').value = projectName;
  save();
});

function download(contents, type, extension) {
  const blob = new Blob([contents], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const safeName = projectName.replace(/[^\p{L}\p{N} _-]/gu, '_').trim() || 'rilievo';
  link.download = safeName + extension;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
function closeProjectMenu(message) {
  projectMenu.close();
  if (message) announce(message);
}
$('project-open').addEventListener('click', () => projectMenu.showModal());
$('project-close').addEventListener('click', () => closeProjectMenu());
$('export-project').addEventListener('click', () => {
  download(JSON.stringify(envelope(), null, 2), 'application/json', '.rilievo.json');
  closeProjectMenu('Copia del rilievo esportata.');
});
$('export-svg').addEventListener('click', () => {
  try {
    download(projectSvg(project), 'image/svg+xml', '.svg');
    closeProjectMenu('Pianta SVG esportata.');
  } catch (error) {
    closeProjectMenu(error.message);
  }
});
$('import-project').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', async () => {
  const input = $('import-file');
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error('File troppo grande per un rilievo.');
    const imported = documentFrom(JSON.parse(await file.text()));
    undoStack.push(project);
    redoStack.length = 0;
    project = imported.project;
    projectName = imported.name;
    settings = imported.settings;
    $('room-name').value = projectName;
    selection = null;
    closeProjectMenu();
    if (save()) announce('Rilievo importato.');
    view.fit(project);
    render();
  } catch (error) {
    closeProjectMenu('Importazione non riuscita. ' + error.message);
  }
});
$('clear-project').addEventListener('click', () => {
  if (!project.walls.length && !project.obstacles.length && project.height === null) return closeProjectMenu();
  commit(() => {}, '');
  project = createProject();
  selection = null;
  closeProjectMenu();
  if (save()) announce('Nuovo rilievo. Puoi usare Annulla per recuperare la pianta.');
  view.fit(project);
  render();
});
$('fullscreen')?.addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen();
    else announce('Usa la modalità a schermo intero dal menu di Bluefy.');
  } catch {
    announce('Usa la modalità a schermo intero dal menu di Bluefy.');
  }
});
document.addEventListener('fullscreenchange', () => {
  $('fullscreen')?.setAttribute('aria-pressed', String(Boolean(document.fullscreenElement)));
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {
    announce('Il rilievo è disponibile online. La copia offline non è stata preparata.');
  });
}
chooseTool('wall');
render();
if (restoreMessage) announce(restoreMessage);
requestAnimationFrame(() => view.fit(project));
