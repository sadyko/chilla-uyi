// CALLCENTER_REPORT_V1 — «Отчёты → Колл-центр».
//
// Отвечает на вопросы, которые задают о работе стойки: сколько заявок приняли,
// КОГДА их принимают (самые загруженные часы и дни), чем они кончаются и кто из
// операторов сколько довёл до визита.
//
// Время. Заявки хранятся в UTC; всё временное здесь считается в МЕСТНОМ времени
// клиники через domain/day.js. Без перевода при UTC+5 «пик в 14:00» показался бы
// как 09:00 — час, когда стойка ещё пустая, и отчёт спорил бы сам с собой.
//
// Филиал. У crm_requests нет branch_id: заявка приходит в клинику, а не в
// филиал. Поэтому отчёт филиалом НЕ фильтруется, и селектор филиалов на экране
// скрыт — фильтр, который молча ничего не делает, хуже отсутствующего.

import { localDate, localHour, localWeekday, inLocalRange } from '../domain/day.js';
// EASYMED_REVIEW crm-marketing-medreps-7 — кто читает заявки (crm_requests) через /api/db.
import { canRead } from '../../db/schema-registry.js';
import { effectiveRoles } from '../roles.js';
// CALLCENTER_REVENUE_V1 — «кошелёк» не приход: те же деньги уже посчитаны, когда
// принимали депозит. Правило общее с кассой и отчётами.
//
// CALLCENTER_MONEY_V2 — берём NON_CASH_INFLOW (массив, закоммичен в baseline),
// а не inflowSql(alias): тот хелпер существует только в рабочей копии соседней
// сессии, которая ещё не закоммичена — импорт из неё сделал бы этот файл
// собранным лишь случайно, вместе с чужими незакоммиченными правками. Алиасную
// сборку делаем локально (inflowWhere ниже); когда inflowSql(alias) будет
// закоммичен, заменить обе точки использования на него.
import { NON_CASH_INFLOW } from '../../../public/js/shared/payment-methods.js';

// CALLCENTER_MONEY_V2 — локальная сборка правила «что считается притоком».
// Источник истины — NON_CASH_INFLOW из payment-methods.js (общий с кассой и
// дашбордом): список общий, алиасная сборка локальная, пока экспорт
// inflowSql(alias) соседней сессии не закоммичен — тогда заменить на него.
const inflowWhere = (alias) => `${alias}.method NOT IN (${NON_CASH_INFLOW.map((m) => `'${m}'`).join(', ')})`;

const STATUS_RU = {
  in_process: 'В работе', scheduled: 'Записан',
  // CALLCENTER_MONEY_V2 — approved (mig 046) не был подписан: заявка в этом
  // статусе показывалась с сырым ключом 'approved' вместо русской метки.
  approved: 'Подтверждён',
  came: 'Пришёл',
  no_show: 'Не пришёл', stopped: 'Отказ', not_qualified: 'Не целевой',
  converted: 'Конвертирован', recall: 'Перезвонить',
};
const SOURCE_RU = {
  call: 'Звонок', instagram: 'Instagram', website: 'Сайт', telegram: 'Telegram',
  // CALLCENTER_MONEY_V2 — ключ был 'walkin', а CHECK crm_requests.source
  // (mig 044/046) хранит 'walk_in': заявки этого источника не попадали в
  // словарь и показывались сырым значением 'walk_in' вместо «Пришёл сам».
  walk_in: 'Пришёл сам', referral: 'Рекомендация', other: 'Другое',
};
const WEEKDAY_RU = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

const pct = (part, total) => (total > 0 ? Math.round((part / total) * 1000) / 10 : 0);

export function callcenterReport(db, args, user) {
  // EASYMED_REVIEW crm-marketing-medreps-7 — отчёт открыт правом «Отчёты», а оно
  // есть и у тех, кому таблица заявок закрыта (финансист, миграция 115). Им —
  // цифры, но не люди: имя, телефон и интересующая услуга заявки остаются у тех,
  // кто читает crm_requests (то же правило «читает её таблицы», что у run_report).
  // ФИО и телефон финансист видит только в денежных отчётах (schema-registry.js).
  const seesLeads = canRead('crm_requests', effectiveRoles(user));
  const from = String((args && args.from) || '').slice(0, 10);
  const to = String((args && args.to) || '').slice(0, 10);
  const where = `WHERE ${inLocalRange('r.created_at')}`;
  const p = [from, to];

  const kpiRow = db.prepare(`
    SELECT COUNT(*) AS total,
           SUM(r.status = 'came')                       AS came,
           SUM(r.status = 'scheduled')                  AS scheduled,
           SUM(r.status = 'no_show')                    AS no_show,
           SUM(r.status IN ('stopped','not_qualified')) AS lost,
           SUM(r.patient_id IS NOT NULL)                AS became_patient,
           SUM(r.scheduled_date IS NOT NULL AND r.scheduled_date <> '') AS with_date
      FROM crm_requests r ${where}`).get(...p);

  const total = kpiRow.total || 0;

  // CALLCENTER_REVENUE_V1 — сколько денег принесли заявки этого периода.
  //
  // Связи «заявка → счёт» в базе нет: заявка знает только пациента. Поэтому
  // правило выбрано самое узкое из честных — деньги, ПОЛУЧЕННЫЕ от пациентов,
  // заведённых по заявкам периода, начиная с даты заявки.
  //
  // Пациент сворачивается в ОДНУ строку по самой ранней заявке. Иначе два
  // звонка одному человеку удвоили бы его счета, и отчёт награждал бы стойку
  // за повторные звонки, а не за приведённых людей.
  //
  // Оплаты ДО заявки не берутся: пациент приходил сам, и приписывать это
  // колл-центру значит приписывать ему чужую работу.
  //
  // CALLCENTER_MONEY_V2 — период ограничивает и ПЛАТЕЖИ, не только заявки.
  // Раньше платёж мог прийти сколько угодно месяцев спустя и всё равно
  // попадал в выручку выбранного отчёта — тот же баг, что и в «дошло» ниже
  // (moneyByOperator/moneyBySource), только здесь ЕГО НЕ ЛЕЧИЛИ. Границу
  // ставим на pay.paid_at теми же from/to, что и период заявок.
  //
  // «Деньги от заявок» (здесь) и «дошло» (MONEY_CTE ниже) НАРОЧНО считаются
  // по-разному: здесь платёж достаётся ПЕРВОЙ заявке пациента (один пациент —
  // одна сумма, даже если звонил дважды), а «дошло» — ПОСЛЕДНЕЙ заявке перед
  // платежом (деньги достаются тому обращению, после которого пришли). Первое
  // отвечает на «сколько принёс этот поток заявок», второе — «кому из
  // операторов приписать оплату». Унифицировать не стали: это два разных
  // вопроса, а не два способа посчитать один.
  //
  // void-счета здесь НЕ исключены (в отличие от MONEY_CTE) — это существующее
  // поведение, оставленное как есть: почти все счета оплачиваются раньше, чем
  // отменяются, и перепроверка каждого случая void-после-оплаты выходит за
  // рамки этого набора фиксов.
  const money = db.prepare(`
    WITH crm AS (
      SELECT r.patient_id AS pid,
             MIN(${localDate('r.created_at')}) AS first_req
        FROM crm_requests r ${where} AND r.patient_id IS NOT NULL
       GROUP BY r.patient_id
    )
    SELECT COALESCE(SUM(pay.amount), 0) AS revenue,
           COUNT(DISTINCT crm.pid)      AS paying_patients
      FROM crm
      JOIN invoices i ON i.patient_id = crm.pid
                     AND ${localDate('i.created_at')} >= crm.first_req
      JOIN payments pay ON pay.invoice_id = i.id AND ${inflowWhere('pay')}
                        AND ${inLocalRange('pay.paid_at')}
  `).get(...p, ...p);

  const revenue = Math.round(money.revenue || 0);

  // Сколько дней проходит от заявки до назначенной даты — показывает, на сколько
  // вперёд забита запись. Считаем только там, где дата есть.
  const lag = db.prepare(`
    SELECT AVG(julianday(r.scheduled_date) - julianday(${localDate('r.created_at')})) AS d
      FROM crm_requests r ${where}
       AND r.scheduled_date IS NOT NULL AND r.scheduled_date <> ''`).get(...p);

  // Все 24 часа и все 7 дней присутствуют всегда: пустой час — это ТОЖЕ факт
  // («в 8 утра не звонят»), а график с дырками читается как сбой загрузки.
  const hourRaw = new Map(db.prepare(`
    SELECT ${localHour('r.created_at')} AS h, COUNT(*) AS c
      FROM crm_requests r ${where} GROUP BY h`).all(...p).map((x) => [x.h, x.c]));
  const byHour = Array.from({ length: 24 }, (_, i) => {
    const hour = String(i).padStart(2, '0');
    return { hour, count: hourRaw.get(hour) || 0 };
  });

  const wdRaw = new Map(db.prepare(`
    SELECT ${localWeekday('r.created_at')} AS w, COUNT(*) AS c
      FROM crm_requests r ${where} GROUP BY w`).all(...p).map((x) => [x.w, x.c]));
  const byWeekday = Array.from({ length: 7 }, (_, i) => ({
    weekday: String(i), label: WEEKDAY_RU[i], count: wdRaw.get(String(i)) || 0,
  }));

  const byDay = db.prepare(`
    SELECT ${localDate('r.created_at')} AS day, COUNT(*) AS count
      FROM crm_requests r ${where} GROUP BY day ORDER BY day`).all(...p);

  const byStatus = db.prepare(`
    SELECT r.status AS status, COUNT(*) AS count
      FROM crm_requests r ${where} GROUP BY r.status ORDER BY count DESC`).all(...p)
    .map((x) => ({ ...x, label: STATUS_RU[x.status] || x.status }));

  const bySource = db.prepare(`
    SELECT r.source AS source, COUNT(*) AS count
      FROM crm_requests r ${where} GROUP BY r.source ORDER BY count DESC`).all(...p)
    .map((x) => ({ ...x, label: SOURCE_RU[x.source] || x.source || '—' }));

  // По оператору — не только объём, но и доля дошедших: сто заявок, из которых
  // никто не пришёл, это не работа.
  const byOperator = db.prepare(`
    SELECT COALESCE(u.full_name, '—') AS name, COUNT(*) AS count, SUM(r.status = 'came') AS came
      FROM crm_requests r LEFT JOIN users u ON u.id = r.created_by
     ${where} GROUP BY r.created_by ORDER BY count DESC`).all(...p)
    .map((x) => ({ ...x, came: x.came || 0, came_pct: pct(x.came || 0, x.count) }));

  // CALLCENTER_MONEY_V1 — сколько денег принесли эти заявки.
  //
  // Счёт заявок отвечает на «сколько звонили», но не на «сколько заработали»:
  // сто заявок на анализ по 30 000 и десять на операцию — в отчёте по
  // количеству первый оператор выглядит вдесятеро полезнее, а по деньгам всё
  // наоборот. Поэтому те же два разреза (оператор и источник) считаются ещё и в
  // сумах.
  //
  // Деньги берём из payments — ФАКТИЧЕСКИ принятые, а не выставленные: счёт
  // может висеть неоплаченным месяцами, и записывать его в заслугу колл-центру
  // рано. Отменённые счета исключены, возвраты (отрицательные платежи) в плюс
  // не идут.
  //
  // ПРИВЯЗКА ПЛАТЕЖА К ЗАЯВКЕ. У пациента может быть несколько обращений, и
  // если считать «все деньги пациента» на каждое, одна и та же сумма попадёт в
  // отчёт дважды. Поэтому платёж достаётся ПОСЛЕДНЕЙ заявке этого пациента,
  // созданной не позже платежа: деньги принадлежат тому обращению, после
  // которого человек пришёл. Заявки, созданной позже платежа, он принадлежать
  // не может — она его не приводила.
  //
  // CALLCENTER_MONEY_V2 — три исправления «дошло» (было: CALLCENTER_MONEY_V1).
  //
  // 1. Кошелёк исключён из pay: депозит уже посчитан приходом, когда его
  //    ПРИНИМАЛИ (см. CALLCENTER_REVENUE_V1 выше). Платёж «кошелёк» просто
  //    закрывает счёт услуги той же суммой — без inflowWhere() она удваивалась.
  //
  // 2. p.amount > 0 убран: возврат — это отрицательный платёж по тому же
  //    счёту, и раньше он просто ВЫПАДАЛ из pay (ни туда, ни оттуда), из-за
  //    чего полностью возвращённый счёт всё равно считался выручкой. Теперь
  //    возврат идёт в att и ВЫЧИТАЕТСЯ из суммы своей заявки.
  //
  //    Возврат получает СВОЮ привязку — по своему paid_at, а не по paid_at
  //    исходного платежа. Правило привязки одно («последняя заявка не позже
  //    даты платежа»), но у возврата дата обычно позже, чем у оплаты, поэтому
  //    он может достаться той же заявке или более ПОЗДНЕЙ (если пациент успел
  //    оставить ещё одну заявку между оплатой и возвратом) — заявке РАНЬШЕ
  //    оплаты он достаться не может. Это осознанно оставлено так: разносить
  //    возврат по привязке исходного платежа потребовало бы связывать платежи
  //    друг с другом, а такой связи в payments нет.
  //
  // 3. Период ограничивает pay.paid_at. Раньше платёж мог прийти в любой
  //    момент — хоть через год — и всё ещё засчитывался в «дошло» выбранного
  //    отчёта. Привязка (последняя заявка ДО платежа) намеренно не тронута —
  //    ограничен только сам платёж, а не то, какой заявке он достаётся.
  const MONEY_CTE = `
    WITH pay AS (
      SELECT p.amount AS amount, p.paid_at AS paid_at, i.patient_id AS patient_id
        FROM payments p
        JOIN invoices i ON i.id = p.invoice_id
       WHERE i.status <> 'void' AND ${inflowWhere('p')}),
    att AS (
      SELECT pay.amount AS amount,
             (SELECT r2.id FROM crm_requests r2
               WHERE r2.patient_id = pay.patient_id
                 AND r2.created_at <= pay.paid_at
               ORDER BY r2.created_at DESC, r2.id DESC LIMIT 1) AS req_id
        FROM pay
       WHERE ${inLocalRange('pay.paid_at')})`;

  // ОЖИДАЕМАЯ выручка — по прайсу тех услуг, ради которых звонили. Одна сумма
  // «дошло» не отвечает на главный вопрос колл-центра: много это или мало.
  // Оператор, приведший 8 млн из ожидаемых 10, и оператор, приведший те же 8 из
  // 100, — разные работники, а в отчёте по одной цифре они одинаковые.
  //
  // Считаем по строкам заявки (crm_request_services): в них весь список того,
  // что человек спрашивал. У заявок без строк берём услугу самой заявки
  // (crm_requests.service_id) — тот же запасной путь, что у «Что спрашивают».
  const EXPECTED_SQL = `
    SELECT r.id AS req_id, r.created_by AS created_by, r.source AS source,
           COALESCE(SUM(COALESCE(sl.price, s0.price)), 0) AS expected
      FROM crm_requests r
      LEFT JOIN crm_request_services cs ON cs.request_id = r.id
      LEFT JOIN services sl ON sl.id = cs.service_id
      LEFT JOIN services s0 ON s0.id = r.service_id AND cs.id IS NULL
     ${where}
     GROUP BY r.id`;

  const moneyByOperator = db.prepare(`
    ${MONEY_CTE},
    got AS (
      SELECT r.created_by AS created_by, COUNT(*) AS payments, SUM(att.amount) AS amount
        FROM att JOIN crm_requests r ON r.id = att.req_id
       ${where} GROUP BY r.created_by),
    exp AS (
      SELECT created_by, SUM(expected) AS expected FROM (${EXPECTED_SQL}) GROUP BY created_by)
    SELECT COALESCE(u.full_name, '—') AS name,
           COALESCE(got.payments, 0)  AS payments,
           COALESCE(got.amount, 0)    AS amount,
           COALESCE(exp.expected, 0)  AS expected
      FROM exp
      LEFT JOIN got ON got.created_by IS exp.created_by
      LEFT JOIN users u ON u.id = exp.created_by
     ORDER BY expected DESC`).all(...p, ...p, ...p);   // MONEY_CTE + got.where + exp.where

  const moneyBySource = db.prepare(`
    ${MONEY_CTE},
    got AS (
      SELECT r.source AS source, COUNT(*) AS payments, SUM(att.amount) AS amount
        FROM att JOIN crm_requests r ON r.id = att.req_id
       ${where} GROUP BY r.source),
    exp AS (
      SELECT source, SUM(expected) AS expected FROM (${EXPECTED_SQL}) GROUP BY source)
    SELECT exp.source                 AS source,
           COALESCE(got.payments, 0)  AS payments,
           COALESCE(got.amount, 0)    AS amount,
           COALESCE(exp.expected, 0)  AS expected
      FROM exp
      LEFT JOIN got ON got.source IS exp.source
     ORDER BY expected DESC`).all(...p, ...p, ...p)   // MONEY_CTE + got.where + exp.where
    .map((x) => ({ ...x, label: SOURCE_RU[x.source] || x.source || '—' }));

  // Что именно спрашивают. Строки заявки (crm_request_services) — источник
  // точнее, чем crm_requests.service_id: он хранит лишь первую услугу.
  const topServices = db.prepare(`
    SELECT COALESCE(s.name, '—') AS name, COUNT(*) AS count
      FROM crm_request_services cs
      JOIN crm_requests r ON r.id = cs.request_id
      LEFT JOIN services s ON s.id = cs.service_id
     ${where} GROUP BY cs.service_id ORDER BY count DESC LIMIT 12`).all(...p);
  if (!topServices.length) {
    // Ни одной строки услуг — падаем на service_id самой заявки, иначе у клиники
    // без crm_request_services блок пустой, хотя услуга в заявке названа.
    topServices.push(...db.prepare(`
      SELECT COALESCE(s.name, '—') AS name, COUNT(*) AS count
        FROM crm_requests r LEFT JOIN services s ON s.id = r.service_id
       ${where} AND r.service_id IS NOT NULL GROUP BY r.service_id ORDER BY count DESC LIMIT 12`).all(...p));
  }

  // CC_BY_SERVICE_TYPE_V1 — спрос по ГРУППАМ услуг, а не по отдельным строкам.
  //
  // «Что спрашивают» отвечает на вопрос «какая услуга популярна», но не на
  // вопрос «куда вообще идёт поток»: двенадцать строк консультаций разных
  // врачей читаются как двенадцать разных вещей, хотя это один спрос — приём.
  // Группируем по services.type_id (service_types: Консультации, Диагностика,
  // Лаборатория, Процедуры) — это единственная заполненная классификация:
  // category_id в базе не используется ни одной услугой.
  //
  // Услуги без типа собираем в «Без группы», а не прячем: пропавшие из суммы
  // заявки выглядят как ошибка отчёта.
  const typeSql = (from, extra = '') => `
    SELECT COALESCE(st.name, 'Без группы') AS name, COUNT(*) AS count
      FROM ${from}
     ${where} ${extra}
     GROUP BY COALESCE(st.id, -1) ORDER BY count DESC`;

  let byServiceType = db.prepare(typeSql(`crm_request_services cs
      JOIN crm_requests r ON r.id = cs.request_id
      LEFT JOIN services s      ON s.id = cs.service_id
      LEFT JOIN service_types st ON st.id = s.type_id`)).all(...p);
  if (!byServiceType.length) {
    // Та же подстраховка, что и у topServices: клиника без строк услуг всё
    // равно называет услугу в самой заявке.
    byServiceType = db.prepare(typeSql(`crm_requests r
      LEFT JOIN services s      ON s.id = r.service_id
      LEFT JOIN service_types st ON st.id = s.type_id`, 'AND r.service_id IS NOT NULL')).all(...p);
  }

    // CC_LAST30_V1 — заявки по дням за последние 30 дней, НЕЗАВИСИМО от выбранного
  // периода.
  //
  // «Динамика по дням» рисует выбранный диапазон, а на вопрос «мы растём или
  // падаем?» нужен один и тот же горизонт, иначе два открытия отчёта с разными
  // фильтрами дают несравнимые картинки. 30 дней — это две полные рабочие
  // недели плюс сравнение с предыдущими двумя.
  //
  // Пустые дни присутствуют в ряду обязательно: провал в среду — это факт, а
  // график, где такой день просто отсутствует, показывает ровную линию и врёт.
  const L30_DAYS = 30;
  const last30Raw = new Map(db.prepare(`
    SELECT ${localDate('r.created_at')} AS day, COUNT(*) AS count
      FROM crm_requests r
     WHERE ${localDate('r.created_at')} > date('now','localtime','-${L30_DAYS} days')
       AND ${localDate('r.created_at')} <= date('now','localtime')
     GROUP BY day`).all().map((x) => [x.day, x.count]));

  const todayLocal = db.prepare("SELECT date('now','localtime') d").get().d;
  const last30 = [];
  for (let i = L30_DAYS - 1; i >= 0; i--) {
    const day = db.prepare("SELECT date(?, '-' || ? || ' days') d").get(todayLocal, i).d;
    last30.push({ day, count: last30Raw.get(day) || 0 });
  }

  // Тренд: последние 7 дней против предыдущих 7. Неделя к неделе гасит
  // выходные — сравнение «вторник против воскресенья» показывало бы падение
  // каждую неделю. Половины по 15 дней слишком инертны, чтобы заметить
  // разворот.
  const sum = (arr) => arr.reduce((n, x) => n + x.count, 0);
  const cur = sum(last30.slice(-7));
  const prev = sum(last30.slice(-14, -7));
  const trend = {
    current: cur, previous: prev,
    delta_pct: prev > 0 ? Math.round(((cur - prev) / prev) * 1000) / 10 : (cur > 0 ? null : 0),
    direction: cur > prev ? 'up' : cur < prev ? 'down' : 'flat',
    days: L30_DAYS,
  };

    // CC_OPS_V1 — три показателя, которых стойке не хватало. Все три отвечают на
  // вопрос «что делать сейчас», а не «как было»: остальные карточки описывают
  // прошедший период, и по ним нельзя принять ни одного решения сегодня.

  // 1. Конверсия по источникам. «Источники» показывают только объём, а канал с
  //    сорока заявками и конверсией 5% хуже канала с десятью и 60% — по
  //    столбикам объёма это неразличимо, и деньги уходят не туда.
  const sourceConv = db.prepare(`
    SELECT r.source AS src, COUNT(*) AS count, SUM(r.status = 'came') AS came
      FROM crm_requests r ${where} GROUP BY r.source ORDER BY count DESC`).all(...p)
    .map((x) => ({
      name: SOURCE_RU[x.src] || x.src || 'Другое',
      count: x.count, came: x.came || 0, came_pct: pct(x.came || 0, x.count),
    }));

  // 2. Заявки без движения. Лид в работе, которого не трогали несколько дней, —
  //    это потерянный пациент, и узнать о нём из отчёта за период нельзя: там
  //    он просто одна из строк воронки. Считаем по updated_at (последнее
  //    касание), а не по created_at: заявку, с которой вчера работали, «висящей»
  //    называть нельзя.
  //
  //    Периодом НЕ фильтруется: зависшая заявка не перестаёт быть зависшей
  //    оттого, что оператор выбрал другой диапазон дат.
  const staleRows = db.prepare(`
    SELECT r.id, r.full_name, r.phone, r.status,
           CAST(julianday('now','localtime') - julianday(COALESCE(r.updated_at, r.created_at), 'localtime') AS INTEGER) AS days,
           COALESCE(u.full_name, '—') AS operator
      FROM crm_requests r LEFT JOIN users u ON u.id = r.created_by
     WHERE r.status IN ('in_process','recall')
     ORDER BY days DESC LIMIT 200`).all()
    .filter((x) => (x.days || 0) >= 3);

  const stale = {
    total: staleRows.length,
    buckets: [
      { label: '3–7 дней',  count: staleRows.filter((x) => x.days >= 3 && x.days < 7).length },
      { label: '7–14 дней', count: staleRows.filter((x) => x.days >= 7 && x.days < 14).length },
      { label: 'больше 14', count: staleRows.filter((x) => x.days >= 14).length },
    ],
    // Несколько самых давних — чтобы список можно было отработать руками,
    // а не просто посмотреть на цифру.
    oldest: staleRows.slice(0, 6).map((x) => ({
      name: (seesLeads && x.full_name) || '—', phone: (seesLeads && x.phone) || '', days: x.days,
      status: STATUS_RU[x.status] || x.status, operator: x.operator,
    })),
  };

  // 3. Запись вперёд по дням. Стойка ЗАПИСЫВАЕТ — и должна видеть, чем занят
  //    ближайший день, а чем нет: «на завтра двенадцать, на четверг пусто» это
  //    указание, кому звонить. Смотрит в БУДУЩЕЕ, поэтому периодом тоже не
  //    фильтруется.
  const FWD_DAYS = 14;
  // EASYMED_REVIEW crm-marketing-medreps-12 — только ЖИВЫЕ заявки (тот же набор,
  // что подстановка у регистратуры, service-picker-modal.js). Доска закрывает
  // заявку («Отказ», «Нецелевой», «Не пришёл») сменой статуса у самой заявки, её
  // строки остаются 'pending': без этой проверки день оставался «занятым», и
  // стойка не звонила заполнить дыру.
  const FWD_LIVE = "('in_process','recall','scheduled','approved')";
  let fwdRaw = db.prepare(`
    SELECT cs.scheduled_date AS day, COUNT(DISTINCT cs.request_id) AS count
      FROM crm_request_services cs
      JOIN crm_requests r ON r.id = cs.request_id
     WHERE cs.status = 'pending' AND cs.scheduled_date IS NOT NULL
       AND r.status IN ${FWD_LIVE}
       AND cs.scheduled_date >= date('now','localtime')
       AND cs.scheduled_date <= date('now','localtime','+${FWD_DAYS - 1} days')
     GROUP BY day`).all();
  if (!fwdRaw.length) {
    // Клиника без построчных услуг всё равно ставит дату в самой заявке.
    fwdRaw = db.prepare(`
      SELECT r.scheduled_date AS day, COUNT(*) AS count
        FROM crm_requests r
       WHERE r.scheduled_date IS NOT NULL AND r.scheduled_date <> ''
         AND r.status IN ${FWD_LIVE}
         AND r.scheduled_date >= date('now','localtime')
         AND r.scheduled_date <= date('now','localtime','+${FWD_DAYS - 1} days')
       GROUP BY day`).all();
  }
  const fwdMap = new Map(fwdRaw.map((x) => [x.day, x.count]));
  const todayFwd = db.prepare("SELECT date('now','localtime') d").get().d;
  const forwardBook = [];
  for (let i = 0; i < FWD_DAYS; i++) {
    const day = db.prepare("SELECT date(?, '+' || ? || ' days') d").get(todayFwd, i).d;
    // Пустые дни на месте: дыра в расписании — это и есть повод позвонить.
    forwardBook.push({ day, count: fwdMap.get(day) || 0 });
  }


  const peakHour = byHour.reduce((best, x) => (x.count > (best ? best.count : 0) ? x : best), null);
  const peakDay = byWeekday.reduce((best, x) => (x.count > (best ? best.count : 0) ? x : best), null);

  // Плоские строки для Excel: одна заявка — одна строка, чтобы стойка могла
  // свести их по-своему, не дожидаясь нового графика.
  const columns = ['Дата', 'Час', 'Имя', 'Телефон', 'Источник', 'Статус', 'Оператор', 'Услуга', 'Дата записи', 'Стал пациентом'];
  const rows = db.prepare(`
    SELECT ${localDate('r.created_at')} AS day, ${localHour('r.created_at')} AS hour,
           r.full_name AS name, r.phone AS phone, r.source AS source, r.status AS status,
           COALESCE(u.full_name, '—') AS operator, COALESCE(s.name, '') AS service,
           COALESCE(r.scheduled_date, '') AS sched, (r.patient_id IS NOT NULL) AS converted
      FROM crm_requests r
      LEFT JOIN users u ON u.id = r.created_by
      LEFT JOIN services s ON s.id = r.service_id
     ${where} ORDER BY r.created_at DESC`).all(...p)
    .map((x) => [x.day, x.hour, seesLeads ? (x.name || '') : '', seesLeads ? (x.phone || '') : '',
      SOURCE_RU[x.source] || x.source || '', STATUS_RU[x.status] || x.status,
      x.operator, seesLeads ? x.service : '', x.sched, x.converted ? 'да' : 'нет']);

  return {
    kpi: {
      total,
      came: kpiRow.came || 0, came_pct: pct(kpiRow.came || 0, total),
      scheduled: kpiRow.scheduled || 0,
      no_show: kpiRow.no_show || 0, no_show_pct: pct(kpiRow.no_show || 0, total),
      lost: kpiRow.lost || 0,
      became_patient: kpiRow.became_patient || 0, became_patient_pct: pct(kpiRow.became_patient || 0, total),
      // CALLCENTER_REVENUE_V1 — «на заявку» делим на ВСЕ заявки периода, а не
      // только на давшие деньги: стоимость стойки несут все звонки, включая
      // пустые, и средний чек по одним удачным льстил бы отчёту.
      revenue,
      paying_patients: money.paying_patients || 0,
      revenue_per_request: total > 0 ? Math.round(revenue / total) : 0,
      with_date: kpiRow.with_date || 0,
      avg_lead_days: lag && lag.d != null ? Math.round(lag.d * 10) / 10 : null,
    },
    peak: {
      hour: peakHour && peakHour.count ? peakHour.hour : null,
      hour_count: peakHour ? peakHour.count : 0,
      weekday: peakDay && peakDay.count ? peakDay.label : null,
      weekday_count: peakDay ? peakDay.count : 0,
    },
    byHour, byWeekday, byDay, byStatus, bySource, byOperator, topServices, byServiceType,
    moneyByOperator, moneyBySource,   // CALLCENTER_MONEY_V1
    sourceConv, stale, forwardBook,
    last30, trend,
    columns, rows,
  };
}
