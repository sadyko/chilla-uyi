// SIDEBAR_FOLD_V1 — сворачиваемые секции сайдбара.
//
// Владелец попросил свернуть «Коммерцию» и «Аналитику»: туда заходят по поводу,
// а место в сайдбаре они занимают постоянно. «Clinical» и «Operations» остаются
// развёрнутыми — это работа смены, и щелчок перед каждым переходом там стоил бы
// дороже сэкономленного места.
//
// Тест читает ИСХОДНИК, как и соседние тесты сайдбара: отрисовка требует DOM и
// живой сессии, а закрепить надо решения, а не вёрстку.

import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const src = fs.readFileSync(path.join(ROOT, 'public/js/admin.js'), 'utf8');

test('сворачиваются ровно «Коммерция», «Аналитика» и «Скоро»', () => {
  const m = /const FOLDABLE = new Set\(\[([^\]]*)\]\)/.exec(src);
  assert.ok(m, 'список сворачиваемых секций должен быть явным');
  const got = m[1].split(',').map((s) => s.trim().replace(/['"]/g, '')).filter(Boolean);
  assert.deepEqual(got.sort(), ['Analytics', 'Commerce', 'Soon']);
});

test('работа смены не прячется: Clinical и Operations не сворачиваются', () => {
  const m = /const FOLDABLE = new Set\(\[([^\]]*)\]\)/.exec(src);
  assert.ok(!m[1].includes('Clinical'), 'по «Клинике» ходят весь день');
  assert.ok(!m[1].includes('Operations'), 'по «Операциям» тоже');
});

// Самое ломкое место. Свёрнутая секция, внутри которой открытая страница, даёт
// сайдбар без единого подсвеченного пункта — человек не видит, где он, и это
// выглядит поломкой, а не «свёрнуто». Строку легко потерять при любой правке
// рядом, и внешне ничего не сломается: заметно только тому, кто стоит на
// «Дашборде» со свёрнутой «Аналитикой».
test('секция с открытой страницей внутри не прячется', () => {
  assert.match(src, /if \(activeSection === item\.section\) collapsed = false;/,
    'активная секция обязана разворачиваться принудительно');
});

test('сохранённый выбор при этом не перезаписывается', () => {
  // Принудительное раскрытие меняет ТОЛЬКО локальную переменную. Запись в
  // localStorage висит на onclick — то есть на осознанном действии человека.
  const forced = src.indexOf('if (activeSection === item.section) collapsed = false;');
  const between = src.slice(forced, src.indexOf('onclick:', forced));
  assert.ok(!between.includes('setItem'), 'заход на страницу не должен затирать выбор пользователя');
});

// «Скоро» сворачивалась и раньше (COMING_SOON_V1) под своим ключом. Сменить
// ключ значило бы схлопнуть секцию у всех, кто её однажды развернул, — без
// причины и без объяснения.
test('у «Скоро» сохранён прежний ключ хранения', () => {
  assert.match(src, /s === 'Soon' \? 'easymed_soon_collapsed'/);
});

// Правило «какой пункт активен» знает про псевдонимы (settings/documents,
// reports*, consultation/service-workspace). Оно нужно И подсветке, И выбору
// секции для раскрытия. Второй копией они разойдутся, и разойдутся молча.
test('правило активного пункта одно на подсветку и на раскрытие секции', () => {
  assert.equal((src.match(/const isActiveItem = \(item\) =>/g) || []).length, 1);
  assert.match(src, /const active = isActiveItem\(item\);/);
  assert.equal((src.match(/item\.id === 'consultation' && state\.view === 'service-workspace'/g) || []).length, 1,
    'псевдонимы описаны ровно один раз');
});

test('недоступный localStorage не роняет сайдбар', () => {
  // В приватном окне getItem бросает. Сайдбар — это вся навигация: исключение
  // здесь оставило бы человека на странице без меню.
  assert.match(src, /try \{ collapsed = localStorage\.getItem\(key\) !== '0'; \} catch \(e\) \{ collapsed = true; \}/);
});
