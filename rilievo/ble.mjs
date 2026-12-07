const serviceUuid = '00005301-0000-0041-5253-534f46540000';
const characteristicUuid = '00004301-0000-0041-5253-534f46540000';
// PLR 50 C AutoSyncEnable, previously verified on the survey meter.
const autoSyncEnable = new Uint8Array([0xc0, 0x55, 0x02, 0x01, 0x00, 0x1a]);
const devicePreferenceKey = 'borin-rilievo-bosch-device';
const recoveryDelays = [0, 500, 1400, 3000, 5000];
const connectionTimeout = 8000;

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
  let openingConnection = false;
  let preferredDevice = null;
  let recovery = null;
  let suspended = false;
  let adapterWentOff = false;
  let useChooserNext = false;
  let started = false;

  function report(phase, message) {
    state = { phase, message, deviceName: activeSession?.deviceName || '' };
    onState(state);
  }

  function closeSession(session) {
    activeSession = null;
    session.characteristic?.removeEventListener('characteristicvaluechanged', session.onValue);
    session.device?.removeEventListener('gattserverdisconnected', session.onDisconnect);
    if (session.device?.gatt?.connected) session.device.gatt.disconnect();
  }

  function stopRecovery() {
    if (recovery && recovery.timer !== null) clearTimeout(recovery.timer);
    recovery = null;
  }

  async function previouslyAuthorizedDevice() {
    if (typeof bluetooth.getDevices !== 'function') return null;
    let devices;
    try {
      devices = await bluetooth.getDevices();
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
    if (!recovery || recovery.running || recovery.timer !== null || openingConnection) return;
    if (document?.visibilityState === 'hidden') return;
    const cycle = recovery;
    const delay = recoveryDelays[Math.min(cycle.attempts, recoveryDelays.length - 1)];
    cycle.timer = setTimeout(() => recover(cycle), delay);
  }

  function beginRecovery() {
    if (!supported || suspended || recovery || activeSession || document?.visibilityState === 'hidden') return;
    if (!preferredDevice && typeof bluetooth.getDevices !== 'function') return;
    recovery = { attempts: 0, timer: null, running: false, device: preferredDevice };
    scheduleRecovery();
  }

  function wakeRecovery() {
    if (document?.visibilityState === 'hidden') return;
    if (recovery && !recovery.running && !openingConnection) {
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
    if (document?.visibilityState === 'hidden') return;
    cycle.running = true;
    try {
      cycle.device ||= await previouslyAuthorizedDevice();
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
        report('reconnecting', 'In attesa del Bosch. Riaccendilo e lascia aperta la pagina.');
      }
    } finally {
      cycle.running = false;
      scheduleRecovery();
    }
  }

  async function connectGatt(session, device) {
    let timer;
    const pending = device.gatt.connect().then(server => {
      if (activeSession !== session && activeSession?.device !== device && device.gatt.connected) {
        device.gatt.disconnect();
      }
      return server;
    });
    try {
      return await Promise.race([pending, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Il Bosch non ha risposto in tempo.')), connectionTimeout);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function openConnection(getDevice, manual, knownDevice = false) {
    const session = {
      device: null,
      deviceName: '',
      characteristic: null,
      onDisconnect() {
        if (activeSession !== session) return;
        closeSession(session);
        beginRecovery();
        report(recovery ? 'reconnecting' : 'disconnected', recovery
          ? 'Bosch scollegato. Riconnessione in corso…'
          : 'Il Bosch si è disconnesso.');
      },
      onValue(event) {
        if (activeSession !== session || state.phase !== 'listening') return;
        const meters = decodeBoschDistance(event.target.value);
        if (meters !== null) onMeasurement({ meters, timestamp: Date.now() });
      }
    };
    activeSession = session;
    openingConnection = true;
    let step = 'Ricerca Bluetooth';
    const phase = manual ? 'connecting' : 'reconnecting';
    report(phase, manual && !knownDevice ? 'Seleziona il Bosch nell’elenco dei dispositivi.' : 'Riconnessione al Bosch in corso…');

    try {
      const device = await getDevice();
      if (activeSession !== session) return false;
      session.device = device;
      session.deviceName = device.name || 'Bosch BLE';
      device.addEventListener('gattserverdisconnected', session.onDisconnect);

      step = 'Connessione Bluetooth';
      report(phase, 'Connessione a ' + session.deviceName + '…');
      const server = await connectGatt(session, device);
      if (activeSession !== session) return false;
      step = 'Ricerca del servizio Bosch';
      const service = await server.getPrimaryService(serviceUuid);
      if (activeSession !== session) return false;
      step = 'Ricerca della caratteristica Bosch';
      const characteristic = await service.getCharacteristic(characteristicUuid);
      if (activeSession !== session) return false;
      session.characteristic = characteristic;
      characteristic.addEventListener('characteristicvaluechanged', session.onValue);

      step = 'Attivazione delle indicazioni';
      await characteristic.startNotifications();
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
          report('idle', message);
        }
      }
      return false;
    } finally {
      openingConnection = false;
      scheduleRecovery();
    }
  }

  async function enableSync(session) {
    const characteristic = session.characteristic;
    report('enabling', 'Attivazione dell’invio automatico…');

    try {
      if (typeof characteristic.writeValueWithResponse === 'function') {
        await characteristic.writeValueWithResponse(autoSyncEnable);
      } else {
        await characteristic.writeValue(autoSyncEnable);
      }
      if (activeSession !== session) return false;
      report('listening', 'Bosch pronto a inviare le misure.');
      return true;
    } catch (error) {
      if (activeSession === session) {
        report('ready', 'Invio automatico · ' + (error?.message || String(error)));
      }
      return false;
    }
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
          if (activeSession?.characteristic) activeSession.onDisconnect();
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
      if (!supported || activeSession || openingConnection) return Promise.resolve(false);
      stopRecovery();
      suspended = false;
      if (preferredDevice && !useChooserNext) {
        return openConnection(() => preferredDevice, true, true).then(connected => {
          useChooserNext = !connected;
          if (!connected && !suspended) beginRecovery();
          return connected;
        });
      }
      useChooserNext = false;
      return openConnection(() => bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: [serviceUuid]
      }), true);
    },
    enableSync() {
      return activeSession && state.phase === 'ready'
        ? enableSync(activeSession)
        : Promise.resolve(false);
    },
    disconnect() {
      suspended = true;
      adapterWentOff = false;
      stopRecovery();
      if (activeSession) closeSession(activeSession);
      report('disconnected', 'Bosch scollegato.');
    }
  };
}
