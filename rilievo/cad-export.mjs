import { doorSwingGeometry, getWallPoints, openingSegments, roomArea } from './geometry.mjs';
import { technicalDimensions } from './plan-view.mjs';

const utf8 = new TextEncoder();
const metres = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
const zero = 1e-8;
const layerStyles = {
  MURI: { color: [0.12, 0.21, 0.28], weight: 1.55, aci: 7 },
  INGOMBRI: { color: [0.22, 0.33, 0.40], weight: 0.9, aci: 8 },
  APERTURE: { color: [0.12, 0.35, 0.51], weight: 0.95, aci: 5 },
  QUOTE: { color: [0.16, 0.40, 0.56], weight: 0.56, aci: 4 },
  NOTE: { color: [0.27, 0.34, 0.39], weight: 0.55, aci: 8 }
};

function plus(p, v, k = 1) {
  return { x: p.x + k * v.x, y: p.y + k * v.y };
}

function between(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function unit(a, b) {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  return { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
}

function readableAngle(v) {
  let angle = Math.atan2(-v.y, v.x);
  if (angle > Math.PI / 2) angle -= Math.PI;
  if (angle <= -Math.PI / 2) angle += Math.PI;
  return angle;
}

function makeScene(project) {
  const items = [];
  const origins = project.vertices.concat(project.obstacles);
  const extent = origins.reduce((box, p) => ({
    x0: Math.min(box.x0, p.x), y0: Math.min(box.y0, p.y),
    x1: Math.max(box.x1, p.x), y1: Math.max(box.y1, p.y)
  }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
  const span = Math.max(2, extent.x1 - extent.x0, extent.y1 - extent.y0,
    ...project.obstacles.map(item => item.length ?? item.diameter ?? Math.max(item.width, item.depth)));
  const size = span / 75;
  const gap = size * 3.2;
  const dimensions = technicalDimensions(project);
  const wallDimensions = new Map(dimensions.filter(dim => dim.target.kind === 'wall').map(dim => [dim.target.id, dim]));
  const line = (layer, a, b) => {
    if (Math.hypot(b.x - a.x, b.y - a.y) > zero) items.push({ type: 'line', layer, a, b });
  };
  const text = (layer, at, value, angle = 0) => {
    items.push({ type: 'text', layer, at, value, angle, size });
  };
  const openings = [];
  for (const wall of project.walls) {
    const { a, b } = getWallPoints(project, wall);
    const direction = unit(a, b);
    const outside = wallDimensions.get(wall.id).normal;
    const normal = { x: -outside.x, y: -outside.y };
    const onWall = t => plus(a, direction, t);
    let tail = a;
    const children = project.openings.filter(opening => opening.wallId === wall.id);
    for (const opening of children.sort((first, second) => first.offset - second.offset)) {
      const start = opening.offset - opening.width / 2;
      const end = opening.offset + opening.width / 2;
      const near = onWall(start);
      const far = onWall(end);
      line('MURI', tail, near);
      const jamb = size * 0.8;
      line('APERTURE', plus(near, normal, -jamb), plus(near, normal, jamb));
      line('APERTURE', plus(far, normal, -jamb), plus(far, normal, jamb));
      if (opening.kind === 'window') {
        line('APERTURE', plus(near, normal, jamb / 2), plus(far, normal, jamb / 2));
        line('APERTURE', plus(near, normal, -jamb / 2), plus(far, normal, -jamb / 2));
      } else {
        const door = doorSwingGeometry(near, far, opening);
        line('APERTURE', door.hinge, door.opened);
        let last = door.closed;
        for (let step = 1; step <= 16; step += 1) {
          const next = door.at(step / 16);
          line('APERTURE', last, next);
          last = next;
        }
      }
      const label = (opening.kind === 'door' ? 'P' : 'F') + (openings.length + 1);
      text('APERTURE', plus(between(near, far), normal, opening.kind === 'door' ? size * -1.6 : size * 1.5), label);
      const { before, after } = openingSegments(project, opening.id);
      openings.push({ label, opening, before, after });
      tail = far;
    }
    line('MURI', tail, b);
  }

  for (const item of project.obstacles) {
    const point = { x: item.x, y: item.y };
    if (item.kind === 'circle') {
      items.push({ type: 'circle', layer: 'INGOMBRI', c: point, radius: item.diameter / 2 });
      text('NOTE', point, 'D ' + metres.format(item.diameter) + ' m');
    } else if (item.kind === 'line') {
      const direction = { x: Math.cos(item.angle), y: Math.sin(item.angle) };
      const end = plus(point, direction, item.length);
      line('INGOMBRI', point, end);
      text('NOTE', plus(between(point, end), { x: -direction.y, y: direction.x }, size * 1.2), metres.format(item.length) + ' m', readableAngle(direction));
    } else {
      const nw = { x: point.x - item.width / 2, y: point.y - item.depth / 2 };
      const ne = { x: point.x + item.width / 2, y: nw.y };
      const se = { x: ne.x, y: point.y + item.depth / 2 };
      const sw = { x: nw.x, y: se.y };
      line('INGOMBRI', nw, ne);
      line('INGOMBRI', ne, se);
      line('INGOMBRI', se, sw);
      line('INGOMBRI', sw, nw);
      const label = item.kind === 'square' ? metres.format(item.width) : metres.format(item.width) + ' × ' + metres.format(item.depth);
      text('NOTE', plus(between(nw, ne), { x: 0, y: -1 }, size), label + ' m');
    }
  }

  const uniqueDimensions = new Map();
  for (const dim of dimensions) {
    const key = [dim.a.x, dim.a.y, dim.b.x, dim.b.y].map(number).join(',') + '/' + dim.rank;
    if (!uniqueDimensions.has(key) || dim.measured) uniqueDimensions.set(key, dim);
  }
  for (const dim of uniqueDimensions.values()) {
    if (Math.hypot(dim.b.x - dim.a.x, dim.b.y - dim.a.y) < zero) continue;
    const direction = unit(dim.a, dim.b);
    const offset = gap * dim.rank + (dim.clearance ?? 0);
    const start = plus(dim.a, dim.normal, offset);
    const end = plus(dim.b, dim.normal, offset);
    line('QUOTE', plus(dim.a, dim.normal, size * 0.45), plus(start, dim.normal, size * 0.52));
    line('QUOTE', plus(dim.b, dim.normal, size * 0.45), plus(end, dim.normal, size * 0.52));
    line('QUOTE', start, end);
    for (const point of [start, end]) {
      const tick = plus(direction, dim.normal);
      line('QUOTE', plus(point, tick, -size * 0.3), plus(point, tick, size * 0.3));
    }
    text('QUOTE', plus(between(start, end), dim.normal, size * 0.8),
      (dim.measured ? '' : '~ ') + (dim.prefix ? dim.prefix + ' ' : '') + metres.format(dim.value), readableAngle(direction));
  }

  return { items, openings, size };
}

function limits(items) {
  const points = [];
  for (const item of items) {
    if (item.type === 'line') points.push(item.a, item.b);
    if (item.type === 'circle') {
      points.push({ x: item.c.x - item.radius, y: item.c.y - item.radius }, { x: item.c.x + item.radius, y: item.c.y + item.radius });
    }
    if (item.type === 'text') {
      const pad = Math.max(2, item.value.length * 0.35) * item.size;
      points.push({ x: item.at.x - pad, y: item.at.y - pad }, { x: item.at.x + pad, y: item.at.y + pad });
    }
  }
  const bounds = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const p of points) {
    bounds.x0 = Math.min(bounds.x0, p.x);
    bounds.y0 = Math.min(bounds.y0, p.y);
    bounds.x1 = Math.max(bounds.x1, p.x);
    bounds.y1 = Math.max(bounds.y1, p.y);
  }
  return points.length ? bounds : { x0: -1, y0: -1, x1: 1, y1: 1 };
}

function measurementNotes(project) {
  const area = roomArea(project);
  return [
    project.height === null ? 'H stanza: non rilevata' : 'H stanza: ' + metres.format(project.height) + ' m',
    area === null ? 'Superficie: perimetro aperto' : 'Superficie: ' + metres.format(area) + ' m²'
  ];
}

function number(value) {
  return String(Number(value.toFixed(7)));
}

function pdfString(raw) {
  let text = '';
  for (const char of raw.replace(/[\r\n\t]/g, ' ')) {
    const code = char.codePointAt(0);
    if ('\\()'.includes(char)) text += '\\' + char;
    else if (code >= 32 && code <= 126) text += char;
    else if (code >= 160 && code <= 255) text += '\\' + code.toString(8).padStart(3, '0');
    else text += char.normalize('NFKD').replace(/[^a-z0-9]/gi, '') || '-';
  }
  return '(' + text + ')';
}

function pdfText(text, x, y, size, options = {}) {
  const { bold = false, angle = 0, center = false } = options;
  const rgb = options.color ?? layerStyles.MURI.color;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const width = center ? text.length * size * 0.26 : 0;
  return rgb.join(' ') + ' rg BT /' + (bold ? 'F2' : 'F1') + ' ' + number(size) + ' Tf ' +
    [c, s, -s, c, x - c * width, y - s * width].map(number).join(' ') + ' Tm ' + pdfString(text) + ' Tj ET';
}

function pdfLine(a, b) {
  return [a.x, a.y].map(number).join(' ') + ' m ' + [b.x, b.y].map(number).join(' ') + ' l S';
}

function pdfCircle(c, r) {
  const k = r * 0.552284749831;
  const point = (x, y) => [number(c.x + x), number(c.y + y)].join(' ');
  return point(r, 0) + ' m ' +
    [point(r, k), point(k, r), point(0, r),
      point(-k, r), point(-r, k), point(-r, 0),
      point(-r, -k), point(-k, -r), point(0, -r),
      point(k, -r), point(r, -k), point(r, 0)]
      .reduce((stream, coords, index) => stream + coords + (index % 3 === 2 ? ' c ' : ' '), '') + 'S';
}

function openingRows(list) {
  return list.map(({ label, opening, before, after }) => [
    label,
    opening.kind === 'door' ? 'Porta' : 'Finestra',
    metres.format(opening.width),
    metres.format(opening.height),
    opening.kind === 'window' ? metres.format(opening.sill) : '-',
    metres.format(before),
    metres.format(after)
  ]);
}

function writePdf(project, name, scene) {
  const box = limits(scene.items);
  const width = box.x1 - box.x0;
  const height = box.y1 - box.y0;
  const [pageWidth, pageHeight] = width > height * 1.25 ? [841.89, 595.28] : [595.28, 841.89];
  const margin = 36;
  const firstRows = scene.openings.length <= 6 ? openingRows(scene.openings) : [];
  const roomForRows = firstRows.length ? 37 + firstRows.length * 15 : 0;
  const drawWidth = pageWidth - 2 * margin;
  const drawHeight = pageHeight - 132 - roomForRows;
  const fitScale = Math.min(drawWidth / width, drawHeight / height);
  const denominator = [1, 2, 5, 10, 20, 25, 30, 40, 50, 75, 100, 125, 150, 200, 250, 500, 1000, 2000, 5000]
    .find(candidate => 1000 * 72 / 25.4 / candidate <= fitScale);
  const scale = denominator ? 1000 * 72 / 25.4 / denominator : fitScale;
  const dx = margin + (drawWidth - width * scale) / 2;
  const dy = 49 + roomForRows + (drawHeight - height * scale) / 2;
  const point = p => ({ x: dx + (p.x - box.x0) * scale, y: dy + (box.y1 - p.y) * scale });
  const header = (title, subtitle) => [
    pdfText(title, margin, pageHeight - 46, Math.min(22, drawWidth / (title.length * 0.95)), { bold: true }),
    pdfText(subtitle, margin, pageHeight - 65, 10, { color: layerStyles.NOTE.color }),
    '0.72 0.77 0.80 RG 0.7 w ' + pdfLine({ x: margin, y: pageHeight - 76 }, { x: pageWidth - margin, y: pageHeight - 76 })
  ];
  const footer = (line, index) => [
    '0.72 0.77 0.80 RG 0.7 w ' + pdfLine({ x: margin, y: 40 }, { x: pageWidth - margin, y: 40 }),
    pdfText(line, margin, 25, 8),
    pdfText(String(index + 1), pageWidth - margin - 10, 25, 8)
  ];
  function table(rows, top) {
    const positions = [0, .11, .26, .4, .53, .69, .84].map(part => margin + drawWidth * part);
    const cells = (row, y, bold = false) => row.map((cell, index) => pdfText(cell, positions[index], y, 8.5, { bold }));
    return [
      ...cells(['ID', 'Apertura', 'Larg. (m)', 'Alt. (m)', 'Dav. (m)', 'Prima (m)', 'Dopo (m)'], top, true),
      ...rows.flatMap((row, i) => cells(row, top - (i + 1) * 15))
    ];
  }

  const plan = header(name, measurementNotes(project).join('  ·  '));
  for (const item of scene.items) {
    const style = layerStyles[item.layer];
    if (item.type === 'text') {
      const p = point(item.at);
      plan.push(pdfText(item.value, p.x, p.y - 2, Math.max(7.5, Math.min(10, item.size * scale)), {
        color: style.color, angle: item.angle, center: true
      }));
    } else {
      plan.push(style.color.join(' ') + ' RG ' + style.weight + ' w');
      plan.push(item.type === 'line' ? pdfLine(point(item.a), point(item.b)) : pdfCircle(point(item.c), item.radius * scale));
    }
  }
  if (!scene.items.length) plan.push(pdfText('Nessuna geometria tracciata', pageWidth / 2, pageHeight / 2, 13, { center: true }));
  if (firstRows.length) plan.push(...table(firstRows, 52 + firstRows.length * 15));
  plan.push(...footer((denominator ? 'Scala 1:' + denominator + ' su A4 al 100%' : 'Scala adattata al foglio') + '   |   Quote in metri   |   ~ stimato', 0));
  const pages = [plan];
  if (!firstRows.length && scene.openings.length) {
    const rows = openingRows(scene.openings);
    const rowsPerPage = Math.floor((pageHeight - 145) / 15);
    for (let start = 0; start < rows.length; start += rowsPerPage) {
      pages.push([
        ...header('Elenco aperture', name),
        ...table(rows.slice(start, start + rowsPerPage), pageHeight - 102),
        ...footer('Prima e dopo fino alla spalla o alla fine del muro', pages.length)
      ]);
    }
  }

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' + pages.length + ' /Kids [' + pages.map((_, i) => (5 + i * 2) + ' 0 R').join(' ') + '] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'
  ];
  for (const page of pages) {
    const stream = ['1 J 1 j', ...page].join('\n') + '\n';
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pageWidth + ' ' + pageHeight +
      '] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ' + (objects.length + 2) + ' 0 R >>');
    objects.push('<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream');
  }
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  const xref = pdf.length;
  pdf += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n' +
    offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return utf8.encode(pdf);
}

function dxfText(value) {
  return value.normalize('NFKD').replace(/×/g, 'x').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, ' ');
}

function writeDxf(project, name, scene) {
  const pairs = [];
  const put = (...args) => { pairs.push(...args); };
  function point(index, p) {
    put(10 + index, number(p.x), 20 + index, number(-p.y), 30 + index, 0);
  }
  put(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 6, 9, '$MEASUREMENT', 70, 1, 0, 'ENDSEC');
  put(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LTYPE', 70, 1);
  put(0, 'LTYPE', 100, 'AcDbSymbolTableRecord', 100, 'AcDbLinetypeTableRecord', 2, 'CONTINUOUS', 70, 0, 3, 'Solid line', 72, 65, 73, 0, 40, 0, 0, 'ENDTAB');
  put(0, 'TABLE', 2, 'LAYER', 70, Object.keys(layerStyles).length + 1);
  for (const [layer, style] of Object.entries({ 0: { aci: 7 }, ...layerStyles })) {
    put(0, 'LAYER', 100, 'AcDbSymbolTableRecord', 100, 'AcDbLayerTableRecord', 2, layer, 70, 0, 62, style.aci, 6, 'CONTINUOUS');
  }
  put(0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'BLOCKS', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');
  const box = limits(scene.items);
  const caption = (at, value, size = scene.size) => ({ type: 'text', layer: 'NOTE', at, value, angle: 0, size });
  const centerX = (box.x0 + box.x1) / 2;
  const openingNotes = scene.openings.map(({ label, opening }, index) => {
    const type = opening.kind === 'door' ? 'Porta' : 'Finestra';
    const size = metres.format(opening.width) + ' x ' + metres.format(opening.height) + ' m';
    const sill = opening.kind === 'window' ? ' | Davanzale ' + metres.format(opening.sill) + ' m' : '';
    return caption({ x: centerX, y: box.y1 + scene.size * (2 + 1.65 * index) }, label + ' ' + type + ' | ' + size + sill);
  });
  const drawing = [
    ...scene.items,
    caption({ x: centerX, y: box.y0 - scene.size * 5 }, name, scene.size * 1.4),
    caption({ x: centerX, y: box.y0 - scene.size * 2.8 }, measurementNotes(project).join(' | ') + ' | Quote in metri'),
    ...openingNotes
  ];
  for (const item of drawing) {
    put(0, item.type.toUpperCase(), 100, 'AcDbEntity', 8, item.layer);
    if (item.type === 'line') {
      put(100, 'AcDbLine');
      point(0, item.a);
      point(1, item.b);
    } else if (item.type === 'circle') {
      put(100, 'AcDbCircle');
      point(0, item.c);
      put(40, number(item.radius));
    } else {
      put(100, 'AcDbText');
      point(0, item.at);
      put(40, number(item.size), 1, dxfText(item.value), 50, number(item.angle * 180 / Math.PI), 72, 1);
      point(1, item.at);
      put(100, 'AcDbText', 73, 2);
    }
  }
  put(0, 'ENDSEC', 0, 'EOF');
  return utf8.encode(pairs.join('\r\n') + '\r\n');
}

const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
    let remainder = byte;
    for (let bit = 0; bit < 8; bit += 1) {
      remainder = (remainder >>> 1) ^ ((remainder & 1) ? 0xedb88320 : 0);
    }
    return remainder;
});

function crc32Remainder(data, remainder = 0xffffffff) {
  for (const byte of data) remainder = (remainder >>> 8) ^ crcTable[(remainder ^ byte) & 255];
  return remainder;
}

export async function zipBlobEntry(name, blob) {
  let remainder = 0xffffffff;
  const chunkSize = 1024 * 1024;
  for (let offset = 0; offset < blob.size; offset += chunkSize) {
    const chunk = await blob.slice(offset, offset + chunkSize).arrayBuffer();
    remainder = crc32Remainder(new Uint8Array(chunk), remainder);
  }
  return { name, bytes: blob, checksum: (remainder ^ 0xffffffff) >>> 0 };
}

// Store files directly to avoid a runtime compression dependency.
export function makeZip(entries) {
  const maxZipOffset = 0xffffffff;
  if (entries.length >= 0xffff) throw new Error('Il progetto contiene troppi file per un unico ZIP.');
  const payload = [];
  const directory = [];
  let position = 0;
  let directoryLength = 0;
  for (const { name, bytes, checksum: knownChecksum } of entries) {
    const filename = utf8.encode(name);
    const size = bytes.size ?? bytes.length;
    const checksum = knownChecksum ?? ((crc32Remainder(bytes) ^ 0xffffffff) >>> 0);
    if (position + 30 + filename.length + size + directoryLength + 46 + filename.length + 22 >= maxZipOffset) {
      throw new Error('Il progetto supera il limite del formato ZIP.');
    }
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint16(12, 33, true);
    local.setUint32(14, checksum, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, filename.length, true);
    payload.push(local.buffer, filename, bytes);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(8, 0x0800, true);
    central.setUint16(14, 33, true);
    central.setUint32(16, checksum, true);
    central.setUint32(20, size, true);
    central.setUint32(24, size, true);
    central.setUint16(28, filename.length, true);
    central.setUint32(42, position, true);
    directory.push(central.buffer, filename);
    position += local.byteLength + filename.length + size;
    directoryLength += central.byteLength + filename.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, directoryLength, true);
  end.setUint32(16, position, true);
  return new Blob([...payload, ...directory, end.buffer], { type: 'application/zip' });
}

export function surveyExportEntries(project, name = 'Rilievo', convertDwg) {
  const title = String(name).trim().slice(0, 60) || 'Rilievo';
  const filename = dxfText(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'rilievo';
  const scene = makeScene(project);
  const dxf = writeDxf(project, title, scene);
  const dwg = convertDwg?.(dxf);
  if (dwg && (!(dwg instanceof Uint8Array) || !/^AC\d{4}$/.test(new TextDecoder().decode(dwg.subarray(0, 6))))) {
    throw new Error('Il convertitore non ha prodotto un DWG valido.');
  }
  const cadFormat = dwg ? 'DWG' : 'DXF';
  const entries = [
    { name: filename + '.pdf', bytes: writePdf(project, title, scene) },
    { name: filename + (dwg ? '.dwg' : '.dxf'), bytes: dwg ?? dxf }
  ];
  return { filename, entries, cadFormat };
}

export function exportSurveyArchive(project, name, convertDwg) {
  const { filename, entries, cadFormat } = surveyExportEntries(project, name, convertDwg);
  return { name: filename + '.zip', blob: makeZip(entries), files: entries.map(entry => entry.name), cadFormat };
}
