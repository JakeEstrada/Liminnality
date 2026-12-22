# Schedule Assistant

Technical reference for the shop scheduling chat in Paarth / Liminnality. Built so the office can ask, in plain language, what is coming up, who is next, who is waiting, and who needs a call — and get answers grounded in live jobs, notes, texts, tasks, and the calendar.

**Route:** `/schedule-assistant`  
**API:** `/schedule-chat` (also mounted at `/api/schedule-chat`)  
**Stack:** Vite React + MUI frontend · Express + MongoDB backend · OpenAI Chat Completions with tools

---

## What it is (product)

A ChatGPT-style page under **Operations → Schedule Assistant**.

- Saved conversations per signed-in user (not shared across the company).
- Optional **projects** (folders) with standing instructions that ride along every chat in that project.
- Answers are **not** freeform hallucinations of the schedule. Every turn starts with a deterministic **schedule board** built from Mongo, then the model writes from that board (and optional tool calls for deeper search).
- Job names in a reply become **chips** that open the job overlay.
- The assistant **cannot** send texts, emails, or change job stages. The only write it can perform is `create_task` when the user asks for a reminder.

Typical questions:

- What’s coming up?
- Who is next on the schedule?
- Who should I reach out to?
- Who is waiting on materials?
- Who said they are ready?

---

## Architecture overview

```
Browser (ScheduleAssistantPage)
    │  REST JSON via axios (/schedule-chat)
    ▼
Express (scheduleChat routes + requireAuth)
    │  tenant context from JWT user.tenantId
    ▼
scheduleChatController
    ├── Mongo: ScheduleChat, ScheduleChatProject
    ├── buildScheduleBoard()  → compact JSON of signed work
    ├── OpenAI tool loop (≤ 2 rounds)
    └── tools → scheduleBoardService, assistantDataService, customers, tasks
```

**Design choice:** Prefer one model call with the board already in the system prompt over “model calls `get_schedule_board` first.” Broad questions (“what’s coming up”) used to take two model round-trips (~10–15s). Board injection + a 20s in-memory board cache cut that to roughly one completion for the common case.

---

## Frontend

| File | Role |
| --- | --- |
| `frontend/src/pages/ScheduleAssistantPage.tsx` | Full-page chat UI: left panel (projects + chats), main thread, composer, suggestion chips |
| `frontend/src/components/scheduleAssistant/ChatText.tsx` | Renders assistant markdown (bold headings, bullets) |
| `frontend/src/utils/scheduleChatApi.ts` | Typed client for all `/schedule-chat` endpoints |
| `frontend/src/App.tsx` | Route `/schedule-assistant` |
| `frontend/src/components/layout/Sidebar.tsx` | Nav item under Operations |
| `frontend/src/components/layout/MainLayout.tsx` | Hides the global Site Assistant chat while on this page |

### UI behavior

- URL: `?chat=<id>` opens a chat; `?project=<id>` scopes the left panel / new chat to a project.
- Suggestions are fixed starter prompts (coming up / next / reach out / waiting / ready).
- Sending creates a chat (`POST /chats`) or appends (`POST /chats/:id/messages`). The UI waits for the full reply (no streaming).
- Assistant messages may include `jobs: [{ jobId, label }]`. Chips call `openJobOverlay({ jobId })`.
- Errors: `503` maps to “The assistant is not set up on the server yet.” (missing `OPENAI_API_KEY`).

### Access

- Any authenticated role **except** `shop_view` (403).
- `read_only` can use GET routes; mutating routes follow the same auth middleware as the rest of the app.

---

## Backend routes

`backend/src/routes/scheduleChat.js` — all require auth.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/schedule-chat` | List this user’s projects + chat summaries (max 300 chats) |
| `POST` | `/schedule-chat/chats` | Start a chat with first message → run assistant → save |
| `GET` | `/schedule-chat/chats/:id` | Load full chat + messages |
| `POST` | `/schedule-chat/chats/:id/messages` | Append user message → run assistant → save |
| `PATCH` | `/schedule-chat/chats/:id` | Rename or move to a project |
| `DELETE` | `/schedule-chat/chats/:id` | Delete chat |
| `POST` | `/schedule-chat/projects` | Create project (`name`, optional `instructions`) |
| `PATCH` | `/schedule-chat/projects/:id` | Rename / edit instructions |
| `DELETE` | `/schedule-chat/projects/:id` | Delete project; chats in it become unfiled |

Mounted twice in `server.js`: `/schedule-chat` and `/api/schedule-chat`.

---

## Data models

### `ScheduleChat` (`backend/src/models/ScheduleChat.js`)

- `userId` — owner (private per user)
- `projectId` — optional folder
- `title` — auto from first message (≤ 60 chars) or user rename (≤ 120)
- `messages[]`:
  - `role`: `user` | `assistant`
  - `content` (max 12 000 stored; replies truncated to 8 000 before save)
  - `jobs[]` optional: `{ jobId, label }` for UI chips
  - `createdAt`
- Tenant-scoped via `tenantScopePlugin`
- Caps: keep last **400** messages per chat; send last **16** to the model as history
- User message input clipped to **4 000** characters

### `ScheduleChatProject` (`backend/src/models/ScheduleChatProject.js`)

- `userId`, `name` (≤ 80), `instructions` (≤ 2 000)
- Instructions are appended to the system prompt for every chat in that project

---

## The schedule board (core grounding)

**Builders**

- `backend/src/services/scheduleBoardService.js` → `buildScheduleBoard({ includeSales })`
- Helpers / flags: `backend/src/utils/scheduleBoard.js`
- Tests: `backend/test/scheduleBoard.test.js`

### Which jobs appear

Default board = **signed / shop pipeline** only (`BOARD_STAGES`):

1. `DEPOSIT_PENDING`
2. `CONTRACT_SIGNED`
3. `JOB_PREP`
4. `TAKEOFF_COMPLETE` (UI label: Fabrication)
5. `READY_TO_SCHEDULE`
6. `SCHEDULED`
7. `IN_PRODUCTION`
8. `INSTALLED`

Optional sales stages (`SALES_STAGES`) only when the model calls `get_schedule_board` with `includeSales: true`:

- `APPOINTMENT_SCHEDULED`, `ESTIMATE_IN_PROGRESS`, `ESTIMATE_SENT`, `ENGAGED_DESIGN_REVIEW`, `CONTRACT_OUT`

Excluded: archived, dead estimates, completed closed-out.

### What each job row contains

Built by joining Job + Customer, then SMS, open Tasks, and Appointments:

| Field | Meaning |
| --- | --- |
| `customer`, `title`, `stage`, `city`, `scope` | Identity / stage label / short description |
| `inStageDays` | Days since last stage-change note (or updatedAt) |
| `installDate`, `dateStatus` | `upcoming` / `in progress` / `past` from schedule window |
| `crew`, `crewNotes` | Installers + notes |
| `flags` | Deterministic attention reasons (see below) |
| `notes` | Up to 5 recent human notes (90-day lookback; stage/SMS/worksheet log noise filtered) |
| `texts` | Up to 6 recent SMS matched by jobId, customerId, or phone |
| `openTasks` | Up to 5 incomplete job tasks |
| `appointments` | Upcoming scheduled appointments for job or customer |

Also on the board payload:

- `today` (shop calendar day, America/Los_Angeles)
- `otherOpenTasks` — tasks with no job
- `recentTextsNotOnABoardJob` — inbound SMS in the last 21 days that did not match a board job
- `hint` — short instruction for the model on how to read the board

**Sort:** closest upcoming install first, then stage order, then longest time in stage.

### Deterministic flags (`scheduleFlags`)

These are computed in code and handed to the model as plain strings:

| Flag pattern | When |
| --- | --- |
| Customer texted … and has no reply yet | Last inbound SMS after last outbound |
| No texts or notes in N days | Quiet ≥ 14 days (not on `INSTALLED`) |
| Ready to schedule … with no upcoming install date | `READY_TO_SCHEDULE` and no future install |
| Shop to-do, not for the customer: floor plans / takeoff / hardware | Prep stages with incomplete checklist |
| Deposit not marked paid | Payment schedule deposit item unpaid |
| Back on the bench | `schedule.returnToBench` |

**Important product rule:** “Shop to-do” (floor plans / takeoff / hardware) is **never** a reason to contact the customer. The system prompt forbids putting that language in customer text drafts.

### SMS matching

Texts are indexed by `jobId`, `customerId`, and normalized 10-digit phone (US). A people directory (staff users + employee contacts + customers) names unmatched numbers for the “recent texts not on a board job” list.

### Cache

`currentBoard(tenantId)` in the controller keeps an in-memory map:

- Key: `tenantId`
- TTL: **20 seconds**
- Always built with `includeSales: false` for the prompt; sales board is fetched only if a tool call asks for it

---

## Model loop

**File:** `backend/src/controllers/scheduleChatController.js` → `runScheduleAssistant`  
**HTTP client:** `backend/src/services/openaiChat.js` → `POST https://api.openai.com/v1/chat/completions`

### Models

| Priority | Env / default |
| --- | --- |
| Preferred | `SCHEDULE_AI_MODEL` or **`gpt-4.1-mini`** |
| Fallback | If preferred returns 400/403/404 with “model” in the message → `OPENAI_MODEL` or **`gpt-4o-mini`** |
| Auth | Shared `OPENAI_API_KEY` (same key as the site help assistant) |

`temperature: 0.2` for stable, board-faithful answers.

### One turn

1. Load project instructions (if any).
2. `currentBoard(tenantId)` → inject JSON under the system prompt as `Current schedule board:`.
3. Seed `ctx.jobNames` from board jobs (for chip linking without a second name query).
4. History: last 16 messages (`user` / `assistant` content only).
5. Up to **`MAX_TOOL_ROUNDS = 2`** Chat Completions calls with `tools` + `tool_choice: auto`.
6. If the model still only returns tool calls after the budget, a closing call forces: *“Answer now from what you already have. Do not call tools.”*
7. Truncate reply to 8 000 chars.
8. `jobsMentioned(reply, jobNames)` → attach job chips (full customer name or unique last name ≥ 4 letters).
9. Persist user + assistant messages; auto-title from first user message if still “New chat”.

### Tools the model can call

| Tool | Purpose |
| --- | --- |
| `get_schedule_board` | **Only** for sales/estimates; pass `includeSales: true`. Normal board is already in the prompt. |
| `search_messages` | Keyword / person search over SMS (1–365 days, max 40) |
| `search_job_notes` | Semantic-ish note/task/worksheet search via `assistantDataService` |
| `get_job_details` | Full notes, tasks, recent activity for one `jobId` — **required** before drafting a customer text |
| `get_upcoming_schedule` | Calendar appointments / jobs for the next N days |
| `find_customer_or_job` | Global customer/job search by name, phone, address |
| `create_task` | Creates a task for the signed-in user (only write tool) |

Tool results are appended as `role: tool` messages; failures return `{ error }` JSON so the model can recover.

---

## System prompt (behavior contract)

Defined in `systemPrompt(project)`. High-level rules the model must follow:

1. Ground every answer in shop data; board is already present.
2. Shop week = **Friday–Thursday**, timezone **America/Los_Angeles**; “next week” is resolved from the day a text/note was written.
3. **Who is next:** upcoming install dates first; then Ready to Schedule (longest waiting, but “not ready” goes after ready); then Fabrication / Job Prep / Deposit Pending with what is open.
4. Broad answers use fixed bold headings (skip empty):  
   **Coming up** → **On the job now** → **Next to schedule** → **Waiting on something** → **Everything else**
5. One bullet per job; never list the same customer twice; no tables; no job ids; no dollar amounts / phones unless asked.
6. Reach-out list: only jobs that need contact, most urgent first.
7. Customer drafts: call `get_job_details`, use first name from texts if available, never mention floor plans / takeoff / hardware / checklists / how long a job sat.
8. Cannot send messages or mutate jobs; only `create_task` writes.

Project instructions (if set) are appended as:

> Standing instructions for the "<name>" project: …

---

## Security and tenancy

- `requireAuth` on every route.
- Models use `tenantScopePlugin`; queries run under the user’s tenant AsyncLocalStorage context set by auth.
- Chats and projects are filtered by `userId` — one user’s conversation is not readable by another user in the same tenant.
- `shop_view` is blocked at the controller (`canUse`).
- No OpenAI streaming tokens to the browser; the browser only receives the saved assistant message after the server finishes.

---

## Related files (quick map)

```
backend/src/controllers/scheduleChatController.js   # API + prompt + tool loop + board cache
backend/src/routes/scheduleChat.js
backend/src/models/ScheduleChat.js
backend/src/models/ScheduleChatProject.js
backend/src/services/scheduleBoardService.js        # buildScheduleBoard, searchShopMessages
backend/src/utils/scheduleBoard.js                  # stages, flags, titles, job chip matching
backend/src/services/openaiChat.js                  # shared OpenAI HTTP helper
backend/src/services/assistantDataService.js        # notes search, job details, schedule, tasks
backend/test/scheduleBoard.test.js

frontend/src/pages/ScheduleAssistantPage.tsx
frontend/src/components/scheduleAssistant/ChatText.tsx
frontend/src/utils/scheduleChatApi.ts
docs/PAGES.md                                       # short product note
```

---

## Ops / env

| Variable | Purpose |
| --- | --- |
| `OPENAI_API_KEY` | Required; missing → HTTP 503 |
| `SCHEDULE_AI_MODEL` | Override default `gpt-4.1-mini` |
| `OPENAI_MODEL` | Fallback / default for other assistants |

Deploy: API on Render (`paarth-api`), frontend on Vercel. Pushing `main` ships both. There is no separate Schedule Assistant deploy.

---

## Talking points for a LinkedIn video

1. **Problem:** Scheduling in a stair/woodworking shop lives across stages, notes, SMS, and the calendar. Asking “who is next?” meant a human scrolling three screens.
2. **Product:** A saved chat that answers like a scheduler who already read the board — ChatGPT UX, shop data underneath.
3. **Not a chatbot bolted on:** A **compiled schedule board** (deterministic flags + recent notes/texts) is injected every turn so the model starts grounded.
4. **Speed:** Board preloaded + 20s cache + max two tool rounds so “what’s coming up?” is usually **one** model call.
5. **Safety:** Shop paperwork flags never become customer outreach; drafts must load job details first; the AI cannot send texts or move jobs.
6. **Projects:** Standing instructions per folder (“always prioritize Ready to Schedule without a date”) without retyping them.
7. **Close the loop in the UI:** Named jobs become chips that open the real job card.

---

## What it is not

- Not a vector “email databank” or full company RAG over all historical mail (that was a separate idea, not this feature).
- Not streaming token-by-token UI (yet).
- Not a replacement for the calendar or job stages — it **reads** them and advises.
- Not shared company memory of chats; each user’s threads are private.
