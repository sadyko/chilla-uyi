// SALARY_DISPENSE_V1 — у каждой надписи окна «Выдать зарплату» и у каждого отказа пакетной
// выплаты (payroll.js payrollPayoutsCreate) есть en и uz. Порядок проверок — как в
// fin-payroll-strings.test.mjs: ru = ключ, те же {поля}, ключ один раз, узбекский латиницей
// со знаками ʻ и ʼ, ключ стоит в коде буква в букву. Само окно на en и uz рисует
// finance-dispense.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');
const ROOT = path.join(HERE, '..', '..', '..', '..');

// Ключи блока — от его заголовка до следующего заголовка блока или до конца словаря.
const blockStart = source.indexOf('// SALARY_DISPENSE_V1 —');
const blockNext = blockStart < 0 ? -1 : source.indexOf('\n  // ', blockStart);
const block = blockStart < 0 ? '' : source.slice(blockStart, blockNext > 0 ? blockNext : source.lastIndexOf('};'));
const NEW = [...block.matchAll(/^\s+("(?:[^"\\]|\\.)*"): \{/gm)].map((m) => JSON.parse(m[1]));
// Окно, кнопка в «Операциях», отказы сервера и шаблоны отказов (SERVER_TEMPLATES).
const CODE = ['public/js/admin/views/finance-dispense.js', 'public/js/admin/views/finance-ops.js', 'public/js/admin/views/finance-shared.js',
  'server/services/rpc/payroll.js', 'public/js/admin/i18n.js'].map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8'));
// Уже переведены раньше и снова нужны окну.
const REUSED = ['Вид', 'Способ', 'Заработная плата', 'Аванс', 'Касса, сум', 'Касса, $', 'Карта', 'Банк', 'Месяц', 'Дата',
  'Курс', 'Сотрудники', 'Сотрудник', 'Оклад', 'Осталось', 'Сумма', 'не активен', 'нет курса', 'Процент от выручки',
  'Оклад + KPI', 'Закрыть', 'Сумма, сум', 'Сумма, $', 'Загрузка…', 'Выберите дату.', 'Не удалось загрузить зарплату.',
  'Остаток станет отрицательным: {list}', 'Доллары — целое число больше нуля.',
  'Сумма — число больше нуля, до двух знаков после запятой.', 'Курс — число от 1 000 до 100 000, до двух знаков после запятой.',
  'Сумма — число больше нуля.', 'Сотрудник не найден.', 'Нужен курс доллара: укажите его.', 'Доллары бывают только в Кассе.'];
const SERVER = ['Выберите хотя бы одного сотрудника.', 'За один раз — не больше 200 сотрудников.',
  'Поощрение выплачивают только на вкладке «Зарплата».', 'Сотрудник в списке дважды.', '«{person}»: {r}', 'Строка {n}: {r}',
  'Неверный номер запроса.'];
const slots = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');

test('блок SALARY_DISPENSE_V1 найден: надписи окна, отказы пакета и шаблоны отказов', () => {
  assert.ok(blockStart > 0, 'нет блока SALARY_DISPENSE_V1');
  for (const s of ['Выдать зарплату', 'Выбрать всех', 'Всем одинаково', 'Сотрудников: {n}', 'Итого: {sum}', 'Выплатить', 'Выплатить всё равно',
    'Выдано сотрудникам: {n}, всего {total}', 'Курс нужен: выплата в долларах.', 'Курс нужен: у кого-то из выбранных оклад в долларах.',
    'Выберите месяц.', 'Сотрудников нет.', 'Связь прервалась. Проверьте «Операции»: выплата могла записаться.',
    'Связь прервалась. Проверьте «Операции»: операция могла записаться.', ...SERVER]) {
    assert.ok(NEW.includes(s), 'нет в блоке: ' + s);
  }
});

// Кнопка записи окна — «Выплатить» (решение после ревью): «Выдать» по-английски — «Dispense»,
// так говорят об аптеке, а не о зарплате. «Выдать всё равно» больше нигде не нужен.
test('кнопка записи — «Выплатить» и «Выплатить всё равно»; «Выдать всё равно» убран', () => {
  assert.deepEqual(STRINGS['Выплатить'], { en: 'Pay', ru: 'Выплатить', uz: 'Toʻlash' });
  assert.deepEqual(STRINGS['Выплатить всё равно'], { en: 'Pay anyway', ru: 'Выплатить всё равно', uz: 'Baribir toʻlash' });
  assert.equal(STRINGS['Выдать всё равно'], undefined);
});

// Связь прервалась: в кавычках — имя вкладки «Операции» на языке экрана.
test('«Связь прервалась» — с именем вкладки «Операции» на en и uz', () => {
  for (const k of ['Связь прервалась. Проверьте «Операции»: выплата могла записаться.',
    'Связь прервалась. Проверьте «Операции»: операция могла записаться.']) {
    assert.ok(STRINGS[k].en.includes('«' + STRINGS['Операции'].en + '»'), k);
    assert.ok(STRINGS[k].uz.includes('«' + STRINGS['Операции'].uz + '»'), k);
  }
});

test('новые надписи переведены', () => {
  for (const s of NEW) {
    assert.ok(STRINGS[s], 'нет строки: ' + s);
    assert.equal(STRINGS[s].ru, s, 'ru должен совпадать с ключом: ' + s);
    assert.ok(STRINGS[s].en && STRINGS[s].uz, 'нет en/uz: ' + s);
  }
});

test('надписи, переведённые раньше, на месте', () => {
  for (const s of REUSED) assert.ok(STRINGS[s] && STRINGS[s].en && STRINGS[s].uz, 'нет строки: ' + s);
});

test('в шаблонах те же {поля}, что в русском ключе', () => {
  for (const s of NEW) {
    assert.equal(slots(STRINGS[s].en), slots(s), 'en: ' + s);
    assert.equal(slots(STRINGS[s].uz), slots(s), 'uz: ' + s);
  }
});

test('каждый ключ определён в словаре один раз', () => {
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

test('английский — без русских букв', () => {
  for (const s of NEW) assert.ok(!/[А-Яа-яЁё]/.test(STRINGS[s].en), 'кириллица в en: ' + STRINGS[s].en);
});

// Ключ — ровно та строка, что стоит в коде: переформулировали надпись — словарь
// перестал её находить, и экран снова русский.
test('новые надписи стоят в коде буква в букву', () => {
  for (const s of NEW) assert.ok(CODE.some((src) => src.includes("'" + s + "'")), 'нет в коде: ' + s);
});
