// FUND_CASES_V1 — фонды и документы, которые каждый из них требует.
//
// Один источник для сервера (server/services/rpc/fund-cases.js запрещает этап
// «Документы готовы», пока чего-то не хватает) и для экрана (чек-лист в
// карточке случая). Две копии списка однажды разошлись бы: экран показал бы
// «всё собрано», а сервер отказал бы — или наоборот.

export const FUNDS = [
  ['gov_insurance', 'Государственное страхование'],
  ['vaqf', 'VAQF'],
  ['saxovat', "Saxovat va ko'mak"],
];
export const FUND_KEYS = FUNDS.map(([k]) => k);
export const FUND_LABEL = Object.fromEntries(FUNDS);

export const DOC_LABEL = {
  passport: 'Паспорт',
  xulosa: 'Заключение врача (XULOSA)',
  vaqf_certificate: 'Сертификат VAQF',
  mahalla_decision: 'Решение махалли (Mahalla 7-ligi qarori)',
  order: "Направление (Yo'llanma)",
};

const REQUIRED = {
  gov_insurance: ['passport', 'xulosa', 'order'],
  vaqf: ['passport', 'xulosa', 'vaqf_certificate', 'order'],
  saxovat: ['passport', 'xulosa', 'mahalla_decision', 'order'],
};

export function requiredDocs(fund) {
  return Object.hasOwn(REQUIRED, fund) ? [...REQUIRED[fund]] : [];
}

export function docLabel(key) {
  return Object.hasOwn(DOC_LABEL, key) ? DOC_LABEL[key] : String(key);
}
