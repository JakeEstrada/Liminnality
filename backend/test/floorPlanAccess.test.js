const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Job = require('../src/models/Job');
const File = require('../src/models/File');
const FloorPlan = require('../src/models/FloorPlan');
const HardwareRule = require('../src/models/HardwareRule');
const { updateJob } = require('../src/controllers/jobController');
const {
  listPlans,
  createPlan,
  updatePlan,
  getPlanBackground,
  replaceRules,
} = require('../src/controllers/floorPlanController');
const { runWithTenantContext } = require('../src/middleware/tenantContext');

const tenantA = new mongoose.Types.ObjectId();
const tenantB = new mongoose.Types.ObjectId();
const userA = new mongoose.Types.ObjectId();
const customerId = new mongoose.Types.ObjectId();

let mongo;
let server;
let baseUrl;

function app() {
  const api = express();
  api.use(express.json());
  api.use((req, _res, next) => {
    const tenantId = req.header('x-tenant-id');
    req.user = {
      _id: req.header('x-user-id') || userA,
      name: 'Shop',
      role: req.header('x-role') || 'admin',
    };
    runWithTenantContext({ tenantId }, () => next());
  });
  api.get('/jobs/floor-plan-rules', (_req, res) => res.json({ ok: true }));
  api.put('/jobs/floor-plan-rules', replaceRules);
  api.get('/jobs/:id/floor-plans', listPlans);
  api.post('/jobs/:id/floor-plans', createPlan);
  api.patch('/jobs/:id/floor-plans/:planId', updatePlan);
  api.get('/jobs/:id/floor-plans/:planId/background', getPlanBackground);
  api.patch('/jobs/:id', updateJob);
  return api;
}

async function listen(api) {
  server = await new Promise((resolve) => {
    const started = api.listen(0, '127.0.0.1', () => resolve(started));
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
}

function headers(tenantId, extra = {}) {
  return {
    'content-type': 'application/json',
    'x-tenant-id': String(tenantId),
    ...extra,
  };
}

async function insertJob(tenantId, fields = {}) {
  return Job.create({
    tenantId,
    customerId,
    title: 'Brodie stair',
    description: 'Oak rail',
    stage: 'JOB_PREP',
    createdBy: userA,
    floorPlansComplete: false,
    hardwareReady: false,
    ...fields,
  });
}

test.before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await listen(app());
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

test.beforeEach(async () => {
  await Promise.all([
    Job.deleteMany({}).setOptions({ bypassTenant: true }),
    FloorPlan.deleteMany({}).setOptions({ bypassTenant: true }),
    File.deleteMany({}).setOptions({ bypassTenant: true }),
    HardwareRule.deleteMany({}).setOptions({ bypassTenant: true }),
  ]);
});

test('another tenant cannot read or change plans or the background', async () => {
  const job = await insertJob(tenantA);
  const created = await fetch(`${baseUrl}/jobs/${job._id}/floor-plans`, {
    method: 'POST',
    headers: headers(tenantA),
    body: JSON.stringify({ name: 'Main stair' }),
  });
  assert.equal(created.status, 201);
  const { plan } = await created.json();

  const outsider = await fetch(`${baseUrl}/jobs/${job._id}/floor-plans`, { headers: headers(tenantB) });
  assert.equal(outsider.status, 404);

  const outsiderWrite = await fetch(`${baseUrl}/jobs/${job._id}/floor-plans/${plan.id}`, {
    method: 'PATCH',
    headers: headers(tenantB),
    body: JSON.stringify({ name: 'Stolen' }),
  });
  assert.equal(outsiderWrite.status, 404);

  const outsiderFile = await fetch(`${baseUrl}/jobs/${job._id}/floor-plans/${plan.id}/background`, {
    headers: headers(tenantB),
  });
  assert.equal(outsiderFile.status, 404);

  const still = await FloorPlan.findById(plan.id).setOptions({ bypassTenant: true }).lean();
  assert.equal(still.name, 'Main stair');
});

test('saving a floor plan leaves the job and its paperwork switches alone', async () => {
  const job = await insertJob(tenantA);
  const created = await fetch(`${baseUrl}/jobs/${job._id}/floor-plans`, {
    method: 'POST',
    headers: headers(tenantA),
    body: JSON.stringify({ name: 'Main stair' }),
  });
  const { plan } = await created.json();
  const saved = await fetch(`${baseUrl}/jobs/${job._id}/floor-plans/${plan.id}`, {
    method: 'PATCH',
    headers: headers(tenantA),
    body: JSON.stringify({
      objects: [
        {
          id: 'post-1',
          type: 'post',
          kind: 'newel',
          material: 'wood',
          model: '3-1/2',
          mountMode: 'side',
          x: 12,
          y: 4,
          footprint: { w: 3.5, d: 3.5 },
        },
      ],
    }),
  });
  assert.equal(saved.status, 200);

  const patched = await fetch(`${baseUrl}/jobs/${job._id}`, {
    method: 'PATCH',
    headers: headers(tenantA),
    body: JSON.stringify({ description: 'Oak rail and landing' }),
  });
  assert.equal(patched.status, 200);

  const jobAfter = await Job.findById(job._id).setOptions({ bypassTenant: true }).lean();
  assert.equal(jobAfter.title, 'Brodie stair');
  assert.equal(jobAfter.description, 'Oak rail and landing');
  assert.equal(jobAfter.stage, 'JOB_PREP');
  assert.equal(jobAfter.floorPlansComplete, false);
  assert.equal(jobAfter.hardwareReady, false);

  const reloaded = await fetch(`${baseUrl}/jobs/${job._id}/floor-plans`, { headers: headers(tenantA) });
  const body = await reloaded.json();
  assert.equal(body.plans.length, 1);
  assert.equal(body.plans[0].objects[0].mountMode, 'side');
  assert.equal(body.plans[0].objects[0].kind, 'newel');
});

test('drawn lines, arcs, closed shapes, and paint survive a save', async () => {
  const job = await insertJob(tenantA);
  const created = await fetch(`${baseUrl}/jobs/${job._id}/floor-plans`, {
    method: 'POST',
    headers: headers(tenantA),
    body: JSON.stringify({ name: 'Main stair' }),
  });
  const { plan } = await created.json();
  const saved = await fetch(`${baseUrl}/jobs/${job._id}/floor-plans/${plan.id}`, {
    method: 'PATCH',
    headers: headers(tenantA),
    body: JSON.stringify({
      objects: [
        { id: 'line-1', type: 'wall', name: 'Line', points: [{ x: 0, y: 0 }, { x: 30, y: 0 }], mountingEdges: [] },
        { id: 'arc-1', type: 'wall', name: 'Arc', points: [{ x: 0, y: 0 }, { x: 15, y: 10 }, { x: 30, y: 0 }], mountingEdges: [] },
        { id: 'shape-1', type: 'shape', name: 'Shape', fill: '#C62828', points: [{ x: 0, y: 0 }, { x: 30, y: 5 }, { x: 25, y: 40 }, { x: 0, y: 30 }] },
        { id: 'rect-1', type: 'rect', x: 0, y: 0, wIn: 12, dIn: 10, fill: 'none' },
        { id: 'rect-2', type: 'rect', x: 0, y: 0, wIn: 12, dIn: 10, fill: 'url(javascript:alert(1))' },
      ],
    }),
  });
  assert.equal(saved.status, 200);

  const reloaded = await fetch(`${baseUrl}/jobs/${job._id}/floor-plans`, { headers: headers(tenantA) });
  const objects = (await reloaded.json()).plans[0].objects;
  const byId = Object.fromEntries(objects.map((obj) => [obj.id, obj]));
  assert.equal(byId['line-1'].name, 'Line');
  assert.equal(byId['arc-1'].name, 'Arc');
  assert.equal(byId['arc-1'].points.length, 3);
  assert.equal(byId['shape-1'].type, 'shape');
  assert.equal(byId['shape-1'].fill, '#c62828');
  assert.equal(byId['shape-1'].points.length, 4);
  assert.equal(byId['rect-1'].fill, 'none');
  assert.equal(byId['rect-2'].fill, undefined);
});

test('an older job with no plans still opens', async () => {
  const job = await insertJob(tenantA, { title: 'Older job' });
  const listed = await fetch(`${baseUrl}/jobs/${job._id}/floor-plans`, { headers: headers(tenantA) });
  assert.equal(listed.status, 200);
  const body = await listed.json();
  assert.deepEqual(body.plans, []);
  const jobAfter = await Job.findById(job._id).setOptions({ bypassTenant: true }).lean();
  assert.equal(jobAfter.title, 'Older job');
  assert.equal(jobAfter.floorPlansComplete, false);
});

test('a background file from another job is rejected', async () => {
  const job = await insertJob(tenantA);
  const other = await insertJob(tenantA, { title: 'Other' });
  const created = await fetch(`${baseUrl}/jobs/${job._id}/floor-plans`, {
    method: 'POST',
    headers: headers(tenantA),
    body: JSON.stringify({ name: 'Main stair' }),
  });
  const { plan } = await created.json();
  const file = await File.create({
    tenantId: tenantA,
    jobId: other._id,
    filename: 'other.pdf',
    originalName: 'other.pdf',
    mimetype: 'application/pdf',
    size: 10,
    path: '/tmp/other.pdf',
    uploadedBy: userA,
  });
  const attached = await fetch(`${baseUrl}/jobs/${job._id}/floor-plans/${plan.id}`, {
    method: 'PATCH',
    headers: headers(tenantA),
    body: JSON.stringify({ background: { fileId: String(file._id), page: 1, locked: false } }),
  });
  assert.equal(attached.status, 400);
});

test('a salesperson cannot replace shop hardware rules', async () => {
  const denied = await fetch(`${baseUrl}/jobs/floor-plan-rules`, {
    method: 'PUT',
    headers: headers(tenantA, { 'x-role': 'sales' }),
    body: JSON.stringify({ rules: [] }),
  });
  assert.equal(denied.status, 403);

  const saved = await fetch(`${baseUrl}/jobs/floor-plan-rules`, {
    method: 'PUT',
    headers: headers(tenantA, { 'x-role': 'admin' }),
    body: JSON.stringify({
      rules: [
        {
          appliesTo: 'post',
          postKind: 'newel',
          material: 'wood',
          mount: 'top',
          lines: [{ description: 'Hanger bolt', partNumber: '', quantity: 2, unit: 'ea' }],
        },
      ],
    }),
  });
  assert.equal(saved.status, 200);
  const body = await saved.json();
  assert.equal(body.rules[0].lines[0].description, 'Hanger bolt');
  assert.equal(body.rules[0].lines[0].quantity, 2);

  const otherTenant = await HardwareRule.find({}).setOptions({ bypassTenant: true }).lean();
  assert.equal(String(otherTenant[0].tenantId), String(tenantA));
});
