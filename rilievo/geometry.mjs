const EPSILON = 1e-7;
const MIN_SIZE = 0.0001;
const MAX_COORDINATE = 1e6;
const ALIGNMENT_ANGLE = Math.tan(6 * Math.PI / 180);
const openingPresets = {
  door: { width: 0.9, height: 2.1, sill: 0 },
  window: { width: 1.2, height: 1.2, sill: 0.9 }
};
const obstacleFields = {
  square: ['width', 'depth'],
  rect: ['width', 'depth'],
  circle: ['diameter'],
  line: ['length']
};
let nextId = 0;

function makeId(prefix) {
  nextId += 1;
  return prefix + '-' + (globalThis.crypto?.randomUUID?.() ?? (Date.now().toString(36) + '-' + nextId));
}

export function createProject() {
  return { version: 1, vertices: [], walls: [], obstacles: [], openings: [], height: null };
}

export function distance(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function isCoordinate(value) {
  return Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE;
}

function assertPoint(point) {
  if (!point || !isCoordinate(point.x) || !isCoordinate(point.y)) {
    throw new Error('La posizione sul disegno non è valida.');
  }
}

function assertSize(value, allowZero = false) {
  if (!Number.isFinite(value) || value < (allowZero ? 0 : MIN_SIZE) || value > MAX_COORDINATE) {
    throw new Error(allowZero ? 'Inserisci una quota valida, maggiore o uguale a zero.' : 'Inserisci una quota positiva.');
  }
}

function findEntity(items, id, label) {
  const entity = items.find(item => item.id === id);
  if (!entity) throw new Error(label + ' non presente nel rilievo.');
  return entity;
}

export function snapPoint(project, point, tolerance, options = {}) {
  assertPoint(point);
  const { anchor, orthogonal = true, excludeId } = options;
  let nearest = null;
  let best = Math.max(0, tolerance || 0);
  for (const vertex of project.vertices) {
    if (vertex.id === excludeId || vertex.id === anchor?.vertexId) continue;
    const gap = distance(vertex, point);
    if (gap > best) continue;
    best = gap;
    nearest = vertex;
  }
  if (nearest) return { x: nearest.x, y: nearest.y, vertexId: nearest.id };
  if (!anchor || !orthogonal) return { x: point.x, y: point.y };

  const dx = Math.abs(point.x - anchor.x);
  const dy = Math.abs(point.y - anchor.y);
  if (dx >= dy && dy <= Math.max(tolerance || 0, dx * ALIGNMENT_ANGLE)) {
    return { x: point.x, y: anchor.y };
  }
  if (dy > dx && dx <= Math.max(tolerance || 0, dy * ALIGNMENT_ANGLE)) {
    return { x: anchor.x, y: point.y };
  }
  return { x: point.x, y: point.y };
}

export function getWallPoints(project, wallOrId) {
  const wall = typeof wallOrId === 'string' ? findEntity(project.walls, wallOrId, 'Parete') : wallOrId;
  return {
    a: findEntity(project.vertices, wall.a, 'Vertice'),
    b: findEntity(project.vertices, wall.b, 'Vertice')
  };
}

export function wallLength(project, wallOrId) {
  const { a, b } = getWallPoints(project, wallOrId);
  return distance(a, b);
}

export function addWall(project, start, end) {
  assertPoint(start);
  assertPoint(end);
  const newVertices = [];
  function resolve(point) {
    if (point.vertexId) return findEntity(project.vertices, point.vertexId, 'Vertice');
    const existing = [...project.vertices, ...newVertices].find(vertex => distance(vertex, point) < EPSILON);
    if (existing) return existing;
    const vertex = { id: makeId('v'), x: point.x, y: point.y };
    newVertices.push(vertex);
    return vertex;
  }

  const a = resolve(start);
  const b = resolve(end);
  if (distance(a, b) < MIN_SIZE) throw new Error('Disegna una parete con due estremi distinti.');
  if (project.walls.some(wall => (wall.a === a.id && wall.b === b.id) || (wall.a === b.id && wall.b === a.id))) {
    throw new Error('C’è già una parete tra questi due vertici.');
  }
  const wall = { id: makeId('wall'), a: a.id, b: b.id, measured: false, measurement: null };
  project.vertices.push(...newVertices);
  project.walls.push(wall);
  return wall;
}

function measuredComponent(id, edges) {
  const neighbors = new Map();
  for (const { a, b } of edges) {
    if (!neighbors.has(a)) neighbors.set(a, []);
    if (!neighbors.has(b)) neighbors.set(b, []);
    neighbors.get(a).push(b);
    neighbors.get(b).push(a);
  }
  const connected = new Set([id]);
  const queue = [id];
  for (const current of queue) {
    for (const other of neighbors.get(current) ?? []) {
      if (connected.has(other)) continue;
      connected.add(other);
      queue.push(other);
    }
  }
  return connected;
}

function relaxMeasuredCycle(points, edges, component, fixedId, movedId, perturbation) {
  const fixed = points.get(fixedId);
  const moved = points.get(movedId);
  const span = distance(fixed, moved);
  const normal = { x: (fixed.y - moved.y) / span, y: (moved.x - fixed.x) / span };
  const locked = new Set([fixedId, movedId]);
  const constraints = edges.filter(edge => component.has(edge.a));
  if (perturbation) {
    for (const id of component) {
      if (locked.has(id)) continue;
      const position = points.get(id);
      position.x += normal.x * span * perturbation;
      position.y += normal.y * span * perturbation;
    }
  }
  for (let iteration = 0; iteration < 800; iteration += 1) {
    let maxError = 0;
    for (const { a, b, length } of constraints) {
      const pointA = points.get(a);
      const pointB = points.get(b);
      const current = distance(pointA, pointB);
      const error = current - length;
      maxError = Math.max(maxError, Math.abs(error));
      if (Math.abs(error) <= EPSILON) continue;
      const moveA = locked.has(a) ? 0 : 1;
      const moveB = locked.has(b) ? 0 : 1;
      if (!moveA && !moveB) return false;
      const shift = error / (moveA + moveB);
      const x = shift * (current < EPSILON ? normal.x : (pointB.x - pointA.x) / current);
      const y = shift * (current < EPSILON ? normal.y : (pointB.y - pointA.y) / current);
      pointA.x += x * moveA;
      pointA.y += y * moveA;
      pointB.x -= x * moveB;
      pointB.y -= y * moveB;
    }
    if (maxError <= EPSILON) return true;
  }
  return false;
}

function openingFits(opening, length, others) {
  const start = opening.offset - opening.width / 2;
  const end = opening.offset + opening.width / 2;
  if (start < -EPSILON || end > length + EPSILON) return false;
  return !others.some(other =>
    other.id !== opening.id && other.wallId === opening.wallId &&
    start < other.offset + other.width / 2 - EPSILON &&
    end > other.offset - other.width / 2 + EPSILON
  );
}

export function measureWall(project, id, length, options = {}) {
  assertSize(length);
  const wall = findEntity(project.walls, id, 'Parete');
  const edges = project.walls.filter(other => other.measured && other.id !== id).map(other => ({
    a: other.a,
    b: other.b,
    length: other.measurement ?? wallLength(project, other)
  }));
  const componentA = measuredComponent(wall.a, edges);
  const componentB = measuredComponent(wall.b, edges);
  const preferB = componentB.size > componentA.size;
  const anchors = options.anchor ? [options.anchor] : preferB ? ['b', 'a'] : ['a', 'b'];
  const wallMap = new Map(project.walls.map(item => [item.id, item]));
  const closed = roomArea(project) !== null;

  for (const anchor of anchors) {
    const fixedId = anchor === 'b' ? wall.b : wall.a;
    const movedId = anchor === 'b' ? wall.a : wall.b;
    const component = anchor === 'b' ? componentA : componentB;
    const cycle = component.has(fixedId);
    for (const perturbation of cycle ? [0, 0.02, -0.02] : [0]) {
      const vertices = project.vertices.map(vertex => ({ ...vertex }));
      const points = new Map(vertices.map(vertex => [vertex.id, vertex]));
      const fixed = points.get(fixedId);
      const moved = points.get(movedId);
      const previous = distance(fixed, moved);
      const target = {
        x: fixed.x + (moved.x - fixed.x) * length / previous,
        y: fixed.y + (moved.y - fixed.y) * length / previous
      };

      if (cycle) {
        Object.assign(moved, target);
        if (!relaxMeasuredCycle(points, edges, component, fixedId, movedId, perturbation)) continue;
      } else {
        const dx = target.x - moved.x;
        const dy = target.y - moved.y;
        for (const pointId of component) {
          const point = points.get(pointId);
          point.x += dx;
          point.y += dy;
        }
      }

      if (vertices.some(vertex => !isCoordinate(vertex.x) || !isCoordinate(vertex.y))) continue;
      const candidateLength = item => distance(points.get(item.a), points.get(item.b));
      if (project.walls.some(item => candidateLength(item) < MIN_SIZE)) continue;
      if (project.openings.some(item => !openingFits(item, candidateLength(wallMap.get(item.wallId)), project.openings))) continue;
      if (closed && roomArea({ ...project, vertices }) === null) continue;

      project.vertices = vertices;
      wall.measured = true;
      wall.measurement = length;
      return wall;
    }
  }
  throw new Error('Questa quota non è compatibile con le pareti o le aperture già rilevate. Controlla la misura e la posizione delle aperture.');
}

export function projectToWall(project, wallOrId, point) {
  const { a, b } = getWallPoints(project, wallOrId);
  const length = distance(a, b);
  const t = Math.min(1, Math.max(0, ((point.x - a.x) * (b.x - a.x) + (point.y - a.y) * (b.y - a.y)) / (length * length)));
  const projection = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  return { ...projection, offset: length * t, distance: distance(point, projection), t };
}

export function addObstacle(project, kind, start, end) {
  assertPoint(start);
  assertPoint(end);
  if (kind === 'rectangle') kind = 'rect';
  if (!Object.hasOwn(obstacleFields, kind)) throw new Error('Tipo di ingombro sconosciuto.');
  const obstacle = { id: makeId('obj'), kind, x: start.x, y: start.y, measured: {} };
  const dx = end.x - start.x;
  const dy = end.y - start.y;

  if (kind === 'line') {
    obstacle.length = distance(start, end);
    obstacle.angle = Math.atan2(dy, dx);
  } else if (kind === 'circle') {
    obstacle.diameter = 2 * distance(start, end);
  } else {
    const width = kind === 'square' ? Math.max(Math.abs(dx), Math.abs(dy)) : Math.abs(dx);
    const depth = kind === 'square' ? width : Math.abs(dy);
    obstacle.x += (dx < 0 ? -1 : 1) * width / 2;
    obstacle.y += (dy < 0 ? -1 : 1) * depth / 2;
    obstacle.width = width;
    obstacle.depth = depth;
  }
  for (const field of obstacleFields[kind]) assertSize(obstacle[field]);
  project.obstacles.push(obstacle);
  return obstacle;
}

export function measureObstacle(project, id, field, value) {
  assertSize(value);
  const obstacle = findEntity(project.obstacles, id, 'Ingombro');
  if (!obstacleFields[obstacle.kind].includes(field)) throw new Error('Questa quota non appartiene all’ingombro selezionato.');
  obstacle[field] = value;
  obstacle.measured[field] = true;
  if (obstacle.kind === 'square') {
    const other = field === 'width' ? 'depth' : 'width';
    obstacle[other] = value;
    obstacle.measured[other] = true;
  }
  return obstacle;
}

export function addOpening(project, kind, wallId, point) {
  assertPoint(point);
  if (!Object.hasOwn(openingPresets, kind)) throw new Error('Tipo di apertura sconosciuto.');
  const wall = findEntity(project.walls, wallId, 'Parete');
  if (!wall.measured) throw new Error('Quota la parete prima di inserire un’apertura.');
  const length = wallLength(project, wall);
  const preset = openingPresets[kind];
  const opening = { id: makeId('opening'), kind, wallId, ...preset, width: Math.min(preset.width, length), measured: {} };
  const desired = projectToWall(project, wall, point).offset;
  const intervals = project.openings
    .filter(item => item.wallId === wallId)
    .map(item => [item.offset - item.width / 2, item.offset + item.width / 2])
    .sort((a, b) => a[0] - b[0]);
  intervals.push([length, length]);
  let lastEnd = 0;
  let bestGap = Infinity;
  const radius = opening.width / 2;
  for (const [start, end] of intervals) {
    if (start - lastEnd + EPSILON >= opening.width) {
      const center = Math.min(start - radius, Math.max(lastEnd + radius, desired));
      const gap = Math.abs(center - desired);
      if (gap < bestGap) {
        opening.offset = center;
        bestGap = gap;
      }
    }
    lastEnd = end;
  }
  if (!Number.isFinite(bestGap)) throw new Error('Non c’è spazio per questo preset sulla parete.');
  project.openings.push(opening);
  return opening;
}

export function measureOpening(project, id, field, value) {
  if (!['offset', 'width', 'height', 'sill'].includes(field)) throw new Error('Questa quota non appartiene all’apertura selezionata.');
  assertSize(value, field === 'sill' || field === 'offset');
  const opening = findEntity(project.openings, id, 'Apertura');
  const candidate = { ...opening, [field]: value };
  if (!openingFits(candidate, wallLength(project, opening.wallId), project.openings)) {
    throw new Error('La quota supera il limite della parete o invade un’altra apertura.');
  }
  opening[field] = value;
  opening.measured[field] = true;
  return opening;
}

export function setRoomHeight(project, value) {
  if (value !== null) assertSize(value);
  project.height = value;
  return value;
}

export function removeEntity(project, kind, id) {
  if (kind === 'wall') {
    project.walls = project.walls.filter(wall => wall.id !== id);
    project.openings = project.openings.filter(opening => opening.wallId !== id);
    const used = new Set(project.walls.flatMap(wall => [wall.a, wall.b]));
    project.vertices = project.vertices.filter(vertex => used.has(vertex.id));
  } else if (kind === 'obstacle') {
    project.obstacles = project.obstacles.filter(obstacle => obstacle.id !== id);
  } else if (kind === 'opening') {
    project.openings = project.openings.filter(opening => opening.id !== id);
  } else {
    throw new Error('L’elemento selezionato non si può eliminare.');
  }
}

function edgesCross(a, b, c, d) {
  const cross = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const abc = cross(a, b, c);
  const abd = cross(a, b, d);
  const cda = cross(c, d, a);
  const cdb = cross(c, d, b);
  const inRange = (p, q, r) =>
    r.x >= Math.min(p.x, q.x) - EPSILON && r.x <= Math.max(p.x, q.x) + EPSILON &&
    r.y >= Math.min(p.y, q.y) - EPSILON && r.y <= Math.max(p.y, q.y) + EPSILON;
  return (abc * abd < 0 && cda * cdb < 0) ||
    (Math.abs(abc) < EPSILON && inRange(a, b, c)) ||
    (Math.abs(abd) < EPSILON && inRange(a, b, d)) ||
    (Math.abs(cda) < EPSILON && inRange(c, d, a)) ||
    (Math.abs(cdb) < EPSILON && inRange(c, d, b));
}

export function roomArea(project) {
  const adjacent = new Map(project.vertices.map(vertex => [vertex.id, []]));
  const points = new Map(project.vertices.map(vertex => [vertex.id, vertex]));
  for (const wall of project.walls) {
    adjacent.get(wall.a).push(wall.b);
    adjacent.get(wall.b).push(wall.a);
  }
  const visited = new Set();
  let area = 0;
  for (const [first, neighbors] of adjacent) {
    if (visited.has(first) || neighbors.length !== 2) continue;
    const path = [first];
    let previous = first;
    let current = neighbors[0];
    while (current !== first && !visited.has(current) && adjacent.get(current).length === 2) {
      path.push(current);
      visited.add(current);
      const [a, b] = adjacent.get(current);
      current = a === previous ? b : a;
      previous = path[path.length - 1];
    }
    visited.add(first);
    if (current !== first || path.length < 3) continue;
    const polygon = path.map(id => points.get(id));
    const segments = polygon.map((point, index) => [point, polygon[(index + 1) % polygon.length]]);
    const crosses = segments.some(([a, b], i) => segments.slice(i + 2).some(([c, d]) =>
      a !== d && edgesCross(a, b, c, d)
    ));
    if (crosses) continue;
    const signedArea = segments.reduce((sum, [a, b]) => sum + a.x * b.y - a.y * b.x, 0) / 2;
    area += Math.abs(signedArea);
  }
  return area > EPSILON ? area : null;
}

function validatedFlags(flags, keys) {
  const result = {};
  for (const key of keys) {
    if (flags?.[key] === true) result[key] = true;
  }
  return result;
}

export function validateProject(raw) {
  if (!raw || raw.version !== 1) throw new Error('Il file non è un rilievo compatibile.');
  const project = createProject();
  const ids = new Set();
  const assignId = item => {
    if (typeof item?.id !== 'string' || item.id.length > 100 || !item.id || ids.has(item.id)) {
      throw new Error('Il file contiene identificativi mancanti o duplicati.');
    }
    ids.add(item.id);
    return item.id;
  };
  for (const key of ['vertices', 'walls', 'obstacles', 'openings']) {
    if (!Array.isArray(raw[key]) || raw[key].length > 1500) throw new Error('Il file del rilievo contiene un elenco non valido.');
  }

  project.vertices = raw.vertices.map(vertex => {
    assertPoint(vertex);
    return { id: assignId(vertex), x: vertex.x, y: vertex.y };
  });
  const verticesById = new Map(project.vertices.map(vertex => [vertex.id, vertex]));
  const connections = new Map();
  project.walls = raw.walls.map(wall => {
    const id = assignId(wall);
    const a = verticesById.get(wall.a);
    const b = verticesById.get(wall.b);
    if (!a || !b || distance(a, b) < MIN_SIZE) throw new Error('Il file contiene una parete senza due vertici distinti.');
    if (connections.get(a.id)?.has(b.id) || connections.get(b.id)?.has(a.id)) throw new Error('Il file contiene pareti duplicate.');
    if (!connections.has(a.id)) connections.set(a.id, new Set());
    connections.get(a.id).add(b.id);
    const measured = wall.measured === true;
    const measurement = measured ? wall.measurement ?? distance(a, b) : null;
    if (measured) {
      assertSize(measurement);
      if (Math.abs(measurement - distance(a, b)) > EPSILON * 10) {
        throw new Error('Una parete ha una lunghezza diversa dalla sua quota.');
      }
    }
    return { id, a: a.id, b: b.id, measured, measurement };
  });
  project.obstacles = raw.obstacles.map(item => {
    assertPoint(item);
    const id = assignId(item);
    const kind = item.kind === 'rectangle' ? 'rect' : item.kind;
    if (!Object.hasOwn(obstacleFields, kind)) throw new Error('Il file contiene un ingombro sconosciuto.');
    const fields = obstacleFields[kind];
    const shape = { id, kind, x: item.x, y: item.y, measured: validatedFlags(item.measured, fields) };
    for (const field of fields) {
      assertSize(item[field]);
      shape[field] = item[field];
    }
    if (kind === 'line') {
      if (!Number.isFinite(item.angle)) throw new Error('Il file contiene un ingombro con un angolo non valido.');
      shape.angle = item.angle;
    }
    if (kind === 'square' && Math.abs(shape.width - shape.depth) > EPSILON) throw new Error('Un ingombro quadrato ha due lati diversi.');
    return shape;
  });
  const openingFields = ['offset', 'width', 'height', 'sill'];
  const wallsById = new Map(project.walls.map(wall => [wall.id, wall]));
  for (const item of raw.openings) {
    const id = assignId(item);
    const wall = wallsById.get(item.wallId);
    if (!wall?.measured || !Object.hasOwn(openingPresets, item.kind)) throw new Error('Il file contiene un’apertura senza una parete quotata.');
    const opening = { id, kind: item.kind, wallId: item.wallId, measured: validatedFlags(item.measured, openingFields) };
    for (const field of openingFields) {
      assertSize(item[field], field === 'sill' || field === 'offset');
      opening[field] = item[field];
    }
    if (!openingFits(opening, distance(verticesById.get(wall.a), verticesById.get(wall.b)), project.openings)) {
      throw new Error('Il file contiene un’apertura fuori dalla parete o sovrapposta.');
    }
    project.openings.push(opening);
  }
  setRoomHeight(project, raw.height ?? null);
  return project;
}
