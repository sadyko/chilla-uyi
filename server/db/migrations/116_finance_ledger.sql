-- FIN_LEDGER_V1 / PAYROLL_V1 — деньги клиники: места (Касса, Карта, Банк),
-- статьи, операции, зарплата по месяцам.
--
-- Только добавления (docs/RELEASING.md §3): предыдущая версия читает
-- cash_movements.article и пишет строки без category_id и сотрудников без
-- salary_currency — обе колонки это допускают. Новые таблицы — только для RPC,
-- в schema-registry.js их нет (как fx_rates): через /api/db они недоступны.

-- 1. Дата начала учёта. Одна строка; start_day пуст, пока финансист его не задал.
CREATE TABLE fin_settings (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  start_day TEXT
);
INSERT INTO fin_settings (id) VALUES (1);

-- 2. Статьи. Строка отчёта (report_line) решает, куда статья идёт в финансовом
--    результате; 'none' — только в движении денег. till_in / till_out — статья в
--    списке кассира «Внести» / «Изъять». system_code — статья, которую программа
--    находит сама (её нельзя отключить, строку и код не меняют; имя меняют).
--    internal — деньги только переходят между ящиком кассира и остальной Кассой:
--    ни операцией, ни расходом они не становятся.
--    Имя уникально (без учёта регистра — проверяет RPC: lower() SQLite кириллицу
--    не понижает).
CREATE TABLE fin_categories (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  report_line TEXT NOT NULL CHECK (report_line IN ('other_income','vat','cost','admin','finance','profit_tax','none')),
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  till_in     INTEGER NOT NULL DEFAULT 0 CHECK (till_in IN (0,1)),
  till_out    INTEGER NOT NULL DEFAULT 0 CHECK (till_out IN (0,1)),
  system_code TEXT UNIQUE,
  internal    INTEGER NOT NULL DEFAULT 0 CHECK (internal IN (0,1)),
  note        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE UNIQUE INDEX idx_fin_categories_name ON fin_categories(name);

-- id задан явно и навсегда: server/services/finance/till-map.js переводит старые
-- тексты статей кассы в эти id (имя статьи можно переименовать, id — нет).
INSERT INTO fin_categories (id, name, report_line, active, till_in, till_out, note) VALUES
 ( 1, 'Пополнение уставного фонда',        'none',         1, 0, 0, ''),
 ( 2, 'Дивиденды к выплате',               'none',         1, 0, 0, ''),
 ( 3, 'Аренда помещения (фотограф)',       'other_income', 1, 1, 0, ''),
 ( 4, 'Аренда помещения (косметолог)',     'other_income', 1, 1, 0, ''),
 ( 5, 'Спонсорская помощь',                'other_income', 1, 1, 0, ''),
 ( 6, 'Продажа ТМЦ / имущества',           'other_income', 1, 1, 0, ''),
 ( 7, 'Поступление от партнёра',           'other_income', 1, 1, 0, ''),
 ( 8, 'Прочие поступления',                'other_income', 1, 1, 0, ''),
 ( 9, 'Торговая выручка',                  'other_income', 0, 0, 0, 'Оплаты пациентов EasyMed записывает сам — не вводите их здесь'),
 (10, 'Перечисление (приход)',             'other_income', 0, 0, 0, 'Оплаты пациентов EasyMed записывает сам — не вводите их здесь'),
 (11, 'НДС',                               'vat',          1, 0, 0, ''),
 (12, 'Расходные материалы (специалисты)', 'cost',         1, 0, 0, ''),
 (13, 'НДФЛ',                              'admin',        1, 0, 0, ''),
 (14, 'ЕСП',                               'admin',        1, 0, 0, ''),
 (15, 'ИНПС',                              'admin',        1, 0, 0, ''),
 (16, 'Коммунальные услуги',               'admin',        1, 0, 1, ''),
 (17, 'Аренда',                            'admin',        1, 0, 1, ''),
 (18, 'Услуги связи',                      'admin',        1, 0, 0, ''),
 (19, 'Питание',                           'admin',        1, 0, 0, ''),
 (20, 'Благоустройство здания',            'admin',        1, 0, 0, ''),
 (21, 'Хозяйственные товары',              'admin',        1, 0, 1, ''),
 (22, 'Услуги кассовых аппаратов',         'admin',        1, 0, 0, ''),
 (23, 'Отдел продаж',                      'admin',        1, 0, 0, ''),
 (24, 'Канцтовары',                        'admin',        1, 0, 1, ''),
 (25, 'Реклама',                           'admin',        1, 0, 0, ''),
 (26, 'Прочие расходы',                    'admin',        1, 0, 1, ''),
 (27, 'Медицинские расходники',            'admin',        1, 0, 1, ''),
 (28, 'Ремонт техники',                    'admin',        1, 0, 0, ''),
 (29, 'Услуги косметолога',                'admin',        1, 0, 0, ''),
 (30, 'Анализ лабораторный',               'admin',        1, 0, 0, ''),
 (31, 'Бухгалтерские услуги',              'admin',        1, 0, 0, ''),
 (32, 'Транспорт',                         'admin',        1, 0, 1, ''),
 (33, 'Услуги банка',                      'finance',      1, 0, 0, ''),
 (34, 'Услуги Click',                      'finance',      1, 0, 0, ''),
 (35, 'Налог на дивиденды',                'finance',      1, 0, 0, '');

INSERT INTO fin_categories (id, name, report_line, system_code, internal, till_in, till_out) VALUES
 (36, 'Оплаты пациентов',            'none',    'patient_payments', 0, 0, 0),
 (37, 'Депозиты пациентов',          'none',    'patient_deposits', 0, 0, 0),
 (38, 'Недостача / излишек кассы',   'admin',   'cash_over_short',  0, 0, 0),
 (39, 'Расхождение по безналу',      'finance', 'noncash_diff',     0, 0, 0),
 (40, 'Аванс',                       'admin',   'payout_advance',   0, 0, 0),
 (41, 'Заработная плата',            'admin',   'payout_salary',    0, 0, 0),
 (42, 'Поощрение',                   'admin',   'payout_bonus',     0, 0, 0),
 (43, 'Инкассация',                  'none',    'till_collection',  1, 0, 1),
 (44, 'Трансфер в казначейство',     'none',    'till_treasury',    1, 0, 1),
 (45, 'Размен из казначейства',      'none',    'till_change',      1, 1, 0),
 (46, 'Возврат подотчётных средств', 'none',    'till_return',      0, 1, 0);

-- 3. Операции. Ничего не удаляется: ошибку отменяют (voided_at/by, void_reason) и
--    вводят заново. amount > 0, направление — direction. Доллары — только в Кассе.
--    rate — сум за $, которым посчитана операция (хранится, чтобы правка курса
--    задним числом деньги не меняла). Перевод — две строки с общим transfer_id.
CREATE TABLE fin_entries (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  day           TEXT NOT NULL,
  account       TEXT NOT NULL CHECK (account IN ('cash','card','bank')),
  currency      TEXT NOT NULL DEFAULT 'UZS' CHECK (currency IN ('UZS','USD')),
  direction     TEXT NOT NULL CHECK (direction IN ('in','out')),
  amount        REAL NOT NULL CHECK (amount > 0),
  rate          REAL,
  kind          TEXT NOT NULL CHECK (kind IN ('opening','income','expense','transfer','payout','shift')),
  category_id   INTEGER REFERENCES fin_categories(id),
  employee_id   INTEGER REFERENCES users(id),
  supplier_id   INTEGER REFERENCES suppliers(id),
  counterparty  TEXT,
  note          TEXT NOT NULL DEFAULT '',
  transfer_id   INTEGER,
  shift_id      INTEGER REFERENCES cash_shifts(id),
  payroll_month TEXT,
  created_by    INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  voided_at     TEXT,
  voided_by     INTEGER REFERENCES users(id),
  void_reason   TEXT,
  CHECK (currency = 'UZS' OR account = 'cash')
);
CREATE INDEX idx_fin_entries_day          ON fin_entries(day);
CREATE INDEX idx_fin_entries_place        ON fin_entries(account, currency, day);
CREATE INDEX idx_fin_entries_shift        ON fin_entries(shift_id);
CREATE INDEX idx_fin_entries_payroll      ON fin_entries(employee_id, payroll_month);
CREATE INDEX idx_fin_entries_transfer     ON fin_entries(transfer_id);

-- 4. Зарплата: месяц ('YYYY-MM') и строка на сотрудника. Пока месяц — черновик,
--    owed не хранится (считается); «Подтвердить месяц» записывает owed и курс.
CREATE TABLE payroll_months (
  month        TEXT PRIMARY KEY,
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','confirmed')),
  rate         REAL,
  filled_at    TEXT,
  confirmed_by INTEGER REFERENCES users(id),
  confirmed_at TEXT
);

CREATE TABLE payroll_lines (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  month            TEXT NOT NULL REFERENCES payroll_months(month),
  employee_id      INTEGER NOT NULL REFERENCES users(id),
  currency         TEXT NOT NULL DEFAULT 'UZS' CHECK (currency IN ('UZS','USD')),
  fixed_amount     REAL NOT NULL DEFAULT 0,
  service_fees_uzs REAL NOT NULL DEFAULT 0,
  sales_kpi_uzs    REAL NOT NULL DEFAULT 0,
  bonus            REAL NOT NULL DEFAULT 0,
  deduction        REAL NOT NULL DEFAULT 0,
  owed             REAL,
  note             TEXT NOT NULL DEFAULT '',
  UNIQUE (month, employee_id)
);

-- 5. Валюта оклада сотрудника. Предыдущая версия её не пишет — DEFAULT 'UZS'.
ALTER TABLE users ADD COLUMN salary_currency TEXT NOT NULL DEFAULT 'UZS' CHECK (salary_currency IN ('UZS','USD'));

-- 6. Статья движения кассы. NULL — строка, записанная предыдущей версией (после
--    отката): читатели переводят её текст через tillCategoryFor (till-map.js).
--    Тот же перевод, записанный на SQL, — для строк, что уже есть. Тест
--    (till-map.test.js) сверяет его с функцией на каждом тексте.
ALTER TABLE cash_movements ADD COLUMN category_id INTEGER REFERENCES fin_categories(id);

UPDATE cash_movements
   SET category_id = (SELECT c.id FROM fin_categories c WHERE c.name = (
         CASE
           WHEN trim(article) = 'Хозяйственные расходы' THEN 'Хозяйственные товары'
           WHEN trim(article) = 'Закуп медикаментов'    THEN 'Медицинские расходники'
           WHEN trim(article) = 'Коммунальные платежи'  THEN 'Коммунальные услуги'
           WHEN trim(article) = 'Канцелярия'            THEN 'Канцтовары'
           WHEN trim(article) = 'Зарплата / аванс'      THEN 'Заработная плата'
           WHEN trim(article) = 'Аренда помещений' AND kind = 'in' THEN 'Прочие поступления'
           WHEN substr(trim(article), 1, length('Возврат депозита')) = 'Возврат депозита'
             OR substr(trim(article), 1, length('Депозит')) = 'Депозит' THEN 'Депозиты пациентов'
           WHEN trim(article) IN ('Аренда', 'Транспорт', 'Инкассация', 'Трансфер в казначейство',
                                  'Спонсорская помощь', 'Продажа ТМЦ / имущества',
                                  'Поступление от партнёра', 'Возврат подотчётных средств') THEN trim(article)
           WHEN kind = 'in' THEN 'Прочие поступления'
           ELSE 'Прочие расходы'
         END))
 WHERE category_id IS NULL;
