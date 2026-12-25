// EASYMED_REVIEW lab-diagnostics-6, -7, -8 — «Лаборатория»: лист пациента и лоток.
//
// 6. Лист «Внести результаты» давал поля ввода и НЕОПЛАЧЕННОМУ анализу ('added'): в
//    разделе стояло лишь «Ожидает кассу» вместо кнопки забора. «Сохранить всё»
//    сохранял его, сервер переводил заказ в 'resulted', и «Подтвердить» выдавал
//    пациенту результат до оплаты.
// 7. Поле «Заключение по панели» открывалось пустым и уходило в notes: комментарий
//    лаборатории, сохранённый из окна одного анализа, стирался у всех строк заказа.
// 8. Лоток предлагал «Привязать» и неразобранному сообщению ('rejected'): в нём нет
//    результатов, привязка не писала ничего и плодила копию в лотке.
//
// Настоящий экран в минимальном DOM против настоящего сервера на базе в памяти.
// Имена пациентов выдуманные.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { createApp } from '../../../../server/app.js';
import { publicUser } from '../../../../server/services/auth.js';
import { saveLabResults } from '../../../../server/services/rpc/lab.js';
import { ingestMessage } from '../../../../server/lis/ingest.js';


// ---------------------------------------------------------------------------
// Минимальный DOM (тот же, что в doctor-workspace-2-live.test.mjs): дерево,
// селекторы, innerHTML с разбором тегов, всплытие событий.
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
    USERS[key] = publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
    return id;
}
addUser('boss', 'admin', 'Админ Главный');

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
let as = 'boss';
let inflight = 0;
globalThis.fetch = async (url, opts = {}) => {
    inflight++;
    try { return await realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: 'emsid=sid-' + as } }); }
    finally { inflight--; }
};
after(() => {
    for (const c of [...document.body.children]) c.remove();
    server.close(); server.closeAllConnections();
});

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const { actorFromUser } = await import('../auth.js');
const { renderLaboratory } = await import('../views/laboratory.js?v=fin2');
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
const button = (root, label) => root._walk().find((e) => e.tagName === 'BUTTON' && flat(e.textContent) === label);
const buttons = (root, label) => root._walk().filter((e) => e.tagName === 'BUTTON' && flat(e.textContent) === label);
const lastModal = () => document.body.children.filter((n) => n.nodeType === 1 && n._cls().includes('modal')).at(-1);
function mount() {
    const root = document.createElement('div');
    root.className = 'view-tab-root';
    document.body.appendChild(root);
    return root;
}
function closeModals() { for (const m of document.body.children.filter((n) => n.nodeType === 1 && n._cls().includes('modal'))) m.remove(); }
const typeInto = (inp, v) => { inp.value = v; inp.fire('input'); };

// Карточка пациента в очереди → лист «Внести результаты».
async function openWorksheet(root, patientName) {
    const card = await until(() => root.querySelectorAll('.lq-card').find((c) => c.textContent.includes(patientName)), 'карточка ' + patientName);
    button(card, 'Внести результаты').click();
    return until(() => { const m = lastModal(); return m && m.querySelector('.lw-modal') && m.textContent.includes(patientName) && m; }, 'лист пациента');
}
const sectionOf = (modal, title) => modal.querySelectorAll('.lw-sec').find((s) => flat(s.querySelector('.lw-sec-title').textContent) === title);

// ---------------------------------------------------------------------------
// Справочник: лаборатория, две услуги с панелями.
// ---------------------------------------------------------------------------
const LAB_DEPT = db.prepare("INSERT INTO departments (name, kind) VALUES ('Лаборатория', 'laboratory')").run().lastInsertRowid;
const labService = (name, code) => db.prepare(`INSERT INTO services (name, code, price, is_lab, department_id, active)
    VALUES (?, ?, 50000, 1, ?, 1)`).run(name, code, LAB_DEPT).lastInsertRowid;
const OAK = labService('ОАК', 'LAB1');
const GLU = labService('Глюкоза крови', 'LAB2');
const panel = (svc, name) => db.prepare('INSERT INTO lab_panels (name, service_id, active) VALUES (?, ?, 1)').run(name, svc).lastInsertRowid;
const analyte = (p, code, name, unit, lo, hi, sort) => db.prepare(`INSERT INTO lab_panel_analytes
    (panel_id, code, name, unit, value_type, decimals, ref_low, ref_high, sort_order, active) VALUES (?, ?, ?, ?, 'numeric', 1, ?, ?, ?, 1)`)
    .run(p, code, name, unit, lo, hi, sort);
const P_OAK = panel(OAK, 'ОАК');
analyte(P_OAK, 'WBC', 'Лейкоциты', '10^9/л', 4, 9, 1);
analyte(P_OAK, 'HGB', 'Гемоглобин', 'г/л', 120, 160, 2);
analyte(panel(GLU, 'Глюкоза'), 'GLU', 'Глюкоза', 'ммоль/л', 3.3, 5.5, 1);

let mrnNo = 700;
function visitWith(fullName, orders) {
    const pid = db.prepare("INSERT INTO patients (full_name, mrn, gender, date_of_birth) VALUES (?, ?, 'female', '1990-05-05')")
        .run(fullName, 'MRN-' + (++mrnNo)).lastInsertRowid;
    const vid = db.prepare('INSERT INTO visits (patient_id, visit_date) VALUES (?, ?)').run(pid, new Date().toISOString()).lastInsertRowid;
    const ids = {};
    for (const [key, svc, status] of orders) {
        ids[key] = db.prepare(`INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status)
            VALUES (?, ?, 1, 50000, 50000, ?)`).run(vid, svc, status).lastInsertRowid;
    }
    return ids;
}
const statusOf = (vs) => db.prepare('SELECT status FROM visit_services WHERE id = ?').get(vs).status;
const resultsOf = (vs) => db.prepare('SELECT parameter, value, notes FROM lab_results WHERE visit_service_id = ? ORDER BY id').all(vs).map((r) => ({ ...r }));

// ---------------------------------------------------------------------------
test('-6: неоплаченный анализ в листе пациента — без полей ввода, «Сохранить всё» его не трогает', async () => {
    actAs('boss');
    const { paid, unpaid } = visitWith('Тестова Мадина', [['paid', OAK, 'in_progress'], ['unpaid', GLU, 'added']]);
    const root = mount();
    await renderLaboratory(root);
    await settle();

    const ws = await openWorksheet(root, 'Тестова Мадина');
    const unpaidSec = sectionOf(ws, 'Глюкоза крови');
    assert.ok(unpaidSec, 'раздел неоплаченного анализа');
    const unpaidInputs = unpaidSec.querySelectorAll('.le-val').length;
    const unpaidText = flat(unpaidSec.textContent);
    const unpaidExtras = { add: !!button(unpaidSec, 'Добавить свой показатель'), concl: unpaidSec.querySelectorAll('textarea').length };

    // Лаборант заполняет всё, что лист даёт заполнить, и жмёт «Сохранить всё».
    for (const inp of ws.querySelectorAll('.le-val')) typeInto(inp, '5');
    toasts.length = 0;
    button(ws, 'Сохранить всё').click();
    await until(() => !document.body.contains(ws), 'лист закрылся после сохранения');
    await settle();

    assert.equal(statusOf(unpaid), 'added', 'неоплаченный заказ остался «Ожидает оплату»');
    assert.deepEqual(resultsOf(unpaid), [], 'в неоплаченный заказ ничего не записано');
    assert.equal(statusOf(paid), 'resulted', 'оплаченный сохранён и ушёл на проверку');
    assert.equal(resultsOf(paid).length, 2);

    assert.equal(unpaidInputs, 0, 'у неоплаченного анализа нет полей значения');
    assert.deepEqual(unpaidExtras, { add: false, concl: 0 }, 'ни «Добавить свой показатель», ни заключения');
    assert.match(unpaidText, /Ожидает кассу/);
    root.remove();
});

test('-7: заключение листа открывается с сохранённым комментарием и не стирает его', async () => {
    actAs('boss');
    const { oak } = visitWith('Пробная Гульнора', [['oak', OAK, 'in_progress']]);
    // Сначала результат внесли окном одного анализа — с комментарием лаборатории.
    saveLabResults(db, {
        visit_service_id: oak, notes: 'repeat recommended',
        rows: [
            { parameter: 'Лейкоциты', value: '6.2', numeric_value: 6.2, unit: '10^9/л', reference_range: '4–9', ref_low: 4, ref_high: 9, flag: 'normal' },
            { parameter: 'Гемоглобин', value: '130', numeric_value: 130, unit: 'г/л', reference_range: '120–160', ref_low: 120, ref_high: 160, flag: 'normal' },
        ],
    }, USERS.boss);
    assert.equal(statusOf(oak), 'resulted');

    const root = mount();
    await renderLaboratory(root);
    await settle();
    const ws = await openWorksheet(root, 'Пробная Гульнора');
    const sec = sectionOf(ws, 'ОАК');
    const concl = sec.querySelector('textarea');
    const shown = concl.value;

    // Исправляем одно число и жмём «Сохранить всё».
    const wbc = sec.querySelectorAll('.le-row').find((r) => flat(r.textContent).startsWith('Лейкоциты')).querySelector('.le-val');
    typeInto(wbc, '7.1');
    button(ws, 'Сохранить всё').click();
    await until(() => !document.body.contains(ws), 'лист закрылся после сохранения');
    await settle();

    assert.deepEqual(resultsOf(oak), [
        { parameter: 'Лейкоциты', value: '7.1', notes: 'repeat recommended' },
        { parameter: 'Гемоглобин', value: '130', notes: 'repeat recommended' },
    ], 'комментарий лаборатории на месте у всех строк');
    assert.equal(shown, 'repeat recommended', 'поле «Заключение по панели» показало сохранённый комментарий');
    root.remove();
});

test('-8: в лотке «Привязать» есть только у сообщения без заказа, не у неразобранного', async () => {
    actAs('boss');
    ingestMessage(db, { raw: 'MSH|^~\\&|BC-20|LAB|EASYMED|CLINIC|20261024100000||QRY^Q02|M2|P|2.3.1\r' });   // rejected
    ingestMessage(db, { raw: [
        'MSH|^~\\&|BC-20|LAB|EASYMED|CLINIC|20261024100000||ORU^R01|M1|P|2.3.1',
        'PID|1||P-1||Vymyshlenova^Aziza',
        'OBR|1||1530|00001^Automated Count^99MRC',
        'OBX|1|NM|WBC^WBC^99MRC||6.2|10*9/L|4-9|N|||F',
    ].join('\r') + '\r' });   // unmatched: счётчик прибора вместо этикетки
    const root = mount();
    await renderLaboratory(root);
    await settle();
    const inboxBtn = await until(() => root._walk().find((e) => e.tagName === 'BUTTON' && flat(e.textContent).startsWith('Необработанные')), 'кнопка лотка');
    inboxBtn.click();
    const inbox = await until(() => { const m = lastModal(); return m && /Необработанные результаты/.test(m.textContent) && buttons(m, 'Убрать').length === 2 && m; }, 'лоток с двумя сообщениями');

    assert.match(flat(inbox.textContent), /сообщение не разобрано/);
    assert.match(flat(inbox.textContent), /заказ не найден/);
    assert.equal(buttons(inbox, 'Привязать').length, 1, '«Привязать» — только у сообщения без заказа');
    closeModals();
    root.remove();
});
