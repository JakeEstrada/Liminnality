/**
 * Shop / fab checklist derived from job notes.
 * Status: need → ordered → received.
 * Notes open items ("need to order balusters") and close them ("baluster order complete").
 */

const STATUSES = ['need', 'ordered', 'received'];

/** Known materials / parts the shop tracks. Longer phrases first for matching. */
const CATALOG = [
  { key: 'balusters', label: 'Balusters', aliases: ['baluster', 'balusters', 'spindle', 'spindles'] },
  { key: 'epoxy', label: 'Epoxy', aliases: ['epoxy'] },
  { key: 'newels', label: 'Newels', aliases: ['newel', 'newels', 'newel post', 'newel posts'] },
  { key: 'handrail', label: 'Handrail', aliases: ['handrail', 'hand rail', 'rail stock'] },
  { key: 'hardware', label: 'Hardware', aliases: ['hardware kit', 'hardware'] },
  { key: 'glass', label: 'Glass', aliases: ['glass panel', 'glass panels', 'glass'] },
  { key: 'cable', label: 'Cable', aliases: ['cable railing', 'cable'] },
  { key: 'stain', label: 'Stain', aliases: ['stain'] },
  { key: 'paint', label: 'Paint', aliases: ['paint'] },
  { key: 'flooring', label: 'Flooring', aliases: ['flooring', 'floors'] },
];

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeStatus(value) {
  const status = String(value || '').toLowerCase().trim();
  return STATUSES.includes(status) ? status : null;
}

function statusRank(status) {
  const index = STATUSES.indexOf(status);
  return index < 0 ? -1 : index;
}

function findCatalogHit(text) {
  const source = String(text || '').toLowerCase();
  if (!source.trim()) return null;
  let best = null;
  for (const item of CATALOG) {
    for (const alias of item.aliases) {
      const pattern = new RegExp(`(^|[^a-z0-9])${escapeRegex(alias)}([^a-z0-9]|$)`, 'i');
      if (!pattern.test(source)) continue;
      if (!best || alias.length > best.aliasLength) {
        best = { key: item.key, label: item.label, aliasLength: alias.length };
      }
    }
  }
  return best ? { key: best.key, label: best.label } : null;
}

/**
 * Read open/close actions from one note. Customer names in the text are ignored;
 * the note belongs to the job it was written on.
 */
function parseShopActions(content) {
  const text = String(content || '').replace(/\s+/g, ' ').trim();
  if (!text || text.length < 4) return [];
  const lower = text.toLowerCase();
  const hit = findCatalogHit(lower);
  if (!hit) return [];

  const ordered = /\b(order(?:ed|ing)?\s+complete|order\s+complete|ordered|have\s+ordered|we\s+ordered|got\s+the|picked\s+up)\b/i.test(lower)
    || new RegExp(`\\b${escapeRegex(hit.label)}\\s+order(?:ed)?\\s+complete\\b`, 'i').test(lower)
    || new RegExp(`\\b${escapeRegex(hit.key)}\\s+order(?:ed)?\\s+complete\\b`, 'i').test(lower);
  const received = /\b(received|arrived|in\s+stock|delivered|on\s+the\s+shelf)\b/i.test(lower);
  // Open: need/order language that is not a completion line.
  const need = !ordered && !received && (
    /\b(need\s+to\s+order|needs?\s+to\s+be\s+ordered|waiting\s+to\s+order|still\s+need|need\s+the|to\s+order)\b/i.test(lower)
    || /^order\b/i.test(lower)
    || /\border\b.+\bneed\b/i.test(lower)
    || /\bneed\b.+\border\b/i.test(lower)
  );

  if (received) return [{ key: hit.key, label: hit.label, status: 'received' }];
  if (ordered) return [{ key: hit.key, label: hit.label, status: 'ordered' }];
  if (need) return [{ key: hit.key, label: hit.label, status: 'need' }];
  return [];
}

function applyAction(map, action, at) {
  if (!action?.key || !normalizeStatus(action.status)) return;
  const prev = map.get(action.key);
  const nextStatus = action.status;
  if (prev && statusRank(nextStatus) < statusRank(prev.status) && nextStatus !== 'need') {
    // Do not move backward from received → ordered unless explicitly need again.
    if (prev.status === 'received') return;
  }
  if (prev && nextStatus === 'need' && statusRank(prev.status) > 0) {
    // Re-open only when the note clearly says need/order again after a close.
  }
  map.set(action.key, {
    key: action.key,
    label: action.label || prev?.label || action.key,
    status: nextStatus,
    updatedAt: at || prev?.updatedAt || null,
  });
}

function isHumanNote(note) {
  if (!note || note.isStageChange || note.isSms || note.isAppointment) return false;
  const text = String(note.content || '').trim();
  if (!text) return false;
  return !/^(?:stage updated|stage changed|job moved to archive|auto-moved)\b/i.test(text);
}

/** Walk notes oldest → newest and build the checklist. */
function deriveShopItems(notes, now = new Date()) {
  const list = Array.isArray(notes) ? notes.slice() : [];
  list.sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
  const map = new Map();
  for (const note of list) {
    if (!isHumanNote(note)) continue;
    const at = note.createdAt ? new Date(note.createdAt) : now;
    for (const action of parseShopActions(note.content)) {
      applyAction(map, action, at);
    }
  }
  return [...map.values()].map((item) => ({
    key: item.key,
    label: item.label,
    status: item.status,
    updatedAt: item.updatedAt && !Number.isNaN(item.updatedAt.getTime()) ? item.updatedAt : undefined,
  }));
}

function shopItemsEqual(a, b) {
  const left = Array.isArray(a) ? a : [];
  const right = Array.isArray(b) ? b : [];
  if (left.length !== right.length) return false;
  const key = (item) => `${item.key}:${item.status}:${item.label || ''}`;
  const aKeys = left.map(key).sort();
  const bKeys = right.map(key).sort();
  return aKeys.every((value, index) => value === bKeys[index]);
}

/** Compact rows for the assistant board (open needs first). */
function boardShopItems(items) {
  const list = Array.isArray(items) ? items : [];
  return list
    .filter((item) => item?.key && item?.status)
    .sort((a, b) => statusRank(a.status) - statusRank(b.status) || String(a.label).localeCompare(String(b.label)))
    .map((item) => ({
      item: item.label || item.key,
      key: item.key,
      status: item.status,
    }));
}

module.exports = {
  STATUSES,
  CATALOG,
  findCatalogHit,
  parseShopActions,
  deriveShopItems,
  shopItemsEqual,
  boardShopItems,
  normalizeStatus,
};
