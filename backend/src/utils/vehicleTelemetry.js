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

module.exports = { parseTelemetry, vehicleLabel, isVehicleOnline, VEHICLE_ONLINE_MS };
