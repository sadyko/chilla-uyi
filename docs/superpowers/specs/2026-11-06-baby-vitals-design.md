# Baby vitals on the inpatient bed card — design spec

**Date:** 2026-11-06
**Status:** Implemented. Revised the same day — see "History of the decision".
**Approach:** the baby is admitted as its own patient; its bed card shows the observation sheet.

## Problem

A baby may be in the inpatient ward. The bed card's «Здоровье пациента» block
has one «Витальные показатели» card with adult fields and adult highlighting.
Nurses keep the baby's observations on a paper form, «Bemorning 7 kunlik
kuzatuvi»: seven days, each split into Kun / Tun, with rows for temperature,
blood pressure, pulse, breathing rate, SpO₂, weight, pain 0–10 and the nurse's
name.

The clinic wants one more vitals card, for the baby. Pressing its record button
must offer the paper form's fields, and the card must show the day-by-day sheet
the way the paper does.

## History of the decision

- **First approved design:** the baby is its own patient but is not admitted;
  it is linked to the mother's admission (`admissions.baby_patient_id`), and the
  sheet sits on the mother's bed card. This was built and tested.
- **During the work** another session added `MOTHER_LINK_V1`: a «Мать» block on
  the bed card of a baby who is admitted **on its own bed**. That contradicted
  the premise above, so the question was put to the user.
- **Final decision (user):** the sheet belongs **only on the baby's own bed
  card**. The link-a-baby step on the mother's card was removed, together with
  `baby_patient_id` and the `set_admission_baby` RPC. Migration 106 had not been
  applied to the real database at that point, so it was simply rewritten.

## Decisions

- **Who gets the sheet:** a patient younger than one year — the same rule as
  the «Мать» block (`isBaby` in `public/js/shared/mother-link.js`), so that both
  appear together. A sheet that already has entries stays visible even after
  the child turns one.
- **Where the readings go:** into the admitted patient's own record. There is
  no link to a mother in this feature; `MOTHER_LINK_V1` owns that.
- **The ordinary «Витальные показатели» card is not changed** and is still
  shown for a baby. It does not pick up sheet entries: it highlights by adult
  norms, and a newborn's pulse of 140 would always be flagged.
- **The server does not check the age.** Whether to show the sheet is decided
  by the card. A refusal "the patient has turned one" in the middle of a stay
  would cut the sheet off for no clinical reason.
- **One baby per bed card**; twins are two admissions, each with its own sheet.

## What the user sees

On the bed card of a patient under one year, a full-width card «Витальные
показатели ребёнка» is the **first block of the bed card**: directly under the
row of action buttons, above «Услуги», «Товары» and the whole «Здоровье
пациента» section. (User request after seeing the card: "Baby weekly vitals
should be on top" — it is the nurse's working sheet, and it had been below the
services, the allergy banner and four cards.) It is full width because fourteen
columns do not fit a 320 px grid card. For any other patient the card is absent
and its place takes no space.

The bed card gives the health block a separate element for the sheet
(`renderAdmissionHealth(container, admissionId, { babySheetEl })`). Without
that element the sheet is the first card of the health block, above the allergy
banner.

```
ВИТАЛЬНЫЕ ПОКАЗАТЕЛИ РЕБЁНКА                3 дн.   ‹ дни 1–7 ›  [+ Записать показатели]
┌─────────────┬───────────┬───────────┬───────────┬ … ┬───────────┐
│ Что измеряем│  1-й день │  2-й день │  3-й день │   │  7-й день │
│             │   06.11   │   07.11   │   08.11   │   │   12.11   │
│             │ Днём│Ночью│ Днём│Ночью│ Днём│Ночью│   │ Днём│Ночью│
├─────────────┼─────┼─────┼─────┼─────┼─────┼─────┼ … ┼─────┼─────┤
│ Температура │ 36.6│ 36.8│ 37.9│ 36.9│ 36.7│     │   │     │     │
│ АД          │     │     │     │     │     │     │   │     │     │
│ Пульс       │ 140 │ 136 │ 168 │ 150 │ 142 │     │   │     │     │
│ ЧДД         │  44 │  46 │  48 │  45 │  44 │     │   │     │     │
│ SpO₂        │  98 │  97 │  96 │  98 │  98 │     │   │     │     │
│ Вес, г      │ 3250│     │ 3180│     │ 3210│     │   │     │     │
│ Боль 0–10   │  0  │  0  │  2  │  0  │  0  │     │   │     │     │
│ Медсестра   │ Н.К.│ Д.С.│ Н.К.│ Д.С.│ Н.К.│     │   │     │     │
└─────────────┴─────┴─────┴─────┴─────┴─────┴─────┴ … ┴─────┴─────┘
```

- **Header:** the baby's age in days (months after the first month) — the
  «Пациент» card shows a newborn as «0 лет» — the week pager and the record
  button.
- **Rows** are the paper form's rows, in the paper's order.
- **Columns:** day N is a calendar date. Day 1 is the local date of the
  admission's `admitted_at` — or the date before it when the patient was
  admitted before 08:00, because that moment belongs to the previous day's
  night. Each day has «Днём» and «Ночью» (Kun / Tun). Today's column is tinted.
- **Pager ‹ ›** moves one week at a time (days 1–7, 8–14, …). The card opens on
  the week that contains today. There is no upper limit on weeks.
- **+ Записать показатели** opens the form for the current cell: before 08:00 →
  yesterday, night; 08:00–19:59 → today, day; from 20:00 → today, night. The
  night after a day belongs to that day, as on the paper.
- **Clicking a cell** opens the same form for that day and shift, pre-filled if
  the cell has a reading. Cells of future days do not open.
- **Медсестра** shows the initials of whoever saved the cell; the full name, the
  save time and the note are in the cell's tooltip.
- The table scrolls horizontally on narrow screens; the first column stays
  fixed.

### The form

Opens inline at the top of the card (same pattern as the ordinary vitals form —
the bed card owns Escape, so no second modal).

Fields: day (a date, limited to the stay), shift (Днём / Ночью), Температура °C,
АД сист., АД диаст., Пульс, ЧДД, SpO₂ %, Вес г, Боль 0–10, Заметка. Buttons
«Отмена» and «Сохранить».

Saving replaces the cell: there is exactly one reading per day and shift.
Saving an existing cell with every field empty removes the reading. Saving a
new cell with every field empty is refused («Заполните хотя бы один
показатель.»). Changing the day or the shift in the form retargets it: an
occupied cell shows its own values, an empty one keeps what was typed.

### Highlighting

A cell value outside these newborn ranges gets the existing warning style:

| Row | Highlighted when |
|---|---|
| Температура | below 36.5 or above 37.5 °C |
| Пульс | below 100 or above 160 |
| ЧДД | below 30 or above 60 |
| SpO₂ | below 95 |
| Боль | 4 or more |
| АД, Вес | never |

The ranges live in one constant (`NEWBORN_RANGES` in
`public/js/shared/baby-sheet.js`). They are a visual aid only, and the clinic's
paediatrician is to confirm the numbers.

### Languages

Every new string has `ru` / `en` / `uz` entries in `i18n-strings.js`. The Uzbek
labels come from the paper form: Tana harorati, Qon bosimi, Puls, Nafas olish
chastotasi, SpO₂, Vazn, Og'riq darajasi 0–10, Hamshira, Kun, Tun, «N-kun». The
card uses its own source strings wherever a shared key is translated unsuitably
or is also used by the ordinary vitals form: «Записать показатели» (the shared
«Записать» is "Book"), «Днём» / «Ночью» (the shared «День» is "Afternoon"), and
its own form labels, so that no label on the ordinary card changes in any
language.

## Data model

Migration `106_baby_vitals.sql`:

```sql
ALTER TABLE patient_vitals ADD COLUMN pain_score INTEGER
  CHECK (pain_score IS NULL OR pain_score BETWEEN 0 AND 10);
ALTER TABLE patient_vitals ADD COLUMN obs_date TEXT;   -- 'YYYY-MM-DD', clinic-local day of the sheet cell
ALTER TABLE patient_vitals ADD COLUMN shift TEXT
  CHECK (shift IS NULL OR shift IN ('day','night'));

CREATE UNIQUE INDEX idx_patient_vitals_cell
  ON patient_vitals(patient_id, obs_date, shift) WHERE obs_date IS NOT NULL;
```

- A sheet cell is a `patient_vitals` row of the admitted patient with
  `obs_date` / `shift` set. Rows with `obs_date IS NULL` are ordinary readings.
- Weight is entered and shown in grams and stored in the existing `weight_kg`
  column (grams ÷ 1000).
- The `admissions` table is not changed.
- The registry entry for `patient_vitals` is not changed: sheet cells are
  written only through the RPC below. The doctor-workspace strip reads the
  latest `patient_vitals` row of a patient, so it shows the latest sheet entry
  for a baby.

## Server

In `server/services/rpc/`, registered in `index.js`. Roles are the same as the
health block: `admin`, `registrar`, `doctor`, `nurse`.

### `admission_health` (extended)

- Adds `baby_sheet`: the patient's cells with `obs_date` from one day before
  the admission date onward (the margin covers the UTC / local offset and
  admissions before 08:00), ordered by `obs_date`, `shift`. Each cell: `id,
  obs_date, shift, temp_c, bp_sys, bp_dia, pulse_bpm, resp_rate, spo2,
  weight_kg, pain_score, notes, recorded_at, recorded_by_name`.
- The existing `vitals` list now excludes sheet cells (`obs_date IS NULL`).

### `save_baby_vitals` `{ admission_id, obs_date, shift, temp_c, bp_sys, bp_dia, pulse_bpm, resp_rate, spo2, weight_g, pain_score, notes }`

- Writes to the admission's own patient.
- `obs_date` is a real `YYYY-MM-DD` date, not earlier than one day before the
  admission date and not later than tomorrow. `shift` is `day` or `night`.
- Values are numbers or empty. Each has a plausibility range that rejects
  typing mistakes (`LIMITS` in `shared/baby-sheet.js`, used by the form too):
  temperature 30–43, systolic 20–200, diastolic 10–150, pulse 30–250, breathing
  rate 5–120, SpO₂ 50–100, weight 300–20000 g, pain 0–10 (whole number).
  `notes` is at most 2000 characters.
- Upsert on `(patient_id, obs_date, shift)`: every measurement field, `notes`,
  `recorded_by` and `recorded_at` are replaced.
- All values empty: an existing cell is deleted; with no existing cell the call
  is refused.
- Returns the saved row, or `{ deleted: true, obs_date, shift }`.

## Client

- **`public/js/shared/baby-sheet.js`** — DOM-free arithmetic and constants:
  dates, day numbers, the cell for "now", week pages, age, `LIMITS`,
  `NEWBORN_RANGES`. Imported by the browser, the server and the tests.
- **`public/js/admin/views/baby-vitals.js`** — `babyVitalsCard(d, ctx)`:
  returns the card, or `null` when the patient is not a baby and has no sheet.
  `ctx = { admissionId, state, repaint, reload }`.
- **`admission-health.js`** — keeps the card's state (`page`, `form`), puts the
  card into `opts.babySheetEl` (hiding that element when there is no card), or,
  without it, at the top of its own block.
- **`ward-beds.js`** — creates `babySheetEl`, passes it to the health block and
  appends it in `paintRight` right after the action panel. Like `healthEl`, it
  is one persistent node, so an open form survives the bed card's repaints.
- **`admin-views.css`** — sheet styles (`ahx__sheet…`).
- Version tags bumped: `admission-health.js?v=ahx3`, `ward-beds.js?v=ahx3`,
  `admin-views.css?v=ahx2`.

## Errors

Client-side checks stop typing mistakes before the request. Server refusals are
shown as a toast and leave the form open with its values.

## Testing

- **`106.test.js`** — the new columns; the pain and shift checks; one row per
  cell; ordinary readings unrestricted; `admissions` unchanged.
- **`baby-sheet.test.js`** — dates, day numbers, the default cell at 07:59 /
  08:00 / 19:59 / 20:00, pages, age, initials, highlighting, limits.
- **`admission-baby.test.js`** — a new cell, replace, day vs night, delete on
  empty, refusals (role, dates, shift, ranges, notes), only this stay's cells,
  one sheet per patient.
- **`admission-health.test.js`** — `baby_sheet` is returned; sheet cells do not
  appear in `vitals`.
- **`baby-vitals-strings / -view / -wiring.test.mjs`** — every string is
  translated and defined once; static checks of the view and its mounting; the
  ordinary card's code is untouched.
- **`baby-vitals-live.test.mjs`** — the real card in a minimal DOM against the
  real server on an in-memory database: an adult has no sheet; a baby has it at
  once; record, correct, typing mistake, server refusal, delete, week paging; a
  started sheet survives the first birthday.

## Chart view (`BABY_CHART_V1`, added 2026-11-06)

Asked for after the sheet shipped: make «Записать показатели» yellow, and put a
button next to it that shows the same readings as a graph, to see the changes.

- **Buttons.** «Записать показатели» is `btn-yellow` (the card's main action).
  Right after it, «График» opens the chart window.
- **A window, with large charts** (`BABY_CHART_POPUP_V1`, same day). The first
  version swapped the table for seven small charts inside the card. The owner
  asked for a popup where the changes are clearly visible, "not such small". So:
  - «График» opens a window on top of the bed card; the table stays in the card
    (the «Таблица» toggle and `state.chart` are gone). The window's size comes
    from the app-wide `MODAL_FULLSCREEN_V1` rule (near full screen).
  - The window catches Escape first and stops it, so Escape closes the chart and
    not the bed card under it — the reason the first version avoided a window.
    It also closes by its button and by a click outside.
  - Charts are at least 540 px wide: four in a row on a 2560 px screen, three on
    1920, two on 1366; two of ≥420 px up to 1180 px, one below 900 px.
  - Every point carries its value, so the chart reads without the mouse. On a
    long stay (points closer than 34 px) only the last, first, highest and
    lowest are labelled, in that order of priority, and the dots are smaller.
  - The chart head shows the latest value in large type and, beside it, the
    change from the previous reading: «▲ +0.4», «▼ −0.9», «без изменений» (for
    BP both numbers). The arrow is neutral in colour — a rising weight is good,
    a rising temperature is not; "bad" is shown only by the out-of-range orange.
  - A soft fill under the line (single-line charts), a halo around out-of-range
    dots, today's column tinted, «норма» written beside the band, and day labels
    with calendar dates («3-й день», 08.11) while the axis is ten days or less.
- **One chart per indicator** (temperature, BP, pulse, breathing rate,
  SpO₂, weight, pain — the paper form's order), each with its own scale. The
  units differ, so a shared scale or two scales on one plot would mean nothing.
  BP is the only chart with two lines (systolic, diastolic — same hue, the
  second lighter, labelled beside the title).
- **The whole stay, not one week.** The time axis is days 1–7 during the first
  week (like the paper form), then grows to today or the last reading. Two
  positions per day: day and night shift.
- **Normal range.** A green band from `NEWBORN_RANGES`, with the numbers beside
  the chart title («норма 36.5–37.5»). A reading outside it is marked three
  ways: an orange dot and label, its position outside the band, and ↑ / ↓ beside
  the number. BP and weight have no range.
- **Reading a value.** The chart title shows the latest reading and when it was
  taken. Pointing at any chart (or ← → on the keyboard) puts a crosshair on the
  same reading in every chart and shows that moment's values instead.
- **Empty.** An indicator with no readings says «нет записей»; a sheet with no
  readings at all shows one line in the window instead of seven empty charts.

Files: `shared/baby-chart.js` (axis and scale arithmetic, no DOM),
`views/baby-vitals-chart.js` (the SVG and `openBabyChartWindow`), the button in
`views/baby-vitals.js`, styles after the sheet's in `admin-views.css`. No server
change: the chart draws `baby_sheet`, which the card already has. Tests:
`baby-chart.test.js`, `baby-vitals-chart.test.mjs` (the real card in a minimal
DOM: both buttons, the window and its three ways to close, every chart, value
labels, the change badge, a long stay, hover, keyboard).

## Out of scope

- Printing the sheet in the paper form's layout.
- Hiding or adapting the ordinary «Витальные показатели» card for babies.
- Any change to the doctor workspace strip.
