# Fund cases («Фонды») — design spec

**Date:** 2026-10-24
**Status:** Approved design (Parts 1–2 approved in chat; pre-implementation)
**Approach:** A — a dedicated module with its own tables, modelled on the CRM kanban.

## Problem

The clinic treats patients whose treatment is paid by a fund: government
insurance, the VAQF charity fund, and the «Saxovat va ko'mak» charity fund.
Each funded treatment starts with a government order («Yo'llanma») and needs a
fixed set of documents before treatment can begin. Today nothing tracks which
documents a case has, which are missing, or where each case stands — staff keep
it in their heads and in paper folders.

The clinic wants a funnel, like CRM, for these cases: create the patient, open a
case for a fund, collect the fund's required documents as attached files, and
move the case through stages.

## Decisions taken during brainstorming

- **Shape:** a kanban with stages, like CRM.
- **Unit of work:** **one case per Yo'llanma.** A returning patient gets a new
  case; documents from an earlier case may be reused.
- **Billing:** **none.** The section is a funnel only. It does not set
  `invoices.payer_id`, does not touch `patients.payer_id`, and does not reference
  the `payers` table. The fund is a label on the case.
- **Who uses it:** a **new role** «Менеджер по фондам» (key `fund_manager`), plus
  `admin` (full access, as everywhere).
- **Stages:** Новый → Сбор документов → Документы готовы → На лечении → Завершено,
  plus «Отказ» as a side status.
- **Patient creation:** the **same** registration form as reception and CRM
  (`patientFormCard` + `openDuplicatePatientDialog` from `registration.js`),
  including its duplicate check — no separate form.

## Required documents per fund

One shared definition, used by both server and client
(`public/js/shared/fund-docs.js`, importable from Node like
`shared/payment-methods.js`):

| Key | Document | `gov_insurance` | `vaqf` | `saxovat` |
|---|---|:-:|:-:|:-:|
| `passport` | Паспорт | ✔ | ✔ | ✔ |
| `xulosa` | Заключение врача (XULOSA) | ✔ | ✔ | ✔ |
| `vaqf_certificate` | Сертификат VAQF | | ✔ | |
| `mahalla_decision` | Решение махалли («Mahalla 7-ligi qarori») | | | ✔ |
| `order` | Направление (Yo'llanma) | ✔ | ✔ | ✔ |

Fund labels: `gov_insurance` — «Государственное страхование»,
`vaqf` — «VAQF», `saxovat` — «Saxovat va ko'mak».

## Data model

Next free migration number at implementation time (currently `099`; re-check —
other sessions add migrations).

```sql
CREATE TABLE fund_cases (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id  INTEGER NOT NULL REFERENCES patients(id),
  fund        TEXT NOT NULL CHECK (fund IN ('gov_insurance','vaqf','saxovat')),
  stage       TEXT NOT NULL DEFAULT 'new'
              CHECK (stage IN ('new','collecting','ready','treatment','done','rejected')),
  note        TEXT NOT NULL DEFAULT '',
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_fund_cases_patient ON fund_cases(patient_id);
CREATE INDEX idx_fund_cases_stage   ON fund_cases(stage);

CREATE TABLE fund_case_documents (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id      INTEGER NOT NULL REFERENCES fund_cases(id),
  doc_key      TEXT NOT NULL,          -- validated against shared/fund-docs.js
  file_name    TEXT NOT NULL,
  file_path    TEXT NOT NULL,          -- clinic-docs bucket path
  file_size    INTEGER,
  content_type TEXT,
  replaced_at  TEXT,                   -- NULL = current file for this slot
  created_by   INTEGER REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_fund_case_docs_case ON fund_case_documents(case_id, doc_key);
CREATE TABLE fund_case_events (           -- short history shown in the case card
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id    INTEGER NOT NULL REFERENCES fund_cases(id),
  kind       TEXT NOT NULL,               -- 'created' | 'stage' | 'doc_added' | 'doc_replaced'
  detail     TEXT NOT NULL DEFAULT '',
  user_id    INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
```

- At most **one current file per slot** (`replaced_at IS NULL`). Replacing a
  file stamps `replaced_at` on the old row; old rows stay for history, files are
  not deleted from disk.
- Files live in the existing `clinic-docs` storage bucket under
  `fund-cases/<case_id>/<doc_key>/…` (uploaded via `public/js/admin/storage.js`
  `uploadFile`), the same mechanism the patient card «Документы» tab uses.

## Server (RPC module `server/services/rpc/fund-cases.js`)

All writes go through RPCs (not raw table writes), so the rules live in one place.
Roles: `fund_manager`, `admin` for everything below; read for `admin`,
`fund_manager`.

- `fund_case_create({ patient_id, fund, note })` → case; event `created`.
- `fund_case_attach({ case_id, doc_key, file_name, file_path, file_size, content_type })`
  — validates `doc_key` belongs to the case's fund; stamps `replaced_at` on the
  previous current row of that slot; event `doc_added` / `doc_replaced`.
- `fund_case_reuse_doc({ case_id, doc_key, from_document_id })` — copies the row
  (same file path) from an earlier case **of the same patient**; used for the
  passport.
- `fund_case_set_stage({ case_id, stage })` — **rejects** `ready`, `treatment`
  and `done` unless every required slot of the case's fund has a current file
  (error lists the missing documents in Russian). `rejected` and moving back are
  always allowed. Event `stage`.
- `fund_case_board({ fund?, from?, to?, search? })` → cases with patient name,
  phone, MRN, fund, stage, `docs_have`, `docs_need`, created_at.
- `fund_case_get({ case_id })` → case + current documents + events.

Schema registry: read access for the board/card goes through the RPCs; tables
are not exposed for direct client writes.

## Role

- Add `fund_manager` to `VALID_ROLES` (`server/services/roles.js`) and to the
  role lists in the staff editor (`settings-hub.js` `ROLE_LIST`, `employees.js`,
  `section-import-export.js`) with label «Менеджер по фондам» — the same path as
  `medrep` (MEDREP_ROLE_V1).
- The role sees the «Фонды» menu item and patient registration (needed to create
  patients); nothing else by default.
- **Patient creation rights:** `savePatient` writes `patients` (and guardian /
  phone-key side tables) through the schema registry, whose insert roles today
  do not include `fund_manager`. Add `fund_manager` to exactly the insert roles
  that `callcenter` has for patient registration — otherwise «Новый случай»
  fails for the role it was built for. Covered by a role test.

## Client

- **Navigation:** `{ id: 'funds', label: 'Фонды', icon: … }` in admin.js `NAV`
  under `Operations`, right after `crm`; crumb `funds: ['Operations','Фонды']`;
  route → `renderFunds`. Matching `NAV_MODULES` entry in permissions.js so
  `055.test.js` passes (key `funds`). Must not break `commerce-section.test.mjs`
  (Operations is allowed).
- **`public/js/admin/views/funds.js`** (new):
  - Kanban: columns Новый / Сбор документов / Документы готовы / На лечении /
    Завершено; «Отказ» behind a filter. Card: patient name + phone, fund badge,
    «Документы N/M» (green when complete), age of case.
  - Filters: fund, period, search (name / phone / MRN).
  - «Новый случай»: search existing patient or create via `patientFormCard`
    (same duplicate handling as `crm.js` `patientRegistrationModal`); pick fund;
    note.
  - Case card: header (patient — link to patient card, fund, stage); checklist
    of required documents with «Загрузить» / «Открыть» / «Заменить»
    (`accept="application/pdf,image/*"`, `capture` allowed for phone camera,
    20 MB limit is the server's); «Взять из прошлого случая» for the passport
    when an earlier case of the patient has one; stage buttons with
    «Документы готовы» disabled and a hint listing what is missing; history list.
- **i18n:** every new string with ru/en/uz entries in `i18n-strings.js`.
- **Cache keys:** bump the `funds.js` import `?v=` in admin.js and
  `js/admin.js?v=` in admin.html; edit via the Edit tool only (line endings).

## Testing (node --test, TDD)

1. `shared/fund-docs.js`: each fund's required list exactly as the table above.
2. Create → case in `new`, event logged; bad fund rejected; role check
   (`fund_manager`, `admin` allowed; `callcenter`, `doctor` refused).
3. Attach: wrong `doc_key` for the fund refused; second attach to the same slot
   replaces (old row gets `replaced_at`, one current row).
4. Stage gate: `ready` refused with a missing-documents list until all slots are
   filled; allowed after; `rejected` always allowed.
5. Reuse: passport from an earlier case of the same patient copies; from another
   patient's case refused.
6. Board: `docs_have/docs_need` per case; filters by fund and search.
7. Navigation: `055.test.js` and `commerce-section.test.mjs` stay green;
   source-level test that `funds.js` helpers it calls are defined (pattern of
   `crm-helpers-defined.test.mjs`).

## Out of scope

- Billing, payers, invoices — explicitly not wanted.
- A «Фонды» section inside the patient card (possible later).
- Expiry tracking of documents, reminders, reports on fund cases.
- Fixing the unrelated `patient-photos` / `patient-docs` storage-bucket gap found
  during exploration (separate task).
