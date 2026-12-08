const EPSILON = 1e-7;
const MIN_SIZE = 0.0001;
const MAX_COORDINATE = 1e6;
const ALIGNMENT_ANGLE = Math.tan(6 * Math.PI / 180);
const openingPresets = {
  door: { width: 0.9, height: 2.1, sill: 0, hinge: 'start', swing: 1 },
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

export function trackDraftPoint(project, point, tolerance, { anchor, orthogonal = true } = {}) {
  const snapped = snapPoint(project, point, tolerance, { anchor, orthogonal });
  if (snapped.vertexId || !anchor || !orthogonal) return snapped;
  const guides = {};
  const horizontal = snapped.y === anchor.y && Math.abs(snapped.x - anchor.x) > tolerance;
  const vertical = snapped.x === anchor.x && Math.abs(snapped.y - anchor.y) > tolerance;
  if (horizontal) guides.y = anchor.y;
  if (vertical) guides.x = anchor.x;

  // Tracking is more selective than the explicit endpoint snap and never
  // pulls the locked orthogonal axis away from the beginning of the wall.
  for (const axis of ['x', 'y']) {
    if (guides[axis] !== undefined) continue;
    let best = tolerance * 0.56;
    for (const vertex of project.vertices) {
      if (vertex.id === anchor.vertexId) continue;
      const gap = Math.abs(vertex[axis] - point[axis]);
      if (gap >= best) continue;
      best = gap;
      guides[axis] = vertex[axis];
    }
  }
  if (!Object.keys(guides).length) return snapped;
  return { x: guides.x ?? snapped.x, y: guides.y ?? snapped.y, guides };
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

function openingLimits(project, opening) {
  const wall = wallLength(project, opening.wallId);
  let beforeStart = 0;
  let afterEnd = wall;
  let previousId = null;
  let nextId = null;
  for (const other of project.openings) {
    if (other.wallId !== opening.wallId || other.id === opening.id) continue;
    const start = other.offset - other.width / 2;
    const end = other.offset + other.width / 2;
    if (other.offset < opening.offset && end >= beforeStart) {
      beforeStart = end;
      previousId = other.id;
    } else if (other.offset > opening.offset && start <= afterEnd) {
      afterEnd = start;
      nextId = other.id;
    }
  }
  return { wall, beforeStart, afterEnd, previousId, nextId };
}

export function openingSegments(project, id) {
  const opening = findEntity(project.openings, id, 'Apertura');
  const limits = openingLimits(project, opening);
  const start = opening.offset - opening.width / 2;
  const end = opening.offset + opening.width / 2;
  return {
    ...limits, start, end, width: opening.width,
    before: Math.max(0, start - limits.beforeStart),
    after: Math.max(0, limits.afterEnd - end)
  };
}

function snapshotOpeningSegments(project, wallId) {
  const snapshots = new Map();
  for (const opening of project.openings) {
    if (wallId && opening.wallId !== wallId) continue;
    if (opening.measured.before || opening.measured.after) {
      snapshots.set(opening.id, openingSegments(project, opening.id));
    }
  }
  return snapshots;
}

function refreshOpeningSegments(project, snapshots) {
  for (const opening of project.openings) {
    const before = snapshots.get(opening.id);
    if (!before) continue;
    const after = openingSegments(project, opening.id);
    if (Math.abs(before.before - after.before) > EPSILON || before.previousId !== after.previousId) {
      delete opening.measured.before;
    }
    if (Math.abs(before.after - after.after) > EPSILON || before.nextId !== after.nextId) {
      delete opening.measured.after;
    }
  }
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
  const centeredIds = new Set([...componentA, ...componentB]);
  const preferB = componentB.size > componentA.size;
  const anchors = options.anchor ? [options.anchor] : preferB ? ['b', 'a'] : ['a', 'b'];
  const wallMap = new Map(project.walls.map(item => [item.id, item]));
  const closed = roomArea(project) !== null;
  const { a, b } = getWallPoints(project, wall);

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

      if (!options.anchor) {
        const nextA = points.get(wall.a);
        const nextB = points.get(wall.b);
        const dx = (a.x + b.x - nextA.x - nextB.x) / 2;
        const dy = (a.y + b.y - nextA.y - nextB.y) / 2;
        for (const pointId of centeredIds) {
          points.get(pointId).x += dx;
          points.get(pointId).y += dy;
        }
      }

      if (vertices.some(vertex => !isCoordinate(vertex.x) || !isCoordinate(vertex.y))) continue;
      const candidateLength = item => distance(points.get(item.a), points.get(item.b));
      if (project.walls.some(item => candidateLength(item) < MIN_SIZE)) continue;
      if (project.openings.some(item => !openingFits(item, candidateLength(wallMap.get(item.wallId)), project.openings))) continue;
      if (closed && roomArea({ ...project, vertices }) === null) continue;

      const openingSnapshots = snapshotOpeningSegments(project, id);
      project.vertices = vertices;
      wall.measured = true;
      wall.measurement = length;
      refreshOpeningSegments(project, openingSnapshots);
      return wall;
    }
  }
  throw new Error('Questa quota non è compatibile con le pareti o le aperture già rilevate. Controlla la misura e la posizione delle aperture.');
}

function nearMeasuredLength(vertex, neighbor) {
  return Math.abs(distance(vertex, neighbor.vertex) - neighbor.length) <= EPSILON * 10;
}

function alignCorner(project, point, cornerId, neighbors, tolerance) {
  const target = { x: point.x, y: point.y };
  let minimumX = Infinity;
  let minimumY = Infinity;
  for (const { vertex } of neighbors) {
    const aligned = snapPoint(project, point, 0, {
      anchor: vertex, excludeId: cornerId, orthogonal: true
    });
    const dx = Math.abs(aligned.x - point.x);
    const dy = Math.abs(aligned.y - point.y);
    if ((dx || Math.abs(vertex.x - point.x) <= tolerance) && Math.abs(vertex.x - point.x) < minimumX) {
      target.x = vertex.x;
      minimumX = Math.abs(vertex.x - point.x);
    }
    if ((dy || Math.abs(vertex.y - point.y) <= tolerance) && Math.abs(vertex.y - point.y) < minimumY) {
      target.y = vertex.y;
      minimumY = Math.abs(vertex.y - point.y);
    }
  }
  return target;
}

export function moveCorner(project, vertexId, point, tolerance = 0, options = {}) {
  assertPoint(point);
  const original = findEntity(project.vertices, vertexId, 'Vertice');
  const verticesById = new Map(project.vertices.map(vertex => [vertex.id, vertex]));
  const neighbors = project.walls.filter(wall => wall.a === vertexId || wall.b === vertexId).map(wall => {
    const vertex = verticesById.get(wall.a === vertexId ? wall.b : wall.a);
    return { vertex, length: wall.measured ? wall.measurement ?? distance(original, vertex) : null };
  });
  const measured = neighbors.filter(neighbor => neighbor.length !== null);
  let target = options.snap === false ? { x: point.x, y: point.y } :
    snapPoint(project, point, tolerance, { excludeId: vertexId, orthogonal: false });
  if (!target.vertexId || !measured.every(neighbor => nearMeasuredLength(target, neighbor))) {
    target = options.orthogonal !== false && options.snap !== false ?
      alignCorner(project, point, vertexId, neighbors, tolerance) : { x: point.x, y: point.y };
  }
  if (measured.length === 1 && !target.vertexId) {
    const { vertex, length } = measured[0];
    const radius = distance(vertex, target);
    if (radius < MIN_SIZE) return original;
    target = {
      x: vertex.x + (target.x - vertex.x) * length / radius,
      y: vertex.y + (target.y - vertex.y) * length / radius
    };
  }
  if (measured.some(neighbor => !nearMeasuredLength(target, neighbor))) {
    throw new Error('Il vertice è vincolato dalle pareti già quotate.');
  }
  assertPoint(target);

  const mergedId = target.vertexId;
  const vertex = mergedId ? verticesById.get(mergedId) : { id: vertexId, x: target.x, y: target.y };
  const vertices = mergedId ? project.vertices.filter(item => item.id !== vertexId) :
    project.vertices.map(item => item.id === vertexId ? vertex : item);
  verticesById.set(vertex.id, vertex);
  const connections = new Map();
  const walls = [];
  for (const wall of project.walls) {
    const a = mergedId && wall.a === vertexId ? mergedId : wall.a;
    const b = mergedId && wall.b === vertexId ? mergedId : wall.b;
    if (a === b || distance(verticesById.get(a), verticesById.get(b)) < MIN_SIZE) {
      throw new Error('Avvicina il vertice senza sovrapporre gli estremi della stessa parete.');
    }
    if (connections.get(a)?.has(b) || connections.get(b)?.has(a)) {
      throw new Error('L’aggancio sovrapporrebbe due pareti.');
    }
    if (!connections.has(a)) connections.set(a, new Set());
    connections.get(a).add(b);
    walls.push(a === wall.a && b === wall.b ? wall : { ...wall, a, b });
  }
  const updated = { ...project, vertices, walls };
  if (project.openings.some(opening => !openingFits(opening, wallLength(updated, opening.wallId), project.openings))) {
    throw new Error('Lo spostamento metterebbe un’apertura fuori dalla sua parete.');
  }
  if (roomArea(project) !== null && roomArea(updated) === null) {
    throw new Error('Lo spostamento farebbe incrociare o degenerare le pareti della stanza.');
  }
  project.vertices = vertices;
  project.walls = walls;
  return vertex;
}

export function moveWall(project, id, delta) {
  const wall = findEntity(project.walls, id, 'Parete');
  const edges = project.walls.filter(item => item.measured || item.id === id);
  const component = measuredComponent(wall.a, edges);
  const vertices = project.vertices.map(vertex => component.has(vertex.id) ?
    { ...vertex, x: vertex.x + delta.x, y: vertex.y + delta.y } : vertex);
  for (const vertex of vertices) assertPoint(vertex);
  const updated = { ...project, vertices };
  if (project.walls.some(item => wallLength(updated, item) < MIN_SIZE) ||
      project.openings.some(item => !openingFits(item, wallLength(updated, item.wallId), project.openings)) ||
      (roomArea(project) !== null && roomArea(updated) === null)) {
    throw new Error('Lo spostamento non è compatibile con le pareti o le aperture.');
  }
  const snapshots = snapshotOpeningSegments(project);
  project.vertices = vertices;
  refreshOpeningSegments(project, snapshots);
  return getWallPoints(project, wall).a;
}

export function assertMovePreservesMeasurements(before, after) {
  const keptOpenings = before.openings.every((item, index) =>
    Object.keys(item.measured).every(field => !item.measured[field] || after.openings[index].measured[field]));
  const keptClearances = before.obstacles.every((item, index) =>
    (item.wallClearances ?? []).every(entry => {
      const wall = before.walls.find(candidate => candidate.id === entry.wallId);
      if (!wall || !obstacleWallGap(before, item, wall)?.measured) return true;
      const next = obstacleWallGap(after, after.obstacles[index], wall);
      return next && Math.abs(next.gap - entry.value) < EPSILON * 10;
    }));
  if (!keptOpenings || !keptClearances) {
    throw new Error('Questa posizione cambierebbe una quota già misurata.');
  }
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

export function obstacleHandles(item) {
  const { x, y } = item;
  if (item.kind === 'line') return [{ x, y }, { x: x + Math.cos(item.angle) * item.length, y: y + Math.sin(item.angle) * item.length }];
  if (item.kind === 'circle') return [{ x: x + item.diameter / 2, y }];
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([dx, dy]) =>
    ({ x: x + dx * item.width / 2, y: y + dy * item.depth / 2 }));
}

export function copyableInside(project, a, b) {
  const left = Math.min(a.x, b.x);
  const right = Math.max(a.x, b.x);
  const top = Math.min(a.y, b.y);
  const bottom = Math.max(a.y, b.y);
  const inside = ({ x, y }) => x >= left && x <= right && y >= top && y <= bottom;
  const walls = project.walls.filter(item => Object.values(getWallPoints(project, item)).every(inside));
  const obstacles = project.obstacles.filter(item => {
    const points = item.kind === 'circle' ? [
      { x: item.x - item.diameter / 2, y: item.y - item.diameter / 2 },
      { x: item.x + item.diameter / 2, y: item.y + item.diameter / 2 }
    ] : obstacleHandles(item);
    return points.every(inside);
  });
  return [...walls, ...obstacles];
}

export function pasteElements(project, source, position) {
  const origins = source.map(item => item.points ?
    { x: (item.points.a.x + item.points.b.x) / 2, y: (item.points.a.y + item.points.b.y) / 2 } : item);
  const center = origins.reduce((point, item) => ({ x: point.x + item.x / source.length,
    y: point.y + item.y / source.length }), { x: 0, y: 0 });
  const translate = point => ({ x: point.x - center.x + position.x, y: point.y - center.y + position.y });
  return source.map(({ wallClearances, points, ...item }) => {
    if (points) {
      const wall = addWall(project, translate(points.a), translate(points.b));
      wall.measured = item.measured;
      wall.measurement = item.measurement;
      return { kind: 'wall', id: wall.id };
    }
    const point = translate(item);
    assertPoint(point);
    const copy = { ...item, ...point, id: makeId('obj'), measured: { ...item.measured } };
    project.obstacles.push(copy);
    return { kind: 'obstacle', id: copy.id };
  });
}

export function snapStrokeToObstacle(project, point, tolerance, anchor) {
  let best = tolerance;
  let snapped = null;
  for (const obstacle of project.obstacles) {
    if (obstacle.kind !== 'rect' && obstacle.kind !== 'square') continue;
    for (const corner of obstacleHandles(obstacle)) {
      if (anchor && distance(corner, anchor) < EPSILON) continue;
      const gap = distance(corner, point);
      if (gap > best) continue;
      best = gap;
      snapped = { ...corner, obstacleSnap: true };
    }
  }
  return snapped;
}

export function moveObstacleHandle(project, id, index, point) {
  const item = findEntity(project.obstacles, id, 'Ingombro');
  assertPoint(point);
  const handles = obstacleHandles(item);
  if (item.kind === 'circle') {
    const diameter = distance(item, point) * 2;
    assertSize(diameter);
    item.diameter = diameter;
    delete item.measured.diameter;
  } else if (item.kind === 'line') {
    const [a, b] = index === 0 ? [point, handles[1]] : [handles[0], point];
    const length = distance(a, b);
    assertSize(length);
    Object.assign(item, { x: a.x, y: a.y, length, angle: Math.atan2(b.y - a.y, b.x - a.x) });
    delete item.measured.length;
  } else {
    const anchor = handles[(index + 2) % 4];
    const dx = point.x - anchor.x;
    const dy = point.y - anchor.y;
    const width = item.kind === 'square' ? Math.max(Math.abs(dx), Math.abs(dy)) : Math.abs(dx);
    const depth = item.kind === 'square' ? width : Math.abs(dy);
    assertSize(width);
    assertSize(depth);
    Object.assign(item, { width, depth, x: anchor.x + (dx < 0 ? -1 : 1) * width / 2,
      y: anchor.y + (dy < 0 ? -1 : 1) * depth / 2 });
    delete item.measured.width;
    delete item.measured.depth;
  }
  delete item.wallClearances;
  return item;
}

export function moveObstacle(project, id, point, snapTolerance = 0) {
  assertPoint(point);
  const item = findEntity(project.obstacles, id, 'Ingombro');
  const next = { ...item, x: point.x, y: point.y };
  if (snapTolerance > 0) {
    const nearby = obstacleWallClearances(project, { ...next, wallClearances: [] })
      .filter(contact => Math.abs(contact.gap) <= snapTolerance);
    for (const contact of nearby) {
      if (nearby[0] !== contact && Math.abs(nearby[0].normal.x * contact.normal.x + nearby[0].normal.y * contact.normal.y) > EPSILON) continue;
      next.x -= contact.normal.x * contact.gap;
      next.y -= contact.normal.y * contact.gap;
    }
  }
  if (item.wallClearances) {
    item.wallClearances = item.wallClearances.filter(entry => {
      const wall = project.walls.find(candidate => candidate.id === entry.wallId);
      const gap = wall && obstacleWallGap(project, next, wall);
      return gap?.measured ?? false;
    });
  }
  item.x = next.x;
  item.y = next.y;
  return item;
}

function obstacleWallGap(project, item, wall) {
  const { a, b } = getWallPoints(project, wall);
  const span = distance(a, b);
  const tangent = { x: (b.x - a.x) / span, y: (b.y - a.y) / span };
  const normal = { x: -tangent.y, y: tangent.x };
  const dot = (p, q) => p.x * q.x + p.y * q.y;
  const axis = item.kind === 'line' ? { x: Math.cos(item.angle) * item.length / 2, y: Math.sin(item.angle) * item.length / 2 } : null;
  const center = { x: item.x + (axis?.x ?? 0), y: item.y + (axis?.y ?? 0) };
  if (dot(center, normal) < dot(a, normal)) {
    normal.x *= -1;
    normal.y *= -1;
  }
  const sign = n => Math.abs(n) < EPSILON ? 0 : Math.sign(n);
  let support;
  if (axis) {
    const side = sign(dot(axis, normal));
    support = { x: axis.x * side, y: axis.y * side };
  } else if (item.kind === 'circle') {
    support = { x: normal.x * item.diameter / 2, y: normal.y * item.diameter / 2 };
  } else {
    support = { x: sign(normal.x) * item.width / 2, y: sign(normal.y) * item.depth / 2 };
  }
  const face = { x: center.x - support.x, y: center.y - support.y };
  const along = dot(face, tangent) - dot(a, tangent);
  if (along < -EPSILON || along > span + EPSILON) return null;
  const gap = dot(face, normal) - dot(a, normal);
  const edge = { x: face.x - normal.x * gap, y: face.y - normal.y * gap };
  const direction = Math.abs(normal.x) > Math.abs(normal.y) ? (normal.x > 0 ? 'sinistra' : 'destra') :
    (normal.y > 0 ? 'alto' : 'basso');
  const stored = item.wallClearances?.find(entry => entry.wallId === wall.id);
  return { wallId: wall.id, normal, face, edge, gap, direction,
    measured: stored !== undefined && Math.abs(stored.value - gap) < EPSILON * 10 };
}

export function obstacleWallClearances(project, item) {
  const gaps = project.walls.map(wall => obstacleWallGap(project, item, wall)).filter(Boolean);
  gaps.sort((a, b) => Number(b.measured) - Number(a.measured) || Math.abs(a.gap) - Math.abs(b.gap));
  const first = gaps[0];
  if (!first) return [];
  const second = gaps.find(gap => Math.abs(gap.normal.x * first.normal.x + gap.normal.y * first.normal.y) < 0.96);
  return second ? [first, second] : [first];
}

export function measureObstacleClearance(project, id, wallId, value) {
  assertSize(value, true);
  const item = findEntity(project.obstacles, id, 'Ingombro');
  const wall = findEntity(project.walls, wallId, 'Parete');
  const gap = obstacleWallGap(project, item, wall);
  if (!gap) throw new Error('L’ingombro non è allineato al tratto di parete selezionato.');
  const { normal } = gap;
  let dx = normal.x * (value - gap.gap);
  let dy = normal.y * (value - gap.gap);
  const fixed = obstacleWallClearances(project, item).find(other =>
    other.measured && other.wallId !== wallId &&
    Math.abs(other.normal.x * normal.x + other.normal.y * normal.y) < 0.96);
  if (fixed) {
    const { x, y } = fixed.normal;
    const determinant = normal.x * y - normal.y * x;
    dx = (value - gap.gap) * y / determinant;
    dy = -(value - gap.gap) * x / determinant;
  }
  const next = { ...item, x: item.x + dx, y: item.y + dy };
  assertPoint(next);
  const moved = obstacleWallGap(project, next, wall);
  if (!moved || Math.abs(moved.gap - value) > EPSILON * 10) {
    throw new Error('Questa distanza porta l’ingombro fuori dal tratto di parete.');
  }
  for (const other of project.walls) {
    const before = obstacleWallGap(project, item, other);
    const after = obstacleWallGap(project, next, other);
    if (before && after && before.gap >= -EPSILON &&
        (after.gap < -EPSILON || before.normal.x * after.normal.x + before.normal.y * after.normal.y < 0)) {
      throw new Error('Questa distanza porterebbe l’ingombro oltre una parete.');
    }
  }
  item.x = next.x;
  item.y = next.y;
  const keep = item.wallClearances?.filter(entry => entry.wallId !== wallId) ?? [];
  item.wallClearances = [...keep, { wallId, value }];
  return item;
}

export function addOpening(project, kind, wallId, point) {
  assertPoint(point);
  if (!Object.hasOwn(openingPresets, kind)) throw new Error('Tipo di apertura sconosciuto.');
  const wall = findEntity(project.walls, wallId, 'Parete');
  if (kind === 'window' && !wall.measured) throw new Error('Quota la parete prima di inserire una finestra.');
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
  const snapshots = snapshotOpeningSegments(project, wallId);
  project.openings.push(opening);
  refreshOpeningSegments(project, snapshots);
  return opening;
}

export function moveOpening(project, id, point) {
  assertPoint(point);
  const opening = findEntity(project.openings, id, 'Apertura');
  const { beforeStart, afterEnd } = openingLimits(project, opening);
  const radius = opening.width / 2;
  const desired = projectToWall(project, opening.wallId, point).offset;
  const offset = Math.min(afterEnd - radius, Math.max(beforeStart + radius, desired));
  if (Math.abs(opening.offset - offset) <= EPSILON) return opening;
  const snapshots = snapshotOpeningSegments(project, opening.wallId);
  opening.offset = offset;
  delete opening.measured.offset;
  refreshOpeningSegments(project, snapshots);
  return opening;
}

export function setDoorSwing(project, id, hinge, swing) {
  const opening = findEntity(project.openings, id, 'Apertura');
  if (opening.kind !== 'door' || !['start', 'end'].includes(hinge) || ![-1, 1].includes(swing)) {
    throw new Error('Direzione di apertura non valida.');
  }
  opening.hinge = hinge;
  opening.swing = swing;
  return opening;
}

export function doorSwingGeometry(start, end, opening) {
  const reversed = opening.hinge === 'end';
  const hinge = reversed ? end : start;
  const closed = reversed ? start : end;
  const angle = Math.atan2(closed.y - hinge.y, closed.x - hinge.x);
  const turn = (opening.swing === -1 ? -1 : 1) * (reversed ? -1 : 1) * Math.PI / 2;
  const radius = distance(hinge, closed);
  const at = progress => ({
    x: hinge.x + radius * Math.cos(angle + turn * progress),
    y: hinge.y + radius * Math.sin(angle + turn * progress)
  });
  return { hinge, closed, opened: at(1), angle, turn, radius, at };
}

export function measureOpening(project, id, field, value) {
  const opening = findEntity(project.openings, id, 'Apertura');
  if (field === 'wall') {
    measureWall(project, opening.wallId, value);
    return opening;
  }
  if (field === 'before' || field === 'after') {
    assertSize(value, true);
    const { beforeStart, afterEnd, previousId, nextId } = openingLimits(project, opening);
    if (value > afterEnd - beforeStart - opening.width + EPSILON) {
      throw new Error('La quota del tratto supera lo spazio libero sulla parete.');
    }
    const radius = opening.width / 2;
    const offset = field === 'before' ? beforeStart + value + radius : afterEnd - value - radius;
    const snapshots = snapshotOpeningSegments(project, opening.wallId);
    if (Math.abs(opening.offset - offset) > EPSILON) delete opening.measured.offset;
    opening.offset = offset;
    refreshOpeningSegments(project, snapshots);
    opening.measured[field] = true;
    const neighbor = project.openings.find(item => item.id === (field === 'before' ? previousId : nextId));
    if (neighbor) neighbor.measured[field === 'before' ? 'after' : 'before'] = true;
    return opening;
  }
  if (!['offset', 'width', 'height', 'sill'].includes(field)) throw new Error('Questa quota non appartiene all’apertura selezionata.');
  assertSize(value, field === 'sill' || field === 'offset');
  const candidate = { ...opening, [field]: value };
  if (!openingFits(candidate, wallLength(project, opening.wallId), project.openings)) {
    throw new Error('La quota supera il limite della parete o invade un’altra apertura.');
  }
  const snapshots = snapshotOpeningSegments(project, opening.wallId);
  opening[field] = value;
  refreshOpeningSegments(project, snapshots);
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
    const removed = project.openings.find(opening => opening.id === id);
    if (!removed) return;
    const snapshots = snapshotOpeningSegments(project, removed.wallId);
    project.openings = project.openings.filter(opening => opening.id !== id);
    refreshOpeningSegments(project, snapshots);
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
    if (Array.isArray(item.wallClearances)) {
      const entries = new Map();
      for (const entry of item.wallClearances.slice(0, project.walls.length)) {
        if (typeof entry?.wallId === 'string' && isCoordinate(entry.value) && entry.value >= 0) {
          entries.set(entry.wallId, { wallId: entry.wallId, value: entry.value });
        }
      }
      shape.wallClearances = project.walls.flatMap(wall => entries.has(wall.id) ? [entries.get(wall.id)] : []);
    }
    return shape;
  });
  const openingFields = ['offset', 'width', 'height', 'sill'];
  const wallsById = new Map(project.walls.map(wall => [wall.id, wall]));
  for (const item of raw.openings) {
    const id = assignId(item);
    const wall = wallsById.get(item.wallId);
    if (!wall || !Object.hasOwn(openingPresets, item.kind)) throw new Error('Il file contiene un’apertura senza una parete valida.');
    const opening = {
      id, kind: item.kind, wallId: item.wallId,
      measured: validatedFlags(item.measured, [...openingFields, 'before', 'after'])
    };
    for (const field of openingFields) {
      assertSize(item[field], field === 'sill' || field === 'offset');
      opening[field] = item[field];
    }
    if (item.kind === 'door') {
      opening.hinge = item.hinge === 'end' ? 'end' : 'start';
      opening.swing = item.swing === -1 ? -1 : 1;
    }
    if (!openingFits(opening, distance(verticesById.get(wall.a), verticesById.get(wall.b)), project.openings)) {
      throw new Error('Il file contiene un’apertura fuori dalla parete o sovrapposta.');
    }
    project.openings.push(opening);
  }
  setRoomHeight(project, raw.height ?? null);
  return project;
}
