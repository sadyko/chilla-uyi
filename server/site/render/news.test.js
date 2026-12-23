// WEBSITE_V1 (W4) — новости/блог: публикация через RPC (тот же путь, что и
// админка), проверка ленты, карточки статьи и правила W4-R2 (пункт меню
// «Новости» появляется только когда есть хоть одна опубликованная новость).
import test from 'node:test';
import assert from 'node:assert/strict';
import { startSite } from '../app.test.js';
import { seedSite } from '../content.test.js';
import { invalidateContentCache } from '../content.js';
import { getRpc } from '../../services/rpc/index.js';

const admin = { id: 1, role: 'admin', extra_roles: [] };

// Публикует новость ровно так, как это делает вкладка «Новости» в админке:
// сохранение (kind: 'posts', pickerless) → публикация (сама выставит
// published_at). Возвращает уже опубликованную строку списка (со слагом).
function publishPost(db, contentRu) {
  const save = getRpc('website_content_save');
  const publish = getRpc('website_content_publish');
  const list = getRpc('website_content_list');
  const out = save(db, { kind: 'posts', row: { content: { ru: contentRu } } }, admin);
  publish(db, { kind: 'posts', id: out.id, published: true }, admin);
  invalidateContentCache();
  return list(db, { kind: 'posts' }, admin).rows.find((r) => r.id === out.id);
}

test('список новостей: показывает опубликованную, заголовок и анонс', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    publishPost(db, { title: 'Открытие нового отделения', excerpt: 'Мы расширяемся', body: 'Текст.' });
    const res = await fetch(base + '/ru/news');
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Открытие нового отделения/);
    assert.match(html, /Мы расширяемся/);
  } finally { server.close(); }
});

test('страница новости: 200, текст статьи по абзацам, Article JSON-LD', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const post = publishPost(db, {
      title: 'Новое оборудование', excerpt: 'Кратко', body: 'Первый абзац.\n\nВторой абзац.',
    });
    const res = await fetch(base + '/ru/news/' + post.slug);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<h1[^>]*>Новое оборудование<\/h1>/);
    assert.match(html, /Первый абзац\./);
    assert.match(html, /Второй абзац\./);
    assert.match(html, /"@type":"Article"/);
    assert.match(html, /"headline":"Новое оборудование"/);
  } finally { server.close(); }
});

test('неопубликованная новость и неизвестный слаг — 404', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const save = getRpc('website_content_save');
    const list = getRpc('website_content_list');
    const out = save(db, { kind: 'posts', row: { content: { ru: { title: 'Черновик', excerpt: '', body: '' } } } }, admin);
    invalidateContentCache();
    const row = list(db, { kind: 'posts' }, admin).rows.find((r) => r.id === out.id);

    const res = await fetch(base + '/ru/news/' + row.slug);
    assert.equal(res.status, 404, 'неопубликованная новость недоступна по своему слагу');

    const res2 = await fetch(base + '/ru/news/nobody');
    assert.equal(res2.status, 404);
  } finally { server.close(); }
});

test('навигация: ссылка «Новости» появляется только после публикации хотя бы одной новости (W4-R2)', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const before = await fetch(base + '/ru/');
    const beforeHtml = await before.text();
    assert.ok(!beforeHtml.includes('/ru/news'), 'до первой публикации пункта меню нет вовсе');

    publishPost(db, { title: 'Первая новость', excerpt: '', body: '' });

    const after = await fetch(base + '/ru/');
    const afterHtml = await after.text();
    assert.match(afterHtml, /href="\/ru\/news"/, 'после публикации пункт меню появился');
  } finally { server.close(); }
});
