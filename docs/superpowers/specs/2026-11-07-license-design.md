# Program activation (licence) — design spec

**Date:** 2026-11-07
**Status:** Implemented.
**Tag in code:** `LICENSE_V1`

## Problem

The owner installs the program for client clinics and wants each client to run
it only for an agreed period: "put an activation code to the client each time",
set the limit "in days or a date", and keep the place where this is managed
"only possible for me with password".

## Reading taken

- The **vendor** (the owner) issues an **activation code** for a client; the
  code carries the end date. The client enters the code; the program works
  until that date inclusive. When it runs out, the program locks until a new
  code is entered.
- Issuing codes lives in **Settings → «Активация программы»**, but only on the
  vendor's own computer and only behind the **vendor password** — a separate
  password that no clinic administrator has.
- Entering a received code is open to the clinic's administrator (the code
  itself is the proof; nobody can forge one).

## How it works

### Keys

- `node server/license/keygen.js` creates an Ed25519 key pair once, on the
  vendor's computer: the **private key** goes to `~/.easymed-vendor/private.key`
  (outside the program folder, which is copied to clients), the **public key**
  to `server/license/public-key.json` (part of the program; every installation
  verifies codes with it).
- The computer that holds the private key is the **vendor machine**: there the
  program never locks and the issuing panel exists. On any other computer the
  vendor endpoints do not exist (404).
- Losing the private key means no more codes can be issued; replacing it
  (`--force`) invalidates nothing already entered but all future codes need the
  new public key file on every client.

### Installation code

Migration `110_license.sql` creates the single-row `license` table with a random
8-hex **installation code**, shown as `XXXX-XXXX`. A code is issued *for* an
installation code, so one code activates one clinic. (If a database file is
cloned for a new client, the row must be regenerated — it is the identity.)

### Activation code

Payload 9 bytes: version 1, installation id (4), valid-until day (2, days since
2000-01-01), issued-on day (2); plus a 64-byte Ed25519 signature; base32
(A–Z, 2–7 — no 0/O or 1/I confusion), groups of six: 117 characters, e.g.
`AGQ3FQ-6UEZWS-…`. Entry ignores case, spaces and dashes.

Server `activate` checks: signature, installation id, not already expired, and
that the code was not issued *earlier* than the one already entered (so an old
long code cannot be re-entered over a newer short one). Status is recomputed
from the stored code on every request, so editing `valid_until` in the database
does nothing.

### States

`vendor` (never locks) · `active` · `expiring` (≤ 7 days left) · `expired` ·
`none` (never activated) · `invalid` (stored code fails verification) ·
`unverified` (program has no public-key file). The last four **lock** the
program: `/api/users`, `/api/db`, `/api/rpc`, `/api/storage` answer
`403 { error: { code: 'license_expired' } }`. Login, `/api/license` and the
static files keep working so the lock screen can be shown and a code entered.
The lock is enabled only by `server/index.js` (`createApp(db, { license: true })`);
tests create the app without it.

### Screens

- **Lock screen** (`license-guard.js`): over everything, with the installation
  code and a copy button, the code field (administrators) or "ask an
  administrator", and «Выйти». It appears at start-up, on any `license_expired`
  response during work, and goes away when a code is accepted.
- **Banner**: from 7 days before the end, an orange line above the work area
  with the days left and «Ввести код» (administrators).
- **Settings → Активация программы** (`views/license.js`): status with the
  installation code; the activation-code field; on the vendor machine the
  **issuing panel**: set the vendor password (first time), open the panel with
  it (30 minutes per session, 5 wrong tries per 10 minutes per address), issue
  a code for a client installation code for N days or until a date with a note,
  copy it, see the journal of issued codes, change the password, close the
  panel. The journal is `~/.easymed-vendor/vendor.json`.

## What this does not protect against

Someone with file access to the clinic's computer can edit the program itself
or set the clock back. The scheme keeps an honest client honest; it is not DRM.

## Files

`server/db/migrations/110_license.sql`, `server/license/{license,vendor-files,keygen}.js`,
`server/routes/license.js`, `server/app.js` (mount + guard), `server/index.js`,
`public/js/shared/license-code.js`, `public/js/admin/license-guard.js`,
`public/js/admin/views/license.js`, wiring in `admin.js`, `permissions.js`,
`settings-hub.js`, 56 strings in `i18n-strings.js`.

Tests: `110.test.js`, `license-code.test.js`, `license/license.test.js`,
`routes/license.test.js`, `license-guard.test.mjs`, `license-view.test.mjs`
(real card and real server on an in-memory database with temporary keys).
