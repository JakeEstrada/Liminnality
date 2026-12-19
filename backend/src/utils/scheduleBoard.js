const SHOP_TIMEZONE = 'America/Los_Angeles';
const DAY_MS = 24 * 60 * 60 * 1000;

/** Signed work, from deposit through install. This is what the schedule assistant plans. */
const BOARD_STAGES = [
  'DEPOSIT_PENDING',
  'CONTRACT_SIGNED',
  'JOB_PREP',
  'TAKEOFF_COMPLETE',
  'READY_TO_SCHEDULE',
  'SCHEDULED',
  'IN_PRODUCTION',
  'INSTALLED',
];

const SALES_STAGES = [
  'APPOINTMENT_SCHEDULED',
  'ESTIMATE_IN_PROGRESS',
  'ESTIMATE_SENT',
  'ENGAGED_DESIGN_REVIEW',
  'CONTRACT_OUT',
];

/** Floor plans, takeoff, and hardware only matter before the job has a date. */
const PREP_STAGES = new Set([
  'DEPOSIT_PENDING',
  'CONTRACT_SIGNED',
  'JOB_PREP',
  'TAKEOFF_COMPLETE',
  'READY_TO_SCHEDULE',
]);

const QUIET_DAYS = 14;

function phoneKey(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  if (digits.length >= 10) return digits.slice(-10);
  return '';
}

function customerPhoneKeys(customer, job) {
  const keys = new Set();
  const add = (raw) => {
    const key = phoneKey(raw);
    if (key) keys.add(key);
  };
  add(customer?.primaryPhone);
  (customer?.phones || []).forEach(add);
  (customer?.contactPhones || []).forEach((row) => add(row?.value));
  add(job?.jobContact?.phone);
  return keys;
}

function validDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function shopDay(value) {
  const date = validDate(value);
  if (!date) return null;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: SHOP_TIMEZONE,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(date);
}

function daysSince(value, now = new Date()) {
  const date = validDate(value);
  if (!date) return null;
  return Math.max(0, Math.floor((now.getTime() - date.getTime()) / DAY_MS));
}

function latestDate(values) {
  let best = null;
  for (const value of values) {
    const date = validDate(value);
    if (date && (!best || date > best)) best = date;
  }
  return best;
}

/** When the job last changed stage. Falls back to the last update for jobs without a stage log. */
function stageEnteredAt(job) {
  const logged = latestDate(
    (job?.notes || []).filter((note) => note?.isStageChange).map((note) => note.createdAt),
  );
  return logged || validDate(job?.updatedAt) || validDate(job?.createdAt);
}

function openPaperwork(job) {
  const open = [];
  if (!job?.floorPlansComplete) open.push('floor plans');
  if (!job?.takeoffComplete) open.push('takeoff');
  if (!job?.hardwareReady) open.push('hardware');
  return open;
}

function depositIsOpen(job) {
  const items = job?.paymentSchedule?.items || [];
  const deposit = items.find(
    (item) => item?.dueType === 'deposit' || /\bdeposit\b/i.test(String(item?.label || '')),
  );
  if (deposit) return deposit.status !== 'paid';
  return false;
}

/**
 * Plain-language reasons a job needs attention. The model reads these next to the notes and texts.
 */
function scheduleFlags({ job, lastInboundAt, lastOutboundAt, lastTouchAt, hasDate, now = new Date() }) {
  const stage = String(job?.stage || '');
  const flags = [];
  const inbound = validDate(lastInboundAt);
  const outbound = validDate(lastOutboundAt);
  if (inbound && (!outbound || inbound > outbound)) {
    flags.push(`Customer texted ${shopDay(inbound)} and has no reply yet`);
  }
  if (stage !== 'INSTALLED') {
    const quiet = daysSince(lastTouchAt, now);
    if (quiet == null) flags.push('No texts or notes on file');
    else if (quiet >= QUIET_DAYS) flags.push(`No texts or notes in ${quiet} days`);
  }
  if (stage === 'READY_TO_SCHEDULE' && !hasDate) {
    const waiting = daysSince(stageEnteredAt(job), now);
    flags.push(
      waiting == null
        ? 'Ready to schedule with no upcoming install date'
        : `Ready to schedule for ${waiting} days with no upcoming install date`,
    );
  }
  if (PREP_STAGES.has(stage)) {
    const open = openPaperwork(job);
    if (open.length) flags.push(`Shop to-do, not for the customer: ${open.join(', ')}`);
  }
  if (depositIsOpen(job)) flags.push('Deposit not marked paid');
  if (job?.schedule?.returnToBench) flags.push('Back on the bench');
  return flags;
}

function chatTitleFromMessage(text) {
  const line = String(text || '').replace(/\s+/g, ' ').trim();
  if (!line) return 'New chat';
  if (line.length <= 60) return line;
  const cut = line.slice(0, 60);
  const space = cut.lastIndexOf(' ');
  return `${(space > 30 ? cut.slice(0, space) : cut).trim()}…`;
}

function draftBlockRegex() {
  return /\*\*\*DRAFT:\s*([^*\n]+?)\s*\*\*\*\s*\r?\n([\s\S]*?)\r?\n\*\*\*END DRAFT\*\*\*/gi;
}

function matchDraftJob(label, body, jobs) {
  const list = Array.isArray(jobs) ? jobs : [];
  if (!list.length) return null;
  const hit = jobsMentioned(label, list, 1)[0]
    || jobsMentioned(body.slice(0, 240), list, 1)[0];
  if (hit) return hit;
  const first = String(label || '').trim().split(/\s+/)[0];
  if (first.length >= 3) {
    const needle = first.toLowerCase();
    const matches = list.filter((job) => {
      const customer = String(job.customer || job.label || '').trim().toLowerCase();
      return customer === needle || customer.startsWith(`${needle} `);
    });
    if (matches.length === 1) {
      return {
        jobId: matches[0].jobId,
        label: matches[0].customer || matches[0].label || label,
      };
    }
  }
  if (list.length === 1 && list[0].jobId) {
    return {
      jobId: list[0].jobId,
      label: list[0].customer || list[0].label || label || 'Customer',
    };
  }
  return null;
}

/** Pull customer text drafts the model wrapped for the Send button. */
function extractTextDrafts(reply, jobs, limit = 8) {
  const text = String(reply || '');
  if (!text) return [];
  const list = Array.isArray(jobs) ? jobs : [];
  const drafts = [];
  const pattern = draftBlockRegex();
  let match;
  while ((match = pattern.exec(text)) && drafts.length < limit) {
    const label = String(match[1] || '').replace(/\s+/g, ' ').trim();
    const body = String(match[2] || '').trim().slice(0, 1600);
    if (!body) continue;
    const hit = matchDraftJob(label, body, list);
    drafts.push({
      jobId: hit?.jobId || undefined,
      label: hit?.label || label || 'Customer',
      body,
    });
  }
  return drafts;
}

/** Hide draft markers in the chat bubble when the Send card is shown instead. */
function stripDraftMarkers(reply) {
  return String(reply || '')
    .replace(draftBlockRegex(), '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mentions(text, phrase) {
  const clean = String(phrase || '').trim();
  if (clean.length < 3) return false;
  return new RegExp(`(^|[^a-z0-9])${escapeRegex(clean)}([^a-z0-9]|$)`, 'i').test(text);
}

/**
 * Jobs the reply talks about, in the order they first appear. A full customer name or job title
 * counts. A last name counts only when no other job on the board shares it.
 */
function jobsMentioned(reply, jobs, limit = 15) {
  const text = String(reply || '');
  if (!text || !Array.isArray(jobs) || !jobs.length) return [];
  const lastNameCount = new Map();
  const lastNameOf = (name) => {
    const parts = String(name || '').trim().split(/\s+/);
    return parts.length > 1 ? parts[parts.length - 1].toLowerCase() : '';
  };
  for (const job of jobs) {
    const last = lastNameOf(job.customer);
    if (last) lastNameCount.set(last, (lastNameCount.get(last) || 0) + 1);
  }
  const hits = [];
  for (const job of jobs) {
    if (!job?.jobId) continue;
    const customer = String(job.customer || '').trim();
    const title = String(job.title || '').trim();
    const last = lastNameOf(customer);
    const candidates = [customer, title];
    if (last && last.length >= 4 && lastNameCount.get(last) === 1) candidates.push(last);
    let at = -1;
    for (const phrase of candidates) {
      if (!mentions(text, phrase)) continue;
      const index = text.toLowerCase().indexOf(String(phrase).toLowerCase());
      if (index >= 0 && (at < 0 || index < at)) at = index;
    }
    if (at >= 0) hits.push({ at, jobId: job.jobId, label: customer || title || 'Job' });
  }
  const seen = new Set();
  return hits
    .sort((a, b) => a.at - b.at)
    .filter((hit) => (seen.has(hit.jobId) ? false : seen.add(hit.jobId)))
    .slice(0, limit)
    .map(({ jobId, label }) => ({ jobId, label }));
}

module.exports = {
  BOARD_STAGES,
  SALES_STAGES,
  PREP_STAGES,
  phoneKey,
  customerPhoneKeys,
  shopDay,
  daysSince,
  latestDate,
  stageEnteredAt,
  openPaperwork,
  depositIsOpen,
  scheduleFlags,
  chatTitleFromMessage,
  jobsMentioned,
  extractTextDrafts,
  stripDraftMarkers,
};
