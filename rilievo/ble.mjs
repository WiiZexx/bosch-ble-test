const serviceUuid = '00005301-0000-0041-5253-534f46540000';
const characteristicUuid = '00004301-0000-0041-5253-534f46540000';
// PLR 50 C AutoSyncEnable, previously verified on the survey meter.
const autoSyncEnable = new Uint8Array([0xc0, 0x55, 0x02, 0x01, 0x00, 0x1a]);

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
  secureContext = globalThis.isSecureContext
} = {}) {
  const supported = Boolean(secureContext && typeof bluetooth?.requestDevice === 'function');
  let state = supported
    ? { phase: 'idle', message: 'Bosch scollegato.', deviceName: '' }
    : { phase: 'unavailable', message: 'Per usare il laser su iPad, apri questa pagina HTTPS in Bluefy.', deviceName: '' };
  let activeSession = null;
  let openingConnection = false;

  function report(phase, message) {
    state = { phase, message, deviceName: activeSession?.deviceName || '' };
    onState(state);
  }

  function closeSession(session, message, phase = 'disconnected') {
    if (activeSession !== session) return;
    activeSession = null;
    session.characteristic?.removeEventListener('characteristicvaluechanged', session.onValue);
    session.device?.removeEventListener('gattserverdisconnected', session.onDisconnect);
    if (session.device?.gatt?.connected) session.device.gatt.disconnect();
    report(phase, message);
  }

  async function connect() {
    if (!supported || activeSession || openingConnection) return false;
    const session = {
      device: null,
      deviceName: '',
      characteristic: null,
      onDisconnect: () => closeSession(session, 'Il Bosch si è disconnesso.'),
      onValue(event) {
        if (activeSession !== session || state.phase !== 'listening') return;
        const meters = decodeBoschDistance(event.target.value);
        if (meters !== null) onMeasurement({ meters, timestamp: Date.now() });
      }
    };
    activeSession = session;
    openingConnection = true;
    let step = 'Ricerca Bluetooth';
    report('connecting', 'Seleziona il Bosch nell’elenco dei dispositivi.');

    try {
      const device = await bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: [serviceUuid] });
      if (activeSession !== session) return false;
      session.device = device;
      session.deviceName = device.name || 'Bosch BLE';
      device.addEventListener('gattserverdisconnected', session.onDisconnect);

      step = 'Connessione Bluetooth';
      report('connecting', 'Connessione a ' + session.deviceName + '…');
      const server = await device.gatt.connect();
      if (activeSession !== session) {
        if (device.gatt.connected) device.gatt.disconnect();
        return false;
      }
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
      report('ready', 'Bosch connesso. Attiva l’invio delle misure.');
      return true;
    } catch (error) {
      const message = error?.name === 'NotFoundError' && !session.device
        ? 'Nessun Bosch selezionato.'
        : step + ' · ' + (error?.message || String(error));
      closeSession(session, message, 'idle');
      return false;
    } finally {
      openingConnection = false;
    }
  }

  async function enableSync() {
    const session = activeSession;
    if (!session || state.phase !== 'ready') return false;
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
    connect,
    enableSync,
    disconnect() {
      if (activeSession) closeSession(activeSession, 'Bosch scollegato.');
    }
  };
}
