-- LICENSE_V1 — активация программы.
--
-- Программу ставят клинике на срок: поставщик выдаёт код активации до даты,
-- клиника вводит его у себя. Единственная строка этой таблицы хранит код
-- установки (его клиника сообщает поставщику — код активации выдаётся под
-- него) и последний принятый код активации. Срок (valid_until) — лишь копия
-- из кода: при каждой проверке код сверяется с открытым ключом поставщика
-- заново, поэтому правка даты прямо в базе ничего не даёт.
CREATE TABLE license (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  installation_id TEXT NOT NULL,
  code            TEXT,
  valid_until     TEXT,
  activated_at    TEXT,
  activated_by    INTEGER REFERENCES users(id)
);
INSERT INTO license (id, installation_id) VALUES (1, upper(hex(randomblob(4))));
