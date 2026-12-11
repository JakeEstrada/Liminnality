const test = require('node:test');
const assert = require('node:assert/strict');
const { getPayPeriodForDate } = require('../src/services/rfidWeekHours');

test('Daniel’s pay week is Saturday through Friday', () => {
  // Noon Pacific on Friday, Dec 11, 2026.
  const period = getPayPeriodForDate(new Date('2026-12-11T20:00:00Z'), 'daniel');
  assert.equal(period.id, '2026-12-05');
  assert.deepEqual(period.days, [
    'Saturday',
    'Sunday',
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
  ]);
});
