import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normaliseKey, keyError, isValidKey, deeplinkUrl, startPayload,
  pickAnswer, parseButtons, buttonsFor, DEFAULT_LEAD_BUTTON,
} from './deeplink.js';

// Ссылка в админке и разбор на сервере обязаны сойтись символ в символ:
// это единственное, что нельзя проверить иначе, кроме как открыв ссылку
// телефоном.
test('ссылка из админки открывается тем ключом, который разберёт бот', () => {
  const url = deeplinkUrl('Novomedicsbot', 'price');
  assert.equal(url, 'https://t.me/Novomedicsbot?start=price');
  // Именно это Telegram пришлёт боту, когда по ссылке перейдут.
  assert.equal(startPayload('/start price'), 'price');
});

test('@ в имени бота не удваивается', () => {
  assert.equal(deeplinkUrl('@Novomedicsbot', 'tour'), 'https://t.me/Novomedicsbot?start=tour');
});

// Бот не подключён — показать битую ссылку хуже, чем никакую: её скопируют
// в объявление и напечатают.
test('без имени бота ссылка пустая, а не оборванная', () => {
  assert.equal(deeplinkUrl('', 'price'), '');
  assert.equal(deeplinkUrl('Novomedicsbot', ''), '');
});

test('регистр ключа сохраняется — «Price» и «price» разные ссылки', () => {
  assert.equal(normaliseKey('Price'), 'Price');
  assert.equal(deeplinkUrl('b', 'Price'), 'https://t.me/b?start=Price');
});

test('пробелы в ключе становятся подчёркиванием, а не ломают ссылку', () => {
  assert.equal(normaliseKey('  rody  2026 '), 'rody_2026');
});

test('кириллица и пробел отклоняются с понятной причиной', () => {
  assert.match(keyError('цена'), /латиница/i);
  assert.match(keyError(''), /обязател/i);
  assert.ok(isValidKey('rody-2026_price'));
});

test('ключ не длиннее 64 символов — Telegram режет payload', () => {
  assert.equal(normaliseKey('a'.repeat(100)).length, 64);
  assert.ok(isValidKey('a'.repeat(64)));
});

// Вот ровно тот случай, из-за которого рекламные ссылки молчали: flow.js
// сравнивал ВСЮ строку с '/start', и '/start price' туда не попадал.
test('/start с ключом и без различаются, но оба опознаются как /start', () => {
  assert.equal(startPayload('/start'), '');
  assert.equal(startPayload('/start price'), 'price');
  assert.equal(startPayload('/start@Novomedicsbot tour'), 'tour');
  assert.equal(startPayload('/help'), null, 'не /start вовсе');
  assert.equal(startPayload('здравствуйте'), null);
});

test('язык выбирается по коду, пустой перевод откатывается на русский', () => {
  const row = { answer_ru: 'Цена', answer_uz: 'Narx', answer_en: '' };
  assert.equal(pickAnswer(row, 'uz'), 'Narx');
  assert.equal(pickAnswer(row, 'uz-UZ'), 'Narx');
  assert.equal(pickAnswer(row, 'en'), 'Цена', 'английского нет — русский, а не узбекский');
  assert.equal(pickAnswer(row, ''), 'Цена');
  assert.equal(pickAnswer(row, 'de'), 'Цена');
});

// Кнопки — добавка к ответу. Битый JSON не должен лишить человека прайса,
// за которым он пришёл по рекламе.
test('испорченные кнопки не ломают ответ', () => {
  for (const bad of ['', '{]', 'null', '{"text":"x"}', undefined]) {
    assert.deepEqual(parseButtons(bad), [], JSON.stringify(bad));
  }
});

test('кнопка без подписи, без типа или без цели отбрасывается', () => {
  const list = parseButtons(JSON.stringify([
    { text: 'Записаться', kind: 'lead' },
    { text: '', kind: 'lead' },
    { text: 'Сайт', kind: 'link', value: 'https://x.uz' },
    { text: 'Пусто', kind: 'link', value: '' },
    { text: 'Чужое', kind: 'delete_everything', value: '1' },
    { text: 'Дальше', kind: 'answer', value: 'tour' },
  ]));
  assert.deepEqual(list.map((b) => b.text), ['Записаться', 'Сайт', 'Дальше']);
});

// Ответ без кнопок — тупик: человек прочитал прайс и не нашёл, чем записаться.
test('без своих кнопок бот всё равно даёт «Оставить заявку»', () => {
  const b = buttonsFor({ buttons: '' });
  assert.equal(b.length, 1);
  assert.equal(b[0].text, DEFAULT_LEAD_BUTTON);
  assert.equal(b[0].kind, 'lead');
});

test('свои кнопки подменяют кнопку по умолчанию, а не дополняют её', () => {
  const b = buttonsFor({ buttons: JSON.stringify([{ text: 'Позвоните мне', kind: 'lead' }]) });
  assert.deepEqual(b.map((x) => x.text), ['Позвоните мне']);
});
