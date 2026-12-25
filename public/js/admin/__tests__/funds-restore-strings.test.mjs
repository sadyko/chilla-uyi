// EASYMED_REVIEW clinical-documents-funds-3 — у каждой новой надписи окна «Удалённые
// заявки» в «Фондах» есть en и uz. Те же проверки, что в cash-deposit-strings.test.mjs;
// само окно рисует clinical-documents-funds-live.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');
const funds = fs.readFileSync(path.join(HERE, '..', 'views', 'funds.js'), 'utf8');

const NEW = [
  'Удалённые заявки',
  'Удалённых заявок нет.',
  'Вернуть',
  'Удалена',
  'Заявка возвращена на доску.',
  'Не удалось вернуть заявку.',
  'Не удалось загрузить удалённые заявки.',
  'Возвращённая заявка встаёт на доску на тот же этап — с документами и историей.',
];

test('новые надписи переведены', () => {
  for (const s of NEW) {
    assert.ok(STRINGS[s], 'нет строки: ' + s);
    assert.equal(STRINGS[s].ru, s, 'ru должен совпадать с ключом: ' + s);
    assert.ok(STRINGS[s].en && STRINGS[s].uz, 'нет en/uz: ' + s);
    assert.notEqual(STRINGS[s].en, s, 'en не переведён: ' + s);
  }
});

test('каждый новый ключ определён в словаре один раз', () => {
  for (const s of NEW) {
    const n = source.split(JSON.stringify(s) + ':').length - 1;
    assert.equal(n, 1, 'ключ встречается ' + n + ' раз: ' + s);
  }
});

test('узбекский — латиницей со знаками ʻ и ʼ, без прямого апострофа', () => {
  for (const s of NEW) {
    const uz = STRINGS[s].uz;
    assert.ok(!/['`’‘]/.test(uz), 'прямой апостроф в uz: ' + uz);
    assert.ok(!/[А-Яа-яЁё]/.test(uz), 'кириллица в uz: ' + uz);
  }
});

test('новые надписи стоят в «Фондах» буква в букву', () => {
  for (const s of NEW) assert.ok(funds.includes("'" + s + "'"), 'funds.js: нет надписи ' + s);
});
