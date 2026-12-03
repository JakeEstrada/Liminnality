const Tenant = require('../models/Tenant');
const VehiclePosition = require('../models/VehiclePosition');
const { runWithTenantContext } = require('../middleware/tenantContext');
const { preferredShopTenantId } = require('../utils/shopTenant');
const { parseTelemetry, vehicleLabel, isVehicleOnline } = require('../utils/vehicleTelemetry');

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

async function postTelemetry(req, res) {
  const parsed = parseTelemetry(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });

  try {
    const tenantIds = await vehicleTenantIds();
    if (!tenantIds.length) {
      return res.status(503).json({ error: 'Shop tenant is not configured' });
    }
    const sample = parsed.sample;
    await Promise.all(
      tenantIds.map((tenantId) =>
        runWithTenantContext({ tenantId, bypassTenant: false }, () =>
          VehiclePosition.findOneAndUpdate(
            { deviceId: sample.deviceId, tenantId },
            {
              $set: {
                deviceId: sample.deviceId,
                tenantId,
                latitude: sample.latitude,
                longitude: sample.longitude,
                speedKmh: sample.speedKmh,
                altitudeM: sample.altitudeM,
                satellites: sample.satellites,
                recordedAt: sample.recordedAt,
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
              },
            },
            { upsert: true, new: true, setDefaultsOnInsert: true }
          )
        )
      )
    );
    return res.status(204).end();
  } catch (error) {
    console.error('Failed to store vehicle telemetry:', error);
    return res.status(500).json({ error: 'Failed to store vehicle telemetry' });
  }
}

async function getTelemetry(req, res) {
  try {
    const rows = await VehiclePosition.find({}).sort({ recordedAt: -1 }).lean();
    const now = Date.now();
    return res.json({
      vehicles: rows.flatMap((row) => {
        if (!isVehicleOnline(row.recordedAt, now)) return [];
        const recorded = new Date(row.recordedAt).getTime();
        return [{
          deviceId: row.deviceId,
          label: vehicleLabel(row.deviceId),
          latitude: row.latitude,
          longitude: row.longitude,
          speedKmh: row.speedKmh ?? null,
          altitudeM: row.altitudeM ?? null,
          satellites: row.satellites ?? null,
          rpm: row.rpm ?? null,
          coolantC: row.coolantC ?? null,
          engineLoadPct: row.engineLoadPct ?? null,
          throttlePct: row.throttlePct ?? null,
          fuelLevelPct: row.fuelLevelPct ?? null,
          intakeC: row.intakeC ?? null,
          oilC: row.oilC ?? null,
          fuelRateLph: row.fuelRateLph ?? null,
          batteryV: row.batteryV ?? null,
          troubleCodes: row.troubleCodes ?? null,
          timestamp: row.recordedAt,
          ageSeconds: Math.max(0, Math.round((now - recorded) / 1000)),
        }];
      }),
    });
  } catch (error) {
    console.error('Failed to load vehicle telemetry:', error);
    return res.status(500).json({ error: 'Failed to load vehicle telemetry' });
  }
}

module.exports = { postTelemetry, getTelemetry, vehicleTenantIds };
