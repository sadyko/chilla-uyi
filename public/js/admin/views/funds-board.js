// FUND_CASES_V1 — чистые помощники экрана «Фонды» (без DOM — проверяются тестом).
import { FUND_KEYS } from '../../shared/fund-docs.js';
export const STAGES = [
  ['new', 'Новый'],
  ['collecting', 'Сбор документов'],
  ['ready', 'Документы готовы'],
  // FUND_STAGES_V2 (mig 101) — подписи по просьбе владельца.
  ['hospitalized', 'Госпитализация'],
  ['discharged', 'Выписан'],
  ['sent', 'Отправлено в фонд'],
  ['rejected', 'Отказ'],
];
export const STAGE_LABEL = Object.fromEntries(STAGES);
export const BOARD_STAGES = STAGES.map(([k]) => k).filter((k) => k !== 'rejected');
// Должно совпадать с GATED в server/services/rpc/fund-cases.js: экран лишь
// заранее гасит кнопки, решает сервер.
export const GATED_STAGES = ['ready', 'hospitalized', 'discharged', 'sent'];

export function groupByStage(rows) {
  const g = Object.fromEntries(STAGES.map(([k]) => [k, []]));
  for (const r of rows || []) (g[r.stage] || (g[r.stage] = [])).push(r);
  return g;
}

// FUNDS_DND_V1 — что делать, когда карточку бросили на колонку. Своя колонка
// и неизвестный этап — ничего (не шлём пустой запрос и не пишем в историю
// «ready → ready»); иначе — аргументы для fund_case_set_stage. Решает
// сервер: случай без документов на «Госпитализацию» он не пустит.
export function moveTarget(row, toStage) {
  if (!row || !(Number(row.id) > 0)) return null;
  if (!Object.hasOwn(STAGE_LABEL, toStage) || row.stage === toStage) return null;
  // FUND_INPATIENT_V1 — в эти колонки карточку не бросить: этап ставит
  // стационар. Объяснение — то же, что вернул бы сервер, но без запроса.
  if (SYSTEM_STAGE_REASON[toStage]) return { error: SYSTEM_STAGE_REASON[toStage] };
  return { case_id: Number(row.id), stage: toStage };
}

// FUND_INPATIENT_V1 — этапы, которые ставит только стационар (поступление и
// выписка). Должно совпадать с SYSTEM_STAGES в server/services/rpc/fund-cases.js:
// экран лишь заранее объясняет, решает сервер.
export const SYSTEM_STAGES = ['hospitalized', 'discharged'];
const SYSTEM_STAGE_REASON = {
  hospitalized: 'Этап «Госпитализация» ставится автоматически при поступлении пациента в стационар.',
  discharged: 'Этап «Выписан» ставится автоматически при выписке пациента из стационара.',
};

// FUNDS_COLUMN_SCROLL_V1 — колонка рисует карточки порциями: 20 сразу, ещё по
// 20, когда её прокрутили до низа. Сколько показать дальше — не больше, чем есть.
export const COLUMN_PAGE = 20;
export function nextShown(shown, total) {
  return Math.min(total, shown + COLUMN_PAGE);
}

export function docsBadge(have, need) {
  return { text: `Документы ${have}/${need}`, complete: need > 0 && have >= need };
}

// FUND_STATS_V1 — плитки статистики над доской. Считается по тем же строкам,
// что пришли на доску, поэтому числа идут за фильтрами (фонд, период, поиск).
// «Отказ» считается ВСЕГДА: доска грузит и отказы, галочка лишь прячет
// колонку — иначе плитка показывала бы ноль, и это читалось бы как «отказов нет».
// «Ждут документов» — новые и собираемые случаи, где чего-то не хватает: случай
// со всеми документами, но не переведённый дальше, не ждёт ничего от пациента.
const WAITING_STAGES = ['new', 'collecting'];
const COUNTED_STAGES = ['ready', 'hospitalized', 'discharged', 'sent', 'rejected'];

export function fundStats(rows) {
  const s = {
    total: 0, waitingDocs: 0, ready: 0, hospitalized: 0, discharged: 0, sent: 0, rejected: 0,
    byFund: Object.fromEntries(FUND_KEYS.map((k) => [k, 0])),
  };
  for (const r of rows || []) {
    s.total += 1;
    if (COUNTED_STAGES.includes(r.stage)) s[r.stage] += 1;
    if (WAITING_STAGES.includes(r.stage) && Number(r.docs_have) < Number(r.docs_need)) s.waitingDocs += 1;
    if (Object.hasOwn(s.byFund, r.fund)) s.byFund[r.fund] += 1;
  }
  return s;
}
