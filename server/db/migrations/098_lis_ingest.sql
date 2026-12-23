-- LIS_INGEST_V1 — приём результатов с лабораторных анализаторов.
--
-- Спека: docs/specs/2026-08-17-lis-ingest-design.md (утверждена владельцем).
-- Приборы шлют HL7 ORU^R01 в рамке MLLP на TCP-порт 2575. Между прибором и
-- Easy-Med стоит переадресатор («LIS Forwarder», свой на каждом ПК прибора):
-- он уже привёл сообщение к общему виду — доли в проценты, контроль качества
-- отсеян, имя модели проставлено в MSH-3. Easy-Med получает ЧИСТЫЙ ORU и не
-- знает про особенности каждой модели.

-- Откуда взялся результат. По умолчанию 'manual', чтобы все существующие
-- строки сохранили свой смысл: их вводил человек.
--
-- Колонка нужна не для статистики. Проверяющий врач должен видеть, какие числа
-- набрал прибор, а какие — человек: это разные виды ошибок, и ищут их
-- по-разному.
ALTER TABLE lab_results ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';

-- Соответствие «код прибора → код анализа» для случаев, когда мнемоника
-- прибора отличается от кода в панели клиники.
--
-- На свежей установке таблица ПУСТАЯ и это правильно: панель ОАК уже заведена
-- кодами WBC/RBC/HGB/HCT/PLT, а Mindray шлёт их же. Настройка нужна только
-- там, где прибор называет анализ по-своему.
CREATE TABLE lab_device_map (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  device       TEXT NOT NULL DEFAULT '',
  device_code  TEXT NOT NULL,
  analyte_code TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE UNIQUE INDEX idx_lab_device_map_code ON lab_device_map(device, device_code);

-- ЛОТОК. Каждое дошедшее сообщение, что бы с ним дальше ни случилось.
--
-- Это главная гарантия всей связки: результат не теряется НИКОГДА. Смазанная
-- этикетка, незнакомый код анализа, заказ не найден — сообщение лежит здесь
-- целиком, и лаборант привязывает его руками. Стоимость ошибки — щелчок, а не
-- повторный забор крови у пациента.
--
-- Переадресатор считает ответ MSA|AA как «Easy-Med сохранил», а не «применил»:
-- попало в лоток — на его стороне файл уже не потеряется. Поэтому запись сюда
-- обязана происходить ДО ответа прибору.
CREATE TABLE lab_device_messages (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  device           TEXT NOT NULL DEFAULT '',
  peer             TEXT NOT NULL DEFAULT '',
  raw              TEXT NOT NULL,
  sample_id        TEXT NOT NULL DEFAULT '',
  visit_service_id INTEGER REFERENCES visit_services(id),

  -- applied   — всё разложено по заказу
  -- unmatched — заказ не найден (короткий номер, чужая этикетка, опечатка)
  -- unmapped  — заказ найден, но часть кодов анализатора неизвестна
  -- rejected  — сообщение не разобрать (не ORU, битая разметка)
  status           TEXT NOT NULL
                     CHECK (status IN ('applied','unmatched','unmapped','rejected')),
  detail           TEXT NOT NULL DEFAULT '',
  received_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  resolved_at      TEXT,
  resolved_by      INTEGER REFERENCES users(id)
);

-- Лоток открывают, чтобы увидеть НЕразобранное: индекс под этот самый вопрос.
CREATE INDEX idx_lab_device_messages_open
  ON lab_device_messages(status, received_at) WHERE resolved_at IS NULL;

-- Приборы, которые когда-либо присылали результат. Заводится сама при первом
-- сообщении: список приборов — это факт, а не справочник, который кто-то
-- заполняет заранее и забывает обновить.
CREATE TABLE lab_devices (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  peer        TEXT NOT NULL DEFAULT '',
  model       TEXT NOT NULL DEFAULT '',
  messages    INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE UNIQUE INDEX idx_lab_devices_name ON lab_devices(name);
