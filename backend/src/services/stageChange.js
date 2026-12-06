const Job = require('../models/Job');
const Activity = require('../models/Activity');
const { STAGE_LABELS } = require('../utils/stageConfig');

function parseExpectedStageVersion(value) {
  if (value === undefined || value === null || value === '') {
    return { missing: true };
  }
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(n) || n < 0) return { invalid: true };
  return { value: n };
}

/** Jobs created before stageVersion existed are version 0. */
function versionClause(expected) {
  if (expected === 0) {
    return {
      $or: [
        { stageVersion: 0 },
        { stageVersion: null },
        { stageVersion: { $exists: false } },
      ],
    };
  }
  return { stageVersion: expected };
}

async function changedByName(jobId) {
  const row = await Activity.findOne({ jobId, type: 'stage_change' })
    .sort({ createdAt: -1 })
    .populate('createdBy', 'name')
    .lean();
  const createdBy = row?.createdBy;
  if (createdBy && typeof createdBy === 'object' && createdBy.name) {
    return String(createdBy.name);
  }
  return null;
}

/**
 * Set the stage only when the stored version still matches the one the caller decided from.
 * The match and the increment happen in one Mongo write.
 */
async function commitStageChange({
  jobId,
  toStage,
  expectedStageVersion,
  extraSet = {},
  extraUnset = null,
}) {
  if (!STAGE_LABELS[toStage]) {
    return { ok: false, status: 400, body: { error: 'Invalid stage' } };
  }
  const parsed = parseExpectedStageVersion(expectedStageVersion);
  if (parsed.missing) {
    return { ok: false, status: 400, body: { error: 'expectedStageVersion is required' } };
  }
  if (parsed.invalid) {
    return { ok: false, status: 400, body: { error: 'expectedStageVersion must be a whole number' } };
  }

  const update = {
    $set: { stage: toStage, ...extraSet },
    $inc: { stageVersion: 1 },
  };
  if (extraUnset && Object.keys(extraUnset).length) {
    update.$unset = extraUnset;
  }

  const job = await Job.findOneAndUpdate(
    { _id: jobId, ...versionClause(parsed.value) },
    update,
    { new: true }
  );
  if (job) return { ok: true, job };

  const current = await Job.findById(jobId).select('stage stageVersion');
  if (!current) {
    return { ok: false, status: 404, body: { error: 'Job not found' } };
  }
  return {
    ok: false,
    status: 409,
    body: {
      error: 'stage_conflict',
      stage: current.stage,
      stageVersion: current.stageVersion ?? 0,
      stageLabel: STAGE_LABELS[current.stage] || current.stage,
      changedBy: await changedByName(jobId),
    },
  };
}

module.exports = {
  commitStageChange,
  parseExpectedStageVersion,
};
