-- VISIT_ARRIVED_V1 (мигр. 097) — визиты тех, кого приняли, а статус так и
-- остался «Запланирован».
--
-- Статус визита умеет пять значений с первой миграции (003_visits.sql), но
-- ставил его ТОЛЬКО человек руками: пилюлей в календаре комнат, во входящих
-- заявках и в кабинете врача. Ни приход по брони, ни оплата в кассе его не
-- трогали. Результат: ВСЕ 8691 визитов за всю историю клиники стояли в
-- 'scheduled' — ни одного 'arrived'.
--
-- Правка в коде закрыла это на будущее (domain/visit-arrival.js зовётся из
-- прихода по брони и из всех четырёх путей расчёта). Здесь исправляются
-- визиты, уже испорченные прежним поведением.
--
-- ДОКАЗАТЕЛЬСТВО ПРИХОДА — след приёма в данных, а не догадка. Достаточно
-- любого из пяти, потому что каждый невозможно оставить, не придя:
--   • счёт оплачен или оставлен как долг — деньги принимают только в кассе;
--   • по счёту есть платёж — то же самое, даже если счёт закрыт не полностью;
--   • услуга доведена до работы или до конца (in_progress/completed/
--     collected/resulted) — её физически оказывали;
--   • выдан талон очереди (queue_no), и это НЕ бронь: талон печатают пришедшему,
--     бронь же номер держит заранее и приходом не является;
--   • есть результат анализа — кровь сдают лично.
--
-- ГРАНИЦЫ:
--   • только 'scheduled'. 'cancelled', 'no_show' и клинические статусы
--     поставлены человеком сознательно и поверх них писать нельзя;
--   • только день визита СЕГОДНЯ или раньше: будущая запись приходом не
--     становится, сколько бы за неё ни заплатили вперёд;
--   • визиты без единого следа не трогаются вовсе. Их 176, и почти все —
--     сегодняшние записи, по которым человека ещё не принимали. Додумывать за
--     клинику, кто из них дошёл, нельзя: следов прихода в базе не осталось, и
--     поставить «Пришёл» наугад значило бы записать в карту неправду.
UPDATE visits
   SET status = 'arrived'
 WHERE status = 'scheduled'
   AND date(visit_date) <= date('now','localtime')
   AND (
        EXISTS (SELECT 1 FROM invoices i
                 WHERE i.visit_id = visits.id AND i.status IN ('paid','debt'))
     OR EXISTS (SELECT 1 FROM invoices i
                  JOIN payments p ON p.invoice_id = i.id
                 WHERE i.visit_id = visits.id)
     OR EXISTS (SELECT 1 FROM visit_services vs
                 WHERE vs.visit_id = visits.id
                   AND vs.status IN ('in_progress','completed','collected','resulted'))
     OR EXISTS (SELECT 1 FROM visit_services vs
                 WHERE vs.visit_id = visits.id
                   AND vs.queue_no IS NOT NULL AND vs.status <> 'reserved')
     OR EXISTS (SELECT 1 FROM lab_results lr
                  JOIN visit_services vs ON vs.id = lr.visit_service_id
                 WHERE vs.visit_id = visits.id)
   );
