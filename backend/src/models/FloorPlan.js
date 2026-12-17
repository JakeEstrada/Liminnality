const mongoose = require('mongoose');
const tenantScopePlugin = require('./plugins/tenantScopePlugin');

const floorPlanSchema = new mongoose.Schema(
  {
    jobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Job',
      required: true,
      index: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
    },
    background: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    calibration: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    sheetScale: {
      type: Number,
      default: 1,
    },
    sheetOrigin: {
      x: { type: Number, default: 0 },
      y: { type: Number, default: 0 },
    },
    objects: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    supplies: {
      type: [{
        key: { type: String },
        qty: { type: Number },
      }],
      default: [],
    },
  },
  { timestamps: true },
);

floorPlanSchema.plugin(tenantScopePlugin);
floorPlanSchema.index({ jobId: 1, updatedAt: -1 });

module.exports = mongoose.model('FloorPlan', floorPlanSchema);
