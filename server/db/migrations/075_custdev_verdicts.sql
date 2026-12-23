-- CUSTDEV_VERDICT_V1 — оценка становится тройной, а статус — вычисляемым.
--
-- В первой версии (миграция 074) оценки были числом 1..5. По живому раздел так и
-- не пошёл: обзвонщик не спрашивает «оцените кассу от одного до пяти», он
-- спрашивает «всё ли устроило». Пять делений давали ложную точность, между
-- «четыре» и «пять» никто не различал, а колонку доски оператор всё равно
-- выбирал руками — то есть один и тот же вывод делался дважды и мог разойтись.
--
-- Теперь по каждой службе ровно три ответа: доволен / не доволен / не применимо
-- («не применимо» — это лаборатория без врача или визит, где кассы не было), а
-- КОЛОНКА ДОСКИ считается из них: все довольны → «Доволен», все недовольны →
-- «Недоволен», вперемешку → «Частично доволен». Руками остаётся только
-- «Не дозвонились» — это не оценка, а отсутствие разговора.
--
-- Таблица пересоздаётся, а не правится ALTER-ом: SQLite не умеет менять тип
-- столбца и добавлять CHECK. Строки переносятся; на боевой базе их ноль (раздел
-- живёт первый день), перенос числовых оценок сделан на случай тестовых баз:
-- 4–5 читаются как «доволен», всё остальное — как «не доволен».
CREATE TABLE custdev_calls_new (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id     INTEGER NOT NULL REFERENCES patients(id),
  paid_day       TEXT    NOT NULL,
  status         TEXT    NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','unreachable','happy','partial','unhappy')),
  -- 'yes' | 'no' | 'na'. NULL — «ещё не спрашивали».
  rate_registry  TEXT CHECK (rate_registry IN ('yes','no','na')),
  rate_cashier   TEXT CHECK (rate_cashier  IN ('yes','no','na')),
  rate_doctor    TEXT CHECK (rate_doctor   IN ('yes','no','na')),
  comment        TEXT,
  called_at      TEXT,
  called_by      INTEGER REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE (patient_id, paid_day)
);

INSERT INTO custdev_calls_new
  (id, patient_id, paid_day, status, rate_registry, rate_cashier, rate_doctor,
   comment, called_at, called_by, created_at, updated_at)
SELECT id, patient_id, paid_day, status,
       CASE WHEN rate_registry IS NULL THEN NULL WHEN rate_registry >= 4 THEN 'yes' ELSE 'no' END,
       CASE WHEN rate_cashier  IS NULL THEN NULL WHEN rate_cashier  >= 4 THEN 'yes' ELSE 'no' END,
       CASE WHEN rate_doctor   IS NULL THEN NULL WHEN rate_doctor   >= 4 THEN 'yes' ELSE 'no' END,
       comment, called_at, called_by, created_at, updated_at
  FROM custdev_calls;

DROP TABLE custdev_calls;
ALTER TABLE custdev_calls_new RENAME TO custdev_calls;
CREATE INDEX IF NOT EXISTS idx_custdev_day ON custdev_calls(paid_day);
