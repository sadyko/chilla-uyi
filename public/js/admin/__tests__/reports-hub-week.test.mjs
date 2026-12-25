// REPORTS_WEEK_MONDAY_V1 — «Эта неделя» в «Отчётах» — с понедельника по сегодня,
// как в CRM (CRM_PERIOD_WEEK_V1) и на дашборде врача (dash-period.js). Раньше это
// было «сегодня минус 7» включительно: в четверг 24.12.2026 — 17.12…24.12, восемь
// дней и два четверга, и итог не сходился ни с неделей CRM, ни с «7 дней» дашборда.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Модуль страницы тянет ui.js — ему нужен document при загрузке; сама проверка
// DOM не трогает.
const stub = () => ({
    style: {}, children: [], dataset: {},
    appendChild(c) { this.children.push(c); return c; },
    setAttribute() {}, addEventListener() {}, removeEventListener() {},
    content: { firstChild: null },
});
globalThis.document ??= {
    createElement: stub, createElementNS: stub, createTextNode: stub,
    head: stub(), body: stub(), documentElement: stub(),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
    querySelectorAll() { return []; },
};
globalThis.window ??= { location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} } };
globalThis.localStorage ??= window.localStorage;
globalThis.MutationObserver ??= class { observe() {} disconnect() {} };

const { __test_presetRange: presetRange } = await import('../views/reports-hub.js');

test('эта неделя: в четверг — с понедельника этой недели', () => {
    assert.deepEqual(presetRange('week', new Date(2026, 11, 24, 15, 30)), ['2026-12-21', '2026-12-24']);
});

test('эта неделя: в понедельник — один день', () => {
    assert.deepEqual(presetRange('week', new Date(2026, 11, 21, 9, 0)), ['2026-12-21', '2026-12-21']);
});

test('эта неделя: воскресенье — седьмой день начавшейся недели', () => {
    assert.deepEqual(presetRange('week', new Date(2026, 11, 27, 12, 0)), ['2026-12-21', '2026-12-27']);
});

test('эта неделя через границу месяца и года', () => {
    // Чт 31.12.2026 → пн 28.12; пт 01.01.2027 → тот же пн 28.12.2026.
    assert.deepEqual(presetRange('week', new Date(2026, 11, 31, 10, 0)), ['2026-12-28', '2026-12-31']);
    assert.deepEqual(presetRange('week', new Date(2027, 0, 1, 10, 0)), ['2026-12-28', '2027-01-01']);
});

test('сегодня и этот месяц — как прежде', () => {
    const now = new Date(2026, 11, 24, 15, 30);
    assert.deepEqual(presetRange('today', now), ['2026-12-24', '2026-12-24']);
    assert.deepEqual(presetRange('month', now), ['2026-12-01', '2026-12-24']);
});
