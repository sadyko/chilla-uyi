// DASH_PERIOD_V1 — периоды «Моего дашборда» врача.
//
// Границы КАЛЕНДАРНЫЕ, не скользящие: «эта неделя» начинается в понедельник,
// «этот месяц» — первого числа (то же решение, что CRM_PERIOD_WEEK_V1: врач
// сверяется с планёркой и календарём, а не со «168 часов назад»). «Свой
// период» — произвольные даты включительно с обоих концов. Всё чистые функции
// без DOM: время приходит параметром, поэтому границы проверяются тестами.

const DAY_MS = 24 * 60 * 60 * 1000;

const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const WIDE_OPEN = new Date(2000, 0, 1);

// 'YYYY-MM-DD' из <input type=date> — МЕСТНАЯ дата. new Date(строка) прочёл бы
// её как UTC-полночь и в UTC+5 уехал бы на день назад.
function parseDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').trim());
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

// Понедельник недели, в которую попадает d (вс — СЕДЬМОЙ день начавшейся недели).
function mondayOf(d) {
  const shift = (d.getDay() + 6) % 7;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - shift);
}

function customBounds({ now, from, to }) {
  let fromD = parseDay(from);
  let toD = parseDay(to);
  if (fromD && toD && fromD > toD) { const t = fromD; fromD = toD; toD = t; }
  const start = fromD || WIDE_OPEN;
  const end = toD
    ? new Date(toD.getFullYear(), toD.getMonth(), toD.getDate(), 23, 59, 59, 999)
    : now;
  return { start, end, fromD, toD };
}

export function dashPeriodRange(period, { now = new Date(), from = '', to = '' } = {}) {
  if (period === 'custom') {
    const { start, end } = customBounds({ now, from, to });
    return { startIso: start.toISOString(), endIso: end.toISOString() };
  }
  const start = period === 'today' ? midnight(now)
    : period === 'week' ? mondayOf(now)
    : period === 'month' ? new Date(now.getFullYear(), now.getMonth(), 1)
    : WIDE_OPEN;   // 'all'
  return { startIso: start.toISOString(), endIso: now.toISOString() };
}

// Доля фиксированной части оклада: прошедшие дни периода / 30. Честнее прежних
// констант (неделя всегда 0.25, месяц всегда 1): «этот месяц» 24-го числа —
// это 24 дня оклада, а не весь месяц. «Всё» сохраняет прежний потолок 12 мес.
export function dashPeriodMonths(period, { now = new Date(), from = '', to = '' } = {}) {
  if (period === 'today') return 1 / 30;
  if (period === 'week') return (((now.getDay() + 6) % 7) + 1) / 30;
  if (period === 'month') return now.getDate() / 30;
  if (period === 'custom') {
    const { fromD, toD } = customBounds({ now, from, to });
    if (!fromD) return 12;   // открытый слева диапазон — как «всё»
    const endD = toD || midnight(now);
    return (Math.round((endD - fromD) / DAY_MS) + 1) / 30;
  }
  return 12;   // 'all'
}

const dm = (s) => { const d = parseDay(s); return d ? String(d.getDate()).padStart(2, '0') + '.' + String(d.getMonth() + 1).padStart(2, '0') : ''; };

export function dashPeriodLabel(period, { from = '', to = '' } = {}) {
  if (period === 'custom') {
    return (parseDay(from) && parseDay(to)) ? `период ${dm(from)}—${dm(to)}` : 'свой период';
  }
  return { today: 'сегодня', week: 'эта неделя', month: 'этот месяц', all: 'всё время' }[period] || String(period);
}
