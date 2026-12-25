// EASYMED_REVIEW client-shell-7 — оболочка (admin.js) на en и uz.
//
// В меню «Очередь», «Чат с пациентами» и «Старший кассир» не имели ключа
// sidebar.nav: по-узбекски и по-английски оставались русскими, а «Старший
// кассир» на всех трёх языках читался «Head cashier». Вкладки открывались
// с надписью из CRUMBS, и половины их не было в словаре («New patient
// registration» по-русски). «Нет доступа» говорил о роли только по-английски,
// колокольчик, кнопки приложения и выбор страны у телефона — только по-русски.
//
// admin.js в node не импортируется (boot стартует сразу): функции оболочки
// берутся из его текста и выполняются здесь же, со словарём настоящего i18n.js.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

globalThis.document = { documentElement: {}, addEventListener() {}, removeEventListener() {} };
globalThis.window = {
  location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
  dispatchEvent() {}, addEventListener() {},
};
globalThis.localStorage = window.localStorage;
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } };

const shell = await import('../i18n.js?v=fin2');   // копия admin.js: t() и tr() оболочки
const ui = await import('../i18n.js');             // копия ui.js: её tr() зовёт h()
const { STRINGS } = await import('../i18n-strings.js?v=fin2');
const { PHONE_COUNTRIES } = await import('../phone-format.js');

const admin = read('public/js/admin.js');
const LANGS = ['ru', 'en', 'uz'];
const CYR = /[А-Яа-яЁё]/;

function inLang(lang, fn) {
  shell.setLang(lang); ui.setLang(lang);
  try { return fn(); } finally { shell.setLang('en'); ui.setLang('en'); }
}
// Текст функции верхнего уровня admin.js: от «function name(» до первой «\n}\n».
function fnSource(name) {
  const m = new RegExp('\\n(?:async )?function ' + name + '\\(').exec(admin);
  assert.ok(m, name + '() есть в admin.js');
  const end = admin.indexOf('\n}\n', m.index + 1);
  return admin.slice(m.index + 1, end + 2);
}
function constSource(name) {
  const start = admin.indexOf('const ' + name + ' = ');
  assert.ok(start > -1, name + ' есть в admin.js');
  const open = admin[admin.indexOf('=', start) + 2];
  const end = admin.indexOf('\n' + (open === '[' ? ']' : '}') + ';', start);
  return admin.slice(start, end + 3);
}
const NAV = new Function(constSource('NAV') + '\nreturn NAV;')();
const CRUMBS = new Function(constSource('CRUMBS') + '\nreturn CRUMBS;')();

// h() из ui.js: строки-дети переводит своей копией tr().
const hStub = (tag, props, ...children) => ({
  tag, props,
  children: children.flat(Infinity).filter((c) => c != null && c !== false).map((c) => (typeof c === 'string' ? ui.tr(c) : c)),
});
const textOf = (n) => (n == null ? '' : typeof n === 'string' ? n : (n.children || []).map(textOf).join(' '));

function assertLangs(row, what) {
  assert.ok(CYR.test(row.ru), what + ' по-русски: ' + row.ru);
  assert.ok(!CYR.test(row.en), what + ' по-английски: ' + row.en);
  assert.ok(!CYR.test(row.uz), what + ' по-узбекски: ' + row.uz);
}

test('каждый пункт меню назван на всех трёх языках', () => {
  const items = NAV.filter((i) => i.id);
  assert.ok(items.length > 10, 'NAV прочитан: ' + items.length);
  for (const { id, label } of items) {
    // renderSidebar: h('span', null, t('sidebar.nav.' + id, label)) — t(), затем tr() внутри h().
    const row = Object.fromEntries(LANGS.map((l) => [l, inLang(l, () => ui.tr(shell.t('sidebar.nav.' + id, label)))]));
    assertLangs(row, 'пункт ' + id);
  }
});

test('у «Очереди», CRM, чата и старшего кассира свой ключ sidebar.nav', () => {
  const WANT = {
    queue: { ru: 'Очередь', en: 'Queue', uz: 'Navbat' },
    crm: { ru: 'CRM · Заявки', en: 'CRM · Requests', uz: 'CRM · Arizalar' },
    'telegram-chat': { ru: 'Чат с пациентами', en: 'Patient chat', uz: 'Bemorlar bilan chat' },
    'cashier-head': { ru: 'Старший кассир', en: 'Head cashier', uz: 'Katta kassir' },
  };
  for (const [id, want] of Object.entries(WANT)) {
    for (const l of LANGS) {
      assert.equal(inLang(l, () => shell.t('sidebar.nav.' + id)), want[l], `sidebar.nav.${id} (${l})`);
    }
  }
});

test('каждая вкладка открывается с надписью на языке экрана', () => {
  const SECTIONS = { 'rep-x': { label: 'Пациенты' }, 'set-x': { label: 'Сотрудники' } };
  const initialTabLabel = new Function('CRUMBS', 'SECTIONS', fnSource('initialTabLabel') + '\nreturn initialTabLabel;')(CRUMBS, SECTIONS);
  // paintTabStrip пишет надпись вкладки через одну функцию — её и берём.
  const paint = fnSource('paintTabStrip');
  const m = /<span class="ts-tab-label">\$\{escapeAttr\((\w+)\(t\.label\)\)\}<\/span>/.exec(paint);
  assert.ok(m, 'надпись вкладки в paintTabStrip');
  const label = m[1] === 'tr' ? shell.tr
    : new Function('tr', fnSource(m[1]) + '\nreturn ' + m[1] + ';')(shell.tr);
  const hint = /title="\$\{escapeAttr\((\w+)\(t\.label\)\)\}"/.exec(paint);
  assert.ok(hint && hint[1] === m[1], 'подсказка вкладки — тем же путём, что и надпись');
  const SAME_EVERYWHERE = new Set(['API']);
  const views = [...Object.keys(CRUMBS), 'report:rep-x', 'settings:set-x'];
  for (const view of views) {
    const raw = initialTabLabel(view, null);
    const row = Object.fromEntries(LANGS.map((l) => [l, inLang(l, () => label(raw))]));
    if (SAME_EVERYWHERE.has(raw)) continue;
    assertLangs(row, 'вкладка ' + view + ' («' + raw + '»)');
  }
  assert.deepEqual(Object.fromEntries(LANGS.map((l) => [l, inLang(l, () => label(initialTabLabel('report:rep-x', null)))])),
    { ru: 'Отчёт · Пациенты', en: 'Report · Patients', uz: 'Hisobot · Bemorlar' });
});

test('«Нет доступа» называет роль на языке экрана', () => {
  let role = null;
  const accessDenied = new Function('h', 'Icon', 'navigate', 'firstAllowedView', 'currentRoleLabel', 'tr',
    fnSource('accessDenied') + '\nreturn accessDenied;')(hStub, () => null, () => {}, () => 'patients', () => role, shell.tr);
  const said = (l) => inLang(l, () => textOf(accessDenied()).replace(/\s+/g, ' ').trim());
  role = 'Night shift';
  assert.equal(said('ru'), 'Нет доступа У роли «Night shift» нет доступа к этому разделу. На главную страницу');
  assert.equal(said('en'), 'No access The “Night shift” role doesn’t have access to this section. Go to my home page');
  assert.equal(said('uz'), 'Kirish yoʻq «Night shift» rolida bu boʻlimga kirish huquqi yoʻq. Bosh sahifaga oʻtish');
  role = 'Кассир';   // роль из словаря переводится
  assert.ok(said('en').includes('The “Cashier” role'), said('en'));
  role = null;
  assert.equal(said('ru'), 'Нет доступа У вас нет доступа к этому разделу. На главную страницу');
  assert.equal(said('en'), 'No access You don’t have access to this section. Go to my home page');
  assert.equal(said('uz'), 'Kirish yoʻq Sizda bu boʻlimga kirish huquqi yoʻq. Bosh sahifaga oʻtish');
});

// Новые русские надписи: ключ — та строка, что стоит в коде, en и uz есть,
// слоты одинаковые, uz пишет ʻ и ʼ, ключ определён один раз.
const NEW = {
  'Данные клиники': 'public/js/admin/notifications.js',
  'Заполните название, телефон и адрес клиники.': 'public/js/admin/notifications.js',
  'Всё в порядке — уведомлений нет.': 'public/js/admin/notifications.js',
  'Выбрать страну': 'public/js/admin/phone-input.js',
  'Обновить приложение': 'public/admin.html',
  'Установить приложение': 'public/js/admin.js',
  'Установить EasyMed Light как приложение': 'public/js/admin.js',
  'У роли «{role}» нет доступа к этому разделу.': 'public/js/admin.js',
  'У вас нет доступа к этому разделу.': 'public/js/admin.js',
  'Календарь записи': 'public/js/admin.js',
  'Очередь': 'public/js/admin.js',
  'Чат с пациентами': 'public/js/admin.js',
  'Зарплата врачей': 'public/js/admin.js',
  'Разделы меню': 'public/js/admin.js',
  ...Object.fromEntries(PHONE_COUNTRIES.map((c) => [c.name, 'public/js/admin/phone-format.js'])),
};
const NEW_EN_SOURCE = ['New patient registration', 'Patient workspace', "Doctor's room", 'Visits', 'Consultation', 'Report'];

test('новые надписи оболочки есть в словаре на трёх языках', () => {
  const source = read('public/js/admin/i18n-strings.js');
  const slots = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');
  for (const s of [...Object.keys(NEW), ...NEW_EN_SOURCE]) {
    const e = STRINGS[s];
    assert.ok(e, 'нет перевода: ' + s);
    assert.ok(e.en && e.ru && e.uz, 'все три языка: ' + s);
    if (CYR.test(s)) assert.equal(e.ru, s, 'ru = ключ: ' + s);
    else assert.equal(e.en, s, 'en = ключ: ' + s);
    assert.ok(!CYR.test(e.en), 'кириллица в en: ' + e.en);
    assert.ok(!CYR.test(e.uz), 'кириллица в uz: ' + e.uz);
    assert.ok(!/['`’‘]/.test(e.uz), 'прямой апостроф в uz: ' + e.uz);
    assert.equal(slots(e.en), slots(s), 'слоты en: ' + s);
    assert.equal(slots(e.uz), slots(s), 'слоты uz: ' + s);
    assert.equal(source.split(JSON.stringify(s) + ':').length - 1, 1, 'ключ один раз: ' + s);
  }
});

test('новые надписи стоят в коде буква в букву', () => {
  for (const [s, file] of Object.entries(NEW)) {
    const src = read(file);
    assert.ok(src.includes("'" + s + "'") || src.includes('"' + s + '"'), file + ': нет надписи ' + s);
  }
});

test('подсказка «Обновить», кнопка «Установить» и выбор страны идут через tr()', () => {
  const lang = fnSource('applyTopbarLang');
  assert.match(lang, /getElementById\('topbar-reload'\)/, 'applyTopbarLang переводит кнопку обновления');
  assert.match(lang, /tr\('Обновить приложение'\)/);
  assert.match(admin, /btn\.title = tr\('Установить EasyMed Light как приложение'\)/);
  assert.match(admin, /tr\('Установить приложение'\)/);
  const phone = read('public/js/admin/phone-input.js');
  assert.match(phone, /trigger\.title = tr\(c\.name\)/);
  assert.match(phone, /trigger\.title = tr\('Выбрать страну'\)/);
});
