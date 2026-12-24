-- FIN_SHIFT_V1 — сверка смен в «Финансы → Сверка смен».
--
-- Финансист пересчитывает кассу при кассире: посчитанные сумы и доллары,
-- подтверждённые карта, эквайринг и перечисление, остаток на размен. Сверка
-- проводит деньги смены в операции (fin_entries, kind='shift').
--
-- Только добавления (docs/RELEASING.md §3). Предыдущая версия этих колонок не
-- знает: она читает opening_float (перенесённый остаток для неё — обычный
-- старт смены), counted_amount и article, которые новая версия продолжает
-- заполнять. Смена, закрытая ею (после отката), остаётся с recon_status NULL —
-- новая версия считает такую смену ждущей сверки.
--
-- recon_status: NULL / 'pending' — закрыта, ждёт сверки; 'confirmed' — сверена
-- (в том числе пустая смена — сверена автоматически, reconciled_by пуст).
-- carry_uzs — сумы, оставленные в ящике на размен: старт следующей смены этого
-- кассира; carried_to_shift_id — какая смена их получила.
-- Уже закрытые смены остаются с NULL: «Сверка смен» показывает смены от даты
-- начала учёта, а она позже них.
ALTER TABLE cash_shifts ADD COLUMN recon_status TEXT CHECK (recon_status IN ('pending', 'confirmed'));
ALTER TABLE cash_shifts ADD COLUMN counted_usd REAL;
ALTER TABLE cash_shifts ADD COLUMN over_short_usd REAL;
ALTER TABLE cash_shifts ADD COLUMN card_amount REAL;
ALTER TABLE cash_shifts ADD COLUMN acquiring_amount REAL;
ALTER TABLE cash_shifts ADD COLUMN transfer_amount REAL;
ALTER TABLE cash_shifts ADD COLUMN carry_uzs REAL NOT NULL DEFAULT 0;
ALTER TABLE cash_shifts ADD COLUMN carried_to_shift_id INTEGER REFERENCES cash_shifts(id);
ALTER TABLE cash_shifts ADD COLUMN reconciled_by INTEGER REFERENCES users(id);
ALTER TABLE cash_shifts ADD COLUMN reconciled_at TEXT;
ALTER TABLE cash_shifts ADD COLUMN recon_note TEXT NOT NULL DEFAULT '';

-- Список «Сверка смен» и сверка читают оплаты каждой смены (payments.shift_id) и
-- узнают счёт депозита по номеру (patient_deposits.deposit_number): без индексов
-- тысяча смен читалась бы секундами. Отчёты «Финансов» читают так же.
CREATE INDEX IF NOT EXISTS idx_payments_shift ON payments(shift_id);
CREATE INDEX IF NOT EXISTS idx_patient_deposits_number ON patient_deposits(deposit_number);
