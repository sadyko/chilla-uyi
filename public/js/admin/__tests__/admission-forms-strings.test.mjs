// public/js/admin/__tests__/admission-forms-strings.test.mjs
// ADMISSION_FORMS_V1 — строки документов госпитализации переведены на три языка.
//
// Подписи полей берутся из самого описания бланков (shared/admission-forms.js),
// а не из списка в тесте: добавили в бланк пункт — тест сам потребует перевод.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';
import { FORMS, FORM_KINDS, formFields, yesNoLabels } from '../../shared/admission-forms.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');

// Всё, что бланки показывают человеку.
function formStrings() {
  const out = new Set();
  for (const kind of FORM_KINDS) {
    const form = FORMS[kind];
    out.add(form.title); out.add(form.numberLabel);
    if (form.intro.title) out.add(form.intro.title);
    for (const a of form.intro.auto) out.add(a.label);
    for (const s of form.sections) out.add(s.title);
    for (const f of formFields(kind)) {
      out.add(f.label);
      if (f.unit) out.add(f.unit);
      for (const o of f.options || []) out.add(o.label);
      if (f.type === 'yesno') { const l = yesNoLabels(f); out.add(l.no); out.add(l.yes); }
    }
  }
  return [...out];
}

// Строки самой карточки и окна (views/admission-forms.js).
const VIEW_KEYS = [
  'Не заполнено', 'Заполнить', 'Изменить', 'Печать', 'Сохранить', 'Отмена', 'Не удалось загрузить', 'Повторить',
  'Дата документа', 'Показатель', 'Результат', 'Мальчик', 'Девочка', 'Уточните',
  'Документ сохранён.', 'Заполните хотя бы одно поле.', 'Закрыть без сохранения?', 'Не удалось сохранить',
  'Проверьте дату документа.', 'Проверьте значение: {field} ({min}–{max}).',
  '{field}: нужно число.', '{field}: нужно целое число.', '{field}: проверьте время.', '{field}: проверьте дату и время.',
  '{field}: укажите оба числа давления.', '{field}: слишком длинный текст.', '{field}: недопустимое значение.',
  'Браузер заблокировал окно печати — разрешите всплывающие окна.',
];

const KEYS = [...new Set([...formStrings(), ...VIEW_KEYS])];
const UNTRANSLATED = new Set(['°C']);   // одинаково на всех языках — в словарь не кладём

test('каждая строка документов переведена на ru / en / uz', () => {
  assert.ok(KEYS.length > 70, 'строк подозрительно мало: ' + KEYS.length);
  for (const k of KEYS) {
    if (UNTRANSLATED.has(k)) continue;
    const e = STRINGS[k];
    assert.ok(e, 'нет записи: ' + k);
    assert.equal(e.ru, k, 'ru должен совпадать с ключом: ' + k);
    assert.ok(e.en && e.uz, 'нет en или uz: ' + k);
  }
});

test('каждый ключ определён в словаре ровно один раз', () => {
  for (const k of KEYS) {
    if (UNTRANSLATED.has(k)) continue;
    const n = source.split('\n  ' + JSON.stringify(k) + ':').length - 1;
    assert.equal(n, 1, `ключ «${k}» определён ${n} раз`);
  }
});

test('подстановки сохранены во всех языках', () => {
  for (const k of KEYS) {
    if (UNTRANSLATED.has(k)) continue;
    const vars = k.match(/\{\w+\}/g) || [];
    for (const lang of ['en', 'uz']) for (const v of vars) {
      assert.ok(STRINGS[k][lang].includes(v), `${lang}: в «${k}» потеряна подстановка ${v}`);
    }
  }
});

test('узбекские подписи — с бумажных бланков клиники', () => {
  const uz = (k) => STRINGS[k].uz;
  // Chaqaloq holati toʻgʻrisida maʼlumotnoma
  assert.equal(uz('Справка о состоянии ребёнка'), 'Chaqaloq holati toʻgʻrisida maʼlumotnoma');
  assert.equal(uz('Сведения о ребёнке'), 'Chaqaloq haqidagi maʼlumotlar');
  assert.equal(uz('Ф.И.О. матери'), 'Onasining F.I.Sh.');
  assert.equal(uz('Дата и время выписки домой'), 'Uyga kuzatilayotgan sana va vaqt');
  assert.equal(uz('Антропометрические показатели'), 'Antropometrik koʻrsatkichlar');
  assert.equal(uz('Масса тела'), 'Tana vazni');
  assert.equal(uz('Окружность грудной клетки'), 'Koʻkrak qafasi aylanasi');
  assert.equal(uz('Билирубин'), 'Bilirubin koʻrsatkichi');
  assert.equal(uz('Время последнего кормления'), 'Oxirgi ovqatlangan vaqti');
  assert.equal(uz('Грудное молоко'), 'Ona suti');
  assert.equal(uz('Смешанное вскармливание'), 'Aralash ovqatlantirish');
  assert.equal(uz('Время последнего стула'), 'Oxirgi najas qilgan vaqti');
  // Tugʻruqdan keyingi holatni baholash uchun chek-list
  assert.equal(uz('Чек-лист состояния после родов'), 'Tugʻruqdan keyingi holatni baholash uchun chek-list');
  assert.equal(uz('АД'), 'Bemorning A.D.');
  assert.equal(uz('Цвет кожных покровов'), 'Rangi holati');
  assert.equal(uz('Вид родов'), 'Tugʻruq turi');
  assert.equal(uz('Кесарево сечение'), 'Kesarcha kesish');
  assert.equal(uz('Какая по счёту беременность'), 'Nechinchi homiladorlik');
  assert.equal(uz('Принимаемые лекарства'), 'Qabul qilinayotgan dorilar');
  assert.equal(uz('Болезненна при пальпации'), 'Paypaslaganda ogʻriqli');
  assert.equal(uz('Высота дна матки'), 'Bachadon tubi darajasi');
  assert.equal(uz('Нет'), 'Yoʻq');
  assert.equal(uz('Есть'), 'Bor');
});
