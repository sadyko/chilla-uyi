// DEPOSIT_VISIBLE_V1 — чип «ДЕПОЗИТЫ» не имеет права показать ноль в день,
// когда касса брала предоплаты.
//
// Живой случай: кассир завёл депозит на 1 000 000, тут же его принял — и чип
// показал «0». Деньги лежали на балансе пациента, счёт DEP-26-00005 был
// оплачен, а на экране кассы депозита будто не существовало: чип считал только
// статус pending, а приём деньгами из этого статуса выводит.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { depositChipAgg, sameLocalDay, CHIP_NOTE } from '../views/deposit-chip.js';

const NOW = new Date('2026-08-28T15:00:00+05:00');
const dep = (o) => ({ amount: 0, status: 'pending', created_at: '2026-08-28T10:00:00Z', ...o });

test('есть ждущие приёма — чип показывает очередь кассира', () => {
    const a = depositChipAgg([
        dep({ status: 'pending', amount: 500000 }),
        dep({ status: 'pending', amount: 300000 }),
        dep({ status: 'received', amount: 900000, received_at: '2026-08-28T10:52:27Z' }),
    ], NOW);
    assert.equal(a.kind, 'pending');
    assert.equal(a.n, 2);
    assert.equal(a.sum, 800000, 'принятый в очередь не входит');
});

test('очередь пуста — чип показывает принятое сегодня, а не ноль', () => {
    const a = depositChipAgg([
        dep({ status: 'received', amount: 1000000, received_at: '2026-08-28T10:52:27Z' }),
    ], NOW);
    assert.equal(a.kind, 'today');
    assert.equal(a.n, 1);
    assert.equal(a.sum, 1000000, 'ровно тот случай, из-за которого чип врал нулём');
});

test('вчерашние принятые в сегодняшний чип не попадают', () => {
    const a = depositChipAgg([
        dep({ status: 'received', amount: 750000, received_at: '2026-08-19T10:18:34Z' }),
    ], NOW);
    assert.equal(a.kind, 'today');
    assert.equal(a.n, 0);
    assert.equal(a.sum, 0);
});

test('возвращённые и отменённые не считаются ни там, ни там', () => {
    const a = depositChipAgg([
        dep({ status: 'refunded',  amount: 1080000, received_at: '2026-08-28T10:47:08Z' }),
        dep({ status: 'cancelled', amount: 4500000 }),
    ], NOW);
    assert.equal(a.n, 0, 'деньги вернули или депозит отменили — считать нечего');
    assert.equal(a.sum, 0);
});

test('у старой строки нет received_at — судим по дате заведения', () => {
    const a = depositChipAgg([
        dep({ status: 'received', amount: 200000, created_at: '2026-08-28T09:00:00Z', received_at: null }),
    ], NOW);
    assert.equal(a.n, 1);
    assert.equal(a.sum, 200000);
});

test('пусто и мусор не роняют чип', () => {
    for (const bad of [null, undefined, [], [null], 'нет']) {
        const a = depositChipAgg(bad, NOW);
        assert.equal(a.n, 0);
        assert.equal(a.sum, 0);
    }
});

test('у каждого исхода есть подпись — число нельзя прочитать неправильно', () => {
    for (const kind of ['pending', 'today']) assert.ok(CHIP_NOTE[kind], kind);
});

test('день считаем по местному времени, а не срезом UTC-строки', () => {
    // 28.08 20:30 в Ташкенте (UTC+5) — это 15:30Z того же дня.
    assert.equal(sameLocalDay('2026-08-28T15:30:00Z', NOW), true);
    assert.equal(sameLocalDay('2026-08-27T23:59:00+05:00', NOW), false);
    assert.equal(sameLocalDay(null, NOW), false);
    assert.equal(sameLocalDay('не дата', NOW), false);
});
