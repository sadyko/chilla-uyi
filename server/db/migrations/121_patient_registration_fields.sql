-- EASYMED_REVIEW clinical-visits-queue-5 — поля формы регистрации, которым не было
-- колонок.
--
-- Форма «Создать пациента» (public/js/admin/views/registration.js) собирает
-- доп. телефон, язык, страну/регион/район, махаллю, категорию пациента,
-- предупреждение о поведении, резидентство и согласие на Telegram-бота. Колонок
-- под них в patients не было, а слой записи молча выбрасывает неизвестные ключи:
-- сохранение отвечало «Пациент сохранён», и всё это пропадало. Предупреждение о
-- поведении, которое форма обещает показывать каждому сотруднику, не видел никто.
--
-- Только добавление (docs/RELEASING.md §3): колонки допускают NULL и не имеют
-- значения по умолчанию, ни CHECK, ни триггеров. 1.2.0 после отката их не знает
-- и не пишет — её вставки идут со своим списком колонок, и NULL им не мешает.
-- citizenship — переключатель «Резидент РУз / Нерезидент» ('resident' |
-- 'nonresident'); национальность по-прежнему в nationality.
-- telegram_opt_in — пациент согласен на уведомления бота (1). Приглашение
-- форма не отправляет: пациент подключается сам, поделившись номером в боте.
ALTER TABLE patients ADD COLUMN phone_secondary TEXT;
ALTER TABLE patients ADD COLUMN language TEXT;
ALTER TABLE patients ADD COLUMN country TEXT;
ALTER TABLE patients ADD COLUMN region TEXT;
ALTER TABLE patients ADD COLUMN district TEXT;
ALTER TABLE patients ADD COLUMN mahalla TEXT;
ALTER TABLE patients ADD COLUMN patient_category TEXT;
ALTER TABLE patients ADD COLUMN behavior_note TEXT;
ALTER TABLE patients ADD COLUMN citizenship TEXT;
ALTER TABLE patients ADD COLUMN telegram_opt_in INTEGER;
