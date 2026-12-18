const mongoose = require('mongoose');
const tenantScopePlugin = require('./plugins/tenantScopePlugin');

/** A folder of schedule assistant chats. Instructions ride along with every chat in it. */
const scheduleChatProjectSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    instructions: { type: String, trim: true, default: '', maxlength: 2000 },
  },
  { timestamps: true },
);

scheduleChatProjectSchema.plugin(tenantScopePlugin);

module.exports = mongoose.model('ScheduleChatProject', scheduleChatProjectSchema);
