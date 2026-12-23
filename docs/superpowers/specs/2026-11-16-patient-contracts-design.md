# Patient contracts tab — design spec

**Date:** 2026-11-16
**Status:** Implemented.
**Tag in code:** `PATIENT_CONTRACTS_V1` (builds on `PATIENT_CONTRACT_V1`, the print-only contract in the «Документы» tab, 2026-11-07)

## Problem

The clinic signs «Договор на оказание платных услуг по индивидуальному уходу
физическим лицам» with every client. The owner asked that the fields be filled
from the patient's data, that the contract date be the signing date, and for a
contracts block "at the end of the line" — the patient card's tab row.

The print-only version printed a blank contract dated the day of printing. A
signed contract is an event: it has its own date, a service period, a cost,
and the customer details as they were that day. Re-printing it later must give
the same document.

## What the user sees

A new last tab in the patient card: **«Договоры»** (after «Деталь»).

- **List** of the patient's contracts: № (clinic-wide sequence), date, period,
  cost, who drew it up; «Печать» and «Удалить» (with confirmation).
- **«Новый договор»** opens an inline form: contract date (defaults to today —
  the signing day), period from/to, cost in UZS; then the customer details —
  full name (from the card, not typed), passport series and number, issued by,
  PINFL, address, phone — pre-filled from the card and editable. A checkbox
  «Обновить карту пациента этими данными» (on by default) writes what was typed
  back into the card, so the contract is where missing passports get entered.
  If the card has no passport the form says so.
- **«Сохранить»** / **«Сохранить и печатать»**.
- **Print** uses the stored snapshot and the stored date: period as words
  («с «16» ноября 2026г. по «05» декабря 2026г.»), cost as digits and words
  («1 500 000 (один миллион пятьсот тысяч) сум»). Blank lines remain for what
  was not entered.

The print-only row in «Документы» stays as a blank form for hand completion.

## Data — migration `111_patient_contracts.sql`

`patient_contracts (id, patient_id, contract_no UNIQUE, signed_at, period_from,
period_to, amount, full_name, passport_number, passport_issued_by, national_id,
address, phone, created_by, created_at)`. Customer fields are a snapshot.

## Server — `server/services/rpc/patient-contracts.js`

- `patient_contracts { patient_id }` — list, newest first. Roles: admin,
  registrar, cashier, doctor, nurse.
- `save_patient_contract { patient_id, signed_at, period_from, period_to,
  amount, passport_number, passport_issued_by, national_id, address, phone,
  update_patient }` — validates (dates, period order, cost 0…10¹¹), assigns the
  next number, stores the snapshot and, when `update_patient` is not false,
  writes non-empty changed values into `patients` in the same transaction. Roles:
  admin, registrar, cashier.
- `delete_patient_contract { id }` — same roles.

## Client

- `public/js/shared/sum-words.js` — amount in Russian words.
- `public/js/shared/contract-print.js` — `buildContractHtml` gains `period` and
  `amount`; without them the output is unchanged (the earlier tests still pass).
- `public/js/admin/views/patient-contracts.js` — the tab.
- `patient-card.js` — tab `contracts` last in `TABS`; `paintBody` mounts it with
  `onPatientChanged: reload`.
- 23 new strings in `i18n-strings.js`.

The view must not import from `server/` — the static server serves only
`public/`, and such an import loads in Node tests but breaks the tab in the
browser (found during the visual check; now guarded by a test).

## Tests

`111.test.js`, `sum-words.test.js`, `contract-fill.test.js`,
`rpc/patient-contracts.test.js`, `patient-contracts-tab.test.mjs` (real tab
against the real server on an in-memory database: form pre-fill, save, write-back
to the card, validation, print with the signing date, save-and-print, blocked
popup, delete, wiring, strings).

## Out of scope

- A number printed on the contract (the clinic's form has none).
- Editing a saved contract (delete and draw up again).
- Contracts outside the patient card (a clinic-wide register).
