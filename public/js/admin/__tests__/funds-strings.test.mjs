// EASYMED_REVIEW clinical-documents-funds-11 (и -6) — надписи «Фондов» и «Document
// templates» переведены. Те же проверки, что в funds-restore-strings.test.mjs, плюс
// одинаковые {слоты} в трёх языках и полнота: у КАЖДОЙ русской строки funds.js есть
// запись в словаре (h() переводит только точным ключом, i18n.js tr()). Сам экран на
// узбекском рисует clinical-documents-funds-2-live.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (...p) => fs.readFileSync(path.join(HERE, '..', ...p), 'utf8');
const dictionary = read('i18n-strings.js');
const SOURCES = {
  funds: read('views', 'funds.js'),
  board: read('views', 'funds-board.js'),
  documents: read('views', 'documents.js'),
};

const NEW = {
  funds: [
    'Всего случаев', 'Ждут документов', 'Случаев пока нет',
    'Под выбранные фильтры не попал ни один случай. Снимите фильтры или расширьте период.',
    'Когда пациента ведут по фонду, случай заводят здесь: документы, этапы и сроки в одном месте.',
    'Не удалось загрузить случаи: {e}', 'Документы {have}/{need}', '{have} из {need}',
    'Этап: {stage}', 'Фонд: {fund}', 'Не хватает: {docs}',
    'Выберите фонд.', 'Случай создан.', 'Случай не создан: {e}', 'Пациент не сохранён: {e}',
    'Случай', 'Не удалось открыть случай: {e}',
    'Удалить заявку', 'Удалить заявку целиком?',
    'Это НЕ «Отказ»: отказ значит «фонд не дал», и такие заявки считают. Удаление — для записей, которых не должно было быть.',
    'Напишите причину:', 'Заявка удалена. Вернуть её может администратор.', 'Не удалось удалить заявку.',
    'Заявка исчезнет с доски и из счётчиков. История сохранится, вернуть может администратор.',
    'Случай создан', 'Загружен документ — {doc}', 'Заменён документ — {doc}', 'Удалён документ — {doc}',
    'Заявка удалена: {reason}', 'Заявка возвращена из удалённых',
    'Файл больше 20 МБ.', 'Документ загружен.', 'Не удалось загрузить: {e}', 'Файл недоступен.',
    'Удалить документ «{doc}»?',
    'Слот снова станет пустым, и этап, который требует этот документ, будет закрыт.',
    'Документ удалён.', 'Документ перенесён.',
  ],
  // Пометки автоматических переходов: их пишет сервер (fund-cases.js), экран переводит.
  server: ['автоматически: поступление в стационар', 'автоматически: выписка из стационара'],
  // Отказы сервера (fund-cases.js), которые экран показывает тостом через tr(e.message).
  refusals: ['Документ больше не приложен к прошлому случаю: его заменили или удалили. Обновите окно случая.'],
  board: [
    'Этап «Госпитализация» ставится автоматически при поступлении пациента в стационар.',
    'Этап «Выписан» ставится автоматически при выписке пациента из стационара.',
  ],
  documents: [
    'Шаблоны документов не сохранены: {e}',
    'Сохранять шаблоны документов может только администратор.',
    'Логотип слишком большой даже после уменьшения — выберите изображение попроще.',
  ],
};
const ALL = Object.values(NEW).flat();
const slots = (s) => (String(s).match(/\{\w+\}/g) || []).sort();

test('новые надписи переведены', () => {
  for (const s of ALL) {
    assert.ok(STRINGS[s], 'нет строки: ' + s);
    assert.equal(STRINGS[s].ru, s, 'ru должен совпадать с ключом: ' + s);
    assert.ok(STRINGS[s].en && STRINGS[s].uz, 'нет en/uz: ' + s);
    assert.notEqual(STRINGS[s].en, s, 'en не переведён: ' + s);
  }
});

test('одни и те же {слоты} в трёх языках', () => {
  for (const s of ALL) {
    for (const lang of ['ru', 'en', 'uz']) assert.deepEqual(slots(STRINGS[s][lang]), slots(s), lang + ': ' + s);
  }
});

test('каждый новый ключ определён в словаре один раз', () => {
  for (const s of ALL) {
    const n = dictionary.split(JSON.stringify(s) + ':').length - 1;
    assert.equal(n, 1, 'ключ встречается ' + n + ' раз: ' + s);
  }
});

test('узбекский — латиницей со знаками ʻ и ʼ, без прямого апострофа', () => {
  for (const s of ALL) {
    const uz = STRINGS[s].uz;
    assert.ok(!/['`’‘]/.test(uz), 'прямой апостроф в uz: ' + uz);
    assert.ok(!/[А-Яа-яЁё]/.test(uz), 'кириллица в uz: ' + uz);
  }
});

test('новые надписи стоят в коде буква в букву', () => {
  for (const s of NEW.funds) assert.ok(SOURCES.funds.includes("'" + s + "'"), 'funds.js: нет надписи ' + s);
  for (const s of NEW.board) assert.ok(SOURCES.board.includes("'" + s + "'"), 'funds-board.js: нет надписи ' + s);
  for (const s of NEW.documents) assert.ok(SOURCES.documents.includes("'" + s + "'"), 'documents.js: нет надписи ' + s);
  const server = fs.readFileSync(path.join(HERE, '..', '..', '..', '..', 'server', 'services', 'rpc', 'fund-cases.js'), 'utf8');
  for (const s of NEW.server) assert.ok(server.includes(s), 'fund-cases.js больше не пишет: ' + s);
  for (const s of NEW.refusals) assert.ok(server.includes("'" + s + "'"), 'fund-cases.js больше не отказывает так: ' + s);
});

// Строковые литералы файла без комментариев: '…', "…" и `…` (с ${…} внутри).
function literals(src) {
  const out = [];
  let i = 0;
  const n = src.length;
  const quoted = (q) => {
    let s = ''; i++;
    while (i < n && src[i] !== q) {
      if (src[i] === '\\') { s += src[i + 1] === 'n' ? '\n' : src[i + 1]; i += 2; continue; }
      s += src[i++];
    }
    i++; return s;
  };
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 2; continue; }
    if (c === "'" || c === '"' || c === '`') { out.push(quoted(c)); continue; }
    i++;
  }
  return out;
}

test('«Фонды»: у каждой русской строки экрана есть перевод — склеек и пропусков нет', () => {
  const missing = literals(SOURCES.funds).filter((s) => /[А-Яа-яЁё]/.test(s) && !STRINGS[s] && !STRINGS[s.trim()]);
  assert.deepEqual(missing, []);
});
