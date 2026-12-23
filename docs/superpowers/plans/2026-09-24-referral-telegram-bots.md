# Partner Telegram Bot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A second Telegram bot where medical representatives enter partner doctors from the field, and those doctors are told when a patient they referred arrives.

**Architecture:** A new bot token with its own settings table and its own poll loop, living in `server/services/telegram/partner/`. The existing patient bot is not modified. One bot serves two audiences, told apart by phone number: an employee with the new `medrep` role, or a row in `referral_sources`.

**Tech Stack:** Node 24 ESM, better-sqlite3 (synchronous), `node:test`, no build step. Telegram HTTP calls go through the existing `server/services/telegram/api.js`.

**Spec:** `docs/superpowers/specs/2026-09-24-referral-telegram-bots-design.md`

## Global Constraints

- **Never crash the server.** The ERP for the clinic's registrars runs in this process. Every poll iteration and every scan catches all errors, logs, and retries. This mirrors `server/services/telegram/index.js`.
- **The patient bot is not touched.** No edits to `flow.js`, `documents.js`, `push.js`, `chat.js`, `settings.js`, or `telegram_settings`. If a task seems to need one, stop and raise it.
- **Migrations are append-only**, named `NNN_*.sql`, applied in lexical order, tracked by full filename. Next free number is **092**.
- **Phone identity floor is 9 digits.** `phoneKey()` from `public/js/admin/views/crm-phone-match.js` has a floor of 4, which is fine for search and far too loose for identity. Linking requires a full Uzbek local number.
- **The bot never sets reward terms.** `default_pct`, `group_rates`, `custom_reward` are untouched by every code path in this plan.
- **Referral codes come from the database.** Migration 085's `referral_sources_code_ai` trigger assigns `code`. Never compute it in JS.
- **Comments in Russian**, matching the surrounding code. Explain *why*, not *what*.
- **Never `git add -A`.** Other sessions hold uncommitted work in this tree. Stage explicit paths.
- Run tests with `npm test`. A single file: `node --experimental-vm-modules --test server/services/telegram/partner/<file>.test.js`

---

### Task 1: Migration 092 and the `medrep` role

**Files:**
- Create: `server/db/migrations/092_telegram_partner_bot.sql`
- Create: `server/db/migrations/092.test.js`
- Modify: `server/services/roles.js:7`
- Modify: `public/js/admin/views/settings-hub.js:1112` (ROLE_LIST)
- Modify: `public/js/admin/views/employees.js:22`
- Modify: `public/js/admin/views/section-import-export.js:61`

**Interfaces:**
- Consumes: nothing.
- Produces: tables `telegram_partner_settings`, `telegram_partner_links`, `telegram_partner_drafts`, `referral_notifications`; columns `referral_sources.created_by_user_id`, `referral_sources.created_via`; role key `'medrep'` in `VALID_ROLES`.

- [ ] **Step 1: Write the failing test**

Create `server/db/migrations/092.test.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — схема второго бота.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { VALID_ROLES } from '../../services/roles.js';

const fresh = () => { const db = openDb(':memory:'); migrate(db); return db; };

test('таблицы второго бота созданы, настройки — синглтон', () => {
  const db = fresh();
  const n = db.prepare('SELECT COUNT(*) n FROM telegram_partner_settings').get().n;
  assert.equal(n, 1, 'строка настроек создаётся миграцией');
  assert.throws(() => db.prepare('INSERT INTO telegram_partner_settings (id) VALUES (2)').run(),
    /CHECK|UNIQUE/, 'вторая строка настроек невозможна');
});

// Строка, которая и не сотрудник, и не врач, сделала бы уведомления
// неадресуемыми — и обнаружилось бы это только в бою.
test('привязка обязана быть либо сотрудником, либо врачом', () => {
  const db = fresh();
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name,phone) VALUES (1,'r','x','medrep','Пред','900000021')").run();
  db.prepare("INSERT INTO referral_sources (id,name,phone) VALUES (1,'Врач','901112244')").run();

  assert.throws(() => db.prepare("INSERT INTO telegram_partner_links (chat_id,kind) VALUES ('1','medrep')").run(),
    /CHECK/, 'medrep без user_id запрещён');
  assert.throws(() => db.prepare("INSERT INTO telegram_partner_links (chat_id,kind,user_id,referral_source_id) VALUES ('1','medrep',1,1)").run(),
    /CHECK/, 'сразу и сотрудник, и врач — запрещено');

  db.prepare("INSERT INTO telegram_partner_links (chat_id,kind,user_id) VALUES ('1','medrep',1)").run();
  db.prepare("INSERT INTO telegram_partner_links (chat_id,kind,referral_source_id) VALUES ('2','doctor',1)").run();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM telegram_partner_links').get().n, 2);
});

test('активная привязка у чата одна', () => {
  const db = fresh();
  db.prepare("INSERT INTO referral_sources (id,name,phone) VALUES (1,'Врач','901112244')").run();
  db.prepare("INSERT INTO referral_sources (id,name,phone) VALUES (2,'Врач2','901112255')").run();
  db.prepare("INSERT INTO telegram_partner_links (chat_id,kind,referral_source_id) VALUES ('5','doctor',1)").run();
  assert.throws(() => db.prepare("INSERT INTO telegram_partner_links (chat_id,kind,referral_source_id) VALUES ('5','doctor',2)").run(),
    /UNIQUE/, 'вторая активная привязка того же чата запрещена');
  // Отозванная не мешает подключиться заново.
  db.prepare("UPDATE telegram_partner_links SET revoked_at = '2026-01-01T00:00:00Z' WHERE chat_id = '5'").run();
  db.prepare("INSERT INTO telegram_partner_links (chat_id,kind,referral_source_id) VALUES ('5','doctor',2)").run();
});

// Защита от повторной рассылки живёт в БД, а не в «не забыть проверить».
test('один визит одному врачу — одно уведомление', () => {
  const db = fresh();
  db.prepare("INSERT INTO referral_sources (id,name,phone) VALUES (1,'Врач','901112244')").run();
  db.prepare("INSERT INTO patients (id,full_name) VALUES (1,'Пациент')").run();
  db.prepare("INSERT INTO visits (id,patient_id,visit_date,status,referral_source_id) VALUES (1,1,date('now'),'arrived',1)").run();
  db.prepare("INSERT INTO referral_notifications (visit_id,referral_source_id,chat_id) VALUES (1,1,'7')").run();
  assert.throws(() => db.prepare("INSERT INTO referral_notifications (visit_id,referral_source_id,chat_id) VALUES (1,1,'7')").run(),
    /UNIQUE/);
});

test('авторство источника направления: по умолчанию админка', () => {
  const db = fresh();
  db.prepare("INSERT INTO referral_sources (id,name) VALUES (1,'Врач')").run();
  const r = db.prepare('SELECT created_by_user_id, created_via FROM referral_sources WHERE id = 1').get();
  assert.equal(r.created_by_user_id, null);
  assert.equal(r.created_via, 'admin');
});

// Роль нужна, чтобы завести сотрудника. Но доступа к таблицам ЕРП она не даёт:
// медпредставитель работает только через бота — см. ALL_STAFF в schema-registry.
test('роль medrep объявлена на сервере', () => {
  assert.ok(VALID_ROLES.includes('medrep'));
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --experimental-vm-modules --test server/db/migrations/092.test.js`
Expected: FAIL — `no such table: telegram_partner_settings`

- [ ] **Step 3: Write the migration**

Create `server/db/migrations/092_telegram_partner_bot.sql`:

```sql
-- TELEGRAM_PARTNER_BOT_V1 — второй бот: медпредставители и врачи-партнёры.
--
-- Почему отдельные таблицы, а не расширение telegram_settings: настройки
-- пациентского бота — синглтон, и `WHERE id = 1` зашито в восьми местах
-- (flow.js, documents.js, daily-report-job.js, rpc/telegram.js, index.js).
-- Переделка синглтона в «много ботов» задевает боевой пациентский бот ради
-- удобства нового. Своя таблица не задевает ничего.

CREATE TABLE IF NOT EXISTS telegram_partner_settings (
  id                INTEGER PRIMARY KEY CHECK (id = 1),
  enabled           INTEGER NOT NULL DEFAULT 0,
  bot_token_enc     TEXT,
  bot_token_hint    TEXT,
  bot_username      TEXT,
  bot_id            TEXT,
  last_check_status TEXT,
  last_check_error  TEXT,
  last_check_at     TEXT,
  updated_at        TEXT,
  updated_by        INTEGER
);
INSERT OR IGNORE INTO telegram_partner_settings (id) VALUES (1);

-- Кто стоит за чатом. Ровно одна из двух ссылок заполнена: строка, которая и
-- не сотрудник, и не врач, сделала бы уведомление неадресуемым, а строка с
-- обеими ссылками — двусмысленным. CHECK ловит это в момент вставки.
CREATE TABLE IF NOT EXISTS telegram_partner_links (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id            TEXT NOT NULL,
  kind               TEXT NOT NULL CHECK (kind IN ('medrep','doctor')),
  user_id            INTEGER REFERENCES users(id),
  referral_source_id INTEGER REFERENCES referral_sources(id),
  phone              TEXT NOT NULL DEFAULT '',
  tg_user_id         TEXT,
  tg_username        TEXT,
  tg_name            TEXT,
  linked_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  last_seen_at       TEXT,
  revoked_at         TEXT,
  revoked_by         INTEGER,
  blocked_at         TEXT,
  CHECK ((kind = 'medrep' AND user_id IS NOT NULL AND referral_source_id IS NULL)
      OR (kind = 'doctor' AND referral_source_id IS NOT NULL AND user_id IS NULL))
);

-- Один чат — одна действующая привязка. Частичный индекс, потому что
-- отозванные привязки остаются в истории и не должны мешать подключиться снова.
CREATE UNIQUE INDEX IF NOT EXISTS idx_partner_links_chat_active
    ON telegram_partner_links(chat_id) WHERE revoked_at IS NULL;

-- Сканер уведомлений ходит по источнику — индекс по нему, а не по чату.
CREATE INDEX IF NOT EXISTS idx_partner_links_source
    ON telegram_partner_links(referral_source_id) WHERE revoked_at IS NULL;

-- Незаконченный ввод врача. Живёт в базе, а не в памяти процесса: медпредставитель
-- заполняет десять полей стоя в чужом кабинете, и перезапуск сервера не должен
-- заставлять его начинать заново.
CREATE TABLE IF NOT EXISTS telegram_partner_drafts (
  chat_id    TEXT PRIMARY KEY,
  step       TEXT NOT NULL,
  data       TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- Что уже отправлено. Без этой таблицы перезапуск сервера означал бы повторную
-- рассылку по всем визитам сразу.
CREATE TABLE IF NOT EXISTS referral_notifications (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  visit_id           INTEGER NOT NULL REFERENCES visits(id),
  referral_source_id INTEGER NOT NULL REFERENCES referral_sources(id),
  chat_id            TEXT NOT NULL,
  tg_message_id      TEXT,
  sent_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  seen_at            TEXT
);

-- Защита от дубля — в БД. Проверка в коде переживает ровно до первой гонки
-- между сканом и повтором.
CREATE UNIQUE INDEX IF NOT EXISTS idx_referral_notifications_visit
    ON referral_notifications(visit_id, referral_source_id);

-- Владелец отказался от модерации записей из бота (решение зафиксировано в
-- спеке). Взамен остаётся след: кто завёл источник и откуда.
ALTER TABLE referral_sources ADD COLUMN created_by_user_id INTEGER REFERENCES users(id);
ALTER TABLE referral_sources ADD COLUMN created_via TEXT NOT NULL DEFAULT 'admin';
```

- [ ] **Step 4: Add the role, server side**

In `server/services/roles.js:7`, extend the list and add the reasoning comment above it:

```js
// MEDREP_ROLE_V1 — 'medrep' — медпредставитель: объезжает врачей и заводит их
// через Telegram-бота. В ЕРП он не заходит вовсе, поэтому роль намеренно НЕ
// добавлена в ALL_STAFF (server/db/schema-registry.js): аккаунт нужен, чтобы
// сотрудника можно было завести и деактивировать обычным порядком, а не чтобы
// открыть ему таблицы.
export const VALID_ROLES = ['admin', 'registrar', 'doctor', 'cashier', 'lab', 'nurse', 'inventory', 'callcenter', 'medrep'];
```

- [ ] **Step 5: Add the role to the three client mirrors**

`public/js/admin/views/settings-hub.js` — append to `ROLE_LIST` (after the callcenter entry at line 1119):

```js
    { key: 'medrep',    label: 'Медпредставитель' },   // MEDREP_ROLE_V1
```

`public/js/admin/views/employees.js` — append after line 22:

```js
    ['medrep', 'Медпредставитель'],   // MEDREP_ROLE_V1
```

`public/js/admin/views/section-import-export.js:61`:

```js
const VALID_ROLE_KEYS = ['admin', 'registrar', 'doctor', 'cashier', 'lab', 'nurse', 'inventory', 'callcenter', 'medrep'];   // MEDREP_ROLE_V1
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `node --experimental-vm-modules --test server/db/migrations/092.test.js`
Expected: PASS, 6 tests.

- [ ] **Step 7: Run the whole suite — the role list has four mirrors and this is where drift shows**

Run: `npm test`
Expected: no new failures.

- [ ] **Step 8: Commit**

```bash
git add server/db/migrations/092_telegram_partner_bot.sql server/db/migrations/092.test.js \
        server/services/roles.js public/js/admin/views/settings-hub.js \
        public/js/admin/views/employees.js public/js/admin/views/section-import-export.js
git commit -m "feat(partner-bot): schema for the partner bot and the medrep role"
```

---

### Task 2: Partner bot settings — token storage

**Files:**
- Create: `server/services/telegram/partner/settings.js`
- Create: `server/services/telegram/partner/settings.test.js`

**Interfaces:**
- Consumes: `encryptToken`, `decryptToken`, `looksLikeBotToken`, `tokenHint`, `loadOrCreateKey` from `../crypto.js`.
- Produces:
  - `readPartnerRow(db) -> row`
  - `publicPartnerSettings(db) -> { enabled, bot_token_hint, bot_username, last_check_status, last_check_error, last_check_at }`
  - `savePartnerSettings(db, { enabled, bot_token }, userId, { keyPath }) -> void` (throws `PartnerSettingsError`)
  - `getPartnerToken(db, { keyPath }) -> string` (empty string when unset)
  - `recordPartnerCheck(db, { ok, error, username, id }) -> void`
  - `class PartnerSettingsError extends Error` with `.status`

- [ ] **Step 1: Write the failing test**

Create `server/services/telegram/partner/settings.test.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — настройки второго бота.

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { openDb } from '../../../db/connection.js';
import { migrate } from '../../../db/migrate.js';
import {
  savePartnerSettings, getPartnerToken, publicPartnerSettings,
  recordPartnerCheck, PartnerSettingsError,
} from './settings.js';

const TOKEN = '123456789:TESTONLYAAAA_fake_not_a_real_token';
function ctx() {
  const db = openDb(':memory:'); migrate(db);
  const keyPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pbot-')), 'key');
  return { db, keyPath };
}

test('токен сохраняется зашифрованным и читается обратно', () => {
  const { db, keyPath } = ctx();
  savePartnerSettings(db, { enabled: 1, bot_token: TOKEN }, 1, { keyPath });
  assert.equal(getPartnerToken(db, { keyPath }), TOKEN);

  const raw = db.prepare('SELECT bot_token_enc FROM telegram_partner_settings WHERE id = 1').get();
  assert.ok(raw.bot_token_enc && !raw.bot_token_enc.includes(TOKEN), 'в базе не лежит открытый токен');
});

// Токен — секрет. Экран настроек не должен иметь возможности его показать
// даже случайно, поэтому наружу уходит только подсказка.
test('наружу отдаётся подсказка, а не токен', () => {
  const { db, keyPath } = ctx();
  savePartnerSettings(db, { enabled: 1, bot_token: TOKEN }, 1, { keyPath });
  const pub = publicPartnerSettings(db);
  assert.ok(!JSON.stringify(pub).includes(TOKEN));
  assert.ok(pub.bot_token_hint);
});

test('мусор вместо токена отвергается', () => {
  const { db, keyPath } = ctx();
  assert.throws(() => savePartnerSettings(db, { enabled: 1, bot_token: 'не токен' }, 1, { keyPath }),
    (e) => e instanceof PartnerSettingsError && e.status === 400);
});

// Сохранение одного лишь флага не должно стирать уже сохранённый токен:
// иначе «выключить и включить обратно» молча разлогинивает бота.
test('пустой токен при сохранении не затирает существующий', () => {
  const { db, keyPath } = ctx();
  savePartnerSettings(db, { enabled: 1, bot_token: TOKEN }, 1, { keyPath });
  savePartnerSettings(db, { enabled: 0 }, 1, { keyPath });
  assert.equal(getPartnerToken(db, { keyPath }), TOKEN);
  assert.equal(publicPartnerSettings(db).enabled, 0);
});

test('результат проверки связи запоминается', () => {
  const { db } = ctx();
  recordPartnerCheck(db, { ok: true, username: 'nm_partner_bot', id: '42' });
  const pub = publicPartnerSettings(db);
  assert.equal(pub.last_check_status, 'ok');
  assert.equal(pub.bot_username, 'nm_partner_bot');
});

test('без сохранённого токена getPartnerToken возвращает пустую строку', () => {
  const { db, keyPath } = ctx();
  assert.equal(getPartnerToken(db, { keyPath }), '');
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --experimental-vm-modules --test server/services/telegram/partner/settings.test.js`
Expected: FAIL — cannot find module `./settings.js`

- [ ] **Step 3: Implement**

Create `server/services/telegram/partner/settings.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — настройки бота партнёров.
//
// Отдельная таблица, а не telegram_settings: см. комментарий в миграции 092.
// Шифрование и проверка формата токена переиспользуются как есть — второй
// реализации у секрета быть не должно.

import { encryptToken, decryptToken, looksLikeBotToken, tokenHint, loadOrCreateKey } from '../crypto.js';

export class PartnerSettingsError extends Error {
  constructor(message, status = 400) { super(message); this.name = 'PartnerSettingsError'; this.status = status; }
}

export function readPartnerRow(db) {
  return db.prepare('SELECT * FROM telegram_partner_settings WHERE id = 1').get() || null;
}

export function publicPartnerSettings(db) {
  const r = readPartnerRow(db);
  if (!r) return { enabled: 0, bot_token_hint: '', bot_username: '', last_check_status: '', last_check_error: '', last_check_at: '' };
  return {
    enabled: r.enabled ? 1 : 0,
    bot_token_hint: r.bot_token_hint || '',
    bot_username: r.bot_username || '',
    last_check_status: r.last_check_status || '',
    last_check_error: r.last_check_error || '',
    last_check_at: r.last_check_at || '',
  };
}

export function savePartnerSettings(db, args = {}, userId = null, { keyPath } = {}) {
  const enabled = args.enabled ? 1 : 0;
  const raw = String(args.bot_token == null ? '' : args.bot_token).trim();

  // Пустой токен означает «не менять»: экран настроек присылает форму целиком,
  // и снятие галочки не должно стирать секрет, которого в форме и не было.
  if (raw) {
    if (!looksLikeBotToken(raw)) throw new PartnerSettingsError('Токен не похож на токен бота', 400);
    const key = loadOrCreateKey(keyPath);
    db.prepare(`UPDATE telegram_partner_settings
                   SET bot_token_enc = ?, bot_token_hint = ?, bot_username = '', bot_id = '',
                       last_check_status = '', last_check_error = '', last_check_at = ''
                 WHERE id = 1`)
      .run(encryptToken(raw, key), tokenHint(raw));
  }

  db.prepare(`UPDATE telegram_partner_settings
                 SET enabled = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), updated_by = ?
               WHERE id = 1`).run(enabled, userId);
}

export function getPartnerToken(db, { keyPath } = {}) {
  const r = readPartnerRow(db);
  if (!r || !r.bot_token_enc) return '';
  const key = loadOrCreateKey(keyPath);
  return decryptToken(r.bot_token_enc, key);
}

export function recordPartnerCheck(db, { ok, error = '', username = '', id = '' }) {
  db.prepare(`UPDATE telegram_partner_settings
                 SET last_check_status = ?, last_check_error = ?, last_check_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
                     bot_username = COALESCE(NULLIF(?,''), bot_username),
                     bot_id       = COALESCE(NULLIF(?,''), bot_id)
               WHERE id = 1`)
    .run(ok ? 'ok' : 'error', String(error || ''), String(username || ''), String(id || ''));
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --experimental-vm-modules --test server/services/telegram/partner/settings.test.js`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add server/services/telegram/partner/settings.js server/services/telegram/partner/settings.test.js
git commit -m "feat(partner-bot): settings and encrypted token for the partner bot"
```

---

### Task 3: Identity by phone

**Files:**
- Create: `server/services/telegram/partner/identity.js`
- Create: `server/services/telegram/partner/identity.test.js`

**Interfaces:**
- Consumes: `phoneKey` from `../../../../public/js/admin/views/crm-phone-match.js`.
- Produces:
  - `IDENTITY_MIN_DIGITS = 9`
  - `identityKey(raw) -> string` (`''` when too short to identify)
  - `resolveByPhone(db, raw) -> { kind: 'medrep', user } | { kind: 'doctor', source } | null`

- [ ] **Step 1: Write the failing test**

Create `server/services/telegram/partner/identity.test.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — кто звонит: сотрудник, врач или никто.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../db/connection.js';
import { migrate } from '../../../db/migrate.js';
import { resolveByPhone, identityKey, IDENTITY_MIN_DIGITS } from './identity.js';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name,phone,is_active) VALUES (1,'rep','x','medrep','Пред Иван','+998 90 000 00 21',1)").run();
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name,phone,is_active) VALUES (2,'old','x','medrep','Уволен','+998 90 111 22 44',0)").run();
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name,phone,is_active) VALUES (3,'reg','x','registrar','Регистратор','+998 90 111 22 55',1)").run();
  // Сотрудник без телефона: в users.phone лежит ПУСТАЯ СТРОКА, а не NULL.
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name,phone,is_active) VALUES (4,'nophone','x','medrep','Без телефона','',1)").run();
  db.prepare("INSERT INTO referral_sources (id,name,phone,active) VALUES (1,'Абдуллаев Ахмад','998901119900',1)").run();
  db.prepare("INSERT INTO referral_sources (id,name,phone,active) VALUES (2,'Неактивный','998901119911',0)").run();
  return db;
}

test('медпредставитель узнаётся в любом формате номера', () => {
  const db = seed();
  for (const form of ['+998900000021', '998900000021', '900000021', '90 000 00 21']) {
    const r = resolveByPhone(db, form);
    assert.equal(r && r.kind, 'medrep', form);
    assert.equal(r.user.id, 1, form);
  }
});

test('врач-источник узнаётся', () => {
  const db = seed();
  const r = resolveByPhone(db, '+998 90 111 99 00');
  assert.equal(r && r.kind, 'doctor');
  assert.equal(r.source.id, 1);
});

test('уволенный сотрудник и неактивный источник не узнаются', () => {
  const db = seed();
  assert.equal(resolveByPhone(db, '901112244'), null, 'is_active = 0');
  assert.equal(resolveByPhone(db, '901119911'), null, 'active = 0');
});

test('чужая роль не даёт доступа', () => {
  const db = seed();
  assert.equal(resolveByPhone(db, '901112255'), null, 'регистратор — не медпредставитель');
});

// Самая опасная строка во всём боте. users.phone объявлен NOT NULL DEFAULT '',
// то есть у сотрудника без телефона там ПУСТАЯ СТРОКА. Сравнение пустых ключей
// привязало бы Telegram случайного человека к такому сотруднику.
test('пустой и короткий номер не совпадают ни с кем', () => {
  const db = seed();
  for (const bad of ['', '   ', '+998', '1234', '12345678']) {
    assert.equal(identityKey(bad), '', JSON.stringify(bad));
    assert.equal(resolveByPhone(db, bad), null, JSON.stringify(bad));
  }
  assert.equal(IDENTITY_MIN_DIGITS, 9);
});

test('неизвестный номер — null, а не исключение', () => {
  const db = seed();
  assert.equal(resolveByPhone(db, '900000000'), null);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --experimental-vm-modules --test server/services/telegram/partner/identity.test.js`
Expected: FAIL — cannot find module `./identity.js`

- [ ] **Step 3: Implement**

Create `server/services/telegram/partner/identity.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — по номеру телефона понять, кто пишет боту.
//
// Медпредставитель — сотрудник, врач-партнёр — строка referral_sources.
// Множества их телефонов не пересекаются, поэтому одного номера достаточно,
// чтобы выбрать сценарий, и второй бот не нужен.

import { phoneKey } from '../../../../public/js/admin/views/crm-phone-match.js';

// ПОЧЕМУ НЕ MIN_PHONE_DIGITS (=4) ИЗ crm-phone-match.
//
// Там порог сделан для ПОИСКА: оператор набирает часть номера и хочет увидеть
// подходящие карточки. Здесь решается не «показать похожих», а «это тот самый
// человек» — и четыре цифры совпадут со слишком многими. Местный узбекский
// номер девятизначен, поэтому личность подтверждает только полный номер.
export const IDENTITY_MIN_DIGITS = 9;

// Канонический ключ номера или '' — «идентифицировать нечем».
export function identityKey(raw) {
  const k = phoneKey(raw);
  return k.length >= IDENTITY_MIN_DIGITS ? k : '';
}

export function resolveByPhone(db, raw) {
  const key = identityKey(raw);
  // Пустой ключ обязан завершить поиск ЗДЕСЬ. users.phone — NOT NULL DEFAULT '',
  // и запрос с пустым ключом нашёл бы каждого сотрудника без телефона.
  if (!key) return null;

  const users = db.prepare("SELECT * FROM users WHERE role = 'medrep' AND is_active = 1 AND phone <> ''").all();
  const user = users.find((u) => identityKey(u.phone) === key);
  if (user) return { kind: 'medrep', user };

  const sources = db.prepare("SELECT * FROM referral_sources WHERE active = 1 AND phone IS NOT NULL AND TRIM(phone) <> ''").all();
  const source = sources.find((s) => identityKey(s.phone) === key);
  if (source) return { kind: 'doctor', source };

  return null;
}
```

> Note on the linear scan: `referral_sources` holds 347 rows and `users` a few dozen. This runs once per `/start`, not per message. An index-backed lookup would need a stored canonical key column like `patients.phone_local`; that is worth doing if this table ever reaches thousands of rows, and is deliberately not done now.

- [ ] **Step 4: Run to verify it passes**

Run: `node --experimental-vm-modules --test server/services/telegram/partner/identity.test.js`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add server/services/telegram/partner/identity.js server/services/telegram/partner/identity.test.js
git commit -m "feat(partner-bot): resolve a caller by phone, with a 9-digit identity floor"
```

---

### Task 4: Links — connect, revoke, block

**Files:**
- Create: `server/services/telegram/partner/link.js`
- Create: `server/services/telegram/partner/link.test.js`

**Interfaces:**
- Consumes: `resolveByPhone` from `./identity.js`.
- Produces:
  - `activePartnerLink(db, chatId) -> row | null`
  - `linkChat(db, chatId, identity, { phone, tgUserId, tgUsername, tgName }) -> row`
  - `revokeLink(db, chatId, byUserId) -> void`
  - `markBlocked(db, chatId) -> void`
  - `touchLink(db, chatId) -> void`

- [ ] **Step 1: Write the failing test**

Create `server/services/telegram/partner/link.test.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — привязка чата к сотруднику или врачу.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../db/connection.js';
import { migrate } from '../../../db/migrate.js';
import { resolveByPhone } from './identity.js';
import { linkChat, activePartnerLink, revokeLink, markBlocked } from './link.js';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name,phone,is_active) VALUES (1,'rep','x','medrep','Пред','900000021',1)").run();
  db.prepare("INSERT INTO referral_sources (id,name,phone,active) VALUES (1,'Врач','901119900',1)").run();
  return db;
}

test('сотрудник привязывается, привязка находится', () => {
  const db = seed();
  linkChat(db, '77', resolveByPhone(db, '900000021'), { phone: '900000021', tgName: 'Иван' });
  const l = activePartnerLink(db, '77');
  assert.equal(l.kind, 'medrep');
  assert.equal(l.user_id, 1);
});

test('врач привязывается', () => {
  const db = seed();
  linkChat(db, '88', resolveByPhone(db, '901119900'), { phone: '901119900' });
  assert.equal(activePartnerLink(db, '88').referral_source_id, 1);
});

// Один и тот же человек может нажать /start дважды. Второй раз не должен
// падать на UNIQUE-индексе и не должен плодить строки.
test('повторная привязка того же чата не плодит строк', () => {
  const db = seed();
  const id = resolveByPhone(db, '901119900');
  linkChat(db, '88', id, { phone: '901119900' });
  linkChat(db, '88', id, { phone: '901119900' });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM telegram_partner_links WHERE chat_id='88' AND revoked_at IS NULL").get().n, 1);
});

// Телефон перешёл к другому человеку — чат обязан перепривязаться, а не
// продолжать слать уведомления прежнему врачу.
test('смена личности по тому же чату отзывает прежнюю привязку', () => {
  const db = seed();
  linkChat(db, '99', resolveByPhone(db, '901119900'), { phone: '901119900' });
  linkChat(db, '99', resolveByPhone(db, '900000021'), { phone: '900000021' });
  const l = activePartnerLink(db, '99');
  assert.equal(l.kind, 'medrep');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM telegram_partner_links WHERE chat_id='99'").get().n, 2, 'прежняя осталась в истории');
});

test('отозванная привязка не находится', () => {
  const db = seed();
  linkChat(db, '77', resolveByPhone(db, '900000021'), { phone: '900000021' });
  revokeLink(db, '77', 1);
  assert.equal(activePartnerLink(db, '77'), null);
});

// Врач заблокировал бота. Привязка остаётся (чтобы было видно в админке), но
// сканер обязан перестать в неё писать.
test('заблокированная привязка помечена и не выдаётся сканеру', () => {
  const db = seed();
  linkChat(db, '88', resolveByPhone(db, '901119900'), { phone: '901119900' });
  markBlocked(db, '88');
  assert.ok(activePartnerLink(db, '88').blocked_at, 'отметка проставлена');
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --experimental-vm-modules --test server/services/telegram/partner/link.test.js`
Expected: FAIL — cannot find module `./link.js`

- [ ] **Step 3: Implement**

Create `server/services/telegram/partner/link.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — привязка чата Telegram к человеку.

export function activePartnerLink(db, chatId) {
  return db.prepare('SELECT * FROM telegram_partner_links WHERE chat_id = ? AND revoked_at IS NULL')
           .get(String(chatId)) || null;
}

// Привязать чат к найденной личности. Прежняя привязка ОТЗЫВАЕТСЯ, а не
// удаляется: номер мог перейти к другому человеку, и тогда важно, чтобы в
// истории осталось, кому этот чат принадлежал раньше.
export function linkChat(db, chatId, identity, { phone = '', tgUserId = '', tgUsername = '', tgName = '' } = {}) {
  if (!identity) throw new Error('linkChat: личность не определена');
  const id = String(chatId);

  const tx = db.transaction(() => {
    const cur = activePartnerLink(db, id);
    const sameUser   = cur && identity.kind === 'medrep' && cur.kind === 'medrep' && cur.user_id === identity.user.id;
    const sameDoctor = cur && identity.kind === 'doctor' && cur.kind === 'doctor' && cur.referral_source_id === identity.source.id;
    if (sameUser || sameDoctor) {
      db.prepare("UPDATE telegram_partner_links SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), blocked_at = NULL WHERE id = ?")
        .run(cur.id);
      return;
    }
    if (cur) {
      db.prepare("UPDATE telegram_partner_links SET revoked_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?").run(cur.id);
    }
    db.prepare(`INSERT INTO telegram_partner_links (chat_id, kind, user_id, referral_source_id, phone, tg_user_id, tg_username, tg_name)
                VALUES (?,?,?,?,?,?,?,?)`)
      .run(id, identity.kind,
           identity.kind === 'medrep' ? identity.user.id : null,
           identity.kind === 'doctor' ? identity.source.id : null,
           String(phone || ''), String(tgUserId || ''), String(tgUsername || ''), String(tgName || ''));
  });
  tx();
  return activePartnerLink(db, id);
}

export function revokeLink(db, chatId, byUserId = null) {
  db.prepare(`UPDATE telegram_partner_links
                 SET revoked_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), revoked_by = ?
               WHERE chat_id = ? AND revoked_at IS NULL`).run(byUserId, String(chatId));
}

// Telegram ответил 403 — врач заблокировал бота. Повторять отправку бессмысленно
// и выглядит как злоупотребление; отметка гасит попытки и видна в админке.
export function markBlocked(db, chatId) {
  db.prepare(`UPDATE telegram_partner_links
                 SET blocked_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
               WHERE chat_id = ? AND revoked_at IS NULL`).run(String(chatId));
}

export function touchLink(db, chatId) {
  db.prepare(`UPDATE telegram_partner_links
                 SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
               WHERE chat_id = ? AND revoked_at IS NULL`).run(String(chatId));
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --experimental-vm-modules --test server/services/telegram/partner/link.test.js`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add server/services/telegram/partner/link.js server/services/telegram/partner/link.test.js
git commit -m "feat(partner-bot): link chats to employees and referral sources"
```

---

### Task 5: The representative's wizard — pure state machine

**Files:**
- Create: `server/services/telegram/partner/wizard.js`
- Create: `server/services/telegram/partner/wizard.test.js`

**Interfaces:**
- Consumes: nothing (pure — no database, no Telegram).
- Produces:
  - `STEPS` — ordered array of `{ key, label, optional }`
  - `FIRST_STEP = 'phone'`, `DONE = '__done__'`
  - `stepAt(key) -> step | null`
  - `nextKey(key) -> string`, `prevKey(key) -> string`
  - `applyAnswer(data, key, value) -> newData`
  - `skip(data, key) -> newData`
  - `summaryLines(data) -> string[]`
  - `toSourceRow(data) -> { name, last_name, ... }`

- [ ] **Step 1: Write the failing test**

Create `server/services/telegram/partner/wizard.test.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — мастер ввода врача. Чистая логика без Telegram и БД.

import test from 'node:test';
import assert from 'node:assert/strict';
import { STEPS, FIRST_STEP, DONE, nextKey, prevKey, applyAnswer, skip, summaryLines, toSourceRow, stepAt } from './wizard.js';

test('мастер начинается с телефона', () => {
  // Телефон первым не для удобства, а чтобы поймать дубль ДО того, как человек
  // заполнит десять полей впустую.
  assert.equal(FIRST_STEP, 'phone');
  assert.equal(STEPS[0].key, 'phone');
});

test('обязательны только телефон и имя', () => {
  const required = STEPS.filter((s) => !s.optional).map((s) => s.key);
  assert.deepEqual(required, ['phone', 'first_name']);
});

test('шаги идут вперёд и назад, последний ведёт к сводке', () => {
  let k = FIRST_STEP;
  const seen = [];
  while (k !== DONE) { seen.push(k); k = nextKey(k); }
  assert.deepEqual(seen, STEPS.map((s) => s.key));
  assert.equal(prevKey(STEPS[1].key), 'phone');
  assert.equal(prevKey(FIRST_STEP), FIRST_STEP, 'с первого шага назад некуда');
});

test('ответ записывается, пропуск оставляет поле пустым', () => {
  let d = {};
  d = applyAnswer(d, 'phone', '+998 90 000 00 21');
  d = applyAnswer(d, 'first_name', '  Ахмад  ');
  d = skip(d, 'middle_name');
  assert.equal(d.phone, '+998 90 000 00 21');
  assert.equal(d.first_name, 'Ахмад', 'пробелы по краям срезаются');
  assert.equal(d.middle_name, undefined);
});

test('сводка перечисляет заполненное и не показывает пустое', () => {
  let d = applyAnswer({}, 'phone', '900000021');
  d = applyAnswer(d, 'first_name', 'Ахмад');
  const lines = summaryLines(d).join('\n');
  assert.match(lines, /Ахмад/);
  assert.ok(!/Отчество/.test(lines), 'пустые поля в сводку не попадают');
});

// name — NOT NULL в referral_sources и именно он показывается в списке
// «Кто направил», поэтому собирается из частей ФИО, а не остаётся пустым.
test('строка для базы собирает ФИО в name', () => {
  let d = applyAnswer({}, 'phone', '900000021');
  d = applyAnswer(d, 'last_name', 'Абдуллаев');
  d = applyAnswer(d, 'first_name', 'Ахмад');
  const row = toSourceRow(d);
  assert.equal(row.name, 'Абдуллаев Ахмад');
  assert.equal(row.phone, '900000021');
});

test('без фамилии name — это имя', () => {
  const row = toSourceRow(applyAnswer(applyAnswer({}, 'phone', '900000021'), 'first_name', 'Ахмад'));
  assert.equal(row.name, 'Ахмад');
});

// Условия вознаграждения назначает владелец в админке. Если бот однажды начнёт
// их присылать, деньги поедут по данным из чужого кабинета.
test('строка для базы не содержит условий вознаграждения', () => {
  const row = toSourceRow(applyAnswer(applyAnswer({}, 'phone', '900000021'), 'first_name', 'Ахмад'));
  for (const forbidden of ['default_pct', 'group_rates', 'custom_reward', 'code', 'id']) {
    assert.ok(!(forbidden in row), forbidden + ' не должно приходить из бота');
  }
});

test('stepAt отдаёт шаг по ключу и null на мусор', () => {
  assert.equal(stepAt('phone').key, 'phone');
  assert.equal(stepAt('нет такого'), null);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --experimental-vm-modules --test server/services/telegram/partner/wizard.test.js`
Expected: FAIL — cannot find module `./wizard.js`

- [ ] **Step 3: Implement**

Create `server/services/telegram/partner/wizard.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — мастер ввода врача медпредставителем.
//
// Чистая логика: ни базы, ни Telegram. Так её можно прогнать целиком в тестах,
// а разговорная часть остаётся тонкой обёрткой вокруг неё.

export const DONE = '__done__';

// Порядок повторяет карточку «Новый источник направления», КРОМЕ телефона —
// он поднят на первое место. Причина не в удобстве: в базе 343 источника с
// телефонами, и дубль означает, что вознаграждение одного человека молча
// делится между двумя записями. Спросив номер первым, бот ловит совпадение
// до того, как медпредставитель заполнит десять полей впустую.
//
// Телефон обязателен ещё и потому, что это единственный способ, которым врач
// потом подключится к боту: источник без номера не сможет получать уведомления.
export const STEPS = [
  { key: 'phone',        label: 'Телефон врача',  optional: false },
  { key: 'last_name',    label: 'Фамилия',        optional: true  },
  { key: 'first_name',   label: 'Имя',            optional: false },
  { key: 'middle_name',  label: 'Отчество',       optional: true  },
  { key: 'workplace',    label: 'Место работы',   optional: true  },
  { key: 'district',     label: 'Район',          optional: true  },
  { key: 'specialty',    label: 'Специальность',  optional: true  },
  { key: 'payment_type', label: 'Тип оплаты',     optional: true  },
  { key: 'card_number',  label: 'Номер карты',    optional: true  },
  { key: 'category',     label: 'Категория',      optional: true  },
];

export const FIRST_STEP = STEPS[0].key;

export function stepAt(key) {
  return STEPS.find((s) => s.key === key) || null;
}

export function nextKey(key) {
  const i = STEPS.findIndex((s) => s.key === key);
  if (i < 0) return FIRST_STEP;
  return i + 1 < STEPS.length ? STEPS[i + 1].key : DONE;
}

export function prevKey(key) {
  const i = STEPS.findIndex((s) => s.key === key);
  return i > 0 ? STEPS[i - 1].key : FIRST_STEP;
}

export function applyAnswer(data, key, value) {
  const v = String(value == null ? '' : value).trim();
  const next = { ...data };
  if (v) next[key] = v; else delete next[key];
  return next;
}

export function skip(data, key) {
  const next = { ...data };
  delete next[key];
  return next;
}

export function summaryLines(data) {
  return STEPS
    .filter((s) => data[s.key])
    .map((s) => s.label + ': ' + data[s.key]);
}

// Строка для INSERT в referral_sources.
//
// Намеренно НЕ содержит: code (его присваивает триггер referral_sources_code_ai
// из миграции 085 — считать его в JS значит рано или поздно выдать двум
// источникам один номер) и условий вознаграждения (их назначает владелец в
// админке; бот не должен уметь менять деньги).
export function toSourceRow(data) {
  const fio = [data.last_name, data.first_name, data.middle_name].filter(Boolean).join(' ').trim();
  return {
    name:         fio || String(data.first_name || '').trim(),
    last_name:    data.last_name    || null,
    first_name:   data.first_name   || null,
    middle_name:  data.middle_name  || null,
    phone:        data.phone        || null,
    workplace:    data.workplace    || null,
    district:     data.district     || null,
    specialty:    data.specialty    || null,
    payment_type: data.payment_type || null,
    card_number:  data.card_number  || null,
    category:     data.category     || '',
  };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --experimental-vm-modules --test server/services/telegram/partner/wizard.test.js`
Expected: PASS, 9 tests.

- [ ] **Step 5: Commit**

```bash
git add server/services/telegram/partner/wizard.js server/services/telegram/partner/wizard.test.js
git commit -m "feat(partner-bot): wizard state machine for entering a doctor"
```

---

### Task 6: Draft storage, duplicate detection and saving

**Files:**
- Create: `server/services/telegram/partner/draft.js`
- Create: `server/services/telegram/partner/draft.test.js`

**Interfaces:**
- Consumes: `identityKey` from `./identity.js`; `toSourceRow` from `./wizard.js`.
- Produces:
  - `readDraft(db, chatId) -> { step, data } | null`
  - `writeDraft(db, chatId, step, data) -> void`
  - `clearDraft(db, chatId) -> void`
  - `findDuplicate(db, phone) -> source | null`
  - `saveSource(db, data, byUserId) -> { id, code, name }`

- [ ] **Step 1: Write the failing test**

Create `server/services/telegram/partner/draft.test.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — черновик, поиск дубля и запись источника.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../db/connection.js';
import { migrate } from '../../../db/migrate.js';
import { readDraft, writeDraft, clearDraft, findDuplicate, saveSource } from './draft.js';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name,phone,is_active) VALUES (1,'rep','x','medrep','Пред','900000021',1)").run();
  db.prepare("INSERT INTO referral_sources (id,name,phone,active) VALUES (500,'Абдуллаев Ахмад','+998 90 111 99 00',1)").run();
  return db;
}

test('черновик переживает перезапуск: он в базе, а не в памяти', () => {
  const db = seed();
  writeDraft(db, '77', 'first_name', { phone: '900000021' });
  const d = readDraft(db, '77');
  assert.equal(d.step, 'first_name');
  assert.deepEqual(d.data, { phone: '900000021' });
});

test('черновик перезаписывается, а не копится', () => {
  const db = seed();
  writeDraft(db, '77', 'phone', {});
  writeDraft(db, '77', 'last_name', { phone: '1' });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM telegram_partner_drafts WHERE chat_id='77'").get().n, 1);
  assert.equal(readDraft(db, '77').step, 'last_name');
});

test('отмена стирает черновик', () => {
  const db = seed();
  writeDraft(db, '77', 'phone', { phone: '1' });
  clearDraft(db, '77');
  assert.equal(readDraft(db, '77'), null);
});

// Главная защита этого потока: 343 источника уже с телефонами, и дубль делит
// вознаграждение одного человека между двумя записями — молча.
test('дубль находится в любом формате номера', () => {
  const db = seed();
  for (const form of ['901119900', '+998901119900', '998 90 111 99 00']) {
    const dup = findDuplicate(db, form);
    assert.ok(dup, form);
    assert.equal(dup.id, 500, form);
  }
});

test('новый номер дубля не даёт, короткий — тоже', () => {
  const db = seed();
  assert.equal(findDuplicate(db, '905550000'), null);
  assert.equal(findDuplicate(db, '1234'), null, 'короткий номер не ищется вовсе');
});

test('сохранение создаёт источник и код присваивает БАЗА', () => {
  const db = seed();
  const r = saveSource(db, { phone: '905550000', first_name: 'Ахмад', last_name: 'Каримов' }, 1);
  assert.ok(r.id);
  assert.match(r.code, /^\d{4}$/, 'код выдан триггером миграции 085');
  assert.equal(r.name, 'Каримов Ахмад');
});

test('сохранение помечает авторство', () => {
  const db = seed();
  const r = saveSource(db, { phone: '905550001', first_name: 'Бек' }, 1);
  const row = db.prepare('SELECT created_by_user_id, created_via FROM referral_sources WHERE id = ?').get(r.id);
  assert.equal(row.created_by_user_id, 1);
  assert.equal(row.created_via, 'bot');
});

// Новый источник получает ставку по категории. Если бот однажды начнёт писать
// сюда числа, деньги поедут по данным, введённым в чужом кабинете.
test('сохранение не трогает условия вознаграждения', () => {
  const db = seed();
  const r = saveSource(db, { phone: '905550002', first_name: 'Бек' }, 1);
  const row = db.prepare('SELECT custom_reward, default_pct, group_rates FROM referral_sources WHERE id = ?').get(r.id);
  assert.equal(row.custom_reward, 0);
  assert.equal(row.default_pct, null);
  assert.equal(row.group_rates, null);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --experimental-vm-modules --test server/services/telegram/partner/draft.test.js`
Expected: FAIL — cannot find module `./draft.js`

- [ ] **Step 3: Implement**

Create `server/services/telegram/partner/draft.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — незаконченный ввод, поиск дубля, запись источника.

import { identityKey } from './identity.js';
import { toSourceRow } from './wizard.js';

export function readDraft(db, chatId) {
  const r = db.prepare('SELECT step, data FROM telegram_partner_drafts WHERE chat_id = ?').get(String(chatId));
  if (!r) return null;
  let data = {};
  try { data = JSON.parse(r.data) || {}; } catch { data = {}; }
  return { step: r.step, data };
}

export function writeDraft(db, chatId, step, data) {
  db.prepare(`INSERT INTO telegram_partner_drafts (chat_id, step, data, updated_at)
              VALUES (?,?,?, strftime('%Y-%m-%dT%H:%M:%SZ','now'))
              ON CONFLICT(chat_id) DO UPDATE
                 SET step = excluded.step, data = excluded.data, updated_at = excluded.updated_at`)
    .run(String(chatId), String(step), JSON.stringify(data || {}));
}

export function clearDraft(db, chatId) {
  db.prepare('DELETE FROM telegram_partner_drafts WHERE chat_id = ?').run(String(chatId));
}

// Тот же канонический ключ, что и у привязки: иначе «дубль не найден» означало
// бы просто «записан в другом формате».
export function findDuplicate(db, phone) {
  const key = identityKey(phone);
  if (!key) return null;
  const rows = db.prepare("SELECT * FROM referral_sources WHERE phone IS NOT NULL AND TRIM(phone) <> ''").all();
  return rows.find((r) => identityKey(r.phone) === key) || null;
}

export function saveSource(db, data, byUserId) {
  const row = toSourceRow(data);
  const info = db.prepare(`INSERT INTO referral_sources
      (name, last_name, first_name, middle_name, phone, workplace, district, specialty,
       payment_type, card_number, category, active, created_by_user_id, created_via)
      VALUES (@name,@last_name,@first_name,@middle_name,@phone,@workplace,@district,@specialty,
              @payment_type,@card_number,@category,1,@by,'bot')`)
    .run({ ...row, by: byUserId || null });

  // Код читаем ПОСЛЕ вставки: его проставил триггер referral_sources_code_ai
  // внутри той же инструкции. Считать его в JS — значит однажды выдать двум
  // источникам один номер.
  const saved = db.prepare('SELECT id, code, name FROM referral_sources WHERE id = ?').get(info.lastInsertRowid);
  return saved;
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --experimental-vm-modules --test server/services/telegram/partner/draft.test.js`
Expected: PASS, 8 tests.

- [ ] **Step 5: Commit**

```bash
git add server/services/telegram/partner/draft.js server/services/telegram/partner/draft.test.js
git commit -m "feat(partner-bot): drafts, duplicate detection and referral source creation"
```

---

### Task 7: Arrival notifier — who to tell, and never twice

**Files:**
- Create: `server/services/telegram/partner/notify.js`
- Create: `server/services/telegram/partner/notify.test.js`

**Interfaces:**
- Consumes: `markBlocked` from `./link.js`; `sendMessage` from `../api.js`; `TelegramError` from `../api.js`.
- Produces:
  - `pendingNotifications(db, limit) -> [{ visit_id, referral_source_id, chat_id, patient_name }]`
  - `recordSent(db, item, messageId) -> void`
  - `runNotifyScan(db, token, deps) -> { sent, failed }` where `deps = { send }`
  - `ARRIVAL_BUTTON = '✓ Понятно'`, `CB_SEEN = 'seen:'`

- [ ] **Step 1: Write the failing test**

Create `server/services/telegram/partner/notify.test.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — уведомление врача о прибытии его пациента.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../db/connection.js';
import { migrate } from '../../../db/migrate.js';
import { linkChat } from './link.js';
import { resolveByPhone } from './identity.js';
import { pendingNotifications, runNotifyScan } from './notify.js';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO referral_sources (id,name,phone,active) VALUES (1,'Врач','901119900',1)").run();
  db.prepare("INSERT INTO patients (id,full_name) VALUES (1,'Иванов Иван Иванович')").run();
  return db;
}
const link = (db) => linkChat(db, '88', resolveByPhone(db, '901119900'), { phone: '901119900' });
function visit(db, id, createdAt) {
  db.prepare(`INSERT INTO visits (id,patient_id,visit_date,status,referral_source_id,created_at)
              VALUES (?,1,date('now'),'arrived',1,?)`).run(id, createdAt);
}
const later  = "strftime('%Y-%m-%dT%H:%M:%SZ','now','+1 minute')";
const nowIso = () => new Date(Date.now() + 60000).toISOString().slice(0, 19) + 'Z';
const oldIso = () => new Date(Date.now() - 86400000).toISOString().slice(0, 19) + 'Z';

test('визит после подключения попадает в очередь', () => {
  const db = seed(); link(db);
  visit(db, 1, nowIso());
  const p = pendingNotifications(db, 10);
  assert.equal(p.length, 1);
  assert.equal(p[0].patient_name, 'Иванов Иван Иванович');
  assert.equal(p[0].chat_id, '88');
});

// Защита от «первого дня»: в базе уже лежат визиты со старыми направлениями,
// и без отсечки включение бота разослало бы сотни сообщений о пациентах,
// приходивших недели назад.
test('визиты старше подключения не рассылаются', () => {
  const db = seed(); link(db);
  visit(db, 1, oldIso());
  assert.equal(pendingNotifications(db, 10).length, 0);
});

test('врач без привязки не мешает: очередь пуста, ошибок нет', () => {
  const db = seed();
  visit(db, 1, nowIso());
  assert.equal(pendingNotifications(db, 10).length, 0);
});

test('отправленное больше не в очереди', async () => {
  const db = seed(); link(db);
  visit(db, 1, nowIso());
  const sent = [];
  const send = async (token, chatId, text, extra) => { sent.push({ chatId, text, extra }); return { message_id: 555 }; };
  const r = await runNotifyScan(db, 'T', { send });
  assert.equal(r.sent, 1);
  assert.match(sent[0].text, /Иванов Иван Иванович/);
  assert.equal(pendingNotifications(db, 10).length, 0);
});

// Перезапуск сервера не должен означать повторную рассылку.
test('повторный скан не шлёт второй раз', async () => {
  const db = seed(); link(db);
  visit(db, 1, nowIso());
  const send = async () => ({ message_id: 1 });
  await runNotifyScan(db, 'T', { send });
  const second = await runNotifyScan(db, 'T', { send });
  assert.equal(second.sent, 0);
});

// Врач заблокировал бота. Долбиться в мёртвый чат каждые 30 секунд — и трата,
// и выглядит как злоупотребление.
test('403 помечает привязку заблокированной и гасит попытки', async () => {
  const db = seed(); link(db);
  visit(db, 1, nowIso());
  const send = async () => { const e = new Error('blocked'); e.status = 403; throw e; };
  const r = await runNotifyScan(db, 'T', { send });
  assert.equal(r.sent, 0);
  assert.equal(r.failed, 1);
  assert.ok(db.prepare("SELECT blocked_at FROM telegram_partner_links WHERE chat_id='88'").get().blocked_at);
  assert.equal(pendingNotifications(db, 10).length, 0, 'заблокированный чат выбывает из очереди');
});

// Сервер клиники не должен падать из-за Telegram ни при каких условиях.
test('временная ошибка не роняет скан и оставляет визит в очереди', async () => {
  const db = seed(); link(db);
  visit(db, 1, nowIso());
  const send = async () => { throw new Error('сеть недоступна'); };
  const r = await runNotifyScan(db, 'T', { send });
  assert.equal(r.failed, 1);
  assert.equal(pendingNotifications(db, 10).length, 1, 'попробуем в следующий раз');
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --experimental-vm-modules --test server/services/telegram/partner/notify.test.js`
Expected: FAIL — cannot find module `./notify.js`

- [ ] **Step 3: Implement**

Create `server/services/telegram/partner/notify.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — врач узнаёт, что от него пришёл пациент.
//
// Почему СКАНЕР, а не хук в форме регистрации: источник направления
// проставляется из нескольких мест (форма регистрации, карточка пациента,
// импорт). Хук пришлось бы ставить в каждое, и следующий путь записи молча
// остался бы без уведомлений. Скан видит результат, а не путь к нему.

import { sendMessage as apiSend } from '../api.js';
import { markBlocked } from './link.js';

export const ARRIVAL_BUTTON = '✓ Понятно';
export const CB_SEEN = 'seen:';

// Условие v.created_at > l.linked_at — защита от «первого дня»: без него
// включение бота разослало бы сотни сообщений о давно прошедших визитах.
const PENDING_SQL = `
  SELECT v.id            AS visit_id,
         v.referral_source_id,
         l.chat_id       AS chat_id,
         p.full_name     AS patient_name
    FROM visits v
    JOIN telegram_partner_links l
      ON l.referral_source_id = v.referral_source_id
     AND l.revoked_at IS NULL
     AND l.blocked_at IS NULL
    JOIN patients p ON p.id = v.patient_id
   WHERE v.referral_source_id IS NOT NULL
     AND v.created_at > l.linked_at
     AND NOT EXISTS (SELECT 1 FROM referral_notifications n
                      WHERE n.visit_id = v.id AND n.referral_source_id = v.referral_source_id)
   ORDER BY v.id
   LIMIT ?`;

export function pendingNotifications(db, limit = 20) {
  return db.prepare(PENDING_SQL).all(limit);
}

export function recordSent(db, item, messageId) {
  db.prepare(`INSERT OR IGNORE INTO referral_notifications (visit_id, referral_source_id, chat_id, tg_message_id)
              VALUES (?,?,?,?)`)
    .run(item.visit_id, item.referral_source_id, String(item.chat_id), messageId == null ? null : String(messageId));
}

function arrivalText(item) {
  // Только ФИО. Ни услуг, ни диагноза, ни сумм: врач направил этого человека и
  // имя уже знает, поэтому медицинской тайны здесь не возникает — а всё
  // остальное её бы создало.
  return String(item.patient_name || '').trim() + '\n\nпришёл по вашему направлению';
}

const keyboard = (item) => ({
  inline_keyboard: [[{ text: ARRIVAL_BUTTON, callback_data: CB_SEEN + item.visit_id }]],
});

export async function runNotifyScan(db, token, { send = apiSend, limit = 20 } = {}) {
  let sent = 0, failed = 0;
  for (const item of pendingNotifications(db, limit)) {
    try {
      const res = await send(token, item.chat_id, arrivalText(item), { reply_markup: keyboard(item) });
      recordSent(db, item, res && res.message_id);
      sent++;
    } catch (e) {
      failed++;
      // 403 — бота заблокировали. Это не временный сбой, повторять нечего.
      if (e && (e.status === 403 || /bot was blocked|user is deactivated/i.test(e.message || ''))) {
        markBlocked(db, item.chat_id);
      } else {
        // Всё остальное — временное. Строку в referral_notifications НЕ пишем,
        // поэтому визит останется в очереди и уйдёт следующим сканом.
        console.warn('[partner-bot] уведомление не ушло, визит', item.visit_id, ':', (e && e.message) || e);
      }
    }
  }
  return { sent, failed };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --experimental-vm-modules --test server/services/telegram/partner/notify.test.js`
Expected: PASS, 7 tests.

- [ ] **Step 5: Commit**

```bash
git add server/services/telegram/partner/notify.js server/services/telegram/partner/notify.test.js
git commit -m "feat(partner-bot): notify a partner doctor when their patient arrives"
```

---

### Task 8: The conversation — messages and callbacks

**Files:**
- Create: `server/services/telegram/partner/flow.js`
- Create: `server/services/telegram/partner/flow.test.js`

**Interfaces:**
- Consumes: everything from Tasks 3–7.
- Produces:
  - `handlePartnerUpdate(db, token, update, deps) -> Promise<void>` where `deps = { send, edit, answer }`
  - `CB_SKIP = 'skip'`, `CB_BACK = 'back'`, `CB_SAVE = 'save'`, `CB_CANCEL = 'cancel'`, `CB_UPDATE_EXISTING = 'upd'`

- [ ] **Step 1: Write the failing test**

Create `server/services/telegram/partner/flow.test.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — разговор второго бота.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../db/connection.js';
import { migrate } from '../../../db/migrate.js';
import { handlePartnerUpdate } from './flow.js';
import { activePartnerLink } from './link.js';
import { readDraft } from './draft.js';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name,phone,is_active) VALUES (1,'rep','x','medrep','Пред Иван','900000021',1)").run();
  db.prepare("INSERT INTO referral_sources (id,name,phone,active) VALUES (500,'Абдуллаев Ахмад','901119900',1)").run();
  return db;
}
function spy() {
  const out = { sent: [], edited: [], answered: [] };
  out.deps = {
    send:   async (t, chatId, text, extra) => { out.sent.push({ chatId, text, extra }); return { message_id: out.sent.length }; },
    edit:   async (t, chatId, mid, text, extra) => { out.edited.push({ chatId, mid, text, extra }); return {}; },
    answer: async (t, id, text) => { out.answered.push({ id, text }); return {}; },
  };
  return out;
}
const contact = (chatId, phone) => ({ message: { chat: { id: chatId }, contact: { phone_number: phone }, from: { id: 9, first_name: 'Т' } } });
const text    = (chatId, t)     => ({ message: { chat: { id: chatId }, text: t } });
const cb      = (chatId, data)  => ({ callback_query: { id: 'q1', data, message: { chat: { id: chatId }, message_id: 1 } } });

test('незнакомый номер не привязывается', async () => {
  const db = seed(); const s = spy();
  await handlePartnerUpdate(db, 'T', contact(70, '900000000'), s.deps);
  assert.equal(activePartnerLink(db, '70'), null);
  assert.equal(s.sent.length, 1, 'бот ответил отказом, а не промолчал');
});

test('медпредставитель привязывается и видит меню', async () => {
  const db = seed(); const s = spy();
  await handlePartnerUpdate(db, 'T', contact(71, '+998900000021'), s.deps);
  assert.equal(activePartnerLink(db, '71').kind, 'medrep');
});

test('врач привязывается и слышит своё имя и код', async () => {
  const db = seed(); const s = spy();
  await handlePartnerUpdate(db, 'T', contact(72, '901119900'), s.deps);
  assert.equal(activePartnerLink(db, '72').kind, 'doctor');
  assert.match(s.sent.at(-1).text, /Абдуллаев Ахмад/);
});

// Врач не заводит врачей. Без этой проверки внешний человек получил бы право
// создавать получателей вознаграждения.
test('врач не может запустить мастер', async () => {
  const db = seed(); const s = spy();
  await handlePartnerUpdate(db, 'T', contact(72, '901119900'), s.deps);
  await handlePartnerUpdate(db, 'T', text(72, '/add'), s.deps);
  assert.equal(readDraft(db, '72'), null, 'черновик не создан');
});

test('мастер начинается с телефона', async () => {
  const db = seed(); const s = spy();
  await handlePartnerUpdate(db, 'T', contact(71, '900000021'), s.deps);
  await handlePartnerUpdate(db, 'T', text(71, '/add'), s.deps);
  assert.equal(readDraft(db, '71').step, 'phone');
  assert.match(s.sent.at(-1).text, /Телефон/i);
});

// Ради этого телефон и спрашивается первым.
test('дубль по телефону останавливает мастер и предлагает существующего', async () => {
  const db = seed(); const s = spy();
  await handlePartnerUpdate(db, 'T', contact(71, '900000021'), s.deps);
  await handlePartnerUpdate(db, 'T', text(71, '/add'), s.deps);
  await handlePartnerUpdate(db, 'T', text(71, '901119900'), s.deps);
  assert.match(s.sent.at(-1).text, /Абдуллаев Ахмад/, 'показан найденный врач');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM referral_sources').get().n, 1, 'вторая запись не создана');
});

test('полный проход мастера создаёт источник с кодом', async () => {
  const db = seed(); const s = spy();
  await handlePartnerUpdate(db, 'T', contact(71, '900000021'), s.deps);
  await handlePartnerUpdate(db, 'T', text(71, '/add'), s.deps);
  await handlePartnerUpdate(db, 'T', text(71, '905550000'), s.deps);   // phone
  await handlePartnerUpdate(db, 'T', text(71, 'Каримов'), s.deps);     // last_name
  await handlePartnerUpdate(db, 'T', text(71, 'Ахмад'), s.deps);       // first_name
  for (let i = 0; i < 7; i++) await handlePartnerUpdate(db, 'T', cb(71, 'skip'), s.deps);
  await handlePartnerUpdate(db, 'T', cb(71, 'save'), s.deps);

  const row = db.prepare("SELECT * FROM referral_sources WHERE phone = '905550000'").get();
  assert.ok(row, 'источник создан');
  assert.equal(row.name, 'Каримов Ахмад');
  assert.equal(row.created_via, 'bot');
  assert.equal(row.created_by_user_id, 1);
  assert.match(String(row.code), /^\d{4}$/);
  assert.equal(readDraft(db, '71'), null, 'черновик убран');
});

test('отмена не пишет в базу', async () => {
  const db = seed(); const s = spy();
  await handlePartnerUpdate(db, 'T', contact(71, '900000021'), s.deps);
  await handlePartnerUpdate(db, 'T', text(71, '/add'), s.deps);
  await handlePartnerUpdate(db, 'T', text(71, '905550000'), s.deps);
  await handlePartnerUpdate(db, 'T', cb(71, 'cancel'), s.deps);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM referral_sources').get().n, 1);
  assert.equal(readDraft(db, '71'), null);
});

test('кнопка «назад» возвращает на предыдущее поле', async () => {
  const db = seed(); const s = spy();
  await handlePartnerUpdate(db, 'T', contact(71, '900000021'), s.deps);
  await handlePartnerUpdate(db, 'T', text(71, '/add'), s.deps);
  await handlePartnerUpdate(db, 'T', text(71, '905550000'), s.deps);
  assert.equal(readDraft(db, '71').step, 'last_name');
  await handlePartnerUpdate(db, 'T', cb(71, 'back'), s.deps);
  assert.equal(readDraft(db, '71').step, 'phone');
});

// Telegram повторяет callback при плохой связи.
test('повторное нажатие галочки не меняет отметку', async () => {
  const db = seed(); const s = spy();
  await handlePartnerUpdate(db, 'T', contact(72, '901119900'), s.deps);
  db.prepare("INSERT INTO patients (id,full_name) VALUES (1,'Пациент')").run();
  db.prepare("INSERT INTO visits (id,patient_id,visit_date,status,referral_source_id) VALUES (1,1,date('now'),'arrived',500)").run();
  db.prepare("INSERT INTO referral_notifications (visit_id,referral_source_id,chat_id,tg_message_id) VALUES (1,500,'72','1')").run();

  await handlePartnerUpdate(db, 'T', cb(72, 'seen:1'), s.deps);
  const first = db.prepare('SELECT seen_at FROM referral_notifications WHERE visit_id = 1').get().seen_at;
  assert.ok(first);
  await handlePartnerUpdate(db, 'T', cb(72, 'seen:1'), s.deps);
  const second = db.prepare('SELECT seen_at FROM referral_notifications WHERE visit_id = 1').get().seen_at;
  assert.equal(second, first, 'отметка не переписана');
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --experimental-vm-modules --test server/services/telegram/partner/flow.test.js`
Expected: FAIL — cannot find module `./flow.js`

- [ ] **Step 3: Implement**

Create `server/services/telegram/partner/flow.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — разговор бота партнёров.
//
// Тонкая обёртка: вся содержательная логика лежит в wizard.js (чистая),
// identity.js, link.js, draft.js и notify.js. Здесь только Telegram.

import { sendMessage as apiSend, answerCallbackQuery as apiAnswer, callApi } from '../api.js';
import { resolveByPhone } from './identity.js';
import { activePartnerLink, linkChat, touchLink } from './link.js';
import { readDraft, writeDraft, clearDraft, findDuplicate, saveSource } from './draft.js';
import { STEPS, FIRST_STEP, DONE, stepAt, nextKey, prevKey, applyAnswer, skip, summaryLines } from './wizard.js';
import { CB_SEEN } from './notify.js';

export const CB_SKIP = 'skip';
export const CB_BACK = 'back';
export const CB_SAVE = 'save';
export const CB_CANCEL = 'cancel';

const T = {
  hello:      'Здравствуйте! Нажмите кнопку ниже, чтобы подтвердить номер телефона.',
  unknown:    'Этот номер не найден среди сотрудников и партнёров клиники. Обратитесь в клинику.',
  repMenu:    'Вы вошли как медпредставитель.\n\n/add — добавить врача',
  docLinked:  (s) => 'Вы подключены как ' + s.name + ', код ' + (s.code || '—') +
                     '.\n\nКогда от вас придёт пациент, вы получите сообщение.',
  onlyRep:    'Эта команда доступна только медпредставителям.',
  saved:      (r) => 'Врач добавлен: ' + r.name + '\nКод: ' + r.code,
  cancelled:  'Отменено. Ничего не сохранено.',
  dup:        (s) => 'Такой номер уже есть в базе:\n\n' + s.name + ', код ' + (s.code || '—') +
                     (s.specialty ? '\nСпециальность: ' + s.specialty : '') +
                     '\n\nВторую запись создавать не нужно — вознаграждение разделится между ними. ' +
                     'Передайте код в клинику, если карточку нужно дополнить.',
  summary:    'Проверьте и сохраните:',
  askPhone:   'Телефон врача (например 900000011):',
  badPhone:   'Не похоже на номер телефона. Введите 9 цифр, например 900000011.',
};

const contactKeyboard = { keyboard: [[{ text: '📱 Подтвердить номер', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true };

function stepKeyboard(key) {
  const step = stepAt(key);
  const row = [];
  if (step && step.optional) row.push({ text: '⏭ Пропустить', callback_data: CB_SKIP });
  if (key !== FIRST_STEP) row.push({ text: '← Назад', callback_data: CB_BACK });
  row.push({ text: '✖ Отмена', callback_data: CB_CANCEL });
  return { inline_keyboard: [row] };
}
const summaryKeyboard = { inline_keyboard: [[
  { text: '💾 Сохранить', callback_data: CB_SAVE },
  { text: '✖ Отмена',     callback_data: CB_CANCEL },
]] };

const promptFor = (key) => (key === 'phone' ? T.askPhone : (stepAt(key).label + ':'));

async function ask(db, token, chatId, key, data, deps) {
  writeDraft(db, chatId, key, data);
  await deps.send(token, chatId, promptFor(key), { reply_markup: stepKeyboard(key) });
}

async function showSummary(db, token, chatId, data, deps) {
  writeDraft(db, chatId, DONE, data);
  await deps.send(token, chatId, T.summary + '\n\n' + summaryLines(data).join('\n'), { reply_markup: summaryKeyboard });
}

export async function handlePartnerUpdate(db, token, update, deps = {}) {
  const d = {
    send:   deps.send   || apiSend,
    answer: deps.answer || apiAnswer,
    edit:   deps.edit   || ((t, chatId, mid, text, extra = {}) =>
              callApi(t, 'editMessageText', { chat_id: chatId, message_id: mid, text, ...extra })),
  };
  if (update.message) return onMessage(db, token, update.message, d);
  if (update.callback_query) return onCallback(db, token, update.callback_query, d);
}

async function onMessage(db, token, msg, d) {
  const chatId = String(msg.chat && msg.chat.id || '');
  if (!chatId) return;

  if (msg.contact) {
    const identity = resolveByPhone(db, msg.contact.phone_number);
    if (!identity) return void await d.send(token, chatId, T.unknown);
    const from = msg.from || {};
    linkChat(db, chatId, identity, {
      phone: msg.contact.phone_number,
      tgUserId: from.id, tgUsername: from.username,
      tgName: [from.first_name, from.last_name].filter(Boolean).join(' '),
    });
    return void await d.send(token, chatId,
      identity.kind === 'medrep' ? T.repMenu : T.docLinked(identity.source),
      { reply_markup: { remove_keyboard: true } });
  }

  const link = activePartnerLink(db, chatId);
  if (!link) return void await d.send(token, chatId, T.hello, { reply_markup: contactKeyboard });
  touchLink(db, chatId);

  const text = String(msg.text || '').trim();
  const cmd = text.toLowerCase().split('@')[0];

  if (cmd === '/start' || cmd === '/menu' || cmd === '/help') {
    return void await d.send(token, chatId, link.kind === 'medrep' ? T.repMenu : T.docLinked({ name: '', code: '' }));
  }

  if (cmd === '/add') {
    // Врач-партнёр — внешний человек. Без этой проверки он получил бы право
    // заводить получателей вознаграждения.
    if (link.kind !== 'medrep') return void await d.send(token, chatId, T.onlyRep);
    return void await ask(db, token, chatId, FIRST_STEP, {}, d);
  }

  const draft = readDraft(db, chatId);
  if (!draft || draft.step === DONE) return;                       // свободный текст вне мастера игнорируем
  if (link.kind !== 'medrep') return;

  if (draft.step === 'phone') {
    const dup = findDuplicate(db, text);
    if (dup) { clearDraft(db, chatId); return void await d.send(token, chatId, T.dup(dup)); }
    // Телефон обязателен и должен быть настоящим: по нему врач потом подключится.
    const { identityKey } = await import('./identity.js');
    if (!identityKey(text)) return void await d.send(token, chatId, T.badPhone, { reply_markup: stepKeyboard('phone') });
  }

  const data = applyAnswer(draft.data, draft.step, text);
  const step = stepAt(draft.step);
  if (!step.optional && !data[draft.step]) {
    return void await d.send(token, chatId, promptFor(draft.step), { reply_markup: stepKeyboard(draft.step) });
  }

  const next = nextKey(draft.step);
  if (next === DONE) return void await showSummary(db, token, chatId, data, d);
  return void await ask(db, token, chatId, next, data, d);
}

async function onCallback(db, token, cq, d) {
  const chatId = String(cq.message && cq.message.chat && cq.message.chat.id || '');
  const data = String(cq.data || '');
  await d.answer(token, cq.id, '');
  if (!chatId) return;

  if (data.startsWith(CB_SEEN)) return onSeen(db, token, chatId, cq, data.slice(CB_SEEN.length), d);

  const link = activePartnerLink(db, chatId);
  if (!link || link.kind !== 'medrep') return;

  const draft = readDraft(db, chatId);
  if (!draft) return;

  if (data === CB_CANCEL) { clearDraft(db, chatId); return void await d.send(token, chatId, T.cancelled); }

  if (data === CB_SAVE) {
    if (draft.step !== DONE) return;
    const saved = saveSource(db, draft.data, link.user_id);
    clearDraft(db, chatId);
    return void await d.send(token, chatId, T.saved(saved));
  }

  if (data === CB_BACK) {
    const back = draft.step === DONE ? STEPS[STEPS.length - 1].key : prevKey(draft.step);
    return void await ask(db, token, chatId, back, draft.data, d);
  }

  if (data === CB_SKIP) {
    if (draft.step === DONE) return;
    const step = stepAt(draft.step);
    if (!step || !step.optional) return;
    const next = nextKey(draft.step);
    const cleaned = skip(draft.data, draft.step);
    if (next === DONE) return void await showSummary(db, token, chatId, cleaned, d);
    return void await ask(db, token, chatId, next, cleaned, d);
  }
}

// Галочка значит «увидел» — и ничего больше: на деньги и отчёты она не влияет.
// Telegram повторяет callback при плохой связи, поэтому отметка ставится
// только если её ещё не было.
async function onSeen(db, token, chatId, cq, visitId, d) {
  const info = db.prepare(`UPDATE referral_notifications
                              SET seen_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
                            WHERE visit_id = ? AND chat_id = ? AND seen_at IS NULL`)
                 .run(Number(visitId) || 0, chatId);
  if (!info.changes) return;
  const text = String(cq.message && cq.message.text || '');
  try { await d.edit(token, chatId, cq.message.message_id, text + '\n\n✓ отмечено'); }
  catch (e) { console.warn('[partner-bot] не удалось отредактировать сообщение:', (e && e.message) || e); }
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --experimental-vm-modules --test server/services/telegram/partner/flow.test.js`
Expected: PASS, 10 tests.

- [ ] **Step 5: Commit**

```bash
git add server/services/telegram/partner/flow.js server/services/telegram/partner/flow.test.js
git commit -m "feat(partner-bot): conversation — linking, wizard and the seen tick"
```

---

### Task 9: The poll loop

**Files:**
- Create: `server/services/telegram/partner/index.js`
- Create: `server/services/telegram/partner/index.test.js`
- Modify: `server/index.js` (start it beside the patient bot)

**Interfaces:**
- Consumes: `getUpdates`, `TelegramError` from `../api.js`; `getPartnerToken`, `readPartnerRow` from `./settings.js`; `handlePartnerUpdate` from `./flow.js`; `runNotifyScan` from `./notify.js`.
- Produces: `startPartnerBot(db, opts)`, `stopPartnerBot()`, `wakePartnerBot()`, `isPartnerRunning()`, `pollOnce(db, token, deps)`.

- [ ] **Step 1: Write the failing test**

Create `server/services/telegram/partner/index.test.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — цикл опроса второго бота.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../db/connection.js';
import { migrate } from '../../../db/migrate.js';
import { pollOnce, PARTNER_OFFSET_KEY } from './index.js';

const fresh = () => { const db = openDb(':memory:'); migrate(db); return db; };
const offset = (db) => db.prepare('SELECT value FROM telegram_state WHERE key = ?').get(PARTNER_OFFSET_KEY);

// Свой ключ смещения обязателен: общий с пациентским ботом означал бы, что
// один бот проглатывает обновления другого.
test('смещение второго бота хранится отдельно от пациентского', () => {
  assert.notEqual(PARTNER_OFFSET_KEY, 'updates_offset');
});

test('смещение сдвигается до обработки', async () => {
  const db = fresh();
  const updates = [{ update_id: 10, message: { chat: { id: 1 }, text: 'привет' } }];
  await pollOnce(db, 'T', { getUpdates: async () => updates, handle: async () => {}, scan: async () => ({ sent: 0, failed: 0 }) });
  assert.equal(offset(db).value, '11');
});

// Обновление, на котором мы падаем, не должно повторяться вечно и блокировать
// очередь — ровно то же правило, что в пациентском боте.
test('падение на обновлении не останавливает очередь', async () => {
  const db = fresh();
  const seen = [];
  const updates = [
    { update_id: 1, message: { chat: { id: 1 }, text: 'a' } },
    { update_id: 2, message: { chat: { id: 1 }, text: 'b' } },
  ];
  await pollOnce(db, 'T', {
    getUpdates: async () => updates,
    handle: async (db_, t, u) => { seen.push(u.update_id); if (u.update_id === 1) throw new Error('бум'); },
    scan: async () => ({ sent: 0, failed: 0 }),
  });
  assert.deepEqual(seen, [1, 2], 'второе обработано несмотря на падение первого');
  assert.equal(offset(db).value, '3');
});

test('сканер уведомлений вызывается в том же проходе', async () => {
  const db = fresh();
  let scanned = 0;
  await pollOnce(db, 'T', { getUpdates: async () => [], handle: async () => {}, scan: async () => { scanned++; return { sent: 0, failed: 0 }; } });
  assert.equal(scanned, 1);
});

// Сервер клиники не должен падать ни при каких ответах Telegram.
test('ошибка Telegram не выбрасывается наружу', async () => {
  const db = fresh();
  await pollOnce(db, 'T', { getUpdates: async () => { throw new Error('сеть'); }, handle: async () => {}, scan: async () => ({ sent: 0, failed: 0 }) });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --experimental-vm-modules --test server/services/telegram/partner/index.test.js`
Expected: FAIL — cannot find module `./index.js`

- [ ] **Step 3: Implement**

Create `server/services/telegram/partner/index.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — фоновый опросник второго бота.
//
// Отдельный цикл, отдельный токен, отдельное смещение. Пациентский бот
// (../index.js) не знает о нём ничего и не меняется.
//
// Обязательство то же: НИКОГДА не уронить сервер. На этом процессе работает
// регистратура, и недоступный Telegram не имеет права ей помешать.

import { getUpdates, TelegramError } from '../api.js';
import { getPartnerToken, readPartnerRow } from './settings.js';
import { handlePartnerUpdate } from './flow.js';
import { runNotifyScan } from './notify.js';

export const PARTNER_OFFSET_KEY = 'partner_updates_offset';
const POLL_TIMEOUT = 25;
const IDLE_RECHECK_MS = 5000;

let running = false, stopping = false, wakeIdle = null;

function readState(db, key, dflt = '') {
  const r = db.prepare('SELECT value FROM telegram_state WHERE key = ?').get(key);
  return r ? r.value : dflt;
}
function writeState(db, key, value) {
  db.prepare(`INSERT INTO telegram_state (key, value, updated_at)
              VALUES (?,?, strftime('%Y-%m-%dT%H:%M:%SZ','now'))
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .run(key, String(value));
}

function partnerConfig(db) {
  const row = readPartnerRow(db);
  if (!row || !row.enabled) return null;
  let token = '';
  try { token = getPartnerToken(db); }
  catch (e) { console.warn('[partner-bot] токен нечитаем:', e.message); return null; }
  return token ? { token } : null;
}

const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
function idleSleep(ms) {
  return new Promise((resolve) => {
    const t = setTimeout(() => { wakeIdle = null; resolve(); }, ms);
    t.unref?.();
    wakeIdle = () => { clearTimeout(t); wakeIdle = null; resolve(); };
  });
}

export function wakePartnerBot() { if (wakeIdle) wakeIdle(); }
export function isPartnerRunning() { return running; }

// Один проход: забрать обновления, обработать, разослать уведомления.
// Вынесен отдельно, чтобы тест мог прогнать проход без вечного цикла.
export async function pollOnce(db, token, { getUpdates: get = getUpdates, handle = handlePartnerUpdate,
                                            scan = runNotifyScan, pollTimeout = POLL_TIMEOUT } = {}) {
  try {
    const offset = Number(readState(db, PARTNER_OFFSET_KEY, '0')) || 0;
    const updates = await get(token, { offset, timeout: pollTimeout });
    for (const u of updates) {
      // Смещение двигаем ДО обработки: обновление, на котором мы падаем, не
      // должно повторяться вечно и блокировать всю очередь.
      writeState(db, PARTNER_OFFSET_KEY, u.update_id + 1);
      try { await handle(db, token, u); }
      catch (e) { console.warn('[partner-bot] обновление', u.update_id, 'не обработано:', (e && e.message) || e); }
    }
  } catch (e) {
    console.warn('[partner-bot] опрос:', (e && e.message) || e);
    if (e instanceof TelegramError && e.status === 401) return { unauthorized: true };
    return { error: true };
  }

  // Рассылка идёт в ТОМ ЖЕ цикле: отдельный таймер мог бы выстрелить, пока
  // опрос держит соединение, и два потока писали бы в одну очередь.
  try { await scan(db, token); }
  catch (e) { console.warn('[partner-bot] рассылка:', (e && e.message) || e); }
  return {};
}

export function startPartnerBot(db, { pollTimeout = POLL_TIMEOUT } = {}) {
  if (running) return;
  running = true; stopping = false;
  (async () => {
    let backoff = 1000;
    while (!stopping) {
      const cfg = partnerConfig(db);
      if (!cfg) { await idleSleep(IDLE_RECHECK_MS); continue; }
      const r = await pollOnce(db, cfg.token, { pollTimeout });
      if (r.unauthorized) { await sleep(60000); }
      else if (r.error) { await sleep(backoff); backoff = Math.min(backoff * 2, 60000); }
      else backoff = 1000;
    }
    running = false;
    console.log('[partner-bot] опросник остановлен');
  })().catch((e) => {
    console.error('[partner-bot] опросник упал:', (e && e.stack) || e);
    running = false;
  });
  console.log('[partner-bot] опросник запущен');
}

export async function stopPartnerBot() { stopping = true; running = false; if (wakeIdle) wakeIdle(); }
```

- [ ] **Step 4: Start it beside the patient bot**

In `server/index.js`, find the existing `startTelegramBot(db)` call and add directly below it:

```js
// TELEGRAM_PARTNER_BOT_V1 — второй бот (медпредставители и врачи-партнёры)
// живёт своим циклом: у него свой токен и своё смещение, пациентский бот о нём
// не знает. Выключенный в настройках, он просто спит.
startPartnerBot(db);
```

…and add the import beside the existing telegram import:

```js
import { startPartnerBot } from './services/telegram/partner/index.js';
```

- [ ] **Step 5: Run to verify it passes**

Run: `node --experimental-vm-modules --test server/services/telegram/partner/index.test.js`
Expected: PASS, 5 tests.

- [ ] **Step 6: Run the whole suite**

Run: `npm test`
Expected: no new failures.

- [ ] **Step 7: Commit**

```bash
git add server/services/telegram/partner/index.js server/services/telegram/partner/index.test.js server/index.js
git commit -m "feat(partner-bot): poll loop, started beside the patient bot"
```

---

### Task 10: Admin surface — settings block and RPC

**Files:**
- Create: `server/services/rpc/partner-bot.js`
- Create: `server/services/rpc/partner-bot.test.js`
- Modify: `server/services/rpc/index.js` (register two RPCs)
- Modify: `public/js/admin/views/telegram-settings.js` (token block)

**Interfaces:**
- Consumes: `publicPartnerSettings`, `savePartnerSettings`, `recordPartnerCheck`, `getPartnerToken` from `../telegram/partner/settings.js`; `getMe` from `../telegram/api.js`; `hasAnyRole` from `../roles.js`; `wakePartnerBot` from `../telegram/partner/index.js`.
- Produces: RPCs `partner_bot_settings_get`, `partner_bot_settings_save`.

- [ ] **Step 1: Write the failing test**

Create `server/services/rpc/partner-bot.test.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — RPC настроек второго бота.

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { partnerBotSettingsGet, partnerBotSettingsSave } from './partner-bot.js';

const TOKEN = '123456789:TESTONLYAAAA_fake_not_a_real_token';
const admin = { id: 1, role: 'admin' };
const registrar = { id: 2, role: 'registrar' };
function ctx() {
  const db = openDb(':memory:'); migrate(db);
  const keyPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pbot-rpc-')), 'key');
  return { db, keyPath };
}

// Токен бота — секрет уровня «кто угодно может писать от имени клиники».
test('настройки второго бота — только для админа', () => {
  const { db, keyPath } = ctx();
  assert.throws(() => partnerBotSettingsGet(db, {}, registrar), (e) => e.status === 403);
  assert.throws(() => partnerBotSettingsSave(db, { enabled: 1, bot_token: TOKEN }, registrar, { keyPath }),
    (e) => e.status === 403);
});

test('админ сохраняет и читает настройки, токен наружу не уходит', () => {
  const { db, keyPath } = ctx();
  partnerBotSettingsSave(db, { enabled: 1, bot_token: TOKEN }, admin, { keyPath, verify: false });
  const got = partnerBotSettingsGet(db, {}, admin);
  assert.equal(got.enabled, 1);
  assert.ok(!JSON.stringify(got).includes(TOKEN));
  assert.ok(got.bot_token_hint);
});

test('мусорный токен отвергается с 400', () => {
  const { db, keyPath } = ctx();
  assert.throws(() => partnerBotSettingsSave(db, { enabled: 1, bot_token: 'мусор' }, admin, { keyPath, verify: false }),
    (e) => e.status === 400);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --experimental-vm-modules --test server/services/rpc/partner-bot.test.js`
Expected: FAIL — cannot find module `./partner-bot.js`

- [ ] **Step 3: Implement**

Create `server/services/rpc/partner-bot.js`:

```js
// TELEGRAM_PARTNER_BOT_V1 — RPC настроек бота партнёров.
//
// Почему RPC, а не /api/db: токен бота не должен проходить через общий
// табличный доступ — он секрет, и таблица намеренно не объявлена в
// schema-registry. Ровно по той же причине это сделано у пациентского бота.

import { publicPartnerSettings, savePartnerSettings, recordPartnerCheck, getPartnerToken, PartnerSettingsError } from '../telegram/partner/settings.js';
import { getMe } from '../telegram/api.js';
import { hasAnyRole } from '../roles.js';
import { wakePartnerBot } from '../telegram/partner/index.js';

class RpcError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}
function requireAdmin(user) {
  if (!hasAnyRole(user, ['admin'])) throw new RpcError('Только администратор', 403);
}

export function partnerBotSettingsGet(db, args, user) {
  requireAdmin(user);
  return publicPartnerSettings(db);
}

export function partnerBotSettingsSave(db, args, user, { keyPath, verify = true } = {}) {
  requireAdmin(user);
  try {
    savePartnerSettings(db, args, user && user.id, { keyPath });
  } catch (e) {
    if (e instanceof PartnerSettingsError) throw new RpcError(e.message, e.status);
    throw e;
  }

  // Проверяем связь сразу: иначе администратор сохраняет токен и остаётся
  // гадать, работает ли бот, до первого сообщения от живого человека.
  if (verify) {
    const token = getPartnerToken(db, { keyPath });
    if (token) {
      getMe(token)
        .then((me) => recordPartnerCheck(db, { ok: true, username: me && me.username, id: me && String(me.id) }))
        .catch((e) => recordPartnerCheck(db, { ok: false, error: (e && e.message) || String(e) }));
    }
  }

  // Будим опросник: без этого администратор сохранил бы токен и ждал до пяти
  // секунд, решив, что бот не работает.
  try { wakePartnerBot(); } catch { /* опросник ещё не запущен */ }
  return publicPartnerSettings(db);
}
```

- [ ] **Step 4: Register the RPCs**

In `server/services/rpc/index.js`, beside the existing `telegram_settings_*` entries (around line 149):

```js
  partner_bot_settings_get:       (db, args, user) => partnerBotSettingsGet(db, args, user),
  partner_bot_settings_save:      (db, args, user) => partnerBotSettingsSave(db, args, user),
```

…with the import at the top:

```js
import { partnerBotSettingsGet, partnerBotSettingsSave } from './partner-bot.js';
```

- [ ] **Step 5: Add the settings block to the admin screen**

In `public/js/admin/views/telegram-settings.js`, add a second card below the existing bot card. Follow the existing card's markup exactly; it needs: a token input (`type="password"`, placeholder `bot_token_hint` when set), an «Включить» checkbox bound to `enabled`, a Save button calling `supabase.rpc('partner_bot_settings_save', { enabled, bot_token })`, and a status line rendering `last_check_status` / `last_check_error`. Load current values with `supabase.rpc('partner_bot_settings_get')` on render.

Card heading: **«Бот партнёров (медпредставители и врачи)»**, with the sub-line:

```
Отдельный бот. Медпредставитель заводит врачей, врач-партнёр узнаёт о своих пациентах.
Пациентский бот выше работает независимо.
```

- [ ] **Step 6: Run to verify it passes**

Run: `node --experimental-vm-modules --test server/services/rpc/partner-bot.test.js`
Expected: PASS, 3 tests.

- [ ] **Step 7: Run the whole suite**

Run: `npm test`
Expected: no new failures.

- [ ] **Step 8: Manual check in the running app**

Open `http://192.168.100.10:8000/admin` → Настройки → Telegram. Confirm the new card renders, saving a bad token shows an error, and the patient bot's card is unchanged.

- [ ] **Step 9: Commit**

```bash
git add server/services/rpc/partner-bot.js server/services/rpc/partner-bot.test.js \
        server/services/rpc/index.js public/js/admin/views/telegram-settings.js
git commit -m "feat(partner-bot): admin settings card and RPCs for the partner bot"
```

---

## Self-Review

**Spec coverage.** Every spec section maps to a task: architecture → 9; data model → 1; representative flow → 5, 6, 8; doctor flow → 3, 4, 7, 8; errors → 7, 9; admin → 10; tests → throughout.

Two deviations from the spec, both deliberate and both recorded here:

1. **A fourth table, `telegram_partner_drafts`.** The spec named three. A ten-field wizard needs somewhere to keep a half-finished entry, and memory would lose it on restart — a representative standing in a doctor's office would have to start over. Added in Task 1.

2. **Phone is required, not just the name.** The spec said name was the only required field. But a referral source without a phone can never link the bot (linking *is* phone matching), so such a doctor could never receive the notifications this feature exists to deliver — and duplicate detection would have nothing to check. Recorded in `wizard.js`'s comment and Task 5's test.

**Update the spec to match before starting Task 1**, so the two documents don't disagree.

**Placeholder scan.** No TBD/TODO. Task 10 Step 5 describes the settings card in prose rather than code — deliberate: it must match the existing card's markup, which the implementer will have open. Every other step carries real code.

**Type consistency.** Checked across tasks: `identityKey`/`resolveByPhone` (3) are used unchanged in 4, 6, 8. `activePartnerLink`/`linkChat`/`markBlocked`/`touchLink` (4) match their uses in 7 and 8. `readDraft`/`writeDraft`/`clearDraft`/`findDuplicate`/`saveSource` (6) match 8. `STEPS`/`FIRST_STEP`/`DONE`/`stepAt`/`nextKey`/`prevKey`/`applyAnswer`/`skip`/`summaryLines`/`toSourceRow` (5) match 6 and 8. `CB_SEEN` is defined once in `notify.js` and imported by `flow.js` — not redeclared.

## Verification before calling this done

- `npm test` green, including the four role-list mirrors from Task 1.
- The patient bot still answers: its files are untouched, and `git diff --stat` on `server/services/telegram/*.js` (excluding `partner/`) must be empty.
- A real end-to-end pass with a real token: create a bot via @BotFather, save the token, link a test representative, enter a doctor, then link that doctor and confirm a notification arrives with a working tick.
