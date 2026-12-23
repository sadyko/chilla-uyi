# Hourly baby observation sheet on the bed card — design spec

**Date:** 2026-11-06
**Status:** Implemented.
**Tag in code:** `BABY_HOURLY_V1`

## Problem

When a baby has problems, the nurse keeps a second paper sheet for it, by the
hour: columns are the hours of the day (8 … 24, 1 … 7), rows are weight, breast
feeding, formula feeding, temperature, bilirubin, urine, stool, bathing, diaper
changed, photolamp.

The clinic wants the same sheet on the baby's bed card, under the «Витальные
показатели ребёнка» card (`BABY_VITALS_V1`), viewable by date and by hour.

## Decisions (user)

- **Where:** directly under the baby vitals card, above services.
- **Layout:** one day at a time, 08:00 → 07:00 as on the paper, with a date
  switcher. Clicking an hour opens a small form for that hour.
- **Cells:** numbers for weight (g), formula (ml), temperature (°C) and
  bilirubin (µmol/L); a tick for breast feeding, urine, stool, bathing, diaper
  changed and photolamp.
- **Visibility:** the sheet is kept only for some babies, so the card is folded
  into one line until someone starts it.
- **Printing:** yes — the selected day, in the paper sheet's layout.

## What the user sees

Shown for a patient under one year (`isBaby`, the rule the «Мать» block and the
vitals sheet use). A sheet that already has records stays visible after the
child turns one. For anyone else the card is absent and takes no space.

**Folded** (no records yet): the title, «Ведётся, если у ребёнка есть
проблемы.» and the button «Начать почасовое наблюдение». Pressing it opens the
sheet with the form for the current hour. An empty sheet opened by mistake can
be folded back with «Свернуть»; a sheet with records is always open.

**Sheet.** Header: ‹ date ›, «Печать», «Записать за час». The table shows one
sheet day: 24 hour columns in the paper's order, with their calendar dates above
them (16 hours of the first date, 8 of the next), the ten rows, and a
«Медсестра» row with the initials of whoever recorded the hour (full name and
time in the tooltip). The current hour's column head is tinted. A temperature
outside the newborn range (the vitals sheet's `NEWBORN_RANGES`) is highlighted;
nothing else is — the bilirubin norm depends on the age in hours.

- The date switcher moves between the admission's first sheet day and today's.
- Hours that have not come yet are greyed and do not open.
- On a narrow screen the table scrolls sideways; the label column stays fixed.

**Form** (inline, at the top of the card — the bed card owns Escape, so no
second modal): date, hour, the four numbers, the six ticks as toggle buttons,
«Отмена» / «Сохранить». It shows the real calendar date and clock hour.

- Saving replaces the hour's record. Saving with everything cleared deletes it;
  an empty record for an empty hour is refused.
- Changing the date or hour retargets the form: an hour that has a record shows
  that record; an empty hour keeps what was typed (but not values that were
  merely being viewed).
- A typing mistake (36.6 → 366) is refused before the request, naming the row.
  A server refusal leaves the form open with its values.

**Print.** A4 landscape, one sheet day: clinic logo or name, title, baby's name,
date of birth, mother's name, ward · bed, the date range, then the table as on
the paper plus the nurse row. Empty cells print empty so the sheet can be
completed by hand. Printed in Russian, the language of the paper sheet, whatever
the interface language.

## The day rule

A record stores the **real** calendar date and clock hour (`obs_date`, `hour`
0–23): 03:00 on the 7th is the 7th, hour 3. A *sheet day* is presentation only:
it runs from 08:00 to 07:59 the next morning, so that record appears on the
sheet of the 6th, in column «3». This is the same rule as the vitals sheet
(«the night after a day belongs to that day»), without storing a date that is
not the real one.

## Architecture

The rows are described once, in `public/js/shared/baby-hourly.js` (`ROWS`: key,
type `number` / `mark`, label, limits). The table, the form, the server check
and the print are all built from that description: changing a row to follow the
paper means editing one entry, with no screen, server or database change.

### Data — migration `108_baby_hourly.sql`

`baby_hourly_obs (id, admission_id, obs_date, hour, data, recorded_by,
recorded_at)`, `UNIQUE (admission_id, obs_date, hour)`, `hour BETWEEN 0 AND 23`.
`data` is JSON holding only known, filled rows. Keyed by admission, not patient:
the sheet belongs to a stay.

### Server — `server/services/rpc/baby-hourly.js`

Roles as for the health block: admin, registrar, doctor, nurse.

- `baby_hourly { admission_id }` → `{ cells, context }` — every record of the
  stay (the card pages through days itself) and what print takes from the
  system: patient name, date of birth, mother's name, admission time, ward, bed.
- `save_baby_hourly { admission_id, obs_date, hour, data }` → the saved record,
  or `{ deleted: true, obs_date, hour }`. Values are re-validated with the shared
  description; unknown keys are dropped. `obs_date` may not be earlier than one
  day before the admission date nor later than tomorrow (UTC) — the margin
  covers the UTC / local offset.

The server does not check the patient's age (same decision as `BABY_VITALS_V1`).

### Client

- `public/js/shared/baby-hourly.js` — `ROWS`, the sheet-day arithmetic,
  `cleanHourly`, cell text. No DOM, no network.
- `public/js/shared/baby-hourly-print.js` — `buildHourlyPrintHtml`, returns the
  printable page as a string.
- `public/js/admin/views/baby-hourly.js` — `babyHourlyCard(admissionId)`: one
  persistent element that loads itself and hides itself for a non-baby.
- `ward-beds.js` — creates the element once per bed card and appends it right
  after the baby vitals sheet.
- `i18n-strings.js` — 22 new entries (ru / en / uz).

No CSS was added: the card reuses the vitals sheet's `ahx__sheet…` classes.

## Limits (typing-mistake guards, not norms)

Weight 300–20 000 g (whole), formula 1–500 ml (whole), temperature 30–43 °C,
bilirubin 0–1000 µmol/L. A clinician should confirm them.

## Testing

- `108.test.js` — table, one record per admission / day / hour, hour range,
  foreign key.
- `shared/baby-hourly.test.js` — rows match the paper; hour order; the day
  rule; future hours; every value rule; cell text; highlighting.
- `shared/baby-hourly-print.test.js` — header, hour order, values in their
  columns, the night belonging to the sheet, blanks, escaping, logo, landscape.
- `rpc/baby-hourly.test.js` — context, save, replace, delete on empty,
  refusals (values, date, hour, admission, role), only this stay's records.
- `baby-hourly-strings.test.mjs` — every string has ru / en / uz and is defined
  once; every Russian label in the view's code is in the checked list.
- `baby-hourly-live.test.mjs` — the real card in a minimal DOM against the real
  server on an in-memory database, with an injected clock: hidden for an adult,
  folded for a baby, start, record, edit, delete, typing mistake, future hours,
  the night, day paging, retargeting, server refusal, print, load failure,
  first birthday, mounting in the bed card.

## Out of scope

- A note per hour (the paper has no such row).
- Feeding these values into the vitals sheet or the admission documents.
- Printing several days at once.
