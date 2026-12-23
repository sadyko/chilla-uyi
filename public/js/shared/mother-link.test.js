// MOTHER_LINK_V1 — правила блока «Мать» в карточке койки.

import test from 'node:test';
import assert from 'node:assert/strict';
import { isBaby, relationshipRow, parentLinksOf, pickMother } from './mother-link.js';

const NOW = new Date(2026, 10, 6, 11, 12);   // 6 ноября 2026, местное время

test('младенец — пациент младше одного года', () => {
  assert.equal(isBaby('2026-10-06', NOW), true);
  assert.equal(isBaby('2025-11-07', NOW), true);    // день до первого дня рождения
});

test('в первый день рождения пациент уже не младенец', () => {
  assert.equal(isBaby('2025-11-06', NOW), false);
  assert.equal(isBaby('1990-03-14', NOW), false);
});

test('дата рождения с временем читается так же, как без него', () => {
  assert.equal(isBaby('2026-10-06T00:00:00Z', NOW), true);
});

test('без даты рождения, с мусором или с датой из будущего блок не показываем', () => {
  assert.equal(isBaby('', NOW), false);
  assert.equal(isBaby(null, NOW), false);
  assert.equal(isBaby('не дата', NOW), false);
  assert.equal(isBaby('2026-11-07', NOW), false);
});

// relation_type хранится как «a — это {relation_type} для b», пара — меньший id в a.
test('связь «мать ребёнка» пишется меньшим id в patient_id_a', () => {
  assert.deepEqual(relationshipRow(9, 10, 'parent'),
    { patient_id_a: 9, patient_id_b: 10, relation_type: 'child' });
  assert.deepEqual(relationshipRow(10, 9, 'parent'),
    { patient_id_a: 9, patient_id_b: 10, relation_type: 'parent' });
});

test('id сравниваются как числа, а не как текст: 9 меньше 10', () => {
  assert.deepEqual(relationshipRow('10', '9', 'parent'),
    { patient_id_a: '9', patient_id_b: '10', relation_type: 'parent' });
  assert.deepEqual(relationshipRow(100, 99, 'spouse'),
    { patient_id_a: 99, patient_id_b: 100, relation_type: 'spouse' });
});

test('связать пациента с самим собой нельзя', () => {
  assert.throws(() => relationshipRow(7, 7, 'parent'));
  assert.throws(() => relationshipRow(7, '7', 'parent'));
  assert.throws(() => relationshipRow(7, null, 'parent'));
});

test('родители пациента находятся с обеих сторон пары', () => {
  const rows = [
    { id: 1, patient_id_a: 9, patient_id_b: 10, relation_type: 'child' },    // 9 — ребёнок 10
    { id: 2, patient_id_a: 4, patient_id_b: 9, relation_type: 'parent' },    // 4 — родитель 9
    { id: 3, patient_id_a: 9, patient_id_b: 12, relation_type: 'sibling' },
    { id: 4, patient_id_a: 9, patient_id_b: 15, relation_type: 'parent' },   // 9 — родитель 15
  ];
  assert.deepEqual(parentLinksOf(rows, 9), [{ relId: 1, id: 10 }, { relId: 2, id: 4 }]);
  assert.deepEqual(parentLinksOf(rows, '9'), [{ relId: 1, id: 10 }, { relId: 2, id: 4 }]);
  assert.deepEqual(parentLinksOf(rows, 15), [{ relId: 4, id: 9 }]);
  assert.deepEqual(parentLinksOf([], 9), []);
});

test('из нескольких родителей матерью показываем женщину', () => {
  const father = { relId: 1, id: 4, gender: 'male' };
  const mother = { relId: 2, id: 10, gender: 'female' };
  assert.equal(pickMother([father, mother]), mother);
});

test('единственный родитель показывается, даже если пол не указан', () => {
  const only = { relId: 1, id: 10, gender: null };
  assert.equal(pickMother([only]), only);
  assert.equal(pickMother([]), null);
});
