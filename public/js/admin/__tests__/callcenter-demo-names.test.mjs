// EASYMED_REVIEW crm-marketing-medreps-9 — демо-данные «Колл-центра» (callcenter.js).
//
// Репозиторий публичный, и в нём только выдуманные имена в стиле «Demo Patient N».
// В демо-списке звонков (CC_CALLS) первые две строки уже были переименованы, а
// остальные десять оставались полными узбекскими именами с МРН, возрастом и
// личной заметкой — они выглядели как настоящие карточки пациентов, а экран
// «Скоро» рисует их в DOM (размыто). Операторы (CC_AGENTS) — тоже настоящие на вид
// имена. Проверяем исходник: модуль без DOM не импортируется.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const src = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin', 'views', 'callcenter.js'), 'utf8');

function block(name) {
  const i = src.indexOf('const ' + name + ' = [');
  assert.ok(i > -1, name + ' на месте');
  return src.slice(i, src.indexOf('\n];', i));
}
const calls = [...block('CC_CALLS').matchAll(/patient: \{ name: '([^']+)',\s*mrn: '[^']*', av: '([^']+)'[^}]*\}, reason[^\n]*agent: '([^']+)'[^\n]*note: '([^']*)'/g)]
  .map((m) => ({ name: m[1], av: m[2], agent: m[3], note: m[4] }));
const agents = [...block('CC_AGENTS').matchAll(/name: '([^']+)',\s*initials: '([^']+)'/g)]
  .map((m) => ({ name: m[1], initials: m[2] }));

test('crm-marketing-medreps-9: пациенты демо-звонков — только выдуманные «Demo Patient N»', () => {
  assert.equal(calls.length, 12, 'все 12 демо-звонков разобраны');
  const bad = calls.filter((c) => !/^(Testov Test|Demo Patient \d+)$/.test(c.name)).map((c) => c.name);
  assert.deepEqual(bad, [], 'имена, похожие на настоящие');
});

test('crm-marketing-medreps-9: операторы демо — «Demo Operator N»', () => {
  assert.equal(agents.length, 7);
  const bad = agents.filter((a) => !/^Demo Operator \d+$/.test(a.name)).map((a) => a.name);
  assert.deepEqual(bad, [], 'имена операторов, похожие на настоящие');
});

test('crm-marketing-medreps-9: заметки демо-звонков — без личных подробностей', () => {
  // Заметка — рабочая пометка оператора, а не рассказ о человеке и его семье.
  const bad = calls.filter((c) => /husband|wife|her |his |OB-GYN|declined|preferred/i.test(c.note)).map((c) => c.note);
  assert.deepEqual(bad, []);
});

test('crm-marketing-medreps-9: звонки по-прежнему ссылаются на существующих операторов', () => {
  const known = new Set(agents.map((a) => a.initials));
  for (const c of calls) assert.ok(c.agent === '—' || known.has(c.agent), 'нет оператора ' + c.agent);
  for (const c of calls.filter((x) => x.name.startsWith('Demo Patient'))) assert.equal(c.av, 'DP', 'инициалы ' + c.name);
});
