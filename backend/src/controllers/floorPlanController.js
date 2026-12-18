const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');
const Job = require('../models/Job');
const File = require('../models/File');
const FloorPlan = require('../models/FloorPlan');
const HardwareRule = require('../models/HardwareRule');
const { getFileStream } = require('./fileController');
const { isS3Configured } = require('../config/s3');
const { getTenantContext } = require('../middleware/tenantContext');
const { buildHardwareSheet } = require('../../../shared/floorPlanEngine.cjs');

const OBJECT_TYPES = new Set(['wall', 'landing', 'flight', 'mountEdge', 'post', 'rail', 'fitting', 'rect', 'shape', 'group']);
const BACKGROUND_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf']);

function canEditRules(user) {
  return Boolean(user && ['super_admin', 'admin', 'manager'].includes(user.role));
}

function rejectReadOnly(req, res) {
  if (req.user?.role === 'read_only') {
    res.status(403).json({ error: 'Read-only accounts cannot change data' });
    return true;
  }
  return false;
}

function isObjectId(value) {
  return mongoose.Types.ObjectId.isValid(String(value || '')) && String(value).length === 24;
}

async function loadJob(id) {
  if (!isObjectId(id)) return null;
  return Job.findById(id);
}

async function loadPlan(jobId, planId) {
  if (!isObjectId(planId)) return null;
  return FloorPlan.findOne({ _id: planId, jobId });
}

function finite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function point(value) {
  if (!value || typeof value !== 'object') return null;
  const x = finite(value.x);
  const y = finite(value.y);
  if (x == null || y == null) return null;
  return { x, y };
}

function sanitizeSnap(snap) {
  if (!snap || typeof snap !== 'object') return null;
  if (!['post', 'wall', 'missing'].includes(snap.kind)) return null;
  if (!snap.targetId) return null;
  const style = ['terminates', 'continues', 'wall'].includes(snap.style)
    ? snap.style
    : snap.kind === 'wall'
      ? 'wall'
      : 'terminates';
  return {
    kind: snap.kind,
    targetId: String(snap.targetId).slice(0, 120),
    style,
    fittingKey: String(snap.fittingKey || '').slice(0, 80),
    fittingKind: String(snap.fittingKind || '').slice(0, 80),
  };
}

/** Paint on a closed shape: a hex color, or 'none' for an outline. Anything else is left off. */
function withFill(target, raw) {
  const text = String(raw ?? '').trim().toLowerCase();
  if (text === 'none' || /^#[0-9a-f]{3,8}$/.test(text)) target.fill = text;
  return target;
}

function hardwareLines(raw) {
  return (Array.isArray(raw.hardware) ? raw.hardware : []).slice(0, 40).map((line) => {
    const code = String(line?.code || '').trim().slice(0, 40);
    const qty = finite(line?.qty);
    if (!code || !(qty > 0)) return null;
    return { code, qty };
  }).filter(Boolean);
}

function sanitizeObject(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!OBJECT_TYPES.has(raw.type)) return null;
  const id = String(raw.id || '').trim().slice(0, 80);
  if (!id) return null;
  const base = { id, type: raw.type };
  if (raw.type === 'post') {
    const mountMode = ['auto', 'top', 'side'].includes(raw.mountMode) ? raw.mountMode : 'auto';
    return {
      ...base,
      name: String(raw.name || '').slice(0, 40),
      kind: raw.kind === 'waterfall' ? 'waterfall' : 'newel',
      material: raw.material === 'iron' ? 'iron' : 'wood',
      model: String(raw.model || '').slice(0, 80),
      mountMode,
      x: finite(raw.x) || 0,
      y: finite(raw.y) || 0,
      visualScale: (() => {
        const value = finite(raw.visualScale);
        if (!(value > 0)) return 1;
        return Math.min(8, Math.max(0.2, value));
      })(),
      footprint: {
        w: finite(raw.footprint?.w),
        d: finite(raw.footprint?.d),
      },
      hardware: hardwareLines(raw),
    };
  }
  if (raw.type === 'rail') {
    const points = (Array.isArray(raw.points) ? raw.points : []).slice(0, 200).map((entry) => {
      const at = point(entry);
      if (!at) return null;
      const snap = sanitizeSnap(entry.snap);
      return snap ? { ...at, snap } : at;
    }).filter(Boolean);
    const segments = (Array.isArray(raw.segments) ? raw.segments : []).slice(0, 200).map((entry) => {
      const through = entry?.curve === 'arc' ? point(entry.through) : null;
      return {
        slope: entry?.slope === 'sloped' ? 'sloped' : 'level',
        pitch: finite(entry?.pitch),
        rise: finite(entry?.rise),
        run: finite(entry?.run),
        fieldInches: finite(entry?.fieldInches),
        curve: through ? 'arc' : '',
        through,
      };
    });
    return {
      ...base,
      name: String(raw.name || '').slice(0, 40),
      profile: String(raw.profile || '').slice(0, 80),
      points,
      segments,
      hardware: hardwareLines(raw),
    };
  }
  if (raw.type === 'wall' || raw.type === 'landing') {
    const points = (Array.isArray(raw.points) ? raw.points : []).slice(0, 200).map(point).filter(Boolean);
    const mountingEdges = (Array.isArray(raw.mountingEdges) ? raw.mountingEdges : [])
      .map((entry) => Number(entry))
      .filter((entry) => Number.isInteger(entry) && entry >= 0 && entry < 200)
      .slice(0, 200);
    const out = { ...base, points, mountingEdges };
    const name = String(raw.name || '').trim().slice(0, 40);
    if (name) out.name = name;
    if (raw.lineStyle === 'dotted') out.lineStyle = 'dotted';
    const weight = finite(raw.lineWeight);
    if (weight === 3 || weight === 6) out.lineWeight = weight;
    return raw.type === 'landing' ? withFill(out, raw.fill) : out;
  }
  if (raw.type === 'shape') {
    const points = (Array.isArray(raw.points) ? raw.points : []).slice(0, 200).map(point).filter(Boolean);
    if (points.length < 3) return null;
    return withFill({ ...base, name: String(raw.name || 'Shape').slice(0, 40), points }, raw.fill);
  }
  if (raw.type === 'flight') {
    const mountingEdges = (Array.isArray(raw.mountingEdges) ? raw.mountingEdges : [])
      .map((entry) => Number(entry))
      .filter((entry) => Number.isInteger(entry) && entry >= 0 && entry < 4);
    return {
      ...base,
      x: finite(raw.x) || 0,
      y: finite(raw.y) || 0,
      rotation: finite(raw.rotation) || 0,
      widthIn: finite(raw.widthIn),
      lengthIn: finite(raw.lengthIn),
      treadCount: Math.max(0, Math.min(80, Math.floor(finite(raw.treadCount) || 0))),
      mountingEdges,
    };
  }
  if (raw.type === 'mountEdge') {
    const a = point(raw.a);
    const b = point(raw.b);
    if (!a || !b) return null;
    return { ...base, a, b };
  }
  if (raw.type === 'rect') {
    const wIn = finite(raw.wIn);
    const dIn = finite(raw.dIn);
    if (!(wIn > 0) || !(dIn > 0)) return null;
    return withFill({
      ...base,
      x: finite(raw.x) || 0,
      y: finite(raw.y) || 0,
      wIn: Math.min(2400, wIn),
      dIn: Math.min(2400, dIn),
      rotation: finite(raw.rotation) || 0,
      name: String(raw.name || '').slice(0, 40),
    }, raw.fill);
  }
  if (raw.type === 'group') {
    const children = sanitizeObjects(raw.children).filter((entry) => entry.type === 'rect' || entry.type === 'group');
    return {
      ...base,
      x: finite(raw.x) || 0,
      y: finite(raw.y) || 0,
      rotation: finite(raw.rotation) || 0,
      name: String(raw.name || 'Group').slice(0, 40),
      children: children.slice(0, 200),
    };
  }
  return {
    ...base,
    x: finite(raw.x) || 0,
    y: finite(raw.y) || 0,
    railId: String(raw.railId || '').slice(0, 80),
    fittingKind: String(raw.fittingKind || '').slice(0, 80),
    sharedKey: String(raw.sharedKey || '').slice(0, 80),
  };
}

function sanitizeObjects(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 2000).map(sanitizeObject).filter(Boolean);
}

function sanitizeCalibration(raw) {
  if (raw == null) return null;
  const a = point(raw.a);
  const b = point(raw.b);
  const inches = finite(raw.inches);
  if (!a || !b || !(inches > 0)) return null;
  return { a, b, inches };
}

function sanitizeBackground(raw) {
  if (raw == null) return null;
  if (!raw || typeof raw !== 'object') return null;
  if (!isObjectId(raw.fileId)) return null;
  const page = Math.max(0, Math.floor(finite(raw.page) || 0));
  return {
    fileId: String(raw.fileId),
    page,
    locked: true,
    width: finite(raw.width),
    height: finite(raw.height),
  };
}

const SUPPLY_KEYS = new Set(['wo-plugs', 'torque-heads', 'dowels-58', 'glue-stick', 'wedges']);

function sanitizeSupplies(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 20).map((line) => {
    const key = String(line?.key || '');
    if (!SUPPLY_KEYS.has(key)) return null;
    const qty = Math.floor(finite(line?.qty) || 0);
    if (!(qty > 0)) return null;
    return { key, qty: Math.min(9999, qty) };
  }).filter(Boolean);
}

function sanitizeSheetScale(raw) {
  const value = finite(raw);
  if (value == null || value <= 0) return 1;
  return Math.min(6, Math.max(0.25, value));
}

function sanitizeSheetOrigin(raw) {
  const limit = 20000;
  const x = finite(raw?.x) || 0;
  const y = finite(raw?.y) || 0;
  return {
    x: Math.max(-limit, Math.min(limit, x)),
    y: Math.max(-limit, Math.min(limit, y)),
  };
}

function serializePlan(plan) {
  const doc = plan.toObject ? plan.toObject() : plan;
  return {
    id: String(doc._id),
    jobId: String(doc.jobId),
    name: doc.name,
    background: doc.background || null,
    calibration: doc.calibration || null,
    sheetScale: sanitizeSheetScale(doc.sheetScale),
    sheetOrigin: sanitizeSheetOrigin(doc.sheetOrigin),
    objects: doc.objects || [],
    supplies: doc.supplies || [],
    updatedAt: doc.updatedAt,
  };
}

function serializeRule(rule) {
  const doc = rule.toObject ? rule.toObject() : rule;
  return {
    id: String(doc._id),
    appliesTo: doc.appliesTo,
    postKind: doc.postKind || 'any',
    material: doc.material || 'any',
    model: doc.model || '',
    mount: doc.mount || 'any',
    connectionStyle: doc.connectionStyle || 'any',
    fittingKind: doc.fittingKind || '',
    explicitNone: Boolean(doc.explicitNone),
    lines: (doc.lines || []).map((line) => ({
      description: line.description || '',
      partNumber: line.partNumber || '',
      quantity: Number(line.quantity) || 0,
      unit: line.unit || 'ea',
    })),
  };
}

async function listRules(req, res) {
  try {
    const rules = await HardwareRule.find({}).sort({ createdAt: 1 });
    res.json({ rules: rules.map(serializeRule) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

function sanitizeRule(raw) {
  if (!raw || !['post', 'connection', 'fitting'].includes(raw.appliesTo)) return null;
  const lines = (Array.isArray(raw.lines) ? raw.lines : []).slice(0, 20).map((line) => ({
    description: String(line?.description || '').slice(0, 160),
    partNumber: String(line?.partNumber || '').slice(0, 80),
    quantity: finite(line?.quantity) || 0,
    unit: String(line?.unit || 'ea').slice(0, 24) || 'ea',
  })).filter((line) => line.description && line.quantity > 0);
  return {
    appliesTo: raw.appliesTo,
    postKind: ['newel', 'waterfall', 'any'].includes(raw.postKind) ? raw.postKind : 'any',
    material: ['wood', 'iron', 'any'].includes(raw.material) ? raw.material : 'any',
    model: String(raw.model || '').slice(0, 80),
    mount: ['top', 'side', 'any'].includes(raw.mount) ? raw.mount : 'any',
    connectionStyle: ['terminates', 'continues', 'wall', 'any'].includes(raw.connectionStyle)
      ? raw.connectionStyle
      : 'any',
    fittingKind: String(raw.fittingKind || '').slice(0, 80),
    explicitNone: Boolean(raw.explicitNone),
    lines: raw.explicitNone ? [] : lines,
  };
}

async function replaceRules(req, res) {
  try {
    if (rejectReadOnly(req, res)) return;
    if (!canEditRules(req.user)) {
      return res.status(403).json({ error: 'Only a manager or admin can edit hardware rules' });
    }
    const incoming = Array.isArray(req.body?.rules) ? req.body.rules : null;
    if (!incoming) return res.status(400).json({ error: 'rules array is required' });
    const rules = incoming.slice(0, 200).map(sanitizeRule).filter(Boolean);
    const { tenantId } = getTenantContext();
    await HardwareRule.deleteMany({});
    const saved = rules.length
      ? await HardwareRule.insertMany(rules.map((rule) => ({ ...rule, tenantId: tenantId || undefined })))
      : [];
    res.json({ rules: saved.map(serializeRule) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

async function listPlans(req, res) {
  try {
    const job = await loadJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    const plans = await FloorPlan.find({ jobId: job._id }).sort({ createdAt: 1 });
    const rules = await HardwareRule.find({}).sort({ createdAt: 1 });
    const serialized = plans.map(serializePlan);
    const sheet = buildHardwareSheet(serialized, rules.map(serializeRule));
    res.json({ plans: serialized, sheet });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

async function createPlan(req, res) {
  try {
    if (rejectReadOnly(req, res)) return;
    const job = await loadJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    const name = String(req.body?.name || 'Floor plan').trim().slice(0, 80) || 'Floor plan';
    const plan = await FloorPlan.create({
      jobId: job._id,
      name,
      background: null,
      calibration: null,
      objects: [],
      supplies: [],
    });
    res.status(201).json({ plan: serializePlan(plan) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

async function updatePlan(req, res) {
  try {
    if (rejectReadOnly(req, res)) return;
    const job = await loadJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    const plan = await loadPlan(job._id, req.params.planId);
    if (!plan) return res.status(404).json({ error: 'Floor plan not found' });

    if (req.body?.name != null) {
      const name = String(req.body.name).trim().slice(0, 80);
      if (!name) return res.status(400).json({ error: 'Plan name is required' });
      plan.name = name;
    }
    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'calibration')) {
      plan.calibration = sanitizeCalibration(req.body.calibration);
      plan.markModified('calibration');
    }
    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'sheetScale')) {
      plan.sheetScale = sanitizeSheetScale(req.body.sheetScale);
    }
    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'sheetOrigin')) {
      plan.sheetOrigin = sanitizeSheetOrigin(req.body.sheetOrigin);
      plan.markModified('sheetOrigin');
    }
    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'objects')) {
      plan.objects = sanitizeObjects(req.body.objects);
      plan.markModified('objects');
    }
    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'supplies')) {
      plan.supplies = sanitizeSupplies(req.body.supplies);
      plan.markModified('supplies');
    }
    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'background')) {
      const background = sanitizeBackground(req.body.background);
      if (req.body.background && !background) {
        return res.status(400).json({ error: 'Background needs a file on this job' });
      }
      if (background) {
        const file = await File.findOne({ _id: background.fileId, jobId: job._id });
        if (!file) return res.status(400).json({ error: 'That file is not on this job' });
        if (!BACKGROUND_MIME.has(file.mimetype)) {
          return res.status(400).json({ error: 'Floor plan background must be a PDF, JPG, PNG, or WebP' });
        }
      }
      plan.background = background;
      plan.markModified('background');
    }

    await plan.save();
    res.json({ plan: serializePlan(plan) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

async function deletePlan(req, res) {
  try {
    if (rejectReadOnly(req, res)) return;
    const job = await loadJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    const plan = await loadPlan(job._id, req.params.planId);
    if (!plan) return res.status(404).json({ error: 'Floor plan not found' });
    await FloorPlan.deleteOne({ _id: plan._id, jobId: job._id });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

async function uploadPlanBackground(req, res) {
  try {
    if (rejectReadOnly(req, res)) return;
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const mime = req.file.mimetype || req.file.contentType;
    if (!BACKGROUND_MIME.has(mime)) {
      return res.status(400).json({ error: 'Floor plan background must be a PDF, JPG, PNG, or WebP' });
    }
    const job = await loadJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    const plan = await loadPlan(job._id, req.params.planId);
    if (!plan) return res.status(404).json({ error: 'Floor plan not found' });

    const onS3 = Boolean(req.file.key || req.file.location);
    const file = await File.create({
      jobId: job._id,
      customerId: job.customerId || undefined,
      filename: req.file.filename || (req.file.key ? path.basename(req.file.key) : 'floor-plan'),
      originalName: req.file.originalname || 'floor-plan',
      mimetype: mime,
      size: req.file.size || 0,
      path: onS3 ? (req.file.location || req.file.key) : req.file.path,
      s3Key: onS3 ? req.file.key : undefined,
      fileType: 'other',
      description: `Floor plan: ${plan.name}`,
      uploadedBy: req.user?._id,
    });

    const page = Math.max(0, Math.floor(finite(req.body?.page) || 0));
    plan.background = {
      fileId: String(file._id),
      page,
      locked: true,
      width: finite(req.body?.width),
      height: finite(req.body?.height),
    };
    plan.markModified('background');
    await plan.save();
    res.status(201).json({ plan: serializePlan(plan), fileId: String(file._id) });
  } catch (error) {
    if (req.file?.path && !req.file.location && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }
    res.status(500).json({ error: error.message });
  }
}

async function getPlanBackground(req, res) {
  try {
    const job = await loadJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    const plan = await loadPlan(job._id, req.params.planId);
    if (!plan?.background?.fileId) return res.status(404).json({ error: 'Floor plan not found' });
    const file = await File.findOne({ _id: plan.background.fileId, jobId: job._id });
    if (!file) return res.status(404).json({ error: 'Floor plan not found' });
    res.setHeader('Content-Type', file.mimetype);
    res.setHeader('Content-Disposition', `inline; filename="${String(file.originalName || 'plan').replace(/"/g, '')}"`);
    res.setHeader('X-Floor-Plan-Page', String(plan.background.page || 0));
    if (!isS3Configured() && file.path && !fs.existsSync(file.path)) {
      return res.status(404).json({ error: 'Floor plan not found' });
    }
    const fileStream = await getFileStream(file);
    fileStream.on('error', () => {
      if (!res.headersSent) res.status(404).json({ error: 'Floor plan not found' });
    });
    fileStream.pipe(res);
  } catch (error) {
    if (!res.headersSent) res.status(404).json({ error: 'Floor plan not found' });
  }
}

module.exports = {
  listRules,
  replaceRules,
  listPlans,
  createPlan,
  updatePlan,
  deletePlan,
  uploadPlanBackground,
  getPlanBackground,
  canEditRules,
};
