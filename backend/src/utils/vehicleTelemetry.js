function parseTelemetry(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Telemetry body is missing' };
  }

  const deviceId = String(body.device_id || '').trim();
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(deviceId)) {
    return { error: 'device_id is not valid' };
  }
  if (body.gps_valid !== true) {
    return { error: 'gps_valid must be true' };
  }

  const latitude = Number(body.latitude);
  const longitude = Number(body.longitude);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    return { error: 'latitude is not valid' };
  }
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    return { error: 'longitude is not valid' };
  }

  const recordedAt = new Date(body.timestamp);
  if (Number.isNaN(recordedAt.getTime())) {
    return { error: 'timestamp is not valid' };
  }

  let readingId = null;
  if (body.reading_id !== undefined && body.reading_id !== null && body.reading_id !== '') {
    const raw = String(body.reading_id).trim();
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(raw)) return { error: 'reading_id is not valid' };
    readingId = raw;
  }

  const speedKmh = body.speed_kmh === null || body.speed_kmh === undefined ? null : Number(body.speed_kmh);
  const altitudeM = body.altitude_m === null || body.altitude_m === undefined ? null : Number(body.altitude_m);
  const satellites = Number(body.satellites);
  if (speedKmh !== null && !Number.isFinite(speedKmh)) return { error: 'speed_kmh is not valid' };
  if (altitudeM !== null && !Number.isFinite(altitudeM)) return { error: 'altitude_m is not valid' };
  if (!Number.isInteger(satellites) || satellites < 1 || satellites > 99) {
    return { error: 'satellites is not valid' };
  }

  return {
    sample: {
      deviceId,
      latitude,
      longitude,
      speedKmh: speedKmh === null ? null : Math.round(speedKmh),
      altitudeM: altitudeM === null ? null : Math.round(altitudeM),
      satellites,
      recordedAt,
      readingId,
      rpm: optionalInt(body.rpm, 0, 8000),
      coolantC: optionalInt(body.coolant_c, -40, 200),
      engineLoadPct: optionalInt(body.engine_load_pct, 0, 100),
      throttlePct: optionalInt(body.throttle_pct, 0, 100),
      fuelLevelPct: optionalInt(body.fuel_level_pct, 0, 100),
      intakeC: optionalInt(body.intake_c, -40, 200),
      oilC: optionalInt(body.oil_c, -40, 250),
      fuelRateLph: optionalDecimal(body.fuel_rate_lph, 0, 80),
      batteryV: optionalDecimal(body.battery_v, 6, 18),
      troubleCodes: optionalCodes(body.trouble_codes),
    },
  };
}

function optionalInt(value, min, max) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) return null;
  return number;
}

function optionalDecimal(value, min, max) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) return null;
  return Math.round(number * 10) / 10;
}

function optionalCodes(value) {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value).trim().toUpperCase();
  if (!/^[PCBU][0-9A-F]{4}(?:,[PCBU][0-9A-F]{4}){0,7}$/.test(text)) return null;
  return text;
}

const VEHICLE_ONLINE_MS = 60 * 1000;

function vehicleLabel(deviceId) {
  if (String(deviceId || '').toLowerCase().startsWith('sprinter')) return 'Sprinter';
  return String(deviceId || 'Vehicle');
}

function isVehicleOnline(recordedAt, now = Date.now(), maxAgeMs = VEHICLE_ONLINE_MS) {
  const recorded = new Date(recordedAt).getTime();
  if (!Number.isFinite(recorded)) return false;
  const age = now - recorded;
  return age >= -5000 && age <= maxAgeMs;
}

// Firmware that does not send reading_id is idempotent per capture second.
// A different second stays a different reading, even at the same coordinates.
function readingStorageKey(sample) {
  if (sample && sample.readingId) return String(sample.readingId);
  return `legacy-${new Date(sample.recordedAt).getTime()}`;
}

// Newer capture time wins. Equal times use the greater reading id.
// A missing id ranks below any id. The same id and time does not replace.
function isNewerCapture(incoming, held) {
  const incomingMs = new Date(incoming.capturedAt).getTime();
  const heldMs = new Date(held && held.capturedAt).getTime();
  if (!Number.isFinite(heldMs)) return true;
  if (incomingMs > heldMs) return true;
  if (incomingMs < heldMs) return false;
  const incomingId = String((incoming && incoming.readingId) || '');
  const heldId = String((held && held.readingId) || '');
  if (!heldId && incomingId) return true;
  if (!incomingId) return false;
  return incomingId > heldId;
}

function applyTelemetry(state, sample, receivedAt = new Date(), options = {}) {
  const readingId = readingStorageKey(sample);
  const history = (state.history || []).slice();
  const duplicate = history.some((row) => row.deviceId === sample.deviceId && row.readingId === readingId);
  if (!duplicate) {
    history.push({
      deviceId: sample.deviceId,
      readingId,
      capturedAt: new Date(sample.recordedAt),
      receivedAt: new Date(receivedAt),
      latitude: sample.latitude,
      longitude: sample.longitude,
    });
  }
  history.sort((a, b) => {
    const delta = a.capturedAt.getTime() - b.capturedAt.getTime();
    if (delta) return delta;
    return String(a.readingId).localeCompare(String(b.readingId));
  });

  let position = state.position ? { ...state.position } : null;
  if (!options.failPosition) {
    const incoming = { capturedAt: sample.recordedAt, readingId };
    const held = position
      ? { capturedAt: position.capturedAt || position.recordedAt, readingId: position.readingId || '' }
      : null;
    if (!position || isNewerCapture(incoming, held)) {
      position = {
        deviceId: sample.deviceId,
        latitude: sample.latitude,
        longitude: sample.longitude,
        speedKmh: sample.speedKmh,
        altitudeM: sample.altitudeM,
        satellites: sample.satellites,
        rpm: sample.rpm,
        coolantC: sample.coolantC,
        engineLoadPct: sample.engineLoadPct,
        throttlePct: sample.throttlePct,
        fuelLevelPct: sample.fuelLevelPct,
        intakeC: sample.intakeC,
        oilC: sample.oilC,
        fuelRateLph: sample.fuelRateLph,
        batteryV: sample.batteryV,
        troubleCodes: sample.troubleCodes,
        readingId,
        capturedAt: new Date(sample.recordedAt),
        recordedAt: new Date(sample.recordedAt),
        receivedAt: new Date(receivedAt),
        lastContactAt: new Date(receivedAt),
      };
    } else {
      position = { ...position, lastContactAt: new Date(receivedAt) };
    }
  }

  return { history, position, duplicate, failedAfterHistory: Boolean(options.failPosition) };
}

function presentVehicle(row, trail = [], now = Date.now()) {
  const captured = row.capturedAt || row.recordedAt;
  const contact = row.lastContactAt || row.updatedAt || captured;
  if (!isVehicleOnline(contact, now)) return null;
  const capturedMs = new Date(captured).getTime();
  const contactMs = new Date(contact).getTime();
  return {
    deviceId: row.deviceId,
    label: vehicleLabel(row.deviceId),
    latitude: row.latitude,
    longitude: row.longitude,
    speedKmh: row.speedKmh ?? null,
    altitudeM: row.altitudeM ?? null,
    satellites: row.satellites ?? null,
    rpm: row.rpm ?? null,
    coolantC: row.coolantC ?? null,
    engineLoadPct: row.engineLoadPct ?? null,
    throttlePct: row.throttlePct ?? null,
    fuelLevelPct: row.fuelLevelPct ?? null,
    intakeC: row.intakeC ?? null,
    oilC: row.oilC ?? null,
    fuelRateLph: row.fuelRateLph ?? null,
    batteryV: row.batteryV ?? null,
    troubleCodes: row.troubleCodes ?? null,
    readingId: row.readingId || null,
    timestamp: captured,
    receivedAt: contact,
    ageSeconds: Math.max(0, Math.round((now - capturedMs) / 1000)),
    contactAgeSeconds: Math.max(0, Math.round((now - contactMs) / 1000)),
    trail,
  };
}

module.exports = {
  parseTelemetry,
  vehicleLabel,
  isVehicleOnline,
  VEHICLE_ONLINE_MS,
  readingStorageKey,
  isNewerCapture,
  applyTelemetry,
  presentVehicle,
};
