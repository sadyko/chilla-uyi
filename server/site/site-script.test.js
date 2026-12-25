// EASYMED_REVIEW public-site-1/2 — the real public/site/site.js run in a vm over
// the real rendered markup of a page.
//
// The repo has no DOM library, so the page is rebuilt with a small parser and
// a fake DOM below: exactly the calls site.js makes (getElementById,
// querySelector(All) with simple selectors, closest, replaceChild, FormData,
// fetch). Only <main> and the quick-request window are rebuilt: that is all
// the request forms and their buttons live in.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { startSite } from './app.test.js';
import { seedSite } from './content.test.js';
import { invalidateContentCache } from './content.js';
import { t } from './i18n.js';

const SITE_JS = fs.readFileSync(new URL('../../public/site/site.js', import.meta.url), 'utf8');

const VOID = new Set(['input', 'br', 'img', 'meta', 'link', 'hr', 'source', 'wbr', 'area', 'col', 'embed', 'param', 'track']);

function decode(s) {
  return String(s)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

class FakeText {
  constructor(text) { this.nodeType = 3; this.text = text; this.parentNode = null; }
  get textContent() { return this.text; }
}

class FakeEl {
  constructor(tag, doc) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.attrs = {};
    this.childNodes = [];
    this.parentNode = null;
    this.ownerDocument = doc;
    this.style = {};
    this.dataset = {};
    this.listeners = {};
    this.disabled = false;
    this.value = '';
  }
  get className() { return this.attrs.class || ''; }
  set className(v) { this.attrs.class = String(v); }
  get id() { return this.attrs.id || ''; }
  get type() { return (this.attrs.type || '').toLowerCase(); }
  get name() { return this.attrs.name || ''; }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get firstChild() { return this.childNodes[0] || null; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(type, fn) { (this.listeners[type] || (this.listeners[type] = [])).push(fn); }
  removeEventListener() {}
  // Like a browser: a node outside the document cannot take focus.
  focus() { if (this.ownerDocument.documentElement.contains(this)) this.ownerDocument.activeElement = this; }
  detach(node) {
    if (node.parentNode) {
      const sib = node.parentNode.childNodes;
      sib.splice(sib.indexOf(node), 1);
    }
    node.parentNode = null;
  }
  appendChild(node) { this.detach(node); this.childNodes.push(node); node.parentNode = this; return node; }
  insertBefore(node, ref) {
    if (!ref) return this.appendChild(node);
    this.detach(node);
    this.childNodes.splice(this.childNodes.indexOf(ref), 0, node);
    node.parentNode = this;
    return node;
  }
  removeChild(node) { this.detach(node); return node; }
  replaceChild(node, old) {
    const i = this.childNodes.indexOf(old);
    if (i < 0) throw new Error('replaceChild: not a child');
    this.detach(node);
    this.childNodes.splice(this.childNodes.indexOf(old), 1, node);
    node.parentNode = this;
    old.parentNode = null;
    return old;
  }
  contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; }
  get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
  set textContent(v) {
    for (const n of this.childNodes) n.parentNode = null;
    this.childNodes = [];
    if (v !== '') this.appendChild(new FakeText(String(v)));
  }
  descendants() {
    const out = [];
    const walk = (el) => { for (const c of el.children) { out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  matches(sel) { return sel.split(',').some((s) => matchOne(this, s.trim())); }
  closest(sel) { for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (n.matches(sel)) return n; return null; }
  querySelectorAll(sel) { return this.descendants().filter((el) => el.matches(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  reset() {
    for (const el of this.querySelectorAll('input, textarea')) {
      if (el.type === 'hidden') continue;
      el.value = el.getAttribute('value') || '';
    }
  }
}

// Compound selectors only — what site.js asks for: tag, #id, .class, [attr],
// [attr="v"], [attr^="v"]. No combinators.
function matchOne(el, sel) {
  const re = /^([a-zA-Z][\w-]*)?((?:#[\w-]+|\.[\w-]+|\[[^\]]+\])*)$/;
  const m = re.exec(sel);
  if (!m) throw new Error('fake DOM: unsupported selector ' + sel);
  if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
  const parts = m[2].match(/#[\w-]+|\.[\w-]+|\[[^\]]+\]/g) || [];
  for (const p of parts) {
    if (p[0] === '#') { if (el.id !== p.slice(1)) return false; continue; }
    if (p[0] === '.') { if (!el.className.split(/\s+/).includes(p.slice(1))) return false; continue; }
    const a = /^\[([\w-]+)(?:(\^?=)"([^"]*)")?\]$/.exec(p);
    if (!a) throw new Error('fake DOM: unsupported selector ' + p);
    const v = el.getAttribute(a[1]);
    if (v === null) return false;
    if (a[2] === '=' && v !== a[3]) return false;
    if (a[2] === '^=' && !v.startsWith(a[3])) return false;
  }
  return true;
}

function parseInto(parent, html, doc) {
  const tok = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/g;
  let cur = parent;
  let m;
  while ((m = tok.exec(html))) {
    if (m[1]) {
      const tag = m[1].toUpperCase();
      for (let n = cur; n && n !== parent; n = n.parentNode) {
        if (n.tagName === tag) { cur = n.parentNode; break; }
      }
    } else if (m[2]) {
      const el = new FakeEl(m[2], doc);
      const attrRe = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
      let a;
      while ((a = attrRe.exec(m[3] || ''))) el.setAttribute(a[1], decode(a[2] ?? a[3] ?? a[4] ?? ''));
      cur.appendChild(el);
      if (!VOID.has(m[2].toLowerCase()) && !m[4]) cur = el;
    } else if (m[5] && m[5].trim()) {
      cur.appendChild(new FakeText(decode(m[5])));
    }
  }
}

function slice(html, from, to) {
  const a = html.indexOf(from);
  assert.ok(a >= 0, `на странице есть ${from}`);
  const b = html.indexOf(to, a);
  assert.ok(b > a, `на странице есть ${to} после ${from}`);
  return html.slice(a, b);
}

// Rebuild <main> + the quick-request window of a rendered page, run site.js
// over it and hand back what a test needs to click, type and submit.
function bootPage(html, replies) {
  const doc = {
    activeElement: null,
    referrer: '',
    listeners: {},
    addEventListener(type, fn) { (this.listeners[type] || (this.listeners[type] = [])).push(fn); },
    removeEventListener() {},
  };
  const root = new FakeEl('html', doc);
  root.setAttribute('lang', /<html lang="(\w+)"/.exec(html)[1]);
  const body = new FakeEl('body', doc);
  body.dataset.pageType = /<body data-page-type="([\w-]+)"/.exec(html)[1];
  root.appendChild(body);
  parseInto(body, slice(html, '<main id="main">', '</main>'), doc);
  parseInto(body, slice(html, '<div class="qr" id="qr" hidden>', '<nav class="mobile-bar"'), doc);
  Object.assign(doc, {
    documentElement: root,
    body,
    getElementById: (id) => root.querySelector('#' + id),
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    createElement: (tag) => new FakeEl(tag, doc),
  });

  const posts = [];
  const queue = [...(replies || [])];
  const fetch = (url, opts) => {
    if (url === '/api/beacon') return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    posts.push({ url, opts, body: JSON.parse(opts.body) });
    const r = queue.length ? queue.shift() : { status: 200, json: { data: { id: posts.length } } };
    return Promise.resolve({ ok: r.status < 400, status: r.status, json: () => Promise.resolve(r.json) });
  };
  class FormData {
    constructor(form) {
      this.entries = form.querySelectorAll('input, select, textarea')
        .filter((el) => el.name && !el.disabled && el.type !== 'submit' && el.type !== 'button')
        .map((el) => [el.name, el.value]);
    }
    forEach(cb) { for (const [k, v] of this.entries) cb(v, k); }
  }

  const ctx = {
    document: doc, navigator: {}, location: { pathname: '/', search: '' },
    fetch, FormData, Blob: class {}, console,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(SITE_JS, ctx, { filename: 'public/site/site.js' });

  const flush = () => new Promise((r) => setImmediate(r));
  const fire = (target, type, list) => {
    const e = {
      type, target, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
    };
    for (const fn of list[type] || []) fn(e);
    return e;
  };
  return {
    doc, posts,
    click: (el) => fire(el, 'click', doc.listeners),
    submit: async (form) => { const e = fire(form, 'submit', form.listeners); await flush(); await flush(); return e; },
  };
}

function seedTwoServices(db) {
  seedSite(db);
  const id = db.prepare("INSERT INTO services (name, price, department_id) VALUES ('УЗИ', 120000, 1)").run().lastInsertRowid;
  db.prepare(`INSERT INTO website_services (service_id, published, slug, content)
              VALUES (?, 1, 'uzi', '{"ru":{"name":"УЗИ"},"uz":{"name":"UZI"}}')`).run(id);
}

test('окно заявки: после успешной заявки окно для другой услуги снова с формой и отправляет её', async () => {
  const { server, base } = await startSite(seedTwoServices);
  invalidateContentCache();
  try {
    const html = await (await fetch(base + '/uz/services')).text();
    const page = bootPage(html);
    const { doc, posts } = page;
    const qr = doc.getElementById('qr');
    const [ekg, uzi] = ['ekg', 'uzi'].map((s) => doc.querySelector(`[data-qr-open][data-service="${s}"]`));
    assert.ok(qr && ekg && uzi, 'окно и обе кнопки «Ariza qoldirish» на странице');

    // Первая заявка — ЭКГ.
    assert.equal(page.click(ekg).defaultPrevented, true, 'клик перехвачен, открылось окно');
    assert.equal(qr.hasAttribute('hidden'), false);
    doc.getElementById('qr-name').value = 'Test Bemor';
    doc.getElementById('qr-phone').value = '+998 90 000 00 40';
    await page.submit(qr.querySelector('form'));
    assert.equal(posts.length, 1);
    assert.equal(posts[0].body.service, 'ekg');
    assert.ok(qr.querySelector('.js-request-form__success'), 'показано «Arizangiz qabul qilindi!»');

    page.click(qr.querySelector('.qr__close'));
    assert.equal(qr.hasAttribute('hidden'), true, 'окно закрыто');

    // Вторая заявка с той же страницы — УЗИ.
    page.click(uzi);
    assert.equal(doc.getElementById('qr-subject').textContent, 'UZI');
    const form = qr.querySelector('form');
    assert.ok(form, 'в окне снова форма, а не записка об успехе прошлой заявки');
    assert.equal(qr.querySelector('.js-request-form__success'), null, 'записки «принято» в окне нет');
    assert.equal(doc.getElementById('qr-service').value, 'uzi', 'в форму подставлена новая услуга');
    assert.equal(doc.getElementById('qr-name').value, '', 'поля пустые — это новая заявка');
    assert.equal(form.querySelector('[type="submit"]').disabled, false, 'кнопку отправки снова можно нажать');
    assert.equal(doc.activeElement, doc.getElementById('qr-name'), 'фокус на поле имени');

    doc.getElementById('qr-name').value = 'Test Bemor';
    doc.getElementById('qr-phone').value = '+998 90 000 00 40';
    await page.submit(form);
    assert.equal(posts.length, 2, 'вторая заявка ушла на сервер');
    assert.equal(posts[1].body.service, 'uzi');
    assert.ok(qr.querySelector('.js-request-form__success'), 'и снова показано «принято»');
  } finally { server.close(); }
});

test('контакты с JS: обе формы уходят через fetch, ошибка показывается в форме на языке страницы', async () => {
  const { server, base } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const html = await (await fetch(base + '/uz/contact')).text();
    const bad = { status: 400, json: { error: { code: 'bad_request', message: 'Phone is invalid.' } } };
    const page = bootPage(html, [bad, bad]);
    const { doc, posts } = page;
    const forms = doc.querySelectorAll('form.contact-form');
    assert.deepEqual(forms.map((f) => f.querySelector('[name="type"]').value), ['contact', 'callback'],
      'на странице форма обращения и форма обратного звонка');
    for (const form of forms) {
      const type = form.querySelector('[name="type"]').value;
      form.querySelector('[name="name"]').value = 'Test Bemor';
      form.querySelector('[name="phone"]').value = '90 12 34';
      const e = await page.submit(form);
      assert.equal(e.defaultPrevented, true, `${type}: отправка перехвачена — браузер не уходит на голый JSON`);
      assert.equal(posts.at(-1).body.type, type);
      assert.equal(posts.at(-1).opts.headers.Accept, 'application/json');
      const note = form.querySelector('.js-request-form__error');
      assert.ok(note, `${type}: ошибка показана внутри формы`);
      assert.equal(note.textContent, t('uz', 'form.error'), `${type}: текст ошибки по-узбекски, не «Phone is invalid.»`);
      assert.equal(form.querySelector('[type="submit"]').disabled, false, `${type}: можно исправить и отправить снова`);
    }
    assert.equal(posts.length, 2);
  } finally { server.close(); }
});

// EASYMED_REVIEW public-site-6 — заявку, которую отклонила проверка сервера
// (телефон короче 7 цифр, имя из одних пробелов), каждая JS-форма сайта
// показывала общим «Произошла ошибка… попробуйте ещё раз чуть позже»: site.js
// всегда брал data-error-text. Человек приходил позже с тем же номером и снова
// получал отказ, не узнав, что дело в телефоне. Ответ здесь — настоящий ответ
// сервера, а формы — все JS-формы двух страниц: окно заявки, форма записи и обе
// формы контактов.
async function serverReply(base, lang, over) {
  const res = await fetch(base + '/api/requests', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ type: 'callback', full_name: 'Test Bemor', phone: '+998 90 000 00 40',
      lang, website: '', ts: Date.now() - 10_000, ...over }),
  });
  return { status: res.status, json: await res.json() };
}

test('ошибка проверки заявки: каждая форма называет причину словами своего языка, а не «попробуйте позже»', async () => {
  const { server, base } = await startSite(seedSite);
  invalidateContentCache();
  try {
    for (const [lang, path, count] of [['ru', '/ru/appointment', 2], ['uz', '/uz/contact', 3]]) {
      const badPhone = await serverReply(base, lang, { phone: '90 12 34' });
      const blankName = await serverReply(base, lang, { full_name: '   ' });
      assert.equal(badPhone.status, 400, 'сервер отклонил короткий телефон');
      assert.equal(blankName.status, 400, 'сервер отклонил имя из пробелов');

      const html = await (await fetch(base + path)).text();
      const replies = [];
      for (let i = 0; i < count; i++) replies.push(badPhone, blankName);
      const page = bootPage(html, replies);
      const forms = page.doc.querySelectorAll('.js-request-form');
      assert.equal(forms.length, count, `${path}: все JS-формы страницы`);
      const phoneText = t(lang, 'form.phone_invalid');
      const nameText = `${t(lang, 'form.name')}: ${t(lang, 'form.required')}`;
      for (const form of forms) {
        const which = `${path} ${form.className}`;
        await page.submit(form);
        const note = form.querySelector('.js-request-form__error');
        assert.ok(note, `${which}: ошибка показана в форме`);
        assert.equal(note.textContent, phoneText, `${which}: короткий телефон назван словами «${phoneText}»`);
        assert.equal(form.querySelector('[type="submit"]').disabled, false, `${which}: можно исправить и отправить снова`);
        await page.submit(form);
        assert.equal(form.querySelector('.js-request-form__error').textContent, nameText,
          `${which}: имя из пробелов — «${nameText}»`);
      }
    }
  } finally { server.close(); }
});
