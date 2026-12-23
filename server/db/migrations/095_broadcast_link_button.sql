-- TELEGRAM_PUSH_LINK_V1 — кнопка со ссылкой под сообщением рассылки.
--
-- Текст со ссылкой внутри Telegram тоже сделает кликабельной, но кнопка
-- заметно лучше работает: она одна, крупная и подписана действием
-- («Записаться»), а не теряется в середине абзаца.
ALTER TABLE telegram_broadcasts ADD COLUMN link_url  TEXT;
ALTER TABLE telegram_broadcasts ADD COLUMN link_text TEXT;
