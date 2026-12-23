// USD_PAY_V1 / FX_RATE_V1 — доллары: чистые правила без сети и без DOM.
//
// Ими пользуются и сервер (billing.js — он один решает, сколько зачесть в счёт),
// и окно оплаты (показать кассиру то же самое ДО нажатия). Две копии арифметики
// однажды разошлись бы на копейку — и касса с сервером спорили бы о сдаче.

export const RATE_MIN = 1000;
export const RATE_MAX = 100000;
export const USD_MAX = 100000;

const round2 = (n) => Math.round(n * 100) / 100;
const squeeze = (v) => String(v ?? '').replace(/[\s\u00a0]/g, '');

/** Курс: '12 000', '12065,5', 12000 → число; до 2 знаков, RATE_MIN..RATE_MAX; иначе null. */
export function parseRate(v) {
  if (typeof v === 'number') {
    return Number.isFinite(v) && v >= RATE_MIN && v <= RATE_MAX && round2(v) === v ? v : null;
  }
  const s = squeeze(v).replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = Number(s);
  return n >= RATE_MIN && n <= RATE_MAX ? n : null;
}

/** Доллары наличными — купюры: целое от 1 до USD_MAX, иначе null. */
export function parseUsd(v) {
  let n;
  if (typeof v === 'number') n = v;
  else { const s = squeeze(v); n = /^\d+$/.test(s) ? Number(s) : NaN; }
  return Number.isInteger(n) && n >= 1 && n <= USD_MAX ? n : null;
}

/** Сколько сумов стоят доллары по курсу — целыми сумами. */
export function usdValue(usd, rate) {
  return Math.round(usd * rate);
}

/**
 * Одна долларовая строка против того, что осталось оплатить (due, сумы, уже за
 * вычетом других способов). Лишнее (excess) уходит сдачей или на депозит; доллары
 * делятся между счётом и депозитом так, что в сумме дают ровно принятые.
 */
export function splitDollarTender({ usd, rate, due }) {
  const value = usdValue(usd, rate);
  const credited = Math.min(value, Math.max(0, round2(Number(due) || 0)));
  const excess = round2(value - credited);
  const usdToBill = excess > 0 ? Math.min(usd, round2(credited / rate)) : usd;
  const usdToDeposit = round2(usd - usdToBill);
  return { value, credited, excess, usdToBill, usdToDeposit };
}

/**
 * Лишнее меньше 1 сума, либо его доллары округляются до $0.00 — это всегда
 * сдача: выбирать нечего, а депозит на копейки (счёт DEP с платежом $0) не
 * заводится, что бы ни пришло от клиента. Правило ОДНО: его читают и сервер
 * (billing.js), и окно оплаты.
 */
export function leftoverForced(split) {
  return split.excess > 0 && (split.excess < 1 || split.usdToDeposit <= 0);
}

/**
 * Что получится из строк оплаты — для окна кассы; сервер считает сам, теми же
 * splitDollarTender и leftoverForced, и ответ у них обязан совпадать (см.
 * billing.usd.plan.test.js). tenders: [{method, amount}] и не больше одной
 * {method:'usd', usd, rate, leftover}. Доллары без суммы или курса не считаются.
 *
 *  credited       — сколько сумов уйдёт в счёт (как invoices.paid_amount)
 *  excess         — лишнее от долларов (сдача или депозит)
 *  needLeftover   — кассиру надо выбрать «сдача / депозит»
 *  forcedChange   — выбора нет, лишнее всегда сдача
 *  leftover       — итоговый выбор: 'change' | 'deposit' | null
 *  usdToBill / usdToDeposit — как сервер делит доллары в ответе
 *  overpaidOther  — не-долларовые части больше остатка (так нельзя)
 *  usdUseless     — остальные способы уже закрыли счёт, доллары не нужны
 */
export function payPlan({ balance, tenders }) {
  const usdT = tenders.find((t) => t.method === 'usd') || null;
  const bal = round2(balance);
  const other = round2(tenders.filter((t) => t !== usdT).reduce((s, t) => s + round2(Number(t.amount) || 0), 0));
  const overpaidOther = other > bal;
  const usd = usdT && usdT.usd && usdT.rate
    ? splitDollarTender({ usd: usdT.usd, rate: usdT.rate, due: round2(bal - other) }) : null;
  const usdUseless = !!usd && usd.credited <= 0;
  const credited = round2(Math.min(other, bal) + (usd && !usdUseless ? usd.credited : 0));
  const excess = usd && !usdUseless ? usd.excess : 0;
  const forcedChange = !!usd && leftoverForced(usd);
  const needLeftover = excess > 0 && !forcedChange;
  const leftover = excess <= 0 ? null : forcedChange ? 'change' : (usdT.leftover === 'deposit' || usdT.leftover === 'change' ? usdT.leftover : null);
  const toDeposit = leftover === 'deposit';
  return {
    credited, excess, needLeftover, forcedChange, leftover, overpaidOther, usdUseless, usd,
    usdToBill: usd ? (toDeposit ? usd.usdToBill : usdT.usd) : 0,
    usdToDeposit: usd && toDeposit ? usd.usdToDeposit : 0,
  };
}

const groups = (whole) => String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

/** $1 925 · $91.67 · −$8.30 */
export function formatUsd(n) {
  const v = round2(Number(n) || 0);
  const a = Math.abs(v);
  const whole = Math.floor(a);
  const cents = Math.round((a - whole) * 100);
  return (v < 0 ? '−' : '') + '$' + groups(whole) + (cents ? '.' + String(cents).padStart(2, '0') : '');
}

/** 12 000 · 12 065,50 */
export function formatRate(n) {
  const v = round2(Number(n) || 0);
  const whole = Math.floor(v);
  const cents = Math.round((v - whole) * 100);
  return groups(whole) + (cents ? ',' + String(cents).padStart(2, '0') : '');
}

/**
 * Строка на перепечатанном чеке: «Получено $100 по курсу 12 000 = 1 200 000 сум,
 * сдача 100 000 сум». Собирается из ЗАПИСАННЫХ платежей счёта (payments:
 * method, amount, usd_amount, fx_rate, change_uzs) — те же цифры, что сервер
 * записал при оплате; первая печать берёт их из ответа сервера (cashier-desk usdPayNote).
 * Нет долларовых платежей — пустая строка, и чек остаётся прежним.
 * labels — подписи способов (METHOD_RU); остальные способы идут перед долларами.
 */
export function usdPaymentsNote(pays, labels = {}) {
  const rows = (Array.isArray(pays) ? pays : []).filter((p) => p && Number(p.amount) > 0);
  const usdRows = rows.filter((p) => p.method === 'usd' && Number(p.usd_amount) > 0 && Number(p.fx_rate) > 0);
  if (!usdRows.length) return '';
  const g = (n) => groups(Math.round(Number(n) || 0));
  const others = rows.filter((p) => p.method !== 'usd').map((p) => (labels[p.method] || p.method) + ' ' + g(p.amount) + ' сум');
  const lines = usdRows.map((p) => {
    const change = Math.round(Number(p.change_uzs) || 0);
    return 'Получено ' + formatUsd(p.usd_amount) + ' по курсу ' + formatRate(p.fx_rate)
      + ' = ' + g(Number(p.amount) + (Number(p.change_uzs) || 0)) + ' сум' + (change >= 1 ? ', сдача ' + g(change) + ' сум' : '');
  });
  return [...others, ...lines].join(' + ');
}
