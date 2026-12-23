// CASHIER_REPORT_V1 — «Отчёты → Отчёт кассира».
//
// Полная картина работы кассы за период: сколько денег пришло, сколько ушло и
// что стоит за каждой строкой. Отличается от сменного X-отчёта («Касса →
// Смены») тем, что смотрит НЕ на смену, а на период: владелец спрашивает «что
// было за месяц», а не «что в кассе у Юлдашевой прямо сейчас».
//
// Доход — это ПЛАТЕЖИ (payments), а не выставленные счета: выставленный и
// неоплаченный счёт денег в кассу не принёс, и складывать его с наличными
// значит показать доход, которого нет. Расход — движения кассы наружу
// (cash_movements kind='out'): инкассация, закупка на месте, возврат.
//
// Время местное (domain/day.js): платёж в 23:40 при UTC+5 иначе попал бы в
// следующие сутки, и суточная касса не сошлась бы с бумажной.

import { localDate, inLocalRange } from '../domain/day.js';
import { inflowSql } from '../../../public/js/shared/payment-methods.js';   // CASH_RECONCILE_V1
import { rateFor } from './fx-rates.js';   // USD_PAY_V1

const METHOD_RU = {
  cash: 'Наличные', card: 'Карта', acquiring: 'Эквайринг',
  transfer: 'Перечисление', online: 'Онлайн', debt: 'В долг', other: 'Прочее',
  usd: 'Доллары',   // USD_PAY_V1
};

const MOVE_RU = {
  collection: 'Инкассация', purchase: 'Закупка', refund: 'Возврат',
  salary: 'Зарплата', other: 'Прочее',
};

const num = (n) => Math.round(Number(n) || 0);

export function cashierReport(db, args, _user) {
  const a = args || {};
  const from = String(a.from || '').slice(0, 10);
  const to = String(a.to || '').slice(0, 10);

  // Филиал живёт на СЧЁТЕ, а не на платеже. Пустой список = все филиалы:
  // так же ведут себя остальные отчёты (см. reports.js), и «ничего не выбрано»
  // не должно означать «ничего не показывать».
  const branchIds = Array.isArray(a.branch_ids) ? a.branch_ids.map(Number).filter(Boolean) : [];
  // CASH_RECONCILE_V1 — «филиал не указан» НЕ значит «денег не было».
  //
  // Счёт наследует филиал у визита, а счёт стационара пишет NULL всегда; на
  // боевой базе таких счетов 849 — больше половины кассы за месяц. Со строгим
  // IN(...) выбор единственного филиала клиники срезал приход вдвое, и касса
  // с отчётом переставали сходиться на ровном месте. Деньги без филиала
  // показываем всегда: спрятанная сумма хуже суммы, приписанной не туда.
  const branchSql = branchIds.length
    ? ` AND (i.branch_id IN (${branchIds.map(() => '?').join(',')}) OR i.branch_id IS NULL)` : '';

  // ---- Поступления -------------------------------------------------------
  //
  // Строка = ОДИН платёж. Услуги и врачи склеиваются через « · », как в чеке:
  // один платёж закрывает счёт целиком, и разносить его по услугам значило бы
  // придумывать, какая часть денег за какую услугу — этого в данных нет.
  const income = db.prepare(`
    SELECT p.id, p.amount, p.method, p.usd_amount, p.fx_rate, ${localDate('p.paid_at')} AS day,
           strftime('%H:%M', p.paid_at, 'localtime') AS at,
           COALESCE(i.invoice_number, '') AS invoice_no,
           COALESCE(pat.full_name, '—')   AS patient,
           COALESCE(cash.full_name, '—')  AS cashier,
           (SELECT group_concat(x.name, ' · ') FROM (
              SELECT DISTINCT COALESCE(s.name, ii.description, 'Услуга') AS name
                FROM invoice_items ii LEFT JOIN services s ON s.id = ii.service_id
               WHERE ii.invoice_id = i.id) x)                     AS services,
           (SELECT group_concat(y.name, ' · ') FROM (
              SELECT DISTINCT u.full_name AS name
                FROM visit_services vs JOIN users u ON u.id = vs.doctor_id
               WHERE vs.visit_id = i.visit_id AND vs.doctor_id IS NOT NULL) y) AS doctors
      FROM payments p
      LEFT JOIN invoices i  ON i.id = p.invoice_id
      LEFT JOIN patients pat ON pat.id = i.patient_id
      LEFT JOIN users cash   ON cash.id = p.cashier_id
     WHERE ${inflowSql('p')} AND ${inLocalRange('p.paid_at')}${branchSql}
     ORDER BY p.paid_at DESC`).all(from, to, ...branchIds);

  // ---- Расходы -----------------------------------------------------------
  //
  // Филиал берём у СМЕНЫ: у движения кассы своего филиала нет, оно
  // принадлежит смене, а смена — филиалу.
  // CASH_RECONCILE_V1 — то же и для расхода, где это было фатально: филиал у
  // смены не заполняет НИ ОДИН путь (open_cash_shift принимает branch_id, но
  // касса его не шлёт), поэтому все 93 смены боевой базы лежат с NULL — и
  // любой выбор филиала давал расход «0» при реальных миллионах.
  const moveBranchSql = branchIds.length
    ? ` AND (sh.branch_id IN (${branchIds.map(() => '?').join(',')}) OR sh.branch_id IS NULL)` : '';
  const expense = db.prepare(`
    SELECT m.id, m.amount, m.article, m.note, m.currency, ${localDate('m.created_at')} AS day,
           strftime('%H:%M', m.created_at, 'localtime') AS at,
           COALESCE(u.full_name, '—') AS author
      FROM cash_movements m
      LEFT JOIN cash_shifts sh ON sh.id = m.shift_id
      LEFT JOIN users u        ON u.id = m.created_by
     WHERE m.kind = 'out' AND ${inLocalRange('m.created_at')}${moveBranchSql}
     ORDER BY m.created_at DESC`).all(from, to, ...branchIds);

  // USD_PAY_V1 — долларовый расход оценивается по курсу OFB того дня; без
  // курса — 0 сумов и пометка, чтобы дыра была видна, а не спрятана.
  // Это стоит ДО итогов: у движения в $ amount — доллары, и сырым в сумы
  // его нельзя (50 долларов не 50 сум расхода).
  const rateMemo = new Map();
  const dayRate = (day) => {
    if (!rateMemo.has(day)) { const r = rateFor(db, day); rateMemo.set(day, r ? r.buy : null); }
    return rateMemo.get(day);
  };
  let unrated = 0;   // доллары без единого курса: в сумах они 0, но об этом надо знать
  for (const r of expense) {
    if (r.currency === 'USD') {
      const rate = dayRate(r.day);
      r.usd = Number(r.amount) || 0;
      r.rate = rate;
      r.amount = rate ? Math.round(r.usd * rate) : 0;
      if (!rate) unrated += r.usd;
    } else { r.usd = null; r.rate = null; }
  }
  const usdCell = (v) => (v == null ? '' : v);
  const round2 = (n) => Math.round(n * 100) / 100;
  // amount платежа в $ уже за вычетом сдачи (change_uzs) — это зачтённое в счёт,
  // поэтому приход в сумах сдачу не включает и отдельно её вычитать не нужно.
  const incomeUsd = round2(income.reduce((n, r) => n + (r.method === 'usd' ? Number(r.usd_amount) || 0 : 0), 0));
  const expenseUsd = round2(expense.reduce((n, r) => n + (r.usd || 0), 0));

  const incomeTotal = income.reduce((n, r) => n + num(r.amount), 0);
  const expenseTotal = expense.reduce((n, r) => n + num(r.amount), 0);

  const incomeColumns = ['Дата', 'Услуга', 'Врач', 'Пациент', 'Способ оплаты', 'Сумма', '$', 'Курс', 'Счёт', 'Кассир'];
  const incomeRows = income.map((r) => [
    r.day + ' ' + (r.at || ''), r.services || '—', r.doctors || '—', r.patient,
    METHOD_RU[r.method] || r.method || '—', num(r.amount),
    r.method === 'usd' ? usdCell(r.usd_amount) : '', r.method === 'usd' ? usdCell(r.fx_rate) : '',
    r.invoice_no || '—', r.cashier,
  ]);

  // Колонки «Комментарий» здесь нет намеренно: у движения кассы всего два
  // текстовых поля — article (статья) и note (на что именно). Они уже заняты
  // «Типом расхода» и «На что»; третья колонка могла бы только повторить одно
  // из них, а пустая графа в отчёте читается как потерянные данные.
  const expenseColumns = ['Дата', 'На что', 'Тип расхода', 'Сумма', '$', 'Курс', 'Провёл'];
  const expenseRows = expense.map((r) => [
    r.day + ' ' + (r.at || ''), r.note || r.article || '—',
    MOVE_RU[r.article] || r.article || '—', num(r.amount),
    usdCell(r.usd), r.currency === 'USD' ? (r.rate || 'нет курса') : '', r.author,
  ]);

  // Плоская выгрузка для кнопки «Скачать Excel» наверху: один лист, где
  // видно и приход, и расход — иначе владельцу пришлось бы качать два файла
  // и сводить их руками.
  // Плоская выгрузка для кнопки «Скачать Excel» наверху: один лист, где виден
  // и приход, и расход — иначе владельцу пришлось бы качать два файла и
  // сводить их руками. Расход пишется со знаком минус: в одном столбце «Сумма»
  // приход и расход обязаны складываться в итог, а не спорить друг с другом.
  const columns = ['Тип', 'Дата', 'Назначение', 'Врач / тип', 'Пациент', 'Способ оплаты', 'Сумма', '$', 'Курс', 'Счёт', 'Провёл'];
  const rows = [
    ...income.map((r) => ['Поступление', r.day + ' ' + (r.at || ''), r.services || '—', r.doctors || '—',
      r.patient, METHOD_RU[r.method] || r.method || '—', num(r.amount),
      r.method === 'usd' ? usdCell(r.usd_amount) : '', r.method === 'usd' ? usdCell(r.fx_rate) : '',
      r.invoice_no || '—', r.cashier]),
    ...expense.map((r) => ['Расход', r.day + ' ' + (r.at || ''), r.note || r.article || '—',
      MOVE_RU[r.article] || r.article || '—', '', '', -num(r.amount),
      r.usd == null ? '' : -r.usd, r.currency === 'USD' ? (r.rate || 'нет курса') : '', '', r.author]),
  ];

  return {
    kpi: { income: incomeTotal, expense: expenseTotal, net: incomeTotal - expenseTotal, income_usd: incomeUsd, expense_usd: expenseUsd, expense_usd_unrated: round2(unrated) },
    income: { columns: incomeColumns, rows: incomeRows, total: incomeTotal },
    expense: { columns: expenseColumns, rows: expenseRows, total: expenseTotal },
    columns, rows,
  };
}
