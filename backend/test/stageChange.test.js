const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Job = require('../src/models/Job');
const Activity = require('../src/models/Activity');
const { moveJobStage, updateJob } = require('../src/controllers/jobController');

const userId = new mongoose.Types.ObjectId();
const customerId = new mongoose.Types.ObjectId();

let mongo;
let server;
let baseUrl;

function app() {
  const api = express();
  api.use(express.json());
  api.use((req, _res, next) => {
    req.user = { _id: userId, name: 'Employee One' };
    next();
  });
  api.post('/jobs/:id/move-stage', moveJobStage);
  api.patch('/jobs/:id', updateJob);
  return api;
}

async function listen(api) {
  server = await new Promise((resolve) => {
    const started = api.listen(0, '127.0.0.1', () => resolve(started));
  });
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
}

async function insertJob(fields) {
  const job = await Job.create({
    customerId,
    title: 'Stage race',
    stage: 'JOB_PREP',
    createdBy: userId,
    notes: [],
    ...fields,
  });
  return job;
}

async function postStage(jobId, toStage, expectedStageVersion) {
  const response = await fetch(`${baseUrl}/jobs/${jobId}/move-stage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ toStage, expectedStageVersion, note: `to ${toStage}` }),
  });
  const body = await response.json();
  return { status: response.status, body };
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
  await Job.deleteMany({});
  await Activity.deleteMany({});
});

test('two concurrent stage moves with the same version: one wins and one returns 409', async () => {
  const job = await insertJob({ stage: 'JOB_PREP', stageVersion: 0 });
  const [first, second] = await Promise.all([
    postStage(job._id, 'TAKEOFF_COMPLETE', 0),
    postStage(job._id, 'READY_TO_SCHEDULE', 0),
  ]);

  const results = [first, second].sort((a, b) => a.status - b.status);
  assert.equal(results[0].status, 200);
  assert.equal(results[1].status, 409);
  assert.equal(results[1].body.error, 'stage_conflict');

  const saved = await Job.findById(job._id).lean();
  assert.equal(saved.stage, results[0].body.stage);
  assert.equal(saved.stageVersion, 1);
  assert.equal(results[0].body.stageVersion, 1);
  assert.ok(['TAKEOFF_COMPLETE', 'READY_TO_SCHEDULE'].includes(saved.stage));

  const history = await Activity.find({ jobId: job._id, type: 'stage_change' }).lean();
  assert.equal(history.length, 1);
  assert.equal(history[0].toStage, saved.stage);
  assert.equal(history[0].fromStage, 'JOB_PREP');

  const stageNotes = (saved.notes || []).filter((note) => note.isStageChange);
  assert.equal(stageNotes.length, 1);
});

test('a job saved before stageVersion existed can still move once', async () => {
  const _id = new mongoose.Types.ObjectId();
  await mongoose.connection.collection('jobs').insertOne({
    _id,
    customerId,
    title: 'Older job',
    stage: 'CONTRACT_OUT',
    createdBy: userId,
    notes: [],
  });

  const moved = await postStage(_id, 'DEPOSIT_PENDING', 0);
  assert.equal(moved.status, 200);
  assert.equal(moved.body.stage, 'DEPOSIT_PENDING');
  assert.equal(moved.body.stageVersion, 1);

  const saved = await Job.findById(_id).lean();
  assert.equal(saved.stage, 'DEPOSIT_PENDING');
  assert.equal(saved.stageVersion, 1);
  const history = await Activity.find({ jobId: _id, type: 'stage_change' }).lean();
  assert.equal(history.length, 1);
});

test('saving another field from a stale form does not move the stage backward', async () => {
  const job = await insertJob({
    stage: 'TAKEOFF_COMPLETE',
    stageVersion: 4,
    description: 'original',
  });

  const response = await fetch(`${baseUrl}/jobs/${job._id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      description: 'updated phone note',
      stage: 'JOB_PREP',
    }),
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.stage, 'TAKEOFF_COMPLETE');
  assert.equal(body.stageVersion, 4);
  assert.equal(body.description, 'updated phone note');

  const saved = await Job.findById(job._id).lean();
  assert.equal(saved.stage, 'TAKEOFF_COMPLETE');
  assert.equal(saved.stageVersion, 4);
  assert.equal(saved.description, 'updated phone note');
  const history = await Activity.find({ jobId: job._id, type: 'stage_change' }).lean();
  assert.equal(history.length, 0);
});

test('a stage change with a stale version is rejected and leaves history untouched', async () => {
  const job = await insertJob({
    stage: 'TAKEOFF_COMPLETE',
    stageVersion: 4,
    description: 'original',
  });

  const response = await fetch(`${baseUrl}/jobs/${job._id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      description: 'should stay',
      stage: 'READY_TO_SCHEDULE',
      expectedStageVersion: 2,
    }),
  });
  const body = await response.json();
  assert.equal(response.status, 409);
  assert.equal(body.stage, 'TAKEOFF_COMPLETE');
  assert.equal(body.stageVersion, 4);
  assert.equal(body.stageLabel, 'Fabrication');

  const saved = await Job.findById(job._id).lean();
  assert.equal(saved.stage, 'TAKEOFF_COMPLETE');
  assert.equal(saved.stageVersion, 4);
  assert.equal(saved.description, 'original');
  const history = await Activity.find({ jobId: job._id, type: 'stage_change' }).lean();
  assert.equal(history.length, 0);
});
