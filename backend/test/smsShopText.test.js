const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSmsShopText, choosePunchInstant } = require('../src/utils/smsShopText');

test('clock-in times accept the shop text formats', () => {
  for (const body of ['in 634', 'in: 634', 'in: 6:34', 'in (634)', 'in (6:34)', 'in - 634', 'IN 6:34']) {
    const parsed = parseSmsShopText(body);
    assert.equal(parsed.type, 'punch');
    assert.equal(parsed.kind, 'in');
    assert.equal(parsed.hour, 6);
    assert.equal(parsed.minute, 34);
  }
});

test('clock-out before noon is the afternoon, and an extra digit is dropped', () => {
  const out = parseSmsShopText('out 234');
  assert.equal(out.hour, 14);
  assert.equal(out.minute, 34);

  const spelled = parseSmsShopText('out 2:34');
  assert.equal(spelled.hour, 14);
  assert.equal(spelled.minute, 34);

  const extra = parseSmsShopText('in 9934');
  assert.equal(extra.hour, 9);
  assert.equal(extra.minute, 34);

  const afternoon = parseSmsShopText('out 1430');
  assert.equal(afternoon.hour, 14);
  assert.equal(afternoon.minute, 30);

  assert.equal(parseSmsShopText('out 6:34 am').hour, 6);
  assert.equal(parseSmsShopText('in 6:34 pm').hour, 18);
});

test('a time that is still impossible is not punched', () => {
  assert.equal(parseSmsShopText('in 678').type, 'reject');
  assert.equal(parseSmsShopText('in later').type, 'reject');
  assert.equal(parseSmsShopText('in 9495550113').type, 'reject');
  assert.equal(parseSmsShopText('see you at 2'), null);
});

test('a clock-out can carry a no-lunch note', () => {
  assert.deepEqual(parseSmsShopText('Out no lunch'), { type: 'punch', kind: 'out' });
  const timed = parseSmsShopText('Out 2:30 and no lunch');
  assert.equal(timed.type, 'punch');
  assert.equal(timed.kind, 'out');
  assert.equal(timed.hour, 14);
  assert.equal(timed.minute, 30);
  const compact = parseSmsShopText('Out 230');
  assert.equal(compact.hour, 14);
  assert.equal(compact.minute, 30);
});

test('miles text is the number for the day', () => {
  assert.deepEqual(parseSmsShopText('Miles: 102'), { type: 'miles', miles: '102' });
  assert.deepEqual(parseSmsShopText('miles 12.5'), { type: 'miles', miles: '12.5' });
  assert.equal(parseSmsShopText('miles 1500').type, 'reject');
  assert.deepEqual(parseSmsShopText('in'), { type: 'punch', kind: 'in' });
  assert.deepEqual(parseSmsShopText(''), { type: 'punch', kind: 'punch' });
});

test('a future clock time can fall on the previous shop day', () => {
  const base = new Date('2026-11-30T08:10:00Z');
  const laterToday = new Date('2026-11-30T23:00:00Z');
  const lastNight = new Date('2026-11-30T07:00:00Z');
  assert.equal(choosePunchInstant(laterToday, lastNight, base), lastNight);

  const tooEarly = new Date('2026-11-29T12:00:00Z');
  assert.equal(choosePunchInstant(laterToday, tooEarly, base), null);

  const already = new Date('2026-11-30T07:34:00Z');
  assert.equal(choosePunchInstant(already, lastNight, base), already);
});
