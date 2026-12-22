const mongoose = require('mongoose');
const ScheduleChat = require('../models/ScheduleChat');
const ScheduleChatProject = require('../models/ScheduleChatProject');
const Job = require('../models/Job');
const { openaiChat } = require('../services/openaiChat');
const { fetchGlobalCustomerSearchResults } = require('./customerController');
const {
  searchJobNotes,
  fetchJobDetails,
  fetchUpcomingSchedule,
  createShopTask,
} = require('../services/assistantDataService');
const { buildScheduleBoard, searchShopMessages, loadActiveJobNames } = require('../services/scheduleBoardService');
const { shopWeekLabel } = require('../utils/jobMemoryQuery');
const {
  chatTitleFromMessage,
  jobsMentioned,
  extractTextDrafts,
  phoneKey,
} = require('../utils/scheduleBoard');
const { sendSmsViaTwilio, logOutboundSms, normalizeToE164 } = require('./twilioController');

const DEFAULT_MODEL = 'gpt-4.1-mini';
const MAX_TOOL_ROUNDS = 2;
const MAX_MESSAGE_CHARS = 4000;
const HISTORY_MESSAGES = 16;
const MAX_STORED_MESSAGES = 400;

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'get_schedule_board',
      description:
        'Only call this when the user asks about sales estimates, which are not on the schedule board already in the prompt. Pass includeSales true.',
      parameters: {
        type: 'object',
        properties: {
          includeSales: {
            type: 'boolean',
            description: 'Also include estimates and contracts that are out. Only when they ask about sales or estimates.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_messages',
      description:
        'Search text messages with customers and crew by words and/or person. Use for "who said they are ready", "who is waiting on flooring", "what did Joe say about Monday", or any material or phrase. Pass short everyday words.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Words to find, such as "ready next week" or "flooring"' },
          person: { type: 'string', description: 'Customer or crew name to limit the search to' },
          days: { type: 'integer', description: 'How far back to look (1–365). Default 60.' },
          limit: { type: 'integer', description: 'Max texts (1–40). Default 20.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_job_notes',
      description:
        'Search job notes, tasks, and worksheet text by meaning. Use for materials, parts, and anything written on a job rather than texted. Keep part numbers and sizes exact.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'The question in everyday words' },
          since: { type: 'string', description: 'First day to include, YYYY-MM-DD' },
          until: { type: 'string', description: 'Last day to include, YYYY-MM-DD' },
          scope: {
            type: 'string',
            enum: ['all', 'upcoming', 'archived'],
            description: 'upcoming = contract out through ready to schedule',
          },
          limit: { type: 'integer', description: 'Max jobs (1–30)' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_job_details',
      description: 'All notes, tasks, and recent activity for one job. Use the jobId from the board or search.',
      parameters: {
        type: 'object',
        properties: { jobId: { type: 'string', description: '24-character job id' } },
        required: ['jobId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_upcoming_schedule',
      description: 'Appointments and jobs on the calendar for the next days.',
      parameters: {
        type: 'object',
        properties: {
          days: { type: 'integer', description: 'Days ahead (1–30). Default 14.' },
          limit: { type: 'integer', description: 'Max items (1–20)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_customer_or_job',
      description: 'Find a customer or job by name, phone, or address, including ones not on the board.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_task',
      description: 'Create a task for the signed-in user, such as "Call Smith about flooring". Only when they ask for a task or reminder.',
      parameters: {
        type: 'object',
        properties: { title: { type: 'string' } },
        required: ['title'],
      },
    },
  },
];

function systemPrompt(project) {
  const week = shopWeekLabel();
  const lines = [
    'You are Liminnality Assistant for a stair and woodworking shop. You help the office with scheduling, fabrication / shop ordering, job notes, customer texts, and who needs a call — not only the install calendar.',
    `Today is ${week.weekday}, ${week.today}. The shop week runs Friday through Thursday. This shop week is ${week.thisWeek.start} through ${week.thisWeek.end}.`,
    'Ground every answer in shop data. The current operations board is already included below (schedule + shop checklist). Use it for what is coming up, who is next, who is waiting, shop materials still needed, and who to reach out to. Do not call get_schedule_board unless they ask about sales estimates.',
    'Each job may include shop[]: { item, key, status } where status is need, ordered, or received. That checklist comes from shop notes ("Need to order balusters", "Baluster order complete"). For "whose balusters are we waiting to order", list customers where shop has Balusters (or balusters) with status need. Ignore jobs where that item is ordered or received. Same pattern for epoxy, newels, glass, and other shop items.',
    'Read the notes and texts closely. Pull out what the customer or crew actually said: ready dates ("ready next week"), what they are waiting on (flooring, tile, paint, permits, glass, stain, a decision, a deposit), materials ordered or on back order, build details (waterfall, rods, supports), and promises the shop made. Turn "next week" into a real date from the day it was said, and say when it was said.',
    'Who is next: jobs with an upcoming install date in date order. Then Ready to Schedule jobs, longest waiting first, but anyone who said they are not ready goes after the ones who are. Then Fabrication, Job Prep, and Deposit Pending with what is still open.',
    'The "Shop to-do" flag (floor plans, takeoff, hardware) and "Shop: still need …" flags are the shop\'s own paperwork and ordering. They are never a reason to contact a customer. List them as shop to-dos, not as a reach out.',
    'Before you draft a text or email to a customer, call get_job_details for that job and read their latest texts. Write it from the shop, use their first name if a text shows it, and only mention what the customer said or needs to decide. Never mention floor plans, takeoff, hardware, a checklist, flags, or how long a job has sat.',
    'When you draft a customer text, wrap it exactly like this so the office can hit Send after they confirm (use the full customer name from the board):',
    '***DRAFT:Linda August***',
    'Hi Linda, …',
    '***END DRAFT***',
    'You never send the text yourself. Do not invent a phone number. The shop sends from Twilio only after they confirm.',
    'A job needs a reach out when a customer text has no reply, nobody has been in touch for two weeks or more, it is waiting on something with no update, or a promised date is close.',
    'When they ask about a material, part, person, phrase, or fab detail, also call search_messages and search_job_notes if the board shop[] rows are not enough.',
    'For a broad schedule question (what is coming up, who is next, who to call), start with one summary line, then these bold headings in order, skipping empty ones. Each job goes under the first heading that fits:',
    '**Coming up**: dateStatus upcoming, in date order, plus appointments.',
    '**On the job now**: dateStatus in progress.',
    '**Next to schedule**: stage Ready to Schedule with no upcoming date.',
    '**Waiting on something**: a note or text says they are waiting on a material, a decision, a contract, or a deposit, or the job is in Fabrication, Job Prep, or Deposit Pending with a shop to-do open.',
    '**Everything else**: anything left that needs attention.',
    'For a fab / ordering question (whose balusters, what still needs epoxy, what did we order), skip the schedule headings. Answer with one "- " bullet per job that matches, customer name in bold, the item, and its shop status. If none match, say you do not see any.',
    'Never list the same customer twice in one answer. For schedule bullets: the customer name in bold (like **Linda August**), the stage exactly as the board says it, what is going on with where it came from ("texted Dec 12", "note Dec 10"), then "Next:" and the step. When it needs a reach out, the step starts with "Reach out" and says why.',
    'For a narrow question about one customer, person, or material, skip the headings and the summary line. Answer in one to four bullets, each customer once.',
    'For a question about who to reach out to, list only the jobs that need a reach out, most urgent first, and leave the rest out.',
    'You cannot send texts, emails, or change jobs yourself. Offer drafts in the DRAFT markers above; only create_task changes anything on your side.',
    'No tables. No job ids.',
    'Use customer names exactly as the tools return them. Never invent a job, a date, or something someone said. If the data does not say, say you do not see it.',
    'Leave out dollar amounts unless they ask about money. Leave out phone numbers unless they ask.',
  ];
  const instructions = String(project?.instructions || '').trim();
  if (instructions) {
    lines.push('', `Standing instructions for the "${project.name}" project:`, instructions);
  }
  return lines.join('\n');
}

function canUse(req) {
  return Boolean(req.user) && req.user.role !== 'shop_view';
}

function idOrNull(value) {
  if (value == null || value === '') return null;
  return mongoose.isValidObjectId(value) ? new mongoose.Types.ObjectId(String(value)) : undefined;
}

function chatSummary(chat) {
  return {
    id: String(chat._id),
    title: chat.title || 'New chat',
    projectId: chat.projectId ? String(chat.projectId) : null,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
  };
}

function chatPayload(chat) {
  return {
    ...chatSummary(chat),
    messages: (chat.messages || []).map((message) => ({
      id: String(message._id),
      role: message.role,
      content: message.content,
      jobs: (message.jobs || []).map((job) => ({ jobId: String(job.jobId), label: job.label })),
      drafts: (message.drafts || [])
        .filter((draft) => draft?.body)
        .map((draft) => ({
          id: draft._id ? String(draft._id) : undefined,
          jobId: draft.jobId ? String(draft.jobId) : null,
          label: draft.label || 'Customer',
          body: draft.body,
          phoneLast4: draft.phoneLast4 || null,
          hasPhone: Boolean(draft.hasPhone),
        })),
      createdAt: message.createdAt,
    })),
  };
}

function phoneFromJob(job) {
  const customer = job?.customerId && typeof job.customerId === 'object' ? job.customerId : null;
  const candidates = [
    customer?.primaryPhone,
    ...(Array.isArray(customer?.phones) ? customer.phones : []),
    ...(Array.isArray(customer?.contactPhones) ? customer.contactPhones.map((row) => row?.value || row?.phone || row) : []),
    job?.jobContact?.phone,
  ];
  for (const value of candidates) {
    const raw = String(value || '').trim();
    if (!raw) continue;
    if (phoneKey(raw) || normalizeToE164(raw)) return raw;
  }
  return '';
}

async function enrichDrafts(drafts) {
  const list = Array.isArray(drafts) ? drafts : [];
  if (!list.length) return [];
  const ids = [...new Set(list.map((draft) => draft.jobId).filter(Boolean))];
  const jobs = ids.length
    ? await Job.find({ _id: { $in: ids } })
      .populate('customerId', 'name primaryPhone phones contactPhones')
      .select('jobContact customerId')
      .lean()
    : [];
  const byId = new Map(jobs.map((job) => [String(job._id), job]));
  return list.map((draft) => {
    const job = draft.jobId ? byId.get(String(draft.jobId)) : null;
    const phone = phoneFromJob(job);
    const key = phoneKey(phone);
    return {
      jobId: draft.jobId || undefined,
      label: draft.label || job?.customerId?.name || 'Customer',
      body: draft.body,
      phoneLast4: key ? key.slice(-4) : undefined,
      hasPhone: Boolean(key),
    };
  });
}

function projectPayload(project) {
  return {
    id: String(project._id),
    name: project.name,
    instructions: project.instructions || '',
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

function cleanMessage(raw) {
  return String(raw || '').trim().slice(0, MAX_MESSAGE_CHARS);
}

async function findProject(userId, projectId) {
  if (!projectId) return null;
  return ScheduleChatProject.findOne({ _id: projectId, userId });
}

async function runTool(name, args, ctx) {
  const tenantId = ctx.req.user?.tenantId;
  if (!tenantId) return { error: 'No organization context for this account.' };
  if (name === 'get_schedule_board') {
    const key = args.includeSales ? 'withSales' : 'signed';
    if (!ctx.boards[key]) ctx.boards[key] = await buildScheduleBoard({ includeSales: Boolean(args.includeSales) });
    ctx.boards[key].jobs.forEach((job) => ctx.jobNames.set(job.jobId, job));
    return ctx.boards[key];
  }
  if (name === 'search_messages') {
    return searchShopMessages({ query: args.query, person: args.person, days: args.days, limit: args.limit });
  }
  if (name === 'search_job_notes') {
    return searchJobNotes({
      query: args.query,
      since: args.since,
      until: args.until,
      scope: args.scope,
      limit: args.limit,
    });
  }
  if (name === 'get_job_details') {
    const details = await fetchJobDetails({ jobId: args.jobId });
    if (details?.jobId) {
      ctx.jobNames.set(details.jobId, {
        jobId: details.jobId,
        customer: details.customerName || '',
        title: details.title || '',
      });
    }
    return details;
  }
  if (name === 'get_upcoming_schedule') {
    return fetchUpcomingSchedule({ days: args.days, limit: args.limit });
  }
  if (name === 'find_customer_or_job') {
    const results = await fetchGlobalCustomerSearchResults({ tenantId, q: args.query, limit: 10 });
    return { results: results.slice(0, 10) };
  }
  if (name === 'create_task') {
    return createShopTask({ title: args.title, createdBy: ctx.req.user?._id });
  }
  return { error: 'Unknown tool' };
}

const boardCache = new Map();
const BOARD_CACHE_MS = 20000;

async function currentBoard(tenantId) {
  const key = String(tenantId || '');
  const hit = key ? boardCache.get(key) : null;
  if (hit && Date.now() - hit.at < BOARD_CACHE_MS) return hit.board;
  const board = await buildScheduleBoard({ includeSales: false });
  if (key) boardCache.set(key, { at: Date.now(), board });
  return board;
}

async function runScheduleAssistant({ req, history, project }) {
  const board = await currentBoard(req.user?.tenantId);
  const messages = [
    { role: 'system', content: `${systemPrompt(project)}\n\nCurrent schedule board:\n${JSON.stringify(board)}` },
    ...history.map((message) => ({ role: message.role, content: message.content })),
  ];
  const ctx = { req, boards: { signed: board }, jobNames: new Map() };
  (board.jobs || []).forEach((job) => ctx.jobNames.set(job.jobId, job));
  let model = process.env.SCHEDULE_AI_MODEL || DEFAULT_MODEL;
  const ask = async (payload) => {
    try {
      return await openaiChat(payload, { model });
    } catch (error) {
      const modelMissing = [400, 403, 404].includes(error.status) && /model/i.test(String(error.message || ''));
      if (!modelMissing || !model) throw error;
      console.error(`scheduleChat: ${model} unavailable, using the default model`);
      model = undefined;
      return openaiChat(payload);
    }
  };
  let reply = '';

  for (let round = 0; round < MAX_TOOL_ROUNDS && !reply; round += 1) {
    const data = await ask({ messages, tools: TOOLS, tool_choice: 'auto', temperature: 0.2 });
    const msg = data.choices?.[0]?.message;
    if (!msg) throw Object.assign(new Error('Unexpected response from language model.'), { status: 502 });
    messages.push(msg);
    if (!msg.tool_calls?.length) {
      reply = String(msg.content || '').trim();
      break;
    }
    for (const call of msg.tool_calls) {
      let content;
      try {
        const args = call.function?.arguments ? JSON.parse(call.function.arguments) : {};
        content = await runTool(call.function?.name, args, ctx);
      } catch (error) {
        content = { error: error.message || 'Tool failed' };
      }
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(content) });
    }
  }

  if (!reply) {
    const closing = await ask({
      messages: [...messages, { role: 'user', content: 'Answer now from what you already have. Do not call tools.' }],
      temperature: 0.2,
    });
    reply = String(closing.choices?.[0]?.message?.content || '').trim();
  }
  if (!reply) reply = 'I could not put an answer together. Try asking again a different way.';

  if (!ctx.jobNames.size) {
    (await loadActiveJobNames()).forEach((job) => ctx.jobNames.set(job.jobId, job));
  }
  return { reply: reply.slice(0, 8000), jobs: jobsMentioned(reply, [...ctx.jobNames.values()]) };
}

function assistantError(res, error) {
  if (error.code === 'NO_API_KEY') {
    return res.status(503).json({ error: 'The assistant is not set up on the server. OPENAI_API_KEY is missing.' });
  }
  console.error('scheduleChat:', error.message || error);
  const status = error.status && error.status >= 400 && error.status < 600 ? error.status : 500;
  return res.status(status === 401 || status === 403 ? 502 : status).json({
    error: process.env.NODE_ENV === 'development' ? error.message : 'The assistant could not answer. Try again.',
  });
}

async function answerAndSave(req, res, chat, text) {
  const project = await findProject(req.user._id, chat.projectId);
  chat.messages.push({ role: 'user', content: text });
  if (!chat.title || chat.title === 'New chat') chat.title = chatTitleFromMessage(text);
  try {
    const { reply, jobs } = await runScheduleAssistant({
      req,
      history: chat.messages.slice(-HISTORY_MESSAGES),
      project,
    });
    const drafts = await enrichDrafts(extractTextDrafts(reply, jobs));
    chat.messages.push({
      role: 'assistant',
      content: reply,
      jobs: jobs.length ? jobs : undefined,
      drafts: drafts.length ? drafts : undefined,
    });
    if (chat.messages.length > MAX_STORED_MESSAGES) {
      chat.messages = chat.messages.slice(-MAX_STORED_MESSAGES);
    }
    await chat.save();
    return res.json({ chat: chatPayload(chat) });
  } catch (error) {
    return assistantError(res, error);
  }
}

async function sendCustomerText(req, res) {
  if (!canUse(req)) return res.status(403).json({ error: 'Not available on this account.' });
  const jobId = idOrNull(req.body?.jobId);
  const message = String(req.body?.message || '').trim().slice(0, 1600);
  if (!jobId) return res.status(400).json({ error: 'Pick a job for this text.' });
  if (!message) return res.status(400).json({ error: 'The text is empty.' });
  try {
    const job = await Job.findById(jobId)
      .populate('customerId', 'name primaryPhone phones contactPhones')
      .select('jobContact customerId title')
      .lean();
    if (!job) return res.status(404).json({ error: 'Job not found.' });
    const rawPhone = phoneFromJob(job);
    const to = normalizeToE164(rawPhone);
    if (!to) {
      return res.status(400).json({
        error: 'No phone number is on file for this customer. Add one on the job or customer, then try again.',
      });
    }
    const customerId = job.customerId?._id || job.customerId || undefined;
    const data = await sendSmsViaTwilio({ to, message });
    try {
      await logOutboundSms({
        from: data.from,
        to: data.to,
        body: message,
        twilioSid: data.sid,
        deliveryStatus: data.status,
        source: 'adhoc',
        createdBy: req.user?._id,
        tenantId: req.user?.tenantId,
        jobId,
        customerId,
        io: req.app.get('io'),
      });
    } catch (logError) {
      console.error('scheduleChat send log:', logError?.message || logError);
    }
    const name = job.customerId?.name || job.title || 'customer';
    const last4 = phoneKey(to)?.slice(-4);
    return res.json({
      ok: true,
      sid: data.sid,
      to,
      label: name,
      phoneLast4: last4 || null,
    });
  } catch (error) {
    console.error('scheduleChat sendCustomerText:', error?.message || error);
    const status =
      error?.status ||
      (/invalid|required|not configured/i.test(String(error?.message)) ? 400 : 500);
    return res.status(status).json({ error: error?.message || 'Could not send the text.' });
  }
}

async function listOverview(req, res) {
  if (!canUse(req)) return res.status(403).json({ error: 'Not available on this account.' });
  try {
    const [projects, chats] = await Promise.all([
      ScheduleChatProject.find({ userId: req.user._id }).sort({ name: 1 }).lean(),
      ScheduleChat.find({ userId: req.user._id })
        .select('title projectId createdAt updatedAt')
        .sort({ updatedAt: -1 })
        .limit(300)
        .lean(),
    ]);
    return res.json({ projects: projects.map(projectPayload), chats: chats.map(chatSummary) });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Could not load chats.' });
  }
}

async function createProject(req, res) {
  if (!canUse(req)) return res.status(403).json({ error: 'Not available on this account.' });
  const name = String(req.body?.name || '').trim().slice(0, 80);
  if (!name) return res.status(400).json({ error: 'Give the project a name.' });
  try {
    const project = await ScheduleChatProject.create({
      userId: req.user._id,
      name,
      instructions: String(req.body?.instructions || '').trim().slice(0, 2000),
    });
    return res.status(201).json({ project: projectPayload(project) });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Could not create the project.' });
  }
}

async function updateProject(req, res) {
  if (!canUse(req)) return res.status(403).json({ error: 'Not available on this account.' });
  const id = idOrNull(req.params.id);
  if (!id) return res.status(404).json({ error: 'Project not found.' });
  try {
    const project = await findProject(req.user._id, id);
    if (!project) return res.status(404).json({ error: 'Project not found.' });
    if (req.body?.name !== undefined) {
      const name = String(req.body.name || '').trim().slice(0, 80);
      if (!name) return res.status(400).json({ error: 'Give the project a name.' });
      project.name = name;
    }
    if (req.body?.instructions !== undefined) {
      project.instructions = String(req.body.instructions || '').trim().slice(0, 2000);
    }
    await project.save();
    return res.json({ project: projectPayload(project) });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Could not save the project.' });
  }
}

async function deleteProject(req, res) {
  if (!canUse(req)) return res.status(403).json({ error: 'Not available on this account.' });
  const id = idOrNull(req.params.id);
  if (!id) return res.status(404).json({ error: 'Project not found.' });
  try {
    const project = await findProject(req.user._id, id);
    if (!project) return res.status(404).json({ error: 'Project not found.' });
    await ScheduleChat.updateMany({ userId: req.user._id, projectId: id }, { $set: { projectId: null } });
    await ScheduleChatProject.deleteOne({ _id: id, userId: req.user._id });
    return res.json({ ok: true });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Could not delete the project.' });
  }
}

async function getChat(req, res) {
  if (!canUse(req)) return res.status(403).json({ error: 'Not available on this account.' });
  const id = idOrNull(req.params.id);
  if (!id) return res.status(404).json({ error: 'Chat not found.' });
  try {
    const chat = await ScheduleChat.findOne({ _id: id, userId: req.user._id }).lean();
    if (!chat) return res.status(404).json({ error: 'Chat not found.' });
    return res.json({ chat: chatPayload(chat) });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Could not load the chat.' });
  }
}

async function updateChat(req, res) {
  if (!canUse(req)) return res.status(403).json({ error: 'Not available on this account.' });
  const id = idOrNull(req.params.id);
  if (!id) return res.status(404).json({ error: 'Chat not found.' });
  try {
    const chat = await ScheduleChat.findOne({ _id: id, userId: req.user._id }).select('-messages');
    if (!chat) return res.status(404).json({ error: 'Chat not found.' });
    if (req.body?.title !== undefined) {
      const title = String(req.body.title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      if (!title) return res.status(400).json({ error: 'Give the chat a name.' });
      chat.title = title;
    }
    if (req.body?.projectId !== undefined) {
      const projectId = idOrNull(req.body.projectId);
      if (projectId === undefined) return res.status(400).json({ error: 'Project not found.' });
      if (projectId && !(await findProject(req.user._id, projectId))) {
        return res.status(400).json({ error: 'Project not found.' });
      }
      chat.projectId = projectId;
    }
    await chat.save();
    return res.json({ chat: chatSummary(chat) });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Could not save the chat.' });
  }
}

async function deleteChat(req, res) {
  if (!canUse(req)) return res.status(403).json({ error: 'Not available on this account.' });
  const id = idOrNull(req.params.id);
  if (!id) return res.status(404).json({ error: 'Chat not found.' });
  try {
    const result = await ScheduleChat.deleteOne({ _id: id, userId: req.user._id });
    if (!result.deletedCount) return res.status(404).json({ error: 'Chat not found.' });
    return res.json({ ok: true });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Could not delete the chat.' });
  }
}

async function startChat(req, res) {
  if (!canUse(req)) return res.status(403).json({ error: 'Not available on this account.' });
  const text = cleanMessage(req.body?.message);
  if (!text) return res.status(400).json({ error: 'Type a message first.' });
  const projectId = idOrNull(req.body?.projectId);
  if (projectId === undefined) return res.status(400).json({ error: 'Project not found.' });
  try {
    if (projectId && !(await findProject(req.user._id, projectId))) {
      return res.status(400).json({ error: 'Project not found.' });
    }
    const chat = new ScheduleChat({ userId: req.user._id, projectId, title: 'New chat', messages: [] });
    return answerAndSave(req, res, chat, text);
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Could not start the chat.' });
  }
}

async function sendMessage(req, res) {
  if (!canUse(req)) return res.status(403).json({ error: 'Not available on this account.' });
  const id = idOrNull(req.params.id);
  if (!id) return res.status(404).json({ error: 'Chat not found.' });
  const text = cleanMessage(req.body?.message);
  if (!text) return res.status(400).json({ error: 'Type a message first.' });
  try {
    const chat = await ScheduleChat.findOne({ _id: id, userId: req.user._id });
    if (!chat) return res.status(404).json({ error: 'Chat not found.' });
    return answerAndSave(req, res, chat, text);
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Could not send the message.' });
  }
}

module.exports = {
  listOverview,
  createProject,
  updateProject,
  deleteProject,
  getChat,
  updateChat,
  deleteChat,
  startChat,
  sendMessage,
  sendCustomerText,
  runScheduleAssistant,
};
