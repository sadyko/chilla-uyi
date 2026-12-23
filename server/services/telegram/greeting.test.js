// TELEGRAM_GREETING_V1 / TELEGRAM_BOT_SETUP_V1 — первое, что видит пациент,
// и настройка бота из системы.
//
// Проверяется не «текст красивый», а три обещания: узбекский идёт первым,
// приветствие перечисляет РОВНО те документы, что разрешил администратор, и
// свободный текст пациента больше не превращается в список пациентов.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { greeting, handleUpdate } from './flow.js';
import { setupBot } from './setup.js';

function seed(kinds = 'lab,conclusion,diag,invoice,file') {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("UPDATE doc_settings SET clinic_name = 'Novo Medics' WHERE id = 1").run();
  db.prepare('UPDATE telegram_settings SET doc_kinds = ?, enabled = 1 WHERE id = 1').run(kinds);
  db.prepare("INSERT INTO patients (full_name, phone) VALUES ('Алиев А.','+998 90 000 00 21')").run();
  return db;
}

function harness() {
  const sent = [];
  return { sent, deps: { fetchImpl: async (url, opts) => {
    let p = {}; try { p = JSON.parse(opts.body); } catch { p = {}; }
    sent.push({ method: String(url).split('/').pop(), params: p });
    return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
  } } };
}

const link = (db) => db.prepare(
  "INSERT INTO telegram_links (chat_id, phone, tg_name) VALUES ('100','998900000021','Алишер')").run();

test('узбекский идёт первым, русский следом', () => {
  const db = seed();
  const g = greeting(db);
  assert.ok(g.indexOf('Assalomu alaykum') < g.indexOf('Здравствуйте'), 'узбекская строка должна быть выше');
  assert.ok(g.indexOf('Bu yerda quyidagilarni') < g.indexOf('Здесь вы можете получить'));
  assert.ok(g.indexOf('Boshlash uchun telefon') < g.indexOf('Чтобы начать'));
  db.close();
});

test('приветствие называет клинику и перечисляет виды документов', () => {
  const db = seed();
  const g = greeting(db);
  assert.match(g, /Novo Medics/);
  for (const s of ['Tahlil natijalari', 'Shifokor xulosalari', 'Diagnostika', 'Hisob-fakturalar', 'Biriktirilgan fayllar']) {
    assert.ok(g.includes(s), 'нет строки: ' + s);
  }
  db.close();
});

test('запрещённый вид документа в приветствии не обещают', () => {
  const db = seed('lab');
  const g = greeting(db);
  assert.ok(g.includes('Tahlil natijalari'));
  // Обещать счета боту, которому их выдавать запретили, — соврать на первом экране.
  assert.ok(!g.includes('Hisob-fakturalar'), 'счета выключены — упоминать нельзя');
  assert.ok(!g.includes('Shifokor xulosalari'), 'заключения выключены — упоминать нельзя');
  db.close();
});

test('незнакомый чат получает приветствие и кнопку номера', async () => {
  const db = seed();
  const { sent, deps } = harness();
  await handleUpdate(db, 'tok', { message: { chat: { id: 1 }, from: { id: 1 }, text: '/start' } }, deps);
  const m = sent.at(-1).params;
  assert.match(m.text, /Assalomu alaykum/);
  assert.ok(m.reply_markup.keyboard[0][0].request_contact, 'кнопка отправки номера');
  db.close();
});

test('свободный текст больше НЕ печатает список пациентов', async () => {
  const db = seed();
  link(db);
  const { sent, deps } = harness();

  await handleUpdate(db, 'tok', { message: { chat: { id: 100 }, from: { id: 555 }, text: 'Когда будут анализы?' } }, deps);

  const m = sent.at(-1).params;
  // Раньше на любое слово приходило меню выбора пациента. Теперь — ответ.
  assert.match(m.text, /qabul qilindi|Сообщение принято/);
  assert.ok(!m.reply_markup.inline_keyboard, 'никакого списка пациентов в ответ на вопрос');
  assert.ok(m.reply_markup.keyboard, 'кнопки остаются под рукой');
  db.close();
});

test('кнопка «Мои документы» показывает документы', async () => {
  const db = seed();
  link(db);
  const { sent, deps } = harness();
  await handleUpdate(db, 'tok', {
    message: { chat: { id: 100 }, from: { id: 555 }, text: '📄 Hujjatlarim · Мои документы' },
  }, deps);
  // У пациента документов нет — но это ответ ПРО документы, а не про сообщение.
  assert.match(sent.at(-1).params.text, /tayyor hujjatlar|Готовых документов/);
  db.close();
});

test('команда /documents работает как кнопка', async () => {
  const db = seed();
  link(db);
  const { sent, deps } = harness();
  await handleUpdate(db, 'tok', { message: { chat: { id: 100 }, from: { id: 555 }, text: '/documents' } }, deps);
  assert.match(sent.at(-1).params.text, /tayyor hujjatlar|Готовых документов/);
  db.close();
});

test('подтверждение номера сразу выдаёт постоянную клавиатуру', async () => {
  const db = seed();
  const { sent, deps } = harness();
  await handleUpdate(db, 'tok', {
    message: { chat: { id: 7 }, from: { id: 7, first_name: 'A' },
               contact: { phone_number: '+998 90 000 00 21', user_id: 7 } },
  }, deps);
  const kb = sent.find((s) => s.params.reply_markup && s.params.reply_markup.keyboard);
  assert.ok(kb, 'клавиатура должна появиться сразу после подтверждения');
  assert.match(JSON.stringify(kb.params.reply_markup), /Hujjatlarim/);
  db.close();
});

test('setup ставит команды, описание и кнопку меню', async () => {
  const db = seed();
  const { sent, deps } = harness();
  const res = await setupBot(db, 'tok', deps);

  assert.equal(res.ok, true, JSON.stringify(res.failed));
  const methods = sent.map((s) => s.method);
  assert.ok(methods.includes('setMyCommands'));
  assert.ok(methods.includes('setMyDescription'));
  assert.ok(methods.includes('setMyShortDescription'));
  assert.ok(methods.includes('setChatMenuButton'));

  // Команды ставятся отдельно для узбекского и русского интерфейса.
  const langs = sent.filter((s) => s.method === 'setMyCommands').map((s) => s.params.language_code || '');
  assert.deepEqual(langs.sort(), ['', 'ru', 'uz']);
  // Описание — тоже с узбекским впереди.
  const d = sent.find((s) => s.method === 'setMyDescription').params.description;
  assert.ok(d.indexOf('rasmiy boti') < d.indexOf('официальный бот'));
  assert.match(d, /Novo Medics/);
  db.close();
});

test('сбой оформления не считается сбоем настройки токена', async () => {
  const db = seed();
  const deps = { fetchImpl: async (url) => String(url).includes('setMyDescription')
    ? { ok: false, status: 500, json: async () => ({ ok: false, description: 'boom' }) }
    : { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) } };

  const res = await setupBot(db, 'tok', deps);
  assert.equal(res.ok, false);
  assert.equal(res.failed.length, 1, 'падает только описание');
  assert.ok(res.done.includes('menu_button'), 'остальные шаги всё равно выполняются');
  db.close();
});

// TELEGRAM_WELCOME_TEXT_V1 — своё приветствие клиники.
//
// Колонка telegram_settings.welcome_text существовала с первого дня: её
// сохраняла settings.js и отдавал telegram_settings_get — но НИКТО её не читал.
// Администратор мог ввести приветствие (если бы в интерфейсе было куда) и быть
// уверенным, что пациент его видит, а бот всё это время слал зашитый текст.
//
// Правило: свой текст заменяет ТОЛЬКО строки приветствия. Список документов и
// «отправьте номер телефона» остаются всегда — без инструкции бот не узнает
// пациента, и своим текстом владелец сломал бы весь сценарий, сам того не желая.
const setWelcome = (db, t) => db.prepare('UPDATE telegram_settings SET welcome_text = ? WHERE id = 1').run(t);

test('своё приветствие доходит до пациента вместо зашитого', () => {
  const db = seed();
  setWelcome(db, 'Добро пожаловать в Novo Medics! Мы работаем с 8:00 до 20:00.');
  const g = greeting(db);
  assert.ok(g.includes('Мы работаем с 8:00 до 20:00'), 'текст администратора обязан быть в приветствии');
  assert.ok(!g.includes('Assalomu alaykum'), 'зашитое приветствие заменено, а не продублировано');
  db.close();
});

test('свой текст не отменяет инструкцию и список документов', () => {
  const db = seed('lab');
  setWelcome(db, 'Коротко и по делу.');
  const g = greeting(db);
  assert.ok(g.includes('Чтобы начать'), 'без инструкции бот не получит номер и станет бесполезным');
  assert.ok(g.includes('Tahlil natijalari'), 'список разрешённых документов остаётся');
  db.close();
});

test('пустое и пробельное приветствие — прежний зашитый текст', () => {
  for (const v of ['', '   ']) {
    const db = seed();
    setWelcome(db, v);
    assert.ok(greeting(db).includes('Assalomu alaykum'), 'пусто — значит ничего не настраивали: ' + JSON.stringify(v));
    db.close();
  }
});

// Полный круг: то, что сохраняет форма настроек, обязано дойти до пациента.
// Колонка уже существовала и уже сохранялась — ломалось ровно звено «кто это
// читает», поэтому проверяем именно связку save → greeting, а не только одну
// половину.
test('сохранённое через настройки приветствие попадает в бот', async () => {
  const db = seed();
  // В сиде бот «включён» без токена — saveSettings это справедливо запрещает
  // (нельзя включить бота, которого нет). Для проверки приветствия снимаем
  // флаг: речь о тексте, а не о включении.
  db.prepare('UPDATE telegram_settings SET enabled = 0 WHERE id = 1').run();
  const { saveSettings } = await import('./settings.js');
  saveSettings(db, { welcome_text: '  Салом! Клиника Novo Medics.  ' }, null);   // автора нет — в сиде нет пользователей
  const g = greeting(db);
  assert.ok(g.includes('Салом! Клиника Novo Medics.'));
  assert.ok(g.includes('Чтобы начать'), 'инструкция остаётся и после своего текста');
  db.close();
});
