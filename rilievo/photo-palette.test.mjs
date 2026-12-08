import assert from 'node:assert/strict';
import test from 'node:test';
import { createPhotoEditor } from './photo-editor.mjs';

test('a deliberate palette drag compacts then reopens at either side or the bottom, with a compact corner shortcut', async () => {
  class Control extends EventTarget {
    attrs = new Map();
    dataset = {};
    style = { setProperty() {} };
    clientWidth = 900;
    clientHeight = 650;
    setAttribute(name, value) { this.attrs.set(name, value); }
    getAttribute(name) { return this.attrs.get(name); }
    removeAttribute(name) { this.attrs.delete(name); }
    getBoundingClientRect() { return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight }; }
    showModal() { this.open = true; }
    setPointerCapture(id) { this.captured = id; }
  }
  const controls = new Map();
  function get(id) {
    if (!controls.has(id)) controls.set(id, new Control());
    return controls.get(id);
  }
  const pen = Object.assign(new Control(), { dataset: { brush: 'pen' }, textContent: 'Penna' });
  const palette = get('photo-palette');
  Object.defineProperties(palette, {
    offsetWidth: { get: () => palette.dataset.compact === 'true' ? 57 : palette.dataset.side === 'bottom' ? 460 : 104 },
    offsetHeight: { get: () => palette.dataset.compact === 'true' ? 52 : palette.dataset.side === 'bottom' ? 102 : 410 }
  });
  palette.getBoundingClientRect = () => {
    const transform = palette.style.transform?.match(/translate3d\(([-.\d]+)px, ([-.\d]+)px, 0\)/);
    return {
      left: (parseFloat(palette.style.left) || 0) + Number(transform?.[1] ?? 0),
      top: (parseFloat(palette.style.top) || 0) + Number(transform?.[2] ?? 0),
      width: palette.offsetWidth,
      height: palette.offsetHeight
    };
  };
  get('photo-tools').querySelectorAll = palette.querySelectorAll = () => [pen];
  get('photo-swatches').querySelectorAll = () => [];
  globalThis.document = { getElementById: get, createElement: () => new Control() };
  globalThis.Image = class {
    naturalWidth = 900;
    naturalHeight = 650;
    set src(_) { queueMicrotask(() => this.onload()); }
  };
  globalThis.ResizeObserver = class { observe() {} };
  globalThis.window = { matchMedia: () => ({ matches: true }) };
  globalThis.requestAnimationFrame = () => 1;
  const editor = createPhotoEditor({
    bindAction: (control, action) => control.addEventListener('click', action),
    persist: async () => {}, share() {}, laserState: () => 'idle', connectLaser() {}, openManualQuote() {}
  });
  await editor.open({ id: 'photo', original: new Blob(['image']), strokes: [] });
  const grip = get('photo-palette-grip');
  const pointer = (type, x, y) => grip.dispatchEvent(Object.assign(new Event(type, { cancelable: true }),
    { pointerId: 7, button: 0, clientX: x, clientY: y }));
  const start = () => {
    const box = palette.getBoundingClientRect();
    pointer('pointerdown', box.left + 20, box.top + 16);
    return box;
  };
  assert.equal(palette.dataset.side, 'right');
  const origin = start();
  pointer('pointerup', origin.left + 22, origin.top + 17);
  assert.equal(palette.dataset.compact, 'false');
  start();
  pointer('pointermove', 430, 560);
  assert.equal(grip.captured, 7);
  assert.equal(palette.dataset.compact, 'true');
  assert.equal(palette.dataset.dragging, 'true');
  pointer('pointercancel', 430, 560);
  assert.equal(palette.dataset.side, 'right');
  assert.equal(palette.dataset.compact, 'false');
  assert.equal(palette.dataset.dragging, undefined);

  start();
  pointer('pointermove', 450, 600);
  pointer('pointerup', 450, 616);
  assert.equal(palette.dataset.side, 'bottom');
  assert.equal(palette.dataset.compact, 'false');
  assert.equal(palette.style.top, '540px');

  start();
  pointer('pointerup', 30, 240);
  assert.equal(palette.dataset.side, 'left');
  assert.equal(palette.style.left, '8px');
  assert.equal(palette.dataset.compact, 'false');

  start();
  pointer('pointerup', 875, 36);
  assert.equal(palette.dataset.side, 'right');
  assert.equal(palette.dataset.compact, 'true');
  assert.equal(pen.getAttribute('aria-label'), 'Espandi palette · Penna');
  pen.dispatchEvent(new Event('click'));
  assert.equal(palette.dataset.compact, 'false');
  assert.equal(pen.getAttribute('aria-label'), undefined);

  grip.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'ArrowDown' }));
  assert.equal(palette.dataset.side, 'bottom');
  assert.equal(palette.dataset.compact, 'false');

  const animations = [];
  window.matchMedia = () => ({ matches: false });
  palette.animate = frames => {
    animations.push(frames);
    return { finished: new Promise(() => {}), cancel() {} };
  };
  start();
  pointer('pointermove', 300, 360);
  pointer('pointerup', 125, 300);
  assert.equal(palette.dataset.side, 'left');
  assert.equal(palette.dataset.compact, 'false');
  assert.equal(animations.length, 1, 'release and expansion use the same timeline');
  const [frames] = animations;
  assert.notEqual(frames[0].transform, frames.at(-1).transform);
  assert.notEqual(frames[0].clipPath, frames.at(-1).clipPath);
  assert.notEqual(frames[14].transform, frames.at(-1).transform);
  assert.notEqual(frames[14].clipPath, frames[0].clipPath);
});
