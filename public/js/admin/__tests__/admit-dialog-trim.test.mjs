// public/js/admin/__tests__/admit-dialog-trim.test.mjs
// ADMIT_DIALOG_TRIM_V1 — окно «Госпитализировать пациента» спрашивает только
// пациента, врача и плательщика.
//
// Решение клиники (2026-11-06): профиль лечения, основную жалобу, диагноз при
// поступлении и «Занимает всю палату» из окна убрать. Тест держит именно это:
// поля не должны вернуться в окно незаметно, а запрос — молча слать за них
// значения, которых человек не выбирал.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const beds = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin', 'views', 'ward-beds.js'), 'utf8');
const start = beds.indexOf('function admitModal(');
// Без комментариев: пояснение в коде само называет убранные поля по именам.
const dialog = beds.slice(start, beds.indexOf('\n}\n', start))
  .split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');

test('окно госпитализации найдено', () => {
  assert.ok(start >= 0 && dialog.includes("modal('Госпитализировать пациента'"));
});

test('в окне остались пациент, врач и плательщик', () => {
  for (const label of ["field('Пациент'", "field('Лечащий врач'", "field('Плательщик'"]) {
    assert.ok(dialog.includes(label), 'нет поля: ' + label);
  }
});

test('профиля лечения, жалобы, диагноза и «всей палаты» в окне нет', () => {
  for (const gone of ['Профиль лечения', "field('Основная жалоба'", "field('Диагноз при поступлении'", 'Занимает всю палату']) {
    assert.ok(!dialog.includes(gone), 'поле вернулось: ' + gone);
  }
});

test('запрос не шлёт значений за убранные поля — их ставит сервер', () => {
  const call = dialog.slice(dialog.indexOf("supabase.rpc('admit_patient'"));
  const args = call.slice(0, call.indexOf('});'));
  for (const key of ['pathway:', 'chief_complaint:', 'admission_diagnosis:', 'whole_ward:']) {
    assert.ok(!args.includes(key), 'запрос всё ещё шлёт ' + key);
  }
  for (const key of ['patient_id:', 'bed_id:', 'doctor_id:', 'payer_id:']) {
    assert.ok(args.includes(key), 'запрос потерял ' + key);
  }
});
