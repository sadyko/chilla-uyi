import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { t, pickContent, langUrl, otherLangs } from './i18n.js';

test('t: все три языка отвечают на каждый ключ формы', () => {
  for (const lang of ['uz', 'ru', 'en']) {
    for (const key of ['form.name', 'form.phone', 'form.submit', 'cta.book', 'nav.doctors']) {
      const v = t(lang, key);
      assert.ok(v && v !== key, `${lang}:${key} должен быть переведён`);
    }
  }
});

test('t: неизвестный ключ возвращает сам ключ, не падает', () => {
  assert.equal(t('uz', 'no.such.key'), 'no.such.key');
});

test('pickContent: цепочка фолбэков и устойчивость к мусору', () => {
  const json = JSON.stringify({ ru: { name: 'Хирургия', body: 'Т' }, uz: { name: 'Jarrohlik' } });
  assert.equal(pickContent(json, 'uz').name, 'Jarrohlik');
  assert.equal(pickContent(json, 'uz').body, 'Т', 'недостающее поле берётся из другого языка');
  assert.equal(pickContent(json, 'en').name, 'Jarrohlik', 'en падает на uz');
  assert.deepEqual(pickContent('not json', 'uz'), {});
  assert.deepEqual(pickContent(null, 'uz'), {});
});

test('langUrl и otherLangs', () => {
  assert.equal(langUrl('ru', '/uz/doctors/aliev'), '/ru/doctors/aliev');
  assert.deepEqual(otherLangs('uz'), ['ru', 'en']);
});

// EASYMED_REVIEW public-site-4 — узбекский словарь сайта (язык по умолчанию)
// писал oʻ/gʻ прямым апострофом (Bo'limlar, so'm) и один раз U+2019 (Ko’p),
// а подписи каркаса в layout.js — через ʻ (U+02BB): на одной странице две
// орфографии. Правило проекта — только ʻ (U+02BB) и ʼ (U+02BC).
test('uz: oʻ/gʻ пишутся через ʻ (U+02BB), не через прямой апостроф или U+2019', () => {
  const src = fs.readFileSync(new URL('./i18n.js', import.meta.url), 'utf8');
  const lines = src.split('\n');
  const from = lines.indexOf('  uz: {');
  const to = lines.indexOf('  ru: {');
  assert.ok(from > 0 && to > from, 'блок uz найден');
  const bad = lines.slice(from, to)
    .map((line, i) => ({ n: from + i + 1, line: line.trim() }))
    .filter(({ line }) => /[A-Za-z]['\u2019][A-Za-z]/.test(line));
  assert.deepEqual(bad, [], 'строки uz с прямым апострофом или U+2019');

  assert.equal(t('uz', 'nav.departments'), 'Boʻlimlar');
  assert.equal(t('uz', 'cta.call'), 'Qoʻngʻiroq qilish');
  assert.equal(t('uz', 'price.currency'), 'soʻm');
  assert.equal(t('uz', 'section.faq'), 'Koʻp beriladigan savollar');
});

// EASYMED_REVIEW public-site-8 — Express монтирует /en без учёта регистра, и
// редирект с выключенного языка получает /EN/doctors как есть. Регистро-
// зависимый langUrl не узнавал приставку и возвращал путь без изменений —
// бесконечный 302 на самого себя.
test('langUrl: приставка языка в любом регистре заменяется', () => {
  assert.equal(langUrl('uz', '/EN/doctors'), '/uz/doctors');
  assert.equal(langUrl('uz', '/En/'), '/uz/');
  assert.equal(langUrl('ru', '/UZ'), '/ru');
  assert.equal(langUrl('uz', '/english/x'), '/english/x', 'не приставка языка — путь не трогаем');
});
