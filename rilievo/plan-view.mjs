import { doorSwingGeometry, getWallPoints, obstacleWallClearances, openingSegments, projectToWall, wallLength } from './geometry.mjs';

const metres = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 5 });
export const formatMetres = value => metres.format(value) + ' m';
const drawingMetres = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
const dimensionText = row => (row.prefix ? row.prefix + ' ' : '') + drawingMetres.format(row.value) + ' m';
const dimensionFont = '600 13px system-ui, sans-serif';

function lineEnd(obstacle) {
  return {
    x: obstacle.x + Math.cos(obstacle.angle) * obstacle.length,
    y: obstacle.y + Math.sin(obstacle.angle) * obstacle.length
  };
}

function openingPoints(project, opening) {
  const wall = getWallPoints(project, opening.wallId);
  const length = wallLength(project, opening.wallId);
  const dx = (wall.b.x - wall.a.x) / length;
  const dy = (wall.b.y - wall.a.y) / length;
  const point = offset => ({ x: wall.a.x + dx * offset, y: wall.a.y + dy * offset });
  return [point(opening.offset - opening.width / 2), point(opening.offset + opening.width / 2)];
}

export function technicalDimensions(project, activeObstacleId = null, includeRecordedClearances = true) {
  const bounds = projectBounds(project);
  if (!bounds) return [];
  const center = { x: (bounds.left + bounds.right) / 2, y: (bounds.top + bounds.bottom) / 2 };
  const result = [];
  for (const wall of project.walls) {
    const { a, b } = getWallPoints(project, wall);
    const length = wallLength(project, wall);
    const direction = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
    const normal = { x: direction.y, y: -direction.x };
    if ((center.x - a.x) * normal.x + (center.y - a.y) * normal.y > 0) {
      normal.x *= -1;
      normal.y *= -1;
    }
    const openings = project.openings.filter(item => item.wallId === wall.id);
    result.push({ a, b, normal, rank: openings.length ? 2 : 1, value: length, measured: wall.measured,
      target: { kind: 'wall', id: wall.id, field: 'length' } });
    const at = offset => ({ x: a.x + direction.x * offset, y: a.y + direction.y * offset });
    for (const opening of openings) {
      const { before, after, beforeStart, afterEnd } = openingSegments(project, opening.id);
      const left = opening.offset - opening.width / 2;
      const right = opening.offset + opening.width / 2;
      for (const [field, start, end, value] of [
        ['before', beforeStart, left, before], ['width', left, right, opening.width], ['after', right, afterEnd, after]
      ]) {
        result.push({ a: at(start), b: at(end), normal, rank: 1, value, measured: Boolean(opening.measured?.[field]),
          target: { kind: 'opening', id: opening.id, field } });
      }
    }
  }
  const occupied = new Map();
  function obstacleDimension(item, field, prefix, a, b) {
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (!length) return;
    const tangent = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
    const normal = { x: tangent.y, y: -tangent.x };
    const dot = (point, vector) => point.x * vector.x + point.y * vector.y;
    if (dot(center, normal) > dot(a, normal)) {
      normal.x *= -1;
      normal.y *= -1;
    }
    const planEdge = (normal.x >= 0 ? bounds.right : bounds.left) * normal.x +
      (normal.y >= 0 ? bounds.bottom : bounds.top) * normal.y;
    const side = Math.abs(normal.x) > Math.abs(normal.y) ? (normal.x > 0 ? 'right' : 'left') :
      (normal.y > 0 ? 'bottom' : 'top');
    let rows = occupied.get(side);
    if (!rows) occupied.set(side, rows = []);
    const projectAlongSide = point => side === 'top' || side === 'bottom' ? point.x : point.y;
    const from = Math.min(projectAlongSide(a), projectAlongSide(b)) - 0.3;
    const to = Math.max(projectAlongSide(a), projectAlongSide(b)) + 0.3;
    let lane = rows.findIndex(row => row.every(span => from > span[1] || to < span[0]));
    if (lane < 0) lane = rows.push([]) - 1;
    rows[lane].push([from, to]);
    result.push({ a, b, normal, rank: 3 + lane, clearance: Math.max(0, planEdge - dot(a, normal)),
      prefix, value: item[field], measured: Boolean(item.measured?.[field]), target: { kind: 'obstacle', id: item.id, field } });
  }
  for (const item of project.obstacles) {
    const { x, y } = item;
    if (item.kind === 'line') {
      obstacleDimension(item, 'length', '', item, lineEnd(item));
    } else if (item.kind === 'circle') {
      const radius = item.diameter / 2;
      obstacleDimension(item, 'diameter', 'Ø', { x: x - radius, y }, { x: x + radius, y });
    } else {
      obstacleDimension(item, 'width', item.kind === 'square' ? 'Lato' : 'L',
        { x: x - item.width / 2, y }, { x: x + item.width / 2, y });
      if (item.kind === 'rect') {
        obstacleDimension(item, 'depth', 'P', { x, y: y - item.depth / 2 }, { x, y: y + item.depth / 2 });
      }
    }
    if (item.id !== activeObstacleId && !(includeRecordedClearances && item.wallClearances?.length)) continue;
    for (const gap of obstacleWallClearances(project, item)) {
      if (item.id !== activeObstacleId && !gap.measured) continue;
      result.push({ a: gap.edge, b: gap.face, normal: { x: -gap.normal.y, y: gap.normal.x }, rank: 0,
        prefix: 'Dist.', value: Math.max(0, gap.gap), measured: gap.measured,
        target: { kind: 'obstacle', id: item.id, field: 'gap:' + gap.wallId } });
    }
  }
  return result;
}

function dimensionSpacing(rank) {
  return rank === 0 ? 0 : rank === 1 ? 28 : rank === 2 ? 62 : 92 + (rank - 3) * 28;
}

export function projectBounds(project) {
  const points = [...project.vertices];
  for (const obstacle of project.obstacles) {
    if (obstacle.kind === 'line') {
      points.push(obstacle, lineEnd(obstacle));
    } else {
      const halfWidth = (obstacle.diameter ?? obstacle.width) / 2;
      const halfDepth = (obstacle.diameter ?? obstacle.depth) / 2;
      points.push({ x: obstacle.x - halfWidth, y: obstacle.y - halfDepth },
        { x: obstacle.x + halfWidth, y: obstacle.y + halfDepth });
    }
  }
  if (!points.length) return null;
  return points.reduce((bounds, point) => ({
    left: Math.min(bounds.left, point.x), top: Math.min(bounds.top, point.y),
    right: Math.max(bounds.right, point.x), bottom: Math.max(bounds.bottom, point.y)
  }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
}

function segmentDistance(point, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared)) : 0;
  return Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy);
}

export function hitWall(project, point, tolerance) {
  let closest = null;
  for (const wall of project.walls) {
    const projection = projectToWall(project, wall, point);
    if (projection.distance <= tolerance && (!closest || projection.distance < closest.distance)) {
      closest = { id: wall.id, ...projection };
    }
  }
  return closest;
}

export function hitPlan(project, point, tolerance) {
  for (const opening of [...project.openings].reverse()) {
    const [a, b] = openingPoints(project, opening);
    if (segmentDistance(point, a, b) <= tolerance) {
      return { kind: 'opening', id: opening.id };
    }
    if (opening.kind !== 'door') continue;
    const door = doorSwingGeometry(a, b, opening);
    const radial = { x: point.x - door.hinge.x, y: point.y - door.hinge.y };
    const inSwing = [door.closed, door.opened].every(end =>
      radial.x * (end.x - door.hinge.x) + radial.y * (end.y - door.hinge.y) >= 0);
    const onArc = inSwing && Math.abs(Math.hypot(radial.x, radial.y) - door.radius) <= tolerance;
    if (onArc || segmentDistance(point, door.hinge, door.opened) <= tolerance) return { kind: 'opening', id: opening.id };
  }
  for (const item of [...project.obstacles].reverse()) {
    if (item.kind === 'line') continue;
    const dx = Math.abs(point.x - item.x);
    const dy = Math.abs(point.y - item.y);
    const inside = item.kind === 'circle' ? Math.hypot(dx, dy) < item.diameter / 2 :
      dx < item.width / 2 && dy < item.depth / 2;
    if (inside) return { kind: 'obstacle', id: item.id };
  }
  const wall = hitWall(project, point, tolerance);
  if (wall) return { kind: 'wall', id: wall.id };
  for (const obstacle of [...project.obstacles].reverse()) {
    const dx = Math.abs(point.x - obstacle.x);
    const dy = Math.abs(point.y - obstacle.y);
    const hit = obstacle.kind === 'line'
      ? segmentDistance(point, obstacle, lineEnd(obstacle)) <= tolerance
      : obstacle.kind === 'circle'
        ? Math.hypot(dx, dy) <= obstacle.diameter / 2 + tolerance
        : dx <= obstacle.width / 2 + tolerance && dy <= obstacle.depth / 2 + tolerance;
    if (hit) return { kind: 'obstacle', id: obstacle.id };
  }
  return null;
}

export function createPlanView(canvas, projectForView) {
  const ctx = canvas.getContext('2d');
  let size = { width: 0, height: 0 };
  let camera = { x: 0, y: 0, scale: 90 };
  let appearance = {};
  let pendingPaint;
  let palette;
  let paletteTheme;

  function toScreen(point) {
    return { x: (point.x - camera.x) * camera.scale + size.width / 2,
      y: (point.y - camera.y) * camera.scale + size.height / 2 };
  }
  function toWorld(point) {
    return { x: (point.x - size.width / 2) / camera.scale + camera.x,
      y: (point.y - size.height / 2) / camera.scale + camera.y };
  }
  function dimensionLayout(project) {
    const activeId = appearance.selection?.kind === 'obstacle' ? appearance.selection.id : null;
    const occupied = [];
    ctx.font = dimensionFont;
    return technicalDimensions(project, activeId, false).map(dimension => {
      const a = toScreen(dimension.a);
      const b = toScreen(dimension.b);
      const offset = dimensionSpacing(dimension.rank) + (dimension.clearance ?? 0) * camera.scale;
      const { normal, target } = dimension;
      const span = Math.hypot(b.x - a.x, b.y - a.y);
      const showLabel = target.kind === 'obstacle' || span > 36 || appearance.selection?.id === target.id;
      const halfWidth = ctx.measureText(dimensionText(dimension)).width / 2 + 6;
      const shift = (point, distance) => ({ x: point.x + normal.x * distance, y: point.y + normal.y * distance });
      let row;
      for (let lane = 0; lane < 9; lane++) {
        const distance = offset + lane * 24;
        const start = shift(a, distance);
        const end = shift(b, distance);
        const labelPoint = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
        row ??= { ...dimension, actualStart: a, actualEnd: b, start, end, labelPoint, halfWidth, showLabel: false };
        if (!showLabel) break;
        const { x, y } = labelPoint;
        if (x - halfWidth < 0 || x + halfWidth > size.width || y < 10 || y > size.height - 10) continue;
        if (occupied.some(box => Math.abs(x - box.x) < halfWidth + box.halfWidth + 4 && Math.abs(y - box.y) < 24)) continue;
        occupied.push({ x, y, halfWidth });
        return { ...row, start, end, labelPoint, showLabel: true };
      }
      return row;
    });
  }
  function paint() {
    pendingPaint = null;
    const ratio = Math.min(window.devicePixelRatio || 1, 3);
    const width = Math.round(size.width * ratio);
    const height = Math.round(size.height * ratio);
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const light = appearance.light === true;
    if (!palette || paletteTheme !== light) {
      const style = window.getComputedStyle(document.documentElement);
      const color = key => style.getPropertyValue('--canvas-' + key).trim();
      palette = { ink: color('ink'), background: color('fill'), grid: color('grid'),
        blue: color('accent'), accent: color('selected'), muted: color('muted') };
      paletteTheme = light;
    }
    const { ink, background, grid, blue, accent, muted } = palette;
    const project = projectForView();
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    function segment(a, b, color, weight) {
      ctx.strokeStyle = color;
      ctx.lineWidth = weight;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    function label(text, x, y, color) {
      ctx.font = dimensionFont;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const width = ctx.measureText(text).width + 12;
      ctx.fillStyle = background;
      ctx.fillRect(x - width / 2, y - 10, width, 20);
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
    }

    if (appearance.grid !== false) {
      const min = toWorld({ x: 0, y: 0 });
      const step = [0.1, 0.25, 0.5, 1, 2, 5, 10].find(value => value * camera.scale >= 23) ?? 20;
      const start = toScreen({ x: Math.ceil(min.x / step) * step, y: Math.ceil(min.y / step) * step });
      for (let x = start.x; x < size.width; x += step * camera.scale) segment({ x, y: 0 }, { x, y: size.height }, grid, 1);
      for (let y = start.y; y < size.height; y += step * camera.scale) segment({ x: 0, y }, { x: size.width, y }, grid, 1);
    }

    for (const wall of project.walls) {
      const { a, b } = getWallPoints(project, wall);
      const start = toScreen(a);
      const end = toScreen(b);
      const selected = appearance.selection?.id === wall.id || appearance.groupSelection?.has(wall.id);
      if (!wall.measured && !selected) ctx.setLineDash([6, 4]);
      segment(start, end, selected ? accent : ink, selected ? 5 : 3.5);
      ctx.setLineDash([]);
    }

    for (const opening of project.openings) {
      const [a, b] = openingPoints(project, opening).map(toScreen);
      const selected = appearance.selection?.id === opening.id;
      const color = selected ? accent : blue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const span = Math.hypot(dx, dy) || 1;
      const perpendicular = { x: -dy / span, y: dx / span };
      segment(a, b, background, 8);
      if (opening.kind === 'window') {
        for (const offset of [-2, 2]) {
          segment({ x: a.x + perpendicular.x * offset, y: a.y + perpendicular.y * offset },
            { x: b.x + perpendicular.x * offset, y: b.y + perpendicular.y * offset }, color, 1.8);
        }
      } else {
        const door = doorSwingGeometry(a, b, opening);
        segment(door.hinge, door.opened, color, 2);
        ctx.beginPath();
        ctx.arc(door.hinge.x, door.hinge.y, door.radius, door.angle, door.angle + door.turn, door.turn < 0);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
      for (const point of [a, b]) {
        segment({ x: point.x - perpendicular.x * 5, y: point.y - perpendicular.y * 5 },
          { x: point.x + perpendicular.x * 5, y: point.y + perpendicular.y * 5 }, color, 2);
      }
    }

    for (const obstacle of project.obstacles) {
      const a = toScreen(obstacle);
      const selected = appearance.selection?.id === obstacle.id || appearance.groupSelection?.has(obstacle.id);
      const color = selected ? accent : blue;
      if (obstacle.kind === 'line') {
        segment(a, toScreen(lineEnd(obstacle)), color, selected ? 4 : 2);
        continue;
      }
      ctx.beginPath();
      if (obstacle.kind === 'circle') {
        ctx.arc(a.x, a.y, obstacle.diameter * camera.scale / 2, 0, 2 * Math.PI);
      } else {
        const width = obstacle.width * camera.scale;
        const depth = obstacle.depth * camera.scale;
        ctx.rect(a.x - width / 2, a.y - depth / 2, width, depth);
      }
      ctx.fillStyle = light ? '#b9dbed88' : '#326d9055';
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = selected ? 3 : 1.75;
      ctx.stroke();
    }

    const drawnDimensions = new Set();
    if (appearance.selectionBox) {
      const [a, b] = appearance.selectionBox;
      const width = b.x - a.x;
      const height = b.y - a.y;
      ctx.fillStyle = accent;
      ctx.globalAlpha = 0.12;
      ctx.fillRect(a.x, a.y, width, height);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(a.x, a.y, width, height);
      ctx.setLineDash([]);
    }

    const labels = [];
    for (const dimension of appearance.dimensions === false ? [] : dimensionLayout(project)) {
      const { actualStart, actualEnd, start, end, labelPoint, normal, target } = dimension;
      const key = [start.x, start.y, end.x, end.y].map(Math.round).join(',');
      if (drawnDimensions.has(key)) continue;
      drawnDimensions.add(key);
      const color = appearance.selection?.id === target.id ? accent : dimension.measured ? ink : muted;
      segment(actualStart, start, color, 0.75);
      segment(actualEnd, end, color, 0.75);
      segment(start, end, color, 1);
      for (const point of [start, end]) {
        segment({ x: point.x - 4 * (normal.x + normal.y), y: point.y - 4 * (normal.y - normal.x) },
          { x: point.x + 4 * (normal.x + normal.y), y: point.y + 4 * (normal.y - normal.x) }, color, 1.3);
      }
      if (dimension.showLabel) labels.push({ text: dimensionText(dimension), labelPoint, color });
    }
    for (const { text, labelPoint, color } of labels) label(text, labelPoint.x, labelPoint.y, color);
    if (appearance.corners || appearance.handles) {
      for (const vertex of appearance.handles ?? project.vertices) {
        const point = toScreen(vertex);
        ctx.fillStyle = background;
        ctx.strokeStyle = accent;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(point.x, point.y, appearance.handles ? 8 : 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
    if (appearance.moveGrip) {
      const { x, y } = toScreen(appearance.moveGrip);
      ctx.fillStyle = background;
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = accent;
      for (const [dx, dy] of [[-2.6, -2.6], [2.6, -2.6], [-2.6, 2.6], [2.6, 2.6]]) {
        ctx.beginPath();
        ctx.arc(x + dx, y + dy, 1.15, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (appearance.draft) {
      const { start, end, tool } = appearance.draft;
      const a = toScreen(start);
      const b = toScreen(end);
      ctx.setLineDash([6, 5]);
      if (['wall', 'obstacle-line'].includes(tool)) {
        segment(a, b, accent, 3);
        if (Math.hypot(a.x - b.x, a.y - b.y) > 48) {
          label(formatMetres(Math.hypot(end.x - start.x, end.y - start.y)), (a.x + b.x) / 2, (a.y + b.y) / 2 - 16, accent);
        }
      } else {
        ctx.beginPath();
        if (tool === 'circle') {
          const radius = Math.hypot(a.x - b.x, a.y - b.y);
          ctx.arc(a.x, a.y, radius, 0, 2 * Math.PI);
        } else {
          const width = b.x - a.x;
          const height = b.y - a.y;
          const side = Math.max(Math.abs(width), Math.abs(height));
          ctx.rect(a.x, a.y, tool === 'square' ? side * (Math.sign(width) || 1) : width,
            tool === 'square' ? side * (Math.sign(height) || 1) : height);
        }
        ctx.strokeStyle = accent;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    if (appearance.snap) {
      const snap = appearance.snap;
      const point = toScreen(snap);
      if (snap.guides) {
        ctx.setLineDash([5, 5]);
        if (snap.guides.x !== undefined) segment({ x: point.x, y: 0 }, { x: point.x, y: size.height }, blue, 1);
        if (snap.guides.y !== undefined) segment({ x: 0, y: point.y }, { x: size.width, y: point.y }, blue, 1);
        ctx.setLineDash([]);
        ctx.fillStyle = accent;
        ctx.fillRect(point.x - 3, point.y - 3, 6, 6);
      } else {
        ctx.strokeStyle = accent;
        ctx.lineWidth = 2;
        ctx.strokeRect(point.x - 6, point.y - 6, 12, 12);
      }
    }
    if (appearance.edit) {
      const point = toScreen(appearance.edit.point);
      const color = appearance.edit.invalid ? (light ? '#b3322b' : '#ffb4aa') : accent;
      ctx.beginPath();
      ctx.arc(point.x, point.y, 8, 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.stroke();
      if (appearance.edit.text) label(appearance.edit.text, point.x, point.y + 24, color);
    }
    const ruler = [0.1, 0.25, 0.5, 1, 2, 5, 10].find(value => value * camera.scale >= 43) ?? 20;
    const left = size.width - ruler * camera.scale - 18;
    const y = size.height - 18;
    if (left > 12) {
      segment({ x: left, y }, { x: size.width - 18, y }, muted, 2);
      label(formatMetres(ruler), (left + size.width - 18) / 2, y - 14, muted);
    }
  }

  const render = next => {
    if (next) appearance = next;
    if (!pendingPaint) pendingPaint = requestAnimationFrame(paint);
  };
  function resize() {
    const rect = canvas.getBoundingClientRect();
    size = { width: rect.width, height: rect.height };
    render();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();

  return {
    toWorld,
    toScreen,
    render,
    dimensionAt(point) {
      if (appearance.dimensions === false) return null;
      let candidate = null;
      let closest = 16;
      for (const row of dimensionLayout(projectForView())) {
        const span = Math.hypot(row.end.x - row.start.x, row.end.y - row.start.y);
        const centerDistance = Math.hypot(point.x - row.labelPoint.x, point.y - row.labelPoint.y);
        const onLabel = row.showLabel && Math.abs(point.x - row.labelPoint.x) <= row.halfWidth && Math.abs(point.y - row.labelPoint.y) <= 10;
        if (onLabel) return row.target;
        const gap = span > 8 ? Math.min(centerDistance, segmentDistance(point, row.start, row.end)) : centerDistance;
        if (gap < closest) {
          closest = gap;
          candidate = row.target;
        }
      }
      return candidate;
    },
    screenPoint: event => {
      const rect = canvas.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    },
    get scale() { return camera.scale; },
    pan(dx, dy) {
      camera.x -= dx / camera.scale;
      camera.y -= dy / camera.scale;
      render();
    },
    zoom(factor, point = { x: size.width / 2, y: size.height / 2 }) {
      const anchor = toWorld(point);
      camera.scale = Math.max(9, Math.min(900, camera.scale * factor));
      const moved = toWorld(point);
      camera.x += anchor.x - moved.x;
      camera.y += anchor.y - moved.y;
      render();
    },
    fit(project) {
      const bounds = projectBounds(project);
      if (!bounds) {
        camera = { x: 0, y: 0, scale: 90 };
      } else {
        const width = Math.max(0.5, bounds.right - bounds.left);
        const height = Math.max(0.5, bounds.bottom - bounds.top);
        const largestRank = Math.max(2, ...technicalDimensions(project, null, false).map(row => row.rank));
        const padding = 2 * (dimensionSpacing(largestRank) + 22);
        camera = { x: (bounds.left + bounds.right) / 2, y: (bounds.top + bounds.bottom) / 2,
          scale: Math.max(9, Math.min(240, (size.width - Math.min(padding, size.width * 0.7)) / width,
            (size.height - Math.min(padding, size.height * 0.7)) / height)) };
      }
      render();
    }
  };
}

export function projectSvg(project) {
  const bounds = projectBounds(project);
  if (!bounds) throw new Error('Disegna almeno un elemento prima di esportare.');
  const stroke = 'stroke-width="0.025" fill="none"';
  const margin = 0.4;
  const n = value => Number(value.toFixed(5));
  const segment = (a, b, color, extra = '') =>
    `<line x1="${n(a.x)}" y1="${n(a.y)}" x2="${n(b.x)}" y2="${n(b.y)}" stroke="${color}" ${stroke} ${extra}/>`;
  const walls = [];
  for (const wall of project.walls) {
    const { a, b } = getWallPoints(project, wall);
    walls.push(segment(a, b, '#1b2936', wall.measured ? '' : 'stroke-dasharray=".1 .06"'));
    walls.push(`<text x="${n((a.x + b.x) / 2)}" y="${n((a.y + b.y) / 2 - .075)}" text-anchor="middle" font-size=".14">${formatMetres(wallLength(project, wall))}</text>`);
  }
  for (const opening of project.openings) {
    const [a, b] = openingPoints(project, opening);
    walls.push(segment(a, b, '#ffffff').replace('0.025', '0.075'));
    if (opening.kind === 'door') {
      const door = doorSwingGeometry(a, b, opening);
      walls.push(segment(door.hinge, door.opened, '#1563a9'));
      walls.push(`<path d="M ${n(door.closed.x)} ${n(door.closed.y)} A ${n(door.radius)} ${n(door.radius)} 0 0 ${Number(door.turn > 0)} ${n(door.opened.x)} ${n(door.opened.y)}" stroke="#1563a9" ${stroke}/>`);
    } else {
      walls.push(segment(a, b, '#1563a9'));
    }
  }
  for (const obstacle of project.obstacles) {
    if (obstacle.kind === 'line') walls.push(segment(obstacle, lineEnd(obstacle), '#1563a9'));
    else if (obstacle.kind === 'circle') walls.push(`<circle cx="${n(obstacle.x)}" cy="${n(obstacle.y)}" r="${n(obstacle.diameter / 2)}" stroke="#1563a9" ${stroke}/>`);
    else walls.push(`<rect x="${n(obstacle.x - obstacle.width / 2)}" y="${n(obstacle.y - obstacle.depth / 2)}" width="${n(obstacle.width)}" height="${n(obstacle.depth)}" stroke="#1563a9" ${stroke}/>`);
  }
  const width = bounds.right - bounds.left + margin * 2;
  const height = bounds.bottom - bounds.top + margin * 2;
  const left = n(bounds.left - margin);
  const top = n(bounds.top - margin);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${n(width * 1000)}mm" height="${n(height * 1000)}mm" viewBox="${left} ${top} ${n(width)} ${n(height)}"><rect x="${left}" y="${top}" width="${n(width)}" height="${n(height)}" fill="#ffffff"/><g font-family="system-ui, sans-serif">${walls.join('')}</g></svg>`;
}
