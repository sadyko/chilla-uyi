-- PATIENT_PASSPORT_V1 — паспорт пациента в карте: серия и номер, кем и когда выдан.
--
-- Договор на оказание платных услуг (печатается из вкладки «Документы» карты
-- пациента, shared/contract-print.js) заполняется паспортными данными. До этого
-- поле «Паспорт / документ №» в регистрации было, а колонки под него не было:
-- слой записи молча выбрасывал значение (см. routes/data-transfer.test.js,
-- «ghost column»). ПИНФЛ по-прежнему лежит в national_id.
--
-- Пустая строка, а не NULL — как у остальных текстовых полей карты: «паспорта
-- нет» и «не вводили» здесь одно и то же, и договор печатает линию для руки.
ALTER TABLE patients ADD COLUMN passport_number TEXT NOT NULL DEFAULT '';
ALTER TABLE patients ADD COLUMN passport_issued_by TEXT NOT NULL DEFAULT '';
