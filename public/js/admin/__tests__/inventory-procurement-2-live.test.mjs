// EASYMED_REVIEW inventory-procurement-7, -8, -10, -11 — «Закупки».
//
// 7. «Принять → Новый товар» брал товар с самым большим id из загруженного списка
//    (только активные, первые 1000 по названию), а не только что сохранённый: товар,
//    сохранённый с неотмеченным «Активен» или 1001-й по названию, в список не попадал,
//    и строка прихода уходила на другой товар.
// 8. purchase_orders / purchase_requisitions / stock_counts хранят created_at как
//    datetime('now') — UTC без пояса; new Date() читал это как местное время, и дата
//    документа была на 5 часов раньше (в Ташкенте документ после полуночи — вчерашним).
// 10. Журнал движений: у stock_movements не было связи users — колонка «Кто» всегда «—»;
//    выдача по заявке (reference_type 'requisition') показывалась «Списанием» и не
//    попадала в фильтр «Выдача».
// 11. «Импорт из Excel» пропускал пустые строки листа, а сервер считал номер строки как
//    индекс + 2: после пустой строки ошибка называла не ту строку Excel.
//
// Настоящие виды в минимальном DOM против настоящего сервера на базе в памяти.
// Часовой пояс — клиники (Asia/Tashkent, UTC+5). Имена выдуманные.
process.env.TZ = 'Asia/Tashkent';

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { createApp } from '../../../../server/app.js';
import { publicUser } from '../../../../server/services/auth.js';
import { receiveStockLines, approveRequisitionAndIssue, issueStockLines } from '../../../../server/services/rpc/procurement.js';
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
addUser('sklad', 'inventory', 'Складов Тимур');

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const { tr } = i18n;
const { actorFromUser } = await import('../auth.js');
const { fmtDateTime } = await import('../ui.js');
const { renderProductsTab } = await import('../views/inventory-products.js?v=fin2');
const { renderSkladTab } = await import('../views/inventory-sklad.js?v=fin2');
const { renderPurchaseOrdersTab, renderRequisitionsTab, renderStockCountsTab } = await import('../views/inventory-docs.js?v=fin2');
const { renderInventory } = await import('../views/inventory.js?v=fin2');
const XLSX = await import('../../vendor/xlsx-0.20.3.mjs');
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
const button = (root, text) => root._walk().find((e) => e.tagName === 'BUTTON' && flat(e.textContent) === text);
const lastModal = () => document.body.children.filter((n) => n.nodeType === 1 && n._cls().includes('modal')).at(-1);
function mount() {
    const root = document.createElement('div');
    root.className = 'view-tab-root';
    document.body.appendChild(root);
    return root;
}
const typeInto = (inp, v) => { inp.value = v; inp.fire('input'); };
const label = (s) => flat(tr(s));
function inputOf(root, caption) {
    const f = root.querySelectorAll('.field').find((x) => {
        const l = x.querySelector('label');
        return l && flat(l.textContent).replace(/\s*\*$/, '') === label(caption);
    });
    assert.ok(f, 'нет поля ' + caption);
    return f.querySelector('input') || f.querySelector('select');
}
const modalWith = (text, what) => until(() => { const m = lastModal(); return m && m.textContent.includes(text) && m; }, what);
const numInputs = (el) => el.querySelectorAll('input').filter((i) => i.getAttribute('type') === 'number');
const cellsOf = (tr_) => tr_.querySelectorAll('td').map((td) => flat(td.textContent));
const addProduct = (name, { onHand = 0, avg = 0, active = 1 } = {}) => db.prepare(`INSERT INTO products
    (name, unit, base_unit, purchase_unit, pack_factor, on_hand, avg_cost, active) VALUES (?, 'шт', 'шт', 'шт', 1, ?, ?, ?)`)
    .run(name, onHand, avg, active).lastInsertRowid;

// «Принять → Новый товар»: заполнить окно товара и сохранить; вернуть строки прихода.
async function newProductFromReceive(m, name, { active = true } = {}) {
    button(m, label(' Новый товар')).click();
    const pm = await modalWith(tr('Add product'), 'окно нового товара');
    typeInto(inputOf(pm, 'Name'), name);
    const chk = pm.querySelectorAll('input').find((i) => i.getAttribute('type') === 'checkbox');
    chk.checked = active;
    button(pm, label('Добавить')).click();
    await until(() => !document.body.contains(pm), 'окно товара закрылось');
    await settle();
    return m.querySelectorAll('.row').filter((r) => numInputs(r).length === 2);
}

// ---------------------------------------------------------------------------
test('-7: «Принять → Новый товар» добавляет строку именно сохранённого товара', async () => {
    actAs('boss');
    addProduct('Бинт A');
    const other = addProduct('Бинт B');
    const root = mount();
    renderProductsTab(root);
    await settle();

    button(root, label(' Принять')).click();
    const m = await modalWith(tr('Принять товар'), 'окно «Принять»');
    await settle();

    // (a) Новый товар сохранён с неотмеченным «Активен»: в список активных он не попадает.
    let lines = await newProductFromReceive(m, 'Шприц 10 мл', { active: false });
    const syringe = db.prepare("SELECT id FROM products WHERE name = 'Шприц 10 мл'").get().id;
    assert.equal(lines.length, 1, 'одна строка прихода');
    assert.ok(lines[0].textContent.includes('Шприц 10 мл'), 'строка — новый товар, а не «'
        + flat(lines[0].querySelector('span').textContent) + '» (id ' + other + ')');

    // Приход ложится на новый товар.
    typeInto(numInputs(lines[0])[1], '500');
    button(m, label('Приход')).click();
    await until(() => !document.body.contains(m), 'приход проведён');
    await settle();
    assert.deepEqual(db.prepare("SELECT product_id, qty FROM stock_movements WHERE kind = 'receive'").all().map((r) => ({ ...r })),
        [{ product_id: syringe, qty: 1 }], 'приход — на новый товар');
    assert.equal(db.prepare('SELECT on_hand FROM products WHERE id = ?').get(other).on_hand, 0, 'чужой товар не тронут');

    // (b) 1000 активных товаров: новый 1001-й по названию в загруженный список не попадает.
    const ins = db.prepare("INSERT INTO products (name, unit, base_unit, purchase_unit, pack_factor, active) VALUES (?, 'шт', 'шт', 'шт', 1, 1)");
    db.transaction(() => { for (let i = 0; i < 1000; i++) ins.run('Товар ' + String(i).padStart(4, '0')); })();
    button(root, label(' Принять')).click();
    const m2 = await modalWith(tr('Принять товар'), 'окно «Принять» (2)');
    await settle();
    lines = await newProductFromReceive(m2, 'Шприц 20 мл');
    assert.equal(lines.length, 1);
    assert.ok(lines[0].textContent.includes('Шприц 20 мл'), 'строка — новый товар, а не «'
        + flat(lines[0].querySelector('span').textContent) + '»');
    lastModal().remove();
    root.remove();
    db.prepare("DELETE FROM products WHERE name LIKE 'Товар %'").run();
});

// ---------------------------------------------------------------------------
test('-8: даты заказа, заявки и инвентаризации — по времени клиники (UTC без пояса → +5)', async () => {
    actAs('boss');
    // 01:30 25 декабря в Ташкенте = 20:30 24 декабря UTC; datetime('now') пишет его без пояса.
    const STORED = '2026-12-24 20:30:00';
    const expected = fmtDateTime('2026-12-24T20:30:00Z');
    assert.match(expected, /25/, 'контроль: в Ташкенте это уже 25-е');
    assert.match(expected, /01:30/);
    db.prepare("INSERT INTO purchase_orders (po_number, status, created_at) VALUES ('PO-TZ-1', 'draft', ?)").run(STORED);
    db.prepare("INSERT INTO purchase_requisitions (req_number, status, created_at) VALUES ('REQ-TZ-1', 'draft', ?)").run(STORED);
    // posted_at уже пишется с «Z» (strftime …Z) — его показ не меняется.
    db.prepare("INSERT INTO stock_counts (count_number, status, posted_at, created_at) VALUES ('SC-TZ-1', 'posted', '2026-12-24T21:00:00Z', ?)").run(STORED);

    const cases = [
        [renderPurchaseOrdersTab, 'PO-TZ-1', 5],
        [renderRequisitionsTab, 'REQ-TZ-1', 4],
        [renderStockCountsTab, 'SC-TZ-1', 4],
    ];
    for (const [render, number, at] of cases) {
        const root = mount();
        render(root);
        await settle();
        const row = await until(() => root.querySelectorAll('tbody tr').find((r) => r.textContent.includes(number)), 'строка ' + number);
        assert.equal(cellsOf(row)[at], flat(expected), number + ': дата документа');
        if (number === 'SC-TZ-1') assert.equal(cellsOf(row)[3], flat(fmtDateTime('2026-12-24T21:00:00Z')), 'posted_at как раньше');
        root.remove();
    }
});

// ---------------------------------------------------------------------------
test('-10: Журнал — «Кто» показывает сотрудника; выдача по заявке — «Выдача», и фильтр её находит', async () => {
    const gauze = addProduct('Марля журнал', { onHand: 0, avg: 0 });
    receiveStockLines(db, { lines: [{ product_id: gauze, qty: 20, unit: 'base', unit_cost: 100 }] }, USERS.boss);
    const req = db.prepare("INSERT INTO purchase_requisitions (req_number, status) VALUES ('REQ-J-1', 'submitted')").run().lastInsertRowid;
    db.prepare('INSERT INTO purchase_requisition_items (req_id, product_id, qty) VALUES (?, ?, 3)').run(req, gauze);
    approveRequisitionAndIssue(db, { req_id: req }, USERS.sklad);
    issueStockLines(db, { lines: [{ product_id: gauze, qty: 2, unit: 'base' }], recipient: 'Процедурный кабинет' }, USERS.sklad);
    // Списание на визит (dispense_item пишет reference_type 'visit') — так и остаётся «Списание».
    db.prepare("INSERT INTO stock_movements (product_id, kind, qty, unit_cost, reference_type, reference_id, note, created_by, branch_id) VALUES (?, 'dispense', -1, 100, 'visit', 999, 'визит тест', ?, 1)")
        .run(gauze, USERS.boss.id);

    actAs('sklad');
    const root = mount();
    await renderInventory(root);
    await settle();
    button(root, label(' Журнал')).click();
    await settle();
    const rowsFor = () => root.querySelectorAll('tbody tr').filter((r) => r.textContent.includes('Марля журнал')).map(cellsOf);
    await until(() => rowsFor().length === 4, 'четыре движения марли');
    // Колонки: Когда, Товар, Тип, Кол-во, Цена за ед., Основание, Кто.
    const byNote = (note) => rowsFor().find((c) => c[5] === note);
    assert.deepEqual([byNote('').slice(2, 4), byNote('')[6]], [['Приход', '+20 шт'], 'Админ Главный'], 'приход');
    assert.deepEqual([byNote('REQ REQ-J-1')[2], byNote('REQ REQ-J-1')[6]], ['Выдача', 'Складов Тимур'], 'выдача по заявке');
    assert.deepEqual([byNote('Процедурный кабинет')[2], byNote('Процедурный кабинет')[6]], ['Выдача', 'Складов Тимур'], 'выдача со склада');
    assert.deepEqual([byNote('визит тест')[2], byNote('визит тест')[6]], ['Списание', 'Админ Главный'], 'списание на визит');

    const kindSel = root.querySelectorAll('select').find((s) => s.textContent.includes(tr('Все типы')));
    const pickKind = (v) => { kindSel.value = v; kindSel.fire('change'); return rowsFor().map((c) => c[5]).sort(); };
    assert.deepEqual(pickKind('issue'), ['REQ REQ-J-1', 'Процедурный кабинет'].sort(), 'фильтр «Выдача»');
    assert.deepEqual(pickKind('dispense'), ['визит тест'], 'фильтр «Списание»');
    pickKind('all');
    root.remove();
});

// ---------------------------------------------------------------------------
test('-11: «Импорт из Excel» называет настоящую строку листа после пустой строки', async () => {
    actAs('boss');
    const root = mount();
    await renderSkladTab(root);
    await settle();

    async function importSheet(aoa, ref) {
        const ws = XLSX.utils.aoa_to_sheet(aoa);
        if (ref) ws['!ref'] = ref;
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Лист1');
        const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
        button(root, label(' Импорт из Excel')).click();
        const m = await modalWith(tr('Импортировать'), 'окно импорта');
        const fileInp = m.querySelectorAll('input').find((i) => i.getAttribute('type') === 'file');
        fileInp.files = [{ name: 'import.xlsx', arrayBuffer: async () => buf }];
        fileInp.fire('change');
        const go = button(m, label('Импортировать'));
        await until(() => !go.disabled, 'файл прочитан');
        toasts.length = 0;
        go.click();
        await settle();
        const t = toasts.at(-1) || '';
        if (document.body.contains(m)) m.remove();
        return t;
    }
    const HEAD = ['Название*', 'Единица', 'Кол-во', 'Себестоимость', 'Мин. остаток', 'Поставщик'];

    // Лист: 1 — шапка, 2 — хорошая строка, 3 — пустая, 4 — «Кол-во» не число.
    assert.match(await importSheet([HEAD, ['Импорт А', 'шт', 5, 100, '', ''], [], ['Импорт Б', 'шт', 'пять', 100, '', '']]),
        /Строка 4: «Кол-во» должно быть числом/);
    // Две пустые строки подряд, пустое «Название» в строке 6.
    assert.match(await importSheet([HEAD, ['Импорт А', 'шт', 5, 100, '', ''], [], [], ['Импорт В', 'шт', 1, 1, '', ''], ['', 'шт', 1, 1, '', '']]),
        /Строка 6: «Название» обязательно/);
    // Лист, в котором данные начинаются со 2-й строки (шапка во 2-й, ref A2:F5).
    assert.match(await importSheet([[], HEAD, ['Импорт А', 'шт', 5, 100, '', ''], [], ['Импорт Б', 'шт', 'пять', 100, '', '']], 'A2:F5'),
        /Строка 5: «Кол-во» должно быть числом/);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM products WHERE name LIKE 'Импорт %'").get().n, 0, 'всё или ничего');

    // Хороший лист с пустой строкой по-прежнему импортируется.
    assert.match(await importSheet([HEAD, ['Импорт А', 'шт', 5, 100, '', ''], [], ['Импорт Б', 'шт', 2, 50, '', '']]),
        /Импорт готов: создано 2/);
    root.remove();
});
