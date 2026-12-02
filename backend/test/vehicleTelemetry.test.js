const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTelemetry, vehicleLabel, isVehicleOnline } = require('../src/utils/vehicleTelemetry');

const sample = {
  device_id: 'sprinter-01',
  timestamp: '2026-12-02T20:49:37Z',
  latitude: 33.453529,
  longitude: -117.595322,
  speed_kmh: 0,
  altitude_m: 138,
  satellites: 12,
  gps_valid: true,
};

test('a current GPS fix is stored as a vehicle sample', () => {
  const parsed = parseTelemetry(sample);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.sample.deviceId, 'sprinter-01');
  assert.equal(parsed.sample.latitude, 33.453529);
  assert.equal(parsed.sample.longitude, -117.595322);
  assert.equal(parsed.sample.speedKmh, 0);
  assert.equal(parsed.sample.altitudeM, 138);
  assert.equal(parsed.sample.satellites, 12);
  assert.equal(parsed.sample.recordedAt.toISOString(), '2026-12-02T20:49:37.000Z');
});

test('speed and altitude may be null', () => {
  const parsed = parseTelemetry({ ...sample, speed_kmh: null, altitude_m: null });
  assert.equal(parsed.sample.speedKmh, null);
  assert.equal(parsed.sample.altitudeM, null);
});

test('a fix that is not valid is rejected', () => {
  assert.equal(parseTelemetry({ ...sample, gps_valid: false }).error, 'gps_valid must be true');
  assert.equal(parseTelemetry({ ...sample, latitude: 99 }).error, 'latitude is not valid');
  assert.equal(parseTelemetry({ ...sample, device_id: 'van"1' }).error, 'device_id is not valid');
  assert.equal(parseTelemetry({ ...sample, timestamp: 'noon' }).error, 'timestamp is not valid');
});

test('the sprinter device is labeled Sprinter', () => {
  assert.equal(vehicleLabel('sprinter-01'), 'Sprinter');
  assert.equal(vehicleLabel('truck-2'), 'truck-2');
});

test('a fix older than a minute is offline', () => {
  const now = Date.parse('2026-12-02T21:00:00Z');
  assert.equal(isVehicleOnline('2026-12-02T20:59:10Z', now), true);
  assert.equal(isVehicleOnline('2026-12-02T20:58:59Z', now), false);
  assert.equal(isVehicleOnline('not-a-time', now), false);
});
