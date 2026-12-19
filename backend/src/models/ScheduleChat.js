const mongoose = require('mongoose');
const tenantScopePlugin = require('./plugins/tenantScopePlugin');

const jobRefSchema = new mongoose.Schema(
  {
    jobId: { type: mongoose.Schema.Types.ObjectId, ref: 'Job' },
    label: { type: String, trim: true, maxlength: 120 },
  },
  { _id: false },
);

const draftSchema = new mongoose.Schema(
  {
    jobId: { type: mongoose.Schema.Types.ObjectId, ref: 'Job' },
    label: { type: String, trim: true, maxlength: 120 },
    body: { type: String, trim: true, maxlength: 1600 },
    phoneLast4: { type: String, trim: true, maxlength: 4 },
    hasPhone: { type: Boolean },
  },
  { _id: true },
);

const messageSchema = new mongoose.Schema(
  {
    role: { type: String, enum: ['user', 'assistant'], required: true },
    content: { type: String, required: true, maxlength: 12000 },
    jobs: { type: [jobRefSchema], default: undefined },
    drafts: { type: [draftSchema], default: undefined },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true },
);

/** One saved schedule assistant conversation. Private to the user who started it. */
const scheduleChatSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'ScheduleChatProject', default: null },
    title: { type: String, trim: true, default: 'New chat', maxlength: 120 },
    messages: { type: [messageSchema], default: [] },
  },
  { timestamps: true },
);

scheduleChatSchema.plugin(tenantScopePlugin);
scheduleChatSchema.index({ userId: 1, updatedAt: -1 });
scheduleChatSchema.index({ userId: 1, projectId: 1, updatedAt: -1 });

module.exports = mongoose.model('ScheduleChat', scheduleChatSchema);
