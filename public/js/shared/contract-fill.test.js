// PATIENT_CONTRACTS_V1 — в договор подставляются срок оказания услуг и стоимость.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildContractHtml } from './contract-print.js';

const text = (html) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<script[\s\S]*?<\/script>/g, '')
  .replace(/<\/?(?:span|b)(?=[\s>])[^>]*>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const PATIENT = { full_name: 'Алиева Мадина Рустамовна', passport_number: 'AB1234567', passport_issued_by: 'ИИБ Юнусабадского района', address: 'г. Ташкент', national_id: '31234567890123', phone: '+998 90 000 00 11' };

test('срок оказания услуг — датами словами, как дата договора', () => {
  const t = text(buildContractHtml({ patient: PATIENT, date: '2026-11-16', period: { from: '2026-11-16', to: '2026-12-05' } }));
  assert.ok(t.includes('Предварительный срок оказания Услуг с «16» ноября 2026г. по «05» декабря 2026г.'), t.slice(t.indexOf('Предварительный'), t.indexOf('Предварительный') + 120));
});

test('стоимость — цифрами и прописью', () => {
  const t = text(buildContractHtml({ patient: PATIENT, date: '2026-11-16', amount: 1500000 }));
  assert.ok(t.includes('определена Сторонами в размере 1 500 000 (один миллион пятьсот тысяч) сум с учетом НДС.'), t.slice(t.indexOf('определена'), t.indexOf('определена') + 140));
  assert.ok(text(buildContractHtml({ patient: PATIENT, date: '2026-11-16', amount: '250000' })).includes('250 000 (двести пятьдесят тысяч) сум'));
});

test('без срока и стоимости — линии для руки, как и раньше', () => {
  const t = text(buildContractHtml({ patient: PATIENT, date: '2026-11-16' }));
  assert.match(t, /Предварительный срок оказания Услуг с «» 2026г\. по «»2026г\./);
  assert.match(t, /определена Сторонами в размере сум с учетом НДС\./);
  // Половина срока — вторая половина остаётся линией.
  const half = text(buildContractHtml({ patient: PATIENT, date: '2026-11-16', period: { from: '2026-11-16' } }));
  assert.ok(half.includes('с «16» ноября 2026г. по «»2026г.'), half.slice(half.indexOf('Предварительный'), half.indexOf('Предварительный') + 120));
  // Ноль — это стоимость, а не «не указано».
  assert.ok(text(buildContractHtml({ patient: PATIENT, date: '2026-11-16', amount: 0 })).includes('в размере 0 (ноль) сум'));
});

test('подставленные срок и стоимость помечены для проверки', () => {
  const html = buildContractHtml({ patient: PATIENT, date: '2026-11-16', period: { from: '2026-11-16', to: '2026-12-05' }, amount: 1500000 });
  assert.ok((html.match(/class="fill"/g) || []).length >= 11, 'восемь полей пациента, две даты срока, стоимость');
});
