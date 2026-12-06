const crypto = require('crypto');
const {
  clockTokensForInstants,
  normalizeEmployeeKey,
  shopDayName,
  shopDayWindow,
} = require('./rfidWeekHours');

const EVENT_ID_RE = /^[A-Za-z0-9._:-]{8,80}$/;

function clone(value) {
  if (value == null) return value;
  return JSON.parse(JSON.stringify(value));
}

function hasTimezone(value) {
  return /(?:Z|[+-]\d{2}:\d{2})$/.test(String(value || '').trim());
}

function pinVerifier(pin, apiKey) {
  return crypto.createHmac('sha256', String(apiKey || '')).update(String(pin)).digest('hex');
}

function isDuplicateKey(error) {
  if (!error) return false;
  if (error.code === 11000) return true;
  return String(error.message || '').includes('E11000');
}

function sameEmployee(scan, input) {
  const key = normalizeEmployeeKey(input.employeeKey);
  const scanKey = normalizeEmployeeKey(scan.employeeKey || scan.displayName);
  if (key && scanKey && scanKey === key) return true;
  const uid = String(input.uid || '').trim();
  if (uid && String(scan.uid || '').trim() === uid) return true;
  return false;
}

function clockRewritesHistory(before, after) {
  if (before.in !== '0' && after.in !== before.in) return true;
  if (before.out !== '0' && after.out !== before.out) return true;
  if (before.out === '0' && before.in !== '0' && after.in !== before.in) return true;
  return false;
}

/**
 * Decide what one new punch does. A replay must not call this again.
 * Unknown actions follow the open shift: clock out when the day is open, otherwise clock in.
 * A manager lock, or a punch that would rewrite a record already saved, is kept for review.
 */
function planKioskPunch({ capturedAt, action, scans, manual }) {
  const captured = new Date(capturedAt);
  if (Number.isNaN(captured.getTime())) {
    return { outcome: 'rejected', reason: 'Invalid capturedAt', action: null };
  }

  const explicit = action === 'in' || action === 'out' ? action : '';
  if (manual && (manual.in || manual.out)) {
    return {
      outcome: 'needs_review',
      reason: 'A manager corrected this day while the punch was pending.',
      action: null,
    };
  }

  const instants = (scans || [])
    .map((scan) => new Date(scan.scannedAt))
    .filter((at) => !Number.isNaN(at.getTime()));
  const before = clockTokensForInstants(instants);
  const after = clockTokensForInstants([...instants, captured]);
  const hasLater = instants.some((at) => at.getTime() > captured.getTime());

  if (hasLater && clockRewritesHistory(before, after)) {
    return {
      outcome: 'needs_review',
      reason: 'This punch is older than a time record already saved, so it was kept for review.',
      action: null,
    };
  }

  let decided = explicit;
  if (!decided) {
    decided = before.in !== '0' && before.out === '0' ? 'out' : 'in';
  }

  return {
    outcome: 'applied',
    action: decided,
    before,
    after,
    reason: null,
  };
}

function validateKioskEvent(body) {
  const eventId = String(body?.eventId || '').trim();
  const kioskId = String(body?.kioskId || '').trim();
  const capturedAt = String(body?.capturedAt || '').trim();
  if (!EVENT_ID_RE.test(eventId)) return 'eventId is required';
  if (!EVENT_ID_RE.test(kioskId)) return 'kioskId is required';
  if (!hasTimezone(capturedAt) || Number.isNaN(new Date(capturedAt).getTime())) {
    return 'capturedAt must be an ISO time with a timezone';
  }
  const rawAction = body?.action;
  const action = rawAction == null || rawAction === '' ? '' : String(rawAction).trim();
  if (action && action !== 'in' && action !== 'out') return 'action must be in or out';
  const captureSeq = Number(body?.captureSeq);
  if (!Number.isInteger(captureSeq) || captureSeq < 1) return 'captureSeq is required';
  if (!String(body?.uid || '').trim() && !normalizeEmployeeKey(body?.employeeKey)) {
    return 'uid or employeeKey is required';
  }
  return null;
}

function buildResult(input, plan, receivedAt) {
  return {
    success: true,
    confirmed: true,
    outcome: plan.outcome,
    eventId: input.eventId,
    kioskId: input.kioskId,
    action: plan.outcome === 'applied' ? plan.action : null,
    capturedAt: input.capturedAt,
    receivedAt: receivedAt.toISOString(),
    displayName: input.displayName,
    employeeKey: input.employeeKey,
    reason: plan.reason || null,
    clock: plan.outcome === 'applied' ? { in: plan.after.in, out: plan.after.out } : null,
    scanId: null,
    duplicate: false,
  };
}

function buildScan(input, receivedAt) {
  return {
    uid: String(input.uid || '').trim() || `EMP-${input.employeeKey}`,
    displayName: input.displayName,
    employeeKey: input.employeeKey,
    pin: '',
    scannedAt: new Date(input.capturedAt),
    receivedAt: receivedAt instanceof Date ? receivedAt : new Date(receivedAt),
    source: input.source || 'kiosk',
    deviceLabel: input.deviceLabel || '',
    eventId: input.eventId,
    kioskId: input.kioskId,
    captureSeq: Number(input.captureSeq) || 0,
    direction: '',
  };
}

async function decidePlan(store, input) {
  if (input.rejection) {
    return { outcome: 'rejected', reason: input.rejection, action: null };
  }

  const captured = new Date(input.capturedAt);
  const window = shopDayWindow(captured);
  const dayName = shopDayName(captured, input.employeeKey);
  const scans = await store.scansFor({
    employeeKey: input.employeeKey,
    uid: input.uid,
    start: window.start,
    end: window.end,
  });
  const manual = dayName ? await store.manualLock(input.employeeKey, dayName) : null;
  const heldEarlier = await store.hasEarlierReview({
    employeeKey: input.employeeKey,
    uid: input.uid,
    start: window.start,
    end: window.end,
    capturedAt: captured,
  });
  if (heldEarlier) {
    return {
      outcome: 'needs_review',
      reason: 'An earlier punch for this employee is waiting for review.',
      action: null,
    };
  }
  return planKioskPunch({
    capturedAt: input.capturedAt,
    action: input.action,
    scans,
    manual,
  });
}

async function ensureAppliedScan(store, existing, input) {
  const result = clone(existing.result);
  if (result?.outcome !== 'applied') return { ...existing, result };
  const scan = await store.findScan(input.kioskId, input.eventId);
  if (scan) {
    if (!result.scanId) {
      result.scanId = scan.id;
      await store.updateResult(input.kioskId, input.eventId, result, scan.id);
    }
    return { ...existing, result, scanId: result.scanId };
  }
  const created = await store.insertScan(
    buildScan(input, result.receivedAt || existing.receivedAt || new Date()),
  );
  result.scanId = created.id;
  await store.updateResult(input.kioskId, input.eventId, result, created.id);
  return { ...existing, result, scanId: created.id };
}

async function applyInside(store, input, receivedAt) {
  const existing = await store.findEvent(input.kioskId, input.eventId);
  if (existing) {
    const repaired = await ensureAppliedScan(store, existing, input);
    return { ...clone(repaired.result), duplicate: true };
  }

  const plan = await decidePlan(store, input);
  const result = buildResult(input, plan, receivedAt);
  try {
    await store.insertEvent({
      input,
      plan,
      result: clone(result),
      receivedAt,
    });
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const winner = await store.findEvent(input.kioskId, input.eventId);
    if (!winner) throw error;
    const repaired = await ensureAppliedScan(store, winner, input);
    return { ...clone(repaired.result), duplicate: true };
  }

  if (plan.outcome === 'applied') {
    const scan = await store.insertScan(buildScan(input, receivedAt));
    result.scanId = scan.id;
    await store.updateResult(input.kioskId, input.eventId, clone(result), scan.id);
  }
  return clone(result);
}

async function applyKioskPunch(input, repo, options = {}) {
  const receivedAt = options.now ? new Date(options.now) : new Date();
  try {
    return await repo.commit((store) => applyInside(store, input, receivedAt));
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const existing = await repo.findEvent(input.kioskId, input.eventId);
    if (!existing?.result) throw error;
    return { ...clone(existing.result), duplicate: true };
  }
}

function directoryFromRegistries({ tags, pins, apiKey }) {
  const tagRows = [];
  for (const tag of tags || []) {
    const uid = String(tag.uid || '').trim();
    const displayName = String(tag.displayName || '').trim();
    if (!uid || !displayName) continue;
    tagRows.push({
      uid,
      displayName,
      employeeKey: normalizeEmployeeKey(displayName),
    });
  }

  const pinRows = [];
  if (apiKey) {
    for (const row of pins || []) {
      const pin = String(row.pin || '').trim();
      const displayName = String(row.displayName || '').trim();
      if (!/^\d{4}$/.test(pin) || !displayName) continue;
      pinRows.push({
        verifier: pinVerifier(pin, apiKey),
        displayName,
        employeeKey: normalizeEmployeeKey(displayName),
      });
    }
  }

  return { tags: tagRows, pins: pinRows };
}

function createMemoryRepository(initial = {}) {
  const state = {
    events: new Map(),
    scans: [],
    manualByDay: initial.manualByDay || {},
    workHours: initial.workHours || [],
    reviews: [],
  };
  let chain = Promise.resolve();

  function eventKey(kioskId, eventId) {
    return `${kioskId}\0${eventId}`;
  }

  function view() {
    return {
      async findEvent(kioskId, eventId) {
        const found = state.events.get(eventKey(kioskId, eventId));
        return found ? clone(found) : null;
      },
      async findScan(kioskId, eventId) {
        return (
          state.scans.find((scan) => scan.kioskId === kioskId && scan.eventId === eventId) || null
        );
      },
      async scansFor(query) {
        const start = new Date(query.start).getTime();
        const end = new Date(query.end).getTime();
        return state.scans.filter((scan) => {
          const at = new Date(scan.scannedAt).getTime();
          if (at < start || at >= end) return false;
          return sameEmployee(scan, query);
        });
      },
      async manualLock(_employeeKey, dayName) {
        return state.manualByDay[dayName] || null;
      },
      async hasEarlierReview(query) {
        const captured = new Date(query.capturedAt).getTime();
        const start = new Date(query.start).getTime();
        const end = new Date(query.end).getTime();
        return state.reviews.some((row) => {
          if (row.outcome !== 'needs_review') return false;
          if (!sameEmployee(row, query)) return false;
          const at = new Date(row.capturedAt).getTime();
          return at >= start && at < end && at < captured;
        });
      },
      async insertEvent({ input, plan, result, receivedAt }) {
        const key = eventKey(input.kioskId, input.eventId);
        if (state.events.has(key)) {
          const error = new Error('E11000 duplicate kiosk event');
          error.code = 11000;
          throw error;
        }
        state.events.set(key, {
          kioskId: input.kioskId,
          eventId: input.eventId,
          employeeKey: input.employeeKey,
          displayName: input.displayName,
          uid: input.uid || '',
          capturedAt: input.capturedAt,
          receivedAt,
          outcome: plan.outcome,
          result: clone(result),
          scanId: null,
        });
        if (plan.outcome === 'needs_review') {
          state.reviews.push({
            employeeKey: input.employeeKey,
            displayName: input.displayName,
            uid: input.uid || '',
            capturedAt: input.capturedAt,
            outcome: 'needs_review',
          });
        }
      },
      async updateResult(kioskId, eventId, result, scanId) {
        const key = eventKey(kioskId, eventId);
        const found = state.events.get(key);
        if (!found) return;
        found.result = clone(result);
        found.scanId = scanId || result.scanId || null;
      },
      async insertScan(doc) {
        const found = state.scans.find(
          (scan) => scan.kioskId === doc.kioskId && scan.eventId === doc.eventId,
        );
        if (found) return found;
        const stored = { ...doc, id: `scan-${state.scans.length + 1}` };
        state.scans.push(stored);
        return stored;
      },
      saveTimesheet() {
        throw new Error('offline punch must not overwrite the timesheet');
      },
    };
  }

  return {
    state,
    commit(fn) {
      const run = chain.then(() => fn(view()));
      chain = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    findEvent(kioskId, eventId) {
      return view().findEvent(kioskId, eventId);
    },
  };
}

module.exports = {
  EVENT_ID_RE,
  applyKioskPunch,
  buildScan,
  clockRewritesHistory,
  createMemoryRepository,
  directoryFromRegistries,
  hasTimezone,
  isDuplicateKey,
  pinVerifier,
  planKioskPunch,
  sameEmployee,
  validateKioskEvent,
};
