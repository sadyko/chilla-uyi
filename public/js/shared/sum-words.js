// public/js/shared/sum-words.js
// PATIENT_CONTRACTS_V1 — сумма прописью по-русски для договора:
// 1 500 000 → «один миллион пятьсот тысяч». Только целая часть, только сумы
// (слово «сум» ставит сам договор). Чистые функции без DOM и сети.

const ONES_M = ['', 'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять'];
const ONES_F = ['', 'одна', 'две', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять'];
const TEENS = ['десять', 'одиннадцать', 'двенадцать', 'тринадцать', 'четырнадцать', 'пятнадцать', 'шестнадцать', 'семнадцать', 'восемнадцать', 'девятнадцать'];
const TENS = ['', '', 'двадцать', 'тридцать', 'сорок', 'пятьдесят', 'шестьдесят', 'семьдесят', 'восемьдесят', 'девяносто'];
const HUNDREDS = ['', 'сто', 'двести', 'триста', 'четыреста', 'пятьсот', 'шестьсот', 'семьсот', 'восемьсот', 'девятьсот'];
// Разряды: тысячи — женского рода (одна тысяча), остальные — мужского.
const GROUPS = [null, { forms: ['тысяча', 'тысячи', 'тысяч'], fem: true }, { forms: ['миллион', 'миллиона', 'миллионов'] }, { forms: ['миллиард', 'миллиарда', 'миллиардов'] }];

function plural(n, [one, few, many]) {
  const n10 = n % 10, n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return one;
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
  return many;
}

// 0..999 словами; пустая строка для нуля.
function triad(n, fem) {
  const words = [];
  const h = Math.floor(n / 100), rest = n % 100;
  if (h) words.push(HUNDREDS[h]);
  if (rest >= 10 && rest < 20) words.push(TEENS[rest - 10]);
  else {
    const t = Math.floor(rest / 10), o = rest % 10;
    if (t) words.push(TENS[t]);
    if (o) words.push((fem ? ONES_F : ONES_M)[o]);
  }
  return words.join(' ');
}

function toNumber(v) {
  if (typeof v === 'string') return Number(v.replace(/\s/g, '').replace(',', '.'));
  return typeof v === 'number' ? v : NaN;
}

/** Целая часть суммы словами; '' — не число, отрицательное или от триллиона. */
export function sumWordsRu(v) {
  let n = toNumber(v);
  if (!Number.isFinite(n) || n < 0 || n >= 1e12) return '';
  n = Math.floor(n);
  if (n === 0) return 'ноль';
  const parts = [];
  for (let g = 0; n > 0; g++, n = Math.floor(n / 1000)) {
    const t = n % 1000;
    if (!t) continue;
    const group = GROUPS[g];
    parts.unshift(group ? triad(t, group.fem) + ' ' + plural(t, group.forms) : triad(t, false));
  }
  return parts.join(' ');
}

/** «1 500 000» — целая часть с пробелами между тысячами; '' — не число. */
export function formatSum(v) {
  const n = toNumber(v);
  if (!Number.isFinite(n)) return '';
  return String(Math.floor(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}
