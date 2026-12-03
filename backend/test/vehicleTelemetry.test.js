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

test('engine readings are kept when the van sends them', () => {
  const parsed = parseTelemetry({
    ...sample,
    rpm: 850,
    coolant_c: 88,
    engine_load_pct: 23,
    throttle_pct: 0,
    fuel_level_pct: 64,
    intake_c: 32,
    oil_c: 90,
    fuel_rate_lph: 4.55,
    battery_v: 12.64,
    trouble_codes: 'P0401,P0300',
  });
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.sample.rpm, 850);
  assert.equal(parsed.sample.coolantC, 88);
  assert.equal(parsed.sample.engineLoadPct, 23);
  assert.equal(parsed.sample.throttlePct, 0);
  assert.equal(parsed.sample.fuelLevelPct, 64);
  assert.equal(parsed.sample.intakeC, 32);
  assert.equal(parsed.sample.oilC, 90);
  assert.equal(parsed.sample.fuelRateLph, 4.6);
  assert.equal(parsed.sample.batteryV, 12.6);
  assert.equal(parsed.sample.troubleCodes, 'P0401,P0300');
});

test('a gps fix without engine data still stores', () => {
  const parsed = parseTelemetry(sample);
  assert.equal(parsed.sample.rpm, null);
  assert.equal(parsed.sample.batteryV, null);
  assert.equal(parsed.sample.troubleCodes, null);
  const junk = parseTelemetry({ ...sample, rpm: 'fast', trouble_codes: 'not-a-code', battery_v: 40 });
  assert.equal(junk.error, undefined);
  assert.equal(junk.sample.rpm, null);
  assert.equal(junk.sample.troubleCodes, null);
  assert.equal(junk.sample.batteryV, null);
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
