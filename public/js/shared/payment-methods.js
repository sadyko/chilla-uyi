// INVOICE_METHOD_COLUMN_V1 — способ оплаты: словарь + отображение.
//
// Lives in public/js/shared/ because BOTH runtimes use it — the browser for the
// «Счета» report (views/reports-export.js) and the server for the invoices_full
// report (services/rpc/reports.js). There are two invoice reports with
// byte-identical column labels; one vocabulary is what stops them printing the
// same payment two different ways. Same arrangement as shared/doc-render.js,
// which server/services/telegram/render.js already imports.
//
// Pure module (no DOM, no ui.js, no node built-ins) so it loads in both and the
// rules are unit-tested. The vocabulary is the set of methods the cashier can
// actually take — see views/cashier-desk.js, which still carries its own copy
// for its many local uses.

export const METHOD_RU = {
    cash:      'Наличные',
    card:      'Карта',
    transfer:  'Перевод',
    acquiring: 'Эквайринг',
    // DEPOSIT_REVENUE_V1 — оплата с депозитного баланса пациента.
    wallet:    'Кошелёк',
    usd:       'Доллары',   // USD_PAY_V1 — приход денег, как наличные (в NON_CASH_INFLOW его нет)
};

// DEPOSIT_REVENUE_V1 — «кошелёк» это НЕ новые деньги.
//
// Депозит признаётся выручкой в момент, когда касса взяла наличные: тогда же
// создаётся счёт депозита и платёж по нему. Когда пациент потом расплачивается
// этим балансом за услуги, деньги в клинику НЕ приходят второй раз — они уже
// пришли. Платёж «кошелёк» лишь закрывает счёт услуги.
//
// Поэтому он исключается везде, где считают ПРИХОД: выручка отчётов, «собрано
// за сегодня» на дашборде и итог смены. В ящик он не попадает и так — там
// только наличные, — но в общую сумму смены попал бы, и касса на пересчёте
// увидела бы деньги, которых при ней никто не приносил.
export const NON_CASH_INFLOW = ['wallet'];

export function countsAsInflow(method) {
    return !NON_CASH_INFLOW.includes(String(method || ''));
}

// SQL-фрагмент для тех же запросов на сервере: «это приход».
//
// ВЫВОДИТСЯ из NON_CASH_INFLOW, а не пишется отдельной строкой. Раньше здесь
// стояло литеральное "method NOT IN ('wallet')" — то есть одно правило было
// записано в двух местах. Добавь кто-нибудь второй безналичный способ в
// NON_CASH_INFLOW — и JS-путь (countsAsInflow, итог смены) перестал бы его
// считать приходом, а ВСЕ SQL-пути (выручка отчётов, «собрано за сегодня»,
// деньги колл-центра) продолжили бы. Разошлись бы они молча, а сойтись
// заставил бы только ручной пересчёт кассы.
//
// alias — префикс таблицы для запросов с джойнами: inflowSql('pay') даёт
// "pay.method NOT IN (...)".
//
// Нужен именно ХЕЛПЕР, а не .replace() поверх готовой строки. Вызывающие писали
// INFLOW_SQL.replace('method', 'pay.method'), и это работает ровно до тех пор,
// пока правило упоминает колонку ОДИН раз: replace со строковым аргументом
// заменяет только первое вхождение. Стань правило сложнее (скажем,
// "method NOT IN (...) AND method IS NOT NULL"), второе упоминание осталось бы
// без префикса — в запросе с джойном это либо ambiguous column, либо, что хуже,
// чужая колонка и неверные деньги. Здесь префикс проставляется при СБОРКЕ,
// поэтому он не может отстать от правила.
//
// Пустой список означает «приход — всё»: NOT IN () для SQLite синтаксическая
// ошибка, поэтому вырождается в истину.
export function inflowSql(alias) {
    // Алиас уходит в текст SQL, поэтому пропускаем только простой идентификатор:
    // подставлять сюда что-то из запроса никто не должен, но проверка стоит
    // дешевле разбирательства, если однажды подставят.
    if (alias != null && alias !== '' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(alias))) {
        throw new Error('inflowSql: недопустимый алиас таблицы: ' + alias);
    }
    const col = alias ? `${alias}.method` : 'method';
    if (!NON_CASH_INFLOW.length) return '1 = 1';
    const list = NON_CASH_INFLOW.map((m) => `'${String(m).replace(/'/g, "''")}'`).join(', ');
    return `${col} NOT IN (${list})`;
}

export const INFLOW_SQL = inflowSql();

// Vocabulary order — fixed, so an invoice always reads the same way no matter
// what order the payment rows came back in, and so the column sorts sensibly in
// Excel. Anything unknown is appended after the known ones, in first-seen order.
const ORDER = Object.keys(METHOD_RU);

// One invoice, one cell: every DISTINCT method that paid it.
//
// A single invoice can carry several payments with different methods
// (record_payment_split — часть наличными, часть картой), so this is a set and
// not a value. An unpaid invoice yields '' — printing a default like «Наличные»
// there would report money that never moved.
//
// An unrecognised method is shown raw rather than dropped: a payment the map
// has not learned about yet is still a real payment, and hiding it would
// silently understate how the invoice was settled.
export function formatMethods(methods) {
    if (!Array.isArray(methods)) return '';
    const seen = [];
    for (const m of methods) {
        if (typeof m !== 'string') continue;
        const key = m.trim();
        if (!key || seen.includes(key)) continue;
        seen.push(key);
    }
    if (!seen.length) return '';
    const known = ORDER.filter((k) => seen.includes(k));
    const unknown = seen.filter((k) => !Object.prototype.hasOwnProperty.call(METHOD_RU, k));
    return [...known.map((k) => METHOD_RU[k]), ...unknown].join(', ');
}


// WALLET_CAP_V1 — сколько МОЖНО списать с депозита в эту строку оплаты.
//
// У кошелька два потолка, и оба жёсткие:
//
//  1. Остаток депозита. Больше, чем пациент внёс, списать нечего — сервер такую
//     оплату всё равно отклонит («На кошельке только …»), но узнавать об этом
//     после нажатия «Принять оплату» кассир не должен.
//  2. Остаток ПО СЧЁТУ. С кошелька не бывает сдачи: наличные пациент отдаёт в
//     руки и получает разницу обратно, а депозит — это запись, и «вернуть»
//     лишнее означало бы выдать из кассы живые деньги под виртуальный остаток.
//     Поэтому взять с депозита больше, чем должен счёт, нельзя в принципе.
//
// Возвращает потолок (никогда не отрицательный). Нечисловое и мусор считаются
// нулём: пустой потолок безопаснее случайно большого.
export function walletCap(walletBalance, invoiceRemaining) {
    const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    return Math.max(0, Math.min(n(walletBalance), n(invoiceRemaining)));
}

// Сумма, которую можно оставить в строке «Кошелёк»: введённое, подрезанное
// потолком. Подрезаем СРАЗУ при вводе, а не отказом на «Принять оплату» —
// поле, которое перестаёт расти, объясняет предел лучше любого сообщения.
export function clampWalletAmount(amount, walletBalance, invoiceRemaining) {
    const want = Number.isFinite(Number(amount)) ? Number(amount) : 0;
    return Math.max(0, Math.min(want, walletCap(walletBalance, invoiceRemaining)));
}
