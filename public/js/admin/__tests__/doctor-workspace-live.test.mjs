// EASYMED_REVIEW doctor-workspace-1…5 — рабочее место врача и выдача товаров.
//
// 1. Открытые вкладки «Приём» делили ОДНО состояние модуля (wsState). Оболочка не
//    перерисовывает вкладку при возврате на неё, поэтому «Сохранить» и «Завершить
//    приём» во вкладке пациента A писали в его visit_services.notes диагнозы, рецепт
//    и подписанную запись пациента B, открытого последним, а архив подписи
//    (visit_documents) получал диагнозы B.
// 2. Главный диагноз уходил в полосу документа через innerHTML: имя диагноза из
//    notes (его пишут врач, медсестра, лаборант, регистратор) исполнялось как HTML.
// 3. Окно «Выдать препарат» читало таблицы clinic_items и item_stock, которых в
//    /api/db нет (таблица — products): список всегда пуст, выдать ничего нельзя.
//    Список выданного (фильтр clinic_item_id) отвечал 400 — фильтра не было в реестре.
// 4. Медсестра выдаёт товар в «Процедурах», но «Убрать» ей отвечало 403.
// 5. Выданный товар несёт doctor_id врача и вставал в «Мои приёмы» отдельной
//    строкой пациента с услугой «—».
//
// Настоящие виды в минимальном DOM против настоящего сервера на базе в памяти.
// Имена — выдуманные.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { createApp } from '../../../../server/app.js';
import { RPC } from '../../../../server/services/rpc/index.js';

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
    USERS[key] = { id, role, full_name: fullName, username: key, extra_roles: [], is_active: 1 };
    return id;
}
const DOC = addUser('doc', 'doctor', 'Врач Выдуманов');
const NURSE = addUser('nurse', 'nurse', 'Медсестра Придумкина');
addUser('inv', 'inventory', 'Кладовщик Тестов');

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
let as = 'doc';
let inflight = 0;
const rpcCalls = [];
globalThis.fetch = async (url, opts = {}) => {
    inflight++;
    const name = String(url).split('/api/rpc/')[1];
    if (name) rpcCalls.push(decodeURIComponent(name));
    try { return await realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: 'emsid=sid-' + as } }); }
    finally { inflight--; }
};
const actAs = (key) => { as = key; window.easymed.state.user = USERS[key]; };
actAs('doc');
after(() => {
    for (const c of [...document.body.children]) c.remove();   // часы «Мои приёмы» гаснут, когда их узел вне документа
    server.close(); server.closeAllConnections();
});

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const { renderServiceWorkspace } = await import('../views/service-workspace.js?v=fin2');
const { renderConsultation } = await import('../views/consultation.js?v=fin2');
const { renderProcedures } = await import('../views/procedures.js?v=fin2');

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
const DRAFT_TAG = '__service_workspace_v1';
const notesOf = (vs) => JSON.parse(db.prepare('SELECT notes FROM visit_services WHERE id = ?').get(vs).notes || 'null');

const today = new Date().toISOString().slice(0, 19) + 'Z';
const SVC = db.prepare("INSERT INTO services (name, price, requires_doctor, active) VALUES ('Консультация терапевта', 100000, 1, 1)").run().lastInsertRowid;
const PROC = db.prepare("INSERT INTO services (name, price, type, active) VALUES ('Внутримышечная инъекция', 30000, 'procedure', 1)").run().lastInsertRowid;
let mrnNo = 100;
function patientWithService(fullName, { notes = null, status = 'in_progress', service = SVC, doctor = DOC } = {}) {
    const pid = db.prepare('INSERT INTO patients (mrn, full_name) VALUES (?, ?)').run('MRN-' + (++mrnNo), fullName).lastInsertRowid;
    const vid = db.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, status) VALUES (?, ?, ?, 'arrived')").run(pid, DOC, today).lastInsertRowid;
    const vs = db.prepare('INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, notes) VALUES (?, ?, ?, 1, 100000, 100000, ?, ?)')
        .run(vid, service, doctor, status, notes ? JSON.stringify(notes) : null).lastInsertRowid;
    return { pid, vid, vs, fullName };
}
// Полезная нагрузка вкладки — та, что собирает «Мои приёмы» (consultation.js openWorkspace).
function wsPayload(p) {
    const [lastName, ...rest] = p.fullName.split(' ');
    return {
        serviceId: p.vs, visitId: p.vid, label: p.fullName, id: p.pid, mrn: 'MRN', lastName, firstName: rest.join(' '), fullName: p.fullName,
        __service: { id: p.vs, name: 'Консультация терапевта', doctorId: DOC, doctorName: USERS.doc.full_name, visitId: p.vid, status: 'in_progress' },
    };
}
function openTab(p) {
    const root = document.createElement('div');
    root.className = 'view-tab-root';
    document.body.appendChild(root);
    renderServiceWorkspace(root, { onNavigate() {}, payload: wsPayload(p) });
    return root;
}
// Кнопка внутри документа-бланка (iframe) вкладки.
const blankButton = (root, label) => {
    const fr = root.querySelector('[data-blank-wrap] iframe');
    return fr && byText(fr.contentDocument.body, 'BUTTON', label);
};
const lastModal = () => document.body.children.filter((n) => n.nodeType === 1 && n._cls().includes('modal')).at(-1);
const product = (name, price, onHand) => db.prepare("INSERT INTO products (name, unit, sale_price, on_hand, active) VALUES (?, 'шт', ?, ?, 1)").run(name, price, onHand).lastInsertRowid;

async function dispenseThroughPicker(confirmLabel, productName) {
    const modal = await until(() => { const m = lastModal(); return m && byText(m, 'BUTTON', confirmLabel) && m; }, 'окно выбора товара');
    const row = await until(() => byText(modal, 'BUTTON', productName), `товар «${productName}» в списке окна (тосты: ${toasts.slice(-2).join(' / ')})`);
    row.click();
    const ok = byText(modal, 'BUTTON', confirmLabel);
    assert.equal(ok.disabled, false, 'кнопка выдачи доступна, когда товар выбран');
    ok.click();
    await settle();
}

// ---------------------------------------------------------------------------
// 1 — у каждой открытой вкладки своё состояние
// ---------------------------------------------------------------------------
test('две открытые вкладки: «Сохранить» и подпись во вкладке A пишут данные пациента A, а не открытого последним B', async () => {
    actAs('doc');
    const A = patientWithService('Альфова Анна', { notes: { [DRAFT_TAG]: 1, current: { chief_complaint: 'A: кашель' }, history: [],
        diagnoses: [{ code: 'J06.9', name: 'ОРВИ', type: 'main' }], prescriptions: [{ name: 'Парацетамол' }] } });
    const B = patientWithService('Бетова Белла', { notes: { [DRAFT_TAG]: 1, current: { chief_complaint: 'B: давление' },
        history: [{ kind: 'signed', savedAt: '2026-12-24T08:00:00Z', fields: {}, by: DOC, byName: USERS.doc.full_name }],
        diagnoses: [{ code: 'I10', name: 'Гипертензия', type: 'main' }], prescriptions: [{ name: 'Амлодипин' }] } });

    const rootA = openTab(A);
    await settle();
    const rootB = openTab(B);       // врач открыл второго пациента новой вкладкой
    await settle();

    // Возврат на вкладку A: оболочка лишь показывает её (admin.js switchToTab), без перерисовки.
    const complaint = rootA.querySelector('.a4-input[data-field="chief_complaint"]');
    assert.ok(complaint, 'поле «Жалобы» во вкладке A');
    complaint.innerHTML = 'A: кашель, набрано во вкладке A';
    rootA.querySelector('[data-save-btn]').click();
    await settle();

    const a = notesOf(A.vs);
    assert.equal(a.current.chief_complaint, 'A: кашель, набрано во вкладке A');
    assert.deepEqual(a.diagnoses.map((d) => d.code), ['J06.9'], 'диагноз пациента A на месте, чужого нет');
    assert.deepEqual(a.prescriptions.map((r) => r.name), ['Парацетамол'], 'рецепт пациента A на месте, чужого нет');
    assert.deepEqual(a.history.map((e) => e.kind), ['draft'], 'в истории A нет подписи пациента B');

    // «Завершить приём» во вкладке A: подпись и архив документа — тоже по пациенту A.
    byText(rootA, 'BUTTON', 'Завершить приём').click();
    await settle();
    const signed = notesOf(A.vs);
    assert.deepEqual(signed.diagnoses.map((d) => d.code), ['J06.9']);
    assert.deepEqual(signed.history.map((e) => e.kind), ['signed']);
    const doc = db.prepare("SELECT patient_id, body FROM visit_documents WHERE visit_service_id = ? AND doc_type = 'protocol'").get(A.vs);
    assert.ok(doc, 'подписанный документ A в архиве');
    assert.equal(doc.patient_id, A.pid);
    const body = JSON.parse(doc.body);
    assert.deepEqual(body.diagnoses.map((d) => d.code), ['J06.9'], 'архив подписи A — с диагнозом A');
    assert.deepEqual(body.prescriptions.map((r) => r.name), ['Парацетамол'], 'архив подписи A — с рецептом A');

    // Вкладка B не тронута.
    const b = notesOf(B.vs);
    assert.deepEqual(b.diagnoses.map((d) => d.code), ['I10']);
    assert.deepEqual(b.history.map((e) => e.kind), ['signed']);
    rootA.remove(); rootB.remove();
});

// Страховка к 1: общего объекта на модуль нет, и каждая функция, которой нужно
// состояние вкладки, берёт его сама (wsOf(ctx)) или получает параметром — иначе
// после await она увидела бы другую вкладку, а пропущенная привязка упала бы.
test('service-workspace.js: нет общего wsState, каждая функция привязывает состояние своей вкладки', () => {
    const src = fs.readFileSync(new URL('../views/service-workspace.js', import.meta.url), 'utf8');
    const lines = src.split('\n');
    const HEAD = /^(?:export )?(?:async )?function (\w+)\(([^)]*)\)/;
    const code = (l) => l.replace(/\/\/.*$/, '');
    const unbound = [], outside = [];
    for (let i = 0; i < lines.length;) {
        const m = HEAD.exec(lines[i]);
        if (!m) { if (/\bwsState\b/.test(code(lines[i]))) outside.push(`${i + 1}: ${lines[i].trim()}`); i++; continue; }
        let j = i;
        const oneLine = /\}\s*(\/\/.*)?$/.test(lines[i]) && lines[i].split('{').length === lines[i].split('}').length;
        if (!oneLine) { j = i + 1; while (j < lines.length && !/^\}/.test(lines[j])) j++; }
        const body = lines.slice(i, j + 1).map(code).join('\n');
        if (/\bwsState\b/.test(body) && !/\bwsState\b/.test(m[2]) && !/const wsState = /.test(body)) unbound.push(`${m[1]} (строка ${i + 1})`);
        i = j + 1;
    }
    assert.deepEqual(outside, [], 'wsState вне функций (общий объект модуля)');
    assert.deepEqual(unbound, [], 'функции без своей привязки wsState');
});

// ---------------------------------------------------------------------------
// 2 — имя диагноза не исполняется как HTML
// ---------------------------------------------------------------------------
test('имя главного диагноза из notes попадает в полосу «Диагноз» текстом, а не разметкой', async () => {
    actAs('doc');
    const XSS = '<img src=x onerror="globalThis.__xss=1">';
    const C = patientWithService('Гаммова Галина', { notes: { [DRAFT_TAG]: 1, current: null, history: [],
        diagnoses: [{ code: 'J06.9', name: XSS, type: 'main' }] } });
    const root = openTab(C);
    await settle();
    const band = root.querySelector('.a4-input[data-field="primary_diagnosis"]');
    assert.ok(band, 'полоса «Диагноз» в документе');
    assert.deepEqual(band._walk().map((e) => e.tagName), [], 'в полосе нет элементов из имени диагноза');
    assert.equal(band.textContent, 'J06.9 — ' + XSS, 'имя диагноза видно как текст');
    root.remove();
});

// ---------------------------------------------------------------------------
// 3 — «Выдать препарат» берёт товары со склада (products)
// ---------------------------------------------------------------------------
test('«Выдать препарат» во вкладке приёма: товар со склада в списке, выдача пишет строку визита и списывает остаток', async () => {
    actAs('doc');
    const syringe = product('Шприц 5 мл', 4000, 50);
    const D = patientWithService('Дельтова Дина');
    const root = openTab(D);
    await settle();
    const btn = await until(() => blankButton(root, 'Выдать препарат'), 'кнопка «Выдать препарат» в документе');
    btn.click();
    await dispenseThroughPicker('Выдать', 'Шприц 5 мл');
    const line = db.prepare('SELECT * FROM visit_services WHERE visit_id = ? AND clinic_item_id IS NOT NULL').get(D.vid);
    assert.ok(line, 'строка выданного товара в визите');
    assert.equal(line.clinic_item_id, syringe);
    assert.equal(line.unit_price, 4000);
    assert.equal(db.prepare('SELECT on_hand FROM products WHERE id = ?').get(syringe).on_hand, 49);
    root.remove();
});

// ---------------------------------------------------------------------------
// 3 + 4 — медсестра в «Процедурах»: «Добавить товары», список, «Убрать»
// ---------------------------------------------------------------------------
test('медсестра в «Процедурах»: добавляет расходник, видит его в списке и убирает — товар возвращается на склад', async () => {
    actAs('nurse');
    const gauze = product('Бинт стерильный', 2500, 10);
    const P = patientWithService('Эпсилонова Ева', { status: 'queued', service: PROC, doctor: NURSE });
    const root = document.createElement('div');
    document.body.appendChild(root);
    await renderProcedures(root);
    await settle();
    const doBtn = await until(() => root._walk().find((e) => e.tagName === 'BUTTON' && flat(e.textContent) === 'Выполнить'), 'кнопка «Выполнить»');
    doBtn.click();
    const card = await until(() => { const m = lastModal(); return m && byText(m, 'BUTTON', 'Добавить товары') && m; }, 'окно «Выполнить процедуру»');
    byText(card, 'BUTTON', 'Добавить товары').click();
    await dispenseThroughPicker('Добавить', 'Бинт стерильный');
    const line = db.prepare('SELECT * FROM visit_services WHERE visit_id = ? AND clinic_item_id IS NOT NULL').get(P.vid);
    assert.ok(line, 'строка расходника в визите');
    assert.equal(db.prepare('SELECT on_hand FROM products WHERE id = ?').get(gauze).on_hand, 9);

    // Список товаров процедуры показывает строку, у неё есть «Убрать».
    const rm = await until(() => card._walk().find((e) => e.tagName === 'BUTTON' && e.getAttribute('title') === 'Убрать (вернуть на склад)'), 'строка товара с кнопкой «Убрать» в окне процедуры');
    assert.match(flat(card.textContent), /Бинт стерильный/);
    rm.click();
    await settle();
    assert.equal(db.prepare('SELECT COUNT(*) n FROM visit_services WHERE id = ?').get(line.id).n, 0, 'строка товара убрана (тост: ' + toasts.at(-1) + ')');
    assert.equal(db.prepare('SELECT on_hand FROM products WHERE id = ?').get(gauze).on_hand, 10, 'товар вернулся на склад');
    assert.ok(toasts.includes('Товар возвращён на склад.'), 'медсестре ответили «Товар возвращён на склад.»: ' + toasts.slice(-2).join(' / '));
    card.remove(); root.remove();
});

// ---------------------------------------------------------------------------
// 5 — выданный товар не становится строкой пациента в «Мои приёмы»
// ---------------------------------------------------------------------------
test('«Мои приёмы»: выданный врачом товар не встаёт отдельной строкой пациента', async () => {
    actAs('doc');
    db.prepare("UPDATE visit_services SET status = 'completed' WHERE status <> 'completed'").run();   // очередь — только этот пациент
    const syringe = product('Шприц 10 мл', 4000, 20);
    const Z = patientWithService('Зетова Зоя', { status: 'queued' });
    RPC.dispense_visit_item(db, { p_visit_id: Z.vid, p_item_id: syringe, p_qty: 1, p_doctor_id: DOC }, USERS.doc);
    const root = document.createElement('div');
    document.body.appendChild(root);
    await renderConsultation(root, { onNavigate() {} });
    await settle();
    const body = await until(() => root.querySelector('#svc-body'), 'таблица «Мои приёмы»');
    const rows = body.querySelectorAll('tbody tr').filter((tr) => flat(tr.textContent).includes('Зетова Зоя'));
    assert.equal(rows.length, 1, 'одна строка пациента — его консультация: ' + rows.map((r) => flat(r.textContent)).join(' | '));
    assert.match(flat(rows[0].textContent), /Консультация терапевта/);
    root.remove();
});
