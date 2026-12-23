// FUND_CASES_V1 — какие документы требует каждый фонд. Источник один: его читают
// и сервер (запрет этапа «Документы готовы»), и экран (чек-лист).
import test from 'node:test';
import assert from 'node:assert/strict';
import { FUNDS, FUND_KEYS, FUND_LABEL, DOC_LABEL, requiredDocs, docLabel } from '../../../public/js/shared/fund-docs.js';

test('три фонда с русскими подписями', () => {
  assert.deepEqual(FUND_KEYS, ['gov_insurance', 'vaqf', 'saxovat']);
  assert.equal(FUND_LABEL.gov_insurance, 'Государственное страхование');
  assert.equal(FUND_LABEL.vaqf, 'VAQF');
  assert.equal(FUND_LABEL.saxovat, "Saxovat va ko'mak");
  assert.equal(FUNDS.length, 3);
});

test('обязательные документы по фондам — ровно как в спецификации', () => {
  assert.deepEqual(requiredDocs('gov_insurance'), ['passport', 'xulosa', 'order']);
  assert.deepEqual(requiredDocs('vaqf'), ['passport', 'xulosa', 'vaqf_certificate', 'order']);
  assert.deepEqual(requiredDocs('saxovat'), ['passport', 'xulosa', 'mahalla_decision', 'order']);
});

test('неизвестный фонд — пустой список, а не исключение', () => {
  assert.deepEqual(requiredDocs('nope'), []);
  assert.deepEqual(requiredDocs(undefined), []);
});

test('у каждого требуемого документа есть подпись', () => {
  for (const f of FUND_KEYS) for (const k of requiredDocs(f)) assert.ok(DOC_LABEL[k], k);
  assert.equal(docLabel('xulosa'), 'Заключение врача (XULOSA)');
  assert.equal(docLabel('order'), "Направление (Yo'llanma)");
  assert.equal(docLabel('zzz'), 'zzz');
});
