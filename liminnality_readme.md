# Liminnality

Liminnality is the ERP for a shop that builds and installs. One tenant, one database, one timeline per job. A job enters as a phone call or a worksheet and stays through the estimate, the contract, the deposit, the takeoff, the install date, the text to the customer, and the final payment.

The app is React. The API is Node and Express. The record is MongoDB. The hosted shop runs the API on Render and the app on Vercel. What follows is the recent work, in the order it is useful, and then the rest of the system those pieces plug into.

---

## 1. Vector embeddings

A saved line of shop text becomes a long list of numbers. Jobs about the same kind of work point the same way, so the system can compare them by meaning.

OpenAI's embeddings API does the conversion. The model is `text-embedding-3-small`, through `https://api.openai.com/v1/embeddings`. That call is separate from the model that reads a worksheet photo. The list is stored in MongoDB on its own document. Comparison is cosine similarity inside the API process. A score of 1 means the two lists point the same way.

Two collections hold vectors:

- **Job memory.** One row per note, worksheet line, or task line. This is what search and the assistant read.
- **Job fingerprint.** One row per job, built from the worksheet note only. This is what **Find similar jobs** uses. The vector is not stored on the job document itself.

A fingerprint or memory failure does not fail the job save. MongoDB remains the record people edit.

### What the vectors are for

- **A similar past job.** "Square nose" and "square-edge nosing" do not share the same words. Their lists still point the same way, so the older job comes up. Find similar jobs keeps a match from about 0.45 up.
- **Context for an answer.** When a question says similar, like, or instead, and the exact words are not in a line, the assistant uses the nearest notes as context. A loose note match is kept from about 0.38 up.
- **The common work.** Jobs that sit close together are the kind of work that shows up again and again. The Vectors page names that dense group.
- **The odd job.** A job with few neighbors is unusual. The same page lists those.

Exact part numbers and sizes do not depend on the vectors. A search for `6084` or `4.25` matches those characters in the stored line, newest worksheet date first. Spoken sizes are normalized first: "four and a quarter" is `4.25`. A question about upcoming work stays inside Contract Out through Ready to Schedule.

The same nearby-job context is what a later algorithm can use. The common cluster says which kind of work is worth advertising. A similar past job can show which materials that kind of work used. The vector supplies the related jobs. Stock counts and part numbers still come from the worksheet fields.

---

## 2. Document AI

A worksheet is a photo or a PDF of one shop form, with printed labels and handwriting on top. Document AI turns that page into structured job fields.

The browser renders the page upright and adds zoomed crops of the small handwriting. Those images go to OpenAI chat completions. The live read uses two models at once: `gpt-5.4` reads the page, and `gpt-5.5` checks that read. The bulk scrape of worksheets already on file uses `gpt-5.4` only. The model has to return a fixed shape: customer, phone, email, street, city, state, ZIP, gate code, date, total, materials, scope, and the other handwritten notes.

The printed shop header is ignored. The blue bar, the logo, the license line, and the column labels belong to the shop. The handwriting belongs to the job. If a character could be read two ways, the field is marked unclear and the reason names the other reading. Those warnings are for the person creating the job. They are not stored as data.

The original PDF or photo stays attached to the job. Extra handwritten lines are saved as one job note. The job description stays empty. A gate code is also saved on the customer when that field is still blank. Creating a job whose name and street already exist warns before the job is added.

After the note is saved, that text is what gets embedded. The picture is read once. The vector is made from the words.

---

## 3. Geocoder

The street, city, state, and ZIP come off the worksheet, or off the customer. The API turns that address into a latitude and longitude so the job can be a pin.

The first lookup is the U.S. Census geocoder (`geocoding.geo.census.gov`, one-line address, public current benchmark). If the Census returns no point, OpenStreetMap Nominatim is the backup, limited to the United States and biased toward Orange County. Each lookup gives up after eight seconds. An address with no street number is not sent.

A hit is stored on the job: latitude, longitude, the address that was looked up, the time, and `status: ok`. A miss is stored as `failed`. Creating the job waits on this lookup, which is usually a few seconds. The same lookup runs when the address changes, and in small batches when the map opens and a pin is still missing. A failed lookup can be tried again after a week. A latitude and longitude typed by hand are marked manual and are left alone.

The map plots a pin only when the point lands inside Orange County. Sales-funnel jobs stay off the pipeline map. That view is contracted work. A job with no address, no street number, or no match shows up as missing a map point. The street and ZIP can be corrected, or the coordinates can be pasted.

The basemap is Mapbox satellite streets when a token is set, and Esri imagery otherwise. Filters cover name, city, stage, scheduled or not, dollar amount, and a 10-mile radius.

---

## 4. ElevenLabs voice agent

Liminality is the voice agent on the desktop. ElevenLabs is her voice. OpenAI is the part that decides what to do.

On Chrome or Edge, Account Settings turns the microphone on and picks the ElevenLabs voice. Sarah is the default. Nothing is listened to while it is off.

1. Say **Liminality**. A listen sound plays. She listens for 30 seconds. The name does not have to be repeated inside that window.
2. A few commands are handled in the browser before any model runs: open pipeline, calendar, customers, or dashboard; "send Hammer to Jake"; stop; close.
3. Anything else goes to the assistant. That is an OpenAI tool loop, up to eight rounds. The tools read only what the signed-in user is already allowed to see: search, job notes, payments, deposits, the calendar, the rolodex, and the map. When the question needs meaning rather than exact words, the tools use the vectors from section 1.
4. The answer is one or two short sentences. ElevenLabs streams the speech (`eleven_flash_v2_5` by default) from `POST /tts/speech-stream`, so she starts talking before the sentence is finished. The key stays on the API host.

**Stop** ends the window. **Close**, or a key or click while she is talking, drops the card or the map tour and keeps listening. The microphone is muted while she talks, so her own voice is not taken as the next command.

She can open a job card, text a customer card to a rolodex mobile, book a reminder or an appointment, read a deposit, and walk the map job by job. She does not invent customer or financial numbers. Phones do not run the microphone.

The typed assistant on the same brain is the floating help chat. It uses the same tools without the voice.

---

## 5. Socket.IO real-time sync

Two people touch the same job at once: a salesman moves a card while the shop schedules it. The server pushes the change over Socket.IO instead of asking anyone to refresh.

On connect, an authenticated socket joins `tenant:{tenantId}`. Every broadcast stays in that room. One shop never receives another's events.

| Event | When it fires |
| --- | --- |
| `project.created` / `project.updated` | A job is created, edited, moved, archived, or deleted |
| `task.created` / `task.updated` | A task is created, edited, completed, or removed |
| `appointment.changed` | An appointment is booked, edited, completed, cancelled, or deleted |
| `customer.changed` | A customer is created, edited, or deleted |
| `rfid.scan.created` | A badge is scanned, or a text clocks someone in or out |
| `rfid.timesheet.updated` | Hours or miles change on a timesheet |
| `rfid.tag.*`, `rfid.pin.*`, `rfid.phone.*`, `rfid.employee-profile.updated` | Timekeeping setup changes |
| `sms.inbound.created` | An inbound text is stored |
| `user.audit.created` | A signed-in user's activity is recorded |
| `website.analytics.created` | A visitor event arrives from the public site |

The client debounces a burst of events into one refetch. Each HTTP request carries the browser's socket id. The tab that made the change ignores its own echo, because it already updated the screen. A stage move updates the card locally first and rolls back if the server rejects it.

---

## 6. Twilio

The shop has one real number. Twilio sends and receives the texts, and the thread stays on the job.

Outbound texts include a message typed on the job, a stage template offered when a card moves, an appointment reminder, a payment notice, and a customer card sent to an installer. Messages can be scheduled. The API wakes every minute, sends the ones that are due, and refreshes delivery status. Images go out as MMS.

Inbound texts hit a signed webhook. The signature is checked before the message is stored. The API also polls Twilio about every 10 seconds, so a missed webhook still lands. Delivery receipts update the message. An unread customer reply puts `(+n)` on the pipeline card until the thread is opened.

### Clock-in by text

A phone registered on the timesheet can punch by text. The same number on a customer message is left alone.

- `in` clocks in at the time the text arrives. `out` clocks out. A blank text or a period does the same as an undirected punch.
- `in 634`, `in: 6:34`, `in (634)`, and `in - 634` clock in at 6:34 in the morning. `out` uses the same forms.
- `out 234` is 2:34 in the afternoon. A clock-out before noon, with no am or pm written, is read as the afternoon. `out 6:34 am` stays the morning.
- `in 9934` drops the extra digit and becomes 9:34. A time that is still impossible, such as `in 678`, is not punched.
- A time that has not happened yet is rejected. A late-night text can still land on the previous evening.
- The same punch texted again within two minutes is ignored.
- `Miles: 102` saves 102 miles on that person's timesheet for that day. Texting miles again replaces that day's number. A number over 999 is rejected.

The reply confirms the clock time or the miles. `in` stays a clock-in and `out` stays a clock-out, including when it is the only punch that day. The shop pay week runs Friday through Thursday. One employee's week stays Monday through Sunday.

Sending from a second shop that shares the number still sends from the real shop line. Hours are recorded on the shop that owns the registered phone.

---

## 7. Web activity and traffic

The public marketing site reports its own traffic into the same database. This is separate from the signed-in audit log.

A visitor event is one of four types: a page view, a click, opening the contact form, or submitting it. Each row stores the path, the session, the referrer, a clipped user agent, and a coarse location. Rows expire after two years. A new event is broadcast on `website.analytics.created`, so the analytics page can update while it is open.

The report counts page views, clicks, contact opens, contact submits, and distinct sessions. The developer analytics page is also where the Google campaign tag is managed. Super-admin only.

---

## 8. Logging user activity

Two logs answer two different questions.

**Who used the app.** `UserAuditLog` records login, logout, page view, and click for a signed-in user. The browser batches page views and clicks and flushes them when the tab hides. Each row stores the user, the path, the control label, the time, and a coarse network location. New rows are broadcast on `user.audit.created`. Typing in a field is not logged. Controls marked to be ignored are skipped.

**What happened on a job.** The activity timeline is the job's own history. It records stage changes, texts sent and received, payments, deposits, files, estimates, contracts, takeoffs, appointments, and tasks. Opening a job answers what happened there without someone having kept notes by hand.

---

## The rest of the system

### The pipeline

The board is the shop's stages, not a generic to-do list.

```
SALES
  Estimate Current, first 5 days │ Estimate Sent │ Design Review │ Contract Out

JOB READINESS
  Signed / Deposit Pending │ Job Prep │ Fabrication │ Ready to Schedule

EXECUTION
  Scheduled │ In Production │ Installed │ Final Payment Closed
```

Appointment Scheduled sits ahead of the board. Those visits are not jobs yet.

A card shows the name, a color, and payment squares. Green means it has dates or sits in Scheduled. Orange means it is ready and still on the bench. Blue means it is still in sales. Opening a card shows Overview, Messages, Schedule, Payments, Files, and Notes.

Dragging a card updates the screen immediately, records the stage change, offers that stage's text template, and broadcasts the move. Dollar totals on the columns sit behind the financial PIN. Search covers title, customer, and stage across every job. Right-click moves a job, adds a change order or a task, edits the payment schedule, or archives it. A tenant can rename stages or define another board.

`/pipeline-view`, `/calendar-view`, `/customers-view`, and `/dashboard-view` are the wall display. No sidebar, a switcher between those screens, and a kiosk session that survives a power cycle. Leaving the display asks for a PIN.

### Scheduling

A job is on the bench when it is sold and buildable and has no install dates yet. The bench sits beside the month so the backlog and the open days are on one screen.

Dates and installers are assigned from a day. One job can have two crews on different weeks. Weekends drop out when a range is expanded. Multi-day jobs draw as bars. Each day has installer lanes. A shop that never works a given weekday can hide that column. US holidays and Easter are marked. Bench cards estimate duration from the job's value.

Print bench is a landscape worksheet of the current bench: address, deposit, payment split, total, and blank start, finish, and who. Print calendar is this month and the next, one landscape page each.

Pulling a job back to the bench parks it without deleting its dates.

### Money

Estimates, contracts, and invoices are numbered per tenant. An estimate moves through draft, sent, approved, rejected, superseded, converted, and archived. Approved estimates convert into contracts and invoices that stay linked to the quote.

A job holds its own payment schedule. The usual split is 40/60. Each line is a percentage or a fixed amount, and each line is a deposit, a milestone, or the final balance. The pipeline, the commission log, and the payment texts all read that one schedule.

A bank account can be linked through Plaid. Deposits are matched to a milestone on a job, and that match is its own record. The commission log shows what has been paid and what is still owed, grouped by the check or the cash they were paid with.

Cover pages are the two-page packet for the truck: letterhead, terms from the schedule, a Zelle QR code, California contract language, and a signature block. The browser prints them.

Bills cover the recurring shop obligations. Payroll starts from the RFID timesheet. A Manual tab is the handwritten sheet. An hourly rate stays on the employee. Hours locked with Edit stay locked when a later punch arrives. Mileage, receipts, a PDF, and a text of the sheet are on the same page.

### The shop floor

A Raspberry Pi at the door reads RFID badges and posts each scan with a device key. A four-digit PIN is the fallback. Text punches from section 6 land in the same timesheet and show up on the wall as they happen.

The takeoff sheet is room by room, with fractional measurements, double-height rows, and a PDF. The finished sheet saves onto the job. Vendors keep contacts and the parts that get ordered again.

### Who uses it

| Person | Where | What they need |
| --- | --- | --- |
| Owner | Desktop | Finance, users, the website, analytics, the bank register |
| Sales | Phone and laptop | Pipeline, customers, calendar, commission |
| Shop lead | Wall TV | The board, the calendar, and the map, read-only |
| Installer | Phone | The day, the customer, the address |
| Crew | Badge, PIN, or a text | Clock in, clock out, miles |
| Office | Desktop | Estimates, invoices, contracts, bills, payroll, messages |

On a phone the product is five pages: Calendar, Pipeline, Customers, Commission, and Website Analytics. The calendar is the home page. It is read-only. Tapping a day opens that week with a tap-to-call button. The pipeline fits all twelve columns on the screen as name-only cards.

### What a job holds

One job is the unit of work. It holds the stage, the estimated value and the contracted value, the payment schedule, change orders, the takeoff, the install dates and crew, the job-site address and gate code, the map point, and the notes. Customers can have several phones, emails, and addresses, plus a lead source.

Files live in a folder tree. Tasks can nest. Appointments can queue a reminder text. Outlook mail can be synced. The website has its own CMS, including a download of the homepage photos.

Every collection is scoped to a tenant. A query from one shop does not read another shop's jobs.

### Access

Sign-in is a username and a password. Roles limit finance, the website, and developer pages. The financial PIN hides dollar amounts on a shared screen. Wall displays use a long-lived kiosk session. RFID devices authenticate with a device key, not a user password. Twilio webhooks are signature-checked. The voice and the assistant require a signed-in session, and the assistant only receives data that session is allowed to see.
