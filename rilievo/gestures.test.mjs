import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('a laser reading only changes the armed wall and a pinch cannot create a wall', async () => {
  class Element extends EventTarget {
    children = [];
    dataset = {};
    setAttribute() {}
    replaceChildren() { this.children = []; }
    append(...children) { this.children.push(...children); }
    click() { if (!this.disabled) this.dispatchEvent(new Event('click')); }
    focus() { document.activeElement = this; }
    showModal() { this.open = true; }
    close() { this.open = false; this.dispatchEvent(new Event('close')); }
    setPointerCapture() {}
    getBoundingClientRect() { return { left: 0, top: 0, right: 900, bottom: 680, width: 900, height: 680 }; }
    getContext() { return { measureText: text => ({ width: text.length * 7 }) }; }
  }
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const elements = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, new Element()]));
  const tools = new Map([...html.matchAll(/\bdata-tool="([^"]+)"/g)].map(([, tool]) =>
    [tool, Object.assign(new Element(), { dataset: { tool } })]));
  const element = id => elements.get(id);
  const doorOptions = [...html.matchAll(/data-hinge="([^"]+)" data-swing="([^"]+)"/g)].map(([, hinge, swing]) =>
    Object.assign(new Element(), { dataset: { hinge, swing } }));
  element('door-dialog').querySelectorAll = () => doorOptions;
  const quoteKeys = new Map([...html.matchAll(/data-quote-key="([^"]+)"/g)].map(([, quoteKey]) =>
    [quoteKey, Object.assign(new Element(), { dataset: { quoteKey } })]));
  element('quote-keypad').querySelectorAll = () => [...quoteKeys.values()];
  const characteristic = new Element();
  const device = Object.assign(new Element(), { name: 'Bosch PLR 50 C' });
  let writes = 0;
  characteristic.startNotifications = async () => {};
  characteristic.writeValueWithResponse = async data => {
    assert.deepEqual([...data], [192, 85, 2, 1, 0, 26]);
    writes++;
  };
  device.gatt = {
    connected: false,
    async connect() { this.connected = true; return this; },
    async getPrimaryService() { return { async getCharacteristic() { return characteristic; } }; },
    disconnect() { this.connected = false; }
  };
  let saved;
  globalThis.document = Object.assign(new Element(), {
    getElementById: element, querySelectorAll: () => [...tools.values()],
    createElement: () => new Element(), documentElement: new Element()
  });
  globalThis.window = Object.assign(new Element(), { matchMedia: () => ({ matches: true }) });
  globalThis.ResizeObserver = class { observe() {} };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.localStorage = { getItem: () => saved, setItem: (_, value) => { saved = value; } };
  globalThis.isSecureContext = true;
  Object.defineProperty(globalThis, 'navigator', { value: { bluetooth: { async requestDevice() { return device; } } } });
  await import('./app.mjs');

  const pointer = (type, x, y, id = 1, pointerType = 'pen') =>
    element('plan-canvas').dispatchEvent(Object.assign(new Event(type, { cancelable: true }),
      { pointerId: id, clientX: x, clientY: y, button: 0, pointerType }));
  const pencilTap = (control, withClick = false) => {
    control.dispatchEvent(Object.assign(new Event('pointerup', { cancelable: true }),
      { pointerType: 'pen', button: 0, clientX: 10, clientY: 10 }));
    if (withClick) control.dispatchEvent(Object.assign(new Event('click', { cancelable: true }),
      { pointerType: 'pen', detail: 1 }));
  };
  const reading = metres => {
    const data = new DataView(new ArrayBuffer(20));
    [0xc0, 0x55, 0x10, 0x06].forEach((value, offset) => data.setUint8(offset, value));
    data.setFloat32(7, metres, true);
    characteristic.value = data;
    characteristic.dispatchEvent(new Event('characteristicvaluechanged'));
  };
  const walls = () => JSON.parse(saved).project.walls;
  const tick = () => new Promise(resolve => setImmediate(resolve));

  pointer('pointerdown', 320, 180);
  pointer('pointerdown', 310, 170, 2, 'touch'); // Palm during the pen stroke.
  pointer('pointermove', 590, 185);
  pointer('pointerup', 590, 185);
  pointer('pointerup', 313, 171, 2, 'touch');
  assert.equal(walls().length, 1);
  assert.equal(walls()[0].measured, false);

  pencilTap(element('ble-connect'), true);
  await tick();
  element('ble-sync').click();
  await tick();
  reading(7);
  assert.equal(walls()[0].measured, false);
  tools.get('select').click();
  pointer('pointerdown', 440, 180);
  pointer('pointerup', 440, 180);
  assert.equal(element('quote-dialog').open, true);
  assert.equal(element('quote-arm').textContent, 'Annulla attesa');
  reading(4.5);
  reading(8);
  assert.equal(walls()[0].measurement, 4.5);
  assert.equal(element('quote-dialog').open, false);

  pointer('pointerdown', 440, 180);
  pointer('pointerup', 440, 180);
  assert.equal(element('quote-dialog').open, true);
  element('quote-cancel').click();
  reading(9);
  assert.equal(walls()[0].measurement, 4.5);
  assert.equal(writes, 1);

  const plan = () => JSON.parse(saved).project;
  const beforeMove = plan();
  tools.get('move').click();
  assert.equal(element('tool-hint').textContent, 'Tocca la nuova posizione.');
  pointer('pointerdown', 455, 205, 2, 'touch');
  pointer('pointerup', 455, 205, 2, 'touch');
  assert.equal(walls()[0].measurement, 4.5);
  assert.ok(plan().vertices[0].y > beforeMove.vertices[0].y);
  element('undo').click();
  assert.deepEqual(plan(), beforeMove);
  pointer('pointerdown', 455, 199, 2, 'touch');
  pointer('pointermove', 455, 234, 2, 'touch');
  pointer('pointerup', 455, 234, 2, 'touch');
  assert.equal(walls()[0].measurement, 4.5);
  assert.ok(plan().vertices[0].y > beforeMove.vertices[0].y);
  element('undo').click();
  assert.deepEqual(plan(), beforeMove);

  element('copy-shapes').dispatchEvent(Object.assign(new Event('pointerup', { cancelable: true }),
    { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 }));
  assert.equal(element('paste-shapes').disabled, false);
  element('paste-shapes').click();
  pointer('pointerdown', 455, 390, 2, 'touch');
  pointer('pointerup', 464, 390, 2, 'touch');
  assert.equal(walls().length, 2);
  assert.equal(walls()[1].measurement, 4.5);
  assert.notEqual(walls()[0].a, walls()[1].a);
  element('undo').click();
  assert.deepEqual(plan(), beforeMove);

  tools.get('door').click();
  pointer('pointerdown', 500, 180, 2, 'touch');
  pointer('pointerup', 500, 180, 2, 'touch');
  assert.equal(plan().openings.length, 1);
  element('dimension-list').children[0].click();
  reading(1);
  assert.equal(plan().openings[0].width, 1);
  pencilTap(element('door-swing'));
  assert.equal(element('door-dialog').open, true);
  pencilTap(doorOptions[3], true);
  assert.equal(plan().openings[0].hinge, 'end');
  assert.equal(plan().openings[0].swing, -1);
  pencilTap(element('dimension-list').children[1]);
  assert.equal(element('quote-label').textContent, 'Altezza porta (m)');
  reading(2.125);
  assert.equal(plan().openings[0].height, 2.125);
  const originalOffset = plan().openings[0].offset;
  pointer('pointerdown', 500, 180, 2, 'touch');
  pointer('pointermove', 550, 180, 2, 'touch');
  pointer('pointerup', 550, 180, 2, 'touch');
  assert.ok(plan().openings[0].offset > originalOffset);
  pointer('pointerdown', 370, 152, 2, 'touch');
  pointer('pointerup', 370, 152, 2, 'touch');
  assert.equal(element('quote-label').textContent, 'Spalletta iniziale (m)');
  reading(1.25);
  assert.equal(plan().openings[0].offset, 1.75);
  assert.equal(walls()[0].measurement, 4.5);

  tools.get('rectangle').click();
  pointer('pointerdown', 420, 260);
  pointer('pointermove', 530, 345);
  pointer('pointerup', 530, 345);
  assert.equal(plan().obstacles.length, 1);
  tools.get('select').click();
  pointer('pointerdown', 475, 437, 2, 'touch');
  pointer('pointerup', 475, 437, 2, 'touch');
  assert.equal(element('quote-title').textContent, 'Rettangolo');
  assert.equal(element('quote-label').textContent, 'Larghezza (m)');
  reading(1.5);
  assert.equal(plan().obstacles[0].width, 1.5);
  element('dimension-list').children[1].click();
  assert.equal(element('quote-label').textContent, 'Profondità (m)');
  if (element('quote-arm').textContent !== 'Annulla attesa') element('quote-arm').click();
  reading(0.625);
  assert.equal(plan().obstacles[0].depth, 0.625);
  const distanceToWall = element('dimension-list').children.find(button =>
    button.children[0]?.textContent === 'Distanza · alto');
  distanceToWall.click();
  reading(1);
  assert.equal(plan().obstacles[0].wallClearances[0].value, 1);
  assert.equal(plan().obstacles[0].depth, 0.625);
  const positionBeforeDrag = plan().obstacles[0].x;
  pointer('pointerdown', 475, 298, 2, 'touch');
  pointer('pointermove', 510, 298, 2, 'touch');
  pointer('pointerup', 510, 298, 2, 'touch');
  assert.ok(plan().obstacles[0].x > positionBeforeDrag);
  assert.equal(plan().obstacles[0].wallClearances[0].value, 1);

  pointer('pointerdown', 510, 298, 2, 'touch');
  await new Promise(resolve => setTimeout(resolve, 480));
  pointer('pointerup', 510, 298, 2, 'touch');
  element('copy-shapes').click();
  element('paste-shapes').click();
  pointer('pointerdown', 630, 400, 2, 'touch');
  pointer('pointerup', 630, 400, 2, 'touch');
  assert.equal(plan().obstacles.length, 2);
  assert.equal(plan().obstacles[1].width, plan().obstacles[0].width);
  assert.equal(plan().obstacles[1].wallClearances, undefined);
  tools.get('box-select').click();
  pointer('pointerdown', 750, 520, 2, 'touch');
  pointer('pointermove', 320, 240, 2, 'touch');
  pointer('pointerup', 320, 240, 2, 'touch');
  element('copy-shapes').click();
  element('paste-shapes').click();
  pointer('pointerdown', 240, 420);
  pointer('pointerup', 240, 420);
  const [a, b, copyA, copyB] = plan().obstacles;
  assert.equal(plan().obstacles.length, 4);
  assert.ok(Math.abs((b.x - a.x) - (copyB.x - copyA.x)) < 1e-8);
  assert.ok(Math.abs((b.y - a.y) - (copyB.y - copyA.y)) < 1e-8);
  element('undo').click();
  assert.equal(plan().obstacles.length, 2);
  element('undo').click();
  assert.equal(plan().obstacles.length, 1);
  tools.get('box-select').click();
  element('copy-shapes').click();
  assert.match(element('tool-hint').textContent, /da copiare/);
  pointer('pointerdown', 510, 298, 2, 'touch');
  pointer('pointerup', 510, 298, 2, 'touch');
  assert.equal(element('app-status').textContent, 'Elemento copiato. Tocca Incolla.');

  tools.get('wall').dispatchEvent(Object.assign(new Event('pointerup', { cancelable: true }),
    { pointerType: 'pen', button: 0, clientX: 10, clientY: 10 }));
  assert.match(element('tool-hint').textContent, /Traccia con Apple Pencil/);
  pointer('pointerdown', 440, 180);
  await new Promise(resolve => setTimeout(resolve, 480));
  pointer('pointerup', 440, 180);
  assert.equal(element('quote-dialog').open, false);
  assert.match(element('tool-hint').textContent, /Tocca una quota/);
  tools.get('wall').click();
  pointer('pointerdown', 360, 330, 2, 'touch');
  pointer('pointerdown', 540, 330, 3, 'touch');
  pointer('pointermove', 620, 330, 3, 'touch');
  pointer('pointerup', 360, 330, 2, 'touch');
  pointer('pointerdown', 300, 330, 4, 'touch');
  pointer('pointermove', 240, 330, 4, 'touch');
  pointer('pointerup', 620, 330, 3, 'touch');
  pointer('pointerup', 240, 330, 4, 'touch');
  assert.equal(walls().length, 1);

  pencilTap(element('room-height'));
  assert.equal(element('quote-value').readOnly, true);
  assert.equal(element('quote-value').inputMode, 'none');
  element('quote-arm').click();
  pencilTap(element('quote-keypad-toggle'), true);
  assert.equal(element('quote-keypad').hidden, false);
  for (const key of ['2', ',', '8', '4', 'back']) pencilTap(quoteKeys.get(key), true);
  assert.equal(element('quote-value').value, '2,8');
  reading(12);
  assert.equal(JSON.parse(saved).project.height, null);
  pencilTap(element('quote-apply'), true);
  assert.equal(JSON.parse(saved).project.height, 2.8);

  let exportedFile;
  navigator.canShare = ({ files }) => files.length === 1;
  navigator.share = async ({ files }) => { [exportedFile] = files; };
  pencilTap(element('project-open'));
  assert.equal(element('project-menu').open, true);
  pencilTap(element('export-project'), true);
  await tick();
  assert.match(exportedFile.name, /\.rilievo\.json$/);
  const beforeImport = JSON.parse(await exportedFile.text());
  pencilTap(element('theme-toggle'), true);
  assert.equal(document.documentElement.dataset.theme, 'light');
  assert.equal(JSON.parse(saved).settings.theme, 'light');
  element('theme-toggle').click();
  assert.equal(document.documentElement.dataset.theme, 'dark');
  pencilTap(element('room-name'));
  assert.equal(document.activeElement, element('room-name'));
  element('import-file').files = [exportedFile];
  element('import-file').dispatchEvent(new Event('change'));
  await tick();
  assert.deepEqual(JSON.parse(saved), beforeImport);
  assert.equal(element('app-status').textContent, 'Rilievo importato.');
});
