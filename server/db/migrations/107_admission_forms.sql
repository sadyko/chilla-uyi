-- ADMISSION_FORMS_V1 — документы госпитализации.
--
-- Сестра после поступления заполняет бумажный бланк: на ребёнка — «Chaqaloq
-- holati toʻgʻrisida maʼlumotnoma», на мать — «Tugʻruqdan keyingi holatni
-- baholash uchun chek-list». Здесь тот же бланк хранится при госпитализации:
-- один документ каждого вида на поступление.
--
-- Поля бланка лежат одним JSON (data), а не колонками. Состав бланка задаёт
-- клиника и меняет его вместе с бумагой; описание полей живёт в
-- public/js/shared/admission-forms.js, им же сервер проверяет значения. С
-- колонками каждая правка бланка требовала бы миграции на работающей базе.
--
-- kind без CHECK по той же причине: новый вид документа — это новое описание
-- в shared/admission-forms.js, а список видов сверяет сервер.
--
-- doc_no — номер документа, сквозной в пределах вида (как в бумажном журнале);
-- doc_date — дата документа по календарю клиники (YYYY-MM-DD), а не момент
-- записи: бланк часто дооформляют на следующий день.
CREATE TABLE admission_forms (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  admission_id INTEGER NOT NULL REFERENCES admissions(id),
  kind         TEXT    NOT NULL,
  doc_no       INTEGER NOT NULL,
  doc_date     TEXT    NOT NULL,
  data         TEXT    NOT NULL DEFAULT '{}',
  created_by   INTEGER REFERENCES users(id),
  updated_by   INTEGER REFERENCES users(id),
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE (admission_id, kind),
  UNIQUE (kind, doc_no)
);
