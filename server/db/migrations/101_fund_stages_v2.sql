-- FUND_STAGES_V2 — этапы «Фондов» по просьбе владельца:
--   treatment («На лечении»)  -> hospitalized («Госпитализация»)
--   новый этап                -> discharged   («Выписан»), после госпитализации
--   done      («Завершено»)   -> sent         («Отправлено в фонд»)
-- Ключи переименованы вместе с подписями: пересборка таблицы нужна в любом
-- случае (SQLite не меняет CHECK), а код не должен называть «treatment» этап,
-- который теперь значит госпитализацию.
--
-- ПОРЯДОК ВАЖЕН. На fund_cases ссылаются документы и история, а сервер
-- работает с foreign_keys = ON. Приём «создать _v2, скопировать, удалить
-- старую, переименовать» здесь роняет запуск сервера: DROP оставляет детей
-- без родителя, и счётчик нарушений, отложенных до коммита, не гасится —
-- строки в _v2 вставлены ДО удаления и под другим именем. Поэтому:
-- копия в сторону -> DROP -> CREATE под ИТОГОВЫМ именем -> вставка обратно.
-- Вставка родителей с теми же id гасит отложенные нарушения, и к коммиту
-- ссылок без родителя не остаётся. (RENAME старой таблицы тоже не годится:
-- при выключенном legacy_alter_table он переписал бы ссылки детей на неё.)
PRAGMA defer_foreign_keys = ON;

CREATE TABLE fund_cases_copy AS SELECT * FROM fund_cases;

DROP TABLE fund_cases;

CREATE TABLE fund_cases (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id  INTEGER NOT NULL REFERENCES patients(id),
  fund        TEXT NOT NULL CHECK (fund IN ('gov_insurance','vaqf','saxovat')),
  stage       TEXT NOT NULL DEFAULT 'new'
              CHECK (stage IN ('new','collecting','ready','hospitalized','discharged','sent','rejected')),
  note        TEXT NOT NULL DEFAULT '',
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

INSERT INTO fund_cases (id, patient_id, fund, stage, note, created_by, created_at, updated_at)
SELECT id, patient_id, fund,
       CASE stage WHEN 'treatment' THEN 'hospitalized' WHEN 'done' THEN 'sent' ELSE stage END,
       note, created_by, created_at, updated_at
  FROM fund_cases_copy;

DROP TABLE fund_cases_copy;
CREATE INDEX idx_fund_cases_patient ON fund_cases(patient_id);
CREATE INDEX idx_fund_cases_stage   ON fund_cases(stage);

-- История этапов хранит ключи («treatment → done»): переписываем их, иначе
-- окно случая показало бы сырые старые ключи вместо подписей.
UPDATE fund_case_events
   SET detail = trim(replace(replace(' ' || detail || ' ', ' treatment ', ' hospitalized '), ' done ', ' sent '))
 WHERE kind = 'stage';
