import test from 'node:test';
import assert from 'node:assert/strict';
import { STAGES, STAGE_LABEL, BOARD_STAGES, GATED_STAGES, groupByStage, docsBadge, fundStats, moveTarget, SYSTEM_STAGES, COLUMN_PAGE, nextShown } from '../views/funds-board.js';

// FUNDS_COLUMN_SCROLL_V1 — колонка показывает по 20 карточек, дальше — по прокрутке.
test('колонка: 20 карточек сразу, затем по 20, но не больше, чем есть', () => {
  assert.equal(COLUMN_PAGE, 20);
  assert.equal(nextShown(0, 59), 20);
  assert.equal(nextShown(20, 59), 40);
  assert.equal(nextShown(40, 59), 59);
  assert.equal(nextShown(59, 59), 59, 'всё показано — дальше некуда');
  assert.equal(nextShown(0, 7), 7);
  assert.equal(nextShown(0, 0), 0);
});

// FUNDS_DND_V1 — перетаскивание карточки между колонками.
test('перенос: в другую колонку — вызов смены этапа', () => {
  assert.deepEqual(moveTarget({ id: 7, stage: 'ready' }, 'sent'), { case_id: 7, stage: 'sent' });
  assert.deepEqual(moveTarget({ id: 7, stage: 'discharged' }, 'rejected'), { case_id: 7, stage: 'rejected' });
});

// FUND_INPATIENT_V1 — «Госпитализацию» и «Выписан» ставит стационар.
test('перенос в «Госпитализацию»/«Выписан» руками отклоняется с объяснением, запроса нет', () => {
  for (const stage of ['hospitalized', 'discharged']) {
    const r = moveTarget({ id: 7, stage: 'ready' }, stage);
    assert.equal(r.case_id, undefined, 'на сервер не идём');
    assert.match(r.error, /автоматически/);
    assert.match(r.error, /стационар/);
  }
  assert.deepEqual(SYSTEM_STAGES, ['hospitalized', 'discharged']);
});

test('перенос: в свою же колонку или в неизвестный этап — ничего не делаем', () => {
  assert.equal(moveTarget({ id: 7, stage: 'ready' }, 'ready'), null);
  assert.equal(moveTarget({ id: 7, stage: 'ready' }, 'paid'), null);
  assert.equal(moveTarget(null, 'ready'), null);
  assert.equal(moveTarget({ id: 0, stage: 'new' }, 'ready'), null, 'нет случая — нечего двигать');
});

test('этапы и подписи — как в спецификации', () => {
  assert.deepEqual(STAGES.map(([k]) => k), ['new', 'collecting', 'ready', 'hospitalized', 'discharged', 'sent', 'rejected']);
  // FUND_STAGES_V2 — подписи этапов по просьбе владельца.
  assert.equal(STAGE_LABEL.hospitalized, 'Госпитализация');
  assert.equal(STAGE_LABEL.discharged, 'Выписан');
  assert.equal(STAGE_LABEL.sent, 'Отправлено в фонд');
  assert.equal(STAGE_LABEL.ready, 'Документы готовы');
  assert.equal(STAGE_LABEL.rejected, 'Отказ');
  assert.deepEqual(BOARD_STAGES, ['new', 'collecting', 'ready', 'hospitalized', 'discharged', 'sent']);
  assert.deepEqual(GATED_STAGES, ['ready', 'hospitalized', 'discharged', 'sent']);
});

test('группировка по этапам: у каждого этапа есть колонка, даже пустая', () => {
  const g = groupByStage([{ id: 1, stage: 'new' }, { id: 2, stage: 'ready' }, { id: 3, stage: 'new' }]);
  assert.deepEqual(g.new.map((r) => r.id), [1, 3]);
  assert.deepEqual(g.ready.map((r) => r.id), [2]);
  assert.deepEqual(g.sent, []);
  assert.deepEqual(g.discharged, []);
  assert.deepEqual(g.rejected, []);
});

test('значок документов: «N/M», зелёный только когда всё собрано', () => {
  assert.deepEqual(docsBadge(2, 4), { text: 'Документы 2/4', complete: false });
  assert.deepEqual(docsBadge(4, 4), { text: 'Документы 4/4', complete: true });
  assert.equal(docsBadge(0, 0).complete, false);
});

// FUND_STATS_V1 — плитки статистики над доской «Фондов».
const row = (stage, fund, have, need) => ({ stage, fund, docs_have: have, docs_need: need });

test('статистика: итог, этапы и разрез по фондам', () => {
  const s = fundStats([
    row('new', 'vaqf', 0, 4),
    row('collecting', 'gov_insurance', 2, 3),
    row('collecting', 'saxovat', 4, 4),
    row('ready', 'gov_insurance', 3, 3),
    row('hospitalized', 'vaqf', 4, 4),
    row('discharged', 'saxovat', 4, 4),
    row('sent', 'gov_insurance', 3, 3),
    row('rejected', 'saxovat', 1, 4),
  ]);
  assert.equal(s.total, 8);
  assert.equal(s.ready, 1);
  assert.equal(s.hospitalized, 1);
  assert.equal(s.discharged, 1);
  assert.equal(s.sent, 1);
  assert.deepEqual(s.byFund, { gov_insurance: 3, vaqf: 2, saxovat: 3 });
});

test('«Ждут документов» — только новые и собираемые, где документов не хватает', () => {
  const s = fundStats([
    row('new', 'vaqf', 0, 4),                 // ждёт
    row('collecting', 'gov_insurance', 2, 3), // ждёт
    row('collecting', 'saxovat', 4, 4),       // всё собрано — не ждёт, хоть этап и не сдвинут
    row('rejected', 'vaqf', 0, 4),            // отказ — не ждёт
    row('ready', 'vaqf', 4, 4),
  ]);
  assert.equal(s.waitingDocs, 2);
});

test('«Отказ» считается всегда — скрытая колонка не обнуляет плитку', () => {
  // Доска грузит и отказы; галочка «Показать «Отказ»» прячет только колонку.
  const s = fundStats([row('rejected', 'vaqf', 0, 4), row('rejected', 'saxovat', 1, 4), row('new', 'vaqf', 0, 4)]);
  assert.equal(s.rejected, 2);
});

test('пустая доска — нули, а не исключение; неизвестный фонд не ломает разрез', () => {
  assert.deepEqual(fundStats([]), {
    total: 0, waitingDocs: 0, ready: 0, hospitalized: 0, discharged: 0, sent: 0, rejected: 0,
    byFund: { gov_insurance: 0, vaqf: 0, saxovat: 0 },
  });
  assert.equal(fundStats(null).total, 0);
  const s = fundStats([row('new', 'other', 0, 0)]);
  assert.equal(s.total, 1);
  assert.deepEqual(s.byFund, { gov_insurance: 0, vaqf: 0, saxovat: 0 });
});
