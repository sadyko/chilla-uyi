// ACT_SIGN_PER_SERVICE_V1 + ACT_QUEUE_V1 — печатная форма акта.
//
// Акт — расчётный документ: по нему организация платит, и его подписывают
// живые люди. Проверяем не «функция вернула строку», а конкретные вещи на
// бумаге, каждая из которых была сломана или отсутствовала.

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSheetHtml } from './doc-render.js';

const S = {
  clinicName: 'NOVOMEDICS', address: 'Jizzax', phone: '+998 78 771 73 73',
  email: 'hello@easy-med.uz', accent: '#0e6e5e', ink: '#16323f', variant: {},
};

function act(extra = {}) {
  return buildSheetHtml({ type: 'act', s: S, idLine: 'АКТ INV-26-02741', data: {
    title: 'Акт оказанных медицинских услуг',
    docNo: 'АКТ INV-26-02741',
    issueDate: 'Дата 05.09.2026',
    coverage: 'По договору',
    patient: [['ФИО', 'Dilshod Dilshod'], ['Карта №', 'P-26-69933']],
    payer: [['Организация', '"Cenergo" ООО'], ['Покрытие', '100% от суммы акта']],
    items: [
      { name: 'CA 15-3 (Онкомаркер)', qty: 1, price: 80000 },
      { name: 'Консультация ЛОРа', qty: 1, price: 100000 },
    ],
    ...extra,
  } });
}

const QUEUE = [
  { service: 'CA 15-3 (Онкомаркер)', label: 'Лаборатория', number: 12, key: 'lab:2026-09-05' },
  { service: 'Консультация ЛОРа', label: 'Лекарев Намунбек', number: 7, key: 'doc:19:2026-09-05' },
];

test('у каждой услуги своё место для подписи', () => {
  const html = act();
  const lines = (html.match(/border-bottom:1px solid #b6c0c7/g) || []).length;
  assert.equal(lines, 2, 'две услуги — две строки для подписи');
  assert.ok(html.includes('>Подпись<'), 'столбец назван');
});

test('печатной галочки в акте больше нет', () => {
  // ☐ подтверждала получение услуги ничем: поставить её мог кто угодно.
  assert.equal(act().includes('☐'), false);
});

test('сетка строки совпадает с сеткой шапки', () => {
  // Разойдись они — подпись встала бы под столбцом «Сумма».
  const html = act();
  assert.equal((html.match(/2\.8fr 0\.6fr 1fr 0\.7fr 1fr 1\.2fr/g) || []).length, 3,
    'шапка + две строки услуг');
  assert.equal((html.match(/1\.1fr 0\.5fr/g) || []).length, 0, 'старая узкая колонка ушла');
});

test('подписи страховой в акте нет', () => {
  // Графа не заполнялась никогда: страховая закрывает расчёт по договору и к
  // бумаге в руках пациента не подходит.
  assert.equal(act().includes('Представитель страховой'), false,
    'в том числе и в комментариях: исходник документа уходит вместе с ним');
});

test('пациент, врач и печать остались', () => {
  const html = act();
  for (const part of ['>Пациент<', '>Врач<', 'М.П.']) {
    assert.ok(html.includes(part), 'пропало: ' + part);
  }
});

// ACT_NO_DATE_LINE_V1 — графа убрана НАМЕРЕННО: дата акта уже стоит в шапке
// документа, и вторая, вписанная от руки, лишь спорит с ней.
test('графы «Дата» под подписями больше нет', () => {
  assert.equal(act().includes('>Дата<'), false);
});

// Место печати ставят не глядя, по привычке — оно должно остаться там же, где
// было, а не переехать влево на освободившееся место.
test('«М.П.» осталось в правой половине строки', () => {
  const html = act();
  const seal = html.indexOf('М.П.');
  assert.ok(seal > 0, 'печать на месте');
  const rowStart = html.lastIndexOf('margin-top:16px', seal);
  assert.ok(rowStart > 0, 'строка с печатью найдена');
  // Между началом строки и «М.П.» обязан остаться пустой блок-половина:
  // без него печать съедет влево, на освободившееся от даты место.
  assert.match(html.slice(rowStart, seal), /flex:1;"><\/div>/,
    'слева должна остаться пустая половина строки');
});

test('номера очереди печатаются на акте', () => {
  // Организация покрывает всё → счёта пациенту нет, и акт — единственная
  // бумага, с которой он идёт к кабинету.
  const html = act({ queue: QUEUE });
  assert.ok(html.includes('Номера очереди') || html.includes('Номер очереди'));
  assert.ok(html.includes('>12<'), 'номер в лабораторию');
  assert.ok(html.includes('>7<'), 'номер к врачу');
  assert.ok(html.includes('Лекарев Намунбек'), 'к кому именно очередь');
});

test('без номеров блок не печатается пустой рамкой', () => {
  const html = act();
  assert.equal(html.includes('Номер очереди'), false);
  assert.equal(html.includes('Номера очереди'), false);
});

test('суммы акта не изменились от перестановки столбцов', () => {
  // Разряды разделяет НЕРАЗРЫВНЫЙ пробел (toLocaleString('ru-RU')), а не
  // обычный: сравнение с '180 000' на клавиатурном пробеле не совпадёт.
  const html = act();
  assert.match(html, /180[\s ]000/u, 'итог по двум услугам');
});

test('акт без услуг не падает', () => {
  const html = act({ items: [] });
  assert.ok(html.includes('Нет услуг.'));
});

// DOC_TYPE_ACT_V1 — предпросмотр в Настройки → Документы.
//
// Акта в списке типов не было вовсе: бланк, который уходит организации, нельзя
// было открыть и проверить на нём логотип, цвет и бумагу. Предпросмотр зовёт
// buildSheetHtml БЕЗ данных, поэтому у акта должен быть свой образец — иначе
// в списке появилась бы пустая страница с прочерками.
test('предпросмотр без данных показывает заполненный образец, а не пустой бланк', () => {
  const html = buildSheetHtml({ type: 'act', s: S });
  assert.equal(html.includes('Нет услуг.'), false, 'пустой бланк проверить не на чем');
  assert.ok(html.includes('Консультация кардиолога'), 'услуги в образце');
  assert.ok(html.includes('Cenergo'), 'плательщик — то, ради чего акт и существует');
});

test('образец показывает и то, что добавлено в акт последним', () => {
  // Предпросмотр должен показывать бланк таким, каким его получит организация:
  // с подписями по строкам и номерами очереди.
  const html = buildSheetHtml({ type: 'act', s: S });
  assert.equal((html.match(/border-bottom:1px solid #b6c0c7/g) || []).length, 3, 'три услуги — три подписи');
  assert.ok(html.includes('Номера очереди'));
});

test('переданные данные образцом не подменяются', () => {
  // Настоящая печать обязана печатать настоящее: подставь сюда образец —
  // организация получила бы акт с чужими услугами.
  const html = act();
  assert.ok(html.includes('CA 15-3 (Онкомаркер)'));
  assert.equal(html.includes('Консультация кардиолога'), false);
});

// ACT_COMPACT_V1 — плотная вёрстка и номера очереди в конце листа.

test('номера очереди печатаются ПОСЛЕ подписей, в самом конце', () => {
  // Раньше блок стоял между итогами и подписями и разрывал расчётную часть
  // документа: сумма, потом талоны, потом «кто подписал».
  const html = act({ queue: QUEUE });
  const totals = html.indexOf('class="totals"');
  const sign   = html.indexOf('ACT_PROTOCOL_SIGN_V1');
  const queue  = html.indexOf('Номера очереди');
  assert.ok(totals > -1 && sign > -1 && queue > -1, 'все три блока на месте');
  assert.ok(queue > sign, 'очередь после подписей');
  assert.ok(sign > totals, 'подписи после итогов');
});

test('акт ужат своим блоком стилей', () => {
  assert.ok(act().includes('.lab .row { padding: 5px 12px'), 'плотный шаг строк');
});

test('уплотнение НЕ достаётся другим бланкам', () => {
  // .lab / .info / .totals — общие классы: ими печатаются заключение врача,
  // результаты анализов и счёт, где шаг рассчитан на длинный текст.
  for (const type of ['invoice', 'conclusion', 'diag', 'check']) {
    const html = buildSheetHtml({ type, s: S });
    assert.equal(html.includes('.lab .row { padding: 5px 12px'), false, 'ужат ' + type);
  }
});
