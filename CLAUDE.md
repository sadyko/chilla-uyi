# Easy-Med Local — Project Notes for Claude

## Overview
Standalone, fully LOCAL version of the Easy-Med clinic management system (HIS).
It started from a copy of the easymed.uz codebase but is a separate project:
no Supabase, no Vercel/nginx, no production servers, no deploy pipeline.
Everything must run and store data on the local machine.

**Chilla edition.** This repository (`sadyko/chilla-uyi`, public) is the Chilla
clinic's own EasyMed, adapted to Chilla Uyi. It is NOT kept in step with the main
EasyMed (`sadyko/easymed-local`): Chilla changes are made here, and anything
wanted from the main EasyMed is ported by hand, never merged. It updates itself
from this repo's GitHub Releases: `server/updater/`, `server/update-cli.js`,
`install/` (launcher, `recover.cmd`, the one-time setup kit),
`scripts/release.mjs`, `scripts/release-check.mjs`, `scripts/release-keygen.mjs`,
`scripts/build-bundle.mjs`, `scripts/make-setup.mjs`, `release.config.json`,
`.github/workflows/release.yml`; runbook `docs/RELEASING.md`. The updater adds
one outbound network use: it only reads from GitHub and sends version numbers
and error reasons to the owner's Telegram. It sends no clinic data. Since
2026-12-23 (the owner's decision) `server/services/fx/` also reads one public page,
Orient Finans Bank's exchange rates (`ofb.uz`), for the dollar rate used by dollar
payments and the cashier reports. It sends nothing about the clinic. It can be
switched off in Финансы → Курс доллара (admin and finance only) or with
`FX_FETCH=0`; tests may never reach the network (`scripts/test-safe-ports.mjs`
refuses any non-loopback fetch).
Never commit tokens, keys or patient data: the repo is public.

## Current status
- Phase 1 (foundation) DONE: Node/Express/SQLite server with session login,
  admin-only user management, security-hardened auth (cost-equalized bcrypt,
  per-IP login throttle, bounded lockout, last-admin guard). Landing/SaaS
  pages deleted. 45 automated tests.
- Phase 2 NEXT: convert the parked admin app (public/admin.html + public/js/)
  module by module from Supabase calls to /api calls.

## Structure
- `server/` — Node.js backend: `index.js` (entry), `app.js` (Express factory),
  `db/` (SQLite + auto-migrations), `routes/`, `services/`, `middleware/`
- `public/` — everything the browser loads; `/` = login, `/users` = user management
- `public/admin.html`, `public/js/admin/` — parked old app awaiting Phase 2 conversion
- `data/easymed.db` — the entire clinic dataset (gitignored runtime state)
- `docs/specs/`, `docs/plans/` — design spec and implementation plans

The design mock-up folders (`Call center/`, `Documents/`, `Reports/`, …) the views were
ported from were deleted once every module had landed. This public repo starts from a
single commit, so they are not in its history; the owner keeps the earlier history
offline.

## Conventions
- Vanilla HTML/CSS/JS, no framework, no build step.
- No network/backend dependencies — all data must live locally (exceptions:
  `server/updater/`, `server/services/fx/`; see Overview).
- The data folder comes from `getDataDir()` (`server/data-dir.js`), never from a
  path relative to the code: installed, the code runs from `versions\<v>\`.
- Run locally with: `npm start` → http://localhost:9000

## Setup
See `SETUP.md`.
