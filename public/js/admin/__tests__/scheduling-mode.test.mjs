// EMP_SCHED_MODE_V1 — «по записи» или «живая очередь».

import { test } from 'node:test';
import assert from 'node:assert';
import { isLiveQueue, schedulingMode, schedulingLabel, SCHEDULABLE, LIVE_QUEUE } from '../../shared/scheduling-mode.js';

const doc = (o = {}) => ({ is_doctor: true, ...o });

test('живая очередь распознаётся', () => {
  assert.strictEqual(isLiveQueue(doc({ scheduling_mode: 'live_queue' })), true);
  assert.strictEqual(schedulingMode(doc({ scheduling_mode: 'live_queue' })), LIVE_QUEUE);
});

// Главное правило: пустое поле — это «по записи». У большинства врачей оно
// никогда не заполнялось, и обратное умолчание оставило бы полклиники без
// расписания.
test('незаполненный режим значит «по записи»', () => {
  for (const m of [null, undefined, '', 'непонятно', 0]) {
    assert.strictEqual(isLiveQueue(doc({ scheduling_mode: m })), false, JSON.stringify(m));
    assert.strictEqual(schedulingMode(doc({ scheduling_mode: m })), SCHEDULABLE, JSON.stringify(m));
  }
  assert.strictEqual(isLiveQueue(null), false);
});

test('подпись врача читается человеком', () => {
  assert.strictEqual(schedulingLabel(doc({ scheduling_mode: 'live_queue' })), 'Живая очередь');
  assert.strictEqual(schedulingLabel(doc()), 'По записи');
});

// К кассиру и администратору «приём услуг» не относится: подпись в их строке
// утверждала бы то, чего нет.
test('не врачу подпись не даётся', () => {
  assert.strictEqual(schedulingLabel({ is_doctor: false, role: 'cashier' }), '');
  assert.strictEqual(schedulingLabel({ is_doctor: false, scheduling_mode: 'live_queue' }), '',
    'даже если поле почему-то заполнено');
  assert.strictEqual(schedulingLabel(null), '');
});

test('врач по staff_type тоже считается врачом', () => {
  assert.strictEqual(schedulingLabel({ staff_type: 'doctor' }), 'По записи');
});
