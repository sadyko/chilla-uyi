// DEPOSIT_ACCESS_V1 — депозит видят касса, регистратура и админ (server/services/
// rpc/deposits.js). Медсестре и врачу сервер отказывает, а карточка показывала
// на месте отказа «Депозит: 0 сум · нет предоплаты» — неправду: предоплата могла
// лежать. Теперь отказ — это «—», а не ноль, и кнопки «Внести депозит» нет.
// Проверка по исходнику: patient-card.js импортирует ui.js, а тот трогает document.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const src = readFileSync(path.join(root, 'public', 'js', 'admin', 'views', 'patient-card.js'), 'utf8');

test('ошибка RPC сохраняет код сервера', () => {
  assert.match(src, /async function rpcDeposits[\s\S]{0,300}err\.code = error\.code/);
});

test('отказ сервера помечается, а не превращается в ноль', () => {
  assert.match(src, /depBal = \{ balance: 0, rows: \[\], forbidden: isForbidden\(e\) \}/);
  assert.match(src, /const isForbidden = \(e\) => !!\(e && e\.code === 'forbidden'\)/);
});

test('шапка и сводка показывают «—» при отказе', () => {
  assert.match(src, /depHidden \? '—'/);
  assert.ok((src.match(/depHidden \? '—'/g) || []).length >= 2, 'и в шапке, и в сводке');
  assert.match(src, /'видят касса и регистратура'/);
});

test('в «Балансе счёта» без доступа нет суммы и кнопки «Внести депозит»', () => {
  assert.match(src, /depForbidden \? \[\] : \[depBtn\]/);
});

test('после отказа карточка перерисовывается, а не висит на «…»', () => {
  // DEPOSIT_REFRESH_V1 — ответ, начатый до reload(), отбрасывается (строка-сторож перед присвоением).
  assert.match(src, /\.catch\(\(e\) => \{\s*(?:if \(gen !== depBalGen\) return;[^\n]*\s*)?depBal = \{ balance: 0, rows: \[\], forbidden: isForbidden\(e\) \};\s*depBalBusy = false;\s*if \(patient\) \{ paintHeader\(\); paintBody\(\); \}/);
});
