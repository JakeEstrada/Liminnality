# How Paarth works

This is a study guide for moving Paarth from its current MongoDB shape toward a real entity-relationship model. Read it, draw the diagrams, and do the migration yourself. Paste a section into ChatGPT when you want a quiz or a review of *your* diagram. The code in `backend/src/models` is the source of truth if this file and the code ever disagree.

Paarth is the shop system for San Clemente Woodworking. A job moves from the first appointment through estimate, contract, deposit, shop prep, fabrication, scheduling, install, and final payment. Around that job sit the customer, the money documents, the floor plans, the files, the texts, and the payroll week.

The API is Express. The screen is a React app. The database today is MongoDB. Almost every record belongs to one company, called a Tenant.

## What an entity-relationship model is asking

An entity is a thing you can point at and say "that one." A customer, a job, a floor plan, a timesheet week.

An attribute is a fact about that thing. The job's title. The customer's gate code. The week’s hourly rate.

A relationship is how two entities belong together, and the cardinality is how many:

- One customer has many jobs. One job has one customer. That is one-to-many.
- One job has many floor plans. Each floor plan belongs to one job. Also one-to-many.
- A file can be attached to a job, a task, a customer, or a folder. The file still has one home for each of those links. Several optional foreign keys on one entity is a modeling choice you should notice, not copy blindly.
- Hardware on a newel is many lines, and the same hardware code appears on many newels. That is many-to-many, usually solved with a line table that holds the quantity.

A primary key identifies one row. Today that key is Mongo’s `_id`. A foreign key is a copy of another row’s key, stored so you can walk to it. `Job.customerId` is a foreign key to Customer.

Mongo hides this. A job document contains arrays that a relational database would store as their own tables: notes, change orders, payment lines, invoices. Some of those arrays already grew up and became real collections (`Estimate`, `Invoice`, `Contract`, `FloorPlan`) while the old copy stayed on the job. Your job is to see which copy is the real one.

When you draw a box, ask three questions:

1. If I delete the parent, should the children disappear with it, or do they have a life of their own?
2. Do other screens look this thing up without loading the parent?
3. Does this thing need its own history, its own number, or its own permission?

If the answer to 2 or 3 is yes, it wants to be an entity. If the answer to 1 is "it dies with the parent" and nothing else points at it, it can stay a child table with a required foreign key.

## The company boundary

`Tenant` is the company. It has a name and a unique slug. It also holds branding, estimate letterhead, pipeline label overrides, and the Outlook mailbox connection.

Every important collection runs `tenantScopePlugin`. That plugin adds `tenantId` and, on every read and write, limits the query to the company in the current request. A migration that forgets `tenantId` on a table will leak one company’s jobs into another.

`tenantId` is optional in the schema only because old rows and a few maintenance scripts exist. In the product, a row without a company is a bug.

Uniqueness is per company. A user’s email is unique together with `tenantId`, not unique in the whole database. Estimate numbers, invoice numbers, and contract numbers are unique per company. RFID tag ids are unique per company. An employee payroll key is unique per company.

Outlook refresh tokens live on the tenant and are excluded from normal reads. Leave them out of diagrams you share, and out of any sample data.

## The people who log in

`User` is a login. Name, email, mobile, a password hash, a role, and whether an admin has approved them. New users start inactive and pending. Roles are `super_admin`, `admin`, `manager`, `sales`, `installer`, `read_only`, `employee`, and `shop_view`.

A user belongs to one tenant. The same email can exist in another tenant as a different user.

Users are referenced all over the place as "who did this": `createdBy`, `assignedTo`, `uploadedBy`, `archivedBy`, `completedBy`. Those are foreign keys. When you draw them, draw them as lines to User, and write the role of the line on it ("created", "assigned", "uploaded"). One user creates many jobs.

The password hash is an attribute of User. It never travels to the client. A migration copies the hash as an opaque string. It does not re-hash it and it does not put it in a diagram you paste into a chat.

## The customer and the job

`Customer` is the person or company hiring the shop. Name is required. Phones and emails exist in three generations at once: `primaryPhone` / `primaryEmail`, plain `phones` / `emails` arrays, and labeled `contactPhones` / `contactEmails`. Addresses exist as one `address` and as an `addresses` array. `gateCode` lives on the customer. The app writes a gate code only when that field is still blank, so a later worksheet does not overwrite a code the shop already saved.

`source` and `referralCompany` exist on both the customer and the job. They are copies of a sales fact, stored in both places. Decide later which one you treat as the original.

A customer has many jobs. `Job.customerId` is required. The job has its own title, its own `jobAddress`, and its own `jobContact`. A contractor can have one customer record and many job sites. The map pin is `Job.geo`, geocoded from the job address.

Creating a job warns when another job already has the same customer name and street. That warning is a rule in the app, not a unique index. Two jobs with the same name and street are still allowed after the warning.

`Job.stage` is a string. The default board, in order, is:

| Phase | Stage key | Label on the board |
| --- | --- | --- |
| Appointment | `APPOINTMENT_SCHEDULED` | Appointment Scheduled |
| Sales | `ESTIMATE_IN_PROGRESS` | Estimate Current, first 5 days |
| Sales | `ESTIMATE_SENT` | Estimate Sent |
| Sales | `ENGAGED_DESIGN_REVIEW` | Design Review |
| Sales | `CONTRACT_OUT` | Contract Out |
| Readiness | `DEPOSIT_PENDING` | Signed / Deposit Pending |
| Readiness | `JOB_PREP` | Job Prep |
| Readiness | `TAKEOFF_COMPLETE` | Fabrication |
| Readiness | `READY_TO_SCHEDULE` | Ready to Schedule |
| Execution | `SCHEDULED` | Scheduled |
| Execution | `IN_PRODUCTION` | In Production |
| Execution | `INSTALLED` | Installed |
| Execution | `FINAL_PAYMENT_CLOSED` | Final Payment Closed |

`CONTRACT_SIGNED` still exists on old data and is kept out of the visible board.

`stageVersion` starts at 0 and goes up only when the stage changes. Any other edit leaves it alone. Two people moving the same card must compare this number. A save that loses the race does not silently apply the move against whatever stage is in the database now.

A tenant can define extra boards in `PipelineLayout`. A layout has levels, and each level has a list of stage-name strings. `Job.pipelineLayoutId` points at that layout when the job is on a custom board. On the default board the field is empty. Stage labels the tenant has renamed live in `Tenant.pipelineStageOverrides`, keyed by the stage id.

Three paperwork flags sit on the job and are flipped only by a person: `floorPlansComplete`, `takeoffComplete`, `hardwareReady`. Uploading a plan, finishing a drawing, or typing hardware does not turn them on.

`isArchived` is the dead-estimate / put-away path. `isCompletedClosedOut` is a finished job that was closed out. Those are different. `isDeadEstimate` marks an estimate that went quiet. `restoredFromArchiveAt` tells the auto-archive job to leave a restored card alone for a while.

`assignedTo` is one user. The install crew is different: `schedule.installers` and `schedule.entries` are names and date ranges stored inside the job, not user ids. That is a weak relationship. A name string is not a foreign key. When you model the crew, you will have to decide whether an installer must be a User.

## Money, and the two copies of it

This is the part that is easiest to get wrong.

The shop’s real money documents are their own collections:

- `Estimate` belongs to a customer and, when it is about a job, to that job. It has a status (`draft`, `sent`, `approved`, `rejected`, `superseded`, `converted_to_invoice`, `converted_to_contract`, `archived`), an estimate number unique per tenant, and many line items. Line items already have their own ids.
- `Invoice` belongs to a customer, and optionally to a job and an estimate. Status is `draft`, `issued`, `partially_paid`, `paid`, or `void`. `invoiceKind` is `deposit`, `final`, `full`, or `change_order`. It has its own line items, totals, and balance.
- `Contract` belongs to a customer, and optionally to a job and an estimate. Status is `draft`, `issued`, `signed`, or `void`. It has line items, a total, deposit required, deposit received, and `signedAt`.
- `DocumentSequence` hands out the next estimate, invoice, and contract number for a company. The visible number and the sequence integer are both stored on the document.
- `Estimate.derivedDocuments` remembers which invoices and contracts were produced from that estimate.

The job still carries an older copy, and several screens still read it:

- `Job.estimate` and `Job.estimateHistory` are deprecated snapshots. The Estimate collection is the source of truth. Keep the snapshots readable until you have moved every reader, then stop writing them.
- `Job.invoices` is a short list of deposit/final rows appended only by `POST /jobs/:id/invoices`. A generic edit of the job cannot rewrite that list. The Invoice collection is the finance document. Both exist. A migration has to know which invoices were born in which place.
- `Job.contract` is a small block: signed time, deposit required, deposit received. The Contract collection is the document.
- `Job.valueEstimated` and `Job.valueContracted` are the numbers the pipeline card shows.
- `Job.paymentSchedule` is the payment plan for the base contract, excluding change orders. If `items` is empty, readers treat it as the standard 40 percent deposit and 60 percent final. Those two lines are computed at read time. They are not rows until someone customizes the schedule. Each saved line has a label, a percentage or a fixed amount, a due type (`deposit`, `milestone`, `final`, `custom`), a status (`pending`, `invoiced`, `paid`), and a `sortOrder`.
- `Job.changeOrders` are extra amounts on top of the base contract. `billing` is `separate` (its own payment) or `final` (folded into the last milestone). Status is `pending` or `paid`.
- `Job.finalPayment` is the close-out amount, method, and date.
- `Job.commissionLog` is a free-form object for the commission screen. Treat it as a document you do not understand yet. Open a real job and write down the keys before you design a table.

`DepositAllocation` connects a bank deposit to one payment line. The bank side is a Plaid transaction id, unique per tenant. The job side is `jobId` plus `paymentSortOrder`, which matches `paymentSchedule.items[].sortOrder`. The label and due type are copied onto the allocation so the register can render even if the schedule line is later edited. That copy is a snapshot. Your model should keep the foreign key to the payment line, and you can decide whether the snapshot columns stay.

A change order billed as `separate` can become an invoice with `invoiceKind` `change_order`. One billed as `final` changes the last milestone instead of becoming its own invoice. Draw that as a rule, not as a second kind of job.

## The floor plan

A job has many `FloorPlan` rows. Each plan has a name ("Main stair", "Plan 2"), a locked background, a calibration, a list of drawn objects, and shop supplies.

The background is a file already stored on the job: a PDF page or an image. `background` remembers which file and which page. The drawing engine does not redraw the PDF. It draws posts, rails, and the other geometry on top. The original file stays a job file.

`objects` is an untyped list. Each object has a `type`. The ones the shop actually draws are:

- `post` — a newel. It has a position, a name such as "Newel 1", an optional model such as "SC-9", a footprint, a `visualScale`, and hardware lines. Hardware is `{ code, qty }`. The code comes from the shop hardware key in `shared/floorPlanEngine.cjs`. Quantity is a positive integer. The app does not invent quantities.
- `rail` — a bar between points. It has a name such as "Rail 1", the same kind of hardware lines, and snap information when an end lands on a post.
- Older or quieter types still in the document: `wall`, `landing`, `flight`, `fitting`, `mountEdge`, and curve segments on a rail.

Shop supplies are not hardware-key lines and they are not on the posts. They live on the plan as `supplies`: white oak plugs, torque heads, dowels, glue stick, and wedges, each with a quantity. Zero means "not stored."

`HardwareRule` is a company-level lookup, not a child of a plan. A rule matches a post, a connection, or a fitting, and lists parts. The shop has left these empty on purpose. Posts and rails that already carry hardware lines use those lines. A post with no lines can still fall through to a rule. Do not seed rules as part of a migration.

Calibration is "two points on the drawing, and the real distance between them." Lengths before calibration are flagged as unscaled. That block can stay a value object on the plan: it has no identity of its own.

Paperwork flags on the job are independent of whether a plan exists.

If you normalize the drawing, a reasonable first cut is:

- FloorPlan, child of Job
- PlanObject, child of FloorPlan, with a type
- HardwareLine, child of PlanObject, for posts and rails
- PlanSupply, child of FloorPlan
- an optional link from a rail end to the post it snaps to

Draw that and check it against a real plan before you go further. Walls, flights, and fittings can wait until the newel and the rail are right. Saving a plan must not write unrelated job fields.

## Notes, search, and the worksheet

`Job.notes` is the timeline stored inside the job. A note has content, an author id, a saved author name (so the name still shows if the user is gone), a time, and flags: stage change, appointment, SMS in or out, important, and worksheet.

One note is the worksheet. `isWorksheet` marks it. That note is what "Find similar jobs" embeds. The everyday pipeline search is different: it is a case-insensitive match on the job title, in the job list query. Do not merge those two searches.

The worksheet reader leaves the description blank. Extra lines the reader pulls in become one job note, capped at 2000 characters. Verify chips on that screen are warnings for the person reading. They are not stored.

`JobFingerprint` is one row per job, and it is its own collection so the pipeline does not load it with every card. It stores the worksheet text and a vector from `text-embedding-3-small`. Similarity is cosine similarity in the app, with a floor of 0.45 for similar jobs and 0.38 for the memory search. There is no separate vector database. If the embedding call fails, the job save still succeeds.

`JobMemory` is many rows per job: a note, the worksheet, a crew note, or a task. `sourceId` is the id of the thing it was copied from, stored as a string. It also carries an optional vector. Same rule: a memory failure must not fail the job save. Both collections are rebuilt from the job. They are derived data. You can drop and recompute them. You cannot treat them as the only copy of the note.

## Files, tasks, and messages

`File` is an uploaded document or photo. It can point at a job, a task, a customer, a folder, or a combination. `fileType` is `estimate`, `contract`, `photo`, or `other`. `isLocked` is how a floor-plan background stays put. The bytes live on disk or in object storage; the row stores `path` and sometimes `s3Key`.

`DocumentFolder` is a tree. A folder can point at a parent folder.

`Task` is a to-do. It can point at a job and a customer. A task with `isProject` true is a project, and other tasks point at it through `projectTaskId`. Tasks have their own notes. Files can hang off a task.

`Appointment` is a calendar row. It can point at a job and a customer. The job also has `appointment.dateTime` inside the document. Look at both before you decide which one the calendar really uses.

`SmsMessage` is one text. It can point at a user, a job, and a customer. `Job.unreadCustomerSmsCount` is a cached count of unread inbound texts. Cached counts go stale. In a new model, either keep the cache and define when it updates, or compute the count from the messages.

`ScheduledSms` is a text waiting to be sent. It can point at a user, a customer, and an appointment.

`OutlookMessage` is a worksheet email pulled from the company mailbox. It can point at a job once someone attaches it.

`Activity` is a log line. It can point at a job, a task, a customer, a file, and a user. It is history. You append it. You do not edit a job by editing an activity.

## Payroll

The person who punches a clock is not the same entity as the person who logs into Paarth.

`RfidEmployeeProfile` is the payroll person. The key is `employeeKey`, a normalized name such as `felix`, unique per company. It stores the display name, shift start, shift end, break minutes, `ratePerHour`, and `onRoster`. `onRoster` false hides them from the roster and leaves their tag, PIN, and phone in place. The hourly rate lives here, not on the user.

`RfidTag`, `RfidPin`, and `RfidPhone` are the ways that person punches. A tag has a reader uid and an optional `employeeUserId`. The link to a login, when it exists, is on the tag, the PIN, or the phone. The profile itself is joined by the normalized name. That join is fragile. A real model would give the profile a foreign key to User when a login exists, and allow the profile to exist with no login.

`RfidScan` is one read from a tag, PIN, or phone. `RfidPunchEvent` is the interpreted in/out derived from scans.

`RfidTimesheetWeek` is one saved week per employee key and `periodId`. Inside it are the day rows, receipts, extra hours, and travel miles. The shop week is Friday through Thursday, in `America/Los_Angeles`, except Daniel, whose week is Saturday through Friday (`weekStartDay` 6, pay date offset 6 days). That exception is data about one employee, not a global setting.

The check is `grossPay + travelCost + totalReceipts`. A positive receipt increases the check. The sign stays as entered.

`EmployeeContact` is a separate contact list for the shop. Look at it before you fold it into User or into the payroll profile. It may be neither.

## The rest of the company

`Vendor` is a supplier. `Bill` is a recurring bill. Bill stores the vendor as a string, while Vendor is its own collection. Same lesson as the installer name: a string that looks like a relationship is not a foreign key until you make it one.

`PlaidRegisterCache` is a cache of bank rows for one tenant. `DepositAllocation` is the durable link from one of those bank rows to a job payment. The cache can be rebuilt. The allocation cannot.

`WebsiteContent` and `WebsiteAnalyticsEvent` belong to the public site, not to a job.

`UserAuditLog` records changes to users. `DeveloperTask` is internal and is not part of the shop model.

## How to study this

Work in this order. For each step, draw the boxes on paper, name the primary key, name the foreign keys, and write the cardinality on the line. Then open the model file and check yourself.

1. Tenant, User, Customer, Job. Stop when you can explain why the job has its own address.
2. Estimate, its line items, Invoice, Contract, DocumentSequence. Mark `Job.estimate` and `Job.invoices` as legacy snapshots, and say which collection wins.
3. Payment schedule lines, change orders, and deposit allocations. Include the rule that an empty schedule means 40/60 only at read time.
4. FloorPlan, plan objects, hardware lines, supplies. Leave HardwareRule as a company-level table with no rows until someone types a rule.
5. Notes on the job, the single worksheet note, JobFingerprint, and JobMemory. Mark the last two as derived.
6. File and DocumentFolder.
7. The payroll profile, the tag, the week, and the optional link to User.
8. SMS, appointments, tasks.

A good test of a diagram: pick up one real job in your head (a title, a customer, two plans, a deposit, a change order) and walk every line. If a fact has nowhere to live, the diagram is missing an entity. If the same fact lives in two boxes and you have not marked one of them as a snapshot or a cache, the diagram will drift.

## What has to stay true after you move the data

These are product rules. A cleaner schema that breaks one of them is a bug.

- A row belongs to one tenant, and a query from that tenant cannot see another tenant.
- Stage changes bump `stageVersion`. A conflicting move does not fall back to the stage currently stored.
- Empty payment schedules still read as 40 percent deposit and 60 percent final until someone saves custom lines.
- A positive receipt increases the paycheck. The shop week is Friday–Thursday except Daniel’s Saturday–Friday week.
- Floor-plan paperwork switches move only when a person flips them.
- The worksheet description stays empty. Extra worksheet lines are one note, at most 2000 characters. Gate code is saved only when the customer’s gate code is blank.
- The pipeline title search stays a title match. Similar jobs use the fingerprint, with a minimum score of 0.45. Memory search uses 0.38. A failed embedding does not fail the save.
- The original floor-plan file remains a job file. The plan stores geometry on top of it.
- Hardware quantities are whatever the user entered. The migration does not fill them in.
- Estimate, invoice, and contract numbers stay unique per company, and existing numbers stay the same numbers.

## How to use this with ChatGPT

Paste one section at a time. Ask it to quiz you on cardinalities, or to review a diagram you drew. Ask it to point at a relationship in this file that your diagram dropped.

When it proposes a table, check three things against this document before you accept it:

- Is this entity already a collection, an array inside a job, or a cached copy of something else?
- What is the foreign key, and is it required?
- Which product rule above would this table violate?

Keep sample rows fictional. Do not paste `.env`, password hashes, tokens, or a customer’s phone number into the chat.

The models to open while you work are `backend/src/models`. Stage order is `backend/src/utils/stageConfig.js`. The hardware key and the floor-plan math are `shared/floorPlanEngine.cjs`.
