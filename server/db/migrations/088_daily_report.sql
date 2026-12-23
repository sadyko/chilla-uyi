-- DAILY_REPORT_V1 — ежедневный отчёт в Telegram-группу.
--
-- Владелец хочет видеть итог дня в группе, а не открывать отчёты. Бот у
-- клиники уже есть (telegram_settings), поэтому отдельного бота не заводим:
-- нужен только адрес группы, время и отметка «за какой день уже отправляли».
--
-- ГРУППА ОТДЕЛЬНАЯ от заявок с сайта (website_settings.notify.telegram_chat_id).
-- Это не дублирование настройки, а разные читатели: заявки разбирает
-- регистратура, выручку смотрит руководство, и смешивать их в одном чате
-- значит показать кассовые итоги всем, кто отвечает на заявки.
--
-- last_sent_day хранит МЕСТНУЮ дату (YYYY-MM-DD), а не отметку времени: вопрос,
-- на который она отвечает, — «за сегодня уже слали?». С отметкой времени
-- пришлось бы каждый раз переводить её в местный день, и перезапуск сервера
-- в 20:05 слал бы отчёт второй раз.
ALTER TABLE telegram_settings ADD COLUMN daily_report_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE telegram_settings ADD COLUMN daily_report_chat_id TEXT NOT NULL DEFAULT '';
ALTER TABLE telegram_settings ADD COLUMN daily_report_hour INTEGER NOT NULL DEFAULT 20;
ALTER TABLE telegram_settings ADD COLUMN daily_report_last_day TEXT NOT NULL DEFAULT '';
