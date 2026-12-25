// EASYMED_REVIEW client-shell-11 — колокольчик и баннеры уведомлений после входа.
//
// renderNotifications() звали только из boot(), когда сессия уже была (F5 после входа).
// Вход через форму и первая смена пароля страницу не перезагружают: submit → onAuthed(),
// а boot() к тому времени давно вернулся на showLogin(). Колокольчика и баннера
// («Данные клиники» и др.) не было до F5. Все три пути сходятся в onAuthed() — там и
// рисуем, ровно один раз.
//
// admin.js в node не импортируется (boot стартует сразу): функции берутся из его текста
// и выполняются здесь с заглушками, как в nav-hooks-login.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const admin = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin.js'), 'utf8');

function fnSource(name) {
  const m = new RegExp('\\n(?:async )?function ' + name + '\\(').exec(admin);
  assert.ok(m, name + '() есть в admin.js');
  const end = admin.indexOf('\n}\n', m.index + 1);
  return admin.slice(m.index + 1, end + 2);
}

const CLINIC = { id: 3, name: 'Тестовая клиника' };

// onAuthed() из admin.js с заглушками. `win.CLINIC` до вызова — как его оставил boot():
// на входе через форму это null (запрос клиники до входа получил 401).
function makeOnAuthed(win, { render } = {}) {
  const log = [];
  const warns = [];
  const step = (name) => async () => { log.push(name); };
  const deps = {
    window: win,
    ensureClinicContext: async () => { log.push('ensureClinicContext'); if (!win.CLINIC) win.CLINIC = CLINIC; return win.CLINIC; },
    supabase: {},
    loadDocBrandingAsync: step('loadDocBrandingAsync'),
    initBranchContext: step('initBranchContext'),
    setNavCatalog: () => { log.push('setNavCatalog'); },
    NAV: [],
    loadNavVisibility: step('loadNavVisibility'),
    state: {},
    actorFromUser: (u) => ({ id: u.id }),
    applyActorPermissions: step('applyActorPermissions'),
    startApp: () => { log.push('startApp'); },
    renderNotifications: (clinic) => {
      log.push('renderNotifications:' + (clinic && clinic.id));
      return render ? render(clinic) : Promise.resolve();
    },
    console: { warn: (...a) => warns.push(a), error() {}, log() {} },
  };
  const names = Object.keys(deps);
  const fn = new Function(...names, fnSource('onAuthed') + '\nreturn onAuthed;')(...names.map((k) => deps[k]));
  return { fn, log, warns, deps };
}

const tick = () => new Promise((r) => setImmediate(r));

test('вход через форму рисует колокольчик и баннеры — без F5', async () => {
  const win = { CLINIC: null };
  const { fn, log } = makeOnAuthed(win);
  await fn({ id: 7, is_super_admin: false });
  const calls = log.filter((x) => x.startsWith('renderNotifications'));
  assert.deepEqual(calls, ['renderNotifications:3'],
    'onAuthed() рисует уведомления один раз, для клиники, найденной после входа');
  assert.ok(log.indexOf('ensureClinicContext') < log.indexOf('renderNotifications:3'),
    'клиника найдена раньше, чем по ней строятся уведомления');
  assert.ok(log.indexOf('startApp') < log.indexOf('renderNotifications:3'),
    'уведомления рисуются в уже запущенную оболочку');
});

test('суперадмину уведомления клиники не рисуются — как и раньше в boot()', async () => {
  const { fn, log } = makeOnAuthed({ CLINIC: CLINIC });
  await fn({ id: 1, is_super_admin: true });
  assert.deepEqual(log.filter((x) => x.startsWith('renderNotifications')), []);
  assert.ok(log.includes('startApp'), 'оболочка при этом запускается');
});

test('сбой или долгий запрос уведомлений не мешают входу', async () => {
  // Отказ: вход завершается, ошибка уходит в console.warn, без необработанного отказа.
  const failing = makeOnAuthed({ CLINIC: null }, { render: () => Promise.reject(new Error('boom')) });
  await failing.fn({ id: 7 });
  await tick();
  assert.ok(failing.log.includes('renderNotifications:3'), 'уведомления запрошены');
  assert.equal(failing.warns.length, 1, 'ошибка уведомлений записана в console.warn');
  assert.equal(failing.warns[0][0], '[notifications]');

  // Запрос, что не отвечает: onAuthed() его не ждёт (в boot() его тоже не ждали).
  const hanging = makeOnAuthed({ CLINIC: null }, { render: () => new Promise(() => {}) });
  const done = await Promise.race([hanging.fn({ id: 7 }).then(() => 'done'), tick().then(() => 'stuck')]);
  assert.equal(done, 'done', 'вход не ждёт ответа уведомлений');
  assert.ok(hanging.log.includes('renderNotifications:3'));
});

test('F5 с открытой сессией (boot) рисует уведомления ровно один раз', async () => {
  const win = { CLINIC: null };
  const inner = makeOnAuthed(win);
  let bootCalls = 0;
  const deps = {
    setStatus: () => {},
    pingSupabase: () => Promise.resolve(true),
    initClinicContext: async () => { win.CLINIC = CLINIC; return { slug: 'local', clinic: CLINIC }; },
    supabase: {},
    document: { querySelector: () => null },
    rehydrateUserFromSession: async () => ({ id: 7, is_super_admin: false }),
    showLogin: () => { throw new Error('сессия есть — экрана входа быть не должно'); },
    signOutAndShowPendingReview: async () => { throw new Error('клиника не отклонена'); },
    onAuthed: inner.fn,
    renderNotifications: (clinic) => { bootCalls++; return inner.deps.renderNotifications(clinic); },
    console: inner.deps.console,
  };
  const names = Object.keys(deps);
  const boot = new Function(...names, fnSource('boot') + '\nreturn boot;')(...names.map((k) => deps[k]));
  await boot();
  assert.deepEqual(inner.log.filter((x) => x.startsWith('renderNotifications')), ['renderNotifications:3'],
    'один колокольчик: boot() и onAuthed() не рисуют его оба');
  assert.equal(bootCalls, 0, 'boot() сам не рисует — это делает onAuthed()');
});
