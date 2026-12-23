-- CUSTDEV_V1 — обзвон пациентов после оплаты.
--
-- Клиника хочет знать, как прошёл визит: понравилась ли регистратура, касса,
-- врач. Спрашивают об этом НЕ в день визита, а на следующий — человек уже дома,
-- впечатление сложилось, и звонок не выдёргивает его из очереди.
--
-- Список звонков НЕ хранится: он выводится из платежей (кто оплатил вчера и
-- раньше — того и обзваниваем). Хранится только то, чего в платежах нет, —
-- результат разговора. Поэтому таблица заполняется лениво: строка появляется в
-- тот момент, когда оператор впервые что-то отметил. Пока никто не звонил,
-- карточка живёт в колонке «Не обзвонён» вообще без строки в базе.
--
-- Почему так, а не «каждую ночь создаём задачи»: фонового процесса нет и заводить
-- его ради списка, который и так считается запросом, значит завести второй
-- источник правды. Пациент, которому вернули оплату или отменили счёт, просто
-- исчезнет из выборки сам, а не останется висеть задачей на обзвон.
--
-- Единица обзвона — ПАЦИЕНТ и ДЕНЬ ОПЛАТЫ, а не счёт: за один визит человек
-- может оплатить три счёта, и звонить ему трижды незачем.
CREATE TABLE IF NOT EXISTS custdev_calls (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id     INTEGER NOT NULL REFERENCES patients(id),
  paid_day       TEXT    NOT NULL,             -- местная дата оплаты, 'YYYY-MM-DD'
  -- pending | unreachable | happy | partial | unhappy
  status         TEXT    NOT NULL DEFAULT 'pending',
  -- Оценки 1..5 по трём службам. NULL — «не оценено»: это НЕ ноль и не «плохо»,
  -- а «не спросили», и отчёт обязан их различать.
  rate_registry  INTEGER,
  rate_cashier   INTEGER,
  rate_doctor    INTEGER,
  comment        TEXT,
  called_at      TEXT,
  called_by      INTEGER REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE (patient_id, paid_day)
);

CREATE INDEX IF NOT EXISTS idx_custdev_day ON custdev_calls(paid_day);
