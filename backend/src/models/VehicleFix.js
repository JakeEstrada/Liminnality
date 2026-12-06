const mongoose = require('mongoose');
const tenantScopePlugin = require('./plugins/tenantScopePlugin');

const vehicleFixSchema = new mongoose.Schema(
  {
    deviceId: {
      type: String,
      required: true,
      trim: true,
    },
    readingId: {
      type: String,
      required: true,
      trim: true,
    },
    latitude: {
      type: Number,
      required: true,
    },
    longitude: {
      type: Number,
      required: true,
    },
    speedKmh: { type: Number, default: null },
    altitudeM: { type: Number, default: null },
    satellites: { type: Number, default: null },
    rpm: { type: Number, default: null },
    coolantC: { type: Number, default: null },
    engineLoadPct: { type: Number, default: null },
    throttlePct: { type: Number, default: null },
    fuelLevelPct: { type: Number, default: null },
    intakeC: { type: Number, default: null },
    oilC: { type: Number, default: null },
    fuelRateLph: { type: Number, default: null },
    batteryV: { type: Number, default: null },
    troubleCodes: { type: String, default: null },
    capturedAt: {
      type: Date,
      required: true,
    },
    receivedAt: {
      type: Date,
      required: true,
    },
  },
  { timestamps: true }
);

vehicleFixSchema.plugin(tenantScopePlugin);
vehicleFixSchema.index({ tenantId: 1, deviceId: 1, readingId: 1 }, { unique: true });
vehicleFixSchema.index({ tenantId: 1, deviceId: 1, capturedAt: 1, readingId: 1 });

module.exports = mongoose.model('VehicleFix', vehicleFixSchema);
