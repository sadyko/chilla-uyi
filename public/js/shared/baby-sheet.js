// public/js/shared/baby-sheet.js
// BABY_VITALS_V1 — арифметика листа наблюдения ребёнка («7 kunlik kuzatuv»).
//
// Чистые функции без DOM: их зовёт карточка (views/baby-vitals.js), сервер
// (rpc/admission-baby.js — границы значений и проверка даты) и тесты под Node.
// День листа — календарная дата клиники 'YYYY-MM-DD'; счёт дней идёт через
// UTC-полночь, чтобы переход на летнее время не дал 23- или 25-часовых суток.

export const DAY_START_HOUR = 8;      // с 08:00 — дневная смена
export const NIGHT_START_HOUR = 20;   // с 20:00 — ночная
export const SHIFTS = ['day', 'night'];
export const DAYS_PER_PAGE = 7;

// Границы правдоподобия: отсекают опечатки (36.6 → 366), а не ставят диагноз.
export const LIMITS = {
  temp_c:     { min: 30,  max: 43,    integer: false },
  bp_sys:     { min: 20,  max: 200,   integer: true },
  bp_dia:     { min: 10,  max: 150,   integer: true },
  pulse_bpm:  { min: 30,  max: 250,   integer: true },
  resp_rate:  { min: 5,   max: 120,   integer: true },
  spo2:       { min: 50,  max: 100,   integer: true },
  // ADULT_VITALS_V1 — лист ведут взрослым: потолок веса 300 кг (было 20 кг).
  weight_g:   { min: 300, max: 300000, integer: true },
  pain_score: { min: 0,   max: 10,    integer: true },
};

// Нормы новорождённого — только для подсветки клетки. Числа подтверждает
// педиатр клиники; давление и вес не подсвечиваются.
export const NEWBORN_RANGES = {
  temp_c:     { low: 36.5, high: 37.5 },
  pulse_bpm:  { low: 100,  high: 160 },
  resp_rate:  { low: 30,   high: 60 },
  spo2:       { low: 95 },
  pain_score: { high: 3 },
};

// ADULT_VITALS_V1 — нормы взрослого для листа «Витальные показатели» (лист
// теперь ведут взрослым, не младенцам). Только подсветка; числа подтверждает
// врач клиники. Давление и вес не подсвечиваются.
export const ADULT_RANGES = {
  temp_c:     { low: 36.0, high: 37.0 },
  pulse_bpm:  { low: 60,   high: 100 },
  resp_rate:  { low: 12,   high: 20 },
  spo2:       { low: 95 },
  pain_score: { high: 3 },
};

// ranges — по умолчанию нормы новорождённого (их же читает почасовой лист ребёнка).
export function isOutOfRange(key, value, ranges = NEWBORN_RANGES) {
  const r = ranges[key];
  if (!r || value == null) return false;
  return (r.low != null && value < r.low) || (r.high != null && value > r.high);
}

const pad = (n) => String(n).padStart(2, '0');
const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

// Календарный день клиники для момента времени (местное время машины).
export function ymdLocal(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// 'YYYY-MM-DD' → номер суток от эпохи; null для не-даты (в том числе 31 февраля).
function dayIndex(ymd) {
  const m = YMD_RE.exec(String(ymd == null ? '' : ymd));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return Math.round(ms / 86400000);
}

export function isYmd(value) { return dayIndex(value) != null; }

export function addDays(ymd, n) {
  const i = dayIndex(ymd);
  if (i == null) return null;
  return new Date((i + n) * 86400000).toISOString().slice(0, 10);
}

// Номер дня листа: 1 — день поступления. Для даты раньше поступления — 0 и меньше.
export function dayNumber(admitYmd, obsYmd) {
  const a = dayIndex(admitYmd), o = dayIndex(obsYmd);
  if (a == null || o == null) return null;
  return o - a + 1;
}

export function dateOfDay(admitYmd, n) { return addDays(admitYmd, n - 1); }

// Клетка листа для момента времени. Ночь после дня принадлежит этому дню, как
// на бумаге: 02:00 седьмого числа — это ночная смена шестого.
export function defaultCell(now) {
  const hour = now.getHours();
  if (hour < DAY_START_HOUR) return { obs_date: addDays(ymdLocal(now), -1), shift: 'night' };
  return { obs_date: ymdLocal(now), shift: hour < NIGHT_START_HOUR ? 'day' : 'night' };
}

// Страница листа (0 — дни 1–7), на которой лежит день n.
export function pageOfDay(n) {
  return Math.max(0, Math.floor(((n == null ? 1 : n) - 1) / DAYS_PER_PAGE));
}

export function daysOfPage(page) {
  const first = page * DAYS_PER_PAGE + 1;
  return Array.from({ length: DAYS_PER_PAGE }, (_, i) => first + i);
}

export function cellKey(obsDate, shift) { return obsDate + '|' + shift; }

// Возраст ребёнка: до месяца — в днях, дальше — в полных месяцах.
export function babyAge(dobYmd, todayYmd) {
  const b = dayIndex(dobYmd), t = dayIndex(todayYmd);
  if (b == null || t == null || t < b) return null;
  const days = t - b;
  if (days < 31) return { n: days, unit: 'day' };
  const [by, bm, bd] = String(dobYmd).split('-').map(Number);
  const [ty, tm, td] = String(todayYmd).split('-').map(Number);
  let months = (ty - by) * 12 + (tm - bm);
  if (td < bd) months -= 1;
  return { n: Math.max(1, months), unit: 'month' };
}

// «Каримова Нигора Бахтиёровна» → «К.Н.» — в клетку «Медсестра».
export function initialsOf(fullName) {
  const parts = String(fullName == null ? '' : fullName).trim().split(/\s+/).filter(Boolean);
  return parts.slice(0, 2).map((p) => p[0].toUpperCase() + '.').join('');
}
