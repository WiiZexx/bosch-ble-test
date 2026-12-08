import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addObstacle, addOpening, addWall, createProject, getWallPoints, measureObstacle,
  measureOpening, measureWall, moveCorner, moveObstacle, moveOpening, moveWall, openingSegments, projectToWall,
  measureObstacleClearance, obstacleWallClearances, doorSwingGeometry, setDoorSwing,
  removeEntity, roomArea, setRoomHeight, snapPoint, snapStrokeToObstacle, trackDraftPoint, validateProject, wallLength
} from './geometry.mjs';

function rectangle() {
  const project = createProject();
  const a = { x: 0, y: 0 };
  const b = { x: 4, y: 0 };
  const c = { x: 4, y: 3 };
  const d = { x: 0, y: 3 };
  const walls = [];
  for (const [start, end] of [[a, b], [b, c], [c, d], [d, a]]) {
    const snappedStart = snapPoint(project, start, 0.15);
    const snappedEnd = snapPoint(project, end, 0.15, { anchor: snappedStart });
    walls.push(addWall(project, snappedStart, snappedEnd));
  }
  return { project, walls };
}

function assertLength(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-6, 'Expected length ' + expected + ', got ' + actual);
}

test('all four door directions produce distinct symbols and survive a saved project', () => {
  const { project, walls } = rectangle();
  measureWall(project, walls[0].id, 4);
  const door = addOpening(project, 'door', walls[0].id, { x: 2, y: 0 });
  const symbols = new Set();
  for (const hinge of ['start', 'end']) {
    for (const swing of [-1, 1]) {
      setDoorSwing(project, door.id, hinge, swing);
      const restored = validateProject(JSON.parse(JSON.stringify(project))).openings[0];
      assert.equal(restored.hinge, hinge);
      assert.equal(restored.swing, swing);
      const symbol = doorSwingGeometry({ x: 0, y: 0 }, { x: 1, y: 0 }, restored);
      symbols.add([symbol.hinge.x, Math.round(symbol.opened.y)].join(','));
    }
  }
  assert.equal(symbols.size, 4);
});

test('wall clearances use the obstacle face and reposition it without resizing it', () => {
  const { project, walls } = rectangle();
  const bench = addObstacle(project, 'rect', { x: 0.6, y: 0.3 }, { x: 1.6, y: 0.7 });
  const initial = obstacleWallClearances(project, bench);
  assert.deepEqual(initial.map(gap => gap.direction), ['alto', 'sinistra']);
  assertLength(initial[0].gap, 0.3);
  assertLength(initial[1].gap, 0.6);
  measureObstacleClearance(project, bench.id, walls[0].id, 0.4);
  measureObstacleClearance(project, bench.id, walls[3].id, 0.2);
  assertLength(bench.width, 1);
  assertLength(bench.depth, 0.4);
  const restored = validateProject(JSON.parse(JSON.stringify(project)));
  const gaps = obstacleWallClearances(restored, restored.obstacles[0]);
  assert.equal(gaps.every(gap => gap.measured), true);
  assertLength(gaps.find(gap => gap.wallId === walls[0].id).gap, 0.4);
  assertLength(gaps.find(gap => gap.wallId === walls[3].id).gap, 0.2);
  assert.throws(() => measureObstacleClearance(project, bench.id, walls[0].id, 5), /oltre una parete/);
  measureObstacleClearance(project, bench.id, walls[0].id, 0);
  assertLength(bench.y, 0.2);
  moveObstacle(project, bench.id, { x: 0.54, y: 0.17 }, 0.1);
  assertLength(bench.x, 0.5);
  assertLength(bench.y, 0.2);
  moveObstacle(project, bench.id, { x: 1.5, y: 1 }, 0.1);
  assertLength(bench.x, 1.5);
  assertLength(bench.y, 1);
});

test('CAD tracking preserves the stroke axis, aligns another coordinate and prioritizes connected endpoints', () => {
  const { project } = rectangle();
  const anchor = { x: 1, y: 1 };
  assert.deepEqual(trackDraftPoint(project, { x: 3.94, y: 1.12 }, 0.18, { anchor }),
    { x: 4, y: 1, guides: { x: 4, y: 1 } });
  assert.deepEqual(trackDraftPoint(project, { x: 3.94, y: 1.12 }, 0.18, { anchor, orthogonal: false }),
    { x: 3.94, y: 1.12 });
  const endpoint = trackDraftPoint(project, { x: 3.94, y: 2.98 }, 0.18, { anchor });
  assert.deepEqual(endpoint, { x: 4, y: 3, vertexId: project.vertices.find(point => point.x === 4 && point.y === 3).id });
});

test('stroke endpoints snap to exact rectangle and square corners', () => {
  const project = createProject();
  addObstacle(project, 'rect', { x: 1, y: 1 }, { x: 3, y: 2 });
  addObstacle(project, 'square', { x: 4, y: 1 }, { x: 5, y: 2 });
  const start = snapStrokeToObstacle(project, { x: 3.04, y: 1.03 }, 0.1);
  assert.deepEqual(start, { x: 3, y: 1, obstacleSnap: true });
  assert.deepEqual(snapStrokeToObstacle(project, { x: 3.96, y: 1.02 }, 0.1, start),
    { x: 4, y: 1, obstacleSnap: true });
  assert.equal(snapStrokeToObstacle(project, { x: 3.03, y: 1.02 }, 0.1, start), null);
});

test('a laser-sized wall keeps its midpoint and can be translated with its measured neighbor', () => {
  const { project, walls } = rectangle();
  measureWall(project, walls[0].id, 3);
  const first = getWallPoints(project, walls[0]);
  assert.equal(first.a.x, 0.5);
  assert.equal(first.b.x, 3.5);
  measureWall(project, walls[1].id, wallLength(project, walls[1]));
  moveWall(project, walls[0].id, { x: 0, y: 0.2 });
  assertLength(getWallPoints(project, walls[0]).a.y, 0.2);
  assertLength(wallLength(project, walls[0]), 3);
  assertLength(wallLength(project, walls[1]), walls[1].measurement);
});

test('angular alignment and shared endpoints form a closed room', () => {
  const { project, walls } = rectangle();
  assert.equal(project.vertices.length, 4);
  assert.equal(walls[3].b, walls[0].a);
  assert.equal(roomArea(project), 12);
  assert.deepEqual(snapPoint(project, { x: 6, y: 0.12 }, 0.02, { anchor: getWallPoints(project, walls[0]).b }),
    { x: 6, y: 0 });
  assert.equal(snapPoint(project, { x: 3.92, y: 2.98 }, 0.15).vertexId, walls[1].b);
});

test('quoting all sides preserves measured lengths and closed vertex identities', () => {
  const { project, walls } = rectangle();
  const metrics = [4.1, 3.05, 4.12, 3.02];
  for (const [i, metric] of metrics.entries()) measureWall(project, walls[i].id, metric);
  for (const [i, metric] of metrics.entries()) {
    assertLength(wallLength(project, walls[i]), metric);
    assert.equal(walls[i].measurement, metric);
  }
  assert.equal(walls[3].b, walls[0].a);
  assert.ok(roomArea(project) > 12);
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(project))), project);
});

test('incompatible closed-loop measurements preserve the saved room', () => {
  const { project, walls } = rectangle();
  for (const [i, metric] of [4, 3, 4].entries()) measureWall(project, walls[i].id, metric);
  const before = structuredClone(project);
  assert.throws(() => measureWall(project, walls[3].id, 50), /non è compatibile/);
  assert.deepEqual(project, before);
});

test('door and window presets stay on their measured wall and can be quoted independently', () => {
  const { project, walls } = rectangle();
  const door = addOpening(project, 'door', walls[0].id, { x: 1, y: 0.2 });
  const restored = validateProject(JSON.parse(JSON.stringify(project)));
  assert.equal(restored.walls[0].measured, false);
  assert.equal(restored.openings[0].id, door.id);
  measureWall(restored, walls[0].id, 4.5);
  assertLength(openingSegments(restored, door.id).wall, 4.5);
  assertLength(restored.openings[0].offset, door.offset);
  measureWall(project, walls[0].id, 4);
  const window = addOpening(project, 'window', walls[0].id, { x: 3, y: 0.2 });
  assert.equal(projectToWall(project, walls[0], { x: 1, y: 0.2 }).offset, 1);
  assert.equal(door.offset, 1);
  assert.equal(window.offset, 3);
  assert.equal(measureOpening(project, door.id, 'width', 1).width, 1);
  assert.equal(measureOpening(project, window.id, 'height', 1.4).height, 1.4);
  assert.equal(measureOpening(project, window.id, 'sill', 1.1).sill, 1.1);
  assert.throws(() => measureOpening(project, door.id, 'offset', 3), /invade un’altra apertura/);
  assert.throws(() => measureWall(project, walls[0].id, 2), /non è compatibile/);
  assertLength(wallLength(project, walls[0]), 4);
  removeEntity(project, 'wall', walls[0].id);
  assert.equal(project.openings.length, 0);
});

test('each obstacle type and room height preserve real dimensions after recovery', () => {
  const project = createProject();
  const a = { x: 0, y: 0 };
  const b = { x: 0.4, y: 0.3 };
  const square = addObstacle(project, 'square', a, b);
  const rect = addObstacle(project, 'rect', a, b);
  const circle = addObstacle(project, 'circle', a, b);
  const line = addObstacle(project, 'line', a, b);
  assert.equal(measureObstacle(project, square.id, 'width', 1).depth, 1);
  assert.equal(measureObstacle(project, rect.id, 'depth', 0.8).width, 0.4);
  assert.equal(measureObstacle(project, circle.id, 'diameter', 0.6).diameter, 0.6);
  assert.equal(measureObstacle(project, line.id, 'length', 1.25).length, 1.25);
  assert.equal(setRoomHeight(project, 2.7), 2.7);
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(project))), project);
  assert.throws(() => validateProject({ ...project, height: Infinity }), /quota positiva/);
});

test('dragging an opening projects it onto its wall and keeps its neighbors in order', () => {
  const { project, walls } = rectangle();
  measureWall(project, walls[0].id, 4);
  const door = addOpening(project, 'door', walls[0].id, { x: 1, y: 0 });
  const window = addOpening(project, 'window', walls[0].id, { x: 3, y: 0 });
  measureOpening(project, door.id, 'after', 0.4);
  assert.equal(window.measured.before, true);
  moveOpening(project, door.id, { x: 3.9, y: 10 });
  const offsets = openingSegments(project, door.id);
  assertLength(door.offset, 1.95);
  assertLength(offsets.after, 0);
  assert.equal(offsets.nextId, window.id);
  assert.equal(window.measured.before, undefined);
  assert.equal(door.measured.after, undefined);
  moveOpening(project, door.id, { x: -8, y: -3 });
  assertLength(door.offset, 0.45);
  assertLength(openingSegments(project, door.id).before, 0);
});

test('measuring one jamb gap moves the opening and recomputes the opposite gap', () => {
  const { project, walls } = rectangle();
  measureWall(project, walls[0].id, 4);
  const door = addOpening(project, 'door', walls[0].id, { x: 1, y: 0 });
  const window = addOpening(project, 'window', walls[0].id, { x: 3, y: 0 });
  measureOpening(project, door.id, 'before', 0.8);
  assertLength(openingSegments(project, door.id).after, 0.7);
  measureOpening(project, door.id, 'after', 0.4);
  assertLength(openingSegments(project, door.id).before, 1.1);
  assertLength(openingSegments(project, window.id).before, 0.4);
  assertLength(door.width, 0.9);
  assert.equal(door.measured.before, undefined);
  assert.equal(window.measured.before, true);
  measureOpening(project, window.id, 'wall', 4.5);
  assertLength(openingSegments(project, door.id).wall, 4.5);
  const before = structuredClone(project);
  assert.throws(() => measureOpening(project, door.id, 'after', 5), /supera lo spazio libero/);
  assert.deepEqual(project, before);
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(project))), project);
});

test('dragging a shared corner with one measured edge follows the fixed-length arc', () => {
  const { project, walls } = rectangle();
  measureWall(project, walls[0].id, 4);
  const vertexId = walls[0].b;
  const vertex = moveCorner(project, vertexId, { x: 4, y: 3 }, 0, { orthogonal: false });
  assert.equal(vertex.id, vertexId);
  assertLength(vertex.x, 3.2);
  assertLength(vertex.y, 2.4);
  assertLength(wallLength(project, walls[0]), 4);
  assert.equal(walls[1].a, vertexId);
  assert.ok(roomArea(project) > 0);
  measureWall(project, walls[1].id, wallLength(project, walls[1]));
  const before = structuredClone(project);
  assert.throws(() => moveCorner(project, vertexId, { x: 5, y: 1 }, 0, { orthogonal: false }), /vincolato/);
  assert.deepEqual(project, before);
});

test('dragging an unmeasured endpoint into a neighboring endpoint merges and closes the room', () => {
  const project = createProject();
  const walls = [];
  const points = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }, { x: 0, y: 3 }, { x: 0.1, y: 0.1 }];
  for (let i = 1; i < points.length; i += 1) walls.push(addWall(project, points[i - 1], points[i]));
  assert.equal(roomArea(project), null);
  const merged = moveCorner(project, walls[3].b, { x: 0.05, y: 0.05 }, 0.15);
  assert.equal(merged.id, walls[0].a);
  assert.equal(project.vertices.length, 4);
  assert.equal(project.walls[3].b, project.walls[0].a);
  assertLength(roomArea(project), 12);
});
