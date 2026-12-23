-- SURGICAL_RATE_V1 — хирургическое проживание по единому тарифу.
--
-- Клиника берёт с хирургического пациента одну и ту же цену за сутки, в какой
-- бы палате он ни лежал: цена палаты для него не действует. Терапевтические
-- поступления считаются по-прежнему — по палате.
--
-- Тариф хранится НАСТРОЙКОЙ, а не константой в коде: цены меняются, и менять
-- их должна клиника, а не программист. Одна строка (id = 1) — тот же приём,
-- что у telegram_settings и doc_settings.
--
-- Ноль значит «тариф не задан»: тогда хирургическое поступление считается по
-- палате, как и раньше. Так включение функции — это ввод цены, а не отдельный
-- переключатель, про который забывают.
CREATE TABLE IF NOT EXISTS inpatient_settings (
  id                       INTEGER PRIMARY KEY CHECK (id = 1),
  surgical_price_per_day   REAL NOT NULL DEFAULT 0,
  surgical_price_per_hour  REAL NOT NULL DEFAULT 0,
  updated_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
INSERT OR IGNORE INTO inpatient_settings (id) VALUES (1);
