# BusinessTech — Inventory Reservation Management System

An inventory reservation and order management system for a store with limited stock. It never promises the same
unit to two customers. Several managers work against one database at the same time. Every order is reserved
**entirely or not at all**, inside one locked transaction. Every state-changing request is **idempotent**, and
every stock change is written to an **append-only audit log** in the same transaction.

Around that core the system includes:

- a live dashboard;
- smart stock alerts and an order timeline;
- a multi-manager workspace with live updates;
- a **Concurrency Lab** that runs naive and atomic reservation logic side by side in isolated sandboxes;
- analytics and exportable reports (CSV and PDF);
- a complete **English / Russian / Kazakh** interface.

## Quick start

Requirements: **Node.js 22.13 or newer** (tested on Node 26.13). There are **no npm dependencies and no build
step**. The app uses only Node's built-in `node:sqlite`, `node:http`, `node:test` and `worker_threads`.

```powershell
npm start            # backend API + frontend on http://localhost:3000
npm test             # 65 automated tests
npm run experiment   # 36-run A/B/C comparison, saved to the DB and to reports/
npm run migrate      # apply pending schema migrations (also automatic on start)
npm run check        # independent reference checker on the live database
npm run reset        # FULL reset: wipe business data and reload data/seed.json
```

There is nothing to install. Open http://localhost:3000. The same Node process serves the backend (`/api/*`)
and the frontend (`public/`).

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DB_PATH` | `data/businesstech.db` | SQLite database file |
| `SEED_PATH` | `data/seed.json` | Initial inventory |
| `PAUSE_MS` | `150` | Controlled delay for `npm run experiment` |

### Database setup, migrations, seed data

- On first start the database file is created, migrated to the latest schema and seeded from
  [data/seed.json](data/seed.json).
- Migrations are versioned in [src/db/schema.js](src/db/schema.js) and recorded in `schema_migrations`. Each one runs
  in its own transaction.
- **v2 preserves existing data.** It adds columns, back-fills managers from existing orders, and rebuilds
  `inventory_movements` by copying every row. A test migrates a populated v1 database and checks the data afterwards.

The seed data:

| SKU | Product | Physical stock | Price | Low-stock threshold |
|---|---|---:|---:|---:|
| N1 | Notebook | 5 | 1200 KZT | 2 |
| P1 | Pen set | 3 | 800 KZT | 1 |
| F1 | Folder | 2 | 600 KZT | 1 |

Every product starts with 0 reserved. To change the starting stock, edit the seed file. **Reset scenario** (in the
Lab) and `npm run reset` both read it.

## Features

| Page | What it does (all data comes from the database through the API) |
|---|---|
| **Dashboard** | Totals for products, physical, reserved and available stock. Also active orders, pending reservations (lines and units), fulfilled, cancelled and rejected orders, and low-stock products. Charts: physical vs reserved vs available, status distribution, stock by product. Lists: unresolved alerts, recent movements, recent orders, recent reservations. Updates live. |
| **Inventory** | SKU, name, physical, reserved, available, price, editable **low-stock threshold**, stock state and history link. |
| **Orders** | Multi-line order editor with add/remove lines, live total and a duplicate-SKU note. **Confirm & reserve** or **Save draft**, plus a lost-response simulation. The order list has search, status/manager filters and pagination. |
| **Order details** | Ordered, issued, released and remaining-reserved quantity per line. **Partial or full fulfillment**, cancellation, draft editing and confirmation. A persistent **order timeline** (created, updated, requested, confirmed, rejected, partial/full fulfillment, refused fulfillment, cancelled, repeated cancellation, idempotent retry) with manager, operation ID and idempotency key. Also the order's stock movements. |
| **Reservations** | Every reserved line (active, issued or released) with remaining quantity, filters and pagination. |
| **Alerts** | Backend-generated **low stock**, **out of stock** and **reservation rejected** alerts with severity. Rejection alerts count repeat occurrences. Managers can acknowledge alerts; full history is kept; alerts resolve automatically when stock recovers. |
| **Managers** | Manager list with live statistics and a create form. A **two-manager workspace**: two panels acting as different managers on the shared database, with a challenge preset, **Submit both simultaneously**, frozen or live snapshots, and quick issue/cancel actions per manager. |
| **Concurrency Lab** | Runs any scenario × mode × execution order in an **isolated sandbox**, with a controlled delay and custom initial stock. Shows a full per-manager timeline. Also runs the **36-run comparison** with live progress, and holds the **Reset scenario** button for the shared warehouse. |
| **Analytics** | Date-range filters. Most reserved, rejected, fulfilled and cancelled products; reservation trend; movement history; availability over time; order completion rate; success and rejection rates; manager activity. |
| **Audit Log** | Every stock change: SKU, operation type and status, physical/reserved/available before → after, quantity, order, manager, idempotency key, time. Search, filters by SKU, manager, type and date, sortable columns, pagination, **CSV export**. Records cannot be edited or deleted. |
| **Reports** | Experiment history. Per-mode comparison: runs, correct, failed, correctness %, overselling and duplicate incidents. Auto-generated differences between modes, the full run table, and the timeline of any run. **CSV export** and a **printable PDF report**. |
| **Settings** | Language, session info, live integrity check, seed data, and a full database reset (type-to-confirm). |

### Header: language, acting manager, live status

- **EN / RU / KZ** switcher. It changes the interface instantly without a reload and is saved in `localStorage`.
  An unknown saved value falls back to English.
- **Acting as** selects the current manager. It is stored in `sessionStorage`, so **every browser tab is an
  independent manager session**.
- **Live** indicator. A Server-Sent Events stream (`/api/stream`) pushes every committed change. Other sessions
  refresh the affected page and show a toast such as "Manager Y issued goods for ORD-00001".

## Design (Hallmark, Cobalt theme)

The interface follows the rules of [Hallmark](https://github.com/Nutlope/hallmark) (MIT), applied as a **restyle**: every page, link, form, handler and text is kept; colour, type, surfaces, controls, charts and copy changed. The decisions are stamped at the top of [public/styles.css](public/styles.css).

- **Theme: Cobalt.** Cool near-white paper, blue-grey ink and hairlines, one cobalt accent used for under 5% of a screen (primary action, active item, focus, one chart series). All colours are OKLCH tokens in `:root`; no literal colours outside them.
- **Type.** IBM Plex Sans 400/500/600 for everything (Cobalt pairs it with Familjen Grotesk, which has no Cyrillic, so RU/KZ would break), JetBrains Mono only for codes such as SKUs, order IDs and keys. 16px body on a 1.25 scale, tabular figures, no tracked capitals.
- **Surfaces.** Whitespace, then hairlines, then tinted wells, then bordered cards. No card inside a card, no white cards on a grey page. Tables have horizontal rules only.
- **Controls.** Keycap buttons with one filled primary per page; inputs with a visible label, inset focus ring and unchanging border width.
- **Status** is text with one icon, never a filled chip or a dot. Success is shown inline, not as a toast.
- **Data.** The KPI card wall became ruled stat rows; donut charts became stacked share bars; chart series use a lightness ramp on the accent hue.
- **Motion.** Only `transform` and `opacity` animate, at 120/220/420ms, with a reduced-motion fallback.
- **Copy.** No em dashes, en dashes or middle-dot separators in any language (enforced by a test).

Fonts load from Google Fonts with `display=swap`; without internet the system font is used and everything still works.

## Architecture

```
public/                      Frontend (vanilla ES modules, no build step)
  index.html, styles.css     Shell + enterprise design system (responsive)
  i18n/en.json ru.json kz.json   Translation files (identical key sets, enforced by tests)
  js/app.js                  Router, header, live updates (SSE)
  js/i18n.js core.js charts.js order-form.js
  js/views/*.js              One module per page
src/
  server.js                  HTTP API, static files, SSE, CSV/print exports
  services/inventory-service.js   Production business logic (= Mode C)
  services/alerts.js         Stock alert engine (runs inside the stock transaction)
  services/queries.js        Dashboard, audit, reservations, alerts, managers, analytics
  domain/                    Validation (codes for translation), errors
  db/                        Schema migrations, seeding, reset
  checker/reference-checker.js   Independent consistency checker
  checker/reference-model.js     Independent model of the business rules
  experiment/                Naive Modes A/B, scenarios, worker sessions, runner, persistence, printable report
scripts/                     migrate / reset / check / experiment CLIs
tests/                       node:test suites
```

### Correctness guarantees

1. **Atomic reservation.** Each command runs in one `BEGIN IMMEDIATE` transaction, which takes the database write
   lock *before* anything is read. "Check every line, then reserve every line" can therefore never interleave with
   another writer, whether another HTTP request, connection, thread or process. This is SQLite's equivalent of
   `SELECT … FOR UPDATE` on every affected row. If one line is short, the order is rejected with the exact SKU and
   shortage, and nothing else changes.
2. **Defence in depth.** Stock updates are conditional, so available, physical and reserved stock can never go
   negative. The schema enforces `CHECK (reserved <= physical)`, `CHECK (fulfilled + released <= ordered)` and
   foreign keys.
3. **Idempotency.** Confirm, fulfill and cancel each need an `Idempotency-Key`. The key, the request hash, the
   business change and the stored response are written **in the same transaction**:
   - same key + same payload → the original response, with `Idempotent-Replayed: true`;
   - same key + different payload → `409 IDEMPOTENCY_KEY_REUSED`.

   Keys persist across restarts and sessions. Cancelling an already cancelled order is a no-op even with a new key.
4. **Partial fulfillment and cancellation.** Fulfillment lowers physical and reserved stock together. If any line
   exceeds its remaining reservation, nothing is issued. Cancellation releases only the remaining reservation, and
   issued units are never restored.
5. **Audit.** Every change writes an `inventory_movements` row in the same transaction. Initial stock is recorded as
   `SEED` and resets as `ADJUST`, so the log always adds up to current stock. Database triggers make movements and
   order events **append-only**: only the explicit full reset may purge them.
6. **Independent verification.** [reference-checker.js](src/checker/reference-checker.js) never calls the service.
   It re-derives physical stock from stock received minus units issued on order lines, and reserved stock from the
   remaining quantities of active order lines. It then cross-checks the stored counters, order statuses,
   reservation rows, audit sums and duplicate applications. It runs after every step in the tests, live in the UI,
   and on every experiment run.

### Database schema (v2)

```
products               sku PK, name, physical_stock ≥0, reserved_qty ≥0, price_kzt, low_stock_threshold ≥0, updated_at
                       CHECK (reserved_qty <= physical_stock)
managers               id PK, name UNIQUE, created_at, last_active_at
orders                 id PK ('ORD-00001'), seq UNIQUE, status CHECK(DRAFT|RESERVED|PARTIALLY_FULFILLED|FULFILLED|CANCELLED|REJECTED),
                       manager, manager_id FK→managers, total_kzt, rejection_reason JSON, request_key, timestamps
order_items            id PK, order_id FK, sku FK, ordered_qty >0, unit_price_kzt, fulfilled_qty, released_qty,
                       CHECK (fulfilled+released <= ordered), UNIQUE(order_id, sku)
inventory_reservations id PK, order_id FK, order_item_id FK UNIQUE, sku FK, reserved_qty, status ACTIVE|CONSUMED|RELEASED
operations             id PK (OP-n), type, outcome SUCCESS|REJECTED|NOOP, order_id FK, manager, manager_id FK, request_key, message
inventory_movements    id PK, operation_id FK, order_id FK, order_item_id FK, sku FK, movement_type SEED|RESERVE|RELEASE|FULFILL|ADJUST,
                       quantity, physical_before/after, reserved_before/after, created_at          (append-only triggers)
order_events           id PK, order_id FK, operation_id FK, event_type (11 types), manager_id FK, manager, request_key,
                       description, data JSON, created_at                                         (append-only triggers)
stock_alerts           id PK, sku FK, alert_type LOW_STOCK|OUT_OF_STOCK|RESERVATION_REJECTED, severity INFO|WARNING|CRITICAL,
                       status OPEN|ACKNOWLEDGED|RESOLVED, available_qty, threshold, requested_qty, order_id FK, occurrences,
                       created/updated/acknowledged/resolved timestamps, acknowledged_by
                       UNIQUE (sku, alert_type) WHERE status <> 'RESOLVED'   — no duplicate unresolved alerts
idempotency_requests   idempotency_key PK, operation, request_hash, response_status, response_body, order_id FK
experiment_batches     id PK, kind SINGLE|COMPARATIVE, pause_ms, initial_stock, timings, total_runs, correct_runs, started_by
experiment_runs        id PK, batch_id FK, scenario, mode, schedule, timings, x/y requests, initial/final inventory, expected,
                       actual, successful/rejected reservations, oversold_units, duplicate_modifications, correct, violations
experiment_events      id PK, run_id FK, seq, actor, step, event_type, at, offset_ms, detail   — run timelines
system_flags, schema_migrations
```

Indexes cover order status, date and manager; item SKU; reservation SKU and status; movements by order, SKU, time
and operation; operations by order, request key, time, type and manager; alert status; and runs by batch.

### API

| Method & path | Purpose |
|---|---|
| `GET /api/dashboard`, `/api/products`, `/api/meta`, `/api/consistency` | Read models and the live integrity check |
| `GET /api/orders?status&manager&q&page&pageSize` · `GET /api/orders/:id` | Paged orders · one order with timeline and movements |
| `POST /api/orders` + `Idempotency-Key` | Create and reserve atomically → `201`, or `409 INSUFFICIENT_STOCK` with `shortages` |
| `POST /api/orders/drafts` · `PUT /api/orders/:id` · `POST /api/orders/:id/confirm` | Save, edit and confirm a draft |
| `POST /api/orders/:id/fulfill` · `POST /api/orders/:id/cancel` + key | Partial/full issue · release the remaining reservation |
| `PATCH /api/products/:sku` | Low-stock threshold (re-evaluates alerts) |
| `GET /api/reservations` · `GET /api/alerts` · `POST /api/alerts/:id/acknowledge` | Reservations · alerts |
| `GET /api/managers` · `POST /api/managers` | Managers with statistics |
| `GET /api/audit?q&sku&manager&type&from&to&sort&dir&page&pageSize` · `GET /api/audit/export.csv?lang` | Audit log · CSV |
| `GET /api/analytics?from&to` | Analytics |
| `POST /api/scenario/reset {confirm, stock?}` | Non-destructive scenario reset |
| `POST /api/lab/runs {scenarioId, mode, schedule, pauseMs, initialStock?}` · `GET /api/lab/runs/:id` | One sandbox run with its timeline |
| `POST /api/lab/batches {pauseMs, initialStock?}` | All 36 runs (progress is pushed over SSE) |
| `GET /api/reports/batches[/:id]` · `/:id/runs.csv?lang` · `/:id/print?lang` | Reports · CSV · printable PDF |
| `GET /api/stream` | Server-Sent Events: live changes and Lab progress |
| `POST /api/admin/reset {confirm:true}` | Full reset (Settings → Danger zone) |

Errors always look like `{ error: CODE, message, details: { reason, …params } }`, with proper HTTP status codes.
The UI translates `CODE` and `reason`, so error messages appear in the selected language too. The header
`X-Simulate-Lost-Response: 1` commits a request and then drops the connection.

## Concurrency Lab: how to use it

1. Open **Concurrency Lab**. In *Run a scenario*, choose a scenario, a mode and an execution order (Manager X
   first, Manager Y first, or simultaneous). Optionally set the controlled delay and custom initial stock. Press
   **Run scenario**.
2. Read the result. You get start/finish times, duration, both managers' requests, initial vs final inventory,
   successful and rejected reservations, oversold units, duplicate modifications, the expected outcomes from the
   independent reference model, the actual outcome, any checker violations and a verdict.
3. Read the **timeline**: a swimlane of Manager X, Manager Y and the system.
   - **Mode B (simultaneous):** both managers *read "N1 available 5" without a lock* before either writes, which is
     the race.
   - **Mode C:** the second manager's *lock acquired* event comes only after the first one's pause, and it sees the
     updated stock.
4. Press **Run all 36** for the full comparison. Progress streams live, and the result is saved and opens on
   **Reports**, where you can export CSV or PDF.

Every run uses a fresh sandbox database, and Manager X and Manager Y are **separate worker threads with separate
SQLite connections**. In the simultaneous order, both block on one shared `Atomics.wait` start signal. All three
modes run on the baseline schema *without* the `reserved <= physical` CHECK, so Mode C's correctness comes from
its own locking. **Modes A and B never touch the real warehouse.**

**Reset scenario** (Lab, top right) resets the *shared* warehouse for live demos in one transaction. It cancels
all active orders, releasing only their remaining reservations, and sets physical stock to the seed values or your
custom values through audited `ADJUST` movements. Orders, the audit log, alerts and experiment results are all
kept.

### Results (from actual execution, `npm run experiment`)

| Mode | Correct | Correctness | Overselling incidents (units) | Duplicate incidents (changes) |
|---|---|---|---|---|
| A — physical stock check only | **0 / 12** | 0% | 9 (24) | 6 (6) |
| B — non-atomic availability check | **4 / 12** | 33.3% | 2 (4) | 3 (3) |
| C — atomic transactional reservation | **12 / 12** | 100% | 0 (0) | 0 (0) |

- **Mode A** oversells in every scenario, because it ignores reservations.
- **Mode B** is correct only when the managers run one after the other. It oversells N1 when they start
  simultaneously (S1, S2). It also turns a retried request into a new order (S3) or issues goods twice (S4),
  because it has no idempotency.
- **Mode C** passes every run.

The per-run table is in `reports/experiment-report.md` and on the Reports page.

## Languages

Use the **EN / RU / KZ** buttons in the header (or Settings). Every page, button, table header, filter, chart
legend, validation and error message, toast, dialog, empty state, timeline entry, alert description, Lab event,
CSV header and printable report is translated. Business data is never translated or modified: SKUs, product names,
manager names and order IDs stay as stored. Dates and numbers use the language's locale.

The dictionaries are [public/i18n/en.json](public/i18n/en.json), [ru.json](public/i18n/ru.json) and
[kz.json](public/i18n/kz.json). `tests/i18n.test.js` enforces that:

- all three have the same keys and the same `{placeholders}`;
- no values are empty;
- every key referenced in code exists;
- every dynamic key family is complete (statuses, events, alert types, violation codes and so on);
- every error and validation code the server can send is translated;
- RU and KZ contain no leftover English.

## Demo script (about 5 minutes)

1. **Lab → Reset scenario → confirm.** Stock is back to N1 5, P1 3, F1 2.
2. **Managers → Load challenge orders → Submit both simultaneously.** Exactly one order is reserved (for example
   X: N1 1 / P1 2 / F1 2 available), the other is rejected with "N1 short by 2", and the checker reports no violations.
3. Open a **second browser tab** and choose **Manager Y** in the header. In tab 2, issue 1 × N1 on the reserved
   order. Tab 1 updates live with a toast.
4. On the order page, tick **Simulate lost response** and issue again. Press **Retry with the same key**: the
   timeline shows an *idempotent retry* and the audit log has only one issue movement.
5. **Cancel** the order. Only the remaining reservation is released, and issued units stay issued.
6. Visit **Alerts** (low stock and the rejected reservation), **Audit Log** (filter and export CSV) and **Analytics**.
7. **Lab → Run scenario**: S2 · Mode B · Simultaneous to show the race in the timeline, then the same in Mode C.
   Then **Run all 36** and open the **report**, including the PDF.
8. Switch **EN → RU → KZ** at any point.

## Automated tests (65, all passing)

| Suite | Covers |
|---|---|
| `service.test.js` (21) | Seed values, multi-product order, insufficient stock with exact shortage, atomic rejection, duplicate SKU merging, positive-integer validation, drafts, cancellation, duplicate cancellation, full and partial fulfillment, over-issue rejection, cancellation after partial fulfillment, duplicate fulfillment, repeated key, key with a different payload, lost response + retry, consistency after **every** step, DB CHECK constraints |
| `concurrency.test.js` (7) | 5 × simultaneous competing orders in separate threads and connections (exactly one wins, exact values), the same key sent by two sessions at once, a Mode B control that oversells |
| `api.test.js` (7) | Simultaneous HTTP orders, validation, a real dropped connection + retry, fulfillment/cancel/audit via HTTP, **persistence across restart** (including idempotency keys), reset |
| `features.test.js` (14) | **v1→v2 migration preserves data**, append-only audit, alerts (low → out → rejection dedupe → acknowledge → resolve), threshold changes, order timeline, scenario reset (history kept, custom stock), audit filters/search/sort/pagination/CSV, dashboard, reservations, manager stats, analytics, paged orders, managers |
| `lab.test.js` (8) | Lab runs prove lock waiting (C) and stale reads (B) from their timelines, custom initial stock, persisted runs, SSE live updates between sessions, lab API validation, sandbox isolation, scenario reset endpoint, the 36-run batch with RU CSV and KZ printable report |
| `experiment.test.js` (1) | Full comparison: Mode C 12/12, Modes A and B fail |
| `i18n.test.js` (7) | Translation integrity (see Languages) and the Hallmark copy rule (no em/en dashes or middle dots) |

## Known limitations

- SQLite locks the **whole database** for writers, not single rows. Writes are serialised, which is correct and
  fast for one warehouse. A multi-node deployment would move to PostgreSQL with `SELECT … FOR UPDATE` on product
  rows in sorted SKU order.
- There is no authentication. A manager is a self-declared name per browser tab, as the challenge's session model
  requires. Anyone who can reach the server can act as any manager.
- PDF export is a print-optimised HTML report that the browser saves as PDF. This keeps correct Cyrillic and Kazakh
  glyphs without a PDF library.
- Idempotency keys and experiment records are kept indefinitely.
- Number formatting for `kk-KZ` depends on the browser's locale data.
- `node:sqlite` is still a release candidate in Node; Node ≥ 22.13 is required.
