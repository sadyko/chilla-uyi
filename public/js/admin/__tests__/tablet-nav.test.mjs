// TABLET_NAV_V1 — на планшете и телефоне меню разделов должно открываться.
//
// Жалоба клиники: «на планшете и телефоне программа открывает вкладку
// «Визиты», и переключиться никуда нельзя». Причина была в admin.css: на
// экране ≤1024px правило `.sidebar { display: none; }` убирало боковое меню —
// а другой навигации в программе нет. Полоса вкладок показывает только уже
// открытые вкладки, а при входе открыта одна — стартовые «Визиты»
// (LANDING_VISITS_V1). Ни кнопки меню, ни пунктов: на узком экране человек
// оставался на первой странице навсегда. На компьютере (>1024px) меню видно,
// поэтому там всё работало.
//
// Теперь на узком экране меню — выдвижная панель слева, её открывает кнопка
// в полосе вкладок (#nav-open).
//
// Тест закрепляет: вёрстка не прячет меню без замены и оставляет вкладкам
// место (CSS), кнопка открытия стоит ВНЕ прячущегося меню (HTML), панель
// ведёт себя как панель — открывается, закрывается, держит фокус и не
// пускает Tab под затемнение (JS), а стартовые экраны не едут вбок (views).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const css = read('public', 'css', 'admin.css');
const html = read('public', 'admin.html');
const admin = read('public', 'js', 'admin.js');
const visitsSrc = read('public', 'js', 'admin', 'views', 'visits.js');
const patientsSrc = read('public', 'js', 'admin', 'views', 'patients.js');

// Тело блока @media с данным условием (по фигурным скобкам — блоков с таким
// условием в файле может быть несколько, берём все).
function mediaBlocks(src, cond) {
    const out = [];
    let at = 0;
    for (;;) {
        const i = src.indexOf('@media ' + cond, at);
        if (i < 0) return out;
        const open = src.indexOf('{', i);
        let depth = 1, j = open + 1;
        while (depth && j < src.length) {
            if (src[j] === '{') depth++;
            else if (src[j] === '}') depth--;
            j++;
        }
        out.push(src.slice(open + 1, j - 1));
        at = j;
    }
}
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const narrow = mediaBlocks(css, '(max-width: 1024px)').map(stripComments).join('\n');
const outside = stripComments(css).replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');

// Тела правил, в списке селекторов которых есть данный селектор.
function rulesFor(block, selector) {
    const out = [];
    for (const m of block.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const sels = m[1].split(',').map((s) => s.trim().replace(/\s+/g, ' '));
        if (sels.includes(selector)) out.push(m[2]);
    }
    return out;
}
const zOf = (block, selector) => {
    const body = rulesFor(block, selector).find((b) => /z-index/.test(b)) || '';
    return Number((/z-index\s*:\s*(\d+)/.exec(body) || [])[1]);
};

// ---------------------------------------------------------------- CSS

test('на планшете (≤1024px) меню не убирается насовсем', () => {
    assert.ok(narrow, 'блок @media (max-width: 1024px) должен быть');
    assert.doesNotMatch(narrow, /\.sidebar\s*\{[^}]*display\s*:\s*none/,
        'display:none на .sidebar оставляет планшет без единого пути к другим разделам');
});

test('на планшете меню — выдвижная панель, и у неё есть открытое состояние', () => {
    const closed = rulesFor(narrow, '.app > .sidebar')[0];
    assert.ok(closed, 'закрытая панель описана в узком блоке');
    assert.match(closed, /position\s*:\s*fixed/, 'панель лежит поверх экрана, а не в сетке');
    assert.match(closed, /visibility\s*:\s*hidden/, 'закрытая панель не ловит Tab и тапы');
    const open = rulesFor(narrow, '.app.nav-open > .sidebar')[0];
    assert.ok(open, 'открытая панель (.app.nav-open) описана в узком блоке');
    assert.match(open, /visibility\s*:\s*visible/);
    // Открываясь, панель видима СРАЗУ: с задержкой visibility в первый кадр
    // она ещё hidden, и фокус внутрь не переводится (nav-drawer.js).
    assert.match(open, /transition\s*:[^;]*visibility\s+0s/, 'visibility включается без задержки');
});

test('кнопка меню видна только на узком экране', () => {
    assert.match(outside, /\.ts-menu-btn\s*\{[^}]*display\s*:\s*none/, 'на компьютере кнопки нет — там меню и так видно');
    assert.match(narrow, /\.ts-menu-btn\s*\{[^}]*display\s*:\s*(grid|flex|inline-flex|block)/, 'на планшете кнопка есть');
});

test('слои: полоса вкладок и «Скоро» < затемнение < панель < окна', () => {
    const drawer = zOf(narrow, '.app > .sidebar');
    const scrim = zOf(outside, '.nav-scrim');
    assert.ok(scrim > 60, `затемнение (${scrim}) должно накрывать заслон «Скоро» (60) и полосу вкладок (30)`);
    assert.ok(drawer > scrim, `панель (${drawer}) лежит НА затемнении (${scrim}), иначе тап по пункту ловит затемнение`);
    assert.ok(drawer < 100, `панель (${drawer}) не должна перекрывать окна (.modal, 100)`);
});

test('пока панель открыта, «Установить приложение» её не закрывает', () => {
    // Кнопка — z-index 99999, кладётся в <body> после .app (admin.js).
    const body = rulesFor(outside, '.app.nav-open ~ #em-install-btn')[0];
    assert.ok(body, 'правило для кнопки установки при открытой панели');
    assert.match(body, /display\s*:\s*none/);
});

test('на узком экране органы управления полосы ужаты — вкладкам остаётся место', () => {
    // Обновить, колокольчик, филиал, язык, карточка занимали ~560px и
    // оставляли вкладкам 30–200px на экранах 641–820px.
    const hidden = (sel) => rulesFor(narrow, sel).some((b) => /display\s*:\s*none/.test(b));
    assert.ok(hidden('.user-card.user-card--topbar .user-card-text'), 'карточка пользователя — только аватар');
    assert.ok(hidden('.branch-picker-btn .bp-label'), 'филиал — без подписи «Филиал:»');
    assert.ok(rulesFor(narrow, '.branch-picker-single').some((b) => /max-width/.test(b)), 'длинное имя филиала не распирает полосу');
    assert.ok(rulesFor(narrow, '.tab-strip > .ts-controls').some((b) => /gap/.test(b)), 'промежутки плотнее');
    // Подпись карточки спрятана — имя и роль остаются в подсказке кнопки.
    assert.match(admin, /cardBtn\.setAttribute\('aria-label'/);
});

test('ниже ~690px органы управления уходят на свою строку', () => {
    // Ужатые органы управления — ~345px. С кнопкой меню (50px) и двумя
    // вкладками (2×128 + промежуток + поля ≈ 300px) в одну строку они входят
    // только с ~690px: граница переноса должна быть не ниже, иначе на
    // iPhone SE в ландшафте (667px) вторая вкладка выдавливает первую.
    const blocks = [...css.matchAll(/@media \(max-width: (\d+)px\)\s*\{/g)]
        .map((m) => ({ w: Number(m[1]), body: stripComments(mediaBlocks(css.slice(m.index), `(max-width: ${m[1]}px)`)[0] || '') }))
        .filter((b) => rulesFor(b.body, '.tab-strip').some((r) => /flex-wrap\s*:\s*wrap/.test(r)));
    assert.equal(blocks.length, 1, 'перенос полосы описан ровно в одном месте');
    const { w, body } = blocks[0];
    assert.ok(w >= 690 && w < 1024, `граница переноса ${w}px`);
    assert.ok(rulesFor(body, '.tab-strip > .ts-controls').some((r) => /flex\s*:\s*1 1 100%/.test(r)), 'органы управления — во всю ширину второй строки');
});

// --------------------------------------------------------------- HTML

test('кнопка меню стоит в полосе вкладок, а не внутри прячущегося меню', () => {
    const btn = html.indexOf('id="nav-open"');
    assert.ok(btn > 0, 'кнопка #nav-open должна быть в admin.html');
    const asideOpen = html.indexOf('<aside class="sidebar"');
    const asideClose = html.indexOf('</aside>');
    assert.ok(!(btn > asideOpen && btn < asideClose), 'кнопка внутри меню не может открыть само меню');
    const strip = html.indexOf('id="tab-strip"');
    const tabs = html.indexOf('id="ts-tabs-area"');
    assert.ok(strip > 0 && btn > strip && btn < tabs, 'кнопка — первой в полосе вкладок, у края, откуда выезжает панель');
    assert.match(html, /id="nav-open"[^>]*aria-controls="app-sidebar"/);
    assert.match(html, /<aside class="sidebar" id="app-sidebar"/);
    assert.match(html, /id="nav-scrim"[^>]*hidden/, 'затемнение есть и по умолчанию спрятано');
});

// -------------------------------------------------------------- views

test('стартовые экраны не едут вбок на телефоне', () => {
    // «Визиты»: таблица в обёртке со своей прокруткой (как у «Пациентов»).
    const card = visitsSrc.indexOf("h('div', { class: 'card' }");
    const table = visitsSrc.indexOf("h('table'", card);
    assert.ok(card > 0 && table > card, 'таблица визитов лежит в карточке');
    assert.match(visitsSrc.slice(card, table), /overflowX:\s*'auto'/, 'между карточкой и таблицей — обёртка с overflow-x:auto');
    // «Пациенты»: строки шапки списка переносятся.
    assert.match(patientsSrc, /class: 'card reg-list-card'/);
    assert.ok(rulesFor(narrow, '.reg-list-card > .card-header').some((b) => /flex-wrap\s*:\s*wrap/.test(b)));
    assert.ok(rulesFor(narrow, '.reg-list-card > .card-header > .row').some((b) => /flex-wrap\s*:\s*wrap/.test(b)));
});

// ----------------------------------------------------------------- JS

class FakeEl {
    constructor(cls = '', parent = null, id = '') {
        this._cls = new Set(String(cls).split(/\s+/).filter(Boolean));
        this.id = id; this.attrs = {}; this.hidden = false; this._l = {};
        this.parent = parent; this.children = [];
        if (parent) parent.children.push(this);
    }
    get classList() {
        const s = this._cls;
        return {
            contains: (c) => s.has(c), add: (c) => s.add(c), remove: (c) => s.delete(c),
            toggle: (c, on) => { const v = on === undefined ? !s.has(c) : !!on; if (v) s.add(c); else s.delete(c); return v; },
        };
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    hasAttribute(k) { return k in this.attrs; }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
    // Простые селекторы: .a.b, #id, [attr="v"] и списки через запятую.
    matches(sel) {
        return sel.split(',').some((s) => {
            s = s.trim();
            if (s.startsWith('#')) return this.id === s.slice(1);
            const a = /^\[([\w-]+)="([^"]*)"\]$/.exec(s);
            if (a) return this.getAttribute(a[1]) === a[2];
            return s.startsWith('.') && s.split('.').filter(Boolean).every((c) => this._cls.has(c));
        });
    }
    closest(sel) { for (let n = this; n; n = n.parent) if (n.matches(sel)) return n; return null; }
    querySelector(sel) {
        for (const c of this.children) { if (c.matches(sel)) return c; const d = c.querySelector(sel); if (d) return d; }
        return null;
    }
    focus() { let n = this; while (n.parent) n = n.parent; n.activeElement = this; }
    // Событие всплывает от цели к корню — как в браузере.
    fire(type, extra = {}) {
        const e = { type, target: this, preventDefault() {}, stopPropagation() {}, ...extra };
        for (let n = this; n; n = n.parent) for (const fn of n._l[type] || []) fn(e);
    }
}

// Каркас как в admin.html: панель и затемнение — соседи <main>, а полоса
// вкладок с кнопкой меню — внутри <main>.
function makeShell(width) {
    const doc = new FakeEl('document');
    const app = new FakeEl('app', doc);
    const sidebar = new FakeEl('sidebar', app, 'app-sidebar');
    const head = new FakeEl('sidebar-brand', sidebar);
    const chevron = new FakeEl('sidebar-toggle', head, 'sidebar-toggle');
    const body = new FakeEl('sidebar-body', sidebar, 'sidebar-body');
    const scrim = new FakeEl('nav-scrim', app, 'nav-scrim'); scrim.hidden = true;
    const main = new FakeEl('main', app);
    const strip = new FakeEl('tab-strip', main, 'tab-strip');
    const opener = new FakeEl('ts-menu-btn', strip, 'nav-open'); opener.setAttribute('aria-expanded', 'false');
    const vw = { width };
    const mqListeners = [];
    const mq = {
        get matches() { return vw.width <= 1024; },
        addEventListener: (t, fn) => { if (t === 'change') mqListeners.push(fn); },
    };
    const win = {
        matchMedia: (q) => { assert.equal(q, '(max-width: 1024px)'); return mq; },
        addEventListener() {},
    };
    const rotate = (w) => { vw.width = w; for (const fn of mqListeners) fn({ matches: mq.matches }); };
    const location = { hash: '#visits' };
    // Пункт меню: как в renderSidebar — кнопка .nav-item со своим onclick,
    // который зовёт navigate(); здесь navigate меняет адрес.
    const navItem = (id, active = false) => {
        const b = new FakeEl('nav-item' + (active ? ' active' : ''), body);
        b.addEventListener('click', () => { location.hash = '#' + id; });
        b.label = new FakeEl('', b);   // тапают обычно по подписи, не по краю кнопки
        return b;
    };
    const wire = (extra = {}) => wireNavDrawerRef({ app, sidebar, opener, scrim, inertTargets: [main], doc, win, ...extra });
    return { doc, app, sidebar, chevron, body, scrim, main, opener, win, rotate, location, navItem, wire };
}

const { wireNavDrawer: wireNavDrawerRef, applyStoredCollapse } = await import('../nav-drawer.js');

test('планшет: «Визиты» → кнопка меню → «Пациенты» — переход есть, панель закрылась', () => {
    const s = makeShell(820);   // iPad Air в портрете
    const patients = s.navItem('patients');
    s.navItem('queue');
    const drawer = s.wire();
    assert.ok(drawer, 'панель подключена');
    assert.equal(drawer.isOpen(), false, 'после входа панель закрыта');

    s.opener.focus();
    s.opener.fire('click');
    assert.ok(s.app.classList.contains('nav-open'), 'кнопка меню открывает панель');
    assert.equal(s.opener.getAttribute('aria-expanded'), 'true');
    assert.equal(s.scrim.hidden, false, 'под панелью затемнение');
    assert.equal(s.doc.activeElement, patients, 'фокус внутри панели — на первом пункте («Визиты» в меню нет)');
    assert.ok(s.main.hasAttribute('inert'), 'экран под панелью inert: Tab не уходит под затемнение');

    patients.label.fire('click');
    assert.equal(s.location.hash, '#patients', 'пункт меню переключает раздел');
    assert.equal(drawer.isOpen(), false, 'после перехода панель уходит и не закрывает новый экран');
    assert.equal(s.opener.getAttribute('aria-expanded'), 'false');
    assert.equal(s.scrim.hidden, true);
    assert.equal(s.main.hasAttribute('inert'), false, 'экран снова живой');
    assert.notEqual(s.doc.activeElement, s.opener, 'после перехода фокусом распоряжается сам переход, а не шапка');
});

test('фокус: на открытый раздел, а при «назад» — обратно на кнопку меню', () => {
    const s = makeShell(390);
    s.navItem('patients');
    const queue = s.navItem('queue', true);   // открыт раздел «Очередь»
    const drawer = s.wire();

    const back = (how, close) => {
        s.opener.fire('click');
        assert.equal(s.doc.activeElement, queue, `${how}: фокус на открытом разделе`);
        close();
        assert.equal(drawer.isOpen(), false, `${how}: панель закрыта`);
        assert.equal(s.main.hasAttribute('inert'), false, `${how}: inert снят`);
        assert.equal(s.doc.activeElement, s.opener, `${how}: фокус вернулся на кнопку меню`);
    };
    back('Esc', () => s.doc.fire('keydown', { key: 'Escape' }));
    back('затемнение', () => s.scrim.fire('click'));
    back('кнопка меню', () => s.opener.fire('click'));
    back('стрелка «‹» (admin.js зовёт close())', () => drawer.close());
});

test('без пунктов в меню фокус встаёт на «‹»', () => {
    const s = makeShell(820);
    s.wire();
    s.opener.fire('click');
    assert.equal(s.doc.activeElement, s.chevron);
});

test('Esc при открытом окне закрывает окно, а не панель под ним', () => {
    const s = makeShell(390);
    s.navItem('patients');
    const drawer = s.wire();
    s.opener.fire('click');
    const modal = new FakeEl('modal', s.doc);   // modal-shell.js кладёт окно в <body>
    s.doc.fire('keydown', { key: 'Escape' });
    assert.equal(drawer.isOpen(), true, 'Esc принадлежит окну');
    modal.remove();
    s.doc.fire('keydown', { key: 'Escape' });
    assert.equal(drawer.isOpen(), false, 'окно закрыто — следующий Esc закрывает панель');
});

test('тап по затемнению и Esc закрывают панель; заголовок секции — нет', () => {
    const s = makeShell(390);   // телефон
    const drawer = s.wire();

    s.opener.fire('click');
    s.scrim.fire('click');
    assert.equal(drawer.isOpen(), false, 'тап мимо панели её закрывает');

    s.opener.fire('click');
    s.doc.fire('keydown', { key: 'Escape' });
    assert.equal(drawer.isOpen(), false, 'Esc закрывает');

    // «Аналитика»/«Коммерция» сворачиваются по тапу на заголовок
    // (SIDEBAR_FOLD_V1) — это не переход, панель должна остаться открытой.
    s.opener.fire('click');
    const header = new FakeEl('nav-section nav-section--toggle', s.body);
    header.fire('click');
    assert.equal(drawer.isOpen(), true, 'разворот секции — не повод прятать меню');

    s.opener.fire('click');
    assert.equal(drawer.isOpen(), false, 'повторный тап по кнопке закрывает');
});

test('поворот планшета в ландшафт (>1024px) закрывает панель', () => {
    const s = makeShell(820);
    let modeChanges = 0;
    const drawer = s.wire({ onModeChange: () => { modeChanges++; } });
    s.opener.fire('click');
    s.rotate(1180);
    assert.equal(drawer.isOpen(), false, 'на широком экране меню снова колонка — затемнение не должно висеть');
    assert.equal(s.scrim.hidden, true);
    assert.equal(s.main.hasAttribute('inert'), false, 'экран не остаётся мёртвым после поворота');
    assert.equal(modeChanges, 1, 'admin.js узнаёт о смене режима (пересчитать свёрнутость колонки)');
});

test('свёрнутая на компьютере колонка не превращает панель планшета в рейку без подписей', () => {
    const storage = { getItem: (k) => (k === 'easymed_sidebar_collapsed' ? '1' : null) };
    const s = makeShell(820);
    applyStoredCollapse(s.app, { win: s.win, storage });
    assert.equal(s.app.classList.contains('sidebar-collapsed'), false, 'на планшете — полные подписи пунктов');
    s.rotate(1180);
    applyStoredCollapse(s.app, { win: s.win, storage });
    assert.equal(s.app.classList.contains('sidebar-collapsed'), true, 'на широком экране выбор пользователя сохраняется');

    const broken = { getItem: () => { throw new Error('private mode'); } };
    assert.doesNotThrow(() => applyStoredCollapse(s.app, { win: s.win, storage: broken }), 'недоступный localStorage не роняет запуск');
});

test('admin.js подключает панель, и стрелка/знак на узком экране её закрывают, а не сворачивают колонку', () => {
    assert.match(admin, /import\s*\{[^}]*\bwireNavDrawer\b[^}]*\}\s*from\s*'\.\/admin\/nav-drawer\.js/);
    const call = admin.slice(admin.indexOf('wireNavDrawer({'));
    assert.match(call.slice(0, call.indexOf('});')), /inertTargets\s*:\s*\[[^\]]*\.main\b/, 'под панелью inert — <main> с полосой вкладок');
    // Ранний (до первой отрисовки) показ свёрнутой колонки идёт через то же
    // правило, что и смена режима, — а не через прямое чтение localStorage.
    assert.doesNotMatch(admin, /getItem\(\s*'easymed_sidebar_collapsed'/);
    const early = admin.indexOf('applyStoredCollapse(');
    assert.ok(early > 0 && early < admin.indexOf('function wireSidebarCollapse'), 'свёрнутость применяется до первой отрисовки');
    // Обработчики стрелки и знака: на узком экране — закрыть панель.
    const wire = admin.slice(admin.indexOf('function wireSidebarCollapse'), admin.indexOf('function startApp('));
    const chevronHandler = wire.slice(wire.indexOf("getElementById('sidebar-toggle')"));
    const toggleFn = wire.slice(wire.indexOf('const toggle'));
    for (const [name, src] of [['стрелка', chevronHandler.slice(0, chevronHandler.indexOf('});'))], ['знак', toggleFn.slice(0, toggleFn.indexOf('};'))]]) {
        assert.match(src, /isNarrowViewport\(\)/, `${name}: проверяет узкий экран`);
        assert.match(src, /drawer\??\.close\(/, `${name}: на узком экране закрывает панель`);
    }
});
