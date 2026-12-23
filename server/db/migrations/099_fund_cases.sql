-- server/db/migrations/099_fund_cases.sql
-- FUND_CASES_V1 — «Фонды»: случаи пациентов, лечение которых оплачивает фонд
-- (государственное страхование, VAQF, «Saxovat va ko'mak»). Один случай = одно
-- направление (Yo'llanma). Счета и плательщики здесь НЕ участвуют — это воронка.

CREATE TABLE fund_cases (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id  INTEGER NOT NULL REFERENCES patients(id),
  fund        TEXT NOT NULL CHECK (fund IN ('gov_insurance','vaqf','saxovat')),
  stage       TEXT NOT NULL DEFAULT 'new'
              CHECK (stage IN ('new','collecting','ready','treatment','done','rejected')),
  note        TEXT NOT NULL DEFAULT '',
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_fund_cases_patient ON fund_cases(patient_id);
CREATE INDEX idx_fund_cases_stage   ON fund_cases(stage);

-- Один ТЕКУЩИЙ файл на слот (replaced_at IS NULL). Замена ставит replaced_at
-- старой строке; строки и файлы не удаляются — это история случая.
CREATE TABLE fund_case_documents (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id      INTEGER NOT NULL REFERENCES fund_cases(id),
  doc_key      TEXT NOT NULL,
  file_name    TEXT NOT NULL,
  file_path    TEXT NOT NULL,
  file_size    INTEGER,
  content_type TEXT,
  replaced_at  TEXT,
  created_by   INTEGER REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_fund_case_docs_case ON fund_case_documents(case_id, doc_key);

CREATE TABLE fund_case_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id    INTEGER NOT NULL REFERENCES fund_cases(id),
  kind       TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '',
  user_id    INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_fund_case_events_case ON fund_case_events(case_id);

-- Роль без строки здесь не видит ни одного раздела — грант едет вместе с ролью
-- (тот же приём, что 059_callcenter_role.sql). INSERT OR IGNORE — повторный
-- прогон ничего не ломает.
INSERT OR IGNORE INTO role_permissions (role, permissions) VALUES
 ('fund_manager', '{"sections":["funds"],"levels":{"funds":"admin"}}');
