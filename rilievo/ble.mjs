const serviceUuid = '00005301-0000-0041-5253-534f46540000';
const characteristicUuid = '00004301-0000-0041-5253-534f46540000';
// PLR 50 C AutoSyncEnable, previously verified on the survey meter.
const autoSyncEnable = new Uint8Array([0xc0, 0x55, 0x02, 0x01, 0x00, 0x1a]);
const devicePreferenceKey = 'borin-rilievo-bosch-device';
const recoveryDelays = [0, 500, 1400, 3000, 5000];
const connectionTimeout = 8000;

class BluetoothTimeout extends Error {
  constructor() {
    super('Il Bosch non ha risposto in tempo.');
  }
}

function waitForBluetooth(operation, signal, timeout = connectionTimeout) {
  let cleanup;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error('Connessione annullata.'));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    const timer = timeout && setTimeout(() => reject(new BluetoothTimeout()), timeout);
    cleanup = () => {
      if (timer) clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    };
    Promise.resolve(operation()).then(resolve, reject);
  }).finally(() => {
    cleanup?.();
  });
}

function disconnectGatt(device, connecting = false) {
  if (!device?.gatt || (!connecting && !device.gatt.connected)) return;
  try {
    device.gatt.disconnect();
  } catch {
    // The browser may already have discarded the native GATT connection.
  }
}

export function decodeBoschDistance(value) {
  // The lower two mode bits describe the reference edge.
  if (!value || value.byteLength !== 20 || value.getUint8(0) !== 0xc0 ||
      value.getUint8(1) !== 0x55 || value.getUint8(2) !== 0x10 ||
      (value.getUint8(3) >> 2) !== 1) return null;

  const meters = value.getFloat32(7, true);
  return Number.isFinite(meters) && meters >= 0 ? meters : null;
}

export function createBoschConnection({
  onState = () => {},
  onMeasurement = () => {},
  bluetooth = globalThis.navigator?.bluetooth,
  secureContext = globalThis.isSecureContext,
  document = globalThis.document
} = {}) {
  const supported = Boolean(secureContext && typeof bluetooth?.requestDevice === 'function');
  let state = supported
    ? { phase: 'idle', message: 'Bosch scollegato.', deviceName: '' }
    : { phase: 'unavailable', message: 'Per usare il laser su iPad, apri questa pagina HTTPS in Bluefy.', deviceName: '' };
  let activeSession = null;
  let preferredDevice = null;
  let recovery = null;
  let suspended = false;
  let adapterWentOff = false;
  let useChooserNext = false;
  let started = false;
  let userAction = 0;

  function report(phase, message) {
    state = { phase, message, deviceName: activeSession?.deviceName || '' };
    onState(state);
  }

  function closeSession(session) {
    if (activeSession !== session) return;
    activeSession = null;
    session.controller.abort();
    session.characteristic?.removeEventListener('characteristicvaluechanged', session.onValue);
    session.device?.removeEventListener('gattserverdisconnected', session.onDisconnect);
    disconnectGatt(session.device, session.connectingGatt);
  }

  function stopRecovery() {
    if (recovery && recovery.timer !== null) clearTimeout(recovery.timer);
    recovery?.controller.abort();
    recovery = null;
  }

  async function previouslyAuthorizedDevice(signal) {
    if (typeof bluetooth.getDevices !== 'function') return null;
    let devices;
    try {
      devices = await waitForBluetooth(() => bluetooth.getDevices(), signal);
    } catch {
      // Some browsers expose the API without implementing persistent permissions.
      return null;
    }
    if (!Array.isArray(devices)) return null;

    let selectedId;
    try {
      selectedId = globalThis.localStorage?.getItem(devicePreferenceKey);
    } catch {
      // Silent connection still works when just one Bosch PLR is authorized.
    }
    if (selectedId) {
      const selected = devices.find(device => device.id === selectedId);
      if (selected) return selected;
    }
    const candidates = devices.filter(device => /^Bosch[\s-]+PLR/i.test(device.name || ''));
    return candidates.length === 1 ? candidates[0] : null;
  }

  function scheduleRecovery() {
    if (!recovery || recovery.running || recovery.timer !== null || activeSession || adapterWentOff) return;
    if (document?.visibilityState === 'hidden') return;
    const cycle = recovery;
    const delay = recoveryDelays[Math.min(cycle.attempts, recoveryDelays.length - 1)];
    cycle.timer = setTimeout(() => recover(cycle), delay);
  }

  function beginRecovery() {
    if (!supported || suspended || adapterWentOff || recovery || activeSession ||
        document?.visibilityState === 'hidden') return;
    if (!preferredDevice && typeof bluetooth.getDevices !== 'function') return;
    recovery = { attempts: 0, timer: null, running: false, device: preferredDevice, controller: new AbortController() };
    scheduleRecovery();
  }

  function wakeRecovery() {
    if (document?.visibilityState === 'hidden') return;
    if (activeSession?.gattReady && activeSession.device.gatt.connected === false) {
      activeSession.onDisconnect();
    }
    if (recovery && !recovery.running && !activeSession) {
      if (recovery.timer !== null) clearTimeout(recovery.timer);
      recovery.timer = null;
      recovery.attempts = 0;
      scheduleRecovery();
    } else {
      beginRecovery();
    }
  }

  async function recover(cycle) {
    if (recovery !== cycle) return;
    cycle.timer = null;
    if (adapterWentOff || document?.visibilityState === 'hidden') return;
    cycle.running = true;
    try {
      if (!cycle.device || cycle.attempts === recoveryDelays.length) {
        cycle.device = await previouslyAuthorizedDevice(cycle.controller.signal) || cycle.device;
      }
      if (recovery !== cycle) return;
      if (!cycle.device) {
        stopRecovery();
        return;
      }

      cycle.attempts = Math.min(cycle.attempts + 1, recoveryDelays.length);
      await openConnection(() => cycle.device, false);
      if (recovery !== cycle) return;
      if (activeSession) {
        stopRecovery();
      } else {
        report('reconnecting', 'In attesa del Bosch. Tocca Riseleziona per cercarlo di nuovo.');
      }
    } finally {
      cycle.running = false;
      scheduleRecovery();
    }
  }

  async function connectGatt(session, device) {
    session.connectingGatt = true;
    try {
      return await waitForBluetooth(async () => {
        const server = await device.gatt.connect();
        const currentDevice = activeSession?.device;
        const sameDevice = currentDevice === device || (device.id && currentDevice?.id === device.id);
        if (activeSession !== session && !sameDevice) disconnectGatt(device);
        return server;
      }, session.controller.signal);
    } finally {
      if (activeSession === session && session.device.gatt.connected) session.connectingGatt = false;
    }
  }

  async function openConnection(getDevice, manual, choosing = false) {
    const session = {
      device: null,
      deviceName: '',
      characteristic: null,
      controller: new AbortController(),
      choosing,
      connectingGatt: false,
      gattReady: false,
      onDisconnect(message = 'Bosch scollegato.') {
        if (activeSession !== session) return;
        closeSession(session);
        beginRecovery();
        const detail = typeof message === 'string' ? message : 'Bosch scollegato.';
        report(recovery ? 'reconnecting' : 'disconnected', recovery ? detail + ' Riconnessione in corso…' : detail);
      },
      onValue(event) {
        if (activeSession !== session || state.phase !== 'listening') return;
        const meters = decodeBoschDistance(event.target.value);
        if (meters !== null) onMeasurement({ meters, timestamp: Date.now() });
      }
    };
    activeSession = session;
    let step = 'Ricerca Bluetooth';
    const phase = manual ? 'connecting' : 'reconnecting';
    report(phase, choosing ? 'Seleziona il Bosch nell’elenco dei dispositivi.' : 'Connessione al Bosch in corso…');

    try {
      const { signal } = session.controller;
      const device = await waitForBluetooth(getDevice, signal, choosing ? 0 : connectionTimeout);
      if (activeSession !== session) return false;
      session.choosing = false;
      session.device = device;
      session.deviceName = device.name || 'Bosch BLE';
      device.addEventListener('gattserverdisconnected', session.onDisconnect);

      step = 'Connessione Bluetooth';
      report(phase, 'Connessione a ' + session.deviceName + '…');
      const server = await connectGatt(session, device);
      if (activeSession !== session) return false;
      session.gattReady = true;
      step = 'Ricerca del servizio Bosch';
      const service = await waitForBluetooth(() => server.getPrimaryService(serviceUuid), signal);
      if (activeSession !== session) return false;
      step = 'Ricerca della caratteristica Bosch';
      const characteristic = await waitForBluetooth(() => service.getCharacteristic(characteristicUuid), signal);
      if (activeSession !== session) return false;
      session.characteristic = characteristic;
      characteristic.addEventListener('characteristicvaluechanged', session.onValue);

      step = 'Attivazione delle indicazioni';
      await waitForBluetooth(() => characteristic.startNotifications(), signal);
      if (activeSession !== session) return false;
      preferredDevice = device;
      if (device.id) {
        try {
          globalThis.localStorage?.setItem(devicePreferenceKey, device.id);
        } catch {
          // Reconnection within this page can still use the validated device.
        }
      }
      await enableSync(session);
      return activeSession === session;
    } catch (error) {
      if (activeSession === session) {
        closeSession(session);
        if (manual) {
          const message = error?.name === 'NotFoundError' && !session.device
            ? 'Nessun Bosch selezionato.'
            : step + ' · ' + (error?.message || String(error));
          report('idle', message + (error instanceof BluetoothTimeout ? ' Puoi selezionarlo di nuovo.' : ''));
        }
      }
      return false;
    } finally {
      scheduleRecovery();
    }
  }

  async function enableSync(session) {
    const characteristic = session.characteristic;
    report('enabling', 'Attivazione dell’invio automatico…');

    try {
      await waitForBluetooth(() => typeof characteristic.writeValueWithResponse === 'function'
        ? characteristic.writeValueWithResponse(autoSyncEnable)
        : characteristic.writeValue(autoSyncEnable), session.controller.signal);
      if (activeSession !== session) return false;
      report('listening', 'Bosch pronto a inviare le misure.');
      return true;
    } catch (error) {
      if (error instanceof BluetoothTimeout) {
        session.onDisconnect('Il Bosch non ha confermato l’invio automatico.');
      } else if (activeSession === session) {
        report('ready', 'Invio automatico · ' + (error?.message || String(error)));
      }
      return false;
    }
  }

  function chooseDevice() {
    return openConnection(() => bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: [serviceUuid]
    }), true, true);
  }

  return {
    supported,
    get state() { return state; },
    start() {
      if (!supported || started) return;
      started = true;
      bluetooth.addEventListener?.('availabilitychanged', event => {
        if (event.value === false) {
          adapterWentOff = true;
          stopRecovery();
          if (activeSession && !activeSession.choosing) {
            activeSession.onDisconnect('Bluetooth spento. Riattivalo per riconnettere il Bosch.');
          }
          return;
        }
        if (event.value === true) {
          if (adapterWentOff) suspended = false;
          adapterWentOff = false;
          wakeRecovery();
        }
      });
      document?.addEventListener('visibilitychange', wakeRecovery);
      globalThis.addEventListener?.('pageshow', wakeRecovery);
      globalThis.addEventListener?.('focus', wakeRecovery);
      beginRecovery();
    },
    connect() {
      if (!supported || activeSession) return Promise.resolve(false);
      const action = ++userAction;
      stopRecovery();
      suspended = false;
      if (preferredDevice && !useChooserNext) {
        return openConnection(() => preferredDevice, true).then(connected => {
          if (!connected && !activeSession && action === userAction) {
            useChooserNext = true;
            beginRecovery();
          }
          return connected;
        });
      }
      useChooserNext = false;
      return chooseDevice();
    },
    reselect() {
      if (!supported) return Promise.resolve(false);
      userAction += 1;
      stopRecovery();
      suspended = false;
      useChooserNext = false;
      if (activeSession) closeSession(activeSession);
      // Enter the browser's chooser in the same gesture, without awaiting GATT cleanup.
      return chooseDevice();
    },
    enableSync() {
      return activeSession && state.phase === 'ready'
        ? enableSync(activeSession)
        : Promise.resolve(false);
    },
    disconnect() {
      userAction += 1;
      suspended = true;
      adapterWentOff = false;
      stopRecovery();
      if (activeSession) closeSession(activeSession);
      report('disconnected', 'Bosch scollegato.');
    }
  };
}
