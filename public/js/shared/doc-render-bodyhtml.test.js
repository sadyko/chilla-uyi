// EASYMED_REVIEW clinical-documents-funds-1 — бланк печатает переданное, а не образец.
//
// buildSheetHtml сначала спрашивал оформленный вариант и только потом смотрел на bodyHtml.
// Для заключения без data вариант рисовал ОБРАЗЕЦ из настроек и возвращал его — тело,
// которое передала карта пациента (заключение из подписанной истории, когда строки
// visit_documents нет), выбрасывалось. Пациент получал «Тестов Тест Тестович», I10 и
// Эналаприл. То же у диагностики: пустые «Описание» и «Заключение» подменяли весь бланк
// образцом МРТ на «Примеров Пример Примерович».
//
// Образец остаётся ТОЛЬКО для предпросмотра настроек: там данных нет совсем.

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSheetHtml } from './doc-render.js';

const S = { clinicName: 'Тестовая клиника', accent: '#0e6e5e', ink: '#16323f', variant: {} };
const withVariant = (type, v) => ({ ...S, variant: { [type]: v } });

// Тело, которое собирает printWsDoc (patient-card.js) — имена выдуманные.
const BODY = '<h3>Заключение врача</h3><div>Выдуманова Дилноза · MRN-77</div><div>REAL-BODY: жалобы на кашель</div>';

for (const [label, s] of [['вариант по умолчанию', S], ['classic', withVariant('conclusion', 'classic')], ['compact', withVariant('conclusion', 'compact')]]) {
    test(`заключение с bodyHtml (${label}) печатает переданное тело, а не образец`, () => {
        const html = buildSheetHtml({ type: 'conclusion', s, title: 'Заключение приёма', bodyHtml: BODY });
        assert.match(html, /REAL-BODY: жалобы на кашель/, 'тело вызывающего на бланке');
        assert.match(html, /Выдуманова Дилноза/);
        assert.doesNotMatch(html, /Тестов Тест Тестович/, 'пациент из образца на бланке');
        assert.doesNotMatch(html, /Артериальная гипертензия/, 'диагноз из образца на бланке');
        assert.doesNotMatch(html, /Эналаприл|Индапамид/, 'рецепт из образца на бланке');
    });
}

test('диагностика с пустыми «Описание» и «Заключение» печатает пациента, а не образец МРТ', () => {
    for (const v of ['classic', 'compact']) {
        const html = buildSheetHtml({ type: 'diag', s: withVariant('diag', v), data: {
            patientName: 'Выдуманов Шерзод', mrn: 'MRN-78', dob: '01.02.1990', sex: 'Мужской',
            radiologist: 'Врач Лучевой', description: '', conclusion: '', images: [],
        } });
        assert.match(html, /Выдуманов Шерзод/, v + ': пациент на бланке');
        assert.doesNotMatch(html, /Примеров Пример Примерович/, v + ': пациент из образца');
        assert.doesNotMatch(html, /МРТ головного мозга/, v + ': исследование из образца');
    }
});

test('диагностика только со снимками — тоже не образец', () => {
    const html = buildSheetHtml({ type: 'diag', s: S, data: { description: '', conclusion: '', images: ['/api/storage/clinic-docs/x.png'] } });
    assert.match(html, /clinic-docs\/x\.png/);
    assert.doesNotMatch(html, /Примеров Пример Примерович/);
});

test('предпросмотр настроек (данных нет вовсе) по-прежнему рисует образец', () => {
    assert.match(buildSheetHtml({ type: 'conclusion', s: S }), /Тестов Тест Тестович/);
    assert.match(buildSheetHtml({ type: 'diag', s: S }), /Примеров Пример Примерович/);
    assert.match(buildSheetHtml({ type: 'diag', s: S, data: {} }), /Примеров Пример Примерович/);
});
