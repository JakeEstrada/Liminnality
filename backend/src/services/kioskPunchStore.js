const mongoose = require('mongoose');
const RfidPin = require('../models/RfidPin');
const RfidPunchEvent = require('../models/RfidPunchEvent');
const RfidScan = require('../models/RfidScan');
const RfidTag = require('../models/RfidTag');
const RfidTimesheetWeek = require('../models/RfidTimesheetWeek');
const { getConfiguredDeviceKey } = require('../middleware/rfidDeviceAuth');
const { getPayPeriodForDate } = require('./rfidWeekHours');
const {
  applyKioskPunch,
  directoryFromRegistries,
  sameEmployee,
} = require('./kioskPunch');

function transactionsUnsupported(error) {
  const message = String(error?.message || '');
  return (
    message.includes('Transaction numbers are only allowed') ||
    message.includes('Transaction support') ||
    message.includes('does not support transactions') ||
    message.includes('replica set member')
  );
}

function createMongoRepository(capturedAt) {
  function bind(session) {
    const query = (cursor) => (session ? cursor.session(session) : cursor);
    const writeOptions = session ? { session } : {};

    return {
      async findEvent(kioskId, eventId) {
        return query(RfidPunchEvent.findOne({ kioskId, eventId })).lean();
      },
      async findScan(kioskId, eventId) {
        if (!eventId) return null;
        const doc = await query(RfidScan.findOne({ kioskId, eventId })).lean();
        if (!doc) return null;
        return { id: String(doc._id), ...doc };
      },
      async scansFor(filter) {
        const docs = await query(
          RfidScan.find({
            scannedAt: { $gte: filter.start, $lt: filter.end },
          }),
        ).lean();
        return docs.filter((scan) => sameEmployee(scan, filter));
      },
      async manualLock(employeeKey, dayName) {
        const period = getPayPeriodForDate(new Date(capturedAt), employeeKey);
        const timesheet = await query(
          RfidTimesheetWeek.findOne({ employeeKey, periodId: period.id }),
        ).lean();
        const flags = timesheet?.manualByDay?.[dayName];
        if (!flags || typeof flags !== 'object') return null;
        return { in: Boolean(flags.in), out: Boolean(flags.out) };
      },
      async hasEarlierReview(filter) {
        const doc = await query(
          RfidPunchEvent.findOne({
            employeeKey: filter.employeeKey,
            outcome: 'needs_review',
            capturedAt: { $gte: filter.start, $lt: filter.capturedAt },
          }),
        ).lean();
        return Boolean(doc);
      },
      async insertEvent({ input, plan, result, receivedAt }) {
        await RfidPunchEvent.create(
          [
            {
              eventId: input.eventId,
              kioskId: input.kioskId,
              deviceLabel: input.deviceLabel || '',
              employeeKey: input.employeeKey,
              displayName: input.displayName,
              uid: input.uid || '',
              capturedAt: new Date(input.capturedAt),
              capturedAtText: input.capturedAt,
              captureSeq: Number(input.captureSeq) || 0,
              submittedAction: input.action || '',
              action: plan.outcome === 'applied' ? plan.action || '' : '',
              outcome: plan.outcome,
              reason: plan.reason || '',
              receivedAt,
              source: input.source || '',
              result,
            },
          ],
          writeOptions,
        );
      },
      async updateResult(kioskId, eventId, result, scanId) {
        await RfidPunchEvent.updateOne(
          { kioskId, eventId },
          {
            $set: {
              result,
              scanId: scanId || null,
              action: result.action || '',
            },
          },
          writeOptions,
        );
      },
      async insertScan(doc) {
        try {
          const created = await RfidScan.create(
            [
              {
                uid: doc.uid,
                displayName: doc.displayName,
                pin: '',
                scannedAt: doc.scannedAt,
                receivedAt: doc.receivedAt,
                source: doc.source,
                deviceLabel: doc.deviceLabel,
                direction: '',
                eventId: doc.eventId,
                kioskId: doc.kioskId,
                captureSeq: doc.captureSeq || 0,
              },
            ],
            writeOptions,
          );
          const saved = Array.isArray(created) ? created[0] : created;
          return { id: String(saved._id) };
        } catch (error) {
          if (error?.code !== 11000 && !String(error?.message || '').includes('E11000')) throw error;
          const existing = await query(RfidScan.findOne({ kioskId: doc.kioskId, eventId: doc.eventId })).lean();
          if (!existing) throw error;
          return { id: String(existing._id) };
        }
      },
    };
  }

  return {
    async commit(fn) {
      let session = null;
      try {
        session = await mongoose.startSession();
        let value;
        await session.withTransaction(async () => {
          value = await fn(bind(session));
        });
        return value;
      } catch (error) {
        if (!transactionsUnsupported(error)) throw error;
        return fn(bind(null));
      } finally {
        if (session) await session.endSession();
      }
    },
    findEvent(kioskId, eventId) {
      return RfidPunchEvent.findOne({ kioskId, eventId }).lean();
    },
  };
}

async function commitKioskPunch(input, options) {
  return applyKioskPunch(input, createMongoRepository(input.capturedAt), options);
}

async function buildKioskDirectory() {
  const [tags, pins] = await Promise.all([
    RfidTag.find({ isActive: { $ne: false } }).lean(),
    RfidPin.find({ isActive: { $ne: false } }).select('pin displayName').lean(),
  ]);
  return directoryFromRegistries({
    tags,
    pins,
    apiKey: getConfiguredDeviceKey(),
  });
}

async function ensureKioskPunchIndexes() {
  await Promise.all([RfidPunchEvent.createIndexes(), RfidScan.createIndexes()]);
}

module.exports = {
  buildKioskDirectory,
  commitKioskPunch,
  createMongoRepository,
  ensureKioskPunchIndexes,
};
