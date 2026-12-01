/**
 * Rename demo-shop customers to Demo Customer 1..n.
 * Usage: node src/scripts/renameDemoCustomers.js --dryRun true|false
 * Dry run is the default. Refuses every tenant except the demo copy.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');

const DEMO_ID = '69c1ebd6e4d139ef44c48fd6';
const SOURCE_ID = '69c1eb8214c17afd3f01ecf3';
const SKIP_KEYS = new Set(['password', 's3Key', 'path', 'embedding', 'filename', 'slug']);
const MONEY_KEYS = new Set([
  'amount', 'unitPrice', 'total', 'valueEstimated', 'valueContracted',
  'paidAmount', 'percentage', 'quantity', 'depositRequired', 'depositReceived',
  'contractTotal', 'price', 'balance', 'ratePerHour',
]);

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  return process.argv[index + 1];
}

function cleanName(value) {
  return String(value || '').trim().replace(/\s+/g, ' ');
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildPairs(customers) {
  const pairs = [];
  const seen = new Map();
  customers.forEach((customer, index) => {
    const label = `Demo Customer ${index + 1}`;
    const from = cleanName(customer.name);
    customer.label = label;
    if (!from || from === label) return;
    if (!seen.has(from.toLowerCase())) {
      seen.set(from.toLowerCase(), label);
      pairs.push([from, label]);
    }
  });
  pairs.sort((a, b) => b[0].length - a[0].length);
  return pairs;
}

function replaceNames(text, pairs) {
  let next = String(text);
  pairs.forEach((pair, index) => {
    const pattern = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(pair[0])}(?![A-Za-z0-9])`, 'gi');
    next = next.replace(pattern, `\u0000${index}\u0000`);
  });
  pairs.forEach((pair, index) => {
    next = next.split(`\u0000${index}\u0000`).join(pair[1]);
  });
  return next;
}

function rewrite(value, key, collection, pairs, customersById) {
  if (SKIP_KEYS.has(key)) return value;
  if (typeof value === 'string') {
    if (/email/i.test(key)) return value;
    if (collection === 'customers' && key === 'name') {
      const row = customersById.get(String(value));
      return row || replaceNames(value, pairs);
    }
    if (key === 'employeeKey') {
      const hit = pairs.find(([from]) => cleanName(from).toLowerCase() === cleanName(value).toLowerCase());
      return hit ? cleanName(hit[1]).toLowerCase() : value;
    }
    return replaceNames(value, pairs);
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value == null) return value;
  if (value._bsontype === 'ObjectId' || value instanceof Date || Buffer.isBuffer(value)) return value;
  if (Array.isArray(value)) return value.map((item) => rewrite(item, key, collection, pairs, customersById));
  if (typeof value === 'object') {
    const out = {};
    for (const [childKey, child] of Object.entries(value)) {
      out[childKey] = rewrite(child, childKey, collection, pairs, customersById);
    }
    return out;
  }
  return value;
}

function textStamp(value, key = '') {
  if (SKIP_KEYS.has(key)) return '';
  if (typeof value === 'string') return `${key}:${value}`;
  if (!value || typeof value !== 'object' || value._bsontype === 'ObjectId' || value instanceof Date) return '';
  if (Array.isArray(value)) return value.map((item) => textStamp(item, key)).join('\n');
  return Object.entries(value).map(([childKey, child]) => textStamp(child, childKey)).join('\n');
}

function numberStamp(value, key, into) {
  if (SKIP_KEYS.has(key)) return;
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (key === 'lat' || key === 'lng' || key === 'latitude' || key === 'longitude') into.coords.push(value);
    if (MONEY_KEYS.has(key)) into.money.push(value);
    return;
  }
  if (!value || typeof value !== 'object' || value._bsontype === 'ObjectId' || value instanceof Date) return;
  if (Array.isArray(value)) {
    value.forEach((item) => numberStamp(item, key, into));
    return;
  }
  Object.entries(value).forEach(([childKey, child]) => numberStamp(child, childKey, into));
}

async function sourceStamp(db, sourceId) {
  const rows = await db.collection('customers').find({ tenantId: sourceId }).project({ updatedAt: 1 }).toArray();
  const max = rows.reduce((latest, row) => Math.max(latest, new Date(row.updatedAt || 0).getTime() || 0), 0);
  return `${rows.length}:${max}`;
}

async function main() {
  const dryRun = String(arg('dryRun', 'true')) !== 'false';
  if (DEMO_ID === SOURCE_ID) throw new Error('Demo id matches the real shop');
  const demoId = new ObjectId(DEMO_ID);
  const sourceId = new ObjectId(SOURCE_ID);
  await mongoose.connect(process.env.MONGODB_URI);
  const db = mongoose.connection.db;
  const beforeSource = await sourceStamp(db, sourceId);

  const customers = await db.collection('customers')
    .find({ tenantId: demoId })
    .project({ name: 1, createdAt: 1 })
    .sort({ createdAt: 1, _id: 1 })
    .toArray();
  if (!customers.length) throw new Error('No demo customers found. Nothing was written.');
  const pairs = buildPairs(customers);
  const customersById = new Map(customers.map((customer) => [String(customer._id), customer.label]));

  const loaded = [];
  for (const info of await db.listCollections().toArray()) {
    if (info.name.startsWith('system.') || info.name === 'tenants') continue;
    const docs = await db.collection(info.name).find({ tenantId: demoId }).toArray();
    if (docs.length) loaded.push({ name: info.name, docs });
  }

  const beforeNumbers = { coords: [], money: [] };
  loaded.forEach((group) => group.docs.forEach((doc) => numberStamp(doc, '', beforeNumbers)));

  const summary = [];
  for (const group of loaded) {
    const nextDocs = group.docs.map((doc) => {
      if (group.name === 'customers') {
        const label = customersById.get(String(doc._id));
        const next = rewrite(doc, '', group.name, pairs, new Map());
        if (label) next.name = label;
        return next;
      }
      return rewrite(doc, '', group.name, pairs, new Map());
    });
    group.nextDocs = nextDocs;
    const changed = nextDocs.filter((doc, index) => textStamp(group.docs[index]) !== textStamp(doc)).length;
    summary.push(`${group.name} ${changed}/${group.docs.length}`);
  }

  const afterNumbers = { coords: [], money: [] };
  loaded.forEach((group) => group.nextDocs.forEach((doc) => numberStamp(doc, '', afterNumbers)));
  if (JSON.stringify(beforeNumbers) !== JSON.stringify(afterNumbers)) {
    throw new Error('Prices or coordinates would change. Nothing was written.');
  }

  const login = loaded.find((group) => group.name === 'users')?.nextDocs.find((doc) => doc.email === 'scww+copy');
  if (!login) throw new Error('scww+copy would disappear. Nothing was written.');

  const renamed = loaded.find((group) => group.name === 'customers').nextDocs.map((doc) => doc.name);
  const bad = renamed.filter((name) => !/^Demo Customer \d+$/.test(name));
  if (bad.length) throw new Error(`${bad.length} customers would keep another name. Nothing was written.`);
  if (new Set(renamed).size !== renamed.length) throw new Error('Customer labels would repeat. Nothing was written.');

  const folderGroup = loaded.find((group) => group.name === 'documentfolders');
  if (folderGroup) {
    const existing = await db.collection('documentfolders').find({}).project({ parentId: 1, name: 1, tenantId: 1 }).toArray();
    const taken = new Set();
    for (const folder of existing) {
      if (String(folder.tenantId) === DEMO_ID) continue;
      taken.add(`${String(folder.parentId || '')}:${folder.name}`);
    }
    for (const folder of folderGroup.nextDocs) {
      const key = `${String(folder.parentId || '')}:${folder.name}`;
      if (taken.has(key)) throw new Error('A folder name would collide. Nothing was written.');
      taken.add(key);
    }
  }

  console.log(dryRun ? 'Dry run' : 'Writing demo customer names');
  console.log(`customers ${renamed.length}`);
  console.log(summary.filter((line) => !/ 0\//.test(line)).join('\n'));
  console.log('login kept: scww+copy');
  console.log('prices and coordinates unchanged');

  if (dryRun) {
    await mongoose.disconnect();
    return;
  }

  for (const group of loaded) {
    const ops = [];
    for (let i = 0; i < group.docs.length; i += 1) {
      if (textStamp(group.docs[i]) === textStamp(group.nextDocs[i])) continue;
      const doc = group.nextDocs[i];
      const filter = { _id: doc._id, tenantId: demoId };
      if (String(filter.tenantId) !== DEMO_ID) throw new Error('refusing write outside the demo shop');
      ops.push({ replaceOne: { filter, replacement: doc } });
    }
    for (let i = 0; i < ops.length; i += 200) {
      if (ops.slice(i, i + 200).length) {
        await db.collection(group.name).bulkWrite(ops.slice(i, i + 200), { ordered: true });
      }
    }
  }

  const afterSource = await sourceStamp(db, sourceId);
  if (afterSource !== beforeSource) throw new Error('The real shop changed.');
  const check = await db.collection('customers').find({ tenantId: demoId }).project({ name: 1 }).toArray();
  const stillReal = check.filter((row) => !/^Demo Customer \d+$/.test(row.name));
  if (stillReal.length) throw new Error('Some demo customers still have another name.');
  console.log('real shop unchanged');
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(String(error.message || error).replace(/mongodb(\+srv)?:\/\/\S+/gi, '[database]'));
  try { await mongoose.disconnect(); } catch (disconnectError) { /* already closed */ }
  process.exit(1);
});
