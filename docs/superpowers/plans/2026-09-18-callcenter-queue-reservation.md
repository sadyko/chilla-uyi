# Call-center Queue-Number Reservation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a call-center operator book a patient's consultation queue number for a future day, pick the specific number, and generate the invoice (paid on arrival), holding that number until the patient checks in.

**Architecture:** Approach B — the reservation is an ordinary `visit_services` row carrying `status='reserved'`, `queue_no` (operator-chosen), and `queue_key=doc:<doctor_id>:<day>`. Walk-in number issuance skips reserved numbers. On arrival, an explicit check-in either keeps the number (doctor hasn't passed it) or forfeits it for a fresh end number. New RPCs live in a new `queue-reservation.js`; the queue engine and billing get small, guarded edits.

**Tech Stack:** Node.js + Express, better-sqlite3, `node:test`; vanilla-JS admin client using the `supabase` shim over `/api/db` and `supabase.rpc(...)`.

**Spec:** `docs/superpowers/specs/2026-09-18-callcenter-queue-reservation-design.md`

## Global Constraints

- SQLite via better-sqlite3 is synchronous; RPCs are `(db, args, user) => result` and throw `RpcError(msg, status)` on bad input.
- `visit_services.status` is free-text (no CHECK) — `'reserved'` needs no migration.
- Line endings: match each file's existing convention (server files here are LF; verify after edits).
- Server tests: `node --test <file>`; full suite: `npm test`. Every server task is TDD.
- Client is vanilla JS with no DOM test harness — client tasks are verified manually with explicit steps.
- RPCs are registered in `server/services/rpc/index.js` (import + one line in the handler map) and reach the browser automatically via `POST /api/rpc/:name`.
- Do NOT commit unless the user asks (a parallel session shares this working tree on branch `website-w1`). Each task's "Commit" step is written for when the user opts in; if they have not, stage nothing and skip it.

---

### Task 1: Allow the `callcenter` role to create day-visits and invoices

The booking RPC reuses `ensureVisit` and `createInvoiceForVisit`, which role-check the calling user. `callcenter` must be permitted in both (registering + invoicing the patient it is booking is the operator's job).

**Files:**
- Modify: `server/services/rpc/visits.js:17`
- Modify: `server/services/rpc/billing.js:17`
- Test: `server/services/rpc/visits.test.js`, `server/routes/callcenter-role.test.js`

**Interfaces:**
- Produces: `ensureVisit` and `createInvoiceForVisit` accept a `callcenter` user (same signatures as today).

- [ ] **Step 1: Write the failing test** (append to `server/services/rpc/visits.test.js`)

```js
test('callcenter may ensure a day-visit', () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'П')").run();
  const r = ensureVisit(db, { patient_id: 1, date: '2026-10-01' }, { id: 1, role: 'callcenter' });
  assert.equal(r.visit.patient_id, 1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/services/rpc/visits.test.js`
Expected: FAIL — `Your role is not allowed to perform this action.`

- [ ] **Step 3: Add `callcenter` to both role lists**

`server/services/rpc/visits.js:17`:
```js
const ENSURE_ROLES = ['admin', 'registrar', 'doctor', 'nurse', 'callcenter'];
```
`server/services/rpc/billing.js:17`:
```js
const CREATE_INVOICE_ROLES = ['admin', 'registrar', 'cashier', 'callcenter'];
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test server/services/rpc/visits.test.js`
Expected: PASS

- [ ] **Step 5: Reconcile the existing call-center role test**

Run: `node --test server/routes/callcenter-role.test.js`
If a case asserts `callcenter` is refused `create_invoice_for_visit`, update that case to assert it is now **allowed** (booking includes raising the invoice), keeping every other "nothing else" assertion intact. Re-run until green.

- [ ] **Step 6: Commit** (only if the user has opted into committing)

```bash
git add server/services/rpc/visits.js server/services/rpc/billing.js server/services/rpc/visits.test.js server/routes/callcenter-role.test.js
git commit -m "feat(queue-reservation): allow callcenter to ensure visits and create invoices"
```

---

### Task 2: Shield `reserved` rows from payment/invoice status flips

Paying an invoice sets its `visit_services` to `'queued'`. A reserved row must stay `'reserved'` until an explicit check-in, so add `'reserved'` to the `status NOT IN (...)` guards.

**Files:**
- Modify: `server/services/rpc/billing.js` (the create-invoice guard ~line 222, and the `recordPayment` guard ~line 343)
- Test: `server/services/rpc/billing.reserved-guard.test.js` (create)

**Interfaces:**
- Produces: a `visit_services` row with `status='reserved'` keeps that status through `createInvoiceForVisit` and `recordPayment`.

- [ ] **Step 1: Write the failing test** (create `server/services/rpc/billing.reserved-guard.test.js`)

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { createInvoiceForVisit, recordPayment } from './billing.js';

test('payment does not strip the reserved marker', () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'r','x','registrar')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'П')").run();
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (1,1,'2026-10-01T09:00:00Z','scheduled')").run();
  db.prepare("INSERT INTO services (id, name, price, active) VALUES (10,'Консультация',50000,1)").run();
  const vsId = db.prepare("INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status) VALUES (1,10,1,50000,50000,'added')").run().lastInsertRowid;
  const { invoice } = createInvoiceForVisit(db, { visit_id: 1, visit_service_ids: [vsId] }, { id: 1, role: 'registrar' });
  db.prepare("UPDATE visit_services SET status='reserved', queue_key='doc:0:2026-10-01', queue_no=3 WHERE id=?").run(vsId);
  recordPayment(db, { invoice_id: invoice.id, amount: 50000, method: 'cash' }, { id: 1, role: 'cashier' });
  assert.equal(db.prepare('SELECT status FROM visit_services WHERE id=?').get(vsId).status, 'reserved');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/services/rpc/billing.reserved-guard.test.js`
Expected: FAIL — status is `'queued'`, not `'reserved'`.

- [ ] **Step 3: Add `'reserved'` to both guards**

In `recordPayment` (~line 343) and in the create-invoice branch (~line 222), change each:
```js
        AND status NOT IN ('in_progress', 'completed')
```
to:
```js
        AND status NOT IN ('in_progress', 'completed', 'reserved')
```
(Apply to the two occurrences that exist today; leave the debt/void/split paths as they are unless they carry the same `SET status='queued'` line — if they do, add `'reserved'` there too.)

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/services/rpc/billing.reserved-guard.test.js`
Expected: PASS

- [ ] **Step 5: Guard against regressions**

Run: `node --test server/services/rpc/billing.test.js server/services/rpc/billing.coverage.test.js server/services/rpc/billing.split.test.js server/services/rpc/billing.free.test.js`
Expected: PASS (the guard only adds a status to an exclusion list).

- [ ] **Step 6: Commit** (only if opted in)

```bash
git add server/services/rpc/billing.js server/services/rpc/billing.reserved-guard.test.js
git commit -m "feat(queue-reservation): keep reserved lines out of the paid->queued flip"
```

---

### Task 3: Walk-in issuance skips reserved numbers

`issueQueueNumbers` must not hand a walk-in a number already held by a `reserved` row in the same line, while keeping the monotonic anti-reuse guarantee.

**Files:**
- Modify: `server/services/rpc/queue.js` (allocation block, ~lines 192-205)
- Test: `server/services/rpc/queue.reserved-skip.test.js` (create)

**Interfaces:**
- Produces: `issueQueueNumbers(db, { p_ids }, user)` returns tickets whose numbers never equal a `reserved` row's `queue_no` in the same `queue_key`.

- [ ] **Step 1: Write the failing test** (create `server/services/rpc/queue.reserved-skip.test.js`)

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { issueQueueNumbers } from './queue.js';
import { today } from '../domain/day.js';

function seed(db) {
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'r','x','registrar'),(3,'d','x','doctor')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'A'),(2,'B')").run();
  db.prepare("INSERT INTO service_types (id, name) VALUES (1,'Консультации')").run();
  db.prepare("INSERT INTO services (id, name, price, type, type_id, requires_doctor) VALUES (10,'Прием','50000','consultation',1,1)").run();
}

test('a walk-in never collides with a reserved number in the doctor line', () => {
  const db = openDb(':memory:'); migrate(db);
  seed(db);
  const day = today(db);
  const key = 'doc:3:' + day;
  // reserved patient holds №3 in doctor 3's line for today
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (1,1,?,'scheduled')").run(day + 'T09:00:00Z');
  db.prepare("INSERT INTO visit_services (id, visit_id, service_id, doctor_id, quantity, unit_price, total, status, queue_key, queue_no) VALUES (100,1,10,3,1,50000,50000,'reserved',?,3)").run(key);
  // a walk-in for the same doctor/day, no number yet
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (2,2,?,'scheduled')").run(day + 'T09:00:00Z');
  const vs = db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status) VALUES (2,10,3,1,50000,50000,'added')").run().lastInsertRowid;

  const [ticket] = issueQueueNumbers(db, { p_ids: [vs] }, { id: 1, role: 'registrar' });
  assert.equal(ticket.queue_key, key);
  assert.notEqual(ticket.number, 3, 'must skip the reserved №3');
  assert.equal(ticket.number, 4, 'liveMax is 3 (reserved), so the walk-in gets 4');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/services/rpc/queue.reserved-skip.test.js`
Expected: FAIL (walk-in currently could land on 3 depending on data, or the skip logic is absent).

- [ ] **Step 3: Add the reserved-skip to the allocation block**

In `server/services/rpc/queue.js`, replace the counter/max block (currently ~lines 192-205, the `else { const seen = ...; number = Math.max(...) + 1; }` branch and the counter upsert) with:

```js
        const seen = db.prepare('SELECT last_no FROM queue_counters WHERE queue_key = ?').get(key);
        const mx = db.prepare('SELECT MAX(queue_no) m FROM visit_services WHERE queue_key = ?').get(key);
        number = Math.max(Number(seen && seen.last_no) || 0, Number(mx && mx.m) || 0) + 1;
        // QUEUE_RESERVED_SKIP_V1 — не выдаём ходячему номер, занятый бронью в этой
        // же линии: оператор мог выбрать номер выше текущего счётчика.
        const reservedSet = new Set(db.prepare(
          "SELECT queue_no FROM visit_services WHERE queue_key = ? AND status = 'reserved' AND queue_no IS NOT NULL"
        ).all(key).map((r) => r.queue_no));
        while (reservedSet.has(number)) number += 1;
```

(Keep the existing `queue_counters` upsert and the `UPDATE visit_services SET queue_key=?, queue_no=?` that follow — they already run with the final `number`.)

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/services/rpc/queue.reserved-skip.test.js`
Expected: PASS

- [ ] **Step 5: Guard against regressions**

Run: `node --test server/services/rpc/queue.test.js server/services/rpc/queue-monotonic.test.js server/services/rpc/queue-on-arrival.test.js`
Expected: PASS

- [ ] **Step 6: Commit** (only if opted in)

```bash
git add server/services/rpc/queue.js server/services/rpc/queue.reserved-skip.test.js
git commit -m "feat(queue-reservation): walk-in numbers skip reserved slots"
```

---

### Task 4: Queue board shows a `booked` ticket state

A `reserved` row already carries a number, so it appears in its line; it must render as `booked` and not count as `waiting`/`serving`.

**Files:**
- Modify: `server/services/rpc/queue.js` (`lineState` ~267-273, `STATE_RANK` ~278, group counts ~361-377)
- Test: `server/services/rpc/queue-board.test.js`

**Interfaces:**
- Produces: `queueBoard` groups gain `booked_count`; a reserved ticket has `state: 'booked'`, and is excluded from `waiting_count`/`serving_count`.

- [ ] **Step 1: Write the failing test** (append to `server/services/rpc/queue-board.test.js`)

```js
test('a reserved ticket shows as booked, not waiting or serving', () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'a','x','admin'),(3,'d','x','doctor')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'A')").run();
  db.prepare("INSERT INTO services (id, name, price) VALUES (10,'Прием',50000)").run();
  const day = db.prepare("SELECT date('now','localtime') d").get().d;
  const key = 'doc:3:' + day;
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (1,1,?,'scheduled')").run(day + 'T09:00:00Z');
  db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, queue_key, queue_no) VALUES (1,10,3,1,50000,50000,'reserved',?,3)").run(key);
  const { groups } = queueBoard(db, { day }, { id: 1, role: 'admin' });
  const g = groups.find((x) => x.key === key);
  assert.ok(g, 'doctor line present');
  assert.equal(g.booked_count, 1);
  assert.equal(g.waiting_count, 0);
  assert.equal(g.serving_count, 0);
  assert.equal(g.tickets[0].state, 'booked');
});
```

(If `queue-board.test.js` lacks imports, mirror the top of `queue.test.js`: `openDb`, `migrate`, `queueBoard`.)

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/services/rpc/queue-board.test.js`
Expected: FAIL — `booked_count` undefined / state is `'unpaid'`.

- [ ] **Step 3: Add the `booked` state**

`lineState` (~267): add before the `'added'` line:
```js
  if (s === 'reserved') return 'booked';
```
`STATE_RANK` (~278):
```js
const STATE_RANK = { serving: 0, waiting: 1, booked: 2, unpaid: 3, done: 4 };
```
Group counts (~361, alongside the other `count(...)` calls and the returned object):
```js
    const count = (st) => tickets.filter((t) => t.state === st).length;
    return {
      ...
      booked_count: count('booked'),   // QUEUE_RESERVED_SKIP_V1
      ...
    };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/services/rpc/queue-board.test.js`
Expected: PASS

- [ ] **Step 5: Commit** (only if opted in)

```bash
git add server/services/rpc/queue.js server/services/rpc/queue-board.test.js
git commit -m "feat(queue-reservation): board renders reserved tickets as booked"
```

---

### Task 5: `reserved_numbers` read RPC (number picker source)

**Files:**
- Create: `server/services/rpc/queue-reservation.js`
- Modify: `server/services/rpc/index.js` (import + map line)
- Test: `server/services/rpc/queue-reservation.test.js` (create)

**Interfaces:**
- Produces: `reservedNumbers(db, { doctor_id, day }, user)` → `{ key, taken: number[] }` (sorted ascending) — every `queue_no` in `doc:<doctor_id>:<day>`. Roles: `callcenter`, `registrar`, `admin`.

- [ ] **Step 1: Write the failing test** (create `server/services/rpc/queue-reservation.test.js`)

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { reservedNumbers } from './queue-reservation.js';

test('reserved_numbers lists taken numbers for a doctor+day', () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'o','x','callcenter'),(3,'d','x','doctor')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'A')").run();
  db.prepare("INSERT INTO services (id, name, price) VALUES (10,'Прием',50000)").run();
  const key = 'doc:3:2026-10-01';
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (1,1,'2026-10-01T09:00:00Z','scheduled')").run();
  db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, queue_key, queue_no) VALUES (1,10,3,1,50000,50000,'reserved',?,5),(1,10,3,1,50000,50000,'reserved',?,2)").run(key, key);
  const r = reservedNumbers(db, { doctor_id: 3, day: '2026-10-01' }, { id: 1, role: 'callcenter' });
  assert.equal(r.key, key);
  assert.deepEqual(r.taken, [2, 5]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/services/rpc/queue-reservation.test.js`
Expected: FAIL — module/function not found.

- [ ] **Step 3: Create the module with `reservedNumbers`**

`server/services/rpc/queue-reservation.js`:
```js
// QUEUE_RESERVATION_V1 — колл-центр бронирует номер очереди к врачу заранее.
// Бронь — это строка visit_services со status='reserved', уже несущая queue_no
// и queue_key doc:<doctor_id>:<day>. Здесь: список занятых номеров (для выбора),
// сама бронь и приём брони по приходу.
import { hasAnyRole } from '../roles.js';
import { today } from '../domain/day.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const BOOK_ROLES = ['admin', 'registrar', 'callcenter'];

function requireRole(user, allowed) {
  if (!hasAnyRole(user, allowed)) throw new RpcError('Your role is not allowed to perform this action.', 403);
}
function isPositiveInt(v) { return Number.isInteger(v) && v > 0; }
function validDay(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v); }

export function reservedNumbers(db, args, user) {
  requireRole(user, BOOK_ROLES);
  const doctorId = args && args.doctor_id;
  const day = args && args.day;
  if (!isPositiveInt(doctorId)) throw new RpcError('doctor_id must be a positive integer.', 400);
  if (!validDay(day)) throw new RpcError('day must be YYYY-MM-DD.', 400);
  const key = `doc:${doctorId}:${day}`;
  const taken = db.prepare(
    'SELECT queue_no FROM visit_services WHERE queue_key = ? AND queue_no IS NOT NULL ORDER BY queue_no'
  ).all(key).map((r) => r.queue_no);
  return { key, taken };
}
```

- [ ] **Step 4: Register the RPC**

`server/services/rpc/index.js` — add an import near the other queue import:
```js
import { reservedNumbers } from './queue-reservation.js';   // QUEUE_RESERVATION_V1
```
and a line in the handler map (near `queue_board`):
```js
  reserved_numbers:         (db, args, user) => reservedNumbers(db, args, user),   // QUEUE_RESERVATION_V1
```

- [ ] **Step 5: Run test to verify it passes**

Run: `node --test server/services/rpc/queue-reservation.test.js`
Expected: PASS

- [ ] **Step 6: Commit** (only if opted in)

```bash
git add server/services/rpc/queue-reservation.js server/services/rpc/index.js server/services/rpc/queue-reservation.test.js
git commit -m "feat(queue-reservation): reserved_numbers read RPC"
```

---

### Task 6: `reserve_queue_number` RPC (booking)

**Files:**
- Modify: `server/services/rpc/queue-reservation.js`
- Modify: `server/services/rpc/index.js`
- Test: `server/services/rpc/queue-reservation.test.js`

**Interfaces:**
- Consumes: `ensureVisit` (Task 1 roles), `createInvoiceForVisit` (Task 1 roles).
- Produces: `reserveQueueNumber(db, { patient_id, doctor_id, day, number, service_ids }, user)` → `{ number, queue_key, invoice, visit_service_ids }`. One transaction. Rejects a taken number. Roles: `callcenter`, `registrar`, `admin`.

- [ ] **Step 1: Write the failing tests** (append to `server/services/rpc/queue-reservation.test.js`)

```js
import { reserveQueueNumber } from './queue-reservation.js';

function bookSeed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'o','x','callcenter'),(3,'d','x','doctor')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'A'),(2,'B')").run();
  db.prepare("INSERT INTO services (id, name, price, requires_doctor, active) VALUES (10,'Прием',50000,1,1)").run();
  return db;
}

test('reserve books a number, marks the line reserved, raises an unpaid invoice', () => {
  const db = bookSeed();
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day: '2026-10-01', number: 3, service_ids: [10] }, { id: 1, role: 'callcenter' });
  assert.equal(r.number, 3);
  assert.equal(r.queue_key, 'doc:3:2026-10-01');
  const vs = db.prepare('SELECT * FROM visit_services WHERE id = ?').get(r.visit_service_ids[0]);
  assert.equal(vs.status, 'reserved');
  assert.equal(vs.queue_no, 3);
  assert.equal(vs.queue_key, 'doc:3:2026-10-01');
  assert.equal(vs.doctor_id, 3);
  assert.ok(r.invoice && r.invoice.total_amount === 50000 && r.invoice.paid_amount === 0);
});

test('reserve refuses a number already taken for that doctor+day', () => {
  const db = bookSeed();
  reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day: '2026-10-01', number: 3, service_ids: [10] }, { id: 1, role: 'callcenter' });
  assert.throws(
    () => reserveQueueNumber(db, { patient_id: 2, doctor_id: 3, day: '2026-10-01', number: 3, service_ids: [10] }, { id: 1, role: 'callcenter' }),
    /already taken|занят/i
  );
});

test('a disallowed role cannot reserve', () => {
  const db = bookSeed();
  assert.throws(
    () => reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day: '2026-10-01', number: 3, service_ids: [10] }, { id: 3, role: 'doctor' }),
    /not allowed|403/i
  );
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test server/services/rpc/queue-reservation.test.js`
Expected: FAIL — `reserveQueueNumber` not exported.

- [ ] **Step 3: Implement `reserveQueueNumber`** (append to `queue-reservation.js`; add imports at top)

Add to the imports at the top of the file:
```js
import { ensureVisit } from './visits.js';
import { createInvoiceForVisit } from './billing.js';
```
Then:
```js
export function reserveQueueNumber(db, args, user) {
  requireRole(user, BOOK_ROLES);
  const patientId = args && args.patient_id;
  const doctorId = args && args.doctor_id;
  const day = args && args.day;
  const number = args && args.number;
  const serviceIds = args && args.service_ids;
  if (!isPositiveInt(patientId)) throw new RpcError('patient_id must be a positive integer.', 400);
  if (!isPositiveInt(doctorId)) throw new RpcError('doctor_id must be a positive integer.', 400);
  if (!validDay(day)) throw new RpcError('day must be YYYY-MM-DD.', 400);
  if (day < today(db)) throw new RpcError('cannot reserve a past day.', 400);
  if (!isPositiveInt(number)) throw new RpcError('number must be a positive integer.', 400);
  if (!Array.isArray(serviceIds) || serviceIds.length === 0 || !serviceIds.every(isPositiveInt)) {
    throw new RpcError('service_ids must be a non-empty array of positive integers.', 400);
  }
  const key = `doc:${doctorId}:${day}`;

  const run = db.transaction(() => {
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(doctorId)) throw new RpcError('doctor not found.', 400);
    // Занятость номера — под замком транзакции: два оператора не забронируют один.
    const clash = db.prepare('SELECT 1 FROM visit_services WHERE queue_key = ? AND queue_no = ?').get(key, number);
    if (clash) throw new RpcError(`number ${number} is already taken for this doctor and day.`, 400);

    const { visit } = ensureVisit(db, { patient_id: patientId, date: day, doctor_id: doctorId }, user);

    const insert = db.prepare(
      "INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, scheduled_at) VALUES (?, ?, ?, 1, ?, ?, 'added', ?)"
    );
    const vsIds = [];
    for (const sid of serviceIds) {
      const svc = db.prepare('SELECT price FROM services WHERE id = ?').get(sid);
      if (!svc) throw new RpcError(`service ${sid} not found.`, 400);
      const price = Number(svc.price) || 0;
      vsIds.push(insert.run(visit.id, sid, doctorId, price, price, day + 'T09:00:00Z').lastInsertRowid);
    }

    const { invoice } = createInvoiceForVisit(db, { visit_id: visit.id, visit_service_ids: vsIds }, user);

    // Метку брони и номер ставим ПОСЛЕДНИМИ — счёт/оплата их не перетрут.
    const mark = db.prepare("UPDATE visit_services SET status='reserved', queue_key=?, queue_no=? WHERE id=?");
    for (const id of vsIds) mark.run(key, number, id);

    return { number, queue_key: key, invoice, visit_service_ids: vsIds };
  });
  return run();
}
```

- [ ] **Step 4: Register the RPC**

`server/services/rpc/index.js` — extend the existing import from `queue-reservation.js`:
```js
import { reservedNumbers, reserveQueueNumber } from './queue-reservation.js';   // QUEUE_RESERVATION_V1
```
and add:
```js
  reserve_queue_number:     (db, args, user) => reserveQueueNumber(db, args, user),   // QUEUE_RESERVATION_V1
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --test server/services/rpc/queue-reservation.test.js`
Expected: PASS

- [ ] **Step 6: Commit** (only if opted in)

```bash
git add server/services/rpc/queue-reservation.js server/services/rpc/index.js server/services/rpc/queue-reservation.test.js
git commit -m "feat(queue-reservation): reserve_queue_number booking RPC"
```

---

### Task 7: `check_in_reserved` RPC (arrival: keep or forfeit)

**Files:**
- Modify: `server/services/rpc/queue-reservation.js`
- Modify: `server/services/rpc/index.js`
- Test: `server/services/rpc/queue-reservation.test.js`

**Interfaces:**
- Consumes: `issueQueueNumbers` (Task 3).
- Produces: `checkInReserved(db, { visit_service_id }, user)` → `{ materialized: boolean, number }`. Roles: `admin`, `registrar`, `cashier`. Keeps the number if the doctor has not passed it (`status → 'added'`); otherwise clears it and issues a fresh end number.

- [ ] **Step 1: Write the failing tests** (append to `server/services/rpc/queue-reservation.test.js`)

```js
import { checkInReserved } from './queue-reservation.js';
import { today } from '../domain/day.js';

function arriveSeed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'r','x','registrar'),(3,'d','x','doctor')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'A'),(2,'B')").run();
  db.prepare("INSERT INTO services (id, name, price, requires_doctor, active) VALUES (10,'Прием',50000,1,1)").run();
  return db;
}

test('check-in keeps the number when the doctor has not passed it', () => {
  const db = arriveSeed();
  const day = today(db);
  const key = 'doc:3:' + day;
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (1,1,?,'scheduled')").run(day + 'T09:00:00Z');
  const vs = db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, queue_key, queue_no) VALUES (1,10,3,1,50000,50000,'reserved',?,3)").run(key).lastInsertRowid;
  const r = checkInReserved(db, { visit_service_id: vs }, { id: 1, role: 'registrar' });
  assert.equal(r.materialized, true);
  assert.equal(r.number, 3);
  const row = db.prepare('SELECT status, queue_no FROM visit_services WHERE id=?').get(vs);
  assert.equal(row.status, 'added');
  assert.equal(row.queue_no, 3);
});

test('check-in forfeits and re-issues at end when the doctor has passed the slot', () => {
  const db = arriveSeed();
  const day = today(db);
  const key = 'doc:3:' + day;
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (1,1,?,'scheduled'),(2,2,?,'scheduled')").run(day + 'T09:00:00Z', day + 'T09:00:00Z');
  // reserved №3, not arrived
  const vs = db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, queue_key, queue_no) VALUES (1,10,3,1,50000,50000,'reserved',?,3)").run(key).lastInsertRowid;
  // a walk-in №5 already being served -> doctor is past 3
  db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, queue_key, queue_no) VALUES (2,10,3,1,50000,50000,'in_progress',?,5)").run(key);
  const r = checkInReserved(db, { visit_service_id: vs }, { id: 1, role: 'registrar' });
  assert.equal(r.materialized, false);
  assert.equal(r.number, 6, 'fresh end number after the served №5');
  const row = db.prepare('SELECT status, queue_no FROM visit_services WHERE id=?').get(vs);
  assert.equal(row.queue_no, 6);
  assert.notEqual(row.status, 'reserved');
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test server/services/rpc/queue-reservation.test.js`
Expected: FAIL — `checkInReserved` not exported.

- [ ] **Step 3: Implement `checkInReserved`** (append to `queue-reservation.js`; add the import)

Add to the top imports:
```js
import { issueQueueNumbers } from './queue.js';
```
Then:
```js
const CHECKIN_ROLES = ['admin', 'registrar', 'cashier'];

export function checkInReserved(db, args, user) {
  requireRole(user, CHECKIN_ROLES);
  const id = args && args.visit_service_id;
  if (!isPositiveInt(id)) throw new RpcError('visit_service_id must be a positive integer.', 400);

  const run = db.transaction(() => {
    const row = db.prepare('SELECT id, status, queue_key, queue_no FROM visit_services WHERE id = ?').get(id);
    if (!row) throw new RpcError('visit_service not found.', 400);
    if (row.status !== 'reserved') throw new RpcError('this line is not a reservation.', 400);

    // Докуда дошёл врач в этой линии — максимальный номер уже вызванных/закрытых.
    const served = db.prepare(
      "SELECT MAX(queue_no) m FROM visit_services WHERE queue_key = ? AND status IN ('in_progress','completed','collected','resulted')"
    ).get(row.queue_key);
    const maxServed = Number(served && served.m) || 0;

    if (row.queue_no > maxServed) {
      // Врач ещё не дошёл — оставляем номер, возвращаем строку в живую линию.
      db.prepare("UPDATE visit_services SET status='added' WHERE id=?").run(id);
      return { materialized: true, number: row.queue_no };
    }
    // Опоздал — бронь сгорает, выдаём свежий номер в конец.
    db.prepare("UPDATE visit_services SET status='added', queue_key=NULL, queue_no=NULL WHERE id=?").run(id);
    const [ticket] = issueQueueNumbers(db, { p_ids: [id] }, user);
    return { materialized: false, number: ticket.number };
  });
  return run();
}
```

> Note: `issueQueueNumbers` allows `cashier`/`registrar`/`admin` (its `ISSUE_ROLES`), so the check-in caller is always permitted.

- [ ] **Step 4: Register the RPC**

`server/services/rpc/index.js` — extend the import:
```js
import { reservedNumbers, reserveQueueNumber, checkInReserved } from './queue-reservation.js';   // QUEUE_RESERVATION_V1
```
and add:
```js
  check_in_reserved:        (db, args, user) => checkInReserved(db, args, user),   // QUEUE_RESERVATION_V1
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --test server/services/rpc/queue-reservation.test.js`
Expected: PASS

- [ ] **Step 6: Full server suite**

Run: `npm test`
Expected: PASS (no regressions across billing/queue/visits/callcenter).

- [ ] **Step 7: Commit** (only if opted in)

```bash
git add server/services/rpc/queue-reservation.js server/services/rpc/index.js server/services/rpc/queue-reservation.test.js
git commit -m "feat(queue-reservation): check_in_reserved keeps or forfeits the slot"
```

---

### Task 8: Call-center booking dialog (client)

Add a "Забронировать номер" action to the CRM/call-center board that books a number and shows it to the operator. No DOM test harness — verify manually.

**Files:**
- Modify: `public/js/admin/views/crm.js` (add the dialog + button, following the file's existing modal/dialog helpers and `supabase.rpc` usage)

**Interfaces:**
- Consumes RPCs: `reserved_numbers({ doctor_id, day })`, `reserve_queue_number({ patient_id, doctor_id, day, number, service_ids })`.

- [ ] **Step 1: Read the existing patterns**

Read `public/js/admin/views/crm.js` for its modal helper, patient/doctor pickers, and how it calls `supabase.rpc(...)` / `supabase.from(...)`. Reuse them — do not introduce a new dialog framework.

- [ ] **Step 2: Add the "Забронировать номер" action**

Add a button on each CRM request row (or a toolbar action) that opens a dialog collecting: patient (prefer the request's linked `patient_id`; if none, require选择/registering one first), doctor (`users` where `role='doctor'`/`is_doctor`), day (date input, today or later), and one or more consultation services (`services` where `requires_doctor=1`). On doctor+day change, call:
```js
const { data } = await supabase.rpc('reserved_numbers', { doctor_id, day });
// data.taken = [numbers already used]; disable/mark these in the number picker
```
Let the operator pick a free number (a number input or a small grid; grey out `data.taken`).

- [ ] **Step 3: Submit the booking**

```js
const { data, error } = await supabase.rpc('reserve_queue_number', {
  patient_id, doctor_id, day, number, service_ids,
});
if (error) { toast(error.message, 'fail'); return; }
toast('Забронировано: №' + data.number + ' на ' + day + '. Счёт ' + (data.invoice.invoice_number || data.invoice.id) + ' — оплата при визите.', 'ok');
```
Show `data.number` prominently so the operator can read it to the patient.

- [ ] **Step 4: Manual verification**

1. `npm start`; log in as a `callcenter` operator (or admin).
2. Open the CRM board, pick a request with a linked patient, click "Забронировать номер".
3. Choose a doctor + a future day; confirm taken numbers grey out; pick a free number; submit.
4. Confirm the success toast shows the number and an invoice number.
5. In the DB (or cashier "Приём оплат"), confirm an **unpaid** invoice exists for that patient/day.
6. Re-open the dialog for the same doctor+day; confirm the just-booked number now shows as taken.

- [ ] **Step 5: Commit** (only if opted in)

```bash
git add public/js/admin/views/crm.js
git commit -m "feat(queue-reservation): call-center booking dialog"
```

---

### Task 9: Queue board — render booked tickets + check-in (client)

**Files:**
- Modify: `public/js/admin/views/queue.js`

**Interfaces:**
- Consumes: `queue_board` now returns `booked_count` per group and tickets with `state:'booked'`; RPC `check_in_reserved({ visit_service_id })`.

- [ ] **Step 1: Read the existing board renderer**

Read `public/js/admin/views/queue.js` for how it renders a group's tickets and states (`serving`/`waiting`/`unpaid`/`done`) and its `supabase.rpc('queue_board', ...)` call.

- [ ] **Step 2: Render the `booked` state**

Add a visual style for `state === 'booked'` (grey chip, label "бронь · не пришёл") and surface `group.booked_count` in the group header counts. A booked ticket must read as not-yet-here, distinct from `waiting`.

- [ ] **Step 3: Add the "Пришёл" (check-in) action**

On a `booked` ticket, add a button that needs the ticket's `visit_service_id`. If `queue_board` tickets don't already carry it, add `visit_service_id` to each ticket object in `queueBoard` (server `queue.js`, in the ticket assembly ~line 325) — a one-field, backward-compatible addition; note this small server tweak here and cover it by extending the Task 4 board test to assert the field is present. Wire the button:
```js
const { error } = await supabase.rpc('check_in_reserved', { visit_service_id });
if (error) { toast(error.message, 'fail'); return; }
await refreshBoard();
```

- [ ] **Step 4: Manual verification**

1. Book a reservation (Task 8) for **today** with a doctor.
2. Open the Queue board for today; confirm the doctor's line shows the reserved number as a grey "бронь" ticket, not counted in waiting/serving.
3. Click "Пришёл" before any higher number is served → the ticket becomes a normal waiting/unpaid ticket at the **same** number.
4. Set up a served higher number (e.g., serve a walk-in), book another reservation at a lower number, then "Пришёл" → confirm it gets a **fresh end number** instead.

- [ ] **Step 5: Commit** (only if opted in)

```bash
git add public/js/admin/views/queue.js server/services/rpc/queue.js server/services/rpc/queue-board.test.js
git commit -m "feat(queue-reservation): board booked rendering + arrival check-in"
```

---

## Self-Review

**Spec coverage:**
- Reserved number on `visit_services` (`status='reserved'`) — Tasks 5/6. ✓
- No migration for the status — confirmed, none used. ✓
- Operator picks the number; picker shows taken — Tasks 5 + 8. ✓
- Invoice at booking, pay on arrival — Task 6 (unpaid invoice) + Task 2 (guard). ✓
- Walk-in skips reserved numbers, keeps anti-reuse — Task 3. ✓
- Late/no-show: skip + re-issue at end — Task 7. ✓
- Board `booked` state, not waiting/serving — Task 4 + Task 9. ✓
- `callcenter` role can book — Task 1. ✓
- Doctor-consultations-only scope — enforced by the booking dialog (doctor + `requires_doctor` services) and the `doc:` key; lab/procedure/imaging untouched. ✓

**Placeholder scan:** No TBD/TODO; every server step carries real test + code; client steps carry the exact RPC calls and manual checks (no server test harness exists for DOM). ✓

**Type consistency:** `reservedNumbers`→`{key,taken}`, `reserveQueueNumber`→`{number,queue_key,invoice,visit_service_ids}`, `checkInReserved`→`{materialized,number}` used consistently across tasks and the client. RPC names (`reserved_numbers`, `reserve_queue_number`, `check_in_reserved`) consistent between registry and client. ✓

**Note on `visit_service_id` on board tickets:** Task 9 adds this field to `queueBoard` ticket objects (needed for check-in); it is backward-compatible and covered by extending the Task 4 test.
