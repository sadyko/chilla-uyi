// APP_VERSION_V1 — «Версия X»: какая версия программы работает. Владелец спросил, как
// узнать, что Chilla Uyi обновилась. Строка стоит в меню пользователя (у всех, кто вошёл)
// и наверху «Настроек» (у администратора); число отдаёт сервер (RPC app_version).
// Заглушка DOM — как в fin-strings.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..', '..');

class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.style = {}; this.children = []; this.attrs = {};
    this.className = ''; this._text = ''; this._l = {}; this.dataset = {};
  }
  appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
  get firstChild() { return this.children.length ? this.children[0] : null; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
  addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
  removeEventListener() {}
  querySelector() { return null; }
  remove() {}
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); this.children.length = 0; }
  get classList() {
    const s = this;
    return { contains: (c) => String(s.className).split(/\s+/).includes(c), add() {}, remove() {}, toggle() {} };
  }
  get isConnected() { return true; }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.nodeType = 3; this._text = String(t); } }
function mkEl(tag) {
  const el = new FakeNode(tag);
  if (el.tagName === 'TEMPLATE') {   // ui.js Icon() строит svg через <template>
    el.content = { firstChild: null };
    Object.defineProperty(el, 'innerHTML', {
      set(v) { const s = new FakeNode('svg'); s._text = String(v); el.content.firstChild = s; },
      get() { return ''; },
    });
  }
  return el;
}
globalThis.Node = FakeNode;
globalThis.document = {
  createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
  head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
  addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
  querySelectorAll() { return []; },
};
globalThis.window = {
  location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
  open: () => null, dispatchEvent() {},   // setLang() сообщает окну о смене языка
  easymed: { state: { user: null } },
};
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };

// Ответ сервера на app_version меняется по ходу теста; прочие RPC — пустой список,
// как в settings-fx-admin.test.mjs.
let versionReply = { data: { version: '9.8.7' } };
const calls = [];
globalThis.fetch = async (url) => {
  const name = String(url).split('/api/rpc/')[1] || String(url);
  calls.push(name);
  if (name !== 'app_version') return { ok: true, json: async () => ({ data: [] }), headers: { getSetCookie: () => [] } };
  const r = typeof versionReply === 'function' ? versionReply() : versionReply;
  if (r.status) return { ok: false, status: r.status, json: async () => ({ error: { code: 'x', message: 'x' } }), headers: { getSetCookie: () => [] } };
  return { ok: true, json: async () => r, headers: { getSetCookie: () => [] } };
};

const { setLang } = await import('../i18n.js');
const { STRINGS } = await import('../i18n-strings.js?v=fin2');
const { getAppVersion, versionLine, paintVersion } = await import('../app-version.js?v=fin2');
const { renderSettingsHub } = await import('../views/settings-hub.js?v=fin2');

const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const tick = () => new Promise((r) => setTimeout(r, 5));
const askedVersion = () => calls.filter((c) => c === 'app_version').length;

test('сервер не ответил версией: строки нет, ничего не падает, следующий раз спросит снова', async () => {
  const answers = [{ data: [] }, { data: null }, { data: { version: '' } }, { data: { version: 13 } }, { status: 501 }, () => { throw new Error('offline'); }];
  for (const a of answers) {
    versionReply = a;
    const before = askedVersion();
    assert.equal(await getAppVersion(), null);
    assert.equal(askedVersion(), before + 1, 'отказ не запоминается');
    const el = versionLine('div', { id: 'app-version' });
    await tick();
    assert.equal(el.textContent, '');
    assert.equal(el.hidden, true, 'пустая строка спрятана');
  }
  assert.equal(await paintVersion(null), '', 'нет элемента — тоже без ошибки');
});

test('строка «Версия X» рисуется из ответа сервера, спрашивает один раз', async () => {
  versionReply = { data: { version: '9.8.7' } };
  const el = versionLine('div', { id: 'app-version', class: 'app-version' });
  assert.equal(el.attrs.id, 'app-version');
  await tick();
  assert.equal(el.textContent, 'Версия 9.8.7');
  assert.equal(el.hidden, false);
  const n = askedVersion();
  assert.equal(await getAppVersion(), '9.8.7');
  versionLine('div');
  await tick();
  assert.equal(askedVersion(), n, 'ответ запомнен: повторной перерисовке сервер не нужен');
});

test('на смену языка строка перерисовывается: Version / Versiya / Версия', async () => {
  const el = versionLine('div');
  await tick();
  try {
    setLang('en');
    assert.equal(await paintVersion(el), 'Version 9.8.7');
    assert.equal(el.textContent, 'Version 9.8.7');
    setLang('uz');
    assert.equal(await paintVersion(el), 'Versiya 9.8.7');
    assert.equal(el.textContent, 'Versiya 9.8.7');
  } finally { setLang('ru'); }
  assert.equal(await paintVersion(el), 'Версия 9.8.7');
});

test('«Настройки»: администратор видит версию наверху, остальные — нет', async () => {
  const hubFor = async (user) => {
    window.easymed.state.user = user;
    const root = mkEl('div');
    await renderSettingsHub(root, {});
    await tick();
    const head = all(root).find((n) => String(n.className || n.attrs.class || '').split(/\s+/).includes('page-head'));
    assert.ok(head, 'шапка страницы на месте');
    return textOf(head);
  };
  for (const user of [{ id: 1, role: 'admin' }, { id: 2, role: 'cashier', extra_roles: ['admin'] }]) {
    assert.match(await hubFor(user), /Версия 9\.8\.7/, user.role + ': версия наверху «Настроек»');
  }
  for (const user of [{ id: 3, role: 'cashier' }, { id: 4, role: 'finance' }]) {
    assert.doesNotMatch(await hubFor(user), /Версия/, user.role + ': не администратор');
  }
});

test('надпись переведена: ru = ключ, en «Version {v}», uz «Versiya {v}», ключ один раз', () => {
  const key = 'Версия {v}';
  assert.deepEqual(STRINGS[key], { en: 'Version {v}', ru: key, uz: 'Versiya {v}' });
  const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');
  assert.equal(source.split(JSON.stringify(key) + ':').length - 1, 1);
  assert.ok(!/['`’‘]/.test(STRINGS[key].uz) && !/[А-Яа-яЁё]/.test(STRINGS[key].uz));
  const helper = fs.readFileSync(path.join(HERE, '..', 'app-version.js'), 'utf8');
  assert.ok(helper.includes("'" + key + "'"), 'ключ стоит в коде буква в букву');
  assert.ok(helper.includes("supabase.rpc('app_version')"), 'число — от сервера');
});

// admin.js в node не импортируется (boot стартует сразу), поэтому проводку оболочки
// держим по исходнику, как sidebar-fold.test.mjs и finance-nav.test.mjs.
test('оболочка: строка версии в меню пользователя у всех и перерисовка на смену языка', () => {
  const admin = fs.readFileSync(path.join(ROOT, 'public/js/admin.js'), 'utf8');
  assert.match(admin, /import \{ versionLine, paintVersion \} from '\.\/admin\/app-version\.js\?v=fin2';/);
  const at = admin.indexOf('function renderAccountControls()');
  const body = admin.slice(at, admin.indexOf('\n}\n', at));
  assert.match(body, /wrap\.appendChild\(versionLine\('div', \{ id: 'app-version'/, 'строка версии в меню');
  const superOnly = body.slice(body.indexOf('if (state.user.is_super_admin) {'), body.indexOf('\n    }\n', body.indexOf('if (state.user.is_super_admin) {')));
  assert.ok(!superOnly.includes('versionLine'), 'версия не спрятана за супер-админом');
  const start = admin.slice(admin.indexOf('function startApp()'), admin.indexOf('\n}\n', admin.indexOf('function startApp()')));
  const onLang = start.slice(start.indexOf('onLangChange(() => {'), start.indexOf('});', start.indexOf('onLangChange(() => {')));
  assert.match(onLang, /paintVersion\(document\.getElementById\('app-version'\)\);/, 'меню на смену языка перерисовывает версию');
  assert.ok(!admin.includes("supabase.rpc('app_version')"), 'спрашивает только модуль версии — один раз за загрузку');
});
