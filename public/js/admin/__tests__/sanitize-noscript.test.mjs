// EASYMED_REVIEW client-shell-4 — mutation-XSS через <noscript> в общем шаблоне.
//
// sanitizeRichHtml() разбирает HTML в DOMParser, где скрипты выключены: там
// содержимое <noscript> — разметка, и <p title="</noscript><img …>"> выглядит
// безобидным атрибутом. Результат собирается через root.innerHTML и ставится в
// живую страницу (html: в h()), где скрипты включены: <noscript> там — сырой
// текст до первого «</noscript>», и <img onerror> из атрибута становится
// настоящим тегом. Браузеры до Chrome 138 / Firefox 140 (Chrome 109 — последний
// для Windows 7/8, они в клинике есть) не экранируют < и > в атрибутах при
// сборке, и подмена срабатывает.
//
// В Node DOM нет, поэтому здесь маленький поддельный DOM: дерево, которое
// DOMParser (скрипты выключены) строит для каждого входа, и сборка innerHTML так,
// как её делает старый браузер (в атрибуте экранируются только & и ").

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

class El {
    constructor(tag, attrs = {}, children = []) {
        this.tagName = tag.toUpperCase();
        this.nodeType = 1;
        this._attrs = Object.entries(attrs).map(([name, value]) => ({ name, value }));
        this.children = [];
        this.parent = null;
        for (const c of children) this.append(c);
    }
    append(c) { if (typeof c === 'string') c = { nodeType: 3, text: c, parent: null }; c.parent = this; this.children.push(c); }
    get attributes() { return this._attrs.slice(); }
    removeAttribute(n) { this._attrs = this._attrs.filter((a) => a.name !== n); }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
    get innerHTML() { return this.children.map(serialize).join(''); }
}
const RAW_TEXT = new Set(['STYLE', 'SCRIPT', 'XMP', 'IFRAME', 'NOEMBED', 'NOFRAMES', 'PLAINTEXT']);
function serialize(n) {
    if (n.nodeType === 3) return RAW_TEXT.has(n.parent && n.parent.tagName) ? n.text : n.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const tag = n.tagName.toLowerCase();
    // Старый браузер: в значении атрибута экранируются только & и ".
    const attrs = n._attrs.map((a) => ` ${a.name}="${a.value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`).join('');
    return `<${tag}${attrs}>${n.innerHTML}</${tag}>`;
}

// Дерево, которое DOMParser без скриптов строит для каждого тестового входа.
const PAYLOAD = '<noscript><p title="</noscript><img src=x onerror=alert(1)>"></p></noscript>';
const TREES = new Map([
    [PAYLOAD, () => [new El('noscript', {}, [new El('p', { title: '</noscript><img src=x onerror=alert(1)>' })])]],
    ['<p>Жалобы: <b style="color:red">боль</b></p>', () => [new El('p', {}, ['Жалобы: ', new El('b', { style: 'color:red' }, ['боль'])])]],
]);
const WRAPPED = ['TEMPLATE', 'NOEMBED', 'NOFRAMES', 'XMP', 'PLAINTEXT', 'TITLE', 'NOSCRIPT'];
for (const tag of WRAPPED) {
    const t = tag.toLowerCase();
    TREES.set(`<${t}><p>x</p></${t}>`, () => [new El(t, {}, [new El('p', {}, ['x'])])]);
}

globalThis.NodeFilter = { SHOW_ELEMENT: 1 };
globalThis.DOMParser = class {
    parseFromString(html) {
        const m = /^<div id="([^"]+)">([\s\S]*)<\/div>$/.exec(html);
        const build = m && TREES.get(m[2]);
        if (!build) throw new Error('нет дерева для входа: ' + html);
        const root = new El('div', { id: m[1] }, build());
        return {
            getElementById: (id) => (id === m[1] ? root : null),
            createTreeWalker(r) {
                const order = [];
                (function visit(n) { for (const c of n.children) if (c.nodeType === 1) { order.push(c); visit(c); } })(r);
                let i = 0;
                return { nextNode: () => (i < order.length ? order[i++] : null) };
            },
        };
    }
};

const { sanitizeRichHtml } = await import('../sanitize.js');

test('<noscript> с тегом в атрибуте title не доходит до страницы', () => {
    const out = sanitizeRichHtml(PAYLOAD);
    assert.doesNotMatch(out, /noscript/i, out);
    assert.doesNotMatch(out, /<img/i, out);
});

test('сырой текст и «невидимые» контейнеры вырезаются целиком', () => {
    for (const tag of WRAPPED) {
        const t = tag.toLowerCase();
        assert.equal(sanitizeRichHtml(`<${t}><p>x</p></${t}>`), '', `<${t}> остался`);
    }
});

test('обычное форматирование врача остаётся', () => {
    assert.equal(sanitizeRichHtml('<p>Жалобы: <b style="color:red">боль</b></p>'), '<p>Жалобы: <b style="color:red">боль</b></p>');
});

// service-workspace.js держит две свои копии того же списка (sanitizeRichHtml и
// sanitizeHtml внутри модуля): в каждой должны быть те же теги.
test('обе копии списка в service-workspace.js вырезают те же теги', () => {
    const src = fs.readFileSync(path.join(HERE, '..', 'views', 'service-workspace.js'), 'utf8');
    const lists = [...src.matchAll(/const BAD_TAGS = new Set\(\[([^\]]*)\]\)/g)].map((m) => new Set([...m[1].matchAll(/'([A-Z]+)'/g)].map((x) => x[1])));
    assert.equal(lists.length, 2, 'две копии списка');
    for (const list of lists) for (const tag of WRAPPED) assert.ok(list.has(tag), `нет ${tag}`);
});
