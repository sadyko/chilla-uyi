// DASH_PERIOD_V1 — периоды «Моего дашборда» врача: Сегодня / Эта неделя /
// Этот месяц / Всё / Свой период. Календарные границы, не скользящие окна
// (CRM_PERIOD_WEEK_V1: «неделя» начинается в понедельник, а не 168 часов назад).
import test from 'node:test';
import assert from 'node:assert/strict';
import { dashPeriodRange, dashPeriodMonths, dashPeriodLabel } from '../views/dash-period.js';

// Четверг, 24 сентября 2026, 15:30 местного времени.
const NOW = new Date(2026, 8, 24, 15, 30, 0);
const iso = (y, m, d, hh = 0, mm = 0, ss = 0, ms = 0) => new Date(y, m, d, hh, mm, ss, ms).toISOString();

test('сегодня: с местной полуночи до текущего момента', () => {
  const r = dashPeriodRange('today', { now: NOW });
  assert.equal(r.startIso, iso(2026, 8, 24));
  assert.equal(r.endIso, NOW.toISOString());
});

test('эта неделя: с понедельника текущей недели', () => {
  const r = dashPeriodRange('week', { now: NOW });
  assert.equal(r.startIso, iso(2026, 8, 21), 'четверг 24.09 → понедельник 21.09');
});

test('эта неделя: воскресенье принадлежит НАЧАВШЕЙСЯ неделе, не следующей', () => {
  const sunday = new Date(2026, 8, 27, 12, 0, 0);
  const r = dashPeriodRange('week', { now: sunday });
  assert.equal(r.startIso, iso(2026, 8, 21));
});

test('этот месяц: с первого числа', () => {
  const r = dashPeriodRange('month', { now: NOW });
  assert.equal(r.startIso, iso(2026, 8, 1));
});

test('всё: от 2000 года', () => {
  const r = dashPeriodRange('all', { now: NOW });
  assert.ok(r.startIso < '2001-01-01');
  assert.equal(r.endIso, NOW.toISOString());
});

test('свой период: от полуночи «с» до конца дня «по» включительно', () => {
  const r = dashPeriodRange('custom', { now: NOW, from: '2026-09-01', to: '2026-09-10' });
  assert.equal(r.startIso, iso(2026, 8, 1));
  assert.equal(r.endIso, iso(2026, 8, 10, 23, 59, 59, 999));
});

test('свой период: без «по» — до текущего момента, без «с» — от 2000 года', () => {
  const open = dashPeriodRange('custom', { now: NOW, from: '2026-09-01', to: '' });
  assert.equal(open.endIso, NOW.toISOString());
  const wide = dashPeriodRange('custom', { now: NOW, from: '', to: '2026-09-10' });
  assert.ok(wide.startIso < '2001-01-01');
});

test('свой период: перепутанные даты меняются местами, а не дают пустую выборку', () => {
  const r = dashPeriodRange('custom', { now: NOW, from: '2026-09-10', to: '2026-09-01' });
  assert.equal(r.startIso, iso(2026, 8, 1));
  assert.equal(r.endIso, iso(2026, 8, 10, 23, 59, 59, 999));
});

// ---- доля фиксированной части оклада (в месяцах) ----

test('оклад: сегодня — 1/30 месяца', () => {
  assert.equal(dashPeriodMonths('today', { now: NOW }), 1 / 30);
});

test('оклад: эта неделя — прошедшие дни недели / 30 (чт → 4 дня)', () => {
  assert.equal(dashPeriodMonths('week', { now: NOW }), 4 / 30);
});

test('оклад: этот месяц — прошедшие дни месяца / 30 (24-е → 24 дня)', () => {
  assert.equal(dashPeriodMonths('month', { now: NOW }), 24 / 30);
});

test('оклад: свой период — длина диапазона в днях / 30, включая оба конца', () => {
  assert.equal(dashPeriodMonths('custom', { now: NOW, from: '2026-09-01', to: '2026-09-10' }), 10 / 30);
});

test('оклад: всё — прежний потолок в 12 месяцев', () => {
  assert.equal(dashPeriodMonths('all', { now: NOW }), 12);
});

// ---- подпись на карточках ----

test('подписи периодов человеческие, свой период называет даты', () => {
  assert.equal(dashPeriodLabel('today', {}), 'сегодня');
  assert.equal(dashPeriodLabel('week', {}), 'эта неделя');
  assert.equal(dashPeriodLabel('month', {}), 'этот месяц');
  assert.equal(dashPeriodLabel('all', {}), 'всё время');
  assert.equal(dashPeriodLabel('custom', { from: '2026-09-01', to: '2026-09-10' }), 'период 01.09—10.09');
  assert.equal(dashPeriodLabel('custom', { from: '', to: '' }), 'свой период');
});
