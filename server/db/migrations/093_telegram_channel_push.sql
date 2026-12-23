-- TELEGRAM_CHANNEL_PUSH_V1 — публикация в Telegram-канал клиники.
--
-- Это НЕ рассылка (broadcast.js): та пишет каждому пациенту, который сам
-- открыл бота, по сообщению на человека и с оглядкой на лимиты Telegram.
-- Здесь адресат один — канал, — поэтому ни аудитории, ни троттлинга нет, и
-- делить с рассылкой код было бы натяжкой: совпадает только слово «отправить».

ALTER TABLE telegram_settings ADD COLUMN push_chat_id TEXT;

-- История публикаций. Нужна не для красоты: отправка в канал необратима, и
-- без журнала невозможно ответить «мы это уже постили?» — а постить дважды
-- одно и то же в публичный канал стыдно.
CREATE TABLE IF NOT EXISTS telegram_pushes (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id       TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('text','photo','document')),
  text          TEXT NOT NULL DEFAULT '',
  file_path     TEXT,
  status        TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','error')),
  error         TEXT,
  tg_message_id TEXT,
  sent_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  sent_by       INTEGER REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_telegram_pushes_sent_at ON telegram_pushes(sent_at DESC);
