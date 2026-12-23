# Website Module W4 — News, Hardening, Launch Readiness: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish the website module: news/blog end-to-end, all carried
hardening debts paid, the launch security/performance pass, and the hosting
guide that takes the site from LAN to the internet when the user provides
the domain.

**Architecture:** No new subsystems. News rides the existing overlay/content
machinery (`website_posts` table exists since 083; the content RPCs gain a
`posts` kind; the site gains `/news` pages). Hardening items come from the
three phase ledgers. The hosting guide is documentation + one env-gated
`trust proxy` wiring the spec already mandates.

**Tech Stack:** unchanged. No new dependencies. No new migrations expected
(website_posts exists).

**Spec:** `docs/specs/2026-09-05-website-module-design.md` (news §7/§8;
GA snippet §10; hosting §4 preconditions; performance §11 of the brief).

## Global Constraints

- Branch `website-w1`; live folder; `openDb(':memory:')` tests only; never
  `data/easymed.db`; never `npm start`; full `npm test` (~300s) before each
  commit; explicit-path staging ONLY.
- Foreign files (never stage/touch): schema-registry.js, settings-hub.js,
  reports-hub.js, services.js (admin view), telegram-chat/report views,
  telegram/broadcast.js, telegram/daily-starts.test.js, visit-wizard.js,
  doc-render.js, doc-act.test.js, billing.js (rpc), untracked migrations
  083_coverage_lines_queued/084/085/086 + their tests. Re-check
  `git status --short` before every commit — the foreign set GROWS over time.
- Russian comments (WEBSITE_V1 / WEBSITE_ADMIN_V1); i18n en+uz appended
  blocks; esc() every DB interpolation on the site; no BOM.

---

### Task 1: News/blog end-to-end

**Files:**
- Modify: `server/services/rpc/website-content.js` (posts kind),
  `server/site/content.js` (publishedPosts/postBySlug read models),
  `server/site/render/` new `news.js` (list + post renderers),
  `server/site/app.js` (routes in langRouter: `/news`, `/news/:slug`),
  `server/site/seo.js` (sitemap includes published post slugs; Article
  JSON-LD builder), `public/js/admin/views/website-settings.js` («Новости»
  tab — pickerless kind with cover upload + slug; extra scalar
  `published_at` set to now-UTC on first publish), `i18n-strings.js`
- Tests: extend website-content.test.js, website-admin-flow.test.js, new
  server/site/render/news.test.js

**Interfaces:**
- KIND_CONFIG `posts`: fkCol null (pickerless), scalars: cover_path,
  sort_order?? — posts order by published_at DESC, not sort_order: list
  RPC for posts orders `published_at DESC, id DESC`; content fields per
  lang: title, excerpt, body. `website_content_publish` for posts also sets
  `published_at = strftime(...)` when publishing AND published_at IS NULL.
- Site: `publishedPosts(db)` → id, slug, cover_path, published_at, content
  (published only, order published_at DESC, limit 20); `postBySlug(db, slug)`.
  Renderers: news list (cards with cover via mediaUrl or plain, title,
  excerpt, date formatted per lang), post page (title h1, date, cover with
  width/height + loading="lazy", body paragraphs, Article JSON-LD
  {headline, datePublished, image?}); nav: add `nav.news` i18n key + header/
  footer link ONLY when at least one published post exists (layout reads
  publishedPosts count via a cheap cached call — pass a flag from
  getSettings-adjacent helper; simplest: layout's nav builder calls
  publishedPosts(db).length > 0 — it's cached; acceptable).
- Sitemap: post slugs × enabled langs.
- Tests: publish via RPC → list + post page render (ru), unpublished slug
  404, sitemap contains post loc (with base_url), Article JSON-LD present,
  nav link absent when no posts / present when one exists, admin flow pin.

- [ ] TDD RED→GREEN per file; full suite; commit
  `feat(website): news pages + admin tab`.

---

### Task 2: Carried hardening + small features batch

**Files:** `server/services/rpc/website-content.js`, `website.js`,
`server/site/app.js`, `public/js/admin/views/website-settings.js`,
`website-requests.js`, `website-report.js`, new
`public/js/admin/website-labels.js`, `server/site/render/layout.js`, tests.

One batch (same-shape small items, one dispatch):
1. String() coercion on scalar passthrough fields in website-content.js
   (photo_path/image_path/langs_spoken/cover_path/author_name): non-string
   primitive → String(v); object/array → RpcError 400. Test each.
2. Request-vs-settings-specific 403 wording in website.js requireEdit call
   sites (requests RPCs get «…менять заявки нельзя»).
3. Pickerless content tabs skip the website_pick_lists RPC call
   (cfg.pickList guard in website-settings.js).
4. Shared `public/js/admin/website-labels.js` exporting TYPE_RU/STATUS_RU/
   CRM_STATUS_RU; website-requests.js + website-report.js import it
   (report keeps its longer appointment label as a local override).
5. W2-T2 test debt: status + from/to filter tests, invalid assigned_to test
   (website.test.js).
6. `trust proxy` env wiring: in createSiteApp, when
   `process.env.SITE_TRUST_PROXY` is set ('1'/'true' → `app.set('trust
   proxy', 1)`; else pass the raw value, e.g. an IP/subnet). Russian comment
   citing the spec precondition. Test: with SITE_TRUST_PROXY=1 (set via a
   createSiteApp opts override instead of env for testability — add
   opts.trustProxy), X-Forwarded-For drives req.ip → two "clients" behind
   one socket get separate rate-limit buckets (assert via /api/requests 429
   behavior or the limiter directly).
7. GA/Metrica snippet injection: layout.js page() appends
   `settings.analytics.inject_snippet` RAW before `</body>` when it is a
   non-empty string (admin-trusted, documented as raw-insertion exception
   #3 alongside map_embed); admin General/SEO tab gains the textarea
   («Код аналитики (HTML)», muted warning). Test: snippet appears verbatim;
   absent when unset.

- [ ] Batch-implement with tests where behavior changes; full suite; commit
  `feat(website): W4 hardening batch (coercion, labels, trust proxy, snippet)`.

---

### Task 3: Launch security + performance pass

**Files:** `server/site/security.test.js` (extend), possibly
`server/site/app.js`/renderers for findings, report file.

- Extend the boundary suite to the FULL current surface: beacon (204
  contract, no PII echo, cookie flags incl. HttpOnly), /media traversal
  (re-assert), news pages in the forbidden-strings sweep (all langs), GA
  snippet NOT rendered when unset, cookie flags on beacon responses,
  Cache-Control audit (assets: no-cache for css/js + long for fonts/img;
  media 86400; HTML no explicit cache header = fine, assert no 'private'
  leakage), viewport + CSP on every page incl. news.
- Performance audit (test-encoded where possible): every `<img` emitted by
  renderers carries width/height or is CSS-sized (assert loading="lazy" on
  below-fold imgs — news covers, doctor cards); sitemap/robots reachable;
  beacon js deferred.
- Any failure = real defect: fix in this task (small) or escalate.

- [ ] Suite must pass; full suite; commit
  `feat(website): launch security + performance pass`.

---

### Task 4: Hosting guide + operator docs

**Files:** Create `docs/website-hosting.md`; modify `SETUP.md` (short
website section), spec status line. NO code.

- `docs/website-hosting.md` (Russian, operator-grade like
  client-server-setup.md): topology recap; three exposure options with
  exact steps — (A) Cloudflare Tunnel (recommended: no port forwarding;
  `cloudflared` service install, tunnel → http://localhost:8001, DNS CNAME
  when the user provides the domain), (B) VPS + nginx reverse proxy
  (server block with proxy_pass, Let's Encrypt certbot, `proxy_set_header
  X-Forwarded-Proto https; X-Forwarded-For`), (C) router port-forward (least
  recommended; why); the go-live checklist: set SITE_TRUST_PROXY, set
  seo.base_url in the admin (activates sitemap/canonical/HSTS chain),
  verify Secure cookies, submit sitemap to Google Search Console, fill
  privacy/terms texts, publish content, test from a phone on mobile data;
  the safety invariants (ERP :8000 never exposed; SITE_PORT=0 kill switch).
  Mobile QA checklist (360px pass, tap targets, forms one-handed, call
  buttons work) as a manual section.
- SETUP.md: brief "Public website" section (port 8001, admin location,
  pointer to the hosting guide).

- [ ] Docs read coherently against the actual code (verify env var names,
  admin field names against source); commit `docs(website): hosting guide,
  operator docs, W4 status`.

---

## Self-review notes
- News uses existing table/machinery — no migration (083 provisioned it).
- All ledger carries mapped: W2-T2 tests (T2.5), String coercion (T2.1),
  403 wording (T2.2), pickerless fetch (T2.3), label dedup (T2.4), trust
  proxy precondition (T2.6), GA snippet (T2.7), UTC label (done W3).
  NOT carried (parked, final summary discloses): orphaned uploads on
  cancel, CRUMBS naming, isModuleAllowed settings entry, save-btn icon,
  notify double-read, beacon limiter soft cap (house pattern), '(other)'
  sentinel collision, settings-hub/reports-hub tiles (blocked on foreign
  workstream).
- Task order: 1 → 2 → 3 → 4 (3's sweep must see 1+2's surface).
