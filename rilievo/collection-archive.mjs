import { makeZip, surveyExportEntries, zipBlobEntry } from './cad-export.mjs';
import { loadDwgConverter } from './dwg.mjs';
import { renderAnnotatedPhoto } from './photo-editor.mjs';

const encode = value => new TextEncoder().encode(JSON.stringify(value));
const decoder = new TextDecoder();
const manifestName = 'Progetto.borin.json';
const blobBytes = async blob => new Uint8Array(await blob.arrayBuffer());
const photoExtensions = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'image/gif': 'gif', 'image/avif': 'avif', 'image/heic': 'heic', 'image/heif': 'heif'
};
const videoExtensions = {
  'video/quicktime': 'mov', 'video/mp4': 'mp4', 'video/x-m4v': 'm4v',
  'video/webm': 'webm', 'video/3gpp': '3gp', 'video/mpeg': 'mpeg'
};

export async function exportCollection(collection, items, { dwg = loadDwgConverter, renderPhoto = renderAnnotatedPhoto } = {}) {
  if (items.reduce((size, item) => size + (item.original?.size ?? 0), 0) >= 0xffffffff) {
    throw new Error('Il progetto supera il limite del formato ZIP.');
  }
  const entries = [];
  const manifest = { format: 'borin-rilievo', version: 1, name: collection.name, items: [] };
  const convertDwg = items.some(item => item.kind === 'plan') ? await dwg() : null;
  for (const [index, item] of items.entries()) {
    const serial = String(index + 1).padStart(3, '0');
    if (item.kind === 'plan') {
      const { filename, entries: survey } = surveyExportEntries(item.document.project, item.document.name, convertDwg);
      const directory = 'Planimetrie/' + serial + '-' + filename + '/';
      const path = directory + filename + '.rilievo.json';
      entries.push({ name: path, bytes: encode(item.document) });
      for (const file of survey) entries.push({ ...file, name: directory + file.name });
      manifest.items.push({ kind: 'plan', path });
    } else if (item.kind === 'video') {
      const extension = videoExtensions[item.original.type] ??
        (item.name.match(/\.([a-z0-9]{1,8})$/i)?.[1] ?? 'video').toLowerCase();
      const original = 'Video/' + serial + '/Originale.' + extension;
      entries.push(await zipBlobEntry(original, item.original));
      manifest.items.push({ kind: 'video', name: item.name, mime: item.original.type, original });
    } else {
      const directory = 'Foto/' + serial + '/';
      const extension = photoExtensions[item.original.type] ??
        (item.name.match(/\.([a-z0-9]{1,8})$/i)?.[1] ?? 'img').toLowerCase();
      const original = directory + 'Originale.' + extension;
      const annotation = directory + 'Annotazioni.json';
      entries.push({ name: original, bytes: await blobBytes(item.original) });
      entries.push({ name: annotation, bytes: encode(item.strokes) });
      if (item.strokes.length) {
        entries.push({ name: directory + 'Annotata.jpg', bytes: await blobBytes(await renderPhoto(item)) });
      }
      manifest.items.push({ kind: 'photo', name: item.name, mime: item.original.type, original, annotation });
    }
  }
  entries.push({ name: manifestName, bytes: encode(manifest) });
  return makeZip(entries);
}

async function zipContents(file) {
  const entries = new Map();
  let offset = 0;
  while (offset + 30 <= file.size) {
    const header = new DataView(await file.slice(offset, offset + 30).arrayBuffer());
    const signature = header.getUint32(0, true);
    if (signature === 0x02014b50) return entries;
    if (signature !== 0x04034b50 || header.getUint16(8, true) !== 0 || (header.getUint16(6, true) & 9)) break;
    const length = header.getUint32(18, true);
    const nameSize = header.getUint16(26, true);
    const dataStart = offset + 30 + nameSize + header.getUint16(28, true);
    if (dataStart + length > file.size) break;
    const name = decoder.decode(await file.slice(offset + 30, offset + 30 + nameSize).arrayBuffer());
    entries.set(name, file.slice(dataStart, dataStart + length));
    offset = dataStart + length;
  }
  throw new Error('Apri uno ZIP creato da Borin Rilievo.');
}

function validStroke(stroke) {
  const unit = n => Number.isFinite(n) && n >= 0 && n <= 1;
  if (stroke?.tool === 'dimension') {
    return Array.isArray(stroke.points) && stroke.points.length === 2 &&
      stroke.points.every(point => point && unit(point.x) && unit(point.y)) &&
      (stroke.meters === null || (Number.isFinite(stroke.meters) && stroke.meters > 0));
  }
  return ['pen', 'pencil', 'marker', 'fountain', 'highlight', 'line', 'eraser'].includes(stroke?.tool) &&
    typeof stroke.color === 'string' && /^#[0-9a-f]{6}$/i.test(stroke.color) &&
    unit(stroke.width) && unit(stroke.opacity) && Array.isArray(stroke.points) &&
    stroke.points.every(point => point && unit(point.x) && unit(point.y) && unit(point.pressure));
}

export async function importCollection(file, validatePlan) {
  const entries = await zipContents(file);
  const find = name => {
    if (!entries.has(name)) throw new Error('Nel pacchetto mancano alcuni file del progetto.');
    return entries.get(name);
  };
  const json = async name => JSON.parse(await find(name).text());
  const manifest = await json(manifestName);
  if (manifest?.format !== 'borin-rilievo' || manifest.version !== 1 || !Array.isArray(manifest.items) ||
      typeof manifest.name !== 'string' || !manifest.name.trim()) throw new Error('Pacchetto di progetto non valido.');
  const items = [];
  for (const item of manifest.items) {
    if (item?.kind === 'plan') {
      items.push({ kind: 'plan', document: validatePlan(await json(item.path)) });
    } else if (item?.kind === 'photo' && typeof item.name === 'string') {
      const strokes = await json(item.annotation);
      if (!Array.isArray(strokes) || !strokes.every(validStroke)) throw new Error('Annotazioni foto non valide.');
      const original = find(item.original);
      const type = typeof item.mime === 'string' && item.mime.startsWith('image/') ? item.mime : '';
      items.push({ kind: 'photo', name: item.name.slice(0, 120), original: original.slice(0, original.size, type), strokes });
    } else if (item?.kind === 'video' && typeof item.name === 'string') {
      const original = find(item.original);
      const type = typeof item.mime === 'string' && item.mime.startsWith('video/') ? item.mime : '';
      items.push({ kind: 'video', name: item.name.slice(0, 120), original: original.slice(0, original.size, type) });
    } else {
      throw new Error('Tipo di elemento non riconosciuto.');
    }
  }
  return { name: manifest.name.trim().slice(0, 60), items };
}
