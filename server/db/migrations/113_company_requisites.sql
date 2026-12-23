-- COMPANY_REQUISITES_V1 — реквизиты компании для договора с пациентом.
--
-- Договор на оказание платных услуг (shared/contract-print.js) печатает
-- юридическое название клиники, ИНН, расчётный счёт, банк, код банка и
-- директора. Раньше они были вписаны прямо в код договора; теперь их вводят
-- один раз в «Настройки → Компания», а адрес и телефон берутся из тех же
-- address / phone, что и на бланках. Чего не ввели, договор печатает линией
-- для руки.
--
-- Директор хранится в двух формах: director — для подписи («Иванова А.А.»),
-- director_genitive — для «в лице директора …» («Ивановой А.А.»). Склонять
-- фамилию программой ненадёжно, поэтому вторую форму вводит человек.
--
-- Только добавление колонок (docs/RELEASING.md §3): пустая строка по
-- умолчанию, так что INSERT и UPDATE предыдущей версии работают как раньше.
-- Читают реквизиты только сотрудники после входа (/api/db, schema-registry);
-- get_clinic_by_slug, который отвечает до входа, их не отдаёт.
ALTER TABLE doc_settings ADD COLUMN legal_name TEXT NOT NULL DEFAULT '';
ALTER TABLE doc_settings ADD COLUMN tax_id TEXT NOT NULL DEFAULT '';
ALTER TABLE doc_settings ADD COLUMN bank_account TEXT NOT NULL DEFAULT '';
ALTER TABLE doc_settings ADD COLUMN bank_name TEXT NOT NULL DEFAULT '';
ALTER TABLE doc_settings ADD COLUMN bank_code TEXT NOT NULL DEFAULT '';
ALTER TABLE doc_settings ADD COLUMN director TEXT NOT NULL DEFAULT '';
ALTER TABLE doc_settings ADD COLUMN director_genitive TEXT NOT NULL DEFAULT '';
