# Kubernetes across the four projects

Kubernetes runs containers, restarts them when they die, and can run more than one copy. It does not replace the website, the database, or a static host. For these four products the frontends stay on Vercel. The databases stay on Neon, MongoDB Atlas, or a managed Postgres. A cluster would only be a new home for a long-running API or a background worker.

None of the four should move onto a cluster right now. Finantrac is the only one where a later split is worth planning for. The others get slower and more expensive if you add a cluster before there is a second process to run.

| Project | What it is | Right move today |
| --- | --- | --- |
| Finantrac | Multi-tenant bookkeeping, tax-code model, market lab | Keep Render. Split the trainer off the API before you ever rent a cluster. |
| Vettyou | Resume builder and application tracker | Keep the Spring Boot image on Render. Postgres stays managed. |
| Paarth (Liminnality) | Shop ERP for San Clemente Woodworking | Keep the one API process on Render. A second copy would double-send texts. |
| Json2Exam | Personal CS study app | Stay on Vercel. There is no server process to schedule. |

## What a move would actually look like

The same shape fits any of the APIs, if one of them ever needs it:

1. A `Dockerfile` that builds the API and listens on `PORT`.
2. A Deployment with **one** replica.
3. A Service in front of that pod.
4. An Ingress with TLS, and the public API hostname pointed at it.
5. Secrets for the same environment variables the host already has. Those stay out of git.
6. The database stays on Neon, Atlas, or managed Postgres. The cluster disk is a bad place for the books, the shop, or user accounts.
7. The React or Angular build stays on Vercel.

A CronJob is only useful for work that is already safe to run twice, or that claims a row so the second runner finds nothing left to do. Scaling past one replica comes after that, not before.

---

## Finantrac

**Live:** [www.finantrac.com](https://www.finantrac.com). API on Render (`finantrac-api.onrender.com`). Postgres on Neon. Repo: `Finantrac/`.

### Summary

Finantrac is the bookkeeping product. A workspace connects a bank through Plaid, reviews a register, and gets a tax-code suggestion from that workspace’s own stack: merchant preferences, merchant memory, a TypeScript gradient-boosted model, then keyword rules. Approved rows feed the dashboard, budget, and reports. Market Intelligence is a separate paper-trading desk. Ask Finantrac is an OpenAI tool-calling assistant over the ledger.

The repo is a pnpm workspace: `apps/web` (Vite React on Vercel), `apps/api` (Fastify on Render), `packages/db` and `packages/shared`. Local Postgres is a Compose file. Production data is Neon.

Training does not run on the request that saves a category. Corrections queue a job in Postgres (`MLJobs`). The API drains that queue. A job is claimed with `FOR UPDATE SKIP LOCKED`, so a second drainer cannot take the same row. Overnight eligibility can also be triggered with `POST /api/ml-cron`. `workers/intelligence` is a separate Python process for later model training on the market-feature store. The live tax model does not use it.

### Where Kubernetes could sit

The API can stay one replica. The piece that eventually wants its own process is the trainer: a workspace retrain rebuilds the trees from scratch, and today that shares the same Node process as Plaid sync and the register.

A later layout:

- `finantrac-api` — the Fastify process, one replica, the public API.
- `finantrac-trainer` — a second Deployment that only drains `MLJobs`. The skip-locked claim is already the right lock for more than one trainer.
- `finantrac-intelligence` — the Python worker, one replica, once a model is actually registered. The README says no model is registered yet.
- A CronJob that calls `POST /api/ml-cron` on the overnight schedule, or the trainer polls eligibility itself and the HTTP cron goes away.

Neon stays Neon. Vercel stays the website.

### How you would implement it

1. Add a `Dockerfile` for `apps/api` (Node 22, the same build Render runs).
2. Deploy one API replica with `DATABASE_URL`, Plaid, Stripe, OpenAI, and `ML_CRON_SECRET`.
3. Point `finantrac-api` at the ingress. Leave `VITE_API_URL` on Vercel aimed at that host.
4. When a retrain is slow enough to matter, start a second container with a train-only entrypoint that claims `MLJobs`. Do not run the in-process drain and the new worker at the same time until the API drain is switched off.
5. Add the Python worker only after it has a model to train. Until then it is a script, not a service.

Render can do step 4 as a second service without a cluster. That is the step that helps. The cluster is optional after the trainer is its own process and you want several of them.

### Pros

- Retrains stop sharing CPU with someone approving a year of transactions.
- `SKIP LOCKED` means extra trainers do not double-train the same workspace.
- The Python research worker can restart on its own once it exists.
- Rollouts can move the API without restarting a long training job, once those are separate processes.

### Cons

- One Render web service plus a Render background worker covers the split with less to operate.
- A cluster is billed while it is idle. Bookkeeping traffic is bursts around review, not a steady stream of requests.
- The website, Neon, Plaid, and Stripe do not move. You still run those.
- Two drains at once are safe only for the job table. Anything else still in the API process (balance refresh, the cron HTTP handler) has to stay single or be moved into the same claim pattern first.

---

## Vettyou

**Live:** [www.vettyou.com](https://www.vettyou.com) for the Angular app. The Java API is built to run on Render (`backend/Dockerfile`, `vettyou.onrender.com`). Repo: `vettyou/`.

### Summary

Vettyou turns approved, source-backed experience into a resume, tailors it to a pasted job posting, exports a PDF, and tracks the application. The model proposes. Java checks every quote and is the only thing that writes the database.

The site is Angular on Vercel. The API is one Spring Boot process (Java 21): auth, evidence, resumes, jobs, matching, mail, and PDF. PostgreSQL is local Compose (`infra/docker-compose.yml`, the pgvector image) and is meant to be hosted Postgres in production, not a container you keep. Reading a posting and tailoring a resume run on virtual threads inside that process (`JobReadWorker`, `TailorWorker`). On startup they re-queue work left in `reading` or `matching`.

### Where Kubernetes could sit

The Dockerfile is already the container. A Deployment of one replica, plus managed Postgres, is a complete production shape. The workers are not separate programs. They are threads in the API. A second API pod would both try to finish the same posting unless the re-queue becomes a row claim, the way Finantrac’s `MLJobs` table works.

The work that could leave the API later is the slow part: OpenAI reads of a posting, evidence matching, and PDF render. Those could be a worker Deployment once the queue claims a row. IMAP mailbox checks could be a single scheduled pod. Neither exists as its own process today.

### How you would implement it

1. Run the existing `backend/Dockerfile` as one replica. Set `PORT`, the Postgres URL, and the OpenAI key as secrets.
2. Keep Postgres on a managed service. Compose is for the laptop.
3. Point the Vercel `/api` rewrite at the ingress, the same way it points at Render.
4. Leave `replicas: 1` until `JobReadWorker` claims a posting instead of scanning for anything still marked `reading`.
5. Split a worker only after a posting read or a PDF is slow enough to block sign-in and the mailbox.

### Pros

- The image already builds. A Deployment is a short step from the Render service.
- A later worker can restart a long tailor job without bouncing login.
- Health checks and a restart policy match a Java process that should stay up.

### Cons

- Render already runs one container from that Dockerfile. A cluster adds the control plane and nothing the app uses yet.
- Two replicas double-read postings with the worker as it is written.
- pgvector in Compose is a dev database. Running Postgres inside the cluster means you own backups, disk, and upgrades for the evidence library.
- The site is a static Angular build. Kubernetes does not host it any better than Vercel.

---

## Paarth (Liminnality)

**Live:** [www.lit-scww.com](https://www.lit-scww.com). API on Render (`paarth-api.onrender.com`). MongoDB. Repo: this repository.

### Summary

Liminnality is the shop system for San Clemente Woodworking. One job record runs from the estimate through the install and the final payment: pipeline, calendar, payroll, texts, the county map, and the wall display. The frontend is Vite React on Vercel. The API is one Express process. Browsers call it directly. Socket.IO pushes stage changes to the other open screens, including the TV on the shop wall.

There is no separate worker. The API process itself sends scheduled texts every minute, polls Twilio every 10 seconds, syncs the Outlook inbox, and refreshes Plaid once a day. RFID punches, SMS clock-in, and worksheet reads land in that same process.

### Where Kubernetes could sit

Only the API container. One replica. The website stays on Vercel. MongoDB stays on Atlas.

That one replica matters. The SMS poll and the scheduler are loops in the process, not claimed jobs. A second pod sends the same text twice and records the same punch twice. Socket.IO on two pods drops live board updates unless every connection sticks to one pod or the pods share a socket adapter. The shop TV and the office laptop are the reason that live update exists.

A CronJob for the daily Plaid refresh is the only loop that is naturally a schedule. It still has to be the only runner. The 10-second Twilio poll is a bad CronJob. Cron is for minutes, not for a tight poll, and a missed tick is a missed clock-in.

### How you would implement it

1. Containerize `backend/` and run one replica with the same env Render has: `MONGODB_URI`, Twilio, OpenAI, and the rest.
2. Put a session-sticky ingress in front of it if you ever go past one replica. Until the SMS loops have a leader lock, do not go past one.
3. Keep the wall-display and payroll traffic on that single process so a stage drag still reaches every screen.
4. Leave the React app on Vercel. The cluster would be serving `index.html` and nothing else.

### Pros

- A restart policy brings the API back when the process dies, which is what the RFID door and the texts depend on.
- One place to put resource limits so a worksheet read cannot eat the whole machine.
- Later, a worker pod could own the Outlook sync and the daily Plaid pull, after those loops take a lock.

### Cons

- Render already restarts the one process. The shop does not have a second copy of the API to schedule.
- Two replicas double-send customer texts. That is a production bug, not a scaling win.
- Socket.IO across pods is extra infrastructure for a board a handful of people watch.
- The cluster stays billed overnight. The shop does not.
- MongoDB, Twilio, and Vercel remain. The cluster only wraps the Node process.

---

## Json2Exam

**Live:** [Json2Exam.com](https://Json2Exam.com). Repo: `json2quiz/` (package name `cardbox`).

### Summary

Json2Exam is the CS study app. You load a quiz JSON, work a Leitner box, and can ask about the card or hear it read aloud. Courses, notes, and decks ship in the repo. The UI is a Vite React single-page app. Ask and speech are `api/ask.js` and `api/speak.js`, request handlers that call OpenAI and return. Sign-in and progress are the same style of handler (`api/login.js`, `api/signup.js`, `api/progress.js`) with MongoDB Atlas when `MONGODB_URI` is set. Lecture video is on Cloudflare R2. There is no long-running server, no queue, and no Docker file. `vercel.json` sends every non-API path to `index.html`.

### Where Kubernetes could sit

Nowhere in the current app. A request comes in, the function talks to OpenAI or Atlas, the request ends. A cluster would be a Node server waiting between those calls.

The only future piece that is container-shaped is a code grader, if practice cards ever run student code on the server. That grader wants a locked-down container per run. Kubernetes can do that, and so can a single sandbox host. The product does not have that runner. Practice cards run in the browser.

### How you would implement it

You would not. Shipping it as a Deployment means building a Node server that mounts the same `api/` handlers, putting Atlas and the OpenAI key in a Secret, and serving the Vite build from the cluster or from Vercel still. Every study session then depends on a pod that the serverless function does not need.

If a grader is added later, that is one isolated Job or a small pool of sandboxes. The quiz site still stays on Vercel.

### Pros

- A server process would make local progress files (`data/jake-progress.json`) a normal disk, which serverless cannot keep. Atlas already covers that without a cluster.
- A future grader is easier to fence in when it is already a container.

### Cons

- The app is static files plus short functions. A cluster’s smallest bill is larger than that workload.
- Cold pods and an ingress are a worse fit for “read this card aloud” than a function that already does that.
- Video on R2 and quizzes in the repo do not become simpler on a cluster.
- You would own TLS, deploys, and uptime for a study tool one person uses.

---

## Recommendation

Leave all four frontends on Vercel.

Leave the databases where they are: Neon for Finantrac, managed Postgres for Vettyou, Atlas for Paarth and Json2Exam.

Use a cluster only after a project has a second process that must stay up, restart on its own, and scale on a different schedule from the API. Finantrac’s trainer is the first candidate, and a Render background worker is the way to split it. Vettyou’s Dockerfile is enough for one API on Render. Paarth must stay one process until the text loops take a lock. Json2Exam has nothing for Kubernetes to run.
