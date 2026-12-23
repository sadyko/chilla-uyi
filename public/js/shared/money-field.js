// MONEY_INPUT_V2 — превращает обычное поле в денежное: живое разделение тысяч
// прямо во время набора («1000000» → «1 000 000») и чтение чистого числа обратно.
//
// Зачем отдельный модуль. Разбор цифр лежит в money-input.js — там чистые
// функции и тесты. Но обёртка над DOM тестом не проверяется, а нужна она уже
// двум экранам: касса и карточка пациента. Пока она была приватной функцией
// внутри cashier-desk.js, второму экрану оставалось либо скопировать её, либо
// обойтись без разделителей — в карточке пациента вышло второе: поле «Сумма,
// сум» показывало «1000000», и сколько это — миллион или сто тысяч — читалось
// только пересчётом нулей пальцем по экрану. На сумме депозита такая ошибка
// стоит ровно один порядок.
//
// Поле обязано быть type="text": в type="number" браузер не даст держать
// пробел, и разделитель тысяч там невозможен в принципе. inputMode="numeric"
// возвращает цифровую клавиатуру на планшете, которую мы теряем вместе с
// type="number".

import { moneyDisplay, moneyNumber } from './money-input.js?v=mi2';

export function moneyField(inp) {
    inp.type = 'text';
    inp.inputMode = 'numeric';
    inp.autocomplete = 'off';
    if (inp.value) inp.value = moneyDisplay(inp.value);
    inp.addEventListener('input', () => {
        // Курсор считаем ОТ КОНЦА строки: вставка пробела слева от курсора
        // сдвинула бы его на символ, и цифры набирались бы вразнобой.
        const caretFromEnd = inp.value.length - (inp.selectionStart ?? inp.value.length);
        inp.value = moneyDisplay(inp.value);
        const pos = Math.max(0, inp.value.length - caretFromEnd);
        try { inp.setSelectionRange(pos, pos); } catch (e) { /* поле вне DOM */ }
    });
    return inp;
}

// Читать ТОЛЬКО так. Number('1 000 000') — это NaN, а `NaN || 0` — ноль:
// на сервер ушла бы нулевая сумма при правильной картинке на экране.
export function moneyFieldValue(inp) {
    return moneyNumber(inp && inp.value);
}
