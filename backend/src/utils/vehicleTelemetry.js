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
    },
  };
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
