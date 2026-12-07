import assert from 'node:assert/strict';
import test from 'node:test';
import { createBoschConnection, decodeBoschDistance } from './ble.mjs';

const serviceUuid = '00005301-0000-0041-5253-534f46540000';
const characteristicUuid = '00004301-0000-0041-5253-534f46540000';
const verifiedPayload = [0xc0, 0x55, 0x02, 0x01, 0x00, 0x1a];
const captured = [
  ['C055100604170BA145463F0000000000000000B6', 0.7745],
  ['C055100604180B7DAE823F0000000000000000AA', 1.02095],
  ['C055100604190BC1A8D2400000000000000000DA', 6.5831]
];

function frame(hex) {
  const bytes = Buffer.concat([new Uint8Array(2), Buffer.from(hex, 'hex')]);
  return new DataView(bytes.buffer, bytes.byteOffset + 2, bytes.byteLength - 2);
}

function fakeBosch({ authorized = true, legacy = false } = {}) {
  const bluetooth = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const device = Object.assign(new EventTarget(), { id: 'testing', name: 'Bosch PLR50C' });
  const characteristic = new EventTarget();
  const facts = { chooser: 0, connect: 0, subscribed: 0, writes: [], reachable: true, rejectWrite: false };
  characteristic.startNotifications = async () => ++facts.subscribed;
  characteristic[legacy ? 'writeValue' : 'writeValueWithResponse'] = async payload => {
    assert(facts.subscribed > 0);
    assert.equal(device.gatt.connected, true);
    facts.writes.push(Array.from(payload));
    if (facts.rejectWrite) throw Error('write rejected');
  };
  device.gatt = {
    connected: false,
    async connect() {
      facts.connect += 1;
      if (facts.stall) return new Promise(() => {});
      if (!facts.reachable) throw Error('Bosch out of range');
      this.connected = true;
      return this;
    },
    disconnect() { this.connected = false; },
    async getPrimaryService(uuid) {
      assert.equal(uuid, serviceUuid);
      return {
        async getCharacteristic(uuid) {
          assert.equal(uuid, characteristicUuid);
          return characteristic;
        }
      };
    }
  };
  bluetooth.requestDevice = async options => {
    facts.chooser += 1;
    assert.deepEqual(options, { acceptAllDevices: true, optionalServices: [serviceUuid] });
    return device;
  };
  if (authorized) bluetooth.getDevices = async () => [device];
  return {
    bluetooth,
    document,
    device,
    facts,
    drop() {
      device.gatt.connected = false;
      device.dispatchEvent(new Event('gattserverdisconnected'));
    },
    indicate(hex) {
      characteristic.value = frame(hex);
      characteristic.dispatchEvent(new Event('characteristicvaluechanged'));
    }
  };
}

async function advance(t, milliseconds) {
  t.mock.timers.tick(milliseconds);
  await new Promise(resolve => setImmediate(resolve));
}

test('decodes the three verified measurements, ignores unrelated and malformed frames', () => {
  for (const [hex, meters] of captured) {
    assert(Math.abs(decodeBoschDistance(frame(hex)) - meters) < 1e-6);
  }
  assert.equal(decodeBoschDistance(frame('00100200160B000000000000000000000000EA')), null);
  assert.equal(decodeBoschDistance(frame('C0551006')), null);
  assert.equal(decodeBoschDistance(frame('C055100A04170BA145463F0000000000000000B6')), null);
});

test('connects silently at startup using an already authorized Bosch and applies AutoSync once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { bluetooth, document, facts, indicate } = fakeBosch();
  const measured = [];
  const bosch = createBoschConnection({
    bluetooth, document, secureContext: true,
    onMeasurement: ({ meters }) => measured.push(meters)
  });
  bosch.start();
  await advance(t, 0);
  assert.equal(bosch.state.phase, 'listening');
  assert.equal(facts.chooser, 0);
  assert.equal(facts.connect, 1);
  assert.equal(facts.subscribed, 1);
  assert.deepEqual(facts.writes, [verifiedPayload]);
  indicate(captured[0][0]);
  assert.equal(measured.length, 1);
});

test('Bluefy without getDevices asks once, reconnects silently using the cached device, and honors manual disconnect', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { bluetooth, document, facts, drop } = fakeBosch({ authorized: false, legacy: true });
  const bosch = createBoschConnection({ bluetooth, document, secureContext: true });
  bosch.start();
  await advance(t, 0);
  assert.equal(bosch.state.phase, 'idle');
  assert.equal(await bosch.connect(), true);
  drop();
  assert.equal(bosch.state.phase, 'reconnecting');
  await advance(t, 0);
  assert.equal(bosch.state.phase, 'listening');
  assert.equal(facts.chooser, 1);
  assert.equal(facts.connect, 2);
  assert.deepEqual(facts.writes, [verifiedPayload, verifiedPayload]);

  drop();
  bosch.disconnect();
  document.dispatchEvent(new Event('visibilitychange'));
  bluetooth.dispatchEvent(Object.assign(new Event('availabilitychanged'), { value: true }));
  await advance(t, 10000);
  assert.equal(bosch.state.phase, 'disconnected');
  assert.equal(facts.connect, 2);
});

test('keeps waiting after repeated failures and reconnects even if the browser reports no adapter event', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { bluetooth, document, facts, drop } = fakeBosch();
  const bosch = createBoschConnection({ bluetooth, document, secureContext: true });
  bosch.start();
  await advance(t, 0);
  assert.equal(facts.connect, 1);
  facts.reachable = false;
  drop();
  for (const delay of [0, 500, 1400, 3000, 5000, 5000, 5000]) await advance(t, delay);
  assert.equal(bosch.state.phase, 'reconnecting');
  assert.ok(facts.connect > 5);
  assert.deepEqual(facts.writes, [verifiedPayload]);
  facts.reachable = true;
  await advance(t, 5000);
  assert.equal(bosch.state.phase, 'listening');
  assert.equal(facts.chooser, 0);
});

test('an adapter off/on cycle resumes a paused device immediately without a new chooser', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { bluetooth, document, facts } = fakeBosch({ authorized: false });
  const bosch = createBoschConnection({ bluetooth, document, secureContext: true });
  bosch.start();
  await bosch.connect();
  bosch.disconnect();
  for (const value of [false, true]) {
    bluetooth.dispatchEvent(Object.assign(new Event('availabilitychanged'), { value }));
  }
  await advance(t, 0);
  assert.equal(bosch.state.phase, 'listening');
  assert.equal(facts.chooser, 1);
  assert.deepEqual(facts.writes, [verifiedPayload, verifiedPayload]);
});

test('a stalled GATT connection times out and releases the next retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { bluetooth, document, facts, drop } = fakeBosch();
  const bosch = createBoschConnection({ bluetooth, document, secureContext: true });
  bosch.start();
  await advance(t, 0);
  facts.stall = true;
  drop();
  await advance(t, 0);
  assert.equal(facts.connect, 2);
  await advance(t, 8000);
  facts.stall = false;
  await advance(t, 500);
  assert.equal(bosch.state.phase, 'listening');
  assert.equal(facts.connect, 3);
  assert.equal(facts.chooser, 0);
});

test('AutoSync rejection keeps the channel open for manual retry', async () => {
  const { bluetooth, document, facts } = fakeBosch({ authorized: false });
  const bosch = createBoschConnection({ bluetooth, document, secureContext: true });
  facts.rejectWrite = true;
  assert.equal(await bosch.connect(), true);
  assert.equal(bosch.state.phase, 'ready');
  assert.match(bosch.state.message, /write rejected/);
  facts.rejectWrite = false;
  assert.equal(await bosch.enableSync(), true);
  assert.equal(bosch.state.phase, 'listening');
  assert.equal(facts.connect, 1);
  assert.deepEqual(facts.writes, [verifiedPayload, verifiedPayload]);
});
