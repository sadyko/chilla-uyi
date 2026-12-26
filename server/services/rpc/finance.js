// FIN_LEDGER_V1 — «Финансы»: места денег (Касса сум и $, Карта, Банк), дата
// начала и остатки на начало, статьи, операции и остатки мест.
//
// Только администратор и финансист (requireFin, с учётом доп. ролей). Любое
// действие с деньгами — после даты начала (requireStart); без неё работают
// только настройки, сама дата и список статей.
//
// Операцию никогда не удаляют: ошибку отменяют с причиной и вводят заново.
// Общие правила строки — server/services/finance/ledger.js.

import { today } from '../domain/day.js';
import { rateFor } from './fx-rates.js';
import {
  RpcError, requireFin, requireStart, getStartDay, isDay, ruDay, round2, MAX_MONEY, MAX_USD,
  ACCOUNTS, CURRENCIES, KINDS, checkDay, insertEntry, voidEntries, DryRun, withDryRun,
} from '../finance/ledger.js';
import { unreconciledShifts } from './finance-shifts.js';   // FIN_SHIFT_V1 — одно правило ожидаемого смены
import { parseRate, formatRate, RATE_MIN, RATE_MAX } from '../../../public/js/shared/fx.js';

export { RpcError };

const now = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";

// Строки финансового результата (§3). Порядок — как в отчёте.
export const REPORT_LINES = Object.freeze([
  { code: 'other_income', label: 'Прочие операционные доходы' },
  { code: 'vat', label: 'НДС' },
  { code: 'cost', label: 'Себестоимость' },
  { code: 'admin', label: 'Административные расходы' },
  { code: 'finance', label: 'Финансовые расходы' },
  { code: 'profit_tax', label: 'Налог на прибыль' },
  { code: 'none', label: 'Только движение денег' },
]);
const LINE_CODES = REPORT_LINES.map((l) => l.code);

// Остатки на начало: поле формы → место и валюта.
const OPENING_PLACES = [
  { key: 'cash_uzs', account: 'cash', currency: 'UZS' },
  { key: 'cash_usd', account: 'cash', currency: 'USD' },
  { key: 'card', account: 'card', currency: 'UZS' },
  { key: 'bank', account: 'bank', currency: 'UZS' },
];

const addDays = (ymd, n) => new Date(Date.parse(ymd + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

const noRate = (day) => `Нет курса доллара на ${ruDay(day)} — впишите его на вкладке «Курс доллара».`;

// ---- дата начала ------------------------------------------------------------------

/** Живые остатки на начало: { cash_uzs, cash_usd, card, bank }. */
function openingsOf(db) {
  const out = { cash_uzs: 0, cash_usd: 0, card: 0, bank: 0 };
  const rows = db.prepare(`SELECT account, currency, SUM(amount) s FROM fin_entries
                            WHERE kind = 'opening' AND voided_at IS NULL GROUP BY account, currency`).all();
  for (const r of rows) {
    const p = OPENING_PLACES.find((x) => x.account === r.account && x.currency === r.currency);
    if (p) out[p.key] = round2(r.s);
  }
  return out;
}

/** Курс на живых остатках на начало (сначала — на долларовом), или null. */
function openingRate(db) {
  const r = db.prepare(`SELECT rate FROM fin_entries WHERE kind = 'opening' AND voided_at IS NULL
                         ORDER BY currency = 'USD' DESC, id LIMIT 1`).get();
  return r && r.rate != null ? r.rate : null;
}

/** Вписанный курс: проверен parseRate; не вписан — null. */
function typedRate(a) {
  if (a.rate === undefined || a.rate === null || a.rate === '') return null;
  const r = parseRate(a.rate);
  if (r === null) throw new RpcError('Курс — число от 1 000 до 100 000, до двух знаков после запятой.', 400);
  return r;
}

/**
 * Почему дату начала уже не изменить (текст), или null. §3: «пока нет операций,
 * кроме остатков на начало» — отменённая операция тоже считается: она осталась
 * в списке со своей датой.
 */
function startLock(db) {
  const ops = db.prepare("SELECT COUNT(*) n FROM fin_entries WHERE kind <> 'opening'").get().n;
  if (ops > 0) return 'Дату начала менять нельзя: уже введены операции.';
  // FIN_SHIFT_V1 — запирает только смена, которую сверил человек. «Пустая»
  // (сверена сама: recon_status 'confirmed', reconciled_by пуст) денег не провела.
  const n = db.prepare(`SELECT COUNT(*) n FROM cash_shifts
                         WHERE recon_status = 'confirmed' AND reconciled_by IS NOT NULL`).get().n;
  if (n > 0) return 'Дату начала менять нельзя: уже есть сверенные смены.';
  return null;
}

export function finSettingsGet(db, _args, user) {
  requireFin(user);
  return {
    start_day: getStartDay(db),
    today: today(db),
    openings: openingsOf(db),
    opening_rate: openingRate(db),
    start_locked: startLock(db),
  };
}

/**
 * Записать остатки на начало на день day (прежние живые уже отменены). Курс —
 * вписанный (typed) или курс дня; доллары без курса — отказ.
 */
function postOpenings(db, day, values, user, typed = null) {
  const ofDay = rateFor(db, day);
  const rate = typed ?? (ofDay ? ofDay.buy : null);
  if (values.cash_usd > 0 && rate === null) throw new RpcError(noRate(day), 400);
  for (const p of OPENING_PLACES) {
    const amount = values[p.key];
    if (!(amount > 0)) continue;   // ноль — без записи
    insertEntry(db, { day, account: p.account, currency: p.currency, direction: 'in', amount, rate, kind: 'opening' }, user);
  }
}

function voidOpenings(db, user, reason) {
  return db.prepare(`UPDATE fin_entries SET voided_at = ${now}, voided_by = ?, void_reason = ?
                      WHERE kind = 'opening' AND voided_at IS NULL`).run(user.id, reason).changes;
}

export function finStartSet(db, args, user) {
  requireFin(user);
  const day = args && args.day;
  if (!isDay(day)) throw new RpcError('Дата — существующий день в виде ГГГГ-ММ-ДД.', 400);
  const t = today(db);
  if (day > t) throw new RpcError('Дата начала не может быть позже сегодняшнего дня.', 400);
  // Опечатка в годе (2016 вместо 2026) иначе открыла бы годы пустого учёта.
  if (day < addDays(t, -366)) throw new RpcError('Дата начала — не раньше чем за год до сегодня.', 400);
  return db.transaction(() => {
    const prev = getStartDay(db);
    if (prev === day) return { start_day: day };
    const lock = startLock(db);
    if (lock) throw new RpcError(lock, 400);
    // Остатки на начало — всегда на дату начала: при переносе даты те же суммы
    // переписываются на новый день (прежние записи отменены, не удалены). Курс —
    // их записанный (§6: деньги по записанному курсу; вписанный руками не теряется),
    // курс нового дня — только если записанного нет.
    const values = openingsOf(db);
    const rate = openingRate(db);
    voidOpenings(db, user, 'Дата начала перенесена');
    postOpenings(db, day, values, user, rate);
    db.prepare('UPDATE fin_settings SET start_day = ? WHERE id = 1').run(day);
    return { start_day: day };
  })();
}

// ---- остатки на начало -----------------------------------------------------------

function openingAmount(v, currency) {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new RpcError('Остатки: впишите все четыре суммы (0 — если денег нет).', 400);
  }
  if (v > (currency === 'USD' ? MAX_USD : MAX_MONEY)) throw new RpcError('Сумма слишком большая.', 400);
  if (currency === 'USD') {
    if (!Number.isInteger(v) || v < 0) throw new RpcError('Остаток в долларах — целое число, не меньше нуля.', 400);
  } else if (v < 0 || round2(v) !== v) {
    throw new RpcError('Остаток в сумах — число не меньше нуля, до двух знаков после запятой.', 400);
  }
  return v;
}

export function finOpeningsSave(db, args, user) {
  requireFin(user);
  const start = requireStart(db);
  const a = args || {};
  const values = {};
  for (const p of OPENING_PLACES) values[p.key] = openingAmount(a[p.key], p.currency);
  const typed = typedRate(a);
  return db.transaction(() => {
    voidOpenings(db, user, 'Остатки на начало сохранены заново');
    postOpenings(db, start, values, user, typed);
    return { start_day: start, openings: openingsOf(db) };
  })();
}

// ---- статьи --------------------------------------------------------------------------

const CATEGORY_COLS = 'id, name, report_line, active, till_in, till_out, system_code, internal, note';

export function finCategoriesList(db, _args, user) {
  requireFin(user);
  return {
    categories: db.prepare(`SELECT ${CATEGORY_COLS} FROM fin_categories ORDER BY id`).all(),
    report_lines: REPORT_LINES,
  };
}

// Флажок: true/1 → 1, false/0 → 0, не прислан → undefined (как было / по умолчанию).
function flag(v, label) {
  if (v === undefined || v === null) return undefined;
  if (v === true || v === 1) return 1;
  if (v === false || v === 0) return 0;
  throw new RpcError(`«${label}» — да или нет.`, 400);
}

// Сравнение имён без учёта регистра: lower() SQLite кириллицу не понижает.
const fold = (s) => String(s).toLocaleLowerCase('ru-RU');

export function finCategorySave(db, args, user) {
  requireFin(user);
  const a = args || {};
  let existing = null;
  if (a.id !== undefined && a.id !== null) {
    if (!Number.isInteger(a.id) || a.id <= 0) throw new RpcError('Статья не найдена.', 400);
    existing = db.prepare(`SELECT ${CATEGORY_COLS} FROM fin_categories WHERE id = ?`).get(a.id);
    if (!existing) throw new RpcError('Статья не найдена.', 400);
  }

  let name = existing ? existing.name : undefined;
  if (a.name !== undefined || !existing) {
    if (typeof a.name !== 'string' || !a.name.trim()) throw new RpcError('Впишите название статьи.', 400);
    name = a.name.trim().replace(/\s+/g, ' ');
    if (name.length > 100) throw new RpcError('Название статьи — не длиннее 100 знаков.', 400);
  }
  let line = existing ? existing.report_line : undefined;
  if (a.report_line !== undefined || !existing) {
    if (!LINE_CODES.includes(a.report_line)) throw new RpcError('Выберите строку отчёта.', 400);
    line = a.report_line;
  }
  const active = flag(a.active, 'Активна');
  const tillIn = flag(a.till_in, 'В кассе: внести');
  const tillOut = flag(a.till_out, 'В кассе: изъять');

  const next = {
    name,
    report_line: line,
    active: active ?? (existing ? existing.active : 1),
    till_in: tillIn ?? (existing ? existing.till_in : 0),
    till_out: tillOut ?? (existing ? existing.till_out : 0),
  };

  // Системную статью программа находит сама по коду: её не отключают, а её
  // строку отчёта и отметки кассы не меняют — только имя.
  if (existing && existing.system_code) {
    if (next.active !== existing.active) throw new RpcError('Системную статью нельзя отключить.', 400);
    if (next.report_line !== existing.report_line) throw new RpcError('Строку отчёта у системной статьи менять нельзя.', 400);
    if (next.till_in !== existing.till_in || next.till_out !== existing.till_out) {
      throw new RpcError('Отметки кассы у системной статьи менять нельзя.', 400);
    }
  }

  return db.transaction(() => {
    const clash = db.prepare('SELECT id, name FROM fin_categories').all()
      .find((c) => c.id !== (existing && existing.id) && fold(c.name) === fold(name));
    if (clash) throw new RpcError(`Статья «${clash.name}» уже есть.`, 400);
    let id;
    if (existing) {
      db.prepare('UPDATE fin_categories SET name = ?, report_line = ?, active = ?, till_in = ?, till_out = ? WHERE id = ?')
        .run(next.name, next.report_line, next.active, next.till_in, next.till_out, existing.id);
      id = existing.id;
    } else {
      id = Number(db.prepare('INSERT INTO fin_categories (name, report_line, active, till_in, till_out) VALUES (?, ?, ?, ?, ?)')
        .run(next.name, next.report_line, next.active, next.till_in, next.till_out).lastInsertRowid);
    }
    return { category: db.prepare(`SELECT ${CATEGORY_COLS} FROM fin_categories WHERE id = ?`).get(id) };
  })();
}

// ---- операции -----------------------------------------------------------------------

// Четыре места денег, в порядке экрана «Остатки».
const PLACES = [
  { account: 'cash', currency: 'UZS' },
  { account: 'cash', currency: 'USD' },
  { account: 'card', currency: 'UZS' },
  { account: 'bank', currency: 'UZS' },
];

/** Остаток места: живые строки, приход − расход. */
function balanceOf(db, account, currency) {
  const r = db.prepare(`SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0) b
                          FROM fin_entries WHERE account = ? AND currency = ? AND voided_at IS NULL`).get(account, currency);
  return round2(r.b);
}

const ENTRY_SELECT = `
  SELECT e.*, c.name AS category_name, emp.full_name AS employee_name, s.name AS supplier_name,
         cb.full_name AS created_by_name, vb.full_name AS voided_by_name
    FROM fin_entries e
    LEFT JOIN fin_categories c ON c.id = e.category_id
    LEFT JOIN users emp ON emp.id = e.employee_id
    LEFT JOIN suppliers s ON s.id = e.supplier_id
    LEFT JOIN users cb ON cb.id = e.created_by
    LEFT JOIN users vb ON vb.id = e.voided_by`;

const entryById = (db, id) => db.prepare(ENTRY_SELECT + ' WHERE e.id = ?').get(id);

function filterValue(v, allowed, what) {
  if (v === undefined || v === null || v === '') return null;
  if (!allowed.includes(v)) throw new RpcError('Неверный фильтр: ' + what + '.', 400);
  return v;
}

export function finEntriesList(db, args, user) {
  requireFin(user);
  const start = requireStart(db);
  const a = args || {};
  const where = [];
  const params = [];
  const account = filterValue(a.account, ACCOUNTS, 'место');
  const currency = filterValue(a.currency, CURRENCIES, 'валюта');
  const kind = filterValue(a.kind, KINDS, 'вид');
  if (account) { where.push('e.account = ?'); params.push(account); }
  if (currency) { where.push('e.currency = ?'); params.push(currency); }
  if (kind) { where.push('e.kind = ?'); params.push(kind); }
  if (a.category_id !== undefined && a.category_id !== null && a.category_id !== '') {
    if (!Number.isInteger(a.category_id) || a.category_id <= 0) throw new RpcError('Неверный фильтр: статья.', 400);
    where.push('e.category_id = ?'); params.push(a.category_id);
  }
  for (const [key, op] of [['from', '>='], ['to', '<=']]) {
    if (a[key] === undefined || a[key] === null || a[key] === '') continue;
    if (!isDay(a[key])) throw new RpcError('Неверный фильтр: дата.', 400);
    where.push(`e.day ${op} ?`); params.push(a[key]);
  }
  if (!(a.include_voided === true || a.include_voided === 1)) where.push('e.voided_at IS NULL');
  const limit = Number.isInteger(a.limit) && a.limit > 0 ? Math.min(a.limit, 2000) : 500;
  const rows = db.prepare(`${ENTRY_SELECT}${where.length ? ' WHERE ' + where.join(' AND ') : ''}
                           ORDER BY e.day DESC, e.id DESC LIMIT ?`).all(...params, limit + 1);
  return { start_day: start, today: today(db), entries: rows.slice(0, limit), truncated: rows.length > limit };
}

// Текст из запроса — только строка: объект или число дали бы «[object Object]» / «42».
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Курс операции: вписанный (проверен) или курс дня; null — курса нет. */
function entryRate(db, a, day) {
  const typed = typedRate(a);
  if (typed !== null) return typed;
  const r = rateFor(db, day);
  return r ? r.buy : null;
}

function personRef(db, v, table, missing) {
  if (v === undefined || v === null || v === '') return null;
  if (!Number.isInteger(v) || v <= 0 || !db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(v)) {
    throw new RpcError(missing, 400);
  }
  return v;
}

const given = (v) => v !== undefined && v !== null && v !== '';

/**
 * Контрагент операции (§4): сотрудник, поставщик или свободный текст — что-то
 * одно. Пустой текст — не контрагент. Сотрудник и поставщик должны быть в базе.
 */
function counterpartyOf(db, a) {
  const counterparty = text(a.counterparty, 200) || null;
  if ([given(a.employee_id), given(a.supplier_id), !!counterparty].filter(Boolean).length > 1) {
    throw new RpcError('Контрагент — что-то одно: сотрудник, поставщик или текст.', 400);
  }
  return {
    counterparty,
    employee_id: personRef(db, a.employee_id, 'users', 'Сотрудник не найден.'),
    supplier_id: personRef(db, a.supplier_id, 'suppliers', 'Поставщик не найден.'),
  };
}

const byName = (key) => (x, y) => String(x[key]).localeCompare(String(y[key]), 'ru') || x.id - y.id;

/**
 * Списки для выбора контрагента: все сотрудники (active — работает ли; экран
 * предлагает работающих) и действующие поставщики.
 */
export function finCounterparties(db, _args, user) {
  requireFin(user);
  return {
    employees: db.prepare('SELECT id, full_name, is_active AS active FROM users').all().sort(byName('full_name')),
    suppliers: db.prepare('SELECT id, name FROM suppliers WHERE active = 1').all().sort(byName('name')),
  };
}

/** Статья прихода/расхода: есть, своя (не системная), активна. */
function pickCategory(db, id) {
  if (id === undefined || id === null || id === '') throw new RpcError('Выберите статью.', 400);
  const c = Number.isInteger(id) && id > 0 ? db.prepare('SELECT * FROM fin_categories WHERE id = ?').get(id) : null;
  if (!c) throw new RpcError('Статья не найдена.', 400);
  if (c.system_code) throw new RpcError(`Статью «${c.name}» программа ставит сама — выберите другую.`, 400);
  if (!c.active) throw new RpcError(`Статья «${c.name}» отключена.`, 400);
  return c.id;
}

const isAmount = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

// Курс обмена дальше опорного больше чем на столько — спросить ещё раз.
const RATE_GAP = 0.05;

/**
 * Ноги перевода: { from, to } → { legs: [расход, приход], implied }. implied —
 * курс обмена (сумы ÷ доллары) или null, если это не обмен. На ногах — опорный
 * курс (вписанный или курс дня): от него считаются курсовые разницы (§6).
 */
function transferLegs(db, a, day) {
  const from = a.from && typeof a.from === 'object' ? a.from : null;
  const to = a.to && typeof a.to === 'object' ? a.to : null;
  if (!from || !to) throw new RpcError('Перевод: укажите, откуда и куда.', 400);
  for (const side of [from, to]) {
    if (!ACCOUNTS.includes(side.account)) throw new RpcError('Неизвестное место денег: ' + side.account, 400);
    if (!CURRENCIES.includes(side.currency)) throw new RpcError('Неизвестная валюта: ' + side.currency, 400);
  }
  let toAmount;
  let rate;
  let implied;
  if (from.currency === to.currency) {
    if (from.currency === 'USD') throw new RpcError('Доллары бывают только в Кассе — их можно только обменять на сумы.', 400);
    if (from.account === to.account) throw new RpcError('Перевод — между разными местами.', 400);
    if (to.amount !== undefined && to.amount !== null && to.amount !== from.amount) {
      throw new RpcError('Перевод в сумах — одна сумма: сколько ушло, столько пришло.', 400);
    }
    toAmount = from.amount;
    rate = entryRate(db, a, day);
    implied = null;
  } else {
    // Обмен валют: только внутри Кассы, обе суммы вписаны, курс обязателен.
    if (from.account !== 'cash' || to.account !== 'cash') throw new RpcError('Обмен валют — только внутри Кассы.', 400);
    if (to.amount === undefined || to.amount === null || to.amount === '') {
      throw new RpcError('Обмен валют: впишите обе суммы — сколько отдали и сколько получили.', 400);
    }
    toAmount = to.amount;
    // Курс обмена — из самих сумм. Не число — суммы отклонит insertEntry.
    const uzs = from.currency === 'UZS' ? from.amount : toAmount;
    const usd = from.currency === 'USD' ? from.amount : toAmount;
    implied = isAmount(uzs) && isAmount(usd) ? round2(uzs / usd) : null;
    if (implied !== null && (implied < RATE_MIN || implied > RATE_MAX)) {
      throw new RpcError(`Курс обмена ${formatRate(implied)} — вне пределов: проверьте обе суммы.`, 400);
    }
    rate = entryRate(db, a, day);
    if (rate === null) throw new RpcError(noRate(day), 400);
  }
  return {
    implied,
    rate,
    legs: [
      { account: from.account, currency: from.currency, direction: 'out', amount: from.amount, rate },
      { account: to.account, currency: to.currency, direction: 'in', amount: toAmount, rate },
    ],
  };
}

/**
 * Проверки записанных строк. negative — места, из которых деньги ушли и оставили
 * их ниже нуля, каждое один раз (§4: приход в место, которое уже в минусе, — не
 * повод). implied_rate и rate_warning — у обмена валют, иначе null.
 * SALARY_DISPENSE_V1 — ими же проверяет «Выдать зарплату» (payroll.js): ответ
 * проверки у них один, и экран «Операций» читает его одинаково.
 */
export function entryChecks(db, entries, implied = null, rateWarning = null) {
  const seen = new Set();
  const negative = [];
  for (const e of entries) {
    if (e.direction !== 'out') continue;
    const k = e.account + '/' + e.currency;
    if (seen.has(k)) continue;
    seen.add(k);
    const balance = balanceOf(db, e.account, e.currency);
    if (balance < 0) negative.push({ account: e.account, currency: e.currency, balance });
  }
  return { negative, implied_rate: implied, rate_warning: rateWarning };
}

/**
 * «+ Приход» / «+ Расход» / «⇄ Перевод». Остаток места может уйти в минус —
 * сервер не отказывает (операции вводят не по порядку), а называет в negative
 * места, из которых деньги ушли и оставили их ниже нуля. Обмен валют: в
 * implied_rate — курс обмена; rate_warning — если он дальше опорного курса
 * больше чем на 5%. dry_run: true — всё проверить и посчитать, не записывая.
 */
export function finEntryCreate(db, args, user) {
  requireFin(user);
  requireStart(db);
  const a = args || {};
  if (!['income', 'expense', 'transfer'].includes(a.kind)) {
    throw new RpcError('Вид операции — приход, расход или перевод.', 400);
  }
  const day = checkDay(db, a.day);
  const note = text(a.note, 500);
  const run = db.transaction(() => {
    let ids;
    let implied = null;
    let rateWarning = null;
    if (a.kind === 'transfer') {
      const t = transferLegs(db, a, day);
      const [out, inn] = t.legs;
      implied = t.implied;
      if (implied !== null && Math.abs(implied - t.rate) / t.rate > RATE_GAP) rateWarning = { implied_rate: implied, rate: t.rate };
      const first = insertEntry(db, { ...out, day, kind: 'transfer', note }, user);
      db.prepare('UPDATE fin_entries SET transfer_id = ? WHERE id = ?').run(first, first);
      const second = insertEntry(db, { ...inn, day, kind: 'transfer', note, transfer_id: first }, user);
      ids = [first, second];
    } else {
      const category_id = pickCategory(db, a.category_id);
      const rate = entryRate(db, a, day);
      if (a.currency === 'USD' && rate === null) throw new RpcError(noRate(day), 400);
      ids = [insertEntry(db, {
        day, account: a.account, currency: a.currency, amount: a.amount, rate, category_id,
        direction: a.kind === 'income' ? 'in' : 'out', kind: a.kind, note, ...counterpartyOf(db, a),
      }, user)];
    }
    const entries = ids.map((id) => entryById(db, id));
    const checks = entryChecks(db, entries, implied, rateWarning);
    if (a.dry_run === true) throw new DryRun(checks);
    return { entries, ...checks };
  });
  return withDryRun(run);
}

/**
 * «Отменить»: с причиной. Перевод — обе строки; запись смены — через сверку.
 * Выплату зарплаты в журнал зарплаты (payroll_log) записывает триггер миграции
 * 118 — в этой же транзакции, второй записи здесь нет.
 */
export function finEntryVoid(db, args, user) {
  requireFin(user);
  requireStart(db);
  const a = args || {};
  if (!Number.isInteger(a.id) || a.id <= 0) throw new RpcError('Операция не найдена.', 400);
  const reason = text(a.reason, 500);
  return db.transaction(() => {
    const e = db.prepare('SELECT * FROM fin_entries WHERE id = ?').get(a.id);
    if (!e) throw new RpcError('Операция не найдена.', 400);
    if (e.voided_at) throw new RpcError('Операция уже отменена.', 400);
    if (e.kind === 'shift') throw new RpcError('Исправьте сверку смены.', 400);
    if (e.kind === 'opening') throw new RpcError('Остатки на начало правятся на вкладке «Остатки денег».', 400);
    if (!reason) throw new RpcError('Укажите причину отмены.', 400);
    const voided = e.transfer_id
      ? voidEntries(db, { transfer_id: e.transfer_id }, user, reason)
      : voidEntries(db, { id: e.id }, user, reason);
    return { voided };
  })();
}

// ---- остатки мест --------------------------------------------------------------------

export function finBalances(db, _args, user) {
  requireFin(user);
  const start = requireStart(db);
  return {
    start_day: start,
    today: today(db),
    balances: PLACES.map((p) => ({ ...p, balance: balanceOf(db, p.account, p.currency) })),
    // FIN_SHIFT_V1 — несверенные смены с даты начала: их деньги ещё не в остатках.
    // Сколько каждая добавит в каждое место, когда её сверят (shiftExpected), —
    // правило сверки смен, rpc/finance-shifts.js. Пустые смены оно сверяет само.
    unreconciled: unreconciledShifts(db, start),
  };
}
