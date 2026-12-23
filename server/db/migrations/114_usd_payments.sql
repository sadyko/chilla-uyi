-- USD_PAY_V1 / FX_RATE_V1 — оплата в долларах и курс доллара OFB.
--
-- payments.amount остаётся в СУМАХ: это сумма, зачтённая в счёт, поэтому все
-- отчёты, что складывают amount, продолжают сходиться. Доллары, курс и сдача
-- сумами лежат рядом и заполняются только у способа 'usd'.
ALTER TABLE payments ADD COLUMN usd_amount REAL;
ALTER TABLE payments ADD COLUMN fx_rate REAL;
ALTER TABLE payments ADD COLUMN change_uzs REAL NOT NULL DEFAULT 0;

-- Внести/изъять теперь бывает и в долларах. Для 'USD' amount — доллары.
ALTER TABLE cash_movements ADD COLUMN currency TEXT NOT NULL DEFAULT 'UZS';

-- Сколько долларов должно было лежать в ящике на закрытии смены.
ALTER TABLE cash_shifts ADD COLUMN expected_usd REAL;

-- Курс по дням. day — дата, которую называет страница банка, а не день чтения.
CREATE TABLE fx_rates (
  day      TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  buy      REAL NOT NULL,
  sell     REAL,
  source   TEXT NOT NULL CHECK (source IN ('ofb','manual')),
  saved_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  saved_by INTEGER REFERENCES users(id),
  PRIMARY KEY (day, currency)
);

CREATE TABLE fx_settings (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  auto_fetch  INTEGER NOT NULL DEFAULT 1,
  last_try_at TEXT,
  last_error  TEXT NOT NULL DEFAULT ''
);
INSERT INTO fx_settings (id) VALUES (1);
