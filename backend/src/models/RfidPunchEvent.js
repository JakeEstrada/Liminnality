const mongoose = require('mongoose');
const tenantScopePlugin = require('./plugins/tenantScopePlugin');

const rfidPunchEventSchema = new mongoose.Schema(
  {
    eventId: {
      type: String,
      required: true,
      trim: true,
    },
    kioskId: {
      type: String,
      required: true,
      trim: true,
    },
    deviceLabel: {
      type: String,
      trim: true,
      default: '',
    },
    employeeKey: {
      type: String,
      required: true,
      trim: true,
    },
    displayName: {
      type: String,
      required: true,
      trim: true,
    },
    uid: {
      type: String,
      trim: true,
      default: '',
    },
    /** Original capture instant. */
    capturedAt: {
      type: Date,
      required: true,
    },
    /** Original ISO timestamp, including its offset. */
    capturedAtText: {
      type: String,
      required: true,
      trim: true,
    },
    captureSeq: {
      type: Number,
      default: 0,
    },
    /** in, out, or blank when the kiosk did not know. */
    submittedAction: {
      type: String,
      trim: true,
      default: '',
    },
    /** Action frozen the first time this event was applied. Blank when not applied. */
    action: {
      type: String,
      trim: true,
      default: '',
    },
    outcome: {
      type: String,
      required: true,
      trim: true,
    },
    reason: {
      type: String,
      trim: true,
      default: '',
    },
    receivedAt: {
      type: Date,
      required: true,
    },
    scanId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'RfidScan',
      default: null,
    },
    source: {
      type: String,
      trim: true,
      default: '',
    },
    /** Original API result. Replays return this instead of deciding again. */
    result: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
  },
  { timestamps: true },
);

rfidPunchEventSchema.plugin(tenantScopePlugin);
rfidPunchEventSchema.index({ tenantId: 1, kioskId: 1, eventId: 1 }, { unique: true });
rfidPunchEventSchema.index({ tenantId: 1, employeeKey: 1, capturedAt: 1 });
rfidPunchEventSchema.index({ tenantId: 1, outcome: 1, capturedAt: 1 });

module.exports = mongoose.model('RfidPunchEvent', rfidPunchEventSchema);
