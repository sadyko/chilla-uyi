// ADMISSION_FORMS_V1 — печатный бланк документа госпитализации.
//
// Бланк печатается по-узбекски, в раскладке бумажного: шапка с логотипом,
// заголовок, разделы, галочки вариантов. Незаполненное остаётся пустой строкой,
// чтобы дописать от руки.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFormPrintHtml } from './admission-form-print.js';
import { STRINGS } from '../admin/i18n-strings.js';

const uz = (s) => (STRINGS[s] && STRINGS[s].uz) || s;
const text = (html) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<script[\s\S]*?<\/script>/g, '')
  .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

const BABY = {
  kind: 'baby_status', docNo: 12, docDate: '2026-11-06', tr: uz, clinicName: 'Chilla Uyi', logoUrl: null, gender: 'male',
  auto: { patient_name: 'Aliyev Chaqaloq', birth_date: '01.11.2026', mother_name: 'Aliyeva Madina', admitted_at: '06.11.2026 10:00' },
  data: { weight_g: 3250, length_cm: 51, temp_c: 36.6, last_feed_time: '14:30', feed_type: 'breast', discharge_at: '2026-11-09T11:30' },
};
const MOM = {
  kind: 'postpartum_check', docNo: 3, docDate: '2026-11-06', tr: uz, clinicName: 'Chilla Uyi', logoUrl: null, gender: 'female',
  auto: { patient_name: 'Aliyeva Madina', age: '28', ward: '201 · 1' },
  data: { bp_sys: 120, bp_dia: 80, temp_c: 36.7, pulse: 76, complaints: 'yes', complaints_note: 'bosh ogʻrigʻi',
    delivery_type: 'cesarean', pregnancy_no: 2, allergy: 'no', uterus: ['contracting', 'painful'], consistency: 'firm' },
};

test('справка ребёнка: заголовок, номер, дата и данные из карты — по-узбекски', () => {
  const t = text(buildFormPrintHtml(BABY));
  assert.ok(t.includes('Chaqaloq holati toʻgʻrisida maʼlumotnoma'));
  assert.ok(t.includes('Sana: 06.11.2026'));
  assert.ok(t.includes('Maʼlumotnoma №: 12'));
  assert.ok(t.includes('Chaqaloq haqidagi maʼlumotlar'));
  assert.ok(t.includes('F.I.Sh.: Aliyev Chaqaloq'));
  assert.ok(t.includes('Tugʻilgan sana: 01.11.2026'));   // EASYMED_REVIEW client-i18n-6 — в словаре теперь ʻ, а не прямой апостроф
  assert.ok(t.includes('Onasining F.I.Sh.: Aliyeva Madina'));
  assert.ok(t.includes('Qabul qilingan sana va vaqt: 06.11.2026 10:00'));
  assert.ok(t.includes('Uyga kuzatilayotgan sana va vaqt: 09.11.2026 11:30'));
});

test('справка ребёнка: показатели таблицей с единицами, галочка стоит у выбранного', () => {
  const t = text(buildFormPrintHtml(BABY));
  assert.ok(t.includes('Antropometrik koʻrsatkichlar'));
  assert.ok(t.includes('Koʻrsatkich Natija'));
  assert.ok(t.includes('Tana vazni 3250 g'));
  assert.ok(t.includes('Boʻyi 51 sm'));
  assert.ok(t.includes('Tana harorati 36.6 °C'));
  assert.ok(t.includes('Oxirgi ovqatlangan vaqti: 14:30'));
  assert.ok(t.includes('Ovqat turi: ☑ Ona suti ☐ Sutli aralashma ☐ Aralash ovqatlantirish'));
  assert.ok(t.includes('Jinsi: ☑ Oʻgʻil ☐ Qiz'));
});

test('незаполненное остаётся пустой строкой, а не прочерком и не словом', () => {
  const html = buildFormPrintHtml(BABY);
  const t = text(html);
  // Окружность головы не вводили: строка есть, значения нет, единица на месте.
  assert.match(t, /Bosh aylanasi\s+sm/);
  assert.ok(!t.includes('undefined') && !t.includes('null'));
  assert.ok(html.includes('class="blank"'), 'пустое значение — линия для записи от руки');
  // Пол не указан в карте — обе клетки пустые.
  assert.ok(text(buildFormPrintHtml({ ...BABY, gender: null })).includes('Jinsi: ☐ Oʻgʻil ☐ Qiz'));
});

test('чек-лист матери: пункты с номерами, «есть» с пояснением, несколько галочек', () => {
  const t = text(buildFormPrintHtml(MOM));
  assert.ok(t.includes('Tugʻruqdan keyingi holatni baholash uchun chek-list'));
  assert.ok(t.includes('F.I.Sh.: Aliyeva Madina'));
  assert.ok(t.includes('Yosh: 28'));
  assert.ok(t.includes('Palata: 201 · 1'));
  assert.ok(t.includes('Bemorning A.D.: 120/80'));
  assert.ok(t.includes('Puls: 76'));
  assert.ok(t.includes('Umumiy holat'));
  assert.ok(t.includes('1. Shikoyatlar: ☐ Yoʻq ☑ Bor: bosh ogʻrigʻi'));
  assert.ok(t.includes('2. Tugʻruq turi: ☐ Tabiiy ☑ Kesarcha kesish'));
  assert.ok(t.includes('3. Nechinchi homiladorlik: 2'));
  assert.ok(t.includes('7. Allergiya: ☑ Yoʻq ☐ Bor (qaysi)'));
  assert.ok(t.includes('8. Bachadon: ☑ Qisqarmoqda ☐ Qisqarmayapti ☑ Paypaslaganda ogʻriqli'));
  assert.ok(t.includes('10. Konsistensiya: ☑ Qattiq ☐ Yumshoq'));
  assert.ok(t.includes('11. Mavjudligi: ☐ Yoʻq ☐ Bor'));
});

test('набранный текст попадает в бланк как текст, а не как разметка', () => {
  const html = buildFormPrintHtml({ ...MOM, data: { ...MOM.data, complaints_note: '<script>alert(1)</script>' }, auto: { ...MOM.auto, patient_name: 'A & "B"' } });
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('A &amp; &quot;B&quot;'));
});

test('шапка: логотип клиники, а без него — её название', () => {
  assert.ok(buildFormPrintHtml({ ...BABY, logoUrl: '/api/storage/clinic-docs/logo.png' }).includes('<img class="logo" src="/api/storage/clinic-docs/logo.png"'));
  const noLogo = buildFormPrintHtml(BABY);
  assert.ok(!noLogo.includes('<img'));
  assert.ok(text(noLogo).includes('Chilla Uyi'));
});

test('документ самодостаточен и сам зовёт печать', () => {
  const html = buildFormPrintHtml(BABY);
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(html.includes('<meta charset="utf-8">'));
  assert.ok(html.includes('window.print()'));
  assert.ok(/@page\s*\{[^}]*A4/.test(html));
});

// ---------------------------------------------------------------------------
// PRINT_MODERN_V1 — бланк в современном виде и с фирменной шапкой клиники.
//
// Содержание бланка прежнее (тесты выше); меняется вид: шапка как у фирменного
// бланка (логотип, название, контакты — то же, что в «Настройки → Компания»),
// номер и дата справа в шапке, цвет — фирменный цвет клиники, клетки вариантов
// нарисованы, а не взяты из шрифта.
// ---------------------------------------------------------------------------
const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
const headOf = (html) => html.slice(html.indexOf('<header'), html.indexOf('</header>'));
const styleOf = (html) => (/<style>([\s\S]*?)<\/style>/.exec(html) || [])[1] || '';

test('шапка — фирменный бланк: логотип, рядом название клиники и её контакты', () => {
  const html = buildFormPrintHtml({ ...BABY, logoUrl: LOGO, clinicAddress: 'Toshkent, Navoiy 5', clinicPhone: '+998 71 000 00 23' });
  const head = headOf(html);
  assert.ok(head.includes(`<img class="logo" src="${LOGO}"`), 'логотип стоит в шапке');
  const t = text(head);
  assert.ok(t.includes('Chilla Uyi'), 'название — рядом с логотипом, а не вместо него');
  assert.ok(t.includes('Toshkent, Navoiy 5') && t.includes('+998 71 000 00 23'));
});

test('контактов нет в настройках — в шапке нет и пустой строки под них', () => {
  const html = buildFormPrintHtml({ ...BABY, logoUrl: LOGO });
  assert.ok(!html.includes('class="contacts"'));
});

test('без логотипа на его месте знак с инициалами клиники', () => {
  const head = headOf(buildFormPrintHtml(BABY));
  assert.ok(!head.includes('<img'));
  assert.match(head, /class="mark"[^>]*>CU</);
  assert.match(headOf(buildFormPrintHtml({ ...BABY, clinicName: '«Chilla» uyi' })), /class="mark"[^>]*>CU</, 'кавычки в названии в знак не идут');
  assert.ok(!headOf(buildFormPrintHtml({ ...BABY, clinicName: '' })).includes('class="mark"'), 'нет названия — нет и знака');
});

test('номер и дата документа стоят в шапке', () => {
  const t = text(headOf(buildFormPrintHtml(BABY)));
  assert.ok(t.includes('Maʼlumotnoma №: 12'));
  assert.ok(t.includes('Sana: 06.11.2026'));
});

test('цвет бланка — фирменный цвет клиники', () => {
  const css = styleOf(buildFormPrintHtml({ ...BABY, accent: '#167873' }));
  assert.ok(css.includes('#167873'));
  assert.ok(!css.includes('#2b5797'), 'прежний синий в бланке не остаётся');
});

test('цвет из настроек попадает в бланк только как цвет', () => {
  const html = buildFormPrintHtml({ ...BABY, accent: 'red} body{display:none' });
  assert.ok(!html.includes('display:none'));
  assert.ok(!styleOf(html).includes('red}'));
  // Непонятное значение — бланк печатается цветом по умолчанию, а не без цвета.
  assert.match(styleOf(html), /--accent:\s*#[0-9a-f]{6}/i);
});

test('клетки вариантов нарисованы: отмеченная — с галочкой, остальные пустые', () => {
  const html = buildFormPrintHtml(BABY);   // мальчик + грудное молоко
  assert.equal((html.match(/class="box on"/g) || []).length, 2);
  assert.equal((html.match(/class="box"/g) || []).length, 3);   // девочка, смесь, смешанное
  // Галочка рисуется рамкой, а не фоном: фон браузер при печати может не напечатать,
  // и отмеченная клетка вышла бы на бумаге пустой.
  assert.match(styleOf(html), /\.box\.on::after\s*\{[^}]*border/);
});

test('вид современный: шрифт без засечек, ничего не грузится из сети', () => {
  const html = buildFormPrintHtml({ ...BABY, logoUrl: LOGO, accent: '#167873' });
  const body = /body\s*\{([^}]*)\}/.exec(styleOf(html))[1];
  assert.match(body, /font-family:[^;]*sans-serif/);
  assert.ok(!/Times/i.test(styleOf(html)));
  assert.ok(!/https?:\/\//.test(html) && !html.includes('<link') && !html.includes('@import'), 'клиника работает без интернета');
});
