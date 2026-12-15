const mongoose = require('mongoose');
const tenantScopePlugin = require('./plugins/tenantScopePlugin');

const hardwareRuleSchema = new mongoose.Schema(
  {
    appliesTo: {
      type: String,
      enum: ['post', 'connection', 'fitting'],
      required: true,
    },
    postKind: { type: String, default: 'any' },
    material: { type: String, default: 'any' },
    model: { type: String, default: '' },
    mount: { type: String, default: 'any' },
    connectionStyle: { type: String, default: 'any' },
    fittingKind: { type: String, default: '' },
    /** A matching rule with this set adds nothing, and is not "unconfigured". */
    explicitNone: { type: Boolean, default: false },
    lines: {
      type: [
        {
          description: { type: String, default: '' },
          partNumber: { type: String, default: '' },
          quantity: { type: Number, default: 1 },
          unit: { type: String, default: 'ea' },
        },
      ],
      default: [],
    },
  },
  { timestamps: true },
);

hardwareRuleSchema.plugin(tenantScopePlugin);

module.exports = mongoose.model('HardwareRule', hardwareRuleSchema);
