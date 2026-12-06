const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseTelemetry,
  vehicleLabel,
  isVehicleOnline,
  readingStorageKey,
  applyTelemetry,
  presentVehicle,
} = require('../src/utils/vehicleTelemetry');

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

function fixAt(timestamp, readingId, latitude) {
  const parsed = parseTelemetry({
    ...sample,
    timestamp,
    latitude,
    reading_id: readingId,
  });
  assert.equal(parsed.error, undefined);
  return parsed.sample;
}

test('a body without a reading id stays compatible', () => {
  const parsed = parseTelemetry(sample);
  assert.equal(parsed.sample.readingId, null);
  assert.equal(readingStorageKey(parsed.sample), `legacy-${parsed.sample.recordedAt.getTime()}`);
  assert.equal(parseTelemetry({ ...sample, reading_id: 'bad id' }).error, 'reading_id is not valid');
  const once = applyTelemetry({ history: [], position: null }, parsed.sample, new Date('2026-12-02T20:49:38Z'));
  const twice = applyTelemetry(once, parsed.sample, new Date('2026-12-02T20:49:40Z'));
  assert.equal(twice.duplicate, true);
  assert.equal(twice.history.length, 1);
  const moved = parseTelemetry({ ...sample, timestamp: '2026-12-02T20:49:52Z' });
  const third = applyTelemetry(twice, moved.sample, new Date('2026-12-02T20:49:53Z'));
  assert.equal(third.history.length, 2);
  assert.equal(third.position.latitude, sample.latitude);
});

test('fixes at 10:00, 10:02, then 10:01 keep history and the newer pin', () => {
  let state = { history: [], position: null };
  const received = [
    new Date('2026-12-05T18:00:05Z'),
    new Date('2026-12-05T18:02:05Z'),
    new Date('2026-12-05T18:03:05Z'),
  ];
  state = applyTelemetry(state, fixAt('2026-12-05T18:00:00Z', '0000000100000001', 33.1), received[0]);
  state = applyTelemetry(state, fixAt('2026-12-05T18:02:00Z', '0000000100000003', 33.3), received[1]);
  state = applyTelemetry(state, fixAt('2026-12-05T18:01:00Z', '0000000100000002', 33.2), received[2]);

  assert.deepEqual(
    state.history.map((row) => row.capturedAt.toISOString()),
    ['2026-12-05T18:00:00.000Z', '2026-12-05T18:01:00.000Z', '2026-12-05T18:02:00.000Z']
  );
  assert.equal(state.position.capturedAt.toISOString(), '2026-12-05T18:02:00.000Z');
  assert.equal(state.position.latitude, 33.3);
  assert.equal(state.position.readingId, '0000000100000003');
  assert.equal(state.position.lastContactAt.toISOString(), '2026-12-05T18:03:05.000Z');
  assert.equal(state.position.recordedAt.toISOString(), '2026-12-05T18:02:00.000Z');

  const shown = presentVehicle(state.position, state.history, Date.parse('2026-12-05T18:03:10Z'));
  assert.equal(new Date(shown.timestamp).toISOString(), '2026-12-05T18:02:00.000Z');
  assert.equal(shown.latitude, 33.3);
  assert.equal(shown.ageSeconds, 70);
  assert.equal(shown.contactAgeSeconds, 5);
  assert.deepEqual(
    state.history.map((row) => row.latitude),
    [33.1, 33.2, 33.3]
  );
});

test('a lost response retries the same reading once', () => {
  const sampleFix = fixAt('2026-12-05T18:00:00Z', '000000010000000a', 33.4);
  const first = applyTelemetry({ history: [], position: null }, sampleFix, new Date('2026-12-05T18:00:02Z'), {
    failPosition: true,
  });
  assert.equal(first.history.length, 1);
  assert.equal(first.position, null);
  assert.equal(first.duplicate, false);

  const retried = applyTelemetry(first, sampleFix, new Date('2026-12-05T18:00:09Z'));
  assert.equal(retried.duplicate, true);
  assert.equal(retried.history.length, 1);
  assert.equal(retried.history[0].readingId, '000000010000000a');
  assert.equal(retried.history[0].capturedAt.toISOString(), '2026-12-05T18:00:00.000Z');
  assert.equal(retried.position.latitude, 33.4);
  assert.equal(retried.position.lastContactAt.toISOString(), '2026-12-05T18:00:09.000Z');
  assert.equal(retried.position.capturedAt.toISOString(), '2026-12-05T18:00:00.000Z');
});

test('the same coordinates can be stored again with a new reading id', () => {
  const parked = { history: [], position: null };
  const first = applyTelemetry(parked, fixAt('2026-12-05T18:00:00Z', '0000000100000001', 33.5), new Date('2026-12-05T18:00:01Z'));
  const second = applyTelemetry(first, fixAt('2026-12-05T18:00:15Z', '0000000100000002', 33.5), new Date('2026-12-05T18:00:16Z'));
  assert.equal(second.history.length, 2);
  assert.equal(second.history[0].latitude, second.history[1].latitude);
  assert.equal(second.position.readingId, '0000000100000002');
});

test('equal capture times keep the greater reading id', () => {
  let state = { history: [], position: null };
  state = applyTelemetry(state, fixAt('2026-12-05T18:00:00Z', '0000000100000002', 33.6), new Date('2026-12-05T18:00:01Z'));
  state = applyTelemetry(state, fixAt('2026-12-05T18:00:00Z', '0000000100000001', 33.7), new Date('2026-12-05T18:00:02Z'));
  assert.equal(state.history.length, 2);
  assert.equal(state.position.readingId, '0000000100000002');
  assert.equal(state.position.latitude, 33.6);
  assert.equal(state.position.lastContactAt.toISOString(), '2026-12-05T18:00:02.000Z');
});

test('an older replay does not make the location look fresh', () => {
  const now = Date.parse('2026-12-05T18:20:00Z');
  const shown = presentVehicle(
    {
      deviceId: 'sprinter-01',
      latitude: 33.2,
      longitude: -117.6,
      readingId: '0000000100000009',
      capturedAt: new Date('2026-12-05T18:00:00Z'),
      recordedAt: new Date('2026-12-05T18:00:00Z'),
      lastContactAt: new Date('2026-12-05T18:19:50Z'),
    },
    [
      { latitude: 33.1, longitude: -117.6, timestamp: '2026-12-05T18:00:00Z', readingId: 'a' },
      { latitude: 33.1, longitude: -117.6, timestamp: '2026-12-05T18:00:15Z', readingId: 'b' },
    ],
    now
  );
  assert.ok(shown);
  assert.equal(shown.ageSeconds, 20 * 60);
  assert.equal(shown.contactAgeSeconds, 10);
  assert.equal(shown.trail.length, 2);
  assert.equal(shown.trail[0].latitude, shown.trail[1].latitude);
});

test('a quiet van drops off after a minute without contact', () => {
  const now = Date.parse('2026-12-05T18:20:00Z');
  const shown = presentVehicle(
    {
      deviceId: 'sprinter-01',
      latitude: 33.2,
      longitude: -117.6,
      capturedAt: new Date('2026-12-05T18:00:00Z'),
      recordedAt: new Date('2026-12-05T18:00:00Z'),
      lastContactAt: new Date('2026-12-05T18:18:00Z'),
    },
    [],
    now
  );
  assert.equal(shown, null);
});
