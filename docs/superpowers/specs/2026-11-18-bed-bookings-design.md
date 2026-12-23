# Bed bookings on the inpatient board — design spec

**Date:** 2026-11-18
**Status:** Implemented.
**Tag in code:** `BED_BOOKING_V1`

## Problem

A client of the care home agrees on a stay in advance: from which date, for how
long, in which ward. The bed board showed only who is lying now; promised beds
lived in people's heads. The owner asked for a booking function in the
inpatient department.

## Decisions

- **A booking is** patient + bed (and ward) + check-in date + check-out date +
  note, optionally the whole ward (same meaning as `whole_ward` on an
  admission). Check-out is exclusive: 20.11–30.11 is ten nights, and on 30.11
  the bed can be promised to the next person.
- **Conflicts** the server refuses: the same bed on overlapping dates; any bed
  of a ward when either booking takes the ward whole; a second booking for the
  same patient on overlapping dates. Messages name who holds the bed and when.
- **Current admissions are not a conflict**: the discharge date is not known in
  advance, and refusing to book an occupied bed would forbid a normal queue.
- **A whole-ward booking** needs the ward's whole-ward price (as admission does).
- **Lifecycle:** `booked` → `arrived` (closed by an admission, with its number)
  or `cancelled` (kept in history). No editing of arrived/cancelled bookings.
- **Dates** are the clinic's calendar days; "today" is the server's local date.
  Check-in may not be in the past for a new booking; an existing booking whose
  check-in has passed may still be edited (check-out, note) without moving the
  check-in further back. Maximum 365 nights.

## What the user sees (Стационар → Ward & beds)

- **«Забронировать»** in the page head opens the booking window from any tab:
  ward → bed (beds of that ward), «Палата целиком», check-in (today) and
  check-out (+7 nights) with the night count, patient search (same search as
  the admit window), note.
- **Each bed tile** has a small calendar button that opens the same window with
  that bed preselected, and shows the bed's next booking: «Бронь 20.11–30.11 ·
  Алиева Мадина · через 4 дн.» — or «Ожидается сегодня» / «Ожидалась 2 дн.
  назад» in orange when the check-in day has come.
- **Arrival:** on the check-in day, clicking a *free* bed with a due booking
  opens the usual admit window with the booked patient already chosen (and an
  orange line «По брони: заезд …, выезд …»); after the admission the booking is
  closed with its number. A whole-ward booking admits as whole ward. A future
  booking does not hold the bed: until its day the bed can be used by anyone.
- **Tab «Бронь»** (with a count of active bookings): upcoming bookings ordered
  by check-in — dates with the due label, nights, patient with MRN and phone,
  ward / bed, note, who booked — and per row «Заселить» (the admit window),
  «Изменить», «Отменить» (with confirmation). If the booked patient is already
  admitted elsewhere, the row says so and offers «Отметить заселённой», which
  closes the booking with that admission. «Показать прошлые» adds arrived and
  cancelled bookings.

## Data — migration `112_bed_bookings.sql`

`bed_bookings (id, patient_id, ward_id, bed_id, whole_ward, check_in,
check_out, note, status, admission_id, created_by, created_at, updated_at)`,
`CHECK (check_out > check_in)`, status in booked / arrived / cancelled.

## Server — `server/services/rpc/bed-bookings.js`

- `bed_bookings { scope: 'upcoming' | 'all' }` → `{ today, bookings }` with
  patient name / MRN / phone, ward name, bed code, who booked, admission number,
  nights, and `patient_active_admission_id`.
- `create_bed_booking`, `update_bed_booking`, `cancel_bed_booking`,
  `arrive_bed_booking { id, admission_id }` (the admission must belong to the
  booked patient).

Roles: view — admin, registrar, cashier, doctor, nurse; book / change / cancel —
admin, registrar, nurse, doctor (the admit roles).

## Client

- `public/js/shared/bed-bookings.js` — nights, overlap, conflict rule, due
  state, next booking per bed. No DOM.
- `public/js/admin/views/bed-bookings.js` — the booking window, the tile line,
  the «Бронь» tab.
- `ward-beds.js` — loads bookings with the board, the tab and the button, the
  tile button and line, free bed + due booking → admit with that patient,
  `admitModal(bed, ward, root, { booking })` closes the booking after admission.
- 34 new strings in `i18n-strings.js`.

## Tests

`112.test.js`, `shared/bed-bookings.test.js`, `rpc/bed-bookings.test.js`,
`bed-bookings-live.test.mjs` (the real board against the real server on an
in-memory database: booking from the button and from a tile, whole ward
refused without a price, conflict message, due booking → admit → booking
closed, due labels, the tab with edit / cancel / history, «Заселить»,
«Отметить заселённой», the tab count, strings, no server import).

## Out of scope

- Bookings from the patient card or the call centre.
- A calendar view of occupancy by day.
- Reminders before the check-in day.
