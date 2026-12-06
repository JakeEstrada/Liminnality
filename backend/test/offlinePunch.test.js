const test = require('node:test');
const assert = require('node:assert/strict');
const RfidPunchEvent = require('../src/models/RfidPunchEvent');
const RfidScan = require('../src/models/RfidScan');
const { clockTokensForInstants, shopDayName } = require('../src/services/rfidWeekHours');
const {
  applyKioskPunch,
  createMemoryRepository,
  directoryFromRegistries,
  pinVerifier,
  planKioskPunch,
} = require('../src/services/kioskPunch');

const RECEIVED_AT = '2026-12-05T20:00:00.000Z';
const CLOCK_IN = '2026-12-04T09:00:00-08:00';
const CLOCK_OUT = '2026-12-04T16:10:00-08:00';
const KIOSK_ID = '11111111-1111-4111-8111-111111111111';

function punch(eventId, capturedAt, captureSeq, extra = {}) {
  return {
    eventId,
    kioskId: KIOSK_ID,
    deviceLabel: 'shop-kiosk',
    employeeKey: 'ryan',
    displayName: 'Ryan',
    uid: '142-1-4-200-91',
    capturedAt,
    captureSeq,
    action: '',
    source: 'raspberry-pi',
    rejection: '',
    ...extra,
  };
}

test('pin directory verifier matches the kiosk and does not return the PIN', () => {
  const directory = directoryFromRegistries({
    tags: [{ uid: '142-1-4-200-91', displayName: 'Ryan' }],
    pins: [{ pin: '2468', displayName: 'Ryan' }],
    apiKey: 'test-key',
  });
  assert.equal(pinVerifier('2468', 'test-key'), 'b0ab62ab67d94374e56a6bdad64aa1c250a5833a20ebe2bbb6a92341e540285e');
  assert.equal(directory.pins[0].verifier, pinVerifier('2468', 'test-key'));
  assert.equal(JSON.stringify(directory).includes('2468'), false);
  assert.equal(Object.hasOwn(directory.pins[0], 'pin'), false);
});

test('kiosk event id is unique per kiosk in the database schema', () => {
  const eventIndex = RfidPunchEvent.schema.indexes().find((entry) => {
    const [spec, options] = entry;
    return options && options.unique && spec.tenantId === 1 && spec.kioskId === 1 && spec.eventId === 1;
  });
  assert.ok(eventIndex, 'RfidPunchEvent is missing the unique kiosk/event index');

  const scanIndex = RfidScan.schema.indexes().find((entry) => {
    const [spec, options] = entry;
    return options && options.unique && spec.tenantId === 1 && spec.kioskId === 1 && spec.eventId === 1;
  });
  assert.ok(scanIndex, 'RfidScan is missing the unique kiosk/event index');
  assert.ok(scanIndex[1].partialFilterExpression);
});

test('a clock-in and clock-out from one outage keep capture order and original times', async () => {
  const repo = createMemoryRepository();
  const clockIn = await applyKioskPunch(punch('event-in-0001', CLOCK_IN, 1), repo, { now: RECEIVED_AT });
  const clockOut = await applyKioskPunch(punch('event-out-0002', CLOCK_OUT, 2), repo, { now: RECEIVED_AT });

  assert.equal(clockIn.outcome, 'applied');
  assert.equal(clockIn.action, 'in');
  assert.equal(clockOut.outcome, 'applied');
  assert.equal(clockOut.action, 'out');
  assert.equal(repo.state.scans.length, 2);
  assert.equal(new Date(repo.state.scans[0].scannedAt).toISOString(), new Date(CLOCK_IN).toISOString());
  assert.equal(new Date(repo.state.scans[1].scannedAt).toISOString(), new Date(CLOCK_OUT).toISOString());
  assert.notEqual(new Date(repo.state.scans[0].receivedAt).toISOString(), new Date(CLOCK_IN).toISOString());
  assert.deepEqual(
    clockTokensForInstants(repo.state.scans.map((scan) => scan.scannedAt)),
    { in: '900', out: '1610' },
  );
});

test('a dropped response retries the same clock-in without clocking the employee out', async () => {
  const repo = createMemoryRepository();
  const event = punch('event-in-drop1', CLOCK_IN, 1);
  const first = await applyKioskPunch(event, repo, { now: RECEIVED_AT });
  assert.equal(first.action, 'in');
  assert.equal(first.clock.out, '0');

  const replay = await applyKioskPunch(event, repo, { now: '2026-12-05T21:00:00.000Z' });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.action, 'in');
  assert.equal(replay.outcome, 'applied');
  assert.equal(replay.clock.out, '0');
  assert.equal(repo.state.scans.length, 1);
  assert.equal(new Date(repo.state.scans[0].scannedAt).toISOString(), new Date(CLOCK_IN).toISOString());
  assert.equal(new Date(repo.state.scans[0].receivedAt).toISOString(), new Date(RECEIVED_AT).toISOString());
  assert.deepEqual(clockTokensForInstants([repo.state.scans[0].scannedAt]), { in: '900', out: '0' });
});

test('a manager correction is preserved when an offline punch is replayed', async () => {
  const dayName = shopDayName(CLOCK_IN, 'ryan');
  assert.equal(dayName, 'Friday');
  const workHours = [{ day: 'Friday', in: '800', out: '1500', breaks: '0', note: 'manager edit' }];
  const repo = createMemoryRepository({
    manualByDay: { Friday: { in: true, out: true } },
    workHours,
  });
  const event = punch('event-review-01', CLOCK_IN, 1);

  const first = await applyKioskPunch(event, repo, { now: RECEIVED_AT });
  const replay = await applyKioskPunch(event, repo, { now: RECEIVED_AT });

  assert.equal(first.outcome, 'needs_review');
  assert.equal(first.action, null);
  assert.match(first.reason, /manager/i);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.outcome, 'needs_review');
  assert.equal(repo.state.scans.length, 0);
  assert.deepEqual(repo.state.workHours, workHours);
});

test('an older offline punch does not rewrite a punch another kiosk already saved', () => {
  const plan = planKioskPunch({
    capturedAt: '2026-12-04T08:00:00-08:00',
    action: '',
    scans: [{ scannedAt: '2026-12-04T08:05:00-08:00', displayName: 'Ryan', uid: '142-1-4-200-91' }],
    manual: null,
  });
  assert.equal(plan.outcome, 'needs_review');
  assert.match(plan.reason, /kept for review/);
});
