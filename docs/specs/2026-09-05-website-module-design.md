# Easy-Med Local — Public Website Module Design

Date: 2026-09-05
Status: APPROVED by user 2026-09-05. Decisions: host on the current server PC
(same process, separate public port); user has a domain and will provide it
later — until then the site runs on LAN/localhost and the hosting guide covers
attaching the domain; booking = staff-confirmed requests; languages uz (default)
+ ru + en; testimonials/FAQ in v1, news/blog phase 4, no careers page.
Builds on: `2026-08-01-local-backend-design.md`, `2026-08-01-phase2-compat-layer-design.md`
W1 implemented 2026-09-05 (branch website-w1).
W2 implemented 2026-09-05 (branch website-w1): `website` permission key,
Settings→Website admin (settings/content/testimonials/faq tabs, media
uploads), requests inbox + sidebar badge — all via section-gated RPCs;
website tables remain outside the /api/db registry by design. The
Settings-hub tile is deferred until the concurrent settings-hub.js
workstream lands — the Website area lives in the sidebar meanwhile.
W3 implemented 2026-09-05 (branch website-w1): first-party analytics
(beacon → sessions/pageviews with daily rollups, retention pruning,
request↔session link via migration 087), `website_report` RPC + admin
report view (own route; reports-hub tile deferred with the settings tile),
Telegram staff notification on new website requests. Report times are UTC.
W4 implemented 2026-09-05 (branch website-w1): news/blog, hardening batch,
launch security pass, hosting guide.
Deferred beyond v1 (recorded 2026-09-05): slug-change 301 redirect map
(nothing indexed pre-launch; add before first slug edit after go-live) and
the cookie-banner settings toggle (analytics cookies are first-party,
HttpOnly, PII-free; revisit with legal review).

## 0. Post-implementation ledger (small deferred items, recorded 2026-09-05)

Cosmetic/polish items deliberately left open, none load-bearing (verified at
the W4 launch-gate review): Settings-hub tile + Reports-hub tile for the
Website area (blocked until the concurrent settings-hub.js/reports-hub.js
workstream commits — Website lives in the sidebar meanwhile); admin photo
uploads orphan files when an editor is cancelled; duplicate id="contacts"
(home section vs footer — if fixed, repoint the mobile-bar Directions
fallback to /{lang}/contact); rate/beacon limiter IP maps use the house
soft-cap pattern; '(other)' rollup sentinel could collide with a literal
path of that name (paths must start with '/', so practically impossible);
CRUMBS say «Настройки» while the nav items sit in Analytics; save-button
icon lost after a failed save (house-wide pattern); uz apostrophe codepoint
outliers in site i18n; 5xx pages render 404-branded content; no-JS form
validation errors show raw JSON; ts spam-trap defeatable by a patient bot
(HMAC candidate); per-install pepper for ip_hash; notify double-reads
telegram settings; beacon boundary-test comments imprecise about the 60th
request; no canonical numbered registry of the three raw-insertion
exceptions in layout.js.

## 1. What this is

A public-facing medical website for the clinic (services, doctors, departments,
appointment/contact requests, news) plus its management inside the existing
EasyMed ERP: **Settings → Website** for content and requests, **Reports →
Website** for analytics. The ERP stays the single source of truth; the website
is an additive module that can be switched off without touching anything else.

## 2. Architecture assessment — what exists and constrains the design

Findings from a full codebase survey (server core, DB layer, admin frontend,
scheduling/CRM/notifications):

1. **Stack**: Node ESM + Express 5 + better-sqlite3 + bcryptjs — nothing else.
   Vanilla JS frontend, no build step. All of that is a project convention this
   module must keep.
2. **Security boundary**: the browser reaches data only through
   `POST /api/db` (deny-by-default allow-list in `server/db/schema-registry.js`)
   and `POST /api/rpc/:name` (88 handlers in `server/services/rpc/`), both
   behind session-cookie `requireAuth`. The only unauthenticated surfaces are
   `GET /api/health`, `/api/auth/login|logout`, and static files.
3. **Appointments**: there is no `appointments` table. An appointment is a
   `visits` row (one per patient per day, `ensure_visit` RPC) plus
   `visit_services.scheduled_at` per service line. Statuses:
   `scheduled|confirmed|arrived|cancelled|no_show`. Slot math is client-side
   only, no locking, no server slot API — and **all 22 current doctors are
   `scheduling_mode='live_queue'`** (walk-in), so hard slot booking does not
   reflect how the clinic actually runs.
4. **CRM is website-ready**: `crm_requests.source` already allows `'website'`;
   the pipeline (`in_process → recall/scheduled/approved → came/no_show/…`),
   per-service dated lines (`crm_request_services`), phone-matching to
   patients, the registrar's prefill-from-CRM flow, and the call-center report
   (segments by source) all exist and are in daily use.
5. **Settings idiom**: one singleton-row table per domain (`doc_settings`,
   `telegram_settings`, …), JSON blobs where shape evolves
   (`doc_branding.settings`, `role_permissions.permissions`). Admin-only RPCs
   for anything sensitive; `telegram_settings` is deliberately *not* in the
   registry so `/api/db` can never reach the bot token — the same trick
   applies to anything website-private.
6. **Admin UI idiom**: view module = `renderX(container, ctx)`; three touch
   points in `admin.js` (import, `case`, `CRUMBS`); Settings hub `GROUPS` entry;
   Reports = one `REPORT_DEFS` entry + an RPC; permission keys in
   `NAV_MODULES` (`permissions.js`) + `role_permissions` JSON; i18n via
   Russian-source `tr()` strings in `i18n-strings.js` (en/ru/uz); hand-rolled
   chart atoms (`ownerBars`, `ownerLine`, KPI tiles) — no chart library.
7. **Notifications**: Telegram bot (in-process long-poller, encrypted token)
   is the only outbound channel. No SMS, no email, no internal notification
   table. Nav badges (`navCounts`, 20 s poll) are the "needs attention" surface.
8. **Media**: `/api/storage/:bucket/*` with a two-bucket allow-list, raw-body
   uploads to `data/storage/`, authenticated GET only. No public object URLs.
9. **Deployment reality**: the ERP binds `0.0.0.0:8000` on a clinic LAN and is
   explicitly designed to work with **no internet**. A public website by
   definition needs internet exposure — the design must isolate that exposure
   so the ERP itself is never internet-reachable.
10. **Dead SaaS remnants worth mining**: `views/public-site.js` (publication
    status/completeness UX), `views/requests-inbox.js` (inbox UX; its schema
    assumptions — `visits.status='requested'`, `room_id`, `cancel_reason` — do
    not exist locally), `views/doctor-profile.js` (trilingual bio/education/
    photo editor calling a dead gateway), `user_specialties` (slugged
    specialties table, 0 rows). These inform UX and future reuse but are not
    load-bearing for v1.
11. **Data provenance warning**: 786 services / 22 doctors / 13 departments
    exist but were entered for internal operations, with Russian-only names,
    no photos, no descriptions. Nothing can be auto-published; every public
    entity needs explicit opt-in plus public-facing content.

## 3. Goals / non-goals

**Goals (v1):**
- Premium, fast, mobile-first public site: Home, Doctors (+profile), Services
  (+detail), Departments (+detail), About, Contact, Appointment, FAQ,
  Testimonials (section), News (phase 4), Privacy/Terms, 404.
- Appointment and contact **requests** flowing into the ERP (CRM + dedicated
  inbox), with statuses, assignment, and filters.
- Settings → Website admin area, native to the ERP design language, gated by a
  new `website` permission key.
- Reports → Website analytics dashboard from first-party, privacy-clean data.
- Multilingual (uz / ru / en) with per-language content fields.
- Strong technical SEO (SSR, schema.org, sitemap, hreflang).
- Zero risk to the existing ERP: additive migrations only, separate listener,
  feature can be disabled entirely.

**Non-goals (v1):**
- Patient accounts / login on the website (the Telegram bot already covers
  document access; revisit later).
- Hard real-time slot booking with locking (see §6 — requests, not bookings).
- Online payment, e-commerce, careers pages.
- External analytics platforms as a data source for ERP reports (a GA snippet
  can be *injected* via settings, but ERP reporting uses first-party data).

## 4. Topology — how a public site coexists with a LAN ERP

**Decision: same Node process, second HTTP listener.**

`server/site/app.js` exports `createSiteApp(db)` — a separate Express app with
*only* public routes — and `server/index.js` starts it on `SITE_PORT`
(default **8001**) when the website is enabled. Same process, same SQLite
connection (better-sqlite3 is synchronous; one shared handle is the existing
model).

```
Internet ──(reverse proxy / tunnel / port-forward — SITE port only)──▶ :8001 site app
Clinic LAN ────────────────────────────────────────────────────────▶ :8000 ERP app
                     └────────── one Node process, one easymed.db ──────────┘
```

- The ERP app (`:8000`) is **never** exposed to the internet. Only `:8001` is
  forwarded/tunnelled. The site app contains no session auth, no `/api/db`,
  no `/api/rpc`, no admin HTML — there is nothing to attack but the public
  surface itself.
- Exposure method is an ops choice documented in a setup guide
  (`docs/website-hosting.md`, phase 4): Cloudflare Tunnel (outbound-only, no
  port forwarding — same trust model as the existing Telegram long-poller),
  a cheap VPS running nginx + a tunnel/VPN to the clinic, or plain router
  port-forward + Let's Encrypt. TLS terminates at the proxy; the site app
  sets HSTS/secure headers when `X-Forwarded-Proto: https`.
- If the clinic has no internet, `website.enabled=false` (or unset `SITE_PORT`)
  and nothing starts — the ERP is byte-for-byte unaffected.
- **Hard precondition for going live behind any proxy/tunnel (W4 hosting
  guide MUST cover this):** the site app must set `app.set('trust proxy', …)`
  (env-gated) before exposure — otherwise every visitor shares the proxy's
  IP, the 5/min request rate limit throttles the whole internet as one
  client, and `ip_hash` loses abuse-control meaning.
- **W3 implementation note:** the site app has NO app-level `/api` body
  parser (removed deliberately so floods hit the rate limiter before
  parsing); the future `POST /api/beacon` route must attach its own
  `express.json()` after its rate limiter, like `/api/requests` does.

**Alternatives considered:**
- *Public routes on the same :8000 listener* — rejected: exposing :8000 exposes
  the admin login, all static admin JS, and every future mistake; whitelisting
  paths in a proxy is fragile.
- *Separate VPS website with a sync bridge* — rejected for v1: two deployments,
  data sync, and conflict handling for a single-clinic system; the tunnel
  approach gives the same safety with one codebase. Can be revisited if the
  clinic ever needs the site to survive the server PC being off.

## 5. Data model — publication overlay, ERP as source of truth

Nothing is ever published implicitly. New tables (migration `083_website.sql`,
additive only; JSON-blob idiom follows `doc_branding`/`role_permissions`):

```sql
website_settings   (id=1 singleton, settings TEXT '{}', updated_at)
  -- settings JSON: { enabled, default_lang, langs:['uz','ru','en'],
  --   hero:{lang:{title,subtitle,cta}}, stats:[{icon,value,label:{lang}}],
  --   why_us:[...], contact:{phone,address:{lang},map_embed,hours_note},
  --   social:{instagram,telegram,facebook,youtube}, seo:{lang:{title,desc}},
  --   analytics:{retention_days, inject_snippet}, notify:{telegram_chat_id} }

website_doctors    (id, user_id UNIQUE → users, published 0, slug UNIQUE,
                    sort_order, photo_path, experience_years, langs_spoken,
                    content TEXT '{}', updated_at)
  -- content JSON per lang: { name, specialty, bio, education, focus }

website_services   (id, service_id UNIQUE → services, published 0, slug UNIQUE,
                    sort_order, featured 0, image_path, content TEXT '{}',
                    updated_at)
  -- content per lang: { name, short_desc, body, preparation }
  -- price/duration/department read live from `services` at render time

website_departments(id, department_id UNIQUE → departments, published 0,
                    slug UNIQUE, sort_order, image_path, content TEXT '{}',
                    updated_at)

website_testimonials(id, published 0, sort_order, author_name, rating,
                    content TEXT '{}', created_at)
website_faq        (id, published 0, sort_order, content TEXT '{}', updated_at)
website_posts      (id, published 0, slug UNIQUE, cover_path,
                    content TEXT '{}', published_at, created_at, updated_at)   -- phase 4

website_requests   (id, type CHECK('appointment','contact','callback'),
                    status CHECK('new','in_progress','done','spam') DEFAULT 'new',
                    full_name NOT NULL, phone NOT NULL DEFAULT '', email '',
                    message '', service_id → services, doctor_id → users,
                    department_id → departments, preferred_date, preferred_time,
                    locale, page, crm_request_id → crm_requests,
                    assigned_to → users, staff_notes '', ip_hash, user_agent,
                    created_at, updated_at)

website_sessions   (id TEXT PK, day, first_seen, last_seen, pageviews 0,
                    entry_path, referrer_host, utm_source, utm_medium,
                    utm_campaign, device, lang, is_returning 0)
website_pageviews  (id, session_id → website_sessions, path, page_type,
                    entity_id, created_at)   -- pruned to retention_days
website_stats_daily(day, metric, key, value, PRIMARY KEY(day, metric, key))
```

**Registry policy**: content tables (`website_doctors/services/departments/
testimonials/faq/posts`) go into `schema-registry.js` with read = ALL_STAFF and
writes gated to roles with website access, so the admin views can use the
normal `/api/db` path. `website_settings`, `website_requests`, and the
analytics tables are **deliberately NOT registered** — they are reachable only
via the new admin RPCs (mirrors the `telegram_settings` precedent; requests
hold PII, settings holds notification config, analytics writes must be
server-only).

**Public read models**: the site app never uses `/api/db`. It uses its own
prepared statements that join overlay + source tables and select an explicit
public column whitelist (e.g. from `users`: nothing but `id` for the join —
name/specialty come from `website_doctors.content`; from `services`: `price`,
`duration_minutes`, `department_id` only). Published-only, with a small TTL
cache (30 s) since content changes rarely.

## 6. Appointment flow — requests, not hard bookings

**Decision: the website takes appointment *requests* that staff confirm**, not
self-service slot booking. Rationale: the ERP has no server-side slot engine or
locking; every current doctor is `live_queue`; and staff confirmation matches
how the clinic (and the existing CRM pipeline) actually operates. The UX still
feels premium: service → optional doctor → preferred date + part of day
(morning/afternoon/evening, from `branches.working_hours` and the doctor's
`working_hours` day-off data) → contact details → instant confirmation screen
+ "we'll confirm by phone".

On submit, one server-side transaction:
1. Insert `website_requests` (the immutable inbox record).
2. For `type='appointment'`: insert `crm_requests`
   (`source='website'`, `status='in_process'`, full_name, phone,
   `note` = message + page, `service_id`, `scheduled_date`=preferred_date) and
   a `crm_request_services` line (`status='pending'`, doctor_id if chosen);
   link back via `crm_request_id`.
3. Fire notifications (§9).

From there the **existing** machinery takes over untouched: call-center works
the lead in the CRM kanban, phone-matching links it to a patient card,
registrar prefill picks it up on the day, `ensure_visit` flips it to `came`,
and the call-center report already segments `source='website'`. The website
inbox shows the linked CRM status read-only; its own `status`
(`new → in_progress → done | spam`) is just inbox triage. `contact` and
`callback` requests live only in the inbox (no CRM row) unless staff convert
them with one click ("Create CRM lead").

Full pipeline statuses visible to admins therefore already cover the brief's
New/Pending/Confirmed/Rescheduled/Completed/Cancelled via the CRM pipeline
(`in_process`/`recall`/`scheduled`/`approved`/`came`/`no_show`/`stopped`).

## 7. Public site — pages, rendering, design, SEO, i18n

**Rendering: server-side HTML from JS template literals** (`server/site/`),
no framework, no build step — the project convention, and the best answer for
SEO + Core Web Vitals anyway. Small vanilla JS for menu/slider/form UX.

```
server/site/
  app.js          — createSiteApp(db): routes, security headers, rate limits
  render/         — layout.js, home.js, doctors.js, doctor.js, services.js,
                    service.js, departments.js, department.js, about.js,
                    contact.js, appointment.js, faq.js, news.js, post.js,
                    legal.js, notfound.js
  content.js      — cached public read models (published entities, settings)
  requests.js     — POST validation + the §6 transaction
  analytics.js    — beacon endpoint, session/rollup logic
  i18n.js         — UI-string dictionaries uz/ru/en
  seo.js          — meta/OG/schema.org builders, sitemap.xml, robots.txt
public/site/      — site.css (design system), site.js (small), fonts/, img/
```

**Routes** (site app, root-mounted): `/:lang(uz|ru|en)/...` for all pages;
`/` 302s to the default language with `hreflang` alternates on every page.
`POST /api/requests`, `POST /api/beacon`, `GET /sitemap.xml`, `GET /robots.txt`,
`GET /media/*` (public website images from a new `website` storage bucket —
extension-whitelisted, immutable cache headers), `GET /assets/*`.

**Mobile is the primary target** (user decision 2026-09-05: ~90% of visitors
will be on phones). The CSS is written mobile-first — base styles are the
phone layout, desktop is added via `min-width` queries; every page must be
fully usable one-handed on a 360 px screen with no horizontal scroll; tap
targets ≥ 44 px; the sticky bottom action bar (Call / Book / Directions) is
the primary conversion surface; the appointment form is a single vertical
column with native controls (`type=date`, `type=tel`); images ship with
explicit dimensions and lazy loading to protect Core Web Vitals on mobile
connections.

**Design system** (`public/site/site.css`): its own token set derived from the
clinic brand — teal `#167873` primary ramp (matches `doc_settings.accent_color`
default and the ERP's `--primary-600`), warm neutral inks, generous whitespace,
`clamp()`-based fluid type, card/button/badge/form components, soft shadows,
subtle gradients on hero/CTA only, `prefers-reduced-motion` respected. Fonts
vendored locally (woff2) — no CDN, keeps CSP at `default-src 'self'` and the
offline test green. Photography comes from admin uploads; layouts are designed
to look premium even with few photos (initials-avatars for doctors, iconography
for services).

**Sections** per the brief: hero (headline/CTA from settings), trust stats,
featured services, featured doctors, departments, why-us, testimonials, FAQ,
contact/map (admin-pasted embed or static map image + address), sticky mobile
action bar (Call / Book / Directions).

**SEO**: unique meta + OG per page from content; JSON-LD `MedicalOrganization`
(home), `Physician` (doctor pages), `MedicalProcedure`/`Service` (service
pages), `FAQPage`; canonical URLs; `sitemap.xml` generated from published
slugs; `robots.txt`; 301s on slug changes (old slug kept in a tiny redirect
map inside settings JSON).

**i18n**: uz / ru / en. UI strings in `server/site/i18n.js`; entity content
from the per-language `content` JSON with fallback chain
(requested lang → default lang → any). Admin marks which languages are live.

## 8. ERP admin — Settings → Website, requests inbox, permissions

**Permission**: new grantable key `website` appended to `NAV_MODULES`
("Администрирование" group) with the standard viewer/editor/admin levels;
server-side every admin RPC checks `canViewSection/canEditSection(db, user,
'website')` (admins bypass as usual). `isRouteAllowed`/`isModuleAllowed` get
the same one-line additions as other special settings pages.

**Settings hub**: new group "Веб-сайт" (icon `Globe`) with items →
`nav('website-settings')`, `nav('website-requests')`. One new route each
(import + `case` + `CRUMBS` in `admin.js`).

**`views/website-settings.js`** — tabbed editor (house `.card`/`PageHead`
style): General (enable, languages, contact, social, notify), Homepage (hero,
stats, why-us, featured picks), Doctors / Services / Departments (list with
publish toggle, drag sort, per-language content editor, photo upload to the
`website` bucket, slug, live "what's missing" completeness hints — UX borrowed
from the dead `public-site.js`), Testimonials, FAQ, SEO, News (phase 4).
Content tables are edited via `/api/db`; settings via `website_settings_get/
save` RPCs. A "Открыть сайт" preview link opens `http://<host>:8001/<lang>/`.

**`views/website-requests.js`** — the inbox: filter bar (date range, type,
status, service, doctor, assigned), table with badge-styled statuses, detail
drawer showing full request + linked CRM status, actions: assign to staff,
set status, add note, "Create CRM lead" for contact/callback types. New-request
count feeds the sidebar badge via `loadNavCounts`.

**Reports → Website**: one `REPORT_DEFS` entry
`{ kind:'website', mode:'charts', rpc:'website_report', noBranch:true }` +
`server/services/rpc/website-report.js`. Dashboard (existing chart atoms):
KPI tiles (visitors, sessions, pageviews, requests, appointment requests,
conversion %), `ownerLine` visitors-over-time, `ownerBars` for top pages /
top services / top doctors / traffic sources / request types / request status
/ CRM outcomes of website leads (joined via `crm_request_id`), peak
hours/weekdays. Standard period presets + Excel export like every other report.

**New RPCs** (`server/services/rpc/website.js`, registered in `index.js`):
`website_settings_get`, `website_settings_save`, `website_requests_list`,
`website_request_update`, `website_request_to_crm`, `website_report`,
`website_counts` (badge). House pattern: local `RpcError`, role/section guard
first, transactions for writes.

## 9. Notifications

- **In-ERP**: sidebar badge on Website requests (existing `navCounts` poll).
- **Telegram (optional)**: if the bot is enabled and
  `settings.notify.telegram_chat_id` is set, new requests send a short message
  to that staff chat via the existing `services/telegram/api.js` helper. No new
  channel infrastructure. Configured in Settings → Website → General.
- Patient-facing confirmation happens on-screen (and by staff phone call);
  SMS/email are out of scope (no infrastructure exists).

## 10. Analytics — first-party, privacy-clean

Definitions (no external services, no PII):
- **Pageview**: one beacon per rendered page (`navigator.sendBeacon` on load;
  bots filtered by UA + honeypot path exclusions).
- **Session**: `wsid` first-party cookie (random 96-bit / 24 hex chars, 30-minute sliding,
  `SameSite=Lax`, no PII); server groups pageviews by it.
- **Visitor / returning**: `wvid` long-lived random cookie sets
  `is_returning`; unique visitors = distinct sessions' first-seen per period.
- **Traffic source**: `Referer` host + `utm_*` params, stored per session.
- **Conversion**: request submissions carry the session id → visitor→request
  and request→came (via CRM join) rates.
- IP addresses are never stored raw — only a daily-salted hash on
  `website_requests` for abuse control.
- Raw pageviews pruned after `retention_days` (default 90); `website_stats_daily`
  rollups (computed on write or by the hourly timer) keep history forever.
- A GA/Metrica snippet can be injected via settings for marketing use, but ERP
  reports read only first-party tables; the cookie banner is a settings toggle.

## 11. Security model

- Site app exposes **no** auth, no admin routes, no registry queries; ERP port
  never internet-exposed (§4).
- All public writes (`/api/requests`, `/api/beacon`): per-IP token-bucket rate
  limits (requests 5/min, beacon 60/min), 32 KB body cap, strict field
  validation + length caps, phone normalized via the existing `phoneKey`
  logic, honeypot field + minimum-fill-time trap; failures return the generic
  error shape, details go to server logs only.
- Security headers on every site response: strict CSP (`default-src 'self'`),
  `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`,
  `nosniff`, HSTS when behind HTTPS proxy.
- Public read models whitelist columns explicitly; unpublished rows are
  invisible; tests assert no staff/patient/financial field can ever appear in
  a site response.
- Media uploads: admin-only (existing `/api/storage` auth), new `website`
  bucket, extension whitelist on the public `GET /media/*`, path-traversal
  guards reused from `storage.js`.
- `website_requests` PII lives only in the ERP; analytics tables contain none.
- Audit: request status changes append to `staff_notes` with actor + time
  (house style: history kept, deletion admin-only).

## 12. Error handling

- Public forms: friendly generic messages per locale; server logs the detail.
  If the DB write fails, the user sees "Something went wrong — please call
  us" with the clinic phone (always available from settings).
- Site app has its own terminal error handler (generic 500 page, no stack).
- Admin views reuse toast + `.error-state` conventions.

## 13. Do-not-break guarantees

- Migrations are additive only (`083_website.sql`, …); no existing table,
  trigger, or registry entry is modified except: append-only additions to
  `schema-registry.js`, one new bucket in `storage.js` BUCKETS, appended
  nav/permission/i18n entries, new RPC names.
- The website module is inert unless enabled: no listener, no timers, no
  behavior change for existing users.
- Existing tests must stay green; every phase adds its own node:test coverage.

## 14. Phases

- **W1 — Foundation + public site core**: migration 083, site app skeleton +
  security envelope, design system, content read models, pages (home, doctors,
  doctor, services, service, departments, department, about, contact,
  appointment, faq, privacy/terms, 404), request submission + CRM bridge,
  basic SEO (meta/OG/sitemap/robots), i18n scaffolding. Seed nothing —
  unpublished site renders a tasteful "coming soon" until content exists.
- **W2 — ERP admin**: `website` permission key, Settings → Website group +
  settings view (all tabs except News), requests inbox + badge, media uploads,
  registry entries for content tables, i18n strings for all new admin UI.
- **W3 — Analytics + reporting + notifications**: beacon + sessions + rollups,
  `website_report` RPC + Reports → Website dashboard, Telegram notify.
- **W4 — Polish + launch**: news/blog, JSON-LD structured data pass,
  performance pass (image sizing, cache headers), hosting/exposure guide
  (`docs/website-hosting.md`), full security test pass, mobile QA.

Each phase ends with tests green and a working increment; W1 alone already
yields a usable site on the LAN for content preview.

## 15. Testing strategy

- **Security (most important)**: node:test suites asserting the site app
  serves no admin surface; unpublished/unregistered data never appears in any
  public response (column-level assertions); rate limits fire; oversized/
  malformed bodies rejected; path traversal on `/media` blocked.
- **Request flow**: submit → `website_requests` + `crm_requests` +
  `crm_request_services` in one transaction; CRM pipeline continues to work
  (reuse patterns from `crm-schedule.test.js`); inbox RPCs enforce the
  `website` section.
- **Analytics**: session attribution, rollup math, pruning, no-PII assertion.
- **Rendering**: each page renders for each language with empty, partial, and
  full content; sitemap/robots correctness; 404s.
- **Regression**: full existing suite stays green after every phase.

## 16. Open questions for the user

1. **Exposure/hosting**: is the recommended model (same process, separate
   public port, internet exposure via Cloudflare Tunnel or a small
   reverse-proxy VPS) acceptable? Does the clinic have a domain for the site?
2. **Booking semantics**: confirm "appointment request confirmed by staff"
   rather than self-service slot booking (§6).
3. **Languages**: uz + ru + en with which default? (Recommend uz default.)
4. **v1 scope**: testimonials + FAQ in W1/W2 as designed; news/blog deferred
   to W4 — OK? Careers page omitted entirely — OK?
