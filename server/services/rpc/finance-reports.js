// FIN_REPORTS_V1 — «Финансы → Отчёты» (spec §8, §6): один RPC
//   fin_report({kind, from, to, unit: 'UZS'|'USD', month?}) →
//   {kind, from, to, unit, [month], columns, rows, total, notes, row_kinds}
// Виды: cashflow «Движение денег», balances «Остатки», expenses «Затраты»,
// pnl «Финансовый результат», payroll «Зарплата» (один месяц), shifts «Сверка смен».
//
// rows и total — таблица как есть (тот же вид, что у «Отчётов»: подписи по-русски,
// браузер переводит их tr()). total — отдельным полем, не последней строкой, как у
// «Кассы за месяц». row_kinds — по строке: 'group' (строка отчёта), 'item'
// (статья), 'result' (расчётная строка), 'transfer', 'shift' (смена: её ноль —
// «0», не «—»). notes — [{key, vars, text}]:
// key — шаблон для перевода, vars — его поля, text — готовый русский текст.
//
// Деньги считаются по ХРАНИМЫМ курсам (§6): курс операции (fin_entries.rate),
// курс долларового платежа (payments.fx_rate), курс подтверждённого месяца
// зарплаты. rateFor(day) — только для того, у чего своего курса нет. Нет и его —
// вещь не входит в пересчитанный итог, и отчёт называет её («Без курса: …»).
//
// «Поступления от пациентов» — правило DEPOSIT_REVENUE_V1 (inflowSql) по местному
// дню paid_at: то же число, что у дашборда и «Отчётов» за те же дни.

import { requireFin, getStartDay, isDay, ruDay, round2, RpcError } from '../finance/ledger.js';
import { rateFor } from './fx-rates.js';
// FIN_SHIFT_V1 — одно правило ожидаемого смены и её статуса (как во вкладке «Сверка смен»)
import { shiftExpected, shiftStateNow, awaitsReconcile } from './finance-shifts.js';
import { payrollMonthView } from './payroll.js';   // PAYROLL_V1 — одно правило начисленного и выплаченного
import { today, localDate } from '../domain/day.js';
import { inflowSql } from '../../../public/js/shared/payment-methods.js';   // DEPOSIT_REVENUE_V1 — одно правило выручки
import { formatUsd, formatRate } from '../../../public/js/shared/fx.js';

const KINDS = ['cashflow', 'balances', 'expenses', 'pnl', 'payroll', 'shifts'];
const UNITS = ['UZS', 'USD'];
const UNIT_RU = { UZS: 'сум', USD: '$' };
const YM = /^\d{4}-(0[1-9]|1[0-2])$/;

// Места и валюты — в порядке колонок «Движения денег» и строк «Остатков».
const PLACES = [
  { key: 'cash:UZS', account: 'cash', currency: 'UZS', label: 'Касса, сум', col: 'Касса сум' },
  { key: 'cash:USD', account: 'cash', currency: 'USD', label: 'Касса, $', col: 'Касса $' },
  { key: 'card:UZS', account: 'card', currency: 'UZS', label: 'Карта', col: 'Карта' },
  { key: 'bank:UZS', account: 'bank', currency: 'UZS', label: 'Банк', col: 'Банк' },
];
const placeIndex = (account, currency) => PLACES.findIndex((p) => p.account === account && p.currency === currency);

const LINE_LABEL = {
  other_income: 'Прочие операционные доходы',
  vat: 'НДС',
  cost: 'Себестоимость',
  admin: 'Административные расходы',
  finance: 'Финансовые расходы',
  profit_tax: 'Налог на прибыль',
};
const EXPENSE_LINES = ['vat', 'cost', 'admin', 'finance', 'profit_tax'];
const FX_DIFF = 'Курсовые разницы';

// Переводы — своими строками, по направлению (откуда > куда), в этом порядке.
const TRANSFER_LABEL = [
  ['cash:UZS>card:UZS', 'Перевод Касса → Карта'],
  ['card:UZS>cash:UZS', 'Перевод Карта → Касса'],
  ['cash:UZS>bank:UZS', 'Перевод Касса → Банк'],
  ['bank:UZS>cash:UZS', 'Перевод Банк → Касса'],
  ['card:UZS>bank:UZS', 'Перевод Карта → Банк'],
  ['bank:UZS>card:UZS', 'Перевод Банк → Карта'],
  ['cash:UZS>cash:USD', 'Обмен валют: сум → $'],
  ['cash:USD>cash:UZS', 'Обмен валют: $ → сум'],
];
const TRANSFER_OTHER = 'Перевод';

const NO_RATE = 'нет курса';   // ячейка, которую не пересчитать: ни 0, ни часть суммы
const SHIFT_STATUS = { open: 'Открыта', pending: 'Ожидает сверки', confirmed: 'Сверена', empty: 'Пустая' };

// Шаблоны заметок — ключи словаря (i18n-strings.js, блок FIN_REPORTS_V1).
export const NOTE = {
  noRateUsd: 'Без курса: {n} ({days}) — эти доллары не вошли в суммы в сумах',
  noRateUzs: 'Без курса: {n} сум ({days}) — эти суммы не вошли в итог в долларах',
  pendingShifts: 'Не сверены смены ({n}): {list} — их касса ещё не в отчёте.',
  noStart: 'Дата начала учёта не задана — операций «Финансов» в отчёте нет.',
  beforeStart: 'Период начинается раньше даты начала учёта ({d}): расходы и прочие доходы — только с неё.',
  payrollDraft: 'Месяц не подтверждён — начислено по черновику и ещё может измениться.',
  payrollNoRate: 'Нет курса доллара за месяц — начислено в $ не посчитано: {names}',
  payrollRates: 'Выплаты — по курсу дня выплаты, «Начислено» и «Осталось» — по курсу месяца.',
  payrollOverpaid: 'Переплачено: {n} сум — в «Осталось» не вычтено',
  payrollOverpaidUsd: 'Переплачено: {n} — в «Осталось» не вычтено',
  fxNoRate: 'Обмен валют без курса ({days}) — курсовая разница не посчитана.',
  shiftNoRate: 'Смены без курса доллара ({n}): {list} — у них «Разница» и «Безнал» не посчитаны.',
};
const note = (key, vars = {}) => ({ key, vars, text: key.replace(/\{(\w+)\}/g, (_, k) => String(vars[k])) });

const r2 = (v) => round2(v) + 0;   // + 0: без «−0»
const MAX_LISTED = 5;
function dayList(days) {
  const s = [...days].sort();
  return s.slice(0, MAX_LISTED).map(ruDay).join(', ') + (s.length > MAX_LISTED ? ', …' : '');
}

// ---- пересчёт в единицу отчёта ---------------------------------------------

/**
 * Пересчёт суммы currency → target по хранимому курсу stored, без него — по
 * курсу дня. Нет курса — null, и сумма запоминается для заметки «Без курса».
 */
function converter(db, unit) {
  const cache = new Map();
  const rateOf = (day) => {
    if (!cache.has(day)) { const r = rateFor(db, day); cache.set(day, r ? r.buy : null); }
    return cache.get(day);
  };
  const missing = { UZS: { amount: 0, days: new Set() }, USD: { amount: 0, days: new Set() } };
  const miss = (currency, amount, day) => {
    missing[currency].amount += Math.abs(amount);
    missing[currency].days.add(day);
  };
  function to(amount, currency, stored, day, { target = unit, record = true } = {}) {
    const a = Number(amount) || 0;
    if (currency === target || a === 0) return a;
    const rate = stored > 0 ? stored : rateOf(day);
    if (!rate) { if (record) miss(currency, a, day); return null; }
    return currency === 'USD' ? a * rate : a / rate;
  }
  function notes() {
    const out = [];
    if (missing.USD.amount > 0) out.push(note(NOTE.noRateUsd, { n: formatUsd(missing.USD.amount), days: dayList(missing.USD.days) }));
    if (missing.UZS.amount > 0) out.push(note(NOTE.noRateUzs, { n: formatRate(missing.UZS.amount), days: dayList(missing.UZS.days) }));
    return out;
  }
  return { to, rateOf, miss, notes, unit };
}

// ---- общие выборки ----------------------------------------------------------

/** Живые операции периода, кроме остатков на начало; со статьёй и её строкой отчёта. */
function periodEntries(db, from, to) {
  return db.prepare(`
    SELECT e.*, c.name AS category_name, c.report_line, c.system_code
      FROM fin_entries e LEFT JOIN fin_categories c ON c.id = e.category_id
     WHERE e.voided_at IS NULL AND e.kind <> 'opening' AND e.day BETWEEN ? AND ?
     ORDER BY e.day, e.id`).all(from, to);
}

/**
 * Курсовые разницы (§6) по живым парам «сум ↔ $» периода, по их хранимому курсу:
 * покупка $ (сум расход, $ приход) — сум − $ × курс; продажа — $ × курс − сум.
 * Плюс — убыток. В $ — та же разница ÷ курс. Возвращает { total } в единице
 * отчёта и notes: обмен без курса — разница не посчитана, и заметка называет дни.
 */
function fxDifferences(db, from, to, conv) {
  const legs = db.prepare(`
    SELECT * FROM fin_entries
     WHERE voided_at IS NULL AND kind = 'transfer' AND transfer_id IS NOT NULL AND account = 'cash'
       AND transfer_id IN (SELECT transfer_id FROM fin_entries
                            WHERE voided_at IS NULL AND kind = 'transfer' AND currency = 'USD' AND day BETWEEN ? AND ?)
     ORDER BY transfer_id, id`).all(from, to);
  const pairs = new Map();
  for (const e of legs) {
    const p = pairs.get(e.transfer_id) || {};
    p[e.currency] = e;
    pairs.set(e.transfer_id, p);
  }
  let total = 0;
  const noRate = new Set();
  for (const p of pairs.values()) {
    const usd = p.USD;
    const uzs = p.UZS;
    if (!usd || !uzs || usd.direction === uzs.direction) continue;
    const rate = usd.rate > 0 ? usd.rate : uzs.rate > 0 ? uzs.rate : conv.rateOf(usd.day);
    if (!rate) { noRate.add(usd.day); continue; }
    const diff = usd.direction === 'in' ? uzs.amount - usd.amount * rate : usd.amount * rate - uzs.amount;
    total += conv.unit === 'UZS' ? diff : diff / rate;
  }
  return { total, notes: noRate.size ? [note(NOTE.fxNoRate, { days: dayList(noRate) })] : [] };
}

// ---- смены (FIN_SHIFT_V1, миграция 117) -------------------------------------

// Колонки сверки из миграции 117. Пока её нет (или база старая), отчёт читает
// их как NULL: закрытая смена тогда — «Ожидает сверки», как и велит §5.
const RECON_COLUMNS = ['recon_status', 'counted_usd', 'over_short_usd', 'card_amount', 'acquiring_amount',
  'transfer_amount', 'carry_uzs', 'reconciled_by', 'reconciled_at', 'recon_note'];

// Оплаты и движения — одним проходом по таблице, сгруппированные по смене, а не
// подзапросом на каждую смену: за год это тысячи смен × десятки тысяч оплат.
// busy — у смены есть оплаты или движения; noncash — её карта, эквайринг и
// перечисление (для ещё не сверенной смены).
function shiftRows(db, from, to, start) {
  const have = new Set(db.prepare('PRAGMA table_info(cash_shifts)').all().map((c) => c.name));
  const recon = RECON_COLUMNS.map((c) => (have.has(c) ? 's.' + c : 'NULL AS ' + c)).join(', ');
  const day = localDate('s.opened_at');
  return db.prepare(`
    SELECT s.id, s.cashier_id, s.status, s.opening_float, s.opened_at, s.expected_amount, s.expected_usd,
           s.counted_amount, s.over_short, ${recon}, ${day} AS day,
           u.full_name AS cashier_name,
           (COALESCE(pp.n, 0) > 0 OR COALESCE(mm.n, 0) > 0) AS busy,
           COALESCE(pp.noncash, 0) AS noncash
      FROM cash_shifts s
      LEFT JOIN users u ON u.id = s.cashier_id
      LEFT JOIN (SELECT shift_id, COUNT(*) AS n,
                        SUM(CASE WHEN method IN ('card', 'acquiring', 'transfer') THEN amount ELSE 0 END) AS noncash
                   FROM payments WHERE shift_id IS NOT NULL GROUP BY shift_id) pp ON pp.shift_id = s.id
      LEFT JOIN (SELECT shift_id, COUNT(*) AS n FROM cash_movements
                  WHERE shift_id IS NOT NULL GROUP BY shift_id) mm ON mm.shift_id = s.id
     WHERE ${day} BETWEEN ? AND ? AND ${day} >= ?
     ORDER BY day, s.id`).all(from, to, start);
}

// Статус смены — Открыта / Пустая / Сверена / Ожидает сверки — тот же, что во
// вкладке «Сверка смен» (shiftStateNow — правило settleEmptyShifts без записи):
// отчёт только читает. Пустая — сверена сама или сверится сама: ни оплат, ни
// движений, и посчитано не разошлось со стартом. Сверил человек — «Сверена».

const shiftName = (s) => `№ ${s.id} · ${s.cashier_name || ''} · ${ruDay(s.day)}`;
const MAX_SHIFTS = 10;
const shiftList = (list) => list.slice(0, MAX_SHIFTS).map(shiftName).join('; ') + (list.length > MAX_SHIFTS ? '; …' : '');

/**
 * Заметка о сменах периода, чьи деньги ещё не проведены (awaitsReconcile — то же
 * правило, что у «Остатков денег»): ждущие сверки и открытые с оплатами или движениями.
 */
function pendingShiftsNote(db, from, to, start) {
  if (!start) return [];
  const open = shiftRows(db, from, to, start).filter(awaitsReconcile);
  if (!open.length) return [];
  return [note(NOTE.pendingShifts, { n: open.length, list: shiftList(open) })];
}

// ---- виды --------------------------------------------------------------------

function cashflow(db, { from, to }, conv) {
  const groups = new Map();   // ключ строки → {label, kind, order, cells[8], in, out}
  const row = (key, label, kind, order) => {
    if (!groups.has(key)) groups.set(key, { label, kind, order, cells: Array(8).fill(0), in: 0, out: 0 });
    return groups.get(key);
  };
  const entries = periodEntries(db, from, to);
  const legs = new Map();
  for (const e of entries) if (e.kind === 'transfer' && e.transfer_id != null) {
    (legs.get(e.transfer_id) || legs.set(e.transfer_id, []).get(e.transfer_id)).push(e);
  }
  const transferKey = (e) => {
    const pair = legs.get(e.transfer_id) || [];
    const out = pair.find((x) => x.direction === 'out');
    const inn = pair.find((x) => x.direction === 'in');
    const k = out && inn ? `${out.account}:${out.currency}>${inn.account}:${inn.currency}` : '';
    const i = TRANSFER_LABEL.findIndex(([key]) => key === k);
    return i >= 0 ? { key: 't:' + k, label: TRANSFER_LABEL[i][1], order: 1e6 + i } : { key: 't:?', label: TRANSFER_OTHER, order: 2e6 };
  };
  for (const e of entries) {
    let g;
    if (e.kind === 'transfer') {
      const t = transferKey(e);
      g = row(t.key, t.label, 'transfer', t.order);
    } else {
      // Оплаты и депозиты пациентов — самые большие строки — первыми, дальше статьи по порядку.
      const first = { patient_payments: -2, patient_deposits: -1 }[e.system_code];
      g = row('c:' + (e.category_id ?? 0), e.category_name || 'Без статьи', 'item', first ?? (e.category_id ?? 1e5));
    }
    const p = placeIndex(e.account, e.currency);
    g.cells[p * 2 + (e.direction === 'in' ? 0 : 1)] += e.amount;
    const v = conv.to(e.amount, e.currency, e.rate, e.day);
    if (v != null) g[e.direction] += v;
  }
  const list = [...groups.values()].sort((a, b) => a.order - b.order);
  const rows = list.map((g) => [g.label, ...g.cells.map(r2), r2(g.in), r2(g.out)]);
  const u = UNIT_RU[conv.unit];
  const columns = ['Статья', ...PLACES.flatMap((p) => [p.col + ': приход', p.col + ': расход']),
    'Итого приход, ' + u, 'Итого расход, ' + u];
  const total = ['Итого', ...columns.slice(1).map((_, i) => r2(rows.reduce((s, r) => s + r[i + 1], 0)))];
  return { columns, rows, total, row_kinds: list.map((g) => g.kind), notes: [] };
}

function balances(db, { from, to }, conv) {
  // На начало — всё до первого дня периода и остатки на начало (они «на начало дня
  // начала учёта»: если период начинается раньше, они всё равно на начало).
  const sum = db.prepare(`
    SELECT account, currency,
           COALESCE(SUM(CASE WHEN (kind <> 'opening' AND day < ?) OR (kind = 'opening' AND day <= ?)
                             THEN CASE direction WHEN 'in' THEN amount ELSE -amount END END), 0) AS open,
           COALESCE(SUM(CASE WHEN kind <> 'opening' AND day BETWEEN ? AND ? AND direction = 'in'  THEN amount END), 0) AS inn,
           COALESCE(SUM(CASE WHEN kind <> 'opening' AND day BETWEEN ? AND ? AND direction = 'out' THEN amount END), 0) AS out
      FROM fin_entries WHERE voided_at IS NULL GROUP BY account, currency`).all(from, to, from, to, from, to);
  const by = new Map(sum.map((x) => [x.account + ':' + x.currency, x]));
  const rows = PLACES.map((p) => {
    const x = by.get(p.key) || { open: 0, inn: 0, out: 0 };
    return [p.label, r2(x.open), r2(x.inn), r2(x.out), r2(x.open + x.inn - x.out)];
  });
  // Итог — в сумах и в $ (§8), по курсу последнего дня периода (не по хранимым:
  // остаток в $ на конец стоит столько, сколько стоит $ в этот день). В единице
  // отчёта — строкой итога, в другой — последней строкой таблицы (и в Excel).
  // Нет курса — место в другой валюте не входит в итог, заметка его называет.
  const rate = conv.rateOf(to);
  const totalIn = (unit) => {
    const totals = [0, 0, 0, 0];
    PLACES.forEach((p, i) => {
      const vals = rows[i].slice(1);
      if (p.currency !== unit && !rate) {
        if (vals.some((v) => v !== 0)) conv.miss(p.currency, vals[3] || vals[0], to);
        return;
      }
      vals.forEach((v, j) => {
        totals[j] += p.currency === unit ? v : p.currency === 'USD' ? v * rate : v / rate;
      });
    });
    return ['Итого, ' + UNIT_RU[unit], ...totals.map(r2)];
  };
  const other = conv.unit === 'UZS' ? 'USD' : 'UZS';
  return {
    columns: ['Место', 'На начало', 'Приход', 'Расход', 'На конец'],
    rows: [...rows, totalIn(other)], total: totalIn(conv.unit),
    row_kinds: [...rows.map(() => 'item'), 'result'], notes: [],
  };
}

/**
 * Строки отчёта со статьями: { line: { items: [{name, cols[3], value}], cols[3], total } },
 * колонки — Касса, Карта, Банк; расход — out − in. fx — курсовые разницы (§6):
 * последняя статья финансовых расходов, из кассы.
 *
 * На экране всё сходится и в $, где деление дробит копейки: колонки статьи
 * округлены, её итог — сумма округлённых колонок, строка отчёта — сумма
 * округлённых статей.
 */
function byReportLine(db, from, to, conv, lines, fx = 0) {
  const cats = Object.fromEntries(lines.map((l) => [l, new Map()]));
  for (const e of periodEntries(db, from, to)) {
    if (e.kind === 'transfer' || !cats[e.report_line]) continue;
    const v = conv.to(e.amount, e.currency, e.rate, e.day);
    if (v == null) continue;
    const sign = (e.report_line === 'other_income') === (e.direction === 'in') ? 1 : -1;
    const map = cats[e.report_line];
    const c = map.get(e.category_id) || { id: e.category_id, name: e.category_name, cols: [0, 0, 0] };
    c.cols[['cash', 'card', 'bank'].indexOf(e.account)] += sign * v;
    map.set(e.category_id, c);
  }
  const out = {};
  for (const l of lines) {
    const list = [...cats[l].values()].sort((a, b) => a.id - b.id);
    if (l === 'finance' && fx) list.push({ name: FX_DIFF, cols: [fx, 0, 0] });
    const items = list.map((c) => {
      const cols = c.cols.map(r2);
      return { name: c.name, cols, value: r2(cols[0] + cols[1] + cols[2]) };
    });
    const cols = [0, 1, 2].map((j) => r2(items.reduce((s, c) => s + c.cols[j], 0)));
    out[l] = { items, cols, total: r2(cols[0] + cols[1] + cols[2]) };
  }
  return out;
}

function expenses(db, { from, to }, conv) {
  const fx = fxDifferences(db, from, to, conv);
  const lines = byReportLine(db, from, to, conv, EXPENSE_LINES, fx.total);
  const rows = [];
  const kinds = [];
  for (const l of EXPENSE_LINES) {
    const L = lines[l];
    if (!L.items.length) continue;
    rows.push([LINE_LABEL[l], ...L.cols, L.total]); kinds.push('group');
    for (const c of L.items) { rows.push([c.name, ...c.cols, c.value]); kinds.push('item'); }
  }
  const groups = rows.filter((_, i) => kinds[i] === 'group');
  const total = ['Итого', ...[1, 2, 3, 4].map((i) => r2(groups.reduce((s, r) => s + r[i], 0)))];
  return { columns: ['Статья', 'Из кассы', 'С карты', 'Из банка', 'Итого'], rows, total, row_kinds: kinds, notes: fx.notes };
}

/**
 * «Поступления от пациентов» в единице отчёта: каждый платёж, кроме кошелька
 * (inflowSql), по местному дню paid_at. Долларовый платёж — по своему курсу.
 */
function patientRevenue(db, from, to, conv) {
  const day = localDate('p.paid_at');
  const groups = db.prepare(`
    SELECT ${day} AS day, (p.method = 'usd' AND p.fx_rate > 0) AS own, p.fx_rate AS rate, SUM(p.amount) AS s
      FROM payments p
     WHERE ${inflowSql('p')} AND ${day} BETWEEN ? AND ?
     GROUP BY day, own, CASE WHEN p.method = 'usd' AND p.fx_rate > 0 THEN p.fx_rate END`).all(from, to);
  let total = 0;
  for (const g of groups) {
    const v = conv.to(g.s, 'UZS', g.own ? g.rate : null, g.day);
    if (v != null) total += v;
  }
  return total;
}

function pnl(db, { from, to }, conv) {
  const fx = fxDifferences(db, from, to, conv);
  const L = byReportLine(db, from, to, conv, ['other_income', ...EXPENSE_LINES], fx.total);
  const rev = r2(patientRevenue(db, from, to, conv));
  const v = Object.fromEntries(Object.entries(L).map(([k, x]) => [k, x.total]));
  const rows = [];
  const kinds = [];
  const line = (key, label, value) => {
    rows.push([label, value]); kinds.push('group');
    for (const c of (key && L[key].items) || []) {
      if (c.value !== 0) { rows.push([c.name, c.value]); kinds.push('item'); }
    }
  };
  const result = (label, value) => { rows.push([label, r2(value)]); kinds.push('result'); return r2(value); };
  line(null, 'Поступления от пациентов', rev);
  line('other_income', LINE_LABEL.other_income, v.other_income);
  line('vat', LINE_LABEL.vat, v.vat);
  const net = result('Чистая выручка', rev + v.other_income - v.vat);
  line('cost', LINE_LABEL.cost, v.cost);
  const gross = result('Валовая прибыль', net - v.cost);
  line('admin', LINE_LABEL.admin, v.admin);
  const operating = result('Прибыль от основной деятельности', gross - v.admin);
  line('finance', LINE_LABEL.finance, v.finance);
  const beforeTax = result('Прибыль до налогообложения', operating - v.finance);
  line('profit_tax', LINE_LABEL.profit_tax, v.profit_tax);
  return {
    columns: ['Строка отчёта', 'Сумма, ' + UNIT_RU[conv.unit]],
    rows, total: ['Чистая прибыль', r2(beforeTax - v.profit_tax)], row_kinds: kinds, notes: fx.notes,
  };
}

function lastDayOf(month) {
  const [y, m] = month.split('-').map(Number);
  return month + '-' + String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0');
}

/**
 * PAYROLL_V1 §7 — строка сотрудника: «Начислено», «Выплачено» и «Осталось» в
 * валюте оклада — те же числа, что на вкладке «Зарплата» (payroll_month_get):
 * правило одно, rpc/payroll.js. Здесь только итоги в единице отчёта.
 */
function payroll(db, { month }, conv) {
  const view = payrollMonthView(db, month);
  const confirmed = view.status === 'confirmed';
  // Курс месяца (§7) — тот же, что у вкладки: у подтверждённого — сохранённый, у
  // черновика — курс последнего дня месяца (у текущего месяца — сегодня).
  const t = today(db);
  const end = lastDayOf(month);
  const rateDay = view.rate_day || (end < t ? end : t);
  const monthRate = view.rate > 0 ? view.rate : null;

  const list = view.lines.map((l) => ({ name: l.full_name, currency: l.currency, owed: l.owed, paid: l.paid, left: l.left }));
  const cell = (x) => (x == null ? NO_RATE : r2(x));
  const rows = list.map((p) => [p.name, UNIT_RU[p.currency], cell(p.owed), cell(p.paid), cell(p.left)]);

  const payouts = db.prepare(`
    SELECT e.* FROM fin_entries e
     WHERE e.kind = 'payout' AND e.voided_at IS NULL AND e.payroll_month = ? AND e.employee_id IS NOT NULL
     ORDER BY e.id`).all(month);
  // «Выплачено» в итоге (§6, хранимые курсы) — каждая выплата по своему курсу, у
  // сумовой без него — по курсу дня выплаты: те же деньги, что «Заработная плата»
  // в «Движении денег».
  let paidTotal = 0;
  let otherCurrency = false;
  for (const e of payouts) {
    const v = conv.to(e.amount, e.currency, e.rate, e.day);
    if (v != null) paidTotal += v;
    if (e.currency !== conv.unit) otherCurrency = true;
  }
  // «Начислено» и «Осталось» в итоге — по курсу месяца: остаток — долг в валюте
  // оклада, и стоит он столько, сколько этот месяц. «Осталось» — сумма долгов, как
  // «Итого» вкладки «Зарплата»: переплата одному не уменьшает долг другим, её
  // сумма — заметкой «Переплачено». Поэтому итог «Осталось» не обязан равняться
  // «Начислено» − «Выплачено».
  let owedTotal = 0;
  let leftTotal = 0;
  let overpaid = 0;
  for (const p of list) {
    const at = (x) => (x == null ? null : conv.to(x, p.currency, monthRate, rateDay, { record: false }));
    if (p.currency !== conv.unit && !(monthRate > 0)) {
      const lost = [p.owed, p.left].find((x) => x != null && x !== 0);
      if (lost != null) conv.miss(p.currency, lost, rateDay);
    }
    const o = at(p.owed);
    const l = at(p.left);
    if (o != null) owedTotal += o;
    if (l != null && l > 0) leftTotal += l;
    else if (l != null && l < 0) overpaid -= l;
  }
  const notes = [];
  // Черновик — только если месяц начат: есть его строка или строки сотрудников.
  if (!confirmed && (view.status || view.lines.some((l) => l.filled))) notes.push(note(NOTE.payrollDraft));
  const noRate = list.filter((p) => p.owed == null).map((p) => p.name);
  if (noRate.length) notes.push(note(NOTE.payrollNoRate, { names: noRate.join(', ') }));
  if (otherCurrency) notes.push(note(NOTE.payrollRates));
  if (r2(overpaid) > 0) {
    notes.push(conv.unit === 'USD'
      ? note(NOTE.payrollOverpaidUsd, { n: formatUsd(overpaid) })
      : note(NOTE.payrollOverpaid, { n: formatRate(overpaid) }));
  }
  return {
    columns: ['Сотрудник', 'Валюта', 'Начислено', 'Выплачено', 'Осталось'],
    rows, total: ['Итого, ' + UNIT_RU[conv.unit], '', r2(owedTotal), r2(paidTotal), r2(leftTotal)],
    row_kinds: rows.map(() => 'item'), notes,
  };
}

function shifts(db, { from, to, start }, conv) {
  const u = UNIT_RU[conv.unit];
  const columns = ['Смена №', 'Кассир', 'День смены', 'Ожидалось, сум', 'Посчитано, сум', 'Ожидалось, $', 'Посчитано, $',
    'Разница, ' + u, 'Безнал, ' + u, 'Статус', 'Кто сверил'];
  const list = start ? shiftRows(db, from, to, start) : [];
  const names = new Map(db.prepare('SELECT id, full_name FROM users').all().map((x) => [x.id, x.full_name]));
  // Курс сверки смены (§6, хранимый): тот, по которому проведён её излишек $ —
  // живая долларовая проводка смены (kind 'shift'), сначала строка излишка.
  // Нет такой — курс дня смены.
  const shiftRate = new Map();
  for (const x of db.prepare(`
      SELECT e.shift_id, e.rate FROM fin_entries e LEFT JOIN fin_categories c ON c.id = e.category_id
       WHERE e.voided_at IS NULL AND e.kind = 'shift' AND e.currency = 'USD' AND e.rate > 0
         AND e.shift_id IS NOT NULL AND e.day BETWEEN ? AND ?
       ORDER BY e.shift_id, (c.system_code = 'cash_over_short') DESC, e.id DESC`).all(from, to)) {
    if (!shiftRate.has(x.shift_id)) shiftRate.set(x.shift_id, x.rate);
  }
  const noRate = [];
  const rows = list.map((s) => {
    const state = shiftStateNow(s);
    const done = s.recon_status === 'confirmed';
    let expUzs = s.expected_amount;
    let expUsd = s.expected_usd;
    if (s.status === 'open' || expUzs == null) {
      const e = shiftExpected(db, s);   // что должно лежать в ящике — как в «Сверке смен»
      expUzs = e.uzs; expUsd = e.usd;
    }
    // Пересчёт в единицу отчёта; любая ненулевая часть без курса — вся ячейка
    // «нет курса»: ни 0, ни сумма без неё.
    let lost = false;
    const cell = (parts) => {
      let sum = 0;
      for (const [amount, currency] of parts) {
        const v = conv.to(Number(amount) || 0, currency, shiftRate.get(s.id), s.day, { record: false });
        if (v == null) { lost = true; return NO_RATE; }
        sum += v;
      }
      return r2(sum);
    };
    const diff = done ? cell([[s.over_short, 'UZS'], [s.over_short_usd, 'USD']]) : '';
    const nc = done ? (Number(s.card_amount) || 0) + (Number(s.acquiring_amount) || 0) + (Number(s.transfer_amount) || 0)
      : Number(s.noncash) || 0;
    const noncash = cell([[nc, 'UZS']]);
    if (lost) noRate.push(s);
    return [
      '№ ' + s.id, s.cashier_name || '', ruDay(s.day),
      r2(Number(expUzs) || 0), done ? r2(Number(s.counted_amount) || 0) : '',
      r2(Number(expUsd) || 0), done ? r2(Number(s.counted_usd) || 0) : '',
      diff, noncash,
      SHIFT_STATUS[state], done && s.reconciled_by != null ? (names.get(s.reconciled_by) || '') : '',
    ];
  });
  const col = (i) => r2(rows.reduce((acc, r) => acc + (typeof r[i] === 'number' ? r[i] : 0), 0));
  const notes = noRate.length ? [note(NOTE.shiftNoRate, { n: noRate.length, list: shiftList(noRate) })] : [];
  return {
    columns, rows, total: ['Итого', '', '', col(3), col(4), col(5), col(6), col(7), col(8), '', ''],
    row_kinds: rows.map(() => 'shift'), notes,
  };
}

const BUILD = { cashflow, balances, expenses, pnl, payroll, shifts };

// ---- RPC ---------------------------------------------------------------------

export function finReport(db, args, user) {
  requireFin(user);
  const a = args || {};
  const kind = a.kind;
  if (!KINDS.includes(kind)) throw new RpcError('Неизвестный вид отчёта.', 400);
  const unit = a.unit == null || a.unit === '' ? 'UZS' : a.unit;
  if (!UNITS.includes(unit)) throw new RpcError('Валюта отчёта — сум или $.', 400);

  const p = { kind, unit };
  if (kind === 'payroll') {
    const month = a.month == null || a.month === '' ? today(db).slice(0, 7) : String(a.month);
    if (!YM.test(month)) throw new RpcError('Месяц — в виде ГГГГ-ММ.', 400);
    p.month = month; p.from = month + '-01'; p.to = lastDayOf(month);
  } else {
    if (!isDay(a.from) || !isDay(a.to)) throw new RpcError('Период — даты в виде ГГГГ-ММ-ДД.', 400);
    if (a.from > a.to) throw new RpcError('Начало периода позже конца.', 400);
    p.from = a.from; p.to = a.to;
  }
  const start = getStartDay(db);
  const conv = converter(db, unit);
  const res = BUILD[kind](db, { ...p, start }, conv);

  const notes = [];
  if (kind !== 'payroll' && !start) notes.push(note(NOTE.noStart));
  // Выручку считают платежи — за весь период; операций до даты начала нет.
  if (kind === 'pnl' && start && p.from < start) notes.push(note(NOTE.beforeStart, { d: ruDay(start) }));
  // Остаток на конец копится с даты начала (§3: «Остатки» всегда называют смены,
  // чья касса ещё не проведена) — смены до периода тоже; остальные — за период.
  if (kind === 'balances') notes.push(...pendingShiftsNote(db, start, p.to, start));
  else if (['cashflow', 'expenses', 'pnl'].includes(kind)) notes.push(...pendingShiftsNote(db, p.from, p.to, start));
  notes.push(...res.notes, ...conv.notes());
  return { ...p, columns: res.columns, rows: res.rows, total: res.total, row_kinds: res.row_kinds, notes };
}
