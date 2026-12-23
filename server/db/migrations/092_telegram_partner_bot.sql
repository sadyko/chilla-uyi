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

-- Незаконченный ввод врача. Живёт в базе, а не в памяти процесса:
-- медпредставитель заполняет десять полей стоя в чужом кабинете, и перезапуск
-- сервера не должен заставлять его начинать заново.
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
