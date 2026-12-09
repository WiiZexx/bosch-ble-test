import {
  addObstacle, addOpening, addWall, assertMovePreservesMeasurements, createProject, getWallPoints, measureObstacle, measureOpening, measureWall,
  copyableInside, moveCorner, moveObstacle, moveObstacleHandle, moveOpening, moveWall, obstacleHandles, openingSegments, pasteElements, setDoorSwing,
  measureObstacleClearance, obstacleWallClearances,
  removeEntity, roomArea, setRoomHeight, snapPoint, snapStrokeToObstacle, trackDraftPoint, validateProject, wallLength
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
const doorDialog = $('door-dialog');
const doorOptions = [...doorDialog.querySelectorAll('[data-hinge]')];
const toolButtons = [...document.querySelectorAll('[data-tool]')];
const tools = {
  select: 'Tocca una quota per modificarla. Seleziona un elemento e trascina il cerchietto per spostarlo.',
  'box-select': 'Racchiudi in un riquadro le forme e i muri da copiare.',
  move: 'Trascina un elemento o toccalo per scegliere la nuova posizione.',
  'copy-pick': 'Tocca una forma o una linea di muro da copiare.',
  paste: 'Tocca il punto in cui incollare.',
  wall: 'Traccia con Apple Pencil. Con il dito puoi selezionare e spostare la vista.',
  rectangle: 'Trascina da un angolo a quello opposto.',
  square: 'Trascina da un angolo per definire il lato.',
  circle: 'Trascina dal centro fino al bordo.',
  'obstacle-line': 'Traccia la linea dell’ingombro con Apple Pencil.',
  door: 'Tocca un muro per inserire una porta. Puoi quotarla in seguito.',
  window: 'Tocca un muro quotato per inserire una finestra.'
};
const obstacleKinds = { rect: 'Rettangolo', square: 'Quadrato', circle: 'Cerchio', line: 'Ingombro lineare' };
const openingKinds = { door: 'Porta', window: 'Finestra' };
const pointers = new Map();
const undoStack = [];
const redoStack = [];
let project = createProject();
let collections;
let projectName = 'Nuovo rilievo';
let settings = { ortho: true, grid: true, dimensions: true, theme: 'dark' };
let tool = 'wall';
let selection = null;
let vertexMode = false;
let groupSelection = new Set();
let clipboard = [];
let moveTarget = null;
let draft = null;
let marker = null;
let gesture = null;
let editPreview = null;
let quote = null;
let armed = false;
let replaceQuoteDigits = false;
let phase = 'idle';
let connectionWasAttempted = false;
let restoreMessage = '';

function documentFrom(data) {
  if (!data || typeof data !== 'object') throw new Error('Il file non contiene un rilievo.');
  const project = validateProject(data.project);
  const name = typeof data.name === 'string' ? data.name.trim().slice(0, 100) : '';
  return {
    project,
    name: name || 'Nuovo rilievo',
    settings: { ortho: data.settings?.ortho !== false, grid: data.settings?.grid !== false, dimensions: data.settings?.dimensions !== false,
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

const view = createPlanView(canvas, () => editPreview || project);

function announce(message) {
  $('app-status').textContent = message;
}

function envelope() {
  return { name: projectName, project, settings };
}

function save() {
  if (collections?.savePlan(JSON.parse(JSON.stringify(envelope())))) return true;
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
  $('copy-shapes').disabled = project.obstacles.length === 0 && project.walls.length === 0;
  $('copy-shapes').setAttribute('aria-pressed', String(tool === 'copy-pick'));
  $('paste-shapes').disabled = clipboard.length === 0;
  $('paste-shapes').setAttribute('aria-pressed', String(tool === 'paste'));
  view.render({ selection, draft, snap: marker, edit: gesture?.mode === 'edit' ? gesture.feedback : null,
    groupSelection, selectionBox: gesture?.mode === 'box-select' ? [gesture.origin, gesture.previous] : null,
    handles: vertexMode ? selectionHandles(editPreview || project) : null,
    moveGrip: visibleMoveGrip(editPreview || project),
    corners: tool === 'select' && !vertexMode, grid: settings.grid, dimensions: settings.dimensions, light: settings.theme === 'light' });
}

function chooseTool(next) {
  vertexMode = false;
  groupSelection = new Set();
  if (next === 'box-select') selection = null;
  tool = next;
  moveTarget = next === 'move' ? elementMoveTarget(selection) : null;
  draft = null;
  marker = null;
  for (const button of toolButtons) button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
  $('tool-hint').textContent = moveTarget ? 'Tocca la nuova posizione.' : tools[tool];
  refreshPlan();
}

function itemFor(target, model = project) {
  if (!target || target.kind === 'room') return null;
  const group = target.kind === 'wall' ? model.walls : target.kind === 'obstacle' ? model.obstacles : model.openings;
  return group.find(item => item.id === target.id) ?? null;
}

function dimensionsOf(target, item) {
  if (target.kind === 'wall') return [{ field: 'length', label: 'Lunghezza', value: wallLength(project, item), measured: item.measured }];
  const values = (field, label) => ({ field, label, value: item[field], measured: Boolean(item.measured?.[field]) });
  if (target.kind === 'opening') {
    const segments = openingSegments(project, item.id);
    const fields = [
      values('width', 'Larghezza'), values('height', item.kind === 'door' ? 'Altezza porta' : 'Altezza'),
      { field: 'before', label: 'Spalletta iniziale', value: segments.before, measured: Boolean(item.measured?.before) },
      { field: 'after', label: 'Spalletta finale', value: segments.after, measured: Boolean(item.measured?.after) },
      { field: 'wall', label: 'Muro totale', value: segments.wall, measured: project.walls.find(wall => wall.id === item.wallId)?.measured },
      values('offset', 'Posizione al centro')
    ];
    if (item.kind === 'window') fields.push(values('sill', 'Davanzale da terra'));
    return fields;
  }
  const fields = item.kind === 'circle' ? [values('diameter', 'Diametro')] :
    item.kind === 'line' ? [values('length', 'Lunghezza')] :
      item.kind === 'square' ? [values('width', 'Lato')] : [values('width', 'Larghezza'), values('depth', 'Profondità')];
  for (const gap of obstacleWallClearances(project, item)) {
    fields.push({ field: 'gap:' + gap.wallId, label: 'Distanza · ' + gap.direction,
      value: Math.max(0, gap.gap), measured: gap.measured });
  }
  return fields;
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
      detail = 'Trascina per spostare. Quotare una spalletta aggiorna la quota dell’altra.';
    } else {
      title = obstacleKinds[item.kind];
      detail = 'Trascina per spostare. Tocca una quota per dimensionarlo o posizionarlo.';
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
      bindAction(button, () => openQuote(target, target.kind === 'opening' || target.field.startsWith('gap:')));
      list.append(button);
    }
  }
  $('selection-label').textContent = title;
  $('selection-detail').textContent = detail;
  $('door-swing').hidden = !(selection?.kind === 'opening' && item?.kind === 'door');
  $('delete-selection').disabled = !item;
  $('room-height').textContent = project.height === null ? 'H stanza  —' : 'H stanza  ' + formatMetres(project.height);
  const area = roomArea(project);
  $('room-area').textContent = area === null ? 'Superficie —' :
    'Superficie ' + new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(area) + ' m²';
  $('undo').disabled = !undoStack.length;
  $('redo').disabled = !redoStack.length;
  $('toggle-ortho').setAttribute('aria-pressed', String(settings.ortho));
  $('toggle-grid').setAttribute('aria-pressed', String(settings.grid));
  $('toggle-dimensions').setAttribute('aria-pressed', String(settings.dimensions));
  const darkTheme = settings.theme === 'dark';
  const themeToggle = $('theme-toggle');
  themeToggle.setAttribute('aria-pressed', String(darkTheme));
  themeToggle.textContent = darkTheme ? 'Scuro' : 'Chiaro';
  themeToggle.title = darkTheme ? 'Passa al tema chiaro' : 'Passa al tema scuro';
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
  $('quote-status').textContent = armed ? 'Prendi una nuova misura sul Bosch. Sarà applicata a questa quota.' : '';
  setQuoteKeypad(useTouchKeypad && target.kind === 'photo');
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
  $('quote-arm').hidden = quote?.kind === 'photo';
  if ($('quote-arm').hidden) return;
  $('quote-arm').disabled = phase !== 'listening';
  $('quote-arm').textContent = armed ? 'Annulla attesa' : 'Usa prossima misura Bosch';
  if (quote && !armed && !['listening', 'enabling'].includes(phase) && !$('quote-status').textContent) {
    $('quote-status').textContent = 'Per usare il laser, connetti il Bosch e attiva l’invio misure.';
  }
}

function applyQuote(value, laser) {
  const allowsZero = quote && (['sill', 'before', 'after', 'offset'].includes(quote.field) || quote.field.startsWith('gap:'));
  if (!quote || !Number.isFinite(value) || value < 0 || (value === 0 && !allowsZero)) {
    throw new Error('Inserisci una misura valida in metri.');
  }
  if (quote.kind === 'photo') {
    quote.apply(value);
    quote.cancel = null;
    quoteDialog.close();
    return;
  }
  const { kind, id, field, label } = quote;
  commit(next => {
    if (kind === 'room') return setRoomHeight(next, value);
    if (kind === 'wall') return measureWall(next, id, value);
    if (kind === 'obstacle') {
      return field.startsWith('gap:') ? measureObstacleClearance(next, id, field.slice(4), value) : measureObstacle(next, id, field, value);
    }
    return measureOpening(next, id, field, value);
  }, label + ': ' + formatMetres(value) + (laser ? ' dal Bosch.' : '.'));
  if (kind !== 'room') selection = { kind, id };
  armed = false;
  quoteDialog.close();
  render();
}

function updateBluetooth(state) {
  phase = state.phase;
  if (phase !== 'idle' && phase !== 'unavailable') connectionWasAttempted = true;
  $('ble-status').textContent = state.message;
  $('ble-indicator').dataset.phase = phase;
  $('ble-toggle').setAttribute('aria-label', 'Bosch · ' + state.message);
  $('ble-connect').disabled = ['unavailable', 'connecting'].includes(phase);
  $('ble-connect').textContent = phase === 'reconnecting' ? 'Pausa ricerca' :
    ['ready', 'enabling', 'listening'].includes(phase) ? 'Disconnetti' : 'Connetti Bosch';
  $('ble-sync').hidden = phase !== 'ready';
  $('ble-sync').disabled = phase !== 'ready';
  $('ble-reselect').hidden = phase === 'unavailable' || !connectionWasAttempted;
  collections?.updateLaser();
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
    if (collections?.receiveMeasurement(meters)) return;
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
bosch.start();

function bindAction(button, action) {
  let releaseTime = -Infinity;
  let pressed;
  button.addEventListener('pointerdown', event => {
    pressed = { id: event.pointerId, x: event.clientX, y: event.clientY };
    if (event.pointerType === 'mouse') releaseTime = -Infinity;
  });
  button.addEventListener('click', event => {
    if ((event.detail > 0 || ['pen', 'touch'].includes(event.pointerType)) && Date.now() - releaseTime < 750) {
      releaseTime = -Infinity;
      event.preventDefault();
      return;
    }
    if (!button.disabled) action(event);
  });
  button.addEventListener('pointerup', event => {
    if (button.disabled || !['pen', 'touch'].includes(event.pointerType) || event.button > 0 || event.isPrimary === false) return;
    const start = pressed;
    pressed = null;
    if (start && start.id === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 13) {
      releaseTime = Date.now();
      return;
    }
    const { left, right, top, bottom } = button.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) return;
    event.preventDefault();
    releaseTime = Date.now();
    action(event);
  });
}
for (const button of toolButtons) bindAction(button, () => chooseTool(button.dataset.tool));
function copyElements(ids) {
  const walls = project.walls.filter(item => ids.has(item.id))
    .map(item => ({ ...item, points: getWallPoints(project, item) }));
  clipboard = [...walls, ...project.obstacles.filter(item => ids.has(item.id))];
  announce(clipboard.length === 1 ? 'Elemento copiato. Tocca Incolla.' : clipboard.length + ' elementi copiati. Tocca Incolla.');
  refreshPlan();
}
bindAction($('copy-shapes'), () => {
  const ids = groupSelection.size ? groupSelection : new Set([selection?.id]);
  if ([...project.walls, ...project.obstacles].some(item => ids.has(item.id))) copyElements(ids);
  else chooseTool('copy-pick');
});
bindAction($('paste-shapes'), () => chooseTool('paste'));
bindAction($('ble-connect'), () => {
  if (['ready', 'enabling', 'listening', 'reconnecting'].includes(phase)) bosch.disconnect();
  else bosch.connect();
});
bindAction($('ble-sync'), () => bosch.enableSync());
bindAction($('ble-reselect'), () => bosch.reselect());
const boschMenu = $('ble-menu');
document.addEventListener('pointerdown', event => {
  if (boschMenu.open && !boschMenu.contains(event.target)) boschMenu.open = false;
});
boschMenu.addEventListener('keydown', event => {
  if (event.key === 'Escape' && boschMenu.open) {
    boschMenu.open = false;
    $('ble-toggle').focus();
  }
});
bindAction($('door-swing'), () => {
  const door = itemFor(selection);
  if (selection?.kind !== 'opening' || door?.kind !== 'door') return;
  for (const option of doorOptions) {
    const active = option.dataset.hinge === (door.hinge ?? 'start') && Number(option.dataset.swing) === (door.swing ?? 1);
    option.setAttribute('aria-pressed', String(active));
  }
  doorDialog.showModal();
});
bindAction($('door-close'), () => doorDialog.close());
for (const option of doorOptions) {
  bindAction(option, () => {
    if (selection?.kind !== 'opening') return;
    commit(next => setDoorSwing(next, selection.id, option.dataset.hinge, Number(option.dataset.swing)), 'Verso di apertura aggiornato.');
    doorDialog.close();
    render();
  });
}
bindAction($('room-height'), () => openQuote({
  kind: 'room', field: 'height', title: 'Altezza stanza', label: 'Altezza', value: project.height
}));
bindAction($('quote-arm'), () => {
  if (phase !== 'listening') return;
  armed = !armed;
  $('quote-status').textContent = armed
    ? 'Prendi una nuova misura sul Bosch. Sarà applicata a questa quota.'
    : 'Attesa annullata.';
  updateArmButton();
});
bindAction($('quote-cancel'), () => quoteDialog.close());
quoteDialog.addEventListener('close', () => {
  const cancel = quote?.cancel;
  quote = null;
  armed = false;
  updateArmButton();
  cancel?.();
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
bindAction($('quote-apply'), manualQuote);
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
  bindAction(keypadToggle, () => setQuoteKeypad(quoteKeypad.hidden));
  bindAction(quoteValue, () => setQuoteKeypad(true));
  for (const key of quoteKeypad.querySelectorAll('[data-quote-key]')) {
    bindAction(key, () => enterQuoteKey(key.dataset.quoteKey));
  }
}

// Keep native text editing while providing focus if WebKit drops the Pencil click.
for (const input of [$('room-name'), quoteValue]) {
  if (input.readOnly) continue;
  input.addEventListener('pointerup', event => {
    if (event.pointerType === 'pen' && event.button <= 0 && document.activeElement !== input) {
      input.focus({ preventScroll: true });
    }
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

function selectionHandles(model) {
  const item = itemFor(selection, model);
  if (!item) return [];
  if (selection.kind === 'wall') {
    const { a, b } = getWallPoints(model, item);
    return [a, b].map(point => ({ ...point, kind: 'corner' }));
  }
  if (selection.kind !== 'obstacle') return [];
  return obstacleHandles(item).map((point, index) => ({ ...point, kind: 'obstacle-handle', id: item.id, index }));
}

function editTarget(screen) {
  const position = view.toWorld(screen);
  if (vertexMode) {
    const handle = selectionHandles(project).find(point => separation(screen, view.toScreen(point)) <= 19);
    return handle ? { ...handle, offset: { x: handle.x - position.x, y: handle.y - position.y } } : null;
  }
  if (view.dimensionAt(screen)) return null;
  const corner = project.vertices.find(vertex => separation(screen, view.toScreen(vertex)) <= 12);
  if (corner) return { kind: 'corner', id: corner.id, offset: { x: corner.x - position.x, y: corner.y - position.y } };
  return elementMoveTarget(hitPlan(project, position, tolerance()), position);
}

function moveAnchor(picked, model) {
  const item = itemFor(picked, model);
  if (!item) return null;
  if (picked.kind === 'obstacle') {
    return item.kind === 'line' ? midpoint(...obstacleHandles(item)) : { x: item.x, y: item.y };
  }
  const wallId = picked.kind === 'wall' ? item.id : item.wallId;
  const { a, b } = getWallPoints(model, wallId);
  if (picked.kind === 'wall') return midpoint(a, b);
  const ratio = item.offset / wallLength(model, wallId);
  return { x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio };
}

function visibleMoveGrip(model) {
  return !vertexMode && ['select', 'move'].includes(tool) ? moveAnchor(selection, model) : null;
}

function elementMoveTarget(picked, point) {
  const item = itemFor(picked);
  if (!item) return null;
  if (picked.kind === 'obstacle') {
    return { ...picked, offset: { x: item.x - (point?.x ?? item.x), y: item.y - (point?.y ?? item.y) } };
  }
  const center = moveAnchor(picked, project);
  const origin = point ?? center;
  return { ...picked, offset: picked.kind === 'wall' ? { x: -origin.x, y: -origin.y } :
    { x: center.x - origin.x, y: center.y - origin.y } };
}

function moveEditedItem(next, edit, screen) {
  const world = view.toWorld(screen);
  const point = { x: world.x + edit.offset.x, y: world.y + edit.offset.y };
  if (edit.kind === 'wall') return moveWall(next, edit.id, point);
  if (edit.kind === 'opening') return moveOpening(next, edit.id, point);
  if (edit.kind === 'obstacle-handle') return moveObstacleHandle(next, edit.id, edit.index, point);
  if (edit.kind === 'obstacle') return moveObstacle(next, edit.id, point, Math.min(0.25, 16 / view.scale));
  return moveCorner(next, edit.id, point, tolerance(), { orthogonal: settings.ortho });
}

function pointForStroke(screen, start = null) {
  const point = view.toWorld(screen);
  if (tool !== 'wall' && tool !== 'obstacle-line') return point;
  const radius = tolerance();
  const options = { anchor: start || undefined, orthogonal: settings.ortho };
  const target = tool === 'wall' ? trackDraftPoint(project, point, radius, options) :
    snapPoint({ vertices: [] }, point, radius, options);
  if (target.vertexId) return target;
  return snapStrokeToObstacle(project, point, radius, start) ?? target;
}

canvas.addEventListener('pointerdown', event => {
  if (event.button !== 0 && event.button !== 1) return;
  if (event.pointerType === 'touch' && [...pointers.values()].some(pointer => pointer.type === 'pen')) return;
  event.preventDefault();
  const point = view.screenPoint(event);
  if (event.pointerType === 'pen') {
    pointers.clear();
    editPreview = null;
  }
  pointers.set(event.pointerId, { type: event.pointerType, point });
  canvas.setPointerCapture(event.pointerId);
  const touches = touchPoints();
  if (touches.length === 2) {
    if (gesture?.mode === 'pinch' && pointers.has(gesture.first) && pointers.has(gesture.second)) return;
    draft = null;
    marker = null;
    editPreview = null;
    gesture = pinchFrom(touches);
    refreshPlan();
    return;
  }
  if (gesture && gesture.mode === 'pinch' && event.pointerType !== 'pen') return;
  const lineTool = tool === 'wall' || tool === 'obstacle-line';
  const create = event.pointerType === 'pen' || (event.pointerType === 'touch' && !lineTool);
  const selecting = tool === 'select' || !create;
  const mode = event.button === 1 ? 'pan' :
    ['box-select', 'copy-pick', 'paste', 'move'].includes(tool) ? tool : selecting ? 'select' :
      ['door', 'window'].includes(tool) ? 'place' : view.dimensionAt(point) ? 'select' : 'draw';
  const grip = event.button === 0 && visibleMoveGrip(project);
  const grabbed = grip && separation(point, view.toScreen(grip)) <= 22;
  const world = mode === 'move' || grabbed ? view.toWorld(point) : null;
  const edit = grabbed ? elementMoveTarget(selection, world) :
    mode === 'move' ? elementMoveTarget(hitPlan(project, world, tolerance()), world) :
    mode === 'select' ? editTarget(point) : null;
  gesture = { id: event.pointerId, mode, origin: point, previous: point, edit, grabbed,
    preserveMeasurements: mode === 'move' || (grabbed && selection?.kind === 'wall') };
  if (event.button === 0 && (mode === 'select' || mode === 'draw' || mode === 'place') && !(vertexMode && gesture.edit)) {
    const held = gesture;
    const target = hitPlan(project, view.toWorld(point), tolerance());
    if (target?.kind === 'wall' || target?.kind === 'obstacle') {
      setTimeout(() => {
        if (gesture !== held || held.moved) return;
        held.mode = 'vertices';
        selection = target;
        chooseTool('select');
        vertexMode = true;
        render();
        announce(target.kind === 'obstacle' ? 'Trascina una maniglia o tocca Copia.' :
          'Trascina un vertice evidenziato. Tocca fuori per uscire.');
      }, 450);
    }
  }
  if (mode === 'draw') {
    const start = pointForStroke(point);
    draft = { tool, start, end: start };
    marker = start.vertexId || start.obstacleSnap ? start : null;
    refreshPlan();
  }
});

canvas.addEventListener('pointermove', event => {
  const point = view.screenPoint(event);
  const pointer = pointers.get(event.pointerId);
  if (!pointer) {
    if (!gesture && ['wall', 'obstacle-line'].includes(tool) && event.pointerType === 'pen') {
      const target = pointForStroke(point);
      marker = target.vertexId || target.obstacleSnap ? target : null;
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
    if (separation(point, gesture.origin) >= 8) gesture.moved = true;
    const draggingMove = gesture.mode === 'move' && gesture.edit &&
      separation(point, gesture.origin) >= (gesture.grabbed ? 8 : 14);
    if ((gesture.mode === 'select' && gesture.moved) || draggingMove) {
      gesture.mode = gesture.edit ? 'edit' : 'pan';
      if (['opening', 'obstacle', 'wall'].includes(gesture.edit?.kind)) selection = { kind: gesture.edit.kind, id: gesture.edit.id };
    }
    if (gesture.mode === 'pan') view.pan(point.x - gesture.previous.x, point.y - gesture.previous.y);
    if (gesture.mode === 'edit') {
      const origin = view.toWorld(point);
      const wasInvalid = gesture.feedback?.invalid;
      gesture.feedback = { point: { x: origin.x + gesture.edit.offset.x, y: origin.y + gesture.edit.offset.y } };
      try {
        const next = JSON.parse(JSON.stringify(project));
        const moved = moveEditedItem(next, gesture.edit, point);
        if (gesture.preserveMeasurements) assertMovePreservesMeasurements(project, next);
        if (['corner', 'obstacle', 'wall'].includes(gesture.edit.kind)) gesture.feedback.point = moved;
        if (gesture.edit.kind === 'opening') {
          const segments = openingSegments(next, moved.id);
          const { a, b } = getWallPoints(next, moved.wallId);
          const ratio = moved.offset / segments.wall;
          gesture.feedback.point = { x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio };
          gesture.feedback.text = formatMetres(segments.before) + '  |  ' + formatMetres(segments.after);
        }
        editPreview = next;
        if (wasInvalid) announce('Posizione compatibile. Solleva il dito o la penna per confermare.');
      } catch (error) {
        editPreview = null;
        gesture.feedback.invalid = true;
        gesture.feedback.text = 'Vincolo';
        announce(error.message);
      }
      refreshPlan();
    }
    if (draft && gesture.mode === 'draw') {
      draft.end = pointForStroke(point, draft.start);
      marker = draft.end.vertexId || draft.end.obstacleSnap || draft.end.guides ? draft.end : null;
      refreshPlan();
    }
    gesture.previous = point;
    if (gesture.mode === 'box-select') refreshPlan();
  }
});

function selectOnPlan(point) {
  groupSelection = new Set();
  if (vertexMode) {
    if (editTarget(point)) return;
    vertexMode = false;
    selection = null;
    return;
  }
  const dimension = view.dimensionAt(point);
  if (dimension) {
    const { field, ...target } = dimension;
    const item = itemFor(target);
    if (item) {
      selection = target;
      const property = dimensionsOf(target, item).find(data => data.field === field);
      const title = target.kind === 'wall' ? 'Muro' : target.kind === 'opening' ? openingKinds[item.kind] : obstacleKinds[item.kind];
      if (property) openQuote({ ...target, ...property, title }, true);
      return;
    }
  }
  selection = hitPlan(project, view.toWorld(point), tolerance());
  if (!selection) return;
  if (selection.kind === 'wall' && phase === 'listening') {
    const wall = itemFor(selection);
    openQuote({ ...selection, ...dimensionsOf(selection, wall)[0], title: 'Muro' }, true);
  } else {
    announce('Elemento selezionato. Tocca la quota nel pannello.');
  }
}

function placeOpening(point) {
  const world = view.toWorld(point);
  const wall = hitWall(project, world, tolerance());
  if (!wall) throw new Error('Tocca un punto su un muro.');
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
  editPreview = null;
  try {
    if (!cancelled && ended.grabbed && ended.mode === 'move') announce('Trascina il cerchietto o tocca la nuova posizione.');
    if (!cancelled && !ended.grabbed && ended.mode === 'move' && separation(screen, ended.origin) < 18) {
      if (moveTarget && itemFor(moveTarget)) {
        commit(next => {
          moveEditedItem(next, moveTarget, screen);
          assertMovePreservesMeasurements(project, next);
        }, 'Elemento spostato.');
        moveTarget = null;
        $('tool-hint').textContent = tools.move;
      } else {
        selection = ended.edit ? { kind: ended.edit.kind, id: ended.edit.id } : null;
        moveTarget = elementMoveTarget(selection);
        $('tool-hint').textContent = moveTarget ? 'Tocca la nuova posizione.' : tools.move;
      }
    }
    if (!cancelled && ended.mode === 'box-select') {
      const items = copyableInside(project, view.toWorld(ended.origin), view.toWorld(screen));
      groupSelection = new Set(items.map(item => item.id));
      announce(items.length === 1 ? 'Elemento selezionato. Tocca Copia.' :
        items.length ? items.length + ' elementi selezionati. Tocca Copia.' :
        'Traccia il riquadro intorno alle forme e ai muri da selezionare.');
    }
    if (!cancelled && ended.mode === 'copy-pick' && separation(screen, ended.origin) < 18) {
      const world = view.toWorld(screen);
      const target = hitPlan(project, world, tolerance());
      const wall = target?.kind === 'opening' ? hitWall(project, world, tolerance()) : null;
      const picked = wall ? { kind: 'wall', id: wall.id } : target;
      if (picked?.kind === 'wall' || picked?.kind === 'obstacle') {
        selection = picked;
        chooseTool('select');
        copyElements(new Set([picked.id]));
      } else {
        announce(tools['copy-pick']);
      }
    }
    if (!cancelled && ended.mode === 'paste' && separation(screen, ended.origin) < 18 && clipboard.length) {
      const copies = commit(next => pasteElements(next, clipboard, view.toWorld(screen)),
        clipboard.length === 1 ? 'Elemento incollato.' : 'Elementi incollati.');
      chooseTool('select');
      selection = copies.length === 1 ? copies[0] : null;
      groupSelection = new Set(copies.map(item => item.id));
    }
    if (!cancelled && ended.mode === 'select' && separation(screen, ended.origin) < 14) selectOnPlan(screen);
    if (!cancelled && ended.mode === 'place' && separation(screen, ended.origin) < 14) placeOpening(screen);
    if (!cancelled && ended.mode === 'edit') {
      commit(next => {
        moveEditedItem(next, ended.edit, screen);
        if (ended.preserveMeasurements) assertMovePreservesMeasurements(project, next);
      },
        ended.edit.kind === 'opening' ? 'Apertura spostata.' :
          ended.edit.kind === 'obstacle' ? 'Ingombro spostato.' :
            ended.edit.kind === 'wall' ? 'Muro spostato.' : 'Vertice aggiornato.');
      if (ended.preserveMeasurements) {
        moveTarget = null;
        $('tool-hint').textContent = tools.move;
      }
    }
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
for (const type of ['touchmove', 'gesturestart', 'gesturechange', 'gestureend', 'dblclick']) {
  document.addEventListener(type, event => {
    if (type === 'touchmove' && event.touches.length === 1 && event.target.closest?.('.collection-items')) return;
    if (event.cancelable) event.preventDefault();
  }, { passive: false });
}
document.addEventListener('wheel', event => {
  if (event.ctrlKey || event.metaKey) event.preventDefault();
}, { passive: false });
window.addEventListener('scroll', () => { if (window.scrollX || window.scrollY) window.scrollTo(0, 0); });

function restoreHistory(from, to) {
  if (!from.length) return;
  to.push(project);
  project = from.pop();
  save();
  render();
}
bindAction($('undo'), () => restoreHistory(undoStack, redoStack));
bindAction($('redo'), () => restoreHistory(redoStack, undoStack));
bindAction($('fit'), () => view.fit(project));
bindAction($('zoom-in'), () => view.zoom(1.25));
bindAction($('zoom-out'), () => view.zoom(0.8));
bindAction($('delete-selection'), () => {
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
bindAction($('toggle-ortho'), () => setPreference('ortho', !settings.ortho));
bindAction($('toggle-grid'), () => setPreference('grid', !settings.grid));
bindAction($('toggle-dimensions'), () => setPreference('dimensions', !settings.dimensions));
bindAction($('theme-toggle'), () => setPreference('theme', settings.theme === 'dark' ? 'light' : 'dark'));
$('room-name').value = projectName;
$('room-name').addEventListener('change', () => {
  projectName = $('room-name').value.trim().slice(0, 100) || 'Nuovo rilievo';
  $('room-name').value = projectName;
  save();
});

function exportFilename(extension) {
  const safeName = projectName.replace(/[^\p{L}\p{N} _-]/gu, '_').trim() || 'rilievo';
  return safeName + extension;
}

function download(contents, type, extension) {
  const blob = contents instanceof Blob ? contents : new Blob([contents], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = exportFilename(extension);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
function closeProjectMenu(message) {
  projectMenu.close();
  if (message) announce(message);
}
bindAction($('project-open'), () => projectMenu.showModal());
bindAction($('project-close'), () => closeProjectMenu());
bindAction($('export-project'), async () => {
  const extension = '.rilievo.json';
  const type = 'application/json';
  const contents = JSON.stringify(envelope());
  const button = $('export-project');
  button.disabled = true;
  try {
    if (typeof File === 'function' && navigator.share && navigator.canShare) {
      const files = [new File([contents], exportFilename(extension), { type })];
      if (navigator.canShare({ files })) {
        await navigator.share({ files });
        closeProjectMenu();
        return;
      }
    }
    download(contents, type, extension);
    closeProjectMenu('Download della copia del rilievo avviato.');
  } catch (error) {
    if (error.name !== 'AbortError') announce('Salvataggio non riuscito. ' + error.message);
  } finally {
    button.disabled = false;
  }
});
bindAction($('export-svg'), () => {
  try {
    download(projectSvg(project), 'image/svg+xml', '.svg');
    closeProjectMenu('Pianta SVG esportata.');
  } catch (error) {
    closeProjectMenu(error.message);
  }
});
bindAction($('export-cad'), async () => {
  const button = $('export-cad');
  button.disabled = true;
  try {
    const [{ exportSurveyArchive }, { loadDwgConverter }] = await Promise.all([
      import('./cad-export.mjs'), import('./dwg.mjs')
    ]);
    const archive = exportSurveyArchive(project, projectName, await loadDwgConverter());
    download(archive.blob, 'application/zip', '.zip');
    closeProjectMenu('Archivio esportato: PDF e ' + archive.cadFormat + '.');
  } catch (error) {
    closeProjectMenu(error.message);
  } finally {
    button.disabled = false;
  }
});
bindAction($('import-project'), () => $('import-file').click());
$('import-file').addEventListener('change', async () => {
  const input = $('import-file');
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  try {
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
bindAction($('clear-project'), () => {
  if (!project.walls.length && !project.obstacles.length && project.height === null) return closeProjectMenu();
  commit(() => {}, '');
  project = createProject();
  selection = null;
  closeProjectMenu();
  if (save()) announce('Nuovo rilievo. Puoi usare Annulla per recuperare la pianta.');
  view.fit(project);
  render();
});
bindAction($('fullscreen'), async () => {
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

if ('indexedDB' in window) {
  import('./collections.mjs').then(({ createCollections }) => {
    collections = createCollections({
      bindAction, announce, validatePlan: documentFrom,
      laserState: () => phase,
      connectLaser: () => phase === 'ready' ? bosch.enableSync() :
        connectionWasAttempted ? bosch.reselect() : bosch.connect(),
      openManualQuote: (value, apply, cancel) =>
        openQuote({ kind: 'photo', field: 'length', title: 'Quota sulla foto', label: 'Quota A–B', value, apply, cancel }),
      getPlan: () => JSON.parse(JSON.stringify(envelope())),
      newPlan: name => ({ name, project: createProject(), settings: { ...settings } }),
      renameActivePlan: name => {
        projectName = name;
        $('room-name').value = name;
        render();
      },
      openPlan: source => {
        const restored = documentFrom(source);
        project = restored.project;
        projectName = restored.name;
        settings = restored.settings;
        $('room-name').value = projectName;
        selection = null;
        undoStack.length = redoStack.length = 0;
        $('clear-project').hidden = true;
        chooseTool('wall');
        view.fit(project);
        render();
      }
    });
    return collections.restore().then(() => collections.open());
  }).catch(error => announce('Raccolte non disponibili. ' + error.message));
} else {
  bindAction($('collections-open'), () => announce('Lo spazio per le raccolte non è disponibile in questo browser.'));
}
