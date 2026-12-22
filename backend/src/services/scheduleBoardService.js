const Job = require('../models/Job');
const Customer = require('../models/Customer');
const SmsMessage = require('../models/SmsMessage');
const Task = require('../models/Task');
const Appointment = require('../models/Appointment');
const User = require('../models/User');
const EmployeeContact = require('../models/EmployeeContact');
const { STAGE_LABELS } = require('../utils/stageConfig');
const { keywordStems } = require('../utils/jobMemoryQuery');
const {
  BOARD_STAGES,
  SALES_STAGES,
  phoneKey,
  customerPhoneKeys,
  shopDay,
  daysSince,
  latestDate,
  stageEnteredAt,
  scheduleFlags,
} = require('../utils/scheduleBoard');
const { deriveShopItems, boardShopItems } = require('../utils/shopItems');

const DAY_MS = 24 * 60 * 60 * 1000;
const LOOKBACK_DAYS = 90;
const NOTES_PER_JOB = 5;
const TEXTS_PER_JOB = 6;
const UNMATCHED_TEXT_DAYS = 21;

/** Board order: closest to install first. Sales stages trail when they are included. */
const STAGE_ORDER = [
  'SCHEDULED',
  'READY_TO_SCHEDULE',
  'TAKEOFF_COMPLETE',
  'JOB_PREP',
  'CONTRACT_SIGNED',
  'DEPOSIT_PENDING',
  'IN_PRODUCTION',
  'INSTALLED',
  'CONTRACT_OUT',
  'ENGAGED_DESIGN_REVIEW',
  'ESTIMATE_SENT',
  'ESTIMATE_IN_PROGRESS',
  'APPOINTMENT_SCHEDULED',
];

function clip(text, max) {
  const line = String(text || '').replace(/\s+/g, ' ').trim();
  if (line.length <= max) return line;
  return `${line.slice(0, max - 1).trim()}…`;
}

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isLogNote(note) {
  if (!note || note.isStageChange || note.isSms || note.isWorksheet) return true;
  const text = String(note.content || '').trim();
  if (!text) return true;
  return /^(?:stage updated|stage changed|job moved to archive|auto-moved)\b/i.test(text);
}

function smsText(sms) {
  const body = clip(sms?.body, 280);
  if (body) return body;
  return Array.isArray(sms?.media) && sms.media.length ? '[photo]' : '';
}

function counterpartPhone(sms) {
  return phoneKey(sms?.direction === 'inbound' ? sms?.from : sms?.to);
}

function shopDayStart(now = new Date()) {
  const ymd = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  return new Date(`${ymd}T00:00:00-08:00`);
}

function namesMatch(name, query) {
  const parts = String(name || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const wanted = String(query || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (!parts.length || !wanted.length) return false;
  return wanted.every((word) => parts.some((part) => part === word || (word.length >= 3 && part.startsWith(word))));
}

/** Every stored phone, keyed by its last ten digits, so a text can be named. Staff win over customers. */
async function loadPeopleDirectory() {
  const [customers, users, contacts] = await Promise.all([
    Customer.find({}).select('name primaryPhone phones contactPhones').lean(),
    User.find({ isActive: true }).select('name mobile').lean(),
    EmployeeContact.find({}).select('name mobile').lean(),
  ]);
  const byPhone = new Map();
  for (const person of [...users, ...contacts]) {
    const key = phoneKey(person.mobile);
    if (key && !byPhone.has(key)) byPhone.set(key, { name: person.name || 'Staff', kind: 'staff' });
  }
  for (const customer of customers) {
    for (const key of customerPhoneKeys(customer)) {
      if (!byPhone.has(key)) {
        byPhone.set(key, { name: customer.name || 'Customer', kind: 'customer', customerId: String(customer._id) });
      }
    }
  }
  return { byPhone, customers, staff: [...users, ...contacts] };
}

function pushTo(map, key, row) {
  if (!key) return;
  const list = map.get(key);
  if (list) list.push(row);
  else map.set(key, [row]);
}

function textsForJob(job, index) {
  const customerId = job.customerId?._id ? String(job.customerId._id) : '';
  const seen = new Set();
  const rows = [];
  const take = (list) => {
    for (const sms of list || []) {
      const id = String(sms._id);
      if (seen.has(id)) continue;
      seen.add(id);
      rows.push(sms);
    }
  };
  take(index.byJob.get(String(job._id)));
  if (customerId) take(index.byCustomer.get(customerId));
  for (const key of customerPhoneKeys(job.customerId, job)) take(index.byPhone.get(key));
  rows.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return rows;
}

function installWindow(schedule) {
  const entries = (schedule?.entries || []).filter((entry) => entry?.startDate);
  const starts = [schedule?.startDate, ...entries.map((entry) => entry.startDate)];
  const ends = [schedule?.endDate, ...entries.map((entry) => entry.endDate || entry.startDate)];
  const start = starts
    .map((value) => (value ? new Date(value) : null))
    .filter((value) => value && !Number.isNaN(value.getTime()))
    .sort((a, b) => a - b)[0] || null;
  const end = latestDate(ends);
  const crew = [
    ...(Array.isArray(schedule?.installers) ? schedule.installers : []),
    schedule?.installer,
    ...entries.map((entry) => entry.installer),
  ]
    .map((name) => String(name || '').trim())
    .filter((name, i, list) => name && list.indexOf(name) === i);
  return { start, end, crew };
}

function dateStatus(start, end, today) {
  if (!start) return undefined;
  if (start >= today) return 'upcoming';
  if (end && end >= today) return 'in progress';
  return 'past';
}

function jobSortKey(row) {
  const stageIndex = STAGE_ORDER.indexOf(row.stageCode);
  return [row.startMs || Number.MAX_SAFE_INTEGER, stageIndex < 0 ? 99 : stageIndex, -(row.inStageDays || 0)];
}

function compareRows(a, b) {
  const ka = jobSortKey(a);
  const kb = jobSortKey(b);
  for (let i = 0; i < ka.length; i += 1) {
    if (ka[i] !== kb[i]) return ka[i] - kb[i];
  }
  return 0;
}

/**
 * Everything the schedule assistant needs about signed work, one row per job:
 * stage, install dates, recent notes, recent customer texts, open tasks, appointments, and flags.
 */
async function buildScheduleBoard({ includeSales = false, now = new Date() } = {}) {
  const stages = includeSales ? [...SALES_STAGES, ...BOARD_STAGES] : BOARD_STAGES;
  const since = new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS);
  const today = shopDayStart(now);

  const jobs = await Job.find({
    isArchived: { $ne: true },
    isDeadEstimate: { $ne: true },
    isCompletedClosedOut: { $ne: true },
    stage: { $in: stages },
  })
    .populate('customerId', 'name primaryPhone phones contactPhones address')
    .select(
      'title description stage customerId jobAddress jobContact schedule notes shopItems floorPlansComplete takeoffComplete hardwareReady paymentSchedule.items.dueType paymentSchedule.items.label paymentSchedule.items.status updatedAt createdAt',
    )
    .lean();

  const jobIds = jobs.map((job) => job._id);
  const customerIds = jobs.map((job) => job.customerId?._id).filter(Boolean);

  const [texts, tasks, appointments, looseTasks, directory] = await Promise.all([
    SmsMessage.find({ createdAt: { $gte: since } })
      .select('direction from to body media jobId customerId createdAt')
      .sort({ createdAt: -1 })
      .limit(4000)
      .lean(),
    Task.find({ jobId: { $in: jobIds }, completedAt: null, isProject: { $ne: true } })
      .select('title description dueDate jobId isUrgent')
      .sort({ dueDate: 1, createdAt: 1 })
      .lean(),
    Appointment.find({
      status: 'scheduled',
      date: { $gte: today },
      $or: [{ jobId: { $in: jobIds } }, { customerId: { $in: customerIds } }],
    })
      .select('title date time jobId customerId reason')
      .sort({ date: 1 })
      .lean(),
    Task.find({ jobId: null, completedAt: null, isProject: { $ne: true } })
      .select('title description dueDate isUrgent')
      .sort({ dueDate: 1, createdAt: -1 })
      .limit(10)
      .lean(),
    loadPeopleDirectory(),
  ]);

  const index = { byJob: new Map(), byCustomer: new Map(), byPhone: new Map() };
  for (const sms of texts) {
    if (sms.jobId) pushTo(index.byJob, String(sms.jobId), sms);
    if (sms.customerId) pushTo(index.byCustomer, String(sms.customerId), sms);
    pushTo(index.byPhone, counterpartPhone(sms), sms);
  }

  const tasksByJob = new Map();
  for (const task of tasks) pushTo(tasksByJob, String(task.jobId), task);

  const usedTexts = new Set();
  const rows = jobs.map((job) => {
    const customerId = job.customerId?._id ? String(job.customerId._id) : '';
    const jobTexts = textsForJob(job, index);
    jobTexts.forEach((sms) => usedTexts.add(String(sms._id)));
    const lastInboundAt = jobTexts.find((sms) => sms.direction === 'inbound')?.createdAt || null;
    const lastOutboundAt = jobTexts.find((sms) => sms.direction === 'outbound')?.createdAt || null;

    const notes = (job.notes || [])
      .filter((note) => !isLogNote(note) && new Date(note.createdAt) >= since)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    const lastTouchAt = latestDate([notes[0]?.createdAt, lastInboundAt, lastOutboundAt]);

    const { start, end, crew } = installWindow(job.schedule);
    const hasDate = Boolean(start && start >= today);
    const enteredAt = stageEnteredAt(job);
    const customerName = job.customerId?.name || '';
    const title = String(job.title || '').trim();
    const shopSource = Array.isArray(job.shopItems) && job.shopItems.length
      ? job.shopItems
      : deriveShopItems(job.notes || []);
    const shop = boardShopItems(shopSource);
    const flags = scheduleFlags({ job, lastInboundAt, lastOutboundAt, lastTouchAt, hasDate, now });
    shop.filter((item) => item.status === 'need').forEach((item) => {
      flags.push(`Shop: still need ${item.item}`);
    });

    const jobAppointments = appointments.filter(
      (row) => String(row.jobId || '') === String(job._id) || (customerId && String(row.customerId || '') === customerId),
    );

    return {
      jobId: String(job._id),
      customer: customerName || title || 'Unknown customer',
      title: title && title.toLowerCase() !== customerName.toLowerCase() ? title : undefined,
      stage: STAGE_LABELS[job.stage] || job.stage,
      stageCode: job.stage,
      inStageDays: daysSince(enteredAt, now),
      city: job.jobAddress?.city || job.customerId?.address?.city || undefined,
      scope: clip(job.description, 200) || undefined,
      installDate: start ? [shopDay(start), end && end > start ? shopDay(end) : null].filter(Boolean).join(' to ') : undefined,
      dateStatus: dateStatus(start, end, today),
      startMs: start && start >= today ? start.getTime() : null,
      crew: crew.length ? crew : undefined,
      crewNotes: clip(job.schedule?.crewNotes, 240) || undefined,
      shop: shop.length ? shop : undefined,
      flags,
      notes: notes.slice(0, NOTES_PER_JOB).map((note) => ({
        date: shopDay(note.createdAt),
        by: note.createdByName || undefined,
        text: clip(note.content, 320),
        important: note.important ? true : undefined,
      })),
      texts: jobTexts.slice(0, TEXTS_PER_JOB).map((sms) => ({
        date: shopDay(sms.createdAt),
        from: sms.direction === 'inbound' ? 'customer' : 'shop',
        text: smsText(sms),
      })),
      openTasks: (tasksByJob.get(String(job._id)) || []).slice(0, 5).map((task) => ({
        title: clip(task.title, 120),
        due: shopDay(task.dueDate) || undefined,
        note: clip(task.description, 160) || undefined,
        urgent: task.isUrgent ? true : undefined,
      })),
      appointments: jobAppointments.slice(0, 3).map((row) => ({
        date: shopDay(row.date),
        time: row.time || undefined,
        title: clip(row.title, 100),
      })),
    };
  });

  rows.sort(compareRows);

  const unmatchedSince = new Date(now.getTime() - UNMATCHED_TEXT_DAYS * DAY_MS);
  const unmatchedTexts = texts
    .filter((sms) => sms.direction === 'inbound' && !usedTexts.has(String(sms._id)) && new Date(sms.createdAt) >= unmatchedSince)
    .slice(0, 12)
    .map((sms) => {
      const key = counterpartPhone(sms);
      const person = directory.byPhone.get(key);
      return {
        date: shopDay(sms.createdAt),
        from: person ? `${person.name} (${person.kind})` : `unknown number ending ${key.slice(-4) || '????'}`,
        text: smsText(sms),
      };
    })
    .filter((row) => row.text);

  return {
    today: shopDay(now),
    jobCount: rows.length,
    jobs: rows.map(({ stageCode, startMs, ...row }) => row),
    otherOpenTasks: looseTasks.map((task) => ({
      title: clip(task.title, 120),
      due: shopDay(task.dueDate) || undefined,
      urgent: task.isUrgent ? true : undefined,
    })),
    recentTextsNotOnABoardJob: unmatchedTexts,
    hint:
      'Jobs are ordered closest to install first. dateStatus says whether the install date is upcoming, in progress, or past. shop[] is the fab checklist (need / ordered / received) from shop notes — use it for "whose balusters are we waiting to order" and similar. Read notes and texts for ready dates, waiting-on, and promises. Use each line\'s date to place "next week".',
  };
}

/** Customer, staff, and unknown texts that mention the words, newest and best matches first. */
async function searchShopMessages({ query, person, days = 60, limit = 20, now = new Date() } = {}) {
  const lookback = Math.min(Math.max(Number(days) || 60, 1), 365);
  const max = Math.min(Math.max(Number(limit) || 20, 1), 40);
  const stems = keywordStems(query);
  const filter = { createdAt: { $gte: new Date(now.getTime() - lookback * DAY_MS) } };
  if (stems.length) filter.body = { $regex: stems.map(escapeRegex).join('|'), $options: 'i' };

  const [rows, directory] = await Promise.all([
    SmsMessage.find(filter)
      .select('direction from to body media jobId customerId createdAt')
      .populate('jobId', 'title')
      .sort({ createdAt: -1 })
      .limit(600)
      .lean(),
    loadPeopleDirectory(),
  ]);

  const personQ = String(person || '').trim();
  let personPhones = null;
  let personCustomerIds = null;
  if (personQ) {
    personPhones = new Set();
    personCustomerIds = new Set();
    for (const [key, entry] of directory.byPhone) {
      if (namesMatch(entry.name, personQ)) personPhones.add(key);
    }
    for (const customer of directory.customers) {
      if (namesMatch(customer.name, personQ)) personCustomerIds.add(String(customer._id));
    }
  }

  const scored = [];
  for (const sms of rows) {
    const key = counterpartPhone(sms);
    if (personQ && !personPhones.has(key) && !personCustomerIds.has(String(sms.customerId || ''))) continue;
    const body = String(sms.body || '').toLowerCase();
    const score = stems.length ? stems.filter((stem) => body.includes(stem)).length : 0;
    const who = directory.byPhone.get(key);
    scored.push({
      score,
      at: new Date(sms.createdAt).getTime(),
      row: {
        date: shopDay(sms.createdAt),
        direction: sms.direction === 'inbound' ? 'received' : 'sent',
        person: who ? who.name : `unknown number ending ${key.slice(-4) || '????'}`,
        personKind: who ? who.kind : 'unknown',
        job: sms.jobId?.title || undefined,
        text: smsText(sms),
      },
    });
  }
  scored.sort((a, b) => b.score - a.score || b.at - a.at);

  return {
    query: String(query || '').trim() || undefined,
    person: personQ || undefined,
    days: lookback,
    total: scored.length,
    matches: scored.slice(0, max).map((hit) => hit.row),
    hint: personQ && personPhones && !personPhones.size && !personCustomerIds.size
      ? `Nobody on file matches "${personQ}".`
      : undefined,
  };
}

/** Active jobs with names only, for linking a reply back to job cards. */
async function loadActiveJobNames() {
  const jobs = await Job.find({
    isArchived: { $ne: true },
    isDeadEstimate: { $ne: true },
    isCompletedClosedOut: { $ne: true },
  })
    .populate('customerId', 'name')
    .select('title customerId')
    .lean();
  return jobs.map((job) => ({
    jobId: String(job._id),
    customer: job.customerId?.name || '',
    title: job.title || '',
  }));
}

module.exports = {
  buildScheduleBoard,
  searchShopMessages,
  loadActiveJobNames,
};
