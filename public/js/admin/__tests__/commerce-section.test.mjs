// COMMERCE_SECTION_V1 — секция «Коммерция» в сайдбаре.
//
// Сайт, заявки с него и Telegram стояли в «Аналитике» — среди того, что
// СМОТРЯТ (дашборд, отчёты). Но это то, чем РАБОТАЮТ, и ведёт их маркетолог,
// а не тот, кто читает выручку. Тест закрепляет и состав секции, и то, что у
// неё есть перевод: заголовок без перевода молча светится по-английски —
// ровно это и происходило с «ANALYTICS».

import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const admin = read('public/js/admin.js');
const i18n = read('public/js/admin/i18n.js');

// Элементы секции — всё между её заголовком и следующим заголовком.
function sectionItems(name) {
  const start = admin.indexOf("{ section: '" + name + "' }");
  assert.ok(start > -1, 'секция ' + name + ' должна быть в NAV');
  const rest = admin.slice(start + 1);
  const nextSection = rest.indexOf('{ section:');
  const block = nextSection > -1 ? rest.slice(0, nextSection) : rest;
  return [...block.matchAll(/\{\s*id:\s*'([^']+)'/g)].map((m) => m[1]);
}

// COMMERCIAL_TOOLS_V1 — в «Коммерции» теперь ОДИН пункт, остальное внутри него
// плитками. Владелец попросил свести три строки в одну.
test('секция «Коммерция» — это один пункт-хаб', () => {
  assert.deepEqual(sectionItems('Commerce'), ['commercial-tools']);
});

// Три экрана уехали внутрь, и у всех трёх МАРШРУТЫ обязаны жить: по ним ведут
// плитки хаба, по ним же открываются сохранённые ссылки. Пункт меню убирали
// этим способом уже трижды (sales-kpi-report, telegram-deeplinks, теперь эти
// три), и каждый раз легко снести заодно маршрут — экран остался бы в коде,
// недостижимый ниоткуда, и пропажу заметил бы только тот, у кого закладка.
test('у спрятанных экранов нет пунктов меню, но маршруты работают', () => {
  const items = sectionItems('Commerce');
  const src = read('public/js/admin.js');
  for (const id of ['website-settings', 'website-requests', 'telegram-settings', 'telegram-deeplinks']) {
    assert.ok(!items.includes(id), id + ' не должен быть пунктом меню');
    assert.ok(src.includes(`case '${id}':`), 'маршрут ' + id + ' обязан остаться');
  }
});

// Плитки перечислены в одном месте — во вьюхе хаба. Если экран уехал внутрь, а
// плитки у него нет, он недостижим мышью вообще: ни пункта, ни двери.
test('у каждого спрятанного экрана есть плитка на хабе', () => {
  const hub = read('public/js/admin/views/commercial-tools.js');
  for (const id of ['website-settings', 'website-requests', 'telegram-settings', 'telegram-deeplinks']) {
    assert.ok(hub.includes(`nav: '${id}'`), 'плитка для ' + id);
  }
});

// Счётчик новых заявок висел на пункте «Заявки с сайта». Уехав внутрь, он
// перестал бы попадаться на глаза — счётчик работы, которого никто не видит,
// не делает ничего. Поэтому его показывает пункт-хаб.
test('счётчик заявок переехал на пункт-хаб', () => {
  const src = read('public/js/admin.js');
  assert.match(src, /navCounts\['commercial-tools'\] = navCounts\['website-requests'\]/,
    'бейдж хаба обязан повторять счётчик заявок');
  const nav = /\{ id: 'commercial-tools'[^}]*\}/.exec(src);
  assert.ok(nav && nav[0].includes("badgeKind: 'alert'"), 'и показываться красным, как раньше');
});

test('в «Аналитике» остались только дашборд и отчёты', () => {
  const items = sectionItems('Analytics');
  assert.ok(!items.includes('website-settings'), 'сайт переехал в «Коммерцию»');
  assert.ok(!items.includes('website-requests'), 'заявки переехали в «Коммерцию»');
  assert.ok(items.includes('dashboard') && items.includes('reports-hub'));
});

// Заголовок секции рисуется как t('sidebar.sections.' + item.section, item.section):
// нет ключа — молча показывается английское имя. Так «Analytics» и светилась
// в русском интерфейсе, пока словарь знал только «Insights».
test('у Commerce и Analytics есть перевод во всех трёх языках', () => {
  const dicts = [...i18n.matchAll(/sections:\s*\{([^}]*)\}/g)].map((m) => m[1]);
  assert.equal(dicts.length, 3, 'словаря должно быть три: en, ru, uz');
  for (const d of dicts) {
    assert.match(d, /\bCommerce:/, 'Commerce переведён');
    assert.match(d, /\bAnalytics:/, 'Analytics переведён (иначе заголовок уйдёт на запасной английский)');
  }
});

// Токен бота — это полный доступ к переписке с пациентами, поэтому экран
// админский целиком. Пункт в сайдбаре этого не меняет.
test('Telegram-бот остаётся админским: роли его не получают', () => {
  const perms = read('public/js/admin/permissions.js');
  assert.match(perms, /view === 'telegram-settings'\)\s*return false;/,
    'отказ должен оставаться явным — на нём же держится исключение в 055.test.js');
});

// TELEGRAM_DEEPLINK_V1 — плитка «Ссылки в бота» в разделе настроек бота.
//
// Искать рекламные ссылки будут в настройках бота: это его продолжение
// наружу. Но плитка обязана ВЕСТИ на существующий экран, а не заводить второй
// редактор ссылок рядом — два набора ссылок разойдутся, и разойдутся молча.
test('плитка «Ссылки в бота» уводит на отдельный экран, а не дублирует его', () => {
  const tg = read('public/js/admin/views/telegram-settings.js');
  const i = tg.indexOf("id: 'deeplinks'");
  assert.ok(i > -1, 'плитка должна быть в SECTIONS');
  assert.match(tg.slice(i, i + 200), /nav:\s*'telegram-deeplinks'/, 'у плитки есть адрес перехода');
  // Переход делается через onNavigate, а не перерисовкой раздела внутри.
  assert.match(tg, /if \(sec\.nav\) return void \(refs\.onNavigate && refs\.onNavigate\(sec\.nav\)\);/);
  assert.match(tg, /refs\.onNavigate = onNavigate;/, 'onNavigate сохраняется, а не выбрасывается');
});

// CRM_IN_OPERATIONS_V1 — заявка это работа стойки, а не приёма.
//
// Хлебная крошка проверяется вместе с меню нарочно: раздел и крошка — два
// независимых списка, и переезд пункта правит только один из них, если про
// второй забыть. Тогда меню показывает «Операции», а заголовок страницы
// продолжает говорить «Клиника» — расхождение, которое никто не замечает,
// потому что по отдельности оба выглядят правильно.
test('CRM живёт в «Операциях» — и в меню, и в хлебных крошках', () => {
  const ops = sectionItems('Operations');
  assert.ok(ops.includes('crm'), 'CRM должен быть в «Операциях»');
  assert.ok(!sectionItems('Clinical').includes('crm'), 'и не остаться в «Клинике»');
  assert.equal(ops[0], 'crm', 'первым: заявка — начало воронки, переписка и касса после');
  assert.match(admin, /crm:\s*\['Operations',/, 'крошка переехала вместе с пунктом');
});
