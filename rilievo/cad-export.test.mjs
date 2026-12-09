import assert from 'node:assert/strict';
import test from 'node:test';
import { addObstacle, addOpening, addWall, createProject, measureWall, setRoomHeight } from './geometry.mjs';
import { exportSurveyArchive } from './cad-export.mjs';
import { exportCollection, importCollection } from './collection-archive.mjs';

const decoder = new TextDecoder();

async function zipEntries(blob) {
  const zip = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(zip.buffer);
  const files = new Map();
  let offset = 0;
  while (view.getUint32(offset, true) === 0x04034b50) {
    assert.equal(view.getUint16(offset + 8, true), 0);
    const length = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const dataStart = offset + 30 + nameLength + view.getUint16(offset + 28, true);
    files.set(decoder.decode(zip.slice(offset + 30, offset + 30 + nameLength)), zip.slice(dataStart, dataStart + length));
    offset = dataStart + length;
  }
  assert.equal(view.getUint32(offset, true), 0x02014b50);
  assert.equal(view.getUint32(zip.length - 22, true), 0x06054b50);
  assert.equal(view.getUint32(zip.length - 6, true), offset);
  return files;
}

function fixture() {
  const project = createProject();
  const a = { x: 0, y: 0 };
  const b = { x: 6, y: 0 };
  const c = { x: 6, y: 4 };
  const d = { x: 0, y: 4 };
  const wall = addWall(project, a, b);
  addWall(project, b, c);
  addWall(project, c, d);
  addWall(project, d, a);
  measureWall(project, wall.id, 6);
  addOpening(project, 'door', wall.id, { x: 1.5, y: 0 });
  addOpening(project, 'window', wall.id, { x: 4.5, y: 0 });
  addObstacle(project, 'circle', { x: 2, y: 2 }, { x: 2.4, y: 2 });
  addObstacle(project, 'rect', { x: 4, y: 2 }, { x: 5, y: 3 });
  setRoomHeight(project, 2.8);
  return project;
}

test('a project ZIP restores its plan, original photo, annotations and original video', async () => {
  const document = { name: 'Piano terra', project: fixture(), settings: { theme: 'dark' } };
  const strokes = [{ tool: 'pencil', width: 0.02, opacity: 0.8, color: '#ff0011',
    points: [{ x: 0.2, y: 0.3, pressure: 0.5 }] }];
  strokes.push({ tool: 'dimension', meters: 1.275, points: [{ x: 0.2, y: 0.3 }, { x: 0.7, y: 0.6 }] });
  const photo = { kind: 'photo', name: 'Parete.jpg', original: new Blob(['originale'], { type: 'image/jpeg' }), strokes };
  const clip = new Uint8Array(1024 * 1024 + 19).map((_, index) => index % 251);
  const video = { kind: 'video', name: 'Panoramica', original: new Blob([clip], { type: 'video/quicktime' }) };
  const blob = await exportCollection({ name: 'San Montana' }, [{ kind: 'plan', document }, photo, video], {
    dwg: async () => () => new TextEncoder().encode('AC1027'),
    renderPhoto: async () => new Blob(['anteprima'], { type: 'image/jpeg' })
  });
  const files = await zipEntries(blob);
  assert.ok(files.has('Planimetrie/001-piano-terra/piano-terra.dwg'));
  assert.ok(files.has('Planimetrie/001-piano-terra/piano-terra.pdf'));
  assert.ok(files.has('Foto/002/Annotata.jpg'));
  assert.deepEqual(files.get('Video/003/Originale.mov'), clip);
  const restored = await importCollection(blob, value => value);
  assert.equal(restored.name, 'San Montana');
  assert.deepEqual(restored.items[0].document, document);
  assert.deepEqual(restored.items[1].strokes, strokes);
  assert.equal(restored.items[1].original.type, 'image/jpeg');
  assert.equal(await restored.items[1].original.text(), 'originale');
  assert.equal(restored.items[2].name, 'Panoramica');
  assert.equal(restored.items[2].original.type, 'video/quicktime');
  assert.deepEqual(new Uint8Array(await restored.items[2].original.arrayBuffer()), clip);
});

test('exports two correctly named and typed offline files', async () => {
  const archive = exportSurveyArchive(fixture(), 'Caffè (piano terra)');
  assert.equal(archive.cadFormat, 'DXF');
  assert.equal(archive.name, 'caffe-piano-terra.zip');
  assert.equal(archive.blob.type, 'application/zip');
  const files = await zipEntries(archive.blob);
  assert.deepEqual([...files.keys()], archive.files);

  const pdf = decoder.decode(files.get('caffe-piano-terra.pdf'));
  assert.match(pdf, /^%PDF-1\.4/);
  assert.match(pdf, /H stanza: 2,80 m/);
  assert.match(pdf, /Superficie: 24,00 m/);
  assert.match(pdf, /Prima \(m\\\)|Prima \\\(m\\\)/);
  assert.match(pdf, /\(Finestra\)/);
  assert.match(pdf, /\(Porta\)/);
  const xref = Number(pdf.match(/startxref\n(\d+)\n/)[1]);
  assert.equal(pdf.slice(xref, xref + 4), 'xref');
  for (const [index, [, position]] of [...pdf.matchAll(/^(\d{10}) 00000 n $/gm)].entries()) {
    assert.equal(pdf.slice(Number(position)).startsWith((index + 1) + ' 0 obj\n'), true);
  }

  const dxf = decoder.decode(files.get('caffe-piano-terra.dxf'));
  assert.match(dxf, /\$INSUNITS\r\n70\r\n6/);
  assert.match(dxf, /\r\nCIRCLE\r\n100\r\nAcDbEntity\r\n8\r\nINGOMBRI\r\n/);
  assert.match(dxf, /\r\nTEXT\r\n100\r\nAcDbEntity\r\n8\r\nQUOTE\r\n/);
  assert.match(dxf, /\r\nLINE\r\n100\r\nAcDbEntity\r\n8\r\nAPERTURE\r\n/);
  assert.match(dxf, /H stanza: 2,80 m/);
  assert.match(dxf, /\r\n0\r\nEOF\r\n$/);
});

test('empty projects still produce a valid two-file archive', async () => {
  const files = await zipEntries(exportSurveyArchive(createProject(), '   ').blob);
  const pdf = decoder.decode(files.get('rilievo.pdf'));
  assert.match(pdf, /Nessuna geometria tracciata/);
  assert.ok(files.has('rilievo.dxf'));
  assert.doesNotMatch(pdf, /(?:NaN|Infinity)/);
});
