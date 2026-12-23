// TABLET_FIT_V1 — окно койки и листы ребёнка на планшете и телефоне.
//
// Проверка в браузере (iPad 820×1180, телефон 390×844) показала: окно койки
// ставило две колонки рядом без переноса — левая держала 340px, правая (листы
// ребёнка, формы, «Выписать») сжималась до нуля на телефоне; поля почасовой
// формы (6 колонок) и формы показателей матери (5 колонок) становились по 20–50px.
// Закрепление по исходнику, как у остальных тестов экранов (ui.js трогает
// `document` при импорте).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const beds = read('public', 'js', 'admin', 'views', 'ward-beds.js');
const hourly = read('public', 'js', 'admin', 'views', 'baby-hourly.js');
const css = read('public', 'css', 'admin-views.css');

// Блок @media с этим условием, в котором есть окно койки: таких условий в файле
// несколько (например, max-width: 600px у кнопки установки).
function mediaBlock(query) {
  for (let i = css.indexOf(`@media ${query}`); i > -1; i = css.indexOf(`@media ${query}`, i + 1)) {
    let depth = 0;
    for (let j = css.indexOf('{', i); j < css.length; j++) {
      if (css[j] === '{') depth++;
      else if (css[j] === '}' && --depth === 0) {
        const block = css.slice(i, j + 1);
        if (block.includes('bed-detail')) return block;
        break;
      }
    }
  }
  assert.fail(`нет @media ${query} для окна койки`);
}

test('окно койки: раскладка классами, без жёстких 340px в разметке', () => {
  for (const cls of ['modal-card bed-detail', 'modal-body bed-detail__body', 'bed-detail__left', 'bed-detail__right']) {
    assert.ok(beds.includes(`class: '${cls}'`), `нет класса ${cls}`);
  }
  assert.equal(beds.includes("flex: '0 0 340px'"), false, 'ширина колонки живёт в CSS, чтобы узкий экран мог её отменить');
  assert.equal(beds.includes("calc(100vh - 48px)"), false, '100vh на телефоне выше видимой области');
});

test('окно койки: на узком экране колонки встают друг под другом', () => {
  assert.match(css, /\.bed-detail__left\s*\{[^}]*flex:\s*0 0 340px/);
  const narrow = mediaBlock('(max-width: 960px)');
  assert.match(narrow, /\.bed-detail__body\s*\{[^}]*flex-direction:\s*column/);
  assert.match(narrow, /\.bed-detail__left\s*\{[^}]*flex:\s*none/);
  const phone = mediaBlock('(max-width: 600px)');
  assert.match(phone, /\.bed-detail \.ahx__head\s*\{[^}]*flex-wrap:\s*wrap/, 'кнопки листа переносятся, а не уходят за край');
  assert.match(phone, /\.bed-detail \.ahx__sheet-k\s*\{[^}]*width:\s*112px !important/, 'колонка подписей уже на телефоне');
  // Высоту всех диалогов задаёт MODAL_FULLSCREEN_V1 (admin.css): по видимой высоте, dvh.
  const adminCss = read('public', 'css', 'admin.css');
  assert.match(adminCss, /\.modal-card:not\(\.bedfs-card\):not\(\.modal-compact\) \{[^}]*height: calc\(100dvh - 24px\) !important/);
});

test('формы листов переносят поля, а не сжимают их', () => {
  assert.equal(hourly.includes("repeat(6, minmax(0, 1fr))"), false);
  assert.ok(hourly.includes("class: 'ahx__form-grid ahx__form-grid--hourly'"));
  assert.match(css, /\.ahx__form-grid--hourly\s*\{[^}]*repeat\(auto-fit, minmax\(/);
  assert.match(css, /\.ahx__form-grid--sheet\s*\{[^}]*repeat\(auto-fit, minmax\(/);
});

test('сенсорный экран: крупнее кнопки и клетки, поля 16px (iPhone не приближает)', () => {
  const touch = mediaBlock('(pointer: coarse)');
  assert.match(touch, /\.bed-detail \.btn[^{]*\{[^}]*min-height:\s*40px/);
  assert.match(touch, /\.bed-detail input[^{]*\{[^}]*font-size:\s*16px/);
  assert.match(touch, /\.ahx__sheet-c\s*\{[^}]*height:\s*40px/);
});

test('почасовой лист прокручивается к текущему часу или к открытой записи', () => {
  assert.match(hourly, /dataset: \{ hour: String\(s\.hour\), \.\.\.\(s === focus \? \{ focus: '1' \} : \{\}\) \}/);
  assert.match(hourly, /function scrollToFocusHour\(root\)/);
  assert.match(hourly, /el\.appendChild\(sheetCard\(\)\);\s*\n\s*scrollToFocusHour\(el\);/);
});

// TABLET_FIT_V1 — шапка раздела (название + кнопки) на телефоне переносится:
// у «Стационар и палаты» кнопки «Доска коек · Госпитализации · Бронь ·
// Забронировать» выталкивали страницу на 15px шире экрана, и телефон уменьшал всё.
test('шапка раздела переносится на телефоне, а не выходит за край', () => {
  const adminCss = read('public', 'css', 'admin.css');
  const blocks = adminCss.split('@media (max-width: 600px)').slice(1);
  assert.ok(blocks.some((b) => /^\s*\{\s*(\/\*[\s\S]*?\*\/\s*)?\.page-head\s*\{[^}]*flex-wrap:\s*wrap/.test(b)),
    'нужен @media (max-width: 600px) { .page-head { flex-wrap: wrap } }');
});
