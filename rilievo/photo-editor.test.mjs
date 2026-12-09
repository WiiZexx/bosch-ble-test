import assert from 'node:assert/strict';
import test from 'node:test';
import { createPhotoEditor } from './photo-editor.mjs';

test('a photo dimension accepts only the next Bosch reading after A and B', async () => {
  class Control extends EventTarget {
    attrs = new Map();
    dataset = {};
    style = { setProperty() {} };
    clientWidth = 640;
    clientHeight = 480;
    offsetWidth = 100;
    offsetHeight = 420;
    setAttribute(name, value) { this.attrs.set(name, value); }
    getAttribute(name) { return this.attrs.get(name); }
    removeAttribute(name) { this.attrs.delete(name); }
    getBoundingClientRect() { return { left: 0, top: 0, right: 640, width: 640, height: 480 }; }
    getContext() { return { save() {}, restore() {}, measureText: text => ({ width: text.length * 6 }) }; }
    showModal() { this.open = true; }
    close() { this.open = false; this.dispatchEvent(new Event('close')); }
    setPointerCapture() {}
  }
  const controls = new Map();
  function get(id) {
    if (!controls.has(id)) controls.set(id, new Control());
    return controls.get(id);
  }
  const pen = Object.assign(new Control(), { dataset: { brush: 'pen' }, textContent: 'Penna' });
  const dimension = Object.assign(new Control(), { dataset: { brush: 'dimension' }, textContent: 'Quota laser' });
  get('photo-tools').querySelectorAll = get('photo-palette').querySelectorAll = () => [pen, dimension];
  get('photo-swatches').querySelectorAll = () => [];
  globalThis.document = { getElementById: get, createElement: () => new Control() };
  globalThis.Image = class {
    naturalWidth = 640;
    naturalHeight = 480;
    set src(_) { queueMicrotask(() => this.onload()); }
  };
  globalThis.ResizeObserver = class { observe() {} };
  globalThis.window = { matchMedia: () => ({ matches: true }) };
  globalThis.requestAnimationFrame = () => 1;
  const saved = [];
  let writeGate;
  let manual;
  let phase = 'idle';
  const editor = createPhotoEditor({
    bindAction: (control, action) => control.addEventListener('click', action),
    persist: async photo => { await writeGate; saved.push(structuredClone(photo.strokes)); },
    share() {},
    openManualQuote(value, apply, cancel) { manual = { value, apply, cancel }; },
    laserState: () => phase,
    connectLaser() { phase = 'listening'; editor.updateLaser(); }
  });
  const photo = { id: 'photo', original: new Blob(['image']), strokes: [] };
  await editor.open(photo);
  assert.equal(get('photo-color-control').dataset.chosen, 'false');
  get('photo-color').value = '#347daf';
  get('photo-color').dispatchEvent(new Event('input'));
  assert.equal(get('photo-color-control').dataset.chosen, 'true');
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const pointer = (type, x, y) => get('photo-canvas').dispatchEvent(Object.assign(new Event(type, { cancelable: true }),
    { pointerId: 1, pointerType: 'pen', button: 0, clientX: x, clientY: y }));
  const tap = (x, y) => { pointer('pointerdown', x, y); pointer('pointerup', x, y); };
  dimension.dispatchEvent(new Event('click'));
  assert.equal(get('photo-color-control').dataset.chosen, 'false');
  tap(100, 100);
  assert.equal(editor.receiveMeasurement(7), false);
  tap(300, 180);
  await tick();
  assert.equal(saved.at(-1)[0].meters, null);
  assert.equal(get('photo-laser').hidden, false);
  get('photo-laser').dispatchEvent(new Event('click'));
  assert.equal(get('photo-laser').hidden, true);
  assert.equal(editor.receiveMeasurement(1.275), true);
  assert.equal(editor.receiveMeasurement(9), false);
  await tick();
  assert.equal(saved.at(-1)[0].meters, 1.275);
  assert.deepEqual(saved.at(-1)[0].points.map(point => [point.x, point.y]), [[100 / 640, 100 / 480], [300 / 640, 180 / 480]]);
  tap(200, 122);
  get('photo-manual-quote').dispatchEvent(new Event('click'));
  assert.equal(manual.value, 1.275);
  assert.equal(editor.receiveMeasurement(7), false);
  manual.apply(2.345);
  await tick();
  assert.equal(saved.at(-1)[0].meters, 2.345);
  tap(200, 140);
  get('photo-manual-quote').dispatchEvent(new Event('click'));
  manual.cancel();
  assert.equal(editor.receiveMeasurement(2.5), true);
  await tick();
  assert.equal(saved.at(-1)[0].meters, 2.5);
  pen.dispatchEvent(new Event('click'));
  assert.equal(get('photo-color-control').dataset.chosen, 'true');
  assert.equal(get('photo-color').value, '#347daf');
  tap(200, 140);
  assert.equal(editor.receiveMeasurement(1.55), true);
  await tick();
  assert.equal(saved.at(-1)[0].meters, 1.55);
  assert.equal(saved.at(-1).length, 1);
  pointer('pointerdown', 200, 140);
  await new Promise(resolve => setTimeout(resolve, 475));
  pointer('pointerup', 200, 140);
  assert.match(get('photo-status').textContent, /Trascina A o B/);
  pointer('pointerdown', 106, 105);
  pointer('pointermove', 66, 115);
  pointer('pointerup', 66, 115);
  await tick();
  assert.equal(saved.at(-1)[0].meters, null);
  assert.ok(Math.abs(saved.at(-1)[0].points[0].x - 60 / 640) < 1e-10);
  assert.equal(saved.at(-1)[0].points[1].x, 300 / 640);
  let finishWrite;
  writeGate = new Promise(resolve => { finishWrite = resolve; });
  assert.equal(editor.receiveMeasurement(1.8), true);
  get('photo-close').dispatchEvent(new Event('click'));
  await tick();
  assert.equal(get('photo-editor').open, true);
  assert.equal(get('photo-close').disabled, true);
  finishWrite();
  await tick();
  assert.equal(get('photo-editor').open, false);
  assert.equal(saved.at(-1)[0].meters, 1.8);
  assert.equal(editor.receiveMeasurement(3), false);
  await editor.open({ ...photo, strokes: saved.at(-1) });
  assert.equal(get('photo-editor').open, true);
  assert.equal(get('photo-close').disabled, false);
});
