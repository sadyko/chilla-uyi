// ADMISSION_FORMS_V1 — описания документов госпитализации и проверка значений.
//
// Один и тот же модуль рисует окно в браузере, проверяет запрос на сервере и
// собирает печатный бланк, поэтому правила проверяются здесь, без сети и DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FORMS, FORM_KINDS, formKindFor, formFields, fieldKeys, fieldLabel,
  cleanFormData, displayValue, summaryRows, isYmd, ageYears,
} from './admission-forms.js';

const clean = (kind, input) => cleanFormData(kind, input);
const ok = (kind, input) => { const r = clean(kind, input); assert.equal(r.error, null, JSON.stringify(r.error)); return r.data; };
const err = (kind, input) => { const r = clean(kind, input); assert.ok(r.error, 'ожидался отказ: ' + JSON.stringify(input)); return r.error; };
const field = (kind, key) => formFields(kind).find((f) => f.key === key);

test('два документа: справка ребёнка и чек-лист матери', () => {
  assert.deepEqual(FORM_KINDS, ['baby_status', 'postpartum_check']);
  assert.equal(FORMS.baby_status.title, 'Справка о состоянии ребёнка');
  assert.equal(FORMS.postpartum_check.title, 'Чек-лист состояния после родов');
  assert.equal(formKindFor(true), 'baby_status');
  assert.equal(formKindFor(false), 'postpartum_check');
});

test('у каждого поля свой ключ, подпись и известный тип', () => {
  const TYPES = ['number', 'time', 'datetime', 'choice', 'multi', 'yesno', 'bp', 'text'];
  for (const kind of FORM_KINDS) {
    const seen = new Set();
    for (const f of formFields(kind)) {
      assert.ok(f.key && f.label, kind + ': поле без ключа или подписи');
      assert.ok(TYPES.includes(f.type), `${kind}.${f.key}: тип ${f.type}`);
      for (const k of fieldKeys(f)) { assert.ok(!seen.has(k), `${kind}: ключ ${k} повторяется`); seen.add(k); }
      if (f.type === 'choice' || f.type === 'multi') {
        assert.ok(f.options.length >= 2, `${kind}.${f.key}: меньше двух вариантов`);
        assert.equal(new Set(f.options.map((o) => o.value)).size, f.options.length, `${kind}.${f.key}: варианты повторяются`);
      }
    }
  }
});

test('поля справки ребёнка — как на бумажном бланке, в его порядке', () => {
  assert.deepEqual(formFields('baby_status').map((f) => f.key), [
    'discharge_at',
    'weight_g', 'length_cm', 'head_cm', 'chest_cm', 'temp_c', 'bilirubin',
    'last_feed_time', 'feed_type',
    'last_urine_time', 'last_stool_time',
  ]);
  assert.deepEqual(field('baby_status', 'feed_type').options.map((o) => o.value), ['breast', 'formula', 'mixed']);
  assert.deepEqual(FORMS.baby_status.sections.map((s) => s.title),
    ['Антропометрические показатели', 'Сведения о кормлении', 'Физиологическое состояние']);
});

test('пункты чек-листа матери пронумерованы 1–11, как на бланке', () => {
  const numbered = formFields('postpartum_check').filter((f) => f.no != null);
  assert.deepEqual(numbered.map((f) => f.no), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual(numbered.map((f) => f.key), [
    'complaints', 'delivery_type', 'pregnancy_no', 'child_no', 'complications',
    'medications', 'allergy', 'uterus', 'fundus_level', 'consistency', 'lochia',
  ]);
  // Шапка бланка: давление, температура, пульс, цвет кожи, настроение.
  assert.deepEqual(FORMS.postpartum_check.intro.fields.map((f) => f.key), ['bp', 'temp_c', 'pulse', 'skin', 'mood']);
});

test('числа: принимаются числом и строкой, запятая — тоже', () => {
  const d = ok('baby_status', { weight_g: 3250, length_cm: '51', temp_c: '36,6', bilirubin: ' 120.5 ' });
  assert.deepEqual(d, { weight_g: 3250, length_cm: 51, temp_c: 36.6, bilirubin: 120.5 });
});

test('числа: опечатка за пределами разумного — отказ с названием поля и границами', () => {
  const e = err('baby_status', { weight_g: 32500 });
  assert.equal(e.code, 'range');
  assert.equal(e.field, 'Масса тела');
  assert.equal(e.min, 300); assert.equal(e.max, 20000);
  assert.equal(err('baby_status', { temp_c: 366 }).code, 'range');
  assert.equal(err('baby_status', { weight_g: 3250.5 }).code, 'integer');
  assert.equal(err('baby_status', { length_cm: 'пятьдесят' }).code, 'number');
});

test('время — только ЧЧ:ММ, дата и время выписки — как отдаёт поле браузера', () => {
  assert.deepEqual(ok('baby_status', { last_feed_time: '14:30', last_urine_time: '00:05' }), { last_feed_time: '14:30', last_urine_time: '00:05' });
  assert.equal(err('baby_status', { last_feed_time: '24:00' }).code, 'time');
  assert.equal(err('baby_status', { last_stool_time: '7:5' }).code, 'time');
  assert.deepEqual(ok('baby_status', { discharge_at: '2026-11-09T11:30' }), { discharge_at: '2026-11-09T11:30' });
  assert.equal(err('baby_status', { discharge_at: '09.11.2026 11:30' }).code, 'datetime');
  assert.equal(err('baby_status', { discharge_at: '2026-13-40T11:30' }).code, 'datetime');
});

test('выбор: только из вариантов бланка', () => {
  assert.deepEqual(ok('baby_status', { feed_type: 'mixed' }), { feed_type: 'mixed' });
  assert.equal(err('baby_status', { feed_type: 'water' }).code, 'choice');
  assert.deepEqual(ok('postpartum_check', { delivery_type: 'cesarean', consistency: 'soft' }), { delivery_type: 'cesarean', consistency: 'soft' });
});

test('матка: галочек может быть несколько; повторы и пустой список отбрасываются', () => {
  assert.deepEqual(ok('postpartum_check', { uterus: ['contracting', 'painful', 'contracting'] }), { uterus: ['contracting', 'painful'] });
  assert.deepEqual(ok('postpartum_check', { uterus: [] }), {});
  assert.equal(err('postpartum_check', { uterus: ['contracting', 'unknown'] }).code, 'choice');
  assert.equal(err('postpartum_check', { uterus: 'contracting' }).code, 'choice');
});

test('«нет / есть»: пояснение хранится только при «есть»', () => {
  assert.deepEqual(ok('postpartum_check', { complaints: 'yes', complaints_note: '  головная боль ' }), { complaints: 'yes', complaints_note: 'головная боль' });
  assert.deepEqual(ok('postpartum_check', { complaints: 'no', complaints_note: 'осталось от прошлого раза' }), { complaints: 'no' });
  assert.deepEqual(ok('postpartum_check', { allergy: 'yes' }), { allergy: 'yes' });
  assert.equal(err('postpartum_check', { allergy: 'maybe' }).code, 'choice');
  // Пояснение без ответа «есть» не сохраняется: вопрос остался без ответа.
  assert.deepEqual(ok('postpartum_check', { complications_note: 'текст' }), {});
});

test('давление: два числа или ни одного', () => {
  assert.deepEqual(ok('postpartum_check', { bp_sys: '120', bp_dia: 80 }), { bp_sys: 120, bp_dia: 80 });
  assert.equal(err('postpartum_check', { bp_sys: 120 }).code, 'bp_pair');
  assert.equal(err('postpartum_check', { bp_dia: 80 }).code, 'bp_pair');
  assert.equal(err('postpartum_check', { bp_sys: 1200, bp_dia: 80 }).code, 'range');
  assert.deepEqual(ok('postpartum_check', { bp_sys: '', bp_dia: null }), {});
});

test('текст обрезается по краям, пустой не хранится, слишком длинный — отказ', () => {
  assert.deepEqual(ok('postpartum_check', { skin: '  розовый ', mood: '   ' }), { skin: 'розовый' });
  assert.equal(err('postpartum_check', { skin: 'я'.repeat(201) }).code, 'text_long');
  assert.deepEqual(ok('postpartum_check', { medications: 'я'.repeat(2000) }).medications.length, 2000);
  assert.equal(err('postpartum_check', { medications: 'я'.repeat(2001) }).code, 'text_long');
  assert.equal(err('postpartum_check', { mood: 5 }).code, 'text');
});

test('пустые значения и чужие ключи в документ не попадают', () => {
  assert.deepEqual(ok('baby_status', { weight_g: '', length_cm: null, temp_c: undefined, hacker: 1, bp_sys: 120, bp_dia: 80 }), {});
  assert.deepEqual(ok('baby_status', null), {});
  assert.equal(err('unknown_form', { a: 1 }).code, 'kind');
});

test('значение для показа: числа как есть, варианты — подписью, «есть» — с пояснением', () => {
  const tr = (s) => '[' + s + ']';
  assert.equal(displayValue(field('baby_status', 'weight_g'), { weight_g: 3250 }), '3250');
  assert.equal(displayValue(field('baby_status', 'weight_g'), {}), '');
  assert.equal(displayValue(field('baby_status', 'feed_type'), { feed_type: 'breast' }, tr), '[Грудное молоко]');
  assert.equal(displayValue(field('postpartum_check', 'bp'), { bp_sys: 120, bp_dia: 80 }), '120/80');
  assert.equal(displayValue(field('postpartum_check', 'uterus'), { uterus: ['contracting', 'painful'] }), 'Сокращается, Болезненна при пальпации');
  assert.equal(displayValue(field('postpartum_check', 'complaints'), { complaints: 'no' }), 'Нет');
  assert.equal(displayValue(field('postpartum_check', 'complaints'), { complaints: 'yes', complaints_note: 'головная боль' }), 'Есть: головная боль');
  assert.equal(displayValue(field('postpartum_check', 'allergy'), { allergy: 'yes' }), 'Есть');
  assert.equal(displayValue(field('baby_status', 'discharge_at'), { discharge_at: '2026-11-09T11:30' }), '09.11.2026 11:30');
});

test('подпись поля — с единицей измерения', () => {
  assert.equal(fieldLabel(field('baby_status', 'weight_g')), 'Масса тела, г');
  assert.equal(fieldLabel(field('baby_status', 'feed_type')), 'Вид питания');
  assert.equal(fieldLabel(field('baby_status', 'weight_g'), (s) => ({ 'Масса тела': 'Tana vazni', 'г': 'g' }[s] || s)), 'Tana vazni, g');
});

test('сводка на карточке: только заполненные поля из отмеченных', () => {
  assert.deepEqual(summaryRows('baby_status', { weight_g: 3250, temp_c: 36.6, feed_type: 'breast', last_stool_time: '09:00' }), [
    { label: 'Масса тела, г', value: '3250' },
    { label: 'Температура тела, °C', value: '36.6' },
    { label: 'Вид питания', value: 'Грудное молоко' },
  ]);
  assert.deepEqual(summaryRows('postpartum_check', { bp_sys: 120, bp_dia: 80, delivery_type: 'natural', complaints: 'no', mood: 'хорошее' }), [
    { label: 'АД, мм рт.ст.', value: '120/80' },
    { label: 'Жалобы', value: 'Нет' },            // в порядке бланка: жалобы — пункт 1
    { label: 'Вид родов', value: 'Естественные' },
  ]);
  assert.deepEqual(summaryRows('baby_status', {}), []);
});

test('дата документа и возраст', () => {
  assert.ok(isYmd('2026-11-06'));
  for (const bad of ['2026-13-01', '2026-02-30', '06.11.2026', '', null, 20261106]) assert.ok(!isYmd(bad), String(bad));
  const now = new Date(2026, 10, 6);   // 6 ноября 2026
  assert.equal(ageYears('1996-11-06', now), 30);
  assert.equal(ageYears('1996-11-07', now), 29);   // день рождения завтра
  assert.equal(ageYears('', now), null);
  assert.equal(ageYears('2027-01-01', now), null);
});
