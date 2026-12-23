// public/js/admin/__tests__/bed-patient-card.test.mjs
// PATIENT_CARD_BORDER_V1 — карточка пациента в окне койки: белая, с жёлтой рамкой.
//
// Решение клиники (2026-11-06), третье по счёту: карточку сначала сделали
// жёлтой (#fef9c3), потом светлее (#fefce8), потом попросили белую, но с рамкой.
// Отличать её от соседних по-прежнему нужно — она первая в окне койки, и по ней
// находят, чья это койка, — только теперь это делает рамка, а не заливка.
//
// Тест держит три вещи: помечена именно карточка пациента (первая в левой
// колонке), вид задан в CSS одним правилом, и правило — белый фон с заметной
// рамкой, а не заливка.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const beds = read('public', 'js', 'admin', 'views', 'ward-beds.js');
const css = read('public', 'css', 'admin-views.css');
const left = beds.slice(beds.indexOf('function paintLeft()'), beds.indexOf('function kvRow('));
const rule = (css.match(/\.card\.bed-patient-card\s*\{([^}]*)\}/) || [])[1] || '';

test('помечена карточка пациента: первая в левой колонке, с именем и номером карты', () => {
    const first = left.indexOf("h('div', { class: 'card");
    assert.ok(first >= 0, 'в левой колонке нет карточек');
    const card = left.slice(first, left.indexOf('motherEl,', first));
    assert.ok(card.startsWith("h('div', { class: 'card bed-patient-card'"), 'первая карточка колонки не помечена');
    for (const part of ['p.full_name', 'p.mrn', "kvRow('Admission #'", "kvRow('Койка'"]) {
        assert.ok(card.includes(part), 'в карточке пациента нет: ' + part);
    }
});

test('помечена только она: класс стоит в коде один раз', () => {
    assert.equal(beds.split('bed-patient-card').length - 1, 2, 'класс в коде и в пояснении к нему — и больше нигде');
    assert.equal(beds.split("class: 'card bed-patient-card'").length - 1, 1);
});

test('карточка белая: жёлтой заливки больше нет', () => {
    assert.ok(rule, 'нет правила .card.bed-patient-card');
    assert.match(rule, /background:\s*var\(--white\)/);
    assert.ok(!/#fefce8|#fef9c3/i.test(css), 'прежние жёлтые заливки из стилей убраны');
});

test('у карточки заметная рамка: жёлтая и толще, чем у обычной .card', () => {
    // У обычной .card рамка 1px цвета --ink-100 — на белом её почти не видно.
    const border = /border:\s*([\d.]+)px\s+solid\s+(#[0-9a-f]{6})/i.exec(rule);
    assert.ok(border, 'рамка задана целиком: толщина, сплошная, цвет');
    assert.ok(Number(border[1]) >= 1.5, 'рамка толще обычной');
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(border[2].slice(i, i + 2), 16));
    assert.ok(r > 200 && g > 150 && b < 120, 'рамка жёлтая: ' + border[2]);
});

test('цвет карточки не задан в коде поверх CSS', () => {
    const first = left.indexOf("h('div', { class: 'card bed-patient-card'");
    const open = left.slice(first, left.indexOf('\n', first));
    assert.ok(!/background|border/.test(open), 'вид карточки — только в CSS: ' + open);
});
