const Tenant = require('../models/Tenant');
const VehicleFix = require('../models/VehicleFix');
const VehiclePosition = require('../models/VehiclePosition');
const { runWithTenantContext } = require('../middleware/tenantContext');
const { preferredShopTenantId } = require('../utils/shopTenant');
const {
  parseTelemetry,
  isNewerCapture,
  presentVehicle,
  readingStorageKey,
} = require('../utils/vehicleTelemetry');

const POSITION_ATTEMPTS = 5;
const TRAIL_LIMIT = 200;
const TRAIL_WINDOW_MS = 12 * 60 * 60 * 1000;

async function vehicleTenantIds() {
  const raw = String(process.env.VEHICLE_TENANT_SLUGS || '').trim();
  if (!raw) {
    const id = await preferredShopTenantId();
    return id ? [id] : [];
  }
  const slugs = raw
    .split(',')
    .map((slug) => slug.trim().toLowerCase())
    .filter(Boolean);
  const tenants = await Tenant.find({ slug: { $in: slugs } })
    .select('_id')
    .setOptions({ bypassTenant: true })
    .lean();
  return tenants.map((tenant) => String(tenant._id));
}

function duplicateKey(error) {
  return Boolean(error && (error.code === 11000 || error.code === 11001));
}

function historyDocument(sample, readingId, receivedAt) {
  return {
    deviceId: sample.deviceId,
    readingId,
    latitude: sample.latitude,
    longitude: sample.longitude,
    speedKmh: sample.speedKmh,
    altitudeM: sample.altitudeM,
    satellites: sample.satellites,
    rpm: sample.rpm,
    coolantC: sample.coolantC,
    engineLoadPct: sample.engineLoadPct,
    throttlePct: sample.throttlePct,
    fuelLevelPct: sample.fuelLevelPct,
    intakeC: sample.intakeC,
    oilC: sample.oilC,
    fuelRateLph: sample.fuelRateLph,
    batteryV: sample.batteryV,
    troubleCodes: sample.troubleCodes,
    capturedAt: sample.recordedAt,
    receivedAt,
  };
}

function positionDocument(sample, readingId, receivedAt) {
  return {
    ...historyDocument(sample, readingId, receivedAt),
    capturedAt: sample.recordedAt,
    recordedAt: sample.recordedAt,
    lastContactAt: receivedAt,
  };
}

async function rememberFix(sample, readingId, receivedAt) {
  try {
    await VehicleFix.create(historyDocument(sample, readingId, receivedAt));
    return false;
  } catch (error) {
    if (duplicateKey(error)) return true;
    throw error;
  }
}

async function advancePosition(sample, readingId, receivedAt) {
  const incoming = { capturedAt: sample.recordedAt, readingId };
  for (let attempt = 0; attempt < POSITION_ATTEMPTS; attempt += 1) {
    const current = await VehiclePosition.findOne({ deviceId: sample.deviceId });
    if (!current) {
      try {
        await VehiclePosition.create(positionDocument(sample, readingId, receivedAt));
        return;
      } catch (error) {
        if (duplicateKey(error)) continue;
        throw error;
      }
    }

    const held = {
      capturedAt: current.capturedAt || current.recordedAt,
      readingId: current.readingId || '',
    };
    const newer = isNewerCapture(incoming, held);
    const filter = {
      _id: current._id,
      recordedAt: current.recordedAt,
      readingId: current.readingId ?? null,
    };
    const update = newer
      ? { $set: positionDocument(sample, readingId, receivedAt) }
      : { $set: { lastContactAt: receivedAt } };
    const result = await VehiclePosition.updateOne(filter, update);
    if (result.matchedCount === 1) return;
  }
  throw new Error('Vehicle position changed during update');
}

async function storeForTenant(sample, receivedAt) {
  const readingId = readingStorageKey(sample);
  await rememberFix(sample, readingId, receivedAt);
  await advancePosition(sample, readingId, receivedAt);
}

async function postTelemetry(req, res) {
  const parsed = parseTelemetry(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });

  try {
    const tenantIds = await vehicleTenantIds();
    if (!tenantIds.length) {
      return res.status(503).json({ error: 'Shop tenant is not configured' });
    }
    const sample = parsed.sample;
    const receivedAt = new Date();
    await Promise.all(
      tenantIds.map((tenantId) =>
        runWithTenantContext({ tenantId, bypassTenant: false }, () => storeForTenant(sample, receivedAt))
      )
    );
    return res.status(204).end();
  } catch (error) {
    console.error('Failed to store vehicle telemetry:', error);
    return res.status(500).json({ error: 'Failed to store vehicle telemetry' });
  }
}

async function trailFor(deviceId, now) {
  const since = new Date(now - TRAIL_WINDOW_MS);
  const points = await VehicleFix.find({
    deviceId,
    capturedAt: { $gte: since },
  })
    .sort({ capturedAt: -1, readingId: -1 })
    .limit(TRAIL_LIMIT)
    .select('latitude longitude capturedAt readingId')
    .lean();
  points.reverse();
  return points.map((point) => ({
    latitude: point.latitude,
    longitude: point.longitude,
    timestamp: point.capturedAt,
    readingId: point.readingId,
  }));
}

async function getTelemetry(req, res) {
  try {
    const rows = await VehiclePosition.find({}).lean();
    const now = Date.now();
    const vehicles = [];
    for (const row of rows) {
      const contact = row.lastContactAt || row.updatedAt || row.capturedAt || row.recordedAt;
      const view = presentVehicle({ ...row, lastContactAt: contact }, [], now);
      if (!view) continue;
      view.trail = await trailFor(row.deviceId, now);
      vehicles.push(view);
    }
    vehicles.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    return res.json({ vehicles });
  } catch (error) {
    console.error('Failed to load vehicle telemetry:', error);
    return res.status(500).json({ error: 'Failed to load vehicle telemetry' });
  }
}

module.exports = { postTelemetry, getTelemetry, vehicleTenantIds };
