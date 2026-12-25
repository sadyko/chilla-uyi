// EASYMED_REVIEW client-shell-8 / client-shell-10 — счётчики меню и их крючки.
//
// -8: при загрузке модуля admin.js кладёт в window.easymed крючки refreshNav и
//     renderSidebar, а startApp() затем писал window.easymed = { state, supabase,
//     navigate } — и крючки пропадали. «Разделы меню» после «Сохранить» говорили
//     «Меню обновлено», а меню не перерисовывалось; значок чата после прочтения
//     висел до следующего опроса.
// -10: опрос счётчиков каждые 20 секунд стартует при загрузке модуля, ещё до
//     входа. На экране входа доступ «полный» (роль не выбрана), и каждый тик
//     спрашивал пациентов, telegram_chat_unread и website_counts — три 401 в
//     журнал сервера весь день, пока экран входа открыт.
//
// admin.js в node не импортируется (boot стартует сразу): функции берутся из
// его текста и выполняются здесь с заглушками.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const admin = read('public/js/admin.js');

function fnSource(name) {
  const m = new RegExp('\\n(?:async )?function ' + name + '\\(').exec(admin);
  assert.ok(m, name + '() есть в admin.js');
  const end = admin.indexOf('\n}\n', m.index + 1);
  return admin.slice(m.index + 1, end + 2);
}

test('startApp() не стирает крючки refreshNav и renderSidebar', () => {
  const body = fnSource('startApp');
  const line = body.split('\n').find((l) => /window\.easymed\s*=/.test(l));
  assert.ok(line, 'startApp присваивает window.easymed');
  const refreshNav = () => {}, renderSidebar = () => {};
  const win = { easymed: { refreshNav, renderSidebar } };   // так их оставила загрузка модуля
  const state = { view: 'patients' }, supabase = { rpc() {} }, navigate = () => {};
  new Function('window', 'state', 'supabase', 'navigate', line)(win, state, supabase, navigate);
  assert.equal(win.easymed.refreshNav, refreshNav, 'refreshNav на месте');
  assert.equal(win.easymed.renderSidebar, renderSidebar, 'renderSidebar на месте');
  assert.equal(win.easymed.state, state);
  assert.equal(win.easymed.supabase, supabase);
  assert.equal(win.easymed.navigate, navigate);
  // И без крючков (window.easymed ещё не было) — тоже работает.
  const bare = {};
  new Function('window', 'state', 'supabase', 'navigate', line)(bare, state, supabase, navigate);
  assert.equal(bare.easymed.state, state);
});

test('крючки ставятся при загрузке, и их по-прежнему зовут', () => {
  assert.match(admin, /window\.easymed\.refreshNav = loadNavCounts;/);
  assert.match(admin, /window\.easymed\.renderSidebar = renderSidebar;/);
  assert.match(read('public/js/admin/views/nav-visibility-settings.js'), /window\.easymed\.renderSidebar\(\)/);
  assert.match(read('public/js/admin/views/telegram-chat.js'), /window\.easymed\.refreshNav\(\)/);
});

function makeLoadNavCounts(win) {
  const calls = [];
  const q = { select() { return q; }, eq() { return q; }, then(ok) { ok({ count: 4, error: null }); } };
  const supabase = {
    from(t) { calls.push('from:' + t); return q; },
    rpc(n) { calls.push('rpc:' + n); return Promise.resolve({ data: { unread: 2, new_requests: 1 }, error: null }); },
  };
  const navCounts = {};
  let renders = 0;
  const quiet = { warn() {}, error() {}, log() {} };
  const fn = new Function('supabase', 'isModuleAllowed', 'navCounts', 'renderSidebar', 'window', 'console',
    fnSource('loadNavCounts') + '\nreturn loadNavCounts;')(supabase, () => true, navCounts, () => { renders++; }, win, quiet);
  return { fn, calls, navCounts, renders: () => renders };
}

test('до входа опрос счётчиков ничего не спрашивает у сервера', async () => {
  const win = {};   // экран входа: window.CURRENT_USER ещё нет
  const nav = makeLoadNavCounts(win);
  await nav.fn();
  assert.deepEqual(nav.calls, [], 'на экране входа — ни одного запроса');
  assert.equal(nav.renders(), 0, 'и меню под экраном входа не рисуется');
});

test('после входа счётчики спрашиваются, как раньше', async () => {
  const win = { CURRENT_USER: { id: 7, role: 'registrar' }, CLINIC: { id: 3 } };
  const nav = makeLoadNavCounts(win);
  await nav.fn();
  assert.deepEqual(nav.calls, ['from:patients', 'rpc:telegram_chat_unread', 'rpc:website_counts']);
  assert.equal(nav.navCounts.patients, 4);
  assert.equal(nav.navCounts['telegram-chat'], 2);
  assert.equal(nav.navCounts['commercial-tools'], 1);
  assert.equal(nav.renders(), 1);
});

test('сам таймер по-прежнему ставится один раз', () => {
  assert.match(admin, /if \(!window\.__emNavTimer\) window\.__emNavTimer = setInterval\(\(\) => loadNavCounts\(\), 20000\);/);
});
