-- VISIT_DURATION_FROM_SERVICE_V1 — длительность визита берётся из каталога.
--
-- В карточке услуги есть «Длительность»: у 19 услуг УЗИ там стоит 5 минут. На
-- расписание это не влияло никак — в базе 2283 визита из 2284 имеют ровно 30
-- минут. Потому что визит создаёт ensure_visit (DAY_VISIT_V1), а он колонку
-- duration_minutes не заполняет вовсе, и срабатывает умолчание столбца:
--
--     duration_minutes INTEGER NOT NULL DEFAULT 30
--
-- Мастер записи читает длительность услуги, когда ПРЕДЛАГАЕТ свободные слоты, а
-- в базу уходит 30 — и календарь врача после записи занят получасом на каждое
-- пятиминутное УЗИ. У врача УЗИ это 482 услуги: полдня расписания съедено
-- пустотой.
--
-- Чиним в одном месте — триггером на строках визита, а не в каждом из путей
-- записи (мастер, кабинет врача, подбор услуг, RPC). Иначе следующий новый путь
-- снова принесёт свои 30.
--
-- ПРАВИЛО. Визит — это контейнер дня (DAY_VISIT_V1), и занимает он время ТОГО
-- врача, который в нём указан. Поэтому складываем длительности только тех
-- услуг, которые ведёт врач визита: анализы без врача и услуги другого врача
-- время этого врача не занимают. Умножаем на количество, зажимаем в 5..480:
-- ноль минут в расписании неотличим от «не занято», а полсуток — это уже
-- ошибка данных, а не запись.
--
-- Услуг у врача в визите нет (только лаборатория) — оставляем 30: это прежнее
-- поведение, и придумывать длительность там, где данных нет, незачем.

-- Одно выражение на все триггеры. При изменении — править во всех четырёх.
CREATE TRIGGER IF NOT EXISTS visit_services_ai_duration
AFTER INSERT ON visit_services
BEGIN
  UPDATE visits SET duration_minutes = (
    SELECT MAX(5, MIN(480, COALESCE(SUM(COALESCE(s.duration_minutes, 30) * COALESCE(vs.quantity, 1)), 30)))
      FROM visit_services vs
      LEFT JOIN services s ON s.id = vs.service_id
     WHERE vs.visit_id = visits.id
       AND vs.doctor_id IS visits.doctor_id
  ) WHERE id = NEW.visit_id;
END;

CREATE TRIGGER IF NOT EXISTS visit_services_ad_duration
AFTER DELETE ON visit_services
BEGIN
  UPDATE visits SET duration_minutes = (
    SELECT MAX(5, MIN(480, COALESCE(SUM(COALESCE(s.duration_minutes, 30) * COALESCE(vs.quantity, 1)), 30)))
      FROM visit_services vs
      LEFT JOIN services s ON s.id = vs.service_id
     WHERE vs.visit_id = visits.id
       AND vs.doctor_id IS visits.doctor_id
  ) WHERE id = OLD.visit_id;
END;

-- Смена услуги, количества или исполнителя меняет занятое время так же, как
-- добавление строки (SVC_CHANGE_V1 — замена услуги в неоплаченном счёте).
CREATE TRIGGER IF NOT EXISTS visit_services_au_duration
AFTER UPDATE OF service_id, quantity, doctor_id, visit_id ON visit_services
BEGIN
  UPDATE visits SET duration_minutes = (
    SELECT MAX(5, MIN(480, COALESCE(SUM(COALESCE(s.duration_minutes, 30) * COALESCE(vs.quantity, 1)), 30)))
      FROM visit_services vs
      LEFT JOIN services s ON s.id = vs.service_id
     WHERE vs.visit_id = visits.id
       AND vs.doctor_id IS visits.doctor_id
  ) WHERE id IN (NEW.visit_id, OLD.visit_id);
END;

-- Разовый пересчёт СЕГОДНЯШНИХ И БУДУЩИХ визитов: именно они держат слоты в
-- расписании. Прошедшие дни не трогаем — там уже никто не записывается, а
-- переписывать историю ради красоты значит рисковать без выгоды (тот же принцип,
-- что в миграции 071).
UPDATE visits
   SET duration_minutes = (
     SELECT MAX(5, MIN(480, COALESCE(SUM(COALESCE(s.duration_minutes, 30) * COALESCE(vs.quantity, 1)), 30)))
       FROM visit_services vs
       LEFT JOIN services s ON s.id = vs.service_id
      WHERE vs.visit_id = visits.id
        AND vs.doctor_id IS visits.doctor_id
   )
 WHERE date(visit_date, 'localtime') >= date('now', 'localtime');
