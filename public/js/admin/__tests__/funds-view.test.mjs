// public/js/admin/__tests__/funds-view.test.mjs
// FUND_CASES_V1 — экран «Фонды» подключён и не зовёт несуществующих помощников
// (тот же класс поломки, что CRM_HELPERS_DEFINED_V1 поймал в crm.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const src = read('public', 'js', 'admin', 'views', 'funds.js');
const admin = read('public', 'js', 'admin.js');
const perms = read('public', 'js', 'admin', 'permissions.js');

const defined = (name) => new RegExp(`(?:^|\\n)\\s*(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`).test(src);

for (const name of ['renderFunds', 'load', 'paintBoard', 'openNewCase', 'openCase']) {
  test(`${name} определена`, () => assert.ok(defined(name), name));
}

test('экран зовёт серверные функции случаев фондов', () => {
  for (const rpc of ['fund_case_board', 'fund_case_create', 'fund_case_get', 'fund_case_attach', 'fund_case_set_stage', 'fund_case_reuse_doc']) {
    assert.match(src, new RegExp(`'${rpc}'`), rpc);
  }
});

test('пациент заводится той же формой, что регистратура', () => {
  assert.match(src, /patientFormCard\(/);
  assert.match(src, /openDuplicatePatientDialog\(/);
});

test('пункт меню, хлебные крошки, маршрут и модуль прав', () => {
  assert.match(admin, /\{ id: 'funds', label: 'Фонды'/);
  assert.match(admin, /funds:\s*\['Operations', 'Фонды'\]/);
  assert.match(admin, /case 'funds': return void await renderFunds\(viewRoot/);
  assert.match(perms, /key: 'funds'/);
});

test('renderFunds сбрасывает фильтры до первого load() (состояние модуля переживает навигацию)', () => {
  const start = src.indexOf('export async function renderFunds');
  const body = src.slice(start, src.indexOf('\nasync function load', start));
  const reset = body.search(/Object\.assign\(state,\s*\{[^}]*fund:\s*''[^}]*search:\s*''[^}]*from:\s*''[^}]*to:\s*''[^}]*showRejected:\s*false/);
  const firstLoad = body.indexOf('await load()');
  assert.ok(reset >= 0, 'сброс фильтров есть');
  assert.ok(firstLoad < 0 || reset < body.indexOf('await load()', 0), 'сброс раньше load()');
  assert.ok(reset < body.lastIndexOf('await load()'));
});

// FUNDS_DND_V1 / FUNDS_TONES_V1 — перетаскивание и цвета этапов.
test('карточки перетаскиваются, колонки принимают и зовут смену этапа', () => {
  assert.match(src, /draggable:\s*'true'/);
  assert.match(src, /'dragstart'|ondragstart/);
  assert.match(src, /'drop'|ondrop/);
  assert.match(src, /moveTarget\(/);
});

test('колонки и плитки помечены этапом, у каждого этапа есть свой цвет в CSS', async () => {
  assert.match(src, /'data-stage': key/, 'колонка доски несёт data-stage');
  assert.match(src, /statTile\([^)]*'hospitalized'/, 'плитка этапа несёт его ключ');
  const css = read('public', 'css', 'admin-views.css');
  const { STAGES } = await import('../views/funds-board.js');
  for (const [key] of STAGES) {
    assert.match(css, new RegExp(`\[data-stage="${key}"\]`), `нет цвета для этапа ${key}`);
  }
});

// FUNDS_NEWCASE_V2 — фонд выбирается карточками, а не выпадающим списком.
test('«Новый случай»: фонд — карточки-радио со списком требуемых документов', async () => {
  const start = src.indexOf('function openNewCase(');
  const body = src.slice(start, src.indexOf('\nasync function openCase(', start));
  assert.ok(start > -1 && body.length > 0, 'openNewCase на месте');
  assert.doesNotMatch(body, /h\('select'/, 'выпадающего списка фондов больше нет');
  assert.match(body, /role: 'radio'/);
  assert.match(body, /'aria-checked'/);
  assert.match(body, /requiredDocs\(/, 'в карточке фонда перечислены его документы');
  assert.doesNotMatch(body, /fundSel\b/, 'старый select не остался в проверках');
  const css = read('public', 'css', 'admin-views.css');
  const { FUND_KEYS } = await import('../../shared/fund-docs.js');
  for (const k of FUND_KEYS) assert.match(css, new RegExp(`\[data-fund="${k}"\]`), `нет цвета для фонда ${k}`);
});

// FUND_INPATIENT_V1 / FUND_SET_FUND_V1 — окно случая и доска.
test('окно случая: «Изменить фонд» зовёт fund_case_set_fund', () => {
  assert.match(src, /'fund_case_set_fund'/);
  assert.match(src, /Изменить фонд/);
});

test('кнопки «Госпитализация»/«Выписан» и шаг назад из стационара неактивны с объяснением', () => {
  const start = src.indexOf('async function openCase(');
  const body = src.slice(start);
  assert.match(body, /SYSTEM_STAGES/);
  assert.match(body, /стационар/);
});

test('бросок карточки в системную колонку показывает объяснение, а не молчит', () => {
  const start = src.indexOf('async function dropOn(');
  const body = src.slice(start, src.indexOf('\n}', start));
  assert.match(body, /mv\.error/);
});

test('история понимает смену фонда и пометку «автоматически»', () => {
  const start = src.indexOf('function eventText(');
  const body = src.slice(start, src.indexOf('\n  }', start));
  assert.match(body, /'fund'/);
  assert.match(body, /' · '/);
});

// FUNDS_COLUMN_SCROLL_V1 — у каждой колонки своя прокрутка и подгрузка по 20.
test('колонки прокручиваются сами по себе и подгружают карточки по прокрутке', () => {
  const start = src.indexOf('function paintBoard(');
  const body = src.slice(start, src.indexOf('\nfunction caseCard(', start));
  assert.match(body, /fund-col__body/);
  assert.match(body, /nextShown\(/);
  assert.match(body, /'scroll'|onscroll/);
  const css = read('public', 'css', 'admin-views.css');
  assert.match(css, /\.fund-col__body\s*\{[^}]*overflow-y:\s*auto/, 'тело колонки прокручивается');
});
