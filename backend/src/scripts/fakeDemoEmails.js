/**
 * Replace leftover real email addresses on the demo shop only.
 * Usage: node src/scripts/fakeDemoEmails.js --dryRun true|false
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');
const { assignEmailMap, findEmailAddresses, replaceRealEmails } = require('../utils/demoAnonymize');

const DEMO_ID = '69c1ebd6e4d139ef44c48fd6';
const SOURCE_ID = '69c1eb8214c17afd3f01ecf3';
const SKIP_KEYS = new Set(['password', 's3Key', 'path', 'embedding', 'filename']);

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  return process.argv[index + 1];
}

function collect(value, key, found) {
  if (typeof value === 'string') {
    if (SKIP_KEYS.has(key)) return;
    for (const email of findEmailAddresses(value)) found.push(email);
    return;
  }
  if (!value || typeof value !== 'object' || value._bsontype === 'ObjectId' || value instanceof Date) return;
  if (Array.isArray(value)) value.forEach((item) => collect(item, key, found));
  else Object.entries(value).forEach(([childKey, child]) => collect(child, childKey, found));
}

function rewrite(value, key, emailMap) {
  if (typeof value === 'string') {
    if (SKIP_KEYS.has(key)) return value;
    return replaceRealEmails(value, emailMap);
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value == null) return value;
  if (value._bsontype === 'ObjectId' || value instanceof Date || Buffer.isBuffer(value)) return value;
  if (Array.isArray(value)) return value.map((item) => rewrite(item, key, emailMap));
  if (typeof value === 'object') {
    const out = {};
    for (const [childKey, child] of Object.entries(value)) out[childKey] = rewrite(child, childKey, emailMap);
    return out;
  }
  return value;
}

function textStamp(value, key = '') {
  if (typeof value === 'string') return `${key}:${value}`;
  if (!value || typeof value !== 'object' || value._bsontype === 'ObjectId' || value instanceof Date) return '';
  if (Array.isArray(value)) return value.map((item) => textStamp(item, key)).join('\n');
  return Object.entries(value).map(([childKey, child]) => textStamp(child, childKey)).join('\n');
}

async function sourceStamp(db, sourceId) {
  const rows = await db.collection('customers').find({ tenantId: sourceId }).project({ updatedAt: 1 }).toArray();
  const max = rows.reduce((latest, row) => Math.max(latest, new Date(row.updatedAt || 0).getTime() || 0), 0);
  return `${rows.length}:${max}`;
}

async function main() {
  const dryRun = String(arg('dryRun', 'true')) !== 'false';
  const demoId = new ObjectId(DEMO_ID);
  const sourceId = new ObjectId(SOURCE_ID);
  await mongoose.connect(process.env.MONGODB_URI);
  const db = mongoose.connection.db;
  const beforeSource = await sourceStamp(db, sourceId);
  const found = [];
  const loaded = [];
  for (const info of await db.listCollections().toArray()) {
    if (info.name.startsWith('system.')) continue;
    const filter = info.name === 'tenants' ? { _id: demoId } : { tenantId: demoId };
    const docs = await db.collection(info.name).find(filter).toArray();
    if (!docs.length) continue;
    loaded.push({ name: info.name, docs });
    for (const doc of docs) collect(doc, '', found);
  }
  const emailMap = assignEmailMap(found);
  let changedDocs = 0;
  for (const group of loaded) {
    const nextDocs = [];
    for (const doc of group.docs) {
      const next = rewrite(doc, '', emailMap);
      if (textStamp(doc) !== textStamp(next)) changedDocs += 1;
      nextDocs.push(next);
    }
    group.nextDocs = nextDocs;
  }
  const login = loaded.find((group) => group.name === 'users')?.nextDocs.find((doc) => doc.email === 'scww+copy');
  if (!login) throw new Error('scww+copy would disappear. Nothing was written.');
  console.log(dryRun ? 'Dry run' : 'Writing demo emails');
  console.log(`real addresses ${emailMap.size}`);
  console.log(`documents changed ${changedDocs}`);
  console.log('login kept: scww+copy');
  if (dryRun) {
    await mongoose.disconnect();
    return;
  }
  for (const group of loaded) {
    const ops = [];
    for (let i = 0; i < group.docs.length; i += 1) {
      if (textStamp(group.docs[i]) === textStamp(group.nextDocs[i])) continue;
      const doc = group.nextDocs[i];
      const filter = group.name === 'tenants' ? { _id: demoId } : { _id: doc._id, tenantId: demoId };
      if (String(filter.tenantId || filter._id) !== DEMO_ID) throw new Error('refusing write outside the demo shop');
      ops.push({ replaceOne: { filter, replacement: doc } });
    }
    for (let i = 0; i < ops.length; i += 200) {
      if (ops.slice(i, i + 200).length) await db.collection(group.name).bulkWrite(ops.slice(i, i + 200), { ordered: true });
    }
  }
  const afterSource = await sourceStamp(db, sourceId);
  if (afterSource !== beforeSource) throw new Error('The real shop changed.');
  console.log('real shop unchanged');
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error.message || error);
  try { await mongoose.disconnect(); } catch (disconnectError) { /* already closed */ }
  process.exit(1);
});
