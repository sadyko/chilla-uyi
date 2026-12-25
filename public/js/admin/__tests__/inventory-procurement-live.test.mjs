// EASYMED_REVIEW inventory-procurement-1, -2, -4 — «Закупки»: поставщики, «Принять»,
// «Заказы на закупку».
//
// 1. Окно поставщика сохраняло ключи contact и note, а колонки — contact_name и notes:
//    компилятор /api/db молча отбрасывал чужие ключи, контактное лицо и примечание не
//    сохранялись, список и форма показывали «—». Окно то же из вкладки, из карточки
//    товара и из «Принять → +».
// 2. «Принять» пропускал пустую цену: Number(null) — 0, приход шёл по 0 и тянул вниз
//    среднюю себестоимость. Набранный 0 остаётся допустимым.
// 4. «Новый заказ на закупку» не показывал единицу и записывал кол-во и цену как базовые
//    единицы, а «Принять» берёт единицу закупки (×pack_factor): одна поставка давала
//    разный остаток и себестоимость. Теперь строка заказа — в единице закупки, как в
//    «Принять», и при создании переводится в базовые единицы.
//
// Настоящие виды в минимальном DOM против настоящего сервера на базе в памяти.
// Имена выдуманные.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { createApp } from '../../../../server/app.js';
import { publicUser } from '../../../../server/services/auth.js';
import { receiveStockLines } from '../../../../server/services/rpc/procurement.js';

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
const { tr } = i18n;
const { actorFromUser } = await import('../auth.js');
const { renderSuppliersTab } = await import('../views/inventory-suppliers.js?v=fin2');
const { renderProductsTab } = await import('../views/inventory-products.js?v=fin2');
const { renderPurchaseOrdersTab } = await import('../views/inventory-docs.js?v=fin2');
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
const label = (s) => flat(tr(s));
// Поле формы по подписи (field() из ui.js: <div.field><label>…</label>контрол</div>).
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
const stock = (p) => ({ ...db.prepare('SELECT on_hand, avg_cost FROM products WHERE id = ?').get(p) });
const addProduct = (name, { purchase = 'шт', pack = 1, onHand = 0, avg = 0 } = {}) => db.prepare(`INSERT INTO products
    (name, unit, base_unit, purchase_unit, pack_factor, on_hand, avg_cost, active) VALUES (?, 'шт', 'шт', ?, ?, ?, ?, 1)`)
    .run(name, purchase, pack, onHand, avg).lastInsertRowid;

// ---------------------------------------------------------------------------
test('-1: поставщик — контактное лицо и примечание сохраняются, список и форма их показывают', async () => {
    actAs('boss');
    const root = mount();
    renderSuppliersTab(root);
    await settle();

    button(root, label(' Добавить поставщика')).click();
    let m = await modalWith(tr('Добавить поставщика'), 'окно нового поставщика');
    typeInto(inputOf(m, 'Название'), 'ООО Тест-Снаб');
    typeInto(inputOf(m, 'Контактное лицо'), 'Тестов Анвар');
    typeInto(inputOf(m, 'Примечание'), 'поставка по вторникам');
    button(m, label('Добавить')).click();
    await until(() => !document.body.contains(m), 'окно закрылось');
    await settle();

    const saved = () => ({ ...db.prepare("SELECT contact_name, notes FROM suppliers WHERE name = 'ООО Тест-Снаб'").get() });
    assert.deepEqual(saved(), { contact_name: 'Тестов Анвар', notes: 'поставка по вторникам' }, 'в базе');

    const row = await until(() => root.querySelectorAll('tbody tr').find((r) => r.textContent.includes('ООО Тест-Снаб')), 'строка поставщика');
    const cells = row.querySelectorAll('td').map((td) => flat(td.textContent));
    assert.equal(cells[1], 'Тестов Анвар', 'колонка «Контактное лицо»');
    assert.equal(cells[3], 'поставка по вторникам', 'колонка «Примечание»');

    // Правка: форма открывается с сохранёнными значениями и сохраняет новые.
    row.click();
    m = await modalWith(tr('Поставщик'), 'окно поставщика');
    assert.equal(inputOf(m, 'Контактное лицо').value, 'Тестов Анвар');
    assert.equal(inputOf(m, 'Примечание').value, 'поставка по вторникам');
    typeInto(inputOf(m, 'Примечание'), 'поставка по средам');
    button(m, label('Сохранить')).click();
    await until(() => !document.body.contains(m), 'окно закрылось');
    await settle();
    assert.deepEqual(saved(), { contact_name: 'Тестов Анвар', notes: 'поставка по средам' });
    root.remove();
});

// ---------------------------------------------------------------------------
test('-2: «Принять» не проводит строку без цены; набранный 0 — можно', async () => {
    actAs('boss');
    const fresh = addProduct('Бинт стерильный 7×14');                    // avg_cost 0 -> поле цены пустое
    const stocked = addProduct('Шприц 10 мл', { onHand: 10, avg: 1000 }); // поле цены = 1000
    const moves = () => db.prepare('SELECT COUNT(*) n FROM stock_movements WHERE product_id IN (?, ?)').get(fresh, stocked).n;
    const root = mount();
    renderProductsTab(root);
    await settle();

    button(root, label(' Принять')).click();
    const m = await modalWith(tr('Принять товар'), 'окно «Принять»');
    await settle();   // товары и поставщики загрузились
    const search = m.querySelector('input');
    async function pick(name) {
        typeInto(search, name.slice(0, 6));
        const hit = await until(() => m._walk().find((e) => e.tagName === 'DIV' && e._l.mousedown && flat(e.textContent).startsWith(name)), 'товар в поиске: ' + name);
        hit.fire('mousedown');
        return until(() => m.querySelectorAll('.row').find((r) => r.textContent.includes(name) && numInputs(r).length === 2), 'строка прихода: ' + name);
    }
    const lineFresh = await pick('Бинт стерильный 7×14');
    const lineStocked = await pick('Шприц 10 мл');
    const costOf = (line) => numInputs(line)[1];
    assert.equal(costOf(lineFresh).value, '', 'у нового товара цена пустая');
    assert.equal(costOf(lineStocked).value, '1000');
    const post = button(m, label('Приход'));

    // Пустая цена у нового товара — приход не проводится.
    toasts.length = 0;
    post.click();
    await settle();
    assert.match(toasts.at(-1) || '', /Укажите цену за единицу: Бинт стерильный/);
    assert.equal(moves(), 0, 'ничего не проведено');

    // Набранный 0 — допустим; стёртая цена у второго — снова отказ.
    typeInto(costOf(lineFresh), '0');
    typeInto(costOf(lineStocked), '');
    toasts.length = 0;
    post.click();
    await settle();
    assert.match(toasts.at(-1) || '', /Укажите цену за единицу: Шприц 10 мл/);
    assert.equal(moves(), 0);
    assert.deepEqual(stock(stocked), { on_hand: 10, avg_cost: 1000 }, 'себестоимость не тронута');

    typeInto(costOf(lineStocked), '1200');
    post.click();
    await until(() => !document.body.contains(m), 'приход проведён');
    await settle();
    assert.deepEqual(stock(fresh), { on_hand: 1, avg_cost: 0 });
    assert.deepEqual(stock(stocked), { on_hand: 11, avg_cost: 1018.18 });   // (10*1000 + 1200) / 11
    root.remove();
});

// ---------------------------------------------------------------------------
test('-4: заказ на закупку — в единице закупки, как «Принять»: одна поставка, один остаток', async () => {
    actAs('boss');
    const viaPO = addProduct('Перчатки нитриловые М', { purchase: 'кор', pack: 100 });
    const viaReceive = addProduct('Перчатки нитриловые L', { purchase: 'кор', pack: 100 });
    // «Принять» шлёт unit:'purchase' — 1 кор по 85 000.
    receiveStockLines(db, { lines: [{ product_id: viaReceive, unit: 'purchase', qty: 1, unit_cost: 85000 }] }, USERS.boss);
    assert.deepEqual(stock(viaReceive), { on_hand: 100, avg_cost: 850 });

    const root = mount();
    renderPurchaseOrdersTab(root);
    await settle();
    button(root, label(' New order')).click();
    const m = await modalWith(tr('New purchase order'), 'окно нового заказа');
    const sel = await until(() => m.querySelectorAll('select').find((s) => s.textContent.includes('Перчатки нитриловые М')), 'выбор товара');
    sel.value = String(viaPO);
    sel.fire('change');
    const line = sel.closest('tr');
    assert.match(flat(line.textContent), /кор/, 'строка называет единицу закупки');
    assert.match(flat(line.textContent), /1 кор = 100 шт/, 'и сколько в ней базовых единиц');
    const [qty, cost] = numInputs(line);
    typeInto(qty, '1');
    typeInto(cost, '85000');
    button(m, label('Create order')).click();
    await until(() => !document.body.contains(m), 'заказ создан');
    await settle();

    const item = { ...db.prepare('SELECT qty_ordered, unit_cost, line_total FROM purchase_order_items WHERE product_id = ?').get(viaPO) };
    assert.deepEqual(item, { qty_ordered: 100, unit_cost: 850, line_total: 85000 }, 'строка заказа в базовых единицах');
    assert.equal(db.prepare('SELECT total FROM purchase_orders ORDER BY id DESC LIMIT 1').get().total, 85000);

    const row = await until(() => root.querySelectorAll('tbody tr').find((r) => r.textContent.includes('PO-')), 'строка заказа');
    row.click();
    const d = await until(() => { const x = lastModal(); return x && button(x, label('Receive all')) && x; }, 'окно заказа');
    button(d, label('Receive all')).click();
    await until(() => !document.body.contains(d), 'заказ принят');
    await settle();
    assert.deepEqual(stock(viaPO), stock(viaReceive), 'одна поставка — один остаток и себестоимость');
    root.remove();
});
