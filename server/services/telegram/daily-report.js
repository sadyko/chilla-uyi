// DAILY_REPORT_V1 — итог дня в Telegram-группу.
//
// Владелец смотрит выручку, открывая отчёты; раз в день те же цифры могут
// прийти сами. Считаем ровно теми же выражениями, что и экранные отчёты
// (domain/day.js для местных суток, shared/payment-methods.js для «это приход»),
// — иначе сообщение и отчёт однажды разойдутся, и доверять перестанут обоим.
//
// Разделено на две части НАМЕРЕННО: collectDailyReport() ходит в базу,
// formatDailyReport() превращает числа в текст. Текст так можно проверить
// тестом на любых числах, не заводя базу, и в нём видно, что происходит с
// нулями и пустыми разделами.

import { localDate, inLocalRange, today } from '../domain/day.js';
import { outstandingWhere } from '../domain/money.js';
import { INFLOW_SQL, METHOD_RU } from '../../../public/js/shared/payment-methods.js';
import { formatUsd } from '../../../public/js/shared/fx.js';   // USD_PAY_V1
import { CORPORATE_KINDS, GOVERNMENT_KINDS } from '../rpc/reports.js';   // DAILY_REPORT_COVERAGE_V1

const round0 = (n) => Math.round(Number(n) || 0);

// Выручка за день, разложенная по справочнику: отделения, группы услуг — что
// угодно, на что ссылается услуга. dict — таблица справочника, fk — поле услуги.
//
// ДОЛЯ платежа, а не сам платёж. Счёт часто содержит несколько услуг, и
// соединение payments × invoice_items повторяет платёж столько раз, сколько в
// счёте строк: на боевых данных сумма по отделениям выходила 27 млн при
// выручке дня 11,3 млн. Поэтому каждый платёж делится между позициями
// пропорционально их весу в счёте — и разрез сходится с выручкой дня. Счёт на
// ноль (бесплатные услуги) делителем не становится.
//
// Позиции без ссылки в справочнике идут ОТДЕЛЬНОЙ строкой, а не прячутся: на
// боевых данных это одна из самых крупных строк, и молчать о ней значит
// показывать разрез, который не сходится с суммой дня. Подпись в скобках, а не
// в тире: строка печатается как «имя — сумма», и «— без отделения — — 4 150 000»
// читается как опечатка.
//
// EASYMED_REVIEW telegram-3 — вес строки берётся от subtotal, а не от
// total_amount: строки счёта хранят цену ДО скидки (billing.js: subtotal =
// Σ строк, total = subtotal − скидка). При делении на total_amount счёт со
// скидкой раздавал строкам больше, чем было оплачено, и разрезы обгоняли
// «Принято за день». Тот же делитель, что в reports.js (ITEM_DISCOUNT_SQL).
function revenueBy(db, d, dict, fk, noneLabel) {
  return db.prepare(`
    SELECT COALESCE(k.name, '(${noneLabel})') AS name,
           COALESCE(SUM(p.amount * ii.total / i.subtotal), 0) AS total
      FROM payments p
      JOIN invoices i ON i.id = p.invoice_id
      JOIN invoice_items ii ON ii.invoice_id = i.id
      LEFT JOIN services s ON s.id = ii.service_id
      LEFT JOIN ${dict} k ON k.id = ${fk}
     WHERE ${INFLOW_SQL.replace('method', 'p.method')} AND ${inLocalRange('p.paid_at')}
       AND i.subtotal > 0
     GROUP BY k.id, k.name
     ORDER BY total DESC`).all(d, d).map((r) => ({ name: r.name, total: round0(r.total) }));
}

// DAILY_REPORT_COVERAGE_V1 — выставлено за день по типу покрытия.
//
// Счета государству, страховым и компаниям в кассе НЕ оплачиваются — расчёт
// идёт по договору, — поэтому в «Принято за день» их нет вовсе. На живых данных
// это не мелочь: 22.10 госзаказ выставлен на 89,5 млн при 36 млн самооплаты, а
// сообщение показывало только кассу. Виды сворачиваются как в отчётах (reports.js).
//
// DAILY_REPORT_COVERAGE_V2 — у двух сторон РАЗНАЯ база, и это намеренно:
//   · «Сам пациент» — деньги от пациентов за день ЗА ВЫЧЕТОМ возвратов, то есть
//     ровно сумма «Принято за день» (selfTotal передаётся оттуда, а не считается
//     заново — два запроса однажды разошлись бы). В V1 тут стояло выставленное:
//     неоплаченные и долговые счета без вычета возвратов, и строка (95,6 млн)
//     спорила с «Принято» (89,5 млн) в одном сообщении.
//   · плательщики — выставленное за день: «принятого» у них не бывает. Отменённые
//     и возвращённые счета не считаются — деньги по ним не причитаются.
// Оплат в кассе по счетам плательщиков за всю историю базы две (тестовые, август);
// если они появятся, такие деньги попадут в «Сам пациент» — касса их приняла.
export const COVERAGE_RU = [
  ['self', 'Сам пациент'], ['government', 'Государство'],
  ['insurance', 'Страховая'], ['corporate', 'Корпоративный'],
];
function byCoverage(db, d, selfTotal) {
  const q = (list) => list.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT CASE WHEN py.kind IN (${q(CORPORATE_KINDS)}) THEN 'corporate'
                WHEN py.kind IN (${q(GOVERNMENT_KINDS)}) THEN 'government'
                ELSE 'insurance' END AS key,
           COALESCE(SUM(i.total_amount), 0) AS total, COUNT(*) AS n
      FROM invoices i
      JOIN payers py ON py.id = i.payer_id
     WHERE i.status NOT IN ('void', 'refunded') AND ${inLocalRange('i.created_at')}
     GROUP BY key`).all(...CORPORATE_KINDS, ...GOVERNMENT_KINDS, d, d);
  const by = new Map(rows.map((r) => [r.key, r]));
  return COVERAGE_RU.map(([key]) => (key === 'self'
    ? { key, total: round0(selfTotal), invoices: 0 }
    : { key, total: round0(by.get(key)?.total), invoices: by.get(key)?.n || 0 }));
}

// Все цифры за ОДИН местный день. day — 'YYYY-MM-DD'.
export function collectDailyReport(db, day) {
  const d = day || today(db);
  const one = (sql, ...p) => db.prepare(sql).get(...p);

  // Деньги: только приход. Кошелёк исключён — эти деньги клиника получила
  // раньше, когда принимала депозит, и второй раз выручкой они не являются.
  const money = one(
    `SELECT COALESCE(SUM(amount),0) total, COUNT(*) n
       FROM payments WHERE ${INFLOW_SQL} AND ${inLocalRange('paid_at')}`, d, d);

  const byMethod = db.prepare(
    `SELECT method, COALESCE(SUM(amount),0) s, COALESCE(SUM(usd_amount),0) u
       FROM payments WHERE ${INFLOW_SQL} AND ${inLocalRange('paid_at')}
      GROUP BY method ORDER BY s DESC`).all(d, d);

  const invoices = one(
    `SELECT COUNT(*) n FROM invoices
      WHERE status = 'paid' AND ${inLocalRange("COALESCE(paid_at, created_at)")}`, d, d);

  // Долг — величина НЕ дневная: это всё, что висит на сегодня. Помечаем это в
  // тексте, иначе цифру прочтут как «столько задолжали за день».
  const debt = one(
    `SELECT COALESCE(SUM(total_amount - paid_amount),0) s, COUNT(*) n
       FROM invoices WHERE ${outstandingWhere()}`);

  const visits = one(`SELECT COUNT(*) n FROM visits WHERE ${inLocalRange('visit_date')}`, d, d);
  const patients = one(`SELECT COUNT(*) n FROM patients WHERE ${inLocalRange('created_at')}`, d, d);
  const inpatient = one("SELECT COUNT(*) n FROM admissions WHERE status = 'active'");

  // Выручка в разрезе — по отделениям и по группам услуг. Разрез один и тот же,
  // меняется только справочник, поэтому запрос ОДИН (revenueBy) и правило
  // дележа платежа живёт в единственном месте. Третья копия этого правила уже
  // однажды разошлась с двумя первыми и месяцами показывала чужую ставку.
  const byDept = revenueBy(db, d, 'departments', 's.department_id', 'без отделения');
  const byGroup = revenueBy(db, d, 'service_types', 's.type_id', 'без группы');

  // Колл-центр: заявки, заведённые за день, и чем они кончились.
  const crm = one(
    `SELECT COUNT(*) total,
            SUM(status = 'came') came,
            SUM(patient_id IS NOT NULL) became
       FROM crm_requests WHERE ${inLocalRange('created_at')}`, d, d);

  return {
    day: d,
    money: { total: round0(money.total), payments: money.n || 0 },
    byMethod: byMethod.map((r) => ({ method: r.method, total: round0(r.s), usd: Math.round((r.u || 0) * 100) / 100 })),
    invoices_paid: invoices.n || 0,
    debt: { total: round0(debt.s), invoices: debt.n || 0 },
    visits: visits.n || 0,
    patients_new: patients.n || 0,
    inpatient: inpatient.n || 0,
    byDept,
    byGroup,
    byCoverage: byCoverage(db, d, money.total),   // DAILY_REPORT_COVERAGE_V2 — самооплата = «Принято»
    crm: { total: crm.total || 0, came: crm.came || 0, became: crm.became || 0 },
  };
}

const money = (n) => Number(n || 0).toLocaleString('ru-RU').replace(/ /g, ' ');

// Человеческая дата: «19 сентября 2026, пятница». В группе сообщение читают
// подряд за много дней, и «2026-09-19» в этом ряду не читается вовсе.
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
                'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const DAYS = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
export function humanDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return String(iso || '');
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (isNaN(d)) return String(iso);
  return `${Number(m[3])} ${MONTHS[d.getMonth()]}, ${DAYS[d.getDay()]}`;
}

// Строк в разрезе столько, сколько записей в справочнике, а справочник растёт
// без спроса: двадцать отделений — это сообщение, которое в группе листают.
// Показываем крупные, а хвост НЕ проглатываем молча — «и ещё N — сумма» держит
// разрез сходящимся с выручкой дня. Молчаливое обрезание читается как «это всё».
const TOP_ROWS = 8;

function breakdown(L, icon, title, rows) {
  const on = (rows || []).filter((x) => x.total > 0);
  if (!on.length) return;                    // пустой раздел не печатаем вовсе
  L.push('');
  L.push(`${icon} <b>${title}</b>`);
  for (const x of on.slice(0, TOP_ROWS)) L.push(`     ${x.name} — ${money(x.total)}`);
  const rest = on.slice(TOP_ROWS);
  if (rest.length) {
    const sum = rest.reduce((n, x) => n + x.total, 0);
    L.push(`     и ещё ${rest.length} — ${money(sum)}`);
  }
}

export function formatDailyReport(r) {
  const L = [];
  L.push(`📊 <b>Итог дня — ${humanDay(r.day)}</b>`);

  // ДЕНЬГИ. Подпись «за день» стоит прямо у суммы: в группе сообщение читают
  // мельком, и первое число обязано отвечать на вопрос без чтения остального.
  L.push('');
  L.push(`💰 <b>Принято за день: ${money(r.money.total)} сум</b>`);
  for (const m of r.byMethod.filter((x) => x.total > 0)) {
    L.push(`     ${METHOD_RU[m.method] || m.method} — ${money(m.total)}${m.usd ? ` (${formatUsd(m.usd)})` : ''}`);
  }
  if (r.invoices_paid) L.push(`     счетов закрыто — ${r.invoices_paid}`);

  // DAILY_REPORT_COVERAGE_V2 — сразу под кассой. База у строк разная, поэтому
  // подписана у КАЖДОЙ: «принято» у самооплаты (то же число, что выше),
  // «выставлено» у плательщиков. Складывать раздел с «Принято» нельзя — самооплата
  // в нём та же самая.
  const covered = (r.byCoverage || []).filter((x) => x.total > 0);
  if (covered.length) {
    const ru = new Map(COVERAGE_RU);
    L.push('');
    L.push('🏛 <b>По типу покрытия</b>');
    for (const x of covered) {
      const note = x.key === 'self' ? 'принято' : `выставлено, ${x.invoices} сч.`;
      L.push(`     ${ru.get(x.key) || x.key} — ${money(x.total)} (${note})`);
    }
  }

  // РАЗРЕЗЫ ВЫРУЧКИ. Один и тот же день с двух сторон: отделения отвечают
  // «кто заработал», группы услуг — «на чём». Складывать их между собой нельзя,
  // и чтобы это было видно, у каждого раздела свой заголовок, а сумма дня уже
  // названа выше.
  breakdown(L, '🏥', 'По отделениям', r.byDept);
  breakdown(L, '🧾', 'По группам услуг', r.byGroup);

  // ПАЦИЕНТЫ
  L.push('');
  L.push('👥 <b>Пациенты</b>');
  L.push(`     визитов — ${r.visits}`);
  L.push(`     новых карт — ${r.patients_new}`);
  if (r.inpatient) L.push(`     в стационаре сейчас — ${r.inpatient}`);

  // КОЛЛ-ЦЕНТР
  if (r.crm.total) {
    L.push('');
    L.push('📞 <b>Колл-центр</b>');
    L.push(`     заявок — ${r.crm.total}`);
    L.push(`     дошли — ${r.crm.came}`);
    L.push(`     завели карту — ${r.crm.became}`);
  }

  // ДОЛГА В СООБЩЕНИИ НЕТ — владелец убрал его (DAILY_REPORT_V2).
  //
  // Это было единственное число не про этот день: общий долг клиники по всем
  // открытым счетам. Среди дневных цифр оно читалось как «столько задолжали
  // сегодня», и никакая подпись этого до конца не снимала — сообщение про
  // итог дня должно состоять только из чисел этого дня.
  //
  // Считать его collectDailyReport() не перестал: величина нужна экранным
  // отчётам, и выкидывать расчёт ради одной строки в тексте незачем.

  // Пустой день — это тоже факт, и сообщение о нём должно быть короткой фразой,
  // а не таблицей из нулей.
  // День, когда выставлен только госзаказ (кассы нет), — не пустой день.
  const billed = (r.byCoverage || []).some((x) => x.total > 0);
  if (!r.money.total && !r.visits && !r.patients_new && !r.crm.total && !billed) {
    return `📊 <b>Итог дня — ${humanDay(r.day)}</b>\n\nЗа день не было ни оплат, ни визитов.`;
  }

  return L.join('\n');
}
