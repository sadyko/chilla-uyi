import test from 'node:test';
import assert from 'node:assert/strict';
import { startSite } from '../app.test.js';
import { seedSite } from '../content.test.js';
import { invalidateContentCache } from '../content.js';

test('список врачей: показывает опубликованных, скрывает неопубликованных', async () => {
  const { server, base } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const res = await fetch(base + '/ru/doctors');
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Алиев Шерзод/);
    assert.match(html, /Кардиолог/);
    assert.ok(!html.includes('Скрытый Врач'), 'неопубликованный врач невидим');
  } finally { server.close(); }
});

test('профиль врача: 200, био, ссылка на запись, Physician JSON-LD', async () => {
  const { server, base } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const res = await fetch(base + '/ru/doctors/aliev-sherzod');
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Опытный кардиолог/);
    assert.match(html, /href="\/ru\/appointment\?doctor=aliev-sherzod"/);
    assert.match(html, /"@type":"Physician"/);
  } finally { server.close(); }
});

test('неизвестный слаг — 404', async () => {
  const { server, base } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const res = await fetch(base + '/ru/doctors/nobody');
    assert.equal(res.status, 404);
  } finally { server.close(); }
});

test('снятый с публикации врач — 404 на профиле', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    db.prepare('UPDATE website_doctors SET published=0').run();
    invalidateContentCache();
    const res = await fetch(base + '/ru/doctors/aliev-sherzod');
    assert.equal(res.status, 404);
  } finally { server.close(); }
});

// DOCTOR_CARD_ACTIONS_V1 — две кнопки на карточке врача.

test('карточка врача: «Подробнее» и «Оставить заявку» с подставленным врачом', async () => {
  const { server, base } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const html = await (await fetch(base + '/ru/doctors')).text();
    assert.match(html, /class="doctor-card"/);
    assert.match(html, /doctor-card__btn"[^>]*href="\/ru\/doctors\/aliev-sherzod"[^>]*>Подробнее</);
    assert.match(html,
      /href="\/ru\/appointment\?doctor=aliev-sherzod"[\s\S]{0,200}data-doctor="aliev-sherzod"/,
      'кнопка заявки несёт врача и остаётся настоящей ссылкой');
    // QR_SUBJECT_DETAIL_V1 — окно заявки называет врача полностью: имя,
    // специальность и стаж, потому что окно перекрывает карточку, где это видно.
    // Между числом и «лет» — неразрывный пробел, как в meta карточки.
    assert.match(html, /data-subject="Алиев Шерзод — Кардиолог · 12 лет опыта"/);

    // Вложенная в <a> ссылка невалидна: браузер закрыл бы внешний тег сам и
    // вытолкнул кнопки ЗА пределы карточки.
    const a = html.indexOf('doctor-card__link');
    const b = html.indexOf('doctor-card__actions');
    assert.ok(a > 0 && b > a && html.slice(a, b).includes('</a>'),
      'кнопки — соседи ссылки, а не её потомки');
  } finally { server.close(); }
});

test('карточка врача одна на все страницы: главная и отделение те же кнопки', async () => {
  const { server, base, db } = await startSite(seedSite);
  // В сидах врач ни к какому отделению не привязан, а страница отделения
  // берёт врачей по users.department_id — без этого проверять там нечего.
  db.prepare("UPDATE users SET department_id = 1 WHERE username = 'doc1'").run();
  invalidateContentCache();
  try {
    // На главной лежала вторая копия разметки карточки. Тест сторожит, что
    // копий снова не стало две: разойдутся молча, обе продолжат работать.
    const home = await (await fetch(base + '/ru/')).text();
    assert.match(home, /doctor-card__actions/, 'кнопки есть и на главной');
    assert.match(home, /data-qr-open[^>]*data-doctor="aliev-sherzod"/);

    const dept = await (await fetch(base + '/ru/departments/kardiologiya')).text();
    assert.match(dept, /doctor-card__actions/, 'кнопки есть и на странице отделения');
  } finally { server.close(); }
});

// EASYMED_REVIEW public-site-3 — сервер фильтровал ?q= и ?spec= и рисовал ТОЛЬКО
// подходящие карточки, а живой фильтр (public/site/doctors.js) умеет лишь
// прятать и показывать то, что уже на странице. После Enter в поиске, после
// перезагрузки или по присланной ссылке с ?spec= чип «Все» показывал тот же
// огрызок, а остальные чипы — «ничего не найдено». Теперь в разметке все
// опубликованные врачи, а неподходящие лишь скрыты атрибутом hidden: без JS
// вид тот же (CSS .doctor-card[hidden]), а скрипту есть что показать.
function seedThreeDoctors(db) {
  seedSite(db);
  for (const [username, name, slug] of [['doc3', 'Каримова Нигора', 'karimova-nigora'],
    ['doc4', 'Юсупов Бахтиёр', 'yusupov-bahtiyor']]) {
    const id = db.prepare("INSERT INTO users (username, password_hash, full_name, role) VALUES (?, 'x', ?, 'doctor')")
      .run(username, name).lastInsertRowid;
    db.prepare('INSERT INTO website_doctors (user_id, published, slug, content) VALUES (?, 1, ?, ?)')
      .run(id, slug, JSON.stringify({ ru: { name, specialty: 'Терапевт' } }));
  }
}

const cardTags = (html) => html.match(/<div class="doctor-card"[^>]*>/g) || [];
const shownSpecs = (html) => cardTags(html).filter((c) => !/\shidden(?=[\s>])/.test(c))
  .map((c) => /data-spec="([^"]*)"/.exec(c)[1]);
const noneShown = (html) => /data-doc-none(?![^>]*hidden)/.test(html);

test('фильтр врачей: ?spec= и ?q= рисуют всех врачей, неподходящих — скрытыми', async () => {
  const { server, base } = await startSite(seedThreeDoctors);
  invalidateContentCache();
  try {
    const get = async (qs) => (await fetch(base + '/ru/doctors' + qs)).text();

    const all = await get('');
    assert.equal(cardTags(all).length, 3);
    assert.deepEqual(shownSpecs(all).sort(), ['Кардиолог', 'Терапевт', 'Терапевт']);
    assert.equal(noneShown(all), false);

    const spec = await get('?spec=' + encodeURIComponent('Кардиолог'));
    assert.equal(cardTags(spec).length, 3, '?spec=: все врачи в разметке — чипам «Все» и «Терапевт» есть что показать');
    assert.deepEqual(shownSpecs(spec), ['Кардиолог'], '?spec=: видна только выбранная специальность');
    assert.equal(noneShown(spec), false);

    const q = await get('?q=' + encodeURIComponent('каримова'));
    assert.equal(cardTags(q).length, 3, '?q=: после Enter в поиске все врачи остаются в разметке');
    assert.deepEqual(shownSpecs(q), ['Терапевт'], '?q=: видна только найденная');
    assert.ok(cardTags(q).some((c) => c.includes('data-search="каримова нигора терапевт"') && !/\shidden/.test(c)));

    const both = await get('?spec=' + encodeURIComponent('Терапевт') + '&q=' + encodeURIComponent('юсуп'));
    assert.equal(cardTags(both).length, 3);
    assert.equal(shownSpecs(both).length, 1, 'специальность и поиск вместе');

    const miss = await get('?q=' + encodeURIComponent('нет такого'));
    assert.equal(cardTags(miss).length, 3, 'пустой результат тоже держит всех в разметке');
    assert.deepEqual(shownSpecs(miss), [], 'ни одна карточка не видна');
    assert.equal(noneShown(miss), true, 'блок «ничего не найдено» показан');
  } finally { server.close(); }
});
