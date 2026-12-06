const mongoose = require('mongoose');
const tenantScopePlugin = require('./plugins/tenantScopePlugin');

const rfidScanSchema = new mongoose.Schema(
  {
    uid: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    /** Set when check-in used kiosk PIN instead of RFID */
    pin: {
      type: String,
      trim: true,
      default: '',
    },
    rfidPinId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'RfidPin',
      default: null,
    },
    /** Set when check-in came from an inbound text */
    phone: {
      type: String,
      trim: true,
      default: '',
    },
    rfidPhoneId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'RfidPhone',
      default: null,
    },
    displayName: {
      type: String,
      required: true,
      trim: true,
    },
    rfidTagId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'RfidTag',
      default: null,
    },
    direction: {
      type: String,
      trim: true,
      default: '',
    },
    scannedAt: {
      type: Date,
      required: true,
      default: Date.now,
      index: true,
    },
    source: {
      type: String,
      trim: true,
      default: 'device',
    },
    deviceLabel: {
      type: String,
      trim: true,
      default: '',
    },
    /** When the server accepted the punch. scannedAt stays the original capture time. */
    receivedAt: {
      type: Date,
      default: null,
    },
    eventId: {
      type: String,
      trim: true,
      default: '',
    },
    kioskId: {
      type: String,
      trim: true,
      default: '',
    },
    captureSeq: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true }
);

rfidScanSchema.plugin(tenantScopePlugin);
rfidScanSchema.index({ tenantId: 1, scannedAt: -1 });
rfidScanSchema.index(
  { tenantId: 1, kioskId: 1, eventId: 1 },
  {
    unique: true,
    partialFilterExpression: { eventId: { $gt: '' } },
  },
);

module.exports = mongoose.model('RfidScan', rfidScanSchema);
