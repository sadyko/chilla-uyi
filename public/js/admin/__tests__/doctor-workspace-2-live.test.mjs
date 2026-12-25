// EASYMED_REVIEW doctor-workspace-6, 7, 8, 10 — «Мои услуги» и рабочее место врача.
//
// 6. «Дашборд»: запрос направлений врача брал у recommended_services вложенные
//    services(tax_rate, type_id, category_id, …), а реестр /api/db разрешал там только
//    id, name, price, duration_minutes. Ответ 400 лишь писался в консоль: вознаграждение
//    за направления, их разбивка и «Recent referrals» всегда были нулём и пустотой.
// 7. «Стационар»: loadInpatients выбирал и фильтровал attending_doctor_id (такой колонки
//    нет, у поступления — doctor_id), связь beds!admissions_bed_id_fkey и
//    patients(last_name, first_name, phone). Запрос всегда падал 400, вкладка была пуста.
// 8. Карта приёмов («Вставить результаты» и выбор прошлых исследований): loadPatientEmr
//    брал services(code), которого нет в связи, visits!inner(...), которого компилятор не
//    знает, и фильтр visits.patient_id. Запрос всегда падал, прошлых анализов не было.
// 10. Изменить подписанный другим врачом документ может «автор или администратор», но
//    проверка требовала у администратора company_id, которого в этой программе у
//    вошедшего нет никогда: администратору отвечали отказом.
//
// Настоящие виды в минимальном DOM против настоящего сервера на базе в памяти.
// Вошедший — ровно тот объект, что строит оболочка: actorFromUser от ответа входа
// (publicUser). Имена — выдуманные.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { createApp } from '../../../../server/app.js';
import { publicUser } from '../../../../server/services/auth.js';


// ---------------------------------------------------------------------------
// Минимальный DOM: дерево, селекторы (составные, потомки, «>», списки), innerHTML
// с разбором тегов, всплытие событий, iframe со своим документом.
// ---------------------------------------------------------------------------
const VOID_TAGS = new Set(['img', 'br', 'input', 'hr', 'meta', 'link', 'source', 'wbr', 'col', 'area']);
const toasts = [];

function parseCompound(src) {
    const c = { tag: null, id: null, classes: [], attrs: [], pseudos: [] };
    let i = 0;
    const ident = () => { const m = /^[\w-]+/.exec(src.slice(i)); if (!m) return ''; i += m[0].length; return m[0]; };
    if (src[i] === '*') i++;
    else if (/[a-zA-Z]/.test(src[i] || '')) c.tag = ident().toUpperCase();
    while (i < src.length) {
        const ch = src[i];
        if (ch === '#') { i++; c.id = ident(); }
        else if (ch === '.') { i++; c.classes.push(ident()); }
        else if (ch === '[') {
            const end = src.indexOf(']', i);
            const body = src.slice(i + 1, end); i = end + 1;
            const m = /^\s*([\w-]+)\s*(?:([~^$*|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?\s*$/.exec(body);
            c.attrs.push({ name: m[1], op: m[2] || null, value: m[3] ?? m[4] ?? m[5] ?? null });
        } else if (ch === ':') {
            i++; const name = ident(); let arg = null;
            if (src[i] === '(') { let d = 0, j = i; for (; j < src.length; j++) { if (src[j] === '(') d++; else if (src[j] === ')') { d--; if (d === 0) break; } } arg = src.slice(i + 1, j); i = j + 1; }
            c.pseudos.push({ name, arg });
        } else throw new Error('селектор не разобран: ' + src);
    }
    return c;
}
function splitTop(sel, sepRe) {
    const out = []; let cur = '', depth = 0, q = null;
    for (const ch of sel) {
        if (q) { cur += ch; if (ch === q) q = null; continue; }
        if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
        if (ch === '[' || ch === '(') depth++;
        if (ch === ']' || ch === ')') depth--;
        if (depth === 0 && sepRe.test(ch)) { out.push(cur); cur = ''; continue; }
        cur += ch;
    }
    out.push(cur);
    return out;
}
function parseComplex(sel) {
    const parts = []; let comb = ' ';
    for (const tok of splitTop(sel.trim().replace(/\s*>\s*/g, ' > '), /\s/).filter(Boolean)) {
        if (tok === '>') { comb = '>'; continue; }
        parts.push({ comb, c: parseCompound(tok) }); comb = ' ';
    }
    return parts;
}
const selCache = new Map();
function parseList(sel) {
    if (!selCache.has(sel)) selCache.set(sel, splitTop(sel, /,/).map(parseComplex));
    return selCache.get(sel);
}
function matchCompound(el, c) {
    if (!el || el.nodeType !== 1) return false;
    if (c.tag && el.tagName !== c.tag) return false;
    if (c.id && el.getAttribute('id') !== c.id) return false;
    const cls = el._cls();
    for (const k of c.classes) if (!cls.includes(k)) return false;
    for (const a of c.attrs) {
        if (!el.hasAttribute(a.name)) return false;
        const v = el.getAttribute(a.name);
        if (a.op === '=' && v !== a.value) return false;
        if (a.op === '^=' && !v.startsWith(a.value)) return false;
        if (a.op === '$=' && !v.endsWith(a.value)) return false;
        if (a.op === '*=' && !v.includes(a.value)) return false;
        if (a.op === '~=' && !v.split(/\s+/).includes(a.value)) return false;
    }
    for (const p of c.pseudos) {
        if (p.name === 'not') { if (el.matches(p.arg)) return false; }
        else if (p.name === 'checked') { if (!el.checked) return false; }
        else if (p.name === 'first-child') { if (el.parentNode && el.parentNode.children.filter((n) => n.nodeType === 1)[0] !== el) return false; }
        else return false;
    }
    return true;
}
function matchComplex(el, parts, k = parts.length - 1) {
    if (!matchCompound(el, parts[k].c)) return false;
    if (k === 0) return true;
    if (parts[k].comb === '>') return matchComplex(el.parentNode, parts, k - 1);
    for (let p = el.parentNode; p; p = p.parentNode) if (matchComplex(p, parts, k - 1)) return true;
    return false;
}
const escText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unesc = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&nbsp;/g, '\u00a0').replace(/&amp;/g, '&');

function makeStyle() {
    const s = {};
    Object.defineProperties(s, {
        setProperty: { value(k, v) { s[k] = v; } },
        removeProperty: { value(k) { delete s[k]; } },
        getPropertyValue: { value(k) { return s[k] || ''; } },
    });
    return s;
}

class FakeNode {
    constructor(tag, doc) {
        this.tagName = String(tag).toUpperCase(); this.nodeName = this.tagName; this.nodeType = 1;
        this.style = makeStyle(); this.children = []; this.attrs = {}; this.dataset = {};
        this._l = {}; this.parentNode = null; this.ownerDocument = doc || null; this.className = '';
        this.scrollTop = 0; this.scrollLeft = 0;
    }
    get childNodes() { return this.children; }
    get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }
    get firstChild() { return this.children[0] || null; }
    get lastChild() { return this.children[this.children.length - 1] || null; }
    get firstElementChild() { return this.children.find((c) => c.nodeType === 1) || null; }
    get nextSibling() { const p = this.parentNode; return p ? p.children[p.children.indexOf(this) + 1] || null : null; }
    get previousSibling() { const p = this.parentNode; return p ? p.children[p.children.indexOf(this) - 1] || null : null; }
    get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return !!n.ownerDocument && n === n.ownerDocument.documentElement; }
    get offsetHeight() { return 0; } get offsetWidth() { return 0; }
    get scrollHeight() { return 0; } get clientHeight() { return 0; } get clientWidth() { return 0; }
    get id() { return this.getAttribute('id') || ''; } set id(v) { this.setAttribute('id', v); }
    get disabled() { return this.hasAttribute('disabled'); }
    set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
    get value() { return this._value !== undefined ? this._value : (this.attrs.value ?? ''); }
    set value(v) { this._value = String(v); }
    get checked() { return this._checked !== undefined ? this._checked : this.hasAttribute('checked'); }
    set checked(v) { this._checked = !!v; }
    _cls() { return String(this.className || '').split(/\s+/).filter(Boolean); }
    get classList() {
        const s = this;
        return {
            contains: (c) => s._cls().includes(c),
            add: (...cs) => { s.className = [...new Set([...s._cls(), ...cs])].join(' '); },
            remove: (...cs) => { s.className = s._cls().filter((x) => !cs.includes(x)).join(' '); },
            toggle: (c, on) => { const want = on === undefined ? !s._cls().includes(c) : !!on; if (want) s.classList.add(c); else s.classList.remove(c); return want; },
        };
    }
    setAttribute(k, v) { if (k === 'class') this.className = String(v); else this.attrs[k] = String(v); }
    getAttribute(k) { if (k === 'class') return this.className || null; return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return k === 'class' ? !!this.className : Object.prototype.hasOwnProperty.call(this.attrs, k); }
    removeAttribute(k) { if (k === 'class') this.className = ''; else delete this.attrs[k]; }
    _adopt(c) {
        if (typeof c === 'string') c = new FakeText(c);
        if (c.tagName === '#FRAGMENT') return [...c.children].map((x) => this._adopt(x));
        if (c.parentNode) c.parentNode.removeChild(c);
        c.parentNode = this;
        return c;
    }
    appendChild(c) { const a = this._adopt(c); for (const x of [].concat(a)) this.children.push(x); return c; }
    append(...cs) { for (const c of cs) if (c != null) this.appendChild(c); }
    prepend(...cs) { for (const c of cs.reverse()) if (c != null) this.insertBefore(typeof c === 'string' ? new FakeText(c) : c, this.firstChild); }
    insertBefore(c, ref) {
        const a = [].concat(this._adopt(c));
        const i = ref ? this.children.indexOf(ref) : -1;
        if (i < 0) this.children.push(...a); else this.children.splice(i, 0, ...a);
        return c;
    }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
    replaceChildren(...cs) { for (const c of [...this.children]) this.removeChild(c); this.append(...cs); }
    replaceWith(n) { const p = this.parentNode; if (p) { p.insertBefore(n, this); p.removeChild(this); } }
    before(n) { if (this.parentNode) this.parentNode.insertBefore(n, this); }
    after(n) { if (this.parentNode) this.parentNode.insertBefore(n, this.nextSibling); }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
    cloneNode(deep) {
        const n = new FakeNode(this.tagName, this.ownerDocument);
        n.attrs = { ...this.attrs }; n.className = this.className; Object.assign(n.style, this.style);
        if (deep) for (const c of this.children) n.appendChild(c.cloneNode(true));
        return n;
    }
    insertAdjacentElement(pos, el) {
        if (pos === 'beforeend') this.appendChild(el); else if (pos === 'afterbegin') this.insertBefore(el, this.firstChild);
        else if (pos === 'beforebegin') this.before(el); else this.after(el);
        return el;
    }
    _walk(out = []) { for (const c of this.children) if (c.nodeType === 1) { out.push(c); c._walk(out); } return out; }
    matches(sel) { return parseList(sel).some((p) => matchComplex(this, p)); }
    querySelectorAll(sel) { const list = parseList(sel); return this._walk().filter((e) => list.some((p) => matchComplex(e, p))); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    closest(sel) { for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (n.matches(sel)) return n; return null; }
    getElementsByTagName(t) { return this.querySelectorAll(t); }
    getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    getClientRects() { return []; }
    addEventListener(t, fn, opts) { if (typeof fn !== 'function') return; (this._l[t] || (this._l[t] = [])).push({ fn, capture: opts === true || !!(opts && opts.capture) }); }
    removeEventListener(t, fn) { if (this._l[t]) this._l[t] = this._l[t].filter((x) => x.fn !== fn); }
    dispatchEvent(ev) {
        const path = []; for (let n = this; n; n = n.parentNode) path.push(n);
        let stopped = false;
        const e = Object.assign(ev, { target: this, preventDefault() { e.defaultPrevented = true; }, stopPropagation() { stopped = true; }, stopImmediatePropagation() { stopped = true; } });
        for (const n of path.slice().reverse()) { if (stopped) break; for (const l of (n._l[e.type] || []).filter((x) => x.capture)) { e.currentTarget = n; l.fn.call(n, e); } }
        for (const n of path) { if (stopped) break; for (const l of (n._l[e.type] || []).filter((x) => !x.capture)) { e.currentTarget = n; l.fn.call(n, e); } if (!ev.bubbles) break; }
        return true;
    }
    fire(type, extra = {}) { return this.dispatchEvent({ type, bubbles: true, ...extra }); }
    click() { if (!this.disabled) this.fire('click'); }
    focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
    blur() {} select() {} scrollIntoView() {} setSelectionRange() {} scrollTo() {}
    get textContent() { return this.children.map((c) => c.textContent).join(''); }
    set textContent(v) {
        for (const c of [...this.children]) this.removeChild(c);
        if (v !== '' && v != null) this.appendChild(new FakeText(String(v)));
        if (this.attrs.id === 'toast') toasts.push(String(v));
    }
    get innerText() { return this.textContent; }
    set innerText(v) { this.textContent = v; }
    get innerHTML() { return this.children.map((c) => c.outerHTML).join(''); }
    set innerHTML(v) {
        for (const c of [...this.children]) this.removeChild(c);
        parseHtmlInto(this.tagName === 'TEMPLATE' ? this.content : this, String(v ?? ''), this.ownerDocument);
    }
    get outerHTML() {
        const tag = this.tagName.toLowerCase();
        const attrs = Object.entries(this.attrs).map(([k, v]) => ` ${k}="${String(v).replace(/"/g, '&quot;')}"`).join('') + (this.className ? ` class="${this.className}"` : '');
        return VOID_TAGS.has(tag) ? `<${tag}${attrs}>` : `<${tag}${attrs}>${this.innerHTML}</${tag}>`;
    }
}
class FakeText extends FakeNode {
    constructor(t) { super('#text'); this.nodeType = 3; this.data = String(t); }
    get textContent() { return this.data; } set textContent(v) { this.data = String(v); }
    get outerHTML() { return escText(this.data); }
    get nodeValue() { return this.data; }
}
function parseHtmlInto(root, html, doc) {
    const re = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s=>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>|([^<]+)|(<)/g;
    const stack = [root]; let m;
    while ((m = re.exec(html))) {
        const top = stack[stack.length - 1];
        if (m[1]) { const t = m[1].toUpperCase(); for (let i = stack.length - 1; i > 0; i--) if (stack[i].tagName === t) { stack.length = i; break; } }
        else if (m[2]) {
            const el = new FakeNode(m[2], doc);
            for (const a of (m[3] || '').matchAll(/([^\s=>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) el.setAttribute(a[1], unesc(a[2] ?? a[3] ?? a[4] ?? ''));
            top.appendChild(el);
            if (!VOID_TAGS.has(m[2].toLowerCase()) && !/\/>$/.test(m[0])) stack.push(el);
        } else if (m[4] || m[5]) top.appendChild(new FakeText(unesc(m[4] || m[5])));
    }
}

class FakeDocument {
    constructor() { this.nodeType = 9; this._l = {}; this._reset(); this.cookie = ''; }
    _reset() {
        this.documentElement = new FakeNode('html', this);
        this.head = new FakeNode('head', this); this.body = new FakeNode('body', this);
        this.documentElement.append(this.head, this.body);
        this.activeElement = this.body; this._l = {}; this.written = '';
    }
    createElement(t) {
        const el = new FakeNode(t, this);
        if (el.tagName === 'TEMPLATE') el.content = new FakeNode('#fragment', this);
        if (el.tagName === 'IFRAME') {
            let d = null;
            Object.defineProperty(el, 'contentDocument', { get: () => (d || (d = new FakeDocument())) });
            Object.defineProperty(el, 'contentWindow', { get: () => ({ document: el.contentDocument, getComputedStyle, focus() {}, print() {}, scrollTo() {} }) });
        }
        return el;
    }
    createElementNS(_n, t) { return this.createElement(t); }
    createTextNode(t) { return new FakeText(t); }
    createDocumentFragment() { return new FakeNode('#fragment', this); }
    createRange() { return { selectNodeContents() {}, collapse() {}, setStart() {}, setEnd() {}, getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0 }) }; }
    getSelection() { return { removeAllRanges() {}, addRange() {}, rangeCount: 0, anchorNode: null, toString: () => '' }; }
    execCommand() { return false; }
    open() { this._reset(); }
    write(html) { this.written += html; }
    close() {}
    get defaultView() { return { getComputedStyle }; }
    getElementById(id) { return this.documentElement._walk().find((e) => e.attrs.id === id) || null; }
    querySelector(s) { return this.documentElement.querySelector(s); }
    querySelectorAll(s) { return this.documentElement.querySelectorAll(s); }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener(t, fn) { if (this._l[t]) this._l[t] = this._l[t].filter((x) => x !== fn); }
}

const document = new FakeDocument();
globalThis.document = document;
globalThis.Node = FakeNode; globalThis.Element = FakeNode; globalThis.HTMLElement = FakeNode;
globalThis.getComputedStyle = () => ({ marginTop: '0', marginBottom: '0', getPropertyValue: () => '' });
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.confirm = () => true;
globalThis.prompt = () => null;
globalThis.alert = () => {};
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = {
    location: { hostname: 'localhost', hash: '', origin: 'http://localhost', href: 'http://localhost/admin.html', search: '' },
    localStorage: globalThis.localStorage, innerWidth: 1440, innerHeight: 900, scrollY: 0,
    easymed: { state: { user: null } }, CLINIC: { id: 1, name: 'Тестовая клиника' },
    getComputedStyle, requestAnimationFrame, open: () => null, scrollTo() {},
    dispatchEvent() {}, addEventListener() {}, removeEventListener() {},
};


// ---------------------------------------------------------------------------
// Настоящий сервер на базе в памяти; сессии — прямо в таблице.
// ---------------------------------------------------------------------------
const db = openDb(':memory:');
migrate(db);
const USERS = {};
function addUser(key, role, fullName) {
    const id = db.prepare("INSERT INTO users (username, password_hash, full_name, role) VALUES (?, 'x', ?, ?)").run(key, fullName, role).lastInsertRowid;
    db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, '2099-01-01T00:00:00Z')").run('sid-' + key, id);
    // Что отдаёт сервер при входе (/api/auth/login → publicUser): без company_id.
    USERS[key] = publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
    return id;
}
const DOC = addUser('doc', 'doctor', 'Врач Выдуманов');
const DOC2 = addUser('doc2', 'doctor', 'Врач Второв');
const BOSS = addUser('boss', 'admin', 'Админ Главный');

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
let as = 'doc';
let inflight = 0;
globalThis.fetch = async (url, opts = {}) => {
    inflight++;
    try { return await realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: 'emsid=sid-' + as } }); }
    finally { inflight--; }
};
after(() => {
    for (const c of [...document.body.children]) c.remove();   // часы «Мои приёмы» гаснут, когда их узел вне документа
    server.close(); server.closeAllConnections();
});

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const { actorFromUser } = await import('../auth.js');
const { renderServiceWorkspace } = await import('../views/service-workspace.js?v=fin2');
const { renderConsultation } = await import('../views/consultation.js?v=fin2');

// Оболочка (admin.js) кладёт в state.user actorFromUser(строка входа).
const actAs = (key) => { as = key; window.easymed.state.user = actorFromUser(USERS[key]); };

// ---------------------------------------------------------------------------
// Помощники
// ---------------------------------------------------------------------------
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function settle() {
    let quiet = 0;
    for (let i = 0; i < 400 && quiet < 6; i++) { await wait(10); quiet = inflight === 0 ? quiet + 1 : 0; }
}
async function until(fn, what, ms = 5000) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail('не дождались: ' + what + ' | тосты: ' + toasts.slice(-3).join(' / ')); await wait(10); }
}
const flat = (s) => String(s).replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const byText = (root, tag, text) => root._walk().find((e) => e.tagName === tag && flat(e.textContent).includes(text));
const button = (root, label) => root._walk().find((e) => e.tagName === 'BUTTON' && flat(e.textContent) === label);
const lastModal = () => document.body.children.filter((n) => n.nodeType === 1 && n._cls().includes('modal')).at(-1);
const DRAFT_TAG = '__service_workspace_v1';
const notesOf = (vs) => JSON.parse(db.prepare('SELECT notes FROM visit_services WHERE id = ?').get(vs).notes || 'null');
async function api(body) {
    const res = await fetch('/api/db', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json().catch(() => ({})) };
}
function mount() {
    const root = document.createElement('div');
    root.className = 'view-tab-root';
    document.body.appendChild(root);
    return root;
}

const today = new Date().toISOString().slice(0, 19) + 'Z';
const CONSULT = db.prepare("INSERT INTO services (name, price, requires_doctor, active) VALUES ('Консультация терапевта', 100000, 1, 1)").run().lastInsertRowid;
const LAB_TYPE = db.prepare("INSERT INTO service_types (name) VALUES ('Лабораторные')").run().lastInsertRowid;
const BLOOD = db.prepare("INSERT INTO service_categories (name) VALUES ('Анализы крови')").run().lastInsertRowid;
const LAB_DEPT = db.prepare("INSERT INTO departments (name, kind) VALUES ('Лаборатория', 'laboratory')").run().lastInsertRowid;
const lab = (name, code, price) => db.prepare(`INSERT INTO services (name, code, price, tax_rate, type_id, category_id, department_id, active)
    VALUES (?, ?, ?, 12, ?, ?, ?, 1)`).run(name, code, price, LAB_TYPE, BLOOD, LAB_DEPT).lastInsertRowid;
const OAK = lab('ОАК', 'LAB1', 120000);
const GLUCOSE = lab('Глюкоза крови', 'LAB2', 30000);

let mrnNo = 100;
const patient = (fullName) => db.prepare('INSERT INTO patients (mrn, full_name) VALUES (?, ?)').run('MRN-' + (++mrnNo), fullName).lastInsertRowid;
function visitWith(pid, service, { status = 'in_progress', doctor = DOC, date = today, notes = null } = {}) {
    const vid = db.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, status) VALUES (?, ?, ?, 'arrived')").run(pid, doctor, date).lastInsertRowid;
    const vs = db.prepare('INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, notes) VALUES (?, ?, ?, 1, 100000, 100000, ?, ?)')
        .run(vid, service, doctor, status, notes ? JSON.stringify(notes) : null).lastInsertRowid;
    return { pid, vid, vs };
}
// Полезная нагрузка вкладки — та, что собирает «Мои приёмы» (consultation.js openWorkspace).
function openTab(fullName, v) {
    const [lastName, ...rest] = fullName.split(' ');
    const root = mount();
    renderServiceWorkspace(root, { onNavigate() {}, payload: {
        serviceId: v.vs, visitId: v.vid, label: fullName, id: v.pid, mrn: 'MRN', lastName, firstName: rest.join(' '), fullName,
        __service: { id: v.vs, name: 'Консультация терапевта', doctorId: DOC, doctorName: 'Врач Выдуманов', visitId: v.vid, status: 'in_progress' },
    } });
    return root;
}
// Кнопка внутри документа-бланка (iframe) вкладки.
const blankButton = (root, label) => {
    const fr = root.querySelector('[data-blank-wrap] iframe');
    return fr && byText(fr.contentDocument.body, 'BUTTON', label);
};

// ---------------------------------------------------------------------------
// 7 — «Стационар»
// ---------------------------------------------------------------------------
test('«Стационар»: врач видит своего активного стационарного пациента с палатой и койкой, администратор — всех', async () => {
    const ward = db.prepare("INSERT INTO wards (name) VALUES ('Палата 3')").run().lastInsertRowid;
    const bed1 = db.prepare("INSERT INTO beds (code, ward_id) VALUES ('3-1', ?)").run(ward).lastInsertRowid;
    const bed2 = db.prepare("INSERT INTO beds (code, ward_id) VALUES ('3-2', ?)").run(ward).lastInsertRowid;
    const admit = (pid, bed, doctor, status = 'active') => db.prepare(
        'INSERT INTO admissions (patient_id, bed_id, ward_id, doctor_id, status) VALUES (?, ?, ?, ?, ?)').run(pid, bed, bed ? ward : null, doctor, status);
    admit(patient('Стационарова Сима'), bed1, DOC);
    admit(patient('Чужова Чара'), bed2, DOC2);
    admit(patient('Выписанова Вера'), null, DOC, 'discharged');

    actAs('doc');
    const root = mount();
    await renderConsultation(root, { onNavigate() {} });
    await settle();
    (await until(() => button(root, 'Стационар'), 'вкладка «Стационар»')).click();
    await settle();
    const text = () => flat(root.textContent);
    assert.doesNotMatch(text(), /Нет активных стационарных пациентов/, 'у врача есть активный стационарный пациент');
    assert.match(text(), /активные госпитализации: 1/);
    assert.match(text(), /Стационарова Сима/);
    assert.match(text(), /Палата 3 · койка 3-1/, 'палата и койка пациента');
    assert.doesNotMatch(text(), /Чужова Чара/, 'пациент другого врача не в его списке');
    assert.doesNotMatch(text(), /Выписанова Вера/, 'выписанный пациент не в списке');

    actAs('boss');   // администратор видит всех активных
    button(root, 'Обновить').click();
    await settle();
    assert.match(text(), /активные госпитализации: 2/);
    assert.match(text(), /Стационарова Сима/);
    assert.match(text(), /Чужова Чара/);
    assert.match(text(), /Палата 3 · койка 3-2/);
    assert.doesNotMatch(text(), /Выписанова Вера/);
    root.remove();
});

// ---------------------------------------------------------------------------
// 6 — «Дашборд»: направления врача
// ---------------------------------------------------------------------------
test('«Дашборд»: направление врача считается, вознаграждение по стандарту и «Recent referrals» не пусты', async () => {
    const pid = patient('Направленова Нина');
    // Час назад: created_at хранится с точностью до секунды, а конец периода — «сейчас» с
    // миллисекундами; направление той же секунды в период не попало бы.
    const hourAgo = new Date(Date.now() - 3600e3).toISOString().slice(0, 19) + 'Z';
    db.prepare(`INSERT INTO recommended_services (patient_id, service_id, service_name, recommended_by, recommended_by_name, status, created_at)
        VALUES (?, ?, 'ОАК', ?, 'Врач Выдуманов', 'pending', ?)`).run(pid, OAK, DOC, hourAgo);
    db.prepare("INSERT INTO recommended_services (patient_id, service_id, service_name, recommended_by, status, created_at) VALUES (?, ?, 'ОАК', ?, 'pending', ?)").run(pid, OAK, DOC2, hourAgo);
    db.prepare("INSERT INTO referral_rewards (name, percent, active, is_default) VALUES ('Стандарт', 10, 1, 1)").run();

    // Ровно тот select, что шлёт consultation.js loadDashboardData, от имени врача.
    actAs('doc');
    const src = fs.readFileSync(new URL('../views/consultation.js', import.meta.url), 'utf8');
    const m = src.match(/async function loadDashboardData\(\)[\s\S]*?\.from\('recommended_services'\)\s*\.select\(`([^`]+)`\)/);
    assert.ok(m, 'запрос направлений дашборда найден');
    const r = await api({ table: 'recommended_services', op: 'select', columns: m[1],
        filters: [{ col: 'recommended_by', op: 'eq', val: DOC }] });
    assert.equal(r.status, 200, 'запрос направлений дашборда не падает: ' + JSON.stringify(r.json));
    assert.equal(r.json.data.length, 1);
    const svc = r.json.data[0].services;
    assert.equal(svc.tax_rate, 12, 'ставка налога услуги приходит');
    assert.equal(svc.type_id, LAB_TYPE);
    assert.equal(svc.category_id, BLOOD);
    assert.equal(svc.service_categories.name, 'Анализы крови');
    assert.equal(svc.service_types.name, 'Лабораторные');

    const root = mount();
    await renderConsultation(root, { onNavigate() {} });
    await settle();
    (await until(() => button(root, 'Дашборд'), 'вкладка «Дашборд»')).click();
    await settle();
    (await until(() => button(root, 'Всё'), 'период «Всё»')).click();   // час назад мог быть вчерашним днём
    await settle();
    await until(() => flat(root.textContent).includes('Recent referrals'), 'карточка «Recent referrals»');
    const text = flat(root.textContent);
    assert.match(text, /1 referral sent/, 'направление врача посчитано');
    assert.match(text, /Referral rewards[^]*?12 000 UZS/, 'вознаграждение по стандарту 10% от 120 000');
    assert.doesNotMatch(text, /No referrals in this period/);
    const card = byText(root, 'DIV', 'Recent referrals');
    assert.match(flat(card.textContent), /ОАК/);
    assert.match(flat(card.textContent), /Анализы крови/, 'группа услуги в строке направления');
    root.remove();
});

// ---------------------------------------------------------------------------
// 8 — карта приёмов: прошлые анализы пациента
// ---------------------------------------------------------------------------
test('«Вставить результаты»: прошлый выполненный анализ пациента в списке, чужие анализы — нет', async () => {
    const pid = patient('Эмрова Эля');
    visitWith(pid, OAK, { status: 'completed', doctor: DOC2, date: '2026-12-20T09:00:00Z' });
    visitWith(pid, GLUCOSE, { status: 'queued', doctor: DOC2, date: '2026-12-21T09:00:00Z' });   // ещё не выполнен
    visitWith(patient('Чужова Чарита'), GLUCOSE, { status: 'completed', doctor: DOC2 });
    const cur = visitWith(pid, CONSULT);

    actAs('doc');
    const root = openTab('Эмрова Эля', cur);
    await settle();
    const btn = await until(() => blankButton(root, 'Вставить результаты'), 'кнопка «Вставить результаты» в документе');
    btn.click();
    await settle();
    const modal = await until(() => { const mm = lastModal(); return mm && mm.querySelector('[data-emr-body]') && mm; }, 'окно «Вставить результаты»');
    const body = flat(modal.querySelector('[data-emr-body]').textContent);
    assert.doesNotMatch(body, /Завершённых записей пока нет/, 'у пациента есть выполненный анализ');
    assert.match(body, /Лаб\. анализы\s*1ОАК/, 'один анализ в группе лаборатории');
    assert.match(body, /ОАК/);
    assert.match(body, /Врач Второв/, 'кто выполнил');
    assert.doesNotMatch(body, /Глюкоза крови/, 'невыполненный анализ и анализ другого пациента не в списке');
    modal.remove(); root.remove();
});

// ---------------------------------------------------------------------------
// 10 — изменение подписанного документа администратором
// ---------------------------------------------------------------------------
const signedByDoc = () => ({ [DRAFT_TAG]: 1, current: { chief_complaint: 'Кашель три дня' },
    history: [{ kind: 'signed', savedAt: '2026-12-24T08:00:00Z', fields: { chief_complaint: 'Кашель три дня' }, by: DOC, byName: 'Врач Выдуманов' }] });
const REFUSAL = 'Документ подписан другим сотрудником (Врач Выдуманов). Изменить может только автор или администратор.';

test('администратор подписывает новую версию документа, подписанного другим врачом', async () => {
    const v = visitWith(patient('Подписанова Пана'), CONSULT, { notes: signedByDoc() });
    actAs('boss');
    assert.equal(window.easymed.state.user.company_id, null, 'у вошедшего в этой программе нет company_id');
    const root = openTab('Подписанова Пана', v);
    await settle();
    toasts.length = 0;
    button(root, 'Завершить приём').click();
    await settle();
    assert.ok(!toasts.includes(REFUSAL), 'администратору не отказали: ' + toasts.join(' / '));
    const signed = notesOf(v.vs).history.filter((e) => e.kind === 'signed');
    assert.equal(signed.length, 2, 'новая версия добавлена, прежняя осталась в истории');
    assert.equal(signed[0].by, DOC);
    assert.equal(signed[1].by, BOSS);
    assert.equal(db.prepare('SELECT status FROM visit_services WHERE id = ?').get(v.vs).status, 'completed');
    root.remove();
});

test('другой врач (не автор и не администратор) изменить чужой подписанный документ не может', async () => {
    const v = visitWith(patient('Подписанова Петра'), CONSULT, { notes: signedByDoc() });
    actAs('doc2');
    const root = openTab('Подписанова Петра', v);
    await settle();
    toasts.length = 0;
    button(root, 'Завершить приём').click();
    await settle();
    assert.ok(toasts.includes(REFUSAL), 'отказ с объяснением: ' + toasts.join(' / '));
    const signed = notesOf(v.vs).history.filter((e) => e.kind === 'signed');
    assert.equal(signed.length, 1, 'новой подписи нет');
    assert.equal(signed[0].by, DOC);
    root.remove();
});
