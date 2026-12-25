// EASYMED_REVIEW client-styles — то, что Chrome показал на узком экране.
//
// client-styles-1. Окно врача «Услуги и ставки» (employees.js ratesSection) при ширине
// окна 1100px и меньше обрезало фиксированную ставку: колонка ставки становилась 150px,
// и после переключателя «% | сум», зазора и полей .rt-num на цифры оставалось 26px.
// 50 000 читалось «5000», а 150 000 и 1 500 000 — оба «1500». На планшете (768px)
// колонка с названием услуги сжималась до одной буквы, а .rt-box (overflow:hidden)
// резал заголовок «Ставка врача».
//
// client-styles-2. .modal-foot — flex с justify-content:flex-end без переноса, а .btn —
// white-space:nowrap. На телефоне три кнопки окна оплаты («Отмена», «Оставить как долг»,
// «Принять оплату») не помещались, и первая уезжала за левый край экрана (окно —
// position:fixed, туда не прокрутить).
//
// client-styles-3. «Оставить как долг» не было в словаре: на en и uz кнопка оставалась
// русской.
//
// Проверка по исходнику CSS, как в tablet-nav.test.mjs и bed-detail-tablet.test.mjs:
// браузера в наборе тестов нет. Ширины, которые нельзя вывести из CSS (ширина цифр),
// сняты в Chrome и записаны константами рядом с объяснением.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const VIEWS_CSS = read('public', 'css', 'admin-views.css');
const ADMIN_CSS = read('public', 'css', 'admin.css');
const EMPLOYEES = read('public', 'js', 'admin', 'views', 'employees.js');
const DESK = read('public', 'js', 'admin', 'views', 'cashier-desk.js');
const DICT_SRC = read('public', 'js', 'admin', 'i18n-strings.js');

// ---- маленький каскад: какие объявления селектора действуют при ширине окна vw ----------

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

// Верхний уровень файла: [{ prelude, body }] — правило или @media с вложенными правилами.
function blocks(src) {
    const out = [];
    let i = 0;
    while (i < src.length) {
        const open = src.indexOf('{', i);
        if (open < 0) break;
        let depth = 0, j = open;
        for (; j < src.length; j++) {
            if (src[j] === '{') depth++;
            else if (src[j] === '}' && --depth === 0) break;
        }
        out.push({ prelude: src.slice(i, open).trim(), body: src.slice(open + 1, j) });
        i = j + 1;
    }
    return out;
}

// Условие @media при ширине vw (экран). Понимает (max-width: Npx), (min-width: Npx) и «and»;
// всё остальное (print, hover, orientation…) считаем неподходящим — для ширины это строже.
function mediaApplies(prelude, vw) {
    const q = prelude.replace(/^@media\s*/, '').trim();
    if (/print/.test(q)) return false;
    const parts = q.split(/\s+and\s+/).map((p) => p.trim()).filter((p) => p && p !== 'screen' && p !== 'all');
    for (const p of parts) {
        let m;
        if ((m = /^\(\s*max-width:\s*(\d+(?:\.\d+)?)px\s*\)$/.exec(p))) { if (!(vw <= Number(m[1]))) return false; }
        else if ((m = /^\(\s*min-width:\s*(\d+(?:\.\d+)?)px\s*\)$/.exec(p))) { if (!(vw >= Number(m[1]))) return false; }
        else return false;
    }
    return true;
}

function parseDecls(body) {
    const d = {};
    for (const part of body.split(';')) {
        const k = part.indexOf(':');
        if (k < 0) continue;
        d[part.slice(0, k).trim().toLowerCase()] = part.slice(k + 1).replace(/!important/, '').trim();
    }
    return d;
}

// Объявления селектора (ровно этого, без составных), действующие при ширине vw, в порядке исходника.
function declsAt(css, selector, vw) {
    const res = {};
    const visit = (list) => {
        for (const b of list) {
            if (b.prelude.startsWith('@media')) { if (mediaApplies(b.prelude, vw)) visit(blocks(b.body)); continue; }
            if (b.prelude.startsWith('@')) continue;
            if (b.prelude.split(',').map((s) => s.trim()).includes(selector)) Object.assign(res, parseDecls(b.body));
        }
    };
    visit(blocks(stripComments(css)));
    return res;
}

const px = (v, what) => {
    const m = /^(-?\d+(?:\.\d+)?)px$/.exec(String(v).trim());
    assert.ok(m, `${what}: ожидалось значение в px, а не «${v}»`);
    return Number(m[1]);
};
const sides = (v) => {               // padding/border shorthand → [top, right, bottom, left]
    const a = String(v || '0').trim().split(/\s+/);
    const [t, r = t, b = t, l = r] = a;
    return [t, r, b, l].map((x) => (x === '0' ? 0 : px(x, 'отступ')));
};
const colGap = (v) => { const a = String(v || '0').trim().split(/\s+/); const g = a[1] || a[0]; return g === '0' ? 0 : px(g, 'gap'); };
const borderW = (v) => { const m = /(\d+(?:\.\d+)?)px/.exec(String(v || '')); return m ? Number(m[1]) : 0; };

// Сетка строки .rt-row при ширине vw.
function rateRow(vw) {
    const d = declsAt(VIEWS_CSS, '.rt-row', vw);
    assert.ok(d['grid-template-columns'], `.rt-row без grid-template-columns при ${vw}px`);
    const cols = d['grid-template-columns'].split(/\s+/);
    assert.equal(cols.length, 5, 'пять колонок: флажок, услуга, филиалы, цена, ставка');
    const fixed = cols.filter((c) => !/fr$/.test(c)).reduce((s, c) => s + px(c, 'колонка .rt-row'), 0);
    const [, padR, , padL] = sides(d.padding);
    const gaps = colGap(d.gap) * (cols.length - 1);
    const minWidth = d['min-width'] ? px(d['min-width'], '.rt-row min-width') : 0;
    return { rateCol: px(cols[4], 'колонка ставки'), overhead: fixed + gaps + padL + padR, minWidth };
}

// Сколько места нужно колонке ставки, чтобы «1 500 000» в режиме «сум» читалось целиком.
function rateColumnNeed() {
    const btn = declsAt(VIEWS_CSS, '.rt-seg > button', 1920);
    const seg = declsAt(VIEWS_CSS, '.rt-seg', 1920);
    const sep = declsAt(VIEWS_CSS, '.rt-seg > button + button', 1920);
    const rate = declsAt(VIEWS_CSS, '.rt-rate', 1920);
    const num = declsAt(VIEWS_CSS, '.rt-num', 1920);
    // Переключатель «% | сум»: две кнопки не уже min-width, рамка и разделитель. Это нижняя
    // граница — в Chrome он 75px (подписи шире min-width).
    const segMin = 2 * px(btn['min-width'], '.rt-seg > button min-width') + 2 * borderW(seg.border) + borderW(sep['border-left']);
    const [, padR, , padL] = sides(num.padding);
    // Семь цифр «1500000» шрифтом поля (13px, табличные цифры): в Chrome scrollWidth поля — 49px.
    const DIGITS_1_500_000 = 49;
    return segMin + colGap(rate.gap) + padL + padR + 2 * borderW(num.border) + DIGITS_1_500_000;
}

// ---- client-styles-1 ------------------------------------------------------------------

test('client-styles-1: «Ставка врача» вмещает 1 500 000 сум при любой ширине окна', () => {
    // Режим «сум» и переключатель есть только в «Услуги и ставки» — у него нет --noprice.
    assert.ok(EMPLOYEES.includes("rateLabel: 'Ставка врача', allowFix: true, ownPrice: true"), 'раздел ставок врача — с фиксированной суммой и своей ценой');
    assert.ok(EMPLOYEES.includes("const rowCls = 'rt-row' + (opts.ownPrice ? '' : ' rt-row--noprice');"), 'строки раздела — .rt-row');
    const need = rateColumnNeed();
    for (const vw of [1920, 1366, 1280, 1101, 1100, 1093, 1024, 900, 820, 768, 390]) {
        const { rateCol } = rateRow(vw);
        assert.ok(rateCol >= need,
            `при ${vw}px колонка ставки ${rateCol}px, а «1 500 000» с переключателем «% | сум» нужно не меньше ${need}px — сумма обрезается`);
    }
});

test('client-styles-1: на планшете название услуги не сжимается до буквы, заголовок едет вместе со строками', () => {
    // Заголовок — тоже .rt-row и живёт внутри .rt-scroll: прокрутка вбок двигает его вместе со строками.
    assert.ok(EMPLOYEES.includes("const headRow = () => h('div', { class: rowCls + ' rt-head' },"), 'заголовок — строка той же сетки');
    assert.ok(EMPLOYEES.includes('scroll.appendChild(headRow());'), 'заголовок внутри .rt-scroll');
    for (const vw of [820, 768, 390]) {
        const { overhead, minWidth } = rateRow(vw);
        // В Chrome при 768px .rt-box был 466px, и колонке «Услуга» доставалось 8px. Здесь —
        // гарантия при сколь угодно узком диалоге: строка не уже min-width.
        const nameCol = Math.max(0, minWidth - overhead);
        assert.ok(nameCol >= 150, `при ${vw}px колонке «Услуга» гарантировано ${nameCol}px (min-width строки ${minWidth}px) — название сжимается до буквы`);
        const s = declsAt(VIEWS_CSS, '.rt-scroll', vw);
        const first = (v) => String(v || '').trim().split(/\s+/)[0] || '';
        let ox = s['overflow-x'] || first(s.overflow) || 'visible';
        const oy = s['overflow-y'] || first(s.overflow) || 'visible';
        if (ox === 'visible' && oy !== 'visible' && oy !== 'clip') ox = 'auto';   // правило CSS для пары overflow
        assert.ok(['auto', 'scroll'].includes(ox), `при ${vw}px .rt-scroll не прокручивается вбок (overflow-x: ${ox}) — .rt-box обрежет строку`);
    }
});

test('client-styles-1: на широком экране строка ставок не получила лишнего min-width', () => {
    // При 1920px диалог шире любой разумной строки: прокрутка вбок там не нужна.
    for (const vw of [1920, 1366, 1101]) assert.equal(rateRow(vw).minWidth, 0, `при ${vw}px у .rt-row не должно быть min-width`);
});

// ---- client-styles-2 ------------------------------------------------------------------

test('client-styles-2: кнопки в подвале окна переносятся, а не уезжают за левый край', () => {
    for (const vw of [1920, 768, 390, 360]) {
        const d = declsAt(ADMIN_CSS, '.modal-foot', vw);
        assert.equal(d.display, 'flex', '.modal-foot — flex');
        const wrap = d['flex-wrap'] || (/(^|\s)wrap(\s|$)/.test(d['flex-flow'] || '') ? 'wrap' : 'nowrap');
        assert.equal(wrap, 'wrap', `при ${vw}px .modal-foot без переноса: кнопки шире окна уходят влево за край экрана`);
    }
    // Кнопки не сжимаются сами (nowrap) — значит, переносить должен подвал.
    assert.equal(declsAt(ADMIN_CSS, '.btn', 390)['white-space'], 'nowrap');
    // Ни один другой файл стилей не переопределяет подвал.
    assert.ok(!/\.modal-foot\b/.test(stripComments(VIEWS_CSS)), 'admin-views.css не трогает .modal-foot');
    assert.ok(!/\.modal-foot\b/.test(stripComments(read('public', 'css', 'local.css'))), 'local.css не трогает .modal-foot');
    // Окно оплаты и окно приёма депозита кассы строят подвал этим классом.
    assert.ok(DESK.includes("h('footer', { class: 'modal-foot' },"), 'modal() кассы — .modal-foot');
});

// ---- client-styles-3 ------------------------------------------------------------------

test('client-styles-3: кнопки кассы переведены — «Принять оплату», «Оставить как долг», «Вернуться к сегодня»', async () => {
    const { STRINGS } = await import('../i18n-strings.js?v=fin2');
    const WANT = {
        'Принять оплату': { en: 'Accept payment', uz: 'Toʻlovni qabul qilish' },
        'Оставить как долг': { en: 'Leave as debt', uz: 'Qarz sifatida qoldirish' },
        'Вернуться к сегодня': { en: 'Back to today', uz: 'Bugunga qaytish' },
    };
    for (const [ru, want] of Object.entries(WANT)) {
        assert.ok(DESK.includes(`'${ru}'`), 'кнопка в cashier-desk.js: ' + ru);
        const e = STRINGS[ru];
        assert.ok(e, 'нет строки в словаре — на en/uz кнопка останется русской: ' + ru);
        assert.equal(e.ru, ru);
        assert.equal(e.en, want.en, 'en: ' + ru);
        assert.equal(e.uz, want.uz, 'uz: ' + ru);
        assert.ok(!/['`‘’]/.test(e.uz), 'апостроф в uz: ' + e.uz);
        const n = DICT_SRC.split(JSON.stringify(ru) + ':').length - 1;
        assert.equal(n, 1, `ключ «${ru}» встречается ${n} раз`);
    }
    // Подсказка над кнопками называет кнопку теми же словами, что на ней написаны.
    assert.ok(STRINGS['Введённая сумма покрывает счёт — нажмите «Принять оплату».'].uz.includes('«' + WANT['Принять оплату'].uz + '»'));
    assert.ok(STRINGS['Доллары покрывают счёт — нажмите «Принять оплату».'].en.includes('"' + WANT['Принять оплату'].en + '"'));
});
