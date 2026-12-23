// REPORT_ACCESS_V1 — дашборд не ведёт в чужие разделы и не рисует денег без «Отчётов».
//
// Сервер (server/services/rpc/report-access.js) уже не отдаёт денежные поля роли
// без «Отчётов» и помечает сводку finance:false. Здесь — что экран это уважает:
// без денег он рисует только счётчики и «Операционное состояние», а плитка ведёт
// в раздел, лишь если роль может его открыть. Закрепление по исходнику, как у
// остальных тестов экранов: dashboard.js импортирует ui.js, который трогает
// `document` при импорте (см. sales-kpi-view.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const src = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin', 'views', 'dashboard.js'), 'utf8');

function body(name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start > -1, `нет функции ${name}`);
  const next = src.indexOf('\nfunction ', start + 1);
  return src.slice(start, next === -1 ? undefined : next);
}

test('плитки ведут только в разрешённые роли разделы', () => {
  assert.match(src, /import \{ isRouteAllowed \} from '\.\.\/permissions\.js/);
  assert.match(src, /const go = \(route\) => \(isRouteAllowed\(route\) \? \(\) => refs\.onNavigate && refs\.onNavigate\(route\) : null\);/);
});

test('сводка без денег рисуется своим путём', () => {
  assert.match(body('paint'), /if \(d\.finance === false\) return paintWithoutMoney\(d\);/);
});

test('путь без денег не трогает денежные поля', () => {
  const b = body('paintWithoutMoney');
  for (const money of ['revenue', 'avg_check', 'paid_invoices', 'produced', 'outstanding', 'doctors', 'top_services', 'methods', 'aging', 'by_group', 'trendChart']) {
    assert.equal(b.includes(money), false, `paintWithoutMoney не должна касаться ${money}`);
  }
  assert.match(b, /opsBlock\(d\.operations \|\| \{\}\)/, '«Операционное состояние» остаётся');
  assert.match(b, /patientsBlock\(c, p, d\)/, 'блок «Пациенты» остаётся');
  assert.match(b, /«Отчёты»/, 'подсказка, где деньги');
});
