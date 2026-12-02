const mongoose = require('mongoose');
const tenantScopePlugin = require('./plugins/tenantScopePlugin');

const vehiclePositionSchema = new mongoose.Schema(
  {
    deviceId: {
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
    speedKmh: {
      type: Number,
      default: null,
    },
    altitudeM: {
      type: Number,
      default: null,
    },
    satellites: {
      type: Number,
      default: null,
    },
    recordedAt: {
      type: Date,
      required: true,
    },
  },
  { timestamps: true }
);

vehiclePositionSchema.plugin(tenantScopePlugin);
vehiclePositionSchema.index({ tenantId: 1, deviceId: 1 }, { unique: true });

module.exports = mongoose.model('VehiclePosition', vehiclePositionSchema);
