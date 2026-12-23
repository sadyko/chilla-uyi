// public/js/shared/baby-chart.js
// BABY_CHART_V1 — арифметика графиков листа наблюдения ребёнка.
//
// Чистые функции без DOM: их зовёт вид (views/baby-vitals-chart.js) и тесты под
// Node. Ось времени графика — «места»: у каждого дня листа их два, дневная и
// ночная смена, как столбцы таблицы.
import { NEWBORN_RANGES, DAYS_PER_PAGE, dayNumber } from './baby-sheet.js?v=bv1';

export const SLOTS_PER_DAY = 2;

// День 1 днём — место 0, день 1 ночью — 1, день 2 днём — 2 …
export function slotOf(day, shift) { return (day - 1) * SLOTS_PER_DAY + (shift === 'night' ? 1 : 0); }
export function dayOfSlot(slot) { return Math.floor(slot / SLOTS_PER_DAY) + 1; }
export function shiftOfSlot(slot) { return slot % SLOTS_PER_DAY ? 'night' : 'day'; }

// Сколько дней на оси. Первая неделя — целиком, как на бумажном листе: ось не
// перестраивается с каждой новой записью. Дальше — по сегодняшний день или по
// последнюю запись, смотря что позже.
export function chartDayCount(sheet, admitYmd, todayYmd) {
  let last = dayNumber(admitYmd, todayYmd) || 1;
  for (const c of sheet) {
    const n = dayNumber(admitYmd, c.obs_date);
    if (n != null && n > last) last = n;
  }
  return Math.max(DAYS_PER_PAGE, last);
}

// Точки одного показателя по порядку времени. get(клетка) → число или null.
export function seriesPoints(sheet, admitYmd, get) {
  const points = [];
  for (const c of sheet) {
    const day = dayNumber(admitYmd, c.obs_date);
    const raw = get(c);
    if (day == null || day < 1 || raw == null || !Number.isFinite(Number(raw))) continue;
    points.push({ slot: slotOf(day, c.shift), day, shift: c.shift, obs_date: c.obs_date, value: Number(raw) });
  }
  return points.sort((a, b) => a.slot - b.slot);
}

// Места, где есть запись (клетка листа): по ним ходит перекрестие.
export function recordedSlots(sheet, admitYmd) {
  const slots = new Set();
  for (const c of sheet) {
    const day = dayNumber(admitYmd, c.obs_date);
    if (day != null && day >= 1) slots.add(slotOf(day, c.shift));
  }
  return [...slots].sort((a, b) => a - b);
}

// Ближайшее к позиции место из списка; null для пустого списка.
export function nearestSlot(slots, position) {
  let best = null;
  for (const s of slots) {
    if (best == null || Math.abs(s - position) < Math.abs(best - position)) best = s;
  }
  return best;
}

// Шкала с круглыми делениями (шаг 1, 2 или 5 × 10ⁿ), охватывающая [lo, hi].
// Шаг — самый мелкий, при котором на [lo, hi] приходится не больше maxSteps
// шагов: шкала не раздувается далеко за данные, и линия занимает график, а не
// жмётся в его середине.
export function niceScale(lo, hi, maxSteps = 5) {
  if (!(hi > lo)) hi = lo + 1;
  const raw = (hi - lo) / Math.max(1, maxSteps);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw * (1 - 1e-9));
  // Знаков после запятой — по шагу, чтобы 36.5 + 0.5 не стало 37.00000000000001.
  const decimals = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  const fix = (v) => Number(v.toFixed(decimals));
  const min = fix(Math.floor(lo / step + 1e-9) * step);
  const max = fix(Math.ceil(hi / step - 1e-9) * step);
  const ticks = [];
  for (let i = 0; ; i++) {
    const v = fix(min + i * step);
    if (v > max + step * 1e-6) break;
    ticks.push(v);
  }
  return { min, max, step: fix(step), ticks };
}

/**
 * Шкала показателя: по записям и по норме (полоса нормы должна быть видна, даже
 * когда все значения по одну сторону от неё).
 * @param values  записанные значения
 * @param spec    { range: {low, high}, pad, floor, ceil, fixed: [lo, hi] }
 *                pad — отступ от крайних значений; floor/ceil — границы, за
 *                которые шкала не выходит (SpO₂ не бывает выше 100); fixed —
 *                шкала задана заранее (боль 0–10).
 * @returns { min, max, step, ticks } или null, когда строить не по чему.
 */
export function yScale(values, spec = {}) {
  if (spec.fixed) return niceScale(spec.fixed[0], spec.fixed[1]);
  const range = spec.range || {};
  const all = values.concat([range.low, range.high].filter((v) => v != null));
  if (!all.length) return null;
  const pad = spec.pad || 0;
  let lo = Math.min(...all) - pad;
  let hi = Math.max(...all) + pad;
  if (spec.floor != null) lo = Math.max(spec.floor, lo);
  if (spec.ceil != null) hi = Math.min(spec.ceil, hi);
  const scale = niceScale(lo, hi);
  if (spec.ceil != null && scale.max > spec.ceil) {
    scale.max = spec.ceil;
    scale.ticks = scale.ticks.filter((t) => t <= spec.ceil);
  }
  if (spec.floor != null && scale.min < spec.floor) {
    scale.min = spec.floor;
    scale.ticks = scale.ticks.filter((t) => t >= spec.floor);
  }
  return scale;
}

// С какой стороны значение вышло за норму новорождённого: 'low', 'high' или null.
export function rangeSide(key, value, ranges = NEWBORN_RANGES) {
  const r = ranges[key];
  if (!r || value == null) return null;
  if (r.low != null && value < r.low) return 'low';
  if (r.high != null && value > r.high) return 'high';
  return null;
}

// Через сколько дней подписывать ось: до двух недель — каждый день.
export function labelStep(days, maxLabels = 14) {
  return Math.max(1, Math.ceil(days / maxLabels));
}
