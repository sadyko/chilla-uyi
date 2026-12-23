// CRM_HELPERS_DEFINED_V1 — помощники экрана «Заявки» обязаны существовать.
//
// 2026-10-10 правка, заменявшая тело patientRegistrationModal, нашла свой якорь
// (три строки «overlay / close / backdrop») не там: такие же стоят в начале
// reserveNumberModal. Замена съела всё между ними — хвост брони, listTable,
// openServicesFor, convertPopup и заголовок самой регистрации. Файл при этом
// разбирался без ошибок, а падало только по клику: ReferenceError на
// «Записать на дату» для нового звонящего, на виде «Список» и на конверсии.
// Две недели этого никто не видел — проверка «файл парсится» такое не ловит.
//
// Импортировать crm.js без DOM нельзя, поэтому проверяем исходник, как
// clinic-after-login.test.mjs проверяет admin.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const src = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin', 'views', 'crm.js'), 'utf8');

const defined = (name) => new RegExp(`(?:^|\\n)\\s*(?:async\\s+)?function\\s+${name}\\s*\\(`).test(src);
const called = (name) => new RegExp(`(?<![\\w.])${name}\\s*\\(`).test(src.replace(new RegExp(`function\\s+${name}\\s*\\(`, 'g'), ''));

for (const name of ['patientRegistrationModal', 'reserveNumberModal', 'listTable', 'convertPopup', 'openServicesFor', 'requestModal']) {
  test(`${name}: если вызывается — то и определена`, () => {
    if (called(name)) assert.ok(defined(name), `crm.js вызывает ${name}(), но не определяет её`);
  });
}

test('«Записать на дату» без пациента ведёт в регистрацию, а после неё — в лист дат', () => {
  const i = src.indexOf('CRM_REG_BEFORE_SCHEDULE_V1 — сначала карта пациента');
  assert.ok(i > -1, 'ветка регистрации перед записью на дату на месте');
  const flow = src.slice(i, i + 2500);
  assert.match(flow, /patientRegistrationModal\(/);
  assert.match(flow, /onCreated:[\s\S]*openScheduleSheet\(\)/);
  assert.ok(defined('patientRegistrationModal'));
});

test('в reserveNumberModal — её собственное тело, а не чужое', () => {
  const start = src.search(/function\s+reserveNumberModal\s*\(/);
  const next = src.slice(start + 1).search(/\n    (?:async\s+)?function\s+\w+\s*\(/);
  const body = src.slice(start, start + 1 + next);
  assert.match(body, /reserve_queue_number/, 'бронь вызывает свой RPC');
  assert.doesNotMatch(body, /patientFormCard\(/, 'форма регистрации пациента сюда не относится');
});
