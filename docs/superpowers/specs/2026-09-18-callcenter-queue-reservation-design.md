# Call-center queue-number reservation — design spec

**Date:** 2026-09-18
**Status:** Approved design (pre-implementation)
**Approach:** B — the reserved number is written directly onto the `visit_services` row at booking.

## Problem

Patients phone the clinic ahead of time and want to book their **consultation
queue number** before they arrive, paying at the clinic on the day. Today the
call center (`crm_requests`) is a lead tracker only — it records who called and
what they want, but creates no visit, no invoice, and no queue number. The
queue engine (`QUEUE_ON_ARRIVAL_V1`) deliberately refuses to issue a number for
a future day and assigns numbers strictly in arrival order.

The clinic wants: the call-center operator books a consultation with a specific
doctor on a future day, **picks a specific queue number** for that patient,
the system **generates the invoice** immediately (paid on arrival), and the
number is held for the patient.

## Decisions taken during brainstorming

- **Slot meaning:** a **reserved number in one shared line** (not a timed
  appointment, not a separate reserved band). The operator's chosen number sits
  in the same per-doctor day line as walk-ins.
- **Scope:** **doctor consultations only** (`doc:<doctor_id>:<day>` lines). Lab,
  procedure room, and imaging stay pure walk-in.
- **Number allocation:** the **operator picks the specific number**; the booking
  screen shows which numbers are already taken for that doctor+day.
- **Payment:** **invoice created at booking, paid on arrival.** The number is
  held regardless of payment (no prepayment gating).
- **Late / no-show:** **skip and re-issue at end.** The doctor skips an empty
  reserved slot. A patient who checks in *after the doctor has passed their
  number* forfeits it and receives a fresh walk-in number at the end of the
  line. A patient who checks in *before* the doctor reaches it keeps the number.

### Accepted trade-off (explicitly chosen)

A reserved number in one line re-introduces the unfairness that
`QUEUE_ON_ARRIVAL_V1` removed: a walk-in who physically arrived first can sit
behind a reserved number whose patient is not yet present. The clinic accepts
this. The forfeit rule (skip + re-issue at end) bounds the damage: a no-show
leaves at most a skipped gap, never a frozen line.

## Why Approach B (and its risks, mitigated)

Approach B stores the reservation as an ordinary `visit_services` row so the
existing queue board renders it "for free." The risks named while choosing it,
and how this design neutralizes each:

1. **Breaks the "no number before the day" invariant.** Accepted as an explicit,
   marked exception: only rows with the new `status='reserved'` carry a number
   ahead of their day. Every code path keys on that status.
2. **Overloads `visit_services.status`.** Safe: migration 004 defines
   `status TEXT NOT NULL DEFAULT 'added'` with **no CHECK** (migration 041
   confirms "status is TEXT without CHECK"), so a new `'reserved'` value needs
   no schema change. The app already uses out-of-vocabulary statuses
   (`added`, `queued`, `completed`, `collected`, `resulted`).
3. **Messy forfeit / board derivation.** Contained in one new RPC
   (`check_in_reserved`) plus a single new board state mapping.

## Data model

No new tables, no migration for the status vocabulary. A reservation is a
`visit_services` row with:

| column        | value                                             |
|---------------|---------------------------------------------------|
| `doctor_id`   | the booked doctor                                 |
| `scheduled_at`| the booked day (drives the queue day, via `COALESCE(scheduled_at, visit_date)`) |
| `queue_key`   | `doc:<doctor_id>:<day>`                            |
| `queue_no`    | the operator-chosen number                        |
| `status`      | `'reserved'` (new value)                          |
| `invoice_item_id` | linked once the invoice is raised             |

### Reserved lifecycle

```
reserved ──check-in, doctor has NOT passed the number──▶ added → (pay) queued → in_progress → completed
reserved ──check-in, doctor HAS passed the number─────▶ number cleared, fresh end number issued (forfeit)
reserved ──cancel────────────────────────────────────▶ row removed / voided, number freed
```

`'reserved'` is only ever left by `check_in_reserved` (or cancel). Payment must
**not** move a row out of `reserved` (see recordPayment guard below).

## Number allocation rule (engine change)

Walk-in issuance keeps its monotonic counter (`QUEUE_MONOTONIC_NO_V1`) but now
**skips numbers held by a `reserved` row** in the same line:

```
candidate = max(queue_counters.last_no, MAX(live queue_no)) + 1
while candidate ∈ { reserved numbers for this queue_key }:
    candidate += 1
```

This preserves anti-reuse (never hands back a deleted number) and prevents a
walk-in from colliding with an operator-picked reserved number that sits above
the current counter. Reserved numbers below the counter are naturally already
past.

## RPCs

### `reserve_queue_number(args, user)` — new
Roles: `callcenter`, `registrar`, `admin`. One transaction:
1. Validate `patient_id`, `doctor_id`, `day` (YYYY-MM-DD, not in the past),
   `number` (positive int), `service_ids` (non-empty consultation services).
2. Reject if `number` is already taken for `doc:<doctor_id>:<day>` — any live
   row (`queue_no = number AND queue_key = key`), including another `reserved`.
3. `ensureVisit(patient_id, day, doctor_id)`.
4. Insert the consultation `visit_services` row(s) (`scheduled_at = day`,
   `doctor_id` set).
5. `createInvoiceForVisit({ visit_id, visit_service_ids })` — unpaid, self-pay.
6. **Last:** `UPDATE visit_services SET status='reserved', queue_no=?, queue_key=?
   WHERE id=?` so nothing overwrites the marker.

Returns `{ number, queue_key, invoice, visit_service_ids }`.

> **Roles gap to close:** `ensureVisit`'s `ENSURE_ROLES` currently omits
> `callcenter`. Add it. Verify `createInvoiceForVisit`'s role set likewise
> permits the booking caller.

### `reserved_numbers(args, user)` — new (read)
Roles: `callcenter`, `registrar`, `admin`. Given `{ doctor_id, day }`, returns
the taken numbers for `doc:<doctor_id>:<day>` (both `reserved` and any already
issued), to drive the operator's number picker.

### `check_in_reserved(args, user)` — new
Roles: `registrar`, `cashier`, `admin`. Given `{ visit_service_id }` of a
`reserved` row:
- Compute `maxServed = MAX(queue_no)` for the line where
  `status IN ('in_progress','completed','collected','resulted')`.
- If `reserved_no > maxServed` (**not passed**): `UPDATE ... SET status='added'`,
  keeping `queue_no`. Normal cashier payment then flips it to `'queued'`.
- If `reserved_no <= maxServed` (**passed → forfeit**): `SET queue_no=NULL,
  queue_key=NULL, status='added'`, then run `issueQueueNumbers([id])` to append a
  fresh end-of-line number.

Returns `{ materialized: bool, number }`.

### `recordPayment` — modified (guard)
Add `'reserved'` to the `status NOT IN (...)` filter on the
`UPDATE visit_services SET status='queued'` step(s), so paying a reserved
invoice never strips the reserved marker before an explicit check-in. The
create-invoice path already only flips free/contractor lines and does not touch
self-pay `reserved` rows, but add the guard there too for safety.

### `issueQueueNumbers` — modified
Apply the allocation rule above: when computing a walk-in's next number, skip
numbers held by `reserved` rows in the same `queue_key`.

### `queueBoard` — modified
- `lineState('reserved') → 'booked'`.
- Add a `booked_count` per group; a `booked` ticket is **not** counted as
  `serving` or `waiting`.
- The reserved row already carries `queue_no`, so it appears in its line via the
  existing query; it is rendered distinctly.

## Client UI

- **Call-center view** (`public/js/admin/views/crm.js` / `callcenter.js`):
  a "Забронировать номер" action — pick patient, doctor, day → call
  `reserved_numbers` to show taken numbers → operator picks a free number →
  confirm → call `reserve_queue_number` → show the reserved № and invoice so the
  operator can tell the patient.
- **Queue board view** (`public/js/admin/views/queue.js`): render the `booked`
  state (grey, "бронь · не пришёл"); a "Пришёл" button on a booked ticket calls
  `check_in_reserved`.

## Testing (node --test)

1. Reserve happy path: row is `reserved` with the picked number; unpaid invoice
   created and linked.
2. Double-book: reserving a number already taken for that doctor+day is rejected.
3. Walk-in allocation skips reserved numbers and never reuses a deleted number.
4. Check-in before the doctor reaches the number: number kept, status `added`.
5. Check-in after the doctor passed the number: forfeited, fresh end number
   issued, old reserved number left empty.
6. Payment does **not** move a row out of `reserved` (guard holds).
7. `queueBoard` reports a `booked` ticket, excluded from `waiting`/`serving`.
8. Roles: `callcenter` can `reserve_queue_number` and `ensure_visit`; a
   disallowed role is refused; `check_in_reserved` is registrar/cashier/admin.

## Files touched

- `server/services/rpc/queue.js` — allocation skip, board `booked` state,
  `reserved_numbers`, `check_in_reserved` (or a new `queue-reservation.js`
  sibling module that these live in — decide during planning).
- `server/services/rpc/visits.js` — `ensureVisit` roles.
- `server/services/rpc/billing.js` — `recordPayment` reserved guard.
- `server/services/rpc/` — new `reserve_queue_number` (module TBD in planning).
- `server/routes/rpc.js` / dispatcher — register new RPCs.
- `server/db/schema-registry.js` — any read grants the booking dialog needs.
- `public/js/admin/views/crm.js` / `callcenter.js` — booking dialog.
- `public/js/admin/views/queue.js` — booked rendering + check-in button.
- New `*.test.js` for the reservation logic.

## Out of scope

- Timed appointments / reserved bands (rejected in brainstorming).
- Reservations for lab, procedure, or imaging lines.
- Prepayment / deposit gating.
- Auto no-show release on a grace timer.
