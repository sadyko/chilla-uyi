// public/js/admin/__tests__/baby-vitals-view.test.mjs
// BABY_VITALS_V1 — карточка «Витальные показатели ребёнка»: статические проверки.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const view = read('public', 'js', 'admin', 'views', 'baby-vitals.js');
const css = read('public', 'css', 'admin-views.css');

test('карточка экспортирует babyVitalsCard', () => {
  assert.match(view, /export function babyVitalsCard\(d, ctx\)/);
});

test('карточка пишет клетку листа через сервер и ничего не привязывает', () => {
  assert.match(view, /'save_baby_vitals'/);
  assert.doesNotMatch(view, /set_admission_baby/);
});

test('арифметика листа — из общего модуля, граница «младенец» — та же, что у блока «Мать»', () => {
  assert.match(view, /from '\.\.\/\.\.\/shared\/baby-sheet\.js\?v=bv1'/);
  assert.match(view, /import \{ isBaby \} from '\.\.\/\.\.\/shared\/mother-link\.js'/);
  // ADULT_VITALS_V1 — лист теперь у взрослых: младенцу (младше года) не показывается.
  assert.match(view, /if \(isBaby\(dob\)\) return null;/);
});

test('каждая русская строка карточки есть в словаре на трёх языках', () => {
  const code = view
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').map((line) => line.replace(/^\s*\/\/.*$/, '').replace(/\s\/\/ .*$/, '')).join('\n');
  const literals = [...code.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)]
    .map((m) => m[1].trim()).filter((s) => /[А-Яа-яЁё]/.test(s));
  assert.ok(literals.length > 20, 'строки не извлеклись: ' + literals.length);
  for (const s of new Set(literals)) {
    const e = STRINGS[s];
    assert.ok(e && e.ru && e.en && e.uz, 'нет перевода: ' + s);
  }
});

test('сообщения проходят через tr(): toast сам не переводит', () => {
  const toasts = [...view.matchAll(/toast\(([^\n]*)/g)].map((m) => m[1]);
  assert.ok(toasts.length >= 5, 'toast-вызовов: ' + toasts.length);
  for (const t of toasts) assert.match(t, /^(tr|fmt)\(/, 'toast без перевода: ' + t);
});

test('стили листа есть в CSS, стилей снятого выбора ребёнка — нет', () => {
  for (const cls of ['ahx__sheet-wrap', 'ahx__sheet', 'ahx__sheet-k', 'ahx__sheet-c', 'ahx__sheet-n',
    'ahx__sheet-tools', 'ahx__pager', 'ahx__form-grid--sheet']) {
    assert.ok(css.includes('.' + cls), 'нет стиля .' + cls);
  }
  assert.ok(!css.includes('.ahx__pick'), 'остался стиль .ahx__pick');
});
