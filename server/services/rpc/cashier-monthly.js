// CASHIER_MONTHLY_V1 — «Касса за месяц»: по строке на день — курс OFB, приход и
// расход в сумах (из них в долларах), итог в сумах и в долларах по курсу дня.
// FIN_SHIFT_V1 — спека §9: «Сдано (инкассация, казначейство)» и «Получено на
// размен» — свои колонки, в расход они не входят; итог = приход − расход −
// сдано + получено на размен (то, что осталось в ящике).
// CASH_DEPOSIT_V1 — «Депозиты без пациента» (сумы и доллары отдельно: курса у
// внесения нет) — свои колонки после итога, как своя строка «Отчёта кассира»: в ящике
// они лежат, но в итог не входят — выручкой станут в день прикрепления к пациенту.
//
// Каждый день считает САМ «Отчёт кассира» (cashierReport за этот один день):
// поэтому дни месяца складываются ровно в отчёт кассира за месяц и спорить
// двум отчётам не о чем. Месяц — это ~31 короткий запрос; для кассы клиники
// это доли секунды. Если когда-нибудь станет медленно, лечится одним запросом
// за весь период с группировкой по местному дню (а не 31 вызовом); сверять его
// надо тем же тестом «дни складываются в отчёт кассира».

import { cashierReport } from './cashier-report.js';
import { rateFor } from './fx-rates.js';
import { today } from '../domain/day.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const YM = /^\d{4}-\d{2}$/;
const MAX_DAYS = 366;
const round2 = (n) => Math.round(n * 100) / 100;

// Дата должна пережить круг через календарь: «2026-11-31» превратилась бы в
// 1 декабря и показала бы деньги одного дня под именем другого.
function realDate(ymd) {
  if (!YMD.test(ymd)) return false;
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)));
  return d.toISOString().slice(0, 10) === ymd;
}
function nextDay(ymd) {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10) + 1));
  return d.toISOString().slice(0, 10);
}
const ru = (ymd) => `${ymd.slice(8, 10)}.${ymd.slice(5, 7)}.${ymd.slice(0, 4)}`;
const SOURCE_RU = { ofb: 'OFB', manual: 'вручную' };
const NO_RATE = 'нет курса';

// Спека зовёт отчёт по месяцу ({month:'ГГГГ-ММ'}, по умолчанию — текущий);
// from/to — то же самое для любого периода. Месяц разворачивается в from/to,
// дальше путь один.
function periodOf(a, db) {
  if (!a.from && !a.to) {
    const month = a.month ? String(a.month) : today(db).slice(0, 7);
    const m = +month.slice(5, 7);
    if (!YM.test(month) || m < 1 || m > 12) throw new RpcError('Месяц — в виде ГГГГ-ММ.', 400);
    const last = new Date(Date.UTC(+month.slice(0, 4), m, 0)).getUTCDate();
    return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
  }
  return { from: String(a.from || '').slice(0, 10), to: String(a.to || '').slice(0, 10) };
}

export function cashierMonthly(db, args, user) {
  const a = args || {};
  const period = periodOf(a, db);
  const from = period.from;
  let to = period.to;
  if (!YMD.test(from) || !YMD.test(to)) throw new RpcError('Период — даты в виде ГГГГ-ММ-ДД.', 400);
  if (!realDate(from) || !realDate(to)) {
    throw new RpcError('Такой даты нет в календаре: ' + (realDate(from) ? to : from) + '.', 400);
  }
  if (from > to) throw new RpcError('Начало периода позже конца.', 400);
  const t = today(db);
  if (to > t) to = t;   // будущие дни — пустые строки, их не показываем
  const days = [];
  for (let d = from; d <= to; d = nextDay(d)) {
    days.push(d);
    if (days.length > MAX_DAYS) throw new RpcError('Период больше 366 дней — выберите короче.', 400);
  }
  const branch_ids = Array.isArray(a.branch_ids) ? a.branch_ids : [];

  const columns = ['Дата', 'Курс', 'Источник курса', 'Приход, сум', 'Приход: из них $',
    'Расход, сум', 'Расход: из них $', 'Сдано (инкассация, казначейство), сум', 'Сдано: из них $',
    'Получено на размен, сум', 'Итог, сум', 'Итог в $',
    'Депозиты без пациента, сум', 'Депозиты без пациента, $'];
  let unrated = 0;
  const rows = days.map((d) => {
    const k = cashierReport(db, { from: d, to: d, branch_ids }, user).kpi;
    const dep = k.unassigned_deposits || { uzs: 0, usd: 0 };
    const rate = rateFor(db, d);
    // Расход (и сдано) в $ без единого курса в сумах равен 0 — день помечается,
    // чтобы дыра была видна, а не прочиталась как «ничего не потратили».
    const dayUnrated = (k.expense_usd_unrated || 0) + (k.handover_usd_unrated || 0);
    const noRate = dayUnrated > 0;
    unrated += dayUnrated;
    return [
      ru(d),
      rate ? rate.buy : '',
      noRate ? NO_RATE : rate ? (SOURCE_RU[rate.source] || rate.source) : '—',
      k.income, k.income_usd, k.expense, k.expense_usd,
      k.handed_over, k.handed_over_usd, k.change_received,
      k.net,
      rate ? round2(k.net / rate.buy) : '',
      dep.uzs, dep.usd,
    ];
  });

  // «Итого» — отдельным полем, а не последней строкой: так колонки rows
  // по-прежнему складываются в отчёт кассира, и итог не удвоит сумму при
  // выгрузке. «Итог в $» — сумма дней, каждый по своему курсу; курс пуст.
  unrated = round2(unrated);
  const sum = (i) => round2(rows.reduce((s, r) => s + (typeof r[i] === 'number' ? r[i] : 0), 0));
  const total = ['Итого', '', unrated > 0 ? `${NO_RATE}: $${unrated}` : '',
    sum(3), sum(4), sum(5), sum(6), sum(7), sum(8), sum(9), sum(10), sum(11), sum(12), sum(13)];
  return { columns, rows, total, expense_usd_unrated: unrated };
}
