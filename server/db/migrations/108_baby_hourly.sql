-- BABY_HOURLY_V1 — почасовой лист наблюдения ребёнка.
--
-- Когда у ребёнка есть проблемы, сестра ведёт по нему бумажный лист «по часам»:
-- столбцы — часы суток (8 … 24, 1 … 7), строки — вес, кормление грудью и смесью,
-- температура, билирубин, моча, стул, купание, смена памперса, фотолампа.
-- Здесь то же самое: одна запись на госпитализацию, день и час.
--
-- obs_date и hour — НАСТОЯЩИЕ календарный день клиники и час на часах (0–23), а
-- не «день листа». Лист показывает сутки с 08:00 до 07:00 следующего утра, но
-- это раскладка экрана: 01:00 седьмого числа хранится как 7-е, час 1.
--
-- data — JSON с показателями часа. Состав строк описан в
-- public/js/shared/baby-hourly.js и проверяется сервером; у колонки нет своего
-- списка полей, чтобы новая строка на бумаге не требовала правки базы.
CREATE TABLE baby_hourly_obs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  admission_id INTEGER NOT NULL REFERENCES admissions(id),
  obs_date     TEXT NOT NULL,
  hour         INTEGER NOT NULL CHECK (hour BETWEEN 0 AND 23),
  data         TEXT NOT NULL DEFAULT '{}',
  recorded_by  INTEGER REFERENCES users(id),
  recorded_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE (admission_id, obs_date, hour)
);
