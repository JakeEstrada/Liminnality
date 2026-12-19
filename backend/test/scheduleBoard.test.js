const test = require('node:test');
const assert = require('node:assert/strict');
const {
  phoneKey,
  customerPhoneKeys,
  stageEnteredAt,
  scheduleFlags,
  chatTitleFromMessage,
  jobsMentioned,
  extractTextDrafts,
  stripDraftMarkers,
} = require('../src/utils/scheduleBoard');

const NOW = new Date('2026-12-18T20:00:00Z');
const daysAgo = (n) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);

test('phone keys keep the last ten digits', () => {
  assert.equal(phoneKey('+1 (949) 555-0101'), '9495550101');
  assert.equal(phoneKey('949.555.0101'), '9495550101');
  assert.equal(phoneKey('555-0101'), '');
  const keys = customerPhoneKeys(
    { primaryPhone: '949-555-0101', phones: ['(714) 555-0102'], contactPhones: [{ value: '+19495550101' }] },
    { jobContact: { phone: '714 555 0103' } },
  );
  assert.deepEqual([...keys].sort(), ['7145550102', '7145550103', '9495550101']);
});

test('stage age comes from the latest stage log', () => {
  const job = {
    updatedAt: daysAgo(1),
    notes: [
      { isStageChange: true, createdAt: daysAgo(30) },
      { isStageChange: true, createdAt: daysAgo(9) },
      { content: 'call back', createdAt: daysAgo(2) },
    ],
  };
  assert.equal(stageEnteredAt(job).getTime(), daysAgo(9).getTime());
  assert.equal(stageEnteredAt({ updatedAt: daysAgo(3) }).getTime(), daysAgo(3).getTime());
});

test('flags an unanswered customer text and a quiet job', () => {
  const job = {
    stage: 'READY_TO_SCHEDULE',
    floorPlansComplete: true,
    takeoffComplete: true,
    hardwareReady: true,
    notes: [{ isStageChange: true, createdAt: daysAgo(12) }],
  };
  const flags = scheduleFlags({
    job,
    lastInboundAt: daysAgo(20),
    lastOutboundAt: daysAgo(25),
    lastTouchAt: daysAgo(20),
    hasDate: false,
    now: NOW,
  });
  assert.ok(flags.some((flag) => /has no reply yet/.test(flag)));
  assert.ok(flags.includes('No texts or notes in 20 days'));
  assert.ok(flags.includes('Ready to schedule for 12 days with no upcoming install date'));
  assert.ok(!flags.some((flag) => /Shop to-do/.test(flag)));
});

test('flags open paperwork and an unpaid deposit before the job has a date', () => {
  const flags = scheduleFlags({
    job: {
      stage: 'JOB_PREP',
      floorPlansComplete: true,
      takeoffComplete: false,
      hardwareReady: false,
      paymentSchedule: { items: [{ dueType: 'deposit', status: 'pending' }] },
    },
    lastInboundAt: daysAgo(2),
    lastOutboundAt: daysAgo(1),
    lastTouchAt: daysAgo(1),
    hasDate: false,
    now: NOW,
  });
  assert.deepEqual(flags, ['Shop to-do, not for the customer: takeoff, hardware', 'Deposit not marked paid']);
});

test('installed jobs are not called quiet', () => {
  const flags = scheduleFlags({ job: { stage: 'INSTALLED' }, lastTouchAt: daysAgo(40), now: NOW });
  assert.deepEqual(flags, []);
});

test('chat titles come from the first message', () => {
  assert.equal(chatTitleFromMessage('  What is coming up?  '), 'What is coming up?');
  assert.equal(chatTitleFromMessage(''), 'New chat');
  const long = chatTitleFromMessage('Who is waiting on flooring and who said they would be ready next week for the install');
  assert.ok(long.endsWith('…'));
  assert.ok(long.length <= 61);
});

test('replies link back to the jobs they name', () => {
  const jobs = [
    { jobId: 'a'.repeat(24), customer: 'Maria Gonzalez', title: 'Gonzalez stairs' },
    { jobId: 'b'.repeat(24), customer: 'Tom Reed', title: 'Reed rail' },
    { jobId: 'c'.repeat(24), customer: 'Ann Reed', title: 'Reed Dana Point' },
    { jobId: 'd'.repeat(24), customer: 'Lee Park', title: 'Park' },
  ];
  const reply = '- Tom Reed is waiting on flooring.\n- Gonzalez said she is ready next week.\n- Reed again.';
  assert.deepEqual(jobsMentioned(reply, jobs), [
    { jobId: 'b'.repeat(24), label: 'Tom Reed' },
    { jobId: 'a'.repeat(24), label: 'Maria Gonzalez' },
  ]);
  assert.deepEqual(jobsMentioned('Nothing on the parkway today.', jobs), []);
});

test('draft blocks extract the body and match the customer on the board', () => {
  const jobs = [
    { jobId: 'a'.repeat(24), customer: 'Linda August', title: 'August rail' },
    { jobId: 'b'.repeat(24), customer: 'Tom Reed', title: 'Reed rail' },
  ];
  const reply = [
    'Here is a draft.',
    '***DRAFT:Linda August***',
    'Hi Linda, are you ready next week?',
    '***END DRAFT***',
  ].join('\n');
  assert.deepEqual(extractTextDrafts(reply, jobs), [
    { jobId: 'a'.repeat(24), label: 'Linda August', body: 'Hi Linda, are you ready next week?' },
  ]);
  assert.equal(stripDraftMarkers(reply), 'Here is a draft.');
  assert.deepEqual(
    extractTextDrafts('***DRAFT:Linda***\nHi Linda\n***END DRAFT***', jobs),
    [{ jobId: 'a'.repeat(24), label: 'Linda August', body: 'Hi Linda' }],
  );
});
