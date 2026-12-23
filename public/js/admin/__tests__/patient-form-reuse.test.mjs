// PATIENT_FORM_REUSE_V1 — пациента заводят ОДНОЙ формой, откуда бы ни заводили.
//
// В стационаре была своя карточка на три поля (ФИО, телефон, дата рождения) и
// свой прямой insert в patients. Мимо неё проходило всё остальное: пол, ПИНФЛ и
// паспорт, адрес и махалля, фотография, предупреждение о поведении и проверка
// на дубликат. Пациент, поступивший через палату, получал заведомо неполную
// карточку, а возвращаться и дозаполнять её было некому.
//
// Тест смотрит на ИСХОДНИК, а не на поведение: проверять тут нечего, пока обе
// формы работают — они и работали, просто собирали разные данные. Сторожить
// надо именно то, что второй формы больше нет.

import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(here, '..', rel), 'utf8');

const ward = read('views/ward-beds.js');
const registration = read('views/registration.js');
const crm = read('views/crm.js');

test('стационар зовёт общую форму пациента, а не свою', () => {
  assert.ok(ward.includes('patientFormCard'),
    'ward-beds.js должен брать форму из registration.js');
  assert.ok(/from '\.\/registration\.js/.test(ward),
    'импорт формы виден в исходнике');
});

test('в стационаре не осталось своего создания пациента', () => {
  // Именно этот insert и собирал карточку из трёх полей.
  assert.ok(!/from\('patients'\)\s*\.insert/.test(ward),
    'прямой insert в patients из стационара убран — иначе формы снова разойдутся');
});

test('форма и её сохранение вынесены наружу одной парой', () => {
  assert.ok(/export function patientFormCard/.test(registration),
    'patientFormCard отдаёт карточку формы');
  assert.ok(/export async function savePatientFromForm/.test(registration),
    'savePatientFromForm — то же сохранение, что у регистратуры');
});

// Сохранение обязано остаться ОДНИМ: если экран регистратуры перестанет звать
// общую функцию, два входа снова начнут писать пациента по-разному.
test('экран регистратуры сохраняет тем же ядром', () => {
  assert.ok(/patient = await savePatientFromForm\(formNode/.test(registration),
    'saveAndContinue не должен обходить общее ядро сохранения');
});

// Дубликат — не ошибка, а вопрос «тот же это человек или однофамилец».
// В стационаре ответ «тот же» означает «его и кладём», поэтому диалог обязан
// быть и там: без него поступающего пациента заводили бы вторым.
test('проверка на дубликат работает и в стационаре', () => {
  assert.ok(ward.includes('openDuplicatePatientDialog'),
    'окно стационара обрабатывает DUPLICATE_PATIENT, а не падает тостом');
});

// Колл-центр заводит карточку ПЕРВЫМ — ещё до прихода человека. Значит именно
// он и порождает вторые карточки на того же пациента, если у него своя форма
// без проверки на дубликат.
test('колл-центр зовёт общую форму пациента, а не свою', () => {
  assert.ok(crm.includes('patientFormCard'), 'crm.js должен брать форму из registration.js');
  assert.ok(/from '\.\/registration\.js/.test(crm), 'импорт формы виден в исходнике');
});

test('в колл-центре не осталось своего создания пациента', () => {
  assert.ok(!/from\('patients'\)\s*\.insert/.test(crm),
    'прямой insert в patients из CRM убран — иначе формы снова разойдутся');
});

test('проверка на дубликат работает и в колл-центре', () => {
  assert.ok(crm.includes('openDuplicatePatientDialog'),
    'DUPLICATE_PATIENT обрабатывается диалогом, а не падает тостом');
});

// Имя и телефон звонившего в заявке уже есть. Заставить оператора набрать их
// заново — верный способ получить вторую карточку с опечаткой.
test('заявка подставляет известное в форму', () => {
  assert.ok(/prefill:\s*\{/.test(crm), 'имя, телефон и дата из заявки подставляются');
  assert.ok(/export function patientFormCard\(\{ onPickExisting, prefill/.test(registration),
    'форма умеет принимать предзаполнение');
});
