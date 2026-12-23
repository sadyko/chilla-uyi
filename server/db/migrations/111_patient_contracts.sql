-- PATIENT_CONTRACTS_V1 — договоры пациента (вкладка «Договоры» карты пациента).
--
-- До этого договор только печатался из вкладки «Документы» с сегодняшней датой
-- и пустыми сроком и стоимостью (PATIENT_CONTRACT_V1). Подписанный договор —
-- событие: у него своя дата (день подписания), срок оказания услуг, стоимость
-- и те паспортные данные, с которыми его подписали. Повторная печать должна
-- выдать тот же документ, а не «сегодняшний», поэтому всё это хранится здесь.
--
-- Данные заказчика — снимок на день подписания (карту потом могут править).
-- contract_no — сквозной номер по клинике, как в журнале договоров.
CREATE TABLE patient_contracts (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id         INTEGER NOT NULL REFERENCES patients(id),
  contract_no        INTEGER NOT NULL UNIQUE,
  signed_at          TEXT NOT NULL,
  period_from        TEXT,
  period_to          TEXT,
  amount             REAL,
  full_name          TEXT NOT NULL DEFAULT '',
  passport_number    TEXT NOT NULL DEFAULT '',
  passport_issued_by TEXT NOT NULL DEFAULT '',
  national_id        TEXT NOT NULL DEFAULT '',
  address            TEXT NOT NULL DEFAULT '',
  phone              TEXT NOT NULL DEFAULT '',
  created_by         INTEGER REFERENCES users(id),
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_patient_contracts_patient ON patient_contracts(patient_id);
