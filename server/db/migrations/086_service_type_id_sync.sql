-- SERVICE_TYPE_ID_SYNC_V1 — привести группу услуги в соответствие с её типом.
--
-- У услуги два поля про одно и то же:
--   services.type     — перечисление ('lab', 'consultation', 'procedure', …),
--                       по нему маршрутизируется очередь и фильтруется каталог;
--   services.type_id  — ссылка на справочник service_types, по нему считаются
--                       группа в отчётах и СТАВКИ ВОЗНАГРАЖДЕНИЯ реферала.
--
-- Редактор услуги правит только первое. Второе не выставляется нигде в живом
-- интерфейсе, поэтому расходиться они могли безнаказанно — и разошлись у пяти
-- услуг из 787: «CA 15-3 (Онкомаркер)» с type='lab' и is_lab=1 лежал в группе
-- «Консультации», АЛТ — в «Процедурах». В отчёте это видно сразу, а в расчёте
-- реферала — нет: групповая ставка бралась по чужой группе, то есть человеку
-- платили по ставке за консультацию вместо ставки за лабораторию.
--
-- Правим только те строки, где расхождение однозначно: тип известен, группа с
-- нужным именем в справочнике есть, а стоит другая. Услуги с пустым type_id и
-- с группами вне этого перечня (клиника вправе завести свои) не трогаем —
-- у них ничего не сломано, и додумывать за них нечего.
UPDATE services
   SET type_id = (SELECT st.id FROM service_types st
                   WHERE st.name = CASE
                     WHEN services.is_lab = 1     THEN 'Лаборатория'
                     WHEN services.type = 'lab'         THEN 'Лаборатория'
                     WHEN services.type = 'consultation' THEN 'Консультации'
                     WHEN services.type = 'procedure'    THEN 'Процедуры'
                     WHEN services.type = 'imaging'      THEN 'Диагностика'
                     WHEN services.type = 'radiology'    THEN 'Лучевая диагностика'
                   END)
 WHERE type_id IS NOT NULL
   AND (SELECT st.id FROM service_types st
         WHERE st.name = CASE
           WHEN services.is_lab = 1     THEN 'Лаборатория'
           WHEN services.type = 'lab'         THEN 'Лаборатория'
           WHEN services.type = 'consultation' THEN 'Консультации'
           WHEN services.type = 'procedure'    THEN 'Процедуры'
           WHEN services.type = 'imaging'      THEN 'Диагностика'
           WHEN services.type = 'radiology'    THEN 'Лучевая диагностика'
         END) IS NOT NULL
   AND type_id <> (SELECT st.id FROM service_types st
                    WHERE st.name = CASE
                      WHEN services.is_lab = 1     THEN 'Лаборатория'
                      WHEN services.type = 'lab'         THEN 'Лаборатория'
                      WHEN services.type = 'consultation' THEN 'Консультации'
                      WHEN services.type = 'procedure'    THEN 'Процедуры'
                      WHEN services.type = 'imaging'      THEN 'Диагностика'
                      WHEN services.type = 'radiology'    THEN 'Лучевая диагностика'
                    END);
