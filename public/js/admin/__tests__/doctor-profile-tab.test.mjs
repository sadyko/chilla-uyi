// DOCTOR_PROFILE_TAB_V1 — «Мой профиль» в кабинете врача не предлагается, пока за ним
// ничего нет.
//
// Вкладка открывала редактор публичной анкеты врача для Symptex (doctor-profile.js).
// В этой программе у неё нет ни одной опоры: анкета читает колонки users, которых нет
// в базе (400 «unknown column» — форма пустая), фото уходит в корзину 'doctor-photos',
// которой нет в /api/storage (400), «Сохранить» зовёт RPC update_my_doctor_profile,
// которого нет на сервере (501 — тост «RPC not implemented»), справочники берутся у
// шлюза /api/v1, которого тоже нет. Врач на сайте клиники ведётся в «Веб-сайт → Врачи».
// Правило теста: вкладку можно вернуть только вместе с RPC и корзиной.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const CONSULTATION = read('public', 'js', 'admin', 'views', 'consultation.js');
const RPC_INDEX = read('server', 'services', 'rpc', 'index.js');
const STORAGE = read('server', 'routes', 'storage.js');

function topTabs(src) {
  return [...src.matchAll(/topTab\('([\w-]+)',/g)].map((m) => m[1]);
}

test('«Мой профиль» есть в кабинете, только если сервер умеет его сохранить', () => {
  const offered = topTabs(CONSULTATION).includes('profile') || /renderDoctorProfile\(/.test(CONSULTATION);
  const hasRpc = /['"]update_my_doctor_profile['"]/.test(RPC_INDEX);
  const hasBucket = /['"]doctor-photos['"]/.test(STORAGE);
  assert.ok(!offered || (hasRpc && hasBucket),
    `вкладка предложена, а опоры нет: RPC update_my_doctor_profile ${hasRpc ? 'есть' : 'нет'}, корзина doctor-photos ${hasBucket ? 'есть' : 'нет'}`);
});

test('кабинет врача: вкладки «Мои приёмы», «Стационар», «Дашборд»', () => {
  assert.deepEqual(topTabs(CONSULTATION), ['appointments', 'inpatients', 'dashboard']);
  assert.ok(!/from '\.\/doctor-profile\.js/.test(CONSULTATION), 'редактор анкеты больше не подключается');
});
