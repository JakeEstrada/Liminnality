/**
 * Shop texts that clock someone in or out, or save miles.
 * A time can be 634, 6:34, (634), or 6:34. Out before noon is the afternoon.
 * An extra leading digit is dropped when the hour is impossible, so 9934 is 9:34.
 */

const GRACE_MS = 20 * 60 * 1000;
const MAX_YESTERDAY_MS = 16 * 60 * 60 * 1000;

function cleanMessage(raw) {
  return String(raw ?? '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .replace(/[!?,]+$/g, '')
    .replace(/(?<!\d)\.+$/g, '')
    .trim();
}

function splitHourMinute(token) {
  if (!/^\d+$/.test(token)) return null;
  if (token.length === 1 || token.length === 2) {
    const hour = Number(token);
    return hour <= 23 ? { hour, minute: 0 } : null;
  }
  if (token.length === 3) {
    const hour = Number(token.slice(0, 1));
    const minute = Number(token.slice(1));
    return minute <= 59 ? { hour, minute } : null;
  }
  if (token.length === 4) {
    const hour = Number(token.slice(0, 2));
    const minute = Number(token.slice(2));
    return hour <= 23 && minute <= 59 ? { hour, minute } : null;
  }
  return null;
}

/** Drop a leading digit until the hour and minute are a real time. 9934 becomes 9:34. */
function resolveLooseDigits(digits) {
  let token = digits;
  while (token.length > 0) {
    const parsed = splitHourMinute(token);
    if (parsed) return parsed;
    if (token.length <= 2) return null;
    token = token.slice(1);
  }
  return null;
}

function applyMeridiem(hour, minute, meridiem, kind) {
  if (meridiem === 'am') {
    if (hour === 12) return { hour: 0, minute };
    if (hour > 11) return null;
    return { hour, minute };
  }
  if (meridiem === 'pm') {
    if (hour === 12) return { hour: 12, minute };
    if (hour < 1 || hour > 11) return null;
    return { hour: hour + 12, minute };
  }
  if (kind === 'out' && hour >= 1 && hour <= 11) {
    return { hour: hour + 12, minute };
  }
  if (hour > 23) return null;
  return { hour, minute };
}

function parseClockTime(rest, kind) {
  let body = String(rest || '').trim().toLowerCase();
  let meridiem = '';
  const mer = body.match(/\b(a\.?m\.?|p\.?m\.?)\s*$/);
  if (mer) {
    meridiem = mer[1].startsWith('p') ? 'pm' : 'am';
    body = body.slice(0, mer.index).trim();
  }
  body = body.replace(/[()[\]]/g, ' ').replace(/^[\s:.\-]+|[\s:.\-]+$/g, '').trim();
  if (!body || /[/]/.test(body) || /\band\b/.test(body)) return null;

  const colon = body.match(/^(\d{1,2})\s*[:.]\s*(\d{1,2})$/);
  let clock = null;
  if (colon) {
    const hour = Number(colon[1]);
    const minute = Number(colon[2]);
    if (minute <= 59 && hour <= 23) clock = { hour, minute };
  } else {
    const digits = body.replace(/\D/g, '');
    if (!digits || digits.length > 5 || body.replace(/[\d\s]/g, '') !== '') return null;
    clock = resolveLooseDigits(digits);
  }
  if (!clock) return null;
  return applyMeridiem(clock.hour, clock.minute, meridiem, kind);
}

function parseMiles(rest) {
  const match = String(rest || '').trim().match(/^(?:[:.\-]\s*)?(\d{1,4}(?:\.\d{1,2})?)$/);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0 || value > 999) return { error: true };
  const miles = Number.isInteger(value) ? String(value) : String(value);
  return { miles };
}

/**
 * @returns {null | { type: 'punch', kind: 'in'|'out'|'punch', hour?: number, minute?: number }
 *   | { type: 'miles', miles: string }
 *   | { type: 'reject', reply: string }}
 */
function parseSmsShopText(raw) {
  const text = cleanMessage(raw);
  const lower = text.toLowerCase();
  if (lower === '' || lower === '.') return { type: 'punch', kind: 'punch' };
  if (lower === 'in') return { type: 'punch', kind: 'in' };
  if (lower === 'out') return { type: 'punch', kind: 'out' };

  if (lower.startsWith('miles')) {
    const parsed = parseMiles(lower.slice('miles'.length));
    if (!parsed) return { type: 'reject', reply: 'Text miles and a number, like Miles: 102.' };
    if (parsed.error) return { type: 'reject', reply: 'That mileage looks off. Text a number up to 999, like Miles: 102.' };
    return { type: 'miles', miles: parsed.miles };
  }

  const clock = lower.match(/^(in|out)(?=$|[\s:.\-(])([\s\S]*)$/);
  if (!clock) return null;
  const kind = clock[1];
  // Crew often clocks out with a lunch note: "out no lunch", "out 2:30 and no lunch".
  const rest = clock[2].replace(/\b(?:and\s+)?no\s+lunch\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (!rest) return { type: 'punch', kind };
  const time = parseClockTime(rest, kind);
  if (!time) {
    return { type: 'reject', reply: `Couldn't read that time. Text ${kind} 6:34 or ${kind} 634.` };
  }
  return { type: 'punch', kind, hour: time.hour, minute: time.minute };
}

function choosePunchInstant(today, yesterday, base, graceMs = GRACE_MS, maxAgeMs = MAX_YESTERDAY_MS) {
  if (!(today instanceof Date) || Number.isNaN(today.getTime())) return null;
  const baseMs = base instanceof Date ? base.getTime() : Number(base);
  if (today.getTime() <= baseMs + graceMs) return today;
  if (yesterday instanceof Date && !Number.isNaN(yesterday.getTime())) {
    const age = baseMs - yesterday.getTime();
    if (age >= 0 && age <= maxAgeMs) return yesterday;
  }
  return null;
}

module.exports = {
  parseSmsShopText,
  choosePunchInstant,
  GRACE_MS,
  MAX_YESTERDAY_MS,
};
