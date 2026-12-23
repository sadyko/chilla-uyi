# Admission documents on the bed card — design spec

**Date:** 2026-11-06
**Status:** Implemented. The mother's checklist holds items 1–11 only (see "Open").
**Tag in code:** `ADMISSION_FORMS_V1`

## Problem

After a patient is admitted, the nurse fills a paper form:

- for a baby — «Chaqaloq holati toʻgʻrisida maʼlumotnoma» (baby status record);
- for a mother — «Tugʻruqdan keyingi holatni baholash uchun chek-list»
  (postpartum assessment checklist).

The clinic wants to enter the same information on the bed card and print the
document in the paper form's layout.

## Decisions (user)

- **Where:** a card in the left column of the bed card, under Accommodation.
- **Layout:** a compact card plus a form window (not all fields inline).
- **Colour:** red while the document is not filled, green once it is — the same
  rule as the «Мать» block (`MOTHER_TONE_V1`). Amber when the document could not
  be loaded, because then it is not known whether it exists.
- **Who gets which document:** a patient under one year (`isBaby`, the rule the
  «Мать» block uses) gets the baby record; everyone else gets the mother's
  checklist. A document that already exists stays on the card even if the child
  turns one during the stay.
- **How often:** one document of each kind per admission, editable afterwards.
- **Printing:** yes, in the paper form's layout.
- **Mother's checklist:** built now with items 1–11, the part visible in the
  photo; the rest is added when the clinic sends the remaining page.

## What the user sees

**Card.** Not filled: the document title, «Не заполнено», button «Заполнить».
Filled: `№ N · date`, the key values, buttons «Изменить» and «Печать».

**Form window.** Sections and order follow the paper. What the system already
knows is shown read-only and is not typed: name, date of birth, sex, mother's
name (from the «Мать» link), admission date and time; for the mother — name,
age, ward and bed. Typed: the document date (defaults to today) and the form's
own fields. Choices are buttons; a single choice is cleared by pressing it
again; «есть» opens a note field.

Closing a window that has typed data asks for confirmation. Escape closes this
window only, not the bed card under it.

**Number.** Assigned on first save, sequential within the document kind, never
changed by later edits.

**Print.** Always in Uzbek, the language of the paper form, whatever the
interface language. Logo from the clinic's document settings, or the clinic
name when there is no logo. Unfilled fields print as blank lines so the sheet
can be completed by hand.

## Fields

**Baby status record** — discharge date and time (optional; pre-filled once the
discharge is recorded); weight g, length cm, head and chest circumference cm,
temperature °C, bilirubin µmol/L; time of last feeding, type of feeding (breast
milk / formula / mixed); time of last urination, time of last stool.

**Postpartum checklist** — blood pressure, temperature, pulse, skin colour,
mood; 1 complaints (no / yes + note); 2 type of delivery; 3 pregnancy number;
4 child number; 5 complications (no / yes + note); 6 medications; 7 allergy
(no / yes + which); 8 uterus (contracting / not contracting / painful on
palpation — several may apply); 9 fundal height; 10 consistency; 11 lochia
(no / yes + note).

## Architecture

Each form is described once, in `public/js/shared/admission-forms.js`:
sections, fields, options, limits, labels. Three consumers use that description:

- the form window draws its fields from it;
- the server validates the request with it;
- the print builder lays out the sheet from it.

Changing a form to follow the paper means editing its description. No screen,
server or database change is needed.

**Considered and rejected:** a typed table and a screen per form. Every change
to the paper would then need a migration on a live database and edits in three
places.

### Data — migration `107_admission_forms.sql`

`admission_forms (id, admission_id, kind, doc_no, doc_date, data, created_by,
updated_by, created_at, updated_at)`, `UNIQUE (admission_id, kind)`,
`UNIQUE (kind, doc_no)`. `data` is JSON holding only known, non-empty fields.
`kind` has no `CHECK`: the list of kinds is the shared description, checked by
the server.

### Server — `server/services/rpc/admission-forms.js`

Roles as for the health block: admin, registrar, doctor, nurse.

- `admission_forms { admission_id }` → `{ forms, context }`. `context` is what
  the form takes from the system: patient name, date of birth, gender, mother's
  name, admission and discharge time, ward, bed.
- `save_admission_form { admission_id, kind, doc_date, data }` → the saved row.
  Values are re-validated with the shared description; unknown keys are
  dropped; an empty document is refused. The first save inserts and assigns the
  next number; later saves replace the fields and keep the number.

The server does not check the patient's age (same decision as `BABY_VITALS_V1`).

### Client

- `public/js/shared/admission-forms.js` — descriptions, `cleanFormData`,
  display helpers. No DOM, no network.
- `public/js/shared/admission-form-print.js` — `buildFormPrintHtml`, returns the
  printable page as a string. No DOM, no network.
- `public/js/admin/views/admission-forms.js` — `admissionFormCard(admissionId)`,
  the card and the form window.
- `ward-beds.js` — creates the card once per bed card and appends it after the
  Accommodation card.
- `i18n.js` — `trTo(str, lang)`, translation to a given language (for print).
- `i18n-strings.js` — 78 new entries; Uzbek wording taken from the paper forms.

## Testing

- `107.test.js` — table, one document per admission and kind, number unique per
  kind, foreign key.
- `shared/admission-forms.test.js` — fields match the paper; every value rule.
- `shared/admission-form-print.test.js` — Uzbek wording, checkboxes, blanks,
  escaping, logo.
- `rpc/admission-forms.test.js` — context, numbering, replace on re-save,
  validation, refusals, roles.
- `admission-forms-strings.test.mjs` — every string of both forms has ru / en /
  uz; strings are collected from the descriptions, so a new field demands its
  translation.
- `admission-forms-live.test.mjs` — the real card in a minimal DOM against the
  real server on an in-memory database, including mounting in the bed card.

## Open

- **Mother's checklist, items after 11.** The photo of the form is cut off after
  «Loxiya — mavjudligi». The remaining items are added as new lines in the
  description once the clinic provides the rest of the page.
- **Uzbek wording** of labels not printed on the paper (interface messages) and
  the plausibility limits need a native speaker's and a clinician's review.

## Out of scope

- A list of several checklists per stay.
- Feeding the measurements into the vitals cards or the baby observation sheet.
- Deleting a saved document.
